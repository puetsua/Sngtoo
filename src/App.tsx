import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  ArrowLeftRight,
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Dices,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FileText,
  FolderOpen,
  Grid2x2,
  Hand,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Info,
  Layers,
  ListOrdered,
  Loader2,
  Maximize2,
  Minus,
  Network,
  Paintbrush,
  Plug,
  Plus,
  Power,
  RefreshCw,
  ScanFace,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { api } from "./api";
import { applyUiScale } from "./utils/uiScale";
import { stripPromptComments } from "./utils/promptComments";
import {
  clonePromptLayers,
  createPromptLayer,
  mergePromptLayers,
  normalizeJoiner,
  normalizePromptLayers,
  resolveDetailerPrompt,
} from "./utils/promptLayers";
import { PromptLayersEditor } from "./components/PromptLayersEditor";
import { DetailerPromptInput } from "./components/DetailerPromptInput";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "./components/ContextMenu";
import {
  DraftStudioCanvas,
  type DraftSourceMode,
} from "./components/DraftStudioCanvas";
import {
  InpaintCanvas,
  type InpaintExportPayload,
  type OutpaintPadding,
} from "./components/InpaintCanvas";
import { GalleryMasonry } from "./components/GalleryMasonry";
import { ImageLightbox } from "./components/ImageLightbox";
import { McpModal } from "./components/McpModal";
import { LoraWeightInput } from "./components/LoraWeightInput";
import { LoraBrowser } from "./components/LoraBrowser";
import { fetchCivitaiInfo } from "./utils/civitai";
import {
  SettingsModal,
  type SettingsTab,
  type UpdateStatus,
  type UpdateSummary,
} from "./components/SettingsModal";
import {
  getDict,
  normalizeLang,
  type LanguageCode,
  type TranslationDict,
} from "./i18n";
import {
  preprocessControlImage,
  type ControlPreprocessor,
} from "./utils/imagePreprocess";
import { prepareImageDataUrl } from "./utils/imagePreprocessorInput";
import {
  buildSmartModels,
  type AppConfig,
  type CatalogResponse,
  type CircularMode,
  type ComponentSlotId,
  type DetailerOptions,
  type DetailerCropProgress,
  type DetailerModelsResponse,
  type DetectDetailerCropsResponse,
  type GalleryItem,
  type GenerateRequest,
  type HiresOptions,
  type LoraIndexEntry,
  type LoraSelection,
  type ModelStatus,
  type PromptLayer,
  type PromptLayerJoiner,
  type ServerStatus,
  type SmartModelOption,
  type SngtooDocument,
  type UiPrefsPatch,
} from "./types";

