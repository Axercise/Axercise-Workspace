import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import { createBrowserService } from "../bin/browser-service.mjs";
import { browserURL } from "../bin/browser-engine.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-browser-test-"));
process.env.AXERCISE_DATA_DIR = path.join(home, "data");
const { openProject } = await import("../src/server/code-project");
const { updateConfig } = await import("../src/server/store");
const { POST: control, GET: events } = await import("../src/app/api/code/browser/route");
const { POST: mcpRoute, GET: mcpGet, DELETE: mcpDelete } = await import("../src/app/api/code/browser/mcp/route");
const { codeCodexEnvironment } = await import("../src/server/code-codex");
const token = "dummy-browser-test-secret-not-a-real-credential";
const firstDir = path.join(home, "project เรียน"), secondDir = path.join(home, "project two");
fs.mkdirSync(firstDir); fs.mkdirSync(secondDir);
const project = openProject(firstDir), second = openProject(secondDir);
updateConfig(value => { value.serviceToken = token; });
const fixture = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>Browser fixture</title><style>body{font:20px sans-serif}input,button{font:inherit}body{min-height:2000px}</style><h1>Shared page</h1><label>ข้อความ <input id="message" /></label><button id="save" onclick="document.querySelector('output').textContent=document.querySelector('input').value;localStorage.saved=document.querySelector('input').value">Save</button><output></output><button id="dialog" onclick="alert('Fixture alert')">Dialog</button><a href="/second">Second</a>`);
});
await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
const fixtureURL = `http://127.0.0.1:${(fixture.address() as import("node:net").AddressInfo).port}`;
const service = createBrowserService({ dataDir: process.env.AXERCISE_DATA_DIR, getToken: () => token });
await new Promise<void>(resolve => service.server.listen(0, "127.0.0.1", resolve));
const port = String((service.server.address() as import("node:net").AddressInfo).port);
process.env.AXERCISE_BROWSER_PORT = port;
const base = `http://127.0.0.1:${port}`;
let id = 0;
const request = (value: object, p = project.id) => new Request("http://127.0.0.1:3210/api/code/browser", { method: "POST", headers: { host: "127.0.0.1:3210", "Content-Type": "application/json", "X-Axercise-Client": "workspace" }, body: JSON.stringify({ project: p, ...value }) });
async function rpc(name: string, args: object, p = project.id) {
  const response = await mcpRoute(new Request(`http://127.0.0.1:3210/api/code/browser/mcp?project=${p}`, { method: "POST", headers: { host: "127.0.0.1:3210", Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) }));
  assert.equal(response.status, 200);
  return (await response.json()).result;
}
const text = (result: { content: { type: string; text?: string }[] }) => result.content.filter(item => item.type === "text").map(item => item.text).join("\n");
after(async () => {
  await service.close(); await new Promise<void>(resolve => fixture.close(() => resolve()));
  const target = path.resolve(home); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith("axercise-browser-test-"));
  fs.rmSync(target, { recursive: true, force: true });
});

test("Browser routes reject cross-origin controls, missing bearer tokens and unregistered projects", async () => {
  assert.equal((await mcpRoute(new Request("http://127.0.0.1:3210/api/code/browser/mcp", { method: "POST", headers: { host: "127.0.0.1:3210" }, body: "{}" }))).status, 401);
  assert.equal((await control(new Request("http://127.0.0.1:3210/api/code/browser", { method: "POST", headers: { host: "127.0.0.1:3210", origin: "https://example.invalid", "X-Axercise-Client": "workspace" }, body: "{}" }))).status, 403);
  assert.equal((await control(request({ action: "status" }, randomUUID()))).status, 404);
  assert.equal((await events(new Request(`http://127.0.0.1:3210/api/code/browser?project=${project.id}`, { headers: { host: "127.0.0.1:3210" } }))).status, 403);
  assert.equal((await fetch(base + "/health")).status, 401);
  assert.throws(() => browserURL("file:///C:/private.txt")); assert.throws(() => browserURL("https://user:password@example.invalid"));
});

