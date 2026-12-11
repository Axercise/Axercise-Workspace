"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  AlertTriangle,
  Brain,
  Briefcase,
  Check,
  Code2,
  Eye,
  FileCode2,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { AGENTS, type AgentId } from "@/lib/types";
import {
  AGENT_PROFILE_FILES,
  countProfileEntries,
  profileFileMeta,
  type AgentProfileBundle,
  type AgentProfileFileKind,
} from "@/lib/agent-files";
import { api } from "@/lib/client";
import { Button } from "./ui/button";
import "./agent-soul-modal.css";

const AGENT_ICONS = {
  hermes: Sparkles,
  secretary: Briefcase,
  developer: Code2,
};

const FILE_ICONS = {
  soul: FileCode2,
  memory: Brain,
  user: UserRound,
};

function formatUpdatedAt(iso: string | null): string {
  if (!iso) return "ยังไม่มีไฟล์บนเครื่อง";
  try {
    return new Date(iso).toLocaleString("th-TH", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Bangkok",
    });
  } catch {
    return iso;
  }
}

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return <span key={index}>{part}</span>;
  });
}

function SoulMarkdownPreview({ kind, content }: { kind: AgentProfileFileKind; content: string }) {
  const trimmed = content.trim();
  if (!trimmed) {
    return (
      <div className="soul-preview-empty">
        {kind === "soul"
          ? "ยังไม่มีข้อความใน SOUL.md"
          : `ยังไม่มีข้อมูลใน ${profileFileMeta(kind).filename}`}
      </div>
    );
  }

  if (kind === "memory" || kind === "user") {
    const entries = trimmed
      .replace(/\r\n/g, "\n")
      .split("\n§\n")
      .map(item => item.trim())
      .filter(Boolean);
    return (
      <div className="soul-memory-cards">
        {entries.map((entry, idx) => (
          <article className="soul-memory-card" key={`${idx}-${entry.slice(0, 24)}`}>
            <div className="soul-memory-card-head">
              <span>รายการที่ {idx + 1}</span>
              <span>{entry.length.toLocaleString("th-TH")} ตัวอักษร</span>
            </div>
            <div className="soul-memory-card-body">{entry}</div>
          </article>
        ))}
      </div>
    );
  }

  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  const blocks: Array<
    | { type: "h1" | "h2" | "h3" | "p"; text: string }
    | { type: "ul"; items: string[] }
  > = [];
  let paragraph: string[] = [];
  let list: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ type: "p", text: paragraph.join("\n") });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list.length) {
      blocks.push({ type: "ul", items: list });
      list = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }
    if (line.startsWith("### ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h3", text: line.slice(4).trim() });
    } else if (line.startsWith("## ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h2", text: line.slice(3).trim() });
    } else if (line.startsWith("# ")) {
      flushParagraph();
      flushList();
      blocks.push({ type: "h1", text: line.slice(2).trim() });
    } else if (/^[-*]\s+/.test(line)) {
      flushParagraph();
      list.push(line.replace(/^[-*]\s+/, ""));
    } else {
      flushList();
      paragraph.push(rawLine);
    }
  }
  flushParagraph();
  flushList();

  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === "h1") return <h1 key={index}>{renderInlineMarkdown(block.text)}</h1>;
        if (block.type === "h2") return <h2 key={index}>{renderInlineMarkdown(block.text)}</h2>;
        if (block.type === "h3") return <h3 key={index}>{renderInlineMarkdown(block.text)}</h3>;
        if (block.type === "ul") {
          return (
            <ul key={index}>
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
              ))}
            </ul>
          );
        }
        return <p key={index}>{renderInlineMarkdown(block.text)}</p>;
      })}
    </>
  );
}

