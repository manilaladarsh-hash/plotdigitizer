import type { ImageEditState, PixelPoint, RectPx } from '../../types/domain.ts';
import {
  isWasmReady,
  wasm_apply_tone_adjustments,
  wasm_rotate_fine_rgba,
  wasm_warp_perspective_quad,
} from '../../wasm/bridge.ts';

export interface RgbaBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Solve 8x8 Direct Linear Transform homography mapping 4 source points -> 4 destination points.
 * Returns 9-element row-major matrix H with h8 = 1, or null if degenerate.
 */
function solveQuadHomography(
  src: readonly [PixelPoint, PixelPoint, PixelPoint, PixelPoint],
  dst: readonly [PixelPoint, PixelPoint, PixelPoint, PixelPoint],
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = src[i]!.px;
    const y = src[i]!.py;
    const u = dst[i]!.px;
    const v = dst[i]!.py;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  const M = A.map((row, r) => [...row, b[r]!]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r]![col]!);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const pivot = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / pivot;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - f * M[col]![c]!;
      }
    }
  }

  const h = new Array<number>(9);
  h[8] = 1;
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r]![n]!;
    for (let c = r + 1; c < n; c++) {
      sum -= M[r]![c]! * h[c]!;
    }
    h[r] = sum / M[r]![r]!;
  }
  return h;
}

/**
 * Warp a 4-point perspective quad `[TL, TR, BR, BL]` into a rectified rectangle
 * using inverse planar homography + bilinear interpolation.
 */
function warpPerspectiveQuad(
  src: RgbaBuffer,
  quad: readonly [PixelPoint, PixelPoint, PixelPoint, PixelPoint],
): RgbaBuffer {
  if (isWasmReady()) {
    const q = new Float64Array([
      quad[0].px, quad[0].py,
      quad[1].px, quad[1].py,
      quad[2].px, quad[2].py,
      quad[3].px, quad[3].py,
    ]);
    const packed = wasm_warp_perspective_quad(
      new Uint8Array(src.data.buffer, src.data.byteOffset, src.data.byteLength),
      src.width,
      src.height,
      q,
    );
    if (packed.length >= 8) {
      const view = new DataView(packed.buffer, packed.byteOffset, 8);
      const outW = view.getUint32(0, true);
      const outH = view.getUint32(4, true);
      if (outW > 0 && outH > 0 && packed.length >= 8 + outW * outH * 4) {
        return {
          data: new Uint8ClampedArray(packed.slice(8)),
          width: outW,
          height: outH,
        };
      }
    }
  }
  const [tl, tr, br, bl] = quad;
  const dist = (a: PixelPoint, b: PixelPoint) => Math.hypot(b.px - a.px, b.py - a.py);
  const outW = Math.max(2, Math.round(0.5 * (dist(tl, tr) + dist(bl, br))));
  const outH = Math.max(2, Math.round(0.5 * (dist(tl, bl) + dist(tr, br))));

  const dstRect: [PixelPoint, PixelPoint, PixelPoint, PixelPoint] = [
    { px: 0, py: 0 },
    { px: outW - 1, py: 0 },
    { px: outW - 1, py: outH - 1 },
    { px: 0, py: outH - 1 },
  ];

  // Solve inverse map: destination rectified pixel (u, v) -> source image pixel (sx, sy)
  const Hinv = solveQuadHomography(dstRect, quad);
  if (!Hinv) return src;

  const h0 = Hinv[0]!;
  const h1 = Hinv[1]!;
  const h2 = Hinv[2]!;
  const h3 = Hinv[3]!;
  const h4 = Hinv[4]!;
  const h5 = Hinv[5]!;
  const h6 = Hinv[6]!;
  const h7 = Hinv[7]!;

  const outData = new Uint8ClampedArray(outW * outH * 4);
  const sw = src.width;
  const sh = src.height;
  const sData = src.data;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + h7 * y + 1;
      const outIdx = (y * outW + x) * 4;
      if (Math.abs(denom) < 1e-12) {
        outData[outIdx] = 255;
        outData[outIdx + 1] = 255;
        outData[outIdx + 2] = 255;
        outData[outIdx + 3] = 255;
        continue;
      }

      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;

      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) {
        outData[outIdx] = 255;
        outData[outIdx + 1] = 255;
        outData[outIdx + 2] = 255;
        outData[outIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;

      for (let ch = 0; ch < 4; ch++) {
        outData[outIdx + ch] = clampByte(
          w00 * sData[i00 + ch]! +
            w10 * sData[i10 + ch]! +
            w01 * sData[i01 + ch]! +
            w11 * sData[i11 + ch]!,
        );
      }
    }
  }

  return { data: outData, width: outW, height: outH };
}

