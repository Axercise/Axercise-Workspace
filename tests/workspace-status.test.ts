import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FAST_STATUS_POLL_MS,
  SECONDARY_STATUS_POLL_MS,
  hasConfiguredAiProvider,
  statusPollIntervalMs,
} from "../src/lib/workspace-status";
import type { PublicSettings } from "../src/lib/types";

test("polls rapidly while the selected agent is booting and stops once all agents are ready", () => {
  assert.equal(statusPollIntervalMs(undefined, "hermes", false), FAST_STATUS_POLL_MS);
  assert.equal(
    statusPollIntervalMs(
      [
        { id: "hermes", ready: false },
        { id: "secretary", ready: false },
        { id: "developer", ready: false },
      ],
      "hermes",
      true,
    ),
    FAST_STATUS_POLL_MS,
  );
  assert.equal(
    statusPollIntervalMs(
      [
        { id: "hermes", ready: true },
        { id: "secretary", ready: false },
        { id: "developer", ready: false },
      ],
      "hermes",
      true,
    ),
    SECONDARY_STATUS_POLL_MS,
  );
  assert.equal(
    statusPollIntervalMs(
      [
        { id: "hermes", ready: true },
        { id: "secretary", ready: false },
        { id: "developer", ready: false },
      ],
      "secretary",
      true,
    ),
    FAST_STATUS_POLL_MS,
  );
  assert.equal(
    statusPollIntervalMs(
      [
        { id: "hermes", ready: true },
        { id: "secretary", ready: true },
        { id: "developer", ready: true },
      ],
      "hermes",
      true,
    ),
    null,
  );
  // Do not spin fast polls before any AI provider is connected.
  assert.equal(
    statusPollIntervalMs(
      [
        { id: "hermes", ready: false },
        { id: "secretary", ready: false },
        { id: "developer", ready: false },
      ],
      "hermes",
      false,
    ),
    null,
  );
});

test("detects configured AI providers from either legacy OpenRouter key or provider list", () => {
  const base = {
    timezone: "Asia/Bangkok",
    defaultProvider: "gemini",
    defaultModel: "gemini-3.5-flash-lite",
    openrouterConfigured: false,
    aiProviders: [],
    notion: { configured: false, parentPageId: "", tasksReady: false, notesReady: false },
    google: { configured: false, connected: false, clientId: "", calendarId: "primary" },
    discord: [],
  } as unknown as PublicSettings;

  assert.equal(hasConfiguredAiProvider(undefined), false);
  assert.equal(hasConfiguredAiProvider(base), false);
  assert.equal(hasConfiguredAiProvider({ ...base, openrouterConfigured: true }), true);
  assert.equal(
    hasConfiguredAiProvider({
      ...base,
      aiProviders: [{ id: "gemini", configured: true } as NonNullable<PublicSettings["aiProviders"]>[number]],
    }),
    true,
  );
});
