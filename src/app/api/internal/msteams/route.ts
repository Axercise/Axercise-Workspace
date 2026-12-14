import { NextResponse } from "next/server";
import { z } from "zod";
import { body, fail, localRequest } from "@/server/http";
import { teamsDesktopFeedback } from "@/server/msteams";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["sent", "failed", "acknowledge", "snooze"]),
  deliveryId: z.string().regex(/^[a-f0-9]{24}$/),
}).strict();

export async function POST(req: Request) {
  try {
    localRequest(req, true);
    return NextResponse.json(teamsDesktopFeedback(schema.parse(await body(req, 2000))));
  } catch (e) {
    return fail(e);
  }
}
