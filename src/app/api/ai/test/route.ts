import { body, fail, localRequest } from "@/server/http";
import { testAIModel } from "@/server/ai";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    localRequest(req);
    return Response.json(await testAIModel(await body(req, 4000)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error);
  }
}
