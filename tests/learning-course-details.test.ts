import test, { beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-course-details-test-"));
process.env.AXERCISE_DATA_DIR = directory;

const store = await import("../src/server/store");
const learning = await import("../src/server/learning-store");
const details = await import("../src/server/learning-course-details");
const backup = await import("../src/server/learning-backup");
const learningRoute = await import("../src/app/api/learning/route");
const toolsRoute = await import("../src/app/api/tools/route");

beforeEach(() => {
  store.atomicJSON(path.join(learning.LEARNING, "catalog.json"), learning.emptyLearning());
});

after(() => {
  const target = path.resolve(directory);
  assert.ok(target.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(target).startsWith("axercise-course-details-test-"));
  fs.rmSync(target, { recursive: true, force: true });
});

function createCourses() {
  const term = learning.saveLearningRecord("terms", { title: "เทอม 1", year: "2569" });
  const oop = learning.saveLearningRecord("courses", {
    termId: term.id,
    code: "06066001",
    title: "Object Oriented Programming (OOP)",
    description: "พื้นฐาน OOP ด้วย Java",
  });
  const digital = learning.saveLearningRecord("courses", {
    termId: term.id,
    code: "06066002",
    title: "Digital Citizen",
    description: "พลเมืองดิจิทัล",
  });
  return { term, oop, digital };
}

function localReq(url: string, data: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST",
    headers: {
      host: "127.0.0.1:3210",
      origin: "http://127.0.0.1:3210",
      "content-type": "application/json",
      "x-axercise-client": "workspace",
      ...headers,
    },
    body: JSON.stringify(data),
  });
}

test("courses default extraDetails to empty string, persist edits via /api/learning, and survive backup/restore", async () => {
  const { oop } = createCourses();
  assert.equal(oop.extraDetails, "");

  const res = await learningRoute.POST(
    localReq("http://127.0.0.1:3210/api/learning", {
      kind: "courses",
      id: oop.id,
      revision: oop.revision,
      data: { ...oop, extraDetails: "เช็กชื่อก่อน 09:15 น.\nกลุ่มโปรเจกต์ 3 คน" },
    }),
  );
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.extraDetails, "เช็กชื่อก่อน 09:15 น.\nกลุ่มโปรเจกต์ 3 คน");
  assert.equal(saved.revision, oop.revision + 1);

  const zip = backup.exportLearning(oop.id);
  store.atomicJSON(path.join(learning.LEARNING, "catalog.json"), learning.emptyLearning());
  const preview = backup.previewRestore(zip);
  backup.applyRestore(preview.stageId, "backup");
  assert.equal(learning.record(learning.readLearning(), "courses", oop.id).extraDetails, "เช็กชื่อก่อน 09:15 น.\nกลุ่มโปรเจกต์ 3 คน");
});

test("manageCourseExtraDetails resolves by ID, code, or partial title and safely appends, reads, and replaces", () => {
  const { oop, digital } = createCourses();

  // Append by partial name ("OOP") with heading
  const first = details.manageCourseExtraDetails({
    course: "OOP",
    heading: "กติกาเข้าเรียน",
    text: "เช็กชื่อผ่านระบบก่อนเข้าห้อง 10 นาที",
  });
  assert.equal(first.courseId, oop.id);
  assert.equal(first.mode, "append");
  assert.equal(first.extraDetails, "[กติกาเข้าเรียน]\nเช็กชื่อผ่านระบบก่อนเข้าห้อง 10 นาที");
  assert.equal(first.url, `http://127.0.0.1:3210/learning?course=${oop.id}`);

  // Second append by course code preserves previous content
  const second = details.manageCourseExtraDetails({
    course: "06066001",
    text: "ส่ง Lab ภายในวันศุกร์ 23:59",
  });
  assert.equal(second.revision, first.revision + 1);
  assert.equal(second.extraDetails, "[กติกาเข้าเรียน]\nเช็กชื่อผ่านระบบก่อนเข้าห้อง 10 นาที\n\nส่ง Lab ภายในวันศุกร์ 23:59");

  // Read mode by ID does not mutate revision
  const readBack = details.manageCourseExtraDetails({ course: oop.id });
  assert.equal(readBack.mode, "read");
  assert.equal(readBack.revision, second.revision);
  assert.equal(readBack.extraDetails, second.extraDetails);

  // Replace mode overwrites cleanly
  const replaced = details.manageCourseExtraDetails({
    course: oop.id,
    mode: "replace",
    text: "อัปเดตใหม่: สอบ Lab สัปดาห์ที่ 8",
  });
  assert.equal(replaced.mode, "replace");
  assert.equal(replaced.extraDetails, "อัปเดตใหม่: สอบ Lab สัปดาห์ที่ 8");

  // Unrelated course remains untouched
  assert.equal(learning.record(learning.readLearning(), "courses", digital.id).extraDetails, "");
});

