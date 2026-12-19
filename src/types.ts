export type PromptLayerJoiner = "comma" | "newline";

export interface PromptLayer {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  collapsed: boolean;
  /** User-resized textarea height in px; omitted means auto-size to content. */
  textareaHeight?: number;
}

export interface SngtooDocument {
  format: "sngtoo";
  version: 1;
  savedAt?: string;
  mode?: "create" | "img2img" | "inpaint" | "refine";
  modelName: string;
  modelKey?: string;
  family?: string;
  slotOverrides?: Record<string, string>;
  prompt: string;
  negativePrompt: string;
  promptLayers?: PromptLayer[];
  negativePromptLayers?: PromptLayer[];
  promptLayerJoiner?: PromptLayerJoiner;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  batchCount: number;
  previewMode?: string;
  hires: HiresOptions;
  faceFix: DetailerOptions;
  handFix: DetailerOptions;
  loras: LoraSelection[];
  vaeTiling: boolean;
  circularMode: CircularMode;
  img2imgStrength?: number;
  useInitImage?: boolean;
  controlEnabled?: boolean;
  controlNetId?: string;
  controlType?: string;
  controlStrength?: number;
  controlPreprocessor?: string;
  cannyLow?: number;
  cannyHigh?: number;
  inpaintStrength?: number;
  inpaintInvertMask?: boolean;
  inpaintMaskFeather?: number;
}

export interface SngtooFilePayload {
  path: string;
  fileName: string;
  data: Partial<SngtooDocument> & Record<string, unknown>;
}

export interface AppConfig {
  engineDir: string;
  modelDirs: string[];
  upscalerDir: string;
  embdDir?: string;
  outputDir: string;
  filenameTemplate: string;
  /** Keep pre-detailer intermediate images when Face/Hand Fix runs automatically. */
  saveIntermediateImages?: boolean;
  /** Reopen the previous session's tabs and drafts on launch. */
  restoreSessionOnLaunch?: boolean;
  language: "en" | "zh-TW" | "ja" | string;
  /** UI font-size multiplier (1 = default). */
  uiScale?: number;
  port: number;
  mcpEnabled: boolean;
  mcpPort: number;
  extraArgs: string[];
  offloadToCpu: boolean;
  vaeOnCpu: boolean;
  clipOnCpu: boolean;
  flashAttn: boolean;
  vaeTiling?: boolean;
  loraFavorites?: string[];
  loraRecent?: LoraRecentEntry[];
  loraCovers?: Record<string, string>;
  civitaiEnabled?: boolean;
  recentFiles?: string[];
  sidebarWidth?: number;
  filmstripCollapsed?: boolean;
  mergedPreviewOnly?: boolean;
  loraBrowserLeftOpen?: boolean;
  loraBrowserRightOpen?: boolean;
  previewMode?: string;
}

export interface UiPrefsPatch {
  recentFiles?: string[];
  sidebarWidth?: number;
  filmstripCollapsed?: boolean;
  mergedPreviewOnly?: boolean;
  loraBrowserLeftOpen?: boolean;
  loraBrowserRightOpen?: boolean;
  previewMode?: string;
}

export interface CivitaiInfo {
  modelId: number;
  modelVersionId: number;
  modelName: string;
  versionName: string;
  baseModel?: string | null;
  trainedWords: string[];
  images: string[];
  pageUrl: string;
  nsfw: boolean;
}

export type CircularMode = "none" | "both" | "x" | "y";

export interface ServerStatus {
  state: "stopped" | "starting" | "ready" | "error";
  port: number;
  baseUrl: string;
  error: string | null;
  enginePath: string;
  circularMode?: CircularMode | string;
}

export interface ModelFileEntry {
  id: string;
  name: string;
  category: string;
  root?: string;
  relative_path?: string;
  path?: string;
}

export interface RecipeSlot {
  id: string;
  label?: string;
  required?: boolean;
  categories?: string[];
}

