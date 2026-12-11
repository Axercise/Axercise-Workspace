import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { AI_PROVIDERS, providerBaseUrl, providerKey } from "../../bin/ai-providers.mjs";
import { publicProviderConnections } from "../../bin/provider-auth.mjs";
import { AGENTS, type AgentId, type ModelOption } from "../lib/types";
import { isOpenRouterFreeModel, type AIProviderId } from "../lib/ai";
import {
  computeRemainingPercent,
  emptyUsageStats,
  formatUsd,
  modelLimitKey,
  PROVIDER_DASHBOARD_URLS,
  providerLimitKey,
  resolveUsageProvider,
  type AgentUsageSummary,
  type CustomUsageLimit,
  type ModelUsageRow,
  type ProviderUsageCard,
  type UsageAgentFilter,
  type UsageQuotaWindow,
  type UsageRange,
  type UsageReport,
  type UsageStats,
} from "../lib/usage";
import { allAIModels } from "./ai";
import { atomicJSON, config, DATA, type Config } from "./store";

export const usageRangeSchema = z.enum(["today", "7d", "30d", "all"]).default("7d");
export const usageAgentSchema = z.enum(["all", "hermes", "secretary", "developer"]).default("all");

const limitKeyRegex = /^(provider:[a-z0-9:_-]{1,40}|model:[a-z0-9:_-]{1,40}:[^\x00-\x1f\x7f]{1,200})$/;

export const customUsageLimitInputSchema = z.object({
  targetKey: z.string().trim().regex(limitKeyRegex, "รหัสเป้าหมายโควต้าไม่ถูกต้อง"),
  dailyRequests: z.number().int().min(1).max(1_000_000).nullable().optional(),
  monthlyUsd: z.number().finite().min(0.01).max(1_000_000).nullable().optional(),
  note: z.string().trim().max(200).optional(),
}).strict();

const customUsageLimitRecordSchema = z.object({
  version: z.literal(1),
  limits: z.record(z.string(), z.object({
    targetKey: z.string(),
    dailyRequests: z.number().int().positive().nullable().optional(),
    monthlyUsd: z.number().positive().nullable().optional(),
    note: z.string().optional(),
    updatedAt: z.string().optional(),
  })),
});

function limitsFilePath(): string {
  return path.join(DATA, "usage-limits.json");
}

export function readUsageLimits(): Record<string, CustomUsageLimit> {
  const file = limitsFilePath();
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = customUsageLimitRecordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    return parsed.limits;
  } catch {
    return {};
  }
}

export function saveUsageLimit(input: unknown): Record<string, CustomUsageLimit> {
  const parsed = customUsageLimitInputSchema.parse(input);
  const current = readUsageLimits();
  const daily = parsed.dailyRequests ?? null;
  const monthly = parsed.monthlyUsd ?? null;
  if (daily === null && monthly === null) {
    delete current[parsed.targetKey];
  } else {
    current[parsed.targetKey] = {
      targetKey: parsed.targetKey,
      dailyRequests: daily,
      monthlyUsd: monthly,
      ...(parsed.note ? { note: parsed.note } : {}),
      updatedAt: new Date().toISOString(),
    };
  }
  atomicJSON(limitsFilePath(), { version: 1, limits: current });
  return current;
}

export function bangkokDayStartSec(nowMs = Date.now()): number {
  const bangkokIsoDate = new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 10);
  return Math.floor(Date.parse(`${bangkokIsoDate}T00:00:00+07:00`) / 1000);
}

export function bangkokMonthStartSec(nowMs = Date.now()): number {
  const bangkokYearMonth = new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 7);
  return Math.floor(Date.parse(`${bangkokYearMonth}-01T00:00:00+07:00`) / 1000);
}

function rangeStartSec(range: UsageRange, nowMs: number): number {
  if (range === "today") return bangkokDayStartSec(nowMs);
  if (range === "7d") return Math.floor(nowMs / 1000) - 7 * 86400;
  if (range === "30d") return Math.floor(nowMs / 1000) - 30 * 86400;
  return 0;
}

