import type { AutoDeleteMode, KanbanColumnId, TabCard } from "../core/types.js";
import { formatLocationLabel } from "../core/tracker.js";
import { BOLD, DIM, moveTo, RESET, SYNC_BEGIN, SYNC_END } from "./ansi.js";
import {
  AGENT_PRESETS,
  formatPaneDisplayTitle,
  matchesTabFilter,
  navTargetsEqual,
  paneStatusToColumn,
  summarizeAgentList,
  type ActiveModal,
  type HitRegion,
  type NavTarget,
  type RenderOutput,
} from "./renderer.js";
import { getTheme, type ThemePalette } from "./theme.js";
import { displayWidth, fitToWidth, formatDurationCompact, truncateToWidth } from "./width.js";

export const SIDEBAR_GROUP_ORDER: KanbanColumnId[] = ["needs_you", "running", "done", "idle"];

const GROUP_LABELS: Record<KanbanColumnId, string> = {
  needs_you: "NEEDS YOU",
  running: "RUNNING",
  done: "DONE",
  idle: "IDLE",
};

export interface SidebarRenderState {
  sessionLabel: string | null;
  cards: TabCard[];
  selectedTarget: NavTarget | null;
  expandedWindowIds: Set<string>;
  autoDeleteMode: AutoDeleteMode;
  autoDeleteDelaySec: number;
  hideIdle: boolean;
  compactMode: boolean;
  themeName: "dark" | "light";
  streamConnected: boolean;
  filterText: string;
  filterActive: boolean;
  modal: ActiveModal;
  statusToast: string | null;
  now: number;
}

export function getOrderedSidebarCards(
  cards: TabCard[],
  hideIdle: boolean,
  filterText: string,
): TabCard[] {
  const groups = hideIdle
    ? SIDEBAR_GROUP_ORDER.filter((g) => g !== "idle")
    : SIDEBAR_GROUP_ORDER;

  const out: TabCard[] = [];
  for (const g of groups) {
    for (const c of cards) {
      if (c.column !== g) continue;
      if (!matchesTabFilter(c, filterText)) continue;
      out.push(c);
    }
  }
  return out;
}

export function getOrderedSidebarTargets(
  cards: TabCard[],
  expandedWindowIds: Set<string>,
  hideIdle: boolean,
  filterText: string,
): NavTarget[] {
  const out: NavTarget[] = [];
  for (const c of getOrderedSidebarCards(cards, hideIdle, filterText)) {
    out.push({ kind: "tab", windowId: c.windowId });
    if (expandedWindowIds.has(c.windowId) && c.panes.length > 1) {
      for (const p of c.panes) {
        out.push({ kind: "pane", windowId: c.windowId, blockId: p.blockId });
      }
    }
  }
  return out;
}

function renderSidebarHeader(
  state: SidebarRenderState,
  cols: number,
  theme: ThemePalette,
): string {
  let runCount = 0;
  let needCount = 0;
  let doneCount = 0;
  for (const c of state.cards) {
    if (c.column === "running") runCount++;
    else if (c.column === "needs_you") needCount++;
    else if (c.column === "done") doneCount++;
  }

  const dot = state.streamConnected ? `${theme.success}●` : `${theme.fgDim}○`;
  const autoTag =
    state.autoDeleteMode === "off"
      ? ""
      : state.autoDeleteMode === "on_done"
        ? ` ${theme.warn}AUTO:D`
        : ` ${theme.warn}AUTO:X`;
  const right = `${autoTag} ${dot} `;
  const rightW = displayWidth(right);

  const countsStr = `●${runCount} ▲${needCount} ✓${doneCount}`;
  const titleMaxW = Math.max(4, cols - rightW - displayWidth(countsStr) - 3);
  const titleLabel = truncateToWidth(state.sessionLabel || "TABS", titleMaxW);

  const left =
    needCount > 0
      ? `${theme.columns.needs_you.bg}${BOLD}${theme.danger} ▲ ${needCount} NEED ${RESET}${theme.headerBg} ${theme.columns.running.fg}●${runCount} ${theme.success}✓${doneCount}`
      : `${theme.headerBg}${BOLD}${theme.accent} ${titleLabel} ${RESET}${theme.headerBg}${theme.columns.running.fg}●${runCount} ${theme.columns.needs_you.fg}▲${needCount} ${theme.success}✓${doneCount}`;

  const leftW = displayWidth(left);

  if (leftW + rightW <= cols) {
    return `${theme.headerBg}${left}${theme.headerBg}${" ".repeat(cols - leftW - rightW)}${right}${RESET}`;
  }

  const fallback = fitToWidth(` ${state.sessionLabel || "TABS"} ●${runCount} ▲${needCount} ✓${doneCount}`, cols);
  return `${theme.headerBg}${BOLD}${theme.fg}${fallback}${RESET}`;
}

