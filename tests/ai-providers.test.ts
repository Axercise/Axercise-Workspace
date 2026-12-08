import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { parse } from "yaml";

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-ai-test-"));
process.env.AXERCISE_DATA_DIR = fixture;
const { config, updateConfig, publicSettings } = await import("../src/server/store");
const { saveAIConnection, providerModels, allAIModels } = await import("../src/server/ai");
const { GET: connections, POST: saveConnection } = await import("../src/app/api/ai/providers/route");
const { GET: models } = await import("../src/app/api/ai/models/route");
const { PATCH: settings } = await import("../src/app/api/settings/route");
const { POST: startAuth } = await import("../src/app/api/ai/auth/openrouter/route");
const { GET: callback } = await import("../src/app/api/ai/auth/openrouter/callback/route");
const { POST: setup } = await import("../src/app/api/setup/route");
const { POST: chat } = await import("../src/app/api/hermes/[...path]/route");
const { agentEnv, agents, provision } = await import("../bin/runtime.mjs");
const { providerConfigured } = await import("../bin/provider-auth.mjs");
const { probeConnections } = await import("../src/server/health-probes");

const keyFor = (provider: string) => `fixture_${provider.replace(/[^a-z]/g, "_")}_private_key`;
const request = (pathname: string, payload?: unknown, headers: Record<string, string> = {}) => new Request(`http://localhost${pathname}`, {
  method: payload === undefined ? "GET" : "POST", headers: { host: "localhost", "x-axercise-client": "workspace", ...headers },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});
const connect = (provider: string, extra: Record<string, string> = {}) => saveAIConnection({ action: "save", provider, apiKey: keyFor(provider), ...extra });
beforeEach(() => {
  updateConfig(c => { c.defaultProvider = "openrouter"; c.defaultModel = "openrouter/free"; c.openrouterKey = ""; c.aiProviders = {}; });
  for (const agent of agents) {
    const home = path.join(fixture, "hermes", agent.id); fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "auth.json"), "{}");
  }
});
after(() => {
  const target = path.resolve(fixture);
  assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
  assert.ok(path.basename(target).startsWith("axercise-ai-test-"));
  fs.rmSync(target, { recursive: true, force: true });
});

test("save, retain and remove provider keys without exposing credentials in either settings API", async () => {
  for (const provider of ["openrouter", "gemini", "anthropic", "xai", "alibaba", "openai-api", "deepseek"]) {
    const response = await saveConnection(request("/api/ai/providers", { action: "save", provider, apiKey: keyFor(provider) }));
    assert.equal(response.status, 200);
    assert.ok((await response.json()).providers.find((row: any) => row.id === provider).keyConfigured);
  }
  connect("custom:axercise", { baseUrl: "https://fixture.example/v1" });
  for (const value of [JSON.stringify(publicSettings()), await (await connections(request("/api/ai/providers"))).text()]) {
    for (const provider of ["openrouter", "gemini", "anthropic", "xai", "alibaba", "openai-api", "deepseek", "custom:axercise"]) assert.equal(value.includes(keyFor(provider)), false);
    assert.equal(value.includes(config().serviceToken), false);
  }
  saveAIConnection({ action: "save", provider: "gemini", apiKey: "" });
  assert.equal(config().aiProviders!.gemini.apiKey, keyFor("gemini"));
  saveAIConnection({ action: "remove", provider: "gemini" });
  assert.equal(config().aiProviders!.gemini, undefined);
  saveAIConnection({ action: "remove", provider: "openrouter" });
  assert.equal(config().openrouterKey, "");
});