type RawUsageRow = {
  agent: AgentId;
  sessionId: string;
  model: string;
  provider: AIProviderId;
  billingMode: string;
  apiCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
  lastSeen: number;
};

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function readHermesUsageRows(dataDir = DATA, agentFilter: UsageAgentFilter = "all"): RawUsageRow[] {
  const targetAgents: AgentId[] = agentFilter === "all" ? ["hermes", "secretary", "developer"] : [agentFilter];
  const rows: RawUsageRow[] = [];

  for (const agent of targetAgents) {
    const dbPath = path.join(dataDir, "hermes", agent, "state.db");
    if (!fs.existsSync(dbPath)) continue;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
      const hasTable = db.prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='session_model_usage' LIMIT 1",
      ).get();
      if (!hasTable) continue;
      const fetched = db.prepare(`
        SELECT
          session_id,
          COALESCE(NULLIF(model, ''), 'unknown') AS model,
          COALESCE(billing_provider, '') AS billing_provider,
          COALESCE(billing_base_url, '') AS billing_base_url,
          COALESCE(billing_mode, '') AS billing_mode,
          COALESCE(api_call_count, 0) AS api_call_count,
          COALESCE(input_tokens, 0) AS input_tokens,
          COALESCE(output_tokens, 0) AS output_tokens,
          COALESCE(cache_read_tokens, 0) AS cache_read_tokens,
          COALESCE(cache_write_tokens, 0) AS cache_write_tokens,
          COALESCE(reasoning_tokens, 0) AS reasoning_tokens,
          COALESCE(estimated_cost_usd, 0) AS estimated_cost_usd,
          COALESCE(actual_cost_usd, 0) AS actual_cost_usd,
          COALESCE(last_seen, first_seen, 0) AS last_seen
        FROM session_model_usage
      `).all();

      for (const r of fetched) {
        const model = String(r.model || "unknown").trim();
        if (!model || model === "unknown") continue;
        const provider = resolveUsageProvider(
          String(r.billing_provider || ""),
          String(r.billing_base_url || ""),
          model,
        );
        const actual = toNum(r.actual_cost_usd);
        const estimated = toNum(r.estimated_cost_usd);
        rows.push({
          agent,
          sessionId: String(r.session_id || ""),
          model,
          provider,
          billingMode: String(r.billing_mode || ""),
          apiCalls: toNum(r.api_call_count),
          inputTokens: toNum(r.input_tokens),
          outputTokens: toNum(r.output_tokens),
          cacheReadTokens: toNum(r.cache_read_tokens),
          cacheWriteTokens: toNum(r.cache_write_tokens),
          reasoningTokens: toNum(r.reasoning_tokens),
          costUsd: actual > 0 ? actual : estimated,
          lastSeen: toNum(r.last_seen),
        });
      }
    } catch {
      // Fail open if a profile's SQLite DB is temporarily locked or being initialized.
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return rows;
}

type ProbeResult = {
  quotaStatus: "live" | "unsupported" | "error" | "unconfigured";
  quotaNote: string;
  plan?: string | null;
  windows: UsageQuotaWindow[];
  details: string[];
};

const probeCache = new Map<string, { expires: number; result: ProbeResult }>();
const catalogCache = new Map<string, { expires: number; result: { models: ModelOption[]; errors: { provider: string; message: string }[] } }>();

export function clearUsageProbeCache() {
  probeCache.clear();
  catalogCache.clear();
}

async function cachedUsageCatalog(agent: AgentId, refresh: boolean, nowMs: number) {
  const cached = catalogCache.get(agent);
  if (!refresh && cached && cached.expires > nowMs) return cached.result;
  const result = await allAIModels(agent).catch(() => ({ models: [] as ModelOption[], errors: [] as { provider: string; message: string }[] }));
  catalogCache.set(agent, { expires: nowMs + 60_000, result });
  return result;
}

function codexWindowLabel(seconds: unknown, fallback: string): string {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return fallback;
  if (s <= 21_600) return `รอบ ${Math.round(s / 3600)} ชม.`;
  if (s <= 90_000) return "รอบรายวัน";
  if (s <= 620_000) return "รอบ 7 วัน";
  if (s <= 2_700_000) return "รอบ 30 วัน";
  return fallback;
}

function parseIsoOrEpoch(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

function readCodexOAuthCandidates(dataDir: string, nowMs: number): Array<{ agent: AgentId; token: string; account: string }> {
  const seenAccounts = new Set<string>();
  const out: Array<{ agent: AgentId; token: string; account: string }> = [];
  for (const agent of ["hermes", "secretary", "developer"] as const) {
    const file = path.join(dataDir, "hermes", agent, "auth.json");
    if (!fs.existsSync(file)) continue;
    try {
      const auth = JSON.parse(fs.readFileSync(file, "utf8"));
      const pool = auth?.credential_pool?.["openai-codex"];
      const entries = Array.isArray(pool) ? pool : [];
      for (const entry of entries) {
        if (!entry || entry.auth_type !== "oauth") continue;
        const token = entry.access_token;
        if (typeof token !== "string" || token.split(".").length !== 3 || /[\r\n]/.test(token)) continue;
        const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
        const account = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
        if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs + 30_000) continue;
        if (typeof account !== "string" || !account || /[\r\n]/.test(account)) continue;
        if (seenAccounts.has(account)) continue;
        seenAccounts.add(account);
        out.push({ agent, token, account });
      }
    } catch {}
  }
  return out;
}

function readAnthropicOAuthToken(dataDir: string): string | null {
  for (const agent of ["hermes", "secretary", "developer"] as const) {
    const file = path.join(dataDir, "hermes", agent, "auth.json");
    if (!fs.existsSync(file)) continue;
    try {
      const auth = JSON.parse(fs.readFileSync(file, "utf8"));
      const pool = auth?.credential_pool?.anthropic;
      const entries = Array.isArray(pool) ? pool : [];
      for (const entry of entries) {
        const token = String(entry?.access_token || entry?.api_key || "").trim();
        if (token && !/[\r\n]/.test(token) && (entry.auth_type === "oauth" || token.startsWith("sk-ant-oat"))) {
          return token;
        }
      }
      const direct = String(auth?.providers?.anthropic?.access_token || "").trim();
      if (direct && !/[\r\n]/.test(direct) && direct.startsWith("sk-ant-oat")) return direct;
    } catch {}
  }
  return null;
}

