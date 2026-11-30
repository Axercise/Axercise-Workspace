import { AppError } from "./http";
import { config } from "./store";

export async function browserService(route: string, init: RequestInit = {}) {
  try {
    const result = await fetch(`http://127.0.0.1:${process.env.AXERCISE_BROWSER_PORT || "3212"}${route}`, {
      ...init, cache: "no-store", headers: { "Content-Type": "application/json", ...init.headers, Authorization: `Bearer ${config().serviceToken}` },
    });
    return result;
  } catch { throw new AppError("Browser ยังไม่พร้อม เปิด Axercise ด้วยคำสั่ง axercise restart แล้วลองใหม่", 503); }
}
