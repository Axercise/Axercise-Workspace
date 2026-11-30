// Stdio bridge for Hermes and other local MCP clients. Credentials stay in the
// process environment, never in arguments or MCP responses.
import readline from "node:readline";
const url = new URL(process.env.AXERCISE_BROWSER_URL || "http://127.0.0.1:3210/api/code/browser/mcp");
if (process.env.AXERCISE_BROWSER_PROJECT) url.searchParams.set("project", process.env.AXERCISE_BROWSER_PROJECT);
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", async line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.AXERCISE_BROWSER_TOKEN || ""}` }, body: JSON.stringify(message), signal: AbortSignal.timeout(310000) });
    if (message.id === undefined) return;
    if (!response.ok) throw new Error("Unavailable");
    process.stdout.write(JSON.stringify(await response.json()) + "\n");
  } catch {
    if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Workspace Browser unavailable. Start Axercise and open Browser in Code." } }) + "\n");
  }
});
