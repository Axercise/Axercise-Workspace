"use client";

import { useEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowUp, ChevronDown, ChevronRight, Code2, FileCode2, FilePlus2, Folder, FolderOpen, FolderPlus, GitBranch, GitCompareArrows, Globe, Loader2, Moon, MoreHorizontal, PictureInPicture2, Radio, Save, ShieldCheck, Sparkles, Terminal, X } from "lucide-react";
import { api } from "@/lib/client";
import type { CodeEntry, CodeFile, CodeFolderListing, CodeProject, CodeVersion } from "@/lib/code-project";
import { AppMenu, WorkspaceBack } from "./app-menu";
import { openAfk } from "./ai-afk";
import { CodeEditor } from "./code-editor";
import { CodeFollow } from "./code-follow";
import { CodeGit } from "./code-git";
import { CodeReview } from "./code-review";
import { CodeBrowser } from "./code-browser-dock";
import { CodeAfk } from "./code-afk";
import { TerminalDock } from "./terminal-dock";
import { CodeResizeHandle, useCodePanelSize } from "./code-resize";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import type { FloatingCodeView } from "./code-session";
import "./code-workspace.css";

const endpoint = "/api/code";
function get<T>(action: string, project?: string, path?: string, version?: string) {
  const query = new URLSearchParams({ action });
  if (project) query.set("project", project);
  if (path) query.set("path", path);
  if (version) query.set("version", version);
  return api<T>(endpoint + "?" + query);
}
const post = <T,>(value: object) => api<T>(endpoint, { method: "POST", body: JSON.stringify(value) });

type Tab = CodeFile & { draft: string };
type Comparison = { path: string; title: string; original: string; disk?: CodeFile };
type Proposal = { path: string; before: string; content: string; summary: string };
type MobileCodeView = "terminal" | "code" | "files" | "browser" | "tools";
const nameOf = (file: string) => file.split("/").at(-1) || file;
const dirty = (tab: Tab) => tab.draft !== tab.content;

function useMobileCodeViewport(floating: boolean) {
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const updateMedia = () => setIsMobile(query.matches);
    updateMedia();
    query.addEventListener("change", updateMedia);
    return () => query.removeEventListener("change", updateMedia);
  }, []);

  useEffect(() => {
    if (floating || !isMobile || !window.visualViewport) {
      setViewportHeight(undefined);
      setKeyboardOpen(false);
      return;
    }
    const vv = window.visualViewport;
    let wasKeyboardOpen = false;
    const sync = () => {
      const height = Math.round(vv.height);
      const nextKeyboardOpen = window.innerHeight - vv.height > 130;
      setViewportHeight(height > 200 ? height : undefined);
      setKeyboardOpen(nextKeyboardOpen);
      // Clear lingering xterm textarea focus on Android after dismissing the soft keyboard.
      if (wasKeyboardOpen && !nextKeyboardOpen) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.classList.contains("xterm-helper-textarea")) active.blur();
      }
      wasKeyboardOpen = nextKeyboardOpen;
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [floating, isMobile]);

  return { isMobile, viewportHeight, keyboardOpen };
}

