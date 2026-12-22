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

function findLoraEntry(raw: string, entries: LoraIndexEntry[]): LoraIndexEntry | null {
  const n = norm(raw);
  if (!n) return null;
  const keys = (e: LoraIndexEntry) => [
    e.path, e.displayPath, e.relativePath, e.name, baseName(e.path), stripExt(baseName(e.path)),
  ].map(norm);
  const exact = entries.find((e) => keys(e).includes(n));
  if (exact) return exact;
  const strip = norm(stripExt(raw));
  const trimmed = n.endsWith("/") ? n.slice(0, -1) : n;
  const suffix = entries.filter((e) =>
    norm(e.path).endsWith(`/${trimmed}`) || norm(e.relativePath).endsWith(`/${trimmed}`)
    || norm(stripExt(baseName(e.path))) === strip);
  return suffix.length === 1 ? suffix[0] : null;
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
  const n = norm(raw);
  const current = snapshot.selectedLoras.find((l) =>
    norm(l.path) === n || normBase(l.path) === normBase(raw)
    || loraDisplayName(l, ctx).toLowerCase() === n);
  if (current) return current.path;
  const entry = findLoraEntry(raw, ctx.loraEntries);
  if (entry) {
    const hit = snapshot.selectedLoras.find((l) => norm(l.path) === norm(entry.path));
    return hit?.path ?? entry.path;
  }
  return raw.trim();
}

function matchSelectedLora(selector: { path?: string; name?: string }, list: LoraSelection[], ctx: WorkspaceContext): number {
  const selectorPath = selector.path;
  if (selectorPath) {
    const n = norm(selectorPath);
    let idx = list.findIndex((l) => norm(l.path) === n);
    if (idx >= 0) return idx;
    const entry = findLoraEntry(selectorPath, ctx.loraEntries);
    if (entry) {
      idx = list.findIndex((l) => norm(l.path) === norm(entry.path));
      if (idx >= 0) return idx;
    }
    idx = list.findIndex((l) => normBase(l.path) === normBase(selectorPath) || loraDisplayName(l, ctx).toLowerCase() === n);
    if (idx >= 0) return idx;
  }
  if (selector.name) {
    const n = selector.name.trim().toLowerCase();
    if (n) {
      let idx = list.findIndex((l) => {
        const display = loraDisplayName(l, ctx).toLowerCase();
        return display === n || normBase(l.path) === norm(stripExt(n)) || l.path.toLowerCase() === n;
      });
      if (idx < 0) idx = list.findIndex((l) => loraDisplayName(l, ctx).toLowerCase().includes(n) || norm(l.path).includes(norm(n)));
      if (idx >= 0) return idx;
    }
  }
  return -1;
}

