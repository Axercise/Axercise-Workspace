import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initialCodeFollow, latestChangedLine, nextCodeChange, receiveCodeChange, resumeCodeFollow } from "../src/lib/code-follow";
import type { CodeChange } from "../src/lib/code-project";
import { consumeSSE } from "../src/lib/client";

const change = (sequence: number, before: string, content: string, file = "src/demo.ts"): CodeChange => ({ sequence, path: file, before, file: { path: file, content, revision: String(sequence) }, at: sequence, kind: "modified" });
test("follow targets the most recent write, handles CRLF/deletions and retains the first baseline", () => {
  assert.equal(latestChangedLine("one\r\ntwo\r\nthree\r\n", "one\r\nchanged\r\nthree\r\n"), 2);
  assert.equal(latestChangedLine("one\ntwo\nthree", "one\nthree"), 1);
  assert.equal(latestChangedLine("", "first\nsecond\n"), 2);
  assert.equal(latestChangedLine("old", ""), 1);
  let state = receiveCodeChange(initialCodeFollow(), change(1, "start\nmiddle\nend", "start\nmiddle\nchanged"));
  state = receiveCodeChange(state, change(2, "start\nmiddle\nchanged", "edited\nmiddle\nchanged"));
  assert.equal(state.display!.line, 1);
  assert.equal(state.display!.original, "start\nmiddle\nend");
});

test("pause freezes the displayed code while new files keep arriving; step and resume select real snapshots", () => {
  const first = change(1, "before", "first");
  let state = receiveCodeChange(initialCodeFollow(), first);
  const frozen = state.display;
  state = { ...state, paused: true };
  state = receiveCodeChange(state, change(2, "first", "second"));
  state = receiveCodeChange(state, change(3, "other-before", "other-after", "other.ts"));
  assert.strictEqual(state.display, frozen);
  assert.equal(state.pending.length, 2);
  state = nextCodeChange(state);
  assert.equal(state.display!.file!.content, "second");
  assert.equal(state.paused, true);
  state = resumeCodeFollow(state);
  assert.equal(state.display!.path, "other.ts");
  assert.equal(state.display!.original, "other-before");
  assert.equal(state.paused, false);
  assert.equal(state.pending.length, 0);
});

test("follow memory and queued snapshots are bounded without losing the latest change or the frozen view", () => {
  let state = receiveCodeChange(initialCodeFollow(), change(1, "a", "b"));
  const frozen = state.display;
  state = { ...state, paused: true };
  for (let sequence = 2; sequence < 200; sequence++) state = receiveCodeChange(state, change(sequence, "a".repeat(50000), "b".repeat(50000), `${sequence}.ts`));
  assert.strictEqual(state.display, frozen);
  assert.ok(state.pending.length <= 20);
  assert.ok(state.files.length <= 32);
  assert.equal(resumeCodeFollow(state).display!.sequence, 199);
});

