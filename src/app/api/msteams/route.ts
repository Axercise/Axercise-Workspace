import { after, NextResponse } from "next/server";
import { z } from "zod";
import { body, fail, localRequest } from "@/server/http";
import {
  addTestTeamsAlert,
  disconnectTeamsAccount,
  dispatchTeamsDiscord,
  rotateTeamsWebhookSecret,
  runTeamsScan,
  teamsFeed,
  updateTeamsAlert,
  updateTeamsConnectionConfig,
  updateTeamsSettings,
} from "@/server/msteams";
import { pollTeamsDeviceCode, startTeamsDeviceCode } from "@/server/msteams-graph";

export const dynamic = "force-dynamic";

function runAfter(task: () => Promise<unknown>) {
  try { after(task); } catch { void task().catch(() => {}); }
}

export async function GET(req: Request) {
  try {
    localRequest(req);
    return NextResponse.json(teamsFeed());
  } catch (e) {
    return fail(e);
  }
}

const alertActionSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  action: z.enum(["acknowledge", "snooze", "dismiss", "resume"]),
  minutes: z.number().int().min(1).max(1440).optional(),
}).strict();

export async function PATCH(req: Request) {
  try {
    localRequest(req);
    const value = alertActionSchema.parse(await body(req, 2000));
    updateTeamsAlert(value.id, value.action, value.minutes);
    return NextResponse.json(teamsFeed());
  } catch (e) {
    return fail(e);
  }
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refresh") }).strict(),
  z.object({ action: z.literal("scan") }).strict(),
  z.object({ action: z.literal("test"), urgency: z.enum(["important", "urgent"]).optional() }).strict(),
  z.object({ action: z.literal("disconnect") }).strict(),
  z.object({ action: z.literal("rotate-webhook-secret") }).strict(),
  z.object({ action: z.literal("device-code-start") }).strict(),
  z.object({ action: z.literal("device-code-poll") }).strict(),
  z.object({ action: z.literal("settings"), settings: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal("save-config"), config: z.record(z.string(), z.unknown()) }).strict(),
]);

export async function POST(req: Request) {
  try {
    localRequest(req);
    const value = postSchema.parse(await body(req, 32000));
    switch (value.action) {
      case "save-config":
        return NextResponse.json(updateTeamsConnectionConfig(value.config));
      case "disconnect":
        return NextResponse.json(disconnectTeamsAccount());
      case "rotate-webhook-secret":
        return NextResponse.json(rotateTeamsWebhookSecret());
      case "device-code-start":
        return NextResponse.json(await startTeamsDeviceCode());
      case "device-code-poll": {
        const result = await pollTeamsDeviceCode();
        if (result.status === "connected") runAfter(() => runTeamsScan(true));
        return NextResponse.json({ ...result, feed: teamsFeed() });
      }
      case "settings":
        return NextResponse.json(updateTeamsSettings(value.settings));
      case "test": {
        const alert = addTestTeamsAlert(value.urgency || "important");
        runAfter(() => dispatchTeamsDiscord());
        return NextResponse.json({ ...teamsFeed(), testAlertId: alert.id });
      }
      case "refresh":
      case "scan": {
        const scan = await runTeamsScan(true);
        runAfter(() => dispatchTeamsDiscord());
        return NextResponse.json({ ...teamsFeed(), scan });
      }
    }
  } catch (e) {
    return fail(e);
  }
}
