import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { learningSchemas, type LearningState } from "../src/lib/learning";
import { checkInSeconds, defaultDiscipline, disciplineOf, shiftStudyDate, studyDate, studyOccurrences, studyReminderCandidates, studySecondsByDay, studySummary, studyTime } from "../src/lib/study-discipline";
import { actOnReminder, advanceReminders, collectReminderCandidates, newReminderState, reconcileReminders } from "../src/server/reminder-engine";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-discipline-test-"));
process.env.AXERCISE_DATA_DIR = directory;
const store = await import("../src/server/learning-store.ts");
const { atomicJSON } = await import("../src/server/store.ts");
const { applyStudyAction, changeStudy, studyActionSchema } = await import("../src/server/study-discipline.ts");
const backup = await import("../src/server/learning-backup.ts");
const NOW = Date.parse("2031-06-02T20:00:00+07:00"), M = 60000, iso = (n: number) => new Date(n).toISOString();
beforeEach(() => atomicJSON(path.join(store.LEARNING, "catalog.json"), store.emptyLearning()));
after(() => { const target = path.resolve(directory); assert.ok(target.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(target).startsWith("axercise-discipline-test-")); fs.rmSync(target, { recursive: true, force: true }); });
function fixture() {
  const state = store.emptyLearning(), base = () => ({ id: randomUUID(), title: "วิชาทดสอบ", createdAt: iso(NOW), updatedAt: iso(NOW), revision: 1 });
  const term = learningSchemas.terms.parse({ ...base(), year: "2031" }); state.records.terms.push(term);
  const course = learningSchemas.courses.parse({ ...base(), termId: term.id }); state.records.courses.push(course);
  return { state, course, base };
}
function act(state: LearningState, input: Record<string, unknown>, now = NOW) { const result = applyStudyAction(state, studyActionSchema.parse({ ...input, revision: disciplineOf(state).revision }), now); store.validateLearning(state); return result; }
function routine(state: LearningState, courseId: string, now = NOW) { act(state, { action: "routine", routine: { courseId, title: "อ่านตามวิธีของฉัน", weekdays: [0, 1, 2, 3, 4, 5, 6], time: "20:00", targetMinutes: 30, goal: "อ่านต่อจากที่ค้าง", enabled: true } }, now); return disciplineOf(state).routines.at(-1)!; }
function finish(state: LearningState, now: number, note = "อ่านถึงหน้า 24 ครั้งหน้าต่อข้อ 3") { const f = state.records.focus.at(-1)!; act(state, { action: "finish", sessionId: f.id, sessionRevision: f.revision, note, takeBreak: false }, now); }
function loggedSession(state: LearningState, courseId: string, start: number, minutes: number) { act(state, { action: "start", courseId, title: "อ่านหนังสือ", minutes }, start); finish(state, start + minutes * M); }

