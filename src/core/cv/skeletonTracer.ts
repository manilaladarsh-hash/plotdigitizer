/**
 * Topological Skeletonization, Crossing-Curve Resolution, Dashed-Curve Bridging,
 * and Perceptual Dijkstra Guided Curve Tracing.
 *
 * - Zhang-Suen 2-subiteration thinning + L-corner medial pruning
 * - Merged junction graph collapsing H-split X-crossings into unified junction nodes
 * - Turning-angle + local linear/quadratic continuation matching across junctions
 * - Tangent-cone gap bridging for dashed and dotted curves
 * - 8-connected Dijkstra shortest-path ridge follower (`guidedTraceSync`)
 */

import type { PixelPoint, RgbColor } from '../../types/domain.ts';
import type { ExtractedCandidatePoint, GuidedTraceResult } from '../../types/worker.ts';
import { rgbBytesToLabInto, rgbToLab } from './colorSpace.ts';
import {
  getSyncedWasmEngine,
  isWasmReady,
  wasm_zhang_suen_thin,
} from '../../wasm/bridge.ts';

const DX8 = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const DY8 = [-1, -1, 0, 1, 1, 1, 0, -1] as const;
const _skelLabScratch = new Float64Array(3);

function zhangSuenThinCore(
  binary: Uint8Array,
  width: number,
  height: number,
): { out: Uint8Array; active: Int32Array; activeCount: number } {
  if (isWasmReady() && width >= 3 && height >= 3) {
    const out = wasm_zhang_suen_thin(binary, width, height);
    let activeCount = 0;
    for (let i = 0; i < out.length; i++) {
      if (out[i]! !== 0) activeCount++;
    }
    const active = new Int32Array(activeCount);
    let p = 0;
    for (let i = 0; i < out.length; i++) {
      if (out[i]! !== 0) active[p++] = i;
    }
    return { out, active, activeCount };
  }
  const out = new Uint8Array(binary);
  if (width < 3 || height < 3) {
    return { out, active: new Int32Array(0), activeCount: 0 };
  }

  // Collect active interior foreground pixels in row-major order (10x-50x faster on sparse curves!)
  let activeCount = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      if (out[row + x]! !== 0) activeCount++;
    }
  }
  if (activeCount === 0) {
    return { out, active: new Int32Array(0), activeCount: 0 };
  }

  const active = new Int32Array(activeCount);
  let pos = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (out[idx]! !== 0) active[pos++] = idx;
    }
  }

  const toRemove = new Int32Array(activeCount);
  let changed = true;
  let iter = 0;
  const maxIter = Math.max(width, height);

  while (changed && iter < maxIter && activeCount > 0) {
    changed = false;
    iter++;

    for (let step = 0; step < 2; step++) {
      let removeCount = 0;

      for (let i = 0; i < activeCount; i++) {
        const idx = active[i]!;
        const idxUp = idx - width;
        const idxDn = idx + width;

        // P2..P9 clockwise starting at North
        const p2 = out[idxUp]!;
        const p3 = out[idxUp + 1]!;
        const p4 = out[idx + 1]!;
        const p5 = out[idxDn + 1]!;
        const p6 = out[idxDn]!;
        const p7 = out[idxDn - 1]!;
        const p8 = out[idx - 1]!;
        const p9 = out[idxUp - 1]!;

        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;

        // Number of 0 -> 1 transitions in clockwise ring
        let A = 0;
        if (p2 === 0 && p3 === 1) A++;
        if (p3 === 0 && p4 === 1) A++;
        if (p4 === 0 && p5 === 1) A++;
        if (p5 === 0 && p6 === 1) A++;
        if (p6 === 0 && p7 === 1) A++;
        if (p7 === 0 && p8 === 1) A++;
        if (p8 === 0 && p9 === 1) A++;
        if (p9 === 0 && p2 === 1) A++;
        if (A !== 1) continue;

        if (step === 0) {
          if (p2 * p4 * p6 !== 0) continue;
          if (p4 * p6 * p8 !== 0) continue;
        } else {
          if (p2 * p4 * p8 !== 0) continue;
          if (p2 * p6 * p8 !== 0) continue;
        }

        toRemove[removeCount++] = idx;
      }

      if (removeCount > 0) {
        changed = true;
        for (let k = 0; k < removeCount; k++) {
          out[toRemove[k]!] = 0;
        }
        // Compact active list in-place (preserves exact row-major order!)
        let writeIdx = 0;
        for (let i = 0; i < activeCount; i++) {
          const idx = active[i]!;
          if (out[idx]! !== 0) active[writeIdx++] = idx;
        }
        activeCount = writeIdx;
      }
    }
  }

  // Prune redundant L-corner staircase pixels in exact row-major order without breaking 8-connectivity
  let finalCount = 0;
  for (let i = 0; i < activeCount; i++) {
    const idx = active[i]!;
    const idxUp = idx - width;
    const idxDn = idx + width;
    const n = out[idxUp]!;
    const ne = out[idxUp + 1]!;
    const e = out[idx + 1]!;
    const se = out[idxDn + 1]!;
    const s = out[idxDn]!;
    const sw = out[idxDn - 1]!;
    const w = out[idx - 1]!;
    const nw = out[idxUp - 1]!;

    const isCorner =
      (n && e && !s && !w && !sw) ||
      (e && s && !w && !n && !nw) ||
      (s && w && !n && !e && !ne) ||
      (w && n && !e && !s && !se);
    if (isCorner) {
      out[idx] = 0;
    } else {
      active[finalCount++] = idx;
    }
  }

  return { out, active, activeCount: finalCount };
}

/**
 * Zhang-Suen 2-subiteration topological thinning + L-corner 1-px medial pruning.
 * Input `binary` is modified on a fresh copy; returns thinned binary mask (0/1).
 */
export function zhangSuenThin(
  binary: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  return zhangSuenThinCore(binary, width, height).out;
}

interface SkeletonBranch {
  id: number;
  pixels: PixelPoint[]; // Ordered start -> end
  startJunction: number; // -1 if open endpoint
  endJunction: number; // -1 if open endpoint
}

