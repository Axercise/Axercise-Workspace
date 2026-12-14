import { after, NextResponse } from "next/server";
import { body, fail } from "@/server/http";
import { dispatchTeamsDiscord, ingestTeamsWebhook, verifyWebhookSecret } from "@/server/msteams";

export const dynamic = "force-dynamic";

function runAfter(task: () => Promise<unknown>) {
  try { after(task); } catch { void task().catch(() => {}); }
}

export async function POST(req: Request) {
  try {
    const auth = req.headers.get("authorization") || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const provided = req.headers.get("x-axercise-teams-secret") || bearer;
    verifyWebhookSecret(provided);
    const payload = await body(req, 64_000);
    const result = await ingestTeamsWebhook(payload);
    if (result.alertCreated) runAfter(() => dispatchTeamsDiscord());
    return NextResponse.json(result);
  } catch (e) {
    return fail(e);
  }
}
