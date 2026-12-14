"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellRing, BookOpen, Check, Clock3, ExternalLink, Loader2, MessageSquareWarning, RefreshCw, Settings2, Sparkles, Volume2, X } from "lucide-react";
import { Modal } from "./ui/dialog";
import { Button } from "./ui/button";
import { Settings } from "./settings";
import { api } from "@/lib/client";
import { REMINDER_KIND_LABELS, reminderIsDue, type Reminder, type ReminderDelivery, type ReminderFeed, type ReminderSettings } from "@/lib/reminders";
import {
  MSTEAMS_CATEGORY_LABELS,
  MSTEAMS_URGENCY_LABELS,
  teamsAlertIsActive,
  type MSTeamsAlert,
  type MSTeamsAlertDelivery,
  type MSTeamsFeed,
} from "@/lib/msteams";
import { readDrafts } from "@/lib/drafts";
import "./notification-center.css";

const labels = REMINDER_KIND_LABELS;
function dueLabel(reminder: Reminder) {
  if (reminder.status === "acknowledged") return "รับทราบแล้ว · หยุดเตือน";
  if (reminder.snoozedUntil > Date.now()) return `เลื่อนถึง ${new Date(reminder.snoozedUntil).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}`;
  const minutes = Math.ceil((reminder.dueAt - Date.now()) / 60000);
  return minutes > 0 ? `อีก ${minutes} นาที` : minutes < -1 ? `เลยเวลา ${Math.abs(minutes)} นาที` : "ถึงเวลาแล้ว";
}
function teamsStatusLabel(alert: MSTeamsAlert) {
  if (alert.status === "acknowledged") return "รับทราบแล้ว";
  if (alert.snoozedUntil > Date.now()) return `เลื่อนถึง ${new Date(alert.snoozedUntil).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}`;
  return alert.urgency === "urgent" ? "ด่วนมาก · เตือนซ้ำจนรับทราบ" : "แจ้งเตือนรายวิชา";
}
function isDue(record: Reminder) { return reminderIsDue(record); }

type PopupItem =
  | { kind: "reminder"; record: Reminder; delivery: ReminderDelivery }
  | { kind: "teams"; alert: MSTeamsAlert; delivery: MSTeamsAlertDelivery };

