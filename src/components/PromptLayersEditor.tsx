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
  Plus,
  Trash2,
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
  headerRightExtra?: ReactNode;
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
  headerRightExtra,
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
  const [dragInsertAfter, setDragInsertAfter] = useState(false);
  const innerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  // Layer id whose collapsed summary button had focus when expansion
  // unmounted it; focus is restored only if that layer is the selected one.
  const pendingNameFocusRef = useRef<string | null>(null);
  const lastAutoHeightRef = useRef(0);
  const lastWidthRef = useRef(-1);

  const selected =
    layers.find((l) => l.id === selectedId) ??
    layers.find((l) => !l.collapsed) ??
    layers[0] ??
    null;
  // Only the active (selected) layer of the active section is expanded;
  // the neighboring section stays collapsed.
  const expandedLayer = active ? selected : null;

  // Focusing the inactive section's collapsed selected-row button activates
  // the section, which unmounts that button; move focus to the name input
  // instead of dropping it to <body>.
  useEffect(() => {
    if (!active) return;
    const pendingId = pendingNameFocusRef.current;
    if (pendingId === null) return;
    pendingNameFocusRef.current = null;
    if (selected && pendingId === selected.id) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }
  }, [active, selected?.id]);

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
      { enabled: layer.enabled, collapsed: false }
    );
    const next = [...expandOnly(copy.id)];
    next.splice(idx + 1, 0, copy);
    onChange(next);
    setSelectedId(copy.id);
  };

  const deleteLayer = (layer: PromptLayer) => {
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
    const after = dragInsertAfter;
    setDraggingId(null);
    setDragOverId(null);
    setDragInsertAfter(false);
    if (!fromId || !canDropOn(fromId, target.id)) return;
    const fromIdx = layers.findIndex((l) => l.id === fromId);
    const toIdx = layers.findIndex((l) => l.id === target.id);
    if (fromIdx < 0 || toIdx < 0) return;
    let insertIdx = toIdx + (after ? 1 : 0);
    const next = [...layers];
    const [moved] = next.splice(fromIdx, 1);
    if (fromIdx < insertIdx) insertIdx -= 1;
    next.splice(insertIdx, 0, moved);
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
        disabled: !hasSelection,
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
          <button
            type="button"
            onClick={addLayer}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-indigo-300 transition hover:bg-white/5 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />
            {labels.add}
          </button>
          {headerRightExtra}
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-white/8 bg-[#0f1116]">
        {layers.map((layer) => {
          const isCurrent = selected?.id === layer.id;
          const isSelected = active && isCurrent;
          const expanded = active && isCurrent;
          const summary = layerSummary(layer);
          return (
            <div
              key={layer.id}
              onDragOver={(e) => {
                if (draggingId && canDropOn(draggingId, layer.id)) {
                  e.preventDefault();
                  setDragOverId(layer.id);
                  const rect = e.currentTarget.getBoundingClientRect();
                  setDragInsertAfter(
                    e.clientY > rect.top + rect.height / 2,
                  );
                }
              }}
              onDragLeave={() => {
                if (dragOverId === layer.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(layer);
              }}
              className={`relative ${
                layers.length > 1 ? "border-b border-white/6 last:border-b-0" : ""
              } ${
                draggingId === layer.id
                  ? "opacity-50 outline outline-1 outline-dashed outline-indigo-400/50 outline-offset-[-1px]"
                  : ""
              }`}
            >
              {dragOverId === layer.id &&
                draggingId !== null &&
                draggingId !== layer.id && (
                  <div
                    className={`pointer-events-none absolute right-1.5 left-1.5 z-10 h-0.5 rounded bg-indigo-400 ${
                      dragInsertAfter ? "-bottom-px" : "-top-px"
                    }`}
                  >
                    <span className="absolute top-1/2 -left-1 h-2 w-2 -translate-y-1/2 rounded-full bg-indigo-400" />
                  </div>
                )}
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
                  draggable
                  onDragStart={(e) => {
                    setDraggingId(layer.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", layer.id);
                    const header = e.currentTarget.parentElement;
                    if (header) {
                      const ghost = header.cloneNode(true) as HTMLElement;
                      const srcInput = header.querySelector("input");
                      const ghostInput = ghost.querySelector("input");
                      if (srcInput && ghostInput) {
                        ghostInput.value = srcInput.value;
                      }
                      ghost
                        .querySelectorAll("*")
                        .forEach((el) => el.classList.remove("opacity-0"));
                      ghost.style.cssText = `position:fixed;top:-9999px;left:0;width:${header.offsetWidth}px;transform:rotate(-1.2deg);border-radius:8px;background:#1b1e29;box-shadow:0 14px 34px rgba(0,0,0,.55);opacity:.95;pointer-events:none;`;
                      document.body.appendChild(ghost);
                      e.dataTransfer.setDragImage(ghost, 24, 16);
                      requestAnimationFrame(() => ghost.remove());
                    }
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                    setDragInsertAfter(false);
                  }}
                  title={dragLabel}
                  className="flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-zinc-600 opacity-0 transition-opacity hover:text-zinc-400 group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing"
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
                      className="flex min-w-0 flex-1 items-center border-b border-transparent px-0.5 py-0.5 transition hover:border-white/15 focus-within:border-indigo-400/60"
                    >
                      <input
                        ref={nameInputRef}
                        value={layer.name}
                        onChange={(e) =>
                          updateLayer(layer.id, { name: e.target.value })
                        }
                        placeholder={labels.namePlaceholder}
                        aria-label={labels.namePlaceholder}
                        className="min-w-0 flex-1 bg-transparent text-xs font-medium text-zinc-100 outline-none placeholder-zinc-600"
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
                      title={labels.delete}
                      aria-label={labels.delete}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 opacity-0 transition hover:bg-white/6 hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => selectRow(layer)}
                    onFocus={() => {
                      pendingNameFocusRef.current = layer.id;
                    }}
                    onBlur={() => {
                      if (pendingNameFocusRef.current === layer.id) {
                        pendingNameFocusRef.current = null;
                      }
                    }}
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
              </div>

              {expanded && (
                <div className="border-t border-white/6 p-2">
                  <textarea
                    ref={setTextareaRef}
                    rows={1}
                    value={layer.content}
                    onChange={(e) =>
                      updateLayer(layer.id, { content: e.target.value })
                    }
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openTextareaMenu(layer, e.currentTarget, e.clientX, e.clientY);
                    }}
                    onKeyDown={(e) => {
                      handlePromptWeightShortcut(
                        e,
                        e.currentTarget.value,
                        (content) => updateLayer(layer.id, { content })
                      );
                      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
                        e.preventDefault();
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
                    className="block min-h-[46px] w-full resize-y rounded-lg border border-white/10 bg-[#0c0d11] p-2.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-400/60"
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
