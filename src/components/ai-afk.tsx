"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { Moon } from "lucide-react";
import "./ai-afk.css";

export const AFK_EVENT = "axercise:afk";
/** Opens the global AFK screen from any page. Call it inside a click/keyboard handler so fullscreen is allowed. */
export function openAfk() { window.dispatchEvent(new Event(AFK_EVENT)); }

const CYCLE_MS = 4600;

type BodyKind = "round" | "block" | "whale";
type MouthKind = "smile" | "cat" | "grin";
type Mascot = {
  id: string; name: string; maker: string;
  colors: [string, string]; glow: string;
  body?: BodyKind; mouth?: MouthKind;
  ink?: string; blush?: string; wing?: string; paw?: string; stroke?: string;
  emblem: ReactNode; top?: ReactNode; back?: ReactNode; front?: ReactNode;
};

const W = { stroke: "#fff", strokeWidth: 3.1, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };
const sparkle = "M0-14C1.6-4.2 4.2-1.6 14 0C4.2 1.6 1.6 4.2 0 14C-1.6 4.2-4.2 1.6-14 0C-4.2-1.6-1.6-4.2 0-14Z";

// Original cute flying chibi mascots inspired by each assistant's signature palette and motif.
const MASCOTS: Mascot[] = [
  {
    id: "chatgpt", name: "ChatGPT", maker: "OpenAI", colors: ["#34e0a1", "#0c875c"], glow: "#10a37f", paw: "#0f9466",
    emblem: <g {...W}>{[0, 60, 120].map(r => <ellipse key={r} rx="13" ry="5.4" transform={`rotate(${r})`} />)}</g>,
    top: <><path d="M110 51V32" stroke="#0c875c" strokeWidth="4.5" strokeLinecap="round" /><circle className="ai-afk-antenna" cx="110" cy="26" r="8" fill="#ecfdf5" stroke="#0c875c" strokeWidth="3.2" /><circle cx="107.5" cy="23.5" r="2.2" fill="#34e0a1" /></>,
  },
  {
    id: "gemini", name: "Gemini", maker: "Google", colors: ["#5c9aff", "#bc6bff"], glow: "#7c6cff", paw: "#7b6dff",
    emblem: <path d={sparkle} fill="#fff" />,
    top: <g fill="#fde68a" className="ai-afk-twinkle"><path d={sparkle} transform="translate(72 48) scale(.72)" /><path d={sparkle} transform="translate(148 44) scale(.92)" /><circle cx="110" cy="34" r="3.6" fill="#fff" /></g>,
  },
  {
    id: "claude", name: "Claude", maker: "Anthropic", colors: ["#f5ab8a", "#c9643f"], glow: "#d97757", paw: "#c9643f",
    emblem: <g {...W} strokeWidth={3.3}>{[0, 45, 90, 135, 180, 225, 270, 315].map(r => <path key={r} d="M0-4.2V-13.5" transform={`rotate(${r})`} />)}</g>,
    top: <g stroke="#ffe4d6" strokeWidth="4.5" strokeLinecap="round"><path d="M110 47V32" /><path d="M92 52l-7-11" /><path d="M128 52l7-11" /></g>,
  },
  {
    id: "qwen", name: "Qwen", maker: "Alibaba Cloud", colors: ["#a395ff", "#5a3fd6"], glow: "#7c5cff", mouth: "cat", paw: "#5a3fd6",
    emblem: <g><path d="M0-13.5L12-6.8V6.8L0 13.5L-12 6.8V-6.8Z" {...W} /><circle r="4" fill="#fff" /></g>,
    back: <g fill="#5a3fd6"><path d="M64 78L69 36L100 58Z" /><path d="M156 78L151 36L120 58Z" /><path d="M72 67L74 47L89 58Z" fill="#ddd6fe" /><path d="M148 67L146 47L131 58Z" fill="#ddd6fe" /></g>,
  },
  {
    id: "deepseek", name: "DeepSeek", maker: "DeepSeek", colors: ["#80a5ff", "#3152e0"], glow: "#4d6bfe", body: "whale", paw: "#3152e0",
    emblem: <path d="M-14 2q7-9 14 0t14 0" {...W} />,
    back: <path d="M162 140c18-2 31-14 37-30 6 18 0 38-16 46 12 4 18 14 18 26-16-10-30-14-41-16Z" fill="#3152e0" />,
    top: <g className="ai-afk-spout" fill="#bae6fd"><path d="M110 56c0-11-7-18-14-22M110 56c0-11 7-18 14-22M110 56V32" stroke="#93c5fd" strokeWidth="3.8" strokeLinecap="round" fill="none" /><circle cx="94" cy="30" r="3.8" /><circle cx="126" cy="30" r="3.8" /><circle cx="110" cy="25" r="4.2" /></g>,
  },
  {
    id: "grok", name: "Grok", maker: "xAI", colors: ["#3a3c47", "#0b0c10"], glow: "#cbd5e1", ink: "#f8fafc", wing: "#e2e8f0", paw: "#27272a", stroke: "#71717a",
    emblem: <path d="M-10-10L10 10M10-10L-10 10" {...W} strokeWidth={3.6} />,
    top: <ellipse className="ai-afk-halo" cx="110" cy="38" rx="30" ry="8" stroke="#f1f5f9" strokeWidth="3.2" fill="none" />,
  },
  {
    id: "llama", name: "Llama", maker: "Meta", colors: ["#f9e6cc", "#d8b489"], glow: "#3b82f6", ink: "#6b4a2b", wing: "#fff5e8", paw: "#c99f72", stroke: "#c49b6c",
    emblem: <path d="M0 0C-4-7-14-7-14 0S-4 7 0 0 4-7 14 0 4 7 0 0Z" stroke="#1d4ed8" strokeWidth="3.2" fill="none" strokeLinejoin="round" />,
    back: <g fill="#e4c69f" stroke="#c49b6c" strokeWidth="2.5"><path d="M77 70C67 42 69 20 82 18c9 0 11 23 13 44Z" /><path d="M143 70c10-28 8-50-5-52-9 0-11 23-13 44Z" /><path d="M80 56c-5-16-4-28 2-29 4 0 6 12 7 25Z" fill="#fbcfe8" stroke="none" /><path d="M140 56c5-16 4-28-2-29-4 0-6 12-7 25Z" fill="#fbcfe8" stroke="none" /></g>,
    top: <g fill="#fff8ee" stroke="#c49b6c" strokeWidth="2.2"><circle cx="97" cy="52" r="10" /><circle cx="110" cy="47" r="11" /><circle cx="123" cy="52" r="9.5" /></g>,
  },
  {
    id: "mistral", name: "Mistral", maker: "Mistral AI", colors: ["#ffd045", "#ff6814"], glow: "#ff8a00", body: "block", paw: "#ea580c",
    emblem: <g>{[["#fff7d6", -12], ["#ffe08a", -4], ["#fff", 4]].map(([c, y]) => [-12, -4, 4].map(x => <rect key={`${x}${y}`} x={x} y={Number(y)} width="7" height="7" rx="1.5" fill={String(c)} />))}</g>,
    top: <g><rect x="72" y="38" width="76" height="16" rx="8" fill="#fff3d1" /><rect x="72" y="38" width="76" height="6.5" rx="3" fill="#ff6814" /><circle cx="110" cy="34" r="6.5" fill="#ff6814" /></g>,
  },
  {
    id: "copilot", name: "Copilot", maker: "Microsoft", colors: ["#38bdf8", "#d946ef"], glow: "#8b7bff", paw: "#7c3aed",
    emblem: <g><circle cx="-5.5" r="8" fill="#fff" opacity=".92" /><circle cx="5.5" r="8" fill="#fff" opacity=".62" /></g>,
    top: <g><path d="M52 75c20-12 96-12 116 0" stroke="#1e293b" strokeWidth="6" fill="none" strokeLinecap="round" /><circle cx="88" cy="69" r="15" fill="#bae6fd" stroke="#1e293b" strokeWidth="4.8" /><circle cx="132" cy="69" r="15" fill="#f5d0fe" stroke="#1e293b" strokeWidth="4.8" /><circle cx="83" cy="64" r="4" fill="#fff" /><circle cx="127" cy="64" r="4" fill="#fff" /></g>,
  },
  {
    id: "perplexity", name: "Perplexity", maker: "Perplexity", colors: ["#52d9de", "#187a84"], glow: "#20b8cd", paw: "#187a84",
    emblem: <path d="M0-13V13M-11-7L11 7M11-7L-11 7" {...W} />,
    top: <g className="ai-afk-antenna"><path d="M103 27c0-6 14-6 14 0 0 4.5-7 5.5-7 10" stroke="#a5f3fc" strokeWidth="4.2" strokeLinecap="round" fill="none" /><circle cx="110" cy="43" r="2.6" fill="#a5f3fc" /></g>,
  },
  {
    id: "kimi", name: "Kimi", maker: "Moonshot AI", colors: ["#3d517a", "#0d1426"], glow: "#60a5fa", ink: "#e2e8f0", wing: "#dbeafe", paw: "#1e293b", stroke: "#64748b",
    emblem: <path d="M4-12a12 12 0 1 0 9 19A10 10 0 1 1 4-12Z" fill="#fde68a" />,
    top: <g className="ai-afk-twinkle"><path d={sparkle} transform="translate(138 42) scale(.76)" fill="#fde68a" /><circle cx="84" cy="44" r="3" fill="#bfdbfe" /></g>,
  },
  {
    id: "huggingface", name: "Hugging Face", maker: "Hugging Face", colors: ["#fde047", "#f59e0b"], glow: "#facc15", mouth: "grin", paw: "#d97706", blush: "#fb7185",
    emblem: <path d="M0 10C-10 3-14-3-11-8c3-4 8-2 11 2 3-4 8-6 11-2 3 5-1 11-11 18Z" fill="#fff" opacity=".9" />,
    front: <g fill="#fde047" stroke="#d97706" strokeWidth="2.8" strokeLinejoin="round"><path d="M54 128c-10-4-14-14-8-20 4-4 10 0 12 5 2-6 8-6 10 0 2 6-3 17-14 15Z" /><path d="M166 128c10-4 14-14 8-20-4-4-10 0-12 5-2-6-8-6-10 0-2 6 3 17 14 15Z" /></g>,
  },
  {
    id: "cursor", name: "Cursor", maker: "Anysphere", colors: ["#818cf8", "#312e81"], glow: "#818cf8", body: "block", paw: "#3730a3", stroke: "#a5b4fc",
    emblem: <path d="M-7-12L11 1L1 3L-3 12Z" fill="#fff" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />,
    top: <g className="ai-afk-twinkle"><path d="M110 26L119 36L110 46L101 36Z" fill="#e0e7ff" stroke="#818cf8" strokeWidth="2.5" /></g>,
  },
  {
    id: "hermes", name: "Hermes", maker: "Axercise", colors: ["#6366f1", "#312e81"], glow: "#a855f7", wing: "#fde68a", paw: "#4338ca",
    emblem: <path d="M2-13L-9 1H-1L-3 13L9-1H1Z" fill="#fde68a" />,
    top: <g><path d="M84 55C88 38 132 38 136 55Z" fill="#fbbf24" stroke="#fef08a" strokeWidth="2.2" /><path d="M84 50C70 40 62 32 66 26c6 2 14 6 20 14Z" fill="#fef08a" /><path d="M136 50c14-10 22-18 18-24-6 2-14 6-20 14Z" fill="#fef08a" /></g>,
  },
];

