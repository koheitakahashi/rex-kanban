import { describe, expect, it, vi } from "vitest";
import { inferPaneAgentInfo, matchKnownAgent } from "../src/rex/collector.js";
import {
  computeExpectedFullWidth,
  computeMoveRatio,
  findBlockRectInWindow,
  findEdgeBlockInWindow,
  findSelfSidebarLayoutInWindow,
  parseRexEventLine,
  RexClient,
} from "../src/rex/client.js";
import { formatShortPath, normalizeFileUrlPwd } from "../src/rex/git.js";
import { getColumnNavTargets, renderBoard } from "../src/tui/renderer.js";
import { stripAnsi } from "../src/tui/width.js";
import type { PaneAgentInfo, TabCard } from "../src/core/types.js";

function makePane(overrides: Partial<PaneAgentInfo> = {}): PaneAgentInfo {
  return {
    blockId: "b:1",
    windowId: "w:1",
    windowLabel: "Agent Tab",
    blockLabel: "shell",
    isFocused: true,
    isSelfBlock: false,
    cwd: "/Users/demo/rex-kanban",
    git: null,
    title: "claude",
    foregroundName: "claude",
    foregroundPid: 100,
    lastExitCode: null,
    agentName: "Claude Code",
    agentKind: "claude",
    status: "working",
    statusReason: null,
    statusMessage: "Building board",
    progress: null,
    updatedAt: 1000,
    hasProgramStatus: true,
    ...overrides,
  };
}

