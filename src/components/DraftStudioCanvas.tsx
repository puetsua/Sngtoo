import { useCallback, useEffect, useRef, useState } from "react";
import {
  ClipboardPaste,
  Columns2,
  Eraser,
  Eye,
  FlipHorizontal2,
  Image as ImageIcon,
  Maximize,
  Paintbrush,
  Pencil,
  PersonStanding,
  Plus,
  RotateCcw,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { TranslationDict } from "../i18n";

export type DraftSourceMode = "image" | "sketch" | "openpose";
export type DraftViewMode = "draft" | "split" | "result";

// Authentic COCO 18-keypoint OpenPose layout (normalized 0..1 coordinates)
export interface PosePoint {
  x: number;
  y: number;
}

const OPENPOSE_KEYPOINT_COLORS = [
  "#FF0000", // 0 Nose
  "#FF5500", // 1 Neck
  "#FFAA00", // 2 RShoulder
  "#FFFF00", // 3 RElbow
  "#AAFF00", // 4 RWrist
  "#55FF00", // 5 LShoulder
  "#00FF00", // 6 LElbow
  "#00FF55", // 7 LWrist
  "#00FFAA", // 8 RHip
  "#00FFFF", // 9 RKnee
  "#00AAFF", // 10 RAnkle
  "#0055FF", // 11 LHip
  "#0000FF", // 12 LKnee
  "#5500FF", // 13 LAnkle
  "#AA00FF", // 14 REye
  "#FF00FF", // 15 LEye
  "#FF00AA", // 16 REar
  "#FF0055", // 17 LEar
];

// Standard OpenPose limb pairs [from, to] & standard OpenPose limb colors
const OPENPOSE_LIMBS: [number, number, string][] = [
  [1, 2, "#FF0000"], // Neck -> RShoulder
  [1, 5, "#FF5500"], // Neck -> LShoulder
  [2, 3, "#FFAA00"], // RShoulder -> RElbow
  [3, 4, "#FFFF00"], // RElbow -> RWrist
  [5, 6, "#AAFF00"], // LShoulder -> LElbow
  [6, 7, "#55FF00"], // LElbow -> LWrist
  [1, 8, "#00FF00"], // Neck -> RHip
  [8, 9, "#00FF55"], // RHip -> RKnee
  [9, 10, "#00FFAA"], // RKnee -> RAnkle
  [1, 11, "#00FFFF"], // Neck -> LHip
  [11, 12, "#00AAFF"], // LHip -> LKnee
  [12, 13, "#0055FF"], // LKnee -> LAnkle
  [1, 0, "#0000FF"], // Neck -> Nose
  [0, 14, "#5500FF"], // Nose -> REye
  [14, 16, "#AA00FF"], // REye -> REar
  [0, 15, "#FF00FF"], // Nose -> LEye
  [15, 17, "#FF00AA"], // LEye -> LEar
];

type PosePresetId = "standing" | "portrait" | "waving" | "sitting" | "dynamic";

const POSE_PRESETS: Record<PosePresetId, PosePoint[]> = {
  standing: [
    { x: 0.5, y: 0.16 }, // 0 Nose
    { x: 0.5, y: 0.25 }, // 1 Neck
    { x: 0.41, y: 0.27 }, // 2 RShoulder
    { x: 0.36, y: 0.41 }, // 3 RElbow
    { x: 0.34, y: 0.54 }, // 4 RWrist
    { x: 0.59, y: 0.27 }, // 5 LShoulder
    { x: 0.64, y: 0.41 }, // 6 LElbow
    { x: 0.66, y: 0.54 }, // 7 LWrist
    { x: 0.45, y: 0.53 }, // 8 RHip
    { x: 0.44, y: 0.72 }, // 9 RKnee
    { x: 0.43, y: 0.9 }, // 10 RAnkle
    { x: 0.55, y: 0.53 }, // 11 LHip
    { x: 0.56, y: 0.72 }, // 12 LKnee
    { x: 0.57, y: 0.9 }, // 13 LAnkle
    { x: 0.47, y: 0.14 }, // 14 REye
    { x: 0.53, y: 0.14 }, // 15 LEye
    { x: 0.44, y: 0.16 }, // 16 REar
    { x: 0.56, y: 0.16 }, // 17 LEar
  ],
  portrait: [
    { x: 0.5, y: 0.27 },
    { x: 0.5, y: 0.44 },
    { x: 0.33, y: 0.48 },
    { x: 0.25, y: 0.73 },
    { x: 0.28, y: 0.94 },
    { x: 0.67, y: 0.48 },
    { x: 0.75, y: 0.73 },
    { x: 0.72, y: 0.94 },
    { x: 0.4, y: 0.92 },
    { x: 0.39, y: 1.2 },
    { x: 0.39, y: 1.48 },
    { x: 0.6, y: 0.92 },
    { x: 0.61, y: 1.2 },
    { x: 0.61, y: 1.48 },
    { x: 0.45, y: 0.23 },
    { x: 0.55, y: 0.23 },
    { x: 0.39, y: 0.27 },
    { x: 0.61, y: 0.27 },
  ],
  waving: [
    { x: 0.5, y: 0.18 },
    { x: 0.5, y: 0.27 },
    { x: 0.41, y: 0.29 },
    { x: 0.32, y: 0.23 },
    { x: 0.27, y: 0.11 },
    { x: 0.59, y: 0.29 },
    { x: 0.65, y: 0.43 },
    { x: 0.61, y: 0.55 },
    { x: 0.45, y: 0.54 },
    { x: 0.43, y: 0.73 },
    { x: 0.42, y: 0.91 },
    { x: 0.55, y: 0.54 },
    { x: 0.57, y: 0.73 },
    { x: 0.59, y: 0.91 },
    { x: 0.47, y: 0.16 },
    { x: 0.53, y: 0.16 },
    { x: 0.44, y: 0.18 },
    { x: 0.56, y: 0.18 },
  ],
  sitting: [
    { x: 0.48, y: 0.2 },
    { x: 0.49, y: 0.3 },
    { x: 0.4, y: 0.32 },
    { x: 0.35, y: 0.46 },
    { x: 0.41, y: 0.57 },
    { x: 0.58, y: 0.32 },
    { x: 0.63, y: 0.46 },
    { x: 0.57, y: 0.57 },
    { x: 0.45, y: 0.57 },
    { x: 0.38, y: 0.68 },
    { x: 0.41, y: 0.87 },
    { x: 0.55, y: 0.57 },
    { x: 0.61, y: 0.68 },
    { x: 0.58, y: 0.87 },
    { x: 0.45, y: 0.18 },
    { x: 0.51, y: 0.18 },
    { x: 0.42, y: 0.2 },
    { x: 0.54, y: 0.2 },
  ],
  dynamic: [
    { x: 0.46, y: 0.16 },
    { x: 0.48, y: 0.26 },
    { x: 0.38, y: 0.27 },
    { x: 0.27, y: 0.34 },
    { x: 0.21, y: 0.24 },
    { x: 0.57, y: 0.29 },
    { x: 0.68, y: 0.37 },
    { x: 0.78, y: 0.31 },
    { x: 0.44, y: 0.52 },
    { x: 0.35, y: 0.69 },
    { x: 0.26, y: 0.86 },
    { x: 0.55, y: 0.53 },
    { x: 0.64, y: 0.7 },
    { x: 0.69, y: 0.89 },
    { x: 0.43, y: 0.14 },
    { x: 0.49, y: 0.14 },
    { x: 0.4, y: 0.16 },
    { x: 0.52, y: 0.16 },
  ],
};

const SKETCH_COLORS = [
  "#ffffff",
  "#111111",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#38bdf8",
  "#818cf8",
  "#f472b6",
];

function clonePose(pts: PosePoint[], dx = 0): PosePoint[] {
  return pts.map((p) => ({ x: p.x + dx, y: p.y }));
}

function drawOpenPoseCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  people: PosePoint[][],
  showHandles: boolean,
  activeHandle: { personIdx: number; ptIdx: number } | null
) {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);

  const stickWidth = Math.max(3, Math.round(Math.min(w, h) * 0.009));
  const dotRadius = Math.max(4, Math.round(Math.min(w, h) * 0.0085));

  for (let pIdx = 0; pIdx < people.length; pIdx++) {
    const pts = people[pIdx];

    // Draw ellipses along each limb (matches classic OpenPose rendering)
    for (const [a, b, color] of OPENPOSE_LIMBS) {
      const p1 = pts[a];
      const p2 = pts[b];
      if (!p1 || !p2) continue;
      const x1 = p1.x * w;
      const y1 = p1.y * h;
      const x2 = p2.x * w;
      const y2 = p2.y * h;
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 1) continue;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const angle = Math.atan2(y2 - y1, x2 - x1);

      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.ellipse(0, 0, len / 2, stickWidth, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.72;
      ctx.fill();
      ctx.restore();
    }

    // Draw keypoints
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i].x * w;
      const y = pts[i].y * h;
      ctx.beginPath();
      ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = OPENPOSE_KEYPOINT_COLORS[i] ?? "#ffffff";
      ctx.globalAlpha = 1;
      ctx.fill();

      if (showHandles) {
        const isSel =
          activeHandle?.personIdx === pIdx && activeHandle?.ptIdx === i;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius + (isSel ? 5 : 3), 0, Math.PI * 2);
        ctx.strokeStyle = isSel ? "#ffffff" : "rgba(255,255,255,0.45)";
        ctx.lineWidth = isSel ? 2.5 : 1.2;
        ctx.stroke();
      }
    }
  }
}

