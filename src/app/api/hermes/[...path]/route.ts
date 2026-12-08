import { NextResponse } from "next/server";
import { body, fail, localRequest, AppError } from "@/server/http";
import { hermes } from "@/server/hermes";
import { prepareLibraryChat } from "@/server/library-chat";
import { agentById } from "@/server/hermes";
import { config } from "@/server/store";
import { isOpenRouterFreeModel } from "@/lib/ai";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ path: string[] }> };
async function proxy(req: Request, ctx: Context) {
  try {
    localRequest(req); const { path } = await ctx.params; const endpoint = path.join("/");
    if (!/^(api\/model\/options|v1\/capabilities|api\/sessions(?:\/[a-zA-Z0-9_.:-]+(?:\/(?:messages|fork|chat|chat\/stream))?)?|v1\/runs(?:\/[a-zA-Z0-9_.:-]+(?:\/(?:stop|events))?)?)$/.test(endpoint)) throw new AppError("ไม่พบเส้นทาง", 404);
    const url = new URL(req.url), agent = url.searchParams.get("agent") || "hermes"; url.searchParams.delete("agent");
    const input = ["POST", "PATCH"].includes(req.method) ? await body(req) : undefined;
    let forwarded = input;
    if (req.method === "POST" && /\/chat(?:\/stream)?$/.test(endpoint) && input && typeof input === "object" && !Array.isArray(input)) {
      const chatBody = prepareLibraryChat(input as Record<string, unknown>, agentById(agent).id);
      const requestedProvider = typeof chatBody.provider === "string" ? chatBody.provider.trim() : "";
      const requestedModel = typeof chatBody.model === "string" ? chatBody.model.trim() : "";
      if (requestedProvider === "openrouter" && config().aiProviders?.openrouter?.freeOnly && requestedModel && !isOpenRouterFreeModel(requestedModel)) {
        throw new AppError("เปิดโหมด OpenRouter เฉพาะโมเดล :free อยู่ กรุณาเลือกโมเดลที่ลงท้ายด้วย :free หรือ openrouter/free (หรือปิดโหมดเฉพาะฟรีในตั้งค่า)", 400);
      }
      // Pin both provider and model across turns so Hermes never drops an explicit
      // provider override on turn 2+ and falls back to the gateway's default provider.
      if (requestedProvider && requestedModel && chatBody.require_model_lock === undefined) {
        chatBody.require_model_lock = true;
      }
      forwarded = chatBody;
    }
    const payload = forwarded === undefined ? undefined : JSON.stringify(forwarded);
    const response = await hermes(agent, `${endpoint}${url.searchParams.size ? `?${url.searchParams}` : ""}`, { method: req.method, body: payload, signal: req.signal });
    const type = response.headers.get("content-type") || "application/json";
    return new Response(response.body, { status: response.status, headers: { "Content-Type": type, "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
  } catch (e) { return fail(e); }
}
export const GET = proxy; export const POST = proxy; export const PATCH = proxy; export const DELETE = proxy;