export interface RecipeEntry {
  id: string;
  name: string;
  description?: string;
  size_multiple?: number;
  slots: RecipeSlot[];
  defaults?: {
    width?: number;
    height?: number;
    steps?: number;
    cfg_scale?: number;
    sampling_method?: string;
    scheduler?: string;
  };
  effective_features?: Record<string, boolean>;
}

export interface LoraInfo {
  name: string;
  path: string;
  display_path?: string;
}

export interface LoraIndexEntry {
  name: string;
  path: string;
  displayPath: string;
  relativePath: string;
  folder: string;
  baseModel: "anima" | "illustrious" | "sdxl" | "sd1" | "unknown" | string;
  sizeBytes: number;
  modified: string;
  modifiedTs: number;
  triggers: string[];
  outputName?: string | null;
  hasThumbnail: boolean;
  thumbnailSource?: string | null;
  missing: boolean;
  favorite: boolean;
  lastUsed?: number | null;
}

export interface LoraIndex {
  entries: LoraIndexEntry[];
  scannedAt: string;
  fromCache: boolean;
  roots: string[];
}

export interface LoraRecentEntry {
  path: string;
  usedAt: number;
}

export interface UpscalerInfo {
  name: string;
  model: boolean;
}

export interface CapabilitiesData {
  samplers?: string[];
  schedulers?: string[];
  preview_modes?: string[];
  loras?: LoraInfo[];
  upscalers?: UpscalerInfo[];
  limits?: {
    max_batch_count?: number;
    max_width?: number;
    max_height?: number;
  };
}

export interface ModelStatus {
  state?: string;
  recipe?: string | null;
  models?: Record<string, string>;
}

export interface CatalogResponse {
  recipes: { recipes?: RecipeEntry[]; errors?: string[] };
  files: { files?: ModelFileEntry[]; errors?: string[] };
  capabilities: CapabilitiesData;
  modelStatus: ModelStatus;
  detectorsReady: {
    face: boolean;
    hand: boolean;
  };
  preprocessorsReady: {
    rmbg: boolean;
    depth: boolean;
    dir: string;
  };
}

export interface LoraSelection {
  path: string;
  multiplier: number;
  /** Disabled LoRAs stay in the list but are not sent to the engine. */
  enabled?: boolean;
}

export interface HiresOptions {
  enabled: boolean;
  upscaler: string;
  scale: number;
  steps: number;
  denoisingStrength: number;
  upscaleTileSize: number;
}

export interface DetailerOptions {
  enabled: boolean;
  confidence: number;
  denoisingStrength: number;
  steps: number;
  padding: number;
  cropSize: number;
  maxDetections: number;
  promptOverride: string;
  /** Selected model file in engine/detectors (e.g. face_seg_y11n.onnx). */
  model?: string | null;
  /** Prompt layers referenced as this part's dedicated prompt. */
  promptLayerIds?: string[];
}

export interface DetailerModelInfo {
  id: string;
  kind: "face" | "hand";
  name: string;
  file: string;
  seg: boolean;
  installed: boolean;
  url: string;
  requires?: string | null;
}

export interface DetailerModelsResponse {
  dir: string;
  models: DetailerModelInfo[];
}

export interface GenerationMeta {
  prompt: string;
  negativePrompt: string;
  promptLayers?: PromptLayer[];
  negativePromptLayers?: PromptLayer[];
  promptLayerJoiner?: PromptLayerJoiner;
  recipe: string;
  modelLabel: string;
  modelSlots: Record<string, string>;
  width: number;
  height: number;
  /** Pre-Hires base dimensions when recorded. */
  baseWidth?: number | null;
  baseHeight?: number | null;
  steps: number;
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  batchCount: number;
  strength: number;
  loras: LoraSelection[];
  createdAt: string;
  elapsedMs?: number | null;
  hiresEnabled?: boolean;
  hires?: HiresOptions | null;
  facesFixed?: number;
  faceFix?: DetailerOptions | null;
  handsFixed?: number;
  handFix?: DetailerOptions | null;
  upscaledWith?: string | null;
  controlNetLabel?: string | null;
  controlType?: string | null;
  controlStrength?: number | null;
  vaeTiling?: boolean;
  circularMode?: CircularMode | string | null;
}

