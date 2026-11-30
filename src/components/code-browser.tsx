"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Globe, Hand, Loader2, Maximize2, Minimize2, Monitor, PanelRightClose, Play, Plus, RotateCw, Square, X } from "lucide-react";
import { api } from "@/lib/client";
import { Button } from "./ui/button";
import "./code-browser.css";

type BrowserState = {
  running: boolean; mode: "ai" | "manual"; busy: boolean; tool?: string; url: string;
  viewport: { width: number; height: number };
  tabs: { index: number; title: string; url: string; current: boolean }[];
  dialog?: { type: string; message: string; defaultValue: string } | null;
};
const initial: BrowserState = { running: false, mode: "ai", busy: false, url: "about:blank", viewport: { width: 1280, height: 800 }, tabs: [] };
const endpoint = "/api/code/browser";

export function CodeBrowserView({ project, onClose, ownerWindow, detached, onPopout, onDock, windowMessage }: {
  project: string; onClose: () => void; ownerWindow?: Window; detached: boolean;
  onPopout: () => void; onDock: () => void; windowMessage: string;
}) {
  const [state, setState] = useState(initial);
  const [url, setURL] = useState("http://localhost:3000");
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(true);
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState(false);
  const [large, setLarge] = useState(false);
  const [dialogText, setDialogText] = useState("");
  const [restart, setRestart] = useState(0);
  const [screenSize, setScreenSize] = useState({ width: 600, height: 450 });
  const screen = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const queue = useRef(Promise.resolve());
  const live = useRef(state); live.current = state;
  const dragTime = useRef(0);
  const lastClick = useRef({ time: 0, x: 0, y: 0, count: 1 });

  const post = async <T,>(value: object) => api<T>(endpoint, { method: "POST", body: JSON.stringify({ project, ...value }) });
  async function act(value: object) {
    setPending(true);
    try {
      await queue.current;
      setError("");
      const result = await post<{ isError?: boolean; content?: { text?: string }[] }>(value);
      if (result.isError) setError(result.content?.map(item => item.text || "").join("\n") || "Browser action failed");
    } catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  }
  const tool = (name: string, args: object) => act({ action: "tool", name, args });
  function input(value: object) {
    // Ordered input preserves drag/button and IME events over separate requests.
    queue.current = queue.current.then(async () => {
      if (live.current.mode !== "manual" || !live.current.running) return;
      try { await post({ action: "input", input: value }); } catch (e) { setError((e as Error).message); }
    });
  }

  useEffect(() => {
    const node = screen.current; if (!node) return;
    const measure = () => setScreenSize({ width: node.clientWidth, height: node.clientHeight });
    const view = node.ownerDocument.defaultView as typeof window | null;
    const observer = new (view?.ResizeObserver || ResizeObserver)(measure); observer.observe(node); measure();
    const wheel = (event: WheelEvent) => {
      if (live.current.mode !== "manual" || !live.current.running || live.current.busy) return;
      event.preventDefault();
      input({ kind: "wheel", x: Math.max(-5000, Math.min(5000, Math.round(event.deltaX))), y: Math.max(-5000, Math.min(5000, Math.round(event.deltaY))) });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => { observer.disconnect(); node.removeEventListener("wheel", wheel); };
    // A ProjectEditor owns one project for its lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerWindow]);
  useEffect(() => {
    if (!large) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setLarge(false); };
    const ownerDocument = ownerWindow?.document || document;
    ownerDocument.addEventListener("keydown", escape);
    return () => ownerDocument.removeEventListener("keydown", escape);
  }, [large, ownerWindow]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true, retry: ReturnType<typeof setTimeout>;
    async function stream() {
      try {
        setConnecting(true);
        const next = await api<BrowserState>(endpoint, { method: "POST", body: JSON.stringify({ project, action: "start" }), signal: controller.signal });
        if (!alive) return; setState(next); setError("");
        const response = await fetch(`${endpoint}?project=${encodeURIComponent(project)}`, { headers: { "X-Axercise-Client": "workspace" }, signal: controller.signal, cache: "no-store" });
        if (!response.ok || !response.body) throw new Error("Browser stream disconnected");
        setConnecting(false); setConnected(true);
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = "";
        while (alive) {
          const chunk = await reader.read(); if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const packet = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
            const name = packet.match(/^event: (.+)$/m)?.[1], raw = packet.match(/^data: (.+)$/m)?.[1];
            if (!raw) continue;
            const data = JSON.parse(raw);
            if (name === "state") { setState(data); if (data.url !== "about:blank" && address.current !== address.current?.ownerDocument.activeElement) setURL(data.url); }
            if (name === "frame" && image.current) image.current.src = `data:image/jpeg;base64,${data.image}`;
          }
        }
        if (alive) throw new Error("Browser stream disconnected. Reconnecting…");
      } catch (e) {
        if (!alive) return;
        setConnected(false); setConnecting(false); setError((e as Error).message);
        retry = setTimeout(() => void stream(), 5000);
      }
    }
    void stream();
    return () => { alive = false; clearTimeout(retry); controller.abort(); };
  }, [project, restart]);

  function point(event: React.PointerEvent) {
    const rect = image.current?.getBoundingClientRect(); if (!rect || !rect.width || !rect.height) return;
    return { x: Math.max(0, Math.min(state.viewport.width - 1, (event.clientX - rect.left) * state.viewport.width / rect.width)), y: Math.max(0, Math.min(state.viewport.height - 1, (event.clientY - rect.top) * state.viewport.height / rect.height)) };
  }
  const working = state.busy || pending;
  const manual = state.mode === "manual" && state.running && !working;
  const scale = Math.min(1, Math.max(1, screenSize.width - 24) / state.viewport.width, Math.max(1, screenSize.height - 24) / state.viewport.height);
  return <section className={`code-browser ${large ? "code-browser-large" : ""}`} aria-label="Workspace Browser">
    <header className="browser-heading"><span><Globe size={16} /><strong>Browser</strong><i className={connected ? "connected" : ""} />{state.busy ? <small>{state.tool || "Working…"}</small> : <small>{state.mode === "manual" ? "You have control" : "AI can use this browser"}</small>}</span><div>
      {detached ? <button className="icon-button" title="กลับเข้าเว็บ" aria-label="กลับเข้าเว็บ" onClick={onDock}><PanelRightClose size={16} /></button> : <><button className="icon-button" title="แยก Browser เป็นหน้าต่างใหม่" aria-label="แยก Browser เป็นหน้าต่างใหม่" onClick={() => { setLarge(false); onPopout(); }}><ExternalLink size={16} /></button><button className="icon-button" title={large ? "กลับขนาดเดิม" : "ขยาย Browser"} aria-label={large ? "ย่อ Browser" : "ขยาย Browser"} onClick={() => setLarge(!large)}>{large ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button></>}
      <button className="icon-button" title="ซ่อน Browser โดยให้ AI ทำงานต่อ" aria-label="ซ่อน Browser" onClick={onClose}><X size={16} /></button>
    </div></header>
    <div className="browser-tabs">{state.tabs.map(tab => <button key={tab.index} className={tab.current ? "current" : ""} title={tab.url} disabled={working} onClick={() => void tool("browser_tabs", { action: "select", index: tab.index })}><Globe size={12} /><span>{tab.title || "New tab"}</span></button>)}<button title="แท็บใหม่" aria-label="แท็บใหม่" disabled={working || !state.running} onClick={() => void tool("browser_tabs", { action: "new" })}><Plus size={15} /></button></div>
    <form className="browser-address" onSubmit={event => { event.preventDefault(); let target = url.trim(); if (!/^https?:\/\//i.test(target)) target = "http://" + target; void tool("browser_navigate", { url: target }); }}>
      <button type="button" className="icon-button" aria-label="ย้อนกลับใน Browser" disabled={working || !state.running} onClick={() => void tool("browser_navigate_back", {})}><ArrowLeft size={15} /></button>
      <button type="button" className="icon-button" aria-label="โหลดหน้าใหม่" disabled={working || !state.running} onClick={() => void tool("browser_navigate", { url: state.url })}><RotateCw size={15} /></button>
      <input ref={address} aria-label="Browser URL" value={url} onChange={event => setURL(event.target.value)} placeholder="http://localhost:3000" spellCheck={false} />
      <Button size="sm" disabled={working || !state.running}>Go</Button>
    </form>
    <div className="browser-controls">
      <Button size="sm" variant={state.mode === "manual" ? "default" : "secondary"} disabled={!state.running || pending} onClick={() => void act({ action: "mode", mode: state.mode === "manual" ? "ai" : "manual" })}>{state.mode === "manual" ? <Play size={14} /> : <Hand size={14} />}{state.mode === "manual" ? "คืนให้ AI" : "ควบคุมเอง"}</Button>
      <label><Monitor size={14} /><select aria-label="ขนาดหน้าจอ Browser" value={state.viewport.width} disabled={working || !state.running} onChange={event => void tool("browser_resize", { width: Number(event.target.value), height: Number(event.target.value) <= 430 ? 844 : 800 })}><option value={1280}>Desktop · 1280</option><option value={768}>Tablet · 768</option><option value={390}>Mobile · 390</option>{![1280, 768, 390].includes(state.viewport.width) && <option value={state.viewport.width}>{state.viewport.width}px</option>}</select></label>
      <button className="icon-button" aria-label="ปิดแท็บ Browser ปัจจุบัน" title="ปิดแท็บปัจจุบัน" disabled={working || state.tabs.length < 2} onClick={() => void tool("browser_tabs", { action: "close" })}><X size={14} /></button>
      <button className="icon-button" aria-label="หยุด Browser" title="หยุด Browser โปรเจกต์นี้" disabled={working || !state.running} onClick={() => void act({ action: "stop" })}><Square size={14} /></button>
    </div>
    {error && <div className="browser-error" role="alert">{error.slice(0, 1200)}</div>}
    {windowMessage && <div className="browser-error" role="status">{windowMessage}</div>}
    <div ref={screen} className={`browser-screen ${manual ? "manual" : ""}`}>
      <div className="browser-page" style={{ aspectRatio: `${state.viewport.width}/${state.viewport.height}`, width: state.viewport.width * scale }}
        onContextMenu={event => event.preventDefault()}
        onPointerDown={event => {
          if (!manual) return; event.preventDefault(); keyboard.current?.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId);
          const p = point(event); if (!p) return;
          const last = lastClick.current; const count = Date.now() - last.time < 400 && Math.abs(last.x - p.x) < 5 && Math.abs(last.y - p.y) < 5 ? Math.min(3, last.count + 1) : 1;
          lastClick.current = { ...p, time: Date.now(), count };
          input({ kind: "pointer", phase: "down", ...p, button: ["left", "middle", "right"][event.button] || "left", clickCount: count });
        }} onPointerMove={event => { if (!manual || Date.now() - dragTime.current < 50) return; dragTime.current = Date.now(); const p = point(event); if (p) input({ kind: "pointer", phase: "move", ...p }); }}
        onPointerUp={event => { if (!manual) return; const p = point(event); if (p) input({ kind: "pointer", phase: "up", ...p, button: ["left", "middle", "right"][event.button] || "left", clickCount: lastClick.current.count }); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onPointerCancel={event => { if (manual) { const p = point(event); if (p) input({ kind: "pointer", phase: "up", ...p, button: "left" }); } }}>
        {/* The pixels come from CDP, not an iframe or a second browser. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={image} alt="หน้าจอ Browser ที่ใช้ร่วมกับ AI" draggable={false} />
        <textarea ref={keyboard} className="browser-keyboard" aria-label="พิมพ์ใน Browser" disabled={!manual} autoComplete="off" autoCorrect="off" spellCheck={false}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => { composing.current = false; if (event.currentTarget.value) input({ kind: "text", text: event.currentTarget.value }); event.currentTarget.value = ""; }}
          onInput={event => { if (composing.current) return; const text = event.currentTarget.value; if (text) input({ kind: "text", text }); event.currentTarget.value = ""; }}
          onPaste={event => { event.preventDefault(); const text = event.clipboardData.getData("text/plain"); if (text) input({ kind: "text", text: text.slice(0, 16000) }); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || composing.current || event.key === "Process" || event.keyCode === 229) return;
            if (event.key === "Escape" && large) { event.preventDefault(); setLarge(false); return; }
            if (event.ctrlKey && event.key.toLowerCase() === "l") { event.preventDefault(); address.current?.focus(); return; }
            if (event.ctrlKey && event.key.toLowerCase() === "v") return;
            if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) return;
            if (["Control", "Shift", "Alt", "Meta", "Dead"].includes(event.key)) return;
            event.preventDefault(); const key = event.key === " " ? "Space" : event.key;
            input({ kind: "key", key: [event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key].filter(Boolean).join("+") });
          }} />
      </div>
      {(connecting || !state.running) && <div className="browser-placeholder">{connecting ? <><Loader2 size={26} className="spin" />Connecting Browser…</> : <><Globe size={30} /><p>Browser หยุดอยู่</p><Button size="sm" onClick={() => setRestart(value => value + 1)}>เปิด Browser</Button></>}</div>}
    </div>
    {state.dialog && <form className="browser-dialog" onSubmit={event => { event.preventDefault(); void tool("browser_handle_dialog", { accept: true, ...(state.dialog?.type === "prompt" ? { promptText: dialogText || state.dialog.defaultValue } : {}) }); }}><strong>{state.dialog.type}</strong><p>{state.dialog.message}</p>{state.dialog.type === "prompt" && <input aria-label="คำตอบ Dialog" value={dialogText} onChange={event => setDialogText(event.target.value)} />}<Button size="sm">OK</Button><Button type="button" variant="secondary" size="sm" onClick={() => void tool("browser_handle_dialog", { accept: false })}>Cancel</Button></form>}
    <footer className="browser-help">{state.busy && state.mode === "manual" ? "รอคำสั่งปัจจุบันจบก่อน แล้วคุณจะควบคุมได้" : state.mode === "manual" ? "คลิกในหน้าเพื่อพิมพ์ · วางข้อความและเลื่อนได้" : "ใช้ workspace_browser ใน Codex / Hermes เพื่อทดสอบหน้านี้"}<a href="/docs#code-browser" target="_blank" rel="noreferrer" title="วิธีใช้ Browser"><ExternalLink size={13} /></a></footer>
  </section>;
}