export function CodeWorkspace({ floating = false, floatingView = "terminal", onProjectChange, onMinimize, onExit }: {
  floating?: boolean;
  floatingView?: FloatingCodeView;
  onProjectChange?: (project?: CodeProject) => void;
  onMinimize?: () => void;
  onExit?: () => void;
}) {
  const { isMobile, viewportHeight, keyboardOpen } = useMobileCodeViewport(floating);
  const [recent, setRecent] = useState<CodeProject[]>([]);
  const [project, setProject] = useState<CodeProject>();
  const [directory, setDirectory] = useState("");
  const [choosing, setChoosing] = useState(false);
  const directoryInput = useRef<HTMLInputElement>(null);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseBusy, setBrowseBusy] = useState(false);
  const [listing, setListing] = useState<CodeFolderListing>();
  const [browsePath, setBrowsePath] = useState("");
  const [browseError, setBrowseError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(true);
  const [message, setMessage] = useState("");
  const [hasDrafts, setHasDrafts] = useState(false);
  const currentDrafts = useRef(false);
  useEffect(() => { currentDrafts.current = hasDrafts; }, [hasDrafts]);
  useEffect(() => { onProjectChange?.(project); }, [project, onProjectChange]);
  useEffect(() => { if (floating) setBrowseOpen(false); }, [floating]);
  const leave: ComponentProps<typeof Link>["onNavigate"] = event => {
    if (currentDrafts.current && !confirm("ปิดหน้า Code และ Terminal และละทิ้งการแก้ไขที่ยังไม่เซฟ?")) { event.preventDefault(); return; }
    onExit?.();
  };

  useEffect(() => {
    get<CodeProject[]>("projects").then(setRecent).catch(error => setMessage(error.message));
  }, []);

  async function browse(target?: string) {
    setBrowseBusy(true);
    setBrowseError("");
    try {
      const query = new URLSearchParams({ action: "folders" });
      if (target) query.set("directory", target);
      const result = await api<CodeFolderListing>(endpoint + "?" + query);
      setListing(result);
      setBrowsePath(result.directory);
    } catch (error) { setBrowseError((error as Error).message); }
    finally { setBrowseBusy(false); }
  }

  async function openFolder(target: string) {
    setChoosing(true);
    setMessage("");
    setBrowseError("");
    try {
      const next = await post<CodeProject>({ action: "open", directory: target });
      if (next.id !== project?.id && currentDrafts.current && !confirm("เปลี่ยนโปรเจกต์และละทิ้งการแก้ไขที่ยังไม่เซฟ?")) return;
      setRecent(items => [next, ...items.filter(item => item.id !== next.id)].slice(0, 30));
      setProject(next);
      setDirectory(next.directory);
      setPickerOpen(false);
      setBrowseOpen(false);
    } catch (error) { (browseOpen ? setBrowseError : setMessage)((error as Error).message); }
    finally { setChoosing(false); }
  }

  function togglePicker() {
    setPickerOpen(open => {
      const next = !open;
      if (next) requestAnimationFrame(() => directoryInput.current?.focus());
      return next;
    });
  }

  return <main
    className="code-workspace"
    role={floating ? "region" : undefined}
    aria-label="ตัวแก้โค้ดและ Terminal"
    data-keyboard-open={keyboardOpen ? "true" : undefined}
    style={!floating && viewportHeight ? { "--code-vh": `${viewportHeight}px` } as CSSProperties : undefined}
  >
    {!floating && <a className="skip-link" href={project ? "#code-main-area" : "#code-picker-section"}>ข้ามไปยังเนื้อหาหลัก</a>}
    <header className="code-header">
      <div className="code-header-brand">
        <WorkspaceBack onNavigate={leave} />
        <h1 title={project ? project.directory : "Code"}><Code2 size={22} aria-hidden="true" /><span>{isMobile && project ? project.name : "Code"}</span></h1>
      </div>
      <div className="code-header-actions">
        <Link className="button button-secondary button-sm code-desktop-only" href="/" onNavigate={onMinimize} title="ใช้หน้าอื่นโดยเก็บ Code และ CLI เป็นหน้าต่างลอย"><PictureInPicture2 size={16} aria-hidden="true" />ย่อเป็นหน้าต่าง</Link>
        <span className="code-desktop-only"><CodeAfk /></span>
        {project && <Button variant="secondary" size="sm" aria-expanded={pickerOpen} disabled={choosing} onClick={togglePicker}><FolderOpen size={16} aria-hidden="true" /><span className="code-header-btn-text">เปลี่ยนโปรเจกต์</span></Button>}
        <AppMenu current="code" compact onNavigate={leave} />
      </div>
    </header>
    {pickerOpen && <section id="code-picker-section" tabIndex={-1} className="code-picker" aria-label="เปิดโปรเจกต์บนเครื่อง">
      <form onSubmit={event => { event.preventDefault(); void openFolder(directory); }}>
        <label className="field"><span>ตำแหน่งโฟลเดอร์โปรเจกต์</span><input ref={directoryInput} value={directory} onChange={event => setDirectory(event.target.value)} placeholder="C:\Projects\my-app" /></label>
        <Button type="submit" disabled={choosing || !directory.trim()}>เปิดโปรเจกต์</Button>
        <Button type="button" variant="secondary" disabled={choosing} onClick={() => { setBrowsePath(directory); setBrowseOpen(true); void browse(directory.trim() || undefined); }}><FolderOpen size={16} />เลือกโฟลเดอร์</Button>
      </form>
      {recent.length > 0 && <label className="field code-recent"><span>โปรเจกต์ล่าสุด</span><select value={recent.some(item => item.directory === directory) ? directory : ""} onChange={event => { const next = event.target.value; setDirectory(next); if (isMobile && next) void openFolder(next); }}>
        <option value="">เลือกโปรเจกต์</option>{recent.map(item => <option key={item.id} value={item.directory}>{item.name} · {item.directory}</option>)}
      </select></label>}
      <p role="status">{message}</p>
    </section>}
    <Modal open={browseOpen} onOpenChange={value => { if (!choosing) setBrowseOpen(value); }} title="เลือกโฟลเดอร์โปรเจกต์" className="code-folder-dialog">
      <div className="code-folder-body">
        <form className="code-folder-address" onSubmit={event => { event.preventDefault(); void browse(browsePath.trim() || undefined); }}>
          <label className="field"><span>ตำแหน่งที่ต้องการเปิด</span><input value={browsePath} placeholder="C:\Projects" onChange={event => setBrowsePath(event.target.value)} /></label>
          <Button variant="secondary" type="submit" disabled={browseBusy || choosing}>ไปที่</Button>
        </form>
        <div className="code-folder-nav">
          <Button variant="secondary" size="sm" disabled={browseBusy || choosing || !listing?.parent} onClick={() => void browse(listing?.parent ?? undefined)}><ArrowUp size={15} />ขึ้นหนึ่งระดับ</Button>
          <Button variant="ghost" size="sm" disabled={browseBusy || choosing} onClick={() => void browse()}>โฟลเดอร์ผู้ใช้</Button>
        </div>
        {browseError && <p role="alert">{browseError}</p>}
        {browseBusy ? <p role="status">กำลังอ่านโฟลเดอร์…</p> : <div className="code-folder-list" aria-label="รายการโฟลเดอร์">
          {listing?.folders.map(item => <button type="button" key={item.directory} onClick={() => void browse(item.directory)} disabled={choosing}><Folder size={16} /><span>{item.name}</span><ChevronRight size={15} /></button>)}
          {listing && !listing.folders.length && <p>ไม่มีโฟลเดอร์ย่อย</p>}
        </div>}
      </div>
      <div className="modal-footer"><span className="code-folder-selected" title={listing?.directory}>{listing?.directory}</span><Button disabled={browseBusy || choosing || !!browseError || !listing?.selectable} onClick={() => { if (listing) void openFolder(listing.directory); }}>ใช้โฟลเดอร์นี้</Button></div>
    </Modal>
    {project ? <ProjectEditor key={project.id} project={project} floating={floating} floatingView={floatingView} isMobile={isMobile} onEditState={setHasDrafts} onOpenRoot={openFolder} onTogglePicker={togglePicker} onMinimize={onMinimize} /> : <div className="code-empty"><FolderOpen size={34} /><p>เลือกโฟลเดอร์เพื่อเปิดไฟล์ในโปรเจกต์</p></div>}
  </main>;
}