export interface GenerateRequest {
  prompt: string;
  negativePrompt: string;
  promptLayers?: PromptLayer[];
  negativePromptLayers?: PromptLayer[];
  promptLayerJoiner?: PromptLayerJoiner;
  recipe: string;
  modelLabel: string;
  modelSlots: Record<string, string>;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  batchCount: number;
  loras: LoraSelection[];
  initImage: string | null;
  maskImage: string | null;
  refImages: string[];
  controlImage: string | null;
  controlStrength: number | null;
  controlType: string | null;
  strength: number;
  preview: string;
  hires: HiresOptions | null;
  faceFix: DetailerOptions | null;
  handFix: DetailerOptions | null;
  vaeTiling: boolean;
  circularMode: CircularMode;
}

export interface RefineRequest {
  filePath: string;
  recipe: string;
  modelLabel: string;
  modelSlots: Record<string, string>;
  prompt: string;
  negativePrompt: string;
  promptLayers?: PromptLayer[];
  negativePromptLayers?: PromptLayer[];
  promptLayerJoiner?: PromptLayerJoiner;
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  loras: LoraSelection[];
  faceFix: DetailerOptions | null;
  handFix: DetailerOptions | null;
  upscaler: string | null;
  upscaleTileSize: number | null;
  deleteSource?: boolean;
  skipIfUnchanged?: boolean;
}

export interface DetailerCrop {
  kind: "face" | "hand";
  x: number;
  y: number;
  size: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  maskPng?: string | null;
}

export interface DetailerCropProgress {
  active: boolean;
  filePath?: string | null;
  kind: "face" | "hand";
  x: number;
  y: number;
  size: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  width: number;
  height: number;
  maskPng?: string | null;
}

export interface DetectDetailerCropsRequest {
  filePath: string;
  faceFix: DetailerOptions | null;
  handFix: DetailerOptions | null;
}

export interface DetectDetailerCropsResponse {
  filePath: string;
  width: number;
  height: number;
  crops: DetailerCrop[];
}

export interface RefineResponse {
  item: GalleryItem;
  facesFixed: number;
  handsFixed: number;
  upscaled: boolean;
}

export interface McpInfo {
  enabled: boolean;
  /** Whether the HTTP listener is actually bound right now. */
  running: boolean;
  error?: string | null;
  url: string;
  snippet: string;
  tools: string[];
}

export interface GalleryItem {
  id: string;
  filePath: string;
  fileName: string;
  createdAt: string;
  meta: GenerationMeta | null;
}

export interface PollJobResponse {
  raw: {
    id?: string;
    status?: "queued" | "loading" | "generating" | "completed" | "failed" | "cancelled";
    stage?: string;
    progress?: {
      completed?: number | null;
      total?: number | null;
      unit?: string | null;
      step?: number;
      steps?: number;
      percent?: number;
      stage?: string;
      pass?: number | null;
      detail?: string;
    };
    preview?: {
      b64_json?: string;
      step?: number;
      total_steps?: number;
      pass?: number;
    } | string | null;
    error?: { code?: string; message?: string } | null;
    queue_position?: number;
  };
  savedItems: GalleryItem[];
  saveErrors: string[];
}

export type ModelFamilyGroup =
  | "anima"
  | "sdxl"
  | "flux"
  | "sd3"
  | "sd1"
  | "qwen"
  | "chroma"
  | "zimage"
  | "other";

export type ComponentSlotId = "llm" | "clip_l" | "clip_g" | "t5xxl" | "vae" | "tae";

