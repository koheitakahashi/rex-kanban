import type { AutoDeleteMode, KanbanColumnId, PaneAgentInfo, TabCard } from "../core/types.js";
import { formatLocationLabel } from "../core/tracker.js";
import { BOLD, DIM, moveTo, RESET, SYNC_BEGIN, SYNC_END } from "./ansi.js";
import { getTheme, type ThemePalette } from "./theme.js";
import { displayWidth, fitToWidth, formatDurationCompact, padRight, stripAnsi, truncateToWidth } from "./width.js";

export const COLUMN_ORDER: KanbanColumnId[] = ["running", "needs_you", "done", "idle"];

export const COLUMN_TITLES: Record<KanbanColumnId, string> = {
  running: "RUNNING",
  needs_you: "NEEDS YOU",
  done: "DONE",
  idle: "IDLE",
};

export interface NavTarget {
  kind: "tab" | "pane";
  windowId: string;
  blockId?: string;
}

export interface HitRegion {
  kind: "card" | "pane" | "column";
  column: KanbanColumnId;
  windowId?: string;
  blockId?: string;
  rowStart: number; // 1-based inclusive
  rowEnd: number; // 1-based inclusive
  colStart: number; // 1-based inclusive
  colEnd: number; // 1-based inclusive
}

export type ActiveModal =
  | null
  | {
      kind: "confirm_delete_tab";
      card: TabCard;
    }
  | {
      kind: "confirm_delete_pane";
      card: TabCard;
      pane: PaneAgentInfo;
    }
  | {
      kind: "confirm_clean_done";
      cards: TabCard[];
    }
  | {
      kind: "new_tab";
      focusField: 0 | 1 | 2 | 3; // 0: name, 1: cwd, 2: preset, 3: autoDelete
      name: string;
      cwd: string;
      presetIndex: number;
      autoDelete: boolean;
    }
  | {
      kind: "help";
    };

export const AGENT_PRESETS: Array<{ id: string; label: string; command: string[] }> = [
  { id: "agy", label: "Antigravity (agy)", command: ["agy"] },
  { id: "claude", label: "Claude Code (claude)", command: ["claude"] },
  { id: "codex", label: "Codex (codex)", command: ["codex"] },
  { id: "opencode", label: "OpenCode (opencode)", command: ["opencode"] },
  { id: "shell", label: "Plain Shell", command: [] },
];

export interface RenderState {
  sessionLabel: string | null;
  cards: TabCard[];
  visibleColumns: KanbanColumnId[];
  selectedColumn: KanbanColumnId;
  selectedTargetByColumn: Record<KanbanColumnId, NavTarget | null>;
  expandedWindowIds: Set<string>;
  autoDeleteMode: AutoDeleteMode;
  autoDeleteDelaySec: number;
  hideIdle: boolean;
  compactMode: boolean;
  themeName: "dark" | "light";
  streamConnected: boolean;
  filterText: string;
  filterActive: boolean;
  previewOpen: boolean;
  previewLines: string[];
  modal: ActiveModal;
  statusToast: string | null;
  now: number;
}

export interface RenderOutput {
  frame: string;
  hitRegions: HitRegion[];
}

export function paneStatusToColumn(status: PaneAgentInfo["status"]): KanbanColumnId {
  switch (status) {
    case "needs_you":
    case "error":
      return "needs_you";
    case "working":
      return "running";
    case "done":
      return "done";
    default:
      return "idle";
  }
}

export function formatPaneDisplayTitle(pane: PaneAgentInfo): string {
  const actor = pane.agentName ?? pane.foregroundName ?? "shell";
  if (pane.blockLabel && pane.blockLabel !== "shell" && pane.blockLabel.toLowerCase() !== actor.toLowerCase()) {
    return `${pane.blockLabel} (${actor})`;
  }
  return actor;
}

export function matchesTabFilter(c: TabCard, filterText: string): boolean {
  const q = filterText.trim().toLowerCase();
  if (!q) return true;
  if (c.label.toLowerCase().includes(q)) return true;
  if (c.windowId.toLowerCase().includes(q)) return true;
  if (c.headline && c.headline.toLowerCase().includes(q)) return true;
  if (c.primaryCwd && c.primaryCwd.toLowerCase().includes(q)) return true;
  if (c.locations.some((loc) => loc.toLowerCase().includes(q))) return true;
  if (c.agents.some((a) => (a.agentName ?? "").toLowerCase().includes(q))) return true;
  if (
    c.panes.some(
      (p) =>
        p.blockLabel.toLowerCase().includes(q) ||
        (p.foregroundName?.toLowerCase().includes(q) ?? false) ||
        (p.statusMessage?.toLowerCase().includes(q) ?? false) ||
        (p.cwd?.toLowerCase().includes(q) ?? false),
    )
  ) {
    return true;
  }
  return false;
}

export function getColumnCards(
  cards: TabCard[],
  col: KanbanColumnId,
  filterText: string,
): TabCard[] {
  return cards.filter((c) => c.column === col && matchesTabFilter(c, filterText));
}

