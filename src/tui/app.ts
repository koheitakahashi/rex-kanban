import type {
  BoardOptions,
  KanbanColumnId,
  LayoutMode,
  PaneAgentInfo,
  SelfSidebarLayoutInfo,
  TabCard,
} from "../core/types.js";
import { StateStore } from "../core/store.js";
import { TabTracker } from "../core/tracker.js";
import {
  computeExpectedFullWidth,
  computeMoveRatio,
  findEdgeBlockInWindow,
  findSelfSidebarLayoutInWindow,
  RexClient,
  type RexEventSubscription,
} from "../rex/client.js";
import { extractBlocksFromWindow, RexCollector } from "../rex/collector.js";
import {
  ALT_SCREEN_ENTER,
  ALT_SCREEN_EXIT,
  CLEAR_SCREEN,
  CURSOR_HIDE,
  CURSOR_SHOW,
  MOUSE_DISABLE,
  MOUSE_ENABLE,
  PASTE_DISABLE,
  PASTE_ENABLE,
} from "./ansi.js";
import { parseInputChunk, type InputEvent, type KeyEvent, type MouseEvent } from "./input.js";
import {
  AGENT_PRESETS,
  COLUMN_ORDER,
  formatPaneDisplayTitle,
  getColumnCards,
  getColumnNavTargets,
  navTargetsEqual,
  renderBoard,
  type ActiveModal,
  type HitRegion,
  type NavTarget,
} from "./renderer.js";
import {
  getOrderedSidebarCards,
  getOrderedSidebarTargets,
  renderSidebar,
} from "./sidebar-renderer.js";

export class KanbanApp {
  private readonly options: BoardOptions;
  private readonly rex: RexClient;
  private readonly collector: RexCollector;
  private readonly store: StateStore;
  private readonly tracker: TabTracker;

  private targetSessionId: string | null = null;
  private selfBlockId: string | null = null;
  private sessionLabel: string | null = null;
  private cards: TabCard[] = [];
  private layoutMode: LayoutMode;
  private stickySidebar: boolean;
  private sidebarSide: "before" | "after";
  private sidebarRatio: number;
  private followingWindow = false;
  private pendingFollowRequest: { windowId: string | null; focusBlockId?: string | null } | null =
    null;
  private lastObservedSelfLayout: { windowId: string; paneCount: number; width: number } | null =
    null;
  private suppressResizeLearnUntil = 0;
  private enforcingWidth = false;
  private selectedColumn: KanbanColumnId = "running";
  private selectedTargetByColumn: Record<KanbanColumnId, NavTarget | null> = {
    running: null,
    needs_you: null,
    done: null,
    idle: null,
  };
  private sidebarSelectedTarget: NavTarget | null = null;
  private expandedWindowIds = new Set<string>();

  private hideIdle = false;
  private compactMode = false;
  private themeName: "dark" | "light" = "dark";
  private streamConnected = false;
  private filterText = "";
  private filterActive = false;
  private previewOpen = false;
  private previewLines: string[] = [];
  private modal: ActiveModal = null;
  private statusToast: string | null = null;
  private toastTimer: NodeJS.Timeout | null = null;
  private hitRegions: HitRegion[] = [];
  private lastClick: { key: string; at: number } | null = null;

  private eventSub: RexEventSubscription | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private debounceRefreshTimer: NodeJS.Timeout | null = null;
  private refreshing = false;
  private pendingRefresh = false;
  private deletingIds = new Set<string>();
  private running = false;
  private resolveExit: (() => void) | null = null;

  constructor(options: BoardOptions) {
    this.options = options;
    this.targetSessionId = options.sessionId;
    this.selfBlockId = options.selfBlockId;
    this.store = new StateStore();
    const persisted = this.store.load();

    this.hideIdle = options.hideIdle ?? persisted.hideIdle;
    this.compactMode = persisted.compactMode;
    this.themeName = options.theme ?? persisted.theme;
    this.layoutMode = options.layout ?? "kanban";
    this.stickySidebar = options.stickySidebar ?? this.layoutMode === "sidebar";
    this.sidebarSide = options.sidebarSide ?? "before";
    const initialRatio = persisted.sidebarRatio ?? options.sidebarRatio ?? 0.16;
    this.sidebarRatio =
      typeof initialRatio === "number" && initialRatio >= 0.1 && initialRatio <= 0.35
        ? initialRatio
        : 0.16;

    const autoMode = options.autoDeleteMode ?? persisted.autoDeleteMode;
    const autoDelay = options.autoDeleteDelaySec ?? persisted.autoDeleteDelaySec;

    this.rex = new RexClient({ server: options.server });
    this.collector = new RexCollector(this.rex, this.selfBlockId);
    this.tracker = new TabTracker({
      autoDeleteMode: autoMode,
      autoDeleteDelaySec: autoDelay,
      pinnedAutoDeleteWindows: persisted.pinnedAutoDeleteWindows,
    });
  }

  private isStickySidebarActive(): boolean {
    return this.layoutMode === "sidebar" && this.stickySidebar;
  }

  private async resolveTargetSessionId(): Promise<string | null> {
    if (!this.targetSessionId || !this.selfBlockId) {
      const who = await this.rex.whoami();
      if (!this.targetSessionId && who?.session_id) {
        this.targetSessionId = who.session_id;
      }
      if (!this.selfBlockId && who?.block_id) {
        this.selfBlockId = who.block_id;
        this.collector.setSelfBlockId(this.selfBlockId);
      }
    }
    if (this.targetSessionId) return this.targetSessionId;
    const sessions = await this.rex.listSessions();
    if (sessions.length > 0) {
      this.targetSessionId = sessions[0]!.session_id;
      return this.targetSessionId;
    }
    return null;
  }

