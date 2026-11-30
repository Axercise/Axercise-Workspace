"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { GripHorizontal, X } from "lucide-react";
import "./utility-dock.css";

const key = "axercise-utility-dock-v1";
export function UtilityDock({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const host = useRef<HTMLDivElement>(null);
  const position = useRef<{ x: number; y: number } | undefined>(undefined);
  const preference = useRef<boolean | undefined>(undefined);
  const drag = useRef<{ id: number; x: number; y: number; startX: number; startY: number } | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const [hidden, setHidden] = useState(false), [dragging, setDragging] = useState(false);
  const hiddenRef = useRef(hidden); hiddenRef.current = hidden;
  function paint() {
    const node = host.current;
    if (!node || hiddenRef.current) return;
    const next = position.current || { x: window.innerWidth - node.offsetWidth - 16, y: window.innerHeight - node.offsetHeight - 18 };
    next.x = Math.max(8, Math.min(next.x, window.innerWidth - node.offsetWidth - 8));
    next.y = Math.max(8, Math.min(next.y, window.innerHeight - node.offsetHeight - 8));
    position.current = next;
    node.style.left = `${next.x}px`; node.style.top = `${next.y}px`;
    node.style.right = "auto"; node.style.bottom = "auto";
  }
  function save() { try { localStorage.setItem(key, JSON.stringify({ ...position.current, ...(preference.current !== undefined ? { hidden: preference.current } : {}) })); } catch {} }
  function visibility(value: boolean) { preference.current = value; hiddenRef.current = value; setHidden(value); save(); }
  useLayoutEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) position.current = { x: saved.x, y: saved.y };
      if (typeof saved?.hidden === "boolean") preference.current = saved.hidden;
    } catch {}
    const next = preference.current ?? pathname.startsWith("/code");
    hiddenRef.current = next; setHidden(next);
    paint();
    // Read the initial saved preference once; route changes below apply only
    // the automatic Code default, never overwrite a user's hide/show choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const next = preference.current ?? pathname.startsWith("/code");
    hiddenRef.current = next; setHidden(next);
  }, [pathname]);
  useLayoutEffect(() => { paint(); }, [hidden]);
  useEffect(() => {
    const toggle = () => visibility(!hiddenRef.current);
    const fit = () => { paint(); save(); };
    window.addEventListener("axercise:utility-dock", toggle);
    window.addEventListener("resize", fit);
    return () => { window.removeEventListener("axercise:utility-dock", toggle); window.removeEventListener("resize", fit); if (frame.current !== undefined) cancelAnimationFrame(frame.current); };
  }, []);
  return <div ref={host} className="utility-dock" data-hidden={hidden} data-dragging={dragging || undefined} aria-label="ปุ่มสถานะและแจ้งเตือน">
    <div className="utility-dock-controls">
      <button className="utility-dock-grip" aria-label="ลากย้ายปุ่มสถานะ" title="ลากเพื่อย้าย · ใช้ลูกศรเพื่อย้ายด้วยคีย์บอร์ด" onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault(); paint();
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: position.current!.x, startY: position.current!.y };
        event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
      }} onPointerMove={event => {
        const moving = drag.current;
        if (!moving || moving.id !== event.pointerId) return;
        position.current = { x: moving.startX + event.clientX - moving.x, y: moving.startY + event.clientY - moving.y };
        if (frame.current === undefined) frame.current = requestAnimationFrame(() => { frame.current = undefined; paint(); });
      }} onLostPointerCapture={() => { drag.current = undefined; setDragging(false); paint(); save(); }} onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onKeyDown={event => {
        const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const direction = directions[event.key];
        if (!direction) return;
        event.preventDefault(); paint(); position.current!.x += direction[0] * (event.shiftKey ? 1 : 16); position.current!.y += direction[1] * (event.shiftKey ? 1 : 16); paint(); save();
      }}><GripHorizontal size={16} /><span>สถานะ</span></button>
      <button aria-label="ซ่อนปุ่มสถานะ" title="ซ่อน · เปิดอีกครั้งจากเมนูระบบ" onClick={() => visibility(true)}><X size={14} /></button>
    </div>
    <div className="utility-dock-actions">{children}</div>
  </div>;
}