function titlePlan(value: unknown): string | null {
  const s = String(value || "").trim();
  if (!s) return null;
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

export async function probeCodexQuota(
  dataDir: string,
  request: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<ProbeResult> {
  const creds = readCodexOAuthCandidates(dataDir, nowMs);
  if (!creds.length) {
    return {
      quotaStatus: "error",
      quotaNote: "โทเคน ChatGPT / Codex หมดอายุหรือยังไม่ได้ล็อกอิน ลองเชื่อมบัญชีผ่าน axercise login",
      windows: [],
      details: [],
    };
  }

  const windows: UsageQuotaWindow[] = [];
  const details: string[] = [];
  let plan: string | null = null;
  let anySuccess = false;

  for (let i = 0; i < creds.length; i++) {
    const cred = creds[i];
    const prefix = creds.length > 1 ? `บัญชี #${i + 1} · ` : "";
    try {
      const res = await request("https://chatgpt.com/backend-api/wham/usage", {
        headers: {
          Authorization: `Bearer ${cred.token}`,
          "ChatGPT-Account-Id": cred.account,
          Accept: "application/json",
          "User-Agent": "codex-cli",
          "Accept-Encoding": "identity",
        },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
        cache: "no-store",
      });
      if (!res.ok) continue;
      const payload = (await res.json()) as Record<string, any>;
      anySuccess = true;
      plan ||= titlePlan(payload.plan_type);

      const rl = payload.rate_limit || {};
      const addWindow = (raw: any, id: string, fallbackLabel: string) => {
        if (!raw || typeof raw !== "object" || typeof raw.used_percent !== "number") return;
        const used = Math.max(0, Math.min(100, Math.round(raw.used_percent * 10) / 10));
        const rem = Math.max(0, Math.round((100 - used) * 10) / 10);
        const label = `${prefix}${codexWindowLabel(raw.limit_window_seconds, fallbackLabel)}`;
        windows.push({
          id: `${id}-${i}`,
          label,
          usedPercent: used,
          remainingPercent: rem,
          remainingText: `เหลือ ${rem}%`,
          usedText: `ใช้ไป ${used}%`,
          resetAt: parseIsoOrEpoch(raw.reset_at),
          resetAfterSeconds: typeof raw.reset_after_seconds === "number" ? raw.reset_after_seconds : null,
          source: "live_api",
          scope: "account",
        });
      };

      addWindow(rl.primary_window, "codex-primary", "รอบปัจจุบัน");
      addWindow(rl.secondary_window, "codex-secondary", "รอบรายสัปดาห์");
      if (payload.code_review_rate_limit?.primary_window) {
        addWindow(payload.code_review_rate_limit.primary_window, "codex-review", "Code Review");
      }

      const resetCredits = payload.rate_limit_reset_credits;
      if (resetCredits && typeof resetCredits.available_count === "number" && resetCredits.available_count > 0) {
        details.push(`${prefix}สิทธิ์รีเซ็ตโควต้าสะสม: ${resetCredits.available_count} ครั้ง`);
      }
      const credits = payload.credits;
      if (credits?.has_credits) {
        if (typeof credits.balance === "number") details.push(`${prefix}เครดิตเสริม: ${formatUsd(credits.balance)}`);
        else if (credits.unlimited) details.push(`${prefix}เครดิตเสริม: ไม่จำกัด`);
      }
      if (rl.limit_reached) {
        details.push(`${prefix}ถึงขีดจำกัดรอบปัจจุบันแล้ว รอเวลารีเซ็ต`);
      }
    } catch {}
  }

  if (!anySuccess) {
    return {
      quotaStatus: "error",
      quotaNote: "ดึงโควต้าสดจาก ChatGPT / Codex ไม่สำเร็จในตอนนี้ ลองกดรีเฟรชอีกครั้ง",
      windows: [],
      details: [],
    };
  }

  return {
    quotaStatus: "live",
    quotaNote: "ดึงโควต้าคงเหลือสดจากบัญชี ChatGPT / Codex",
    plan,
    windows,
    details,
  };
}

export async function probeOpenRouterQuota(
  cfg: Config,
  request: typeof fetch = fetch,
): Promise<ProbeResult> {
  const key = providerKey(cfg, "openrouter");
  const baseUrl = providerBaseUrl(cfg, "openrouter").replace(/\/+$/, "");
  if (!key) {
    return { quotaStatus: "unconfigured", quotaNote: "ยังไม่ได้เชื่อม OpenRouter API Key", windows: [], details: [] };
  }

  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
  const [creditsRes, keyRes] = await Promise.allSettled([
    request(`${baseUrl}/credits`, { headers, signal: AbortSignal.timeout(8000), redirect: "error", cache: "no-store" }),
    request(`${baseUrl}/key`, { headers, signal: AbortSignal.timeout(8000), redirect: "error", cache: "no-store" }),
  ]);

  let creditsData: Record<string, any> | null = null;
  let keyData: Record<string, any> | null = null;
  if (creditsRes.status === "fulfilled" && creditsRes.value.ok) {
    try { creditsData = ((await creditsRes.value.json()) as any)?.data || null; } catch {}
  }
  if (keyRes.status === "fulfilled" && keyRes.value.ok) {
    try { keyData = ((await keyRes.value.json()) as any)?.data || null; } catch {}
  }

  if (!creditsData && !keyData) {
    return {
      quotaStatus: "error",
      quotaNote: "ดึงเครดิตคงเหลือจาก OpenRouter ไม่สำเร็จ ตรวจ API Key หรือการเชื่อมต่ออีกครั้ง",
      windows: [],
      details: [],
    };
  }

  const windows: UsageQuotaWindow[] = [];
  const details: string[] = [];

  if (creditsData && typeof creditsData.total_credits === "number") {
    const total = Math.max(0, creditsData.total_credits);
    const used = Math.max(0, Number(creditsData.total_usage || 0));
    const remaining = Math.max(0, total - used);
    const remPct = computeRemainingPercent(used, total);
    windows.push({
      id: "openrouter-credits",
      label: "เครดิตบัญชีคงเหลือ",
      remainingPercent: remPct,
      usedPercent: remPct !== null ? Math.round((100 - remPct) * 10) / 10 : null,
      remainingText: `เหลือ ${formatUsd(remaining)}`,
      usedText: `ใช้ไป ${formatUsd(used)}`,
      limitText: `จาก ${formatUsd(total)}`,
      source: "live_api",
      scope: "account",
    });
  }

  if (keyData && typeof keyData.limit === "number" && keyData.limit > 0 && typeof keyData.limit_remaining === "number") {
    const limit = keyData.limit;
    const rem = Math.max(0, keyData.limit_remaining);
    const used = Math.max(0, limit - rem);
    const remPct = computeRemainingPercent(used, limit);
    const resetText = typeof keyData.limit_reset === "string" && keyData.limit_reset ? `รีเซ็ต ${keyData.limit_reset}` : undefined;
    windows.push({
      id: "openrouter-key-limit",
      label: "วงเงินของ API Key",
      remainingPercent: remPct,
      usedPercent: remPct !== null ? Math.round((100 - remPct) * 10) / 10 : null,
      remainingText: `เหลือ ${formatUsd(rem)}`,
      limitText: `วงเงิน ${formatUsd(limit)}`,
      detail: resetText,
      source: "live_api",
      scope: "key",
    });
  }

  const freeDaily = keyData?.free_model_daily_requests;
  if (freeDaily && typeof freeDaily.limit === "number" && freeDaily.limit > 0) {
    const used = Math.max(0, Number(freeDaily.used || 0));
    const rem = typeof freeDaily.remaining === "number" ? Math.max(0, freeDaily.remaining) : Math.max(0, freeDaily.limit - used);
    const remPct = computeRemainingPercent(used, freeDaily.limit);
    windows.push({
      id: "openrouter-free-daily",
      label: "โควต้าโมเดล :free รายวัน",
      remainingPercent: remPct,
      usedPercent: remPct !== null ? Math.round((100 - remPct) * 10) / 10 : null,
      remainingText: `เหลือ ${rem.toLocaleString("th-TH")} / ${freeDaily.limit.toLocaleString("th-TH")} ครั้ง`,
      usedText: `ใช้ไปวันนี้ ${used.toLocaleString("th-TH")} ครั้ง`,
      source: "live_api",
      scope: "free_daily",
    });
  }

  if (keyData) {
    const daily = Number(keyData.usage_daily || 0);
    const weekly = Number(keyData.usage_weekly || 0);
    const monthly = Number(keyData.usage_monthly || 0);
    details.push(`ยอดใช้จ่าย API Key: วันนี้ ${formatUsd(daily)} · สัปดาห์นี้ ${formatUsd(weekly)} · เดือนนี้ ${formatUsd(monthly)}`);
  }

  return {
    quotaStatus: "live",
    quotaNote: "ดึงยอดเครดิตและโควต้าโมเดล :free สดจาก OpenRouter",
    plan: keyData?.is_free_tier ? "Free Tier" : "Paid Credits",
    windows,
    details,
  };
}

export async function probeAnthropicQuota(
  dataDir: string,
  hasApiKey: boolean,
  request: typeof fetch = fetch,
): Promise<ProbeResult> {
  const oauthToken = readAnthropicOAuthToken(dataDir);
  if (!oauthToken) {
    if (!hasApiKey) {
      return { quotaStatus: "unconfigured", quotaNote: "ยังไม่ได้เชื่อม Anthropic / Claude", windows: [], details: [] };
    }
    return {
      quotaStatus: "unsupported",
      quotaNote: "Anthropic API Key ไม่เปิด API ดูยอดเครดิตคงเหลือ — แสดงยอดใช้งานที่บันทึกไว้และดูบิลได้ใน Console",
      windows: [],
      details: [],
    };
  }

  try {
    const res = await request("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${oauthToken}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.0",
      },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        quotaStatus: "error",
        quotaNote: `ดึงโควต้าบัญชี Claude ไม่สำเร็จ (HTTP ${res.status})`,
        windows: [],
        details: [],
      };
    }
    const payload = (await res.json()) as Record<string, any>;
    const windows: UsageQuotaWindow[] = [];
    const mapping: Array<[string, string]> = [
      ["five_hour", "รอบ 5 ชม."],
      ["seven_day", "รอบรายสัปดาห์"],
      ["seven_day_opus", "Opus รายสัปดาห์"],
      ["seven_day_sonnet", "Sonnet รายสัปดาห์"],
    ];
    for (const [key, label] of mapping) {
      const win = payload[key];
      if (!win || typeof win.utilization !== "number") continue;
      const usedRaw = win.utilization <= 1 ? win.utilization * 100 : win.utilization;
      const used = Math.max(0, Math.min(100, Math.round(usedRaw * 10) / 10));
      const rem = Math.max(0, Math.round((100 - used) * 10) / 10);
      windows.push({
        id: `anthropic-${key}`,
        label,
        usedPercent: used,
        remainingPercent: rem,
        remainingText: `เหลือ ${rem}%`,
        usedText: `ใช้ไป ${used}%`,
        resetAt: parseIsoOrEpoch(win.resets_at),
        source: "live_api",
        scope: "account",
      });
    }
    const details: string[] = [];
    const extra = payload.extra_usage;
    if (extra?.is_enabled && typeof extra.used_credits === "number" && typeof extra.monthly_limit === "number") {
      details.push(`Extra usage: ${extra.used_credits.toFixed(2)} / ${extra.monthly_limit.toFixed(2)} ${extra.currency || "USD"}`);
    }
    return {
      quotaStatus: "live",
      quotaNote: "ดึงโควต้าคงเหลือสดจากบัญชี Claude OAuth",
      plan: "Claude Account",
      windows,
      details,
    };
  } catch {
    return {
      quotaStatus: "error",
      quotaNote: "ติดต่อ API โควต้าบัญชี Claude ไม่สำเร็จ ลองกดรีเฟรชอีกครั้ง",
      windows: [],
      details: [],
    };
  }
}

