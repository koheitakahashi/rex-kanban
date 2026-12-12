import { execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import type {
  ProgramStatusRecord,
  RawClientInfo,
  RawLayoutNode,
  RawProcessResult,
  RawSessionInspect,
  RawSessionSummary,
  RawWindowSummary,
  RexStreamEvent,
  SelfSidebarLayoutInfo,
} from "../core/types.js";

const execFileAsync = promisify(execFile);

export interface RexClientOptions {
  bin?: string;
  server?: string;
  timeoutMs?: number;
}

export interface MoveBlockParams {
  sessionId: string;
  blockId: string;
  anchorBlockId: string;
  direction?: "horizontal" | "vertical";
  side?: "before" | "after";
  ratio?: number;
}

export interface ResizePaneParams {
  sessionId: string;
  beforeBlockId: string;
  afterBlockId: string;
  direction?: "horizontal" | "vertical";
  ratio: number;
}

export interface CreateWindowParams {
  sessionId: string;
  label?: string;
  cwd?: string;
  command?: string[];
  keepOpen?: boolean;
  interactive?: boolean;
  focus?: boolean;
}

export interface CreateSessionParams {
  label?: string;
  cwd?: string;
  command?: string[];
  keepOpen?: boolean;
  interactive?: boolean;
}

export interface CreatePaneParams {
  sessionId?: string | null;
  label?: string;
  cwd?: string;
  command?: string[];
  placement: "split" | "tab" | "session";
  interactive?: boolean;
}

export interface RexEventSubscription {
  close(): void;
}

export class RexClient {
  private readonly bin: string;
  private readonly server?: string;
  private readonly timeoutMs: number;
  private cachedAppClientId: string | null = null;

  constructor(options: RexClientOptions = {}) {
    this.bin = options.bin ?? "rex";
    this.server = options.server;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  private buildArgs(args: string[]): string[] {
    const out: string[] = [];
    if (this.server) {
      out.push("-S", this.server);
    }
    out.push("--color=never", ...args);
    return out;
  }

  async execRaw(args: string[], timeoutMs = this.timeoutMs): Promise<string> {
    const { stdout } = await execFileAsync(this.bin, this.buildArgs(args), {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  }

  async execJson<T>(args: string[], timeoutMs = this.timeoutMs): Promise<T> {
    const stdout = await this.execRaw(args, timeoutMs);
    return JSON.parse(stdout) as T;
  }

  async whoami(): Promise<{ session_id?: string; block_id?: string; window_id?: string } | null> {
    try {
      const raw = await this.execJson<Record<string, unknown>>(["whoami", "--json"]);
      const loc = (raw.location as Record<string, unknown> | undefined) ?? raw;
      return {
        session_id: typeof loc.session_id === "string" ? loc.session_id : undefined,
        block_id: typeof loc.block_id === "string" ? loc.block_id : undefined,
        window_id: typeof loc.window_id === "string" ? loc.window_id : undefined,
      };
    } catch {
      return null;
    }
  }

  async listSessions(): Promise<RawSessionSummary[]> {
    const res = await this.execJson<{ sessions?: RawSessionSummary[] }>(["ls", "--json"]);
    return Array.isArray(res.sessions) ? res.sessions : [];
  }

  async inspectSession(sessionId: string): Promise<RawSessionInspect | null> {
    try {
      return await this.execJson<RawSessionInspect>(["session", "inspect", sessionId, "--json"]);
    } catch {
      return null;
    }
  }

  async listClients(): Promise<RawClientInfo[]> {
    try {
      const res = await this.execJson<{ clients?: RawClientInfo[] }>(["client", "ls", "--json"]);
      return Array.isArray(res.clients) ? res.clients : [];
    } catch {
      return [];
    }
  }

  async getBlockProcess(sessionId: string, blockId: string): Promise<RawProcessResult | null> {
    try {
      return await this.execJson<RawProcessResult>([
        "block",
        "call",
        "-s",
        sessionId,
        "-b",
        blockId,
        "process",
        "{}",
      ]);
    } catch {
      return null;
    }
  }

  async getBlockProgramStatus(
    sessionId: string,
    blockId: string,
  ): Promise<ProgramStatusRecord[]> {
    try {
      const res = await this.execJson<{ records?: ProgramStatusRecord[] }>([
        "block",
        "call",
        "-s",
        sessionId,
        "-b",
        blockId,
        "program_status",
        "{}",
      ]);
      return Array.isArray(res.records) ? res.records : [];
    } catch {
      return [];
    }
  }

  async getBlockPwd(sessionId: string, blockId: string): Promise<string | null> {
    try {
      const res = await this.execJson<{ pwd?: string }>([
        "block",
        "call",
        "-s",
        sessionId,
        "-b",
        blockId,
        "pwd",
        "{}",
      ]);
      return typeof res.pwd === "string" ? res.pwd : null;
    } catch {
      return null;
    }
  }

  async getBlockTitle(sessionId: string, blockId: string): Promise<string | null> {
    try {
      const res = await this.execJson<{ title?: string }>([
        "block",
        "call",
        "-s",
        sessionId,
        "-b",
        blockId,
        "title",
        "{}",
      ]);
      return typeof res.title === "string" ? res.title : null;
    } catch {
      return null;
    }
  }

  async captureBlock(sessionId: string, blockId: string): Promise<string> {
    try {
      return await this.execRaw(["capture", "-s", sessionId, "-b", blockId, "--trim"], 4000);
    } catch {
      return "";
    }
  }

  private async resolveAppClientId(sessionId?: string): Promise<string | null> {
    if (this.cachedAppClientId) {
      return this.cachedAppClientId;
    }
    const clients = await this.listClients();
    const appClient =
      (sessionId
        ? clients.find(
            (c) =>
              c.info?.kind === "app" &&
              c.connection_state === "connected" &&
              c.session_ids?.includes(sessionId),
          )
        : undefined) ??
      clients.find((c) => c.info?.kind === "app" && c.connection_state === "connected") ??
      clients.find((c) => c.info?.kind === "app");

    this.cachedAppClientId = appClient?.client_id ?? null;
    return this.cachedAppClientId;
  }

  private async notifyAppSelectWindow(sessionId: string, windowId: string): Promise<boolean> {
    const clientId = await this.resolveAppClientId(sessionId);
    if (!clientId) return false;
    try {
      await this.execRaw(
        ["-C", clientId, "do", "session.select", `session_id=${sessionId}`, `window_id=${windowId}`],
        3000,
      );
      return true;
    } catch {
      // Retry once with fresh client list in case the cached client reconnected
      this.cachedAppClientId = null;
      const freshId = await this.resolveAppClientId(sessionId);
      if (!freshId || freshId === clientId) return false;
      try {
        await this.execRaw(
          ["-C", freshId, "do", "session.select", `session_id=${sessionId}`, `window_id=${windowId}`],
          3000,
        );
        return true;
      } catch {
        return false;
      }
    }
  }

  async jumpToWindow(
    sessionId: string,
    windowId: string,
    blockId?: string | null,
  ): Promise<{ ok: boolean; error?: string }> {
    let serverFocused = false;
    try {
      await this.execRaw(["window", "focus", "-s", sessionId, windowId], 3000);
      serverFocused = true;
    } catch {
      // Fall through to app client selection
    }

    // Also notify the connected Rex app client so the visible tab switches immediately
    const appSelected = await this.notifyAppSelectWindow(sessionId, windowId);

    // Focus the specific pane inside the target tab (after window selection so focus lands on the pane)
    if (blockId) {
      try {
        await this.execRaw(["focus", "-s", sessionId, blockId], 3000);
        serverFocused = true;
      } catch {
        // Focusing specific block is best-effort
      }
    }

    if (serverFocused || appSelected) {
      return { ok: true };
    }

    return this.jumpToSession(sessionId, windowId, blockId, true);
  }

  async jumpToSession(
    sessionId: string,
    windowId?: string | null,
    blockId?: string | null,
    isCurrentSession = false,
  ): Promise<{ ok: boolean; error?: string }> {
    // Same-session jump works directly via server focus without needing app Remote Control
    if (isCurrentSession && blockId) {
      try {
        await this.execRaw(["focus", "-s", sessionId, blockId], 3000);
        return { ok: true };
      } catch {
        // Fall through to app client session.select
      }
    }

    try {
      const clients = await this.listClients();
      const appClient =
        clients.find((c) => c.info?.kind === "app" && c.connection_state === "connected") ??
        clients.find((c) => c.info?.kind === "app");

      if (!appClient) {
        return { ok: false, error: "接続中の Rex アプリクライアントが見つかりません" };
      }

      const doArgs = ["-C", appClient.client_id, "do", "session.select", `session_id=${sessionId}`];
      if (windowId) {
        doArgs.push(`window_id=${windowId}`);
      }
      await this.execRaw(doArgs, 5000);

      if (blockId) {
        try {
          await this.execRaw(["focus", "-s", sessionId, blockId], 3000);
        } catch {
          // Focusing block is best-effort after session selection
        }
      }
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      const msg = stderr || (err instanceof Error ? err.message : String(err));
      if (/not accepting actions|remote control/i.test(msg)) {
        return {
          ok: false,
          error: "Rex設定 > General > Remote Control をONにしてください",
        };
      }
      return { ok: false, error: msg };
    }
  }

  async focusBlock(
    sessionId: string,
    blockId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.execRaw(["focus", "-s", sessionId, blockId], 3000);
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async moveBlock(params: MoveBlockParams): Promise<{ ok: boolean; error?: string }> {
    try {
      const payload: Record<string, unknown> = {
        session_id: params.sessionId,
        block_id: params.blockId,
        anchor_block_id: params.anchorBlockId,
        direction: params.direction ?? "horizontal",
        side: params.side ?? "before",
      };
      if (typeof params.ratio === "number" && params.ratio > 0 && params.ratio < 1) {
        payload.ratio = params.ratio;
      }
      await this.execRaw(
        ["api", "call", "-s", params.sessionId, "session.move_block", JSON.stringify(payload)],
        5000,
      );
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async resizePane(params: ResizePaneParams): Promise<{ ok: boolean; error?: string }> {
    try {
      const ratio = Math.max(0.05, Math.min(0.95, params.ratio));
      const payload = {
        session_id: params.sessionId,
        direction: params.direction ?? "horizontal",
        before_block_id: params.beforeBlockId,
        after_block_id: params.afterBlockId,
        ratio,
      };
      await this.execRaw(
        ["api", "call", "-s", params.sessionId, "session.resize_pane", JSON.stringify(payload)],
        5000,
      );
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async closeWindow(
    sessionId: string,
    windowId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.execRaw(["window", "close", "-s", sessionId, windowId], 5000);
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async closeBlock(
    sessionId: string,
    blockId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.execRaw(["block", "close", "-s", sessionId, blockId], 5000);
      return { ok: true };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async destroySession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.execRaw(["kill", sessionId], 5000);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async createPane(
    params: CreatePaneParams,
  ): Promise<{ ok: boolean; blockId?: string; sessionId?: string; error?: string }> {
    if (params.placement === "session" || !params.sessionId) {
      return this.createSession({
        label: params.label,
        cwd: params.cwd,
        command: params.command,
        interactive: params.interactive,
      });
    }

    try {
      const args: string[] = ["run", "-s", params.sessionId];
      if (params.placement === "split") {
        args.push("--split=right");
      }
      if (params.cwd && params.cwd.trim().length > 0) {
        args.push("--cwd", params.cwd.trim());
      }
      if (params.label && params.label.trim().length > 0) {
        args.push("--label", params.label.trim());
      }
      if (params.interactive && params.command && params.command.length > 0) {
        args.push("--interactive");
      }
      args.push("--json");
      if (params.command && params.command.length > 0) {
        args.push("--", ...params.command);
      } else {
        args.push("--", process.env.SHELL || "/bin/zsh");
      }

      const res = await this.execJson<{
        block_id?: string;
        block_ids?: string[];
        session_id?: string;
      }>(args, 8000);
      const blockId = res.block_id ?? res.block_ids?.[0];
      return { ok: true, blockId, sessionId: res.session_id ?? params.sessionId };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async createWindow(
    params: CreateWindowParams,
  ): Promise<{ ok: boolean; windowId?: string; blockId?: string; error?: string }> {
    try {
      const args: string[] = ["window", "new", "-s", params.sessionId];
      if (params.label && params.label.trim().length > 0) {
        args.push(params.label.trim());
      }
      if (params.cwd && params.cwd.trim().length > 0) {
        args.push("--cwd", params.cwd.trim());
      }
      if (params.keepOpen) {
        args.push("--keep-open");
      }
      if (params.interactive && params.command && params.command.length > 0) {
        args.push("--interactive");
      }
      if (params.focus === false) {
        args.push("--focus=false");
      }
      args.push("--json");
      if (params.command && params.command.length > 0) {
        args.push("--", ...params.command);
      }

      const res = await this.execJson<{
        window_id?: string;
        window?: { window_id?: string };
        block_id?: string;
        block_ids?: string[];
      }>(args, 8000);
      const windowId = res.window_id ?? res.window?.window_id;
      const blockId = res.block_id ?? res.block_ids?.[0];
      return { ok: true, windowId, blockId };
    } catch (err) {
      const stderr =
        err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string"
          ? err.stderr.trim()
          : "";
      return { ok: false, error: stderr || (err instanceof Error ? err.message : String(err)) };
    }
  }

  async createSession(
    params: CreateSessionParams,
  ): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
    try {
      const args: string[] = ["new"];
      if (params.label && params.label.trim().length > 0) {
        args.push(params.label.trim());
      }
      if (params.cwd && params.cwd.trim().length > 0) {
        args.push("--cwd", params.cwd.trim());
      }
      if (params.keepOpen) {
        args.push("--keep-open");
      }
      if (params.interactive && params.command && params.command.length > 0) {
        args.push("--interactive");
      }
      args.push("--json");
      if (params.command && params.command.length > 0) {
        args.push("--", ...params.command);
      }

      const res = await this.execJson<{ session_id?: string; session?: { session_id?: string } }>(
        args,
        8000,
      );
      const sessionId = res.session_id ?? res.session?.session_id;
      return { ok: true, sessionId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  subscribeEvents(
    onEvent: (event: RexStreamEvent) => void,
    onStatus?: (connected: boolean, error?: string) => void,
    sessionId?: string | null,
  ): RexEventSubscription {
    let closed = false;
    let proc: ChildProcess | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let backoffMs = 1000;

    const connect = () => {
      if (closed) return;
      const eventArgs = sessionId
        ? ["events", "-s", sessionId, "--json"]
        : ["events", "--all", "--json"];
      const args = this.buildArgs(eventArgs);
      proc = spawn(this.bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let buffer = "";
      let stderrBuf = "";

      proc.stdout?.setEncoding("utf8");
      proc.stdout?.on("data", (chunk: string) => {
        backoffMs = 1000;
        onStatus?.(true);
        buffer += chunk;
        let idx = buffer.indexOf("\n");
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line.length > 0) {
            const parsed = parseRexEventLine(line);
            if (parsed) {
              onEvent(parsed);
            }
          }
          idx = buffer.indexOf("\n");
        }
      });

      proc.stderr?.setEncoding("utf8");
      proc.stderr?.on("data", (chunk: string) => {
        stderrBuf += chunk;
      });

      proc.on("error", (err) => {
        onStatus?.(false, err.message);
      });

      proc.on("close", () => {
        proc = null;
        if (closed) return;
        onStatus?.(false, stderrBuf.trim() || "event stream disconnected");
        reconnectTimer = setTimeout(() => {
          backoffMs = Math.min(backoffMs * 2, 10000);
          connect();
        }, backoffMs);
      });
    };

    connect();

    return {
      close() {
        closed = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (proc) {
          proc.kill("SIGTERM");
          proc = null;
        }
      },
    };
  }
}

export function parseRexEventLine(line: string): RexStreamEvent | null {
  try {
    const raw = JSON.parse(line) as {
      type?: string;
      payload?: Record<string, unknown>;
    };
    if (!raw || typeof raw.type !== "string") return null;

    if (raw.type === "session_event" && raw.payload) {
      const sessionId =
        typeof raw.payload.session_id === "string" ? raw.payload.session_id : undefined;
      const inner = raw.payload.event as
        | { type?: string; payload?: Record<string, unknown> }
        | undefined;
      if (!inner || typeof inner.type !== "string") {
        return { type: raw.type, sessionId, payload: raw.payload };
      }
      if (inner.type === "block_event" && inner.payload) {
        const blockId =
          typeof inner.payload.block_id === "string" ? inner.payload.block_id : undefined;
        const name = typeof inner.payload.name === "string" ? inner.payload.name : undefined;
        const creator =
          typeof inner.payload.creator_name === "string" ? inner.payload.creator_name : "";
        const eventName =
          creator === "com.superlogical.terminal" && name ? `terminal.${name}` : (name ?? "block_event");
        return {
          type: "block_event",
          sessionId,
          blockId,
          eventName,
          payload: (inner.payload.payload as Record<string, unknown> | undefined) ?? inner.payload,
        };
      }
      return {
        type: inner.type,
        sessionId,
        windowId:
          inner.payload && typeof inner.payload.window_id === "string"
            ? inner.payload.window_id
            : undefined,
        blockId:
          inner.payload && typeof inner.payload.block_id === "string"
            ? inner.payload.block_id
            : undefined,
        eventName: inner.type,
        payload: inner.payload,
      };
    }

    const sessionObj = raw.payload?.session as { session_id?: string } | undefined;
    const sessionId =
      typeof raw.payload?.session_id === "string"
        ? raw.payload.session_id
        : typeof sessionObj?.session_id === "string"
          ? sessionObj.session_id
          : undefined;
    const windowId =
      typeof raw.payload?.window_id === "string" ? raw.payload.window_id : undefined;

    return {
      type: raw.type,
      sessionId,
      windowId,
      eventName: raw.type,
      payload: raw.payload,
    };
  } catch {
    return null;
  }
}

export interface LayoutLeafBlock {
  blockId: string;
  rect: [number, number, number, number]; // [x, y, width, height]
}

function collectLayoutLeaves(node: RawLayoutNode | undefined, out: LayoutLeafBlock[]): void {
  if (!node) return;
  if (typeof node.block_id === "string" && node.block_id.length > 0) {
    const rect: [number, number, number, number] =
      Array.isArray(node.rect) && node.rect.length === 4
        ? [node.rect[0]!, node.rect[1]!, node.rect[2]!, node.rect[3]!]
        : [0, 0, 1, 1];
    out.push({ blockId: node.block_id, rect });
    return;
  }
  if (node.split) {
    collectLayoutLeaves(node.split.before, out);
    collectLayoutLeaves(node.split.after, out);
  }
}

export function findBlockRectInWindow(
  win: RawWindowSummary,
  blockId: string,
): [number, number, number, number] | null {
  for (const layer of win.layers ?? []) {
    if (layer.kind !== "tiled" || !layer.layout) continue;
    const leaves: LayoutLeafBlock[] = [];
    collectLayoutLeaves(layer.layout, leaves);
    const found = leaves.find((l) => l.blockId === blockId);
    if (found) return found.rect;
  }
  return null;
}

export function findEdgeBlockInWindow(
  win: RawWindowSummary,
  side: "before" | "after",
  excludeBlockId: string | null = null,
): LayoutLeafBlock | null {
  const leaves: LayoutLeafBlock[] = [];
  for (const layer of win.layers ?? []) {
    if (layer.kind !== "tiled") continue;
    if (layer.layout) {
      collectLayoutLeaves(layer.layout, leaves);
    } else if (Array.isArray(layer.blocks)) {
      for (const blk of layer.blocks) {
        if (blk.block_id) {
          leaves.push({ blockId: blk.block_id, rect: [0, 0, 1, 1] });
        }
      }
    }
  }

  const candidates = excludeBlockId
    ? leaves.filter((l) => l.blockId !== excludeBlockId)
    : leaves;
  if (candidates.length === 0) return null;

  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i++) {
    const cur = candidates[i]!;
    if (side === "before") {
      // Leftmost (smallest x), tie-break by topmost (smallest y)
      if (
        cur.rect[0] < best.rect[0] - 1e-6 ||
        (Math.abs(cur.rect[0] - best.rect[0]) <= 1e-6 && cur.rect[1] < best.rect[1])
      ) {
        best = cur;
      }
    } else {
      // Rightmost (largest x + width), tie-break by topmost (smallest y)
      const curRight = cur.rect[0] + cur.rect[2];
      const bestRight = best.rect[0] + best.rect[2];
      if (
        curRight > bestRight + 1e-6 ||
        (Math.abs(curRight - bestRight) <= 1e-6 && cur.rect[1] < best.rect[1])
      ) {
        best = cur;
      }
    }
  }
  return best;
}

export function computeMoveRatio(
  desiredFullRatio: number,
  anchorWidth: number,
  side: "before" | "after",
): number {
  const clampedDesired = Math.max(0.1, Math.min(0.4, desiredFullRatio));
  const sidebarFracInAnchor =
    anchorWidth >= 0.99
      ? clampedDesired
      : Math.min(0.6, Math.max(0.16, clampedDesired / Math.max(0.15, anchorWidth)));
  const beforeRatio = side === "after" ? 1 - sidebarFracInAnchor : sidebarFracInAnchor;
  return Math.max(0.08, Math.min(0.92, beforeRatio));
}

export function computeExpectedFullWidth(desiredFullRatio: number, splitWidth: number): number {
  const localFrac = computeMoveRatio(desiredFullRatio, splitWidth, "before");
  return localFrac * splitWidth;
}

function firstLeafBlockId(node: RawLayoutNode | undefined): string | null {
  if (!node) return null;
  if (typeof node.block_id === "string" && node.block_id.length > 0) return node.block_id;
  if (node.split) {
    return firstLeafBlockId(node.split.before) ?? firstLeafBlockId(node.split.after);
  }
  return null;
}

function findDirectHorizontalParentSplit(
  node: RawLayoutNode | undefined,
  blockId: string,
): {
  width: number;
  splitWidth: number;
  selfSide: "before" | "after";
  siblingBlockId: string;
} | null {
  if (!node || !node.split) return null;
  const sp = node.split;
  if (sp.direction === "horizontal") {
    if (sp.before?.block_id === blockId) {
      const sib = firstLeafBlockId(sp.after);
      if (sib) {
        const splitWidth = Array.isArray(node.rect) && node.rect.length === 4 ? node.rect[2]! : 1;
        const width =
          Array.isArray(sp.before.rect) && sp.before.rect.length === 4
            ? sp.before.rect[2]!
            : splitWidth * sp.ratio;
        return { width, splitWidth, selfSide: "before", siblingBlockId: sib };
      }
    }
    if (sp.after?.block_id === blockId) {
      const sib = firstLeafBlockId(sp.before);
      if (sib) {
        const splitWidth = Array.isArray(node.rect) && node.rect.length === 4 ? node.rect[2]! : 1;
        const width =
          Array.isArray(sp.after.rect) && sp.after.rect.length === 4
            ? sp.after.rect[2]!
            : splitWidth * (1 - sp.ratio);
        return { width, splitWidth, selfSide: "after", siblingBlockId: sib };
      }
    }
  }
  return (
    findDirectHorizontalParentSplit(sp.before, blockId) ??
    findDirectHorizontalParentSplit(sp.after, blockId)
  );
}

export function findSelfSidebarLayoutInWindow(
  win: RawWindowSummary,
  blockId: string,
): SelfSidebarLayoutInfo | null {
  for (const layer of win.layers ?? []) {
    if (layer.kind !== "tiled" || !layer.layout) continue;
    const leaves: LayoutLeafBlock[] = [];
    collectLayoutLeaves(layer.layout, leaves);
    const parent = findDirectHorizontalParentSplit(layer.layout, blockId);
    if (parent) {
      return {
        windowId: win.window_id,
        paneCount: leaves.length,
        width: parent.width,
        splitWidth: parent.splitWidth,
        selfSide: parent.selfSide,
        siblingBlockId: parent.siblingBlockId,
      };
    }
  }
  return null;
}
