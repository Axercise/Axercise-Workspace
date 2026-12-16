import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { providerBaseUrl, providerDefinition, providerKey } from "../../bin/ai-providers.mjs";
import { isOpenRouterFreeModel, type AIProviderId } from "../lib/ai";
import type { AgentId, ModelOption } from "../lib/types";
import { atomicJSON, config, DATA, type Config } from "./store";

export type ModelVerifyStatus = "usable" | "unusable" | "busy";

export type ModelVerifyEntry = {
  status: ModelVerifyStatus;
  checkedAt: number;
  latencyMs?: number;
  code?: number;
  reason?: string;
};

type ProviderBucket = {
  credentialHash: string;
  updatedAt: number;
  models: Record<string, ModelVerifyEntry>;
};

type VerificationStore = {
  version: 1;
  buckets: Record<string, ProviderBucket>;
};

export const VERIFY_TTL_MS: Record<ModelVerifyStatus, number> = {
  usable: 6 * 3600_000,
  unusable: 12 * 3600_000,
  busy: 10 * 60_000,
};

const PROBE_TIMEOUT_MS = 9000;
const PROBE_CONCURRENCY = 4;
const PROBE_PACE_MS = 150;
const MAX_OPENROUTER_PAID_PROBES = 12;

const cacheFile = () => path.join(DATA, "model-verification.json");

function emptyStore(): VerificationStore {
  return { version: 1, buckets: {} };
}

export function readVerificationStore(): VerificationStore {
  const file = cacheFile();
  if (!fs.existsSync(file)) return emptyStore();
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<VerificationStore>;
    if (raw?.version !== 1 || !raw.buckets || typeof raw.buckets !== "object") return emptyStore();
    return { version: 1, buckets: raw.buckets };
  } catch {
    return emptyStore();
  }
}

function writeVerificationStore(store: VerificationStore) {
  try {
    atomicJSON(cacheFile(), store);
  } catch {
    // Verification cache is best-effort; never fail model listing on disk write issues.
  }
}

