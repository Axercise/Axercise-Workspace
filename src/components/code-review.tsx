"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { api } from "@/lib/client";
import type { GitDiff } from "@/lib/code-git";
import type { ReviewCheck, ReviewSnapshot } from "@/lib/code-review";
import { canAcceptReview, createReviewLoader } from "@/lib/code-review-ui";
import { CodeReviewSummary } from "./code-review-summary";
import { CodeEditor } from "./code-editor";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import "./code-review.css";

const endpoint = "/api/code/review";
type Pending = { action: "check"; check: ReviewCheck["id"]; revision: string } | { action: "accept"; revision: string; source: string; target: string };
export function CodeReview({ project, open, hasDrafts, onClose, onBrowser, onGit, onAccepted }: {
  project: string; open: boolean; hasDrafts: boolean; onClose: () => void; onBrowser: () => void; onGit: () => void; onAccepted: () => void;
}) {
  const [review, setReview] = useState<ReviewSnapshot>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(""), [message, setMessage] = useState("");
  const [confirmedRevision, setConfirmedRevision] = useState<string>();
  const [pending, setPending] = useState<Pending>();
  const [diff, setDiff] = useState<GitDiff>(), [previewBusy, setPreviewBusy] = useState(false);
  const revision = useRef<string | undefined>(undefined);
  const busyRef = useRef(false), previewRequest = useRef(0);
  const loader = useMemo(() => createReviewLoader<ReviewSnapshot>(), [project]);
  const diffHost = useRef<HTMLElement>(null);
  const confirmationHost = useRef<HTMLElement>(null);
  const update = useCallback((next: ReviewSnapshot) => {
    if (revision.current !== next.revision) {
      setConfirmedRevision(undefined); setPending(undefined); setDiff(undefined); setPreviewBusy(false); previewRequest.current++;
    }
    revision.current = next.revision; setReview(next);
  }, []);
  const load = useCallback((background = false, preserveError = false) => loader.run(
    () => api<ReviewSnapshot>(endpoint + "?" + new URLSearchParams({ project })),
    {
      success: next => { update(next); if (!preserveError) setError(""); },
      failure: cause => {
        if (!preserveError) { setError((cause as Error).message); setConfirmedRevision(undefined); setPending(undefined); }
      },
    }, background,
  ), [project, update, loader]);
  useEffect(() => {
    if (!open) { loader.pause(); return; }
    loader.resume();
    setConfirmedRevision(undefined); setPending(undefined); setMessage(""); setDiff(undefined); setPreviewBusy(false);
    const refresh = () => { if (!busyRef.current) void load(true); };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => { loader.pause(); previewRequest.current++; clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [open, load, loader]);
  useEffect(() => { if (hasDrafts) { setConfirmedRevision(undefined); setPending(undefined); } }, [hasDrafts]);
  useEffect(() => {
    if (!pending) return;
    confirmationHost.current?.scrollIntoView({ block: "start", behavior: "instant" });
    confirmationHost.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [pending]);
  useEffect(() => { if (diff) diffHost.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); }, [diff]);
  async function preview(path: string) {
    if (!review) return;
    const token = ++previewRequest.current;
    setPreviewBusy(true); setDiff(undefined); setError("");
    try {
      const next = await api<GitDiff>("/api/code/git?" + new URLSearchParams({ project, action: "diff", scope: "compare", path, commit: review.source, base: review.base }));
      if (token === previewRequest.current) setDiff(next);
    } catch (cause) { if (token === previewRequest.current) setError((cause as Error).message); }
    finally { if (token === previewRequest.current) setPreviewBusy(false); }
  }
  async function execute() {
    if (!pending || !review || busyRef.current || hasDrafts || pending.revision !== review.revision) return;
    if (pending.action === "accept" && !canAcceptReview(review, confirmedRevision, hasDrafts, false)) return;
    busyRef.current = true; loader.invalidate();
    setBusy(pending.action === "check" ? pending.check : "accept"); setError(""); setMessage("");
    try {
      const next = await api<ReviewSnapshot>(endpoint, { method: "POST", body: JSON.stringify({ project, expected: pending.revision, ...(pending.action === "check" ? { action: "check", check: pending.check, confirmExecution: true } : { action: "accept", source: pending.source, target: pending.target, confirmReviewed: true }) }) });
      update(next); setPending(undefined); setConfirmedRevision(undefined);
      if (pending.action === "accept") { setMessage("รับชุดงานเข้า main ในเครื่องแล้ว ยังไม่ Push ขึ้น Remote และยังทำงานอยู่บน test"); onAccepted(); }
      else setMessage("การรันสิ้นสุดแล้ว ตรวจสถานะและ output ของ " + pending.check + " ด้านล่าง");
    } catch (cause) {
      setError((cause as Error).message); setPending(undefined); setConfirmedRevision(undefined);
      // Do not retry a mutation after a lost response: read its actual result.
      await load(false, true);
    } finally { busyRef.current = false; setBusy(""); }
  }
  const close = () => { if (!busyRef.current) { loader.pause(); setPending(undefined); onClose(); } };
  return <Modal open={open} onOpenChange={value => { if (!value) close(); }} title="ตรวจงานก่อนรับเข้า main" description="ตรวจ Diff ลองใช้งาน และยอมรับ test ชุดที่ตรวจจริง โดยไม่รวมงานอัตโนมัติ" className="code-review-modal">
    <div className="code-review-body">
      <div className="review-topbar"><span><ShieldCheck size={16} />Human approval required</span><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => { if (!busyRef.current) void load(); }}><RefreshCw size={14} />โหลดชุดล่าสุด</Button></div>
      {error && <p className="form-alert error" role="alert">{error}</p>}{message && <p className="form-alert success" role="status">{message}</p>}
      {busy && <p className="review-running" role="status"><Loader2 size={16} className="spin" />{busy === "accept" ? "กำลังตรวจชุดที่ยืนยันและเลื่อน main…" : `กำลังรัน ${busy} จริง โปรดรอผล…`}</p>}
      {pending && <section ref={confirmationHost} className="review-confirm" aria-label="ยืนยันการตรวจงาน"><h3>{pending.action === "check" ? `รัน npm run ${pending.check}?` : "ยืนยันรับชุดนี้เข้า main"}</h3>{pending.action === "check" ? <><p>คำสั่งนี้รัน scripts ของโปรเจกต์บนเครื่องจริง รวม pre/post hooks และอาจแก้ไฟล์หรือเรียกเครือข่าย ให้รันเฉพาะโค้ดที่ไว้ใจ หยุด AI หรือ Terminal ที่กำลังแก้ไฟล์ก่อนเริ่ม</p><p>ผลจะผูกกับ test {review?.source.slice(0, 12)} → main {review?.target.slice(0, 12)} ไม่รวมเข้า main ให้อัตโนมัติ</p></> : <><p>เลื่อน main จาก <code>{pending.target}</code> ไปยัง <code>{pending.source}</code> แบบ Fast-forward เท่านั้น ยังคงอยู่บน test ไม่สลับไฟล์และไม่ Push</p><p>การกดปุ่มด้านล่างคือการยอมรับงานชุดนี้ ไม่ใช่แค่ยืนยันว่าทดสอบผ่าน</p></>}<div><Button disabled={!!busy || hasDrafts} onClick={() => void execute()}>{pending.action === "check" ? "ยืนยันรันคำสั่ง" : "ยืนยันยอมรับชุดนี้เข้า main"}</Button><Button variant="secondary" disabled={!!busy} onClick={() => setPending(undefined)}>ยกเลิก</Button></div></section>}
      {review ? <CodeReviewSummary review={review} hasDrafts={hasDrafts} busy={busy} confirmedRevision={confirmedRevision} onConfirm={checked => setConfirmedRevision(checked ? review.revision : undefined)} onAccept={() => setPending({ action: "accept", revision: review.revision, source: review.source, target: review.target })} onCheck={check => setPending({ action: "check", check, revision: review.revision })} onPreview={path => void preview(path)} onBrowser={() => { if (!busyRef.current) { close(); onBrowser(); } }} onGit={() => { if (!busyRef.current) { close(); onGit(); } }} /> : <p className="review-loading" role="status">{!error && <Loader2 size={18} className="spin" />}{error ? "โหลดชุดรีวิวไม่ได้ กดโหลดชุดล่าสุดเพื่อลองอีกครั้ง" : "กำลังอ่านชุดงานจาก Git…"}</p>}
      {previewBusy && <p role="status">กำลังเปิด Diff…</p>}
      {diff && <section className="review-diff" ref={diffHost} aria-label="Diff ของชุดรีวิว"><header><strong>{diff.path}</strong><span>ฐานร่วมกับ main → test</span><Button variant="ghost" size="sm" onClick={() => setDiff(undefined)}>ปิด Diff</Button></header><CodeEditor path={diff.path} value={diff.after} original={diff.before} readOnly onChange={() => {}} /></section>}
    </div>
  </Modal>;
}
