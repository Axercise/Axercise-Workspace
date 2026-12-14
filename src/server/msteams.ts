import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  defaultMSTeamsSettings,
  MSTEAMS_CATEGORY_LABELS,
  MSTEAMS_URGENCY_LABELS,
  safeTeamsUrl,
  type MSTeamsAlert,
  type MSTeamsAlertDelivery,
  type MSTeamsFeed,
  type MSTeamsSettings,
  type MSTeamsState,
  type MSTeamsTeamSummary,
} from "../lib/msteams";
import { atomicJSON, config, DATA, msteamsConfig, updateConfig } from "./store";
import { AppError } from "./http";
import { readLearning } from "./learning-store";
import { discordRequest, reminderState } from "./reminders";
import {
  classifyTeamsCandidate,
  isCourseLikeTeamName,
  matchLearningCourse,
  stripTeamsHtml,
  triageTeamsMessageWithAI,
} from "./msteams-classifier";
import {
  detectAdminConsentHint,
  listChannelMessages,
  listChatMessages,
  listChats,
  listEducationAssignments,
  listJoinedTeams,
  listTeamChannels,
  normalizeTenantId,
} from "./msteams-graph";

export const MINUTE = 60000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const file = () => path.join(DATA, "msteams.json");

export function newTeamsState(): MSTeamsState {
  return {
    version: 1,
    settings: defaultMSTeamsSettings(),
    teams: [],
    cursors: {},
    seenKeys: {},
    alerts: [],
    deliveries: [],
    lastPollAt: 0,
  };
}

export function teamsState(): MSTeamsState {
  if (!fs.existsSync(file())) return newTeamsState();
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<MSTeamsState>;
    if (raw.version !== 1 || !Array.isArray(raw.alerts) || !Array.isArray(raw.deliveries)) throw new Error();
    return {
      version: 1,
      settings: { ...defaultMSTeamsSettings(), ...(raw.settings || {}) },
      teams: Array.isArray(raw.teams) ? raw.teams : [],
      cursors: raw.cursors && typeof raw.cursors === "object" ? raw.cursors : {},
      seenKeys: raw.seenKeys && typeof raw.seenKeys === "object" ? raw.seenKeys : {},
      alerts: raw.alerts,
      deliveries: raw.deliveries,
      lastPollAt: Number(raw.lastPollAt) || 0,
      ...(raw.lastPollError ? { lastPollError: raw.lastPollError } : {}),
      ...(raw.lastPermissionHint ? { lastPermissionHint: raw.lastPermissionHint } : {}),
      ...(raw.lastWebhookAt ? { lastWebhookAt: raw.lastWebhookAt } : {}),
    };
  } catch {
    throw new AppError("ข้อมูลแจ้งเตือน MS Teams เสียหาย กรุณาตรวจไฟล์ .axercise/msteams.json", 409);
  }
}

export function changeTeams<T>(change: (state: MSTeamsState) => T): T {
  const state = teamsState();
  const result = change(state);
  atomicJSON(file(), state);
  return result;
}

export function teamsAlertSlot(alert: MSTeamsAlert, now: number, repeatUrgentMinutes: number): string | null {
  if (alert.status !== "pending") return null;
  if (alert.expiresAt && alert.expiresAt <= now) return null;
  if (alert.snoozedUntil > now) return null;

  if (alert.urgency === "urgent" && repeatUrgentMinutes > 0) {
    if (alert.snoozedUntil > 0) {
      return `snooze:${alert.snoozedUntil}:${Math.floor((now - alert.snoozedUntil) / (repeatUrgentMinutes * MINUTE))}`;
    }
    const step = Math.floor(Math.max(0, now - alert.createdAt) / (repeatUrgentMinutes * MINUTE));
    return step === 0 ? "initial" : `repeat:${step}`;
  }

  if (alert.snoozedUntil > 0) return `snooze:${alert.snoozedUntil}`;
  return "initial";
}

export function advanceTeamsAlerts(state: MSTeamsState, now: number) {
  if (!state.settings.enabled) return;
  for (const alert of state.alerts) {
    const slot = teamsAlertSlot(alert, now, state.settings.repeatUrgentMinutes);
    if (!slot) continue;
    const id = hash(`${alert.id}:${slot}`);
    if (state.deliveries.some(d => d.id === id)) continue;
    for (const delivery of state.deliveries) {
      if (delivery.alertId === alert.id) delivery.superseded = true;
    }
    state.deliveries.push({
      id,
      alertId: alert.id,
      slot,
      createdAt: now,
      desktop: { state: state.settings.desktop ? "pending" : "skipped" },
      discord: { state: state.settings.discord ? "pending" : "skipped" },
    });
  }
  state.deliveries = state.deliveries.filter(d => d.createdAt > now - 7 * 86400000).slice(-300);
  state.alerts = state.alerts
    .filter(a => a.status === "pending" || a.updatedAt > now - 30 * 86400000)
    .slice(-200);
  for (const [key, at] of Object.entries(state.seenKeys)) {
    if (at < now - 30 * 86400000) delete state.seenKeys[key];
  }
}