  async run(): Promise<void> {
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
      throw new Error("rex-kanban TUI requires an interactive TTY terminal.");
    }

    this.running = true;

    await this.resolveTargetSessionId();

    this.enterScreen();
    this.attachSignals();

    this.render();
    await this.refresh();
    this.selectFirstNonEmptyColumn();
    this.render();

    this.eventSub = this.rex.subscribeEvents(
      (ev) => {
        if (ev.eventName === "terminal.child_exited" && ev.blockId) {
          this.tracker.markChildExitedByBlock(ev.blockId, Date.now());
        }
        if (ev.type === "active_window_changed" && ev.windowId) {
          void this.followActiveWindow(ev.windowId);
        }
        this.scheduleRefresh(150);
      },
      (connected) => {
        if (this.streamConnected !== connected) {
          this.streamConnected = connected;
          this.render();
        }
      },
      this.targetSessionId,
    );

    const pollMs = Math.max(1000, this.options.pollIntervalMs ?? 2500);
    this.pollTimer = setInterval(() => {
      void this.refresh();
    }, pollMs);

    this.tickTimer = setInterval(() => {
      void this.onTick();
    }, 1000);

    return new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  private enterScreen(): void {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", this.onStdinData);
    process.stdout.on("resize", this.onResize);
    process.stdout.write(
      ALT_SCREEN_ENTER + CURSOR_HIDE + MOUSE_ENABLE + PASTE_ENABLE + CLEAR_SCREEN,
    );
  }

