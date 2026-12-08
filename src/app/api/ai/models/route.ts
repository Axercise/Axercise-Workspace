import { z } from "zod";
import { fail, localRequest } from "@/server/http";
import { aiProviderId, allAIModels, providerModels } from "@/server/ai";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try {
    localRequest(req);
    const params = new URL(req.url).searchParams;
    const agent = z.enum(["hermes", "secretary", "developer"]).parse(params.get("agent") || "hermes");
    const provider = params.get("provider");
    const freeOnlyParam = params.get("freeOnly");
    const freeOnly = freeOnlyParam === "1" || freeOnlyParam === "true" ? true : freeOnlyParam === "0" || freeOnlyParam === "false" ? false : undefined;
    const result = provider ? { models: await providerModels(aiProviderId.parse(provider), agent, params.get("refresh") === "1", freeOnly === undefined ? {} : { freeOnly }), errors: [] } : await allAIModels(agent);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
