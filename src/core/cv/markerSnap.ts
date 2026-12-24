/**
 * Magnetic Click-to-Feature Sub-Pixel Marker / Crossing / Corner / Ridge Snapping
 * Finds local sub-pixel centroids (< 0.25 px error on synthetic circular markers),
 * crossings/corners via structure tensor, and curve ridge centerlines.
 */

import type { ColorFilterConfig, PixelPoint } from '../../types/domain.ts';
import {
  compileColorFilter,
  minSwatchDistance,
  rgbBytesToLabTuple,
} from './colorSpace.ts';

export type SnapFeatureKind = 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';

export interface SnapMarkerResult {
  snapped: PixelPoint | null;
  featureKind: SnapFeatureKind;
  confidence: number;
}

interface SnapCoreTier {
  minC3: number;
  minC5: number;
  expandToC3Nine: boolean;
  maxCutRatio: number;
  minSeedFill: number;
  maxAspect: number;
}

const SNAP_CORE_TIERS: readonly SnapCoreTier[] = [
  { minC3: 9, minC5: 20, expandToC3Nine: true, maxCutRatio: 0.4, minSeedFill: 0.5, maxAspect: 1.55 },
  { minC3: 9, minC5: 16, expandToC3Nine: false, maxCutRatio: 0.38, minSeedFill: 0.5, maxAspect: 1.5 },
  { minC3: 8, minC5: 12, expandToC3Nine: false, maxCutRatio: 0.32, minSeedFill: 0.55, maxAspect: 1.45 },
];

/**
 * Exact squared-Euclidean distance transform (Felzenszwalb & Huttenlocher) from
 * every foreground pixel (`compState !== 0`) to the nearest background pixel
 * (`compState === 0`) inside the `pw x ph` local patch.
 * Pixels beyond the patch boundary are NOT treated as background so stems
 * exiting the patch border keep their true interior half-width.
 */
function computePatchExactDt(
  compState: Uint8Array,
  pw: number,
  ph: number,
): Float32Array {
  const INF = 1e9;
  const size = pw * ph;
  const g = new Float32Array(size);
  const dt = new Float32Array(size);
  const maxDim = Math.max(pw, ph);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  const f = new Float64Array(maxDim);
  const out = new Float64Array(maxDim);

  const transform1D = (n: number): void => {
    let k = 0;
    v[0] = 0;
    z[0] = -1e18;
    z[1] = 1e18;
    for (let q = 1; q < n; q++) {
      const fq = f[q]!;
      if (fq >= INF) continue;
      let s = 0;
      while (true) {
        const vk = v[k]!;
        const fvk = f[vk]!;
        if (fvk >= INF) {
          v[k] = q;
          break;
        }
        s = (fq + q * q - (fvk + vk * vk)) / (2 * (q - vk));
        if (k > 0 && s <= z[k]!) {
          k--;
        } else {
          k++;
          v[k] = q;
          z[k] = s;
          z[k + 1] = 1e18;
          break;
        }
      }
    }
    let idx = 0;
    for (let q = 0; q < n; q++) {
      while (z[idx + 1]! < q) idx++;
      const d = q - v[idx]!;
      const fvi = f[v[idx]!]!;
      out[q] = fvi >= INF ? INF : d * d + fvi;
    }
  };

  // Pass 1: columns
  for (let x = 0; x < pw; x++) {
    let hasBg = false;
    for (let y = 0; y < ph; y++) {
      const isBg = compState[y * pw + x]! === 0;
      f[y] = isBg ? 0 : INF;
      if (isBg) hasBg = true;
    }
    if (hasBg) {
      transform1D(ph);
      for (let y = 0; y < ph; y++) g[y * pw + x] = out[y]!;
    } else {
      for (let y = 0; y < ph; y++) g[y * pw + x] = INF;
    }
  }

  // Pass 2: rows
  for (let y = 0; y < ph; y++) {
    const rowOff = y * pw;
    let hasFinite = false;
    for (let x = 0; x < pw; x++) {
      const val = g[rowOff + x]!;
      f[x] = val;
      if (val < INF) hasFinite = true;
    }
    if (hasFinite) {
      transform1D(pw);
      for (let x = 0; x < pw; x++) {
        dt[rowOff + x] = out[x]! >= INF ? 0 : Math.sqrt(out[x]!);
      }
    }
  }

  return dt;
}

interface SnappedMarkerCore {
  snapped: PixelPoint;
  confidence: number;
  coreArea: number;
}

/**
 * Isolate a compact dense marker core embedded within attached thin error-bar
 * stems (same-color or monochrome) inside the local search patch, while rejecting
 * intersecting curve crossings and corners.
 */