export function getColumnNavTargets(
  cards: TabCard[],
  col: KanbanColumnId,
  expandedWindowIds: Set<string>,
  filterText: string,
): NavTarget[] {
  const out: NavTarget[] = [];
  for (const c of getColumnCards(cards, col, filterText)) {
    out.push({ kind: "tab", windowId: c.windowId });
    if (expandedWindowIds.has(c.windowId) && c.panes.length > 1) {
      for (const p of c.panes) {
        out.push({ kind: "pane", windowId: c.windowId, blockId: p.blockId });
      }
    }
  }
  return out;
}

export function navTargetsEqual(a: NavTarget | null, b: NavTarget | null): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && a.windowId === b.windowId && a.blockId === b.blockId;
}

function formatAutoDeleteLabel(mode: AutoDeleteMode, delaySec: number): string {
  switch (mode) {
    case "off":
      return "AUTO-DEL: OFF";
    case "on_done":
      return `AUTO-DEL: DONE (${delaySec}s)`;
    case "on_exit":
      return `AUTO-DEL: EXIT (${delaySec}s)`;
  }
}

export function summarizeAgentList(
  agents: PaneAgentInfo[],
  fallbackPanes: PaneAgentInfo[],
  exited = false,
): string {
  if (agents.length === 0) {
    if (exited) return "✓ exited";
    const fgNames = Array.from(
      new Set(fallbackPanes.map((p) => p.foregroundName).filter((n): n is string => Boolean(n))),
    );
    return fgNames.length > 0 ? `○ ${fgNames.slice(0, 2).join(", ")}` : "○ shell";
  }

  const grouped = new Map<
    string,
    { count: number; status: PaneAgentInfo["status"]; reason: string | null; progress: number | null }
  >();
  const weight = (s: PaneAgentInfo["status"]): number =>
    s === "needs_you" ? 5 : s === "error" ? 4 : s === "working" ? 3 : s === "done" ? 2 : 1;

  for (const agent of agents) {
    const name = agent.agentName ?? "agent";
    const prev = grouped.get(name);
    if (!prev) {
      grouped.set(name, {
        count: 1,
        status: agent.status,
        reason: agent.statusReason,
        progress: agent.progress,
      });
    } else {
      prev.count++;
      if (weight(agent.status) > weight(prev.status)) {
        prev.status = agent.status;
        prev.reason = agent.statusReason;
        prev.progress = agent.progress;
      }
    }
  }

  const entries = [...grouped.entries()];
  const parts: string[] = [];
  for (const [name, info] of entries.slice(0, 2)) {
    const icon =
      info.status === "needs_you"
        ? "▲"
        : info.status === "error"
          ? "✕"
          : info.status === "working"
            ? "●"
            : info.status === "done"
              ? "✓"
              : "○";
    const countSuffix = info.count > 1 ? ` x${info.count}` : "";
    const detailSuffix =
      info.status === "needs_you" && info.reason
        ? ` (${info.reason})`
        : info.progress !== null
          ? ` ${info.progress}%`
          : "";
    parts.push(`${icon} ${name}${countSuffix}${detailSuffix}`);
  }
  if (entries.length > 2) {
    parts.push(`+${entries.length - 2}`);
  }
  return parts.join(", ");
}

interface CardRenderedLine {
  text: string;
  target: NavTarget;
}

