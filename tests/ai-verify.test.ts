import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-ai-verify-test-"));
process.env.AXERCISE_DATA_DIR = fixture;

const { updateConfig } = await import("../src/server/store");
const { saveAIConnection, usableProviderModels } = await import("../src/server/ai");
const { classifyProbeResponse, clearProviderVerification } = await import("../src/server/ai-verify");
const { preferredModelForProvider } = await import("../src/lib/ai");
const modelsRoute = await import("../src/app/api/ai/models/route");
const verifyRoute = await import("../src/app/api/ai/models/verify/route");

const originalFetch = globalThis.fetch;

function req(pathname: string, payload?: unknown) {
  return new Request(`http://localhost${pathname}`, {
    method: payload === undefined ? "GET" : "POST",
    headers: { host: "localhost", "x-axercise-client": "workspace", "content-type": "application/json" },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
}

beforeEach(() => {
  globalThis.fetch = originalFetch;
  updateConfig(c => {
    c.defaultProvider = "gemini";
    c.defaultModel = "gemini-2.5-flash";
    c.openrouterKey = "";
    c.aiProviders = {};
  });
  clearProviderVerification("gemini");
  clearProviderVerification("openrouter");
});

after(() => {
  globalThis.fetch = originalFetch;
  const target = path.resolve(fixture);
  assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
  assert.ok(path.basename(target).startsWith("axercise-ai-verify-test-"));
  fs.rmSync(target, { recursive: true, force: true });
});

test("classifyProbeResponse distinguishes usable, permanent unusable, and transient busy errors", () => {
  assert.equal(classifyProbeResponse(200, "{}").status, "usable");
  assert.equal(classifyProbeResponse(404, "Model no longer available").status, "unusable");
  assert.equal(classifyProbeResponse(402, "Insufficient credits").status, "unusable");
  assert.equal(classifyProbeResponse(400, "Only supports Interactions API").status, "unusable");
  assert.equal(classifyProbeResponse(400, "The toolcall model requires a non-empty 'tools' array").status, "unusable");
  assert.equal(classifyProbeResponse(429, "You exceeded your current quota, limit: 0 free tier").status, "unusable");
  assert.equal(classifyProbeResponse(429, "Too many requests, retry in 5 seconds").status, "busy");
  assert.equal(classifyProbeResponse(503, "High demand").status, "busy");
});

test("usableProviderModels filters out 404, limit:0, omni, and 503 models, caches results, and reacts to live reports", async () => {
  saveAIConnection({ action: "save", provider: "gemini", apiKey: "TEST_GEMINI_VERIFY_KEY_1" });
  let probeCalls = 0;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/models?pageSize=")) {
      return Response.json({
        models: [
          { name: "models/gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-3-flash-preview", displayName: "Gemini 3 Flash Preview", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-omni-1.2-flash", displayName: "Gemini Omni", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemma-4-26b-a4b-it", displayName: "Gemma 4 26B", supportedGenerationMethods: ["generateContent"] },
        ],
      });
    }
    if (init?.method === "POST") {
      probeCalls++;
      if (url.includes("gemini-3.5-flash-lite") || url.includes("gemini-3-flash-preview")) {
        return Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });
      }
      if (url.includes("gemini-2.5-flash")) {
        return Response.json({ error: { code: 404, message: "no longer available to new users" } }, { status: 404 });
      }
      if (url.includes("gemini-4-neon")) {
        return Response.json({ error: { code: 429, message: "You exceeded your current quota, limit: 0" } }, { status: 429 });
      }
      if (url.includes("gemma-4-26b-a4b-it")) {
        return Response.json({ error: { code: 503, message: "high demand" } }, { status: 503 });
      }
    }
    return Response.json({}, { status: 404 });
  };

  // First call probes all 5 non-omni chat candidates (omni excluded pre-probe).
  const first = await usableProviderModels("gemini", "hermes", false);
  assert.deepEqual(first.models.map(m => m.id), ["gemini-3-flash-preview", "gemini-3.5-flash-lite"]);
  assert.equal(first.models.every(m => m.verified === true), true);
  assert.equal(first.excludedCount, 3);
  assert.equal(probeCalls, 5);

  // Second call uses persistent cache with zero extra probes.
  const second = await modelsRoute.GET(req("/api/ai/models?provider=gemini&usable=1"));
  assert.equal(second.status, 200);
  const secondBody = await second.json() as { models: { id: string }[]; excludedCount: number };
  assert.deepEqual(secondBody.models.map(m => m.id), ["gemini-3-flash-preview", "gemini-3.5-flash-lite"]);
  assert.equal(secondBody.excludedCount, 3);
  assert.equal(probeCalls, 5);

  // preferredModelForProvider ignores dead defaultModel ("gemini-2.5-flash") when verified list is provided.
  assert.equal(
    preferredModelForProvider("gemini", undefined, first.models, "gemini", "gemini-2.5-flash"),
    "gemini-3.5-flash-lite",
  );

  // Live failure report immediately hides a model that stopped working.
  const reported = await verifyRoute.POST(req("/api/ai/models/verify", {
    action: "report",
    provider: "gemini",
    model: "gemini-3-flash-preview",
    errorMessage: "HTTP 429 RESOURCE_EXHAUSTED limit: 0 free tier",
  }));
  assert.equal(reported.status, 200);
  const afterReport = await usableProviderModels("gemini", "hermes", false);
  assert.deepEqual(afterReport.models.map(m => m.id), ["gemini-3.5-flash-lite"]);
  assert.equal(afterReport.excludedCount, 4);

  // Rotating the API key invalidates cached probe results.
  saveAIConnection({ action: "save", provider: "gemini", apiKey: "TEST_GEMINI_VERIFY_KEY_2" });
  const afterKeyChange = await usableProviderModels("gemini", "hermes", false);
  assert.equal(afterKeyChange.models.length, 2);
  assert.equal(probeCalls, 10);
});
