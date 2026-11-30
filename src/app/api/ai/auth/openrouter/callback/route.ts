import { localRequest, fail } from "@/server/http";
import { completeOpenRouterAuth, aiAuthCompletion } from "@/server/ai-oauth";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try { localRequest(req); } catch (error) { return fail(error); }
  try { await completeOpenRouterAuth(req); return aiAuthCompletion(req, true); }
  catch { return aiAuthCompletion(req, false); }
}