function renderTabCardBlock(
  card: TabCard,
  width: number,
  isSelectedCol: boolean,
  selectedTarget: NavTarget | null,
  isExpanded: boolean,
  compact: boolean,
  now: number,
  theme: ThemePalette,
): CardRenderedLine[] {
  const innerW = Math.max(8, width - 2);
  const colStyle = theme.columns[card.column];
  const tabSelected =
    isSelectedCol &&
    selectedTarget?.kind === "tab" &&
    selectedTarget.windowId === card.windowId;
  const anyPaneSelected =
    isSelectedCol &&
    selectedTarget?.kind === "pane" &&
    selectedTarget.windowId === card.windowId;
  const cardBg = tabSelected ? theme.cardSelectedBg : theme.cardBg;
  const borderFg = tabSelected || anyPaneSelected ? theme.borderSelected : theme.border;
  const borderPrefix = `${cardBg}${borderFg}`;
  const tabTarget: NavTarget = { kind: "tab", windowId: card.windowId };

  const top = `${borderPrefix}╭${"─".repeat(innerW)}╮${RESET}`;
  const bottom = `${borderPrefix}╰${"─".repeat(innerW)}╯${RESET}`;

  const padLine = (content: string, rowBg = cardBg): string => {
    const visibleW = displayWidth(content);
    const pad = visibleW < innerW ? " ".repeat(innerW - visibleW) : "";
    return `${cardBg}${borderFg}│${RESET}${rowBg}${content}${rowBg}${pad}${cardBg}${borderFg}│${RESET}`;
  };

  // Line 1: [Chevron if >1 pane] + Tab Name + [HERE/AUTO] + age
  const hasMultiPanes = card.panes.length > 1;
  const chevron = hasMultiPanes ? (isExpanded ? "▾ " : "▸ ") : "";
  const age = formatDurationCompact(now - (card.completedAt ?? card.lastActivityAt));
  const tags: string[] = [];
  if (card.isActive) tags.push("HERE");
  if (card.autoDeletePinned) tags.push("AUTO");
  const rightMeta = (tags.length > 0 ? `[${tags.join(",")}] ` : "") + age;
  const rightW = displayWidth(rightMeta);
  const chevronW = displayWidth(chevron);
  const titleMaxW = Math.max(4, innerW - rightW - chevronW - 2);
  const titleText = truncateToWidth(card.label, titleMaxW);
  const gap1 = Math.max(1, innerW - 1 - chevronW - displayWidth(titleText) - rightW);

  const line1 =
    ` ${theme.fgMuted}${chevron}${BOLD}${tabSelected ? colStyle.fg : theme.fg}${titleText}${RESET}${cardBg}` +
    `${" ".repeat(gap1)}` +
    `${card.autoDeletePinned ? theme.warn : theme.fgDim}${rightMeta}${RESET}`;

  // Line 2: Agents + pane count tag
  const agentStr = summarizeAgentList(
    card.agents,
    card.panes,
    card.column === "done" && card.completionTrigger === "exit",
  );
  const paneTag = card.paneCount > 1 ? ` [${card.paneCount}p]` : "";
  const agentColor =
    card.column === "needs_you"
      ? theme.danger
      : card.column === "running"
        ? colStyle.fg
        : card.column === "done"
          ? theme.success
          : theme.fgMuted;
  const line2 = ` ${agentColor}${truncateToWidth(`${agentStr}${paneTag}`, innerW - 2)}${RESET}`;

  // Line 3: Primary Location
  const locRaw = card.locations[0] ?? "-";
  const extraLocs = card.locations.length > 1 ? ` +${card.locations.length - 1}` : "";
  const line3 = ` ${theme.fgMuted}${truncateToWidth(`⌂ ${locRaw}${extraLocs}`, innerW - 2)}${RESET}`;

  const out: CardRenderedLine[] = [
    { text: top, target: tabTarget },
    { text: padLine(line1), target: tabTarget },
    { text: padLine(line2), target: tabTarget },
    { text: padLine(line3), target: tabTarget },
  ];

  // Line 4: Countdown / Headline / Done hint (always shown if countdown active)
  if (card.autoDeleteAt !== null) {
    const rem = Math.max(0, Math.ceil((card.autoDeleteAt - now) / 1000));
    const cdText = truncateToWidth(`* AUTO-DEL ${rem}s [c:cancel]`, innerW - 2);
    out.push({ text: padLine(` ${BOLD}${theme.warn}${cdText}${RESET}`), target: tabTarget });
  } else if (!compact && !(isExpanded && hasMultiPanes)) {
    if (card.headline) {
      out.push({
        text: padLine(` ${DIM}${theme.fg}${truncateToWidth(card.headline, innerW - 2)}${RESET}`),
        target: tabTarget,
      });
    } else if (card.column === "done" && !card.containsSelfBlock) {
      const hint = card.autoDeleteCancelled
        ? "自動削除キャンセル済 [d:削除]"
        : hasMultiPanes
          ? "完了 [d:タブ削除 / e:ペイン展開]"
          : "完了 [d:1キー削除]";
      out.push({
        text: padLine(` ${theme.success}${truncateToWidth(hint, innerW - 2)}${RESET}`),
        target: tabTarget,
      });
    } else if (hasMultiPanes) {
      const sub = `${card.paneCount} panes [e:ペイン展開]`;
      out.push({
        text: padLine(` ${theme.fgDim}${truncateToWidth(sub, innerW - 2)}${RESET}`),
        target: tabTarget,
      });
    }
  }

  // Accordion Body: per-Pane breakdown (when tab has >1 panes and is expanded)
  if (isExpanded && hasMultiPanes) {
    out.push({
      text: padLine(`${theme.border}${"─".repeat(innerW)}${RESET}`),
      target: tabTarget,
    });

    for (let pi = 0; pi < card.panes.length; pi++) {
      const pane = card.panes[pi]!;
      const paneTarget: NavTarget = {
        kind: "pane",
        windowId: card.windowId,
        blockId: pane.blockId,
      };
      const isPaneSelected = isSelectedCol && navTargetsEqual(selectedTarget, paneTarget);
      const pBg = isPaneSelected ? theme.cardSelectedBg : cardBg;
      const pStyle = theme.columns[paneStatusToColumn(pane.status)];
      const branch = pi === card.panes.length - 1 ? "└" : "├";
      const cont = pi === card.panes.length - 1 ? " " : "│";
      const selMark = isPaneSelected ? "▶" : branch;
      const focusTag = pane.isFocused ? " *" : "";
      const paneTitle = truncateToWidth(
        `${formatPaneDisplayTitle(pane)}${focusTag}`,
        Math.max(4, innerW - 6),
      );

      const pLine1 =
        ` ${isPaneSelected ? theme.accent : theme.fgDim}${selMark} ` +
        `${pStyle.fg}${pStyle.badge} ` +
        `${isPaneSelected ? BOLD + pStyle.fg : theme.fg}${paneTitle}${RESET}`;
      out.push({ text: padLine(pLine1, pBg), target: paneTarget });

      const pLoc = formatLocationLabel(pane.cwd, pane.git) ?? "-";
      const pReason = pane.statusReason ? `(${pane.statusReason}) · ` : "";
      const pLine2 = ` ${theme.fgDim}${cont}   ${theme.fgMuted}${truncateToWidth(`${pReason}${pLoc}`, Math.max(4, innerW - 6))}${RESET}`;
      out.push({ text: padLine(pLine2, pBg), target: paneTarget });

      if (!compact && pane.statusMessage) {
        const pLine3 = ` ${theme.fgDim}${cont}   ${DIM}${theme.fg}${truncateToWidth(pane.statusMessage, Math.max(4, innerW - 6))}${RESET}`;
        out.push({ text: padLine(pLine3, pBg), target: paneTarget });
      }
    }
  }

  out.push({ text: bottom, target: tabTarget });
  return out;
}

