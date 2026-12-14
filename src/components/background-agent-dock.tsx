"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ArrowUpRight, Briefcase, CheckCircle2, ChevronDown, ChevronUp, Code2, GripVertical, ListOrdered, Loader2, Sparkles, Square, X } from "lucide-react";
import { AGENTS } from "@/lib/types";
import { BG_AGENT_POS_STORAGE_KEY, clampFloatingPosition } from "@/lib/chat-runtime";
import { useChatRuntime } from "./chat-runtime";
import "./background-agent-dock.css";

const ICONS = { hermes: Sparkles, secretary: Briefcase, developer: Code2 };

function formatElapsed(startedAt: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function BackgroundAgentDock() {
  const pathname = usePathname();
  const { activeAgent, runs, stopRun, focusAgentChat, dismissCompleted } = useChatRuntime();
  const host = useRef<HTMLDivElement>(null);
  const position = useRef<{ x: number; y: number } | undefined>(undefined);
  const drag = useRef<{ id: number; startPointerX: number; startPointerY: number; startX: number; startY: number } | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const items = AGENTS.map(meta => ({ meta, run: runs[meta.id] })).filter(({ meta, run }) => {
    const viewingOnWorkspace = pathname === "/" && activeAgent === meta.id;
    if (viewingOnWorkspace) return false;
    return run.sending || run.queue.length > 0 || Boolean(run.completedNotice);
  });

  const hasRunning = items.some(({ run }) => run.sending);
  const totalQueued = items.reduce((sum, { run }) => sum + run.queue.length, 0);
  const visible = items.length > 0;

  useEffect(() => {
    if (!hasRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  function paint() {
    const node = host.current;
    if (!node) return;
    if (!position.current) {
      node.style.left = "";
      node.style.top = "";
      node.style.right = "";
      node.style.bottom = "";
      return;
    }
    const clamped = clampFloatingPosition(
      position.current,
      { width: node.offsetWidth || 320, height: node.offsetHeight || 120 },
      { width: window.innerWidth, height: window.innerHeight },
      12,
    );
    position.current = clamped;
    node.style.left = `${clamped.x}px`;
    node.style.top = `${clamped.y}px`;
    node.style.right = "auto";
    node.style.bottom = "auto";
  }

  function ensurePosition() {
    if (position.current) return position.current;
    const node = host.current;
    const rect = node?.getBoundingClientRect();
    position.current = rect && rect.width > 0
      ? { x: rect.left, y: rect.top }
      : { x: window.innerWidth - (node?.offsetWidth || 320) - 16, y: window.innerHeight - (node?.offsetHeight || 120) - 72 };
    return position.current;
  }

  function save() {
    try {
      if (position.current) {
        localStorage.setItem(BG_AGENT_POS_STORAGE_KEY, JSON.stringify(position.current));
      } else {
        localStorage.removeItem(BG_AGENT_POS_STORAGE_KEY);
      }
    } catch {}
  }

  useLayoutEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(BG_AGENT_POS_STORAGE_KEY) || "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        position.current = { x: saved.x, y: saved.y };
      }
    } catch {}
  }, []);

  useLayoutEffect(() => {
    if (visible) paint();
  }, [visible, collapsed, items.length]);

  useEffect(() => {
    const fit = () => {
      if (position.current) {
        paint();
        save();
      }
    };
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, []);

  if (!visible) return null;

  const primary = items.find(({ run }) => run.sending) || items[0];
  const headerTitle = hasRunning
    ? items.filter(({ run }) => run.sending).length > 1
      ? `Background Agents (${items.filter(({ run }) => run.sending).length}) กำลังทำงาน`
      : `${primary.meta.name} กำลังทำงานเบื้องหลัง`
    : `${primary.meta.name} ตอบกลับเสร็จแล้ว`;
  const headerSub = hasRunning
    ? `${primary.run.tool || "กำลังประมวลผล"}${totalQueued > 0 ? ` · รอคิวอีก ${totalQueued}` : ""}`
    : totalQueued > 0
      ? `มีคิวรอ ${totalQueued} รายการ`
      : "คลิกกลับไปดูคำตอบได้เลย";

  return (
    <aside
      ref={host}
      className={`bg-agent-dock ${hasRunning ? "" : "is-done"} ${collapsed ? "is-collapsed" : ""}`}
      data-dragging={dragging ? "true" : undefined}
      role="status"
      aria-live="polite"
      aria-label="สถานะ Background Agent"
    >
      <div
        className="bg-agent-header"
        title="ลากเพื่อย้ายไปส่วนใดของหน้าจอก็ได้ · ดับเบิลคลิกเพื่อกลับมุมขวาล่าง"
        onDoubleClick={event => {
          if ((event.target as Element).closest("button")) return;
          position.current = undefined;
          paint();
          save();
        }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          if ((event.target as Element).closest("button:not(.bg-agent-grip)")) return;
          event.preventDefault();
          const start = ensurePosition();
          paint();
          drag.current = { id: event.pointerId, startPointerX: event.clientX, startPointerY: event.clientY, startX: start.x, startY: start.y };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={event => {
          const moving = drag.current;
          if (!moving || moving.id !== event.pointerId) return;
          position.current = {
            x: moving.startX + event.clientX - moving.startPointerX,
            y: moving.startY + event.clientY - moving.startPointerY,
          };
          if (frame.current === undefined) {
            frame.current = requestAnimationFrame(() => {
              frame.current = undefined;
              paint();
            });
          }
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
          setDragging(false);
          paint();
          save();
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
      >
        <button
          type="button"
          className="bg-agent-grip"
          aria-label="ลากย้ายหน้าต่าง Background Agent"
          onKeyDown={event => {
            const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            const dir = directions[event.key];
            if (!dir) return;
            event.preventDefault();
            const current = ensurePosition();
            position.current = {
              x: current.x + dir[0] * (event.shiftKey ? 4 : 20),
              y: current.y + dir[1] * (event.shiftKey ? 4 : 20),
            };
            paint();
            save();
          }}
        >
          <GripVertical size={14} aria-hidden="true" />
        </button>
        <span className={`bg-agent-pulse ${hasRunning ? "" : "done"}`} aria-hidden="true" />
        <div className="bg-agent-title">
          <strong>{headerTitle}</strong>
          <small>{headerSub}</small>
        </div>
        <button
          type="button"
          className="bg-agent-head-btn"
          aria-label={collapsed ? "ขยายรายละเอียด Background Agent" : "ย่อ Background Agent"}
          onClick={() => setCollapsed(v => !v)}
        >
          {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>

      {!collapsed && (
        <div className="bg-agent-body">
          {items.map(({ meta, run }) => {
            const Icon = ICONS[meta.id];
            const finished = !run.sending && Boolean(run.completedNotice);
            return (
              <div className="bg-agent-item" key={meta.id}>
                <div className="bg-agent-item-top">
                  <span className={`bg-agent-avatar ${finished ? "done" : ""}`} aria-hidden="true">
                    {run.sending ? <Loader2 size={13} className="spin" /> : finished ? <CheckCircle2 size={13} /> : <Icon size={13} />}
                  </span>
                  <strong>{meta.name}</strong>
                  <span className={`bg-agent-status-text ${finished ? "done" : ""}`}>
                    {run.sending ? (run.tool || "กำลังทำงาน") : finished ? "เสร็จแล้ว" : `คิวพักไว้ (${run.queue.length})`}
                  </span>
                  {run.sending && run.startedAt > 0 && (
                    <span className="bg-agent-timer">{formatElapsed(run.startedAt, now)}</span>
                  )}
                </div>

                <p className="bg-agent-preview">
                  {run.sending
                    ? run.activePrompt || "กำลังประมวลผลคำสั่ง…"
                    : run.completedNotice?.preview || run.queue[0]?.text || "มีข้อความรอส่งต่อ"}
                </p>

                {run.queue.length > 0 && (
                  <span className="bg-agent-queue-pill">
                    <ListOrdered size={11} aria-hidden="true" />รอคิวอีก {run.queue.length} คำสั่ง
                  </span>
                )}

                <div className="bg-agent-actions">
                  <button type="button" className="primary" onClick={() => focusAgentChat(meta.id)}>
                    กลับไปดูแชท<ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                  {run.sending ? (
                    <button type="button" className="danger" onClick={() => void stopRun(meta.id)}>
                      <Square size={10} fill="currentColor" aria-hidden="true" />หยุด
                    </button>
                  ) : run.completedNotice ? (
                    <button type="button" onClick={() => dismissCompleted(meta.id)}>
                      <X size={12} aria-hidden="true" />ปิด
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
