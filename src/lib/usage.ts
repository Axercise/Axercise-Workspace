import { AI_PROVIDERS, type AIProviderId, isOpenRouterFreeModel } from "./ai";
import type { AgentId } from "./types";

export type UsageRange = "today" | "7d" | "30d" | "all";
export type UsageAgentFilter = "all" | AgentId;

export type UsageQuotaWindow = {
  id: string;
  label: string;
  remainingPercent: number | null;
  usedPercent: number | null;
  remainingText: string;
  usedText?: string;
  limitText?: string;
  resetAt?: string | null;
  resetAfterSeconds?: number | null;
  detail?: string;
  source: "live_api" | "custom_limit";
  scope?: "account" | "free_daily" | "key" | "model";
};

export type CustomUsageLimit = {
  targetKey: string;
  dailyRequests?: number | null;
  monthlyUsd?: number | null;
  note?: string;
  updatedAt?: string;
};

export type UsageStats = {
  sessions: number;
  apiCalls: number;
  apiCallsToday: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number;
  costMonthUsd: number;
  lastUsedAt: string | null;
};

export type ProviderUsageCard = {
  id: AIProviderId;
  label: string;
  kind: "oauth" | "api-key" | "custom";
  configured: boolean;
  keyConfigured: boolean;
  accounts: { agent: AgentId; configured: boolean }[];
  dashboardUrl: string | null;
  plan?: string | null;
  quotaStatus: "live" | "unsupported" | "error" | "unconfigured";
  quotaNote: string;
  windows: UsageQuotaWindow[];
  details: string[];
  usage: UsageStats;
  usedModelsCount: number;
  catalogModelsCount: number;
  customLimit: CustomUsageLimit | null;
};

export type ModelUsageRow = {
  key: string;
  provider: AIProviderId;
  providerLabel: string;
  model: string;
  label: string;
  inCatalog: boolean;
  hasUsage: boolean;
  isFree: boolean;
  vision?: boolean;
  billingMode: string;
  usage: UsageStats;
  agents: AgentId[];
  inheritedQuota: UsageQuotaWindow | null;
  customLimit: CustomUsageLimit | null;
  customWindows: UsageQuotaWindow[];
};

export type AgentUsageSummary = {
  agent: AgentId;
  name: string;
  usage: UsageStats;
  modelsCount: number;
};

export type UsageReport = {
  generatedAt: string;
  range: UsageRange;
  agent: UsageAgentFilter;
  totals: UsageStats & {
    connectedProviders: number;
    totalProviders: number;
    liveQuotaProviders: number;
    usedModels: number;
    totalModels: number;
  };
  providers: ProviderUsageCard[];
  models: ModelUsageRow[];
  agents: AgentUsageSummary[];
  limits: Record<string, CustomUsageLimit>;
  catalogErrors: { provider: string; message: string }[];
};

export const PROVIDER_DASHBOARD_URLS: Record<AIProviderId, string | null> = {
  "openai-codex": "https://chatgpt.com/codex/settings/usage",
  openrouter: "https://openrouter.ai/settings/credits",
  gemini: "https://aistudio.google.com/usage",
  anthropic: "https://platform.claude.com/settings/billing",
  xai: "https://console.x.ai/",
  "xai-oauth": "https://console.x.ai/",
  alibaba: "https://modelstudio.console.alibabacloud.com/",
  "openai-api": "https://platform.openai.com/usage",
  deepseek: "https://platform.deepseek.com/usage",
  "custom:axercise": null,
};

export function emptyUsageStats(): UsageStats {
  return {
    sessions: 0,
    apiCalls: 0,
    apiCallsToday: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costMonthUsd: 0,
    lastUsedAt: null,
  };
}

export function resolveUsageProvider(
  billingProvider: string | null | undefined,
  billingBaseUrl: string | null | undefined,
  model: string | null | undefined,
): AIProviderId {
  const raw = String(billingProvider || "").trim().toLowerCase();
  if (AI_PROVIDERS.some(item => item.id === raw)) return raw as AIProviderId;

  const aliases: Record<string, AIProviderId> = {
    codex: "openai-codex",
    chatgpt: "openai-codex",
    google: "gemini",
    "google-ai-studio": "gemini",
    "google-gemini": "gemini",
    claude: "anthropic",
    openai: "openai-api",
    qwen: "alibaba",
    dashscope: "alibaba",
    grok: "xai",
    custom: "custom:axercise",
    axercise: "custom:axercise",
  };
  if (raw && aliases[raw]) return aliases[raw];

  const base = String(billingBaseUrl || "").trim().toLowerCase();
  if (base.includes("openrouter.ai")) return "openrouter";
  if (base.includes("generativelanguage.googleapis.com")) return "gemini";
  if (base.includes("chatgpt.com/backend-api") || base.includes("/codex")) return "openai-codex";
  if (base.includes("api.anthropic.com")) return "anthropic";
  if (base.includes("api.x.ai")) return "xai";
  if (base.includes("dashscope")) return "alibaba";
  if (base.includes("api.deepseek.com")) return "deepseek";
  if (base.includes("api.openai.com")) return "openai-api";

  const m = String(model || "").trim().toLowerCase();
  if (m.includes("/") || isOpenRouterFreeModel(m)) return "openrouter";
  if (/^gemini[-.]/.test(m)) return "gemini";
  if (/^claude[-.]/.test(m)) return "anthropic";
  if (/^grok[-.]/.test(m)) return "xai";
  if (/^deepseek[-.]/.test(m)) return "deepseek";
  if (/^qwen/.test(m)) return "alibaba";
  if (/^(gpt-|chatgpt-|o\d|codex)/.test(m)) return "openai-codex";

  return "custom:axercise";
}

export function computeRemainingPercent(used: number, limit: number): number | null {
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return null;
  const remaining = Math.max(0, limit - used);
  return Math.max(0, Math.min(100, Math.round((remaining / limit) * 1000) / 10));
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString("th-TH");
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function formatResetCountdown(resetAtIso: string | null | undefined, nowMs = Date.now()): string {
  if (!resetAtIso) return "";
  const target = Date.parse(resetAtIso);
  if (!Number.isFinite(target)) return "";
  const diffSeconds = Math.floor((target - nowMs) / 1000);
  if (diffSeconds <= 0) return "พร้อมรีเซ็ตแล้ว";
  const days = Math.floor(diffSeconds / 86400);
  const hours = Math.floor((diffSeconds % 86400) / 3600);
  const minutes = Math.floor((diffSeconds % 3600) / 60);
  if (days > 0) return `รีเซ็ตในอีก ${days} วัน ${hours} ชม.`;
  if (hours > 0) return `รีเซ็ตในอีก ${hours} ชม. ${minutes} นาที`;
  return `รีเซ็ตในอีก ${Math.max(1, minutes)} นาที`;
}

export function quotaLevel(remainingPercent: number | null): "good" | "warn" | "low" | "neutral" {
  if (remainingPercent === null || !Number.isFinite(remainingPercent)) return "neutral";
  if (remainingPercent <= 15) return "low";
  if (remainingPercent <= 35) return "warn";
  return "good";
}

export function providerLimitKey(provider: AIProviderId): string {
  return `provider:${provider}`;
}

export function modelLimitKey(provider: AIProviderId, model: string): string {
  return `model:${provider}:${model}`;
}