function extractSnappedMarkerCore(
  compPixels: number[],
  weights: Float64Array,
  pw: number,
  ph: number,
  x0: number,
  y0: number,
  cursor: PixelPoint,
  radiusPx: number,
  binThresh: number,
  maxWeight: number,
): SnappedMarkerCore | null {
  const area = compPixels.length;
  if (area < 9) return null;

  const patchSize = pw * ph;
  const compState = new Uint8Array(patchSize);
  const dilatedFlag = new Uint8Array(patchSize);
  const fringeVisited = new Uint8Array(patchSize);

  for (let i = 0; i < area; i++) {
    compState[compPixels[i]!] = 1;
  }

  // Exact Euclidean distance transform inside the local patch to compare marker
  // inscribed radius against exiting stem half-width (crossing strips have ratio <= sqrt(2))
  const patchDt = computePatchExactDt(compState, pw, ph);

  // Compute local 3x3 and 5x5 density strictly inside the local patch
  const c3Arr = new Uint8Array(area);
  const c5Arr = new Uint8Array(area);
  for (let i = 0; i < area; i++) {
    const idx = compPixels[i]!;
    const lx = idx % pw;
    const ly = (idx - lx) / pw;
    let c3 = 0;
    let c5 = 0;
    const ny0 = ly >= 2 ? ly - 2 : 0;
    const ny1 = ly + 2 < ph ? ly + 2 : ph - 1;
    const nx0 = lx >= 2 ? lx - 2 : 0;
    const nx1 = lx + 2 < pw ? lx + 2 : pw - 1;
    for (let ny = ny0; ny <= ny1; ny++) {
      const dyAbs = ny >= ly ? ny - ly : ly - ny;
      const rowOff = ny * pw;
      for (let nx = nx0; nx <= nx1; nx++) {
        if (compState[rowOff + nx]! !== 0) {
          c5++;
          if (dyAbs <= 1 && (nx >= lx ? nx - lx : lx - nx) <= 1) {
            c3++;
          }
        }
      }
    }
    c3Arr[i] = c3;
    c5Arr[i] = c5;
  }

  for (const tier of SNAP_CORE_TIERS) {
    let seedCount = 0;
    for (let i = 0; i < area; i++) {
      if (c3Arr[i]! >= tier.minC3 && c5Arr[i]! >= tier.minC5) {
        compState[compPixels[i]!] = 2;
        seedCount++;
      } else if (tier.expandToC3Nine && c3Arr[i]! === 9 && c5Arr[i]! >= 16) {
        compState[compPixels[i]!] = 4;
      }
    }

    let bestDist = Infinity;
    let bestResult: SnappedMarkerCore | null = null;

    if (seedCount > 0) {
      for (let i = 0; i < area; i++) {
        const seedStart = compPixels[i]!;
        if (compState[seedStart]! !== 2) continue;

        const cluster: number[] = [seedStart];
        compState[seedStart] = 3;
        let head = 0;
        while (head < cluster.length) {
          const cur = cluster[head++]!;
          const lx = cur % pw;
          const ly = (cur - lx) / pw;
          const ny0 = ly > 0 ? ly - 1 : 0;
          const ny1 = ly + 1 < ph ? ly + 1 : ph - 1;
          const nx0 = lx > 0 ? lx - 1 : 0;
          const nx1 = lx + 1 < pw ? lx + 1 : pw - 1;
          for (let ny = ny0; ny <= ny1; ny++) {
            const rowOff = ny * pw;
            for (let nx = nx0; nx <= nx1; nx++) {
              const nIdx = rowOff + nx;
              if (compState[nIdx]! === 2) {
                compState[nIdx] = 3;
                cluster.push(nIdx);
              }
            }
          }
        }

        // Expand strict 5x5-eroded core 1 px into eligible c3===9 && c5>=16 interior pixels
        let coreBase = cluster;
        if (tier.expandToC3Nine) {
          const expanded = cluster.slice();
          for (let k = 0; k < cluster.length; k++) {
            const cur = cluster[k]!;
            const lx = cur % pw;
            const ly = (cur - lx) / pw;
            const ny0 = ly > 0 ? ly - 1 : 0;
            const ny1 = ly + 1 < ph ? ly + 1 : ph - 1;
            const nx0 = lx > 0 ? lx - 1 : 0;
            const nx1 = lx + 1 < pw ? lx + 1 : pw - 1;
            for (let ny = ny0; ny <= ny1; ny++) {
              const rowOff = ny * pw;
              for (let nx = nx0; nx <= nx1; nx++) {
                const nIdx = rowOff + nx;
                if (compState[nIdx]! === 4) {
                  compState[nIdx] = 3;
                  expanded.push(nIdx);
                }
              }
            }
          }
          coreBase = expanded;
        }

        // Seed fill density check rejects thin X-crossings of thick curves (which have < 0.45 fill)
        let sMinX = pw;
        let sMaxX = -1;
        let sMinY = ph;
        let sMaxY = -1;
        for (let k = 0; k < coreBase.length; k++) {
          const p = coreBase[k]!;
          const lx = p % pw;
          const ly = (p - lx) / pw;
          if (lx < sMinX) sMinX = lx;
          if (lx > sMaxX) sMaxX = lx;
          if (ly < sMinY) sMinY = ly;
          if (ly > sMaxY) sMaxY = ly;
        }
        const sBw = sMaxX - sMinX + 1;
        const sBh = sMaxY - sMinY + 1;
        const seedFill = coreBase.length / Math.max(1, sBw * sBh);
        if (seedFill < tier.minSeedFill) continue;

        // Dilate core by 1 px (8-connected) within foreground component mask
        const dilatedPixels: number[] = [];
        for (let k = 0; k < coreBase.length; k++) {
          const cur = coreBase[k]!;
          const lx = cur % pw;
          const ly = (cur - lx) / pw;
          const ny0 = ly > 0 ? ly - 1 : 0;
          const ny1 = ly + 1 < ph ? ly + 1 : ph - 1;
          const nx0 = lx > 0 ? lx - 1 : 0;
          const nx1 = lx + 1 < pw ? lx + 1 : pw - 1;
          for (let ny = ny0; ny <= ny1; ny++) {
            const rowOff = ny * pw;
            for (let nx = nx0; nx <= nx1; nx++) {
              const nIdx = rowOff + nx;
              if (compState[nIdx]! !== 0 && dilatedFlag[nIdx]! === 0) {
                dilatedFlag[nIdx] = 1;
                dilatedPixels.push(nIdx);
              }
            }
          }
        }

        const coreArea = dilatedPixels.length;
        if (coreArea >= 9) {
          let cMinX = pw;
          let cMaxX = -1;
          let cMinY = ph;
          let cMaxY = -1;
          let boundaryEdges = 0;
          let cutEdges = 0;
          let sumW = 0;
          let sumX = 0;
          let sumY = 0;
          let maxCoreDt = 0;

          for (let k = 0; k < coreArea; k++) {
            const p = dilatedPixels[k]!;
            const lx = p % pw;
            const ly = (p - lx) / pw;
            if (lx < cMinX) cMinX = lx;
            if (lx > cMaxX) cMaxX = lx;
            if (ly < cMinY) cMinY = ly;
            if (ly > cMaxY) cMaxY = ly;
            const dVal = patchDt[p]!;
            if (dVal > maxCoreDt) maxCoreDt = dVal;

            const w = weights[p]!;
            sumW += w;
            sumX += (x0 + lx + 0.5) * w;
            sumY += (y0 + ly + 0.5) * w;

            if (lx === 0 || dilatedFlag[p - 1]! === 0) {
              boundaryEdges++;
              if (lx > 0 && compState[p - 1]! !== 0) cutEdges++;
            }
            if (lx === pw - 1 || dilatedFlag[p + 1]! === 0) {
              boundaryEdges++;
              if (lx + 1 < pw && compState[p + 1]! !== 0) cutEdges++;
            }
            if (ly === 0 || dilatedFlag[p - pw]! === 0) {
              boundaryEdges++;
              if (ly > 0 && compState[p - pw]! !== 0) cutEdges++;
            }
            if (ly === ph - 1 || dilatedFlag[p + pw]! === 0) {
              boundaryEdges++;
              if (ly + 1 < ph && compState[p + pw]! !== 0) cutEdges++;
            }
          }

          let coreTouchesBorders = 0;
          if (cMinX === 0) coreTouchesBorders++;
          if (cMaxX === pw - 1) coreTouchesBorders++;
          if (cMinY === 0) coreTouchesBorders++;
          if (cMaxY === ph - 1) coreTouchesBorders++;

          const cBw = cMaxX - cMinX + 1;
          const cBh = cMaxY - cMinY + 1;
          const cAspect = Math.max(cBw, cBh) / Math.max(1, Math.min(cBw, cBh));
          const cPerim = Math.max(1, boundaryEdges * (Math.PI / 4));
          const cCirc = Math.min(1, (4 * Math.PI * coreArea) / (cPerim * cPerim));
          const cutRatio = cutEdges / Math.max(1, boundaryEdges);

          const borderOk =
            coreTouchesBorders === 0 ||
            (coreTouchesBorders === 1 &&
              tier.minC3 === 9 &&
              coreArea >= 20 &&
              cAspect <= 1.5 &&
              cutRatio <= 0.3);

          // Verify the core is genuinely bulbous relative to exiting stems (two crossing
          // curves of equal thickness t have inscribed crossing radius <= sqrt(2) * (t/2))
          let bulbousOk = true;
          if (borderOk && cCirc >= 0.45 && cAspect <= tier.maxAspect && cutRatio <= tier.maxCutRatio) {
            const farOuterDts: number[] = [];
            for (let j = 0; j < area; j++) {
              const op = compPixels[j]!;
              if (dilatedFlag[op]! !== 0) continue;
              const ox = op % pw;
              const oy = (op - ox) / pw;
              let nearCore = false;
              const oy0 = oy > 0 ? oy - 1 : 0;
              const oy1 = oy + 1 < ph ? oy + 1 : ph - 1;
              const ox0 = ox > 0 ? ox - 1 : 0;
              const ox1 = ox + 1 < pw ? ox + 1 : pw - 1;
              for (let ny = oy0; ny <= oy1 && !nearCore; ny++) {
                const rOff = ny * pw;
                for (let nx = ox0; nx <= ox1; nx++) {
                  if (dilatedFlag[rOff + nx]! !== 0) {
                    nearCore = true;
                    break;
                  }
                }
              }
              if (!nearCore) {
                farOuterDts.push(patchDt[op]!);
              }
            }
            if (farOuterDts.length >= 4) {
              farOuterDts.sort((a, b) => a - b);
              const stemDt = farOuterDts[Math.min(farOuterDts.length - 1, Math.floor(farOuterDts.length * 0.85))]!;
              if (stemDt > 0 && maxCoreDt < stemDt * 1.65) {
                bulbousOk = false;
              }
            }
          }

          if (
            borderOk &&
            bulbousOk &&
            cCirc >= 0.45 &&
            cAspect <= tier.maxAspect &&
            cutRatio <= tier.maxCutRatio &&
            sumW > 1e-6
          ) {
            // Include non-stem anti-aliased fringe pixels adjacent to the marker core
            // (strictly excluding solid stem pixels and fringe touching stem pixels)
            const fringePixels: number[] = [];
            for (let k = 0; k < coreArea; k++) {
              const p = dilatedPixels[k]!;
              const lx = p % pw;
              const ly = (p - lx) / pw;
              const ny0 = ly > 0 ? ly - 1 : 0;
              const ny1 = ly + 1 < ph ? ly + 1 : ph - 1;
              const nx0 = lx > 0 ? lx - 1 : 0;
              const nx1 = lx + 1 < pw ? lx + 1 : pw - 1;
              for (let ny = ny0; ny <= ny1; ny++) {
                const rowOff = ny * pw;
                for (let nx = nx0; nx <= nx1; nx++) {
                  const q = rowOff + nx;
                  if (dilatedFlag[q]! !== 0 || fringeVisited[q]! !== 0) continue;
                  const qw = weights[q]!;
                  if (qw <= 0.02 || qw >= binThresh) continue;
                  fringeVisited[q] = 1;
                  fringePixels.push(q);

                  // Reject fringe pixels touching any non-core stem foreground pixel
                  let touchesStem = false;
                  const sy0 = ny > 0 ? ny - 1 : 0;
                  const sy1 = ny + 1 < ph ? ny + 1 : ph - 1;
                  const sx0 = nx > 0 ? nx - 1 : 0;
                  const sx1 = nx + 1 < pw ? nx + 1 : pw - 1;
                  for (let sy = sy0; sy <= sy1 && !touchesStem; sy++) {
                    const sOff = sy * pw;
                    for (let sx = sx0; sx <= sx1; sx++) {
                      const sIdx = sOff + sx;
                      if (compState[sIdx]! !== 0 && dilatedFlag[sIdx]! === 0) {
                        touchesStem = true;
                        break;
                      }
                    }
                  }
                  if (!touchesStem) {
                    sumW += qw;
                    sumX += (x0 + nx + 0.5) * qw;
                    sumY += (y0 + ny + 0.5) * qw;
                  }
                }
              }
            }
            for (let k = 0; k < fringePixels.length; k++) {
              fringeVisited[fringePixels[k]!] = 0;
            }

            const px = sumX / sumW;
            const py = sumY / sumW;
            const dist = Math.hypot(px - cursor.px, py - cursor.py);
            if (dist <= radiusPx && dist < bestDist) {
              bestDist = dist;
              bestResult = {
                snapped: { px, py },
                confidence: Math.min(1, 0.72 + 0.28 * maxWeight),
                coreArea,
              };
            }
          }
        }

        for (let k = 0; k < coreArea; k++) {
          dilatedFlag[dilatedPixels[k]!] = 0;
        }
      }
    }

    if (bestResult) return bestResult;

    for (let i = 0; i < area; i++) {
      compState[compPixels[i]!] = 1;
    }
  }

  return null;
}

