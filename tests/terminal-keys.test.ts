import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampTerminalFontSize,
  encodeCtrlChar,
  encodeSpecialKey,
  extractBufferText,
  formatTerminalPaste,
  shouldAutoFocusTerminal,
} from "../src/lib/terminal-keys";

test("encodes normal and DECCKM application cursor keys for TUI session pickers", () => {
  assert.equal(encodeSpecialKey("up"), "\x1b[A");
  assert.equal(encodeSpecialKey("down"), "\x1b[B");
  assert.equal(encodeSpecialKey("right"), "\x1b[C");
  assert.equal(encodeSpecialKey("left"), "\x1b[D");
  assert.equal(encodeSpecialKey("home"), "\x1b[H");
  assert.equal(encodeSpecialKey("end"), "\x1b[F");

  assert.equal(encodeSpecialKey("up", { applicationCursor: true }), "\x1bOA");
  assert.equal(encodeSpecialKey("down", { applicationCursor: true }), "\x1bOB");
  assert.equal(encodeSpecialKey("right", { applicationCursor: true }), "\x1bOC");
  assert.equal(encodeSpecialKey("left", { applicationCursor: true }), "\x1bOD");
  assert.equal(encodeSpecialKey("home", { applicationCursor: true }), "\x1bOH");
  assert.equal(encodeSpecialKey("end", { applicationCursor: true }), "\x1bOF");

  assert.equal(encodeSpecialKey("esc"), "\x1b");
  assert.equal(encodeSpecialKey("tab"), "\t");
  assert.equal(encodeSpecialKey("shift-tab"), "\x1b[Z");
  assert.equal(encodeSpecialKey("enter"), "\r");
  assert.equal(encodeSpecialKey("pgup"), "\x1b[5~");
  assert.equal(encodeSpecialKey("pgdn"), "\x1b[6~");
  assert.equal(encodeSpecialKey("ctrl-c"), "\x03");
  assert.equal(encodeSpecialKey("ctrl-d"), "\x04");
  assert.equal(encodeSpecialKey("ctrl-l"), "\x0c");
  assert.equal(encodeSpecialKey("ctrl-r"), "\x12");
});

test("encodes sticky Ctrl modifier characters like Termius and ignores non-ASCII/multi-char input", () => {
  assert.equal(encodeCtrlChar("c"), "\x03");
  assert.equal(encodeCtrlChar("C"), "\x03");
  assert.equal(encodeCtrlChar("a"), "\x01");
  assert.equal(encodeCtrlChar("z"), "\x1a");
  assert.equal(encodeCtrlChar("l"), "\x0c");
  assert.equal(encodeCtrlChar("["), "\x1b");
  assert.equal(encodeCtrlChar(" "), "\x00");
  assert.equal(encodeCtrlChar("?"), "\x7f");
  assert.equal(encodeCtrlChar("ab"), null);
  assert.equal(encodeCtrlChar("ก"), null);
  assert.equal(encodeCtrlChar(""), null);
});

test("formats clipboard paste for ConPTY with optional bracketed paste safety", () => {
  assert.equal(formatTerminalPaste("line1\r\nline2\nline3"), "line1\rline2\rline3");
  assert.equal(formatTerminalPaste(""), "");
  assert.equal(formatTerminalPaste("hello\nworld", true), "\x1b[200~hello\rworld\x1b[201~");
  // Prevent forged bracketed-paste terminator injection inside pasted text.
  assert.equal(formatTerminalPaste("safe\x1b[201~injected", true), "\x1b[200~safeinjected\x1b[201~");
});

test("clamps terminal font sizes safely and extracts wrapped xterm buffer lines cleanly", () => {
  assert.equal(clampTerminalFontSize(6), 10);
  assert.equal(clampTerminalFontSize(12.4), 12);
  assert.equal(clampTerminalFontSize(30), 20);
  assert.equal(clampTerminalFontSize(Number.NaN), 14);

  const lines = [
    { isWrapped: false, translateToString: () => "C:\\workspace> agy" },
    { isWrapped: false, translateToString: () => "long output part 1 " },
    { isWrapped: true, translateToString: () => "part 2" },
    { isWrapped: false, translateToString: () => "   " },
  ];
  const buffer = { length: lines.length, getLine: (index: number) => lines[index] };
  assert.equal(extractBufferText(buffer, 10), "C:\\workspace> agy\nlong output part 1 part 2");
  assert.equal(extractBufferText({ length: 0, getLine: () => undefined }), "");
});

test("disables automatic xterm focus on mobile and touch devices to avoid virtual keyboard popups", () => {
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 1440, coarsePointer: false }), true);
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 821, coarsePointer: false }), true);
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 820, coarsePointer: false }), false);
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 390, coarsePointer: true }), false);
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 844, coarsePointer: true }), false);
  assert.equal(shouldAutoFocusTerminal({ viewportWidth: 1024, coarsePointer: true }), false);
});
