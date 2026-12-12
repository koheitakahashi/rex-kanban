import type { AutoDeleteMode, BoardOptions } from "./core/types.js";
import { StateStore } from "./core/store.js";
import { TabTracker } from "./core/tracker.js";
import { RexClient } from "./rex/client.js";
import { RexCollector } from "./rex/collector.js";
import { KanbanApp } from "./tui/app.js";

function printHelp(): void {
  const text = `rex-kanban — Session-scoped Tab Kanban board & Sidebar for Rex (1 Project = 1 Session)

Usage:
  rex-kanban [open] [options]        Launch interactive Tab Kanban TUI for the current session
  rex-kanban sidebar [options]       Launch herdr-style narrow Tab Sidebar for the current session
  rex-kanban snapshot [--json]       Print current session's tabs snapshot
  rex-kanban clean-done [--yes]      List or close all DONE tabs in the current session

Options:
  --layout <kanban|sidebar>          Initial layout mode (default: kanban)
  --sticky / --no-sticky             Follow active tab automatically in sidebar mode (default: off)
  --sidebar-side <before|after>      Edge for sticky sidebar placement (default: before)
  --sidebar-ratio <0.10..0.35>       Preferred width ratio for sticky sidebar (default: 0.16)
  -s, --session <id|label>           Target Rex session (defaults to current session via whoami)
  --self-session <id>                Alias for --session
  --self-block <id>                  Block ID running rex-kanban (defaults to $REX_BLOCK)
  --server <host>                    Rex server host label or address (-S)
  --auto-delete <off|on_done|on_exit> Override auto-delete mode
  --delay <seconds>                  Auto-delete countdown seconds (default: 10)
  --hide-idle                        Hide IDLE (non-agent) column
  --show-idle                        Show IDLE column
  --theme <dark|light>               Color theme (default: dark)
  --close-on-jump                    Close rex-kanban after jumping to a tab/pane
  --poll <ms>                        Fallback poll interval in ms (default: 2500)
  -h, --help                         Show this help
  -v, --version                      Show version
`;
  process.stdout.write(text);
}

interface ParsedArgs {
  command: "open" | "snapshot" | "clean-done" | "help" | "version";
  json: boolean;
  yes: boolean;
  options: BoardOptions;
}

function parseArgs(argv: string[]): ParsedArgs {
  let command: ParsedArgs["command"] = "open";
  let json = false;
  let yes = false;
  const options: BoardOptions = {
    selfBlockId: process.env.REX_BLOCK ?? null,
    sessionId: null,
  };

  let i = 0;
  if (argv[0] && !argv[0].startsWith("-")) {
    const sub = argv[0];
    if (sub === "open" || sub === "snapshot" || sub === "clean-done") {
      command = sub;
      i = 1;
    } else if (sub === "sidebar") {
      command = "open";
      options.layout = "sidebar";
      i = 1;
    }
  }

  for (; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      command = "help";
    } else if (arg === "-v" || arg === "--version") {
      command = "version";
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--yes" || arg === "-y") {
      yes = true;
    } else if (arg === "--hide-idle") {
      options.hideIdle = true;
    } else if (arg === "--show-idle") {
      options.hideIdle = false;
    } else if (arg === "--close-on-jump") {
      options.closeOnJump = true;
    } else if (arg === "--sticky") {
      options.stickySidebar = true;
    } else if (arg === "--no-sticky") {
      options.stickySidebar = false;
    } else if (arg === "--sidebar-side" && argv[i + 1]) {
      const s = argv[++i]!;
      if (s === "before" || s === "after") {
        options.sidebarSide = s;
      }
    } else if (arg === "--sidebar-ratio" && argv[i + 1]) {
      const r = Number(argv[++i]);
      if (Number.isFinite(r) && r >= 0.1 && r <= 0.35) {
        options.sidebarRatio = r;
      }
    } else if (arg === "--layout" && argv[i + 1]) {
      const l = argv[++i]!;
      if (l === "kanban" || l === "sidebar") {
        options.layout = l;
      }
    } else if (arg === "--self-block" && argv[i + 1]) {
      options.selfBlockId = argv[++i]!;
    } else if ((arg === "-s" || arg === "--session" || arg === "--self-session") && argv[i + 1]) {
      options.sessionId = argv[++i]!;
    } else if (arg === "--server" && argv[i + 1]) {
      options.server = argv[++i]!;
    } else if (arg === "--auto-delete" && argv[i + 1]) {
      const v = argv[++i]!;
      if (v === "off" || v === "on_done" || v === "on_exit") {
        options.autoDeleteMode = v as AutoDeleteMode;
      }
    } else if (arg === "--delay" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1) {
        options.autoDeleteDelaySec = Math.round(n);
      }
    } else if (arg === "--theme" && argv[i + 1]) {
      const t = argv[++i]!;
      if (t === "dark" || t === "light") {
        options.theme = t;
      }
    } else if (arg === "--poll" && argv[i + 1]) {
      const ms = Number(argv[++i]);
      if (Number.isFinite(ms) && ms >= 500) {
        options.pollIntervalMs = Math.round(ms);
      }
    }
  }

  return { command, json, yes, options };
}

