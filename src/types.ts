export type PromptLayerJoiner = "comma" | "newline";
export type CircularMode = "none" | "both" | "x" | "y";
export type ModelFamilyGroup = "anima" | "sdxl" | "flux" | "sd3" | "sd1" | "qwen" | "chroma" | "zimage" | "other";
export type SdxlVariant = "sdxl" | "illustrious" | "noobai" | "noobai_vpred";
export type ModelGroupKey = "anima" | "anima29" | "sdxl" | "illustrious" | "noobai" | "noobai_vpred" | "flux" | "qwen" | "chroma" | "zimage" | "unsupported";
export const SUPPORTED_MODEL_FAMILIES: ReadonlySet<ModelFamilyGroup> = new Set<ModelFamilyGroup>(["anima", "sdxl", "flux", "qwen", "chroma", "zimage"]);
export type ComponentSlotId = "llm" | "clip_l" | "clip_g" | "t5xxl" | "vae" | "tae";

export interface PromptLayer {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  collapsed: boolean;
  textareaHeight?: number;
}

export interface PromptFields {
  prompt: string;
  negativePrompt: string;
  promptLayers?: PromptLayer[];
  negativePromptLayers?: PromptLayer[];
  promptLayerJoiner?: PromptLayerJoiner;
}

export interface SamplingCore {
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  loras: LoraSelection[];
}

export interface ModelTarget {
  recipe: string;
  modelLabel: string;
  modelSlots: Record<string, string>;
}

export interface SngtooDocument extends PromptFields, SamplingCore {
  format: "sngtoo";
  version: 1;
  savedAt?: string;
  mode?: "create" | "img2img" | "inpaint" | "refine";
  modelName: string;
  modelKey?: string;
  family?: string;
  slotOverrides?: Record<string, string>;
  width: number;
  height: number;
  steps: number;
  previewMode?: string;
  hires: HiresOptions;
  faceFix: DetailerOptions;
  handFix: DetailerOptions;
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

export interface FileStamp {
  modified: string;
  size: number;
}

export interface SngtooFilePayload {
  path: string;
  fileName: string;
  data: Partial<SngtooDocument> & Record<string, unknown>;
  stamp?: FileStamp | null;
}

export interface AppConfig {
  engineDir: string;
  modelDirs: string[];
  upscalerDir: string;
  embdDir?: string;
  loraDir?: string;
  taesdDir?: string;
  detectorsDir?: string;
  preprocessorsDir?: string;
  outputDir: string;
  filenameTemplate: string;
  saveIntermediateImages?: boolean;
  restoreSessionOnLaunch?: boolean;
  language: "en" | "zh-TW" | "ja" | string;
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
  unloadOnModelSwitch?: boolean;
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
  /** The one global sampling set; switching models never changes it. */
  steps?: number;
  cfgScale?: number;
  samplingMethod?: string;
  scheduler?: string;
  clipSkip?: number;
  /** Per-model architecture overrides by model file id (Components panel). */
  modelArchOverrides?: Record<string, string>;
}

export type UiPrefsPatch = Pick<
  AppConfig,
  "recentFiles" | "sidebarWidth" | "filmstripCollapsed" | "mergedPreviewOnly" | "loraBrowserLeftOpen" | "loraBrowserRightOpen" | "previewMode" | "steps" | "cfgScale" | "samplingMethod" | "scheduler" | "clipSkip" | "modelArchOverrides"
>;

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

export interface BuildInfo {
  version: string;
  gitHash: string;
  isDev: boolean;
}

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
  /** Architecture detected from the safetensors header by the backend. */
  arch?: string;
  /** Anima DiT block layout ("anima" = 28 blocks, "anima29" = 40 blocks). */
  anima_layout?: string;
}

export interface LoraInfo { name: string; path: string; display_path?: string }
export interface LoraRecentEntry { path: string; usedAt: number }
export interface UpscalerInfo { name: string; model: boolean }

