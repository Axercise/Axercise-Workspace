"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ExternalLink, KeyRound, Loader2, LogIn, RotateCw, Trash2 } from "lucide-react";
import { api } from "@/lib/client";
import { AI_PROVIDERS, isOpenRouterFreeModel, preferredModelForProvider, type AISettings, type AIModelCatalog } from "@/lib/ai";
import { QWEN_ENDPOINTS } from "../../bin/ai-providers.mjs";
import type { ModelOption } from "@/lib/types";
import { Button } from "./ui/button";
import "./ai-settings.css";

export function AISettingsPanel({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<AISettings>();
  const [provider, setProvider] = useState("");
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [error, setError] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const popup = useRef<Window | null>(null);
  const definition = AI_PROVIDERS.find(item => item.id === provider);
  const connection = data?.providers.find(item => item.id === provider);

  const refresh = useCallback(async () => {
    const next = await api<AISettings>("/api/ai/providers");
    setData(next); setProvider(current => current || next.defaultProvider);
    return next;
  }, []);
  useEffect(() => {
    let alive = true;
    void refresh().catch(cause => { if (alive) setError(cause.message); });
    const focus = () => { void refresh().catch(() => {}); };
    window.addEventListener("focus", focus);
    return () => { alive = false; request.current++; window.removeEventListener("focus", focus); };
  }, [refresh]);
  useEffect(() => {
    if (!data) return;
    const saved = data.providers.find(item => item.id === provider);
    setKey(""); setBaseUrl(saved?.baseUrl || ""); setModel(saved?.model || "");
    setModels([]); setQuery(""); setManual(false); setError(""); setMessage(""); setCatalogError("");
    request.current++;
    // Provider changes intentionally reset only the fields in this card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  async function loadModels(selected: string, force = false, freeOnlyOverride?: boolean) {
    const sequence = ++request.current;
    setLoadingModels(true); setCatalogError("");
    try {
      const freeParam = selected === "openrouter" && freeOnlyOverride !== undefined ? `&freeOnly=${freeOnlyOverride ? "1" : "0"}` : "";
      const result = await api<AIModelCatalog>(`/api/ai/models?provider=${encodeURIComponent(selected)}&refresh=${force ? "1" : "0"}${freeParam}`);
      if (sequence !== request.current) return;
      setModels(result.models);
      const effectiveFreeOnly = selected === "openrouter" && (freeOnlyOverride ?? !!data?.providers.find(item => item.id === "openrouter")?.freeOnly);
      setModel(current => {
        if (current && (!effectiveFreeOnly || isOpenRouterFreeModel(current))) return current;
        return preferredModelForProvider(selected, undefined, result.models) || result.models[0]?.id || "";
      });
    } catch (cause) { if (sequence === request.current) setCatalogError((cause as Error).message); }
    finally { if (sequence === request.current) setLoadingModels(false); }
  }
  useEffect(() => {
    if (provider && connection?.configured) void loadModels(provider);
    else setLoadingModels(false);
    // Reload when a newly saved key/OAuth credential changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, connection?.configured, connection?.updatedAt]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== popup.current || event.data?.type !== "axercise:ai-auth" || event.data.provider !== "openrouter") return;
      setBusy("");
      if (event.data.ok) { setMessage("เชื่อม OpenRouter แล้ว เลือกโมเดลด้านล่างได้เลย"); void refresh().then(onSaved).catch(() => {}); }
      else setError("เข้าสู่ระบบไม่สำเร็จหรือหมดอายุ กรุณาลองใหม่");
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [refresh, onSaved]);

  async function action(name: string, work: () => Promise<void>) {
    setBusy(name); setError(""); setMessage("");
    try { await work(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  }
  async function saveKey() {
    await action("key", async () => {
      const next = await api<AISettings>("/api/ai/providers", { method: "POST", body: JSON.stringify({ action: "save", provider, ...(key.trim() ? { apiKey: key.trim() } : {}), ...(["alibaba", "custom:axercise"].includes(provider) ? { baseUrl } : {}) }) });
      setData(next); setKey(""); setMessage("บันทึกการเชื่อมต่อแล้ว ระบบจะอัปเดต Agent ให้โดยอัตโนมัติ"); onSaved();
    });
  }
  async function toggleOpenRouterFreeOnly(freeOnly: boolean) {
    await action("freeOnly", async () => {
      const next = await api<AISettings>("/api/ai/providers", { method: "POST", body: JSON.stringify({ action: "save", provider: "openrouter", freeOnly }) });
      setData(next);
      if (freeOnly && model && !isOpenRouterFreeModel(model)) setModel("openrouter/free");
      onSaved();
      if (next.providers.find(item => item.id === "openrouter")?.configured) await loadModels("openrouter", true, freeOnly);
      setMessage(freeOnly ? "เปิดโหมด OpenRouter เฉพาะโมเดล :free แล้ว" : "ปิดโหมดเฉพาะฟรีแล้ว แสดงโมเดล OpenRouter ทั้งหมด");
    });
  }
  function openRouterLogin() {
    const child = window.open("", "_blank", "popup=yes,width=620,height=760,resizable=yes,scrollbars=yes");
    if (!child) { setError("อนุญาต Pop-up สำหรับ Workspace แล้วกดเข้าสู่ระบบอีกครั้ง"); return; }
    child.document.title = "Connect OpenRouter · Axercise";
    popup.current = child;
    void action("oauth", async () => {
      try {
        const result = await api<{ url: string }>("/api/ai/auth/openrouter", { method: "POST", body: "{}" });
        child.location.href = result.url;
        setMessage("ยืนยันบัญชีในหน้าต่าง OpenRouter แล้วกลับมาที่ Workspace");
      } catch (cause) { child.close(); throw cause; }
    });
  }
  const filtered = models.filter(item => `${item.id} ${item.label}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  if (!data) return <div className="empty-state"><Loader2 className="spin" />{error || "กำลังโหลดผู้ให้บริการ AI"}</div>;
  return <section className="ai-settings-panel" aria-label="ผู้ให้บริการ AI และโมเดล">
    <div className="section-eyebrow">YOUR INTELLIGENCE</div><h3>ผู้ให้บริการและโมเดล AI</h3>
    <p className="muted">บันทึกหลายค่ายแล้วสลับใช้ในแชทได้ ทั้งสาม Agent ใช้ Key ร่วมกัน โดยความจำยังแยกกัน</p>
    <div className="ai-current-default"><span>ค่าเริ่มต้น</span><strong>{AI_PROVIDERS.find(item => item.id === data.defaultProvider)?.label || data.defaultProvider}</strong><code>{data.defaultModel}</code></div>
    <label className="field"><span>จัดการผู้ให้บริการ</span><select value={provider} disabled={!!busy} onChange={event => setProvider(event.target.value)}>{AI_PROVIDERS.map(item => <option key={item.id} value={item.id}>{item.label}{data.providers.find(row => row.id === item.id)?.configured ? " · บันทึกแล้ว" : ""}</option>)}</select></label>
    {definition && <div className="ai-provider-card">
      <div className="ai-provider-heading"><h4>{definition.label}</h4>{connection?.keyConfigured && <span className="badge connected"><Check size={12} />บันทึก Key แล้ว</span>}</div>
      {definition.kind !== "oauth" && <>
        <label className="field"><span>{provider === "custom:axercise" ? "API Key (ถ้า Endpoint ต้องใช้)" : "API Key"}</span><input type="password" autoComplete="new-password" aria-label="API Key ของผู้ให้บริการ AI" value={key} disabled={!!busy} onChange={event => setKey(event.target.value)} placeholder={connection?.keyConfigured ? "บันทึกไว้แล้ว · เว้นว่างเพื่อใช้ Key เดิม" : "วาง API Key ของค่ายนี้"} /></label>
        {provider === "alibaba" && <><label className="field"><span>ภูมิภาค Qwen</span><select value={baseUrl || QWEN_ENDPOINTS[0]} disabled={!!busy} onChange={event => setBaseUrl(event.target.value)}>{QWEN_ENDPOINTS.map((url, index) => <option key={url} value={url}>{["Singapore / International", "Beijing / China", "US / Virginia"][index]}</option>)}</select></label><p className="ai-help">ใช้ DashScope API Key ให้ตรงภูมิภาค บริการ Qwen OAuth แบบเดิมยกเลิกแล้ว</p></>}
        {provider === "custom:axercise" && <label className="field"><span>Base URL ของ OpenAI-compatible API</span><input value={baseUrl} disabled={!!busy} onChange={event => setBaseUrl(event.target.value)} placeholder="https://your-api.example/v1 หรือ http://127.0.0.1:1234/v1" /></label>}
        <div className="ai-actions"><Button size="sm" disabled={!!busy || (!key.trim() && !connection?.keyConfigured && definition.kind !== "custom")} onClick={() => void saveKey()}>{busy === "key" ? <Loader2 size={15} className="spin" /> : <KeyRound size={15} />}บันทึก Key</Button>
          {definition.keysUrl && <a className="text-link" href={definition.keysUrl} target="_blank" rel="noreferrer">สร้าง API Key<ExternalLink size={13} /></a>}
          {connection?.configured && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => { if (confirm("ลบ API Key/Endpoint ของค่ายนี้ออกจาก Workspace? บัญชี OAuth ใน Hermes จะยังอยู่")) void action("remove", async () => { setData(await api<AISettings>("/api/ai/providers", { method: "POST", body: JSON.stringify({ action: "remove", provider }) })); setKey(""); setModels([]); setMessage("ลบ Key/Endpoint แล้ว"); onSaved(); }); }}><Trash2 size={14} />ลบ Key</Button>}
        </div>
      </>}
      {provider === "gemini" && <p className="ai-help">ใช้ API Key จาก Google AI Studio (รองรับทั้งรูปแบบ AQ. และ AIza; บัญชีสมาชิก Gemini ใช้ล็อกอินแทน API Key ไม่ได้) — บัญชี Free Tier ใช้ได้เฉพาะบางโมเดล เช่น <code>gemini-3.5-flash-lite</code>, <code>gemini-3.1-flash-lite</code>, <code>gemini-4-hydrogen</code> ส่วน <code>gemini-4-neon</code>, <code>gemini-4-carbon</code> และกลุ่ม Pro ต้องเปิด Billing ใน Google AI Studio ก่อน (หรือใช้งานผ่าน OpenRouter)</p>}
      {provider === "openrouter" && <>
        <label className="ai-free-only">
          <input type="checkbox" checked={!!connection?.freeOnly} disabled={!!busy} onChange={event => void toggleOpenRouterFreeOnly(event.target.checked)} />
          <span><strong>ดึงเฉพาะโมเดลฟรี (:free เท่านั้น)</strong><small>แสดงเฉพาะ endpoint ที่ลงท้ายด้วย <code>:free</code> และ <code>openrouter/free</code> พร้อมบล็อกการเรียกโมเดลเสียเงินโดยไม่ตั้งใจ</small></span>
        </label>
        <div className="ai-account-login"><span>หรือเชื่อมด้วยบัญชีของคุณ</span><Button variant="secondary" size="sm" disabled={!!busy} onClick={openRouterLogin}><LogIn size={15} />เข้าสู่ระบบ OpenRouter</Button></div>
      </>}
      {definition.nativeAuth && <div className="ai-account-login"><p>เข้าสู่ระบบผ่าน Hermes บนเครื่อง โดยยืนยันแต่ละ Agent ในหน้าต่างที่เปิดขึ้น</p>
        <div className="ai-account-status">{connection?.accounts.map(account => <span key={account.agent} data-connected={account.configured}>{account.configured && <Check size={12} />}{account.agent}</span>)}</div>
        {provider === "anthropic" && <p className="ai-help">บัญชี Claude ต้องมีสิทธิ์ที่ Anthropic อนุญาต หากบัญชีใช้เส้นทางนี้ไม่ได้ให้ใช้ API Key</p>}
        <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void action("native", async () => { await api("/api/setup", { method: "POST", body: JSON.stringify({ action: "login", provider: definition.nativeAuth }) }); setMessage("เปิดหน้าต่างเข้าสู่ระบบแล้ว Workspace จะเปิดอีกครั้งเมื่อทำครบ"); })}><LogIn size={15} />เข้าสู่ระบบผ่าน Hermes</Button>
      </div>}
    </div>}
    <div className="ai-model-card"><div className="ai-provider-heading"><h4>เลือกโมเดล</h4><Button size="sm" variant="ghost" disabled={!!busy || loadingModels || !connection?.configured} onClick={() => void loadModels(provider, true)}>{loadingModels ? <Loader2 className="spin" size={14} /> : <RotateCw size={14} />}โหลดโมเดล / ตรวจการเชื่อมต่อ</Button></div>
      {!connection?.configured && <p className="ai-help">บันทึก Key หรือเชื่อมบัญชีก่อน เพื่อโหลดรายชื่อโมเดล</p>}
      {catalogError && <p className="ai-catalog-error" role="status">{catalogError}</p>}
      {!manual && <><input className="ai-model-search" aria-label="ค้นหาโมเดล AI" value={query} onChange={event => setQuery(event.target.value)} placeholder="ค้นหาโมเดลจากชื่อหรือ ID" /><label className="field"><span>โมเดลของ {definition?.label}</span><select value={model} disabled={!!busy} onChange={event => setModel(event.target.value)}>
        {!model && <option value="">{loadingModels ? "กำลังโหลดโมเดล…" : "เลือกโมเดล"}</option>}{model && !filtered.some(item => item.id === model) && <option value={model}>{model} (เลือกไว้)</option>}{filtered.map(item => <option key={item.id} value={item.id}>{item.label === item.id ? item.id : `${item.label} · ${item.id}`}{provider === "openrouter" && item.free && !connection?.freeOnly ? " · FREE" : ""}</option>)}
      </select></label></>}
      <label className="ai-manual-model"><input type="checkbox" checked={manual} onChange={event => setManual(event.target.checked)} />ระบุชื่อโมเดลเอง</label>
      {manual && <label className="field"><span>Model ID</span><input value={model} maxLength={200} disabled={!!busy} onChange={event => setModel(event.target.value)} placeholder="ใส่ Model ID ที่บัญชีนี้ใช้งานได้" /></label>}
      <div className="ai-actions">
        <Button disabled={!!busy || !connection?.configured || !model.trim()} onClick={() => void action("default", async () => { await api("/api/settings", { method: "PATCH", body: JSON.stringify({ defaultProvider: provider, defaultModel: model.trim() }) }); await refresh(); onSaved(); setMessage("เปลี่ยนผู้ให้บริการและโมเดลเริ่มต้นแล้ว"); })}>{busy === "default" && <Loader2 size={15} className="spin" />}ใช้เป็นค่าเริ่มต้น</Button>
        <Button variant="secondary" disabled={!!busy || !connection?.configured || !model.trim()} onClick={() => void action("test", async () => { const result = await api<{ message: string }>("/api/ai/test", { method: "POST", body: JSON.stringify({ provider, model: model.trim() }) }); setMessage(result.message); })}>{busy === "test" && <Loader2 size={15} className="spin" />}ทดสอบโมเดลจริง</Button>
        <small>{models.length ? (provider === "openrouter" && connection?.freeOnly ? `${models.length} โมเดลฟรี` : `${models.length} โมเดล`) : ""}</small>
      </div>
      <p className="ai-help">โหลดโมเดลตรวจจากรายการโดยไม่ส่งข้อความ ส่วนปุ่มทดสอบโมเดลจริงจะส่งคำสั้น 1 ครั้งเมื่อกดเพื่อตรวจว่าโมเดลพร้อมตอบและไม่ติด 503/429</p>
    </div>
    {error && <div className="form-alert error" role="alert">{error}</div>}{message && <div className="form-alert success" role="status">{message}</div>}
  </section>;
}
