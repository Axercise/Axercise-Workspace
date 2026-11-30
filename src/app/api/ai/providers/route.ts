import { body, fail, localRequest } from "@/server/http";
import { aiSettings, saveAIConnection } from "@/server/ai";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try { localRequest(req); return Response.json(aiSettings(), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return fail(error); }
}
export async function POST(req: Request) {
  try { localRequest(req); return Response.json(saveAIConnection(await body(req, 12000))); }
  catch (error) { return fail(error); }
}