export async function probeDeepSeekQuota(
  cfg: Config,
  request: typeof fetch = fetch,
): Promise<ProbeResult> {
  const key = providerKey(cfg, "deepseek");
  if (!key) {
    return { quotaStatus: "unconfigured", quotaNote: "ยังไม่ได้เชื่อม DeepSeek API Key", windows: [], details: [] };
  }
  const baseUrl = providerBaseUrl(cfg, "deepseek").replace(/\/v1\/?$/, "").replace(/\/+$/, "");
  try {
    const res = await request(`${baseUrl}/user/balance`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        quotaStatus: "error",
        quotaNote: `ดึงยอดคงเหลือ DeepSeek ไม่สำเร็จ (HTTP ${res.status})`,
        windows: [],
        details: [],
      };
    }
    const payload = (await res.json()) as Record<string, any>;
    const infos = Array.isArray(payload.balance_infos) ? payload.balance_infos : [];
    const windows: UsageQuotaWindow[] = [];
    const details: string[] = [];
    for (let i = 0; i < infos.length; i++) {
      const info = infos[i];
      const currency = String(info.currency || "USD");
      const total = Number(info.total_balance || 0);
      const granted = Number(info.granted_balance || 0);
      const topped = Number(info.topped_up_balance || 0);
      windows.push({
        id: `deepseek-balance-${i}`,
        label: `ยอดคงเหลือ (${currency})`,
        remainingPercent: payload.is_available === false ? 0 : null,
        usedPercent: null,
        remainingText: `${total.toFixed(2)} ${currency}`,
        detail: `เติมเงิน ${topped.toFixed(2)} · โบนัส ${granted.toFixed(2)} ${currency}`,
        source: "live_api",
        scope: "account",
      });
    }
    if (payload.is_available === false) details.push("ยอดเงินหมดหรือบัญชีถูกระงับชั่วคราว");
    return {
      quotaStatus: "live",
      quotaNote: "ดึงยอดคงเหลือสดจาก DeepSeek API",
      windows,
      details,
    };
  } catch {
    return {
      quotaStatus: "error",
      quotaNote: "ติดต่อ DeepSeek Balance API ไม่สำเร็จ ลองกดรีเฟรชอีกครั้ง",
      windows: [],
      details: [],
    };
  }
}

