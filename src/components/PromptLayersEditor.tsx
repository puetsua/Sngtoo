import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Copy, GripVertical, Plus, Trash2 } from "lucide-react";
import type { PromptLayer } from "../types";
import { toggleLineComments } from "../utils/promptComments";
import {
  cutCurrentLine, deleteSelectedLines, duplicateSelectedLines,
  getCurrentLineText, insertLineAbove, moveSelectedLines, selectCurrentLine,
} from "../utils/promptEditing";
import { createPromptLayer, layerSummary } from "../utils/promptLayers";
import { adjustPromptWeight, PROMPT_WEIGHT_STEP } from "../utils/promptWeight";
import type { ContextMenuItem } from "./ContextMenu";
import { Switch } from "./Switch";

const MIN_H = 46;
const MAX_AUTO_H = 420;

function handleWeightKey(e: ReactKeyboardEvent<HTMLTextAreaElement>, value: string, onChange: (v: string) => void) {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  const el = e.currentTarget;
  const next = adjustPromptWeight(value, el.selectionStart, el.selectionEnd, e.key === "ArrowUp" ? PROMPT_WEIGHT_STEP : -PROMPT_WEIGHT_STEP);
  if (!next) return;
  e.preventDefault();
  flushSync(() => onChange(next.value));
  el.setSelectionRange(next.selStart, next.selEnd);
}

export interface PromptLayerLabels {
  add: string; newName: string; copySuffix: string; duplicate: string; delete: string;
  empty: string; namePlaceholder: string; cut: string; copy: string; paste: string;
  selectAll: string; toggleComment: string; enable: string; disable: string; moveUp: string; moveDown: string;
}

