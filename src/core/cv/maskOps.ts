/**
 * Pure Uint8Array Binary Mask Operations (Zero XOR Overlap Holes)
 * Fixes WebPlotDigitizer's globalCompositeOperation="xor" overlap-hole defect.
 * Supports Box, Bresenham/Capsule Brush, Scanline Polygon Fill, Invert,
 * CIELAB Iterative BFS Magic Wand, and WPD-compatible RLE [start, len] serialization.
 */

import type { PixelPoint, RectPx } from '../../types/domain.ts';
import { rgbBytesToLabTuple } from './colorSpace.ts';

/** Create a zeroed binary mask Uint8Array(width * height) */
export function createMask(width: number, height: number): Uint8Array {
  const len = Math.max(0, Math.floor(width) * Math.floor(height));
  return new Uint8Array(len);
}

/** Deterministic union (erase=false) or subtract (erase=true) box fill */
export function applyBoxMask(
  mask: Uint8Array,
  width: number,
  height: number,
  rect: RectPx,
  erase = false,
): void {
  if (width <= 0 || height <= 0 || mask.length < width * height) return;
  const x0 = Math.max(0, Math.floor(Math.min(rect.x, rect.x + rect.width)));
  const x1 = Math.min(width, Math.ceil(Math.max(rect.x, rect.x + rect.width)));
  const y0 = Math.max(0, Math.floor(Math.min(rect.y, rect.y + rect.height)));
  const y1 = Math.min(height, Math.ceil(Math.max(rect.y, rect.y + rect.height)));
  const val = erase ? 0 : 1;

  for (let y = y0; y < y1; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) {
      mask[row + x] = val;
    }
  }
}

/** Deterministic union/subtract swept-disc capsule brush from `from` to `to` */
export function applyBrushMask(
  mask: Uint8Array,
  width: number,
  height: number,
  from: PixelPoint,
  to: PixelPoint,
  radiusPx: number,
  erase = false,
): void {
  if (width <= 0 || height <= 0 || mask.length < width * height) return;
  const r = Math.max(0.5, radiusPx);
  const r2 = r * r;
  const val = erase ? 0 : 1;

  const minX = Math.max(0, Math.floor(Math.min(from.px, to.px) - r));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(from.px, to.px) + r));
  const minY = Math.max(0, Math.floor(Math.min(from.py, to.py) - r));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(from.py, to.py) + r));

  const dx = to.px - from.px;
  const dy = to.py - from.py;
  const segLen2 = dx * dx + dy * dy;

  if (segLen2 < 1e-9) {
    // Single circular stamp
    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      const py = y + 0.5 - from.py;
      const py2 = py * py;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5 - from.px;
        if (px * px + py2 <= r2) {
          mask[row + x] = val;
        }
      }
    }
    return;
  }

  const invLen2 = 1 / segLen2;
  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    const cy = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const cx = x + 0.5;
      let t = ((cx - from.px) * dx + (cy - from.py) * dy) * invLen2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const projX = from.px + t * dx - cx;
      const projY = from.py + t * dy - cy;
      if (projX * projX + projY * projY <= r2) {
        mask[row + x] = val;
      }
    }
  }
}

/** Deterministic even-odd scanline polygon rasterizer (Lasso & Plot-Box clipping) */
export function applyPolygonMask(
  mask: Uint8Array,
  width: number,
  height: number,
  polygon: PixelPoint[],
  erase = false,
): void {
  const n = polygon.length;
  if (n < 3 || width <= 0 || height <= 0 || mask.length < width * height) return;

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const py = polygon[i]!.py;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(height - 1, Math.ceil(maxY));
  const val = erase ? 0 : 1;
  const nodes: number[] = [];

  for (let y = yStart; y <= yEnd; y++) {
    const scanY = y + 0.5;
    nodes.length = 0;

    let j = n - 1;
    for (let i = 0; i < n; i++) {
      const pi = polygon[i]!;
      const pj = polygon[j]!;
      if ((pi.py < scanY && pj.py >= scanY) || (pj.py < scanY && pi.py >= scanY)) {
        const denom = pj.py - pi.py;
        if (Math.abs(denom) > 1e-12) {
          nodes.push(pi.px + ((scanY - pi.py) / denom) * (pj.px - pi.px));
        }
      }
      j = i;
    }

    if (nodes.length < 2) continue;
    nodes.sort((a, b) => a - b);

    const row = y * width;
    for (let k = 0; k + 1 < nodes.length; k += 2) {
      const xLeft = Math.max(0, Math.ceil(nodes[k]! - 0.5));
      const xRight = Math.min(width - 1, Math.floor(nodes[k + 1]! - 0.5));
      for (let x = xLeft; x <= xRight; x++) {
        mask[row + x] = val;
      }
    }
  }
}

/** Invert every pixel of a binary mask in-place */
export function invertMask(mask: Uint8Array): void {
  for (let i = 0; i < mask.length; i++) {
    mask[i] = mask[i]! !== 0 ? 0 : 1;
  }
}

