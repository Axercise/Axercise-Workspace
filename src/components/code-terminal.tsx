"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronUp, ClipboardCopy, ClipboardPaste, CornerDownLeft, Keyboard, MessageSquareText, Minus, MoreHorizontal, Plus, Terminal as TerminalIcon, X } from "lucide-react";
import { api, consumeSSE } from "@/lib/client";
import { clampTerminalFontSize, encodeCtrlChar, encodeSpecialKey, extractBufferText, formatTerminalPaste, shouldAutoFocusTerminal, type TerminalSpecialKey } from "@/lib/terminal-keys";
import { Button } from "./ui/button";
import "@xterm/xterm/css/xterm.css";
import "./code-terminal.css";

const endpoint = "/api/code/terminal";
const headers = { "Content-Type": "application/json", "X-Axercise-Client": "workspace" };
const fontStorageKey = "axercise-code-terminal-font-v1";
type Connection = { id: string; abort: AbortController };
type Sheet = "none" | "compose" | "copy";

function dimensions(term: Terminal) {
  return { cols: Math.max(10, Math.min(400, term.cols)), rows: Math.max(4, Math.min(200, term.rows)) };
}

function request<T>(action: object) {
  return api<T>(endpoint, { method: "POST", body: JSON.stringify(action) });
}

function endConnection(project: string, current: Connection) {
  current.abort.abort();
  void fetch(endpoint, {
    method: "POST", headers, keepalive: true, body: JSON.stringify({ action: "close", project, id: current.id }),
  }).catch(() => {});
}

function allowAutoFocus(win?: Window): boolean {
  const target = win || (typeof window !== "undefined" ? window : undefined);
  if (!target) return false;
  return shouldAutoFocusTerminal({
    viewportWidth: target.innerWidth,
    coarsePointer: target.matchMedia("(pointer: coarse)").matches,
  });
}

function initialFontSize() {
  if (typeof window === "undefined") return 14;
  try {
    const saved = Number(localStorage.getItem(fontStorageKey));
    if (Number.isFinite(saved) && saved >= 10 && saved <= 20) return saved;
  } catch { /* Ignore storage restrictions. */ }
  return window.matchMedia("(max-width: 820px)").matches ? 12 : 14;
}

