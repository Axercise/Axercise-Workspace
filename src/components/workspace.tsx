"use client";
/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { AppMenu } from "./app-menu";
import { useCallback, useEffect, useRef, useState } from "react";
import { ContextMenu } from "radix-ui";
import { ArrowUp, ArrowUpRight, Brain, BookOpen, Bookmark, CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight, Code2, Coffee, FileCode2, FileText, Gauge, ListOrdered, ListTodo, Loader2, Maximize2, Menu, MessageSquare, MoreHorizontal, Paperclip, Play, Plus, Search, Settings2, Sparkles, Square, Trash2, Upload, UserRound, X, Briefcase, PanelLeftClose, Save, WifiOff } from "lucide-react";
import { AGENTS, type AgentId, type CalendarEvent, type Draft, type Message, type ModelOption, type Note, type PublicSettings, type Session, type Task } from "@/lib/types";
import { AGENT_PROFILE_FILES, type AgentProfileFileKind } from "@/lib/agent-files";
import { extractDroppedFiles, hasDraggedFiles } from "@/lib/chat-drop";
import { api } from "@/lib/client";
import { QUADRANTS, quadrant, todayBangkok } from "@/lib/utils";
import { readDrafts, writeDrafts } from "@/lib/drafts";
import { AI_PROVIDERS, isOpenRouterFreeModel, preferredModelForProvider, type AIModelCatalog } from "@/lib/ai";
import { hasConfiguredAiProvider, statusPollIntervalMs } from "@/lib/workspace-status";
import { chatLibraryFiles, libraryFileUrl, withoutLibraryContext, type LibraryAsset } from "@/lib/library";
import { useChatRuntime } from "./chat-runtime";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { Settings, type SettingsTab } from "./settings";
import { TaskEditor, EventEditor } from "./editors";
import { TaskMatrix } from "./task-matrix";
import { CalendarOverview } from "./calendar-overview";
import { isCalendarDay, shiftDate, startOfWeek } from "@/lib/calendar-view";
import { taskCalendarDay } from "@/lib/task-calendar";
import { useWorkspaceLayout, WorkspaceResizeHandle } from "./workspace-resize";
import { AgentSoulModal } from "./agent-soul-modal";
import { openUsageCenter } from "./usage-center";
import { ModelPicker } from "./model-picker";