export function actOnTeamsAlert(
  state: MSTeamsState,
  id: string,
  action: "acknowledge" | "snooze" | "dismiss" | "resume",
  now: number,
  minutes = 10,
) {
  const record = state.alerts.find(a => a.id === id);
  if (!record) return false;
  record.updatedAt = now;
  if (action === "acknowledge") {
    record.status = "acknowledged";
    record.acknowledgedAt = now;
  } else if (action === "dismiss") {
    record.status = "dismissed";
    record.acknowledgedAt = now;
  } else if (action === "snooze") {
    record.status = "pending";
    record.snoozedUntil = now + minutes * MINUTE;
  } else {
    record.status = "pending";
    record.snoozedUntil = 0;
  }
  for (const delivery of state.deliveries) {
    if (delivery.alertId === id) delivery.superseded = true;
  }
  if (action === "resume") advanceTeamsAlerts(state, now);
  return true;
}

export function updateTeamsAlert(id: string, action: "acknowledge" | "snooze" | "dismiss" | "resume", minutes = 10) {
  const changed = changeTeams(state => actOnTeamsAlert(state, id, action, Date.now(), minutes));
  if (!changed) throw new AppError("ไม่พบแจ้งเตือน MS Teams นี้", 404);
  return { ok: true };
}

const settingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  pollMinutes: z.number().int().min(1).max(60).optional(),
  watchAllCourseTeams: z.boolean().optional(),
  watchedTeamIds: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  ignoredTeamIds: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  includeChats: z.boolean().optional(),
  includeAssignments: z.boolean().optional(),
  aiTriage: z.boolean().optional(),
  customKeywords: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
  desktop: z.boolean().optional(),
  discord: z.boolean().optional(),
  repeatUrgentMinutes: z.number().int().min(0).max(1440).optional(),
}).strict();

export function updateTeamsSettings(input: unknown) {
  const patch = settingsPatchSchema.parse(input);
  changeTeams(state => {
    Object.assign(state.settings, patch);
    if (patch.watchedTeamIds) {
      state.settings.ignoredTeamIds = state.settings.ignoredTeamIds.filter(id => !patch.watchedTeamIds!.includes(id));
    }
    if (patch.ignoredTeamIds) {
      state.settings.watchedTeamIds = state.settings.watchedTeamIds.filter(id => !patch.ignoredTeamIds!.includes(id));
    }
    advanceTeamsAlerts(state, Date.now());
  });
  return teamsFeed();
}

const configPatchSchema = z.object({
  tenantId: z.string().trim().max(200).optional(),
  clientId: z.string().trim().max(200).optional(),
  clientSecret: z.string().trim().max(1000).optional(),
  clearClientSecret: z.boolean().optional(),
  includeEducationScope: z.boolean().optional(),
  webhookEnabled: z.boolean().optional(),
}).strict();

export function updateTeamsConnectionConfig(input: unknown) {
  const patch = configPatchSchema.parse(input);
  updateConfig(c => {
    const prev = msteamsConfig(c);
    const nextTenant = patch.tenantId !== undefined ? normalizeTenantId(patch.tenantId) : prev.tenantId;
    const nextClientId = patch.clientId !== undefined ? patch.clientId : prev.clientId;
    const credentialsChanged = nextTenant !== prev.tenantId || nextClientId !== prev.clientId;
    c.msteams = {
      ...prev,
      tenantId: nextTenant,
      clientId: nextClientId,
      clientSecret: patch.clearClientSecret ? "" : (patch.clientSecret ? patch.clientSecret : prev.clientSecret),
      includeEducationScope: patch.includeEducationScope ?? prev.includeEducationScope,
      webhookEnabled: patch.webhookEnabled ?? prev.webhookEnabled,
      ...(credentialsChanged ? { refreshToken: "", accessToken: "", expiresAt: 0, accountEmail: undefined, accountName: undefined, accountId: undefined } : {}),
    };
  });
  return teamsFeed();
}

export function disconnectTeamsAccount() {
  updateConfig(c => {
    const prev = msteamsConfig(c);
    c.msteams = {
      ...prev,
      refreshToken: "",
      accessToken: "",
      expiresAt: 0,
      accountEmail: undefined,
      accountName: undefined,
      accountId: undefined,
      scopes: undefined,
      lastAuthError: undefined,
    };
  });
  changeTeams(state => {
    state.lastPollError = undefined;
    state.lastPermissionHint = undefined;
  });
  return teamsFeed();
}

export function rotateTeamsWebhookSecret() {
  const secret = randomBytes(32).toString("hex");
  updateConfig(c => {
    const prev = msteamsConfig(c);
    c.msteams = { ...prev, webhookEnabled: true, webhookSecret: secret };
  });
  return { secret, feed: teamsFeed() };
}

