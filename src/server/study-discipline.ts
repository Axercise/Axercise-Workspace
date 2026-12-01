import { randomUUID } from "node:crypto";
import { z } from "zod";
import { learningSchemas, type LearningState, type FocusSession } from "../lib/learning";
import { activeStudyCourses, checkInSeconds, defaultDiscipline, studyDate, studyDaySchema, studyOccurrences, studyRoutineInput, studySettingsSchema, studyTime, shiftStudyDate, type StudyCheckIn } from "../lib/study-discipline";
import { changeLearning } from "./learning-store";
import { AppError } from "./http";

const revision = z.number().int().nonnegative();
const occurrenceId = z.string().min(1).max(100);
const reason = z.string().trim().min(1, "บันทึกเหตุผลสั้น ๆ ก่อนพักวันนี้").max(1000);
const session = { sessionId: z.uuid(), sessionRevision: z.number().int().positive() };
export const studyActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("settings"), revision, settings: studySettingsSchema.partial().strict() }).strict(),
  z.object({ action: z.literal("routine"), revision, id: z.uuid().optional(), routine: studyRoutineInput }).strict(),
  z.object({ action: z.literal("removeRoutine"), revision, id: z.uuid() }).strict(),
  z.object({ action: z.literal("plan"), revision, courseId: z.uuid(), title: z.string().trim().min(1).max(300), goal: z.string().trim().max(1000).default(""), date: z.iso.date(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), minutes: z.number().int().min(1).max(240), assignmentId: z.uuid().optional() }).strict(),
  z.object({ action: z.literal("cancelPlan"), revision, id: z.uuid() }).strict(),
  z.object({ action: z.literal("start"), revision, occurrenceId: occurrenceId.optional(), courseId: z.uuid().optional(), title: z.string().trim().min(1).max(300).optional(), minutes: z.number().int().min(1).max(240).optional(), assignmentId: z.uuid().optional() }).strict(),
  z.object({ action: z.literal("pause"), revision, ...session }).strict(),
  z.object({ action: z.literal("resume"), revision, ...session }).strict(),
  z.object({ action: z.literal("finish"), revision, ...session, note: z.string().trim().min(1, "บันทึกว่าเรียนถึงไหนก่อนจบรอบ").max(4000), takeBreak: z.boolean().default(true) }).strict(),
  z.object({ action: z.literal("snooze"), revision, occurrenceId, until: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ action: z.literal("skip"), revision, occurrenceId, reason }).strict(),
  z.object({ action: z.literal("closeDay"), revision, reflection: reason, tomorrow: z.string().trim().max(1000).default("") }).strict(),
  z.object({ action: z.literal("restDay"), revision, reason }).strict(),
  z.object({ action: z.literal("endBreak"), revision }).strict(),
]);
export type StudyAction = z.infer<typeof studyActionSchema>;

