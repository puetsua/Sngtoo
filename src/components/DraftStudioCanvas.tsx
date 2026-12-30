import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import {
  ClipboardPaste, Columns2, Eraser, Eye, FlipHorizontal2, Image as ImageIcon,
  Maximize, Paintbrush, Pencil, PersonStanding, Plus, RotateCcw, ScanSearch, Trash2, Undo2, Upload, ZoomIn, ZoomOut,
} from "lucide-react";
import type { TranslationDict } from "../i18n";
import {
  CANVAS_BLACK, CANVAS_WHITE, clonePosePreset, drawOpenPoseCanvas, drawRoundStroke,
  getCanvasPoint, readImageFile, SKETCH_COLORS, useClipboardImagePaste, type PosePoint,
} from "../utils/canvasUtils";

export type DraftSourceMode = "image" | "sketch" | "openpose";
export type DraftViewMode = "draft" | "split" | "result";

const TOOL_BTN = "ds-focus-ring inline-flex items-center gap-1 rounded-chip border border-line-control px-2 py-1 text-sm text-fg transition hover:bg-state-hover disabled:opacity-40";
const ICON_BTN = "ds-focus-ring inline-flex h-control-sm w-control-sm items-center justify-center rounded-chip border border-line-control text-fg hover:bg-state-hover";

