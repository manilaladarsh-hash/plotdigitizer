/**
 * Error-Bar Whisker & T-Cap Detector + Box-Plot Geometry Detector
 * Scans +/-Y (and optional +/-X) stems outside `markerRadiusPx`, tolerates <=2px
 * anti-aliasing gaps, locks onto perpendicular T-caps or stem ends with sub-pixel
 * accuracy, and falls back to symmetric mirroring only when one side is occluded.
 */

import type { BoxPlotGeometry, PixelPoint } from '../../types/domain.ts';
import type { ErrorBarDetectionItem } from '../../types/worker.ts';
import { estimateBackgroundRgb, rgbBytesToLabTuple, rgbToLab } from './colorSpace.ts';

interface SideScanResult {
  endCoord: number; // Sub-pixel Y (for vertical) or X (for horizontal)
  foundCap: boolean;
  confidence: number;
  occluded: boolean;
}

function pixelDeltaE(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  bgL: number,
  bgA: number,
  bgB: number,
): number {
  if (x < 0 || x >= width || y < 0 || y >= height) return 0;
  const off = (y * width + x) * 4;
  const alpha = rgba[off + 3] ?? 255;
  let r = rgba[off]!;
  let g = rgba[off + 1]!;
  let b = rgba[off + 2]!;
  if (alpha < 255) {
    const f = alpha / 255;
    r = Math.round(r * f + 255 * (1 - f));
    g = Math.round(g * f + 255 * (1 - f));
    b = Math.round(b * f + 255 * (1 - f));
  }
  const [L, la, lb] = rgbBytesToLabTuple(r, g, b);
  return Math.hypot(L - bgL, la - bgA, lb - bgB);
}

/**
 * Scan one whisker side along a cardinal axis (`axis === 'y'` or `'x'`),
 * `dir` = -1 (up/left) or +1 (down/right).
 */
