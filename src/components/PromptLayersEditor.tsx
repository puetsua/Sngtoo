import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  Copy,
  GripVertical,
  Lock,
  Plus,
  Trash2,
  Unlock,
} from "lucide-react";
import type { PromptLayer } from "../types";
import { toggleLineComments } from "../utils/promptComments";
import { createPromptLayer, layerSummary } from "../utils/promptLayers";
import {
  adjustPromptWeight,
  PROMPT_WEIGHT_STEP,
} from "../utils/promptWeight";
import type { ContextMenuItem } from "./ContextMenu";

const TEXTAREA_MIN_HEIGHT = 46;
const TEXTAREA_MAX_AUTO_HEIGHT = 420;

function handlePromptWeightShortcut(
  e: ReactKeyboardEvent<HTMLTextAreaElement>,
  value: string,
  onChange: (next: string) => void
) {
  if (
    !(e.ctrlKey || e.metaKey) ||
    e.shiftKey ||
    e.altKey ||
    (e.key !== "ArrowUp" && e.key !== "ArrowDown")
  ) {
    return;
  }
  const el = e.currentTarget;
  const next = adjustPromptWeight(
    value,
    el.selectionStart,
    el.selectionEnd,
    e.key === "ArrowUp" ? PROMPT_WEIGHT_STEP : -PROMPT_WEIGHT_STEP
  );
  if (!next) return;
  e.preventDefault();
  flushSync(() => onChange(next.value));
  el.setSelectionRange(next.selStart, next.selEnd);
}

export interface PromptLayerLabels {
  add: string;
  newName: string;
  copySuffix: string;
  duplicate: string;
  delete: string;
  lock: string;
  unlock: string;
  empty: string;
  namePlaceholder: string;
  cut: string;
  copy: string;
  paste: string;
  selectAll: string;
  toggleComment: string;
  enable: string;
  disable: string;
  moveUp: string;
  moveDown: string;
}

interface PromptLayersEditorProps {
  label: string;
  layers: PromptLayer[];
  onChange: (next: PromptLayer[]) => void;
  placeholder?: string;
  labels: PromptLayerLabels;
  headerLeftExtra?: ReactNode;
  headerActionsExtra?: ReactNode;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  dragLabel?: string;
  active?: boolean;
  onActivate?: () => void;
  onOpenContextMenu?: (x: number, y: number, items: ContextMenuItem[]) => void;
  onFeedback?: (text: string, warn?: boolean) => void;
}

