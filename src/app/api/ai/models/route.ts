import { z } from "zod";
import { fail, localRequest } from "@/server/http";
import { aiProviderId, allAIModels, providerModels, usableAllAIModels, usableProviderModels } from "@/server/ai";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try {
    localRequest(req);
    const params = new URL(req.url).searchParams;
    const agent = z.enum(["hermes", "secretary", "developer"]).parse(params.get("agent") || "hermes");
    const provider = params.get("provider");
    const refresh = params.get("refresh") === "1";
    const usable = params.get("usable") === "1";
    const freeOnlyParam = params.get("freeOnly");
    const freeOnly = freeOnlyParam === "1" || freeOnlyParam === "true" ? true : freeOnlyParam === "0" || freeOnlyParam === "false" ? false : undefined;
    const options = freeOnly === undefined ? {} : { freeOnly };
    const result = usable
      ? (provider ? await usableProviderModels(aiProviderId.parse(provider), agent, refresh, options) : await usableAllAIModels(agent, refresh))
      : (provider ? { models: await providerModels(aiProviderId.parse(provider), agent, refresh, options), errors: [] } : await allAIModels(agent));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