function scanWhiskerSide(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  axis: 'y' | 'x',
  dir: -1 | 1,
  markerRadiusPx: number,
  maxWhiskerPx: number,
  bgL: number,
  bgA: number,
  bgB: number,
): SideScanResult | null {
  const inkThresh = 16;
  const startD = Math.max(1, Math.ceil(markerRadiusPx));
  const maxD = Math.max(startD + 2, Math.ceil(maxWhiskerPx));

  const getContrast = (along: number, across: number): number => {
    const x = axis === 'y' ? across : along;
    const y = axis === 'y' ? along : across;
    return pixelDeltaE(rgba, width, height, x, y, bgL, bgA, bgB);
  };

  const baseAlong = Math.floor(axis === 'y' ? cy : cx);
  const baseAcross = Math.floor(axis === 'y' ? cx : cy);

  // Locate stem column/row just outside markerRadiusPx (allowing +/-2px centering jitter & 2px AA gap)
  let stemAcross = baseAcross;
  let stemFoundAt = -1;
  let bestScore = 0;

  for (let d = startD; d <= Math.min(maxD, startD + 4); d++) {
    const along = baseAlong + dir * d;
    for (let off = -2; off <= 2; off++) {
      const acr = baseAcross + off;
      const de = getContrast(along, acr);
      if (de > inkThresh) {
        const score = de - Math.abs(off) * 4;
        if (score > bestScore) {
          bestScore = score;
          stemAcross = acr;
          stemFoundAt = d;
        }
      }
    }
    if (stemFoundAt !== -1) break;
  }

  if (stemFoundAt === -1) {
    return null;
  }

  // Measure horizontal/vertical contiguous ink run around `stemAcross` at position `along`
  const measureCrossSpan = (
    along: number,
    centerAcross: number,
  ): { width: number; leftExt: number; rightExt: number; center: number; peakDe: number } => {
    // Allow 1-px lateral shift of stem if slightly tilted
    let seed = centerAcross;
    let peak = getContrast(along, seed);
    if (peak <= inkThresh) {
      const pL = getContrast(along, seed - 1);
      const pR = getContrast(along, seed + 1);
      if (pL > peak && pL > inkThresh) {
        seed = centerAcross - 1;
        peak = pL;
      } else if (pR > peak && pR > inkThresh) {
        seed = centerAcross + 1;
        peak = pR;
      }
    }
    if (peak <= inkThresh) {
      return { width: 0, leftExt: 0, rightExt: 0, center: centerAcross, peakDe: 0 };
    }

    let left = seed;
    while (left > 0 && seed - left < 24 && getContrast(along, left - 1) > inkThresh) {
      left--;
    }
    let right = seed;
    const maxAcr = (axis === 'y' ? width : height) - 1;
    while (right < maxAcr && right - seed < 24 && getContrast(along, right + 1) > inkThresh) {
      right++;
    }
    return {
      width: right - left + 1,
      leftExt: seed - left,
      rightExt: right - seed,
      center: 0.5 * (left + right),
      peakDe: peak,
    };
  };

  // Estimate stem thickness from initial 3 steps
  const initWidths: number[] = [];
  for (let d = stemFoundAt; d <= Math.min(maxD, stemFoundAt + 3); d++) {
    const sp = measureCrossSpan(baseAlong + dir * d, stemAcross);
    if (sp.width > 0 && sp.width <= 6) initWidths.push(sp.width);
  }
  initWidths.sort((a, b) => a - b);
  const stemWidth = initWidths.length > 0 ? initWidths[initWidths.length >> 1]! : 1;

  // Check if immediately occluded by a huge non-stem blob (> 14 px wide right outside marker)
  const firstSpan = measureCrossSpan(baseAlong + dir * stemFoundAt, stemAcross);
  if (firstSpan.width > 18) {
    return {
      endCoord: (axis === 'y' ? cy : cx) + dir * startD,
      foundCap: false,
      confidence: 0,
      occluded: true,
    };
  }

  let gapRun = 0;
  let lastInkAlong = baseAlong + dir * stemFoundAt;
  let stemSteps = 0;
  let capStartAlong = -1;
  let capEndAlong = -1;
  let runningAcross = stemAcross;

  for (let d = stemFoundAt; d <= maxD; d++) {
    const along = baseAlong + dir * d;
    const span = measureCrossSpan(along, Math.round(runningAcross));

    if (span.width === 0) {
      gapRun++;
      // Tolerate <= 2px anti-aliasing gaps
      if (gapRun > 2) break;
      continue;
    }

    gapRun = 0;
    lastInkAlong = along;

    // Detect perpendicular T-cap: symmetric expansion wider than stem by >= 2px and total >= 4px
    const isCapRow =
      span.width >= Math.max(4, stemWidth + 2) &&
      span.width <= 36 &&
      span.leftExt >= 1 &&
      span.rightExt >= 1;

    if (isCapRow) {
      // Verify it's a cap (not an infinite solid box / plot frame) by checking thickness <= 5px
      capStartAlong = along;
      capEndAlong = along;
      let capRows = 1;
      let nextD = d + 1;
      while (nextD <= maxD && capRows <= 6) {
        const nAlong = baseAlong + dir * nextD;
        const nSpan = measureCrossSpan(nAlong, Math.round(runningAcross));
        if (nSpan.width >= Math.max(4, stemWidth + 2) && nSpan.width <= 36) {
          capEndAlong = nAlong;
          capRows++;
          nextD++;
        } else {
          break;
        }
      }

      if (capRows <= 5) {
        // Compute contrast-weighted sub-pixel center of the T-cap along the whisker axis
        const minA = Math.min(capStartAlong, capEndAlong) - 1;
        const maxA = Math.max(capStartAlong, capEndAlong) + 1;
        let sumW = 0;
        let sumCoord = 0;
        const capHalf = Math.min(12, Math.floor(span.width / 2));
        for (let a = minA; a <= maxA; a++) {
          let rowW = 0;
          for (let off = -capHalf; off <= capHalf; off++) {
            const de = getContrast(a, Math.round(runningAcross) + off);
            if (de > inkThresh * 0.6) rowW += de;
          }
          if (rowW > 0) {
            sumW += rowW;
            sumCoord += (a + 0.5) * rowW;
          }
        }
        const subCoord =
          sumW > 0 ? sumCoord / sumW : 0.5 * (capStartAlong + capEndAlong) + 0.5;
        return {
          endCoord: subCoord,
          foundCap: true,
          confidence: 0.95,
          occluded: false,
        };
      }
      // Hit a thick solid object/box -> likely occluded
      return {
        endCoord: along + 0.5,
        foundCap: false,
        confidence: 0.25,
        occluded: true,
      };
    }

    stemSteps++;
    // Gently track stem across-axis center
    if (Math.abs(span.center - runningAcross) <= 1.5) {
      runningAcross = 0.7 * runningAcross + 0.3 * span.center;
    }
  }

  if (stemSteps < 2) {
    return null;
  }

  // Stem ended cleanly without a T-cap: refine tip sub-pixel position
  const tipDe = getContrast(lastInkAlong, Math.round(runningAcross));
  const nextDe = getContrast(lastInkAlong + dir, Math.round(runningAcross));
  const frac = tipDe > 1e-6 ? Math.min(0.5, (nextDe / tipDe) * 0.5) : 0;
  return {
    endCoord: lastInkAlong + 0.5 + dir * frac,
    foundCap: false,
    confidence: 0.75,
    occluded: false,
  };
}

