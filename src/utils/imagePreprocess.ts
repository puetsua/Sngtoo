export type ControlPreprocessor = "none" | "canny" | "invert_lineart" | "scribble" | "depth";

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image"));
    img.src = src;
  });
}

export function imageElementToPngDataUrl(img: HTMLImageElement, maxSide = 1024): string {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error("Empty image");
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w0 * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

export async function prepareImageDataUrl(src: string, maxSide = 1024): Promise<string> {
  return imageElementToPngDataUrl(await loadImageElement(src), maxSide);
}

/** Pure client-side ControlNet preprocessors producing white-on-black PNG data URLs (≤1024px). */
export async function preprocessControlImage(
  sourceDataUrl: string,
  mode: ControlPreprocessor,
  options?: { cannyLow?: number; cannyHigh?: number; threshold?: number },
): Promise<string> {
  if (mode === "none") return sourceDataUrl;
  const img = await loadImageElement(sourceDataUrl);
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  const scale = Math.min(1, 1024 / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return sourceDataUrl;
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const n = w * h;
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4, a = data[o + 3] / 255, invA = 255 * (1 - a);
    gray[i] = 0.299 * (data[o] * a + invA) + 0.587 * (data[o + 1] * a + invA) + 0.114 * (data[o + 2] * a + invA);
  }
  const emitGray = (fn: (i: number) => number) => {
    for (let i = 0; i < n; i++) {
      const v = fn(i), o = i * 4;
      data[o] = data[o + 1] = data[o + 2] = v;
      data[o + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
  };

  if (mode === "invert_lineart") return emitGray((i) => Math.max(0, Math.min(255, (255 - gray[i] - 22) * 1.35)));

  if (mode === "scribble") {
    const samples: number[] = [];
    const ix = Math.max(0, Math.floor(w * 0.08)), iy = Math.max(0, Math.floor(h * 0.08));
    for (const y of [0, h - 1, iy, h - 1 - iy]) for (let x = 0; x < w; x += 4) samples.push(gray[y * w + x]);
    for (const x of [0, w - 1, ix, w - 1 - ix]) for (let y = 0; y < h; y += 4) samples.push(gray[y * w + x]);
    samples.sort((a, b) => a - b);
    const lightBg = (samples[Math.floor(samples.length / 2)] ?? 255) > 128;
    const cutoff = 255 - (options?.threshold ?? 180);
    return emitGray((i) => ((lightBg ? 255 - gray[i] : gray[i]) > cutoff ? 255 : 0));
  }

  // Canny edge detector: separable 5-tap Gaussian -> Sobel -> NMS -> hysteresis
  const low = options?.cannyLow ?? 65, high = options?.cannyHigh ?? 150;
  const tmp = new Float32Array(n), blurred = new Float32Array(n);
  const cx = (x: number) => Math.max(0, Math.min(w - 1, x));
  const cy = (y: number) => Math.max(0, Math.min(h - 1, y)) * w;
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) tmp[r + x] = (gray[r + cx(x - 2)] + 4 * gray[r + cx(x - 1)] + 6 * gray[r + x] + 4 * gray[r + cx(x + 1)] + gray[r + cx(x + 2)]) / 16;
  }
  for (let y = 0; y < h; y++) {
    const [r0, r1, r2, r3, r4] = [cy(y - 2), cy(y - 1), y * w, cy(y + 1), cy(y + 2)];
    for (let x = 0; x < w; x++) blurred[r2 + x] = (tmp[r0 + x] + 4 * tmp[r1 + x] + 6 * tmp[r2 + x] + 4 * tmp[r3 + x] + tmp[r4 + x]) / 16;
  }

  const mag = new Float32Array(n), dir = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const gx = -blurred[r0 + x - 1] + blurred[r0 + x + 1] - 2 * blurred[r1 + x - 1] + 2 * blurred[r1 + x + 1] - blurred[r2 + x - 1] + blurred[r2 + x + 1];
      const gy = -blurred[r0 + x - 1] - 2 * blurred[r0 + x] - blurred[r0 + x + 1] + blurred[r2 + x - 1] + 2 * blurred[r2 + x] + blurred[r2 + x + 1];
      mag[r1 + x] = Math.hypot(gx, gy);
      let deg = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (deg < 0) deg += 180;
      dir[r1 + x] = deg < 22.5 || deg >= 157.5 ? 0 : deg < 67.5 ? 1 : deg < 112.5 ? 2 : 3;
    }
  }

  const edges = new Uint8Array(n), stack: number[] = [];
  const nmsOffsets = [1, w - 1, w, w + 1];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x, m = mag[idx];
      if (m < low) continue;
      const d = nmsOffsets[dir[idx]];
      if (m >= mag[idx - d] && m >= mag[idx + d]) {
        edges[idx] = m >= high ? 2 : 1;
        if (m >= high) stack.push(idx);
      }
    }
  }
  while (stack.length) {
    const idx = stack.pop()!, x = idx % w, y = (idx - x) / w;
    for (let dy = -1; dy <= 1; dy++) {
      if (y + dy <= 0 || y + dy >= h - 1) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx === 0 && dy === 0) || x + dx <= 0 || x + dx >= w - 1) continue;
        const ni = (y + dy) * w + x + dx;
        if (edges[ni] === 1) { edges[ni] = 2; stack.push(ni); }
      }
    }
  }
  return emitGray((i) => (edges[i] === 2 ? 255 : 0));
}
