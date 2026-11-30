import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DATA, updateConfig } from "./store";
import { AppError } from "./http";

export const AI_OAUTH_COOKIE = "axercise_ai_oauth";
const cookiePath = "/api/ai/auth/openrouter";
const lifetime = 10 * 60 * 1000;
const flowId = /^[a-zA-Z0-9_-]{43}$/;
const directory = () => path.join(DATA, "ai-oauth");
const flowFile = (state: string) => path.join(directory(), `${state}.json`);
type Flow = { verifier: string; origin: string; expiresAt: number };
function cookie(value: string, req: Request, maxAge: number) {
  return `${AI_OAUTH_COOKIE}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
}
function appOrigin(req: Request) {
  const url = new URL(req.url);
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(url.host) || url.host !== req.headers.get("host")) throw new AppError("Callback ต้องกลับมาที่ Workspace บนเครื่องนี้", 400);
  return url.origin;
}
export const clearAIOAuthCookie = (req: Request) => cookie("", req, 0);

export function startOpenRouterAuth(req: Request) {
  const origin = appOrigin(req);
  fs.mkdirSync(directory(), { recursive: true });
  for (const name of fs.readdirSync(directory()).filter(name => /^[a-zA-Z0-9_-]{43}\.json$/.test(name))) {
    try { const file = path.join(directory(), name); if (JSON.parse(fs.readFileSync(file, "utf8")).expiresAt < Date.now()) fs.unlinkSync(file); } catch { /* Leave unknown/corrupt data alone. */ }
  }
  if (fs.readdirSync(directory()).length > 64) throw new AppError("มีการเข้าสู่ระบบค้างอยู่หลายครั้ง ลองใหม่ภายหลัง", 429);
  const state = randomBytes(32).toString("base64url"), verifier = randomBytes(32).toString("base64url");
  const flow: Flow = { verifier, origin, expiresAt: Date.now() + lifetime };
  fs.writeFileSync(flowFile(state), JSON.stringify(flow), { mode: 0o600, flag: "wx" });
  const callback = new URL(`${cookiePath}/callback`, origin);
  callback.searchParams.set("state", state);
  const url = new URL("https://openrouter.ai/auth");
  url.searchParams.set("callback_url", callback.href);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("key_label", "Axercise Workspace");
  return { url: url.href, cookie: cookie(state, req, lifetime / 1000) };
}

export async function completeOpenRouterAuth(req: Request) {
  appOrigin(req);
  const url = new URL(req.url), state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
  const stored = req.headers.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(`${AI_OAUTH_COOKIE}=`))?.slice(AI_OAUTH_COOKIE.length + 1) || "";
  if (url.searchParams.getAll("state").length !== 1 || url.searchParams.getAll("code").length !== 1 || !flowId.test(state) || !flowId.test(stored)
    || !timingSafeEqual(Buffer.from(state), Buffer.from(stored)) || !code || code.length > 4000 || /[\s\x00-\x1f\x7f]/.test(code)) throw new AppError("การเข้าสู่ระบบไม่ถูกต้องหรือหมดอายุ", 400);
  const file = flowFile(state), claimed = `${file}.${randomBytes(8).toString("hex")}.claimed`;
  let flow: Flow;
  try {
    flow = JSON.parse(fs.readFileSync(file, "utf8"));
    if (flow.origin !== url.origin || flow.expiresAt <= Date.now() || !flowId.test(flow.verifier)) throw new Error();
    // Claim before the network call so two callbacks cannot exchange one code.
    fs.renameSync(file, claimed);
  } catch { throw new AppError("การเข้าสู่ระบบนี้หมดอายุหรือใช้ไปแล้ว เริ่มเชื่อมต่อใหม่", 400); }
  try {
    const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ code, code_verifier: flow.verifier, code_challenge_method: "S256" }),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (typeof result.key !== "string" || !result.key || result.key.length > 4000 || /\s/.test(result.key)) throw new Error();
    updateConfig(c => { c.openrouterKey = result.key; c.aiProviders ||= {}; (c.aiProviders.openrouter ||= {}).updatedAt = Date.now(); });
  } catch { throw new AppError("ยืนยันกับ OpenRouter ไม่สำเร็จ กรุณาลองเข้าสู่ระบบใหม่", 502); }
  finally { try { fs.unlinkSync(claimed); } catch { /* Private, consumed state is never reusable. */ } }
}

export function aiAuthCompletion(req: Request, ok: boolean) {
  const nonce = randomBytes(18).toString("base64"), origin = JSON.stringify(new URL(req.url).origin);
  const title = ok ? "เชื่อม OpenRouter แล้ว" : "เชื่อมต่อไม่สำเร็จ";
  const message = ok ? "กลับไปเลือกโมเดลใน Workspace ได้เลย" : "การยืนยันอาจหมดอายุ กรุณาเริ่มเชื่อมต่อใหม่จาก Workspace";
  const html = `<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;box-sizing:border-box;background:#171717;color:#eee;font:16px/1.8 system-ui,sans-serif;text-align:center}h1{font-size:24px}a{color:#fff}</style><body><h1>${title}</h1><p>${message}</p><a href="/?panel=settings">กลับ Workspace</a><script nonce="${nonce}">if(window.opener){window.opener.postMessage({type:"axercise:ai-auth",provider:"openrouter",ok:${ok}},${origin});window.close();}</script></body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Set-Cookie": clearAIOAuthCookie(req), "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  } });
}