/**
 * Detect vertical (+/-Y) and optional horizontal (+/-X) error bars for a set of points.
 */
export function detectErrorBarsSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  points: Array<{ id: string; px: number; py: number }>,
  markerRadiusPx: number,
  maxWhiskerPx: number,
  detectHorizontal = false,
): ErrorBarDetectionItem[] {
  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(bgRgb);

  const items: ErrorBarDetectionItem[] = [];

  for (const pt of points) {
    const up = scanWhiskerSide(
      rgba,
      width,
      height,
      pt.px,
      pt.py,
      'y',
      -1,
      markerRadiusPx,
      maxWhiskerPx,
      bgLab.L,
      bgLab.a,
      bgLab.b,
    );
    const down = scanWhiskerSide(
      rgba,
      width,
      height,
      pt.px,
      pt.py,
      'y',
      1,
      markerRadiusPx,
      maxWhiskerPx,
      bgLab.L,
      bgLab.a,
      bgLab.b,
    );

    let yTopPy = up && !up.occluded ? up.endCoord : undefined;
    let yBottomPy = down && !down.occluded ? down.endCoord : undefined;
    let mirrored = false;

    // Symmetric fallback only when one side is occluded/obscured and the opposite side succeeded
    if (yTopPy !== undefined && yBottomPy === undefined && down?.occluded) {
      yBottomPy = pt.py + (pt.py - yTopPy);
      mirrored = true;
    } else if (yBottomPy !== undefined && yTopPy === undefined && up?.occluded) {
      yTopPy = pt.py - (yBottomPy - pt.py);
      mirrored = true;
    }

    let xLeftPx: number | undefined;
    let xRightPx: number | undefined;
    let leftRes: SideScanResult | null = null;
    let rightRes: SideScanResult | null = null;

    if (detectHorizontal) {
      leftRes = scanWhiskerSide(
        rgba,
        width,
        height,
        pt.px,
        pt.py,
        'x',
        -1,
        markerRadiusPx,
        maxWhiskerPx,
        bgLab.L,
        bgLab.a,
        bgLab.b,
      );
      rightRes = scanWhiskerSide(
        rgba,
        width,
        height,
        pt.px,
        pt.py,
        'x',
        1,
        markerRadiusPx,
        maxWhiskerPx,
        bgLab.L,
        bgLab.a,
        bgLab.b,
      );
      xLeftPx = leftRes && !leftRes.occluded ? leftRes.endCoord : undefined;
      xRightPx = rightRes && !rightRes.occluded ? rightRes.endCoord : undefined;

      if (xLeftPx !== undefined && xRightPx === undefined && rightRes?.occluded) {
        xRightPx = pt.px + (pt.px - xLeftPx);
        mirrored = true;
      } else if (xRightPx !== undefined && xLeftPx === undefined && leftRes?.occluded) {
        xLeftPx = pt.px - (xRightPx - pt.px);
        mirrored = true;
      }
    }

    const confs: number[] = [];
    if (up && !up.occluded) confs.push(up.confidence);
    if (down && !down.occluded) confs.push(down.confidence);
    if (leftRes && !leftRes.occluded) confs.push(leftRes.confidence);
    if (rightRes && !rightRes.occluded) confs.push(rightRes.confidence);

    const confidence =
      confs.length > 0
        ? (confs.reduce((a, b) => a + b, 0) / confs.length) * (mirrored ? 0.8 : 1)
        : 0;

    items.push({
      pointId: pt.id,
      px: pt.px,
      py: pt.py,
      yTopPy,
      yBottomPy,
      xLeftPx,
      xRightPx,
      mirrored,
      confidence,
    });
  }

  return items;
}

/**
 * Detect box-plot geometry (Q1, median, Q3, low/high whiskers) around clicked points.
 */