function renderHeader(state: RenderState, cols: number, theme: ThemePalette): string {
  const counts: Record<KanbanColumnId, number> = {
    running: 0,
    needs_you: 0,
    done: 0,
    idle: 0,
  };
  for (const c of state.cards) {
    counts[c.column]++;
  }

  const sessTag = state.sessionLabel
    ? `${theme.fgDim}· ${RESET}${theme.headerBg}${BOLD}${theme.fg}${truncateToWidth(state.sessionLabel, 24)} ${RESET}${theme.headerBg}`
    : "";

  const left =
    `${theme.headerBg}${BOLD}${theme.accent} REX KANBAN ${RESET}${theme.headerBg}` +
    sessTag +
    `${theme.fgDim}│ ${RESET}${theme.headerBg}` +
    `${theme.columns.running.fg}●${counts.running} ${RESET}${theme.headerBg}` +
    `${theme.columns.needs_you.fg}▲${counts.needs_you} ${RESET}${theme.headerBg}` +
    `${theme.columns.done.fg}✓${counts.done} ${RESET}${theme.headerBg}` +
    `${theme.columns.idle.fg}○${counts.idle}${RESET}${theme.headerBg}`;

  const autoColor = state.autoDeleteMode === "off" ? theme.fgMuted : theme.warn;
  const autoBadge = `${autoColor}${BOLD}${formatAutoDeleteLabel(state.autoDeleteMode, state.autoDeleteDelaySec)}${RESET}${theme.headerBg}`;
  const liveDot = state.streamConnected
    ? `${theme.success}● live${RESET}${theme.headerBg}`
    : `${theme.fgDim}○ poll${RESET}${theme.headerBg}`;

  const filterBadge =
    state.filterActive || state.filterText
      ? ` ${theme.accent}[/${truncateToWidth(state.filterText, 16)}${state.filterActive ? "_" : ""}]${RESET}${theme.headerBg}`
      : "";

  const right = `${filterBadge} ${autoBadge} ${theme.fgDim}│ ${liveDot} `;
  const leftW = displayWidth(left);
  const rightW = displayWidth(right);

  if (leftW + rightW <= cols) {
    return `${left}${" ".repeat(cols - leftW - rightW)}${right}${RESET}`;
  }

  const shortTitle = state.sessionLabel ? ` REX · ${state.sessionLabel}` : " REX KANBAN";
  const shortStr = fitToWidth(
    `${shortTitle} ●${counts.running} ▲${counts.needs_you} ✓${counts.done} ${formatAutoDeleteLabel(state.autoDeleteMode, state.autoDeleteDelaySec)}`,
    cols,
  );
  return `${theme.headerBg}${BOLD}${theme.fg}${shortStr}${RESET}`;
}

function renderFooter(
  state: RenderState,
  selectedCard: TabCard | null,
  selectedPane: PaneAgentInfo | null,
  cols: number,
  theme: ThemePalette,
): string {
  if (state.filterActive) {
    const prompt = ` Filter: ${state.filterText}█  (Enter:確定  Esc:クリア)`;
    return `${theme.footerBg}${theme.accent}${fitToWidth(prompt, cols)}${RESET}`;
  }

  let hints =
    "hjkl/←→↑↓:移動  Enter:タブへジャンプ  d:タブ削除  D:Done全削除  p:詳細  e:ペイン展開  a:自動削除  A:ピン  n:新規タブ  b:サイドバー  ?:ヘルプ  q:終了";
  if (selectedPane) {
    hints = "Enter:このペインへジャンプ  d:このペインを閉じる  e:折りたたむ  p:詳細  hjkl:移動  q:終了";
  } else if (selectedCard?.autoDeleteAt !== null && selectedCard) {
    hints = "c:自動削除キャンセル  d:今すぐ削除  Enter:ジャンプ  a:自動削除切替  q:終了";
  } else if (selectedCard?.column === "done") {
    hints = "Enter:ジャンプ  d:1キーでタブ削除  D:Done全削除  p:詳細  a:自動削除  q:終了";
  }

  if (state.statusToast) {
    const toastPlain = ` ${state.statusToast} `;
    const toastW = displayWidth(toastPlain);
    const hintMax = Math.max(0, cols - toastW - 1);
    const leftPart = hintMax > 6 ? fitToWidth(` ${hints}`, hintMax) : " ".repeat(Math.max(0, cols - toastW));
    return `${theme.footerBg}${theme.fgMuted}${leftPart}${BOLD}${theme.warn}${truncateToWidth(toastPlain, cols)}${RESET}`;
  }

  return `${theme.footerBg}${theme.fgMuted}${fitToWidth(` ${hints}`, cols)}${RESET}`;
}

