import assert from "node:assert/strict";
import { test } from "node:test";
import * as ui from "../src/lib/code-review-ui";
import type { ReviewSnapshot } from "../src/lib/code-review";

test("an unavailable check cannot count as current passing evidence", () => {
  const review: ReviewSnapshot = {
    project: "fixture", revision: "current", branch: "test", source: "source", target: "target", base: "target",
    dirty: false, canMerge: true, blockers: [], commits: [], files: [],
    checks: ui.reviewCheckIds.map(id => ({ id, command: `npm run ${id}`, available: true, status: "passed", exitCode: 0, output: "", source: "source", target: "target" })),
  };
  review.checks[0].available = false;
  assert.equal(ui.canAcceptReview(review, review.revision, false, false), false);
  assert.deepEqual(ui.reviewProgress(review), { passed: 2, total: 3 });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("an older GET failure cannot clear confirmation or pending after a newer GET succeeds", async () => {
  assert.equal(typeof ui.createReviewLoader, "function", "GET settlements need a shared latest-request guard");
  const loader = ui.createReviewLoader<string>();
  const a = deferred<string>(), b = deferred<string>();
  const state = { review: "initial", error: "", confirmed: true, pending: true };
  const handlers = {
    success: (value: string) => { state.review = value; state.error = ""; },
    failure: (cause: unknown) => { state.error = (cause as Error).message; state.confirmed = false; state.pending = false; },
  };
  const first = loader.run(() => a.promise, handlers);
  const second = loader.run(() => b.promise, handlers);
  b.resolve("newer"); await second;
  a.reject(new Error("stale network error")); await first;
  assert.deepEqual(state, { review: "newer", error: "", confirmed: true, pending: true });
});

test("an older GET success cannot replace a newer snapshot", async () => {
  const loader = ui.createReviewLoader<string>();
  const a = deferred<string>(), b = deferred<string>();
  const values: string[] = [];
  const handlers = { success: (value: string) => { values.push(value); }, failure: () => assert.fail("unexpected failure") };
  const first = loader.run(() => a.promise, handlers);
  const second = loader.run(() => b.promise, handlers);
  b.resolve("newer"); await second;
  a.resolve("older"); await first;
  assert.deepEqual(values, ["newer"]);
});

for (const boundary of ["mutation", "close", "project change"] as const) {
  for (const outcome of ["success", "failure"] as const) {
    test(`${boundary} invalidation ignores a delayed GET ${outcome}`, async () => {
      const loader = ui.createReviewLoader<string>();
      const request = deferred<string>();
      const events: unknown[] = [];
      const pending = loader.run(() => request.promise, { success: value => { events.push(value); }, failure: cause => { events.push(cause); } });
      loader.invalidate();
      if (outcome === "success") request.resolve("stale");
      else request.reject(new Error("stale"));
      await pending;
      assert.equal(events.length, 0);
      await loader.run(async () => "current", { success: value => { events.push(value); }, failure: cause => { events.push(cause); } });
      assert.deepEqual(events, ["current"]);
    });
  }
}

test("a genuine current GET error is visible and the next success clears it", async () => {
  const loader = ui.createReviewLoader<string>();
  let error = "", attempts = 0;
  const handlers = { success: () => { error = ""; }, failure: (cause: unknown) => { error = (cause as Error).message; } };
  await loader.run(async () => { attempts++; throw new Error("current network error"); }, handlers);
  assert.equal(error, "current network error");
  assert.equal(attempts, 1, "no automatic retries");
  await loader.run(async () => "recovered", handlers);
  assert.equal(error, "");
});

test("mutation recovery reads preserve the actionable mutation error", async () => {
  const loader = ui.createReviewLoader<string>();
  let snapshot = "before";
  const error = "mutation response lost";
  const handlers = { success: (value: string) => { snapshot = value; }, failure: () => {} };
  await loader.run(async () => "actual mutation result", handlers);
  assert.equal(snapshot, "actual mutation result");
  await loader.run(async () => { throw new Error("recovery network error"); }, handlers);
  assert.equal(error, "mutation response lost");
});

test("closed lifecycles cannot start a late mutation-recovery GET", async () => {
  const loader = ui.createReviewLoader<string>();
  let requests = 0;
  const values: string[] = [];
  const handlers = { success: (value: string) => { values.push(value); }, failure: () => assert.fail("unexpected failure") };
  assert.equal(typeof loader.pause, "function", "cleanup must prevent new reads as well as old settlements");
  loader.pause();
  await loader.run(async () => { requests++; return "late recovery"; }, handlers);
  assert.equal(requests, 0);
  loader.resume();
  await loader.run(async () => { requests++; return "reopened"; }, handlers);
  assert.equal(requests, 1);
  assert.deepEqual(values, ["reopened"]);
});

test("poll and focus ticks do not supersede an outstanding slow GET", async () => {
  const loader = ui.createReviewLoader<string>();
  const slow = deferred<string>();
  let requests = 0;
  const values: string[] = [];
  const read = () => { requests++; return slow.promise; };
  const handlers = { success: (value: string) => { values.push(value); }, failure: () => assert.fail("unexpected failure") };
  const initial = loader.run(read, handlers);
  // These represent ticks at 5s and 10s while the first request is still pending.
  const poll = loader.run(read, handlers, true);
  const focus = loader.run(read, handlers, true);
  assert.equal(requests, 1);
  slow.resolve("slow snapshot");
  await Promise.all([initial, poll, focus]);
  assert.deepEqual(values, ["slow snapshot"]);
  await loader.run(async () => "next poll", handlers, true);
  assert.deepEqual(values, ["slow snapshot", "next poll"]);
});