function fitEndTangent(
  pts: PixelPoint[],
  atEnd: boolean,
  skipNearJunction = 0,
): { tx: number; ty: number } {
  const n = pts.length;
  if (n < 2) return { tx: 1, ty: 0 };

  const skip = Math.min(skipNearJunction, Math.max(0, n - 3));
  const span = Math.min(12, n - skip);
  if (span < 2) {
    const a = atEnd ? pts[n - 2]! : pts[1]!;
    const b = atEnd ? pts[n - 1]! : pts[0]!;
    const dx = b.px - a.px;
    const dy = b.py - a.py;
    const len = Math.hypot(dx, dy) || 1;
    return { tx: dx / len, ty: dy / len };
  }

  // Fit weighted direction pointing OUTWARD from the branch at the chosen end
  const startIdx = atEnd ? n - 1 - skip : skip;
  const dir = atEnd ? -1 : 1;

  // Use linear least squares of (px(s), py(s)) vs parameter s = 0..span-1 moving inward
  let sumS = 0;
  let sumS2 = 0;
  let sumX = 0;
  let sumY = 0;
  let sumSX = 0;
  let sumSY = 0;

  for (let k = 0; k < span; k++) {
    const p = pts[startIdx + dir * k]!;
    sumS += k;
    sumS2 += k * k;
    sumX += p.px;
    sumY += p.py;
    sumSX += k * p.px;
    sumSY += k * p.py;
  }

  const denom = span * sumS2 - sumS * sumS;
  if (Math.abs(denom) < 1e-9) {
    return { tx: 1, ty: 0 };
  }

  // Derivative with respect to s points INWARD; negate to point OUTWARD from endpoint
  const dxs = (span * sumSX - sumS * sumX) / denom;
  const dys = (span * sumSY - sumS * sumY) / denom;
  const tx = -dxs;
  const ty = -dys;
  const len = Math.hypot(tx, ty);
  if (len < 1e-9) return { tx: 1, ty: 0 };
  return { tx: tx / len, ty: ty / len };
}

function polylineArcLength(pts: PixelPoint[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    len += Math.hypot(b.px - a.px, b.py - a.py);
  }
  return len;
}

function resamplePolyline(pts: PixelPoint[], stepPx: number): PixelPoint[] {
  if (pts.length <= 1) return pts.slice();
  const step = Math.max(1, stepPx);
  const out: PixelPoint[] = [pts[0]!];
  let accum = 0;

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const curr = pts[i]!;
    const segLen = Math.hypot(curr.px - prev.px, curr.py - prev.py);
    if (segLen < 1e-6) continue;

    let distUsed = 0;
    while (accum + (segLen - distUsed) >= step) {
      const remain = step - accum;
      const t = (distUsed + remain) / segLen;
      out.push({
        px: prev.px + t * (curr.px - prev.px),
        py: prev.py + t * (curr.py - prev.py),
      });
      distUsed += remain;
      accum = 0;
    }
    accum += segLen - distUsed;
  }

  const last = pts[pts.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.px - tail.px, last.py - tail.py) > step * 0.25) {
    out.push(last);
  }
  return out;
}

function smoothPolyline(pts: PixelPoint[], windowSize: number): PixelPoint[] {
  const w = Math.floor(windowSize);
  if (w <= 1 || pts.length <= 2) return pts;
  const half = Math.floor(w / 2);
  const out: PixelPoint[] = new Array(pts.length);
  out[0] = pts[0]!;
  out[pts.length - 1] = pts[pts.length - 1]!;

  for (let i = 1; i < pts.length - 1; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(pts.length - 1, i + half);
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (let k = lo; k <= hi; k++) {
      sx += pts[k]!.px;
      sy += pts[k]!.py;
      count++;
    }
    out[i] = { px: sx / count, py: sy / count };
  }
  return out;
}

function refineNormalCenterline(
  pts: PixelPoint[],
  weights: Float32Array | Uint8Array,
  width: number,
  height: number,
  halfWidthPx = 4,
): PixelPoint[] {
  if (pts.length < 2) return pts;
  const out: PixelPoint[] = new Array(pts.length);

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const pPrev = pts[Math.max(0, i - 2)]!;
    const pNext = pts[Math.min(pts.length - 1, i + 2)]!;
    const tx = pNext.px - pPrev.px;
    const ty = pNext.py - pPrev.py;
    const tLen = Math.hypot(tx, ty);
    if (tLen < 1e-6) {
      out[i] = p;
      continue;
    }
    const nx = -ty / tLen;
    const ny = tx / tLen;

    let sumW = 0;
    let sumOff = 0;
    // Scan contiguous ink band around center along normal (stop at 0 to avoid pulling onto nearby curves)
    for (const sign of [-1, 1]) {
      for (let s = 1; s <= halfWidthPx * 2; s++) {
        const off = sign * s * 0.5;
        const ix = Math.floor(p.px + off * nx);
        const iy = Math.floor(p.py + off * ny);
        if (ix < 0 || ix >= width || iy < 0 || iy >= height) break;
        const w = weights[iy * width + ix]!;
        if (w <= 0.05) break;
        sumW += w;
        sumOff += off * w;
      }
    }
    const cix = Math.floor(p.px);
    const ciy = Math.floor(p.py);
    if (cix >= 0 && cix < width && ciy >= 0 && ciy < height) {
      sumW += weights[ciy * width + cix]!;
    }

    if (sumW > 0) {
      const shift = Math.max(-halfWidthPx, Math.min(halfWidthPx, sumOff / sumW));
      out[i] = { px: p.px + shift * nx, py: p.py + shift * ny };
    } else {
      out[i] = p;
    }
  }
  return out;
}