export function DraftStudioCanvas({
  t, active = true, sourceMode, onSourceModeChange, targetWidth, targetHeight, onMatchSize,
  uploadedDataUrl, onUploadImage, onClearUploaded, onLoadFromActiveGallery,
  onDraftExport, sketchDataUrl, onSketchChange, controlPreviewUrl, showControlPreview,
  onToggleControlPreview, resultImageSrc, livePreviewB64, isBusy, mcpRunning, browsingDuringBusy, onReturnToLivePreview,
  resultStageRef, resultOverlay, resultHud, onInterrogateDraft,
}: {
  t: TranslationDict; active?: boolean; sourceMode: DraftSourceMode; onSourceModeChange: (m: DraftSourceMode) => void;
  targetWidth: number; targetHeight: number; onMatchSize: (w: number, h: number) => void;
  uploadedDataUrl: string | null; onUploadImage: (dataUrl: string, w: number, h: number) => void;
  onClearUploaded: () => void; onLoadFromActiveGallery: (() => void) | null;
  onDraftExport: (dataUrl: string | null) => void; sketchDataUrl: string | null; onSketchChange: (dataUrl: string | null) => void;
  controlPreviewUrl: string | null; showControlPreview: boolean; onToggleControlPreview: () => void;
  resultImageSrc: string | null; livePreviewB64: string | null; isBusy: boolean; mcpRunning: boolean;
  browsingDuringBusy: boolean; onReturnToLivePreview: () => void;
  resultStageRef?: Ref<HTMLDivElement>; resultOverlay?: ReactNode; resultHud?: ReactNode; onInterrogateDraft?: () => void;
}) {
  const [viewMode, setViewMode] = useState<DraftViewMode>("split");
  const [dragOver, setDragOver] = useState(false);
  const [imgMeta, setImgMeta] = useState<{ w: number; h: number } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const sketchUnderlayRef = useRef<HTMLInputElement | null>(null);

  const sketchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sketchTool, setSketchTool] = useState<"brush" | "eraser">("brush");
  const [sketchColor, setSketchColor] = useState(CANVAS_WHITE);
  const [sketchSize, setSketchSize] = useState(10);
  const [sketchBg, setSketchBg] = useState<"dark" | "light">("dark");
  const [sketchDrawing, setSketchDrawing] = useState(false);
  const sketchLastPos = useRef<PosePoint | null>(null);
  const sketchUndoStack = useRef<ImageData[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const sketchInitRef = useRef(false);
  const sketchLoadTokenRef = useRef(0);
  const lastSyncedSketchRef = useRef<string | null | undefined>(undefined);
  const activeRef = useRef(active); activeRef.current = active;
  const sourceModeRef = useRef(sourceMode); sourceModeRef.current = sourceMode;

  const poseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [people, setPeople] = useState<PosePoint[][]>(() => [clonePosePreset("standing")]);
  const [dragTarget, setDragTarget] = useState<{ personIdx: number; ptIdx: number; lastNorm: PosePoint } | null>(null);

  const exportW = Math.max(512, Math.min(1280, targetWidth || 832));
  const exportH = Math.max(512, Math.min(1280, targetHeight || 1216));

  useEffect(() => {
    if (!uploadedDataUrl) return setImgMeta(null);
    let cancelled = false;
    const img = new Image();
    img.onload = () => { if (!cancelled && img.naturalWidth > 0 && img.naturalHeight > 0) setImgMeta({ w: img.naturalWidth, h: img.naturalHeight }); };
    img.onerror = () => { if (!cancelled) setImgMeta(null); };
    img.src = uploadedDataUrl;
    return () => { cancelled = true; };
  }, [uploadedDataUrl]);

  const handleFile = useCallback((file: File) => readImageFile(file, (url, w, h) => { setImgMeta({ w, h }); onUploadImage(url, w, h); }), [onUploadImage]);
  useClipboardImagePaste(active, useCallback((f: File) => { onSourceModeChange("image"); handleFile(f); }, [handleFile, onSourceModeChange]));

  const exportSketch = useCallback((c: HTMLCanvasElement) => {
    const dataUrl = c.toDataURL("image/png");
    lastSyncedSketchRef.current = dataUrl;
    onSketchChange(dataUrl);
    if (activeRef.current) onDraftExport(dataUrl);
  }, [onDraftExport, onSketchChange]);

  const initSketchCanvas = useCallback((bg: "dark" | "light", preserve = false) => {
    const c = sketchCanvasRef.current;
    if (!c) return;
    sketchLoadTokenRef.current += 1;
    const resized = c.width !== exportW || c.height !== exportH;
    let prev: HTMLCanvasElement | null = null;
    if (preserve && c.width > 0 && c.height > 0) {
      prev = document.createElement("canvas");
      prev.width = c.width; prev.height = c.height;
      prev.getContext("2d")?.drawImage(c, 0, 0);
    }
    c.width = exportW; c.height = exportH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.fillStyle = bg === "dark" ? CANVAS_BLACK : CANVAS_WHITE;
    ctx.fillRect(0, 0, c.width, c.height);
    if (prev) ctx.drawImage(prev, 0, 0, c.width, c.height);
    if (resized) { sketchUndoStack.current = []; setCanUndo(false); }
    sketchInitRef.current = true;
    exportSketch(c);
  }, [exportW, exportH, exportSketch]);

  const loadSketchFromDataUrl = useCallback((dataUrl: string | null, bg: "dark" | "light") => {
    const c = sketchCanvasRef.current;
    if (!c) return;
    const token = ++sketchLoadTokenRef.current;
    c.width = exportW; c.height = exportH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.fillStyle = bg === "dark" ? CANVAS_BLACK : CANVAS_WHITE;
    ctx.fillRect(0, 0, c.width, c.height);
    sketchUndoStack.current = []; setCanUndo(false); sketchInitRef.current = true;
    if (!dataUrl) {
      if (activeRef.current && sourceModeRef.current === "sketch") onDraftExport(c.toDataURL("image/png"));
      return;
    }
    const im = new Image();
    im.onload = () => {
      if (token !== sketchLoadTokenRef.current || !sketchCanvasRef.current) return;
      const c2 = sketchCanvasRef.current, ctx2 = c2.getContext("2d", { willReadFrequently: true });
      if (!ctx2) return;
      ctx2.fillStyle = bg === "dark" ? CANVAS_BLACK : CANVAS_WHITE;
      ctx2.fillRect(0, 0, c2.width, c2.height);
      ctx2.drawImage(im, 0, 0, c2.width, c2.height);
      if (activeRef.current && sourceModeRef.current === "sketch") onDraftExport(c2.toDataURL("image/png"));
    };
    im.src = dataUrl;
  }, [exportW, exportH, onDraftExport]);

  useEffect(() => {
    if (!active || !sketchCanvasRef.current) return;
    if (sketchDataUrl !== lastSyncedSketchRef.current) {
      lastSyncedSketchRef.current = sketchDataUrl;
      loadSketchFromDataUrl(sketchDataUrl, sketchBg);
      return;
    }
    if (sourceMode !== "sketch") return;
    const c = sketchCanvasRef.current;
    if (!sketchInitRef.current || c.width !== exportW || c.height !== exportH) initSketchCanvas(sketchBg, sketchInitRef.current);
    else onDraftExport(c.toDataURL("image/png"));
  }, [active, sketchDataUrl, sourceMode, exportW, exportH, sketchBg, loadSketchFromDataUrl, initSketchCanvas, onDraftExport]);

  useEffect(() => { if (active && sourceMode === "image") onDraftExport(uploadedDataUrl); }, [active, sourceMode, uploadedDataUrl, onDraftExport]);

  useEffect(() => {
    if (!active || sourceMode !== "openpose" || !poseCanvasRef.current) return;
    const c = poseCanvasRef.current;
    c.width = exportW; c.height = exportH;
    const ctx = c.getContext("2d");
    if (ctx) drawOpenPoseCanvas(ctx, exportW, exportH, people, true, dragTarget && dragTarget.ptIdx >= 0 ? dragTarget : null);
  }, [active, sourceMode, exportW, exportH, people, dragTarget]);

  useEffect(() => {
    if (!active || sourceMode !== "openpose" || dragTarget) return;
    const off = document.createElement("canvas");
    off.width = exportW; off.height = exportH;
    const ctx = off.getContext("2d");
    if (!ctx) return;
    drawOpenPoseCanvas(ctx, exportW, exportH, people, false, null);
    onDraftExport(off.toDataURL("image/png"));
  }, [active, sourceMode, exportW, exportH, people, dragTarget, onDraftExport]);

  const pushSketchUndo = () => {
    const c = sketchCanvasRef.current, ctx = c?.getContext("2d", { willReadFrequently: true });
    if (!c || !ctx) return;
    sketchUndoStack.current.push(ctx.getImageData(0, 0, c.width, c.height));
    if (sketchUndoStack.current.length > 25) sketchUndoStack.current.shift();
    setCanUndo(true);
  };

  const undoSketch = () => {
    const c = sketchCanvasRef.current, ctx = c?.getContext("2d", { willReadFrequently: true });
    const snap = sketchUndoStack.current.pop();
    if (!c || !ctx || !snap) return;
    if (snap.width !== c.width || snap.height !== c.height) { sketchUndoStack.current = []; setCanUndo(false); return; }
    ctx.putImageData(snap, 0, 0);
    setCanUndo(sketchUndoStack.current.length > 0);
    exportSketch(c);
  };

  const strokeSketch = (x: number, y: number, from: PosePoint | null) => {
    const ctx = sketchCanvasRef.current?.getContext("2d");
    if (!ctx) return;
    const col = sketchTool === "eraser" ? (sketchBg === "dark" ? CANVAS_BLACK : CANVAS_WHITE) : sketchColor;
    drawRoundStroke(ctx, x, y, from, sketchSize, col);
  };

  const drawUnderlayToSketch = (file: File) => readImageFile(file, (dataUrl) => {
    const im = new Image();
    im.onload = () => {
      const c = sketchCanvasRef.current, ctx = c?.getContext("2d");
      if (!c || !ctx) return;
      sketchLoadTokenRef.current += 1;
      pushSketchUndo();
      ctx.fillStyle = sketchBg === "dark" ? CANVAS_BLACK : CANVAS_WHITE;
      ctx.fillRect(0, 0, c.width, c.height);
      const scale = Math.min(c.width / im.naturalWidth, c.height / im.naturalHeight);
      const dw = im.naturalWidth * scale, dh = im.naturalHeight * scale;
      ctx.drawImage(im, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
      exportSketch(c);
    };
    im.src = dataUrl;
  });

  const getPoseNorm = (e: React.PointerEvent<HTMLCanvasElement>): PosePoint => {
    const r = poseCanvasRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const handlePoseDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const norm = getPoseNorm(e);
    let bestP = 0, bestPt = -1, bestDist = 0.045;
    people.forEach((pts, pIdx) => pts.forEach((pt, i) => {
      const d = Math.hypot(pt.x - norm.x, pt.y - norm.y);
      if (d < bestDist) { bestDist = d; bestP = pIdx; bestPt = i; }
    }));
    if (e.shiftKey || bestPt === -1) {
      let nearestP = 0, nearestD = Infinity;
      people.forEach((pts, pIdx) => {
        const d = Math.hypot((pts[1].x + pts[8].x) / 2 - norm.x, (pts[1].y + pts[8].y) / 2 - norm.y);
        if (d < nearestD) { nearestD = d; nearestP = pIdx; }
      });
      if (e.shiftKey || nearestD < 0.22) setDragTarget({ personIdx: nearestP, ptIdx: -1, lastNorm: norm });
      return;
    }
    setDragTarget({ personIdx: bestP, ptIdx: bestPt, lastNorm: norm });
  };

  const handlePoseMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragTarget) return;
    const norm = getPoseNorm(e), dx = norm.x - dragTarget.lastNorm.x, dy = norm.y - dragTarget.lastNorm.y;
    setPeople((prev) => prev.map((pts, pIdx) =>
      pIdx !== dragTarget.personIdx ? pts
        : dragTarget.ptIdx === -1 ? pts.map((pt) => ({ x: pt.x + dx, y: pt.y + dy }))
        : pts.map((pt, i) => (i === dragTarget.ptIdx ? norm : pt))
    ));
    setDragTarget((prev) => (prev ? { ...prev, lastNorm: norm } : null));
  };

  const scalePoses = (f: number) => setPeople((prev) => prev.map((pts) => pts.map((pt) => ({ x: pts[1].x + (pt.x - pts[1].x) * f, y: pts[1].y + (pt.y - pts[1].y) * f }))));
  const activePreviewSrc = livePreviewB64 ? (livePreviewB64.startsWith("data:") ? livePreviewB64 : `data:image/png;base64,${livePreviewB64}`) : resultImageSrc;
  const controlPreviewActive = Boolean(showControlPreview && controlPreviewUrl);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface px-3 py-2">
        <div className="flex items-center gap-1 rounded-card border border-line-subtle bg-sunken p-0.5">
          {([["image", ImageIcon, t.draftSourceImage], ["sketch", Pencil, t.draftSourceSketch], ["openpose", PersonStanding, t.draftSourceOpenPose]] as const).map(([id, Icon, label]) => (
            <button key={id} type="button" onClick={() => onSourceModeChange(id)}
              className={`ds-focus-ring inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs font-medium transition ${sourceMode === id ? "border border-line-accent bg-accent-soft text-fg-strong" : "text-fg-muted hover:bg-state-hover hover:text-fg"}`}
            >
              <Icon aria-hidden="true" className="h-icon-sm w-icon-sm" />{label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {controlPreviewUrl && (
            <button type="button" onClick={onToggleControlPreview} title={t.previewControlMap}
              className={`ds-focus-ring inline-flex items-center gap-1 rounded-control border px-2 py-1 text-sm font-medium transition ${showControlPreview ? "border-line-accent bg-accent-soft text-fg-accent" : "border-line-control bg-state-hover text-fg hover:bg-state-active"}`}
            >
              <Eye aria-hidden="true" className="h-icon-sm w-icon-sm" />{t.previewControlMap}
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-card border border-line-subtle bg-sunken p-0.5">
            {([["draft", t.viewDraft], ["split", t.viewSplit, Columns2], ["result", t.viewResult]] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" onClick={() => setViewMode(id)}
                className={`ds-focus-ring inline-flex items-center gap-1 rounded-control px-2 py-1 text-sm font-medium transition ${viewMode === id ? "bg-state-active text-fg-strong" : "text-fg-subtle hover:text-fg"}`}
              >
                {Icon && <Icon aria-hidden="true" className="h-3 w-3" />}{label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {sourceMode === "sketch" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-canvas px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {([["brush", Paintbrush, t.brush], ["eraser", Eraser, t.erase]] as const).map(([tool, Icon, label]) => (
              <button key={tool} type="button" onClick={() => setSketchTool(tool)}
                className={`ds-focus-ring inline-flex items-center gap-1 rounded-chip px-2 py-1 text-sm font-medium ${sketchTool === tool ? "border border-line-accent bg-accent-soft text-fg-strong" : "text-fg-muted hover:bg-state-hover"}`}
              >
                <Icon aria-hidden="true" className="h-3 w-3" /> {label}
              </button>
            ))}
            <div className="mx-1 h-4 w-px bg-line-subtle" />
            <input type="range" aria-label={t.brush} min={2} max={64} value={sketchSize} onChange={(e) => setSketchSize(Number(e.target.value))} className="ds-focus-ring h-control-sm w-20 cursor-pointer" />
            <span className="w-7 font-mono text-xs text-fg-muted">{sketchSize}px</span>
            <div className="mx-1 h-4 w-px bg-line-subtle" />
            <div className="flex items-center gap-1">
              {SKETCH_COLORS.map((col, idx) => (
                <button key={col} type="button" aria-label={`${t.customColor} ${idx + 1}`} onClick={() => { setSketchColor(col); setSketchTool("brush"); }} style={{ backgroundColor: col }}
                  className={`ds-focus-ring h-4 w-4 rounded-pill border transition ${sketchColor === col && sketchTool === "brush" ? "scale-110 border-focus-ring ring-2 ring-focus-ring" : "border-line-strong hover:scale-105"}`}
                />
              ))}
              <input type="color" aria-label={t.customColor} title={t.customColor} value={sketchColor} onChange={(e) => { setSketchColor(e.target.value); setSketchTool("brush"); }} className="ds-focus-ring h-4 w-5 cursor-pointer rounded-chip border-0 bg-transparent p-0" />
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => { const next = sketchBg === "dark" ? "light" : "dark"; setSketchBg(next); setSketchColor(next === "dark" ? CANVAS_WHITE : SKETCH_COLORS[1]); sketchUndoStack.current = []; setCanUndo(false); initSketchCanvas(next, false); }} className={TOOL_BTN}>
              {sketchBg === "dark" ? t.bgBlack : t.bgWhite}
            </button>
            <input ref={sketchUnderlayRef} type="file" accept="image/*" aria-label={t.importUnderlay} className="hidden" onChange={(e) => { if (e.target.files?.[0]) drawUnderlayToSketch(e.target.files[0]); e.target.value = ""; }} />
            <button type="button" onClick={() => sketchUnderlayRef.current?.click()} className={TOOL_BTN}><Upload aria-hidden="true" className="h-3 w-3" /> {t.importUnderlay}</button>
            <button type="button" onClick={undoSketch} disabled={!canUndo} className={TOOL_BTN}><Undo2 aria-hidden="true" className="h-3 w-3" /> {t.undo}</button>
            <button type="button" onClick={() => { pushSketchUndo(); initSketchCanvas(sketchBg, false); }} className={`${TOOL_BTN} hover:bg-danger-soft hover:text-fg-danger`}><RotateCcw aria-hidden="true" className="h-3 w-3" /> {t.clear}</button>
          </div>
        </div>
      )}

      {sourceMode === "openpose" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-canvas px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {([["standing", t.poseStanding], ["portrait", t.posePortrait], ["waving", t.poseWaving], ["sitting", t.poseSitting], ["dynamic", t.poseDynamic]] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setPeople([clonePosePreset(id)])} className="ds-focus-ring rounded-chip border border-line-control bg-state-hover px-2 py-0.5 text-sm text-fg hover:border-line-accent hover:bg-accent-subtle hover:text-fg-accent">
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <span className="mr-1 hidden text-xs text-fg-subtle xl:inline">{t.openPoseDragHint}</span>
            <button type="button" onClick={() => scalePoses(1.1)} className={ICON_BTN} title={t.scaleUp} aria-label={t.scaleUp}><ZoomIn aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
            <button type="button" onClick={() => scalePoses(0.9)} className={ICON_BTN} title={t.scaleDown} aria-label={t.scaleDown}><ZoomOut aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
            <button type="button" onClick={() => setPeople((prev) => prev.map((pts) => pts.map((pt) => ({ x: 1 - pt.x, y: pt.y }))))} className={ICON_BTN} title={t.mirrorPose} aria-label={t.mirrorPose}><FlipHorizontal2 aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
            <button type="button" disabled={people.length >= 3} title={t.addPerson} onClick={() => setPeople((p) => (p.length < 3 ? [...p, clonePosePreset("standing", p.length === 1 ? 0.22 : -0.22)] : p))} className={TOOL_BTN}>
              <Plus aria-hidden="true" className="h-3 w-3" /> {t.addPerson}
            </button>
            {people.length > 1 && (
              <button type="button" onClick={() => setPeople((p) => p.slice(0, -1))} className={`${ICON_BTN} hover:bg-danger-soft hover:text-fg-danger`} title={t.removePerson} aria-label={t.removePerson}><Trash2 aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
            )}
          </div>
        </div>
      )}

      {sourceMode === "image" && uploadedDataUrl && (
        <div className="flex items-center justify-between gap-2 border-b border-line-subtle bg-canvas px-3 py-1.5">
          <div className="flex items-center gap-2 text-sm text-fg-muted">
            {imgMeta && <span className="font-mono text-fg">{imgMeta.w}×{imgMeta.h}</span>}
            {imgMeta && (
              <button type="button" className={TOOL_BTN} onClick={() => {
                const ratio = imgMeta.w / imgMeta.h;
                const h = Math.max(512, Math.min(1536, Math.round(Math.sqrt((1024 * 1024) / ratio) / 64) * 64));
                onMatchSize(Math.max(512, Math.min(1536, Math.round((h * ratio) / 64) * 64)), h);
              }}><Maximize aria-hidden="true" className="h-3 w-3" /> {t.matchSize}</button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {onInterrogateDraft && (
              <button type="button" onClick={onInterrogateDraft} title={t.wd14ButtonAria} className={TOOL_BTN}>
                <ScanSearch aria-hidden="true" className="h-3 w-3" /> {t.wd14Button}
              </button>
            )}
            <button type="button" onClick={() => uploadInputRef.current?.click()} className={TOOL_BTN}><Upload aria-hidden="true" className="h-3 w-3" /> {t.replace}</button>
            <button type="button" onClick={() => { setImgMeta(null); onClearUploaded(); }} className={`${TOOL_BTN} hover:bg-danger-soft hover:text-fg-danger`}><Trash2 aria-hidden="true" className="h-3 w-3" /> {t.clear}</button>
          </div>
        </div>
      )}

      <input ref={uploadInputRef} type="file" accept="image/*" aria-label={t.dropDraftTitle} className="hidden" onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ""; }} />

      <div className="relative flex min-h-0 flex-1 gap-3 overflow-hidden p-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f?.type.startsWith("image/")) { onSourceModeChange("image"); handleFile(f); } }}
          className={`relative ${viewMode !== "result" ? "flex" : "hidden"} min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-overlay border bg-canvas p-3 transition ${dragOver ? "border-line-accent bg-accent-subtle" : "border-line-subtle"}`}
        >
          <div className="pointer-events-none absolute top-2 left-2.5 z-10 rounded-chip bg-scrim px-2 py-0.5 text-xs font-medium text-fg backdrop-blur-xs">
            {controlPreviewActive ? t.controlMapLabel : sourceMode === "sketch" ? t.draftSourceSketch : sourceMode === "openpose" ? t.draftSourceOpenPose : t.draftSourceImage} · {exportW}×{exportH}
          </div>

          {controlPreviewActive ? (
            <img src={controlPreviewUrl!} alt={t.controlMapLabel} className="max-h-full max-w-full rounded-card border border-line-accent object-contain shadow-xl" />
          ) : sourceMode === "image" ? (
            uploadedDataUrl ? (
              <img src={uploadedDataUrl} alt={t.draftSourceImage} className="max-h-full max-w-full rounded-card border border-line-subtle object-contain shadow-xl" />
            ) : (
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                <button type="button" onClick={() => uploadInputRef.current?.click()} className="ds-focus-ring flex w-full flex-col items-center gap-2 rounded-overlay border border-dashed border-line-strong bg-surface px-8 py-10 transition hover:border-line-accent hover:bg-accent-subtle">
                  <Upload aria-hidden="true" className="h-7 w-7 text-fg-accent" />
                  <div className="text-sm font-medium text-fg">{t.dropDraftTitle}</div>
                  <div className="text-xs text-fg-subtle">{t.dropDraftDesc}</div>
                </button>
                <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-fg-subtle">
                  <span className="inline-flex items-center gap-1 rounded-control border border-line-subtle bg-surface px-2 py-1"><ClipboardPaste aria-hidden="true" className="h-3 w-3" /> Ctrl+V</span>
                  {onLoadFromActiveGallery && (
                    <button type="button" onClick={onLoadFromActiveGallery} className="ds-focus-ring rounded-control border border-line-control bg-state-hover px-2.5 py-1 text-fg hover:border-line-accent hover:text-fg-accent">{t.useLatestOutput}</button>
                  )}
                </div>
              </div>
            )
          ) : null}

          <canvas
            ref={sketchCanvasRef}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); sketchLoadTokenRef.current += 1; pushSketchUndo(); setSketchDrawing(true); const pt = getCanvasPoint(sketchCanvasRef.current!, e); sketchLastPos.current = pt; strokeSketch(pt.x, pt.y, null); }}
            onPointerMove={(e) => { if (!sketchDrawing) return; const pt = getCanvasPoint(sketchCanvasRef.current!, e); strokeSketch(pt.x, pt.y, sketchLastPos.current); sketchLastPos.current = pt; }}
            onPointerUp={() => { if (!sketchDrawing) return; setSketchDrawing(false); sketchLastPos.current = null; if (sketchCanvasRef.current) exportSketch(sketchCanvasRef.current); }}
            onPointerCancel={() => { if (!sketchDrawing) return; setSketchDrawing(false); sketchLastPos.current = null; if (sketchCanvasRef.current) exportSketch(sketchCanvasRef.current); }}
            style={{ aspectRatio: `${exportW} / ${exportH}`, display: sourceMode === "sketch" && !controlPreviewActive ? undefined : "none" }}
            className="max-h-full max-w-full cursor-crosshair touch-none rounded-card border border-line-strong shadow-xl"
          />
          <canvas
            ref={poseCanvasRef}
            onPointerDown={handlePoseDown} onPointerMove={handlePoseMove} onPointerUp={() => setDragTarget(null)} onPointerCancel={() => setDragTarget(null)}
            style={{ aspectRatio: `${exportW} / ${exportH}`, display: sourceMode === "openpose" && !controlPreviewActive ? undefined : "none" }}
            className="max-h-full max-w-full cursor-grab touch-none rounded-card border border-line-strong shadow-xl active:cursor-grabbing"
          />
        </div>

        {viewMode !== "draft" && (
          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-overlay border border-line-subtle bg-canvas p-3">
            <div className="pointer-events-none absolute top-2 left-2.5 z-20 flex flex-col items-start gap-2">
              <div className="rounded-chip bg-scrim px-2 py-0.5 text-xs font-medium text-fg backdrop-blur-xs">
                {!browsingDuringBusy && (isBusy || livePreviewB64) ? t.livePreview : t.viewResult}
              </div>
              {resultHud}
            </div>
            {browsingDuringBusy && (
              <button type="button" onClick={onReturnToLivePreview} className="ds-focus-ring absolute top-2 right-2 z-10 inline-flex items-center gap-1.5 rounded-control border border-line-accent bg-surface px-2 py-1 text-xs font-medium text-fg-accent shadow-lg transition hover:bg-accent-soft">
                <span className="h-1.5 w-1.5 animate-pulse rounded-pill bg-accent" />{t.viewLivePreview}
              </button>
            )}
            {activePreviewSrc ? (
              <div ref={resultStageRef} className="relative flex h-full w-full items-center justify-center">
                <img src={activePreviewSrc} alt={t.viewResult} className={`h-full w-full object-contain drop-shadow-xl ${mcpRunning ? "ring-1 ring-line-accent" : ""}`} />
                {resultOverlay}
              </div>
            ) : <div className="text-center text-xs text-fg-subtle">{t.resultWillAppearHere}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
