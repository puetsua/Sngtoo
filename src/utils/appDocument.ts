import type { TranslationDict } from "../i18n";
import type { DraftSourceMode } from "../components/DraftStudioCanvas";
import type { OutpaintPadding } from "../components/InpaintCanvas";
import type { ControlPreprocessor } from "./imagePreprocess";
import { getModelPromptExample } from "./modelPromptExamples";
import { clonePromptLayers, createPromptLayer, mergePromptLayers, normalizeJoiner, normalizePromptLayers } from "./promptLayers";
import type {
  CircularMode, DetailerOptions, FileStamp, GenerateRequest, HiresOptions, LoraInfo, LoraSelection,
  ModelGroupKey, PromptLayer, PromptLayerJoiner, SmartModelOption, SngtooDocument,
} from "../types";

export type PostProcessStage = "faces" | "hands" | "faces_hands";
export type WorkspaceMode = "create" | "img2img" | "inpaint" | "gallery";
export type CreateTab = "prompt" | "params" | "enhance";

export interface MetaBarInfo {
  modelLabel: string; width: number; height: number; steps: number; cfgScale: number;
  samplingMethod: string; seed: number; hiresScale: number | null; facesFixed: number;
  faceOn: boolean; handsFixed: number; handOn: boolean; vaeTiling: boolean;
  circularMode: string | null; controlType: string | null; upscaledWith: string | null;
}

export interface QueuedGeneration {
  id: string;
  req: GenerateRequest;
  detailer: { faceFix: DetailerOptions; handFix: DetailerOptions } | null;
  inpaintOrigin?: { tabId: string; baseSrc: string | null } | null;
}

export interface EditorSnapshot {
  selectedModelKey: string; slotOverrides: Record<string, string>;
  prompt: string; negativePrompt: string; positiveLayers: PromptLayer[]; negativeLayers: PromptLayer[];
  layerJoiner: PromptLayerJoiner; width: number; height: number; steps: number; cfgScale: number;
  samplingMethod: string; scheduler: string; clipSkip: number; seed: number;
  previewMode: string; hires: HiresOptions; faceFix: DetailerOptions; handFix: DetailerOptions;
  selectedLoras: LoraSelection[]; vaeTiling: boolean; circularMode: CircularMode;
  strength: number; useInitImage: boolean; controlEnabled: boolean; controlNetId: string;
  controlType: string; controlStrength: number; controlPreprocessor: ControlPreprocessor;
  cannyLow: number; cannyHigh: number; inpaintStrength: number; inpaintInvertMask: boolean; inpaintMaskFeather: number;
}

export interface TabHistory { past: EditorSnapshot[]; present: EditorSnapshot; presentKey: string; future: EditorSnapshot[] }
export interface TabCursorState { start: number; end: number; scrollTop: number; focused: boolean }

export interface TabAttachments {
  draftSourceMode: DraftSourceMode; uploadedDraftUrl: string | null; draftCanvasDataUrl: string | null;
  sketchDataUrl: string | null; controlUseSeparate: boolean; separateControlUrl: string | null;
  processedControlUrl: string | null; refImages: string[]; inpaintBaseSrc: string | null;
  inpaintBaseDataUrl: string | null; inpaintMaskDataUrl: string | null;
  inpaintStrokesCanvas: HTMLCanvasElement | null; inpaintPadding: OutpaintPadding;
  inpaintHasExpansion: boolean; inpaintExportDims: { w: number; h: number } | null;
}

export type PersistedAttachments = Omit<TabAttachments, "inpaintStrokesCanvas">;

export interface DocumentTab {
  id: string; path: string | null; fileName: string | null; savedKey: string | null;
  history: TabHistory | null; currentKey: string | null; mode: WorkspaceMode; createTab: CreateTab;
  sidebarScrollTop: number; promptCursor: TabCursorState | null; negativeCursor: TabCursorState | null;
  attachments: TabAttachments; fileStamp: FileStamp | null;
}

export interface DocumentTabMeta { id: string; path: string | null; fileName: string | null; dirty: boolean; canUndo: boolean; canRedo: boolean }
export interface ClosedTabEntry { path: string | null; fileName: string | null; mode: WorkspaceMode; createTab: CreateTab; dirty: boolean; draft?: EditorSnapshot; attachments?: PersistedAttachments }
export interface PersistedSessionTab { path: string | null; fileName?: string | null; mode: WorkspaceMode; createTab?: CreateTab; dirty?: boolean; draft?: EditorSnapshot; attachments?: PersistedAttachments }
export interface PersistedSession { version: 1; tabs: PersistedSessionTab[]; activeIndex: number }

