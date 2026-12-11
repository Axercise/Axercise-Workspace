import { NextResponse } from "next/server";
import { z } from "zod";
import { body, fail, localRequest } from "@/server/http";
import {
  agentIdSchema,
  linkAgentHermesProfile,
  ProfileRevisionConflictError,
  readAgentProfileBundle,
  saveAgentProfileFile,
} from "@/server/agent-files";

export const dynamic = "force-dynamic";

const linkActionSchema = z.object({
  action: z.literal("link"),
  agent: agentIdSchema,
}).strict();

export async function GET(req: Request) {
  try {
    localRequest(req);
    const url = new URL(req.url);
    const agent = agentIdSchema.parse(url.searchParams.get("agent") || "hermes");
    return NextResponse.json(readAgentProfileBundle(agent), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(req: Request) {
  try {
    localRequest(req);
    const input = await body(req, 256_000);
    const saved = saveAgentProfileFile(input);
    return NextResponse.json(saved, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ProfileRevisionConflictError) {
      return NextResponse.json(
        { error: error.message, conflict: true, bundle: error.bundle },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    return fail(error);
  }
}

export async function POST(req: Request) {
  try {
    localRequest(req);
    const parsed = linkActionSchema.parse(await body(req, 16_000));
    const bundle = linkAgentHermesProfile(parsed.agent);
    return NextResponse.json({ bundle }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return fail(error);
  }
}
