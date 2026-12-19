export type ControlPreprocessor =
  | "none"
  | "canny"
  | "invert_lineart"
  | "scribble"
  | "depth";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
}

/**
 * Pure client-side image preprocessors for ControlNet guide maps.
 * Produces crisp white-on-black PNG data URLs sized cleanly (capped at 1024px max side for fast CPU execution).
 */
export async function preprocessControlImage(
  sourceDataUrl: string,
  mode: ControlPreprocessor,
  options?: {
    cannyLow?: number;
    cannyHigh?: number;
    threshold?: number;
  }
): Promise<string> {
  if (mode === "none") return sourceDataUrl;

  const img = await loadImage(sourceDataUrl);
  const maxDim = 1024;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxDim || h > maxDim) {
    const scale = maxDim / Math.max(w, h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }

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
    const o = i * 4;
    // Composite over white so transparent pixels (whose stored RGB is
    // usually 0) become paper-white instead of black.
    const a = data[o + 3] / 255;
    const r = data[o] * a + 255 * (1 - a);
    const g = data[o + 1] * a + 255 * (1 - a);
    const b = data[o + 2] * a + 255 * (1 - a);
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  if (mode === "invert_lineart") {
    // High-contrast inverted sketch: dark lines on light paper -> bright white lines on black
    for (let i = 0; i < n; i++) {
      const inv = 255 - gray[i];
      // Boost contrast slightly while keeping soft anti-aliased edges
      const v = Math.max(0, Math.min(255, (inv - 22) * 1.35));
      const o = i * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
  }

  if (mode === "scribble") {
    // Auto-detect light vs dark background from border + near-border
    // samples (median), so thin dark frames/letterbox bars on the outer
    // edge do not flip the polarity.
    const samples: number[] = [];
    const insetX = Math.max(0, Math.floor(w * 0.08));
    const insetY = Math.max(0, Math.floor(h * 0.08));
    const sampleRow = (y: number) => {
      for (let x = 0; x < w; x += 4) samples.push(gray[y * w + x]);
    };
    const sampleCol = (x: number) => {
      for (let y = 0; y < h; y += 4) samples.push(gray[y * w + x]);
    };
    sampleRow(0);
    sampleRow(h - 1);
    sampleRow(insetY);
    sampleRow(h - 1 - insetY);
    sampleCol(0);
    sampleCol(w - 1);
    sampleCol(insetX);
    sampleCol(w - 1 - insetX);
    samples.sort((a, b) => a - b);
    const medianBorder =
      samples.length > 0 ? samples[Math.floor(samples.length / 2)] : 255;
    const isLightBg = medianBorder > 128;
    const thresh = options?.threshold ?? 180;

    for (let i = 0; i < n; i++) {
      const val = isLightBg ? 255 - gray[i] : gray[i];
      const v = val > 255 - thresh ? 255 : 0;
      const o = i * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL("image/png");
  }

  // Real Canny edge detector: Gaussian 5x5 -> Sobel -> NMS -> Hysteresis
  const low = options?.cannyLow ?? 65;
  const high = options?.cannyHigh ?? 150;

  // 1. Separable 5-tap Gaussian blur [1, 4, 6, 4, 1] / 16
  const tmp = new Float32Array(n);
  const blurred = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 2);
      const x1 = Math.max(0, x - 1);
      const x3 = Math.min(w - 1, x + 1);
      const x4 = Math.min(w - 1, x + 2);
      tmp[row + x] =
        (gray[row + x0] +
          4 * gray[row + x1] +
          6 * gray[row + x] +
          4 * gray[row + x3] +
          gray[row + x4]) /
        16;
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 2) * w;
    const y1 = Math.max(0, y - 1) * w;
    const y2 = y * w;
    const y3 = Math.min(h - 1, y + 1) * w;
    const y4 = Math.min(h - 1, y + 2) * w;
    for (let x = 0; x < w; x++) {
      blurred[y2 + x] =
        (tmp[y0 + x] +
          4 * tmp[y1 + x] +
          6 * tmp[y2 + x] +
          4 * tmp[y3 + x] +
          tmp[y4 + x]) /
        16;
    }
  }

  // 2. Sobel gradients
  const mag = new Float32Array(n);
  const dir = new Uint8Array(n); // 0: 0deg, 1: 45deg, 2: 90deg, 3: 135deg
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w;
    const r1 = y * w;
    const r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -blurred[r0 + x - 1] +
        blurred[r0 + x + 1] -
        2 * blurred[r1 + x - 1] +
        2 * blurred[r1 + x + 1] -
        blurred[r2 + x - 1] +
        blurred[r2 + x + 1];
      const gy =
        -blurred[r0 + x - 1] -
        2 * blurred[r0 + x] -
        blurred[r0 + x + 1] +
        blurred[r2 + x - 1] +
        2 * blurred[r2 + x] +
        blurred[r2 + x + 1];
      const m = Math.hypot(gx, gy);
      mag[r1 + x] = m;

      let angle = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      if (angle < 22.5 || angle >= 157.5) dir[r1 + x] = 0;
      else if (angle < 67.5) dir[r1 + x] = 1;
      else if (angle < 112.5) dir[r1 + x] = 2;
      else dir[r1 + x] = 3;
    }
  }

  // 3. Non-maximum suppression + double threshold classification
  // 0 = none, 1 = weak, 2 = strong
  const edges = new Uint8Array(n);
  const stack: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = r + x;
      const m = mag[idx];
      if (m < low) continue;

      let m1 = 0;
      let m2 = 0;
      switch (dir[idx]) {
        case 0:
          m1 = mag[idx - 1];
          m2 = mag[idx + 1];
          break;
        case 1:
          m1 = mag[idx - w + 1];
          m2 = mag[idx + w - 1];
          break;
        case 2:
          m1 = mag[idx - w];
          m2 = mag[idx + w];
          break;
        default:
          m1 = mag[idx - w - 1];
          m2 = mag[idx + w + 1];
          break;
      }
      if (m >= m1 && m >= m2) {
        if (m >= high) {
          edges[idx] = 2;
          stack.push(idx);
        } else {
          edges[idx] = 1;
        }
      }
    }
  }

  // 4. Hysteresis edge tracking
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const x = idx % w;
    const y = (idx - x) / w;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny <= 0 || ny >= h - 1) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx <= 0 || nx >= w - 1) continue;
        const nIdx = ny * w + nx;
        if (edges[nIdx] === 1) {
          edges[nIdx] = 2;
          stack.push(nIdx);
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const v = edges[i] === 2 ? 255 : 0;
    const o = i * 4;
    data[o] = v;
    data[o + 1] = v;
    data[o + 2] = v;
    data[o + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL("image/png");
}
