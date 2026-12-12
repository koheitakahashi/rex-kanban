import { describe, expect, it } from "vitest";
import { TabTracker } from "../src/core/tracker.js";
import type { PaneAgentInfo, RawSessionSnapshot, RawWindowMeta } from "../src/core/types.js";

function makePane(overrides: Partial<PaneAgentInfo> = {}): PaneAgentInfo {
  return {
    blockId: "block:1",
    windowId: "window:1",
    windowLabel: "Tab 1",
    blockLabel: "shell",
    isFocused: true,
    isSelfBlock: false,
    cwd: "/Users/test/repo",
    git: {
      repoRoot: "/Users/test/repo",
      repoName: "repo",
      branch: "feat/demo",
      isWorktree: false,
      dirtyCount: 1,
    },
    title: "claude",
    foregroundName: "claude",
    foregroundPid: 100,
    lastExitCode: null,
    agentName: "Claude Code",
    agentKind: "claude",
    status: "working",
    statusReason: null,
    statusMessage: "Editing files",
    progress: null,
    updatedAt: 1000,
    hasProgramStatus: true,
    ...overrides,
  };
}

function makeSnapshot(
  sessionId: string,
  label: string,
  panes: PaneAgentInfo[],
  windows?: RawWindowMeta[],
): RawSessionSnapshot {
  const winList =
    windows ??
    Array.from(new Map(panes.map((p) => [p.windowId, p.windowLabel])).entries()).map(
      ([windowId, wLabel], idx) => ({
        windowId,
        label: wLabel,
        isActive: idx === 0,
      }),
    );
  return {
    sessionId,
    label,
    activeWindowId: winList[0]?.windowId ?? null,
    windowCount: winList.length,
    paneCount: panes.length,
    windows: winList,
    panes,
    collectedAt: 1000,
  };
}

describe("TabTracker (session-scoped tab tracking)", () => {
  it("creates one TabCard per tab inside the session and classifies each independently", () => {
    const tracker = new TabTracker({
      autoDeleteMode: "off",
      autoDeleteDelaySec: 10,
    });

    const cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({
          blockId: "b:1",
          windowId: "w:1",
          windowLabel: "Backend",
          status: "working",
          statusMessage: "Building API",
        }),
        makePane({
          blockId: "b:2",
          windowId: "w:2",
          windowLabel: "Frontend",
          status: "done",
          statusMessage: "UI ready",
        }),
        makePane({
          blockId: "b:3",
          windowId: "w:3",
          windowLabel: "Shell",
          agentName: null,
          agentKind: null,
          hasProgramStatus: false,
          foregroundName: "zsh",
          status: "idle",
          statusMessage: null,
        }),
      ]),
      5000,
    );

    expect(cards).toHaveLength(3);
    expect(cards.map((c) => [c.label, c.column, c.sessionLabel])).toEqual([
      ["Backend", "running", "my-app"],
      ["Frontend", "done", "my-app"],
      ["Shell", "idle", "my-app"],
    ]);
  });

  it("hides a dedicated rex-kanban-only tab while keeping a tab that also has user panes", () => {
    const tracker = new TabTracker({
      autoDeleteMode: "off",
      autoDeleteDelaySec: 10,
    });

    const cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({
          blockId: "b:self-only",
          windowId: "w:kanban",
          windowLabel: "Kanban",
          isSelfBlock: true,
        }),
        makePane({
          blockId: "b:sidebar",
          windowId: "w:main",
          windowLabel: "Main",
          isSelfBlock: true,
        }),
        makePane({
          blockId: "b:user",
          windowId: "w:main",
          windowLabel: "Main",
          isSelfBlock: false,
          status: "working",
        }),
      ]),
      5000,
    );

    expect(cards).toHaveLength(1);
    expect(cards[0]?.windowId).toBe("w:main");
    expect(cards[0]?.containsSelfBlock).toBe(true);
    expect(cards[0]?.paneCount).toBe(1);
    expect(cards[0]?.column).toBe("running");
  });

  it("moves working -> idle or agent exit into DONE column per tab", () => {
    const tracker = new TabTracker({
      autoDeleteMode: "off",
      autoDeleteDelaySec: 10,
    });

    let cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({ blockId: "b:1", windowId: "w:1", windowLabel: "task-1", status: "working" }),
      ]),
      1000,
    );
    expect(cards[0]?.column).toBe("running");

    cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({ blockId: "b:1", windowId: "w:1", windowLabel: "task-1", status: "idle" }),
      ]),
      2000,
    );
    expect(cards[0]?.column).toBe("done");
    expect(cards[0]?.completionTrigger).toBe("done");

    tracker.markChildExitedByBlock("b:1", 2500);
    cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({
          blockId: "b:1",
          windowId: "w:1",
          windowLabel: "task-1",
          agentName: null,
          agentKind: null,
          hasProgramStatus: false,
          foregroundName: "zsh",
          status: "idle",
        }),
      ]),
      3000,
    );
    expect(cards[0]?.column).toBe("done");
    expect(cards[0]?.completionTrigger).toBe("exit");
  });

  it("schedules tab auto-delete and protects tabs hosting rex-kanban", () => {
    const tracker = new TabTracker({
      autoDeleteMode: "on_done",
      autoDeleteDelaySec: 10,
    });

    const cards = tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({ blockId: "b:self", windowId: "w:host", windowLabel: "Host", isSelfBlock: true }),
        makePane({ blockId: "b:host-agent", windowId: "w:host", windowLabel: "Host", status: "done" }),
        makePane({ blockId: "b:worker", windowId: "w:worker", windowLabel: "Worker", status: "done" }),
      ]),
      10_000,
    );

    const hostCard = cards.find((c) => c.windowId === "w:host")!;
    const workerCard = cards.find((c) => c.windowId === "w:worker")!;

    expect(hostCard.containsSelfBlock).toBe(true);
    expect(hostCard.autoDeleteAt).toBeNull();
    expect(workerCard.autoDeleteAt).toBe(20_000);

    expect(tracker.getDueAutoDeleteTabs(19_999)).toHaveLength(0);
    expect(tracker.getDueAutoDeleteTabs(20_000).map((c) => c.windowId)).toEqual(["w:worker"]);

    expect(tracker.cancelAutoDelete("w:worker")).toBe(true);
    expect(tracker.getDueAutoDeleteTabs(25_000)).toHaveLength(0);
  });

  it("supports switching off / on_done / on_exit and per-tab pin", () => {
    const tracker = new TabTracker({
      autoDeleteMode: "off",
      autoDeleteDelaySec: 5,
    });

    tracker.update(
      makeSnapshot("session:proj", "my-app", [
        makePane({ blockId: "b:1", windowId: "w:1", windowLabel: "T1", status: "done" }),
      ]),
      1000,
    );
    expect(tracker.getCards()[0]?.autoDeleteAt).toBeNull();

    expect(tracker.toggleWindowAutoDeletePin("w:1", 2000)).toBe(true);
    expect(tracker.getCards()[0]?.autoDeleteAt).toBe(7000);

    expect(tracker.toggleWindowAutoDeletePin("w:1", 3000)).toBe(false);
    expect(tracker.getCards()[0]?.autoDeleteAt).toBeNull();

    expect(tracker.cycleAutoDeleteMode(4000)).toBe("on_done");
    expect(tracker.getCards()[0]?.autoDeleteAt).toBe(9000);

    expect(tracker.cycleAutoDeleteMode(5000)).toBe("on_exit");
    expect(tracker.getCards()[0]?.autoDeleteAt).toBeNull();

    expect(tracker.cycleAutoDeleteMode(6000)).toBe("off");
  });
});
