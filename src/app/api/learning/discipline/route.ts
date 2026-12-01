import { NextResponse } from "next/server";
import { body, fail, localRequest } from "@/server/http";
import { changeStudy } from "@/server/study-discipline";
import { queuePendingAssignmentTasks } from "@/server/learning-integrations";
import { changeReminders } from "@/server/reminders";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    localRequest(req); const result = changeStudy(await body(req, 30000));
    // Reminder failures are reported by the notification center; the saved study action remains successful.
    try { changeReminders(state => { state.lastScanAt = 0; }); } catch {}
    queuePendingAssignmentTasks(); return NextResponse.json(result);
  }
  catch (e) { return fail(e); }
}
