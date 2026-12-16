"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { Check, CheckCircle2, ChevronDown, Eye, Loader2, RefreshCw, Search } from "lucide-react";
import type { ModelOption } from "@/lib/types";
import "./model-picker.css";

type ModelPickerProps = {
  value: string;
  onChange: (modelId: string) => void;
  models: ModelOption[];
  variant: "compact" | "field";
  disabled?: boolean;
  loading?: boolean;
  excludedCount?: number;
  onRefresh?: () => void;
  placeholder?: string;
  ariaLabel?: string;
  showFreeBadge?: boolean;
  emptyMessage?: string;
};

function formatLatency(ms?: number) {
  if (!ms || !Number.isFinite(ms)) return "พร้อมใช้";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function ModelPicker({
  value,
  onChange,
  models,
  variant,
  disabled = false,
  loading = false,
  excludedCount = 0,
  onRefresh,
  placeholder = "เลือกโมเดลที่ใช้งานได้",
  ariaLabel = "เลือกโมเดล AI ที่ใช้งานได้จริง",
  showFreeBadge = false,
  emptyMessage = "ยังไม่พบโมเดลที่ใช้งานได้จริงสำหรับผู้ให้บริการนี้",
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);

  const selected = useMemo(() => models.find(item => item.id === value), [models, value]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter(item => `${item.label} ${item.id}`.toLowerCase().includes(q));
  }, [models, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHighlight(0);
      return;
    }
    const idx = filtered.findIndex(item => item.id === value);
    setHighlight(idx >= 0 ? idx : 0);
    if (models.length > 5) {
      requestAnimationFrame(() => searchInput.current?.focus());
    }
  }, [open, models.length]);

  useEffect(() => {
    setHighlight(prev => (filtered.length ? Math.min(prev, filtered.length - 1) : 0));
  }, [filtered.length]);

  function pick(modelId: string) {
    onChange(modelId);
    setOpen(false);
  }

  const displayName = selected?.label || (value.trim() ? value.trim() : "");
  const showSecondaryId = variant === "field" && selected && selected.label !== selected.id;
  const triggerVerified = Boolean(selected);

  return (
    <Popover.Root open={open} onOpenChange={next => { if (!disabled) setOpen(next); }} modal={false}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`model-picker-trigger ${variant}`}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={selected ? `${selected.label} (${selected.id}) · ใช้งานได้จริง` : value || placeholder}
        >
          {loading ? (
            <Loader2 size={13} className="spin" aria-hidden="true" />
          ) : (
            <span className={`model-picker-dot ${triggerVerified ? "usable" : value ? "warn" : ""}`} aria-hidden="true" />
          )}
          <span className="model-picker-trigger-label">
            <strong>{loading && !displayName ? "กำลังตรวจโมเดลที่ใช้ได้…" : displayName || placeholder}</strong>
            {showSecondaryId && <code>{selected.id}</code>}
          </span>
          <ChevronDown size={14} className="model-picker-chevron" aria-hidden="true" />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className={`model-picker-content ${variant}`}
          side={variant === "compact" ? "top" : "bottom"}
          align="start"
          sideOffset={variant === "compact" ? 10 : 6}
          collisionPadding={12}
          onKeyDown={event => {
            if (!filtered.length) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlight(prev => (prev + 1) % filtered.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight(prev => (prev - 1 + filtered.length) % filtered.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const item = filtered[highlight];
              if (item) pick(item.id);
            }
          }}
        >
          <div className="model-picker-header">
            <span className={`model-picker-status ${loading ? "loading" : ""}`}>
              {loading ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <CheckCircle2 size={13} aria-hidden="true" />}
              <span>{loading ? "กำลังทดสอบโมเดลที่ใช้ได้จริง…" : `ใช้ได้จริง ${models.length} โมเดล`}</span>
              {!loading && excludedCount > 0 && <small>· ซ่อน {excludedCount} ตัวที่ใช้ไม่ได้</small>}
            </span>
            {onRefresh && (
              <button
                type="button"
                className="model-picker-refresh"
                disabled={loading}
                onClick={e => { e.stopPropagation(); onRefresh(); }}
                title="ทดสอบโมเดลที่ใช้งานได้จริงใหม่อีกครั้ง"
              >
                <RefreshCw size={11} className={loading ? "spin" : ""} aria-hidden="true" />ตรวจใหม่
              </button>
            )}
          </div>

          {models.length > 5 && (
            <div className="model-picker-search">
              <Search size={13} aria-hidden="true" />
              <input
                ref={searchInput}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="ค้นหาโมเดลที่ใช้งานได้…"
                aria-label="ค้นหาโมเดล"
              />
            </div>
          )}

          <div className="model-picker-list" role="listbox" aria-label={ariaLabel}>
            {loading && !models.length ? (
              <div className="model-picker-empty">
                <Loader2 size={18} className="spin" aria-hidden="true" />
                <span>กำลังตรวจว่าโมเดลไหนตอบกลับได้จริงบนบัญชีนี้…</span>
              </div>
            ) : !filtered.length ? (
              <div className="model-picker-empty">
                <span>{models.length ? "ไม่พบโมเดลที่ตรงกับคำค้นหา" : emptyMessage}</span>
                {!models.length && onRefresh && (
                  <button type="button" className="model-picker-refresh" disabled={loading} onClick={() => onRefresh()}>
                    <RefreshCw size={12} aria-hidden="true" />ตรวจโมเดลอีกครั้ง
                  </button>
                )}
              </div>
            ) : (
              filtered.map((item, idx) => {
                const isSelected = item.id === value;
                const isHighlighted = idx === highlight;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    key={`${item.provider}:${item.id}`}
                    className={`model-picker-option ${isSelected ? "selected" : ""} ${isHighlighted ? "highlighted" : ""}`}
                    onMouseEnter={() => setHighlight(idx)}
                    onClick={() => pick(item.id)}
                  >
                    <span className="model-picker-check" aria-hidden="true">
                      {isSelected && <Check size={14} />}
                    </span>
                    <span className="model-picker-copy">
                      <strong>{item.label}</strong>
                      {item.label !== item.id && <code>{item.id}</code>}
                    </span>
                    <span className="model-picker-badges">
                      {item.vision && (
                        <span className="model-picker-badge vision" title="รองรับภาพ">
                          <Eye size={10} aria-hidden="true" />
                        </span>
                      )}
                      {showFreeBadge && item.free && <span className="model-picker-badge free">FREE</span>}
                      <span className="model-picker-badge ok">{formatLatency(item.latencyMs)}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
