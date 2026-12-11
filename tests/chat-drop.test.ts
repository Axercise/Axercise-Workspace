import { test } from "node:test";
import assert from "node:assert/strict";
import { extractDroppedFiles, hasDraggedFiles } from "../src/lib/chat-drop.ts";

test("hasDraggedFiles distinguishes OS file drags from text or internal drags", () => {
  assert.equal(hasDraggedFiles(null), false);
  assert.equal(hasDraggedFiles({ types: ["text/plain", "text/html"] }), false);
  assert.equal(hasDraggedFiles({ types: ["application/x-axercise-task"] }), false);
  assert.equal(hasDraggedFiles({ types: ["Files"] }), true);
  assert.equal(hasDraggedFiles({ items: [{ kind: "file" }] }), true);
  assert.equal(hasDraggedFiles({ files: [new File(["hello"], "note.txt", { type: "text/plain" })] }), true);
});

test("extractDroppedFiles collects dropped files, skips directories, and falls back to files list", () => {
  const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
  const png = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });

  const mixed = extractDroppedFiles({
    items: [
      { kind: "string" },
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => new File([], "folder") },
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => txt },
      { kind: "file", getAsFile: () => png },
    ],
  });
  assert.equal(mixed.skippedDirectories, 1);
  assert.deepEqual(mixed.files.map(f => f.name), ["notes.txt", "shot.png"]);

  const fallback = extractDroppedFiles({ files: [txt] });
  assert.equal(fallback.skippedDirectories, 0);
  assert.deepEqual(fallback.files.map(f => f.name), ["notes.txt"]);

  const dirOnly = extractDroppedFiles({
    items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => new File([], "dir") }],
    files: [new File([], "dir")],
  });
  assert.equal(dirOnly.skippedDirectories, 1);
  assert.equal(dirOnly.files.length, 0);
});
