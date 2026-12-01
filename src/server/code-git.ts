import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { z } from "zod";
import { AppError } from "./http";
import { DATA, ROOT, atomicJSON, config } from "./store";
import { allowedName, codeFileLimit, projectById, readCodeFile, resolveEntry } from "./code-project";
import type { CodeProject } from "../lib/code-project";
import type { GitBackup, GitCommit, GitDetail, GitDiff, GitFile, GitStatus } from "../lib/code-git";

class GitFailure extends Error { constructor(public code: number | string, public detail: string) { super("Git command failed"); } }
const locks = new Set<string>();
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ref = z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).refine(v => !v.includes("..") && !v.includes("//") && !v.endsWith("/") && !v.endsWith(".lock"));
const filePath = z.string().min(1).max(1024);
const common = { project: z.uuid(), expected: z.string().regex(/^[a-f0-9]{64}$/) };
export const gitAction = z.discriminatedUnion("action", [
  z.object({ ...common, action: z.literal("init"), branch: ref }),
  z.object({ ...common, action: z.enum(["stage", "unstage"]), paths: z.array(filePath).min(1).max(1000) }),
  z.object({ ...common, action: z.literal("commit"), message: z.string().trim().min(1).max(5000) }),
  z.object({ ...common, action: z.enum(["branch-create", "branch-switch", "branch-delete", "merge"]), branch: ref }),
  z.object({ ...common, action: z.literal("restore"), commit: sha }),
  z.object({ ...common, action: z.literal("backup-apply"), backup: z.uuid() }),
  z.object({ ...common, action: z.literal("stash") }),
  z.object({ ...common, action: z.literal("stash-apply"), stash: sha }),
  z.object({ ...common, action: z.enum(["fetch", "pull", "push"]), remote: ref }),
  z.object({ ...common, action: z.literal("merge-abort") }),
  z.object({ ...common, action: z.literal("identity"), name: z.string().trim().min(1).max(100), email: z.email().max(200) }),
  z.object({ ...common, action: z.literal("remote"), name: ref, url: z.string().trim().min(1).max(1000) }),
]);

function git(project: CodeProject, args: string[], maxBuffer = 16 * 1024 * 1024, input = ""): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    // Stash runs internal Git pathspec commands. Forcing literal pathspecs
    // globally prevents its untracked-file cleanup; apply it only to the
    // commands where this API supplies explicit file paths.
    const literal = ["add", "restore", "rm", "ls-files", "ls-tree", "diff", "diff-tree"].includes(args[0]);
    const child = execFile("git", [...(literal ? ["--literal-pathspecs"] : []), "-c", "core.quotepath=false", "-c", "submodule.recurse=false", ...args], {
      cwd: project.directory, windowsHide: true, timeout: 60000, maxBuffer, encoding: "buffer",
      env: { ...inherited, NODE_ENV: process.env.NODE_ENV, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GIT_SSH_COMMAND: "ssh -o BatchMode=yes", GIT_OPTIONAL_LOCKS: "0" },
    }, (error, out, err) => error ? reject(new GitFailure((error as NodeJS.ErrnoException & { code?: number }).code || 1, String(err) + "\n" + String(out))) : resolve(out));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