function renderPreviewDrawer(
  card: TabCard | null,
  selectedPane: PaneAgentInfo | null,
  previewLines: string[],
  cols: number,
  drawerRows: number,
  theme: ThemePalette,
): string[] {
  const lines: string[] = [];
  const sepTitle =
    selectedPane && card
      ? ` ── Preview: ${card.label} / ${formatPaneDisplayTitle(selectedPane)} `
      : card
        ? ` ── Preview: ${card.label} (${card.paneCount} pane${card.paneCount === 1 ? "" : "s"}) `
        : " ── Preview (No tab selected) ";
  const sepFill = Math.max(0, cols - displayWidth(sepTitle));
  lines.push(`${theme.drawerBg}${theme.border}${sepTitle}${"─".repeat(sepFill)}${RESET}`);

  const bodyRows = Math.max(1, drawerRows - 1);
  if (!card) {
    for (let r = 0; r < bodyRows; r++) {
      lines.push(
        `${theme.drawerBg}${theme.fgDim}${fitToWidth(r === 0 ? "  タブを選択すると詳細とライブ出力を表示します" : "", cols)}${RESET}`,
      );
    }
    return lines;
  }

  const splitPane = cols >= 84;
  const leftW = splitPane ? Math.floor(cols * 0.48) : cols;
  const rightW = splitPane ? cols - leftW - 1 : 0;

  const targetCwd = selectedPane ? selectedPane.cwd : card.primaryCwd;
  const targetGit = selectedPane ? selectedPane.git : card.primaryGit;

  const leftLines: string[] = [];
  leftLines.push(
    `${BOLD}${theme.fg}${selectedPane ? "Pane:" : "Tab:"}${RESET}${theme.drawerBg} ` +
      `${theme.accent}${selectedPane ? `${card.label} / ${formatPaneDisplayTitle(selectedPane)}` : card.label}${RESET}${theme.drawerBg} ` +
      `${theme.fgDim}[${selectedPane ? selectedPane.status : card.column}]${RESET}`,
  );
  leftLines.push(`${theme.fgMuted}Session:${RESET}${theme.drawerBg} ${theme.fg}${card.sessionLabel}${RESET}`);
  leftLines.push(`${theme.fgMuted}CWD:${RESET}${theme.drawerBg} ${theme.fg}${targetCwd ?? "-"}${RESET}`);
  if (targetGit) {
    leftLines.push(
      `${theme.fgMuted}Git:${RESET}${theme.drawerBg} ${theme.success}${targetGit.repoName}${RESET}${theme.drawerBg} @ ${theme.accent}${targetGit.branch}${RESET}${theme.drawerBg}` +
        `${targetGit.isWorktree ? ` ${theme.warn}[wt]` : ""}${targetGit.dirtyCount > 0 ? ` ${theme.warn}*${targetGit.dirtyCount}` : ""}${RESET}`,
    );
  }
  leftLines.push(`${theme.fgMuted}Panes (${card.panes.length}):${RESET}`);
  for (const p of card.panes) {
    const who = formatPaneDisplayTitle(p);
    const st = p.status.toUpperCase();
    const msg = p.statusMessage ? ` — ${p.statusMessage}` : "";
    const focusMark = selectedPane ? (p.blockId === selectedPane.blockId ? "▶" : " ") : p.isFocused ? "▶" : " ";
    leftLines.push(
      `${focusMark} ${theme.accent}${who}${RESET}${theme.drawerBg} [${st}]${theme.fgDim}${msg}${RESET}`,
    );
  }

  const rightLines: string[] = [];
  if (splitPane) {
    const blkId = selectedPane?.blockId ?? card.primaryBlockId;
    rightLines.push(`${BOLD}${theme.fgMuted}Live Terminal Tail (${blkId ? "#" + blkId.slice(-6) : "-"}):${RESET}`);
    const availTail = Math.max(1, bodyRows - 1);
    const tail = previewLines.slice(-availTail);
    if (tail.length === 0) {
      rightLines.push(`${theme.fgDim}(出力なし)${RESET}`);
    } else {
      for (const tl of tail) {
        rightLines.push(`${theme.fg}${stripAnsi(tl)}${RESET}`);
      }
    }
  }

  for (let r = 0; r < bodyRows; r++) {
    const lRaw = leftLines[r] ?? "";
    const lClip = fitStyledLine(lRaw, leftW - 1, theme.drawerBg);
    if (!splitPane) {
      lines.push(`${theme.drawerBg} ${lClip}${RESET}`);
    } else {
      const rRaw = rightLines[r] ?? "";
      const rClip = fitStyledLine(rRaw, rightW - 1, theme.drawerBg);
      lines.push(`${theme.drawerBg} ${lClip}${theme.drawerBg}${theme.border}│${theme.drawerBg} ${rClip}${RESET}`);
    }
  }

  return lines;
}

