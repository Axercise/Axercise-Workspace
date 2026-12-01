import { z } from "zod";
import { AppError, body, fail, localRequest } from "@/server/http";
import { projectById } from "@/server/code-project";
import { mutateReview, reviewSnapshot } from "@/server/code-review";
export const runtime = "nodejs";
const response = (value: unknown) => Response.json(value, {headers:{"Cache-Control":"no-store"}});
function failure(error: unknown) { const result=fail(error);result.headers.set("Cache-Control","no-store");return result; }
function guard(req: Request) {
  localRequest(req);
  if(req.headers.get("x-axercise-client")!=="workspace") throw new AppError("เปิด Review จากหน้า Code ใน Workspace",403);
}
export async function GET(req: Request) {
  try { guard(req);const id=z.uuid().parse(new URL(req.url).searchParams.get("project"));return response(await reviewSnapshot(projectById(id))); }
  catch(error) {return failure(error);}
}
export async function POST(req: Request) {
  try {guard(req);return response(await mutateReview(await body(req,16000)));}
  catch(error) {return failure(error);}
}
