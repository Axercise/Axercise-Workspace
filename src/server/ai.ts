import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { AI_PROVIDER_IDS, AI_PROVIDERS, QWEN_ENDPOINTS, providerDefinition, providerKey, providerBaseUrl } from "../../bin/ai-providers.mjs";
import { providerConfigured, publicProviderConnections } from "../../bin/provider-auth.mjs";
import { agents, agentEnv, findHermes } from "../../bin/runtime.mjs";
import { config, updateConfig, DATA, ROOT } from "./store";
import { AppError } from "./http";
import { hermes } from "./hermes";
import { normalizeModels } from "../lib/models";
import { isOpenRouterFreeModel, type AISettings, type AIModelCatalog, type AIProviderId } from "../lib/ai";
import type { AgentId, ModelOption } from "../lib/types";
import { currentCodexCredential } from "../../bin/codex-health.mjs";
import { classifyProbeResponse, clearProviderVerification, recordModelVerification, verifyProviderModels } from "./ai-verify";

export const aiProviderId = z.enum(AI_PROVIDER_IDS);
export const aiModelId = z.string().trim().min(1).max(200).refine(value => !/[\x00-\x1f\x7f]/.test(value), "ชื่อโมเดลไม่ถูกต้อง");
const secret = z.string().trim().max(4000).refine(value => !/[\x00-\x1f\x7f]/.test(value), "API Key ไม่ถูกต้อง");
export const connectionUpdate = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), provider: aiProviderId, apiKey: secret.optional(), baseUrl: z.string().trim().max(2000).optional(), freeOnly: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("remove"), provider: aiProviderId }).strict(),
]);

export function aiSettings(): AISettings {
  const c = config();
  return { providers: publicProviderConnections(c, DATA) as AISettings["providers"], defaultProvider: c.defaultProvider, defaultModel: c.defaultModel };
}
export function validateAIBaseUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new AppError("ใส่ Base URL ของ API ให้ถูกต้อง"); }
  if (url.username || url.password || url.search || url.hash || !["https:", "http:"].includes(url.protocol)
    || (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new AppError("ใช้ HTTPS หรือ HTTP บน localhost และใส่ Key ในช่อง API Key แยกจาก URL");
  }
  return url.href.replace(/\/+$/, "");
}
export function saveAIConnection(input: unknown) {
  const value = connectionUpdate.parse(input), definition = providerDefinition(value.provider)!;
  if (definition.kind === "oauth") throw new AppError("ผู้ให้บริการนี้ต้องเข้าสู่ระบบผ่าน Hermes");
  let baseUrl: string | undefined;
  if (value.action === "save" && value.baseUrl !== undefined) {
    if (!["custom:axercise", "alibaba"].includes(value.provider)) throw new AppError("ผู้ให้บริการนี้ใช้ API endpoint มาตรฐาน");
    baseUrl = validateAIBaseUrl(value.baseUrl);
    if (value.provider === "alibaba" && !QWEN_ENDPOINTS.includes(baseUrl)) throw new AppError("เลือกภูมิภาค Qwen ที่รองรับ");
  }
  if (value.action === "save" && value.freeOnly !== undefined && value.provider !== "openrouter") {
    throw new AppError("โหมดเฉพาะโมเดล :free รองรับสำหรับ OpenRouter เท่านั้น");
  }
  updateConfig(c => {
    c.aiProviders ||= {};
    if (value.action === "remove") {
      if (value.provider === "openrouter") c.openrouterKey = "";
      delete c.aiProviders[value.provider];
    } else {
      const entry = c.aiProviders[value.provider] ||= {};
      if (value.apiKey) { if (value.provider === "openrouter") c.openrouterKey = value.apiKey; else entry.apiKey = value.apiKey; }
      if (baseUrl !== undefined) entry.baseUrl = baseUrl;
      if (value.freeOnly !== undefined) {
        entry.freeOnly = value.freeOnly;
        if (value.freeOnly) {
          if (entry.model && !isOpenRouterFreeModel(entry.model)) entry.model = "openrouter/free";
          if (c.defaultProvider === "openrouter" && c.defaultModel && !isOpenRouterFreeModel(c.defaultModel)) c.defaultModel = "openrouter/free";
        }
      }
      if (definition.kind === "custom" && !entry.baseUrl) throw new AppError("ใส่ Base URL สำหรับ Custom endpoint");
      entry.updatedAt = Date.now();
    }
  });
  catalogs.clear();
  clearProviderVerification(value.provider);
  return aiSettings();
}