function Body({ kind = "round", fill, stroke }: { kind?: BodyKind; fill: string; stroke?: string }) {
  const s = stroke ? { stroke, strokeWidth: 2.5 } : {};
  if (kind === "block") return <rect x="50" y="54" width="120" height="118" rx="34" fill={fill} {...s} />;
  if (kind === "whale") return <path d="M48 120c0-36 28-66 66-66 34 0 58 26 58 60 0 36-28 60-64 60-36 0-60-22-60-54Z" fill={fill} {...s} />;
  return <circle cx="110" cy="112" r="62" fill={fill} {...s} />;
}

function Mouth({ kind = "smile", ink }: { kind?: MouthKind; ink: string }) {
  if (kind === "cat") return <path d="M98 125q6 6 12 0q6 6 12 0" stroke={ink} strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round" />;
  if (kind === "grin") return <path d="M99 122q11 13 22 0Z" fill="#f43f5e" stroke={ink} strokeWidth="2.8" strokeLinejoin="round" />;
  return <path d="M102 125q8 8 16 0" stroke={ink} strokeWidth="3.2" strokeLinecap="round" />;
}

function MascotArt({ m }: { m: Mascot }) {
  const grad = `afk-body-${m.id}`, ink = m.ink || "#1e293b", paw = m.paw || m.colors[1];
  return <svg className="ai-afk-mascot" viewBox="0 0 220 220" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={grad} x1="50" y1="46" x2="170" y2="178" gradientUnits="userSpaceOnUse"><stop stopColor={m.colors[0]} /><stop offset="1" stopColor={m.colors[1]} /></linearGradient>
      <radialGradient id={`${grad}-shine`} cx=".34" cy=".26" r=".62"><stop stopColor="#fff" stopOpacity=".52" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
    </defs>
    {m.back}
    <g className="ai-afk-wing ai-afk-wing-left">
      <path d="M55 112C33 90 12 96 14 113c2 14 21 17 40 7Z" fill={m.wing || "#fff"} opacity=".92" />
      <path d="M54 120c-16 2-28 11-23 19 4 7 17 4 28-8Z" fill={m.wing || "#fff"} opacity=".72" />
    </g>
    <g className="ai-afk-wing ai-afk-wing-right">
      <path d="M165 112c22-22 43-16 41 1-2 14-21 17-40 7Z" fill={m.wing || "#fff"} opacity=".92" />
      <path d="M166 120c16 2 28 11 23 19-4 7-17 4-28-8Z" fill={m.wing || "#fff"} opacity=".72" />
    </g>
    <g className="ai-afk-paws" fill={paw}>
      <ellipse cx="90" cy="176" rx="11" ry="7.5" transform="rotate(-12 90 176)" />
      <ellipse cx="130" cy="176" rx="11" ry="7.5" transform="rotate(12 130 176)" />
    </g>
    <Body kind={m.body} fill={`url(#${grad})`} stroke={m.stroke} />
    <Body kind={m.body} fill={`url(#${grad}-shine)`} />
    {m.top}
    <g className="ai-afk-eyes">
      <ellipse cx="89" cy="106" rx="11.5" ry="13.5" fill="#fff" /><ellipse cx="131" cy="106" rx="11.5" ry="13.5" fill="#fff" />
      <circle cx="91" cy="108.5" r="7" fill="#0f172a" /><circle cx="133" cy="108.5" r="7" fill="#0f172a" />
      <circle cx="94" cy="105" r="2.6" fill="#fff" /><circle cx="136" cy="105" r="2.6" fill="#fff" />
      <circle cx="88.5" cy="111.5" r="1.4" fill="#fff" opacity=".85" /><circle cx="130.5" cy="111.5" r="1.4" fill="#fff" opacity=".85" />
    </g>
    <ellipse cx="72" cy="126" rx="9.5" ry="5.2" fill={m.blush || "#fb7185"} opacity=".55" />
    <ellipse cx="148" cy="126" rx="9.5" ry="5.2" fill={m.blush || "#fb7185"} opacity=".55" />
    <Mouth kind={m.mouth} ink={ink} />
    <g transform="translate(110 152)">{m.emblem}</g>
    {m.front}
  </svg>;
}

