import type {
  AutoDeleteMode,
  CompletionTrigger,
  GitLocation,
  KanbanColumnId,
  PaneAgentInfo,
  RawSessionSnapshot,
  TabCard,
} from "./types.js";
import { formatShortPath } from "../rex/git.js";

interface TrackedTabMeta {
  hadWorkingAgent: boolean;
  hadAnyAgent: boolean;
  lastAgentNames: string[];
  lastActivityAt: number;
  completedAt: number | null;
  completionTrigger: CompletionTrigger | null;
  autoDeleteAt: number | null;
  autoDeleteCancelled: boolean;
}

export interface TrackerConfig {
  autoDeleteMode: AutoDeleteMode;
  autoDeleteDelaySec: number;
  pinnedAutoDeleteWindows?: Iterable<string>;
}

const PANE_STATE_WEIGHT: Record<PaneAgentInfo["status"], number> = {
  needs_you: 5,
  error: 4,
  working: 3,
  done: 2,
  idle: 1,
};

export function formatLocationLabel(cwd: string | null, git: GitLocation | null): string | null {
  if (git) {
    const wt = git.isWorktree ? " [wt]" : "";
    const dirty = git.dirtyCount > 0 ? ` *${git.dirtyCount}` : "";
    return `${git.repoName} (${git.branch}${dirty})${wt}`;
  }
  if (cwd) {
    return formatShortPath(cwd);
  }
  return null;
}

function pickPrimaryPane(
  agentPanes: PaneAgentInfo[],
  nonSelfPanes: PaneAgentInfo[],
): PaneAgentInfo | null {
  const pool = agentPanes.length > 0 ? agentPanes : nonSelfPanes;
  if (pool.length === 0) return null;
  let best = pool[0]!;
  for (let i = 1; i < pool.length; i++) {
    const cur = pool[i]!;
    const curW = PANE_STATE_WEIGHT[cur.status];
    const bestW = PANE_STATE_WEIGHT[best.status];
    if (
      curW > bestW ||
      (curW === bestW && cur.isFocused && !best.isFocused) ||
      (curW === bestW && (cur.updatedAt ?? 0) > (best.updatedAt ?? 0))
    ) {
      best = cur;
    }
  }
  return best;
}

export class TabTracker {
  private readonly meta = new Map<string, TrackedTabMeta>();
  private readonly blockToWindowId = new Map<string, string>();
  private readonly pinnedWindows = new Set<string>();
  private autoDeleteMode: AutoDeleteMode;
  private autoDeleteDelaySec: number;
  private latestCards: TabCard[] = [];

  constructor(config: TrackerConfig) {
    this.autoDeleteMode = config.autoDeleteMode;
    this.autoDeleteDelaySec = Math.max(1, config.autoDeleteDelaySec);
    if (config.pinnedAutoDeleteWindows) {
      for (const wid of config.pinnedAutoDeleteWindows) {
        this.pinnedWindows.add(wid);
      }
    }
  }

  getAutoDeleteMode(): AutoDeleteMode {
    return this.autoDeleteMode;
  }

  setAutoDeleteMode(mode: AutoDeleteMode, now = Date.now()): void {
    this.autoDeleteMode = mode;
    this.recomputeAutoDeleteTimers(now);
  }

  cycleAutoDeleteMode(now = Date.now()): AutoDeleteMode {
    const next: AutoDeleteMode =
      this.autoDeleteMode === "off"
        ? "on_done"
        : this.autoDeleteMode === "on_done"
          ? "on_exit"
          : "off";
    this.setAutoDeleteMode(next, now);
    return next;
  }

  getAutoDeleteDelaySec(): number {
    return this.autoDeleteDelaySec;
  }

  setAutoDeleteDelaySec(sec: number): void {
    this.autoDeleteDelaySec = Math.max(1, Math.min(300, Math.round(sec)));
  }

  isWindowPinned(windowId: string): boolean {
    return this.pinnedWindows.has(windowId);
  }

