"use client";
import { useEffect, useState } from "react";
import { Check, Coffee, Loader2, Pause, Play, Timer } from "lucide-react";
import { api } from "@/lib/client";
import { assignmentPending, focusElapsed, type LearningState } from "@/lib/learning";
import { activeStudyCourses, disciplineOf, timerRemaining } from "@/lib/study-discipline";
import { Button } from "./ui/button";

export type StudyTools = { state: LearningState; refresh: () => Promise<void> };
export function useStudyMutation({ state, refresh }: StudyTools) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function mutate(input: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true); setError("");
    try { await api("/api/learning/discipline", { method: "POST", body: JSON.stringify({ ...input, revision: disciplineOf(state).revision }) }); await refresh(); return true; }
    catch (e) { setError((e as Error).message); await refresh().catch(() => {}); return false; }
    finally { setBusy(false); }
  }
  return { mutate, busy, error };
}
export function StudyTimer({ state, refresh, courseId }: StudyTools & { courseId?: string }) {
  const courses = activeStudyCourses(state), d = disciplineOf(state), active = state.records.focus.find(f => !f.endedAt && !f.archived);
  const [selectedCourse, setSelectedCourse] = useState(courseId || courses[0]?.id || ""), [title, setTitle] = useState("อ่านหนังสือ"), [minutes, setMinutes] = useState(d.settings.focusMinutes), [assignmentId, setAssignmentId] = useState(""), [note, setNote] = useState(""), [takeBreak, setTakeBreak] = useState(true), [now, setNow] = useState(Date.now());
  const { mutate, busy, error } = useStudyMutation({ state, refresh });
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); const wake = () => setNow(Date.now()); document.addEventListener("visibilitychange", wake); return () => { clearInterval(timer); document.removeEventListener("visibilitychange", wake); }; }, []);
  useEffect(() => { if (courseId && courses.some(c => c.id === courseId)) setSelectedCourse(courseId); else if (!courses.some(c => c.id === selectedCourse)) setSelectedCourse(courses[0]?.id || ""); }, [courseId, selectedCourse, courses.map(c => c.id).join(",")]);
  useEffect(() => { try { setNote(active ? localStorage.getItem(`axercise-focus-note-${active.id}`) ?? active.note : ""); } catch { setNote(active?.note || ""); } }, [active?.id]);
  useEffect(() => { if (!active) setMinutes(d.settings.focusMinutes); }, [d.settings.focusMinutes, active?.id]);
  const remaining = active ? timerRemaining(active, now) : minutes * 60, elapsed = active ? Math.min(active.duration, focusElapsed(active, now)) : 0;
  const breakLeft = d.breakUntil ? Math.max(0, Math.ceil((Date.parse(d.breakUntil) - now) / 1000)) : 0;
  const linkedWork = state.records.assignments.filter(a => a.courseId === selectedCourse && assignmentPending(a));
  async function finish() {
    if (!active) return;
    const id = active.id;
    if (await mutate({ action: "finish", sessionId: id, sessionRevision: active.revision, note, takeBreak })) { try { localStorage.removeItem(`axercise-focus-note-${id}`); } catch {} }
  }
  return <section className="learning-panel study-timer-panel" id="study-timer" aria-label="นาฬิกาจับเวลาเรียน">
    <div className="learning-section-heading"><div><p className="learning-eyebrow">FOCUS TIME</p><h3>{active ? active.title : "เริ่มเรียนทีละรอบ"}</h3></div><Timer size={24} /></div>
    {error && <p className="form-alert error" role="alert">{error}</p>}
    {d.breakUntil && !active && <div className="study-break"><Coffee size={20} /><span>{breakLeft ? `พักอีก ${Math.floor(breakLeft / 60)}:${String(breakLeft % 60).padStart(2, "0")}` : "ครบเวลาพักแล้ว พร้อมเริ่มรอบใหม่"}</span><Button variant="ghost" size="sm" disabled={busy} onClick={() => mutate({ action: "endBreak" })}>จบช่วงพัก</Button></div>}
    {!active && <div className="study-timer-form">
      <div className="form-grid"><label className="field"><span>วิชาที่จะเรียน</span><select value={selectedCourse} onChange={e => { setSelectedCourse(e.target.value); setAssignmentId(""); }}><option value="" disabled>เลือกรายวิชา</option>{courses.map(c => <option key={c.id} value={c.id}>{c.code ? `${c.code} · ` : ""}{c.title}</option>)}</select></label><label className="field"><span>เวลาเรียน (นาที)</span><input type="number" min={1} max={240} value={minutes} onChange={e => setMinutes(Number(e.target.value))} /></label></div>
      <label className="field"><span>วันนี้จะทำอะไร</span><input maxLength={300} value={title} onChange={e => setTitle(e.target.value)} placeholder="เช่น อ่านบทที่ 3 หรือทำโจทย์ 5 ข้อ" /></label>
      <label className="field"><span>ผูกกับงาน (ถ้ามี)</span><select value={assignmentId} onChange={e => { setAssignmentId(e.target.value); const a = linkedWork.find(a => a.id === e.target.value); if (a) setTitle(a.title); }}><option value="">เรียนตามแผนของฉัน</option>{linkedWork.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label>
    </div>}
    <div className={`study-clock ${active && !remaining ? "finished" : ""}`} role="timer" aria-label={`เหลือ ${Math.floor(remaining / 60)} นาที ${remaining % 60} วินาที`}><span>{Math.floor(remaining / 60).toString().padStart(2, "0")}</span><i>:</i><span>{String(remaining % 60).padStart(2, "0")}</span></div>
    <p className="study-timer-caption" role="status">{active ? `${state.records.courses.find(c => c.id === active.courseId)?.title || "การเรียน"} · ${active.pausedAt ? "หยุดพักอยู่" : remaining ? "กำลังเรียน · ปิดหน้าแล้วกลับมาต่อได้" : "ครบเวลาแล้ว บันทึกว่าเรียนถึงไหนเพื่อจบรอบ"}` : "เลือกเป้าหมายแล้วกดเริ่ม พร้อมเมื่อไหร่เริ่มได้เลย"}</p>
    {active && <><div className="progress-track" role="progressbar" aria-label="ความคืบหน้ารอบเรียน" aria-valuemin={0} aria-valuemax={active.duration} aria-valuenow={elapsed}><i style={{ width: `${elapsed / active.duration * 100}%` }} /></div><label className="field"><span>เรียนถึงไหน / ครั้งหน้าจะทำอะไรต่อ</span><textarea rows={3} maxLength={4000} value={note} onChange={e => { setNote(e.target.value); try { localStorage.setItem(`axercise-focus-note-${active.id}`, e.target.value); } catch {} }} placeholder="เช่น อ่านถึงหน้า 24 ครั้งหน้าต่อแบบฝึกหัดข้อ 3" /></label><label className="learning-check"><input type="checkbox" checked={takeBreak} onChange={e => setTakeBreak(e.target.checked)} />พัก {active.breakMinutes} นาทีหลังจบรอบ</label></>}
    <div className="learning-inline-actions study-timer-actions">{active ? <><Button variant="secondary" disabled={busy} onClick={() => mutate({ action: active.pausedAt ? "resume" : "pause", sessionId: active.id, sessionRevision: active.revision })}>{active.pausedAt ? <Play size={16} /> : <Pause size={16} />}{active.pausedAt ? "เรียนต่อ" : "หยุดพัก"}</Button><Button disabled={busy || !note.trim()} onClick={finish}>{busy ? <Loader2 className="spin" size={16} /> : <Check size={16} />}บันทึกและจบรอบ</Button></> : <Button disabled={busy || !selectedCourse || !title.trim() || !Number.isInteger(minutes) || minutes < 1 || minutes > 240} onClick={() => mutate({ action: "start", courseId: selectedCourse, title, minutes, ...(assignmentId ? { assignmentId } : {}) })}>{busy ? <Loader2 className="spin" size={16} /> : <Play size={16} />}เริ่มจับเวลา</Button>}</div>
    <p className="study-footnote">Study Streak นับเวลารอบที่บันทึกจบแล้ว เวลาพักและรอบที่ยังไม่เช็กอินไม่นับรวม</p>
  </section>;
}