interface Props {
  t: TranslationDict;
  active?: boolean;
  sourceMode: DraftSourceMode;
  onSourceModeChange: (m: DraftSourceMode) => void;
  targetWidth: number;
  targetHeight: number;
  onMatchSize: (w: number, h: number) => void;
  // Image mode
  uploadedDataUrl: string | null;
  onUploadImage: (dataUrl: string, w: number, h: number) => void;
  onClearUploaded: () => void;
  onLoadFromActiveGallery: (() => void) | null;
  // Active canvas output (updates whenever upload/sketch/openpose changes)
  onDraftExport: (dataUrl: string | null) => void;
  sketchDataUrl: string | null;
  onSketchChange: (dataUrl: string | null) => void;
  // Preprocessor preview & Result view
  controlPreviewUrl: string | null;
  showControlPreview: boolean;
  onToggleControlPreview: () => void;
  resultImageSrc: string | null;
  livePreviewB64: string | null;
  isBusy: boolean;
  mcpRunning: boolean;
  browsingDuringBusy: boolean;
  onReturnToLivePreview: () => void;
}

export function DraftStudioCanvas({
  t,
  active = true,
  sourceMode,
  onSourceModeChange,
  targetWidth,
  targetHeight,
  onMatchSize,
  uploadedDataUrl,
  onUploadImage,
  onClearUploaded,
  onLoadFromActiveGallery,
  onDraftExport,
  sketchDataUrl,
  onSketchChange,
  controlPreviewUrl,
  showControlPreview,
  onToggleControlPreview,
  resultImageSrc,
  livePreviewB64,
  isBusy,
  mcpRunning,
  browsingDuringBusy,
  onReturnToLivePreview,
}: Props) {
  const [viewMode, setViewMode] = useState<DraftViewMode>("split");
  const [dragOver, setDragOver] = useState(false);
  const [imgMeta, setImgMeta] = useState<{ w: number; h: number } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const sketchUnderlayRef = useRef<HTMLInputElement | null>(null);

  // --- Sketch Pad State ---
  const sketchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sketchTool, setSketchTool] = useState<"brush" | "eraser">("brush");
  const [sketchColor, setSketchColor] = useState("#ffffff");
  const [sketchSize, setSketchSize] = useState(10);
  const [sketchBg, setSketchBg] = useState<"dark" | "light">("dark");
  const [sketchDrawing, setSketchDrawing] = useState(false);
  const sketchLastPos = useRef<{ x: number; y: number } | null>(null);
  const sketchUndoStack = useRef<ImageData[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const sketchInitialized = useRef(false);
  const sketchLoadTokenRef = useRef(0);
  const lastSyncedSketchRef = useRef<string | null | undefined>(undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const sourceModeRef = useRef(sourceMode);
  sourceModeRef.current = sourceMode;

  // --- OpenPose 2D State ---
  const poseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [people, setPeople] = useState<PosePoint[][]>(() => [
    clonePose(POSE_PRESETS.standing),
  ]);
  const [dragTarget, setDragTarget] = useState<{
    personIdx: number;
    ptIdx: number; // -1 = move whole person
    lastNorm: PosePoint;
  } | null>(null);

  const exportW = Math.max(512, Math.min(1280, targetWidth || 832));
  const exportH = Math.max(512, Math.min(1280, targetHeight || 1216));

  // Derive dimensions whenever the uploaded image changes, including
  // gallery-loaded, tab-switched, or session-restored images (which never
  // pass through handleFile below).
  useEffect(() => {
    if (!uploadedDataUrl) {
      setImgMeta(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) {
        setImgMeta({ w: img.naturalWidth, h: img.naturalHeight });
      }
    };
    img.onerror = () => {
      if (!cancelled) setImgMeta(null);
    };
    img.src = uploadedDataUrl;
    return () => {
      cancelled = true;
    };
  }, [uploadedDataUrl]);

  // Handle image file loading
  const handleFile = useCallback(
    (file: File) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") return;
        const dataUrl = reader.result;
        const img = new Image();
        img.onload = () => {
          setImgMeta({ w: img.naturalWidth, h: img.naturalHeight });
          onUploadImage(dataUrl, img.naturalWidth, img.naturalHeight);
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [onUploadImage]
  );

  // Global clipboard paste support (Ctrl+V) in Image mode
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            onSourceModeChange("image");
            handleFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, handleFile, onSourceModeChange]);

  // --- Sketch helpers ---
  const exportSketch = useCallback(
    (c: HTMLCanvasElement) => {
      const dataUrl = c.toDataURL("image/png");
      lastSyncedSketchRef.current = dataUrl;
      onSketchChange(dataUrl);
      if (activeRef.current) onDraftExport(dataUrl);
    },
    [onDraftExport, onSketchChange]
  );

  const initSketchCanvas = useCallback(
    (bg: "dark" | "light", preserveContent = false) => {
      const c = sketchCanvasRef.current;
      if (!c) return;
      sketchLoadTokenRef.current += 1;
      const sizeChanged = c.width !== exportW || c.height !== exportH;
      let prevImg: HTMLCanvasElement | null = null;
      if (preserveContent && c.width > 0 && c.height > 0) {
        prevImg = document.createElement("canvas");
        prevImg.width = c.width;
        prevImg.height = c.height;
        prevImg.getContext("2d")?.drawImage(c, 0, 0);
      }
      c.width = exportW;
      c.height = exportH;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.fillStyle = bg === "dark" ? "#000000" : "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      if (prevImg) {
        ctx.drawImage(prevImg, 0, 0, c.width, c.height);
      }
      if (sizeChanged) {
        sketchUndoStack.current = [];
        setCanUndo(false);
      }
      sketchInitialized.current = true;
      exportSketch(c);
    },
    [exportW, exportH, exportSketch]
  );

  const loadSketchFromDataUrl = useCallback(
    (dataUrl: string | null, bg: "dark" | "light") => {
      const c = sketchCanvasRef.current;
      if (!c) return;
      const token = ++sketchLoadTokenRef.current;
      c.width = exportW;
      c.height = exportH;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.fillStyle = bg === "dark" ? "#000000" : "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      sketchUndoStack.current = [];
      setCanUndo(false);
      sketchInitialized.current = true;
      if (!dataUrl) {
        if (activeRef.current && sourceModeRef.current === "sketch") {
          onDraftExport(c.toDataURL("image/png"));
        }
        return;
      }
      const im = new Image();
      im.onload = () => {
        if (token !== sketchLoadTokenRef.current) return;
        const c2 = sketchCanvasRef.current;
        if (!c2) return;
        const ctx2 = c2.getContext("2d", { willReadFrequently: true });
        if (!ctx2) return;
        ctx2.fillStyle = bg === "dark" ? "#000000" : "#ffffff";
        ctx2.fillRect(0, 0, c2.width, c2.height);
        ctx2.drawImage(im, 0, 0, c2.width, c2.height);
        if (activeRef.current && sourceModeRef.current === "sketch") {
          onDraftExport(c2.toDataURL("image/png"));
        }
      };
      im.src = dataUrl;
    },
    [exportW, exportH, onDraftExport]
  );

  // Sync sketch canvas with the active tab's sketch, sketch mode, and target size.
  // Hidden instances stay idle so they never overwrite the active tab's draft.
  useEffect(() => {
    if (!active) return;
    const c = sketchCanvasRef.current;
    if (!c) return;
    if (sketchDataUrl !== lastSyncedSketchRef.current) {
      lastSyncedSketchRef.current = sketchDataUrl;
      loadSketchFromDataUrl(sketchDataUrl, sketchBg);
      return;
    }
    if (sourceMode !== "sketch") return;
    if (!sketchInitialized.current || c.width !== exportW || c.height !== exportH) {
      initSketchCanvas(sketchBg, sketchInitialized.current);
    } else {
      onDraftExport(c.toDataURL("image/png"));
    }
  }, [
    active,
    sketchDataUrl,
    sourceMode,
    exportW,
    exportH,
    sketchBg,
    loadSketchFromDataUrl,
    initSketchCanvas,
    onDraftExport,
  ]);

  // Sync image mode export
  useEffect(() => {
    if (!active) return;
    if (sourceMode === "image") {
      onDraftExport(uploadedDataUrl);
    }
  }, [active, sourceMode, uploadedDataUrl, onDraftExport]);

  // --- OpenPose render & export ---
  const exportCleanOpenPose = useCallback(
    (curPeople: PosePoint[][]) => {
      const off = document.createElement("canvas");
      off.width = exportW;
      off.height = exportH;
      const ctx = off.getContext("2d");
      if (!ctx) return;
      drawOpenPoseCanvas(ctx, exportW, exportH, curPeople, false, null);
      onDraftExport(off.toDataURL("image/png"));
    },
    [exportW, exportH, onDraftExport]
  );

  useEffect(() => {
    if (!active) return;
    if (sourceMode !== "openpose") return;
    const c = poseCanvasRef.current;
    if (!c) return;
    c.width = exportW;
    c.height = exportH;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    drawOpenPoseCanvas(
      ctx,
      exportW,
      exportH,
      people,
      true,
      dragTarget && dragTarget.ptIdx >= 0
        ? { personIdx: dragTarget.personIdx, ptIdx: dragTarget.ptIdx }
        : null
    );
  }, [active, sourceMode, exportW, exportH, people, dragTarget]);

  // Export clean OpenPose whenever entering OpenPose mode or releasing drag / changing pose
  useEffect(() => {
    if (!active) return;
    if (sourceMode === "openpose" && !dragTarget) {
      exportCleanOpenPose(people);
    }
  }, [active, sourceMode, people, dragTarget, exportCleanOpenPose]);

  // Sketch drawing handlers
  const getSketchPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = sketchCanvasRef.current!;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * c.width) / r.width,
      y: ((e.clientY - r.top) * c.height) / r.height,
    };
  };

  const pushSketchUndo = () => {
    const c = sketchCanvasRef.current;
    const ctx = c?.getContext("2d", { willReadFrequently: true });
    if (!c || !ctx) return;
    const snap = ctx.getImageData(0, 0, c.width, c.height);
    sketchUndoStack.current.push(snap);
    if (sketchUndoStack.current.length > 25) sketchUndoStack.current.shift();
    setCanUndo(true);
  };

  const undoSketch = () => {
    const c = sketchCanvasRef.current;
    const ctx = c?.getContext("2d", { willReadFrequently: true });
    if (!c || !ctx || sketchUndoStack.current.length === 0) return;
    const snap = sketchUndoStack.current.pop()!;
    if (snap.width !== c.width || snap.height !== c.height) {
      // Snapshots from a previous canvas size cannot be restored safely.
      sketchUndoStack.current = [];
      setCanUndo(false);
      return;
    }
    ctx.putImageData(snap, 0, 0);
    setCanUndo(sketchUndoStack.current.length > 0);
    exportSketch(c);
  };

  const strokeSketch = (
    x: number,
    y: number,
    from: { x: number; y: number } | null
  ) => {
    const c = sketchCanvasRef.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = sketchSize;
    const strokeCol =
      sketchTool === "eraser"
        ? sketchBg === "dark"
          ? "#000000"
          : "#ffffff"
        : sketchColor;
    ctx.strokeStyle = strokeCol;
    ctx.fillStyle = strokeCol;
    if (from) {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, sketchSize / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const toggleSketchBackground = () => {
    const next = sketchBg === "dark" ? "light" : "dark";
    setSketchBg(next);
    setSketchColor(next === "dark" ? "#ffffff" : "#111111");
    sketchUndoStack.current = [];
    setCanUndo(false);
    initSketchCanvas(next, false);
  };

  const drawUnderlayToSketch = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const im = new Image();
      im.onload = () => {
        const c = sketchCanvasRef.current;
        const ctx = c?.getContext("2d");
        if (!c || !ctx) return;
        sketchLoadTokenRef.current += 1;
        pushSketchUndo();
        ctx.fillStyle = sketchBg === "dark" ? "#000000" : "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        const scale = Math.min(c.width / im.naturalWidth, c.height / im.naturalHeight);
        const dw = im.naturalWidth * scale;
        const dh = im.naturalHeight * scale;
        ctx.drawImage(im, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
        exportSketch(c);
      };
      im.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  // OpenPose interaction handlers
  const getPoseNorm = (e: React.PointerEvent<HTMLCanvasElement>): PosePoint => {
    const c = poseCanvasRef.current!;
    const r = c.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    };
  };

  const handlePosePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const norm = getPoseNorm(e);

    // Hold Shift to move the nearest person as a whole
    let bestP = 0;
    let bestPt = -1;
    let bestDist = 0.045;

    for (let pIdx = 0; pIdx < people.length; pIdx++) {
      const pts = people[pIdx];
      for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(pts[i].x - norm.x, pts[i].y - norm.y);
        if (d < bestDist) {
          bestDist = d;
          bestP = pIdx;
          bestPt = i;
        }
      }
    }

    if (e.shiftKey || bestPt === -1) {
      // Check if clicking near torso (midpoint of neck & hips) to move whole skeleton
      let nearestP = 0;
      let nearestD = Infinity;
      for (let pIdx = 0; pIdx < people.length; pIdx++) {
        const neck = people[pIdx][1];
        const hip = people[pIdx][8];
        const cx = (neck.x + hip.x) / 2;
        const cy = (neck.y + hip.y) / 2;
        const d = Math.hypot(cx - norm.x, cy - norm.y);
        if (d < nearestD) {
          nearestD = d;
          nearestP = pIdx;
        }
      }
      if (e.shiftKey || nearestD < 0.22) {
        setDragTarget({ personIdx: nearestP, ptIdx: -1, lastNorm: norm });
      }
      return;
    }

    setDragTarget({ personIdx: bestP, ptIdx: bestPt, lastNorm: norm });
  };

  const handlePosePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragTarget) return;
    const norm = getPoseNorm(e);
    const dx = norm.x - dragTarget.lastNorm.x;
    const dy = norm.y - dragTarget.lastNorm.y;

    setPeople((prev) =>
      prev.map((pts, pIdx) => {
        if (pIdx !== dragTarget.personIdx) return pts;
        if (dragTarget.ptIdx === -1) {
          return pts.map((pt) => ({ x: pt.x + dx, y: pt.y + dy }));
        }
        return pts.map((pt, i) =>
          i === dragTarget.ptIdx ? { x: norm.x, y: norm.y } : pt
        );
      })
    );
    setDragTarget((prev) => (prev ? { ...prev, lastNorm: norm } : null));
  };

  const scaleAllPoses = (factor: number) => {
    setPeople((prev) =>
      prev.map((pts) => {
        const cx = pts[1].x;
        const cy = pts[1].y;
        return pts.map((pt) => ({
          x: cx + (pt.x - cx) * factor,
          y: cy + (pt.y - cy) * factor,
        }));
      })
    );
  };

  const mirrorAllPoses = () => {
    setPeople((prev) =>
      prev.map((pts) => pts.map((pt) => ({ x: 1 - pt.x, y: pt.y })))
    );
  };

  const activePreviewSrc = livePreviewB64
    ? livePreviewB64.startsWith("data:")
      ? livePreviewB64
      : `data:image/png;base64,${livePreviewB64}`
    : resultImageSrc;

  const showDraftPane = viewMode === "draft" || viewMode === "split";
  const showResultPane = viewMode === "result" || viewMode === "split";
  const controlPreviewActive = Boolean(showControlPreview && controlPreviewUrl);
  const sketchVisible = sourceMode === "sketch" && !controlPreviewActive;
  const poseVisible = sourceMode === "openpose" && !controlPreviewActive;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Primary Draft Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 bg-[#12141a]/95 px-3 py-2">
        {/* Source Mode Switch */}
        <div className="flex items-center gap-1 rounded-lg border border-white/8 bg-[#0c0d11] p-0.5">
          {(
            [
              { id: "image", icon: ImageIcon, label: t.draftSourceImage },
              { id: "sketch", icon: Pencil, label: t.draftSourceSketch },
              { id: "openpose", icon: PersonStanding, label: t.draftSourceOpenPose },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = sourceMode === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSourceModeChange(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? "bg-indigo-500/25 text-indigo-100 ring-1 ring-indigo-400/40"
                    : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Right View & Preview Controls */}
        <div className="flex items-center gap-1.5">
          {controlPreviewUrl && (
            <button
              onClick={onToggleControlPreview}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm font-medium transition ${
                showControlPreview
                  ? "border-fuchsia-400/50 bg-fuchsia-500/20 text-fuchsia-200"
                  : "border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10"
              }`}
              title={t.previewControlMap}
            >
              <Eye className="h-3.5 w-3.5" />
              {t.previewControlMap}
            </button>
          )}

          <div className="flex items-center gap-0.5 rounded-lg border border-white/8 bg-[#0c0d11] p-0.5">
            {(
              [
                { id: "draft", label: t.viewDraft },
                { id: "split", label: t.viewSplit, icon: Columns2 },
                { id: "result", label: t.viewResult },
              ] as const
            ).map((vm) => (
              <button
                key={vm.id}
                onClick={() => setViewMode(vm.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium transition ${
                  viewMode === vm.id
                    ? "bg-white/12 text-white"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                {"icon" in vm && vm.icon && <vm.icon className="h-3 w-3" />}
                {vm.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Contextual Sub-Toolbar for Sketch / OpenPose / Image */}
      {sourceMode === "sketch" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/6 bg-[#0e1015] px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setSketchTool("brush")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-sm font-medium ${
                sketchTool === "brush"
                  ? "bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-400/40"
                  : "text-zinc-400 hover:bg-white/5"
              }`}
            >
              <Paintbrush className="h-3 w-3" /> {t.brush}
            </button>
            <button
              onClick={() => setSketchTool("eraser")}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-sm font-medium ${
                sketchTool === "eraser"
                  ? "bg-white/15 text-white ring-1 ring-white/25"
                  : "text-zinc-400 hover:bg-white/5"
              }`}
            >
              <Eraser className="h-3 w-3" /> {t.erase}
            </button>

            <div className="mx-1 h-4 w-px bg-white/10" />

            <input
              type="range"
              min={2}
              max={64}
              value={sketchSize}
              onChange={(e) => setSketchSize(Number(e.target.value))}
              className="h-1 w-20 cursor-pointer"
            />
            <span className="w-7 font-mono text-xs text-zinc-400">
              {sketchSize}px
            </span>

            <div className="mx-1 h-4 w-px bg-white/10" />

            <div className="flex items-center gap-1">
              {SKETCH_COLORS.map((col) => (
                <button
                  key={col}
                  onClick={() => {
                    setSketchColor(col);
                    setSketchTool("brush");
                  }}
                  style={{ backgroundColor: col }}
                  className={`h-4 w-4 rounded-full border transition ${
                    sketchColor === col && sketchTool === "brush"
                      ? "scale-110 border-indigo-300 ring-2 ring-indigo-400/60"
                      : "border-white/25 hover:scale-105"
                  }`}
                />
              ))}
              <input
                type="color"
                value={sketchColor}
                onChange={(e) => {
                  setSketchColor(e.target.value);
                  setSketchTool("brush");
                }}
                className="h-4 w-5 cursor-pointer rounded border-0 bg-transparent p-0"
                title="Custom color"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={toggleSketchBackground}
              className="rounded border border-white/10 bg-white/5 px-2 py-1 text-sm text-zinc-300 hover:bg-white/10"
            >
              {sketchBg === "dark" ? t.bgBlack : t.bgWhite}
            </button>
            <input
              ref={sketchUnderlayRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) drawUnderlayToSketch(f);
                e.target.value = "";
              }}
            />
            <button
              onClick={() => sketchUnderlayRef.current?.click()}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-sm text-zinc-300 hover:bg-white/5"
            >
              <Upload className="h-3 w-3" /> {t.importUnderlay}
            </button>
            <button
              onClick={undoSketch}
              disabled={!canUndo}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-sm text-zinc-300 hover:bg-white/5 disabled:opacity-40"
            >
              <Undo2 className="h-3 w-3" /> {t.undo}
            </button>
            <button
              onClick={() => {
                pushSketchUndo();
                initSketchCanvas(sketchBg, false);
              }}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-sm text-zinc-300 hover:bg-red-500/15 hover:text-red-300"
            >
              <RotateCcw className="h-3 w-3" /> {t.clear}
            </button>
          </div>
        </div>
      )}

      {sourceMode === "openpose" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/6 bg-[#0e1015] px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "standing", label: t.poseStanding },
                { id: "portrait", label: t.posePortrait },
                { id: "waving", label: t.poseWaving },
                { id: "sitting", label: t.poseSitting },
                { id: "dynamic", label: t.poseDynamic },
              ] as const
            ).map((pr) => (
              <button
                key={pr.id}
                onClick={() => setPeople([clonePose(POSE_PRESETS[pr.id])])}
                className="rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-sm text-zinc-300 hover:border-indigo-400/40 hover:bg-indigo-500/15 hover:text-indigo-200"
              >
                {pr.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <span className="mr-1 hidden text-xs text-zinc-500 xl:inline">
              {t.openPoseDragHint}
            </span>
            <button
              onClick={() => scaleAllPoses(1.1)}
              className="rounded border border-white/10 p-1 text-zinc-300 hover:bg-white/10"
              title="Scale +"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => scaleAllPoses(0.9)}
              className="rounded border border-white/10 p-1 text-zinc-300 hover:bg-white/10"
              title="Scale -"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={mirrorAllPoses}
              className="rounded border border-white/10 p-1 text-zinc-300 hover:bg-white/10"
              title="Mirror"
            >
              <FlipHorizontal2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() =>
                setPeople((prev) =>
                  prev.length < 3
                    ? [...prev, clonePose(POSE_PRESETS.standing, prev.length === 1 ? 0.22 : -0.22)]
                    : prev
                )
              }
              disabled={people.length >= 3}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-sm text-zinc-300 hover:bg-white/10 disabled:opacity-40"
              title={t.addPerson}
            >
              <Plus className="h-3 w-3" /> {t.addPerson}
            </button>
            {people.length > 1 && (
              <button
                onClick={() => setPeople((prev) => prev.slice(0, -1))}
                className="rounded border border-white/10 p-1 text-zinc-400 hover:bg-red-500/20 hover:text-red-300"
                title={t.removePerson}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {sourceMode === "image" && uploadedDataUrl && (
        <div className="flex items-center justify-between gap-2 border-b border-white/6 bg-[#0e1015] px-3 py-1.5">
          <div className="flex items-center gap-2 text-sm text-zinc-400">
            {imgMeta && (
              <span className="font-mono text-zinc-300">
                {imgMeta.w}×{imgMeta.h}
              </span>
            )}
            {imgMeta && (
              <button
                onClick={() => {
                  const ratio = imgMeta.w / imgMeta.h;
                  const targetArea = 1024 * 1024;
                  const h = Math.max(512, Math.min(1536, Math.round(Math.sqrt(targetArea / ratio) / 64) * 64));
                  const w = Math.max(512, Math.min(1536, Math.round((h * ratio) / 64) * 64));
                  onMatchSize(w, h);
                }}
                className="inline-flex items-center gap-1 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-sm text-zinc-300 hover:border-indigo-400/40 hover:text-indigo-200"
              >
                <Maximize className="h-3 w-3" /> {t.matchSize}
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-sm text-zinc-300 hover:bg-white/5"
            >
              <Upload className="h-3 w-3" /> {t.replace}
            </button>
            <button
              onClick={() => {
                setImgMeta(null);
                onClearUploaded();
              }}
              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-sm text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" /> {t.clear}
            </button>
          </div>
        </div>
      )}

      {/* Hidden File Input */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFile(f);
          e.target.value = "";
        }}
      />

      {/* Main Split / Single Canvas Stage */}
      <div className="relative flex min-h-0 flex-1 gap-3 overflow-hidden p-4">
        {/* LEFT PANE: Interactive Draft / Sketch / OpenPose / Control Map */}
        {/* Kept mounted (hidden instead of unmounted) so the sketch canvas keeps its bitmap. */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f && f.type.startsWith("image/")) {
              onSourceModeChange("image");
              handleFile(f);
            }
          }}
          className={`relative ${showDraftPane ? "flex" : "hidden"} min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-xl border bg-[#0e1015]/80 p-3 transition ${
            dragOver
              ? "border-indigo-400 bg-indigo-500/10"
              : "border-white/8"
          }`}
        >
            {/* Pane corner label */}
            <div className="pointer-events-none absolute top-2 left-2.5 z-10 rounded bg-black/65 px-2 py-0.5 text-xs font-medium text-zinc-300 backdrop-blur-xs">
              {showControlPreview && controlPreviewUrl
                ? t.controlMapLabel
                : sourceMode === "sketch"
                ? t.draftSourceSketch
                : sourceMode === "openpose"
                ? t.draftSourceOpenPose
                : t.draftSourceImage}
              {" · "}
              {exportW}×{exportH}
            </div>

            {controlPreviewActive ? (
              <img
                src={controlPreviewUrl!}
                alt="ControlNet preview"
                className="max-h-full max-w-full rounded-lg border border-fuchsia-400/40 object-contain shadow-xl"
              />
            ) : sourceMode === "image" ? (
              uploadedDataUrl ? (
                <img
                  src={uploadedDataUrl}
                  alt="Draft"
                  className="max-h-full max-w-full rounded-lg border border-white/10 object-contain shadow-xl"
                />
              ) : (
                <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                  <button
                    onClick={() => uploadInputRef.current?.click()}
                    className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-white/15 bg-white/[0.02] px-8 py-10 transition hover:border-indigo-400/50 hover:bg-indigo-500/5"
                  >
                    <Upload className="h-7 w-7 text-indigo-400" />
                    <div className="text-sm font-medium text-zinc-200">
                      {t.dropDraftTitle}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {t.dropDraftDesc}
                    </div>
                  </button>
                  <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-zinc-500">
                    <span className="inline-flex items-center gap-1 rounded-md border border-white/8 bg-white/[0.03] px-2 py-1">
                      <ClipboardPaste className="h-3 w-3" /> Ctrl+V
                    </span>
                    {onLoadFromActiveGallery && (
                      <button
                        onClick={onLoadFromActiveGallery}
                        className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-zinc-300 hover:border-indigo-400/40 hover:text-indigo-200"
                      >
                        {t.useLatestOutput}
                      </button>
                    )}
                  </div>
                </div>
              )
            ) : null}
            <canvas
              ref={sketchCanvasRef}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                sketchLoadTokenRef.current += 1;
                pushSketchUndo();
                setSketchDrawing(true);
                const pt = getSketchPos(e);
                sketchLastPos.current = pt;
                strokeSketch(pt.x, pt.y, null);
              }}
              onPointerMove={(e) => {
                if (!sketchDrawing) return;
                const pt = getSketchPos(e);
                strokeSketch(pt.x, pt.y, sketchLastPos.current);
                sketchLastPos.current = pt;
              }}
              onPointerUp={() => {
                if (!sketchDrawing) return;
                setSketchDrawing(false);
                sketchLastPos.current = null;
                const c = sketchCanvasRef.current;
                if (c) exportSketch(c);
              }}
              style={{
                aspectRatio: `${exportW} / ${exportH}`,
                display: sketchVisible ? undefined : "none",
              }}
              className="max-h-full max-w-full cursor-crosshair touch-none rounded-lg border border-white/15 shadow-xl"
            />
            <canvas
              ref={poseCanvasRef}
              onPointerDown={handlePosePointerDown}
              onPointerMove={handlePosePointerMove}
              onPointerUp={() => setDragTarget(null)}
              style={{
                aspectRatio: `${exportW} / ${exportH}`,
                display: poseVisible ? undefined : "none",
              }}
              className="max-h-full max-w-full cursor-grab touch-none rounded-lg border border-white/15 shadow-xl active:cursor-grabbing"
            />
          </div>

        {/* RIGHT PANE: Generated Result / Live Preview */}
        {showResultPane && (
          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-xl border border-white/8 bg-[#0e1015]/80 p-3">
            <div className="pointer-events-none absolute top-2 left-2.5 z-10 rounded bg-black/65 px-2 py-0.5 text-xs font-medium text-zinc-300 backdrop-blur-xs">
              {!browsingDuringBusy && (isBusy || livePreviewB64)
                ? t.livePreview
                : t.viewResult}
            </div>

            {browsingDuringBusy && (
              <button
                type="button"
                onClick={onReturnToLivePreview}
                className="absolute top-2 right-2 z-10 inline-flex items-center gap-1.5 rounded-md border border-indigo-400/40 bg-[#12141a]/92 px-2 py-1 text-xs font-medium text-indigo-200 shadow-lg backdrop-blur-sm transition hover:bg-indigo-500/20"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
                {t.viewLivePreview}
              </button>
            )}

            {activePreviewSrc ? (
              <img
                src={activePreviewSrc}
                alt="Output preview"
                className={`h-full w-full object-contain drop-shadow-xl ${
                  mcpRunning
                    ? "ring-1 ring-violet-400/30"
                    : ""
                }`}
              />
            ) : (
              <div className="text-center text-xs text-zinc-600">
                {t.resultWillAppearHere}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