export interface SkeletonTraceOptions {
  stepPx: number;
  maxDashGapPx: number;
  smoothWindow: number;
  seedPoint?: PixelPoint;
  weights?: Float32Array;
  /** Optional tight foreground ROI to skip scanning empty rows/cols */
  roi?: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface SkeletonTraceResult {
  trajectories: PixelPoint[][];
  points: ExtractedCandidatePoint[];
}

/**
 * Fill tiny enclosed hollow-marker holes (e.g. ○, □, △ sitting on a curve) in a fresh working copy
 * of `binaryMask` prior to Zhang-Suen thinning so hollow markers collapse cleanly onto a single
 * smooth centerline without generating semicircular ring micro-loops or spurious branch splits.
 * Large closed loops (hysteresis loops, polar curves) are strictly preserved untouched.
 */
function fillSmallHollowMarkerHoles(
  binaryMask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (binaryMask[row + x]! !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxX - minX < 4 || maxY - minY < 4) {
    return binaryMask;
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const lw = bw + 2;
  const lh = bh + 2;
  const localN = lw * lh;
  const state = new Uint8Array(localN); // 0 = bg, 1 = fg, 2 = exterior bg, 3 = visited hole

  for (let y = minY; y <= maxY; y++) {
    const gRow = y * width;
    const lRow = (y - minY + 1) * lw + 1;
    for (let x = minX; x <= maxX; x++) {
      if (binaryMask[gRow + x]! !== 0) {
        state[lRow + (x - minX)] = 1;
      }
    }
  }

  // 4-connected exterior BFS flood-fill from padded border (0, 0)
  const queue = new Int32Array(localN);
  let head = 0;
  let tail = 0;
  state[0] = 2;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % lw;
    const cy = (cur - cx) / lw;
    if (cx > 0 && state[cur - 1] === 0) {
      state[cur - 1] = 2;
      queue[tail++] = cur - 1;
    }
    if (cx + 1 < lw && state[cur + 1] === 0) {
      state[cur + 1] = 2;
      queue[tail++] = cur + 1;
    }
    if (cy > 0 && state[cur - lw] === 0) {
      state[cur - lw] = 2;
      queue[tail++] = cur - lw;
    }
    if (cy + 1 < lh && state[cur + lw] === 0) {
      state[cur + lw] = 2;
      queue[tail++] = cur + lw;
    }
  }

  // Inspect remaining unvisited (state === 0) enclosed 4-connected holes
  let out: Uint8Array | null = null;
  for (let ly = 1; ly < lh - 1; ly++) {
    const lRow = ly * lw;
    for (let lx = 1; lx < lw - 1; lx++) {
      const start = lRow + lx;
      if (state[start] !== 0) continue;

      let hHead = 0;
      let hTail = 0;
      state[start] = 3;
      queue[hTail++] = start;

      let hMinX = lx;
      let hMaxX = lx;
      let hMinY = ly;
      let hMaxY = ly;
      let bEdges = 0;

      while (hHead < hTail) {
        const cur = queue[hHead++]!;
        const cx = cur % lw;
        const cy = (cur - cx) / lw;
        if (cx < hMinX) hMinX = cx;
        if (cx > hMaxX) hMaxX = cx;
        if (cy < hMinY) hMinY = cy;
        if (cy > hMaxY) hMaxY = cy;

        if (state[cur - 1] === 1) bEdges++;
        else if (state[cur - 1] === 0) {
          state[cur - 1] = 3;
          queue[hTail++] = cur - 1;
        }
        if (state[cur + 1] === 1) bEdges++;
        else if (state[cur + 1] === 0) {
          state[cur + 1] = 3;
          queue[hTail++] = cur + 1;
        }
        if (state[cur - lw] === 1) bEdges++;
        else if (state[cur - lw] === 0) {
          state[cur - lw] = 3;
          queue[hTail++] = cur - lw;
        }
        if (state[cur + lw] === 1) bEdges++;
        else if (state[cur + lw] === 0) {
          state[cur + lw] = 3;
          queue[hTail++] = cur + lw;
        }
      }

      const holeArea = hTail;
      const hw = hMaxX - hMinX + 1;
      const hh = hMaxY - hMinY + 1;
      const aspect = Math.max(hw, hh) / Math.max(1, Math.min(hw, hh));
      const perim = Math.max(1, bEdges * (Math.PI / 4));
      const circ = Math.min(1, (4 * Math.PI * holeArea) / (perim * perim));

      if (holeArea >= 2 && holeArea <= 260 && hw <= 24 && hh <= 24 && aspect <= 2.3 && circ >= 0.3) {
        if (!out) out = new Uint8Array(binaryMask);
        for (let k = 0; k < hTail; k++) {
          const idx = queue[k]!;
          const cx = idx % lw;
          const cy = (idx - cx) / lw;
          const gx = minX + cx - 1;
          const gy = minY + cy - 1;
          out[gy * width + gx] = 1;
        }
      }
    }
  }

  return out ?? binaryMask;
}

/**
 * Remove sharp > 125 deg U-turn reversals inside an open (non-closed) trajectory caused by
 * residual marker-rim spurs or skeleton hairpins, keeping the longer clean continuous section.
 */
function pruneSharpUTurns(traj: PixelPoint[]): PixelPoint[] {
  if (traj.length < 10) return traj;

  // Preserve genuine large closed loops (hysteresis / polar contours)
  const arcLen = polylineArcLength(traj);
  const endGap = Math.hypot(
    traj[0]!.px - traj[traj.length - 1]!.px,
    traj[0]!.py - traj[traj.length - 1]!.py,
  );
  if (arcLen >= 90 && endGap <= Math.max(18, arcLen * 0.16)) {
    return traj;
  }

  // cos(125 deg) ~= -0.5736
  const maxReverseDot = Math.cos((125 * Math.PI) / 180);
  let cur = traj;

  for (let pass = 0; pass < 3; pass++) {
    const n = cur.length;
    if (n < 10) break;
    const stride = Math.min(5, Math.max(3, Math.floor(n / 10)));
    let worstIdx = -1;
    let worstDot = maxReverseDot;

    for (let i = stride; i < n - stride; i++) {
      const a = cur[i - stride]!;
      const b = cur[i]!;
      const c = cur[i + stride]!;
      const v1x = b.px - a.px;
      const v1y = b.py - a.py;
      const v2x = c.px - b.px;
      const v2y = c.py - b.py;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 2.5 || l2 < 2.5) continue;
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (dot < worstDot) {
        worstDot = dot;
        worstIdx = i;
      }
    }

    if (worstIdx === -1) break;
    const leftSeg = cur.slice(0, worstIdx + 1);
    const rightSeg = cur.slice(worstIdx);
    cur = polylineArcLength(leftSeg) >= polylineArcLength(rightSeg) ? leftSeg : rightSeg;
  }

  return cur;
}

/**
 * Trace continuous curves through crossings and dashed gaps from a binary foreground mask.
 */