export function detectBoxPlotsSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  points: Array<{ id: string; px: number; py: number }>,
  orientation: 'y' | 'x',
): Array<{ pointId: string; boxPlot: BoxPlotGeometry | null }> {
  const bgRgb = estimateBackgroundRgb(rgba, width, height);
  const bgLab = rgbToLab(bgRgb);
  const results: Array<{ pointId: string; boxPlot: BoxPlotGeometry | null }> = [];

  for (const pt of points) {
    const cx = Math.round(pt.px);
    const cy = Math.round(pt.py);
    const maxScan = Math.min(200, Math.floor((orientation === 'y' ? height : width) / 2));

    // Find horizontal/vertical edge boundaries of the box around (cx, cy)
    let lowEdge = orientation === 'y' ? cy : cx;
    let highEdge = orientation === 'y' ? cy : cx;
    let foundLow = false;
    let foundHigh = false;

    const bandWidth = (along: number): number => {
      let count = 0;
      for (let off = -15; off <= 15; off++) {
        const x = orientation === 'y' ? cx + off : along;
        const y = orientation === 'y' ? along : cy + off;
        if (pixelDeltaE(rgba, width, height, x, y, bgLab.L, bgLab.a, bgLab.b) > 18) {
          count++;
        }
      }
      return count;
    };

    for (let d = 2; d <= maxScan; d++) {
      const a = (orientation === 'y' ? cy : cx) - d;
      if (bandWidth(a) >= 6) {
        lowEdge = a;
        foundLow = true;
      } else if (foundLow) {
        break;
      }
    }
    for (let d = 2; d <= maxScan; d++) {
      const a = (orientation === 'y' ? cy : cx) + d;
      if (bandWidth(a) >= 6) {
        highEdge = a;
        foundHigh = true;
      } else if (foundHigh) {
        break;
      }
    }

    if (!foundLow || !foundHigh || highEdge - lowEdge < 4) {
      results.push({ pointId: pt.id, boxPlot: null });
      continue;
    }

    // Median line: interior row/col with highest transverse contrast sum
    let medianCoord = 0.5 * (lowEdge + highEdge);
    let bestMedScore = -1;
    for (let a = lowEdge + 2; a <= highEdge - 2; a++) {
      let score = 0;
      for (let off = -10; off <= 10; off++) {
        const x = orientation === 'y' ? cx + off : a;
        const y = orientation === 'y' ? a : cy + off;
        score += pixelDeltaE(rgba, width, height, x, y, bgLab.L, bgLab.a, bgLab.b);
      }
      if (score > bestMedScore) {
        bestMedScore = score;
        medianCoord = a + 0.5;
      }
    }

    const halfBox = Math.ceil((highEdge - lowEdge) / 2);
    const midPx = orientation === 'y' ? pt.px : 0.5 * (lowEdge + highEdge);
    const midPy = orientation === 'y' ? 0.5 * (lowEdge + highEdge) : pt.py;

    const wLow = scanWhiskerSide(
      rgba,
      width,
      height,
      midPx,
      midPy,
      orientation,
      -1,
      halfBox + 1,
      maxScan,
      bgLab.L,
      bgLab.a,
      bgLab.b,
    );
    const wHigh = scanWhiskerSide(
      rgba,
      width,
      height,
      midPx,
      midPy,
      orientation,
      1,
      halfBox + 1,
      maxScan,
      bgLab.L,
      bgLab.a,
      bgLab.b,
    );

    const mkPt = (coord: number): PixelPoint =>
      orientation === 'y' ? { px: pt.px, py: coord } : { px: coord, py: pt.py };

    // In image space for vertical orientation, higher py is numerically lower Y (Q1), lower py is Q3
    const q1Coord = orientation === 'y' ? highEdge + 0.5 : lowEdge + 0.5;
    const q3Coord = orientation === 'y' ? lowEdge + 0.5 : highEdge + 0.5;
    const whLowCoord = orientation === 'y' ? wHigh?.endCoord : wLow?.endCoord;
    const whHighCoord = orientation === 'y' ? wLow?.endCoord : wHigh?.endCoord;

    results.push({
      pointId: pt.id,
      boxPlot: {
        orientation,
        q1Px: mkPt(q1Coord),
        medianPx: mkPt(medianCoord),
        q3Px: mkPt(q3Coord),
        whiskerLowPx: whLowCoord !== undefined ? mkPt(whLowCoord) : undefined,
        whiskerHighPx: whHighCoord !== undefined ? mkPt(whHighCoord) : undefined,
        q1: q1Coord,
        median: medianCoord,
        q3: q3Coord,
        whiskerLow: whLowCoord,
        whiskerHigh: whHighCoord,
      },
    });
  }

  return results;
}