type Status = { agents: (typeof AGENTS[number] & { ready: boolean })[]; settings: PublicSettings };
const ICONS = { hermes: Sparkles, secretary: Briefcase, developer: Code2 };
const PROFILE_FILE_ICONS = { soul: FileCode2, memory: Brain, user: UserRound };
const SOURCE_LABEL: Record<string, string> = { discord: "Discord", axercise: "Workspace", api_server: "Workspace", cli: "Terminal" };
function textContent(content: Message["content"]) { if (typeof content === "string") return content; return content.filter(p => p.type === "text" || p.type === "input_text").map(p => p.text as string || "").join("\n"); }
function MessageBody({ content }: { content: Message["content"] }) {
  const raw = textContent(content), files = chatLibraryFiles(raw);
  return <>{withoutLibraryContext(raw).split(/```/g).map((part, i) => i % 2 ? <pre key={i}><code>{part.replace(/^\w*\n/, "")}</code></pre> : <div className="message-text" key={i}>{part}</div>)}{Array.isArray(content) && content.filter(p => p.type === "image_url" || p.type === "input_image").map((p, i) => { const raw = p.image_url; const src = typeof raw === "string" ? raw : (raw as { url?: string })?.url; return src && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(src) ? <img className="message-image" key={i} src={src} alt="ภาพที่แนบ" /> : null; })}{!!files.length && <div className="chat-saved-files">{files.map(file => <a href={libraryFileUrl(file.id, true)} key={file.id}><Paperclip size={13} />{file.name}</a>)}</div>}</>;
}
function dayLabel(date: string) { return new Date(`${date}T12:00:00+07:00`).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" }); }
function clock(iso: string) { return new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }); }
export function Workspace() {
  const panelLayout = useWorkspaceLayout();
  const {
    hydrated: chatHydrated,
    activeAgent: agent,
    runs,
    setActiveAgent: setAgent,
    selectSession,
    startNewChat,
    syncRestoredSession,
    refreshSessionMessages,
    submitPrompt,
    stopRun,
    resumeQueue,
    removeQueued,
    clearQueue,
    clearError,
  } = useChatRuntime();
  const activeRun = runs[agent];
  const { session, messages, sending, tool, loadingSession: loadingChat, queue, queuePaused, dirtyTick, lastError } = activeRun;
  const [status, setStatus] = useState<Status>(), [settingsOpen, setSettingsOpen] = useState(false), [brainOpen, setBrainOpen] = useState(false), [tasksOpen, setTasksOpen] = useState(false), [sidebarOpen, setSidebarOpen] = useState(false), [rightTab, setRightTab] = useState<"calendar" | "tasks" | null>(null);
  const [soulModal, setSoulModal] = useState<{ agent: AgentId; kind: AgentProfileFileKind } | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]), [search, setSearch] = useState(""), [allSources, setAllSources] = useState(false);
  const [input, setInput] = useState(""), [images, setImages] = useState<string[]>([]), [toast, setToast] = useState("");
  const [chatFiles, setChatFiles] = useState<LibraryAsset[]>([]), [attaching, setAttaching] = useState(false);
  const [chatDragging, setChatDragging] = useState(false);
  const chatDragDepth = useRef(0);
  const [provider, setProvider] = useState("openrouter"), [model, setModel] = useState("openrouter/free"), [models, setModels] = useState<ModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false), [excludedByProvider, setExcludedByProvider] = useState<Record<string, number>>({});
  const [modelsRevision, setModelsRevision] = useState(0);
  const [togglingFreeOnly, setTogglingFreeOnly] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewDay, setOverviewDay] = useState("");
  const [calendarRevision, setCalendarRevision] = useState(0);
  const [editorDay, setEditorDay] = useState("");
  const [taskDay, setTaskDay] = useState("");
  const [calendarSpan, setCalendarSpan] = useState<1 | 7>(1);
  const [tasks, setTasks] = useState<Task[]>([]), [notes, setNotes] = useState<Note[]>([]), [events, setEvents] = useState<CalendarEvent[]>([]), [tasksError, setTasksError] = useState(""), [notesError, setNotesError] = useState(""), [calendarError, setCalendarError] = useState(""), [date, setDate] = useState(""), [filter, setFilter] = useState(-1);
  const [taskEditor, setTaskEditor] = useState(false), [taskValue, setTaskValue] = useState<Task>(), [eventEditor, setEventEditor] = useState(false), [eventValue, setEventValue] = useState<CalendarEvent>();
  const [noteText, setNoteText] = useState(""), [noteBusy, setNoteBusy] = useState(false), [drafts, setDrafts] = useState<Draft[]>([]), [draftsLoaded, setDraftsLoaded] = useState(false), [draftBusy, setDraftBusy] = useState("");
  const scheduledLink = useRef(false);
  const calendarPanel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null), fileInput = useRef<HTMLInputElement>(null), agentRef = useRef(agent), statusInit = useRef(false), sessionRef = useRef<Session | undefined>(undefined), composer = useRef<HTMLTextAreaElement>(null);
  const dateRef = useRef(date), calendarSpanRef = useRef(calendarSpan), providerRef = useRef(provider);
  agentRef.current = agent; sessionRef.current = session; dateRef.current = date; calendarSpanRef.current = calendarSpan; providerRef.current = provider;
  const statusRef = useRef<Status | undefined>(undefined);
  const statusInflight = useRef<Promise<void> | null>(null);
  const taskRevision = useRef(0);
  const notify = useCallback((message: string) => setToast(message), []);
  const refreshStatus = useCallback(() => {
    if (statusInflight.current) return statusInflight.current;
    const pending = (async () => {
      try {
        const s = await api<Status>("/api/status");
        const previous = statusRef.current?.settings;
        statusRef.current = s;
        setStatus(s);
        if (!statusInit.current || (previous && (previous.defaultProvider !== s.settings.defaultProvider || previous.defaultModel !== s.settings.defaultModel))) {
          setProvider(s.settings.defaultProvider);
          setModel(s.settings.defaultModel);
          statusInit.current = true;
        }
      } catch (e) { notify((e as Error).message); }
    })().finally(() => { statusInflight.current = null; });
    statusInflight.current = pending;
    return pending;
  }, [notify]);
  const refreshTasks = useCallback(async () => { if (!statusRef.current?.settings.notion.tasksReady) { setTasksError("เชื่อม Notion เพื่อเริ่มเก็บงาน"); return; } try { const revision = taskRevision.current; const rows = await api<Task[]>("/api/notion?kind=tasks"); if (revision === taskRevision.current) { setTasks(rows); setTasksError(""); } } catch (e) { setTasksError((e as Error).message); } }, []);
  const refreshNotes = useCallback(async () => { if (!statusRef.current?.settings.notion.notesReady) { setNotesError("เชื่อม Notion เพื่อเริ่มเก็บไอเดีย"); return; } try { setNotes(await api<Note[]>("/api/notion?kind=notes")); setNotesError(""); } catch (e) { setNotesError((e as Error).message); } }, []);
  const refreshCalendar = useCallback(async () => { const currentDate = dateRef.current; if (!currentDate) return; if (!statusRef.current?.settings.google.connected) { setCalendarError("เชื่อม Google Calendar เพื่อดูตารางของคุณ"); return; } try { setEvents(await api<CalendarEvent[]>(`/api/calendar?date=${currentDate}&days=${calendarSpanRef.current}`)); setCalendarError(""); } catch (e) { setCalendarError((e as Error).message); } }, []);
  const refreshSessions = useCallback(async (id: AgentId) => { if (!statusRef.current?.agents.find(a => a.id === id)?.ready) return; try { const r = await api<{ sessions?: Session[]; data?: Session[] }>(`/api/hermes/api/sessions?agent=${id}&limit=100`); if (agentRef.current === id) setSessions(r.sessions || r.data || []); } catch { if (agentRef.current === id) setSessions([]); } }, []);
  const refreshAll = useCallback(() => { void refreshStatus().then(() => { void refreshTasks(); void refreshNotes(); void refreshCalendar(); void refreshSessions(agentRef.current); }); }, [refreshStatus, refreshTasks, refreshNotes, refreshCalendar, refreshSessions]);
  useEffect(() => { const linkedDate = new URLSearchParams(location.search).get("date"); setDate(linkedDate && isCalendarDay(linkedDate) ? linkedDate : todayBangkok()); if (new URLSearchParams(location.search).get("tasks") === "drafts") setTasksOpen(true); const panel = new URLSearchParams(location.search).get("panel"); if (panel === "brain") setBrainOpen(true); if (panel === "settings") { const section = new URLSearchParams(location.search).get("section"); setSettingsTab(section === "calendar" ? "Calendar" : section === "msteams" ? "MS Teams" : undefined); setSettingsOpen(true); } if (panel === "tasks") setTasksOpen(true); if (panel === "calendar") { setRightTab("calendar"); requestAnimationFrame(() => calendarPanel.current?.focus({ preventScroll: true })); } try { setDrafts(readDrafts(localStorage)); const savedText = localStorage.getItem("axercise-brain-draft") || ""; setNoteText(savedText); } catch {} setDraftsLoaded(true); }, []);
  useEffect(() => { if (draftsLoaded) { try { localStorage.setItem("axercise-brain-draft", noteText); } catch { notify("พื้นที่ฉบับร่างเต็ม กรุณาคัดลอกข้อความเก็บไว้ก่อน"); } } }, [noteText, draftsLoaded, notify]);
  useEffect(() => { refreshAll(); const timer = setInterval(refreshAll, 30000); const focus = () => refreshAll(); window.addEventListener("focus", focus); return () => { clearInterval(timer); window.removeEventListener("focus", focus); }; }, [refreshAll]);
  useEffect(() => { if (statusRef.current && date) void refreshCalendar(); }, [date, calendarSpan, refreshCalendar]);
  useEffect(() => { setInput(""); setImages([]); setChatFiles([]); setSessions([]); setModels([]); chatDragDepth.current = 0; setChatDragging(false); }, [agent]);
  const modalOpen = brainOpen || tasksOpen || settingsOpen || overviewOpen || taskEditor || eventEditor || !!soulModal;
  useEffect(() => {
    if (!chatDragging) return;
    const clear = () => { chatDragDepth.current = 0; setChatDragging(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") clear(); };
    if (modalOpen) { clear(); return; }
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("keydown", onKey);
    };
  }, [chatDragging, modalOpen]);
  useEffect(() => { if (!toast) return; const timeout = setTimeout(() => setToast(""), 9000); return () => clearTimeout(timeout); }, [toast]);
  useEffect(() => { if (!sidebarOpen && !rightTab) return; const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector('[role="dialog"][data-state="open"]')) { setSidebarOpen(false); setRightTab(null); } }; document.addEventListener("keydown", onKey); return () => document.removeEventListener("keydown", onKey); }, [sidebarOpen, rightTab]);
  useEffect(() => { scroller.current?.scrollTo({ top: messages.length ? scroller.current.scrollHeight : 0, behavior: sending ? "instant" : "smooth" }); }, [messages, sending]);
  useEffect(() => { const handler = (e: KeyboardEvent) => { if (e.target instanceof Element && e.target.closest(".code-session-window, .code-afk")) return; if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); setBrainOpen(v => !v); } }; document.addEventListener("keydown", handler); const q = new URLSearchParams(window.location.search); const connected = q.get("connected"), connError = q.get("connection_error"); if (connected === "msteams") notify("เชื่อม Microsoft Teams แล้ว · Hermes MCP และระบบแจ้งเตือนรายวิชาพร้อมทำงาน"); else if (connected) notify("เชื่อม Google Calendar แล้ว"); if (connError === "msteams") { notify("เชื่อม Microsoft Teams ไม่สำเร็จ กรุณาตรวจ Client ID, Redirect URI หรือใช้ Teams Workflows Webhook"); setSettingsTab("MS Teams"); setSettingsOpen(true); } else if (connError) { notify("เชื่อม Google ไม่สำเร็จ กรุณาตรวจ Client ID, redirect URI และบัญชี Test user"); setSettingsTab("Calendar"); setSettingsOpen(true); } if (q.has("connected") || q.has("connection_error")) history.replaceState({}, "", "/"); return () => document.removeEventListener("keydown", handler); }, [notify]);
  useEffect(() => { if (scheduledLink.current) return; const q = new URLSearchParams(location.search), task = tasks.find(t => t.id === q.get("task")), event = events.find(e => e.id === q.get("event")); if (task) { setTaskValue(task); setTaskEditor(true); scheduledLink.current = true; } else if (event) { if (event.task) { const linked = tasks.find(t => t.id === event.task!.id); if (!linked) return; setTaskValue(linked); setTaskEditor(true); } else { setEventValue(event); setEventEditor(true); } scheduledLink.current = true; } }, [tasks, events]);
  const current = AGENTS.find(a => a.id === agent)!, AgentIcon = ICONS[agent], ready = !!status?.agents.find(a => a.id === agent)?.ready;
  const openrouterFreeOnly = !!status?.settings.aiProviders?.find(row => row.id === "openrouter")?.freeOnly;
  const aiConfigured = hasConfiguredAiProvider(status?.settings);
  const statusPollMs = statusPollIntervalMs(status?.agents, agent, aiConfigured);
  useEffect(() => {
    if (statusPollMs === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!active || document.hidden) return;
      timer = setTimeout(() => {
        void refreshStatus().finally(() => { if (active) schedule(); });
      }, statusPollMs);
    };
    const onVisibility = () => {
      if (timer) { clearTimeout(timer); timer = undefined; }
      if (!document.hidden && active) void refreshStatus().finally(() => { if (active) schedule(); });
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [statusPollMs, refreshStatus]);
  useEffect(() => { if (ready) { void refreshSessions(agent); void syncRestoredSession(agent, ready); } }, [agent, ready, chatHydrated, session?.id, refreshSessions, syncRestoredSession]);
  useEffect(() => { if (dirtyTick > 0) { void refreshSessions(agent); refreshAll(); } }, [dirtyTick, agent, refreshSessions, refreshAll]);
  useEffect(() => { if (!lastError) return; notify(lastError.message); if (/limit:\s*0|404|402|403|Interactions API|ไม่มีโควตา|ปิดใช้งาน/i.test(lastError.message)) setModelsRevision(v => v + 1); clearError(agent); }, [lastError, agent, notify, clearError]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    setModelsLoading(true);
    api<AIModelCatalog>(`/api/ai/models?agent=${agent}&usable=1`).then(r => {
      if (!active) return;
      setModels(r.models);
      setExcludedByProvider(prev => ({ ...prev, __all__: r.excludedCount || 0 }));
      setModel(prev => {
        const nextProvider = providerRef.current;
        const providerList = r.models.filter(m => m.provider === nextProvider);
        const freeOnly = nextProvider === "openrouter" && !!statusRef.current?.settings.aiProviders?.find(row => row.id === "openrouter")?.freeOnly;
        if (prev.trim() && providerList.some(m => m.id === prev) && (!freeOnly || isOpenRouterFreeModel(prev))) return prev;
        if (providerList.length > 0) return preferredModelForProvider(nextProvider, statusRef.current?.settings.aiProviders, providerList, statusRef.current?.settings.defaultProvider, statusRef.current?.settings.defaultModel) || providerList[0].id;
        return prev;
      });
    }).catch(() => {}).finally(() => { if (active) setModelsLoading(false); });
    return () => { active = false; };
  }, [agent, ready, modelsRevision]);
  const refreshActiveProviderModels = useCallback(async () => {
    if (!ready || !providerRef.current) return;
    const selectedProvider = providerRef.current;
    setModelsLoading(true);
    try {
      const r = await api<AIModelCatalog>(`/api/ai/models?provider=${encodeURIComponent(selectedProvider)}&agent=${agent}&usable=1&refresh=1`);
      setModels(old => [...old.filter(m => m.provider !== selectedProvider), ...r.models]);
      setExcludedByProvider(prev => ({ ...prev, [selectedProvider]: r.excludedCount || 0 }));
      setModel(prev => {
        if (prev && r.models.some(m => m.id === prev)) return prev;
        return preferredModelForProvider(selectedProvider, statusRef.current?.settings.aiProviders, r.models, statusRef.current?.settings.defaultProvider, statusRef.current?.settings.defaultModel) || r.models[0]?.id || "";
      });
      notify(`ตรวจโมเดลที่ใช้ได้จริงของ ${AI_PROVIDERS.find(p => p.id === selectedProvider)?.label || selectedProvider} แล้ว (${r.models.length} โมเดล)`);
    } catch (e) { notify((e as Error).message); }
    finally { setModelsLoading(false); }
  }, [agent, ready, notify]);
  useEffect(() => { if (!session || session.source !== "discord" || sending) return; const selected = session.id, id = agent; const timer = setInterval(() => { void refreshSessionMessages(id, selected); }, 5000); return () => clearInterval(timer); }, [session, agent, sending, refreshSessionMessages]);
  function persistDrafts(next: Draft[]) { try { writeDrafts(localStorage, next); setDrafts(next); return true; } catch { notify("เก็บฉบับร่างไม่สำเร็จ พื้นที่ browser อาจเต็ม"); return false; } }
  function addDraft(d: Draft) { if (persistDrafts([d, ...drafts])) { notify("เก็บฉบับร่างในเครื่องแล้ว"); setTaskEditor(false); } }
  async function submitDraft(d: Draft) { setDraftBusy(d.id); try { await api(`/api/notion?kind=${d.kind === "task" ? "tasks" : "notes"}`, { method: "POST", body: JSON.stringify(d.kind === "task" ? { title: d.title, details: d.content, deadline: d.deadline || "", important: d.important, urgent: d.urgent, status: "Todo", calendarEnabled: d.calendarEnabled } : { title: d.title, content: d.content, tags: [] }) }); persistDrafts(drafts.filter(v => v.id !== d.id)); refreshAll(); notify("ส่งฉบับร่างเข้า Notion แล้ว"); } catch (e) { notify((e as Error).message); } finally { setDraftBusy(""); } }
  async function loadSession(s: Session) { setSidebarOpen(false); await selectSession(agent, s); }
  async function send(text = input) {
    if (attaching || loadingChat || !ready || !model.trim() || (!text.trim() && !images.length && !chatFiles.length)) return;
    const attached = [...images], attachedFiles = [...chatFiles];
    setInput(""); setImages([]); setChatFiles([]);
    const result = await submitPrompt(agent, { text, images: attached, files: attachedFiles, provider, model });
    if (result.status === "full") {
      setInput(prev => prev || text);
      if (attached.length) setImages(attached);
      if (attachedFiles.length) setChatFiles(attachedFiles);
      notify("คิวรอส่งเต็มแล้ว (สูงสุด 25 รายการ)");
    }
  }
  async function toggleOpenRouterFreeOnly() {
    if (togglingFreeOnly || sending) return;
    const next = !openrouterFreeOnly;
    setTogglingFreeOnly(true);
    try {
      await api("/api/ai/providers", { method: "POST", body: JSON.stringify({ action: "save", provider: "openrouter", freeOnly: next }) });
      await refreshStatus();
      setModelsRevision(value => value + 1);
      if (next && provider === "openrouter" && (!model.trim() || !isOpenRouterFreeModel(model))) setModel("openrouter/free");
      notify(next ? "เปิดโหมด OpenRouter เฉพาะโมเดล :free แล้ว" : "ปิดโหมดเฉพาะฟรีแล้ว แสดงโมเดล OpenRouter ทั้งหมด");
    } catch (e) { notify((e as Error).message); }
    finally { setTogglingFreeOnly(false); }
  }
  async function stop() { const res = await stopRun(agent); notify(res.message); }
  async function attach(files: FileList | File[]) {
    if (attaching) return; setAttaching(true); const added: string[] = [], fileIds = new Set(chatFiles.map(f => f.id));
    try { for (const file of Array.from(files)) {
      if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
        if (images.length + added.length >= 2) { notify("แชทแนบภาพได้ไม่เกิน 2 ภาพต่อข้อความ ใช้คลังบันทึกเพื่อเก็บหลายไฟล์พร้อมกัน"); continue; }
        if (file.size > 4 * 1024 * 1024) { notify("ภาพในแชทต้องไม่เกิน 4 MB เก็บภาพขนาดใหญ่ได้จากคลังบันทึก"); continue; }
        const result = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); }).catch(() => ""); if (result) added.push(result);
      } else {
        if (fileIds.size >= 12) { notify("แนบไฟล์ได้ไม่เกิน 12 ไฟล์ต่อข้อความ"); continue; }
        if (!file.size) { notify("ไม่รองรับไฟล์ว่าง (0 ไบต์)"); continue; }
        if (file.size > 50 * 1024 * 1024) { notify("ไฟล์แนบต้องมีขนาดไม่เกิน 50 MB"); continue; }
        try { const form = new FormData(); form.set("file", file); const response = await fetch("/api/library/files", { method: "POST", headers: { "X-Axercise-Client": "workspace" }, body: form }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "แนบไฟล์ไม่สำเร็จ"); fileIds.add(data.id); setChatFiles(old => old.some(f => f.id === data.id) ? old : [...old, data]); }
        catch (e) { notify((e as Error).message); }
      }
    } setImages(old => [...old, ...added].slice(0, 2)); } finally { setAttaching(false); }
  }
  async function captureNote() { if (!noteText.trim()) return; setNoteBusy(true); try { await api("/api/notion?kind=notes", { method: "POST", body: JSON.stringify({ title: noteText.trim().slice(0, 80), content: noteText.trim(), tags: [] }) }); setNoteText(""); void refreshNotes(); notify("เก็บไอเดียเข้า Notion แล้ว"); } catch (e) { notify((e as Error).message); } finally { setNoteBusy(false); } }
  const [linkedTaskOpened, setLinkedTaskOpened] = useState(false);
  useEffect(() => { if (linkedTaskOpened) return; const id = new URLSearchParams(window.location.search).get("task"), task = tasks.find(t => t.id === id); if (task) { setTaskValue(task); setTaskEditor(true); setLinkedTaskOpened(true); } }, [tasks, linkedTaskOpened]);
  function openTask(task?: Task, initialDay = "") { setTaskDay(initialDay); setTaskValue(task); setTaskEditor(true); }
  const [linkedEventOpened, setLinkedEventOpened] = useState(false);
  useEffect(() => { if (linkedEventOpened) return; const id = new URLSearchParams(window.location.search).get("event"), event = events.find(e => e.id === id); if (event && (!event.task || tasks.some(t => t.id === event.task!.id))) { openEvent(event); setLinkedEventOpened(true); } }, [events, tasks, linkedEventOpened]);
  function openEvent(event?: CalendarEvent, initialDay = date) { if (event?.task) { const task = tasks.find(t => t.id === event.task!.id); if (task) openTask(task); else notify("กำลังโหลดงานต้นทาง ลองเปิดจาก To-do อีกครั้ง"); return; } setEditorDay(initialDay); setEventValue(event); setEventEditor(true); }
  function openCalendarSettings() { setOverviewOpen(false); setSettingsTab("Calendar"); setSettingsOpen(true); }
  function showCalendarWeek() { setCalendarSpan(7); if (window.matchMedia("(min-width: 981px)").matches && (calendarPanel.current?.getBoundingClientRect().height || 0) < 620) panelLayout.resize("calendar", 620); }
  const visibleTasks = tasks.filter(t => t.status !== "Done"), completed = tasks.filter(t => t.status === "Done").length, activeTasks = filter < 0 ? visibleTasks : visibleTasks.filter(t => quadrant(t) === filter);
  const visibleSessions = sessions.filter(s => (allSources || s.source !== "discord") && (s.title || s.id).toLowerCase().includes(search.toLowerCase()));
  const weekStart = date ? startOfWeek(date) : "";
  const taskRows = (list: Task[]) => list.map(t => <div className="task-row" key={t.id}><button className={`task-check ${t.status === "Done" ? "checked" : ""}`} role="checkbox" aria-checked={t.status === "Done"} aria-label={`ทำเครื่องหมาย ${t.title} ${t.status === "Done" ? "ยังไม่เสร็จ" : "เสร็จแล้ว"}`} onClick={async () => { try { await api(`/api/notion?kind=tasks&id=${t.id}`, { method: "PATCH", body: JSON.stringify({ ...t, status: t.status === "Done" ? "Todo" : "Done" }) }); refreshAll(); } catch (e) { notify((e as Error).message); } }}>{t.status === "Done" && <Check size={12} aria-hidden="true" />}</button><button className="task-copy" onClick={() => openTask(t)}><span>{t.title}</span>{t.calendar && (t.calendar.enabled || t.calendar.state === "error" || t.calendar.state === "pending") && <small className={`task-calendar-label ${t.calendar.error ? "has-error" : ""}`}><CalendarDays size={12} aria-hidden="true" />{t.calendar.state === "synced" ? "อยู่ใน Calendar" : t.calendar.error ? "Calendar รอลองใหม่" : t.calendar.state === "paused" ? "Calendar รอวันที่" : "กำลังเชื่อม Calendar"}</small>}{t.learning && <small className="task-course-label">การบ้าน · {t.learning.courseCode || t.learning.courseTitle}</small>}<small><span className={`priority-dot ${QUADRANTS[quadrant(t)].color}`} aria-hidden="true" />{QUADRANTS[quadrant(t)].name}{t.deadline && <time className={t.deadline.slice(0, 10) < todayBangkok() ? "overdue" : ""}>{new Date(t.deadline).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}</time>}</small></button><button className="task-more icon-button" aria-label={`รายละเอียด ${t.title}`} onClick={() => openTask(t)}><MoreHorizontal size={15} aria-hidden="true" /></button></div>);
  return <div className="workspace-shell" style={panelLayout.style}>
    <a className="skip-link" href="#main-content">ข้ามไปยังเนื้อหาหลัก</a>
    {sidebarOpen && <button className="mobile-scrim" aria-label="ปิดเมนู" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? "mobile-open" : ""}`}><div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><span>axercise<span className="brand-period">.</span></span><button className="icon-button mobile-only" aria-label="ปิดเมนู" onClick={() => setSidebarOpen(false)}><PanelLeftClose size={17} aria-hidden="true" /></button></div><div className="workspace-caption">YOUR PERSONAL WORKSPACE</div>
      <button className="new-chat" disabled={sending || attaching} onClick={() => { if (startNewChat(agent)) { setInput(""); setImages([]); setChatFiles([]); setSidebarOpen(false); composer.current?.focus(); } }}><Plus size={17} aria-hidden="true" /><span>เริ่มบทสนทนาใหม่</span><kbd aria-hidden="true">↵</kbd></button>
      <div className="sidebar-section-title">YOUR AGENTS<span>03</span></div><nav className="agent-list" aria-label="เลือก Agent">{AGENTS.map(a => { const Icon = ICONS[a.id], online = !!status?.agents.find(v => v.id === a.id)?.ready, working = runs[a.id].sending, queuedCount = runs[a.id].queue.length; return <ContextMenu.Root key={a.id}><ContextMenu.Trigger asChild><button disabled={attaching} aria-pressed={agent === a.id} title="คลิกซ้ายเพื่อคุย · คลิกขวาเพื่อแก้ไข SOUL.md และ MEMORY.md" className={`agent-button ${agent === a.id ? "selected" : ""}`} onClick={() => { setAgent(a.id); setSidebarOpen(false); }}><span className={`agent-avatar ${a.id}`} aria-hidden="true"><Icon size={17} strokeWidth={1.6} /></span><span><strong>{a.name}</strong><small>{working ? (queuedCount ? `กำลังทำงาน · +${queuedCount} คิว` : "กำลังทำงาน…") : a.role}</small><span className="sr-only"> · {online ? "พร้อมทำงาน" : "รอเชื่อมต่อ"}</span></span>{working ? <Loader2 size={13} className="spin agent-working-spin" aria-hidden="true" /> : <span className={`status-dot ${online ? "online" : ""}`} aria-hidden="true" />}</button></ContextMenu.Trigger><ContextMenu.Portal><ContextMenu.Content className="agent-context-menu" data-agent={a.id}><div className="agent-context-header"><span className={`agent-context-avatar ${a.id}`} aria-hidden="true"><Icon size={15} strokeWidth={1.7} /></span><div className="agent-context-title"><strong>{a.name}</strong><small>axercise-{a.id}</small></div></div><ContextMenu.Separator className="agent-context-separator" /><ContextMenu.Group>{AGENT_PROFILE_FILES.map(file => { const FileIcon = PROFILE_FILE_ICONS[file.kind]; return <ContextMenu.Item key={file.kind} className="agent-context-item" onSelect={() => { setSidebarOpen(false); setSoulModal({ agent: a.id, kind: file.kind }); }}><span className="agent-context-item-icon" aria-hidden="true"><FileIcon size={14} /></span><span className="agent-context-item-copy"><strong>{file.filename}</strong><small>{file.subtitle}</small></span></ContextMenu.Item>; })}</ContextMenu.Group></ContextMenu.Content></ContextMenu.Portal></ContextMenu.Root>; })}</nav>
      <div className="sidebar-section-title session-heading">CONVERSATIONS<button className="icon-button" aria-label="โหลดบทสนทนาใหม่" onClick={() => refreshSessions(agent)}><MessageSquare size={13} aria-hidden="true" /></button></div><div className="session-search"><Search size={13} aria-hidden="true" /><input aria-label="ค้นหาบทสนทนา" placeholder="ค้นหาบทสนทนา" value={search} onChange={e => setSearch(e.target.value)} /></div><button className={`source-toggle ${allSources ? "active" : ""}`} role="switch" aria-checked={allSources} onClick={() => setAllSources(v => !v)}><span className="tiny-toggle" aria-hidden="true" />รวม Session จาก Discord</button><div className="session-list">{visibleSessions.length ? visibleSessions.map(s => <button aria-current={session?.id === s.id ? "true" : undefined} className={`session-button ${session?.id === s.id ? "selected" : ""}`} key={s.id} disabled={loadingChat} onClick={() => loadSession(s)}><MessageSquare size={13} aria-hidden="true" /><span>{s.title || "บทสนทนาใหม่"}</span>{s.source === "discord" && <small>DC</small>}</button>) : <div className="session-empty">พื้นที่สำหรับบทสนทนา<br />และความคิดครั้งต่อไปของคุณ</div>}</div>
      <div className="sidebar-bottom"><AppMenu current="workspace" disabled={attaching} drafts={drafts.length} onPanel={panel => { setSidebarOpen(false); if (panel === "brain") setBrainOpen(true); if (panel === "settings") setSettingsOpen(true); if (panel === "tasks") setTasksOpen(true); if (panel === "calendar") { setRightTab("calendar"); requestAnimationFrame(() => { calendarPanel.current?.focus({ preventScroll: true }); calendarPanel.current?.scrollIntoView({ block: "nearest", behavior: "instant" }); }); } }} /><div className="local-status"><span className="status-dot online" aria-hidden="true" /><span>LOCAL WORKSPACE</span><span>v0.1</span></div></div>
    </aside>
    <main
      id="main-content"
      tabIndex={-1}
      data-agent={agent}
      className={`main-area ${chatDragging ? "is-file-dragging" : ""}`}
      onDragEnter={e => {
        if (modalOpen || !hasDraggedFiles(e.dataTransfer)) return;
        e.preventDefault();
        chatDragDepth.current++;
        setChatDragging(true);
      }}
      onDragOver={e => {
        if (modalOpen || !hasDraggedFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = attaching ? "none" : "copy";
        if (!chatDragging) setChatDragging(true);
      }}
      onDragLeave={e => {
        if (!chatDragging) return;
        e.preventDefault();
        chatDragDepth.current--;
        if (chatDragDepth.current <= 0 || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          chatDragDepth.current = 0;
          setChatDragging(false);
        }
      }}
      onDrop={e => {
        if (modalOpen || !hasDraggedFiles(e.dataTransfer)) return;
        e.preventDefault();
        chatDragDepth.current = 0;
        setChatDragging(false);
        if (attaching) {
          notify("รอให้แนบไฟล์รอบนี้เสร็จก่อน แล้ววางไฟล์อีกครั้ง");
          return;
        }
        const { files, skippedDirectories } = extractDroppedFiles(e.dataTransfer);
        if (skippedDirectories > 0) notify("ไม่รองรับการลากโฟลเดอร์ กรุณาลากไฟล์โดยตรง");
        if (files.length > 0) {
          void attach(files).finally(() => requestAnimationFrame(() => composer.current?.focus()));
        }
      }}
    ><header className="chat-header"><div className="header-left"><button className="icon-button mobile-only" aria-label="เปิดเมนู" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(true)}><Menu size={19} aria-hidden="true" /></button><span className={`header-agent ${agent}`} aria-hidden="true"><AgentIcon size={17} /></span><span><strong>{current.name}</strong><small>{session ? session.title || "บทสนทนาใหม่" : current.role}</small></span>{session?.source === "discord" && <span className="badge">Discord Session</span>}</div><div className="header-actions"><button type="button" className="workspace-usage-btn" title="ดู Usage และโควต้าคงเหลือทุก Provider และทุก Model" aria-label="ดู AI Usage และโควต้าคงเหลือ" onClick={openUsageCenter}><Gauge size={14} aria-hidden="true" /><span>Usage</span></button><span className={`connection-pill ${ready ? "connected" : ""}`} role="status"><span className={`status-dot ${ready ? "online" : ""}`} aria-hidden="true" />{ready ? "พร้อมทำงาน" : aiConfigured ? "กำลังเชื่อมต่อ…" : "รอเชื่อมต่อ"}</span><button className="icon-button" title="การตั้งค่า" aria-label="การตั้งค่า" onClick={() => setSettingsOpen(true)}><MoreHorizontal size={20} aria-hidden="true" /></button></div></header>
      <div className="chat-scroll" ref={scroller}>{loadingChat ? <div className="empty-state" role="status"><Loader2 className="spin" aria-hidden="true" />กำลังเปิดบทสนทนา</div> : !messages.length ? <div className="welcome"><div className="welcome-date"><span className="line" aria-hidden="true" />{date ? dayLabel(date) : "YOUR WORKSPACE"}<span className="line" aria-hidden="true" /></div><div className="welcome-emblem" aria-hidden="true"><AgentIcon size={36} strokeWidth={1.15} /></div><div className="section-eyebrow">A LITTLE SPACE. A LOT OF POSSIBILITY.</div><h1>จัดระเบียบความคิด<br /><span>แล้วเริ่มสิ่งที่สำคัญ</span></h1><p>{current.description}<br />พื้นที่เงียบ ๆ สำหรับวันที่คุณอยากทำอะไรให้สำเร็จ</p><div className="suggestions">{(agent === "developer" ? ["ช่วยวางแผนโปรเจกต์ใหม่", "ช่วยตรวจและแก้ไขโค้ด", "อธิบายโค้ดให้เข้าใจง่าย"] : agent === "secretary" ? ["วันนี้มีตารางอะไรบ้าง", "ช่วยจัดลำดับงานของฉัน", "เก็บไอเดียใหม่เข้า Brain Dump"] : ["ช่วยวางแผนวันนี้ให้หน่อย", "มีงานอะไรที่ควรทำก่อน", "ช่วยต่อยอดไอเดียของฉัน"]).map((s, i) => <button key={s} onClick={() => { setInput(s); composer.current?.focus(); }}><span>{i === 0 ? <CalendarDays size={15} aria-hidden="true" /> : i === 1 ? <ListTodo size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}{s}</span><ArrowUpRight size={13} aria-hidden="true" /></button>)}</div>{!ready && <button className="connect-hint" onClick={() => setSettingsOpen(true)}>{aiConfigured ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <span className="status-dot" aria-hidden="true" />}{aiConfigured ? `กำลังเชื่อมต่อ ${current.name}…` : "เชื่อมต่อ AI เพื่อเริ่มบทสนทนา"}<ChevronRight size={13} aria-hidden="true" /></button>}</div> : <div className="messages">{messages.map((m, i) => <article key={m.id || i} className={`message ${m.role}`}><span className={`message-avatar ${m.role === "assistant" ? agent : "user"}`} aria-hidden="true">{m.role === "assistant" ? <AgentIcon size={16} /> : "U"}</span><div className="message-content"><div className="message-author">{m.role === "assistant" ? current.name : "คุณ"}{m.role === "assistant" && <span>AI</span>}</div>{!textContent(m.content) && m.role === "assistant" && sending ? <div className="thinking" role="status" aria-label="กำลังคิด"><i /><i /><i /></div> : <MessageBody content={m.content} />}</div></article>)}{sending && <div className="tool-progress" role="status" aria-live="polite"><Loader2 size={12} className="spin" aria-hidden="true" />{tool}</div>}</div>}</div>
      <div className="composer-area"><div className="mobile-widget-tabs"><button aria-expanded={rightTab === "calendar"} aria-pressed={rightTab === "calendar"} onClick={() => setRightTab(rightTab === "calendar" ? null : "calendar")}><CalendarDays size={16} aria-hidden="true" />ปฏิทิน</button><button aria-expanded={rightTab === "tasks"} aria-pressed={rightTab === "tasks"} onClick={() => setRightTab(rightTab === "tasks" ? null : "tasks")}><ListTodo size={16} aria-hidden="true" />งานของฉัน<span>{visibleTasks.length}</span></button></div>
        {queue.length > 0 && (
          <div className={`prompt-queue-bar ${queuePaused ? "is-paused" : ""}`} role="region" aria-label="คิวคำสั่งรอส่ง">
            <div className="prompt-queue-head">
              <span><ListOrdered size={13} aria-hidden="true" />{queuePaused ? `คิวพักไว้ (${queue.length} รายการ)` : `รอคิวส่งอัตโนมัติ (${queue.length} รายการ)`}</span>
              <div className="prompt-queue-head-actions">
                {queuePaused && !sending && <button type="button" className="queue-resume-btn" onClick={() => resumeQueue(agent)}><Play size={11} aria-hidden="true" />ส่งคิวต่อ</button>}
                <button type="button" className="queue-clear-btn" onClick={() => clearQueue(agent)}>ล้างคิว</button>
              </div>
            </div>
            <ol className="prompt-queue-list">
              {queue.map((qItem, idx) => (
                <li key={qItem.id}>
                  <span className="queue-index">#{idx + 1}</span>
                  <span className="queue-text">{qItem.text.trim() || (qItem.images.length ? `[ภาพ ${qItem.images.length}]` : `[ไฟล์ ${qItem.files.length}]`)}</span>
                  {(qItem.images.length > 0 || qItem.files.length > 0) && <span className="queue-attach"><Paperclip size={11} aria-hidden="true" />{qItem.images.length + qItem.files.length}</span>}
                  <button type="button" aria-label={`นำคิวที่ ${idx + 1} ออก`} onClick={() => removeQueued(agent, qItem.id)}><X size={12} aria-hidden="true" /></button>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="composer">{(chatFiles.length > 0 || attaching) && <div className="composer-file-attachments">{chatFiles.map(file => <div className="chat-file-pending" key={file.id}><FileText size={14} aria-hidden="true" /><span>{file.name}</span><button aria-label={`นำไฟล์ ${file.name} ออก`} disabled={attaching} onClick={() => setChatFiles(old => old.filter(f => f.id !== file.id))}><X size={12} aria-hidden="true" /></button></div>)}{attaching && <span className="chat-file-pending" role="status"><Loader2 className="spin" size={13} aria-hidden="true" />กำลังแนบไฟล์…</span>}</div>}{images.length > 0 && <div className="image-attachments">{images.map((src, i) => <div key={i}><img src={src} alt={`ภาพแนบ ${i + 1}`} /><button aria-label={`นำภาพที่ ${i + 1} ออก`} onClick={() => setImages(old => old.filter((_, n) => n !== i))}><X size={12} aria-hidden="true" /></button></div>)}</div>}<textarea ref={composer} aria-label="ข้อความถึง Agent" value={input} disabled={attaching} rows={2} maxLength={20000} placeholder={sending ? "พิมพ์คำสั่งถัดไปเพื่อรอคิวได้เลย (Enter เพิ่มเข้าคิว)…" : `คุยกับ ${current.name} หรือฝากอะไรให้ช่วยทำ…`} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return; if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return; e.preventDefault(); if (!e.repeat) void send(); }} onPaste={e => { const files = [...e.clipboardData.items].filter(i => i.kind === "file").map(i => i.getAsFile()).filter((f): f is File => !!f); if (files.length) { e.preventDefault(); void attach(files); } }} /><div className="composer-toolbar"><div className="composer-tools"><button className="icon-button" aria-label="แนบไฟล์หรือภาพ" title="แนบไฟล์หรือภาพ (หรือลากมาวางในแชทได้)" disabled={attaching} onClick={() => fileInput.current?.click()}><Paperclip size={17} aria-hidden="true" /></button><input hidden type="file" multiple ref={fileInput} onChange={e => { if (e.target.files) void attach(e.target.files); e.target.value = ""; }} /><span className="toolbar-divider" aria-hidden="true" /><select aria-label="ผู้ให้บริการ AI" className="provider-select" disabled={attaching} value={provider} onChange={e => { const nextProvider = e.target.value; setProvider(nextProvider); const nextList = models.filter(m => m.provider === nextProvider && (nextProvider !== "openrouter" || !openrouterFreeOnly || isOpenRouterFreeModel(m.id))); setModel(preferredModelForProvider(nextProvider, status?.settings.aiProviders, nextList, status?.settings.defaultProvider, status?.settings.defaultModel) || nextList[0]?.id || ""); }}>{AI_PROVIDERS.map(option => { const saved = status?.settings.aiProviders?.find(row => row.id === option.id); return <option key={option.id} value={option.id} disabled={!!status?.settings.aiProviders && !(saved?.keyConfigured || (option.kind === "custom" && saved?.configured) || saved?.accounts.some(account => account.agent === agent && account.configured))}>{option.label}{saved && !saved.configured ? " · ยังไม่เชื่อม" : ""}</option>; })}</select><ModelPicker variant="compact" value={model} onChange={setModel} models={models.filter(m => m.provider === provider && (provider !== "openrouter" || !openrouterFreeOnly || isOpenRouterFreeModel(m.id)))} disabled={attaching || !ready} loading={modelsLoading} excludedCount={excludedByProvider[provider] ?? excludedByProvider.__all__ ?? 0} onRefresh={() => void refreshActiveProviderModels()} showFreeBadge={provider === "openrouter" && !openrouterFreeOnly} placeholder={modelsLoading ? "กำลังตรวจโมเดล…" : "เลือกโมเดลที่ใช้ได้"} ariaLabel="เลือกโมเดล AI ที่ใช้งานได้จริง" />{provider === "openrouter" && <button type="button" className={`free-only-toggle ${openrouterFreeOnly ? "active" : ""}`} aria-pressed={openrouterFreeOnly} title="ดึงและใช้เฉพาะโมเดล OpenRouter ที่เป็น :free" disabled={attaching || togglingFreeOnly} onClick={() => void toggleOpenRouterFreeOnly()}>:free เท่านั้น</button>}</div><div className="composer-send-group">{sending && <button className="send-button stop" title="หยุดคำสั่งปัจจุบัน" aria-label="หยุดการตอบ" onClick={stop}><Square size={13} fill="currentColor" aria-hidden="true" /></button>}{(!sending || !!input.trim() || images.length > 0 || chatFiles.length > 0) && <button className={`send-button ${sending ? "queue" : ""}`} title={sending ? "เพิ่มคำสั่งเข้าคิวรอส่ง" : "ส่งข้อความ"} aria-label={sending ? "เพิ่มเข้าคิวรอส่ง" : "ส่งข้อความ"} disabled={attaching || !ready || !model.trim() || (!input.trim() && !images.length && !chatFiles.length)} onClick={() => send()}><ArrowUp size={19} aria-hidden="true" /></button>}</div></div></div><div className="composer-footnote"><span><span className="lock-dot" aria-hidden="true" />{sending ? "สลับไปหน้าอื่นได้ · Agent จะทำงานเบื้องหลังต่อ" : "พื้นที่ของคุณ · ความจำแยกตาม Agent"}</span><span>{sending ? "Enter เพิ่มเข้าคิว" : "Enter ส่ง"} <span className="footnote-separator">·</span> Shift Enter ขึ้นบรรทัดใหม่</span></div></div>
      {chatDragging && (
        <div className={`chat-drop-overlay ${attaching ? "is-busy" : ""}`} aria-hidden="true">
          <div className="chat-drop-card">
            <span className="chat-drop-icon"><Upload size={28} strokeWidth={1.6} /></span>
            <strong>
              {attaching
                ? "กำลังแนบไฟล์อยู่"
                : `วางไฟล์เพื่อแนบเข้าแชทกับ ${current.name}`}
            </strong>
            <p>
              {attaching
                ? "รอให้แนบไฟล์รอบนี้เสร็จก่อน แล้วลากไฟล์มาวางอีกครั้ง"
                : "รูปภาพสูงสุด 2 ภาพ (ไม่เกิน 4 MB) · ไฟล์อื่นสูงสุด 12 ไฟล์ (ไม่เกิน 50 MB)"}
            </p>
          </div>
        </div>
      )}
    </main>
    <aside className={`right-sidebar ${rightTab ? "right-mobile-open" : ""}`} aria-label="Calendar และ To-do"><WorkspaceResizeHandle panel="width" onResize={panelLayout.resize} /><div className="right-sidebar-scroll"><div ref={calendarPanel} tabIndex={-1} aria-label="ปฏิทินของฉัน" className={`widget calendar-widget ${rightTab === "tasks" ? "mobile-hidden" : ""}`}><div className="widget-heading"><span><CalendarDays size={16} aria-hidden="true" />ปฏิทินของฉัน</span><button className="icon-button" aria-label="ขยายปฏิทิน" title="ขยายปฏิทิน" onClick={() => { setOverviewDay(date || todayBangkok()); setOverviewOpen(true); }}><Maximize2 size={16} aria-hidden="true" /></button><button className="icon-button" aria-label="เพิ่มนัดหมาย" onClick={() => openEvent()}><Plus size={18} aria-hidden="true" /></button><button className="icon-button mobile-widget-close" aria-label="ปิดปฏิทิน" onClick={() => setRightTab(null)}><X size={16} aria-hidden="true" /></button></div><div className="calendar-widget-body"><div className="calendar-date"><div><span className="section-eyebrow">YOUR DAY, AT A GLANCE</span><h2>{date ? new Date(`${date}T12:00:00Z`).toLocaleDateString("th-TH", { month: "long", year: "numeric" }) : "ปฏิทิน"}</h2></div><div className="calendar-arrows"><button className="icon-button" aria-label="สัปดาห์ก่อน" onClick={() => setDate(shiftDate(date, -7))}><ChevronLeft size={15} aria-hidden="true" /></button><button className="icon-button" aria-label="สัปดาห์ถัดไป" onClick={() => setDate(shiftDate(date, 7))}><ChevronRight size={15} aria-hidden="true" /></button></div></div><div className="week-strip">{weekStart && ["จ", "อ", "พ", "พฤ", "ศ", "ส", "อา"].map((name, i) => { const d = shiftDate(weekStart, i); return <button key={i} aria-label={dayLabel(d)} aria-pressed={d === date} aria-current={d === todayBangkok() ? "date" : undefined} className={`${d === date ? "selected" : ""} ${d === todayBangkok() ? "today" : ""}`} onClick={() => setDate(d)}><span aria-hidden="true">{name}</span><strong aria-hidden="true">{Number(d.slice(-2))}</strong><i aria-hidden="true" /></button>; })}</div><div className="calendar-view-options" role="group" aria-label="มุมมองปฏิทิน"><button aria-pressed={calendarSpan === 1} onClick={() => setCalendarSpan(1)}>วันเดียว</button><button aria-pressed={calendarSpan === 7} onClick={showCalendarWeek}>7 วัน</button></div><div className="agenda-title"><span>{calendarSpan === 7 ? "7 วันจากวันที่เลือก" : date === todayBangkok() ? "วันนี้" : date ? dayLabel(date).split(" ").slice(0, 2).join(" ") : ""}</span><span>{events.length} รายการ</span></div><div className="agenda">{calendarError ? <div className="widget-empty"><CalendarDays size={22} strokeWidth={1.1} aria-hidden="true" /><strong>ยังโหลดนัดหมายไม่ได้</strong><p>{calendarError}</p><button onClick={openCalendarSettings}>ตั้งค่า Google Calendar<ArrowUpRight size={12} aria-hidden="true" /></button></div> : !events.length ? <div className="widget-empty"><Coffee size={23} strokeWidth={1.1} aria-hidden="true" /><strong>วันนี้ยังมีพื้นที่ว่าง</strong><p>เพิ่มนัด หรือเก็บเวลาไว้ให้ตัวเอง</p></div> : events.map(e => <button className={`agenda-item ${e.task ? "from-task" : ""} ${e.task?.status === "Done" ? "task-completed" : ""}`} key={e.id} onClick={() => openEvent(e)}><time>{calendarSpan === 7 && <span className="agenda-event-day">{new Date(e.allDay ? `${e.start}T12:00:00+07:00` : e.start).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" })}</span>}{e.allDay ? "ทั้งวัน" : clock(e.start)}</time><div><strong>{e.title}</strong>{e.task && <span className="agenda-task-label"><ListTodo size={11} aria-hidden="true" />To-do · {e.task.status === "Done" ? "เสร็จแล้ว" : e.task.status === "Doing" ? "กำลังทำ" : "ยังไม่เริ่ม"}</span>}<small>{e.allDay ? "กิจกรรมทั้งวัน" : `${clock(e.start)} – ${clock(e.end)}`}{e.location && ` · ${e.location}`}</small></div></button>)}</div></div><button className="widget-footer-link" onClick={() => openEvent()}><Plus size={13} aria-hidden="true" />เพิ่มนัดหมาย</button><WorkspaceResizeHandle panel="calendar" onResize={panelLayout.resize} /></div>
      <div className={`widget tasks-widget ${rightTab === "calendar" ? "mobile-hidden" : ""}`}><div className="widget-heading"><span><ListTodo size={16} aria-hidden="true" />สิ่งที่ต้องทำ<span className="count-badge">{visibleTasks.length}</span></span><button className="icon-button" aria-label="ขยาย Eisenhower Matrix" title="ขยาย Eisenhower Matrix" onClick={() => setTasksOpen(true)}><Maximize2 size={16} aria-hidden="true" /></button><button className="icon-button" aria-label="เพิ่มงาน" onClick={() => openTask()}><Plus size={18} aria-hidden="true" /></button><button className="icon-button mobile-widget-close" aria-label="ปิดรายการงาน" onClick={() => setRightTab(null)}><X size={16} aria-hidden="true" /></button></div><div className="task-progress"><div><span>ONE THING AT A TIME</span><small>{completed}/{tasks.length} เสร็จแล้ว</small></div><div className="progress-track" role="progressbar" aria-label="ความคืบหน้างาน" aria-valuemin={0} aria-valuemax={tasks.length || 1} aria-valuenow={completed}><i style={{ width: tasks.length ? `${completed / tasks.length * 100}%` : "0%" }} /></div></div><div className="matrix-filters" role="group" aria-label="กรองงานตามลำดับความสำคัญ"><button aria-pressed={filter < 0} className={filter < 0 ? "selected" : ""} onClick={() => setFilter(-1)}>ทั้งหมด</button>{QUADRANTS.map((q, i) => <button title={q.subtitle} aria-pressed={filter === i} className={`${q.color} ${filter === i ? "selected" : ""}`} key={q.name} onClick={() => setFilter(i)}><span className="priority-dot" aria-hidden="true" />{q.name}</button>)}</div><div className="widget-task-list">{tasksError ? <div className="widget-empty"><ListTodo size={24} strokeWidth={1.1} aria-hidden="true" /><strong>เริ่มจากสิ่งที่สำคัญ</strong><p>เชื่อม Notion เพื่อเก็บงานและไอเดียของคุณ</p><button onClick={() => setSettingsOpen(true)}>เชื่อมต่อ Notion<ArrowUpRight size={12} aria-hidden="true" /></button></div> : !activeTasks.length ? <div className="widget-empty"><CheckCircle2 size={24} strokeWidth={1.1} aria-hidden="true" /><strong>{visibleTasks.length ? "หมวดนี้ยังไม่มีงาน" : "พื้นที่สำหรับเป้าหมายใหม่"}</strong><p>เพิ่มงานแรก แล้วค่อย ๆ ทำทีละอย่าง</p></div> : taskRows(activeTasks)}</div>{drafts.filter(d => d.kind === "task").length > 0 && <button className="draft-indicator" onClick={() => setTasksOpen(true)}><FileText size={12} aria-hidden="true" />มี {drafts.filter(d => d.kind === "task").length} งานรอส่งเข้า Notion</button>}<button className="widget-footer-link" onClick={() => setTasksOpen(true)}>ดูงานทั้งหมด<ArrowUpRight size={13} aria-hidden="true" /></button><WorkspaceResizeHandle panel="tasks" onResize={panelLayout.resize} /></div><div className="right-footer"><span className="mini-brand">a.</span>Make room for what matters.</div></div></aside>
    <Modal open={brainOpen} onOpenChange={setBrainOpen} title="Brain Dump" description="วางความคิดไว้ตรงนี้ แล้วค่อยกลับมาจัดระเบียบ" drawer><div className="brain-body"><div className="section-eyebrow">A PLACE FOR YOUR NEXT IDEA</div><textarea className="brain-input" aria-label="จดไอเดียด่วน" placeholder="อะไรอยู่ในหัวคุณตอนนี้?\nไอเดียเล็ก ๆ ก็มีพื้นที่ตรงนี้เสมอ…" maxLength={10000} rows={6} value={noteText} onChange={e => setNoteText(e.target.value)} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void captureNote(); } }} /><div className="brain-actions"><Button variant="ghost" size="sm" disabled={!noteText.trim()} onClick={() => { const next = { id: crypto.randomUUID(), kind: "note" as const, title: noteText.trim().slice(0, 80), content: noteText.trim(), savedAt: new Date().toISOString() }; if (persistDrafts([next, ...drafts])) { setNoteText(""); notify("เก็บฉบับร่างในเครื่องแล้ว"); } }}><Save size={14} />เก็บในเครื่อง</Button><Button size="sm" disabled={noteBusy || !noteText.trim()} onClick={captureNote}>{noteBusy ? <Loader2 className="spin" size={14} /> : <Plus size={14} />}ส่งเข้า Notion</Button></div><div className="brain-caption"><span className="status-dot" />ข้อความที่กำลังพิมพ์เก็บเป็นฉบับร่างใน browser นี้</div>{drafts.filter(d => d.kind === "note").length > 0 && <><div className="list-eyebrow"><WifiOff size={13} />ฉบับร่างในเครื่อง</div>{drafts.filter(d => d.kind === "note").map(d => <div className="note-card draft" key={d.id}><p>{d.content}</p><div className="note-footer"><span>รอส่งเข้า Notion</span><button disabled={!!draftBusy} onClick={() => submitDraft(d)}>{draftBusy === d.id ? "กำลังส่ง…" : "ส่งเข้า Notion"}</button><button aria-label="ลบฉบับร่าง" onClick={() => { if (confirm("ลบฉบับร่างนี้จากเครื่อง?")) persistDrafts(drafts.filter(v => v.id !== d.id)); }}><Trash2 size={13} /></button></div></div>)}</>}<div className="list-eyebrow">RECENT THOUGHTS<span>{notes.length}</span></div>{notesError ? <div className="empty-state"><Brain size={28} /><p>{notesError}</p><Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)}>ตั้งค่าการเชื่อมต่อ</Button></div> : notes.length === 0 ? <div className="empty-state"><Sparkles size={27} /><p>ยังไม่มีไอเดียที่บันทึก<br /><small>เริ่มจากความคิดแรกของวันนี้</small></p></div> : notes.map(n => <div className="note-card" key={n.id}><p>{n.content || n.title}</p><div className="note-footer"><span>{new Date(n.createdAt).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}</span>{n.url && <a href={n.url} target="_blank" rel="noreferrer">เปิดใน Notion<ArrowUpRight size={11} /></a>}<button aria-label="ลบไอเดีย" onClick={async () => { if (!confirm("ย้ายไอเดียนี้ไปถังขยะใน Notion?")) return; try { await api(`/api/notion?kind=notes&id=${n.id}`, { method: "DELETE" }); void refreshNotes(); } catch (e) { notify((e as Error).message); } }}><Trash2 size={13} /></button></div></div>)}</div></Modal>
    <TaskMatrix open={tasksOpen && !taskEditor} onOpenChange={setTasksOpen} tasks={tasks} error={tasksError}
      onEdit={openTask} onRefresh={refreshAll} onUpdated={saved => {
        taskRevision.current++;
        setTasks(items => items.map(item => item.id === saved.id ? saved : item));
        refreshAll();
      }}>
      {drafts.filter(d => d.kind === "task").length > 0 && <div className="task-drafts"><h3>ฉบับร่างในเครื่อง</h3>{drafts.filter(d => d.kind === "task").map(d => <div className="draft-task-row" key={d.id}><FileText size={16} /><span>{d.title}</span><Button size="sm" variant="secondary" disabled={!!draftBusy} onClick={() => submitDraft(d)}>{draftBusy === d.id ? "กำลังส่ง…" : "ส่งเข้า Notion"}</Button><button className="icon-button" aria-label="ลบฉบับร่าง" onClick={() => { if (confirm("ลบฉบับร่างนี้?")) persistDrafts(drafts.filter(v => v.id !== d.id)); }}><Trash2 size={14} /></button></div>)}</div>}
    </TaskMatrix>
    {overviewDay && <CalendarOverview
      open={overviewOpen} onClose={() => { if (!taskEditor && !eventEditor) setOverviewOpen(false); }} day={overviewDay} onDay={setOverviewDay}
      calendarId={status?.settings.google.connected ? status.settings.google.calendarId : undefined}
      tasks={tasks} tasksError={tasksError} revision={calendarRevision} onCalendarSettings={openCalendarSettings}
      onEvent={event => openEvent(event, overviewDay)} onTask={task => openTask(task, overviewDay)}
    />}
    <Settings open={settingsOpen} initialTab={settingsTab} onOpenChange={value => { setSettingsOpen(value); if (!value) setSettingsTab(undefined); }} onSaved={() => { refreshAll(); setModelsRevision(value => value + 1); }} /><TaskEditor value={taskValue} initialDay={taskDay} open={taskEditor} onClose={() => setTaskEditor(false)} onSaved={task => { if (task?.calendar?.enabled && task.deadline) setDate(taskCalendarDay(task.deadline)); setCalendarRevision(v => v + 1); refreshAll(); if (task?.calendar?.error) notify("บันทึกงานแล้ว · Calendar ยังไม่สำเร็จ ระบบจะลองใหม่"); }} onDraft={addDraft} /><EventEditor value={eventValue} open={eventEditor} date={editorDay || date} onClose={() => setEventEditor(false)} onSaved={() => { setCalendarRevision(v => v + 1); refreshAll(); }} />
    <AgentSoulModal open={!!soulModal} agent={soulModal?.agent || "hermes"} initialKind={soulModal?.kind || "soul"} onClose={() => setSoulModal(null)} onNotify={notify} />
    {toast && <div className="toast" role="status"><span>{toast}</span><button aria-label="ปิดข้อความแจ้งเตือน" onClick={() => setToast("")}><X size={14} /></button></div>}
  </div>;
}