export function traceSkeletonCurves(
  binaryMask: Uint8Array,
  width: number,
  height: number,
  options: SkeletonTraceOptions,
): SkeletonTraceResult {
  // Determine tight foreground bounding box so thinning & graph tracing never allocate/scan empty borders
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  if (options.roi && options.roi.maxX >= options.roi.minX && options.roi.maxY >= options.roi.minY) {
    minX = Math.max(0, options.roi.minX);
    maxX = Math.min(width - 1, options.roi.maxX);
    minY = Math.max(0, options.roi.minY);
    maxY = Math.min(height - 1, options.roi.maxY);
  } else {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (binaryMask[row + x]! !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { trajectories: [], points: [] };
  }

  // Crop strictly with 1-px border (clamped to [0..width-1] x [0..height-1] to preserve exact border semantics!)
  const cropX0 = Math.max(0, minX - 1);
  const cropX1 = Math.min(width - 1, maxX + 1);
  const cropY0 = Math.max(0, minY - 1);
  const cropY1 = Math.min(height - 1, maxY + 1);
  const cw = cropX1 - cropX0 + 1;
  const ch = cropY1 - cropY0 + 1;
  const cTotal = cw * ch;

  const localMask = new Uint8Array(cTotal);
  for (let y = minY; y <= maxY; y++) {
    const srcOff = y * width + minX;
    const dstOff = (y - cropY0) * cw + (minX - cropX0);
    localMask.set(binaryMask.subarray(srcOff, srcOff + (maxX - minX + 1)), dstOff);
  }

  const filledMask = fillSmallHollowMarkerHoles(localMask, cw, ch);
  const { out: skel, active: fgPixels, activeCount: fgCount } = zhangSuenThinCore(
    filledMask,
    cw,
    ch,
  );

  if (fgCount === 0) {
    return { trajectories: [], points: [] };
  }

  // Step 1: Compute 8-neighbor degree of every skeleton pixel (active list only!)
  const degree = new Uint8Array(cTotal);
  for (let i = 0; i < fgCount; i++) {
    const idx = fgPixels[i]!;
    const idxUp = idx - cw;
    const idxDn = idx + cw;
    degree[idx] =
      skel[idxUp]! +
      skel[idxUp + 1]! +
      skel[idx + 1]! +
      skel[idxDn + 1]! +
      skel[idxDn]! +
      skel[idxDn - 1]! +
      skel[idx - 1]! +
      skel[idxUp - 1]!;
  }

  // Step 2: Cluster adjacent degree>=3 pixels AND short H-split bridges (<= 8px) into unified junction nodes
  const junctionId = new Int32Array(cTotal);
  junctionId.fill(-1);
  const rawJunctionPixels: number[][] = [];
  const queue = new Int32Array(Math.max(16, fgCount));

  for (let fi = 0; fi < fgCount; fi++) {
    const idx = fgPixels[fi]!;
    if (degree[idx]! < 3 || junctionId[idx]! !== -1) continue;
    const jId = rawJunctionPixels.length;
    const cluster: number[] = [];
    let head = 0;
    let tail = 0;
    junctionId[idx] = jId;
    queue[tail++] = idx;

    while (head < tail) {
      const cur = queue[head++]!;
      cluster.push(cur);
      const cx = cur % cw;
      const cy = (cur - cx) / cw;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX8[k]!;
        const ny = cy + DY8[k]!;
        if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
        const nIdx = ny * cw + nx;
        if (degree[nIdx]! >= 3 && junctionId[nIdx]! === -1) {
          junctionId[nIdx] = jId;
          queue[tail++] = nIdx;
        }
      }
    }
    rawJunctionPixels.push(cluster);
  }

  // Also absorb short degree-2 bridges (<= 9 px) connecting two distinct junction clusters
  // (This collapses Zhang-Suen's classic H-split X-junction artifact into a single 4-way junction!)
  const parent = new Int32Array(rawJunctionPixels.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const findRoot = (i: number): number => {
    let r = i;
    while (parent[r]! !== r) r = parent[r]!;
    let c = i;
    while (parent[c]! !== r) {
      const nxt = parent[c]!;
      parent[c] = r;
      c = nxt;
    }
    return r;
  };
  const unionRoot = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const bridgeVisited = new Uint8Array(cTotal);
  const absorbedBridgePixels: Array<{ jA: number; jB: number; path: number[] }> = [];

  for (let j = 0; j < rawJunctionPixels.length; j++) {
    for (const jPix of rawJunctionPixels[j]!) {
      const jx = jPix % cw;
      const jy = (jPix - jx) / cw;
      for (let k = 0; k < 8; k++) {
        const nx = jx + DX8[k]!;
        const ny = jy + DY8[k]!;
        if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
        const startIdx = ny * cw + nx;
        if (skel[startIdx]! === 0 || junctionId[startIdx]! !== -1 || bridgeVisited[startIdx]! !== 0) {
          continue;
        }

        // Walk up to 9 pixels to see if this immediately hits another junction
        const path: number[] = [startIdx];
        let prev = jPix;
        let cur = startIdx;
        let hitJ = -1;

        for (let step = 0; step < 9; step++) {
          const cx = cur % cw;
          const cy = (cur - cx) / cw;
          let nextPix = -1;
          for (let d = 0; d < 8; d++) {
            const tx = cx + DX8[d]!;
            const ty = cy + DY8[d]!;
            if (tx < 0 || tx >= cw || ty < 0 || ty >= ch) continue;
            const nIdx = ty * cw + tx;
            if (nIdx === prev || skel[nIdx]! === 0) continue;
            if (junctionId[nIdx]! !== -1) {
              if (junctionId[nIdx]! !== j || path.length >= 2) {
                hitJ = junctionId[nIdx]!;
                break;
              }
            } else {
              nextPix = nIdx;
            }
          }
          if (hitJ !== -1 || nextPix === -1) break;
          path.push(nextPix);
          prev = cur;
          cur = nextPix;
        }

        if (hitJ !== -1 && path.length <= 9) {
          for (const p of path) bridgeVisited[p] = 1;
          absorbedBridgePixels.push({ jA: j, jB: hitJ, path });
          unionRoot(j, hitJ);
        }
      }
    }
  }

  // Re-index unified junction IDs and compute junction centers (in global coordinates)
  const rootToUnified = new Map<number, number>();
  const junctionCenters: PixelPoint[] = [];
  const junctionPixelSets: number[][] = [];

  for (let j = 0; j < rawJunctionPixels.length; j++) {
    const r = findRoot(j);
    let uid = rootToUnified.get(r);
    if (uid === undefined) {
      uid = junctionPixelSets.length;
      rootToUnified.set(r, uid);
      junctionPixelSets.push([]);
    }
    for (const p of rawJunctionPixels[j]!) {
      junctionId[p] = uid;
      junctionPixelSets[uid]!.push(p);
    }
  }
  for (const br of absorbedBridgePixels) {
    const uid = rootToUnified.get(findRoot(br.jA))!;
    for (const p of br.path) {
      junctionId[p] = uid;
      junctionPixelSets[uid]!.push(p);
    }
  }
  for (const pixList of junctionPixelSets) {
    let sx = 0;
    let sy = 0;
    for (const p of pixList) {
      const px = p % cw;
      const py = (p - px) / cw;
      sx += cropX0 + px + 0.5;
      sy += cropY0 + py + 0.5;
    }
    junctionCenters.push({
      px: sx / Math.max(1, pixList.length),
      py: sy / Math.max(1, pixList.length),
    });
  }

  // Step 3: Extract all maximal non-junction branches (chains of pixels)
  const visitedEdge = new Uint8Array(cTotal);
  const branches: SkeletonBranch[] = [];

  const traceBranchFrom = (
    firstIdx: number,
    startJ: number,
    fromPixel: number,
  ): void => {
    const chainIdx: number[] = [firstIdx];
    visitedEdge[firstIdx] = 1;

    let prev = fromPixel;
    let cur = firstIdx;
    let endJ = -1;

    while (true) {
      const cx = cur % cw;
      const cy = (cur - cx) / cw;
      let nextCandidate = -1;
      let hitJunction = -1;

      for (let k = 0; k < 8; k++) {
        const nx = cx + DX8[k]!;
        const ny = cy + DY8[k]!;
        if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
        const nIdx = ny * cw + nx;
        if (nIdx === prev || skel[nIdx]! === 0) continue;

        const nj = junctionId[nIdx]!;
        if (nj !== -1) {
          if (!(nj === startJ && chainIdx.length <= 2)) {
            hitJunction = nj;
          }
          continue;
        }
        if (visitedEdge[nIdx]! === 0) {
          // Prefer 4-connected over diagonal for cleaner ordering
          if (nextCandidate === -1 || k % 2 === 0) {
            nextCandidate = nIdx;
          }
        }
      }

      if (nextCandidate !== -1) {
        visitedEdge[nextCandidate] = 1;
        chainIdx.push(nextCandidate);
        prev = cur;
        cur = nextCandidate;
      } else {
        if (hitJunction !== -1) endJ = hitJunction;
        break;
      }
    }

    const pixels: PixelPoint[] = [];
    if (startJ !== -1) pixels.push(junctionCenters[startJ]!);
    for (const idx of chainIdx) {
      const x = idx % cw;
      const y = (idx - x) / cw;
      pixels.push({ px: cropX0 + x + 0.5, py: cropY0 + y + 0.5 });
    }
    if (endJ !== -1) pixels.push(junctionCenters[endJ]!);

    // Prune tiny spur twigs attached to junctions (< 5 px)
    if (pixels.length < 5 && (startJ !== -1 || endJ !== -1)) return;
    if (pixels.length < 2) return;

    branches.push({
      id: branches.length,
      pixels,
      startJunction: startJ,
      endJunction: endJ,
    });
  };

  // Start branches from junction boundaries
  for (let j = 0; j < junctionPixelSets.length; j++) {
    for (const jPix of junctionPixelSets[j]!) {
      const jx = jPix % cw;
      const jy = (jPix - jx) / cw;
      for (let k = 0; k < 8; k++) {
        const nx = jx + DX8[k]!;
        const ny = jy + DY8[k]!;
        if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
        const nIdx = ny * cw + nx;
        if (skel[nIdx]! !== 0 && junctionId[nIdx]! === -1 && visitedEdge[nIdx]! === 0) {
          traceBranchFrom(nIdx, j, jPix);
        }
      }
    }
  }

  // Start open branches from degree-1 endpoints
  for (let fi = 0; fi < fgCount; fi++) {
    const idx = fgPixels[fi]!;
    if (junctionId[idx]! !== -1 || visitedEdge[idx]! !== 0 || degree[idx]! !== 1) continue;
    traceBranchFrom(idx, -1, -1);
  }

  // Remaining closed loops (all pixels degree 2)
  for (let fi = 0; fi < fgCount; fi++) {
    const idx = fgPixels[fi]!;
    if (junctionId[idx]! !== -1 || visitedEdge[idx]! !== 0) continue;
    traceBranchFrom(idx, -1, -1);
  }

  if (branches.length === 0) {
    return { trajectories: [], points: [] };
  }

  // Collapse tiny micro-loops (< 40px self-loops / isolated tiny rings) and tiny parallel
  // double-edge ring cycles (< 45px combined perimeter between the same two junctions)
  const droppedBranch = new Uint8Array(branches.length);
  const pairEdgeMap = new Map<string, number[]>();

  for (let i = 0; i < branches.length; i++) {
    const br = branches[i]!;
    const arc = polylineArcLength(br.pixels);
    // Tiny self-loop on a junction
    if (br.startJunction !== -1 && br.startJunction === br.endJunction && arc < 40) {
      droppedBranch[i] = 1;
      continue;
    }
    // Tiny isolated closed ring (e.g. detached hollow marker rim)
    if (br.startJunction === -1 && br.endJunction === -1 && arc < 40 && br.pixels.length >= 4) {
      const first = br.pixels[0]!;
      const last = br.pixels[br.pixels.length - 1]!;
      if (Math.hypot(first.px - last.px, first.py - last.py) <= 3.5) {
        droppedBranch[i] = 1;
        continue;
      }
    }
    if (br.startJunction !== -1 && br.endJunction !== -1 && br.startJunction !== br.endJunction) {
      const a = Math.min(br.startJunction, br.endJunction);
      const b = Math.max(br.startJunction, br.endJunction);
      const key = `${a}_${b}`;
      const list = pairEdgeMap.get(key);
      if (list) list.push(i);
      else pairEdgeMap.set(key, [i]);
    }
  }

  // Collapse small parallel cycle pairs (upper + lower arc of a hollow circle) into 1 chord
  for (const edgeIds of pairEdgeMap.values()) {
    if (edgeIds.length !== 2) continue;
    const b0 = branches[edgeIds[0]!]!;
    const b1 = branches[edgeIds[1]!]!;
    const perim = polylineArcLength(b0.pixels) + polylineArcLength(b1.pixels);
    if (perim < 48) {
      // Replace b0 with clean direct chord between the two junction centers and drop b1
      const pStart = junctionCenters[b0.startJunction]!;
      const pEnd = junctionCenters[b0.endJunction]!;
      const mid: PixelPoint = {
        px: 0.5 * (pStart.px + pEnd.px),
        py: 0.5 * (pStart.py + pEnd.py),
      };
      b0.pixels = [pStart, mid, pEnd];
      droppedBranch[edgeIds[1]!] = 1;
    }
  }

  const activeBranches: SkeletonBranch[] = [];
  for (let i = 0; i < branches.length; i++) {
    if (droppedBranch[i] !== 0) continue;
    const br = branches[i]!;
    activeBranches.push({ ...br, id: activeBranches.length });
  }
  branches.length = 0;
  for (const br of activeBranches) branches.push(br);

  if (branches.length === 0) {
    return { trajectories: [], points: [] };
  }

  // Step 4: Junction Turning-Angle Curvature Continuity Resolver
  // Represent each branch end as port = 2*branchId + (0 for start, 1 for end)
  const portPair = new Int32Array(branches.length * 2);
  portPair.fill(-1);

  interface IncidentPort {
    branchId: number;
    atEnd: boolean;
    port: number;
    tx: number;
    ty: number; // Outward unit tangent pointing INTO the junction
  }

  const junctionIncident: IncidentPort[][] = junctionCenters.map(() => []);
  for (const br of branches) {
    if (br.startJunction !== -1) {
      const t = fitEndTangent(br.pixels, false, 2);
      junctionIncident[br.startJunction]!.push({
        branchId: br.id,
        atEnd: false,
        port: br.id * 2,
        tx: t.tx,
        ty: t.ty,
      });
    }
    if (br.endJunction !== -1) {
      const t = fitEndTangent(br.pixels, true, 2);
      junctionIncident[br.endJunction]!.push({
        branchId: br.id,
        atEnd: true,
        port: br.id * 2 + 1,
        tx: t.tx,
        ty: t.ty,
      });
    }
  }

  // Minimum turning-angle matching at every junction (cos(65 deg) ~ 0.4226)
  const minStraightDot = Math.cos((65 * Math.PI) / 180);
  for (const inc of junctionIncident) {
    if (inc.length < 2) continue;

    interface PairCandidate {
      i: number;
      j: number;
      cost: number;
    }
    const cands: PairCandidate[] = [];
    for (let i = 0; i < inc.length; i++) {
      for (let j = i + 1; j < inc.length; j++) {
        const a = inc[i]!;
        const b = inc[j]!;
        if (a.branchId === b.branchId) continue;
        // Both tangents point INTO the junction, so a straight-through continuation has dot(a, -b) = +1
        const alignment = -(a.tx * b.tx + a.ty * b.ty);
        if (alignment < minStraightDot) continue;
        cands.push({ i, j, cost: 1 - alignment });
      }
    }

    cands.sort((x, y) => x.cost - y.cost);
    const used = new Uint8Array(inc.length);
    for (const c of cands) {
      if (used[c.i]! !== 0 || used[c.j]! !== 0) continue;
      used[c.i] = 1;
      used[c.j] = 1;
      const pA = inc[c.i]!.port;
      const pB = inc[c.j]!.port;
      portPair[pA] = pB;
      portPair[pB] = pA;
    }
  }

  // Assemble stitched trajectories across resolved junctions
  const branchUsed = new Uint8Array(branches.length);
  let trajectories: PixelPoint[][] = [];

  const appendBranch = (
    target: PixelPoint[],
    br: SkeletonBranch,
    reversed: boolean,
  ): void => {
    const pts = reversed ? br.pixels.slice().reverse() : br.pixels;
    if (target.length === 0) {
      target.push(...pts);
    } else {
      const last = target[target.length - 1]!;
      const first = pts[0]!;
      const skipFirst = Math.hypot(last.px - first.px, last.py - first.py) < 1.5 ? 1 : 0;
      for (let k = skipFirst; k < pts.length; k++) {
        target.push(pts[k]!);
      }
    }
  };

  // Walk from unpaired ports first (open trajectories)
  for (let bIdx = 0; bIdx < branches.length; bIdx++) {
    if (branchUsed[bIdx]! !== 0) continue;
    const startPort = bIdx * 2;
    const endPort = bIdx * 2 + 1;
    if (portPair[startPort]! !== -1 && portPair[endPort]! !== -1) continue;

    // Start from whichever port is open
    const startAtEnd = portPair[startPort]! !== -1;
    const traj: PixelPoint[] = [];
    let curBranch = bIdx;
    let enterAtEnd = startAtEnd;

    while (curBranch !== -1 && branchUsed[curBranch]! === 0) {
      branchUsed[curBranch] = 1;
      const br = branches[curBranch]!;
      appendBranch(traj, br, enterAtEnd);

      const exitPort = enterAtEnd ? curBranch * 2 : curBranch * 2 + 1;
      const nextPort = portPair[exitPort]!;
      if (nextPort === -1) break;

      curBranch = nextPort >> 1;
      enterAtEnd = (nextPort & 1) === 1;
    }

    if (traj.length >= 2) trajectories.push(traj);
  }

  // Remaining closed loops through junctions
  for (let bIdx = 0; bIdx < branches.length; bIdx++) {
    if (branchUsed[bIdx]! !== 0) continue;
    const traj: PixelPoint[] = [];
    let curBranch: number = bIdx;
    let enterAtEnd: boolean = false;
    while (curBranch !== -1 && branchUsed[curBranch]! === 0) {
      branchUsed[curBranch] = 1;
      appendBranch(traj, branches[curBranch]!, enterAtEnd);
      const exitPort: number = enterAtEnd ? curBranch * 2 : curBranch * 2 + 1;
      const nextPort: number = portPair[exitPort]!;
      if (nextPort === -1) break;
      curBranch = nextPort >> 1;
      enterAtEnd = (nextPort & 1) === 1;
    }
    if (traj.length >= 2) trajectories.push(traj);
  }

  // Step 5: Tangent-Cone Gap Bridging for Dashed / Dotted Curves
  const maxGap = Math.max(0, options.maxDashGapPx);
  if (maxGap > 2 && trajectories.length > 1) {
    const cosCone = Math.cos((38 * Math.PI) / 180);
    const cosDir = Math.cos((48 * Math.PI) / 180);

    let bridged = true;
    while (bridged && trajectories.length > 1) {
      bridged = false;
      let bestCost = Infinity;
      let bestA = -1;
      let bestB = -1;
      let bestEndA = true;
      let bestEndB = false;

      for (let i = 0; i < trajectories.length; i++) {
        const tA = trajectories[i]!;
        if (tA.length < 2) continue;
        for (let j = i + 1; j < trajectories.length; j++) {
          const tB = trajectories[j]!;
          if (tB.length < 2) continue;

          for (const endA of [false, true]) {
            const pA = endA ? tA[tA.length - 1]! : tA[0]!;
            const tanA = fitEndTangent(tA, endA, 0);

            for (const endB of [false, true]) {
              const pB = endB ? tB[tB.length - 1]! : tB[0]!;
              const dx = pB.px - pA.px;
              const dy = pB.py - pA.py;
              const dist = Math.hypot(dx, dy);
              if (dist < 1 || dist > maxGap) continue;

              const ux = dx / dist;
              const uy = dy / dist;
              const dotA = tanA.tx * ux + tanA.ty * uy;
              if (dotA < cosCone) continue;

              const tanB = fitEndTangent(tB, endB, 0);
              const dotB = tanB.tx * -ux + tanB.ty * -uy;
              if (dotB < cosCone) continue;

              const mutual = -(tanA.tx * tanB.tx + tanA.ty * tanB.ty);
              if (mutual < cosDir) continue;

              const cost = dist * (1 + 2.5 * (2 - dotA - dotB));
              if (cost < bestCost) {
                bestCost = cost;
                bestA = i;
                bestB = j;
                bestEndA = endA;
                bestEndB = endB;
              }
            }
          }
        }
      }

      if (bestA !== -1 && bestB !== -1) {
        const a = bestEndA ? trajectories[bestA]! : trajectories[bestA]!.slice().reverse();
        const b = bestEndB ? trajectories[bestB]!.slice().reverse() : trajectories[bestB]!;
        const merged = a.concat(b);
        trajectories[bestA] = merged;
        trajectories.splice(bestB, 1);
        bridged = true;
      }
    }
  }

  // Prune sharp > 125 deg U-turn reversals and orient each trajectory consistently left-to-right
  trajectories = trajectories
    .map((traj) => pruneSharpUTurns(traj))
    .filter((traj) => traj.length >= 2)
    .map((traj) => {
      if (traj.length >= 2 && traj[0]!.px > traj[traj.length - 1]!.px) {
        return traj.slice().reverse();
      }
      return traj;
    });

  // Refine along normal centerline and smooth
  const weightField = options.weights ?? binaryMask;
  const refined = trajectories
    .filter((t) => t.length >= 2)
    .map((t) => {
      const r = refineNormalCenterline(t, weightField, width, height, 4);
      return options.smoothWindow > 1 ? smoothPolyline(r, options.smoothWindow) : r;
    });

  // If seedPoint is provided, pick the single continuous trajectory closest to seedPoint;
  // otherwise sort by descending arc length, filter tiny isolated legend-swatch stubs and
  // redundant micro-branches shadowed by a dominant curve, and order disjoint XY fragments left-to-right.
  let selected = refined;
  if (options.seedPoint && refined.length > 1) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < refined.length; i++) {
      for (const pt of refined[i]!) {
        const d = Math.hypot(pt.px - options.seedPoint.px, pt.py - options.seedPoint.py);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
    }
    selected = [refined[bestIdx]!];
  } else if (refined.length > 1) {
    const ranked = refined
      .map((traj) => {
        let minX = Infinity;
        let maxX = -Infinity;
        for (const p of traj) {
          if (p.px < minX) minX = p.px;
          if (p.px > maxX) maxX = p.px;
        }
        return { traj, arcLen: polylineArcLength(traj), minX, maxX };
      })
      .sort((a, b) => b.arcLen - a.arcLen);

    const maxArc = ranked[0]!.arcLen;
    let candidates = ranked;
    if (maxArc >= 140) {
      const kept = ranked.filter(
        (item) => item.arcLen >= 48 || item.arcLen >= maxArc * 0.12,
      );
      candidates = kept.length > 0 ? kept : [ranked[0]!];
    }

    // Drop short micro-excursion fragments completely shadowed within <= 12 px of a much longer trajectory
    const nonShadowed: typeof candidates = [];
    for (const item of candidates) {
      let shadowed = false;
      for (const dom of nonShadowed) {
        if (dom.arcLen < item.arcLen * 2.2) continue;
        if (item.minX < dom.minX - 6 || item.maxX > dom.maxX + 6) continue;
        let nearCount = 0;
        const step = Math.max(1, Math.floor(item.traj.length / 12));
        let checked = 0;
        for (let k = 0; k < item.traj.length; k += step) {
          checked++;
          const pt = item.traj[k]!;
          let bestD = Infinity;
          for (let m = 0; m < dom.traj.length; m += 2) {
            const dp = dom.traj[m]!;
            const d = Math.hypot(pt.px - dp.px, pt.py - dp.py);
            if (d < bestD) bestD = d;
          }
          if (bestD <= 12) nearCount++;
        }
        if (checked > 0 && nearCount / checked >= 0.8) {
          shadowed = true;
          break;
        }
      }
      if (!shadowed) nonShadowed.push(item);
    }

    // Order single-valued non-overlapping fragments cleanly left-to-right to prevent backward zigzag chords
    nonShadowed.sort((a, b) => a.minX - b.minX);
    selected = nonShadowed.map((item) => item.traj);
  }

  // Resample each selected trajectory and convert to ExtractedCandidatePoint
  const points: ExtractedCandidatePoint[] = [];
  for (let tIdx = 0; tIdx < selected.length; tIdx++) {
    const resampled = resamplePolyline(selected[tIdx]!, options.stepPx);
    const label = selected.length > 1 ? `Curve ${tIdx + 1}` : undefined;
    for (const p of resampled) {
      points.push({
        px: p.px,
        py: p.py,
        origin: 'auto',
        label,
      });
    }
  }

  return { trajectories: selected, points };
}

