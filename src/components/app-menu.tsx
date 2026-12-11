"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { DropdownMenu } from "radix-ui";
import { ArrowLeft, ArrowUpRight, Bell, BookOpen, Bookmark, Brain, CalendarDays, Check, ChevronUp, Code2, Gauge, LayoutDashboard, ListTodo, Menu, Moon, Settings2, Sunrise } from "lucide-react";
import { api } from "@/lib/client";
import type { BriefingFeed } from "@/lib/briefings";
import { openAfk } from "./ai-afk";
import { openUsageCenter } from "./usage-center";

const systems = [
  { id: "workspace", href: "/", label: "Workspace", description: "คุยกับ Hermes และผู้ช่วยของคุณ", icon: LayoutDashboard },
  { id: "briefing", href: "/briefing", label: "Daily Briefing", description: "สรุปวันนี้และเตรียมพร้อมพรุ่งนี้", icon: Sunrise },
  { id: "learning", href: "/learning", label: "การเรียน", description: "รายวิชา เอกสาร และการบ้าน", icon: BookOpen },
  { id: "library", href: "/library", label: "คลังบันทึก", description: "ลิงก์ รูปภาพ และสิ่งที่เก็บไว้", icon: Bookmark },
  { id: "code", href: "/code", label: "Code", description: "เปิดโปรเจกต์ แก้ไฟล์ และดู Diff", icon: Code2 },
] as const;
type SystemId = typeof systems[number]["id"];
type QuickPanel = "brain" | "tasks" | "calendar" | "settings";
type Navigate = ComponentProps<typeof Link>["onNavigate"];
type Props = { current: SystemId; disabled?: boolean; compact?: boolean; drafts?: number; onPanel?: (panel: QuickPanel) => void; onNavigate?: Navigate };

type UnreadListener = (unread: number) => void;
const unreadListeners = new Set<UnreadListener>();
let unreadCount = 0, unreadFetchedAt = 0, unreadInflight: Promise<void> | null = null, unreadTimer: ReturnType<typeof setInterval> | null = null;
function fetchSharedBriefingUnread(force = false) {
  if (!force && unreadFetchedAt && Date.now() - unreadFetchedAt < 5000) return Promise.resolve();
  if (unreadInflight) return unreadInflight;
  unreadInflight = api<BriefingFeed>("/api/briefings?summary=1")
    .then(feed => { unreadCount = feed.unread; unreadFetchedAt = Date.now(); for (const listener of unreadListeners) listener(unreadCount); })
    .catch(() => {})
    .finally(() => { unreadInflight = null; });
  return unreadInflight;
}
function onBriefingFocus() { void fetchSharedBriefingUnread(true); }
function subscribeBriefingUnread(listener: UnreadListener) {
  unreadListeners.add(listener);
  listener(unreadCount);
  if (unreadListeners.size === 1) {
    unreadTimer = setInterval(() => { void fetchSharedBriefingUnread(true); }, 60000);
    window.addEventListener("focus", onBriefingFocus);
  }
  void fetchSharedBriefingUnread();
  return () => {
    unreadListeners.delete(listener);
    if (unreadListeners.size === 0) {
      if (unreadTimer) { clearInterval(unreadTimer); unreadTimer = null; }
      window.removeEventListener("focus", onBriefingFocus);
    }
  };
}

