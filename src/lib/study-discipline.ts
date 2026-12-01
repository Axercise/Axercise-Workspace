import { z } from "zod";
import { focusElapsed, assignmentPending, type FocusSession, type LearningState } from "./learning";
import type { ReminderCandidate } from "./reminders";

export const STUDY_TIMEZONE = "Asia/Bangkok";
export const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "เวลาไม่ถูกต้อง");
const shortText = z.string().trim().max(1000);
export const studySettingsSchema = z.object({
  dailyGoalMinutes: z.number().int().min(5).max(480).default(30),
  focusMinutes: z.number().int().min(1).max(240).default(25),
  breakMinutes: z.number().int().min(0).max(120).default(5),
  remindersEnabled: z.boolean().default(true),
  remindBeforeMinutes: z.number().int().min(0).max(60).default(10),
  repeatMinutes: z.number().int().min(5).max(120).default(10),
  checkOutTime: clock.default("21:30"),
});
export const studyRoutineInput = z.object({
  title: z.string().trim().min(1, "ใส่ชื่อสิ่งที่จะเรียน").max(300),
  courseId: z.uuid(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length, "วันเรียนซ้ำกัน"),
  time: clock,
  targetMinutes: z.number().int().min(1).max(240),
  goal: shortText.default(""),
  enabled: z.boolean().default(true),
}).strict();
export const studyRoutineSchema = studyRoutineInput.extend({ id: z.uuid(), startsOn: z.iso.date(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() });
export const studyCheckInSchema = z.object({
  id: z.uuid(), routineId: z.uuid().nullable(), date: z.iso.date(), courseId: z.uuid(), assignmentId: z.uuid().nullable().default(null),
  title: z.string().trim().min(1).max(300), goal: shortText.default(""), targetMinutes: z.number().int().min(1).max(240),
  plannedAt: z.iso.datetime(), snoozedUntil: z.iso.datetime().nullable().default(null),
  status: z.enum(["planned", "started", "partial", "completed", "skipped"]).default("planned"),
  reason: shortText.default(""), note: z.string().trim().max(4000).default(""), updatedAt: z.iso.datetime(),
});
export const studyDaySchema = z.object({
  date: z.iso.date(), goalMinutes: z.number().int().min(5).max(480),
  closedAt: z.iso.datetime().nullable().default(null), reflection: shortText.default(""), tomorrow: shortText.default(""), restReason: shortText.default(""),
});
export const studyDisciplineSchema = z.object({
  version: z.literal(1).default(1), revision: z.number().int().nonnegative().default(0),
  settings: studySettingsSchema.default(() => studySettingsSchema.parse({})),
  routines: z.array(studyRoutineSchema).max(200).default([]),
  checkIns: z.array(studyCheckInSchema).max(20000).default([]),
  days: z.array(studyDaySchema).max(10000).default([]),
  breakUntil: z.iso.datetime().nullable().default(null),
});
export type StudyDiscipline = z.infer<typeof studyDisciplineSchema>;
export type StudyRoutine = z.infer<typeof studyRoutineSchema>;
export type StudyCheckIn = z.infer<typeof studyCheckInSchema>;
export type StudySettings = z.infer<typeof studySettingsSchema>;
export type StudyOccurrence = Omit<StudyCheckIn, "id" | "updatedAt"> & { id: string; checkInId: string | null };
export const defaultDiscipline = () => studyDisciplineSchema.parse({});
export const disciplineOf = (state: LearningState) => state.discipline ?? defaultDiscipline();
export const studyDate = (now: number = Date.now()) => new Date(now + 7 * 3600000).toISOString().slice(0, 10);
export const studyTime = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
export const shiftStudyDate = (date: string, days: number) => studyDate(studyTime(date, "12:00") + days * 86400000);
export const activeStudyCourses = (state: LearningState) => state.records.courses.filter(c => !c.archived && state.records.terms.some(t => t.id === c.termId && !t.archived));

export function studyOccurrences(state: LearningState, date = studyDate()): StudyOccurrence[] {
  const d = disciplineOf(state), courses = new Set(activeStudyCourses(state).map(c => c.id));
  const rows: StudyOccurrence[] = d.checkIns.filter(c => c.date === date && courses.has(c.courseId)).map(c => ({ ...c, id: c.routineId ? `${c.routineId}:${date}` : c.id, checkInId: c.id }));
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  for (const routine of d.routines) {
    if (!routine.enabled || routine.startsOn > date || !routine.weekdays.includes(weekday) || !courses.has(routine.courseId) || rows.some(c => c.routineId === routine.id)) continue;
    rows.push({ id: `${routine.id}:${date}`, checkInId: null, routineId: routine.id, date, courseId: routine.courseId, assignmentId: null, title: routine.title, goal: routine.goal, targetMinutes: routine.targetMinutes, plannedAt: new Date(studyTime(date, routine.time)).toISOString(), snoozedUntil: null, status: "planned", reason: "", note: "" });
  }
  return rows.sort((a, b) => Date.parse(a.snoozedUntil || a.plannedAt) - Date.parse(b.snoozedUntil || b.plannedAt));
}

/** Only finished, checked-in sessions earn credit. Running time never earns a streak. */
export function studySecondsByDay(state: LearningState, now = Date.now()) {
  const totals: Record<string, number> = {};
  for (const f of state.records.focus) {
    if (f.archived || !f.endedAt || (f.checkInId && !f.confirmedAt)) continue;
    let budget = Math.min(f.duration, focusElapsed(f, now));
    const intervals = f.segments.length ? f.segments.filter(s => s.end).map(s => [Date.parse(s.start), Date.parse(s.end!)] as const) : [[Date.parse(f.startedAt), Date.parse(f.endedAt) - f.pausedMs] as const];
    for (const interval of intervals) {
      let start = interval[0];
      const end = Math.min(interval[1], Date.parse(f.endedAt), now);
      while (start < end && budget > 0) {
        const date = studyDate(start), boundary = studyTime(shiftStudyDate(date, 1), "00:00");
        const seconds = Math.max(0, Math.min((Math.min(end, boundary) - start) / 1000, budget));
        totals[date] = (totals[date] || 0) + seconds;
        budget -= seconds; start = boundary;
      }
    }
  }
  return totals;
}
export function checkInSeconds(state: LearningState, id: string) {
  return state.records.focus.filter(f => f.checkInId === id && !f.archived && f.endedAt && f.confirmedAt).reduce((n, f) => n + Math.min(f.duration, focusElapsed(f)), 0);
}
export function studySummary(state: LearningState, now = Date.now()) {
  const d = disciplineOf(state), today = studyDate(now), seconds = studySecondsByDay(state, now);
  const goalFor = (date: string) => d.days.find(day => day.date === date)?.goalMinutes ?? (date === today ? d.settings.dailyGoalMinutes : 30);
  const successful = Object.keys(seconds).filter(date => seconds[date] >= goalFor(date) * 60 && date <= today).sort();
  const done = new Set(successful), todayDone = done.has(today);
  let current = 0, cursor = todayDone ? today : shiftStudyDate(today, -1);
  while (done.has(cursor)) { current++; cursor = shiftStudyDate(cursor, -1); }
  let best = 0, chain = 0, last = "";
  for (const date of successful) { chain = last && shiftStudyDate(last, 1) === date ? chain + 1 : 1; best = Math.max(best, chain); last = date; }
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = shiftStudyDate(today, i - 6), day = d.days.find(day => day.date === date);
    return { date, seconds: seconds[date] || 0, goalMinutes: goalFor(date), done: done.has(date), rest: !!day?.restReason, closed: !!day?.closedAt };
  });
  return { today, seconds: seconds[today] || 0, goalMinutes: goalFor(today), todayDone, current, best, successfulDays: successful.length, week, weekMinutes: Math.floor(week.reduce((n, day) => n + day.seconds, 0) / 60), daysThisWeek: week.filter(day => day.done).length };
}