test("MCP handshake and discovery do not require opening a browser/project", async () => {
  const call = async (method: string, params: object = {}) => (await fetch(base + "/mcp", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json();
  const init = await call("initialize", { protocolVersion: "2025-03-26" }); assert.equal(init.result.protocolVersion, "2025-03-26");
  const list = await call("tools/list"); assert.ok(list.result.tools.some((tool: { name: string }) => tool.name === "browser_snapshot"));
  assert.equal(fs.existsSync(path.join(process.env.AXERCISE_DATA_DIR!, "code/browser", project.id, "profile")), false);
  const headers = { host: "127.0.0.1:3210", Authorization: `Bearer ${token}` };
  assert.equal((await mcpGet(new Request("http://127.0.0.1:3210/api/code/browser/mcp", { headers }))).status, 405);
  assert.equal((await mcpDelete(new Request("http://127.0.0.1:3210/api/code/browser/mcp", { method: "DELETE", headers }))).status, 204);
});

test("AI tools and streamed viewer share the same page, tabs and screenshots", async () => {
  const start = await control(request({ action: "start" })); assert.equal(start.status, 200);
  assert.equal((await start.json()).running, true);
  const controller = new AbortController();
  const response = await fetch(base + `/events?project=${project.id}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
  const reader = response.body!.getReader(); let packets = "";
  const read = async () => { const result = await reader.read(); packets += new TextDecoder().decode(result.value); };
  const nav = await rpc("browser_navigate", { url: fixtureURL }); assert.ok(!nav.isError, text(nav));
  while (!packets.includes('"image":') || !packets.includes(fixtureURL)) await Promise.race([read(), new Promise((_, reject) => setTimeout(() => reject(new Error("No live frame")), 12000).unref())]);
  const frames = [...packets.matchAll(/^data: (.+)$/gm)].map(match => JSON.parse(match[1])).filter(item => item.image);
  assert.ok(frames.length); assert.equal(Buffer.from(frames.at(-1).image, "base64").subarray(0, 2).toString("hex"), "ffd8");
  controller.abort(); await reader.cancel().catch(() => {});
  const tabs = await rpc("browser_tabs", { action: "new", url: fixtureURL + "/second" }); assert.ok(!tabs.isError, text(tabs));
  let state = await (await control(request({ action: "status" }))).json(); assert.equal(state.tabs.length, 2); assert.ok(state.url.endsWith("/second"));
  await rpc("browser_tabs", { action: "select", index: 0 });
  state = await (await control(request({ action: "status" }))).json(); assert.equal(state.tabs[0].current, true); assert.equal(state.url, fixtureURL + "/");
});

test("manual control blocks AI until handed back, preserves Thai input and click results", async () => {
  assert.equal((await control(request({ action: "input", input: { kind: "text", text: "blocked" } }))).status, 409);
  await control(request({ action: "mode", mode: "manual" }));
  const blocked = await rpc("browser_snapshot", {}); assert.equal(blocked.isError, true); assert.match(text(blocked), /user is controlling/);
  // Fixture positions are read from the shared page before manual input.
  await control(request({ action: "mode", mode: "ai" }));
  const result = await rpc("browser_evaluate", { function: "() => {const r=document.querySelector('input').getBoundingClientRect();return {x:r.x+10,y:r.y+10}}" });
  const coordinates = JSON.parse(text(result).match(/### Result\s*([\s\S]*?)(?:\n###|$)/)![1]);
  await control(request({ action: "mode", mode: "manual" }));
  for (const phase of ["down", "up"]) assert.equal((await control(request({ action: "input", input: { kind: "pointer", phase, ...coordinates } }))).status, 200);
  assert.equal((await control(request({ action: "input", input: { kind: "text", text: "สวัสดี ไทย café 🚀" } }))).status, 200);
  await control(request({ action: "input", input: { kind: "key", key: "Tab" } }));
  await control(request({ action: "input", input: { kind: "key", key: "Enter" } }));
  await control(request({ action: "mode", mode: "ai" }));
  const saved = await rpc("browser_evaluate", { function: "() => ({text:document.querySelector('output').textContent,saved:localStorage.saved})" });
  assert.match(text(saved), /สวัสดี ไทย café 🚀/);
  const other = await rpc("browser_navigate", { url: fixtureURL }, second.id); assert.ok(!other.isError);
  const isolated = await rpc("browser_evaluate", { function: "() => localStorage.saved || 'empty'" }, second.id); assert.match(text(isolated), /empty/);
});

test("resizing, dialogs and stopping a project preserve the other browser", async () => {
  assert.ok(!(await rpc("browser_resize", { width: 390, height: 844 })).isError);
  assert.equal((await (await control(request({ action: "status" }))).json()).viewport.width, 390);
  await rpc("browser_evaluate", { function: "() => {setTimeout(()=>alert('Fixture alert'),100);return true}" });
  await new Promise(resolve => setTimeout(resolve, 300));
  let state = await (await control(request({ action: "status" }))).json(); assert.equal(state.dialog.message, "Fixture alert");
  assert.ok(!(await rpc("browser_handle_dialog", { accept: true })).isError);
  state = await (await control(request({ action: "status" }))).json(); assert.equal(state.dialog, null);
  assert.equal((await control(request({ action: "stop" }))).status, 200);
  assert.equal((await (await control(request({ action: "status" }))).json()).running, false);
  assert.equal((await (await control(request({ action: "status" }, second.id))).json()).running, true);
});

test("reopening the viewer and taking control do not interrupt an AI action already running", async () => {
  const running = rpc("browser_run_code_unsafe", { code: "async (page) => { await new Promise(resolve => setTimeout(resolve, 1200)); return page.url(); }" }, second.id);
  await new Promise(resolve => setTimeout(resolve, 200));
  const reopened = await control(request({ action: "start" }, second.id)); assert.equal(reopened.status, 200); assert.equal((await reopened.json()).busy, true);
  assert.equal((await control(request({ action: "mode", mode: "manual" }, second.id))).status, 200);
  assert.equal((await control(request({ action: "input", input: { kind: "key", key: "Tab" } }, second.id))).status, 409);
  const complete = await running; assert.ok(!complete.isError, text(complete));
  assert.equal((await rpc("browser_snapshot", {}, second.id)).isError, true);
  await control(request({ action: "mode", mode: "ai" }, second.id));
});

test("a stopped browser reuses its own persisted profile without reviving another project's data", async () => {
  assert.equal((await control(request({ action: "start" }))).status, 200);
  await rpc("browser_navigate", { url: fixtureURL });
  const saved = await rpc("browser_evaluate", { function: "() => localStorage.saved" }); assert.match(text(saved), /สวัสดี ไทย café 🚀/);
});

test("Workspace Codex launcher scopes configuration to the child and preserves resume arguments", () => {
  const fake = path.join(home, "fake codex.mjs"), codexHome = path.join(home, "codex-home"); fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, "config.toml"), '[mcp_servers.playwright]\ncommand="dummy"\n');
  fs.writeFileSync(fake, "console.log(JSON.stringify(process.argv.slice(2)))");
  const before = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
  const args = JSON.parse(execFileSync(process.execPath, ["scripts/code-codex.mjs", "resume", "session-id", "ข้อความ with spaces"], { cwd: process.cwd(), encoding: "utf8", windowsHide: true, env: { ...process.env, CODEX_HOME: codexHome, AXERCISE_CODE_CODEX: fake, AXERCISE_BROWSER_PROJECT: project.id, AXERCISE_BROWSER_TOKEN: token } }));
  assert.deepEqual(args.slice(-3), ["resume", "session-id", "ข้อความ with spaces"]);
  assert.ok(args.some((value: string) => value.includes("mcp_servers.workspace_browser=")));
  assert.ok(args.includes("mcp_servers.playwright.enabled=false")); assert.ok(!JSON.stringify(args).includes(token));
  assert.equal(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8"), before);
  const npmDir = path.join(home, "npm"); fs.mkdirSync(path.join(npmDir, "node_modules/@openai/codex/bin"), { recursive: true });
  fs.writeFileSync(path.join(npmDir, "node_modules/@openai/codex/bin/codex.js"), "");
  const env: Record<string, string | undefined> = { Path: npmDir }; codeCodexEnvironment(project.id, env);
  assert.equal(env.AXERCISE_BROWSER_PROJECT, project.id); assert.equal(env.AXERCISE_BROWSER_TOKEN, token);
  assert.ok(env.Path!.includes("terminal-bin"));
});