export interface SmartModelOption {
  key: string;
  label: string;
  family: ModelFamilyGroup;
  recipeId: string;
  primarySlot: "model" | "diffusion_model";
  fileId: string;
  defaultSlots: Record<string, string>;
  componentSlotIds: ComponentSlotId[];
  defaults: {
    width: number;
    height: number;
    steps: number;
    cfgScale: number;
    samplingMethod: string;
    scheduler: string;
    clipSkip: number;
  };
}

export interface ControlNetOption {
  id: string;
  label: string;
  rawName: string;
  isUnion: boolean;
  defaultType: string;
}

export function formatControlNetOption(f: ModelFileEntry): ControlNetOption {
  const parts = f.name.replace(/\\/g, "/").split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? f.name;
  let label = last.replace(/\.(safetensors|gguf|ckpt|pt|pth)$/i, "");
  if (
    /^diffusion_pytorch_model/i.test(label) &&
    parts.length >= 2
  ) {
    label = parts[parts.length - 2];
  }
  const hay = `${f.id} ${f.name}`.toLowerCase();
  const isUnion = hay.includes("union") || hay.includes("promax");
  // Unknown models get no default type; the previous selection stays put
  // instead of silently switching to OpenPose.
  let defaultType = "";
  if (hay.includes("openpose") || hay.includes("pose")) defaultType = "openpose";
  else if (hay.includes("scribble") || hay.includes("sketch")) defaultType = "scribble";
  else if (hay.includes("repaint") || hay.includes("inpaint")) defaultType = "repaint";
  else if (hay.includes("canny") || hay.includes("softedge") || hay.includes("hed") || hay.includes("mlsd")) defaultType = "canny";
  else if (hay.includes("lineart")) defaultType = "anime_lineart";
  else if (hay.includes("depth")) defaultType = "depth";
  else if (hay.includes("normal")) defaultType = "normal";
  else if (hay.includes("tile")) defaultType = "tile";
  return {
    id: f.id,
    label,
    rawName: f.name,
    isUnion,
    defaultType,
  };
}