const text = async (p: CodeProject, args: string[]) => (await git(p, args)).toString("utf8").replace(/\r?\n$/, "");
async function optional(p: CodeProject, args: string[]) { try { return await text(p, args); } catch { return ""; } }
export function allowedGitPath(value: string) { return !!value && value.split("/").every(name => name !== "." && name !== ".." && allowedName(name)); }
function requirePath(value: string) { if (!allowedGitPath(value)) throw new AppError("ไฟล์นี้เป็นข้อมูลส่วนตัวหรืออยู่นอกขอบเขต Code", 403); }
function parseStatus(raw: string): GitFile[] {
  const parts = raw.split("\0"), files: GitFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const row = parts[i]; if (!row) continue;
    const index = row[0], worktree = row[1], name = row.slice(3);
    const oldPath = /[RC]/.test(index + worktree) ? parts[++i] : undefined;
    files.push({ path: name, oldPath, index, worktree, conflict: /U/.test(index + worktree) || ["AA", "DD"].includes(index + worktree), allowed: allowedGitPath(name) && (!oldPath || allowedGitPath(oldPath)) });
  }
  return files;
}
function commits(raw: string): GitCommit[] {
  const values = raw.split("\0"), result: GitCommit[] = [];
  for (let i = 0; i + 5 < values.length; i += 6) if (sha.safeParse(values[i]).success) result.push({ id: values[i], parents: values[i + 1].split(" ").filter(Boolean), author: values[i + 2], date: values[i + 3], subject: values[i + 4], refs: values[i + 5] });
  return result;
}
const format = "%H%x00%P%x00%an%x00%aI%x00%s%x00%D";
const backupDirectory = (p: CodeProject) => path.join(DATA, "code", "git-backups", p.id);
function backups(p: CodeProject): GitBackup[] {
  const dir = backupDirectory(p);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => z.uuid().safeParse(name.replace(/\.json$/, "")).success).flatMap(name => { try { return [JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as GitBackup]; } catch { return []; } }).sort((a, b) => b.at - a.at).slice(0, 30);
}
function remoteInfo(value: string) {
  const ssh = /^git@([^:]+):(.+)$/.exec(value);
  try {
    const url = new URL(ssh ? `https://${ssh[1]}/${ssh[2]}` : value);
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
    const github = url.hostname === "github.com" && /^\/[\w.-]+\/[\w.-]+(?:\.git)?\/?$/.test(url.pathname) ? `https://github.com${url.pathname.replace(/\.git\/?$/, "").replace(/\/$/, "")}` : "";
    return { url: url.href, github };
  } catch { return { url: "Local / custom remote", github: "" }; }
}
async function state(p: CodeProject): Promise<GitStatus> {
  let root = "";
  try { root = await text(p, ["rev-parse", "--show-toplevel"]); }
  catch (error) { if (error instanceof GitFailure && error.code === "ENOENT") throw new AppError("ติดตั้ง Git for Windows แล้วเปิด Axercise ใหม่", 409); }
  // This is a user-selected runtime repository, not a build dependency.
  const empty: GitStatus = { repository: !!root, root, needsRoot: !!root && path.relative(p.directory, fs.realpathSync(/* turbopackIgnore: true */ root)) !== "", revision: "", head: "", branch: "", files: [], branches: [], stashes: [], backups: backups(p), remotes: [], ahead: 0, behind: 0, merge: false, identity: { name: "", email: "" } };
  if (!root || empty.needsRoot) { empty.revision = createHash("sha256").update(JSON.stringify([p.id, root])).digest("hex"); return empty; }
  const [head, branch, raw, branches, stash, remotes, name, email, merge] = await Promise.all([
    optional(p, ["rev-parse", "--verify", "HEAD"]), optional(p, ["symbolic-ref", "--short", "HEAD"]), text(p, ["status", "--porcelain=v1", "-z", "-uall"]),
    text(p, ["for-each-ref", "--format=%(refname:short)%00%(objectname)%00%(upstream:short)%00", "refs/heads"]), optional(p, ["stash", "list", "-z", "--format=%H%x00%gs"]), text(p, ["remote"]),
    optional(p, ["config", "user.name"]), optional(p, ["config", "user.email"]), optional(p, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]),
  ]);
  const files = parseStatus(raw), signature = createHash("sha256").update(head).update(branch).update(raw);
  signature.update(await git(p, ["diff", "--no-ext-diff", "--no-textconv", "--binary"]));
  signature.update(await git(p, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--binary"]));
  for (const file of files.filter(row => row.index === "?")) {
    if (!file.allowed) continue;
    try { const target = resolveEntry(p, file.path), stat = fs.statSync(target); if (stat.isFile() && stat.nlink === 1 && stat.size <= 2 * 1024 * 1024) signature.update(fs.readFileSync(target)); else signature.update(String(stat.mtimeMs) + stat.size); } catch {}
  }
  const branchRows = branches.split("\n").filter(Boolean).map(row => { const [name, id, upstream] = row.split("\0"); return { name, id, upstream, current: name === branch }; });
  const stashRows = stash.split("\0"), stashes: GitStatus["stashes"] = [];
  for (let i = 0; i + 1 < stashRows.length; i += 2) if (sha.safeParse(stashRows[i]).success) stashes.push({ id: stashRows[i], label: stashRows[i + 1] });
  const remoteRows = await Promise.all(remotes.split("\n").filter(Boolean).map(async remote => ({ name: remote, ...remoteInfo(await text(p, ["remote", "get-url", remote])) })));
  const counts = head ? (await optional(p, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])).split(/\s+/).map(Number) : [];
  return { ...empty, revision: signature.digest("hex"), head, branch, files, branches: branchRows, stashes, remotes: remoteRows, ahead: counts[0] || 0, behind: counts[1] || 0, merge: !!merge, identity: { name, email } };
}
export async function gitStatus(project: CodeProject) { return state(project); }

