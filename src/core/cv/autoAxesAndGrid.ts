/**
 * Automatic Plot-Box Frame Detection, Tilted/Legend-Aware Grid Removal,
 * and Post-Extraction Ink-Check QA Audit.
 *
 * - detectPlotBoxSync: Fast Sobel H/V gradient projection + 4-side / L-spine verification (< 150ms)
 * - removeGridSync: Thin-line projection + tilt estimation + periodic spacing recovery
 *   (recovering grid lines partially occluded by legends, beating WPD's x=7 defect!)
 *   + curve-preserving directional inpainting
 * - runInkCheckSync: Verifies digitized points lie on foreground ink and flags gaps/jumps
 */

import type {
  ColorFilterConfig,
  RectPx,
} from '../../types/domain.ts';
import type {
  DetectedPlotBox,
  GridRemovalResult,
  InkCheckReport,
} from '../../types/worker.ts';
import {
  compileColorFilter,
  estimateBackgroundRgb,
  matchesCompiledFilter,
  rgbBytesToLabTuple,
  rgbToLab,
} from './colorSpace.ts';

function computeGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  stride = 1,
): { gray: Float32Array; sw: number; sh: number } {
  const sw = Math.max(1, Math.floor(width / stride));
  const sh = Math.max(1, Math.floor(height / stride));
  const gray = new Float32Array(sw * sh);

  for (let y = 0; y < sh; y++) {
    const gy = y * stride;
    const gRow = gy * width;
    const sRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const off = (gRow + x * stride) * 4;
      gray[sRow + x] =
        0.299 * rgba[off]! + 0.587 * rgba[off + 1]! + 0.114 * rgba[off + 2]!;
    }
  }
  return { gray, sw, sh };
}

function findTopPeaks(
  arr: Float64Array,
  lo: number,
  hi: number,
  minSep: number,
  maxPeaks: number,
): number[] {
  const cands: Array<{ idx: number; val: number }> = [];
  const start = Math.max(1, lo);
  const end = Math.min(arr.length - 2, hi);
  for (let i = start; i <= end; i++) {
    const v = arr[i]!;
    if (v >= arr[i - 1]! && v >= arr[i + 1]! && v > 0) {
      cands.push({ idx: i, val: v });
    }
  }
  cands.sort((a, b) => b.val - a.val);

  const chosen: number[] = [];
  for (const c of cands) {
    if (chosen.every((p) => Math.abs(p - c.idx) >= minSep)) {
      chosen.push(c.idx);
      if (chosen.length >= maxPeaks) break;
    }
  }
  return chosen;
}

/**
 * Fast local Sobel edge magnitude + H/V projection peak detection for plot box frame (< 150ms).
 * Supports both 4-sided boxed plots and 2-sided L-shaped scientific axes.
 */
