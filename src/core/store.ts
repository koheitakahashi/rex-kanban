import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AutoDeleteMode, PersistedState } from "./types.js";

const DEFAULT_STATE: PersistedState = {
  autoDeleteMode: "off",
  autoDeleteDelaySec: 10,
  pinnedAutoDeleteWindows: [],
  hideIdle: false,
  compactMode: false,
  theme: "dark",
};

export function getDefaultStatePath(): string {
  const xdg = process.env.XDG_STATE_HOME;
  const base = xdg && xdg.trim().length > 0 ? xdg : path.join(os.homedir(), ".local", "state");
  return path.join(base, "rex-kanban", "state.json");
}

function isAutoDeleteMode(v: unknown): v is AutoDeleteMode {
  return v === "off" || v === "on_done" || v === "on_exit";
}

export class StateStore {
  private readonly filePath: string;

  constructor(filePath = getDefaultStatePath()) {
    this.filePath = filePath;
  }

  load(): PersistedState {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      return {
        autoDeleteMode: isAutoDeleteMode(parsed.autoDeleteMode)
          ? parsed.autoDeleteMode
          : DEFAULT_STATE.autoDeleteMode,
        autoDeleteDelaySec:
          typeof parsed.autoDeleteDelaySec === "number" &&
          parsed.autoDeleteDelaySec >= 1 &&
          parsed.autoDeleteDelaySec <= 300
            ? Math.round(parsed.autoDeleteDelaySec)
            : DEFAULT_STATE.autoDeleteDelaySec,
        pinnedAutoDeleteWindows: Array.isArray(parsed.pinnedAutoDeleteWindows)
          ? parsed.pinnedAutoDeleteWindows.filter((s): s is string => typeof s === "string")
          : [],
        hideIdle: typeof parsed.hideIdle === "boolean" ? parsed.hideIdle : DEFAULT_STATE.hideIdle,
        compactMode:
          typeof parsed.compactMode === "boolean" ? parsed.compactMode : DEFAULT_STATE.compactMode,
        theme: parsed.theme === "light" ? "light" : "dark",
        sidebarRatio:
          typeof parsed.sidebarRatio === "number" &&
          parsed.sidebarRatio >= 0.1 &&
          parsed.sidebarRatio <= 0.4
            ? parsed.sidebarRatio
            : undefined,
      };
    } catch {
      return { ...DEFAULT_STATE, pinnedAutoDeleteWindows: [] };
    }
  }

  save(state: PersistedState): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Best-effort persistence
    }
  }
}
