import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-msteams-test-"));
process.env.AXERCISE_DATA_DIR = directory;

const store = await import("../src/server/store.ts");
const msteams = await import("../src/server/msteams.ts");
const classifier = await import("../src/server/msteams-classifier.ts");
const { defaultMSTeamsSettings } = await import("../src/lib/msteams.ts");
const { learningSchemas } = await import("../src/lib/learning.ts");
const webhookRoute = await import("../src/app/api/msteams/webhook/route.ts");
const internalRoute = await import("../src/app/api/internal/msteams/route.ts");

const originalFetch = globalThis.fetch;
const NOW = Date.parse("2030-06-01T10:00:00+07:00");

function sampleCourses() {
  const iso = new Date(NOW).toISOString();
  const termId = randomUUID();
  return [
    learningSchemas.courses.parse({
      id: randomUUID(),
      termId,
      code: "CS 101",
      title: "Data Structures",
      teacher: "อ.สมชาย",
      createdAt: iso,
      updatedAt: iso,
      revision: 1,
    }),
  ];
}

beforeEach(() => {
  globalThis.fetch = originalFetch;
  store.atomicJSON(path.join(directory, "msteams.json"), msteams.newTeamsState());
  store.updateConfig(c => {
    c.msteams = store.defaultMSTeamsConfig();
    const bot = c.discord.find(b => b.agent === "secretary")!;
    bot.token = "TEST_BOT_SECRET";
    bot.channelId = "123456789012345678";
    bot.allowedUserId = "987654321098765432";
  });
});

after(() => {
  globalThis.fetch = originalFetch;
  const target = path.resolve(directory);
  assert.ok(target.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(target).startsWith("axercise-msteams-test-"));
  fs.rmSync(target, { recursive: true, force: true });
});

test("classifier detects urgent and important course alerts, strips HTML, and suppresses noise", () => {
  const courses = sampleCourses();
  const settings = defaultMSTeamsSettings();

  assert.equal(classifier.stripTeamsHtml("<p>สวัสดี <at id=\"0\">นิสิต</at><br/>งดคลาสวันนี้</p>"), "สวัสดี @นิสิต\nงดคลาสวันนี้");
  assert.equal(classifier.isCourseLikeTeamName("01418113 Computer Programming Sec 1"), true);
  assert.equal(classifier.isCourseLikeTeamName("Coffee Hangout"), false);

  const urgent = classifier.classifyTeamsCandidate({
    source: "graph_channel",
    teamName: "CS101 Sec 1",
    channelName: "General",
    subject: "ประกาศด่วน",
    text: "<p>วันนี้งดคลาสและย้ายห้องสอบกลางภาคไปตึก 3</p>",
    sender: "อ.สมชาย",
    courses,
    settings,
    now: NOW,
  });
  assert.equal(urgent.action, "alert");
  if (urgent.action === "alert") {
    assert.equal(urgent.urgency, "urgent");
    assert.equal(urgent.category, "schedule_change");
    assert.equal(urgent.matchedCourse?.courseCode, "CS 101");
  }

  const homework = classifier.classifyTeamsCandidate({
    source: "graph_channel",
    teamName: "MATH 201",
    channelName: "General",
    subject: "",
    text: "สั่งการบ้านชุดที่ 3 กำหนดส่งวันศุกร์นี้ครับ",
    sender: "อาจารย์",
    courses,
    settings,
    now: NOW,
  });
  assert.equal(homework.action, "alert");
  if (homework.action === "alert") {
    assert.equal(homework.urgency, "important");
    assert.equal(homework.category, "assignment");
  }

  const noise = classifier.classifyTeamsCandidate({
    source: "graph_channel",
    teamName: "CS101 Sec 1",
    channelName: "General",
    subject: "",
    text: "ขอบคุณครับ",
    sender: "เพื่อนร่วมชั้น",
    courses,
    settings,
    now: NOW,
  });
  assert.equal(noise.action, "ignore");

  const ownMsg = classifier.classifyTeamsCandidate({
    source: "graph_channel",
    teamName: "CS101 Sec 1",
    channelName: "General",
    subject: "",
    text: "งดคลาสวันนี้ครับ",
    sender: "Me",
    senderId: "user-self",
    myUserId: "user-self",
    courses,
    settings,
    now: NOW,
  });
  assert.equal(ownMsg.action, "ignore");

  const ambiguous = classifier.classifyTeamsCandidate({
    source: "graph_channel",
    teamName: "CS101 Sec 1",
    channelName: "General",
    subject: "",
    text: "ช่วยเตรียมคอมพิวเตอร์และติดตั้งโปรแกรมให้เรียบร้อยก่อนเข้าห้องเรียนสัปดาห์หน้า",
    sender: "อ.สมชาย",
    courses,
    settings,
    now: NOW,
  });
  assert.equal(ambiguous.action, "ai_triage");
});

