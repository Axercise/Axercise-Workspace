"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Coins,
  Cpu,
  ExternalLink,
  Gauge,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "@/lib/client";
import {
  formatCompactNumber,
  formatResetCountdown,
  formatUsd,
  modelLimitKey,
  providerLimitKey,
  quotaLevel,
  type CustomUsageLimit,
  type ModelUsageRow,
  type ProviderUsageCard,
  type UsageAgentFilter,
  type UsageQuotaWindow,
  type UsageRange,
  type UsageReport,
} from "@/lib/usage";
import { Button } from "./ui/button";
import "./usage-center.css";

const USAGE_EVENT = "axercise:usage-center";

export function openUsageCenter() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(USAGE_EVENT));
  }
}

const RANGE_OPTIONS: Array<{ id: UsageRange; label: string }> = [
  { id: "today", label: "วันนี้" },
  { id: "7d", label: "7 วัน" },
  { id: "30d", label: "30 วัน" },
  { id: "all", label: "ทั้งหมด" },
];

const AGENT_OPTIONS: Array<{ id: UsageAgentFilter; label: string }> = [
  { id: "all", label: "ทุก Agent" },
  { id: "hermes", label: "Hermes" },
  { id: "secretary", label: "Secretary" },
  { id: "developer", label: "Developer" },
];

type ModelSort = "tokens" | "calls_today" | "calls" | "cost" | "name";

function formatClock(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("th-TH", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Bangkok",
    });
  } catch {
    return "";
  }
}

