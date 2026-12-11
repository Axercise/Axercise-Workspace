import { NextResponse } from "next/server";
import { body, fail, localRequest } from "@/server/http";
import {
  buildUsageReport,
  saveUsageLimit,
  usageAgentSchema,
  usageRangeSchema,
} from "@/server/usage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    localRequest(req);
    const url = new URL(req.url);
    const range = usageRangeSchema.parse(url.searchParams.get("range") || "7d");
    const agent = usageAgentSchema.parse(url.searchParams.get("agent") || "all");
    const refresh = url.searchParams.get("refresh") === "1";
    const includeCatalog = url.searchParams.get("catalog") !== "0";
    const report = await buildUsageReport({ range, agent, refresh, includeCatalog });
    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(req: Request) {
  try {
    localRequest(req);
    const input = await body(req, 32_000);
    const limits = saveUsageLimit(input);
    return NextResponse.json({ ok: true, limits }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error);
  }
}
