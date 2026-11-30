import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-git-test-"));
process.env.AXERCISE_DATA_DIR = path.join(home, "data");
const { openProject } = await import("../src/server/code-project");
const { updateConfig } = await import("../src/server/store");
const { gitStatus, gitHistory, gitDetail, gitCompare, gitDiff, mutateGit } = await import("../src/server/code-git");
const { GET, POST } = await import("../src/app/api/code/git/route");
type Project = ReturnType<typeof openProject>;
const cli = (p: Project, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=.git/test-no-hooks", ...args], { cwd: p.directory, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_DIR: undefined } }).trim();
const write = (p: Project, file: string, content: string) => { const target = path.join(p.directory, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
const act = async (p: Project, value: object) => mutateGit({ project: p.id, expected: (await gitStatus(p)).revision, ...value });
async function repo() {
  const directory = fs.mkdtempSync(path.join(home, "repo-")), p = openProject(directory);
  await act(p, { action: "init", branch: "main" });
  cli(p, "config", "core.autocrlf", "false");
  cli(p, "config", "user.name", "Fixture"); cli(p, "config", "user.email", "fixture@example.invalid"); cli(p, "config", "commit.gpgsign", "false"); cli(p, "config", "core.hooksPath", ".git/test-no-hooks");
  write(p, ".gitignore", "ignored.txt\n.env\n.axercise/\n"); write(p, "src/เรียน [1].ts", "export const version = 'first';\r\n");
  write(p, "README.md", "first\n"); cli(p, "add", "--all"); cli(p, "commit", "-m", "First version");
  return p;
}
after(() => { const resolved = path.resolve(home); assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith("axercise-git-test-")); fs.rmSync(resolved, { recursive: true, force: true }); });

test("status, literal Unicode paths, staged/worktree diffs, commits and history retain exact contents", async () => {
  const p = await repo(), first = cli(p, "rev-parse", "HEAD");
  write(p, "src/เรียน [1].ts", "export const version = 'staged';\r\n");
  await act(p, { action: "stage", paths: ["src/เรียน [1].ts"] });
  write(p, "src/เรียน [1].ts", "export const version = 'working';\r\n");
  assert.equal((await gitStatus(p)).files[0].index, "M");
  assert.match((await gitDiff(p, "src/เรียน [1].ts", "staged")).after, /staged/);
  assert.match((await gitDiff(p, "src/เรียน [1].ts", "worktree")).before, /staged/);
  await act(p, { action: "stage", paths: ["src/เรียน [1].ts"] });
  await act(p, { action: "commit", message: "Second version\n\nExplain why" });
  const history = await gitHistory(p, 0);
  assert.equal(history.length, 2); assert.equal(history[0].subject, "Second version"); assert.equal(history[1].id, first);
  const detail = await gitDetail(p, history[0].id); assert.equal(detail.files[0].path, "src/เรียน [1].ts");
  const diff = await gitDiff(p, detail.files[0].path, "commit", history[0].id);
  assert.equal(diff.before, "export const version = 'first';\r\n"); assert.match(diff.after, /working/);
  fs.renameSync(path.join(p.directory, "src/เรียน [1].ts"), path.join(p.directory, "src/renamed.ts"));
  await act(p, { action: "stage", paths: ["src/เรียน [1].ts", "src/renamed.ts"] });
  const renamed = (await gitStatus(p)).files[0]; assert.equal(renamed.oldPath, "src/เรียน [1].ts");
  assert.equal((await gitDiff(p, "src/renamed.ts", "staged")).before, diff.after);
});

test("restoring a full commit saves HEAD, staged/unstaged/untracked work, and recovers it without changing the original branch", async () => {
  const p = await repo(), first = cli(p, "rev-parse", "HEAD");
  write(p, "README.md", "latest committed\n"); write(p, "new.ts", "new committed\n"); cli(p, "add", "--all"); cli(p, "commit", "-m", "Latest version");
  const latest = cli(p, "rev-parse", "HEAD");
  write(p, "README.md", "staged work\n"); cli(p, "add", "README.md");
  write(p, "src/เรียน [1].ts", "unstaged work\n"); write(p, "untracked.ts", "keep new file\n"); write(p, "ignored.txt", "local settings\n");
  const result = await act(p, { action: "restore", commit: first });
  assert.equal(result!.state.head, first); assert.match(result!.state.branch, /^restore\//);
  assert.equal(fs.readFileSync(path.join(p.directory, "README.md"), "utf8"), "first\n");
  assert.equal(fs.existsSync(path.join(p.directory, "new.ts")), false); assert.equal(fs.existsSync(path.join(p.directory, "untracked.ts")), false);
  assert.equal(fs.readFileSync(path.join(p.directory, "ignored.txt"), "utf8"), "local settings\n");
  assert.equal(cli(p, "rev-parse", "main"), latest);
  const backup = result!.state.backups[0]; assert.equal(backup.head, latest); assert.ok(backup.stash);
  const restored = await act(p, { action: "backup-apply", backup: backup.id });
  assert.equal(restored!.state.branch, backup.branch); assert.equal(restored!.state.head, latest);
  assert.equal(fs.readFileSync(path.join(p.directory, "README.md"), "utf8"), "staged work\n");
  assert.equal(fs.readFileSync(path.join(p.directory, "src/เรียน [1].ts"), "utf8"), "unstaged work\n");
  assert.equal(fs.readFileSync(path.join(p.directory, "untracked.ts"), "utf8"), "keep new file\n");
  assert.equal(restored!.state.files.find(row => row.path === "README.md")!.index, "M"); assert.ok(restored!.state.stashes.some(row => row.id === backup.stash));
});

test("branch switching, safe deletion, stash and merge conflicts preserve work and can abort the merge", async () => {
  const p = await repo();
  await act(p, { action: "branch-create", branch: "feature/one" });
  write(p, "README.md", "feature\n");
  await assert.rejects(act(p, { action: "branch-switch", branch: "main" }), /Stash/);
  const stashed = await act(p, { action: "stash" }); assert.equal(stashed!.state.files.length, 0);
  await act(p, { action: "stash-apply", stash: stashed!.state.stashes[0].id });
  cli(p, "add", "README.md"); cli(p, "commit", "-m", "Feature edit");
  await act(p, { action: "branch-switch", branch: "main" });
  write(p, "README.md", "main changed\n"); cli(p, "add", "README.md"); cli(p, "commit", "-m", "Main edit");
  const before = cli(p, "rev-parse", "HEAD");
  await assert.rejects(act(p, { action: "merge", branch: "feature/one" }), /Conflict/);
  const conflict = await gitStatus(p); assert.equal(conflict.merge, true); assert.ok(conflict.files.some(row => row.conflict));
  assert.match((await gitDiff(p, "README.md", "worktree")).after, /<<<<<<</);
  await act(p, { action: "merge-abort" }); assert.equal(cli(p, "rev-parse", "HEAD"), before);
  await assert.rejects(act(p, { action: "branch-delete", branch: "feature/one" }));
  await assert.rejects(act(p, { action: "branch-delete", branch: "main" }));
  await act(p, { action: "branch-create", branch: "temporary" }); await act(p, { action: "branch-switch", branch: "main" });
  await act(p, { action: "branch-delete", branch: "temporary" });
});

test("stale snapshots, project subfolders, command injection and ignored-file collisions cannot overwrite files", async () => {
  const p = await repo(), first = cli(p, "rev-parse", "HEAD"), expected = (await gitStatus(p)).revision;
  write(p, "README.md", "changed externally\n");
  await assert.rejects(mutateGit({ project: p.id, expected, action: "restore", commit: first }), /เปลี่ยนแล้ว/);
  await assert.rejects(act(p, { action: "branch-create", branch: "--help;whoami" }));
  await assert.rejects(act(p, { action: "stage", paths: ["../outside"] }));
  const sub = openProject(path.join(p.directory, "src")); assert.equal((await gitStatus(sub)).needsRoot, true);
  await assert.rejects(act(sub, { action: "stash" }), /ราก/);
  cli(p, "checkout", "--", "README.md");
  write(p, "collision.txt", "old tracked\n"); cli(p, "add", "collision.txt"); cli(p, "commit", "-m", "Track collision"); const target = cli(p, "rev-parse", "HEAD");
  cli(p, "rm", "collision.txt"); write(p, ".gitignore", "ignored.txt\ncollision.txt\n.env\n.axercise/\n"); cli(p, "add", ".gitignore"); cli(p, "commit", "-m", "Ignore collision");
  write(p, "collision.txt", "private ignored content\n");
  await assert.rejects(act(p, { action: "restore", commit: target }));
  assert.equal(fs.readFileSync(path.join(p.directory, "collision.txt"), "utf8"), "private ignored content\n");
});

test("credential checks block staging, commit and pushing secrets even if a later commit removed them", async () => {
  const p = await repo(), secret = "fixture-credential-kept-private-42";
  updateConfig(c => { c.aiProviders = { gemini: { apiKey: secret } }; });
  write(p, "settings.ts", `export const key = '${secret}';\n`);
  await assert.rejects(act(p, { action: "stage", paths: ["settings.ts"] }), error => error instanceof Error && !error.message.includes(secret) && /ข้อมูลลับ/.test(error.message));
  cli(p, "add", "settings.ts"); await assert.rejects(act(p, { action: "commit", message: "Unsafe" }), /ข้อมูลลับ/);
  cli(p, "commit", "-m", "Historical secret fixture"); write(p, "settings.ts", "export const key = '';\n"); cli(p, "add", "settings.ts"); cli(p, "commit", "-m", "Remove fixture");
  const bare = path.join(home, "secret-remote.git"); execFileSync("git", ["init", "--bare", bare], { stdio: "ignore", windowsHide: true }); cli(p, "remote", "add", "origin", bare);
  await assert.rejects(act(p, { action: "push", remote: "origin" }), /ข้อมูลลับ/);
  updateConfig(c => { c.aiProviders = {}; });
});

test("fetch, fast-forward pull and push use the existing Git remote and never require real network accounts", async () => {
  const p = await repo(), bare = path.join(home, "remote.git");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", bare], { stdio: "ignore", windowsHide: true }); cli(p, "remote", "add", "origin", bare);
  await act(p, { action: "push", remote: "origin" }); assert.match(cli(p, "rev-parse", "--abbrev-ref", "@{upstream}"), /origin\/main/);
  const clone = path.join(home, "collaborator"); execFileSync("git", ["clone", bare, clone], { stdio: "ignore", windowsHide: true }); const other = { ...p, directory: clone };
  cli(other, "config", "user.name", "Other"); cli(other, "config", "user.email", "other@example.invalid"); write(other, "README.md", "remote update\n"); cli(other, "add", "README.md"); cli(other, "commit", "-m", "Remote update"); cli(other, "push");
  await act(p, { action: "fetch", remote: "origin" }); assert.equal((await gitStatus(p)).behind, 1);
  await act(p, { action: "pull", remote: "origin" }); assert.equal(fs.readFileSync(path.join(p.directory, "README.md"), "utf8"), "remote update\n");
});

test("Git APIs enforce local origins, registered projects and independent Git environments", async () => {
  const p = await repo(), expected = (await gitStatus(p)).revision;
  const request = (payload: object, headers = { host: "localhost", "x-axercise-client": "workspace" }) => new Request("http://localhost/api/code/git", { method: "POST", headers, body: JSON.stringify(payload) });
  assert.equal((await POST(request({ project: p.id, expected, action: "branch-create", branch: "bad" }, { host: "foreign.example", "x-axercise-client": "workspace" }))).status, 403);
  assert.equal((await GET(new Request(`http://localhost/api/code/git?project=${p.id}`, { headers: { host: "localhost" } }))).status, 403);
  assert.equal((await POST(request({ project: p.id, expected, action: "shell", command: "whoami" }))).status, 400);
  const previous = process.env.GIT_DIR;
  try { process.env.GIT_DIR = path.join(home, "foreign-dir"); assert.equal((await gitStatus(p)).branch, "main"); }
  finally { if (previous === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = previous; }
});

test("a fresh repository can set an identity, unstage without losing edits and create a work branch before its first commit", async () => {
  const p = openProject(fs.mkdtempSync(path.join(home, "fresh-")));
  await act(p, { action: "init", branch: "main" });
  cli(p, "config", "core.autocrlf", "false"); cli(p, "config", "commit.gpgsign", "false"); cli(p, "config", "core.hooksPath", ".git/test-no-hooks");
  await act(p, { action: "identity", name: "New User", email: "new@example.invalid" });
  assert.equal((await gitStatus(p)).identity.name, "New User");
  write(p, "--literal [1].ts", "first\n"); await act(p, { action: "stage", paths: ["--literal [1].ts"] });
  write(p, "--literal [1].ts", "edited after staging\n"); await act(p, { action: "unstage", paths: ["--literal [1].ts"] });
  assert.equal(fs.readFileSync(path.join(p.directory, "--literal [1].ts"), "utf8"), "edited after staging\n");
  await act(p, { action: "branch-create", branch: "test" });
  await act(p, { action: "stage", paths: ["--literal [1].ts"] }); await act(p, { action: "commit", message: "First reviewed work" });
  assert.equal((await gitStatus(p)).branch, "test"); assert.equal((await gitHistory(p, 0)).length, 1);
});

test("branch review compares all incoming commits from the shared base without including work unique to the current branch", async () => {
  const p = await repo(), base = cli(p, "rev-parse", "HEAD");
  await act(p, { action: "branch-create", branch: "feature/review" });
  write(p, "feature.ts", "export const feature = 1;\n"); cli(p, "add", "feature.ts"); cli(p, "commit", "-m", "First feature commit");
  write(p, "second.ts", "export const second = 2;\n"); cli(p, "add", "second.ts"); cli(p, "commit", "-m", "Second feature commit");
  await act(p, { action: "branch-switch", branch: "main" });
  write(p, "main-only.ts", "keep on main\n"); cli(p, "add", "main-only.ts"); cli(p, "commit", "-m", "Independent main work");
  const comparison = await gitCompare(p, "feature/review");
  assert.equal(comparison.base, base); assert.deepEqual(comparison.files.map(row => row.path).sort(), ["feature.ts", "second.ts"]);
  const preview = await gitDiff(p, "feature.ts", "compare", comparison.commit.id, comparison.base);
  assert.equal(preview.before, ""); assert.equal(preview.after, "export const feature = 1;\n");
  assert.equal(fs.existsSync(path.join(p.directory, "feature.ts")), false);
});
