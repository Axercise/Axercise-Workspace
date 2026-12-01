"use client";
import { CheckCheck, FileDiff, GitBranch, Globe, Loader2, ShieldCheck } from "lucide-react";
import type { ReviewCheck, ReviewSnapshot } from "@/lib/code-review";
import { canAcceptReview, reviewCheckLabel, reviewProgress } from "@/lib/code-review-ui";
import { Button } from "./ui/button";

export type CodeReviewSummaryProps = {
  review: ReviewSnapshot; hasDrafts: boolean; busy: string; confirmedRevision?: string;
  onConfirm: (checked: boolean) => void; onAccept: () => void;
  onCheck: (id: ReviewCheck["id"]) => void; onPreview: (path: string) => void;
  onBrowser: () => void; onGit: () => void;
};
const time = (at: number) => new Date(at).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });
export function CodeReviewSummary({ review, hasDrafts, busy, confirmedRevision, onConfirm, onAccept, onCheck, onPreview, onBrowser, onGit }: CodeReviewSummaryProps) {
  const progress = reviewProgress(review);
  const canRun = !busy && !hasDrafts && !review.dirty && review.branch === "test" && !!review.source && !!review.target && review.source !== review.target;
  const accepted = review.acceptance && review.acceptance.merged === review.source && review.source === review.target;
  return <>
    <section className="review-overview" aria-label="ชุดงานที่กำลังตรวจ">
      <div><span className="review-eyebrow">REVIEW · TEST → MAIN</span><h3><ShieldCheck size={22} />ตรวจให้มั่นใจ แล้วค่อยรับงาน</h3><p>ผลตรวจอัตโนมัติไม่ใช่การอนุมัติ คุณเป็นผู้ยอมรับชุด commit นี้เอง</p></div>
      <div className="review-actions"><Button variant="secondary" size="sm" disabled={!!busy} onClick={onGit}><GitBranch size={15} />เปิด Git / Commit</Button><Button variant="secondary" size="sm" onClick={onBrowser}><Globe size={15} />เปิด Browser เพื่อลองงาน</Button></div>
      <dl className="review-revisions"><div><dt>งานที่เสนอ · test</dt><dd>{review.source || "ยังไม่มี branch test"}</dd></div><div><dt>เวอร์ชันที่ยอมรับแล้ว · main</dt><dd>{review.target || "ยังไม่มี branch main"}</dd></div></dl>
      <p className="review-note">กำลังอยู่บน {review.branch || "Detached HEAD / ยังไม่มี Git"} · {review.dirty ? "มีงานบนดิสก์ที่ยังไม่ commit" : "ไม่มีงานค้างบนดิสก์"}</p>
    </section>
    {hasDrafts && <p className="review-warning" role="alert">มีแท็บที่ยังไม่เซฟ บันทึกหรือปิดดราฟต์ก่อนรันการตรวจหรือยอมรับงาน</p>}
    {review.blockers.length > 0 && <section className="review-warning" aria-label="สิ่งที่ต้องทำก่อนยอมรับ"><strong>ยังรับเข้า main ไม่ได้</strong><ul>{review.blockers.map((reason, index) => <li key={index}>{reason}</li>)}</ul></section>}
    {accepted && <p className="form-alert success" role="status"><CheckCheck size={16} />รับงานชุดนี้เข้า main ในเครื่องแล้ว · {time(review.acceptance!.at)} · ยังไม่ Push</p>}
    <div className="review-grid">
      <section className="review-card"><header><h3>สิ่งที่เปลี่ยน</h3><span>{review.files.length} ไฟล์ · {review.commits.length} commit</span></header><p className="review-note">Diff จากฐานร่วมกับ main ถึง test · ไม่รวมดราฟต์หรืองานที่ยังไม่ commit</p>
        <div className="review-files" aria-label="ไฟล์ในชุดรีวิว">{review.files.map(file => <button key={file.path} disabled={!file.allowed || !!busy} onClick={() => onPreview(file.path)} title={file.allowed ? "เปิด Diff " + file.path : "ข้อมูลส่วนตัวหรือไฟล์ที่เปิดไม่ได้"}><FileDiff size={15} /><span><strong>{file.path}</strong>{file.oldPath && <small>จาก {file.oldPath}</small>}{!file.allowed && <small>ไม่เปิดเผยเนื้อหาไฟล์นี้</small>}</span><code>{file.status}</code></button>)}{!review.files.length && <p>ไม่มีไฟล์ในชุดรีวิว</p>}</div>
        <details className="review-commits"><summary>Commit ในชุดนี้ ({review.commits.length})</summary>{review.commits.map(commit => <article key={commit.id}><strong>{commit.subject || "ไม่มีข้อความ"}</strong><small>{commit.id.slice(0, 12)} · {commit.author}</small></article>)}</details>
      </section>
      <section className="review-card"><header><h3>หลักฐานการตรวจ</h3><span>{progress.passed} / {progress.total} ผ่านสำหรับชุดนี้</span></header><p className="review-note">รัน npm scripts จริงทีละรายการ ผลจาก Terminal ภายนอกไม่ถูกนับเอง ถ้า commit หรือไฟล์เปลี่ยนต้องตรวจใหม่</p>
        <div className="review-checks">{review.checks.map(check => <article className="review-check" key={check.id} data-status={busy === check.id ? "running" : check.status}><div><strong>{check.id}</strong><span role={busy === check.id ? "status" : undefined}>{busy === check.id ? <><Loader2 size={13} className="spin" />กำลังตรวจ…</> : reviewCheckLabel(check.status)}</span></div><code>{check.command}</code>{check.finishedAt && <small>{time(check.finishedAt)} · Exit {check.exitCode ?? "—"}</small>}<Button variant="secondary" size="sm" disabled={!canRun || !check.available || check.status === "running"} onClick={() => onCheck(check.id)}>รัน {check.id}</Button>{check.output && <details><summary>ดู output</summary><pre>{check.output}</pre></details>}</article>)}</div>
      </section>
    </div>
    <section className="review-accept" aria-label="ยอมรับชุดงาน"><h3>ลองใช้งานจริงก่อนยอมรับ</h3><p>เปิด Browser ตรวจหน้าที่เปลี่ยน แล้วตรวจ Diff และผลทดสอบด้านบน การยอมรับจะเลื่อน main ไปยัง commit ของ test ชุดนี้แบบ Fast-forward ในเครื่อง ไม่สลับไฟล์บน test และไม่ Push ขึ้น Remote</p><label><input type="checkbox" checked={confirmedRevision === review.revision} disabled={!!busy || hasDrafts || !review.canMerge} onChange={event => onConfirm(event.target.checked)} /><span>ฉันตรวจ Diff และลองใช้งานแล้ว ยอมรับ test {review.source.slice(0, 12) || "—"} ชุดนี้</span></label><Button disabled={!canAcceptReview(review, confirmedRevision, hasDrafts, !!busy)} onClick={onAccept}>ยอมรับและรวมเข้า main</Button><small>หากมีงานเพิ่มหรือ main เปลี่ยน การยืนยันเดิมใช้ไม่ได้ ต้องตรวจชุดใหม่</small></section>
  </>;
}