test("important alerts notify once while urgent alerts repeat until acknowledged and support snooze", () => {
  const state = msteams.newTeamsState();
  const baseAlert = {
    id: "a".repeat(24),
    dedupeKey: "k1",
    source: "webhook" as const,
    category: "assignment" as const,
    title: "CS101 · การบ้าน",
    summary: "มีการบ้านใหม่",
    snippet: "ส่งวันศุกร์",
    sender: "อาจารย์",
    teamName: "CS101",
    channelName: "General",
    reason: "การบ้าน",
    classifiedBy: "rules" as const,
    status: "pending" as const,
    snoozedUntil: 0,
    occurredAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    expiresAt: NOW + 24 * 3600000,
  };

  state.alerts.push({ ...baseAlert, urgency: "important" });
  for (const min of [0, 10, 20, 60]) msteams.advanceTeamsAlerts(state, NOW + min * msteams.MINUTE);
  assert.equal(state.deliveries.length, 1, "normal important alert should fire once only");
  assert.equal(state.deliveries[0].slot, "initial");

  const urgentState = msteams.newTeamsState();
  urgentState.alerts.push({ ...baseAlert, id: "b".repeat(24), urgency: "urgent" });
  for (const min of [0, 9, 10, 20, 120]) msteams.advanceTeamsAlerts(urgentState, NOW + min * msteams.MINUTE);
  assert.deepEqual(urgentState.deliveries.map(d => d.slot), ["initial", "repeat:1", "repeat:2", "repeat:12"]);
  assert.equal(urgentState.deliveries.filter(d => !d.superseded).length, 1);

  assert.ok(msteams.actOnTeamsAlert(urgentState, "b".repeat(24), "snooze", NOW + 120 * msteams.MINUTE, 10));
  msteams.advanceTeamsAlerts(urgentState, NOW + 129 * msteams.MINUTE);
  assert.equal(urgentState.deliveries.length, 4);
  msteams.advanceTeamsAlerts(urgentState, NOW + 130 * msteams.MINUTE);
  assert.equal(urgentState.deliveries.length, 5);

  assert.ok(msteams.actOnTeamsAlert(urgentState, "b".repeat(24), "acknowledge", NOW + 131 * msteams.MINUTE));
  msteams.advanceTeamsAlerts(urgentState, NOW + 200 * msteams.MINUTE);
  assert.equal(urgentState.deliveries.length, 5);
});

test("Windows desktop lease and Discord Secretary delivery sync acknowledge and snooze securely", async () => {
  const alert = msteams.addTestTeamsAlert("urgent");
  const leased = msteams.leaseTeamsDesktop();
  assert.equal(leased.length, 1);
  assert.equal(leased[0].alertId, alert.id);
  assert.equal(msteams.leaseTeamsDesktop().length, 0);

  let posts = 0;
  let reactingUser = "other-user";
  let emoji = "✅";
  globalThis.fetch = async (input, options) => {
    const url = String(input), method = options?.method || "GET";
    if (method === "POST") {
      posts++;
      const payload = JSON.parse(String(options?.body));
      assert.deepEqual(payload.allowed_mentions, { parse: [], users: ["987654321098765432"] });
      return Response.json({ id: "333333333333333333" });
    }
    if (method === "GET") return Response.json(url.includes(encodeURIComponent(emoji)) ? [{ id: reactingUser }] : []);
    return new Response(null, { status: method === "PUT" ? 204 : 200 });
  };

  await msteams.dispatchTeamsDiscord();
  assert.equal(posts, 1);
  msteams.changeTeams(s => { s.deliveries[0].reactionsCheckedAt = 0; });
  await msteams.dispatchTeamsDiscord();
  assert.equal(msteams.teamsState().alerts[0].status, "pending", "other users cannot acknowledge");

  reactingUser = "987654321098765432";
  msteams.changeTeams(s => { s.deliveries[0].reactionsCheckedAt = 0; });
  await msteams.dispatchTeamsDiscord();
  assert.equal(msteams.teamsState().alerts[0].status, "acknowledged");
  assert.equal(posts, 1);
});