export function teamsFeed(): MSTeamsFeed {
  const state = teamsState();
  const c = config();
  const t = msteamsConfig(c);
  const bot = c.discord.find(d => d.agent === "secretary");
  let nativeAvailable = false;
  try { nativeAvailable = !!reminderState().native.available; } catch {}
  const sortedAlerts = [...state.alerts]
    .filter(a => a.status !== "dismissed")
    .sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt);
  const unreadCount = sortedAlerts.filter(a => a.status === "pending").length;
  const urgentCount = sortedAlerts.filter(a => a.status === "pending" && a.urgency === "urgent").length;

  return {
    connection: {
      graphConfigured: !!t.clientId,
      graphConnected: !!t.refreshToken,
      tenantId: t.tenantId || "common",
      clientId: t.clientId,
      hasClientSecret: !!t.clientSecret,
      includeEducationScope: !!t.includeEducationScope,
      ...(t.accountEmail ? { accountEmail: t.accountEmail } : {}),
      ...(t.accountName ? { accountName: t.accountName } : {}),
      webhookEnabled: !!t.webhookEnabled,
      webhookSecretConfigured: !!t.webhookSecret,
      webhookUrl: "http://127.0.0.1:3210/api/msteams/webhook",
      ...(t.lastAuthError ? { lastAuthError: t.lastAuthError } : {}),
      lastPollAt: state.lastPollAt,
      ...(state.lastPollError ? { lastPollError: state.lastPollError } : {}),
      ...(state.lastPermissionHint ? { lastPermissionHint: state.lastPermissionHint } : {}),
      ...(state.lastWebhookAt ? { lastWebhookAt: state.lastWebhookAt } : {}),
    },
    settings: state.settings,
    teams: state.teams,
    alerts: sortedAlerts,
    deliveries: state.deliveries.slice(-200),
    unreadCount,
    urgentCount,
    discordConfigured: !!(bot?.token && bot.channelId),
    nativeAvailable,
  };
}

function activeLearningCourses() {
  try {
    const learning = readLearning();
    const activeTerms = new Set(learning.records.terms.filter(t => !t.archived).map(t => t.id));
    return learning.records.courses.filter(c => !c.archived && (activeTerms.size === 0 || activeTerms.has(c.termId)));
  } catch {
    return [];
  }
}

type EvaluateCandidateInput = {
  dedupeKey: string;
  source: MSTeamsAlert["source"];
  teamId?: string;
  teamName: string;
  channelId?: string;
  channelName: string;
  subject: string;
  text: string;
  sender: string;
  senderId?: string;
  importance?: "normal" | "high" | "urgent";
  mentionedMe?: boolean;
  forceImportant?: boolean;
  dueDateTime?: string;
  webUrl?: string;
  occurredAt?: number;
};

async function evaluateAndStoreCandidate(
  input: EvaluateCandidateInput,
  budget: { aiRemaining: number },
): Promise<{ created: boolean; alert?: MSTeamsAlert; reason: string }> {
  const now = Date.now();
  const snapshot = teamsState();
  if (snapshot.seenKeys[input.dedupeKey]) {
    return { created: false, reason: "รายการนี้เคยตรวจแล้ว" };
  }

  const courses = activeLearningCourses();
  const t = msteamsConfig();
  const decision = classifyTeamsCandidate({
    source: input.source,
    teamId: input.teamId,
    teamName: input.teamName,
    channelId: input.channelId,
    channelName: input.channelName,
    subject: input.subject,
    text: input.text,
    sender: input.sender,
    senderId: input.senderId,
    importance: input.importance,
    mentionedMe: input.mentionedMe,
    forceImportant: input.forceImportant,
    dueDateTime: input.dueDateTime,
    myUserId: t.accountId,
    myEmail: t.accountEmail,
    courses,
    settings: snapshot.settings,
    now,
  });

  if (decision.action === "ignore") {
    changeTeams(state => { state.seenKeys[input.dedupeKey] = now; });
    return { created: false, reason: decision.reason };
  }

  let finalAlertSpec: {
    urgency: MSTeamsAlert["urgency"];
    category: MSTeamsAlert["category"];
    summary: string;
    reason: string;
    classifiedBy: MSTeamsAlert["classifiedBy"];
    matchedCourse?: { courseId: string; courseCode: string; courseTitle: string };
    courseHint?: string;
  } | null = null;

  if (decision.action === "alert") {
    finalAlertSpec = {
      urgency: decision.urgency,
      category: decision.category,
      summary: decision.summary,
      reason: decision.reason,
      classifiedBy: decision.classifiedBy,
      matchedCourse: decision.matchedCourse,
    };
  } else if (decision.action === "ai_triage" && budget.aiRemaining > 0) {
    budget.aiRemaining--;
    const ai = await triageTeamsMessageWithAI({
      teamName: input.teamName,
      channelName: input.channelName,
      sender: input.sender,
      subject: input.subject,
      text: decision.cleanedText,
      courses,
    });
    if (ai?.important) {
      finalAlertSpec = {
        urgency: ai.urgency === "urgent" ? "urgent" : "important",
        category: ai.category,
        summary: ai.summary.trim() || decision.cleanedText.slice(0, 180),
        reason: `AI คัดกรอง: ${ai.reason.trim() || "ข้อความสำคัญเกี่ยวกับรายวิชา"}`,
        classifiedBy: "ai",
        matchedCourse: decision.matchedCourse,
        courseHint: ai.courseHint.trim() || undefined,
      };
    } else {
      changeTeams(state => { state.seenKeys[input.dedupeKey] = now; });
      return { created: false, reason: ai ? "AI ประเมินว่าไม่ใช่เรื่องสำคัญของรายวิชา" : "ไม่สามารถเรียก AI คัดกรองได้" };
    }
  } else {
    changeTeams(state => { state.seenKeys[input.dedupeKey] = now; });
    return { created: false, reason: "เกินโควตา AI คัดกรองต่อรอบ" };
  }

  const courseLabel = finalAlertSpec.matchedCourse
    ? `${finalAlertSpec.matchedCourse.courseCode ? `${finalAlertSpec.matchedCourse.courseCode} ` : ""}${finalAlertSpec.matchedCourse.courseTitle}`.trim()
    : (finalAlertSpec.courseHint || input.teamName || "รายวิชา");

  const cleanSubject = stripTeamsHtml(input.subject || "");
  const cleanBody = stripTeamsHtml(input.text || "");
  const title = cleanSubject
    ? `${courseLabel} · ${cleanSubject}`.slice(0, 180)
    : `${courseLabel} · ${MSTEAMS_CATEGORY_LABELS[finalAlertSpec.category]}`.slice(0, 180);
  const snippet = (cleanBody || cleanSubject || finalAlertSpec.summary).replace(/\s+/g, " ").trim().slice(0, 400);
  const occurredAt = input.occurredAt && Number.isFinite(input.occurredAt) ? input.occurredAt : now;

  const alert: MSTeamsAlert = {
    id: hash(input.dedupeKey),
    dedupeKey: input.dedupeKey,
    source: input.source,
    urgency: finalAlertSpec.urgency,
    category: finalAlertSpec.category,
    title,
    summary: finalAlertSpec.summary.slice(0, 240),
    snippet,
    sender: (input.sender || "Microsoft Teams").slice(0, 120),
    ...(input.teamId ? { teamId: input.teamId } : {}),
    teamName: (input.teamName || "Microsoft Teams").slice(0, 160),
    ...(input.channelId ? { channelId: input.channelId } : {}),
    channelName: (input.channelName || "General").slice(0, 160),
    ...(finalAlertSpec.matchedCourse ? {
      courseId: finalAlertSpec.matchedCourse.courseId,
      courseCode: finalAlertSpec.matchedCourse.courseCode,
      courseTitle: finalAlertSpec.matchedCourse.courseTitle,
    } : {}),
    ...(safeTeamsUrl(input.webUrl) ? { webUrl: safeTeamsUrl(input.webUrl) } : {}),
    reason: finalAlertSpec.reason.slice(0, 220),
    classifiedBy: finalAlertSpec.classifiedBy,
    status: "pending",
    snoozedUntil: 0,
    occurredAt,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 24 * 3600000,
  };

  let stored = false;
  changeTeams(state => {
    state.seenKeys[input.dedupeKey] = now;
    if (!state.alerts.some(a => a.id === alert.id || a.dedupeKey === alert.dedupeKey)) {
      state.alerts.push(alert);
      stored = true;
    }
    advanceTeamsAlerts(state, now);
  });

  return { created: stored, alert, reason: finalAlertSpec.reason };
}

