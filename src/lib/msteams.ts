export type MSTeamsAlertUrgency = "urgent" | "important";
export type MSTeamsAlertCategory = "exam" | "assignment" | "schedule_change" | "announcement" | "grade" | "mention" | "course" | "other";
export type MSTeamsAlertSource = "graph_channel" | "graph_chat" | "graph_assignment" | "webhook" | "test";

export type MSTeamsChannelDelivery = {
  state: "pending" | "sent" | "skipped";
  attemptedAt?: number;
  sentAt?: number;
  leaseUntil?: number;
  error?: string;
};

export type MSTeamsAlertDelivery = {
  id: string;
  alertId: string;
  slot: string;
  createdAt: number;
  superseded?: boolean;
  desktop: MSTeamsChannelDelivery;
  discord: MSTeamsChannelDelivery;
  discordMessageId?: string;
  discordChannelId?: string;
  reactionsCheckedAt?: number;
  consumedReactions?: string[];
};

export type MSTeamsAlert = {
  id: string;
  dedupeKey: string;
  source: MSTeamsAlertSource;
  urgency: MSTeamsAlertUrgency;
  category: MSTeamsAlertCategory;
  title: string;
  summary: string;
  snippet: string;
  sender: string;
  teamId?: string;
  teamName: string;
  channelId?: string;
  channelName: string;
  courseId?: string;
  courseCode?: string;
  courseTitle?: string;
  webUrl?: string;
  reason: string;
  classifiedBy: "rules" | "ai" | "assignment" | "test";
  status: "pending" | "acknowledged" | "dismissed";
  snoozedUntil: number;
  occurredAt: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  acknowledgedAt?: number;
};

export type MSTeamsChannelSummary = {
  id: string;
  displayName: string;
  description?: string;
  membershipType?: string;
  webUrl?: string;
};

export type MSTeamsTeamSummary = {
  id: string;
  displayName: string;
  description?: string;
  isCourseLike: boolean;
  matchedCourseId?: string;
  matchedCourseCode?: string;
  matchedCourseTitle?: string;
  channels: MSTeamsChannelSummary[];
  updatedAt: number;
};

export type MSTeamsMessage = {
  id: string;
  teamId?: string;
  teamName?: string;
  channelId?: string;
  channelName?: string;
  chatId?: string;
  subject: string;
  text: string;
  sender: string;
  senderId?: string;
  importance: "normal" | "high" | "urgent";
  createdAt: string;
  webUrl?: string;
  mentionedMe?: boolean;
  mentions?: string[];
};

export type MSTeamsAssignment = {
  id: string;
  classId: string;
  className?: string;
  title: string;
  instructions: string;
  status: string;
  dueDateTime?: string;
  createdDateTime?: string;
  webUrl?: string;
};

export type MSTeamsSettings = {
  enabled: boolean;
  pollMinutes: number;
  watchAllCourseTeams: boolean;
  watchedTeamIds: string[];
  ignoredTeamIds: string[];
  includeChats: boolean;
  includeAssignments: boolean;
  aiTriage: boolean;
  customKeywords: string[];
  desktop: boolean;
  discord: boolean;
  repeatUrgentMinutes: number;
};

export type MSTeamsState = {
  version: 1;
  settings: MSTeamsSettings;
  teams: MSTeamsTeamSummary[];
  cursors: Record<string, string>;
  seenKeys: Record<string, number>;
  alerts: MSTeamsAlert[];
  deliveries: MSTeamsAlertDelivery[];
  lastPollAt: number;
  lastPollError?: string;
  lastPermissionHint?: string;
  lastWebhookAt?: number;
};

export type MSTeamsConnectionPublic = {
  graphConfigured: boolean;
  graphConnected: boolean;
  tenantId: string;
  clientId: string;
  hasClientSecret: boolean;
  includeEducationScope: boolean;
  accountEmail?: string;
  accountName?: string;
  webhookEnabled: boolean;
  webhookSecretConfigured: boolean;
  webhookUrl: string;
  lastAuthError?: string;
  lastPollAt: number;
  lastPollError?: string;
  lastPermissionHint?: string;
  lastWebhookAt?: number;
};

export type MSTeamsFeed = {
  connection: MSTeamsConnectionPublic;
  settings: MSTeamsSettings;
  teams: MSTeamsTeamSummary[];
  alerts: MSTeamsAlert[];
  deliveries: MSTeamsAlertDelivery[];
  unreadCount: number;
  urgentCount: number;
  discordConfigured: boolean;
  nativeAvailable: boolean;
};

export const MSTEAMS_CATEGORY_LABELS: Record<MSTeamsAlertCategory, string> = {
  exam: "สอบ / Quiz",
  assignment: "การบ้าน / งาน",
  schedule_change: "เปลี่ยนตาราง / งดคลาส",
  announcement: "ประกาศรายวิชา",
  grade: "คะแนน / เกรด",
  mention: "กล่าวถึง (@mention)",
  course: "อัปเดตรายวิชา",
  other: "แจ้งเตือนสำคัญ",
};

export const MSTEAMS_URGENCY_LABELS: Record<MSTeamsAlertUrgency, string> = {
  urgent: "ด่วนมาก",
  important: "สำคัญ",
};

export const MSTEAMS_SOURCE_LABELS: Record<MSTeamsAlertSource, string> = {
  graph_channel: "ช่องทีม (Graph)",
  graph_chat: "แชท Teams (Graph)",
  graph_assignment: "Teams Education Assignment",
  webhook: "Teams Workflows Webhook",
  test: "ทดสอบระบบ",
};

export function defaultMSTeamsSettings(): MSTeamsSettings {
  return {
    enabled: true,
    pollMinutes: 3,
    watchAllCourseTeams: true,
    watchedTeamIds: [],
    ignoredTeamIds: [],
    includeChats: true,
    includeAssignments: true,
    aiTriage: true,
    customKeywords: [],
    desktop: true,
    discord: true,
    repeatUrgentMinutes: 10,
  };
}

export function safeTeamsUrl(value?: string | null): string | undefined {
  if (!value || typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000 || /[\u0000-\u0020\u007f]/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function teamsAlertIsActive(alert: MSTeamsAlert, now = Date.now()) {
  if (alert.status !== "pending") return false;
  if (alert.expiresAt && alert.expiresAt <= now) return false;
  if (alert.snoozedUntil > now) return false;
  return true;
}
