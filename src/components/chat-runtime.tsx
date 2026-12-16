"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api, consumeSSE } from "@/lib/client";
import { detectChatFailure, extractStreamError } from "@/lib/ai";
import { CHAT_ATTACHMENT_END, CHAT_ATTACHMENT_START, type LibraryAsset } from "@/lib/library";
import {
  dequeuePrompt,
  emptyAgentChatState,
  enqueuePrompt,
  readPersistedChatState,
  removeQueuedPrompt,
  writePersistedChatState,
  type AgentChatState,
  type PersistedSessionRef,
  type QueuedPrompt,
} from "@/lib/chat-runtime";
import { AGENTS, type AgentId, type Message, type Session } from "@/lib/types";

export type SubmitPromptInput = {
  text: string;
  images: string[];
  files: LibraryAsset[];
  provider: string;
  model: string;
};

type ChatRuntimeContextValue = {
  hydrated: boolean;
  activeAgent: AgentId;
  runs: Record<AgentId, AgentChatState>;
  setActiveAgent: (agent: AgentId) => void;
  selectSession: (agent: AgentId, session: Session) => Promise<void>;
  startNewChat: (agent: AgentId) => boolean;
  syncRestoredSession: (agent: AgentId, ready: boolean) => Promise<void>;
  refreshSessionMessages: (agent: AgentId, sessionId: string) => Promise<void>;
  submitPrompt: (agent: AgentId, input: SubmitPromptInput) => Promise<{ status: "started" | "queued" | "full" }>;
  stopRun: (agent: AgentId) => Promise<{ ok: boolean; message: string }>;
  resumeQueue: (agent: AgentId) => void;
  removeQueued: (agent: AgentId, id: string) => void;
  clearQueue: (agent: AgentId) => void;
  dismissCompleted: (agent: AgentId) => void;
  clearError: (agent: AgentId) => void;
  focusAgentChat: (agent: AgentId) => void;
};

const ChatRuntimeContext = createContext<ChatRuntimeContextValue | null>(null);

function initialRuns(): Record<AgentId, AgentChatState> {
  return {
    hermes: emptyAgentChatState("hermes"),
    secretary: emptyAgentChatState("secretary"),
    developer: emptyAgentChatState("developer"),
  };
}

function textContent(content: Message["content"]) {
  if (typeof content === "string") return content;
  return content.filter(p => p.type === "text" || p.type === "input_text").map(p => (p.text as string) || "").join("\n");
}

function filterDisplayMessages(raw: Message[] | undefined): Message[] {
  return (raw || []).filter(m => ["user", "assistant"].includes(m.role) && (textContent(m.content) || Array.isArray(m.content)));
}

function toSessionRef(session?: Session): PersistedSessionRef | undefined {
  if (!session?.id) return undefined;
  return {
    id: session.id,
    ...(session.title ? { title: session.title } : {}),
    ...(session.source ? { source: session.source } : {}),
  };
}