/**
 * Iterative BFS Magic Wand flood-fill in CIELAB Delta-E76 space (zero recursion stack overflow).
 * Modifies `mask` in-place and returns the number of newly affected pixels.
 */
export function magicWandMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
  seed: PixelPoint,
  toleranceDeltaE: number,
  mode: 'add' | 'subtract',
): number {
  const total = width * height;
  if (total === 0 || mask.length < total) return 0;

  const sx = Math.round(seed.px);
  const sy = Math.round(seed.py);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return 0;

  const seedIdx = sy * width + sx;
  const seedOff = seedIdx * 4;
  const [seedL, seedA, seedB] = rgbBytesToLabTuple(
    rgba[seedOff] ?? 255,
    rgba[seedOff + 1] ?? 255,
    rgba[seedOff + 2] ?? 255,
  );

  const tolSq = Math.max(0, toleranceDeltaE) * Math.max(0, toleranceDeltaE);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  visited[seedIdx] = 1;
  queue[tail++] = seedIdx;

  const targetVal = mode === 'add' ? 1 : 0;
  let affected = 0;

  while (head < tail) {
    const idx = queue[head++]!;
    if (mask[idx]! !== targetVal) {
      mask[idx] = targetVal;
      affected++;
    }

    const x = idx % width;
    const y = (idx - x) / width;

    // 4-connected neighbors prevent leaking diagonally across 1px curves
    if (x > 0) {
      const nIdx = idx - 1;
      if (visited[nIdx]! === 0) {
        visited[nIdx] = 1;
        const off = nIdx * 4;
        const [L, a, b] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
        const d2 = (L - seedL) ** 2 + (a - seedA) ** 2 + (b - seedB) ** 2;
        if (d2 <= tolSq) queue[tail++] = nIdx;
      }
    }
    if (x + 1 < width) {
      const nIdx = idx + 1;
      if (visited[nIdx]! === 0) {
        visited[nIdx] = 1;
        const off = nIdx * 4;
        const [L, a, b] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
        const d2 = (L - seedL) ** 2 + (a - seedA) ** 2 + (b - seedB) ** 2;
        if (d2 <= tolSq) queue[tail++] = nIdx;
      }
    }
    if (y > 0) {
      const nIdx = idx - width;
      if (visited[nIdx]! === 0) {
        visited[nIdx] = 1;
        const off = nIdx * 4;
        const [L, a, b] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
        const d2 = (L - seedL) ** 2 + (a - seedA) ** 2 + (b - seedB) ** 2;
        if (d2 <= tolSq) queue[tail++] = nIdx;
      }
    }
    if (y + 1 < height) {
      const nIdx = idx + width;
      if (visited[nIdx]! === 0) {
        visited[nIdx] = 1;
        const off = nIdx * 4;
        const [L, a, b] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
        const d2 = (L - seedL) ** 2 + (a - seedA) ** 2 + (b - seedB) ** 2;
        if (d2 <= tolSq) queue[tail++] = nIdx;
      }
    }
  }

  return affected;
}

/** WPD-compatible run-length encoder producing [startIndex, runLength] pairs */
export function encodeMaskRle(mask: Uint8Array): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  const n = mask.length;
  let i = 0;
  while (i < n) {
    if (mask[i]! !== 0) {
      const start = i;
      while (i < n && mask[i]! !== 0) i++;
      runs.push([start, i - start]);
    } else {
      i++;
    }
  }
  return runs;
}

/** WPD-compatible run-length decoder reconstructing Uint8Array(width * height) */
export function decodeMaskRle(
  rle: Array<[number, number]>,
  width: number,
  height: number,
): Uint8Array {
  const mask = createMask(width, height);
  const total = mask.length;
  for (let i = 0; i < rle.length; i++) {
    const pair = rle[i];
    if (!pair) continue;
    const start = Math.max(0, Math.floor(pair[0]));
    const len = Math.max(0, Math.floor(pair[1]));
    const end = Math.min(total, start + len);
    for (let k = start; k < end; k++) {
      mask[k] = 1;
    }
  }
  return mask;
}

/** Returns true if a mask is non-null and has at least one active pixel */
export function hasActiveMaskPixels(mask: Uint8Array | null | undefined): boolean {
  if (!mask) return false;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! !== 0) return true;
  }
  return false;
}

/** Expand or inset a convex/simple polygon outward/inward by marginPx around its centroid */
export function offsetPolygon(polygon: PixelPoint[], marginPx: number): PixelPoint[] {
  if (polygon.length < 3 || Math.abs(marginPx) < 1e-6) return polygon;
  let cx = 0;
  let cy = 0;
  for (const p of polygon) {
    cx += p.px;
    cy += p.py;
  }
  cx /= polygon.length;
  cy /= polygon.length;

  return polygon.map((p) => {
    const dx = p.px - cx;
    const dy = p.py - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) return p;
    const scale = Math.max(0, (dist + marginPx) / dist);
    return { px: cx + dx * scale, py: cy + dy * scale };
  });
}
