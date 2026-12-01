import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { AppError } from "./http";
import { DATA, atomicJSON } from "./store";
import { projectById } from "./code-project";
import { createHash } from "node:crypto";
import type { CodeProject } from "../lib/code-project";
import type { ReviewCheck, ReviewSnapshot } from "../lib/code-review";
import { acquireGitLock, inspectReviewHistory, reviewGit, reviewSecrets, gitStatus, reviewOptional as optional, reviewText as text, reviewCommits as commits, reviewChanged as changed } from "./code-git";
const ids = ["test", "typecheck", "build"] as const;
type SavedCheck = ReviewCheck & { revision: string; generation?: number };
type RecordData = { checks: SavedCheck[]; generation?: number; acceptance?: ReviewSnapshot["acceptance"] };
const running = new Set<string>();
const recordPath = (p: CodeProject) => path.join(DATA,"code","reviews",p.id,"review.json");
function redact(value: string) {
  for (const secret of [...reviewSecrets(1)].sort((a,b)=>b.length-a.length)) value = value.split(secret).join("[REDACTED]");
  return value.replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z ]+ )?PRIVATE KEY-----|$)|(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|or-v1-|ant-api\d+-)?[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|ntn_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,"[REDACTED]");
}
function sanitize<T>(value: T): T {
  // Keep protocol identities/enums intact; redact textual output and public
  // metadata values, never JSON keys or hashes used to bind execution evidence.
  const identity = new Set(["id","project","revision","source","target","base","merged","parents","status","branch"]);
  const walk = (item: unknown, key = ""): unknown => identity.has(key) ? item : typeof item === "string" ? redact(item) : Array.isArray(item) ? item.map(v=>walk(v)) : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key,v])=>[key,walk(v,key)])) : item;
  return walk(value) as T;
}
function save(p: CodeProject, data: RecordData) { atomicJSON(recordPath(p),sanitize(data)); }
function load(p: CodeProject): RecordData {
  let data: RecordData = {checks:[]};
  try { data = JSON.parse(fs.readFileSync(recordPath(p),"utf8")); if (!Array.isArray(data.checks)) data = {checks:[]}; } catch {}
  let interrupted = false;
  data.checks = data.checks.filter(c=>ids.includes(c.id)).map(c=>{
    if(c.status === "running" && !running.has(p.id+":"+c.id)) { interrupted = true; return {...c,status:"interrupted",finishedAt:Date.now(),output:redact(c.output)}; }
    return {...c,output:redact(c.output)};
  });
  if(interrupted) save(p,data);
  return data;
}
const commonRequest = {project:z.uuid(),expected:z.string().regex(/^[a-f0-9]{64}$/)};
const hash = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const requestSchema = z.discriminatedUnion("action",[
  z.object({...commonRequest,action:z.literal("check"),check:z.enum(ids),confirmExecution:z.literal(true)}).strict(),
  z.object({...commonRequest,action:z.literal("accept"),source:hash,target:hash,confirmReviewed:z.literal(true)}).strict(),
]);
function npmCLI() {
  const candidates = [path.join(path.dirname(process.execPath),"node_modules/npm/bin/npm-cli.js"),path.resolve(path.dirname(process.execPath),"../lib/node_modules/npm/bin/npm-cli.js")];
  if (process.env.npm_execpath && path.basename(process.env.npm_execpath) === "npm-cli.js") candidates.push(process.env.npm_execpath);
  for(const directory of (process.env.PATH || "").split(path.delimiter)) {
    const executable = path.join(directory,process.platform === "win32" ? "npm.cmd" : "npm");
    try { const real = fs.realpathSync(/* turbopackIgnore: true */ executable); candidates.push(path.join(path.dirname(real),"npm-cli.js"),path.join(path.dirname(real),"node_modules/npm/bin/npm-cli.js")); } catch {}
  }
  const found = candidates.find(c=>fs.existsSync(c));
  if(!found) throw new AppError("ไม่พบ npm CLI ติดตั้ง Node.js และ npm แล้วเปิดใหม่",409);
  return found;
}
async function execute(p: CodeProject,id: ReviewCheck["id"]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:path|systemroot|windir|comspec|pathext|temp|tmp|home|userprofile|appdata|localappdata|programfiles|programfiles\(x86\)|number_of_processors)$/i.test(key)));
  const cli = npmCLI();
  return new Promise<{output:string;exitCode:number|null}>((resolve)=>{
    let output = "", limited = false;
    const streams = [new StringDecoder("utf8"),new StringDecoder("utf8")];
    const content = ["",""];
    const child = spawn(process.execPath,[cli,"run",id],{cwd:p.directory,env:{...env,NODE_ENV:id === "build" ? "production" : "test",CI:"true",NO_COLOR:"1",NPM_CONFIG_UPDATE_NOTIFIER:"false"},windowsHide:true,stdio:["ignore","pipe","pipe"]});
    const stop = () => {
      if(process.platform === "win32" && child.pid) { const killer=spawn("taskkill",["/pid",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"}); killer.on("error",()=>child.kill()); }
      else child.kill("SIGKILL");
    };
    const timer = setTimeout(()=>{limited=true;output += "\nหมดเวลาตรวจ (10 นาที)";stop();},600000);
    let bytes = 0;
    const capture = (index: number, chunk: Buffer) => {
      if(limited) return;
      bytes += chunk.length;
      if(bytes > 256*1024) { limited=true;output="\nOutput เกินขอบเขต";stop();return; }
      content[index] += streams[index].write(chunk);
    };
    child.stdout.on("data",chunk=>capture(0,chunk));child.stderr.on("data",chunk=>capture(1,chunk));
    child.on("error",()=>{clearTimeout(timer);resolve({output:redact("เรียก npm ไม่สำเร็จ"),exitCode:null});});
    child.on("close",code=>{clearTimeout(timer);resolve({output:redact(content[0]+streams[0].end())+"\n"+redact(content[1]+streams[1].end())+output,exitCode:limited ? null : code});});
  });
}
export async function mutateReview(input: unknown): Promise<ReviewSnapshot> {
  const value = requestSchema.parse(input), p = projectById(value.project), release = await acquireGitLock(p);
  try {
    const s = await reviewSnapshot(p);
    if(s.revision !== value.expected) throw new AppError("Repository เปลี่ยนแล้ว โหลด Review ใหม่",409);
    if(s.branch !== "test" || s.dirty || !s.source || !s.target || !s.base) throw new AppError("ต้องใช้ราก Repository บน test ที่สะอาดและมี test/main ก่อนตรวจ",409);
    if(value.action === "accept") {
      if(value.source !== s.source || value.target !== s.target || !s.canMerge) throw new AppError("คู่ Commit หรือผลตรวจยังไม่พร้อม โหลด Review ใหม่และตรวจรายการที่ขวาง",409);
      const current = await reviewSnapshot(p);
      if(current.revision !== value.expected || !current.canMerge) throw new AppError("Repository เปลี่ยนแล้ว โหลด Review ใหม่",409);
      try {
        await reviewGit(p,["update-ref","--stdin"],1024*1024,`start\nverify refs/heads/test ${value.source}\nupdate refs/heads/main ${value.source} ${value.target}\nprepare\ncommit\n`);
      } catch { throw new AppError("main หรือ test เปลี่ยนแล้ว ไม่ได้ยอมรับการเปลี่ยนแปลง โหลด Review ใหม่",409); }
      const [actualSource,actualTarget] = await Promise.all([text(p,["rev-parse","refs/heads/test"]),text(p,["rev-parse","refs/heads/main"])]);
      if(actualSource!==value.source || actualTarget!==value.source) throw new AppError("Ref เปลี่ยนระหว่างยืนยัน กรุณาตรวจ Git CLI ไม่มีการบันทึกว่ายอมรับสำเร็จ",409);
      const data = load(p);data.acceptance={source:value.source,target:value.target,merged:actualTarget,at:Date.now()};save(p,data);
      return reviewSnapshot(p);
    }
    const check = s.checks.find(c=>c.id===value.check)!;
    if(!check.available) throw new AppError("ไม่มี Script นี้ เพิ่ม Script หรือใช้ Git CLI ตรวจด้วยตนเอง",409);
    const data = load(p), c: SavedCheck = {...check,status:"running",output:"",exitCode:null,startedAt:Date.now(),finishedAt:undefined,source:s.source,target:s.target,revision:s.revision,generation:data.generation ?? 0};
    data.checks = data.checks.filter(row=>row.id!==c.id);data.checks.push(c);
    running.add(p.id+":"+c.id);
    const complete = (result: {output:string;exitCode:number|null}, invalid: boolean) => {
      // GETs may have invalidated evidence while npm ran. Never overwrite their
      // persisted state with the pre-execution record. No await in this merge.
      const latest = load(p);
      const stale = invalid || (latest.generation ?? 0)!==c.generation || latest.checks.find(row=>row.id===c.id)?.status==="stale";
      const finished: SavedCheck = {...c,...result,finishedAt:Date.now(),status:stale ? "stale" : result.exitCode===0 ? "passed" : "failed"};
      latest.checks = latest.checks.filter(row=>row.id!==c.id);latest.checks.push(finished);
      save(p,latest);
    };
    try {
      save(p,data);
      const result = await execute(p,c.id);
      const after = await reviewSnapshot(p);
      complete(result,after.revision !== s.revision || after.dirty);
    } catch { complete({exitCode:null,output:"เรียกหรือตรวจผล npm ไม่สำเร็จ กรุณาตรวจใหม่"},false); }
    finally { running.delete(p.id+":"+c.id); }
    return reviewSnapshot(p);
  } finally {release();}
}
export async function reviewSnapshot(p: CodeProject): Promise<ReviewSnapshot> {
  const state = await gitStatus(p);
  const [source, target] = await Promise.all([optional(p,["rev-parse","--verify","refs/heads/test"]),optional(p,["rev-parse","--verify","refs/heads/main"])]);
  const base = source && target ? await optional(p,["merge-base",source,target]) : "";
  const blockers: string[] = [];
  if (!state.repository || state.needsRoot) blockers.push("เปิดโฟลเดอร์รากของ Git repository ก่อน");
  if (state.branch !== "test" || state.head !== source) blockers.push("ต้องอยู่บน Branch test เพื่อ Review และยอมรับ");
  if (state.files.length || state.merge) blockers.push("มีงานที่ยังไม่ Commit หรือมี Conflict กรุณาทำงานให้สะอาดก่อน");
  if (!source || !target) blockers.push("ต้องมี Branch test และ main ที่มี Commit");
  if (source && target && base !== target) blockers.push("main ไม่ใช่บรรพบุรุษของ test ใช้ Git CLI เพื่อตรวจและรวมงานก่อน");
  if (source && source === target) blockers.push("ไม่มีการเปลี่ยนแปลงใหม่จาก test");
  let scripts: Record<string,unknown> = {};
  try { scripts = JSON.parse(fs.readFileSync(`${p.directory}/package.json`,"utf8")).scripts || {}; } catch {}
  const revision = createHash("sha256").update(JSON.stringify([state.revision,source,target,state.branch])).digest("hex");
  const data = load(p);
  // Persist one monotonic invalidation event synchronously for this observation.
  // The running record retains its original generation as an execution token.
  const invalidated = data.checks.filter(saved=>(saved.revision!==revision || saved.source!==source || saved.target!==target) && !["not-run","interrupted","stale"].includes(saved.status));
  if(invalidated.length) {
    data.generation = (data.generation ?? 0)+1;
    for(const saved of invalidated) saved.status="stale";
    save(p,data);
  }
  const checks: ReviewCheck[] = ids.map(id => {
    const available = typeof scripts[id] === "string" && !!(scripts[id] as string).trim();
    const saved = data.checks.find(c=>c.id===id);
    const check: ReviewCheck = saved ? {...saved,available,command:`npm run ${id}`} : {id,command:`npm run ${id}`,available,status:"not-run",output:"",exitCode:null};
    return check;
  });
  for (const check of checks) if(!check.available || check.status!=="passed") blockers.push(check.available ? `ยังไม่ได้ผ่าน ${check.command} สำหรับคู่ Commit นี้` : `ไม่มี Script ${check.id} ต้องเพิ่ม Script หรือใช้ Git CLI ตรวจและยอมรับด้วยตนเอง`);
  const rows = base ? commits(await text(p,["log","-z","-n","201","--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D",`${base}..${source}`])) : [];
  if (rows.length > 200) blockers.push("ประวัติเกิน 200 Commit ใช้ Git CLI เพื่อตรวจชุดนี้");
  if(state.repository && !state.needsRoot) {
    const worktrees = await text(p,["worktree","list","--porcelain","-z"]);
    if(worktrees.split("\0").includes("branch refs/heads/main")) blockers.push("main เปิดอยู่ใน worktree อื่น ปิดการ Checkout main ที่นั่นก่อนยอมรับ");
    if(source && target && base===target && rows.length<=200) {
      try { await inspectReviewHistory(p,source,target); }
      catch(error) { blockers.push(redact(error instanceof AppError ? error.message : "ตรวจประวัติและข้อมูลลับไม่สำเร็จ ใช้ Git CLI ตรวจด้วยตนเอง")); }
    }
  }
  return sanitize({project:p.id,revision,source,target,base,branch:state.branch,dirty:!!(state.files.length || state.merge),canMerge:blockers.length===0,blockers,commits:rows.slice(0,200),files:base ? changed(await text(p,["diff","--name-status","-z","-M",base,source])) : [],checks,acceptance:data.acceptance});
}
