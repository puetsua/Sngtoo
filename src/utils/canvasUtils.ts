import { useEffect } from "react";

export interface PosePoint { x: number; y: number }
export type PosePresetId = "standing" | "portrait" | "waving" | "sitting" | "dynamic";

const OPENPOSE_COLORS = [
  "#FF0000", "#FF5500", "#FFAA00", "#FFFF00", "#AAFF00", "#55FF00", "#00FF00", "#00FF55", "#00FFAA",
  "#00FFFF", "#00AAFF", "#0055FF", "#0000FF", "#5500FF", "#AA00FF", "#FF00FF", "#FF00AA", "#FF0055",
];

const OPENPOSE_LIMBS: [number, number][] = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10],
  [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
];

const RAW_PRESETS: Record<PosePresetId, number[]> = {
  standing: [.5,.16, .5,.25, .41,.27, .36,.41, .34,.54, .59,.27, .64,.41, .66,.54, .45,.53, .44,.72, .43,.9, .55,.53, .56,.72, .57,.9, .47,.14, .53,.14, .44,.16, .56,.16],
  portrait: [.5,.27, .5,.44, .33,.48, .25,.73, .28,.94, .67,.48, .75,.73, .72,.94, .4,.92, .39,1.2, .39,1.48, .6,.92, .61,1.2, .61,1.48, .45,.23, .55,.23, .39,.27, .61,.27],
  waving:   [.5,.18, .5,.27, .41,.29, .32,.23, .27,.11, .59,.29, .65,.43, .61,.55, .45,.54, .43,.73, .42,.91, .55,.54, .57,.73, .59,.91, .47,.16, .53,.16, .44,.18, .56,.18],
  sitting:  [.48,.2, .49,.3, .4,.32, .35,.46, .41,.57, .58,.32, .63,.46, .57,.57, .45,.57, .38,.68, .41,.87, .55,.57, .61,.68, .58,.87, .45,.18, .51,.18, .42,.2, .54,.2],
  dynamic:  [.46,.16, .48,.26, .38,.27, .27,.34, .21,.24, .57,.29, .68,.37, .78,.31, .44,.52, .35,.69, .26,.86, .55,.53, .64,.7, .69,.89, .43,.14, .49,.14, .4,.16, .52,.16],
};

export const SKETCH_COLORS = ["#ffffff", "#111111", "#ef4444", "#f97316", "#eab308", "#22c55e", "#38bdf8", "#818cf8", "#f472b6"];
export const CANVAS_BLACK = "#000000";
export const CANVAS_WHITE = "#ffffff";
export const CANVAS_CHECK_A = "#161922";
export const CANVAS_CHECK_B = "#1e2230";
export const CANVAS_OUTLINE = "rgba(129, 140, 248, 0.85)";
export const CANVAS_EXPAND_TINT = "rgba(168, 85, 247, 0.36)";
export const CANVAS_MASK_RED = "rgba(239, 68, 68, 0.72)";
export const CANVAS_INVERT_RED = "rgba(239, 68, 68, 0.56)";
export const CANVAS_OPAQUE_BLACK = "rgba(0,0,0,1)";
export const CROP_GLOW_FACE = "0 0 0 1px rgba(52,211,153,0.8), 0 0 18px rgba(52,211,153,0.6)";
export const CROP_GLOW_HAND = "0 0 0 1px rgba(251,191,36,0.8), 0 0 18px rgba(251,191,36,0.6)";
export const bboxFalloffEdges = (w: number, h: number, bx: number, by: number, br: number, bb: number, alpha: number) => [
  { cls: "top-0 right-0 left-0", style: { height: Math.max(0, by), background: `linear-gradient(to bottom, rgba(0,0,0,${alpha}), rgba(0,0,0,0))` } },
  { cls: "right-0 bottom-0 left-0", style: { height: Math.max(0, h - bb), background: `linear-gradient(to top, rgba(0,0,0,${alpha}), rgba(0,0,0,0))` } },
  { cls: "top-0 bottom-0 left-0", style: { width: Math.max(0, bx), background: `linear-gradient(to right, rgba(0,0,0,${alpha}), rgba(0,0,0,0))` } },
  { cls: "top-0 right-0 bottom-0", style: { width: Math.max(0, w - br), background: `linear-gradient(to left, rgba(0,0,0,${alpha}), rgba(0,0,0,0))` } },
];