export function AiAfk() {
  const [portal, setPortal] = useState<HTMLElement>();
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(0);
  const surface = useRef<HTMLDivElement>(null);
  const exitButton = useRef<HTMLButtonElement>(null);
  const running = useRef(false);
  const ownsFullscreen = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => { setPortal(document.body); }, []);

  const enter = useCallback(async () => {
    const node = surface.current;
    if (!node || running.current) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Show the surface within the user gesture so the browser can enter fullscreen.
    flushSync(() => { setIndex(0); setActive(true); });
    try {
      await node.requestFullscreen?.({ navigationUI: "hide" });
      if (!running.current && document.fullscreenElement === node) await document.exitFullscreen();
    } catch { /* The overlay still fills the viewport without native fullscreen. */ }
  }, []);

  useEffect(() => {
    const open = () => void enter();
    function shortcut(event: KeyboardEvent) {
      if (running.current || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey || event.code !== "KeyA") return;
      if (event.target instanceof Element && event.target.closest(".code-terminal, .xterm")) return;
      event.preventDefault();
      void enter();
    }
    window.addEventListener(AFK_EVENT, open);
    window.addEventListener("keydown", shortcut);
    return () => {
      window.removeEventListener(AFK_EVENT, open);
      window.removeEventListener("keydown", shortcut);
    };
  }, [enter]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setIndex(value => (value + 1) % MASCOTS.length), CYCLE_MS);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    const node = surface.current;
    if (!active || !node) return;
    running.current = true;
    const overflow = document.body.style.overflow;
    const background = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== node)
      .map(element => ({ element, inert: element.inert }));
    for (const { element } of background) element.inert = true;
    document.body.style.overflow = "hidden";
    node.focus({ preventScroll: true });

    function keyboard(event: KeyboardEvent) {
      // Keep stray keypresses away from editors, chat and terminals while away.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") { setActive(false); return; }
      if (event.key === "Tab") {
        (document.activeElement === exitButton.current ? node : exitButton.current)?.focus({ preventScroll: true });
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && document.activeElement === exitButton.current) {
        setActive(false);
      }
    }
    function fullscreenChanged() {
      if (document.fullscreenElement === node) ownsFullscreen.current = true;
      else if (ownsFullscreen.current) setActive(false);
    }
    window.addEventListener("keydown", keyboard, true);
    document.addEventListener("fullscreenchange", fullscreenChanged);
    return () => {
      running.current = false;
      ownsFullscreen.current = false;
      window.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      for (const { element, inert } of background) element.inert = inert;
      document.body.style.overflow = overflow;
      const focus = previousFocus.current;
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      if (document.fullscreenElement === node) void document.exitFullscreen().catch(() => {});
    };
  }, [active]);

  const mascot = MASCOTS[index];
  const direction = index % 2 === 0 ? "ltr" : "rtl";
  return portal ? createPortal(<div ref={surface} className="code-afk ai-afk" hidden={!active}
    role="dialog" aria-modal="true" aria-label="AFK mode" aria-describedby="ai-afk-message" aria-keyshortcuts="Escape"
    tabIndex={-1} style={{ "--afk-glow": mascot.glow } as CSSProperties} onContextMenu={event => event.preventDefault()}>
    <div className="ai-afk-stars" aria-hidden="true" />
    {active && <figure className="ai-afk-scene">
      <div className="ai-afk-stage" aria-hidden="true">
        <div className="ai-afk-orbit"><i /><i /><i /><i /></div>
        <div className="ai-afk-shadow" />
        <div className="ai-afk-flyer" data-dir={direction} key={`${mascot.id}-${index}`}>
          <span className="ai-afk-trail"><i /><i /><i /></span>
          <div className="ai-afk-bob"><MascotArt m={mascot} /></div>
        </div>
      </div>
      <div className="ai-afk-name" key={`name-${mascot.id}-${index}`} aria-hidden="true"><strong>{mascot.name}</strong><span>{mascot.maker}</span></div>
      <figcaption id="ai-afk-message" role="status">AI is running<span className="ai-afk-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span><span className="sr-only">...</span></figcaption>
      <div className="ai-afk-pips" aria-hidden="true">{MASCOTS.map((item, i) => <i key={item.id} data-active={i === index || undefined} style={{ "--pip": item.glow } as CSSProperties} />)}</div>
      <button ref={exitButton} type="button" className="ai-afk-exit" onClick={() => setActive(false)}>กด Esc หรือแตะที่นี่เพื่อกลับ</button>
    </figure>}
  </div>, portal) : null;
}

/** Floating launcher shown in the status dock on every page. */
export function AfkLauncher() {
  return <button type="button" className="afk-launcher" aria-label="เปิดโหมด AFK · AI is running" title="โหมด AFK (Ctrl+Alt+A) · Esc เพื่อกลับ" onClick={openAfk}>
    <Moon size={14} aria-hidden="true" />
    <span>AFK</span>
  </button>;
}
