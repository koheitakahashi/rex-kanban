import type {
  AgentState,
  PaneAgentInfo,
  ProgramStatusRecord,
  RawBlockSummary,
  RawProcessResult,
  RawSessionInspect,
  RawSessionSnapshot,
  RawWindowSummary,
  SelfSidebarLayoutInfo,
} from "../core/types.js";
import { findSelfSidebarLayoutInWindow, type RexClient } from "./client.js";
import { GitInfoResolver, normalizeFileUrlPwd } from "./git.js";

interface KnownAgentMatcher {
  kind: string;
  label: string;
  patterns: RegExp[];
}

const KNOWN_AGENTS: KnownAgentMatcher[] = [
  {
    kind: "antigravity",
    label: "Antigravity",
    patterns: [/^agy(\.|$)/i, /^antigravity$/i],
  },
  {
    kind: "claude",
    label: "Claude Code",
    patterns: [/^claude$/i, /^claude-code$/i],
  },
  {
    kind: "codex",
    label: "Codex",
    patterns: [/^codex$/i],
  },
  {
    kind: "opencode",
    label: "OpenCode",
    patterns: [/^opencode$/i],
  },
  {
    kind: "pi",
    label: "Pi",
    patterns: [/^pi$/i, /^pi-coding-agent$/i],
  },
  {
    kind: "gemini",
    label: "Gemini CLI",
    patterns: [/^gemini$/i],
  },
  {
    kind: "aider",
    label: "Aider",
    patterns: [/^aider$/i],
  },
  {
    kind: "amp",
    label: "Amp",
    patterns: [/^amp$/i],
  },
  {
    kind: "goose",
    label: "Goose",
    patterns: [/^goose$/i],
  },
  {
    kind: "copilot",
    label: "Copilot CLI",
    patterns: [/^copilot$/i],
  },
  {
    kind: "cursor",
    label: "Cursor Agent",
    patterns: [/^cursor-agent$/i],
  },
];

const SHELL_NAMES = new Set([
  "zsh",
  "-zsh",
  "bash",
  "-bash",
  "fish",
  "-fish",
  "sh",
  "-sh",
  "dash",
  "nu",
  "elvish",
  "tcsh",
  "csh",
  "login",
]);

const SPINNER_CHARS = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷⠁⠂⠄⡀⢀⠠⠐⠈✳✻✶✢✽⠐]/;

export function matchKnownAgent(name: string | null | undefined): { kind: string; label: string } | null {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  for (const matcher of KNOWN_AGENTS) {
    if (matcher.patterns.some((re) => re.test(trimmed))) {
      return { kind: matcher.kind, label: matcher.label };
    }
  }
  return null;
}

export function normalizeAppDisplayName(app: string): { kind: string; label: string } {
  const known = matchKnownAgent(app);
  if (known) return known;
  return { kind: app.toLowerCase(), label: app };
}

function mapStatusPriority(state: AgentState): number {
  switch (state) {
    case "needs_you":
      return 5;
    case "error":
      return 4;
    case "working":
      return 3;
    case "done":
      return 2;
    case "idle":
      return 1;
  }
}

export function normalizeProgramRecordState(rawState: string): AgentState {
  switch (rawState.toLowerCase()) {
    case "blocked":
    case "waiting":
    case "needs_attention":
      return "needs_you";
    case "error":
    case "failed":
      return "error";
    case "working":
    case "running":
    case "busy":
    case "in_progress":
      return "working";
    case "done":
    case "completed":
    case "finished":
    case "success":
      return "done";
    default:
      return "idle";
  }
}

export function pickMostImportantRecord(
  records: ProgramStatusRecord[],
): ProgramStatusRecord | null {
  if (records.length === 0) return null;
  let best = records[0]!;
  let bestPrio = mapStatusPriority(normalizeProgramRecordState(best.state));
  let bestTime = best.updated_at ? Date.parse(best.updated_at) || 0 : 0;

  for (let i = 1; i < records.length; i++) {
    const rec = records[i]!;
    const prio = mapStatusPriority(normalizeProgramRecordState(rec.state));
    const t = rec.updated_at ? Date.parse(rec.updated_at) || 0 : 0;
    if (prio > bestPrio || (prio === bestPrio && t > bestTime)) {
      best = rec;
      bestPrio = prio;
      bestTime = t;
    }
  }
  return best;
}