export const MAX_EDITOR_HISTORY = 100;
export const HISTORY_DEBOUNCE_MS = 350;
export const MAX_RECENT_FILES = 6;
export const RESTORED_DIRTY_KEY = "__restored_dirty__";
export const MAX_CLOSED_TABS = 20;
const MAX_ATT_CHARS = 16_000_000;
export const DEFAULT_NEG_PROMPT = getModelPromptExample().negativePrompt;

export const CONTROL_TYPES = [
  { id: "openpose", label: "OpenPose" }, { id: "scribble", label: "Scribble" },
  { id: "canny", label: "Canny" }, { id: "anime_lineart", label: "Anime Lineart" },
  { id: "depth", label: "Depth" }, { id: "normal", label: "Normal" },
  { id: "tile", label: "Tile (ProMax)" }, { id: "repaint", label: "Repaint (ProMax)" },
];

export const SIZE_PRESETS = [
  { label: "1:2", sub: "704×1408", w: 704, h: 1408 },
  { label: "9:16", sub: "768×1344", w: 768, h: 1344 },
  { label: "2:3", sub: "832×1216", w: 832, h: 1216 },
  { label: "3:4", sub: "896×1152", w: 896, h: 1152 },
  { label: "1:1", sub: "1024×1024", w: 1024, h: 1024 },
];

export const DEFAULT_SAMPLERS = ["euler", "euler_a", "dpm++2m", "dpm++2m_sde", "dpm++2s_a", "er_sde", "res_multistep", "lcm"];
export const DEFAULT_SCHEDULERS = ["discrete", "karras", "normal", "exponential", "sgm_uniform", "simple", "beta", "ays"];
export const DEFAULT_FACE_FIX: DetailerOptions = { enabled: false, confidence: 0.35, denoisingStrength: 0.38, steps: 16, padding: 1.55, cropSize: 768, maxDetections: 3, promptOverride: "" };
export const DEFAULT_HAND_FIX: DetailerOptions = { enabled: false, confidence: 0.3, denoisingStrength: 0.42, steps: 18, padding: 1.75, cropSize: 768, maxDetections: 4, promptOverride: "" };

export const MODEL_FAMILY_ORDER: { key: ModelGroupKey; label: string }[] = [
  { key: "anima", label: "Anima 1.0" }, { key: "anima29", label: "Anima 2.9B" },
  { key: "sdxl", label: "SDXL" },
  { key: "flux", label: "FLUX" }, { key: "qwen", label: "Qwen-Image" },
  { key: "chroma", label: "Chroma" }, { key: "zimage", label: "Z-Image" },
  { key: "unsupported", label: "Unsupported" },
];

const ACRONYMS: Record<string, string> = { vae: "VAE", tae: "TAESD", taesd: "TAESD", lora: "LoRA", clip: "CLIP", ai: "AI", mcp: "MCP", yolo: "YOLO" };
export const formatStatusStage = (raw: string) =>
  raw.replace(/[_]+/g, " ").trim().split(/\s+/).filter(Boolean).map((w) => ACRONYMS[w.toLowerCase()] ?? w[0].toUpperCase() + w.slice(1)).join(" ");

export const formatPostProcessStage = (s: PostProcessStage, t: TranslationDict) =>
  s === "faces_hands" ? t.refiningFacesHands : s === "faces" ? t.refiningFaces : t.refiningHands;

export function formatJobStage(raw: string, pass: number, t: TranslationDict): string {
  const k = raw.replace(/_/g, " ").trim().toLowerCase();
  if (k === "sampling") return pass >= 2 ? t.hiresFix : t.stageSampling;
  const map: Record<string, string> = {
    submitting: t.stageSubmitting, preparing: t.stagePreparing, "vae decode": t.stageVaeDecode, tiling: t.stageVaeDecode,
    "vae encode": t.stageVaeEncode, encoding: t.stageEncoding, loading: t.stageLoading, queued: t.stageQueued, waiting: t.stageQueued, cancelling: t.stageCancelling,
  };
  return map[k] ?? formatStatusStage(raw);
}

export function formatMcpStage(raw: string, t: TranslationDict): string {
  const k = raw.replace(/_/g, " ").trim().toLowerCase();
  const map: Record<string, string> = {
    queued: t.stageQueued, starting: t.stagePreparing, sampling: t.stageSampling,
    "refining faces": t.refiningFaces, "refining hands": t.refiningHands, refining: t.refining,
  };
  return map[k] ?? formatStatusStage(raw);
}

