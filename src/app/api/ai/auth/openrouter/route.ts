import { localRequest, fail, body } from "@/server/http";
import { startOpenRouterAuth } from "@/server/ai-oauth";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    localRequest(req); await body(req, 1000);
    const result = startOpenRouterAuth(req);
    return Response.json({ url: result.url }, { headers: { "Set-Cookie": result.cookie, "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