export function NotificationCenter() {
  const [feed, setFeed] = useState<ReminderFeed>();
  const [teamsFeed, setTeamsFeed] = useState<MSTeamsFeed>();
  const [open, setOpen] = useState(false);
  const [teamsSettingsOpen, setTeamsSettingsOpen] = useState(false);
  const [highlightTeamsId, setHighlightTeamsId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState<"active" | "teams" | "all" | "acknowledged">("active");
  const [popup, setPopup] = useState<PopupItem>();
  const [browserPermission, setBrowserPermission] = useState("default");
  const seen = useRef(new Set<string>());
  const popupTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const draftHash = useRef("");

  const load = useCallback(async () => {
    try {
      try {
        const drafts = readDrafts(localStorage).filter(d => d.kind === "task" && typeof d.deadline === "string" && Number.isFinite(Date.parse(d.deadline)) && d.title.trim()).map(d => ({ id: d.id.slice(0, 100), title: d.title.slice(0, 300), deadline: d.deadline! }));
        const hash = JSON.stringify(drafts);
        if (draftHash.current !== hash) {
          let clientId = localStorage.getItem("axercise-reminder-client");
          if (!clientId) { clientId = crypto.randomUUID(); localStorage.setItem("axercise-reminder-client", clientId); }
          await api("/api/reminders", { method: "POST", body: JSON.stringify({ action: "drafts", clientId, drafts }) });
          draftHash.current = hash;
        }
      } catch { /* Draft storage is optional; Calendar and academic alerts still load. */ }
      const [nextReminders, nextTeams] = await Promise.all([
        api<ReminderFeed>("/api/reminders"),
        api<MSTeamsFeed>("/api/msteams").catch(() => undefined),
      ]);
      setFeed(nextReminders);
      if (nextTeams) setTeamsFeed(nextTeams);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (query.has("reminder") || query.has("reminders")) setOpen(true);
    if (query.has("reminder")) setTab("all");
    const teamsAlertParam = query.get("teams_alert");
    if (teamsAlertParam) {
      setHighlightTeamsId(teamsAlertParam);
      setTab("teams");
      setOpen(true);
    }
    if ("Notification" in window) setBrowserPermission(Notification.permission);
    void load();
    const timer = setInterval(load, 15000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
      if (popupTimer.current) clearTimeout(popupTimer.current);
    };
  }, [load]);

  useEffect(() => {
    if (!feed) return;
    const fresh = feed.deliveries.filter(d => !d.superseded && d.createdAt > Date.now() - 3 * 60000 && !seen.current.has(`r:${d.id}`));
    for (const delivery of fresh) {
      seen.current.add(`r:${delivery.id}`);
      const record = feed.reminders.find(r => r.id === delivery.reminderId);
      if (!record || (!isDue(record) && !delivery.slot.startsWith("early:")) || !feed.settings.enabled) continue;
      setPopup({ kind: "reminder", record, delivery });
      if (popupTimer.current) clearTimeout(popupTimer.current);
      popupTimer.current = setTimeout(() => setPopup(undefined), 14000);
      if (feed.settings.desktop && !feed.native.available && browserPermission === "granted" && "Notification" in window) {
        try {
          const key = `axercise-browser-notice:${delivery.id}`;
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, "shown");
            const notice = new Notification(record.title, { body: `${dueLabel(record)}\n${record.detail}`, tag: delivery.id, requireInteraction: true });
            notice.onclick = () => { window.focus(); setOpen(true); notice.close(); };
          }
        } catch {}
      }
    }
  }, [feed, browserPermission]);

  useEffect(() => {
    if (!teamsFeed || !teamsFeed.settings.enabled) return;
    const fresh = teamsFeed.deliveries.filter(d => !d.superseded && d.createdAt > Date.now() - 3 * 60000 && !seen.current.has(`t:${d.id}`));
    for (const delivery of fresh) {
      seen.current.add(`t:${delivery.id}`);
      const alert = teamsFeed.alerts.find(a => a.id === delivery.alertId);
      if (!alert || !teamsAlertIsActive(alert)) continue;
      setPopup({ kind: "teams", alert, delivery });
      if (popupTimer.current) clearTimeout(popupTimer.current);
      popupTimer.current = setTimeout(() => setPopup(undefined), 16000);
      if (teamsFeed.settings.desktop && !teamsFeed.nativeAvailable && browserPermission === "granted" && "Notification" in window) {
        try {
          const key = `axercise-browser-teams:${delivery.id}`;
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, "shown");
            const notice = new Notification(`MS Teams · ${alert.courseCode || alert.teamName}`, {
              body: `${alert.summary}\n${alert.sender} · ${alert.channelName}`,
              tag: `teams-${delivery.id}`,
              requireInteraction: alert.urgency === "urgent",
            });
            notice.onclick = () => { window.focus(); setTab("teams"); setHighlightTeamsId(alert.id); setOpen(true); notice.close(); };
          }
        } catch {}
      }
    }
  }, [teamsFeed, browserPermission]);

  async function action(id: string, kind: "acknowledge" | "snooze" | "resume") {
    setBusy(id);
    try {
      setFeed(await api<ReminderFeed>("/api/reminders", { method: "PATCH", body: JSON.stringify({ id, action: kind, minutes: 10 }) }));
      if (popup?.kind === "reminder" && popup.record.id === id) setPopup(undefined);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function teamsAction(id: string, kind: "acknowledge" | "snooze" | "dismiss" | "resume") {
    setBusy(`teams:${id}`);
    try {
      setTeamsFeed(await api<MSTeamsFeed>("/api/msteams", { method: "PATCH", body: JSON.stringify({ id, action: kind, minutes: 10 }) }));
      if (popup?.kind === "teams" && popup.alert.id === id) setPopup(undefined);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function configure(settings: Partial<ReminderSettings>) {
    setBusy("settings");
    try { setFeed(await api<ReminderFeed>("/api/reminders", { method: "POST", body: JSON.stringify({ action: "settings", settings }) })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function refresh(test = false) {
    setBusy("refresh");
    try {
      setFeed(await api<ReminderFeed>("/api/reminders", { method: "POST", body: JSON.stringify({ action: test ? "test" : "refresh" }) }));
      if (!test) {
        const nextTeams = await api<MSTeamsFeed>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "scan" }) }).catch(() => undefined);
        if (nextTeams) setTeamsFeed(nextTeams);
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function sendTestTeams(urgency: "important" | "urgent" = "important") {
    setBusy("teams-test");
    try {
      const next = await api<MSTeamsFeed>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "test", urgency }) });
      setTeamsFeed(next);
      setTab("teams");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  const dueReminderCount = feed?.reminders.filter(isDue).length || 0;
  const activeTeamsAlerts = teamsFeed?.alerts.filter(a => teamsAlertIsActive(a)) || [];
  const pendingTeamsCount = teamsFeed?.unreadCount || 0;
  const urgentTeamsCount = teamsFeed?.urgentCount || 0;
  const totalBadge = dueReminderCount + activeTeamsAlerts.length;

  const reminderList = feed?.reminders.filter(r => tab === "acknowledged" ? r.status === "acknowledged" : r.status === "pending" && (tab === "all" || isDue(r))) || [];
  const teamsList = teamsFeed?.alerts.filter(a => tab === "acknowledged" ? a.status === "acknowledged" : tab === "teams" ? true : teamsAlertIsActive(a)) || [];

  const teamsStatusText = !teamsFeed
    ? "MS Teams: กำลังโหลด"
    : teamsFeed.connection.graphConnected
      ? `MS Teams: Graph เชื่อมแล้ว (${teamsFeed.teams.length} ทีม)`
      : teamsFeed.connection.webhookEnabled && teamsFeed.connection.webhookSecretConfigured
        ? "MS Teams: Workflows Webhook พร้อมรับ"
        : "MS Teams: ยังไม่เชื่อม (ตั้งค่าในแท็บ MS Teams)";

  const renderTeamsCard = (alert: MSTeamsAlert) => (
    <article
      className={`reminder-card is-teams ${alert.urgency === "urgent" && alert.status === "pending" ? "is-teams-urgent" : ""} ${highlightTeamsId === alert.id ? "is-highlighted" : ""}`}
      key={`teams:${alert.id}`}
    >
      <div className="reminder-card-heading">
        <div className="reminder-card-tags">
          <span className={`reminder-tag ${alert.urgency}`}>
            {alert.urgency === "urgent" ? <MessageSquareWarning size={12} /> : <BellRing size={12} />}
            MS Teams · {MSTEAMS_URGENCY_LABELS[alert.urgency]}
          </span>
          <span className="reminder-tag">{MSTEAMS_CATEGORY_LABELS[alert.category]}</span>
          {alert.classifiedBy === "ai" && <span className="reminder-tag ai"><Sparkles size={11} />AI คัดกรอง</span>}
        </div>
        <small>{teamsStatusLabel(alert)}</small>
      </div>
      <h3>{alert.title}</h3>
      <p>{alert.summary}</p>
      {alert.snippet && alert.snippet !== alert.summary && <div className="teams-snippet">{alert.snippet}</div>}
      <p className="teams-meta">
        {alert.sender} · {alert.teamName} / {alert.channelName} · {alert.reason}
      </p>
      <time>{new Date(alert.occurredAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}</time>
      <div className="reminder-card-actions">
        {alert.status === "acknowledged" ? (
          <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => teamsAction(alert.id, "resume")}><Bell size={14} />เปิดเตือนอีกครั้ง</Button>
        ) : (
          <>
            <Button size="sm" disabled={!!busy} onClick={() => teamsAction(alert.id, "acknowledge")}><Check size={14} />รับทราบ</Button>
            {alert.urgency === "urgent" && (
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => teamsAction(alert.id, "snooze")}><Clock3 size={14} />เลื่อน 10 นาที</Button>
            )}
          </>
        )}
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => teamsAction(alert.id, "dismiss")}>ซ่อน</Button>
        <div className="reminder-links">
          {alert.courseId && (
            <Link href={`/learning?course=${alert.courseId}`} onClick={() => setOpen(false)}><BookOpen size={13} />เปิดรายวิชา</Link>
          )}
          {alert.webUrl && (
            <a href={alert.webUrl} target="_blank" rel="noreferrer">เปิดใน Teams<ExternalLink size={13} /></a>
          )}
        </div>
      </div>
    </article>
  );

  return <>
    <button
      className={`notification-launcher ${totalBadge ? "has-reminders" : ""} ${urgentTeamsCount ? "has-urgent" : ""}`}
      aria-label={`ศูนย์แจ้งเตือน${totalBadge ? ` · ${totalBadge} รายการถึงเวลา` : ""}`}
      title="ศูนย์แจ้งเตือน"
      onClick={() => setOpen(true)}
    >
      <Bell size={21} />
      {totalBadge > 0 && <span>{totalBadge > 99 ? "99+" : totalBadge}</span>}
    </button>

    {popup && !open && (
      <aside className={`reminder-popup ${popup.kind === "teams" && popup.alert.urgency === "urgent" ? "urgent" : ""}`} role="status">
        {popup.kind === "teams" && popup.alert.urgency === "urgent" ? <MessageSquareWarning size={21} /> : <BellRing size={21} />}
        <div>
          {popup.kind === "reminder" ? (
            <>
              <strong>{popup.record.title}</strong>
              <p>{dueLabel(popup.record)} · {popup.record.detail}</p>
              <div>
                <button disabled={!!busy} onClick={() => action(popup.record.id, "acknowledge")}>รับทราบ</button>
                <button disabled={!!busy} onClick={() => action(popup.record.id, "snooze")}>เลื่อน 10 นาที</button>
                <button onClick={() => { setOpen(true); setPopup(undefined); }}>ดูทั้งหมด</button>
              </div>
            </>
          ) : (
            <>
              <strong>MS Teams · {popup.alert.title}</strong>
              <p>{popup.alert.summary} ({popup.alert.sender})</p>
              <div>
                <button disabled={!!busy} onClick={() => teamsAction(popup.alert.id, "acknowledge")}>รับทราบ</button>
                {popup.alert.urgency === "urgent" && (
                  <button disabled={!!busy} onClick={() => teamsAction(popup.alert.id, "snooze")}>เลื่อน 10 นาที</button>
                )}
                <button onClick={() => { setTab("teams"); setHighlightTeamsId(popup.alert.id); setOpen(true); setPopup(undefined); }}>ดูรายละเอียด</button>
              </div>
            </>
          )}
        </div>
        <button className="icon-button" aria-label="ปิดการเตือนนี้ชั่วคราว" onClick={() => setPopup(undefined)}><X size={15} /></button>
      </aside>
    )}

    <Modal open={open} onOpenChange={setOpen} title="ศูนย์แจ้งเตือน" description="กำหนดการและแจ้งเตือนรายวิชา MS Teams · รับทราบหรือเลื่อนเวลาได้จากทุกช่องทาง" className="notification-center-modal">
      <div className="notification-center-body">
        {error && <div className="form-alert error" role="alert">{error}</div>}
        <section className="reminder-preferences" aria-label="ตั้งค่าการแจ้งเตือน">
          <label><input type="checkbox" checked={feed?.settings.enabled ?? true} disabled={!feed || !!busy} onChange={e => configure({ enabled: e.target.checked })} />เปิดการแจ้งเตือน</label>
          <label><input type="checkbox" checked={feed?.settings.desktop ?? true} disabled={!feed || !!busy} onChange={e => configure({ desktop: e.target.checked })} />เด้งบน Windows</label>
          <label><input type="checkbox" checked={feed?.settings.discord ?? true} disabled={!feed || !!busy} onChange={e => configure({ discord: e.target.checked })} />ส่งเข้า Discord</label>
          <label><input type="checkbox" checked={feed?.settings.sound ?? true} disabled={!feed || !!busy} onChange={e => configure({ sound: e.target.checked })} /><Volume2 size={14} />เสียงเตือน</label>
          <label>เตือนซ้ำทุก <select aria-label="ความถี่เตือนซ้ำ" value={feed?.settings.repeatMinutes || 10} disabled={!feed || !!busy} onChange={e => configure({ repeatMinutes: Number(e.target.value) })}>{[1, 5, 10, 15, 30, 60].map(n => <option key={n} value={n}>{n} นาที</option>)}</select></label>
        </section>

        <div className="reminder-transport-status">
          <span>{feed?.native.available ? "Windows พร้อมส่ง · ปิดแท็บเว็บได้เมื่อ Axercise ยังทำงาน" : "Windows: กำลังรอบริการเบื้องหลัง"}</span>
          <span>{feed?.discordConfigured ? "Secretary เชื่อมห้องแจ้งเตือนแล้ว" : "Discord: เลือก Channel ID ของ Secretary ในตั้งค่า"}</span>
          <span>{teamsStatusText}</span>
          <button type="button" className="teams-config-btn" onClick={() => { setOpen(false); setTeamsSettingsOpen(true); }}><Settings2 size={12} />ตั้งค่า MS Teams</button>
        </div>

        {feed?.native.error && <p className="reminder-warning">{feed.native.error}</p>}
        {teamsFeed?.connection.lastPermissionHint && <p className="reminder-warning">{teamsFeed.connection.lastPermissionHint}</p>}
        {!feed?.native.available && browserPermission !== "granted" && <Button variant="secondary" size="sm" onClick={async () => { if ("Notification" in window) setBrowserPermission(await Notification.requestPermission()); }}>อนุญาตแจ้งเตือนจากเบราว์เซอร์สำรอง</Button>}

        <p className="reminder-explanation">กำหนดการเตือนก่อน 30 / 15 / 5 นาที และเตือนซ้ำจนกดรับทราบ · แจ้งเตือนรายวิชา MS Teams แจ้งทันที 1 ครั้ง และเตือนซ้ำเฉพาะเรื่องด่วนมาก · กดรับทราบซิงก์ร่วมกันทั้ง Windows, เว็บ และ Discord</p>

        <div className="reminder-tools">
          <nav aria-label="กรองรายการเตือน">
            <button aria-pressed={tab === "active"} className={tab === "active" ? "selected" : ""} onClick={() => setTab("active")}>
              ถึงเวลา{totalBadge > 0 && <span className={`reminder-tab-badge ${urgentTeamsCount ? "urgent" : ""}`}>{totalBadge}</span>}
            </button>
            <button aria-pressed={tab === "teams"} className={tab === "teams" ? "selected" : ""} onClick={() => setTab("teams")}>
              MS Teams{pendingTeamsCount > 0 && <span className={`reminder-tab-badge ${urgentTeamsCount ? "urgent" : ""}`}>{pendingTeamsCount}</span>}
            </button>
            <button aria-pressed={tab === "all"} className={tab === "all" ? "selected" : ""} onClick={() => setTab("all")}>กำหนดการทั้งหมด</button>
            <button aria-pressed={tab === "acknowledged"} className={tab === "acknowledged" ? "selected" : ""} onClick={() => setTab("acknowledged")}>รับทราบแล้ว</button>
          </nav>
          <div className="reminder-tools-right">
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => refresh()}>
              {busy === "refresh" ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}โหลดใหม่ / สแกน
            </Button>
          </div>
        </div>

        {feed && Object.values(feed.sourceErrors).map(message => <div className="reminder-warning" key={message}>{message}</div>)}

        <div className="reminder-list">
          {!feed ? (
            <div className="empty-state"><Loader2 className="spin" />กำลังโหลดกำหนดการ</div>
          ) : tab === "teams" ? (
            !teamsList.length ? (
              <div className="empty-state">
                <Check size={25} />
                <p>ยังไม่มีแจ้งเตือนรายวิชาจาก Microsoft Teams</p>
                <Button variant="secondary" size="sm" onClick={() => { setOpen(false); setTeamsSettingsOpen(true); }}><Settings2 size={14} />ตั้งค่าเชื่อม MS Teams</Button>
              </div>
            ) : teamsList.map(renderTeamsCard)
          ) : (
            <>
              {tab === "active" && activeTeamsAlerts.map(renderTeamsCard)}
              {tab === "acknowledged" && teamsList.map(renderTeamsCard)}
              {!reminderList.length && ((tab !== "active" && tab !== "acknowledged") || !teamsList.length) ? (
                <div className="empty-state"><Check size={25} /><p>{tab === "active" ? "ยังไม่มีรายการถึงเวลา" : "ยังไม่มีรายการในหมวดนี้"}</p></div>
              ) : reminderList.map(record => (
                <article className={`reminder-card ${isDue(record) ? "is-due" : ""}`} key={record.id}>
                  <div className="reminder-card-heading"><span>{labels[record.kind] || "กำหนดการ"}</span><small>{dueLabel(record)}</small></div>
                  <h3>{record.title}</h3>
                  <p>{record.detail}</p>
                  <time>{new Date(record.dueAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}</time>
                  <div className="reminder-card-actions">
                    {record.status === "acknowledged"
                      ? <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => action(record.id, "resume")}><Bell size={14} />เปิดเตือนอีกครั้ง</Button>
                      : <>
                          <Button size="sm" disabled={!!busy} onClick={() => action(record.id, "acknowledge")}><Check size={14} />รับทราบ · หยุดเตือน</Button>
                          <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => action(record.id, "snooze")}><Clock3 size={14} />เลื่อน 10 นาที</Button>
                        </>}
                    <Link href={record.href} onClick={() => setOpen(false)}>เปิดรายการ<ExternalLink size={13} /></Link>
                  </div>
                </article>
              ))}
            </>
          )}
        </div>

        <div className="reminder-center-footer">
          <p>รายการที่ไม่มีวันที่จะไม่สร้างการเตือน · แจ้งเตือนรายวิชา MS Teams แจ้งทันทีทั้ง Windows, Axercise และ Discord</p>
          <div className="reminder-footer-actions">
            <Button variant="secondary" size="sm" disabled={!feed?.settings.enabled || !!busy} onClick={() => refresh(true)}>ทดสอบแจ้งเตือน</Button>
            <Button variant="secondary" size="sm" disabled={!teamsFeed?.settings.enabled || !!busy} onClick={() => sendTestTeams("important")}>ทดสอบ MS Teams</Button>
          </div>
        </div>
      </div>
    </Modal>

    <Settings open={teamsSettingsOpen} initialTab="MS Teams" onOpenChange={value => { setTeamsSettingsOpen(value); if (!value) void load(); }} onSaved={() => { void load(); }} />
  </>;
}