function upstreamFailure(status: number): never {
  if (status === 401 || status === 400) throw new AppError("ผู้ให้บริการไม่ยอมรับ API Key หรือข้อมูลการเชื่อมต่อ ตรวจ Key อีกครั้ง", 401);
  if (status === 403) throw new AppError("บัญชีไม่มีสิทธิ์เข้าถึง API หรือรายชื่อโมเดลนี้", 403);
  if (status === 402) throw new AppError("บัญชีผู้ให้บริการต้องมีเครดิตหรือสิทธิ์ใช้งานเพิ่มเติม", 402);
  if (status === 429) throw new AppError("ผู้ให้บริการจำกัดการเรียกชั่วคราว ลองใหม่ภายหลัง", 429);
  if (status === 404) throw new AppError("Endpoint นี้ไม่มีรายการโมเดล คุณระบุชื่อโมเดลเองได้", 404);
  throw new AppError("ผู้ให้บริการยังไม่พร้อมให้โหลดโมเดล ลองใหม่หรือระบุชื่อโมเดลเอง", 502);
}
async function readCatalog(url: string, headers: Record<string, string>): Promise<Record<string, any>> {
  try {
    const response = await fetch(url, { headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000) });
    if (!response.ok) upstreamFailure(response.status);
    const text = await response.text();
    if (Buffer.byteLength(text) > 12 * 1024 * 1024) throw new AppError("รายชื่อโมเดลมีขนาดใหญ่เกินไป", 502);
    const result = JSON.parse(text);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error();
    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("ติดต่อ API ของผู้ให้บริการไม่ได้ ตรวจอินเทอร์เน็ตและ Endpoint แล้วลองใหม่", 502);
  }
}
function textModel(id: string, provider: string, row: Record<string, any>) {
  if (row.lifecycle === "retired" || /(?:embedding|embed-|rerank|whisper|transcri|(?:^|[-/])tts(?:[-/]|$)|realtime|dall-e|gpt-image|imagen|veo-|grok-imagine|wan[0-9])/i.test(id)) return false;
  if (Array.isArray(row.architecture?.output_modalities) && !row.architecture.output_modalities.includes("text")) return false;
  if (provider === "gemini") {
    if (Array.isArray(row.supportedGenerationMethods) && !row.supportedGenerationMethods.includes("generateContent")) return false;
    if (/(?:^|[-/])(?:image|nano-banana|lyria|genie|antigravity|deep-research|robotics|computer-use|omni)(?:[-/0-9.]|$)/i.test(id)) return false;
  }
  return provider !== "openai-api" || /^(gpt-|chatgpt-|o\d|codex-)/.test(id);
}