// A repository lock, not a registration lock: aliases and linked worktrees
// share Git's common directory. Review execution holds this same lock.
export async function acquireGitLock(p: CodeProject) {
  const common = await optional(p, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  let key = fs.realpathSync(/* turbopackIgnore: true */ common || p.directory);
  if (process.platform === "win32") key = key.toLowerCase();
  if (locks.has(key)) throw new AppError("Git กำลังทำงาน รอรายการก่อนหน้าให้เสร็จ", 409);
  locks.add(key);
  return () => { locks.delete(key); };
}
export { git as reviewGit, text as reviewText, optional as reviewOptional, commits as reviewCommits, parseChanged as reviewChanged, configuredSecrets as reviewSecrets };
async function requireRoot(p: CodeProject) { const value = await state(p); if (!value.repository || value.needsRoot) throw new AppError("เปิดโฟลเดอร์รากของ Git repository ก่อนใช้คำสั่งนี้", 409); return value; }
export async function gitHistory(p: CodeProject, skip: number) { const s = await requireRoot(p); return s.head ? commits(await text(p, ["log", "-z", "--branches", "--remotes", "HEAD", "--date-order", "-n", "50", `--skip=${skip}`, `--format=${format}`])) : []; }
async function commitInfo(p: CodeProject, id: string) { sha.parse(id); const row = commits(await text(p, ["show", "-s", "-z", `--format=${format}`, id]))[0]; if (!row) throw new AppError("ไม่พบ Commit นี้", 404); return row; }
export async function gitDetail(p: CodeProject, id: string): Promise<GitDetail> {
  await requireRoot(p); const commit = await commitInfo(p, id);
  const raw = commit.parents.length ? await text(p, ["diff", "--name-status", "-z", "-M", commit.parents[0], id]) : await text(p, ["diff-tree", "--root", "--no-commit-id", "-r", "--name-status", "-z", id]);
  return { commit, files: parseChanged(raw) };
}
function parseChanged(raw: string) {
  const values = raw.split("\0"), files: GitDetail["files"] = [];
  for (let i = 0; i + 1 < values.length; i++) { const status = values[i], first = values[++i]; const renamed = /^[RC]/.test(status); const name = renamed ? values[++i] : first; if (name) files.push({ path: name, oldPath: renamed ? first : undefined, status, allowed: allowedGitPath(name) && allowedGitPath(first) }); }
  return files;
}
export async function gitCompare(p: CodeProject, branch: string): Promise<GitDetail> {
  const s = await requireRoot(p), target = s.branches.find(row => row.name === branch);
  if (!s.head || !target) throw new AppError("เลือก Branch ที่มี Commit เพื่อเปรียบเทียบ", 409);
  const base = await optional(p, ["merge-base", s.head, target.id]);
  if (!sha.safeParse(base).success) throw new AppError("Branch ทั้งสองยังไม่มี Commit ฐานร่วมกัน", 409);
  return { commit: await commitInfo(p, target.id), base, comparison: `${branch} → ${s.branch || "HEAD"}`, files: parseChanged(await text(p, ["diff", "--name-status", "-z", "-M", base, target.id])) };
}
async function blob(p: CodeProject, revision: string, relative: string) {
  requirePath(relative);
  let bytes: Buffer;
  try { bytes = await git(p, ["cat-file", "blob", `${revision}:${relative}`], codeFileLimit + 1); }
  catch (error) { if (error instanceof GitFailure && /does not exist|not exist|not a valid object name|exists on disk/i.test(error.detail)) return ""; throw error; }
  if (bytes.length > codeFileLimit || bytes.includes(0)) throw new AppError("Diff รองรับข้อความ UTF-8 ไม่เกิน 1 MB ต่อไฟล์", 413);
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new AppError("ไฟล์นี้ไม่ใช่ข้อความ UTF-8", 415); }
}
export async function gitDiff(p: CodeProject, relative: string, scope: "worktree" | "staged" | "commit" | "compare", id?: string, base?: string): Promise<GitDiff> {
  const current = await requireRoot(p); requirePath(relative);
  if (scope === "compare") {
    const target = sha.parse(id), from = sha.parse(base);
    await commitInfo(p, target); await commitInfo(p, from);
    const row = parseChanged(await text(p, ["diff", "--name-status", "-z", "-M", from, target])).find(file => file.path === relative);
    if (!row?.allowed) throw new AppError("เลือกไฟล์จากรายการเปรียบเทียบ", 404);
    return { path: relative, before: await blob(p, from, row.oldPath || relative), after: await blob(p, target, relative) };
  }
  if (scope === "commit") {
    const detail = await gitDetail(p, sha.parse(id)), row = detail.files.find(file => file.path === relative);
    if (!row?.allowed) throw new AppError("เลือกไฟล์จากรายการของ Commit", 404);
    return { path: relative, before: detail.commit.parents[0] ? await blob(p, detail.commit.parents[0], row.oldPath || relative) : "", after: await blob(p, detail.commit.id, relative) };
  }
  const row = current.files.find(file => file.path === relative);
  if (!row) throw new AppError("ไฟล์นี้ไม่มีการเปลี่ยนแปลงแล้ว โหลดรายการใหม่", 409);
  const before = scope === "staged" || row.conflict ? current.head ? await blob(p, current.head, row.oldPath || relative) : "" : row.index === "?" ? "" : await blob(p, "", relative);
  let after = "";
  if (scope === "staged") after = await blob(p, "", relative);
  else { try { after = readCodeFile(p, relative).content; } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; } }
  return { path: relative, before, after };
}