export function detectPlotBoxSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedPlotBox | null {
  if (width < 24 || height < 24) return null;

  const stride = Math.max(1, Math.floor(Math.max(width, height) / 900));
  const { gray, sw, sh } = computeGrayscale(rgba, width, height, stride);

  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLuma = 0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b;

  // Sobel edge projections + background-contrast line occupancy
  const rowScore = new Float64Array(sh);
  const colScore = new Float64Array(sw);
  const isInk = new Uint8Array(sw * sh);

  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < sw; x++) {
      if (Math.abs(gray[row + x]! - bgLuma) > 22) {
        isInk[row + x] = 1;
      }
    }
  }

  for (let y = 1; y < sh - 1; y++) {
    const rU = (y - 1) * sw;
    const r0 = y * sw;
    const rD = (y + 1) * sw;
    for (let x = 1; x < sw - 1; x++) {
      // Sobel Gx (strong on vertical lines) and Gy (strong on horizontal lines)
      const gx =
        -gray[rU + x - 1]! +
        gray[rU + x + 1]! -
        2 * gray[r0 + x - 1]! +
        2 * gray[r0 + x + 1]! -
        gray[rD + x - 1]! +
        gray[rD + x + 1]!;
      const gy =
        -gray[rU + x - 1]! -
        2 * gray[rU + x]! -
        gray[rU + x + 1]! +
        gray[rD + x - 1]! +
        2 * gray[rD + x]! +
        gray[rD + x + 1]!;

      const absGx = Math.abs(gx);
      const absGy = Math.abs(gy);
      if (absGx > 45 && absGx > absGy * 1.4) {
        colScore[x] = colScore[x]! + absGx;
      }
      if (absGy > 45 && absGy > absGx * 1.4) {
        rowScore[y] = rowScore[y]! + absGy;
      }
      if (isInk[r0 + x]! !== 0) {
        colScore[x] = colScore[x]! + 40;
        rowScore[y] = rowScore[y]! + 40;
      }
    }
  }

  // Smooth projections slightly (3-tap) to merge 2-px double Sobel responses onto spine center
  const smooth1D = (src: Float64Array): Float64Array => {
    const out = new Float64Array(src.length);
    for (let i = 1; i < src.length - 1; i++) {
      out[i] = 0.25 * src[i - 1]! + 0.5 * src[i]! + 0.25 * src[i + 1]!;
    }
    return out;
  };
  const sRow = smooth1D(rowScore);
  const sCol = smooth1D(colScore);

  const minSepX = Math.max(4, Math.floor(sw * 0.03));
  const minSepY = Math.max(4, Math.floor(sh * 0.03));

  const leftCands = findTopPeaks(
    sCol,
    Math.floor(sw * 0.02),
    Math.floor(sw * 0.45),
    minSepX,
    6,
  );
  const rightCands = findTopPeaks(
    sCol,
    Math.floor(sw * 0.55),
    Math.floor(sw * 0.98),
    minSepX,
    6,
  );
  const topCands = findTopPeaks(
    sRow,
    Math.floor(sh * 0.02),
    Math.floor(sh * 0.45),
    minSepY,
    6,
  );
  const bottomCands = findTopPeaks(
    sRow,
    Math.floor(sh * 0.55),
    Math.floor(sh * 0.98),
    minSepY,
    6,
  );

  // Helper: fraction of pixels along a horizontal or vertical segment carrying ink within +/-1 px
  const horizOccupancy = (y: number, x0: number, x1: number): number => {
    if (x1 <= x0) return 0;
    let hits = 0;
    for (let x = x0; x <= x1; x++) {
      const hit =
        isInk[y * sw + x]! !== 0 ||
        (y > 0 && isInk[(y - 1) * sw + x]! !== 0) ||
        (y + 1 < sh && isInk[(y + 1) * sw + x]! !== 0);
      if (hit) hits++;
    }
    return hits / (x1 - x0 + 1);
  };

  const vertOccupancy = (x: number, y0: number, y1: number): number => {
    if (y1 <= y0) return 0;
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      const hit =
        isInk[y * sw + x]! !== 0 ||
        (x > 0 && isInk[y * sw + x - 1]! !== 0) ||
        (x + 1 < sw && isInk[y * sw + x + 1]! !== 0);
      if (hit) hits++;
    }
    return hits / (y1 - y0 + 1);
  };

  // Refine candidate line to exact center of ink spine within +/-2 px
  const refineSpineX = (x: number, y0: number, y1: number): number => {
    let bestX = x;
    let bestOcc = -1;
    for (let dx = -2; dx <= 2; dx++) {
      const cx = x + dx;
      if (cx < 0 || cx >= sw) continue;
      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        if (isInk[y * sw + cx]! !== 0) hits++;
      }
      if (hits > bestOcc) {
        bestOcc = hits;
        bestX = cx;
      }
    }
    return bestX;
  };

  const refineSpineY = (y: number, x0: number, x1: number): number => {
    let bestY = y;
    let bestOcc = -1;
    for (let dy = -2; dy <= 2; dy++) {
      const cy = y + dy;
      if (cy < 0 || cy >= sh) continue;
      let hits = 0;
      for (let x = x0; x <= x1; x++) {
        if (isInk[cy * sw + x]! !== 0) hits++;
      }
      if (hits > bestOcc) {
        bestOcc = hits;
        bestY = cy;
      }
    }
    return bestY;
  };

  let bestBox: { left: number; top: number; right: number; bottom: number; score: number } | null =
    null;

  // Evaluate 4-sided frame candidates
  for (const l of leftCands) {
    for (const r of rightCands) {
      if (r - l < sw * 0.25) continue;
      for (const t of topCands) {
        for (const b of bottomCands) {
          if (b - t < sh * 0.25) continue;
          const occL = vertOccupancy(l, t, b);
          const occR = vertOccupancy(r, t, b);
          const occT = horizOccupancy(t, l, r);
          const occB = horizOccupancy(b, l, r);

          // Must have strong left & bottom axes at minimum
          if (occL < 0.55 || occB < 0.55) continue;

          const allFourStrong = occR >= 0.55 && occT >= 0.55;
          const meanOcc = allFourStrong
            ? 0.25 * (occL + occR + occT + occB)
            : 0.42 * occL + 0.42 * occB + 0.08 * occR + 0.08 * occT;
          const areaBonus = Math.sqrt(((r - l) * (b - t)) / (sw * sh));
          const score = meanOcc * (0.75 + 0.25 * areaBonus) + (allFourStrong ? 0.15 : 0);

          if (!bestBox || score > bestBox.score) {
            bestBox = { left: l, top: t, right: r, bottom: b, score };
          }
        }
      }
    }
  }

  // Fallback for open L-shaped axes (only left + bottom spines exist)
  if (!bestBox && leftCands.length > 0 && bottomCands.length > 0) {
    for (const l of leftCands) {
      for (const b of bottomCands) {
        // Walk along left spine upward from b to find top extent
        let topExtent = b;
        let gap = 0;
        for (let y = b; y >= 1; y--) {
          const hit =
            isInk[y * sw + l]! !== 0 ||
            (l > 0 && isInk[y * sw + l - 1]! !== 0) ||
            (l + 1 < sw && isInk[y * sw + l + 1]! !== 0);
          if (hit) {
            topExtent = y;
            gap = 0;
          } else {
            gap++;
            if (gap > 6) break;
          }
        }
        // Walk along bottom spine rightward from l to find right extent
        let rightExtent = l;
        gap = 0;
        for (let x = l; x < sw - 1; x++) {
          const hit =
            isInk[b * sw + x]! !== 0 ||
            (b > 0 && isInk[(b - 1) * sw + x]! !== 0) ||
            (b + 1 < sh && isInk[(b + 1) * sw + x]! !== 0);
          if (hit) {
            rightExtent = x;
            gap = 0;
          } else {
            gap++;
            if (gap > 6) break;
          }
        }

        if (rightExtent - l < sw * 0.25 || b - topExtent < sh * 0.25) continue;
        const occL = vertOccupancy(l, topExtent, b);
        const occB = horizOccupancy(b, l, rightExtent);
        if (occL < 0.7 || occB < 0.7) continue;
        const score = 0.5 * (occL + occB) * 0.85;
        if (!bestBox || score > bestBox.score) {
          bestBox = {
            left: l,
            top: topExtent,
            right: rightExtent,
            bottom: b,
            score,
          };
        }
      }
    }
  }

  if (!bestBox || bestBox.score < 0.5) return null;

  const refL = refineSpineX(bestBox.left, bestBox.top, bestBox.bottom);
  const refR = refineSpineX(bestBox.right, bestBox.top, bestBox.bottom);
  const refT = refineSpineY(bestBox.top, bestBox.left, bestBox.right);
  const refB = refineSpineY(bestBox.bottom, bestBox.left, bestBox.right);

  const leftPx = refL * stride + 0.5 * stride;
  const rightPx = refR * stride + 0.5 * stride;
  const topPx = refT * stride + 0.5 * stride;
  const bottomPx = refB * stride + 0.5 * stride;

  return {
    rect: {
      x: leftPx,
      y: topPx,
      width: Math.max(1, rightPx - leftPx),
      height: Math.max(1, bottomPx - topPx),
    },
    confidence: Math.max(0, Math.min(1, bestBox.score)),
    proposedPins: {
      x1: { px: leftPx, py: bottomPx },
      x2: { px: rightPx, py: bottomPx },
      y1: { px: leftPx, py: bottomPx },
      y2: { px: leftPx, py: topPx },
    },
  };
}

