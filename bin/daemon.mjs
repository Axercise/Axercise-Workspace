import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createController, CONTROL_HOST, CONTROL_PORT } from "./control.mjs";
import { root, dataDir, agents, ensureConfig, readConfig, writeJSON, findHermes, hermesArgs, provision, agentEnv } from "./runtime.mjs";
import { initializeDesktopNotifications, sendDesktopNotifications, sendDesktopHealthNotifications, sendDesktopBriefings, sendDesktopTeamsAlerts } from "./desktop-notifications.mjs";
import { providerConfigured } from "./provider-auth.mjs";
import { PRIMARY_AGENT, daemonConfigFingerprint, nextRetryDelayMs, secondaryStartWaitMs } from "./daemon-schedule.mjs";
ensureConfig();
const children = new Map(); let stopping = false, fingerprint = "", timer, tick;
const retry = new Map();
const processStartedAt = new Map();
const failureCounts = new Map();
const intentionalStops = new WeakSet();
let primaryReady = false, primaryReadyAt = 0, primaryProbeTimer = null, reconcileSoon = null, reconcileSoonAt = Infinity;
const instanceId = randomUUID(), startedAt = new Date().toISOString();
function clearTimers() {
  if (primaryProbeTimer) { clearTimeout(primaryProbeTimer); primaryProbeTimer = null; }
  if (reconcileSoon) { clearTimeout(reconcileSoon); reconcileSoon = null; reconcileSoonAt = Infinity; }
}
function scheduleReconcile(delayMs) {
  if (stopping) return;
  const wait = Math.max(50, Math.round(delayMs));
  const targetAt = Date.now() + wait;
  if (reconcileSoon && reconcileSoonAt <= targetAt) return;
  if (reconcileSoon) clearTimeout(reconcileSoon);
  reconcileSoonAt = targetAt;
  reconcileSoon = setTimeout(() => { reconcileSoon = null; reconcileSoonAt = Infinity; reconcile(); }, wait);
  reconcileSoon.unref?.();
}
function schedulePrimaryProbe(delayMs = 750) {
  if (stopping || primaryReady || !children.has(PRIMARY_AGENT)) return;
  if (primaryProbeTimer) return;
  primaryProbeTimer = setTimeout(() => {
    primaryProbeTimer = null;
    void probePrimaryHealth();
  }, delayMs);
  primaryProbeTimer.unref?.();
}
async function probePrimaryHealth() {
  if (stopping || primaryReady || !children.has(PRIMARY_AGENT)) return;
  const profile = agents.find(item => item.id === PRIMARY_AGENT);
  if (!profile) return;
  try {
    const response = await fetch(`http://127.0.0.1:${profile.port}/health`, {
      headers: { Authorization: `Bearer ${readConfig().gatewayKeys[PRIMARY_AGENT]}` },
      signal: AbortSignal.timeout(800),
    });
    if (response.ok && children.has(PRIMARY_AGENT) && !stopping) {
      primaryReady = true;
      primaryReadyAt = Date.now();
      reconcile();
      return;
    }
  } catch {}
  if (!stopping && !primaryReady && children.has(PRIMARY_AGENT)) schedulePrimaryProbe(750);
}
function terminate(proc) { if (!proc || proc.exitCode !== null || !proc.pid) return; if (process.platform === "win32") { try { execFileSync("taskkill.exe", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {} } else proc.kill(); }
const runtimePath = path.join(dataDir, "runtime.json");
function record() { writeJSON(runtimePath, { pid: process.pid, instanceId, startedAt, webPid: children.get("web")?.pid || null, children: [...children.values()].map(p => p.pid).filter(Boolean) }); }
function start(name, command, args, cwd, env) {
  const log = fs.openSync(path.join(dataDir, `${name}.log`), "a");
  const proc = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["ignore", log, log] }); fs.closeSync(log);
  const launchedAt = Date.now();
  children.set(name, proc);
  processStartedAt.set(name, launchedAt);
  if (name === PRIMARY_AGENT) {
    primaryReady = false;
    primaryReadyAt = 0;
    if (primaryProbeTimer) { clearTimeout(primaryProbeTimer); primaryProbeTimer = null; }
    schedulePrimaryProbe(750);
  }
  record();
  let ended = false;
  const onEnded = (spawnFailed = false) => {
    if (ended) return;
    ended = true;
    if (children.get(name) === proc) children.delete(name);
    if (name === PRIMARY_AGENT && !children.has(PRIMARY_AGENT)) {
      primaryReady = false;
      primaryReadyAt = 0;
      if (primaryProbeTimer) { clearTimeout(primaryProbeTimer); primaryProbeTimer = null; }
    }
    if (spawnFailed) fs.appendFileSync(path.join(dataDir, `${name}.log`), "\nProcess could not start. Check the installed runtime.\n");
    if (!intentionalStops.has(proc) && !stopping) {
      const { delayMs, nextFailures } = nextRetryDelayMs({ failures: failureCounts.get(name) || 0, uptimeMs: Date.now() - launchedAt });
      failureCounts.set(name, nextFailures);
      retry.set(name, Date.now() + delayMs);
      scheduleReconcile(delayMs + 50);
    }
    if (!stopping) record();
  };
  proc.on("error", () => onEnded(true));
  proc.on("exit", () => onEnded(false));
  return proc;
}
const controller = createController({ getToken: () => readConfig().serviceToken, getStatus: () => ({ pid: process.pid, instanceId, startedAt, webPid: children.get("web")?.pid || null }), onStop: () => void stop(), onRestartAgent: async agent => {
  const profile = agents.find(item => item.id === agent);
  try { const response = await fetch(`http://127.0.0.1:${profile.port}/health/detailed`, { headers: { Authorization: `Bearer ${readConfig().gatewayKeys[agent]}` }, signal: AbortSignal.timeout(1500) }); if (response.ok) { const data = await response.json(), work = data.readiness?.checks?.background_queues || {}; if (data.gateway_busy || Number(data.active_agents) > 0 || Number(work.active_api_runs) > 0 || Number(work.active_delegations) > 0 || Number(work.process_completions) > 0) return false; } } catch {}
  try { const state = JSON.parse(fs.readFileSync(path.join(dataDir, "hermes", agent, "gateway_state.json"), "utf8")); if (Number(state.active_agents) > 0) { try { process.kill(Number(state.pid), 0); return false; } catch {} } } catch {}
  setTimeout(() => { if (stopping) return; const child = children.get(agent); if (child) { intentionalStops.add(child); children.delete(agent); terminate(child); } retry.delete(agent); failureCounts.delete(agent); if (agent === PRIMARY_AGENT) { primaryReady = false; primaryReadyAt = 0; } record(); reconcile(); }, 50);
  return true;
} });
// Acquire the single-instance listener before starting any agent process.
await new Promise(resolve => { const failed = error => { console.error(`Cannot start the Axercise controller (${error.code || "listen error"}).`); process.exit(1); }; controller.once("error", failed); controller.listen({ host: CONTROL_HOST, port: CONTROL_PORT, exclusive: true }, () => { controller.off("error", failed); controller.on("error", () => void stop()); resolve(); }); });
provision();
function ensureWeb() {
  if (children.has("web") || (retry.get("web") || 0) > Date.now()) return;
  const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
  start("web", process.execPath, [nextBin, fs.existsSync(path.join(root, ".next", "BUILD_ID")) ? "start" : "dev", "--hostname", "127.0.0.1", "--port", "3210"], root, { ...process.env, AXERCISE_ROOT: root, AXERCISE_MANAGED: "1", AXERCISE_INSTANCE_ID: instanceId, AXERCISE_CONTROLLER_PID: String(process.pid), NEXT_TELEMETRY_DISABLED: "1" });
}
function ensureBrowser() {
  if (children.has("browser") || (retry.get("browser") || 0) > Date.now()) return;
  start("browser", process.execPath, [path.join(root, "bin", "browser-service.mjs")], root, { ...process.env, AXERCISE_ROOT: root });
}
function reconcile() {
  if (stopping) return; ensureWeb(); ensureBrowser();
  const c = readConfig();
  const next = daemonConfigFingerprint(c);
  if (next !== fingerprint) {
    provision();
    fingerprint = next;
    primaryReady = false;
    primaryReadyAt = 0;
    if (primaryProbeTimer) { clearTimeout(primaryProbeTimer); primaryProbeTimer = null; }
    for (const [name, proc] of [...children]) if (name !== "web" && name !== "browser") { intentionalStops.add(proc); children.delete(name); terminate(proc); retry.delete(name); failureCounts.delete(name); processStartedAt.delete(name); }
    record();
  }
  let hermes; try { hermes = findHermes(); } catch { return; }
  const now = Date.now();
  const orderedAgents = [...agents.filter(a => a.id === PRIMARY_AGENT), ...agents.filter(a => a.id !== PRIMARY_AGENT)];
  const primaryHome = path.join(dataDir, "hermes", PRIMARY_AGENT);
  const primaryEnabled = orderedAgents.some(a => a.id === PRIMARY_AGENT) && providerConfigured(c, c.defaultProvider, primaryHome) && !fs.existsSync(path.join(primaryHome, "axercise-login.lock"));
  let secondaryIndex = 0;
  for (const agent of orderedAgents) {
    const isSecondary = agent.id !== PRIMARY_AGENT;
    const index = isSecondary ? secondaryIndex++ : 0;
    const home = path.join(dataDir, "hermes", agent.id);
    const ready = providerConfigured(c, c.defaultProvider, home);
    if (!ready || children.has(agent.id) || fs.existsSync(path.join(home, "axercise-login.lock"))) continue;
    const retryAt = retry.get(agent.id) || 0;
    if (retryAt > now) { scheduleReconcile(retryAt - now + 50); continue; }
    const waitMs = secondaryStartWaitMs({
      agentId: agent.id,
      secondaryIndex: index,
      primaryEnabled,
      primaryReady,
      primaryReadyAt,
      primaryStartedAt: processStartedAt.get(PRIMARY_AGENT) || 0,
      now,
    });
    if (waitMs > 0) { scheduleReconcile(waitMs + 50); continue; }
    start(agent.id, hermes.python, [...hermesArgs, "gateway", "run"], root, agentEnv(agent));
  }
}
reconcile();
timer = setInterval(reconcile, 5000);
let tickBusy = false;
async function reminderTick() {
  if (tickBusy || stopping) return;
  tickBusy = true;
  try {
    await initializeDesktopNotifications();
    const response = await fetch("http://127.0.0.1:3210/api/internal/tick", { method: "POST", headers: { Authorization: `Bearer ${readConfig().serviceToken}` }, signal: AbortSignal.timeout(55000) });
    if (response.ok) { const data = await response.json(); await sendDesktopNotifications(data.desktop || []); await sendDesktopHealthNotifications(data.healthDesktop || []); await sendDesktopBriefings(data.briefingDesktop || []); await sendDesktopTeamsAlerts(data.teamsDesktop || []); }
  } catch {} finally { tickBusy = false; }
}
tick = setInterval(() => void reminderTick(), 20000);
setTimeout(() => void reminderTick(), 5000).unref();
async function stop() { if (stopping) return; stopping = true; clearInterval(timer); clearInterval(tick); clearTimers(); controller.close(); for (const proc of children.values()) terminate(proc); await new Promise(r => setTimeout(r, 500)); try { fs.unlinkSync(runtimePath); } catch {} process.exit(0); }
process.on("SIGTERM", stop); process.on("SIGINT", stop);
process.on("uncaughtException", () => { void stop(); });