export function studyReminderCandidates(state: LearningState, now: number): ReminderCandidate[] {
  const d = disciplineOf(state), { settings } = d;
  if (!settings.remindersEnabled) return [];
  const today = studyDate(now), end = studyTime(shiftStudyDate(today, 1), "00:00"), day = d.days.find(day => day.date === today);
  const active = state.records.focus.find(f => !f.archived && !f.endedAt);
  const candidates: ReminderCandidate[] = [];
  for (const date of [today, shiftStudyDate(today, 1)]) {
    if (d.days.find(day => day.date === date)?.restReason || d.days.find(day => day.date === date)?.closedAt) continue;
    for (const o of studyOccurrences(state, date)) {
      if (o.routineId && !d.routines.some(r => r.id === o.routineId && r.enabled)) continue;
      if (["completed", "skipped"].includes(o.status) || (active?.checkInId && active.checkInId === o.checkInId)) continue;
      const dueAt = Date.parse(o.snoozedUntil || o.plannedAt);
      if (dueAt - settings.remindBeforeMinutes * 60000 > now) continue;
      candidates.push({ aliases: [`study:${o.id}`], groups: ["learning"], kind: "study-routine", title: `${o.status === "partial" ? "กลับมาเรียนต่อ" : "ถึงเวลาเรียน"} · ${o.title}`, detail: `${state.records.courses.find(c => c.id === o.courseId)?.title || "การเรียน"} · เป้าหมาย ${o.targetMinutes} นาที${o.goal ? ` · ${o.goal}` : ""}\nเปิดการเรียน → วันนี้ เพื่อเริ่ม เลื่อนเวลา หรือบันทึกเหตุผลที่พัก`, dueAt, expiresAt: studyTime(shiftStudyDate(date, 1), "00:00"), href: "/learning?view=today", priority: 35, beforeMinutes: settings.remindBeforeMinutes, repeatMinutes: settings.repeatMinutes });
    }
  }
  const hasStudy = d.routines.some(r => r.enabled && activeStudyCourses(state).some(c => c.id === r.courseId)) || d.checkIns.some(c => c.date === today) || state.records.focus.some(f => !f.archived && studyDate(Date.parse(f.startedAt)) === today);
  if (hasStudy && !day?.closedAt && !day?.restReason && now >= studyTime(today, settings.checkOutTime)) {
    const summary = studySummary(state, now), pending = state.records.assignments.filter(a => assignmentPending(a) && activeStudyCourses(state).some(c => c.id === a.courseId));
    candidates.push({ aliases: [`study-checkout:${today}`], groups: ["learning"], kind: "study-checkout", title: "เช็กอินปิดวัน · วันนี้เรียนถึงไหนแล้ว", detail: `เรียนแล้ว ${Math.floor(summary.seconds / 60)} / ${summary.goalMinutes} นาที · งานยังรอส่ง ${pending.length} งาน\nบันทึกสิ่งที่ทำและสิ่งที่จะทำต่อพรุ่งนี้`, dueAt: studyTime(today, settings.checkOutTime), expiresAt: end, href: "/learning?view=today", priority: 35, beforeMinutes: 0, repeatMinutes: settings.repeatMinutes });
  }
  if (d.breakUntil && Date.parse(d.breakUntil) <= now && Date.parse(d.breakUntil) > now - 2 * 3600000 && !active && !day?.restReason && !day?.closedAt) candidates.push({ aliases: [`study-break:${d.breakUntil}`], groups: ["learning"], kind: "study-break", title: "ครบเวลาพักแล้ว", detail: "พร้อมกลับมาเรียนต่อ เปิดการเรียนเพื่อเริ่มรอบใหม่", dueAt: Date.parse(d.breakUntil), expiresAt: Math.min(end, Date.parse(d.breakUntil) + 2 * 3600000), href: "/learning?view=today", priority: 35, beforeMinutes: 0, repeatMinutes: settings.repeatMinutes });
  if (active?.pausedAt && active.checkInId && activeStudyCourses(state).some(c => c.id === active.courseId) && !day?.closedAt) candidates.push({ aliases: [`study-pause:${active.id}:${active.pausedAt}`], groups: ["learning"], kind: "study-pause", title: `พักอยู่ · กลับมาเรียนต่อ ${active.title}`, detail: "เปิดการเรียนเพื่อจับเวลาต่อ หรือบันทึกจบรอบ", dueAt: Date.parse(active.pausedAt) + settings.repeatMinutes * 60000, expiresAt: end, href: "/learning?view=today", priority: 35, beforeMinutes: 0, repeatMinutes: settings.repeatMinutes });
  return candidates;
}

export function timerRemaining(session: FocusSession, now = Date.now()) { return Math.max(0, session.duration - focusElapsed(session, now)); }