describe("Collector & Rex parsers", () => {
  it("recognizes Antigravity, Claude Code, Codex, and OSC 7501 status", () => {
    expect(matchKnownAgent("agy")?.label).toBe("Antigravity");
    expect(matchKnownAgent("agy.1797039940954778000.old")?.label).toBe("Antigravity");
    expect(matchKnownAgent("claude")?.label).toBe("Claude Code");
    expect(matchKnownAgent("codex")?.label).toBe("Codex");

    const pane = inferPaneAgentInfo({
      block: {
        block_id: "block:1",
        label: "shell",
        creator_name: "com.superlogical.terminal",
        flavor: "com.superlogical.terminal.shell",
      },
      windowId: "window:1",
      windowLabel: "Window 1",
      isFocused: true,
      isSelfBlock: false,
      proc: {
        last_exit: null,
        foreground: { pid: 123, name: "agy", cwd: "/Users/demo/project" },
      },
      records: [
        {
          state: "blocked",
          kind: "permission",
          app: "antigravity",
          effective_app: "antigravity",
          msg: "Approve git push?",
          updated_at: "2026-12-12T12:40:00+09:00",
        },
      ],
      pwd: "file://mac.local/Users/demo/project",
      title: "agy",
    });

    expect(pane.agentName).toBe("Antigravity");
    expect(pane.status).toBe("needs_you");
    expect(pane.statusReason).toBe("permission");
    expect(pane.statusMessage).toBe("Approve git push?");
    expect(pane.cwd).toBe("/Users/demo/project");
  });

  it("parses wrapped Rex terminal events cleanly", () => {
    const line = JSON.stringify({
      type: "session_event",
      payload: {
        session_id: "session:abc",
        event: {
          type: "block_event",
          payload: {
            block_id: "block:xyz",
            creator_name: "com.superlogical.terminal",
            name: "program_status_changed",
            payload: { record: { state: "done" } },
          },
        },
      },
    });
    const ev = parseRexEventLine(line);
    expect(ev?.sessionId).toBe("session:abc");
    expect(ev?.blockId).toBe("block:xyz");
    expect(ev?.eventName).toBe("terminal.program_status_changed");
  });

  it("normalizes file:// pwd URLs and formats short paths", () => {
    expect(normalizeFileUrlPwd("file://my-mac.local/Users/demo/My%20Repo")).toBe(
      "/Users/demo/My Repo",
    );
    expect(formatShortPath("/Users/demo/ghq/github.com/org/rex-kanban", "/Users/demo")).toBe(
      "~/…/org/rex-kanban",
    );
  });

  it("jumpToWindow focuses server window, notifies connected app client, and focuses target block", async () => {
    const client = new RexClient();
    const calls: string[][] = [];
    vi.spyOn(client, "listClients").mockResolvedValue([
      {
        client_id: "client:app-1",
        connection_state: "connected",
        session_ids: ["session:1"],
        info: { kind: "app", name: "Rex" },
      },
    ]);
    vi.spyOn(client, "execRaw").mockImplementation(async (args) => {
      calls.push(args);
      return "";
    });

    const res = await client.jumpToWindow("session:1", "window:2", "block:9");
    expect(res).toEqual({ ok: true });
    expect(calls).toEqual([
      ["window", "focus", "-s", "session:1", "window:2"],
      ["-C", "client:app-1", "do", "session.select", "session_id=session:1", "window_id=window:2"],
      ["focus", "-s", "session:1", "block:9"],
    ]);
  });

  it("jumpToWindow still succeeds via server focus when app Remote Control rejects session.select", async () => {
    const client = new RexClient();
    vi.spyOn(client, "listClients").mockResolvedValue([
      {
        client_id: "client:app-1",
        connection_state: "connected",
        session_ids: ["session:1"],
        info: { kind: "app", name: "Rex" },
      },
    ]);
    vi.spyOn(client, "execRaw").mockImplementation(async (args) => {
      if (args.includes("session.select")) {
        throw new Error("Remote control is disabled");
      }
      return "";
    });

    const res = await client.jumpToWindow("session:1", "window:2", "block:9");
    expect(res).toEqual({ ok: true });
  });

  it("parses active_window_changed with windowId and locates edge anchor blocks + move ratios", () => {
    const line = JSON.stringify({
      type: "session_event",
      payload: {
        session_id: "session:1",
        event: {
          type: "active_window_changed",
          payload: { window_id: "window:2" },
        },
      },
    });
    const ev = parseRexEventLine(line);
    expect(ev?.type).toBe("active_window_changed");
    expect(ev?.sessionId).toBe("session:1");
    expect(ev?.windowId).toBe("window:2");

    const win = {
      window_id: "window:2",
      label: "Split Tab",
      layers: [
        {
          layer_id: "layer:1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1] as [number, number, number, number],
            split: {
              split_id: "split:1",
              direction: "horizontal" as const,
              ratio: 0.4,
              before: {
                rect: [0, 0, 0.4, 1] as [number, number, number, number],
                block_id: "block:left",
              },
              after: {
                rect: [0.4, 0, 0.6, 1] as [number, number, number, number],
                block_id: "block:right",
              },
            },
          },
        },
      ],
    };

    expect(findEdgeBlockInWindow(win, "before")?.blockId).toBe("block:left");
    expect(findEdgeBlockInWindow(win, "after")?.blockId).toBe("block:right");
    expect(findEdgeBlockInWindow(win, "before", "block:left")?.blockId).toBe("block:right");
    expect(findBlockRectInWindow(win, "block:left")).toEqual([0, 0, 0.4, 1]);

    // Single-pane full width: uses desired ratio directly
    expect(computeMoveRatio(0.22, 1.0, "before")).toBeCloseTo(0.22, 4);
    expect(computeMoveRatio(0.22, 1.0, "after")).toBeCloseTo(0.78, 4);

    // Multi-pane anchor (width 0.4): scales ratio so sidebar stays ~22% of full window
    expect(computeMoveRatio(0.22, 0.4, "before")).toBeCloseTo(0.55, 4);
    expect(computeMoveRatio(0.22, 0.4, "after")).toBeCloseTo(0.45, 4);
  });

  it("moveBlock invokes session.move_block via rex api call", async () => {
    const client = new RexClient();
    const calls: string[][] = [];
    vi.spyOn(client, "execRaw").mockImplementation(async (args) => {
      calls.push(args);
      return "{}";
    });

    const res = await client.moveBlock({
      sessionId: "session:1",
      blockId: "block:sidebar",
      anchorBlockId: "block:left",
      direction: "horizontal",
      side: "before",
      ratio: 0.22,
    });
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 5)).toEqual([
      "api",
      "call",
      "-s",
      "session:1",
      "session.move_block",
    ]);
    expect(JSON.parse(calls[0]![5]!)).toEqual({
      session_id: "session:1",
      block_id: "block:sidebar",
      anchor_block_id: "block:left",
      direction: "horizontal",
      side: "before",
      ratio: 0.22,
    });
  });

  it("extracts sidebar parent split info and invokes session.resize_pane to prevent 50% width drift", async () => {
    const win = {
      window_id: "window:1",
      label: "Single Pane Tab",
      layers: [
        {
          layer_id: "layer:1",
          kind: "tiled",
          layout: {
            rect: [0, 0, 1, 1] as [number, number, number, number],
            split: {
              split_id: "split:1",
              direction: "horizontal" as const,
              ratio: 0.5,
              before: {
                rect: [0, 0, 0.5, 1] as [number, number, number, number],
                block_id: "block:sidebar",
              },
              after: {
                rect: [0.5, 0, 0.5, 1] as [number, number, number, number],
                block_id: "block:main",
              },
            },
          },
        },
      ],
    };

    const info = findSelfSidebarLayoutInWindow(win, "block:sidebar");
    expect(info).toEqual({
      windowId: "window:1",
      paneCount: 2,
      width: 0.5,
      splitWidth: 1,
      selfSide: "before",
      siblingBlockId: "block:main",
    });

    expect(computeExpectedFullWidth(0.16, 1.0)).toBeCloseTo(0.16, 4);
    expect(computeExpectedFullWidth(0.16, 0.4)).toBeCloseTo(0.16, 4);

    const client = new RexClient();
    const calls: string[][] = [];
    vi.spyOn(client, "execRaw").mockImplementation(async (args) => {
      calls.push(args);
      return "{}";
    });

    const res = await client.resizePane({
      sessionId: "session:1",
      direction: "horizontal",
      beforeBlockId: "block:sidebar",
      afterBlockId: "block:main",
      ratio: 0.16,
    });
    expect(res).toEqual({ ok: true });
    expect(calls[0]!.slice(0, 5)).toEqual([
      "api",
      "call",
      "-s",
      "session:1",
      "session.resize_pane",
    ]);
    expect(JSON.parse(calls[0]![5]!)).toEqual({
      session_id: "session:1",
      direction: "horizontal",
      before_block_id: "block:sidebar",
      after_block_id: "block:main",
      ratio: 0.16,
    });
  });
});