async function probeProviderLive(
  id: AIProviderId,
  configured: boolean,
  keyConfigured: boolean,
  cfg: Config,
  dataDir: string,
  refresh: boolean,
  request: typeof fetch,
  nowMs: number,
): Promise<ProbeResult> {
  if (!configured) {
    return {
      quotaStatus: "unconfigured",
      quotaNote: "ยังไม่ได้เชื่อมต่อผู้ให้บริการนี้ — ตั้งค่าได้ที่ ตั้งค่า > AI",
      windows: [],
      details: [],
    };
  }

  const cacheKey = `${dataDir}:${id}`;
  const cached = probeCache.get(cacheKey);
  if (!refresh && cached && cached.expires > nowMs) {
    return cached.result;
  }

  let result: ProbeResult;
  if (id === "openai-codex") {
    result = await probeCodexQuota(dataDir, request, nowMs);
  } else if (id === "openrouter") {
    result = await probeOpenRouterQuota(cfg, request);
  } else if (id === "anthropic") {
    result = await probeAnthropicQuota(dataDir, keyConfigured, request);
  } else if (id === "deepseek") {
    result = await probeDeepSeekQuota(cfg, request);
  } else if (id === "gemini") {
    result = {
      quotaStatus: "unsupported",
      quotaNote: "Google AI Studio ไม่เปิด API แจ้งโควต้าคงเหลือ — แสดงจำนวนครั้งและ Token จริงที่เรียกใช้ (ตั้งโควต้าติดตามเองได้)",
      windows: [],
      details: [],
    };
  } else if (id === "openai-api") {
    result = {
      quotaStatus: "unsupported",
      quotaNote: "OpenAI API Key ปกติไม่เปิด API ดูยอดเครดิตคงเหลือ — ดูยอดจริงที่บันทึกไว้หรือเปิด OpenAI Usage",
      windows: [],
      details: [],
    };
  } else if (id === "xai" || id === "xai-oauth") {
    result = {
      quotaStatus: "unsupported",
      quotaNote: "xAI / Grok ไม่เปิด API ดูโควต้าคงเหลือ — ดูยอดจริงที่บันทึกไว้หรือเปิด xAI Console",
      windows: [],
      details: [],
    };
  } else if (id === "alibaba") {
    result = {
      quotaStatus: "unsupported",
      quotaNote: "Alibaba Cloud DashScope ไม่เปิด API ดูเครดิตคงเหลือ — ดูยอดจริงที่บันทึกไว้หรือเปิด Model Studio",
      windows: [],
      details: [],
    };
  } else {
    result = {
      quotaStatus: "unsupported",
      quotaNote: "Custom endpoint ไม่มีมาตรฐาน API ดูโควต้าคงเหลือ — แสดงยอดใช้งานจริงที่บันทึกไว้",
      windows: [],
      details: [],
    };
  }

  probeCache.set(cacheKey, { expires: nowMs + 30_000, result });
  return result;
}

