import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_SESSION_STORAGE_KEY,
  clampFloatingPosition,
  dequeuePrompt,
  enqueuePrompt,
  readPersistedChatState,
  removeQueuedPrompt,
  writePersistedChatState,
  type QueuedPrompt,
} from "../src/lib/chat-runtime";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

function makePrompt(id: string, text: string): QueuedPrompt {
  return { id, text, images: [], files: [], provider: "gemini", model: "gemini-3.5-flash-lite", createdAt: Date.now() };
}

test("persisted chat state keeps active agent and per-agent sessions across reloads and resists corruption", () => {
  const storage = memoryStorage();
  writePersistedChatState(storage, {
    agent: "secretary",
    sessions: {
      hermes: { id: "sess-h1", title: "วางแผนเรียน", source: "axercise" },
      secretary: { id: "sess-s1", title: "จัดตาราง", source: "discord" },
    },
  });

  assert.deepEqual(readPersistedChatState(storage), {
    agent: "secretary",
    sessions: {
      hermes: { id: "sess-h1", title: "วางแผนเรียน", source: "axercise" },
      secretary: { id: "sess-s1", title: "จัดตาราง", source: "discord" },
    },
  });

  // Corrupt JSON or invalid agent/session values fall back safely.
  assert.deepEqual(readPersistedChatState(memoryStorage({ [CHAT_SESSION_STORAGE_KEY]: "{bad-json" })), { agent: "hermes", sessions: {} });
  assert.deepEqual(
    readPersistedChatState(memoryStorage({
      [CHAT_SESSION_STORAGE_KEY]: JSON.stringify({
        agent: "unknown-agent",
        sessions: { hermes: { id: "  " }, developer: { id: "sess-d1", title: "Fix bug" }, rogue: { id: "x" } },
      }),
    })),
    { agent: "hermes", sessions: { developer: { id: "sess-d1", title: "Fix bug" } } },
  );

  // Quota errors on write do not crash the chat UI.
  assert.doesNotThrow(() => writePersistedChatState({ getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } }, { agent: "hermes", sessions: {} }));
});

test("prompt queue preserves FIFO order, supports removal, and enforces cap", () => {
  let queue: QueuedPrompt[] = [];
  queue = enqueuePrompt(queue, makePrompt("q1", "คำสั่งแรก"));
  queue = enqueuePrompt(queue, makePrompt("q2", "คำสั่งสอง"));
  queue = enqueuePrompt(queue, makePrompt("q3", "คำสั่งสาม"));
  assert.deepEqual(queue.map(q => q.id), ["q1", "q2", "q3"]);

  queue = removeQueuedPrompt(queue, "q2");
  assert.deepEqual(queue.map(q => q.id), ["q1", "q3"]);

  const first = dequeuePrompt(queue);
  assert.equal(first.next?.id, "q1");
  assert.deepEqual(first.rest.map(q => q.id), ["q3"]);

  const second = dequeuePrompt(first.rest);
  assert.equal(second.next?.id, "q3");
  assert.deepEqual(second.rest, []);
  assert.equal(dequeuePrompt([]).next, undefined);

  let capped: QueuedPrompt[] = [];
  for (let i = 0; i < 30; i++) capped = enqueuePrompt(capped, makePrompt(`id-${i}`, `msg ${i}`), 25);
  assert.equal(capped.length, 25);
});

test("draggable background agent position clamps cleanly inside any viewport", () => {
  assert.deepEqual(
    clampFloatingPosition({ x: -100, y: -50 }, { width: 320, height: 140 }, { width: 1280, height: 720 }, 12),
    { x: 12, y: 12 },
  );
  assert.deepEqual(
    clampFloatingPosition({ x: 2000, y: 900 }, { width: 320, height: 140 }, { width: 1280, height: 720 }, 12),
    { x: 948, y: 568 },
  );
  assert.deepEqual(
    clampFloatingPosition({ x: 420.4, y: 210.6 }, { width: 320, height: 140 }, { width: 1280, height: 720 }, 12),
    { x: 420, y: 211 },
  );
  // Narrow viewport never yields negative coordinates.
  assert.deepEqual(
    clampFloatingPosition({ x: 500, y: 500 }, { width: 360, height: 200 }, { width: 320, height: 180 }, 12),
    { x: 12, y: 12 },
  );
});
