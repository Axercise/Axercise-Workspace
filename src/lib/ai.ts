import { AI_PROVIDER_IDS, AI_PROVIDERS } from "../../bin/ai-providers.mjs";
import type { AgentId, ModelOption } from "./types";
export { AI_PROVIDER_IDS, AI_PROVIDERS };
export type AIProviderId = typeof AI_PROVIDER_IDS[number];
export type AIProviderConnection = {
  id: string; label: string; configured: boolean; keyConfigured: boolean; baseUrl: string; model: string;
  freeOnly?: boolean;
  accounts: { agent: AgentId; configured: boolean }[];
  updatedAt?: number;
};
export type AISettings = { providers: AIProviderConnection[]; defaultProvider: string; defaultModel: string };
export type AIModelCatalog = {
  models: ModelOption[];
  errors: { provider: string; message: string }[];
  excludedCount?: number;
  verifiedAt?: number;
};

function redactSecrets(text: string) {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, "$1[redacted]")
    .replace(/\b(?:AIza[A-Za-z0-9_\-]{20,}|AQ\.[A-Za-z0-9_.\-]{20,}|sk-(?:proj-|or-v1-|ant-api\d+-)?[A-Za-z0-9_\-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, "[redacted]");
}

export function formatChatFailure(raw: string): string {
  const cleaned = redactSecrets(raw).replace(/\s+/g, " ").trim();
  if (/\b503\b|UNAVAILABLE|high demand|overloaded/i.test(cleaned)) {
    return "โมเดลที่เลือกกำลังโหลดสูงชั่วคราว (HTTP 503) กรุณาลองส่งอีกครั้งหรือสลับโมเดลใต้ช่องพิมพ์";
  }
  if (/\b429\b|RESOURCE_EXHAUSTED|rate[_\s-]?limit|quota/i.test(cleaned)) {
    if (/limit:\s*0|free[_\s-]?tier/i.test(cleaned)) {
      if (/generativelanguage\.googleapis\.com|gemini/i.test(cleaned)) {
        return "บัญชี Google AI Studio Free Tier ไม่มีโควตาสำหรับโมเดลนี้ (limit: 0, HTTP 429) โมเดลกลุ่ม Paid เช่น gemini-4-neon, gemini-4-carbon หรือ Pro ต้องเปิด Billing ใน Google AI Studio ก่อน ส่วน Free Tier ใช้ได้ เช่น gemini-3.5-flash-lite, gemini-3.1-flash-lite หรือ gemini-4-hydrogen";
      }
      return "บัญชี Free Tier ไม่มีโควตาสำหรับโมเดลนี้ (HTTP 429) กรุณาเลือกโมเดลที่รองรับ Free Tier หรือเปิด Billing";
    }
    return "ผู้ให้บริการจำกัดอัตราการเรียกใช้งานหรือโควตาเต็มชั่วคราว (HTTP 429) กรุณารอสักครู่หรือสลับโมเดล";
  }
  if (/\b400\b.*interactions\s+api|interactions\s+api/i.test(cleaned)) {
    return "โมเดลนี้รองรับเฉพาะ Interactions API ไม่รองรับการสนทนาในแชท (HTTP 400) กรุณาเลือกโมเดลอื่น";
  }
  if (/\b404\b|NOT_FOUND|no longer available|model.*not found/i.test(cleaned)) {
    return "ไม่พบโมเดลนี้หรือผู้ให้บริการปิดใช้งานแล้ว (HTTP 404) กรุณาเลือกโมเดลใหม่";
  }
  if (/\b402\b|insufficient|credit|billing/i.test(cleaned)) {
    return "บัญชีผู้ให้บริการต้องมีเครดิตเพิ่มเติมสำหรับโมเดลนี้ (HTTP 402)";
  }
  if (/\b401\b|\b403\b|Unauthorized|API_KEY_INVALID|authentication failed|permission denied/i.test(cleaned)) {
    return "API Key หรือสิทธิ์บัญชีไม่ถูกต้อง (HTTP 401/403) กรุณาตรวจการเชื่อมต่อใน ตั้งค่า → AI";
  }
  if (/timed?\s*out|ECONN|connection error|network|stream connection/i.test(cleaned)) {
    return "เชื่อมต่อผู้ให้บริการ AI ไม่สำเร็จหรือหมดเวลา กรุณาลองส่งอีกครั้ง";
  }
  const detail = cleaned.replace(/^(?:⚠️\s*)?(?:API call failed(?:\s+after\s+\d+\s+retries)?|Provider authentication failed|Billing or credits exhausted)\s*[:—-]\s*/i, "").trim();
  return detail ? `เรียกโมเดล AI ไม่สำเร็จ: ${detail.slice(0, 220)}` : "Hermes ทำงานไม่สำเร็จ ตรวจโมเดลและการเชื่อมต่อของคุณ";
}

export function extractStreamError(value: Record<string, unknown>): string {
  const err = value.error;
  const raw = typeof err === "string"
    ? err
    : err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string"
      ? String((err as { message: string }).message)
      : typeof value.message === "string"
        ? value.message
        : "";
  return raw.trim() ? formatChatFailure(raw) : "Hermes ทำงานไม่สำเร็จ ตรวจโมเดลและการเชื่อมต่อของคุณ";
}

export function detectChatFailure(content: string): string | null {
  const trimmed = content.trim();
  if (!/^(?:⚠️\s*)?(?:API call failed(?:\s+after\s+\d+\s+retries)?\s*[:—-]|Provider authentication failed\s*:|Billing or credits exhausted\s*:|Provider reported usage\/credit exhaustion)/i.test(trimmed)) return null;
  return formatChatFailure(trimmed);
}

export function isOpenRouterFreeModel(id: string): boolean {
  const trimmed = id.trim();
  return trimmed === "openrouter/free" || trimmed.endsWith(":free");
}

const GEMINI_PREFERRED_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.5-flash",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
];

export function preferredModelForProvider(
  providerId: string,
  providers: AIProviderConnection[] | undefined,
  models: ModelOption[],
  defaultProvider?: string,
  defaultModel?: string,
): string {
  const connection = providers?.find(row => row.id === providerId);
  const openrouterFreeOnly = providerId === "openrouter" && !!connection?.freeOnly;
  const providerModels = models.filter(item => item.provider === providerId);
  const verifiedOnly = providerModels.length > 0 && providerModels.every(item => item.verified === true);
  const allowed = (id: string) => (!openrouterFreeOnly || isOpenRouterFreeModel(id)) && (!verifiedOnly || providerModels.some(item => item.id === id));

  if (providerId === defaultProvider && defaultModel?.trim() && allowed(defaultModel)) return defaultModel.trim();
  const saved = connection?.model?.trim();
  if (saved && allowed(saved)) return saved;
  if (providerId === "openrouter") {
    if (models.some(item => item.provider === "openrouter" && item.id === "openrouter/free")) return "openrouter/free";
    const firstFree = models.find(item => item.provider === "openrouter" && isOpenRouterFreeModel(item.id))?.id?.trim();
    return firstFree || "openrouter/free";
  }
  if (providerId === "gemini") {
    const preferred = GEMINI_PREFERRED_MODELS.find(id => models.some(item => item.provider === "gemini" && item.id === id));
    if (preferred) return preferred;
  }
  const first = models.find(item => item.provider === providerId)?.id?.trim();
  if (first) return first;
  return "";
}