  getPinnedWindows(): string[] {
    return [...this.pinnedWindows];
  }

  toggleWindowAutoDeletePin(windowId: string, now = Date.now()): boolean {
    if (this.pinnedWindows.has(windowId)) {
      this.pinnedWindows.delete(windowId);
      const m = this.meta.get(windowId);
      if (m) m.autoDeleteAt = null;
      this.recomputeAutoDeleteTimers(now);
      return false;
    }
    this.pinnedWindows.add(windowId);
    const m = this.meta.get(windowId);
    if (m) m.autoDeleteCancelled = false;
    this.recomputeAutoDeleteTimers(now);
    return true;
  }

  pinWindowAutoDelete(windowId: string, now = Date.now()): void {
    this.pinnedWindows.add(windowId);
    const m = this.meta.get(windowId);
    if (m) m.autoDeleteCancelled = false;
    this.recomputeAutoDeleteTimers(now);
  }

  cancelAutoDelete(windowId: string): boolean {
    const m = this.meta.get(windowId);
    if (!m) return false;
    const hadTimer = m.autoDeleteAt !== null;
    m.autoDeleteAt = null;
    m.autoDeleteCancelled = true;
    const card = this.latestCards.find((c) => c.windowId === windowId);
    if (card) {
      card.autoDeleteAt = null;
      card.autoDeleteCancelled = true;
    }
    return hadTimer;
  }

  markChildExitedByBlock(blockId: string, now = Date.now()): void {
    const windowId = this.blockToWindowId.get(blockId);
    if (!windowId) return;
    const m = this.getOrCreateMeta(windowId, now);
    if (m.hadAnyAgent || m.hadWorkingAgent) {
      m.completionTrigger = "exit";
      if (m.completedAt === null) {
        m.completedAt = now;
      }
      m.lastActivityAt = now;
    }
  }

