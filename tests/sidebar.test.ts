import { describe, expect, it } from "vitest";
import {
  getOrderedSidebarCards,
  getOrderedSidebarTargets,
  renderSidebar,
} from "../src/tui/sidebar-renderer.js";
import { stripAnsi } from "../src/tui/width.js";
import type { PaneAgentInfo, TabCard } from "../src/core/types.js";

function makePane(overrides: Partial<PaneAgentInfo> = {}): PaneAgentInfo {
  return {
    blockId: "b:1",
    windowId: "w:1",
    windowLabel: "API",
    blockLabel: "shell",
    isFocused: true,
    isSelfBlock: false,
    cwd: "/Users/demo/app",
    git: null,
    title: "claude",
    foregroundName: "claude",
    foregroundPid: 100,
    lastExitCode: null,
    agentName: "Claude Code",
    agentKind: "claude",
    status: "working",
    statusReason: null,
    statusMessage: null,
    progress: null,
    updatedAt: 1000,
    hasProgramStatus: true,
    ...overrides,
  };
}

function makeTabCard(overrides: Partial<TabCard>): TabCard {
  const winId = overrides.windowId ?? "w:1";
  const defaultPane = makePane({ windowId: winId, windowLabel: overrides.label ?? "Main Tab" });
  return {
    windowId: winId,
    sessionId: "session:1",
    sessionLabel: "my-app",
    label: "Main Tab",
    column: "running",
    isActive: false,
    containsSelfBlock: false,
    paneCount: 1,
    primaryBlockId: "b:1",
    primaryCwd: "/Users/demo/repo",
    primaryGit: null,
    locations: ["repo (main)"],
    agents: [defaultPane],
    panes: [defaultPane],
    headline: null,
    reasonBadge: null,
    lastActivityAt: 1000,
    completedAt: null,
    completionTrigger: null,
    autoDeletePinned: false,
    autoDeleteAt: null,
    autoDeleteCancelled: false,
    ...overrides,
  };
}

describe("Sidebar renderer for Session Tabs", () => {
  it("orders tabs by attention priority and expands multi-pane nav targets", () => {
    const p1 = makePane({ blockId: "b:1", windowId: "w:need", status: "needs_you" });
    const p2 = makePane({ blockId: "b:2", windowId: "w:need", status: "working" });

    const cards = [
      makeTabCard({ windowId: "w:idle", label: "idle-t", column: "idle" }),
      makeTabCard({ windowId: "w:done", label: "done-t", column: "done" }),
      makeTabCard({ windowId: "w:run", label: "run-t", column: "running" }),
      makeTabCard({
        windowId: "w:need",
        label: "need-t",
        column: "needs_you",
        paneCount: 2,
        panes: [p1, p2],
        agents: [p1, p2],
      }),
    ];

    const ordered = getOrderedSidebarCards(cards, false, "");
    expect(ordered.map((c) => c.windowId)).toEqual(["w:need", "w:run", "w:done", "w:idle"]);

    const targets = getOrderedSidebarTargets(cards, new Set(["w:need"]), true, "");
    expect(targets).toEqual([
      { kind: "tab", windowId: "w:need" },
      { kind: "pane", windowId: "w:need", blockId: "b:1" },
      { kind: "pane", windowId: "w:need", blockId: "b:2" },
      { kind: "tab", windowId: "w:run" },
      { kind: "tab", windowId: "w:done" },
    ]);
  });

  it("renders narrow 30-col sidebar cleanly with tab list, expanded pane rows, and delete modal", () => {
    const p1 = makePane({
      blockId: "b:1",
      windowId: "w:need",
      agentName: "Antigravity",
      status: "needs_you",
      statusReason: "permission",
      statusMessage: "Approve git push?",
    });
    const p2 = makePane({
      blockId: "b:2",
      windowId: "w:need",
      blockLabel: "tests",
      agentName: "Codex",
      status: "done",
      isFocused: false,
    });

    const card = makeTabCard({
      windowId: "w:need",
      label: "auth-fix",
      column: "needs_you",
      isActive: true,
      paneCount: 2,
      panes: [p1, p2],
      agents: [p1, p2],
      locations: ["app (fix/auth)"],
      headline: "Approve git push?",
      reasonBadge: "permission",
    });

    const { frame, hitRegions } = renderSidebar(
      {
        sessionLabel: "my-app",
        cards: [card],
        selectedTarget: { kind: "pane", windowId: "w:need", blockId: "b:2" },
        expandedWindowIds: new Set(["w:need"]),
        autoDeleteMode: "off",
        autoDeleteDelaySec: 10,
        hideIdle: false,
        compactMode: false,
        themeName: "dark",
        streamConnected: true,
        filterText: "",
        filterActive: false,
        modal: { kind: "confirm_delete_tab", card },
        statusToast: null,
        now: 5000,
      },
      30,
      24,
    );

    const plain = stripAnsi(frame);
    expect(plain).toContain("1 NEED");
    expect(plain).toContain("▶▾▲ auth-fix");
    expect(plain).toContain("Antigravity");
    expect(plain).toContain("tests (Codex)");
    expect(plain).toContain("タブ削除確認");
    expect(hitRegions.some((h) => h.kind === "pane" && h.blockId === "b:2")).toBe(true);
  });
});