function parsePromptLayers(raw: unknown, field: string, defaultName: string, ctx: WorkspaceContext): PromptLayer[] {
  if (!Array.isArray(raw)) throw new Error(`${field} must be an array of prompt layers.`);
  const validated = raw.map((item, index) => {
    if (!isPlainObject(item)) throw new Error(`${field}[${index}] must be an object.`);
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
  if (isSet(raw.model)) {
    if (raw.model === null || raw.model === "") {
      next.model = null;
    } else {
      const needle = requireString(raw.model, `${prefix}.model`).trim().toLowerCase();
      const hit = installed.find((m) => m.id.toLowerCase() === needle || m.name.toLowerCase() === needle)
        ?? installed.find((m) => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle) || m.file.toLowerCase().includes(needle));
      if (!hit) {
        throw new Error(`${prefix}.model '${raw.model}' is not installed. Available: ${installed.map((m) => `${m.name} (${m.id})`).join(", ") || "(none)"}`);
      }
      next.model = hit.id;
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
    next.positiveLayers = [createPromptLayer(ctx.t.promptLayersPositiveDefault, text)];
  } else if (hasPositiveLayers) {
    next.positiveLayers = parsePromptLayers(args.positive_layers, "positive_layers", ctx.t.promptLayersPositiveDefault, ctx);
  }
  if (hasNegative) {
    const text = requireString(args.negative, "negative");
    next.negativeLayers = [createPromptLayer(ctx.t.promptLayersNegativeDefault, text)];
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
  const hasLoras = isSet(args.loras);
  const hasUpdates = isSet(args.updates);
  if (!hasLoras && !hasUpdates) throw new Error("Provide loras to replace the selection or updates to modify selected LoRAs.");
  const next = cloneSnapshot(snapshot);

  if (hasLoras) {
    if (!Array.isArray(args.loras)) throw new Error("loras must be an array.");
    const seen = new Set<string>();
    const list: LoraSelection[] = args.loras.map((raw, index) => {
      if (!isPlainObject(raw)) throw new Error(`loras[${index}] must be an object.`);
      const rawPath = requireString(raw.path, `loras[${index}].path`).trim();
      if (!rawPath) throw new Error(`loras[${index}].path must not be empty.`);
      const path = resolveLoraPath(rawPath, snapshot, ctx);
      const key = path.toLowerCase();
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
  const next = cloneSnapshot(snapshot);
  let changed = false;

  if (isSet(args.model)) {
    const request = requireString(args.model, "model").trim().toLowerCase();
    if (!request) throw new Error("model must not be empty.");
    const models = ctx.models;
    const hit = models.find((m) => m.key.toLowerCase() === request)
      ?? models.find((m) => m.fileId.toLowerCase() === request)
      ?? models.find((m) => m.label.toLowerCase() === request)
      ?? models.find((m) => `${m.label} ${m.fileId} ${m.key}`.toLowerCase().includes(request));
    if (!hit) {
      throw new Error(`Model '${args.model}' not found. Available: ${models.map((m) => m.label).slice(0, 30).join(", ") || "(none)"}`);
    }
    next.selectedModelKey = hit.key;
    next.slotOverrides = {};
    next.steps = hit.defaults.steps;
    next.cfgScale = hit.defaults.cfgScale;
    next.samplingMethod = hit.defaults.samplingMethod;
    next.scheduler = hit.defaults.scheduler;
    next.clipSkip = hit.defaults.clipSkip;
    changed = true;
  }

  const width = optionalNumber(args.width, "width");
  if (width !== undefined) { next.width = clampDim(width, snapshot.width); changed = true; }
  const height = optionalNumber(args.height, "height");
  if (height !== undefined) { next.height = clampDim(height, snapshot.height); changed = true; }
  const steps = optionalNumber(args.steps, "steps");
  if (steps !== undefined) { next.steps = clampInt(steps, snapshot.steps, 1, 100); changed = true; }
  const cfg = optionalNumber(args.cfg_scale, "cfg_scale");
  if (cfg !== undefined) {
    if (cfg <= 0 || cfg > 50) throw new Error("cfg_scale must be greater than 0 and at most 50.");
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
    if (isSet(control.enabled)) next.controlEnabled = requireBoolean(control.enabled, "control_net.enabled");
    if (isSet(control.id)) {
      const raw = requireString(control.id, "control_net.id").trim().toLowerCase();
      const hit = ctx.controlNets.find((c) => c.id.toLowerCase() === raw || c.label.toLowerCase() === raw)
        ?? ctx.controlNets.find((c) => c.id.toLowerCase().includes(raw) || c.label.toLowerCase().includes(raw));
      if (!hit) throw new Error(`Unknown control_net.id '${control.id}'. Available: ${ctx.controlNets.map((c) => `${c.label} (${c.id})`).join(", ") || "(none)"}`);
      next.controlNetId = hit.id;
    }
    if (isSet(control.type)) {
      const type = requireString(control.type, "control_net.type");
      if (!CONTROL_TYPES.some((ct) => ct.id === type)) throw new Error(`Unknown control_net.type '${type}'. Available: ${CONTROL_TYPES.map((ct) => ct.id).join(", ")}`);
      next.controlType = type;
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

  if (!changed) throw new Error("No generation parameter changes provided.");
  return next;
}
