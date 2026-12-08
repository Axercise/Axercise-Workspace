import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRIMARY_AGENT,
  RETRY_BACKOFF_MS,
  STABLE_UPTIME_MS,
  daemonConfigFingerprint,
  nextRetryDelayMs,
  secondaryStartWaitMs,
} from "../bin/daemon-schedule.mjs";

test("uses progressive retry backoff and resets streak after stable uptime", () => {
  assert.deepEqual(nextRetryDelayMs({ failures: 0, uptimeMs: 2000 }), { delayMs: RETRY_BACKOFF_MS[0], nextFailures: 1 });
  assert.deepEqual(nextRetryDelayMs({ failures: 1, uptimeMs: 2000 }), { delayMs: RETRY_BACKOFF_MS[1], nextFailures: 2 });
  assert.deepEqual(nextRetryDelayMs({ failures: 2, uptimeMs: 2000 }), { delayMs: RETRY_BACKOFF_MS[2], nextFailures: 3 });
  assert.deepEqual(nextRetryDelayMs({ failures: 3, uptimeMs: 2000 }), { delayMs: RETRY_BACKOFF_MS[3], nextFailures: 4 });
  assert.deepEqual(nextRetryDelayMs({ failures: 10, uptimeMs: 2000 }), { delayMs: 30000, nextFailures: 11 });

  // After staying up >= 60s (e.g. wake-from-sleep DNS crash), retry fast at 3s again.
  assert.deepEqual(nextRetryDelayMs({ failures: 5, uptimeMs: STABLE_UPTIME_MS }), { delayMs: 3000, nextFailures: 1 });
});

test("starts primary Hermes immediately and staggers secondary agents until primary is ready or fallback elapses", () => {
  const t0 = 1_000_000;
  assert.equal(secondaryStartWaitMs({ agentId: PRIMARY_AGENT, primaryEnabled: true, primaryReady: false, primaryStartedAt: t0, now: t0 }), 0);

  // While primary is booting, secondary agents wait up to 6s / 9s fallback.
  assert.equal(secondaryStartWaitMs({ agentId: "secretary", secondaryIndex: 0, primaryEnabled: true, primaryReady: false, primaryStartedAt: t0, now: t0 }), 6000);
  assert.equal(secondaryStartWaitMs({ agentId: "developer", secondaryIndex: 1, primaryEnabled: true, primaryReady: false, primaryStartedAt: t0, now: t0 }), 9000);
  assert.equal(secondaryStartWaitMs({ agentId: "secretary", secondaryIndex: 0, primaryEnabled: true, primaryReady: false, primaryStartedAt: t0, now: t0 + 6000 }), 0);

  // As soon as primary reports ready at t0 + 4000, secretary launches immediately and developer 1.5s later.
  const readyAt = t0 + 4000;
  assert.equal(secondaryStartWaitMs({ agentId: "secretary", secondaryIndex: 0, primaryEnabled: true, primaryReady: true, primaryReadyAt: readyAt, primaryStartedAt: t0, now: readyAt }), 0);
  assert.equal(secondaryStartWaitMs({ agentId: "developer", secondaryIndex: 1, primaryEnabled: true, primaryReady: true, primaryReadyAt: readyAt, primaryStartedAt: t0, now: readyAt }), 1500);
  assert.equal(secondaryStartWaitMs({ agentId: "developer", secondaryIndex: 1, primaryEnabled: true, primaryReady: true, primaryReadyAt: readyAt, primaryStartedAt: t0, now: readyAt + 1500 }), 0);

  // If primary is not enabled/configured, secondary agents are never blocked.
  assert.equal(secondaryStartWaitMs({ agentId: "secretary", secondaryIndex: 0, primaryEnabled: false, primaryReady: false, primaryStartedAt: 0, now: t0 }), 0);
});

test("daemon config fingerprint ignores UI-only openrouter.freeOnly toggles while reacting to credentials and defaults", () => {
  const base = {
    defaultProvider: "gemini",
    defaultModel: "gemini-3.5-flash-lite",
    openrouterKey: "fixture-or-key",
    aiProviders: { gemini: { apiKey: "fixture-gemini-key", updatedAt: 1 } },
    discord: [],
    hermesPath: "",
    approvalMode: "manual",
  };
  const withFreeOnly = {
    ...base,
    aiProviders: { ...base.aiProviders, openrouter: { freeOnly: true, updatedAt: 2 } },
  };
  const withFreeOnlyOff = {
    ...base,
    aiProviders: { ...base.aiProviders, openrouter: { freeOnly: false, updatedAt: 3 } },
  };
  assert.equal(daemonConfigFingerprint(base), daemonConfigFingerprint(withFreeOnly));
  assert.equal(daemonConfigFingerprint(withFreeOnly), daemonConfigFingerprint(withFreeOnlyOff));
  assert.notEqual(daemonConfigFingerprint(base), daemonConfigFingerprint({ ...base, openrouterKey: "new-key" }));
  assert.notEqual(daemonConfigFingerprint(base), daemonConfigFingerprint({ ...base, defaultModel: "openrouter/free" }));
});
