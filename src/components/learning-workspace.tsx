"use client";
import Link from "next/link";
import { AppMenu, WorkspaceBack } from "./app-menu";
import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ArrowLeft, ArrowUpRight, BookOpen, CalendarDays, Check, Download, Edit3, FileText, FolderOpen, GraduationCap, HardDrive, ListTodo, Loader2, Mail, Plus, RefreshCw, RotateCcw, Save, Search, Sparkles, StickyNote, Target, Timer, Upload, X } from "lucide-react";
import { api } from "@/lib/client";
import { assignmentLabels, assignmentStatuses, assignmentPending, assignmentStatusLabel, focusElapsed, gradeSummary, kinds, type LearningState, type LearningRecord, type LearningKind, type Course } from "@/lib/learning";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { LearningEditor, type EditorSelection } from "./learning-editor";
import { DocumentsPane, DocumentCards, DocumentViewer, AssignmentPanel, DocumentDeleteButton } from "./learning-documents";
import { StudyPane } from "./learning-study";
import { StudyDiscipline } from "./learning-discipline";
import { dateLabel, fileSize, type LearningActions, type UploadSelection } from "./learning-context";

type Snapshot = LearningState & { status: { pending: number; conflicts: number; notionConfigured: boolean } };
type Restore = { stageId: string; createdAt: string; files: number; counts: Record<string, number>; conflicts: { id: string; kind: string; title: string }[]; repairs: { id: string; name: string; reason: "missing" | "corrupt" }[] };
const tabs = [{ id: "overview", title: "ภาพรวมวิชา", icon: BookOpen }, { id: "documents", title: "เอกสารเรียน", icon: FolderOpen }, { id: "assignments", title: "การบ้าน", icon: ListTodo }, { id: "grades", title: "คะแนนและข้อเสนอแนะ", icon: Target }];
export function LearningWorkspace() {
  const [state, setState] = useState<Snapshot | null>(null), [error, setError] = useState(""), [courseId, setCourseId] = useState(""), [termId, setTermId] = useState(""), [search, setSearch] = useState(""), [archived, setArchived] = useState(false), [tab, setTab] = useState("overview"), [assignmentId, setAssignmentId] = useState(""), [assignmentFilter, setAssignmentFilter] = useState(""), [editor, setEditor] = useState<EditorSelection | null>(null), [viewer, setViewer] = useState<{ id: string; versionId?: string; page?: number } | null>(null), [busy, setBusy] = useState(""), [message, setMessage] = useState(""), [uploadProgress, setUploadProgress] = useState(""), [restore, setRestore] = useState<Restore | null>(null), [restoreStrategy, setRestoreStrategy] = useState<"keep" | "backup">("keep"), [conflictsOpen, setConflictsOpen] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null), restoreInput = useRef<HTMLInputElement>(null), uploadSelection = useRef<UploadSelection | null>(null), initialized = useRef(false);
  const refresh = useCallback(async () => { const s = await api<Snapshot>("/api/learning"); setState(s); setError(""); }, []);
  useEffect(() => {
    void refresh().catch(e => setError(e.message));
    const timer = setInterval(() => void refresh().catch(() => {}), 15000);
    const onFocus = () => { if (document.visibilityState === "visible") void refresh().catch(() => {}); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => { clearInterval(timer); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [refresh]);
  useEffect(() => { if (!state || initialized.current) return; initialized.current = true; const q = new URLSearchParams(window.location.search), id = q.get("course"); if (id && state.records.courses.some(c => c.id === id)) { setCourseId(id); const requestedTab = q.get("tab"); if (requestedTab && ["overview", "documents", "assignments", "grades", "study"].includes(requestedTab)) setTab(requestedTab); const assignment = state.records.assignments.find(a => a.id === q.get("assignment") && a.courseId === id && !a.archived); if (assignment) { setTab("assignments"); setAssignmentId(assignment.id); } const doc = state.records.documents.find(d => d.id === q.get("document") && d.courseId === id); if (doc) { setTab("documents"); setViewer({ id: doc.id, versionId: q.get("version") || undefined, page: Number(q.get("page")) || 1 }); } } }, [state]);
  useEffect(() => { if (!message) return; const timeout = setTimeout(() => setMessage(""), 9000); return () => clearTimeout(timeout); }, [message]);
  const course = state?.records.courses.find(c => c.id === courseId);
  function selectCourse(id: string) { setCourseId(id); setTab("overview"); setAssignmentId(""); setViewer(null); history.replaceState({}, "", id ? `/learning?course=${id}` : "/learning"); }
  async function run(name: string, fn: () => Promise<unknown>) { if (busy) return; setBusy(name); try { await fn(); await refresh(); } catch (e) { setMessage((e as Error).message); } finally { setBusy(""); } }
  async function save(kind: LearningKind, data: Record<string, unknown>, previous?: LearningRecord) { const result = await api<LearningRecord>("/api/learning", { method: "POST", body: JSON.stringify({ kind, ...(previous ? { id: previous.id, revision: previous.revision } : {}), data }) }); await refresh(); return result; }
  async function integrate(input: Record<string, unknown>) { const result = await api<{ message?: string }>("/api/learning/integrations", { method: "POST", body: JSON.stringify(input) }); await refresh(); setMessage(result.message || "บันทึกการเชื่อมโยงแล้ว"); }
  const edit: LearningActions["edit"] = (kind, data, fresh = false) => setEditor({ kind, data, fresh });
  const upload = (selection: UploadSelection) => { uploadSelection.current = selection; uploadInput.current?.click(); };
  const actions: LearningActions | null = state && course ? { state, course, edit, save, refresh, notify: setMessage, integrate, openAssignment: id => { setAssignmentId(id); setTab("assignments"); }, openDocument: (id, versionId, page) => state.records.documents.some(d => d.id === id) ? setViewer({ id, versionId, page }) : setMessage("เอกสารต้นทางถูกลบแล้ว"), upload } : null;
  async function sendForm(url: string, form: FormData, progress: (percent: number) => void) {
    return new Promise<unknown>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open("POST", url); xhr.setRequestHeader("X-Axercise-Client", "workspace");
      xhr.upload.onprogress = e => { if (e.lengthComputable) progress(Math.round(e.loaded / e.total * 100)); };
      xhr.onerror = () => reject(new Error("ส่งไฟล์ไม่สำเร็จ ตรวจว่า Axercise ยังทำงานอยู่"));
      xhr.onload = () => { try { const result = JSON.parse(xhr.responseText); xhr.status >= 200 && xhr.status < 300 ? resolve(result) : reject(new Error(result.error || "ส่งไฟล์ไม่สำเร็จ")); } catch { reject(new Error("อ่านผลอัปโหลดไม่สำเร็จ")); } };
      xhr.send(form);
    });
  }
  async function uploadFiles(files: FileList) {
    const selection = uploadSelection.current; if (!selection) return;
    await run("upload", async () => { let count = 0; for (const file of [...files]) { if (file.size > 50 * 1024 * 1024) throw new Error(`${file.name} ใหญ่เกิน 50 MB`); const form = new FormData(); form.set("file", file); for (const [k, v] of Object.entries(selection)) if (v) form.set(k, v); setUploadProgress(`${file.name} · กำลังเตรียมไฟล์`); await sendForm("/api/learning/files", form, n => setUploadProgress(`${file.name} · ${n}%`)); count++; } setMessage(`เก็บไฟล์ต้นฉบับแล้ว ${count} ไฟล์ กำลังเตรียมข้อความสำหรับค้นหา`); }); setUploadProgress("");
  }
  async function downloadBackup(selectedCourse?: string) {
    await run("backup", async () => { const r = await fetch(`/api/learning/backup${selectedCourse ? `?course=${selectedCourse}` : ""}`); if (!r.ok) throw new Error((await r.json()).error || "สำรองไม่สำเร็จ"); const url = URL.createObjectURL(await r.blob()), link = document.createElement("a"); link.href = url; link.download = `axercise-learning-${new Date().toISOString().slice(0, 10)}.zip`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); setMessage("สร้าง ZIP และส่งให้เบราว์เซอร์ดาวน์โหลดแล้ว"); });
  }
  const terms = state?.records.terms || [], courses = (state?.records.courses || []).filter(c => (archived || (!c.archived && !terms.find(t => t.id === c.termId)?.archived)) && (!termId || c.termId === termId) && `${c.code} ${c.title} ${c.teacher} ${c.extraDetails || ""}`.toLowerCase().includes(search.toLowerCase()));
  const pending = (state?.records.assignments || []).filter(a => assignmentPending(a) && courses.some(c => c.id === a.courseId));
  const upcoming = (state?.records.assessments || []).filter(a => !a.archived && !!a.date && Date.parse(a.date) >= Date.now() && courses.some(c => c.id === a.courseId)).sort((a, b) => a.date.localeCompare(b.date));
  const activeAssignments = state?.records.assignments.filter(a => a.courseId === courseId && !a.archived) || [], selectedAssignment = activeAssignments.find(a => a.id === assignmentId);
  const activeStudyFocus = state?.records.focus.find(f => !f.endedAt && !f.archived);
  const weekFocus = (state?.records.focus || []).filter(f => f.endedAt && Date.parse(f.startedAt) >= Date.now() - 7 * 86400000), weekMinutes = Math.round(weekFocus.reduce((n, f) => n + Math.min(f.duration, focusElapsed(f)), 0) / 60);
  function newCourse() { const term = termId || terms.find(t => !t.archived)?.id; if (!term) { edit("terms", {}, true); setMessage("สร้างเทอมก่อน แล้วเพิ่มรายวิชาได้เลย"); } else edit("courses", { termId: term }, true); }
  return <div className="learning-shell"><a className="skip-link" href="#main-content">ข้ามไปยังเนื้อหาหลัก</a><aside className="learning-sidebar"><Link href="/" className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span><span>axercise<span className="brand-period">.</span></span></Link><p className="workspace-caption">YOUR PERSONAL WORKSPACE</p><button aria-current={!course ? "page" : undefined} className={`learning-nav-link ${!course ? "active" : ""}`} onClick={() => selectCourse("")}><GraduationCap size={19} aria-hidden="true" />การเรียนของฉัน</button><div className="learning-sidebar-heading"><span>ปีการศึกษา / เทอม</span><button className="icon-button" aria-label="เพิ่มเทอม" onClick={() => edit("terms", {}, true)}><Plus size={17} aria-hidden="true" /></button></div><button aria-pressed={!termId && !course} className={`learning-term ${!termId ? "selected" : ""}`} onClick={() => { setTermId(""); selectCourse(""); }}>ทุกเทอม</button>{terms.filter(t => archived || !t.archived).map(term => <div className="learning-term-row" key={term.id}><button aria-pressed={termId === term.id} className={`learning-term ${termId === term.id ? "selected" : ""}`} onClick={() => { setTermId(term.id); selectCourse(""); }}><span>{term.year}</span>{term.title}{term.archived && <Archive size={13} aria-hidden="true" />}</button><button className="icon-button" aria-label={`แก้ไข ${term.title}`} onClick={() => edit("terms", { ...term })}><Edit3 size={14} aria-hidden="true" /></button></div>)}
    <label className="learning-check learning-archive-toggle"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />แสดงรายการเก็บย้อนหลัง</label>
    {termId && terms.find(t => t.id === termId) && <button className="learning-nav-link" onClick={() => { const t = terms.find(t => t.id === termId)!; void run("archive", () => save("terms", { ...t, archived: !t.archived }, t)); }}><Archive size={16} aria-hidden="true" />{terms.find(t => t.id === termId)?.archived ? "คืนเทอมนี้" : "เก็บเทอมนี้ย้อนหลัง"}</button>}
    <div className="learning-sidebar-bottom"><div><HardDrive size={16} aria-hidden="true" /><span>ไฟล์อยู่บนเครื่องนี้</span></div><small>{state?.sync.lastAt ? `ซิงก์ล่าสุด ${dateLabel(state.sync.lastAt)}` : "ยังไม่ซิงก์รายละเอียดเข้า Notion"}</small><button className="learning-nav-link" disabled={!!busy} onClick={() => downloadBackup()}><Download size={16} aria-hidden="true" />สำรองข้อมูลทั้งหมด</button><button className="learning-nav-link" disabled={!!busy} onClick={() => restoreInput.current?.click()}><Upload size={16} aria-hidden="true" />นำกลับจาก ZIP</button><AppMenu current="learning" disabled={!!busy} /></div>
  </aside><main id="main-content" tabIndex={-1} className="learning-main"><header className="learning-header"><div className="learning-header-main"><WorkspaceBack disabled={!!busy} /><div className="learning-header-copy"><h1>{course?.title || "การเรียนของฉัน"}</h1><p>{course ? `${course.code || "รายวิชา"} · ${terms.find(t => t.id === course.termId)?.year || ""} ${terms.find(t => t.id === course.termId)?.title || ""}` : "เก็บบทเรียน งาน และสิ่งที่อยากเข้าใจไว้ในที่เดียว"}</p></div></div><div className="learning-header-actions"><div className="module-menu-mobile"><AppMenu current="learning" disabled={!!busy} compact /></div><span className="learning-local-pill"><span className="status-dot online" aria-hidden="true" />บนเครื่องนี้</span><Button size="sm" variant="secondary" disabled={!!busy || !state} onClick={() => run("sync", async () => { const r = await api<{ conflicts: number }>("/api/learning/sync", { method: "POST", body: "{}" }); setMessage(r.conflicts ? `ซิงก์แล้ว มี ${r.conflicts} รายการให้เลือกข้อมูล` : "ซิงก์รายละเอียดกับ Notion แล้ว"); })}>{busy === "sync" ? <Loader2 className="spin" size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}ซิงก์ Notion{state?.status.pending ? <span className="count-badge">{state.status.pending}</span> : null}</Button></div></header>
    <div className="learning-content"><div className="learning-mobile-controls"><select aria-label="เลือกเทอม" value={termId} onChange={e => { setTermId(e.target.value); selectCourse(""); }}><option value="">ทุกเทอม</option>{terms.map(t => <option key={t.id} value={t.id}>{t.year} · {t.title}</option>)}</select><Button size="sm" variant="secondary" onClick={() => edit("terms", {}, true)}><Plus size={14} aria-hidden="true" />เทอม</Button><Button size="sm" variant="ghost" onClick={() => downloadBackup()}><Download size={14} aria-hidden="true" />สำรอง</Button><Button size="sm" variant="ghost" onClick={() => restoreInput.current?.click()}><Upload size={14} aria-hidden="true" />นำกลับ</Button><label className="learning-check"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />เก็บย้อนหลัง</label></div>{error && <div className="form-alert error" role="alert">{error}<Button variant="ghost" size="sm" onClick={() => refresh().catch(e => setError(e.message))}>ลองใหม่</Button></div>}{state?.sync.error && <div className="form-alert error" role="alert">{state.sync.error}</div>}{!!state?.status.conflicts && <button className="learning-conflict-banner" onClick={() => setConflictsOpen(true)}>มีข้อมูลบนเครื่องกับ Notion ต่างกัน {state.status.conflicts} รายการ · เลือกข้อมูลที่จะใช้<ArrowUpRight size={16} aria-hidden="true" /></button>}{["upload", "restorePreview"].includes(busy) && <div className="learning-upload-progress" role="status"><Loader2 className="spin" size={17} aria-hidden="true" />{uploadProgress}</div>}
    {course && activeStudyFocus && <button className="study-active-banner" onClick={() => selectCourse("")}><Timer size={18} /><span>มีรอบเรียนที่ยังไม่จบ · {activeStudyFocus.title} · เปิดตัวจับเวลาและเช็กอิน</span><ArrowUpRight size={17} /></button>}
    {!state ? <div className="learning-empty"><Loader2 className="spin" size={30} /><p>กำลังเปิดพื้นที่การเรียน…</p></div> : !course ? <>
      <StudyDiscipline state={state} refresh={refresh} openCourse={selectCourse} openAssignment={(selectedCourseId, id) => { setCourseId(selectedCourseId); setTab("assignments"); setAssignmentId(id); history.replaceState({}, "", `/learning?course=${selectedCourseId}&assignment=${id}`); }} />
      <div className="learning-section-heading"><div><h2>รายวิชาของฉัน</h2><p>{termId ? `${terms.find(t => t.id === termId)?.year} · ${terms.find(t => t.id === termId)?.title}` : "เลือกวิชาเพื่อเปิดเอกสารและกลับมาเรียนต่อ"}</p></div><Button onClick={newCourse}><Plus size={16} />เพิ่มรายวิชา</Button></div>
      <label className="learning-search learning-course-search"><Search size={18} /><input aria-label="ค้นหารายวิชา" value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาชื่อวิชา รหัส หรืออาจารย์…" /></label>
      {courses.length ? <div className="learning-course-grid">{courses.map(c => { const work = pending.filter(a => a.courseId === c.id), docs = state.records.documents.filter(d => d.courseId === c.id && !d.archived), next = upcoming.find(a => a.courseId === c.id); return <button className="learning-course-card" key={c.id} onClick={() => selectCourse(c.id)}><span className="learning-course-symbol"><BookOpen size={20} /></span><span className="learning-course-code">{c.code || "COURSE"}{c.archived && " · เก็บย้อนหลัง"}</span><h3>{c.title}</h3><p>{c.teacher || "ยังไม่เพิ่มข้อมูลผู้สอน"}</p><div className="learning-course-counts"><span><FileText size={13} />{docs.length} เอกสาร</span><span><ListTodo size={13} />{work.length} งานรอส่ง</span></div><div className="learning-course-next">{next ? `ใกล้ถึง: ${next.title} · ${dateLabel(next.date)}` : "เปิดเอกสารและเรียนต่อ"}<ArrowUpRight size={15} /></div></button>; })}</div> : <div className="learning-empty learning-first-course"><span className="learning-empty-emblem"><GraduationCap size={40} strokeWidth={1.3} /></span><h2>เริ่มจากวิชาแรกของเทอม</h2><p>เก็บเอกสาร การบ้าน ข้อมูลอาจารย์ และวันสอบ<br />แล้วกลับมาเปิดจากที่เดียวได้เลย</p><Button onClick={newCourse}><Plus size={16} />{terms.some(t => !t.archived) ? "เพิ่มรายวิชาแรก" : "สร้างเทอมแรก"}</Button></div>}
      {!!pending.length && <section className="learning-panel"><div className="learning-section-heading"><h3>งานที่กำลังรอเรา</h3><ListTodo size={19} /></div>{pending.slice().sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999")).slice(0, 8).map(a => <button className="learning-overview-row" key={a.id} onClick={() => { selectCourse(a.courseId); setTab("assignments"); setAssignmentId(a.id); }}><span><strong>{a.title}</strong><small>{state.records.courses.find(c => c.id === a.courseId)?.title} · {assignmentStatusLabel(a)}</small></span><time className={a.deadline && Date.parse(a.deadline) < Date.now() ? "overdue" : ""}>{dateLabel(a.deadline)}</time><ArrowUpRight size={15} /></button>)}</section>}
    </> : actions && <>
      <div className="learning-course-toolbar"><button className="learning-back" onClick={() => selectCourse("")}><ArrowLeft size={16} />รายวิชาทั้งหมด</button><div className="learning-inline-actions"><Button variant="ghost" size="sm" onClick={() => edit("courses", { ...course })}><Edit3 size={15} />แก้ข้อมูลวิชา</Button><Button variant="ghost" size="sm" onClick={() => downloadBackup(course.id)}><Download size={15} />สำรองวิชานี้</Button><Button variant="ghost" size="sm" onClick={() => run("archive", () => save("courses", { ...course, archived: !course.archived }, course))}><Archive size={15} />{course.archived ? "คืนวิชา" : "เก็บย้อนหลัง"}</Button></div></div>
      <nav className="learning-course-tabs" aria-label="ส่วนของรายวิชา">{tabs.map(t => <button key={t.id} aria-current={tab === t.id ? "page" : undefined} className={tab === t.id ? "active" : ""} onClick={() => { setTab(t.id); setAssignmentId(""); }}><t.icon size={17} aria-hidden="true" />{t.title}</button>)}<button aria-current={tab === "study" ? "page" : undefined} className={tab === "study" ? "active review" : "review"} onClick={() => setTab("study")}><Sparkles size={17} aria-hidden="true" />เรียนและจับเวลา</button></nav>
      {tab === "overview" && <CourseOverview actions={actions} onExam={() => edit("assessments", { courseId: course.id, kind: "midterm" }, true)} onAssignments={() => setTab("assignments")} />}
      {tab === "documents" && <DocumentsPane key={course.id} actions={actions} />}
      {tab === "assignments" && (selectedAssignment ? <AssignmentPanel actions={actions} assignment={selectedAssignment} onBack={() => setAssignmentId("")} /> : <><div className="learning-section-heading"><div><h2>การบ้านและงานส่ง</h2><p>ทำเสร็จแล้ว เก็บฉบับที่ส่งและ feedback ไว้กลับมาทบทวนได้</p></div><div className="learning-inline-actions"><Button variant="secondary" size="sm" disabled={!!busy} onClick={() => run("tasks", () => integrate({ action: "refreshTasks" }))}><RefreshCw size={15} aria-hidden="true" />อ่านสถานะ Tasks</Button><Button onClick={() => edit("assignments", { courseId: course.id }, true)}><Plus size={15} aria-hidden="true" />เพิ่มการบ้าน</Button></div></div><div className="learning-filter-pills" role="group" aria-label="กรองสถานะการบ้าน"><button aria-pressed={!assignmentFilter} className={!assignmentFilter ? "active" : ""} onClick={() => setAssignmentFilter("")}>ทั้งหมด ({activeAssignments.length})</button>{assignmentStatuses.map(s => <button key={s} aria-pressed={assignmentFilter === s} className={assignmentFilter === s ? "active" : ""} onClick={() => setAssignmentFilter(s)}>{s === "Completed" ? "ทำเสร็จแล้ว" : assignmentLabels[s]} ({activeAssignments.filter(a => a.status === s).length})</button>)}</div><div className="learning-assignment-list">{activeAssignments.filter(a => !assignmentFilter || a.status === assignmentFilter).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999")).map(a => <button className="learning-assignment-row" key={a.id} onClick={() => setAssignmentId(a.id)}><span className="learning-assignment-icon"><ListTodo size={19} /></span><span><strong>{a.title}</strong><small>{a.checklist.filter(c => c.done).length}/{a.checklist.length} รายการตรวจ · {state.records.documents.filter(d => d.assignmentId === a.id && !d.archived).length} เอกสาร</small></span><span className="learning-assignment-meta"><span className="badge">{assignmentStatusLabel(a)}</span><time className={a.deadline && Date.parse(a.deadline) < Date.now() && assignmentPending(a) ? "overdue" : ""}>{dateLabel(a.deadline)}</time></span><ArrowUpRight size={16} /></button>)}</div>{!activeAssignments.length && <div className="learning-empty"><ListTodo size={33} /><h3>เก็บโจทย์และงานที่ทำไว้ด้วยกัน</h3><p>เริ่มจากการบ้านหนึ่งงาน แล้วเพิ่มไฟล์และกำหนดส่งได้เลย</p></div>}</>)}
      {tab === "grades" && <GradesPane actions={actions} />}
      {tab === "study" && <StudyPane key={course.id} actions={actions} />}
      {archived && <ArchivedItems actions={actions} />}
    </>}
    </div></main>
    <input ref={uploadInput} hidden type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.pptx,.xlsx,.txt,.md,.csv,.zip,.py,.js,.ts,.cpp,.c,.h,.java,.json,.ipynb" onChange={e => { if (e.target.files?.length) void uploadFiles(e.target.files); e.target.value = ""; }} />
    <input ref={restoreInput} hidden type="file" accept=".zip" onChange={e => { const file = e.target.files?.[0]; if (file) void run("restorePreview", async () => { const form = new FormData(); form.set("file", file); const result = await sendForm("/api/learning/backup", form, n => setUploadProgress(`อ่าน ZIP · ${n}%`)); setRestore(result as Restore); setRestoreStrategy("keep"); }); e.target.value = ""; }} />
    {state && <LearningEditor selection={editor} state={state} onClose={() => setEditor(null)} onSaved={item => { setMessage("บันทึกบนเครื่องแล้ว ซิงก์ Notion ได้เมื่อพร้อม"); void refresh(); if (editor?.fresh && editor.kind === "courses") selectCourse(item.id); }} />}
    {actions && <DocumentViewer actions={actions} selection={viewer} onClose={() => setViewer(null)} />}
    <Modal open={!!restore} onOpenChange={open => !open && setRestore(null)} title="ตรวจข้อมูลก่อนนำกลับ" description="เลือกวิธีจัดการรายการที่มีอยู่แล้ว"><div className="editor-body">{restore && <><p>ชุดสำรอง {dateLabel(restore.createdAt)} · {restore.files} ไฟล์ต้นฉบับ</p><div className="learning-restore-counts">{Object.entries(restore.counts).filter(([, n]) => n).map(([kind, n]) => <span key={kind}>{({ terms: "เทอม", courses: "วิชา", documents: "เอกสาร", assignments: "การบ้าน", assessments: "คะแนน/สอบ", notes: "โน้ต", sets: "ชุดทบทวน", focus: "รอบอ่าน", plans: "แผนอ่าน", studyRoutines: "ตารางประจำ", studyCheckIns: "เช็กอินเรียน", studyDays: "บันทึกประจำวัน" } as Record<string, string>)[kind]} {n}</span>)}</div><p>{restore.conflicts.length ? `มี ${restore.conflicts.length} รายการที่ ID เดียวกันแต่รายละเอียดต่างกัน` : "ไม่มีรายการที่รายละเอียดขัดกัน"}</p>{!!restore.repairs.length && <div className="form-alert"><p>นำต้นฉบับกลับ {restore.repairs.length} ไฟล์ รายการที่เสียหายจะเก็บสำเนาเดิมแยกไว้ก่อนซ่อม</p>{restore.repairs.slice(0, 20).map(f => <p key={f.id}>{f.name} · {f.reason === "missing" ? "ไฟล์หาย" : "เนื้อหาเปลี่ยนจากต้นฉบับ"}</p>)}</div>}{restore.conflicts.slice(0, 20).map(c => <p className="small muted" key={c.id}>{c.title}</p>)}<label className="learning-check"><input type="radio" checked={restoreStrategy === "keep"} onChange={() => setRestoreStrategy("keep")} />เก็บรายละเอียดบนเครื่องสำหรับรายการที่ซ้ำกัน</label><label className="learning-check"><input type="radio" checked={restoreStrategy === "backup"} onChange={() => setRestoreStrategy("backup")} />ใช้รายละเอียดจากชุดสำรองสำหรับรายการที่ซ้ำกัน</label><div className="editor-actions"><Button variant="secondary" onClick={() => setRestore(null)}>ยกเลิก</Button><Button disabled={!!busy} onClick={() => run("restore", async () => { await api("/api/learning/backup", { method: "POST", body: JSON.stringify({ stageId: restore.stageId, strategy: restoreStrategy }) }); setRestore(null); setMessage("นำข้อมูลและไฟล์กลับแล้ว"); })}>{busy ? <Loader2 size={15} className="spin" /> : <Upload size={15} />}นำข้อมูลกลับ</Button></div></>}</div></Modal>
    <Modal open={conflictsOpen} onOpenChange={setConflictsOpen} title="เลือกข้อมูลที่จะซิงก์" description="ตรวจรายการที่แก้ทั้งบนเครื่องและใน Notion"><div className="editor-body">{state && kinds.flatMap<LearningRecord>(k => state.records[k]).filter(r => state.sync.items[r.id]?.conflict).map(r => <article className="learning-conflict-item" key={r.id}><strong>{r.title}</strong><p className="small muted">{state.sync.items[r.id]?.error || "รายละเอียดสองฝั่งต่างกัน"}</p><div className="learning-inline-actions">{["local", "remote"].map(use => <Button key={use} variant="secondary" size="sm" disabled={!!busy || (use === "remote" && !!state.sync.items[r.id]?.error)} onClick={() => run("sync", () => api("/api/learning/sync", { method: "POST", body: JSON.stringify({ id: r.id, use }) }))}>{use === "local" ? "ใช้ข้อมูลบนเครื่อง" : "ใช้ข้อมูล Notion"}</Button>)}</div></article>)}</div></Modal>
    {message && <div className="toast" role="status"><span>{message}</span><button aria-label="ปิดข้อความ" onClick={() => setMessage("")}><X size={15} /></button></div>}
  </div>;
}
function CourseOverview({ actions, onExam, onAssignments }: { actions: LearningActions; onExam: () => void; onAssignments: () => void }) {
  const { state, course } = actions, docs = state.records.documents.filter(d => d.courseId === course.id && d.pinned && !d.archived), exams = state.records.assessments.filter(a => a.courseId === course.id && !a.archived && a.date).sort((a, b) => a.date.localeCompare(b.date)), work = state.records.assignments.filter(a => a.courseId === course.id && assignmentPending(a));
  return <><div className="learning-overview-grid"><section className="learning-panel"><div className="learning-section-heading"><h2>เกี่ยวกับวิชานี้</h2><BookOpen size={20} /></div><p className="learning-prose">{course.description || "เพิ่มเป้าหมายหรือรายละเอียดวิชาจากปุ่มแก้ข้อมูลวิชา"}</p><dl className="learning-details"><div><dt>ผู้สอน</dt><dd>{course.teacher || "ยังไม่ระบุ"}</dd></div><div><dt>อีเมล</dt><dd>{course.email ? <a href={`mailto:${course.email}`}><Mail size={14} />{course.email}</a> : "ยังไม่ระบุ"}</dd></div><div><dt>ติดต่อเพิ่มเติม</dt><dd>{course.contact || "—"}</dd></div><div><dt>เวลาติดต่อ</dt><dd>{course.officeHours || "—"}</dd></div><div><dt>ตารางเรียน</dt><dd>{course.schedule || "ยังไม่ระบุ"}</dd></div><div><dt>ห้อง / ลิงก์เรียน</dt><dd>{course.room || "ยังไม่ระบุ"}</dd></div><div><dt>หน่วยกิต</dt><dd>{course.credits}</dd></div></dl></section><section className="learning-panel"><div className="learning-section-heading"><h2>วันสอบและการประเมิน</h2><button className="icon-button" aria-label="เพิ่มวันสอบ" onClick={onExam}><Plus size={18} /></button></div>{exams.length ? exams.map(e => <button className="learning-exam-row" key={e.id} onClick={() => actions.edit("assessments", { ...e })}><CalendarDays size={19} /><span><strong>{e.title}</strong><small>{dateLabel(e.date)}</small><small>{e.location || "ยังไม่ระบุสถานที่"}</small><p>{e.scope}</p></span></button>) : <div className="learning-empty small"><CalendarDays size={28} /><p>เพิ่มวันสอบ ขอบเขตบท และสถานที่<br />เพื่อเตรียมแผนอ่านล่วงหน้า</p><Button variant="secondary" size="sm" onClick={onExam}><Plus size={15} />เพิ่มการสอบ</Button></div>}<button className="learning-overview-work" onClick={onAssignments}><ListTodo size={18} /><span><strong>{work.length} งานที่ยังรอส่ง</strong><small>เปิดการบ้านและไฟล์งานทั้งหมด</small></span><ArrowUpRight size={16} /></button></section></div><CourseDetailsBox actions={actions} /><div className="learning-section-heading"><h3>เอกสารและลิงก์ที่ปักหมุด</h3><span>{docs.length} รายการ</span></div>{docs.length ? <DocumentCards documents={docs} actions={actions} compact /> : <p className="learning-empty-caption">ปักหมุด syllabus หรือสไลด์สำคัญจากรายละเอียดเอกสาร เพื่อเปิดจากตรงนี้</p>}</>;
}
function CourseDetailsBox({ actions }: { actions: LearningActions }) {
  const { course } = actions;
  const serverText = course.extraDetails || "";
  const [draft, setDraft] = useState(serverText);
  const [baseText, setBaseText] = useState(serverText);
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [saveError, setSaveError] = useState("");
  const lastCourseId = useRef(course.id);

  const dirty = draft !== baseText;
  const externalConflict = dirty && serverText !== baseText;

  useEffect(() => {
    if (lastCourseId.current !== course.id) {
      lastCourseId.current = course.id;
      setDraft(serverText);
      setBaseText(serverText);
      setSaveError("");
      setSavedFlag(false);
      return;
    }
    if (!dirty && serverText !== baseText) {
      setDraft(serverText);
      setBaseText(serverText);
    }
  }, [course.id, serverText, dirty, baseText]);

  useEffect(() => {
    if (!savedFlag) return;
    const timer = setTimeout(() => setSavedFlag(false), 3500);
    return () => clearTimeout(timer);
  }, [savedFlag]);

  async function handleSave() {
    if (saving || (!dirty && !externalConflict)) return;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await actions.save("courses", { ...course, extraDetails: draft }, course) as Course;
      const next = saved?.extraDetails ?? draft;
      setDraft(next);
      setBaseText(next);
      setSavedFlag(true);
      actions.notify("บันทึกรายละเอียดเพิ่มเติมของรายวิชาแล้ว");
    } catch (e) {
      setSaveError((e as Error).message || "บันทึกรายละเอียดไม่สำเร็จ");
      void actions.refresh().catch(() => {});
    } finally {
      setSaving(false);
    }
  }

  function handleRevert() {
    setDraft(serverText);
    setBaseText(serverText);
    setSaveError("");
  }

  return (
    <section className="learning-panel learning-course-notes-panel" aria-label="รายละเอียดเพิ่มเติมของรายวิชา">
      <div className="learning-course-notes-head">
        <div className="learning-course-notes-title">
          <span className="learning-course-notes-icon" aria-hidden="true"><StickyNote size={17} /></span>
          <div>
            <h2>รายละเอียดเพิ่มเติมของรายวิชา</h2>
            <p>จดบันทึกกติกาวิชา รหัสเข้าคลาส กลุ่มโปรเจกต์ หรือสิ่งที่อาจารย์เน้น กลับมาแก้ไขได้ตลอดเวลา หรือพิมพ์สั่งในแชทให้ AI เพิ่มเข้ามาได้ทุกโมเดล</p>
          </div>
        </div>
        <div className="learning-course-notes-actions">
          {saving ? (
            <span className="learning-course-notes-status saving"><Loader2 size={12} className="spin" aria-hidden="true" />กำลังบันทึก…</span>
          ) : dirty ? (
            <span className="learning-course-notes-status dirty">ยังไม่บันทึก</span>
          ) : savedFlag || !!serverText.trim() ? (
            <span className="learning-course-notes-status saved"><Check size={12} aria-hidden="true" />บันทึกแล้ว</span>
          ) : null}
          {dirty && (
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={handleRevert}>
              <RotateCcw size={14} aria-hidden="true" />ยกเลิก
            </Button>
          )}
          <Button type="button" size="sm" disabled={saving || !dirty} onClick={() => void handleSave()}>
            {saving ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}บันทึก
          </Button>
        </div>
      </div>
      {externalConflict && (
        <div className="learning-course-notes-conflict" role="status">
          <span>มีการอัปเดตรายละเอียดวิชานี้จากภายนอก (เช่น จากแชท AI) ขณะที่คุณกำลังพิมพ์อยู่</span>
          <div className="learning-inline-actions">
            <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={handleRevert}>โหลดข้อมูลล่าสุด</Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>บันทึกทับด้วยข้อความนี้</Button>
          </div>
        </div>
      )}
      {saveError && <div className="form-alert error" role="alert">{saveError}</div>}
      <textarea
        className="learning-course-notes-textarea"
        aria-label={`รายละเอียดเพิ่มเติมของวิชา ${course.title}`}
        rows={6}
        maxLength={50000}
        disabled={saving}
        value={draft}
        placeholder="พิมพ์รายละเอียดเพิ่มเติมของวิชานี้ เช่น กติกาการเช็กชื่อ รหัสเข้าคลาส MS Teams / Classroom ชื่อสมาชิกกลุ่มโปรเจกต์ เงื่อนไขส่งงาน หรือโน้ตสำคัญที่อยากกลับมาดูและแก้ไขภายหลัง…"
        onChange={e => { setDraft(e.target.value); setSavedFlag(false); }}
        onKeyDown={e => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (dirty && !saving) void handleSave();
          }
        }}
      />
      <div className="learning-course-notes-footer">
        <span>กด Ctrl+S เพื่อบันทึก · หรือพิมพ์สั่งในแชท เช่น “เพิ่มรายละเอียดเพิ่มเติมวิชา {course.code || course.title} ว่า …”</span>
        <span>{draft.length.toLocaleString("th-TH")} / 50,000 ตัวอักษร{course.updatedAt ? ` · อัปเดต ${dateLabel(course.updatedAt)}` : ""}</span>
      </div>
    </section>
  );
}
function GradesPane({ actions }: { actions: LearningActions }) {
  const { state, course } = actions, summary = gradeSummary(course, state.records.assessments), rows = state.records.assessments.filter(a => a.courseId === course.id && !a.archived);
  return <><div className="learning-section-heading"><div><h2>คะแนนและข้อเสนอแนะ</h2><p>คะแนนที่ยังไม่ประกาศแสดงเป็นรอผล</p></div><Button onClick={() => actions.edit("assessments", { courseId: course.id }, true)}><Plus size={15} />เพิ่มรายการคะแนน</Button></div><div className="learning-stats"><article><Target size={19} /><strong>{summary.earned.toFixed(2)}</strong><span>คะแนนถ่วงน้ำหนักที่ได้รับ</span></article><article><Check size={19} /><strong>{summary.assessedWeight.toFixed(1)}<small>%</small></strong><span>น้ำหนักที่มีผลแล้ว</span></article><article><CalendarDays size={19} /><strong>{summary.remaining.toFixed(1)}<small>%</small></strong><span>น้ำหนักที่ยังรอผล</span></article><article><Sparkles size={19} /><strong>{course.target ?? "—"}</strong><span>เป้าหมายคะแนนรวม</span></article></div>{summary.totalWeight !== 100 && <div className="form-alert">น้ำหนักรวม {summary.totalWeight}% · ตั้งเกณฑ์ให้ครบตามรายวิชาเพื่อให้การคาดการณ์มีความหมาย<Button size="sm" variant="ghost" onClick={() => actions.edit("courses", { ...course })}>ตั้งเกณฑ์คะแนน</Button></div>}{summary.ungrouped > 0 && <p className="learning-coverage">มี {summary.ungrouped} รายการที่ยังไม่จัดกลุ่ม จึงยังไม่รวมในคะแนนถ่วงน้ำหนัก</p>}{summary.requiredAverage !== null && summary.totalWeight === 100 && <p className="learning-grade-target">ถ้าคะแนนที่บันทึกและน้ำหนักครบตามเกณฑ์ ต้องเฉลี่ยอีก {summary.requiredAverage.toFixed(1)}% จากส่วนที่เหลือเพื่อถึงเป้าหมาย {course.target}{summary.requiredAverage > 100 ? " · เป้าหมายนี้เกินคะแนนที่เหลืออยู่" : ""}</p>}
    {!!course.weights.length && <section className="learning-panel"><div className="learning-section-heading"><h3>เกณฑ์น้ำหนักคะแนน</h3><Button variant="ghost" size="sm" onClick={() => actions.edit("courses", { ...course })}><Edit3 size={14} />แก้เกณฑ์</Button></div>{summary.groups.map(g => <div className="learning-grade-group" key={g.id}><div><strong>{g.name}</strong><span>{g.earned.toFixed(2)} / {g.weight} คะแนน</span></div><div className="progress-track"><i style={{ width: `${g.weight ? Math.min(100, g.earned / g.weight * 100) : 0}%` }} /></div><small>{g.count} รายการ · มีผลแล้ว {g.assessedWeight.toFixed(1)}% จากน้ำหนักกลุ่ม {g.weight}%</small></div>)}{course.gradeRules && <p className="learning-prose">{course.gradeRules}</p>}</section>}
    <div className="learning-grade-table-wrap"><table className="learning-grade-table"><thead><tr><th scope="col">รายการ</th><th scope="col">คะแนน</th><th scope="col">กลุ่ม / น้ำหนักในกลุ่ม</th><th scope="col">วันสอบ/ประเมิน</th><th scope="col"><span className="sr-only">จัดการ</span></th></tr></thead><tbody>{rows.map(a => <tr key={a.id}><td><button onClick={() => actions.edit("assessments", { ...a })}><strong>{a.title}</strong>{a.feedback && <small>{a.feedback}</small>}</button></td><td>{a.score === null ? <span className="badge">รอคะแนน</span> : `${a.score} / ${a.maxScore}`}</td><td>{course.weights.find(g => g.id === a.groupId)?.name || "ยังไม่จัดกลุ่ม"}<small>น้ำหนักภายในกลุ่ม {a.itemWeight}</small></td><td>{dateLabel(a.date)}</td><td><button className="icon-button" aria-label={`แก้คะแนน ${a.title}`} onClick={() => actions.edit("assessments", { ...a })}><Edit3 size={15} /></button>{a.date && a.end && <button className="icon-button" aria-label={`ส่ง ${a.title} เข้า Calendar`} onClick={() => actions.integrate({ action: "calendar", kind: "assessments", id: a.id }).catch(e => actions.notify(e.message))}><CalendarDays size={15} /></button>}</td></tr>)}</tbody></table>{!rows.length && <div className="learning-empty"><Target size={30} /><p>เพิ่มรายการคะแนนหรือวันสอบได้จากตรงนี้</p></div>}</div>
  </>;
}
function ArchivedItems({ actions }: { actions: LearningActions }) {
  const items = (Object.entries(actions.state.records) as [LearningKind, LearningRecord[]][]).flatMap(([kind, records]) => records.filter(r => r.archived && "courseId" in r && r.courseId === actions.course.id).map(record => ({ kind, record })));
  return items.length ? <details className="learning-panel learning-history"><summary>รายการเก็บย้อนหลังในวิชานี้ ({items.length})</summary>{items.map(({ kind, record }) => <div className="learning-overview-row" key={record.id}><span>{record.title}</span><Button size="sm" variant="secondary" onClick={() => actions.save(kind, { ...record, archived: false }, record).catch(e => actions.notify(e.message))}>คืนรายการ</Button>{kind === "documents" && <DocumentDeleteButton actions={actions} document={record as import("@/lib/learning").LearningDocument} compact />}</div>)}</details> : null;
}
