import { useCallback, useEffect, useRef, useState } from "react";
import {
  Eraser,
  Expand,
  Loader2,
  Paintbrush,
  RotateCcw,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import { api } from "../api";
import type { TranslationDict } from "../i18n";
import { imageElementToPngDataUrl } from "../utils/imagePreprocessorInput";

export interface OutpaintPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface InpaintExportPayload {
  imageDataUrl: string | null;
  maskDataUrl: string | null;
  width: number;
  height: number;
  hasMask: boolean;
  hasExpansion: boolean;
}

interface Props {
  t: TranslationDict;
  imageSrc: string | null;
  strokesCanvas: HTMLCanvasElement | null;
  onStrokesCanvasChange: (canvas: HTMLCanvasElement | null) => void;
  padding: OutpaintPadding;
  invertMask: boolean;
  maskFeather: number;
  rmbgReady?: boolean;
  onPaddingChange: (p: OutpaintPadding) => void;
  onUploadImage: (dataUrl: string, width: number, height: number) => void;
  onExportChange: (payload: InpaintExportPayload) => void;
}

const MAX_UNDO = 20;

// Padding input keeps a local text draft while typing; the value is only
// snapped to a multiple of 64 on blur/Enter, so multi-digit values can
// actually be typed.
function PadSideInput({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const n = Number(text);
    onCommit(Number.isFinite(n) ? n : 0);
    setDraft(null);
  };
  return (
    <input
      type="number"
      min={0}
      max={512}
      step={64}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
        else if (e.key === "Escape") setDraft(null);
      }}
      className="w-12 bg-transparent text-right font-mono text-zinc-100 outline-none"
    />
  );
}

