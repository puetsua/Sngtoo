import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Contrast, Eraser, Loader2, Paintbrush, RotateCcw, Sparkles, Undo2, Upload, X } from "lucide-react";
import { api } from "../api";
import type { TranslationDict } from "../i18n";
import { imageElementToPngDataUrl } from "../utils/imagePreprocess";
import {
  CANVAS_BLACK, CANVAS_CHECK_A, CANVAS_CHECK_B, CANVAS_EXPAND_TINT, CANVAS_INVERT_RED,
  CANVAS_MASK_RED, CANVAS_OPAQUE_BLACK, CANVAS_OUTLINE, CANVAS_WHITE, drawRoundStroke,
  getCanvasPoint, readImageFile, useClipboardImagePaste, type PosePoint,
} from "../utils/canvasUtils";
import { DraftNumberInput } from "./ui";

export interface OutpaintPadding { top: number; bottom: number; left: number; right: number }
export interface InpaintExportPayload { imageDataUrl: string | null; maskDataUrl: string | null; width: number; height: number; hasMask: boolean; hasExpansion: boolean }

const EMPTY_EXPORT: InpaintExportPayload = { imageDataUrl: null, maskDataUrl: null, width: 0, height: 0, hasMask: false, hasExpansion: false };
const ZERO_PAD: OutpaintPadding = { top: 0, bottom: 0, left: 0, right: 0 };
const strokesPadMap = new WeakMap<HTMLCanvasElement, OutpaintPadding>();
const isExpanded = (p: OutpaintPadding) => p.top > 0 || p.bottom > 0 || p.left > 0 || p.right > 0;