/** Binary min-heap specialized for Dijkstra over integer pixel indices */
class MinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(Math.max(16, capacity));
    this.vals = new Int32Array(Math.max(16, capacity));
  }

  private ensureCapacity(minCap: number): void {
    if (minCap <= this.keys.length) return;
    const nextCap = Math.max(minCap, this.keys.length * 2);
    const nk = new Float64Array(nextCap);
    const nv = new Int32Array(nextCap);
    nk.set(this.keys);
    nv.set(this.vals);
    this.keys = nk;
    this.vals = nv;
  }

  push(key: number, val: number): void {
    this.ensureCapacity(this.size + 1);
    let i = this.size++;
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= this.keys[i]!) break;
      const tk = this.keys[p]!;
      const tv = this.vals[p]!;
      this.keys[p] = this.keys[i]!;
      this.vals[p] = this.vals[i]!;
      this.keys[i] = tk;
      this.vals[i] = tv;
      i = p;
    }
  }

  popVal(): number {
    const val = this.vals[0]!;
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size]!;
      this.vals[0] = this.vals[this.size]!;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < this.size && this.keys[l]! < this.keys[smallest]!) smallest = l;
        if (r < this.size && this.keys[r]! < this.keys[smallest]!) smallest = r;
        if (smallest === i) break;
        const tk = this.keys[i]!;
        const tv = this.vals[i]!;
        this.keys[i] = this.keys[smallest]!;
        this.vals[i] = this.vals[smallest]!;
        this.keys[smallest] = tk;
        this.vals[smallest] = tv;
        i = smallest;
      }
    }
    return val;
  }
}