export function addTestTeamsAlert(urgency: "important" | "urgent" = "important") {
  const now = Date.now();
  const token = randomUUID().replaceAll("-", "").slice(0, 12);
  const dedupeKey = `test:${token}`;
  const isUrgent = urgency === "urgent";
  const alert: MSTeamsAlert = {
    id: hash(dedupeKey),
    dedupeKey,
    source: "test",
    urgency,
    category: isUrgent ? "schedule_change" : "announcement",
    title: isUrgent ? "ทดสอบ MS Teams (ด่วนมาก) · เปลี่ยนห้องเรียน" : "ทดสอบ MS Teams · ประกาศรายวิชา",
    summary: isUrgent
      ? "ตัวอย่างแจ้งเตือนเร่งด่วนมาก: จะแจ้งทันทีทั้ง Windows, Axercise และ Discord และเตือนซ้ำจนกดรับทราบ"
      : "ตัวอย่างแจ้งเตือนสำคัญรายวิชา: แจ้งทันที 1 ครั้งบน Windows, Axercise Workspace และ Discord",
    snippet: isUrgent
      ? "ประกาศทดสอบ: ย้ายห้องเรียนวันนี้และมีควิซในคาบ ลองกดรับทราบหรือเลื่อนเตือน 10 นาทีได้จากทุกช่องทาง"
      : "ประกาศทดสอบ: มีการบ้านใหม่และสไลด์บทเรียนอัปโหลดในช่อง General ของรายวิชา",
    sender: "Axercise Test",
    teamName: "CS101 · ทดสอบรายวิชา",
    channelName: "General",
    reason: isUrgent ? "ทดสอบแจ้งเตือนเร่งด่วนมาก (เตือนซ้ำจนรับทราบ)" : "ทดสอบแจ้งเตือนสำคัญรายวิชา (แจ้งครั้งเดียว)",
    classifiedBy: "test",
    status: "pending",
    snoozedUntil: 0,
    occurredAt: now,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 60 * MINUTE,
  };
  changeTeams(state => {
    state.alerts.push(alert);
    advanceTeamsAlerts(state, now);
  });
  return alert;
}

const webhookPayloadSchema = z.object({
  id: z.string().trim().max(240).optional(),
  messageId: z.string().trim().max(240).optional(),
  teamId: z.string().trim().max(200).optional(),
  teamName: z.string().trim().max(200).optional(),
  team: z.string().trim().max(200).optional(),
  channelId: z.string().trim().max(200).optional(),
  channelName: z.string().trim().max(200).optional(),
  channel: z.string().trim().max(200).optional(),
  subject: z.string().trim().max(400).optional(),
  title: z.string().trim().max(400).optional(),
  body: z.string().max(12000).optional(),
  text: z.string().max(12000).optional(),
  message: z.string().max(12000).optional(),
  content: z.string().max(12000).optional(),
  sender: z.string().trim().max(200).optional(),
  from: z.string().trim().max(200).optional(),
  author: z.string().trim().max(200).optional(),
  importance: z.enum(["normal", "high", "urgent"]).optional(),
  webUrl: z.string().trim().max(2000).optional(),
  link: z.string().trim().max(2000).optional(),
  createdDateTime: z.string().trim().max(80).optional(),
  timestamp: z.string().trim().max(80).optional(),
  mentionedMe: z.boolean().optional(),
  forceImportant: z.boolean().optional(),
}).passthrough();