export function clonePosePreset(id: PosePresetId, dx = 0): PosePoint[] {
  const flat = RAW_PRESETS[id], pts: PosePoint[] = [];
  for (let i = 0; i < flat.length; i += 2) pts.push({ x: flat[i] + dx, y: flat[i + 1] });
  return pts;
}

export function drawOpenPoseCanvas(
  ctx: CanvasRenderingContext2D, w: number, h: number, people: PosePoint[][],
  showHandles: boolean, activeHandle: { personIdx: number; ptIdx: number } | null,
) {
  ctx.fillStyle = CANVAS_BLACK;
  ctx.fillRect(0, 0, w, h);
  const stickW = Math.max(3, Math.round(Math.min(w, h) * 0.009));
  const dotR = Math.max(4, Math.round(Math.min(w, h) * 0.0085));
  people.forEach((pts, pIdx) => {
    OPENPOSE_LIMBS.forEach(([a, b], li) => {
      const p1 = pts[a], p2 = pts[b];
      if (!p1 || !p2) return;
      const [x1, y1, x2, y2] = [p1.x * w, p1.y * h, p2.x * w, p2.y * h];
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 1) return;
      ctx.save();
      ctx.translate((x1 + x2) / 2, (y1 + y2) / 2);
      ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
      ctx.beginPath();
      ctx.ellipse(0, 0, len / 2, stickW, 0, 0, Math.PI * 2);
      ctx.fillStyle = OPENPOSE_COLORS[li];
      ctx.globalAlpha = 0.72;
      ctx.fill();
      ctx.restore();
    });
    pts.forEach((pt, i) => {
      const x = pt.x * w, y = pt.y * h;
      ctx.beginPath();
      ctx.arc(x, y, dotR, 0, Math.PI * 2);
      ctx.fillStyle = OPENPOSE_COLORS[i] ?? CANVAS_WHITE;
      ctx.globalAlpha = 1;
      ctx.fill();
      if (showHandles) {
        const isSel = activeHandle?.personIdx === pIdx && activeHandle?.ptIdx === i;
        ctx.beginPath();
        ctx.arc(x, y, dotR + (isSel ? 5 : 3), 0, Math.PI * 2);
        ctx.strokeStyle = isSel ? CANVAS_WHITE : "rgba(255,255,255,0.45)";
        ctx.lineWidth = isSel ? 2.5 : 1.2;
        ctx.stroke();
      }
    });
  });
}

export function drawRoundStroke(
  ctx: CanvasRenderingContext2D, x: number, y: number, from: PosePoint | null | undefined,
  size: number, color: string, composite: GlobalCompositeOperation = "source-over",
) {
  ctx.save();
  ctx.globalCompositeOperation = composite;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = size;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (from) { ctx.moveTo(from.x, from.y); ctx.lineTo(x, y); ctx.stroke(); }
  else { ctx.arc(x, y, size / 2, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();
}

export function getCanvasPoint(canvas: HTMLCanvasElement, e: { clientX: number; clientY: number }): PosePoint {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * canvas.width) / r.width, y: ((e.clientY - r.top) * canvas.height) / r.height };
}

export function readImageFile(file: File, onLoaded: (dataUrl: string, w: number, h: number) => void) {
  if (!file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== "string") return;
    const dataUrl = reader.result, img = new Image();
    img.onload = () => onLoaded(dataUrl, img.naturalWidth, img.naturalHeight);
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
}

export function useClipboardImagePaste(active: boolean, onImageFile: (file: File) => void, capture = false) {
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      for (const item of e.clipboardData?.items ?? []) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            if (capture) e.stopImmediatePropagation();
            onImageFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste, capture);
    return () => window.removeEventListener("paste", onPaste, capture);
  }, [active, onImageFile, capture]);
}