export function AppMenu({ current, disabled = false, compact = false, drafts = 0, onPanel, onNavigate }: Props) {
  const [unread, setUnread] = useState(unreadCount), [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), pendingPanel = useRef<QuickPanel | null>(null), openingAfk = useRef(false);
  useEffect(() => subscribeBriefingUnread(setUnread), []);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const selected = systems.find(item => item.id === current)!;
  const quickItem = (panel: QuickPanel, label: string, Icon: typeof Brain, shortcut?: string) => {
    const content = <><Icon size={18} aria-hidden="true" /><span>{label}</span>{panel === "brain" && drafts > 0 ? <span className="app-menu-count" aria-label={`${drafts} ฉบับร่าง`}>{drafts}</span> : shortcut ? <kbd aria-hidden="true">{shortcut}</kbd> : <ArrowUpRight size={14} className="app-menu-item-arrow" aria-hidden="true" />}</>;
    return onPanel ? <DropdownMenu.Item className="app-menu-quick" onSelect={() => { pendingPanel.current = panel; }}>{content}</DropdownMenu.Item> : <DropdownMenu.Item asChild><Link className="app-menu-quick" href={`/?panel=${panel}`} onNavigate={onNavigate}>{content}</Link></DropdownMenu.Item>;
  };
  return <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
    <DropdownMenu.Trigger asChild><button ref={trigger} className={`app-menu-trigger ${compact ? "compact" : ""}`} disabled={disabled} aria-label={`เปิดเมนูระบบ · ${selected.label}${unread > 0 ? ` · ${unread} สรุปที่ยังไม่อ่าน` : ""}`} title={disabled ? "รอให้งานที่กำลังทำเสร็จก่อนเปลี่ยนหน้า" : "เปิดเมนูระบบ"}><span className="app-menu-trigger-icon"><Menu size={21} aria-hidden="true" />{unread > 0 && <i aria-hidden="true" />}</span><span className="app-menu-trigger-copy"><strong>เมนูระบบ</strong><small>{selected.label}</small></span><ChevronUp size={16} className="app-menu-trigger-chevron" aria-hidden="true" /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content className="app-menu-content" side="top" align="start" sideOffset={12} collisionPadding={14} loop aria-label="เมนูระบบ" onCloseAutoFocus={event => { if (openingAfk.current) { openingAfk.current = false; event.preventDefault(); return; } if (pendingPanel.current) { const panel = pendingPanel.current; pendingPanel.current = null; event.preventDefault(); trigger.current?.focus(); onPanel?.(panel); } }}>
      <DropdownMenu.Label className="app-menu-heading"><span>พื้นที่ของคุณ</span><small>AXERCISE</small></DropdownMenu.Label>
      {systems.map(item => <DropdownMenu.Item asChild key={item.id}><Link className={`app-menu-system ${current === item.id ? "current" : ""}`} href={item.href} onNavigate={item.id === current ? undefined : onNavigate} aria-current={current === item.id ? "page" : undefined}><span className="app-menu-system-icon" aria-hidden="true"><item.icon size={20} /></span><span className="app-menu-system-copy"><strong>{item.label}</strong><small>{item.description}</small></span>{item.id === "briefing" && unread > 0 ? <span className="app-menu-count" aria-label={`${unread} สรุปที่ยังไม่อ่าน`}>{unread > 99 ? "99+" : unread}</span> : current === item.id ? <Check size={16} aria-label="หน้าปัจจุบัน" /> : <ArrowUpRight size={15} className="app-menu-item-arrow" aria-hidden="true" />}</Link></DropdownMenu.Item>)}
      <DropdownMenu.Separator className="app-menu-separator" /><DropdownMenu.Label className="app-menu-section-label">เครื่องมือด่วน</DropdownMenu.Label>
      {quickItem("brain", "Brain Dump", Brain, onPanel ? "Ctrl B" : undefined)}{quickItem("tasks", "To-do / Eisenhower", ListTodo)}{quickItem("calendar", "ปฏิทิน", CalendarDays)}
      <DropdownMenu.Separator className="app-menu-separator" />{quickItem("settings", "ตั้งค่าและการเชื่อมต่อ", Settings2)}
      <DropdownMenu.Item className="app-menu-quick" onSelect={() => { openingAfk.current = true; openUsageCenter(); }}><Gauge size={18} aria-hidden="true" /><span>AI Usage และโควต้าคงเหลือ</span><ArrowUpRight size={14} className="app-menu-item-arrow" aria-hidden="true" /></DropdownMenu.Item>
      <DropdownMenu.Item className="app-menu-quick" onSelect={() => { openingAfk.current = true; openAfk(); }}><Moon size={18} aria-hidden="true" /><span>โหมดพักจอ (AFK)</span><kbd aria-hidden="true">Ctrl Alt A</kbd></DropdownMenu.Item>
      <DropdownMenu.Item className="app-menu-quick" onSelect={() => window.dispatchEvent(new Event("axercise:utility-dock"))}><Bell size={18} aria-hidden="true" /><span>แสดง / ซ่อนปุ่มสถานะ</span></DropdownMenu.Item>
      <DropdownMenu.Arrow className="app-menu-arrow" width={16} height={8} />
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

export function WorkspaceBack({ disabled = false, onNavigate }: { disabled?: boolean; onNavigate?: Navigate }) {
  return <Link href="/" className="workspace-back" aria-disabled={disabled || undefined} onNavigate={onNavigate} onClick={event => { if (disabled) event.preventDefault(); }}><ArrowLeft size={17} aria-hidden="true" /><span>กลับ Workspace</span></Link>;
}