  update(snapshot: RawSessionSnapshot | null, now = Date.now()): TabCard[] {
    if (!snapshot) {
      this.meta.clear();
      this.blockToWindowId.clear();
      this.latestCards = [];
      return [];
    }

    // Preserve Rex window order from snapshot.windows; also include any windowId seen in panes
    const orderedMetas: Array<{ windowId: string; label: string; isActive: boolean }> = [];
    const seen = new Set<string>();
    for (const wm of snapshot.windows ?? []) {
      seen.add(wm.windowId);
      orderedMetas.push(wm);
    }
    for (const p of snapshot.panes) {
      if (!seen.has(p.windowId)) {
        seen.add(p.windowId);
        orderedMetas.push({
          windowId: p.windowId,
          label: p.windowLabel || p.windowId.slice(-8),
          isActive: p.windowId === snapshot.activeWindowId,
        });
      }
    }

    this.blockToWindowId.clear();
    for (const p of snapshot.panes) {
      this.blockToWindowId.set(p.blockId, p.windowId);
    }

    const activeWindowIds = new Set<string>();
    const cards: TabCard[] = [];
    const orderIndex = new Map<string, number>();

    for (let idx = 0; idx < orderedMetas.length; idx++) {
      const wm = orderedMetas[idx]!;
      const winAllPanes = snapshot.panes.filter((p) => p.windowId === wm.windowId);
      const containsSelfBlock = winAllPanes.some((p) => p.isSelfBlock);
      const nonSelfPanes = winAllPanes.filter((p) => !p.isSelfBlock);

      // Hide dedicated rex-kanban tab that has no user panes
      if (containsSelfBlock && nonSelfPanes.length === 0) {
        continue;
      }

      activeWindowIds.add(wm.windowId);
      orderIndex.set(wm.windowId, idx);

      const m = this.getOrCreateMeta(wm.windowId, now);
      const agentPanes = nonSelfPanes.filter((p) => p.agentName !== null || p.hasProgramStatus);

      if (agentPanes.length > 0) {
        m.hadAnyAgent = true;
        const names = Array.from(
          new Set(agentPanes.map((p) => p.agentName).filter((n): n is string => Boolean(n))),
        );
        if (names.length > 0) {
          m.lastAgentNames = names;
        }
      }

      const hasNeedsYou = agentPanes.some((p) => p.status === "needs_you" || p.status === "error");
      const hasWorking = agentPanes.some((p) => p.status === "working");
      const hasDone = agentPanes.some((p) => p.status === "done");

      for (const p of agentPanes) {
        if (p.updatedAt && p.updatedAt > m.lastActivityAt) {
          m.lastActivityAt = p.updatedAt;
        }
      }

      let column: KanbanColumnId;
      if (hasNeedsYou) {
        column = "needs_you";
        m.hadWorkingAgent = true;
        m.completedAt = null;
        m.completionTrigger = null;
        m.autoDeleteAt = null;
        m.autoDeleteCancelled = false;
      } else if (hasWorking) {
        column = "running";
        m.hadWorkingAgent = true;
        m.completedAt = null;
        m.completionTrigger = null;
        m.autoDeleteAt = null;
        m.autoDeleteCancelled = false;
      } else if (hasDone) {
        column = "done";
        if (m.completedAt === null) {
          m.completedAt = now;
          m.lastActivityAt = now;
        }
        m.completionTrigger = "done";
      } else if (agentPanes.length === 0 && m.hadAnyAgent) {
        column = "done";
        if (m.completedAt === null) {
          m.completedAt = now;
          m.lastActivityAt = now;
        }
        m.completionTrigger = "exit";
      } else if (agentPanes.length > 0 && m.hadWorkingAgent) {
        column = "done";
        if (m.completedAt === null) {
          m.completedAt = now;
          m.lastActivityAt = now;
        }
        if (m.completionTrigger === null) {
          m.completionTrigger = "done";
        }
      } else {
        column = "idle";
        m.completedAt = null;
        m.completionTrigger = null;
        m.autoDeleteAt = null;
      }

      const primaryPane = pickPrimaryPane(agentPanes, nonSelfPanes);
      const primaryBlockId = primaryPane?.blockId ?? null;
      const primaryCwd = primaryPane?.cwd ?? nonSelfPanes.find((p) => p.cwd)?.cwd ?? null;
      const primaryGit = primaryPane?.git ?? nonSelfPanes.find((p) => p.git)?.git ?? null;

      const locationSet = new Set<string>();
      for (const pane of nonSelfPanes) {
        const loc = formatLocationLabel(pane.cwd, pane.git);
        if (loc) locationSet.add(loc);
      }

      let headline: string | null = primaryPane?.statusMessage ?? null;
      if (
        !headline &&
        primaryPane?.title &&
        primaryPane.title !== primaryPane.foregroundName &&
        primaryPane.title !== "zsh" &&
        primaryPane.title !== "bash"
      ) {
        headline = primaryPane.title;
      }
      if (!headline && column === "done" && m.completionTrigger === "exit") {
        const who = m.lastAgentNames.length > 0 ? m.lastAgentNames.join(", ") : "Agent";
        headline = `${who} exited`;
      }

      let reasonBadge: string | null = null;
      if (column === "needs_you") {
        const urgentPane =
          agentPanes.find((p) => p.status === "needs_you") ??
          agentPanes.find((p) => p.status === "error");
        reasonBadge =
          urgentPane?.statusReason ?? (urgentPane?.status === "error" ? "error" : "attention");
      } else if (column === "done") {
        reasonBadge = m.completionTrigger === "exit" ? "exited" : "done";
      }

      const autoDeletePinned = this.pinnedWindows.has(wm.windowId);
      const eligible = this.isEligibleForAutoDelete({
        containsSelfBlock,
        column,
        completionTrigger: m.completionTrigger,
        autoDeletePinned,
        autoDeleteCancelled: m.autoDeleteCancelled,
      });

      if (eligible) {
        if (m.autoDeleteAt === null) {
          m.autoDeleteAt = now + this.autoDeleteDelaySec * 1000;
        }
      } else {
        m.autoDeleteAt = null;
      }

      cards.push({
        windowId: wm.windowId,
        sessionId: snapshot.sessionId,
        sessionLabel: snapshot.label,
        label: wm.label,
        column,
        isActive: wm.isActive,
        containsSelfBlock,
        paneCount: nonSelfPanes.length,
        primaryBlockId,
        primaryCwd,
        primaryGit,
        locations: [...locationSet],
        agents: agentPanes,
        panes: nonSelfPanes,
        headline,
        reasonBadge,
        lastActivityAt: m.lastActivityAt,
        completedAt: m.completedAt,
        completionTrigger: m.completionTrigger,
        autoDeletePinned,
        autoDeleteAt: m.autoDeleteAt,
        autoDeleteCancelled: m.autoDeleteCancelled,
      });
    }

    for (const wid of this.meta.keys()) {
      if (!activeWindowIds.has(wid)) {
        this.meta.delete(wid);
        this.pinnedWindows.delete(wid);
      }
    }

    cards.sort((a, b) => {
      if (a.column !== b.column) return 0;
      if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt;
      return (orderIndex.get(a.windowId) ?? 0) - (orderIndex.get(b.windowId) ?? 0);
    });

    this.latestCards = cards;
    return cards;
  }