/**
 * Local sub-pixel snap within `radiusPx` of `cursor`.
 */
export function snapMarkerSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cursor: PixelPoint,
  radiusPx: number,
  colorFilter?: ColorFilterConfig,
): SnapMarkerResult {
  if (width <= 0 || height <= 0 || radiusPx <= 0) {
    return { snapped: null, featureKind: 'none', confidence: 0 };
  }

  const r = Math.max(3, Math.min(48, Math.ceil(radiusPx)));
  const cx = Math.round(cursor.px);
  const cy = Math.round(cursor.py);

  const x0 = Math.max(0, cx - r);
  const x1 = Math.min(width - 1, cx + r);
  const y0 = Math.max(0, cy - r);
  const y1 = Math.min(height - 1, cy + r);
  const pw = x1 - x0 + 1;
  const ph = y1 - y0 + 1;
  if (pw < 3 || ph < 3) {
    return { snapped: null, featureKind: 'none', confidence: 0 };
  }

  const weights = new Float64Array(pw * ph);
  let maxWeight = 0;

  if (colorFilter && colorFilter.swatches.length > 0) {
    const compiled = compileColorFilter(colorFilter);
    const thresh = Math.max(5, colorFilter.threshold);
    for (let ly = 0; ly < ph; ly++) {
      const gy = y0 + ly;
      const rowOff = gy * width;
      for (let lx = 0; lx < pw; lx++) {
        const gx = x0 + lx;
        const off = (rowOff + gx) * 4;
        const d = minSwatchDistance(
          rgba[off]!,
          rgba[off + 1]!,
          rgba[off + 2]!,
          rgba[off + 3]!,
          compiled,
        );
        let w = 0;
        if (colorFilter.mode === 'foreground') {
          if (d <= thresh * 1.4) {
            const norm = d / thresh;
            w = Math.exp(-0.7 * norm * norm);
          }
        } else {
          if (d >= thresh * 0.6) {
            w = Math.min(1, (d - thresh * 0.5) / Math.max(10, thresh));
          }
        }
        weights[ly * pw + lx] = w;
        if (w > maxWeight) maxWeight = w;
      }
    }
  } else {
    // Estimate local patch background from perimeter median RGB
    const perimR: number[] = [];
    const perimG: number[] = [];
    const perimB: number[] = [];
    for (let lx = 0; lx < pw; lx++) {
      for (const ly of [0, ph - 1]) {
        const off = ((y0 + ly) * width + (x0 + lx)) * 4;
        perimR.push(rgba[off]!);
        perimG.push(rgba[off + 1]!);
        perimB.push(rgba[off + 2]!);
      }
    }
    for (let ly = 1; ly < ph - 1; ly++) {
      for (const lx of [0, pw - 1]) {
        const off = ((y0 + ly) * width + (x0 + lx)) * 4;
        perimR.push(rgba[off]!);
        perimG.push(rgba[off + 1]!);
        perimB.push(rgba[off + 2]!);
      }
    }
    perimR.sort((a, b) => a - b);
    perimG.sort((a, b) => a - b);
    perimB.sort((a, b) => a - b);
    const mid = perimR.length >> 1;
    const [bgL, bgA, bgB] = rgbBytesToLabTuple(
      perimR[mid] ?? 255,
      perimG[mid] ?? 255,
      perimB[mid] ?? 255,
    );

    for (let ly = 0; ly < ph; ly++) {
      const gy = y0 + ly;
      const rowOff = gy * width;
      for (let lx = 0; lx < pw; lx++) {
        const gx = x0 + lx;
        const off = (rowOff + gx) * 4;
        const [L, a, b] = rgbBytesToLabTuple(
          rgba[off]!,
          rgba[off + 1]!,
          rgba[off + 2]!,
        );
        const dE = Math.hypot(L - bgL, a - bgA, b - bgB);
        const w = dE <= 8 ? 0 : Math.min(1, (dE - 8) / 38);
        weights[ly * pw + lx] = w;
        if (w > maxWeight) maxWeight = w;
      }
    }
  }

  if (maxWeight < 0.18) {
    return { snapped: null, featureKind: 'none', confidence: 0 };
  }

  // Binary threshold at 35% of local peak weight to inspect connected component near cursor
  const binThresh = Math.max(0.2, maxWeight * 0.35);
  const visited = new Uint8Array(pw * ph);
  const queue = new Int32Array(pw * ph);

  const curLx = cursor.px - x0;
  const curLy = cursor.py - y0;

  interface LocalBlob {
    pixels: number[];
    cx: number;
    cy: number;
    area: number;
    sumW: number;
    minLx: number;
    maxLx: number;
    minLy: number;
    maxLy: number;
    touchesBorders: number;
    distToCursor: number;
  }

  const blobs: LocalBlob[] = [];
  for (let ly = 0; ly < ph; ly++) {
    for (let lx = 0; lx < pw; lx++) {
      const start = ly * pw + lx;
      if (visited[start]! !== 0 || weights[start]! < binThresh) continue;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      const pixels: number[] = [];
      let sumW = 0;
      let sumX = 0;
      let sumY = 0;
      let minLx = pw;
      let maxLx = 0;
      let minLy = ph;
      let maxLy = 0;
      let minCursorDist = Infinity;

      while (head < tail) {
        const idx = queue[head++]!;
        pixels.push(idx);
        const bx = idx % pw;
        const by = (idx - bx) / pw;
        const w = weights[idx]!;
        sumW += w;
        sumX += (x0 + bx + 0.5) * w;
        sumY += (y0 + by + 0.5) * w;
        if (bx < minLx) minLx = bx;
        if (bx > maxLx) maxLx = bx;
        if (by < minLy) minLy = by;
        if (by > maxLy) maxLy = by;

        const dc = Math.hypot(bx + 0.5 - curLx, by + 0.5 - curLy);
        if (dc < minCursorDist) minCursorDist = dc;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = by + dy;
          if (ny < 0 || ny >= ph) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = bx + dx;
            if (nx < 0 || nx >= pw) continue;
            const nIdx = ny * pw + nx;
            if (visited[nIdx]! === 0 && weights[nIdx]! >= binThresh) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      if (pixels.length < 2 || sumW <= 1e-6) continue;
      let touchesBorders = 0;
      if (minLx === 0) touchesBorders++;
      if (maxLx === pw - 1) touchesBorders++;
      if (minLy === 0) touchesBorders++;
      if (maxLy === ph - 1) touchesBorders++;

      blobs.push({
        pixels,
        cx: sumX / sumW,
        cy: sumY / sumW,
        area: pixels.length,
        sumW,
        minLx,
        maxLx,
        minLy,
        maxLy,
        touchesBorders,
        distToCursor: minCursorDist,
      });
    }
  }

  if (blobs.length === 0) {
    return { snapped: null, featureKind: 'none', confidence: 0 };
  }

  blobs.sort((a, b) => a.distToCursor - b.distToCursor);
  const nearest = blobs[0]!;

  // 1. Compact isolated marker check (clean, non-whiskered blob near cursor)
  const bw = nearest.maxLx - nearest.minLx + 1;
  const bh = nearest.maxLy - nearest.minLy + 1;
  const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
  const fillRatio = nearest.area / Math.max(1, bw * bh);
  const withinRadius = Math.hypot(nearest.cx - cursor.px, nearest.cy - cursor.py) <= radiusPx;
  const passesIsolatedLoose =
    nearest.touchesBorders <= 1 && aspect <= 2.4 && fillRatio >= 0.25 && withinRadius;
  const looksCleanIsolated =
    passesIsolatedLoose && aspect <= 1.4 && fillRatio >= 0.52;

  const snapIsolatedBlob = (): SnapMarkerResult => {
    // Refine sub-pixel centroid using ALL non-zero weights (including anti-aliased fringe)
    // in a 1-px dilated bounding box around the isolated marker
    const fx0 = Math.max(0, nearest.minLx - 1);
    const fx1 = Math.min(pw - 1, nearest.maxLx + 1);
    const fy0 = Math.max(0, nearest.minLy - 1);
    const fy1 = Math.min(ph - 1, nearest.maxLy + 1);

    let rSumW = 0;
    let rSumX = 0;
    let rSumY = 0;
    for (let ly = fy0; ly <= fy1; ly++) {
      for (let lx = fx0; lx <= fx1; lx++) {
        const w = weights[ly * pw + lx]!;
        if (w <= 0.02) continue;
        rSumW += w;
        rSumX += (x0 + lx + 0.5) * w;
        rSumY += (y0 + ly + 0.5) * w;
      }
    }

    const px = rSumW > 0 ? rSumX / rSumW : nearest.cx;
    const py = rSumW > 0 ? rSumY / rSumW : nearest.cy;
    const conf = Math.min(1, 0.7 + 0.3 * maxWeight);
    return { snapped: { px, py }, featureKind: 'marker', confidence: conf };
  };

  if (looksCleanIsolated) {
    return snapIsolatedBlob();
  }

  // 1b. Compact marker core embedded in attached error bars (e.g., same-color or
  // monochrome vertical/horizontal whiskers touching window borders or skewing aspect).
  // Morphologically separates bulbous marker cores from thin 1-3 px stems while
  // rejecting curve crossings/corners via seed fill density and stem cut-edge ratio.
  const coreSnap = extractSnappedMarkerCore(
    nearest.pixels,
    weights,
    pw,
    ph,
    x0,
    y0,
    cursor,
    radiusPx,
    binThresh,
    maxWeight,
  );
  if (coreSnap) {
    // If nearest already passed isolated bounds and the extracted core covers >= 88% of it,
    // use the full anti-aliased isolated centroid instead of trimming any fringe.
    if (passesIsolatedLoose && coreSnap.coreArea >= nearest.area * 0.88) {
      return snapIsolatedBlob();
    }
    return {
      snapped: coreSnap.snapped,
      featureKind: 'marker',
      confidence: coreSnap.confidence,
    };
  }

  if (passesIsolatedLoose) {
    return snapIsolatedBlob();
  }

  // 2. Structure tensor corner / crossing detector for intersecting curves or sharp corners
  const gx = new Float64Array(pw * ph);
  const gy = new Float64Array(pw * ph);
  for (let ly = 1; ly < ph - 1; ly++) {
    for (let lx = 1; lx < pw - 1; lx++) {
      const idx = ly * pw + lx;
      gx[idx] =
        weights[idx + 1]! -
        weights[idx - 1]! +
        0.5 *
          (weights[idx - pw + 1]! -
            weights[idx - pw - 1]! +
            weights[idx + pw + 1]! -
            weights[idx + pw - 1]!);
      gy[idx] =
        weights[idx + pw]! -
        weights[idx - pw]! +
        0.5 *
          (weights[idx + pw + 1]! -
            weights[idx - pw + 1]! +
            weights[idx + pw - 1]! -
            weights[idx - pw - 1]!);
    }
  }

  const cornerScore = new Float64Array(pw * ph);
  let bestCornerScore = 0;
  let bestCornerX = -1;
  let bestCornerY = -1;

  for (let ly = 2; ly < ph - 2; ly++) {
    for (let lx = 2; lx < pw - 2; lx++) {
      if (Math.hypot(lx + 0.5 - curLx, ly + 0.5 - curLy) > radiusPx) continue;
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nIdx = (ly + dy) * pw + (lx + dx);
          const ix = gx[nIdx]!;
          const iy = gy[nIdx]!;
          sxx += ix * ix;
          sxy += ix * iy;
          syy += iy * iy;
        }
      }
      const trace = sxx + syy;
      const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
      const minEig = 0.5 * (trace - disc);
      const maxEig = 0.5 * (trace + disc);
      if (maxEig > 0.5 && minEig / maxEig > 0.28) {
        const sc = minEig * (0.4 + 0.6 * weights[ly * pw + lx]!);
        cornerScore[ly * pw + lx] = sc;
        if (sc > bestCornerScore) {
          bestCornerScore = sc;
          bestCornerX = lx;
          bestCornerY = ly;
        }
      }
    }
  }

  if (bestCornerScore > 0.6 && bestCornerX > 0 && bestCornerY > 0) {
    // Distinguish crossing (>=3 ink rays exiting ring) vs corner (2 rays)
    const ringR = Math.min(5, Math.max(3, Math.floor(r * 0.5)));
    let rayCount = 0;
    let prevOn = false;
    const steps = 36;
    const states: boolean[] = [];
    for (let k = 0; k < steps; k++) {
      const ang = (k / steps) * Math.PI * 2;
      const sx = Math.round(bestCornerX + Math.cos(ang) * ringR);
      const sy = Math.round(bestCornerY + Math.sin(ang) * ringR);
      const on =
        sx >= 0 && sx < pw && sy >= 0 && sy < ph && weights[sy * pw + sx]! >= binThresh;
      states.push(on);
    }
    prevOn = states[steps - 1]!;
    for (let k = 0; k < steps; k++) {
      if (states[k]! && !prevOn) rayCount++;
      prevOn = states[k]!;
    }

    // 3x3 parabolic refinement around peak corner score
    const cIdx = bestCornerY * pw + bestCornerX;
    const sxm = cornerScore[cIdx - 1]!;
    const sx0 = cornerScore[cIdx]!;
    const sxp = cornerScore[cIdx + 1]!;
    const sym = cornerScore[cIdx - pw]!;
    const syp = cornerScore[cIdx + pw]!;
    const ddx =
      Math.abs(sxm - 2 * sx0 + sxp) > 1e-9
        ? Math.max(-0.5, Math.min(0.5, (sxm - sxp) / (2 * (sxm - 2 * sx0 + sxp))))
        : 0;
    const ddy =
      Math.abs(sym - 2 * sx0 + syp) > 1e-9
        ? Math.max(-0.5, Math.min(0.5, (sym - syp) / (2 * (sym - 2 * sx0 + syp))))
        : 0;

    return {
      snapped: {
        px: x0 + bestCornerX + 0.5 + ddx,
        py: y0 + bestCornerY + 0.5 + ddy,
      },
      featureKind: rayCount >= 3 ? 'crossing' : 'corner',
      confidence: Math.min(1, 0.65 + Math.min(0.35, bestCornerScore * 0.08)),
    };
  }

  // 3. Ridge centerline snap: project cursor onto local weighted ink principal axis
  let sumW = 0;
  let meanX = 0;
  let meanY = 0;
  const sigma = Math.max(2, radiusPx * 0.45);
  const invTwoSig2 = 1 / (2 * sigma * sigma);

  for (let ly = 0; ly < ph; ly++) {
    for (let lx = 0; lx < pw; lx++) {
      const w0 = weights[ly * pw + lx]!;
      if (w0 < 0.15) continue;
      const px = x0 + lx + 0.5;
      const py = y0 + ly + 0.5;
      const d2 = (px - cursor.px) ** 2 + (py - cursor.py) ** 2;
      if (d2 > radiusPx * radiusPx) continue;
      const w = w0 * Math.exp(-d2 * invTwoSig2);
      sumW += w;
      meanX += px * w;
      meanY += py * w;
    }
  }

  if (sumW <= 1e-6) {
    return { snapped: null, featureKind: 'none', confidence: 0 };
  }
  meanX /= sumW;
  meanY /= sumW;

  // Local covariance to find ridge tangent direction
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let ly = 0; ly < ph; ly++) {
    for (let lx = 0; lx < pw; lx++) {
      const w0 = weights[ly * pw + lx]!;
      if (w0 < 0.15) continue;
      const px = x0 + lx + 0.5;
      const py = y0 + ly + 0.5;
      const d2 = (px - cursor.px) ** 2 + (py - cursor.py) ** 2;
      if (d2 > radiusPx * radiusPx) continue;
      const w = w0 * Math.exp(-d2 * invTwoSig2);
      const dx = px - meanX;
      const dy = py - meanY;
      sxx += w * dx * dx;
      sxy += w * dx * dy;
      syy += w * dy * dy;
    }
  }

  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const tx = Math.cos(theta);
  const ty = Math.sin(theta);

  // Project cursor onto tangent line passing through weighted centroid (meanX, meanY)
  const projT = (cursor.px - meanX) * tx + (cursor.py - meanY) * ty;
  let ridgeX = meanX + projT * tx;
  let ridgeY = meanY + projT * ty;

  // Refine perpendicular to tangent at (ridgeX, ridgeY)
  const nx = -ty;
  const ny = tx;
  let nSumW = 0;
  let nSumOffset = 0;
  const scanHalf = Math.min(6, Math.ceil(radiusPx * 0.5));
  for (let step = -scanHalf * 2; step <= scanHalf * 2; step++) {
    const off = step * 0.5;
    const sx = Math.round(ridgeX + off * nx - 0.5) - x0;
    const sy = Math.round(ridgeY + off * ny - 0.5) - y0;
    if (sx < 0 || sx >= pw || sy < 0 || sy >= ph) continue;
    const w = weights[sy * pw + sx]!;
    if (w > 0.15) {
      nSumW += w;
      nSumOffset += off * w;
    }
  }
  if (nSumW > 0) {
    ridgeX += (nSumOffset / nSumW) * nx;
    ridgeY += (nSumOffset / nSumW) * ny;
  }

  if (Math.hypot(ridgeX - cursor.px, ridgeY - cursor.py) > radiusPx) {
    return {
      snapped: { px: meanX, py: meanY },
      featureKind: 'ridge',
      confidence: Math.min(0.85, maxWeight),
    };
  }

  return {
    snapped: { px: ridgeX, py: ridgeY },
    featureKind: 'ridge',
    confidence: Math.min(0.95, 0.55 + 0.4 * maxWeight),
  };
}
