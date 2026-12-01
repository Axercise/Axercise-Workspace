import type { ReviewCheck, ReviewSnapshot } from "./code-review";

// Shared ownership for read-only review requests; mutations are never retried here.
export function createReviewLoader<T>() {
  let generation = 0;
  let active = true;
  let pending: number | undefined;
  return {
    invalidate() { generation++; pending = undefined; },
    pause() { active = false; generation++; pending = undefined; },
    resume() { active = true; },
    async run(read: () => Promise<T>, handlers: { success: (value: T) => void; failure: (cause: unknown) => void }, background = false) {
      // Poll/focus must not repeatedly supersede a request slower than the timer.
      // An explicit refresh can still supersede an outstanding read.
      if (!active || (background && pending !== undefined)) return;
      const token = ++generation;
      pending = token;
      try {
        const next = await read();
        if (token === generation) handlers.success(next);
      } catch (cause) {
        if (token === generation) handlers.failure(cause);
      } finally {
        if (pending === token) pending = undefined;
      }
    },
  };
}

export const reviewCheckIds = ["test", "typecheck", "build"] as const;
export function reviewCheckLabel(status: ReviewCheck["status"]) {
  return { "not-run": "ยังไม่ได้รัน", running: "กำลังตรวจ…", passed: "ผ่าน", failed: "ไม่ผ่าน", stale: "ผลเก่า · ต้องรันใหม่", interrupted: "การตรวจถูกขัดจังหวะ" }[status];
}
function currentPass(review: ReviewSnapshot, id: string) {
  return review.checks.some(check => check.id === id && check.available && check.status === "passed" && check.exitCode === 0 && check.source === review.source && check.target === review.target);
}
export function reviewProgress(review: ReviewSnapshot) {
  return { passed: reviewCheckIds.filter(id => currentPass(review, id)).length, total: reviewCheckIds.length };
}
export function canAcceptReview(review: ReviewSnapshot, confirmedRevision: string | undefined, hasDrafts: boolean, busy: boolean) {
  return review.canMerge && !review.dirty && review.branch === "test" && review.blockers.length === 0 && !!review.source && !!review.target && review.source !== review.target && !hasDrafts && !busy && confirmedRevision === review.revision && reviewProgress(review).passed === reviewCheckIds.length;
}
