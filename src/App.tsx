import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  AlertTriangle, ArrowLeftRight, Bot, Check, ChevronDown, ChevronRight, ChevronUp, Copy, Dices, Download,
  Eye, EyeOff, ExternalLink, FileText, FolderOpen, Grid2x2, Image as ImageIcon, ImagePlus,
  Images, Info, Layers, ListOrdered, Loader2, Maximize2, Minus, Network, Paintbrush, Plug,
  Plus, Power, RefreshCw, ScanSearch, Search, SlidersHorizontal, Sparkles, Square, Upload, Wand2, X,
} from "lucide-react";
import { api, galleryItemSrc, sameAssetFile } from "./api";
import { applyUiScale } from "./utils/uiScale";
import { stripPromptComments } from "./utils/promptComments";
import { clonePromptLayers, createPromptLayer, mergePromptLayers, resolveDetailerPrompt } from "./utils/promptLayers";
import { PromptLayersEditor } from "./components/PromptLayersEditor";
import { DetailerFixCard } from "./components/DetailerFixCard";
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from "./components/ContextMenu";
import { DraftStudioCanvas, type DraftSourceMode } from "./components/DraftStudioCanvas";
import { InpaintCanvas, type InpaintExportPayload, type OutpaintPadding } from "./components/InpaintCanvas";
import { AutoInpaintStage } from "./components/AutoInpaintStage";
import { GalleryMasonry } from "./components/GalleryMasonry";
import { ImageLightbox } from "./components/ImageLightbox";
import { InterrogateModal, type InterrogateApplyMode, type InterrogateSource } from "./components/InterrogateModal";
import { McpModal } from "./components/McpModal";
import { Switch } from "./components/Switch";
import { DraftNumberInput, EditableNumber, FieldTitle, ModalShell, SliderField, Tooltip } from "./components/ui";
import { bboxFalloffEdges, CROP_GLOW_FACE, CROP_GLOW_HAND, readImageFile } from "./utils/canvasUtils";
import { LoraBrowser } from "./components/LoraBrowser";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { fetchCivitaiInfo } from "./utils/civitai";
import { SettingsModal, type SettingsTab, type UpdateStatus, type UpdateSummary } from "./components/SettingsModal";
import { getDict, normalizeLang, type LanguageCode } from "./i18n";
import { preprocessControlImage, prepareImageDataUrl, type ControlPreprocessor } from "./utils/imagePreprocess";
import { getModelPromptExample } from "./utils/modelPromptExamples";
import { applyLorasAction, applyParamsAction, applyPromptAction, buildWorkspaceState, type WorkspaceContext } from "./utils/mcpWorkspace";
import {
  buildSmartModels, isAnimaRemap, isModelSupported, loraCompatStatus, modelGroupKeyOf, type AppConfig, type CatalogResponse, type CircularMode, type ComponentSlotId,
  type ModelGroupKey,
  type DetailerCropProgress, type DetailerModelsResponse, type DetailerOptions, type DetectDetailerCropsResponse,
  type FileStamp, type GalleryItem, type GenerationMeta, type HiresOptions, type LoraIndexEntry, type LoraSelection, type ModelStatus,
  type PreprocessorsStatus, type PromptLayer, type PromptLayerJoiner, type ServerStatus, type SmartModelOption, type SngtooDocument, type UiPrefsPatch,
} from "./types";
import {
  captureCursorState, clampDim, clampInt, cloneAttachments, cloneSnapshot, CONTROL_TYPES,
  createDefaultAttachments, createDocumentTab, DEFAULT_FACE_FIX, DEFAULT_HAND_FIX, DEFAULT_NEG_PROMPT, DEFAULT_SAMPLERS,
  DEFAULT_SCHEDULERS, documentToSnapshot, fileNameFromPath, formatJobStage, formatMcpStage,
  formatPostProcessStage, fromPersistedAttachments, HISTORY_DEBOUNCE_MS, isCreateTab, isPlainObject,
  normalizeWorkspaceMode, makeBlankSnapshot, makeTabHistory, MAX_CLOSED_TABS, MAX_EDITOR_HISTORY,
  MAX_RECENT_FILES, MODEL_FAMILY_ORDER, normalizeFilePath, normalizePreviewMode, parentDirFromPath,
  parsePersistedSession, RESTORED_DIRTY_KEY, restoreCursorState, SIZE_PRESETS, snapshotToSngtooDocument,
  toPersistedAttachments, toPngDataUrl, type ClosedTabEntry, type CreateTab, type DocumentTab,
  type DocumentTabMeta, type EditorSnapshot, type MetaBarInfo, type PersistedSession,
  type PersistedSessionTab, type PostProcessStage, type QueuedGeneration, type TabAttachments, type WorkspaceMode,
} from "./utils/appDocument";

const DEFAULT_SIDEBAR_WIDTH = 480;
const MIN_SIDEBAR_WIDTH = 320;
const MIN_PREVIEW_WIDTH = 300;
const RESTORE_LOADING_TIMEOUT_MS = 20_000;
type PendingWelcomeAction = { kind: "new" } | { kind: "openPath"; path: string };
type ExternalFileChange = { tabId: string; fileName: string; stamp: FileStamp; dirty: boolean };
const fileStampKey = (stamp: FileStamp) => `${stamp.modified}|${stamp.size}`;
const SLOT_LABELS: Record<string, string> = { clip_l: "CLIP-L", clip_g: "CLIP-G", t5xxl: "T5XXL", llm: "LLM", vae: "VAE" };
const MODEL_ARCH_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "anima", label: "Anima" }, { id: "sdxl", label: "SDXL" },
  { id: "qwen", label: "Qwen" }, { id: "flux", label: "Flux" }, { id: "flux2", label: "Flux 2" },
  { id: "chroma", label: "Chroma" }, { id: "zimage", label: "Z-Image" },
];
const REQUIRED_SLOTS: Partial<Record<string, string[]>> = {
  flux: ["clip_l", "t5xxl", "vae"], sd3: ["clip_l", "clip_g", "t5xxl", "vae"],
  anima: ["llm", "vae"], qwen: ["llm", "vae"], zimage: ["llm", "vae"], chroma: ["t5xxl", "vae"],
};
async function fetchAsDataUrl(url: string): Promise<string> {
  const blob = await fetch(url).then((r) => r.blob());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("Read failed")));
    r.onerror = () => reject(new Error("Read failed"));
    r.readAsDataURL(blob);
  });
}

type InpaintTask = "mask" | "outpaint" | "auto";
const ZERO_INPAINT_PADDING: OutpaintPadding = { top: 0, bottom: 0, left: 0, right: 0 };

