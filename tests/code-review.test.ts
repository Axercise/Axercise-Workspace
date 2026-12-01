import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "axercise-review-test-"));
process.env.AXERCISE_DATA_DIR = path.join(home, "data");
const { openProject } = await import("../src/server/code-project");
const backend = await import("../src/server/code-review").catch(() => null);
type Project = ReturnType<typeof openProject>;
const cli = (p: Project, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=.git/no-hooks", ...args], { cwd: p.directory, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (p: Project, file: string, data: string) => fs.writeFileSync(path.join(p.directory, file), data);
function repo(scripts: Record<string,string> = {test:'node -e "console.log(123)"',typecheck:'node -e "process.exit(0)"',build:'node -e "process.exit(0)"'}) {
  const p = openProject(fs.mkdtempSync(path.join(home, "repo-")));
  cli(p,"init","-b","main"); cli(p,"config","user.name","Fixture"); cli(p,"config","user.email","fixture@example.invalid"); cli(p,"config","core.autocrlf","false");
  write(p,"package.json",JSON.stringify({scripts})); write(p,"README.md","base\n"); cli(p,"add","."); cli(p,"commit","-m","Base"); cli(p,"switch","-c","test"); write(p,"README.md","review\n"); cli(p,"add","."); cli(p,"commit","-m","Incoming"); return p;
}
after(() => fs.rmSync(home,{recursive:true,force:true}));
const review = async (p: Project) => { assert.ok(backend); return backend.reviewSnapshot(p); };
const check = async (p: Project, id: "test"|"typecheck"|"build" = "test") => { assert.ok(backend); return backend.mutateReview({action:"check",project:p.id,expected:(await review(p)).revision,check:id,confirmExecution:true}); };
test("runs real fixed npm scripts, persists real failure and redacts inherited credentials", async () => {
  assert.ok(backend && "mutateReview" in backend, "check execution must exist");
  const secret = "fixture-private-review-token-123456";
  process.env.REVIEW_API_TOKEN = secret;
  const p = repo({test:`node -e "console.log('${secret}'); console.log(process.env.REVIEW_API_TOKEN || 'FILTERED'); process.exit(7)"`, typecheck:'node -e "console.log(456)"',build:'node -e "process.exit(0)"'});
  try {
    const s = await check(p); const c = s.checks[0]; assert.equal(c.status,"failed"); assert.equal(c.exitCode,7); assert.ok(c.startedAt); assert.ok(c.finishedAt); assert.equal(c.source,s.source); assert.equal(c.target,s.target);
    assert.ok(c.output.includes("FILTERED")); assert.ok(!c.output.includes(secret));
    const saved = fs.readFileSync(path.join(home,"data/code/reviews",p.id,"review.json"),"utf8"); assert.ok(!saved.includes(secret));
    assert.equal((await review(p)).checks[0].status,"failed");
    const success = await check(p,"typecheck"); assert.equal(success.checks[1].status,"passed"); assert.equal(success.checks[1].exitCode,0);
    assert.equal(success.revision,s.revision); assert.equal(success.canMerge,false);
  } finally { delete process.env.REVIEW_API_TOKEN; }
});
test("check detects script edits and retains stale evidence after cleanup; generic Git shares alias lock", async () => {
  const p = repo({test:'node -e "require(\'fs\').writeFileSync(\'README.md\',\'edited by check\')"',typecheck:'node -e "process.exit(0)"',build:'node -e "process.exit(0)"'});
  const s = await check(p); assert.equal(s.checks[0].status,"stale"); assert.equal(s.checks[0].exitCode,0); assert.equal(s.dirty,true);
  cli(p,"restore","README.md"); assert.equal((await review(p)).checks[0].status,"stale");
  const { acquireGitLock, mutateGit, gitStatus } = await import("../src/server/code-git");
  const release = await acquireGitLock(p);
  try { await assert.rejects(mutateGit({action:"identity",project:p.id,expected:(await gitStatus(p)).revision,name:"Concurrent",email:"x@example.invalid"}),/กำลังทำงาน/); }
  finally {release();}
});

test("accept requires all exact-pair checks and explicit review, then CAS fast-forwards main without switching test", async () => {
  const p = repo(), before = await review(p);
  assert.ok(backend);
  const accept = (s: typeof before, extra: object = {}) => backend.mutateReview({action:"accept",project:p.id,expected:s.revision,source:s.source,target:s.target,confirmReviewed:true,...extra});
  await assert.rejects(accept(before)); assert.equal(cli(p,"rev-parse","main"),before.target);
  for(const id of ["test","typecheck","build"] as const) await check(p,id);
  const ready = await review(p); assert.equal(ready.canMerge,true);
  await assert.rejects(accept(ready,{confirmReviewed:false}));
  await assert.rejects(accept(ready,{target:ready.source})); assert.equal(cli(p,"rev-parse","main"),before.target);
  const done = await accept(ready); assert.equal(cli(p,"rev-parse","main"),before.source); assert.equal(cli(p,"branch","--show-current"),"test"); assert.equal(cli(p,"status","--porcelain"),"");
  assert.equal(done.acceptance?.merged,before.source); assert.equal(done.acceptance?.target,before.target); assert.equal(done.acceptance?.source,before.source); assert.ok(done.acceptance?.at);
  assert.equal((await review(p)).acceptance?.merged,before.source); assert.equal(done.canMerge,false);
});

test("historical forbidden paths reusing existing blobs block review after removal or rename", async () => {
  for (const rename of [false,true]) {
    const p=repo();
    fs.mkdirSync(path.join(p.directory,".axercise"));
    write(p,".axercise/private.txt",fs.readFileSync(path.join(p.directory,"README.md"),"utf8"));
    // Forced add is confined to this disposable repository, never the Workspace.
    cli(p,"add","-f",".axercise/private.txt");cli(p,"commit","-m","Private historical path");
    if(rename) cli(p,"mv",".axercise/private.txt","allowed.txt"); else cli(p,"rm",".axercise/private.txt");
    cli(p,"commit","-m","Remove private path");
    const s=await review(p);
    assert.ok(s.blockers.some(b=>/ข้อมูลส่วนตัว/.test(b)),"every historical pathname must be inspected even for a reused blob");
    assert.equal(s.canMerge,false);
  }
});

test("incoming historical secrets and main checked out in a linked worktree block acceptance", async () => {
  const p = repo(), secret = "fixture-review-history-secret-4567";
  const {updateConfig} = await import("../src/server/store"); updateConfig(c=>{c.aiProviders={fixture:{apiKey:secret}};});
  try {
    write(p,"old-secret.ts",`export const secret = '${secret}';`);cli(p,"add",".");cli(p,"commit","-m","Historical credential");cli(p,"rm","old-secret.ts");cli(p,"commit","-m","Remove credential");
    const s=await review(p);assert.ok(s.blockers.some(b=>/ข้อมูลลับ/.test(b)),"historical removed blobs must be scanned");assert.ok(!JSON.stringify(s.blockers).includes(secret));
  } finally {updateConfig(c=>{c.aiProviders={};});}
  const q=repo(), other=path.join(home,"main-worktree");cli(q,"worktree","add",other,"main");
  const s=await review(q);assert.ok(s.blockers.some(b=>/worktree/i.test(b)),"checked-out main cannot be moved");assert.equal(s.canMerge,false);
});

test("review API guards host, origin and client on GET and POST; only fixed explicitly confirmed actions", async () => {
  const route = await import("../src/app/api/code/review/route").catch(()=>null); assert.ok(route,"review route must exist");
  const p=repo(),s=await review(p),payload={action:"check",project:p.id,expected:s.revision,check:"test",confirmExecution:true};
  const req=(method:string,headers:Record<string,string>,value:unknown=payload)=>new Request(`http://localhost/api/code/review?project=${p.id}`,{method,headers,body:method==="GET" ? undefined : JSON.stringify(value)});
  const headers={host:"localhost","x-axercise-client":"workspace"};
  for(const method of ["GET","POST"]) {
    const handler: (req: Request) => Promise<Response> = method==="GET" ? route.GET : route.POST;
    for(const invalid of [{...headers,host:"evil.example"},{...headers,origin:"http://evil.example"},{host:"localhost"}]) {
      const response=await handler(req(method,invalid));assert.equal(response.status,403);assert.equal(response.headers.get("cache-control"),"no-store");
    }
  }
  const good=await route.GET(req("GET",headers)); assert.equal(good.status,200);assert.equal(good.headers.get("cache-control"),"no-store");assert.equal((await good.json()).source,s.source);
  for(const invalid of [{...payload,confirmExecution:false},{...payload,check:"test;whoami"},{...payload,command:"whoami"},{...payload,action:"shell"},{...payload,project:"unknown"}]) assert.equal((await route.POST(req("POST",headers,invalid))).status,400);
  const unknown=await route.GET(new Request("http://localhost/api/code/review?project=8cc3eb6a-26d5-4dcb-a6ba-c405a397424e",{headers}));assert.equal(unknown.status,404);
  const result=await route.POST(req("POST",headers));assert.equal(result.status,200);assert.equal((await result.json()).checks[0].status,"passed");assert.equal(cli(p,"rev-parse","main"),s.target);
});

test("observed changes during an in-flight build cannot resurrect any stale evidence", async () => {
  const p=repo({test:'node -e "process.exit(0)"',typecheck:'node -e "process.exit(0)"',build:'node barrier.cjs'});
  write(p,".gitignore",".review-started\n.review-release\n");
  write(p,"barrier.cjs",`const fs=require('fs');fs.writeFileSync('.review-started','1');const deadline=Date.now()+60000;const timer=setInterval(()=>{if(fs.existsSync('.review-release')){clearInterval(timer);process.exit(0)}else if(Date.now()>deadline){clearInterval(timer);process.exit(2)}},20);`);
  cli(p,"add",".");cli(p,"commit","-m","Barrier fixture");
  await check(p,"test");await check(p,"typecheck");
  const pending=check(p,"build");
  try {
    const deadline=Date.now()+60000;
    while(!fs.existsSync(path.join(p.directory,".review-started"))) {
      assert.ok(Date.now()<deadline,"build must signal that its script started");
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    write(p,"README.md","observed external change");
    const dirty=await review(p);assert.deepEqual(dirty.checks.map(c=>c.status),["stale","stale","stale"]);
    cli(p,"restore","README.md");
  } finally {write(p,".review-release","1");}
  const done=await pending;
  assert.deepEqual(done.checks.map(c=>c.status),["stale","stale","stale"],"completion must preserve observed invalidation even after cleanup");
  assert.equal(done.checks[2].exitCode,0);assert.equal(done.canMerge,false);
  assert.deepEqual((await review(p)).checks.map(c=>c.status),["stale","stale","stale"]);
});

test("observed dirty state permanently invalidates passed checks, and changed target rejects exact old acceptance", async () => {
  const p=repo();await check(p);const clean=await review(p);
  write(p,"README.md","external edit");assert.equal((await review(p)).checks[0].status,"stale");cli(p,"restore","README.md");
  assert.equal((await review(p)).checks[0].status,"stale","observed stale result must not resurrect");
  cli(p,"update-ref","refs/heads/main",clean.source,clean.target);
  const changed=await review(p);assert.notEqual(changed.revision,clean.revision);assert.equal(changed.checks[0].status,"stale");
  assert.ok(backend);await assert.rejects(backend.mutateReview({action:"accept",project:p.id,expected:clean.revision,source:clean.source,target:clean.target,confirmReviewed:true}),/เปลี่ยนแล้ว/);
  assert.equal(cli(p,"rev-parse","main"),clean.source);
});

test("short configured credentials are redacted without corrupting review identity", async () => {
  const {updateConfig}=await import("../src/server/store");
  for(const secret of ["q7Z!x","a"]) {
    updateConfig(c=>{c.aiProviders={fixture:{apiKey:secret}};});
    try {
      const p=repo({test:`node -e "console.log('${secret}')"`});
      const s=await check(p);
      assert.equal(s.checks[0].id,"test");assert.equal(s.checks[0].status,"passed");
      assert.equal(s.project,p.id);assert.equal(s.source,cli(p,"rev-parse","test"));
      assert.equal(s.target,cli(p,"rev-parse","main"));assert.match(s.revision,/^[a-f0-9]{64}$/);
      assert.ok(!s.checks[0].output.includes(secret),"short configured credential must not appear in output");
      assert.ok(s.checks[0].output.includes("[REDACTED]"));
      const saved=JSON.parse(fs.readFileSync(path.join(home,"data/code/reviews",p.id,"review.json"),"utf8"));
      assert.ok(!saved.checks[0].output.includes(secret));
      assert.equal((await review(p)).checks[0].status,"passed");
    } finally {updateConfig(c=>{c.aiProviders={};});}
  }
});

test("redaction covers split Unicode output and snapshot commit metadata", async () => {
  const secret="fixture-ข้อมูลลับ-credential-12345";
  const {updateConfig}=await import("../src/server/store");updateConfig(c=>{c.aiProviders={fixture:{apiKey:secret}};});
  try {
    const p=repo({test:'node split.cjs',typecheck:'node -e "process.exit(0)"',build:'node -e "process.exit(0)"'});
    write(p,"split.cjs",`const b=Buffer.from(${JSON.stringify(secret)});process.stdout.write(b.subarray(0,9));setTimeout(()=>process.stdout.write(b.subarray(9)),100);`);cli(p,"add",".");cli(p,"commit","-m",secret);
    const s=await check(p);assert.ok(!JSON.stringify(s).includes(secret),"configured secret must be redacted from logs and commit metadata");assert.ok(s.checks[0].output.includes("[REDACTED]"));
  } finally {updateConfig(c=>{c.aiProviders={};});}
});

test("missing scripts, branches, dirty/detached/subfolder projects cannot execute or accept; orphan running checks become interrupted", async () => {
  const p=repo({test:'node -e "process.exit(0)"'}),s=await review(p);assert.equal(s.checks[1].available,false);assert.ok(s.blockers.some(b=>/Git CLI/.test(b)));
  await assert.rejects(check(p,"typecheck"),/Script/);
  fs.mkdirSync(path.join(p.directory,"sub"));const sub=openProject(path.join(p.directory,"sub"));await assert.rejects(check(sub),/ราก|test/);
  write(p,"README.md","dirty");await assert.rejects(check(p),/สะอาด/);cli(p,"restore","README.md");
  cli(p,"checkout","--detach");const detached=await review(p);assert.equal(detached.branch,"");assert.equal(detached.canMerge,false);await assert.rejects(check(p),/test/);cli(p,"switch","test");
  cli(p,"branch","-D","main");const missing=await review(p);assert.equal(missing.target,"");await assert.rejects(check(p),/test\/main/);
  const q=repo(),old=await review(q),file=path.join(home,"data/code/reviews",q.id,"review.json");fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({checks:[{...old.checks[0],status:"running",revision:old.revision,source:old.source,target:old.target,startedAt:1}]}));
  const restarted=await review(q);assert.equal(restarted.checks[0].status,"interrupted");assert.equal(restarted.canMerge,false);assert.equal(JSON.parse(fs.readFileSync(file,"utf8")).checks[0].status,"interrupted");
});

test("script failure plus worktree edit is stale, never passed; output overflow is bounded and fails", async () => {
  const p=repo({test:'node -e "require(\'fs\').writeFileSync(\'README.md\',\'dirty\');process.exit(9)"'});const s=await check(p);assert.equal(s.checks[0].status,"stale");assert.equal(s.checks[0].exitCode,9);assert.equal(s.canMerge,false);
  const q=repo({test:'node -e "process.stdout.write(\'x\'.repeat(400000))"'});const result=await check(q);assert.equal(result.checks[0].status,"failed");assert.equal(result.checks[0].exitCode,null);assert.ok(result.checks[0].output.length < 270000);assert.equal(cli(q,"rev-parse","main"),result.target);
});

test("external target movement during a successful check invalidates its exact pair", async () => {
  const p=repo({test:'git update-ref refs/heads/main refs/heads/test'});const before=await review(p),s=await check(p);assert.equal(s.checks[0].status,"stale");assert.equal(s.checks[0].exitCode,0);assert.notEqual(s.target,before.target);assert.equal(s.checks[0].target,before.target);assert.equal(s.canMerge,false);
});

test("snapshot binds exact refs and worktree, exposes incoming files and never passes unrun checks", async () => {
  assert.ok(backend, "review backend must exist");
  const p = repo(), s = await backend.reviewSnapshot(p);
  assert.equal(s.source, cli(p,"rev-parse","test")); assert.equal(s.target,cli(p,"rev-parse","main")); assert.equal(s.base,s.target);
  assert.deepEqual(s.files.map(f=>f.path),["README.md"]); assert.equal(s.commits.length,1);
  assert.deepEqual(s.checks.map(c=>c.status),["not-run","not-run","not-run"]); assert.equal(s.canMerge,false);
  assert.equal((await backend.reviewSnapshot(p)).revision,s.revision);
  write(p,"README.md","dirty\n"); const dirty = await backend.reviewSnapshot(p); assert.equal(dirty.dirty,true); assert.notEqual(dirty.revision,s.revision);
});