function configuredSecrets(minLength = 12) {
  const values = new Set<string>();
  const collect = (value: unknown, trail = "", minimum = minLength) => {
    if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) collect(item, trail + "." + key, minimum);
    else if (typeof value === "string" && value.length >= minimum && /token|secret|api.?key|openrouterkey|gatewaykeys|password|authorization|cookie/i.test(trail)) values.add(value);
  };
  collect(config());
  // Broad environment labels can denote non-credentials; retain their cutoff.
  collect(process.env,"",12);
  for (const agent of ["hermes", "secretary", "developer"]) try { collect(JSON.parse(fs.readFileSync(path.join(DATA, "hermes", agent, "auth.json"), "utf8"))); } catch {}
  return values;
}
function sensitive(bytes: Buffer, secrets: Set<string>) {
  if ([...secrets].some(value => bytes.includes(Buffer.from(value)) || bytes.includes(Buffer.from(value, "utf16le")))) return true;
  return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|or-v1-|ant-api\d+-)?[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|ntn_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/.test(bytes.toString("utf8"));
}
async function inspectObjects(p: CodeProject, rows: { id: string; path: string }[], secrets = configuredSecrets()) {
  if (rows.length > 1500) throw new AppError("รายการใหญ่เกินขอบเขตตรวจข้อมูลลับ ใช้ Git CLI เพื่อตรวจและจัดการชุดนี้", 413);
  if (!rows.length) return;
  for (const row of rows) requirePath(row.path);
  const input = rows.map(row => row.id).join("\n") + "\n";
  const metadata = (await git(p, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], 1024 * 1024, input)).toString("utf8").trim().split("\n");
  let total = 0;
  for (const line of metadata) {
    const [id, type, length] = line.split(" "), size = Number(length);
    if (!sha.safeParse(id).success || type !== "blob" || !Number.isFinite(size)) throw new AppError("ตรวจ Git object ไม่สำเร็จ", 409);
    if (size > 8 * 1024 * 1024 || (total += size) > 64 * 1024 * 1024) throw new AppError("ไฟล์ใหญ่เกินขอบเขตตรวจข้อมูลลับของแผง Git", 413);
  }
  const data = await git(p, ["cat-file", "--batch"], total + rows.length * 200 + 1000, input);
  let cursor = 0;
  for (const row of rows) {
    const newline = data.indexOf(10, cursor), size = Number(data.subarray(cursor, newline).toString("utf8").split(" ")[2]);
    if (newline < 0 || !Number.isFinite(size)) throw new AppError("อ่าน Git object ไม่สำเร็จ", 409);
    if (sensitive(data.subarray(newline + 1, newline + 1 + size), secrets)) throw new AppError(`พบข้อมูลลับใน ${row.path} กรุณานำออกก่อน Commit หรือ Push`, 409);
    cursor = newline + size + 2;
  }
}
async function inspectIndex(p: CodeProject, only?: string[]) {
  const raw = await text(p, ["ls-files", "--stage", "-z", ...(only ? ["--", ...only] : [])]);
  const rows = raw.split("\0").filter(Boolean).map(row => { const [meta, name] = row.split("\t"), [mode, id, stage] = meta.split(" "); if (stage !== "0" || !/^100/.test(mode)) throw new AppError("ตรวจไฟล์ที่ยังมี Conflict หรือเป็น Link/Submodule ใน Git CLI ก่อน", 409); return { id, path: name }; });
  await inspectObjects(p, rows);
}
async function inspectPush(p: CodeProject, remote: string) {
  const objects = await text(p, ["rev-list", "--objects", "HEAD", "--not", `--remotes=${remote}`]);
  const rows = [];
  const named = objects.split("\n").flatMap(line => { const space = line.indexOf(" "); return space < 0 ? [] : [{ id: line.slice(0, space), path: line.slice(space + 1) }]; });
  const types = named.length ? (await git(p, ["cat-file", "--batch-check=%(objecttype)"], 1024 * 1024, named.map(row => row.id).join("\n") + "\n")).toString("utf8").trim().split("\n") : [];
  named.forEach((row, index) => { if (types[index] === "blob") rows.push(row); });
  const head = await text(p, ["ls-tree", "-r", "-z", "HEAD"]);
  for (const row of head.split("\0").filter(Boolean)) { const [meta, name] = row.split("\t"), [mode, type, id] = meta.split(" "); if (type === "blob") rows.push({ id, path: name }); else if (mode === "160000") throw new AppError("ตรวจ Submodule ใน Git CLI ก่อน Push", 409); }
  await inspectObjects(p, [...new Map(rows.map(row => [row.id + ":" + row.path, row])).values()]);
}
export async function inspectReviewHistory(p: CodeProject, source: string, target: string) {
  sha.parse(source); sha.parse(target);
  const history = (await text(p,["rev-list","--max-count=201",source,`^${target}`])).split("\n").filter(Boolean);
  if(history.length > 200) throw new AppError("ประวัติเกิน 200 Commit ใช้ Git CLI เพื่อตรวจชุดนี้",413);
  // Object enumeration deduplicates blobs and cannot prove which historical
  // names/modes referenced them. Inspect every parent edge (including merges
  // and roots), independently of the content scan, with bounded NUL output.
  const raw = history.length ? (await git(p,["diff-tree","--stdin","--root","-m","--no-commit-id","-r","--raw","--no-renames","--no-ext-diff","--no-textconv","-z"],8*1024*1024,history.join("\n")+"\n")).toString("utf8") : "";
  const changes = raw.split("\0");
  let count = 0;
  for(let i=0;i<changes.length-1;i+=2) {
    const match = /^:(\d{6}) (\d{6}) [a-f0-9]{40,64} [a-f0-9]{40,64} [A-Z]$/.exec(changes[i]);
    if(!match || ++count > 10000) throw new AppError("ประวัติการเปลี่ยนไฟล์เกินขอบเขตหรือตรวจไม่สำเร็จ ใช้ Git CLI",413);
    requirePath(changes[i+1]);
    if(![match[1],match[2]].every(mode=>["000000","100644","100755"].includes(mode))) throw new AppError("ตรวจ Link/Submodule ในประวัติด้วย Git CLI ก่อน",409);
  }
  if(changes[changes.length-1] !== "") throw new AppError("ตรวจประวัติไฟล์ไม่สำเร็จ ใช้ Git CLI",409);
  const secrets = configuredSecrets();
  for(const id of history) {
    if(sensitive(await git(p,["cat-file","commit",id],1024*1024),secrets)) throw new AppError("พบข้อมูลลับในประวัติ Commit กรุณาตรวจด้วย Git CLI",409);
  }
  const objects = await text(p,["rev-list","--objects",source,`^${target}`]);
  const named = objects.split("\n").flatMap(line=>{const space=line.indexOf(" ");return space<0 ? [] : [{id:line.slice(0,space),path:line.slice(space+1)}];});
  if(named.length > 3000) throw new AppError("ประวัติมี Object เกินขอบเขตตรวจ ใช้ Git CLI เพื่อตรวจชุดนี้",413);
  const types = named.length ? (await git(p,["cat-file","--batch-check=%(objecttype)"],1024*1024,named.map(row=>row.id).join("\n")+"\n")).toString("utf8").trim().split("\n") : [];
  await inspectObjects(p,named.filter((_,index)=>types[index]==="blob"),secrets);
  await targetTree(p,source,true);
}
async function clean(s: GitStatus) { if (s.files.length || s.merge) throw new AppError("มีงานที่ยังไม่ Commit หรือมี Conflict ให้ Commit หรือเก็บ Stash ก่อนเปลี่ยนเวอร์ชัน", 409); }
async function targetTree(p: CodeProject, id: string, inspect = false) {
  const entries = (await text(p, ["ls-tree", "-r", "-z", id])).split("\0").filter(Boolean);
  const objects = [];
  for (const entry of entries) { const [meta, name] = entry.split("\t"); requirePath(name); if (meta.startsWith("160000")) throw new AppError("โปรเจกต์มี Submodule ให้เปลี่ยนเวอร์ชันผ่าน Git CLI", 409); const [, type, blob] = meta.split(" "); if (type === "blob") objects.push({ id: blob, path: name }); }
  if (inspect) await inspectObjects(p, objects);
}
function changedPaths(s: GitStatus) { return [...new Set(s.files.flatMap(file => [file.path, ...(file.oldPath ? [file.oldPath] : [])]))]; }
async function stashWork(p: CodeProject, s: GitStatus, label: string) {
  if (!s.head) throw new AppError("สร้าง Commit แรกก่อนเก็บ Stash", 409);
  if (s.files.some(file => file.conflict)) throw new AppError("แก้ Conflict ก่อนเก็บ Stash", 409);
  for (const name of changedPaths(s)) requirePath(name);
  const secrets = configuredSecrets();
  for (const name of changedPaths(s)) {
    try { const target = resolveEntry(p, name), stat = fs.statSync(target); if (!stat.isFile() || stat.nlink > 1 || stat.size > 8 * 1024 * 1024) throw new AppError("ตรวจไฟล์ก่อนเก็บ Stash ใน Git CLI", 409); if (sensitive(fs.readFileSync(target), secrets)) throw new AppError("มีข้อมูลลับในงานค้าง ให้นำออกหรือ Ignore ก่อนเก็บ Stash", 409); }
    catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; }
  }
  await inspectIndex(p);
  await git(p, ["stash", "push", "--include-untracked", "--message", label]);
  return optional(p, ["rev-parse", "--verify", "refs/stash"]);
}
function publicError(error: unknown): never {
  if (error instanceof AppError || error instanceof z.ZodError) throw error;
  const message = error instanceof GitFailure ? error.detail : "";
  if (/user\.email|user\.name|identity unknown|unable to auto-detect/i.test(message)) throw new AppError("ตั้งชื่อและ Email สำหรับ Git ในแผง Branch ก่อน Commit", 409);
  if (/conflict|unmerged|not possible to fast-forward|would be overwritten|not fully merged/i.test(message)) throw new AppError("Git พบ Conflict หรืองานที่จะถูกทับ โหลดรายการแล้วตรวจ Diff ก่อนดำเนินการต่อ", 409);
  if (/authentication|permission denied|could not read|terminal prompts disabled|host key/i.test(message)) throw new AppError("Git ยังยืนยันสิทธิ์ Remote ไม่ได้ เชื่อมบัญชีด้วย Git Credential Manager หรือ gh auth login ใน Terminal แล้วลองใหม่", 401);
  if (/non-fast-forward|rejected|fetch first/i.test(message)) throw new AppError("Remote มีงานใหม่ ให้ Fetch และตรวจ Branch ก่อน Push อีกครั้ง", 409);
  throw new AppError("Git ทำรายการไม่สำเร็จ โหลดสถานะใหม่แล้วตรวจสิทธิ์ ไฟล์ที่ถูกล็อก หรือรายละเอียดใน Git CLI", 409);
}