export function providerCredentialHash(c: Config, provider: string, agent: AgentId = "hermes"): string {
  const key = providerKey(c, provider);
  const baseUrl = providerBaseUrl(c, provider);
  let oauthMarker = "";
  const def = providerDefinition(provider);
  if (def?.kind === "oauth" || (def?.nativeAuth && !key)) {
    try {
      const stat = fs.statSync(path.join(DATA, "hermes", agent, "auth.json"));
      oauthMarker = `oauth:${agent}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      oauthMarker = `oauth:${agent}:none`;
    }
  }
  return createHash("sha256").update(JSON.stringify([provider, key, baseUrl, oauthMarker])).digest("hex").slice(0, 24);
}

export function isEntryFresh(entry: ModelVerifyEntry | undefined, now = Date.now()): boolean {
  if (!entry || !Number.isFinite(entry.checkedAt)) return false;
  const ttl = VERIFY_TTL_MS[entry.status] ?? VERIFY_TTL_MS.busy;
  return now - entry.checkedAt < ttl;
}

export function classifyProbeResponse(
  status: number,
  snippet: string,
): { status: ModelVerifyStatus; code: number; reason?: string } {
  if (status >= 200 && status < 300) {
    return { status: "usable", code: status };
  }
  if (status === 400) {
    if (/interactions\s+api/i.test(snippet)) {
      return { status: "unusable", code: 400, reason: "รองรับเฉพาะ Interactions API ไม่รองรับแชท" };
    }
    if (/requires\s+a\s+non-empty\s+'?tools'?\s+array|toolcall\s+model/i.test(snippet)) {
      return { status: "unusable", code: 400, reason: "โมเดลเฉพาะทาง ไม่รองรับแชททั่วไป" };
    }
    return { status: "unusable", code: 400, reason: "ไม่รองรับคำขอสนทนาแบบข้อความ" };
  }
  if (status === 401) {
    return { status: "unusable", code: 401, reason: "API Key ไม่ถูกต้องหรือหมดอายุ" };
  }
  if (status === 402) {
    return { status: "unusable", code: 402, reason: "ต้องมีเครดิตหรือเปิด Billing" };
  }
  if (status === 403) {
    return { status: "unusable", code: 403, reason: "บัญชีไม่มีสิทธิ์ใช้งานโมเดลนี้" };
  }
  if (status === 404) {
    return { status: "unusable", code: 404, reason: "โมเดลถูกปิดใช้งานหรือไม่มีอยู่แล้ว" };
  }
  if (status === 429) {
    if (/limit:\s*0|free[_\s-]?tier|check your plan and billing|exceeded your current quota/i.test(snippet)) {
      return { status: "unusable", code: 429, reason: "ไม่มีโควตาในแพ็กเกจปัจจุบัน (limit: 0)" };
    }
    return { status: "busy", code: 429, reason: "ติดจำกัดอัตราการเรียกชั่วคราว" };
  }
  if (status === 503 || status === 529 || status >= 500) {
    return { status: "busy", code: status, reason: `ผู้ให้บริการโหลดสูงชั่วคราว (HTTP ${status})` };
  }
  return { status: "unusable", code: status, reason: `ใช้งานไม่ได้ (HTTP ${status})` };
}

export function classifyErrorMessageForCache(message: string): ModelVerifyStatus | null {
  if (/limit:\s*0|free[_\s-]?tier|ไม่มีโควตา|404|402|403|Interactions API|ไม่พบโมเดล|ปิดการเข้าถึง|ปิดใช้งานแล้ว/i.test(message)) {
    return "unusable";
  }
  if (/\b503\b|\b529\b|โหลดสูงชั่วคราว|จำกัดอัตรา/i.test(message)) {
    return "busy";
  }
  return null;
}

export function recordModelVerification(
  provider: string,
  modelId: string,
  entry: Omit<ModelVerifyEntry, "checkedAt"> & { checkedAt?: number },
  agent: AgentId = "hermes",
) {
  const c = config();
  const credHash = providerCredentialHash(c, provider, agent);
  const store = readVerificationStore();
  const existing = store.buckets[provider];
  const bucket: ProviderBucket = existing && existing.credentialHash === credHash
    ? existing
    : { credentialHash: credHash, updatedAt: Date.now(), models: {} };
  const checkedAt = entry.checkedAt ?? Date.now();
  bucket.models[modelId] = { ...entry, checkedAt };
  bucket.updatedAt = checkedAt;
  store.buckets[provider] = bucket;
  writeVerificationStore(store);
}

export function clearProviderVerification(provider: string) {
  const store = readVerificationStore();
  if (store.buckets[provider]) {
    delete store.buckets[provider];
    writeVerificationStore(store);
  }
}

async function probeApiModel(provider: AIProviderId, modelId: string, c: Config): Promise<ModelVerifyEntry> {
  const def = providerDefinition(provider);
  if (!def) return { status: "unusable", checkedAt: Date.now(), reason: "ไม่รู้จักผู้ให้บริการ" };
  const key = providerKey(c, provider);
  const baseUrl = providerBaseUrl(c, provider);
  const started = Date.now();

  let url = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  };
  let payload: Record<string, unknown> = {
    model: modelId,
    max_tokens: 4,
    messages: [{ role: "user", content: "Reply OK" }],
  };

  if (def.style === "gemini") {
    const cleanId = modelId.replace(/^models\//, "");
    delete headers.Authorization;
    headers["x-goog-api-key"] = key;
    url = `${baseUrl}/models/${encodeURIComponent(cleanId)}:generateContent`;
    payload = {
      contents: [{ role: "user", parts: [{ text: "Reply OK" }] }],
      generationConfig: { maxOutputTokens: 2 },
    };
  } else if (def.style === "anthropic") {
    headers["anthropic-version"] = "2026-10-21";
    url = `${baseUrl}/messages`;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const raw = (await response.text().catch(() => "")).slice(0, 1024);
    const safe = key ? raw.split(key).join("[redacted]") : raw;
    const classified = classifyProbeResponse(response.status, safe);
    return {
      ...classified,
      checkedAt: Date.now(),
      ...(classified.status === "usable" ? { latencyMs: Date.now() - started } : {}),
    };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      status: "busy",
      checkedAt: Date.now(),
      reason: timedOut ? "โมเดลไม่ตอบกลับภายในเวลาที่กำหนด" : "เชื่อมต่อผู้ให้บริการไม่สำเร็จชั่วคราว",
    };
  }
}

async function openRouterAccountHasCredits(c: Config): Promise<boolean | null> {
  const key = providerKey(c, "openrouter");
  const baseUrl = providerBaseUrl(c, "openrouter");
  if (!key || !baseUrl) return null;
  try {
    const r = await fetch(`${baseUrl}/key`, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const data = (await r.json()) as { data?: { is_free_tier?: boolean; limit?: number | null; limit_remaining?: number | null } };
    const info = data?.data;
    if (!info) return null;
    if (info.is_free_tier === true && (info.limit_remaining === 0 || info.limit === 0)) return false;
    if (typeof info.limit_remaining === "number" && info.limit_remaining <= 0) return false;
    return info.is_free_tier === false || (typeof info.limit_remaining === "number" && info.limit_remaining > 0);
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<VerifyProviderOutput>>();

export type VerifyProviderOutput = {
  models: ModelOption[];
  excludedCount: number;
  verifiedAt: number;
};

export async function verifyProviderModels(
  provider: AIProviderId,
  discovered: ModelOption[],
  options: { agent?: AgentId; force?: boolean; freeOnly?: boolean } = {},
): Promise<VerifyProviderOutput> {
  const agent = options.agent ?? "hermes";
  const force = !!options.force;
  const c = config();
  const def = providerDefinition(provider);
  const credHash = providerCredentialHash(c, provider, agent);
  const flightKey = `${provider}:${credHash}:${force ? "force" : "cached"}:${options.freeOnly ? "free" : "all"}`;
  const running = inflight.get(flightKey);
  if (running) return running;

  const task = (async (): Promise<VerifyProviderOutput> => {
    const now = Date.now();
    const store = readVerificationStore();
    const existing = store.buckets[provider];
    const bucket: ProviderBucket = existing && existing.credentialHash === credHash
      ? existing
      : { credentialHash: credHash, updatedAt: now, models: {} };

    const key = providerKey(c, provider);
    const isNativeOAuth = !!def && (def.kind === "oauth" || (!!def.nativeAuth && !key));

    // Native OAuth providers (e.g. openai-codex) return their account-authorized catalog directly.
    // Still exclude any model that failed in real chat or manual test.
    if (isNativeOAuth) {
      const usable: ModelOption[] = [];
      let excludedCount = 0;
      for (const item of discovered) {
        const cached = bucket.models[item.id];
        if (cached && isEntryFresh(cached, now) && cached.status !== "usable") {
          excludedCount++;
          continue;
        }
        usable.push({
          ...item,
          verified: true,
          ...(cached?.latencyMs ? { latencyMs: cached.latencyMs } : {}),
        });
      }
      return { models: usable, excludedCount, verifiedAt: bucket.updatedAt || now };
    }

    const freeOnly = provider === "openrouter" ? (options.freeOnly ?? !!c.aiProviders?.openrouter?.freeOnly) : false;
    let hasCredits: boolean | null = null;
    if (provider === "openrouter" && !freeOnly) {
      hasCredits = await openRouterAccountHasCredits(c);
    }

    // Decide which models need live probing now.
    const toProbe: ModelOption[] = [];
    const deferredPaid: ModelOption[] = [];

    for (const item of discovered) {
      if (provider === "openrouter" && !freeOnly && !isOpenRouterFreeModel(item.id)) {
        if (hasCredits === false) {
          bucket.models[item.id] = { status: "unusable", checkedAt: now, code: 402, reason: "บัญชี OpenRouter ไม่มีเครดิตสำหรับโมเดลเสียเงิน" };
          continue;
        }
        const cached = bucket.models[item.id];
        if (!force && isEntryFresh(cached, now)) continue;
        // Avoid burning user credits probing hundreds of paid OpenRouter models automatically.
        const isSavedOrDefault = item.id === c.defaultModel || item.id === c.aiProviders?.openrouter?.model;
        if (isSavedOrDefault) toProbe.push(item);
        else deferredPaid.push(item);
        continue;
      }

      const cached = bucket.models[item.id];
      if (!force && isEntryFresh(cached, now)) continue;
      toProbe.push(item);
    }

    // If user explicitly turned off freeOnly AND has OpenRouter credits, probe only a small cap of top paid models if none verified yet.
    if (provider === "openrouter" && !freeOnly && hasCredits === true && deferredPaid.length > 0) {
      const alreadyUsablePaid = discovered.some(m => !isOpenRouterFreeModel(m.id) && bucket.models[m.id]?.status === "usable" && isEntryFresh(bucket.models[m.id], now));
      if (!alreadyUsablePaid || force) {
        toProbe.push(...deferredPaid.slice(0, MAX_OPENROUTER_PAID_PROBES));
      }
    }

    if (toProbe.length > 0) {
      for (let i = 0; i < toProbe.length; i += PROBE_CONCURRENCY) {
        const batch = toProbe.slice(i, i + PROBE_CONCURRENCY);
        const results = await Promise.all(batch.map(async item => ({ id: item.id, result: await probeApiModel(provider, item.id, c) })));
        for (const { id, result } of results) {
          bucket.models[id] = result;
        }
        if (i + PROBE_CONCURRENCY < toProbe.length) {
          await new Promise(resolve => setTimeout(resolve, PROBE_PACE_MS));
        }
      }
      bucket.updatedAt = Date.now();
      store.buckets[provider] = bucket;
      writeVerificationStore(store);
    }

    const finalNow = Date.now();
    const usable: ModelOption[] = [];
    let excludedCount = 0;

    for (const item of discovered) {
      const entry = bucket.models[item.id];
      if (entry?.status === "usable" && isEntryFresh(entry, finalNow)) {
        usable.push({
          ...item,
          verified: true,
          ...(entry.latencyMs ? { latencyMs: entry.latencyMs } : {}),
        });
      } else {
        excludedCount++;
      }
    }

    return {
      models: usable,
      excludedCount,
      verifiedAt: bucket.updatedAt || finalNow,
    };
  })();

  inflight.set(flightKey, task);
  try {
    return await task;
  } finally {
    inflight.delete(flightKey);
  }
}
