import type { KanbanColumnId } from "../core/types.js";
import { bgHex, fgHex } from "./ansi.js";

export interface ThemePalette {
  bg: string;
  headerBg: string;
  footerBg: string;
  cardBg: string;
  cardSelectedBg: string;
  modalBg: string;
  drawerBg: string;
  fg: string;
  fgMuted: string;
  fgDim: string;
  border: string;
  borderSelected: string;
  accent: string;
  warn: string;
  danger: string;
  success: string;
  columns: Record<KanbanColumnId, { fg: string; bg: string; badge: string }>;
}

export const DARK_THEME: ThemePalette = {
  bg: bgHex("#0f141c"),
  headerBg: bgHex("#161d29"),
  footerBg: bgHex("#161d29"),
  cardBg: bgHex("#151c27"),
  cardSelectedBg: bgHex("#1e293b"),
  modalBg: bgHex("#182130"),
  drawerBg: bgHex("#111824"),
  fg: fgHex("#e2e8f0"),
  fgMuted: fgHex("#94a3b8"),
  fgDim: fgHex("#64748b"),
  border: fgHex("#334155"),
  borderSelected: fgHex("#38bdf8"),
  accent: fgHex("#38bdf8"),
  warn: fgHex("#fbbf24"),
  danger: fgHex("#fb7185"),
  success: fgHex("#34d399"),
  columns: {
    running: {
      fg: fgHex("#38bdf8"),
      bg: bgHex("#12263a"),
      badge: "●",
    },
    needs_you: {
      fg: fgHex("#fb7185"),
      bg: bgHex("#341825"),
      badge: "▲",
    },
    done: {
      fg: fgHex("#34d399"),
      bg: bgHex("#122d27"),
      badge: "✓",
    },
    idle: {
      fg: fgHex("#94a3b8"),
      bg: bgHex("#1e2430"),
      badge: "○",
    },
  },
};

export const LIGHT_THEME: ThemePalette = {
  bg: bgHex("#f8fafc"),
  headerBg: bgHex("#e2e8f0"),
  footerBg: bgHex("#e2e8f0"),
  cardBg: bgHex("#ffffff"),
  cardSelectedBg: bgHex("#e0f2fe"),
  modalBg: bgHex("#ffffff"),
  drawerBg: bgHex("#f1f5f9"),
  fg: fgHex("#0f172a"),
  fgMuted: fgHex("#475569"),
  fgDim: fgHex("#94a3b8"),
  border: fgHex("#cbd5e1"),
  borderSelected: fgHex("#0284c7"),
  accent: fgHex("#0284c7"),
  warn: fgHex("#d97706"),
  danger: fgHex("#e11d48"),
  success: fgHex("#059669"),
  columns: {
    running: {
      fg: fgHex("#0284c7"),
      bg: bgHex("#e0f2fe"),
      badge: "●",
    },
    needs_you: {
      fg: fgHex("#e11d48"),
      bg: bgHex("#ffe4e6"),
      badge: "▲",
    },
    done: {
      fg: fgHex("#059669"),
      bg: bgHex("#d1fae5"),
      badge: "✓",
    },
    idle: {
      fg: fgHex("#475569"),
      bg: bgHex("#e2e8f0"),
      badge: "○",
    },
  },
};

export function getTheme(name: "dark" | "light"): ThemePalette {
  return name === "light" ? LIGHT_THEME : DARK_THEME;
}
