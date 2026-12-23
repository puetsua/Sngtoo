import type { TranslationDict } from "../i18n";
import type {
  CircularMode, ControlNetOption, DetailerModelInfo, DetailerOptions, HiresOptions,
  LoraIndexEntry, LoraSelection, PromptLayer, SmartModelOption, UpscalerInfo,
} from "../types";
import {
  clampDim, clampInt, cloneSnapshot, CONTROL_TYPES, isPlainObject,
  type CreateTab, type EditorSnapshot, type WorkspaceMode,
} from "./appDocument";
import { clonePromptLayers, createPromptLayer, mergePromptLayers, normalizeJoiner, normalizePromptLayers } from "./promptLayers";

export interface WorkspaceContext {
  snapshot: EditorSnapshot;
  mode: WorkspaceMode;
  createTab: CreateTab;
  tab: { id: string; path: string | null; fileName: string | null; dirty: boolean } | null;
  models: SmartModelOption[];
  loraEntries: LoraIndexEntry[];
  loraDisplayNames: Record<string, string>;
  samplers: string[];
  schedulers: string[];
  hiresUpscalers: UpscalerInfo[];
  controlNets: ControlNetOption[];
  installedFaceModels: DetailerModelInfo[];
  installedHandModels: DetailerModelInfo[];
  t: TranslationDict;
}

const norm = (value: string) => value.trim().replace(/\\/g, "/").toLowerCase();
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const stripExt = (name: string) => name.replace(/\.(safetensors|gguf|ckpt)$/i, "");
const normBase = (path: string) => norm(stripExt(baseName(path)));

