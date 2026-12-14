import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { MSTeamsAssignment, MSTeamsChannelSummary, MSTeamsMessage } from "../lib/msteams";
import { safeTeamsUrl } from "../lib/msteams";
import { stripTeamsHtml } from "./msteams-classifier";
import { atomicJSON, config, DATA, msteamsConfig, updateConfig } from "./store";
import { AppError } from "./http";

const BASE_SCOPES = [
  "offline_access",
  "openid",
  "profile",
  "User.Read",
  "Team.ReadBasic.All",
  "Channel.ReadBasic.All",
  "ChannelMessage.Read.All",
  "Chat.Read",
];

const TENANT_PATTERN = /^(?:common|organizations|consumers|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)$/;
const GRAPH_ID_PATTERN = /^[a-zA-Z0-9_@.:,+-]{1,256}$/;

export function normalizeTenantId(value?: string) {
  const tenant = (value || "common").trim() || "common";
  if (!TENANT_PATTERN.test(tenant)) {
    throw new AppError("Tenant ID ไม่ถูกต้อง ใช้ common, organizations, GUID หรือโดเมนขององค์กร");
  }
  return tenant;
}

export function graphScopes(includeEducationScope = false) {
  return [...BASE_SCOPES, ...(includeEducationScope ? ["EduAssignments.Read"] : [])].join(" ");
}

function validateGraphId(id: string, label: string) {
  if (!GRAPH_ID_PATTERN.test(id)) throw new AppError(`${label} ไม่ถูกต้อง`, 400);
  return encodeURIComponent(id);
}

export function detectAdminConsentHint(detail: string, status?: number): string | undefined {
  if (/AADSTS65001|AADSTS90094|AADSTS65005|consent_required|admin[\s_-]?consent|Authorization_RequestDenied|Insufficient privileges|Forbidden/i.test(detail) || status === 403) {
    return "บัญชีมหาวิทยาลัย/องค์กรอาจจำกัดสิทธิ์ Microsoft Graph API (ต้องรอ Admin Consent) คุณสามารถใช้โหมด Teams Workflows Webhook ด้านล่างได้ทันทีโดยไม่ต้องขอสิทธิ์ Admin";
  }
  return undefined;
}

const oauthPendingFile = () => path.join(DATA, "msteams-oauth-pending.json");
const devicePendingFile = () => path.join(DATA, "msteams-device-pending.json");

export function createTeamsAuthUrl(origin: string) {
  const t = msteamsConfig();
  if (!t.clientId) throw new AppError("บันทึก Microsoft Entra Application (Client) ID ก่อนเชื่อมบัญชี");
  const tenantId = normalizeTenantId(t.tenantId);
  const state = randomBytes(32).toString("hex");
  const verifier = randomBytes(48).toString("base64url");
  const redirect = `${origin}/api/msteams/callback`;
  atomicJSON(oauthPendingFile(), { state, verifier, expires: Date.now() + 600000, redirect, tenantId });
  const params = new URLSearchParams({
    client_id: t.clientId,
    response_type: "code",
    redirect_uri: redirect,
    response_mode: "query",
    scope: graphScopes(t.includeEducationScope),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return {
    state,
    url: `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize?${params}`,
  };
}

export async function completeTeamsAuthCallback(input: {
  code?: string | null;
  state?: string | null;
  cookieState?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}) {
  const file = oauthPendingFile();
  if (!fs.existsSync(file)) throw new AppError("การเชื่อมต่อหมดอายุ กรุณาเริ่มเชื่อมใหม่");
  const pending = JSON.parse(fs.readFileSync(file, "utf8")) as {
    state: string;
    verifier: string;
    expires: number;
    redirect: string;
    tenantId: string;
  };
  try { fs.unlinkSync(file); } catch {}
  if (!input.state || input.state !== pending.state || input.cookieState !== pending.state || pending.expires < Date.now()) {
    throw new AppError("การเชื่อมต่อหมดอายุหรือไม่ตรงกัน กรุณาเริ่มเชื่อมใหม่");
  }
  if (input.error || !input.code) {
    const desc = `${input.error || ""} ${input.errorDescription || ""}`.trim();
    const hint = detectAdminConsentHint(desc);
    const message = hint || "ไม่ได้รับอนุญาตให้เชื่อมบัญชี Microsoft Teams";
    updateConfig(c => {
      c.msteams = { ...msteamsConfig(c), lastAuthError: message };
    });
    throw new AppError(message, 403);
  }
  const t = msteamsConfig();
  const body = new URLSearchParams({
    client_id: t.clientId,
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: pending.redirect,
    code_verifier: pending.verifier,
    scope: graphScopes(t.includeEducationScope),
    ...(t.clientSecret ? { client_secret: t.clientSecret } : {}),
  });
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(pending.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20000),
  });
  const raw = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok || !raw.access_token) {
    const detail = `${raw.error || ""} ${raw.error_description || ""}`;
    const message = detectAdminConsentHint(detail, response.status) || "แลกสิทธิ์ Microsoft Teams ไม่สำเร็จ ตรวจ Client ID, Tenant ID และ Redirect URI";
    updateConfig(c => {
      c.msteams = { ...msteamsConfig(c), lastAuthError: message };
    });
    throw new AppError(message, response.status === 403 ? 403 : 400);
  }
  await persistGraphTokens(raw);
}

