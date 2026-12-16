import { NextResponse } from "next/server";
import { z } from "zod";
import { body, fail, localRequest } from "@/server/http";
import { aiModelId, aiProviderId, usableAllAIModels, usableProviderModels } from "@/server/ai";
import { classifyErrorMessageForCache, recordModelVerification } from "@/server/ai-verify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("verify"),
    provider: aiProviderId.optional(),
    agent: z.enum(["hermes", "secretary", "developer"]).default("hermes"),
    force: z.boolean().default(false),
    freeOnly: z.boolean().optional(),
  }).strict(),
  z.object({
    action: z.literal("report"),
    provider: aiProviderId,
    model: aiModelId,
    agent: z.enum(["hermes", "secretary", "developer"]).default("hermes"),
    outcome: z.enum(["usable", "unusable", "busy"]).optional(),
    errorMessage: z.string().max(1000).optional(),
  }).strict(),
]);

export async function POST(req: Request) {
  try {
    localRequest(req);
    const value = schema.parse(await body(req, 4000));
    if (value.action === "verify") {
      const result = value.provider
        ? await usableProviderModels(value.provider, value.agent, value.force, value.freeOnly === undefined ? {} : { freeOnly: value.freeOnly })
        : await usableAllAIModels(value.agent, value.force);
      return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    const status = value.outcome ?? (value.errorMessage ? classifyErrorMessageForCache(value.errorMessage) : null);
    if (status) {
      recordModelVerification(value.provider, value.model, { status, ...(value.errorMessage ? { reason: value.errorMessage.slice(0, 200) } : {}) }, value.agent);
    }
    return NextResponse.json({ ok: true, recorded: status }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error);
  }
}