function cropRgba(src: RgbaBuffer, crop: RectPx): RgbaBuffer {
  const sx = Math.max(0, Math.min(src.width - 1, Math.round(crop.x)));
  const sy = Math.max(0, Math.min(src.height - 1, Math.round(crop.y)));
  const sw = Math.max(1, Math.min(src.width - sx, Math.round(crop.width)));
  const sh = Math.max(1, Math.min(src.height - sy, Math.round(crop.height)));

  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    const srcStart = ((sy + y) * src.width + sx) * 4;
    const dstStart = y * sw * 4;
    out.set(src.data.subarray(srcStart, srcStart + sw * 4), dstStart);
  }
  return { data: out, width: sw, height: sh };
}

function rotateFlipRgba(
  src: RgbaBuffer,
  rotationDeg: 0 | 90 | 180 | 270,
  flipH: boolean,
  flipV: boolean,
): RgbaBuffer {
  if (rotationDeg === 0 && !flipH && !flipV) {
    return { data: new Uint8ClampedArray(src.data), width: src.width, height: src.height };
  }

  const sw = src.width;
  const sh = src.height;
  const swapped = rotationDeg === 90 || rotationDeg === 270;
  const dw = swapped ? sh : sw;
  const dh = swapped ? sw : sh;
  const out = new Uint8ClampedArray(dw * dh * 4);

  for (let sy = 0; sy < sh; sy++) {
    for (let sx = 0; sx < sw; sx++) {
      // Apply flip first in source space, then CW rotation
      const fx = flipH ? sw - 1 - sx : sx;
      const fy = flipV ? sh - 1 - sy : sy;
      let dx: number;
      let dy: number;
      switch (rotationDeg) {
        case 90:
          dx = sh - 1 - fy;
          dy = fx;
          break;
        case 180:
          dx = sw - 1 - fx;
          dy = sh - 1 - fy;
          break;
        case 270:
          dx = fy;
          dy = sw - 1 - fx;
          break;
        case 0:
        default:
          dx = fx;
          dy = fy;
          break;
      }

      const sIdx = (sy * sw + sx) * 4;
      const dIdx = (dy * dw + dx) * 4;
      out[dIdx] = src.data[sIdx]!;
      out[dIdx + 1] = src.data[sIdx + 1]!;
      out[dIdx + 2] = src.data[sIdx + 2]!;
      out[dIdx + 3] = src.data[sIdx + 3]!;
    }
  }
  return { data: out, width: dw, height: dh };
}

function applyPixelToneAdjustments(buf: RgbaBuffer, edits: ImageEditState): RgbaBuffer {
  const hasTone =
    edits.brightness !== 0 || edits.contrast !== 0 || edits.grayscale || edits.invert;
  if (!hasTone) return buf;

  if (isWasmReady()) {
    const out = wasm_apply_tone_adjustments(
      new Uint8Array(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength),
      edits.brightness,
      edits.contrast,
      edits.grayscale,
      edits.invert,
    );
    return {
      data: new Uint8ClampedArray(out.buffer, out.byteOffset, out.byteLength),
      width: buf.width,
      height: buf.height,
    };
  }

  const data = buf.data;
  const bOff = Math.max(-100, Math.min(100, edits.brightness)) * 2.55;
  const cVal = Math.max(-100, Math.min(100, edits.contrast)) * 2.55;
  const cFactor = (259 * (cVal + 255)) / (255 * Math.max(1, 259 - cVal));

  for (let i = 0; i < data.length; i += 4) {
    let r = cFactor * (data[i]! - 128) + 128 + bOff;
    let g = cFactor * (data[i + 1]! - 128) + 128 + bOff;
    let b = cFactor * (data[i + 2]! - 128) + 128 + bOff;

    r = clampByte(r);
    g = clampByte(g);
    b = clampByte(b);

    if (edits.grayscale) {
      const lum = clampByte(0.2126 * r + 0.7152 * g + 0.0722 * b);
      r = lum;
      g = lum;
      b = lum;
    }

    if (edits.invert) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }

    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }

  return buf;
}

