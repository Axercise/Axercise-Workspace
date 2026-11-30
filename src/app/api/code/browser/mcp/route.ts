import { z } from "zod";
import { body, fail, localRequest } from "@/server/http";
import { projectById } from "@/server/code-project";
import { browserService } from "@/server/code-browser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    localRequest(req, true);
    const project = new URL(req.url).searchParams.get("project");
    if (project) projectById(z.uuid().parse(project));
    const value = await body(req, 262144);
    const result = await browserService(`/mcp${project ? `?project=${encodeURIComponent(project)}` : ""}`, { method: "POST", body: JSON.stringify(value), signal: req.signal });
    return new Response(result.body, { status: result.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
// The bridge uses stateless Streamable HTTP. Disconnecting an AI client must
// never close the browser another client or the Workspace viewer is using.
export async function DELETE(req: Request) { try { localRequest(req, true); return new Response(null, { status: 204 }); } catch (error) { return fail(error); } }
export async function GET(req: Request) { try { localRequest(req, true); return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } }); } catch (error) { return fail(error); } }
