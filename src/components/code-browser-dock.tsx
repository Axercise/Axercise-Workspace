"use client";

import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { Globe } from "lucide-react";
import { CodeBrowserView } from "./code-browser";
import { Button } from "./ui/button";

export function CodeBrowser({ project, onClose }: { project: string; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const popup = useRef<Window | null>(null);
  const restore = useRef<() => void>(() => {});
  const [container, setContainer] = useState<HTMLDivElement>();
  const [ownerWindow, setOwnerWindow] = useState<Window>();
  const [detached, setDetached] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const node = document.createElement("div");
    node.className = "code-browser-portal";
    host.current?.append(node);
    setContainer(node); setOwnerWindow(window);
    const closePopup = () => popup.current?.close();
    window.addEventListener("beforeunload", closePopup);
    return () => {
      window.removeEventListener("beforeunload", closePopup);
      const child = popup.current; popup.current = null;
      child?.removeEventListener("pagehide", restore.current);
      child?.close(); node.remove();
    };
  }, []);

  function dock() {
    if (!container) return;
    const child = popup.current; popup.current = null;
    child?.removeEventListener("pagehide", restore.current);
    host.current?.append(container);
    setDetached(false); setOwnerWindow(window);
    child?.close();
  }
  function popout() {
    if (!container) return;
    if (popup.current && !popup.current.closed) { popup.current.focus(); return; }
    const child = window.open("", "_blank", "popup=yes,width=1100,height=800,resizable=yes,scrollbars=no");
    if (!child) { setMessage("เบราว์เซอร์บล็อกหน้าต่างใหม่ อนุญาต Pop-up สำหรับ Workspace แล้วลองอีกครั้ง"); return; }
    setMessage("");
    child.document.title = "Browser · Axercise Workspace";
    child.document.documentElement.className = document.documentElement.className;
    child.document.documentElement.lang = "th";
    const icon = child.document.createElement("link"); icon.rel = "icon"; icon.href = "/icon.svg";
    child.document.head.append(icon);
    for (const style of document.querySelectorAll('link[rel="stylesheet"], style')) child.document.head.append(style.cloneNode(true));
    child.document.body.className = "code-browser-window";
    // Adopt the same portal target, retaining the viewer, input drafts and SSE.
    child.document.body.append(container);
    popup.current = child; restore.current = dock;
    child.addEventListener("pagehide", restore.current, { once: true });
    setDetached(true); setOwnerWindow(child); child.focus();
  }

  return <>
    <div className={`code-browser-host${detached ? " code-browser-away" : ""}`} ref={host}>
      {detached && <><span><Globe size={15} />Browser เปิดในหน้าต่างแยก</span><Button variant="secondary" size="sm" onClick={() => popup.current?.focus()}>ไปที่ Browser</Button><Button variant="secondary" size="sm" onClick={dock}>กลับเข้าเว็บ</Button></>}
    </div>
    {container && createPortal(<CodeBrowserView project={project} ownerWindow={ownerWindow} detached={detached} onPopout={popout} onDock={dock} onClose={onClose} windowMessage={message} />, container)}
  </>;
}
