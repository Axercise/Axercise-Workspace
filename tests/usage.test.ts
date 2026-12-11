import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-usage-test-"));
process.env.AXERCISE_DATA_DIR = fixture;

const { updateConfig } = await import("../src/server/store.ts");
const {
  buildUsageReport,
  clearUsageProbeCache,
  readUsageLimits,
  saveUsageLimit,
} = await import("../src/server/usage.ts");
const {
  computeRemainingPercent,
  formatResetCountdown,
  modelLimitKey,
  providerLimitKey,
  resolveUsageProvider,
} = await import("../src/lib/usage.ts");

function makeJwt(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function seedStateDb(agent: string, rows: Array<{
  sessionId: string;
  model: string;
  provider: string;
  baseUrl?: string;
  billingMode?: string;
  calls: number;
  input: number;
  output: number;
  cacheRead?: number;
  cost?: number;
  lastSeen: number;
}>) {
  const dir = path.join(fixture, "hermes", agent);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "state.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_model_usage (
      session_id TEXT,
      model TEXT,
      billing_provider TEXT,
      billing_base_url TEXT,
      billing_mode TEXT,
      task TEXT,
      api_call_count INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_write_tokens INTEGER,
      reasoning_tokens INTEGER,
      estimated_cost_usd REAL,
      actual_cost_usd REAL,
      cost_status TEXT,
      cost_source TEXT,
      first_seen REAL,
      last_seen REAL
    );
  `);
  const insert = db.prepare(`
    INSERT INTO session_model_usage (
      session_id, model, billing_provider, billing_base_url, billing_mode, task,
      api_call_count, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
      reasoning_tokens, estimated_cost_usd, actual_cost_usd, cost_status, cost_source,
      first_seen, last_seen
    ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 0, 0, ?, 0, 'estimated', 'test', ?, ?)
  `);
  for (const r of rows) {
    insert.run(
      r.sessionId,
      r.model,
      r.provider,
      r.baseUrl || "",
      r.billingMode || "",
      r.calls,
      r.input,
      r.output,
      r.cacheRead || 0,
      r.cost || 0,
      r.lastSeen,
      r.lastSeen,
    );
  }
  db.close();
}

test("resolveUsageProvider maps explicit providers, aliases, base URLs, and model names", () => {
  assert.equal(resolveUsageProvider("gemini", "", "gemini-3.5-flash-lite"), "gemini");
  assert.equal(resolveUsageProvider("api-key", "https://generativelanguage.googleapis.com/v1beta", "gemini-3.6-flash"), "gemini");
  assert.equal(resolveUsageProvider("", "https://openrouter.ai/api/v1", "google/gemini-3.6-flash"), "openrouter");
  assert.equal(resolveUsageProvider("", "", "nvidia/nemotron-3.5:free"), "openrouter");
  assert.equal(resolveUsageProvider("codex", "", "gpt-6.1-sol"), "openai-codex");
  assert.equal(resolveUsageProvider("claude", "", "claude-sonnet-4"), "anthropic");
  assert.equal(resolveUsageProvider("", "", "deepseek-reasoner"), "deepseek");
  assert.equal(resolveUsageProvider("", "", "qwen-max"), "alibaba");
  assert.equal(computeRemainingPercent(25, 100), 75);
  assert.equal(formatResetCountdown("2026-12-12T10:00:00Z", Date.parse("2026-12-11T08:00:00Z")), "รีเซ็ตในอีก 1 วัน 2 ชม.");
});

test("buildUsageReport aggregates all providers, probes live quotas, inherits per-model quotas, and never leaks secrets", async () => {
  const nowMs = Date.parse("2026-12-11T07:00:00Z"); // 14:00 Asia/Bangkok
  const todaySec = Math.floor(Date.parse("2026-12-11T04:00:00Z") / 1000);
  const threeDaysAgoSec = Math.floor(Date.parse("2026-12-08T04:00:00Z") / 1000);
  const oldSec = Math.floor(Date.parse("2026-10-01T04:00:00Z") / 1000);

  const secretOpenRouter = "sk-or-secret-never-leak-12345";
  const secretDeepSeek = "sk-ds-secret-never-leak-67890";
  const secretGemini = "AIza-secret-never-leak-99999";
  const codexJwt = makeJwt({
    exp: Math.floor(nowMs / 1000) + 3600,
    "https://api.openai.com/auth": { chatgpt_account_id: "acct_test_123" },
  });
  const anthropicOAuth = "sk-ant-oat01-secret-token-never-leak";

  updateConfig(c => {
    c.openrouterKey = secretOpenRouter;
    c.aiProviders = {
      gemini: { apiKey: secretGemini },
      deepseek: { apiKey: secretDeepSeek },
    };
  });

  fs.mkdirSync(path.join(fixture, "hermes", "hermes"), { recursive: true });
  fs.writeFileSync(
    path.join(fixture, "hermes", "hermes", "auth.json"),
    JSON.stringify({
      credential_pool: {
        "openai-codex": [{ auth_type: "oauth", access_token: codexJwt, last_error_code: "rate_limit" }],
        anthropic: [{ auth_type: "oauth", access_token: anthropicOAuth }],
      },
    }),
    "utf8",
  );

  seedStateDb("hermes", [
    { sessionId: "s1", model: "gemini-3.5-flash-lite", provider: "gemini", calls: 12, input: 10000, output: 1500, cacheRead: 20000, cost: 0.12, lastSeen: todaySec },
    { sessionId: "s2", model: "gpt-6.1-sol", provider: "openai-codex", billingMode: "subscription_included", calls: 5, input: 5000, output: 800, cost: 0, lastSeen: threeDaysAgoSec },
    { sessionId: "s3", model: "openrouter/free", provider: "openrouter", calls: 3, input: 3000, output: 400, cost: 0, lastSeen: todaySec },
    { sessionId: "s4", model: "anthropic/claude-sonnet-4", provider: "openrouter", calls: 2, input: 2000, output: 300, cost: 0.05, lastSeen: oldSec },
  ]);
  seedStateDb("developer", [
    { sessionId: "d1", model: "claude-opus-4", provider: "anthropic", calls: 4, input: 4000, output: 1000, cost: 0.4, lastSeen: todaySec },
    { sessionId: "d2", model: "deepseek-chat", provider: "deepseek", calls: 6, input: 6000, output: 900, cost: 0.02, lastSeen: todaySec },
  ]);

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/wham/usage")) {
      return Response.json({
        plan_type: "plus",
        rate_limit: {
          allowed: true,
          limit_reached: false,
          primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: Math.floor(nowMs / 1000) + 7200 },
          secondary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: Math.floor(nowMs / 1000) + 172800 },
        },
        rate_limit_reset_credits: { available_count: 2 },
      });
    }
    if (url.endsWith("/credits")) {
      return Response.json({ data: { total_credits: 10, total_usage: 0.2 } });
    }
    if (url.endsWith("/key")) {
      return Response.json({
        data: {
          limit: null,
          limit_remaining: null,
          usage: 0.2,
          usage_daily: 0.01,
          usage_weekly: 0.05,
          usage_monthly: 0.2,
          is_free_tier: false,
          free_model_daily_requests: { used: 3, limit: 1000, remaining: 997 },
        },
      });
    }
    if (url.includes("/api/oauth/usage")) {
      return Response.json({
        five_hour: { utilization: 0.2, resets_at: "2026-12-11T10:00:00Z" },
        seven_day_opus: { utilization: 0.65, resets_at: "2026-12-15T00:00:00Z" },
      });
    }
    if (url.includes("/user/balance")) {
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: "USD", total_balance: "4.50", granted_balance: "0.50", topped_up_balance: "4.00" }],
      });
    }
    return new Response("not found", { status: 404 });
  };

  clearUsageProbeCache();
  const report = await buildUsageReport({
    range: "7d",
    agent: "all",
    refresh: true,
    includeCatalog: false,
    fetchFn: mockFetch,
    nowMs,
    dataDir: fixture,
  });

  // All 10 providers must appear
  assert.equal(report.providers.length, 10);
  assert.equal(report.totals.liveQuotaProviders, 4);

  const codex = report.providers.find(p => p.id === "openai-codex")!;
  assert.equal(codex.quotaStatus, "live");
  assert.equal(codex.plan, "Plus");
  assert.equal(codex.windows[0].remainingPercent, 75);
  assert.equal(codex.windows[1].remainingPercent, 60);

  const openrouter = report.providers.find(p => p.id === "openrouter")!;
  assert.equal(openrouter.quotaStatus, "live");
  assert.equal(openrouter.windows.some(w => w.scope === "account" && w.remainingText.includes("$9.80")), true);
  assert.equal(openrouter.windows.some(w => w.scope === "free_daily" && w.remainingText.includes("997")), true);

  const deepseek = report.providers.find(p => p.id === "deepseek")!;
  assert.equal(deepseek.quotaStatus, "live");
  assert.equal(deepseek.windows[0].remainingText, "4.50 USD");

  const gemini = report.providers.find(p => p.id === "gemini")!;
  assert.equal(gemini.quotaStatus, "unsupported");
  assert.equal(gemini.usage.apiCallsToday, 12);

  // Per-model quota inheritance
  const orFreeModel = report.models.find(m => m.model === "openrouter/free")!;
  assert.equal(orFreeModel.inheritedQuota?.scope, "free_daily");
  assert.ok(orFreeModel.inheritedQuota?.remainingText.includes("997"));

  const opusModel = report.models.find(m => m.model === "claude-opus-4")!;
  assert.equal(opusModel.inheritedQuota?.remainingPercent, 35);

  // 7d filter excluded 45-day-old session s4 from range usage
  const oldOrModel = report.models.find(m => m.model === "anthropic/claude-sonnet-4")!;
  assert.equal(oldOrModel.hasUsage, false);

  // Secrets must NEVER appear in serialized report
  const serialized = JSON.stringify(report);
  for (const secret of [secretOpenRouter, secretDeepSeek, secretGemini, codexJwt, anthropicOAuth]) {
    assert.equal(serialized.includes(secret), false);
  }

  // Custom limit persistence & computation
  saveUsageLimit({ targetKey: providerLimitKey("gemini"), dailyRequests: 100, monthlyUsd: 5 });
  saveUsageLimit({ targetKey: modelLimitKey("gemini", "gemini-3.5-flash-lite"), dailyRequests: 50 });
  assert.equal(readUsageLimits()[providerLimitKey("gemini")].dailyRequests, 100);

  const withCustom = await buildUsageReport({
    range: "7d",
    agent: "all",
    refresh: false,
    includeCatalog: false,
    fetchFn: mockFetch,
    nowMs,
    dataDir: fixture,
  });
  const geminiWithLimit = withCustom.providers.find(p => p.id === "gemini")!;
  assert.equal(geminiWithLimit.windows.length, 2);
  assert.equal(geminiWithLimit.windows[0].remainingPercent, 88); // 12 / 100 used today -> 88% left

  const geminiModel = withCustom.models.find(m => m.model === "gemini-3.5-flash-lite")!;
  assert.equal(geminiModel.customWindows[0].remainingPercent, 76); // 12 / 50 used today -> 76% left

  // Clearing custom limit removes it cleanly
  saveUsageLimit({ targetKey: providerLimitKey("gemini"), dailyRequests: null, monthlyUsd: null });
  assert.equal(readUsageLimits()[providerLimitKey("gemini")], undefined);
});

test.after(() => {
  fs.rmSync(fixture, { recursive: true, force: true });
});