export function PromptLayersEditor({
  label,
  layers,
  onChange,
  placeholder,
  labels,
  headerLeftExtra,
  headerActionsExtra,
  textareaRef,
  dragLabel,
  active = true,
  onActivate,
  onOpenContextMenu,
  onFeedback,
}: PromptLayersEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const expanded = layers.find((l) => !l.collapsed);
    return expanded?.id ?? layers[0]?.id ?? null;
  });
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const innerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastAutoHeightRef = useRef(0);
  const lastWidthRef = useRef(-1);

  const selected =
    layers.find((l) => l.id === selectedId) ??
    layers.find((l) => !l.collapsed) ??
    layers[0] ??
    null;
  // Only the active (selected) layer is expanded; there is no manual
  // per-layer collapse anymore.
  const expandedLayer = selected;

  // Keep the highlighted row in sync with externally restored state
  // (session restore, tab switch, undo/redo, applying image settings).
  useEffect(() => {
    const expanded = layers.find((l) => !l.collapsed);
    if (expanded) {
      setSelectedId(expanded.id);
    } else if (!layers.some((l) => l.id === selectedId)) {
      setSelectedId(layers[0]?.id ?? null);
    }
  }, [layers, selectedId]);

  const updateLayer = (id: string, patch: Partial<PromptLayer>) => {
    onChange(layers.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const expandOnly = (id: string) =>
    layers.map((l) => ({ ...l, collapsed: l.id !== id }));

  const setTextareaRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      innerTextareaRef.current = el;
      if (textareaRef) textareaRef.current = el;
    },
    [textareaRef]
  );

  const fitTextarea = useCallback(
    (el: HTMLTextAreaElement, layer: PromptLayer) => {
      if (layer.textareaHeight && layer.textareaHeight > 0) {
        const height = Math.round(layer.textareaHeight);
        el.style.height = `${height}px`;
        lastAutoHeightRef.current = height;
        return;
      }
      el.style.height = "auto";
      const height = Math.min(
        TEXTAREA_MAX_AUTO_HEIGHT,
        Math.max(TEXTAREA_MIN_HEIGHT, el.scrollHeight + 2)
      );
      el.style.height = `${height}px`;
      lastAutoHeightRef.current = height;
    },
    []
  );

  // Auto-size to prompt length by default, or restore the user's saved size.
  useLayoutEffect(() => {
    const el = innerTextareaRef.current;
    if (!el || !expandedLayer) return;
    fitTextarea(el, expandedLayer);
  }, [
    expandedLayer?.id,
    expandedLayer?.content,
    expandedLayer?.textareaHeight,
    expandedLayer,
    fitTextarea,
  ]);

  // Track manual resize and sidebar width changes while a textarea is open.
  useEffect(() => {
    const el = innerTextareaRef.current;
    if (!el || !expandedLayer) return;
    lastWidthRef.current = -1;
    const layer = expandedLayer;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const target = innerTextareaRef.current;
      if (!entry || !target) return;
      const width = entry.contentRect.width;
      if (lastWidthRef.current < 0) {
        lastWidthRef.current = width;
        return;
      }
      if (Math.abs(width - lastWidthRef.current) > 1) {
        lastWidthRef.current = width;
        if (!layer.textareaHeight) fitTextarea(target, layer);
        return;
      }
      const height = target.getBoundingClientRect().height;
      const expected = layer.textareaHeight ?? lastAutoHeightRef.current;
      if (Math.abs(height - expected) > 2) {
        updateLayer(layer.id, { textareaHeight: Math.round(height) });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [expandedLayer, fitTextarea, layers]);

  const selectRow = (layer: PromptLayer) => {
    setSelectedId(layer.id);
    onChange(expandOnly(layer.id));
  };

  const addLayer = () => {
    const base = labels.newName;
    let name = base;
    let n = 2;
    const existing = new Set(layers.map((l) => l.name));
    while (existing.has(name)) {
      name = `${base} ${n++}`;
    }
    const next = createPromptLayer(name, "", { collapsed: false });
    onChange([...expandOnly(next.id), next]);
    setSelectedId(next.id);
  };

  const duplicateLayer = (layer: PromptLayer) => {
    const idx = layers.findIndex((l) => l.id === layer.id);
    if (idx < 0) return;
    const copy = createPromptLayer(
      `${layer.name} ${labels.copySuffix}`.trim(),
      layer.content,
      { enabled: layer.enabled, locked: false, collapsed: false }
    );
    const next = [...expandOnly(copy.id)];
    next.splice(idx + 1, 0, copy);
    onChange(next);
    setSelectedId(copy.id);
  };

  const deleteLayer = (layer: PromptLayer) => {
    if (layer.locked) return;
    const idx = layers.findIndex((l) => l.id === layer.id);
    if (idx < 0) return;
    const rest = layers.filter((l) => l.id !== layer.id);
    if (rest.length === 0) {
      const fresh = createPromptLayer(labels.newName, "", {
        collapsed: false,
      });
      onChange([fresh]);
      setSelectedId(fresh.id);
      return;
    }
    const neighbor = rest[Math.min(idx, rest.length - 1)];
    onChange(
      neighbor
        ? rest.map((l) => ({ ...l, collapsed: l.id !== neighbor.id }))
        : rest
    );
    if (neighbor) setSelectedId(neighbor.id);
  };

  const canDropOn = (fromId: string, toId: string) => {
    if (fromId === toId) return false;
    const fromIdx = layers.findIndex((l) => l.id === fromId);
    const toIdx = layers.findIndex((l) => l.id === toId);
    if (fromIdx < 0 || toIdx < 0) return false;
    if (layers[fromIdx].locked || layers[toIdx].locked) return false;
    const lo = Math.min(fromIdx, toIdx);
    const hi = Math.max(fromIdx, toIdx);
    for (let i = lo; i <= hi; i += 1) {
      if (layers[i].locked) return false;
    }
    return true;
  };

  const moveLayer = (layer: PromptLayer, delta: number) => {
    const idx = layers.findIndex((l) => l.id === layer.id);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= layers.length) return;
    const target = layers[targetIdx];
    if (!canDropOn(layer.id, target.id)) return;
    const next = [...layers];
    [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
    onChange(next);
  };

  const handleDrop = (target: PromptLayer) => {
    const fromId = draggingId;
    setDraggingId(null);
    setDragOverId(null);
    if (!fromId || !canDropOn(fromId, target.id)) return;
    const fromIdx = layers.findIndex((l) => l.id === fromId);
    const toIdx = layers.findIndex((l) => l.id === target.id);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...layers];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onChange(next);
  };

  const openTextareaMenu = (
    layer: PromptLayer,
    el: HTMLTextAreaElement,
    x: number,
    y: number
  ) => {
    if (!onOpenContextMenu) return;
    const selStart = el.selectionStart;
    const selEnd = el.selectionEnd;
    const hasSelection = selEnd > selStart;
    const reportError = (err: unknown) => {
      onFeedback?.(err instanceof Error ? err.message : String(err), true);
    };
    const cut = async () => {
      try {
        await navigator.clipboard.writeText(
          el.value.slice(selStart, selEnd)
        );
        updateLayer(layer.id, {
          content: el.value.slice(0, selStart) + el.value.slice(selEnd),
        });
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(selStart, selStart);
        });
      } catch (err) {
        reportError(err);
      }
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(
          el.value.slice(selStart, selEnd)
        );
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(selStart, selEnd);
        });
      } catch (err) {
        reportError(err);
      }
    };
    const paste = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        updateLayer(layer.id, {
          content: el.value.slice(0, selStart) + text + el.value.slice(selEnd),
        });
        const caret = selStart + text.length;
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(caret, caret);
        });
      } catch (err) {
        reportError(err);
      }
    };
    const items: ContextMenuItem[] = [
      {
        label: labels.cut,
        shortcut: "Ctrl+X",
        disabled: layer.locked || !hasSelection,
        onSelect: () => void cut(),
      },
      {
        label: labels.copy,
        shortcut: "Ctrl+C",
        disabled: !hasSelection,
        onSelect: () => void copy(),
      },
      {
        label: labels.paste,
        shortcut: "Ctrl+V",
        disabled: layer.locked,
        onSelect: () => void paste(),
      },
      { separator: true },
      {
        label: labels.selectAll,
        shortcut: "Ctrl+A",
        disabled: el.value.length === 0,
        onSelect: () => {
          el.focus();
          el.select();
        },
      },
      { separator: true },
      {
        label: labels.toggleComment,
        shortcut: "Ctrl+/",
        disabled: layer.locked,
        onSelect: () => {
          const next = toggleLineComments(
            layer.content,
            selStart,
            selEnd
          );
          updateLayer(layer.id, { content: next.value });
          requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(next.selStart, next.selEnd);
          });
        },
      },
    ];
    onOpenContextMenu(x, y, items);
  };

  const openLayerMenu = (layer: PromptLayer, x: number, y: number) => {
    if (!onOpenContextMenu) return;
    const idx = layers.findIndex((l) => l.id === layer.id);
    const prev = idx > 0 ? layers[idx - 1] : null;
    const next = idx >= 0 && idx < layers.length - 1 ? layers[idx + 1] : null;
    const items: ContextMenuItem[] = [
      {
        label: layer.enabled ? labels.disable : labels.enable,
        onSelect: () =>
          updateLayer(layer.id, { enabled: !layer.enabled }),
      },
      { separator: true },
      {
        label: labels.duplicate,
        onSelect: () => duplicateLayer(layer),
      },
      {
        label: labels.delete,
        disabled: layer.locked,
        danger: true,
        onSelect: () => deleteLayer(layer),
      },
      { separator: true },
      {
        label: labels.moveUp,
        disabled: !prev || !canDropOn(layer.id, prev.id),
        onSelect: () => moveLayer(layer, -1),
      },
      {
        label: labels.moveDown,
        disabled: !next || !canDropOn(layer.id, next.id),
        onSelect: () => moveLayer(layer, 1),
      },
      { separator: true },
      {
        label: layer.locked ? labels.unlock : labels.lock,
        onSelect: () =>
          updateLayer(layer.id, { locked: !layer.locked }),
      },
    ];
    onOpenContextMenu(x, y, items);
  };

  return (
    <div onMouseDownCapture={() => onActivate?.()} onFocusCapture={() => onActivate?.()}>
      <div className="relative mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium tracking-wide text-zinc-400">
            {label}
          </span>
          {headerLeftExtra}
        </div>
        <div className="flex items-center gap-1">
          {headerActionsExtra}
          <button
            type="button"
            onClick={addLayer}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-indigo-300 transition hover:bg-white/5 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />
            {labels.add}
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-white/8 bg-[#0f1116]">
        {layers.map((layer) => {
          const isCurrent = selected?.id === layer.id;
          const isSelected = active && isCurrent;
          const expanded = isCurrent;
          const summary = layerSummary(layer);
          return (
            <div
              key={layer.id}
              onDragOver={(e) => {
                if (draggingId && canDropOn(draggingId, layer.id)) {
                  e.preventDefault();
                  setDragOverId(layer.id);
                }
              }}
              onDragLeave={() => {
                if (dragOverId === layer.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(layer);
              }}
              className={`${
                layers.length > 1 ? "border-b border-white/6 last:border-b-0" : ""
              } ${dragOverId === layer.id && draggingId !== layer.id ? "ring-1 ring-indigo-400/50 ring-inset" : ""} ${
                draggingId === layer.id ? "opacity-50" : ""
              }`}
            >
              <div
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openLayerMenu(layer, e.clientX, e.clientY);
                }}
                className={`group flex min-h-[36px] items-center gap-2 px-2 py-1.5 transition ${
                  isSelected ? "bg-indigo-500/10 shadow-[inset_2px_0_0_#818cf8]" : ""
                }`}
              >
                <span
                  draggable={!layer.locked}
                  onDragStart={(e) => {
                    if (layer.locked) {
                      e.preventDefault();
                      return;
                    }
                    setDraggingId(layer.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", layer.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  title={dragLabel}
                  className={`flex h-5 w-4 shrink-0 items-center justify-center transition-opacity ${
                    layer.locked
                      ? "cursor-not-allowed text-zinc-700 opacity-40"
                      : "cursor-grab text-zinc-600 opacity-0 hover:text-zinc-400 group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing"
                  }`}
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </span>

                <button
                  type="button"
                  role="switch"
                  aria-checked={layer.enabled}
                  aria-label={`${layer.name} ${layer.enabled ? "on" : "off"}`}
                  onClick={() => updateLayer(layer.id, { enabled: !layer.enabled })}
                  className={`relative h-4 w-7 shrink-0 rounded-full transition ${
                    layer.enabled ? "bg-indigo-500" : "bg-[#2c303b]"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full transition ${
                      layer.enabled
                        ? "right-0.5 bg-white"
                        : "left-0.5 bg-zinc-400"
                    }`}
                  />
                </button>

                {expanded ? (
                  <>
                    <div
                      title={labels.namePlaceholder}
                      className={`flex min-w-0 flex-1 items-center border-b px-0.5 py-0.5 transition ${
                        layer.locked
                          ? "border-transparent opacity-60"
                          : "border-transparent hover:border-white/15 focus-within:border-indigo-400/60"
                      }`}
                    >
                      <input
                        value={layer.name}
                        readOnly={layer.locked}
                        disabled={layer.locked}
                        onChange={(e) =>
                          updateLayer(layer.id, { name: e.target.value })
                        }
                        placeholder={labels.namePlaceholder}
                        aria-label={labels.namePlaceholder}
                        className="min-w-0 flex-1 bg-transparent text-xs font-medium text-zinc-100 outline-none placeholder-zinc-600 disabled:cursor-not-allowed"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => duplicateLayer(layer)}
                      title={labels.duplicate}
                      aria-label={labels.duplicate}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-white/6 hover:text-zinc-200 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteLayer(layer)}
                      disabled={layer.locked}
                      title={labels.delete}
                      aria-label={labels.delete}
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition ${
                        layer.locked
                          ? "cursor-not-allowed opacity-30 hover:bg-transparent hover:text-zinc-500"
                          : "opacity-0 hover:bg-white/6 hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => selectRow(layer)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`max-w-[45%] shrink-0 truncate text-xs font-medium ${
                        layer.enabled ? "text-zinc-100" : "text-zinc-500"
                      }`}
                    >
                      {layer.name}
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate text-xs ${
                        layer.enabled
                          ? "text-zinc-500"
                          : "text-zinc-600 line-through opacity-70"
                      }`}
                    >
                      {summary || labels.empty}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() =>
                    updateLayer(layer.id, { locked: !layer.locked })
                  }
                  title={layer.locked ? labels.unlock : labels.lock}
                  aria-label={layer.locked ? labels.unlock : labels.lock}
                  aria-pressed={layer.locked}
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition hover:bg-white/6 focus-visible:opacity-100 ${
                    layer.locked
                      ? "text-amber-400"
                      : "text-zinc-600 opacity-0 hover:text-zinc-300 group-hover:opacity-100 group-focus-within:opacity-100"
                  }`}
                >
                  {layer.locked ? (
                    <Lock className="h-3.5 w-3.5" />
                  ) : (
                    <Unlock className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              {expanded && (
                <div className="border-t border-white/6 p-2">
                  <textarea
                    ref={setTextareaRef}
                    rows={1}
                    value={layer.content}
                    readOnly={layer.locked}
                    disabled={layer.locked}
                    onChange={(e) =>
                      updateLayer(layer.id, { content: e.target.value })
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openTextareaMenu(layer, e.currentTarget, e.clientX, e.clientY);
                    }}
                    onKeyDown={(e) => {
                      if (!layer.locked) {
                        handlePromptWeightShortcut(
                          e,
                          e.currentTarget.value,
                          (content) => updateLayer(layer.id, { content })
                        );
                      }
                      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
                        e.preventDefault();
                        if (layer.locked) return;
                        const el = e.currentTarget;
                        const next = toggleLineComments(
                          layer.content,
                          el.selectionStart,
                          el.selectionEnd
                        );
                        updateLayer(layer.id, { content: next.value });
                        requestAnimationFrame(() => {
                          el.setSelectionRange(next.selStart, next.selEnd);
                        });
                      }
                    }}
                    placeholder={placeholder}
                    className={`block min-h-[46px] w-full resize-y rounded-lg border border-white/10 bg-[#0c0d11] p-2.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-400/60 disabled:cursor-not-allowed disabled:opacity-70 disabled:focus:border-white/10 ${
                      layer.locked ? "text-zinc-400" : ""
                    }`}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