export function buildSmartModels(catalog: CatalogResponse): {
  models: SmartModelOption[];
  vaes: ModelFileEntry[];
  taes: ModelFileEntry[];
  textEncoders: ModelFileEntry[];
  controlNets: ControlNetOption[];
  loras: LoraInfo[];
  upscalers: UpscalerInfo[];
} {
  const files = catalog.files?.files ?? [];
  const checkpoints = files.filter((f) => f.category === "checkpoints");
  const diffModels = files.filter((f) => f.category === "diffusion_models");
  const vaes = files.filter((f) => f.category === "vae");
  const seenTaeIds = new Set<string>();
  const taes: ModelFileEntry[] = [];
  for (const f of files) {
    // Skip ComfyUI split *_decoder.pth / *_encoder.pth files: stable-diffusion.cpp
    // requires diffusers-format TAESD weights (auto-converted to .safetensors by Sngtoo).
    if (/_(decoder|encoder)\.pth$/i.test(f.name)) {
      continue;
    }
    if (
      f.category === "vae_approx" ||
      (f.category === "vae" &&
        /(^|[\\/_.-])tae(sd|f[12]|w|[_-]?wan|[_-]?qwen)/i.test(f.name))
    ) {
      if (!seenTaeIds.has(f.id)) {
        seenTaeIds.add(f.id);
        taes.push(f);
      }
    }
  }
  taes.sort((a, b) => {
    const aSafe = /\.safetensors$/i.test(a.name) ? 0 : 1;
    const bSafe = /\.safetensors$/i.test(b.name) ? 0 : 1;
    if (aSafe !== bSafe) return aSafe - bSafe;
    return a.name.localeCompare(b.name);
  });
  const textEncoders = files.filter(
    (f) => f.category === "text_encoders" || f.category === "clip"
  );
  const controlNets = files
    .filter((f) => f.category === "controlnet")
    .map(formatControlNetOption);
  const loras = catalog.capabilities?.loras ?? [];
  const upscalers = catalog.capabilities?.upscalers ?? [];

  const findFile = (list: ModelFileEntry[], patterns: RegExp[]) => {
    for (const pat of patterns) {
      const hit = list.find((f) => pat.test(f.name) || pat.test(f.id));
      if (hit) return hit.id;
    }
    return "";
  };
  const canonicalModelName = (s: string) =>
    s.toLowerCase().replace(/[\s._-]+/g, "");
  const findCanonicalFile = (list: ModelFileEntry[], patterns: string[]) => {
    for (const pat of patterns) {
      const canonPat = canonicalModelName(pat);
      const hit = list.find(
        (f) =>
          canonicalModelName(f.name).includes(canonPat) ||
          canonicalModelName(f.id).includes(canonPat)
      );
      if (hit) return hit.id;
    }
    return "";
  };

  const animaLlm = findCanonicalFile(textEncoders, ["qwen_3_06b", "qwen3"]);
  const zimageLlm = findCanonicalFile(textEncoders, ["qwen_3_4b", "qwen3"]);
  const animaVae = findFile(vaes, [/qwen[_-]?image[_-]?vae/i, /wan[_-]?2\.?1[_-]?vae/i]);
  const qwen21Llm = findCanonicalFile(textEncoders, [
    "qwen3.5",
    "qwen_image_2.1",
    "qwen_2.5_vl",
    "qwen3vl",
    "qwen25",
  ]);
  const qwen21Vae = findFile(vaes, [/qwen[_-]?image[_-]?2\.1[_-]?vae/i, /qwen[_-]?image[_-]?vae/i]);
  const clipL = findFile(textEncoders, [/clip[_-]?l/i]);
  const clipG = findFile(textEncoders, [/clip[_-]?g/i]);
  const t5xxl = findFile(textEncoders, [/t5xxl/i, /t5[-_]?v1/i, /umt5/i]);
  const fluxVae = findFile(vaes, [/(^|[\\/])ae\.(safetensors|sft)$/i, /flux[_-]?vae/i, /\bae\b/i]);
  const flux2DevLlm = findCanonicalFile(textEncoders, ["mistral", "qwen3"]);
  const flux2Klein4bLlm = findCanonicalFile(textEncoders, ["qwen_3_4b", "qwen3"]);
  const flux2Klein9bLlm = findCanonicalFile(textEncoders, ["qwen_3_8b", "qwen3"]);
  const flux2Vae = findFile(vaes, [/flux2/i, /(^|[\\/])ae\.(safetensors|sft)$/i]);
  const sd3Vae = findFile(vaes, [/sd3(\.?5)?/i]);

  const taeSdxl = findFile(taes, [/taesdxl/i]);
  const taeSd1 = findFile(taes, [/(^|[\\/_.-])taesd(?![x3])([._-]|$)/i]);
  const taeSd3 = findFile(taes, [/taesd3/i]);
  const taeFlux1 = findFile(taes, [/taef1/i]);
  const taeFlux2 = findFile(taes, [/taef2/i]);
  const taeWan = findFile(taes, [/taew|tae[_-]?wan|tae[_-]?qwen/i]);

  const models: SmartModelOption[] = [];

  for (const f of diffModels) {
    const lower = f.name.toLowerCase();
    const label = f.name.replace(/\.(safetensors|gguf|ckpt)$/i, "");
    if (lower.includes("qwen")) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (qwen21Llm) slots.llm = qwen21Llm;
      if (qwen21Vae) slots.vae = qwen21Vae;
      if (taeWan) slots.tae = taeWan;
      let recipeId = "qwen-image";
      if (lower.includes("edit")) {
        if (lower.includes("2511")) recipeId = "qwen-image-edit-2511";
        else if (lower.includes("2509")) recipeId = "qwen-image-edit-2509";
        else recipeId = "qwen-image-edit";
      } else if (lower.includes("2.1") || lower.includes("2_1")) {
        recipeId = lower.includes("turbo") ? "qwen-image-21-turbo" : "qwen-image-21";
      }
      const isTurbo = lower.includes("turbo");
      const is21 = lower.includes("2.1") || lower.includes("2_1");
      models.push({
        key: f.id,
        label,
        family: "qwen",
        recipeId,
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["llm", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: isTurbo ? 8 : 20,
          cfgScale: is21 || isTurbo ? 1.0 : 4.0,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (/flux[-_. ]?2/i.test(lower)) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      const flux2Llm = lower.includes("klein")
        ? lower.includes("9b")
          ? flux2Klein9bLlm
          : flux2Klein4bLlm
        : flux2DevLlm;
      if (flux2Llm) slots.llm = flux2Llm;
      if (flux2Vae) slots.vae = flux2Vae;
      if (taeFlux2) slots.tae = taeFlux2;
      let recipeId = "flux2-dev";
      if (lower.includes("klein") && lower.includes("4b")) {
        recipeId = lower.includes("base") ? "flux2-klein-base-4b" : "flux2-klein-4b";
      } else if (lower.includes("klein") && lower.includes("9b")) {
        recipeId = lower.includes("base") ? "flux2-klein-base-9b" : "flux2-klein-9b";
      }
      models.push({
        key: f.id,
        label,
        family: "flux",
        recipeId,
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["llm", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: lower.includes("klein") && !lower.includes("base") ? 4 : 20,
          cfgScale: 1.0,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (lower.includes("flux")) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (clipL) slots.clip_l = clipL;
      if (t5xxl) slots.t5xxl = t5xxl;
      if (fluxVae) slots.vae = fluxVae;
      if (taeFlux1) slots.tae = taeFlux1;
      const isSchnell = lower.includes("schnell");
      let recipeId = "flux1-dev";
      if (isSchnell) recipeId = "flux1-schnell";
      else if (lower.includes("kontext")) recipeId = "flux1-kontext";
      else if (lower.includes("fill")) recipeId = "flux1-fill";
      else if (lower.includes("canny")) recipeId = "flux1-canny";
      else if (lower.includes("depth")) recipeId = "flux1-depth";
      models.push({
        key: f.id,
        label,
        family: "flux",
        recipeId,
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["clip_l", "t5xxl", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: isSchnell ? 4 : 20,
          cfgScale: 1.0,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (/sd3[._]?5|stable[-_ ]?diffusion[-_ ]?3[._]?5/i.test(lower)) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (clipL) slots.clip_l = clipL;
      if (clipG) slots.clip_g = clipG;
      if (t5xxl) slots.t5xxl = t5xxl;
      if (sd3Vae) slots.vae = sd3Vae;
      if (taeSd3) slots.tae = taeSd3;
      models.push({
        key: f.id,
        label,
        family: "sd3",
        recipeId: lower.includes("medium") ? "sd35-medium" : "sd35-large",
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["clip_l", "clip_g", "t5xxl", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: 24,
          cfgScale: 4.5,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (lower.includes("chroma")) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (t5xxl) slots.t5xxl = t5xxl;
      const isRadiance = lower.includes("radiance");
      if (!isRadiance && fluxVae) slots.vae = fluxVae;
      if (!isRadiance && taeFlux1) slots.tae = taeFlux1;
      models.push({
        key: f.id,
        label,
        family: "chroma",
        recipeId: isRadiance ? "chroma-radiance" : "chroma",
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: isRadiance ? ["t5xxl"] : ["t5xxl", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: 24,
          cfgScale: 4.0,
          samplingMethod: "euler",
          scheduler: "beta",
          clipSkip: -1,
        },
      });
    } else if (/z[-_]?image/i.test(lower)) {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (zimageLlm) slots.llm = zimageLlm;
      if (fluxVae) slots.vae = fluxVae;
      if (taeFlux1) slots.tae = taeFlux1;
      const isTurbo = lower.includes("turbo");
      models.push({
        key: f.id,
        label,
        family: "zimage",
        recipeId: isTurbo ? "z-image-turbo" : "z-image",
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["llm", "vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: isTurbo ? 8 : 24,
          cfgScale: isTurbo ? 1.0 : 4.0,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else {
      const slots: Record<string, string> = { diffusion_model: f.id };
      if (animaLlm) slots.llm = animaLlm;
      if (animaVae) slots.vae = animaVae;
      if (taeWan) slots.tae = taeWan;
      models.push({
        key: f.id,
        label,
        family: "anima",
        recipeId: "anima",
        primarySlot: "diffusion_model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["llm", "vae", "tae"],
        defaults: {
          width: 832,
          height: 1216,
          steps: 24,
          cfgScale: 4.5,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    }
  }

  for (const f of checkpoints) {
    const lower = f.name.toLowerCase();
    const label = f.name.replace(/\.(safetensors|gguf|ckpt)$/i, "");
    const isSd35 =
      /sd3[._-]?5(?=$|[^0-9a-z])|stable[-_ ]?diffusion[-_ ]?3[._-]?5(?=$|[^0-9a-z])/i.test(
        lower,
      );
    const isSd3 = (/sd3([._-]|\b)|sd3[_-]?medium/i.test(lower)) && !isSd35;
    const isSd1 = /sd1[._]?5|v1[-_]?5|anything[-_]?v?[345]|counterfeit|dreamshaper[-_]?v?8/i.test(lower);
    if (isSd35) {
      const slots: Record<string, string> = { model: f.id };
      if (taeSd3) slots.tae = taeSd3;
      models.push({
        key: f.id,
        label,
        family: "sd3",
        recipeId: lower.includes("medium") ? "sd35-medium" : "sd35-large",
        primarySlot: "model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: 24,
          cfgScale: 4.5,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (isSd3) {
      const slots: Record<string, string> = { model: f.id };
      if (taeSd3) slots.tae = taeSd3;
      models.push({
        key: f.id,
        label,
        family: "sd3",
        recipeId: "sd3-medium",
        primarySlot: "model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["vae", "tae"],
        defaults: {
          width: 1024,
          height: 1024,
          steps: 24,
          cfgScale: 4.5,
          samplingMethod: "euler",
          scheduler: "discrete",
          clipSkip: -1,
        },
      });
    } else if (isSd1) {
      const slots: Record<string, string> = { model: f.id };
      if (taeSd1) slots.tae = taeSd1;
      models.push({
        key: f.id,
        label,
        family: "sd1",
        recipeId: lower.includes("inpaint") ? "sd1-inpainting" : "sd1-checkpoint",
        primarySlot: "model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["vae", "tae"],
        defaults: {
          width: 512,
          height: 768,
          steps: 24,
          cfgScale: 7.0,
          samplingMethod: "euler_a",
          scheduler: "karras",
          clipSkip: 2,
        },
      });
    } else {
      const isTurbo = lower.includes("turbo");
      const recipeId = lower.includes("inpaint")
        ? "sdxl-inpainting"
        : isTurbo
          ? "sdxl-turbo"
          : "sdxl-checkpoint";
      const slots: Record<string, string> = { model: f.id };
      if (taeSdxl) slots.tae = taeSdxl;
      models.push({
        key: f.id,
        label,
        family: "sdxl",
        recipeId,
        primarySlot: "model",
        fileId: f.id,
        defaultSlots: slots,
        componentSlotIds: ["vae", "tae"],
        defaults: {
          width: 832,
          height: 1216,
          steps: isTurbo ? 6 : 24,
          cfgScale: isTurbo ? 2.0 : 5.5,
          samplingMethod: "euler_a",
          scheduler: "karras",
          clipSkip: 2,
        },
      });
    }
  }

  return { models, vaes, taes, textEncoders, controlNets, loras, upscalers };
}