async function persistGraphTokens(raw: Record<string, any>) {
  const existing = msteamsConfig();
  const refreshToken = typeof raw.refresh_token === "string" && raw.refresh_token ? raw.refresh_token : existing.refreshToken;
  if (!refreshToken) {
    throw new AppError("ไม่ได้รับ refresh token สำหรับทำงานเบื้องหลัง กรุณาตรวจสิทธิ์ offline_access แล้วเชื่อมใหม่");
  }
  const accessToken = String(raw.access_token || "");
  const expiresIn = Math.max(60, Number(raw.expires_in) || 3600);
  let accountEmail = existing.accountEmail;
  let accountName = existing.accountName;
  let accountId = existing.accountId;
  try {
    const meRes = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    });
    if (meRes.ok) {
      const me = await meRes.json() as Record<string, any>;
      accountId = typeof me.id === "string" ? me.id : accountId;
      accountName = typeof me.displayName === "string" ? me.displayName : accountName;
      accountEmail = typeof (me.mail || me.userPrincipalName) === "string" ? String(me.mail || me.userPrincipalName) : accountEmail;
    }
  } catch {}
  updateConfig(c => {
    const prev = msteamsConfig(c);
    c.msteams = {
      ...prev,
      refreshToken,
      accessToken,
      expiresAt: Date.now() + expiresIn * 1000,
      scopes: typeof raw.scope === "string" ? raw.scope : prev.scopes,
      accountId,
      accountName,
      accountEmail,
      lastAuthError: undefined,
    };
  });
}