/** Estimate periodic spacing via 1D RANSAC / pairwise gap voting */
function estimatePeriodicSpacing(positions: number[], minSpan: number): number | undefined {
  if (positions.length < 2) return undefined;
  const sorted = positions.slice().sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i]! - sorted[i - 1]!;
    if (d >= minSpan) diffs.push(d);
  }
  if (diffs.length === 0) return undefined;

  let bestSpacing = diffs[0]!;
  let bestScore = -1;

  for (const cand of diffs) {
    // Also test half-period in case one grid line was completely hidden behind a legend
    for (const step of [cand, cand * 0.5]) {
      if (step < minSpan) continue;
      let score = 0;
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          const ratio = (sorted[j]! - sorted[i]!) / step;
          const err = Math.abs(ratio - Math.round(ratio)) * step;
          if (err <= 2.5) score++;
        }
      }
      if (score > bestScore || (score === bestScore && step > bestSpacing)) {
        bestScore = score;
        bestSpacing = step;
      }
    }
  }

  // Refine spacing using inlier adjacent gaps
  const inliers = diffs.filter(
    (d) => Math.abs(d / bestSpacing - Math.round(d / bestSpacing)) * bestSpacing <= 2.5,
  );
  if (inliers.length > 0) {
    let sumStep = 0;
    let sumMult = 0;
    for (const d of inliers) {
      const m = Math.max(1, Math.round(d / bestSpacing));
      sumStep += d;
      sumMult += m;
    }
    return sumStep / sumMult;
  }
  return bestSpacing;
}

