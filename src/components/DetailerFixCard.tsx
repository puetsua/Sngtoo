import { useEffect, useRef, useState } from "react";
import { Check, Hand, Layers, Plus, ScanFace, X } from "lucide-react";
import type { TranslationDict } from "../i18n";
import type { DetailerOptions, PromptLayer } from "../types";
import { Switch } from "./Switch";
import { SliderField, Tooltip } from "./ui";

export function DetailerFixCard({
  tone, t, opts, onPatch, models, promptLayers,
}: {
  tone: "face" | "hand";
  t: TranslationDict;
  opts: DetailerOptions;
  onPatch: (patch: Partial<DetailerOptions>) => void;
  models: ReadonlyArray<{ id: string; name: string }>;
  promptLayers: PromptLayer[];
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const isFace = tone === "face";
  const Icon = isFace ? ScanFace : Hand;
  const title = isFace ? t.faceFix : t.handFix;
  const hasModels = models.length > 0;
  const active = opts.enabled && hasModels;
  const selectedModel = opts.model && models.some((m) => m.id === opts.model) ? opts.model : models[0]?.id ?? "";
  const layerIds = opts.promptLayerIds ?? [];
  const selectedLayers = promptLayers.filter((l) => layerIds.includes(l.id));
  const toneChip = isFace ? "border-line-success bg-success-soft text-fg-success" : "border-line-warning bg-warning-soft text-fg-warning";
  const toneIcon = isFace ? "text-fg-success" : "text-fg-warning";
  const toggleLayer = (id: string) => onPatch({ promptLayerIds: layerIds.includes(id) ? layerIds.filter((x) => x !== id) : [...layerIds, id] });

  return (
    <div className={`rounded-card border p-3 transition ${active ? "border-line-accent bg-accent-subtle" : "border-line-subtle bg-sunken"}`}>
      <label className="flex cursor-pointer items-center justify-between">
        <span className="flex items-center gap-2 text-xs font-medium text-fg-strong">
          <Icon aria-hidden="true" className={`h-icon-sm w-icon-sm ${toneIcon}`} />
          <Tooltip content={isFace ? t.fieldHintFaceFix : t.fieldHintHandFix}>{title}</Tooltip>
        </span>
        <Switch checked={active} onChange={(enabled) => onPatch({ enabled })} label={title} disabled={!hasModels} />
      </label>

      {hasModels ? (
        <select
          aria-label={title}
          value={selectedModel}
          onChange={(e) => onPatch({ model: e.target.value })}
          className="ds-focus-ring mt-2 w-full rounded-control border border-line-control bg-sunken px-2 py-1 text-xs text-fg"
        >
          {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      ) : (
        <div className="mt-2 text-2xs text-fg-warning">{t.detailerNoModels}</div>
      )}

      {active && (
        <div className="mt-3 space-y-2.5 border-t border-line-subtle pt-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <SliderField label={t.denoise} tooltip={t.fieldHintDenoise} valueText={opts.denoisingStrength.toFixed(2)} value={opts.denoisingStrength} min={0.2} max={0.65} editMin={0.15} editMax={0.85} step={0.02} onChange={(denoisingStrength) => onPatch({ denoisingStrength })} />
            <SliderField label={t.steps} tooltip={t.fieldHintSteps} value={opts.steps} min={1} max={30} editMin={1} editMax={40} onChange={(steps) => onPatch({ steps })} />
          </div>

          <div ref={rootRef} data-detailer-prompt={tone} className="relative mt-1">
            <div className={`flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-control border bg-sunken px-2 py-1.5 text-sm transition focus-within:border-line-accent ${open ? "border-line-accent" : "border-line-control"}`}>
              {selectedLayers.map((layer) => (
                <span key={layer.id} data-layer-chip={layer.id} title={layer.content} className={`inline-flex max-w-full items-center gap-1 rounded-chip border px-1.5 py-0.5 text-xs ${toneChip}`}>
                  <Layers aria-hidden="true" className={`h-3 w-3 shrink-0 ${toneIcon}`} />
                  <span className="max-w-[120px] truncate">{layer.name || "—"}</span>
                  <button type="button" onClick={() => onPatch({ promptLayerIds: layerIds.filter((x) => x !== layer.id) })} title={t.detailerRemoveLayer} aria-label={`${t.detailerRemoveLayer} ${layer.name}`} className="ds-focus-ring rounded-chip p-0.5 opacity-70 transition hover:bg-state-active hover:opacity-100">
                    <X aria-hidden="true" className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <input
                ref={inputRef}
                aria-label={isFace ? t.optionalFacePrompt : t.optionalHandPrompt}
                value={opts.promptOverride}
                onChange={(e) => onPatch({ promptOverride: e.target.value })}
                placeholder={selectedLayers.length > 0 ? "" : (isFace ? t.optionalFacePrompt : t.optionalHandPrompt)}
                className="ds-focus-ring min-w-[80px] flex-1 bg-transparent px-1 py-0.5 text-sm text-fg placeholder:text-fg-subtle"
              />
              {promptLayers.length > 0 && (
                <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-chip border border-dashed border-line-accent px-1.5 py-0.5 text-xs text-fg-accent transition hover:bg-accent-subtle">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  {t.detailerAddLayer}
                </button>
              )}
            </div>
            {open && promptLayers.length > 0 && (
              <div className="absolute top-full right-0 left-0 z-40 mt-1 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
                <div className="px-2 pt-1 pb-1.5 text-2xs text-fg-subtle">{t.detailerPickLayers}</div>
                {promptLayers.map((layer) => {
                  const on = layerIds.includes(layer.id);
                  return (
                    <button key={layer.id} type="button" data-layer-option={layer.id} onClick={() => toggleLayer(layer.id)} aria-pressed={on}
                      className={`ds-focus-ring flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs transition hover:bg-state-hover ${on ? "bg-accent-subtle text-fg-strong" : "text-fg"}`}
                    >
                      <span className={`flex h-3 w-3 shrink-0 items-center justify-center rounded-chip border ${on ? "border-line-accent bg-accent-solid" : "border-line-control"}`}>
                        {on && <Check aria-hidden="true" className="h-2.5 w-2.5 text-fg-on-accent" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{layer.name || "—"}</span>
                    </button>
                  );
                })}
                <div className="my-1 h-px bg-line-subtle" />
                <button type="button" onClick={() => { setOpen(false); inputRef.current?.focus(); }} className="ds-focus-ring flex w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-xs text-fg-accent transition hover:bg-state-hover">
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  {t.detailerCustomText}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