function buildCustomWindows(limit: CustomUsageLimit | null | undefined, stats: UsageStats, idPrefix: string): UsageQuotaWindow[] {
  if (!limit) return [];
  const out: UsageQuotaWindow[] = [];
  if (typeof limit.dailyRequests === "number" && limit.dailyRequests > 0) {
    const used = stats.apiCallsToday;
    const rem = Math.max(0, limit.dailyRequests - used);
    const remPct = computeRemainingPercent(used, limit.dailyRequests);
    out.push({
      id: `${idPrefix}-custom-daily`,
      label: "โควต้าที่ตั้งเอง (รายวัน)",
      remainingPercent: remPct,
      usedPercent: remPct !== null ? Math.round((100 - remPct) * 10) / 10 : null,
      remainingText: `เหลือ ${rem.toLocaleString("th-TH")} / ${limit.dailyRequests.toLocaleString("th-TH")} ครั้งวันนี้`,
      usedText: `เรียกวันนี้ ${used.toLocaleString("th-TH")} ครั้ง`,
      detail: limit.note,
      source: "custom_limit",
      scope: "model",
    });
  }
  if (typeof limit.monthlyUsd === "number" && limit.monthlyUsd > 0) {
    const used = stats.costMonthUsd;
    const rem = Math.max(0, limit.monthlyUsd - used);
    const remPct = computeRemainingPercent(used, limit.monthlyUsd);
    out.push({
      id: `${idPrefix}-custom-monthly`,
      label: "งบที่ตั้งเอง (รายเดือน)",
      remainingPercent: remPct,
      usedPercent: remPct !== null ? Math.round((100 - remPct) * 10) / 10 : null,
      remainingText: `เหลือ ${formatUsd(rem)} / ${formatUsd(limit.monthlyUsd)}`,
      usedText: `ใช้เดือนนี้ ${formatUsd(used)}`,
      detail: limit.note,
      source: "custom_limit",
      scope: "model",
    });
  }
  return out;
}

function addStats(target: UsageStats, row: RawUsageRow, inRange: boolean, isToday: boolean, isThisMonth: boolean) {
  if (isToday) target.apiCallsToday += row.apiCalls;
  if (isThisMonth) target.costMonthUsd += row.costUsd;
  if (inRange) {
    target.apiCalls += row.apiCalls;
    target.inputTokens += row.inputTokens;
    target.outputTokens += row.outputTokens;
    target.cacheReadTokens += row.cacheReadTokens;
    target.cacheWriteTokens += row.cacheWriteTokens;
    target.reasoningTokens += row.reasoningTokens;
    target.totalTokens += row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    target.costUsd += row.costUsd;
    if (row.lastSeen > 0) {
      const iso = new Date(row.lastSeen * 1000).toISOString();
      if (!target.lastUsedAt || iso > target.lastUsedAt) target.lastUsedAt = iso;
    }
  }
}

