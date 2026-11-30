"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ExternalLink, GitBranch, GitCommitHorizontal, History, Loader2, Plus, RefreshCw, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "@/lib/client";
import type { GitCommit, GitDetail, GitDiff, GitFile, GitStatus } from "@/lib/code-git";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { CodeEditor } from "./code-editor";
import "./code-git.css";

const endpoint = "/api/code/git";
type Command = { action: string; [key: string]: unknown };
const treeActions = new Set(["branch-switch", "restore", "backup-apply", "stash", "stash-apply", "merge", "merge-abort", "pull"]);
const names = { changes: "Changes", history: "Commit History", branches: "Branches", backups: "สำรอง / Stash" };
function date(value: string | number) { return new Date(value).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }); }
function paths(file: GitFile) { return [file.path, ...(file.oldPath ? [file.oldPath] : [])]; }

export function CodeGit({ project, open, onClose, hasDrafts, beforeTreeChange, onChanged, onOpenRoot }: {
  project: string; open: boolean; onClose: () => void; hasDrafts: boolean;
  beforeTreeChange: () => void; onChanged: (tree: boolean) => void; onOpenRoot: (root: string) => void;
}) {
  const [state, setState] = useState<GitStatus>();
  const [tab, setTab] = useState<keyof typeof names>("changes");
  const [history, setHistory] = useState<GitCommit[]>([]), [detail, setDetail] = useState<GitDetail>();
  const [diff, setDiff] = useState<GitDiff>(), [busy, setBusy] = useState(""), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [commitMessage, setCommitMessage] = useState(""), [branch, setBranch] = useState("");
  const [remote, setRemote] = useState(""), [remoteName, setRemoteName] = useState("origin"), [remoteUrl, setRemoteUrl] = useState("");
  const [identity, setIdentity] = useState({ name: "", email: "" });
  const [pending, setPending] = useState<{ command: Command; title: string; description: string; expected: string }>();
  const [query, setQuery] = useState("");
  const request = useRef(0);
  const diffHost = useRef<HTMLElement>(null);
  const busyRef = useRef(busy); busyRef.current = busy;
  useEffect(() => { if (diff) diffHost.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); }, [diff]);
  const get = useCallback(<T,>(action: string, values: Record<string, string> = {}) => api<T>(endpoint + "?" + new URLSearchParams({ project, action, ...values })), [project]);
  const load = useCallback(async () => {
    const next = await get<GitStatus>("status");
    setState(next); setRemote(current => next.remotes.some(row => row.name === current) ? current : next.remotes[0]?.name || "");
    return next;
  }, [get]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void load().catch(cause => { if (alive) setError(cause.message); });
    const focus = () => { if (!busyRef.current) void load().catch(() => {}); };
    window.addEventListener("focus", focus);
    return () => { alive = false; request.current++; window.removeEventListener("focus", focus); };
  }, [open, load]);
  useEffect(() => {
    if (!open || tab !== "history" || !state?.head) return;
    let alive = true;
    void get<GitCommit[]>("history").then(rows => { if (alive) setHistory(rows); }).catch(cause => { if (alive) setError(cause.message); });
    return () => { alive = false; };
  }, [open, tab, state?.head, get]);
  async function preview(path: string, scope: "worktree" | "staged" | "commit" | "compare", commit?: string, base?: string) {
    const id = ++request.current; setError(""); setDiff(undefined);
    try { const value = await get<GitDiff>("diff", { path, scope, ...(commit ? { commit } : {}), ...(base ? { base } : {}) }); if (id === request.current) setDiff(value); }
    catch (cause) { if (id === request.current) setError((cause as Error).message); }
  }
  async function selectCommit(commit: GitCommit) {
    const id = ++request.current; setDiff(undefined); setError("");
    try { const value = await get<GitDetail>("detail", { commit: commit.id }); if (id === request.current) setDetail(value); }
    catch (cause) { if (id === request.current) setError((cause as Error).message); }
  }
  async function compareBranch(branch: string) {
    const id = ++request.current; setTab("history"); setDiff(undefined); setError("");
    try { const value = await get<GitDetail>("compare", { branch }); if (id === request.current) setDetail(value); }
    catch (cause) { if (id === request.current) setError((cause as Error).message); }
  }
  async function execute(command: Command, expected?: string) {
    if (!state || busy) return;
    const tree = treeActions.has(command.action);
    setBusy(command.action); setError(""); setMessage("");
    try {
      if (tree) { if (hasDrafts) throw new Error("มีแท็บที่ยังไม่เซฟ ให้บันทึกหรือปิดดราฟต์ก่อนเปลี่ยนไฟล์ทั้งโปรเจกต์"); beforeTreeChange(); }
      const result = await api<{ state: GitStatus; changed: boolean; message: string }>(endpoint, { method: "POST", body: JSON.stringify({ ...command, project, expected: expected || state.revision }) });
      setState(result.state); setMessage(result.message); setDiff(undefined); setDetail(undefined); onChanged(result.changed);
      if (command.action === "commit") setCommitMessage("");
      setPending(undefined);
    } catch (cause) { setError((cause as Error).message); if (tree) onChanged(true); void load().catch(() => {}); }
    finally { setBusy(""); }
  }
  function confirm(command: Command, title: string, description: string) { if (!state) return; setError(""); setPending({ command, title, description, expected: state.revision }); }
  function fileRow(file: GitFile, scope: "worktree" | "staged") {
    return <div className={`git-change-row ${file.conflict ? "conflict" : ""}`} key={file.path + scope}>
      <span className="git-file-status">{file.conflict ? "!" : scope === "staged" ? file.index : file.index === "?" ? "?" : file.worktree}</span>
      <button title={file.path} disabled={!file.allowed || !!busy} onClick={() => void preview(file.path, scope)}><span>{file.path}</span>{file.oldPath && <small>จาก {file.oldPath}</small>}</button>
      <Button variant="ghost" size="sm" disabled={!file.allowed || !!busy} onClick={() => void execute({ action: scope === "staged" ? "unstage" : "stage", paths: paths(file) })}>{scope === "staged" ? "Unstage" : "Stage"}</Button>
    </div>;
  }
  const staged = state?.files.filter(file => ![" ", "?"].includes(file.index)) || [];
  const unstaged = state?.files.filter(file => file.worktree !== " ") || [];
  const selectedRemote = state?.remotes.find(row => row.name === remote);
  return <Modal open={open} onOpenChange={value => { if (!value && !busy) { setPending(undefined); onClose(); } }} title="Git · Source Control" description="ตรวจโค้ด เก็บเวอร์ชัน และจัดการ Branch ของโปรเจกต์นี้" className="code-git-modal">
    <div className="code-git-body">
      {error && <div className="form-alert error" role="alert">{error}</div>}{message && <div className="form-alert success" role="status">{message}</div>}
      {!state ? <div className="empty-state"><Loader2 className="spin" />กำลังอ่าน Git…<Button size="sm" onClick={() => void load().catch(cause => setError(cause.message))}>ลองใหม่</Button></div> : state.needsRoot ? <div className="git-empty"><p>เปิดโฟลเดอร์รากของ Repository เพื่อให้การเปลี่ยนเวอร์ชันครอบคลุมโปรเจกต์เดียวกัน</p><code>{state.root}</code><Button onClick={() => onOpenRoot(state.root)}>เปิดโฟลเดอร์ราก</Button></div> : !state.repository ? <div className="git-empty"><GitBranch size={30} /><h3>โปรเจกต์นี้ยังไม่มี Git</h3><p>สร้าง Repository ในเครื่องเพื่อเริ่มเก็บ Commit ไม่ได้อัปโหลดไฟล์โดยอัตโนมัติ</p><Button disabled={!!busy} onClick={() => void execute({ action: "init", branch: "main" })}>เริ่มใช้ Git</Button></div> : <>
        <div className="git-toolbar"><strong><GitBranch size={16} />{state.branch || "Detached HEAD"}</strong><code>{state.head.slice(0, 8) || "ยังไม่มี Commit"}</code><span>↑ {state.ahead} · ↓ {state.behind}</span><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void load().catch(cause => setError(cause.message))}><RefreshCw size={14} />โหลดใหม่</Button>
          <select aria-label="Git Remote" value={remote} disabled={!!busy || !state.remotes.length} onChange={event => setRemote(event.target.value)}><option value="">Remote</option>{state.remotes.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select>
          <Button variant="secondary" size="sm" disabled={!!busy || !remote} onClick={() => void execute({ action: "fetch", remote })}>Fetch</Button>
          <Button variant="secondary" size="sm" disabled={!!busy || !remote || !state.head} onClick={() => confirm({ action: "pull", remote }, "ดึงงานจาก Remote", `ดึง ${remote}/${state.branch} แบบ Fast-forward เท่านั้น ไฟล์ในโปรเจกต์อาจเปลี่ยน`)}><ArrowDown size={14} />Pull</Button>
          <Button size="sm" disabled={!!busy || !remote || !state.head} onClick={() => confirm({ action: "push", remote }, "ส่ง Commit ขึ้น Remote", `ส่ง Branch ${state.branch} ไปที่ ${selectedRemote?.url} โดยตรวจข้อมูลลับก่อนส่ง`)}><ArrowUp size={14} />Push</Button>
          {selectedRemote?.github && <a className="text-link" href={selectedRemote.github} target="_blank" rel="noreferrer">GitHub<ExternalLink size={13} /></a>}
        </div>
        {busy && <p className="git-working" role="status"><Loader2 size={14} className="spin" />Git กำลังทำงาน: {busy}</p>}
        {state.merge && <div className="git-warning">มี Merge ค้างอยู่ ตรวจไฟล์ Conflict ใน Changes แล้วแก้ใน Code ก่อน Stage/Commit <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => confirm({ action: "merge-abort" }, "ยกเลิก Merge", "กลับสภาพก่อนเริ่ม Merge การแก้ไฟล์ระหว่างแก้ Conflict อาจถูกย้อนด้วย")}>ยกเลิก Merge</Button></div>}
        {hasDrafts && <p className="git-warning">มีโค้ดในแท็บที่ยังไม่เซฟ Git อ่านเฉพาะไฟล์บนดิสก์ บันทึกก่อนสลับหรือย้อนเวอร์ชัน</p>}
        <nav className="git-tabs" aria-label="หมวด Git">{(Object.entries(names) as [keyof typeof names, string][]).map(([id, title]) => <button key={id} aria-pressed={tab === id} onClick={() => { setTab(id); setDiff(undefined); }}>{title}{id === "changes" && ` (${state.files.length})`}</button>)}</nav>
        {pending ? <section className="git-confirm" aria-label="ยืนยันคำสั่ง Git"><ShieldCheck size={22} /><h3>{pending.title}</h3><p>{pending.description}</p>{treeActions.has(pending.command.action) && <p>หยุดคำสั่งหรือ AI ที่กำลังแก้ไฟล์ใน Terminal ก่อนเปลี่ยนเวอร์ชัน</p>}{pending.command.action === "restore" && <p>ระบบเก็บ HEAD ปัจจุบันเป็น Branch สำรอง และเก็บงานที่ยังไม่ Commit รวมไฟล์ใหม่ไว้ใน Stash จากนั้นเปิด Commit ที่เลือกบน Branch restore ใหม่ ข้อมูลที่ Git ignore จะไม่ถูกนำเข้าจุดสำรอง</p>}<div><Button disabled={!!busy || (hasDrafts && treeActions.has(pending.command.action))} onClick={() => void execute(pending.command, pending.expected)}>{busy && <Loader2 size={14} className="spin" />}{pending.command.action === "restore" ? "สำรองและย้อนทั้งโปรเจกต์" : "ยืนยันดำเนินการ"}</Button><Button variant="secondary" disabled={!!busy} onClick={() => setPending(undefined)}>ยกเลิก</Button></div></section> : <>
          {tab === "changes" && <div className="git-changes"><section><header><h3>Staged · {staged.length}</h3><Button variant="ghost" size="sm" disabled={!!busy || !staged.length} onClick={() => void execute({ action: "unstage", paths: staged.flatMap(paths) })}>Unstage ทั้งหมด</Button></header>{staged.map(file => fileRow(file, "staged"))}<form onSubmit={event => { event.preventDefault(); void execute({ action: "commit", message: commitMessage }); }}><label className="field"><span>ข้อความ Commit</span><textarea rows={2} value={commitMessage} maxLength={5000} onChange={event => setCommitMessage(event.target.value)} placeholder="อธิบายว่าแก้อะไรและเพราะอะไร" /></label><Button disabled={!!busy || !commitMessage.trim() || !staged.length}><GitCommitHorizontal size={15} />Commit ไฟล์ที่ Stage</Button></form></section><section><header><h3>Changes · {unstaged.length}</h3><Button variant="ghost" size="sm" disabled={!!busy || !unstaged.some(file => file.allowed)} onClick={() => void execute({ action: "stage", paths: unstaged.filter(file => file.allowed).flatMap(paths) })}>Stage ทั้งหมดที่เปิดได้</Button></header>{unstaged.map(file => fileRow(file, "worktree"))}{!state.files.length && <p className="git-clean"><Check size={16} />Working tree สะอาด</p>}</section></div>}
          {tab === "history" && <div className="git-history-layout"><section className="git-history-list"><input aria-label="ค้นหา Commit" placeholder="ค้นหาข้อความ ผู้เขียน หรือ Hash" value={query} onChange={event => setQuery(event.target.value)} />{history.filter(item => `${item.id} ${item.subject} ${item.author}`.toLowerCase().includes(query.toLowerCase())).map(item => <button key={item.id} className={detail?.commit.id === item.id ? "selected" : ""} onClick={() => void selectCommit(item)}><GitCommitHorizontal size={15} /><span><strong>{item.subject || "ไม่มีข้อความ"}</strong><small>{item.id.slice(0, 8)} · {item.author} · {date(item.date)}</small>{item.refs && <em>{item.refs}</em>}</span></button>)}{history.length > 0 && <Button variant="ghost" size="sm" onClick={() => void get<GitCommit[]>("history", { skip: String(history.length) }).then(rows => setHistory(current => [...current, ...rows.filter(row => !current.some(old => old.id === row.id))])).catch(cause => setError(cause.message))}>โหลดประวัติเพิ่ม</Button>}{!history.length && <p>ยังไม่มี Commit</p>}</section><section className="git-commit-detail">{detail ? <><h3>{detail.comparison ? "เปรียบเทียบ Branch: " + detail.comparison : detail.commit.subject}</h3><code>{detail.commit.id}</code><p>{detail.commit.author} · {date(detail.commit.date)}</p><Button size="sm" disabled={!!busy || hasDrafts || detail.commit.id === state.head} onClick={() => confirm({ action: "restore", commit: detail.commit.id }, "ย้อนโค้ดทั้งโปรเจกต์", `เปิดเวอร์ชัน ${detail.commit.id.slice(0, 8)} · ${detail.commit.subject}`)}><RotateCcw size={15} />ย้อนทั้งโปรเจกต์ไป Commit นี้</Button><p className="git-hint">กดเลือก Commit เพื่ออ่านเท่านั้น ปุ่มย้อนจะสำรองงานก่อนเปลี่ยน Branch</p><h4>ไฟล์ที่เปลี่ยน · {detail.files.length}</h4>{detail.files.map(file => <button className="git-detail-file" key={file.path} disabled={!file.allowed} onClick={() => void preview(file.path, detail.base ? "compare" : "commit", detail.commit.id, detail.base)}><span>{file.status}</span><code>{file.path}</code></button>)}</> : <p><History size={22} />เลือก Commit เพื่อดูไฟล์และ Diff</p>}</section></div>}
          {tab === "branches" && <div className="git-branches"><form onSubmit={event => { event.preventDefault(); confirm({ action: "branch-create", branch }, "สร้างและสลับ Branch", `สร้าง ${branch} จาก ${state.branch || "HEAD"} แล้วเปิดทำงานบน Branch ใหม่`); }}><label className="field"><span>Branch ใหม่</span><input value={branch} onChange={event => setBranch(event.target.value)} placeholder="feature/my-work" /></label><Button disabled={!!busy || !branch.trim()}><Plus size={14} />สร้าง Branch</Button></form>{state.branches.map(item => <article key={item.name}><div><GitBranch size={16} /><strong>{item.name}</strong>{item.current && <span>ปัจจุบัน</span>}<small>{item.id.slice(0, 8)}{item.upstream && ` → ${item.upstream}`}</small></div>{!item.current && <><Button variant="secondary" size="sm" disabled={!!busy || hasDrafts} onClick={() => confirm({ action: "branch-switch", branch: item.name }, "สลับ Branch", `เปิดไฟล์ตาม Branch ${item.name}`)}>สลับ</Button><Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void compareBranch(item.name)}>เทียบ Diff</Button><Button variant="secondary" size="sm" disabled={!!busy || hasDrafts} onClick={() => confirm({ action: "merge", branch: item.name }, "รวม Branch", `รวม ${item.name} เข้ากับ ${state.branch} ถ้ามี Conflict จะแสดงให้ตรวจและแก้ก่อน Commit`)}>Merge</Button><Button variant="ghost" size="sm" aria-label={"ลบ Branch " + item.name} disabled={!!busy || ["main", "master"].includes(item.name)} onClick={() => confirm({ action: "branch-delete", branch: item.name }, "ลบ Branch ในเครื่อง", `ลบ ${item.name} ได้เมื่อ Git ยืนยันว่ารวมงานแล้ว โดยไม่ลบ Branch บน Remote`)}><Trash2 size={13} /></Button></>}</article>)}
            {selectedRemote?.github && <a className="button button-secondary button-sm" href={`${selectedRemote.github}/compare?expand=1`} target="_blank" rel="noreferrer">เปิด Pull Request บน GitHub<ExternalLink size={14} /></a>}
            <details><summary>ชื่อผู้เขียน Commit / Remote</summary><form onSubmit={event => { event.preventDefault(); void execute({ action: "identity", ...identity }); }}><label className="field"><span>ชื่อสำหรับ Git (ปัจจุบัน: {state.identity.name || "ยังไม่ตั้ง"})</span><input value={identity.name} onChange={event => setIdentity(current => ({ ...current, name: event.target.value }))} /></label><label className="field"><span>Email สำหรับ Git (ปัจจุบัน: {state.identity.email || "ยังไม่ตั้ง"})</span><input type="email" value={identity.email} onChange={event => setIdentity(current => ({ ...current, email: event.target.value }))} /></label><Button size="sm" disabled={!!busy || !identity.name || !identity.email}>บันทึกเฉพาะ Repository นี้</Button></form><form onSubmit={event => { event.preventDefault(); void execute({ action: "remote", name: remoteName, url: remoteUrl }); }}><label className="field"><span>ชื่อ Remote ใหม่</span><input value={remoteName} onChange={event => setRemoteName(event.target.value)} /></label><label className="field"><span>HTTPS / SSH URL (ไม่ใส่ Token)</span><input value={remoteUrl} onChange={event => setRemoteUrl(event.target.value)} placeholder="https://github.com/owner/repository.git" /></label><Button size="sm" disabled={!!busy || !remoteName || !remoteUrl}>เพิ่ม Remote</Button></form></details>
          </div>}
          {tab === "backups" && <div className="git-backups"><h3>จุดสำรองก่อนย้อน Commit</h3>{!state.backups.length && <p>เมื่อย้อน Commit ระบบจะเก็บจุดสำรองให้ที่นี่</p>}{state.backups.map(item => <article key={item.id}><strong>{item.originalBranch || "Detached HEAD"} · {item.head.slice(0, 8)}</strong><small>{date(item.at)}</small><code>{item.branch}</code><p>{item.stash ? "สำรองงานที่ยังไม่ Commit ใน Stash แล้ว" : "ไม่มีงานค้างตอนสร้างจุดสำรอง"}</p><Button size="sm" variant="secondary" disabled={!!busy || hasDrafts || item.applied} onClick={() => confirm({ action: "backup-apply", backup: item.id }, "กลับจุดสำรอง", `เปิด ${item.branch} แล้วนำ Stash ที่เก็บไว้กลับมา โดยคง Stash สำรองไว้`)}>{item.applied ? "นำกลับมาแล้ว" : "กลับจุดสำรองนี้"}</Button></article>)}<h3>Stash</h3><Button variant="secondary" size="sm" disabled={!!busy || !state.files.length || hasDrafts} onClick={() => confirm({ action: "stash" }, "เก็บงานชั่วคราว", "เก็บงานบนดิสก์รวมไฟล์ใหม่ใน Stash แล้วทำ Working tree ให้สะอาด ไฟล์ที่ Git ignore ยังคงอยู่")}>เก็บงานปัจจุบันใน Stash</Button>{state.stashes.map(item => <article key={item.id}><strong>{item.label}</strong><code>{item.id.slice(0, 12)}</code><Button variant="secondary" size="sm" disabled={!!busy || hasDrafts} onClick={() => confirm({ action: "stash-apply", stash: item.id }, "นำ Stash กลับมา", "นำงานกลับมาบน Branch ปัจจุบัน ต้องไม่มีงานค้าง และยังเก็บ Stash ไว้เป็นสำรอง")}>นำกลับมา</Button></article>)}</div>}
          {diff && <section ref={diffHost} className="git-diff"><header><strong>{diff.path}</strong><span>ก่อนแก้ → หลังแก้</span><Button variant="ghost" size="sm" onClick={() => setDiff(undefined)}>ปิด Diff</Button></header><CodeEditor path={diff.path} value={diff.after} original={diff.before} readOnly onChange={() => {}} /></section>}
        </>}
      </>}
    </div>
  </Modal>;
}
