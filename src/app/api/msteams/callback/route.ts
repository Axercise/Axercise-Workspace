import { NextRequest, NextResponse } from "next/server";
import { localRequest } from "@/server/http";
import { completeTeamsAuthCallback } from "@/server/msteams-graph";
import { runTeamsScan } from "@/server/msteams";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = `http://${req.headers.get("host")}`;
  try {
    localRequest(req);
    const q = req.nextUrl.searchParams;
    await completeTeamsAuthCallback({
      code: q.get("code"),
      state: q.get("state"),
      cookieState: req.cookies.get("axercise_msteams_oauth")?.value,
      error: q.get("error"),
      errorDescription: q.get("error_description"),
    });
    void runTeamsScan(true).catch(() => {});
    const response = NextResponse.redirect(`${origin}/?connected=msteams`);
    response.cookies.delete("axercise_msteams_oauth");
    return response;
  } catch {
    const response = NextResponse.redirect(`${origin}/?connection_error=msteams`);
    response.cookies.delete("axercise_msteams_oauth");
    return response;
  }
}