  getCards(): TabCard[] {
    return this.latestCards;
  }

  getDueAutoDeleteTabs(now = Date.now()): TabCard[] {
    return this.latestCards.filter(
      (card) =>
        !card.containsSelfBlock &&
        card.column === "done" &&
        !card.autoDeleteCancelled &&
        card.autoDeleteAt !== null &&
        card.autoDeleteAt <= now,
    );
  }

  private getOrCreateMeta(windowId: string, now: number): TrackedTabMeta {
    let m = this.meta.get(windowId);
    if (!m) {
      m = {
        hadWorkingAgent: false,
        hadAnyAgent: false,
        lastAgentNames: [],
        lastActivityAt: now,
        completedAt: null,
        completionTrigger: null,
        autoDeleteAt: null,
        autoDeleteCancelled: false,
      };
      this.meta.set(windowId, m);
    }
    return m;
  }

  private isEligibleForAutoDelete(params: {
    containsSelfBlock: boolean;
    column: KanbanColumnId;
    completionTrigger: CompletionTrigger | null;
    autoDeletePinned: boolean;
    autoDeleteCancelled: boolean;
  }): boolean {
    if (params.containsSelfBlock) return false;
    if (params.column !== "done") return false;
    if (params.autoDeleteCancelled) return false;

    if (params.autoDeletePinned) {
      return params.completionTrigger === "done" || params.completionTrigger === "exit";
    }
    if (this.autoDeleteMode === "on_done") {
      return params.completionTrigger === "done" || params.completionTrigger === "exit";
    }
    if (this.autoDeleteMode === "on_exit") {
      return params.completionTrigger === "exit";
    }
    return false;
  }

  private recomputeAutoDeleteTimers(now: number): void {
    for (const card of this.latestCards) {
      const m = this.meta.get(card.windowId);
      if (!m) continue;
      card.autoDeletePinned = this.pinnedWindows.has(card.windowId);
      const eligible = this.isEligibleForAutoDelete({
        containsSelfBlock: card.containsSelfBlock,
        column: card.column,
        completionTrigger: m.completionTrigger,
        autoDeletePinned: card.autoDeletePinned,
        autoDeleteCancelled: m.autoDeleteCancelled,
      });
      if (eligible) {
        if (m.autoDeleteAt === null) {
          m.autoDeleteAt = now + this.autoDeleteDelaySec * 1000;
        }
      } else {
        m.autoDeleteAt = null;
      }
      card.autoDeleteAt = m.autoDeleteAt;
    }
  }
}
