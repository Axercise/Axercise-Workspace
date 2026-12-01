import assert from "node:assert/strict";
import { test } from "node:test";
import { canAcceptReview, reviewCheckLabel, reviewProgress } from "../src/lib/code-review-ui";
import type { ReviewSnapshot } from "../src/lib/code-review";

const fixture = (): ReviewSnapshot => ({
  project: "fixture", revision: "revision-one", source: "a".repeat(40), target: "b".repeat(40), base: "b".repeat(40), branch: "test", dirty: false,
  canMerge: true, blockers: [], commits: [], files: [],
  checks: ["test", "typecheck", "build"].map(id => ({ id, available: true, command: `npm run ${id}`, status: "passed", output: "", exitCode: 0, source: "a".repeat(40), target: "b".repeat(40) })) as ReviewSnapshot["checks"],
});

test("accepting a review requires explicit human confirmation of the currently displayed pair", () => {
  const review = fixture();
  assert.equal(canAcceptReview(review, undefined, false, false), false);
  assert.equal(canAcceptReview(review, "older-revision", false, false), false);
  assert.equal(canAcceptReview(review, review.revision, false, false), true);
  assert.equal(canAcceptReview(review, review.revision, true, false), false);
  assert.equal(canAcceptReview(review, review.revision, false, true), false);
  review.canMerge = false;
  assert.equal(canAcceptReview(review, review.revision, false, false), false);
});

test("missing, stale or unsuccessful evidence cannot enable acceptance even if a server flag is optimistic", () => {
  for (const status of ["not-run", "running", "failed", "stale", "interrupted"] as const) {
    const review = fixture(); review.checks[0].status = status;
    assert.equal(canAcceptReview(review, review.revision, false, false), false, status);
  }
  const review = fixture(); review.checks[0].source = "c".repeat(40);
  assert.equal(canAcceptReview(review, review.revision, false, false), false);
  review.checks = [];
  assert.equal(canAcceptReview(review, review.revision, false, false), false);
});

test("progress and Thai labels distinguish actual passes from absent or old results", () => {
  const review = fixture();
  assert.deepEqual(reviewProgress(review), { passed: 3, total: 3 });
  review.checks[0].status = "not-run";
  review.checks[1].source = "older";
  assert.deepEqual(reviewProgress(review), { passed: 1, total: 3 });
  assert.equal(reviewCheckLabel("not-run"), "ยังไม่ได้รัน");
  assert.equal(reviewCheckLabel("stale"), "ผลเก่า · ต้องรันใหม่");
  assert.equal(reviewCheckLabel("interrupted"), "การตรวจถูกขัดจังหวะ");
});