export const toPngDataUrl = (s: string) => (s.startsWith("data:") ? s : `data:image/png;base64,${s}`);
export const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
export const isWorkspaceMode = (v: unknown): v is WorkspaceMode => v === "create" || v === "img2img" || v === "inpaint" || v === "gallery";
/** Accepts saved values, mapping the retired "refine" workspace onto Inpaint (auto-detect). */
export const normalizeWorkspaceMode = (v: unknown): WorkspaceMode | null => (v === "refine" ? "inpaint" : isWorkspaceMode(v) ? v : null);
export const isCreateTab = (v: unknown): v is CreateTab => v === "prompt" || v === "params" || v === "enhance";
export const normalizePreviewMode = (v: unknown, fb: string) => (v === "none" || v === "proj" || v === "tae" || v === "vae" ? v : fb);
export const normalizeFilePath = (p: string) => { const n = p.replace(/\\/g, "/"); return /^[a-zA-Z]:\//.test(n) ? n.toLowerCase() : n; };
export const fileNameFromPath = (p: string) => p.split(/[\\/]/).pop() || p;
export function parentDirFromPath(p: string): string | null {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i <= 0 ? null : i === 2 && p[1] === ":" ? p.slice(0, 3) : p.slice(0, i);
}

export const clampInt = (v: unknown, fb: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fb;
export const clampDim = (v: unknown, fb: number) =>
  Math.min(2048, Math.max(256, Math.round(clampInt(v, fb, 256, 2048) / 64) * 64));
export const finiteOr = (v: unknown, fb: number) => (typeof v === "number" && Number.isFinite(v) ? v : fb);

let nextTabSeq = 1;
export const createDefaultAttachments = (): TabAttachments => ({
  draftSourceMode: "image", uploadedDraftUrl: null, draftCanvasDataUrl: null, sketchDataUrl: null,
  controlUseSeparate: false, separateControlUrl: null, processedControlUrl: null, refImages: [],
  inpaintBaseSrc: null, inpaintBaseDataUrl: null, inpaintMaskDataUrl: null, inpaintStrokesCanvas: null,
  inpaintPadding: { top: 0, bottom: 0, left: 0, right: 0 }, inpaintHasExpansion: false, inpaintExportDims: null,
});

export const cloneAttachments = (a: TabAttachments): TabAttachments => ({
  ...a, refImages: [...a.refImages], inpaintPadding: { ...a.inpaintPadding },
  inpaintExportDims: a.inpaintExportDims ? { ...a.inpaintExportDims } : null,
});

const STR_ATT_KEYS = ["uploadedDraftUrl", "draftCanvasDataUrl", "sketchDataUrl", "separateControlUrl", "processedControlUrl", "inpaintBaseSrc", "inpaintBaseDataUrl", "inpaintMaskDataUrl"] as const;
const capStr = (v: unknown) => (typeof v === "string" && v.length <= MAX_ATT_CHARS ? v : null);

export function toPersistedAttachments(att: TabAttachments): PersistedAttachments {
  const { inpaintStrokesCanvas: _, ...rest } = att;
  const out: Record<string, unknown> = { ...rest, refImages: att.refImages.filter((v) => v.length <= MAX_ATT_CHARS).slice(0, 8), inpaintPadding: { ...att.inpaintPadding }, inpaintExportDims: att.inpaintExportDims ? { ...att.inpaintExportDims } : null };
  for (const k of STR_ATT_KEYS) out[k] = capStr(att[k]);
  return out as unknown as PersistedAttachments;
}

export function fromPersistedAttachments(p: PersistedAttachments | undefined | null): TabAttachments {
  const out = createDefaultAttachments();
  if (!p || typeof p !== "object") return out;
  out.draftSourceMode = p.draftSourceMode === "sketch" || p.draftSourceMode === "openpose" ? p.draftSourceMode : "image";
  for (const k of STR_ATT_KEYS) out[k] = capStr(p[k]);
  if (out.inpaintBaseDataUrl && !out.inpaintBaseDataUrl.startsWith("data:")) out.inpaintBaseDataUrl = null;
  out.controlUseSeparate = Boolean(p.controlUseSeparate);
  out.refImages = Array.isArray(p.refImages) ? p.refImages.filter((v): v is string => typeof v === "string" && v.length <= MAX_ATT_CHARS).slice(0, 8) : [];
  out.inpaintPadding = { top: finiteOr(p.inpaintPadding?.top, 0), bottom: finiteOr(p.inpaintPadding?.bottom, 0), left: finiteOr(p.inpaintPadding?.left, 0), right: finiteOr(p.inpaintPadding?.right, 0) };
  out.inpaintHasExpansion = Boolean(p.inpaintHasExpansion);
  out.inpaintExportDims = p.inpaintExportDims ? { w: finiteOr(p.inpaintExportDims.w, 0), h: finiteOr(p.inpaintExportDims.h, 0) } : null;
  return out;
}

export function createDocumentTab(init: Partial<DocumentTab> = {}): DocumentTab {
  const history = init.history ?? null;
  return {
    id: init.id ?? `tab-${Date.now()}-${nextTabSeq++}`, path: init.path ?? null, fileName: init.fileName ?? null,
    savedKey: init.savedKey ?? null, history, currentKey: init.currentKey ?? history?.presentKey ?? null,
    mode: init.mode ?? "create", createTab: init.createTab ?? "prompt", sidebarScrollTop: init.sidebarScrollTop ?? 0,
    promptCursor: init.promptCursor ?? null, negativeCursor: init.negativeCursor ?? null,
    attachments: init.attachments ? cloneAttachments(init.attachments) : createDefaultAttachments(),
    fileStamp: init.fileStamp ?? null,
  };
}

export function parsePersistedSession(parsed: unknown): PersistedSession | null {
  if (!isPlainObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tabs) || !parsed.tabs.length) return null;
  const tabs: PersistedSessionTab[] = [];
  for (const item of parsed.tabs) {
    if (!isPlainObject(item)) continue;
    const path = typeof item.path === "string" && item.path ? item.path : null;
    const draft = isPlainObject(item.draft) ? (item.draft as unknown as EditorSnapshot) : undefined;
    if (!path && !draft) continue;
    tabs.push({
      path, fileName: typeof item.fileName === "string" ? item.fileName : null,
      mode: normalizeWorkspaceMode(item.mode) ?? "create", createTab: isCreateTab(item.createTab) ? item.createTab : "prompt",
      dirty: Boolean(item.dirty), draft, attachments: isPlainObject(item.attachments) ? (item.attachments as unknown as PersistedAttachments) : undefined,
    });
  }
  if (!tabs.length) return null;
  return { version: 1, tabs, activeIndex: Math.max(0, Math.floor(finiteOr(parsed.activeIndex, 0))) };
}

export const cloneSnapshot = (s: EditorSnapshot): EditorSnapshot => ({
  ...s, slotOverrides: { ...s.slotOverrides }, positiveLayers: clonePromptLayers(s.positiveLayers),
  negativeLayers: clonePromptLayers(s.negativeLayers), hires: { ...s.hires }, faceFix: { ...s.faceFix },
  handFix: { ...s.handFix }, selectedLoras: s.selectedLoras.map((l) => ({ ...l })),
});

export function makeTabHistory(snap: EditorSnapshot): TabHistory {
  const present = cloneSnapshot(snap);
  return { past: [], present, presentKey: JSON.stringify(present), future: [] };
}

export const captureCursorState = (el: HTMLTextAreaElement | null): TabCursorState | null =>
  el ? { start: el.selectionStart, end: el.selectionEnd, scrollTop: el.scrollTop, focused: document.activeElement === el } : null;

export function restoreCursorState(el: HTMLTextAreaElement | null, state: TabCursorState | null) {
  if (!el || !state) return;
  try { el.setSelectionRange(state.start, state.end); } catch { /* ignore */ }
  el.scrollTop = state.scrollTop;
  if (state.focused) el.focus({ preventScroll: true });
}

export function snapshotToSngtooDocument(snap: EditorSnapshot, docMode: WorkspaceMode, models: SmartModelOption[]): SngtooDocument {
  const model = models.find((m) => m.key === snap.selectedModelKey);
  return {
    format: "sngtoo", version: 1, savedAt: new Date().toISOString(), mode: docMode === "gallery" ? "create" : docMode,
    modelName: model?.label ?? "", modelKey: snap.selectedModelKey, family: model?.family ?? "any",
    slotOverrides: { ...snap.slotOverrides }, prompt: snap.prompt, negativePrompt: snap.negativePrompt,
    promptLayers: clonePromptLayers(snap.positiveLayers), negativePromptLayers: clonePromptLayers(snap.negativeLayers),
    promptLayerJoiner: snap.layerJoiner, width: snap.width, height: snap.height, steps: snap.steps,
    cfgScale: snap.cfgScale, samplingMethod: snap.samplingMethod, scheduler: snap.scheduler, clipSkip: snap.clipSkip,
    seed: snap.seed, previewMode: snap.previewMode, hires: { ...snap.hires },
    faceFix: { ...snap.faceFix }, handFix: { ...snap.handFix }, loras: snap.selectedLoras.map((l) => ({ ...l })),
    vaeTiling: snap.vaeTiling, circularMode: snap.circularMode, img2imgStrength: snap.strength,
    useInitImage: snap.useInitImage, controlEnabled: snap.controlEnabled, controlNetId: snap.controlNetId,
    controlType: snap.controlType, controlStrength: snap.controlStrength, controlPreprocessor: snap.controlPreprocessor,
    cannyLow: snap.cannyLow, cannyHigh: snap.cannyHigh, inpaintStrength: snap.inpaintStrength,
    inpaintInvertMask: snap.inpaintInvertMask, inpaintMaskFeather: snap.inpaintMaskFeather,
  };
}

export function makeBlankSnapshot(cur: EditorSnapshot, models: SmartModelOption[], vaeTiling: boolean, t: TranslationDict): EditorSnapshot {
  const m = models.find((x) => x.key === cur.selectedModelKey) ?? models[0];
  const defaultNeg = getModelPromptExample(m?.family).negativePrompt;
  return {
    ...cloneSnapshot(cur), selectedModelKey: m?.key ?? cur.selectedModelKey, slotOverrides: {}, prompt: "",
    negativePrompt: defaultNeg, positiveLayers: [createPromptLayer(t.promptLayersPositiveDefault, "")],
    negativeLayers: [createPromptLayer(t.promptLayersNegativeDefault, defaultNeg)], layerJoiner: "comma",
    width: 832, height: 1216, steps: cur.steps, cfgScale: cur.cfgScale,
    samplingMethod: cur.samplingMethod, scheduler: cur.scheduler,
    clipSkip: cur.clipSkip, seed: -1,
    hires: { ...cur.hires, enabled: false, scale: 1.5, steps: 14, denoisingStrength: 0.45 },
    faceFix: { ...cur.faceFix, enabled: false, promptOverride: "" },
    handFix: { ...cur.handFix, enabled: false, promptOverride: "" },
    selectedLoras: [], vaeTiling, circularMode: "none", strength: 0.65, useInitImage: true,
    controlEnabled: false, controlStrength: 0.85, controlPreprocessor: "none",
    inpaintStrength: 0.75, inpaintInvertMask: false, inpaintMaskFeather: 8,
  };
}

export function documentToSnapshot(
  d: Partial<SngtooDocument> & Record<string, unknown>,
  cur: EditorSnapshot,
  models: SmartModelOption[],
  catalogLoras: LoraInfo[],
  fallbackMode: WorkspaceMode,
  t: TranslationDict,
): { snapshot: EditorSnapshot; docMode: WorkspaceMode; modelMissingName: string | null } {
  let resolvedModelKey = cur.selectedModelKey, matched = false, modelMissingName: string | null = null;
  if (typeof d.modelKey === "string" && d.modelKey) {
    const exact = models.find((m) => m.key === d.modelKey);
    if (exact) { resolvedModelKey = exact.key; matched = true; }
  }
  if (!matched && typeof d.modelName === "string" && d.modelName.trim()) {
    const hint = d.modelName.trim().toLowerCase();
    const hit = models.find((m) => m.label.toLowerCase() === hint) ?? models.find((m) => `${m.label} ${m.fileId} ${m.key}`.toLowerCase().includes(hint));
    if (hit) resolvedModelKey = hit.key; else if (models.length) modelMissingName = d.modelName.trim();
  }
  const resolvedLoras: LoraSelection[] = (Array.isArray(d.loras) ? d.loras : [])
    .filter((l): l is LoraSelection => isPlainObject(l) && typeof l.path === "string" && l.path.trim().length > 0 && typeof l.multiplier === "number")
    .map((l) => {
      const norm = l.path.trim().replace(/\\/g, "/").toLowerCase();
      const hit = catalogLoras.find((c) => {
        const p = (c.path || "").replace(/\\/g, "/").toLowerCase(), dp = (c.display_path || "").replace(/\\/g, "/").toLowerCase();
        return p === norm || dp === norm || p.endsWith(norm) || dp.endsWith(norm);
      });
      return { path: hit?.path ?? l.path.trim(), multiplier: l.multiplier, enabled: l.enabled !== false };
    });

  const mergeOpt = <T extends { enabled: boolean }>(raw: unknown, flag: unknown, base: T): T =>
    isPlainObject(raw) ? { ...base, ...(raw as Partial<T>) } : { ...base, enabled: typeof flag === "boolean" ? flag : base.enabled };
  const unnamed = (n: number) => `${t.promptLayersNewName} ${n}`;
  const posLayers = normalizePromptLayers(d.promptLayers, typeof d.prompt === "string" ? d.prompt : "", t.promptLayersPositiveDefault, unnamed);
  const negLayers = normalizePromptLayers(d.negativePromptLayers, typeof d.negativePrompt === "string" ? d.negativePrompt : cur.negativePrompt, t.promptLayersNegativeDefault, unnamed);
  const joiner = normalizeJoiner(d.promptLayerJoiner);
  const strOr = (v: unknown, fb: string) => (typeof v === "string" && v ? v : fb);
  const boolOr = (v: unknown, fb: boolean) => (typeof v === "boolean" ? v : fb);

  const snapshot: EditorSnapshot = {
    selectedModelKey: resolvedModelKey,
    slotOverrides: isPlainObject(d.slotOverrides) ? Object.fromEntries(Object.entries(d.slotOverrides).filter((e): e is [string, string] => typeof e[1] === "string")) : {},
    prompt: mergePromptLayers(posLayers, joiner, false), negativePrompt: mergePromptLayers(negLayers, joiner, false),
    positiveLayers: posLayers, negativeLayers: negLayers, layerJoiner: joiner,
    width: clampDim(d.width, cur.width), height: clampDim(d.height, cur.height),
    steps: clampInt(d.steps, cur.steps, 1, 100), cfgScale: finiteOr(d.cfgScale, cur.cfgScale),
    samplingMethod: strOr(d.samplingMethod, cur.samplingMethod), scheduler: strOr(d.scheduler, cur.scheduler),
    clipSkip: clampInt(d.clipSkip, cur.clipSkip, -1, 4), seed: typeof d.seed === "number" && Number.isFinite(d.seed) ? Math.round(d.seed) : -1,
    previewMode: normalizePreviewMode(d.previewMode, cur.previewMode),
    hires: mergeOpt(d.hires, d.hiresEnabled, cur.hires),
    faceFix: mergeOpt(d.faceFix, d.faceFixEnabled, cur.faceFix),
    handFix: mergeOpt(d.handFix, d.handFixEnabled, cur.handFix),
    selectedLoras: resolvedLoras, vaeTiling: boolOr(d.vaeTiling, cur.vaeTiling),
    circularMode: d.circularMode === "none" || d.circularMode === "both" || d.circularMode === "x" || d.circularMode === "y" ? d.circularMode : cur.circularMode,
    strength: finiteOr(d.img2imgStrength, cur.strength), useInitImage: boolOr(d.useInitImage, cur.useInitImage),
    controlEnabled: boolOr(d.controlEnabled, cur.controlEnabled), controlNetId: strOr(d.controlNetId, cur.controlNetId),
    controlType: strOr(d.controlType, cur.controlType), controlStrength: finiteOr(d.controlStrength, cur.controlStrength),
    controlPreprocessor: d.controlPreprocessor === "none" || d.controlPreprocessor === "canny" || d.controlPreprocessor === "invert_lineart" || d.controlPreprocessor === "scribble" || d.controlPreprocessor === "depth" ? d.controlPreprocessor : cur.controlPreprocessor,
    cannyLow: clampInt(d.cannyLow, cur.cannyLow, 0, 255), cannyHigh: clampInt(d.cannyHigh, cur.cannyHigh, 0, 255),
    inpaintStrength: finiteOr(d.inpaintStrength, cur.inpaintStrength), inpaintInvertMask: boolOr(d.inpaintInvertMask, cur.inpaintInvertMask),
    inpaintMaskFeather: finiteOr(d.inpaintMaskFeather, cur.inpaintMaskFeather),
  };
  const docMode: WorkspaceMode = (normalizeWorkspaceMode(d.mode) !== "gallery" ? normalizeWorkspaceMode(d.mode) : null) ?? (fallbackMode === "gallery" ? "create" : fallbackMode);
  return { snapshot, docMode, modelMissingName };
}