  private leaveScreen(): void {
    process.stdin.off("data", this.onStdinData);
    process.stdout.off("resize", this.onResize);
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // ignore
      }
      process.stdin.pause();
    }
    process.stdout.write(PASTE_DISABLE + MOUSE_DISABLE + CURSOR_SHOW + ALT_SCREEN_EXIT);
  }

  private attachSignals(): void {
    process.on("SIGINT", this.onSignal);
    process.on("SIGTERM", this.onSignal);
  }

  private detachSignals(): void {
    process.off("SIGINT", this.onSignal);
    process.off("SIGTERM", this.onSignal);
  }

  private readonly onSignal = (): void => {
    this.shutdown();
  };

  private readonly onResize = (): void => {
    this.render();
  };

  private readonly onStdinData = (chunk: string): void => {
    const events = parseInputChunk(chunk);
    for (const ev of events) {
      void this.handleInput(ev);
    }
  };

  private shutdown(): void {
    if (!this.running) return;
    this.running = false;
    this.persistState();
    this.eventSub?.close();
    this.eventSub = null;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.debounceRefreshTimer) clearTimeout(this.debounceRefreshTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.detachSignals();
    this.leaveScreen();
    this.resolveExit?.();
  }

  private persistState(): void {
    this.store.save({
      autoDeleteMode: this.tracker.getAutoDeleteMode(),
      autoDeleteDelaySec: this.tracker.getAutoDeleteDelaySec(),
      pinnedAutoDeleteWindows: this.tracker.getPinnedWindows(),
      hideIdle: this.hideIdle,
      compactMode: this.compactMode,
      theme: this.themeName,
      sidebarRatio: this.sidebarRatio,
    });
  }

  private showToast(message: string, durationMs = 3500): void {
    this.statusToast = message;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.statusToast = null;
      this.render();
    }, durationMs);
    this.render();
  }

  private getVisibleColumns(): KanbanColumnId[] {
    return this.hideIdle ? COLUMN_ORDER.filter((c) => c !== "idle") : [...COLUMN_ORDER];
  }

  private getActiveTarget(): NavTarget | null {
    if (this.layoutMode === "sidebar") {
      return this.sidebarSelectedTarget;
    }
    return this.selectedTargetByColumn[this.selectedColumn] ?? null;
  }

  private resolveSelection(): { card: TabCard | null; pane: PaneAgentInfo | null } {
    const t = this.getActiveTarget();
    if (!t) return { card: null, pane: null };
    const card = this.cards.find((c) => c.windowId === t.windowId) ?? null;
    if (!card) return { card: null, pane: null };
    const pane =
      t.kind === "pane" && t.blockId
        ? card.panes.find((p) => p.blockId === t.blockId) ?? null
        : null;
    return { card, pane };
  }

  private selectFirstNonEmptyColumn(): void {
    const cols = this.getVisibleColumns();
    if (
      getColumnCards(this.cards, this.selectedColumn, this.filterText).length > 0 &&
      cols.includes(this.selectedColumn)
    ) {
      return;
    }
    const preferred: KanbanColumnId[] = ["needs_you", "running", "done", "idle"];
    for (const c of preferred) {
      const colTargets = getColumnNavTargets(
        this.cards,
        c,
        this.expandedWindowIds,
        this.filterText,
      );
      if (cols.includes(c) && colTargets.length > 0) {
        this.selectedColumn = c;
        this.selectedTargetByColumn[c] = colTargets[0] ?? null;
        return;
      }
    }
    if (cols.length > 0 && !cols.includes(this.selectedColumn)) {
      this.selectedColumn = cols[0]!;
    }
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.debounceRefreshTimer) return;
    this.debounceRefreshTimer = setTimeout(() => {
      this.debounceRefreshTimer = null;
      void this.refresh();
    }, delayMs);
  }

  private async refresh(): Promise<void> {
    if (!this.running) return;
    if (this.refreshing) {
      this.pendingRefresh = true;
      return;
    }
    this.refreshing = true;
    try {
      const sid = await this.resolveTargetSessionId();
      if (!sid) {
        this.sessionLabel = null;
        this.cards = this.tracker.update(null, Date.now());
      } else {
        const snapshot = await this.collector.collectSessionById(sid);
        this.sessionLabel = snapshot?.label ?? this.sessionLabel;
        if (snapshot?.sessionId) {
          this.targetSessionId = snapshot.sessionId;
        }
        this.cards = this.tracker.update(snapshot, Date.now());

        // Fallback sync: if the active tab changed while disconnected, follow it
        if (this.isStickySidebarActive() && snapshot?.activeWindowId && this.selfBlockId) {
          const selfPane = snapshot.panes.find((p) => p.blockId === this.selfBlockId);
          if (selfPane && selfPane.windowId !== snapshot.activeWindowId) {
            void this.followActiveWindow(snapshot.activeWindowId);
          } else if (snapshot.selfSidebarLayout) {
            void this.reconcileSidebarWidth(snapshot.selfSidebarLayout);
          }
        }
      }
      this.clampSelections();
      if (this.previewOpen && this.layoutMode === "kanban") {
        await this.refreshPreview();
      }
      this.render();
    } catch (err) {
      this.showToast(`更新エラー: ${err instanceof Error ? err.message : String(err)}`, 4000);
    } finally {
      this.refreshing = false;
      if (this.pendingRefresh) {
        this.pendingRefresh = false;
        this.scheduleRefresh(120);
      }
    }
  }

  private async refreshPreview(): Promise<void> {
    const { card, pane } = this.resolveSelection();
    const blockId = pane?.blockId ?? card?.primaryBlockId ?? null;
    if (!card || !blockId) {
      this.previewLines = [];
      return;
    }
    const text = await this.rex.captureBlock(card.sessionId, blockId);
    this.previewLines = text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .filter((_, idx, arr) => idx < arr.length - 1 || arr[idx]!.length > 0);
  }

  private async onTick(): Promise<void> {
    if (!this.running) return;
    const now = Date.now();
    const due = this.tracker.getDueAutoDeleteTabs(now);
    for (const card of due) {
      if (this.deletingIds.has(card.windowId)) continue;
      this.deletingIds.add(card.windowId);
      const res = await this.rex.closeWindow(card.sessionId, card.windowId);
      this.deletingIds.delete(card.windowId);
      if (res.ok) {
        this.showToast(`自動削除: タブ "${card.label}"`);
        this.scheduleRefresh(100);
      } else {
        this.tracker.cancelAutoDelete(card.windowId);
        this.showToast(`自動削除失敗 (${card.label}): ${res.error ?? "unknown"}`, 4500);
      }
    }

    if (this.previewOpen && this.layoutMode === "kanban") {
      await this.refreshPreview();
    }
    this.render();
  }

  private clampSelections(): void {
    const sidebarTargets = getOrderedSidebarTargets(
      this.cards,
      this.expandedWindowIds,
      this.hideIdle,
      this.filterText,
    );
    if (sidebarTargets.length === 0) {
      this.sidebarSelectedTarget = null;
    } else if (
      !this.sidebarSelectedTarget ||
      !sidebarTargets.some((t) => navTargetsEqual(t, this.sidebarSelectedTarget))
    ) {
      const fallbackTab = this.sidebarSelectedTarget
        ? sidebarTargets.find(
            (t) => t.kind === "tab" && t.windowId === this.sidebarSelectedTarget?.windowId,
          )
        : undefined;
      this.sidebarSelectedTarget = fallbackTab ?? sidebarTargets[0] ?? null;
    }

    const cols = this.getVisibleColumns();
    if (!cols.includes(this.selectedColumn)) {
      this.selectedColumn = cols[0] ?? "running";
    }
    for (const col of COLUMN_ORDER) {
      const colTargets = getColumnNavTargets(
        this.cards,
        col,
        this.expandedWindowIds,
        this.filterText,
      );
      if (colTargets.length === 0) {
        this.selectedTargetByColumn[col] = null;
      } else {
        const cur = this.selectedTargetByColumn[col];
        if (!cur || !colTargets.some((t) => navTargetsEqual(t, cur))) {
          const fallbackTab = cur
            ? colTargets.find((t) => t.kind === "tab" && t.windowId === cur.windowId)
            : undefined;
          this.selectedTargetByColumn[col] = fallbackTab ?? colTargets[0] ?? null;
        }
      }
    }
  }

  private render(): void {
    if (!this.running) return;
    const cols = process.stdout.columns || (this.layoutMode === "sidebar" ? 32 : 100);
    const rows = process.stdout.rows || 30;
    const result =
      this.layoutMode === "sidebar"
        ? renderSidebar(
            {
              sessionLabel: this.sessionLabel,
              cards: this.cards,
              selectedTarget: this.sidebarSelectedTarget,
              expandedWindowIds: this.expandedWindowIds,
              autoDeleteMode: this.tracker.getAutoDeleteMode(),
              autoDeleteDelaySec: this.tracker.getAutoDeleteDelaySec(),
              hideIdle: this.hideIdle,
              compactMode: this.compactMode,
              themeName: this.themeName,
              streamConnected: this.streamConnected,
              filterText: this.filterText,
              filterActive: this.filterActive,
              modal: this.modal,
              statusToast: this.statusToast,
              now: Date.now(),
            },
            cols,
            rows,
          )
        : renderBoard(
            {
              sessionLabel: this.sessionLabel,
              cards: this.cards,
              visibleColumns: this.getVisibleColumns(),
              selectedColumn: this.selectedColumn,
              selectedTargetByColumn: this.selectedTargetByColumn,
              expandedWindowIds: this.expandedWindowIds,
              autoDeleteMode: this.tracker.getAutoDeleteMode(),
              autoDeleteDelaySec: this.tracker.getAutoDeleteDelaySec(),
              hideIdle: this.hideIdle,
              compactMode: this.compactMode,
              themeName: this.themeName,
              streamConnected: this.streamConnected,
              filterText: this.filterText,
              filterActive: this.filterActive,
              previewOpen: this.previewOpen,
              previewLines: this.previewLines,
              modal: this.modal,
              statusToast: this.statusToast,
              now: Date.now(),
            },
            cols,
            rows,
          );
    this.hitRegions = result.hitRegions;
    process.stdout.write(result.frame);
  }

  private async handleInput(ev: InputEvent): Promise<void> {
    if (ev.type === "mouse") {
      await this.handleMouse(ev);
      return;
    }
    if (ev.type === "paste") {
      if (this.filterActive) {
        this.filterText += ev.text.replace(/[\r\n]/g, "");
        this.clampSelections();
        this.render();
      } else if (this.modal?.kind === "new_tab") {
        const clean = ev.text.replace(/[\r\n]/g, "");
        if (this.modal.focusField === 0) this.modal.name += clean;
        else if (this.modal.focusField === 1) this.modal.cwd += clean;
        this.render();
      }
      return;
    }
    await this.handleKey(ev);
  }

  private async handleMouse(ev: MouseEvent): Promise<void> {
    if (this.modal) return;
    if (ev.action === "wheel-up") {
      this.moveSelectionVertical(-1);
      return;
    }
    if (ev.action === "wheel-down") {
      this.moveSelectionVertical(1);
      return;
    }
    if (ev.action !== "press" || ev.button !== 0) return;

    const paneHit = this.hitRegions.find(
      (r) =>
        r.kind === "pane" &&
        ev.row >= r.rowStart &&
        ev.row <= r.rowEnd &&
        ev.col >= r.colStart &&
        ev.col <= r.colEnd,
    );
    const cardHit =
      paneHit ??
      this.hitRegions.find(
        (r) =>
          r.kind === "card" &&
          ev.row >= r.rowStart &&
          ev.row <= r.rowEnd &&
          ev.col >= r.colStart &&
          ev.col <= r.colEnd,
      );

    if (cardHit && cardHit.windowId) {
      const target: NavTarget =
        cardHit.kind === "pane" && cardHit.blockId
          ? { kind: "pane", windowId: cardHit.windowId, blockId: cardHit.blockId }
          : { kind: "tab", windowId: cardHit.windowId };
      this.sidebarSelectedTarget = target;
      this.selectedColumn = cardHit.column;
      this.selectedTargetByColumn[cardHit.column] = target;

      // In sidebar mode, a single click immediately focuses the selected tab/pane
      if (this.layoutMode === "sidebar") {
        this.lastClick = null;
        this.render();
        await this.jumpToSelected();
        return;
      }

      const clickKey = `${target.kind}:${target.windowId}:${target.blockId ?? ""}`;
      const now = Date.now();
      if (this.lastClick && this.lastClick.key === clickKey && now - this.lastClick.at < 450) {
        this.lastClick = null;
        await this.jumpToSelected();
        return;
      }
      this.lastClick = { key: clickKey, at: now };
      if (this.previewOpen && this.layoutMode === "kanban") {
        await this.refreshPreview();
      }
      this.render();
      return;
    }

    const colHit = this.hitRegions.find(
      (r) =>
        r.kind === "column" &&
        ev.row >= r.rowStart &&
        ev.row <= r.rowEnd &&
        ev.col >= r.colStart &&
        ev.col <= r.colEnd,
    );
    if (colHit) {
      this.selectedColumn = colHit.column;
      this.clampSelections();
      this.render();
    }
  }

  private async toggleAccordionForSelection(fallbackToPreview = false): Promise<void> {
    const { card } = this.resolveSelection();
    if (!card) return;
    if (card.panes.length <= 1) {
      if (fallbackToPreview && this.layoutMode === "kanban") {
        this.previewOpen = !this.previewOpen;
        if (this.previewOpen) {
          await this.refreshPreview();
        }
        this.render();
      } else {
        this.showToast("このタブは1ペイン構成です");
      }
      return;
    }

    if (this.expandedWindowIds.has(card.windowId)) {
      this.expandedWindowIds.delete(card.windowId);
      const parentTarget: NavTarget = { kind: "tab", windowId: card.windowId };
      if (this.sidebarSelectedTarget?.windowId === card.windowId) {
        this.sidebarSelectedTarget = parentTarget;
      }
      if (this.selectedTargetByColumn[card.column]?.windowId === card.windowId) {
        this.selectedTargetByColumn[card.column] = parentTarget;
      }
    } else {
      this.expandedWindowIds.add(card.windowId);
    }
    this.clampSelections();
    this.render();
  }

  private toggleExpandAllAccordions(): void {
    if (this.expandedWindowIds.size > 0) {
      this.expandedWindowIds.clear();
      this.clampSelections();
      this.showToast("すべてのペイン展開を折りたたみました");
    } else {
      let count = 0;
      for (const c of this.cards) {
        if (c.panes.length > 1) {
          this.expandedWindowIds.add(c.windowId);
          count++;
        }
      }
      this.clampSelections();
      if (count > 0) {
        this.showToast(`複数ペインのタブ (${count}件) を展開しました`);
      } else {
        this.showToast("複数ペインを持つタブはありません");
      }
    }
  }

  private async handleKey(key: KeyEvent): Promise<void> {
    if (key.ctrl && key.name === "c") {
      this.shutdown();
      return;
    }

    if (this.modal) {
      await this.handleModalKey(key);
      return;
    }

    if (this.filterActive) {
      if (key.name === "escape") {
        this.filterActive = false;
        this.filterText = "";
        this.clampSelections();
        this.render();
      } else if (key.name === "enter") {
        this.filterActive = false;
        this.render();
      } else if (key.name === "backspace") {
        this.filterText = this.filterText.slice(0, -1);
        this.clampSelections();
        this.render();
      } else if (!key.ctrl && !key.alt && key.char.length > 0) {
        this.filterText += key.char;
        this.clampSelections();
        this.render();
      }
      return;
    }

    switch (key.name) {
      case "q":
        this.shutdown();
        return;
      case "escape":
        if (this.previewOpen) {
          this.previewOpen = false;
          this.render();
        } else if (this.filterText) {
          this.filterText = "";
          this.clampSelections();
          this.render();
        } else {
          this.shutdown();
        }
        return;
      case "h":
      case "left":
        if (this.layoutMode === "sidebar") {
          const { card } = this.resolveSelection();
          if (card && this.expandedWindowIds.has(card.windowId)) {
            await this.toggleAccordionForSelection(false);
          }
        } else {
          this.moveColumn(-1);
        }
        return;
      case "l":
      case "right":
        if (this.layoutMode === "sidebar") {
          const { card } = this.resolveSelection();
          if (card && card.panes.length > 1 && !this.expandedWindowIds.has(card.windowId)) {
            await this.toggleAccordionForSelection(false);
          }
        } else {
          this.moveColumn(1);
        }
        return;
      case "j":
      case "down":
        this.moveSelectionVertical(1);
        return;
      case "k":
      case "up":
        this.moveSelectionVertical(-1);
        return;
      case "e":
        await this.toggleAccordionForSelection(false);
        return;
      case " ":
        await this.toggleAccordionForSelection(true);
        return;
      case "E":
        this.toggleExpandAllAccordions();
        return;
      case "b":
        this.layoutMode = this.layoutMode === "sidebar" ? "kanban" : "sidebar";
        this.clampSelections();
        this.showToast(this.layoutMode === "sidebar" ? "サイドバー表示" : "4列看板表示");
        return;
      case "w": {
        const urgent =
          this.cards.find((c) => c.column === "needs_you") ??
          this.cards.find((c) => c.column === "done" && !c.containsSelfBlock);
        if (!urgent) {
          this.showToast("要対応のタブはありません");
          return;
        }
        const target: NavTarget = { kind: "tab", windowId: urgent.windowId };
        this.sidebarSelectedTarget = target;
        this.selectedColumn = urgent.column;
        this.selectedTargetByColumn[urgent.column] = target;
        await this.jumpToTarget(urgent, null);
        return;
      }
      case "1":
      case "2":
      case "3":
      case "4":
      case "5":
      case "6":
      case "7":
      case "8":
      case "9": {
        if (this.layoutMode === "sidebar") {
          const ordered = getOrderedSidebarCards(this.cards, this.hideIdle, this.filterText);
          const targetCard = ordered[Number(key.name) - 1];
          if (targetCard) {
            this.sidebarSelectedTarget = { kind: "tab", windowId: targetCard.windowId };
            this.render();
            await this.jumpToTarget(targetCard, null);
          }
        }
        return;
      }
      case "tab":
        this.moveToNextNonEmptyColumn(key.shift ? -1 : 1);
        return;
      case "enter":
        await this.jumpToSelected();
        return;
      case "p":
        if (this.layoutMode === "kanban") {
          this.previewOpen = !this.previewOpen;
          if (this.previewOpen) {
            await this.refreshPreview();
          }
          this.render();
        } else {
          await this.toggleAccordionForSelection(false);
        }
        return;
      case "d":
      case "x": {
        const { card, pane } = this.resolveSelection();
        if (!card) {
          this.showToast("削除対象がありません");
          return;
        }
        if (pane) {
          this.modal = { kind: "confirm_delete_pane", card, pane };
        } else {
          this.modal = { kind: "confirm_delete_tab", card };
        }
        this.render();
        return;
      }
      case "D": {
        const doneCards = this.cards.filter((c) => c.column === "done" && !c.containsSelfBlock);
        if (doneCards.length === 0) {
          this.showToast("削除可能な DONE タブがありません");
          return;
        }
        this.modal = { kind: "confirm_clean_done", cards: doneCards };
        this.render();
        return;
      }
      case "a": {
        const mode = this.tracker.cycleAutoDeleteMode(Date.now());
        this.persistState();
        const label =
          mode === "off"
            ? "OFF (手動1キー削除)"
            : mode === "on_done"
              ? `ON (完了時に自動削除 / ${this.tracker.getAutoDeleteDelaySec()}s)`
              : `ON (プロセス終了時に自動削除 / ${this.tracker.getAutoDeleteDelaySec()}s)`;
        this.showToast(`自動削除モード: ${label}`);
        return;
      }
      case "A": {
        const { card } = this.resolveSelection();
        if (!card) return;
        if (card.containsSelfBlock) {
          this.showToast("rex-kanban が開いているタブには自動削除ピンを設定できません");
          return;
        }
        const pinned = this.tracker.toggleWindowAutoDeletePin(card.windowId, Date.now());
        this.persistState();
        this.showToast(
          pinned
            ? `"${card.label}" に自動削除ピンを設定`
            : `"${card.label}" の自動削除ピンを解除`,
        );
        return;
      }
      case "c": {
        const { card } = this.resolveSelection();
        if (!card) return;
        const cancelled = this.tracker.cancelAutoDelete(card.windowId);
        if (cancelled) {
          this.showToast(`"${card.label}" の自動削除をキャンセル`);
        } else {
          this.showToast("キャンセル待ちの自動削除タイマーはありません");
        }
        return;
      }
      case "n": {
        const { card } = this.resolveSelection();
        const defaultCwd =
          card?.primaryCwd ??
          this.cards.find((c) => c.primaryCwd)?.primaryCwd ??
          process.cwd();
        this.modal = {
          kind: "new_tab",
          focusField: 0,
          name: "",
          cwd: defaultCwd,
          presetIndex: 0,
          autoDelete: this.tracker.getAutoDeleteMode() !== "off",
        };
        this.render();
        return;
      }
      case "i":
        this.hideIdle = !this.hideIdle;
        this.clampSelections();
        this.persistState();
        this.showToast(this.hideIdle ? "IDLE 列を非表示にしました" : "IDLE 列を表示しました");
        return;
      case "v":
        this.compactMode = !this.compactMode;
        this.persistState();
        this.showToast(this.compactMode ? "コンパクト表示に切替" : "標準表示に切替");
        return;
      case "/":
        this.filterActive = true;
        this.render();
        return;
      case "r":
        this.showToast("更新中...");
        await this.refresh();
        return;
      case "?":
        this.modal = { kind: "help" };
        this.render();
        return;
    }
  }

  private async handleModalKey(key: KeyEvent): Promise<void> {
    const modal = this.modal;
    if (!modal) return;

    if (modal.kind === "help") {
      if (key.name === "escape" || key.name === "q" || key.name === "?" || key.name === "enter") {
        this.modal = null;
        this.render();
      }
      return;
    }

    if (modal.kind === "confirm_delete_tab") {
      if (key.name === "y" || key.name === "Y" || key.name === "enter" || key.name === "d") {
        const target = modal.card;
        this.modal = null;
        this.render();
        if (this.isStickySidebarActive() && target.containsSelfBlock) {
          await this.relocateSidebarBeforeClosing(target.windowId);
        }
        const res = await this.rex.closeWindow(target.sessionId, target.windowId);
        if (res.ok) {
          this.showToast(`閉じました: タブ "${target.label}"`);
          await this.refresh();
        } else {
          this.showToast(`削除失敗: ${res.error ?? "unknown"}`, 4500);
        }
      } else if (key.name === "n" || key.name === "N" || key.name === "escape" || key.name === "q") {
        this.modal = null;
        this.render();
      }
      return;
    }

    if (modal.kind === "confirm_delete_pane") {
      if (key.name === "y" || key.name === "Y" || key.name === "enter" || key.name === "d") {
        const { card, pane } = modal;
        this.modal = null;
        this.render();
        const res = await this.rex.closeBlock(card.sessionId, pane.blockId);
        if (res.ok) {
          this.showToast(`閉じました: ペイン "${formatPaneDisplayTitle(pane)}"`);
          await this.refresh();
        } else {
          this.showToast(`削除失敗: ${res.error ?? "unknown"}`, 4500);
        }
      } else if (key.name === "n" || key.name === "N" || key.name === "escape" || key.name === "q") {
        this.modal = null;
        this.render();
      }
      return;
    }

    if (modal.kind === "confirm_clean_done") {
      if (key.name === "y" || key.name === "Y" || key.name === "enter") {
        const targets = modal.cards;
        this.modal = null;
        this.render();
        let okCount = 0;
        for (const t of targets) {
          const res = await this.rex.closeWindow(t.sessionId, t.windowId);
          if (res.ok) okCount++;
        }
        this.showToast(`DONE タブを ${okCount}/${targets.length} 件閉じました`);
        await this.refresh();
      } else if (key.name === "n" || key.name === "N" || key.name === "escape" || key.name === "q") {
        this.modal = null;
        this.render();
      }
      return;
    }

    if (modal.kind === "new_tab") {
      if (key.name === "escape") {
        this.modal = null;
        this.render();
        return;
      }
      if (key.name === "tab" || key.name === "down") {
        const delta = key.name === "tab" && key.shift ? -1 : 1;
        modal.focusField = (((modal.focusField + delta) % 4) + 4) % 4 as 0 | 1 | 2 | 3;
        this.render();
        return;
      }
      if (key.name === "up") {
        modal.focusField = (((modal.focusField - 1) % 4) + 4) % 4 as 0 | 1 | 2 | 3;
        this.render();
        return;
      }
      if (modal.focusField === 2 && (key.name === "left" || key.name === "right" || key.name === " ")) {
        const delta = key.name === "left" ? -1 : 1;
        modal.presetIndex = (modal.presetIndex + delta + AGENT_PRESETS.length) % AGENT_PRESETS.length;
        this.render();
        return;
      }
      if (modal.focusField === 3 && (key.name === " " || key.name === "left" || key.name === "right")) {
        modal.autoDelete = !modal.autoDelete;
        this.render();
        return;
      }
      if (key.name === "enter") {
        const sid = await this.resolveTargetSessionId();
        if (!sid) {
          this.modal = null;
          this.showToast("対象セッションが見つかりません", 4500);
          return;
        }
        const preset = AGENT_PRESETS[modal.presetIndex] ?? AGENT_PRESETS[0]!;
        const label =
          modal.name.trim() ||
          `${preset.id}-${new Date().toISOString().slice(11, 16).replace(":", "")}`;
        const cwd = modal.cwd.trim() || undefined;
        const pinAuto = modal.autoDelete;
        this.modal = null;
        this.showToast(`タブ "${label}" を作成中...`);
        const created = await this.rex.createWindow({
          sessionId: sid,
          label,
          cwd,
          command: preset.command.length > 0 ? preset.command : undefined,
          interactive: preset.command.length > 0,
          focus: false,
        });
        if (created.ok) {
          if (pinAuto && created.windowId) {
            this.tracker.pinWindowAutoDelete(created.windowId, Date.now());
            this.persistState();
          }
          this.showToast(`タブ "${label}" を作成しました`);
          await this.refresh();
        } else {
          this.showToast(`作成失敗: ${created.error ?? "unknown"}`, 4500);
        }
        return;
      }
      if (modal.focusField === 0 || modal.focusField === 1) {
        if (key.name === "backspace") {
          if (modal.focusField === 0) modal.name = modal.name.slice(0, -1);
          else modal.cwd = modal.cwd.slice(0, -1);
          this.render();
        } else if (!key.ctrl && !key.alt && key.char.length > 0) {
          if (modal.focusField === 0) modal.name += key.char;
          else modal.cwd += key.char;
          this.render();
        }
      }
    }
  }

  private moveColumn(delta: number): void {
    const cols = this.getVisibleColumns();
    if (cols.length === 0) return;
    const idx = cols.indexOf(this.selectedColumn);
    const nextIdx = (idx + delta + cols.length) % cols.length;
    this.selectedColumn = cols[nextIdx]!;
    this.clampSelections();
    if (this.previewOpen) {
      void this.refreshPreview().then(() => this.render());
    } else {
      this.render();
    }
  }

  private moveToNextNonEmptyColumn(delta: number): void {
    const cols = this.getVisibleColumns();
    if (cols.length === 0) return;
    const startIdx = cols.indexOf(this.selectedColumn);
    for (let step = 1; step <= cols.length; step++) {
      const idx = (startIdx + delta * step + cols.length) % cols.length;
      const cand = cols[idx]!;
      if (getColumnCards(this.cards, cand, this.filterText).length > 0) {
        this.selectedColumn = cand;
        this.clampSelections();
        if (this.previewOpen) {
          void this.refreshPreview().then(() => this.render());
        } else {
          this.render();
        }
        return;
      }
    }
  }

  private moveSelectionVertical(delta: number): void {
    if (this.layoutMode === "sidebar") {
      const targets = getOrderedSidebarTargets(
        this.cards,
        this.expandedWindowIds,
        this.hideIdle,
        this.filterText,
      );
      if (targets.length === 0) return;
      const curIdx = Math.max(
        0,
        targets.findIndex((t) => navTargetsEqual(t, this.sidebarSelectedTarget)),
      );
      const nextIdx = Math.max(0, Math.min(targets.length - 1, curIdx + delta));
      const nextTarget = targets[nextIdx] ?? null;
      if (nextTarget && !navTargetsEqual(nextTarget, this.sidebarSelectedTarget)) {
        this.sidebarSelectedTarget = nextTarget;
        const card = this.cards.find((c) => c.windowId === nextTarget.windowId);
        if (card) {
          this.selectedColumn = card.column;
          this.selectedTargetByColumn[card.column] = nextTarget;
        }
        this.render();
      }
      return;
    }

    const targets = getColumnNavTargets(
      this.cards,
      this.selectedColumn,
      this.expandedWindowIds,
      this.filterText,
    );
    if (targets.length === 0) return;
    const curTarget = this.selectedTargetByColumn[this.selectedColumn] ?? null;
    const curIdx = Math.max(
      0,
      targets.findIndex((t) => navTargetsEqual(t, curTarget)),
    );
    const nextIdx = Math.max(0, Math.min(targets.length - 1, curIdx + delta));
    const nextTarget = targets[nextIdx] ?? null;
    if (nextTarget && !navTargetsEqual(nextTarget, curTarget)) {
      this.selectedTargetByColumn[this.selectedColumn] = nextTarget;
      this.sidebarSelectedTarget = nextTarget;
      if (this.previewOpen) {
        void this.refreshPreview().then(() => this.render());
      } else {
        this.render();
      }
    }
  }

  private async jumpToSelected(): Promise<void> {
    const { card, pane } = this.resolveSelection();
    if (!card) return;
    await this.jumpToTarget(card, pane);
  }

  private async enforceSidebarWidth(layoutInfo: SelfSidebarLayoutInfo): Promise<void> {
    if (!this.selfBlockId || !this.targetSessionId || this.enforcingWidth) return;
    this.enforcingWidth = true;
    try {
      const ratio = computeMoveRatio(this.sidebarRatio, layoutInfo.splitWidth, layoutInfo.selfSide);
      const beforeBlockId =
        layoutInfo.selfSide === "before" ? this.selfBlockId : layoutInfo.siblingBlockId;
      const afterBlockId =
        layoutInfo.selfSide === "before" ? layoutInfo.siblingBlockId : this.selfBlockId;
      this.suppressResizeLearnUntil = Date.now() + 1500;
      const res = await this.rex.resizePane({
        sessionId: this.targetSessionId,
        direction: "horizontal",
        beforeBlockId,
        afterBlockId,
        ratio,
      });
      if (res.ok) {
        const expectedW = computeExpectedFullWidth(this.sidebarRatio, layoutInfo.splitWidth);
        this.lastObservedSelfLayout = {
          windowId: layoutInfo.windowId,
          paneCount: layoutInfo.paneCount,
          width: expectedW,
        };
      }
    } finally {
      this.enforcingWidth = false;
    }
  }

  private async reconcileSidebarWidth(layoutInfo: SelfSidebarLayoutInfo): Promise<void> {
    if (!this.running || !this.isStickySidebarActive() || this.followingWindow || this.enforcingWidth) {
      return;
    }

    const expectedW = computeExpectedFullWidth(this.sidebarRatio, layoutInfo.splitWidth);
    const prev = this.lastObservedSelfLayout;
    const sameContext =
      prev !== null &&
      prev.windowId === layoutInfo.windowId &&
      prev.paneCount === layoutInfo.paneCount;

    if (sameContext && Date.now() > this.suppressResizeLearnUntil) {
      // Same tab & same pane count: if the user dragged the border to a narrow sidebar width, remember it
      if (Math.abs(layoutInfo.width - prev.width) > 0.015) {
        if (layoutInfo.width >= 0.1 && layoutInfo.width <= 0.35) {
          this.sidebarRatio = layoutInfo.width;
          this.persistState();
          this.lastObservedSelfLayout = {
            windowId: layoutInfo.windowId,
            paneCount: layoutInfo.paneCount,
            width: layoutInfo.width,
          };
          return;
        }
      }
    }

    // Tab switched, pane count changed (e.g. a sibling pane closed), or width drifted too wide (e.g. 50%):
    // snap the sidebar border back to the consistent target width
    if (Math.abs(layoutInfo.width - expectedW) > 0.025) {
      await this.enforceSidebarWidth(layoutInfo);
      return;
    }

    this.lastObservedSelfLayout = {
      windowId: layoutInfo.windowId,
      paneCount: layoutInfo.paneCount,
      width: layoutInfo.width,
    };
  }

  private async followActiveWindow(
    targetWindowId: string | null,
    preferredFocusBlockId?: string | null,
  ): Promise<void> {
    if (!this.running || !this.isStickySidebarActive() || !this.selfBlockId || !this.targetSessionId) {
      return;
    }
    if (this.followingWindow) {
      this.pendingFollowRequest = { windowId: targetWindowId, focusBlockId: preferredFocusBlockId };
      return;
    }

    this.followingWindow = true;
    try {
      const sid = this.targetSessionId;
      const selfId = this.selfBlockId;
      const detail = await this.rex.inspectSession(sid);
      if (!detail || !Array.isArray(detail.windows) || detail.windows.length === 0) return;

      const destWindowId = detail.active_window_id ?? targetWindowId;
      if (!destWindowId) return;

      const selfWin = detail.windows.find((w) =>
        extractBlocksFromWindow(w).some((b) => b.block_id === selfId),
      );
      const destWin = detail.windows.find((w) => w.window_id === destWindowId);
      if (!selfWin || !destWin || selfWin.window_id === destWin.window_id) return;

      const anchor = findEdgeBlockInWindow(destWin, this.sidebarSide, selfId);
      if (!anchor) return;

      const destBlocks = extractBlocksFromWindow(destWin);
      const focusAfter =
        (preferredFocusBlockId && destBlocks.some((b) => b.block_id === preferredFocusBlockId)
          ? preferredFocusBlockId
          : null) ??
        (destWin.focused_block_id && destWin.focused_block_id !== selfId
          ? destWin.focused_block_id
          : null) ??
        anchor.blockId;

      const ratio = computeMoveRatio(this.sidebarRatio, anchor.rect[2], this.sidebarSide);
      this.suppressResizeLearnUntil = Date.now() + 1500;
      const moved = await this.rex.moveBlock({
        sessionId: sid,
        blockId: selfId,
        anchorBlockId: anchor.blockId,
        direction: "horizontal",
        side: this.sidebarSide,
        ratio,
      });

      if (moved.ok) {
        // Verify resulting sidebar width in destination window and snap with resize_pane if drifted
        const afterDetail = await this.rex.inspectSession(sid);
        const afterDestWin = afterDetail?.windows?.find((w) => w.window_id === destWin.window_id);
        const afterLayout = afterDestWin
          ? findSelfSidebarLayoutInWindow(afterDestWin, selfId)
          : null;
        if (afterLayout) {
          const expectedW = computeExpectedFullWidth(this.sidebarRatio, afterLayout.splitWidth);
          if (Math.abs(afterLayout.width - expectedW) > 0.025) {
            await this.enforceSidebarWidth(afterLayout);
          } else {
            this.lastObservedSelfLayout = {
              windowId: afterLayout.windowId,
              paneCount: afterLayout.paneCount,
              width: afterLayout.width,
            };
          }
        }
        if (focusAfter) {
          await this.rex.focusBlock(sid, focusAfter);
        }
        this.scheduleRefresh(100);
      }
    } finally {
      this.followingWindow = false;
      const next = this.pendingFollowRequest;
      this.pendingFollowRequest = null;
      if (next && this.running) {
        void this.followActiveWindow(next.windowId, next.focusBlockId);
      }
    }
  }

  private async relocateSidebarBeforeClosing(closingWindowId: string): Promise<void> {
    if (!this.selfBlockId || !this.targetSessionId) return;
    const sid = this.targetSessionId;
    const selfId = this.selfBlockId;
    const detail = await this.rex.inspectSession(sid);
    if (!detail || !Array.isArray(detail.windows)) return;

    const survivingWin = detail.windows.find(
      (w) =>
        w.window_id !== closingWindowId &&
        findEdgeBlockInWindow(w, this.sidebarSide, selfId) !== null,
    );
    if (!survivingWin) return;

    const anchor = findEdgeBlockInWindow(survivingWin, this.sidebarSide, selfId);
    if (!anchor) return;

    const ratio = computeMoveRatio(this.sidebarRatio, anchor.rect[2], this.sidebarSide);
    await this.rex.moveBlock({
      sessionId: sid,
      blockId: selfId,
      anchorBlockId: anchor.blockId,
      direction: "horizontal",
      side: this.sidebarSide,
      ratio,
    });
  }

  private async jumpToTarget(card: TabCard, pane: PaneAgentInfo | null): Promise<void> {
    const blockId = pane?.blockId ?? card.primaryBlockId;
    const res = await this.rex.jumpToWindow(card.sessionId, card.windowId, blockId);
    if (res.ok) {
      const label = pane ? `${card.label} / ${formatPaneDisplayTitle(pane)}` : card.label;
      this.showToast(`ジャンプ: ${label}`);
      if (this.isStickySidebarActive()) {
        void this.followActiveWindow(card.windowId, blockId);
      }
      this.scheduleRefresh(100);
      if (this.options.closeOnJump) {
        this.shutdown();
      }
    } else {
      this.showToast(`ジャンプ失敗: ${res.error ?? "unknown"}`, 6000);
    }
  }
}