export async function startTeamsDeviceCode() {
  const t = msteamsConfig();
  if (!t.clientId) throw new AppError("บันทึก Microsoft Entra Application (Client) ID ก่อนเริ่มเข้าสู่ระบบ");
  const tenantId = normalizeTenantId(t.tenantId);
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/devicecode`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: t.clientId,
      scope: graphScopes(t.includeEducationScope),
    }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok || !data.device_code || !data.user_code) {
    const detail = `${data.error || ""} ${data.error_description || ""}`;
    throw new AppError(
      detectAdminConsentHint(detail, response.status) || "เริ่มรหัสเข้าสู่ระบบไม่สำเร็จ ตรวจ Client ID และเปิด Allow public client flows ใน Azure App",
      400,
    );
  }
  const expiresIn = Math.max(60, Number(data.expires_in) || 900);
  const interval = Math.max(3, Number(data.interval) || 5);
  atomicJSON(devicePendingFile(), {
    deviceCode: String(data.device_code),
    tenantId,
    expiresAt: Date.now() + expiresIn * 1000,
    interval,
  });
  return {
    userCode: String(data.user_code),
    verificationUri: String(data.verification_uri || "https://microsoft.com/devicelogin"),
    message: String(data.message || ""),
    expiresIn,
    interval,
  };
}

export async function pollTeamsDeviceCode(): Promise<{ status: "pending" | "connected" | "expired"; message: string }> {
  const file = devicePendingFile();
  if (!fs.existsSync(file)) return { status: "expired", message: "ยังไม่มีรหัสเข้าสู่ระบบที่กำลังรออยู่" };
  const pending = JSON.parse(fs.readFileSync(file, "utf8")) as {
    deviceCode: string;
    tenantId: string;
    expiresAt: number;
  };
  if (pending.expiresAt <= Date.now()) {
    try { fs.unlinkSync(file); } catch {}
    return { status: "expired", message: "รหัสเข้าสู่ระบบหมดอายุแล้ว กดขอรหัสใหม่" };
  }
  const t = msteamsConfig();
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(pending.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: t.clientId,
      device_code: pending.deviceCode,
      ...(t.clientSecret ? { client_secret: t.clientSecret } : {}),
    }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (response.ok && data.access_token) {
    try { fs.unlinkSync(file); } catch {}
    await persistGraphTokens(data);
    return { status: "connected", message: "เชื่อมบัญชี Microsoft Teams สำเร็จแล้ว" };
  }
  if (data.error === "authorization_pending" || data.error === "slow_down") {
    return { status: "pending", message: "กำลังรอคุณยืนยันรหัสในหน้าเว็บ Microsoft" };
  }
  try { fs.unlinkSync(file); } catch {}
  const detail = `${data.error || ""} ${data.error_description || ""}`;
  const message = detectAdminConsentHint(detail, response.status) || (data.error === "expired_token" ? "รหัสหมดอายุแล้ว กดขอรหัสใหม่" : "การยืนยันตัวตนถูกยกเลิกหรือไม่สำเร็จ");
  updateConfig(c => {
    c.msteams = { ...msteamsConfig(c), lastAuthError: message };
  });
  if (data.error === "expired_token") return { status: "expired", message };
  throw new AppError(message, response.status === 403 ? 403 : 400);
}

let refreshing: Promise<string> | undefined;

export async function teamsAccessToken(): Promise<string> {
  const t = msteamsConfig();
  if (!t.refreshToken) throw new AppError("ยังไม่ได้เชื่อมบัญชี Microsoft Teams ในหน้าตั้งค่า", 409);
  if (t.accessToken && t.expiresAt > Date.now() + 60000) return t.accessToken;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const tenantId = normalizeTenantId(t.tenantId);
    const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: t.clientId,
        grant_type: "refresh_token",
        refresh_token: t.refreshToken,
        scope: graphScopes(t.includeEducationScope),
        ...(t.clientSecret ? { client_secret: t.clientSecret } : {}),
      }),
      signal: AbortSignal.timeout(20000),
    });
    const raw = await response.json().catch(() => ({})) as Record<string, any>;
    if (!response.ok || !raw.access_token) {
      const detail = `${raw.error || ""} ${raw.error_description || ""}`;
      const hint = detectAdminConsentHint(detail, response.status);
      if (response.status >= 500 || response.status === 429) {
        throw new AppError("Microsoft ยังไม่พร้อมต่ออายุสิทธิ์ชั่วคราว จะลองใหม่ให้อัตโนมัติ", response.status >= 500 ? 503 : 429);
      }
      const message = hint || "สิทธิ์ Microsoft Teams หมดอายุ กรุณาเชื่อมบัญชีใหม่ในตั้งค่า";
      updateConfig(c => {
        c.msteams = { ...msteamsConfig(c), lastAuthError: message };
      });
      throw new AppError(message, response.status === 403 ? 403 : 401);
    }
    const expiresIn = Math.max(60, Number(raw.expires_in) || 3600);
    updateConfig(c => {
      const prev = msteamsConfig(c);
      c.msteams = {
        ...prev,
        accessToken: String(raw.access_token),
        refreshToken: typeof raw.refresh_token === "string" && raw.refresh_token ? raw.refresh_token : prev.refreshToken,
        expiresAt: Date.now() + expiresIn * 1000,
        lastAuthError: undefined,
      };
    });
    return String(raw.access_token);
  })();
  try { return await refreshing; } finally { refreshing = undefined; }
}

async function graphRequest<T = any>(endpoint: string): Promise<T> {
  const run = async () => fetch(`https://graph.microsoft.com/v1.0/${endpoint}`, {
    headers: { Authorization: `Bearer ${await teamsAccessToken()}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  let response = await run();
  if (response.status === 401) {
    updateConfig(c => {
      const prev = msteamsConfig(c);
      c.msteams = { ...prev, accessToken: "", expiresAt: 0 };
    });
    response = await run();
  }
  if (!response.ok) {
    const rawText = (await response.text().catch(() => "")).slice(0, 600);
    const hint = detectAdminConsentHint(rawText, response.status);
    if (hint) throw new AppError(hint, 403);
    if (response.status === 401) throw new AppError("สิทธิ์ Microsoft Teams หมดอายุ กรุณาเชื่อมบัญชีใหม่", 401);
    if (response.status === 429) throw new AppError("Microsoft Graph จำกัดอัตราการเรียกชั่วคราว จะลองใหม่ภายหลัง", 429);
    if (response.status === 404) throw new AppError("ไม่พบทีม ช่อง หรือรายการที่ต้องการใน Microsoft Teams", 404);
    throw new AppError("เรียก Microsoft Graph ไม่สำเร็จ ลองอีกครั้งภายหลัง", 502);
  }
  return response.json() as Promise<T>;
}

function normalizeImportance(value: unknown): "normal" | "high" | "urgent" {
  const s = String(value || "").toLowerCase();
  if (s === "urgent") return "urgent";
  if (s === "high") return "high";
  return "normal";
}

function mapGraphMessage(raw: Record<string, any>, extra: { teamId?: string; teamName?: string; channelId?: string; channelName?: string; chatId?: string; myUserId?: string }): MSTeamsMessage | null {
  if (!raw || typeof raw.id !== "string") return null;
  if (raw.deletedDateTime) return null;
  if (raw.messageType && raw.messageType !== "message") return null;
  const senderUser = raw.from?.user;
  const senderApp = raw.from?.application;
  const sender = String(senderUser?.displayName || senderApp?.displayName || "Microsoft Teams");
  const senderId = typeof senderUser?.id === "string" ? senderUser.id : undefined;
  const mentions = Array.isArray(raw.mentions) ? raw.mentions : [];
  const mentionNames = mentions.map((m: any) => String(m?.mentionText || m?.mentioned?.user?.displayName || "")).filter(Boolean);
  const mentionedMe = Boolean(
    (extra.myUserId && mentions.some((m: any) => m?.mentioned?.user?.id === extra.myUserId))
    || mentions.some((m: any) => m?.mentioned?.conversation?.conversationIdentityType === "team" || m?.mentioned?.conversation?.conversationIdentityType === "channel"),
  );
  const bodyContent = typeof raw.body?.content === "string" ? raw.body.content : "";
  const text = raw.body?.contentType === "html" ? stripTeamsHtml(bodyContent) : bodyContent.trim();
  const subject = typeof raw.subject === "string" ? stripTeamsHtml(raw.subject) : "";
  return {
    id: raw.id,
    teamId: extra.teamId,
    teamName: extra.teamName,
    channelId: extra.channelId,
    channelName: extra.channelName,
    chatId: extra.chatId,
    subject,
    text,
    sender,
    senderId,
    importance: normalizeImportance(raw.importance),
    createdAt: String(raw.createdDateTime || new Date().toISOString()),
    webUrl: safeTeamsUrl(raw.webUrl),
    mentionedMe,
    mentions: mentionNames,
  };
}

export async function listJoinedTeams(): Promise<Array<{ id: string; displayName: string; description: string }>> {
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>("me/joinedTeams?$select=id,displayName,description");
  return (data.value || [])
    .filter(row => typeof row?.id === "string")
    .map(row => ({
      id: String(row.id),
      displayName: String(row.displayName || "Unnamed Team"),
      description: String(row.description || ""),
    }));
}

export async function listTeamChannels(teamId: string): Promise<MSTeamsChannelSummary[]> {
  const safeTeam = validateGraphId(teamId, "รหัสทีม");
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`teams/${safeTeam}/channels?$select=id,displayName,description,membershipType,webUrl`);
  return (data.value || [])
    .filter(row => typeof row?.id === "string")
    .map(row => ({
      id: String(row.id),
      displayName: String(row.displayName || "General"),
      description: typeof row.description === "string" ? row.description : "",
      membershipType: typeof row.membershipType === "string" ? row.membershipType : undefined,
      webUrl: safeTeamsUrl(row.webUrl),
    }));
}

export async function listChannelMessages(teamId: string, channelId: string, top = 15, meta?: { teamName?: string; channelName?: string }): Promise<MSTeamsMessage[]> {
  const safeTeam = validateGraphId(teamId, "รหัสทีม");
  const safeChannel = validateGraphId(channelId, "รหัสช่อง");
  const limit = Math.min(50, Math.max(1, Math.floor(top)));
  const myUserId = msteamsConfig(config()).accountId;
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`teams/${safeTeam}/channels/${safeChannel}/messages?$top=${limit}`);
  return (data.value || [])
    .map(row => mapGraphMessage(row, { teamId, teamName: meta?.teamName, channelId, channelName: meta?.channelName, myUserId }))
    .filter((item): item is MSTeamsMessage => item !== null);
}

export async function listChannelMessageReplies(teamId: string, channelId: string, messageId: string, top = 20, meta?: { teamName?: string; channelName?: string }): Promise<MSTeamsMessage[]> {
  const safeTeam = validateGraphId(teamId, "รหัสทีม");
  const safeChannel = validateGraphId(channelId, "รหัสช่อง");
  const safeMsg = validateGraphId(messageId, "รหัสข้อความ");
  const limit = Math.min(50, Math.max(1, Math.floor(top)));
  const myUserId = msteamsConfig(config()).accountId;
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`teams/${safeTeam}/channels/${safeChannel}/messages/${safeMsg}/replies?$top=${limit}`);
  return (data.value || [])
    .map(row => mapGraphMessage(row, { teamId, teamName: meta?.teamName, channelId, channelName: meta?.channelName, myUserId }))
    .filter((item): item is MSTeamsMessage => item !== null);
}

export async function listChats(top = 15): Promise<Array<{ id: string; topic: string; chatType: string; webUrl?: string; lastUpdatedDateTime?: string; preview?: string }>> {
  const limit = Math.min(40, Math.max(1, Math.floor(top)));
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`me/chats?$top=${limit}&$expand=lastMessagePreview`);
  return (data.value || [])
    .filter(row => typeof row?.id === "string")
    .map(row => ({
      id: String(row.id),
      topic: String(row.topic || (row.chatType === "oneOnOne" ? "แชทส่วนตัว" : "กลุ่มแชท")),
      chatType: String(row.chatType || "unknown"),
      webUrl: safeTeamsUrl(row.webUrl),
      lastUpdatedDateTime: typeof row.lastUpdatedDateTime === "string" ? row.lastUpdatedDateTime : undefined,
      preview: typeof row.lastMessagePreview?.body?.content === "string"
        ? stripTeamsHtml(row.lastMessagePreview.body.content).slice(0, 200)
        : undefined,
    }));
}

export async function listChatMessages(chatId: string, top = 15, topic?: string): Promise<MSTeamsMessage[]> {
  const safeChat = validateGraphId(chatId, "รหัสแชท");
  const limit = Math.min(50, Math.max(1, Math.floor(top)));
  const myUserId = msteamsConfig(config()).accountId;
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`me/chats/${safeChat}/messages?$top=${limit}`);
  return (data.value || [])
    .map(row => mapGraphMessage(row, { chatId, teamName: topic || "Teams Chat", channelName: "Chat", myUserId }))
    .filter((item): item is MSTeamsMessage => item !== null);
}

export async function listEducationAssignments(top = 25): Promise<MSTeamsAssignment[]> {
  const limit = Math.min(50, Math.max(1, Math.floor(top)));
  const data = await graphRequest<{ value?: Array<Record<string, any>> }>(`education/me/assignments?$top=${limit}`);
  return (data.value || [])
    .filter(row => typeof row?.id === "string")
    .map(row => ({
      id: String(row.id),
      classId: String(row.classId || ""),
      title: String(row.displayName || "งานใหม่ใน Teams"),
      instructions: stripTeamsHtml(String(row.instructions?.content || "")),
      status: String(row.status || "assigned"),
      dueDateTime: typeof row.dueDateTime === "string" ? row.dueDateTime : undefined,
      createdDateTime: typeof row.createdDateTime === "string" ? row.createdDateTime : undefined,
      webUrl: safeTeamsUrl(row.webUrl),
    }));
}

export async function probeTeamsAccess() {
  const me = await graphRequest<Record<string, any>>("me?$select=id,displayName,mail,userPrincipalName");
  const teams = await listJoinedTeams();
  return {
    accountId: String(me.id || ""),
    accountName: String(me.displayName || ""),
    accountEmail: String(me.mail || me.userPrincipalName || ""),
    teamCount: teams.length,
  };
}
