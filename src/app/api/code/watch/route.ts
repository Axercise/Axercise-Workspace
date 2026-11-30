import { z } from "zod";
import { AppError, fail, localRequest } from "@/server/http";
import { projectById } from "@/server/code-project";
import { watchCodeProject } from "@/server/code-watch";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    localRequest(req);
    if (req.headers.get("x-axercise-client") !== "workspace") throw new AppError("เปิดการติดตามจากหน้า Code ใน Workspace", 403);
    const id = z.uuid().parse(new URL(req.url).searchParams.get("project"));
    return new Response(watchCodeProject(projectById(id), req.signal), { headers: {
      "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
    } });
  } catch (error) { return fail(error); }
}