const isSet = (value: unknown) => value !== undefined && value !== null;

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string.`);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (!isSet(value)) return undefined;
  return requireString(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean.`);
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (!isSet(value)) return undefined;
  return requireBoolean(value, field);
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (!isSet(value)) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} must be a finite number.`);
  return value;
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function optionalObject(value: unknown, field: string): Record<string, unknown> | undefined {
  if (!isSet(value)) return undefined;
  if (!isPlainObject(value)) throw new Error(`${field} must be an object.`);
  return value;
}

const PROMPT_KEYS = ["positive", "negative", "positive_layers", "negative_layers", "layer_joiner"] as const;
const PROMPT_LAYER_KEYS = ["id", "name", "content", "enabled", "collapsed"] as const;
const LORA_ACTION_KEYS = ["loras", "updates"] as const;
const LORA_REPLACE_KEYS = ["path", "multiplier", "enabled"] as const;
const LORA_UPDATE_KEYS = ["path", "name", "multiplier", "enabled"] as const;
const PARAM_KEYS = [
  "model", "width", "height", "steps", "cfg_scale", "sampler", "scheduler", "clip_skip", "seed", "batch_count", "preview_mode",
  "hires_fix", "face_fix", "hand_fix", "vae_tiling", "circular_mode", "img2img_strength", "use_init_image",
  "control_net", "inpaint_strength", "inpaint_invert_mask", "inpaint_mask_feather",
] as const;
const HIRES_KEYS = ["enabled", "upscaler", "scale", "steps", "denoising_strength", "upscale_tile_size"] as const;
const DETAILER_KEYS = ["enabled", "confidence", "denoising_strength", "steps", "padding", "crop_size", "max_detections", "prompt_override", "model"] as const;
const CONTROL_NET_KEYS = ["enabled", "id", "type", "strength", "preprocessor", "canny_low", "canny_high"] as const;

function rejectUnknownKeys(raw: Record<string, unknown>, allowed: readonly string[], field: string) {
  const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new Error(`Unknown ${field} field${unknown.length === 1 ? "" : "s"}: ${unknown.map((key) => `'${key}'`).join(", ")}. Allowed: ${allowed.join(", ")}.`);
  }
}

function rejectEmptyPatch(raw: Record<string, unknown>, field: string) {
  if (!Object.keys(raw).length) throw new Error(`${field} must include at least one field.`);
}

function findLoraEntry(raw: string, entries: LoraIndexEntry[]): LoraIndexEntry | null {
  const n = norm(raw);
  if (!n) return null;
  const full = entries.filter((e) => norm(e.path) === n || norm(e.displayPath) === n || norm(e.relativePath) === n);
  if (full.length === 1) return full[0];
  if (full.length > 1) {
    throw new Error(`LoRA '${raw}' is ambiguous. Matches: ${full.map((e) => e.path).join(", ")}`);
  }
  const strip = norm(stripExt(raw));
  const trimmed = n.replace(/\/+$/, "");
  const matches = entries.filter((e) =>
    [norm(e.name), norm(baseName(e.path)), norm(stripExt(baseName(e.path)))].includes(n)
    || [norm(e.name), norm(baseName(e.path))].includes(strip)
    || norm(e.path).endsWith(`/${trimmed}`) || norm(e.relativePath).endsWith(`/${trimmed}`));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`LoRA '${raw}' is ambiguous. Matches: ${matches.slice(0, 10).map((e) => `${e.name || baseName(e.path)} (${e.path})`).join(", ")}`);
  }
  return null;
}

function loraDisplayName(selection: LoraSelection, ctx: WorkspaceContext): string {
  const target = norm(selection.path);
  const entry = ctx.loraEntries.find((e) => norm(e.path) === target || norm(e.displayPath) === target || norm(e.relativePath) === target);
  return ctx.loraDisplayNames[selection.path]?.trim()
    || entry?.outputName?.trim()
    || stripExt(baseName(selection.path))
    || selection.path;
}

function resolveLoraPath(raw: string, snapshot: EditorSnapshot, ctx: WorkspaceContext): string {
  const trimmed = raw.trim();
  const n = norm(trimmed);
  const exactCurrent = snapshot.selectedLoras.find((l) => norm(l.path) === n);
  if (exactCurrent) return exactCurrent.path;
  const entry = findLoraEntry(trimmed, ctx.loraEntries);
  if (entry) {
    const hit = snapshot.selectedLoras.find((l) => norm(l.path) === norm(entry.path));
    return hit?.path ?? entry.path;
  }
  const currentMatch = uniqueSelectedIndex(
    snapshot.selectedLoras.map((lora, index) => ({ index, lora })).filter(({ lora }) =>
      normBase(lora.path) === normBase(trimmed) || loraDisplayName(lora, ctx).toLowerCase() === n),
    trimmed,
    ctx,
  );
  if (currentMatch >= 0) return snapshot.selectedLoras[currentMatch].path;
  const examples = ctx.loraEntries.slice(0, 5).map((e) => e.path).join(", ");
  throw new Error(`Unknown LoRA '${trimmed}'. Use a path from the LoRA index or a currently selected LoRA.${examples ? ` Examples: ${examples}` : ""}`);
}

function uniqueSelectedIndex(matches: { index: number; lora: LoraSelection }[], selector: string, ctx: WorkspaceContext): number {
  if (matches.length === 1) return matches[0].index;
  if (matches.length > 1) {
    const labels = matches.map(({ lora }) => `${loraDisplayName(lora, ctx)} (${lora.path})`).join(", ");
    throw new Error(`LoRA selector '${selector}' is ambiguous. Matches: ${labels}`);
  }
  return -1;
}

function matchSelectedLora(selector: { path?: string; name?: string }, list: LoraSelection[], ctx: WorkspaceContext): number {
  const selectorPath = selector.path?.trim();
  if (selectorPath) {
    const n = norm(selectorPath);
    const exactPath = list.findIndex((l) => norm(l.path) === n);
    if (exactPath >= 0) return exactPath;
    let entry: LoraIndexEntry | null = null;
    try { entry = findLoraEntry(selectorPath, ctx.loraEntries); } catch { /* ambiguous index entry; still try selected matches */ }
    if (entry) {
      const entryPath = list.findIndex((l) => norm(l.path) === norm(entry.path));
      if (entryPath >= 0) return entryPath;
    }
    const pathMatch = uniqueSelectedIndex(
      list.map((lora, index) => ({ index, lora })).filter(({ lora }) =>
        normBase(lora.path) === normBase(selectorPath) || loraDisplayName(lora, ctx).toLowerCase() === n
        || norm(lora.path).endsWith(`/${n}`)),
      selectorPath,
      ctx,
    );
    if (pathMatch >= 0) return pathMatch;
  }
  const selectorName = selector.name?.trim();
  if (selectorName) {
    const n = selectorName.toLowerCase();
    const exact = list.map((lora, index) => ({ index, lora })).filter(({ lora }) => {
      const display = loraDisplayName(lora, ctx).toLowerCase();
      return display === n || normBase(lora.path) === norm(stripExt(n)) || lora.path.toLowerCase() === n;
    });
    if (exact.length) return uniqueSelectedIndex(exact, selectorName, ctx);
    const partial = list.map((lora, index) => ({ index, lora })).filter(({ lora }) =>
      loraDisplayName(lora, ctx).toLowerCase().includes(n) || norm(lora.path).includes(norm(n)));
    return uniqueSelectedIndex(partial, selectorName, ctx);
  }
  return -1;
}

function parsePromptLayers(raw: unknown, field: string, defaultName: string, ctx: WorkspaceContext): PromptLayer[] {
  if (!Array.isArray(raw)) throw new Error(`${field} must be an array of prompt layers.`);
  const validated = raw.map((item, index) => {
    if (!isPlainObject(item)) throw new Error(`${field}[${index}] must be an object.`);
    rejectUnknownKeys(item, PROMPT_LAYER_KEYS, `${field}[${index}]`);
    if (typeof item.content !== "string") throw new Error(`${field}[${index}].content must be a string.`);
    if (isSet(item.id) && typeof item.id !== "string") throw new Error(`${field}[${index}].id must be a string.`);
    if (isSet(item.name) && typeof item.name !== "string") throw new Error(`${field}[${index}].name must be a string.`);
    optionalBoolean(item.enabled, `${field}[${index}].enabled`);
    optionalBoolean(item.collapsed, `${field}[${index}].collapsed`);
    return {
      ...(isSet(item.id) ? { id: item.id } : {}),
      ...(isSet(item.name) ? { name: item.name } : {}),
      content: item.content,
      enabled: item.enabled !== false,
      collapsed: item.collapsed !== false,
    };
  });
  const unnamed = (n: number) => `${ctx.t.promptLayersNewName} ${n}`;
  return normalizePromptLayers(validated, "", defaultName, unnamed);
}

function parseHiresPatch(raw: Record<string, unknown>, current: HiresOptions, ctx: WorkspaceContext): HiresOptions {
  rejectUnknownKeys(raw, HIRES_KEYS, "hires_fix");
  rejectEmptyPatch(raw, "hires_fix");
  const next = { ...current };
  if (isSet(raw.enabled)) next.enabled = requireBoolean(raw.enabled, "hires_fix.enabled");
  if (isSet(raw.upscaler)) {
    const name = requireString(raw.upscaler, "hires_fix.upscaler").trim();
    if (!ctx.hiresUpscalers.some((u) => u.name === name)) {
      throw new Error(`Unknown hires_fix.upscaler '${name}'. Available: ${ctx.hiresUpscalers.map((u) => u.name).join(", ")}`);
    }
    next.upscaler = name;
  }
  const scale = optionalNumber(raw.scale, "hires_fix.scale");
  if (scale !== undefined) next.scale = clampNumber(scale, 1, 4);
  const steps = optionalNumber(raw.steps, "hires_fix.steps");
  if (steps !== undefined) next.steps = clampInt(steps, current.steps, 1, 100);
  const denoise = optionalNumber(raw.denoising_strength, "hires_fix.denoising_strength");
  if (denoise !== undefined) next.denoisingStrength = clampNumber(denoise, 0, 1);
  const tile = optionalNumber(raw.upscale_tile_size, "hires_fix.upscale_tile_size");
  if (tile !== undefined) next.upscaleTileSize = clampInt(tile, current.upscaleTileSize, 64, 2048);
  return next;
}

function parseDetailerPatch(
  raw: Record<string, unknown>,
  current: DetailerOptions,
  prefix: string,
  installed: DetailerModelInfo[],
): DetailerOptions {
  rejectUnknownKeys(raw, DETAILER_KEYS, prefix);
  rejectEmptyPatch(raw, prefix);
  const next: DetailerOptions = { ...current };
  if (isSet(raw.enabled)) next.enabled = requireBoolean(raw.enabled, `${prefix}.enabled`);
  const confidence = optionalNumber(raw.confidence, `${prefix}.confidence`);
  if (confidence !== undefined) next.confidence = clampNumber(confidence, 0, 1);
  const denoise = optionalNumber(raw.denoising_strength, `${prefix}.denoising_strength`);
  if (denoise !== undefined) next.denoisingStrength = clampNumber(denoise, 0, 1);
  const steps = optionalNumber(raw.steps, `${prefix}.steps`);
  if (steps !== undefined) next.steps = clampInt(steps, current.steps, 1, 100);
  const padding = optionalNumber(raw.padding, `${prefix}.padding`);
  if (padding !== undefined) next.padding = clampNumber(padding, 0.5, 4);
  const cropSize = optionalNumber(raw.crop_size, `${prefix}.crop_size`);
  if (cropSize !== undefined) next.cropSize = clampInt(cropSize, current.cropSize, 64, 2048);
  const maxDet = optionalNumber(raw.max_detections, `${prefix}.max_detections`);
  if (maxDet !== undefined) next.maxDetections = clampInt(maxDet, current.maxDetections, 1, 20);
  if (isSet(raw.prompt_override)) next.promptOverride = requireString(raw.prompt_override, `${prefix}.prompt_override`);
  if (raw.model !== undefined) {
    if (raw.model === null || raw.model === "") {
      next.model = null;
    } else {
      const requested = requireString(raw.model, `${prefix}.model`).trim();
      if (!requested) throw new Error(`${prefix}.model must not be empty. Use null or "" to clear it.`);
      const needle = requested.toLowerCase();
      const exact = installed.filter((m) => m.id.toLowerCase() === needle || m.name.toLowerCase() === needle);
      const matches = exact.length
        ? exact
        : installed.filter((m) => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle) || m.file.toLowerCase().includes(needle));
      if (!matches.length) {
        throw new Error(`${prefix}.model '${raw.model}' is not installed. Available: ${installed.map((m) => `${m.name} (${m.id})`).join(", ") || "(none)"}`);
      }
      if (matches.length > 1) {
        throw new Error(`${prefix}.model '${raw.model}' is ambiguous. Matches: ${matches.map((m) => `${m.name} (${m.id})`).join(", ")}`);
      }
      next.model = matches[0].id;
    }
  }
  return next;
}

export function buildWorkspaceState(ctx: WorkspaceContext) {
  const s = ctx.snapshot;
  const model = ctx.models.find((m) => m.key === s.selectedModelKey);
  const effectiveSlots = model ? { ...model.defaultSlots, ...s.slotOverrides } : { ...s.slotOverrides };
  const controlNet = ctx.controlNets.find((c) => c.id === s.controlNetId);
  return {
    activeTab: ctx.tab,
    mode: ctx.mode,
    createTab: ctx.createTab,
    model: model ? {
      key: model.key, label: model.label, family: model.family, recipeId: model.recipeId,
      fileId: model.fileId, components: effectiveSlots, defaults: model.defaults,
    } : { key: s.selectedModelKey, components: effectiveSlots },
    prompt: {
      positive: s.prompt,
      negative: s.negativePrompt,
      effectivePositive: mergePromptLayers(s.positiveLayers, s.layerJoiner, true),
      effectiveNegative: mergePromptLayers(s.negativeLayers, s.layerJoiner, true),
      layerJoiner: s.layerJoiner,
      positiveLayers: clonePromptLayers(s.positiveLayers),
      negativeLayers: clonePromptLayers(s.negativeLayers),
    },
    loras: s.selectedLoras.map((l) => ({
      path: l.path, name: loraDisplayName(l, ctx), multiplier: l.multiplier, enabled: l.enabled !== false,
    })),
    parameters: {
      width: s.width, height: s.height, steps: s.steps, cfgScale: s.cfgScale,
      samplingMethod: s.samplingMethod, scheduler: s.scheduler, clipSkip: s.clipSkip,
      seed: s.seed, batchCount: s.batchCount, previewMode: s.previewMode,
      hires: { ...s.hires }, faceFix: { ...s.faceFix }, handFix: { ...s.handFix },
      vaeTiling: s.vaeTiling, circularMode: s.circularMode,
      img2img: { strength: s.strength, useInitImage: s.useInitImage },
      controlNet: {
        enabled: s.controlEnabled, id: s.controlNetId, label: controlNet?.label ?? null,
        type: s.controlType, strength: s.controlStrength, preprocessor: s.controlPreprocessor,
        cannyLow: s.cannyLow, cannyHigh: s.cannyHigh,
      },
      inpaint: {
        strength: s.inpaintStrength, invertMask: s.inpaintInvertMask, maskFeather: s.inpaintMaskFeather,
      },
    },
  };
}

export function applyPromptAction(snapshot: EditorSnapshot, args: Record<string, unknown>, ctx: WorkspaceContext): EditorSnapshot {
  rejectUnknownKeys(args, PROMPT_KEYS, "set_prompt");
  const hasPositive = isSet(args.positive);
  const hasNegative = isSet(args.negative);
  const hasPositiveLayers = isSet(args.positive_layers);
  const hasNegativeLayers = isSet(args.negative_layers);
  const hasJoiner = isSet(args.layer_joiner);
  if (!hasPositive && !hasNegative && !hasPositiveLayers && !hasNegativeLayers && !hasJoiner) {
    throw new Error("Provide at least one of positive, negative, positive_layers, negative_layers, or layer_joiner.");
  }
  if (hasPositive && hasPositiveLayers) throw new Error("Provide either positive or positive_layers, not both.");
  if (hasNegative && hasNegativeLayers) throw new Error("Provide either negative or negative_layers, not both.");

  const next = cloneSnapshot(snapshot);
  if (hasPositive) {
    const text = requireString(args.positive, "positive");
    const reuseId = next.positiveLayers.length === 1 ? next.positiveLayers[0].id : undefined;
    next.positiveLayers = [createPromptLayer(ctx.t.promptLayersPositiveDefault, text, reuseId ? { id: reuseId } : {})];
  } else if (hasPositiveLayers) {
    next.positiveLayers = parsePromptLayers(args.positive_layers, "positive_layers", ctx.t.promptLayersPositiveDefault, ctx);
  }
  if (hasNegative) {
    const text = requireString(args.negative, "negative");
    const reuseId = next.negativeLayers.length === 1 ? next.negativeLayers[0].id : undefined;
    next.negativeLayers = [createPromptLayer(ctx.t.promptLayersNegativeDefault, text, reuseId ? { id: reuseId } : {})];
  } else if (hasNegativeLayers) {
    next.negativeLayers = parsePromptLayers(args.negative_layers, "negative_layers", ctx.t.promptLayersNegativeDefault, ctx);
  }
  if (hasJoiner) {
    const raw = requireString(args.layer_joiner, "layer_joiner").trim().toLowerCase();
    if (raw !== "comma" && raw !== "newline") throw new Error("layer_joiner must be 'comma' or 'newline'.");
    next.layerJoiner = normalizeJoiner(raw);
  }
  next.prompt = mergePromptLayers(next.positiveLayers, next.layerJoiner, false);
  next.negativePrompt = mergePromptLayers(next.negativeLayers, next.layerJoiner, false);
  return next;
}

export function applyLorasAction(snapshot: EditorSnapshot, args: Record<string, unknown>, ctx: WorkspaceContext): EditorSnapshot {
  rejectUnknownKeys(args, LORA_ACTION_KEYS, "set_loras");
  const hasLoras = isSet(args.loras);
  const hasUpdates = isSet(args.updates);
  if (!hasLoras && !hasUpdates) throw new Error("Provide loras to replace the selection or updates to modify selected LoRAs.");
  const next = cloneSnapshot(snapshot);

  if (hasLoras) {
    if (!Array.isArray(args.loras)) throw new Error("loras must be an array.");
    const seen = new Set<string>();
    const list: LoraSelection[] = args.loras.map((raw, index) => {
      if (!isPlainObject(raw)) throw new Error(`loras[${index}] must be an object.`);
      rejectUnknownKeys(raw, LORA_REPLACE_KEYS, `loras[${index}]`);
      const rawPath = requireString(raw.path, `loras[${index}].path`).trim();
      if (!rawPath) throw new Error(`loras[${index}].path must not be empty.`);
      const path = resolveLoraPath(rawPath, snapshot, ctx);
      const key = norm(path);
      if (seen.has(key)) throw new Error(`Duplicate LoRA in loras: ${path}`);
      seen.add(key);
      const existing = snapshot.selectedLoras.find((l) => norm(l.path) === norm(path));
      const multInput = optionalNumber(raw.multiplier, `loras[${index}].multiplier`);
      const multiplier = Math.round(clampNumber(multInput ?? existing?.multiplier ?? 0.8, -3, 3) * 100) / 100;
      const enabled = optionalBoolean(raw.enabled, `loras[${index}].enabled`) ?? (existing ? existing.enabled !== false : true);
      return { path, multiplier, enabled };
    });
    next.selectedLoras = list;
  }

  if (hasUpdates) {
    if (!Array.isArray(args.updates)) throw new Error("updates must be an array.");
    next.selectedLoras = next.selectedLoras.map((l) => ({ ...l }));
    args.updates.forEach((raw, index) => {
      if (!isPlainObject(raw)) throw new Error(`updates[${index}] must be an object.`);
      rejectUnknownKeys(raw, LORA_UPDATE_KEYS, `updates[${index}]`);
      const path = optionalString(raw.path, `updates[${index}].path`)?.trim();
      const name = optionalString(raw.name, `updates[${index}].name`)?.trim();
      if (!path && !name) throw new Error(`updates[${index}] must include path or name.`);
      const multiplier = optionalNumber(raw.multiplier, `updates[${index}].multiplier`);
      const enabled = optionalBoolean(raw.enabled, `updates[${index}].enabled`);
      if (multiplier === undefined && enabled === undefined) {
        throw new Error(`updates[${index}] must include multiplier or enabled.`);
      }
      const idx = matchSelectedLora({ path, name }, next.selectedLoras, ctx);
      if (idx < 0) {
        const available = next.selectedLoras.map((l) => loraDisplayName(l, ctx)).join(", ") || "(none)";
        throw new Error(`LoRA '${path ?? name}' is not in the current workspace selection. Selected: ${available}`);
      }
      if (multiplier !== undefined) next.selectedLoras[idx] = {
        ...next.selectedLoras[idx], multiplier: Math.round(clampNumber(multiplier, -3, 3) * 100) / 100,
      };
      if (enabled !== undefined) next.selectedLoras[idx] = { ...next.selectedLoras[idx], enabled };
    });
  }

  return next;
}

export function applyParamsAction(snapshot: EditorSnapshot, args: Record<string, unknown>, ctx: WorkspaceContext): EditorSnapshot {
  rejectUnknownKeys(args, PARAM_KEYS, "set_generation_params");
  const next = cloneSnapshot(snapshot);
  let changed = false;

  if (isSet(args.model)) {
    const requested = requireString(args.model, "model").trim();
    if (!requested) throw new Error("model must not be empty.");
    const request = requested.toLowerCase();
    const models = ctx.models;
    const exactMatches = models.filter((m) =>
      m.key.toLowerCase() === request || m.fileId.toLowerCase() === request || m.label.toLowerCase() === request);
    const uniqueExact = exactMatches.filter((m, index) => exactMatches.findIndex((x) => x.key === m.key) === index);
    let matches = uniqueExact;
    if (!matches.length) {
      const needle = request.replace(/\\/g, "/");
      matches = models.filter((m) => `${m.label} ${m.fileId} ${m.key}`.toLowerCase().replace(/\\/g, "/").includes(needle));
    }
    if (!matches.length) {
      throw new Error(`Model '${args.model}' not found. Available: ${models.map((m) => m.label).slice(0, 30).join(", ") || "(none)"}`);
    }
    if (matches.length > 1) {
      throw new Error(`Model '${args.model}' is ambiguous. Matches: ${matches.slice(0, 10).map((m) => `${m.label} (${m.key})`).join(", ")}`);
    }
    const hit = matches[0];
    if (hit.key !== next.selectedModelKey) {
      // Steps/CFG are one global pair and deliberately keep their current
      // values when switching models; only sampler/scheduler/clip-skip
      // follow the new model's defaults.
      next.selectedModelKey = hit.key;
      next.slotOverrides = {};
      next.samplingMethod = hit.defaults.samplingMethod;
      next.scheduler = hit.defaults.scheduler;
      next.clipSkip = hit.defaults.clipSkip;
      changed = true;
    }
  }

  const width = optionalNumber(args.width, "width");
  if (width !== undefined) { next.width = clampDim(width, snapshot.width); changed = true; }
  const height = optionalNumber(args.height, "height");
  if (height !== undefined) { next.height = clampDim(height, snapshot.height); changed = true; }
  const steps = optionalNumber(args.steps, "steps");
  if (steps !== undefined) { next.steps = clampInt(steps, snapshot.steps, 1, 100); changed = true; }
  const cfg = optionalNumber(args.cfg_scale, "cfg_scale");
  if (cfg !== undefined) {
    if (cfg <= 0 || cfg > 30) throw new Error("cfg_scale must be greater than 0 and at most 30.");
    next.cfgScale = cfg; changed = true;
  }
  if (isSet(args.sampler)) {
    const sampler = requireString(args.sampler, "sampler").trim();
    if (!ctx.samplers.includes(sampler)) throw new Error(`Unknown sampler '${sampler}'. Available: ${ctx.samplers.join(", ")}`);
    next.samplingMethod = sampler; changed = true;
  }
  if (isSet(args.scheduler)) {
    const scheduler = requireString(args.scheduler, "scheduler").trim();
    if (!ctx.schedulers.includes(scheduler)) throw new Error(`Unknown scheduler '${scheduler}'. Available: ${ctx.schedulers.join(", ")}`);
    next.scheduler = scheduler; changed = true;
  }
  const clipSkip = optionalNumber(args.clip_skip, "clip_skip");
  if (clipSkip !== undefined) { next.clipSkip = clampInt(clipSkip, snapshot.clipSkip, -1, 4); changed = true; }
  const seed = optionalNumber(args.seed, "seed");
  if (seed !== undefined) {
    const rounded = Math.round(seed);
    if (!Number.isSafeInteger(rounded)) throw new Error("seed must be a safe integer.");
    next.seed = rounded; changed = true;
  }
  const batchCount = optionalNumber(args.batch_count, "batch_count");
  if (batchCount !== undefined) { next.batchCount = clampInt(batchCount, snapshot.batchCount, 1, 8); changed = true; }
  if (isSet(args.preview_mode)) {
    const mode = requireString(args.preview_mode, "preview_mode");
    if (!["none", "proj", "tae", "vae"].includes(mode)) throw new Error("preview_mode must be one of none, proj, tae, vae.");
    next.previewMode = mode; changed = true;
  }

  const hires = optionalObject(args.hires_fix, "hires_fix");
  if (hires) { next.hires = parseHiresPatch(hires, next.hires, ctx); changed = true; }
  const faceFix = optionalObject(args.face_fix, "face_fix");
  if (faceFix) { next.faceFix = parseDetailerPatch(faceFix, next.faceFix, "face_fix", ctx.installedFaceModels); changed = true; }
  const handFix = optionalObject(args.hand_fix, "hand_fix");
  if (handFix) { next.handFix = parseDetailerPatch(handFix, next.handFix, "hand_fix", ctx.installedHandModels); changed = true; }

  if (isSet(args.vae_tiling)) { next.vaeTiling = requireBoolean(args.vae_tiling, "vae_tiling"); changed = true; }
  if (isSet(args.circular_mode)) {
    const mode = requireString(args.circular_mode, "circular_mode");
    if (!["none", "both", "x", "y"].includes(mode)) throw new Error("circular_mode must be one of none, both, x, y.");
    next.circularMode = mode as CircularMode; changed = true;
  }
  const strength = optionalNumber(args.img2img_strength, "img2img_strength");
  if (strength !== undefined) { next.strength = clampNumber(strength, 0, 1); changed = true; }
  if (isSet(args.use_init_image)) { next.useInitImage = requireBoolean(args.use_init_image, "use_init_image"); changed = true; }

  const control = optionalObject(args.control_net, "control_net");
  if (control) {
    rejectUnknownKeys(control, CONTROL_NET_KEYS, "control_net");
    rejectEmptyPatch(control, "control_net");
    let selectedControlNet: ControlNetOption | undefined;
    if (isSet(control.id)) {
      const requested = requireString(control.id, "control_net.id").trim();
      if (!requested) throw new Error("control_net.id must not be empty.");
      const request = requested.toLowerCase();
      const exactMatches = ctx.controlNets.filter((c) => c.id.toLowerCase() === request || c.label.toLowerCase() === request);
      const uniqueExact = exactMatches.filter((c, index) => exactMatches.findIndex((x) => x.id === c.id) === index);
      const matches = uniqueExact.length
        ? uniqueExact
        : ctx.controlNets.filter((c) => c.id.toLowerCase().includes(request) || c.label.toLowerCase().includes(request));
      if (!matches.length) throw new Error(`Unknown control_net.id '${control.id}'. Available: ${ctx.controlNets.map((c) => `${c.label} (${c.id})`).join(", ") || "(none)"}`);
      if (matches.length > 1) throw new Error(`control_net.id '${control.id}' is ambiguous. Matches: ${matches.map((c) => `${c.label} (${c.id})`).join(", ")}`);
      selectedControlNet = matches[0];
    }
    if (isSet(control.enabled)) next.controlEnabled = requireBoolean(control.enabled, "control_net.enabled");
    if (selectedControlNet) next.controlNetId = selectedControlNet.id;
    if (isSet(control.type)) {
      const type = requireString(control.type, "control_net.type");
      if (!CONTROL_TYPES.some((ct) => ct.id === type)) throw new Error(`Unknown control_net.type '${type}'. Available: ${CONTROL_TYPES.map((ct) => ct.id).join(", ")}`);
      next.controlType = type;
    } else if (selectedControlNet && !selectedControlNet.isUnion && selectedControlNet.defaultType) {
      next.controlType = selectedControlNet.defaultType;
    }
    const controlStrength = optionalNumber(control.strength, "control_net.strength");
    if (controlStrength !== undefined) next.controlStrength = clampNumber(controlStrength, 0, 2);
    if (isSet(control.preprocessor)) {
      const pre = requireString(control.preprocessor, "control_net.preprocessor");
      if (!["none", "canny", "invert_lineart", "scribble", "depth"].includes(pre)) {
        throw new Error("control_net.preprocessor must be one of none, canny, invert_lineart, scribble, depth.");
      }
      next.controlPreprocessor = pre as EditorSnapshot["controlPreprocessor"];
    }
    const cannyLow = optionalNumber(control.canny_low, "control_net.canny_low");
    if (cannyLow !== undefined) next.cannyLow = clampInt(cannyLow, snapshot.cannyLow, 0, 255);
    const cannyHigh = optionalNumber(control.canny_high, "control_net.canny_high");
    if (cannyHigh !== undefined) next.cannyHigh = clampInt(cannyHigh, snapshot.cannyHigh, 0, 255);
    changed = true;
  }

  const inpaintStrength = optionalNumber(args.inpaint_strength, "inpaint_strength");
  if (inpaintStrength !== undefined) { next.inpaintStrength = clampNumber(inpaintStrength, 0, 1); changed = true; }
  if (isSet(args.inpaint_invert_mask)) { next.inpaintInvertMask = requireBoolean(args.inpaint_invert_mask, "inpaint_invert_mask"); changed = true; }
  const feather = optionalNumber(args.inpaint_mask_feather, "inpaint_mask_feather");
  if (feather !== undefined) { next.inpaintMaskFeather = clampNumber(feather, 0, 64); changed = true; }

  if (!changed && !isSet(args.model)) throw new Error("No generation parameter changes provided.");
  return next;
}