function renderSidebarFooter(
  state: SidebarRenderState,
  cols: number,
  theme: ThemePalette,
): string {
  if (state.filterActive) {
    const line = ` /${state.filterText}█`;
    return `${theme.footerBg}${theme.accent}${fitToWidth(line, cols)}${RESET}`;
  }

  if (state.statusToast) {
    return `${theme.footerBg}${BOLD}${theme.warn}${fitToWidth(` ${state.statusToast}`, cols)}${RESET}`;
  }

  const hints =
    cols >= 36
      ? " 1-9/⏎:jump n:new d:del a:auto b:board"
      : " 1-9/⏎ n:new d:del b:board ?";
  return `${theme.footerBg}${theme.fgMuted}${fitToWidth(hints, cols)}${RESET}`;
}

interface SidebarFlatLine {
  line: string;
  target?: NavTarget;
  column?: KanbanColumnId;
}

function buildSidebarTabLines(
  card: TabCard,
  index1Based: number,
  selectedTarget: NavTarget | null,
  isExpanded: boolean,
  compact: boolean,
  cols: number,
  now: number,
  theme: ThemePalette,
): SidebarFlatLine[] {
  const colStyle = theme.columns[card.column];
  const tabTarget: NavTarget = { kind: "tab", windowId: card.windowId };
  const isTabSelected = navTargetsEqual(selectedTarget, tabTarget);
  const rowBg = isTabSelected ? theme.cardSelectedBg : theme.bg;
  const barChar =
    isTabSelected || card.column === "needs_you"
      ? "┃"
      : card.column === "running" || card.column === "done"
        ? "│"
        : " ";
  const barColor = isTabSelected ? theme.borderSelected : colStyle.fg;
  const innerW = Math.max(8, cols - 1);

  const mkRow = (content: string, bg = rowBg, bar = barChar, bColor = barColor): string => {
    const w = displayWidth(content);
    const pad = w < innerW ? " ".repeat(innerW - w) : "";
    return `${bg}${bColor}${bar}${RESET}${bg}${content}${bg}${pad}${RESET}`;
  };

  // Line 1: [digit/▶] [chevron if >1p] [status] [tab label] [pin + age]
  const digit = index1Based <= 9 ? `${index1Based}` : " ";
  const prefixMark = card.isActive ? "▶" : digit;
  const hasMultiPanes = card.panes.length > 1;
  const chevron = hasMultiPanes ? (isExpanded ? "▾" : "▸") : " ";
  const age = formatDurationCompact(now - (card.completedAt ?? card.lastActivityAt));
  const pinTag = card.autoDeletePinned ? "[A]" : "";
  const rightMeta = `${pinTag}${pinTag ? " " : ""}${age} `;
  const rightW = displayWidth(rightMeta);
  const leftPrefix = `${prefixMark}${chevron}${colStyle.badge} `;
  const leftPrefixW = displayWidth(leftPrefix);
  const labelMaxW = Math.max(4, innerW - leftPrefixW - rightW - 1);
  const labelText = truncateToWidth(card.label, labelMaxW);
  const gap1 = Math.max(1, innerW - leftPrefixW - displayWidth(labelText) - rightW);

  const line1 =
    `${card.isActive ? theme.accent : theme.fgDim}${prefixMark}` +
    `${theme.fgMuted}${chevron}` +
    `${colStyle.fg}${colStyle.badge} ` +
    `${BOLD}${isTabSelected ? colStyle.fg : theme.fg}${labelText}${RESET}${rowBg}` +
    `${" ".repeat(gap1)}` +
    `${card.autoDeletePinned ? theme.warn : theme.fgDim}${rightMeta}${RESET}`;

  const agentStr = summarizeAgentList(
    card.agents,
    card.panes,
    card.column === "done" && card.completionTrigger === "exit",
  );
  const paneTag = card.paneCount > 1 ? ` [${card.paneCount}p]` : "";
  const loc = card.locations[0] ?? "-";
  const line2 = `  ${theme.fgMuted}${truncateToWidth(`${agentStr}${paneTag} · ${loc}`, Math.max(4, innerW - 3))}${RESET}`;

  const out: SidebarFlatLine[] = [
    { line: mkRow(line1), target: tabTarget, column: card.column },
    { line: mkRow(line2), target: tabTarget, column: card.column },
  ];

  if (card.autoDeleteAt !== null) {
    const rem = Math.max(0, Math.ceil((card.autoDeleteAt - now) / 1000));
    const cd = truncateToWidth(`* AUTO-DEL ${rem}s [c]`, Math.max(4, innerW - 3));
    out.push({
      line: mkRow(`  ${BOLD}${theme.warn}${cd}${RESET}`),
      target: tabTarget,
      column: card.column,
    });
  } else if (!compact && !(isExpanded && hasMultiPanes)) {
    if (card.column === "needs_you" && (card.headline || card.reasonBadge)) {
      const msg = card.headline
        ? `${card.reasonBadge ? `[${card.reasonBadge}] ` : ""}${card.headline}`
        : `[${card.reasonBadge}]`;
      out.push({
        line: mkRow(`  ${theme.danger}${truncateToWidth(`↳ ${msg}`, Math.max(4, innerW - 3))}${RESET}`),
        target: tabTarget,
        column: card.column,
      });
    } else if (card.headline && card.column === "running") {
      out.push({
        line: mkRow(`  ${DIM}${theme.fg}${truncateToWidth(`↳ ${card.headline}`, Math.max(4, innerW - 3))}${RESET}`),
        target: tabTarget,
        column: card.column,
      });
    } else if (card.column === "done" && !card.containsSelfBlock) {
      const doneMsg = card.autoDeleteCancelled ? "キャンセル済 [d:削除]" : "完了 [d:1キー削除]";
      out.push({
        line: mkRow(`  ${theme.success}${truncateToWidth(doneMsg, Math.max(4, innerW - 3))}${RESET}`),
        target: tabTarget,
        column: card.column,
      });
    }
  }

  // Accordion Pane rows (only for multi-pane tabs when expanded)
  if (isExpanded && hasMultiPanes) {
    for (let pi = 0; pi < card.panes.length; pi++) {
      const pane = card.panes[pi]!;
      const paneTarget: NavTarget = {
        kind: "pane",
        windowId: card.windowId,
        blockId: pane.blockId,
      };
      const isPaneSelected = navTargetsEqual(selectedTarget, paneTarget);
      const pBg = isPaneSelected ? theme.cardSelectedBg : theme.bg;
      const pStyle = theme.columns[paneStatusToColumn(pane.status)];
      const pBar = isPaneSelected ? "┃" : "│";
      const pBarColor = isPaneSelected ? theme.borderSelected : theme.border;
      const branch = pi === card.panes.length - 1 ? "└" : "├";
      const cont = pi === card.panes.length - 1 ? " " : "│";
      const selMark = isPaneSelected ? "▶" : branch;
      const focusTag = pane.isFocused ? " *" : "";

      const pTitle = truncateToWidth(
        `${formatPaneDisplayTitle(pane)}${focusTag}`,
        Math.max(4, innerW - 7),
      );
      const pLine1 =
        `  ${isPaneSelected ? theme.accent : theme.fgDim}${selMark} ` +
        `${pStyle.fg}${pStyle.badge} ` +
        `${isPaneSelected ? BOLD + pStyle.fg : theme.fg}${pTitle}${RESET}`;
      out.push({
        line: mkRow(pLine1, pBg, pBar, pBarColor),
        target: paneTarget,
        column: card.column,
      });

      const pLoc = formatLocationLabel(pane.cwd, pane.git) ?? "-";
      const pMeta = truncateToWidth(
        pane.statusMessage ? `${pane.statusMessage} · ${pLoc}` : pLoc,
        Math.max(4, innerW - 7),
      );
      const pLine2 = `  ${theme.fgDim}${cont}   ${theme.fgMuted}${pMeta}${RESET}`;
      out.push({
        line: mkRow(pLine2, pBg, pBar, pBarColor),
        target: paneTarget,
        column: card.column,
      });
    }
  }

  return out;
}

