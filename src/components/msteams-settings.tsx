"use client";
import { useCallback, useEffect, useState } from "react";
import { BellRing, Check, CheckCircle2, Copy, ExternalLink, KeyRound, Loader2, RefreshCw, ShieldAlert, Unlink, Webhook } from "lucide-react";
import { api } from "@/lib/client";
import type { MSTeamsFeed, MSTeamsSettings } from "@/lib/msteams";
import { Button } from "./ui/button";
import "./msteams-settings.css";

const WEBHOOK_SAMPLE = `{
  "teamName": "@{triggerOutputs()?['body/teamName']}",
  "channelName": "@{triggerOutputs()?['body/channelName']}",
  "sender": "@{triggerOutputs()?['body/from/user/displayName']}",
  "subject": "@{triggerOutputs()?['body/subject']}",
  "body": "@{triggerOutputs()?['body/body/content']}",
  "importance": "@{triggerOutputs()?['body/importance']}",
  "webUrl": "@{triggerOutputs()?['body/webUrl']}",
  "id": "@{triggerOutputs()?['body/id']}"
}`;

type DeviceFlowState = {
  userCode: string;
  verificationUri: string;
  message: string;
  expiresIn: number;
};

export function MSTeamsSettingsPanel({ onSaved }: { onSaved: () => void }) {
  const [feed, setFeed] = useState<MSTeamsFeed>();
  const [tenantId, setTenantId] = useState("common");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [includeEdu, setIncludeEdu] = useState(false);
  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [keywordsText, setKeywordsText] = useState("");
  const [revealedSecret, setRevealedSecret] = useState("");
  const [deviceFlow, setDeviceFlow] = useState<DeviceFlowState | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const syncFromFeed = useCallback((next: MSTeamsFeed) => {
    setFeed(next);
    setTenantId(next.connection.tenantId || "common");
    setClientId(next.connection.clientId || "");
    setIncludeEdu(!!next.connection.includeEducationScope);
    setWebhookEnabled(!!next.connection.webhookEnabled);
    setKeywordsText((next.settings.customKeywords || []).join(", "));
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api<MSTeamsFeed>("/api/msteams");
      syncFromFeed(next);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [syncFromFeed]);

  useEffect(() => { void load(); }, [load]);

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setError("");
    setMessage("");
    try {
      await fn();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function saveConnection(override?: Record<string, unknown>, successText = "บันทึกการตั้งค่า MS Teams แล้ว") {
    await run("save-config", async () => {
      const payload = {
        tenantId: tenantId.trim() || "common",
        clientId: clientId.trim(),
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        includeEducationScope: includeEdu,
        webhookEnabled,
        ...(override || {}),
      };
      const next = await api<MSTeamsFeed>("/api/msteams", {
        method: "POST",
        body: JSON.stringify({ action: "save-config", config: payload }),
      });
      setClientSecret("");
      syncFromFeed(next);
      setMessage(successText);
    });
  }

  async function saveSettings(patch: Partial<MSTeamsSettings>, successText = "บันทึกกฎการแจ้งเตือน MS Teams แล้ว") {
    await run("settings", async () => {
      const next = await api<MSTeamsFeed>("/api/msteams", {
        method: "POST",
        body: JSON.stringify({ action: "settings", settings: patch }),
      });
      syncFromFeed(next);
      setMessage(successText);
    });
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`คัดลอก ${label} แล้ว`);
    } catch {
      setError("คัดลอกไม่สำเร็จ กรุณาเลือกข้อความแล้วคัดลอกด้วยตัวเอง");
    }
  }

  function teamMode(teamId: string): "auto" | "watch" | "ignore" {
    if (!feed) return "auto";
    if (feed.settings.ignoredTeamIds.includes(teamId)) return "ignore";
    if (feed.settings.watchedTeamIds.includes(teamId)) return "watch";
    return "auto";
  }

  function setTeamMode(teamId: string, mode: "auto" | "watch" | "ignore") {
    if (!feed) return;
    const watched = feed.settings.watchedTeamIds.filter(id => id !== teamId);
    const ignored = feed.settings.ignoredTeamIds.filter(id => id !== teamId);
    if (mode === "watch") watched.push(teamId);
    if (mode === "ignore") ignored.push(teamId);
    void saveSettings({ watchedTeamIds: watched, ignoredTeamIds: ignored }, "อัปเดตสถานะการติดตามทีมแล้ว");
  }

  if (!feed) {
    return <div className="empty-state"><Loader2 className="spin" />กำลังโหลดการตั้งค่า Microsoft Teams</div>;
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:3210";
  const redirectUri = `${origin}/api/msteams/callback`;
  const webhookUrl = `${origin}/api/msteams/webhook`;

  return (
    <div className="msteams-panel">
      <div>
        <div className="section-eyebrow">MICROSOFT TEAMS · HERMES MCP &amp; COURSE ALERTS</div>
        <h3>เชื่อม Hermes MCP กับ Microsoft Teams</h3>
        <p className="muted">ตรวจจับประกาศ สอบ การบ้าน งดคลาส หรือเปลี่ยนห้องในทุกรายวิชา แล้วแจ้งเตือนทั้ง Windows, Axercise Workspace และ Discord โดยอัตโนมัติ</p>
      </div>

      <div className="msteams-status-grid">
        <span className="msteams-pill info"><CheckCircle2 size={14} />Hermes MCP: msteams พร้อมใช้</span>
        <span className={`msteams-pill ${feed.connection.graphConnected ? "ok" : ""}`}>
          {feed.connection.graphConnected ? <CheckCircle2 size={14} /> : <KeyRound size={14} />}
          {feed.connection.graphConnected
            ? `Graph เชื่อมแล้ว${feed.connection.accountEmail ? ` · ${feed.connection.accountEmail}` : ""}`
            : "Graph OAuth: ยังไม่เชื่อม"}
        </span>
        <span className={`msteams-pill ${feed.connection.webhookEnabled && feed.connection.webhookSecretConfigured ? "ok" : ""}`}>
          <Webhook size={14} />
          {feed.connection.webhookEnabled && feed.connection.webhookSecretConfigured ? "Workflows Webhook: เปิดอยู่" : "Workflows Webhook: ปิดอยู่"}
        </span>
        <span className={`msteams-pill ${feed.discordConfigured ? "ok" : "warn"}`}>
          {feed.discordConfigured ? "Discord: พร้อมส่ง (ห้อง Secretary)" : "Discord: ยังไม่ตั้ง Channel ID ของ Secretary"}
        </span>
      </div>

      {(feed.connection.lastPermissionHint || feed.connection.lastAuthError || feed.connection.lastPollError) && (
        <div className="msteams-hint" role="status">
          <strong><ShieldAlert size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} />หมายเหตุการเชื่อมต่อ:</strong>{" "}
          {feed.connection.lastPermissionHint || feed.connection.lastAuthError || feed.connection.lastPollError}
        </div>
      )}

      {error && <div className="form-alert error" role="alert">{error}</div>}
      {message && <div className="form-alert success" role="status">{message}</div>}

      <section className="msteams-section">
        <div className="msteams-section-head">
          <h4>1. Microsoft Graph OAuth (อ่านทีม ช่อง แชท และงานอัตโนมัติ)</h4>
          <span>{feed.connection.lastPollAt ? `ตรวจล่าสุด ${new Date(feed.connection.lastPollAt).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}` : "ยังไม่เคยสแกน"}</span>
        </div>
        <ol className="setup-steps">
          <li>สร้าง App Registration ใน Microsoft Entra ID (Azure Portal) และเปิด Delegated Permissions: <code>User.Read</code>, <code>Team.ReadBasic.All</code>, <code>Channel.ReadBasic.All</code>, <code>ChannelMessage.Read.All</code>, <code>Chat.Read</code></li>
          <li>เพิ่ม Redirect URI ด้านล่างในหัวข้อ Authentication (Web หรือ Public client/native) หรือเปิด Allow public client flows เพื่อใช้ Device Code</li>
          <li>ใส่ Tenant ID (ใช้ <code>common</code> หรือโดเมน/Tenant ID ของมหาวิทยาลัย) และ Client ID แล้วกดบันทึกและเชื่อมบัญชี</li>
        </ol>
        <div className="msteams-code-row">
          <code>{redirectUri}</code>
          <Button type="button" size="sm" variant="ghost" onClick={() => copy(redirectUri, "Redirect URI")}><Copy size={13} />คัดลอก</Button>
        </div>
        <div className="msteams-inline-grid">
          <label className="field">
            <span>Tenant ID</span>
            <input value={tenantId} onChange={e => setTenantId(e.target.value)} placeholder="common หรือ Tenant ID ของ ม." />
          </label>
          <label className="field">
            <span>Application (Client) ID</span>
            <input value={clientId} onChange={e => setClientId(e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
          </label>
        </div>
        <label className="field">
          <span>Client Secret (ไม่บังคับ · เว้นว่างได้ถ้าใช้ Public Client / PKCE)</span>
          <input
            type="password"
            autoComplete="off"
            value={clientSecret}
            onChange={e => setClientSecret(e.target.value)}
            placeholder={feed.connection.hasClientSecret ? "บันทึกไว้แล้ว · เว้นว่างเพื่อใช้ค่าเดิม" : "เว้นว่างถ้าไม่ได้ใช้ Client Secret"}
          />
        </label>
        <label className="msteams-check">
          <input type="checkbox" checked={includeEdu} onChange={e => setIncludeEdu(e.target.checked)} />
          รวมสิทธิ์ <code>EduAssignments.Read</code> (ดึงการบ้านจาก Teams Education ด้วย)
        </label>
        <div className="msteams-actions">
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => saveConnection(undefined, "บันทึกค่า Microsoft Graph แล้ว")}>
            {busy === "save-config" ? <Loader2 size={14} className="spin" /> : <Check size={14} />}บันทึกค่า Graph
          </Button>
          <Button
            type="button"
            disabled={!!busy || !feed.connection.graphConfigured}
            onClick={() => run("auth", async () => {
              const res = await api<{ url: string }>("/api/msteams/auth", { method: "POST", body: "{}" });
              window.location.assign(res.url);
            })}
          >
            {busy === "auth" ? <Loader2 size={14} className="spin" /> : <ExternalLink size={14} />}
            {feed.connection.graphConnected ? "เชื่อมบัญชี Microsoft ใหม่" : "เชื่อมบัญชี Microsoft Teams"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!!busy || !feed.connection.graphConfigured}
            onClick={() => run("device-start", async () => {
              const flow = await api<DeviceFlowState>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "device-code-start" }) });
              setDeviceFlow(flow);
              setMessage("สร้างรหัสเข้าสู่ระบบแล้ว เปิดลิงก์และกรอกรหัส จากนั้นกดตรวจสอบการยืนยัน");
            })}
          >
            <KeyRound size={14} />เชื่อมด้วย Device Code
          </Button>
          {feed.connection.graphConnected && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={!!busy}
                onClick={() => run("scan", async () => {
                  const res = await api<MSTeamsFeed & { scan?: { created: number; error?: string } }>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "scan" }) });
                  syncFromFeed(res);
                  setMessage(res.scan?.error ? `สแกนแล้วแต่พบข้อจำกัด: ${res.scan.error}` : `สแกนเสร็จแล้ว · พบแจ้งเตือนใหม่ ${res.scan?.created || 0} รายการ`);
                })}
              >
                {busy === "scan" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}สแกนตอนนี้
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={!!busy}
                onClick={() => run("disconnect", async () => {
                  const next = await api<MSTeamsFeed>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "disconnect" }) });
                  syncFromFeed(next);
                  setMessage("ยกเลิกการเชื่อมต่อบัญชี Microsoft Teams แล้ว");
                })}
              >
                <Unlink size={14} />ยกเลิกการเชื่อม
              </Button>
            </>
          )}
        </div>

        {deviceFlow && (
          <div className="msteams-device-box">
            <strong>ยืนยันตัวตนด้วย Device Code</strong>
            <div className="msteams-device-code">{deviceFlow.userCode}</div>
            <div className="msteams-actions">
              <Button type="button" size="sm" variant="secondary" onClick={() => copy(deviceFlow.userCode, "Device Code")}><Copy size={13} />คัดลอกรหัส</Button>
              <a className="text-link" href={deviceFlow.verificationUri} target="_blank" rel="noreferrer">เปิดหน้ายืนยัน Microsoft <ExternalLink size={13} /></a>
              <Button
                type="button"
                size="sm"
                disabled={!!busy}
                onClick={() => run("device-poll", async () => {
                  const res = await api<{ status: "pending" | "connected" | "expired"; message: string; feed: MSTeamsFeed }>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "device-code-poll" }) });
                  syncFromFeed(res.feed);
                  if (res.status !== "pending") setDeviceFlow(null);
                  setMessage(res.message);
                })}
              >
                {busy === "device-poll" ? <Loader2 size={13} className="spin" /> : <Check size={13} />}ตรวจสอบการยืนยัน
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="msteams-section">
        <div className="msteams-section-head">
          <h4>2. Teams Workflows / Power Automate Webhook (ใช้ได้แม้ ม. บล็อกสิทธิ์ Admin)</h4>
          <span>{feed.connection.lastWebhookAt ? `รับล่าสุด ${new Date(feed.connection.lastWebhookAt).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}` : "ยังไม่เคยรับข้อมูล"}</span>
        </div>
        <p className="small muted">หากบัญชีมหาวิทยาลัยต้องรอ Admin Consent สำหรับ Graph API ให้สร้าง Workflow ใน Microsoft Teams (Power Automate) ส่ง POST JSON มายังปลายทางนี้ — Axercise จะคัดกรองรายวิชา แจ้งเตือน Windows + Discord และให้ Hermes อ่านผ่าน MCP ได้ทันที</p>
        <label className="msteams-check">
          <input
            type="checkbox"
            checked={webhookEnabled}
            onChange={e => {
              const checked = e.target.checked;
              setWebhookEnabled(checked);
              void saveConnection({ webhookEnabled: checked }, checked ? "เปิดรับ Teams Workflows Webhook แล้ว" : "ปิดรับ Teams Workflows Webhook แล้ว");
            }}
          />
          เปิดใช้งาน Teams Workflows Inbound Webhook
        </label>
        <div className="msteams-code-row">
          <code>POST {webhookUrl}</code>
          <Button type="button" size="sm" variant="ghost" onClick={() => copy(webhookUrl, "Webhook URL")}><Copy size={13} />คัดลอก URL</Button>
        </div>
        <div className="msteams-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={!!busy}
            onClick={() => run("rotate-secret", async () => {
              const res = await api<{ secret: string; feed: MSTeamsFeed }>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "rotate-webhook-secret" }) });
              syncFromFeed(res.feed);
              setRevealedSecret(res.secret);
              setMessage("สร้าง Webhook Secret ใหม่แล้ว กรุณาคัดลอกเก็บไว้ใน Teams Workflow");
            })}
          >
            <KeyRound size={14} />{feed.connection.webhookSecretConfigured ? "รีเซ็ต Webhook Secret ใหม่" : "สร้าง Webhook Secret"}
          </Button>
          <span className="small muted">ส่ง Header <code>X-Axercise-Teams-Secret: &lt;secret&gt;</code> (ถ้าส่งจาก Power Automate บนคลาวด์ ให้เปิด Tunnel เช่น Cloudflare Tunnel ชี้มาที่พอร์ต 3210)</span>
        </div>
        {revealedSecret && (
          <div className="msteams-secret-reveal">
            <strong>Webhook Secret (แสดงครั้งเดียวหลังสร้าง):</strong>
            <div className="msteams-code-row">
              <code>{revealedSecret}</code>
              <Button type="button" size="sm" variant="secondary" onClick={() => copy(revealedSecret, "Webhook Secret")}><Copy size={13} />คัดลอก</Button>
            </div>
          </div>
        )}
        <details className="msteams-details">
          <summary>ดูตัวอย่างตั้งค่า Teams Workflows (Power Automate)</summary>
          <p className="small muted" style={{ marginTop: 8 }}>Trigger: <strong>When a new channel message is added</strong> (หรือ <strong>When someone mentions me</strong>) → Action: <strong>HTTP POST</strong> พร้อม Header <code>X-Axercise-Teams-Secret</code> และ Body JSON:</p>
          <pre>{WEBHOOK_SAMPLE}</pre>
        </details>
      </section>

      <section className="msteams-section">
        <div className="msteams-section-head">
          <h4>3. การคัดกรองรายวิชาและช่องทางแจ้งเตือน</h4>
          <span>แจ้งเตือนสำคัญ 1 ครั้งทันที · ด่วนมากเตือนซ้ำจนรับทราบ</span>
        </div>
        <div className="msteams-check-grid">
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.enabled} disabled={!!busy} onChange={e => saveSettings({ enabled: e.target.checked })} />
            เปิดระบบแจ้งเตือน MS Teams
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.watchAllCourseTeams} disabled={!!busy} onChange={e => saveSettings({ watchAllCourseTeams: e.target.checked })} />
            ติดตามทีมรายวิชาทั้งหมดอัตโนมัติ
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.includeChats} disabled={!!busy} onChange={e => saveSettings({ includeChats: e.target.checked })} />
            ตรวจแชท MS Teams (เมื่อเกี่ยวกับรายวิชา)
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.includeAssignments} disabled={!!busy} onChange={e => saveSettings({ includeAssignments: e.target.checked })} />
            ตรวจ Teams Education Assignments
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.aiTriage} disabled={!!busy} onChange={e => saveSettings({ aiTriage: e.target.checked })} />
            ให้ AI ช่วยคัดความสำคัญเมื่อไม่แน่ใจ
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.desktop} disabled={!!busy} onChange={e => saveSettings({ desktop: e.target.checked })} />
            เด้งบน Windows และ Axercise Workspace
          </label>
          <label className="msteams-check">
            <input type="checkbox" checked={feed.settings.discord} disabled={!!busy} onChange={e => saveSettings({ discord: e.target.checked })} />
            ส่งเข้า Discord (ห้อง Secretary)
          </label>
        </div>

        <div className="msteams-inline-grid">
          <label className="field">
            <span>ความถี่ตรวจ Microsoft Graph</span>
            <select
              value={feed.settings.pollMinutes}
              disabled={!!busy}
              onChange={e => saveSettings({ pollMinutes: Number(e.target.value) })}
            >
              {[1, 2, 3, 5, 10, 15, 30].map(n => <option key={n} value={n}>ทุก {n} นาที</option>)}
            </select>
          </label>
          <label className="field">
            <span>เตือนซ้ำเฉพาะรายการเร่งด่วนมาก</span>
            <select
              value={feed.settings.repeatUrgentMinutes}
              disabled={!!busy}
              onChange={e => saveSettings({ repeatUrgentMinutes: Number(e.target.value) })}
            >
              <option value={0}>ไม่เตือนซ้ำ (แจ้งครั้งเดียวทั้งหมด)</option>
              {[5, 10, 15, 30, 60].map(n => <option key={n} value={n}>เตือนซ้ำทุก {n} นาทีจนรับทราบ</option>)}
            </select>
          </label>
        </div>

        <label className="field">
          <span>คำสำคัญเพิ่มเติม (คั่นด้วยเครื่องหมายจุลภาค เช่น รหัสวิชา ชื่ออาจารย์ หรือชื่อกลุ่ม)</span>
          <div className="msteams-actions">
            <input
              style={{ flex: 1, minWidth: 200 }}
              value={keywordsText}
              onChange={e => setKeywordsText(e.target.value)}
              placeholder="เช็คชื่อ, กลุ่ม 3, Lab, Project..."
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!!busy}
              onClick={() => {
                const customKeywords = keywordsText.split(",").map(s => s.trim()).filter(Boolean).slice(0, 60);
                void saveSettings({ customKeywords }, "บันทึกคำสำคัญเพิ่มเติมแล้ว");
              }}
            >
              บันทึกคำสำคัญ
            </Button>
          </div>
        </label>

        {feed.teams.length > 0 && (
          <div>
            <p className="small muted" style={{ marginBottom: 8 }}>ทีมที่พบในบัญชีของคุณ ({feed.teams.length} ทีม)</p>
            <div className="msteams-team-list">
              {feed.teams.map(team => (
                <div className="msteams-team-row" key={team.id}>
                  <div className="msteams-team-meta">
                    <strong>{team.displayName}</strong>
                    <small>
                      {team.matchedCourseCode || team.matchedCourseTitle
                        ? `ตรงกับ Learning: ${[team.matchedCourseCode, team.matchedCourseTitle].filter(Boolean).join(" ")}`
                        : team.isCourseLike
                          ? "ตรวจพบว่าเป็นทีมรายวิชา"
                          : "ทีมทั่วไป"}
                      {team.channels.length ? ` · ${team.channels.length} ช่อง` : ""}
                    </small>
                  </div>
                  <select
                    aria-label={`โหมดติดตาม ${team.displayName}`}
                    value={teamMode(team.id)}
                    disabled={!!busy}
                    onChange={e => setTeamMode(team.id, e.target.value as "auto" | "watch" | "ignore")}
                  >
                    <option value="auto">อัตโนมัติ</option>
                    <option value="watch">ติดตามเสมอ</option>
                    <option value="ignore">ปิดแจ้งเตือน</option>
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="msteams-actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!!busy || !feed.settings.enabled}
            onClick={() => run("test-important", async () => {
              const next = await api<MSTeamsFeed>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "test", urgency: "important" }) });
              syncFromFeed(next);
              setMessage("ส่งแจ้งเตือนทดสอบ MS Teams (สำคัญ · 1 ครั้ง) ไปยัง Windows, Axercise และ Discord แล้ว");
            })}
          >
            <BellRing size={14} />ทดสอบแจ้งเตือน (สำคัญ)
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!!busy || !feed.settings.enabled}
            onClick={() => run("test-urgent", async () => {
              const next = await api<MSTeamsFeed>("/api/msteams", { method: "POST", body: JSON.stringify({ action: "test", urgency: "urgent" }) });
              syncFromFeed(next);
              setMessage("ส่งแจ้งเตือนทดสอบ MS Teams (ด่วนมาก · เตือนซ้ำจนรับทราบ) แล้ว");
            })}
          >
            <BellRing size={14} />ทดสอบแจ้งเตือน (ด่วนมาก)
          </Button>
        </div>
      </section>
    </div>
  );
}