export function extractBlocksFromWindow(win: RawWindowSummary): RawBlockSummary[] {
  const out: RawBlockSummary[] = [];
  const seen = new Set<string>();
  const add = (blk: RawBlockSummary) => {
    if (!blk.block_id || seen.has(blk.block_id)) return;
    seen.add(blk.block_id);
    out.push(blk);
  };
  if (Array.isArray(win.layers)) {
    for (const layer of win.layers) {
      if (Array.isArray(layer.blocks)) {
        for (const blk of layer.blocks) add(blk);
      }
    }
  }
  if (Array.isArray(win.blocks)) {
    for (const blk of win.blocks) add(blk);
  }
  return out;
}

export function inferPaneAgentInfo(params: {
  block: RawBlockSummary;
  windowId: string;
  windowLabel: string;
  isFocused: boolean;
  isSelfBlock: boolean;
  proc: RawProcessResult | null;
  records: ProgramStatusRecord[];
  pwd: string | null;
  title: string | null;
}): PaneAgentInfo {
  const { block, windowId, windowLabel, isFocused, isSelfBlock, proc, records, pwd, title } = params;

  const fg = proc?.foreground ?? null;
  const fgName = fg?.name ?? null;
  const fgPid = fg?.pid ?? null;
  const lastExitCode = proc?.last_exit ? proc.last_exit.exit_code : null;

  // Determine CWD: prefer foreground process cwd, then non-login ancestor cwd, then OSC 7 pwd
  let cwd: string | null = fg?.cwd ?? null;
  if (!cwd && Array.isArray(proc?.ancestors)) {
    for (const anc of proc.ancestors) {
      if (anc.cwd) {
        cwd = anc.cwd;
        break;
      }
    }
  }
  if (!cwd) {
    cwd = normalizeFileUrlPwd(pwd);
  }

  const bestRecord = pickMostImportantRecord(records);

  // Detect agent identity
  let agentKind: string | null = null;
  let agentName: string | null = null;

  if (bestRecord && (bestRecord.effective_app || bestRecord.app)) {
    const norm = normalizeAppDisplayName((bestRecord.effective_app ?? bestRecord.app)!);
    agentKind = norm.kind;
    agentName = norm.label;
  }

  if (!agentName && fgName) {
    const matched = matchKnownAgent(fgName) ?? matchKnownAgent(fg?.argv0);
    if (matched) {
      agentKind = matched.kind;
      agentName = matched.label;
    }
  }

  // Also inspect ancestors (e.g., agent launched a subcommand like vitest / bash / node)
  if (!agentName && Array.isArray(proc?.ancestors)) {
    for (const anc of proc.ancestors) {
      const matched = matchKnownAgent(anc.name) ?? matchKnownAgent(anc.argv0);
      if (matched) {
        agentKind = matched.kind;
        agentName = matched.label;
        break;
      }
    }
  }

  // Also check title for Claude / Codex hints when process name is node/bun
  if (!agentName && title) {
    const lower = title.toLowerCase();
    if (lower.includes("claude")) {
      agentKind = "claude";
      agentName = "Claude Code";
    } else if (lower.includes("codex")) {
      agentKind = "codex";
      agentName = "Codex";
    } else if (lower.includes("opencode")) {
      agentKind = "opencode";
      agentName = "OpenCode";
    }
  }

  // Determine status
  let status: AgentState = "idle";
  let statusReason: string | null = null;
  let statusMessage: string | null = null;
  let progress: number | null = null;
  let updatedAt: number | null = null;

  if (bestRecord) {
    status = normalizeProgramRecordState(bestRecord.state);
    statusReason = bestRecord.kind ?? (status === "error" ? "error" : null);
    statusMessage = bestRecord.msg ?? bestRecord.title ?? null;
    progress = typeof bestRecord.progress === "number" ? bestRecord.progress : null;
    if (bestRecord.updated_at) {
      const parsed = Date.parse(bestRecord.updated_at);
      updatedAt = Number.isNaN(parsed) ? null : parsed;
    }
  } else if (agentName) {
    // Heuristic fallback when agent hasn't reported OSC 7501
    if (title) {
      if (title.includes("✳")) {
        status = "idle";
      } else if (SPINNER_CHARS.test(title)) {
        status = "working";
      } else if (fgName && !SHELL_NAMES.has(fgName) && matchKnownAgent(fgName) === null) {
        // Agent spawned a child tool (e.g. bash, npm, cargo)
        status = "working";
      } else {
        status = "idle";
      }
    } else if (fgName && !SHELL_NAMES.has(fgName) && matchKnownAgent(fgName) === null) {
      status = "working";
    }
    if (title && title !== fgName && title !== "zsh" && title !== "bash") {
      statusMessage = title.replace(/^[✳✻✶✢✽⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏\s]+/, "").trim() || null;
    }
  }

  return {
    blockId: block.block_id,
    windowId,
    windowLabel,
    blockLabel: block.label || "shell",
    isFocused,
    isSelfBlock,
    cwd,
    git: null,
    title,
    foregroundName: fgName,
    foregroundPid: fgPid,
    lastExitCode,
    agentName,
    agentKind,
    status,
    statusReason,
    statusMessage,
    progress,
    updatedAt,
    hasProgramStatus: bestRecord !== null,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export class RexCollector {
  private readonly rex: RexClient;
  private readonly gitResolver: GitInfoResolver;
  private selfBlockId: string | null;

  constructor(rex: RexClient, selfBlockId: string | null, gitResolver?: GitInfoResolver) {
    this.rex = rex;
    this.selfBlockId = selfBlockId;
    this.gitResolver = gitResolver ?? new GitInfoResolver();
  }

  setSelfBlockId(blockId: string | null): void {
    this.selfBlockId = blockId;
  }

  async collectSessionById(sessionId: string): Promise<RawSessionSnapshot | null> {
    const detail = await this.rex.inspectSession(sessionId);
    if (!detail) return null;
    return this.collectSession(detail.session_id || sessionId, detail.label, detail, Date.now());
  }

  async collectAll(): Promise<RawSessionSnapshot[]> {
    const sessions = await this.rex.listSessions();
    const inspected = await mapWithConcurrency(sessions, 6, async (s) => {
      const detail = await this.rex.inspectSession(s.session_id);
      return { summary: s, detail };
    });

    const now = Date.now();
    const snapshots = await mapWithConcurrency(inspected, 4, async ({ summary, detail }) => {
      return this.collectSession(summary.session_id, detail?.label ?? summary.label, detail, now);
    });

    return snapshots;
  }

  private async collectSession(
    sessionId: string,
    label: string,
    detail: RawSessionInspect | null,
    collectedAt: number,
  ): Promise<RawSessionSnapshot> {
    const windows = detail?.windows ?? [];
    const blockTasks: Array<{
      block: RawBlockSummary;
      windowId: string;
      windowLabel: string;
      isFocused: boolean;
    }> = [];

    for (const win of windows) {
      const blocks = extractBlocksFromWindow(win);
      for (const block of blocks) {
        if (block.creator_name !== "com.superlogical.terminal") continue;
        blockTasks.push({
          block,
          windowId: win.window_id,
          windowLabel: win.label || win.window_id.slice(-8),
          isFocused: win.focused_block_id === block.block_id,
        });
      }
    }

    const panes = await mapWithConcurrency(blockTasks, 8, async (task) => {
      const isSelfBlock =
        (this.selfBlockId !== null && task.block.block_id === this.selfBlockId) ||
        task.block.label === "rex-kanban" ||
        task.block.label === "rex-kanban-sidebar";

      if (isSelfBlock) {
        return inferPaneAgentInfo({
          block: task.block,
          windowId: task.windowId,
          windowLabel: task.windowLabel,
          isFocused: task.isFocused,
          isSelfBlock: true,
          proc: null,
          records: [],
          pwd: null,
          title: null,
        });
      }

      const [proc, records, pwd, title] = await Promise.all([
        this.rex.getBlockProcess(sessionId, task.block.block_id),
        this.rex.getBlockProgramStatus(sessionId, task.block.block_id),
        this.rex.getBlockPwd(sessionId, task.block.block_id),
        this.rex.getBlockTitle(sessionId, task.block.block_id),
      ]);

      const info = inferPaneAgentInfo({
        block: task.block,
        windowId: task.windowId,
        windowLabel: task.windowLabel,
        isFocused: task.isFocused,
        isSelfBlock,
        proc,
        records,
        pwd,
        title,
      });

      if (info.cwd && !isSelfBlock) {
        info.git = await this.gitResolver.resolve(info.cwd);
      }

      return info;
    });

    const activeWindowId = detail?.active_window_id ?? windows[0]?.window_id ?? null;
    const windowMetas = windows.map((w) => ({
      windowId: w.window_id,
      label: w.label || w.window_id.slice(-8),
      isActive: w.window_id === activeWindowId,
    }));

    let selfSidebarLayout: SelfSidebarLayoutInfo | null = null;
    if (this.selfBlockId) {
      for (const win of windows) {
        const info = findSelfSidebarLayoutInWindow(win, this.selfBlockId);
        if (info) {
          selfSidebarLayout = info;
          break;
        }
      }
    }

    return {
      sessionId,
      label: label || sessionId.slice(-8),
      activeWindowId,
      windowCount: windows.length,
      paneCount: panes.length,
      windows: windowMetas,
      panes,
      selfSidebarLayout,
      collectedAt,
    };
  }
}
