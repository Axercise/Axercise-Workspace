import { z } from "zod";
import { AppError, body, fail, localRequest } from "@/server/http";
import { projectById } from "@/server/code-project";
import { gitCompare, gitDetail, gitDiff, gitHistory, gitStatus, mutateGit } from "@/server/code-git";
export const runtime = "nodejs";
const response = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
export async function GET(req: Request) {
  try {
    localRequest(req);
    if (req.headers.get("x-axercise-client") !== "workspace") throw new AppError("เปิด Git จากหน้า Code ใน Workspace", 403);
    const query = new URL(req.url).searchParams, project = projectById(z.uuid().parse(query.get("project")));
    const action = query.get("action") || "status";
    if (action === "status") return response(await gitStatus(project));
    if (action === "history") return response(await gitHistory(project, z.coerce.number().int().min(0).max(5000).parse(query.get("skip") || 0)));
    if (action === "detail") return response(await gitDetail(project, query.get("commit") || ""));
    if (action === "compare") return response(await gitCompare(project, z.string().min(1).max(160).parse(query.get("branch"))));
    if (action === "diff") return response(await gitDiff(project, z.string().min(1).max(1024).parse(query.get("path")), z.enum(["worktree", "staged", "commit", "compare"]).parse(query.get("scope") || "worktree"), query.get("commit") || undefined, query.get("base") || undefined));
    throw new AppError("ไม่พบคำสั่ง Git", 404);
  } catch (error) { return fail(error); }
}
export async function POST(req: Request) {
  try { localRequest(req); return response(await mutateGit(await body(req, 1000000))); }
  catch (error) { return fail(error); }
}