function fitStyledLine(styled: string, width: number, bg: string): string {
  const plain = stripAnsi(styled);
  if (displayWidth(plain) > width) {
    return `${bg}${padRight(truncateToWidth(plain, width), width)}`;
  }
  const pad = Math.max(0, width - displayWidth(plain));
  return `${bg}${styled}${bg}${" ".repeat(pad)}`;
}

function overlayModal(
  rowsBuf: string[],
  modal: NonNullable<ActiveModal>,
  cols: number,
  rows: number,
  theme: ThemePalette,
): void {
  const lines: string[] = [];
  let title = "";
  let accent = theme.accent;

  if (modal.kind === "confirm_delete_tab") {
    title = " タブ (Window) 削除確認 ";
    accent = theme.danger;
    const c = modal.card;
    lines.push(`Tab:   ${c.label} (${c.paneCount} pane${c.paneCount === 1 ? "" : "s"})`);
    lines.push(`場所:  ${c.locations[0] ?? c.primaryCwd ?? "-"}`);
    if (c.agents.length > 0) {
      lines.push(`Agent: ${summarizeAgentList(c.agents, c.panes)}`);
    }
    if (c.column === "running" || c.column === "needs_you") {
      lines.push("");
      lines.push("! このタブではエージェントが稼働中です");
    }
    if (c.containsSelfBlock) {
      lines.push("");
      lines.push("! rex-kanban 自身が開いているタブです（同時に閉じます）");
    }
    lines.push("");
    lines.push("[y / Enter] タブを閉じる     [n / Esc] キャンセル");
  } else if (modal.kind === "confirm_delete_pane") {
    title = " ペイン (Block) 削除確認 ";
    accent = theme.danger;
    lines.push(`Tab:   ${modal.card.label}`);
    lines.push(`Pane:  ${formatPaneDisplayTitle(modal.pane)}`);
    lines.push(`場所:  ${formatLocationLabel(modal.pane.cwd, modal.pane.git) ?? "-"}`);
    if (modal.pane.status === "working" || modal.pane.status === "needs_you") {
      lines.push("");
      lines.push("! このペインではエージェントが稼働中です");
    }
    lines.push("");
    lines.push("[y / Enter] ペインを閉じる     [n / Esc] キャンセル");
  } else if (modal.kind === "confirm_clean_done") {
    title = ` DONE タブ一括削除 (${modal.cards.length}件) `;
    accent = theme.danger;
    for (const c of modal.cards.slice(0, 8)) {
      lines.push(`  • ${c.label}  (${c.locations[0] ?? "-"})`);
    }
    if (modal.cards.length > 8) {
      lines.push(`  ... 他 ${modal.cards.length - 8} 件`);
    }
    lines.push("");
    lines.push("[y / Enter] すべて閉じる     [n / Esc] キャンセル");
  } else if (modal.kind === "new_tab") {
    title = " 新規 Agent タブを作成 ";
    accent = theme.accent;
    const preset = AGENT_PRESETS[modal.presetIndex] ?? AGENT_PRESETS[0]!;
    const f0 = modal.focusField === 0 ? "▶" : " ";
    const f1 = modal.focusField === 1 ? "▶" : " ";
    const f2 = modal.focusField === 2 ? "▶" : " ";
    const f3 = modal.focusField === 3 ? "▶" : " ";
    lines.push(`${f0} Tab Name:    ${modal.name || "(auto)"}${modal.focusField === 0 ? "█" : ""}`);
    lines.push(`${f1} Directory:   ${modal.cwd || "~"}${modal.focusField === 1 ? "█" : ""}`);
    lines.push(`${f2} Agent:       ◀ ${preset.label} ▶  (←/→で切替)`);
    lines.push(`${f3} Auto-Delete: [${modal.autoDelete ? "x" : " "}] 完了後にタブを自動削除 (Space)`);
    lines.push("");
    lines.push("[Tab/↑↓] 項目移動   [Enter] 作成   [Esc] キャンセル");
  } else if (modal.kind === "help") {
    title = " REX KANBAN キー操作一覧 (セッション内タブ管理) ";
    accent = theme.accent;
    lines.push("h / l / ← / →   カラム間を移動");
    lines.push("j / k / ↑ / ↓   タブと展開中のペインを上下移動");
    lines.push("Tab / Shift+Tab カードがある次のカラムへ移動");
    lines.push("Enter           選択中のタブ (またはペイン) へジャンプ");
    lines.push("e / Space       複数ペインを持つタブのペイン一覧を開閉");
    lines.push("E               全タブのペイン一覧を一括開閉");
    lines.push("p               詳細とライブ出力プレビューを開閉");
    lines.push("d / x           選択中のタブ (またはペイン) を閉じる (1キー確認)");
    lines.push("D               DONE 列のタブを一括削除 (1キー確認)");
    lines.push("a               自動削除モード切替 (OFF → DONE → EXIT)");
    lines.push("A               選択タブの自動削除ピンを切替");
    lines.push("c               進行中の自動削除カウントダウンをキャンセル");
    lines.push("n               このセッションに新規 Agent タブを作成");
    lines.push("w               要対応 / 完了タブへ即ジャンプ");
    lines.push("b               4列看板 / サイドバー表示を切替");
    lines.push("i               IDLE 列の表示/非表示");
    lines.push("v               カード表示密度 (標準 / コンパクト) 切替");
    lines.push("/               タブ名 / 場所 / Agent でフィルタ");
    lines.push("q / Esc         終了");
  }

  const maxLineW = Math.max(displayWidth(title) + 4, ...lines.map((l) => displayWidth(l) + 4));
  const boxW = Math.min(cols - 4, Math.max(44, maxLineW + 2));
  const innerW = boxW - 2;
  const boxH = Math.min(rows - 2, lines.length + 4);
  const startRow = Math.max(1, Math.floor((rows - boxH) / 2));
  const startCol = Math.max(1, Math.floor((cols - boxW) / 2));

  const titleClip = truncateToWidth(title, innerW - 2);
  const borderLineTop =
    `${theme.modalBg}${accent}╭─${BOLD}${titleClip}${RESET}${theme.modalBg}${accent}` +
    `${"─".repeat(Math.max(0, innerW - 1 - displayWidth(titleClip)))}╮${RESET}`;
  const borderLineBottom = `${theme.modalBg}${accent}╰${"─".repeat(innerW)}╯${RESET}`;

  const modalRows: string[] = [borderLineTop];
  modalRows.push(`${theme.modalBg}${accent}│${" ".repeat(innerW)}│${RESET}`);
  const maxBodyLines = Math.max(1, boxH - 4);
  for (let i = 0; i < maxBodyLines; i++) {
    const text = lines[i] ?? "";
    const clipped = fitToWidth(` ${text}`, innerW);
    modalRows.push(`${theme.modalBg}${accent}│${theme.fg}${clipped}${accent}│${RESET}`);
  }
  modalRows.push(`${theme.modalBg}${accent}│${" ".repeat(innerW)}│${RESET}`);
  modalRows.push(borderLineBottom);

  for (let i = 0; i < modalRows.length; i++) {
    const r = startRow + i;
    if (r >= 1 && r <= rows) {
      rowsBuf[r - 1] = `${rowsBuf[r - 1]}${moveTo(r, startCol)}${modalRows[i]}`;
    }
  }
}