test("manageCourseExtraDetails reports helpful errors for missing, ambiguous, empty, or oversized inputs", () => {
  const { term } = createCourses();
  learning.saveLearningRecord("courses", { termId: term.id, code: "06066003", title: "Digital Design" });

  // Ambiguous partial query ("Digital" matches Digital Citizen & Digital Design)
  assert.throws(
    () => details.manageCourseExtraDetails({ course: "Digital", text: "note" }),
    (err: unknown) => err instanceof Error && /พบหลายวิชา/.test(err.message),
  );

  // Unknown course returns active course list hint
  assert.throws(
    () => details.manageCourseExtraDetails({ course: "Physics 999", text: "note" }),
    (err: unknown) => err instanceof Error && /ไม่พบรายวิชา/.test(err.message) && err.message.includes("06066001"),
  );

  // Empty append text rejected
  assert.throws(
    () => details.manageCourseExtraDetails({ course: "OOP", mode: "append", text: "   " }),
    (err: unknown) => err instanceof Error && /กรุณาระบุข้อความ/.test(err.message),
  );

  // Oversized content rejected
  assert.throws(
    () => details.manageCourseExtraDetails({ course: "OOP", mode: "replace", text: "ก".repeat(50001) }),
  );
});

test("/api/tools and workspace-mcp expose learning_course_details across all agents with universal flat schema", async () => {
  const { digital } = createCourses();
  const token = store.config().serviceToken;

  // Unauthorized request denied
  const denied = await toolsRoute.POST(
    localReq("http://127.0.0.1:3210/api/tools", {
      action: "learning_course_details",
      agent: "hermes",
      args: { course: "Digital Citizen", text: "unauthorized" },
    }),
  );
  assert.equal(denied.status, 401);

  // Authorized calls succeed across all 3 agents and preserve cumulative notes
  for (const [index, agent] of (["hermes", "secretary", "developer"] as const).entries()) {
    const res = await toolsRoute.POST(
      localReq(
        "http://127.0.0.1:3210/api/tools",
        {
          action: "learning_course_details",
          agent,
          args: { course: "Digital Citizen", text: `บันทึกจาก ${agent} #${index + 1}` },
        },
        { authorization: `Bearer ${token}` },
      ),
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.courseId, digital.id);
    assert.ok(body.extraDetails.includes(`บันทึกจาก ${agent} #${index + 1}`));
  }

  const finalText = learning.record(learning.readLearning(), "courses", digital.id).extraDetails;
  assert.ok(finalText.includes("บันทึกจาก hermes #1"));
  assert.ok(finalText.includes("บันทึกจาก secretary #2"));
  assert.ok(finalText.includes("บันทึกจาก developer #3"));

  // MCP tools/list exposes learning_course_details with flat primitive schema compatible with all model providers
  for (const role of ["hermes", "secretary", "developer"]) {
    const input = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ].join("\n") + "\n";
    const r = spawnSync(process.execPath, ["scripts/workspace-mcp.mjs"], {
      input,
      encoding: "utf8",
      env: { ...process.env, AXERCISE_AGENT: role, AXERCISE_SERVICE_TOKEN: "DO_NOT_LEAK" },
      windowsHide: true,
    });
    assert.equal(r.status, 0);
    const responses = r.stdout.trim().split("\n").map(line => JSON.parse(line));
    const list = responses.find((item: { id: number }) => item.id === 2).result.tools;
    const tool = list.find((item: { name: string }) => item.name === "learning_course_details");
    assert.ok(tool, `learning_course_details missing for ${role}`);
    assert.deepEqual(tool.inputSchema.required, ["course"]);
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["course", "heading", "mode", "text"]);
    for (const prop of Object.values(tool.inputSchema.properties) as { type?: string }[]) {
      assert.equal(prop.type, "string");
    }
  }
});