function estimateBorderPaperRgb(src: RgbaBuffer): [number, number, number] {
  const { data, width, height } = src;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  const stepX = Math.max(1, Math.floor(width / 40));
  const stepY = Math.max(1, Math.floor(height / 40));
  const addPx = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    rSum += data[idx]!;
    gSum += data[idx + 1]!;
    bSum += data[idx + 2]!;
    count++;
  };
  for (let x = 0; x < width; x += stepX) {
    addPx(x, 0);
    addPx(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    addPx(0, y);
    addPx(width - 1, y);
  }
  if (count === 0) return [255, 255, 255];
  return [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
}

/**
 * Fine arbitrary-angle rotation around image center (bilinear interpolation, same dimensions,
 * out-of-bounds corners filled with estimated border paper color).
 */
function rotateFineRgba(src: RgbaBuffer, angleDeg: number): RgbaBuffer {
  const clamped = Math.max(-45, Math.min(45, angleDeg));
  if (!Number.isFinite(clamped) || Math.abs(clamped) < 1e-3) return src;

  if (isWasmReady()) {
    const out = wasm_rotate_fine_rgba(
      new Uint8Array(src.data.buffer, src.data.byteOffset, src.data.byteLength),
      src.width,
      src.height,
      clamped,
    );
    return {
      data: new Uint8ClampedArray(out.buffer, out.byteOffset, out.byteLength),
      width: src.width,
      height: src.height,
    };
  }

  const { data: sData, width: w, height: h } = src;
  const out = new Uint8ClampedArray(w * h * 4);
  const rad = (clamped * Math.PI) / 180;
  const cosA = Math.cos(-rad);
  const sinA = Math.sin(-rad);
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  const [bgR, bgG, bgB] = estimateBorderPaperRgb(src);

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = cx + dx * cosA - dy * sinA;
      const sy = cy + dx * sinA + dy * cosA;
      const outIdx = (y * w + x) * 4;

      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) {
        out[outIdx] = bgR;
        out[outIdx + 1] = bgG;
        out[outIdx + 2] = bgB;
        out[outIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(w - 1, x0 + 1);
      const y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * w + x0) * 4;
      const i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4;
      const i11 = (y1 * w + x1) * 4;

      for (let ch = 0; ch < 4; ch++) {
        out[outIdx + ch] = clampByte(
          w00 * sData[i00 + ch]! +
            w10 * sData[i10 + ch]! +
            w01 * sData[i01 + ch]! +
            w11 * sData[i11 + ch]!,
        );
      }
    }
  }

  return { data: out, width: w, height: h };
}

/**
 * Estimate optimal brightness & contrast adjustments (in [-100, 100]) by stretching
 * the 2nd–98th luminance percentiles of faded or low-contrast figure scans.
 */