export function AgentSoulModal({
  open,
  agent,
  initialKind,
  onClose,
  onNotify,
}: {
  open: boolean;
  agent: AgentId;
  initialKind: AgentProfileFileKind;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const [activeKind, setActiveKind] = useState<AgentProfileFileKind>(initialKind);
  const [bundle, setBundle] = useState<AgentProfileBundle | null>(null);
  const [drafts, setDrafts] = useState<Record<AgentProfileFileKind, string>>({ soul: "", memory: "", user: "" });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflictBundle, setConflictBundle] = useState<AgentProfileBundle | null>(null);
  const [confirmAction, setConfirmAction] = useState<null | { type: "close" } | { type: "tab"; next: AgentProfileFileKind }>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const loadRequestId = useRef(0);

  const agentInfo = useMemo(() => AGENTS.find(item => item.id === agent) || AGENTS[0], [agent]);
  const AgentIcon = AGENT_ICONS[agent];
  const activeMeta = profileFileMeta(activeKind);
  const currentDisk = bundle?.files[activeKind];
  const currentDraft = drafts[activeKind];
  const isDirty = !!currentDisk && currentDraft !== currentDisk.content;
  const anyDirty = !!bundle && (
    drafts.soul !== bundle.files.soul.content ||
    drafts.memory !== bundle.files.memory.content ||
    drafts.user !== bundle.files.user.content
  );

  const loadBundle = useCallback(async (targetAgent: AgentId, preserveDirty = false) => {
    const reqId = ++loadRequestId.current;
    setLoading(true);
    setError("");
    try {
      const next = await api<AgentProfileBundle>(`/api/agents/files?agent=${targetAgent}`);
      if (reqId !== loadRequestId.current) return;
      setBundle(prev => {
        setDrafts(oldDrafts => ({
          soul: preserveDirty && prev && oldDrafts.soul !== prev.files.soul.content ? oldDrafts.soul : next.files.soul.content,
          memory: preserveDirty && prev && oldDrafts.memory !== prev.files.memory.content ? oldDrafts.memory : next.files.memory.content,
          user: preserveDirty && prev && oldDrafts.user !== prev.files.user.content ? oldDrafts.user : next.files.user.content,
        }));
        return next;
      });
      setConflictBundle(null);
    } catch (e) {
      if (reqId === loadRequestId.current) setError((e as Error).message);
    } finally {
      if (reqId === loadRequestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setActiveKind(initialKind);
    setMode("edit");
    setNotice("");
    setError("");
    setConflictBundle(null);
    setConfirmAction(null);
    void loadBundle(agent, false);
  }, [open, agent, initialKind, loadBundle]);

  // Auto-refresh from disk when switching back from Hermes Desktop/CLI if no unsaved edits exist.
  useEffect(() => {
    if (!open) return;
    const onFocus = () => {
      if (!anyDirty && !saving && !loading) {
        void loadBundle(agent, true);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [open, agent, anyDirty, saving, loading, loadBundle]);

  const handleSave = useCallback(async (force = false) => {
    if (!bundle || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    setConfirmAction(null);
    try {
      const res = await fetch("/api/agents/files", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Axercise-Client": "workspace" },
        body: JSON.stringify({
          agent,
          kind: activeKind,
          content: drafts[activeKind],
          expectedRevision: bundle.files[activeKind].revision,
          ...(force ? { force: true } : {}),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.conflict && data.bundle) {
        setConflictBundle(data.bundle as AgentProfileBundle);
        setError(data.error || "ไฟล์ถูกแก้ไขจากฝั่งอื่น กรุณาโหลดล่าสุดหรือยืนยันการบันทึกทับ");
        return;
      }
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "บันทึกไฟล์ไม่สำเร็จ");
      }
      const nextBundle = data.bundle as AgentProfileBundle;
      setBundle(nextBundle);
      setDrafts(old => ({ ...old, [activeKind]: nextBundle.files[activeKind].content }));
      setConflictBundle(null);
      const removed = Array.isArray(data.removedAxerciseSections) ? data.removedAxerciseSections : [];
      const savedMessage = removed.length
        ? `บันทึก ${activeMeta.filename} แล้ว (หมายเหตุ: หัวข้อ ${removed.join(", ")} ถูกนำออก — ถ้าเปิดระบบใหม่ส่วนกฎ Axercise อาจถูกเติมกลับ)`
        : `บันทึก ${activeMeta.filename} ของ ${agentInfo.name} แล้ว · ซิงก์กับ Hermes ทันที`;
      setNotice(savedMessage);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }, [agent, activeKind, activeMeta.filename, agentInfo.name, bundle, drafts, onNotify, saving]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (isDirty && !saving) void handleSave(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isDirty, saving, handleSave]);

  async function handleLinkHermes() {
    if (linking) return;
    setLinking(true);
    setError("");
    setNotice("");
    try {
      const res = await api<{ bundle: AgentProfileBundle }>("/api/agents/files", {
        method: "POST",
        body: JSON.stringify({ action: "link", agent }),
      });
      setBundle(res.bundle);
      if (res.bundle.hermesLink.linked) {
        setNotice(`เชื่อมโปรไฟล์ ${res.bundle.hermesLink.profileName} กับ Hermes เรียบร้อยแล้ว`);
        onNotify?.(`เชื่อม ${agentInfo.name} กับโปรไฟล์ Hermes (${res.bundle.hermesLink.profileName}) แล้ว`);
      } else {
        setError(res.bundle.hermesLink.reason || "ยังไม่สามารถเชื่อมกับ Hermes ได้");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLinking(false);
    }
  }

  function requestSwitchTab(next: AgentProfileFileKind) {
    if (next === activeKind) return;
    setConfirmAction(null);
    setNotice("");
    setError("");
    setConflictBundle(null);
    setActiveKind(next);
  }

  function requestClose() {
    if (anyDirty && !confirmAction) {
      setConfirmAction({ type: "close" });
      return;
    }
    setConfirmAction(null);
    onClose();
  }

  function insertMemorySeparator() {
    const el = textareaRef.current;
    const value = drafts[activeKind];
    const separator = "\n§\n";
    if (!el) {
      setDrafts(old => ({ ...old, [activeKind]: `${value.trimEnd()}${separator}` }));
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = `${value.slice(0, start)}${separator}${value.slice(end)}`;
    setDrafts(old => ({ ...old, [activeKind]: next }));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + separator.length;
      el.setSelectionRange(pos, pos);
    });
  }

  const charCount = currentDraft.length;
  const lineCount = currentDraft.trim() ? currentDraft.replace(/\n$/, "").split("\n").length : 0;
  const entryCount = countProfileEntries(activeKind, currentDraft);
  const limit = activeMeta.recommendedLimit;
  const ratio = limit ? Math.min(100, Math.round((charCount / limit) * 100)) : 0;
  const budgetState = limit ? (charCount > limit ? "over" : charCount >= limit * 0.85 ? "warn" : "ok") : "ok";

  return (
    <DialogPrimitive.Root open={open} onOpenChange={nextOpen => { if (!nextOpen) requestClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="modal-overlay" />
        <DialogPrimitive.Content
          className="modal-content soul-modal-content"
          data-agent={agent}
          onEscapeKeyDown={event => {
            if (anyDirty && !confirmAction) {
              event.preventDefault();
              setConfirmAction({ type: "close" });
            }
          }}
          onPointerDownOutside={event => {
            if (anyDirty && !confirmAction) {
              event.preventDefault();
              setConfirmAction({ type: "close" });
            }
          }}
          onOpenAutoFocus={event => {
            const target = document.activeElement;
            returnFocus.current = target instanceof HTMLElement && target !== document.body ? target : null;
            event.preventDefault();
            requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
          }}
          onCloseAutoFocus={event => {
            const target = returnFocus.current;
            returnFocus.current = null;
            const nextDialog = document.querySelector('[role="dialog"][data-state="open"]');
            if (target?.isConnected && !target.matches(":disabled") && (!nextDialog || nextDialog.contains(target))) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
        >
          <div className="soul-modal-accent-bar" aria-hidden="true" />

          <div className="soul-modal-header">
            <div className="soul-modal-identity">
              <span className="soul-modal-emblem" aria-hidden="true">
                <AgentIcon size={20} strokeWidth={1.7} />
              </span>
              <div className="soul-modal-heading-copy">
                <DialogPrimitive.Title>
                  {agentInfo.name} · {activeMeta.filename}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description>
                  {activeMeta.subtitle} — แก้ไขร่วมกันได้ทั้งใน Axercise Workspace และ Hermes
                </DialogPrimitive.Description>
              </div>
            </div>

            <div className="soul-modal-header-right">
              {bundle && (
                <div
                  className={`soul-sync-pill ${bundle.hermesLink.linked ? "linked" : "unlinked"}`}
                  title={
                    bundle.hermesLink.linked
                      ? `ลิงก์ตรงกับโปรไฟล์ Hermes: ${bundle.hermesLink.profileName}`
                      : bundle.hermesLink.reason || "ยังไม่ได้เชื่อมกับโปรไฟล์ Hermes"
                  }
                >
                  <span className="soul-sync-dot" aria-hidden="true" />
                  {bundle.hermesLink.linked ? (
                    <span>เชื่อม Hermes · {bundle.hermesLink.profileName}</span>
                  ) : (
                    <>
                      <span>ยังไม่เชื่อม Hermes</span>
                      {!bundle.hermesLink.conflict && (
                        <button type="button" disabled={linking} onClick={() => void handleLinkHermes()}>
                          <Link2 size={12} aria-hidden="true" />
                          {linking ? "กำลังเชื่อม…" : "เชื่อมเลย"}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}

              <button
                type="button"
                className="icon-button"
                aria-label="ปิดหน้าต่างแก้ไข"
                onClick={requestClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="soul-modal-toolbar">
            <div className="soul-file-tabs" role="tablist" aria-label="เลือกไฟล์ของ Agent">
              {AGENT_PROFILE_FILES.map(item => {
                const TabIcon = FILE_ICONS[item.kind];
                const tabDirty = !!bundle && drafts[item.kind] !== bundle.files[item.kind].content;
                const tabChars = drafts[item.kind].length;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    role="tab"
                    aria-selected={activeKind === item.kind}
                    className="soul-file-tab"
                    onClick={() => requestSwitchTab(item.kind)}
                  >
                    <TabIcon size={14} aria-hidden="true" />
                    <span className="soul-file-tab-name">{item.filename}</span>
                    <span className="soul-file-tab-count">{tabChars.toLocaleString("th-TH")}</span>
                    {tabDirty && <span className="soul-dirty-dot" aria-label="มีการแก้ไขที่ยังไม่บันทึก" />}
                  </button>
                );
              })}
            </div>

            <div className="soul-toolbar-actions">
              <div className="soul-mode-group" role="group" aria-label="โหมดการแสดงผล">
                <button
                  type="button"
                  aria-pressed={mode === "edit"}
                  onClick={() => setMode("edit")}
                >
                  <Pencil size={13} aria-hidden="true" />
                  แก้ไข
                </button>
                <button
                  type="button"
                  aria-pressed={mode === "preview"}
                  onClick={() => setMode("preview")}
                >
                  <Eye size={13} aria-hidden="true" />
                  ดูตัวอย่าง
                </button>
              </div>

              <button
                type="button"
                className="soul-utility-btn"
                disabled={loading || saving}
                title="โหลดเนื้อหาล่าสุดจากไฟล์ (กรณีแก้ไขจากฝั่ง Hermes)"
                onClick={() => {
                  setNotice("");
                  void loadBundle(agent, false);
                }}
              >
                <RefreshCw size={13} className={loading ? "spin" : ""} aria-hidden="true" />
                โหลดล่าสุด
              </button>
            </div>
          </div>

          <div className="soul-meta-strip">
            <div className="soul-meta-stats">
              <span>{charCount.toLocaleString("th-TH")} ตัวอักษร</span>
              <span className="soul-meta-sep" aria-hidden="true">·</span>
              <span>{lineCount.toLocaleString("th-TH")} บรรทัด</span>
              <span className="soul-meta-sep" aria-hidden="true">·</span>
              <span>
                {activeKind === "soul"
                  ? `${entryCount.toLocaleString("th-TH")} หัวข้อ`
                  : `${entryCount.toLocaleString("th-TH")} รายการความจำ`}
              </span>
              {currentDisk && (
                <>
                  <span className="soul-meta-sep" aria-hidden="true">·</span>
                  <span>อัปเดตล่าสุด {formatUpdatedAt(currentDisk.updatedAt)}</span>
                </>
              )}
            </div>

            <div className="soul-budget">
              {limit && (
                <>
                  <div className="soul-budget-track" aria-hidden="true">
                    <div
                      className={`soul-budget-fill ${budgetState}`}
                      style={{ width: `${ratio}%` }}
                    />
                  </div>
                  <span
                    className={`soul-budget-label ${budgetState === "over" ? "over" : ""}`}
                    title="ขีดจำกัดมาตรฐานของเครื่องมือ memory ใน Hermes (บันทึกเกินได้และ Hermes ยังโหลดจากไฟล์ แต่หากไม่เกินจะช่วยให้บอทจดความจำเพิ่มอัตโนมัติได้)"
                  >
                    {charCount.toLocaleString("th-TH")} / {limit.toLocaleString("th-TH")}
                  </span>
                </>
              )}
              {activeKind !== "soul" && mode === "edit" && (
                <button
                  type="button"
                  className="soul-insert-sep"
                  title="แทรกตัวคั่นรายการความจำมาตรฐานของ Hermes (§)"
                  onClick={insertMemorySeparator}
                >
                  + แทรกตัวคั่น §
                </button>
              )}
            </div>
          </div>

          {confirmAction?.type === "close" && (
            <div className="soul-inline-banner warning" role="alert">
              <div className="soul-banner-copy">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>มีการแก้ไขที่ยังไม่ได้บันทึก ต้องการปิดหน้าต่างโดยไม่บันทึกหรือไม่?</span>
              </div>
              <div className="soul-banner-actions">
                <Button size="sm" variant="secondary" onClick={() => setConfirmAction(null)}>
                  กลับไปแก้ไข
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setConfirmAction(null);
                    onClose();
                  }}
                >
                  ทิ้งการแก้ไขและปิด
                </Button>
              </div>
            </div>
          )}

          {conflictBundle && (
            <div className="soul-inline-banner warning" role="alert">
              <div className="soul-banner-copy">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>
                  {activeMeta.filename} ถูกแก้ไขจากฝั่งอื่น (เช่น Hermes) ระหว่างที่คุณเปิดอยู่
                </span>
              </div>
              <div className="soul-banner-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setBundle(conflictBundle);
                    setDrafts(old => ({ ...old, [activeKind]: conflictBundle.files[activeKind].content }));
                    setConflictBundle(null);
                    setError("");
                    setNotice("โหลดฉบับล่าสุดจากไฟล์แล้ว");
                  }}
                >
                  โหลดฉบับล่าสุด
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={saving}
                  onClick={() => void handleSave(true)}
                >
                  บันทึกทับด้วยข้อความนี้
                </Button>
              </div>
            </div>
          )}

          {error && !conflictBundle && (
            <div className="soul-inline-banner error" role="alert">
              <div className="soul-banner-copy">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{error}</span>
              </div>
            </div>
          )}

          {notice && !error && (
            <div className="soul-inline-banner success" role="status">
              <div className="soul-banner-copy">
                <Check size={16} aria-hidden="true" />
                <span>{notice}</span>
              </div>
            </div>
          )}

          <div className="soul-modal-body">
            {loading && !bundle ? (
              <div className="soul-loading" role="status">
                <Loader2 size={22} className="spin" aria-hidden="true" />
                <span>กำลังโหลด {activeMeta.filename} ของ {agentInfo.name}…</span>
              </div>
            ) : mode === "edit" ? (
              <textarea
                ref={textareaRef}
                aria-label={`เนื้อหาไฟล์ ${activeMeta.filename} ของ ${agentInfo.name}`}
                className="soul-editor-textarea"
                spellCheck={false}
                value={currentDraft}
                disabled={saving}
                placeholder={
                  activeKind === "soul"
                    ? "กำหนดบทบาท บุคลิก ภาษา และกฎการทำงานของ Agent…"
                    : activeKind === "memory"
                      ? "จดบันทึกข้อเท็จจริงระยะยาวของ Agent (คั่นแต่ละรายการด้วยบรรทัด §)…"
                      : "จดข้อมูลโปรไฟล์ผู้ใช้ ความถนัด และเป้าหมาย (คั่นแต่ละรายการด้วยบรรทัด §)…"
                }
                onChange={event => {
                  const value = event.target.value;
                  setDrafts(old => ({ ...old, [activeKind]: value }));
                  if (notice) setNotice("");
                }}
              />
            ) : (
              <div className="soul-preview" tabIndex={0} aria-label={`ตัวอย่าง ${activeMeta.filename}`}>
                <SoulMarkdownPreview kind={activeKind} content={currentDraft} />
              </div>
            )}
          </div>

          <div className="soul-modal-footer">
            <div className="soul-footer-note">
              {isDirty ? (
                <>
                  <span className="soul-dirty-dot" aria-hidden="true" />
                  <span>มีการแก้ไขที่ยังไม่บันทึกใน {activeMeta.filename}</span>
                </>
              ) : (
                <span>มีผลทันทีในบทสนทนาใหม่ · ใช้ไฟล์เดียวกันทั้งเว็บและ Hermes</span>
              )}
            </div>

            <div className="soul-footer-actions">
              <Button
                variant="secondary"
                disabled={!isDirty || saving}
                onClick={() => {
                  if (!currentDisk) return;
                  setDrafts(old => ({ ...old, [activeKind]: currentDisk.content }));
                  setError("");
                  setConflictBundle(null);
                }}
              >
                <RotateCcw size={14} aria-hidden="true" />
                คืนค่า
              </Button>
              <Button
                variant="default"
                disabled={!isDirty || saving || !bundle}
                onClick={() => void handleSave(false)}
              >
                {saving ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : (
                  <Save size={14} aria-hidden="true" />
                )}
                {saving ? "กำลังบันทึก…" : `บันทึก ${activeMeta.filename}`}
                <kbd className="soul-save-kbd" aria-hidden="true">Ctrl+S</kbd>
              </Button>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