export function verifyWebhookSecret(provided: string) {
  const t = msteamsConfig();
  if (!t.webhookEnabled || !t.webhookSecret) {
    throw new AppError("ยังไม่ได้เปิดใช้งาน Teams Workflows Webhook ในตั้งค่า", 403);
  }
  const clean = provided.trim();
  if (Buffer.byteLength(clean) !== Buffer.byteLength(t.webhookSecret) || !timingSafeEqual(Buffer.from(clean), Buffer.from(t.webhookSecret))) {
    throw new AppError("Webhook Secret ไม่ถูกต้อง", 401);
  }
}

export async function ingestTeamsWebhook(raw: unknown) {
  const payload = webhookPayloadSchema.parse(raw);
  const teamName = payload.teamName || payload.team || "Microsoft Teams";
  const channelName = payload.channelName || payload.channel || "General";
  const subject = payload.subject || payload.title || "";
  const text = payload.body || payload.text || payload.message || payload.content || "";
  const sender = payload.sender || payload.from || payload.author || "Microsoft Teams";
  const webUrl = payload.webUrl || payload.link;
  const rawTime = payload.createdDateTime || payload.timestamp;
  const occurredAt = rawTime && Number.isFinite(Date.parse(rawTime)) ? Date.parse(rawTime) : Date.now();
  const explicitId = payload.id || payload.messageId;
  const dedupeKey = explicitId
    ? `webhook:${explicitId}`
    : `webhook:${hash(`${teamName}|${channelName}|${sender}|${subject}|${text.slice(0, 400)}|${Math.floor(occurredAt / 60000)}`)}`;

  changeTeams(state => { state.lastWebhookAt = Date.now(); });

  const result = await evaluateAndStoreCandidate(
    {
      dedupeKey,
      source: "webhook",
      teamId: payload.teamId,
      teamName,
      channelId: payload.channelId,
      channelName,
      subject,
      text,
      sender,
      importance: payload.importance || "normal",
      mentionedMe: payload.mentionedMe,
      forceImportant: payload.forceImportant,
      webUrl,
      occurredAt,
    },
    { aiRemaining: 2 },
  );

  return { ok: true, alertCreated: result.created, alert: result.alert, reason: result.reason };
}

let scanning: Promise<{ scanned: boolean; created: number; error?: string }> | undefined;

