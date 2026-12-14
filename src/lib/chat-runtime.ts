import { AGENTS, type AgentId, type Message, type Session } from "./types";
import type { LibraryAsset } from "./library";

export const CHAT_SESSION_STORAGE_KEY = "axercise-active-chat-v1";
export const BG_AGENT_POS_STORAGE_KEY = "axercise-bg-agent-pos-v1";

export type PersistedSessionRef = {
  id: string;
  title?: string;
  source?: string;
};

export type PersistedChatState = {
  agent: AgentId;
  sessions: Partial<Record<AgentId, PersistedSessionRef>>;
};

export type QueuedPrompt = {
  id: string;
  text: string;
  images: string[];
  files: LibraryAsset[];
  provider: string;
  model: string;
  createdAt: number;
};

export type CompletedRunNotice = {
  id: string;
  finishedAt: number;
  preview: string;
  sessionId?: string;
};

export type AgentChatState = {
  agent: AgentId;
  session?: Session;
  messages: Message[];
  sending: boolean;
  tool: string;
  runId: string;
  activePrompt: string;
  startedAt: number;
  queue: QueuedPrompt[];
  queuePaused: boolean;
  loadingSession: boolean;
  completedNotice?: CompletedRunNotice;
  lastError?: { id: string; message: string };
  dirtyTick: number;
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const VALID_AGENTS = new Set<string>(AGENTS.map(a => a.id));

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && VALID_AGENTS.has(value);
}

export function emptyAgentChatState(agent: AgentId, session?: Session): AgentChatState {
  return {
    agent,
    session,
    messages: [],
    sending: false,
    tool: "",
    runId: "",
    activePrompt: "",
    startedAt: 0,
    queue: [],
    queuePaused: false,
    loadingSession: false,
    dirtyTick: 0,
  };
}

export function readPersistedChatState(storage: Pick<Storage, "getItem"> | null | undefined): PersistedChatState {
  const fallback: PersistedChatState = { agent: "hermes", sessions: {} };
  if (!storage) return fallback;
  try {
    const raw = JSON.parse(storage.getItem(CHAT_SESSION_STORAGE_KEY) || "null") as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return fallback;
    const agent: AgentId = isAgentId(raw.agent) ? raw.agent : "hermes";
    const sessions: Partial<Record<AgentId, PersistedSessionRef>> = {};
    if (raw.sessions && typeof raw.sessions === "object") {
      for (const [key, value] of Object.entries(raw.sessions as Record<string, unknown>)) {
        if (!isAgentId(key) || !value || typeof value !== "object") continue;
        const entry = value as Record<string, unknown>;
        if (typeof entry.id !== "string" || !entry.id.trim() || entry.id.length > 200) continue;
        sessions[key] = {
          id: entry.id.trim(),
          ...(typeof entry.title === "string" ? { title: entry.title.slice(0, 200) } : {}),
          ...(typeof entry.source === "string" ? { source: entry.source.slice(0, 40) } : {}),
        };
      }
    }
    return { agent, sessions };
  } catch {
    return fallback;
  }
}

export function writePersistedChatState(storage: StorageLike | null | undefined, state: PersistedChatState) {
  if (!storage) return;
  try {
    storage.setItem(CHAT_SESSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors so live chat remains usable.
  }
}

export function enqueuePrompt(queue: QueuedPrompt[], item: QueuedPrompt, maxItems = 25): QueuedPrompt[] {
  if (queue.length >= maxItems) return queue;
  return [...queue, item];
}

export function dequeuePrompt(queue: QueuedPrompt[]): { next?: QueuedPrompt; rest: QueuedPrompt[] } {
  if (!queue.length) return { next: undefined, rest: [] };
  const [next, ...rest] = queue;
  return { next, rest };
}

export function removeQueuedPrompt(queue: QueuedPrompt[], id: string): QueuedPrompt[] {
  return queue.filter(item => item.id !== id);
}

export function clampFloatingPosition(
  pos: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 12,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: Math.round(Math.max(margin, Math.min(pos.x, maxX))),
    y: Math.round(Math.max(margin, Math.min(pos.y, maxY))),
  };
}