function renderInlineModal(
  modal: NonNullable<ActiveModal>,
  cols: number,
  theme: ThemePalette,
): string[] {
  const innerW = Math.max(10, cols - 2);
  let title = "";
  let accent = theme.accent;
  const body: string[] = [];

  if (modal.kind === "confirm_delete_tab") {
    title = " タブ削除確認 ";
    accent = theme.danger;
    body.push(`${modal.card.label} (${modal.card.paneCount}p)`);
    body.push(`場所: ${modal.card.locations[0] ?? "-"}`);
    if (modal.card.column === "running" || modal.card.column === "needs_you") {
      body.push("! 稼働中のAgentあり");
    }
    if (modal.card.containsSelfBlock) {
      body.push("! rex-kanban のタブです");
    }
    body.push("[y/⏎]閉じる [n/Esc]戻");
  } else if (modal.kind === "confirm_delete_pane") {
    title = " ペイン削除確認 ";
    accent = theme.danger;
    body.push(`${modal.card.label} / ${formatPaneDisplayTitle(modal.pane)}`);
    body.push(`場所: ${formatLocationLabel(modal.pane.cwd, modal.pane.git) ?? "-"}`);
    if (modal.pane.status === "working" || modal.pane.status === "needs_you") {
      body.push("! 稼働中のAgentあり");
    }
    body.push("[y/⏎]閉じる [n/Esc]戻");
  } else if (modal.kind === "confirm_clean_done") {
    title = ` DONE削除 (${modal.cards.length}) `;
    accent = theme.danger;
    for (const c of modal.cards.slice(0, 4)) {
      body.push(`• ${c.label}`);
    }
    if (modal.cards.length > 4) {
      body.push(`...+${modal.cards.length - 4}`);
    }
    body.push("[y/⏎]全削除 [n/Esc]戻");
  } else if (modal.kind === "new_tab") {
    title = " 新規タブ ";
    accent = theme.accent;
    const preset = AGENT_PRESETS[modal.presetIndex] ?? AGENT_PRESETS[0]!;
    body.push(`${modal.focusField === 0 ? "▶" : " "}名:${modal.name || "(auto)"}${modal.focusField === 0 ? "█" : ""}`);
    body.push(`${modal.focusField === 1 ? "▶" : " "}場:${modal.cwd || "~"}${modal.focusField === 1 ? "█" : ""}`);
    body.push(`${modal.focusField === 2 ? "▶" : " "}種:${preset.id} (←→)`);
    body.push(`${modal.focusField === 3 ? "▶" : " "}自動削除:[${modal.autoDelete ? "x" : " "}]`);
    body.push("[Tab]移動 [⏎]作成");
  } else if (modal.kind === "help") {
    title = " Sidebar Keys ";
    accent = theme.accent;
    body.push("Click/⏎/1-9 タブへ移動");
    body.push("j/k   タブ/ペイン移動");
    body.push("e/E   ペイン展開/全展開");
    body.push("w     要対応へジャンプ");
    body.push("d/D   削除 / Done全削除");
    body.push("a/A/c 自動削除切替/ピン");
    body.push("b     4列看板へ切替");
    body.push("n/i// 新規タブ/Idle/検索");
    body.push("q/Esc 閉じる");
  }

  const titleClip = truncateToWidth(title, Math.max(4, innerW - 2));
  const fill = Math.max(0, innerW - 1 - displayWidth(titleClip));
  const out: string[] = [
    `${theme.modalBg}${accent}╭─${BOLD}${titleClip}${RESET}${theme.modalBg}${accent}${"─".repeat(fill)}╮${RESET}`,
  ];
  for (const line of body) {
    out.push(`${theme.modalBg}${accent}│${theme.fg}${fitToWidth(` ${line}`, innerW)}${accent}│${RESET}`);
  }
  out.push(`${theme.modalBg}${accent}╰${"─".repeat(innerW)}╯${RESET}`);
  return out;
}