export function applyStudyAction(state: LearningState, input: StudyAction, now = Date.now()) {
  const d = state.discipline ??= defaultDiscipline(), date = studyDate(now), at = new Date(now).toISOString();
  if (input.revision !== d.revision) throw new AppError("ข้อมูลการเรียนเปลี่ยนไปแล้ว โหลดข้อมูลล่าสุดก่อนลองอีกครั้ง", 409);
  const active = () => state.records.focus.find(f => !f.archived && !f.endedAt);
  const course = (id?: string) => { const c = activeStudyCourses(state).find(c => c.id === id); if (!c) throw new AppError("เลือกรายวิชาที่ยังใช้งานอยู่"); return c; };
  const assignment = (id: string | undefined, courseId: string) => { if (!id) return null; const a = state.records.assignments.find(a => a.id === id && a.courseId === courseId && !a.archived); if (!a) throw new AppError("ไม่พบงานในรายวิชานี้"); return a; };
  const day = () => { let row = d.days.find(day => day.date === date); if (!row) { row = studyDaySchema.parse({ date, goalMinutes: d.settings.dailyGoalMinutes }); d.days.push(row); } return row; };
  const materialize = (id: string): StudyCheckIn => {
    const occurrence = studyOccurrences(state, date).find(o => o.id === id);
    if (!occurrence) throw new AppError("ไม่พบช่วงเรียนของวันนี้ โหลดตารางล่าสุดก่อน", 404);
    if (occurrence.checkInId) return d.checkIns.find(c => c.id === occurrence.checkInId)!;
    const { id: _id, checkInId: _checkInId, ...fields } = occurrence;
    const row: StudyCheckIn = { ...fields, id: randomUUID(), updatedAt: at }; d.checkIns.push(row); return row;
  };
  const editableSession = () => {
    if (!("sessionId" in input)) throw new AppError("ไม่ได้ระบุรอบเรียน");
    const f = active();
    if (!f || f.id !== input.sessionId) throw new AppError("รอบเรียนนี้จบแล้ว หรือมีรอบอื่นกำลังทำงาน", 409);
    if (f.revision !== input.sessionRevision) throw new AppError("รอบเรียนเปลี่ยนไปแล้ว โหลดข้อมูลล่าสุดก่อน", 409);
    return f;
  };
  const touch = (f: FocusSession) => { f.revision++; f.updatedAt = at; };
  const closeSegment = (f: FocusSession) => { const segment = f.segments.at(-1); if (segment && !segment.end) segment.end = at; };
  switch (input.action) {
    case "settings": d.settings = studySettingsSchema.parse({ ...d.settings, ...input.settings }); day().goalMinutes = d.settings.dailyGoalMinutes; break;
    case "routine": {
      course(input.routine.courseId);
      const old = d.routines.find(r => r.id === input.id);
      if (input.id && !old) throw new AppError("ไม่พบตารางเรียน", 404);
      if (old && old.courseId !== input.routine.courseId && d.checkIns.some(c => c.routineId === old.id)) throw new AppError("ตารางนี้มีประวัติแล้ว ให้เพิ่มตารางใหม่เมื่อต้องการเปลี่ยนวิชา");
      const row = { ...input.routine, id: old?.id || randomUUID(), startsOn: old?.startsOn || date, createdAt: old?.createdAt || at, updatedAt: at };
      if (old) Object.assign(old, row); else d.routines.push(row);
      break;
    }
    case "removeRoutine": { const r = d.routines.find(r => r.id === input.id); if (!r) throw new AppError("ไม่พบตารางเรียน", 404); r.enabled = false; r.updatedAt = at; break; }
    case "plan": {
      course(input.courseId); assignment(input.assignmentId, input.courseId);
      if (input.date < date || input.date > shiftStudyDate(date, 31) || studyTime(input.date, input.time) <= now) throw new AppError("เลือกเวลาในอนาคต ภายใน 31 วัน");
      d.checkIns.push({ id: randomUUID(), routineId: null, date: input.date, courseId: input.courseId, assignmentId: input.assignmentId || null, title: input.title, goal: input.goal, targetMinutes: input.minutes, plannedAt: new Date(studyTime(input.date, input.time)).toISOString(), snoozedUntil: null, status: "planned", reason: "", note: "", updatedAt: at });
      break;
    }
    case "cancelPlan": { const c = d.checkIns.find(c => c.id === input.id && !c.routineId && c.date > date && c.status === "planned"); if (!c) throw new AppError("ไม่พบช่วงเรียนล่วงหน้าที่ยังยกเลิกได้", 404); c.status = "skipped"; c.reason = "ยกเลิกช่วงเรียนล่วงหน้า"; c.updatedAt = at; break; }
    case "start": {
      if (active()) throw new AppError("มีรอบเรียนที่ยังไม่จบอยู่ กลับไปเรียนต่อหรือจบรอบเดิมก่อน", 409);
      let c: StudyCheckIn;
      if (input.occurrenceId) {
        c = materialize(input.occurrenceId);
        if (["completed", "skipped"].includes(c.status)) throw new AppError("ช่วงเรียนนี้ปิดแล้ว เริ่มรอบอิสระเพิ่มได้", 409);
      } else {
        const selected = course(input.courseId); assignment(input.assignmentId, selected.id);
        c = { id: randomUUID(), routineId: null, date, courseId: selected.id, assignmentId: input.assignmentId || null, title: input.title || "อ่านหนังสือ", goal: "", targetMinutes: input.minutes ?? d.settings.focusMinutes, plannedAt: at, snoozedUntil: null, status: "planned", reason: "", note: "", updatedAt: at }; d.checkIns.push(c);
      }
      course(c.courseId);
      const minutes = input.minutes ?? Math.max(1, Math.ceil(c.targetMinutes - checkInSeconds(state, c.id) / 60));
      const f = learningSchemas.focus.parse({ id: randomUUID(), title: c.title, createdAt: at, updatedAt: at, revision: 1, courseId: c.courseId, assignmentId: c.assignmentId, checkInId: c.id, duration: minutes * 60, breakMinutes: d.settings.breakMinutes, startedAt: at, segments: [{ start: at, end: null }] });
      state.records.focus.push(f); c.status = "started"; c.snoozedUntil = null; c.updatedAt = at; d.breakUntil = null; day().restReason = ""; day().closedAt = null;
      const a = c.assignmentId ? assignment(c.assignmentId, c.courseId) : null;
      if (a?.status === "Todo") { a.status = "Doing"; a.updatedAt = at; a.revision++; a.history.push({ at, status: "Doing", note: "เริ่มจับเวลาเรียน" }); if (a.taskId || a.taskRequested) a.taskSync = "pending"; }
      break;
    }
    case "pause": { const f = editableSession(); if (f.pausedAt) throw new AppError("รอบนี้หยุดพักอยู่แล้ว", 409); closeSegment(f); f.pausedAt = at; touch(f); break; }
    case "resume": {
      const f = editableSession(); if (!f.pausedAt) throw new AppError("รอบนี้กำลังจับเวลาอยู่แล้ว", 409);
      // Preserve time accrued by older timers before they adopt interval tracking.
      if (!f.segments.length) f.segments.push({ start: f.startedAt, end: new Date(Math.max(Date.parse(f.startedAt), Date.parse(f.pausedAt) - f.pausedMs)).toISOString() });
      f.pausedMs += Math.max(0, now - Date.parse(f.pausedAt)); f.pausedAt = null; f.segments.push({ start: at, end: null }); touch(f); break;
    }
    case "finish": {
      const f = editableSession(); closeSegment(f);
      if (f.pausedAt) f.pausedMs += Math.max(0, now - Date.parse(f.pausedAt));
      f.pausedAt = null; f.endedAt = at; f.confirmedAt = at; f.note = input.note; touch(f);
      const c = d.checkIns.find(c => c.id === f.checkInId);
      if (c) { c.status = checkInSeconds(state, c.id) >= c.targetMinutes * 60 ? "completed" : "partial"; c.note = input.note; c.updatedAt = at; c.snoozedUntil = null; }
      if (input.takeBreak && f.breakMinutes) d.breakUntil = new Date(now + f.breakMinutes * 60000).toISOString(); else d.breakUntil = null;
      day(); break;
    }
    case "snooze": {
      const c = materialize(input.occurrenceId), until = Date.parse(input.until);
      if (active()?.checkInId === c.id || ["completed", "skipped"].includes(c.status)) throw new AppError("เลื่อนช่วงเรียนที่กำลังทำหรือปิดแล้วไม่ได้", 409);
      if (until <= now || until >= studyTime(shiftStudyDate(date, 1), "00:00")) throw new AppError("เลือกเวลาใหม่ที่ยังเหลืออยู่ในวันนี้");
      c.snoozedUntil = new Date(until).toISOString(); c.updatedAt = at; break;
    }
    case "skip": { const c = materialize(input.occurrenceId); if (active()?.checkInId === c.id || c.status === "completed") throw new AppError("จบรอบที่กำลังทำก่อน หรือช่วงนี้เรียนครบแล้ว", 409); c.status = "skipped"; c.reason = input.reason; c.updatedAt = at; break; }
    case "closeDay": if (active()) throw new AppError("จบรอบที่กำลังเรียนก่อนเช็กอินปิดวัน", 409); Object.assign(day(), { closedAt: at, reflection: input.reflection, tomorrow: input.tomorrow }); break;
    case "restDay": {
      if (active()) throw new AppError("จบรอบที่กำลังเรียนก่อนพักวันนี้", 409);
      Object.assign(day(), { restReason: input.reason, closedAt: at }); d.breakUntil = null;
      for (const o of studyOccurrences(state, date)) if (!["completed", "skipped"].includes(o.status)) { const c = materialize(o.id); c.status = "skipped"; c.reason = input.reason; c.updatedAt = at; }
      break;
    }
    case "endBreak": d.breakUntil = null; break;
  }
  d.revision++;
  return d;
}
export function changeStudy(input: unknown, now = Date.now()) { const action = studyActionSchema.parse(input); return changeLearning(state => applyStudyAction(state, action, now)); }