export function computeAutoContrastParams(rgba: RgbaBuffer): {
  brightness: number;
  contrast: number;
} {
  const hist = new Uint32Array(256);
  const { data, width, height } = rgba;
  const total = width * height;
  const step = Math.max(1, Math.floor(total / 60000));
  let sampled = 0;
  for (let p = 0; p < total; p += step) {
    const idx = p * 4;
    const lum = Math.round(0.2126 * data[idx]! + 0.7152 * data[idx + 1]! + 0.0722 * data[idx + 2]!);
    hist[lum < 0 ? 0 : lum > 255 ? 255 : lum]!++;
    sampled++;
  }
  if (sampled === 0) return { brightness: 0, contrast: 0 };

  // Scientific figures are mostly paper background with thin ink lines (~0.3%–2% of pixels):
  // use the 0.3rd percentile for dark ink floor and 98th percentile for paper white ceiling.
  const lowTarget = Math.max(1, sampled * 0.003);
  const highTarget = sampled * 0.98;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let b = 0; b < 256; b++) {
    acc += hist[b]!;
    if (acc >= lowTarget) {
      lo = b;
      break;
    }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b]!;
    if (acc >= highTarget) {
      hi = b;
      break;
    }
  }

  const span = Math.max(20, hi - lo);
  if (lo <= 25 && hi >= 235) {
    return { brightness: 0, contrast: 0 };
  }

  // Stretch [lo..hi] cleanly toward [10..248] without darkening white paper
  const desiredFactor = Math.min(2.6, Math.max(1.0, 238 / span));
  const cVal = (259 * 255 * (desiredFactor - 1)) / (259 + 255 * desiredFactor);
  const contrast = Math.max(-100, Math.min(85, Math.round(cVal / 2.55)));
  const mid = 0.5 * (lo + hi);
  const bOff = 1 - desiredFactor * (mid - 128);
  const brightness = Math.max(-35, Math.min(45, Math.round(bOff / 2.55)));
  return { brightness, contrast };
}

/**
 * Pure pixel-buffer implementation of non-destructive image edits
 * (usable in both browser canvas pipelines and headless Node tests).
 */
export function applyImageEditsToRgba(src: RgbaBuffer, edits: ImageEditState): RgbaBuffer {
  let current: RgbaBuffer = {
    data: new Uint8ClampedArray(src.data),
    width: src.width,
    height: src.height,
  };

  if (edits.perspectiveQuad) {
    current = warpPerspectiveQuad(current, edits.perspectiveQuad);
  }
  if (edits.cropRect && edits.cropRect.width > 0 && edits.cropRect.height > 0) {
    current = cropRgba(current, edits.cropRect);
  }
  if (edits.rotationDeg !== 0 || edits.flipH || edits.flipV) {
    current = rotateFlipRgba(current, edits.rotationDeg, edits.flipH, edits.flipV);
  }
  if (edits.fineRotationDeg && Math.abs(edits.fineRotationDeg) >= 0.05) {
    current = rotateFineRgba(current, edits.fineRotationDeg);
  }
  current = applyPixelToneAdjustments(current, edits);
  return current;
}

/**
 * Apply non-destructive edits (perspective pre-warp, crop, rotation, flip, brightness,
 * contrast, grayscale, invert) onto a freshly created `HTMLCanvasElement`.
 */
export function applyImageEditsToCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  edits: ImageEditState,
): { canvas: HTMLCanvasElement; imageData: ImageData } {
  const srcW =
    source instanceof HTMLCanvasElement
      ? source.width
      : source.naturalWidth || source.width;
  const srcH =
    source instanceof HTMLCanvasElement
      ? source.height
      : source.naturalHeight || source.height;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = Math.max(1, srcW);
  tempCanvas.height = Math.max(1, srcH);
  const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
  if (!tempCtx) throw new Error('Unable to acquire 2D canvas context');
  tempCtx.drawImage(source, 0, 0, tempCanvas.width, tempCanvas.height);
  const srcImg = tempCtx.getImageData(0, 0, tempCanvas.width, tempCanvas.height);

  const edited = applyImageEditsToRgba(
    { data: srcImg.data, width: srcImg.width, height: srcImg.height },
    edits,
  );

  const outCanvas = document.createElement('canvas');
  outCanvas.width = edited.width;
  outCanvas.height = edited.height;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) throw new Error('Unable to acquire output 2D canvas context');

  const outData = outCtx.createImageData(edited.width, edited.height);
  outData.data.set(edited.data);
  outCtx.putImageData(outData, 0, 0);

  return { canvas: outCanvas, imageData: outData };
}