export function ChatRuntimeProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [activeAgent, setActiveAgentState] = useState<AgentId>("hermes");
  const [runs, setRuns] = useState<Record<AgentId, AgentChatState>>(initialRuns);

  const runsRef = useRef(runs);
  runsRef.current = runs;
  const activeAgentRef = useRef(activeAgent);
  activeAgentRef.current = activeAgent;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const abortRef = useRef<Record<AgentId, AbortController | null>>({ hermes: null, secretary: null, developer: null });
  const startingRef = useRef<Record<AgentId, boolean>>({ hermes: false, secretary: false, developer: false });
  const loadedSessionRef = useRef<Record<AgentId, string>>({ hermes: "", secretary: "", developer: "" });
  const restoreInflightRef = useRef<Record<AgentId, boolean>>({ hermes: false, secretary: false, developer: false });
  const persistedSessionsRef = useRef<Partial<Record<AgentId, PersistedSessionRef>>>({});

  const persistState = useCallback((nextAgent: AgentId, nextSessions: Partial<Record<AgentId, PersistedSessionRef>>) => {
    persistedSessionsRef.current = nextSessions;
    try {
      writePersistedChatState(localStorage, { agent: nextAgent, sessions: nextSessions });
    } catch {}
  }, []);

  const updateRun = useCallback((agent: AgentId, updater: (prev: AgentChatState) => AgentChatState) => {
    setRuns(prev => {
      const nextAgentState = updater(prev[agent]);
      const next = { ...prev, [agent]: nextAgentState };
      runsRef.current = next;
      return next;
    });
  }, []);

  // Hydrate persisted active agent and per-agent session IDs after mount.
  useEffect(() => {
    const saved = readPersistedChatState(typeof window !== "undefined" ? localStorage : null);
    persistedSessionsRef.current = saved.sessions;
    activeAgentRef.current = saved.agent;
    setActiveAgentState(saved.agent);
    setRuns(prev => {
      const next: Record<AgentId, AgentChatState> = { ...prev };
      for (const a of AGENTS) {
        const ref = saved.sessions[a.id];
        if (ref && !next[a.id].session) {
          next[a.id] = { ...next[a.id], session: { id: ref.id, title: ref.title, source: ref.source } };
        }
      }
      runsRef.current = next;
      return next;
    });
    setHydrated(true);
  }, []);

  // Clear completion notice when user returns to that agent on Workspace.
  useEffect(() => {
    if (pathname !== "/") return;
    const current = runsRef.current[activeAgent];
    if (current.completedNotice) {
      updateRun(activeAgent, prev => ({ ...prev, completedNotice: undefined }));
    }
  }, [pathname, activeAgent, updateRun]);

  const setActiveAgent = useCallback((agent: AgentId) => {
    activeAgentRef.current = agent;
    setActiveAgentState(agent);
    persistState(agent, persistedSessionsRef.current);
    if (pathnameRef.current === "/" && runsRef.current[agent].completedNotice) {
      updateRun(agent, prev => ({ ...prev, completedNotice: undefined }));
    }
  }, [persistState, updateRun]);

  const saveAgentSession = useCallback((agent: AgentId, session?: Session) => {
    const nextSessions = { ...persistedSessionsRef.current };
    const ref = toSessionRef(session);
    if (ref) nextSessions[agent] = ref;
    else delete nextSessions[agent];
    persistState(activeAgentRef.current, nextSessions);
  }, [persistState]);

  const selectSession = useCallback(async (agent: AgentId, session: Session) => {
    const current = runsRef.current[agent];
    if (current.sending || startingRef.current[agent]) {
      if (current.session?.id === session.id) return;
      updateRun(agent, prev => ({
        ...prev,
        lastError: { id: crypto.randomUUID(), message: "รอให้คำตอบรอบปัจจุบันของ Agent นี้เสร็จหรือกดหยุดก่อนเปลี่ยน Session" },
      }));
      return;
    }
    updateRun(agent, prev => ({ ...prev, loadingSession: true, lastError: undefined, completedNotice: undefined }));
    try {
      const r = await api<{ messages?: Message[]; data?: Message[] }>(`/api/hermes/api/sessions/${encodeURIComponent(session.id)}/messages?agent=${agent}`);
      const msgs = filterDisplayMessages(r.messages || r.data);
      loadedSessionRef.current[agent] = session.id;
      saveAgentSession(agent, session);
      updateRun(agent, prev => ({ ...prev, session, messages: msgs, loadingSession: false }));
    } catch (e) {
      updateRun(agent, prev => ({
        ...prev,
        loadingSession: false,
        lastError: { id: crypto.randomUUID(), message: (e as Error).message },
      }));
    }
  }, [saveAgentSession, updateRun]);

  const startNewChat = useCallback((agent: AgentId) => {
    if (runsRef.current[agent].sending || startingRef.current[agent]) return false;
    loadedSessionRef.current[agent] = "";
    saveAgentSession(agent, undefined);
    updateRun(agent, prev => ({
      ...emptyAgentChatState(agent),
      dirtyTick: prev.dirtyTick,
    }));
    return true;
  }, [saveAgentSession, updateRun]);

  const syncRestoredSession = useCallback(async (agent: AgentId, ready: boolean) => {
    if (!hydrated || !ready) return;
    const current = runsRef.current[agent];
    const saved = current.session;
    if (!saved?.id || current.sending || startingRef.current[agent] || restoreInflightRef.current[agent]) return;
    if (loadedSessionRef.current[agent] === saved.id) return;

    restoreInflightRef.current[agent] = true;
    updateRun(agent, prev => ({ ...prev, loadingSession: true }));
    try {
      const res = await fetch(`/api/hermes/api/sessions/${encodeURIComponent(saved.id)}/messages?agent=${agent}`, {
        headers: { "X-Axercise-Client": "workspace" },
        cache: "no-store",
      });
      if (res.status === 404) {
        // Persisted session was deleted externally — gracefully clear it.
        loadedSessionRef.current[agent] = "";
        saveAgentSession(agent, undefined);
        updateRun(agent, prev => prev.session?.id === saved.id ? { ...prev, session: undefined, messages: [], loadingSession: false } : { ...prev, loadingSession: false });
        return;
      }
      if (!res.ok) {
        updateRun(agent, prev => ({ ...prev, loadingSession: false }));
        return;
      }
      const data = await res.json() as { messages?: Message[]; data?: Message[] };
      const msgs = filterDisplayMessages(data.messages || data.data);
      loadedSessionRef.current[agent] = saved.id;
      updateRun(agent, prev => prev.session?.id === saved.id ? { ...prev, messages: msgs, loadingSession: false } : { ...prev, loadingSession: false });
    } catch {
      updateRun(agent, prev => ({ ...prev, loadingSession: false }));
    } finally {
      restoreInflightRef.current[agent] = false;
    }
  }, [hydrated, saveAgentSession, updateRun]);

  const refreshSessionMessages = useCallback(async (agent: AgentId, sessionId: string) => {
    const current = runsRef.current[agent];
    if (current.sending || startingRef.current[agent] || current.session?.id !== sessionId) return;
    try {
      const r = await api<{ messages?: Message[]; data?: Message[] }>(`/api/hermes/api/sessions/${encodeURIComponent(sessionId)}/messages?agent=${agent}`);
      if (runsRef.current[agent].sending || runsRef.current[agent].session?.id !== sessionId) return;
      const msgs = filterDisplayMessages(r.messages || r.data);
      loadedSessionRef.current[agent] = sessionId;
      updateRun(agent, prev => prev.session?.id === sessionId ? { ...prev, messages: msgs } : prev);
    } catch {}
  }, [updateRun]);

  const executePrompt = useCallback(async (agent: AgentId, item: QueuedPrompt) => {
    startingRef.current[agent] = true;
    const controller = new AbortController();
    abortRef.current[agent] = controller;
    const previousMessages = runsRef.current[agent].messages;
    const promptPreview = item.text.trim() || (item.images.length ? "วิเคราะห์ภาพ" : "ดูไฟล์ที่แนบ");

    updateRun(agent, prev => ({
      ...prev,
      sending: true,
      tool: "กำลังคิด",
      runId: "",
      activePrompt: promptPreview,
      startedAt: Date.now(),
      completedNotice: undefined,
      lastError: undefined,
    }));

    let answer = "";
    let activeSession = runsRef.current[agent].session;
    let shouldContinueQueue = false;

    try {
      if (!activeSession) {
        const created = await api<{ session: Session }>(`/api/hermes/api/sessions?agent=${agent}`, {
          method: "POST",
          body: JSON.stringify({
            title: `${item.text.slice(0, 55) || "วิเคราะห์ภาพ"} · ${new Date().toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`,
            source: "axercise",
          }),
        });
        activeSession = created.session;
        loadedSessionRef.current[agent] = activeSession.id;
        saveAgentSession(agent, activeSession);
        updateRun(agent, prev => ({ ...prev, session: activeSession }));
      } else {
        loadedSessionRef.current[agent] = activeSession.id;
        saveAgentSession(agent, activeSession);
      }

      const reference = item.files.length
        ? `\n\n${CHAT_ATTACHMENT_START}${JSON.stringify({ files: item.files.map(({ id, name }) => ({ id, name })) })}${CHAT_ATTACHMENT_END}`
        : "";
      const messageText = (item.text.trim() || (item.images.length ? "ช่วยวิเคราะห์ภาพนี้" : "ช่วยดูไฟล์ที่แนบนี้")) + reference;
      const content: Message["content"] = item.images.length
        ? [{ type: "text", text: messageText }, ...item.images.map(url => ({ type: "image_url", image_url: { url } }))]
        : messageText;
      const history: Message[] = [...previousMessages, { role: "user", content }];

      updateRun(agent, prev => ({ ...prev, messages: [...history, { role: "assistant", content: "" }] }));

      const response = await fetch(`/api/hermes/api/sessions/${encodeURIComponent(activeSession.id)}/chat/stream?agent=${agent}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Axercise-Client": "workspace" },
        body: JSON.stringify({
          message: content,
          provider: item.provider,
          model: item.model,
          ...(item.provider && item.model.trim() ? { require_model_lock: true } : {}),
          attachmentIds: item.files.map(file => file.id),
        }),
        signal: controller.signal,
      });

      await consumeSSE(response, (event, value) => {
        if (typeof value.run_id === "string") {
          updateRun(agent, prev => ({ ...prev, runId: value.run_id as string }));
        }
        if (event === "assistant.delta") {
          answer += String(value.delta || "");
          const latest = answer;
          updateRun(agent, prev => ({ ...prev, messages: [...history, { role: "assistant", content: latest }] }));
        }
        if (event === "assistant.completed" && typeof value.content === "string") {
          const failure = detectChatFailure(value.content);
          if (failure) throw new Error(failure);
          answer = value.content;
          const latest = answer;
          updateRun(agent, prev => ({ ...prev, messages: [...history, { role: "assistant", content: latest }] }));
        }
        if (event === "tool.started") {
          updateRun(agent, prev => ({ ...prev, tool: `กำลังใช้ ${value.tool_name || "เครื่องมือ"}` }));
        }
        if (event === "tool.completed") {
          const bump = /axercise|notion|calendar|tasks|notes|msteams|learning|library|briefing/i.test(String(value.tool_name || ""));
          updateRun(agent, prev => ({
            ...prev,
            tool: "กำลังเรียบเรียงคำตอบ",
            dirtyTick: bump ? prev.dirtyTick + 1 : prev.dirtyTick,
          }));
        }
        if (event === "run.failed" || event === "error") {
          throw new Error(extractStreamError(value));
        }
      });

      const away = pathnameRef.current !== "/" || activeAgentRef.current !== agent;
      const hasMore = !runsRef.current[agent].queuePaused && runsRef.current[agent].queue.length > 0;
      shouldContinueQueue = hasMore;

      if (item.provider && item.model.trim()) {
        void api("/api/ai/models/verify", {
          method: "POST",
          body: JSON.stringify({ action: "report", provider: item.provider, model: item.model.trim(), agent, outcome: "usable" }),
        }).catch(() => {});
      }
      updateRun(agent, prev => ({
        ...prev,
        sending: false,
        tool: "",
        runId: "",
        dirtyTick: prev.dirtyTick + 1,
        ...(!hasMore && away
          ? {
              completedNotice: {
                id: crypto.randomUUID(),
                finishedAt: Date.now(),
                preview: (answer.trim() || "ตอบกลับเรียบร้อยแล้ว").replace(/\s+/g, " ").slice(0, 140),
                sessionId: activeSession?.id,
              },
            }
          : {}),
      }));
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      const errMsg = (e as Error).message || "ส่งข้อความไม่สำเร็จ";
      if (!aborted && item.provider && item.model.trim()) {
        void api("/api/ai/models/verify", {
          method: "POST",
          body: JSON.stringify({ action: "report", provider: item.provider, model: item.model.trim(), agent, errorMessage: errMsg }),
        }).catch(() => {});
      }
      updateRun(agent, prev => ({
        ...prev,
        sending: false,
        tool: "",
        runId: "",
        messages: answer ? prev.messages : previousMessages,
        queuePaused: prev.queue.length > 0 ? true : prev.queuePaused,
        ...(aborted
          ? {}
          : { lastError: { id: crypto.randomUUID(), message: errMsg }, dirtyTick: prev.dirtyTick + 1 }),
      }));
    } finally {
      abortRef.current[agent] = null;
      startingRef.current[agent] = false;
    }

    if (shouldContinueQueue) {
      const latest = runsRef.current[agent];
      if (!latest.queuePaused && latest.queue.length > 0) {
        const { next, rest } = dequeuePrompt(latest.queue);
        if (next) {
          updateRun(agent, prev => ({ ...prev, queue: rest }));
          queueMicrotask(() => { void executePrompt(agent, next); });
        }
      }
    }
  }, [saveAgentSession, updateRun]);

  const submitPrompt = useCallback(async (agent: AgentId, input: SubmitPromptInput): Promise<{ status: "started" | "queued" | "full" }> => {
    const item: QueuedPrompt = {
      id: crypto.randomUUID(),
      text: input.text,
      images: [...input.images],
      files: [...input.files],
      provider: input.provider,
      model: input.model,
      createdAt: Date.now(),
    };
    const current = runsRef.current[agent];
    if (current.sending || startingRef.current[agent]) {
      if (current.queue.length >= 25) return { status: "full" };
      updateRun(agent, prev => ({ ...prev, queue: enqueuePrompt(prev.queue, item), queuePaused: false }));
      return { status: "queued" };
    }
    void executePrompt(agent, item);
    return { status: "started" };
  }, [executePrompt, updateRun]);

  const stopRun = useCallback(async (agent: AgentId) => {
    const current = runsRef.current[agent];
    if (!current.sending && !startingRef.current[agent]) {
      return { ok: false, message: "ไม่มีงานที่กำลังรันอยู่" };
    }
    if (current.queue.length > 0) {
      updateRun(agent, prev => ({ ...prev, queuePaused: true }));
    }
    try {
      if (current.runId) {
        await api(`/api/hermes/v1/runs/${encodeURIComponent(current.runId)}/stop?agent=${agent}`, { method: "POST", body: "{}" });
      }
      abortRef.current[agent]?.abort();
      return { ok: true, message: "ส่งคำขอหยุดให้ Agent แล้ว" };
    } catch (e) {
      abortRef.current[agent]?.abort();
      return { ok: false, message: (e as Error).message };
    }
  }, [updateRun]);

  const resumeQueue = useCallback((agent: AgentId) => {
    const current = runsRef.current[agent];
    if (current.sending || startingRef.current[agent] || !current.queue.length) return;
    const { next, rest } = dequeuePrompt(current.queue);
    if (!next) return;
    updateRun(agent, prev => ({ ...prev, queue: rest, queuePaused: false }));
    void executePrompt(agent, next);
  }, [executePrompt, updateRun]);

  const removeQueued = useCallback((agent: AgentId, id: string) => {
    updateRun(agent, prev => {
      const queue = removeQueuedPrompt(prev.queue, id);
      return { ...prev, queue, queuePaused: queue.length ? prev.queuePaused : false };
    });
  }, [updateRun]);

  const clearQueue = useCallback((agent: AgentId) => {
    updateRun(agent, prev => ({ ...prev, queue: [], queuePaused: false }));
  }, [updateRun]);

  const dismissCompleted = useCallback((agent: AgentId) => {
    updateRun(agent, prev => ({ ...prev, completedNotice: undefined }));
  }, [updateRun]);

  const clearError = useCallback((agent: AgentId) => {
    updateRun(agent, prev => ({ ...prev, lastError: undefined }));
  }, [updateRun]);

  const focusAgentChat = useCallback((agent: AgentId) => {
    setActiveAgent(agent);
    updateRun(agent, prev => ({ ...prev, completedNotice: undefined }));
    if (pathnameRef.current !== "/") {
      router.push("/");
    }
  }, [router, setActiveAgent, updateRun]);

  return (
    <ChatRuntimeContext.Provider
      value={{
        hydrated,
        activeAgent,
        runs,
        setActiveAgent,
        selectSession,
        startNewChat,
        syncRestoredSession,
        refreshSessionMessages,
        submitPrompt,
        stopRun,
        resumeQueue,
        removeQueued,
        clearQueue,
        dismissCompleted,
        clearError,
        focusAgentChat,
      }}
    >
      {children}
    </ChatRuntimeContext.Provider>
  );
}

export function useChatRuntime() {
  const ctx = useContext(ChatRuntimeContext);
  if (!ctx) throw new Error("useChatRuntime must be used inside ChatRuntimeProvider");
  return ctx;
}
