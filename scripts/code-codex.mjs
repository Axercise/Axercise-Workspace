import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

const executable = process.env.AXERCISE_CODE_CODEX;
if (!executable || !fs.existsSync(executable)) { console.error("Codex CLI was not found. Install it, then open a new Workspace Terminal."); process.exit(1); }
const args = process.argv.slice(2);
const endpoint = process.env.AXERCISE_BROWSER_URL || "http://127.0.0.1:3210/api/code/browser/mcp";
const url = new URL(endpoint);
url.searchParams.set("project", process.env.AXERCISE_BROWSER_PROJECT || "");
// A separate server name avoids merging HTTP options into a user's existing
// stdio Playwright table. These overrides affect this process and its resumes.
const overrides = ["-c", `mcp_servers.workspace_browser={url=${JSON.stringify(url.href)},bearer_token_env_var="AXERCISE_BROWSER_TOKEN",startup_timeout_sec=30,tool_timeout_sec=300}`];
const configHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
try {
  const text = fs.readFileSync(path.join(configHome, "config.toml"), "utf8");
  if (/^\s*\[\s*mcp_servers\s*\.\s*(?:playwright|"playwright"|'playwright')\s*\]/m.test(text)) overrides.push("-c", "mcp_servers.playwright.enabled=false");
} catch { /* A new Codex installation can create its own config. */ }
const isScript = /\.[cm]?js$/i.test(executable);
const child = spawn(isScript ? process.execPath : executable, [...(isScript ? [executable] : []), ...overrides, ...args], { stdio: "inherit", windowsHide: true, env: process.env });
child.on("error", () => { console.error("Could not start Codex CLI."); process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