test("older catalogs migrate without losing timers and retain discipline across JSON reload", () => {
  const { state, course, base } = fixture(); delete state.discipline;
  const legacy = { ...base(), courseId: course.id, startedAt: iso(NOW), endedAt: iso(NOW + 30 * M), duration: 1800, note: "รอบเดิม" };
  (state.records.focus as unknown[]).push(legacy);
  const loaded = store.validateLearning(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(disciplineOf(loaded), defaultDiscipline()); assert.equal(loaded.records.focus[0].note, "รอบเดิม");
  assert.equal(studySummary(loaded, NOW + 31 * M).current, 1);
});
test("weekly routines respect Bangkok dates, selected weekdays, start date and archived terms", () => {
  const { state, course } = fixture(), r = routine(state, course.id);
  assert.equal(studyDate(Date.parse("2031-06-02T17:01:00Z")), "2031-06-03");
  assert.equal(studyOccurrences(state, "2031-06-01").length, 0); assert.equal(studyOccurrences(state, "2031-06-02")[0].plannedAt, iso(NOW));
  r.weekdays = [new Date("2031-06-02T00:00:00Z").getUTCDay()]; assert.equal(studyOccurrences(state, "2031-06-03").length, 0);
  state.records.terms[0].archived = true; assert.equal(studyOccurrences(state, "2031-06-02").length, 0);
});
test("completed focus history imported from Notion does not require another machine's local check-in", () => {
  const { state, course, base } = fixture();
  state.records.focus.push(learningSchemas.focus.parse({ ...base(), courseId: course.id, startedAt: iso(NOW), endedAt: iso(NOW + 30 * M), confirmedAt: iso(NOW + 30 * M), checkInId: randomUUID(), duration: 1800, note: "ประวัติที่ซิงก์มา" }));
  assert.doesNotThrow(() => store.validateLearning(state)); assert.equal(studySummary(state, NOW + 30 * M).todayDone, true);
});
test("start and resume survive reload and reject another active session or stale tabs", () => {
  const { state, course } = fixture(); routine(state, course.id);
  act(state, { action: "start", occurrenceId: studyOccurrences(state, studyDate(NOW))[0].id });
  const loaded = store.validateLearning(JSON.parse(JSON.stringify(state))), f = loaded.records.focus[0];
  assert.equal(f.checkInId, disciplineOf(loaded).checkIns[0].id); assert.equal(studySummary(loaded, NOW + 30 * M).seconds, 0);
  assert.throws(() => act(loaded, { action: "start", courseId: course.id }), /ยังไม่จบ/);
  assert.throws(() => applyStudyAction(loaded, studyActionSchema.parse({ action: "settings", revision: 0, settings: {} }), NOW), /เปลี่ยน/);
  act(loaded, { action: "pause", sessionId: f.id, sessionRevision: f.revision }, NOW + 10 * M);
  assert.throws(() => act(loaded, { action: "resume", sessionId: f.id, sessionRevision: 1 }, NOW + 15 * M), /เปลี่ยน/);
});
test("pause time is excluded, a note is required, and credit is capped at the timer goal", () => {
  const { state, course } = fixture(); act(state, { action: "start", courseId: course.id, minutes: 30 }); const f = state.records.focus[0];
  act(state, { action: "pause", sessionId: f.id, sessionRevision: f.revision }, NOW + 10 * M);
  act(state, { action: "resume", sessionId: f.id, sessionRevision: f.revision }, NOW + 20 * M);
  assert.throws(() => finish(state, NOW + 25 * M, "  "));
  finish(state, NOW + 25 * M); assert.equal(studySummary(state, NOW + 25 * M).seconds, 15 * 60);
  const other = fixture(); loggedSession(other.state, other.course.id, NOW, 30); assert.equal(studySummary(other.state, NOW + 31 * M).seconds, 1800);
});
test("finishing while paused never credits the paused interval", () => {
  const { state, course } = fixture(); act(state, { action: "start", courseId: course.id, minutes: 30 }); const f = state.records.focus[0];
  act(state, { action: "pause", sessionId: f.id, sessionRevision: f.revision }, NOW + 8 * M); finish(state, NOW + 60 * M);
  assert.equal(studySummary(state, NOW + 60 * M).seconds, 8 * 60);
});
test("sessions crossing midnight split active seconds between Bangkok days", () => {
  const { state, course } = fixture(), start = studyTime("2031-06-02", "23:50");
  act(state, { action: "settings", settings: { dailyGoalMinutes: 5 } }, start);
  loggedSession(state, course.id, start, 20);
  const totals = studySecondsByDay(state, start + 20 * M); assert.equal(totals["2031-06-02"], 600); assert.equal(totals["2031-06-03"], 600);
  assert.equal(studySummary(state, start + 20 * M).current, 2);
});
test("leaving a timer running overnight credits no more than its planned duration", () => {
  const { state, course } = fixture(); act(state, { action: "start", courseId: course.id, minutes: 25 }); finish(state, NOW + 12 * 60 * M);
  const seconds = studySecondsByDay(state, NOW + 12 * 60 * M); assert.equal(seconds[studyDate(NOW)], 1500); assert.equal(seconds[shiftStudyDate(studyDate(NOW), 1)] || 0, 0);
});
test("partial rounds can be continued without falsely completing a routine", () => {
  const { state, course } = fixture(); routine(state, course.id); const id = studyOccurrences(state, studyDate(NOW))[0].id;
  act(state, { action: "start", occurrenceId: id }); finish(state, NOW + 10 * M);
  const c = disciplineOf(state).checkIns[0]; assert.equal(c.status, "partial"); assert.equal(checkInSeconds(state, c.id), 600);
  act(state, { action: "start", occurrenceId: id }, NOW + 15 * M); assert.equal(state.records.focus[1].duration, 1200); finish(state, NOW + 35 * M);
  assert.equal(disciplineOf(state).checkIns.find(row => row.id === c.id)?.status, "completed"); assert.equal(studySummary(state, NOW + 35 * M).todayDone, true);
});
test("streak waits for today's goal, survives until midnight, and remembers the longest chain", () => {
  const { state, course } = fixture(); loggedSession(state, course.id, NOW - 2 * 86400000, 30); loggedSession(state, course.id, NOW - 86400000, 30);
  assert.equal(studySummary(state, NOW).current, 2); assert.equal(studySummary(state, NOW).todayDone, false);
  assert.equal(studySummary(state, NOW + 86400000).current, 0); assert.equal(studySummary(state, NOW + 86400000).best, 2);
});
test("changing daily goals does not rewrite earlier days or turn short old sessions into streaks", () => {
  const { state, course } = fixture(); loggedSession(state, course.id, NOW - 86400000, 10);
  act(state, { action: "settings", settings: { dailyGoalMinutes: 5 } }); loggedSession(state, course.id, NOW, 5);
  const summary = studySummary(state, NOW + 5 * M); assert.equal(summary.current, 1); assert.equal(summary.week.find(d => d.date === studyDate(NOW - 86400000))?.goalMinutes, 30);
});
test("snooze uses an explicit future time, skip requires a reason, and rest earns no streak", () => {
  const { state, course } = fixture(); routine(state, course.id); const id = studyOccurrences(state, studyDate(NOW))[0].id;
  assert.throws(() => act(state, { action: "snooze", occurrenceId: id, until: iso(NOW - M) }), /เวลาใหม่/);
  act(state, { action: "snooze", occurrenceId: id, until: iso(NOW + 30 * M) }); assert.equal(studyOccurrences(state, studyDate(NOW))[0].snoozedUntil, iso(NOW + 30 * M));
  assert.throws(() => act(state, { action: "skip", occurrenceId: id, reason: "" }));
  act(state, { action: "restDay", reason: "พักให้หายเหนื่อย" }); assert.equal(studyOccurrences(state, studyDate(NOW))[0].status, "skipped"); assert.equal(studySummary(state, NOW).current, 0); assert.equal(studyReminderCandidates(state, NOW + 120 * M).length, 0);
});
test("study alerts honor preparation and repeat settings, expire at midnight, and acknowledgement earns no credit", () => {
  const { state, course } = fixture(); routine(state, course.id); act(state, { action: "settings", settings: { repeatMinutes: 5 } });
  const reminders = newReminderState(), successful = new Set<"learning">(["learning"]);
  assert.equal(studyReminderCandidates(state, NOW - 11 * M).length, 0);
  reconcileReminders(reminders, studyReminderCandidates(state, NOW - 10 * M), successful, NOW - 10 * M);
  for (const offset of [-10, -5, 0, 4, 5, 6]) advanceReminders(reminders, NOW + offset * M);
  assert.deepEqual(reminders.deliveries.map(d => d.slot), ["before:10", "due:0", "due:1"]);
  actOnReminder(reminders, reminders.reminders[0].id, "acknowledge", NOW + 6 * M); assert.equal(studySummary(state, NOW + 6 * M).seconds, 0);
  assert.equal(studyOccurrences(state, studyDate(NOW))[0].status, "planned"); advanceReminders(reminders, studyTime("2031-06-03", "00:00")); assert.equal(reminders.deliveries.length, 3);
});
test("starting suppresses routine alerts, pausing produces a return reminder, closing day stops study alerts", () => {
  const { state, course } = fixture(); routine(state, course.id); act(state, { action: "start", occurrenceId: studyOccurrences(state, studyDate(NOW))[0].id });
  assert.equal(studyReminderCandidates(state, NOW).some(c => c.kind === "study-routine"), false);
  const f = state.records.focus[0]; act(state, { action: "pause", sessionId: f.id, sessionRevision: f.revision }, NOW + M);
  assert.equal(studyReminderCandidates(state, NOW + 11 * M).some(c => c.kind === "study-pause"), true);
  finish(state, NOW + 15 * M); act(state, { action: "closeDay", reflection: "อ่านได้เล็กน้อย", tomorrow: "ต่อหน้า 25" }, NOW + 120 * M);
  assert.equal(studyReminderCandidates(state, NOW + 120 * M).length, 0); assert.equal(disciplineOf(state).days[0].tomorrow, "ต่อหน้า 25");
});
test("homework is started with a timer but never automatically marked submitted", () => {
  const { state, course, base } = fixture(), a = learningSchemas.assignments.parse({ ...base(), courseId: course.id, deadline: iso(NOW) }); state.records.assignments.push(a);
  act(state, { action: "start", courseId: course.id, assignmentId: a.id, minutes: 5 }); assert.equal(a.status, "Doing"); finish(state, NOW + 5 * M); assert.equal(a.status, "Doing");
  state.records.assignments[0].status = "Completed"; assert.ok(collectReminderCandidates(state, [], [], NOW + 5 * M).some(c => c.aliases.includes(`assignment:${a.id}`))); state.records.assignments[0].status = "Submitted"; assert.equal(collectReminderCandidates(state, [], [], NOW + 5 * M).some(c => c.aliases.includes(`assignment:${a.id}`)), false);
});
test("academic deadlines warn once at 7 days, 1 day and 3 hours before normal repeating alerts", () => {
  const { state, course, base } = fixture(), due = NOW + 8 * 86400000;
  state.records.assignments.push(learningSchemas.assignments.parse({ ...base(), courseId: course.id, deadline: iso(due) }));
  const reminders = newReminderState(); reconcileReminders(reminders, collectReminderCandidates(state, [], [], NOW), new Set(["learning"]), NOW);
  const slots = new Set<string>();
  for (const at of [due - 7 * 86400000, due - 6 * 86400000, due - 86400000, due - 20 * 60 * M, due - 180 * M, due - 100 * M, due - 30 * M, due]) { advanceReminders(reminders, at); for (const d of reminders.deliveries) slots.add(d.slot); }
  assert.deepEqual([...slots], ["early:10080", "early:1440", "early:180", "before:30", "due:0"]);
});
test("transaction errors preserve the on-disk catalog and stale tabs cannot duplicate starts", () => {
  const { state, course } = fixture(); atomicJSON(path.join(store.LEARNING, "catalog.json"), state);
  changeStudy({ action: "start", revision: 0, courseId: course.id, minutes: 5 }, NOW);
  const before = fs.readFileSync(path.join(store.LEARNING, "catalog.json"), "utf8");
  assert.throws(() => changeStudy({ action: "start", revision: 0, courseId: course.id }, NOW), /เปลี่ยน/);
  assert.equal(fs.readFileSync(path.join(store.LEARNING, "catalog.json"), "utf8"), before); assert.equal(store.readLearning().records.focus.length, 1);
});
test("future one-off plans can be inspected and cancelled without creating fake progress", () => {
  const { state, course } = fixture(), tomorrow = shiftStudyDate(studyDate(NOW), 1);
  act(state, { action: "plan", courseId: course.id, date: tomorrow, time: "19:30", title: "เรียนพรุ่งนี้", minutes: 20 });
  assert.equal(studyOccurrences(state, tomorrow).length, 1); assert.equal(studyOccurrences(state, studyDate(NOW)).length, 0);
  const c = disciplineOf(state).checkIns[0]; act(state, { action: "cancelPlan", id: c.id });
  assert.equal(studyOccurrences(state, tomorrow)[0].status, "skipped"); assert.equal(studyReminderCandidates(state, studyTime(tomorrow, "19:30")).length, 0);
  assert.equal(studySummary(state, NOW).seconds, 0);
});
test("full and per-course ZIP backups preserve study history without replacing unrelated schedules or global settings", () => {
  const { state, course, base } = fixture(), other = learningSchemas.courses.parse({ ...base(), termId: course.termId }); state.records.courses.push(other);
  routine(state, course.id); routine(state, other.id); loggedSession(state, course.id, NOW, 30); atomicJSON(path.join(store.LEARNING, "catalog.json"), state);
  const all = backup.exportLearning(), perCourse = backup.exportLearning(course.id), selected = backup.validateBackup(perCourse).incoming;
  assert.equal(disciplineOf(selected).routines.length, 1); assert.equal(disciplineOf(selected).checkIns.length, 1); assert.equal(disciplineOf(selected).days.length, 0);
  store.changeLearning(s => { s.discipline!.settings.dailyGoalMinutes = 45; s.discipline!.routines[1].title = "วิชาอื่นยังอยู่"; });
  const preview = backup.previewRestore(perCourse); backup.applyRestore(preview.stageId, "backup");
  assert.equal(disciplineOf(store.readLearning()).settings.dailyGoalMinutes, 45); assert.equal(disciplineOf(store.readLearning()).routines[1].title, "วิชาอื่นยังอยู่");
  const fullPreview = backup.previewRestore(all); assert.ok(fullPreview.conflicts.some(c => c.id === "study-settings")); backup.applyRestore(fullPreview.stageId, "backup"); const restored = store.readLearning();
  assert.equal(disciplineOf(restored).settings.dailyGoalMinutes, 30); assert.equal(studySummary(restored, NOW + 30 * M).todayDone, true);
});