/**
 * Detect vertical, horizontal, and slightly-tilted grid lines (even when partially occluded
 * by legends!) and remove them via curve-preserving directional inpainting.
 */
export function removeGridSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxTiltDeg = 2.5,
  plotBox?: RectPx,
): GridRemovalResult {
  const out = new Uint8ClampedArray(rgba);
  if (width < 16 || height < 16) {
    return {
      cleanedRgba: out.buffer,
      width,
      height,
      detectedAngleDeg: 0,
      removedPixelCount: 0,
    };
  }

  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(bgRgb);

  const detectedBox = plotBox ?? detectPlotBoxSync(rgba, width, height)?.rect;
  const roiX0 = Math.max(2, Math.floor(detectedBox ? detectedBox.x + 3 : 2));
  const roiY0 = Math.max(2, Math.floor(detectedBox ? detectedBox.y + 3 : 2));
  const roiX1 = Math.min(
    width - 3,
    Math.ceil(detectedBox ? detectedBox.x + detectedBox.width - 3 : width - 3),
  );
  const roiY1 = Math.min(
    height - 3,
    Math.ceil(detectedBox ? detectedBox.y + detectedBox.height - 3 : height - 3),
  );
  const roiW = roiX1 - roiX0 + 1;
  const roiH = roiY1 - roiY0 + 1;

  if (roiW < 12 || roiH < 12) {
    return {
      cleanedRgba: out.buffer,
      width,
      height,
      detectedAngleDeg: 0,
      removedPixelCount: 0,
    };
  }

  // Precompute per-pixel Delta-E from background inside ROI
  const bgDist = new Float32Array(width * height);
  for (let y = Math.max(0, roiY0 - 3); y <= Math.min(height - 1, roiY1 + 3); y++) {
    const row = y * width;
    for (let x = Math.max(0, roiX0 - 3); x <= Math.min(width - 1, roiX1 + 3); x++) {
      const off = (row + x) * 4;
      const [L, a, b] = rgbBytesToLabTuple(rgba[off]!, rgba[off + 1]!, rgba[off + 2]!);
      bgDist[row + x] = Math.hypot(L - bgLab.L, a - bgLab.a, b - bgLab.b);
    }
  }

  // Thin vertical and thin horizontal candidate maps (excludes thick solid shapes & legend interiors)
  const thinV = new Uint8Array(width * height);
  const thinH = new Uint8Array(width * height);
  const gridMinDe = 5;

  for (let y = roiY0; y <= roiY1; y++) {
    const row = y * width;
    for (let x = roiX0; x <= roiX1; x++) {
      const d = bgDist[row + x]!;
      if (d < gridMinDe) continue;

      // Thin vertical candidate: differs from background, flanked by near-background at +-2..3 px horizontally
      const leftBg = Math.min(bgDist[row + x - 2]!, bgDist[row + x - 3]!);
      const rightBg = Math.min(bgDist[row + x + 2]!, bgDist[row + x + 3]!);
      if (leftBg < d * 0.65 && rightBg < d * 0.65) {
        thinV[row + x] = 1;
      }

      // Thin horizontal candidate: flanked by near-background at +-2..3 px vertically
      const upBg = Math.min(
        bgDist[(y - 2) * width + x]!,
        bgDist[(y - 3) * width + x]!,
      );
      const dnBg = Math.min(
        bgDist[(y + 2) * width + x]!,
        bgDist[(y + 3) * width + x]!,
      );
      if (upBg < d * 0.65 && dnBg < d * 0.65) {
        thinH[row + x] = 1;
      }
    }
  }

  // Step 1: Tilt angle search by maximizing squared projection energy
  const projectScoreForAngle = (angleDeg: number): {
    energy: number;
    projX: Float64Array;
    projY: Float64Array;
  } => {
    const tanA = Math.tan((angleDeg * Math.PI) / 180);
    const projX = new Float64Array(roiW);
    const projY = new Float64Array(roiH);
    const cy = 0.5 * (roiY0 + roiY1);
    const cx = 0.5 * (roiX0 + roiX1);

    for (let y = roiY0; y <= roiY1; y++) {
      const row = y * width;
      const shiftX = (y - cy) * tanA;
      for (let x = roiX0; x <= roiX1; x++) {
        if (thinV[row + x]! !== 0) {
          const u = Math.round(x - shiftX - roiX0);
          if (u >= 0 && u < roiW) projX[u] = projX[u]! + 1;
        }
        if (thinH[row + x]! !== 0) {
          const v = Math.round(y + (x - cx) * tanA - roiY0);
          if (v >= 0 && v < roiH) projY[v] = projY[v]! + 1;
        }
      }
    }

    let energy = 0;
    for (let i = 0; i < roiW; i++) energy += projX[i]! * projX[i]!;
    for (let i = 0; i < roiH; i++) energy += projY[i]! * projY[i]!;
    return { energy, projX, projY };
  };

  let bestAngle = 0;
  let bestProj = projectScoreForAngle(0);

  if (maxTiltDeg > 0.05) {
    const limit = Math.min(10, Math.abs(maxTiltDeg));
    // Coarse sweep (0.25 deg)
    for (let ang = -limit; ang <= limit + 1e-6; ang += 0.25) {
      if (Math.abs(ang) < 1e-6) continue;
      const res = projectScoreForAngle(ang);
      if (res.energy > bestProj.energy * 1.03) {
        bestProj = res;
        bestAngle = ang;
      }
    }
    // Fine sweep around bestAngle (0.05 deg)
    const centerAng = bestAngle;
    for (let ang = centerAng - 0.25; ang <= centerAng + 0.25 + 1e-6; ang += 0.05) {
      if (Math.abs(ang) > limit + 1e-6) continue;
      const res = projectScoreForAngle(ang);
      if (res.energy > bestProj.energy) {
        bestProj = res;
        bestAngle = ang;
      }
    }
  }

  // Step 2: Detect direct grid line positions + infer legend-occluded periodic lines!
  const detectLines = (
    proj: Float64Array,
    spanLen: number,
  ): { lines: number[]; spacing: number | undefined } => {
    // 3-tap sum captures 2-px thick or slightly anti-aliased grid lines cleanly
    const agg = new Float64Array(proj.length);
    for (let i = 0; i < proj.length; i++) {
      agg[i] =
        (i > 0 ? proj[i - 1]! : 0) +
        proj[i]! +
        (i + 1 < proj.length ? proj[i + 1]! : 0);
    }

    // Low 22% direct threshold catches grid lines even when a legend covers 40-50% of their span
    const directThresh = Math.max(8, spanLen * 0.22);
    const directLines: number[] = [];
    const minLineSep = 8;

    const cands: Array<{ idx: number; val: number }> = [];
    for (let i = 2; i < proj.length - 2; i++) {
      const v = agg[i]!;
      if (v >= directThresh && v >= agg[i - 1]! && v >= agg[i + 1]!) {
        cands.push({ idx: i, val: v });
      }
    }
    cands.sort((a, b) => b.val - a.val);
    for (const c of cands) {
      if (directLines.every((p) => Math.abs(p - c.idx) >= minLineSep)) {
        directLines.push(c.idx);
      }
    }
    directLines.sort((a, b) => a - b);

    const spacing = estimatePeriodicSpacing(directLines, Math.max(10, minLineSep));

    // Periodic recovery pass: recover any line on the regular grid lattice whose span
    // was heavily occluded by a legend box (so its score was 10%-22% of spanLen)
    if (spacing !== undefined && directLines.length >= 2) {
      const recoveredThresh = Math.max(5, spanLen * 0.1);
      const anchor = directLines[0]!;
      const kMin = Math.floor(-anchor / spacing);
      const kMax = Math.ceil((proj.length - 1 - anchor) / spacing);

      for (let k = kMin; k <= kMax; k++) {
        const pred = Math.round(anchor + k * spacing);
        if (pred < 3 || pred >= proj.length - 3) continue;
        if (directLines.some((p) => Math.abs(p - pred) < minLineSep * 0.7)) continue;

        let localBest = pred;
        let localMax = 0;
        for (let off = -2; off <= 2; off++) {
          const idx = pred + off;
          if (idx >= 1 && idx < proj.length - 1 && agg[idx]! > localMax) {
            localMax = agg[idx]!;
            localBest = idx;
          }
        }
        if (localMax >= recoveredThresh) {
          directLines.push(localBest);
        }
      }
      directLines.sort((a, b) => a - b);
    }

    return { lines: directLines, spacing };
  };

  const vDetected = detectLines(bestProj.projX, roiH);
  const hDetected = detectLines(bestProj.projY, roiW);

  // Step 3: Estimate characteristic grid-line RGB color from detected grid pixels
  const tanA = Math.tan((bestAngle * Math.PI) / 180);
  const cy = 0.5 * (roiY0 + roiY1);
  const cx = 0.5 * (roiX0 + roiX1);

  const isVGrid = new Uint8Array(width * height);
  const isHGrid = new Uint8Array(width * height);

  const sampleGridR: number[] = [];
  const sampleGridG: number[] = [];
  const sampleGridB: number[] = [];

  for (const u of vDetected.lines) {
    for (let y = roiY0; y <= roiY1; y++) {
      const xCenter = Math.round(roiX0 + u + (y - cy) * tanA);
      for (let dx = -1; dx <= 1; dx++) {
        const x = xCenter + dx;
        if (x < roiX0 || x > roiX1) continue;
        const idx = y * width + x;
        if (bgDist[idx]! >= gridMinDe) {
          isVGrid[idx] = 1;
          if (thinV[idx]! !== 0 && sampleGridR.length < 4000) {
            const off = idx * 4;
            sampleGridR.push(rgba[off]!);
            sampleGridG.push(rgba[off + 1]!);
            sampleGridB.push(rgba[off + 2]!);
          }
        }
      }
    }
  }

  for (const v of hDetected.lines) {
    for (let x = roiX0; x <= roiX1; x++) {
      const yCenter = Math.round(roiY0 + v - (x - cx) * tanA);
      for (let dy = -1; dy <= 1; dy++) {
        const y = yCenter + dy;
        if (y < roiY0 || y > roiY1) continue;
        const idx = y * width + x;
        if (bgDist[idx]! >= gridMinDe) {
          isHGrid[idx] = 1;
          if (thinH[idx]! !== 0 && sampleGridR.length < 8000) {
            const off = idx * 4;
            sampleGridR.push(rgba[off]!);
            sampleGridG.push(rgba[off + 1]!);
            sampleGridB.push(rgba[off + 2]!);
          }
        }
      }
    }
  }

  // Median grid color (protects high-contrast dark/chromatic curves & legend text from erasure!)
  const medianInt = (arr: number[], fallback: number): number => {
    if (arr.length === 0) return fallback;
    arr.sort((a, b) => a - b);
    return arr[arr.length >> 1]!;
  };
  const gridRgb = {
    r: medianInt(sampleGridR, 210),
    g: medianInt(sampleGridG, 210),
    b: medianInt(sampleGridB, 210),
  };
  const gridLab = rgbToLab(gridRgb);
  const gridBgDe = Math.hypot(
    gridLab.L - bgLab.L,
    gridLab.a - bgLab.a,
    gridLab.b - bgLab.b,
  );

  // Step 4: Curve-Preserving Directional Inpainting
  let removedPixelCount = 0;

  for (let y = roiY0; y <= roiY1; y++) {
    const row = y * width;
    for (let x = roiX0; x <= roiX1; x++) {
      const idx = row + x;
      const inV = isVGrid[idx]! !== 0;
      const inH = isHGrid[idx]! !== 0;
      if (!inV && !inH) continue;

      const off = idx * 4;
      const pr = rgba[off]!;
      const pg = rgba[off + 1]!;
      const pb = rgba[off + 2]!;
      const [pL, pA, pB] = rgbBytesToLabTuple(pr, pg, pb);
      const distToGrid = Math.hypot(pL - gridLab.L, pA - gridLab.a, pB - gridLab.b);

      // Select orthogonal flanking neighbor coordinates (or diagonal at H+V intersections)
      let xA = x;
      let yA = y;
      let xB = x;
      let yB = y;

      if (inV && !inH) {
        xA = Math.max(0, x - 2);
        xB = Math.min(width - 1, x + 2);
      } else if (inH && !inV) {
        yA = Math.max(0, y - 2);
        yB = Math.min(height - 1, y + 2);
      } else {
        // Intersection of horizontal and vertical grid lines: use diagonal flanks
        xA = Math.max(0, x - 2);
        yA = Math.max(0, y - 2);
        xB = Math.min(width - 1, x + 2);
        yB = Math.min(height - 1, y + 2);
      }

      const offA = (yA * width + xA) * 4;
      const offB = (yB * width + xB) * 4;
      const deA = bgDist[yA * width + xA]!;
      const deB = bgDist[yB * width + xB]!;

      // Case 1: Both flanks are near background -> clean grid pixel, inpaint from flanks
      if (deA < 10 && deB < 10) {
        // Guard against erasing an isolated high-contrast chromatic/dark dot sitting on the grid
        if (distToGrid > Math.max(22, gridBgDe * 0.9) && bgDist[idx]! > gridBgDe + 18) {
          continue;
        }
        out[off] = Math.round(0.5 * (rgba[offA]! + rgba[offB]!));
        out[off + 1] = Math.round(0.5 * (rgba[offA + 1]! + rgba[offB + 1]!));
        out[off + 2] = Math.round(0.5 * (rgba[offA + 2]! + rgba[offB + 2]!));
        removedPixelCount++;
        continue;
      }

      // Case 2: Both flanks are strong curve ink of similar color -> curve crosses grid!
      const [aL, aA, aB] = rgbBytesToLabTuple(rgba[offA]!, rgba[offA + 1]!, rgba[offA + 2]!);
      const [bL, bA, bB] = rgbBytesToLabTuple(rgba[offB]!, rgba[offB + 1]!, rgba[offB + 2]!);
      const flankDiff = Math.hypot(aL - bL, aA - bA, aB - bB);
      if (deA >= 12 && deB >= 12 && flankDiff < 25) {
        // If current pixel is closer to grid color than curve color, restore curve color smoothly
        const distToCurve = Math.hypot(
          pL - 0.5 * (aL + bL),
          pA - 0.5 * (aA + bA),
          pB - 0.5 * (aB + bB),
        );
        if (distToGrid < distToCurve) {
          out[off] = Math.round(0.5 * (rgba[offA]! + rgba[offB]!));
          out[off + 1] = Math.round(0.5 * (rgba[offA + 1]! + rgba[offB + 1]!));
          out[off + 2] = Math.round(0.5 * (rgba[offA + 2]! + rgba[offB + 2]!));
          removedPixelCount++;
        }
        continue;
      }

      // Case 3: One flank is background and pixel closely matches grid color (not legend text/border)
      if ((deA < 10 || deB < 10) && distToGrid < Math.max(12, gridBgDe * 0.45)) {
        const bgOff = deA < deB ? offA : offB;
        out[off] = rgba[bgOff]!;
        out[off + 1] = rgba[bgOff + 1]!;
        out[off + 2] = rgba[bgOff + 2]!;
        removedPixelCount++;
      }
    }
  }

  return {
    cleanedRgba: out.buffer,
    width,
    height,
    detectedAngleDeg: bestAngle,
    xSpacingPx: vDetected.spacing,
    ySpacingPx: hDetected.spacing,
    removedPixelCount,
  };
}