export async function buildUsageReport(options: {
  range?: UsageRange;
  agent?: UsageAgentFilter;
  refresh?: boolean;
  includeCatalog?: boolean;
  fetchFn?: typeof fetch;
  nowMs?: number;
  dataDir?: string;
} = {}): Promise<UsageReport> {
  const range = usageRangeSchema.parse(options.range || "7d");
  const agentFilter = usageAgentSchema.parse(options.agent || "all");
  const refresh = !!options.refresh;
  const includeCatalog = options.includeCatalog ?? true;
  const request = options.fetchFn || fetch;
  const nowMs = options.nowMs ?? Date.now();
  const dataDir = options.dataDir || DATA;

  const cfg = config();
  const connections = publicProviderConnections(cfg, dataDir);
  const limits = readUsageLimits();
  const cutoffSec = rangeStartSec(range, nowMs);
  const todaySec = bangkokDayStartSec(nowMs);
  const monthSec = bangkokMonthStartSec(nowMs);

  // 1. Read local recorded usage across agents from SQLite
  const allRows = readHermesUsageRows(dataDir, agentFilter);

  // 2. Run live quota probes for all providers in parallel + optional model catalog
  const [probeEntries, catalogResult] = await Promise.all([
    Promise.all(
      AI_PROVIDERS.map(async def => {
        const conn = connections.find(c => c.id === def.id);
        const probed = await probeProviderLive(
          def.id as AIProviderId,
          !!conn?.configured,
          !!conn?.keyConfigured,
          cfg,
          dataDir,
          refresh,
          request,
          nowMs,
        );
        return [def.id as AIProviderId, probed] as const;
      }),
    ),
    includeCatalog
      ? cachedUsageCatalog(agentFilter === "all" ? "hermes" : agentFilter, refresh, nowMs)
      : Promise.resolve({ models: [] as ModelOption[], errors: [] }),
  ]);

  const probeMap = new Map<AIProviderId, ProbeResult>(probeEntries);

  // 3. Aggregate stats per provider, per model, per agent, and globally
  const totalStats = emptyUsageStats();
  const totalSessions = new Set<string>();

  const providerStats = new Map<AIProviderId, { stats: UsageStats; sessions: Set<string>; usedModels: Set<string> }>();
  for (const def of AI_PROVIDERS) {
    providerStats.set(def.id as AIProviderId, { stats: emptyUsageStats(), sessions: new Set(), usedModels: new Set() });
  }

  const agentStats = new Map<AgentId, { stats: UsageStats; sessions: Set<string>; models: Set<string> }>();
  for (const a of AGENTS) {
    agentStats.set(a.id, { stats: emptyUsageStats(), sessions: new Set(), models: new Set() });
  }

  const modelMap = new Map<string, {
    provider: AIProviderId;
    model: string;
    label: string;
    inCatalog: boolean;
    hasUsage: boolean;
    isFree: boolean;
    vision?: boolean;
    billingMode: string;
    stats: UsageStats;
    sessions: Set<string>;
    agents: Set<AgentId>;
  }>();

  // Seed with catalog models first so every available model across every connected provider is inspectable
  const catalogCountByProvider = new Map<AIProviderId, number>();
  for (const item of catalogResult.models) {
    const provider = item.provider as AIProviderId;
    if (!providerStats.has(provider)) continue;
    catalogCountByProvider.set(provider, (catalogCountByProvider.get(provider) || 0) + 1);
    const key = `${provider}:${item.id}`;
    if (!modelMap.has(key)) {
      modelMap.set(key, {
        provider,
        model: item.id,
        label: item.label || item.id,
        inCatalog: true,
        hasUsage: false,
        isFree: !!item.free || (provider === "openrouter" && isOpenRouterFreeModel(item.id)),
        vision: item.vision,
        billingMode: provider === "openai-codex" ? "subscription_included" : "",
        stats: emptyUsageStats(),
        sessions: new Set(),
        agents: new Set(),
      });
    }
  }

  for (const row of allRows) {
    const inRange = row.lastSeen === 0 ? range === "all" : row.lastSeen >= cutoffSec;
    const isToday = row.lastSeen >= todaySec;
    const isThisMonth = row.lastSeen >= monthSec;

    addStats(totalStats, row, inRange, isToday, isThisMonth);
    if (inRange && row.sessionId) totalSessions.add(`${row.agent}:${row.sessionId}`);

    const pEntry = providerStats.get(row.provider);
    if (pEntry) {
      addStats(pEntry.stats, row, inRange, isToday, isThisMonth);
      if (inRange) {
        if (row.sessionId) pEntry.sessions.add(`${row.agent}:${row.sessionId}`);
        pEntry.usedModels.add(row.model);
      }
    }

    const aEntry = agentStats.get(row.agent);
    if (aEntry) {
      addStats(aEntry.stats, row, inRange, isToday, isThisMonth);
      if (inRange) {
        if (row.sessionId) aEntry.sessions.add(row.sessionId);
        aEntry.models.add(`${row.provider}:${row.model}`);
      }
    }

    const mKey = `${row.provider}:${row.model}`;
    let mEntry = modelMap.get(mKey);
    if (!mEntry) {
      mEntry = {
        provider: row.provider,
        model: row.model,
        label: row.model,
        inCatalog: false,
        hasUsage: false,
        isFree: row.provider === "openrouter" && isOpenRouterFreeModel(row.model),
        billingMode: row.billingMode,
        stats: emptyUsageStats(),
        sessions: new Set(),
        agents: new Set(),
      };
      modelMap.set(mKey, mEntry);
    }
    if (row.billingMode && !mEntry.billingMode) mEntry.billingMode = row.billingMode;
    addStats(mEntry.stats, row, inRange, isToday, isThisMonth);
    if (inRange) {
      mEntry.hasUsage = true;
      if (row.sessionId) mEntry.sessions.add(`${row.agent}:${row.sessionId}`);
      mEntry.agents.add(row.agent);
    }
  }

  totalStats.sessions = totalSessions.size;

  // 4. Build provider cards (all 10 providers)
  const providers: ProviderUsageCard[] = AI_PROVIDERS.map(def => {
    const id = def.id as AIProviderId;
    const conn = connections.find(c => c.id === id);
    const probed = probeMap.get(id)!;
    const agg = providerStats.get(id)!;
    agg.stats.sessions = agg.sessions.size;
    const customLimit = limits[providerLimitKey(id)] || null;
    const customWindows = buildCustomWindows(customLimit, agg.stats, `provider-${id}`);

    return {
      id,
      label: def.label,
      kind: def.kind as ProviderUsageCard["kind"],
      configured: !!conn?.configured,
      keyConfigured: !!conn?.keyConfigured,
      accounts: (conn?.accounts || []) as { agent: AgentId; configured: boolean }[],
      dashboardUrl: PROVIDER_DASHBOARD_URLS[id],
      plan: probed.plan || null,
      quotaStatus: probed.quotaStatus,
      quotaNote: probed.quotaNote,
      windows: [...probed.windows, ...customWindows],
      details: probed.details,
      usage: agg.stats,
      usedModelsCount: agg.usedModels.size,
      catalogModelsCount: catalogCountByProvider.get(id) || 0,
      customLimit,
    };
  });

  // Sort providers: connected + live quota first, then connected, then with recorded usage, then alphabetical
  providers.sort((a, b) => {
    const score = (p: ProviderUsageCard) =>
      (p.configured ? 100 : 0) +
      (p.quotaStatus === "live" ? 40 : 0) +
      (p.usage.totalTokens > 0 || p.usage.apiCalls > 0 ? 20 : 0);
    return score(b) - score(a) || b.usage.totalTokens - a.usage.totalTokens || a.label.localeCompare(b.label);
  });

  const providerById = new Map(providers.map(p => [p.id, p]));

  // 5. Build model rows with inherited live provider quota + custom per-model caps
  const models: ModelUsageRow[] = Array.from(modelMap.values()).map(m => {
    m.stats.sessions = m.sessions.size;
    const pCard = providerById.get(m.provider);
    const customLimit = limits[modelLimitKey(m.provider, m.model)] || null;
    const customWindows = buildCustomWindows(customLimit, m.stats, `model-${m.provider}-${m.model}`);

    let inheritedQuota: UsageQuotaWindow | null = null;
    if (pCard && pCard.windows.length > 0) {
      if (m.provider === "openrouter") {
        if (m.isFree) {
          inheritedQuota = pCard.windows.find(w => w.scope === "free_daily") || pCard.windows[0] || null;
        } else {
          inheritedQuota = pCard.windows.find(w => w.scope === "key")
            || pCard.windows.find(w => w.scope === "account")
            || null;
        }
      } else if (m.provider === "anthropic") {
        const lower = m.model.toLowerCase();
        if (lower.includes("opus")) {
          inheritedQuota = pCard.windows.find(w => w.id.includes("opus")) || pCard.windows[0] || null;
        } else if (lower.includes("sonnet")) {
          inheritedQuota = pCard.windows.find(w => w.id.includes("sonnet")) || pCard.windows[0] || null;
        } else {
          inheritedQuota = pCard.windows[0] || null;
        }
      } else {
        inheritedQuota = pCard.windows[0] || null;
      }
    }

    return {
      key: `${m.provider}:${m.model}`,
      provider: m.provider,
      providerLabel: pCard?.label || m.provider,
      model: m.model,
      label: m.label,
      inCatalog: m.inCatalog,
      hasUsage: m.hasUsage,
      isFree: m.isFree,
      vision: m.vision,
      billingMode: m.billingMode,
      usage: m.stats,
      agents: Array.from(m.agents),
      inheritedQuota,
      customLimit,
      customWindows,
    };
  });

  models.sort((a, b) => {
    if (a.hasUsage !== b.hasUsage) return a.hasUsage ? -1 : 1;
    if (b.usage.totalTokens !== a.usage.totalTokens) return b.usage.totalTokens - a.usage.totalTokens;
    if (b.usage.apiCalls !== a.usage.apiCalls) return b.usage.apiCalls - a.usage.apiCalls;
    return a.model.localeCompare(b.model);
  });

  const agents: AgentUsageSummary[] = AGENTS.map(a => {
    const entry = agentStats.get(a.id)!;
    entry.stats.sessions = entry.sessions.size;
    return {
      agent: a.id,
      name: a.name,
      usage: entry.stats,
      modelsCount: entry.models.size,
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    range,
    agent: agentFilter,
    totals: {
      ...totalStats,
      connectedProviders: providers.filter(p => p.configured).length,
      totalProviders: providers.length,
      liveQuotaProviders: providers.filter(p => p.quotaStatus === "live").length,
      usedModels: models.filter(m => m.hasUsage).length,
      totalModels: models.length,
    },
    providers,
    models,
    agents,
    limits,
    catalogErrors: catalogResult.errors,
  };
}