export function InpaintCanvas({
  t,
  imageSrc,
  strokesCanvas,
  onStrokesCanvasChange,
  padding,
  invertMask,
  maskFeather,
  rmbgReady = true,
  onPaddingChange,
  onUploadImage,
  onExportChange,
}: Props) {
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedImgRef = useRef<HTMLImageElement | null>(null);
  const prevPaddingRef = useRef<OutpaintPadding>({ top: 0, bottom: 0, left: 0, right: 0 });
  const undoStackRef = useRef<ImageData[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tool, setTool] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState(42);
  const [drawing, setDrawing] = useState(false);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 });
  const [showExpandBar, setShowExpandBar] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [autoMaskBusy, setAutoMaskBusy] = useState(false);
  const [autoMaskError, setAutoMaskError] = useState<string | null>(null);
  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const paddingRef = useRef(padding);
  paddingRef.current = padding;
  const invertMaskRef = useRef(invertMask);
  invertMaskRef.current = invertMask;
  const maskFeatherRef = useRef(maskFeather);
  maskFeatherRef.current = maskFeather;
  const naturalSizeRef = useRef(naturalSize);
  naturalSizeRef.current = naturalSize;
  const maskRequestRef = useRef(0);
  const onExportChangeRef = useRef(onExportChange);
  onExportChangeRef.current = onExportChange;
  const onStrokesCanvasChangeRef = useRef(onStrokesCanvasChange);
  onStrokesCanvasChangeRef.current = onStrokesCanvasChange;

  const hasExpansion =
    padding.top > 0 || padding.bottom > 0 || padding.left > 0 || padding.right > 0;
  const totalW = naturalSize.w + padding.left + padding.right;
  const totalH = naturalSize.h + padding.top + padding.bottom;

  // Render the visible base canvas (checkerboard margins + original image + dashed frame)
  const renderBaseCanvas = useCallback(
    (img: HTMLImageElement, pad: OutpaintPadding) => {
      const canvas = baseCanvasRef.current;
      if (!canvas) return;
      const origW = img.naturalWidth;
      const origH = img.naturalHeight;
      const w = origW + pad.left + pad.right;
      const h = origH + pad.top + pad.bottom;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const expanded = pad.top > 0 || pad.bottom > 0 || pad.left > 0 || pad.right > 0;
      if (expanded) {
        // Subtle checkerboard background for outpaint zone
        const tile = Math.max(16, Math.round(Math.min(w, h) / 40));
        ctx.fillStyle = "#161922";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#1e2230";
        for (let y = 0; y < h; y += tile) {
          for (let x = 0; x < w; x += tile) {
            if (((Math.floor(x / tile) + Math.floor(y / tile)) & 1) === 0) {
              ctx.fillRect(x, y, tile, tile);
            }
          }
        }
      } else {
        ctx.clearRect(0, 0, w, h);
      }

      ctx.drawImage(img, pad.left, pad.top, origW, origH);

      if (expanded) {
        ctx.save();
        ctx.strokeStyle = "rgba(129, 140, 248, 0.85)";
        ctx.lineWidth = Math.max(2, Math.round(Math.max(w, h) / 400));
        ctx.setLineDash([10, 6]);
        ctx.strokeRect(pad.left, pad.top, origW, origH);
        ctx.restore();
      }
    },
    []
  );

  // Render visual translucent mask overlay on overlayCanvasRef
  const renderOverlay = useCallback(
    (pad: OutpaintPadding, origW: number, origH: number, inv: boolean) => {
      const overlay = overlayCanvasRef.current;
      const strokes = strokesCanvasRef.current;
      if (!overlay || !strokes || origW === 0 || origH === 0) return;
      const w = origW + pad.left + pad.right;
      const h = origH + pad.top + pad.bottom;
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w;
        overlay.height = h;
      }
      const ctx = overlay.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      const expanded = pad.top > 0 || pad.bottom > 0 || pad.left > 0 || pad.right > 0;
      if (expanded) {
        // Tint expanded margins (indigo-rose) so user clearly sees auto-outpaint regions
        ctx.fillStyle = "rgba(168, 85, 247, 0.36)";
        if (pad.top > 0) ctx.fillRect(0, 0, w, pad.top);
        if (pad.bottom > 0) ctx.fillRect(0, pad.top + origH, w, pad.bottom);
        if (pad.left > 0) ctx.fillRect(0, pad.top, pad.left, origH);
        if (pad.right > 0) ctx.fillRect(pad.left + origW, pad.top, pad.right, origH);
      }

      if (!inv) {
        // Normal mode: painted strokes are red (will be inpainted)
        ctx.drawImage(strokes, 0, 0);
      } else {
        // Inverted mode: inside original image, EVERYTHING EXCEPT painted strokes is tinted red
        const tmp = document.createElement("canvas");
        tmp.width = origW;
        tmp.height = origH;
        const tctx = tmp.getContext("2d");
        if (tctx) {
          tctx.fillStyle = "rgba(239, 68, 68, 0.56)";
          tctx.fillRect(0, 0, origW, origH);
          tctx.globalCompositeOperation = "destination-out";
          tctx.drawImage(strokes, -pad.left, -pad.top);
          ctx.drawImage(tmp, pad.left, pad.top);
        }
        // Subtle emerald outline tint on kept strokes so user sees where they painted
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.drawImage(strokes, 0, 0);
        ctx.restore();
      }
    },
    []
  );

  // Build final edge-extended init image + B&W feathered mask for sd-server
  const emitExport = useCallback(
    (
      img: HTMLImageElement | null,
      pad: OutpaintPadding,
      inv: boolean,
      feather: number
    ) => {
      const strokes = strokesCanvasRef.current;
      if (!img || !strokes || img.naturalWidth === 0 || img.naturalHeight === 0) {
        onExportChangeRef.current({
          imageDataUrl: null,
          maskDataUrl: null,
          width: 0,
          height: 0,
          hasMask: false,
          hasExpansion: false,
        });
        return;
      }

      const origW = img.naturalWidth;
      const origH = img.naturalHeight;
      const w = origW + pad.left + pad.right;
      const h = origH + pad.top + pad.bottom;
      const expanded = pad.top > 0 || pad.bottom > 0 || pad.left > 0 || pad.right > 0;

      // 1. Inspect user strokes
      const sCtx = strokes.getContext("2d", { willReadFrequently: true });
      if (!sCtx) return;
      const sData = sCtx.getImageData(0, 0, w, h);
      let painted = false;
      for (let i = 3; i < sData.data.length; i += 4) {
        if (sData.data[i] > 20) {
          painted = true;
          break;
        }
      }
      setHasStrokes(painted);

      const hasMask = expanded || painted || inv;
      if (!hasMask) {
        onExportChangeRef.current({
          imageDataUrl: imageSrc,
          maskDataUrl: null,
          width: w,
          height: h,
          hasMask: false,
          hasExpansion: false,
        });
        return;
      }

      // 2. Build init image (original if no expansion; edge-extended + blurred padding if expanded)
      let imageDataUrl = imageSrc;
      if (expanded) {
        const imgCanvas = document.createElement("canvas");
        imgCanvas.width = w;
        imgCanvas.height = h;
        const ictx = imgCanvas.getContext("2d");
        if (ictx) {
          // Draw edge-clamped strips on a background canvas, then blur so margins carry natural tones
          const bgCanvas = document.createElement("canvas");
          bgCanvas.width = w;
          bgCanvas.height = h;
          const bctx = bgCanvas.getContext("2d");
          if (bctx) {
            // Base fill with scaled full image for smooth ambient color
            bctx.drawImage(img, 0, 0, w, h);
            // Stretch 4 edge strips (8px sample) into padding zones for clean color continuity
            const strip = Math.min(8, Math.floor(Math.min(origW, origH) / 4) || 1);
            if (pad.top > 0) {
              bctx.drawImage(img, 0, 0, origW, strip, pad.left, 0, origW, pad.top);
            }
            if (pad.bottom > 0) {
              bctx.drawImage(
                img,
                0,
                origH - strip,
                origW,
                strip,
                pad.left,
                pad.top + origH,
                origW,
                pad.bottom
              );
            }
            if (pad.left > 0) {
              bctx.drawImage(img, 0, 0, strip, origH, 0, pad.top, pad.left, origH);
            }
            if (pad.right > 0) {
              bctx.drawImage(
                img,
                origW - strip,
                0,
                strip,
                origH,
                pad.left + origW,
                pad.top,
                pad.right,
                origH
              );
            }
            bctx.drawImage(img, pad.left, pad.top, origW, origH);

            ictx.save();
            ictx.filter = "blur(24px)";
            ictx.drawImage(bgCanvas, 0, 0);
            ictx.restore();
          }
          // Stamp sharp original image cleanly on top
          ictx.drawImage(img, pad.left, pad.top, origW, origH);
          imageDataUrl = imgCanvas.toDataURL("image/png");
        }
      }

      // 3. Build crisp B&W mask (black = keep, white = inpaint/outpaint)
      const rawMask = document.createElement("canvas");
      rawMask.width = w;
      rawMask.height = h;
      const mctx = rawMask.getContext("2d");
      if (!mctx) return;

      const mImg = mctx.createImageData(w, h);
      const dst = mImg.data;
      const src = sData.data;

      // Slight inward seam overlap on expanded sides so diffusion seamlessly blends the boundary
      const seam = expanded ? Math.min(16, Math.max(6, Math.round(feather))) : 0;
      const keepX0 = pad.left + (pad.left > 0 ? seam : 0);
      const keepX1 = pad.left + origW - (pad.right > 0 ? seam : 0);
      const keepY0 = pad.top + (pad.top > 0 ? seam : 0);
      const keepY1 = pad.top + origH - (pad.bottom > 0 ? seam : 0);

      for (let y = 0; y < h; y++) {
        const row = y * w;
        const inKeepY = y >= keepY0 && y < keepY1;
        for (let x = 0; x < w; x++) {
          const i = (row + x) * 4;
          const inKeep = inKeepY && x >= keepX0 && x < keepX1;
          const strokeOn = src[i + 3] > 20;
          let white = false;
          if (!inKeep) {
            // Outpaint zone (including boundary seam) is always regenerated
            white = true;
          } else {
            white = inv ? !strokeOn : strokeOn;
          }
          const v = white ? 255 : 0;
          dst[i] = v;
          dst[i + 1] = v;
          dst[i + 2] = v;
          dst[i + 3] = 255;
        }
      }
      mctx.putImageData(mImg, 0, 0);

      // 4. Optional Gaussian feathering
      let finalMaskCanvas = rawMask;
      if (feather > 0) {
        const blurred = document.createElement("canvas");
        blurred.width = w;
        blurred.height = h;
        const bctx = blurred.getContext("2d");
        if (bctx) {
          bctx.fillStyle = expanded ? "#ffffff" : "#000000";
          bctx.fillRect(0, 0, w, h);
          bctx.filter = `blur(${feather}px)`;
          bctx.drawImage(rawMask, 0, 0);
          bctx.filter = "none";
          // Ensure outer expanded margins stay pure white even after blur
          if (expanded) {
            bctx.fillStyle = "#ffffff";
            if (pad.top > 0) bctx.fillRect(0, 0, w, Math.max(0, pad.top - feather));
            if (pad.bottom > 0) {
              bctx.fillRect(0, pad.top + origH + feather, w, Math.max(0, pad.bottom - feather));
            }
            if (pad.left > 0) bctx.fillRect(0, 0, Math.max(0, pad.left - feather), h);
            if (pad.right > 0) {
              bctx.fillRect(pad.left + origW + feather, 0, Math.max(0, pad.right - feather), h);
            }
          }
          finalMaskCanvas = blurred;
        }
      }

      onExportChangeRef.current({
        imageDataUrl,
        maskDataUrl: finalMaskCanvas.toDataURL("image/png"),
        width: w,
        height: h,
        hasMask: true,
        hasExpansion: expanded,
      });
    },
    [imageSrc]
  );

  // Load new base image whenever imageSrc changes
  useEffect(() => {
    maskRequestRef.current += 1;
    if (!imageSrc) {
      loadedImgRef.current = null;
      setNaturalSize({ w: 0, h: 0 });
      setHasStrokes(false);
      undoStackRef.current = [];
      setCanUndo(false);
      onExportChangeRef.current({
        imageDataUrl: null,
        maskDataUrl: null,
        width: 0,
        height: 0,
        hasMask: false,
        hasExpansion: false,
      });
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      loadedImgRef.current = img;
      setAutoMaskError(null);
      const origW = img.naturalWidth;
      const origH = img.naturalHeight;
      setNaturalSize({ w: origW, h: origH });

      const initPad = { ...paddingRef.current };
      prevPaddingRef.current = initPad;

      const canvasW = origW + initPad.left + initPad.right;
      const canvasH = origH + initPad.top + initPad.bottom;
      let sCanvas = strokesCanvas;
      if (!sCanvas || sCanvas.width !== canvasW || sCanvas.height !== canvasH) {
        const next = document.createElement("canvas");
        next.width = canvasW;
        next.height = canvasH;
        if (strokesCanvas && strokesCanvas.width > 0 && strokesCanvas.height > 0) {
          next
            .getContext("2d")
            ?.drawImage(strokesCanvas, 0, 0, canvasW, canvasH);
        }
        sCanvas = next;
        onStrokesCanvasChangeRef.current(next);
      }
      strokesCanvasRef.current = sCanvas;
      undoStackRef.current = [];
      setCanUndo(false);
      setHasStrokes(false);

      renderBaseCanvas(img, initPad);
      renderOverlay(initPad, origW, origH, invertMask);
      emitExport(img, initPad, invertMask, maskFeather);
    };
    img.src = imageSrc;
    return () => {
      cancelled = true;
    };
    // Intentionally reset strokes only when base imageSrc changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageSrc]);

  // Re-composite when padding, invertMask, or maskFeather changes
  useEffect(() => {
    const img = loadedImgRef.current;
    if (!img || naturalSize.w === 0 || naturalSize.h === 0) return;

    const prevPad = prevPaddingRef.current;
    const padChanged =
      prevPad.top !== padding.top ||
      prevPad.bottom !== padding.bottom ||
      prevPad.left !== padding.left ||
      prevPad.right !== padding.right;

    if (padChanged) {
      const oldStrokes = strokesCanvasRef.current;
      const nextStrokes = document.createElement("canvas");
      nextStrokes.width = naturalSize.w + padding.left + padding.right;
      nextStrokes.height = naturalSize.h + padding.top + padding.bottom;
      if (oldStrokes) {
        const nctx = nextStrokes.getContext("2d");
        if (nctx) {
          nctx.drawImage(
            oldStrokes,
            padding.left - prevPad.left,
            padding.top - prevPad.top
          );
        }
      }
      strokesCanvasRef.current = nextStrokes;
      onStrokesCanvasChangeRef.current(nextStrokes);
      prevPaddingRef.current = { ...padding };
      undoStackRef.current = [];
      setCanUndo(false);
    }

    renderBaseCanvas(img, padding);
    renderOverlay(padding, naturalSize.w, naturalSize.h, invertMask);
    emitExport(img, padding, invertMask, maskFeather);
  }, [
    padding,
    invertMask,
    maskFeather,
    naturalSize.w,
    naturalSize.h,
    renderBaseCanvas,
    renderOverlay,
    emitExport,
  ]);

  const pushUndo = () => {
    const s = strokesCanvasRef.current;
    const ctx = s?.getContext("2d", { willReadFrequently: true });
    if (!s || !ctx) return;
    const snap = ctx.getImageData(0, 0, s.width, s.height);
    undoStackRef.current.push(snap);
    if (undoStackRef.current.length > MAX_UNDO) {
      undoStackRef.current.shift();
    }
    setCanUndo(true);
  };

  const handleUndo = useCallback(() => {
    const s = strokesCanvasRef.current;
    const ctx = s?.getContext("2d");
    const snap = undoStackRef.current.pop();
    if (!s || !ctx || !snap) return;
    if (snap.width === s.width && snap.height === s.height) {
      ctx.putImageData(snap, 0, 0);
    }
    setCanUndo(undoStackRef.current.length > 0);
    renderOverlay(padding, naturalSize.w, naturalSize.h, invertMask);
    emitExport(loadedImgRef.current, padding, invertMask, maskFeather);
  }, [
    padding,
    naturalSize.w,
    naturalSize.h,
    invertMask,
    maskFeather,
    renderOverlay,
    emitExport,
  ]);

  const clearMask = () => {
    maskRequestRef.current += 1;
    const s = strokesCanvasRef.current;
    const ctx = s?.getContext("2d");
    if (s && ctx) {
      pushUndo();
      ctx.clearRect(0, 0, s.width, s.height);
    }
    setAutoMaskError(null);
    renderOverlay(padding, naturalSize.w, naturalSize.h, invertMask);
    emitExport(loadedImgRef.current, padding, invertMask, maskFeather);
  };

  const applySubjectMask = async () => {
    const requestImg = loadedImgRef.current;
    if (!imageSrc || autoMaskBusy || !requestImg) return;
    if (!rmbgReady) {
      setAutoMaskError(t.rmbgModelMissing);
      return;
    }
    const requestToken = ++maskRequestRef.current;
    setAutoMaskBusy(true);
    setAutoMaskError(null);
    try {
      let sourceDataUrl: string;
      try {
        sourceDataUrl = imageElementToPngDataUrl(requestImg, 1024);
      } catch {
        const resp = await fetch(imageSrc);
        if (!resp.ok) throw new Error(`Failed to read image (${resp.status})`);
        const blob = await resp.blob();
        sourceDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("Failed to read image"));
          reader.readAsDataURL(blob);
        });
      }
      const maskUrl = await api.removeBackground(sourceDataUrl);
      if (
        maskRequestRef.current !== requestToken ||
        loadedImgRef.current !== requestImg
      ) {
        return;
      }
      const strokes = strokesCanvasRef.current;
      if (!strokes) return;
      const maskImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const m = new Image();
        m.onload = () => resolve(m);
        m.onerror = () => reject(new Error("Failed to load generated mask"));
        m.src = maskUrl;
      });
      if (
        maskRequestRef.current !== requestToken ||
        loadedImgRef.current !== requestImg
      ) {
        return;
      }
      const origW = requestImg.naturalWidth;
      const origH = requestImg.naturalHeight;
      const tmp = document.createElement("canvas");
      tmp.width = origW;
      tmp.height = origH;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });
      if (!tctx) throw new Error("Canvas not available");
      tctx.drawImage(maskImg, 0, 0, origW, origH);
      const md = tctx.getImageData(0, 0, origW, origH).data;
      const out = tctx.createImageData(origW, origH);
      for (let i = 0; i < origW * origH; i++) {
        const luma = md[i * 4];
        const o = i * 4;
        out.data[o] = 239;
        out.data[o + 1] = 68;
        out.data[o + 2] = 68;
        out.data[o + 3] = Math.round((luma / 255) * 0.72 * 255);
      }
      const pad = paddingRef.current;
      const nat = naturalSizeRef.current;
      const inv = invertMaskRef.current;
      const feather = maskFeatherRef.current;
      const currentStrokes = strokesCanvasRef.current;
      if (!currentStrokes) return;
      pushUndo();
      const ctx = currentStrokes.getContext("2d");
      if (!ctx) throw new Error("Canvas not available");
      ctx.clearRect(0, 0, currentStrokes.width, currentStrokes.height);
      ctx.putImageData(out, pad.left, pad.top);
      renderOverlay(pad, nat.w, nat.h, inv);
      emitExport(requestImg, pad, inv, feather);
    } catch (e) {
      setAutoMaskError(String(e));
    } finally {
      setAutoMaskBusy(false);
    }
  };

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const strokeAt = (x: number, y: number, from?: { x: number; y: number } | null) => {
    const strokes = strokesCanvasRef.current;
    const ctx = strokes?.getContext("2d");
    if (!strokes || !ctx) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = brushSize;
    if (tool === "brush") {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = "rgba(239, 68, 68, 0.72)";
      ctx.fillStyle = "rgba(239, 68, 68, 0.72)";
    } else {
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "rgba(0,0,0,1)";
      ctx.fillStyle = "rgba(0,0,0,1)";
    }
    if (from) {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    renderOverlay(padding, naturalSize.w, naturalSize.h, invertMask);
  };

  const handleFile = useCallback(
    (file: File) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== "string") return;
        const dataUrl = reader.result;
        const tmp = new Image();
        tmp.onload = () => {
          onUploadImage(dataUrl, tmp.naturalWidth, tmp.naturalHeight);
        };
        tmp.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [onUploadImage]
  );

  // Ctrl+V paste & Ctrl+Z undo shortcuts
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            handleFile(f);
            break;
          }
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "z" &&
        !e.shiftKey
      ) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          handleUndo();
        }
      }
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [handleFile, handleUndo]);

  const setPadSide = (side: keyof OutpaintPadding, val: number) => {
    const snapped = Math.max(0, Math.min(512, Math.round(val / 64) * 64));
    onPaddingChange({ ...padding, [side]: snapped });
  };

  if (!imageSrc) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center p-6"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) handleFile(f);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
          }}
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          className={`flex w-96 flex-col items-center gap-2 rounded-2xl border border-dashed px-8 py-12 text-center transition ${
            dragOver
              ? "border-indigo-400 bg-indigo-500/10"
              : "border-white/15 bg-white/[0.02] hover:border-indigo-400/50 hover:bg-indigo-500/5"
          }`}
        >
          <Upload className="h-7 w-7 text-indigo-400" />
          <div className="text-sm font-medium text-zinc-200">
            {t.loadInpaintTitle}
          </div>
          <div className="text-xs text-zinc-500">{t.loadInpaintDesc}</div>
        </button>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) handleFile(f);
      }}
    >
      {/* Compact Mask & Outpaint Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/8 bg-[#12141a]/90 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setTool("brush")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              tool === "brush"
                ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            }`}
          >
            <Paintbrush className="h-3.5 w-3.5" /> {t.paintMask}
          </button>
          <button
            onClick={() => setTool("eraser")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
              tool === "eraser"
                ? "bg-white/15 text-white ring-1 ring-white/25"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            }`}
          >
            <Eraser className="h-3.5 w-3.5" /> {t.erase}
          </button>

          <div className="mx-1 h-4 w-px bg-white/10" />

          <button
            onClick={() => void applySubjectMask()}
            disabled={autoMaskBusy}
            title={!rmbgReady ? t.rmbgModelMissing : t.autoMaskSubject}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
              !rmbgReady
                ? "border border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                : autoMaskBusy
                ? "border border-indigo-400/45 bg-indigo-500/15 text-indigo-200"
                : "border border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-zinc-100"
            }`}
          >
            {autoMaskBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {autoMaskBusy ? t.autoMaskRunning : t.autoMaskSubject}
          </button>

          <div className="mx-1 h-4 w-px bg-white/10" />

          <span className="text-sm text-zinc-400">{t.brush}</span>
          <input
            type="range"
            min={8}
            max={160}
            value={brushSize}
            onChange={(e) => setBrushSize(Number(e.target.value))}
            className="h-1 w-24 cursor-pointer"
          />
          <span className="w-9 font-mono text-sm text-zinc-300">
            {brushSize}px
          </span>

          <div className="mx-1 h-4 w-px bg-white/10" />

          <button
            onClick={() => setShowExpandBar((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
              showExpandBar || hasExpansion
                ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/40"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            }`}
            title={t.outpaintTitle}
          >
            <Expand className="h-3.5 w-3.5" /> {t.outpaintExpand}
            {hasExpansion && (
              <span className="rounded bg-violet-400/25 px-1 font-mono text-xs">
                +
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {naturalSize.w > 0 && (
            <span className="font-mono text-sm text-zinc-400">
              {hasExpansion ? (
                <>
                  <span className="text-zinc-500">
                    {naturalSize.w}×{naturalSize.h} →{" "}
                  </span>
                  <span className="text-violet-300">
                    {totalW}×{totalH}
                  </span>
                </>
              ) : (
                `${naturalSize.w}×${naturalSize.h}`
              )}
            </span>
          )}
          <button
            onClick={handleUndo}
            disabled={!canUndo}
            className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 hover:bg-white/5 disabled:opacity-40"
            title={t.undo}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={clearMask}
            disabled={!hasStrokes}
            className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 hover:bg-white/5 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" /> {t.clearMask}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 hover:bg-white/5"
          >
            <Upload className="h-3.5 w-3.5" /> {t.replace}
          </button>
        </div>
      </div>

      {autoMaskError && (
        <div className="flex items-center justify-between gap-2 border-b border-red-500/20 bg-red-500/10 px-4 py-1.5 text-xs text-red-300">
          <span className="min-w-0 break-words">{autoMaskError}</span>
          <button
            type="button"
            onClick={() => setAutoMaskError(null)}
            className="shrink-0 text-red-300/70 hover:text-red-200"
          >
            ×
          </button>
        </div>
      )}

      {/* Collapsible Outpainting Expansion Bar */}
      {(showExpandBar || hasExpansion) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 bg-[#0f1117] px-4 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-violet-300">{t.outpaintTitle}</span>
            {(["left", "right", "top", "bottom"] as const).map((side) => {
              const labelMap = {
                left: t.expandLeft,
                right: t.expandRight,
                top: t.expandTop,
                bottom: t.expandBottom,
              };
              return (
                <label
                  key={side}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#151822] px-2 py-0.5 text-zinc-300"
                >
                  <span className="text-zinc-400">{labelMap[side]}</span>
                  <PadSideInput
                    value={padding[side]}
                    onCommit={(v) => setPadSide(side, v)}
                  />
                  <span className="text-xs text-zinc-500">px</span>
                </label>
              );
            })}
            <div className="flex items-center gap-1">
              <button
                onClick={() =>
                  onPaddingChange({ top: 128, bottom: 128, left: 128, right: 128 })
                }
                className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-zinc-300 hover:border-violet-400/40 hover:text-white"
              >
                +128 {t.expandAll}
              </button>
              <button
                onClick={() =>
                  onPaddingChange({ top: 0, bottom: 0, left: 192, right: 192 })
                }
                className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-zinc-300 hover:border-violet-400/40 hover:text-white"
              >
                {t.expandWide}
              </button>
              <button
                onClick={() =>
                  onPaddingChange({ top: 192, bottom: 192, left: 0, right: 0 })
                }
                className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-xs text-zinc-300 hover:border-violet-400/40 hover:text-white"
              >
                {t.expandTall}
              </button>
              {hasExpansion && (
                <button
                  onClick={() =>
                    onPaddingChange({ top: 0, bottom: 0, left: 0, right: 0 })
                  }
                  className="rounded border border-white/10 px-2 py-0.5 text-xs text-zinc-400 hover:bg-white/5 hover:text-white"
                >
                  {t.resetExpand}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Paintable Expanded Canvas */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-5">
        <div
          className={`relative flex max-h-full max-w-full items-center justify-center ${
            dragOver ? "ring-2 ring-indigo-400/70 rounded-lg" : ""
          }`}
        >
          <canvas
            ref={baseCanvasRef}
            className="max-h-[calc(100vh-280px)] max-w-full select-none rounded-lg border border-white/10 object-contain shadow-2xl"
          />
          <canvas
            ref={overlayCanvasRef}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pushUndo();
              setDrawing(true);
              const pt = getCoords(e);
              lastPos.current = pt;
              strokeAt(pt.x, pt.y, null);
            }}
            onPointerMove={(e) => {
              if (!drawing) return;
              const pt = getCoords(e);
              strokeAt(pt.x, pt.y, lastPos.current);
              lastPos.current = pt;
            }}
            onPointerUp={() => {
              if (!drawing) return;
              setDrawing(false);
              lastPos.current = null;
              emitExport(loadedImgRef.current, padding, invertMask, maskFeather);
            }}
            className="absolute inset-0 h-full w-full cursor-crosshair rounded-lg"
          />
        </div>
      </div>
    </div>
  );
}
