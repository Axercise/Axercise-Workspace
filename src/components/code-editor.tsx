"use client";

import { useEffect, useRef, useState } from "react";
import type * as Monaco from "monaco-editor";

type Engine = typeof Monaco;
type Loader = ((modules: string[], ready: () => void, error: (error: unknown) => void) => void) & {
  config: (value: { paths: Record<string, string> }) => void;
};
let loading: Promise<Engine> | undefined;

function loadMonaco() {
  const host = window as typeof window & { monaco?: Engine; require?: Loader };
  if (host.monaco) return Promise.resolve(host.monaco);
  if (!loading) {
    loading = new Promise<Engine>((resolve, reject) => {
      const script = document.createElement("script");
      const fail = (error: unknown) => { script.remove(); reject(error); };
      script.src = "/code-assets/loader.js";
      script.onerror = fail;
      script.onload = () => {
        if (!host.require?.config) { fail(new Error()); return; }
        host.require.config({ paths: { vs: "/code-assets" } });
        host.require(["vs/editor/editor.main"], () => {
          if (host.monaco) resolve(host.monaco);
          else fail(new Error());
        }, fail);
      };
      document.head.append(script);
    }).catch(error => { loading = undefined; throw error; });
  }
  return loading;
}

export function CodeEditor({ path, value, original, readOnly, onChange, inlineDiff = false, compact = false, reveal, onBrowse }: {
  path: string; value: string; original?: string; readOnly?: boolean; onChange: (value: string) => void;
  inlineDiff?: boolean; compact?: boolean; reveal?: { line: number; token: number }; onBrowse?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef({ value, onChange });
  const model = useRef<Monaco.editor.ITextModel | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const fallback = useRef<HTMLTextAreaElement>(null);
  const latestReveal = useRef(reveal);
  latestReveal.current = reveal;
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "fallback">("loading");
  const comparing = original !== undefined;
  useEffect(() => { current.current = { value, onChange }; }, [value, onChange]);

  useEffect(() => {
    let alive = true;
    let dispose: (() => void) | undefined;
    setStatus("loading");
    loadMonaco().then(engine => {
      if (!alive || !host.current) return;
      const uri = engine.Uri.from({ scheme: "inmemory", path: "/project/" + path, query: crypto.randomUUID() });
      const modified = engine.editor.createModel(current.current.value, undefined, uri);
      const options = {
        automaticLayout: true, readOnly, fontSize: compact ? 13 : 14, theme: "vs-dark",
        minimap: { enabled: false }, scrollBeyondLastLine: false,
        ...(compact ? { wordWrap: "on" as const, lineNumbersMinChars: 3, glyphMargin: false, folding: false } : {}),
      };
      let editor: Monaco.editor.IStandaloneCodeEditor | Monaco.editor.IStandaloneDiffEditor;
      let before: Monaco.editor.ITextModel | undefined;
      let diffChanges: Monaco.IDisposable | undefined;
      if (original !== undefined) {
        before = engine.editor.createModel(original, modified.getLanguageId());
        const diff = engine.editor.createDiffEditor(host.current, { ...options, originalEditable: false, renderSideBySide: !inlineDiff, ignoreTrimWhitespace: false, renderOverviewRuler: !inlineDiff });
        diff.setModel({ original: before, modified });
        editor = diff;
        editorRef.current = diff.getModifiedEditor();
        diffChanges = diff.onDidUpdateDiff(() => revealEditor());
      } else {
        editor = engine.editor.create(host.current, { ...options, model: modified, ariaLabel: "แก้โค้ด " + path });
        editorRef.current = editor;
      }
      const changes = modified.onDidChangeContent(() => current.current.onChange(modified.getValue(undefined, true)));
      model.current = modified;
      engineRef.current = engine;
      dispose = () => { changes.dispose(); diffChanges?.dispose(); editor.dispose(); modified.dispose(); before?.dispose(); model.current = null; editorRef.current = null; engineRef.current = null; };
      setGeneration(value => value + 1);
      setStatus("ready");
    }).catch(() => { if (alive) setStatus("fallback"); });
    return () => { alive = false; dispose?.(); };
  }, [path, original, readOnly, inlineDiff, compact]);

  useEffect(() => {
    const textModel = model.current;
    if (textModel && textModel.getValue(undefined, true) !== value) textModel.setValue(value);
  }, [value]);

  function revealEditor() {
    const target = latestReveal.current;
    if (!target) return;
    const editor = editorRef.current, engine = engineRef.current;
    if (editor && engine) {
      const line = Math.max(1, Math.min(target.line, editor.getModel()?.getLineCount() || 1));
      editor.revealLineInCenter(line, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? engine.editor.ScrollType.Immediate : engine.editor.ScrollType.Smooth);
      editor.setPosition({ lineNumber: line, column: 1 });
    }
  }
  useEffect(() => {
    if (!reveal) return;
    if (status === "ready") revealEditor();
    else if (status === "fallback" && fallback.current) {
      fallback.current.scrollTop = Math.max(0, (reveal.line - 1) * 22.4 - fallback.current.clientHeight / 2);
    }
  }, [reveal, status, value, generation]);

  return <div className="code-editor" onWheelCapture={onBrowse} onPointerDownCapture={onBrowse} onKeyDownCapture={event => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) onBrowse?.(); }}>
    <div ref={host} className="code-monaco" aria-hidden={status !== "ready"} />
    {status === "loading" && <p className="code-editor-message" role="status">กำลังเปิดตัวแก้โค้ด…</p>}
    {status === "fallback" && <div className="code-editor-fallback">
      <p role="status">เปิด Monaco ไม่สำเร็จ กำลังใช้ตัวแก้ข้อความ</p>
      <div>
        {comparing && <textarea aria-label="โค้ดก่อนแก้" readOnly spellCheck={false} value={original} />}
        <textarea ref={fallback} aria-label="โค้ดปัจจุบัน" readOnly={readOnly} spellCheck={false} value={value} onChange={e => onChange(e.target.value)} />
      </div>
    </div>}
  </div>;
}
