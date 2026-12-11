import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-agent-files-"));
const dataDir = path.join(fixture, "data");
const profilesDir = path.join(fixture, "hermes-profiles");
process.env.AXERCISE_DATA_DIR = dataDir;
process.env.AXERCISE_HERMES_PROFILES_DIR = profilesDir;

const {
  readAgentProfileBundle,
  saveAgentProfileFile,
  linkAgentHermesProfile,
  ProfileRevisionConflictError,
} = await import("../src/server/agent-files.ts");
const { countProfileEntries, detectRemovedAxerciseSections } = await import("../src/lib/agent-files.ts");
const { AppError } = await import("../src/server/http.ts");
const { ensureHermesProfileLink, inspectHermesProfileLink } = await import("../bin/hermes-profile-links.mjs");

test("agent profile files read, save, count entries, and enforce validation", () => {
  const initial = readAgentProfileBundle("hermes");
  assert.equal(initial.agent, "hermes");
  assert.equal(initial.files.soul.exists, false);
  assert.equal(initial.files.memory.recommendedLimit, 2200);
  assert.equal(initial.files.user.recommendedLimit, 1375);

  // Reject empty SOUL.md and NUL bytes
  assert.throws(
    () => saveAgentProfileFile({ agent: "hermes", kind: "soul", content: "   \n  " }),
    (err: unknown) => err instanceof AppError && err.status === 400,
  );
  assert.throws(
    () => saveAgentProfileFile({ agent: "hermes", kind: "memory", content: "bad\0text" }),
    (err: unknown) => err instanceof AppError && err.status === 400,
  );

  // Save SOUL.md and detect removed Axercise headings
  const soul1 = saveAgentProfileFile({
    agent: "hermes",
    kind: "soul",
    content: "You are Hermes.\n\n## Axercise Learning\nUse learning tools.\n\n## Axercise Saved Library\nUse library tools.",
  });
  assert.equal(soul1.file.exists, true);
  assert.equal(soul1.file.entryCount, 2);
  assert.deepEqual(soul1.removedAxerciseSections, []);

  const soul2 = saveAgentProfileFile({
    agent: "hermes",
    kind: "soul",
    content: "You are Hermes custom.\n\n## Axercise Learning\nUse learning tools.",
    expectedRevision: soul1.file.revision,
  });
  assert.deepEqual(soul2.removedAxerciseSections, ["## Axercise Saved Library"]);
  assert.deepEqual(
    detectRemovedAxerciseSections("## Axercise A\nx\n## Axercise B\ny", "## Axercise A\nx"),
    ["## Axercise B"],
  );

  // Save MEMORY.md with § entries and check count
  const mem1 = saveAgentProfileFile({
    agent: "hermes",
    kind: "memory",
    content: "Fact 1\n§\nFact 2\n§\nFact 3",
  });
  assert.equal(mem1.file.entryCount, 3);
  assert.equal(countProfileEntries("memory", mem1.file.content), 3);

  // Optimistic concurrency rejects stale revision unless forced
  assert.throws(
    () => saveAgentProfileFile({
      agent: "hermes",
      kind: "memory",
      content: "Stale write",
      expectedRevision: "0000000000000000",
    }),
    (err: unknown) => err instanceof ProfileRevisionConflictError && err.status === 409,
  );

  const forced = saveAgentProfileFile({
    agent: "hermes",
    kind: "memory",
    content: "Forced write",
    expectedRevision: "0000000000000000",
    force: true,
  });
  assert.equal(forced.file.content, "Forced write\n");
});

test("Hermes profile junction links bidirectionally without overwriting real directories", () => {
  const linked = linkAgentHermesProfile("hermes");
  assert.equal(linked.hermesLink.linked, true);
  assert.equal(linked.hermesLink.profileName, "axercise-hermes");
  assert.ok(linked.hermesLink.linkPath);

  // Edit via linked Hermes profile path -> visible in Axercise bundle
  const hermesSideSoul = path.join(linked.hermesLink.linkPath!, "SOUL.md");
  const hermesSideMemory = path.join(linked.hermesLink.linkPath!, "memories", "MEMORY.md");
  fs.writeFileSync(hermesSideSoul, "Edited from Hermes Desktop!\n", "utf8");
  fs.writeFileSync(hermesSideMemory, "From Hermes side\n§\nSecond entry\n", "utf8");

  const reloaded = readAgentProfileBundle("hermes");
  assert.equal(reloaded.files.soul.content, "Edited from Hermes Desktop!\n");
  assert.equal(reloaded.files.memory.entryCount, 2);

  // Edit via Axercise service -> immediately visible from Hermes profile path
  saveAgentProfileFile({
    agent: "hermes",
    kind: "soul",
    content: "Edited from Axercise UI!",
    expectedRevision: reloaded.files.soul.revision,
  });
  assert.equal(fs.readFileSync(hermesSideSoul, "utf8"), "Edited from Axercise UI!\n");

  // Conflicting non-link real directory must never be overwritten
  const conflictDir = path.join(profilesDir, "axercise-secretary");
  fs.mkdirSync(conflictDir, { recursive: true });
  fs.writeFileSync(path.join(conflictDir, "keep.txt"), "safe", "utf8");

  const status = ensureHermesProfileLink("secretary", { dataDir, profilesRoot: profilesDir });
  assert.equal(status.linked, false);
  assert.equal(status.conflict, true);
  assert.equal(fs.readFileSync(path.join(conflictDir, "keep.txt"), "utf8"), "safe");

  const inspected = inspectHermesProfileLink("secretary", { dataDir, profilesRoot: profilesDir });
  assert.equal(inspected.conflict, true);
});

test("MCP exposes agent_profile_read and agent_profile_save for all agents", () => {
  for (const role of ["hermes", "secretary", "developer"]) {
    const input = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ].join("\n") + "\n";
    const result = spawnSync(process.execPath, ["scripts/workspace-mcp.mjs"], {
      input,
      encoding: "utf8",
      env: { ...process.env, AXERCISE_AGENT: role, AXERCISE_SERVICE_TOKEN: "TEST_SECRET_VALUE" },
      windowsHide: true,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.includes("TEST_SECRET_VALUE"), false);
    const responses = result.stdout.trim().split("\n").map(line => JSON.parse(line));
    const tools = responses.find(item => item.id === 2).result.tools;
    assert.equal(tools.some((t: { name: string }) => t.name === "agent_profile_read"), true);
    assert.equal(tools.some((t: { name: string }) => t.name === "agent_profile_save"), true);
  }
});

test.after(() => {
  // Unlink junctions first on Windows before removing temp tree
  for (const name of ["axercise-hermes", "axercise-secretary", "axercise-developer"]) {
    const p = path.join(profilesDir, name);
    try {
      if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
    } catch {}
  }
  fs.rmSync(fixture, { recursive: true, force: true });
});