/**
 * Post-extraction QA audit checking whether digitized points sit on foreground ink,
 * flagging sudden vertical jumps over empty paper, and locating uncovered ink segments.
 */
export function runInkCheckSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  points: Array<{ id: string; px: number; py: number }>,
  colorFilter: ColorFilterConfig,
  plotBox?: RectPx,
): InkCheckReport {
  const total = width * height;
  if (total === 0) {
    return {
      inkExplainedRatio: 1,
      offInkPointIds: [],
      jumpPointIds: [],
      unexplainedRegions: [],
      warnings: [],
    };
  }

  const compiled = compileColorFilter(colorFilter);
  const x0 = Math.max(0, Math.floor(plotBox ? plotBox.x : 0));
  const y0 = Math.max(0, Math.floor(plotBox ? plotBox.y : 0));
  const x1 = Math.min(
    width - 1,
    Math.ceil(plotBox ? plotBox.x + plotBox.width : width - 1),
  );
  const y1 = Math.min(
    height - 1,
    Math.ceil(plotBox ? plotBox.y + plotBox.height : height - 1),
  );

  const fgMask = new Uint8Array(total);
  let totalInk = 0;

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      const off = idx * 4;
      if (
        matchesCompiledFilter(
          rgba[off]!,
          rgba[off + 1]!,
          rgba[off + 2]!,
          rgba[off + 3]!,
          compiled,
        ).match
      ) {
        fgMask[idx] = 1;
        totalInk++;
      }
    }
  }

  // 1. Check each digitized point sits within 3 px of foreground ink
  const offInkPointIds: string[] = [];
  for (const pt of points) {
    const px = Math.round(pt.px);
    const py = Math.round(pt.py);
    let onInk = false;
    for (let dy = -3; dy <= 3 && !onInk; dy++) {
      const ny = py + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -3; dx <= 3; dx++) {
        const nx = px + dx;
        if (nx < 0 || nx >= width) continue;
        if (fgMask[ny * width + nx]! !== 0) {
          onInk = true;
          break;
        }
      }
    }
    if (!onInk) offInkPointIds.push(pt.id);
  }

  // 2. Check sudden vertical jumps over empty white space
  const jumpPointIds: string[] = [];
  const boxH = Math.max(1, y1 - y0);
  const jumpThreshY = Math.max(25, boxH * 0.16);
  const sortedPts = points.slice().sort((a, b) => a.px - b.px);

  for (let i = 1; i < sortedPts.length; i++) {
    const prev = sortedPts[i - 1]!;
    const curr = sortedPts[i]!;
    const dy = Math.abs(curr.py - prev.py);
    const dx = Math.abs(curr.px - prev.px);
    if (dy > jumpThreshY && dx < dy * 1.5) {
      // Sample line segment between prev and curr
      const steps = Math.max(8, Math.ceil(Math.hypot(dx, dy)));
      let inkHits = 0;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const sx = Math.round(prev.px + t * (curr.px - prev.px));
        const sy = Math.round(prev.py + t * (curr.py - prev.py));
        let near = false;
        for (let oy = -2; oy <= 2 && !near; oy++) {
          const ny = sy + oy;
          if (ny < 0 || ny >= height) continue;
          for (let ox = -2; ox <= 2; ox++) {
            const nx = sx + ox;
            if (nx < 0 || nx >= width) continue;
            if (fgMask[ny * width + nx]! !== 0) {
              near = true;
              break;
            }
          }
        }
        if (near) inkHits++;
      }
      if (inkHits / (steps - 1) < 0.25) {
        jumpPointIds.push(curr.id);
      }
    }
  }

  // 3. Rasterize dilated point coverage & connect adjacent nearby points
  const covered = new Uint8Array(total);
  const coverRadius = 6;
  const coverR2 = coverRadius * coverRadius;

  const stampDisc = (cx: number, cy: number): void => {
    const lx0 = Math.max(x0, Math.floor(cx - coverRadius));
    const lx1 = Math.min(x1, Math.ceil(cx + coverRadius));
    const ly0 = Math.max(y0, Math.floor(cy - coverRadius));
    const ly1 = Math.min(y1, Math.ceil(cy + coverRadius));
    for (let y = ly0; y <= ly1; y++) {
      const row = y * width;
      const dy = y + 0.5 - cy;
      for (let x = lx0; x <= lx1; x++) {
        const dx = x + 0.5 - cx;
        if (dx * dx + dy * dy <= coverR2) {
          covered[row + x] = 1;
        }
      }
    }
  };

  for (let i = 0; i < sortedPts.length; i++) {
    const p = sortedPts[i]!;
    stampDisc(p.px, p.py);
    if (i > 0) {
      const prev = sortedPts[i - 1]!;
      const dist = Math.hypot(p.px - prev.px, p.py - prev.py);
      if (dist <= 35 && dist > 3) {
        const steps = Math.ceil(dist / 3);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          stampDisc(prev.px + t * (p.px - prev.px), prev.py + t * (p.py - prev.py));
        }
      }
    }
  }

  let explainedInk = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      if (fgMask[idx]! !== 0 && covered[idx]! !== 0) {
        explainedInk++;
      }
    }
  }

  const inkExplainedRatio = totalInk > 0 ? explainedInk / totalInk : 1;

  // 4. Connected components of unexplained foreground ink
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const regions: Array<{ rect: RectPx; area: number }> = [];

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const start = row + x;
      if (fgMask[start]! === 0 || covered[start]! !== 0 || visited[start]! !== 0) {
        continue;
      }
      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++]!;
        area++;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < x0 || nx > x1) continue;
            const nIdx = ny * width + nx;
            if (fgMask[nIdx]! !== 0 && covered[nIdx]! === 0 && visited[nIdx]! === 0) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      if (area >= 16) {
        regions.push({
          rect: {
            x: minX,
            y: minY,
            width: maxX - minX + 1,
            height: maxY - minY + 1,
          },
          area,
        });
      }
    }
  }

  regions.sort((a, b) => b.area - a.area);
  const unexplainedRegions = regions.slice(0, 10).map((r) => r.rect);

  const warnings: string[] = [];
  if (offInkPointIds.length > 0) {
    warnings.push(
      `${offInkPointIds.length} extracted point(s) do not sit on matching foreground ink.`,
    );
  }
  if (jumpPointIds.length > 0) {
    warnings.push(
      `${jumpPointIds.length} abrupt vertical jump(s) detected across empty background.`,
    );
  }
  if (totalInk > 20 && inkExplainedRatio < 0.75) {
    warnings.push(
      `Only ${(inkExplainedRatio * 100).toFixed(0)}% of matched curve ink is covered (${unexplainedRegions.length} uncovered region(s)).`,
    );
  }

  return {
    inkExplainedRatio,
    offInkPointIds,
    jumpPointIds,
    unexplainedRegions,
    warnings,
  };
}
