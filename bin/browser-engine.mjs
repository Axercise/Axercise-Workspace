import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import { createConnection } from "@playwright/mcp";
import { chromium } from "playwright";

// One MCP connection owns selection and element references for every client of
// this project. Viewer input and AI actions operate on its actual BrowserContext.
export async function connectBrowserTools(getContext, directory, outputDir) {
  let sequence = 0;
  const pending = new Map();
  const transport = {
    start: async () => {},
    close: async () => { for (const item of pending.values()) item.reject(new Error("Browser connection closed")); pending.clear(); },
    send: async message => {
      if (message.method === "roots/list") {
        transport.onmessage({ jsonrpc: "2.0", id: message.id, result: { roots: directory ? [{ uri: pathToFileURL(directory).href, name: path.basename(directory) }] : [] } });
      } else if (message.method && message.id !== undefined) {
        transport.onmessage({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unsupported client request" } });
      } else if (message.id !== undefined) {
        const item = pending.get(message.id); pending.delete(message.id);
        if (item) message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result);
      }
    },
  };
  const server = await createConnection({ browser: { isolated: false }, capabilities: ["core", "vision", "devtools"], webmcp: false, outputDir, redactUrlParams: ["access_token", "code", "id_token", "refresh_token"] }, getContext);
  await server.connect(transport);
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    transport.onmessage({ jsonrpc: "2.0", id, method, params });
  });
  await request("initialize", { protocolVersion: "2025-03-26", capabilities: { roots: { listChanged: false } }, clientInfo: { name: "axercise-shared-browser", version: "1.0.0" } });
  transport.onmessage({ jsonrpc: "2.0", method: "notifications/initialized" });
  return { request, close: () => server.close() };
}

export function browserURL(value) {
  if (value === "about:blank") return value;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use an http(s) URL without embedded credentials.");
  return url.href;
}

