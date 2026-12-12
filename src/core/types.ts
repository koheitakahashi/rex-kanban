export type AgentState = "needs_you" | "working" | "done" | "error" | "idle";

export type KanbanColumnId = "running" | "needs_you" | "done" | "idle";

export type AutoDeleteMode = "off" | "on_done" | "on_exit";

export type CompletionTrigger = "done" | "exit" | "manual";

export type LayoutMode = "kanban" | "sidebar";

export interface GitLocation {
  repoRoot: string;
  repoName: string;
  branch: string;
  isWorktree: boolean;
  dirtyCount: number;
}

export interface ProgramStatusOwner {
  pid: number;
  name: string;
}

export interface ProgramStatusRecord {
  id?: string;
  state: string;
  kind?: string;
  app?: string;
  effective_app?: string;
  msg?: string;
  title?: string;
  progress?: number | null;
  updated_at?: string;
  owner?: ProgramStatusOwner | null;
}

export interface RawProcessEntry {
  pid: number;
  name: string;
  path?: string;
  invoked_path?: string;
  argv0?: string;
  cwd?: string;
}

export interface RawProcessResult {
  last_exit: { exit_code: number; error?: string } | null;
  child?: RawProcessEntry | null;
  foreground?: RawProcessEntry | null;
  ancestors?: RawProcessEntry[];
  home?: string;
}

export interface RawSessionSummary {
  session_id: string;
  label: string;
}

export interface RawBlockSummary {
  block_id: string;
  label: string;
  creator_name: string;
  flavor: string;
  host_id?: string;
  owner?: string;
}

export interface RawLayoutSplit {
  split_id: string;
  direction: "horizontal" | "vertical";
  ratio: number;
  before?: RawLayoutNode;
  after?: RawLayoutNode;
}

export interface RawLayoutNode {
  rect?: [number, number, number, number];
  block_id?: string;
  split?: RawLayoutSplit;
}

export interface RawLayerSummary {
  layer_id: string;
  kind: string;
  layout?: RawLayoutNode;
  blocks?: RawBlockSummary[];
}

export interface RawWindowSummary {
  window_id: string;
  label: string;
  focused_block_id?: string;
  layers?: RawLayerSummary[];
  blocks?: RawBlockSummary[];
}

export interface RawSessionInspect {
  revision?: number;
  session_id: string;
  label: string;
  active_window_id?: string;
  windows?: RawWindowSummary[];
}

export interface RawClientInfo {
  client_id: string;
  connection_state?: string;
  session_ids?: string[];
  info?: {
    kind?: string;
    platform?: string;
    name?: string;
    version?: string;
    label?: string;
  };
}

export interface PaneAgentInfo {
  blockId: string;
  windowId: string;
  windowLabel: string;
  blockLabel: string;
  isFocused: boolean;
  isSelfBlock: boolean;
  cwd: string | null;
  git: GitLocation | null;
  title: string | null;
  foregroundName: string | null;
  foregroundPid: number | null;
  lastExitCode: number | null;
  agentName: string | null;
  agentKind: string | null;
  status: AgentState;
  statusReason: string | null;
  statusMessage: string | null;
  progress: number | null;
  updatedAt: number | null;
  hasProgramStatus: boolean;
}

export interface RawWindowMeta {
  windowId: string;
  label: string;
  isActive: boolean;
}

export interface SelfSidebarLayoutInfo {
  windowId: string;
  paneCount: number;
  width: number;
  splitWidth: number;
  selfSide: "before" | "after";
  siblingBlockId: string;
}

export interface RawSessionSnapshot {
  sessionId: string;
  label: string;
  activeWindowId: string | null;
  windowCount: number;
  paneCount: number;
  windows: RawWindowMeta[];
  panes: PaneAgentInfo[];
  selfSidebarLayout?: SelfSidebarLayoutInfo | null;
  collectedAt: number;
}

export interface TabCard {
  windowId: string;
  sessionId: string;
  sessionLabel: string;
  label: string;
  column: KanbanColumnId;
  isActive: boolean;
  containsSelfBlock: boolean;
  paneCount: number;
  primaryBlockId: string | null;
  primaryCwd: string | null;
  primaryGit: GitLocation | null;
  locations: string[];
  agents: PaneAgentInfo[];
  panes: PaneAgentInfo[];
  headline: string | null;
  reasonBadge: string | null;
  lastActivityAt: number;
  completedAt: number | null;
  completionTrigger: CompletionTrigger | null;
  autoDeletePinned: boolean;
  autoDeleteAt: number | null;
  autoDeleteCancelled: boolean;
}

export interface PersistedState {
  autoDeleteMode: AutoDeleteMode;
  autoDeleteDelaySec: number;
  pinnedAutoDeleteWindows: string[];
  hideIdle: boolean;
  compactMode: boolean;
  theme: "dark" | "light";
  sidebarRatio?: number;
}

export interface RexStreamEvent {
  type: string;
  sessionId?: string;
  windowId?: string;
  blockId?: string;
  eventName?: string;
  payload?: Record<string, unknown>;
}

export interface BoardOptions {
  selfBlockId: string | null;
  sessionId: string | null;
  layout?: LayoutMode;
  stickySidebar?: boolean;
  sidebarSide?: "before" | "after";
  sidebarRatio?: number;
  server?: string;
  autoDeleteMode?: AutoDeleteMode;
  autoDeleteDelaySec?: number;
  hideIdle?: boolean;
  theme?: "dark" | "light";
  closeOnJump?: boolean;
  pollIntervalMs?: number;
}