export async function runTeamsScan(force = false): Promise<{ scanned: boolean; created: number; error?: string }> {
  if (scanning) return scanning;
  scanning = (async () => {
    const now = Date.now();
    const state = teamsState();
    const t = msteamsConfig();
    changeTeams(s => advanceTeamsAlerts(s, now));
    if (!state.settings.enabled) return { scanned: false, created: 0 };
    if (!t.refreshToken) return { scanned: false, created: 0 };
    const intervalMs = Math.max(1, state.settings.pollMinutes) * MINUTE;
    if (!force && state.lastPollAt > now - intervalMs) return { scanned: false, created: 0 };

    const budget = { aiRemaining: 5 };
    let created = 0;
    const courses = activeLearningCourses();
    let permissionHint: string | undefined;

    try {
      // Refresh team/channel catalog every 15 minutes or on force scan.
      const catalogStale = force || !state.teams.length || (state.teams[0]?.updatedAt || 0) < now - 15 * MINUTE;
      let teams: MSTeamsTeamSummary[] = state.teams;
      if (catalogStale) {
        const rawTeams = await listJoinedTeams();
        const refreshed: MSTeamsTeamSummary[] = [];
        for (const team of rawTeams.slice(0, 30)) {
          const matched = matchLearningCourse(`${team.displayName} ${team.description}`, courses);
          const courseLike = Boolean(matched || isCourseLikeTeamName(team.displayName, team.description));
          const existing = state.teams.find(old => old.id === team.id);
          let channels = existing?.channels || [];
          const shouldLoadChannels = !state.settings.ignoredTeamIds.includes(team.id)
            && (state.settings.watchedTeamIds.includes(team.id) || (state.settings.watchAllCourseTeams && (courseLike || rawTeams.length <= 6)));
          if (shouldLoadChannels) {
            try {
              channels = (await listTeamChannels(team.id)).slice(0, 8);
            } catch (error) {
              const msg = error instanceof Error ? error.message : "";
              permissionHint ||= detectAdminConsentHint(msg);
            }
          }
          refreshed.push({
            id: team.id,
            displayName: team.displayName,
            description: team.description,
            isCourseLike: courseLike,
            ...(matched ? {
              matchedCourseId: matched.courseId,
              matchedCourseCode: matched.courseCode,
              matchedCourseTitle: matched.courseTitle,
            } : {}),
            channels,
            updatedAt: now,
          });
        }
        teams = refreshed;
        changeTeams(s => { s.teams = teams; });
      }

      const targets = teams.filter(team => {
        if (state.settings.ignoredTeamIds.includes(team.id)) return false;
        if (state.settings.watchedTeamIds.includes(team.id)) return true;
        if (!state.settings.watchAllCourseTeams) return false;
        return team.isCourseLike || Boolean(team.matchedCourseId) || teams.length <= 6;
      }).slice(0, 25);

      for (const team of targets) {
        for (const channel of team.channels.slice(0, 6)) {
          const cursorKey = `channel:${team.id}:${channel.id}`;
          const prevCursor = teamsState().cursors[cursorKey];
          const prevMs = prevCursor ? Date.parse(prevCursor) : Number.NaN;
          try {
            const messages = await listChannelMessages(team.id, channel.id, 12, { teamName: team.displayName, channelName: channel.displayName });
            let maxMs = Number.isFinite(prevMs) ? prevMs : 0;
            // Process oldest-to-newest so alerts arrive chronologically.
            const chronological = [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
            for (const msg of chronological) {
              const msgMs = Date.parse(msg.createdAt);
              if (Number.isFinite(msgMs) && msgMs > maxMs) maxMs = msgMs;
              // Baseline safety: on first scan of a channel, only evaluate messages within the last 60 minutes.
              if (!Number.isFinite(prevMs)) {
                if (!Number.isFinite(msgMs) || msgMs < now - 60 * MINUTE) continue;
              } else if (Number.isFinite(msgMs) && msgMs <= prevMs) {
                continue;
              }
              const res = await evaluateAndStoreCandidate({
                dedupeKey: `graph:channel:${team.id}:${channel.id}:${msg.id}`,
                source: "graph_channel",
                teamId: team.id,
                teamName: team.displayName,
                channelId: channel.id,
                channelName: channel.displayName,
                subject: msg.subject,
                text: msg.text,
                sender: msg.sender,
                senderId: msg.senderId,
                importance: msg.importance,
                mentionedMe: msg.mentionedMe,
                webUrl: msg.webUrl,
                occurredAt: Number.isFinite(msgMs) ? msgMs : now,
              }, budget);
              if (res.created) created++;
            }
            const nextCursor = new Date(maxMs || now).toISOString();
            changeTeams(s => { s.cursors[cursorKey] = nextCursor; });
          } catch (error) {
            const msg = error instanceof Error ? error.message : "";
            permissionHint ||= detectAdminConsentHint(msg);
          }
        }
      }

      if (state.settings.includeChats) {
        try {
          const chats = await listChats(12);
          for (const chat of chats) {
            const cursorKey = `chat:${chat.id}`;
            const prevCursor = teamsState().cursors[cursorKey];
            const prevMs = prevCursor ? Date.parse(prevCursor) : Number.NaN;
            const updatedMs = chat.lastUpdatedDateTime ? Date.parse(chat.lastUpdatedDateTime) : Number.NaN;
            if (Number.isFinite(prevMs) && Number.isFinite(updatedMs) && updatedMs <= prevMs) continue;
            const messages = await listChatMessages(chat.id, 10, chat.topic);
            let maxMs = Number.isFinite(prevMs) ? prevMs : 0;
            const chronological = [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
            for (const msg of chronological) {
              const msgMs = Date.parse(msg.createdAt);
              if (Number.isFinite(msgMs) && msgMs > maxMs) maxMs = msgMs;
              if (!Number.isFinite(prevMs)) {
                if (!Number.isFinite(msgMs) || msgMs < now - 60 * MINUTE) continue;
              } else if (Number.isFinite(msgMs) && msgMs <= prevMs) {
                continue;
              }
              const res = await evaluateAndStoreCandidate({
                dedupeKey: `graph:chat:${chat.id}:${msg.id}`,
                source: "graph_chat",
                teamName: chat.topic || "Teams Chat",
                channelName: chat.chatType === "oneOnOne" ? "แชทส่วนตัว" : "กลุ่มแชท",
                subject: msg.subject,
                text: msg.text,
                sender: msg.sender,
                senderId: msg.senderId,
                importance: msg.importance,
                mentionedMe: msg.mentionedMe,
                webUrl: msg.webUrl || chat.webUrl,
                occurredAt: Number.isFinite(msgMs) ? msgMs : now,
              }, budget);
              if (res.created) created++;
            }
            const nextCursor = new Date(maxMs || now).toISOString();
            changeTeams(s => { s.cursors[cursorKey] = nextCursor; });
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : "";
          permissionHint ||= detectAdminConsentHint(msg);
        }
      }

      if (state.settings.includeAssignments && t.includeEducationScope) {
        try {
          const assignments = await listEducationAssignments(25);
          const hadBaseline = Boolean(teamsState().cursors["education:assignments"]);
          for (const item of assignments) {
            const team = teams.find(tm => tm.id === item.classId);
            const createdMs = item.createdDateTime ? Date.parse(item.createdDateTime) : Number.NaN;
            const dueMs = item.dueDateTime ? Date.parse(item.dueDateTime) : Number.NaN;
            const dedupeKey = `graph:assignment:${item.classId}:${item.id}:${item.dueDateTime || ""}`;
            if (!hadBaseline) {
              const recent = Number.isFinite(createdMs) && createdMs >= now - 24 * 3600000;
              const dueSoon = Number.isFinite(dueMs) && dueMs > now && dueMs <= now + 24 * 3600000;
              if (!recent && !dueSoon) {
                changeTeams(s => { s.seenKeys[dedupeKey] = now; });
                continue;
              }
            }
            const dueText = item.dueDateTime
              ? `กำหนดส่ง: ${new Date(item.dueDateTime).toLocaleString("th-TH", { timeZone: config().timezone, dateStyle: "medium", timeStyle: "short" })}`
              : "";
            const res = await evaluateAndStoreCandidate({
              dedupeKey,
              source: "graph_assignment",
              teamId: item.classId || undefined,
              teamName: team?.displayName || item.className || "Teams Education",
              channelName: "Assignments",
              subject: item.title,
              text: [dueText, item.instructions].filter(Boolean).join("\n"),
              sender: "Teams Assignments",
              dueDateTime: item.dueDateTime,
              webUrl: item.webUrl,
              occurredAt: Number.isFinite(createdMs) ? createdMs : now,
            }, budget);
            if (res.created) created++;
          }
          changeTeams(s => { s.cursors["education:assignments"] = new Date(now).toISOString(); });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "";
          permissionHint ||= detectAdminConsentHint(msg);
        }
      }

      changeTeams(s => {
        s.lastPollAt = Date.now();
        s.lastPollError = undefined;
        s.lastPermissionHint = permissionHint;
        advanceTeamsAlerts(s, Date.now());
      });
      return { scanned: true, created };
    } catch (error) {
      const message = error instanceof Error ? error.message : "ตรวจ Microsoft Teams ไม่สำเร็จ";
      const status = error instanceof AppError ? error.status : undefined;
      const hint = detectAdminConsentHint(message, status);
      changeTeams(s => {
        s.lastPollAt = Date.now();
        s.lastPollError = message;
        if (hint) s.lastPermissionHint = hint;
      });
      return { scanned: true, created, error: message };
    }
  })();
  try { return await scanning; } finally { scanning = undefined; }
}

function activeDelivery(state: MSTeamsState, delivery: MSTeamsAlertDelivery, channel: "desktop" | "discord", now: number) {
  const alert = state.alerts.find(a => a.id === delivery.alertId);
  return Boolean(
    state.settings.enabled
    && state.settings[channel]
    && !delivery.superseded
    && delivery[channel].state === "pending"
    && (delivery[channel].leaseUntil || 0) <= now
    && (delivery[channel].attemptedAt || 0) < now - 30000
    && alert?.status === "pending"
    && (!alert.snoozedUntil || alert.snoozedUntil <= now)
    && (!alert.expiresAt || alert.expiresAt > now),
  );
}

export function leaseTeamsDesktop() {
  return changeTeams(state => {
    const now = Date.now();
    advanceTeamsAlerts(state, now);
    let sound = true;
    try { sound = reminderState().settings.sound; } catch {}
    return state.deliveries
      .filter(d => activeDelivery(state, d, "desktop", now))
      .slice(0, 4)
      .map(delivery => {
        delivery.desktop.attemptedAt = now;
        delivery.desktop.leaseUntil = now + 120000;
        const alert = state.alerts.find(a => a.id === delivery.alertId)!;
        const prefix = alert.urgency === "urgent" ? "MS Teams · ด่วนมาก" : "MS Teams · รายวิชา";
        return {
          deliveryId: delivery.id,
          alertId: alert.id,
          urgency: alert.urgency,
          title: `${prefix} · ${alert.courseCode || alert.teamName}`.slice(0, 120),
          message: `${alert.summary}\n${alert.sender} · ${alert.channelName}`.slice(0, 260),
          sound,
          url: `http://127.0.0.1:3210/?teams_alert=${alert.id}`,
        };
      });
  });
}

export function teamsDesktopFeedback(input: { deliveryId: string; action: "sent" | "failed" | "acknowledge" | "snooze" }) {
  changeTeams(state => {
    const now = Date.now();
    const delivery = state.deliveries.find(d => d.id === input.deliveryId);
    if (!delivery) throw new AppError("ไม่พบการแจ้งเตือน MS Teams", 404);
    if (input.action === "acknowledge" || input.action === "snooze") {
      actOnTeamsAlert(state, delivery.alertId, input.action, now, 10);
      return;
    }
    if (input.action === "failed") {
      delivery.desktop.state = "pending";
      delivery.desktop.leaseUntil = 0;
      delivery.desktop.error = "ส่งแจ้งเตือน MS Teams ไป Windows ไม่สำเร็จ";
    } else {
      delivery.desktop.state = "sent";
      delivery.desktop.sentAt = now;
      delivery.desktop.error = undefined;
    }
  });
  return { ok: true };
}

function formatDiscordAlert(alert: MSTeamsAlert, userId?: string) {
  const mention = userId && /^\d{10,25}$/.test(userId) ? `<@${userId}> ` : "";
  const icon = alert.urgency === "urgent" ? "🚨" : "📢";
  const badge = `${MSTEAMS_URGENCY_LABELS[alert.urgency]} · ${MSTEAMS_CATEGORY_LABELS[alert.category]}`;
  const courseLine = alert.courseCode || alert.courseTitle
    ? `รายวิชา: **${[alert.courseCode, alert.courseTitle].filter(Boolean).join(" ")}** (${alert.teamName} / ${alert.channelName})`
    : `ทีม/ช่อง: **${alert.teamName}** · ${alert.channelName}`;
  const when = new Date(alert.occurredAt).toLocaleString("th-TH", { timeZone: config().timezone, dateStyle: "medium", timeStyle: "short" });
  const controls = alert.urgency === "urgent"
    ? "กด Reaction ✅ รับทราบ (หยุดเตือนซ้ำ) · 💤 เลื่อน 10 นาที"
    : "กด Reaction ✅ รับทราบ";
  const lines = [
    `${mention}${icon} **MS Teams · ${badge}**`,
    courseLine,
    `ผู้ส่ง: ${alert.sender} · ${when}`,
    "",
    `**สรุป:** ${alert.summary}`,
    ...(alert.snippet && alert.snippet !== alert.summary ? [`> ${alert.snippet.slice(0, 380)}`] : []),
    "",
    `ดูใน Axercise: http://127.0.0.1:3210/?teams_alert=${alert.id}`,
    ...(alert.webUrl ? [`เปิดใน MS Teams: ${alert.webUrl}`] : []),
    controls,
    `รหัส: \`${alert.id}\``,
  ];
  return lines.join("\n").slice(0, 1950);
}

async function checkTeamsDiscordReactions() {
  const bot = config().discord.find(d => d.agent === "secretary");
  const state = teamsState();
  if (!state.settings.enabled || !bot?.token || !bot.allowedUserId) return;
  const messages = state.deliveries
    .filter(d => d.discordMessageId && d.discordChannelId && state.alerts.some(a => a.id === d.alertId && a.status === "pending"))
    .sort((a, b) => (a.reactionsCheckedAt || 0) - (b.reactionsCheckedAt || 0))
    .slice(0, 6);

  for (const message of messages) {
    if ((message.reactionsCheckedAt || 0) > Date.now() - 30000) continue;
    changeTeams(s => {
      const target = s.deliveries.find(d => d.id === message.id);
      if (target) target.reactionsCheckedAt = Date.now();
    });
    try {
      for (const [emoji, action] of [["✅", "acknowledge"], ["💤", "snooze"]] as const) {
        if (message.consumedReactions?.includes(emoji)) continue;
        const endpoint = `channels/${message.discordChannelId}/messages/${message.discordMessageId}/reactions/${encodeURIComponent(emoji)}`;
        const users = await discordRequest(`${endpoint}?limit=100`) as { id: string }[];
        if (!users.some(u => u.id === bot.allowedUserId)) continue;
        updateTeamsAlert(message.alertId, action, 10);
        try { await discordRequest(`${endpoint}/${bot.allowedUserId}`, { method: "DELETE" }); } catch {}
        changeTeams(s => {
          const target = s.deliveries.find(d => d.id === message.id);
          if (target) {
            target.consumedReactions ||= [];
            target.consumedReactions.push(emoji);
          }
        });
        const alert = teamsState().alerts.find(a => a.id === message.alertId);
        if (alert) {
          const statusLine = action === "acknowledge"
            ? "✅ รับทราบแล้ว"
            : `💤 เลื่อนเตือนถึง ${new Date(alert.snoozedUntil).toLocaleString("th-TH", { timeZone: config().timezone })}`;
          try {
            await discordRequest(`channels/${message.discordChannelId}/messages/${message.discordMessageId}`, {
              method: "PATCH",
              body: JSON.stringify({ content: `${formatDiscordAlert(alert)}\n\n${statusLine}`.slice(0, 1950), allowed_mentions: { parse: [] } }),
            });
          } catch {}
        }
        break;
      }
    } catch {}
  }
}

let dispatching: Promise<void> | undefined;

export async function dispatchTeamsDiscord() {
  if (dispatching) return dispatching;
  dispatching = (async () => {
    const bot = config().discord.find(d => d.agent === "secretary");
    if (!bot?.token || !bot.channelId) return;
    await checkTeamsDiscordReactions();
    const initial = teamsState();
    const candidates = initial.deliveries.filter(d => activeDelivery(initial, d, "discord", Date.now())).slice(0, 4);
    for (const original of candidates) {
      const state = teamsState();
      const alert = state.alerts.find(a => a.id === original.alertId);
      if (!alert || !activeDelivery(state, original, "discord", Date.now())) continue;
      changeTeams(s => {
        const d = s.deliveries.find(item => item.id === original.id);
        if (d) {
          d.discord.attemptedAt = Date.now();
          d.discord.leaseUntil = Date.now() + 120000;
        }
      });
      try {
        const userId = /^\d{10,25}$/.test(bot.allowedUserId) ? bot.allowedUserId : undefined;
        const sent = await discordRequest(`channels/${bot.channelId}/messages`, {
          method: "POST",
          body: JSON.stringify({
            content: formatDiscordAlert(alert, userId),
            allowed_mentions: { parse: [], users: userId ? [userId] : [] },
          }),
        });
        changeTeams(s => {
          const d = s.deliveries.find(item => item.id === original.id);
          if (d) {
            d.discord = { state: "sent", sentAt: Date.now() };
            d.discordMessageId = sent.id;
            d.discordChannelId = bot.channelId;
          }
        });
        const reactions = alert.urgency === "urgent" ? ["✅", "💤"] : ["✅"];
        for (const emoji of reactions) {
          try { await discordRequest(`channels/${bot.channelId}/messages/${sent.id}/reactions/${encodeURIComponent(emoji)}/@me`, { method: "PUT" }); } catch {}
        }
      } catch {
        changeTeams(s => {
          const d = s.deliveries.find(item => item.id === original.id);
          if (d) {
            d.discord.leaseUntil = 0;
            d.discord.error = "ส่งแจ้งเตือน MS Teams เข้า Discord ไม่สำเร็จ ตรวจห้องและสิทธิ์ของ Secretary";
          }
        });
      }
    }
  })();
  try { return await dispatching; } finally { dispatching = undefined; }
}