function ProjectEditor({ project, floating, floatingView, isMobile, onEditState, onOpenRoot, onTogglePicker, onMinimize }: {
  project: CodeProject;
  floating: boolean;
  floatingView: FloatingCodeView;
  isMobile: boolean;
  onEditState: (open: boolean) => void;
  onOpenRoot: (root: string) => void;
  onTogglePicker: () => void;
  onMinimize?: () => void;
}) {
  const layout = useRef<HTMLDivElement>(null);
  const explorer = useRef<HTMLElement>(null);
  const [explorerWidth, setExplorerWidth] = useCodePanelSize("axercise-code-explorer-width-v1");
  const [terminalPanel, setTerminalPanel] = useState<"closed" | "visible" | "hidden">(() => (!floating && isMobile) ? "visible" : "closed");
  const [mobileView, setMobileView] = useState<MobileCodeView>("terminal");
  useEffect(() => { if (floating && floatingView === "terminal") setTerminalPanel("visible"); }, [floating, floatingView]);
  useEffect(() => {
    if (!floating && isMobile && mobileView === "terminal" && terminalPanel === "hidden") setTerminalPanel("visible");
  }, [floating, isMobile, mobileView, terminalPanel]);

  const [tree, setTree] = useState<Record<string, CodeEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [folder, setFolder] = useState("");
  const [tabs, setTabs] = useState<Tab[]>([]);
  const liveDrafts = useRef(new Map<string, string>());
  const [selected, setSelected] = useState("");
  const [history, setHistory] = useState<{ path: string; items: CodeVersion[] }>();
  const [diff, setComparison] = useState<Comparison>();
  const [proposal, setProposal] = useState<Proposal>();
  const [instruction, setInstruction] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserWidth, setBrowserWidth] = useCodePanelSize("axercise.code.browserWidth");
  const browserContainer = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(false);
  const [followPath, setFollowPath] = useState("");
  const [followInitialFile, setFollowInitialFile] = useState("");
  const [followRequest, setFollowRequest] = useState<{ path: string; token: number }>();
  const [creating, setCreating] = useState<CodeEntry["kind"]>();
  const [entryName, setEntryName] = useState("");
  const [message, setMessage] = useState("");
  const tab = tabs.find(item => item.path === selected);
  const versions = history?.path === selected ? history.items : undefined;
  const comparison = diff?.path === selected ? diff : undefined;
  const suggested = proposal?.path === selected ? proposal : undefined;
  const unsaved = tabs.some(dirty);
  const mobileSingleMode = !floating && isMobile;

  useEffect(() => { onEditState(unsaved); }, [unsaved, onEditState]);
  useEffect(() => {
    if (!unsaved) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [unsaved]);

  useEffect(() => {
    let active = true;
    get<CodeEntry[]>("list", project.id).then(entries => { if (active) setTree({ "": entries }); }).catch(error => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [project.id]);

  async function run(action: () => Promise<void>) {
    setMessage("");
    try { await action(); } catch (error) { setMessage((error as Error).message); }
  }

  async function loadFolder(target: string) {
    const entries = await get<CodeEntry[]>("list", project.id, target);
    setTree(value => ({ ...value, [target]: entries }));
  }

  function select(file: string) {
    setSelected(file);
    setComparison(undefined);
    setHistory(undefined);
  }

  async function openFile(file: string) {
    if (mobileSingleMode) setMobileView("code");
    if (following) { setFollowRequest({ path: file, token: Date.now() }); return; }
    select(file);
    if (tabs.some(item => item.path === file && dirty(item))) return;
    const result = await get<CodeFile>("file", project.id, file);
    setTabs(items => {
      const existing = items.find(item => item.path === file);
      if (existing && dirty(existing)) return items;
      liveDrafts.current.delete(file);
      return existing ? items.map(item => item.path === file ? { ...result, draft: result.content } : item) : [...items, { ...result, draft: result.content }];
    });
  }

  function closeFile(file: Tab) {
    if (dirty(file) && !confirm("ปิดแท็บและละทิ้งการแก้ไขที่ยังไม่เซฟ?")) return;
    const rest = tabs.filter(item => item.path !== file.path);
    liveDrafts.current.delete(file.path);
    setTabs(rest);
    if (selected === file.path) select(rest.at(-1)?.path ?? "");
  }

  async function save() {
    if (!tab || saving || suggested || following) return;
    const draft = liveDrafts.current.get(tab.path) ?? tab.draft;
    if (draft === tab.content) return;
    setSaving(true);
    await run(async () => {
      const file = await post<CodeFile>({ action: "save", project: project.id, path: tab.path, revision: tab.revision, content: draft });
      setTabs(items => items.map(item => item.path === file.path ? { ...item, ...file } : item));
      setMessage("บันทึก " + nameOf(file.path) + " ลงดิสก์แล้ว");
      if (!comparison) setHistory(undefined);
    });
    setSaving(false);
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (!(event.target instanceof HTMLElement) || !event.target.closest(".code-workspace") || event.target.closest(".code-terminal")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
    }
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  });

  async function compare(id: string) {
    if (!tab) return;
    if (id === "disk") {
      const disk = await get<CodeFile>("file", project.id, tab.path);
      setComparison({ path: tab.path, title: "ไฟล์บนดิสก์", original: disk.content, disk });
    } else {
      const result = await get<{ content: string }>("version", project.id, tab.path, id);
      setComparison({ path: tab.path, title: versions?.find(item => item.id === id)?.label || "ก่อนแก้", original: result.content });
    }
  }

  async function generate() {
    if (!tab || !instruction.trim() || generating) return;
    setGenerating(true);
    await run(async () => {
      const result = await post<{ content: string; summary: string }>({ action: "propose", project: project.id, path: tab.path, content: tab.draft, instruction });
      setProposal({ ...result, before: tab.draft, path: tab.path });
    });
    setGenerating(false);
  }

  async function createEntry() {
    if (!creating || !entryName.trim()) return;
    if (/[\\/]/.test(entryName)) throw new Error("ใส่ชื่อไฟล์หรือโฟลเดอร์ทีละชื่อ");
    const file = folder ? folder + "/" + entryName.trim() : entryName.trim();
    await post({ action: "create", kind: creating, project: project.id, path: file });
    const parent = file.split("/").slice(0, -1).join("/");
    await loadFolder(parent);
    if (parent) setExpanded(items => new Set([...items, parent]));
    if (creating === "file") await openFile(file);
    setCreating(undefined);
    setEntryName("");
  }

  function updateDraft(file: string, draft: string) {
    liveDrafts.current.set(file, draft);
    setTabs(items => items.map(item => item.path === file ? { ...item, draft } : item));
  }

  async function toggleFollow() {
    if (!following) {
      setFollowInitialFile(selected);
      setFollowRequest(undefined);
      setFollowPath(selected);
      setFollowing(true);
      if (mobileSingleMode) setMobileView("code");
      return;
    }
    setFollowing(false);
    if (!followPath) return;
    select(followPath);
    // Restore the ordinary editor without touching an unsaved draft. A clean
    // tab can adopt the latest disk revision after the live preview closes.
    if (tabs.some(item => item.path === followPath && dirty(item))) return;
    const file = await get<CodeFile>("file", project.id, followPath);
    setTabs(items => {
      const existing = items.find(item => item.path === file.path);
      if (existing && dirty(existing)) return items;
      liveDrafts.current.delete(file.path);
      return existing ? items.map(item => item.path === file.path ? { ...file, draft: file.content } : item) : [...items, { ...file, draft: file.content }];
    });
  }

  useEffect(() => {
    if (!following || !followPath) return;
    const parts = followPath.split("/").slice(0, -1);
    const parents = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
    setExpanded(value => new Set([...value, ...parents]));
    void Promise.all(["", ...parents].map(loadFolder)).catch(() => {});
  }, [following, followPath, project.id]);

  async function refreshAfterGit(changed: boolean) {
    if (!changed) return;
    setFollowing(false); setComparison(undefined); setHistory(undefined); setProposal(undefined);
    await Promise.all(["", ...expanded].map(target => loadFolder(target).catch(() => {})));
    const updated = await Promise.all(tabs.map(async item => {
      if (dirty(item)) return item;
      try { const file = await get<CodeFile>("file", project.id, item.path); liveDrafts.current.delete(item.path); return { ...file, draft: file.content }; }
      catch { return undefined; }
    }));
    const remaining = updated.filter((item): item is Tab => !!item);
    setTabs(current => [...current.filter(dirty), ...remaining.filter(item => !current.some(old => old.path === item.path && dirty(old)))]);
    if (!remaining.some(item => item.path === selected)) select(remaining.at(-1)?.path || "");
    setMessage("อัปเดตไฟล์จาก Git แล้ว");
  }

  function switchMobileView(next: MobileCodeView) {
    setMobileView(next);
    if (next === "terminal") setTerminalPanel("visible");
    if (next === "browser") setBrowserOpen(true);
  }

  function rows(target: string, depth: number) {
    return tree[target]?.map(entry => <div key={entry.path}>
      <button className={`code-tree-row${entry.path === (following ? followPath : selected) || entry.path === folder ? " selected" : ""}`}
        style={{ paddingLeft: 10 + depth * 15 }} title={entry.path}
        aria-expanded={entry.kind === "folder" ? expanded.has(entry.path) : undefined}
        onClick={() => void run(async () => {
          if (entry.kind === "file") { await openFile(entry.path); return; }
          setFolder(entry.path);
          if (expanded.has(entry.path)) setExpanded(items => new Set([...items].filter(item => item !== entry.path)));
          else {
            if (!tree[entry.path]) await loadFolder(entry.path);
            setExpanded(items => new Set([...items, entry.path]));
          }
        })}>
        {entry.kind === "folder" ? <>{expanded.has(entry.path) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Folder size={15} /></> : <FileCode2 size={15} />}
        <span>{entry.name}</span>
      </button>
      {expanded.has(entry.path) && rows(entry.path, depth + 1)}
    </div>);
  }

  const terminalHidden = mobileSingleMode
    ? mobileView !== "terminal"
    : terminalPanel === "hidden" || (floating && floatingView === "code");

  return <div className="code-layout" ref={layout} data-mobile-view={mobileSingleMode ? mobileView : undefined} style={explorerWidth === undefined ? undefined : { "--code-explorer-width": `${explorerWidth}px` } as CSSProperties}>
    <aside className="code-explorer" ref={explorer} aria-label="ไฟล์โปรเจกต์">
      <div className="code-explorer-head">
        <button className="code-project-name" onClick={() => setFolder("")} title={project.directory}><FolderOpen size={18} /><strong>{project.name}</strong></button>
        <button className="icon-button" aria-label="สร้างไฟล์" title="สร้างไฟล์" onClick={() => setCreating("file")}><FilePlus2 size={16} /></button>
        <button className="icon-button" aria-label="สร้างโฟลเดอร์" title="สร้างโฟลเดอร์" onClick={() => setCreating("folder")}><FolderPlus size={16} /></button>
      </div>
      <small className="code-current-folder" title={folder}>{folder || "โฟลเดอร์หลัก"}</small>
      {creating && <form className="code-create" onSubmit={event => { event.preventDefault(); void run(createEntry); }}>
        <input aria-label={creating === "file" ? "ชื่อไฟล์ใหม่" : "ชื่อโฟลเดอร์ใหม่"} autoFocus value={entryName} onChange={event => setEntryName(event.target.value)} placeholder={creating === "file" ? "index.ts" : "src"} />
        <Button size="sm" disabled={!entryName.trim()}>สร้าง</Button>
        <button type="button" className="icon-button" aria-label="ยกเลิกสร้าง" onClick={() => setCreating(undefined)}><X size={14} /></button>
      </form>}
      <div className="code-tree">{rows("", 0)}</div>
      <Button variant="ghost" size="sm" onClick={() => void run(async () => { await Promise.all(["", ...expanded].map(loadFolder)); })}>โหลดรายการไฟล์ใหม่</Button>
    </aside>
    <CodeResizeHandle label="ปรับความกว้างโฟลเดอร์" axis="width"
      measure={() => explorer.current?.getBoundingClientRect().width || 260}
      bounds={() => ({ min: 110, max: Math.max(110, Math.min(650, (layout.current?.clientWidth || window.innerWidth) - 320)) })}
      onChange={setExplorerWidth} />
    <section id="code-main-area" tabIndex={-1} className="code-main" aria-label="ตัวแก้โค้ด">
      <div className="code-project-actions"><Button variant="secondary" size="sm" onClick={() => setGitOpen(true)}><GitBranch size={15} />Git / Versions</Button><Button variant="secondary" size="sm" onClick={() => setReviewOpen(true)}><ShieldCheck size={15} />ตรวจงาน → main</Button><Button variant="secondary" size="sm" aria-expanded={terminalPanel === "visible"} onClick={() => setTerminalPanel(value => value === "visible" ? "hidden" : "visible")}><Terminal size={16} />Terminal</Button><Button variant={following ? "default" : "secondary"} size="sm" aria-pressed={following} onClick={() => void run(toggleFollow)}><Radio size={15} />{following ? "ปิดติดตาม AI" : "ติดตาม AI"}</Button><Button variant={browserOpen ? "default" : "secondary"} size="sm" aria-expanded={browserOpen} onClick={() => setBrowserOpen(value => !value)}><Globe size={15} />Browser</Button></div>
      <div className="code-editor-browser">
      <div className="code-editing-area">
      {following && <CodeFollow project={project.id} initialFile={followInitialFile} requestedFile={followRequest} onFileChange={setFollowPath} />}
      {!following && tabs.length > 0 && <div className="code-tabs" role="group" aria-label="ไฟล์ที่เปิด">
        {tabs.map(item => <div key={item.path} className={item.path === selected ? "selected" : ""}>
          <button title={item.path} aria-pressed={item.path === selected} onClick={() => void run(() => openFile(item.path))}>{dirty(item) ? "● " : ""}{nameOf(item.path)}</button>
          <button title="ปิดแท็บ" aria-label={"ปิด " + nameOf(item.path)} onClick={() => closeFile(item)}><X size={14} /></button>
        </div>)}
      </div>}
      {!following && (tab ? <>
        <div className="code-tools">
          <span title={tab.path}>{tab.path}</span>
          <Button size="sm" disabled={saving || !dirty(tab) || !!suggested} onClick={() => void save()}><Save size={15} />เซฟ <kbd>Ctrl+S</kbd></Button>
          <Button variant="secondary" size="sm" aria-expanded={!!versions} onClick={() => void run(async () => {
            if (versions) { setHistory(undefined); setComparison(undefined); }
            else setHistory({ path: tab.path, items: await get<CodeVersion[]>("versions", project.id, tab.path) });
          })}><GitCompareArrows size={15} aria-hidden="true" />Diff</Button>
          <Button variant="secondary" size="sm" aria-expanded={aiOpen} onClick={() => setAiOpen(value => !value)}><Sparkles size={15} aria-hidden="true" />Developer</Button>
          {mobileSingleMode && <Button variant="ghost" size="sm" onClick={() => switchMobileView("files")}><Folder size={15} aria-hidden="true" />ไฟล์</Button>}
        </div>
        {versions && <div className="code-versions">
          <label className="field"><span>เทียบกับ</span><select defaultValue="" onChange={event => { if (event.target.value) void run(() => compare(event.target.value)); else setComparison(undefined); }}>
            <option value="">เลือกเวอร์ชัน</option><option value="disk">ไฟล์บนดิสก์</option>{versions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <Button variant="secondary" size="sm" onClick={() => void run(async () => {
            await post({ action: "checkpoint", project: project.id, path: tab.path });
            setHistory({ path: tab.path, items: await get<CodeVersion[]>("versions", project.id, tab.path) });
            setMessage("บันทึกจุดเทียบจากไฟล์บนดิสก์แล้ว");
          })}>เก็บจุดเทียบก่อนแก้</Button>
          {comparison?.disk && comparison.disk.revision !== tab.revision && <Button variant="secondary" size="sm" onClick={() => {
            const disk = comparison.disk!;
            setTabs(items => items.map(item => item.path === disk.path ? { ...item, ...disk } : item));
            setMessage("ใช้ไฟล์บนดิสก์เป็นฐานแล้ว ตรวจ Diff และเซฟได้");
          }}>ใช้ไฟล์บนดิสก์เป็นฐาน</Button>}
        </div>}
        {aiOpen && <form className="code-ai" onSubmit={event => { event.preventDefault(); void generate(); }}>
          <label className="field"><span>ให้ Developer เสนอการแก้ไฟล์นี้</span><input value={instruction} maxLength={6000} onChange={event => setInstruction(event.target.value)} placeholder="เช่น เพิ่มการตรวจค่าก่อนบันทึก" /></label>
          <Button size="sm" disabled={generating || !instruction.trim() || tab.draft.length > 48000}>{generating && <Loader2 size={15} className="spin" />}เสนอการแก้</Button>
          <small>{tab.draft.length > 48000 ? "เลือกไฟล์ที่มีขนาดไม่เกิน 48,000 ตัวอักษรเพื่อส่งให้ AI" : "ส่งคำขอกับเนื้อหาแท็บนี้ไปยังผู้ให้บริการ AI ที่เชื่อมไว้"}</small>
        </form>}
        {suggested && <div className="code-proposal">
          <p>{suggested.summary || "Developer เสนอเวอร์ชันใหม่สำหรับไฟล์นี้"}</p>
          <Button size="sm" disabled={tab.draft !== suggested.before} onClick={() => { updateDraft(tab.path, suggested.content); setProposal(undefined); }}>นำไปใช้กับแท็บ</Button>
          <Button variant="ghost" size="sm" onClick={() => setProposal(undefined)}>ปิดข้อเสนอ</Button>
          {tab.draft !== suggested.before && <small>แท็บเปลี่ยนจากตอนส่งคำขอ ให้เสนอการแก้ใหม่เพื่อใช้เนื้อหาล่าสุด</small>}
        </div>}
        {(suggested || comparison) && <div className="code-diff-labels"><span>{suggested ? "ก่อนแก้" : comparison?.title}</span><span>{suggested ? "ข้อเสนอจาก Developer" : "โค้ดปัจจุบัน"}</span></div>}
        <CodeEditor key={tab.path} path={tab.path} value={suggested?.content ?? tab.draft} original={suggested?.before ?? comparison?.original} readOnly={!!suggested} inlineDiff={mobileSingleMode} compact={mobileSingleMode} onChange={value => { if (!suggested) updateDraft(tab.path, value); }} />
      </> : <div className="code-empty">
        <FileCode2 size={34} />
        <p>{selected ? "กำลังเปิดไฟล์ หรือไฟล์นี้เปิดไม่ได้" : floating ? "ขยายกลับหน้า Code เพื่อเลือกไฟล์" : mobileSingleMode ? "ยังไม่ได้เปิดไฟล์โค้ด" : "เลือกไฟล์จากรายการทางซ้าย"}</p>
        {mobileSingleMode && <div className="code-empty-actions">
          <Button size="sm" onClick={() => switchMobileView("files")}><Folder size={15} aria-hidden="true" />เปิดรายการไฟล์</Button>
          <Button variant="secondary" size="sm" onClick={() => void run(toggleFollow)}><Radio size={15} aria-hidden="true" />ติดตาม AI</Button>
        </div>}
      </div>)}
      </div>
      {browserOpen && <><CodeResizeHandle label="ปรับความกว้าง Browser" axis="width" reverse
        measure={() => browserContainer.current?.getBoundingClientRect().width || 480}
        bounds={() => ({ min: 280, max: Math.max(280, (layout.current?.clientWidth || 1000) * .75) })}
        onChange={setBrowserWidth} /><div className="code-browser-container" ref={browserContainer} style={browserWidth === undefined ? undefined : { "--code-browser-width": `${browserWidth}px` } as CSSProperties}><CodeBrowser project={project.id} onClose={() => { setBrowserOpen(false); if (mobileSingleMode) setMobileView("terminal"); }} /></div></>}
      </div>
      {mobileSingleMode && mobileView === "tools" && <div className="code-mobile-tools" aria-label="เครื่องมือเพิ่มเติมของโปรเจกต์">
        <div className="code-mobile-tools-head">
          <strong>{project.name}</strong>
          <small>{project.directory}</small>
        </div>
        <div className="code-mobile-tools-grid">
          <button type="button" onClick={() => setGitOpen(true)}><GitBranch size={18} aria-hidden="true" /><span><strong>Git / Versions</strong><small>Stage, Commit, Branch และ Diff</small></span></button>
          <button type="button" onClick={() => setReviewOpen(true)}><ShieldCheck size={18} aria-hidden="true" /><span><strong>ตรวจงาน → main</strong><small>รัน test/build และตรวจ Diff ก่อนรับงาน</small></span></button>
          <button type="button" className={following ? "active" : ""} onClick={() => void run(toggleFollow)}><Radio size={18} aria-hidden="true" /><span><strong>{following ? "ปิดติดตาม AI" : "ติดตาม AI"}</strong><small>เปิดดูบรรทัดล่าสุดที่ AI แก้แบบเรียลไทม์</small></span></button>
          <button type="button" onClick={onTogglePicker}><FolderOpen size={18} aria-hidden="true" /><span><strong>เปลี่ยนโปรเจกต์</strong><small>สลับโฟลเดอร์โปรเจกต์บนคอม</small></span></button>
          <Link href="/" onNavigate={onMinimize}><PictureInPicture2 size={18} aria-hidden="true" /><span><strong>ย่อเป็นหน้าต่างลอย</strong><small>ใช้หน้าอื่นโดยเก็บ Terminal ไว้</small></span></Link>
          <button type="button" onClick={openAfk}><Moon size={18} aria-hidden="true" /><span><strong>โหมด AFK</strong><small>เปิดหน้าพักระหว่างรอ AI ทำงาน</small></span></button>
        </div>
      </div>}
      {((floating && floatingView === "terminal") || (mobileSingleMode && mobileView === "terminal")) && terminalPanel === "closed" && <div className="code-terminal-reopen code-empty"><Terminal size={28} /><Button size="sm" onClick={() => setTerminalPanel("visible")}>เปิด Terminal</Button></div>}
      {terminalPanel !== "closed" && <TerminalDock project={project.id} hidden={terminalHidden} onClose={() => setTerminalPanel("closed")} />}
      <div className="code-status" role="status">{message || (unsaved ? "มีไฟล์ที่ยังไม่เซฟ" : project.directory)}</div>
      <CodeGit project={project.id} open={gitOpen} onClose={() => setGitOpen(false)} hasDrafts={unsaved} beforeTreeChange={() => setFollowing(false)} onChanged={changed => void run(() => refreshAfterGit(changed))} onOpenRoot={onOpenRoot} />
      <CodeReview project={project.id} open={reviewOpen} onClose={() => setReviewOpen(false)} hasDrafts={unsaved} onBrowser={() => { setBrowserOpen(true); if (mobileSingleMode) setMobileView("browser"); }} onGit={() => setGitOpen(true)} onAccepted={() => setMessage("รับชุดที่ตรวจเข้า main ในเครื่องแล้ว ยังทำงานบน test และยังไม่ Push")} />
    </section>
    {mobileSingleMode && <nav className="code-mobile-nav" aria-label="สลับมุมมองหน้า Code">
      <button type="button" aria-current={mobileView === "terminal" ? "page" : undefined} className={mobileView === "terminal" ? "selected" : ""} onClick={() => switchMobileView("terminal")}>
        <Terminal size={18} aria-hidden="true" /><span>Terminal</span>{terminalPanel !== "closed" && <i className="code-nav-dot online" aria-hidden="true" />}
      </button>
      <button type="button" aria-current={mobileView === "code" ? "page" : undefined} className={mobileView === "code" ? "selected" : ""} onClick={() => switchMobileView("code")}>
        <Code2 size={18} aria-hidden="true" /><span>โค้ด</span>{(unsaved || following) && <i className={`code-nav-dot${following ? " online" : " warn"}`} aria-hidden="true" />}
      </button>
      <button type="button" aria-current={mobileView === "files" ? "page" : undefined} className={mobileView === "files" ? "selected" : ""} onClick={() => switchMobileView("files")}>
        <Folder size={18} aria-hidden="true" /><span>ไฟล์</span>
      </button>
      <button type="button" aria-current={mobileView === "browser" ? "page" : undefined} className={mobileView === "browser" ? "selected" : ""} onClick={() => switchMobileView("browser")}>
        <Globe size={18} aria-hidden="true" /><span>Browser</span>
      </button>
      <button type="button" aria-current={mobileView === "tools" ? "page" : undefined} className={mobileView === "tools" ? "selected" : ""} onClick={() => switchMobileView("tools")}>
        <MoreHorizontal size={18} aria-hidden="true" /><span>เครื่องมือ</span>
      </button>
    </nav>}
  </div>;
}