export function renderSidebar(
  state: SidebarRenderState,
  cols: number,
  rows: number,
): RenderOutput {
  const safeCols = Math.max(20, cols);
  const safeRows = Math.max(10, rows);
  const theme = getTheme(state.themeName);
  const hitRegions: HitRegion[] = [];

  const headerLine = renderSidebarHeader(state, safeCols, theme);
  const footerLine = renderSidebarFooter(state, safeCols, theme);
  const modalLines = state.modal ? renderInlineModal(state.modal, safeCols, theme) : [];

  const bodyHeight = Math.max(3, safeRows - 2 - modalLines.length);
  const ordered = getOrderedSidebarCards(state.cards, state.hideIdle, state.filterText);

  const flatLines: SidebarFlatLine[] = [];
  let lastGroup: KanbanColumnId | null = null;
  let selectedStart = -1;
  let selectedEnd = -1;

  for (let i = 0; i < ordered.length; i++) {
    const card = ordered[i]!;
    if (card.column !== lastGroup) {
      lastGroup = card.column;
      const gStyle = theme.columns[card.column];
      const gCount = ordered.filter((c) => c.column === card.column).length;
      const gTitle = ` ${GROUP_LABELS[card.column]} (${gCount}) `;
      const ruleW = Math.max(0, safeCols - displayWidth(gTitle) - 1);
      flatLines.push({
        line: `${theme.bg}${theme.fgDim}─${BOLD}${gStyle.fg}${gTitle}${RESET}${theme.bg}${theme.fgDim}${"─".repeat(ruleW)}${RESET}`,
      });
    }

    const itemLines = buildSidebarTabLines(
      card,
      i + 1,
      state.selectedTarget,
      state.expandedWindowIds.has(card.windowId),
      state.compactMode,
      safeCols,
      state.now,
      theme,
    );
    for (const entry of itemLines) {
      const idx = flatLines.length;
      flatLines.push(entry);
      if (state.selectedTarget && entry.target && navTargetsEqual(entry.target, state.selectedTarget)) {
        if (selectedStart === -1) selectedStart = idx;
        selectedEnd = idx;
      }
    }
  }

  let scrollLine = 0;
  if (flatLines.length > bodyHeight && selectedStart !== -1) {
    if (selectedEnd >= bodyHeight) {
      scrollLine = Math.min(
        Math.max(0, selectedStart - 2),
        Math.max(0, flatLines.length - bodyHeight),
      );
    }
  }

  const bodyRows: string[] = [];
  if (flatLines.length === 0) {
    bodyRows.push(`${theme.bg}${theme.fgDim}${fitToWidth("  タブなし", safeCols)}${RESET}`);
  } else {
    const targetBounds = new Map<
      string,
      { target: NavTarget; column: KanbanColumnId; rowStart: number; rowEnd: number }
    >();
    for (let r = 0; r < bodyHeight; r++) {
      const entry = flatLines[scrollLine + r];
      if (!entry) break;
      bodyRows.push(entry.line);
      if (entry.target && entry.column) {
        const screenRow = 2 + r;
        const key = `${entry.target.kind}:${entry.target.windowId}:${entry.target.blockId ?? ""}`;
        const cur = targetBounds.get(key);
        if (!cur) {
          targetBounds.set(key, {
            target: entry.target,
            column: entry.column,
            rowStart: screenRow,
            rowEnd: screenRow,
          });
        } else {
          cur.rowEnd = screenRow;
        }
      }
    }
    for (const b of targetBounds.values()) {
      hitRegions.push({
        kind: b.target.kind === "pane" ? "pane" : "card",
        column: b.column,
        windowId: b.target.windowId,
        blockId: b.target.blockId,
        rowStart: b.rowStart,
        rowEnd: b.rowEnd,
        colStart: 1,
        colEnd: safeCols,
      });
    }
  }

  while (bodyRows.length < bodyHeight) {
    bodyRows.push(`${theme.bg}${" ".repeat(safeCols)}${RESET}`);
  }

  const allRows: string[] = [headerLine, ...bodyRows, ...modalLines, footerLine];
  while (allRows.length < safeRows) {
    allRows.push(`${theme.bg}${" ".repeat(safeCols)}${RESET}`);
  }

  const numbered = allRows.slice(0, safeRows).map((line, idx) => `${moveTo(idx + 1, 1)}${line}`);
  return {
    frame: `${SYNC_BEGIN}${numbered.join("")}${SYNC_END}`,
    hitRegions,
  };
}
