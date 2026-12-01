import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeReviewSummary } from "../src/components/code-review-summary";
import type { ReviewSnapshot } from "../src/lib/code-review";

function snapshot(): ReviewSnapshot {
  return { project: "fixture", revision: "one", branch: "test", source: "a".repeat(40), target: "b".repeat(40), base: "b".repeat(40), dirty: false, canMerge: false,
    blockers: ["รันการตรวจให้ครบก่อนยอมรับ"], commits: [{ id: "a".repeat(40), parents: [], author: "Fixture", date: "2026-01-01T00:00:00Z", subject: "เพิ่มหน้าตรวจงาน", refs: "" }], files: [{ path: "feature.ts", status: "A", allowed: true }],
    checks: [{ id: "test", command: "npm run test", available: true, status: "not-run", output: "", exitCode: null }, { id: "typecheck", command: "npm run typecheck", available: true, status: "failed", output: "<script>not executable</script>", exitCode: 1 }, { id: "build", command: "npm run build", available: true, status: "stale", output: "", exitCode: 0 }] };
}
function render(review = snapshot(), hasDrafts = false) {
  return renderToStaticMarkup(createElement(CodeReviewSummary, { review, hasDrafts, busy: "", confirmedRevision: undefined, onConfirm: () => {}, onAccept: () => {}, onCheck: () => {}, onPreview: () => {}, onBrowser: () => {}, onGit: () => {} }));
}
test("review presents commit-scoped files, honest check statuses and escaped logs without silently accepting", () => {
  const html = render();
  assert.match(html, /เพิ่มหน้าตรวจงาน/); assert.match(html, /feature\.ts/);
  assert.match(html, /ยังไม่ได้รัน/); assert.match(html, /ไม่ผ่าน/); assert.match(html, /ผลเก่า/);
  assert.match(html, /&lt;script&gt;not executable&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>not executable/);
  assert.match(html, /disabled=""[^>]*>[^<]*ยอมรับและรวมเข้า main/);
  assert.match(html, /ไม่ Push/);
});
test("unsaved editor drafts visibly block review acceptance and starting scripts", () => {
  const html = render(snapshot(), true);
  assert.match(html, /แท็บที่ยังไม่เซฟ/);
  assert.match(html, /disabled=""[^>]*>รัน test/);
});