export function PromptLayersEditor({
  label, layers, onChange, placeholder, examplePrompt, exampleTabHint, labels, headerLeftExtra, headerRightExtra,
  textareaRef, dragLabel, active = true, onActivate, onOpenContextMenu, onFeedback,
}: {
  label: string; layers: PromptLayer[]; onChange: (next: PromptLayer[]) => void; placeholder?: string;
  examplePrompt?: string; exampleTabHint?: string;
  labels: PromptLayerLabels; headerLeftExtra?: ReactNode; headerRightExtra?: ReactNode;
  textareaRef?: RefObject<HTMLTextAreaElement | null>; dragLabel?: string; active?: boolean;
  onActivate?: () => void; onOpenContextMenu?: (x: number, y: number, items: ContextMenuItem[]) => void;
  onFeedback?: (text: string, warn?: boolean) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(() => (layers.find((l) => !l.collapsed) ?? layers[0])?.id ?? null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dragInsertAfter, setDragInsertAfter] = useState(false);
  const [composing, setComposing] = useState(false);
  const [ghostDismissed, setGhostDismissed] = useState(false);
  const innerTaRef = useRef<HTMLTextAreaElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const pendingNameFocusRef = useRef<string | null>(null);
  const lastAutoHRef = useRef(0);
  const lastWRef = useRef(-1);
  const exampleHintId = useId();

  const selected = layers.find((l) => l.id === selectedId) ?? layers.find((l) => !l.collapsed) ?? layers[0] ?? null;
  const expandedLayer = active ? selected : null;
  const allLayersEmpty = layers.every((l) => !l.content.trim());
  const showExampleGhost = Boolean(examplePrompt && expandedLayer && expandedLayer.content === "" && allLayersEmpty && !composing && !ghostDismissed);

  useEffect(() => {
    setComposing(false);
    setGhostDismissed(false);
  }, [expandedLayer?.id]);

  useEffect(() => {
    setGhostDismissed(false);
  }, [examplePrompt]);

  useEffect(() => {
    if (!active || pendingNameFocusRef.current === null) return;
    const pendingId = pendingNameFocusRef.current;
    pendingNameFocusRef.current = null;
    if (selected && pendingId === selected.id) { nameInputRef.current?.focus(); nameInputRef.current?.select(); }
  }, [active, selected?.id]);

  useEffect(() => {
    const exp = layers.find((l) => !l.collapsed);
    if (exp) setSelectedId(exp.id);
    else if (!layers.some((l) => l.id === selectedId)) setSelectedId(layers[0]?.id ?? null);
  }, [layers, selectedId]);

  const updateLayer = (id: string, patch: Partial<PromptLayer>) => onChange(layers.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const expandOnly = (id: string) => layers.map((l) => ({ ...l, collapsed: l.id !== id }));
  const setTaRef = useCallback((el: HTMLTextAreaElement | null) => { innerTaRef.current = el; if (textareaRef) textareaRef.current = el; }, [textareaRef]);

  const fitTa = useCallback((el: HTMLTextAreaElement, layer: PromptLayer) => {
    if (layer.textareaHeight && layer.textareaHeight > 0) {
      const h = Math.round(layer.textareaHeight);
      el.style.height = `${h}px`;
      lastAutoHRef.current = h;
      return;
    }
    el.style.height = "auto";
    const ghostH = ghostRef.current ? ghostRef.current.scrollHeight + 2 : 0;
    const h = Math.min(MAX_AUTO_H, Math.max(MIN_H, el.scrollHeight + 2, ghostH));
    el.style.height = `${h}px`;
    lastAutoHRef.current = h;
  }, []);

  useLayoutEffect(() => {
    if (innerTaRef.current && expandedLayer) fitTa(innerTaRef.current, expandedLayer);
  }, [expandedLayer?.id, expandedLayer?.content, expandedLayer?.textareaHeight, expandedLayer, showExampleGhost, examplePrompt, fitTa]);

  useEffect(() => {
    const el = innerTaRef.current;
    if (!el || !expandedLayer) return;
    lastWRef.current = -1;
    const layer = expandedLayer;
    const obs = new ResizeObserver(([entry]) => {
      const target = innerTaRef.current;
      if (!entry || !target) return;
      const w = entry.contentRect.width;
      if (lastWRef.current < 0) { lastWRef.current = w; return; }
      if (Math.abs(w - lastWRef.current) > 1) { lastWRef.current = w; if (!layer.textareaHeight) fitTa(target, layer); return; }
      const h = target.getBoundingClientRect().height;
      if (Math.abs(h - (layer.textareaHeight ?? lastAutoHRef.current)) > 2) updateLayer(layer.id, { textareaHeight: Math.round(h) });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [expandedLayer, fitTa, layers]);

  useEffect(() => {
    const ghost = ghostRef.current;
    if (!ghost || !expandedLayer || expandedLayer.textareaHeight) return;
    const layer = expandedLayer;
    const obs = new ResizeObserver(() => {
      if (innerTaRef.current) fitTa(innerTaRef.current, layer);
    });
    obs.observe(ghost);
    return () => obs.disconnect();
  }, [showExampleGhost, expandedLayer, fitTa]);

  const addLayer = () => {
    let name = labels.newName, n = 2;
    const existing = new Set(layers.map((l) => l.name));
    while (existing.has(name)) name = `${labels.newName} ${n++}`;
    const next = createPromptLayer(name, "", { collapsed: false });
    onChange([...expandOnly(next.id), next]);
    setSelectedId(next.id);
  };

  const duplicateLayer = (layer: PromptLayer) => {
    const idx = layers.findIndex((l) => l.id === layer.id);
    if (idx < 0) return;
    const copy = createPromptLayer(`${layer.name} ${labels.copySuffix}`.trim(), layer.content, { enabled: layer.enabled, collapsed: false });
    const next = [...expandOnly(copy.id)];
    next.splice(idx + 1, 0, copy);
    onChange(next);
    setSelectedId(copy.id);
  };

  const deleteLayer = (layer: PromptLayer) => {
    const idx = layers.findIndex((l) => l.id === layer.id);
    if (idx < 0) return;
    const rest = layers.filter((l) => l.id !== layer.id);
    if (!rest.length) {
      const fresh = createPromptLayer(labels.newName, "", { collapsed: false });
      onChange([fresh]);
      return setSelectedId(fresh.id);
    }
    const neighbor = rest[Math.min(idx, rest.length - 1)];
    onChange(neighbor ? rest.map((l) => ({ ...l, collapsed: l.id !== neighbor.id })) : rest);
    if (neighbor) setSelectedId(neighbor.id);
  };

  const moveLayer = (layer: PromptLayer, delta: number) => {
    const idx = layers.findIndex((l) => l.id === layer.id), to = idx + delta;
    if (idx < 0 || to < 0 || to >= layers.length) return;
    const next = [...layers];
    [next[idx], next[to]] = [next[to], next[idx]];
    onChange(next);
  };

  const handleDrop = (target: PromptLayer) => {
    const fromId = draggingId, after = dragInsertAfter;
    setDraggingId(null); setDragOverId(null); setDragInsertAfter(false);
    if (!fromId || fromId === target.id) return;
    const fromIdx = layers.findIndex((l) => l.id === fromId), toIdx = layers.findIndex((l) => l.id === target.id);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...layers];
    const [moved] = next.splice(fromIdx, 1);
    const ins = toIdx + (after ? 1 : 0) - (fromIdx < toIdx + (after ? 1 : 0) ? 1 : 0);
    next.splice(ins, 0, moved);
    onChange(next);
  };

  const openTextareaMenu = (layer: PromptLayer, el: HTMLTextAreaElement, x: number, y: number) => {
    if (!onOpenContextMenu) return;
    const s = el.selectionStart, e = el.selectionEnd, hasSel = e > s;
    const apply = (content: string, ns: number, ne = ns) => {
      updateLayer(layer.id, { content });
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(ns, ne); });
    };
    const clip = (fn: () => Promise<void>) => () => void fn().catch((err) => onFeedback?.(err instanceof Error ? err.message : String(err), true));
    onOpenContextMenu(x, y, [
      { label: labels.cut, shortcut: "Ctrl+X", disabled: !hasSel && !el.value.length, onSelect: () => {
        const text = hasSel ? el.value.slice(s, e) : cutCurrentLine(el.value, s)?.text;
        const cut = hasSel ? { value: el.value.slice(0, s) + el.value.slice(e), cursor: s } : cutCurrentLine(el.value, s);
        if (text === undefined || !cut) return;
        apply(cut.value, cut.cursor);
        void navigator.clipboard.writeText(text).catch((err) => onFeedback?.(err instanceof Error ? err.message : String(err), true));
      } },
      { label: labels.copy, shortcut: "Ctrl+C", disabled: !hasSel && !el.value.length, onSelect: clip(async () => {
        if (hasSel) {
          await navigator.clipboard.writeText(el.value.slice(s, e));
          requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s, e); });
        } else {
          const line = getCurrentLineText(el.value, s);
          if (line === null) return;
          await navigator.clipboard.writeText(line);
          requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s, e); });
        }
      }) },
      { label: labels.paste, shortcut: "Ctrl+V", onSelect: clip(async () => { const text = await navigator.clipboard.readText(); if (text) apply(el.value.slice(0, s) + text + el.value.slice(e), s + text.length); }) },
      { separator: true },
      { label: labels.selectAll, shortcut: "Ctrl+A", disabled: !el.value.length, onSelect: () => { el.focus(); el.select(); } },
      { separator: true },
      { label: labels.toggleComment, shortcut: "Ctrl+/", onSelect: () => { const n = toggleLineComments(layer.content, s, e); apply(n.value, n.selStart, n.selEnd); } },
    ]);
  };

  const openLayerMenu = (layer: PromptLayer, x: number, y: number) => {
    if (!onOpenContextMenu) return;
    const idx = layers.findIndex((l) => l.id === layer.id);
    onOpenContextMenu(x, y, [
      { label: layer.enabled ? labels.disable : labels.enable, onSelect: () => updateLayer(layer.id, { enabled: !layer.enabled }) },
      { separator: true },
      { label: labels.duplicate, onSelect: () => duplicateLayer(layer) },
      { label: labels.delete, danger: true, onSelect: () => deleteLayer(layer) },
      { separator: true },
      { label: labels.moveUp, disabled: idx <= 0, onSelect: () => moveLayer(layer, -1) },
      { label: labels.moveDown, disabled: idx < 0 || idx >= layers.length - 1, onSelect: () => moveLayer(layer, 1) },
    ]);
  };

  return (
    <div onMouseDownCapture={() => onActivate?.()} onFocusCapture={() => onActivate?.()}>
      <div className="relative mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium tracking-wide text-fg-muted">{label}</span>
          {headerLeftExtra}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={addLayer} className="ds-focus-ring inline-flex items-center gap-1 rounded-control px-1.5 py-1 text-xs font-medium text-fg-accent transition hover:bg-state-hover hover:text-fg-strong">
            <Plus aria-hidden="true" className="h-3 w-3" />{labels.add}
          </button>
          {headerRightExtra}
        </div>
      </div>

      <div className="overflow-hidden rounded-card border border-line-subtle bg-canvas">
        {layers.map((layer) => {
          const isCurrent = selected?.id === layer.id;
          const expanded = active && isCurrent;
          const summary = layerSummary(layer);
          return (
            <div
              key={layer.id}
              onDragOver={(e) => {
                if (!draggingId || draggingId === layer.id) return;
                e.preventDefault();
                setDragOverId(layer.id);
                const rect = e.currentTarget.getBoundingClientRect();
                setDragInsertAfter(e.clientY > rect.top + rect.height / 2);
              }}
              onDragLeave={() => { if (dragOverId === layer.id) setDragOverId(null); }}
              onDrop={(e) => { e.preventDefault(); handleDrop(layer); }}
              className={`relative ${layers.length > 1 ? "border-b border-line-subtle last:border-b-0" : ""} ${
                draggingId === layer.id ? "opacity-50 outline outline-1 outline-dashed outline-focus-ring outline-offset-[-1px]" : ""
              }`}
            >
              {dragOverId === layer.id && draggingId && draggingId !== layer.id && (
                <div className={`pointer-events-none absolute right-1.5 left-1.5 z-10 h-0.5 rounded-chip bg-accent ${dragInsertAfter ? "-bottom-px" : "-top-px"}`}>
                  <span className="absolute top-1/2 -left-1 h-2 w-2 -translate-y-1/2 rounded-pill bg-accent" />
                </div>
              )}
              <div
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openLayerMenu(layer, e.clientX, e.clientY); }}
                className={`group flex min-h-[36px] items-center gap-2 px-2 py-1.5 transition ${expanded ? "bg-accent-subtle shadow-[inset_2px_0_0_var(--color-accent)]" : ""}`}
              >
                <span
                  draggable
                  onDragStart={(e) => {
                    setDraggingId(layer.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", layer.id);
                    const header = e.currentTarget.parentElement;
                    if (header) {
                      const ghost = header.cloneNode(true) as HTMLElement;
                      const srcIn = header.querySelector("input"), gIn = ghost.querySelector("input");
                      if (srcIn && gIn) gIn.value = srcIn.value;
                      ghost.querySelectorAll("*").forEach((el) => el.classList.remove("opacity-0"));
                      ghost.style.cssText = `position:fixed;top:-9999px;left:0;width:${header.offsetWidth}px;transform:rotate(-1.2deg);border-radius:8px;background:var(--color-raised);box-shadow:0 14px 34px var(--color-scrim);opacity:.95;pointer-events:none;`;
                      document.body.appendChild(ghost);
                      e.dataTransfer.setDragImage(ghost, 24, 16);
                      requestAnimationFrame(() => ghost.remove());
                    }
                  }}
                  onDragEnd={() => { setDraggingId(null); setDragOverId(null); setDragInsertAfter(false); }}
                  title={dragLabel}
                  className="flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-fg-subtle opacity-0 transition-opacity hover:text-fg-muted group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing"
                >
                  <GripVertical aria-hidden="true" className="h-icon-sm w-icon-sm" />
                </span>

                <Switch size="sm" checked={layer.enabled} onChange={(enabled) => updateLayer(layer.id, { enabled })} label={`${layer.name} (${layer.enabled ? labels.disable : labels.enable})`} />

                {expanded ? (
                  <>
                    <div title={labels.namePlaceholder} className="flex min-w-0 flex-1 items-center border-b border-transparent px-0.5 py-0.5 transition hover:border-line-strong focus-within:border-line-accent">
                      <input
                        ref={nameInputRef} value={layer.name} onChange={(e) => updateLayer(layer.id, { name: e.target.value })}
                        placeholder={labels.namePlaceholder} aria-label={labels.namePlaceholder}
                        className="ds-focus-ring min-w-0 flex-1 bg-transparent text-xs font-medium text-fg-strong placeholder:text-fg-subtle"
                      />
                    </div>
                    <button type="button" onClick={() => duplicateLayer(layer)} title={labels.duplicate} aria-label={labels.duplicate} className="ds-focus-ring flex h-control-sm w-control-sm shrink-0 items-center justify-center rounded-control text-fg-subtle opacity-0 transition hover:bg-state-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100">
                      <Copy aria-hidden="true" className="h-icon-sm w-icon-sm" />
                    </button>
                    <button type="button" onClick={() => deleteLayer(layer)} title={labels.delete} aria-label={labels.delete} className="ds-focus-ring flex h-control-sm w-control-sm shrink-0 items-center justify-center rounded-control text-fg-subtle opacity-0 transition hover:bg-state-hover hover:text-fg-danger focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100">
                      <Trash2 aria-hidden="true" className="h-icon-sm w-icon-sm" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setSelectedId(layer.id); onChange(expandOnly(layer.id)); }}
                    onFocus={() => { pendingNameFocusRef.current = layer.id; }}
                    onBlur={() => { if (pendingNameFocusRef.current === layer.id) pendingNameFocusRef.current = null; }}
                    className="ds-focus-ring flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className={`max-w-[45%] shrink-0 truncate text-xs font-medium ${layer.enabled ? "text-fg-strong" : "text-fg-subtle"}`}>{layer.name}</span>
                    <span className={`min-w-0 flex-1 truncate text-xs ${layer.enabled ? "text-fg-subtle" : "text-fg-disabled line-through opacity-70"}`}>{summary || labels.empty}</span>
                  </button>
                )}
              </div>

              {expanded && (
                <div className="border-t border-line-subtle p-2">
                  <div className="relative">
                  <textarea
                    ref={setTaRef} rows={1} aria-label={layer.name || label}
                    aria-describedby={showExampleGhost && examplePrompt ? exampleHintId : undefined}
                    value={layer.content} placeholder={showExampleGhost ? undefined : placeholder}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={() => setComposing(false)}
                    onBlur={() => { setComposing(false); setGhostDismissed(false); }}
                    onChange={(e) => updateLayer(layer.id, { content: e.target.value })}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openTextareaMenu(layer, e.currentTarget, e.clientX, e.clientY); }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape" && showExampleGhost) {
                        e.preventDefault();
                        e.stopPropagation();
                        setGhostDismissed(true);
                        return;
                      }
                      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && showExampleGhost && examplePrompt) {
                        e.preventDefault();
                        const el = e.currentTarget;
                        flushSync(() => updateLayer(layer.id, { content: examplePrompt }));
                        el.setSelectionRange(examplePrompt.length, examplePrompt.length);
                        return;
                      }
                      handleWeightKey(e, e.currentTarget.value, (content) => updateLayer(layer.id, { content }));
                      const el = e.currentTarget;
                      const mod = e.ctrlKey || e.metaKey;
                      const key = e.key.toLowerCase();
                      const applyEdit = (next: { value: string; selStart: number; selEnd: number } | null) => {
                        if (!next) return false;
                        e.preventDefault();
                        flushSync(() => updateLayer(layer.id, { content: next.value }));
                        el.setSelectionRange(next.selStart, next.selEnd);
                        return true;
                      };

                      // Ctrl+X (no selection): cut current line
                      if (mod && !e.shiftKey && !e.altKey && key === "x" && el.selectionStart === el.selectionEnd) {
                        const cut = cutCurrentLine(el.value, el.selectionStart);
                        if (!cut) return;
                        e.preventDefault();
                        flushSync(() => updateLayer(layer.id, { content: cut.value }));
                        el.setSelectionRange(cut.cursor, cut.cursor);
                        void navigator.clipboard.writeText(cut.text).catch((err) => onFeedback?.(err instanceof Error ? err.message : String(err), true));
                        return;
                      }
                      // Ctrl+C (no selection): copy current line
                      if (mod && !e.shiftKey && !e.altKey && key === "c" && el.selectionStart === el.selectionEnd) {
                        const line = getCurrentLineText(el.value, el.selectionStart);
                        if (line === null) return;
                        e.preventDefault();
                        void navigator.clipboard.writeText(line).catch((err) => onFeedback?.(err instanceof Error ? err.message : String(err), true));
                        return;
                      }
                      // Ctrl+Shift+K: delete line(s)
                      if (mod && e.shiftKey && !e.altKey && key === "k") {
                        applyEdit(deleteSelectedLines(el.value, el.selectionStart, el.selectionEnd));
                        return;
                      }
                      // Ctrl+L: select current line (repeat to extend)
                      if (mod && !e.shiftKey && !e.altKey && key === "l") {
                        const sel = selectCurrentLine(el.value, el.selectionStart, el.selectionEnd);
                        if (!sel) return;
                        e.preventDefault();
                        el.setSelectionRange(sel.selStart, sel.selEnd);
                        return;
                      }
                      // Ctrl+Shift+Enter: insert blank line above
                      if (mod && e.shiftKey && !e.altKey && e.key === "Enter") {
                        applyEdit(insertLineAbove(el.value, el.selectionStart));
                        return;
                      }
                      // Alt+Up / Alt+Down: move line(s); Shift+Alt+Up / Shift+Alt+Down: duplicate line(s)
                      if (!mod && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                        const dir: -1 | 1 = e.key === "ArrowUp" ? -1 : 1;
                        applyEdit(e.shiftKey
                          ? duplicateSelectedLines(el.value, el.selectionStart, el.selectionEnd, dir)
                          : moveSelectedLines(el.value, el.selectionStart, el.selectionEnd, dir));
                        return;
                      }
                      // Ctrl+/: toggle line comment
                      if (mod && e.key === "/") {
                        e.preventDefault();
                        const n = toggleLineComments(layer.content, el.selectionStart, el.selectionEnd);
                        updateLayer(layer.id, { content: n.value });
                        requestAnimationFrame(() => el.setSelectionRange(n.selStart, n.selEnd));
                      }
                    }}
                    className="ds-focus-ring block min-h-[46px] w-full resize-y rounded-card border border-line-control bg-sunken p-2.5 text-xs leading-relaxed text-fg-strong placeholder:text-fg-subtle"
                  />
                  {showExampleGhost && examplePrompt && (
                    <>
                      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-card">
                        <div
                          ref={ghostRef}
                          className="border border-transparent p-2.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-fg-subtle select-none"
                        >
                          <span>{examplePrompt}</span>{" "}
                          <kbd className="inline-flex items-center whitespace-nowrap rounded-chip border border-line-strong bg-raised px-1.5 font-mono text-2xs font-medium text-fg-muted">
                            Tab →
                          </kbd>
                        </div>
                      </div>
                      {exampleTabHint && (
                        <span id={exampleHintId} className="sr-only">
                          {exampleTabHint.replace("{example}", examplePrompt)}
                        </span>
                      )}
                    </>
                  )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