function QuotaWindowBar({ window: win }: { window: UsageQuotaWindow }) {
  const level = quotaLevel(win.remainingPercent);
  const barWidth = win.remainingPercent === null ? 100 : Math.max(0, Math.min(100, win.remainingPercent));
  const countdown = formatResetCountdown(win.resetAt);

  return (
    <div className="usage-window-box">
      <div className="usage-window-top">
        <span className="usage-window-label">
          <span>{win.label}</span>
          <span className={`usage-badge ${win.source === "live_api" ? "live" : "custom"}`}>
            {win.source === "live_api" ? "โควต้าสด" : "ตั้งเอง"}
          </span>
        </span>
        <span className={`usage-window-remaining ${level}`}>{win.remainingText}</span>
      </div>
      {win.remainingPercent !== null && (
        <div
          className="usage-bar-track"
          role="progressbar"
          aria-label={`${win.label}: ${win.remainingText}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(win.remainingPercent)}
        >
          <div className={`usage-bar-fill ${level}`} style={{ width: `${barWidth}%` }} />
        </div>
      )}
      {(win.usedText || win.limitText || countdown || win.detail) && (
        <div className="usage-window-meta">
          <span>{[win.usedText, win.limitText, win.detail].filter(Boolean).join(" · ")}</span>
          {countdown && <span>{countdown}</span>}
        </div>
      )}
    </div>
  );
}

function InlineLimitEditor({
  targetKey,
  current,
  busy,
  onSave,
  onCancel,
}: {
  targetKey: string;
  current: CustomUsageLimit | null;
  busy: boolean;
  onSave: (payload: { targetKey: string; dailyRequests: number | null; monthlyUsd: number | null }) => Promise<void>;
  onCancel: () => void;
}) {
  const [daily, setDaily] = useState(current?.dailyRequests ? String(current.dailyRequests) : "");
  const [monthly, setMonthly] = useState(current?.monthlyUsd ? String(current.monthlyUsd) : "");

  function submit(clear = false) {
    if (clear) {
      void onSave({ targetKey, dailyRequests: null, monthlyUsd: null });
      return;
    }
    const parsedDaily = daily.trim() ? Number.parseInt(daily.trim(), 10) : null;
    const parsedMonthly = monthly.trim() ? Number.parseFloat(monthly.trim()) : null;
    void onSave({
      targetKey,
      dailyRequests: parsedDaily && Number.isFinite(parsedDaily) && parsedDaily > 0 ? parsedDaily : null,
      monthlyUsd: parsedMonthly && Number.isFinite(parsedMonthly) && parsedMonthly > 0 ? parsedMonthly : null,
    });
  }

  return (
    <div className="usage-limit-editor">
      <div className="usage-limit-fields">
        <label>
          <span>โควต้าคำขอรายวัน (ครั้ง/วัน)</span>
          <input
            type="number"
            min={1}
            max={1000000}
            step={1}
            placeholder="เช่น 1000"
            value={daily}
            disabled={busy}
            onChange={e => setDaily(e.target.value)}
          />
        </label>
        <label>
          <span>งบประมาณรายเดือน (USD/เดือน)</span>
          <input
            type="number"
            min={0.01}
            max={1000000}
            step={0.5}
            placeholder="เช่น 10"
            value={monthly}
            disabled={busy}
            onChange={e => setMonthly(e.target.value)}
          />
        </label>
      </div>
      <div className="usage-limit-actions">
        {current && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => submit(true)}>
            ล้างโควต้า
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
          ยกเลิก
        </Button>
        <Button size="sm" variant="default" disabled={busy} onClick={() => submit(false)}>
          {busy ? "กำลังบันทึก…" : "บันทึกโควต้า"}
        </Button>
      </div>
    </div>
  );
}

export function UsageCenter() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"providers" | "models">("providers");
  const [range, setRange] = useState<UsageRange>("7d");
  const [agent, setAgent] = useState<UsageAgentFilter>("all");
  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingLimit, setSavingLimit] = useState(false);
  const [error, setError] = useState("");

  // Provider view filters
  const [providerFilter, setProviderFilter] = useState<"all" | "connected" | "unconfigured">("all");
  // Model view filters
  const [modelSearch, setModelSearch] = useState("");
  const [modelProvider, setModelProvider] = useState<string>("all");
  const [onlyUsedModels, setOnlyUsedModels] = useState(false);
  const [modelSort, setModelSort] = useState<ModelSort>("tokens");
  // Inline custom limit editor target
  const [editingLimitKey, setEditingLimitKey] = useState<string | null>(null);

  const returnFocus = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const reqCounter = useRef(0);

  const load = useCallback(async (opts?: { range?: UsageRange; agent?: UsageAgentFilter; refresh?: boolean; catalog?: boolean }) => {
    const id = ++reqCounter.current;
    const nextRange = opts?.range ?? range;
    const nextAgent = opts?.agent ?? agent;
    const refresh = opts?.refresh ? "1" : "0";
    const catalog = opts?.catalog === false ? "0" : "1";
    setLoading(true);
    setError("");
    try {
      const next = await api<UsageReport>(
        `/api/ai/usage?range=${encodeURIComponent(nextRange)}&agent=${encodeURIComponent(nextAgent)}&refresh=${refresh}&catalog=${catalog}`,
      );
      if (id === reqCounter.current) setReport(next);
    } catch (e) {
      if (id === reqCounter.current) setError((e as Error).message);
    } finally {
      if (id === reqCounter.current) setLoading(false);
    }
  }, [agent, range]);

  // Listen for global open triggers (Workspace header button, AppMenu, URL ?usage=1)
  useEffect(() => {
    if (new URLSearchParams(location.search).has("usage")) setOpen(true);
    const onOpen = () => setOpen(true);
    window.addEventListener(USAGE_EVENT, onOpen);
    return () => window.removeEventListener(USAGE_EVENT, onOpen);
  }, []);

  // Load whenever modal opens or range/agent changes while open
  useEffect(() => {
    if (!open) return;
    void load({ range, agent, refresh: false, catalog: true });
  }, [open, range, agent, load]);

  // Lightweight background check once on mount to light up low-quota indicator dot on dock launcher
  useEffect(() => {
    void api<UsageReport>("/api/ai/usage?range=7d&agent=all&refresh=0&catalog=0")
      .then(next => setReport(prev => prev || next))
      .catch(() => {});
  }, []);

  async function handleSaveLimit(payload: { targetKey: string; dailyRequests: number | null; monthlyUsd: number | null }) {
    setSavingLimit(true);
    setError("");
    try {
      await api("/api/ai/usage", { method: "PUT", body: JSON.stringify(payload) });
      setEditingLimitKey(null);
      await load({ range, agent, refresh: false, catalog: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingLimit(false);
    }
  }

  const hasLowQuota = useMemo(() => {
    if (!report) return false;
    return report.providers.some(p =>
      p.windows.some(w => w.remainingPercent !== null && w.remainingPercent <= 15),
    );
  }, [report]);

  const liveHeadline = useMemo(() => {
    if (!report) return "กำลังโหลด…";
    const bits: string[] = [];
    for (const p of report.providers) {
      if (p.quotaStatus !== "live" || !p.windows.length) continue;
      const first = p.windows[0];
      const shortName = p.id === "openai-codex" ? "Codex" : p.id === "openrouter" ? "OpenRouter" : p.label;
      bits.push(`${shortName} ${first.remainingText.replace(/^เหลือ\s*/, "")}`);
    }
    return bits.length ? bits.slice(0, 2).join(" · ") : `${report.totals.connectedProviders} ผู้ให้บริการ`;
  }, [report]);

  const visibleProviders = useMemo(() => {
    const list = report?.providers || [];
    if (providerFilter === "connected") return list.filter(p => p.configured);
    if (providerFilter === "unconfigured") return list.filter(p => !p.configured);
    return list;
  }, [report, providerFilter]);

  const visibleModels = useMemo(() => {
    const list = report?.models || [];
    const q = modelSearch.trim().toLowerCase();
    const filtered = list.filter(m => {
      if (modelProvider !== "all" && m.provider !== modelProvider) return false;
      if (onlyUsedModels && !m.hasUsage && m.usage.apiCallsToday === 0) return false;
      if (q && !m.model.toLowerCase().includes(q) && !m.label.toLowerCase().includes(q) && !m.providerLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (modelSort === "calls_today") return b.usage.apiCallsToday - a.usage.apiCallsToday || b.usage.apiCalls - a.usage.apiCalls || a.model.localeCompare(b.model);
      if (modelSort === "calls") return b.usage.apiCalls - a.usage.apiCalls || b.usage.totalTokens - a.usage.totalTokens || a.model.localeCompare(b.model);
      if (modelSort === "cost") return b.usage.costUsd - a.usage.costUsd || b.usage.totalTokens - a.usage.totalTokens || a.model.localeCompare(b.model);
      if (modelSort === "name") return a.model.localeCompare(b.model);
      if (a.hasUsage !== b.hasUsage) return a.hasUsage ? -1 : 1;
      return b.usage.totalTokens - a.usage.totalTokens || b.usage.apiCalls - a.usage.apiCalls || a.model.localeCompare(b.model);
    });
  }, [report, modelSearch, modelProvider, onlyUsedModels, modelSort]);

  const rangeLabel = RANGE_OPTIONS.find(r => r.id === range)?.label || "7 วัน";

  function switchTab(next: "providers" | "models") {
    setTab(next);
    bodyRef.current?.scrollTo({ top: 0, behavior: "instant" });
  }

  function inspectProviderModels(providerId: string) {
    setModelProvider(providerId);
    setOnlyUsedModels(false);
    switchTab("models");
  }

  return (
    <>
      <button
        type="button"
        className={`usage-launcher ${hasLowQuota ? "is-low" : ""}`}
        aria-label={`AI Usage และโควต้าคงเหลือ${hasLowQuota ? " · มีโควต้าใกล้หมด" : ""}`}
        title="AI Usage และโควต้าคงเหลือ"
        onClick={() => setOpen(true)}
      >
        <Gauge size={19} aria-hidden="true" />
        {hasLowQuota && <span className="usage-launcher-dot" aria-hidden="true" />}
      </button>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="modal-overlay" />
          <DialogPrimitive.Content
            className="modal-content usage-modal-content"
            onOpenAutoFocus={() => {
              const target = document.activeElement;
              returnFocus.current = target instanceof HTMLElement && target !== document.body ? target : null;
            }}
            onCloseAutoFocus={event => {
              const target = returnFocus.current;
              returnFocus.current = null;
              const nextDialog = document.querySelector('[role="dialog"][data-state="open"]');
              if (target?.isConnected && !target.matches(":disabled") && (!nextDialog || nextDialog.contains(target))) {
                event.preventDefault();
                target.focus({ preventScroll: true });
              }
            }}
          >
            <div className="usage-accent-bar" aria-hidden="true" />

            <div className="usage-header">
              <div className="usage-identity">
                <span className="usage-emblem" aria-hidden="true">
                  <Gauge size={20} strokeWidth={1.7} />
                </span>
                <div className="usage-heading-copy">
                  <DialogPrimitive.Title>AI Usage &amp; โควต้าคงเหลือ</DialogPrimitive.Title>
                  <DialogPrimitive.Description>
                    ดูโควต้าคงเหลือจริงและยอดการใช้งานครบทุก Provider และทุก Model ของ Axercise
                  </DialogPrimitive.Description>
                </div>
              </div>

              <div className="usage-header-actions">
                <button
                  type="button"
                  className="usage-refresh-btn"
                  disabled={loading}
                  onClick={() => void load({ range, agent, refresh: true, catalog: true })}
                >
                  <RefreshCw size={14} className={loading ? "spin" : ""} aria-hidden="true" />
                  {loading ? "กำลังอัปเดต…" : "รีเฟรชโควต้าสด"}
                </button>
                <DialogPrimitive.Close className="icon-button" aria-label="ปิดหน้าต่าง Usage">
                  <X size={18} aria-hidden="true" />
                </DialogPrimitive.Close>
              </div>
            </div>

            <div className="usage-controls">
              <div className="usage-view-tabs" role="tablist" aria-label="มุมมองข้อมูล Usage">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "providers"}
                  onClick={() => switchTab("providers")}
                >
                  <Layers size={14} aria-hidden="true" />
                  <span>ทุก Provider</span>
                  <span className="usage-tab-badge">{report?.totals.totalProviders ?? 10}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "models"}
                  onClick={() => switchTab("models")}
                >
                  <Cpu size={14} aria-hidden="true" />
                  <span>ทุก Model</span>
                  <span className="usage-tab-badge">{report?.totals.totalModels ?? 0}</span>
                </button>
              </div>

              <div className="usage-filter-right">
                <div className="usage-pill-group" role="group" aria-label="ช่วงเวลา">
                  {RANGE_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={range === opt.id}
                      onClick={() => setRange(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="usage-pill-group" role="group" aria-label="กรองตาม Agent">
                  {AGENT_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={agent === opt.id}
                      onClick={() => setAgent(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="usage-body" ref={bodyRef}>
              {error && (
                <div className="form-alert error" role="alert">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {loading && !report ? (
                <div className="usage-loading" role="status">
                  <Loader2 size={24} className="spin" aria-hidden="true" />
                  <span>กำลังดึงโควต้าคงเหลือและสถิติทุก Provider และทุก Model…</span>
                </div>
              ) : report ? (
                <>
                  <section className="usage-kpis" aria-label="สรุปภาพรวม Usage">
                    <article className="usage-kpi-card">
                      <span className="usage-kpi-label"><Gauge size={14} aria-hidden="true" />โควต้าสดคงเหลือ</span>
                      <strong className="usage-kpi-value">{liveHeadline}</strong>
                      <span className="usage-kpi-sub">
                        เชื่อมแล้ว {report.totals.connectedProviders}/{report.totals.totalProviders} Provider · มีโควต้าสด {report.totals.liveQuotaProviders} ตัว
                      </span>
                    </article>

                    <article className="usage-kpi-card">
                      <span className="usage-kpi-label"><BarChart3 size={14} aria-hidden="true" />Token รวม ({rangeLabel})</span>
                      <strong className="usage-kpi-value">{formatCompactNumber(report.totals.totalTokens)}</strong>
                      <span className="usage-kpi-sub">
                        In {formatCompactNumber(report.totals.inputTokens)} · Out {formatCompactNumber(report.totals.outputTokens)} · Cache {formatCompactNumber(report.totals.cacheReadTokens)}
                      </span>
                    </article>

                    <article className="usage-kpi-card">
                      <span className="usage-kpi-label"><Activity size={14} aria-hidden="true" />การเรียกใช้ API</span>
                      <strong className="usage-kpi-value">{report.totals.apiCalls.toLocaleString("th-TH")} ครั้ง</strong>
                      <span className="usage-kpi-sub">
                        วันนี้ {report.totals.apiCallsToday.toLocaleString("th-TH")} ครั้ง · {report.totals.sessions.toLocaleString("th-TH")} บทสนทนา
                      </span>
                    </article>

                    <article className="usage-kpi-card">
                      <span className="usage-kpi-label"><Coins size={14} aria-hidden="true" />ค่าใช้จ่ายที่บันทึก</span>
                      <strong className="usage-kpi-value">{formatUsd(report.totals.costUsd)}</strong>
                      <span className="usage-kpi-sub">
                        เดือนนี้ {formatUsd(report.totals.costMonthUsd)} · โมเดลที่ใช้ {report.totals.usedModels} ตัว
                      </span>
                    </article>
                  </section>

                  {tab === "providers" ? (
                    <>
                      <div className="usage-subbar">
                        <div className="usage-subbar-left">
                          <div className="usage-pill-group" role="group" aria-label="กรองสถานะ Provider">
                            <button
                              type="button"
                              aria-pressed={providerFilter === "all"}
                              onClick={() => setProviderFilter("all")}
                            >
                              ทั้งหมด ({report.providers.length})
                            </button>
                            <button
                              type="button"
                              aria-pressed={providerFilter === "connected"}
                              onClick={() => setProviderFilter("connected")}
                            >
                              เชื่อมต่อแล้ว ({report.totals.connectedProviders})
                            </button>
                            <button
                              type="button"
                              aria-pressed={providerFilter === "unconfigured"}
                              onClick={() => setProviderFilter("unconfigured")}
                            >
                              ยังไม่เชื่อม ({report.providers.length - report.totals.connectedProviders})
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="usage-provider-grid">
                        {visibleProviders.map((provider: ProviderUsageCard) => {
                          const pKey = providerLimitKey(provider.id);
                          const isEditing = editingLimitKey === pKey;
                          const connectedAgents = provider.accounts.filter(a => a.configured).map(a => a.agent);
                          return (
                            <article
                              key={provider.id}
                              className={`usage-provider-card ${provider.quotaStatus === "live" ? "is-live" : ""} ${!provider.configured ? "is-unconfigured" : ""}`}
                            >
                              <div className="usage-provider-head">
                                <div className="usage-provider-title">
                                  <h3>
                                    <span>{provider.label}</span>
                                    {provider.plan && <span className="usage-badge">{provider.plan}</span>}
                                  </h3>
                                  <div className="usage-provider-sub">
                                    <span>
                                      {provider.kind === "oauth"
                                        ? `บัญชี OAuth${connectedAgents.length ? ` (${connectedAgents.join(", ")})` : ""}`
                                        : provider.kind === "custom"
                                          ? "Custom Endpoint"
                                          : "API Key"}
                                    </span>
                                    {provider.catalogModelsCount > 0 && (
                                      <span>· {provider.catalogModelsCount.toLocaleString("th-TH")} โมเดลพร้อมใช้</span>
                                    )}
                                  </div>
                                </div>
                                <span
                                  className={`usage-badge ${provider.quotaStatus === "live" ? "live" : provider.configured ? "connected" : ""}`}
                                >
                                  {provider.quotaStatus === "live"
                                    ? "โควต้าสด"
                                    : provider.configured
                                      ? "เชื่อมต่อแล้ว"
                                      : "ยังไม่เชื่อม"}
                                </span>
                              </div>

                              {provider.windows.length > 0 ? (
                                <div className="usage-windows">
                                  {provider.windows.map(win => (
                                    <QuotaWindowBar key={win.id} window={win} />
                                  ))}
                                </div>
                              ) : (
                                <div className="usage-note-box">{provider.quotaNote}</div>
                              )}

                              {provider.windows.length > 0 && provider.quotaStatus === "unsupported" && (
                                <div className="usage-note-box">{provider.quotaNote}</div>
                              )}

                              {provider.details.length > 0 && (
                                <div className="usage-details-list">
                                  {provider.details.map((line, idx) => (
                                    <span key={idx}>{line}</span>
                                  ))}
                                </div>
                              )}

                              <div className="usage-mini-stats">
                                <div className="usage-mini-cell">
                                  <span>เรียกวันนี้</span>
                                  <strong>{provider.usage.apiCallsToday.toLocaleString("th-TH")}</strong>
                                </div>
                                <div className="usage-mini-cell">
                                  <span>เรียก ({rangeLabel})</span>
                                  <strong>{provider.usage.apiCalls.toLocaleString("th-TH")}</strong>
                                </div>
                                <div className="usage-mini-cell">
                                  <span>Tokens</span>
                                  <strong>{formatCompactNumber(provider.usage.totalTokens)}</strong>
                                </div>
                                <div className="usage-mini-cell">
                                  <span>ค่าใช้จ่าย</span>
                                  <strong>{formatUsd(provider.usage.costUsd)}</strong>
                                </div>
                              </div>

                              {isEditing && (
                                <InlineLimitEditor
                                  targetKey={pKey}
                                  current={provider.customLimit}
                                  busy={savingLimit}
                                  onSave={handleSaveLimit}
                                  onCancel={() => setEditingLimitKey(null)}
                                />
                              )}

                              <div className="usage-provider-footer">
                                <div className="usage-subbar-left">
                                  <button
                                    type="button"
                                    className="usage-card-link"
                                    onClick={() => inspectProviderModels(provider.id)}
                                  >
                                    <Cpu size={13} aria-hidden="true" />
                                    ดูโมเดล ({provider.usedModelsCount}/{provider.catalogModelsCount || provider.usedModelsCount})
                                  </button>
                                  <button
                                    type="button"
                                    className="usage-card-link"
                                    onClick={() => setEditingLimitKey(isEditing ? null : pKey)}
                                  >
                                    <SlidersHorizontal size={13} aria-hidden="true" />
                                    {provider.customLimit ? "แก้โควต้าเอง" : "ตั้งโควต้าเอง"}
                                  </button>
                                </div>

                                {provider.dashboardUrl && (
                                  <a
                                    className="usage-card-link"
                                    href={provider.dashboardUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    หน้าโควต้า
                                    <ExternalLink size={12} aria-hidden="true" />
                                  </a>
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="usage-subbar">
                        <div className="usage-subbar-left">
                          <div className="usage-search-box">
                            <Search size={14} aria-hidden="true" />
                            <input
                              aria-label="ค้นหาชื่อโมเดล"
                              placeholder="ค้นหาชื่อโมเดลหรือ Provider…"
                              value={modelSearch}
                              onChange={e => setModelSearch(e.target.value)}
                            />
                            {modelSearch && (
                              <button
                                type="button"
                                className="icon-button"
                                aria-label="ล้างคำค้นหา"
                                onClick={() => setModelSearch("")}
                              >
                                <X size={13} aria-hidden="true" />
                              </button>
                            )}
                          </div>

                          <select
                            aria-label="กรองตาม Provider"
                            className="usage-select"
                            value={modelProvider}
                            onChange={e => setModelProvider(e.target.value)}
                          >
                            <option value="all">ทุก Provider ({report.models.length})</option>
                            {report.providers.map(p => {
                              const count = report.models.filter(m => m.provider === p.id).length;
                              return (
                                <option key={p.id} value={p.id}>
                                  {p.label} ({count})
                                </option>
                              );
                            })}
                          </select>

                          <div className="usage-pill-group" role="group" aria-label="ขอบเขตโมเดล">
                            <button
                              type="button"
                              aria-pressed={!onlyUsedModels}
                              onClick={() => setOnlyUsedModels(false)}
                            >
                              ทั้งหมด ({report.models.length})
                            </button>
                            <button
                              type="button"
                              aria-pressed={onlyUsedModels}
                              onClick={() => setOnlyUsedModels(true)}
                            >
                              ที่เคยใช้ ({report.totals.usedModels})
                            </button>
                          </div>
                        </div>

                        <div className="usage-subbar-right">
                          <select
                            aria-label="เรียงลำดับโมเดล"
                            className="usage-select"
                            value={modelSort}
                            onChange={e => setModelSort(e.target.value as ModelSort)}
                          >
                            <option value="tokens">เรียงตาม Token มากสุด</option>
                            <option value="calls_today">เรียงตามเรียกวันนี้มากสุด</option>
                            <option value="calls">เรียงตามเรียกในช่วงนี้มากสุด</option>
                            <option value="cost">เรียงตามค่าใช้จ่ายมากสุด</option>
                            <option value="name">เรียงตามชื่อ A–Z</option>
                          </select>
                        </div>
                      </div>

                      {visibleModels.length === 0 ? (
                        <div className="usage-empty">
                          ไม่พบโมเดลที่ตรงกับตัวกรอง ลองเปลี่ยน Provider หรือล้างคำค้นหา
                        </div>
                      ) : (
                        <div className="usage-model-list">
                          {visibleModels.map((row: ModelUsageRow) => {
                            const mKey = modelLimitKey(row.provider, row.model);
                            const isEditing = editingLimitKey === mKey;
                            const primaryQuota = row.customWindows[0] || row.inheritedQuota;
                            const level = quotaLevel(primaryQuota?.remainingPercent ?? null);
                            const barWidth =
                              primaryQuota?.remainingPercent === null || primaryQuota?.remainingPercent === undefined
                                ? 0
                                : Math.max(0, Math.min(100, primaryQuota.remainingPercent));
                            const countdown = formatResetCountdown(primaryQuota?.resetAt);

                            return (
                              <article key={row.key} className="usage-model-row">
                                <div className="usage-model-main">
                                  <div className="usage-model-info">
                                    <div className="usage-model-name">{row.model}</div>
                                    <div className="usage-model-tags">
                                      <span className="usage-badge connected">{row.providerLabel}</span>
                                      {row.isFree && <span className="usage-badge free">:free</span>}
                                      {row.billingMode === "subscription_included" && (
                                        <span className="usage-badge">รวมในแพ็กเกจ</span>
                                      )}
                                      {row.agents.map(a => (
                                        <span key={a} className="usage-badge">
                                          <Sparkles size={10} aria-hidden="true" />
                                          {a}
                                        </span>
                                      ))}
                                      {row.usage.lastUsedAt && (
                                        <span className="usage-kpi-sub">ใช้ล่าสุด {formatClock(row.usage.lastUsedAt)}</span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="usage-model-quota">
                                    {primaryQuota ? (
                                      <>
                                        <div className="usage-model-quota-head">
                                          <span className="usage-window-label">
                                            <span>{primaryQuota.label}</span>
                                            <span className={`usage-badge ${primaryQuota.source === "live_api" ? "live" : "custom"}`}>
                                              {primaryQuota.source === "live_api" ? "สด" : "ตั้งเอง"}
                                            </span>
                                          </span>
                                          <strong className={`usage-window-remaining ${level}`}>
                                            {primaryQuota.remainingText}
                                          </strong>
                                        </div>
                                        {primaryQuota.remainingPercent !== null && (
                                          <div className="usage-bar-track" aria-hidden="true">
                                            <div className={`usage-bar-fill ${level}`} style={{ width: `${barWidth}%` }} />
                                          </div>
                                        )}
                                        <div className="usage-window-meta">
                                          <span>{[primaryQuota.usedText, primaryQuota.limitText].filter(Boolean).join(" · ")}</span>
                                          {countdown && <span>{countdown}</span>}
                                        </div>
                                      </>
                                    ) : (
                                      <div className="usage-window-meta">
                                        <span>ผู้ให้บริการไม่เปิด API โควต้าคงเหลือรายโมเดล</span>
                                      </div>
                                    )}
                                  </div>

                                  <div className="usage-model-metrics">
                                    <div className="usage-model-metric">
                                      <span>วันนี้ / {rangeLabel}</span>
                                      <strong>
                                        {row.usage.apiCallsToday.toLocaleString("th-TH")} / {row.usage.apiCalls.toLocaleString("th-TH")}
                                      </strong>
                                      <small>ครั้ง</small>
                                    </div>

                                    <div className="usage-model-metric">
                                      <span>Tokens</span>
                                      <strong>{formatCompactNumber(row.usage.totalTokens)}</strong>
                                      <small>
                                        In {formatCompactNumber(row.usage.inputTokens)} · Out {formatCompactNumber(row.usage.outputTokens)}
                                      </small>
                                    </div>

                                    <div className="usage-model-metric">
                                      <span>ค่าใช้จ่าย</span>
                                      <strong>
                                        {row.billingMode === "subscription_included" && row.usage.costUsd === 0
                                          ? "แพ็กเกจ"
                                          : row.isFree && row.usage.costUsd === 0
                                            ? "ฟรี"
                                            : formatUsd(row.usage.costUsd)}
                                      </strong>
                                      <small>เดือนนี้ {formatUsd(row.usage.costMonthUsd)}</small>
                                    </div>

                                    <button
                                      type="button"
                                      className="usage-card-link"
                                      title="ตั้งโควต้ารายวันหรือรายเดือนเฉพาะโมเดลนี้"
                                      onClick={() => setEditingLimitKey(isEditing ? null : mKey)}
                                    >
                                      <SlidersHorizontal size={13} aria-hidden="true" />
                                      {row.customLimit ? "แก้โควต้า" : "ตั้งโควต้า"}
                                    </button>
                                  </div>
                                </div>

                                {isEditing && (
                                  <InlineLimitEditor
                                    targetKey={mKey}
                                    current={row.customLimit}
                                    busy={savingLimit}
                                    onSave={handleSaveLimit}
                                    onCancel={() => setEditingLimitKey(null)}
                                  />
                                )}
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : null}
            </div>

            <div className="usage-footer">
              <span>
                ข้อมูลการใช้งานอ่านจริงจากฐานข้อมูลของ Hermes ทั้ง 3 Agent · โควต้าสดดึงตรงจาก API ของผู้ให้บริการที่รองรับ
              </span>
              {report?.generatedAt && <span>อัปเดตล่าสุด {formatClock(report.generatedAt)}</span>}
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
