export interface KeyEvent {
  type: "key";
  name: string;
  char: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export interface MouseEvent {
  type: "mouse";
  action: "press" | "release" | "wheel-up" | "wheel-down";
  button: number;
  col: number;
  row: number;
}

export interface PasteEvent {
  type: "paste";
  text: string;
}

export type InputEvent = KeyEvent | MouseEvent | PasteEvent;

const SGR_MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export function parseInputChunk(data: string): InputEvent[] {
  const events: InputEvent[] = [];
  let i = 0;

  while (i < data.length) {
    if (data.startsWith(PASTE_START, i)) {
      const start = i + PASTE_START.length;
      const end = data.indexOf(PASTE_END, start);
      if (end !== -1) {
        events.push({ type: "paste", text: data.slice(start, end) });
        i = end + PASTE_END.length;
        continue;
      }
      events.push({ type: "paste", text: data.slice(start) });
      break;
    }

    if (data.startsWith("\x1b[<", i)) {
      const m = data.slice(i).match(SGR_MOUSE_RE);
      if (m) {
        const code = Number(m[1]);
        const col = Number(m[2]);
        const row = Number(m[3]);
        const final = m[4]!;
        if ((code & 64) !== 0) {
          const isUp = (code & 1) === 0;
          events.push({
            type: "mouse",
            action: isUp ? "wheel-up" : "wheel-down",
            button: code & 3,
            col,
            row,
          });
        } else {
          events.push({
            type: "mouse",
            action: final === "M" ? "press" : "release",
            button: code & 3,
            col,
            row,
          });
        }
        i += m[0].length;
        continue;
      }
    }

    if (data[i] === "\x1b" && data[i + 1] === "[") {
      if (data.startsWith("\x1b[Z", i)) {
        events.push({ type: "key", name: "tab", char: "", ctrl: false, alt: false, shift: true });
        i += 3;
        continue;
      }
      const csiChar = data[i + 2];
      if (
        csiChar === "A" ||
        csiChar === "B" ||
        csiChar === "C" ||
        csiChar === "D" ||
        csiChar === "H" ||
        csiChar === "F"
      ) {
        const map: Record<string, string> = {
          A: "up",
          B: "down",
          C: "right",
          D: "left",
          H: "home",
          F: "end",
        };
        events.push({ type: "key", name: map[csiChar]!, char: "", ctrl: false, alt: false, shift: false });
        i += 3;
        continue;
      }
      const extMatch = data.slice(i).match(/^\x1b\[([0-9;]+)([~A-Za-z])/);
      if (extMatch) {
        const params = extMatch[1]!;
        const final = extMatch[2]!;
        if (final === "~") {
          const tildeMap: Record<string, string> = {
            "1": "home",
            "3": "delete",
            "4": "end",
            "5": "pageup",
            "6": "pagedown",
            "7": "home",
            "8": "end",
          };
          const base = params.split(";")[0] ?? "";
          if (tildeMap[base]) {
            events.push({ type: "key", name: tildeMap[base]!, char: "", ctrl: false, alt: false, shift: false });
          }
        } else if (["A", "B", "C", "D", "H", "F"].includes(final)) {
          const map: Record<string, string> = {
            A: "up",
            B: "down",
            C: "right",
            D: "left",
            H: "home",
            F: "end",
          };
          const mod = Number(params.split(";")[1] ?? "1");
          events.push({
            type: "key",
            name: map[final]!,
            char: "",
            ctrl: mod === 5 || mod === 6 || mod === 7 || mod === 8,
            alt: mod === 3 || mod === 4 || mod === 7 || mod === 8,
            shift: mod === 2 || mod === 4 || mod === 6 || mod === 8,
          });
        }
        i += extMatch[0].length;
        continue;
      }
      i += 2;
      continue;
    }

    if (data[i] === "\x1b" && data[i + 1] === "O" && i + 2 < data.length) {
      const ch = data[i + 2]!;
      const map: Record<string, string> = {
        A: "up",
        B: "down",
        C: "right",
        D: "left",
        H: "home",
        F: "end",
      };
      if (map[ch]) {
        events.push({ type: "key", name: map[ch]!, char: "", ctrl: false, alt: false, shift: false });
      }
      i += 3;
      continue;
    }

    if (data[i] === "\x1b") {
      if (i + 1 === data.length) {
        events.push({ type: "key", name: "escape", char: "", ctrl: false, alt: false, shift: false });
        i++;
      } else {
        const next = data[i + 1]!;
        events.push({
          type: "key",
          name: next,
          char: next,
          ctrl: false,
          alt: true,
          shift: next >= "A" && next <= "Z",
        });
        i += 2;
      }
      continue;
    }

    const code = data.charCodeAt(i);

    if (code === 13) {
      events.push({ type: "key", name: "enter", char: "\n", ctrl: false, alt: false, shift: false });
      i++;
      continue;
    }
    if (code === 10) {
      events.push({ type: "key", name: "enter", char: "\n", ctrl: true, alt: false, shift: false });
      i++;
      continue;
    }
    if (code === 9) {
      events.push({ type: "key", name: "tab", char: "\t", ctrl: false, alt: false, shift: false });
      i++;
      continue;
    }
    if (code === 127 || code === 8) {
      events.push({ type: "key", name: "backspace", char: "", ctrl: false, alt: false, shift: false });
      i++;
      continue;
    }
    if (code >= 1 && code <= 26) {
      const letter = String.fromCharCode(code + 96);
      events.push({
        type: "key",
        name: letter,
        char: "",
        ctrl: true,
        alt: false,
        shift: false,
      });
      i++;
      continue;
    }

    const cp = data.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    events.push({
      type: "key",
      name: ch,
      char: ch,
      ctrl: false,
      alt: false,
      shift: ch.length === 1 && ch >= "A" && ch <= "Z",
    });
    i += ch.length;
  }

  return events;
}
