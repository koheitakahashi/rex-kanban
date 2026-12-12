export const ESC = "\x1b";
export const CSI = `${ESC}[`;

export const RESET = `${CSI}0m`;
export const BOLD = `${CSI}1m`;
export const DIM = `${CSI}2m`;
export const ITALIC = `${CSI}3m`;
export const UNDERLINE = `${CSI}4m`;

export const ALT_SCREEN_ENTER = `${CSI}?1049h`;
export const ALT_SCREEN_EXIT = `${CSI}?1049l`;
export const CURSOR_HIDE = `${CSI}?25l`;
export const CURSOR_SHOW = `${CSI}?25h`;
export const CLEAR_SCREEN = `${CSI}2J${CSI}H`;
export const SYNC_BEGIN = `${CSI}?2026h`;
export const SYNC_END = `${CSI}?2026l`;

export const MOUSE_ENABLE = `${CSI}?1000h${CSI}?1006h`;
export const MOUSE_DISABLE = `${CSI}?1006l${CSI}?1000l`;
export const PASTE_ENABLE = `${CSI}?2004h`;
export const PASTE_DISABLE = `${CSI}?2004l`;

export function moveTo(row: number, col: number): string {
  return `${CSI}${row};${col}H`;
}

export function fgRgb(r: number, g: number, b: number): string {
  return `${CSI}38;2;${r};${g};${b}m`;
}

export function bgRgb(r: number, g: number, b: number): string {
  return `${CSI}48;2;${r};${g};${b}m`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export function fgHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return fgRgb(r, g, b);
}

export function bgHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return bgRgb(r, g, b);
}