test("the real watcher follows writes, atomic replacements, new folders and deletions while excluding private/linked files", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-follow-test-"));
  process.env.AXERCISE_DATA_DIR = path.join(home, "data");
  const { openProject } = await import("../src/server/code-project");
  const { watchCodeProject } = await import("../src/server/code-watch");
  const { GET } = await import("../src/app/api/code/watch/route");
  const directory = path.join(home, "project"), outside = path.join(home, "outside");
  fs.mkdirSync(directory); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(directory, "demo.ts"), "const old = 'เดิม';\r\n");
  fs.writeFileSync(path.join(directory, ".env"), "fixture-private");
  fs.writeFileSync(path.join(directory, "binary.bin"), Buffer.from([0, 255]));
  fs.writeFileSync(path.join(directory, "large.ts"), "x".repeat(1_000_001));
  fs.writeFileSync(path.join(outside, "private.ts"), "fixture-outside");
  fs.linkSync(path.join(outside, "private.ts"), path.join(directory, "hardlink.ts"));
  fs.symlinkSync(outside, path.join(directory, "junction"), process.platform === "win32" ? "junction" : "dir");
  const project = openProject(directory), abort = new AbortController();
  const events: { event: string; value: Record<string, unknown> }[] = [];
  const response = await GET(new Request(`http://localhost/api/code/watch?project=${project.id}`, { headers: { host: "localhost", "x-axercise-client": "workspace" }, signal: abort.signal }));
  assert.equal(response.status, 200); assert.match(response.headers.get("content-type")!, /event-stream/);
  const consuming = consumeSSE(response, (event, value) => events.push({ event, value }));
  t.after(async () => {
    abort.abort(); await consuming;
    const target = path.resolve(home);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith("axercise-follow-test-"));
    fs.rmSync(target, { recursive: true, force: true });
  });
  const until = async (predicate: () => boolean) => {
    const deadline = Date.now() + 6000;
    while (!predicate()) { if (Date.now() > deadline) throw new Error("Timed out waiting for a filesystem event"); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  const changes = () => events.filter(row => row.event === "change").map(row => row.value as CodeChange);
  await until(() => events.some(row => row.event === "ready"));
  assert.equal(events.find(row => row.event === "ready")!.value.files, 1);
  fs.writeFileSync(path.join(directory, "demo.ts"), "const old = 'ใหม่';\r\nconst extra = 1;\r\n");
  await until(() => changes().some(row => row.path === "demo.ts"));
  assert.equal(changes()[0].before, "const old = 'เดิม';\r\n");
  assert.match(changes()[0].file!.content, /extra/);
  fs.writeFileSync(path.join(directory, "replace.tmp"), "atomic\n");
  fs.renameSync(path.join(directory, "replace.tmp"), path.join(directory, "demo.ts"));
  await until(() => changes().some(row => row.file?.content === "atomic\n"));
  fs.mkdirSync(path.join(directory, "src"));
  fs.writeFileSync(path.join(directory, "src", "ใหม่.ts"), "export const value = 1;\n");
  await until(() => changes().some(row => row.path === "src/ใหม่.ts"));
  assert.equal(changes().find(row => row.path === "src/ใหม่.ts")!.kind, "created");
  fs.writeFileSync(path.join(directory, ".env"), "fixture-private-changed");
  fs.writeFileSync(path.join(outside, "private.ts"), "fixture-outside-changed");
  fs.unlinkSync(path.join(directory, "demo.ts"));
  await until(() => changes().some(row => row.path === "demo.ts" && row.kind === "deleted"));
  assert.ok(changes().every(row => ![".env", "hardlink.ts", "binary.bin", "large.ts"].includes(row.path) && !row.path.startsWith("junction/")));
  let writes = 0;
  const writer = setInterval(() => {
    fs.writeFileSync(path.join(directory, "src", "continuous.ts"), `export const iteration = ${++writes};\n`);
    if (writes === 30) clearInterval(writer);
  }, 30);
  t.after(() => clearInterval(writer));
  await until(() => changes().some(row => row.path === "src/continuous.ts"));
  assert.ok(writes < 30, "continuous writes must become visible before writing stops");
  clearInterval(writer);
  assert.equal(new Set(changes().map(row => row.sequence)).size, changes().length);
  assert.equal(fs.readFileSync(path.join(directory, "src", "ใหม่.ts"), "utf8"), "export const value = 1;\n");
  abort.abort(); await consuming;
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  for (const control of controllers) watchCodeProject(project, control.signal);
  assert.throws(() => watchCodeProject(project, new AbortController().signal), { status: 429 });
  controllers.forEach(control => control.abort());
  const again = new AbortController(); watchCodeProject(project, again.signal); again.abort();
  const deniedHeaders: Record<string, string>[] = [{ host: "foreign.example", "x-axercise-client": "workspace" }, { host: "localhost" }];
  for (const headers of deniedHeaders) {
    const denied = await GET(new Request(`http://localhost/api/code/watch?project=${project.id}`, { headers })); assert.equal(denied.status, 403);
  }
  const invalid = await GET(new Request("http://localhost/api/code/watch?project=invalid", { headers: { host: "localhost", "x-axercise-client": "workspace" } })); assert.equal(invalid.status, 400);
});