async function writeClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Fall back to execCommand copy below. */ }
  try {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const ok = document.execCommand("copy");
    helper.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CodeTerminal({ project, label, ownerWindow, visible = true, onClose }: {
  project: string;
  label: string;
  ownerWindow?: Window;
  visible?: boolean;
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const emulator = useRef<Terminal | null>(null);
  const connection = useRef<Connection | null>(null);
  const mounted = useRef(false);
  const fitTerminal = useRef<() => void>(() => {});
  const inputQueue = useRef<Promise<void>>(Promise.resolve());
  const ctrlArmedRef = useRef(false);
  const repeatTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const touchState = useRef<{ y: number; moved: boolean; remainder: number } | null>(null);
  const composeInput = useRef<HTMLTextAreaElement>(null);
  const copyOutput = useRef<HTMLTextAreaElement>(null);

  const [phase, setPhase] = useState<"loading" | "idle" | "starting" | "running">("loading");
  const [message, setMessage] = useState("");
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [extraKeysOpen, setExtraKeysOpen] = useState(false);
  const [keypadVisible, setKeypadVisible] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px), (pointer: coarse)").matches);
  const [fontSize, setFontSize] = useState(initialFontSize);
  const [sheet, setSheet] = useState<Sheet>("none");
  const [composeText, setComposeText] = useState("");
  const [copyBuffer, setCopyBuffer] = useState("");

  useEffect(() => { ctrlArmedRef.current = ctrlArmed; }, [ctrlArmed]);

  const stopRepeat = useCallback(() => {
    if (repeatTimeout.current !== null) { clearTimeout(repeatTimeout.current); repeatTimeout.current = null; }
    if (repeatInterval.current !== null) { clearInterval(repeatInterval.current); repeatInterval.current = null; }
  }, []);

  useEffect(() => stopRepeat, [stopRepeat]);

  const sendRaw = useCallback((data: string) => {
    const current = connection.current;
    if (!current || !data) return;
    // Preserve key and paste order even while an HTTP request is pending.
    for (let offset = 0; offset < data.length; offset += 16384) {
      const chunk = data.slice(offset, offset + 16384);
      inputQueue.current = inputQueue.current.then(async () => {
        if (connection.current === current) await request({ action: "input", project, id: current.id, data: chunk });
      }).catch(() => {
        if (connection.current === current) setMessage("ส่งคำสั่งไม่ได้ ตรวจว่า CMD ยังเปิดอยู่");
      });
    }
  }, [project]);

  const focusDesktopTerminal = useCallback(() => {
    if (allowAutoFocus(ownerWindow)) emulator.current?.focus();
  }, [ownerWindow]);

  const sendSpecial = useCallback((key: TerminalSpecialKey) => {
    const term = emulator.current;
    const sequence = encodeSpecialKey(key, { applicationCursor: !!term?.modes?.applicationCursorKeysMode });
    setCtrlArmed(false);
    sendRaw(sequence);
    focusDesktopTerminal();
  }, [focusDesktopTerminal, sendRaw]);

  const notifyStatus = useCallback((text: string) => {
    setMessage(text);
    setTimeout(() => {
      if (mounted.current) setMessage(current => current === text ? "" : current);
    }, 2400);
  }, []);

  useEffect(() => {
    mounted.current = true;
    let canceled = false, dispose: (() => void) | undefined;
    Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]).then(([{ Terminal }, { FitAddon }]) => {
      if (canceled || !host.current) return;
      const node = host.current;
      const term = new Terminal({
        fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize,
        theme: { background: "#0b0e16", foreground: "#f1f5f9", cursor: "#a5b4fc", selectionBackground: "rgba(99, 102, 241, 0.42)" },
        cursorBlink: true, scrollback: 3000, windowsPty: { backend: "conpty" },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(node);
      emulator.current = term;
      fitTerminal.current = () => {
        if (!node.clientWidth || !node.clientHeight) return;
        term.open(node);
        fit.fit();
      };
      const inputs = term.onData(data => {
        if (ctrlArmedRef.current) {
          const ctrl = encodeCtrlChar(data);
          if (ctrl !== null) {
            ctrlArmedRef.current = false;
            setCtrlArmed(false);
            sendRaw(ctrl);
            return;
          }
          ctrlArmedRef.current = false;
          setCtrlArmed(false);
        }
        sendRaw(data);
      });
      let resizeTimer: ReturnType<typeof setTimeout> | undefined;
      const resized = new ResizeObserver(() => {
        if (!node.clientWidth || !node.clientHeight) return;
        fitTerminal.current();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          const current = connection.current;
          if (current) void request({ action: "resize", project, id: current.id, ...dimensions(term) }).catch(() => {});
        }, 80);
      });
      resized.observe(node);
      if (node.clientWidth && node.clientHeight) fit.fit();
      setPhase("idle");
      dispose = () => {
        clearTimeout(resizeTimer);
        resized.disconnect();
        inputs.dispose();
        term.dispose();
        emulator.current = null;
        fitTerminal.current = () => {};
      };
    }).catch(() => { if (!canceled) setMessage("โหลดตัวแสดง Terminal ไม่สำเร็จ ลองปิดแล้วเปิด Terminal ใหม่"); });
    return () => {
      canceled = true;
      mounted.current = false;
      const current = connection.current;
      connection.current = null;
      if (current) endConnection(project, current);
      dispose?.();
    };
    // Keep one xterm lifecycle per project; fontSize updates live below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, sendRaw]);

  useEffect(() => {
    const term = emulator.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    fitTerminal.current();
    const current = connection.current;
    if (current) void request({ action: "resize", project, id: current.id, ...dimensions(term) }).catch(() => {});
    try { localStorage.setItem(fontStorageKey, String(fontSize)); } catch { /* Ignore storage restrictions. */ }
  }, [fontSize, project]);

  useLayoutEffect(() => {
    if (!visible) return;
    fitTerminal.current();
    const win = ownerWindow || window;
    const frame = win.requestAnimationFrame(() => {
      fitTerminal.current();
      if (sheet === "none") focusDesktopTerminal();
    });
    return () => { win.cancelAnimationFrame(frame); };
  }, [ownerWindow, visible, keypadVisible, extraKeysOpen, sheet, focusDesktopTerminal]);

  useEffect(() => {
    if (sheet === "compose") requestAnimationFrame(() => composeInput.current?.focus());
    if (sheet === "copy") requestAnimationFrame(() => {
      const box = copyOutput.current;
      if (box) box.scrollTop = box.scrollHeight;
    });
  }, [sheet]);

  async function start(mode: "cmd" | "resume") {
    const term = emulator.current;
    if (!term || phase !== "idle") return;
    setPhase("starting");
    setMessage("");
    setSheet("none");
    term.reset();
    let current: Connection | undefined;
    try {
      const { id } = await request<{ id: string }>({ action: "start", project, mode, ...dimensions(term) });
      current = { id, abort: new AbortController() };
      if (!mounted.current) { endConnection(project, current); return; }
      connection.current = current;
      const url = endpoint + "?" + new URLSearchParams({ project, id });
      const response = await fetch(url, { headers, signal: current.abort.signal });
      await consumeSSE(response, (event, value) => {
        if (event === "ready") { setPhase("running"); focusDesktopTerminal(); }
        if (event === "output" && typeof value.data === "string") term.write(value.data);
        if (event === "exit") setMessage(typeof value.code === "number" ? `CMD ปิดแล้ว · exit ${value.code}` : "CMD ปิดแล้ว");
      });
    } catch (error) {
      if (mounted.current && !current?.abort.signal.aborted) setMessage((error as Error).message);
    } finally {
      if (current && connection.current === current) {
        connection.current = null;
        endConnection(project, current);
      }
      if (mounted.current) setPhase("idle");
    }
  }

  async function pasteFromClipboard() {
    if (phase !== "running") return;
    try {
      if (!navigator.clipboard?.readText) throw new Error("no-clipboard");
      const text = await navigator.clipboard.readText();
      if (!text) {
        setSheet("compose");
        notifyStatus("คลิปบอร์ดว่าง · พิมพ์หรือวางในช่องนี้ได้เลย");
        return;
      }
      const payload = formatTerminalPaste(text, !!emulator.current?.modes?.bracketedPasteMode);
      sendRaw(payload);
      focusDesktopTerminal();
      notifyStatus("วางข้อความลง Terminal แล้ว");
    } catch {
      setSheet("compose");
      notifyStatus("เบราว์เซอร์บล็อกการอ่านคลิปบอร์ด · กดวางในช่องนี้แล้วส่งได้เลย");
    }
  }

  async function copyFromTerminal() {
    const term = emulator.current;
    if (!term) return;
    if (term.hasSelection()) {
      const selected = term.getSelection();
      if (selected && await writeClipboard(selected)) {
        term.clearSelection();
        notifyStatus("คัดลอกข้อความที่เลือกแล้ว");
        return;
      }
    }
    const text = extractBufferText(term.buffer.active, 250);
    if (!text) {
      notifyStatus("ยังไม่มีข้อความใน Terminal");
      return;
    }
    setCopyBuffer(text);
    setSheet("copy");
  }

  function closeSheet() {
    composeInput.current?.blur();
    copyOutput.current?.blur();
    setSheet("none");
    focusDesktopTerminal();
  }

  function sendComposed(withEnter: boolean) {
    if (phase !== "running") return;
    const payload = formatTerminalPaste(composeText, !!emulator.current?.modes?.bracketedPasteMode);
    if (payload) sendRaw(payload);
    if (withEnter) sendRaw("\r");
    composeInput.current?.blur();
    setComposeText("");
    setSheet("none");
    focusDesktopTerminal();
  }

  function repeatKeyProps(key: TerminalSpecialKey) {
    return {
      onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
      },
      onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        stopRepeat();
        sendSpecial(key);
        repeatTimeout.current = setTimeout(() => {
          repeatInterval.current = setInterval(() => sendSpecial(key), 75);
        }, 360);
      },
      onPointerUp: stopRepeat,
      onPointerLeave: stopRepeat,
      onPointerCancel: stopRepeat,
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); sendSpecial(key); }
      },
    };
  }

  function instantKeyProps(action: () => void) {
    return {
      onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
      },
      onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        action();
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
      },
    };
  }

  function changeFont(delta: number) {
    setFontSize(size => clampTerminalFontSize(size + delta));
  }

  function scrollLines(lines: number) {
    emulator.current?.scrollLines(lines);
  }

  function scrollToBottom() {
    emulator.current?.scrollToBottom();
  }

  return <section className="code-terminal" aria-label={label}>
    <div className="code-terminal-bar">
      <strong><TerminalIcon size={16} aria-hidden="true" />{label}</strong>
      {phase === "idle" && <>
        <Button variant="secondary" size="sm" onClick={() => void start("cmd")}>เปิด CMD</Button>
        <Button size="sm" onClick={() => void start("resume")}><code>codex resume</code></Button>
      </>}
      {(phase === "starting" || phase === "loading") && <small role="status">{message || "กำลังเปิด Terminal…"}</small>}
      {(phase === "idle" || phase === "running") && message && <small role="status">{message}</small>}
      <div className="code-terminal-controls">
        <button type="button" className="icon-button" title="ลดขนาดตัวอักษร" aria-label="ลดขนาดตัวอักษร Terminal" disabled={fontSize <= 10} onClick={() => changeFont(-1)}><Minus size={15} /></button>
        <button type="button" className="icon-button" title="เพิ่มขนาดตัวอักษร" aria-label="เพิ่มขนาดตัวอักษร Terminal" disabled={fontSize >= 20} onClick={() => changeFont(1)}><Plus size={15} /></button>
        <button type="button" className={`icon-button${keypadVisible ? " active" : ""}`} title="แสดง / ซ่อนแถบคีย์ลัด Terminal" aria-label="แสดงหรือซ่อนแถบคีย์ลัด Terminal" aria-pressed={keypadVisible} onClick={() => setKeypadVisible(value => !value)}><Keyboard size={16} /></button>
        <button type="button" className="icon-button" title="ปิด CMD และ Terminal" aria-label="ปิด CMD และ Terminal" onClick={onClose}><X size={17} /></button>
      </div>
    </div>

    <div
      className="code-terminal-screen"
      ref={host}
      onTouchStart={event => {
        if (event.touches.length !== 1) return;
        touchState.current = { y: event.touches[0].clientY, moved: false, remainder: 0 };
      }}
      onTouchMove={event => {
        const state = touchState.current;
        if (!state || event.touches.length !== 1) return;
        const nextY = event.touches[0].clientY;
        const delta = state.y - nextY;
        if (!state.moved && Math.abs(delta) < 12) return;
        state.moved = true;
        state.y = nextY;
        const pxPerLine = Math.max(14, fontSize * 1.35);
        state.remainder += delta;
        const lines = Math.trunc(state.remainder / pxPerLine);
        if (lines !== 0) {
          state.remainder -= lines * pxPerLine;
          emulator.current?.scrollLines(lines);
        }
      }}
      onTouchEnd={() => {
        const state = touchState.current;
        touchState.current = null;
        if (state && !state.moved && sheet === "none") emulator.current?.focus();
      }}
    />

    {sheet === "compose" && <div className="code-terminal-sheet" role="region" aria-label="พิมพ์หรือวางข้อความลง Terminal">
      <div className="code-terminal-sheet-head">
        <strong>พิมพ์ / วางข้อความเข้า Terminal</strong>
        <button type="button" className="icon-button" aria-label="ปิดช่องพิมพ์ข้อความ" onClick={closeSheet}><X size={16} /></button>
      </div>
      <textarea
        ref={composeInput}
        rows={3}
        value={composeText}
        onChange={event => setComposeText(event.target.value)}
        placeholder="วางคำสั่ง หรือพิมพ์ข้อความภาษาไทย / หลายบรรทัด…"
      />
      <div className="code-terminal-sheet-actions">
        <Button type="button" size="sm" variant="secondary" disabled={!composeText} onClick={() => sendComposed(false)}>วางลง Terminal</Button>
        <Button type="button" size="sm" disabled={!composeText} onClick={() => sendComposed(true)}>ส่ง + Enter</Button>
      </div>
    </div>}

    {sheet === "copy" && <div className="code-terminal-sheet" role="region" aria-label="เลือกและคัดลอกข้อความจาก Terminal">
      <div className="code-terminal-sheet-head">
        <strong>เลือก / คัดลอกผลลัพธ์จาก Terminal</strong>
        <button type="button" className="icon-button" aria-label="ปิดหน้าต่างคัดลอก" onClick={closeSheet}><X size={16} /></button>
      </div>
      <textarea ref={copyOutput} className="code-terminal-copy-box" rows={7} readOnly value={copyBuffer} />
      <div className="code-terminal-sheet-actions">
        <Button type="button" size="sm" variant="secondary" onClick={() => {
          const tail = copyBuffer.split("\n").slice(-30).join("\n");
          void writeClipboard(tail).then(ok => { notifyStatus(ok ? "คัดลอก 30 บรรทัดล่าสุดแล้ว" : "คัดลอกไม่สำเร็จ · ลองลากเลือกเองในช่องด้านบน"); setSheet("none"); });
        }}>คัดลอก 30 บรรทัดล่าสุด</Button>
        <Button type="button" size="sm" onClick={() => {
          void writeClipboard(copyBuffer).then(ok => { notifyStatus(ok ? "คัดลอกข้อความทั้งหมดแล้ว" : "คัดลอกไม่สำเร็จ · ลองลากเลือกเองในช่องด้านบน"); setSheet("none"); });
        }}>คัดลอกทั้งหมด</Button>
      </div>
    </div>}

    {keypadVisible && <div className="code-terminal-keypad" role="toolbar" aria-label="แถบปุ่มควบคุม Terminal">
      <div className="code-terminal-utility-row">
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => { void pasteFromClipboard(); })} title="วางจากคลิปบอร์ด"><ClipboardPaste size={14} aria-hidden="true" /><span>วาง</span></button>
        <button type="button" {...instantKeyProps(() => { void copyFromTerminal(); })} title="คัดลอกข้อความ"><ClipboardCopy size={14} aria-hidden="true" /><span>คัดลอก</span></button>
        <button type="button" className={sheet === "compose" ? "active" : ""} disabled={phase !== "running"} onClick={() => { if (sheet === "compose") closeSheet(); else setSheet("compose"); }} title="พิมพ์หรือวางข้อความภาษาไทย"><MessageSquareText size={14} aria-hidden="true" /><span>พิมพ์</span></button>
        <button type="button" {...instantKeyProps(() => scrollLines(-10))} title="เลื่อนดูข้อความด้านบน" aria-label="เลื่อนขึ้น"><ChevronUp size={15} aria-hidden="true" /></button>
        <button type="button" {...instantKeyProps(() => scrollLines(10))} title="เลื่อนลง" aria-label="เลื่อนลง"><ChevronDown size={15} aria-hidden="true" /></button>
        <button type="button" {...instantKeyProps(scrollToBottom)} title="ไปบรรทัดล่าสุด">ล่างสุด</button>
        <button type="button" className={extraKeysOpen ? "active" : ""} aria-pressed={extraKeysOpen} {...instantKeyProps(() => setExtraKeysOpen(value => !value))} title="ปุ่มลัดเพิ่มเติม"><MoreHorizontal size={15} aria-hidden="true" /><span>เพิ่ม</span></button>
      </div>

      {extraKeysOpen && <div className="code-terminal-extra-row" aria-label="ปุ่มลัดเพิ่มเติม">
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("shift-tab"))}>S-Tab</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("home"))}>Home</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("end"))}>End</button>
        <button type="button" disabled={phase !== "running"} {...repeatKeyProps("pgup")}>PgUp</button>
        <button type="button" disabled={phase !== "running"} {...repeatKeyProps("pgdn")}>PgDn</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("space"))}>Space</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-d"))}>^D</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-l"))}>^L</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-r"))}>^R</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-a"))}>^A</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-e"))}>^E</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-u"))}>^U</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-z"))}>^Z</button>
      </div>}

      <div className="code-terminal-key-row" aria-label="ปุ่มลูกศรและปุ่มควบคุมหลัก">
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("esc"))}>Esc</button>
        <button type="button" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("tab"))}>Tab</button>
        <button type="button" className={ctrlArmed ? "active" : ""} aria-pressed={ctrlArmed} disabled={phase !== "running"} {...instantKeyProps(() => { setCtrlArmed(value => !value); focusDesktopTerminal(); })}>Ctrl</button>
        <button type="button" className="danger" disabled={phase !== "running"} {...instantKeyProps(() => sendSpecial("ctrl-c"))}>^C</button>
        <button type="button" disabled={phase !== "running"} aria-label="ลูกศรซ้าย" {...repeatKeyProps("left")}><ArrowLeft size={16} aria-hidden="true" /></button>
        <button type="button" disabled={phase !== "running"} aria-label="ลูกศรลง" {...repeatKeyProps("down")}><ArrowDown size={16} aria-hidden="true" /></button>
        <button type="button" disabled={phase !== "running"} aria-label="ลูกศรขึ้น" {...repeatKeyProps("up")}><ArrowUp size={16} aria-hidden="true" /></button>
        <button type="button" disabled={phase !== "running"} aria-label="ลูกศรขวา" {...repeatKeyProps("right")}><ArrowRight size={16} aria-hidden="true" /></button>
        <button type="button" className="primary" disabled={phase !== "running"} aria-label="Enter" {...instantKeyProps(() => sendSpecial("enter"))}><CornerDownLeft size={16} aria-hidden="true" /></button>
      </div>
    </div>}
  </section>;
}
