import { NextResponse } from "next/server";
import { fail, localRequest } from "@/server/http";
import { createTeamsAuthUrl } from "@/server/msteams-graph";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    localRequest(req);
    const origin = `http://${req.headers.get("host")}`;
    const { state, url } = createTeamsAuthUrl(origin);
    const res = NextResponse.json({ url });
    res.cookies.set("axercise_msteams_oauth", state, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: 600,
      path: "/api/msteams/callback",
    });
    return res;
  } catch (e) {
    return fail(e);
  }
}
