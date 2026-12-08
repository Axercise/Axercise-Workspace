export type TerminalSpecialKey =
  | "esc"
  | "tab"
  | "shift-tab"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "pgup"
  | "pgdn"
  | "enter"
  | "space"
  | "backspace"
  | "ctrl-c"
  | "ctrl-d"
  | "ctrl-z"
  | "ctrl-l"
  | "ctrl-r"
  | "ctrl-a"
  | "ctrl-e"
  | "ctrl-u";

export type TerminalKeyOptions = {
  applicationCursor?: boolean;
};

/**
 * Encodes terminal control and navigation keys into VT100/ANSI sequences
 * compatible with xterm.js and Windows ConPTY (including TUI session pickers
 * that enable DECCKM application cursor keys mode).
 */
export function encodeSpecialKey(key: TerminalSpecialKey, options: TerminalKeyOptions = {}): string {
  const app = !!options.applicationCursor;
  switch (key) {
    case "esc": return "\x1b";
    case "tab": return "\t";
    case "shift-tab": return "\x1b[Z";
    case "up": return app ? "\x1bOA" : "\x1b[A";
    case "down": return app ? "\x1bOB" : "\x1b[B";
    case "right": return app ? "\x1bOC" : "\x1b[C";
    case "left": return app ? "\x1bOD" : "\x1b[D";
    case "home": return app ? "\x1bOH" : "\x1b[H";
    case "end": return app ? "\x1bOF" : "\x1b[F";
    case "pgup": return "\x1b[5~";
    case "pgdn": return "\x1b[6~";
    case "enter": return "\r";
    case "space": return " ";
    case "backspace": return "\x7f";
    case "ctrl-c": return "\x03";
    case "ctrl-d": return "\x04";
    case "ctrl-z": return "\x1a";
    case "ctrl-l": return "\x0c";
    case "ctrl-r": return "\x12";
    case "ctrl-a": return "\x01";
    case "ctrl-e": return "\x05";
    case "ctrl-u": return "\x15";
  }
}

/**
 * Applies a sticky Ctrl modifier to a single typed character (Termius-style).
 * Returns null if the input is not a single Ctrl-modifiable ASCII character.
 */
export function encodeCtrlChar(input: string): string | null {
  if (input.length !== 1) return null;
  const code = input.charCodeAt(0);
  if (code >= 0x61 && code <= 0x7a) return String.fromCharCode(code - 0x60); // a-z
  if (code >= 0x41 && code <= 0x5a) return String.fromCharCode(code - 0x40); // A-Z
  if (input === "@" || input === " ") return "\x00";
  if (input === "[") return "\x1b";
  if (input === "\\") return "\x1c";
  if (input === "]") return "\x1d";
  if (input === "^") return "\x1e";
  if (input === "_") return "\x1f";
  if (input === "?") return "\x7f";
  return null;
}

/**
 * Formats text pasted from clipboard or the mobile compose sheet for ConPTY.
 * Normalizes line endings to CR (\r) and wraps in bracketed paste markers when
 * the active terminal program has enabled bracketed paste mode.
 */
export function formatTerminalPaste(text: string, bracketedPaste = false): string {
  const normalized = text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
  if (!normalized) return "";
  if (!bracketedPaste) return normalized;
  const safe = normalized.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "");
  return `\x1b[200~${safe}\x1b[201~`;
}

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return 14;
  return Math.max(10, Math.min(20, Math.round(size)));
}

export type TerminalFocusPolicyInput = {
  viewportWidth: number;
  coarsePointer: boolean;
};

/**
 * Programmatic xterm.focus() opens the OS soft keyboard on mobile browsers.
 * Auto-focus only on non-touch desktop viewports; on mobile/touch devices,
 * open the keyboard only when the user explicitly taps the terminal screen
 * or opens the compose input.
 */
export function shouldAutoFocusTerminal({ viewportWidth, coarsePointer }: TerminalFocusPolicyInput): boolean {
  if (coarsePointer) return false;
  return viewportWidth > 820;
}

export type TerminalBufferLike = {
  length: number;
  getLine: (index: number) => { isWrapped?: boolean; translateToString: (trimRight?: boolean) => string } | undefined;
};

/**
 * Extracts recent readable lines from an xterm active buffer for touch-friendly
 * viewing and copying on mobile devices where canvas text selection is awkward.
 */
export function extractBufferText(buffer: TerminalBufferLike, maxLines = 250): string {
  const total = Math.max(0, buffer.length);
  if (!total) return "";
  const start = Math.max(0, total - Math.max(1, maxLines));
  const lines: string[] = [];
  for (let index = start; index < total; index++) {
    const row = buffer.getLine(index);
    if (!row) continue;
    const text = row.translateToString(true);
    if (row.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n");
}
