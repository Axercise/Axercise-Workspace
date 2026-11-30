import { z } from "zod";
import { AppError, body, fail, localRequest } from "@/server/http";
import { projectById } from "@/server/code-project";
import { browserService } from "@/server/code-browser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const coordinate = z.number().finite().min(-10000).max(10000);
const input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pointer"), phase: z.enum(["move", "down", "up"]), x: coordinate, y: coordinate, button: z.enum(["left", "right", "middle"]).optional(), clickCount: z.number().int().min(1).max(3).optional() }),
  z.object({ kind: z.literal("wheel"), x: coordinate, y: coordinate }),
  z.object({ kind: z.literal("text"), text: z.string().max(16000) }),
  z.object({ kind: z.literal("key"), key: z.string().min(1).max(100).regex(/^[A-Za-z0-9+_.:-]+$/) }),
]);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["status", "start", "stop"]) }),
  z.object({ action: z.literal("mode"), mode: z.enum(["ai", "manual"]) }),
  z.object({ action: z.literal("input"), input }),
  z.object({ action: z.literal("tool"), name: z.enum(["browser_navigate", "browser_navigate_back", "browser_tabs", "browser_resize", "browser_handle_dialog"]), args: z.record(z.string(), z.unknown()) }),
]);
export async function POST(req: Request) {
  try {
    localRequest(req);
    const value = await body(req, 100000);
    const { project } = z.object({ project: z.uuid() }).parse(value); projectById(project);
    const parsed = action.parse(value);
    const result = await browserService("/control", { method: "POST", body: JSON.stringify({ project, ...parsed }), signal: req.signal });
    return new Response(result.body, { status: result.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
export async function GET(req: Request) {
  try {
    localRequest(req);
    if (req.headers.get("x-axercise-client") !== "workspace") throw new AppError("Open Browser from Workspace Code", 403);
    const project = z.uuid().parse(new URL(req.url).searchParams.get("project")); projectById(project);
    const result = await browserService(`/events?project=${encodeURIComponent(project)}`, { signal: req.signal });
    if (!result.ok) throw new AppError("Browser stream unavailable", 503);
    return new Response(result.body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
  } catch (error) { return fail(error); }
}
