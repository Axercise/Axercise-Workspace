"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileCode2, Loader2, Pause, Play, Radio, RotateCw, SkipForward } from "lucide-react";
import { api, consumeSSE } from "@/lib/client";
import type { CodeChange, CodeFile } from "@/lib/code-project";
import { initialCodeFollow, nextCodeChange, receiveCodeChange, resumeCodeFollow, type CodeFollowSnapshot } from "@/lib/code-follow";
import { CodeEditor } from "./code-editor";
import { Button } from "./ui/button";
import "./code-follow.css";

export function CodeFollow({ project, initialFile, requestedFile, onFileChange }: {
  project: string; initialFile: string; requestedFile?: { path: string; token: number }; onFileChange: (path: string) => void;
}) {
  const [state, setState] = useState(initialCodeFollow);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [viewToken, setViewToken] = useState(0);
  const [opening, setOpening] = useState(false);
  const stateRef = useRef(state);
  const initial = useRef(initialFile);
  const request = useRef(0);
  stateRef.current = state;
  const pause = useCallback(() => setState(value => value.paused ? value : { ...value, paused: true }), []);

  useEffect(() => {
    const abort = new AbortController();
    let alive = true;
    setConnected(false); setError("");
    void (async () => {
      try {
        const response = await fetch(`/api/code/watch?project=${encodeURIComponent(project)}`, { headers: { "X-Axercise-Client": "workspace" }, cache: "no-store", signal: abort.signal });
        await consumeSSE(response, (event, value) => {
          if (!alive) return;
          if (event === "ready") { setConnected(true); setNotice(value.limited ? "ติดตามบางส่วน: สูงสุด 4,000 ไฟล์ / 16 MB ต่อหน้า" : ""); }
          if (event === "change") setState(previous => receiveCodeChange(previous, value as CodeChange));
          if (event === "notice") setNotice(String(value.message || ""));
          if (event === "watch-error") setError(String(value.message || "การติดตามไฟล์หยุดลง"));
        });
        if (alive) { setConnected(false); setError(current => current || "การเชื่อมต่อหยุดลง กดเชื่อมต่อใหม่เพื่อเริ่มติดตามต่อ"); }
      } catch (cause) {
        if (alive) { setConnected(false); setError((cause as Error).message); }
      }
    })();
    return () => { alive = false; abort.abort(); };
  }, [project, retry]);

  useEffect(() => { if (state.display) onFileChange(state.display.path); }, [state.display?.path, onFileChange]);

  // Browsing selects an immutable snapshot while the stream keeps receiving
  // writes. It never replaces any draft in the ordinary editor.
  useEffect(() => {
    const path = requestedFile?.path || initial.current;
    if (!path) return;
    const token = ++request.current, manual = !!requestedFile;
    if (manual) pause();
    const stored = stateRef.current.files.find(item => item.path === path);
    if (manual && stored) { setState(previous => ({ ...previous, paused: true, display: stored })); setViewToken(value => value + 1); return; }
    const abort = new AbortController();
    setOpening(true);
    void api<CodeFile>(`/api/code?action=file&project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`, { signal: abort.signal }).then(file => {
      if (token !== request.current || abort.signal.aborted) return;
      const snapshot: CodeFollowSnapshot = { path, file, before: file.content, original: file.content, line: 1, sequence: 0, kind: "modified", at: Date.now() };
      setState(previous => manual ? { ...previous, paused: true, display: previous.files.find(item => item.path === path) || snapshot } : previous.display ? previous : { ...previous, display: snapshot });
      setViewToken(value => value + 1);
    }).catch(cause => { if (!abort.signal.aborted) setNotice(cause.message); }).finally(() => { if (!abort.signal.aborted) setOpening(false); });
    return () => abort.abort();
  }, [project, requestedFile, pause]);

  const displayed = state.display;
  const reveal = displayed ? { line: displayed.line, token: viewToken + displayed.sequence } : undefined;
  // Preserve the same object while paused; a fresh reveal object would scroll
  // the editor back every time a background update arrives.
  const revealRef = useRef(reveal);
  if (!state.paused && (revealRef.current?.line !== reveal?.line || revealRef.current?.token !== reveal?.token)) revealRef.current = reveal;
  const displayedRef = useRef(displayed);
  if (displayedRef.current !== displayed) { displayedRef.current = displayed; revealRef.current = reveal; }

  return <div className="code-follow" aria-label="ติดตามการแก้โค้ด" data-follow-mode={state.paused ? "paused" : "live"}>
    <div className="code-follow-controls">
      <span className={`code-follow-badge ${connected ? "connected" : ""}`}>{connected ? <Radio size={14} /> : error ? <RotateCw size={14} /> : <Loader2 size={14} className="spin" />}{state.paused ? "พักอ่าน" : connected ? "LIVE" : error ? "ขาดการเชื่อมต่อ" : "กำลังเตรียมไฟล์"}</span>
      {state.paused ? <Button size="sm" onClick={() => { setState(resumeCodeFollow); setViewToken(value => value + 1); }}><Play size={14} />ติดตามล่าสุด{state.pending.length > 0 && <span> ({state.pending.length})</span>}</Button>
        : <Button size="sm" variant="secondary" onClick={pause} title="หยุดเฉพาะการเลื่อนและเปลี่ยนภาพโค้ด Terminal และ AI ยังทำงานต่อ"><Pause size={14} />พักการติดตาม</Button>}
      {state.paused && <Button size="sm" variant="secondary" disabled={!state.pending.length} onClick={() => { setState(nextCodeChange); setViewToken(value => value + 1); }}><SkipForward size={14} />จุดถัดไป</Button>}
      {error && <Button size="sm" variant="secondary" onClick={() => setRetry(value => value + 1)}>เชื่อมต่อใหม่</Button>}
    </div>
    <p className="code-follow-hint">{state.paused ? "ภาพโค้ดค้างไว้ให้อ่าน · AI / Terminal ยังทำงานต่อ" : "ตามไฟล์ที่บันทึกบนดิสก์ · เลื่อนหรือคลิกโค้ดเพื่อพักอ่าน"}<span>อ่านอย่างเดียว · ปิดติดตามเพื่อแก้โค้ดเอง</span></p>
    {(notice || error) && <p className="code-follow-notice" role="status">{error || notice}</p>}
    {state.files.length > 0 && <div className="code-follow-files" aria-label="ไฟล์ที่เปลี่ยนระหว่างติดตาม">{state.files.slice(-8).map(item => <button key={item.path} aria-pressed={item.path === displayed?.path} title={item.path} onClick={() => { setState(previous => ({ ...previous, paused: true, display: item })); setViewToken(value => value + 1); }}><FileCode2 size={13} />{item.path.split("/").at(-1)}</button>)}</div>}
    {displayed ? <>
      <div className="code-follow-file" title={displayed.path}><code>{displayed.path}</code><span>{displayed.kind === "deleted" ? "ไฟล์ถูกลบ" : `บรรทัด ${displayed.line}`}</span></div>
      <CodeEditor path={displayed.path} value={displayed.file?.content || ""} original={displayed.original} inlineDiff readOnly reveal={revealRef.current} onBrowse={pause} onChange={() => {}} />
      <div className="code-follow-legend"><i />สีเขียว: เพิ่มหรือแก้จากตอนเริ่มติดตาม · สีแดง: ลบออก</div>
    </> : <div className="code-empty"><FileCode2 size={30} /><p>{opening ? "กำลังเปิดไฟล์…" : "รอการแก้ไฟล์จาก AI หรือ Terminal"}</p><small>เปิด Terminal แล้วใช้ Codex ได้ตามปกติ</small></div>}
  </div>;
}
