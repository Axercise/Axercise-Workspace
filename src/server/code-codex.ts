import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, config } from "./store";

export function codeCodexEnvironment(project: string, env: Record<string, string | undefined>) {
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path") || "Path";
  const original = env[pathKey] || "";
  let executable: string | undefined;
  for (const folder of original.split(path.delimiter)) {
    const directory = folder.replace(/^"|"$/g, "");
    if (!directory) continue;
    const npm = path.join(directory, "node_modules", "@openai", "codex", "bin", "codex.js");
    const standalone = path.join(directory, "codex.exe");
    if (fs.existsSync(/* turbopackIgnore: true */ npm)) { executable = npm; break; }
    if (fs.existsSync(/* turbopackIgnore: true */ standalone)) { executable = standalone; break; }
  }
  if (!executable) return;
  const folder = path.join(DATA, "code", "terminal-bin");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "codex.cmd"), '@echo off\r\n"%AXERCISE_CODE_NODE%" "%AXERCISE_CODE_LAUNCHER%" %*\r\n', { mode: 0o600 });
  env[pathKey] = folder + path.delimiter + original;
  env.AXERCISE_CODE_NODE = process.execPath;
  env.AXERCISE_CODE_LAUNCHER = path.join(ROOT, "scripts", "code-codex.mjs");
  env.AXERCISE_CODE_CODEX = executable;
  env.AXERCISE_BROWSER_PROJECT = project;
  env.AXERCISE_BROWSER_TOKEN = config().serviceToken;
  env.AXERCISE_BROWSER_URL = `http://127.0.0.1:${process.env.AXERCISE_WEB_PORT || "3210"}/api/code/browser/mcp`;
}