export class WorkspaceBrowser extends EventEmitter {
  constructor(project, storage) {
    super();
    this.project = project; this.storage = storage; this.mode = "ai";
    this.busy = false; this.closed = false; this.active = null; this.tabs = [];
    this.viewers = 0; this.lastFrame = null; this.cast = null; this.dialog = null;
    this.tools = connectBrowserTools(() => this.context(), project.directory, path.join(storage, "artifacts"));
  }
  async context() {
    if (this.closed) throw new Error("Browser stopped. Open it again in Code.");
    if (!this.contextPromise) {
      fs.mkdirSync(this.storage, { recursive: true });
      this.contextPromise = chromium.launchPersistentContext(path.join(this.storage, "profile"), {
        headless: true, viewport: { width: 1280, height: 800 }, acceptDownloads: true,
      }).then(context => {
        this.ctx = context;
        context.on("page", page => this.watchPage(page));
        for (const page of context.pages()) this.watchPage(page);
        context.on("close", () => { this.unavailable = true; this.active = null; this.lastFrame = null; this.notify(); });
        return context;
      }).catch(error => { this.contextPromise = null; throw error; });
    }
    return this.contextPromise;
  }
  watchPage(page) {
    // MCP selects tabs using the public bringToFront API. Follow those changes
    // immediately, including within a long running browser_run_code_unsafe call.
    const bring = page.bringToFront.bind(page);
    page.bringToFront = async () => { await bring(); this.select(page); };
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) this.notify(); });
    page.on("dialog", dialog => { this.dialog = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() }; this.notify(); });
    page.on("close", () => {
      if (page === this.active) this.select(this.ctx.pages().filter(item => !item.isClosed()).at(-1) || null);
      this.notify();
    });
    this.select(page);
  }
  select(page) {
    if (this.active === page) return;
    this.active = page; this.lastFrame = null; this.dialog = null;
    void this.startCast(); this.notify();
  }
  status() {
    return { running: !!this.ctx && !!this.active && !this.active.isClosed(), mode: this.mode, busy: this.busy, tool: this.tool || "", url: this.active?.url() || "about:blank", viewport: this.active?.viewportSize() || { width: 1280, height: 800 }, tabs: this.tabs, dialog: this.dialog };
  }
  notify() { this.emit("state", this.status()); }
  async refreshTabs() {
    this.tabs = await Promise.all((this.ctx?.pages() || []).map(async (page, index) => ({ index, title: await page.title().catch(() => "Tab"), url: page.url(), current: page === this.active })));
    this.notify();
  }
  async start() {
    if (this.ctx && this.active && !this.active.isClosed()) return this.status();
    await this.context();
    await this.call("browser_tabs", { action: "list" }, "ui");
    return this.status();
  }
  async call(name, args, source = "ai") {
    if (this.closed) throw new Error("Browser stopped. Open it again in Code.");
    if (source === "ai" && this.mode === "manual") throw new Error("The user is controlling the Workspace Browser. Wait until they return control to AI.");
    if (this.busy) throw new Error("Browser is busy. Wait for the current action to finish.");
    // Keep browser_close available, but clean up our owned context as well.
    if (name === "browser_navigate" && args?.url) browserURL(args.url);
    if (name === "browser_tabs" && args?.url) browserURL(args.url);
    this.busy = true; this.tool = name; this.notify();
    try {
      const result = await (await this.tools).request("tools/call", { name, arguments: args || {} });
      if (name === "browser_handle_dialog") this.dialog = null;
      // A resize changes screencast dimensions even when no tab was switched.
      if (name === "browser_resize") { this.lastFrame = null; await this.startCast(true); }
      await this.refreshTabs();
      return result;
    } finally { this.busy = false; this.tool = ""; this.notify(); }
  }
  async input(input) {
    if (this.mode !== "manual") throw new Error("Take control before interacting with the page.");
    if (this.busy) throw new Error("Wait for the current browser action to finish.");
    const page = this.active;
    if (!page || page.isClosed()) throw new Error("Open the Browser first.");
    this.busy = true;
    try {
      if (input.kind === "pointer") {
        const viewport = page.viewportSize();
        if (!Number.isFinite(input.x) || !Number.isFinite(input.y) || input.x < 0 || input.y < 0 || input.x > viewport.width || input.y > viewport.height) throw new Error("Invalid pointer coordinates.");
        await page.mouse.move(input.x, input.y);
        if (input.phase === "down") await page.mouse.down({ button: input.button || "left", clickCount: input.clickCount || 1 });
        if (input.phase === "up") await page.mouse.up({ button: input.button || "left", clickCount: input.clickCount || 1 });
      } else if (input.kind === "wheel") await page.mouse.wheel(input.x, input.y);
      else if (input.kind === "text") await page.keyboard.insertText(input.text);
      else if (input.kind === "key") await page.keyboard.press(input.key);
      else throw new Error("Unknown browser input.");
    } finally { this.busy = false; }
    await this.refreshTabs();
    return { ok: true };
  }
  subscribe(send) {
    this.viewers++;
    this.on("frame", send); send({ event: "state", data: this.status() });
    const state = data => send({ event: "state", data }); this.on("state", state);
    if (this.lastFrame) send({ event: "frame", data: this.lastFrame });
    void this.startCast();
    let detached = false;
    return () => {
      if (detached) return; detached = true;
      this.off("frame", send); this.off("state", state); this.viewers--;
      if (!this.viewers) void this.stopCast();
    };
  }
  async stopCast() {
    clearTimeout(this.frameTimer); this.frameTimer = null;
    const cast = this.cast; this.cast = null;
    if (cast) { await cast.send("Page.stopScreencast").catch(() => {}); await cast.detach().catch(() => {}); }
  }
  async startCast(force = false) {
    const generation = this.castGeneration = (this.castGeneration || 0) + 1;
    if (!force && this.cast && this.castPage === this.active) return;
    await this.stopCast();
    const page = this.active;
    if (!this.viewers || !page || page.isClosed() || !this.ctx) return;
    try {
      const cast = await this.ctx.newCDPSession(page);
      if (generation !== this.castGeneration || !this.viewers || this.active !== page) { await cast.detach(); return; }
      this.cast = cast; this.castPage = page;
      let last = 0, pending;
      const emit = data => {
        if (this.cast !== cast) return;
        this.lastFrame = { image: data, viewport: page.viewportSize() };
        this.emit("frame", { event: "frame", data: this.lastFrame });
      };
      cast.on("Page.screencastFrame", event => {
        void cast.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => {});
        pending = event.data;
        const flush = () => { this.frameTimer = null; last = Date.now(); emit(pending); };
        if (Date.now() - last >= 75) { clearTimeout(this.frameTimer); flush(); }
        else if (!this.frameTimer) this.frameTimer = setTimeout(flush, 75 - (Date.now() - last));
      });
      await cast.send("Page.startScreencast", { format: "jpeg", quality: 75, maxWidth: 1600, maxHeight: 1200, everyNthFrame: 1 });
      // CDP emits on repaint; seed static pages and reconnects immediately.
      emit((await page.screenshot({ type: "jpeg", quality: 75, timeout: 5000 })).toString("base64"));
    } catch { /* Navigation/closing can invalidate a cast; the next selection retries it. */ }
  }
  async close() {
    this.closed = true;
    await this.stopCast();
    await (await this.tools).close();
    await this.ctx?.close().catch(() => {});
    this.active = null; this.lastFrame = null; this.tabs = []; this.notify();
    this.emit("stopped");
  }
}