const catalogs = new Map<string, { expires: number; models: ModelOption[] }>();
async function nativeModels(provider: string, agent: AgentId) {
  if (provider === "openai-codex") {
    try {
      const auth = JSON.parse(fs.readFileSync(path.join(DATA, "hermes", agent, "auth.json"), "utf8"));
      const credential = currentCodexCredential(auth);
      if (credential) {
        const result = await readCatalog("https://chatgpt.com/backend-api/codex/models?client_version=1.0.0", { Authorization: `Bearer ${credential.token}`, "ChatGPT-Account-Id": credential.account, "Accept-Encoding": "identity" });
        if (Array.isArray(result.models)) {
          const models = result.models.filter((row: any) => row && typeof (row.slug || row.id) === "string" && row.visibility !== "hidden" && row.supported_in_api !== false && !row.upgrade)
            .map((row: any) => ({ id: row.slug || row.id, provider, label: String(row.display_name || row.slug || row.id), vision: Array.isArray(row.input_modalities) ? row.input_modalities.includes("image") : undefined }));
          if (models.length) return models;
        }
      }
    } catch { /* Hermes owns refresh-token locking and multi-account renewal. */ }
  }
  const response = await hermes(agent, "api/model/options");
  if (!response.ok) throw new AppError("Hermes ยังโหลดรายชื่อโมเดลบัญชีนี้ไม่ได้ ลองใหม่หรือระบุชื่อโมเดลเอง", 503);
  return normalizeModels(await response.json()).filter(model => model.provider === provider);
}
export async function providerModels(
  provider: AIProviderId,
  agent: AgentId = "hermes",
  refresh = false,
  options: { freeOnly?: boolean } = {},
): Promise<ModelOption[]> {
  const c = config(), definition = providerDefinition(provider)!;
  const home = path.join(DATA, "hermes", agent);
  if (!providerConfigured(c, provider, home)) throw new AppError("เชื่อม API Key หรือบัญชีของผู้ให้บริการนี้ก่อน", 409);
  const key = providerKey(c, provider), baseUrl = providerBaseUrl(c, provider);
  if (definition.kind === "oauth" || (definition.nativeAuth && !key)) return nativeModels(provider, agent);
  const freeOnly = provider === "openrouter" ? (options.freeOnly ?? !!c.aiProviders?.openrouter?.freeOnly) : false;
  const fingerprint = createHash("sha256").update(JSON.stringify([provider, key, baseUrl, freeOnly])).digest("hex");
  const cached = catalogs.get(fingerprint);
  if (!refresh && cached && cached.expires > Date.now()) return cached.models;
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  let url = `${baseUrl}/models`;
  if (definition.style === "gemini") { delete headers.Authorization; headers["x-goog-api-key"] = key; url += "?pageSize=1000"; }
  if (definition.style === "anthropic") { headers["anthropic-version"] = "2026-10-21"; url += "?limit=1000"; }
  if (provider === "openrouter") await readCatalog(`${baseUrl}/key`, headers);
  const rows: Record<string, any>[] = [];
  // Follow only pagination values on the same configured endpoint, never URLs
  // returned by an upstream service. Keep discovery bounded.
  for (let page = 0; page < 5; page++) {
    const result = await readCatalog(url, headers);
    const data = definition.style === "gemini" ? result.models : result.data;
    if (!Array.isArray(data)) throw new AppError("ผู้ให้บริการส่งรายชื่อโมเดลในรูปแบบที่อ่านไม่ได้", 502);
    rows.push(...data.filter(row => row && typeof row === "object"));
    if (rows.length >= 10000) break;
    const next = new URL(url);
    if (definition.style === "gemini" && typeof result.nextPageToken === "string" && result.nextPageToken) next.searchParams.set("pageToken", result.nextPageToken);
    else if (definition.style === "anthropic" && result.has_more && typeof result.last_id === "string" && result.last_id) next.searchParams.set("after_id", result.last_id);
    else break;
    if (next.href === url) break;
    url = next.href;
  }
  const seen = new Set<string>();
  const models: ModelOption[] = [];
  for (const row of rows) {
    const id = String(row.id || row.name || "").replace(/^models\//, "");
    if (!id || id.length > 200 || /[\x00-\x1f\x7f]/.test(id) || (key && id.includes(key)) || seen.has(id) || !textModel(id, provider, row)) continue;
    const isFree = provider === "openrouter" ? isOpenRouterFreeModel(id) : undefined;
    if (freeOnly && !isFree) continue;
    seen.add(id);
    let label = String(row.display_name || row.displayName || row.name || id).slice(0, 250);
    if (key) label = label.split(key).join("[redacted]");
    const modalities = row.architecture?.input_modalities;
    const vision = Array.isArray(modalities) ? modalities.includes("image") : typeof row.capabilities?.vision?.supported === "boolean" ? row.capabilities.vision.supported : undefined;
    models.push({ id, provider, label, vision, ...(isFree ? { free: true } : {}) });
  }
  models.sort((a, b) => {
    if (provider === "openrouter") {
      if (a.id === "openrouter/free" && b.id !== "openrouter/free") return -1;
      if (b.id === "openrouter/free" && a.id !== "openrouter/free") return 1;
    }
    return a.id.localeCompare(b.id);
  });
  if (!models.length) {
    throw new AppError(
      freeOnly ? "ไม่พบโมเดล :free จาก OpenRouter ในตอนนี้ ลองกดโหลดใหม่หรือปิดโหมดเฉพาะฟรี" : "ไม่พบโมเดลสนทนาจาก API นี้ คุณยังระบุชื่อโมเดลเองได้",
      404,
    );
  }
  if (catalogs.size > 30) catalogs.clear();
  catalogs.set(fingerprint, { models, expires: Date.now() + 60000 });
  return models;
}

export async function allAIModels(agent: AgentId): Promise<AIModelCatalog> {
  const c = config(), result: AIModelCatalog = { models: [], errors: [] };
  const connected = AI_PROVIDERS.filter(provider => providerConfigured(c, provider.id, path.join(DATA, "hermes", agent)));
  // Small batches limit simultaneous catalog calls and Python inventory work.
  for (let index = 0; index < connected.length; index += 3) {
    await Promise.all(connected.slice(index, index + 3).map(async provider => {
      try { result.models.push(...await providerModels(aiProviderId.parse(provider.id), agent)); }
      catch (error) { result.errors.push({ provider: provider.id, message: (error as Error).message }); }
      const manual = c.aiProviders?.[provider.id]?.model || (c.defaultProvider === provider.id ? c.defaultModel : "");
      const skipPaidOpenRouter = provider.id === "openrouter" && !!c.aiProviders?.openrouter?.freeOnly && !!manual && !isOpenRouterFreeModel(manual);
      if (manual && !skipPaidOpenRouter && !result.models.some(model => model.provider === provider.id && model.id === manual)) {
        result.models.push({ id: manual, provider: provider.id, label: manual, ...(provider.id === "openrouter" && isOpenRouterFreeModel(manual) ? { free: true } : {}) });
      }
    }));
  }
  return result;
}

export async function usableProviderModels(
  provider: AIProviderId,
  agent: AgentId = "hermes",
  refresh = false,
  options: { freeOnly?: boolean } = {},
): Promise<AIModelCatalog> {
  const discovered = await providerModels(provider, agent, refresh, options);
  const verified = await verifyProviderModels(provider, discovered, { agent, force: refresh, freeOnly: options.freeOnly });
  return {
    models: verified.models,
    errors: [],
    excludedCount: verified.excludedCount,
    verifiedAt: verified.verifiedAt,
  };
}

export async function usableAllAIModels(agent: AgentId = "hermes", refresh = false): Promise<AIModelCatalog> {
  const c = config();
  const result: AIModelCatalog = { models: [], errors: [], excludedCount: 0, verifiedAt: 0 };
  const connected = AI_PROVIDERS.filter(provider => providerConfigured(c, provider.id, path.join(DATA, "hermes", agent)));
  for (let index = 0; index < connected.length; index += 2) {
    await Promise.all(connected.slice(index, index + 2).map(async provider => {
      try {
        const providerId = aiProviderId.parse(provider.id);
        const verified = await usableProviderModels(providerId, agent, refresh);
        result.models.push(...verified.models);
        result.excludedCount = (result.excludedCount || 0) + (verified.excludedCount || 0);
        if (verified.verifiedAt && verified.verifiedAt > (result.verifiedAt || 0)) result.verifiedAt = verified.verifiedAt;
      } catch (error) {
        result.errors.push({ provider: provider.id, message: (error as Error).message });
      }
    }));
  }
  return result;
}

const modelTestRequest = z.object({
  provider: aiProviderId,
  model: aiModelId,
  agent: z.enum(["hermes", "secretary", "developer"]).default("hermes"),
}).strict();

function modelTestFailure(status: number, snippet: string, provider?: AIProviderId): never {
  if (status === 503 || status === 529) throw new AppError(`โมเดลนี้ฝั่งผู้ให้บริการกำลังโหลดสูงชั่วคราว (HTTP ${status}) ลองใหม่ภายหลังหรือเลือกโมเดลอื่น`, 503);
  if (status === 429) {
    if (/limit:\s*0|free[_\s-]?tier/i.test(snippet)) {
      if (provider === "gemini") {
        throw new AppError("บัญชี Google AI Studio Free Tier ไม่มีโควตาสำหรับโมเดลนี้ (limit: 0, HTTP 429) โมเดลกลุ่ม Paid เช่น gemini-4-neon, gemini-4-carbon หรือ Pro ต้องเปิด Billing ใน Google AI Studio ก่อน ส่วน Free Tier ใช้ได้ เช่น gemini-3.5-flash-lite, gemini-3.1-flash-lite หรือ gemini-4-hydrogen", 429);
      }
      throw new AppError("บัญชี Free Tier ไม่มีโควตาสำหรับโมเดลนี้ (HTTP 429) กรุณาเลือกโมเดลที่รองรับ Free Tier หรือเปิด Billing", 429);
    }
    throw new AppError("ผู้ให้บริการจำกัดอัตราการเรียกหรือโควตาเต็มชั่วคราว (HTTP 429) กรุณารอสักครู่หรือเลือกโมเดลอื่น", 429);
  }
  if (status === 404) throw new AppError("ไม่พบโมเดลนี้หรือผู้ให้บริการปิดการเข้าถึงสำหรับบัญชีใหม่แล้ว (HTTP 404)", 404);
  if (status === 402) throw new AppError("บัญชีผู้ให้บริการต้องมีเครดิตเพิ่มเติมสำหรับโมเดลนี้ (HTTP 402)", 402);
  if (status === 401) throw new AppError("API Key ไม่ถูกต้องหรือหมดอายุ (HTTP 401) กรุณาตรวจ Key อีกครั้ง", 401);
  if (status === 403) throw new AppError("บัญชีไม่มีสิทธิ์ใช้งานโมเดลนี้ (HTTP 403)", 403);
  if (status === 400) {
    if (/interactions\s+api/i.test(snippet)) throw new AppError("โมเดลนี้รองรับเฉพาะ Interactions API ไม่รองรับการสนทนาแบบข้อความ (HTTP 400) กรุณาเลือกโมเดลสนทนาอื่น", 400);
    throw new AppError("โมเดลนี้ไม่รองรับคำขอสนทนาแบบข้อความหรือชื่อโมเดลไม่ถูกต้อง (HTTP 400)", 400);
  }
  throw new AppError(`โมเดลยังไม่พร้อมตอบกลับ (HTTP ${status}) ลองใหม่หรือเลือกโมเดลอื่น`, 502);
}

export async function testAIModel(input: unknown) {
  const value = modelTestRequest.parse(input), c = config(), definition = providerDefinition(value.provider)!;
  const home = path.join(DATA, "hermes", value.agent);
  if (!providerConfigured(c, value.provider, home)) throw new AppError("เชื่อม API Key หรือบัญชีของผู้ให้บริการนี้ก่อน", 409);
  if (value.provider === "openrouter" && c.aiProviders?.openrouter?.freeOnly && !isOpenRouterFreeModel(value.model)) {
    throw new AppError("เปิดโหมด OpenRouter เฉพาะโมเดล :free อยู่ กรุณาเลือกโมเดลที่ลงท้ายด้วย :free หรือ openrouter/free (หรือปิดโหมดเฉพาะฟรีในตั้งค่า)", 400);
  }
  const key = providerKey(c, value.provider), baseUrl = providerBaseUrl(c, value.provider), started = Date.now();
  if (definition.kind === "oauth" || (definition.nativeAuth && !key)) {
    const profile = agents.find(agent => agent.id === value.agent)!;
    let runtime;
    try { runtime = findHermes(); } catch { throw new AppError("ไม่พบ Hermes สำหรับทดสอบบัญชีนี้", 503); }
    await new Promise<void>((resolve, reject) => {
      const child = execFile(runtime.python, ["-u", path.join(ROOT, "scripts", "learning-ai.py")], {
        cwd: runtime.install,
        env: { ...agentEnv(profile), AXERCISE_HERMES_INSTALL: runtime.install },
        timeout: 35000, maxBuffer: 65536, windowsHide: true,
      }, (error, stdout) => {
        if (error) return reject(new AppError("ทดสอบโมเดลผ่านบัญชี Hermes ไม่สำเร็จ ตรวจการล็อกอินและสิทธิ์โมเดลอีกครั้ง", 502));
        try {
          const parsed = JSON.parse(stdout);
          if (parsed.error || typeof parsed.content !== "string" || !parsed.content.trim()) return reject(new AppError("โมเดลไม่ส่งคำตอบกลับมา ตรวจสิทธิ์โมเดลอีกครั้ง", 502));
          resolve();
        } catch { reject(new AppError("อ่านผลทดสอบจาก Hermes ไม่สำเร็จ", 502)); }
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(JSON.stringify({ requestId: `probe_${randomUUID()}`, provider: value.provider, model: value.model, prompt: "Reply OK" }));
    });
    const latencyMs = Date.now() - started;
    recordModelVerification(value.provider, value.model, { status: "usable", latencyMs, code: 200 }, value.agent);
    return { ok: true, provider: value.provider, model: value.model, latencyMs, message: `โมเดล ${value.model} ตอบกลับได้ปกติ (${latencyMs} ms)` };
  }
  let url = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  let payload: Record<string, unknown> = { model: value.model, max_tokens: 8, messages: [{ role: "user", content: "Reply OK" }] };
  if (definition.style === "gemini") {
    const modelId = value.model.replace(/^models\//, "");
    delete headers.Authorization;
    headers["x-goog-api-key"] = key;
    url = `${baseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
    payload = { contents: [{ role: "user", parts: [{ text: "Reply OK" }] }], generationConfig: { maxOutputTokens: 8 } };
  } else if (definition.style === "anthropic") {
    headers["anthropic-version"] = "2026-10-21";
    url = `${baseUrl}/messages`;
  }
  try {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(35000) });
    const raw = (await response.text()).slice(0, 4096);
    const safe = key ? raw.split(key).join("[redacted]") : raw;
    if (!response.ok) {
      const classified = classifyProbeResponse(response.status, safe);
      recordModelVerification(value.provider, value.model, classified, value.agent);
      modelTestFailure(response.status, safe, value.provider);
    }
    const latencyMs = Date.now() - started;
    recordModelVerification(value.provider, value.model, { status: "usable", latencyMs, code: response.status }, value.agent);
    return { ok: true, provider: value.provider, model: value.model, latencyMs, message: `โมเดล ${value.model} ตอบกลับได้ปกติ (${latencyMs} ms)` };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("ติดต่อผู้ให้บริการ AI ไม่ได้หรือหมดเวลา ตรวจอินเทอร์เน็ตและ Endpoint แล้วลองใหม่", 502);
  }
}