async function resolveSessionId(rex: RexClient, explicitId: string | null): Promise<string | null> {
  if (explicitId) return explicitId;
  const who = await rex.whoami();
  if (who?.session_id) return who.session_id;
  const sessions = await rex.listSessions();
  return sessions[0]?.session_id ?? null;
}

async function runSnapshot(options: BoardOptions, json: boolean): Promise<void> {
  const rex = new RexClient({ server: options.server });
  const targetSessionId = await resolveSessionId(rex, options.sessionId);
  if (!targetSessionId) {
    if (json) {
      process.stdout.write(JSON.stringify({ session: null, cards: [] }, null, 2) + "\n");
    } else {
      process.stdout.write("No active Rex session found.\n");
    }
    return;
  }

  const collector = new RexCollector(rex, options.selfBlockId);
  const store = new StateStore();
  const persisted = store.load();
  const tracker = new TabTracker({
    autoDeleteMode: options.autoDeleteMode ?? persisted.autoDeleteMode,
    autoDeleteDelaySec: options.autoDeleteDelaySec ?? persisted.autoDeleteDelaySec,
    pinnedAutoDeleteWindows: persisted.pinnedAutoDeleteWindows,
  });

  const snapshot = await collector.collectSessionById(targetSessionId);
  const cards = tracker.update(snapshot, Date.now());

  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          session: snapshot ? { sessionId: snapshot.sessionId, label: snapshot.label } : null,
          cards,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  process.stdout.write(
    `Session: ${snapshot?.label ?? targetSessionId} (${cards.length} tab${cards.length === 1 ? "" : "s"})\n`,
  );

  for (const col of ["running", "needs_you", "done", "idle"] as const) {
    const group = cards.filter((c) => c.column === col);
    process.stdout.write(`\n[${col.toUpperCase()}] (${group.length})\n`);
    for (const c of group) {
      const loc = c.locations[0] ?? "-";
      const activeTag = c.isActive ? " *" : "";
      const agents =
        c.agents.length > 0
          ? c.agents.map((a) => `${a.agentName ?? "agent"}:${a.status}`).join(", ")
          : "shell";
      process.stdout.write(
        `  - ${c.label}${activeTag} (${c.paneCount}p) | ${agents} | ${loc}\n`,
      );
      if (c.panes.length > 1) {
        for (const p of c.panes) {
          const pWho = p.agentName ?? p.foregroundName ?? "shell";
          process.stdout.write(
            `      └ [${p.status}] ${pWho} (${p.blockLabel}) | ${p.cwd ?? "-"}\n`,
          );
        }
      }
    }
  }
}

async function runCleanDone(options: BoardOptions, yes: boolean): Promise<void> {
  const rex = new RexClient({ server: options.server });
  const targetSessionId = await resolveSessionId(rex, options.sessionId);
  if (!targetSessionId) {
    process.stdout.write("No active Rex session found.\n");
    return;
  }

  const collector = new RexCollector(rex, options.selfBlockId);
  const tracker = new TabTracker({
    autoDeleteMode: "off",
    autoDeleteDelaySec: 10,
  });

  const snapshot = await collector.collectSessionById(targetSessionId);
  const cards = tracker.update(snapshot, Date.now());
  const doneCards = cards.filter((c) => c.column === "done" && !c.containsSelfBlock);

  if (doneCards.length === 0) {
    process.stdout.write("No DONE tabs to close.\n");
    return;
  }

  if (!yes) {
    process.stdout.write(
      `Found ${doneCards.length} DONE tab(s) in "${snapshot?.label ?? targetSessionId}" (pass --yes to close):\n`,
    );
    for (const c of doneCards) {
      process.stdout.write(`  - ${c.label} (${c.windowId}) | ${c.locations[0] ?? "-"}\n`);
    }
    return;
  }

  for (const c of doneCards) {
    const res = await rex.closeWindow(c.sessionId, c.windowId);
    if (res.ok) {
      process.stdout.write(`Closed: ${c.label} (${c.windowId})\n`);
    } else {
      process.stderr.write(`Failed to close ${c.label}: ${res.error ?? "unknown"}\n`);
    }
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.command === "help") {
    printHelp();
    return;
  }
  if (parsed.command === "version") {
    process.stdout.write("rex-kanban 0.4.0\n");
    return;
  }
  if (parsed.command === "snapshot") {
    await runSnapshot(parsed.options, parsed.json);
    return;
  }
  if (parsed.command === "clean-done") {
    await runCleanDone(parsed.options, parsed.yes);
    return;
  }

  const app = new KanbanApp(parsed.options);
  await app.run();
}

main().catch((err) => {
  process.stderr.write(`rex-kanban error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