test("local origin, provider IDs, key fields and endpoint URLs are validated before any request", async t => {
  let called = 0; t.mock.method(globalThis, "fetch", async () => { called++; throw new Error(); });
  assert.equal((await saveConnection(request("/api/ai/providers", { action: "save", provider: "gemini", apiKey: "fixture" }, { origin: "https://evil.example" }))).status, 403);
  assert.equal((await models(request("/api/ai/models?provider=gemini", undefined, { host: "evil.example" }))).status, 403);
  for (const value of ["https://user:pass@fixture.example/v1", "https://fixture.example/v1?key=hidden", "http://fixture.example/v1", "file:///private"]) {
    assert.equal((await saveConnection(request("/api/ai/providers", { action: "save", provider: "custom:axercise", baseUrl: value }))).status, 400);
  }
  assert.equal((await saveConnection(request("/api/ai/providers", { action: "save", provider: "gemini", apiKey: "a\nb" }))).status, 400);
  assert.equal((await saveConnection(request("/api/ai/providers", { action: "save", provider: "gemini", baseUrl: "https://evil.example" }))).status, 400);
  assert.equal((await models(request("/api/ai/models?provider=unknown"))).status, 400);
  assert.equal((await models(request("/api/ai/models?provider=gemini&agent=unknown"))).status, 400);
  assert.equal((await setup(request("/api/setup", { action: "login", provider: "openai-codex;bad-command" }))).status, 400);
  assert.equal((await setup(request("/api/setup", { action: "login", provider: "qwen-oauth" }))).status, 400);
  assert.equal(called, 0);
});

test("Gemini discovery authenticates in headers, paginates and excludes non-chat models", async t => {
  connect("gemini"); let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); calls++;
    assert.equal(url.origin, "https://generativelanguage.googleapis.com");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), keyFor("gemini"));
    assert.equal(url.searchParams.has("key"), false); assert.equal(init?.redirect, "error");
    return Response.json(url.searchParams.has("pageToken") ? {
      models: [
        { name: "models/gemini-second", supportedGenerationMethods: ["generateContent"] },
        { name: "models/antigravity-preview-latest", supportedGenerationMethods: ["generateContent"] },
        { name: "models/deep-research-preview-04-2026", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-3.1-flash-image", supportedGenerationMethods: ["generateContent"] },
        { name: "models/nano-banana-pro-preview", supportedGenerationMethods: ["generateContent"] },
        { name: "models/lyria-3.5", supportedGenerationMethods: ["generateContent"] },
        { name: "models/genie-4", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-robotics-er-2-preview", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-2.5-computer-use-preview-10-2025", supportedGenerationMethods: ["generateContent"] },
      ],
    } : {
      models: [
        { name: "models/gemini-first", displayName: "First chat model", supportedGenerationMethods: ["generateContent"] },
        { name: "models/embedding-only", supportedGenerationMethods: ["embedContent"] },
      ],
      nextPageToken: "next-fixture",
    });
  });
  assert.deepEqual((await providerModels("gemini", "hermes", true)).map(row => row.id), ["gemini-first", "gemini-second"]);
  assert.equal(calls, 2);
});

test("Claude discovery uses its versioned API, capabilities and same-origin pagination", async t => {
  connect("anthropic");
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers);
    assert.equal(url.origin, "https://api.anthropic.com");
    assert.equal(headers.get("Authorization"), `Bearer ${keyFor("anthropic")}`);
    assert.equal(headers.get("anthropic-version"), "2026-10-21");
    return Response.json(url.searchParams.has("after_id") ? { data: [{ id: "claude-retired", lifecycle: "retired" }], has_more: false } : { data: [{ id: "claude-fixture", display_name: "Claude Fixture", capabilities: { vision: { supported: true } } }], has_more: true, last_id: "fixture-cursor" });
  });
  const list = await providerModels("anthropic", "hermes", true);
  assert.deepEqual(list, [{ id: "claude-fixture", provider: "anthropic", label: "Claude Fixture", vision: true }]);
});