export function InpaintCanvas({
  t, task, imageSrc, strokesCanvas, onStrokesCanvasChange, padding, invertMask, onInvertMaskChange, maskFeather,
  rmbgReady = true, onPaddingChange, onUploadImage, onExportChange,
  livePreviewSrc = null, latestResultSrc = null, viewMode, onViewModeChange,
  onUseLatestAsBase, onResultClick, onResultContextMenu, hud,
}: {
  t: TranslationDict; task: "mask" | "outpaint"; imageSrc: string | null;
  strokesCanvas: HTMLCanvasElement | null;
  onStrokesCanvasChange: (canvas: HTMLCanvasElement | null) => void; padding: OutpaintPadding;
  invertMask: boolean; onInvertMaskChange: (next: boolean) => void; maskFeather: number; rmbgReady?: boolean;
  onPaddingChange: (p: OutpaintPadding) => void;
  onUploadImage: (dataUrl: string, width: number, height: number) => void;
  onExportChange: (payload: InpaintExportPayload) => void;
  livePreviewSrc?: string | null; latestResultSrc?: string | null;
  viewMode: "mask" | "result"; onViewModeChange: (v: "mask" | "result") => void;
  onUseLatestAsBase?: () => void;
  onResultClick?: () => void;
  onResultContextMenu?: (e: React.MouseEvent<HTMLImageElement>) => void;
  hud?: ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const prevPadRef = useRef<OutpaintPadding>({ top: 0, bottom: 0, left: 0, right: 0 });
  const undoRef = useRef<ImageData[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const lastPos = useRef<PosePoint | null>(null);
  const maskReqRef = useRef(0);

  const [tool, setTool] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState(42);
  const drawingRef = useRef(false);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [dragOver, setDragOver] = useState(false);
  const [autoMaskBusy, setAutoMaskBusy] = useState(false);
  const [autoMaskError, setAutoMaskError] = useState<string | null>(null);

  const refs = useRef({ padding, invertMask, maskFeather, nat, onExportChange, onStrokesCanvasChange });
  refs.current = { padding, invertMask, maskFeather, nat, onExportChange, onStrokesCanvasChange };

  const hasExpansion = isExpanded(padding);
  const totalW = nat.w + padding.left + padding.right;
  const totalH = nat.h + padding.top + padding.bottom;
  const showingLive = Boolean(livePreviewSrc);
  const showingResult = !showingLive && viewMode === "result" && Boolean(latestResultSrc);
  const showingMask = !showingLive && !showingResult;

  const canvasBoxStyle = stageSize.w > 0 && stageSize.h > 0 && totalW > 0 && totalH > 0
    ? (() => {
        const scale = Math.min(stageSize.w / totalW, stageSize.h / totalH);
        return { width: Math.max(1, Math.floor(totalW * scale)), height: Math.max(1, Math.floor(totalH * scale)) };
      })()
    : undefined;

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !showingMask) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [imageSrc, showingMask]);

  const renderBase = useCallback((img: HTMLImageElement, pad: OutpaintPadding) => {
    const c = baseRef.current;
    if (!c) return;
    const ow = img.naturalWidth, oh = img.naturalHeight, w = ow + pad.left + pad.right, h = oh + pad.top + pad.bottom;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const exp = isExpanded(pad);
    if (exp) {
      const tile = Math.max(16, Math.round(Math.min(w, h) / 40));
      ctx.fillStyle = CANVAS_CHECK_A; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = CANVAS_CHECK_B;
      for (let y = 0; y < h; y += tile) for (let x = 0; x < w; x += tile) if (((Math.floor(x / tile) + Math.floor(y / tile)) & 1) === 0) ctx.fillRect(x, y, tile, tile);
    } else ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, pad.left, pad.top, ow, oh);
    if (exp) {
      ctx.save(); ctx.strokeStyle = CANVAS_OUTLINE; ctx.lineWidth = Math.max(2, Math.round(Math.max(w, h) / 400));
      ctx.setLineDash([10, 6]); ctx.strokeRect(pad.left, pad.top, ow, oh); ctx.restore();
    }
  }, []);

  const renderOverlay = useCallback((pad: OutpaintPadding, ow: number, oh: number, inv: boolean) => {
    const ov = overlayRef.current, st = strokesRef.current;
    if (!ov || !st || !ow || !oh) return;
    const w = ow + pad.left + pad.right, h = oh + pad.top + pad.bottom;
    if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
    const ctx = ov.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (isExpanded(pad)) {
      ctx.fillStyle = CANVAS_EXPAND_TINT;
      if (pad.top) ctx.fillRect(0, 0, w, pad.top);
      if (pad.bottom) ctx.fillRect(0, pad.top + oh, w, pad.bottom);
      if (pad.left) ctx.fillRect(0, pad.top, pad.left, oh);
      if (pad.right) ctx.fillRect(pad.left + ow, pad.top, pad.right, oh);
    }
    if (!inv) { ctx.drawImage(st, 0, 0); return; }
    const tmp = document.createElement("canvas");
    tmp.width = ow; tmp.height = oh;
    const tctx = tmp.getContext("2d");
    if (tctx) {
      tctx.fillStyle = CANVAS_INVERT_RED; tctx.fillRect(0, 0, ow, oh);
      tctx.globalCompositeOperation = "destination-out"; tctx.drawImage(st, -pad.left, -pad.top);
      ctx.drawImage(tmp, pad.left, pad.top);
    }
    ctx.save(); ctx.globalAlpha = 0.25; ctx.drawImage(st, 0, 0); ctx.restore();
  }, []);

  const emitExport = useCallback((img: HTMLImageElement | null, pad: OutpaintPadding, inv: boolean, feather: number) => {
    const st = strokesRef.current;
    if (!img || !st || !img.naturalWidth || !img.naturalHeight) return refs.current.onExportChange(EMPTY_EXPORT);
    const ow = img.naturalWidth, oh = img.naturalHeight, w = ow + pad.left + pad.right, h = oh + pad.top + pad.bottom;
    const exp = isExpanded(pad), sCtx = st.getContext("2d", { willReadFrequently: true });
    if (!sCtx) return;
    const sData = sCtx.getImageData(0, 0, w, h).data;
    let painted = false;
    for (let i = 3; i < sData.length; i += 4) if (sData[i] > 20) { painted = true; break; }
    setHasStrokes(painted);
    const directDataUrl = imageSrc?.startsWith("data:") ? imageSrc : null;
    if (!exp && !painted && !inv) return refs.current.onExportChange({ imageDataUrl: directDataUrl, maskDataUrl: null, width: w, height: h, hasMask: false, hasExpansion: false });

    let imageDataUrl = directDataUrl;
    if (exp) {
      const ic = document.createElement("canvas"); ic.width = w; ic.height = h;
      const ictx = ic.getContext("2d");
      if (ictx) {
        const bg = document.createElement("canvas"); bg.width = w; bg.height = h;
        const bctx = bg.getContext("2d");
        if (bctx) {
          bctx.drawImage(img, 0, 0, w, h);
          const s = Math.min(8, Math.floor(Math.min(ow, oh) / 4) || 1);
          if (pad.top) bctx.drawImage(img, 0, 0, ow, s, pad.left, 0, ow, pad.top);
          if (pad.bottom) bctx.drawImage(img, 0, oh - s, ow, s, pad.left, pad.top + oh, ow, pad.bottom);
          if (pad.left) bctx.drawImage(img, 0, 0, s, oh, 0, pad.top, pad.left, oh);
          if (pad.right) bctx.drawImage(img, ow - s, 0, s, oh, pad.left + ow, pad.top, pad.right, oh);
          bctx.drawImage(img, pad.left, pad.top, ow, oh);
          ictx.save(); ictx.filter = "blur(24px)"; ictx.drawImage(bg, 0, 0); ictx.restore();
        }
        ictx.drawImage(img, pad.left, pad.top, ow, oh);
        imageDataUrl = ic.toDataURL("image/png");
      }
    }

    const rawMask = document.createElement("canvas"); rawMask.width = w; rawMask.height = h;
    const mctx = rawMask.getContext("2d");
    if (!mctx) return;
    const mImg = mctx.createImageData(w, h), dst = mImg.data;
    const seam = exp ? Math.min(16, Math.max(6, Math.round(feather))) : 0;
    const [x0, x1, y0, y1] = [pad.left + (pad.left ? seam : 0), pad.left + ow - (pad.right ? seam : 0), pad.top + (pad.top ? seam : 0), pad.top + oh - (pad.bottom ? seam : 0)];
    for (let y = 0; y < h; y++) {
      const inY = y >= y0 && y < y1;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, on = sData[i + 3] > 20;
        const v = !(inY && x >= x0 && x < x1) || (inv ? !on : on) ? 255 : 0;
        dst[i] = dst[i + 1] = dst[i + 2] = v; dst[i + 3] = 255;
      }
    }
    mctx.putImageData(mImg, 0, 0);

    let finalMask = rawMask;
    if (feather > 0) {
      const bl = document.createElement("canvas"); bl.width = w; bl.height = h;
      const bctx = bl.getContext("2d");
      if (bctx) {
        bctx.fillStyle = exp ? CANVAS_WHITE : CANVAS_BLACK; bctx.fillRect(0, 0, w, h);
        bctx.filter = `blur(${feather}px)`; bctx.drawImage(rawMask, 0, 0); bctx.filter = "none";
        if (exp) {
          bctx.fillStyle = CANVAS_WHITE;
          if (pad.top) bctx.fillRect(0, 0, w, Math.max(0, pad.top - feather));
          if (pad.bottom) bctx.fillRect(0, pad.top + oh + feather, w, Math.max(0, pad.bottom - feather));
          if (pad.left) bctx.fillRect(0, 0, Math.max(0, pad.left - feather), h);
          if (pad.right) bctx.fillRect(pad.left + ow + feather, 0, Math.max(0, pad.right - feather), h);
        }
        finalMask = bl;
      }
    }
    refs.current.onExportChange({ imageDataUrl, maskDataUrl: finalMask.toDataURL("image/png"), width: w, height: h, hasMask: true, hasExpansion: exp });
  }, [imageSrc]);

  useEffect(() => {
    maskReqRef.current += 1;
    if (!imageSrc) {
      imgRef.current = null; setNat({ w: 0, h: 0 }); setHasStrokes(false); undoRef.current = []; setCanUndo(false);
      refs.current.onExportChange(EMPTY_EXPORT);
      return;
    }
    let cancelled = false;
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img; setAutoMaskError(null);
      const ow = img.naturalWidth, oh = img.naturalHeight; setNat({ w: ow, h: oh });
      const initPad = { ...refs.current.padding }; prevPadRef.current = initPad;
      const cw = ow + initPad.left + initPad.right, ch = oh + initPad.top + initPad.bottom;
      let sc = strokesCanvas;
      const oldPad = sc ? strokesPadMap.get(sc) : undefined;
      const padMismatch = Boolean(oldPad && (oldPad.top !== initPad.top || oldPad.bottom !== initPad.bottom || oldPad.left !== initPad.left || oldPad.right !== initPad.right));
      if (!sc || sc.width !== cw || sc.height !== ch || padMismatch) {
        const next = document.createElement("canvas"); next.width = cw; next.height = ch;
        if (strokesCanvas?.width && strokesCanvas.height) {
          const prevPad = oldPad ?? ZERO_PAD;
          next.getContext("2d")?.drawImage(strokesCanvas, initPad.left - prevPad.left, initPad.top - prevPad.top);
        }
        sc = next; refs.current.onStrokesCanvasChange(next);
      }
      strokesPadMap.set(sc, { ...initPad });
      strokesRef.current = sc; undoRef.current = []; setCanUndo(false); setHasStrokes(false);
      renderBase(img, initPad); renderOverlay(initPad, ow, oh, invertMask); emitExport(img, initPad, invertMask, maskFeather);
    };
    img.src = imageSrc;
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageSrc]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !nat.w || !nat.h) return;
    const prev = prevPadRef.current;
    if (prev.top !== padding.top || prev.bottom !== padding.bottom || prev.left !== padding.left || prev.right !== padding.right) {
      const next = document.createElement("canvas");
      next.width = nat.w + padding.left + padding.right; next.height = nat.h + padding.top + padding.bottom;
      if (strokesRef.current) next.getContext("2d")?.drawImage(strokesRef.current, padding.left - prev.left, padding.top - prev.top);
      strokesPadMap.set(next, { ...padding });
      strokesRef.current = next; refs.current.onStrokesCanvasChange(next);
      prevPadRef.current = { ...padding }; undoRef.current = []; setCanUndo(false);
    }
    if (showingMask) {
      renderBase(img, padding);
      renderOverlay(padding, nat.w, nat.h, invertMask);
    }
    emitExport(img, padding, invertMask, maskFeather);
  }, [padding, invertMask, maskFeather, nat.w, nat.h, showingMask, renderBase, renderOverlay, emitExport]);

  const pushUndo = () => {
    const s = strokesRef.current, ctx = s?.getContext("2d", { willReadFrequently: true });
    if (!s || !ctx) return;
    undoRef.current.push(ctx.getImageData(0, 0, s.width, s.height));
    if (undoRef.current.length > 20) undoRef.current.shift();
    setCanUndo(true);
  };

  const handleUndo = useCallback(() => {
    const s = strokesRef.current, ctx = s?.getContext("2d"), snap = undoRef.current.pop();
    if (!s || !ctx || !snap) return;
    if (snap.width === s.width && snap.height === s.height) ctx.putImageData(snap, 0, 0);
    setCanUndo(undoRef.current.length > 0);
    renderOverlay(padding, nat.w, nat.h, invertMask);
    emitExport(imgRef.current, padding, invertMask, maskFeather);
  }, [padding, nat.w, nat.h, invertMask, maskFeather, renderOverlay, emitExport]);

  const applySubjectMask = async () => {
    const reqImg = imgRef.current;
    if (!imageSrc || autoMaskBusy || !reqImg) return;
    if (!rmbgReady) return setAutoMaskError(t.rmbgModelMissing);
    const tok = ++maskReqRef.current;
    setAutoMaskBusy(true); setAutoMaskError(null);
    try {
      let srcUrl: string;
      try { srcUrl = imageElementToPngDataUrl(reqImg, 1024); }
      catch {
        const resp = await fetch(imageSrc);
        if (!resp.ok) throw new Error(`Failed to read image (${resp.status})`);
        const blob = await resp.blob();
        srcUrl = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error("Failed to read image")); r.readAsDataURL(blob); });
      }
      const maskUrl = await api.removeBackground(srcUrl);
      if (maskReqRef.current !== tok || imgRef.current !== reqImg || !strokesRef.current) return;
      const maskImg = await new Promise<HTMLImageElement>((res, rej) => { const m = new Image(); m.onload = () => res(m); m.onerror = () => rej(new Error("Failed to load generated mask")); m.src = maskUrl; });
      if (maskReqRef.current !== tok || imgRef.current !== reqImg || !strokesRef.current) return;
      const ow = reqImg.naturalWidth, oh = reqImg.naturalHeight;
      const tmp = document.createElement("canvas"); tmp.width = ow; tmp.height = oh;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });
      if (!tctx) throw new Error("Canvas not available");
      tctx.drawImage(maskImg, 0, 0, ow, oh);
      const md = tctx.getImageData(0, 0, ow, oh).data, out = tctx.createImageData(ow, oh);
      for (let i = 0; i < ow * oh; i++) { const o = i * 4; out.data[o] = 239; out.data[o + 1] = 68; out.data[o + 2] = 68; out.data[o + 3] = Math.round((md[o] / 255) * 0.72 * 255); }
      const { padding: pad, nat: n, invertMask: inv, maskFeather: f } = refs.current;
      pushUndo();
      const ctx = strokesRef.current.getContext("2d");
      if (!ctx) throw new Error("Canvas not available");
      ctx.clearRect(0, 0, strokesRef.current.width, strokesRef.current.height);
      ctx.putImageData(out, pad.left, pad.top);
      renderOverlay(pad, n.w, n.h, inv); emitExport(reqImg, pad, inv, f);
    } catch (e) { if (maskReqRef.current === tok) setAutoMaskError(String(e)); }
    finally { if (maskReqRef.current === tok) setAutoMaskBusy(false); }
  };

  const handleFile = useCallback((file: File) => readImageFile(file, onUploadImage), [onUploadImage]);
  useClipboardImagePaste(true, handleFile);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "z") return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || !undoRef.current.length || !showingMask) return;
      e.preventDefault(); e.stopImmediatePropagation(); handleUndo();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleUndo, showingMask]);

  const strokeAt = (x: number, y: number, from: PosePoint | null) => {
    const ctx = strokesRef.current?.getContext("2d");
    if (!ctx) return;
    drawRoundStroke(ctx, x, y, from, brushSize, tool === "brush" ? CANVAS_MASK_RED : CANVAS_OPAQUE_BLACK, tool === "brush" ? "source-over" : "destination-out");
    renderOverlay(padding, nat.w, nat.h, invertMask);
  };

  const handleClearMask = () => {
    maskReqRef.current += 1;
    const s = strokesRef.current, ctx = s?.getContext("2d");
    if (s && ctx) { pushUndo(); ctx.clearRect(0, 0, s.width, s.height); }
    setAutoMaskError(null);
    renderOverlay(padding, nat.w, nat.h, invertMask);
    emitExport(imgRef.current, padding, invertMask, maskFeather);
  };

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragOver(true); },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files?.[0]) handleFile(e.dataTransfer.files[0]); },
  };
  const fileInput = <input ref={fileRef} type="file" accept="image/*" aria-label={t.loadInpaintTitle} className="hidden" onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); e.target.value = ""; }} />;

  if (!imageSrc) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6" {...dropHandlers}>
        {fileInput}
        <button type="button" onClick={() => fileRef.current?.click()} className={`ds-focus-ring flex w-96 flex-col items-center gap-2 rounded-overlay border border-dashed px-8 py-12 text-center transition ${dragOver ? "border-line-accent bg-accent-subtle" : "border-line-strong bg-surface hover:border-line-accent hover:bg-accent-subtle"}`}>
          <Upload aria-hidden="true" className="h-7 w-7 text-fg-accent" />
          <div className="text-sm font-medium text-fg">{t.loadInpaintTitle}</div>
          <div className="text-xs text-fg-subtle">{t.loadInpaintDesc}</div>
        </button>
      </div>
    );
  }

  const presetBtn = "ds-focus-ring rounded-control border border-line-control bg-state-hover px-2 py-1 text-xs text-fg transition hover:border-line-accent hover:text-fg-strong";
  const dockIconBtn = "ds-focus-ring inline-flex h-control-sm w-control-sm items-center justify-center rounded-control text-fg-muted transition hover:bg-state-hover hover:text-fg-strong disabled:cursor-not-allowed disabled:opacity-40";
  const cornerBtn = "ds-focus-ring inline-flex min-h-control-md items-center gap-1.5 rounded-control border border-line-control bg-raised px-2.5 py-1 text-xs font-medium text-fg shadow-md transition hover:bg-state-hover hover:text-fg-strong";

  const onRadioKey = <T extends string>(e: React.KeyboardEvent<HTMLButtonElement>, items: readonly T[], current: T, onChange: (v: T) => void) => {
    const i = items.indexOf(current);
    let nextIdx = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (i + 1) % items.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = items.length - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    onChange(items[nextIdx]);
    const radios = e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]');
    radios?.[nextIdx]?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" {...dropHandlers}>
      {fileInput}

      {task === "outpaint" && showingMask && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {([["left", t.expandLeft], ["right", t.expandRight], ["top", t.expandTop], ["bottom", t.expandBottom]] as const).map(([side, label]) => (
              <label key={side} className="inline-flex items-center gap-1 rounded-control border border-line-control bg-sunken px-2 py-1 text-fg">
                <span className="text-fg-muted">{label}</span>
                <DraftNumberInput value={padding[side]} min={0} max={512} step={64} ariaLabel={label} onChange={(v) => onPaddingChange({ ...padding, [side]: v })} className="ds-focus-ring w-11 bg-transparent text-right font-mono text-fg-strong" />
                <span className="text-2xs text-fg-subtle">px</span>
              </label>
            ))}
            <div className="flex items-center gap-1">
              {([
                [`+128 ${t.expandAll}`, { top: 128, bottom: 128, left: 128, right: 128 }],
                [t.expandWide, { top: 0, bottom: 0, left: 192, right: 192 }],
                [t.expandTall, { top: 192, bottom: 192, left: 0, right: 0 }],
              ] as const).map(([label, pad]) => (
                <button key={label} type="button" onClick={() => onPaddingChange(pad)} className={presetBtn}>{label}</button>
              ))}
              {hasExpansion && <button type="button" onClick={() => onPaddingChange({ top: 0, bottom: 0, left: 0, right: 0 })} className={presetBtn}>{t.resetExpand}</button>}
            </div>
          </div>
          {nat.w > 0 && (
            <span className="font-mono text-xs text-fg-muted">
              {hasExpansion ? (<><span className="text-fg-subtle">{nat.w}×{nat.h} → </span><span className="text-fg-accent">{totalW}×{totalH}</span></>) : `${nat.w}×${nat.h}`}
            </span>
          )}
        </div>
      )}

      {autoMaskError && (
        <div role="alert" className="flex items-center justify-between gap-2 border-b border-line-danger bg-danger-soft px-4 py-1.5 text-xs text-fg-danger">
          <span className="min-w-0 break-words">{autoMaskError}</span>
          <button type="button" onClick={() => setAutoMaskError(null)} aria-label={t.close} className="ds-focus-ring shrink-0 text-fg-danger hover:text-fg-strong"><X aria-hidden="true" className="h-icon-sm w-icon-sm" /></button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Top-left: Mask vs Latest Result switch (only once a result exists and not streaming live preview) */}
        {latestResultSrc && !showingLive && (
          <div className="absolute top-3 left-4 z-10 flex items-center">
            <div role="radiogroup" aria-label={t.inpaintViewLabel} className="flex items-center gap-0.5 rounded-control border border-line-strong bg-raised p-0.5 shadow-md">
              {([["mask", t.inpaintViewMask], ["result", t.inpaintViewResult]] as const).map(([id, label]) => (
                <button
                  key={id} type="button" role="radio" aria-checked={viewMode === id}
                  tabIndex={viewMode === id ? 0 : -1}
                  onClick={() => onViewModeChange(id)}
                  onKeyDown={(e) => onRadioKey(e, ["mask", "result"] as const, viewMode, onViewModeChange)}
                  className={`ds-focus-ring min-h-control-sm rounded-chip px-2.5 py-0.5 text-xs font-medium transition ${viewMode === id ? "bg-state-active text-fg-strong" : "text-fg-muted hover:text-fg"}`}
                >{label}</button>
              ))}
            </div>
          </div>
        )}

        {/* Top-right: unobtrusive image actions */}
        <div className="absolute top-3 right-4 z-10 flex items-center gap-1.5">
          {showingResult && onUseLatestAsBase && (
            <button type="button" onClick={onUseLatestAsBase}
              className="ds-focus-ring inline-flex min-h-control-md items-center gap-1.5 rounded-control border border-line-accent bg-accent-soft px-2.5 py-1 text-xs font-medium text-fg-accent shadow-md transition hover:bg-state-active hover:text-fg-strong"
            >
              <ArrowRight aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.continueFromResult}
            </button>
          )}
          <button type="button" onClick={() => fileRef.current?.click()} className={cornerBtn}>
            <Upload aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.replace}
          </button>
        </div>

        {/* Canvas / Live Preview / Result Stage */}
        {showingLive ? (
          <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center px-5 pt-14 pb-5">
            <img src={livePreviewSrc!} alt={t.livePreview} className="h-full w-full object-contain drop-shadow-2xl" />
          </div>
        ) : showingResult ? (
          <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center px-5 pt-14 pb-5">
            <img
              src={latestResultSrc!} alt={t.inpaintViewResult} title={onResultClick ? t.enlargeImage : undefined}
              onClick={onResultClick} onContextMenu={onResultContextMenu}
              className={`h-full w-full object-contain drop-shadow-2xl ${onResultClick ? "cursor-zoom-in" : ""}`}
            />
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden px-5 pt-14 pb-16">
            <div ref={stageRef} className="flex min-h-0 min-w-0 flex-1 items-center justify-center">
              <div
                style={canvasBoxStyle}
                className={`relative overflow-hidden rounded-card border border-line-subtle shadow-2xl ${dragOver ? "ring-2 ring-focus-ring" : ""}`}
              >
                <canvas ref={baseRef} className="block h-full w-full select-none" />
                <canvas
                  ref={overlayRef}
                  onPointerDown={(e) => { try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic event */ } pushUndo(); drawingRef.current = true; const pt = getCanvasPoint(overlayRef.current!, e); lastPos.current = pt; strokeAt(pt.x, pt.y, null); }}
                  onPointerMove={(e) => { if (!drawingRef.current) return; const pt = getCanvasPoint(overlayRef.current!, e); strokeAt(pt.x, pt.y, lastPos.current); lastPos.current = pt; }}
                  onPointerUp={() => { if (!drawingRef.current) return; drawingRef.current = false; lastPos.current = null; emitExport(imgRef.current, padding, invertMask, maskFeather); }}
                  onPointerCancel={() => { if (!drawingRef.current) return; drawingRef.current = false; lastPos.current = null; emitExport(imgRef.current, padding, invertMask, maskFeather); }}
                  className="absolute inset-0 h-full w-full cursor-crosshair"
                />
              </div>
            </div>
          </div>
        )}

        {/* Bottom-center Floating Mask Dock */}
        {showingMask && (
          <div className="pointer-events-none absolute right-4 bottom-3 left-4 z-10 flex justify-center">
            <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-overlay border border-line-strong bg-raised px-2.5 py-1.5 shadow-2xl">
              <div role="radiogroup" aria-label={t.inpaintToolLabel} className="flex items-center gap-0.5 rounded-control border border-line-subtle bg-sunken p-0.5">
                {([
                  ["brush", t.paintMask, Paintbrush],
                  ["eraser", t.erase, Eraser],
                ] as const).map(([id, label, Icon]) => (
                  <button
                    key={id} type="button" role="radio" aria-checked={tool === id}
                    tabIndex={tool === id ? 0 : -1}
                    onClick={() => setTool(id)}
                    onKeyDown={(e) => onRadioKey(e, ["brush", "eraser"] as const, tool, setTool)}
                    className={`ds-focus-ring inline-flex min-h-control-sm items-center gap-1 rounded-chip px-2 py-0.5 text-xs font-medium transition ${tool === id ? "bg-state-active text-fg-strong" : "text-fg-muted hover:text-fg"}`}
                  >
                    <Icon aria-hidden="true" className="h-icon-sm w-icon-sm" /> {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 pl-1">
                <input type="range" aria-label={t.brush} min={8} max={160} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} className="ds-focus-ring h-control-sm w-20 cursor-pointer" />
                <span className="w-9 font-mono text-xs text-fg tabular-nums">{brushSize}px</span>
              </div>

              <div className="h-4 w-px bg-line-subtle" />

              <button type="button" onClick={() => void applySubjectMask()} disabled={autoMaskBusy} title={!rmbgReady ? t.rmbgModelMissing : t.autoMaskSubject}
                className={`ds-focus-ring inline-flex min-h-control-sm items-center gap-1 rounded-control border px-2 py-0.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  !rmbgReady ? "border-line-warning bg-warning-soft text-fg-warning hover:bg-state-hover"
                    : autoMaskBusy ? "border-line-accent bg-accent-soft text-fg-accent"
                    : "border-transparent text-fg-muted hover:bg-state-hover hover:text-fg-strong"
                }`}
              >
                {autoMaskBusy ? <Loader2 aria-hidden="true" className="h-icon-sm w-icon-sm animate-spin" /> : <Sparkles aria-hidden="true" className="h-icon-sm w-icon-sm" />}
                {autoMaskBusy ? t.autoMaskRunning : t.autoMaskSubject}
              </button>

              <button type="button" aria-pressed={invertMask} onClick={() => onInvertMaskChange(!invertMask)} title={t.invertMaskHint}
                className={`ds-focus-ring inline-flex min-h-control-sm items-center gap-1 rounded-control border px-2 py-0.5 text-xs font-medium transition ${
                  invertMask ? "border-line-warning bg-warning-soft text-fg-warning" : "border-transparent text-fg-muted hover:bg-state-hover hover:text-fg-strong"
                }`}
              >
                <Contrast aria-hidden="true" className="h-icon-sm w-icon-sm" /> {t.invertMaskShort}
              </button>

              <div className="h-4 w-px bg-line-subtle" />

              <button type="button" onClick={handleUndo} disabled={!canUndo} title={t.undo} aria-label={t.undo} className={dockIconBtn}>
                <Undo2 aria-hidden="true" className="h-icon-sm w-icon-sm" />
              </button>
              <button type="button" onClick={handleClearMask} disabled={!hasStrokes} title={t.clearMask} aria-label={t.clearMask} className={dockIconBtn}>
                <RotateCcw aria-hidden="true" className="h-icon-sm w-icon-sm" />
              </button>
            </div>
          </div>
        )}

        {hud}
      </div>
    </div>
  );
}