function formatStatusStage(raw: string): string {
  const cleaned = raw.replace(/[_]+/g, " ").trim();
  if (!cleaned) return "";
  const acronyms: Record<string, string> = {
    vae: "VAE",
    tae: "TAESD",
    taesd: "TAESD",
    lora: "LoRA",
    clip: "CLIP",
    ai: "AI",
    mcp: "MCP",
    yolo: "YOLO",
  };
  return cleaned
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      if (acronyms[lower]) return acronyms[lower];
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

type PostProcessStage = "faces" | "hands" | "faces_hands";

function formatPostProcessStage(stage: PostProcessStage, t: TranslationDict): string {
  if (stage === "faces_hands") return t.refiningFacesHands;
  if (stage === "faces") return t.refiningFaces;
  return t.refiningHands;
}

// Localize sd-server progress stages; sample passes are 1-based, so pass >= 2
// is the Hires Fix sampling pass.
function formatJobStage(raw: string, pass: number, t: TranslationDict): string {
  const key = raw.replace(/_/g, " ").trim().toLowerCase();
  switch (key) {
    case "submitting":
      return t.stageSubmitting;
    case "preparing":
      return t.stagePreparing;
    case "sampling":
      return pass >= 2 ? t.hiresFix : t.stageSampling;
    case "vae decode":
    case "tiling":
      return t.stageVaeDecode;
    case "vae encode":
      return t.stageVaeEncode;
    case "encoding":
      return t.stageEncoding;
    case "loading":
      return t.stageLoading;
    case "queued":
    case "waiting":
      return t.stageQueued;
    case "cancelling":
      return t.stageCancelling;
    default:
      return formatStatusStage(raw);
  }
}

function formatMcpStage(raw: string, t: TranslationDict): string {
  const key = raw.replace(/_/g, " ").trim().toLowerCase();
  switch (key) {
    case "queued":
      return t.stageQueued;
    case "starting":
      return t.stagePreparing;
    case "sampling":
      return t.stageSampling;
    case "refining faces":
      return t.refiningFaces;
    case "refining hands":
      return t.refiningHands;
    case "refining":
      return t.refining;
    default:
      return formatStatusStage(raw);
  }
}

type WorkspaceMode = "create" | "img2img" | "inpaint" | "refine" | "gallery";
type CreateTab = "prompt" | "params" | "enhance";

interface MetaBarInfo {
  modelLabel: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  samplingMethod: string;
  seed: number;
  hiresScale: number | null;
  facesFixed: number;
  faceOn: boolean;
  handsFixed: number;
  handOn: boolean;
  vaeTiling: boolean;
  circularMode: string | null;
  controlType: string | null;
  upscaledWith: string | null;
}

interface QueuedGeneration {
  id: string;
  req: GenerateRequest;
  detailer: { faceFix: DetailerOptions; handFix: DetailerOptions } | null;
}

interface EditorSnapshot {
  selectedModelKey: string;
  slotOverrides: Record<string, string>;
  prompt: string;
  negativePrompt: string;
  positiveLayers: PromptLayer[];
  negativeLayers: PromptLayer[];
  layerJoiner: PromptLayerJoiner;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  samplingMethod: string;
  scheduler: string;
  clipSkip: number;
  seed: number;
  batchCount: number;
  previewMode: string;
  hires: HiresOptions;
  faceFix: DetailerOptions;
  handFix: DetailerOptions;
  selectedLoras: LoraSelection[];
  vaeTiling: boolean;
  circularMode: CircularMode;
  strength: number;
  useInitImage: boolean;
  controlEnabled: boolean;
  controlNetId: string;
  controlType: string;
  controlStrength: number;
  controlPreprocessor: ControlPreprocessor;
  cannyLow: number;
  cannyHigh: number;
  inpaintStrength: number;
  inpaintInvertMask: boolean;
  inpaintMaskFeather: number;
}

interface TabHistory {
  past: EditorSnapshot[];
  present: EditorSnapshot;
  presentKey: string;
  future: EditorSnapshot[];
}

interface TabCursorState {
  start: number;
  end: number;
  scrollTop: number;
  focused: boolean;
}

interface TabAttachments {
  draftSourceMode: DraftSourceMode;
  uploadedDraftUrl: string | null;
  draftCanvasDataUrl: string | null;
  sketchDataUrl: string | null;
  controlUseSeparate: boolean;
  separateControlUrl: string | null;
  processedControlUrl: string | null;
  refImages: string[];
  inpaintBaseSrc: string | null;
  inpaintBaseDataUrl: string | null;
  inpaintMaskDataUrl: string | null;
  inpaintStrokesCanvas: HTMLCanvasElement | null;
  inpaintPadding: OutpaintPadding;
  inpaintHasExpansion: boolean;
  inpaintExportDims: { w: number; h: number } | null;
}

interface DocumentTab {
  id: string;
  path: string | null;
  fileName: string | null;
  savedKey: string | null;
  history: TabHistory | null;
  currentKey: string | null;
  mode: WorkspaceMode;
  createTab: CreateTab;
  sidebarScrollTop: number;
  promptCursor: TabCursorState | null;
  negativeCursor: TabCursorState | null;
  attachments: TabAttachments;
}

interface DocumentTabMeta {
  id: string;
  path: string | null;
  fileName: string | null;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

interface ClosedTabEntry {
  path: string | null;
  fileName: string | null;
  mode: WorkspaceMode;
  createTab: CreateTab;
  dirty: boolean;
  draft?: EditorSnapshot;
  attachments?: PersistedAttachments;
}

type PersistedAttachments = Omit<TabAttachments, "inpaintStrokesCanvas">;

interface PersistedSessionTab {
  path: string | null;
  fileName?: string | null;
  mode: WorkspaceMode;
  createTab?: CreateTab;
  dirty?: boolean;
  draft?: EditorSnapshot;
  attachments?: PersistedAttachments;
}

interface PersistedSession {
  version: 1;
  tabs: PersistedSessionTab[];
  activeIndex: number;
}

const MAX_EDITOR_HISTORY = 100;
const HISTORY_DEBOUNCE_MS = 350;
const MAX_RECENT_FILES = 6;
const RESTORED_DIRTY_KEY = "__restored_dirty__";
const MAX_CLOSED_TABS = 20;
let nextDocumentTabSeq = 1;

function createDocumentTabId(): string {
  return `tab-${Date.now()}-${nextDocumentTabSeq++}`;
}

function createDefaultAttachments(): TabAttachments {
  return {
    draftSourceMode: "image",
    uploadedDraftUrl: null,
    draftCanvasDataUrl: null,
    sketchDataUrl: null,
    controlUseSeparate: false,
    separateControlUrl: null,
    processedControlUrl: null,
    refImages: [],
    inpaintBaseSrc: null,
    inpaintBaseDataUrl: null,
    inpaintMaskDataUrl: null,
    inpaintStrokesCanvas: null,
    inpaintPadding: { top: 0, bottom: 0, left: 0, right: 0 },
    inpaintHasExpansion: false,
    inpaintExportDims: null,
  };
}

function cloneAttachments(att: TabAttachments): TabAttachments {
  return {
    ...att,
    refImages: [...att.refImages],
    inpaintPadding: { ...att.inpaintPadding },
    inpaintExportDims: att.inpaintExportDims
      ? { ...att.inpaintExportDims }
      : null,
  };
}

// Session files should stay a reasonable size: drop oversized data URLs.
const MAX_PERSISTED_ATTACHMENT_CHARS = 16_000_000;

function capPersistedAttachment(v: string | null): string | null {
  return v && v.length <= MAX_PERSISTED_ATTACHMENT_CHARS ? v : null;
}

function toPersistedAttachments(att: TabAttachments): PersistedAttachments {
  return {
    draftSourceMode: att.draftSourceMode,
    uploadedDraftUrl: capPersistedAttachment(att.uploadedDraftUrl),
    draftCanvasDataUrl: capPersistedAttachment(att.draftCanvasDataUrl),
    sketchDataUrl: capPersistedAttachment(att.sketchDataUrl),
    controlUseSeparate: att.controlUseSeparate,
    separateControlUrl: capPersistedAttachment(att.separateControlUrl),
    processedControlUrl: capPersistedAttachment(att.processedControlUrl),
    refImages: att.refImages
      .filter((v) => v.length <= MAX_PERSISTED_ATTACHMENT_CHARS)
      .slice(0, 8),
    inpaintBaseSrc: capPersistedAttachment(att.inpaintBaseSrc),
    inpaintBaseDataUrl: capPersistedAttachment(att.inpaintBaseDataUrl),
    inpaintMaskDataUrl: capPersistedAttachment(att.inpaintMaskDataUrl),
    inpaintPadding: { ...att.inpaintPadding },
    inpaintHasExpansion: att.inpaintHasExpansion,
    inpaintExportDims: att.inpaintExportDims
      ? { ...att.inpaintExportDims }
      : null,
  };
}

function fromPersistedAttachments(
  p: PersistedAttachments | undefined | null,
): TabAttachments {
  const base = createDefaultAttachments();
  if (!p || typeof p !== "object") return base;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.length <= MAX_PERSISTED_ATTACHMENT_CHARS
      ? v
      : null;
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;
  return {
    ...base,
    draftSourceMode:
      p.draftSourceMode === "sketch" || p.draftSourceMode === "openpose"
        ? p.draftSourceMode
        : "image",
    uploadedDraftUrl: str(p.uploadedDraftUrl),
    draftCanvasDataUrl: str(p.draftCanvasDataUrl),
    sketchDataUrl: str(p.sketchDataUrl),
    controlUseSeparate: Boolean(p.controlUseSeparate),
    separateControlUrl: str(p.separateControlUrl),
    processedControlUrl: str(p.processedControlUrl),
    refImages: Array.isArray(p.refImages)
      ? p.refImages.filter(
          (v): v is string =>
            typeof v === "string" &&
            v.length <= MAX_PERSISTED_ATTACHMENT_CHARS,
        ).slice(0, 8)
      : [],
    inpaintBaseSrc: str(p.inpaintBaseSrc),
    inpaintBaseDataUrl: str(p.inpaintBaseDataUrl),
    inpaintMaskDataUrl: str(p.inpaintMaskDataUrl),
    inpaintPadding: {
      top: num(p.inpaintPadding?.top),
      bottom: num(p.inpaintPadding?.bottom),
      left: num(p.inpaintPadding?.left),
      right: num(p.inpaintPadding?.right),
    },
    inpaintHasExpansion: Boolean(p.inpaintHasExpansion),
    inpaintExportDims: p.inpaintExportDims
      ? { w: num(p.inpaintExportDims.w), h: num(p.inpaintExportDims.h) }
      : null,
  };
}

function createDocumentTab(init: Partial<DocumentTab> = {}): DocumentTab {
  const history = init.history ?? null;
  return {
    id: init.id ?? createDocumentTabId(),
    path: init.path ?? null,
    fileName: init.fileName ?? null,
    savedKey: init.savedKey ?? null,
    history,
    currentKey: init.currentKey ?? history?.presentKey ?? null,
    mode: init.mode ?? "create",
    createTab: init.createTab ?? "prompt",
    sidebarScrollTop: init.sidebarScrollTop ?? 0,
    promptCursor: init.promptCursor ?? null,
    negativeCursor: init.negativeCursor ?? null,
    attachments: init.attachments
      ? cloneAttachments(init.attachments)
      : createDefaultAttachments(),
  };
}

function normalizeFilePath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return /^[a-zA-Z]:\//.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}

function isWorkspaceMode(v: unknown): v is WorkspaceMode {
  return (
    v === "create" ||
    v === "img2img" ||
    v === "inpaint" ||
    v === "refine" ||
    v === "gallery"
  );
}

function isCreateTab(v: unknown): v is CreateTab {
  return v === "prompt" || v === "params" || v === "enhance";
}

function parsePersistedSession(parsed: unknown): PersistedSession | null {
  try {
    if (!isPlainObject(parsed) || parsed.version !== 1) return null;
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    const tabs: PersistedSessionTab[] = [];
    for (const item of parsed.tabs) {
      if (!isPlainObject(item)) continue;
      const path = typeof item.path === "string" && item.path ? item.path : null;
      const draft = isPlainObject(item.draft)
        ? (item.draft as unknown as EditorSnapshot)
        : undefined;
      const attachments = isPlainObject(item.attachments)
        ? (item.attachments as unknown as PersistedAttachments)
        : undefined;
      if (!path && !draft) continue;
      tabs.push({
        path,
        fileName: typeof item.fileName === "string" ? item.fileName : null,
        mode: isWorkspaceMode(item.mode) ? item.mode : "create",
        createTab: isCreateTab(item.createTab) ? item.createTab : "prompt",
        dirty: Boolean(item.dirty),
        draft,
        attachments,
      });
    }
    if (tabs.length === 0) return null;
    return {
      version: 1,
      tabs,
      activeIndex:
        typeof parsed.activeIndex === "number" && Number.isFinite(parsed.activeIndex)
          ? Math.max(0, Math.floor(parsed.activeIndex))
          : 0,
    };
  } catch {
    return null;
  }
}

function makeTabHistory(snap: EditorSnapshot): TabHistory {
  const cloned = cloneSnapshot(snap);
  const key = JSON.stringify(cloned);
  return {
    past: [],
    present: cloned,
    presentKey: key,
    future: [],
  };
}

function captureCursorState(
  el: HTMLTextAreaElement | null
): TabCursorState | null {
  if (!el) return null;
  return {
    start: el.selectionStart,
    end: el.selectionEnd,
    scrollTop: el.scrollTop,
    focused: document.activeElement === el,
  };
}

function restoreCursorState(
  el: HTMLTextAreaElement | null,
  state: TabCursorState | null
) {
  if (!el || !state) return;
  try {
    el.setSelectionRange(state.start, state.end);
  } catch {
    // ignore unsupported selection state
  }
  el.scrollTop = state.scrollTop;
  if (state.focused) {
    el.focus({ preventScroll: true });
  }
}

function cloneSnapshot(s: EditorSnapshot): EditorSnapshot {
  return {
    ...s,
    slotOverrides: { ...s.slotOverrides },
    positiveLayers: clonePromptLayers(s.positiveLayers),
    negativeLayers: clonePromptLayers(s.negativeLayers),
    hires: { ...s.hires },
    faceFix: { ...s.faceFix },
    handFix: { ...s.handFix },
    selectedLoras: s.selectedLoras.map((l) => ({ ...l })),
  };
}

function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function parentDirFromPath(path: string): string | null {
  const idx = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (idx <= 0) return null;
  if (idx === 2 && path[1] === ":") return path.slice(0, 3);
  return path.slice(0, idx);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizePreviewMode(value: unknown, fallback: string): string {
  return value === "none" || value === "proj" || value === "tae" || value === "vae"
    ? value
    : fallback;
}

const CONTROL_TYPES = [
  { id: "openpose", label: "OpenPose" },
  { id: "scribble", label: "Scribble" },
  { id: "canny", label: "Canny" },
  { id: "anime_lineart", label: "Anime Lineart" },
  { id: "depth", label: "Depth" },
  { id: "normal", label: "Normal" },
  { id: "tile", label: "Tile (ProMax)" },
  { id: "repaint", label: "Repaint (ProMax)" },
];

const SIZE_PRESETS = [
  { label: "2:3", sub: "832×1216", w: 832, h: 1216 },
  { label: "3:4", sub: "896×1152", w: 896, h: 1152 },
  { label: "1:1", sub: "1024×1024", w: 1024, h: 1024 },
  { label: "4:3", sub: "1152×896", w: 1152, h: 896 },
  { label: "3:2", sub: "1216×832", w: 1216, h: 832 },
];

const DEFAULT_SAMPLERS = [
  "euler",
  "euler_a",
  "dpm++2m",
  "dpm++2m_sde",
  "dpm++2s_a",
  "er_sde",
  "res_multistep",
  "lcm",
];

const DEFAULT_SCHEDULERS = [
  "discrete",
  "karras",
  "normal",
  "exponential",
  "sgm_uniform",
  "simple",
  "beta",
  "ays",
];

const DEFAULT_FACE_FIX: DetailerOptions = {
  enabled: false,
  confidence: 0.35,
  denoisingStrength: 0.38,
  steps: 16,
  padding: 1.55,
  cropSize: 768,
  maxDetections: 3,
  promptOverride: "",
};

const DEFAULT_HAND_FIX: DetailerOptions = {
  enabled: false,
  confidence: 0.3,
  denoisingStrength: 0.42,
  steps: 18,
  padding: 1.75,
  cropSize: 768,
  maxDetections: 4,
  promptOverride: "",
};

export default function App() {
  const [mode, setMode] = useState<WorkspaceMode>("create");
  const [createTab, setCreateTab] = useState<CreateTab>("prompt");
  const [refineTab, setRefineTab] = useState<"refine" | "prompt">("refine");

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configLoadDone, setConfigLoadDone] = useState(false);
  const persistUiPrefs = useCallback((patch: UiPrefsPatch) => {
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
    void api.updateUiPrefs(patch).catch(() => {});
  }, []);
  const [serverStatus, setServerStatus] = useState<ServerStatus>({
    state: "starting",
    port: 17860,
    baseUrl: "http://127.0.0.1:17860",
    error: null,
    enginePath: "",
  });
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false);
  const [preprocessorStatus, setPreprocessorStatus] = useState<{
    rmbg: boolean;
    depth: boolean;
    dir: string;
  } | null>(null);
  const [detailerModels, setDetailerModels] =
    useState<DetailerModelsResponse | null>(null);
  const installedFaceModels = (detailerModels?.models ?? []).filter(
    (m) => m.kind === "face" && m.installed
  );
  const installedHandModels = (detailerModels?.models ?? []).filter(
    (m) => m.kind === "hand" && m.installed
  );
  const effectivePreprocessors =
    preprocessorStatus ?? catalog?.preprocessorsReady;
  const [loadedModelStatus, setLoadedModelStatus] = useState<ModelStatus | null>(null);
  const [unloadingModel, setUnloadingModel] = useState(false);
  const [restartingServer, setRestartingServer] = useState(false);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [gallerySearch, setGallerySearch] = useState("");
  const [activeItem, setActiveItem] = useState<GalleryItem | null>(null);
  const [filmstripCollapsed, setFilmstripCollapsed] = useState(false);
  const toggleFilmstrip = useCallback(() => {
    const next = !filmstripCollapsed;
    setFilmstripCollapsed(next);
    persistUiPrefs({ filmstripCollapsed: next });
  }, [filmstripCollapsed, persistUiPrefs]);

  // Model & Components
  const [selectedModelKey, setSelectedModelKey] = useState<string>("");
  const [slotOverrides, setSlotOverrides] = useState<Record<string, string>>({});
  const [showComponents, setShowComponents] = useState(false);

  // Core Generation Params
  const [positiveLayers, setPositiveLayers] = useState<PromptLayer[]>(() => [
    createPromptLayer("提示詞", ""),
  ]);
  const [negativeLayers, setNegativeLayers] = useState<PromptLayer[]>(() => [
    createPromptLayer(
      "負向提示詞",
      "lowres, bad anatomy, bad hands, worst quality, low quality, blurry"
    ),
  ]);
  const [layerJoiner, setLayerJoiner] = useState<PromptLayerJoiner>("comma");
  const [mergedPreviewOnly, setMergedPreviewOnly] = useState(false);
  const toggleMergedPreview = useCallback(() => {
    const next = !mergedPreviewOnly;
    setMergedPreviewOnly(next);
    persistUiPrefs({ mergedPreviewOnly: next });
  }, [mergedPreviewOnly, persistUiPrefs]);
  const [activeLayerSection, setActiveLayerSection] = useState<
    "positive" | "negative"
  >("positive");
  const prompt = useMemo(
    () => mergePromptLayers(positiveLayers, layerJoiner, false),
    [positiveLayers, layerJoiner]
  );
  const negativePrompt = useMemo(
    () => mergePromptLayers(negativeLayers, layerJoiner, false),
    [negativeLayers, layerJoiner]
  );
  const finalPrompt = useMemo(
    () => mergePromptLayers(positiveLayers, layerJoiner, true),
    [positiveLayers, layerJoiner]
  );
  const finalNegativePrompt = useMemo(
    () => mergePromptLayers(negativeLayers, layerJoiner, true),
    [negativeLayers, layerJoiner]
  );

  // Refine mode edits the selected image's own prompt layers, detailer
  // models, and detailer prompts. Keep them separate from the create
  // workspace document so switching to Refine never overwrites a draft.
  const [refinePositiveLayers, setRefinePositiveLayers] = useState<
    PromptLayer[]
  >(() => clonePromptLayers(positiveLayers));
  const [refineNegativeLayers, setRefineNegativeLayers] = useState<
    PromptLayer[]
  >(() => clonePromptLayers(negativeLayers));
  const [refineLayerJoiner, setRefineLayerJoiner] =
    useState<PromptLayerJoiner>(layerJoiner);
  const [refineFaceModel, setRefineFaceModel] = useState("");
  const [refineHandModel, setRefineHandModel] = useState("");
  const [refineFacePromptOverride, setRefineFacePromptOverride] = useState("");
  const [refineFacePromptLayerIds, setRefineFacePromptLayerIds] = useState<
    string[]
  >([]);
  const [refineHandPromptOverride, setRefineHandPromptOverride] = useState("");
  const [refineHandPromptLayerIds, setRefineHandPromptLayerIds] = useState<
    string[]
  >([]);
  const resolvedRefineFaceModel =
    refineFaceModel &&
    installedFaceModels.some((m) => m.id === refineFaceModel)
      ? refineFaceModel
      : installedFaceModels[0]?.id ?? "";
  const resolvedRefineHandModel =
    refineHandModel &&
    installedHandModels.some((m) => m.id === refineHandModel)
      ? refineHandModel
      : installedHandModels[0]?.id ?? "";
  const refineFinalPrompt = useMemo(
    () => mergePromptLayers(refinePositiveLayers, refineLayerJoiner, true),
    [refinePositiveLayers, refineLayerJoiner]
  );
  const refineFinalNegativePrompt = useMemo(
    () => mergePromptLayers(refineNegativeLayers, refineLayerJoiner, true),
    [refineNegativeLayers, refineLayerJoiner]
  );
  const [width, setWidth] = useState(832);
  const [height, setHeight] = useState(1216);
  const [steps, setSteps] = useState(24);
  const [cfgScale, setCfgScale] = useState(4.5);
  const [samplingMethod, setSamplingMethod] = useState("euler");
  const [scheduler, setScheduler] = useState("discrete");
  const [clipSkip, setClipSkip] = useState(-1);
  const [seed, setSeed] = useState(-1);
  const [batchCount, setBatchCount] = useState(1);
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

  // Dedicated Img2Img / Draft / ControlNet / Reference state
  const [draftSourceMode, setDraftSourceMode] = useState<DraftSourceMode>("image");
  const [uploadedDraftUrl, setUploadedDraftUrl] = useState<string | null>(null);
  const [draftCanvasDataUrl, setDraftCanvasDataUrl] = useState<string | null>(null);
  const [sketchDataUrl, setSketchDataUrl] = useState<string | null>(null);
  const [useInitImage, setUseInitImage] = useState(true);
  const [strength, setStrength] = useState(0.65);

  const [controlEnabled, setControlEnabled] = useState(false);
  const [controlNetId, setControlNetId] = useState<string>("");
  const [controlType, setControlType] = useState<string>("openpose");
  const [controlStrength, setControlStrength] = useState(0.85);
  const [controlPreprocessor, setControlPreprocessor] =
    useState<ControlPreprocessor>("none");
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

  // Inpaint & Outpaint state
  const [inpaintBaseSrc, setInpaintBaseSrc] = useState<string | null>(null);
  const [inpaintBaseDataUrl, setInpaintBaseDataUrl] = useState<string | null>(null);
  const [inpaintMaskDataUrl, setInpaintMaskDataUrl] = useState<string | null>(null);
  const [inpaintStrokesCanvas, setInpaintStrokesCanvas] =
    useState<HTMLCanvasElement | null>(null);
  const [inpaintStrength, setInpaintStrength] = useState(0.75);
  const [inpaintPadding, setInpaintPadding] = useState<OutpaintPadding>({
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
  const [inpaintInvertMask, setInpaintInvertMask] = useState(false);
  const [inpaintMaskFeather, setInpaintMaskFeather] = useState(8);
  const [inpaintHasExpansion, setInpaintHasExpansion] = useState(false);
  const [inpaintExportDims, setInpaintExportDims] = useState<{
    w: number;
    h: number;
  } | null>(null);
  const handleInpaintExportChange = useCallback(
    (payload: InpaintExportPayload) => {
      setInpaintBaseDataUrl(payload.imageDataUrl);
      setInpaintMaskDataUrl(payload.maskDataUrl);
      setInpaintHasExpansion(payload.hasExpansion);
      if (payload.width > 0 && payload.height > 0) {
        setInpaintExportDims((prev) =>
          prev && prev.w === payload.width && prev.h === payload.height
            ? prev
            : { w: payload.width, h: payload.height }
        );
      }
    },
    []
  );
  const attachmentsRef = useRef<TabAttachments>(createDefaultAttachments());
  attachmentsRef.current = {
    draftSourceMode,
    uploadedDraftUrl,
    draftCanvasDataUrl,
    sketchDataUrl,
    controlUseSeparate,
    separateControlUrl,
    processedControlUrl,
    refImages,
    inpaintBaseSrc,
    inpaintBaseDataUrl,
    inpaintMaskDataUrl,
    inpaintStrokesCanvas,
    inpaintPadding,
    inpaintHasExpansion,
    inpaintExportDims,
  };

  // Optional Enhance passes (Create mode)
  const [hires, setHires] = useState<HiresOptions>({
    enabled: false,
    upscaler: "Latent",
    scale: 1.5,
    steps: 14,
    denoisingStrength: 0.45,
    upscaleTileSize: 128,
  });

  const [faceFix, setFaceFix] = useState<DetailerOptions>({
    ...DEFAULT_FACE_FIX,
  });

  const [handFix, setHandFix] = useState<DetailerOptions>({
    ...DEFAULT_HAND_FIX,
  });

  // Refine Workbench state
  const [refineFace, setRefineFace] = useState(true);
  const [refineHand, setRefineHand] = useState(false);
  const [refineUpscaler, setRefineUpscaler] = useState("None");
  const [refineBusy, setRefineBusy] = useState(false);
  const [detailerCrops, setDetailerCrops] =
    useState<DetectDetailerCropsResponse | null>(null);
  const [cropsBusy, setCropsBusy] = useState(false);
  const detailerCropsReqRef = useRef(0);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const [previewStageSize, setPreviewStageSize] = useState({ w: 0, h: 0 });
  // Crop currently being refined (from the detailer-progress event); the
  // top-left thumbnail shows only this one while it is processing.
  const [activeCrop, setActiveCrop] = useState<{
    filePath: string | null;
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
    maskPng: string | null;
  } | null>(null);
  // Refine-mode hover spotlight: index into the crop overlay plus a snapshot
  // of what was on screen when it was hovered, so stale spotlights vanish
  // as soon as the image or crop list changes.
  const [hoveredCrop, setHoveredCrop] = useState<{
    index: number;
    mode: WorkspaceMode;
    filePath: string | null;
    live: boolean;
    crops: DetectDetailerCropsResponse | null;
    active: typeof activeCrop;
  } | null>(null);

  // Refine-mode "preview crops" detection run. The request counter drops
  // responses that land after the image or face/hand selection changed
  // (see the clear effect near the handler).
  const runDetectCrops = useCallback(
    async (
      filePath: string,
      faceFix: DetailerOptions | null,
      handFix: DetailerOptions | null,
    ) => {
      if (!faceFix && !handFix) return;
      setHoveredCrop(null);
      const reqId = ++detailerCropsReqRef.current;
      setCropsBusy(true);
      try {
        const res = await api.detectDetailerCrops({
          filePath,
          faceFix,
          handFix,
        });
        if (detailerCropsReqRef.current !== reqId) return;
        setDetailerCrops(res);
      } catch (e) {
        if (detailerCropsReqRef.current === reqId) pushError(String(e));
      } finally {
        if (detailerCropsReqRef.current === reqId) setCropsBusy(false);
      }
    },
    [],
  );

  // Active Job state
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [postProcessStage, setPostProcessStage] =
    useState<PostProcessStage | null>(null);
  const [jobStage, setJobStage] = useState<string>("");
  const [jobStagePass, setJobStagePass] = useState<number>(0);
  const [jobProgress, setJobProgress] = useState<{
    step: number;
    steps: number;
    percent: number;
  } | null>(null);
  const [previewB64, setPreviewB64] = useState<string | null>(null);
  // True when the user picks another gallery image while a job is running, so
  // the live preview stops hijacking the viewport until they return to it.
  const [browseWhileBusy, setBrowseWhileBusy] = useState(false);
  const [toasts, setToasts] = useState<
    { id: number; kind: "error" | "success" | "warn"; text: string }[]
  >([]);
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  const pushToast = useCallback(
    (kind: "error" | "success" | "warn", text: string) => {
      const id = Date.now() + Math.random();
      setToasts((prev) => [...prev.slice(-2), { id, kind, text }]);
      window.setTimeout(
        () => dismissToast(id),
        kind === "error" ? 6000 : 3200,
      );
    },
    [dismissToast],
  );
  const pushError = useCallback(
    (text: string) => pushToast("error", text),
    [pushToast],
  );

  // Live MCP Agent Control State
  const [mcpActivity, setMcpActivity] = useState<{
    active: boolean;
    tool: string;
    model?: string;
    prompt?: string;
    negativePrompt?: string;
    loras?: string[];
    hires?: boolean;
    faceFix?: boolean;
    handFix?: boolean;
    width?: number;
    height?: number;
    stage?: string;
    step?: number;
    totalSteps?: number;
    previewB64?: string | null;
  } | null>(null);
  const [mcpItemIds, setMcpItemIds] = useState<Set<string>>(() => new Set());
  // Prompt is collapsed by default; remember which prompt the user expanded so
  // a new AI prompt (or a new session) collapses again automatically.
  const [expandedMcpPrompt, setExpandedMcpPrompt] = useState<string | null>(null);
  const mcpRunning = Boolean(mcpActivity?.active);
  const mcpPromptExpanded = Boolean(
    mcpActivity?.prompt && expandedMcpPrompt === mcpActivity.prompt
  );
  useEffect(() => {
    setExpandedMcpPrompt(null);
  }, [mcpRunning, mcpActivity?.prompt]);
  const isBusy = Boolean(
    activeJobId || submitting || postProcessStage || refineBusy || mcpRunning
  );
  const browseWhileBusyRef = useRef(false);
  const mcpWasActiveRef = useRef(false);
  useEffect(() => {
    browseWhileBusyRef.current = browseWhileBusy;
  }, [browseWhileBusy]);
  // Clear the browse override as soon as generation / refinement stops
  useEffect(() => {
    if (!isBusy) setBrowseWhileBusy(false);
  }, [isBusy]);

  // Modals
  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const openSettings = useCallback((tab: SettingsTab = "general") => {
    setSettingsInitialTab(tab);
    setShowSettings(true);
  }, []);
  const refreshPreprocessorStatus = useCallback(async () => {
    try {
      const status = await api.getPreprocessorsStatus();
      setPreprocessorStatus(status);
      setCatalog((prev) =>
        prev ? { ...prev, preprocessorsReady: status } : prev
      );
    } catch {
      // ignore status refresh errors
    }
  }, []);
  const refreshDetailerModels = useCallback(async () => {
    try {
      const res = await api.getDetailerModels();
      setDetailerModels(res);
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              detectorsReady: {
                face: res.models.some((m) => m.kind === "face" && m.installed),
                hand: res.models.some((m) => m.kind === "hand" && m.installed),
              },
            }
          : prev
      );
    } catch {
      // ignore status refresh errors
    }
  }, []);
  // Keep each kind on an installed model; prefer the first installed one
  // (segmentation models are listed first).
  useEffect(() => {
    if (installedFaceModels.length === 0) return;
    setFaceFix((p) =>
      p.model && installedFaceModels.some((m) => m.id === p.model)
        ? p
        : { ...p, model: installedFaceModels[0].id }
    );
  }, [detailerModels]);
  useEffect(() => {
    if (installedHandModels.length === 0) return;
    setHandFix((p) =>
      p.model && installedHandModels.some((m) => m.id === p.model)
        ? p
        : { ...p, model: installedHandModels[0].id }
    );
  }, [detailerModels]);
  const [showMcp, setShowMcp] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [promptViewerItem, setPromptViewerItem] = useState<GalleryItem | null>(
    null
  );
  const [showPromptHelp, setShowPromptHelp] = useState(false);
  const [openMenu, setOpenMenu] = useState<"file" | "edit" | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const promptHelpRef = useRef<HTMLDivElement | null>(null);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const openContextMenu = useCallback(
    (x: number, y: number, items: ContextMenuItem[]) => {
      setOpenMenu(null);
      setContextMenu({ x, y, items });
    },
    []
  );

  // Open .sngtoo workspace documents (tabs) & per-tab undo/redo editing history
  const initialTabRef = useRef<DocumentTab | null>(null);
  if (!initialTabRef.current) {
    initialTabRef.current = createDocumentTab();
  }
  const initialTab = initialTabRef.current;
  const tabsRef = useRef<DocumentTab[]>([initialTab]);
  const activeTabIdRef = useRef<string>(initialTab.id);
  const [activeTabId, setActiveTabId] = useState<string>(initialTab.id);
  const [tabs, setTabs] = useState<DocumentTabMeta[]>(() => [
    {
      id: initialTab.id,
      path: null,
      fileName: null,
      dirty: false,
      canUndo: false,
      canRedo: false,
    },
  ]);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const draggingTabIdRef = useRef<string | null>(null);
  const setDraggingTab = useCallback((id: string | null) => {
    draggingTabIdRef.current = id;
    setDraggingTabId(id);
  }, []);
  const closedTabsRef = useRef<ClosedTabEntry[]>([]);
  const [closeConfirmTabId, setCloseConfirmTabId] = useState<string | null>(
    null
  );
  const [closeWindowConfirm, setCloseWindowConfirm] = useState(false);
  const closeWindowConfirmedRef = useRef(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const savingDocRef = useRef(false);
  const pendingSessionRef = useRef<PersistedSession | null>(null);
  const [sessionLoadDone, setSessionLoadDone] = useState(false);
  const sessionRestoreStartedRef = useRef(false);
  const [sessionRestoreDone, setSessionRestoreDone] = useState(false);
  const sessionRestoreDoneRef = useRef(false);
  sessionRestoreDoneRef.current = sessionRestoreDone;
  const sessionPersistBlockedRef = useRef(false);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const pushRecentFile = useCallback(
    (path: string) => {
      const norm = path.toLowerCase();
      const next = [
        path,
        ...recentFiles.filter((p) => p.toLowerCase() !== norm),
      ].slice(0, MAX_RECENT_FILES);
      setRecentFiles(next);
      persistUiPrefs({ recentFiles: next });
    },
    [recentFiles, persistUiPrefs]
  );
  const bootBaselinePendingRef = useRef(false);
  const initialCatalogLoadRef = useRef(true);
  const isApplyingHistoryRef = useRef(false);
  const [historyApplySeq, setHistoryApplySeq] = useState(0);
  const historyTimerRef = useRef<number | null>(null);
  const docDialogOpenRef = useRef(false);
  const [pendingLaunchFiles, setPendingLaunchFiles] = useState<string[]>([]);
  const enqueuePendingLaunchFiles = useCallback((paths: string[]) => {
    setPendingLaunchFiles((prev) => {
      const next = [...prev];
      for (const p of paths) {
        if (p && !next.includes(p)) next.push(p);
      }
      return next.length === prev.length ? prev : next;
    });
  }, []);
  const [pendingDroppedDocument, setPendingDroppedDocument] = useState<{
    fileName: string;
    data: Partial<SngtooDocument> & Record<string, unknown>;
  } | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [, setIsDocDirty] = useState(false);
  const [genQueue, setGenQueue] = useState<QueuedGeneration[]>([]);
  const [showQueueList, setShowQueueList] = useState(false);
  const submittingRef = useRef(false);
  const saveIntermediateRef = useRef(false);
  saveIntermediateRef.current = Boolean(config?.saveIntermediateImages);
  const modeRef = useRef<WorkspaceMode>(mode);
  modeRef.current = mode;
  const createTabRef = useRef<CreateTab>(createTab);
  createTabRef.current = createTab;
  const sidebarScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabMeta = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null;
  const docPath = activeTabMeta?.path ?? null;
  const getActiveTab = useCallback((): DocumentTab | null => {
    const id = activeTabIdRef.current;
    return tabsRef.current.find((tab) => tab.id === id) ?? tabsRef.current[0] ?? null;
  }, []);

  // Resizable control sidebar (persisted; wider default so controls breathe)
  const DEFAULT_SIDEBAR_WIDTH = 480;
  const MIN_SIDEBAR_WIDTH = 320;
  const MIN_PREVIEW_WIDTH = 300;
  const clampSidebarWidth = useCallback((w: number) => {
    const maxW = Math.max(
      MIN_SIDEBAR_WIDTH,
      window.innerWidth - 72 - MIN_PREVIEW_WIDTH
    );
    return Math.round(Math.min(maxW, Math.max(MIN_SIDEBAR_WIDTH, w)));
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState<number>(DEFAULT_SIDEBAR_WIDTH);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const negativeTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-updater state
  const [appVersion, setAppVersion] = useState("0.2.0");
  const [isMaximized, setIsMaximized] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateSummary | null>(null);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const pendingUpdateRef = useRef<Update | null>(null);

  const lang: LanguageCode = normalizeLang(config?.language);
  const t = useMemo(() => getDict(lang), [lang]);
  const layerLabels = useMemo(
    () => ({
      add: t.promptLayersAdd,
      newName: t.promptLayersNewName,
      copySuffix: t.promptLayersCopySuffix,
      duplicate: t.promptLayersDuplicate,
      delete: t.promptLayersDelete,
      empty: t.promptLayersEmpty,
      namePlaceholder: t.promptLayersNamePlaceholder,
      cut: t.cut,
      copy: t.copy,
      paste: t.paste,
      selectAll: t.selectAll,
      toggleComment: t.toggleComment,
      enable: t.layerEnable,
      disable: t.layerDisable,
      moveUp: t.moveLayerUp,
      moveDown: t.moveLayerDown,
    }),
    [t]
  );

  // The initial layers are created before the saved language loads, so
  // rename still-default (any-locale) layer names when the language changes.
  const prevLangRef = useRef(lang);
  useEffect(() => {
    if (prevLangRef.current === lang) return;
    prevLangRef.current = lang;
    const posDefaults = new Set(["提示詞", "Prompt", "プロンプト"]);
    const negDefaults = new Set([
      "負向提示詞",
      "Negative prompt",
      "ネガティブプロンプト",
    ]);
    const rename = (
      ls: PromptLayer[],
      defs: Set<string>,
      name: string,
    ): PromptLayer[] =>
      ls.some((l) => defs.has(l.name))
        ? ls.map((l) => (defs.has(l.name) ? { ...l, name } : l))
        : ls;
    // Also rename defaults in closed tabs' stored drafts.
    for (const entry of closedTabsRef.current) {
      if (!entry.draft) continue;
      entry.draft.positiveLayers = rename(
        entry.draft.positiveLayers,
        posDefaults,
        t.promptLayersPositiveDefault,
      );
      entry.draft.negativeLayers = rename(
        entry.draft.negativeLayers,
        negDefaults,
        t.promptLayersNegativeDefault,
      );
    }
    // Also rename defaults in inactive tabs' stored snapshots.
    for (const tab of tabsRef.current) {
      if (tab.id === activeTabIdRef.current || !tab.history) continue;
      let changed = false;
      const renameSnap = (snap: EditorSnapshot) => {
        const p = rename(
          snap.positiveLayers,
          posDefaults,
          t.promptLayersPositiveDefault,
        );
        const n = rename(
          snap.negativeLayers,
          negDefaults,
          t.promptLayersNegativeDefault,
        );
        if (p === snap.positiveLayers && n === snap.negativeLayers) return;
        snap.positiveLayers = p;
        snap.negativeLayers = n;
        changed = true;
      };
      renameSnap(tab.history.present);
      tab.history.past.forEach(renameSnap);
      tab.history.future.forEach(renameSnap);
      if (changed) {
        const oldKey = tab.history.presentKey;
        const newKey = JSON.stringify(tab.history.present);
        tab.history.presentKey = newKey;
        if (tab.savedKey === oldKey) tab.savedKey = newKey;
        if (tab.currentKey === oldKey) tab.currentKey = newKey;
      }
    }
    const nextPos = rename(
      positiveLayers,
      posDefaults,
      t.promptLayersPositiveDefault,
    );
    const nextNeg = rename(
      negativeLayers,
      negDefaults,
      t.promptLayersNegativeDefault,
    );
    if (nextPos === positiveLayers && nextNeg === negativeLayers) return;
    const activeDirty = tabs.find((m) => m.id === activeTabId)?.dirty;
    if (!activeDirty) bootBaselinePendingRef.current = true;
    setPositiveLayers(nextPos);
    setNegativeLayers(nextNeg);
  }, [lang, t, positiveLayers, negativeLayers, tabs, activeTabId]);

  // Apply the saved UI text size (re-applied when Settings closes so a
  // cancelled live preview is reverted).
  useEffect(() => {
    applyUiScale(config?.uiScale);
  }, [config?.uiScale, showSettings]);

  // Keep sidebar width clamped when window resizes
  useEffect(() => {
    const onResize = () => setSidebarWidth((w) => clampSidebarWidth(w));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampSidebarWidth]);

  const startSidebarResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebarWidth;
      setResizingSidebar(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let latest = startW;
      const onMove = (ev: PointerEvent) => {
        latest = clampSidebarWidth(startW + (ev.clientX - startX));
        setSidebarWidth(latest);
      };
      const onUp = () => {
        setResizingSidebar(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        persistUiPrefs({ sidebarWidth: latest });
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [clampSidebarWidth, persistUiPrefs, sidebarWidth]
  );

  // Track window maximized state for the custom title bar restore/maximize icon.
  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    win.isMaximized().then(setIsMaximized).catch(() => {});
    win
      .onResized(() => {
        win.isMaximized().then(setIsMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  const handleCheckUpdate = useCallback(async (silent = false) => {
    if (!silent) {
      setUpdateStatus("checking");
      setUpdateError(null);
    }
    try {
      const update = await check();
      if (update) {
        pendingUpdateRef.current = update;
        setUpdateInfo({ version: update.version, body: update.body });
        setUpdateStatus("available");
      } else {
        pendingUpdateRef.current = null;
        setUpdateInfo(null);
        if (!silent) setUpdateStatus("up_to_date");
      }
    } catch (e) {
      if (!silent) {
        setUpdateError(String(e));
        setUpdateStatus("error");
      }
    }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    const update = pendingUpdateRef.current;
    if (!update) return;
    setUpdateError(null);
    setUpdateStatus("downloading");
    setUpdateProgress(0);
    try {
      await api.prepareForUpdate().catch(() => {});
      try {
        setServerStatus(await api.getServerStatus());
      } catch {
        // keep polling will refresh status
      }
      let downloaded = 0;
      let contentLength = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          contentLength = event.data.contentLength ?? 0;
          downloaded = 0;
          setUpdateProgress(0);
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (contentLength > 0) {
            setUpdateProgress(
              Math.min(99, Math.round((downloaded / contentLength) * 100))
            );
          }
        } else if (event.event === "Finished") {
          setUpdateProgress(100);
          setUpdateStatus("installing");
        }
      });
      setUpdateStatus("installing");
      await relaunch();
    } catch (e) {
      try {
        setServerStatus(await api.restartServer());
      } catch {
        try {
          setServerStatus(await api.getServerStatus());
        } catch {
          // ignore status refresh errors
        }
      }
      setUpdateError(String(e));
      setUpdateStatus("error");
    }
  }, []);

  // Keep latest post-gen detailer choices in a ref so poll completion uses exact submission intent
  const pendingDetailerRef = useRef<{
    faceFix: DetailerOptions;
    handFix: DetailerOptions;
  } | null>(null);

  const parsedCatalog = useMemo(() => {
    if (!catalog) {
      return {
        models: [],
        vaes: [],
        taes: [],
        textEncoders: [],
        controlNets: [],
        loras: [],
        upscalers: [],
      };
    }
    return buildSmartModels(catalog);
  }, [catalog]);

  const selectedControlNet = useMemo(
    () => parsedCatalog.controlNets.find((c) => c.id === controlNetId),
    [parsedCatalog.controlNets, controlNetId]
  );

  // Recompute preprocessed ControlNet guide map whenever source or preprocessor changes
  useEffect(() => {
    setControlPreprocessError(null);
    if (!controlEnabled) {
      setProcessedControlUrl(null);
      setShowControlPreview(false);
      setControlPreprocessPending(false);
      return;
    }
    const raw = controlUseSeparate ? separateControlUrl : draftCanvasDataUrl;
    if (!raw) {
      setProcessedControlUrl(null);
      setControlPreprocessPending(false);
      return;
    }
    if (controlPreprocessor === "none") {
      setProcessedControlUrl(raw);
      setControlPreprocessPending(false);
      return;
    }
    if (controlPreprocessor === "depth") {
      if (!effectivePreprocessors?.depth) {
        setProcessedControlUrl(null);
        setControlPreprocessPending(false);
        setControlPreprocessError(t.depthModelMissing);
        return;
      }
      let cancelled = false;
      setProcessedControlUrl(null);
      setControlPreprocessPending(true);
      const timer = setTimeout(() => {
        prepareImageDataUrl(raw, 1024)
          .then((dataUrl) => api.generateDepthMap(dataUrl))
          .then((out) => {
            if (!cancelled) {
              setProcessedControlUrl(out);
              setControlPreprocessPending(false);
            }
          })
          .catch((e) => {
            if (!cancelled) {
              setProcessedControlUrl(null);
              setControlPreprocessPending(false);
              setControlPreprocessError(String(e));
            }
          });
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      preprocessControlImage(raw, controlPreprocessor, {
        cannyLow,
        cannyHigh,
      })
        .then((out) => {
          if (!cancelled) setProcessedControlUrl(out);
        })
        .catch(() => {
          if (!cancelled) setProcessedControlUrl(raw);
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    controlEnabled,
    controlUseSeparate,
    separateControlUrl,
    draftCanvasDataUrl,
    controlPreprocessor,
    cannyLow,
    cannyHigh,
    effectivePreprocessors?.depth,
    t.depthModelMissing,
  ]);

  const currentModel: SmartModelOption | undefined = useMemo(
    () => parsedCatalog.models.find((m) => m.key === selectedModelKey),
    [parsedCatalog.models, selectedModelKey]
  );

  const effectiveSlots = useMemo(() => {
    if (!currentModel) return {};
    return { ...currentModel.defaultSlots, ...slotOverrides };
  }, [currentModel, slotOverrides]);

  const samplers = catalog?.capabilities?.samplers?.length
    ? catalog.capabilities.samplers
    : DEFAULT_SAMPLERS;
  const schedulers = catalog?.capabilities?.schedulers?.length
    ? catalog.capabilities.schedulers
    : DEFAULT_SCHEDULERS;

  const modelUpscalers = useMemo(
    () => parsedCatalog.upscalers.filter((u) => u.model),
    [parsedCatalog.upscalers]
  );
  const hiresUpscalers = useMemo(() => {
    const all = parsedCatalog.upscalers.filter((u) => u.name !== "None");
    return all.length > 0
      ? all
      : [{ name: "Latent", model: false }, { name: "Lanczos", model: false }];
  }, [parsedCatalog.upscalers]);

  const selectModel = useCallback(
    (model: SmartModelOption, applyDefaults = true) => {
      setSelectedModelKey(model.key);
      setSlotOverrides({});
      if (applyDefaults) {
        setSteps(model.defaults.steps);
        setCfgScale(model.defaults.cfgScale);
        setSamplingMethod(model.defaults.samplingMethod);
        setScheduler(model.defaults.scheduler);
        setClipSkip(model.defaults.clipSkip);
      }
    },
    []
  );

  const refreshModelStatus = useCallback(async () => {
    try {
      const ms = await api.getModelStatus();
      setLoadedModelStatus(ms);
    } catch {
      // ignore while engine is starting/restarting
    }
  }, []);

  // Repair a missing/stale model selection whenever the catalog changes
  // (initial load, manual rescan, settings save), not only on ready edges.
  useEffect(() => {
    if (parsedCatalog.models.length === 0) return;
    if (parsedCatalog.models.some((m) => m.key === selectedModelKey)) return;
    const preferred =
      parsedCatalog.models.find((m) => m.family === "anima") ??
      parsedCatalog.models.find((m) => m.family === "sdxl") ??
      parsedCatalog.models[0];
    selectModel(preferred);
  }, [parsedCatalog.models, selectedModelKey, selectModel]);

  const loadCatalogAndGallery = useCallback(async () => {
    try {
      const cat = await api.getCatalog();
      setCatalogLoadFailed(false);
      setCatalog(cat);
      setPreprocessorStatus(cat.preprocessorsReady);
      setLoadedModelStatus(cat.modelStatus ?? null);
      try {
        const gal = await api.listGallery();
        setGallery(gal);
        setActiveItem((prev) =>
          prev ? gal.find((g) => g.id === prev.id) ?? null : null
        );
      } catch {
        // Gallery refresh lands on the next engine-ready transition;
        // a gallery hiccup must not block the catalog (model list).
      }

      const { upscalers, controlNets } = buildSmartModels(cat);
      const curSnap = latestSnapshotRef.current;
      if (initialCatalogLoadRef.current) {
        initialCatalogLoadRef.current = false;
        const curHistory = getActiveTab()?.history ?? null;
        const isUntouchedBoot =
          !curHistory ||
          (curHistory.past.length === 0 &&
            latestSnapshotKeyRef.current === curHistory.presentKey);
        if (isUntouchedBoot) {
          bootBaselinePendingRef.current = true;
        }
      }

      if (controlNets.length > 0) {
        if (
          !curSnap.controlNetId ||
          !controlNets.some((c) => c.id === curSnap.controlNetId)
        ) {
          const union = controlNets.find((c) => c.isUnion);
          setControlNetId((union ?? controlNets[0]).id);
        }
      }
      const animeSharp = upscalers.find(
        (u) => u.model && u.name.toLowerCase().includes("animesharp")
      );
      const firstModelUp = animeSharp ?? upscalers.find((u) => u.model);
      if (firstModelUp) {
        setHires((prev) =>
          prev.upscaler === "Latent"
            ? { ...prev, upscaler: firstModelUp.name }
            : prev
        );
      }

    } catch (e) {
      setCatalogLoadFailed(true);
      pushError(String(e));
    }
  }, [getActiveTab]);

  // Boot
  useEffect(() => {
    let alive = true;
    getVersion()
      .then((v) => alive && setAppVersion(v))
      .catch(() => {});
    const updateTimer = setTimeout(() => {
      if (alive) handleCheckUpdate(true);
    }, 3000);
    api
      .getConfig()
      .then((c) => {
        if (!alive) return;
        if (!sessionRestoreStartedRef.current) {
          const activeTab = getActiveTab();
          const h = activeTab?.history ?? null;
          if (
            !activeTab?.path &&
            (!h ||
              (h.past.length === 0 &&
                latestSnapshotKeyRef.current === h.presentKey))
          ) {
            bootBaselinePendingRef.current = true;
          }
        }
        // One-time migration/cleanup of legacy localStorage keys. New data is
        // only stored in sngtoo.json / sngtoo.session.json.
        const legacyPatch: UiPrefsPatch = {};
        let hasLegacyPatch = false;
        const takeLegacy = (key: string): string | null => {
          const value = localStorage.getItem(key);
          if (value !== null) localStorage.removeItem(key);
          return value;
        };
        try {
          const rawRecent = takeLegacy("sngtoo.recentFiles");
          if (rawRecent !== null) {
            try {
              const parsedRecent: unknown = JSON.parse(rawRecent);
              if (Array.isArray(parsedRecent)) {
                legacyPatch.recentFiles = parsedRecent.filter(
                  (x): x is string => typeof x === "string"
                );
                hasLegacyPatch = true;
              }
            } catch {
              // ignore malformed legacy value
            }
          }
          const rawSidebar = takeLegacy("sngtoo.sidebarWidth");
          if (rawSidebar !== null) {
            const parsedWidth = Number(rawSidebar);
            if (
              Number.isFinite(parsedWidth) &&
              parsedWidth >= MIN_SIDEBAR_WIDTH
            ) {
              legacyPatch.sidebarWidth = parsedWidth;
              hasLegacyPatch = true;
            }
          }
          // Old merged-preview pref is superseded by mergedPreviewOnly;
          // just clean up the legacy key.
          takeLegacy("sngtoo.showMergedPreview");
          const rawFilmstrip = takeLegacy("sngtoo.filmstripCollapsed");
          if (rawFilmstrip !== null) {
            legacyPatch.filmstripCollapsed = rawFilmstrip === "true";
            hasLegacyPatch = true;
          }
          const rawLoraLeft = takeLegacy("sngtoo.loraBrowser.leftOpen");
          if (rawLoraLeft !== null) {
            legacyPatch.loraBrowserLeftOpen = rawLoraLeft === "1";
            hasLegacyPatch = true;
          }
          const rawLoraRight = takeLegacy("sngtoo.loraBrowser.rightOpen");
          if (rawLoraRight !== null) {
            legacyPatch.loraBrowserRightOpen = rawLoraRight === "1";
            hasLegacyPatch = true;
          }
          const rawPreview = takeLegacy("sngtoo.previewMode");
          if (rawPreview !== null) {
            const normalizedPreview = normalizePreviewMode(rawPreview, "proj");
            legacyPatch.previewMode = normalizedPreview;
            hasLegacyPatch = true;
            setPreviewMode(normalizedPreview);
          } else {
            setPreviewMode(normalizePreviewMode(c.previewMode, "proj"));
          }
        } catch {
          // ignore storage errors
        }
        const mergedConfig = hasLegacyPatch ? { ...c, ...legacyPatch } : c;
        if (hasLegacyPatch) {
          void api.updateUiPrefs(legacyPatch).catch(() => {});
        }
        setConfig(mergedConfig);
        setVaeTiling(Boolean(mergedConfig.vaeTiling));
        setRecentFiles(mergedConfig.recentFiles ?? []);
        setFilmstripCollapsed(Boolean(mergedConfig.filmstripCollapsed));
        setMergedPreviewOnly(mergedConfig.mergedPreviewOnly === true);
        if (
          typeof mergedConfig.sidebarWidth === "number" &&
          Number.isFinite(mergedConfig.sidebarWidth) &&
          mergedConfig.sidebarWidth >= MIN_SIDEBAR_WIDTH
        ) {
          setSidebarWidth(clampSidebarWidth(mergedConfig.sidebarWidth));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setConfigLoadDone(true);
      });
    void refreshPreprocessorStatus();
    void refreshDetailerModels();
    api
      .listGallery()
      .then((g) => {
        if (!alive) return;
        setGallery(g);
      })
      .catch(() => {});
    api
      .getLaunchFile()
      .then((launchPath) => {
        if (!alive || !launchPath) return;
        enqueuePendingLaunchFiles([launchPath]);
      })
      .catch(() => {});
    api
      .getStartupWarning()
      .then((warning) => {
        if (!alive || !warning) return;
        pushError(warning);
      })
      .catch(() => {});

    let lastPolledState = "";
    const pollStatus = async () => {
      try {
        const st = await api.getServerStatus();
        if (!alive) return;
        setServerStatus((prev) =>
          prev.state === st.state &&
          prev.port === st.port &&
          prev.baseUrl === st.baseUrl &&
          prev.error === st.error &&
          prev.enginePath === st.enginePath &&
          prev.circularMode === st.circularMode
            ? prev
            : st
        );
        if (st.state === "ready") {
          if (lastPolledState !== "ready") loadCatalogAndGallery();
        } else if (st.state === "error") {
          if (lastPolledState !== "error") {
            pushError(st.error ?? "Engine failed to start");
          }
        }
        lastPolledState = st.state;
      } catch {
        // retry on next poll
      }
    };

    const timer = setInterval(() => {
      void pollStatus();
    }, 1000);
    void pollStatus();

    return () => {
      alive = false;
      clearTimeout(updateTimer);
      clearInterval(timer);
    };
  }, [
    loadCatalogAndGallery,
    handleCheckUpdate,
    getActiveTab,
    enqueuePendingLaunchFiles,
  ]);

  // Per-crop detailer progress: track which crop is being refined right now.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<DetailerCropProgress>("detailer-progress", (event) => {
      const p = event.payload;
      if (!p.active || !p.size) {
        setActiveCrop(null);
        return;
      }
      setActiveCrop({
        filePath: p.filePath ?? null,
        kind: p.kind,
        x: p.x,
        y: p.y,
        size: p.size,
        boxX: p.boxX,
        boxY: p.boxY,
        boxW: p.boxW,
        boxH: p.boxH,
        width: p.width,
        height: p.height,
        maskPng: p.maskPng ?? null,
      });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Never leave a stale "processing" thumbnail behind once a run ends.
  useEffect(() => {
    if (!isBusy) setActiveCrop(null);
  }, [isBusy]);

  // Listen for live AI Agent MCP activity
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{
      active: boolean;
      tool: string;
      model?: string;
      prompt?: string;
      negativePrompt?: string;
      loras?: string[];
      hires?: boolean;
      faceFix?: boolean;
      handFix?: boolean;
      width?: number;
      height?: number;
      stage?: string;
      step?: number;
      totalSteps?: number;
      previewB64?: string | null;
      savedItems?: GalleryItem[];
      error?: string;
    }>("mcp-activity", (event) => {
      const p = event.payload;
      if (p.active) {
        setMcpActivity((prev) => ({
          active: true,
          tool: p.tool,
          model: p.model ?? prev?.model,
          prompt: p.prompt ?? prev?.prompt,
          negativePrompt: p.negativePrompt ?? prev?.negativePrompt,
          loras: p.loras ?? prev?.loras,
          hires: p.hires ?? prev?.hires,
          faceFix: p.faceFix ?? prev?.faceFix,
          handFix: p.handFix ?? prev?.handFix,
          width: p.width ?? prev?.width,
          height: p.height ?? prev?.height,
          stage: p.stage ?? prev?.stage,
          step: p.step ?? prev?.step ?? 0,
          totalSteps: p.totalSteps ?? prev?.totalSteps ?? 0,
          previewB64: p.previewB64 ?? prev?.previewB64 ?? null,
        }));
        // Only jump to Create when a run starts; progress ticks arrive
        // every ~350ms and must not override the user's navigation.
        if (!mcpWasActiveRef.current) setMode("create");
        mcpWasActiveRef.current = true;
      } else {
        mcpWasActiveRef.current = false;
        setMcpActivity(null);
        if (p.savedItems && p.savedItems.length > 0) {
          const freshItems = p.savedItems;
          setMcpItemIds((prev) => {
            const next = new Set(prev);
            freshItems.forEach((it) => next.add(it.id));
            return next;
          });
          setGallery((prev) => {
            const ids = new Set(prev.map((x) => x.id));
            return [...freshItems.filter((x) => !ids.has(x.id)), ...prev];
          });
          setPreviewB64(null);
          if (!browseWhileBusyRef.current) setActiveItem(freshItems[0]);
        }
        if (p.error) {
          pushError(`MCP Agent error: ${p.error}`);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Keep latest fallback detailer params in a ref so the polling effect never restarts on edits
  const pollFallbackRef = useRef({
    recipeId: "anima",
    modelLabel: "",
    effectiveSlots: {} as Record<string, string>,
    prompt: "",
    negativePrompt: "",
    cfgScale: 4.5,
    samplingMethod: "euler",
    scheduler: "discrete",
    clipSkip: -1,
    seed: -1,
    selectedLoras: [] as LoraSelection[],
  });
  pollFallbackRef.current = {
    recipeId: currentModel?.recipeId ?? "anima",
    modelLabel: currentModel?.label ?? "",
    effectiveSlots,
    prompt,
    negativePrompt,
    cfgScale,
    samplingMethod,
    scheduler,
    clipSkip,
    seed,
    selectedLoras,
  };

  // Poll active generation job + auto-run Face/Hand detailer if enabled
  useEffect(() => {
    if (!activeJobId) return;
    let alive = true;
    let inFlight = false;
    let fetchedLoadedOnce = false;
    let sawPreview = false;
    let pollErrors = 0;
    // Ignore transient generic stages (sd-server flashes "preparing" between
    // hires sampling steps) so the footer label doesn't flicker.
    let shownStage = "";
    const timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const res = await api.pollJob(activeJobId);
        pollErrors = 0;
        if (!alive) return;
        const raw = res.raw;
        const st = raw.status ?? "";

        if (!fetchedLoadedOnce && st === "generating") {
          fetchedLoadedOnce = true;
          void refreshModelStatus();
        }

        if (raw.progress) {
          const rawStage = String(raw.progress.stage ?? raw.stage ?? st);
          const norm = rawStage.trim().toLowerCase();
          const transient =
            norm === "preparing" || norm === "waiting" || norm === "queued";
          // Keep the last step/stage while sd-server flashes a transient
          // stage, so neither the label nor the progress bar flickers.
          if (!transient || !shownStage) {
            const step = raw.progress.completed ?? raw.progress.step ?? 0;
            const total = raw.progress.total ?? raw.progress.steps ?? 0;
            const pct =
              raw.progress.percent ??
              (total > 0 ? Math.round((step / total) * 100) : 0);
            setJobProgress({ step, steps: total, percent: pct });
            shownStage = rawStage;
            setJobStage(rawStage);
          }
          setJobStagePass(
            typeof raw.progress.pass === "number" ? raw.progress.pass : 0
          );
        } else {
          const rawStage = String(raw.stage ?? st);
          const norm = rawStage.trim().toLowerCase();
          const transient =
            norm === "preparing" || norm === "waiting" || norm === "queued";
          if (!transient || !shownStage) {
            shownStage = rawStage;
            setJobStage(rawStage);
          }
        }

        if (raw.preview) {
          if (typeof raw.preview === "string" && raw.preview.length > 32) {
            sawPreview = true;
            setPreviewB64(raw.preview);
          } else if (typeof raw.preview === "object" && raw.preview.b64_json) {
            sawPreview = true;
            setPreviewB64(raw.preview.b64_json);
          }
        }

        if (st === "completed") {
          clearInterval(timer);
          if (res.saveErrors?.length) {
            pushError(
              `Failed to save generated image(s): ${res.saveErrors.join(" ")}`,
            );
          }
          const det = pendingDetailerRef.current;
          pendingDetailerRef.current = null;
          const willRefine = Boolean(
            res.savedItems.length > 0 &&
              det &&
              (det.faceFix.enabled || det.handFix.enabled)
          );
          if (willRefine && det) {
            const stageKey: PostProcessStage = det.faceFix.enabled
              ? det.handFix.enabled
                ? "faces_hands"
                : "faces"
              : "hands";
            // Set postProcessStage BEFORE clearing activeJobId so the queue
            // drainer never sees a transient idle gap during detailer pass.
            setPostProcessStage(stageKey);
          }
          setActiveJobId(null);
          setJobProgress(null);
          setJobStage("");
          setJobStagePass(0);
          setPreviewB64(null);

          // If the user chose to keep viewing another image while the job ran,
          // don't yank the viewport back to the new result.
          const keepBrowsing = browseWhileBusyRef.current;
          let finalItems = res.savedItems;
          if (finalItems.length > 0) {
            setGallery((prev) => {
              const ids = new Set(prev.map((x) => x.id));
              return [...finalItems.filter((x) => !ids.has(x.id)), ...prev];
            });
            if (!keepBrowsing) setActiveItem(finalItems[0]);

            // Optional post-generation Face / Hand Fix pass
            if (willRefine && det) {
              const dropIntermediate = !saveIntermediateRef.current;
              const fb = pollFallbackRef.current;
              const refinedList: GalleryItem[] = [];
              const removedPaths = new Set<string>();
              try {
                for (const item of finalItems) {
                  const m = item.meta;
                  if (!browseWhileBusyRef.current) setActiveItem(item);
                  const refRes = await api.refineImage({
                    filePath: item.filePath,
                    recipe: m?.recipe ?? fb.recipeId,
                    modelLabel: m?.modelLabel ?? fb.modelLabel,
                    modelSlots: m?.modelSlots ?? fb.effectiveSlots,
                    prompt: m?.prompt ?? fb.prompt,
                    negativePrompt: m?.negativePrompt ?? fb.negativePrompt,
                    cfgScale: m?.cfgScale ?? fb.cfgScale,
                    samplingMethod: m?.samplingMethod ?? fb.samplingMethod,
                    scheduler: m?.scheduler ?? fb.scheduler,
                    clipSkip: m?.clipSkip ?? fb.clipSkip,
                    seed: m?.seed ?? fb.seed,
                    loras: m?.loras ?? fb.selectedLoras,
                    faceFix: det.faceFix.enabled ? det.faceFix : null,
                    handFix: det.handFix.enabled ? det.handFix : null,
                    upscaler: null,
                    upscaleTileSize: null,
                    deleteSource: dropIntermediate,
                    skipIfUnchanged: true,
                  });
                  if (refRes.facesFixed > 0 || refRes.handsFixed > 0) {
                    refinedList.push(refRes.item);
                    if (dropIntermediate && refRes.item.filePath !== item.filePath) {
                      removedPaths.add(item.filePath);
                    }
                  }
                }
              } catch (e) {
                pushError(`Detailer error: ${String(e)}`);
              } finally {
                if (refinedList.length > 0 || removedPaths.size > 0) {
                  const refinedPaths = new Set(
                    refinedList.map((i) => i.filePath),
                  );
                  setGallery((prev) => [
                    ...refinedList,
                    ...prev.filter(
                      (g) =>
                        !removedPaths.has(g.filePath) &&
                        !refinedPaths.has(g.filePath),
                    ),
                  ]);
                  if (refinedList.length > 0 && !browseWhileBusyRef.current) {
                    setActiveItem(refinedList[0]);
                  }
                }
                setPostProcessStage(null);
              }
            }
          } else {
            const g = await api.listGallery();
            setGallery(g);
            if (g[0] && !browseWhileBusyRef.current) setActiveItem(g[0]);
          }
        } else if (st === "failed" || st === "cancelled") {
          clearInterval(timer);
          pendingDetailerRef.current = null;
          setActiveJobId(null);
          setJobProgress(null);
          setJobStage("");
          setBrowseWhileBusy(false);
          if (st === "cancelled" && sawPreview) {
            // Keep the last live preview frame visible instead of falling back to the previous image
            setActiveItem(null);
          } else {
            setPreviewB64(null);
          }
          if (st === "failed") {
            pushError(raw.error?.message ?? "Generation failed");
          }
        }
      } catch (e) {
        if (!alive) return;
        // Tolerate transient poll failures; only give up after repeated
        // errors, then resync the gallery (the job may have completed).
        pollErrors += 1;
        if (pollErrors < 5) return;
        pushError(String(e));
        clearInterval(timer);
        setActiveJobId(null);
        setPreviewB64(null);
        void api
          .listGallery()
          .then((g) => {
            if (alive) setGallery(g);
          })
          .catch(() => {});
      } finally {
        inFlight = false;
      }
    }, 350);

    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [activeJobId, refreshModelStatus]);

  const handleDraftSourceModeChange = useCallback(
    (next: DraftSourceMode) => {
      setDraftSourceMode(next);
      setShowControlPreview(false);
      if (next === "openpose") {
        setUseInitImage(false);
        setControlPreprocessor("none");
        setControlType("openpose");
        if (parsedCatalog.controlNets.length > 0) {
          setControlEnabled(true);
          const cur = parsedCatalog.controlNets.find((c) => c.id === controlNetId);
          if (!cur || (!cur.isUnion && cur.defaultType !== "openpose")) {
            const poseModel =
              parsedCatalog.controlNets.find((c) => c.defaultType === "openpose") ??
              parsedCatalog.controlNets.find((c) => c.isUnion) ??
              parsedCatalog.controlNets[0];
            if (poseModel) setControlNetId(poseModel.id);
          }
        }
      } else if (next === "sketch") {
        if (controlEnabled) {
          setControlType("scribble");
        }
      } else if (next === "image") {
        if (!useInitImage && !controlEnabled) {
          setUseInitImage(true);
        }
      }
    },
    [parsedCatalog.controlNets, controlNetId, controlEnabled, useInitImage]
  );

  const startQueuedGeneration = useCallback(async (job: QueuedGeneration) => {
    submittingRef.current = true;
    setSubmitting(true);
    setPreviewB64(null);
    setBrowseWhileBusy(false);
    setJobStage("submitting");
    setJobProgress({ step: 0, steps: job.req.steps, percent: 0 });
    pendingDetailerRef.current = job.detailer;
    try {
      const res = await api.submitGeneration(job.req);
      setActiveJobId(res.id);
    } catch (e) {
      pendingDetailerRef.current = null;
      pushError(String(e));
      setJobStage("");
      setJobProgress(null);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, []);

  // Automatically start the next queued generation when the engine becomes idle.
  useEffect(() => {
    if (
      genQueue.length === 0 ||
      activeJobId ||
      postProcessStage ||
      refineBusy ||
      mcpRunning ||
      submitting ||
      submittingRef.current ||
      serverStatus.state !== "ready"
    ) {
      return;
    }
    const [next, ...rest] = genQueue;
    setGenQueue(rest);
    if (rest.length === 0) setShowQueueList(false);
    void startQueuedGeneration(next);
  }, [
    genQueue,
    activeJobId,
    postProcessStage,
    refineBusy,
    mcpRunning,
    submitting,
    serverStatus.state,
    startQueuedGeneration,
  ]);

  const handleGenerate = useCallback(async () => {
    if (!currentModel) {
      pushError(t.noModelsFound);
      return;
    }
    if (serverStatus.state !== "ready") {
      pushError(serverStatus.error ?? "Engine is not ready.");
      return;
    }
    const cleanPrompt = finalPrompt;
    const cleanNegative = finalNegativePrompt;
    if (!cleanPrompt) {
      pushError("Enter a prompt first.");
      return;
    }

    const isInpaint = mode === "inpaint";
    const isImg2Img = mode === "img2img";
    if (isInpaint && (!inpaintBaseDataUrl || !inpaintMaskDataUrl)) {
      pushError("Load an image and paint a mask area before inpainting.");
      return;
    }

    let submitInitImage: string | null = null;
    let submitControlImage: string | null = null;
    let submitControlStrength: number | null = null;
    let submitControlType: string | null = null;
    let submitRefImages: string[] = [];
    let submitRecipe = currentModel.recipeId;
    let submitSlots: Record<string, string> = { ...effectiveSlots };

    if (isInpaint) {
      submitInitImage = inpaintBaseDataUrl;
    } else if (isImg2Img) {
      if (useInitImage && draftCanvasDataUrl) {
        submitInitImage = draftCanvasDataUrl;
      }
      if (controlEnabled) {
        if (currentModel.family !== "sdxl") {
          pushError(t.controlNetSdxlOnly);
          return;
        }
        const rawCtrl = controlUseSeparate
          ? separateControlUrl
          : draftCanvasDataUrl;
        if (controlPreprocessor === "depth") {
          if (controlPreprocessPending) {
            pushError(t.depthProcessing);
            return;
          }
          if (!processedControlUrl) {
            pushError(controlPreprocessError || t.depthModelMissing);
            return;
          }
        }
        const ctrlImg =
          controlPreprocessor === "depth"
            ? processedControlUrl
            : (processedControlUrl ?? rawCtrl);
        if (!controlNetId || !ctrlImg) {
          pushError(t.img2imgNeedInput);
          return;
        }
        submitControlImage = ctrlImg;
        submitControlStrength = controlStrength;
        submitControlType = controlType || "openpose";
        submitRecipe = "sdxl-controlnet";
        submitSlots = { ...effectiveSlots, control_net: controlNetId };
      }
      if (refImages.length > 0) {
        submitRefImages = [...refImages];
        if (currentModel.family === "anima") {
          submitRecipe = "anima-edit";
        }
      }
      if (!submitInitImage && !submitControlImage && submitRefImages.length === 0) {
        pushError(t.img2imgNeedInput);
        return;
      }
    }

    // Required component slots per family (checkpoint families embed their
    // encoders). Validated here so the user gets a named error instead of
    // an opaque engine failure.
    const SLOT_LABELS: Record<string, string> = {
      clip_l: "CLIP-L",
      clip_g: "CLIP-G",
      t5xxl: "T5XXL",
      llm: "LLM",
      vae: "VAE",
    };
    const REQUIRED_SLOTS: Partial<Record<string, string[]>> = {
      flux: ["clip_l", "t5xxl", "vae"],
      sd3: ["clip_l", "clip_g", "t5xxl", "vae"],
      anima: ["llm", "vae"],
      qwen: ["llm", "vae"],
      zimage: ["llm", "vae"],
      chroma: ["t5xxl", "vae"],
    };
    const missingSlot = (REQUIRED_SLOTS[currentModel.family] ?? []).find(
      (s) => !submitSlots[s]?.trim(),
    );
    if (missingSlot) {
      pushError(
        `Missing required component (${SLOT_LABELS[missingSlot] ?? missingSlot}) for ${currentModel.label}. Select it in Components.`,
      );
      return;
    }

    // Block missing/incompatible LoRAs instead of failing at the engine.
    const KNOWN_LORA_BASES = new Set(["anima", "sdxl", "illustrious", "sd1"]);
    const loraProblem = selectedLoras.find((l) => {
      if (l.enabled === false) return false;
      const entry = loraEntryByPath.get(l.path);
      if (!entry) return false;
      if (entry.missing) return true;
      if (!KNOWN_LORA_BASES.has(entry.baseModel)) return false;
      if (currentModel.family === "anima") return entry.baseModel !== "anima";
      if (currentModel.family === "sdxl") {
        return !(entry.baseModel === "sdxl" || entry.baseModel === "illustrious");
      }
      return false;
    });
    if (loraProblem) {
      const name =
        loraProblem.path.split(/[\\/]/).pop()?.replace(/\.safetensors$/i, "") ??
        loraProblem.path;
      pushError(`LoRA not available for this model: ${name}`);
      return;
    }

    const finiteInt = (v: number, min: number, max: number, fallback: number) =>
      Number.isFinite(v)
        ? Math.min(max, Math.max(min, Math.round(v)))
        : fallback;
    const clampDimSubmit = (v: number, fallback: number) => {
      const snapped =
        Math.round(finiteInt(v, 256, 2048, fallback) / 64) * 64;
      return Math.min(2048, Math.max(256, snapped));
    };
    const submitW =
      isInpaint && inpaintExportDims && inpaintExportDims.w > 0
        ? Math.max(256, Math.round(inpaintExportDims.w / 64) * 64)
        : clampDimSubmit(width, currentModel.defaults.width);
    const submitH =
      isInpaint && inpaintExportDims && inpaintExportDims.h > 0
        ? Math.max(256, Math.round(inpaintExportDims.h / 64) * 64)
        : clampDimSubmit(height, currentModel.defaults.height);
    const submitSteps = finiteInt(steps, 1, 100, currentModel.defaults.steps);
    const submitCfg = Number.isFinite(cfgScale)
      ? Math.min(30, Math.max(0, cfgScale))
      : currentModel.defaults.cfgScale;
    const submitSeed = Number.isFinite(seed)
      ? Math.max(
          -9007199254740991,
          Math.min(9007199254740991, Math.round(seed)),
        )
      : -1;
    const submitSampler = samplers.includes(samplingMethod)
      ? samplingMethod
      : currentModel.defaults.samplingMethod;
    const submitScheduler = schedulers.includes(scheduler)
      ? scheduler
      : currentModel.defaults.scheduler;
    const submitClipSkip =
      currentModel.family === "sdxl" || currentModel.family === "sd1"
        ? finiteInt(clipSkip, -1, 4, currentModel.defaults.clipSkip)
        : -1;
    const submitLoras = selectedLoras.map((l) => ({
      path: l.path,
      multiplier: Number.isFinite(l.multiplier)
        ? Math.round(Math.min(3, Math.max(-3, l.multiplier)) * 100) / 100
        : 1,
      enabled: l.enabled !== false,
    }));
    const submitHires =
      !isInpaint &&
      hires.enabled &&
      hiresUpscalers.some((u) => u.name === hires.upscaler)
        ? { ...hires }
        : null;

    const cleanFaceFix: DetailerOptions | null =
      !isInpaint && faceFix.enabled && catalog?.detectorsReady?.face
        ? {
            ...faceFix,
            promptOverride: stripPromptComments(
              resolveDetailerPrompt(
                faceFix.promptOverride,
                faceFix.promptLayerIds,
                positiveLayers,
                layerJoiner
              )
            ),
          }
        : null;
    const cleanHandFix: DetailerOptions | null =
      !isInpaint && handFix.enabled && catalog?.detectorsReady?.hand
        ? {
            ...handFix,
            promptOverride: stripPromptComments(
              resolveDetailerPrompt(
                handFix.promptOverride,
                handFix.promptLayerIds,
                positiveLayers,
                layerJoiner
              )
            ),
          }
        : null;

    let effectivePreview = previewMode;
    if (previewMode === "tae") {
      if (!submitSlots.tae?.trim()) {
        delete submitSlots.tae;
        effectivePreview = "proj";
      }
    } else {
      delete submitSlots.tae;
    }

    const job: QueuedGeneration = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      detailer:
        cleanFaceFix || cleanHandFix
          ? {
              faceFix: cleanFaceFix ?? { ...faceFix, enabled: false },
              handFix: cleanHandFix ?? { ...handFix, enabled: false },
            }
          : null,
      req: {
        prompt: cleanPrompt,
        negativePrompt: cleanNegative,
        promptLayers: clonePromptLayers(positiveLayers),
        negativePromptLayers: clonePromptLayers(negativeLayers),
        promptLayerJoiner: layerJoiner,
        recipe: submitRecipe,
        modelLabel: currentModel.label,
        modelSlots: submitSlots,
        width: submitW,
        height: submitH,
        steps: submitSteps,
        cfgScale: submitCfg,
        samplingMethod: submitSampler,
        scheduler: submitScheduler,
        clipSkip: submitClipSkip,
        seed: submitSeed,
        batchCount: isInpaint ? 1 : finiteInt(batchCount, 1, 8, 1),
        loras: submitLoras,
        initImage: submitInitImage,
        maskImage: isInpaint ? inpaintMaskDataUrl : null,
        refImages: submitRefImages,
        controlImage: submitControlImage,
        controlStrength: submitControlStrength,
        controlType: submitControlType,
        strength: isInpaint ? inpaintStrength : strength,
        preview: effectivePreview,
        hires: submitHires,
        faceFix: cleanFaceFix,
        handFix: cleanHandFix,
        vaeTiling,
        circularMode: isInpaint ? "none" : circularMode,
      },
    };

    const busyNow = Boolean(
      activeJobId || postProcessStage || refineBusy || mcpRunning || submittingRef.current
    );
    if (busyNow) {
      setGenQueue((prev) => [...prev, job]);
    } else {
      await startQueuedGeneration(job);
    }
  }, [
    currentModel,
    serverStatus.state,
    activeJobId,
    postProcessStage,
    refineBusy,
    mcpRunning,
    startQueuedGeneration,
    finalPrompt,
    finalNegativePrompt,
    positiveLayers,
    negativeLayers,
    layerJoiner,
    mode,
    inpaintBaseDataUrl,
    inpaintMaskDataUrl,
    inpaintStrength,
    inpaintExportDims,
    vaeTiling,
    circularMode,
    effectiveSlots,
    width,
    height,
    steps,
    cfgScale,
    samplingMethod,
    scheduler,
    clipSkip,
    seed,
    batchCount,
    selectedLoras,
    useInitImage,
    draftCanvasDataUrl,
    controlEnabled,
    controlNetId,
    controlUseSeparate,
    separateControlUrl,
    processedControlUrl,
    controlPreprocessor,
    controlPreprocessPending,
    controlPreprocessError,
    controlStrength,
    controlType,
    refImages,
    strength,
    previewMode,
    hires,
    faceFix,
    handFix,
    t,
    samplers,
    schedulers,
    hiresUpscalers,
    catalog,
    serverStatus.error,
  ]);

  // Same detailer options the refine run submits, so the crop preview
  // shows exactly the regions (confidence/padding/max) that will be refined.
  const buildRefineDetailerOpts = () => {
    const m = activeItem?.meta;
    return {
      faceFix: refineFace
        ? {
            ...(m ? (m.faceFix ?? DEFAULT_FACE_FIX) : faceFix),
            enabled: true,
            denoisingStrength: faceFix.denoisingStrength,
            model: resolvedRefineFaceModel || null,
            promptOverride: resolveDetailerPrompt(
              refineFacePromptOverride,
              refineFacePromptLayerIds,
              refinePositiveLayers,
              refineLayerJoiner
            ),
          }
        : null,
      handFix: refineHand
        ? {
            ...(m ? (m.handFix ?? DEFAULT_HAND_FIX) : handFix),
            enabled: true,
            denoisingStrength: handFix.denoisingStrength,
            model: resolvedRefineHandModel || null,
            promptOverride: resolveDetailerPrompt(
              refineHandPromptOverride,
              refineHandPromptLayerIds,
              refinePositiveLayers,
              refineLayerJoiner
            ),
          }
        : null,
    };
  };

  // Live preview vs. browsing an older image while a job is running
  const livePreviewSrc =
    (mcpRunning ? mcpActivity?.previewB64 : null) || previewB64;
  const browsingDuringBusy = isBusy && browseWhileBusy;
  const showLivePreview = Boolean(livePreviewSrc) && !browsingDuringBusy;

  // Refine mode shows (and runs with) the selected image's own prompt/layers
  // and detailer overrides: hydrate refine-only state once per image so the
  // Prompt tab starts from its metadata without touching the create document.
  const refinePromptHydratedRef = useRef<string | null>(null);
  useEffect(() => {
    if (mode !== "refine") return;
    const item = activeItem;
    if (!item) return;
    if (refinePromptHydratedRef.current === item.filePath) return;
    refinePromptHydratedRef.current = item.filePath;
    const m = item.meta;
    if (!m) {
      setRefinePositiveLayers(clonePromptLayers(positiveLayers));
      setRefineNegativeLayers(clonePromptLayers(negativeLayers));
      setRefineLayerJoiner(layerJoiner);
      setRefineFaceModel("");
      setRefineHandModel("");
      setRefineFacePromptOverride("");
      setRefineFacePromptLayerIds([]);
      setRefineHandPromptOverride("");
      setRefineHandPromptLayerIds([]);
      return;
    }
    setRefinePositiveLayers(
      normalizePromptLayers(
        m.promptLayers,
        m.prompt ?? "",
        t.promptLayersPositiveDefault,
        (n) => `${t.promptLayersNewName} ${n}`
      )
    );
    setRefineNegativeLayers(
      normalizePromptLayers(
        m.negativePromptLayers,
        m.negativePrompt ?? "",
        t.promptLayersNegativeDefault,
        (n) => `${t.promptLayersNewName} ${n}`
      )
    );
    setRefineLayerJoiner(normalizeJoiner(m.promptLayerJoiner));
    setRefineFaceModel(m.faceFix?.model ?? "");
    setRefineHandModel(m.handFix?.model ?? "");
    setRefineFacePromptOverride(m.faceFix?.promptOverride ?? "");
    setRefineFacePromptLayerIds([]);
    setRefineHandPromptOverride(m.handFix?.promptOverride ?? "");
    setRefineHandPromptLayerIds([]);
  }, [mode, activeItem?.filePath, t]);

  // Crop preview belongs to one image + one checkbox set; drop it otherwise.
  // Bumping the request counter also invalidates any in-flight detection,
  // so a late response can't land on the newly selected image. A live
  // generating preview also hides it so the previous image's boxes never
  // overlay the frame being sampled.
  useEffect(() => {
    detailerCropsReqRef.current += 1;
    setDetailerCrops(null);
    setCropsBusy(false);
    setHoveredCrop(null);
  }, [
    mode,
    activeItem?.filePath,
    refineFace,
    refineHand,
    faceFix.enabled,
    handFix.enabled,
    faceFix.model,
    handFix.model,
    refineFaceModel,
    refineHandModel,
    showLivePreview,
  ]);

  // Clear hover state whenever the crop list or active crop changes so a
  // previously hovered box cannot reappear without new pointer movement.
  useEffect(() => {
    setHoveredCrop(null);
  }, [detailerCrops, activeCrop, cropsBusy]);

  useEffect(() => {
    const el = previewStageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setPreviewStageSize({ w: r.width, h: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, activeItem?.filePath, previewB64]);

  // No hide toggle: clicking re-runs detection; the preview clears itself
  // when the image or the face/hand selection changes.
  const handleDetectDetailerCrops = async () => {
    if (!activeItem || cropsBusy) return;
    const opts =
      mode === "refine"
        ? buildRefineDetailerOpts()
        : {
            faceFix: faceFix.enabled ? faceFix : null,
            handFix: handFix.enabled ? handFix : null,
          };
    if (!opts.faceFix && !opts.handFix) return;
    await runDetectCrops(activeItem.filePath, opts.faceFix, opts.handFix);
  };

  const handleRunRefine = async () => {
    if (
      !activeItem ||
      !currentModel ||
      refineBusy ||
      isBusy ||
      unloadingModel ||
      serverStatus.state !== "ready"
    ) {
      return;
    }
    if (!refineFace && !refineHand && refineUpscaler === "None") {
      pushError("Enable Face Fix, Hand Fix, or pick an Upscaler.");
      return;
    }
    setRefineBusy(true);
    try {
      const refineOpts = buildRefineDetailerOpts();
      const m = activeItem.meta;
      const res = await api.refineImage({
        filePath: activeItem.filePath,
        recipe: m?.recipe ?? currentModel.recipeId,
        modelLabel: m?.modelLabel ?? currentModel.label,
        modelSlots: m?.modelSlots ?? effectiveSlots,
        prompt:
          refineFinalPrompt.trim() ||
          (m ? m.prompt : "") ||
          "masterpiece, best quality, detailed",
        negativePrompt: refineFinalNegativePrompt.trim()
          ? refineFinalNegativePrompt
          : m
          ? m.negativePrompt ?? ""
          : refineFinalNegativePrompt,
        promptLayers: clonePromptLayers(refinePositiveLayers),
        negativePromptLayers: clonePromptLayers(refineNegativeLayers),
        promptLayerJoiner: refineLayerJoiner,
        cfgScale: m?.cfgScale ?? cfgScale,
        samplingMethod: m?.samplingMethod ?? samplingMethod,
        scheduler: m?.scheduler ?? scheduler,
        clipSkip: m?.clipSkip ?? clipSkip,
        seed: m?.seed ?? seed,
        loras: m ? m.loras ?? [] : selectedLoras,
        faceFix: refineOpts.faceFix,
        handFix: refineOpts.handFix,
        upscaler: refineUpscaler !== "None" ? refineUpscaler : null,
        upscaleTileSize: 128,
      });
      setGallery((prev) => [res.item, ...prev]);
      setPreviewB64(null);
      if (!browseWhileBusyRef.current) setActiveItem(res.item);
      const summary = [
        refineFace ? `${res.facesFixed} face${res.facesFixed === 1 ? "" : "s"}` : "",
        refineHand ? `${res.handsFixed} hand${res.handsFixed === 1 ? "" : "s"}` : "",
        res.upscaled ? `upscaled (${refineUpscaler})` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      pushToast("success", `Done: ${summary}`);
    } catch (e) {
      pushError(String(e));
    } finally {
      setRefineBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId) return;
    try {
      await api.cancelJob(activeJobId);
      setJobStage("cancelling");
    } catch {
      // ignore
    }
  };

  const showApplyFeedback = useCallback(
    (text: string, warn = false) => {
      pushToast(warn ? "warn" : "success", text);
    },
    [pushToast],
  );

  // Editing history snapshot of all document settings
  const currentSnapshot = useMemo<EditorSnapshot>(
    () => ({
      selectedModelKey,
      slotOverrides,
      prompt,
      negativePrompt,
      positiveLayers,
      negativeLayers,
      layerJoiner,
      width,
      height,
      steps,
      cfgScale,
      samplingMethod,
      scheduler,
      clipSkip,
      seed,
      batchCount,
      previewMode,
      hires,
      faceFix,
      handFix,
      selectedLoras,
      vaeTiling,
      circularMode,
      strength,
      useInitImage,
      controlEnabled,
      controlNetId,
      controlType,
      controlStrength,
      controlPreprocessor,
      cannyLow,
      cannyHigh,
      inpaintStrength,
      inpaintInvertMask,
      inpaintMaskFeather,
    }),
    [
      selectedModelKey,
      slotOverrides,
      prompt,
      negativePrompt,
      positiveLayers,
      negativeLayers,
      layerJoiner,
      width,
      height,
      steps,
      cfgScale,
      samplingMethod,
      scheduler,
      clipSkip,
      seed,
      batchCount,
      previewMode,
      hires,
      faceFix,
      handFix,
      selectedLoras,
      vaeTiling,
      circularMode,
      strength,
      useInitImage,
      controlEnabled,
      controlNetId,
      controlType,
      controlStrength,
      controlPreprocessor,
      cannyLow,
      cannyHigh,
      inpaintStrength,
      inpaintInvertMask,
      inpaintMaskFeather,
    ]
  );

  const currentSnapshotKey = useMemo(
    () => JSON.stringify(currentSnapshot),
    [currentSnapshot]
  );
  const latestSnapshotRef = useRef<EditorSnapshot>(currentSnapshot);
  const latestSnapshotKeyRef = useRef<string>(currentSnapshotKey);
  latestSnapshotRef.current = currentSnapshot;
  latestSnapshotKeyRef.current = currentSnapshotKey;

  const syncHistoryFlags = useCallback((activeKey?: string) => {
    const activeId = activeTabIdRef.current;
    const metas: DocumentTabMeta[] = tabsRef.current.map((tab) => {
      const isActive = tab.id === activeId;
      const key =
        isActive && activeKey !== undefined
          ? activeKey
          : tab.currentKey ?? tab.history?.presentKey ?? null;
      const h = tab.history;
      const canUndo = h
        ? h.past.length > 0 || (key !== null && key !== h.presentKey)
        : false;
      const canRedo = h ? h.future.length > 0 : false;
      const dirty = tab.savedKey !== null && key !== tab.savedKey;
      return {
        id: tab.id,
        path: tab.path,
        fileName: tab.fileName,
        dirty,
        canUndo,
        canRedo,
      };
    });
    setTabs(metas);
    const active = metas.find((meta) => meta.id === activeId) ?? null;
    setCanUndo(active?.canUndo ?? false);
    setCanRedo(active?.canRedo ?? false);
    setIsDocDirty(active?.dirty ?? false);
  }, []);

  const applySnapshot = useCallback((rawSnap: EditorSnapshot, precomputedKey?: string) => {
    const snap = cloneSnapshot(rawSnap);
    const key = precomputedKey ?? JSON.stringify(snap);
    latestSnapshotRef.current = snap;
    latestSnapshotKeyRef.current = key;
    isApplyingHistoryRef.current = true;
    setSelectedModelKey(snap.selectedModelKey);
    setSlotOverrides(snap.slotOverrides);
    setPositiveLayers(clonePromptLayers(snap.positiveLayers));
    setNegativeLayers(clonePromptLayers(snap.negativeLayers));
    setLayerJoiner(snap.layerJoiner);
    setWidth(snap.width);
    setHeight(snap.height);
    setSteps(snap.steps);
    setCfgScale(snap.cfgScale);
    setSamplingMethod(snap.samplingMethod);
    setScheduler(snap.scheduler);
    setClipSkip(snap.clipSkip);
    setSeed(snap.seed);
    setBatchCount(snap.batchCount);
    setPreviewMode((prev) => normalizePreviewMode(snap.previewMode, prev));
    setHires(snap.hires);
    setFaceFix(snap.faceFix);
    setHandFix(snap.handFix);
    setSelectedLoras(snap.selectedLoras);
    setVaeTiling(snap.vaeTiling);
    setCircularMode(snap.circularMode);
    setStrength(snap.strength);
    setUseInitImage(snap.useInitImage);
    setControlEnabled(snap.controlEnabled);
    setControlNetId(snap.controlNetId);
    setControlType(snap.controlType);
    setControlStrength(snap.controlStrength);
    setControlPreprocessor(snap.controlPreprocessor);
    setCannyLow(snap.cannyLow);
    setCannyHigh(snap.cannyHigh);
    setInpaintStrength(snap.inpaintStrength);
    setInpaintInvertMask(snap.inpaintInvertMask);
    setInpaintMaskFeather(snap.inpaintMaskFeather);
    setHistoryApplySeq((n) => n + 1);
  }, []);

  const applyAttachments = useCallback((att: TabAttachments) => {
    const next = cloneAttachments(att);
    setDraftSourceMode(next.draftSourceMode);
    setUploadedDraftUrl(next.uploadedDraftUrl);
    setDraftCanvasDataUrl(next.draftCanvasDataUrl);
    setSketchDataUrl(next.sketchDataUrl);
    setControlUseSeparate(next.controlUseSeparate);
    setSeparateControlUrl(next.separateControlUrl);
    setProcessedControlUrl(next.processedControlUrl);
    setRefImages(next.refImages);
    setInpaintBaseSrc(next.inpaintBaseSrc);
    setInpaintBaseDataUrl(next.inpaintBaseDataUrl);
    setInpaintMaskDataUrl(next.inpaintMaskDataUrl);
    setInpaintStrokesCanvas(next.inpaintStrokesCanvas);
    setInpaintPadding(next.inpaintPadding);
    setInpaintHasExpansion(next.inpaintHasExpansion);
    setInpaintExportDims(next.inpaintExportDims);
  }, []);

  const captureTabUi = useCallback((tab: DocumentTab) => {
    tab.mode = modeRef.current;
    tab.createTab = createTabRef.current;
    if (sidebarScrollRef.current) {
      tab.sidebarScrollTop = sidebarScrollRef.current.scrollTop;
    }
    // The inactive section's textarea is unmounted; keep its last stored
    // cursor instead of overwriting it with null.
    if (promptTextareaRef.current) {
      tab.promptCursor = captureCursorState(promptTextareaRef.current);
    }
    if (negativeTextareaRef.current) {
      tab.negativeCursor = captureCursorState(negativeTextareaRef.current);
    }
    tab.attachments = cloneAttachments(attachmentsRef.current);
  }, []);

  const pendingCursorRestoreRef = useRef(false);

  const restoreTabUi = useCallback((tab: DocumentTab) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (activeTabIdRef.current !== tab.id) return;
        if (sidebarScrollRef.current) {
          sidebarScrollRef.current.scrollTop = tab.sidebarScrollTop;
        }
        if (!promptTextareaRef.current && !negativeTextareaRef.current) {
          // Editors unmounted (merged-preview-only); retry on return.
          pendingCursorRestoreRef.current = true;
          return;
        }
        pendingCursorRestoreRef.current = false;
        restoreCursorState(promptTextareaRef.current, tab.promptCursor);
        restoreCursorState(negativeTextareaRef.current, tab.negativeCursor);
      });
    });
  }, []);

  useEffect(() => {
    if (mergedPreviewOnly) return;
    if (!pendingCursorRestoreRef.current) return;
    pendingCursorRestoreRef.current = false;
    const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (tab) restoreTabUi(tab);
  }, [mergedPreviewOnly, restoreTabUi]);

  const flushActiveHistory = useCallback(() => {
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    const tab = getActiveTab();
    if (!tab) return;
    captureTabUi(tab);
    const h = tab.history;
    if (h) {
      const latestKey = latestSnapshotKeyRef.current;
      tab.currentKey = latestKey;
      if (!isApplyingHistoryRef.current && latestKey !== h.presentKey) {
        const nextPast = [...h.past, cloneSnapshot(h.present)];
        if (nextPast.length > MAX_EDITOR_HISTORY) {
          nextPast.shift();
        }
        h.past = nextPast;
        h.present = cloneSnapshot(latestSnapshotRef.current);
        h.presentKey = latestKey;
        h.future = [];
      }
    }
    isApplyingHistoryRef.current = false;
    bootBaselinePendingRef.current = false;
    syncHistoryFlags();
  }, [captureTabUi, getActiveTab, syncHistoryFlags]);

  const loadTabIntoEditor = useCallback(
    (tab: DocumentTab) => {
      if (!tab.history) return;
      isApplyingHistoryRef.current = true;
      bootBaselinePendingRef.current = false;
      setMode(tab.mode);
      setCreateTab(tab.createTab);
      applyAttachments(tab.attachments);
      applySnapshot(tab.history.present, tab.history.presentKey);
      tab.currentKey = tab.history.presentKey;
      syncHistoryFlags(tab.history.presentKey);
      restoreTabUi(tab);
    },
    [applyAttachments, applySnapshot, restoreTabUi, syncHistoryFlags]
  );

  const switchToTab = useCallback(
    (tabId: string) => {
      if (tabId === activeTabIdRef.current) return;
      const target = tabsRef.current.find((tab) => tab.id === tabId);
      if (!target) return;
      flushActiveHistory();
      activeTabIdRef.current = tabId;
      setActiveTabId(tabId);
      loadTabIntoEditor(target);
    },
    [flushActiveHistory, loadTabIntoEditor]
  );

  const appendAndActivateTab = useCallback(
    (tab: DocumentTab) => {
      flushActiveHistory();
      tabsRef.current = [...tabsRef.current, tab];
      activeTabIdRef.current = tab.id;
      setActiveTabId(tab.id);
      loadTabIntoEditor(tab);
    },
    [flushActiveHistory, loadTabIntoEditor]
  );

  const cycleTab = useCallback(
    (delta: number) => {
      const list = tabsRef.current;
      if (list.length < 2) return;
      const idx = list.findIndex((tab) => tab.id === activeTabIdRef.current);
      if (idx < 0) return;
      const next = list[(idx + delta + list.length) % list.length];
      if (next) switchToTab(next.id);
    },
    [switchToTab]
  );

  const reorderTabs = useCallback(
    (fromId: string, toId: string) => {
      if (fromId === toId) return;
      const list = tabsRef.current;
      const fromIdx = list.findIndex((tab) => tab.id === fromId);
      const toIdx = list.findIndex((tab) => tab.id === toId);
      if (fromIdx < 0 || toIdx < 0) return;
      const next = [...list];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      tabsRef.current = next;
      syncHistoryFlags();
    },
    [syncHistoryFlags]
  );

  // Track edits in debounced undo/redo history for the active tab
  useEffect(() => {
    const snap = cloneSnapshot(currentSnapshot);
    const key = currentSnapshotKey;
    const tab = getActiveTab();
    if (!tab) return;

    if (!tab.history) {
      tab.history = {
        past: [],
        present: snap,
        presentKey: key,
        future: [],
      };
      tab.savedKey = key;
      tab.currentKey = key;
      syncHistoryFlags(key);
      return;
    }

    const h = tab.history;
    tab.currentKey = key;

    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      syncHistoryFlags(key);
      return;
    }

    // Initial config/catalog boot defaults settle into a clean untouched baseline
    if (bootBaselinePendingRef.current) {
      bootBaselinePendingRef.current = false;
      h.present = snap;
      h.presentKey = key;
      tab.savedKey = key;
      tab.currentKey = key;
      syncHistoryFlags(key);
      return;
    }

    if (key === h.presentKey) {
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = null;
      }
      syncHistoryFlags(key);
      return;
    }

    // User made a new edit: clear redo stack immediately and update dirty/undo flags
    sessionPersistBlockedRef.current = false;
    h.future = [];
    syncHistoryFlags(key);

    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
    }
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null;
      const currentTab = tabsRef.current.find((item) => item.id === tab.id);
      const currentHistory = currentTab?.history;
      if (!currentTab || !currentHistory) return;
      const latestKey = latestSnapshotKeyRef.current;
      if (latestKey === currentHistory.presentKey) return;
      const nextPast = [...currentHistory.past, currentHistory.present];
      if (nextPast.length > MAX_EDITOR_HISTORY) {
        nextPast.shift();
      }
      currentHistory.past = nextPast;
      currentHistory.present = cloneSnapshot(latestSnapshotRef.current);
      currentHistory.presentKey = latestKey;
      currentHistory.future = [];
      currentTab.currentKey = latestKey;
      if (activeTabIdRef.current === currentTab.id) {
        syncHistoryFlags(latestKey);
      } else {
        syncHistoryFlags();
      }
    }, HISTORY_DEBOUNCE_MS);
  }, [
    currentSnapshot,
    currentSnapshotKey,
    catalog,
    selectedModelKey,
    prompt,
    historyApplySeq,
    getActiveTab,
    syncHistoryFlags,
  ]);

  useEffect(() => {
    return () => {
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current);
      }
    };
  }, []);

  const handleUndo = useCallback(() => {
    const tab = getActiveTab();
    const h = tab?.history;
    if (!tab || !h) return;
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    const latestKey = latestSnapshotKeyRef.current;
    const latestSnap = cloneSnapshot(latestSnapshotRef.current);

    if (latestKey !== h.presentKey) {
      // Uncommitted edit in debounce window: push it to future and restore present
      h.future = [...h.future, latestSnap];
      tab.currentKey = h.presentKey;
      applySnapshot(h.present, h.presentKey);
      syncHistoryFlags(h.presentKey);
      return;
    }
    if (h.past.length === 0) return;

    const prev = h.past[h.past.length - 1];
    const prevKey = JSON.stringify(prev);
    h.past = h.past.slice(0, -1);
    h.future = [...h.future, h.present];
    h.present = prev;
    h.presentKey = prevKey;
    tab.currentKey = prevKey;
    applySnapshot(prev, prevKey);
    syncHistoryFlags(prevKey);
  }, [applySnapshot, getActiveTab, syncHistoryFlags]);

  const handleRedo = useCallback(() => {
    const tab = getActiveTab();
    const h = tab?.history;
    if (!tab || !h || h.future.length === 0) return;
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    const next = h.future[h.future.length - 1];
    const nextKey = JSON.stringify(next);
    h.future = h.future.slice(0, -1);
    const nextPast = [...h.past, h.present];
    if (nextPast.length > MAX_EDITOR_HISTORY) {
      nextPast.shift();
    }
    h.past = nextPast;
    h.present = next;
    h.presentKey = nextKey;
    tab.currentKey = nextKey;
    applySnapshot(next, nextKey);
    syncHistoryFlags(nextKey);
  }, [applySnapshot, getActiveTab, syncHistoryFlags]);

  const buildSngtooDocument = useCallback(
    (snapArg?: EditorSnapshot, modeArg?: WorkspaceMode): SngtooDocument => {
      const snap = snapArg ?? latestSnapshotRef.current;
      const docMode = modeArg ?? modeRef.current;
      const model = parsedCatalog.models.find(
        (m) => m.key === snap.selectedModelKey
      );
      return {
        format: "sngtoo",
        version: 1,
        savedAt: new Date().toISOString(),
        mode: docMode === "gallery" ? "create" : docMode,
      modelName: model?.label ?? "",
      modelKey: snap.selectedModelKey,
      family: model?.family ?? "any",
      slotOverrides: { ...snap.slotOverrides },
      prompt: snap.prompt,
      negativePrompt: snap.negativePrompt,
      promptLayers: clonePromptLayers(snap.positiveLayers),
      negativePromptLayers: clonePromptLayers(snap.negativeLayers),
      promptLayerJoiner: snap.layerJoiner,
      width: snap.width,
      height: snap.height,
      steps: snap.steps,
      cfgScale: snap.cfgScale,
      samplingMethod: snap.samplingMethod,
      scheduler: snap.scheduler,
      clipSkip: snap.clipSkip,
      seed: snap.seed,
      batchCount: snap.batchCount,
      previewMode: snap.previewMode,
      hires: { ...snap.hires },
      faceFix: { ...snap.faceFix },
      handFix: { ...snap.handFix },
      loras: snap.selectedLoras.map((l) => ({ ...l })),
      vaeTiling: snap.vaeTiling,
      circularMode: snap.circularMode,
      img2imgStrength: snap.strength,
      useInitImage: snap.useInitImage,
      controlEnabled: snap.controlEnabled,
      controlNetId: snap.controlNetId,
      controlType: snap.controlType,
      controlStrength: snap.controlStrength,
      controlPreprocessor: snap.controlPreprocessor,
      cannyLow: snap.cannyLow,
      cannyHigh: snap.cannyHigh,
        inpaintStrength: snap.inpaintStrength,
        inpaintInvertMask: snap.inpaintInvertMask,
        inpaintMaskFeather: snap.inpaintMaskFeather,
      };
    },
    [parsedCatalog.models]
  );

  const buildBlankSnapshot = useCallback((): EditorSnapshot => {
    const cur = latestSnapshotRef.current;
    const model =
      parsedCatalog.models.find((m) => m.key === cur.selectedModelKey) ??
      parsedCatalog.models[0];
    return {
      ...cloneSnapshot(cur),
      selectedModelKey: model?.key ?? cur.selectedModelKey,
      slotOverrides: {},
      prompt: "",
      negativePrompt:
        "lowres, bad anatomy, bad hands, worst quality, low quality, blurry",
      positiveLayers: [createPromptLayer(t.promptLayersPositiveDefault, "")],
      negativeLayers: [
        createPromptLayer(
          t.promptLayersNegativeDefault,
          "lowres, bad anatomy, bad hands, worst quality, low quality, blurry"
        ),
      ],
      layerJoiner: "comma",
      width: 832,
      height: 1216,
      steps: model?.defaults.steps ?? 24,
      cfgScale: model?.defaults.cfgScale ?? 4.5,
      samplingMethod: model?.defaults.samplingMethod ?? "euler",
      scheduler: model?.defaults.scheduler ?? "discrete",
      clipSkip: model?.defaults.clipSkip ?? -1,
      seed: -1,
      batchCount: 1,
      hires: {
        ...cur.hires,
        enabled: false,
        scale: 1.5,
        steps: 14,
        denoisingStrength: 0.45,
      },
      faceFix: { ...cur.faceFix, enabled: false, promptOverride: "" },
      handFix: { ...cur.handFix, enabled: false, promptOverride: "" },
      selectedLoras: [],
      vaeTiling: Boolean(config?.vaeTiling),
      circularMode: "none",
      strength: 0.65,
      useInitImage: true,
      controlEnabled: false,
      controlStrength: 0.85,
      controlPreprocessor: "none",
      inpaintStrength: 0.75,
      inpaintInvertMask: false,
      inpaintMaskFeather: 8,
    };
  }, [parsedCatalog.models, config?.vaeTiling, t]);

  const handleNewDocument = useCallback(() => {
    setOpenMenu(null);
    const nextSnap = buildBlankSnapshot();
    const history = makeTabHistory(nextSnap);
    const tab = createDocumentTab({
      mode: "create",
      createTab: "prompt",
      history,
      savedKey: history.presentKey,
      currentKey: history.presentKey,
    });
    appendAndActivateTab(tab);
    showApplyFeedback(t.docCreated);
  }, [
    buildBlankSnapshot,
    appendAndActivateTab,
    showApplyFeedback,
    t.docCreated,
  ]);

  const buildSnapshotFromDocument = useCallback(
    (
      d: Partial<SngtooDocument> & Record<string, unknown>,
      cur: EditorSnapshot
    ): {
      snapshot: EditorSnapshot;
      docMode: WorkspaceMode;
      modelMissingName: string | null;
    } => {
        // Resolve model by exact key first, then exact label, then substring match
        let resolvedModelKey = cur.selectedModelKey;
        let matchedModel = false;
        let modelMissingName: string | null = null;
        if (typeof d.modelKey === "string" && d.modelKey) {
          const exact = parsedCatalog.models.find((m) => m.key === d.modelKey);
          if (exact) {
            resolvedModelKey = exact.key;
            matchedModel = true;
          }
        }
        if (
          !matchedModel &&
          typeof d.modelName === "string" &&
          d.modelName.trim()
        ) {
          const hint = d.modelName.trim().toLowerCase();
          const hit =
            parsedCatalog.models.find((m) => m.label.toLowerCase() === hint) ??
            parsedCatalog.models.find((m) =>
              `${m.label} ${m.fileId} ${m.key}`.toLowerCase().includes(hint)
            );
          if (hit) {
            resolvedModelKey = hit.key;
          } else if (parsedCatalog.models.length > 0) {
            modelMissingName = d.modelName.trim();
          }
        }

        // Resolve LoRAs against local catalog paths
        const rawLoras = Array.isArray(d.loras) ? d.loras : [];
        const resolvedLoras: LoraSelection[] = rawLoras
          .filter(
            (l): l is LoraSelection =>
              isPlainObject(l) &&
              typeof l.path === "string" &&
              l.path.trim().length > 0 &&
              typeof l.multiplier === "number"
          )
          .map((l) => {
            const norm = l.path.trim().replace(/\\/g, "/").toLowerCase();
            const hit = parsedCatalog.loras.find((c) => {
              const pth = (c.path || "").replace(/\\/g, "/").toLowerCase();
              const disp = (c.display_path || "").replace(/\\/g, "/").toLowerCase();
              return (
                pth === norm ||
                disp === norm ||
                pth.endsWith(norm) ||
                disp.endsWith(norm)
              );
            });
            return {
              path: hit?.path ?? l.path.trim(),
              multiplier: l.multiplier,
              enabled: l.enabled !== false,
            };
          });

        const nextHires: HiresOptions = isPlainObject(d.hires)
          ? { ...cur.hires, ...(d.hires as Partial<HiresOptions>) }
          : {
              ...cur.hires,
              enabled:
                typeof d.hiresEnabled === "boolean"
                  ? d.hiresEnabled
                  : cur.hires.enabled,
            };

        const nextFaceFix: DetailerOptions = isPlainObject(d.faceFix)
          ? { ...cur.faceFix, ...(d.faceFix as Partial<DetailerOptions>) }
          : {
              ...cur.faceFix,
              enabled:
                typeof d.faceFixEnabled === "boolean"
                  ? d.faceFixEnabled
                  : cur.faceFix.enabled,
            };

        const nextHandFix: DetailerOptions = isPlainObject(d.handFix)
          ? { ...cur.handFix, ...(d.handFix as Partial<DetailerOptions>) }
          : {
              ...cur.handFix,
              enabled:
                typeof d.handFixEnabled === "boolean"
                  ? d.handFixEnabled
                  : cur.handFix.enabled,
            };

        const rawCircular =
          d.circularMode === "none" ||
          d.circularMode === "both" ||
          d.circularMode === "x" ||
          d.circularMode === "y"
            ? d.circularMode
            : cur.circularMode;

        const rawPrep =
          d.controlPreprocessor === "none" ||
          d.controlPreprocessor === "canny" ||
          d.controlPreprocessor === "invert_lineart" ||
          d.controlPreprocessor === "scribble" ||
          d.controlPreprocessor === "depth"
            ? (d.controlPreprocessor as ControlPreprocessor)
            : cur.controlPreprocessor;

        const rawPromptText = typeof d.prompt === "string" ? d.prompt : "";
        const rawNegativeText =
          typeof d.negativePrompt === "string"
            ? d.negativePrompt
            : cur.negativePrompt;
        const nextPositiveLayers = normalizePromptLayers(
          d.promptLayers,
          rawPromptText,
          t.promptLayersPositiveDefault,
          (n) => `${t.promptLayersNewName} ${n}`
        );
        const nextNegativeLayers = normalizePromptLayers(
          d.negativePromptLayers,
          rawNegativeText,
          t.promptLayersNegativeDefault,
          (n) => `${t.promptLayersNewName} ${n}`
        );
        const nextLayerJoiner = normalizeJoiner(d.promptLayerJoiner);

        // Loaded documents may contain fractional/out-of-range numbers
        // (hand-edited files); coerce to the integer ranges the engine
        // and UI expect instead of failing at IPC deserialization.
        const clampInt = (
          v: unknown,
          fallback: number,
          min: number,
          max: number,
        ): number =>
          typeof v === "number" && Number.isFinite(v)
            ? Math.min(max, Math.max(min, Math.round(v)))
            : fallback;
        const clampDim = (v: unknown, fallback: number): number => {
          const snapped = Math.round(clampInt(v, fallback, 256, 2048) / 64) * 64;
          return Math.min(2048, Math.max(256, snapped));
        };
        const finiteOr = (v: unknown, fallback: number): number =>
          typeof v === "number" && Number.isFinite(v) ? v : fallback;

        const nextSnap: EditorSnapshot = {
          selectedModelKey: resolvedModelKey,
          slotOverrides: isPlainObject(d.slotOverrides)
            ? Object.fromEntries(
                Object.entries(d.slotOverrides).filter(
                  (entry): entry is [string, string] => typeof entry[1] === "string"
                )
              )
            : {},
          prompt: mergePromptLayers(nextPositiveLayers, nextLayerJoiner, false),
          negativePrompt: mergePromptLayers(
            nextNegativeLayers,
            nextLayerJoiner,
            false
          ),
          positiveLayers: nextPositiveLayers,
          negativeLayers: nextNegativeLayers,
          layerJoiner: nextLayerJoiner,
          width: clampDim(d.width, cur.width),
          height: clampDim(d.height, cur.height),
          steps: clampInt(d.steps, cur.steps, 1, 100),
          cfgScale: finiteOr(d.cfgScale, cur.cfgScale),
          samplingMethod:
            typeof d.samplingMethod === "string" && d.samplingMethod
              ? d.samplingMethod
              : cur.samplingMethod,
          scheduler:
            typeof d.scheduler === "string" && d.scheduler
              ? d.scheduler
              : cur.scheduler,
          clipSkip: clampInt(d.clipSkip, cur.clipSkip, -1, 4),
          seed:
            typeof d.seed === "number" && Number.isFinite(d.seed)
              ? Math.round(d.seed)
              : -1,
          batchCount: clampInt(d.batchCount, 1, 1, 8),
          previewMode: normalizePreviewMode(d.previewMode, cur.previewMode),
          hires: nextHires,
          faceFix: nextFaceFix,
          handFix: nextHandFix,
          selectedLoras: resolvedLoras,
          vaeTiling:
            typeof d.vaeTiling === "boolean" ? d.vaeTiling : cur.vaeTiling,
          circularMode: rawCircular,
          strength: finiteOr(d.img2imgStrength, cur.strength),
          useInitImage:
            typeof d.useInitImage === "boolean"
              ? d.useInitImage
              : cur.useInitImage,
          controlEnabled:
            typeof d.controlEnabled === "boolean"
              ? d.controlEnabled
              : cur.controlEnabled,
          controlNetId:
            typeof d.controlNetId === "string" && d.controlNetId
              ? d.controlNetId
              : cur.controlNetId,
          controlType:
            typeof d.controlType === "string" && d.controlType
              ? d.controlType
              : cur.controlType,
          controlStrength: finiteOr(d.controlStrength, cur.controlStrength),
          controlPreprocessor: rawPrep,
          cannyLow: clampInt(d.cannyLow, cur.cannyLow, 0, 255),
          cannyHigh: clampInt(d.cannyHigh, cur.cannyHigh, 0, 255),
          inpaintStrength: finiteOr(d.inpaintStrength, cur.inpaintStrength),
          inpaintInvertMask:
            typeof d.inpaintInvertMask === "boolean"
              ? d.inpaintInvertMask
              : cur.inpaintInvertMask,
          inpaintMaskFeather: finiteOr(
            d.inpaintMaskFeather,
            cur.inpaintMaskFeather,
          ),
        };

        let docMode: WorkspaceMode = modeRef.current;
        if (
          d.mode === "create" ||
          d.mode === "img2img" ||
          d.mode === "inpaint" ||
          d.mode === "refine"
        ) {
          docMode = d.mode;
        } else if (docMode === "gallery") {
          docMode = "create";
        }

        return {
          snapshot: nextSnap,
          docMode,
          modelMissingName,
        };
      },
    [parsedCatalog.models, parsedCatalog.loras, t]
  );

  const openSngtooDocument = useCallback(
    (loaded: {
      path: string | null;
      fileName: string;
      data: Partial<SngtooDocument> & Record<string, unknown>;
    }) => {
      if (loaded.path) {
        const norm = normalizeFilePath(loaded.path);
        const existing = tabsRef.current.find(
          (tab) => tab.path && normalizeFilePath(tab.path) === norm
        );
        if (existing) {
          switchToTab(existing.id);
          return;
        }
      }
      const { snapshot, docMode, modelMissingName } =
        buildSnapshotFromDocument(loaded.data, latestSnapshotRef.current);
      const history = makeTabHistory(snapshot);
      const tab = createDocumentTab({
        path: loaded.path,
        fileName: loaded.fileName,
        history,
        savedKey: history.presentKey,
        currentKey: history.presentKey,
        mode: docMode,
        createTab: "prompt",
      });
      const onlyTab = tabsRef.current.length === 1 ? tabsRef.current[0] : null;
      const onlyHistory = onlyTab?.history ?? null;
      if (onlyTab) captureTabUi(onlyTab);
      if (
        onlyTab &&
        onlyHistory &&
        !onlyTab.path &&
        onlyTab.savedKey === onlyTab.currentKey &&
        onlyTab.currentKey === onlyHistory.presentKey &&
        onlyTab.currentKey === latestSnapshotKeyRef.current &&
        onlyHistory.past.length === 0 &&
        onlyHistory.future.length === 0 &&
        onlyTab.mode === "create" &&
        onlyTab.createTab === "prompt" &&
        JSON.stringify(onlyTab.attachments) ===
          JSON.stringify(createDefaultAttachments())
      ) {
        // Reuse a pristine untitled tab instead of leaving it beside the file.
        tabsRef.current = [];
      }
      appendAndActivateTab(tab);
      if (loaded.path) pushRecentFile(loaded.path);

      if (modelMissingName) {
        showApplyFeedback(
          t.applyModelMissing.replace("{model}", modelMissingName),
          true
        );
      } else {
        showApplyFeedback(t.docOpened.replace("{name}", loaded.fileName));
      }
    },
    [
      appendAndActivateTab,
      buildSnapshotFromDocument,
      captureTabUi,
      pushRecentFile,
      showApplyFeedback,
      switchToTab,
      t.applyModelMissing,
      t.docOpened,
    ]
  );

  const openSngtooFromPath = useCallback(
    async (path: string) => {
      try {
        setOpenMenu(null);
        const norm = normalizeFilePath(path);
        const existing = tabsRef.current.find(
          (tab) => tab.path && normalizeFilePath(tab.path) === norm
        );
        if (existing) {
          switchToTab(existing.id);
          return;
        }
        const loaded = await api.readSngtooFile(path);
        openSngtooDocument({
          path: loaded.path,
          fileName: loaded.fileName,
          data: loaded.data,
        });
      } catch (e) {
        pushError(String(e));
      }
    },
    [openSngtooDocument, switchToTab]
  );

  const handleOpenDocument = useCallback(async () => {
    if (docDialogOpenRef.current) return;
    setOpenMenu(null);
    docDialogOpenRef.current = true;
    try {
      const active = getActiveTab();
      const defaultDir = active?.path
        ? parentDirFromPath(active.path)
        : config?.outputDir ?? null;
      const picked = await api.pickSngtooOpenPath(defaultDir);
      if (!picked) return;
      await openSngtooFromPath(picked);
    } catch (e) {
      pushError(String(e));
    } finally {
      docDialogOpenRef.current = false;
    }
  }, [config?.outputDir, getActiveTab, openSngtooFromPath]);

  const saveDocumentTab = useCallback(
    async (tabId: string, saveAs = false): Promise<boolean> => {
      const tab = tabsRef.current.find((item) => item.id === tabId);
      if (!tab) return false;
      if (savingDocRef.current || docDialogOpenRef.current) return false;
      setOpenMenu(null);
      docDialogOpenRef.current = true;
      savingDocRef.current = true;
      setSavingDoc(true);
      try {
        let targetPath = saveAs ? null : tab.path;
        if (!targetPath) {
          const defaultDir = tab.path
            ? parentDirFromPath(tab.path)
            : config?.outputDir ?? null;
          const defaultName = tab.fileName ?? "Untitled.sngtoo";
          targetPath = await api.pickSngtooSavePath(defaultName, defaultDir);
          if (!targetPath) return false;
        }
        const wasActive = tab.id === activeTabIdRef.current;
        const snap = wasActive
          ? latestSnapshotRef.current
          : tab.history?.present ?? latestSnapshotRef.current;
        const savedKey = wasActive
          ? latestSnapshotKeyRef.current
          : tab.history?.presentKey ?? JSON.stringify(snap);
        const tabMode = wasActive ? modeRef.current : tab.mode;
        const payload = buildSngtooDocument(snap, tabMode);
        const saved = await api.writeSngtooFile(targetPath, payload);
        tab.path = saved.path;
        tab.fileName = saved.fileName;
        tab.savedKey = savedKey;
        const stillActive = tab.id === activeTabIdRef.current;
        if (stillActive) {
          tab.currentKey = latestSnapshotKeyRef.current;
          syncHistoryFlags(latestSnapshotKeyRef.current);
        } else {
          tab.currentKey = tab.history?.presentKey ?? savedKey;
          syncHistoryFlags();
        }
        pushRecentFile(saved.path);
        showApplyFeedback(t.docSaved.replace("{name}", saved.fileName));
        return true;
      } catch (e) {
        pushError(String(e));
        return false;
      } finally {
        docDialogOpenRef.current = false;
        savingDocRef.current = false;
        setSavingDoc(false);
      }
    },
    [
      buildSngtooDocument,
      config?.outputDir,
      pushRecentFile,
      showApplyFeedback,
      syncHistoryFlags,
      t.docSaved,
    ]
  );

  const handleSaveDocument = useCallback(
    (saveAs = false) => saveDocumentTab(activeTabIdRef.current, saveAs),
    [saveDocumentTab]
  );

  const closeTabNow = useCallback(
    (tabId: string) => {
      const list = tabsRef.current;
      const idx = list.findIndex((tab) => tab.id === tabId);
      if (idx < 0) return;
      const tab = list[idx];
      const activeId = activeTabIdRef.current;
      const isActive = tab.id === activeId;
      if (isActive && historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = null;
      }
      const currentKey = isActive
        ? latestSnapshotKeyRef.current
        : tab.currentKey ?? tab.history?.presentKey ?? null;
      const dirty = tab.savedKey !== null && currentKey !== tab.savedKey;
      const draftSnapshot = isActive
        ? latestSnapshotRef.current
        : tab.history?.present ?? null;
      const closed: ClosedTabEntry = {
        path: tab.path,
        fileName: tab.fileName,
        mode: isActive ? modeRef.current : tab.mode,
        createTab: isActive ? createTabRef.current : tab.createTab,
        dirty,
        draft:
          (!tab.path || dirty) && draftSnapshot
            ? cloneSnapshot(draftSnapshot)
            : undefined,
        attachments: toPersistedAttachments(
          isActive ? attachmentsRef.current : tab.attachments,
        ),
      };
      closedTabsRef.current = [...closedTabsRef.current, closed].slice(
        -MAX_CLOSED_TABS
      );
      const remaining = list.filter((item) => item.id !== tabId);
      if (remaining.length === 0) {
        const history = makeTabHistory(buildBlankSnapshot());
        const fresh = createDocumentTab({
          mode: "create",
          createTab: "prompt",
          history,
          savedKey: history.presentKey,
          currentKey: history.presentKey,
        });
        tabsRef.current = [fresh];
        activeTabIdRef.current = fresh.id;
        setActiveTabId(fresh.id);
        loadTabIntoEditor(fresh);
        return;
      }
      tabsRef.current = remaining;
      if (isActive) {
        const nextTab = remaining[Math.min(idx, remaining.length - 1)];
        activeTabIdRef.current = nextTab.id;
        setActiveTabId(nextTab.id);
        loadTabIntoEditor(nextTab);
      } else {
        syncHistoryFlags();
      }
    },
    [
      buildBlankSnapshot,
      loadTabIntoEditor,
      syncHistoryFlags,
    ]
  );

  const requestCloseTab = useCallback(
    (tabId: string) => {
      setOpenMenu(null);
      const tab = tabsRef.current.find((item) => item.id === tabId);
      if (!tab) return;
      const isActive = tab.id === activeTabIdRef.current;
      const key = isActive
        ? latestSnapshotKeyRef.current
        : tab.currentKey ?? tab.history?.presentKey ?? null;
      const dirty = tab.savedKey !== null && key !== tab.savedKey;
      if (dirty) {
        setCloseConfirmTabId(tabId);
        return;
      }
      closeTabNow(tabId);
    },
    [closeTabNow]
  );

  const reopenClosedTab = useCallback(async () => {
    const entry = closedTabsRef.current[closedTabsRef.current.length - 1];
    if (!entry) return;
    closedTabsRef.current = closedTabsRef.current.slice(0, -1);
    setOpenMenu(null);
    try {
      if (entry.path) {
        const norm = normalizeFilePath(entry.path);
        const existing = tabsRef.current.find(
          (tab) => tab.path && normalizeFilePath(tab.path) === norm
        );
        if (existing) {
          switchToTab(existing.id);
          return;
        }
      }
      if (entry.draft) {
        const history = makeTabHistory(entry.draft);
        const tab = createDocumentTab({
          path: entry.path,
          fileName:
            entry.fileName ??
            (entry.path ? fileNameFromPath(entry.path) : null),
          history,
          savedKey: entry.dirty ? RESTORED_DIRTY_KEY : history.presentKey,
          currentKey: history.presentKey,
          mode: entry.mode,
          createTab: entry.createTab,
          attachments: fromPersistedAttachments(entry.attachments),
        });
        appendAndActivateTab(tab);
      } else if (entry.path) {
        const loaded = await api.readSngtooFile(entry.path);
        const { snapshot, docMode, modelMissingName } =
          buildSnapshotFromDocument(loaded.data, latestSnapshotRef.current);
        const history = makeTabHistory(snapshot);
        const tab = createDocumentTab({
          path: loaded.path,
          fileName: loaded.fileName,
          history,
          savedKey: history.presentKey,
          currentKey: history.presentKey,
          mode: docMode,
          createTab: entry.createTab,
          attachments: fromPersistedAttachments(entry.attachments),
        });
        appendAndActivateTab(tab);
        if (modelMissingName) {
          showApplyFeedback(
            t.applyModelMissing.replace("{model}", modelMissingName),
            true
          );
        }
      }
    } catch (e) {
      closedTabsRef.current = [...closedTabsRef.current, entry].slice(
        -MAX_CLOSED_TABS
      );
      pushError(String(e));
    }
  }, [
    appendAndActivateTab,
    buildSnapshotFromDocument,
    showApplyFeedback,
    switchToTab,
    t.applyModelMissing,
  ]);

  const restoreSession = useCallback(
    async (session: PersistedSession) => {
      const fallback = latestSnapshotRef.current;
      const restored: { tab: DocumentTab; index: number }[] = [];
      const restoredPaths = new Set<string>();
      let missingModelName: string | null = null;
      const pushRestored = (index: number, tab: DocumentTab) => {
        if (tab.path) {
          const norm = normalizeFilePath(tab.path);
          if (restoredPaths.has(norm)) return;
          restoredPaths.add(norm);
        }
        restored.push({ index, tab });
      };
      for (let i = 0; i < session.tabs.length; i++) {
        const entry = session.tabs[i];
        const entryMode = isWorkspaceMode(entry.mode) ? entry.mode : "create";
        const entryCreateTab = isCreateTab(entry.createTab)
          ? entry.createTab
          : "prompt";
        if (entry.draft) {
          const raw = entry.draft as unknown as Record<string, unknown>;
          const docLike: Record<string, unknown> = {
            ...raw,
            modelKey: raw.selectedModelKey,
            modelName:
              typeof raw.selectedModelKey === "string"
                ? raw.selectedModelKey
                : undefined,
            loras: raw.selectedLoras,
            img2imgStrength: raw.strength,
            promptLayers: raw.positiveLayers,
            negativePromptLayers: raw.negativeLayers,
            promptLayerJoiner: raw.layerJoiner,
          };
          const { snapshot, modelMissingName } = buildSnapshotFromDocument(
            docLike as Partial<SngtooDocument> & Record<string, unknown>,
            fallback
          );
          if (!missingModelName && modelMissingName) {
            missingModelName = modelMissingName;
          }
          const history = makeTabHistory(snapshot);
          const savedKey = entry.dirty ? RESTORED_DIRTY_KEY : history.presentKey;
          pushRestored(
            i,
            createDocumentTab({
              path: entry.path ?? null,
              fileName:
                entry.fileName ??
                (entry.path ? fileNameFromPath(entry.path) : null),
              history,
              savedKey,
              currentKey: history.presentKey,
              mode: entryMode,
              createTab: entryCreateTab,
              attachments: fromPersistedAttachments(entry.attachments),
            })
          );
        } else if (entry.path) {
          try {
            const loaded = await api.readSngtooFile(entry.path);
            const { snapshot, modelMissingName } = buildSnapshotFromDocument(
              loaded.data,
              fallback
            );
            if (!missingModelName && modelMissingName) {
              missingModelName = modelMissingName;
            }
            const history = makeTabHistory(snapshot);
            pushRestored(
              i,
              createDocumentTab({
                path: loaded.path,
                fileName: loaded.fileName,
                history,
                savedKey: history.presentKey,
                currentKey: history.presentKey,
                mode: entryMode,
                createTab: entryCreateTab,
                attachments: fromPersistedAttachments(entry.attachments),
              })
            );
          } catch {
            // Missing or unreadable file: skip this tab on restore.
          }
        }
      }
      if (restored.length === 0) return;
      const activeNow = getActiveTab();
      // The untouched boot tab can look "edited" here: catalog defaults are
      // applied before the debounced history commit rebases savedKey, so
      // compare against history.presentKey and ignore the boot-settle window
      // (bootBaselinePendingRef) — otherwise restore appends restored tabs
      // after the initial untitled tab instead of replacing it.
      // Boot defaults arrive in several waves and only the first is absorbed
      // by bootBaselinePendingRef; later waves look like user edits (dirty +
      // history past), which made restore keep the boot tab active and
      // persist that wrong state. A lone initial-tab at first restore is
      // pristine by definition, so always replace it.
      const isLoneBootTab =
        tabsRef.current.length === 1 &&
        tabsRef.current[0]?.id === initialTabRef.current?.id;
      const hasActiveEdits =
        !isLoneBootTab &&
        (tabsRef.current.length > 1 ||
        (activeNow
          ? activeNow.path !== null ||
            Boolean(
              activeNow.history &&
                (activeNow.history.past.length > 0 ||
                  activeNow.history.future.length > 0 ||
                  (!bootBaselinePendingRef.current &&
                    latestSnapshotKeyRef.current !==
                      activeNow.history.presentKey))
            )
          : false));
      const chosen =
        restored.find((entry) => entry.index === session.activeIndex) ??
        restored[0];
      if (!hasActiveEdits) {
        bootBaselinePendingRef.current = false;
        tabsRef.current = restored.map((entry) => entry.tab);
        activeTabIdRef.current = chosen.tab.id;
        setActiveTabId(chosen.tab.id);
        loadTabIntoEditor(chosen.tab);
      } else {
        bootBaselinePendingRef.current = false;
        const existingPaths = new Set(
          tabsRef.current
            .filter((tab) => tab.path !== null)
            .map((tab) => normalizeFilePath(tab.path as string))
        );
        const additions = restored.filter((entry) => {
          if (!entry.tab.path) return true;
          const norm = normalizeFilePath(entry.tab.path);
          if (existingPaths.has(norm)) return false;
          existingPaths.add(norm);
          return true;
        });
        if (additions.length > 0) {
          tabsRef.current = [
            ...tabsRef.current,
            ...additions.map((entry) => entry.tab),
          ];
        }
        syncHistoryFlags();
      }
      if (missingModelName) {
        showApplyFeedback(
          t.applyModelMissing.replace("{model}", missingModelName),
          true
        );
      }
    },
    [
      buildSnapshotFromDocument,
      getActiveTab,
      loadTabIntoEditor,
      showApplyFeedback,
      syncHistoryFlags,
      t.applyModelMissing,
    ]
  );

  useEffect(() => {
    let alive = true;
    api
      .readSession()
      .then(async (raw) => {
        if (!alive) return;
        let parsed = parsePersistedSession(raw);
        // One-time migration/cleanup of the legacy localStorage session.
        try {
          const legacy = localStorage.getItem("sngtoo.session");
          if (legacy !== null) {
            localStorage.removeItem("sngtoo.session");
            if (!parsed) {
              parsed = parsePersistedSession(JSON.parse(legacy));
              if (parsed) await api.writeSession(parsed);
            }
          }
        } catch {
          // ignore malformed legacy session
        }
        if (alive) pendingSessionRef.current = parsed;
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setSessionLoadDone(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (
      !catalog ||
      !configLoadDone ||
      !sessionLoadDone ||
      sessionRestoreStartedRef.current
    ) {
      return;
    }
    sessionRestoreStartedRef.current = true;
    const pending = pendingSessionRef.current;
    pendingSessionRef.current = null;
    const shouldRestore = config?.restoreSessionOnLaunch !== false;
    sessionPersistBlockedRef.current = !shouldRestore;
    void (async () => {
      try {
        if (shouldRestore && pending) await restoreSession(pending);
      } finally {
        setSessionRestoreDone(true);
      }
    })();
  }, [catalog, configLoadDone, sessionLoadDone, config, restoreSession]);

  const buildPersistedSession = useCallback((): PersistedSession => {
    const activeId = activeTabIdRef.current;
    const persistedTabs: PersistedSessionTab[] = tabsRef.current.map((tab) => {
      const isActive = tab.id === activeId;
      const currentKey = isActive
        ? latestSnapshotKeyRef.current
        : tab.currentKey ?? tab.history?.presentKey ?? null;
      const dirty = tab.savedKey !== null && currentKey !== tab.savedKey;
      const snapshot = isActive
        ? latestSnapshotRef.current
        : tab.history?.present ?? null;
      const needsDraft = !tab.path || dirty;
      return {
        path: tab.path,
        fileName: tab.fileName,
        mode: isActive ? modeRef.current : tab.mode,
        createTab: isActive ? createTabRef.current : tab.createTab,
        dirty,
        ...(needsDraft && snapshot ? { draft: cloneSnapshot(snapshot) } : {}),
        attachments: toPersistedAttachments(
          isActive ? attachmentsRef.current : tab.attachments,
        ),
      };
    });
    return {
      version: 1,
      tabs: persistedTabs,
      activeIndex: Math.max(
        0,
        tabsRef.current.findIndex((tab) => tab.id === activeId)
      ),
    };
  }, []);

  const persistSession = useCallback(() => {
    if (sessionPersistBlockedRef.current) return;
    void api.writeSession(buildPersistedSession()).catch(() => {});
  }, [buildPersistedSession]);

  useEffect(() => {
    if (!sessionRestoreDone) return;
    const timer = window.setTimeout(() => persistSession(), 300);
    return () => window.clearTimeout(timer);
  }, [
    sessionRestoreDone,
    currentSnapshotKey,
    activeTabId,
    tabs,
    mode,
    createTab,
    persistSession,
    // Attachment-only edits (no snapshot change) must also persist.
    draftSourceMode,
    uploadedDraftUrl,
    draftCanvasDataUrl,
    sketchDataUrl,
    controlUseSeparate,
    separateControlUrl,
    processedControlUrl,
    refImages,
    inpaintBaseSrc,
    inpaintBaseDataUrl,
    inpaintMaskDataUrl,
    inpaintPadding,
    inpaintHasExpansion,
    inpaintExportDims,
  ]);

  const getUnsavedTabIds = useCallback((): string[] => {
    const activeId = activeTabIdRef.current;
    return tabsRef.current
      .filter((tab) => {
        if (tab.savedKey === null) return false;
        const key =
          tab.id === activeId
            ? latestSnapshotKeyRef.current
            : (tab.currentKey ?? tab.history?.presentKey ?? null);
        return key !== null && key !== tab.savedKey;
      })
      .map((tab) => tab.id);
  }, []);

  // Dialog buttons destroy the window directly (bypassing close-requested),
  // so they must flush the session file themselves first.
  const quitAfterWritingSession = useCallback(async () => {
    try {
      if (sessionRestoreDoneRef.current && !sessionPersistBlockedRef.current) {
        await api.writeSession(buildPersistedSession());
      }
    } catch {
      // ignore save errors on close
    }
    closeWindowConfirmedRef.current = true;
    await getCurrentWindow().destroy();
  }, [buildPersistedSession]);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    let disposed = false;
    let closing = false;
    win
      .onCloseRequested(async (event) => {
        event.preventDefault();
        if (closing) return;
        if (
          !closeWindowConfirmedRef.current &&
          getUnsavedTabIds().length > 0
        ) {
          setCloseWindowConfirm(true);
          return;
        }
        closing = true;
        try {
          if (sessionRestoreDoneRef.current && !sessionPersistBlockedRef.current) {
            await api.writeSession(buildPersistedSession());
          }
        } catch {
          // ignore save errors on close
        }
        if (!disposed) await win.destroy();
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [buildPersistedSession, getUnsavedTabIds]);

  // Open .sngtoo files passed via OS launch argument or a second instance
  useEffect(() => {
    if (!catalog || !sessionRestoreDone || pendingLaunchFiles.length === 0) return;
    const [launchPath, ...rest] = pendingLaunchFiles;
    setPendingLaunchFiles(rest);
    void openSngtooFromPath(launchPath);
  }, [
    catalog,
    sessionRestoreDone,
    pendingLaunchFiles,
    openSngtooFromPath,
  ]);

  // Open a dropped .sngtoo document after catalog and session restore are ready
  useEffect(() => {
    if (!catalog || !sessionRestoreDone || !pendingDroppedDocument) return;
    const pending = pendingDroppedDocument;
    setPendingDroppedDocument(null);
    openSngtooDocument({
      path: null,
      fileName: pending.fileName,
      data: pending.data,
    });
  }, [
    catalog,
    sessionRestoreDone,
    pendingDroppedDocument,
    openSngtooDocument,
  ]);

  // A second app launch forwards its .sngtoo argument to this instance.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const drainPending = (fallbackPath?: string) => {
      api
        .takePendingOpenFiles()
        .then((paths) => {
          if (disposed) return;
          const next = paths.length > 0 ? paths : fallbackPath ? [fallbackPath] : [];
          if (next.length > 0) enqueuePendingLaunchFiles(next);
        })
        .catch(() => {
          if (!disposed && fallbackPath) enqueuePendingLaunchFiles([fallbackPath]);
        });
    };
    listen<string>("open-sngtoo-file", (event) => {
      drainPending(
        typeof event.payload === "string" && event.payload
          ? event.payload
          : undefined
      );
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
        drainPending();
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enqueuePendingLaunchFiles]);

  // Open a .sngtoo file dropped onto the window from Windows Explorer.
  // HTML5 drag and drop is enabled via dragDropEnabled: false in tauri.conf.json,
  // so dropped files arrive as standard File objects without filesystem paths.
  useEffect(() => {
    const openDroppedSngtoo = async (file: File) => {
      try {
        const raw = await file.text();
        const trimmed = raw.replace(/^\uFEFF/, "");
        let data: unknown;
        try {
          data = JSON.parse(trimmed);
        } catch (e) {
          throw new Error(
            `Invalid .sngtoo file (${file.name}): ${
              e instanceof Error ? e.message : String(e)
            }`
          );
        }
        if (!isPlainObject(data)) {
          throw new Error("Invalid .sngtoo file: root must be a JSON object");
        }
        setPendingDroppedDocument({
          fileName: file.name || "Untitled.sngtoo",
          data: data as Partial<SngtooDocument> & Record<string, unknown>,
        });
      } catch (e) {
        pushError(String(e));
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent) => {
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      const sngtoo = Array.from(files).find((f) =>
        f.name.toLowerCase().endsWith(".sngtoo")
      );
      if (sngtoo) void openDroppedSngtoo(sngtoo);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      const key = e.key.toLowerCase();
      const modalOpen =
        showSettings ||
        showMcp ||
        showUpdateModal ||
        lightboxOpen ||
        Boolean(promptViewerItem) ||
        Boolean(closeConfirmTabId) ||
        closeWindowConfirm;

      if (mod && e.key === "Enter") {
        if (modalOpen) return;
        e.preventDefault();
        if (mode === "create" || mode === "img2img" || mode === "inpaint") {
          handleGenerate();
        }
      } else if (mod && key === "s") {
        if (modalOpen) return;
        e.preventDefault();
        void handleSaveDocument(e.shiftKey);
      } else if (mod && key === "o") {
        if (modalOpen) return;
        e.preventDefault();
        void handleOpenDocument();
      } else if (mod && key === "n") {
        if (modalOpen) return;
        e.preventDefault();
        handleNewDocument();
      } else if (mod && key === "w") {
        if (modalOpen) return;
        e.preventDefault();
        requestCloseTab(activeTabIdRef.current);
      } else if (mod && key === "tab") {
        if (modalOpen) return;
        e.preventDefault();
        cycleTab(e.shiftKey ? -1 : 1);
      } else if (mod && key === "t" && e.shiftKey) {
        if (modalOpen) return;
        e.preventDefault();
        void reopenClosedTab();
      } else if (mod && key === "z" && !e.shiftKey) {
        if (modalOpen || e.defaultPrevented) return;
        const target = e.target as HTMLElement | null;
        const isPromptField =
          target === promptTextareaRef.current ||
          target === negativeTextareaRef.current;
        const inOtherField =
          !isPromptField &&
          (target?.tagName === "INPUT" ||
            target?.tagName === "TEXTAREA" ||
            target?.tagName === "SELECT" ||
            target?.isContentEditable);
        if (inOtherField) return;
        e.preventDefault();
        handleUndo();
      } else if (mod && (key === "y" || (key === "z" && e.shiftKey))) {
        if (modalOpen || e.defaultPrevented) return;
        const target = e.target as HTMLElement | null;
        const isPromptField =
          target === promptTextareaRef.current ||
          target === negativeTextareaRef.current;
        const inOtherField =
          !isPromptField &&
          (target?.tagName === "INPUT" ||
            target?.tagName === "TEXTAREA" ||
            target?.tagName === "SELECT" ||
            target?.isContentEditable);
        if (inOtherField) return;
        e.preventDefault();
        handleRedo();
      } else if (e.key === "Escape") {
        if (closeWindowConfirm) {
          if (!savingDocRef.current) setCloseWindowConfirm(false);
          return;
        }
        if (closeConfirmTabId) {
          if (!savingDocRef.current) setCloseConfirmTabId(null);
          return;
        }
        if (promptViewerItem) {
          setPromptViewerItem(null);
          return;
        }
        const hadPopover =
          showComponents ||
          showMcp ||
          showPromptHelp ||
          openMenu !== null ||
          contextMenu !== null;
        setShowComponents(false);
        setShowMcp(false);
        setShowPromptHelp(false);
        setOpenMenu(null);
        setContextMenu(null);

        const target = e.target as HTMLElement | null;
        const inField =
          target?.tagName === "INPUT" ||
          target?.tagName === "TEXTAREA" ||
          target?.tagName === "SELECT" ||
          target?.isContentEditable;
        if (
          !hadPopover &&
          !lightboxOpen &&
          !showSettings &&
          !showUpdateModal &&
          !inField &&
          !isBusy &&
          (activeItem || previewB64) &&
          mode !== "gallery"
        ) {
          setActiveItem(null);
          setPreviewB64(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleGenerate,
    handleSaveDocument,
    handleOpenDocument,
    handleNewDocument,
    handleUndo,
    handleRedo,
    requestCloseTab,
    cycleTab,
    reopenClosedTab,
    mode,
    activeItem,
    previewB64,
    isBusy,
    lightboxOpen,
    showSettings,
    showUpdateModal,
    closeConfirmTabId,
    closeWindowConfirm,
    showComponents,
    showMcp,
    showPromptHelp,
    promptViewerItem,
    openMenu,
    contextMenu,
  ]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        menuBarRef.current &&
        !menuBarRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [openMenu]);

  useEffect(() => {
    if (!showPromptHelp) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        promptHelpRef.current &&
        !promptHelpRef.current.contains(e.target as Node)
      ) {
        setShowPromptHelp(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [showPromptHelp]);

  useEffect(() => {
    if (!activeItem && lightboxOpen) {
      setLightboxOpen(false);
    }
  }, [activeItem, lightboxOpen]);

  // Helpers
  const openInInpaint = async (item: GalleryItem) => {
    try {
      const url = convertFileSrc(item.filePath);
      const blob = await fetch(url).then((r) => r.blob());
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          setInpaintBaseSrc(url);
          setInpaintBaseDataUrl(reader.result);
          setInpaintMaskDataUrl(null);
          setInpaintStrokesCanvas(null);
          setInpaintPadding({ top: 0, bottom: 0, left: 0, right: 0 });
          setInpaintHasExpansion(false);
          setInpaintExportDims(null);
          if (item.meta) {
            setWidth(item.meta.width);
            setHeight(item.meta.height);
            if (!finalPrompt.trim()) {
              setPositiveLayers(
                normalizePromptLayers(
                  item.meta.promptLayers,
                  item.meta.prompt,
                  t.promptLayersPositiveDefault,
                  (n) => `${t.promptLayersNewName} ${n}`
                )
              );
            }
          }
          setMode("inpaint");
        }
      };
      reader.readAsDataURL(blob);
    } catch (e) {
      pushError(String(e));
    }
  };

  const sendToImg2Img = async (item: GalleryItem) => {
    try {
      const url = convertFileSrc(item.filePath);
      const blob = await fetch(url).then((r) => r.blob());
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          setUploadedDraftUrl(reader.result);
          setDraftCanvasDataUrl(reader.result);
          setDraftSourceMode("image");
          setUseInitImage(true);
          setMode("img2img");
          setCreateTab("prompt");
        }
      };
      reader.readAsDataURL(blob);
    } catch (e) {
      pushError(String(e));
    }
  };

  const openImageInNewTab = (item: GalleryItem) => {
    const m = item.meta;
    if (!m) return;
    const cur = latestSnapshotRef.current;

    const primaryId = m.modelSlots?.diffusion_model ?? m.modelSlots?.model;
    const found =
      (primaryId
        ? parsedCatalog.models.find((x) => x.fileId === primaryId)
        : undefined) ??
      (m.modelLabel
        ? parsedCatalog.models.find(
            (x) =>
              x.label.toLowerCase() === m.modelLabel.toLowerCase() &&
              (!m.recipe || x.recipeId === m.recipe)
          ) ??
          parsedCatalog.models.find(
            (x) => x.label.toLowerCase() === m.modelLabel.toLowerCase()
          )
        : undefined);
    const slotOverrides: Record<string, string> = {};
    if (found) {
      const allowedSlots = new Set<string>([
        found.primarySlot,
        ...found.componentSlotIds.filter((s) => s !== "tae"),
      ]);
      for (const [k, v] of Object.entries(m.modelSlots ?? {})) {
        if (allowedSlots.has(k) && v) {
          slotOverrides[k] = v;
        }
      }
    }

    // Restore pre-Hires base dimensions when recorded so enabling Hires does not double-scale.
    let width = m.width;
    let height = m.height;
    if (m.baseWidth && m.baseHeight) {
      width = m.baseWidth;
      height = m.baseHeight;
    } else if (m.hires?.enabled && m.hires.scale > 1) {
      width = Math.max(256, Math.round(m.width / m.hires.scale / 64) * 64);
      height = Math.max(256, Math.round(m.height / m.hires.scale / 64) * 64);
    }

    const docLike: Record<string, unknown> = {
      mode: "create",
      modelKey: found?.key,
      modelName: m.modelLabel,
      slotOverrides,
      prompt: m.prompt ?? "",
      negativePrompt: m.negativePrompt ?? "",
      promptLayers: m.promptLayers,
      negativePromptLayers: m.negativePromptLayers,
      promptLayerJoiner: m.promptLayerJoiner,
      width,
      height,
      steps: m.steps,
      cfgScale: m.cfgScale,
      samplingMethod: m.samplingMethod,
      scheduler: m.scheduler,
      clipSkip: m.clipSkip,
      seed: m.seed,
      batchCount: m.batchCount,
      hires: m.hires ?? undefined,
      hiresEnabled: m.hiresEnabled,
      faceFix: m.faceFix ?? undefined,
      faceFixEnabled: (m.facesFixed ?? 0) > 0,
      handFix: m.handFix ?? undefined,
      handFixEnabled: (m.handsFixed ?? 0) > 0,
      loras: m.loras ?? [],
      vaeTiling: m.vaeTiling,
      circularMode: m.circularMode,
      img2imgStrength: m.strength,
    };
    const { snapshot, docMode, modelMissingName } = buildSnapshotFromDocument(
      docLike as Partial<SngtooDocument> & Record<string, unknown>,
      cur
    );
    const history = makeTabHistory(snapshot);
    const tab = createDocumentTab({
      history,
      savedKey: RESTORED_DIRTY_KEY,
      currentKey: history.presentKey,
      mode: docMode,
      createTab: "prompt",
    });
    setPreviewB64(null);
    setActiveItem(item);
    appendAndActivateTab(tab);
    if (modelMissingName) {
      showApplyFeedback(
        t.applyModelMissing.replace("{model}", modelMissingName),
        true
      );
    } else {
      showApplyFeedback(t.openedInNewTab);
    }
  };

  const handleDelete = async (item: GalleryItem) => {
    try {
      await api.deleteGalleryItem(item.filePath);
      setGallery((prev) => prev.filter((x) => x.id !== item.id));
      setActiveItem((cur) => (cur?.id === item.id ? null : cur));
    } catch (e) {
      pushError(String(e));
    }
  };

  const filteredGallery = useMemo(() => {
    const q = gallerySearch.trim().toLowerCase();
    if (!q) return gallery;
    return gallery.filter((g) => {
      const hay = `${g.fileName} ${g.meta?.prompt ?? ""} ${g.meta?.modelLabel ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [gallery, gallerySearch]);

  const groupedModels = useMemo(() => {
    const anima = parsedCatalog.models.filter((m) => m.family === "anima");
    const sdxl = parsedCatalog.models.filter((m) => m.family === "sdxl");
    const flux = parsedCatalog.models.filter((m) => m.family === "flux");
    const sd3 = parsedCatalog.models.filter((m) => m.family === "sd3");
    const qwen = parsedCatalog.models.filter((m) => m.family === "qwen");
    const sd1 = parsedCatalog.models.filter((m) => m.family === "sd1");
    const other = parsedCatalog.models.filter(
      (m) =>
        !["anima", "sdxl", "flux", "sd3", "qwen", "sd1"].includes(m.family)
    );
    return { anima, sdxl, flux, sd3, qwen, sd1, other };
  }, [parsedCatalog.models]);

  const activeEnhanceCount =
    (hires.enabled ? 1 : 0) + (faceFix.enabled ? 1 : 0) + (handFix.enabled ? 1 : 0);

  useEffect(() => {
    if (serverStatus.state !== "ready") {
      if (serverStatus.state !== "starting") {
        setLoadedModelStatus(null);
      }
      return;
    }
    void refreshModelStatus();
  }, [
    serverStatus.state,
    activeJobId,
    postProcessStage,
    refineBusy,
    mcpRunning,
    refreshModelStatus,
  ]);

  const loadedModelLabel = useMemo(() => {
    if (!loadedModelStatus || loadedModelStatus.state === "empty") return null;
    const slots = loadedModelStatus.models ?? {};
    const primary = slots.diffusion_model || slots.model;
    if (!primary) return null;
    const hit = parsedCatalog.models.find((m) => m.fileId === primary);
    if (hit) return hit.label;
    const tail = primary.replace(/\\/g, "/").split("/").pop() ?? primary;
    return tail.replace(/\.(safetensors|gguf|ckpt)$/i, "");
  }, [loadedModelStatus, parsedCatalog.models]);

  const handleRestartServer = useCallback(async () => {
    if (restartingServer || isBusy || serverStatus.state === "starting") return;
    setRestartingServer(true);
    try {
      const st = await api.restartServer();
      setServerStatus(st);
      if (st.state === "ready") await loadCatalogAndGallery();
    } catch (e) {
      try {
        setServerStatus(await api.getServerStatus());
      } catch {
        // ignore status refresh errors
      }
      pushError(String(e));
    } finally {
      setRestartingServer(false);
    }
  }, [restartingServer, isBusy, serverStatus.state, loadCatalogAndGallery]);

  const handleUnloadModel = useCallback(async () => {
    if (unloadingModel || isBusy || serverStatus.state !== "ready") return;
    setUnloadingModel(true);
    try {
      const st = await api.unloadModel();
      setServerStatus(st);
      setLoadedModelStatus({ state: "empty", models: {}, recipe: null });
      showApplyFeedback(t.modelUnloaded);
    } catch (e) {
      pushError(String(e));
    } finally {
      setUnloadingModel(false);
    }
  }, [unloadingModel, isBusy, serverStatus.state, t.modelUnloaded]);

  const toggleLora = (path: string) => {
    setSelectedLoras((prev) =>
      prev.some((l) => l.path === path)
        ? prev.filter((l) => l.path !== path)
        : [...prev, { path, multiplier: 0.8, enabled: true }]
    );
  };

  const loadLoraIndex = useCallback(async (force = false) => {
    setLoraIndexLoading(true);
    setLoraIndexError(null);
    try {
      const idx = await api.getLoraIndex(force);
      setLoraEntries(idx.entries);
      setLoraScannedAt(idx.scannedAt);
    } catch (e) {
      setLoraIndexError(String(e));
    } finally {
      setLoraIndexLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLoraIndex(false);
  }, [loadLoraIndex]);

  const civitaiEnabled = config?.civitaiEnabled !== false;

  useEffect(() => {
    if (!civitaiEnabled) return;
    const pending = selectedLoras.filter(
      (l) => !loraNameRequestedRef.current.has(l.path)
    );
    if (pending.length === 0) return;
    for (const l of pending) loraNameRequestedRef.current.add(l.path);
    void (async () => {
      for (const l of pending) {
        const info = await fetchCivitaiInfo(l.path);
        if (info?.modelName) {
          setLoraDisplayNames((prev) => ({
            ...prev,
            [l.path]: info.modelName,
          }));
        }
      }
    })();
  }, [selectedLoras, civitaiEnabled]);

  const handleLoraFavorite = useCallback(
    (path: string, favorite: boolean) => {
      setLoraEntries((prev) =>
        prev.map((e) => (e.path === path ? { ...e, favorite } : e))
      );
      void api.setLoraFavorite(path, favorite).catch((e) => {
        setLoraIndexError(String(e));
        void loadLoraIndex(false);
      });
    },
    [loadLoraIndex]
  );

  const insertLoraTrigger = useCallback(
    (trigger: string) => {
      setPositiveLayers((prev) => {
        const editable = [...prev].reverse().find((l) => l.enabled);
        if (!editable) {
          return [
            ...prev.map((layer) => ({ ...layer, collapsed: true })),
            createPromptLayer(t.promptLayersPositiveDefault, trigger, {
              collapsed: false,
            }),
          ];
        }
        return prev.map((layer) => {
          if (layer.id !== editable.id) return layer;
          const base = layer.content.replace(/\s+$/, "");
          return {
            ...layer,
            content: base ? `${base}, ${trigger}` : trigger,
          };
        });
      });
    },
    [t.promptLayersPositiveDefault]
  );

  const loraEntryByPath = useMemo(() => {
    const map = new Map<string, LoraIndexEntry>();
    for (const e of loraEntries) map.set(e.path, e);
    return map;
  }, [loraEntries]);

  const copyImageToClipboard = useCallback(
    async (src: string) => {
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        let pngBlob = blob;
        if (blob.type !== "image/png") {
          const bitmap = await createImageBitmap(blob);
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
          bitmap.close();
          pngBlob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
              (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
              "image/png"
            )
          );
        }
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": pngBlob }),
        ]);
        showApplyFeedback(t.imageCopied);
      } catch (e) {
        showApplyFeedback(
          `${t.copyImage}: ${e instanceof Error ? e.message : String(e)}`,
          true
        );
      }
    },
    [showApplyFeedback, t.copyImage, t.imageCopied]
  );

  const openGalleryItemMenu = (
    item: GalleryItem,
    x: number,
    y: number,
    inPreview = false
  ) => {
    const items: ContextMenuItem[] = [
      {
        label: t.copyImage,
        onSelect: () =>
          void copyImageToClipboard(convertFileSrc(item.filePath)),
      },
      { separator: true },
      {
        label: t.img2img,
        onSelect: () => {
          setPreviewB64(null);
          void sendToImg2Img(item);
        },
      },
      {
        label: t.modeInpaint,
        onSelect: () => {
          setPreviewB64(null);
          void openInInpaint(item);
        },
      },
      {
        label: t.modeRefine,
        onSelect: () => {
          setPreviewB64(null);
          setActiveItem(item);
          setMode("refine");
        },
      },
    ];
    if (item.meta) {
      items.push(
        { separator: true },
        {
          label: t.openInNewTab,
          onSelect: () => {
            setPreviewB64(null);
            openImageInNewTab(item);
          },
        },
        {
          label: t.viewPrompt,
          onSelect: () => setPromptViewerItem(item),
        }
      );
    }
    items.push(
      { separator: true },
      {
        label: t.showInExplorer,
        onSelect: () => void api.revealFile(item.filePath),
      },
      {
        label: t.delete,
        danger: true,
        onSelect: () => void handleDelete(item),
      }
    );
    if (inPreview) {
      items.push(
        { separator: true },
        {
          label: t.clearPreview,
          onSelect: () => {
            setPreviewB64(null);
            setActiveItem(null);
            setBrowseWhileBusy(false);
          },
        }
      );
    }
    openContextMenu(x, y, items);
  };

  const openLivePreviewMenu = (x: number, y: number) => {
    const items: ContextMenuItem[] = [];
    if (livePreviewSrc) {
      const src = livePreviewSrc.startsWith("data:")
        ? livePreviewSrc
        : `data:image/png;base64,${livePreviewSrc}`;
      items.push({
        label: t.copyImage,
        onSelect: () => void copyImageToClipboard(src),
      });
    }
    const mcpPreviewActive = Boolean(mcpRunning && mcpActivity?.previewB64);
    if (!mcpPreviewActive) {
      items.push({
        label: t.clearPreview,
        onSelect: () => {
          setPreviewB64(null);
          setActiveItem(null);
        },
      });
    }
    openContextMenu(x, y, items);
  };

  // Only draw the in-flight crop on the image it belongs to (e.g. skip it
  // while a batch refines a different item or the user browses elsewhere).
  const displayedImagePath = detailerCrops?.filePath ?? activeItem?.filePath ?? null;
  const activeCropOnDisplayed =
    !!activeCrop &&
    (showLivePreview ||
      !activeCrop.filePath ||
      !displayedImagePath ||
      activeCrop.filePath === displayedImagePath);

  // Displayed-image rect inside the object-contain stage, for aligning
  // the detailer crop overlay with the rendered image content.
  const cropOverlayLayout =
    previewStageSize.w > 0 &&
    previewStageSize.h > 0 &&
    (detailerCrops || (activeCrop && activeCropOnDisplayed))
      ? (() => {
          const geoW = detailerCrops?.width ?? activeCrop!.width;
          const geoH = detailerCrops?.height ?? activeCrop!.height;
          const list: {
            kind: "face" | "hand";
            x: number;
            y: number;
            size: number;
            boxX: number;
            boxY: number;
            boxW: number;
            boxH: number;
            maskPng: string | null;
          }[] = detailerCrops
            ? detailerCrops.crops.map((c) => ({
                kind: c.kind,
                x: c.x,
                y: c.y,
                size: c.size,
                boxX: c.boxX,
                boxY: c.boxY,
                boxW: c.boxW,
                boxH: c.boxH,
                maskPng: c.maskPng ?? null,
              }))
            : [];
          // Draw the crop currently being refined even before the full
          // detection response lands (or if preview was never detected).
          if (
            activeCrop &&
            activeCropOnDisplayed &&
            !list.some(
              (c) =>
                c.kind === activeCrop.kind &&
                c.x === activeCrop.x &&
                c.y === activeCrop.y &&
                c.size === activeCrop.size,
            )
          ) {
            list.push({
              kind: activeCrop.kind,
              x: activeCrop.x,
              y: activeCrop.y,
              size: activeCrop.size,
              boxX: activeCrop.boxX,
              boxY: activeCrop.boxY,
              boxW: activeCrop.boxW,
              boxH: activeCrop.boxH,
              maskPng: activeCrop.maskPng,
            });
          }
          const aspect = geoW / geoH;
          const dispW = Math.min(
            previewStageSize.w,
            previewStageSize.h * aspect,
          );
          const dispH = dispW / aspect;
          const offX = (previewStageSize.w - dispW) / 2;
          const offY = (previewStageSize.h - dispH) / 2;
          return {
            imageRect: {
              left: offX,
              top: offY,
              width: dispW,
              height: dispH,
            },
            boxes: list.map((c) => ({
              ...c,
              left: offX + (c.x / geoW) * dispW,
              top: offY + (c.y / geoH) * dispH,
              width: (c.size / geoW) * dispW,
              height: (c.size / geoH) * dispH,
            })),
          };
        })()
      : null;
  const cropOverlayBoxes = cropOverlayLayout?.boxes ?? null;

  const displayedFilePath = activeItem?.filePath ?? null;
  const hoveredCropBox =
    mode === "refine" &&
    !cropsBusy &&
    hoveredCrop &&
    hoveredCrop.mode === mode &&
    hoveredCrop.filePath === displayedFilePath &&
    hoveredCrop.live === showLivePreview &&
    hoveredCrop.crops === detailerCrops &&
    hoveredCrop.active === activeCrop &&
    cropOverlayLayout
      ? cropOverlayLayout.boxes[hoveredCrop.index] ?? null
      : null;

  const handlePreviewPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (
      e.pointerType !== "mouse" ||
      mode !== "refine" ||
      cropsBusy ||
      !cropOverlayBoxes?.length
    ) {
      setHoveredCrop((prev) => (prev === null ? prev : null));
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    let next: number | null = null;
    // Later boxes paint on top, so the last hit wins on overlap.
    for (let i = cropOverlayBoxes.length - 1; i >= 0; i--) {
      const b = cropOverlayBoxes[i];
      if (
        px >= b.left &&
        px <= b.left + b.width &&
        py >= b.top &&
        py <= b.top + b.height
      ) {
        next = i;
        break;
      }
    }
    setHoveredCrop((prev) =>
      next === null
        ? prev === null
          ? prev
          : null
        : prev &&
          prev.index === next &&
          prev.mode === mode &&
          prev.filePath === displayedFilePath &&
          prev.live === showLivePreview &&
          prev.crops === detailerCrops &&
          prev.active === activeCrop
        ? prev
        : {
            index: next,
            mode,
            filePath: displayedFilePath,
            live: showLivePreview,
            crops: detailerCrops,
            active: activeCrop,
          },
    );
  };

  const handlePreviewPointerLeave = () => {
    setHoveredCrop((prev) => (prev === null ? prev : null));
  };

  // Busy status shown on the preview stage (same pill style as the crop
  // detection chip).
  const previewBusyStatus = (() => {
    if (!isBusy) return null;
    const isMcp = mcpRunning;
    const step = isMcp ? mcpActivity?.step ?? 0 : jobProgress?.step ?? 0;
    const total = isMcp ? mcpActivity?.totalSteps ?? 0 : jobProgress?.steps ?? 0;
    const pct = total > 0 ? Math.round((step / total) * 100) : 0;
    const showBar = total > 0 && (isMcp || !postProcessStage);
    const label = isMcp
      ? `AI · ${formatMcpStage(mcpActivity?.stage || "generating", t)}`
      : postProcessStage
      ? formatPostProcessStage(postProcessStage, t)
      : refineBusy
      ? t.refining
      : formatJobStage(jobStage, jobStagePass, t) || t.working;
    return { isMcp, step, total, pct, showBar, label };
  })();

  // Hover spotlight for refine crop boxes: darken the displayed image except
  // the hovered crop's real mask (or soft detector-box falloff for bbox-only
  // detectors). Confined to the object-contain image rect; no pointer capture.
  const renderCropSpotlight = () => {
    if (!hoveredCropBox || !cropOverlayLayout) return null;
    const b = hoveredCropBox;
    const { imageRect } = cropOverlayLayout;
    const dim = 0.7;
    const cropLeft = b.left - imageRect.left;
    const cropTop = b.top - imageRect.top;
    const imageSrc = showLivePreview
      ? (() => {
          const p = livePreviewSrc || "";
          return p.startsWith("data:") ? p : `data:image/png;base64,${p}`;
        })()
      : activeItem
      ? convertFileSrc(activeItem.filePath)
      : null;
    const maskUrl = b.maskPng
      ? `url(data:image/png;base64,${b.maskPng})`
      : null;
    const bx = Math.max(
      0,
      Math.min(b.width, (b.boxX - b.x) * (b.width / b.size)),
    );
    const by = Math.max(
      0,
      Math.min(b.height, (b.boxY - b.y) * (b.height / b.size)),
    );
    const br = Math.max(
      0,
      Math.min(b.width, (b.boxX + b.boxW - b.x) * (b.width / b.size)),
    );
    const bb = Math.max(
      0,
      Math.min(b.height, (b.boxY + b.boxH - b.y) * (b.height / b.size)),
    );
    return (
      <div
        data-crop-spotlight={b.kind}
        data-crop-spotlight-mode={maskUrl ? "mask" : "bbox"}
        aria-hidden
        className="pointer-events-none absolute overflow-hidden"
        style={{
          left: imageRect.left,
          top: imageRect.top,
          width: imageRect.width,
          height: imageRect.height,
        }}
      >
        {maskUrl ? (
          <>
            <div
              className="absolute inset-0 bg-black"
              style={{ opacity: dim }}
            />
            {imageSrc && (
              <div
                className="absolute overflow-hidden"
                style={{
                  left: cropLeft,
                  top: cropTop,
                  width: b.width,
                  height: b.height,
                  WebkitMaskImage: maskUrl,
                  maskImage: maskUrl,
                  WebkitMaskSize: "100% 100%",
                  maskSize: "100% 100%",
                  WebkitMaskRepeat: "no-repeat",
                  maskRepeat: "no-repeat",
                }}
              >
                <img
                  src={imageSrc}
                  alt=""
                  draggable={false}
                  className="pointer-events-none absolute max-w-none select-none"
                  style={{
                    left: -cropLeft,
                    top: -cropTop,
                    width: imageRect.width,
                    height: imageRect.height,
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <>
            {/* Bbox-only detector: keep the detection box clear and fade the
                rest out with the same four-edge falloff as the HUD thumbnail. */}
            <div
              className="absolute bg-black"
              style={{
                left: 0,
                top: 0,
                width: imageRect.width,
                height: cropTop,
                opacity: dim,
              }}
            />
            <div
              className="absolute bg-black"
              style={{
                left: 0,
                top: cropTop + b.height,
                width: imageRect.width,
                height: Math.max(0, imageRect.height - cropTop - b.height),
                opacity: dim,
              }}
            />
            <div
              className="absolute bg-black"
              style={{
                left: 0,
                top: cropTop,
                width: cropLeft,
                height: b.height,
                opacity: dim,
              }}
            />
            <div
              className="absolute bg-black"
              style={{
                left: cropLeft + b.width,
                top: cropTop,
                width: Math.max(0, imageRect.width - cropLeft - b.width),
                height: b.height,
                opacity: dim,
              }}
            />
            <div
              className="absolute"
              style={{
                left: cropLeft,
                top: cropTop,
                width: b.width,
                height: b.height,
              }}
            >
              <div
                className="absolute top-0 right-0 left-0"
                style={{
                  height: Math.max(0, by),
                  background: `linear-gradient(to bottom, rgba(0,0,0,${dim}), rgba(0,0,0,0))`,
                }}
              />
              <div
                className="absolute right-0 bottom-0 left-0"
                style={{
                  height: Math.max(0, b.height - bb),
                  background: `linear-gradient(to top, rgba(0,0,0,${dim}), rgba(0,0,0,0))`,
                }}
              />
              <div
                className="absolute top-0 bottom-0 left-0"
                style={{
                  width: Math.max(0, bx),
                  background: `linear-gradient(to right, rgba(0,0,0,${dim}), rgba(0,0,0,0))`,
                }}
              />
              <div
                className="absolute top-0 right-0 bottom-0"
                style={{
                  width: Math.max(0, b.width - br),
                  background: `linear-gradient(to left, rgba(0,0,0,${dim}), rgba(0,0,0,0))`,
                }}
              />
            </div>
          </>
        )}
      </div>
    );
  };

  // Crop overlay shared by the saved-image and live-preview stages:
  // dashed boxes in create/refine.
  const renderCropOverlay = () => (
    <>
      {renderCropSpotlight()}
      {(mode === "refine" || mode === "create") &&
        cropOverlayBoxes?.map((b, i) => {
          const isHovered = hoveredCropBox === b;
          return (
            <div
              key={i}
              data-crop-box={b.kind}
              className={`pointer-events-none absolute border-2 border-dashed ${
                b.kind === "face"
                  ? "border-emerald-400 bg-emerald-400/10"
                  : "border-amber-400 bg-amber-400/10"
              }${isHovered ? " z-10 brightness-125" : ""}`}
              style={{
                left: b.left,
                top: b.top,
                width: b.width,
                height: b.height,
                ...(isHovered
                  ? {
                      boxShadow:
                        b.kind === "face"
                          ? "0 0 0 1px rgba(52,211,153,0.8), 0 0 18px rgba(52,211,153,0.6)"
                          : "0 0 0 1px rgba(251,191,36,0.8), 0 0 18px rgba(251,191,36,0.6)",
                    }
                  : {}),
              }}
            >
              <span
                className={`absolute top-0 left-0 px-1 py-px text-[9px] font-bold text-white ${
                  b.kind === "face" ? "bg-emerald-600" : "bg-amber-600"
                }`}
              >
                {b.kind}
              </span>
            </div>
          );
        })}
    </>
  );

  // Top-left stack on the preview stage: generation status pill, crop
  // detection pill, and the crop being refined.
  const renderPreviewHud = () => (
    <div className="pointer-events-none absolute top-8 left-8 z-20 flex flex-col items-start gap-2">
      {previewBusyStatus && (
        <div
          data-preview-status
          className={`flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a]/92 px-2.5 py-1.5 text-xs font-medium shadow-lg backdrop-blur-sm ${
            previewBusyStatus.isMcp ? "text-violet-200" : "text-indigo-200"
          }`}
        >
          {previewBusyStatus.isMcp ? (
            <Bot className="h-3.5 w-3.5 animate-pulse text-violet-300" />
          ) : (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          )}
          <span>{previewBusyStatus.label}</span>
          {previewBusyStatus.showBar && (
            <>
              <span className="ml-1 h-1.5 w-24 overflow-hidden rounded-full bg-white/10">
                <span
                  className={`block h-full rounded-full transition-all duration-200 ${
                    previewBusyStatus.isMcp ? "bg-violet-400" : "bg-indigo-400"
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(4, previewBusyStatus.pct))}%`,
                  }}
                />
              </span>
              <span className="font-mono text-zinc-300 tabular-nums">
                {previewBusyStatus.step}/{previewBusyStatus.total} (
                {previewBusyStatus.pct}%)
              </span>
            </>
          )}
        </div>
      )}
      {cropsBusy && (mode === "create" || mode === "refine") && (
        <div className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a]/92 px-2.5 py-1.5 text-xs font-medium text-indigo-200 shadow-lg backdrop-blur-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t.detectingCrops}
        </div>
      )}
      {(mode === "create" || mode === "refine") &&
        activeCrop &&
        activeCropOnDisplayed &&
        !browsingDuringBusy &&
        (() => {
          const c = activeCrop;
          const srcPath =
            c.filePath ?? activeItem?.filePath ?? detailerCrops?.filePath ?? null;
          if (!srcPath) return null;
          const thumbSize = 168;
          const scale = thumbSize / c.size;
          const isFace = c.kind === "face";
          // Darken everything around the detector's face/hand box; only the
          // detected region itself stays clear (soft falloff into black).
          const bx = (c.boxX - c.x) * scale;
          const by = (c.boxY - c.y) * scale;
          const br = (c.boxX + c.boxW - c.x) * scale;
          const bb = (c.boxY + c.boxH - c.y) * scale;
          const clearDark = "rgba(0,0,0,0.96)";
          const imgSrc = convertFileSrc(srcPath);
          const imgStyle = {
            width: c.width * scale,
            height: c.height * scale,
            left: -c.x * scale,
            top: -c.y * scale,
          };
          const maskUrl = c.maskPng
            ? `url(data:image/png;base64,${c.maskPng})`
            : null;
          return (
            <div data-active-crop={c.kind}>
              <div
                data-crop-thumb
                className={`relative h-[168px] w-[168px] overflow-hidden rounded-md border-2 bg-black shadow-lg ${
                  isFace ? "border-emerald-400" : "border-amber-400"
                }`}
              >
                {maskUrl ? (
                  <>
                    {/* Shape mask from a segmentation model: surroundings
                        darkened, the detected face/hand contour stays clear. */}
                    <img
                      src={imgSrc}
                      alt=""
                      draggable={false}
                      className="absolute max-w-none"
                      style={{ ...imgStyle, filter: "brightness(0.10)" }}
                    />
                    <div
                      data-crop-mask={c.kind}
                      aria-hidden
                      className="pointer-events-none absolute inset-0"
                      style={{
                        WebkitMaskImage: maskUrl,
                        maskImage: maskUrl,
                        WebkitMaskSize: "100% 100%",
                        maskSize: "100% 100%",
                      }}
                    >
                      <img
                        src={imgSrc}
                        alt=""
                        draggable={false}
                        className="absolute max-w-none"
                        style={imgStyle}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <img
                      src={imgSrc}
                      alt=""
                      draggable={false}
                      className="absolute max-w-none"
                      style={imgStyle}
                    />
                    {/* Bbox detector fallback: surroundings fall off to black
                        around the detection box. */}
                    <div
                      aria-hidden
                      data-crop-mask={c.kind}
                      className="pointer-events-none absolute inset-0"
                    >
                      <div
                        className="absolute top-0 right-0 left-0"
                        style={{
                          height: Math.max(0, by),
                          background: `linear-gradient(to bottom, ${clearDark}, rgba(0,0,0,0))`,
                        }}
                      />
                      <div
                        className="absolute right-0 bottom-0 left-0"
                        style={{
                          height: Math.max(0, thumbSize - bb),
                          background: `linear-gradient(to top, ${clearDark}, rgba(0,0,0,0))`,
                        }}
                      />
                      <div
                        className="absolute top-0 bottom-0 left-0"
                        style={{
                          width: Math.max(0, bx),
                          background: `linear-gradient(to right, ${clearDark}, rgba(0,0,0,0))`,
                        }}
                      />
                      <div
                        className="absolute top-0 right-0 bottom-0"
                        style={{
                          width: Math.max(0, thumbSize - br),
                          background: `linear-gradient(to left, ${clearDark}, rgba(0,0,0,0))`,
                        }}
                      />
                    </div>
                  </>
                )}
                <span
                  className={`absolute bottom-0 left-0 px-1 py-px text-[10px] font-bold text-white ${
                    isFace ? "bg-emerald-600" : "bg-amber-600"
                  }`}
                >
                  {c.kind}
                </span>
              </div>
            </div>
          );
        })()}
    </div>
  );

  const itemMetaBar: MetaBarInfo | null = activeItem?.meta
    ? {
        modelLabel: activeItem.meta.modelLabel,
        width: activeItem.meta.width,
        height: activeItem.meta.height,
        steps: activeItem.meta.steps,
        cfgScale: activeItem.meta.cfgScale,
        samplingMethod: activeItem.meta.samplingMethod,
        seed: activeItem.meta.seed,
        hiresScale:
          activeItem.meta.hiresEnabled || activeItem.meta.hires?.enabled
            ? activeItem.meta.hires?.scale ?? null
            : null,
        facesFixed: activeItem.meta.facesFixed ?? 0,
        faceOn: Boolean(activeItem.meta.faceFix?.enabled),
        handsFixed: activeItem.meta.handsFixed ?? 0,
        handOn: Boolean(activeItem.meta.handFix?.enabled),
        vaeTiling: Boolean(activeItem.meta.vaeTiling),
        circularMode: activeItem.meta.circularMode ?? null,
        controlType: activeItem.meta.controlType ?? null,
        upscaledWith: activeItem.meta.upscaledWith ?? null,
      }
    : null;

  const inpaintMetaMode = mode === "inpaint";
  const round64 = (v: number) => Math.max(256, Math.round(v / 64) * 64);
  const mcpWidth = mcpRunning ? mcpActivity?.width : undefined;
  const mcpHeight = mcpRunning ? mcpActivity?.height : undefined;
  const mcpSteps = mcpRunning ? mcpActivity?.totalSteps : undefined;
  const generatingMetaBar: MetaBarInfo = {
    modelLabel:
      (mcpRunning ? mcpActivity?.model : undefined) ||
      currentModel?.label ||
      "",
    width: mcpWidth
      ? mcpWidth
      : inpaintMetaMode && inpaintExportDims
      ? round64(inpaintExportDims.w)
      : width,
    height: mcpHeight
      ? mcpHeight
      : inpaintMetaMode && inpaintExportDims
      ? round64(inpaintExportDims.h)
      : height,
    steps: mcpSteps && mcpSteps > 0 ? mcpSteps : steps,
    cfgScale,
    samplingMethod,
    seed,
    hiresScale: mcpRunning
      ? mcpActivity?.hires
        ? hires.scale
        : null
      : !inpaintMetaMode && hires.enabled
      ? hires.scale
      : null,
    facesFixed: 0,
    faceOn: mcpRunning
      ? Boolean(mcpActivity?.faceFix)
      : !inpaintMetaMode && faceFix.enabled,
    handsFixed: 0,
    handOn: mcpRunning
      ? Boolean(mcpActivity?.handFix)
      : !inpaintMetaMode && handFix.enabled,
    vaeTiling,
    circularMode: inpaintMetaMode ? "none" : circularMode,
    controlType: mode === "img2img" && controlEnabled ? controlType : null,
    upscaledWith: null,
  };

  // While busy: browsing shows the selected item (if it has metadata);
  // refine / detailer passes show the item being worked on; otherwise show
  // the active job's own settings.
  const busyShowsItemPass =
    (refineBusy || Boolean(postProcessStage)) && Boolean(itemMetaBar);
  const metaBar: MetaBarInfo | null = isBusy
    ? browseWhileBusy
      ? itemMetaBar
      : busyShowsItemPass
      ? itemMetaBar
      : generatingMetaBar
    : !previewB64
    ? itemMetaBar
    : null;
  const metaBarIsItem = Boolean(itemMetaBar) && metaBar === itemMetaBar;
  const metaBarShowsGenerating = isBusy && !browseWhileBusy;
  // The sidebar already shows the queue strip in non-refine workbenches;
  // keep the footer count only where that strip is hidden (Gallery / Refine).
  const showFooterQueue =
    genQueue.length > 0 && (mode === "gallery" || mode === "refine");
  // Prompt tab edits the refine image's own layers in Refine mode and the
  // workspace document layers in every other mode.
  const promptPanelPositiveLayers =
    mode === "refine" ? refinePositiveLayers : positiveLayers;
  const promptPanelNegativeLayers =
    mode === "refine" ? refineNegativeLayers : negativeLayers;
  const promptPanelLayerJoiner =
    mode === "refine" ? refineLayerJoiner : layerJoiner;
  const promptPanelFinalPrompt =
    mode === "refine" ? refineFinalPrompt : finalPrompt;
  const promptPanelFinalNegativePrompt =
    mode === "refine" ? refineFinalNegativePrompt : finalNegativePrompt;
  const setPromptPanelPositiveLayers =
    mode === "refine" ? setRefinePositiveLayers : setPositiveLayers;
  const setPromptPanelNegativeLayers =
    mode === "refine" ? setRefineNegativeLayers : setNegativeLayers;
  const setPromptPanelLayerJoiner =
    mode === "refine" ? setRefineLayerJoiner : setLayerJoiner;

  const eyeButtonRef = useRef<HTMLButtonElement | null>(null);
  const mergedPreviewEyeButton = (
    <button
      type="button"
      ref={eyeButtonRef}
      onClick={() => {
        if (!mergedPreviewOnly) setShowPromptHelp(false);
        toggleMergedPreview();
        // The button remounts at a different tree position per branch;
        // keep keyboard focus on it instead of dropping to <body>.
        requestAnimationFrame(() => eyeButtonRef.current?.focus());
      }}
      aria-pressed={mergedPreviewOnly}
      aria-label={t.promptLayersMergedPreview}
      title={t.promptLayersMergedPreview}
      className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
        mergedPreviewOnly
          ? "border border-indigo-400/40 bg-indigo-500/15 text-indigo-300"
          : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
      }`}
    >
      {mergedPreviewOnly ? (
        <EyeOff className="h-3.5 w-3.5" />
      ) : (
        <Eye className="h-3.5 w-3.5" />
      )}
    </button>
  );

  return (
    <div
      className="flex h-screen flex-col bg-[#0c0d11] text-[#e6e8ec]"
      onContextMenu={(e) => {
        const t = e.target as HTMLElement;
        if (t.closest("input, textarea, select, [contenteditable]")) return;
        e.preventDefault();
      }}
    >
      {/* Distilled Custom Title Bar */}
      <header
        data-tauri-drag-region
        className="flex h-[34px] shrink-0 select-none items-center border-b border-white/8 bg-[#0f1116] pl-3"
      >
        <div
          data-tauri-drag-region
          className="flex items-center gap-2 pr-2"
        >
          <img
            src="/sngtoo-icon.svg"
            alt="Sngtoo"
            className="pointer-events-none h-[18px] w-[18px] rounded-[4px]"
          />
          <span className="pointer-events-none text-xs font-semibold tracking-tight text-zinc-100">
            Sngtoo
          </span>
        </div>

        {/* Uninterrupted drag region */}
        <div data-tauri-drag-region className="h-full min-w-4 flex-1" />

        {/* Native-style Window Controls */}
        <div className="flex h-full items-center">
          <button
            type="button"
            onClick={() => getCurrentWindow().minimize()}
            aria-label="Minimize"
            className="inline-flex h-full w-10 items-center justify-center text-zinc-400 transition hover:bg-white/8 hover:text-white"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => getCurrentWindow().toggleMaximize()}
            aria-label={isMaximized ? "Restore" : "Maximize"}
            className="inline-flex h-full w-10 items-center justify-center text-zinc-400 transition hover:bg-white/8 hover:text-white"
          >
            {isMaximized ? (
              <Copy className="h-3 w-3 -scale-x-100" />
            ) : (
              <Square className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => getCurrentWindow().close()}
            aria-label="Close"
            className="inline-flex h-full w-10 items-center justify-center text-zinc-400 transition hover:bg-red-500/85 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Menu Bar (File / Edit / Settings) */}
      <div
        ref={menuBarRef}
        className="relative flex h-[30px] shrink-0 select-none items-center gap-0.5 border-b border-white/8 bg-[#0d0f14] px-2"
      >
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setOpenMenu((v) => (v === "file" ? null : "file"));
              setShowComponents(false);
              setShowPromptHelp(false);
            }}
            aria-haspopup="menu"
            aria-expanded={openMenu === "file"}
            className={`inline-flex h-6 items-center rounded-md px-2 text-xs font-medium transition ${
              openMenu === "file"
                ? "bg-white/10 text-white"
                : "text-zinc-300 hover:bg-white/6 hover:text-white"
            }`}
          >
            {t.fileMenu}
          </button>

          {openMenu === "file" && (
            <div
              role="menu"
              className="absolute top-full left-0 z-50 mt-1 w-64 rounded-lg border border-white/12 bg-[#161922] p-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={handleNewDocument}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white"
              >
                <span>{t.docNew}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">Ctrl+N</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleOpenDocument()}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white"
              >
                <span>{t.docOpen}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">Ctrl+O</span>
              </button>
              <div className="my-1 border-t border-white/8" />
              <button
                type="button"
                role="menuitem"
                disabled={savingDoc}
                onClick={() => void handleSaveDocument(false)}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white disabled:opacity-50"
              >
                <span>{t.docSave}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">Ctrl+S</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={savingDoc}
                onClick={() => void handleSaveDocument(true)}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white disabled:opacity-50"
              >
                <span>{t.docSaveAs}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">
                  Ctrl+Shift+S
                </span>
              </button>
              {docPath && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void api.revealFile(docPath);
                  }}
                  className="flex w-full items-center rounded-md px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-white/8 hover:text-white"
                >
                  {t.showInExplorer}
                </button>
              )}
              {recentFiles.length > 0 && (
                <>
                  <div className="my-1 border-t border-white/8" />
                  <div className="px-2.5 py-1 text-2xs font-medium tracking-wide text-zinc-500">
                    {t.docRecent}
                  </div>
                  {recentFiles.map((p) => (
                    <button
                      key={p}
                      type="button"
                      role="menuitem"
                      title={p}
                      onClick={() => void openSngtooFromPath(p)}
                      className="flex w-full items-center rounded-md px-2.5 py-1 text-left text-xs text-zinc-300 hover:bg-white/8 hover:text-white"
                    >
                      <span className="truncate">{fileNameFromPath(p)}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setOpenMenu((v) => (v === "edit" ? null : "edit"));
              setShowComponents(false);
              setShowPromptHelp(false);
            }}
            aria-haspopup="menu"
            aria-expanded={openMenu === "edit"}
            className={`inline-flex h-6 items-center rounded-md px-2 text-xs font-medium transition ${
              openMenu === "edit"
                ? "bg-white/10 text-white"
                : "text-zinc-300 hover:bg-white/6 hover:text-white"
            }`}
          >
            {t.editMenu}
          </button>

          {openMenu === "edit" && (
            <div
              role="menu"
              className="absolute top-full left-0 z-50 mt-1 w-56 rounded-lg border border-white/12 bg-[#161922] p-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                disabled={!canUndo}
                onClick={() => {
                  handleUndo();
                  setOpenMenu(null);
                }}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white disabled:opacity-50"
              >
                <span>{t.undoMenu}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">Ctrl+Z</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canRedo}
                onClick={() => {
                  handleRedo();
                  setOpenMenu(null);
                }}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap text-zinc-200 hover:bg-indigo-500/20 hover:text-white disabled:opacity-50"
              >
                <span>{t.redoMenu}</span>
                <span className="shrink-0 font-mono text-2xs text-zinc-500">Ctrl+Y</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setOpenMenu(null);
            setShowComponents(false);
            setShowPromptHelp(false);
            openSettings();
          }}
          className={`inline-flex h-6 items-center rounded-md px-2 text-xs font-medium transition ${
            showSettings
              ? "bg-white/10 text-white"
              : "text-zinc-300 hover:bg-white/6 hover:text-white"
          }`}
        >
          {t.settings}
        </button>
      </div>

      {/* Document Tabs */}
      <div
        role="tablist"
        aria-label={t.documentTabs}
        className="flex h-[32px] shrink-0 select-none items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-white/8 bg-[#0f1116] px-2"
      >
        {tabs.map((tab) => {
          const selected = tab.id === activeTabId;
          const label = tab.fileName ?? t.untitledDoc;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              draggable
              onDragStart={(e) => {
                setDraggingTab(tab.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", tab.id);
              }}
              onDragEnd={() => setDraggingTab(null)}
              onDragOver={(e) => {
                const draggingId = draggingTabIdRef.current;
                if (draggingId && draggingId !== tab.id) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from =
                  e.dataTransfer.getData("text/plain") ||
                  draggingTabIdRef.current;
                if (from) reorderTabs(from, tab.id);
                setDraggingTab(null);
              }}
              onClick={() => switchToTab(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const items: ContextMenuItem[] = [
                  {
                    label: t.docSave,
                    shortcut: "Ctrl+S",
                    disabled: savingDoc,
                    onSelect: () => void saveDocumentTab(tab.id, false),
                  },
                  {
                    label: t.docSaveAs,
                    shortcut: "Ctrl+Shift+S",
                    disabled: savingDoc,
                    onSelect: () => void saveDocumentTab(tab.id, true),
                  },
                ];
                if (tab.path) {
                  const path = tab.path;
                  items.push(
                    { separator: true },
                    {
                      label: t.copyPath,
                      onSelect: () => void navigator.clipboard.writeText(path),
                    },
                    {
                      label: t.showInExplorer,
                      onSelect: () => void api.revealFile(path),
                    }
                  );
                }
                items.push(
                  { separator: true },
                  {
                    label: t.closeTab,
                    shortcut: "Ctrl+W",
                    onSelect: () => requestCloseTab(tab.id),
                  }
                );
                openContextMenu(e.clientX, e.clientY, items);
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  requestCloseTab(tab.id);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  switchToTab(tab.id);
                }
              }}
              title={`${tab.path ?? t.untitledDoc}${
                tab.dirty ? ` (${t.unsavedChanges})` : ""
              }`}
              className={`group flex h-[26px] max-w-[180px] shrink-0 cursor-default items-center gap-1.5 rounded-md border px-2 text-xs whitespace-nowrap transition ${
                selected
                  ? "border-indigo-400/40 bg-indigo-500/15 text-zinc-100"
                  : "border-transparent bg-white/[0.03] text-zinc-400 hover:bg-white/8 hover:text-zinc-200"
              } ${draggingTabId === tab.id ? "opacity-50" : ""}`}
            >
              <FileText
                className={`h-3 w-3 shrink-0 ${
                  tab.path ? "text-indigo-300" : "text-zinc-500"
                }`}
              />
              <span
                className={`truncate ${tab.path ? "font-medium" : "italic"}`}
              >
                {label}
              </span>
              {tab.dirty && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400"
                  title={t.unsavedChanges}
                />
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  requestCloseTab(tab.id);
                }}
                title={t.closeTab}
                aria-label={`${t.closeTab}: ${label}`}
                className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-500 transition hover:bg-white/10 hover:text-zinc-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Body: Mode Rail + Context Sidebar + Workspace */}

      <div className="flex min-h-0 flex-1">
        {/* Left Slim Mode Rail */}
        <nav className="flex w-[72px] shrink-0 flex-col items-center justify-between border-r border-white/8 bg-[#101218] py-3">
          <div className="flex flex-col items-center gap-1.5">
            {(
              [
                { id: "create", icon: Sparkles, label: t.modeCreate },
                { id: "img2img", icon: ImagePlus, label: t.modeImg2Img },
                { id: "inpaint", icon: Paintbrush, label: t.modeInpaint },
                { id: "refine", icon: Wand2, label: t.modeRefine },
                { id: "gallery", icon: Grid2x2, label: t.modeGallery },
              ] as const
            ).map((nav) => {
              const Icon = nav.icon;
              const active = mode === nav.id;
              return (
                <button
                  key={nav.id}
                  onClick={() => setMode(nav.id)}
                  title={nav.label}
                  className={`flex w-[64px] flex-col items-center gap-0.5 rounded-lg px-0.5 py-2 text-xs leading-tight font-medium transition ${
                    active
                      ? "bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/40"
                      : "text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="max-w-full truncate">{nav.label}</span>
                </button>
              );
            })}
          </div>

          {/* Rail Utility Dock (Update, MCP) */}
          <div className="flex flex-col items-center gap-1.5">
            {updateStatus === "available" && updateInfo && (
              <button
                type="button"
                onClick={() => setShowUpdateModal(true)}
                className="relative flex w-[64px] flex-col items-center gap-0.5 rounded-lg px-0.5 py-2 text-xs leading-tight font-medium text-emerald-300 transition hover:bg-emerald-500/15"
                title={`${t.updateAvailable}: ${updateInfo.version.replace(/^v/i, "")}`}
              >
                <Download className="h-4 w-4 shrink-0" />
                <span className="max-w-full truncate">{t.updateShort}</span>
                <span className="absolute top-1.5 right-2.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowMcp(true)}
              className={`relative flex w-[64px] flex-col items-center gap-0.5 rounded-lg px-0.5 py-2 text-xs leading-tight font-medium transition ${
                mcpRunning
                  ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/40"
                  : config?.mcpEnabled === false
                  ? "text-zinc-600 hover:bg-white/5 hover:text-zinc-300"
                  : "text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
              }`}
              title={
                config?.mcpEnabled === false
                  ? `${t.mcpModalTitle} (${t.disabled})`
                  : t.mcpModalTitle
              }
            >
              {mcpRunning ? (
                <Bot className="h-4 w-4 shrink-0" />
              ) : (
                <Plug className="h-4 w-4 shrink-0" />
              )}
              <span className="max-w-full truncate">
                {mcpRunning ? "AI" : "MCP"}
              </span>
              <span
                className={`absolute top-1.5 right-2.5 h-1.5 w-1.5 rounded-full ${
                  mcpRunning
                    ? "animate-ping bg-violet-400"
                    : config?.mcpEnabled === false
                    ? "bg-zinc-600"
                    : "bg-emerald-400"
                }`}
              />
            </button>

          </div>
        </nav>

        {/* Left Controls Sidebar (Hidden in Gallery mode) */}
        {mode !== "gallery" && (
          <>
          <aside
            style={{ width: sidebarWidth }}
            className="flex shrink-0 flex-col bg-[#12141a]"
          >
            {/* Model & Component Slots Header */}
            <div className="relative flex items-stretch gap-1.5 border-b border-white/8 px-3 py-2.5">
              <select
                value={selectedModelKey}
                onChange={(e) => {
                  const m = parsedCatalog.models.find(
                    (x) => x.key === e.target.value
                  );
                  if (m) selectModel(m, true);
                }}
                disabled={parsedCatalog.models.length === 0}
                className="min-h-8 min-w-0 flex-1 rounded-md border border-white/10 bg-[#0c0d11] px-2.5 py-1 text-xs font-medium text-zinc-100 outline-none focus:border-indigo-400/60"
              >
                {parsedCatalog.models.length === 0 && (
                  <option value="">
                    {catalog === null && !catalogLoadFailed
                      ? t.scanningModels
                      : t.noModelsFound}
                  </option>
                )}
                {groupedModels.anima.length > 0 && (
                  <optgroup label="Anima">
                    {groupedModels.anima.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.sdxl.length > 0 && (
                  <optgroup label="IllustriousXL / SDXL">
                    {groupedModels.sdxl.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.flux.length > 0 && (
                  <optgroup label="FLUX">
                    {groupedModels.flux.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.sd3.length > 0 && (
                  <optgroup label="SD 3 / 3.5">
                    {groupedModels.sd3.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.qwen.length > 0 && (
                  <optgroup label="Qwen-Image">
                    {groupedModels.qwen.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.sd1.length > 0 && (
                  <optgroup label="SD 1.5">
                    {groupedModels.sd1.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groupedModels.other.length > 0 && (
                  <optgroup label="Chroma / Z-Image / Other">
                    {groupedModels.other.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {currentModel && (
                <button
                  type="button"
                  onClick={() => {
                    setShowComponents((v) => !v);
                  }}
                  className={`inline-flex w-8 shrink-0 items-center justify-center rounded-md border text-xs font-medium transition ${
                    showComponents
                      ? "border-indigo-400/50 bg-indigo-500/15 text-indigo-200"
                      : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10"
                  }`}
                  title={`${t.components} (${currentModel.family.toUpperCase()})`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={async () => {
                  try {
                    const cat = await api.refreshCatalog();
                    setCatalog(cat);
                  } catch (e) {
                    pushError(String(e));
                  }
                }}
                className="inline-flex w-8 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
                title={t.rescanModels}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              {/* Component Slots Popover */}
              {showComponents && currentModel && (
                <div className="absolute top-full right-3 left-3 z-40 mt-1 rounded-xl border border-white/10 bg-[#161922] p-3.5 shadow-2xl">
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      {t.components} ({currentModel.recipeId})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowComponents(false)}
                      className="text-zinc-400 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="space-y-2.5">
                    {currentModel.componentSlotIds.map(
                      (slotId: ComponentSlotId) => {
                        const isVae = slotId === "vae";
                        const isTae = slotId === "tae";
                        const options = isVae
                          ? parsedCatalog.vaes
                          : isTae
                            ? parsedCatalog.taes
                            : parsedCatalog.textEncoders;
                        const slotLabels: Record<ComponentSlotId, string> = {
                          llm: t.llmTextEncoder,
                          clip_l: t.clipLSlot,
                          clip_g: t.clipGSlot,
                          t5xxl: t.t5xxlSlot,
                          vae: `${t.vae} ${
                            currentModel.primarySlot === "model"
                              ? t.optional
                              : ""
                          }`,
                          tae: t.taeSlot,
                        };
                        return (
                          <div key={slotId}>
                            <label className="mb-1 block text-xs text-zinc-400">
                              {slotLabels[slotId]}
                            </label>
                            <select
                              value={effectiveSlots[slotId] ?? ""}
                              onChange={(e) =>
                                setSlotOverrides((prev) => ({
                                  ...prev,
                                  [slotId]: e.target.value,
                                }))
                              }
                              className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1.5 text-xs text-zinc-100"
                            >
                              <option value="">
                                {isVae ? t.builtInAuto : t.none}
                              </option>
                              {options.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      }
                    )}
                  </div>
                </div>
              )}
            </div>
            {/* Sub-tabs for Create & Img2Img modes */}
            {(mode === "create" || mode === "img2img") && (
              <div className="grid grid-cols-3 gap-1 border-b border-white/8 p-2">
                {(
                  [
                    {
                      id: "prompt",
                      label: mode === "img2img" ? t.tabDraft : t.tabPrompt,
                    },
                    { id: "params", label: t.tabParams },
                    {
                      id: "enhance",
                      label: t.tabEnhance,
                      badge: activeEnhanceCount,
                    },
                  ] as const
                ).map((tab) => {
                  const active = createTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setCreateTab(tab.id)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                        active
                          ? "bg-white/10 text-white shadow-xs"
                          : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                      }`}
                    >
                      {tab.label}
                      {"badge" in tab && tab.badge > 0 && (
                        <span className="rounded-full bg-indigo-500/30 px-1.5 text-xs text-indigo-200">
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Sub-tabs for Refine mode */}
            {mode === "refine" && (
              <div className="grid grid-cols-2 gap-1 border-b border-white/8 p-2">
                {(
                  [
                    { id: "prompt", label: t.tabPrompt },
                    { id: "refine", label: t.modeRefine },
                  ] as const
                ).map((tab) => {
                  const active = refineTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setRefineTab(tab.id)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                        active
                          ? "bg-white/10 text-white shadow-xs"
                          : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Panel Content */}
            <div
              ref={sidebarScrollRef}
              className="flex-1 space-y-3.5 overflow-y-auto p-3.5"
            >
              {/* CREATE / IMG2IMG -> PROMPT & DRAFT TAB (also shown in INPAINT) */}
              {(((mode === "create" || mode === "img2img") &&
                createTab === "prompt") ||
                mode === "inpaint" ||
                (mode === "refine" && refineTab === "prompt")) && (
                <>
                  <div className="space-y-3.5">
                    {mergedPreviewOnly ? (
                      <div>
                        <div className="relative mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium tracking-wide text-zinc-400">
                              {mode === "inpaint"
                                ? t.inpaintPromptLabel
                                : t.promptLabel}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                          <div className="inline-flex rounded-md border border-white/8 bg-[#0c0d11] p-0.5">
                            {(
                              [
                                {
                                  id: "comma",
                                  label: t.promptLayersJoinerComma,
                                },
                                {
                                  id: "newline",
                                  label: t.promptLayersJoinerNewline,
                                },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setPromptPanelLayerJoiner(opt.id)}
                                className={`rounded px-1.5 py-0.5 text-2xs transition ${
                                  promptPanelLayerJoiner === opt.id
                                    ? "bg-white/10 text-zinc-100"
                                    : "text-zinc-500 hover:text-zinc-300"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                            </div>
                            {mergedPreviewEyeButton}
                          </div>
                        </div>
                        <div className="overflow-hidden rounded-lg border border-white/8 bg-[#0f1116]">
                        <div className="px-2.5 py-2 font-mono text-2xs leading-relaxed break-words whitespace-pre-wrap text-indigo-200/90">
                          {promptPanelFinalPrompt || (
                            <span className="text-zinc-600">—</span>
                          )}
                          {promptPanelFinalNegativePrompt && (
                            <div className="mt-1.5 border-t border-dashed border-white/8 pt-1.5 text-zinc-400">
                              <div className="mb-1 font-sans text-2xs text-zinc-500">
                                {t.promptLayersNegativeDefault}
                              </div>
                              {promptPanelFinalNegativePrompt}
                            </div>
                          )}
                        </div>
                        </div>
                      </div>
                    ) : (
                      <>
                    <PromptLayersEditor
                      label={
                        mode === "inpaint" ? t.inpaintPromptLabel : t.promptLabel
                      }
                      layers={promptPanelPositiveLayers}
                      onChange={setPromptPanelPositiveLayers}
                      placeholder={
                        mode === "inpaint"
                          ? t.promptPlaceholderInpaint
                          : currentModel?.family === "anima"
                          ? t.promptPlaceholderAnima
                          : t.promptPlaceholderSdxl
                      }
                      labels={layerLabels}
                      textareaRef={promptTextareaRef}
                      dragLabel={t.promptLayersDrag}
                      active={activeLayerSection === "positive"}
                      onActivate={() => setActiveLayerSection("positive")}
                      onOpenContextMenu={openContextMenu}
                      onFeedback={showApplyFeedback}
                      headerRightExtra={mergedPreviewEyeButton}
                      headerLeftExtra={
                        <div
                          ref={promptHelpRef}
                          className="relative flex items-center"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setShowPromptHelp((v) => !v);
                            }}
                            aria-label={t.promptHelpTitle}
                            aria-expanded={showPromptHelp}
                            title={t.promptHelpTitle}
                            className={`inline-flex items-center justify-center rounded-full p-0.5 transition ${
                              showPromptHelp
                                ? "text-indigo-300"
                                : "text-zinc-500 hover:text-zinc-300"
                            }`}
                          >
                            <Info className="h-3.5 w-3.5" />
                          </button>

                          {showPromptHelp && (
                            <div className="absolute top-full left-0 z-40 mt-1.5 w-80 max-w-[calc(100vw-110px)] rounded-xl border border-white/10 bg-[#161922] p-3.5 shadow-2xl">
                              <div className="mb-2.5 flex items-center justify-between">
                                <span className="text-xs font-semibold text-white">
                                  {t.promptHelpTitle}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setShowPromptHelp(false)}
                                  className="text-zinc-400 hover:text-white"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <ul className="space-y-2 text-xs">
                                <li className="flex flex-col gap-0.5">
                                  <div className="flex items-center gap-1 font-mono text-2xs text-indigo-300">
                                    <span className="rounded bg-white/6 px-1.5 py-0.5">//</span>
                                    <span className="rounded bg-white/6 px-1.5 py-0.5">#</span>
                                    <span className="rounded bg-white/6 px-1.5 py-0.5">/* */</span>
                                  </div>
                                  <span className="text-zinc-400">
                                    {t.promptHelpComments}
                                  </span>
                                </li>
                                <li className="flex flex-col gap-0.5 border-t border-white/6 pt-2">
                                  <span className="w-fit rounded bg-white/6 px-1.5 py-0.5 font-mono text-2xs text-indigo-300">
                                    Ctrl + /
                                  </span>
                                  <span className="text-zinc-400">
                                    {t.promptHelpToggleComment}
                                  </span>
                                </li>
                                <li className="flex flex-col gap-0.5 border-t border-white/6 pt-2">
                                  <span className="w-fit rounded bg-white/6 px-1.5 py-0.5 font-mono text-2xs text-indigo-300">
                                    Ctrl + Enter
                                  </span>
                                  <span className="text-zinc-400">
                                    {t.promptHelpGenerate}
                                  </span>
                                </li>
                                <li className="flex flex-col gap-0.5 border-t border-white/6 pt-2">
                                  <span className="w-fit rounded bg-white/6 px-1.5 py-0.5 font-mono text-2xs text-indigo-300">
                                    (tag:1.2)
                                  </span>
                                  <span className="text-zinc-400">
                                    {t.promptHelpWeight}
                                  </span>
                                </li>
                                <li className="flex flex-col gap-0.5 border-t border-white/6 pt-2">
                                  <span className="w-fit rounded bg-white/6 px-1.5 py-0.5 font-mono text-2xs text-indigo-300">
                                    Ctrl + ↑ / ↓
                                  </span>
                                  <span className="text-zinc-400">
                                    {t.promptHelpWeightShortcut}
                                  </span>
                                </li>
                              </ul>
                            </div>
                          )}
                        </div>
                      }
                    />
                    <PromptLayersEditor
                      label={t.promptLayersNegativeDefault}
                      layers={promptPanelNegativeLayers}
                      onChange={setPromptPanelNegativeLayers}
                      placeholder={t.negativePlaceholder}
                      labels={layerLabels}
                      textareaRef={negativeTextareaRef}
                      dragLabel={t.promptLayersDrag}
                      active={activeLayerSection === "negative"}
                      onActivate={() => setActiveLayerSection("negative")}
                      onOpenContextMenu={openContextMenu}
                      onFeedback={showApplyFeedback}
                    />
                      </>
                    )}
                  </div>

                  {mode === "inpaint" && (
                    <div className="space-y-2.5 rounded-lg border border-white/8 bg-[#0c0d11]/80 p-3">
                      <div>
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="text-zinc-400">{t.inpaintStrength}</span>
                          <span className="font-mono text-zinc-200">
                            {inpaintStrength.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.2}
                          max={1}
                          step={0.05}
                          value={inpaintStrength}
                          onChange={(e) =>
                            setInpaintStrength(Number(e.target.value))
                          }
                          className="h-1 w-full cursor-pointer"
                        />
                        <p className="mt-1 text-xs text-zinc-500">
                          {t.inpaintStrengthHint}
                        </p>
                      </div>

                      <div className="border-t border-white/8 pt-2.5">
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="text-zinc-400">{t.maskFeather}</span>
                          <span className="font-mono text-zinc-200">
                            {inpaintMaskFeather}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={48}
                          step={2}
                          value={inpaintMaskFeather}
                          onChange={(e) =>
                            setInpaintMaskFeather(Number(e.target.value))
                          }
                          className="h-1 w-full cursor-pointer"
                        />
                        <p className="mt-1 text-xs text-zinc-500">
                          {t.maskFeatherHint}
                        </p>
                      </div>

                      <label className="flex cursor-pointer items-center justify-between border-t border-white/8 pt-2.5 text-xs text-zinc-300">
                        <span>{t.invertMask}</span>
                        <input
                          type="checkbox"
                          checked={inpaintInvertMask}
                          onChange={(e) =>
                            setInpaintInvertMask(e.target.checked)
                          }
                          className="h-3.5 w-3.5 accent-amber-500"
                        />
                      </label>
                      {inpaintInvertMask && (
                        <p className="text-xs text-amber-300/80">
                          {t.invertMaskHint}
                        </p>
                      )}

                      <label className="flex cursor-pointer items-center justify-between border-t border-white/8 pt-2.5 text-xs text-zinc-300">
                        <span>{t.vaeTilingLabel}</span>
                        <input
                          type="checkbox"
                          checked={vaeTiling}
                          onChange={(e) => setVaeTiling(e.target.checked)}
                          className="h-3.5 w-3.5 accent-indigo-500"
                        />
                      </label>
                    </div>
                  )}

                  {/* LoRAs */}
                  {(!mergedPreviewOnly || selectedLoras.length > 0) && (
                  <div className="rounded-lg border border-white/8 bg-[#0c0d11]/70 p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                        <Layers className="h-3.5 w-3.5 text-indigo-400" />
                        {t.loras}
                        {selectedLoras.length > 0 && (
                          <span className="rounded-full bg-indigo-500/20 px-1.5 py-0.5 text-xs text-indigo-300">
                            {selectedLoras.length}
                          </span>
                        )}
                      </span>
                      {!mergedPreviewOnly && selectedLoras.length > 0 && (
                        <button
                          onClick={() => setSelectedLoras([])}
                          className="text-xs text-zinc-500 hover:text-zinc-300"
                        >
                          {t.clear}
                        </button>
                      )}
                    </div>

                    {selectedLoras.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {selectedLoras.map((l) => {
                          const shortName = l.path
                            .split(/[\\/]/)
                            .pop()
                            ?.replace(/\.safetensors$/i, "");
                          const entry = loraEntryByPath.get(l.path);
                          const missing = entry?.missing === true;
                          const enabled = l.enabled !== false;
                          const displayName =
                            loraDisplayNames[l.path] ||
                            entry?.outputName?.trim() ||
                            shortName ||
                            l.path;
                          return (
                            <div
                              key={l.path}
                              className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 ${
                                missing
                                  ? "border-red-500/30 bg-red-500/5"
                                  : "border-white/6 bg-[#151821]"
                              } ${enabled ? "" : "opacity-55"}`}
                            >
                              {!mergedPreviewOnly && (
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={enabled}
                                  aria-label={`${displayName} ${enabled ? "on" : "off"}`}
                                  onClick={() =>
                                    setSelectedLoras((prev) =>
                                      prev.map((x) =>
                                        x.path === l.path
                                          ? { ...x, enabled: !enabled }
                                          : x,
                                      ),
                                    )
                                  }
                                  className={`relative h-4 w-7 shrink-0 rounded-full transition ${
                                    enabled ? "bg-indigo-500" : "bg-[#2c303b]"
                                  }`}
                                >
                                  <span
                                    className={`absolute top-0.5 h-3 w-3 rounded-full transition ${
                                      enabled
                                        ? "right-0.5 bg-white"
                                        : "left-0.5 bg-zinc-400"
                                    }`}
                                  />
                                </button>
                              )}
                              <span
                                className={`flex min-w-0 flex-1 items-center gap-1 truncate text-xs font-semibold ${
                                  missing
                                    ? "text-red-300 line-through"
                                    : enabled
                                      ? "text-zinc-200"
                                      : "text-zinc-500 line-through"
                                }`}
                                title={
                                  missing
                                    ? `${l.path} — ${t.loraMissingHint}`
                                    : l.path
                                }
                              >
                                {missing && (
                                  <span className="shrink-0 text-red-400 no-underline">
                                    ⚠
                                  </span>
                                )}
                                <span className="truncate">{displayName}</span>
                              </span>
                              {mergedPreviewOnly ? (
                                <span
                                  className={`shrink-0 font-mono text-2xs ${
                                    enabled ? "text-indigo-300" : "text-zinc-500"
                                  }`}
                                >
                                  {l.multiplier.toFixed(2)}
                                </span>
                              ) : (
                                <>
                                  <input
                                    type="range"
                                    min={-1.5}
                                    max={2}
                                    step={0.05}
                                    disabled={!enabled}
                                    value={l.multiplier}
                                    onChange={(e) =>
                                      setSelectedLoras((prev) =>
                                        prev.map((x) =>
                                          x.path === l.path
                                            ? { ...x, multiplier: Number(e.target.value) }
                                            : x
                                        )
                                      )
                                    }
                                    className="h-1 min-w-16 flex-1 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                  {enabled ? (
                                  <LoraWeightInput
                                    value={l.multiplier}
                                    onChange={(nextVal) =>
                                      setSelectedLoras((prev) =>
                                        prev.map((x) =>
                                          x.path === l.path
                                            ? { ...x, multiplier: nextVal }
                                            : x
                                        )
                                      )
                                    }
                                    className="w-12 shrink-0 rounded border border-white/8 bg-[#0c0d11] px-1 py-0.5 text-right font-mono text-2xs text-indigo-300 outline-none focus:border-indigo-400/60"
                                  />
                                  ) : (
                                    <span className="w-12 shrink-0 rounded border border-white/8 bg-[#0c0d11] px-1 py-0.5 text-right font-mono text-2xs text-zinc-500">
                                      {l.multiplier.toFixed(2)}
                                    </span>
                                  )}
                                  <button
                                    onClick={() => toggleLora(l.path)}
                                    className="shrink-0 text-zinc-500 hover:text-red-400"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {!mergedPreviewOnly && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowLoraBrowser(true);
                          if (loraEntries.length === 0) void loadLoraIndex(false);
                        }}
                        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-indigo-400/40 bg-indigo-500/8 px-2 py-1.5 text-xs text-indigo-200 transition hover:bg-indigo-500/15"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        {t.loraOpenBrowser}
                      </button>
                    )}
                  </div>
                  )}

                  {/* Dedicated Img2Img / ControlNet / Reference Controls */}
                  {mode === "img2img" && (
                    <div className="space-y-2.5">
                      {/* 1. Img2Img Init Image Denoising Card */}
                      <div
                        className={`rounded-lg border p-2.5 transition ${
                          useInitImage
                            ? "border-sky-400/40 bg-sky-500/[0.06]"
                            : "border-white/8 bg-[#0c0d11]/70"
                        }`}
                      >
                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                            <ImageIcon className="h-3.5 w-3.5 text-sky-400" />
                            {t.img2imgInitToggle}
                          </span>
                          <input
                            type="checkbox"
                            checked={useInitImage}
                            onChange={(e) => setUseInitImage(e.target.checked)}
                            className="h-3.5 w-3.5 accent-sky-500"
                          />
                        </label>
                        {useInitImage ? (
                          <div className="mt-2.5 space-y-1.5 border-t border-white/8 pt-2">
                            <div className="flex justify-between text-sm">
                              <span className="text-zinc-400">{t.strength}</span>
                              <span className="font-mono text-zinc-200">
                                {strength.toFixed(2)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.05}
                              max={1}
                              step={0.05}
                              value={strength}
                              onChange={(e) => setStrength(Number(e.target.value))}
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                        ) : (
                          <p className="mt-1.5 text-xs text-zinc-500">
                            {t.img2imgInitHint}
                          </p>
                        )}
                      </div>

                      {/* 2. ControlNet Card */}
                      <div
                        className={`rounded-lg border p-2.5 transition ${
                          controlEnabled
                            ? "border-fuchsia-400/45 bg-fuchsia-500/[0.06]"
                            : "border-white/8 bg-[#0c0d11]/70"
                        }`}
                      >
                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                            <Network className="h-3.5 w-3.5 text-fuchsia-400" />
                            {t.controlNetTitle}
                            {selectedControlNet?.isUnion && controlEnabled && (
                              <span className="rounded bg-fuchsia-500/20 px-1.5 py-0.2 text-2xs text-fuchsia-200">
                                Union
                              </span>
                            )}
                          </span>
                          <input
                            type="checkbox"
                            checked={controlEnabled}
                            onChange={(e) => setControlEnabled(e.target.checked)}
                            className="h-3.5 w-3.5 accent-fuchsia-500"
                          />
                        </label>

                        {controlEnabled && (
                          <div className="mt-2.5 space-y-2.5 border-t border-white/8 pt-2.5">
                            {currentModel && currentModel.family !== "sdxl" && (
                              <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-sm text-amber-200">
                                <span>{t.controlNetSdxlOnly}</span>
                                {groupedModels.sdxl.length > 0 && (
                                  <button
                                    onClick={() =>
                                      selectModel(groupedModels.sdxl[0], true)
                                    }
                                    className="shrink-0 rounded bg-amber-500/25 px-2 py-0.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/40"
                                  >
                                    {t.switchToSdxl}
                                  </button>
                                )}
                              </div>
                            )}

                            {parsedCatalog.controlNets.length === 0 ? (
                              <div className="text-sm text-zinc-500">
                                {t.noControlNetsFound}
                              </div>
                            ) : (
                              <>
                                <div>
                                  <span className="mb-1 block text-sm text-zinc-400">
                                    {t.controlNetModel}
                                  </span>
                                  <select
                                    value={controlNetId}
                                    onChange={(e) => {
                                      const id = e.target.value;
                                      setControlNetId(id);
                                      const opt = parsedCatalog.controlNets.find(
                                        (c) => c.id === id
                                      );
                                      if (opt && !opt.isUnion && opt.defaultType) {
                                        setControlType(opt.defaultType);
                                      }
                                    }}
                                    className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1.5 text-xs text-zinc-100 outline-none"
                                  >
                                    {parsedCatalog.controlNets.map((cn) => (
                                      <option key={cn.id} value={cn.id}>
                                        {cn.label}
                                        {cn.isUnion ? " ★" : ""}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <span className="mb-1 block text-sm text-zinc-400">
                                      {t.controlNetType}
                                    </span>
                                    <select
                                      value={controlType}
                                      onChange={(e) => setControlType(e.target.value)}
                                      className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-100 outline-none"
                                    >
                                      {CONTROL_TYPES.map((ct) => (
                                        <option key={ct.id} value={ct.id}>
                                          {ct.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <span className="mb-1 block text-sm text-zinc-400">
                                      {t.controlNetPreprocessor}
                                    </span>
                                    <select
                                      value={controlPreprocessor}
                                      onChange={(e) =>
                                        setControlPreprocessor(
                                          e.target.value as ControlPreprocessor
                                        )
                                      }
                                      className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-100 outline-none"
                                    >
                                      <option value="none">{t.prepNone}</option>
                                      <option value="canny">{t.prepCanny}</option>
                                      <option value="invert_lineart">
                                        {t.prepInvertLineart}
                                      </option>
                                      <option value="scribble">{t.prepScribble}</option>
                                      <option value="depth">{t.prepDepth}</option>
                                    </select>
                                  </div>
                                </div>

                                {controlPreprocessor === "depth" &&
                                  effectivePreprocessors &&
                                  !effectivePreprocessors.depth && (
                                    <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-200">
                                      <span className="min-w-0">
                                        {t.depthModelMissing}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => openSettings("paths")}
                                        className="shrink-0 rounded bg-amber-500/25 px-2 py-0.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/40"
                                      >
                                        {t.settings}
                                      </button>
                                    </div>
                                  )}

                                {controlPreprocessor === "depth" &&
                                  effectivePreprocessors?.depth &&
                                  (controlPreprocessPending ||
                                    controlPreprocessError) && (
                                    <div
                                      className={`rounded-md border px-2 py-1.5 text-xs ${
                                        controlPreprocessError
                                          ? "border-red-500/30 bg-red-500/10 text-red-300"
                                          : "border-fuchsia-400/30 bg-fuchsia-500/10 text-fuchsia-200"
                                      }`}
                                    >
                                      {controlPreprocessError ||
                                        t.depthProcessing}
                                    </div>
                                  )}

                                {controlPreprocessor === "canny" && (
                                  <div className="grid grid-cols-2 gap-2 rounded-md border border-white/6 bg-black/25 p-2">
                                    <div>
                                      <div className="mb-0.5 flex justify-between text-xs text-zinc-400">
                                        <span>{t.cannyLow}</span>
                                        <span className="font-mono">{cannyLow}</span>
                                      </div>
                                      <input
                                        type="range"
                                        min={10}
                                        max={200}
                                        value={cannyLow}
                                        onChange={(e) =>
                                          setCannyLow(Number(e.target.value))
                                        }
                                        className="h-1 w-full cursor-pointer"
                                      />
                                    </div>
                                    <div>
                                      <div className="mb-0.5 flex justify-between text-xs text-zinc-400">
                                        <span>{t.cannyHigh}</span>
                                        <span className="font-mono">{cannyHigh}</span>
                                      </div>
                                      <input
                                        type="range"
                                        min={40}
                                        max={300}
                                        value={cannyHigh}
                                        onChange={(e) =>
                                          setCannyHigh(Number(e.target.value))
                                        }
                                        className="h-1 w-full cursor-pointer"
                                      />
                                    </div>
                                  </div>
                                )}

                                <div>
                                  <div className="mb-1 flex justify-between text-sm">
                                    <span className="text-zinc-400">
                                      {t.controlNetStrength}
                                    </span>
                                    <span className="font-mono text-zinc-200">
                                      {controlStrength.toFixed(2)}
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    min={0.1}
                                    max={1.5}
                                    step={0.05}
                                    value={controlStrength}
                                    onChange={(e) =>
                                      setControlStrength(Number(e.target.value))
                                    }
                                    className="h-1 w-full cursor-pointer"
                                  />
                                </div>

                                {/* Control Source: Draft Canvas vs Separate Guide */}
                                <div className="space-y-1.5">
                                  <div className="grid grid-cols-2 gap-1 rounded-md border border-white/8 bg-[#0c0d11] p-0.5 text-xs">
                                    <button
                                      onClick={() => setControlUseSeparate(false)}
                                      className={`rounded py-1 font-medium transition ${
                                        !controlUseSeparate
                                          ? "bg-white/12 text-white"
                                          : "text-zinc-500 hover:text-zinc-300"
                                      }`}
                                    >
                                      {t.controlNetSourceCanvas}
                                    </button>
                                    <button
                                      onClick={() => setControlUseSeparate(true)}
                                      className={`rounded py-1 font-medium transition ${
                                        controlUseSeparate
                                          ? "bg-white/12 text-white"
                                          : "text-zinc-500 hover:text-zinc-300"
                                      }`}
                                    >
                                      {t.controlNetSourceSeparate}
                                    </button>
                                  </div>

                                  {controlUseSeparate && (
                                    <div>
                                      <input
                                        ref={separateCtrlInputRef}
                                        type="file"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(e) => {
                                          const f = e.target.files?.[0];
                                          if (!f) return;
                                          const reader = new FileReader();
                                          reader.onload = () => {
                                            if (typeof reader.result === "string") {
                                              setSeparateControlUrl(reader.result);
                                            }
                                          };
                                          reader.readAsDataURL(f);
                                          e.target.value = "";
                                        }}
                                      />
                                      {separateControlUrl ? (
                                        <div className="relative overflow-hidden rounded-md border border-white/10">
                                          <img
                                            src={separateControlUrl}
                                            alt="Control guide"
                                            className="max-h-24 w-full bg-black/50 object-contain"
                                          />
                                          <button
                                            onClick={() => setSeparateControlUrl(null)}
                                            className="absolute top-1 right-1 rounded bg-black/75 p-0.5 text-zinc-200 hover:bg-red-500/80"
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          onClick={() =>
                                            separateCtrlInputRef.current?.click()
                                          }
                                          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-white/15 py-2.5 text-sm text-zinc-400 hover:border-fuchsia-400/50 hover:text-zinc-200"
                                        >
                                          <Upload className="h-3.5 w-3.5" />
                                          {t.controlNetUploadGuide}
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

                      {/* 3. Multi-Image Reference Card (Anima Edit / Qwen Image Edit) */}
                      <div className="rounded-lg border border-white/8 bg-[#0c0d11]/70 p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                            <Images className="h-3.5 w-3.5 text-violet-400" />
                            {t.refImagesTitle}
                            {refImages.length > 0 && (
                              <span className="rounded-full bg-violet-500/20 px-1.5 py-0.2 text-xs text-violet-200">
                                {refImages.length}
                              </span>
                            )}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {refImages.length > 0 && (
                              <button
                                onClick={() => setRefImages([])}
                                className="text-xs text-zinc-500 hover:text-zinc-300"
                              >
                                {t.clear}
                              </button>
                            )}
                            <button
                              onClick={() => refImageInputRef.current?.click()}
                              className="inline-flex items-center gap-1 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-zinc-200 hover:border-violet-400/40"
                            >
                              <Plus className="h-3 w-3" /> {t.addRefImage}
                            </button>
                          </div>
                        </div>
                        <input
                          ref={refImageInputRef}
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            const files = Array.from(e.target.files ?? []);
                            files.forEach((f) => {
                              const reader = new FileReader();
                              reader.onload = () => {
                                if (typeof reader.result === "string") {
                                  setRefImages((prev) =>
                                    prev.length < 4
                                      ? [...prev, reader.result as string]
                                      : prev
                                  );
                                }
                              };
                              reader.readAsDataURL(f);
                            });
                            e.target.value = "";
                          }}
                        />
                        {refImages.length > 0 ? (
                          <div className="mt-2 grid grid-cols-4 gap-1.5">
                            {refImages.map((src, idx) => (
                              <div
                                key={idx}
                                className="relative aspect-square overflow-hidden rounded border border-white/10 bg-black/40"
                              >
                                <img
                                  src={src}
                                  alt={`Ref ${idx + 1}`}
                                  className="h-full w-full object-cover"
                                />
                                <button
                                  onClick={() =>
                                    setRefImages((prev) =>
                                      prev.filter((_, i) => i !== idx)
                                    )
                                  }
                                  className="absolute top-0.5 right-0.5 rounded bg-black/75 p-0.5 text-zinc-200 hover:bg-red-500"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-zinc-500">
                            {t.refImagesHint}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* CREATE / IMG2IMG -> PARAMS TAB */}
              {(mode === "create" || mode === "img2img") && createTab === "params" && (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium tracking-wide text-zinc-400 uppercase">
                        {t.aspectAndSize}
                      </label>
                      <button
                        onClick={() => {
                          setWidth(height);
                          setHeight(width);
                        }}
                        className="inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-zinc-200"
                      >
                        <ArrowLeftRight className="h-3 w-3" /> {t.swap}
                      </button>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {SIZE_PRESETS.map((p) => {
                        const active = width === p.w && height === p.h;
                        return (
                          <button
                            key={p.label}
                            onClick={() => {
                              setWidth(p.w);
                              setHeight(p.h);
                            }}
                            title={p.sub}
                            className={`rounded-md border py-1.5 text-center transition ${
                              active
                                ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                                : "border-white/8 bg-[#0c0d11] text-zinc-400 hover:border-white/15 hover:text-zinc-200"
                            }`}
                          >
                            <div className="text-sm font-semibold">
                              {p.label}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex items-center gap-2 rounded-md border border-white/8 bg-[#0c0d11] px-2.5 py-1.5">
                        <span className="text-sm text-zinc-500">W</span>
                        <input
                          type="number"
                          step={64}
                          min={256}
                          max={2048}
                          value={width}
                          onChange={(e) =>
                            setWidth(Number(e.target.value) || 1024)
                          }
                          className="w-full bg-transparent font-mono text-xs text-zinc-100 outline-none"
                        />
                      </div>
                      <div className="flex items-center gap-2 rounded-md border border-white/8 bg-[#0c0d11] px-2.5 py-1.5">
                        <span className="text-sm text-zinc-500">H</span>
                        <input
                          type="number"
                          step={64}
                          min={256}
                          max={2048}
                          value={height}
                          onChange={(e) =>
                            setHeight(Number(e.target.value) || 1024)
                          }
                          className="w-full bg-transparent font-mono text-xs text-zinc-100 outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 border-t border-white/8 pt-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="text-zinc-400">{t.steps}</span>
                          <span className="font-mono text-zinc-200">{steps}</span>
                        </div>
                        <input
                          type="range"
                          min={4}
                          max={50}
                          value={steps}
                          onChange={(e) => setSteps(Number(e.target.value))}
                          className="h-1 w-full cursor-pointer"
                        />
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-xs">
                          <span className="text-zinc-400">{t.cfg}</span>
                          <span className="font-mono text-zinc-200">
                            {cfgScale.toFixed(1)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={12}
                          step={0.5}
                          value={cfgScale}
                          onChange={(e) => setCfgScale(Number(e.target.value))}
                          className="h-1 w-full cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="mb-1 block text-sm text-zinc-500">
                          {t.sampler}
                        </span>
                        <select
                          value={samplingMethod}
                          onChange={(e) => setSamplingMethod(e.target.value)}
                          className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1.5 text-xs text-zinc-100 outline-none"
                        >
                          {samplers.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <span className="mb-1 block text-sm text-zinc-500">
                          {t.scheduler}
                        </span>
                        <select
                          value={scheduler}
                          onChange={(e) => setScheduler(e.target.value)}
                          className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1.5 text-xs text-zinc-100 outline-none"
                        >
                          {schedulers.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2">
                        <span className="mb-1 block text-sm text-zinc-500">
                          {t.seedLabel}
                        </span>
                        <div className="flex gap-1">
                          <input
                            type="number"
                            value={seed}
                            onChange={(e) => setSeed(Number(e.target.value))}
                            className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 font-mono text-xs text-zinc-100 outline-none"
                          />
                          <button
                            onClick={() => setSeed(-1)}
                            className="rounded-md border border-white/10 bg-[#0c0d11] px-2 text-zinc-400 hover:text-white"
                            title={t.randomSeed}
                          >
                            <Dices className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div>
                        <span className="mb-1 block text-sm text-zinc-500">
                          {t.batch}
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          value={batchCount}
                          onChange={(e) =>
                            setBatchCount(
                              Math.max(1, Math.min(8, Number(e.target.value) || 1))
                            )
                          }
                          className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 font-mono text-xs text-zinc-100 outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="mb-1 block text-sm text-zinc-500">
                          {t.livePreview}
                        </span>
                        <select
                          value={previewMode}
                          onChange={(e) => {
                            const next = normalizePreviewMode(e.target.value, "proj");
                            setPreviewMode(next);
                            persistUiPrefs({ previewMode: next });
                          }}
                          className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-100 outline-none"
                        >
                          <option value="proj">{t.previewProj}</option>
                          <option value="tae">{t.previewTae}</option>
                          <option value="none">{t.previewOff}</option>
                          <option value="vae">{t.previewVae}</option>
                        </select>
                      </div>
                      {(currentModel?.family === "sdxl" ||
                        currentModel?.family === "sd1") && (
                        <div>
                          <span className="mb-1 block text-sm text-zinc-500">
                            {t.clipSkip}
                          </span>
                          <input
                            type="number"
                            min={-1}
                            max={4}
                            value={clipSkip}
                            onChange={(e) => setClipSkip(Number(e.target.value))}
                            className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 font-mono text-xs text-zinc-100 outline-none"
                          />
                        </div>
                      )}
                    </div>
                    {previewMode === "tae" && (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-white/8 bg-[#0c0d11] px-2.5 py-1.5 text-xs">
                        {effectiveSlots.tae ? (
                          <span
                            className="truncate text-zinc-400"
                            title={effectiveSlots.tae}
                          >
                            TAESD:{" "}
                            <span className="font-mono text-zinc-200">
                              {parsedCatalog.taes.find(
                                (f) => f.id === effectiveSlots.tae
                              )?.name ?? effectiveSlots.tae}
                            </span>
                          </span>
                        ) : (
                          <span className="text-amber-400/90">
                            {t.taeMissingHint}
                          </span>
                        )}
                        {currentModel?.componentSlotIds.includes("tae") && (
                          <button
                            type="button"
                            onClick={() => setShowComponents(true)}
                            className="shrink-0 text-indigo-400 hover:text-indigo-300"
                          >
                            {t.components}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Seamless Texture (Circular Padding) & VAE Tiling */}
                    <div className="space-y-2.5 border-t border-white/8 pt-3">
                      <div>
                        <span className="mb-1.5 block text-sm text-zinc-400">
                          {t.seamlessTiling}
                        </span>
                        <div className="grid grid-cols-4 gap-1 rounded-md border border-white/8 bg-[#0c0d11] p-0.5 text-xs">
                          {(
                            [
                              ["none", t.seamlessOff],
                              ["both", t.seamlessBoth],
                              ["x", t.seamlessX],
                              ["y", t.seamlessY],
                            ] as [CircularMode, string][]
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => setCircularMode(id)}
                              className={`rounded py-1 font-medium transition ${
                                circularMode === id
                                  ? id === "none"
                                    ? "bg-white/12 text-white"
                                    : "bg-teal-500/25 text-teal-200 ring-1 ring-teal-400/40"
                                  : "text-zinc-500 hover:text-zinc-300"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <p className="mt-1 text-xs text-zinc-500">
                          {t.seamlessHint}
                        </p>
                      </div>

                      <div className="rounded-md border border-white/8 bg-[#0c0d11] px-2.5 py-2">
                        <label className="flex cursor-pointer items-center justify-between text-xs text-zinc-200">
                          <span>{t.vaeTilingLabel}</span>
                          <input
                            type="checkbox"
                            checked={vaeTiling}
                            onChange={(e) => setVaeTiling(e.target.checked)}
                            className="h-3.5 w-3.5 accent-indigo-500"
                          />
                        </label>
                        <p className="mt-1 text-xs text-zinc-500">
                          {t.vaeTilingHint}
                        </p>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* CREATE / IMG2IMG -> ENHANCE TAB (Hires Fix, Face Fix, Hand Fix) */}
              {(mode === "create" || mode === "img2img") && createTab === "enhance" && (
                <div className="space-y-2.5">
                  {/* Hires Fix Card */}
                  <div
                    className={`rounded-lg border p-3 transition ${
                      hires.enabled
                        ? "border-indigo-400/40 bg-indigo-500/[0.06]"
                        : "border-white/8 bg-[#0c0d11]/70"
                    }`}
                  >
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="flex items-center gap-2 text-xs font-medium text-zinc-100">
                        <Maximize2 className="h-3.5 w-3.5 text-indigo-400" />
                        {t.hiresFix}
                      </span>
                      <input
                        type="checkbox"
                        checked={hires.enabled}
                        onChange={(e) =>
                          setHires({ ...hires, enabled: e.target.checked })
                        }
                        className="h-3.5 w-3.5 accent-indigo-500"
                      />
                    </label>
                    {hires.enabled && (
                      <div className="mt-3 space-y-2.5 border-t border-white/8 pt-2.5">
                        <div>
                          <span className="mb-1 block text-sm text-zinc-400">
                            {t.upscaler}
                          </span>
                          <select
                            value={hires.upscaler}
                            onChange={(e) =>
                              setHires({ ...hires, upscaler: e.target.value })
                            }
                            className="w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-100"
                          >
                            {hiresUpscalers.map((u) => (
                              <option key={u.name} value={u.name}>
                                {u.name} {u.model ? "(Model)" : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.scale}</span>
                              <span className="font-mono text-zinc-200">
                                {hires.scale.toFixed(2)}×
                              </span>
                            </div>
                            <input
                              type="range"
                              min={1.25}
                              max={2.0}
                              step={0.05}
                              value={hires.scale}
                              onChange={(e) =>
                                setHires({
                                  ...hires,
                                  scale: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.denoise}</span>
                              <span className="font-mono text-zinc-200">
                                {hires.denoisingStrength.toFixed(2)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.2}
                              max={0.75}
                              step={0.05}
                              value={hires.denoisingStrength}
                              onChange={(e) =>
                                setHires({
                                  ...hires,
                                  denoisingStrength: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                        </div>
                        <div>
                          <div className="mb-1 flex justify-between text-sm">
                            <span className="text-zinc-400">{t.secondPassSteps}</span>
                            <span className="font-mono text-zinc-200">
                              {hires.steps}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={6}
                            max={30}
                            value={hires.steps}
                            onChange={(e) =>
                              setHires({
                                ...hires,
                                steps: Number(e.target.value),
                              })
                            }
                            className="h-1 w-full cursor-pointer"
                          />
                        </div>
                        <div className="text-xs text-zinc-500">
                          {t.outputApprox} {Math.round((width * hires.scale) / 64) * 64}×
                          {Math.round((height * hires.scale) / 64) * 64}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Face Fix Card */}
                  <div
                    className={`rounded-lg border p-3 transition ${
                      faceFix.enabled
                        ? "border-indigo-400/40 bg-indigo-500/[0.06]"
                        : "border-white/8 bg-[#0c0d11]/70"
                    }`}
                  >
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="flex items-center gap-2 text-xs font-medium text-zinc-100">
                        <ScanFace className="h-3.5 w-3.5 text-emerald-400" />
                        {t.faceFix}
                      </span>
                      <input
                        type="checkbox"
                        checked={faceFix.enabled}
                        disabled={installedFaceModels.length === 0}
                        onChange={(e) =>
                          setFaceFix({ ...faceFix, enabled: e.target.checked })
                        }
                        className="h-3.5 w-3.5 accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                      />
                    </label>
                    {installedFaceModels.length > 0 ? (
                      <select
                        value={
                          faceFix.model &&
                          installedFaceModels.some((m) => m.id === faceFix.model)
                            ? faceFix.model
                            : installedFaceModels[0].id
                        }
                        onChange={(e) =>
                          setFaceFix((p) => ({ ...p, model: e.target.value }))
                        }
                        className="mt-2 w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-indigo-400/60"
                      >
                        {installedFaceModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="mt-2 text-2xs text-amber-300/90">
                        {t.detailerNoModels}
                      </div>
                    )}
                    {faceFix.enabled && (
                      <div className="mt-3 space-y-2.5 border-t border-white/8 pt-2.5">
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.denoise}</span>
                              <span className="font-mono text-zinc-200">
                                {faceFix.denoisingStrength.toFixed(2)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.2}
                              max={0.65}
                              step={0.02}
                              value={faceFix.denoisingStrength}
                              onChange={(e) =>
                                setFaceFix({
                                  ...faceFix,
                                  denoisingStrength: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.steps}</span>
                              <span className="font-mono text-zinc-200">
                                {faceFix.steps}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={8}
                              max={30}
                              value={faceFix.steps}
                              onChange={(e) =>
                                setFaceFix({
                                  ...faceFix,
                                  steps: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                        </div>
                        <DetailerPromptInput
                          layers={positiveLayers}
                          layerIds={faceFix.promptLayerIds ?? []}
                          onChangeLayerIds={(ids) =>
                            setFaceFix((p) => ({ ...p, promptLayerIds: ids }))
                          }
                          value={faceFix.promptOverride}
                          onChangeValue={(v) =>
                            setFaceFix((p) => ({ ...p, promptOverride: v }))
                          }
                          placeholder={t.optionalFacePrompt}
                          labels={{
                            addLayer: t.detailerAddLayer,
                            pickLayers: t.detailerPickLayers,
                            customText: t.detailerCustomText,
                            removeLayer: t.detailerRemoveLayer,
                          }}
                          tone="face"
                        />
                      </div>
                    )}
                  </div>

                  {/* Hand Fix Card */}
                  <div
                    className={`rounded-lg border p-3 transition ${
                      handFix.enabled
                        ? "border-indigo-400/40 bg-indigo-500/[0.06]"
                        : "border-white/8 bg-[#0c0d11]/70"
                    }`}
                  >
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="flex items-center gap-2 text-xs font-medium text-zinc-100">
                        <Hand className="h-3.5 w-3.5 text-amber-400" />
                        {t.handFix}
                      </span>
                      <input
                        type="checkbox"
                        checked={handFix.enabled}
                        disabled={installedHandModels.length === 0}
                        onChange={(e) =>
                          setHandFix({ ...handFix, enabled: e.target.checked })
                        }
                        className="h-3.5 w-3.5 accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                      />
                    </label>
                    {installedHandModels.length > 0 ? (
                      <select
                        value={
                          handFix.model &&
                          installedHandModels.some((m) => m.id === handFix.model)
                            ? handFix.model
                            : installedHandModels[0].id
                        }
                        onChange={(e) =>
                          setHandFix((p) => ({ ...p, model: e.target.value }))
                        }
                        className="mt-2 w-full rounded-md border border-white/10 bg-[#0c0d11] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-indigo-400/60"
                      >
                        {installedHandModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="mt-2 text-2xs text-amber-300/90">
                        {t.detailerNoModels}
                      </div>
                    )}
                    {handFix.enabled && (
                      <div className="mt-3 space-y-2.5 border-t border-white/8 pt-2.5">
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.denoise}</span>
                              <span className="font-mono text-zinc-200">
                                {handFix.denoisingStrength.toFixed(2)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.2}
                              max={0.65}
                              step={0.02}
                              value={handFix.denoisingStrength}
                              onChange={(e) =>
                                setHandFix({
                                  ...handFix,
                                  denoisingStrength: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                          <div>
                            <div className="mb-1 flex justify-between text-sm">
                              <span className="text-zinc-400">{t.steps}</span>
                              <span className="font-mono text-zinc-200">
                                {handFix.steps}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={8}
                              max={30}
                              value={handFix.steps}
                              onChange={(e) =>
                                setHandFix({
                                  ...handFix,
                                  steps: Number(e.target.value),
                                })
                              }
                              className="h-1 w-full cursor-pointer"
                            />
                          </div>
                        </div>
                        <DetailerPromptInput
                          layers={positiveLayers}
                          layerIds={handFix.promptLayerIds ?? []}
                          onChangeLayerIds={(ids) =>
                            setHandFix((p) => ({ ...p, promptLayerIds: ids }))
                          }
                          value={handFix.promptOverride}
                          onChangeValue={(v) =>
                            setHandFix((p) => ({ ...p, promptOverride: v }))
                          }
                          placeholder={t.optionalHandPrompt}
                          labels={{
                            addLayer: t.detailerAddLayer,
                            pickLayers: t.detailerPickLayers,
                            customText: t.detailerCustomText,
                            removeLayer: t.detailerRemoveLayer,
                          }}
                          tone="hand"
                        />
                      </div>
                    )}
                  </div>

                </div>
              )}

              {/* REFINE WORKBENCH SIDEBAR */}
              {mode === "refine" && refineTab === "refine" && (
                <div className="space-y-3">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {t.refineTitle}
                    </div>
                    <p className="mt-1 text-sm text-zinc-400">
                      {t.refineDesc}
                    </p>
                  </div>

                  <div className="rounded-lg border border-white/8 bg-[#0c0d11] px-3 py-2.5">
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="flex items-center gap-2 text-xs text-zinc-200">
                        <ScanFace className="h-4 w-4 text-emerald-400" />
                        {t.fixFacesYolo}
                      </span>
                      <input
                        type="checkbox"
                        checked={refineFace}
                        disabled={installedFaceModels.length === 0}
                        onChange={(e) => setRefineFace(e.target.checked)}
                        className="accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                      />
                    </label>
                    {refineFace &&
                      (installedFaceModels.length > 0 ? (
                        <select
                          value={resolvedRefineFaceModel}
                          onChange={(e) => setRefineFaceModel(e.target.value)}
                          className="mt-2 w-full rounded-md border border-white/10 bg-[#141720] px-2 py-1 text-xs text-zinc-100"
                        >
                          {installedFaceModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="mt-2 text-2xs text-amber-300/90">
                          {t.detailerNoModels}
                        </div>
                      ))}
                    {refineFace && (
                      <DetailerPromptInput
                        layers={refinePositiveLayers}
                        layerIds={refineFacePromptLayerIds}
                        onChangeLayerIds={setRefineFacePromptLayerIds}
                        value={refineFacePromptOverride}
                        onChangeValue={setRefineFacePromptOverride}
                        placeholder={t.optionalFacePrompt}
                        labels={{
                          addLayer: t.detailerAddLayer,
                          pickLayers: t.detailerPickLayers,
                          customText: t.detailerCustomText,
                          removeLayer: t.detailerRemoveLayer,
                        }}
                        tone="face"
                      />
                    )}
                  </div>

                  <div className="rounded-lg border border-white/8 bg-[#0c0d11] px-3 py-2.5">
                    <label className="flex cursor-pointer items-center justify-between">
                      <span className="flex items-center gap-2 text-xs text-zinc-200">
                        <Hand className="h-4 w-4 text-amber-400" />
                        {t.fixHandsYolo}
                      </span>
                      <input
                        type="checkbox"
                        checked={refineHand}
                        disabled={installedHandModels.length === 0}
                        onChange={(e) => setRefineHand(e.target.checked)}
                        className="accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                      />
                    </label>
                    {refineHand &&
                      (installedHandModels.length > 0 ? (
                        <select
                          value={resolvedRefineHandModel}
                          onChange={(e) => setRefineHandModel(e.target.value)}
                          className="mt-2 w-full rounded-md border border-white/10 bg-[#141720] px-2 py-1 text-xs text-zinc-100"
                        >
                          {installedHandModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="mt-2 text-2xs text-amber-300/90">
                          {t.detailerNoModels}
                        </div>
                      ))}
                    {refineHand && (
                      <DetailerPromptInput
                        layers={refinePositiveLayers}
                        layerIds={refineHandPromptLayerIds}
                        onChangeLayerIds={setRefineHandPromptLayerIds}
                        value={refineHandPromptOverride}
                        onChangeValue={setRefineHandPromptOverride}
                        placeholder={t.optionalHandPrompt}
                        labels={{
                          addLayer: t.detailerAddLayer,
                          pickLayers: t.detailerPickLayers,
                          customText: t.detailerCustomText,
                          removeLayer: t.detailerRemoveLayer,
                        }}
                        tone="hand"
                      />
                    )}
                  </div>

                  <div className="rounded-lg border border-white/8 bg-[#0c0d11] p-3">
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                      {t.standaloneUpscale}
                    </label>
                    <select
                      value={refineUpscaler}
                      onChange={(e) => setRefineUpscaler(e.target.value)}
                      className="w-full rounded-md border border-white/10 bg-[#141720] px-2.5 py-1.5 text-xs text-zinc-100"
                    >
                      <option value="None">{t.keepResolution}</option>
                      {modelUpscalers.map((u) => (
                        <option key={u.name} value={u.name}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {(refineFace || refineHand) && (
                    <div className="rounded-lg border border-white/8 bg-[#0c0d11] p-3">
                      <div className="mb-1 flex justify-between text-xs">
                        <span className="text-zinc-400">{t.detailDenoise}</span>
                        <span className="font-mono text-zinc-200">
                          {faceFix.denoisingStrength.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={0.65}
                        step={0.02}
                        value={faceFix.denoisingStrength}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setFaceFix((p) => ({ ...p, denoisingStrength: v }));
                          setHandFix((p) => ({
                            ...p,
                            denoisingStrength: Math.min(0.65, v + 0.04),
                          }));
                        }}
                        className="h-1 w-full cursor-pointer"
                      />
                    </div>
                  )}

                </div>
              )}
            </div>

            {/* Pinned Bottom Action Footer */}
            <div className="space-y-2 border-t border-white/8 bg-[#12141a] p-3">
              {/* Active Summary Badges (always visible across tabs) */}
              {(mode === "create" || mode === "img2img") &&
                (selectedLoras.length > 0 ||
                  hires.enabled ||
                  faceFix.enabled ||
                  handFix.enabled ||
                  vaeTiling ||
                  circularMode !== "none" ||
                  (mode === "img2img" &&
                    ((useInitImage && draftCanvasDataUrl) ||
                      controlEnabled ||
                      refImages.length > 0))) && (
                  <div className="flex flex-wrap gap-1">
                    {selectedLoras.length > 0 && (
                      <span className="rounded bg-white/6 px-1.5 py-0.5 text-xs text-zinc-300">
                        {selectedLoras.length} LoRA
                        {selectedLoras.length > 1 ? "s" : ""}
                      </span>
                    )}
                    {mode === "img2img" && useInitImage && draftCanvasDataUrl && (
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-xs text-sky-200">
                        {t.img2img} {strength.toFixed(2)}
                      </span>
                    )}
                    {mode === "img2img" && controlEnabled && (
                      <span className="rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-xs text-fuchsia-200">
                        CN: {controlType} {controlStrength.toFixed(2)}
                      </span>
                    )}
                    {mode === "img2img" && refImages.length > 0 && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-xs text-violet-200">
                        Ref×{refImages.length}
                      </span>
                    )}
                    {hires.enabled && (
                      <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-xs text-indigo-200">
                        {t.hiresFix} {hires.scale.toFixed(2)}×
                      </span>
                    )}
                    {faceFix.enabled && (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-xs text-emerald-200">
                        {t.faceFix}
                      </span>
                    )}
                    {handFix.enabled && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-xs text-amber-200">
                        {t.handFix}
                      </span>
                    )}
                    {circularMode !== "none" && (
                      <span className="rounded bg-teal-500/20 px-1.5 py-0.5 text-xs text-teal-200">
                        Tile:{circularMode.toUpperCase()}
                      </span>
                    )}
                    {vaeTiling && (
                      <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-xs text-cyan-200">
                        VAE Tile
                      </span>
                    )}
                  </div>
                )}

              {/* Generation Queue Strip (shown only when jobs are waiting) */}
              {genQueue.length > 0 && mode !== "refine" && (
                <div className="mb-2 rounded-lg border border-indigo-400/25 bg-indigo-500/8">
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setShowQueueList((v) => !v)}
                      className="flex items-center gap-1.5 font-medium text-indigo-200 hover:text-white"
                    >
                      <ListOrdered className="h-3.5 w-3.5 text-indigo-300" />
                      <span>
                        {t.queuedJobs} ({genQueue.length})
                      </span>
                      {showQueueList ? (
                        <ChevronDown className="h-3 w-3 text-indigo-300/80" />
                      ) : (
                        <ChevronRight className="h-3 w-3 text-indigo-300/80" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGenQueue([]);
                        setShowQueueList(false);
                      }}
                      className="text-xs text-zinc-400 hover:text-red-300"
                    >
                      {t.clearQueue}
                    </button>
                  </div>
                  {showQueueList && (
                    <div className="max-h-36 divide-y divide-white/6 overflow-y-auto border-t border-white/8 px-2 py-1">
                      {genQueue.map((q, idx) => (
                        <div
                          key={q.id}
                          className="flex items-center gap-2 py-1 text-xs"
                        >
                          <span className="shrink-0 font-mono text-zinc-500">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-zinc-200">
                              {q.req.prompt}
                            </div>
                            <div className="truncate text-2xs text-zinc-500">
                              {q.req.modelLabel} · {q.req.width}×{q.req.height}
                              {q.req.batchCount > 1 ? ` ×${q.req.batchCount}` : ""}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setGenQueue((prev) =>
                                prev.filter((item) => item.id !== q.id)
                              )
                            }
                            className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                            aria-label="Remove from queue"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {mode === "refine" ? (
                <>
                <button
                  type="button"
                  onClick={handleDetectDetailerCrops}
                  disabled={
                    !activeItem ||
                    cropsBusy ||
                    refineBusy ||
                    isBusy ||
                    !(refineFace || refineHand)
                  }
                  className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    detailerCrops
                      ? "border-indigo-400/40 bg-indigo-500/15 text-indigo-200"
                      : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {cropsBusy && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  {t.previewCrops}
                </button>
                <button
                  onClick={handleRunRefine}
                  disabled={
                    !activeItem ||
                    isBusy ||
                    unloadingModel ||
                    serverStatus.state !== "ready"
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-500 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 transition hover:bg-indigo-400 disabled:opacity-40"
                >
                  {refineBusy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t.refining}
                    </>
                  ) : (
                    <>
                      <Wand2 className="h-3.5 w-3.5" />
                      {t.runRefinePass}
                    </>
                  )}
                </button>
                </>
              ) : isBusy ? (
                <div className="flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={handleGenerate}
                    disabled={serverStatus.state !== "ready" || !currentModel}
                    className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-500 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{t.addToQueue}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCancel}
                    disabled={Boolean(postProcessStage) || mcpRunning}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-red-500/90 px-3 py-2.5 text-xs font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
                    title={
                      postProcessStage
                        ? formatPostProcessStage(postProcessStage, t)
                        : `${t.cancel} (${formatJobStage(jobStage, jobStagePass, t) || t.working})`
                    }
                  >
                    {postProcessStage ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3 w-3 fill-current" />
                    )}
                    {t.cancel}
                  </button>
                </div>
              ) : (
                <button
                  onClick={handleGenerate}
                  disabled={serverStatus.state !== "ready" || !currentModel}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-500 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {mode === "inpaint" ? (
                    <>
                      <Paintbrush className="h-3.5 w-3.5" />{" "}
                      {inpaintHasExpansion ? t.outpaintAction : t.inpaintMasked}
                    </>
                  ) : mode === "img2img" ? (
                    <>
                      <ImagePlus className="h-3.5 w-3.5" /> {t.generateFromDraft}
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" /> {t.generate}
                    </>
                  )}
                </button>
              )}
            </div>
          </aside>
          {/* Draggable Split Handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t.dragToResize}
            title={t.dragToResize}
            onPointerDown={startSidebarResize}
            onDoubleClick={() => {
              const next = clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
              setSidebarWidth(next);
              persistUiPrefs({ sidebarWidth: next });
            }}
            className="group relative flex w-1.5 shrink-0 cursor-col-resize select-none items-center justify-center bg-[#0a0b0e]"
          >
            <div
              className={`h-full w-px transition-colors ${
                resizingSidebar
                  ? "w-[2px] bg-indigo-400"
                  : "bg-white/8 group-hover:w-[2px] group-hover:bg-indigo-400/70"
              }`}
            />
          </div>
          </>
        )}

        {/* Main Right Area */}
        <main
          className={`flex min-w-0 flex-1 flex-col bg-[#0a0b0e] transition ${
            mcpRunning ? "ring-1 ring-inset ring-violet-500/40" : ""
          }`}
        >
          {/* Kept mounted so the Sketch Pad bitmap survives workspace switches */}
          <div
            className={
              mode === "img2img"
                ? "flex min-h-0 flex-1 flex-col"
                : "hidden"
            }
          >
            <DraftStudioCanvas
              t={t}
              active={mode === "img2img"}
              sourceMode={draftSourceMode}
              onSourceModeChange={handleDraftSourceModeChange}
              targetWidth={width}
              targetHeight={height}
              onMatchSize={(w, h) => {
                setWidth(w);
                setHeight(h);
              }}
              uploadedDataUrl={uploadedDraftUrl}
              onUploadImage={(dataUrl) => {
                setUploadedDraftUrl(dataUrl);
                setDraftCanvasDataUrl(dataUrl);
              }}
              onClearUploaded={() => {
                setUploadedDraftUrl(null);
                setDraftCanvasDataUrl(null);
              }}
              onLoadFromActiveGallery={
                activeItem || gallery[0]
                  ? () => sendToImg2Img((activeItem ?? gallery[0])!)
                  : null
              }
              onDraftExport={setDraftCanvasDataUrl}
              sketchDataUrl={sketchDataUrl}
              onSketchChange={setSketchDataUrl}
              controlPreviewUrl={
                controlEnabled && controlPreprocessor !== "none"
                  ? processedControlUrl
                  : null
              }
              showControlPreview={showControlPreview}
              onToggleControlPreview={() => setShowControlPreview((v) => !v)}
              resultImageSrc={
                activeItem ? convertFileSrc(activeItem.filePath) : null
              }
              livePreviewB64={
                browsingDuringBusy
                  ? null
                  : (mcpRunning ? mcpActivity?.previewB64 : null) || previewB64
              }
              isBusy={isBusy}
              mcpRunning={mcpRunning}
              browsingDuringBusy={browsingDuringBusy}
              onReturnToLivePreview={() => setBrowseWhileBusy(false)}
            />
          </div>
          {mode === "gallery" ? (
            /* Full Gallery Library */
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-white/8 bg-[#12141a] px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-white">
                    {t.galleryTitle} ({filteredGallery.length})
                  </span>
                  <div className="relative w-64">
                    <Search className="pointer-events-none absolute top-1.5 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                    <input
                      value={gallerySearch}
                      onChange={(e) => setGallerySearch(e.target.value)}
                      placeholder={t.filterGallery}
                      className="w-full rounded-md border border-white/10 bg-[#0c0d11] py-1 pr-2.5 pl-8 text-xs text-zinc-100 outline-none focus:border-indigo-400/50"
                    />
                  </div>
                </div>
                <button
                  onClick={() => api.openOutputFolder()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
                >
                  <FolderOpen className="h-3.5 w-3.5" /> {t.openFolder}
                </button>
              </div>

              <GalleryMasonry
                items={filteredGallery}
                activeId={activeItem?.id ?? null}
                t={t}
                onOpen={(item) => {
                  setPreviewB64(null);
                  setActiveItem(item);
                  setMode("create");
                  if (isBusy) setBrowseWhileBusy(true);
                }}
                onItemContextMenu={(item, x, y) =>
                  openGalleryItemMenu(item, x, y)
                }
              />
            </div>
          ) : mode === "img2img" ? null : mode === "inpaint" ? (
            /* Inpaint & Outpaint Interactive Canvas */
            <InpaintCanvas
              key={activeTabId}
              t={t}
              imageSrc={inpaintBaseSrc}
              strokesCanvas={inpaintStrokesCanvas}
              onStrokesCanvasChange={setInpaintStrokesCanvas}
              padding={inpaintPadding}
              invertMask={inpaintInvertMask}
              maskFeather={inpaintMaskFeather}
              rmbgReady={
                effectivePreprocessors ? effectivePreprocessors.rmbg : undefined
              }
              onPaddingChange={setInpaintPadding}
              onUploadImage={(dataUrl, w, h) => {
                setInpaintBaseSrc(dataUrl);
                setInpaintBaseDataUrl(dataUrl);
                setInpaintStrokesCanvas(null);
                setInpaintMaskDataUrl(null);
                setInpaintPadding({ top: 0, bottom: 0, left: 0, right: 0 });
                setInpaintHasExpansion(false);
                setInpaintExportDims({ w, h });
                setWidth(Math.round(w / 64) * 64 || 1024);
                setHeight(Math.round(h / 64) * 64 || 1024);
              }}
              onExportChange={handleInpaintExportChange}
            />
          ) : (
            /* Create & Refine Image Viewport */
            <div className="relative flex min-h-0 flex-1 items-center justify-center p-5">
              {showLivePreview ? (
                <div
                  ref={previewStageRef}
                  onPointerMove={handlePreviewPointerMove}
                  onPointerLeave={handlePreviewPointerLeave}
                  className="group relative flex h-full w-full items-center justify-center"
                >
                  <img
                    src={(() => {
                      const p = livePreviewSrc || "";
                      return p.startsWith("data:")
                        ? p
                        : `data:image/png;base64,${p}`;
                    })()}
                    alt="Live preview"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openLivePreviewMenu(e.clientX, e.clientY);
                    }}
                    className="h-full w-full object-contain drop-shadow-2xl"
                  />
                  {renderCropOverlay()}
                  {!isBusy && previewB64 && (
                    <div className="absolute top-2 right-2 flex items-center gap-1 rounded-lg border border-white/10 bg-[#12141a]/92 p-1 opacity-0 shadow-xl backdrop-blur-sm transition group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewB64(null);
                          setActiveItem(null);
                        }}
                        className="rounded p-1 text-zinc-300 hover:bg-white/10 hover:text-white"
                        title={t.clearPreview}
                        aria-label={t.clearPreview}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ) : activeItem ? (
                <div
                  ref={previewStageRef}
                  onPointerMove={handlePreviewPointerMove}
                  onPointerLeave={handlePreviewPointerLeave}
                  className="group relative flex h-full w-full items-center justify-center"
                >
                  <img
                    src={convertFileSrc(activeItem.filePath)}
                    alt={activeItem.fileName}
                    onClick={() => setLightboxOpen(true)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openGalleryItemMenu(
                        activeItem,
                        e.clientX,
                        e.clientY,
                        true
                      );
                    }}
                    title={t.enlargeImage}
                    className="h-full w-full cursor-zoom-in object-contain drop-shadow-2xl"
                  />

                  {renderCropOverlay()}

                  {browsingDuringBusy && (
                    <button
                      type="button"
                      onClick={() => setBrowseWhileBusy(false)}
                      className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-md border border-indigo-400/40 bg-[#12141a]/92 px-2 py-1 text-xs font-medium text-indigo-200 shadow-lg backdrop-blur-sm transition hover:bg-indigo-500/20"
                    >
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
                      {t.viewLivePreview}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setActiveItem(null);
                      setPreviewB64(null);
                      setBrowseWhileBusy(false);
                    }}
                    title={t.clearPreview}
                    aria-label={t.clearPreview}
                    className="absolute top-2 right-2 rounded-lg border border-white/10 bg-[#12141a]/92 p-1.5 text-zinc-300 opacity-0 shadow-lg backdrop-blur-sm transition hover:bg-white/10 hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 text-center text-zinc-500">
                  <Sparkles className="h-8 w-8 text-zinc-700" />
                  <div className="text-sm font-medium text-zinc-400">
                    {t.readyTitle}
                  </div>
                  <div className="max-w-xs text-xs text-zinc-600">
                    {t.readySubtitle}
                  </div>
                </div>
              )}
              {renderPreviewHud()}
            </div>
          )}

          {/* Compact Metadata Bar (stays visible while generating) */}
          {mode !== "gallery" && metaBar && (
            <div className="flex h-10 shrink-0 items-center justify-between gap-4 border-t border-white/6 bg-[#101218] px-4 text-sm text-zinc-400">
              <div className="flex items-center gap-2 truncate">
                <span className="font-medium text-zinc-200">
                  {metaBar.modelLabel}
                </span>
                {metaBarShowsGenerating && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-indigo-500/20 px-1.5 text-xs text-indigo-200">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t.generatingBadge}
                  </span>
                )}
                <span className="text-zinc-600">·</span>
                <span>
                  {metaBar.width}×{metaBar.height}
                </span>
                <span className="text-zinc-600">·</span>
                <span>
                  {metaBar.steps}st · CFG {metaBar.cfgScale} ·{" "}
                  {metaBar.samplingMethod}
                </span>
                <span className="text-zinc-600">·</span>
                <span className="font-mono">seed {metaBar.seed}</span>
                {metaBar.hiresScale !== null && (
                  <span className="rounded bg-indigo-500/20 px-1.5 text-xs text-indigo-200">
                    Hires {metaBar.hiresScale.toFixed(2)}×
                  </span>
                )}
                {(metaBar.facesFixed > 0 || metaBar.faceOn) && (
                  <span className="rounded bg-emerald-500/20 px-1.5 text-xs text-emerald-200">
                    {metaBar.facesFixed > 0
                      ? `Face×${metaBar.facesFixed}`
                      : "Face"}
                  </span>
                )}
                {(metaBar.handsFixed > 0 || metaBar.handOn) && (
                  <span className="rounded bg-amber-500/20 px-1.5 text-xs text-amber-200">
                    {metaBar.handsFixed > 0
                      ? `Hand×${metaBar.handsFixed}`
                      : "Hand"}
                  </span>
                )}
                {metaBar.vaeTiling && (
                  <span className="rounded bg-cyan-500/20 px-1.5 text-xs text-cyan-200">
                    VAE Tile
                  </span>
                )}
                {metaBar.circularMode && metaBar.circularMode !== "none" && (
                  <span className="rounded bg-teal-500/20 px-1.5 text-xs text-teal-200">
                    Tile:{String(metaBar.circularMode).toUpperCase()}
                  </span>
                )}
                {metaBar.controlType && (
                  <span className="rounded bg-fuchsia-500/20 px-1.5 text-xs text-fuchsia-200">
                    CN: {metaBar.controlType}
                  </span>
                )}
                {metaBar.upscaledWith && (
                  <span className="rounded bg-sky-500/20 px-1.5 text-xs text-sky-200">
                    {metaBar.upscaledWith}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {metaBarIsItem && activeItem && (
                  <span className="shrink-0 font-mono text-xs text-zinc-500">
                    {activeItem.meta?.elapsedMs
                      ? `${(activeItem.meta.elapsedMs / 1000).toFixed(1)}s`
                      : activeItem.fileName}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Gallery Filmstrip (collapsible) */}
          {mode !== "gallery" &&
            gallery.length > 0 &&
            (filmstripCollapsed ? (
              <div className="flex h-7 shrink-0 items-center justify-between border-t border-white/8 bg-[#101218]">
                <button
                  type="button"
                  onClick={toggleFilmstrip}
                  aria-expanded={false}
                  title={t.expandFilmstrip}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 pr-3 text-xs text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200"
                >
                  <span className="flex h-full w-7 shrink-0 items-center justify-center border-r border-white/8 text-zinc-500">
                    <ChevronUp className="h-3.5 w-3.5" />
                  </span>
                  <Images className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <span className="truncate">{t.galleryStrip}</span>
                  <span className="shrink-0 font-mono text-zinc-500 tabular-nums">
                    ({gallery.length})
                  </span>
                </button>
                {(activeItem || (!isBusy && previewB64)) && mode !== "inpaint" && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveItem(null);
                      setPreviewB64(null);
                      setBrowseWhileBusy(false);
                    }}
                    title={t.clearPreview}
                    className="mr-2 inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-zinc-400 transition hover:bg-white/8 hover:text-zinc-200"
                  >
                    <X className="h-3 w-3" />
                    <span>{t.clearPreview}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="flex h-[88px] shrink-0 items-stretch border-t border-white/8 bg-[#12141a]">
                <button
                  type="button"
                  onClick={toggleFilmstrip}
                  aria-expanded={true}
                  aria-label={t.collapseFilmstrip}
                  title={t.collapseFilmstrip}
                  className="flex w-7 shrink-0 items-center justify-center border-r border-white/8 bg-[#101218] text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-3 py-2">
                  {gallery.map((item) => {
                    // In Inpaint mode the highlight tracks the image actually
                    // loaded on the canvas, not the gallery selection.
                    const inpaintLoaded =
                      mode === "inpaint" &&
                      inpaintBaseSrc !== null &&
                      inpaintBaseSrc === convertFileSrc(item.filePath);
                    const selected =
                      mode === "inpaint"
                        ? inpaintLoaded
                        : (browsingDuringBusy || !previewB64) &&
                          activeItem?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={selected}
                        title={
                          mode === "inpaint" || !selected
                            ? item.fileName
                            : t.clearPreview
                        }
                        onClick={() => {
                          if (mode === "inpaint") {
                            if (inpaintLoaded) return;
                            setActiveItem(item);
                            openInInpaint(item);
                            return;
                          }
                          if (selected) {
                            setActiveItem(null);
                            setBrowseWhileBusy(false);
                            if (!isBusy) setPreviewB64(null);
                            return;
                          }
                          setActiveItem(item);
                          setBrowseWhileBusy(isBusy);
                          if (!isBusy) setPreviewB64(null);
                        }}
                        className={`relative h-[68px] w-[68px] shrink-0 overflow-hidden rounded-lg border transition ${
                          selected
                            ? "border-indigo-400 ring-2 ring-indigo-400/30"
                            : "border-white/10 opacity-75 hover:opacity-100"
                        }`}
                      >
                        <img
                          src={convertFileSrc(item.filePath)}
                          alt={item.fileName}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                        {mcpItemIds.has(item.id) && (
                          <span className="absolute top-1 left-1 rounded bg-violet-600/90 px-1 py-0.2 text-2xs font-semibold text-white">
                            AI
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

          {/* Live AI Agent Control Bar (appears whenever an AI drives Sngtoo via MCP) */}
          {mcpRunning && mcpActivity && (
              <div className="shrink-0 border-t border-violet-500/30 bg-gradient-to-r from-violet-950/60 via-[#151324] to-[#12141a] px-4 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-500/25 px-2.5 py-0.5 text-sm font-semibold text-violet-200 ring-1 ring-violet-400/40">
                      <Bot className="h-3.5 w-3.5 animate-pulse text-violet-300" />
                      {t.aiControlling}
                    </span>
                    {(mcpActivity.loras ?? []).map((ln) => (
                      <span
                        key={ln}
                        className="rounded bg-white/8 px-1.5 py-0.5 text-xs text-zinc-300"
                      >
                        LoRA: {ln}
                      </span>
                    ))}
                  </div>
                  {mcpActivity.prompt && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedMcpPrompt((prev) =>
                            prev === mcpActivity.prompt
                              ? null
                              : (mcpActivity.prompt ?? null)
                          )
                        }
                        aria-expanded={mcpPromptExpanded}
                        aria-controls="mcp-ai-prompt"
                        className="inline-flex items-center gap-1 rounded-md border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 text-sm text-violet-200 hover:bg-violet-500/25"
                      >
                        {mcpPromptExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                        {mcpPromptExpanded ? t.hideAiPrompt : t.showAiPrompt}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            try {
                              await navigator.clipboard.writeText(
                                mcpActivity.prompt ?? "",
                              );
                            } catch (e) {
                              pushError(String(e));
                            }
                          })();
                        }}
                        className="shrink-0 rounded-md border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 text-sm text-violet-200 hover:bg-violet-500/25"
                      >
                        {t.copyAiPrompt}
                      </button>
                    </div>
                  )}
                </div>
                {mcpPromptExpanded && (
                  <div
                    id="mcp-ai-prompt"
                    className="mt-1.5 max-h-32 overflow-x-hidden overflow-y-auto rounded-md border border-white/8 bg-black/30 px-2.5 py-1.5 font-mono text-sm break-words whitespace-pre-wrap text-zinc-200"
                  >
                    {mcpActivity.prompt}
                  </div>
                )}
              </div>
          )}
        </main>
      </div>

      {/* App Status Footer */}
      <footer className="flex h-[28px] shrink-0 select-none items-center justify-between gap-4 border-t border-white/8 bg-[#0f1116] px-3 text-xs text-zinc-400">
        {/* Left: Currently loaded model + Unload action */}
        <div className="flex min-w-0 items-center gap-2">
          {loadedModelLabel ? (
            <>
              <Layers className="h-3 w-3 shrink-0 text-indigo-400" />
              <span
                className="max-w-[280px] truncate font-mono text-zinc-200"
                title={loadedModelLabel}
              >
                {loadedModelLabel}
              </span>
              <button
                type="button"
                onClick={handleUnloadModel}
                disabled={isBusy || unloadingModel || serverStatus.state !== "ready"}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-zinc-300 transition hover:border-red-400/40 hover:bg-red-500/15 hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-40"
                title={t.unloadModel}
              >
                {unloadingModel ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Power className="h-3 w-3" />
                )}
                <span>{unloadingModel ? t.unloadingModel : t.unloadModel}</span>
              </button>
            </>
          ) : (
            <span className="truncate text-zinc-500">
              {unloadingModel ? t.unloadingModel : t.noModelLoaded}
            </span>
          )}
        </div>

        {/* Right: All runtime & generation statuses */}
        <div className="flex min-w-0 items-center justify-end gap-2.5">
          {/* Busy stage fallback when the preview HUD isn't mounted
              (inpaint/gallery); create/refine show it on the preview pill. */}
          {previewBusyStatus && mode !== "create" && mode !== "refine" && (
            <>
              <span
                data-footer-status
                className={`inline-flex shrink-0 items-center gap-1.5 ${
                  previewBusyStatus.isMcp ? "text-violet-300" : "text-indigo-300"
                }`}
              >
                {previewBusyStatus.isMcp ? (
                  <Bot className="h-3 w-3 animate-pulse text-violet-300" />
                ) : (
                  <Loader2 className="h-3 w-3 animate-spin" />
                )}
                <span>{previewBusyStatus.label}</span>
                {previewBusyStatus.showBar && (
                  <span className="font-mono tabular-nums">
                    {previewBusyStatus.step}/{previewBusyStatus.total} (
                    {previewBusyStatus.pct}%)
                  </span>
                )}
              </span>
              <span className="h-3 w-px shrink-0 bg-white/10" />
            </>
          )}

          {/* Update download progress */}
          {!isBusy &&
            (updateStatus === "downloading" || updateStatus === "installing") && (
              <div className="flex shrink-0 items-center gap-1.5 text-indigo-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>
                  {updateStatus === "installing"
                    ? t.installingUpdate
                    : updateProgress !== null
                    ? `${t.downloadingUpdate} ${updateProgress}%`
                    : t.downloadingUpdate}
                </span>
              </div>
            )}

          {showFooterQueue && (
            <>
              <span className="h-3 w-px shrink-0 bg-white/10" />
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-indigo-300 tabular-nums">
                <ListOrdered className="h-3 w-3" />
                {t.queuedJobs}: {genQueue.length}
              </span>
            </>
          )}

          {(showFooterQueue ||
            updateStatus === "downloading" ||
            updateStatus === "installing") && (
            <span className="h-3 w-px shrink-0 bg-white/10" />
          )}

          {/* Engine status */}
          <button
            type="button"
            onClick={() => openSettings()}
            className="inline-flex shrink-0 items-center gap-1.5 text-zinc-400 transition hover:text-zinc-200"
            title={serverStatus.error ?? t.settings}
          >
            {serverStatus.state === "starting" ? (
              <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
            ) : (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  serverStatus.state === "ready"
                    ? "bg-emerald-400"
                    : "bg-red-400"
                }`}
              />
            )}
            <span
              className={
                serverStatus.state === "error" || serverStatus.state === "stopped"
                  ? "text-red-300"
                  : serverStatus.state === "starting"
                  ? "text-amber-300"
                  : "text-zinc-400"
              }
            >
              {serverStatus.state === "ready"
                ? t.engineReady
                : serverStatus.state === "starting"
                ? t.engineBooting
                : t.engineOffline}
            </span>
          </button>
          {(serverStatus.state === "error" || serverStatus.state === "stopped") && (
            <button
              type="button"
              onClick={() => void handleRestartServer()}
              disabled={restartingServer || isBusy}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-zinc-300 transition hover:border-indigo-400/40 hover:bg-indigo-500/15 hover:text-indigo-200 disabled:cursor-not-allowed disabled:opacity-40"
              title={t.restartEngine}
            >
              {restartingServer ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              <span>{restartingServer ? t.restarting : t.restartEngine}</span>
            </button>
          )}
        </div>
      </footer>

      {closeConfirmTabId && (() => {
        const targetMeta = tabs.find((tab) => tab.id === closeConfirmTabId);
        const targetName = targetMeta?.fileName ?? t.untitledDoc;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs"
            onClick={() => {
              if (!savingDoc) setCloseConfirmTabId(null);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t.closeConfirmTitle}
              onClick={(e) => e.stopPropagation()}
              className="w-[380px] rounded-xl border border-white/12 bg-[#161922] p-4 shadow-2xl"
            >
              <div className="text-sm font-semibold text-zinc-100">
                {t.closeConfirmTitle}
              </div>
              <div className="mt-2 text-xs leading-relaxed text-zinc-400">
                {t.closeConfirmMessage.replace("{name}", targetName)}
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={savingDoc}
                  onClick={() => setCloseConfirmTabId(null)}
                  className="rounded-md px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-white/8 hover:text-white disabled:opacity-50"
                >
                  {t.closeConfirmCancel}
                </button>
                <button
                  type="button"
                  disabled={savingDoc}
                  onClick={() => {
                    const id = closeConfirmTabId;
                    setCloseConfirmTabId(null);
                    closeTabNow(id);
                  }}
                  className="rounded-md px-3 py-1.5 text-xs text-red-300 transition hover:bg-red-500/20 hover:text-red-200 disabled:opacity-50"
                >
                  {t.closeConfirmDiscard}
                </button>
                <button
                  type="button"
                  disabled={savingDoc}
                  onClick={() => {
                    const id = closeConfirmTabId;
                    void saveDocumentTab(id, false).then((ok) => {
                      if (ok) {
                        setCloseConfirmTabId(null);
                        closeTabNow(id);
                      }
                    });
                  }}
                  className="rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
                >
                  {savingDoc ? t.saving : t.closeConfirmSave}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {closeWindowConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs"
          onClick={() => {
            if (!savingDoc) setCloseWindowConfirm(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.closeWindowTitle}
            onClick={(e) => e.stopPropagation()}
            className="w-[380px] rounded-xl border border-white/12 bg-[#161922] p-4 shadow-2xl"
          >
            <div className="text-sm font-semibold text-zinc-100">
              {t.closeWindowTitle}
            </div>
            <div className="mt-2 text-xs leading-relaxed text-zinc-400">
              {t.closeWindowMessage}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={savingDoc}
                onClick={() => setCloseWindowConfirm(false)}
                className="rounded-md px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-white/8 hover:text-white disabled:opacity-50"
              >
                {t.closeConfirmCancel}
              </button>
              <button
                type="button"
                disabled={savingDoc}
                onClick={() => {
                  setCloseWindowConfirm(false);
                  void quitAfterWritingSession();
                }}
                className="rounded-md px-3 py-1.5 text-xs text-red-300 transition hover:bg-red-500/20 hover:text-red-200 disabled:opacity-50"
              >
                {t.closeConfirmDiscard}
              </button>
              <button
                type="button"
                disabled={savingDoc}
                onClick={() => {
                  void (async () => {
                    for (const id of getUnsavedTabIds()) {
                      const ok = await saveDocumentTab(id, false);
                      if (!ok) return;
                    }
                    setCloseWindowConfirm(false);
                    await quitAfterWritingSession();
                  })();
                }}
                className="rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
              >
                {savingDoc ? t.saving : t.closeWindowSaveAll}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast notifications (errors, success feedback, refine completion) */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed right-3 bottom-12 z-50 flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-start gap-2 rounded-lg border border-white/12 bg-[#1b1e29] px-2.5 py-2 shadow-[0_12px_32px_rgba(0,0,0,.5)]"
            >
              <span
                className={`min-w-0 flex-1 text-xs leading-relaxed break-words whitespace-pre-wrap ${
                  toast.kind === "error"
                    ? "text-red-200"
                    : toast.kind === "warn"
                      ? "text-amber-200"
                      : "text-zinc-200"
                }`}
              >
                {toast.text}
              </span>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="shrink-0 rounded p-0.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
                aria-label="Dismiss notification"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {showSettings && config && (
        <SettingsModal
          config={config}
          t={t}
          initialTab={settingsInitialTab}
          preprocessorsReady={effectivePreprocessors}
          onRefreshPreprocessors={refreshPreprocessorStatus}
          detailerModels={detailerModels}
          onRefreshDetailerModels={refreshDetailerModels}
          appVersion={appVersion}
          updateStatus={updateStatus}
          updateInfo={updateInfo}
          updateProgress={updateProgress}
          updateError={updateError}
          onCheckUpdate={() => handleCheckUpdate(false)}
          onInstallUpdate={handleInstallUpdate}
          onClose={() => {
            setShowSettings(false);
            void refreshPreprocessorStatus();
            void refreshDetailerModels();
          }}
          onSave={async (nextCfg, restart) => {
            try {
              const mcpChanged = config?.mcpEnabled !== nextCfg.mcpEnabled;
              const outputChanged = config?.outputDir !== nextCfg.outputDir;
              const modelDirsChanged =
                JSON.stringify(config?.modelDirs ?? []) !==
                JSON.stringify(nextCfg.modelDirs ?? []);
              const st = await api.saveConfig(nextCfg, restart);
              setConfig(nextCfg);
              if (mcpChanged) {
                const info = await api.setMcpEnabled(nextCfg.mcpEnabled);
                setConfig((prev) =>
                  prev ? { ...prev, mcpEnabled: info.enabled } : prev
                );
              }
              setVaeTiling(Boolean(nextCfg.vaeTiling));
              setServerStatus(st);
              if (restart && st.state === "ready") {
                await loadCatalogAndGallery();
              } else if (outputChanged) {
                await loadCatalogAndGallery();
              }
              if (modelDirsChanged) {
                void loadLoraIndex(true);
              }
            } catch (e) {
              try {
                setServerStatus(await api.getServerStatus());
              } catch {
                // ignore status refresh errors
              }
              throw e;
            }
          }}
        />
      )}

      {showUpdateModal && updateInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs"
          onClick={() =>
            updateStatus !== "downloading" &&
            updateStatus !== "installing" &&
            setShowUpdateModal(false)
          }
        >
          <div
            className="w-[460px] max-w-[92vw] rounded-xl border border-white/10 bg-[#15171d] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/8 px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Download className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-white">
                  {t.updateAvailable}: {updateInfo.version.replace(/^v/i, "")}
                </h2>
              </div>
              <button
                disabled={
                  updateStatus === "downloading" ||
                  updateStatus === "installing"
                }
                onClick={() => setShowUpdateModal(false)}
                className="rounded-md p-1 text-zinc-400 hover:bg-white/5 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 px-5 py-4 text-xs">
              <div className="text-zinc-400">
                {appVersion.replace(/^v/i, "")} →{" "}
                <span className="font-mono font-semibold text-emerald-300">
                  {updateInfo.version.replace(/^v/i, "")}
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  void api.openExternalUrl(
                    `https://github.com/puetsua/Sngtoo/releases/tag/${updateInfo.version.replace(/^v/i, "")}`,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-sm text-indigo-300 transition hover:bg-white/5 hover:text-indigo-200"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t.viewReleaseNotes}
              </button>

              {(updateStatus === "downloading" ||
                updateStatus === "installing") && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-sm text-indigo-300">
                    <span>
                      {updateStatus === "installing"
                        ? t.installingUpdate
                        : t.downloadingUpdate}
                    </span>
                    {updateProgress !== null && (
                      <span className="font-mono">{updateProgress}%</span>
                    )}
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-indigo-400 transition-all"
                      style={{
                        width: `${
                          updateStatus === "installing"
                            ? 100
                            : updateProgress ?? 20
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {updateStatus === "error" && updateError && (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  {updateError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/8 px-5 py-3">
              <button
                disabled={
                  updateStatus === "downloading" ||
                  updateStatus === "installing"
                }
                onClick={() => setShowUpdateModal(false)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/5 hover:text-white disabled:opacity-40"
              >
                {t.updateLater}
              </button>
              <button
                disabled={
                  updateStatus === "downloading" ||
                  updateStatus === "installing"
                }
                onClick={handleInstallUpdate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-400 disabled:opacity-50"
              >
                {updateStatus === "downloading" ||
                updateStatus === "installing" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {t.installAndRestart}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLoraBrowser && (
        <LoraBrowser
          t={t}
          entries={loraEntries}
          loading={loraIndexLoading}
          error={loraIndexError}
          scannedAt={loraScannedAt}
          currentFamily={currentModel?.family}
          currentModelLabel={currentModel?.label}
          civitaiEnabled={civitaiEnabled}
          selectedLoras={selectedLoras}
          leftOpenDefault={config?.loraBrowserLeftOpen !== false}
          rightOpenDefault={config?.loraBrowserRightOpen !== false}
          onPanelPrefsChange={(leftOpen, rightOpen) =>
            persistUiPrefs({
              loraBrowserLeftOpen: leftOpen,
              loraBrowserRightOpen: rightOpen,
            })
          }
          onToggle={toggleLora}
          onInsertTrigger={insertLoraTrigger}
          onFavoriteChange={handleLoraFavorite}
          onRefresh={() => void loadLoraIndex(true)}
          onClose={() => setShowLoraBrowser(false)}
        />
      )}

      {showMcp && (
        <McpModal
          t={t}
          onClose={() => setShowMcp(false)}
          onEnabledChange={(enabled) =>
            setConfig((prev) => (prev ? { ...prev, mcpEnabled: enabled } : prev))
          }
        />
      )}

      {promptViewerItem && promptViewerItem.meta && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-xs"
          onClick={() => setPromptViewerItem(null)}
        >
          <div
            className="flex max-h-[85vh] w-[640px] max-w-[92vw] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#15171d] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-white/8 px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2">
                <Eye className="h-4 w-4 shrink-0 text-indigo-400" />
                <h2 className="truncate text-sm font-semibold text-white">
                  {t.viewPrompt}
                </h2>
                <span className="truncate font-mono text-xs text-zinc-500">
                  {promptViewerItem.fileName}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPromptViewerItem(null)}
                aria-label={t.cancel}
                className="rounded-md p-1 text-zinc-400 transition hover:bg-white/5 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div>
                <div className="mb-1.5 text-xs font-medium text-zinc-400">
                  {t.promptLabel}
                </div>
                <pre className="max-h-64 select-text overflow-y-auto rounded-lg border border-white/8 bg-[#0b0c0f] p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-zinc-100">
                  {promptViewerItem.meta.prompt || "—"}
                </pre>
              </div>
              <div>
                <div className="mb-1.5 text-xs font-medium text-zinc-400">
                  {t.promptLayersNegativeDefault}
                </div>
                <pre className="max-h-64 select-text overflow-y-auto rounded-lg border border-white/8 bg-[#0b0c0f] p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-zinc-100">
                  {promptViewerItem.meta.negativePrompt || "—"}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {lightboxOpen && activeItem && (
        <ImageLightbox
          item={activeItem}
          gallery={gallery}
          t={t}
          onSelect={(next) => setActiveItem(next)}
          onClose={() => setLightboxOpen(false)}
          onItemContextMenu={(item, x, y) => openGalleryItemMenu(item, x, y)}
          menuOpen={contextMenu !== null || promptViewerItem !== null}
        />
      )}

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