/**
 * Guided Curve Tracer: 8-connected A* shortest-path ridge follower between waypoints
 * using perceptual CIELAB foreground coverage + smoothness penalty + normal centerline refinement.
 */
export function guidedTraceSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  waypoints: PixelPoint[],
  targetColor: RgbColor,
  bgColor: RgbColor,
  stepPx: number,
  searchRadiusPx = 180,
): GuidedTraceResult {
  if (waypoints.length === 0 || width <= 0 || height <= 0) {
    return { rawPath: [], resampledPoints: [], totalLengthPx: 0 };
  }
  if (waypoints.length === 1) {
    return {
      rawPath: [waypoints[0]!],
      resampledPoints: [waypoints[0]!],
      totalLengthPx: 0,
    };
  }

  // Zero-copy Rust/WASM 8-connected perceptual A* guided tracer
  const wasmEngine = getSyncedWasmEngine(rgba, width, height);
  if (wasmEngine) {
    const flatWp = new Float64Array(waypoints.length * 2);
    for (let i = 0; i < waypoints.length; i++) {
      flatWp[i * 2] = waypoints[i]!.px;
      flatWp[i * 2 + 1] = waypoints[i]!.py;
    }
    const packed = wasmEngine.guided_trace(
      flatWp,
      targetColor.r & 255,
      targetColor.g & 255,
      targetColor.b & 255,
      bgColor.r & 255,
      bgColor.g & 255,
      bgColor.b & 255,
      Math.max(1, stepPx),
      searchRadiusPx,
    );
    if (packed.length >= 3) {
      const rawLen = Math.round(packed[0]!);
      const resLen = Math.round(packed[1]!);
      const totalLengthPx = packed[2]!;
      const rawPath: PixelPoint[] = new Array(rawLen);
      let off = 3;
      for (let i = 0; i < rawLen; i++) {
        rawPath[i] = { px: packed[off]!, py: packed[off + 1]! };
        off += 2;
      }
      const resampledPoints: PixelPoint[] = new Array(resLen);
      for (let i = 0; i < resLen; i++) {
        resampledPoints[i] = { px: packed[off]!, py: packed[off + 1]! };
        off += 2;
      }
      return { rawPath, resampledPoints, totalLengthPx };
    }
  }

  const fgLab = rgbToLab(targetColor);
  const bgLab = rgbToLab(bgColor);
  const vL = fgLab.L - bgLab.L;
  const vA = fgLab.a - bgLab.a;
  const vB = fgLab.b - bgLab.b;
  const invSegLen2 = 1 / Math.max(1e-6, vL * vL + vA * vA + vB * vB);
  const invDirectDenom = 1 / (22 * 22);
  const invPerpDenom = 1 / (14 * 14);

  // L1-resident 4096-entry exact 24-bit RGB -> coverage cache (shared across all waypoint segments!)
  const covCacheKey = new Int32Array(4096);
  covCacheKey.fill(-1);
  const covCacheVal = new Float32Array(4096);

  const rawPath: PixelPoint[] = [];
  const stepLens = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2] as const;
  const diagExtra = Math.SQRT2 - 1;

  for (let wIdx = 0; wIdx + 1 < waypoints.length; wIdx++) {
    const pStart = waypoints[wIdx]!;
    const pEnd = waypoints[wIdx + 1]!;

    const pad = Math.max(24, Math.min(300, Math.ceil(searchRadiusPx)));
    const x0 = Math.max(0, Math.floor(Math.min(pStart.px, pEnd.px)) - pad);
    const x1 = Math.min(width - 1, Math.ceil(Math.max(pStart.px, pEnd.px)) + pad);
    const y0 = Math.max(0, Math.floor(Math.min(pStart.py, pEnd.py)) - pad);
    const y1 = Math.min(height - 1, Math.ceil(Math.max(pStart.py, pEnd.py)) + pad);
    const roiW = x1 - x0 + 1;
    const roiH = y1 - y0 + 1;
    const roiN = roiW * roiH;

    // Continuous CIELAB color coverage in [0, 1] handling anti-aliased curve edges
    const coverage = new Float32Array(roiN);
    for (let ly = 0; ly < roiH; ly++) {
      const gRow = (y0 + ly) * width;
      const lRow = ly * roiW;
      for (let lx = 0; lx < roiW; lx++) {
        const off = (gRow + x0 + lx) << 2;
        const r = rgba[off]!;
        const g = rgba[off + 1]!;
        const b = rgba[off + 2]!;
        const rgbKey = (r << 16) | (g << 8) | b;
        const slot = (Math.imul(rgbKey, 2654435761) >>> 20) & 4095;
        if (covCacheKey[slot] === rgbKey) {
          coverage[lRow + lx] = covCacheVal[slot]!;
          continue;
        }

        rgbBytesToLabInto(r, g, b, _skelLabScratch, 0);
        const L = _skelLabScratch[0]!;
        const a = _skelLabScratch[1]!;
        const lb = _skelLabScratch[2]!;

        const wL = L - bgLab.L;
        const wA = a - bgLab.a;
        const wB = lb - bgLab.b;
        const dBgSq = wL * wL + wA * wA + wB * wB;
        let cov = 0;
        if (dBgSq >= 25) {
          const dfL = L - fgLab.L;
          const dfA = a - fgLab.a;
          const dfB = lb - fgLab.b;
          const dFgSq = dfL * dfL + dfA * dfA + dfB * dfB;
          const directCov = Math.exp(-dFgSq * invDirectDenom);

          let t = (wL * vL + wA * vA + wB * vB) * invSegLen2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const pL = bgLab.L + t * vL;
          const pA = bgLab.a + t * vA;
          const pB = bgLab.b + t * vB;
          const eL = L - pL;
          const eA = a - pA;
          const eB = lb - pB;
          const perpSq = eL * eL + eA * eA + eB * eB;
          const blendCov = t * Math.exp(-perpSq * invPerpDenom);
          cov = directCov > blendCov ? directCov : blendCov;
        }

        covCacheKey[slot] = rgbKey;
        covCacheVal[slot] = cov;
        coverage[lRow + lx] = cov;
      }
    }

    const sx = Math.max(0, Math.min(roiW - 1, Math.floor(pStart.px) - x0));
    const sy = Math.max(0, Math.min(roiH - 1, Math.floor(pStart.py) - y0));
    const ex = Math.max(0, Math.min(roiW - 1, Math.floor(pEnd.px) - x0));
    const ey = Math.max(0, Math.min(roiH - 1, Math.floor(pEnd.py) - y0));

    const startNode = sy * roiW + sx;
    const endNode = ey * roiW + ex;

    const dist = new Float64Array(roiN);
    dist.fill(Infinity);
    const closed = new Uint8Array(roiN);
    const prev = new Int32Array(roiN);
    prev.fill(-1);
    const prevDir = new Int8Array(roiN);
    prevDir.fill(-1);

    const heap = new MinHeap(Math.min(roiN, 4096));
    dist[startNode] = 0;
    const sdx = sx >= ex ? sx - ex : ex - sx;
    const sdy = sy >= ey ? sy - ey : ey - sy;
    const hStart = 0.02 * ((sdx > sdy ? sdx : sdy) + diagExtra * (sdx < sdy ? sdx : sdy));
    heap.push(hStart, startNode);

    while (heap.size > 0) {
      const u = heap.popVal();
      if (closed[u]! !== 0) continue;
      closed[u] = 1;
      if (u === endNode) break;

      const curDist = dist[u]!;
      const ux = u % roiW;
      const uy = (u - ux) / roiW;
      const uDir = prevDir[u]!;

      for (let d = 0; d < 8; d++) {
        const vx = ux + DX8[d]!;
        const vy = uy + DY8[d]!;
        if (vx < 0 || vx >= roiW || vy < 0 || vy >= roiH) continue;

        const v = vy * roiW + vx;
        if (closed[v]! !== 0) continue;
        const cov = coverage[v]!;
        const miss = 1 - cov;

        // Perceptual ridge cost + mild directional smoothness penalty to suppress jaggedness
        let turnPenalty = 0;
        if (uDir !== -1 && uDir !== d) {
          const diff = uDir > d ? uDir - d : d - uDir;
          const angularStep = diff < 8 - diff ? diff : 8 - diff;
          turnPenalty = angularStep * 0.012;
        }
        const edgeCost = stepLens[d]! * (0.02 + 18.0 * miss * miss + turnPenalty);
        const nd = curDist + edgeCost;

        if (nd < dist[v]!) {
          dist[v] = nd;
          prev[v] = u;
          prevDir[v] = d;
          const adx = vx >= ex ? vx - ex : ex - vx;
          const ady = vy >= ey ? vy - ey : ey - vy;
          const h = 0.02 * ((adx > ady ? adx : ady) + diagExtra * (adx < ady ? adx : ady));
          heap.push(nd + h, v);
        }
      }
    }

    // Backtrack path
    const segPts: PixelPoint[] = [];
    if (prev[endNode]! === -1 && endNode !== startNode) {
      segPts.push(pStart, pEnd);
    } else {
      let cur = endNode;
      while (cur !== -1) {
        const lx = cur % roiW;
        const ly = (cur - lx) / roiW;
        segPts.push({ px: x0 + lx + 0.5, py: y0 + ly + 0.5 });
        cur = prev[cur]!;
      }
      segPts.reverse();
    }

    // Refine path vertices onto normal centerline inside ROI coverage map
    const roiLocalPts = segPts.map((p) => ({ px: p.px - x0, py: p.py - y0 }));
    const refinedLocal = refineNormalCenterline(roiLocalPts, coverage, roiW, roiH, 4);
    const refinedGlobal = smoothPolyline(
      refinedLocal.map((p) => ({ px: p.px + x0, py: p.py + y0 })),
      5,
    );

    if (refinedGlobal.length > 0) {
      refinedGlobal[0] = pStart;
      refinedGlobal[refinedGlobal.length - 1] = pEnd;
    }

    const skip = rawPath.length > 0 ? 1 : 0;
    for (let k = skip; k < refinedGlobal.length; k++) {
      rawPath.push(refinedGlobal[k]!);
    }
  }

  let totalLengthPx = 0;
  for (let i = 1; i < rawPath.length; i++) {
    const a = rawPath[i - 1]!;
    const b = rawPath[i]!;
    totalLengthPx += Math.hypot(b.px - a.px, b.py - a.py);
  }

  const resampledPoints = resamplePolyline(rawPath, Math.max(1, stepPx));
  return { rawPath, resampledPoints, totalLengthPx };
}
