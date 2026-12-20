import { Hand, ScanFace } from "lucide-react";
import type { PromptLayer } from "../types";
import {
  DetailerPromptInput,
  type DetailerPromptLabels,
} from "./DetailerPromptInput";
import { Switch } from "./Switch";

interface Props {
  tone: "face" | "hand";
  title: string;
  enabled: boolean;
  onEnabledChange: (next: boolean) => void;
  models: ReadonlyArray<{ id: string; name: string }>;
  model: string | null | undefined;
  onModelChange: (model: string) => void;
  denoiseLabel: string;
  denoise: number;
  onDenoiseChange: (value: number) => void;
  stepsLabel: string;
  steps: number;
  onStepsChange: (value: number) => void;
  noModelsLabel: string;
  promptLayers: PromptLayer[];
  promptLayerIds: string[];
  onPromptLayerIdsChange: (ids: string[]) => void;
  promptValue: string;
  onPromptValueChange: (value: string) => void;
  promptPlaceholder: string;
  promptLabels: DetailerPromptLabels;
}

/** Shared face/hand fix card for create/img2img Enhance and refine mode. */
export function DetailerFixCard({
  tone,
  title,
  enabled,
  onEnabledChange,
  models,
  model,
  onModelChange,
  denoiseLabel,
  denoise,
  onDenoiseChange,
  stepsLabel,
  steps,
  onStepsChange,
  noModelsLabel,
  promptLayers,
  promptLayerIds,
  onPromptLayerIdsChange,
  promptValue,
  onPromptValueChange,
  promptPlaceholder,
  promptLabels,
}: Props) {
  const Icon = tone === "face" ? ScanFace : Hand;
  const hasModels = models.length > 0;
  const active = enabled && hasModels;
  const selectedModel =
    model && models.some((m) => m.id === model) ? model : models[0]?.id ?? "";

  return (
    <div
      className={`rounded-lg border p-3 transition ${
        active
          ? "border-indigo-400/40 bg-indigo-500/[0.06]"
          : "border-white/8 bg-[#0c0d11]/70"
      }`}
    >
      <label className="flex cursor-pointer items-center justify-between">
        <span className="flex items-center gap-2 text-xs font-medium text-zinc-100">
          <Icon
            className={`h-3.5 w-3.5 ${
              tone === "face" ? "text-emerald-400" : "text-amber-400"
            }`}
          />
          {title}
        </span>
        <Switch
          checked={active}
          onChange={onEnabledChange}
          label={title}
          disabled={!hasModels}
        />
      </label>
      {hasModels ? (
        <select
          value={selectedModel}
          onChange={(e) => onModelChange(e.target.value)}
          className="mt-2 w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-indigo-400/60"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      ) : (
        <div className="mt-2 text-2xs text-amber-300/90">{noModelsLabel}</div>
      )}
      {active && (
        <div className="mt-3 space-y-2.5 border-t border-white/8 pt-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <div className="mb-1 flex justify-between text-sm">
                <span className="text-zinc-400">{denoiseLabel}</span>
                <span className="font-mono text-zinc-200">
                  {denoise.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.2}
                max={0.65}
                step={0.02}
                value={denoise}
                onChange={(e) => onDenoiseChange(Number(e.target.value))}
                className="h-1 w-full cursor-pointer"
              />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-sm">
                <span className="text-zinc-400">{stepsLabel}</span>
                <span className="font-mono text-zinc-200">{steps}</span>
              </div>
              <input
                type="range"
                min={8}
                max={30}
                value={steps}
                onChange={(e) => onStepsChange(Number(e.target.value))}
                className="h-1 w-full cursor-pointer"
              />
            </div>
          </div>
          <DetailerPromptInput
            layers={promptLayers}
            layerIds={promptLayerIds}
            onChangeLayerIds={onPromptLayerIdsChange}
            value={promptValue}
            onChangeValue={onPromptValueChange}
            placeholder={promptPlaceholder}
            labels={promptLabels}
            tone={tone}
          />
        </div>
      )}
    </div>
  );
}
