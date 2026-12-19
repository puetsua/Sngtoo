import { useEffect, useRef, useState } from "react";
import { Check, Layers, Plus, X } from "lucide-react";
import type { PromptLayer } from "../types";

export interface DetailerPromptLabels {
  addLayer: string;
  pickLayers: string;
  customText: string;
  removeLayer: string;
}

interface Props {
  layers: PromptLayer[];
  layerIds: string[];
  onChangeLayerIds: (ids: string[]) => void;
  value: string;
  onChangeValue: (value: string) => void;
  placeholder: string;
  labels: DetailerPromptLabels;
  tone: "face" | "hand";
}

/** Compact prompt field for detailer overrides: referenced layer chips plus
 * optional custom text. */
export function DetailerPromptInput({
  layers,
  layerIds,
  onChangeLayerIds,
  value,
  onChangeValue,
  placeholder,
  labels,
  tone,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const selected = layers.filter((l) => layerIds.includes(l.id));
  const toneChip =
    tone === "face"
      ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
      : "border-amber-400/35 bg-amber-500/10 text-amber-200";
  const toneIcon = tone === "face" ? "text-emerald-400" : "text-amber-400";

  const toggle = (id: string) => {
    onChangeLayerIds(
      layerIds.includes(id)
        ? layerIds.filter((x) => x !== id)
        : [...layerIds, id]
    );
  };
  const remove = (id: string) => {
    onChangeLayerIds(layerIds.filter((x) => x !== id));
  };

  return (
    <div ref={rootRef} data-detailer-prompt={tone} className="relative mt-1">
      <div
        className={`flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border bg-[#0c0d11] px-2 py-1.5 text-sm transition focus-within:border-indigo-400/60 ${
          open ? "border-indigo-400/60" : "border-white/10"
        }`}
      >
        {selected.map((layer) => (
          <span
            key={layer.id}
            data-layer-chip={layer.id}
            title={layer.content}
            className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-xs ${toneChip}`}
          >
            <Layers className={`h-3 w-3 shrink-0 ${toneIcon}`} />
            <span className="max-w-[120px] truncate">{layer.name || "—"}</span>
            <button
              type="button"
              onClick={() => remove(layer.id)}
              title={labels.removeLayer}
              aria-label={`${labels.removeLayer} ${layer.name}`}
              className="rounded p-0.5 opacity-70 transition hover:bg-white/10 hover:opacity-100"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => onChangeValue(e.target.value)}
          placeholder={selected.length > 0 ? "" : placeholder}
          className="min-w-[80px] flex-1 bg-transparent px-1 py-0.5 text-sm text-zinc-200 placeholder-zinc-600 outline-none"
        />
        {layers.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-dashed border-indigo-400/35 px-1.5 py-0.5 text-xs text-indigo-300 transition hover:bg-indigo-500/10"
          >
            <Plus className="h-3 w-3" />
            {labels.addLayer}
          </button>
        )}
      </div>
      {open && layers.length > 0 && (
        <div className="absolute top-full right-0 left-0 z-40 mt-1 rounded-lg border border-white/12 bg-[#161922] p-1 shadow-2xl">
          <div className="px-2 pt-1 pb-1.5 text-2xs text-zinc-500">
            {labels.pickLayers}
          </div>
          {layers.map((layer) => {
            const on = layerIds.includes(layer.id);
            return (
              <button
                key={layer.id}
                type="button"
                data-layer-option={layer.id}
                onClick={() => toggle(layer.id)}
                aria-pressed={on}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-white/6 ${
                  on ? "bg-indigo-500/10 text-zinc-100" : "text-zinc-300"
                }`}
              >
                <span
                  className={`flex h-3 w-3 shrink-0 items-center justify-center rounded-[3px] border ${
                    on ? "border-indigo-400 bg-indigo-500" : "border-zinc-600"
                  }`}
                >
                  {on && <Check className="h-2.5 w-2.5 text-white" />}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {layer.name || "—"}
                </span>
              </button>
            );
          })}
          <div className="my-1 h-px bg-white/8" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              inputRef.current?.focus();
            }}
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-indigo-300 transition hover:bg-white/6"
          >
            <Plus className="h-3 w-3" />
            {labels.customText}
          </button>
        </div>
      )}
    </div>
  );
}