test("Teams Workflows webhook verifies secret, deduplicates retries, and never leaks secrets", async () => {
  globalThis.fetch = async () => Response.json({ id: "444444444444444444" });
  const denied = await webhookRoute.POST(new Request("http://127.0.0.1:3210/api/msteams/webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ teamName: "CS101", body: "งดคลาส" }),
  }));
  assert.equal(denied.status, 403);

  const { secret } = msteams.rotateTeamsWebhookSecret();
  assert.ok(secret.length >= 32);

  // Public settings and feed must never expose any MS Teams secret.
  store.updateConfig(c => {
    c.msteams = { ...store.msteamsConfig(c), clientId: "client-id", clientSecret: "PRIVATE_TEAMS_SECRET", refreshToken: "PRIVATE_TEAMS_REFRESH", accessToken: "PRIVATE_TEAMS_ACCESS" };
  });
  const combinedPublic = JSON.stringify([store.publicSettings(), msteams.teamsFeed()]);
  for (const leaked of [secret, "PRIVATE_TEAMS_SECRET", "PRIVATE_TEAMS_REFRESH", "PRIVATE_TEAMS_ACCESS"]) {
    assert.equal(combinedPublic.includes(leaked), false);
  }

  const wrong = await webhookRoute.POST(new Request("http://127.0.0.1:3210/api/msteams/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-axercise-teams-secret": "wrong" },
    body: JSON.stringify({ teamName: "CS101", body: "งดคลาส" }),
  }));
  assert.equal(wrong.status, 401);

  const payload = { id: "msg-001", teamName: "CS101", channelName: "General", sender: "อาจารย์", body: "ประกาศย้ายห้องสอบเป็นห้อง 402", webUrl: "https://teams.microsoft.com/l/message/123" };
  const ok1 = await webhookRoute.POST(new Request("http://127.0.0.1:3210/api/msteams/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-axercise-teams-secret": secret },
    body: JSON.stringify(payload),
  }));
  assert.equal(ok1.status, 200);
  const body1 = await ok1.json() as { alertCreated: boolean; alert?: { urgency: string } };
  assert.equal(body1.alertCreated, true);
  assert.equal(body1.alert?.urgency, "urgent");

  const ok2 = await webhookRoute.POST(new Request("http://127.0.0.1:3210/api/msteams/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
  }));
  const body2 = await ok2.json() as { alertCreated: boolean };
  assert.equal(body2.alertCreated, false, "duplicate webhook delivery must not create a second alert");

  const unauthInternal = await internalRoute.POST(new Request("http://127.0.0.1:3210/api/internal/msteams", {
    method: "POST",
    headers: { host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify({ action: "sent", deliveryId: "a".repeat(24) }),
  }));
  assert.equal(unauthInternal.status, 401);
});

test("Graph scan respects initial baseline window, creates alerts for recent posts, and reports admin consent cleanly", async () => {
  store.updateConfig(c => {
    c.msteams = {
      ...store.msteamsConfig(c),
      clientId: "test-client",
      refreshToken: "test-refresh",
      accessToken: "test-access",
      expiresAt: Date.now() + 3600000,
      accountId: "my-user-id",
    };
  });
  const recentIso = new Date(Date.now() - 5 * 60000).toISOString();
  const oldIso = new Date(Date.now() - 10 * 86400000).toISOString();
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("/me/joinedTeams")) return Response.json({ value: [{ id: "team-1", displayName: "CPE 231 Algorithms", description: "" }] });
    if (url.includes("/teams/team-1/channels?")) return Response.json({ value: [{ id: "chan-1", displayName: "General" }] });
    if (url.includes("/teams/team-1/channels/chan-1/messages")) {
      return Response.json({
        value: [
          { id: "old-msg", createdDateTime: oldIso, from: { user: { id: "prof", displayName: "Prof" } }, body: { contentType: "text", content: "งดคลาสเมื่อสองสัปดาห์ก่อน" } },
          { id: "new-msg", createdDateTime: recentIso, from: { user: { id: "prof", displayName: "Prof" } }, subject: "Quiz Today", body: { contentType: "text", content: "มีสอบย่อยในคาบวันนี้ครับ" } },
        ],
      });
    }
    if (url.includes("/me/chats")) return Response.json({ value: [] });
    return Response.json({ value: [] });
  };

  const scan = await msteams.runTeamsScan(true);
  assert.equal(scan.scanned, true);
  assert.equal(scan.created, 1, "baseline scan must alert only on recent message and ignore 10-day-old history");
  assert.equal(msteams.teamsState().alerts[0].urgency, "urgent");

  // Simulate tenant admin consent error on next forced scan.
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "Authorization_RequestDenied", message: "AADSTS65001" } }), { status: 403 });
  const deniedScan = await msteams.runTeamsScan(true);
  assert.equal(deniedScan.scanned, true);
  assert.ok(msteams.teamsFeed().connection.lastPermissionHint?.includes("Teams Workflows Webhook"));
});

test("msteams MCP server initializes, lists all tools, and never leaks service token", () => {
  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  ].join("\n") + "\n";
  const r = spawnSync(process.execPath, ["scripts/msteams-mcp.mjs"], {
    input,
    encoding: "utf8",
    env: { ...process.env, AXERCISE_AGENT: "hermes", AXERCISE_SERVICE_TOKEN: "DO_NOT_LEAK_TOKEN" },
    windowsHide: true,
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.includes("DO_NOT_LEAK_TOKEN"), false);
  const responses = r.stdout.trim().split("\n").map(line => JSON.parse(line));
  const tools = responses.find(msg => msg.id === 2).result.tools;
  for (const name of [
    "msteams_status",
    "msteams_teams_list",
    "msteams_channels_list",
    "msteams_messages_read",
    "msteams_chats_list",
    "msteams_chat_messages_read",
    "msteams_assignments_list",
    "msteams_alerts_list",
    "msteams_alerts_scan",
    "msteams_alerts_update",
    "msteams_settings_update",
  ]) {
    assert.equal(tools.some((t: any) => t.name === name), true, `missing MCP tool ${name}`);
  }
});