export async function mutateGit(input: unknown) {
  const value = gitAction.parse(input), p = projectById(value.project);
  const release = await acquireGitLock(p);
  let changed = false, message = "ดำเนินการแล้ว";
  try {
    const s = await state(p);
    if (s.revision !== value.expected) throw new AppError("Repository เปลี่ยนแล้ว โหลดสถานะใหม่ก่อนยืนยันอีกครั้ง", 409);
    if (value.action === "init") { if (s.repository) throw new AppError("โฟลเดอร์นี้อยู่ใน Git แล้ว", 409); await git(p, ["init", "-b", value.branch]); }
    else {
      if (!s.repository || s.needsRoot) throw new AppError("เปิดโฟลเดอร์รากของ Git repository ก่อน", 409);
      // Keep this Workspace's accepted main branch read-only in the product.
      if (path.relative(ROOT, p.directory) === "" && s.branch === "main" && !["fetch", "branch-switch", "branch-create", "identity", "remote"].includes(value.action)) throw new AppError("main ของ Axercise เป็นเวอร์ชันที่ยอมรับแล้ว ให้ทำงานบน test และรอเจ้าของยืนยันก่อน Merge", 409);
      switch (value.action) {
        case "stage": case "unstage": {
          for (const name of value.paths) { requirePath(name); if (!changedPaths(s).includes(name)) throw new AppError("เลือกรายการไฟล์ที่เปลี่ยนจากสถานะล่าสุด", 409); }
          if (value.action === "stage") {
            const secrets = configuredSecrets();
            for (const name of value.paths) { try { const target = resolveEntry(p, name), stat = fs.statSync(target); if (!stat.isFile() || stat.nlink > 1 || stat.size > 8 * 1024 * 1024) throw new AppError("Stage ได้เฉพาะไฟล์ในโปรเจกต์ขนาดไม่เกิน 8 MB", 413); if (sensitive(fs.readFileSync(target), secrets)) throw new AppError(`พบข้อมูลลับใน ${name} กรุณานำออกก่อน Stage`, 409); } catch (error) { if (!(error instanceof AppError && error.status === 404)) throw error; } }
            await git(p, ["add", "--all", "--", ...value.paths]);
          } else await git(p, s.head ? ["restore", "--staged", "--", ...value.paths] : ["rm", "--cached", "-f", "--", ...value.paths]);
          break;
        }
        case "commit":
          if (!s.files.some(file => ![" ", "?"].includes(file.index))) throw new AppError("เลือก Stage ไฟล์ก่อน Commit", 409);
          if (sensitive(Buffer.from(value.message), configuredSecrets())) throw new AppError("ข้อความ Commit มีข้อมูลลับ กรุณานำออกก่อน", 409);
          await inspectIndex(p); await git(p, ["commit", "-m", value.message]); message = "สร้าง Commit แล้ว"; break;
        case "identity":
          if (/[\x00-\x1f\x7f]/.test(value.name + value.email)) throw new AppError("ชื่อหรือ Email ไม่ถูกต้อง");
          await git(p, ["config", "--local", "user.name", value.name]); await git(p, ["config", "--local", "user.email", value.email]); break;
        case "remote": {
          const url = value.url;
          if (!/^git@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+$/.test(url)) { const parsed = new URL(url); if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) throw new AppError("ใส่ HTTPS หรือ SSH URL ของ Git โดยไม่ใส่ Token ใน URL"); }
          if (s.remotes.some(row => row.name === value.name)) throw new AppError("มี Remote ชื่อนี้แล้ว ใช้ Git CLI เมื่อต้องการเปลี่ยน URL", 409);
          await git(p, ["remote", "add", value.name, url]); break;
        }
        case "branch-create": if (s.merge || s.files.some(file => file.conflict)) throw new AppError("แก้ Merge/Conflict ก่อนสร้าง Branch", 409); await git(p, ["check-ref-format", "--branch", value.branch]); await git(p, ["switch", "--no-overwrite-ignore", "-c", value.branch]); break;
        case "branch-switch": {
          await clean(s); const branch = s.branches.find(row => row.name === value.branch); if (!branch) throw new AppError("เลือก Branch ในรายการ", 404);
          await targetTree(p, branch.id); await git(p, ["switch", "--no-overwrite-ignore", value.branch]); changed = true; break;
        }
        case "branch-delete": if (value.branch === s.branch || ["main", "master"].includes(value.branch) || !s.branches.some(row => row.name === value.branch)) throw new AppError("ลบ Branch นี้ไม่ได้", 409); await git(p, ["branch", "-d", value.branch]); break;
        case "stash": if (!s.files.length) throw new AppError("ไม่มีงานให้เก็บ Stash", 409); await stashWork(p, s, "Axercise saved work"); changed = true; message = "เก็บงานไว้ใน Stash แล้ว"; break;
        case "stash-apply": await clean(s); if (!s.stashes.some(row => row.id === value.stash)) throw new AppError("ไม่พบ Stash นี้", 404); await git(p, ["stash", "apply", "--index", value.stash]); changed = true; message = "นำ Stash กลับมาแล้ว โดยยังเก็บสำรองไว้"; break;
        case "restore": {
          if (!s.head || s.merge || s.files.some(row => row.conflict)) throw new AppError("แก้ Conflict หรือสร้าง Commit แรกก่อนย้อนเวอร์ชัน", 409);
          await commitInfo(p, value.commit); await targetTree(p, value.commit);
          for (const name of changedPaths(s)) requirePath(name);
          const id = randomUUID(), suffix = Date.now() + "-" + id.slice(0, 6);
          const backup: GitBackup = { id, branch: `backup/axercise-${suffix}`, originalBranch: s.branch, head: s.head, stash: "", target: value.commit, restoredBranch: `restore/${value.commit.slice(0, 8)}-${suffix}`, at: Date.now() };
          await git(p, ["branch", backup.branch, s.head]);
          if (s.files.length) backup.stash = await stashWork(p, s, `Axercise backup ${id}`);
          atomicJSON(path.join(backupDirectory(p), id + ".json"), backup);
          try { await clean(await state(p)); await git(p, ["switch", "--no-overwrite-ignore", "-c", backup.restoredBranch, value.commit]); }
          catch (cause) { throw Object.assign(new AppError("เปลี่ยนเวอร์ชันไม่สำเร็จ จุดสำรองยังอยู่ในแท็บสำรอง / Stash ให้ตรวจสถานะก่อนดำเนินการต่อ", 409), { cause }); }
          changed = true; message = `เปิด Commit เก่าบน ${backup.restoredBranch} แล้ว เก็บงานล่าสุดไว้ในแท็บสำรอง`; break;
        }
        case "backup-apply": {
          await clean(s); const backup = backups(p).find(row => row.id === value.backup);
          if (!backup || backup.applied) throw new AppError("ไม่พบจุดสำรองที่ยังไม่ได้กู้คืน", 404);
          await targetTree(p, sha.parse(backup.head)); await git(p, ["switch", "--no-overwrite-ignore", ref.parse(backup.branch)]);
          if (backup.stash) await git(p, ["stash", "apply", "--index", sha.parse(backup.stash)]);
          backup.applied = true; atomicJSON(path.join(backupDirectory(p), backup.id + ".json"), backup); changed = true; message = "กลับ Branch สำรองและนำงานที่ยังไม่ Commit กลับมาแล้ว"; break;
        }
        case "merge": await clean(s); if (!s.branches.some(row => row.name === value.branch) || value.branch === s.branch) throw new AppError("เลือก Branch อื่นในรายการ"); await targetTree(p, s.branches.find(row => row.name === value.branch)!.id, true); await inspectIndex(p); await git(p, ["merge", "--no-edit", "--no-overwrite-ignore", value.branch]); changed = true; message = "รวม Branch แล้ว"; break;
        case "merge-abort": if (!s.merge) throw new AppError("ไม่มี Merge ค้างอยู่", 409); await git(p, ["merge", "--abort"]); changed = true; break;
        case "fetch": case "pull": case "push": {
          if (!s.remotes.some(row => row.name === value.remote)) throw new AppError("เลือก Remote ในรายการ", 404);
          if (value.action !== "fetch" && (!s.branch || !s.head)) throw new AppError("เลือก Branch และสร้าง Commit ก่อน", 409);
          if (value.action === "fetch") await git(p, ["fetch", "--prune", value.remote]);
          if (value.action === "pull") { await clean(s); await git(p, ["fetch", value.remote, s.branch]); const target = sha.parse(await text(p, ["rev-parse", "--verify", "FETCH_HEAD"])); await targetTree(p, target, true); await git(p, ["merge", "--ff-only", "--no-overwrite-ignore", target]); changed = true; }
          if (value.action === "push") { await inspectPush(p, value.remote); await git(p, ["push", "--set-upstream", value.remote, s.branch]); }
          message = `${value.action} สำเร็จ`; break;
        }
      }
    }
    return { state: await state(p), changed, message };
  } catch (error) { publicError(error); }
  finally { release(); }
}