test("Grok, Qwen, OpenAI and DeepSeek route to their own endpoints with their own keys", async t => {
  const cases = [
    { provider: "xai", host: "api.x.ai", id: "grok-fixture", excluded: "grok-imagine-fixture" },
    { provider: "alibaba", host: "dashscope.aliyuncs.com", id: "qwen-fixture", excluded: "text-embedding-fixture" },
    { provider: "openai-api", host: "api.openai.com", id: "gpt-fixture", excluded: "whisper-fixture" },
    { provider: "deepseek", host: "api.deepseek.com", id: "deepseek-fixture", excluded: "embedding-fixture" },
  ] as const;
  let active: typeof cases[number] = cases[0];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(input)).hostname, active.host);
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${keyFor(active.provider)}`);
    return Response.json({ data: [{ id: active.id }, { id: active.excluded }] });
  });
  for (active of cases) {
    connect(active.provider, active.provider === "alibaba" ? { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" } : {});
    assert.deepEqual((await providerModels(active.provider, "hermes", true)).map(row => row.id), [active.id]);
  }
});

test("OpenRouter validates its key before reading models and preserves vendor model IDs", async t => {
  connect("openrouter"); let valid = false, modelRequests = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/key")) return Response.json({ error: `invalid ${keyFor("openrouter")}` }, { status: valid ? 200 : 401 });
    modelRequests++;
    return Response.json({ data: [{ id: "vendor/chat", name: "Chat", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } }, { id: "vendor/embed", architecture: { output_modalities: ["embedding"] } }] });
  });
  const bad = await models(request("/api/ai/models?provider=openrouter&refresh=1"));
  assert.equal(bad.status, 401); assert.equal((await bad.text()).includes(keyFor("openrouter")), false); assert.equal(modelRequests, 0);
  valid = true;
  assert.deepEqual(await providerModels("openrouter", "hermes", true), [{ id: "vendor/chat", provider: "openrouter", label: "Chat", vision: true }]);
});

test("custom models support loopback without a key, and errors never reflect upstream credentials", async t => {
  saveAIConnection({ action: "save", provider: "custom:axercise", baseUrl: "http://127.0.0.1:1234/v1" });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), "http://127.0.0.1:1234/v1/models");
    assert.equal(new Headers(init?.headers).get("Authorization"), null);
    return Response.json({ data: [{ id: "local/model" }] });
  });
  assert.equal((await providerModels("custom:axercise", "hermes", true))[0].id, "local/model");
});

test("each agent receives configured API credentials, endpoint overrides and private custom config", () => {
  for (const provider of ["openrouter", "gemini", "anthropic", "xai", "alibaba", "openai-api", "deepseek"]) connect(provider);
  connect("custom:axercise", { baseUrl: "https://fixture.example/v1" });
  updateConfig(c => { c.defaultProvider = "gemini"; c.defaultModel = "gemini-fixture"; c.aiProviders!.alibaba.baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1"; });
  provision();
  for (const agent of agents) {
    const env = agentEnv(agent) as Record<string, string>;
    for (const [name, provider] of Object.entries({ OPENROUTER_API_KEY: "openrouter", GOOGLE_API_KEY: "gemini", ANTHROPIC_API_KEY: "anthropic", XAI_API_KEY: "xai", DASHSCOPE_API_KEY: "alibaba", OPENAI_API_KEY: "openai-api", DEEPSEEK_API_KEY: "deepseek" })) assert.equal(env[name], keyFor(provider));
    assert.equal(env.DASHSCOPE_BASE_URL, "https://dashscope.aliyuncs.com/compatible-mode/v1");
    assert.equal(providerConfigured(config(), "gemini", env.HERMES_HOME), true);
    const yaml = parse(fs.readFileSync(path.join(env.HERMES_HOME, "config.yaml"), "utf8"));
    assert.equal(yaml.model.provider, "gemini"); assert.equal(yaml.model.default, "gemini-fixture");
    assert.equal(yaml.auxiliary?.free_only, true);
    assert.equal(yaml.custom_providers[0].name, "axercise"); assert.equal(yaml.custom_providers[0].api_key, keyFor("custom:axercise"));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(env.HERMES_HOME, "auth.json"), "utf8")), {});
  }
});

test("native accounts stay profile-scoped while API key health uses the selected provider", async t => {
  fs.writeFileSync(path.join(fixture, "hermes", "hermes", "auth.json"), JSON.stringify({ credential_pool: { "openai-codex": [{ auth_type: "oauth", access_token: "fixture-oauth-token" }] } }));
  const snapshot = publicSettings().aiProviders!.find(row => row.id === "openai-codex")!;
  assert.deepEqual(snapshot.accounts.map(row => row.configured), [true, false, false]);
  assert.equal((await models(request("/api/ai/models?provider=openai-codex&agent=secretary"))).status, 409);
  connect("gemini"); updateConfig(c => { c.defaultProvider = "gemini"; c.defaultModel = "gemini-fixture"; });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => new URL(String(input)).hostname === "127.0.0.1"
    ? Response.json({ platform: "hermes-agent", gateway_state: "running" })
    : Response.json({ models: [{ name: "models/gemini-fixture", supportedGenerationMethods: ["generateContent"] }] }));
  const result = await probeConnections("ai:hermes");
  assert.equal(result[0].status, "healthy"); assert.equal(result[0].provider, "gemini");
});

test("persisted API keys are not mistaken for native OAuth after removing a Workspace connection", () => {
  const home = path.join(fixture, "hermes", "hermes");
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ credential_pool: { anthropic: [{ auth_type: "api_key", source: "env:ANTHROPIC_API_KEY", access_token: keyFor("anthropic") }] } }));
  connect("anthropic");
  assert.equal(providerConfigured(config(), "anthropic", home), true);
  saveAIConnection({ action: "remove", provider: "anthropic" });
  assert.equal(providerConfigured(config(), "anthropic", home), false);
  assert.equal(publicSettings().aiProviders!.find(row => row.id === "anthropic")!.configured, false);
});

test("agent environments exclude inherited credentials and endpoint overrides from other shells", () => {
  const foreign = { GEMINI_API_KEY: "foreign-key", GOOGLE_API_KEY: "foreign-key", ANTHROPIC_TOKEN: "foreign-token", CLAUDE_CODE_OAUTH_TOKEN: "foreign-token", OPENAI_BASE_URL: "https://foreign.example/v1", XAI_BASE_URL: "https://foreign.example/v1" };
  const previous = Object.fromEntries(Object.keys(foreign).map(name => [name, process.env[name]]));
  try {
    Object.assign(process.env, foreign);
    connect("gemini");
    const env = agentEnv(agents[0]) as Record<string, string>;
    assert.equal(env.GOOGLE_API_KEY, keyFor("gemini"));
    for (const name of ["GEMINI_API_KEY", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_BASE_URL", "XAI_BASE_URL"]) assert.equal(env[name], undefined);
  } finally {
    for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test("new defaults persist manual model choices and chat forwards the provider/model without keys", async t => {
  connect("gemini");
  const response = await settings(new Request("http://localhost/api/settings", { method: "PATCH", headers: { host: "localhost", "x-axercise-client": "workspace" }, body: JSON.stringify({ defaultProvider: "gemini", defaultModel: "gemini-manual" }) }));
  assert.equal(response.status, 200); assert.equal(config().aiProviders!.gemini.model, "gemini-manual");
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).hostname !== "127.0.0.1") return Response.json({ models: [{ name: "models/gemini-other", supportedGenerationMethods: ["generateContent"] }] });
    const body = JSON.parse(String(init?.body));
    assert.equal(body.provider, "gemini"); assert.equal(body.model, "gemini-manual");
    assert.equal(JSON.stringify(body).includes(keyFor("gemini")), false);
    return new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  assert.ok((await allAIModels("hermes")).models.some(row => row.id === "gemini-manual"));
  const reply = await chat(request("/api/hermes/api/sessions/fixture/chat/stream", { message: "test", provider: "gemini", model: "gemini-manual" }), { params: Promise.resolve({ path: ["api", "sessions", "fixture", "chat", "stream"] }) });
  assert.equal(reply.status, 200);
});

async function oauthFlow() {
  const response = await startAuth(request("/api/ai/auth/openrouter", {}));
  assert.equal(response.status, 200);
  const output = await response.json(), target = new URL(output.url), callbackUrl = new URL(target.searchParams.get("callback_url")!);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  const state = callbackUrl.searchParams.get("state")!;
  const flow = JSON.parse(fs.readFileSync(path.join(fixture, "ai-oauth", `${state}.json`), "utf8"));
  assert.equal(target.searchParams.get("code_challenge_method"), "S256");
  assert.equal(target.searchParams.get("code_challenge"), createHash("sha256").update(flow.verifier).digest("base64url"));
  assert.equal(JSON.stringify(output).includes(flow.verifier), false);
  assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Lax/);
  callbackUrl.searchParams.set("code", "fixture-authorization-code");
  return { cookie, state, flow, callbackUrl, req: () => new Request(callbackUrl, { headers: { host: "localhost", cookie } }) };
}

test("OpenRouter OAuth binds the browser, uses S256, stores only the resulting key and prevents replay", async t => {
  const flow = await oauthFlow(); let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    calls++; assert.equal(String(input), "https://openrouter.ai/api/v1/auth/keys"); assert.equal(init?.redirect, "error");
    assert.deepEqual(JSON.parse(String(init?.body)), { code: "fixture-authorization-code", code_verifier: flow.flow.verifier, code_challenge_method: "S256" });
    return Response.json({ key: "fixture_oauth_generated_private_key" });
  });
  assert.equal((await callback(new Request(flow.callbackUrl, { headers: { host: "localhost" } }))).status, 400);
  const response = await callback(flow.req()); assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(config().openrouterKey, "fixture_oauth_generated_private_key");
  for (const secret of [config().openrouterKey, flow.flow.verifier, "fixture-authorization-code"]) assert.equal(text.includes(secret), false);
  assert.match(response.headers.get("content-security-policy")!, /nonce-/);
  assert.equal((await callback(flow.req())).status, 400); assert.equal(calls, 1);
});

test("OAuth rejects expired, cross-origin and duplicate callbacks without replacing a working key", async t => {
  connect("openrouter"); const flow = await oauthFlow(); let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json({ error: keyFor("openrouter") }, { status: 403 }); });
  const duplicate = new URL(flow.callbackUrl); duplicate.searchParams.append("state", flow.state);
  assert.equal((await callback(new Request(duplicate, { headers: { host: "localhost", cookie: flow.cookie } }))).status, 400);
  assert.equal((await startAuth(request("/api/ai/auth/openrouter", {}, { origin: "https://evil.example" }))).status, 403);
  fs.writeFileSync(path.join(fixture, "ai-oauth", `${flow.state}.json`), JSON.stringify({ ...flow.flow, expiresAt: Date.now() - 1 }));
  assert.equal((await callback(flow.req())).status, 400); assert.equal(calls, 0);
  const retry = await oauthFlow();
  const response = await callback(retry.req()); assert.equal(response.status, 400);
  assert.equal((await response.text()).includes(keyFor("openrouter")), false);
  assert.equal(config().openrouterKey, keyFor("openrouter"));
});

test("parallel OAuth callbacks claim the authorization code exactly once", async t => {
  const flow = await oauthFlow(); let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; await new Promise(resolve => setTimeout(resolve, 20)); return Response.json({ key: "fixture_parallel_oauth_key" }); });
  const results = await Promise.all([callback(flow.req()), callback(flow.req())]);
  assert.deepEqual(results.map(row => row.status).sort(), [200, 400]); assert.equal(calls, 1);
});

test("chat stream error helpers surface message fields, translate Hermes failures and redact credentials", async () => {
  const { detectChatFailure, extractStreamError, preferredModelForProvider } = await import("../src/lib/ai");
  assert.match(extractStreamError({ message: "Gemini HTTP 503 (UNAVAILABLE): high demand" }), /HTTP 503/);
  assert.match(extractStreamError({ error: "HTTP 429 RESOURCE_EXHAUSTED limit: 0 free tier" }), /Free Tier/);
  assert.match(extractStreamError({ error: "Gemini HTTP 429 RESOURCE_EXHAUSTED generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-neon" }), /gemini-4-neon.*Billing/i);
  assert.match(extractStreamError({ error: "Gemini HTTP 400 (INVALID_ARGUMENT): This model only supports Interactions API." }), /Interactions API/);
  assert.match(extractStreamError({ error: { message: "Bearer secret_token_1234567890 failed" } }), /\[redacted\]/);
  assert.equal(extractStreamError({ error: { message: "Bearer secret_token_1234567890 failed" } }).includes("secret_token_1234567890"), false);
  const aqSecret = "AQ.Ab8FixtureSecretKeyValue1234567890abcdef";
  assert.match(extractStreamError({ error: `Request failed with key ${aqSecret}` }), /\[redacted\]/);
  assert.equal(extractStreamError({ error: `Request failed with key ${aqSecret}` }).includes(aqSecret), false);
  assert.match(detectChatFailure("API call failed after 3 retries: Gemini HTTP 503 (UNAVAILABLE): This model is currently experiencing high demand.") || "", /HTTP 503/);
  assert.match(detectChatFailure("⚠️ Provider authentication failed: HTTP 401 Unauthorized") || "", /401\/403/);
  assert.match(detectChatFailure("Billing or credits exhausted: Gemini HTTP 429 limit: 0 on Free Tier") || "", /Free Tier/);
  assert.equal(detectChatFailure("สวัสดีครับ มีอะไรให้ช่วยไหม"), null);
  const providers = [
    { id: "gemini", label: "Google Gemini", configured: true, keyConfigured: true, baseUrl: "", model: "gemini-3.6-flash", accounts: [] },
    { id: "openrouter", label: "OpenRouter", configured: true, keyConfigured: true, baseUrl: "", model: "", accounts: [] },
    { id: "openai-codex", label: "ChatGPT / Codex", configured: true, keyConfigured: false, baseUrl: "", model: "", accounts: [] },
  ];
  const catalog = [
    { id: "gpt-5.4", provider: "openai-codex", label: "GPT-5.4" },
    { id: "anthropic/paid-model", provider: "openrouter", label: "Paid" },
    { id: "gemini-2.5-flash", provider: "gemini", label: "Gemini 2.5 Flash" },
    { id: "gemini-3.5-flash-lite", provider: "gemini", label: "Gemini 3.5 Flash Lite" },
    { id: "gemini-4-neon", provider: "gemini", label: "Gemini 4 Neon" },
  ];
  assert.equal(preferredModelForProvider("gemini", providers, catalog, "gemini", "gemini-3.6-flash"), "gemini-3.6-flash");
  assert.equal(preferredModelForProvider("gemini", undefined, catalog), "gemini-3.5-flash-lite");
  assert.equal(preferredModelForProvider("openai-codex", providers, catalog, "gemini", "gemini-3.6-flash"), "gpt-5.4");
  assert.equal(preferredModelForProvider("openrouter", providers, catalog, "gemini", "gemini-3.6-flash"), "openrouter/free");
});

test("manual model live test validates requests, classifies 503/429/404/402 cleanly and never leaks keys", async t => {
  const { POST: testModel } = await import("../src/app/api/ai/test/route");
  assert.equal((await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-3.6-flash" }, { origin: "https://evil.example" }))).status, 403);
  assert.equal((await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-3.6-flash" }))).status, 409);
  connect("gemini");
  connect("anthropic");
  connect("openrouter");

  let mode = "ok";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers);
    if (url.origin === "https://generativelanguage.googleapis.com") {
      assert.equal(headers.get("x-goog-api-key"), keyFor("gemini"));
      assert.equal(headers.get("Authorization"), null);
      if (mode === "ok") return Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });
      if (mode === "503") return Response.json({ error: { code: 503, message: `high demand ${keyFor("gemini")}`, status: "UNAVAILABLE" } }, { status: 503 });
      if (mode === "429-free") return Response.json({ error: { code: 429, message: "limit: 0 on Free Tier", status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
      if (mode === "400-interactions") return Response.json({ error: { code: 400, message: "This model only supports Interactions API.", status: "INVALID_ARGUMENT" } }, { status: 400 });
      return Response.json({ error: { code: 404, message: "not found", status: "NOT_FOUND" } }, { status: 404 });
    }
    if (url.origin === "https://api.anthropic.com") {
      assert.equal(headers.get("anthropic-version"), "2026-10-21");
      return Response.json({ content: [{ type: "text", text: "OK" }] });
    }
    if (url.origin === "https://openrouter.ai") {
      return Response.json({ error: { message: "insufficient credits" } }, { status: 402 });
    }
    throw new Error(`unexpected ${url}`);
  });

  const okRes = await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-3.6-flash" }));
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.match(okBody.message, /gemini-3\.6-flash/);

  mode = "503";
  const r503 = await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-4-hydrogen" }));
  assert.equal(r503.status, 503);
  const t503 = await r503.text();
  assert.match(t503, /HTTP 503/);
  assert.equal(t503.includes(keyFor("gemini")), false);

  mode = "429-free";
  const r429 = await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-4-carbon" }));
  assert.equal(r429.status, 429);
  const t429 = await r429.text();
  assert.match(t429, /Free Tier/);
  assert.match(t429, /gemini-4-neon.*Billing/);

  mode = "400-interactions";
  const r400 = await testModel(request("/api/ai/test", { provider: "gemini", model: "antigravity-preview-latest" }));
  assert.equal(r400.status, 400);
  assert.match(await r400.text(), /Interactions API/);

  mode = "404";
  const r404 = await testModel(request("/api/ai/test", { provider: "gemini", model: "gemini-2.5-flash" }));
  assert.equal(r404.status, 404);

  const claudeOk = await testModel(request("/api/ai/test", { provider: "anthropic", model: "claude-sonnet" }));
  assert.equal(claudeOk.status, 200);

  const or402 = await testModel(request("/api/ai/test", { provider: "openrouter", model: "openai/gpt-5" }));
  assert.equal(or402.status, 402);
});

test("OpenRouter freeOnly mode filters :free endpoints, persists safely, and blocks paid models across APIs", async t => {
  const { isOpenRouterFreeModel, preferredModelForProvider } = await import("../src/lib/ai");
  const { POST: testModel } = await import("../src/app/api/ai/test/route");
  assert.equal(isOpenRouterFreeModel("openrouter/free"), true);
  assert.equal(isOpenRouterFreeModel("nvidia/nemotron-3.5-lightning:free"), true);
  assert.equal(isOpenRouterFreeModel("openai/gpt-5"), false);
  assert.equal(isOpenRouterFreeModel("vendor/model:free-pro"), false);

  connect("openrouter");
  // freeOnly is only supported for OpenRouter.
  const badProvider = await saveConnection(request("/api/ai/providers", { action: "save", provider: "gemini", freeOnly: true }));
  assert.equal(badProvider.status, 400);

  // Set a paid default model, then turn on freeOnly -> resets saved paid model to openrouter/free.
  updateConfig(c => { c.defaultProvider = "openrouter"; c.defaultModel = "openai/gpt-5"; c.aiProviders!.openrouter.model = "openai/gpt-5"; });
  const savedRes = await saveConnection(request("/api/ai/providers", { action: "save", provider: "openrouter", freeOnly: true }));
  assert.equal(savedRes.status, 200);
  const savedBody = await savedRes.json();
  assert.equal(savedBody.providers.find((row: any) => row.id === "openrouter").freeOnly, true);
  assert.equal(config().defaultModel, "openrouter/free");
  assert.equal(publicSettings().aiProviders!.find(row => row.id === "openrouter")?.freeOnly, true);

  let upstreamChatCalled = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") {
      upstreamChatCalled++;
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.provider, "openrouter");
      assert.equal(payload.model, "nvidia/nemotron-3.5-lightning:free");
      assert.equal(payload.require_model_lock, true);
      return new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname.endsWith("/key")) return Response.json({ data: { label: "ok" } });
    if (url.pathname.endsWith("/models")) {
      return Response.json({
        data: [
          { id: "anthropic/claude-opus-4", name: "Claude Opus" },
          { id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron Free" },
          { id: "openrouter/free", name: "Free Models Router" },
          { id: "google/gemma-4-31b-it:free", name: "Gemma 4 Free" },
        ],
      });
    }
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  });

  // With freeOnly enabled, /api/ai/models returns ONLY openrouter/free (first) + :free models.
  const freeOnlyList = await providerModels("openrouter", "hermes", true);
  assert.deepEqual(freeOnlyList.map(m => m.id), ["openrouter/free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3.5-lightning:free"]);
  assert.equal(freeOnlyList.every(m => m.free === true), true);

  // Explicit query param freeOnly=0 previews all models without changing saved setting.
  const allRes = await models(request("/api/ai/models?provider=openrouter&freeOnly=0"));
  assert.equal(allRes.status, 200);
  assert.equal((await allRes.json()).models.length, 4);

  // Paid models are blocked in testAIModel, PATCH /api/settings, and Hermes chat route while freeOnly is true.
  const paidTest = await testModel(request("/api/ai/test", { provider: "openrouter", model: "anthropic/claude-opus-4" }));
  assert.equal(paidTest.status, 400);
  const paidDefault = await settings(new Request("http://localhost/api/settings", { method: "PATCH", headers: { host: "localhost", "x-axercise-client": "workspace" }, body: JSON.stringify({ defaultProvider: "openrouter", defaultModel: "anthropic/claude-opus-4" }) }));
  assert.equal(paidDefault.status, 400);
  const paidChat = await chat(request("/api/hermes/api/sessions/fixture/chat/stream", { message: "hi", provider: "openrouter", model: "anthropic/claude-opus-4" }), { params: Promise.resolve({ path: ["api", "sessions", "fixture", "chat", "stream"] }) });
  assert.equal(paidChat.status, 400);
  assert.equal(upstreamChatCalled, 0);

  // Free model chat succeeds and sends require_model_lock=true so turn 2+ stays on OpenRouter.
  const freeChat = await chat(request("/api/hermes/api/sessions/fixture/chat/stream", { message: "hi", provider: "openrouter", model: "nvidia/nemotron-3.5-lightning:free" }), { params: Promise.resolve({ path: ["api", "sessions", "fixture", "chat", "stream"] }) });
  assert.equal(freeChat.status, 200);
  assert.equal(upstreamChatCalled, 1);

  // preferredModelForProvider ignores stale paid model when freeOnly is enabled.
  assert.equal(
    preferredModelForProvider(
      "openrouter",
      [{ id: "openrouter", label: "OpenRouter", configured: true, keyConfigured: true, baseUrl: "", model: "openai/gpt-5", freeOnly: true, accounts: [] }],
      freeOnlyList,
      "openrouter",
      "openai/gpt-5",
    ),
    "openrouter/free",
  );
});