export default function App() {
  const [mode, setMode] = useState<WorkspaceMode>("create");
  const [createTab, setCreateTab] = useState<CreateTab>("prompt");
  const [inpaintTab, setInpaintTab] = useState<"fix" | "prompt" | "params">("prompt");
  const [inpaintTask, setInpaintTask] = useState<InpaintTask>("mask");
  // Inpaint splits cleanly by use case: regional mask repaint, canvas outpaint, or auto face/hand detailer
  const inpaintCanvasMode = mode === "inpaint" && inpaintTask !== "auto";
  const isAutoInpaint = mode === "inpaint" && inpaintTask === "auto";
  const switchInpaintTask = useCallback((next: InpaintTask) => {
    setInpaintTask(next);
    setInpaintTab((prev) => (next === "auto" ? "fix" : prev === "fix" ? "prompt" : prev));
  }, []);

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configSettled, setConfigSettled] = useState(false);
  const persistUiPrefs = useCallback((patch: UiPrefsPatch) => {
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
    void api.updateUiPrefs(patch).catch(() => {});
  }, []);
  const [serverStatus, setServerStatus] = useState<ServerStatus>({ state: "starting", port: 17860, baseUrl: "http://127.0.0.1:17860", error: null, enginePath: "" });
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const catalogRefreshingRef = useRef(false);
  const catalogRefreshSeqRef = useRef(0);
  const pendingSessionRef = useRef<PersistedSession | null>(null);
  const [sessionLoadDone, setSessionLoadDone] = useState(false);
  const sessionRestoreStartedRef = useRef(false);
  const [sessionRestoreDone, setSessionRestoreDone] = useState(false);
  const sessionRestoreDoneRef = useRef(false); sessionRestoreDoneRef.current = sessionRestoreDone;
  const sessionRestoreAbandonedRef = useRef(false);
  const sessionPersistBlockedRef = useRef(false);
  const preserveAbandonedSessionRef = useRef(false);
  const catalogDefaultsPendingRef = useRef(false);
  const [restoreExpected, setRestoreExpected] = useState(false);
  const [restoreTimedOut, setRestoreTimedOut] = useState(false);
  const restoreTimedOutRef = useRef(false); restoreTimedOutRef.current = restoreTimedOut;
  const restoreLoading = restoreExpected && !sessionRestoreDone && !restoreTimedOut;
  const restoreLoadingRef = useRef(false); restoreLoadingRef.current = restoreLoading;
  const bootDataReady = configSettled && (Boolean(catalog) || catalogLoadFailed || serverStatus.state === "error" || serverStatus.state === "stopped");
  const bootSettled = bootDataReady && sessionRestoreDone;
  const bootSettledRef = useRef(false); bootSettledRef.current = bootSettled;
  const abandonSessionRestore = useCallback(() => {
    if (sessionRestoreAbandonedRef.current) return;
    sessionRestoreAbandonedRef.current = true;
    preserveAbandonedSessionRef.current = true;
    pendingSessionRef.current = null;
    sessionRestoreDoneRef.current = true;
    setSessionRestoreDone(true);
  }, []);
  const [pendingWelcomeAction, setPendingWelcomeAction] = useState<PendingWelcomeAction | null>(null);
  const welcomeBusy = pendingWelcomeAction !== null;
  const welcomeBusyWaiting = welcomeBusy && !bootDataReady;
  const [preprocessorStatus, setPreprocessorStatus] = useState<PreprocessorsStatus | null>(null);
  const [detailerModels, setDetailerModels] = useState<DetailerModelsResponse | null>(null);
  const installedFaceModels = (detailerModels?.models ?? []).filter((m) => m.kind === "face" && m.installed);
  const installedHandModels = (detailerModels?.models ?? []).filter((m) => m.kind === "hand" && m.installed);
  const effectivePreprocessors = preprocessorStatus ?? catalog?.preprocessorsReady;
  const [loadedModelStatus, setLoadedModelStatus] = useState<ModelStatus | null>(null);
  const [unloadingModel, setUnloadingModel] = useState(false);
  const [restartingServer, setRestartingServer] = useState(false);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [gallerySearch, setGallerySearch] = useState("");
  const [activeItem, setActiveItem] = useState<GalleryItem | null>(null);
  const [filmstripCollapsed, setFilmstripCollapsed] = useState(false);
  const toggleFilmstrip = useCallback(() => { const n = !filmstripCollapsed; setFilmstripCollapsed(n); persistUiPrefs({ filmstripCollapsed: n }); }, [filmstripCollapsed, persistUiPrefs]);

  // Model, prompts, core params
  const [selectedModelKey, setSelectedModelKey] = useState("");
  const [slotOverrides, setSlotOverrides] = useState<Record<string, string>>({});
  const [showComponents, setShowComponents] = useState(false);
  const [positiveLayers, setPositiveLayers] = useState<PromptLayer[]>(() => [createPromptLayer("提示詞", "")]);
  const [negativeLayers, setNegativeLayers] = useState<PromptLayer[]>(() => [createPromptLayer("負向提示詞", DEFAULT_NEG_PROMPT)]);
  const [layerJoiner, setLayerJoiner] = useState<PromptLayerJoiner>("comma");
  const [mergedPreviewOnly, setMergedPreviewOnly] = useState(false);
  const toggleMergedPreview = useCallback(() => { const n = !mergedPreviewOnly; setMergedPreviewOnly(n); persistUiPrefs({ mergedPreviewOnly: n }); }, [mergedPreviewOnly, persistUiPrefs]);
  const [activeLayerSection, setActiveLayerSection] = useState<"positive" | "negative">("positive");
  const prompt = useMemo(() => mergePromptLayers(positiveLayers, layerJoiner, false), [positiveLayers, layerJoiner]);
  const negativePrompt = useMemo(() => mergePromptLayers(negativeLayers, layerJoiner, false), [negativeLayers, layerJoiner]);
  const finalPrompt = useMemo(() => mergePromptLayers(positiveLayers, layerJoiner, true), [positiveLayers, layerJoiner]);
  const finalNegativePrompt = useMemo(() => mergePromptLayers(negativeLayers, layerJoiner, true), [negativeLayers, layerJoiner]);

  // Refine shares prompts with Create (layers, joiner, detailer prompt overrides); only its on/off toggles are independent
  const [refineFaceEnabled, setRefineFaceEnabled] = useState(false);
  const [refineHandEnabled, setRefineHandEnabled] = useState(false);
  const [refineFaceModel, setRefineFaceModel] = useState("");
  const [refineHandModel, setRefineHandModel] = useState("");
  const resolvedRefineFaceModel = refineFaceModel && installedFaceModels.some((m) => m.id === refineFaceModel) ? refineFaceModel : installedFaceModels[0]?.id ?? "";
  const resolvedRefineHandModel = refineHandModel && installedHandModels.some((m) => m.id === refineHandModel) ? refineHandModel : installedHandModels[0]?.id ?? "";
  const refineFaceActive = refineFaceEnabled && installedFaceModels.length > 0;
  const refineHandActive = refineHandEnabled && installedHandModels.length > 0;

  const [width, setWidth] = useState(832);
  const [height, setHeight] = useState(1216);
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };
  const [steps, setSteps] = useState(24);
  const [cfgScale, setCfgScale] = useState(4.5);
  const [samplingMethod, setSamplingMethod] = useState("euler");
  const [scheduler, setScheduler] = useState("discrete");
  const [clipSkip, setClipSkip] = useState(-1);
  const [seed, setSeed] = useState(-1);
  const [previewMode, setPreviewMode] = useState("proj");
  const [vaeTiling, setVaeTiling] = useState(false);
  const [circularMode, setCircularMode] = useState<CircularMode>("none");

  // LoRAs
  const [selectedLoras, setSelectedLoras] = useState<LoraSelection[]>([]);
  const [showLoraBrowser, setShowLoraBrowser] = useState(false);
  const [loraEntries, setLoraEntries] = useState<LoraIndexEntry[]>([]);
  const [loraIndexLoading, setLoraIndexLoading] = useState(false);
  const [loraIndexError, setLoraIndexError] = useState<string | null>(null);
  const [loraScannedAt, setLoraScannedAt] = useState<string | undefined>();
  const [loraDisplayNames, setLoraDisplayNames] = useState<Record<string, string>>({});
  const loraNameRequestedRef = useRef<Set<string>>(new Set());

  // Img2Img / ControlNet / Reference / Inpaint attachments
  const [draftSourceMode, setDraftSourceMode] = useState<DraftSourceMode>("image");
  const [uploadedDraftUrl, setUploadedDraftUrl] = useState<string | null>(null);
  const [draftCanvasDataUrl, setDraftCanvasDataUrl] = useState<string | null>(null);
  const [sketchDataUrl, setSketchDataUrl] = useState<string | null>(null);
  const [useInitImage, setUseInitImage] = useState(true);
  const [strength, setStrength] = useState(0.65);
  const [controlEnabled, setControlEnabled] = useState(false);
  const [controlNetId, setControlNetId] = useState("");
  const [controlType, setControlType] = useState("openpose");
  const [controlStrength, setControlStrength] = useState(0.85);
  const [controlPreprocessor, setControlPreprocessor] = useState<ControlPreprocessor>("none");
  const [cannyLow, setCannyLow] = useState(65);
  const [cannyHigh, setCannyHigh] = useState(150);
  const [controlUseSeparate, setControlUseSeparate] = useState(false);
  const [separateControlUrl, setSeparateControlUrl] = useState<string | null>(null);
  const [processedControlUrl, setProcessedControlUrl] = useState<string | null>(null);
  const [controlPreprocessPending, setControlPreprocessPending] = useState(false);
  const [controlPreprocessError, setControlPreprocessError] = useState<string | null>(null);
  const [showControlPreview, setShowControlPreview] = useState(false);
  const [refImages, setRefImages] = useState<string[]>([]);
  const separateCtrlInputRef = useRef<HTMLInputElement | null>(null);
  const refImageInputRef = useRef<HTMLInputElement | null>(null);

  const [inpaintBaseSrc, setInpaintBaseSrc] = useState<string | null>(null);
  const [inpaintBaseDataUrl, setInpaintBaseDataUrl] = useState<string | null>(null);
  const [inpaintExpandedDataUrl, setInpaintExpandedDataUrl] = useState<string | null>(null);
  const [inpaintMaskDataUrl, setInpaintMaskDataUrl] = useState<string | null>(null);
  const [inpaintStrokesCanvas, setInpaintStrokesCanvas] = useState<HTMLCanvasElement | null>(null);
  const [inpaintStrength, setInpaintStrength] = useState(0.75);
  const [inpaintPadding, setInpaintPadding] = useState<OutpaintPadding>({ top: 0, bottom: 0, left: 0, right: 0 });
  const [inpaintInvertMask, setInpaintInvertMask] = useState(false);
  const [inpaintMaskFeather, setInpaintMaskFeather] = useState(8);
  const [inpaintHasExpansion, setInpaintHasExpansion] = useState(false);
  const [inpaintExportDims, setInpaintExportDims] = useState<{ w: number; h: number } | null>(null);
  const [inpaintLatestResult, setInpaintLatestResult] = useState<GalleryItem | null>(null);
  const [inpaintViewMode, setInpaintViewMode] = useState<"mask" | "result">("mask");
  const effectiveInpaintPadding = inpaintTask === "outpaint" ? inpaintPadding : ZERO_INPAINT_PADDING;
  const handleInpaintExportChange = useCallback((p: InpaintExportPayload) => {
    setInpaintExpandedDataUrl(p.hasExpansion && p.imageDataUrl?.startsWith("data:") ? p.imageDataUrl : null);
    if (!p.hasExpansion && p.imageDataUrl?.startsWith("data:")) setInpaintBaseDataUrl(p.imageDataUrl);
    setInpaintMaskDataUrl(p.maskDataUrl);
    setInpaintHasExpansion(p.hasExpansion);
    if (p.width > 0 && p.height > 0) setInpaintExportDims((prev) => (prev?.w === p.width && prev.h === p.height ? prev : { w: p.width, h: p.height }));
  }, []);
  const attachmentsRef = useRef<TabAttachments>(createDefaultAttachments());
  attachmentsRef.current = {
    draftSourceMode, uploadedDraftUrl, draftCanvasDataUrl, sketchDataUrl, controlUseSeparate,
    separateControlUrl, processedControlUrl, refImages, inpaintBaseSrc, inpaintBaseDataUrl,
    inpaintMaskDataUrl, inpaintStrokesCanvas, inpaintPadding, inpaintHasExpansion, inpaintExportDims,
  };

  // Enhance & Refine workbench state
  const [hires, setHires] = useState<HiresOptions>({ enabled: false, upscaler: "Latent", scale: 1.5, steps: 14, denoisingStrength: 0.45, upscaleTileSize: 128 });
  const [faceFix, setFaceFix] = useState<DetailerOptions>({ ...DEFAULT_FACE_FIX });
  const [handFix, setHandFix] = useState<DetailerOptions>({ ...DEFAULT_HAND_FIX });
  // Enhance on/off switches are per mode: Create keeps them in the document snapshot, Img2Img has its own (Inpaint ignores Enhance, Refine has its own too).
  const [img2imgHiresEnabled, setImg2imgHiresEnabled] = useState(false);
  const [img2imgFaceEnabled, setImg2imgFaceEnabled] = useState(false);
  const [img2imgHandEnabled, setImg2imgHandEnabled] = useState(false);
  const isImg2ImgMode = mode === "img2img";
  const hiresEnabled = isImg2ImgMode ? img2imgHiresEnabled : hires.enabled;
  const faceFixEnabled = isImg2ImgMode ? img2imgFaceEnabled : faceFix.enabled;
  const handFixEnabled = isImg2ImgMode ? img2imgHandEnabled : handFix.enabled;
  const faceFixActive = faceFixEnabled && installedFaceModels.length > 0;
  const handFixActive = handFixEnabled && installedHandModels.length > 0;
  const [refineUpscaler, setRefineUpscaler] = useState("None");
  const [refineBusy, setRefineBusy] = useState(false);
  const [detailerCrops, setDetailerCrops] = useState<DetectDetailerCropsResponse | null>(null);
  const [cropsBusy, setCropsBusy] = useState(false);
  const detailerCropsReqRef = useRef(0);
  const [previewStageEl, setPreviewStageEl] = useState<HTMLDivElement | null>(null);
  const [previewStageSize, setPreviewStageSize] = useState({ w: 0, h: 0 });
  const [activeCrop, setActiveCrop] = useState<Omit<DetailerCropProgress, "active"> | null>(null);
  const [refinePreviewB64, setRefinePreviewB64] = useState<string | null>(null);
  const [hoveredCrop, setHoveredCrop] = useState<{ index: number; mode: WorkspaceMode; filePath: string | null; live: boolean; crops: DetectDetailerCropsResponse | null; active: typeof activeCrop } | null>(null);

  // Active Job, Toasts & MCP Activity
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [postProcessStage, setPostProcessStage] = useState<PostProcessStage | null>(null);
  const [jobStage, setJobStage] = useState("");
  const [jobStagePass, setJobStagePass] = useState(0);
  const [jobProgress, setJobProgress] = useState<{ step: number; steps: number; percent: number } | null>(null);
  const [previewB64, setPreviewB64] = useState<string | null>(null);
  const [browseWhileBusy, setBrowseWhileBusy] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; kind: "error" | "success" | "warn"; text: string }[]>([]);
  const dismissToast = useCallback((id: number) => setToasts((p) => p.filter((x) => x.id !== id)), []);
  const pushToast = useCallback((kind: "error" | "success" | "warn", text: string) => {
    const id = Date.now() + Math.random();
    setToasts((p) => [...p.slice(-2), { id, kind, text }]);
    window.setTimeout(() => dismissToast(id), kind === "error" ? 6000 : 3200);
  }, [dismissToast]);
  const pushError = useCallback((text: string) => pushToast("error", text), [pushToast]);
  const refreshCatalogNow = useCallback(async () => {
    const seq = ++catalogRefreshSeqRef.current;
    const cat = await api.refreshCatalog();
    if (seq === catalogRefreshSeqRef.current) { setCatalogLoadFailed(false); setCatalog(cat); }
  }, []);
  const refreshCatalogInBackground = useCallback(() => {
    if (catalogRefreshingRef.current) return;
    catalogRefreshingRef.current = true;
    const showTimer = window.setTimeout(() => setCatalogRefreshing(true), 1000);
    void (async () => {
      const seq = ++catalogRefreshSeqRef.current;
      try {
        const cat = await api.refreshCatalog();
        if (seq === catalogRefreshSeqRef.current) { setCatalogLoadFailed(false); setCatalog(cat); }
      }
      catch (e) { if (seq === catalogRefreshSeqRef.current) pushError(String(e)); }
      finally { window.clearTimeout(showTimer); catalogRefreshingRef.current = false; setCatalogRefreshing(false); }
    })();
  }, [pushError]);
  const showApplyFeedback = useCallback((text: string, warn = false) => pushToast(warn ? "warn" : "success", text), [pushToast]);

  const runDetectCrops = useCallback(async (source: { filePath?: string | null; imageDataUrl?: string | null }, ff: DetailerOptions | null, hf: DetailerOptions | null) => {
    if (!ff && !hf) return;
    if (!source.filePath && !source.imageDataUrl) return;
    setHoveredCrop(null);
    const reqId = ++detailerCropsReqRef.current;
    setCropsBusy(true);
    try {
      const res = await api.detectDetailerCrops({ filePath: source.filePath ?? null, imageDataUrl: source.filePath ? null : (source.imageDataUrl ?? null), faceFix: ff, handFix: hf });
      if (detailerCropsReqRef.current === reqId) setDetailerCrops(res);
    } catch (e) { if (detailerCropsReqRef.current === reqId) pushError(String(e)); }
    finally { if (detailerCropsReqRef.current === reqId) setCropsBusy(false); }
  }, [pushError]);

  const [mcpActivity, setMcpActivity] = useState<{
    active: boolean; tool: string; model?: string; prompt?: string; negativePrompt?: string; loras?: string[];
    hires?: boolean; faceFix?: boolean; handFix?: boolean; width?: number; height?: number;
    stage?: string; step?: number; totalSteps?: number; previewB64?: string | null; sourceFilePath?: string | null;
  } | null>(null);
  const [mcpItemIds, setMcpItemIds] = useState<Set<string>>(() => new Set());
  const [expandedMcpPrompt, setExpandedMcpPrompt] = useState<string | null>(null);
  const mcpRunning = Boolean(mcpActivity?.active);
  const mcpPromptExpanded = Boolean(mcpActivity?.prompt && expandedMcpPrompt === mcpActivity.prompt);
  useEffect(() => { setExpandedMcpPrompt(null); }, [mcpRunning, mcpActivity?.prompt]);
  const isBusy = Boolean(activeJobId || submitting || postProcessStage || refineBusy || mcpRunning);
  const browseWhileBusyRef = useRef(false);
  const mcpWasActiveRef = useRef(false);
  useEffect(() => { browseWhileBusyRef.current = browseWhileBusy; }, [browseWhileBusy]);
  useEffect(() => { if (!isBusy) setBrowseWhileBusy(false); }, [isBusy]);

  // Modals & Popovers
  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const openSettings = useCallback((tab: SettingsTab = "general") => { setSettingsInitialTab(tab); setShowSettings(true); }, []);
  const refreshPreprocessorStatus = useCallback(async () => {
    try { const st = await api.getPreprocessorsStatus(); setPreprocessorStatus(st); setCatalog((p) => (p ? { ...p, preprocessorsReady: st } : p)); } catch { /* ignore */ }
  }, []);
  const refreshDetailerModels = useCallback(async () => {
    try {
      const res = await api.getDetailerModels();
      setDetailerModels(res);
      setCatalog((p) => (p ? { ...p, detectorsReady: { face: res.models.some((m) => m.kind === "face" && m.installed), hand: res.models.some((m) => m.kind === "hand" && m.installed) } } : p));
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (installedFaceModels.length) setFaceFix((p) => (p.model && installedFaceModels.some((m) => m.id === p.model) ? p : { ...p, model: installedFaceModels[0].id }));
    if (installedHandModels.length) setHandFix((p) => (p.model && installedHandModels.some((m) => m.id === p.model) ? p : { ...p, model: installedHandModels[0].id }));
  }, [detailerModels]);

  const [showMcp, setShowMcp] = useState(false);
  const [interrogateState, setInterrogateState] = useState<{ open: boolean; initialSource: InterrogateSource | null }>({ open: false, initialSource: null });
  const [promptDropActive, setPromptDropActive] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [promptViewerItem, setPromptViewerItem] = useState<GalleryItem | null>(null);
  const [showPromptHelp, setShowPromptHelp] = useState(false);
  const [openMenu, setOpenMenu] = useState<"file" | "edit" | "view" | "help" | null>(null);
  const [recentSubOpen, setRecentSubOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const promptHelpRef = useRef<HTMLDivElement | null>(null);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRefs = useRef<Partial<Record<"file" | "edit" | "view" | "help", HTMLButtonElement | null>>>({});
  const menuTypeaheadRef = useRef({ text: "", at: 0 });

  const openContextMenu = useCallback((x: number, y: number, items: ContextMenuItem[]) => { setOpenMenu(null); setContextMenu({ x, y, items }); }, []);

  // Tabs & per-tab undo/redo history (empty tab list shows WelcomeScreen)
  const tabsRef = useRef<DocumentTab[]>([]);
  const activeTabIdRef = useRef("");
  const [activeTabId, setActiveTabId] = useState("");
  const [tabs, setTabs] = useState<DocumentTabMeta[]>([]);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const draggingTabIdRef = useRef<string | null>(null);
  const setDraggingTab = useCallback((id: string | null) => { draggingTabIdRef.current = id; setDraggingTabId(id); }, []);
  const closedTabsRef = useRef<ClosedTabEntry[]>([]);
  const [closeConfirmTabId, setCloseConfirmTabId] = useState<string | null>(null);
  const [closeWindowConfirm, setCloseWindowConfirm] = useState(false);
  const closeWindowConfirmedRef = useRef(false);
  const [externalFileChange, setExternalFileChange] = useState<ExternalFileChange | null>(null);
  const externalFileChangeRef = useRef<ExternalFileChange | null>(null);
  const [externalReloading, setExternalReloading] = useState(false);
  const setExternalWarning = useCallback((change: ExternalFileChange | null) => {
    externalFileChangeRef.current = change; setExternalFileChange(change);
  }, []);
  const [savingDoc, setSavingDoc] = useState(false);
  const savingDocRef = useRef(false);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const pushRecentFile = useCallback((path: string) => {
    const next = [path, ...recentFiles.filter((p) => p.toLowerCase() !== path.toLowerCase())].slice(0, MAX_RECENT_FILES);
    setRecentFiles(next); persistUiPrefs({ recentFiles: next });
  }, [recentFiles, persistUiPrefs]);
  const isApplyingHistoryRef = useRef(false);
  const [historyApplySeq, setHistoryApplySeq] = useState(0);
  const historyTimerRef = useRef<number | null>(null);
  const docDialogOpenRef = useRef(false);
  const [pendingLaunchFiles, setPendingLaunchFiles] = useState<string[]>([]);
  const enqueuePendingLaunchFiles = useCallback((paths: string[]) => {
    setPendingLaunchFiles((prev) => {
      const next = [...prev];
      for (const p of paths) if (p && !next.includes(p)) next.push(p);
      return next.length === prev.length ? prev : next;
    });
  }, []);
  const [pendingDroppedDocuments, setPendingDroppedDocuments] = useState<{ fileName: string; data: Partial<SngtooDocument> & Record<string, unknown> }[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [genQueue, setGenQueue] = useState<QueuedGeneration[]>([]);
  const [showQueueList, setShowQueueList] = useState(false);
  const submittingRef = useRef(false);
  const saveIntermediateRef = useRef(false); saveIntermediateRef.current = Boolean(config?.saveIntermediateImages);
  const modeRef = useRef<WorkspaceMode>(mode); modeRef.current = mode;
  const createTabRef = useRef<CreateTab>(createTab); createTabRef.current = createTab;
  const sidebarScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabMeta = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const isWelcome = activeTabMeta === null;
  const welcomeLoading = (isWelcome && restoreLoading) || welcomeBusyWaiting;
  const welcomeRecentFiles = useMemo(() => recentFiles.map((path) => ({ path, fileName: fileNameFromPath(path), directory: parentDirFromPath(path) ?? "" })), [recentFiles]);
  const getActiveTab = useCallback(() => tabsRef.current.find((tab) => tab.id === activeTabIdRef.current) ?? tabsRef.current[0] ?? null, []);
  const findTabByPath = (path: string) => { const n = normalizeFilePath(path); return tabsRef.current.find((tb) => tb.path && normalizeFilePath(tb.path) === n); };

  const clampSidebarWidth = useCallback((w: number) => Math.round(Math.min(Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 72 - MIN_PREVIEW_WIDTH), Math.max(MIN_SIDEBAR_WIDTH, w))), []);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const negativeTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-updater & window state
  const [appVersion, setAppVersion] = useState("0.2.0");
  const [gitHash, setGitHash] = useState("");
  const [isDevBuild, setIsDevBuild] = useState(false);
  const devBuildRef = useRef(false);
  const buildInfoSettledRef = useRef(false);
  const displayVersion = isDevBuild && gitHash ? `${appVersion.replace(/^v/i, "")}-${gitHash}` : appVersion.replace(/^v/i, "");
  const [isMaximized, setIsMaximized] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateSummary | null>(null);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const pendingUpdateRef = useRef<Update | null>(null);

  const lang: LanguageCode = normalizeLang(config?.language);
  const t = useMemo(() => getDict(lang), [lang]);
  const layerLabels = useMemo(() => ({
    add: t.promptLayersAdd, newName: t.promptLayersNewName, copySuffix: t.promptLayersCopySuffix,
    duplicate: t.promptLayersDuplicate, delete: t.promptLayersDelete, empty: t.promptLayersEmpty,
    namePlaceholder: t.promptLayersNamePlaceholder, cut: t.cut, copy: t.copy, paste: t.paste,
    selectAll: t.selectAll, toggleComment: t.toggleComment, enable: t.layerEnable,
    disable: t.layerDisable, moveUp: t.moveLayerUp, moveDown: t.moveLayerDown,
  }), [t]);

  // Keep <html lang> in sync & rename default layer labels when language changes
  const prevLangRef = useRef(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
    if (prevLangRef.current === lang) return;
    prevLangRef.current = lang;
    const posDefs = new Set(["提示詞", "Prompt", "プロンプト"]);
    const negDefs = new Set(["負向提示詞", "Negative prompt", "ネガティブプロンプト"]);
    const rename = (ls: PromptLayer[], defs: Set<string>, name: string) =>
      ls.some((l) => defs.has(l.name)) ? ls.map((l) => (defs.has(l.name) ? { ...l, name } : l)) : ls;
    const renameSnap = (s: EditorSnapshot) => {
      const p = rename(s.positiveLayers, posDefs, t.promptLayersPositiveDefault);
      const n = rename(s.negativeLayers, negDefs, t.promptLayersNegativeDefault);
      if (p === s.positiveLayers && n === s.negativeLayers) return false;
      s.positiveLayers = p; s.negativeLayers = n; return true;
    };
    for (const entry of closedTabsRef.current) if (entry.draft) renameSnap(entry.draft);
    for (const tab of tabsRef.current) {
      if (tab.id === activeTabIdRef.current || !tab.history) continue;
      let changed = renameSnap(tab.history.present);
      for (const s of [...tab.history.past, ...tab.history.future]) if (renameSnap(s)) changed = true;
      if (changed) {
        const oldK = tab.history.presentKey, newK = JSON.stringify(tab.history.present);
        tab.history.presentKey = newK;
        if (tab.savedKey === oldK) tab.savedKey = newK;
        if (tab.currentKey === oldK) tab.currentKey = newK;
      }
    }
    const nextPos = rename(positiveLayers, posDefs, t.promptLayersPositiveDefault);
    const nextNeg = rename(negativeLayers, negDefs, t.promptLayersNegativeDefault);
    if (nextPos === positiveLayers && nextNeg === negativeLayers) return;
    setPositiveLayers(nextPos); setNegativeLayers(nextNeg);
  }, [lang, t, positiveLayers, negativeLayers]);

  useEffect(() => { applyUiScale(config?.uiScale); }, [config?.uiScale, showSettings]);
  useEffect(() => {
    const onResize = () => setSidebarWidth((w) => clampSidebarWidth(w));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampSidebarWidth]);

  const startSidebarResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX, startW = sidebarWidth;
    setResizingSidebar(true);
    document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
    let latest = startW;
    const onMove = (ev: PointerEvent) => { latest = clampSidebarWidth(startW + ev.clientX - startX); setSidebarWidth(latest); };
    const onUp = () => {
      setResizingSidebar(false); document.body.style.cursor = ""; document.body.style.userSelect = "";
      persistUiPrefs({ sidebarWidth: latest });
      window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", onUp); window.addEventListener("pointercancel", onUp);
  }, [clampSidebarWidth, persistUiPrefs, sidebarWidth]);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    const sync = () => win.isMaximized().then(setIsMaximized).catch(() => {});
    sync();
    win.onResized(sync).then((fn) => { unlisten = fn; }).catch(() => {});
    return () => { unlisten?.(); };
  }, []);

  const handleCheckUpdate = useCallback(async (silent = false) => {
    if (!buildInfoSettledRef.current || devBuildRef.current) return;
    if (!silent) { setUpdateStatus("checking"); setUpdateError(null); }
    try {
      const update = await check();
      pendingUpdateRef.current = update;
      if (update) { setUpdateInfo({ version: update.version, body: update.body }); setUpdateStatus("available"); }
      else { setUpdateInfo(null); if (!silent) setUpdateStatus("up_to_date"); }
    } catch (e) { if (!silent) { setUpdateError(String(e)); setUpdateStatus("error"); } }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    if (!buildInfoSettledRef.current || devBuildRef.current) return;
    const update = pendingUpdateRef.current;
    if (!update) return;
    setUpdateError(null); setUpdateStatus("downloading"); setUpdateProgress(0);
    try {
      await api.prepareForUpdate().catch(() => {});
      try { setServerStatus(await api.getServerStatus()); } catch { /* ignore */ }
      let downloaded = 0, contentLength = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") { contentLength = ev.data.contentLength ?? 0; downloaded = 0; setUpdateProgress(0); }
        else if (ev.event === "Progress") { downloaded += ev.data.chunkLength; if (contentLength > 0) setUpdateProgress(Math.min(99, Math.round((downloaded / contentLength) * 100))); }
        else if (ev.event === "Finished") { setUpdateProgress(100); setUpdateStatus("installing"); }
      });
      setUpdateStatus("installing");
      await relaunch();
    } catch (e) {
      try { setServerStatus(await api.restartServer()); } catch { try { setServerStatus(await api.getServerStatus()); } catch { /* ignore */ } }
      setUpdateError(String(e)); setUpdateStatus("error");
    }
  }, []);

  const pendingDetailerRef = useRef<{ faceFix: DetailerOptions; handFix: DetailerOptions } | null>(null);
  const pendingInpaintJobRef = useRef<{ tabId: string; baseSrc: string | null } | null>(null);
  // Per-model architecture overrides (Components panel backdoor), persisted
  // in config by model file id. Header detection wins over filename
  // heuristics; an explicit override wins over both.
  const [archOverrides, setArchOverrides] = useState<Record<string, string>>({});
  const archOverridesRef = useRef<Record<string, string>>({});
  const archHydratedRef = useRef(false);
  useEffect(() => {
    if (archHydratedRef.current || !config) return;
    archHydratedRef.current = true;
    const m = config.modelArchOverrides ?? {};
    archOverridesRef.current = m;
    setArchOverrides(m);
  }, [config]);
  const syncUntouchedNegativePrompt = useCallback((prevFamily: SmartModelOption["family"] | undefined, nextFamily: SmartModelOption["family"] | undefined) => {
    const prevDefaultNeg = prevFamily ? getModelPromptExample(prevFamily).negativePrompt : DEFAULT_NEG_PROMPT;
    const nextDefaultNeg = getModelPromptExample(nextFamily).negativePrompt;
    if (prevDefaultNeg === nextDefaultNeg) return;
    setNegativeLayers((prev) =>
      prev.length === 1 && prev[0].content.trim() === prevDefaultNeg
        ? [{ ...prev[0], content: nextDefaultNeg }]
        : prev,
    );
  }, []);

  const updateArchOverride = useCallback((key: string, arch: string) => {
    const next = { ...archOverridesRef.current };
    if (!arch) delete next[key]; else next[key] = arch;
    archOverridesRef.current = next;
    setArchOverrides(next);
    // Component slots are family-specific; drop manual slot picks from the
    // previous architecture instead of leaking them into the new one.
    setSlotOverrides({});
    if (catalog && key === latestSnapshotRef.current.selectedModelKey) {
      const prevModel = parsedModelsRef.current.find((x) => x.key === key);
      const nextModel = buildSmartModels(catalog, next).models.find((x) => x.key === key);
      if (nextModel) syncUntouchedNegativePrompt(prevModel?.family, nextModel.family);
    }
    persistUiPrefs({ modelArchOverrides: next });
  }, [catalog, persistUiPrefs, syncUntouchedNegativePrompt]);
  const parsedCatalog = useMemo(() => catalog ? buildSmartModels(catalog, archOverrides) : { models: [], vaes: [], taes: [], textEncoders: [], controlNets: [], loras: [], upscalers: [] }, [catalog, archOverrides]);
  const selectedControlNet = useMemo(() => parsedCatalog.controlNets.find((c) => c.id === controlNetId), [parsedCatalog.controlNets, controlNetId]);

  // Recompute preprocessed ControlNet guide map
  useEffect(() => {
    setControlPreprocessError(null);
    if (!controlEnabled) { setProcessedControlUrl(null); setShowControlPreview(false); setControlPreprocessPending(false); return; }
    const raw = controlUseSeparate ? separateControlUrl : draftCanvasDataUrl;
    if (!raw || controlPreprocessor === "none") { setProcessedControlUrl(raw ?? null); setControlPreprocessPending(false); return; }
    if (controlPreprocessor === "depth" && !effectivePreprocessors?.depth) {
      setProcessedControlUrl(null); setControlPreprocessPending(false); setControlPreprocessError(t.depthModelMissing); return;
    }
    let cancelled = false;
    const isDepth = controlPreprocessor === "depth";
    if (isDepth) { setProcessedControlUrl(null); setControlPreprocessPending(true); }
    const timer = setTimeout(() => {
      const work = isDepth ? prepareImageDataUrl(raw, 1024).then((u) => api.generateDepthMap(u)) : preprocessControlImage(raw, controlPreprocessor, { cannyLow, cannyHigh });
      work.then((out) => { if (!cancelled) { setProcessedControlUrl(out); setControlPreprocessPending(false); } })
        .catch((e) => { if (!cancelled) { setProcessedControlUrl(isDepth ? null : raw); setControlPreprocessPending(false); if (isDepth) setControlPreprocessError(String(e)); } });
    }, isDepth ? 250 : 90);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [controlEnabled, controlUseSeparate, separateControlUrl, draftCanvasDataUrl, controlPreprocessor, cannyLow, cannyHigh, effectivePreprocessors?.depth, t.depthModelMissing]);

  const currentModel: SmartModelOption | undefined = useMemo(() => parsedCatalog.models.find((m) => m.key === selectedModelKey), [parsedCatalog.models, selectedModelKey]);
  const currentPromptExample = useMemo(() => getModelPromptExample(currentModel?.family), [currentModel?.family]);
  const effectiveSlots = useMemo(() => (currentModel ? { ...currentModel.defaultSlots, ...slotOverrides } : {}), [currentModel, slotOverrides]);
  const samplers = catalog?.capabilities?.samplers?.length ? catalog.capabilities.samplers : DEFAULT_SAMPLERS;
  const schedulers = catalog?.capabilities?.schedulers?.length ? catalog.capabilities.schedulers : DEFAULT_SCHEDULERS;
  const modelUpscalers = useMemo(() => parsedCatalog.upscalers.filter((u) => u.model), [parsedCatalog.upscalers]);
  const hiresUpscalers = useMemo(() => { const all = parsedCatalog.upscalers.filter((u) => u.name !== "None"); return all.length ? all : [{ name: "Latent", model: false }, { name: "Lanczos", model: false }]; }, [parsedCatalog.upscalers]);

  const parsedModelsRef = useRef<SmartModelOption[]>([]);
  parsedModelsRef.current = parsedCatalog.models;

  const selectModel = useCallback((m: SmartModelOption) => {
    // Sampling settings (steps/CFG/sampler/scheduler/clip-skip) are one
    // global set (see globalParams effects below) and are deliberately NOT
    // reset from model defaults when switching models. Component slot
    // overrides are cleared because slots are family-specific.
    const prevKey = latestSnapshotRef.current.selectedModelKey;
    const prevModel = parsedModelsRef.current.find((x) => x.key === prevKey);
    setSelectedModelKey(m.key); setSlotOverrides({});
    syncUntouchedNegativePrompt(prevModel?.family, m.family);
  }, [syncUntouchedNegativePrompt]);

  // The one global sampling set, persisted like other UI settings.
  // Loaded once from config; afterwards only direct edits are saved
  // (snapshot applications from restore/undo/tab-switch are skipped via
  // isApplyingHistoryRef, which the history effect below consumes).
  const [globalParamsReady, setGlobalParamsReady] = useState(false);
  const lastSavedParamsRef = useRef<{ steps: number; cfgScale: number; samplingMethod: string; scheduler: string; clipSkip: number } | null>(null);
  const globalParamsTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (globalParamsReady || !config) return;
    const initSteps = config.steps != null && Number.isFinite(config.steps) ? clampInt(config.steps, steps, 1, 100) : steps;
    const initCfg = config.cfgScale != null && Number.isFinite(config.cfgScale) ? Math.min(30, Math.max(0, config.cfgScale)) : cfgScale;
    const initSampler = config.samplingMethod?.trim() ? config.samplingMethod : samplingMethod;
    const initScheduler = config.scheduler?.trim() ? config.scheduler : scheduler;
    const initClipSkip = config.clipSkip != null && Number.isFinite(config.clipSkip) ? clampInt(config.clipSkip, clipSkip, -1, 4) : clipSkip;
    if (initSteps !== steps) setSteps(initSteps);
    if (initCfg !== cfgScale) setCfgScale(initCfg);
    if (initSampler !== samplingMethod) setSamplingMethod(initSampler);
    if (initScheduler !== scheduler) setScheduler(initScheduler);
    if (initClipSkip !== clipSkip) setClipSkip(initClipSkip);
    lastSavedParamsRef.current = { steps: initSteps, cfgScale: initCfg, samplingMethod: initSampler, scheduler: initScheduler, clipSkip: initClipSkip };
    setGlobalParamsReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, globalParamsReady]);
  useEffect(() => {
    if (!globalParamsReady) return;
    if (isApplyingHistoryRef.current) return;
    if (!Number.isFinite(steps) || !Number.isFinite(cfgScale) || !Number.isFinite(clipSkip)) return;
    const last = lastSavedParamsRef.current;
    if (last && last.steps === steps && last.cfgScale === cfgScale && last.samplingMethod === samplingMethod && last.scheduler === scheduler && last.clipSkip === clipSkip) return;
    lastSavedParamsRef.current = { steps, cfgScale, samplingMethod, scheduler, clipSkip };
    if (globalParamsTimerRef.current !== null) window.clearTimeout(globalParamsTimerRef.current);
    globalParamsTimerRef.current = window.setTimeout(() => {
      globalParamsTimerRef.current = null;
      persistUiPrefs({ steps, cfgScale, samplingMethod, scheduler, clipSkip });
    }, 600);
  }, [globalParamsReady, steps, cfgScale, samplingMethod, scheduler, clipSkip, persistUiPrefs]);
  useEffect(() => () => {
    if (globalParamsTimerRef.current !== null) {
      window.clearTimeout(globalParamsTimerRef.current);
      globalParamsTimerRef.current = null;
      const last = lastSavedParamsRef.current;
      if (last) persistUiPrefs({ ...last });
    }
  }, [persistUiPrefs]);

  const refreshModelStatus = useCallback(async () => { try { setLoadedModelStatus(await api.getModelStatus()); } catch { /* ignore */ } }, []);

  useEffect(() => {
    const supported = parsedCatalog.models.filter(isModelSupported);
    if (!supported.length || supported.some((m) => m.key === selectedModelKey)) return;
    selectModel(supported.find((m) => m.family === "anima") ?? supported.find((m) => m.family === "sdxl") ?? supported[0]);
  }, [parsedCatalog.models, selectedModelKey, selectModel]);

  const loadCatalogAndGallery = useCallback(async () => {
    try {
      const cat = await api.getCatalog();
      const { models, upscalers, controlNets } = buildSmartModels(cat, archOverridesRef.current);
      const supportedModels = models.filter(isModelSupported);
      const curSnap = latestSnapshotRef.current;
      const preferredModel = supportedModels.length && !supportedModels.some((m) => m.key === curSnap.selectedModelKey)
        ? supportedModels.find((m) => m.family === "anima") ?? supportedModels.find((m) => m.family === "sdxl") ?? supportedModels[0] : null;
      const nextControlNetId = controlNets.length && (!curSnap.controlNetId || !controlNets.some((c) => c.id === curSnap.controlNetId))
        ? (controlNets.find((c) => c.isUnion) ?? controlNets[0]).id : null;
      const firstUp = upscalers.find((u) => u.model && u.name.toLowerCase().includes("animesharp")) ?? upscalers.find((u) => u.model);

      catalogDefaultsPendingRef.current = true;
      setCatalogLoadFailed(false); setCatalog(cat); setPreprocessorStatus(cat.preprocessorsReady); setLoadedModelStatus(cat.modelStatus ?? null);
      if (preferredModel) selectModel(preferredModel);
      if (nextControlNetId) setControlNetId(nextControlNetId);
      if (firstUp) { const upName = firstUp.name; setHires((p) => (p.upscaler === "Latent" ? { ...p, upscaler: upName } : p)); }
      void api.listGallery().then((gal) => { setGallery(gal); setActiveItem((p) => (p ? gal.find((g) => g.id === p.id) ?? null : null)); }).catch(() => {});
    } catch (e) { setCatalogLoadFailed(true); pushError(String(e)); }
  }, [selectModel, pushError]);

  // Boot & status poll
  useEffect(() => {
    let alive = true;
    let updateTimer: ReturnType<typeof setTimeout> | undefined;
    api.getBuildInfo().then((info) => {
      if (!alive) return;
      buildInfoSettledRef.current = true;
      devBuildRef.current = info.isDev;
      setAppVersion(info.version);
      setGitHash(info.gitHash);
      setIsDevBuild(info.isDev);
      if (!info.isDev) updateTimer = setTimeout(() => { if (alive) void handleCheckUpdate(true); }, 3000);
    }).catch(() => {
      // Fall back to the pre-build-info behavior (release-style silent check)
      // if the build info IPC is unavailable, e.g. frontend/backend skew.
      if (!alive) return;
      buildInfoSettledRef.current = true;
      updateTimer = setTimeout(() => { if (alive) void handleCheckUpdate(true); }, 3000);
    });
    api.getConfig().then((c) => {
      if (!alive) return;
      const patch: UiPrefsPatch = {};
      const take = (k: string) => { const v = localStorage.getItem(k); if (v !== null) localStorage.removeItem(k); return v; };
      try {
        const rec = take("sngtoo.recentFiles");
        if (rec) { try { const a: unknown = JSON.parse(rec); if (Array.isArray(a)) patch.recentFiles = a.filter((x): x is string => typeof x === "string"); } catch { /* ignore */ } }
        const sw = Number(take("sngtoo.sidebarWidth")); if (Number.isFinite(sw) && sw >= MIN_SIDEBAR_WIDTH) patch.sidebarWidth = sw;
        take("sngtoo.showMergedPreview");
        const fs = take("sngtoo.filmstripCollapsed"); if (fs !== null) patch.filmstripCollapsed = fs === "true";
        const ll = take("sngtoo.loraBrowser.leftOpen"); if (ll !== null) patch.loraBrowserLeftOpen = ll === "1";
        const lr = take("sngtoo.loraBrowser.rightOpen"); if (lr !== null) patch.loraBrowserRightOpen = lr === "1";
        const pm = take("sngtoo.previewMode");
        if (pm !== null) { patch.previewMode = normalizePreviewMode(pm, "proj"); setPreviewMode(patch.previewMode); }
        else setPreviewMode(normalizePreviewMode(c.previewMode, "proj"));
      } catch { /* ignore */ }
      const merged = Object.keys(patch).length ? { ...c, ...patch } : c;
      if (Object.keys(patch).length) void api.updateUiPrefs(patch).catch(() => {});
      setConfig(merged); setVaeTiling(Boolean(merged.vaeTiling)); setRecentFiles(merged.recentFiles ?? []);
      setFilmstripCollapsed(Boolean(merged.filmstripCollapsed)); setMergedPreviewOnly(merged.mergedPreviewOnly === true);
      if (typeof merged.sidebarWidth === "number" && Number.isFinite(merged.sidebarWidth) && merged.sidebarWidth >= MIN_SIDEBAR_WIDTH) setSidebarWidth(clampSidebarWidth(merged.sidebarWidth));
    }).catch(() => {}).finally(() => { if (alive) setConfigSettled(true); });
    void refreshPreprocessorStatus(); void refreshDetailerModels();
    api.listGallery().then((g) => alive && setGallery(g)).catch(() => {});
    api.getLaunchFile().then((p) => {
      if (!alive || !p) return;
      if (!sessionRestoreDoneRef.current && restoreTimedOutRef.current) abandonSessionRestore();
      enqueuePendingLaunchFiles([p]);
    }).catch(() => {});
    api.getStartupWarning().then((w) => alive && w && pushError(w)).catch(() => {});

    let lastState = "";
    const pollStatus = async () => {
      try {
        const st = await api.getServerStatus();
        if (!alive) return;
        setServerStatus((p) => (p.state === st.state && p.port === st.port && p.baseUrl === st.baseUrl && p.error === st.error && p.enginePath === st.enginePath && p.circularMode === st.circularMode ? p : st));
        if (st.state === "ready" && lastState !== "ready") void loadCatalogAndGallery();
        else if (st.state === "error" && lastState !== "error") pushError(st.error ?? "Engine failed to start");
        lastState = st.state;
      } catch { /* retry next tick */ }
    };
    const timer = setInterval(() => void pollStatus(), 1000);
    void pollStatus();
    return () => { alive = false; if (updateTimer) clearTimeout(updateTimer); clearInterval(timer); };
  }, [abandonSessionRestore, loadCatalogAndGallery, handleCheckUpdate, enqueuePendingLaunchFiles, clampSidebarWidth, pushError, refreshDetailerModels, refreshPreprocessorStatus]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<DetailerCropProgress>("detailer-progress", ({ payload: p }) => {
      setActiveCrop(p.active && p.size ? { filePath: p.filePath ?? null, kind: p.kind, x: p.x, y: p.y, size: p.size, boxX: p.boxX, boxY: p.boxY, boxW: p.boxW, boxH: p.boxH, width: p.width, height: p.height, maskPng: p.maskPng ?? null } : null);
      setRefinePreviewB64(null);
      setJobProgress(null);
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ stage?: string; step?: number; totalSteps?: number; previewB64?: string | null }>("detailer-step-progress", ({ payload: u }) => {
      const total = u.totalSteps ?? 0, step = u.step ?? 0;
      if (total > 0) setJobProgress({ step, steps: total, percent: Math.round((step / total) * 100) });
      if (u.previewB64) setRefinePreviewB64(u.previewB64);
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);
  useEffect(() => { if (!isBusy) { setActiveCrop(null); setRefinePreviewB64(null); setJobProgress(null); } }, [isBusy]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ requestId?: unknown; action?: unknown; args?: unknown }>("mcp-workspace-request", async ({ payload }) => {
      const requestId = typeof payload?.requestId === "number" ? payload.requestId : null;
      if (requestId === null) return;
      try {
        const action = typeof payload.action === "string" ? payload.action : "";
        const args = isPlainObject(payload.args) ? payload.args : {};
        const data = workspaceActionRef.current(action, args);
        await api.respondMcpWorkspace(requestId, true, data ?? null, null);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await api.respondMcpWorkspace(requestId, false, null, message).catch(() => {});
      }
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<NonNullable<typeof mcpActivity> & { savedItems?: GalleryItem[]; error?: string }>("mcp-activity", ({ payload: p }) => {
      if (p.active) {
        setMcpActivity((prev) => ({
          active: true, tool: p.tool, model: p.model ?? prev?.model, prompt: p.prompt ?? prev?.prompt,
          negativePrompt: p.negativePrompt ?? prev?.negativePrompt, loras: p.loras ?? prev?.loras,
          hires: p.hires ?? prev?.hires, faceFix: p.faceFix ?? prev?.faceFix, handFix: p.handFix ?? prev?.handFix,
          width: p.width ?? prev?.width, height: p.height ?? prev?.height, stage: p.stage ?? prev?.stage,
          step: p.step ?? prev?.step ?? 0, totalSteps: p.totalSteps ?? prev?.totalSteps ?? 0, previewB64: p.previewB64 ?? prev?.previewB64 ?? null,
          sourceFilePath: p.sourceFilePath ?? prev?.sourceFilePath ?? null,
        }));
        if (!mcpWasActiveRef.current) setMode("create");
        mcpWasActiveRef.current = true;
      } else {
        mcpWasActiveRef.current = false; setMcpActivity(null);
        if (p.savedItems?.length) {
          const fresh = p.savedItems;
          setMcpItemIds((prev) => new Set([...prev, ...fresh.map((it) => it.id)]));
          setGallery((prev) => { const ids = new Set(prev.map((x) => x.id)); return [...fresh.filter((x) => !ids.has(x.id)), ...prev]; });
          setPreviewB64(null);
          if (!browseWhileBusyRef.current) setActiveItem(fresh[0]);
        }
        if (p.error) pushError(`MCP Agent error: ${p.error}`);
      }
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, [pushError]);

  const pollFallbackRef = useRef({ recipeId: "anima", modelLabel: "", effectiveSlots: {} as Record<string, string>, prompt: "", negativePrompt: "", cfgScale: 4.5, samplingMethod: "euler", scheduler: "discrete", clipSkip: -1, seed: -1, selectedLoras: [] as LoraSelection[], previewMode: "proj" });
  pollFallbackRef.current = { recipeId: currentModel?.recipeId ?? "anima", modelLabel: currentModel?.label ?? "", effectiveSlots, prompt, negativePrompt, cfgScale, samplingMethod, scheduler, clipSkip, seed, selectedLoras, previewMode };
  const inpaintBaseSrcRef = useRef<string | null>(null);
  inpaintBaseSrcRef.current = inpaintBaseSrc;

  // Poll active generation job + optional post-generation detailer pass
  useEffect(() => {
    if (!activeJobId) return;
    let alive = true, inFlight = false, fetchedLoaded = false, sawPreview = false, pollErrors = 0, shownStage = "";
    const timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await api.pollJob(activeJobId);
        pollErrors = 0;
        if (!alive) return;
        const raw = res.raw, st = raw.status ?? "";
        if (!fetchedLoaded && st === "generating") { fetchedLoaded = true; void refreshModelStatus(); }
        const rawStage = String(raw.progress?.stage ?? raw.stage ?? st);
        const transient = ["preparing", "waiting", "queued"].includes(rawStage.trim().toLowerCase());
        if (!transient || !shownStage) {
          if (raw.progress) {
            const step = raw.progress.completed ?? raw.progress.step ?? 0, total = raw.progress.total ?? raw.progress.steps ?? 0;
            setJobProgress({ step, steps: total, percent: raw.progress.percent ?? (total > 0 ? Math.round((step / total) * 100) : 0) });
          }
          shownStage = rawStage; setJobStage(rawStage);
        }
        if (raw.progress) setJobStagePass(typeof raw.progress.pass === "number" ? raw.progress.pass : 0);
        const prevImg = typeof raw.preview === "string" && raw.preview.length > 32 ? raw.preview : typeof raw.preview === "object" ? raw.preview?.b64_json : null;
        if (prevImg) { sawPreview = true; setPreviewB64(prevImg); }

        if (st === "completed") {
          clearInterval(timer);
          if (res.saveErrors?.length) pushError(`Failed to save generated image(s): ${res.saveErrors.join(" ")}`);
          const det = pendingDetailerRef.current; pendingDetailerRef.current = null;
          const inpaintOrigin = pendingInpaintJobRef.current; pendingInpaintJobRef.current = null;
          const willRefine = Boolean(res.savedItems.length && det && (det.faceFix.enabled || det.handFix.enabled));
          if (willRefine && det) setPostProcessStage(det.faceFix.enabled ? (det.handFix.enabled ? "faces_hands" : "faces") : "hands");
          setActiveJobId(null); setJobProgress(null); setJobStage(""); setJobStagePass(0); setPreviewB64(null); setRefinePreviewB64(null);
          if (res.savedItems.length) {
            setGallery((prev) => { const ids = new Set(prev.map((x) => x.id)); return [...res.savedItems.filter((x) => !ids.has(x.id)), ...prev]; });
            if (!browseWhileBusyRef.current) setActiveItem(res.savedItems[0]);
            if (inpaintOrigin && activeTabIdRef.current === inpaintOrigin.tabId && inpaintBaseSrcRef.current === inpaintOrigin.baseSrc) {
              setInpaintLatestResult(res.savedItems[0]); setInpaintViewMode("result");
            }
            if (willRefine && det) {
              const dropInter = !saveIntermediateRef.current, fb = pollFallbackRef.current;
              const refined: GalleryItem[] = [], removed = new Set<string>();
              try {
                for (const item of res.savedItems) {
                  const m = item.meta;
                  const refineSlots = { ...(m?.modelSlots ?? fb.effectiveSlots) };
                  const refinePreview = fb.previewMode === "tae" && !refineSlots.tae?.trim() ? "proj" : fb.previewMode;
                  if (refinePreview !== "tae") delete refineSlots.tae;
                  if (!browseWhileBusyRef.current) setActiveItem(item);
                  const r = await api.refineImage({
                    filePath: item.filePath, recipe: m?.recipe ?? fb.recipeId, modelLabel: m?.modelLabel ?? fb.modelLabel,
                    modelSlots: refineSlots, prompt: m?.prompt ?? fb.prompt, negativePrompt: m?.negativePrompt ?? fb.negativePrompt,
                    cfgScale: m?.cfgScale ?? fb.cfgScale, samplingMethod: m?.samplingMethod ?? fb.samplingMethod, scheduler: m?.scheduler ?? fb.scheduler,
                    clipSkip: m?.clipSkip ?? fb.clipSkip, seed: m?.seed ?? fb.seed, loras: m?.loras ?? fb.selectedLoras,
                    faceFix: det.faceFix.enabled ? det.faceFix : null, handFix: det.handFix.enabled ? det.handFix : null,
                    upscaler: null, upscaleTileSize: null, deleteSource: dropInter, skipIfUnchanged: true,
                    preview: refinePreview,
                  });
                  if (r.facesFixed > 0 || r.handsFixed > 0) { refined.push(r.item); if (dropInter && r.item.filePath !== item.filePath) removed.add(item.filePath); }
                }
              } catch (e) { pushError(`Detailer error: ${String(e)}`); }
              finally {
                if (refined.length || removed.size) {
                  const refPaths = new Set(refined.map((i) => i.filePath));
                  setGallery((p) => [...refined, ...p.filter((g) => !removed.has(g.filePath) && !refPaths.has(g.filePath))]);
                  if (refined.length && !browseWhileBusyRef.current) setActiveItem(refined[0]);
                  const curInpaintSrc = inpaintBaseSrcRef.current;
                  const matchedRefined = curInpaintSrc ? refined.find((i) => sameAssetFile(curInpaintSrc, i.filePath)) : null;
                  if (matchedRefined) {
                    const url = galleryItemSrc(matchedRefined);
                    inpaintBaseSrcRef.current = url;
                    setInpaintBaseSrc(url);
                    void fetchAsDataUrl(url).then((d) => { if (inpaintBaseSrcRef.current === url) setInpaintBaseDataUrl(d); }).catch(() => { /* keep src */ });
                  }
                }
                setPostProcessStage(null);
                setJobProgress(null);
              }
            }
          } else {
            const g = await api.listGallery(); setGallery(g);
            if (g[0] && !browseWhileBusyRef.current) setActiveItem(g[0]);
          }
        } else if (st === "failed" || st === "cancelled") {
          clearInterval(timer); pendingDetailerRef.current = null; pendingInpaintJobRef.current = null;
          setActiveJobId(null); setJobProgress(null); setJobStage(""); setBrowseWhileBusy(false);
          if (st === "cancelled" && sawPreview) setActiveItem(null); else setPreviewB64(null);
          if (st === "failed") pushError(raw.error?.message ?? "Generation failed");
        }
      } catch (e) {
        if (!alive || ++pollErrors < 5) return;
        pushError(String(e)); clearInterval(timer); setActiveJobId(null); setPreviewB64(null);
        void api.listGallery().then((g) => alive && setGallery(g)).catch(() => {});
      } finally { inFlight = false; }
    }, 350);
    return () => { alive = false; clearInterval(timer); };
  }, [activeJobId, refreshModelStatus, pushError]);

  const handleDraftSourceModeChange = useCallback((next: DraftSourceMode) => {
    setDraftSourceMode(next); setShowControlPreview(false);
    if (next === "openpose") {
      setUseInitImage(false); setControlPreprocessor("none"); setControlType("openpose");
      if (parsedCatalog.controlNets.length) {
        setControlEnabled(true);
        const cur = parsedCatalog.controlNets.find((c) => c.id === controlNetId);
        if (!cur || (!cur.isUnion && cur.defaultType !== "openpose")) {
          const hit = parsedCatalog.controlNets.find((c) => c.defaultType === "openpose") ?? parsedCatalog.controlNets.find((c) => c.isUnion) ?? parsedCatalog.controlNets[0];
          if (hit) setControlNetId(hit.id);
        }
      }
    } else if (next === "sketch") { if (controlEnabled) setControlType("scribble"); }
    else if (!useInitImage && !controlEnabled) setUseInitImage(true);
  }, [parsedCatalog.controlNets, controlNetId, controlEnabled, useInitImage]);

  const startQueuedGeneration = useCallback(async (job: QueuedGeneration) => {
    submittingRef.current = true; setSubmitting(true); setPreviewB64(null); setBrowseWhileBusy(false);
    setJobStage("submitting"); setJobProgress({ step: 0, steps: job.req.steps, percent: 0 });
    pendingDetailerRef.current = job.detailer;
    pendingInpaintJobRef.current = job.inpaintOrigin ?? null;
    try { setActiveJobId((await api.submitGeneration(job.req)).id); }
    catch (e) { pendingDetailerRef.current = null; pendingInpaintJobRef.current = null; pushError(String(e)); setJobStage(""); setJobProgress(null); }
    finally { submittingRef.current = false; setSubmitting(false); }
  }, [pushError]);

  useEffect(() => {
    if (!genQueue.length || activeJobId || postProcessStage || refineBusy || mcpRunning || submitting || submittingRef.current || serverStatus.state !== "ready") return;
    const [next, ...rest] = genQueue;
    setGenQueue(rest); if (!rest.length) setShowQueueList(false);
    void startQueuedGeneration(next);
  }, [genQueue, activeJobId, postProcessStage, refineBusy, mcpRunning, submitting, serverStatus.state, startQueuedGeneration]);

  const handleGenerate = useCallback(async () => {
    if (!currentModel) return pushError(t.noModelsFound);
    if (!isModelSupported(currentModel)) return pushError(t.modelUnsupportedError);
    if (serverStatus.state !== "ready") return pushError(serverStatus.error ?? "Engine is not ready.");
    if (!finalPrompt) return pushError("Enter a prompt first.");
    const isInpaint = mode === "inpaint", isImg2Img = mode === "img2img";
    let initImage: string | null = isImg2Img && useInitImage && draftCanvasDataUrl ? draftCanvasDataUrl : null;
    if (isInpaint) {
      if (!inpaintMaskDataUrl) return pushError("Load an image and paint a mask area before inpainting.");
      if (inpaintTask === "outpaint" && inpaintHasExpansion) {
        if (!inpaintExpandedDataUrl?.startsWith("data:")) {
          return pushError("Outpaint canvas is still preparing. Please try again.");
        }
        initImage = inpaintExpandedDataUrl;
      } else if (inpaintBaseDataUrl?.startsWith("data:")) {
        initImage = inpaintBaseDataUrl;
      } else if (inpaintBaseSrc?.startsWith("data:")) {
        initImage = inpaintBaseSrc;
      } else if (inpaintBaseSrc) {
        try {
          const src = inpaintBaseSrc;
          const fetched = await fetchAsDataUrl(src);
          if (inpaintBaseSrcRef.current === src) setInpaintBaseDataUrl(fetched);
          initImage = fetched;
        } catch (e) {
          return pushError(`Failed to load inpaint base image: ${String(e)}`);
        }
      }
      if (!initImage?.startsWith("data:")) return pushError("Load an image and paint a mask area before inpainting.");
    }
    let controlImage: string | null = null, controlStrengthOut: number | null = null, controlTypeOut: string | null = null;
    let refImgs: string[] = [], recipe = currentModel.recipeId, slots: Record<string, string> = { ...effectiveSlots };

    if (isImg2Img) {
      if (controlEnabled) {
        if (currentModel.family !== "sdxl") return pushError(t.controlNetSdxlOnly);
        if (controlPreprocessor === "depth") {
          if (controlPreprocessPending) return pushError(t.depthProcessing);
          if (!processedControlUrl) return pushError(controlPreprocessError || t.depthModelMissing);
        }
        const ctrlImg = controlPreprocessor === "depth" ? processedControlUrl : (processedControlUrl ?? (controlUseSeparate ? separateControlUrl : draftCanvasDataUrl));
        if (!controlNetId || !ctrlImg) return pushError(t.img2imgNeedInput);
        controlImage = ctrlImg; controlStrengthOut = controlStrength; controlTypeOut = controlType || "openpose";
        recipe = "sdxl-controlnet"; slots = { ...effectiveSlots, control_net: controlNetId };
      }
      if (refImages.length) { refImgs = [...refImages]; if (currentModel.family === "anima") recipe = "anima-edit"; }
      if (!initImage && !controlImage && !refImgs.length) return pushError(t.img2imgNeedInput);
    }

    const missingSlot = (REQUIRED_SLOTS[currentModel.family] ?? []).find((s) => !slots[s]?.trim());
    if (missingSlot) return pushError(`Missing required component (${SLOT_LABELS[missingSlot] ?? missingSlot}) for ${currentModel.label}. Select it in Components.`);

    const loraProblem = selectedLoras.find((l) => {
      if (l.enabled === false) return false;
      const e = loraEntryByPath.get(l.path);
      if (!e) return false;
      if (e.missing) return true;
      return loraCompatStatus(e.baseModel, currentModel.family, e.animaLayout, currentModel.animaLayout) === "bad";
    });
    if (loraProblem) return pushError(`LoRA not available for this model: ${loraProblem.path.split(/[\\/]/).pop()?.replace(/\.safetensors$/i, "") ?? loraProblem.path}`);

    const cleanDetailer = (opts: DetailerOptions, active: boolean, ready?: boolean): DetailerOptions | null =>
      !isInpaint && active && ready ? { ...opts, enabled: true, promptOverride: stripPromptComments(resolveDetailerPrompt(opts.promptOverride, opts.promptLayerIds, positiveLayers, layerJoiner)) } : null;
    const cleanFace = cleanDetailer(faceFix, faceFixActive, catalog?.detectorsReady?.face);
    const cleanHand = cleanDetailer(handFix, handFixActive, catalog?.detectorsReady?.hand);
    let effectivePreview = previewMode;
    if (previewMode === "tae" && !slots.tae?.trim()) { delete slots.tae; effectivePreview = "proj"; }
    else if (previewMode !== "tae") delete slots.tae;

    const job: QueuedGeneration = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      detailer: cleanFace || cleanHand ? { faceFix: cleanFace ?? { ...faceFix, enabled: false }, handFix: cleanHand ?? { ...handFix, enabled: false } } : null,
      inpaintOrigin: isInpaint ? { tabId: activeTabIdRef.current, baseSrc: inpaintBaseSrcRef.current } : null,
      req: {
        prompt: finalPrompt, negativePrompt: finalNegativePrompt,
        promptLayers: clonePromptLayers(positiveLayers), negativePromptLayers: clonePromptLayers(negativeLayers), promptLayerJoiner: layerJoiner,
        recipe, modelLabel: currentModel.label, modelSlots: slots,
        width: isInpaint && inpaintExportDims?.w ? Math.max(256, Math.round(inpaintExportDims.w / 64) * 64) : clampDim(width, currentModel.defaults.width),
        height: isInpaint && inpaintExportDims?.h ? Math.max(256, Math.round(inpaintExportDims.h / 64) * 64) : clampDim(height, currentModel.defaults.height),
        steps: clampInt(steps, currentModel.defaults.steps, 1, 100),
        cfgScale: Number.isFinite(cfgScale) ? Math.min(30, Math.max(0, cfgScale)) : currentModel.defaults.cfgScale,
        samplingMethod: samplers.includes(samplingMethod) ? samplingMethod : currentModel.defaults.samplingMethod,
        scheduler: schedulers.includes(scheduler) ? scheduler : currentModel.defaults.scheduler,
        clipSkip: currentModel.family === "sdxl" || currentModel.family === "sd1" ? clampInt(clipSkip, currentModel.defaults.clipSkip, -1, 4) : -1,
        seed: Number.isFinite(seed) ? Math.max(-9007199254740991, Math.min(9007199254740991, Math.round(seed))) : -1,
        loras: selectedLoras.map((l) => ({ path: l.path, multiplier: Number.isFinite(l.multiplier) ? Math.round(Math.min(3, Math.max(-3, l.multiplier)) * 100) / 100 : 1, enabled: l.enabled !== false })),
        initImage, maskImage: isInpaint ? inpaintMaskDataUrl : null, refImages: refImgs,
        controlImage, controlStrength: controlStrengthOut, controlType: controlTypeOut,
        strength: isInpaint ? inpaintStrength : strength, preview: effectivePreview,
        hires: !isInpaint && hiresEnabled && hiresUpscalers.some((u) => u.name === hires.upscaler) ? { ...hires, enabled: true } : null,
        faceFix: cleanFace, handFix: cleanHand, vaeTiling, circularMode: isInpaint ? "none" : circularMode,
      },
    };
    if (activeJobId || postProcessStage || refineBusy || mcpRunning || submittingRef.current) setGenQueue((p) => [...p, job]);
    else await startQueuedGeneration(job);
  }, [
    currentModel, serverStatus.state, serverStatus.error, activeJobId, postProcessStage, refineBusy, mcpRunning, startQueuedGeneration,
    finalPrompt, finalNegativePrompt, positiveLayers, negativeLayers, layerJoiner, mode, inpaintTask, inpaintBaseSrc, inpaintBaseDataUrl, inpaintExpandedDataUrl, inpaintHasExpansion, inpaintMaskDataUrl,
    inpaintStrength, inpaintExportDims, vaeTiling, circularMode, effectiveSlots, width, height, steps, cfgScale, samplingMethod, scheduler,
    clipSkip, seed, selectedLoras, useInitImage, draftCanvasDataUrl, controlEnabled, controlNetId, controlUseSeparate,
    separateControlUrl, processedControlUrl, controlPreprocessor, controlPreprocessPending, controlPreprocessError, controlStrength,
    controlType, refImages, strength, previewMode, hires, hiresEnabled, faceFix, handFix, faceFixActive, handFixActive, t, samplers, schedulers, hiresUpscalers, catalog, pushError,
  ]);

  const inpaintSourceItem = useMemo<GalleryItem | null>(() => {
    if (!inpaintBaseSrc) return null;
    if (activeItem && sameAssetFile(inpaintBaseSrc, activeItem.filePath)) return activeItem;
    return gallery.find((g) => sameAssetFile(inpaintBaseSrc, g.filePath)) ?? null;
  }, [inpaintBaseSrc, activeItem, gallery]);
  const hasAutoInpaintInput = Boolean(inpaintSourceItem?.filePath || inpaintBaseDataUrl);

  const buildRefineDetailerOpts = () => {
    const mk = (active: boolean, base: DetailerOptions, model: string) =>
      active ? { ...base, enabled: true, model: model || null, promptOverride: stripPromptComments(resolveDetailerPrompt(base.promptOverride, base.promptLayerIds, positiveLayers, layerJoiner)) } : null;
    return {
      faceFix: mk(refineFaceActive, faceFix, resolvedRefineFaceModel),
      handFix: mk(refineHandActive, handFix, resolvedRefineHandModel),
    };
  };

  const livePreviewSrc = mcpRunning ? (mcpActivity?.previewB64 ?? null) : previewB64;
  const browsingDuringBusy = isBusy && browseWhileBusy;
  const showLivePreview = Boolean(livePreviewSrc) && !browsingDuringBusy;

  useEffect(() => {
    detailerCropsReqRef.current += 1; setDetailerCrops(null); setCropsBusy(false); setHoveredCrop(null);
  }, [mode, inpaintTask, activeItem?.filePath, inpaintBaseSrc, faceFixActive, handFixActive, refineFaceActive, refineHandActive, faceFix.model, handFix.model, refineFaceModel, refineHandModel, showLivePreview]);
  useEffect(() => { setHoveredCrop(null); }, [detailerCrops, activeCrop, cropsBusy]);

  useEffect(() => {
    if (!previewStageEl) { setPreviewStageSize({ w: 0, h: 0 }); return; }
    const measure = () => { const r = previewStageEl.getBoundingClientRect(); setPreviewStageSize({ w: r.width, h: r.height }); };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(previewStageEl);
    return () => ro.disconnect();
  }, [previewStageEl]);

  const handleDetectDetailerCrops = async () => {
    if (cropsBusy) return;
    if (isAutoInpaint) {
      if (!hasAutoInpaintInput) return;
      const opts = buildRefineDetailerOpts();
      if (opts.faceFix || opts.handFix) await runDetectCrops({ filePath: inpaintSourceItem?.filePath ?? null, imageDataUrl: inpaintBaseDataUrl }, opts.faceFix, opts.handFix);
      return;
    }
    if (!activeItem) return;
    const opts = { faceFix: faceFixActive ? faceFix : null, handFix: handFixActive ? handFix : null };
    if (opts.faceFix || opts.handFix) await runDetectCrops({ filePath: activeItem.filePath }, opts.faceFix, opts.handFix);
  };

  const handleRunRefine = async () => {
    if (!hasAutoInpaintInput || !currentModel || refineBusy || isBusy || unloadingModel || serverStatus.state !== "ready") return;
    if (!refineFaceActive && !refineHandActive && refineUpscaler === "None") return pushError("Enable Face Fix, Hand Fix, or pick an Upscaler.");
    setRefineBusy(true);
    detailerCropsReqRef.current += 1; setDetailerCrops(null); setCropsBusy(false); setHoveredCrop(null);
    try {
      const opts = buildRefineDetailerOpts();
      // Always generate/refine from current UI state, never implicitly from input image metadata.
      const refineSlots = { ...effectiveSlots };
      const refinePreview = previewMode === "tae" && !refineSlots.tae?.trim() ? "proj" : previewMode;
      if (refinePreview !== "tae") delete refineSlots.tae;
      setJobProgress(null); setRefinePreviewB64(null);
      const res = await api.refineImage({
        filePath: inpaintSourceItem?.filePath ?? null,
        imageDataUrl: inpaintSourceItem?.filePath ? null : inpaintBaseDataUrl,
        recipe: currentModel.recipeId, modelLabel: currentModel.label,
        modelSlots: refineSlots, prompt: finalPrompt.trim() || "masterpiece, best quality, detailed",
        negativePrompt: finalNegativePrompt,
        promptLayers: clonePromptLayers(positiveLayers), negativePromptLayers: clonePromptLayers(negativeLayers), promptLayerJoiner: layerJoiner,
        cfgScale, samplingMethod, scheduler,
        clipSkip, seed, loras: selectedLoras,
        faceFix: opts.faceFix, handFix: opts.handFix, upscaler: refineUpscaler !== "None" ? refineUpscaler : null, upscaleTileSize: 128,
        preview: refinePreview,
      });
      setGallery((prev) => [res.item, ...prev]); setPreviewB64(null);
      if (!browseWhileBusyRef.current) {
        setActiveItem(res.item);
        const url = galleryItemSrc(res.item);
        inpaintBaseSrcRef.current = url;
        setInpaintBaseSrc(url); setInpaintBaseDataUrl(null); setInpaintExpandedDataUrl(null);
        setInpaintStrokesCanvas(null); setInpaintMaskDataUrl(null);
        setInpaintPadding(ZERO_INPAINT_PADDING); setInpaintHasExpansion(false);
        setInpaintLatestResult(null); setInpaintViewMode("mask");
        fetchAsDataUrl(url).then((d) => { if (inpaintBaseSrcRef.current === url) setInpaintBaseDataUrl(d); }).catch(() => { /* keep src */ });
      }
      const summary = [
        refineFaceActive ? `${res.facesFixed} face${res.facesFixed === 1 ? "" : "s"}` : "",
        refineHandActive ? `${res.handsFixed} hand${res.handsFixed === 1 ? "" : "s"}` : "",
        res.upscaled ? `upscaled (${refineUpscaler})` : "",
      ].filter(Boolean).join(" · ");
      pushToast("success", `Done: ${summary}`);
    } catch (e) { pushError(String(e)); }
    finally { setRefineBusy(false); setJobProgress(null); }
  };

  const handleCancel = async () => { if (!activeJobId) return; try { await api.cancelJob(activeJobId); setJobStage("cancelling"); } catch { /* ignore */ } };

  // Editing history snapshot & tab synchronization
  const currentSnapshot = useMemo<EditorSnapshot>(() => ({
    selectedModelKey, slotOverrides, prompt, negativePrompt, positiveLayers, negativeLayers, layerJoiner,
    width, height, steps, cfgScale, samplingMethod, scheduler, clipSkip, seed, previewMode,
    hires, faceFix, handFix, selectedLoras, vaeTiling, circularMode, strength, useInitImage, controlEnabled,
    controlNetId, controlType, controlStrength, controlPreprocessor, cannyLow, cannyHigh, inpaintStrength, inpaintInvertMask, inpaintMaskFeather,
  }), [
    selectedModelKey, slotOverrides, prompt, negativePrompt, positiveLayers, negativeLayers, layerJoiner,
    width, height, steps, cfgScale, samplingMethod, scheduler, clipSkip, seed, previewMode,
    hires, faceFix, handFix, selectedLoras, vaeTiling, circularMode, strength, useInitImage, controlEnabled,
    controlNetId, controlType, controlStrength, controlPreprocessor, cannyLow, cannyHigh, inpaintStrength, inpaintInvertMask, inpaintMaskFeather,
  ]);
  const currentSnapshotKey = useMemo(() => JSON.stringify(currentSnapshot), [currentSnapshot]);
  const latestSnapshotRef = useRef(currentSnapshot); latestSnapshotRef.current = currentSnapshot;
  const latestSnapshotKeyRef = useRef(currentSnapshotKey); latestSnapshotKeyRef.current = currentSnapshotKey;

  const applySnapshotFields = useCallback((s: EditorSnapshot) => {
    setSelectedModelKey(s.selectedModelKey); setSlotOverrides(s.slotOverrides);
    setPositiveLayers(clonePromptLayers(s.positiveLayers)); setNegativeLayers(clonePromptLayers(s.negativeLayers));
    setLayerJoiner(s.layerJoiner); setWidth(s.width); setHeight(s.height); setSteps(s.steps); setCfgScale(s.cfgScale);
    setSamplingMethod(s.samplingMethod); setScheduler(s.scheduler); setClipSkip(s.clipSkip); setSeed(s.seed);
    setPreviewMode((prev) => normalizePreviewMode(s.previewMode, prev));
    setHires(s.hires); setFaceFix(s.faceFix); setHandFix(s.handFix); setSelectedLoras(s.selectedLoras);
    setVaeTiling(s.vaeTiling); setCircularMode(s.circularMode); setStrength(s.strength); setUseInitImage(s.useInitImage);
    setControlEnabled(s.controlEnabled); setControlNetId(s.controlNetId); setControlType(s.controlType); setControlStrength(s.controlStrength);
    setControlPreprocessor(s.controlPreprocessor); setCannyLow(s.cannyLow); setCannyHigh(s.cannyHigh);
    setInpaintStrength(s.inpaintStrength); setInpaintInvertMask(s.inpaintInvertMask); setInpaintMaskFeather(s.inpaintMaskFeather);
  }, []);

  const applyWorkspaceSnapshot = useCallback((next: EditorSnapshot) => {
    const s = cloneSnapshot(next);
    latestSnapshotRef.current = s; latestSnapshotKeyRef.current = JSON.stringify(s);
    isApplyingHistoryRef.current = false;
    applySnapshotFields(s);
  }, [applySnapshotFields]);

  const workspaceActionRef = useRef<(action: string, args: Record<string, unknown>) => unknown>(() => null);
  workspaceActionRef.current = (action, args) => {
    const tab = getActiveTab();
    if (!tab) throw new Error("No document tab is open in Sngtoo.");
    const buildContext = (snap: EditorSnapshot): WorkspaceContext => {
      const snapKey = JSON.stringify(snap);
      return {
        snapshot: snap, mode, createTab,
        tab: { id: tab.id, path: tab.path, fileName: tab.fileName, dirty: tab.savedKey !== null && snapKey !== tab.savedKey },
        models: parsedCatalog.models, loraEntries, loraDisplayNames, samplers, schedulers,
        hiresUpscalers, controlNets: parsedCatalog.controlNets, installedFaceModels, installedHandModels, t,
      };
    };
    const current = latestSnapshotRef.current;
    const ctx = buildContext(current);
    if (action === "get_workspace_state") return buildWorkspaceState(ctx);
    let next: EditorSnapshot;
    if (action === "set_prompt") next = applyPromptAction(current, args, ctx);
    else if (action === "set_loras") next = applyLorasAction(current, args, ctx);
    else if (action === "set_generation_params") next = applyParamsAction(current, args, ctx);
    else throw new Error(`Unknown workspace action: ${action}`);
    applyWorkspaceSnapshot(next);
    return buildWorkspaceState(buildContext(next));
  };

  const syncHistoryFlags = useCallback((activeKey?: string) => {
    if (tabsRef.current.length > 0) preserveAbandonedSessionRef.current = false;
    const activeId = activeTabIdRef.current;
    const metas: DocumentTabMeta[] = tabsRef.current.map((tab) => {
      const key = tab.id === activeId && activeKey !== undefined ? activeKey : tab.currentKey ?? tab.history?.presentKey ?? null;
      const h = tab.history;
      return { id: tab.id, path: tab.path, fileName: tab.fileName, dirty: tab.savedKey !== null && key !== tab.savedKey, canUndo: Boolean(h && (h.past.length > 0 || (key !== null && key !== h.presentKey))), canRedo: Boolean(h && h.future.length > 0) };
    });
    setTabs(metas);
    const active = metas.find((m) => m.id === activeId);
    setCanUndo(active?.canUndo ?? false); setCanRedo(active?.canRedo ?? false);
  }, []);

  const applySnapshot = useCallback((rawSnap: EditorSnapshot, preKey?: string) => {
    const s = cloneSnapshot(rawSnap), key = preKey ?? JSON.stringify(s);
    latestSnapshotRef.current = s; latestSnapshotKeyRef.current = key; isApplyingHistoryRef.current = true;
    applySnapshotFields(s);
    setHistoryApplySeq((n) => n + 1);
  }, [applySnapshotFields]);

  const applyAttachments = useCallback((att: TabAttachments) => {
    const n = cloneAttachments(att);
    setDraftSourceMode(n.draftSourceMode); setUploadedDraftUrl(n.uploadedDraftUrl); setDraftCanvasDataUrl(n.draftCanvasDataUrl);
    setSketchDataUrl(n.sketchDataUrl); setControlUseSeparate(n.controlUseSeparate); setSeparateControlUrl(n.separateControlUrl);
    setProcessedControlUrl(n.processedControlUrl); setRefImages(n.refImages); setInpaintBaseSrc(n.inpaintBaseSrc);
    setInpaintBaseDataUrl(n.inpaintBaseDataUrl?.startsWith("data:") ? n.inpaintBaseDataUrl : null); setInpaintExpandedDataUrl(null); setInpaintMaskDataUrl(n.inpaintMaskDataUrl); setInpaintStrokesCanvas(n.inpaintStrokesCanvas);
    setInpaintPadding(n.inpaintPadding); setInpaintHasExpansion(n.inpaintHasExpansion); setInpaintExportDims(n.inpaintExportDims);
    setInpaintLatestResult(null); setInpaintViewMode("mask");
  }, []);

  const captureTabUi = useCallback((tab: DocumentTab) => {
    tab.mode = modeRef.current; tab.createTab = createTabRef.current;
    if (sidebarScrollRef.current) tab.sidebarScrollTop = sidebarScrollRef.current.scrollTop;
    if (promptTextareaRef.current) tab.promptCursor = captureCursorState(promptTextareaRef.current);
    if (negativeTextareaRef.current) tab.negativeCursor = captureCursorState(negativeTextareaRef.current);
    tab.attachments = cloneAttachments(attachmentsRef.current);
  }, []);

  const pendingCursorRestoreRef = useRef(false);
  const restoreTabUi = useCallback((tab: DocumentTab) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (activeTabIdRef.current !== tab.id) return;
      if (sidebarScrollRef.current) sidebarScrollRef.current.scrollTop = tab.sidebarScrollTop;
      if (!promptTextareaRef.current && !negativeTextareaRef.current) { pendingCursorRestoreRef.current = true; return; }
      pendingCursorRestoreRef.current = false;
      restoreCursorState(promptTextareaRef.current, tab.promptCursor);
      restoreCursorState(negativeTextareaRef.current, tab.negativeCursor);
    }));
  }, []);

  useEffect(() => {
    if (mergedPreviewOnly || !pendingCursorRestoreRef.current) return;
    pendingCursorRestoreRef.current = false;
    const tab = getActiveTab(); if (tab) restoreTabUi(tab);
  }, [mergedPreviewOnly, restoreTabUi, getActiveTab]);

  const flushActiveHistory = useCallback(() => {
    if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
    const tab = getActiveTab(); if (!tab) return;
    captureTabUi(tab);
    const h = tab.history;
    if (h) {
      const k = latestSnapshotKeyRef.current; tab.currentKey = k;
      if (!isApplyingHistoryRef.current && k !== h.presentKey) {
        h.past = [...h.past, cloneSnapshot(h.present)].slice(-MAX_EDITOR_HISTORY);
        h.present = cloneSnapshot(latestSnapshotRef.current); h.presentKey = k; h.future = [];
      }
    }
    isApplyingHistoryRef.current = false; syncHistoryFlags();
  }, [captureTabUi, getActiveTab, syncHistoryFlags]);

  const loadTabIntoEditor = useCallback((tab: DocumentTab) => {
    if (!tab.history) return;
    isApplyingHistoryRef.current = true;
    setMode(tab.mode); setCreateTab(tab.createTab); applyAttachments(tab.attachments);
    applySnapshot(tab.history.present, tab.history.presentKey);
    tab.currentKey = tab.history.presentKey; syncHistoryFlags(tab.history.presentKey); restoreTabUi(tab);
  }, [applyAttachments, applySnapshot, restoreTabUi, syncHistoryFlags]);

  const switchToTab = useCallback((tabId: string) => {
    if (tabId === activeTabIdRef.current) return;
    const target = tabsRef.current.find((tb) => tb.id === tabId); if (!target) return;
    flushActiveHistory(); activeTabIdRef.current = tabId; setActiveTabId(tabId); loadTabIntoEditor(target);
  }, [flushActiveHistory, loadTabIntoEditor]);

  const appendAndActivateTab = useCallback((tab: DocumentTab) => {
    flushActiveHistory(); tabsRef.current = [...tabsRef.current, tab];
    activeTabIdRef.current = tab.id; setActiveTabId(tab.id); loadTabIntoEditor(tab);
  }, [flushActiveHistory, loadTabIntoEditor]);

  const cycleTab = useCallback((delta: number) => {
    const list = tabsRef.current;
    if (list.length < 2) return;
    const idx = list.findIndex((tb) => tb.id === activeTabIdRef.current);
    if (idx >= 0) switchToTab(list[(idx + delta + list.length) % list.length].id);
  }, [switchToTab]);

  const reorderTabs = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    const list = tabsRef.current, fromIdx = list.findIndex((tb) => tb.id === fromId), toIdx = list.findIndex((tb) => tb.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...list]; const [moved] = next.splice(fromIdx, 1); next.splice(toIdx, 0, moved);
    tabsRef.current = next; syncHistoryFlags();
  }, [syncHistoryFlags]);

  // Track edits in debounced per-tab history
  useEffect(() => {
    const snap = cloneSnapshot(currentSnapshot), key = currentSnapshotKey;
    const catalogDefaultsApplied = catalogDefaultsPendingRef.current;
    if (catalogDefaultsApplied) catalogDefaultsPendingRef.current = false;
    const tab = getActiveTab();
    if (!tab) return;
    if (!tab.history) { tab.history = { past: [], present: snap, presentKey: key, future: [] }; tab.savedKey = key; tab.currentKey = key; syncHistoryFlags(key); return; }
    const h = tab.history, previousKey = tab.currentKey;
    tab.currentKey = key;
    if (isApplyingHistoryRef.current) { isApplyingHistoryRef.current = false; syncHistoryFlags(key); return; }
    if (catalogDefaultsApplied && previousKey === h.presentKey && tab.savedKey === h.presentKey && !h.past.length && !h.future.length) {
      if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
      h.present = snap; h.presentKey = key; tab.savedKey = key; tab.currentKey = key; syncHistoryFlags(key); return;
    }
    if (key === h.presentKey) { if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; } syncHistoryFlags(key); return; }
    sessionPersistBlockedRef.current = false; h.future = []; syncHistoryFlags(key);
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null;
      const curTab = tabsRef.current.find((item) => item.id === tab.id), curH = curTab?.history;
      const latestKey = latestSnapshotKeyRef.current;
      if (!curTab || !curH || latestKey === curH.presentKey) return;
      curH.past = [...curH.past, curH.present].slice(-MAX_EDITOR_HISTORY);
      curH.present = cloneSnapshot(latestSnapshotRef.current); curH.presentKey = latestKey; curH.future = []; curTab.currentKey = latestKey;
      syncHistoryFlags(activeTabIdRef.current === curTab.id ? latestKey : undefined);
    }, HISTORY_DEBOUNCE_MS);
  }, [currentSnapshot, currentSnapshotKey, historyApplySeq, getActiveTab, syncHistoryFlags]);

  useEffect(() => () => { if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current); }, []);

  const handleUndo = useCallback(() => {
    const tab = getActiveTab(), h = tab?.history;
    if (!tab || !h) return;
    if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
    if (latestSnapshotKeyRef.current !== h.presentKey) {
      h.future = [...h.future, cloneSnapshot(latestSnapshotRef.current)];
      tab.currentKey = h.presentKey; applySnapshot(h.present, h.presentKey); syncHistoryFlags(h.presentKey); return;
    }
    if (!h.past.length) return;
    const prev = h.past[h.past.length - 1], prevKey = JSON.stringify(prev);
    h.past = h.past.slice(0, -1); h.future = [...h.future, h.present]; h.present = prev; h.presentKey = prevKey; tab.currentKey = prevKey;
    applySnapshot(prev, prevKey); syncHistoryFlags(prevKey);
  }, [applySnapshot, getActiveTab, syncHistoryFlags]);

  const handleRedo = useCallback(() => {
    const tab = getActiveTab(), h = tab?.history;
    if (!tab || !h || !h.future.length) return;
    if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
    const next = h.future[h.future.length - 1], nextKey = JSON.stringify(next);
    h.future = h.future.slice(0, -1); h.past = [...h.past, h.present].slice(-MAX_EDITOR_HISTORY);
    h.present = next; h.presentKey = nextKey; tab.currentKey = nextKey;
    applySnapshot(next, nextKey); syncHistoryFlags(nextKey);
  }, [applySnapshot, getActiveTab, syncHistoryFlags]);

  const buildSngtooDocument = useCallback((snap?: EditorSnapshot, m?: WorkspaceMode) =>
    snapshotToSngtooDocument(snap ?? latestSnapshotRef.current, m ?? modeRef.current, parsedCatalog.models), [parsedCatalog.models]);
  const buildBlankSnapshot = useCallback(() =>
    makeBlankSnapshot(latestSnapshotRef.current, parsedCatalog.models, Boolean(config?.vaeTiling), t), [parsedCatalog.models, config?.vaeTiling, t]);
  const buildSnapshotFromDocument = useCallback((d: Partial<SngtooDocument> & Record<string, unknown>, cur: EditorSnapshot) =>
    documentToSnapshot(d, cur, parsedCatalog.models, parsedCatalog.loras, modeRef.current, t), [parsedCatalog.models, parsedCatalog.loras, t]);

  const handleKeepExternalFileChange = useCallback(() => {
    if (externalReloading) return;
    const change = externalFileChangeRef.current;
    if (change) {
      const tab = tabsRef.current.find((item) => item.id === change.tabId);
      if (tab) tab.fileStamp = change.stamp;
    }
    setExternalWarning(null);
  }, [externalReloading, setExternalWarning]);

  const loadExternalFileChangeFromDisk = useCallback(async () => {
    const change = externalFileChangeRef.current;
    if (!change || externalReloading) return;
    const tab = tabsRef.current.find((item) => item.id === change.tabId);
    if (!tab?.path) { setExternalWarning(null); return; }
    setExternalReloading(true);
    try {
      const loaded = await api.readSngtooFile(tab.path);
      const curTab = tabsRef.current.find((item) => item.id === change.tabId);
      if (!curTab) { setExternalWarning(null); return; }
      const { snapshot, docMode, modelMissingName } = buildSnapshotFromDocument(loaded.data, curTab.history?.present ?? latestSnapshotRef.current);
      const history = makeTabHistory(snapshot);
      if (historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
      curTab.history = history; curTab.savedKey = history.presentKey; curTab.currentKey = history.presentKey;
      curTab.mode = docMode; curTab.fileStamp = loaded.stamp ?? change.stamp;
      if (curTab.id === activeTabIdRef.current) { isApplyingHistoryRef.current = false; loadTabIntoEditor(curTab); }
      else syncHistoryFlags();
      setExternalWarning(null);
      showApplyFeedback(modelMissingName ? t.applyModelMissing.replace("{model}", modelMissingName) : t.fileReloaded.replace("{name}", loaded.fileName), Boolean(modelMissingName));
    } catch (e) {
      const curTab = tabsRef.current.find((item) => item.id === change.tabId);
      if (curTab) curTab.fileStamp = change.stamp;
      setExternalWarning(null);
      pushError(String(e));
    } finally { setExternalReloading(false); }
  }, [buildSnapshotFromDocument, externalReloading, loadTabIntoEditor, pushError, setExternalWarning, showApplyFeedback, syncHistoryFlags, t.applyModelMissing, t.fileReloaded]);

  const handleNewDocument = useCallback(() => {
    if (restoreLoadingRef.current) return;
    setOpenMenu(null);
    if (!sessionRestoreDoneRef.current) abandonSessionRestore();
    if (!bootSettledRef.current) { setPendingWelcomeAction({ kind: "new" }); return; }
    const history = makeTabHistory(buildBlankSnapshot());
    appendAndActivateTab(createDocumentTab({ mode: "create", createTab: "prompt", history, savedKey: history.presentKey, currentKey: history.presentKey }));
    showApplyFeedback(t.docCreated);
  }, [abandonSessionRestore, buildBlankSnapshot, appendAndActivateTab, showApplyFeedback, t.docCreated]);

  const openSngtooDocument = useCallback((loaded: { path: string | null; fileName: string; stamp?: FileStamp | null; data: Partial<SngtooDocument> & Record<string, unknown> }) => {
    if (loaded.path) { const ex = findTabByPath(loaded.path); if (ex) return switchToTab(ex.id); }
    const { snapshot, docMode, modelMissingName } = buildSnapshotFromDocument(loaded.data, latestSnapshotRef.current);
    const history = makeTabHistory(snapshot);
    const tab = createDocumentTab({ path: loaded.path, fileName: loaded.fileName, history, savedKey: history.presentKey, currentKey: history.presentKey, mode: docMode, createTab: "prompt", fileStamp: loaded.path ? loaded.stamp ?? null : null });
    const only = tabsRef.current.length === 1 ? tabsRef.current[0] : null;
    if (only) captureTabUi(only);
    if (only?.history && !only.path && only.savedKey === only.currentKey && only.currentKey === only.history.presentKey && only.currentKey === latestSnapshotKeyRef.current &&
        !only.history.past.length && !only.history.future.length && only.mode === "create" && only.createTab === "prompt" &&
        JSON.stringify(only.attachments) === JSON.stringify(createDefaultAttachments())) {
      tabsRef.current = [];
    }
    appendAndActivateTab(tab);
    if (loaded.path) pushRecentFile(loaded.path);
    showApplyFeedback(modelMissingName ? t.applyModelMissing.replace("{model}", modelMissingName) : t.docOpened.replace("{name}", loaded.fileName), Boolean(modelMissingName));
  }, [appendAndActivateTab, buildSnapshotFromDocument, captureTabUi, pushRecentFile, showApplyFeedback, switchToTab, t.applyModelMissing, t.docOpened]);

  const openSngtooFromPath = useCallback(async (path: string) => {
    if (restoreLoadingRef.current) return;
    setOpenMenu(null);
    if (!sessionRestoreDoneRef.current) abandonSessionRestore();
    if (!bootSettledRef.current) { setPendingWelcomeAction({ kind: "openPath", path }); return; }
    try {
      const ex = findTabByPath(path); if (ex) return switchToTab(ex.id);
      openSngtooDocument(await api.readSngtooFile(path));
    } catch (e) { pushError(String(e)); }
  }, [abandonSessionRestore, openSngtooDocument, switchToTab, pushError]);

  const handleOpenDocument = useCallback(async () => {
    if (docDialogOpenRef.current || restoreLoadingRef.current) return;
    if (!sessionRestoreDoneRef.current) abandonSessionRestore();
    setOpenMenu(null); docDialogOpenRef.current = true;
    try {
      const active = getActiveTab();
      const picked = await api.pickSngtooOpenPaths(active?.path ? parentDirFromPath(active.path) : config?.outputDir ?? null);
      if (!picked.length) return;
      if (!bootSettledRef.current) { enqueuePendingLaunchFiles(picked); return; }
      for (const path of picked) await openSngtooFromPath(path);
    } catch (e) { pushError(String(e)); }
    finally { docDialogOpenRef.current = false; }
  }, [abandonSessionRestore, config?.outputDir, enqueuePendingLaunchFiles, getActiveTab, openSngtooFromPath, pushError]);

  useEffect(() => {
    if (!bootSettled || !pendingWelcomeAction) return;
    const action = pendingWelcomeAction;
    setPendingWelcomeAction(null);
    if (action.kind === "new") handleNewDocument();
    else void openSngtooFromPath(action.path);
  }, [bootSettled, pendingWelcomeAction, handleNewDocument, openSngtooFromPath]);

  const saveDocumentTab = useCallback(async (tabId: string, saveAs = false): Promise<boolean> => {
    const tab = tabsRef.current.find((item) => item.id === tabId);
    if (!tab || savingDocRef.current || docDialogOpenRef.current) return false;
    setOpenMenu(null); docDialogOpenRef.current = true; savingDocRef.current = true; setSavingDoc(true);
    try {
      let targetPath = saveAs ? null : tab.path;
      if (!targetPath) {
        targetPath = await api.pickSngtooSavePath(tab.fileName ?? "Untitled.sngtoo", tab.path ? parentDirFromPath(tab.path) : config?.outputDir ?? null);
        if (!targetPath) return false;
      }
      const wasActive = tab.id === activeTabIdRef.current;
      const snap = wasActive ? latestSnapshotRef.current : tab.history?.present ?? latestSnapshotRef.current;
      const savedKey = wasActive ? latestSnapshotKeyRef.current : tab.history?.presentKey ?? JSON.stringify(snap);
      const saved = await api.writeSngtooFile(targetPath, buildSngtooDocument(snap, wasActive ? modeRef.current : tab.mode));
      tab.path = saved.path; tab.fileName = saved.fileName; tab.savedKey = savedKey; tab.fileStamp = saved.stamp ?? null;
      if (externalFileChangeRef.current?.tabId === tab.id) setExternalWarning(null);
      const stillActive = tab.id === activeTabIdRef.current;
      tab.currentKey = stillActive ? latestSnapshotKeyRef.current : (tab.history?.presentKey ?? savedKey);
      syncHistoryFlags(stillActive ? latestSnapshotKeyRef.current : undefined);
      pushRecentFile(saved.path);
      showApplyFeedback(t.docSaved.replace("{name}", saved.fileName));
      return true;
    } catch (e) { pushError(String(e)); return false; }
    finally { docDialogOpenRef.current = false; savingDocRef.current = false; setSavingDoc(false); }
  }, [buildSngtooDocument, config?.outputDir, pushRecentFile, setExternalWarning, showApplyFeedback, syncHistoryFlags, t.docSaved, pushError]);

  const handleSaveDocument = useCallback((saveAs = false) => saveDocumentTab(activeTabIdRef.current, saveAs), [saveDocumentTab]);

  const closeTabNow = useCallback((tabId: string) => {
    const list = tabsRef.current, idx = list.findIndex((tb) => tb.id === tabId);
    if (idx < 0) return;
    if (externalFileChangeRef.current?.tabId === tabId) setExternalWarning(null);
    const tab = list[idx], isActive = tab.id === activeTabIdRef.current;
    if (isActive && historyTimerRef.current !== null) { window.clearTimeout(historyTimerRef.current); historyTimerRef.current = null; }
    const curKey = isActive ? latestSnapshotKeyRef.current : tab.currentKey ?? tab.history?.presentKey ?? null;
    const dirty = tab.savedKey !== null && curKey !== tab.savedKey;
    const draftSnap = isActive ? latestSnapshotRef.current : tab.history?.present ?? null;
    closedTabsRef.current = [...closedTabsRef.current, {
      path: tab.path, fileName: tab.fileName, mode: isActive ? modeRef.current : tab.mode, createTab: isActive ? createTabRef.current : tab.createTab, dirty,
      draft: (!tab.path || dirty) && draftSnap ? cloneSnapshot(draftSnap) : undefined,
      attachments: toPersistedAttachments(isActive ? attachmentsRef.current : tab.attachments),
    }].slice(-MAX_CLOSED_TABS);
    const remaining = list.filter((item) => item.id !== tabId);
    if (!remaining.length) {
      tabsRef.current = []; activeTabIdRef.current = ""; setActiveTabId("");
      isApplyingHistoryRef.current = false; setOpenMenu(null); setContextMenu(null); setShowComponents(false); setShowPromptHelp(false);
      syncHistoryFlags(); return;
    }
    tabsRef.current = remaining;
    if (isActive) { const nextTab = remaining[Math.min(idx, remaining.length - 1)]; activeTabIdRef.current = nextTab.id; setActiveTabId(nextTab.id); loadTabIntoEditor(nextTab); }
    else syncHistoryFlags();
  }, [loadTabIntoEditor, setExternalWarning, syncHistoryFlags]);

  const requestCloseTab = useCallback((tabId: string) => {
    setOpenMenu(null);
    const tab = tabsRef.current.find((item) => item.id === tabId); if (!tab) return;
    const key = tab.id === activeTabIdRef.current ? latestSnapshotKeyRef.current : tab.currentKey ?? tab.history?.presentKey ?? null;
    if (tab.savedKey !== null && key !== tab.savedKey) setCloseConfirmTabId(tabId); else closeTabNow(tabId);
  }, [closeTabNow]);

  const reopenClosedTab = useCallback(async () => {
    const entry = closedTabsRef.current[closedTabsRef.current.length - 1];
    if (!entry) return;
    closedTabsRef.current = closedTabsRef.current.slice(0, -1); setOpenMenu(null);
    try {
      if (entry.path) { const ex = findTabByPath(entry.path); if (ex) return switchToTab(ex.id); }
      if (entry.draft) {
        const history = makeTabHistory(entry.draft);
        appendAndActivateTab(createDocumentTab({
          path: entry.path, fileName: entry.fileName ?? (entry.path ? fileNameFromPath(entry.path) : null),
          history, savedKey: entry.dirty ? RESTORED_DIRTY_KEY : history.presentKey, currentKey: history.presentKey,
          mode: entry.mode, createTab: entry.createTab, attachments: fromPersistedAttachments(entry.attachments),
        }));
      } else if (entry.path) {
        const loaded = await api.readSngtooFile(entry.path);
        const { snapshot, docMode, modelMissingName } = buildSnapshotFromDocument(loaded.data, latestSnapshotRef.current);
        const history = makeTabHistory(snapshot);
        appendAndActivateTab(createDocumentTab({
          path: loaded.path, fileName: loaded.fileName, history, savedKey: history.presentKey, currentKey: history.presentKey,
          mode: docMode, createTab: entry.createTab, attachments: fromPersistedAttachments(entry.attachments),
          fileStamp: loaded.stamp ?? null,
        }));
        if (modelMissingName) showApplyFeedback(t.applyModelMissing.replace("{model}", modelMissingName), true);
      }
    } catch (e) { closedTabsRef.current = [...closedTabsRef.current, entry].slice(-MAX_CLOSED_TABS); pushError(String(e)); }
  }, [appendAndActivateTab, buildSnapshotFromDocument, showApplyFeedback, switchToTab, t.applyModelMissing, pushError]);

  const restoreSession = useCallback(async (session: PersistedSession) => {
    const fallback = latestSnapshotRef.current, restored: { tab: DocumentTab; index: number }[] = [], seenPaths = new Set<string>();
    let missingModelName: string | null = null;
    const pushRestored = (index: number, tab: DocumentTab) => {
      if (tab.path) { const n = normalizeFilePath(tab.path); if (seenPaths.has(n)) return; seenPaths.add(n); }
      restored.push({ index, tab });
    };
    for (let i = 0; i < session.tabs.length; i++) {
      if (sessionRestoreAbandonedRef.current) return;
      const entry = session.tabs[i];
      const entryMode = normalizeWorkspaceMode(entry.mode) ?? "create";
      const entryCreateTab = isCreateTab(entry.createTab) ? entry.createTab : "prompt";
      if (entry.draft) {
        const raw = entry.draft as unknown as Record<string, unknown>;
        const { snapshot, modelMissingName } = buildSnapshotFromDocument({
          ...raw, modelKey: raw.selectedModelKey, modelName: typeof raw.selectedModelKey === "string" ? raw.selectedModelKey : undefined,
          loras: raw.selectedLoras, img2imgStrength: raw.strength, promptLayers: raw.positiveLayers, negativePromptLayers: raw.negativeLayers, promptLayerJoiner: raw.layerJoiner,
        } as Partial<SngtooDocument> & Record<string, unknown>, fallback);
        if (!missingModelName && modelMissingName) missingModelName = modelMissingName;
        const history = makeTabHistory(snapshot);
        pushRestored(i, createDocumentTab({
          path: entry.path ?? null, fileName: entry.fileName ?? (entry.path ? fileNameFromPath(entry.path) : null),
          history, savedKey: entry.dirty ? RESTORED_DIRTY_KEY : history.presentKey, currentKey: history.presentKey,
          mode: entryMode, createTab: entryCreateTab, attachments: fromPersistedAttachments(entry.attachments),
        }));
      } else if (entry.path) {
        try {
          const loaded = await api.readSngtooFile(entry.path);
          if (sessionRestoreAbandonedRef.current) return;
          const { snapshot, modelMissingName } = buildSnapshotFromDocument(loaded.data, fallback);
          if (!missingModelName && modelMissingName) missingModelName = modelMissingName;
          const history = makeTabHistory(snapshot);
          pushRestored(i, createDocumentTab({ path: loaded.path, fileName: loaded.fileName, history, savedKey: history.presentKey, currentKey: history.presentKey, mode: entryMode, createTab: entryCreateTab, attachments: fromPersistedAttachments(entry.attachments), fileStamp: loaded.stamp ?? null }));
        } catch { /* skip missing file */ }
      }
    }
    if (!restored.length || sessionRestoreAbandonedRef.current) return;
    const chosen = restored.find((e) => e.index === session.activeIndex) ?? restored[0];
    tabsRef.current = restored.map((e) => e.tab); activeTabIdRef.current = chosen.tab.id; setActiveTabId(chosen.tab.id); loadTabIntoEditor(chosen.tab);
    if (missingModelName) showApplyFeedback(t.applyModelMissing.replace("{model}", missingModelName), true);
  }, [buildSnapshotFromDocument, loadTabIntoEditor, showApplyFeedback, t.applyModelMissing]);

  useEffect(() => {
    if (!restoreLoading) return;
    const timer = window.setTimeout(() => setRestoreTimedOut(true), RESTORE_LOADING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [restoreLoading]);

  useEffect(() => {
    let alive = true;
    api.readSession().then(async (raw) => {
      if (!alive) return;
      let parsed = parsePersistedSession(raw);
      try {
        const legacy = localStorage.getItem("sngtoo.session");
        if (legacy !== null) { localStorage.removeItem("sngtoo.session"); if (!parsed) { parsed = parsePersistedSession(JSON.parse(legacy)); if (parsed) await api.writeSession(parsed); } }
      } catch { /* ignore */ }
      if (alive && !sessionRestoreAbandonedRef.current) pendingSessionRef.current = parsed;
    }).catch(() => {}).finally(() => { if (alive) setSessionLoadDone(true); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!configSettled || !sessionLoadDone || sessionRestoreStartedRef.current) return;
    const pending = pendingSessionRef.current;
    const shouldRestore = config?.restoreSessionOnLaunch !== false;
    sessionPersistBlockedRef.current = !shouldRestore;
    if (!shouldRestore || !pending) { sessionRestoreStartedRef.current = true; setSessionRestoreDone(true); return; }
    setRestoreExpected(true);
    if (!bootDataReady) return;
    sessionRestoreStartedRef.current = true;
    pendingSessionRef.current = null;
    void (async () => {
      try {
        if (catalog) await restoreSession(pending);
        else sessionPersistBlockedRef.current = true;
      } finally { setSessionRestoreDone(true); }
    })();
  }, [configSettled, bootDataReady, catalog, sessionLoadDone, config, restoreSession]);

  const buildPersistedSession = useCallback((): PersistedSession => {
    const activeId = activeTabIdRef.current;
    const persistedTabs: PersistedSessionTab[] = tabsRef.current.map((tab) => {
      const isAct = tab.id === activeId;
      const key = isAct ? latestSnapshotKeyRef.current : tab.currentKey ?? tab.history?.presentKey ?? null;
      const dirty = tab.savedKey !== null && key !== tab.savedKey;
      const snap = isAct ? latestSnapshotRef.current : tab.history?.present ?? null;
      return {
        path: tab.path, fileName: tab.fileName, mode: isAct ? modeRef.current : tab.mode, createTab: isAct ? createTabRef.current : tab.createTab, dirty,
        ...((!tab.path || dirty) && snap ? { draft: cloneSnapshot(snap) } : {}),
        attachments: toPersistedAttachments(isAct ? attachmentsRef.current : tab.attachments),
      };
    });
    return { version: 1, tabs: persistedTabs, activeIndex: Math.max(0, tabsRef.current.findIndex((tb) => tb.id === activeId)) };
  }, []);

  const persistSessionNow = useCallback(async () => {
    if (!sessionRestoreDoneRef.current || sessionPersistBlockedRef.current) return;
    if (tabsRef.current.length === 0 && preserveAbandonedSessionRef.current) return;
    await api.writeSession(buildPersistedSession());
  }, [buildPersistedSession]);
  const persistSession = useCallback(() => { void persistSessionNow().catch(() => {}); }, [persistSessionNow]);

  useEffect(() => {
    if (!sessionRestoreDone) return;
    const timer = window.setTimeout(persistSession, 300);
    return () => window.clearTimeout(timer);
  }, [
    sessionRestoreDone, currentSnapshotKey, activeTabId, tabs, mode, createTab, persistSession,
    draftSourceMode, uploadedDraftUrl, draftCanvasDataUrl, sketchDataUrl, controlUseSeparate,
    separateControlUrl, processedControlUrl, refImages, inpaintBaseSrc, inpaintBaseDataUrl,
    inpaintMaskDataUrl, inpaintPadding, inpaintHasExpansion, inpaintExportDims,
  ]);

  const getUnsavedTabIds = useCallback(() => {
    const activeId = activeTabIdRef.current;
    return tabsRef.current.filter((tb) => {
      if (tb.savedKey === null) return false;
      const k = tb.id === activeId ? latestSnapshotKeyRef.current : (tb.currentKey ?? tb.history?.presentKey ?? null);
      return k !== null && k !== tb.savedKey;
    }).map((tb) => tb.id);
  }, []);

  const quitNow = useCallback(async () => {
    try { await persistSessionNow(); } catch { /* ignore */ }
    closeWindowConfirmedRef.current = true;
    await getCurrentWindow().destroy();
  }, [persistSessionNow]);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null, disposed = false, closing = false;
    win.onCloseRequested(async (ev) => {
      ev.preventDefault();
      if (closing) return;
      if (!closeWindowConfirmedRef.current && getUnsavedTabIds().length) { setCloseWindowConfirm(true); return; }
      closing = true;
      try { await persistSessionNow(); } catch { /* ignore */ }
      if (!disposed) await win.destroy();
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [persistSessionNow, getUnsavedTabIds]);

  useEffect(() => {
    if (!catalog || !bootSettled || !pendingLaunchFiles.length) return;
    const [first, ...rest] = pendingLaunchFiles; setPendingLaunchFiles(rest);
    void openSngtooFromPath(first);
  }, [catalog, bootSettled, pendingLaunchFiles, openSngtooFromPath]);

  useEffect(() => {
    if (!catalog || !bootSettled || !pendingDroppedDocuments.length) return;
    const [first, ...rest] = pendingDroppedDocuments; setPendingDroppedDocuments(rest);
    openSngtooDocument({ path: null, fileName: first.fileName, data: first.data });
  }, [catalog, bootSettled, pendingDroppedDocuments, openSngtooDocument]);

  useEffect(() => {
    let disposed = false, unlisten: (() => void) | null = null;
    const accept = (paths: string[]) => {
      if (!paths.length) return;
      if (!sessionRestoreDoneRef.current && restoreTimedOutRef.current) abandonSessionRestore();
      enqueuePendingLaunchFiles(paths);
    };
    const drain = (fb?: string) => api.takePendingOpenFiles()
      .then((ps) => { if (!disposed) accept(ps.length ? ps : fb ? [fb] : []); })
      .catch(() => { if (!disposed && fb) accept([fb]); });
    listen<string>("open-sngtoo-file", (ev) => drain(typeof ev.payload === "string" && ev.payload ? ev.payload : undefined))
      .then((fn) => { if (disposed) fn(); else { unlisten = fn; drain(); } }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [abandonSessionRestore, enqueuePendingLaunchFiles]);

  useEffect(() => {
    const onDragOver = (e: DragEvent) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      const files = e.dataTransfer?.files; if (!files?.length) return;
      e.preventDefault();
      const sngtooFiles = Array.from(files).filter((f) => f.name.toLowerCase().endsWith(".sngtoo"));
      if (!sngtooFiles.length) return;
      void Promise.all(sngtooFiles.map(async (f) => {
        try {
          const raw = await f.text();
          const data: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
          if (!isPlainObject(data)) throw new Error("Invalid .sngtoo file: root must be a JSON object");
          return { fileName: f.name || "Untitled.sngtoo", data: data as Partial<SngtooDocument> & Record<string, unknown> };
        } catch (err) {
          pushError(`Invalid .sngtoo file (${f.name}): ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      })).then((docs) => {
        const valid = docs.filter((d): d is { fileName: string; data: Partial<SngtooDocument> & Record<string, unknown> } => d !== null);
        if (!valid.length) return;
        if (!sessionRestoreDoneRef.current && restoreTimedOutRef.current) abandonSessionRestore();
        setPendingDroppedDocuments((prev) => [...prev, ...valid]);
      });
    };
    window.addEventListener("dragover", onDragOver); window.addEventListener("drop", onDrop);
    return () => { window.removeEventListener("dragover", onDragOver); window.removeEventListener("drop", onDrop); };
  }, [abandonSessionRestore, pushError]);

  useEffect(() => {
    let alive = true, inFlight = false;
    const check = async () => {
      if (inFlight || !sessionRestoreDoneRef.current) return;
      const tabs = tabsRef.current.filter((tab) => tab.path);
      if (!tabs.length) return;
      inFlight = true;
      try {
        const bases = tabs.map((tab) => tab.fileStamp);
        const stamps = await api.getSngtooFileStamps(tabs.map((tab) => tab.path!));
        if (!alive) return;
        for (let i = 0; i < tabs.length; i++) {
          const tab = tabs[i], stamp = stamps[i], base = bases[i];
          if (!stamp || !tabsRef.current.includes(tab)) continue;
          if (!base) { if (!tab.fileStamp) tab.fileStamp = stamp; continue; }
          if (!tab.fileStamp || fileStampKey(tab.fileStamp) !== fileStampKey(base)) continue;
          if (fileStampKey(base) === fileStampKey(stamp)) continue;
          if (externalFileChangeRef.current) break;
          const keyNow = tab.id === activeTabIdRef.current ? latestSnapshotKeyRef.current : tab.currentKey ?? tab.history?.presentKey ?? null;
          const dirty = tab.savedKey !== null && keyNow !== tab.savedKey;
          setExternalWarning({ tabId: tab.id, fileName: tab.fileName ?? fileNameFromPath(tab.path!), stamp, dirty });
          break;
        }
      } catch { /* ignore transient stamp errors */ }
      finally { inFlight = false; }
    };
    const timer = window.setInterval(() => void check(), 2000);
    void check();
    return () => { alive = false; window.clearInterval(timer); };
  }, [setExternalWarning]);

  // Global keyboard shortcuts
  useEffect(() => {
    const isEditable = (el: HTMLElement | null) => el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.tagName === "SELECT" || Boolean(el?.isContentEditable);
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey, key = e.key.toLowerCase();
      const modalOpen = showSettings || showLoraBrowser || showMcp || interrogateState.open || showUpdateModal || lightboxOpen || Boolean(promptViewerItem) || Boolean(closeConfirmTabId) || closeWindowConfirm || Boolean(externalFileChange);
      const target = e.target as HTMLElement | null;
      const inOtherField = target !== promptTextareaRef.current && target !== negativeTextareaRef.current && isEditable(target);
      const hasDoc = tabsRef.current.length > 0;

      if (mod && !modalOpen) {
        if (e.key === "Enter" && hasDoc && (mode === "create" || mode === "img2img" || inpaintCanvasMode)) { e.preventDefault(); void handleGenerate(); }
        else if (key === "s" && hasDoc) { e.preventDefault(); void handleSaveDocument(e.shiftKey); }
        else if (key === "o") { e.preventDefault(); void handleOpenDocument(); }
        else if (key === "n") { e.preventDefault(); handleNewDocument(); }
        else if (key === "w" && hasDoc) { e.preventDefault(); requestCloseTab(activeTabIdRef.current); }
        else if (key === "tab" && hasDoc) { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
        else if (key === "t" && e.shiftKey) { e.preventDefault(); void reopenClosedTab(); }
        else if (key === "z" && !e.shiftKey && hasDoc && !e.defaultPrevented && !inOtherField) { e.preventDefault(); handleUndo(); }
        else if ((key === "y" || (key === "z" && e.shiftKey)) && hasDoc && !e.defaultPrevented && !inOtherField) { e.preventDefault(); handleRedo(); }
      } else if (e.key === "Escape") {
        if (externalFileChange) { if (!externalReloading) handleKeepExternalFileChange(); return; }
        if (closeWindowConfirm) { if (!savingDocRef.current) setCloseWindowConfirm(false); return; }
        if (closeConfirmTabId) { if (!savingDocRef.current) setCloseConfirmTabId(null); return; }
        if (showUpdateModal) { if (updateStatus !== "downloading" && updateStatus !== "installing") setShowUpdateModal(false); return; }
        if (showLoraBrowser || interrogateState.open) return;
        if (promptViewerItem) return setPromptViewerItem(null);
        if (openMenu) menuTriggerRefs.current[openMenu]?.focus();
        const hadPop = showComponents || showMcp || showPromptHelp || openMenu !== null || contextMenu !== null;
        setShowComponents(false); setShowMcp(false); setShowPromptHelp(false); setOpenMenu(null); setContextMenu(null);
        if (!hadPop && !lightboxOpen && !showSettings && !isEditable(target) && !isBusy && (activeItem || previewB64) && mode !== "gallery") {
          setActiveItem(null); setPreviewB64(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleGenerate, handleSaveDocument, handleOpenDocument, handleNewDocument, handleUndo, handleRedo, requestCloseTab, cycleTab, reopenClosedTab,
    mode, activeItem, previewB64, isBusy, lightboxOpen, showSettings, showLoraBrowser, interrogateState.open, showUpdateModal, updateStatus, closeConfirmTabId, closeWindowConfirm, showComponents, showMcp, showPromptHelp, promptViewerItem, openMenu, contextMenu,
    externalFileChange, externalReloading, handleKeepExternalFileChange,
  ]);

  useEffect(() => {
    if (!openMenu && !showPromptHelp) return;
    const onDown = (e: MouseEvent) => {
      if (openMenu && menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) setOpenMenu(null);
      if (showPromptHelp && promptHelpRef.current && !promptHelpRef.current.contains(e.target as Node)) setShowPromptHelp(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [openMenu, showPromptHelp]);

  const prevOpenMenuRef = useRef<typeof openMenu>(null);
  useEffect(() => {
    const prev = prevOpenMenuRef.current;
    prevOpenMenuRef.current = openMenu;
    menuTypeaheadRef.current = { text: "", at: 0 };
    if (prev && openMenu === null) {
      const trigger = menuTriggerRefs.current[prev];
      const active = document.activeElement;
      const modalOpen = document.querySelector('[role="dialog"],[role="alertdialog"]');
      if (trigger && !modalOpen && (!active || active === document.body)) trigger.focus();
    }
  }, [openMenu, recentSubOpen]);

  useEffect(() => { if (!activeItem && lightboxOpen) setLightboxOpen(false); }, [activeItem, lightboxOpen]);

  // Gallery item helpers
  const openInInpaint = async (item: GalleryItem, task: InpaintTask = "mask") => {
    const url = galleryItemSrc(item);
    inpaintBaseSrcRef.current = url;
    setInpaintBaseSrc(url); setInpaintBaseDataUrl(null); setInpaintExpandedDataUrl(null); setInpaintMaskDataUrl(null); setInpaintStrokesCanvas(null);
    setInpaintPadding({ top: 0, bottom: 0, left: 0, right: 0 }); setInpaintHasExpansion(false); setInpaintExportDims(null);
    setInpaintLatestResult(null); setInpaintViewMode("mask");
    if (item.meta) {
      setWidth(item.meta.width); setHeight(item.meta.height);
    }
    setInpaintTask(task);
    setInpaintTab(task === "auto" ? "fix" : "prompt");
    setMode("inpaint");
    try {
      const dataUrl = await fetchAsDataUrl(url);
      if (inpaintBaseSrcRef.current === url) setInpaintBaseDataUrl(dataUrl);
    } catch (e) { if (inpaintBaseSrcRef.current === url) pushError(String(e)); }
  };

  const handleUploadInpaintImage = useCallback((dataUrl: string, w: number, h: number) => {
    setInpaintBaseSrc(dataUrl); setInpaintBaseDataUrl(dataUrl); setInpaintExpandedDataUrl(null); setInpaintStrokesCanvas(null); setInpaintMaskDataUrl(null);
    setInpaintPadding({ top: 0, bottom: 0, left: 0, right: 0 }); setInpaintHasExpansion(false); setInpaintExportDims({ w, h });
    setInpaintLatestResult(null); setInpaintViewMode("mask");
    setWidth(Math.round(w / 64) * 64 || 1024); setHeight(Math.round(h / 64) * 64 || 1024);
  }, []);

  const handleClearInpaintImage = useCallback(() => {
    setInpaintBaseSrc(null); setInpaintBaseDataUrl(null); setInpaintExpandedDataUrl(null); setInpaintStrokesCanvas(null); setInpaintMaskDataUrl(null);
    setInpaintPadding({ top: 0, bottom: 0, left: 0, right: 0 }); setInpaintHasExpansion(false); setInpaintExportDims(null);
    setInpaintLatestResult(null); setInpaintViewMode("mask");
    setDetailerCrops(null); setHoveredCrop(null);
  }, []);

  const sendToImg2Img = async (item: GalleryItem) => {
    try {
      const dataUrl = await fetchAsDataUrl(galleryItemSrc(item));
      setUploadedDraftUrl(dataUrl); setDraftCanvasDataUrl(dataUrl); setDraftSourceMode("image"); setUseInitImage(true);
      setMode("img2img"); setCreateTab("prompt");
    } catch (e) { pushError(String(e)); }
  };

  const openMetaInNewFile = useCallback((m: GenerationMeta, item?: GalleryItem | null) => {
    const primaryId = m.modelSlots?.diffusion_model ?? m.modelSlots?.model;
    const found = (primaryId ? parsedCatalog.models.find((x) => x.fileId === primaryId) : undefined)
      ?? (m.modelLabel ? parsedCatalog.models.find((x) => x.label.toLowerCase() === m.modelLabel.toLowerCase() && (!m.recipe || x.recipeId === m.recipe))
        ?? parsedCatalog.models.find((x) => x.label.toLowerCase() === m.modelLabel.toLowerCase()) : undefined);
    const overrides: Record<string, string> = {};
    if (found) {
      const allowed = new Set<string>([found.primarySlot, ...found.componentSlotIds.filter((s) => s !== "tae")]);
      for (const [k, v] of Object.entries(m.modelSlots ?? {})) if (allowed.has(k) && v) overrides[k] = v;
    }
    let w = m.baseWidth && m.baseHeight ? m.baseWidth : m.width;
    let h = m.baseWidth && m.baseHeight ? m.baseHeight : m.height;
    if (!(m.baseWidth && m.baseHeight) && m.hires?.enabled && m.hires.scale > 1) {
      w = Math.max(256, Math.round(m.width / m.hires.scale / 64) * 64); h = Math.max(256, Math.round(m.height / m.hires.scale / 64) * 64);
    }
    const { snapshot, docMode, modelMissingName } = buildSnapshotFromDocument({
      mode: "create", modelKey: found?.key, modelName: m.modelLabel, slotOverrides: overrides,
      prompt: m.prompt ?? "", negativePrompt: m.negativePrompt ?? "", promptLayers: m.promptLayers, negativePromptLayers: m.negativePromptLayers,
      promptLayerJoiner: m.promptLayerJoiner, width: w, height: h, steps: m.steps, cfgScale: m.cfgScale, samplingMethod: m.samplingMethod,
      scheduler: m.scheduler, clipSkip: m.clipSkip, seed: m.seed,
      hires: m.hires ?? undefined, hiresEnabled: m.hiresEnabled, faceFix: m.faceFix ?? undefined, faceFixEnabled: (m.facesFixed ?? 0) > 0,
      handFix: m.handFix ?? undefined, handFixEnabled: (m.handsFixed ?? 0) > 0, loras: m.loras ?? [],
      vaeTiling: m.vaeTiling, circularMode: m.circularMode, img2imgStrength: m.strength,
    } as Partial<SngtooDocument> & Record<string, unknown>, latestSnapshotRef.current);
    const history = makeTabHistory(snapshot);
    setPreviewB64(null);
    if (item) setActiveItem(item);
    appendAndActivateTab(createDocumentTab({ history, savedKey: RESTORED_DIRTY_KEY, currentKey: history.presentKey, mode: docMode, createTab: "prompt" }));
    showApplyFeedback(modelMissingName ? t.applyModelMissing.replace("{model}", modelMissingName) : t.openedInNewFile, Boolean(modelMissingName));
  }, [appendAndActivateTab, buildSnapshotFromDocument, parsedCatalog.models, showApplyFeedback, t.applyModelMissing, t.openedInNewFile]);

  const openImageInNewFile = (item: GalleryItem) => {
    if (item.meta) openMetaInNewFile(item.meta, item);
  };

  const openInterrogate = useCallback((initialSource: InterrogateSource | null = null) => {
    setShowPromptHelp(false);
    setOpenMenu(null);
    setLightboxOpen(false);
    setInterrogateState({ open: true, initialSource });
  }, []);

  const workspaceInterrogateSources = useMemo<InterrogateSource[]>(() => {
    const list: InterrogateSource[] = [];
    if (uploadedDraftUrl) {
      list.push({ id: "ws-draft", label: t.wd14SourceDraft, src: uploadedDraftUrl, imageDataUrl: uploadedDraftUrl });
    }
    refImages.forEach((src, idx) => {
      list.push({ id: `ws-ref-${idx}`, label: t.wd14SourceRef.replace("{n}", String(idx + 1)), src, imageDataUrl: src });
    });
    if (inpaintBaseSrc && (inpaintSourceItem?.filePath || inpaintBaseDataUrl) && !inpaintSourceItem?.meta?.prompt?.trim()) {
      list.push({
        id: "ws-inpaint",
        label: t.wd14SourceInpaint,
        src: inpaintBaseSrc,
        imageDataUrl: inpaintBaseDataUrl,
        filePath: inpaintSourceItem?.filePath ?? null,
        knownNoMeta: Boolean(inpaintSourceItem && !inpaintSourceItem.meta?.prompt?.trim()),
      });
    }
    if (activeItem && !activeItem.meta?.prompt?.trim()) {
      list.push({
        id: `ws-active-${activeItem.id}`,
        label: t.wd14SourceCurrent,
        src: galleryItemSrc(activeItem),
        filePath: activeItem.filePath,
        knownNoMeta: true,
      });
    }
    return list;
  }, [uploadedDraftUrl, refImages, inpaintBaseSrc, inpaintBaseDataUrl, inpaintSourceItem, activeItem, t.wd14SourceDraft, t.wd14SourceRef, t.wd14SourceInpaint, t.wd14SourceCurrent]);

  const applyInterrogatedPrompt = useCallback((applyMode: InterrogateApplyMode, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (applyMode === "newLayer") {
      setPositiveLayers((prev) => {
        const existing = new Set(prev.map((l) => l.name));
        let name = t.wd14LayerName, n = 2;
        while (existing.has(name)) name = `${t.wd14LayerName} ${n++}`;
        const layer = createPromptLayer(name, trimmed, { collapsed: false });
        return [...prev.map((l) => ({ ...l, collapsed: true })), layer];
      });
      setActiveLayerSection("positive");
      showApplyFeedback(t.wd14AppliedLayer);
      return;
    }
    setPositiveLayers((prev) => {
      const target = prev.find((l) => !l.collapsed) ?? prev[0];
      if (!target) return [createPromptLayer(t.promptLayersPositiveDefault, trimmed, { collapsed: false })];
      const nextContent = applyMode === "replace"
        ? trimmed
        : target.content.trim()
          ? `${target.content.trimEnd().replace(/,\s*$/, "")}, ${trimmed}`
          : trimmed;
      return prev.map((l) => (l.id === target.id ? { ...l, content: nextContent, enabled: true, collapsed: false } : l));
    });
    setActiveLayerSection("positive");
    showApplyFeedback(applyMode === "replace" ? t.wd14AppliedReplace : t.wd14AppliedAppend);
  }, [showApplyFeedback, t.promptLayersPositiveDefault, t.wd14AppliedAppend, t.wd14AppliedLayer, t.wd14AppliedReplace, t.wd14LayerName]);

  const handlePromptAreaDrop = useCallback((e: React.DragEvent) => {
    const file = Array.from(e.dataTransfer?.files ?? []).find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    setPromptDropActive(false);
    readImageFile(file, (dataUrl) => {
      openInterrogate({ id: `drop-${Date.now()}`, label: file.name || "dropped.png", src: dataUrl, imageDataUrl: dataUrl });
    });
  }, [openInterrogate]);

  const handleDelete = async (item: GalleryItem) => {
    try {
      await api.deleteGalleryItem(item.filePath);
      setGallery((p) => p.filter((x) => x.id !== item.id));
      setActiveItem((c) => (c?.id === item.id ? null : c));
      setInpaintLatestResult((c) => {
        if (c?.id === item.id) { setInpaintViewMode("mask"); return null; }
        return c;
      });
    } catch (e) { pushError(String(e)); }
  };

  const filteredGallery = useMemo(() => {
    const q = gallerySearch.trim().toLowerCase();
    return q ? gallery.filter((g) => `${g.fileName} ${g.meta?.prompt ?? ""} ${g.meta?.modelLabel ?? ""}`.toLowerCase().includes(q)) : gallery;
  }, [gallery, gallerySearch]);

  const groupedModels = useMemo(() => {
    const g: Record<ModelGroupKey, SmartModelOption[]> = {
      anima: [], anima29: [], sdxl: [],
      flux: [], qwen: [], chroma: [], zimage: [], unsupported: [],
    };
    for (const m of parsedCatalog.models) g[modelGroupKeyOf(m)].push(m);
    return g;
  }, [parsedCatalog.models]);

  const firstSdxlModel = useMemo(() => parsedCatalog.models.find((m) => m.family === "sdxl" && isModelSupported(m)), [parsedCatalog.models]);

  const activeEnhanceCount = (hiresEnabled ? 1 : 0) + (faceFixActive ? 1 : 0) + (handFixActive ? 1 : 0);

  useEffect(() => {
    if (serverStatus.state !== "ready") { if (serverStatus.state !== "starting") setLoadedModelStatus(null); return; }
    void refreshModelStatus();
  }, [serverStatus.state, activeJobId, postProcessStage, refineBusy, mcpRunning, refreshModelStatus]);

  const loadedModelLabel = useMemo(() => {
    if (!loadedModelStatus || loadedModelStatus.state === "empty") return null;
    const primary = loadedModelStatus.models?.diffusion_model || loadedModelStatus.models?.model;
    if (!primary) return null;
    return parsedCatalog.models.find((m) => m.fileId === primary)?.label ?? (primary.replace(/\\/g, "/").split("/").pop() ?? primary).replace(/\.(safetensors|gguf|ckpt)$/i, "");
  }, [loadedModelStatus, parsedCatalog.models]);

  const handleRestartServer = useCallback(async () => {
    if (restartingServer || isBusy || serverStatus.state === "starting") return;
    setRestartingServer(true);
    try { const st = await api.restartServer(); setServerStatus(st); if (st.state === "ready") await loadCatalogAndGallery(); }
    catch (e) { try { setServerStatus(await api.getServerStatus()); } catch { /* ignore */ } pushError(String(e)); }
    finally { setRestartingServer(false); }
  }, [restartingServer, isBusy, serverStatus.state, loadCatalogAndGallery, pushError]);

  const handleUnloadModel = useCallback(async () => {
    if (unloadingModel || isBusy || serverStatus.state !== "ready") return;
    setUnloadingModel(true);
    try { setServerStatus(await api.unloadModel()); setLoadedModelStatus({ state: "empty", models: {}, recipe: null }); showApplyFeedback(t.modelUnloaded); }
    catch (e) { pushError(String(e)); }
    finally { setUnloadingModel(false); }
  }, [unloadingModel, isBusy, serverStatus.state, showApplyFeedback, t.modelUnloaded, pushError]);

  const toggleLora = (path: string) => setSelectedLoras((p) => (p.some((l) => l.path === path) ? p.filter((l) => l.path !== path) : [...p, { path, multiplier: 1, enabled: true }]));
  const loadLoraIndex = useCallback(async (force = false) => {
    setLoraIndexLoading(true); setLoraIndexError(null);
    try { const idx = await api.getLoraIndex(force); setLoraEntries(idx.entries); setLoraScannedAt(idx.scannedAt); }
    catch (e) { setLoraIndexError(String(e)); }
    finally { setLoraIndexLoading(false); }
  }, []);
  useEffect(() => { void loadLoraIndex(false); }, [loadLoraIndex]);

  const civitaiEnabled = config?.civitaiEnabled !== false;
  useEffect(() => {
    if (!civitaiEnabled) return;
    const pending = selectedLoras.filter((l) => !loraNameRequestedRef.current.has(l.path));
    if (!pending.length) return;
    pending.forEach((l) => loraNameRequestedRef.current.add(l.path));
    void (async () => {
      for (const l of pending) { const info = await fetchCivitaiInfo(l.path); if (info?.modelName) setLoraDisplayNames((p) => ({ ...p, [l.path]: info.modelName })); }
    })();
  }, [selectedLoras, civitaiEnabled]);

  const handleLoraFavorite = useCallback((path: string, favorite: boolean) => {
    setLoraEntries((p) => p.map((e) => (e.path === path ? { ...e, favorite } : e)));
    void api.setLoraFavorite(path, favorite).catch((e) => { setLoraIndexError(String(e)); void loadLoraIndex(false); });
  }, [loadLoraIndex]);

  const handleLoraCoverChange = useCallback(async (path: string, coverPath: string | null) => {
    await api.setLoraCover(path, coverPath);
    await loadLoraIndex(false);
  }, [loadLoraIndex]);

  const loraEntryByPath = useMemo(() => new Map(loraEntries.map((e) => [e.path, e])), [loraEntries]);

  const copyImageToClipboard = useCallback(async (src: string) => {
    try {
      const res = await fetch(src); if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let pngBlob = await res.blob();
      if (pngBlob.type !== "image/png") {
        const bm = await createImageBitmap(pngBlob), c = document.createElement("canvas");
        c.width = bm.width; c.height = bm.height; c.getContext("2d")?.drawImage(bm, 0, 0); bm.close();
        pngBlob = await new Promise<Blob>((ok, rej) => c.toBlob((b) => (b ? ok(b) : rej(new Error("toBlob failed"))), "image/png"));
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      showApplyFeedback(t.imageCopied);
    } catch (e) { showApplyFeedback(`${t.copyImage}: ${e instanceof Error ? e.message : String(e)}`, true); }
  }, [showApplyFeedback, t.copyImage, t.imageCopied]);

  const openGalleryItemMenu = (item: GalleryItem, x: number, y: number, inPreview = false) => {
    openContextMenu(x, y, [
      ...(item.meta ? [
        { label: t.openInNewFile, onSelect: () => { setPreviewB64(null); openImageInNewFile(item); } },
        { label: t.viewPrompt, onSelect: () => setPromptViewerItem(item) },
      ] : [
        { label: t.wd14MenuAction, onSelect: () => openInterrogate({ id: `gallery-${item.id}`, label: item.fileName, src: galleryItemSrc(item), filePath: item.filePath, knownNoMeta: true }) },
      ]),
      { label: t.showInExplorer, onSelect: () => void api.revealFile(item.filePath) },
      { separator: true },
      { label: t.copyImage, onSelect: () => void copyImageToClipboard(galleryItemSrc(item)) },
      { separator: true },
      { label: t.img2img, onSelect: () => { setPreviewB64(null); void sendToImg2Img(item); } },
      { label: t.modeInpaint, onSelect: () => { setPreviewB64(null); void openInInpaint(item); } },
      { label: t.menuAutoInpaint, onSelect: () => { setPreviewB64(null); setActiveItem(item); void openInInpaint(item, "auto"); } },
      { separator: true },
      { label: t.delete, danger: true, onSelect: () => void handleDelete(item) },
      ...(inPreview ? [{ separator: true }, { label: t.clearPreview, onSelect: () => {
        setPreviewB64(null); setActiveItem(null); setBrowseWhileBusy(false);
        if (inpaintLatestResult?.id === item.id) { setInpaintLatestResult(null); setInpaintViewMode("mask"); }
      } }] : []),
    ]);
  };

  const openLivePreviewMenu = (x: number, y: number) => {
    openContextMenu(x, y, [
      ...(livePreviewSrc ? [{ label: t.copyImage, onSelect: () => void copyImageToClipboard(toPngDataUrl(livePreviewSrc)) }] : []),
      ...(!(mcpRunning && mcpActivity?.previewB64) ? [{ label: t.clearPreview, onSelect: () => { setPreviewB64(null); setActiveItem(null); } }] : []),
    ]);
  };

  // Detailer crop overlay & hover spotlight geometry
  const resolveAssetSrc = (filePath: string) => {
    const matched = activeItem?.filePath === filePath ? activeItem : gallery.find((g) => g.filePath === filePath) ?? null;
    return matched ? galleryItemSrc(matched) : convertFileSrc(filePath);
  };
  const mcpSourcePath = mcpRunning && !browsingDuringBusy ? (mcpActivity?.sourceFilePath ?? null) : null;
  const mcpSourceSrc = mcpSourcePath ? resolveAssetSrc(mcpSourcePath) : null;
  const displayedImagePath = isAutoInpaint ? (inpaintSourceItem?.filePath ?? null) : (mcpSourcePath ?? activeItem?.filePath ?? null);
  const activeCropOnDisplayed = Boolean(
    activeCrop && (
      isAutoInpaint
        ? (inpaintSourceItem?.filePath
            ? activeCrop.filePath === inpaintSourceItem.filePath
            : (!activeCrop.filePath && Boolean(inpaintBaseSrc) && refineBusy))
        : (showLivePreview
            ? (!activeCrop.filePath || activeCrop.filePath === displayedImagePath)
            : (Boolean(displayedImagePath) && Boolean(activeCrop.filePath) && activeCrop.filePath === displayedImagePath))
    )
  );
  const cropOverlayLayout = previewStageSize.w > 0 && previewStageSize.h > 0 && (detailerCrops || (activeCrop && activeCropOnDisplayed)) ? (() => {
    const geoW = detailerCrops?.width ?? activeCrop!.width, geoH = detailerCrops?.height ?? activeCrop!.height;
    const list = detailerCrops ? detailerCrops.crops.map((c) => ({ ...c, maskPng: c.maskPng ?? null })) : [];
    if (activeCrop && activeCropOnDisplayed && !list.some((c) => c.kind === activeCrop.kind && c.x === activeCrop.x && c.y === activeCrop.y && c.size === activeCrop.size)) {
      list.push({ kind: activeCrop.kind, x: activeCrop.x, y: activeCrop.y, size: activeCrop.size, boxX: activeCrop.boxX, boxY: activeCrop.boxY, boxW: activeCrop.boxW, boxH: activeCrop.boxH, maskPng: activeCrop.maskPng ?? null });
    }
    const aspect = geoW / geoH, dispW = Math.min(previewStageSize.w, previewStageSize.h * aspect), dispH = dispW / aspect;
    const offX = (previewStageSize.w - dispW) / 2, offY = (previewStageSize.h - dispH) / 2;
    return {
      imageRect: { left: offX, top: offY, width: dispW, height: dispH },
      boxes: list.map((c) => ({ ...c, left: offX + (c.x / geoW) * dispW, top: offY + (c.y / geoH) * dispH, width: (c.size / geoW) * dispW, height: (c.size / geoH) * dispH })),
    };
  })() : null;
  const cropOverlayBoxes = cropOverlayLayout?.boxes ?? null;
  const displayedFilePath = isAutoInpaint ? (inpaintSourceItem?.filePath ?? inpaintBaseSrc) : (activeItem?.filePath ?? null);
  const hoveredCropBox = isAutoInpaint && !cropsBusy && !refineBusy && hoveredCrop && hoveredCrop.mode === mode && hoveredCrop.filePath === displayedFilePath && hoveredCrop.live === showLivePreview && hoveredCrop.crops === detailerCrops && hoveredCrop.active === activeCrop && cropOverlayLayout
    ? cropOverlayLayout.boxes[hoveredCrop.index] ?? null : null;

  const handlePreviewPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || !isAutoInpaint || cropsBusy || refineBusy || !cropOverlayBoxes?.length) return setHoveredCrop((p) => (p === null ? p : null));
    const rect = e.currentTarget.getBoundingClientRect(), px = e.clientX - rect.left, py = e.clientY - rect.top;
    let next: number | null = null;
    for (let i = cropOverlayBoxes.length - 1; i >= 0; i--) {
      const b = cropOverlayBoxes[i];
      if (px >= b.left && px <= b.left + b.width && py >= b.top && py <= b.top + b.height) { next = i; break; }
    }
    setHoveredCrop((p) => next === null ? (p === null ? p : null)
      : p && p.index === next && p.mode === mode && p.filePath === displayedFilePath && p.live === showLivePreview && p.crops === detailerCrops && p.active === activeCrop ? p
      : { index: next, mode, filePath: displayedFilePath, live: showLivePreview, crops: detailerCrops, active: activeCrop });
  };
  const handlePreviewPointerLeave = () => setHoveredCrop((p) => (p === null ? p : null));

  const previewBusyStatus = !isBusy ? null : (() => {
    const isMcp = mcpRunning;
    const step = isMcp ? mcpActivity?.step ?? 0 : jobProgress?.step ?? 0;
    const total = isMcp ? mcpActivity?.totalSteps ?? 0 : jobProgress?.steps ?? 0;
    const label = isMcp ? `AI · ${formatMcpStage(mcpActivity?.stage || "generating", t)}` : postProcessStage ? formatPostProcessStage(postProcessStage, t) : refineBusy ? t.refining : formatJobStage(jobStage, jobStagePass, t) || t.working;
    return { isMcp, step, total, pct: total > 0 ? Math.round((step / total) * 100) : 0, showBar: total > 0, label };
  })();

  const renderCropSpotlight = () => {
    if (!hoveredCropBox || !cropOverlayLayout) return null;
    const b = hoveredCropBox, { imageRect } = cropOverlayLayout, dim = 0.7;
    const cropLeft = b.left - imageRect.left, cropTop = b.top - imageRect.top;
    const imageSrc = isAutoInpaint ? inpaintBaseSrc : (showLivePreview ? toPngDataUrl(livePreviewSrc || "") : activeItem ? galleryItemSrc(activeItem) : null);
    const maskUrl = b.maskPng ? `url(data:image/png;base64,${b.maskPng})` : null;
    const clampX = (v: number) => Math.max(0, Math.min(b.width, v * (b.width / b.size)));
    const clampY = (v: number) => Math.max(0, Math.min(b.height, v * (b.height / b.size)));
    const edges = bboxFalloffEdges(b.width, b.height, clampX(b.boxX - b.x), clampY(b.boxY - b.y), clampX(b.boxX + b.boxW - b.x), clampY(b.boxY + b.boxH - b.y), dim);
    const dimRects = [
      { left: 0, top: 0, width: imageRect.width, height: cropTop },
      { left: 0, top: cropTop + b.height, width: imageRect.width, height: Math.max(0, imageRect.height - cropTop - b.height) },
      { left: 0, top: cropTop, width: cropLeft, height: b.height },
      { left: cropLeft + b.width, top: cropTop, width: Math.max(0, imageRect.width - cropLeft - b.width), height: b.height },
    ];
    return (
      <div data-crop-spotlight={b.kind} data-crop-spotlight-mode={maskUrl ? "mask" : "bbox"} aria-hidden className="pointer-events-none absolute overflow-hidden" style={imageRect}>
        {maskUrl ? (
          <>
            <div className="absolute inset-0 bg-scrim" />
            {imageSrc && (
              <div className="absolute overflow-hidden" style={{ left: cropLeft, top: cropTop, width: b.width, height: b.height, WebkitMaskImage: maskUrl, maskImage: maskUrl, WebkitMaskSize: "100% 100%", maskSize: "100% 100%", WebkitMaskRepeat: "no-repeat", maskRepeat: "no-repeat" }}>
                <img src={imageSrc} alt="" draggable={false} className="pointer-events-none absolute max-w-none select-none" style={{ left: -cropLeft, top: -cropTop, width: imageRect.width, height: imageRect.height }} />
              </div>
            )}
          </>
        ) : (
          <>
            {dimRects.map((r, i) => <div key={i} className="absolute bg-scrim" style={r} />)}
            <div className="absolute" style={{ left: cropLeft, top: cropTop, width: b.width, height: b.height }}>
              {edges.map((e, i) => <div key={i} className={`absolute ${e.cls}`} style={e.style} />)}
            </div>
          </>
        )}
      </div>
    );
  };

  const renderCropOverlay = () => (
    <>
      {renderCropSpotlight()}
      {(isAutoInpaint || mode === "create" || mode === "img2img") && cropOverlayBoxes?.map((b, i) => {
        const isHovered = hoveredCropBox === b, isFace = b.kind === "face";
        return (
          <div key={i} data-crop-box={b.kind}
            className={`pointer-events-none absolute border-2 border-dashed ${isFace ? "border-line-success bg-success-soft" : "border-line-warning bg-warning-soft"}${isHovered ? " z-10 brightness-125" : ""}`}
            style={{ left: b.left, top: b.top, width: b.width, height: b.height, ...(isHovered ? { boxShadow: isFace ? CROP_GLOW_FACE : CROP_GLOW_HAND } : {}) }}
          >
            <span className={`absolute top-0 left-0 px-1 py-px text-2xs font-semibold text-fg-on-accent ${isFace ? "bg-success" : "bg-warning"}`}>{b.kind}</span>
          </div>
        );
      })}
    </>
  );

  const renderPreviewHud = (posClass: string | null = "top-8 left-8") => {
    const showCropsBusy = cropsBusy && (mode === "create" || isAutoInpaint);
    const showActiveThumb = (mode === "create" || mode === "img2img" || isAutoInpaint) && Boolean(activeCrop && activeCropOnDisplayed && !browsingDuringBusy);
    if (!posClass && !previewBusyStatus && !showCropsBusy && !showActiveThumb) return null;
    return (
    <div className={posClass ? `pointer-events-none absolute ${posClass} z-20 flex flex-col items-start gap-2` : "flex flex-col items-start gap-2"}>
      {previewBusyStatus && (
        <div data-preview-status className={`flex items-center gap-1.5 rounded-card border border-line-subtle bg-surface px-2.5 py-1.5 text-xs font-medium shadow-lg backdrop-blur-sm ${previewBusyStatus.isMcp ? "text-fg-info" : "text-fg-accent"}`}>
          {previewBusyStatus.isMcp ? <Bot aria-hidden="true" className="h-icon-sm w-icon-sm animate-pulse text-fg-info" /> : <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />}
          <span>{previewBusyStatus.label}</span>
          {previewBusyStatus.showBar && (
            <>
              <span className="ml-1 h-1.5 w-24 overflow-hidden rounded-pill bg-state-active">
                <span className={`block h-full rounded-pill transition-all duration-200 ${previewBusyStatus.isMcp ? "bg-info" : "bg-accent"}`} style={{ width: `${Math.min(100, Math.max(4, previewBusyStatus.pct))}%` }} />
              </span>
              <span className="font-mono text-fg tabular-nums">{previewBusyStatus.step}/{previewBusyStatus.total} ({previewBusyStatus.pct}%)</span>
            </>
          )}
        </div>
      )}
      {showCropsBusy && (
        <div className="flex items-center gap-1.5 rounded-card border border-line-subtle bg-surface px-2.5 py-1.5 text-xs font-medium text-fg-accent shadow-lg backdrop-blur-sm">
          <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />{t.detectingCrops}
        </div>
      )}
      {showActiveThumb && activeCrop && (() => {
        const c = activeCrop;
        const imgSrc = isAutoInpaint
          ? inpaintBaseSrc
          : c.filePath
            ? resolveAssetSrc(c.filePath)
            : (showLivePreview && livePreviewSrc ? toPngDataUrl(livePreviewSrc) : (activeItem ? galleryItemSrc(activeItem) : null));
        if (!imgSrc) return null;
        // data-crop-thumb is 168px border-box with border-2 (2px per side), so its inner box is 164px.
        const thumbInnerSize = 164, scale = thumbInnerSize / c.size, isFace = c.kind === "face";
        const imgStyle = { width: c.width * scale, height: c.height * scale, left: -c.x * scale, top: -c.y * scale };
        const maskUrl = c.maskPng ? `url(data:image/png;base64,${c.maskPng})` : null;
        const edges = bboxFalloffEdges(thumbInnerSize, thumbInnerSize, (c.boxX - c.x) * scale, (c.boxY - c.y) * scale, (c.boxX + c.boxW - c.x) * scale, (c.boxY + c.boxH - c.y) * scale, 0.96);
        const liveThumbSrc = (refineBusy || postProcessStage || mcpRunning) && refinePreviewB64 ? toPngDataUrl(refinePreviewB64) : null;
        return (
          <div data-active-crop={c.kind}>
            <div data-crop-thumb className={`relative h-[168px] w-[168px] overflow-hidden rounded-control border-2 bg-canvas shadow-lg ${isFace ? "border-line-success" : "border-line-warning"}`}>
              {maskUrl ? (
                <>
                  <img src={imgSrc} alt="" draggable={false} className="absolute max-w-none" style={{ ...imgStyle, filter: "brightness(0.10)" }} />
                  <div data-crop-mask={c.kind} aria-hidden className="pointer-events-none absolute inset-0" style={{ WebkitMaskImage: maskUrl, maskImage: maskUrl, WebkitMaskSize: "100% 100%", maskSize: "100% 100%" }}>
                    {liveThumbSrc
                      ? <img src={liveThumbSrc} alt="" draggable={false} className="h-full w-full object-cover" />
                      : <img src={imgSrc} alt="" draggable={false} className="absolute max-w-none" style={imgStyle} />}
                  </div>
                </>
              ) : (
                <>
                  {liveThumbSrc
                    ? <img src={liveThumbSrc} alt="" draggable={false} className="h-full w-full object-cover" />
                    : <img src={imgSrc} alt="" draggable={false} className="absolute max-w-none" style={imgStyle} />}
                  <div aria-hidden data-crop-mask={c.kind} className="pointer-events-none absolute inset-0">
                    {edges.map((e, i) => <div key={i} className={`absolute ${e.cls}`} style={e.style} />)}
                  </div>
                </>
              )}
              <span className={`absolute bottom-0 left-0 px-1 py-px text-2xs font-semibold text-fg-on-accent ${isFace ? "bg-success" : "bg-warning"}`}>{c.kind}</span>
            </div>
          </div>
        );
      })()}
    </div>
    );
  };

  const itemMetaBar: MetaBarInfo | null = activeItem?.meta ? {
    modelLabel: activeItem.meta.modelLabel, width: activeItem.meta.width, height: activeItem.meta.height,
    steps: activeItem.meta.steps, cfgScale: activeItem.meta.cfgScale, samplingMethod: activeItem.meta.samplingMethod,
    seed: activeItem.meta.seed, hiresScale: activeItem.meta.hiresEnabled || activeItem.meta.hires?.enabled ? activeItem.meta.hires?.scale ?? null : null,
    facesFixed: activeItem.meta.facesFixed ?? 0, faceOn: Boolean(activeItem.meta.faceFix?.enabled),
    handsFixed: activeItem.meta.handsFixed ?? 0, handOn: Boolean(activeItem.meta.handFix?.enabled),
    vaeTiling: Boolean(activeItem.meta.vaeTiling), circularMode: activeItem.meta.circularMode ?? null,
    controlType: activeItem.meta.controlType ?? null, upscaledWith: activeItem.meta.upscaledWith ?? null,
  } : null;

  const inpaintMetaMode = inpaintCanvasMode;
  const round64 = (v: number) => Math.max(256, Math.round(v / 64) * 64);
  const generatingMetaBar: MetaBarInfo = {
    modelLabel: (mcpRunning ? mcpActivity?.model : undefined) || currentModel?.label || "",
    width: (mcpRunning ? mcpActivity?.width : undefined) || (inpaintMetaMode && inpaintExportDims ? round64(inpaintExportDims.w) : width),
    height: (mcpRunning ? mcpActivity?.height : undefined) || (inpaintMetaMode && inpaintExportDims ? round64(inpaintExportDims.h) : height),
    steps: mcpRunning && mcpActivity?.totalSteps ? mcpActivity.totalSteps : steps,
    cfgScale, samplingMethod, seed,
    hiresScale: mcpRunning ? (mcpActivity?.hires ? hires.scale : null) : (!inpaintMetaMode && hiresEnabled ? hires.scale : null),
    facesFixed: 0, faceOn: mcpRunning ? Boolean(mcpActivity?.faceFix) : (!inpaintMetaMode && faceFixActive),
    handsFixed: 0, handOn: mcpRunning ? Boolean(mcpActivity?.handFix) : (!inpaintMetaMode && handFixActive),
    vaeTiling, circularMode: inpaintMetaMode ? "none" : circularMode,
    controlType: mode === "img2img" && controlEnabled ? controlType : null, upscaledWith: null,
  };

  const metaBar: MetaBarInfo | null = isBusy ? (browseWhileBusy || refineBusy || Boolean(postProcessStage) ? (itemMetaBar ?? generatingMetaBar) : generatingMetaBar) : (!previewB64 ? itemMetaBar : null);
  const metaBarIsItem = Boolean(itemMetaBar) && metaBar === itemMetaBar;
  const showFooterQueue = genQueue.length > 0 && (mode === "gallery" || isAutoInpaint);

  const eyeButtonRef = useRef<HTMLButtonElement | null>(null);
  const interrogateTriggerButton = (
    <button
      type="button"
      onClick={() => openInterrogate(null)}
      aria-label={t.wd14ButtonAria}
      title={t.wd14ButtonAria}
      className="ds-focus-ring inline-flex h-control-sm items-center gap-1 rounded-control px-1.5 text-xs font-medium text-fg-accent transition hover:bg-state-hover hover:text-fg-strong"
    >
      <ScanSearch aria-hidden="true" className="h-icon-sm w-icon-sm" />
      <span>{t.wd14Button}</span>
    </button>
  );
  const mergedPreviewEyeButton = (
    <button
      type="button" ref={eyeButtonRef} aria-pressed={mergedPreviewOnly} aria-label={t.promptLayersMergedPreview} title={t.promptLayersMergedPreview}
      onClick={() => { if (!mergedPreviewOnly) setShowPromptHelp(false); toggleMergedPreview(); requestAnimationFrame(() => eyeButtonRef.current?.focus()); }}
      className={`ds-focus-ring inline-flex h-control-sm w-control-sm items-center justify-center rounded-control transition ${mergedPreviewOnly ? "border border-line-accent bg-accent-soft text-fg-accent" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
    >
      {mergedPreviewOnly ? <EyeOff aria-hidden="true" className="h-icon-sm w-icon-sm" /> : <Eye aria-hidden="true" className="h-icon-sm w-icon-sm" />}
    </button>
  );

  const SELECT_FIELD = "ds-focus-ring w-full rounded-control border border-line-control bg-sunken px-2 py-1 text-xs text-fg-strong";
  const NUM_FIELD = "ds-focus-ring w-full rounded-control border border-line-control bg-sunken px-2 py-1 font-mono text-xs text-fg-strong";
  const MENU_ITEM = "ds-focus-ring flex w-full items-center justify-between gap-3 rounded-control px-2.5 py-1.5 text-xs whitespace-nowrap text-fg hover:bg-accent-soft hover:text-fg-strong disabled:opacity-50";
  const MENU_BTN = (active: boolean) => `ds-focus-ring inline-flex h-control-sm items-center rounded-control px-2 text-xs font-medium transition ${active ? "bg-state-active text-fg-strong" : "text-fg hover:bg-state-hover hover:text-fg-strong"}`;

  const activeSummaryBadges: { text: string; cls: string }[] = (mode === "create" || mode === "img2img") ? [
    ...(selectedLoras.length > 0 ? [{ text: `${selectedLoras.length} LoRA${selectedLoras.length > 1 ? "s" : ""}`, cls: "bg-state-hover text-fg" }] : []),
    ...(mode === "img2img" && useInitImage && draftCanvasDataUrl ? [{ text: `${t.img2img} ${strength.toFixed(2)}`, cls: "bg-info-soft text-fg-info" }] : []),
    ...(mode === "img2img" && controlEnabled ? [{ text: `CN: ${controlType} ${controlStrength.toFixed(2)}`, cls: "bg-accent-soft text-fg-accent" }] : []),
    ...(mode === "img2img" && refImages.length > 0 ? [{ text: `Ref×${refImages.length}`, cls: "bg-accent-soft text-fg-accent" }] : []),
    ...(hiresEnabled ? [{ text: `${t.hiresFix} ${hires.scale.toFixed(2)}×`, cls: "bg-accent-soft text-fg-accent" }] : []),
    ...(faceFixActive ? [{ text: t.faceFix, cls: "bg-success-soft text-fg-success" }] : []),
    ...(handFixActive ? [{ text: t.handFix, cls: "bg-warning-soft text-fg-warning" }] : []),
    ...(circularMode !== "none" ? [{ text: `Tile:${circularMode.toUpperCase()}`, cls: "bg-info-soft text-fg-info" }] : []),
    ...(vaeTiling ? [{ text: "VAE Tile", cls: "bg-info-soft text-fg-info" }] : []),
  ] : [];

  const fileMenuItems: ({ sep: true } | { recent: true } | { label: string; shortcut?: string; disabled?: boolean; onClick: () => void })[] = [
    { label: t.docNew, shortcut: "Ctrl+N", disabled: welcomeLoading, onClick: handleNewDocument },
    { label: t.docOpen, shortcut: "Ctrl+O", disabled: welcomeLoading, onClick: () => void handleOpenDocument() },
    ...(recentFiles.length > 0 ? [{ recent: true } as const] : []),
    { sep: true },
    { label: t.docSave, shortcut: "Ctrl+S", disabled: savingDoc || isWelcome, onClick: () => void handleSaveDocument(false) },
    { label: t.docSaveAs, shortcut: "Ctrl+Shift+S", disabled: savingDoc || isWelcome, onClick: () => void handleSaveDocument(true) },
  ];

  const activateMenu = (menu: "file" | "edit" | "view" | "help") => {
    setOpenMenu(menu);
    setRecentSubOpen(false);
    setShowComponents(false);
    setShowPromptHelp(false);
    menuTypeaheadRef.current = { text: "", at: 0 };
  };
  const toggleMenu = (menu: "file" | "edit" | "view" | "help") => {
    if (openMenu === menu) { setOpenMenu(null); setRecentSubOpen(false); }
    else activateMenu(menu);
    setShowComponents(false);
    setShowPromptHelp(false);
    menuTypeaheadRef.current = { text: "", at: 0 };
  };

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const topTriggers = Array.from(menuBarRef.current?.querySelectorAll<HTMLButtonElement>("button[data-menu]") ?? []);
    const topIdx = topTriggers.indexOf(target as HTMLButtonElement);
    const activeMenu = target.closest('[role="menu"]');
    const nested = Boolean(activeMenu?.parentElement?.parentElement?.closest('[role="menu"]'));
    const focusFirstItem = (menu: Element | null | undefined, last = false) => {
      const items = Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)') ?? []);
      if (items.length) items[last ? items.length - 1 : 0].focus();
    };
    const menuIdOf = (el: HTMLElement) => el.dataset.menu as "file" | "edit" | "view" | "help" | undefined;

    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && topIdx >= 0) {
      e.preventDefault();
      const isLast = e.key === "ArrowUp";
      if (!openMenu) {
        const id = menuIdOf(target);
        if (!id) return;
        activateMenu(id);
        window.requestAnimationFrame(() => focusFirstItem(menuBarRef.current?.querySelector('[role="menu"]'), isLast));
      } else {
        focusFirstItem(target.closest('[role="menu"]') ?? menuBarRef.current?.querySelector('[role="menu"]'), isLast);
      }
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const submenuTrigger = target.closest<HTMLButtonElement>('button[aria-haspopup="menu"][aria-expanded]');
      if (e.key === "ArrowRight" && submenuTrigger && submenuTrigger.closest('[role="menu"]')) {
        e.preventDefault();
        if (submenuTrigger.getAttribute("aria-expanded") === "false") setRecentSubOpen(true);
        window.requestAnimationFrame(() => focusFirstItem(submenuTrigger.parentElement?.querySelector('[role="menu"]')));
        return;
      }
      if (e.key === "ArrowLeft" && nested) {
        const wrapper = activeMenu?.parentElement?.parentElement;
        const trigger = wrapper?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
        if (trigger) { e.preventDefault(); setRecentSubOpen(false); trigger.focus(); }
        return;
      }
      if (topIdx >= 0 || (!nested && openMenu)) {
        const currentId = topIdx >= 0 ? menuIdOf(target) : openMenu ?? undefined;
        const curIdx = topTriggers.findIndex((b) => b.dataset.menu === currentId);
        if (curIdx >= 0) {
          e.preventDefault();
          const next = topTriggers[(curIdx + (e.key === "ArrowRight" ? 1 : -1) + topTriggers.length) % topTriggers.length];
          next.focus();
          const nextId = menuIdOf(next);
          if (openMenu && nextId) {
            activateMenu(nextId);
            window.requestAnimationFrame(() => focusFirstItem(menuBarRef.current?.querySelector('[role="menu"]')));
          }
        }
      }
      return;
    }
    if (!openMenu) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      const menu = target.closest('[role="menu"]') ?? menuBarRef.current?.querySelector('[role="menu"]');
      if (!menu) return;
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'));
      if (!items.length) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (idx < 0 ? 0 : (idx + 1) % items.length) : (idx <= 0 ? items.length - 1 : idx - 1);
      items[next]?.focus();
    } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const menu = target.closest('[role="menu"]') ?? menuBarRef.current?.querySelector('[role="menu"]');
      if (!menu) return;
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)'));
      if (!items.length) return;
      const now = Date.now();
      const buf = (now - menuTypeaheadRef.current.at < 700 ? menuTypeaheadRef.current.text : "") + e.key.toLowerCase();
      menuTypeaheadRef.current = { text: buf, at: now };
      const match = items.find((el) => (el.textContent ?? "").trim().toLowerCase().startsWith(buf));
      if (match) { e.preventDefault(); match.focus(); }
    }
  };

  const clearPreviewState = () => { setActiveItem(null); setPreviewB64(null); setBrowseWhileBusy(false); };

  const setHiresEnabled = (enabled: boolean) => {
    if (isImg2ImgMode) setImg2imgHiresEnabled(enabled);
    else setHires((p) => ({ ...p, enabled }));
  };

  const patchEnhanceDetailer = (tone: "face" | "hand", patch: Partial<DetailerOptions>) => {
    const isFace = tone === "face";
    const { enabled, ...rest } = patch;
    if (isImg2ImgMode && enabled !== undefined) (isFace ? setImg2imgFaceEnabled : setImg2imgHandEnabled)(enabled);
    const next = isImg2ImgMode ? rest : patch;
    if (Object.keys(next).length) (isFace ? setFaceFix : setHandFix)((p) => ({ ...p, ...next }));
  };

  const patchRefineDetailer = (tone: "face" | "hand", patch: Partial<DetailerOptions>) => {
    const isFace = tone === "face";
    if ("model" in patch) (isFace ? setRefineFaceModel : setRefineHandModel)(patch.model ?? "");
    if ("enabled" in patch) (isFace ? setRefineFaceEnabled : setRefineHandEnabled)(Boolean(patch.enabled));
    const { model: _m, enabled: _en, ...rest } = patch;
    if (Object.keys(rest).length) (isFace ? setFaceFix : setHandFix)((p) => ({ ...p, ...rest }));
  };

  return (
    <div className="flex h-screen flex-col bg-sunken text-fg" onContextMenu={(e) => { if (!(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) e.preventDefault(); }}>
      {/* Custom Title Bar */}
      <header data-tauri-drag-region className="relative flex h-10 shrink-0 select-none items-center gap-0.5 border-b border-line-subtle bg-canvas px-2">
        <div data-tauri-drag-region className="flex items-center gap-2 pr-1">
          <img src="/sngtoo-icon.svg" alt="Sngtoo" className="pointer-events-none h-[18px] w-[18px] rounded-chip" />
          <span className="pointer-events-none text-xs font-semibold tracking-tight text-fg-strong">Sngtoo</span>
        </div>
        <div ref={menuBarRef} onKeyDown={handleMenuKeyDown} className="flex items-center gap-0.5">
        <div className="relative flex">
          <button type="button" data-menu="file" ref={(el) => { menuTriggerRefs.current.file = el; }} aria-haspopup="menu" aria-expanded={openMenu === "file"} className={MENU_BTN(openMenu === "file")}
            onMouseEnter={() => { if (openMenu && openMenu !== "file") activateMenu("file"); }}
            onClick={() => toggleMenu("file")}
          >{t.fileMenu}</button>
          {openMenu === "file" && (
            <div role="menu" className="absolute top-full left-0 z-50 mt-1 w-64 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
              {fileMenuItems.map((item, i) => "sep" in item ? <div key={i} className="my-1 border-t border-line-subtle" /> : "recent" in item ? (
                <div key={i} className="relative" onMouseEnter={() => setRecentSubOpen(true)} onMouseLeave={() => setRecentSubOpen(false)}>
                  <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={recentSubOpen} disabled={welcomeLoading} onClick={() => setRecentSubOpen(true)} className={MENU_ITEM}>
                    <span>{t.docRecent}</span>
                    <ChevronRight aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-subtle" />
                  </button>
                  {recentSubOpen && (
                    <div className="absolute top-0 left-full z-50 pl-1">
                      <div role="menu" className="w-64 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
                        {recentFiles.map((p) => (
                          <button key={p} type="button" role="menuitem" title={p} disabled={welcomeLoading} onClick={() => { setOpenMenu(null); setRecentSubOpen(false); void openSngtooFromPath(p); }} className="ds-focus-ring flex w-full items-center rounded-control px-2.5 py-1 text-left text-xs text-fg hover:bg-state-hover hover:text-fg-strong disabled:opacity-50">
                            <span className="truncate">{fileNameFromPath(p)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <button key={item.label} type="button" role="menuitem" disabled={item.disabled} onClick={item.onClick} className={MENU_ITEM}>
                  <span>{item.label}</span>
                  {item.shortcut && <span className="shrink-0 font-mono text-2xs text-fg-subtle">{item.shortcut}</span>}
                </button>
              ))}
              <div className="my-1 border-t border-line-subtle" />
              <button type="button" role="menuitem" onClick={() => { setOpenMenu(null); openSettings(); }} className={MENU_ITEM}><span>{t.settings}…</span></button>
            </div>
          )}
        </div>

        {!isWelcome && (
          <>
            <div className="relative flex">
              <button type="button" data-menu="edit" ref={(el) => { menuTriggerRefs.current.edit = el; }} aria-haspopup="menu" aria-expanded={openMenu === "edit"} className={MENU_BTN(openMenu === "edit")}
                onMouseEnter={() => { if (openMenu && openMenu !== "edit") activateMenu("edit"); }}
                onClick={() => toggleMenu("edit")}
              >{t.editMenu}</button>
              {openMenu === "edit" && (
                <div role="menu" className="absolute top-full left-0 z-50 mt-1 w-56 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
                  <button type="button" role="menuitem" disabled={!canUndo} onClick={() => { handleUndo(); setOpenMenu(null); }} className={MENU_ITEM}><span>{t.undoMenu}</span><span className="shrink-0 font-mono text-2xs text-fg-subtle">Ctrl+Z</span></button>
                  <button type="button" role="menuitem" disabled={!canRedo} onClick={() => { handleRedo(); setOpenMenu(null); }} className={MENU_ITEM}><span>{t.redoMenu}</span><span className="shrink-0 font-mono text-2xs text-fg-subtle">Ctrl+Y</span></button>
                </div>
              )}
            </div>
            <div className="relative flex">
              <button type="button" data-menu="view" ref={(el) => { menuTriggerRefs.current.view = el; }} aria-haspopup="menu" aria-expanded={openMenu === "view"} className={MENU_BTN(openMenu === "view")}
                onMouseEnter={() => { if (openMenu && openMenu !== "view") activateMenu("view"); }}
                onClick={() => toggleMenu("view")}
              >{t.viewMenu}</button>
              {openMenu === "view" && (
                <div role="menu" className="absolute top-full left-0 z-50 mt-1 w-56 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
                  <div role="group" aria-label={t.viewMenu}>
                    {([["create", t.modeCreate], ["img2img", t.modeImg2Img], ["inpaint", t.modeInpaint], ["gallery", t.modeGallery]] as const).map(([id, label]) => (
                      <button key={id} type="button" role="menuitemradio" aria-checked={mode === id} onClick={() => { setMode(id); setOpenMenu(null); }} className={MENU_ITEM}>
                        <span>{label}</span>
                        {mode === id && <Check aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-accent" />}
                      </button>
                    ))}
                  </div>
                  <div className="my-1 border-t border-line-subtle" />
                  <button type="button" role="menuitemcheckbox" aria-checked={mergedPreviewOnly} onClick={() => { if (!mergedPreviewOnly) setShowPromptHelp(false); toggleMergedPreview(); setOpenMenu(null); }} className={MENU_ITEM}>
                    <span>{t.promptLayersMergedPreview}</span>
                    {mergedPreviewOnly && <Check aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-accent" />}
                  </button>
                  <div className="my-1 border-t border-line-subtle" />
                  <button type="button" role="menuitem" onClick={() => { void getCurrentWindow().toggleMaximize(); setOpenMenu(null); }} className={MENU_ITEM}><span>{isMaximized ? t.windowRestore : t.windowMaximize}</span></button>
                </div>
              )}
            </div>
          </>
        )}

        <div className="relative flex">
          <button type="button" data-menu="help" ref={(el) => { menuTriggerRefs.current.help = el; }} aria-haspopup="menu" aria-expanded={openMenu === "help"} className={MENU_BTN(openMenu === "help")}
            onMouseEnter={() => { if (openMenu && openMenu !== "help") activateMenu("help"); }}
            onClick={() => toggleMenu("help")}
          >{t.helpMenu}</button>
          {openMenu === "help" && (
            <div role="menu" className="absolute top-full left-0 z-50 mt-1 w-56 rounded-card border border-line-strong bg-raised p-1 shadow-2xl">
              <button type="button" role="menuitem" disabled={isDevBuild || updateStatus === "checking" || updateStatus === "downloading" || updateStatus === "installing"} onClick={() => { setOpenMenu(null); void handleCheckUpdate(false); }} className={MENU_ITEM}><span>{t.checkForUpdates}</span></button>
              <button type="button" role="menuitem" onClick={() => { setOpenMenu(null); void api.openExternalUrl("https://github.com/puetsua/Sngtoo"); }} className={MENU_ITEM}><span>{t.githubRepo}</span><ExternalLink aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-subtle" /></button>
              <div className="my-1 border-t border-line-subtle" />
              <button type="button" role="menuitem" onClick={() => { setOpenMenu(null); openSettings("about"); }} className={MENU_ITEM}><span>{t.settingsTabAbout}</span></button>
            </div>
          )}
        </div>
        </div>

        <div data-tauri-drag-region className="h-full min-w-4 flex-1" />
        <div className="flex h-full items-center">
          <button type="button" onClick={() => getCurrentWindow().minimize()} aria-label={t.windowMinimize} className="ds-focus-ring inline-flex h-full w-10 items-center justify-center text-fg-muted transition hover:bg-state-hover hover:text-fg-strong"><Minus aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
          <button type="button" onClick={() => getCurrentWindow().toggleMaximize()} aria-label={isMaximized ? t.windowRestore : t.windowMaximize} className="ds-focus-ring inline-flex h-full w-10 items-center justify-center text-fg-muted transition hover:bg-state-hover hover:text-fg-strong">
            {isMaximized ? <Copy aria-hidden="true" className="h-3 w-3 -scale-x-100" /> : <Square aria-hidden="true" className="h-3 w-3" />}
          </button>
          <button type="button" onClick={() => getCurrentWindow().close()} aria-label={t.close} className="ds-focus-ring inline-flex h-full w-10 items-center justify-center text-fg-muted transition hover:bg-danger hover:text-fg-on-accent"><X aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
        </div>
      </header>

      {isWelcome ? (
        <WelcomeScreen
          t={t} recentFiles={welcomeRecentFiles} busy={welcomeBusy} loading={welcomeLoading}
          loadingLabel={welcomeBusyWaiting ? t.engineBooting : undefined}
          onNewFile={handleNewDocument} onOpenFile={() => void handleOpenDocument()}
          onOpenRecent={(path) => void openSngtooFromPath(path)}
        />
      ) : (
      <>
      {/* Document Tabs */}
      <div role="tablist" aria-label={t.documentTabs} className="flex h-[32px] shrink-0 select-none items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-line-subtle bg-canvas px-2">
        {tabs.map((tab) => {
          const selected = tab.id === activeTabId, label = tab.fileName ?? t.untitledDoc;
          return (
            <div
              key={tab.id} role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} draggable
              onDragStart={(e) => { setDraggingTab(tab.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", tab.id); }}
              onDragEnd={() => setDraggingTab(null)}
              onDragOver={(e) => { if (draggingTabIdRef.current && draggingTabIdRef.current !== tab.id) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
              onDrop={(e) => { e.preventDefault(); const from = e.dataTransfer.getData("text/plain") || draggingTabIdRef.current; if (from) reorderTabs(from, tab.id); setDraggingTab(null); }}
              onClick={() => switchToTab(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault(); e.stopPropagation();
                openContextMenu(e.clientX, e.clientY, [
                  { label: t.docSave, shortcut: "Ctrl+S", disabled: savingDoc, onSelect: () => void saveDocumentTab(tab.id, false) },
                  { label: t.docSaveAs, shortcut: "Ctrl+Shift+S", disabled: savingDoc, onSelect: () => void saveDocumentTab(tab.id, true) },
                  ...(tab.path ? [{ separator: true }, { label: t.copyPath, onSelect: () => void navigator.clipboard.writeText(tab.path!) }, { label: t.showInExplorer, onSelect: () => void api.revealFile(tab.path!) }] : []),
                  { separator: true },
                  { label: t.closeTab, shortcut: "Ctrl+W", onSelect: () => requestCloseTab(tab.id) },
                ]);
              }}
              onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); requestCloseTab(tab.id); } }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); switchToTab(tab.id); } }}
              title={`${tab.path ?? t.untitledDoc}${tab.dirty ? ` (${t.unsavedChanges})` : ""}`}
              className={`ds-focus-ring group flex h-[26px] max-w-[180px] shrink-0 cursor-default items-center gap-1.5 rounded-control border px-2 text-xs whitespace-nowrap transition ${
                selected ? "border-line-accent bg-accent-soft text-fg-strong" : "border-transparent bg-surface text-fg-muted hover:bg-state-hover hover:text-fg"
              } ${draggingTabId === tab.id ? "opacity-50" : ""}`}
            >
              <FileText aria-hidden="true" className={`h-3 w-3 shrink-0 ${tab.path ? "text-fg-accent" : "text-fg-subtle"}`} />
              <span className={`truncate ${tab.path ? "font-medium" : "italic"}`}>{label}</span>
              {tab.dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-pill bg-accent" title={t.unsavedChanges} />}
              <button type="button" onClick={(e) => { e.stopPropagation(); requestCloseTab(tab.id); }} title={t.closeTab} aria-label={`${t.closeTab}: ${label}`}
                className="ds-focus-ring ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-chip text-fg-subtle transition hover:bg-state-active hover:text-fg-strong"
              ><X aria-hidden="true" className="h-3 w-3" /></button>
            </div>
          );
        })}
      </div>

      {/* Body: Mode Rail + Context Sidebar + Workspace */}
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[72px] shrink-0 flex-col items-center justify-between border-r border-line-subtle bg-canvas py-3">
          <div className="flex flex-col items-center gap-1.5">
            {([["create", Sparkles, t.modeCreate], ["img2img", ImagePlus, t.modeImg2Img], ["inpaint", Paintbrush, t.modeInpaint], ["gallery", Grid2x2, t.modeGallery]] as const).map(([id, Icon, label]) => (
              <button key={id} type="button" onClick={() => setMode(id)} title={label}
                className={`ds-focus-ring flex w-[64px] flex-col items-center gap-0.5 rounded-card px-0.5 py-2 text-xs leading-tight font-medium transition ${mode === id ? "border border-line-accent bg-accent-soft text-fg-strong" : "text-fg-subtle hover:bg-state-hover hover:text-fg"}`}
              >
                <Icon aria-hidden="true" className="h-icon-md w-icon-md shrink-0" />
                <span className="max-w-full truncate">{label}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-col items-center gap-1.5">
            {updateStatus === "available" && updateInfo && (
              <button type="button" onClick={() => setShowUpdateModal(true)} title={`${t.updateAvailable}: ${updateInfo.version.replace(/^v/i, "")}`}
                className="ds-focus-ring relative flex w-[64px] flex-col items-center gap-0.5 rounded-card px-0.5 py-2 text-xs leading-tight font-medium text-fg-success transition hover:bg-success-soft"
              >
                <Download aria-hidden="true" className="h-icon-md w-icon-md shrink-0" />
                <span className="max-w-full truncate">{t.updateShort}</span>
                <span className="absolute top-1.5 right-2.5 h-1.5 w-1.5 rounded-pill bg-success" />
              </button>
            )}
            <button type="button" onClick={() => setShowMcp(true)} title={config?.mcpEnabled === false ? `${t.mcpModalTitle} (${t.disabled})` : t.mcpModalTitle}
              className={`ds-focus-ring relative flex w-[64px] flex-col items-center gap-0.5 rounded-card px-0.5 py-2 text-xs leading-tight font-medium transition ${
                mcpRunning ? "border border-line-info bg-info-soft text-fg-info" : config?.mcpEnabled === false ? "text-fg-disabled hover:bg-state-hover hover:text-fg-muted" : "text-fg-subtle hover:bg-state-hover hover:text-fg"
              }`}
            >
              {mcpRunning ? <Bot aria-hidden="true" className="h-icon-md w-icon-md shrink-0" /> : <Plug aria-hidden="true" className="h-icon-md w-icon-md shrink-0" />}
              <span className="max-w-full truncate">{mcpRunning ? "AI" : "MCP"}</span>
              <span className={`absolute top-1.5 right-2.5 h-1.5 w-1.5 rounded-pill ${mcpRunning ? "animate-ping bg-info" : config?.mcpEnabled === false ? "bg-control-off" : "bg-success"}`} />
            </button>
          </div>
        </nav>

        {mode !== "gallery" && (
          <>
            <aside style={{ width: sidebarWidth }} className="flex shrink-0 flex-col bg-surface">
              {/* Model & Component Slots Header */}
              <div className="relative flex items-stretch gap-1.5 border-b border-line-subtle px-3 py-2.5">
                <div className="relative min-w-0 flex-1">
                  <select aria-label={t.modelSelectLabel} value={selectedModelKey} disabled={catalog === null && !catalogLoadFailed && parsedCatalog.models.length === 0}
                    onMouseDown={() => refreshCatalogInBackground()} onFocus={() => refreshCatalogInBackground()}
                    title={parsedCatalog.models.length === 0 ? t.rescanModels : undefined}
                    onChange={(e) => { const m = parsedCatalog.models.find((x) => x.key === e.target.value); if (m && isModelSupported(m)) selectModel(m); }}
                    className="ds-focus-ring min-h-8 w-full rounded-control border border-line-control bg-sunken py-1 pr-10 pl-2.5 text-xs font-medium text-fg-strong"
                  >
                    {parsedCatalog.models.length === 0 && <option value="">{catalog === null && !catalogLoadFailed ? t.scanningModels : t.noModelsFound}</option>}
                    {MODEL_FAMILY_ORDER.map(({ key, label }) => groupedModels[key].length > 0 && (
                      <optgroup key={key} label={key === "unsupported" ? t.modelGroupUnsupported : label} disabled={key === "unsupported"}>
                        {groupedModels[key].map((m) => <option key={m.key} value={m.key} disabled={key === "unsupported"}>{m.label}</option>)}
                      </optgroup>
                    ))}
                  </select>
                  {catalogRefreshing && (
                    <span role="status" aria-label={t.rescanModels} title={t.rescanModels} className="pointer-events-none absolute top-1/2 right-8 -translate-y-1/2 text-fg-accent">
                      <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />
                    </span>
                  )}
                </div>
                {currentModel && (
                  <button type="button" onClick={() => setShowComponents((v) => !v)} aria-expanded={showComponents} aria-label={t.components} title={`${t.components} (${currentModel.family.toUpperCase()})`}
                    className={`ds-focus-ring inline-flex w-8 shrink-0 items-center justify-center rounded-control border text-xs transition ${showComponents ? "border-line-accent bg-accent-soft text-fg-accent" : "border-line-control bg-state-hover text-fg hover:bg-state-active"}`}
                  ><SlidersHorizontal aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                )}

              </div>

              {showComponents && currentModel && (
                <div className="space-y-2.5 border-b border-line-subtle bg-sunken px-3.5 py-3 shadow-[inset_2px_0_0_var(--color-accent)]">
                  <div>
                    <label className="mb-1 block text-xs text-fg-muted">{t.modelArch}</label>
                    <select aria-label={t.modelArch} value={archOverrides[currentModel.key] ?? ""} onChange={(e) => updateArchOverride(currentModel.key, e.target.value)} className={SELECT_FIELD}>
                      <option value="">{t.modelArchAuto}</option>
                      {MODEL_ARCH_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                  </div>
                  {currentModel.componentSlotIds.map((slotId: ComponentSlotId) => {
                    const isVae = slotId === "vae", isTae = slotId === "tae";
                    const opts = isVae ? parsedCatalog.vaes : isTae ? parsedCatalog.taes : parsedCatalog.textEncoders;
                    const labels: Record<ComponentSlotId, string> = { llm: t.llmTextEncoder, clip_l: t.clipLSlot, clip_g: t.clipGSlot, t5xxl: t.t5xxlSlot, vae: `${t.vae} ${currentModel.primarySlot === "model" ? t.optional : ""}`, tae: t.taeSlot };
                    return (
                      <div key={slotId}>
                        <label className="mb-1 block text-xs text-fg-muted">{labels[slotId]}</label>
                        <select aria-label={labels[slotId]} value={effectiveSlots[slotId] ?? ""} onChange={(e) => setSlotOverrides((prev) => ({ ...prev, [slotId]: e.target.value }))} className={SELECT_FIELD}>
                          <option value="">{isVae ? t.builtInAuto : t.none}</option>
                          {opts.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}

              {(mode === "create" || mode === "img2img") && (
                <div className="grid grid-cols-3 gap-1 border-b border-line-subtle p-2">
                  {([["prompt", mode === "img2img" ? t.tabDraft : t.tabPrompt, 0], ["params", t.tabParams, 0], ["enhance", t.tabEnhance, activeEnhanceCount]] as const).map(([id, label, badge]) => (
                    <button key={id} type="button" onClick={() => setCreateTab(id)}
                      className={`ds-focus-ring inline-flex items-center justify-center gap-1.5 rounded-control py-1.5 text-xs font-medium transition ${createTab === id ? "bg-state-active text-fg-strong shadow-xs" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
                    >
                      {label}
                      {badge > 0 && <span className="rounded-pill bg-accent-soft px-1.5 text-xs text-fg-accent">{badge}</span>}
                    </button>
                  ))}
                </div>
              )}

              {mode === "inpaint" && (
                <>
                  <div className="border-b border-line-subtle px-3 py-2">
                    <div role="radiogroup" aria-label={t.inpaintMethodLabel} className="grid grid-cols-3 gap-1 rounded-control border border-line-subtle bg-sunken p-0.5">
                      {([
                        ["mask", t.inpaintMethodManual],
                        ["outpaint", t.inpaintTaskOutpaint],
                        ["auto", t.inpaintMethodAuto],
                      ] as const).map(([id, label], idx, arr) => (
                        <button
                          key={id} type="button" role="radio" aria-checked={inpaintTask === id}
                          tabIndex={inpaintTask === id ? 0 : -1}
                          onClick={() => switchInpaintTask(id)}
                          onKeyDown={(e) => {
                            let nextIdx = -1;
                            if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (idx + 1) % arr.length;
                            else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (idx - 1 + arr.length) % arr.length;
                            else if (e.key === "Home") nextIdx = 0;
                            else if (e.key === "End") nextIdx = arr.length - 1;
                            if (nextIdx < 0) return;
                            e.preventDefault();
                            switchInpaintTask(arr[nextIdx][0]);
                            const radios = e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]');
                            radios?.[nextIdx]?.focus();
                          }}
                          className={`ds-focus-ring rounded-control py-1.5 text-xs font-medium transition ${inpaintTask === id ? "bg-state-active text-fg-strong shadow-xs" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
                        >{label}</button>
                      ))}
                    </div>
                  </div>
                  <div className={`grid gap-1 border-b border-line-subtle p-2 ${isAutoInpaint ? "grid-cols-3" : "grid-cols-2"}`}>
                    {(isAutoInpaint
                      ? ([["fix", t.tabFix], ["prompt", t.tabPrompt], ["params", t.tabParams]] as const)
                      : ([["prompt", t.tabPrompt], ["params", t.tabParams]] as const)
                    ).map(([id, label]) => (
                      <button key={id} type="button" onClick={() => setInpaintTab(id)}
                        className={`ds-focus-ring inline-flex items-center justify-center gap-1.5 rounded-control py-1.5 text-xs font-medium transition ${inpaintTab === id ? "bg-state-active text-fg-strong shadow-xs" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
                      >{label}</button>
                    ))}
                  </div>
                </>
              )}

              <div ref={sidebarScrollRef} className="flex-1 space-y-3.5 overflow-y-auto p-3.5">
                {(((mode === "create" || mode === "img2img") && createTab === "prompt") || (mode === "inpaint" && inpaintTab === "prompt")) && (
                  <>
                    <div
                      onDragOver={(e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); setPromptDropActive(true); } }}
                      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPromptDropActive(false); }}
                      onDrop={handlePromptAreaDrop}
                      className={`relative space-y-3.5 rounded-card transition ${promptDropActive ? "ring-2 ring-focus-ring" : ""}`}
                    >
                      {promptDropActive && (
                        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-card border border-dashed border-line-accent bg-scrim text-xs font-medium text-fg-strong">
                          <span className="inline-flex items-center gap-1.5 rounded-control border border-line-accent bg-surface px-3 py-1.5 text-fg-accent shadow-lg">
                            <ScanSearch aria-hidden="true" className="h-icon-sm w-icon-sm" />
                            {t.wd14DropOverlay}
                          </span>
                        </div>
                      )}
                      {mergedPreviewOnly ? (
                        <div>
                          <div className="relative mb-2 flex items-center justify-between gap-2">
                            <span className="text-xs font-medium tracking-wide text-fg-muted">{mode === "inpaint" ? t.inpaintPromptLabel : t.promptLabel}</span>
                            <div className="flex items-center gap-1">
                              {interrogateTriggerButton}
                              <div className="inline-flex rounded-control border border-line-subtle bg-sunken p-0.5">
                                {([["comma", t.promptLayersJoinerComma], ["newline", t.promptLayersJoinerNewline]] as const).map(([id, label]) => (
                                  <button key={id} type="button" onClick={() => setLayerJoiner(id)} className={`ds-focus-ring rounded-chip px-1.5 py-0.5 text-2xs transition ${layerJoiner === id ? "bg-state-active text-fg-strong" : "text-fg-subtle hover:text-fg"}`}>{label}</button>
                                ))}
                              </div>
                              {mergedPreviewEyeButton}
                            </div>
                          </div>
                          <div className="overflow-hidden rounded-card border border-line-subtle bg-canvas px-2.5 py-2 font-mono text-2xs leading-relaxed break-words whitespace-pre-wrap text-fg-accent">
                            {finalPrompt || <span className="text-fg-subtle">—</span>}
                            {finalNegativePrompt && (
                              <div className="mt-1.5 border-t border-dashed border-line-subtle pt-1.5 text-fg-muted">
                                <div className="mb-1 font-sans text-2xs text-fg-subtle">{t.promptLayersNegativeDefault}</div>
                                {finalNegativePrompt}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <>
                          <PromptLayersEditor
                            label={mode === "inpaint" ? t.inpaintPromptLabel : t.promptLabel}
                            layers={positiveLayers} onChange={setPositiveLayers}
                            placeholder={mode === "inpaint" ? t.promptPlaceholderInpaint : t.promptPlaceholder}
                            examplePrompt={mode === "inpaint" ? undefined : currentPromptExample.prompt}
                            exampleTabHint={t.promptExampleTabHint}
                            labels={layerLabels} textareaRef={promptTextareaRef} dragLabel={t.promptLayersDrag}
                            active={activeLayerSection === "positive"} onActivate={() => setActiveLayerSection("positive")}
                            onOpenContextMenu={openContextMenu} onFeedback={showApplyFeedback} headerRightExtra={<>{interrogateTriggerButton}{mergedPreviewEyeButton}</>}
                            headerLeftExtra={
                              <div ref={promptHelpRef} className="relative flex items-center">
                                <button type="button" onClick={() => setShowPromptHelp((v) => !v)} aria-label={t.promptHelpTitle} aria-expanded={showPromptHelp} title={t.promptHelpTitle}
                                  className={`ds-focus-ring inline-flex items-center justify-center rounded-pill p-0.5 transition ${showPromptHelp ? "text-fg-accent" : "text-fg-subtle hover:text-fg"}`}
                                ><Info aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                                {showPromptHelp && (
                                  <div className="absolute top-full left-0 z-40 mt-1.5 w-80 max-w-[calc(100vw-110px)] rounded-overlay border border-line-strong bg-raised p-3.5 shadow-2xl">
                                    <div className="mb-2.5 flex items-center justify-between">
                                      <span className="text-xs font-semibold text-fg-strong">{t.promptHelpTitle}</span>
                                      <button type="button" onClick={() => setShowPromptHelp(false)} aria-label={t.close} className="ds-focus-ring rounded-chip p-0.5 text-fg-muted hover:text-fg-strong"><X aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                                    </div>
                                    <ul className="space-y-2 text-xs">
                                      {[
                                        { codes: ["//", "#", "/* */"], text: t.promptHelpComments },
                                        { codes: ["(tag:1.2)"], text: t.promptHelpWeight },
                                        { codes: ["[from:to:10]", "[from:to:0.5]"], text: t.promptHelpSchedule },
                                        { codes: ["{blue hat|red hat}"], text: t.promptHelpWildcard },
                                      ].map((row, idx) => (
                                        <li key={idx} className={`flex flex-col gap-0.5 ${idx > 0 ? "border-t border-line-subtle pt-2" : ""}`}>
                                          <div className="flex items-center gap-1 font-mono text-2xs text-fg-accent">
                                            {row.codes.map((c) => <span key={c} className="rounded-chip bg-state-hover px-1.5 py-0.5">{c}</span>)}
                                          </div>
                                          <span className="text-fg-muted">{row.text}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </div>
                            }
                          />
                          <PromptLayersEditor
                            label={t.promptLayersNegativeDefault} layers={negativeLayers} onChange={setNegativeLayers}
                            placeholder={t.negativePlaceholder} labels={layerLabels} textareaRef={negativeTextareaRef} dragLabel={t.promptLayersDrag}
                            active={activeLayerSection === "negative"} onActivate={() => setActiveLayerSection("negative")}
                            onOpenContextMenu={openContextMenu} onFeedback={showApplyFeedback}
                          />
                        </>
                      )}
                    </div>

                    {/* LoRAs */}
                    {(!mergedPreviewOnly || selectedLoras.length > 0) && (
                      <div className="rounded-card border border-line-subtle bg-sunken p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-fg">
                            <Layers aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-accent" />
                            {t.loras}
                            {selectedLoras.length > 0 && <span className="rounded-pill bg-accent-soft px-1.5 py-0.5 text-xs text-fg-accent">{selectedLoras.length}</span>}
                          </span>
                          {!mergedPreviewOnly && selectedLoras.length > 0 && <button type="button" onClick={() => setSelectedLoras([])} className="ds-focus-ring text-xs text-fg-subtle hover:text-fg">{t.clear}</button>}
                        </div>
                        {selectedLoras.length > 0 && (
                          <div className="mt-2 space-y-1.5">
                            {selectedLoras.map((l) => {
                              const entry = loraEntryByPath.get(l.path), missing = entry?.missing === true, enabled = l.enabled !== false;
                              const displayName = loraDisplayNames[l.path] || entry?.outputName?.trim() || l.path.split(/[\\/]/).pop()?.replace(/\.safetensors$/i, "") || l.path;
                              const setMult = (multiplier: number) => setSelectedLoras((prev) => prev.map((x) => (x.path === l.path ? { ...x, multiplier } : x)));
                              return (
                                <div key={l.path} className={`flex items-center gap-1.5 rounded-control border px-2 py-1.5 ${missing ? "border-line-danger bg-danger-soft" : "border-line-subtle bg-raised"} ${enabled ? "" : "opacity-55"}`}>
                                  {!mergedPreviewOnly && (
                                    <Switch size="sm" checked={enabled} label={displayName} onChange={(next) => setSelectedLoras((prev) => prev.map((x) => (x.path === l.path ? { ...x, enabled: next } : x)))} />
                                  )}
                                  <span className={`flex min-w-0 flex-1 items-center gap-1 truncate text-xs font-semibold ${missing ? "text-fg-danger line-through" : enabled ? "text-fg" : "text-fg-subtle line-through"}`} title={missing ? `${l.path} — ${t.loraMissingHint}` : l.path}>
                                    {missing && <span className="shrink-0 text-fg-danger no-underline">⚠</span>}
                                    {entry && !entry.missing && loraCompatStatus(entry.baseModel, currentModel?.family, entry.animaLayout, currentModel?.animaLayout) === "bad" && (
                                      <span role="img" aria-label={t.loraIncompatibleHint} title={t.loraIncompatibleHint} className="shrink-0 text-fg-warning no-underline">
                                        <AlertTriangle aria-hidden="true" className="h-icon-sm w-icon-sm" />
                                      </span>
                                    )}
                                    <span className="truncate">{displayName}</span>
                                    {entry && !entry.missing && isAnimaRemap(entry.baseModel, entry.animaLayout, currentModel?.family, currentModel?.animaLayout) && (
                                      <span role="img" aria-label={t.loraAnimaRemapHint} title={t.loraAnimaRemapHint} className="shrink-0 text-fg-info no-underline">
                                        <Info aria-hidden="true" className="h-icon-sm w-icon-sm" />
                                      </span>
                                    )}
                                  </span>
                                  {mergedPreviewOnly ? (
                                    <span className={`shrink-0 font-mono text-2xs ${enabled ? "text-fg-accent" : "text-fg-subtle"}`}>{l.multiplier.toFixed(2)}</span>
                                  ) : (
                                    <>
                                      <input type="range" aria-label={displayName} min={-1.5} max={2} step={0.05} disabled={!enabled} value={l.multiplier} onChange={(e) => setMult(Number(e.target.value))} className="ds-focus-ring h-control-sm min-w-16 flex-1 cursor-pointer disabled:cursor-not-allowed" />
                                      {enabled ? (
                                        <EditableNumber value={l.multiplier} min={-3} max={3} decimals={2} allowNegative ariaLabel={t.loraWeight} onChange={setMult} displayValue={l.multiplier.toFixed(2)} className="ds-focus-ring inline-flex h-control-sm w-12 shrink-0 cursor-text items-center justify-end rounded-chip px-1 font-mono text-2xs text-fg-accent hover:bg-state-hover" inputClassName="ds-focus-ring h-control-sm w-12 shrink-0 rounded-chip border border-line-control bg-sunken px-1 text-right font-mono text-2xs text-fg-accent" />
                                      ) : (
                                        <span className="inline-flex h-control-sm w-12 shrink-0 items-center justify-end rounded-chip px-1 font-mono text-2xs text-fg-subtle">{l.multiplier.toFixed(2)}</span>
                                      )}
                                      <button type="button" onClick={() => toggleLora(l.path)} aria-label={t.loraRemove} className="ds-focus-ring shrink-0 rounded-chip text-fg-subtle hover:text-fg-danger"><X aria-hidden="true" className="h-3 w-3" /></button>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {!mergedPreviewOnly && (
                          <button type="button" onClick={() => { setShowLoraBrowser(true); if (!loraEntries.length) void loadLoraIndex(false); }}
                            className="ds-focus-ring mt-2 flex w-full items-center justify-center gap-1.5 rounded-control border border-dashed border-line-accent bg-accent-subtle px-2 py-1.5 text-xs text-fg-accent transition hover:bg-accent-soft"
                          ><Layers aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.loraOpenBrowser}</button>
                        )}
                      </div>
                    )}

                    {/* Img2Img / ControlNet / Reference Controls */}
                    {mode === "img2img" && (
                      <div className="space-y-2.5">
                        <div className={`rounded-card border p-2.5 transition ${useInitImage ? "border-line-info bg-info-soft" : "border-line-subtle bg-sunken"}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-xs font-medium text-fg-strong"><ImageIcon aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-info" /><Tooltip content={t.img2imgInitHint}>{t.img2imgInitToggle}</Tooltip></span>
                            <Switch size="sm" checked={useInitImage} onChange={setUseInitImage} label={t.img2imgInitToggle} />
                          </div>
                          {useInitImage ? (
                            <SliderField label={t.strength} tooltip={t.fieldHintStrength} valueText={strength.toFixed(2)} value={strength} min={0.05} max={1} editMin={0} editMax={1} step={0.05} onChange={setStrength} className="mt-2.5 border-t border-line-subtle pt-2" />
                          ) : <p className="mt-1.5 text-xs text-fg-subtle">{t.img2imgInitHint}</p>}
                        </div>

                        <div className={`rounded-card border p-2.5 transition ${controlEnabled ? "border-line-accent bg-accent-subtle" : "border-line-subtle bg-sunken"}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-xs font-medium text-fg-strong">
                              <Network aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-accent" />{t.controlNetTitle}
                              {selectedControlNet?.isUnion && controlEnabled && <span className="rounded-chip bg-accent-soft px-1.5 py-0.5 text-2xs text-fg-accent">Union</span>}
                            </span>
                            <Switch size="sm" checked={controlEnabled} onChange={setControlEnabled} label={t.controlNetTitle} />
                          </div>
                          {controlEnabled && (
                            <div className="mt-2.5 space-y-2.5 border-t border-line-subtle pt-2.5">
                              {currentModel && currentModel.family !== "sdxl" && (
                                <div className="flex items-center justify-between gap-2 rounded-control border border-line-warning bg-warning-soft px-2 py-1.5 text-sm text-fg-warning">
                                  <span>{t.controlNetSdxlOnly}</span>
                                  {firstSdxlModel && <button type="button" onClick={() => selectModel(firstSdxlModel)} className="ds-focus-ring shrink-0 rounded-chip bg-warning-soft px-2 py-0.5 text-xs font-semibold text-fg-warning hover:bg-state-hover">{t.switchToSdxl}</button>}
                                </div>
                              )}
                              {!parsedCatalog.controlNets.length ? (
                                <div className="text-sm text-fg-subtle">{t.noControlNetsFound}</div>
                              ) : (
                                <>
                                  <div>
                                    <FieldTitle tooltip={t.fieldHintControlNetModel} className="mb-1 block text-sm text-fg-muted">{t.controlNetModel}</FieldTitle>
                                    <select aria-label={t.controlNetModel} value={controlNetId} className={SELECT_FIELD} onChange={(e) => {
                                      const id = e.target.value; setControlNetId(id);
                                      const opt = parsedCatalog.controlNets.find((c) => c.id === id);
                                      if (opt && !opt.isUnion && opt.defaultType) setControlType(opt.defaultType);
                                    }}>
                                      {parsedCatalog.controlNets.map((cn) => <option key={cn.id} value={cn.id}>{cn.label}{cn.isUnion ? " ★" : ""}</option>)}
                                    </select>
                                  </div>
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <FieldTitle tooltip={t.fieldHintControlNetType} className="mb-1 block text-sm text-fg-muted">{t.controlNetType}</FieldTitle>
                                      <select aria-label={t.controlNetType} value={controlType} onChange={(e) => setControlType(e.target.value)} className={SELECT_FIELD}>
                                        {CONTROL_TYPES.map((ct) => <option key={ct.id} value={ct.id}>{ct.label}</option>)}
                                      </select>
                                    </div>
                                    <div>
                                      <FieldTitle tooltip={t.fieldHintControlNetPreprocessor} className="mb-1 block text-sm text-fg-muted">{t.controlNetPreprocessor}</FieldTitle>
                                      <select aria-label={t.controlNetPreprocessor} value={controlPreprocessor} onChange={(e) => setControlPreprocessor(e.target.value as ControlPreprocessor)} className={SELECT_FIELD}>
                                        <option value="none">{t.prepNone}</option><option value="canny">{t.prepCanny}</option>
                                        <option value="invert_lineart">{t.prepInvertLineart}</option><option value="scribble">{t.prepScribble}</option><option value="depth">{t.prepDepth}</option>
                                      </select>
                                    </div>
                                  </div>
                                  {controlPreprocessor === "depth" && effectivePreprocessors && !effectivePreprocessors.depth && (
                                    <div className="flex items-center justify-between gap-2 rounded-control border border-line-warning bg-warning-soft px-2 py-1.5 text-xs text-fg-warning">
                                      <span className="min-w-0">{t.depthModelMissing}</span>
                                      <button type="button" onClick={() => openSettings("paths")} className="ds-focus-ring shrink-0 rounded-chip border border-line-warning px-2 py-0.5 text-xs font-semibold hover:bg-state-hover">{t.settings}</button>
                                    </div>
                                  )}
                                  {controlPreprocessor === "depth" && effectivePreprocessors?.depth && (controlPreprocessPending || controlPreprocessError) && (
                                    <div role={controlPreprocessError ? "alert" : "status"} className={`rounded-control border px-2 py-1.5 text-xs ${controlPreprocessError ? "border-line-danger bg-danger-soft text-fg-danger" : "border-line-accent bg-accent-subtle text-fg-accent"}`}>
                                      {controlPreprocessError || t.depthProcessing}
                                    </div>
                                  )}
                                  {controlPreprocessor === "canny" && (
                                    <div className="grid grid-cols-2 gap-2 rounded-control border border-line-subtle bg-canvas p-2">
                                      <SliderField label={t.cannyLow} tooltip={t.fieldHintCannyLow} value={cannyLow} min={10} max={200} editMin={0} editMax={255} onChange={setCannyLow} />
                                      <SliderField label={t.cannyHigh} tooltip={t.fieldHintCannyHigh} value={cannyHigh} min={40} max={255} editMin={0} editMax={255} onChange={setCannyHigh} />
                                    </div>
                                  )}
                                  <SliderField label={t.controlNetStrength} tooltip={t.fieldHintControlNetStrength} valueText={controlStrength.toFixed(2)} value={controlStrength} min={0.1} max={1.5} editMin={0} editMax={2} step={0.05} onChange={setControlStrength} />
                                  <div className="space-y-1.5">
                                    <div className="grid grid-cols-2 gap-1 rounded-control border border-line-subtle bg-sunken p-0.5 text-xs">
                                      {([[false, t.controlNetSourceCanvas], [true, t.controlNetSourceSeparate]] as const).map(([sep, label]) => (
                                        <button key={String(sep)} type="button" onClick={() => setControlUseSeparate(sep)} className={`ds-focus-ring rounded-chip py-1 font-medium transition ${controlUseSeparate === sep ? "bg-state-active text-fg-strong" : "text-fg-subtle hover:text-fg"}`}>{label}</button>
                                      ))}
                                    </div>
                                    {controlUseSeparate && (
                                      <div>
                                        <input ref={separateCtrlInputRef} type="file" accept="image/*" aria-label={t.controlNetUploadGuide} className="hidden" onChange={(e) => {
                                          const f = e.target.files?.[0]; if (!f) return;
                                          const r = new FileReader(); r.onload = () => { if (typeof r.result === "string") setSeparateControlUrl(r.result); }; r.readAsDataURL(f); e.target.value = "";
                                        }} />
                                        {separateControlUrl ? (
                                          <div className="relative overflow-hidden rounded-control border border-line-subtle">
                                            <img src={separateControlUrl} alt={t.controlNetSourceSeparate} className="max-h-24 w-full bg-canvas object-contain" />
                                            <button type="button" aria-label={t.clear} onClick={() => setSeparateControlUrl(null)} className="ds-focus-ring absolute top-1 right-1 rounded-chip bg-scrim p-0.5 text-fg hover:bg-danger"><X aria-hidden="true" className="h-3 w-3" /></button>
                                          </div>
                                        ) : (
                                          <button type="button" onClick={() => separateCtrlInputRef.current?.click()} className="ds-focus-ring flex w-full items-center justify-center gap-1.5 rounded-control border border-dashed border-line-strong py-2.5 text-sm text-fg-muted hover:border-line-accent hover:text-fg">
                                            <Upload aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.controlNetUploadGuide}
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="rounded-card border border-line-subtle bg-sunken p-2.5">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-xs font-medium text-fg">
                              <Images aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-accent" />{t.refImagesTitle}
                              {refImages.length > 0 && <span className="rounded-pill bg-accent-soft px-1.5 text-xs text-fg-accent">{refImages.length}</span>}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {refImages.length > 0 && <button type="button" onClick={() => setRefImages([])} className="ds-focus-ring text-xs text-fg-subtle hover:text-fg">{t.clear}</button>}
                              <button type="button" onClick={() => refImageInputRef.current?.click()} className="ds-focus-ring inline-flex items-center gap-1 rounded-chip border border-line-control bg-state-hover px-2 py-0.5 text-xs text-fg hover:border-line-accent"><Plus aria-hidden="true" className="h-3 w-3" /> {t.addRefImage}</button>
                            </div>
                          </div>
                          <input ref={refImageInputRef} type="file" accept="image/*" multiple aria-label={t.addRefImage} className="hidden" onChange={(e) => {
                            Array.from(e.target.files ?? []).forEach((f) => { const r = new FileReader(); r.onload = () => { if (typeof r.result === "string") setRefImages((p) => (p.length < 4 ? [...p, r.result as string] : p)); }; r.readAsDataURL(f); });
                            e.target.value = "";
                          }} />
                          {refImages.length > 0 ? (
                            <div className="mt-2 grid grid-cols-4 gap-1.5">
                              {refImages.map((src, idx) => (
                                <div key={idx} className="group relative aspect-square overflow-hidden rounded-chip border border-line-subtle bg-canvas">
                                  <img src={src} alt={`${t.refImagesTitle} ${idx + 1}`} className="h-full w-full object-cover" />
                                  <button type="button" aria-label={t.wd14ButtonAria} title={t.wd14ButtonAria} onClick={() => openInterrogate({ id: `ws-ref-${idx}`, label: t.wd14SourceRef.replace("{n}", String(idx + 1)), src, imageDataUrl: src })} className="absolute bottom-0.5 left-0.5 inline-flex h-control-sm w-control-sm items-center justify-center rounded-chip bg-scrim text-fg-accent opacity-0 transition hover:bg-accent-solid hover:text-fg-on-accent focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring group-hover:opacity-100"><ScanSearch aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                                  <button type="button" aria-label={t.clear} onClick={() => setRefImages((p) => p.filter((_, i) => i !== idx))} className="ds-focus-ring absolute top-0.5 right-0.5 rounded-chip bg-scrim p-0.5 text-fg hover:bg-danger"><X aria-hidden="true" className="h-2.5 w-2.5" /></button>
                                </div>
                              ))}
                            </div>
                          ) : <p className="mt-1 text-xs text-fg-subtle">{t.refImagesHint}</p>}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* PARAMS TAB */}
                {(((mode === "create" || mode === "img2img") && createTab === "params") || (mode === "inpaint" && inpaintTab === "params")) && (
                  <>
                    {mode !== "inpaint" && (() => {
                      const isLandscape = width > height;
                      return (
                        <div className="space-y-2">
                          <FieldTitle tooltip={t.fieldHintAspectAndSize} className="block text-sm font-medium tracking-wide text-fg-muted uppercase">{t.aspectAndSize}</FieldTitle>
                          <div className="grid grid-cols-5 gap-1">
                            {SIZE_PRESETS.map((p) => {
                              const pw = isLandscape ? p.h : p.w;
                              const ph = isLandscape ? p.w : p.h;
                              const [a, b] = p.label.split(":");
                              const label = isLandscape && a !== b ? `${b}:${a}` : p.label;
                              return (
                                <button key={p.label} type="button" onClick={() => { setWidth(pw); setHeight(ph); }} title={`${pw}×${ph}`}
                                  className={`ds-focus-ring rounded-control border py-1.5 text-center text-sm font-semibold transition ${width === pw && height === ph ? "border-line-accent bg-accent-soft text-fg-strong" : "border-line-subtle bg-sunken text-fg-muted hover:border-line-strong hover:text-fg"}`}
                                >{label}</button>
                              );
                            })}
                          </div>
                          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                            <div className="flex items-center gap-2 rounded-control border border-line-control bg-sunken px-2.5 py-1.5">
                              <span className="text-sm text-fg-subtle">W</span>
                              <DraftNumberInput ariaLabel="W" step={64} min={256} max={2048} value={width} onChange={(v) => { sizeRef.current.width = v; setWidth(v); }} className="ds-focus-ring w-full bg-transparent font-mono text-xs text-fg-strong" />
                            </div>
                            <button type="button" onClick={() => { const { width: w, height: h } = sizeRef.current; sizeRef.current = { width: h, height: w }; setWidth(h); setHeight(w); }} aria-label={t.swap} title={t.swap}
                              className="ds-focus-ring inline-flex h-full items-center justify-center rounded-control border border-line-control bg-sunken px-2 text-fg-muted transition hover:border-line-strong hover:text-fg-strong"
                            ><ArrowLeftRight aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                            <div className="flex items-center gap-2 rounded-control border border-line-control bg-sunken px-2.5 py-1.5">
                              <span className="text-sm text-fg-subtle">H</span>
                              <DraftNumberInput ariaLabel="H" step={64} min={256} max={2048} value={height} onChange={(v) => { sizeRef.current.height = v; setHeight(v); }} className="ds-focus-ring w-full bg-transparent font-mono text-xs text-fg-strong" />
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    <div className={`space-y-3 ${mode !== "inpaint" ? "border-t border-line-subtle pt-3" : ""}`}>
                      <div className="grid grid-cols-2 gap-3">
                        <SliderField label={t.steps} tooltip={t.fieldHintSteps} value={steps} min={1} max={50} editMin={1} editMax={100} onChange={setSteps} />
                        <SliderField label={t.cfg} tooltip={t.fieldHintCfg} valueText={cfgScale.toFixed(1)} value={cfgScale} min={1} max={12} editMin={0} editMax={30} step={0.5} onChange={setCfgScale} />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <FieldTitle tooltip={t.fieldHintSampler}>{t.sampler}</FieldTitle>
                          <select aria-label={t.sampler} value={samplingMethod} onChange={(e) => setSamplingMethod(e.target.value)} className={SELECT_FIELD}>{samplers.map((s) => <option key={s} value={s}>{s}</option>)}</select>
                        </div>
                        <div>
                          <FieldTitle tooltip={t.fieldHintScheduler}>{t.scheduler}</FieldTitle>
                          <select aria-label={t.scheduler} value={scheduler} onChange={(e) => setScheduler(e.target.value)} className={SELECT_FIELD}>{schedulers.map((s) => <option key={s} value={s}>{s}</option>)}</select>
                        </div>
                      </div>
                      <div>
                        <FieldTitle tooltip={t.fieldHintSeed}>{t.seedLabel}</FieldTitle>
                        <div className="flex gap-1">
                          <input type="number" aria-label={t.seedLabel} value={seed} onChange={(e) => setSeed(Number(e.target.value))} className={NUM_FIELD} />
                          <button type="button" onClick={() => setSeed(-1)} aria-label={t.randomSeed} title={t.randomSeed} className="ds-focus-ring rounded-control border border-line-control bg-sunken px-2 text-fg-muted hover:text-fg-strong"><Dices aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <FieldTitle tooltip={t.fieldHintLivePreview}>{t.livePreview}</FieldTitle>
                          <select aria-label={t.livePreview} value={previewMode} className={SELECT_FIELD} onChange={(e) => { const next = normalizePreviewMode(e.target.value, "proj"); setPreviewMode(next); persistUiPrefs({ previewMode: next }); }}>
                            <option value="proj">{t.previewProj}</option><option value="tae">{t.previewTae}</option><option value="none">{t.previewOff}</option><option value="vae">{t.previewVae}</option>
                          </select>
                        </div>
                        {(currentModel?.family === "sdxl" || currentModel?.family === "sd1") && (
                          <div>
                            <FieldTitle tooltip={t.fieldHintClipSkip}>{t.clipSkip}</FieldTitle>
                            <input type="number" aria-label={t.clipSkip} min={-1} max={4} value={clipSkip} onChange={(e) => setClipSkip(Number(e.target.value))} className={NUM_FIELD} />
                          </div>
                        )}
                      </div>
                      {previewMode === "tae" && !effectiveSlots.tae && (
                        <div className="flex items-center justify-between gap-2 rounded-control border border-line-subtle bg-sunken px-2.5 py-1.5 text-xs">
                          <span className="text-fg-warning">{t.taeMissingHint}</span>
                          {currentModel?.componentSlotIds.includes("tae") && <button type="button" onClick={() => setShowComponents(true)} className="ds-focus-ring shrink-0 text-fg-accent hover:text-fg-strong">{t.components}</button>}
                        </div>
                      )}
                      {mode === "inpaint" ? (
                        <div className="space-y-3 border-t border-line-subtle pt-3">
                          {inpaintCanvasMode && (
                            <SliderField label={t.maskFeather} tooltip={t.maskFeatherHint} valueText={`${inpaintMaskFeather}px`} value={inpaintMaskFeather} min={0} max={48} editMin={0} editMax={64} step={2} onChange={setInpaintMaskFeather} />
                          )}
                          <div className="flex items-center justify-between text-xs text-fg">
                            <Tooltip content={t.vaeTilingHint}>{t.vaeTilingLabel}</Tooltip>
                            <Switch size="sm" checked={vaeTiling} onChange={setVaeTiling} label={t.vaeTilingLabel} />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5 border-t border-line-subtle pt-3">
                          <div>
                            <FieldTitle tooltip={t.seamlessHint} className="mb-1.5 block text-sm text-fg-muted">{t.seamlessTiling}</FieldTitle>
                            <div className="grid grid-cols-4 gap-1 rounded-control border border-line-subtle bg-sunken p-0.5 text-xs">
                              {([["none", t.seamlessOff], ["both", t.seamlessBoth], ["x", t.seamlessX], ["y", t.seamlessY]] as [CircularMode, string][]).map(([id, label]) => (
                                <button key={id} type="button" onClick={() => setCircularMode(id)} className={`ds-focus-ring rounded-chip py-1 font-medium transition ${circularMode === id ? (id === "none" ? "bg-state-active text-fg-strong" : "border border-line-info bg-info-soft text-fg-info") : "text-fg-subtle hover:text-fg"}`}>{label}</button>
                              ))}
                            </div>
                            <p className="mt-1 text-xs text-fg-subtle">{t.seamlessHint}</p>
                          </div>
                          <div className="rounded-control border border-line-subtle bg-sunken px-2.5 py-2">
                            <div className="flex items-center justify-between text-xs text-fg">
                              <Tooltip content={t.vaeTilingHint}>{t.vaeTilingLabel}</Tooltip>
                              <Switch size="sm" checked={vaeTiling} onChange={setVaeTiling} label={t.vaeTilingLabel} />
                            </div>
                            <p className="mt-1 text-xs text-fg-subtle">{t.vaeTilingHint}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* ENHANCE TAB */}
                {(mode === "create" || mode === "img2img") && createTab === "enhance" && (
                  <div className="space-y-2.5">
                    <div className={`rounded-card border p-3 transition ${hiresEnabled ? "border-line-accent bg-accent-subtle" : "border-line-subtle bg-sunken"}`}>
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-2 text-xs font-medium text-fg-strong"><Maximize2 aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-accent" /><Tooltip content={t.fieldHintHiresFix}>{t.hiresFix}</Tooltip></span>
                        <Switch size="sm" checked={hiresEnabled} onChange={setHiresEnabled} label={t.hiresFix} />
                      </div>
                      {hiresEnabled && (
                        <div className="mt-3 space-y-2.5 border-t border-line-subtle pt-2.5">
                          <div>
                            <FieldTitle tooltip={t.fieldHintUpscaler} className="mb-1 block text-sm text-fg-muted">{t.upscaler}</FieldTitle>
                            <select aria-label={t.upscaler} value={hires.upscaler} onChange={(e) => setHires({ ...hires, upscaler: e.target.value })} className={SELECT_FIELD}>
                              {hiresUpscalers.map((u) => <option key={u.name} value={u.name}>{u.name} {u.model ? "(Model)" : ""}</option>)}
                            </select>
                          </div>
                          <div className="grid grid-cols-2 gap-2.5">
                            <SliderField label={t.scale} tooltip={t.fieldHintScale} valueText={`${hires.scale.toFixed(2)}×`} value={hires.scale} min={1.25} max={2.0} editMin={1.1} editMax={4} step={0.05} onChange={(scale) => setHires({ ...hires, scale })} />
                            <SliderField label={t.denoise} tooltip={t.fieldHintDenoise} valueText={hires.denoisingStrength.toFixed(2)} value={hires.denoisingStrength} min={0.2} max={0.75} editMin={0.1} editMax={0.95} step={0.05} onChange={(denoisingStrength) => setHires({ ...hires, denoisingStrength })} />
                          </div>
                          <SliderField label={t.secondPassSteps} tooltip={t.fieldHintSecondPassSteps} value={hires.steps} min={1} max={30} editMin={1} editMax={100} onChange={(steps) => setHires({ ...hires, steps })} />
                          <div className="text-xs text-fg-subtle">{t.outputApprox} {Math.round((width * hires.scale) / 64) * 64}×{Math.round((height * hires.scale) / 64) * 64}</div>
                        </div>
                      )}
                    </div>
                    <DetailerFixCard tone="face" t={t} opts={{ ...faceFix, enabled: faceFixEnabled }} onPatch={(p) => patchEnhanceDetailer("face", p)} models={installedFaceModels} promptLayers={positiveLayers} />
                    <DetailerFixCard tone="hand" t={t} opts={{ ...handFix, enabled: handFixEnabled }} onPatch={(p) => patchEnhanceDetailer("hand", p)} models={installedHandModels} promptLayers={positiveLayers} />
                  </div>
                )}

                {/* AUTO FIX TAB: face/hand detailers & standalone upscaler */}
                {isAutoInpaint && inpaintTab === "fix" && (
                  <div className="space-y-3">
                    <DetailerFixCard tone="face" t={t} opts={{ ...faceFix, enabled: refineFaceEnabled, model: resolvedRefineFaceModel }} onPatch={(p) => patchRefineDetailer("face", p)} models={installedFaceModels} promptLayers={positiveLayers} />
                    <DetailerFixCard tone="hand" t={t} opts={{ ...handFix, enabled: refineHandEnabled, model: resolvedRefineHandModel }} onPatch={(p) => patchRefineDetailer("hand", p)} models={installedHandModels} promptLayers={positiveLayers} />
                    <div className="rounded-card border border-line-subtle bg-sunken p-3">
                      <label htmlFor="refine-upscaler" className="mb-1.5 block text-xs font-medium text-fg">{t.standaloneUpscale}</label>
                      <select id="refine-upscaler" value={refineUpscaler} onChange={(e) => setRefineUpscaler(e.target.value)} className={SELECT_FIELD}>
                        <option value="None">{t.keepResolution}</option>
                        {modelUpscalers.map((u) => <option key={u.name} value={u.name}>{u.name}</option>)}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Pinned Bottom Action Footer */}
              <div className="space-y-2 border-t border-line-subtle bg-surface p-3">
                {inpaintCanvasMode && (
                  <SliderField label={t.inpaintStrength} tooltip={t.inpaintStrengthHint} valueText={inpaintStrength.toFixed(2)} value={inpaintStrength} min={0.2} max={1} editMin={0} editMax={1} step={0.05} onChange={setInpaintStrength} />
                )}
                {activeSummaryBadges.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {activeSummaryBadges.map((b) => <span key={b.text} className={`rounded-chip px-1.5 py-0.5 text-xs ${b.cls}`}>{b.text}</span>)}
                  </div>
                )}

                {genQueue.length > 0 && !isAutoInpaint && (
                  <div className="mb-2 rounded-card border border-line-accent bg-accent-subtle">
                    <div className="flex items-center justify-between px-2.5 py-1.5 text-xs">
                      <button type="button" onClick={() => setShowQueueList((v) => !v)} className="ds-focus-ring flex items-center gap-1.5 font-medium text-fg-accent hover:text-fg-strong">
                        <ListOrdered aria-hidden="true" className="h-icon-sm w-icon-sm" />
                        <span>{t.queuedJobs} ({genQueue.length})</span>
                        {showQueueList ? <ChevronDown aria-hidden="true" className="h-3 w-3" /> : <ChevronRight aria-hidden="true" className="h-3 w-3" />}
                      </button>
                      <button type="button" onClick={() => { setGenQueue([]); setShowQueueList(false); }} className="ds-focus-ring text-xs text-fg-muted hover:text-fg-danger">{t.clearQueue}</button>
                    </div>
                    {showQueueList && (
                      <div className="max-h-36 divide-y divide-line-subtle overflow-y-auto border-t border-line-subtle px-2 py-1">
                        {genQueue.map((q, idx) => (
                          <div key={q.id} className="flex items-center gap-2 py-1 text-xs">
                            <span className="shrink-0 font-mono text-fg-subtle">#{idx + 1}</span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-fg">{q.req.prompt}</div>
                              <div className="truncate text-2xs text-fg-subtle">{q.req.modelLabel} · {q.req.width}×{q.req.height}</div>
                            </div>
                            <button type="button" aria-label={t.removeFromQueue} onClick={() => setGenQueue((prev) => prev.filter((item) => item.id !== q.id))} className="ds-focus-ring shrink-0 rounded-chip p-0.5 text-fg-subtle hover:bg-danger-soft hover:text-fg-danger"><X aria-hidden="true" className="h-3 w-3" /></button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {isAutoInpaint ? (
                  <>
                    <button type="button" onClick={handleDetectDetailerCrops} disabled={!hasAutoInpaintInput || cropsBusy || refineBusy || isBusy || !(refineFaceActive || refineHandActive)}
                      className={`ds-focus-ring flex w-full items-center justify-center gap-1.5 rounded-control border px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${detailerCrops ? "border-line-accent bg-accent-soft text-fg-accent" : "border-line-control bg-state-hover text-fg hover:bg-state-active"}`}
                    >{cropsBusy && <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />}{t.previewCrops}</button>
                    <button type="button" onClick={handleRunRefine} disabled={!hasAutoInpaintInput || isBusy || unloadingModel || serverStatus.state !== "ready"}
                      className="ds-focus-ring flex w-full items-center justify-center gap-2 rounded-control bg-accent-solid py-2.5 text-xs font-semibold text-fg-on-accent shadow-lg transition hover:bg-accent-solid-hover active:bg-accent-solid-active disabled:opacity-40"
                    >
                      {refineBusy ? <><Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />{t.refining}</> : <><Wand2 aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.runRefinePass}</>}
                    </button>
                  </>
                ) : isBusy ? (
                  <div className="flex items-stretch gap-2">
                    <button type="button" onClick={handleGenerate} disabled={serverStatus.state !== "ready" || !currentModel} className="ds-focus-ring flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-control bg-accent-solid py-2.5 text-xs font-semibold text-fg-on-accent shadow-lg transition hover:bg-accent-solid-hover disabled:cursor-not-allowed disabled:opacity-40">
                      <Plus aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0" /><span className="truncate">{t.addToQueue}</span>
                    </button>
                    <button type="button" onClick={handleCancel} disabled={Boolean(postProcessStage) || mcpRunning} title={postProcessStage ? formatPostProcessStage(postProcessStage, t) : `${t.cancel} (${formatJobStage(jobStage, jobStagePass, t) || t.working})`}
                      className="ds-focus-ring inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control bg-danger px-3 py-2.5 text-xs font-semibold text-fg-on-accent transition hover:opacity-90 disabled:opacity-50"
                    >
                      {postProcessStage ? <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" /> : <Square aria-hidden="true" className="h-3 w-3 fill-current" />}{t.cancel}
                    </button>
                  </div>
                ) : (
                  <button type="button" onClick={handleGenerate} disabled={serverStatus.state !== "ready" || !currentModel}
                    className="ds-focus-ring flex w-full items-center justify-center gap-2 rounded-control bg-accent-solid py-2.5 text-xs font-semibold text-fg-on-accent shadow-lg transition hover:bg-accent-solid-hover active:bg-accent-solid-active disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {mode === "inpaint" ? <><Paintbrush aria-hidden="true" className="h-icon-sm w-icon-sm" /> {inpaintTask === "outpaint" ? t.outpaintAction : t.inpaintMasked}</>
                      : mode === "img2img" ? <><ImagePlus aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.generateFromDraft}</>
                      : <><Sparkles aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.generate}</>}
                  </button>
                )}
              </div>
            </aside>

            <div role="separator" aria-orientation="vertical" aria-label={t.dragToResize} title={t.dragToResize} onPointerDown={startSidebarResize}
              onDoubleClick={() => { const next = clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH); setSidebarWidth(next); persistUiPrefs({ sidebarWidth: next }); }}
              className="group relative flex w-1.5 shrink-0 cursor-col-resize select-none items-center justify-center bg-canvas"
            >
              <div className={`h-full w-px transition-colors ${resizingSidebar ? "w-[2px] bg-accent" : "bg-line-subtle group-hover:w-[2px] group-hover:bg-accent"}`} />
            </div>
          </>
        )}

        {/* Main Right Area */}
        <main className={`flex min-w-0 flex-1 flex-col bg-canvas transition ${mcpRunning ? "ring-1 ring-inset ring-line-info" : ""}`}>
          {/* Kept mounted so Sketch Pad bitmap survives workspace switches */}
          <div className={mode === "img2img" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <DraftStudioCanvas
              t={t} active={mode === "img2img"} sourceMode={draftSourceMode} onSourceModeChange={handleDraftSourceModeChange}
              targetWidth={width} targetHeight={height} onMatchSize={(w, h) => { setWidth(w); setHeight(h); }}
              uploadedDataUrl={uploadedDraftUrl} onUploadImage={(u) => { setUploadedDraftUrl(u); setDraftCanvasDataUrl(u); }}
              onClearUploaded={() => { setUploadedDraftUrl(null); setDraftCanvasDataUrl(null); }}
              onLoadFromActiveGallery={activeItem || gallery[0] ? () => sendToImg2Img((activeItem ?? gallery[0])!) : null}
              onDraftExport={setDraftCanvasDataUrl} sketchDataUrl={sketchDataUrl} onSketchChange={setSketchDataUrl}
              controlPreviewUrl={controlEnabled && controlPreprocessor !== "none" ? processedControlUrl : null}
              showControlPreview={showControlPreview} onToggleControlPreview={() => setShowControlPreview((v) => !v)}
              resultImageSrc={mcpSourceSrc ?? (activeItem ? galleryItemSrc(activeItem) : null)}
              livePreviewB64={browsingDuringBusy ? null : livePreviewSrc}
              isBusy={isBusy} mcpRunning={mcpRunning} browsingDuringBusy={browsingDuringBusy} onReturnToLivePreview={() => setBrowseWhileBusy(false)}
              resultStageRef={mode === "img2img" ? setPreviewStageEl : undefined}
              resultOverlay={mode === "img2img" ? renderCropOverlay() : null}
              resultHud={mode === "img2img" ? renderPreviewHud(null) : null}
              onInterrogateDraft={uploadedDraftUrl ? () => openInterrogate({ id: "ws-draft", label: t.wd14SourceDraft, src: uploadedDraftUrl, imageDataUrl: uploadedDraftUrl }) : undefined}
            />
          </div>

          {mode === "gallery" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-line-subtle bg-surface px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-fg-strong">{t.galleryTitle} ({filteredGallery.length})</span>
                  <div className="relative w-64">
                    <Search aria-hidden="true" className="pointer-events-none absolute top-1.5 left-2.5 h-icon-sm w-icon-sm text-fg-subtle" />
                    <input aria-label={t.filterGallery} value={gallerySearch} onChange={(e) => setGallerySearch(e.target.value)} placeholder={t.filterGallery}
                      className="ds-focus-ring w-full rounded-control border border-line-control bg-sunken py-1 pr-2.5 pl-8 text-xs text-fg-strong placeholder:text-fg-subtle"
                    />
                  </div>
                </div>
                <button type="button" onClick={() => api.openOutputFolder()} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control border border-line-control bg-state-hover px-2.5 py-1 text-xs text-fg hover:bg-state-active">
                  <FolderOpen aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.openFolder}
                </button>
              </div>
              <GalleryMasonry items={filteredGallery} activeId={activeItem?.id ?? null} t={t}
                onOpen={(item) => { setPreviewB64(null); setActiveItem(item); setMode("create"); if (isBusy) setBrowseWhileBusy(true); }}
                onItemContextMenu={(item, x, y) => openGalleryItemMenu(item, x, y)}
              />
            </div>
          ) : mode === "img2img" ? null : inpaintCanvasMode ? (
            <InpaintCanvas
              key={activeTabId} t={t} task={inpaintTask === "outpaint" ? "outpaint" : "mask"}
              imageSrc={inpaintBaseSrc} strokesCanvas={inpaintStrokesCanvas} onStrokesCanvasChange={setInpaintStrokesCanvas}
              padding={effectiveInpaintPadding} invertMask={inpaintInvertMask} onInvertMaskChange={setInpaintInvertMask} maskFeather={inpaintMaskFeather}
              rmbgReady={effectivePreprocessors ? effectivePreprocessors.rmbg : undefined} onPaddingChange={setInpaintPadding}
              onUploadImage={handleUploadInpaintImage}
              onExportChange={handleInpaintExportChange}
              livePreviewSrc={isBusy && !browsingDuringBusy && livePreviewSrc ? toPngDataUrl(livePreviewSrc) : null}
              latestResultSrc={inpaintLatestResult ? galleryItemSrc(inpaintLatestResult) : null}
              viewMode={inpaintViewMode} onViewModeChange={setInpaintViewMode}
              onUseLatestAsBase={inpaintLatestResult ? () => { setActiveItem(inpaintLatestResult); void openInInpaint(inpaintLatestResult, inpaintTask); } : undefined}
              onResultClick={inpaintLatestResult ? () => { setActiveItem(inpaintLatestResult); setLightboxOpen(true); } : undefined}
              onResultContextMenu={inpaintLatestResult ? (e) => { e.preventDefault(); e.stopPropagation(); openGalleryItemMenu(inpaintLatestResult, e.clientX, e.clientY, true); } : undefined}
              hud={renderPreviewHud(inpaintLatestResult && !(isBusy && !browsingDuringBusy && livePreviewSrc) ? "top-14 left-4" : "top-3 left-4")}
            />
          ) : isAutoInpaint ? (
            <AutoInpaintStage
              t={t}
              imageSrc={inpaintBaseSrc}
              imageAlt={inpaintSourceItem?.fileName ?? ""}
              imageTitle={inpaintSourceItem ? t.enlargeImage : undefined}
              stageRef={setPreviewStageEl}
              onUploadImage={handleUploadInpaintImage}
              onClearImage={handleClearInpaintImage}
              onImageClick={inpaintSourceItem ? () => { setActiveItem(inpaintSourceItem); setLightboxOpen(true); } : undefined}
              onPointerMove={handlePreviewPointerMove}
              onPointerLeave={handlePreviewPointerLeave}
              onContextMenu={inpaintSourceItem ? (e) => { e.preventDefault(); e.stopPropagation(); openGalleryItemMenu(inpaintSourceItem, e.clientX, e.clientY, true); } : undefined}
              hud={renderPreviewHud(inpaintLatestResult && !(isBusy && !browsingDuringBusy && livePreviewSrc) ? "top-14 left-4" : "top-3 left-4")}
            >
              {renderCropOverlay()}
            </AutoInpaintStage>
          ) : (
            <div className="relative flex min-h-0 flex-1 items-center justify-center p-5">
              {showLivePreview ? (
                <div ref={setPreviewStageEl} onPointerMove={handlePreviewPointerMove} onPointerLeave={handlePreviewPointerLeave} className="group relative flex h-full w-full items-center justify-center">
                  <img src={toPngDataUrl(livePreviewSrc || "")} alt={t.livePreview} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openLivePreviewMenu(e.clientX, e.clientY); }} className="h-full w-full object-contain drop-shadow-2xl" />
                  {renderCropOverlay()}
                  {!isBusy && previewB64 && (
                    <div className="absolute top-2 right-2 flex items-center gap-1 rounded-card border border-line-subtle bg-surface p-1 opacity-0 shadow-xl transition group-hover:opacity-100 focus-within:opacity-100">
                      <button type="button" onClick={clearPreviewState} title={t.clearPreview} aria-label={t.clearPreview} className="ds-focus-ring rounded-chip p-1 text-fg hover:bg-state-hover hover:text-fg-strong"><X aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
                    </div>
                  )}
                </div>
              ) : mcpSourceSrc ? (
                <div ref={setPreviewStageEl} onPointerMove={handlePreviewPointerMove} onPointerLeave={handlePreviewPointerLeave} className="group relative flex h-full w-full items-center justify-center">
                  <img src={mcpSourceSrc} alt={t.livePreview} className="h-full w-full object-contain drop-shadow-2xl" />
                  {renderCropOverlay()}
                </div>
              ) : activeItem ? (
                <div ref={setPreviewStageEl} onPointerMove={handlePreviewPointerMove} onPointerLeave={handlePreviewPointerLeave} className="group relative flex h-full w-full items-center justify-center">
                  <img src={galleryItemSrc(activeItem)} alt={activeItem.fileName} onClick={() => setLightboxOpen(true)} title={t.enlargeImage}
                    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openGalleryItemMenu(activeItem, e.clientX, e.clientY, true); }}
                    className="h-full w-full cursor-zoom-in object-contain drop-shadow-2xl"
                  />
                  {renderCropOverlay()}
                  {browsingDuringBusy && (
                    <button type="button" onClick={() => setBrowseWhileBusy(false)} className="ds-focus-ring absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-control border border-line-accent bg-surface px-2 py-1 text-xs font-medium text-fg-accent shadow-lg transition hover:bg-accent-soft">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-pill bg-accent" />{t.viewLivePreview}
                    </button>
                  )}
                  <button type="button" onClick={clearPreviewState} title={t.clearPreview} aria-label={t.clearPreview} className="ds-focus-ring absolute top-2 right-2 rounded-card border border-line-subtle bg-surface p-1.5 text-fg opacity-0 shadow-lg transition hover:bg-state-hover hover:text-fg-strong group-hover:opacity-100 focus-visible:opacity-100">
                    <X aria-hidden="true" className="h-icon-sm w-icon-sm" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 text-center text-fg-subtle">
                  <Sparkles aria-hidden="true" className="h-8 w-8 text-fg-disabled" />
                  <div className="text-sm font-medium text-fg-muted">{t.readyTitle}</div>
                  <div className="max-w-xs text-xs text-fg-subtle">{t.readySubtitle}</div>
                </div>
              )}
              {renderPreviewHud()}
            </div>
          )}

          {/* Compact Metadata Bar */}
          {mode !== "gallery" && metaBar && (
            <div className="flex h-10 shrink-0 items-center justify-between gap-4 border-t border-line-subtle bg-canvas px-4 text-sm text-fg-muted">
              <div className="flex items-center gap-2 truncate">
                <span className="font-medium text-fg">{metaBar.modelLabel}</span>
                <span className="text-fg-subtle">·</span><span>{metaBar.width}×{metaBar.height}</span>
                <span className="text-fg-subtle">·</span><span>{metaBar.steps}st · CFG {metaBar.cfgScale} · {metaBar.samplingMethod}</span>
                <span className="text-fg-subtle">·</span><span className="font-mono">seed {metaBar.seed}</span>
                {[
                  metaBar.hiresScale !== null && { text: `${t.hiresFix} ${metaBar.hiresScale.toFixed(2)}×`, cls: "bg-accent-soft text-fg-accent" },
                  (metaBar.facesFixed > 0 || metaBar.faceOn) && { text: metaBar.facesFixed > 0 ? `${t.faceFix}×${metaBar.facesFixed}` : t.faceFix, cls: "bg-success-soft text-fg-success" },
                  (metaBar.handsFixed > 0 || metaBar.handOn) && { text: metaBar.handsFixed > 0 ? `${t.handFix}×${metaBar.handsFixed}` : t.handFix, cls: "bg-warning-soft text-fg-warning" },
                  metaBar.vaeTiling && { text: "VAE Tile", cls: "bg-info-soft text-fg-info" },
                  metaBar.circularMode && metaBar.circularMode !== "none" && { text: `Tile:${String(metaBar.circularMode).toUpperCase()}`, cls: "bg-info-soft text-fg-info" },
                  metaBar.controlType && { text: `CN: ${metaBar.controlType}`, cls: "bg-accent-soft text-fg-accent" },
                  metaBar.upscaledWith && { text: metaBar.upscaledWith, cls: "bg-info-soft text-fg-info" },
                ].filter((x): x is { text: string; cls: string } => Boolean(x)).map((b) => (
                  <span key={b.text} className={`rounded-chip px-1.5 text-xs ${b.cls}`}>{b.text}</span>
                ))}
              </div>
              {metaBarIsItem && activeItem && (
                <span className="shrink-0 font-mono text-xs text-fg-subtle">{activeItem.meta?.elapsedMs ? `${(activeItem.meta.elapsedMs / 1000).toFixed(1)}s` : activeItem.fileName}</span>
              )}
            </div>
          )}

          {/* Gallery Filmstrip */}
          {mode !== "gallery" && gallery.length > 0 && (filmstripCollapsed ? (
            <div className="flex h-7 shrink-0 items-center justify-between border-t border-line-subtle bg-canvas">
              <button type="button" onClick={toggleFilmstrip} aria-expanded={false} title={t.expandFilmstrip} className="ds-focus-ring flex h-full min-w-0 flex-1 items-center gap-2 pr-3 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg">
                <span className="flex h-full w-7 shrink-0 items-center justify-center border-r border-line-subtle text-fg-subtle"><ChevronUp aria-hidden="true" className="h-icon-sm w-icon-sm" /></span>
                <Images aria-hidden="true" className="h-icon-sm w-icon-sm shrink-0 text-fg-subtle" />
                <span className="truncate">{t.galleryStrip}</span>
                <span className="shrink-0 font-mono text-fg-subtle tabular-nums">({gallery.length})</span>
              </button>
              {(activeItem || (!isBusy && previewB64)) && mode !== "inpaint" && (
                <button type="button" onClick={clearPreviewState} title={t.clearPreview} className="ds-focus-ring mr-2 inline-flex shrink-0 items-center gap-1 rounded-chip px-1.5 py-0.5 text-xs text-fg-muted transition hover:bg-state-hover hover:text-fg">
                  <X aria-hidden="true" className="h-3 w-3" /><span>{t.clearPreview}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="flex h-[88px] shrink-0 items-stretch border-t border-line-subtle bg-surface">
              <button type="button" onClick={toggleFilmstrip} aria-expanded={true} aria-label={t.collapseFilmstrip} title={t.collapseFilmstrip} className="ds-focus-ring flex w-7 shrink-0 items-center justify-center border-r border-line-subtle bg-canvas text-fg-subtle transition hover:bg-state-hover hover:text-fg">
                <ChevronDown aria-hidden="true" className="h-icon-sm w-icon-sm" />
              </button>
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-3 py-2">
                {gallery.map((item) => {
                  const inpaintLoaded = mode === "inpaint" && sameAssetFile(inpaintBaseSrc, item.filePath);
                  const selected = mode === "inpaint" ? inpaintLoaded : (browsingDuringBusy || !previewB64) && activeItem?.id === item.id;
                  return (
                    <button key={item.id} type="button" aria-pressed={selected} aria-label={item.fileName} title={mode === "inpaint" || !selected ? item.fileName : t.clearPreview}
                      onClick={() => {
                        if (mode === "inpaint") { if (!inpaintLoaded) { setActiveItem(item); void openInInpaint(item, inpaintTask); } return; }
                        if (selected) { setActiveItem(null); setBrowseWhileBusy(false); if (!isBusy) setPreviewB64(null); return; }
                        setActiveItem(item); setBrowseWhileBusy(isBusy); if (!isBusy) setPreviewB64(null);
                      }}
                      className={`ds-focus-ring relative h-[68px] w-[68px] shrink-0 overflow-hidden rounded-card border transition ${selected ? "border-line-accent ring-2 ring-focus-ring" : "border-line-subtle opacity-75 hover:opacity-100"}`}
                    >
                      <img src={galleryItemSrc(item)} alt={item.fileName} loading="lazy" className="h-full w-full object-cover" />
                      {mcpItemIds.has(item.id) && <span className="absolute top-1 left-1 rounded-chip bg-accent-solid px-1 text-2xs font-semibold text-fg-on-accent">AI</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          {/* Live AI Agent Control Bar */}
          {mcpRunning && mcpActivity && (
            <div className="shrink-0 border-t border-line-info bg-surface px-4 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-pill border border-line-info bg-info-soft px-2.5 py-0.5 text-sm font-semibold text-fg-info">
                    <Bot aria-hidden="true" className="h-icon-sm w-icon-sm animate-pulse" />{t.aiControlling}
                  </span>
                  {(mcpActivity.loras ?? []).map((ln) => <span key={ln} className="rounded-chip bg-state-hover px-1.5 py-0.5 text-xs text-fg">LoRA: {ln}</span>)}
                </div>
                {mcpActivity.prompt && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button type="button" aria-expanded={mcpPromptExpanded} aria-controls="mcp-ai-prompt"
                      onClick={() => setExpandedMcpPrompt((p) => (p === mcpActivity.prompt ? null : (mcpActivity.prompt ?? null)))}
                      className="ds-focus-ring inline-flex items-center gap-1 rounded-control border border-line-info bg-info-soft px-2 py-0.5 text-sm text-fg-info hover:bg-state-hover"
                    >
                      {mcpPromptExpanded ? <ChevronUp aria-hidden="true" className="h-icon-sm w-icon-sm" /> : <ChevronDown aria-hidden="true" className="h-icon-sm w-icon-sm" />}
                      {mcpPromptExpanded ? t.hideAiPrompt : t.showAiPrompt}
                    </button>
                    <button type="button" onClick={() => void navigator.clipboard.writeText(mcpActivity.prompt ?? "").catch((e) => pushError(String(e)))} className="ds-focus-ring shrink-0 rounded-control border border-line-info bg-info-soft px-2 py-0.5 text-sm text-fg-info hover:bg-state-hover">{t.copyAiPrompt}</button>
                  </div>
                )}
              </div>
              {mcpPromptExpanded && <div id="mcp-ai-prompt" className="mt-1.5 max-h-32 overflow-x-hidden overflow-y-auto rounded-control border border-line-subtle bg-inset px-2.5 py-1.5 font-mono text-sm break-words whitespace-pre-wrap text-fg">{mcpActivity.prompt}</div>}
            </div>
          )}
        </main>
      </div>

      {/* App Status Footer */}
      <footer className="flex h-[28px] shrink-0 select-none items-center justify-between gap-4 border-t border-line-subtle bg-canvas px-3 text-xs text-fg-muted">
        <div className="flex min-w-0 items-center gap-2">
          {loadedModelLabel ? (
            <>
              <Layers aria-hidden="true" className="h-3 w-3 shrink-0 text-fg-accent" />
              <span className="max-w-[280px] truncate font-mono text-fg" title={loadedModelLabel}>{loadedModelLabel}</span>
              <button type="button" onClick={handleUnloadModel} disabled={isBusy || unloadingModel || serverStatus.state !== "ready"} title={t.unloadModel}
                className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-chip border border-line-control bg-state-hover px-1.5 py-0.5 text-xs text-fg transition hover:border-line-danger hover:bg-danger-soft hover:text-fg-danger disabled:cursor-not-allowed disabled:opacity-40"
              >
                {unloadingModel ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <Power aria-hidden="true" className="h-3 w-3" />}
                <span>{unloadingModel ? t.unloadingModel : t.unloadModel}</span>
              </button>
            </>
          ) : <span className="truncate text-fg-subtle">{unloadingModel ? t.unloadingModel : t.noModelLoaded}</span>}
        </div>

        <div className="flex min-w-0 items-center justify-end gap-2.5">
          {previewBusyStatus && mode !== "create" && !isAutoInpaint && !inpaintCanvasMode && (
            <>
              <span data-footer-status className={`inline-flex shrink-0 items-center gap-1.5 ${previewBusyStatus.isMcp ? "text-fg-info" : "text-fg-accent"}`}>
                {previewBusyStatus.isMcp ? <Bot aria-hidden="true" className="h-3 w-3 animate-pulse" /> : <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />}
                <span>{previewBusyStatus.label}</span>
                {previewBusyStatus.showBar && <span className="font-mono tabular-nums">{previewBusyStatus.step}/{previewBusyStatus.total} ({previewBusyStatus.pct}%)</span>}
              </span>
              <span className="h-3 w-px shrink-0 bg-line-subtle" />
            </>
          )}
          {!isBusy && (updateStatus === "downloading" || updateStatus === "installing") && (
            <div className="flex shrink-0 items-center gap-1.5 text-fg-accent">
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              <span>{updateStatus === "installing" ? t.installingUpdate : updateProgress !== null ? `${t.downloadingUpdate} ${updateProgress}%` : t.downloadingUpdate}</span>
            </div>
          )}
          {showFooterQueue && (
            <>
              <span className="h-3 w-px shrink-0 bg-line-subtle" />
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-fg-accent tabular-nums"><ListOrdered aria-hidden="true" className="h-3 w-3" />{t.queuedJobs}: {genQueue.length}</span>
            </>
          )}
          {(showFooterQueue || updateStatus === "downloading" || updateStatus === "installing") && <span className="h-3 w-px shrink-0 bg-line-subtle" />}
          <button type="button" onClick={() => openSettings()} title={serverStatus.error ?? t.settings} className="ds-focus-ring inline-flex shrink-0 items-center gap-1.5 text-fg-muted transition hover:text-fg">
            {serverStatus.state === "starting" ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin text-fg-warning" /> : <span className={`h-1.5 w-1.5 rounded-pill ${serverStatus.state === "ready" ? "bg-success" : "bg-danger"}`} />}
            <span className={serverStatus.state === "ready" ? "text-fg-muted" : serverStatus.state === "starting" ? "text-fg-warning" : "text-fg-danger"}>
              {serverStatus.state === "ready" ? t.engineReady : serverStatus.state === "starting" ? t.engineBooting : t.engineOffline}
            </span>
          </button>
          {(serverStatus.state === "error" || serverStatus.state === "stopped") && (
            <button type="button" onClick={() => void handleRestartServer()} disabled={restartingServer || isBusy} title={t.restartEngine}
              className="ds-focus-ring inline-flex shrink-0 items-center gap-1 rounded-chip border border-line-control bg-state-hover px-1.5 py-0.5 text-xs text-fg transition hover:border-line-accent hover:bg-accent-soft hover:text-fg-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              {restartingServer ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-3 w-3" />}
              <span>{restartingServer ? t.restarting : t.restartEngine}</span>
            </button>
          )}
        </div>
      </footer>
      </>
      )}

      {/* External File Change Warning */}
      {externalFileChange && (() => {
        const change = externalFileChange;
        const message = (change.dirty ? t.fileChangedDirtyMessage : t.fileChangedMessage).replace("{name}", change.fileName);
        return (
          <ModalShell alert title={t.fileChangedTitle} icon={<AlertTriangle aria-hidden="true" className="h-icon-md w-icon-md shrink-0 text-fg-warning" />} closeLabel={t.close} closeDisabled={externalReloading} onClose={handleKeepExternalFileChange} backdropDismiss={!externalReloading} widthClass="w-[420px]"
            footer={
              <>
                <button type="button" autoFocus disabled={externalReloading} onClick={handleKeepExternalFileChange} className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-muted hover:bg-state-hover hover:text-fg-strong disabled:opacity-50">{t.fileChangedKeep}</button>
                <button type="button" disabled={externalReloading} onClick={() => void loadExternalFileChangeFromDisk()} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent hover:bg-accent-solid-hover disabled:opacity-50">
                  {externalReloading && <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" />}
                  {t.fileChangedLoad}
                </button>
              </>
            }
          >
            <div className="px-5 py-4 text-xs leading-relaxed text-fg-muted">{message}</div>
          </ModalShell>
        );
      })()}

      {/* Unsaved Tab / Window Confirm Dialogs */}
      {(closeConfirmTabId || closeWindowConfirm) && (() => {
        const isWin = !closeConfirmTabId;
        const targetName = closeConfirmTabId ? (tabs.find((x) => x.id === closeConfirmTabId)?.fileName ?? t.untitledDoc) : "";
        const closeModal = () => { if (!savingDoc) { setCloseConfirmTabId(null); setCloseWindowConfirm(false); } };
        return (
          <ModalShell alert title={isWin ? t.closeWindowTitle : t.closeConfirmTitle} closeLabel={t.close} onClose={closeModal} backdropDismiss={!savingDoc} widthClass="w-[380px]"
            footer={
              <>
                <button type="button" disabled={savingDoc} onClick={closeModal} className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-muted hover:bg-state-hover hover:text-fg-strong disabled:opacity-50">{t.closeConfirmCancel}</button>
                <button type="button" disabled={savingDoc} onClick={() => {
                  if (isWin) { setCloseWindowConfirm(false); void quitNow(); }
                  else { const id = closeConfirmTabId!; setCloseConfirmTabId(null); closeTabNow(id); }
                }} className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-danger hover:bg-danger-soft disabled:opacity-50">{t.closeConfirmDiscard}</button>
                <button type="button" disabled={savingDoc} onClick={() => {
                  if (isWin) void (async () => { for (const id of getUnsavedTabIds()) { if (!(await saveDocumentTab(id, false))) return; } setCloseWindowConfirm(false); await quitNow(); })();
                  else { const id = closeConfirmTabId!; void saveDocumentTab(id, false).then((ok) => { if (ok) { setCloseConfirmTabId(null); closeTabNow(id); } }); }
                }} className="ds-focus-ring rounded-control bg-accent-solid px-3 py-1.5 text-xs font-medium text-fg-on-accent hover:bg-accent-solid-hover disabled:opacity-50">
                  {savingDoc ? t.saving : isWin ? t.closeWindowSaveAll : t.closeConfirmSave}
                </button>
              </>
            }
          >
            <div className="px-5 py-4 text-xs leading-relaxed text-fg-muted">{isWin ? t.closeWindowMessage : t.closeConfirmMessage.replace("{name}", targetName)}</div>
          </ModalShell>
        );
      })()}

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed right-3 bottom-12 z-50 flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-2">
          {toasts.map((toast) => (
            <div key={toast.id} role={toast.kind === "error" ? "alert" : "status"} className="pointer-events-auto flex items-start gap-2 rounded-card border border-line-strong bg-raised px-2.5 py-2 shadow-2xl">
              <span className={`min-w-0 flex-1 text-xs leading-relaxed break-words whitespace-pre-wrap ${toast.kind === "error" ? "text-fg-danger" : toast.kind === "warn" ? "text-fg-warning" : "text-fg"}`}>{toast.text}</span>
              <button type="button" onClick={() => dismissToast(toast.id)} aria-label={t.dismissNotification} className="ds-focus-ring shrink-0 rounded-chip p-0.5 text-fg-subtle transition hover:bg-state-hover hover:text-fg"><X aria-hidden="true" className="h-3 w-3" /></button>
            </div>
          ))}
        </div>
      )}

      {showSettings && config && (
        <SettingsModal
          config={config} t={t} initialTab={settingsInitialTab} preprocessorsReady={effectivePreprocessors}
          onRefreshPreprocessors={refreshPreprocessorStatus} detailerModels={detailerModels} onRefreshDetailerModels={refreshDetailerModels}
          onRefreshCatalog={refreshCatalogNow}
          appVersion={displayVersion} devBuild={isDevBuild} updateStatus={updateStatus} updateInfo={updateInfo} updateProgress={updateProgress} updateError={updateError}
          onCheckUpdate={() => handleCheckUpdate(false)} onInstallUpdate={handleInstallUpdate}
          onClose={() => { setShowSettings(false); void refreshPreprocessorStatus(); void refreshDetailerModels(); }}
          onSave={async (nextCfg, restart) => {
            try {
              const mcpChanged = config.mcpEnabled !== nextCfg.mcpEnabled;
              const outputChanged = config.outputDir !== nextCfg.outputDir;
              const modelDirsChanged = JSON.stringify(config.modelDirs ?? []) !== JSON.stringify(nextCfg.modelDirs ?? []);
              const st = await api.saveConfig(nextCfg, restart);
              setConfig(nextCfg);
              if (mcpChanged) { const info = await api.setMcpEnabled(nextCfg.mcpEnabled); setConfig((p) => (p ? { ...p, mcpEnabled: info.enabled } : p)); }
              setVaeTiling(Boolean(nextCfg.vaeTiling)); setServerStatus(st);
              if ((restart && st.state === "ready") || outputChanged || (!restart && modelDirsChanged)) await loadCatalogAndGallery();
              if (modelDirsChanged) void loadLoraIndex(true);
            } catch (e) { try { setServerStatus(await api.getServerStatus()); } catch { /* ignore */ } throw e; }
          }}
        />
      )}

      {showUpdateModal && updateInfo && (() => {
        const busy = updateStatus === "downloading" || updateStatus === "installing";
        const ver = updateInfo.version.replace(/^v/i, "");
        return (
          <ModalShell title={`${t.updateAvailable}: ${ver}`} icon={<Download aria-hidden="true" className="h-icon-md w-icon-md text-fg-success" />} closeLabel={t.close} onClose={() => !busy && setShowUpdateModal(false)} backdropDismiss={!busy} widthClass="w-[460px]"
            footer={
              <>
                <button type="button" disabled={busy} onClick={() => setShowUpdateModal(false)} className="ds-focus-ring rounded-control px-3 py-1.5 text-xs text-fg-muted hover:bg-state-hover hover:text-fg-strong disabled:opacity-40">{t.updateLater}</button>
                <button type="button" disabled={busy} onClick={handleInstallUpdate} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-fg-on-accent hover:bg-accent-solid-hover disabled:opacity-50">
                  {busy ? <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" /> : <Download aria-hidden="true" className="h-icon-sm w-icon-sm" />}{t.installAndRestart}
                </button>
              </>
            }
          >
            <div className="space-y-3 px-5 py-4 text-xs">
              <div className="text-fg-muted">{displayVersion} → <span className="font-mono font-semibold text-fg-success">{ver}</span></div>
              <button type="button" onClick={() => void api.openExternalUrl(`https://github.com/puetsua/Sngtoo/releases/tag/${ver}`)} className="ds-focus-ring inline-flex items-center gap-1.5 rounded-control px-1 py-0.5 text-sm text-fg-accent hover:bg-state-hover hover:text-fg-strong">
                <ExternalLink aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.viewReleaseNotes}
              </button>
              {busy && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-sm text-fg-accent">
                    <span>{updateStatus === "installing" ? t.installingUpdate : t.downloadingUpdate}</span>
                    {updateProgress !== null && <span className="font-mono">{updateProgress}%</span>}
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-pill bg-state-active">
                    <div className="h-full bg-accent transition-all" style={{ width: `${updateStatus === "installing" ? 100 : updateProgress ?? 20}%` }} />
                  </div>
                </div>
              )}
              {updateStatus === "error" && updateError && <div role="alert" className="rounded-card border border-line-danger bg-danger-soft px-3 py-2 text-sm text-fg-danger">{updateError}</div>}
            </div>
          </ModalShell>
        );
      })()}

      {showLoraBrowser && (
        <LoraBrowser
          t={t} entries={loraEntries} loading={loraIndexLoading} error={loraIndexError} scannedAt={loraScannedAt}
          currentFamily={currentModel?.family} currentAnimaLayout={currentModel?.animaLayout} currentModelLabel={currentModel?.label} civitaiEnabled={civitaiEnabled}
          selectedLoras={selectedLoras} leftOpenDefault={config?.loraBrowserLeftOpen !== false} rightOpenDefault={config?.loraBrowserRightOpen !== false}
          onPanelPrefsChange={(leftOpen, rightOpen) => persistUiPrefs({ loraBrowserLeftOpen: leftOpen, loraBrowserRightOpen: rightOpen })}
          onToggle={toggleLora} onCoverChange={handleLoraCoverChange} onFavoriteChange={handleLoraFavorite}
          onRefresh={() => void loadLoraIndex(true)} onClose={() => setShowLoraBrowser(false)}
        />
      )}

      {showMcp && <McpModal t={t} onClose={() => setShowMcp(false)} onEnabledChange={(enabled) => setConfig((p) => (p ? { ...p, mcpEnabled: enabled } : p))} />}

      {interrogateState.open && (
        <InterrogateModal
          t={t}
          wd14Ready={Boolean(effectivePreprocessors?.wd14)}
          initialSource={interrogateState.initialSource}
          workspaceSources={workspaceInterrogateSources}
          onOpenSettingsPaths={() => openSettings("paths")}
          onOpenWithMeta={(meta) => openMetaInNewFile(meta)}
          onApplyPrompt={applyInterrogatedPrompt}
          onFeedback={showApplyFeedback}
          onClose={() => setInterrogateState({ open: false, initialSource: null })}
        />
      )}

      {promptViewerItem?.meta && (
        <ModalShell title={`${t.viewPrompt} · ${promptViewerItem.fileName}`} icon={<Eye aria-hidden="true" className="h-icon-md w-icon-md shrink-0 text-fg-accent" />} closeLabel={t.close} onClose={() => setPromptViewerItem(null)} widthClass="w-[640px]" maxHeightClass="max-h-[85vh] overflow-hidden">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {([[t.promptLabel, promptViewerItem.meta.prompt], [t.promptLayersNegativeDefault, promptViewerItem.meta.negativePrompt]] as const).map(([lbl, text]) => (
              <div key={lbl}>
                <div className="mb-1.5 text-xs font-medium text-fg-muted">{lbl}</div>
                <pre className="max-h-64 select-text overflow-y-auto rounded-card border border-line-subtle bg-inset p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-fg-strong">{text || "—"}</pre>
              </div>
            ))}
          </div>
        </ModalShell>
      )}

      {lightboxOpen && activeItem && (
        <ImageLightbox item={activeItem} gallery={gallery} t={t} onSelect={setActiveItem} onClose={() => setLightboxOpen(false)}
          onItemContextMenu={(item, x, y) => openGalleryItemMenu(item, x, y)} menuOpen={contextMenu !== null || promptViewerItem !== null || interrogateState.open}
        />
      )}

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