describe("Kanban Renderer for Session Tabs", () => {
  it("renders session name in header, tab cards, and expanded multi-pane rows with hit regions", () => {
    const p1 = makePane({ blockId: "b:1", agentName: "Claude Code", status: "working" });
    const p2 = makePane({
      blockId: "b:2",
      blockLabel: "tests",
      agentName: "Codex",
      agentKind: "codex",
      status: "done",
      isFocused: false,
      statusMessage: "Tests green",
    });

    const card: TabCard = {
      windowId: "w:1",
      sessionId: "session:1",
      sessionLabel: "my-app",
      label: "Backend Tab",
      column: "running",
      isActive: true,
      containsSelfBlock: false,
      paneCount: 2,
      primaryBlockId: "b:1",
      primaryCwd: "/Users/demo/my-app",
      primaryGit: null,
      locations: ["my-app (main)"],
      agents: [p1, p2],
      panes: [p1, p2],
      headline: "Building board",
      reasonBadge: null,
      lastActivityAt: 1000,
      completedAt: null,
      completionTrigger: null,
      autoDeletePinned: false,
      autoDeleteAt: null,
      autoDeleteCancelled: false,
    };

    const expanded = new Set(["w:1"]);
    const navTargets = getColumnNavTargets([card], "running", expanded, "");
    expect(navTargets).toEqual([
      { kind: "tab", windowId: "w:1" },
      { kind: "pane", windowId: "w:1", blockId: "b:1" },
      { kind: "pane", windowId: "w:1", blockId: "b:2" },
    ]);

    const { frame, hitRegions } = renderBoard(
      {
        sessionLabel: "my-app",
        cards: [card],
        visibleColumns: ["running", "needs_you", "done", "idle"],
        selectedColumn: "running",
        selectedTargetByColumn: {
          running: { kind: "pane", windowId: "w:1", blockId: "b:2" },
          needs_you: null,
          done: null,
          idle: null,
        },
        expandedWindowIds: expanded,
        autoDeleteMode: "off",
        autoDeleteDelaySec: 10,
        hideIdle: false,
        compactMode: false,
        themeName: "dark",
        streamConnected: true,
        filterText: "",
        filterActive: false,
        previewOpen: false,
        previewLines: [],
        modal: null,
        statusToast: null,
        now: 5000,
      },
      120,
      32,
    );

    const plain = stripAnsi(frame);
    expect(plain).toContain("REX KANBAN · my-app");
    expect(plain).toContain("▾ Backend Tab");
    expect(plain).toContain("Claude Code");
    expect(plain).toContain("tests (Codex)");
    expect(hitRegions.some((h) => h.kind === "pane" && h.blockId === "b:2")).toBe(true);
  });
});
