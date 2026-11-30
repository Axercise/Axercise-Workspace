import fs from "node:fs";
import { AppError } from "./http";
import { codeFileLimit, listCodeEntries, readCodeFile } from "./code-project";
import type { CodeChange, CodeFile, CodeProject } from "../lib/code-project";

const ignored = /(?:^|\/)(?:dist|build|out|coverage|target|venv|__pycache__|\.git|\.axercise|node_modules|\.next|\.venv|\.ssh|\.aws|\.cache|\.turbo|\.idea|\.vscode)(?:\/|$)|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|\.env(?:\..*)?|auth\.json|credentials\.json|tokens?\.json|client_secret.*\.json)$|\.(?:map|tsbuildinfo|lock)$/i;
const maxFiles = 4000, maxBytes = 16 * 1024 * 1024;
let active = 0;

// Each stream owns its watcher and baseline. No shell output or credentials
// are parsed, and every file read goes through the Code project boundary.
export function watchCodeProject(project: CodeProject, signal: AbortSignal) {
  if (active >= 4) throw new AppError("เปิดการติดตามครบ 4 หน้าต่างแล้ว ปิดหน้าที่ไม่ได้ใช้ก่อน", 429);
  active++;
  const encoder = new TextEncoder(), files = new Map<string, CodeFile>(), pending = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>(), missing = new Set<string>();
  const firstSignal = new Map<string, number>();
  let watcher: fs.FSWatcher | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let closed = false, ready = false, bytes = 0, limited = false, sequence = 0, noticeSent = false;

  function finish() {
    if (closed) return;
    closed = true; active--; watcher?.close(); clearInterval(heartbeat); clearTimeout(pumpTimer);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear(); firstSignal.clear(); pending.clear(); missing.clear(); files.clear(); signal.removeEventListener("abort", abort);
  }
  function abort() { finish(); try { controller.close(); } catch {} }
  function emit(event: string, value: object) {
    if (!closed) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
  }
  function notice() {
    limited = true;
    if (!noticeSent && ready && (controller.desiredSize || 0) > 0) {
      noticeSent = true; emit("notice", { message: "โปรเจกต์มีไฟล์มาก ติดตามข้อความได้ไม่เกิน 4,000 ไฟล์ / 16 MB ต่อหน้า" });
    }
  }
  function schedule(relative: string, delay = 160) {
    if (closed || !relative || ignored.test(relative) || relative.split("/").some(part => !part || part === "." || part === "..")) return;
    if (timers.size + pending.size >= maxFiles && !timers.has(relative) && !pending.has(relative)) { notice(); return; }
    if (!firstSignal.has(relative)) firstSignal.set(relative, Date.now());
    clearTimeout(timers.get(relative));
    timers.set(relative, setTimeout(() => {
      timers.delete(relative); firstSignal.delete(relative); pending.delete(relative); pending.add(relative); pump();
    }, Math.min(delay, Math.max(0, 400 - (Date.now() - firstSignal.get(relative)!)))));
  }
  async function folder(relative: string, initial: boolean, depth = 0) {
    if (closed || depth > 40 || ignored.test(relative)) return;
    let entries;
    try { entries = listCodeEntries(project, relative); } catch { return; }
    for (const entry of entries) {
      if (closed || ignored.test(entry.path)) continue;
      if (initial && (files.size >= maxFiles || bytes >= maxBytes)) { limited = true; return; }
      if (entry.kind === "folder") await folder(entry.path, initial, depth + 1);
      else if (!initial) schedule(entry.path);
      else {
        try {
          const file = readCodeFile(project, entry.path), size = Buffer.byteLength(file.content);
          if (bytes + size > maxBytes) { limited = true; continue; }
          files.set(entry.path, file); bytes += size;
        } catch { /* Binary, oversized, private and linked files are excluded. */ }
      }
    }
    // Yield during startup on large projects so file events and cancellation
    // are serviced between directories.
    if (initial) await new Promise<void>(resolve => setImmediate(resolve));
  }
  function pump() {
    if (closed || !ready || pumpTimer) return;
    let count = 0;
    for (const relative of pending) {
      if ((controller.desiredSize || 0) <= 0 || count++ >= 8) break;
      pending.delete(relative);
      const previous = files.get(relative);
      let file: CodeFile | null;
      try { file = readCodeFile(project, relative); missing.delete(relative); }
      catch (error) {
        if (error instanceof AppError && error.status === 404) {
          // Editors often unlink then rename during atomic saves.
          if (previous && !missing.has(relative)) { missing.add(relative); schedule(relative, 260); continue; }
          file = null; missing.delete(relative);
          for (const name of files.keys()) if (name.startsWith(relative + "/")) schedule(name);
        } else { void folder(relative, false); continue; }
      }
      if ((!file && !previous) || file?.revision === previous?.revision) continue;
      const nextBytes = bytes - Buffer.byteLength(previous?.content || "") + Buffer.byteLength(file?.content || "");
      if (file && ((!previous && files.size >= maxFiles) || nextBytes > maxBytes)) { notice(); continue; }
      const change: CodeChange = {
        sequence: ++sequence, path: relative,
        before: previous?.content ?? (limited ? file?.content || "" : ""), file,
        kind: !file ? "deleted" : previous || limited ? "modified" : "created", at: Date.now(),
      };
      bytes = nextBytes;
      if (file) files.set(relative, file); else files.delete(relative);
      emit("change", change);
    }
    if (pending.size && (controller.desiredSize || 0) > 0) pumpTimer = setTimeout(() => { pumpTimer = undefined; pump(); }, 20);
  }
  return new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      try {
        watcher = fs.watch(project.directory, { recursive: true }, (_event, name) => {
          if (name) schedule(String(name).replaceAll("\\", "/"));
        });
        watcher.on("error", () => { if (!closed) { emit("watch-error", { message: "การติดตามไฟล์หยุดลง กดเชื่อมต่อใหม่เพื่อติดตามต่อ" }); abort(); } });
        void folder("", true).then(() => {
          if (closed) return;
          ready = true; emit("ready", { files: files.size, limited }); pump();
        }).catch(() => { if (!closed) { emit("watch-error", { message: "เตรียมรายการไฟล์ไม่สำเร็จ เปิดโปรเจกต์แล้วลองใหม่" }); abort(); } });
        heartbeat = setInterval(() => { if (!closed && (controller.desiredSize || 0) > 0) emit("ping", {}); }, 15000);
      } catch { emit("watch-error", { message: "เปิดการติดตามโฟลเดอร์นี้ไม่ได้ ลองเปิดโปรเจกต์ใหม่" }); abort(); }
    },
    pull() { pump(); },
    cancel() { finish(); },
  }, { highWaterMark: codeFileLimit * 2, size: chunk => chunk.byteLength });
}