export function renderBoard(state: RenderState, cols: number, rows: number): RenderOutput {
  const safeCols = Math.max(40, cols);
  const safeRows = Math.max(12, rows);
  const theme = getTheme(state.themeName);
  const hitRegions: HitRegion[] = [];

  const headerLine = renderHeader(state, safeCols, theme);

  const drawerRows = state.previewOpen ? Math.max(7, Math.min(16, Math.floor(safeRows * 0.36))) : 0;
  const boardHeight = Math.max(6, safeRows - 2 - drawerRows);

  const allVisible = state.visibleColumns.length > 0 ? state.visibleColumns : COLUMN_ORDER;
  const minColW = 24;
  const maxSideBySide = Math.max(1, Math.floor((safeCols + 1) / (minColW + 1)));
  let shownCols = allVisible;

  if (allVisible.length > maxSideBySide) {
    const selIdx = Math.max(0, allVisible.indexOf(state.selectedColumn));
    const start = Math.max(0, Math.min(selIdx, allVisible.length - maxSideBySide));
    shownCols = allVisible.slice(start, start + maxSideBySide);
  }

  const colCount = shownCols.length;
  const gapTotal = colCount - 1;
  const baseColW = Math.floor((safeCols - gapTotal) / colCount);
  const colWidths = shownCols.map((_, i) =>
    i === colCount - 1 ? safeCols - gapTotal - baseColW * (colCount - 1) : baseColW,
  );

  // Resolve selected tab & pane for footer/preview
  const selTarget = state.selectedTargetByColumn[state.selectedColumn] ?? null;
  const selectedCard = selTarget
    ? state.cards.find((c) => c.windowId === selTarget.windowId) ?? null
    : getColumnCards(state.cards, state.selectedColumn, state.filterText)[0] ?? null;
  const selectedPane =
    selTarget?.kind === "pane" && selectedCard
      ? selectedCard.panes.find((p) => p.blockId === selTarget.blockId) ?? null
      : null;

  const columnBuffers: string[][] = [];
  let currentLeftCol = 1;

  for (let ci = 0; ci < colCount; ci++) {
    const colId = shownCols[ci]!;
    const colW = colWidths[ci]!;
    const colStyle = theme.columns[colId];
    const isSelectedCol = colId === state.selectedColumn;
    const colCards = getColumnCards(state.cards, colId, state.filterText);
    const colSelTarget = state.selectedTargetByColumn[colId] ?? null;

    const buf: string[] = [];

    const headerTitle = ` ${colStyle.badge} ${COLUMN_TITLES[colId]} (${colCards.length})`;
    const activeMark = isSelectedCol ? "◆ " : "  ";
    const colHeaderText = fitToWidth(
      headerTitle + " ".repeat(Math.max(0, colW - displayWidth(headerTitle) - displayWidth(activeMark))) + activeMark,
      colW,
    );
    buf.push(
      `${isSelectedCol ? colStyle.bg : theme.headerBg}${BOLD}${colStyle.fg}${colHeaderText}${RESET}`,
    );

    hitRegions.push({
      kind: "column",
      column: colId,
      rowStart: 2,
      rowEnd: 1 + boardHeight,
      colStart: currentLeftCol,
      colEnd: currentLeftCol + colW - 1,
    });

    const availBody = Math.max(1, boardHeight - 1);

    if (colCards.length === 0) {
      buf.push(`${theme.bg}${theme.fgDim}${fitToWidth("  (なし)", colW)}${RESET}`);
    } else {
      const flatLines: CardRenderedLine[] = [];
      let selectedStart = -1;
      let selectedEnd = -1;

      for (const card of colCards) {
        const cardLines = renderTabCardBlock(
          card,
          colW,
          isSelectedCol,
          colSelTarget,
          state.expandedWindowIds.has(card.windowId),
          state.compactMode,
          state.now,
          theme,
        );
        for (const cl of cardLines) {
          const idx = flatLines.length;
          flatLines.push(cl);
          if (isSelectedCol && colSelTarget && navTargetsEqual(cl.target, colSelTarget)) {
            if (selectedStart === -1) selectedStart = idx;
            selectedEnd = idx;
          }
        }
      }

      let scrollLine = 0;
      if (flatLines.length > availBody && selectedStart !== -1) {
        if (selectedEnd >= availBody) {
          scrollLine = Math.min(
            Math.max(0, selectedStart - 1),
            Math.max(0, flatLines.length - availBody),
          );
        }
      }

      const targetBounds = new Map<
        string,
        { target: NavTarget; rowStart: number; rowEnd: number }
      >();

      const hasMoreBelow = scrollLine + availBody < flatLines.length;
      const visibleCount = hasMoreBelow ? Math.max(1, availBody - 1) : availBody;

      for (let r = 0; r < visibleCount; r++) {
        const entry = flatLines[scrollLine + r];
        if (!entry) break;
        buf.push(entry.text);
        const screenRow = 2 + (buf.length - 1);
        const key = `${entry.target.kind}:${entry.target.windowId}:${entry.target.blockId ?? ""}`;
        const cur = targetBounds.get(key);
        if (!cur) {
          targetBounds.set(key, { target: entry.target, rowStart: screenRow, rowEnd: screenRow });
        } else {
          cur.rowEnd = screenRow;
        }
      }

      if (hasMoreBelow) {
        buf.push(`${theme.bg}${theme.fgDim}${fitToWidth("  ↓ scroll for more", colW)}${RESET}`);
      }

      for (const b of targetBounds.values()) {
        hitRegions.push({
          kind: b.target.kind === "pane" ? "pane" : "card",
          column: colId,
          windowId: b.target.windowId,
          blockId: b.target.blockId,
          rowStart: b.rowStart,
          rowEnd: b.rowEnd,
          colStart: currentLeftCol,
          colEnd: currentLeftCol + colW - 1,
        });
      }
    }

    while (buf.length < boardHeight) {
      buf.push(`${theme.bg}${" ".repeat(colW)}${RESET}`);
    }

    columnBuffers.push(buf);
    currentLeftCol += colW + 1;
  }

  const screenRows: string[] = [headerLine];
  for (let r = 0; r < boardHeight; r++) {
    const parts: string[] = [];
    for (let ci = 0; ci < colCount; ci++) {
      parts.push(columnBuffers[ci]![r]!);
    }
    screenRows.push(parts.join(`${theme.bg}${theme.border}│${RESET}`));
  }

  if (state.previewOpen) {
    const drawer = renderPreviewDrawer(
      selectedCard,
      selectedPane,
      state.previewLines,
      safeCols,
      drawerRows,
      theme,
    );
    for (const dl of drawer) {
      screenRows.push(dl);
    }
  }

  screenRows.push(renderFooter(state, selectedCard, selectedPane, safeCols, theme));

  while (screenRows.length < safeRows) {
    screenRows.push(`${theme.bg}${" ".repeat(safeCols)}${RESET}`);
  }

  const numbered = screenRows.slice(0, safeRows).map((line, i) => `${moveTo(i + 1, 1)}${line}`);

  if (state.modal) {
    overlayModal(numbered, state.modal, safeCols, safeRows, theme);
  }

  const frame = `${SYNC_BEGIN}${numbered.join("")}${SYNC_END}`;
  return { frame, hitRegions };
}
