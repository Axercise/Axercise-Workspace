"use client";

import { Moon } from "lucide-react";
import { Button } from "./ui/button";
import { openAfk } from "./ai-afk";

/** AFK button in the Code header; the overlay itself is mounted globally in the root layout. */
export function CodeAfk() {
  return <Button type="button" variant="secondary" size="sm" title="โหมด AFK (Ctrl+Alt+A) · Esc เพื่อกลับ" onClick={openAfk}><Moon size={15} aria-hidden="true" />AFK</Button>;
}