export interface LoraIndexEntry {
  name: string;
  path: string;
  displayPath: string;
  relativePath: string;
  folder: string;
  baseModel: "anima" | "illustrious" | "sdxl" | "sd1" | "unknown" | string;
  /** Anima LoRA target layout: "anima" (28-block) or "anima29" (40-block layout). */
  animaLayout?: string;
  sizeBytes: number;
  modified: string;
  modifiedTs: number;
  triggers: string[];
  outputName?: string | null;
  hasThumbnail: boolean;
  thumbnailSource?: string | null;
  hasCustomCover: boolean;
  missing: boolean;
  favorite: boolean;
  lastUsed?: number | null;
}

const KNOWN_LORA_BASES = new Set(["anima", "sdxl", "illustrious", "noobai", "noobai_vpred", "sd1"]);

export function loraCompatStatus(baseModel: string, family?: string, loraAnimaLayout?: string, modelAnimaLayout?: string, modelSdxlVariant?: SdxlVariant): "ok" | "bad" | "none" {
  if (!KNOWN_LORA_BASES.has(baseModel) || !family) return "none";
  if (family === "anima") {
    if (baseModel !== "anima") return "bad";
    const lLayout = loraAnimaLayout === "anima29" ? "anima29" : "anima";
    const mLayout = modelAnimaLayout === "anima29" ? "anima29" : "anima";
    // 28-block LoRAs are auto-remapped to 40 blocks at generation time; native
    // 40-block LoRAs cannot be reliably downgraded onto 28-block models.
    return mLayout === "anima29" || lLayout === "anima" ? "ok" : "bad";
  }
  if (family === "sdxl") {
    const target: SdxlVariant = modelSdxlVariant ?? "sdxl";
    return baseModel === target ? "ok" : "bad";
  }
  return "none";
}

export interface LoraIndex {
  entries: LoraIndexEntry[];
  scannedAt: string;
  fromCache: boolean;
  roots: string[];
}

export interface CapabilitiesData {
  samplers?: string[];
  schedulers?: string[];
  loras?: LoraInfo[];
  upscalers?: UpscalerInfo[];
}

export interface ModelStatus {
  state?: string;
  recipe?: string | null;
  models?: Record<string, string>;
}

export interface CatalogResponse {
  files: { files?: ModelFileEntry[]; errors?: string[] };
  capabilities: CapabilitiesData;
  modelStatus: ModelStatus;
  detectorsReady: { face: boolean; hand: boolean };
  preprocessorsReady: { rmbg: boolean; depth: boolean; dir: string };
}

export interface LoraSelection { path: string; multiplier: number; enabled?: boolean }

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
  model?: string | null;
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

export interface DetailerModelsResponse { dir: string; models: DetailerModelInfo[] }

export interface TaesdModelInfo { id: string; name: string; file: string; installed: boolean }
export interface TaesdModelsResponse { dir: string; models: TaesdModelInfo[] }

export interface GenerationMeta extends PromptFields, ModelTarget, SamplingCore {
  width: number;
  height: number;
  baseWidth?: number | null;
  baseHeight?: number | null;
  steps: number;
  strength: number;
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

export interface GenerateRequest extends PromptFields, ModelTarget, SamplingCore {
  width: number;
  height: number;
  steps: number;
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

export interface RefineRequest extends PromptFields, ModelTarget, SamplingCore {
  filePath?: string | null;
  imageDataUrl?: string | null;
  faceFix: DetailerOptions | null;
  handFix: DetailerOptions | null;
  upscaler: string | null;
  upscaleTileSize: number | null;
  deleteSource?: boolean;
  skipIfUnchanged?: boolean;
  preview?: string | null;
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

export interface DetailerCropProgress extends DetailerCrop {
  active: boolean;
  filePath?: string | null;
  width: number;
  height: number;
}

export interface DetectDetailerCropsRequest {
  filePath?: string | null;
  imageDataUrl?: string | null;
  faceFix: DetailerOptions | null;
  handFix: DetailerOptions | null;
}

export interface DetectDetailerCropsResponse {
  filePath: string;
  width: number;
  height: number;
  crops: DetailerCrop[];
}

export interface RefineResponse { item: GalleryItem; facesFixed: number; handsFixed: number; upscaled: boolean }
export interface McpInfo { enabled: boolean; running: boolean; error?: string | null; url: string; snippet: string; tools: string[] }
export interface GalleryItem { id: string; filePath: string; fileName: string; createdAt: string; meta: GenerationMeta | null }

export interface PollJobResponse {
  raw: {
    id?: string;
    status?: "queued" | "loading" | "generating" | "completed" | "failed" | "cancelled";
    stage?: string;
    progress?: { completed?: number | null; total?: number | null; step?: number; steps?: number; percent?: number; stage?: string; pass?: number | null };
    preview?: { b64_json?: string; step?: number; total_steps?: number; pass?: number } | string | null;
    error?: { code?: string; message?: string } | null;
  };
  savedItems: GalleryItem[];
  saveErrors: string[];
}

export interface SmartModelOption {
  key: string;
  label: string;
  family: ModelFamilyGroup;
  animaLayout?: "anima" | "anima29";
  sdxlVariant?: SdxlVariant;
  recipeId: string;
  primarySlot: "model" | "diffusion_model";
  fileId: string;
  defaultSlots: Record<string, string>;
  componentSlotIds: ComponentSlotId[];
  defaults: { width: number; height: number; steps: number; cfgScale: number; samplingMethod: string; scheduler: string; clipSkip: number };
}

export function isModelSupported(m: Pick<SmartModelOption, "family">): boolean {
  return SUPPORTED_MODEL_FAMILIES.has(m.family);
}

export function modelGroupKeyOf(m: Pick<SmartModelOption, "family" | "animaLayout" | "sdxlVariant">): ModelGroupKey {
  if (!isModelSupported(m)) return "unsupported";
  if (m.family === "anima") return m.animaLayout === "anima29" ? "anima29" : "anima";
  if (m.family === "sdxl") return m.sdxlVariant ?? "sdxl";
  return m.family as ModelGroupKey;
}

function sdxlVariantOfModelFile(f: ModelFileEntry): SdxlVariant {
  const hay = `${f.name} ${f.id}`.toLowerCase();
  if (hay.includes("noobai")) {
    return hay.includes("vpred") || hay.includes("v-pred") || hay.includes("v_pred") ? "noobai_vpred" : "noobai";
  }
  if (hay.includes("illustrious") || hay.includes("ilxl")) return "illustrious";
  return "sdxl";
}

export interface ControlNetOption { id: string; label: string; isUnion: boolean; defaultType: string }

const CN_TYPE_RULES: [RegExp, string][] = [
  [/openpose|pose/, "openpose"], [/scribble|sketch/, "scribble"], [/repaint|inpaint/, "repaint"],
  [/canny|softedge|hed|mlsd/, "canny"], [/lineart/, "anime_lineart"], [/depth/, "depth"], [/normal/, "normal"], [/tile/, "tile"],
];

export function formatControlNetOption(f: ModelFileEntry): ControlNetOption {
  const parts = f.name.replace(/\\/g, "/").split("/").filter(Boolean);
  let label = (parts[parts.length - 1] ?? f.name).replace(/\.(safetensors|gguf|ckpt|pt|pth)$/i, "");
  if (/^diffusion_pytorch_model/i.test(label) && parts.length >= 2) label = parts[parts.length - 2];
  const hay = `${f.id} ${f.name}`.toLowerCase();
  const defaultType = CN_TYPE_RULES.find(([re]) => re.test(hay))?.[1] ?? "";
  return { id: f.id, label, isUnion: hay.includes("union") || hay.includes("promax"), defaultType };
}

function animaLayoutOfModelFile(f: ModelFileEntry): "anima" | "anima29" {
  if (f.anima_layout === "anima29") return "anima29";
  if (f.anima_layout === "anima") return "anima";
  const l = f.name.toLowerCase();
  return /(am29|anima[-_ ]?29|2[._]9b|29b)/.test(l) ? "anima29" : "anima";
}

export function buildSmartModels(catalog: CatalogResponse, archOverrides?: Record<string, string>) {
  const files = catalog.files?.files ?? [];
  const byCat = (c: string) => files.filter((f) => f.category === c);
  const checkpoints = byCat("checkpoints");
  const diffModels = byCat("diffusion_models");
  const vaes = byCat("vae");
  const seenTae = new Set<string>();
  const taes = files
    .filter((f) => !/_(decoder|encoder)\.pth$/i.test(f.name) && (f.category === "vae_approx" || (f.category === "vae" && /(^|[\\/_.-])tae(sd|f[12]|w|[_-]?wan|[_-]?qwen)/i.test(f.name))))
    .filter((f) => (seenTae.has(f.id) ? false : (seenTae.add(f.id), true)))
    .sort((a, b) => (/\.safetensors$/i.test(a.name) ? 0 : 1) - (/\.safetensors$/i.test(b.name) ? 0 : 1) || a.name.localeCompare(b.name));
  const textEncoders = files.filter((f) => f.category === "text_encoders" || f.category === "clip");
  const controlNets = byCat("controlnet").map(formatControlNetOption);
  const loras = catalog.capabilities?.loras ?? [];
  const upscalers = catalog.capabilities?.upscalers ?? [];

  const findRe = (list: ModelFileEntry[], pats: RegExp[]) => pats.map((p) => list.find((f) => p.test(f.name) || p.test(f.id))?.id).find(Boolean) ?? "";
  const canon = (s: string) => s.toLowerCase().replace(/[\s._-]+/g, "");
  const findCanon = (list: ModelFileEntry[], pats: string[]) => pats.map((p) => { const c = canon(p); return list.find((f) => canon(f.name).includes(c) || canon(f.id).includes(c))?.id; }).find(Boolean) ?? "";

  const animaLlm = findCanon(textEncoders, ["qwen_3_06b", "qwen3"]);
  const zimageLlm = findCanon(textEncoders, ["qwen_3_4b", "qwen3"]);
  const animaVae = findRe(vaes, [/qwen[_-]?image[_-]?vae/i, /wan[_-]?2\.?1[_-]?vae/i]);
  const qwen21Llm = findCanon(textEncoders, ["qwen3.5", "qwen_image_2.1", "qwen_2.5_vl", "qwen3vl", "qwen25"]);
  const qwen21Vae = findRe(vaes, [/qwen[_-]?image[_-]?2\.1[_-]?vae/i, /qwen[_-]?image[_-]?vae/i]);
  const clipL = findRe(textEncoders, [/clip[_-]?l/i]);
  const clipG = findRe(textEncoders, [/clip[_-]?g/i]);
  const t5xxl = findRe(textEncoders, [/t5xxl/i, /t5[-_]?v1/i, /umt5/i]);
  const fluxVae = findRe(vaes, [/(^|[\\/])ae\.(safetensors|sft)$/i, /flux[_-]?vae/i, /\bae\b/i]);
  const flux2DevLlm = findCanon(textEncoders, ["mistral", "qwen3"]);
  const flux2Klein4bLlm = findCanon(textEncoders, ["qwen_3_4b", "qwen3"]);
  const flux2Klein9bLlm = findCanon(textEncoders, ["qwen_3_8b", "qwen3"]);
  const flux2Vae = findRe(vaes, [/flux2/i, /(^|[\\/])ae\.(safetensors|sft)$/i]);
  const sd3Vae = findRe(vaes, [/sd3(\.?5)?/i]);
  const tae = {
    sdxl: findRe(taes, [/taesdxl/i]),
    sd1: findRe(taes, [/(^|[\\/_.-])taesd(?![x3])([._-]|$)/i]),
    sd3: findRe(taes, [/taesd3/i]),
    flux1: findRe(taes, [/taef1/i]),
    flux2: findRe(taes, [/taef2/i]),
    wan: findRe(taes, [/taew|tae[_-]?wan|tae[_-]?qwen/i]),
  };

  const models: SmartModelOption[] = [];
  const push = (
    f: ModelFileEntry, primarySlot: "model" | "diffusion_model", family: ModelFamilyGroup, recipeId: string,
    slotMap: Record<string, string>, componentSlotIds: ComponentSlotId[],
    defaults: SmartModelOption["defaults"], animaLayout?: "anima" | "anima29", sdxlVariant?: SdxlVariant,
  ) => {
    const defaultSlots: Record<string, string> = { [primarySlot]: f.id };
    for (const [k, v] of Object.entries(slotMap)) if (v) defaultSlots[k] = v;
    models.push({ key: f.id, label: f.name.replace(/\.(safetensors|gguf|ckpt)$/i, ""), family, ...(animaLayout ? { animaLayout } : {}), ...(sdxlVariant ? { sdxlVariant } : {}), recipeId, primarySlot, fileId: f.id, defaultSlots, componentSlotIds, defaults });
  };
  const D1024 = (steps: number, cfgScale: number, scheduler = "discrete") =>
    ({ width: 1024, height: 1024, steps, cfgScale, samplingMethod: "euler", scheduler, clipSkip: -1 });

  // Architecture resolution: explicit per-model override (Components
  // panel) wins, then the backend-detected safetensors header signature,
  // then filename heuristics (the loop fallbacks below).
  const KNOWN_ARCHES = new Set(["anima", "sdxl", "sd1", "qwen", "flux", "flux2", "sd3", "chroma", "zimage"]);
  const effArch = (f: ModelFileEntry): string | null => {
    const forced = archOverrides?.[f.id];
    if (forced && KNOWN_ARCHES.has(forced)) return forced;
    return f.arch && KNOWN_ARCHES.has(f.arch) ? f.arch : null;
  };
  const pushAnima = (f: ModelFileEntry) => {
    const turbo = f.name.toLowerCase().includes("turbo");
    push(f, "diffusion_model", "anima", "anima", { llm: animaLlm, vae: animaVae, tae: tae.wan }, ["llm", "vae", "tae"], { width: 832, height: 1216, steps: turbo ? 8 : 24, cfgScale: turbo ? 1.0 : 4.5, samplingMethod: "euler", scheduler: "discrete", clipSkip: -1 }, animaLayoutOfModelFile(f));
  };
  const pushQwen = (f: ModelFileEntry) => {
    const l = f.name.toLowerCase();
    const isTurbo = l.includes("turbo"), is21 = l.includes("2.1") || l.includes("2_1");
    const recipe = l.includes("edit") ? (l.includes("2511") ? "qwen-image-edit-2511" : l.includes("2509") ? "qwen-image-edit-2509" : "qwen-image-edit")
      : is21 ? (isTurbo ? "qwen-image-21-turbo" : "qwen-image-21") : "qwen-image";
    push(f, "diffusion_model", "qwen", recipe, { llm: qwen21Llm, vae: qwen21Vae, tae: tae.wan }, ["llm", "vae", "tae"], D1024(isTurbo ? 8 : 20, is21 || isTurbo ? 1.0 : 4.0));
  };
  const pushFlux2 = (f: ModelFileEntry) => {
    const l = f.name.toLowerCase();
    const klein = l.includes("klein"), base = l.includes("base");
    const llm = klein ? (l.includes("9b") ? flux2Klein9bLlm : flux2Klein4bLlm) : flux2DevLlm;
    const recipe = klein && l.includes("4b") ? (base ? "flux2-klein-base-4b" : "flux2-klein-4b")
      : klein && l.includes("9b") ? (base ? "flux2-klein-base-9b" : "flux2-klein-9b") : "flux2-dev";
    push(f, "diffusion_model", "flux", recipe, { llm, vae: flux2Vae, tae: tae.flux2 }, ["llm", "vae", "tae"], D1024(klein && !base ? 4 : 20, 1.0));
  };
  const pushFlux = (f: ModelFileEntry) => {
    const l = f.name.toLowerCase();
    const schnell = l.includes("schnell");
    const recipe = schnell ? "flux1-schnell" : l.includes("kontext") ? "flux1-kontext" : l.includes("fill") ? "flux1-fill" : l.includes("canny") ? "flux1-canny" : l.includes("depth") ? "flux1-depth" : "flux1-dev";
    push(f, "diffusion_model", "flux", recipe, { clip_l: clipL, t5xxl, vae: fluxVae, tae: tae.flux1 }, ["clip_l", "t5xxl", "vae", "tae"], D1024(schnell ? 4 : 20, 1.0));
  };
  const pushSd3Diffusion = (f: ModelFileEntry) => {
    push(f, "diffusion_model", "sd3", f.name.toLowerCase().includes("medium") ? "sd35-medium" : "sd35-large", { clip_l: clipL, clip_g: clipG, t5xxl, vae: sd3Vae, tae: tae.sd3 }, ["clip_l", "clip_g", "t5xxl", "vae", "tae"], D1024(24, 4.5));
  };
  const pushChroma = (f: ModelFileEntry) => {
    const rad = f.name.toLowerCase().includes("radiance");
    push(f, "diffusion_model", "chroma", rad ? "chroma-radiance" : "chroma", rad ? { t5xxl } : { t5xxl, vae: fluxVae, tae: tae.flux1 }, rad ? ["t5xxl"] : ["t5xxl", "vae", "tae"], D1024(24, 4.0, "beta"));
  };
  const pushZimage = (f: ModelFileEntry) => {
    const turbo = f.name.toLowerCase().includes("turbo");
    push(f, "diffusion_model", "zimage", turbo ? "z-image-turbo" : "z-image", { llm: zimageLlm, vae: fluxVae, tae: tae.flux1 }, ["llm", "vae", "tae"], D1024(turbo ? 8 : 24, turbo ? 1.0 : 4.0));
  };
  const pushSd3Checkpoint = (f: ModelFileEntry) => {
    const l = f.name.toLowerCase();
    const isSd35 = /sd3[._-]?5(?=$|[^0-9a-z])|stable[-_ ]?diffusion[-_ ]?3[._-]?5(?=$|[^0-9a-z])/i.test(l);
    push(f, "model", "sd3", isSd35 ? (l.includes("medium") ? "sd35-medium" : "sd35-large") : "sd3-medium", { tae: tae.sd3 }, ["vae", "tae"], D1024(24, 4.5));
  };
  const pushSd1 = (f: ModelFileEntry) => {
    push(f, "model", "sd1", f.name.toLowerCase().includes("inpaint") ? "sd1-inpainting" : "sd1-checkpoint", { tae: tae.sd1 }, ["vae", "tae"], { width: 512, height: 768, steps: 24, cfgScale: 7.0, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2 });
  };
  const pushSdxl = (f: ModelFileEntry) => {
    const l = f.name.toLowerCase();
    const turbo = l.includes("turbo");
    const recipe = l.includes("inpaint") ? "sdxl-inpainting" : turbo ? "sdxl-turbo" : "sdxl-checkpoint";
    push(f, "model", "sdxl", recipe, { tae: tae.sdxl }, ["vae", "tae"], { width: 832, height: 1216, steps: turbo ? 6 : 24, cfgScale: turbo ? 2.0 : 5.5, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2 }, undefined, sdxlVariantOfModelFile(f));
  };

  for (const f of diffModels) {
    const l = f.name.toLowerCase();
    const eff = effArch(f);
    if (eff === "sdxl") { pushSdxl(f); continue; }
    if (eff === "sd1") { pushSd1(f); continue; }
    if (eff === "anima") { pushAnima(f); continue; }
    if (eff === "qwen") { pushQwen(f); continue; }
    if (eff === "flux2") { pushFlux2(f); continue; }
    if (eff === "flux") { pushFlux(f); continue; }
    if (eff === "sd3") { pushSd3Diffusion(f); continue; }
    if (eff === "chroma") { pushChroma(f); continue; }
    if (eff === "zimage") { pushZimage(f); continue; }
    if (l.includes("qwen")) {
      const isTurbo = l.includes("turbo"), is21 = l.includes("2.1") || l.includes("2_1");
      const recipe = l.includes("edit") ? (l.includes("2511") ? "qwen-image-edit-2511" : l.includes("2509") ? "qwen-image-edit-2509" : "qwen-image-edit")
        : is21 ? (isTurbo ? "qwen-image-21-turbo" : "qwen-image-21") : "qwen-image";
      push(f, "diffusion_model", "qwen", recipe, { llm: qwen21Llm, vae: qwen21Vae, tae: tae.wan }, ["llm", "vae", "tae"], D1024(isTurbo ? 8 : 20, is21 || isTurbo ? 1.0 : 4.0));
    } else if (/flux[-_. ]?2/i.test(l)) {
      const klein = l.includes("klein"), base = l.includes("base");
      const llm = klein ? (l.includes("9b") ? flux2Klein9bLlm : flux2Klein4bLlm) : flux2DevLlm;
      const recipe = klein && l.includes("4b") ? (base ? "flux2-klein-base-4b" : "flux2-klein-4b")
        : klein && l.includes("9b") ? (base ? "flux2-klein-base-9b" : "flux2-klein-9b") : "flux2-dev";
      push(f, "diffusion_model", "flux", recipe, { llm, vae: flux2Vae, tae: tae.flux2 }, ["llm", "vae", "tae"], D1024(klein && !base ? 4 : 20, 1.0));
    } else if (l.includes("flux")) {
      const schnell = l.includes("schnell");
      const recipe = schnell ? "flux1-schnell" : l.includes("kontext") ? "flux1-kontext" : l.includes("fill") ? "flux1-fill" : l.includes("canny") ? "flux1-canny" : l.includes("depth") ? "flux1-depth" : "flux1-dev";
      push(f, "diffusion_model", "flux", recipe, { clip_l: clipL, t5xxl, vae: fluxVae, tae: tae.flux1 }, ["clip_l", "t5xxl", "vae", "tae"], D1024(schnell ? 4 : 20, 1.0));
    } else if (/sd3[._]?5|stable[-_ ]?diffusion[-_ ]?3[._]?5/i.test(l)) {
      push(f, "diffusion_model", "sd3", l.includes("medium") ? "sd35-medium" : "sd35-large", { clip_l: clipL, clip_g: clipG, t5xxl, vae: sd3Vae, tae: tae.sd3 }, ["clip_l", "clip_g", "t5xxl", "vae", "tae"], D1024(24, 4.5));
    } else if (l.includes("chroma")) {
      const rad = l.includes("radiance");
      push(f, "diffusion_model", "chroma", rad ? "chroma-radiance" : "chroma", rad ? { t5xxl } : { t5xxl, vae: fluxVae, tae: tae.flux1 }, rad ? ["t5xxl"] : ["t5xxl", "vae", "tae"], D1024(24, 4.0, "beta"));
    } else if (/z[-_]?image/i.test(l)) {
      const turbo = l.includes("turbo");
      push(f, "diffusion_model", "zimage", turbo ? "z-image-turbo" : "z-image", { llm: zimageLlm, vae: fluxVae, tae: tae.flux1 }, ["llm", "vae", "tae"], D1024(turbo ? 8 : 24, turbo ? 1.0 : 4.0));
    } else {
      pushAnima(f);
    }
  }

  for (const f of checkpoints) {
    const l = f.name.toLowerCase();
    const eff = effArch(f);
    if (eff === "anima") { pushAnima(f); continue; }
    if (eff === "qwen") { pushQwen(f); continue; }
    if (eff === "flux2") { pushFlux2(f); continue; }
    if (eff === "flux") { pushFlux(f); continue; }
    if (eff === "chroma") { pushChroma(f); continue; }
    if (eff === "zimage") { pushZimage(f); continue; }
    if (eff === "sd3") { pushSd3Checkpoint(f); continue; }
    if (eff === "sd1") { pushSd1(f); continue; }
    if (eff === "sdxl") { pushSdxl(f); continue; }
    const isSd35 = /sd3[._-]?5(?=$|[^0-9a-z])|stable[-_ ]?diffusion[-_ ]?3[._-]?5(?=$|[^0-9a-z])/i.test(l);
    const isSd3 = /sd3([._-]|\b)|sd3[_-]?medium/i.test(l) && !isSd35;
    const isSd1 = /sd1[._]?5|v1[-_]?5|anything[-_]?v?[345]|counterfeit|dreamshaper[-_]?v?8/i.test(l);
    if (isSd35 || isSd3) {
      push(f, "model", "sd3", isSd35 ? (l.includes("medium") ? "sd35-medium" : "sd35-large") : "sd3-medium", { tae: tae.sd3 }, ["vae", "tae"], D1024(24, 4.5));
    } else if (isSd1) {
      push(f, "model", "sd1", l.includes("inpaint") ? "sd1-inpainting" : "sd1-checkpoint", { tae: tae.sd1 }, ["vae", "tae"], { width: 512, height: 768, steps: 24, cfgScale: 7.0, samplingMethod: "euler_a", scheduler: "karras", clipSkip: 2 });
    } else {
      pushSdxl(f);
    }
  }

  return { models, vaes, taes, textEncoders, controlNets, loras, upscalers };
}
