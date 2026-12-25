/**
 * Local 100% Offline Scientific Axis Tick-Label OCR, Auto Linear/Log10 Scale Detection,
 * and Multi-Panel Frame Detector (< 150ms, zero DOM, zero CDN).
 *
 * Exports:
 * - detectPlotPanelsSync(rgba, width, height): 1-4 rectangular/L-shaped panels in reading order
 * - ocrAxisTicksSync(rgba, width, height, plotBox): 4-stage tick band isolation, glyph OCR,
 *   superscript/scientific parser, and RANSAC linear/log10 monotonic axis fitter
 * - autoCalibrateWithOcrSync(rgba, width, height, panelIndex?): complete worker pipeline helper
 */

import type { PixelPoint, RectPx, RgbColor } from '../../types/domain.ts';
import type {
  AutoCalibrateResult,
  AxisOcrAxisFit,
  DetectedPlotBox,
  DetectedTickLabel,
} from '../../types/worker.ts';
import { detectPlotBoxSync } from './autoAxesAndGrid.ts';
import {
  computeRgbaFingerprint,
  estimateBackgroundRgb,
  rgbBytesToLabInto,
  rgbToLab,
} from './colorSpace.ts';
import {
  classifyGlyphPatch,
  type CharMatchCandidate,
  type GlyphLineContext,
} from './glyphTemplates.ts';

const _ocrLabScratch = new Float64Array(3);

const plotPanelsCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; panels: DetectedPlotBox[] }>
>();

const ocrAxisCache = new WeakMap<
  ArrayBufferLike,
  Map<string, { fp: number; xFit: AxisOcrAxisFit | null; yFit: AxisOcrAxisFit | null; summary: string }>
>();

function cloneDetectedBox(b: DetectedPlotBox): DetectedPlotBox {
  return {
    rect: { ...b.rect },
    confidence: b.confidence,
    proposedPins: {
      x1: { ...b.proposedPins.x1 },
      x2: { ...b.proposedPins.x2 },
      y1: { ...b.proposedPins.y1 },
      y2: { ...b.proposedPins.y2 },
    },
  };
}

function cloneAxisFit(fit: AxisOcrAxisFit | null): AxisOcrAxisFit | null {
  if (!fit) return null;
  return {
    ...fit,
    p1: { ...fit.p1 },
    p2: { ...fit.p2 },
    ticks: fit.ticks.map((t) => ({ ...t })),
  };
}

/* ============================================================================
 * 1. Multi-Panel Plot Frame Detection (`detectPlotPanelsSync`)
 * ============================================================================ */

interface Segment1D {
  coord: number;
  start: number;
  end: number;
}

interface RawPanelCandidate {
  left: number;
  top: number;
  right: number;
  bottom: number;
  score: number;
  fourSided: boolean;
  minSideOcc: number;
}

function mergeCollinearSegments(
  segments: Segment1D[],
  coordTol: number,
  gapTol: number,
): Segment1D[] {
  if (segments.length === 0) return [];
  const sorted = segments
    .slice()
    .sort((a, b) => (a.coord !== b.coord ? a.coord - b.coord : a.start - b.start));

  // Cluster by coord within coordTol, then merge overlapping/nearby intervals
  const clusters: Segment1D[][] = [];
  for (const seg of sorted) {
    const lastCluster = clusters[clusters.length - 1];
    if (lastCluster && Math.abs(seg.coord - lastCluster[0]!.coord) <= coordTol) {
      lastCluster.push(seg);
    } else {
      clusters.push([seg]);
    }
  }

  const merged: Segment1D[] = [];
  for (const group of clusters) {
    group.sort((a, b) => a.start - b.start);
    let curStart = group[0]!.start;
    let curEnd = group[0]!.end;
    let coordWeightSum = group[0]!.coord * (curEnd - curStart + 1);
    let weightSum = curEnd - curStart + 1;

    for (let i = 1; i < group.length; i++) {
      const s = group[i]!;
      if (s.start <= curEnd + gapTol) {
        if (s.end > curEnd) curEnd = s.end;
        const w = s.end - s.start + 1;
        coordWeightSum += s.coord * w;
        weightSum += w;
      } else {
        merged.push({
          coord: Math.round(coordWeightSum / weightSum),
          start: curStart,
          end: curEnd,
        });
        curStart = s.start;
        curEnd = s.end;
        const w = s.end - s.start + 1;
        coordWeightSum = s.coord * w;
        weightSum = w;
      }
    }
    merged.push({
      coord: Math.round(coordWeightSum / weightSum),
      start: curStart,
      end: curEnd,
    });
  }
  return merged;
}

function rectOverlapArea(a: RectPx, b: RectPx): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

function rectContainsStrictly(outer: RectPx, inner: RectPx, margin: number): boolean {
  return (
    inner.x >= outer.x + margin &&
    inner.y >= outer.y + margin &&
    inner.x + inner.width <= outer.x + outer.width - margin &&
    inner.y + inner.height <= outer.y + outer.height - margin
  );
}

/** Fast 256-bin perimeter + coarse-interior luminance mode (< 0.2ms, zero 32K histogram allocs) */
function estimateFastBgLuma(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  const hist = new Uint32Array(256);
  const stepX = Math.max(1, width >> 6);
  const stepY = Math.max(1, height >> 6);

  // Perimeter (weighted 2x since paper border surrounds plots)
  for (let x = 0; x < width; x += stepX) {
    const oTop = x * 4;
    const lTop = (77 * rgba[oTop]! + 150 * rgba[oTop + 1]! + 29 * rgba[oTop + 2]!) >> 8;
    hist[lTop] = hist[lTop]! + 2;
    const oBot = ((height - 1) * width + x) * 4;
    const lBot = (77 * rgba[oBot]! + 150 * rgba[oBot + 1]! + 29 * rgba[oBot + 2]!) >> 8;
    hist[lBot] = hist[lBot]! + 2;
  }
  for (let y = 0; y < height; y += stepY) {
    const oL = y * width * 4;
    const lL = (77 * rgba[oL]! + 150 * rgba[oL + 1]! + 29 * rgba[oL + 2]!) >> 8;
    hist[lL] = hist[lL]! + 2;
    const oR = (y * width + width - 1) * 4;
    const lR = (77 * rgba[oR]! + 150 * rgba[oR + 1]! + 29 * rgba[oR + 2]!) >> 8;
    hist[lR] = hist[lR]! + 2;
  }
  // Coarse interior grid
  const intStep = Math.max(4, Math.floor(Math.sqrt((width * height) / 2500)));
  for (let y = 0; y < height; y += intStep) {
    const row = y * width;
    for (let x = 0; x < width; x += intStep) {
      const o = (row + x) * 4;
      const l = (77 * rgba[o]! + 150 * rgba[o + 1]! + 29 * rgba[o + 2]!) >> 8;
      hist[l] = hist[l]! + 1;
    }
  }

  let bestBin = 255;
  let bestVal = 0;
  for (let i = 0; i < 256; i++) {
    // 3-bin smoothed mode handles subtle paper noise cleanly
    const v = (i > 0 ? hist[i - 1]! : 0) + hist[i]! + (i < 255 ? hist[i + 1]! : 0);
    if (v > bestVal) {
      bestVal = v;
      bestBin = i;
    }
  }
  return bestBin;
}

/**
 * Detect 1 to 4 distinct rectangular or L-shaped plot panels (single panel,
 * side-by-side multi-panel, 2x2 grid, or main plot + inset).
 * Excludes light gray gridlines, legend boxes, and narrow colorbars.
 * Always keeps primary plot box at `panels[0]` (main outer plot for main+inset,
 * or top-left panel in reading order for peer multi-panel layouts).
 */
export function detectPlotPanelsSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedPlotBox[] {
  if (width < 32 || height < 32) return [];

  const fp = computeRgbaFingerprint(rgba, width, height);
  const cacheKey = `${width}x${height}@${rgba.byteOffset}`;
  let bufMap = plotPanelsCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return cached.panels.map(cloneDetectedBox);
  }

  const savePanels = (panels: DetectedPlotBox[]): DetectedPlotBox[] => {
    if (!bufMap) {
      bufMap = new Map();
      plotPanelsCache.set(rgba.buffer, bufMap);
    }
    if (bufMap.size >= 8 && !bufMap.has(cacheKey)) {
      const oldest = bufMap.keys().next().value;
      if (oldest !== undefined) bufMap.delete(oldest);
    }
    bufMap.set(cacheKey, { fp, panels });
    return panels.map(cloneDetectedBox);
  };

  const stride = Math.max(1, Math.floor(Math.max(width, height) / 900));
  const sw = Math.max(1, Math.floor(width / stride));
  const sh = Math.max(1, Math.floor(height / stride));

  const bgLuma = estimateFastBgLuma(rgba, width, height);

  // Compact Uint8Array grayscale buffer (4x smaller cache footprint) + thin edge-aware spine maps
  const gray = new Uint8Array(sw * sh);
  if (stride === 1) {
    const len = sw * sh;
    for (let i = 0, o = 0; i < len; i++, o += 4) {
      gray[i] = (77 * rgba[o]! + 150 * rgba[o + 1]! + 29 * rgba[o + 2]!) >> 8;
    }
  } else {
    for (let y = 0; y < sh; y++) {
      const gRow = y * stride * width;
      const sRow = y * sw;
      for (let x = 0; x < sw; x++) {
        const off = (gRow + x * stride) * 4;
        gray[sRow + x] =
          (77 * rgba[off]! + 150 * rgba[off + 1]! + 29 * rgba[off + 2]!) >> 8;
      }
    }
  }

  const spineH = new Uint8Array(sw * sh);
  const spineV = new Uint8Array(sw * sh);
  const rowCountH = new Uint16Array(sh);
  const colCountV = new Uint16Array(sw);
  // Adaptive contrast threshold handles white paper, gray #DCDCDC/#C1C1C1 figures, and dark mode
  // while still ignoring pale gray gridlines (#E2E8F0 / #CCCCCC).
  const spineContrastThresh =
    bgLuma >= 120 ? Math.min(72, Math.max(48, Math.round(bgLuma * 0.32))) : 52;
  const edgeDeltaThresh =
    bgLuma >= 120 ? Math.min(34, Math.max(24, Math.round(bgLuma * 0.15))) : 28;

  for (let y = 2; y < sh - 2; y++) {
    const rU2 = (y - 2) * sw;
    const r0 = y * sw;
    const rD2 = (y + 2) * sw;
    let rCntH = 0;
    for (let x = 2; x < sw - 2; x++) {
      const g = gray[r0 + x]!;
      const bgDiff = g >= bgLuma ? g - bgLuma : bgLuma - g;
      if (bgDiff < spineContrastThresh) continue;

      // Must have edge contrast on at least one orthogonal side (rejects solid dark heatmap interiors!)
      const gU = gray[rU2 + x]!;
      const gD = gray[rD2 + x]!;
      const dUp = g >= gU ? g - gU : gU - g;
      const dDn = g >= gD ? g - gD : gD - g;
      if (dUp >= edgeDeltaThresh || dDn >= edgeDeltaThresh) {
        spineH[r0 + x] = 1;
        rCntH++;
      }
      const gL = gray[r0 + x - 2]!;
      const gR = gray[r0 + x + 2]!;
      const dLt = g >= gL ? g - gL : gL - g;
      const dRt = g >= gR ? g - gR : gR - g;
      if (dLt >= edgeDeltaThresh || dRt >= edgeDeltaThresh) {
        spineV[r0 + x] = 1;
        colCountV[x] = colCountV[x]! + 1;
      }
    }
    rowCountH[y] = rCntH;
  }

  const minPanelW = Math.max(60 / stride, Math.floor(sw * 0.15));
  const minPanelH = Math.max(55 / stride, Math.floor(sh * 0.15));
  const minSegX = Math.max(20, Math.floor(minPanelW * 0.85));
  const minSegY = Math.max(20, Math.floor(minPanelH * 0.85));

  // Extract contiguous dark horizontal edge runs (skip rows with < minSegX edge pixels!)
  const rawHoriz: Segment1D[] = [];
  for (let y = 2; y < sh - 2; y++) {
    if (rowCountH[y]! < minSegX) continue;
    const row = y * sw;
    let x = 2;
    while (x < sw - 2) {
      if (spineH[row + x] === 0) {
        x++;
        continue;
      }
      const start = x;
      let end = x;
      let gap = 0;
      x++;
      while (x < sw - 2) {
        if (spineH[row + x] !== 0) {
          end = x;
          gap = 0;
        } else {
          gap++;
          if (gap > 2) break;
        }
        x++;
      }
      if (end - start + 1 >= minSegX) {
        rawHoriz.push({ coord: y, start, end });
      }
    }
  }

  // Extract contiguous dark vertical edge runs (skip columns with < minSegY edge pixels!)
  const rawVert: Segment1D[] = [];
  for (let x = 2; x < sw - 2; x++) {
    if (colCountV[x]! < minSegY) continue;
    let y = 2;
    while (y < sh - 2) {
      if (spineV[y * sw + x] === 0) {
        y++;
        continue;
      }
      const start = y;
      let end = y;
      let gap = 0;
      y++;
      while (y < sh - 2) {
        if (spineV[y * sw + x] !== 0) {
          end = y;
          gap = 0;
        } else {
          gap++;
          if (gap > 2) break;
        }
        y++;
      }
      if (end - start + 1 >= minSegY) {
        rawVert.push({ coord: x, start, end });
      }
    }
  }

  const horizSegs = mergeCollinearSegments(rawHoriz, 2, 4);
  const vertSegs = mergeCollinearSegments(rawVert, 2, 4);

  // Deduplicate coordinate lists (keeping strongest longest segments if many)
  horizSegs.sort((a, b) => b.end - b.start - (a.end - a.start));
  vertSegs.sort((a, b) => b.end - b.start - (a.end - a.start));
  const hPool = horizSegs.slice(0, 28);
  const vPool = vertSegs.slice(0, 28);

  const horizOcc = (y: number, x0: number, x1: number): number => {
    if (x1 <= x0) return 0;
    let hits = 0;
    for (let x = x0; x <= x1; x++) {
      if (
        spineH[y * sw + x] !== 0 ||
        (y > 0 && spineH[(y - 1) * sw + x] !== 0) ||
        (y + 1 < sh && spineH[(y + 1) * sw + x] !== 0)
      ) {
        hits++;
      }
    }
    return hits / (x1 - x0 + 1);
  };

  const vertOcc = (x: number, y0: number, y1: number): number => {
    if (y1 <= y0) return 0;
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      if (
        spineV[y * sw + x] !== 0 ||
        (x > 0 && spineV[y * sw + x - 1] !== 0) ||
        (x + 1 < sw && spineV[y * sw + x + 1] !== 0)
      ) {
        hits++;
      }
    }
    return hits / (y1 - y0 + 1);
  };

  const refineX = (x: number, y0: number, y1: number): number => {
    let bestX = x;
    let bestHits = -1;
    for (let dx = -2; dx <= 2; dx++) {
      const cx = x + dx;
      if (cx < 0 || cx >= sw) continue;
      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        if (spineV[y * sw + cx] !== 0) hits++;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestX = cx;
      }
    }
    return bestX;
  };

  const refineY = (y: number, x0: number, x1: number): number => {
    let bestY = y;
    let bestHits = -1;
    for (let dy = -2; dy <= 2; dy++) {
      const cy = y + dy;
      if (cy < 0 || cy >= sh) continue;
      let hits = 0;
      for (let x = x0; x <= x1; x++) {
        if (spineH[cy * sw + x] !== 0) hits++;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestY = cy;
      }
    }
    return bestY;
  };

  const candidates: RawPanelCandidate[] = [];
  const totalArea = sw * sh;

  // 1) Closed 4-sided frame combinations
  for (let i = 0; i < vPool.length; i++) {
    const vA = vPool[i]!;
    for (let j = i + 1; j < vPool.length; j++) {
      const vB = vPool[j]!;
      const leftSeg = vA.coord < vB.coord ? vA : vB;
      const rightSeg = vA.coord < vB.coord ? vB : vA;
      const w = rightSeg.coord - leftSeg.coord;
      if (w < minPanelW) continue;

      const ovY0 = Math.max(leftSeg.start, rightSeg.start);
      const ovY1 = Math.min(leftSeg.end, rightSeg.end);
      if (ovY1 - ovY0 < minPanelH * 0.8) continue;

      // Filter horizontal segments that span [left, right] near [ovY0, ovY1]
      const matchingH: Segment1D[] = [];
      for (let k = 0; k < hPool.length; k++) {
        const hs = hPool[k]!;
        if (hs.start <= leftSeg.coord + 5 && hs.end >= rightSeg.coord - 5) {
          if (hs.coord >= ovY0 - 5 && hs.coord <= ovY1 + 5) {
            matchingH.push(hs);
          }
        }
      }

      for (let a = 0; a < matchingH.length; a++) {
        const hA = matchingH[a]!;
        for (let b = a + 1; b < matchingH.length; b++) {
          const hB = matchingH[b]!;
          const top = Math.min(hA.coord, hB.coord);
          const bottom = Math.max(hA.coord, hB.coord);
          const h = bottom - top;
          if (h < minPanelH) continue;

          const aspect = w / h;
          if (aspect < 0.28 || aspect > 4.2) continue;
          const areaFrac = (w * h) / totalArea;
          if (areaFrac < 0.032) continue;

          const l = leftSeg.coord;
          const r = rightSeg.coord;
          const occL = vertOcc(l, top, bottom);
          const occR = vertOcc(r, top, bottom);
          const occT = horizOcc(top, l, r);
          const occB = horizOcc(bottom, l, r);
          const minSideOcc = Math.min(occL, occR, occT, occB);
          if (occL < 0.72 || occB < 0.72 || occR < 0.68 || occT < 0.68) continue;

          const meanOcc = 0.25 * (occL + occR + occT + occB);
          const score = meanOcc * (0.78 + 0.22 * Math.sqrt(areaFrac)) + 0.14;
          candidates.push({
            left: l,
            top,
            right: r,
            bottom,
            score,
            fourSided: true,
            minSideOcc,
          });
        }
      }
    }
  }

  // 2) Open L-shaped frames (left spine + bottom spine meeting cleanly at bottom-left corner)
  for (let i = 0; i < vPool.length; i++) {
    const vL = vPool[i]!;
    for (let j = 0; j < hPool.length; j++) {
      const hB = hPool[j]!;
      // Corner check: bottom of vertical meets left end of horizontal
      if (Math.abs(vL.coord - hB.start) > 5) continue;
      if (Math.abs(hB.coord - vL.end) > 5) continue;

      const l = vL.coord;
      const r = hB.end;
      const top = vL.start;
      const bottom = hB.coord;
      const w = r - l;
      const h = bottom - top;
      if (w < minPanelW || h < minPanelH) continue;
      const aspect = w / h;
      if (aspect < 0.28 || aspect > 4.2) continue;
      const areaFrac = (w * h) / totalArea;
      if (areaFrac < 0.035) continue;

      const occL = vertOcc(l, top, bottom);
      const occB = horizOcc(bottom, l, r);
      if (occL < 0.8 || occB < 0.8) continue;

      const meanOcc = 0.5 * (occL + occB);
      const score = meanOcc * (0.72 + 0.22 * Math.sqrt(areaFrac));
      candidates.push({
        left: l,
        top,
        right: r,
        bottom,
        score,
        fourSided: false,
        minSideOcc: Math.min(occL, occB),
      });
    }
  }

  // Convert refined candidates into DetectedPlotBox objects
  interface ScoredBox {
    box: DetectedPlotBox;
    score: number;
    fourSided: boolean;
    minSideOcc: number;
  }

  const scored: ScoredBox[] = candidates.map((c) => {
    const refL = refineX(c.left, c.top, c.bottom);
    const refR = c.fourSided ? refineX(c.right, c.top, c.bottom) : c.right;
    const refT = c.fourSided ? refineY(c.top, c.left, c.right) : c.top;
    const refB = refineY(c.bottom, c.left, c.right);

    const leftPx = refL * stride + 0.5 * stride;
    const rightPx = refR * stride + 0.5 * stride;
    const topPx = refT * stride + 0.5 * stride;
    const bottomPx = refB * stride + 0.5 * stride;

    return {
      box: {
        rect: {
          x: leftPx,
          y: topPx,
          width: Math.max(1, rightPx - leftPx),
          height: Math.max(1, bottomPx - topPx),
        },
        confidence: Math.max(0, Math.min(1, c.score)),
        proposedPins: {
          x1: { px: leftPx, py: bottomPx },
          x2: { px: rightPx, py: bottomPx },
          y1: { px: leftPx, py: bottomPx },
          y2: { px: leftPx, py: topPx },
        },
      },
      score: c.score,
      fourSided: c.fourSided,
      minSideOcc: c.minSideOcc,
    };
  });

  // Fall back to detectPlotBoxSync only when fast edge-spine detector finds no dark frames
  if (scored.length === 0) {
    const primaryLegacy = detectPlotBoxSync(rgba, width, height);
    if (primaryLegacy) {
      const aspect = primaryLegacy.rect.width / Math.max(1, primaryLegacy.rect.height);
      if (aspect >= 0.25 && aspect <= 5.0) {
        scored.push({
          box: primaryLegacy,
          score: primaryLegacy.confidence * 0.96,
          fourSided: true,
          minSideOcc: primaryLegacy.confidence,
        });
      }
    }
  }

  if (scored.length === 0) return savePanels([]);

  // Sort best-first (prefer high score & larger clean frames over tiny inner fragments)
  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.03) return b.score - a.score;
    return b.box.rect.width * b.box.rect.height - a.box.rect.width * a.box.rect.height;
  });

  // Select up to 4 non-duplicate panels (allowing strictly nested true inset panels!)
  const accepted: ScoredBox[] = [];
  for (const cand of scored) {
    const r = cand.box.rect;
    const areaC = r.width * r.height;
    let compatible = true;

    for (const prev of accepted) {
      const pr = prev.box.rect;
      const areaP = pr.width * pr.height;
      const ov = rectOverlapArea(r, pr);
      const minArea = Math.min(areaC, areaP);

      if (ov / Math.max(1, minArea) < 0.08) {
        // Disjoint panels (e.g. side-by-side or 2x2) -> compatible!
        continue;
      }

      // Overlapping: ONLY allow if `cand` is a crisp, genuine nested inset inside `prev`
      const isNestedInset =
        rectContainsStrictly(pr, r, 10) &&
        areaC / areaP >= 0.035 &&
        areaC / areaP <= 0.45 &&
        r.width >= Math.max(70, width * 0.15) &&
        r.height >= Math.max(64, height * 0.14) &&
        r.width / r.height >= 0.4 &&
        r.width / r.height <= 2.6 &&
        cand.minSideOcc >= 0.78;

      if (!isNestedInset) {
        compatible = false;
        break;
      }
    }

    if (compatible) {
      accepted.push(cand);
      if (accepted.length >= 4) break;
    }
  }

  if (accepted.length === 0) return savePanels([]);

  // Sort in clean reading order (top-to-bottom, left-to-right),
  // while keeping any outer main plot containing an inset strictly at panels[0].
  const boxes = accepted.map((a) => a.box);
  const outerContainer = boxes.find((outer) =>
    boxes.some((inner) => inner !== outer && rectContainsStrictly(outer.rect, inner.rect, 8)),
  );

  const sortReadingOrder = (list: DetectedPlotBox[]): DetectedPlotBox[] =>
    list.slice().sort((a, b) => {
      const rowTol = 0.38 * Math.min(a.rect.height, b.rect.height);
      if (Math.abs(a.rect.y - b.rect.y) > rowTol) {
        return a.rect.y - b.rect.y;
      }
      return a.rect.x - b.rect.x;
    });

  if (outerContainer) {
    const others = sortReadingOrder(boxes.filter((b) => b !== outerContainer));
    return savePanels([outerContainer, ...others]);
  }
  return savePanels(sortReadingOrder(boxes));
}

/* ============================================================================
 * 2. ROI Ink Extraction, Blob Segmentation & Tick Mark Anchoring
 * ============================================================================ */

interface InkBlob {
  id: number;
  minX: number; // global image coordinates (inclusive)
  maxX: number;
  minY: number;
  maxY: number;
  bw: number;
  bh: number;
  pixelCount: number;
  cx: number;
  cy: number;
}

interface BandInkRoi {
  x0: number;
  y0: number;
  w: number;
  h: number;
  ink: Float32Array;
  labels: Int32Array;
}

function estimateLocalPaperRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number,
): RgbColor {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  const stepX = Math.max(1, Math.floor((rx1 - rx0 + 1) / 36));
  const stepY = Math.max(1, Math.floor((ry1 - ry0 + 1) / 24));

  for (let y = ry0; y <= ry1; y += stepY) {
    const row = y * width;
    for (let x = rx0; x <= rx1; x += stepX) {
      const off = (row + x) * 4;
      rs.push(rgba[off]!);
      gs.push(rgba[off + 1]!);
      bs.push(rgba[off + 2]!);
    }
  }
  if (rs.length === 0) return estimateBackgroundRgb(rgba, width, height);

  // Use 80th percentile (paper background is predominant bright surface around tick labels;
  // fallback to median if dark-mode background!)
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const medR = rs[rs.length >> 1]!;
  const medG = gs[gs.length >> 1]!;
  const medB = bs[bs.length >> 1]!;
  const medLuma = 0.299 * medR + 0.587 * medG + 0.114 * medB;
  if (medLuma < 80) {
    // Dark-theme figure: 20th percentile is background
    const idx = Math.floor(rs.length * 0.2);
    return { r: rs[idx]!, g: gs[idx]!, b: bs[idx]! };
  }
  const idx = Math.min(rs.length - 1, Math.floor(rs.length * 0.78));
  return { r: rs[idx]!, g: gs[idx]!, b: bs[idx]! };
}

function buildBandInkRoi(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  bgRgb: RgbColor,
): BandInkRoi {
  const cx0 = Math.max(0, Math.min(width - 1, x0));
  const cy0 = Math.max(0, Math.min(height - 1, y0));
  const cx1 = Math.max(cx0, Math.min(width - 1, x1));
  const cy1 = Math.max(cy0, Math.min(height - 1, y1));
  const w = cx1 - cx0 + 1;
  const h = cy1 - cy0 + 1;
  const ink = new Float32Array(w * h);
  const bgLab = rgbToLab(bgRgb);
  const bgLuma = 0.299 * bgRgb.r + 0.587 * bgRgb.g + 0.114 * bgRgb.b;
  const lightPaper = bgLuma >= 115;
  const normDenom = Math.max(32, (lightPaper ? bgLab.L : 100 - bgLab.L) * 0.62);

  // Adaptive local-background luma contrast ramps:
  // - hysteresis growth begins at bgLuma - 22 (ink >= 0.16)
  // - seed core begins at bgLuma - 32 (ink >= 0.30)
  // This reads gray-paper (#DCDCDC / #C1C1C1) serif ticks accurately while ignoring paper noise.
  const growDelta = 22;
  const seedDelta = 32;
  const fullDelta = Math.max(72, Math.min(135, (lightPaper ? bgLuma : 255 - bgLuma) * 0.55));

  for (let ly = 0; ly < h; ly++) {
    const gy = cy0 + ly;
    const gRow = gy * width;
    const lRow = ly * w;
    for (let lx = 0; lx < w; lx++) {
      const off = (gRow + cx0 + lx) * 4;
      const r = rgba[off]!;
      const g = rgba[off + 1]!;
      const b = rgba[off + 2]!;
      const alpha = rgba[off + 3] ?? 255;
      let pr = r;
      let pg = g;
      let pb = b;
      if (alpha < 255) {
        const f = alpha / 255;
        pr = Math.round(r * f + bgRgb.r * (1 - f));
        pg = Math.round(g * f + bgRgb.g * (1 - f));
        pb = Math.round(b * f + bgRgb.b * (1 - f));
      }

      const pxLuma = 0.299 * pr + 0.587 * pg + 0.114 * pb;
      const lumaDelta = lightPaper
        ? Math.max(0, bgLuma - pxLuma)
        : Math.max(0, pxLuma - bgLuma);

      let lumaInk = 0;
      if (lumaDelta > 16) {
        if (lumaDelta < growDelta) {
          lumaInk = ((lumaDelta - 16) / (growDelta - 16)) * 0.16;
        } else if (lumaDelta < seedDelta) {
          lumaInk = 0.16 + ((lumaDelta - growDelta) / (seedDelta - growDelta)) * 0.14;
        } else {
          lumaInk = Math.min(
            1,
            0.3 + ((lumaDelta - seedDelta) / Math.max(1, fullDelta - seedDelta)) * 0.7,
          );
        }
      }

      let chromaInk = 0;
      // Only pay Lab cbrt cost for genuinely chromatic pixels where chroma could beat lumaInk
      // (e.g. blue/orange dual-Y ticks); skips >95% of neutral black/gray text & paper pixels!
      if (lumaInk < 0.88) {
        const maxC = pr > pg ? (pr > pb ? pr : pb) : pg > pb ? pg : pb;
        const minC = pr < pg ? (pr < pb ? pr : pb) : pg < pb ? pg : pb;
        if (
          maxC - minC >= 20 &&
          Math.abs(pr - bgRgb.r) + Math.abs(pg - bgRgb.g) + Math.abs(pb - bgRgb.b) > 30
        ) {
          rgbBytesToLabInto(pr, pg, pb, _ocrLabScratch, 0);
          const L = _ocrLabScratch[0]!;
          const a = _ocrLabScratch[1]!;
          const lb = _ocrLabScratch[2]!;
          const dL = lightPaper ? Math.max(0, bgLab.L - L) : Math.max(0, L - bgLab.L);
          const dE = Math.hypot(L - bgLab.L, a - bgLab.a, lb - bgLab.b);
          // Supports chromatic blue/orange ticks (e.g. Dual-Y plots) cleanly
          const contrast = Math.max(dL, dE * 0.62);
          if (contrast > 14) {
            chromaInk = Math.min(1, (contrast - 14) / normDenom);
          }
        }
      }

      const bestInk = lumaInk > chromaInk ? lumaInk : chromaInk;
      if (bestInk > 0) {
        ink[lRow + lx] = bestInk;
      }
    }
  }

  return { x0: cx0, y0: cy0, w, h, ink, labels: new Int32Array(w * h) };
}

/** Detect crisp outward (or inward) tick mark notch positions along bottom X spine */
function detectXTickNotches(
  roi: BandInkRoi,
  spineY: number,
  xMin: number,
  xMax: number,
): number[] {
  const sy = Math.round(spineY);
  const notches: number[] = [];

  // Scan outward side first (y = sy+2 .. sy+6), then inward side (y = sy-6 .. sy-2) if clean
  const scanSide = (dir: 1 | -1): number[] => {
    const lx0 = Math.max(0, Math.floor(xMin) - 3 - roi.x0);
    const lx1 = Math.min(roi.w - 1, Math.ceil(xMax) + 3 - roi.x0);
    if (lx1 <= lx0) return [];

    const colHit = new Float32Array(lx1 - lx0 + 1);
    let activeCols = 0;

    for (let lx = lx0; lx <= lx1; lx++) {
      let score = 0;
      let run = 0;
      for (let d = 2; d <= 6; d++) {
        const ly = sy + dir * d - roi.y0;
        if (ly < 0 || ly >= roi.h) break;
        const v = roi.ink[ly * roi.w + lx]!;
        if (v >= 0.35) {
          score += v;
          run++;
        } else {
          break;
        }
      }
      if (run >= 2) {
        colHit[lx - lx0] = score;
        activeCols++;
      }
    }

    // If > 35% of columns are dark (e.g. heatmap interior on inward side), skip this side!
    if (activeCols > (lx1 - lx0 + 1) * 0.35) return [];

    const found: number[] = [];
    let i = 0;
    while (i < colHit.length) {
      if (colHit[i]! <= 0) {
        i++;
        continue;
      }
      const start = i;
      let wSum = 0;
      let xSum = 0;
      while (i < colHit.length && colHit[i]! > 0) {
        wSum += colHit[i]!;
        xSum += (lx0 + i + roi.x0) * colHit[i]!;
        i++;
      }
      const runWidth = i - start;
      if (runWidth <= 4 && wSum > 0) {
        found.push(xSum / wSum);
      }
    }
    return found;
  };

  const outward = scanSide(1);
  if (outward.length >= 2) return outward;
  const inward = scanSide(-1);
  notches.push(...outward, ...inward);
  return notches;
}

/** Detect crisp outward (or inward) tick mark notch positions along left Y spine */
function detectYTickNotches(
  roi: BandInkRoi,
  spineX: number,
  yMin: number,
  yMax: number,
): number[] {
  const sx = Math.round(spineX);

  const scanSide = (dir: -1 | 1): number[] => {
    const ly0 = Math.max(0, Math.floor(yMin) - 3 - roi.y0);
    const ly1 = Math.min(roi.h - 1, Math.ceil(yMax) + 3 - roi.y0);
    if (ly1 <= ly0) return [];

    const rowHit = new Float32Array(ly1 - ly0 + 1);
    let activeRows = 0;

    for (let ly = ly0; ly <= ly1; ly++) {
      let score = 0;
      let run = 0;
      for (let d = 2; d <= 6; d++) {
        const lx = sx + dir * d - roi.x0;
        if (lx < 0 || lx >= roi.w) break;
        const v = roi.ink[ly * roi.w + lx]!;
        if (v >= 0.35) {
          score += v;
          run++;
        } else {
          break;
        }
      }
      if (run >= 2) {
        rowHit[ly - ly0] = score;
        activeRows++;
      }
    }

    if (activeRows > (ly1 - ly0 + 1) * 0.35) return [];

    const found: number[] = [];
    let i = 0;
    while (i < rowHit.length) {
      if (rowHit[i]! <= 0) {
        i++;
        continue;
      }
      const start = i;
      let wSum = 0;
      let ySum = 0;
      while (i < rowHit.length && rowHit[i]! > 0) {
        wSum += rowHit[i]!;
        ySum += (ly0 + i + roi.y0) * rowHit[i]!;
        i++;
      }
      const runHeight = i - start;
      if (runHeight <= 4 && wSum > 0) {
        found.push(ySum / wSum);
      }
    }
    return found;
  };

  const outward = scanSide(-1);
  if (outward.length >= 2) return outward;
  const inward = scanSide(1);
  return [...outward, ...inward];
}

/**
 * Extract 8-connected ink blobs inside sub-window [subX0..subX1] x [subY0..subY1] (global coords)
 * using optional hysteresis growth (seed >= threshold, grow >= growThreshold) so thin serif
 * hairline strokes stay connected without triggering noise seeds.
 */
function extractBlobsInSubWindow(
  roi: BandInkRoi,
  subX0: number,
  subY0: number,
  subX1: number,
  subY1: number,
  threshold: number,
  nextIdRef: { id: number },
  growThreshold = threshold,
  writeLabels = true,
): InkBlob[] {
  const lx0 = Math.max(0, subX0 - roi.x0);
  const ly0 = Math.max(0, subY0 - roi.y0);
  const lx1 = Math.min(roi.w - 1, subX1 - roi.x0);
  const ly1 = Math.min(roi.h - 1, subY1 - roi.y0);
  if (lx1 < lx0 || ly1 < ly0) return [];

  const subW = lx1 - lx0 + 1;
  const subH = ly1 - ly0 + 1;
  const visited = new Uint8Array(subW * subH);
  const queue = new Int32Array(subW * subH);
  const blobs: InkBlob[] = [];
  const effectiveGrow = Math.min(threshold, growThreshold);

  for (let sy = 0; sy < subH; sy++) {
    const ly = ly0 + sy;
    const roiRow = ly * roi.w;
    const visRow = sy * subW;
    for (let sx = 0; sx < subW; sx++) {
      if (visited[visRow + sx] !== 0) continue;
      if (roi.ink[roiRow + lx0 + sx]! < threshold) continue;

      const compId = ++nextIdRef.id;
      let head = 0;
      let tail = 0;
      visited[visRow + sx] = 1;
      queue[tail++] = visRow + sx;

      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let count = 0;
      let sumX = 0;
      let sumY = 0;

      while (head < tail) {
        const idx = queue[head++]!;
        const cx = idx % subW;
        const cy = (idx - cx) / subW;
        if (writeLabels) {
          const glx = lx0 + cx;
          const gly = ly0 + cy;
          roi.labels[gly * roi.w + glx] = compId;
        }

        count++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= subH) continue;
          const nVisRow = ny * subW;
          const nRoiRow = (ly0 + ny) * roi.w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= subW) continue;
            if (visited[nVisRow + nx] !== 0) continue;
            if (roi.ink[nRoiRow + lx0 + nx]! < effectiveGrow) continue;
            visited[nVisRow + nx] = 1;
            queue[tail++] = nVisRow + nx;
          }
        }
      }

      if (count >= 2) {
        const gMinX = roi.x0 + lx0 + minX;
        const gMaxX = roi.x0 + lx0 + maxX;
        const gMinY = roi.y0 + ly0 + minY;
        const gMaxY = roi.y0 + ly0 + maxY;
        blobs.push({
          id: compId,
          minX: gMinX,
          maxX: gMaxX,
          minY: gMinY,
          maxY: gMaxY,
          bw: gMaxX - gMinX + 1,
          bh: gMaxY - gMinY + 1,
          pixelCount: count,
          cx: roi.x0 + lx0 + sumX / count,
          cy: roi.y0 + ly0 + sumY / count,
        });
      }
    }
  }

  return blobs;
}

/**
 * Merge vertically stacked broken hairline fragments of the SAME character
 * (e.g. a thin Times/LaTeX serif '5' or '2' split horizontally in the same X column).
 */
function mergeVerticalCharFragments(
  roi: BandInkRoi,
  blobs: InkBlob[],
  medDigitH: number,
): InkBlob[] {
  if (blobs.length < 2) return blobs;
  const sorted = blobs.slice().sort((a, b) => a.minX - b.minX);
  const merged: InkBlob[] = [];
  const consumed = new Uint8Array(sorted.length);
  const maxCombinedH = Math.max(18, Math.round(medDigitH * 1.45));

  for (let i = 0; i < sorted.length; i++) {
    if (consumed[i] !== 0) continue;
    let cur = sorted[i]!;
    consumed[i] = 1;

    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < sorted.length; j++) {
        if (consumed[j] !== 0) continue;
        const other = sorted[j]!;
        const ovX = Math.min(cur.maxX, other.maxX) - Math.max(cur.minX, other.minX) + 1;
        const minW = Math.min(cur.bw, other.bw);
        if (ovX < Math.max(2, minW * 0.55)) continue;

        const vGap =
          Math.max(cur.minY, other.minY) - Math.min(cur.maxY, other.maxY) - 1;
        const combMinY = Math.min(cur.minY, other.minY);
        const combMaxY = Math.max(cur.maxY, other.maxY);
        if (vGap <= 3 && combMaxY - combMinY + 1 <= maxCombinedH) {
          // Relabel pixels of `other` in roi.labels to `cur.id`
          for (let gy = other.minY; gy <= other.maxY; gy++) {
            const rowOff = (gy - roi.y0) * roi.w;
            for (let gx = other.minX; gx <= other.maxX; gx++) {
              const lx = gx - roi.x0;
              if (roi.labels[rowOff + lx] === other.id) {
                roi.labels[rowOff + lx] = cur.id;
              }
            }
          }
          const minX = Math.min(cur.minX, other.minX);
          const maxX = Math.max(cur.maxX, other.maxX);
          const totalPx = cur.pixelCount + other.pixelCount;
          cur = {
            id: cur.id,
            minX,
            maxX,
            minY: combMinY,
            maxY: combMaxY,
            bw: maxX - minX + 1,
            bh: combMaxY - combMinY + 1,
            pixelCount: totalPx,
            cx: (cur.cx * cur.pixelCount + other.cx * other.pixelCount) / totalPx,
            cy: (cur.cy * cur.pixelCount + other.cy * other.pixelCount) / totalPx,
          };
          consumed[j] = 1;
          changed = true;
        }
      }
    }
    merged.push(cur);
  }
  return merged;
}

/**
 * Split touching multi-digit blobs (e.g. tight "10", "00", "20" in small anti-aliased fonts)
 * using first an elevated-threshold split, then vertical ink-valley splitting.
 */
function splitTouchingBlobs(
  roi: BandInkRoi,
  blobs: InkBlob[],
  medDigitH: number,
  nextIdRef: { id: number },
): InkBlob[] {
  const out: InkBlob[] = [];

  const isSubGlyphPiece = (b: InkBlob): boolean =>
    (b.bw >= 2 && b.bh >= 2) ||
    (b.bh === 1 && b.bw >= 3) ||
    (b.bw === 1 && b.bh >= Math.max(5, medDigitH * 0.55));

  const isPunctOrDigitPiece = (sb: InkBlob, parentBlob: InkBlob): {
    ok: boolean;
    isTall: boolean;
  } => {
    const isTall = sb.bh >= Math.max(5, medDigitH * 0.55);
    if (isTall) return { ok: true, isTall: true };
    const isBaseDot =
      sb.bh >= 2 &&
      sb.bh <= Math.max(4, medDigitH * 0.4) &&
      sb.bw >= 2 &&
      sb.bw <= Math.max(5, medDigitH * 0.45) &&
      sb.maxY >= parentBlob.maxY - 2;
    const isTopCaret =
      sb.bh >= 2 &&
      sb.bh <= Math.max(6, medDigitH * 0.62) &&
      sb.bw >= 3 &&
      sb.minY <= parentBlob.minY + 2 &&
      sb.maxY <= parentBlob.minY + Math.max(6, medDigitH * 0.68);
    const isMidMinus =
      sb.bh >= 1 &&
      sb.bh <= Math.max(3, medDigitH * 0.35) &&
      sb.bw >= 3 &&
      sb.bw / sb.bh >= 1.5;
    return { ok: isBaseDot || isTopCaret || isMidMinus, isTall: false };
  };

  const splitRecursive = (blob: InkBlob, depth: number): void => {
    // Only split digit-height blobs (never flat minus signs or tiny punctuation!)
    const isDigitTall = blob.bh >= Math.max(5, medDigitH * 0.55);
    const ratio = blob.bw / Math.max(1, blob.bh);
    if (!isDigitTall || ratio <= 0.78 || depth >= 3) {
      out.push(blob);
      return;
    }

    // Pass 1: probe higher ink threshold WITHOUT mutating roi.labels unless split succeeds.
    // For moderate aspect (0.78..1.06), ONLY accept clean horizontally-separated digit + punctuation
    // splits (e.g. anti-aliased "3.", "0^", "0-" bridged by a 1px gray fringe!) so single digits never split.
    const isModerateWidth = ratio <= 1.06;
    for (const hiThresh of [0.38, 0.46, 0.56, 0.66]) {
      const probe = extractBlobsInSubWindow(
        roi,
        blob.minX,
        blob.minY,
        blob.maxX,
        blob.maxY,
        hiThresh,
        nextIdRef,
        hiThresh,
        false,
      ).filter(isSubGlyphPiece);
      if (probe.length >= 2 && probe.length <= 6) {
        probe.sort((a, b) => a.minX - b.minX);
        if (isModerateWidth) {
          let disjointOk = true;
          let hasDigit = false;
          let allRecognizable = true;
          for (let k = 0; k < probe.length; k++) {
            const sb = probe[k]!;
            const cls = isPunctOrDigitPiece(sb, blob);
            if (cls.isTall) hasDigit = true;
            if (!cls.ok) {
              allRecognizable = false;
              break;
            }
            if (k > 0) {
              const prev = probe[k - 1]!;
              if (sb.minX < prev.maxX - 1 || sb.cx - prev.cx < 2) {
                disjointOk = false;
                break;
              }
            }
          }
          if (!disjointOk || !hasDigit || !allRecognizable) continue;
        } else {
          // Wide multi-character blob: keep digits, dots, carets, and 1px-tall minus signs
          const validWide = probe.every((sb) => {
            if (sb.bh >= 3) return true;
            return isPunctOrDigitPiece(sb, blob).ok;
          });
          if (!validWide) continue;
        }

        const sub = extractBlobsInSubWindow(
          roi,
          blob.minX,
          blob.minY,
          blob.maxX,
          blob.maxY,
          hiThresh,
          nextIdRef,
          hiThresh,
          true,
        ).filter(isSubGlyphPiece);
        sub.sort((a, b) => a.minX - b.minX);
        for (const s of sub) splitRecursive(s, depth + 1);
        return;
      }
    }

    if (isModerateWidth) {
      out.push(blob);
      return;
    }

    // Pass 2: vertical ink-projection valley split
    const colSum = new Float32Array(blob.bw);
    for (let gy = blob.minY; gy <= blob.maxY; gy++) {
      const ly = gy - roi.y0;
      const rowOff = ly * roi.w;
      for (let gx = blob.minX; gx <= blob.maxX; gx++) {
        colSum[gx - blob.minX] = colSum[gx - blob.minX]! + roi.ink[rowOff + (gx - roi.x0)]!;
      }
    }

    const minPiece = Math.max(3, Math.floor(blob.bh * 0.34));
    if (blob.bw < minPiece * 2 + 1) {
      out.push(blob);
      return;
    }

    let bestSplit = -1;
    let bestValley = Infinity;
    for (let x = minPiece; x <= blob.bw - minPiece - 1; x++) {
      if (colSum[x]! < bestValley) {
        bestValley = colSum[x]!;
        bestSplit = x;
      }
    }

    let leftPeak = 0;
    let rightPeak = 0;
    for (let x = 0; x < bestSplit; x++) {
      if (colSum[x]! > leftPeak) leftPeak = colSum[x]!;
    }
    for (let x = bestSplit + 1; x < blob.bw; x++) {
      if (colSum[x]! > rightPeak) rightPeak = colSum[x]!;
    }

    const minPeak = Math.min(leftPeak, rightPeak);
    if (bestSplit >= 0 && minPeak > 0 && bestValley <= 0.38 * minPeak) {
      const makeSlice = (gx0: number, gx1: number): InkBlob | null => {
        let minY = blob.maxY;
        let maxY = blob.minY;
        let minX = gx1;
        let maxX = gx0;
        let cnt = 0;
        let sx = 0;
        let sy = 0;
        const newId = ++nextIdRef.id;
        for (let gy = blob.minY; gy <= blob.maxY; gy++) {
          const ly = gy - roi.y0;
          const rowOff = ly * roi.w;
          for (let gx = gx0; gx <= gx1; gx++) {
            const lx = gx - roi.x0;
            if (roi.ink[rowOff + lx]! >= 0.28) {
              roi.labels[rowOff + lx] = newId;
              cnt++;
              sx += gx;
              sy += gy;
              if (gx < minX) minX = gx;
              if (gx > maxX) maxX = gx;
              if (gy < minY) minY = gy;
              if (gy > maxY) maxY = gy;
            }
          }
        }
        if (cnt < 2) return null;
        return {
          id: newId,
          minX,
          maxX,
          minY,
          maxY,
          bw: maxX - minX + 1,
          bh: maxY - minY + 1,
          pixelCount: cnt,
          cx: sx / cnt,
          cy: sy / cnt,
        };
      };

      const leftSlice = makeSlice(blob.minX, blob.minX + bestSplit - 1);
      const rightSlice = makeSlice(blob.minX + bestSplit + 1, blob.maxX);
      if (leftSlice && rightSlice) {
        splitRecursive(leftSlice, depth + 1);
        splitRecursive(rightSlice, depth + 1);
        return;
      }
    }

    out.push(blob);
  };

  for (const b of blobs) {
    splitRecursive(b, 0);
  }
  return out;
}

/**
 * Extract clean anti-aliased grayscale ink patch for a single character blob,
 * retaining its 1px anti-aliased fringe while blocking neighboring blob cross-talk.
 */
function extractBlobGrayscalePatch(
  roi: BandInkRoi,
  blob: InkBlob,
): { patch: Float32Array; bw: number; bh: number } {
  const bw = blob.bw;
  const bh = blob.bh;
  const patch = new Float32Array(bw * bh);

  for (let py = 0; py < bh; py++) {
    const ly = blob.minY + py - roi.y0;
    if (ly < 0 || ly >= roi.h) continue;
    const roiRow = ly * roi.w;
    const dstRow = py * bw;

    for (let px = 0; px < bw; px++) {
      const lx = blob.minX + px - roi.x0;
      if (lx < 0 || lx >= roi.w) continue;
      const v = roi.ink[roiRow + lx]!;
      if (v <= 0) continue;
      const lbl = roi.labels[roiRow + lx]!;
      if (lbl === blob.id || lbl === 0) {
        patch[dstRow + px] = v;
      }
    }
  }
  return { patch, bw, bh };
}

/**
 * Recover tiny anti-aliased 2x2 serif/Computer Modern decimal points sitting on the baseline
 * between two digits inside a tick token when JPEG compression softened them below the main
 * 0.30 blob seed threshold.
 */
function recoverFaintBaselineDots(
  roi: BandInkRoi,
  tokenBlobs: InkBlob[],
  rowMedH: number,
  nextIdRef: { id: number },
): InkBlob[] {
  if (tokenBlobs.length < 2) return tokenBlobs;
  const sorted = tokenBlobs.slice().sort((a, b) => a.minX - b.minX);
  const tall = sorted.filter((b) => b.bh >= Math.max(5, rowMedH * 0.55));
  if (tall.length < 2) return sorted;

  const baseBot = Math.round(medianNum(tall.map((b) => b.maxY), tall[0]!.maxY));
  const dotMaxH = Math.max(4, Math.round(rowMedH * 0.38));
  const out: InkBlob[] = [sorted[0]!];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const gapX0 = prev.maxX + 1;
    const gapX1 = curr.minX - 1;
    const gapW = gapX1 - gapX0 + 1;

    // Only inspect realistic inter-digit decimal gaps (3..10px) between two tall digits
    if (
      gapW >= 3 &&
      gapW <= Math.max(10, Math.round(rowMedH * 0.85)) &&
      prev.bh >= Math.max(5, rowMedH * 0.55) &&
      curr.bh >= Math.max(5, rowMedH * 0.55)
    ) {
      const scanY0 = Math.max(roi.y0, baseBot - dotMaxH);
      const scanY1 = Math.min(roi.y0 + roi.h - 1, baseBot + 1);
      const faint = extractBlobsInSubWindow(
        roi,
        gapX0,
        scanY0,
        gapX1,
        scanY1,
        0.18,
        nextIdRef,
        0.12,
        true,
      ).filter(
        (b) =>
          b.pixelCount >= 2 &&
          b.bw <= Math.max(4, Math.round(rowMedH * 0.38)) &&
          b.bh <= dotMaxH &&
          b.maxY >= baseBot - Math.max(2, Math.round(rowMedH * 0.22)),
      );

      if (faint.length === 1) {
        const dot = faint[0]!;
        // Confirm peak ink is clearly above paper noise (>= 0.20)
        let peak = 0;
        for (let gy = dot.minY; gy <= dot.maxY; gy++) {
          const rowOff = (gy - roi.y0) * roi.w;
          for (let gx = dot.minX; gx <= dot.maxX; gx++) {
            const v = roi.ink[rowOff + (gx - roi.x0)]!;
            if (v > peak) peak = v;
          }
        }
        if (peak >= 0.2) {
          out.push(dot);
        }
      }
    }

    out.push(curr);
  }

  return out;
}

function medianNum(vals: number[], fallback: number): number {
  if (vals.length === 0) return fallback;
  const s = vals.slice().sort((a, b) => a - b);
  return s[s.length >> 1]!;
}

/* ============================================================================
 * 3. Scientific Number & Typographical Superscript Parser
 * ============================================================================ */

interface ParsedTickCandidate {
  rawText: string;
  value: number;
  confidence: number;
  isExplicitPower10: boolean;
}

const REGEX_POWER10 = /^([+-]?)10\^([+-]?\d{1,2})$/;
const REGEX_STD_NUM = /^([+-]?)(?:(\d+)(?:\.(\d+))?|\.(\d+))(?:[eE]([+-]?\d{1,2}))?$/;

function parseScientificString(
  raw: string,
): { value: number; isExplicitPower10: boolean; penalty: number } | null {
  const p10 = REGEX_POWER10.exec(raw);
  if (p10) {
    const sign = p10[1] === '-' ? -1 : 1;
    const exp = Number.parseInt(p10[2]!, 10);
    if (!Number.isFinite(exp) || Math.abs(exp) > 15) return null;
    const value = sign * Math.pow(10, exp);
    return Number.isFinite(value) ? { value, isExplicitPower10: true, penalty: 0 } : null;
  }

  const m = REGEX_STD_NUM.exec(raw);
  if (!m) return null;
  const intPart = m[2];
  const fracPart = m[3] ?? m[4];
  const expPart = m[5];

  // Penalize unnatural leading zeros like "00", "05", "-02" (never valid scientific ticks!)
  let penalty = 0;
  if (intPart && intPart.length > 1 && intPart.startsWith('0')) {
    penalty += 0.32;
  }
  if (expPart !== undefined) {
    const eVal = Number.parseInt(expPart, 10);
    if (!Number.isFinite(eVal) || Math.abs(eVal) > 15) return null;
  }
  // Reject bare ".000" style or very suspicious trailing zero artifacts only softly
  if (!intPart && fracPart && fracPart.length > 4) {
    penalty += 0.1;
  }

  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return { value, isExplicitPower10: false, penalty };
}

function generateCandidatesFromCharLists(
  charLists: CharMatchCandidate[][],
  forcePower10 = false,
): ParsedTickCandidate[] {
  const n = charLists.length;
  if (n === 0 || n > 10) return [];

  // Beam search over top-3 character hypotheses per position (pruned to <= 36 partial beams)
  interface Beam {
    str: string;
    scoreSum: number;
    minCharScore: number;
  }
  let beams: Beam[] = [{ str: '', scoreSum: 0, minCharScore: 1 }];

  for (let i = 0; i < n; i++) {
    const opts = charLists[i]!;
    const filtered: CharMatchCandidate[] = [];
    for (let j = 0; j < opts.length && filtered.length < 3; j++) {
      const c = opts[j]!;
      // Context pruning: 'e'/'E' can ONLY appear in interior exponent position
      if ((c.char === 'e' || c.char === 'E') && (i === 0 || i === n - 1)) continue;
      // '^' can ONLY appear at interior position after '10'
      if (c.char === '^' && (i < 2 || i === n - 1)) continue;
      // '+' or '-' can ONLY appear at start or immediately after '^' / 'e' / 'E'
      if ((c.char === '+' || c.char === '-') && i > 0) {
        const canFollow = beams.some((b) => {
          const last = b.str[b.str.length - 1];
          return last === '^' || last === 'e' || last === 'E';
        });
        if (!canFollow) continue;
      }
      if (c.score >= 0.24 || filtered.length === 0) {
        filtered.push(c);
      }
    }
    if (filtered.length === 0) return [];

    const nextBeams: Beam[] = [];
    for (const b of beams) {
      for (const opt of filtered) {
        nextBeams.push({
          str: b.str + opt.char,
          scoreSum: b.scoreSum + opt.score,
          minCharScore: Math.min(b.minCharScore, opt.score),
        });
      }
    }
    nextBeams.sort((a, b) => b.scoreSum - a.scoreSum);
    beams = nextBeams.slice(0, 36);
  }

  const bestByValue = new Map<string, ParsedTickCandidate>();

  for (const b of beams) {
    const parsed = parseScientificString(b.str);
    if (!parsed) continue;
    const meanScore = b.scoreSum / n;
    const conf = Math.max(
      0,
      Math.min(1, 0.75 * meanScore + 0.25 * b.minCharScore - parsed.penalty),
    );
    if (conf < 0.25) continue;

    const valKey =
      Math.abs(parsed.value) < 1e-12
        ? '0'
        : parsed.value.toPrecision(8);
    const prev = bestByValue.get(valKey);
    if (!prev || conf > prev.confidence) {
      bestByValue.set(valKey, {
        rawText: b.str,
        value: parsed.value,
        confidence: conf,
        isExplicitPower10: forcePower10 || parsed.isExplicitPower10,
      });
    }
  }

  const out = Array.from(bestByValue.values());
  out.sort((a, b) => b.confidence - a.confidence);
  return out.slice(0, 3);
}

/**
 * Parse a grouped sequence of left-to-right character blobs into top numeric hypotheses,
 * handling both standard/caret notation (`-2.5`, `1e-3`, `10^-1`) AND rendered
 * typographical superscripts (`10²`, `10⁻¹`).
 */
function parseTickTokenBlobs(
  roi: BandInkRoi,
  tokenBlobs: InkBlob[],
  rowMedH: number,
): { candidates: ParsedTickCandidate[]; baseCenterY: number } {
  const sorted = tokenBlobs.slice().sort((a, b) => a.minX - b.minX);

  // Estimate base line height from tall blobs in token (falling back to rowMedH)
  const tallBlobs = sorted.filter((b) => b.bh >= Math.max(4, rowMedH * 0.55));
  const refBlobs = tallBlobs.length > 0 ? tallBlobs : sorted;
  const lineTop = Math.min(...refBlobs.map((b) => b.minY));
  const lineBottom = Math.max(...refBlobs.map((b) => b.maxY));
  const lineHeight = Math.max(rowMedH, lineBottom - lineTop + 1);
  let baseCenterY = 0.5 * (lineTop + lineBottom);

  const allCandidates: ParsedTickCandidate[] = [];
  let hasStrongSuperscript = false;

  // Path A: Check for typographical superscript split (e.g. "10" followed by raised "²" or "⁻¹")
  for (const splitIdx of [2, 3]) {
    if (sorted.length < splitIdx + 1 || sorted.length > splitIdx + 3) continue;
    const baseBlobs = sorted.slice(0, splitIdx);
    const supBlobs = sorted.slice(splitIdx);

    const baseTop = Math.min(...baseBlobs.map((b) => b.minY));
    const baseBot = Math.max(...baseBlobs.map((b) => b.maxY));
    const baseH = baseBot - baseTop + 1;
    if (baseH < 5) continue;

    // Superscript blobs must be clearly elevated above baseBottom
    let hasDigitSup = false;
    let allElevated = true;
    for (const sb of supBlobs) {
      const isFlatMinus = sb.bw / Math.max(1, sb.bh) >= 1.5 && sb.bh <= Math.max(3, baseH * 0.36);
      if (isFlatMinus) {
        const scy = 0.5 * (sb.minY + sb.maxY);
        if (scy > baseTop + 0.58 * baseH) {
          allElevated = false;
          break;
        }
      } else {
        hasDigitSup = true;
        if (sb.maxY > baseBot - 0.18 * baseH || sb.bh > 0.9 * baseH) {
          allElevated = false;
          break;
        }
      }
    }

    if (allElevated && hasDigitSup) {
      const baseCtx: GlyphLineContext = {
        lineTop: baseTop,
        lineHeight: baseH,
        blobTop: baseTop,
        blobBottom: baseBot,
      };
      const baseChars = baseBlobs.map((b) => {
        const { patch, bw, bh } = extractBlobGrayscalePatch(roi, b);
        return classifyGlyphPatch(patch, bw, bh, {
          ...baseCtx,
          blobTop: b.minY,
          blobBottom: b.maxY,
        });
      });

      const supTall = supBlobs.filter(
        (b) => !(b.bw / Math.max(1, b.bh) >= 1.5 && b.bh <= Math.max(3, baseH * 0.36)),
      );
      const supTop = Math.min(...supTall.map((b) => b.minY));
      const supBot = Math.max(...supTall.map((b) => b.maxY));
      const supH = Math.max(4, supBot - supTop + 1);

      const supChars = supBlobs.map((b) => {
        const { patch, bw, bh } = extractBlobGrayscalePatch(roi, b);
        return classifyGlyphPatch(patch, bw, bh, {
          lineTop: supTop,
          lineHeight: supH,
          blobTop: b.minY,
          blobBottom: b.maxY,
        });
      });

      const baseParsed = generateCandidatesFromCharLists(baseChars);
      const supParsed = generateCandidatesFromCharLists(supChars);

      const base10 = baseParsed.find(
        (c) => Math.abs(Math.abs(c.value) - 10) < 1e-6 && c.confidence >= 0.45,
      );
      if (base10 && supParsed.length > 0) {
        baseCenterY = 0.5 * (baseTop + baseBot);
        const sign = base10.value < 0 ? -1 : 1;
        for (const sp of supParsed) {
          const exp = Math.round(sp.value);
          if (Math.abs(sp.value - exp) > 1e-4 || Math.abs(exp) > 15) continue;
          const val = sign * Math.pow(10, exp);
          const conf = Math.min(1, 0.5 * (base10.confidence + sp.confidence) + 0.05);
          if (conf >= 0.55) hasStrongSuperscript = true;
          allCandidates.push({
            rawText: `${sign < 0 ? '-' : ''}10^${exp}`,
            value: val,
            confidence: conf,
            isExplicitPower10: true,
          });
        }
      }
    }
  }

  // Path B: Standard flat/caret/E-notation parsing
  const charLists: CharMatchCandidate[][] = sorted.map((b) => {
    const { patch, bw, bh } = extractBlobGrayscalePatch(roi, b);
    return classifyGlyphPatch(patch, bw, bh, {
      lineTop,
      lineHeight,
      blobTop: b.minY,
      blobBottom: b.maxY,
    });
  });

  // When a clear typographical superscript (e.g. 10^0, 10^1, 10^2) was detected,
  // strongly penalize flat non-caret misreads ("100", "101", "102") so linear RANSAC
  // cannot hijack 10^0..10^2 as linear 100..102!
  const flatCandidates = generateCandidatesFromCharLists(charLists);
  for (const fc of flatCandidates) {
    if (hasStrongSuperscript && !fc.isExplicitPower10) {
      allCandidates.push({
        ...fc,
        confidence: Math.max(0, fc.confidence - 0.4),
      });
    } else {
      allCandidates.push(fc);
    }
  }

  // Deduplicate merged candidates by value, keeping highest confidence
  const dedup = new Map<string, ParsedTickCandidate>();
  for (const c of allCandidates) {
    const k = Math.abs(c.value) < 1e-12 ? '0' : c.value.toPrecision(8);
    const prev = dedup.get(k);
    if (!prev || c.confidence > prev.confidence) {
      dedup.set(k, c);
    }
  }
  const merged = Array.from(dedup.values()).sort((a, b) => b.confidence - a.confidence);
  return { candidates: merged.slice(0, 3), baseCenterY };
}

/* ============================================================================
 * 4. RANSAC Linear & Log10 Monotonic Axis Fitter
 * ============================================================================ */

interface TickObservation {
  axis: 'x' | 'y';
  pos: number; // px for 'x', py for 'y'
  px: number;
  py: number;
  candidates: ParsedTickCandidate[];
}

function isNiceTickStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const exp = Math.floor(Math.log10(step));
  const mant = step / Math.pow(10, exp);
  const superNice = [1, 2, 2.5, 5, 10];
  for (const s of superNice) {
    if (Math.abs(mant - s) / s <= 0.03) return 1.0;
  }
  const okNice = [1.25, 1.5, 3, 4, 6, 8];
  for (const s of okNice) {
    if (Math.abs(mant - s) / s <= 0.03) return 0.55;
  }
  return 0;
}

function isExactPowerOf10(v: number): boolean {
  if (!Number.isFinite(v) || v <= 0) return false;
  const lg = Math.log10(v);
  return Math.abs(lg - Math.round(lg)) < 1e-4;
}

function isNiceSingleValue(v: number): boolean {
  if (!Number.isFinite(v)) return false;
  if (Math.abs(v) < 1e-12) return true;
  if (isExactPowerOf10(Math.abs(v))) return true;
  return isNiceTickStep(Math.abs(v)) > 0 || Math.abs(v - Math.round(v)) < 1e-6;
}

function roundCleanValue(v: number, scale: 'linear' | 'log10'): number {
  if (!Number.isFinite(v)) return v;
  if (Math.abs(v) < 1e-12) return 0;
  if (scale === 'log10' && v > 0) {
    const lg = Math.log10(v);
    if (Math.abs(lg - Math.round(lg)) < 0.02) {
      return Math.pow(10, Math.round(lg));
    }
  }
  return Number(v.toPrecision(5));
}

function fitAxisRansac(
  axis: 'x' | 'y',
  observations: TickObservation[],
  spineStart: number, // x1 for X, y2 (bottom) for Y
  spineEnd: number, // x2 for X, y1 (top) for Y
  fixedCoord: number, // y2 for X, x1 for Y
): AxisOcrAxisFit | null {
  if (observations.length < 2) return null;

  const axisSpan = Math.abs(spineEnd - spineStart);
  if (axisSpan < 20) return null;

  const minPairSpan = 0.14 * axisSpan;
  const maxPxErr = Math.max(5.5, 0.016 * axisSpan);

  interface Hypothesis {
    scale: 'linear' | 'log10';
    a: number;
    b: number;
    score: number;
    inliers: Array<{ obsIdx: number; cand: ParsedTickCandidate; pxErr: number }>;
    meanConf: number;
    rmsPxErr: number;
    isReversed: boolean;
  }

  let best: Hypothesis | null = null;

  const evaluateModel = (
    scale: 'linear' | 'log10',
    posI: number,
    valI: number,
    posJ: number,
    valJ: number,
  ): void => {
    const dp = posJ - posI;
    if (Math.abs(dp) < minPairSpan) return;

    let tI: number;
    let tJ: number;
    if (scale === 'log10') {
      if (valI <= 0 || valJ <= 0) return;
      tI = Math.log10(valI);
      tJ = Math.log10(valJ);
      if (Math.abs(tJ - tI) < 0.45) return;
    } else {
      tI = valI;
      tJ = valJ;
    }
    if (Math.abs(tJ - tI) < 1e-12) return;

    const b = (tJ - tI) / dp;
    const a = tI - b * posI;

    // For log10, require full axis span to cover at least ~0.85 decades
    if (scale === 'log10' && Math.abs(b) * axisSpan < 0.85) return;

    // Normal scientific direction: X increases left->right (b > 0), Y increases bottom->top (b < 0)
    const isNormalDir = axis === 'x' ? b > 0 : b < 0;

    // Collect inliers (at most one best candidate per tick observation)
    const inliers: Array<{ obsIdx: number; cand: ParsedTickCandidate; pxErr: number }> = [];
    const usedValues = new Set<string>();

    for (let k = 0; k < observations.length; k++) {
      const obs = observations[k]!;
      const predT = a + b * obs.pos;
      let bestCand: ParsedTickCandidate | null = null;
      let bestErr = Infinity;

      for (const c of obs.candidates) {
        if (c.confidence < 0.28) continue;
        if (scale === 'log10' && c.value <= 0) continue;
        const cT = scale === 'log10' ? Math.log10(c.value) : c.value;
        const tErr = Math.abs(cT - predT);
        const pxErr = tErr / Math.abs(b);

        const withinTol =
          scale === 'log10'
            ? tErr <= 0.065 && pxErr <= maxPxErr
            : pxErr <= maxPxErr &&
              tErr <= Math.max(0.03 * Math.abs(b) * axisSpan, 1e-6);

        if (withinTol && pxErr < bestErr) {
          bestErr = pxErr;
          bestCand = c;
        }
      }

      if (bestCand) {
        const valKey =
          Math.abs(bestCand.value) < 1e-12 ? '0' : bestCand.value.toPrecision(6);
        if (!usedValues.has(valKey)) {
          usedValues.add(valKey);
          inliers.push({ obsIdx: k, cand: bestCand, pxErr: bestErr });
        }
      }
    }

    const inlierCount = inliers.length;
    if (inlierCount < 2) return;
    if (!isNormalDir && inlierCount < 3) return;

    let confSum = 0;
    let errSqSum = 0;
    let qualitySum = 0;
    let explicitPowCount = 0;
    let exactPow10Count = 0;

    for (const inl of inliers) {
      confSum += inl.cand.confidence;
      errSqSum += inl.pxErr * inl.pxErr;
      qualitySum += inl.cand.confidence * (1 - 0.35 * (inl.pxErr / maxPxErr));
      if (inl.cand.isExplicitPower10) explicitPowCount++;
      if (isExactPowerOf10(inl.cand.value)) exactPow10Count++;
    }

    const meanConf = confSum / inlierCount;
    const rmsPxErr = Math.sqrt(errSqSum / inlierCount);

    // Acceptance guards to guarantee ZERO hallucinations on blank/garbage plots
    const inlierPositions = inliers.map((x) => observations[x.obsIdx]!.pos);
    const inlierSpan = Math.max(...inlierPositions) - Math.min(...inlierPositions);

    if (inlierCount === 2) {
      const minC = Math.min(inliers[0]!.cand.confidence, inliers[1]!.cand.confidence);
      const bothNice =
        isNiceSingleValue(inliers[0]!.cand.value) && isNiceSingleValue(inliers[1]!.cand.value);
      if (minC < 0.72 || inlierSpan < 0.3 * axisSpan || !bothNice) return;
    } else {
      if (meanConf < 0.48 || inlierSpan < 0.2 * axisSpan) return;
    }

    // Domain bonuses: nice linear step spacing vs exact integer powers of 10
    let bonus = 0;
    if (scale === 'linear') {
      const sortedVals = inliers
        .map((x) => x.cand.value)
        .sort((u, v) => u - v);
      let niceSteps = 0;
      for (let m = 1; m < sortedVals.length; m++) {
        niceSteps += isNiceTickStep(sortedVals[m]! - sortedVals[m - 1]!);
      }
      if (sortedVals.length > 1) {
        bonus += 0.35 * (niceSteps / (sortedVals.length - 1)) * inlierCount;
      }
    } else {
      // Log10 bonuses: strong boost for explicit 10^k labels & exact powers of 10
      if (exactPow10Count >= 3 || (exactPow10Count >= 2 && explicitPowCount >= 2)) {
        bonus += 0.5 * exactPow10Count + 0.35 * explicitPowCount;
      } else if (explicitPowCount >= 1) {
        bonus += 0.25 * explicitPowCount;
      } else {
        // Without exact powers of 10 or 10^k notation, require strong >= 3 inlier evidence
        if (inlierCount < 3) return;
        bonus -= 0.25;
      }
    }

    if (!isNormalDir) bonus -= 0.65;

    const totalScore = qualitySum + bonus + 0.12 * (inlierSpan / axisSpan) - 0.04 * rmsPxErr;

    if (!best || totalScore > best.score) {
      best = {
        scale,
        a,
        b,
        score: totalScore,
        inliers,
        meanConf,
        rmsPxErr,
        isReversed: !isNormalDir,
      };
    }
  };

  for (let i = 0; i < observations.length; i++) {
    const obsI = observations[i]!;
    for (let j = i + 1; j < observations.length; j++) {
      const obsJ = observations[j]!;
      if (Math.abs(obsJ.pos - obsI.pos) < minPairSpan) continue;
      for (const ci of obsI.candidates) {
        if (ci.confidence < 0.32) continue;
        for (const cj of obsJ.candidates) {
          if (cj.confidence < 0.32) continue;
          evaluateModel('linear', obsI.pos, ci.value, obsJ.pos, cj.value);
          evaluateModel('log10', obsI.pos, ci.value, obsJ.pos, cj.value);
        }
      }
    }
  }

  if (!best) return null;
  const win: Hypothesis = best;

  // Weighted Least Squares (WLS) refit across all inliers
  let sw = 0;
  let sp = 0;
  let st = 0;
  let spp = 0;
  let spt = 0;

  for (const inl of win.inliers) {
    const obs = observations[inl.obsIdx]!;
    const w = Math.max(0.1, inl.cand.confidence * inl.cand.confidence);
    const p = obs.pos;
    const t = win.scale === 'log10' ? Math.log10(inl.cand.value) : inl.cand.value;
    sw += w;
    sp += w * p;
    st += w * t;
    spp += w * p * p;
    spt += w * p * t;
  }

  const denom = sw * spp - sp * sp;
  const bFit = Math.abs(denom) > 1e-9 ? (sw * spt - sp * st) / denom : win.b;
  const aFit = Math.abs(denom) > 1e-9 ? (st - bFit * sp) / sw : win.a;
  if (!Number.isFinite(aFit) || !Number.isFinite(bFit) || Math.abs(bFit) < 1e-12) {
    return null;
  }

  // Order inliers from p1 end (left for X, bottom for Y) to p2 end (right for X, top for Y)
  const orderedInliers = win.inliers.slice().sort((u, v) => {
    const pu = observations[u.obsIdx]!.pos;
    const pv = observations[v.obsIdx]!.pos;
    return axis === 'x' ? pu - pv : pv - pu;
  });

  const firstInl = orderedInliers[0]!;
  const lastInl = orderedInliers[orderedInliers.length - 1]!;
  const firstPosObs = observations[firstInl.obsIdx]!.pos;
  const lastPosObs = observations[lastInl.obsIdx]!.pos;
  const inlierSpan = Math.abs(lastPosObs - firstPosObs);

  let p1Coord: number;
  let v1: number;
  let p2Coord: number;
  let v2: number;

  if (inlierSpan >= 0.4 * axisSpan) {
    // Anchor directly to extreme inlier tick values evaluated on the WLS line (zero margin bias!)
    v1 = firstInl.cand.value;
    v2 = lastInl.cand.value;
    const t1 = win.scale === 'log10' ? Math.log10(v1) : v1;
    const t2 = win.scale === 'log10' ? Math.log10(v2) : v2;
    p1Coord = (t1 - aFit) / bFit;
    p2Coord = (t2 - aFit) / bFit;
  } else {
    // Project WLS fit onto the full spine endpoints
    p1Coord = spineStart;
    p2Coord = spineEnd;
    const t1 = aFit + bFit * p1Coord;
    const t2 = aFit + bFit * p2Coord;
    v1 = roundCleanValue(win.scale === 'log10' ? Math.pow(10, t1) : t1, win.scale);
    v2 = roundCleanValue(win.scale === 'log10' ? Math.pow(10, t2) : t2, win.scale);
  }

  if (
    !Number.isFinite(p1Coord) ||
    !Number.isFinite(p2Coord) ||
    !Number.isFinite(v1) ||
    !Number.isFinite(v2) ||
    Math.abs(p2Coord - p1Coord) < 10 ||
    v1 === v2
  ) {
    return null;
  }

  const p1: PixelPoint =
    axis === 'x' ? { px: p1Coord, py: fixedCoord } : { px: fixedCoord, py: p1Coord };
  const p2: PixelPoint =
    axis === 'x' ? { px: p2Coord, py: fixedCoord } : { px: fixedCoord, py: p2Coord };

  const inlierMap = new Map<number, ParsedTickCandidate>();
  for (const inl of win.inliers) {
    inlierMap.set(inl.obsIdx, inl.cand);
  }

  const ticks: DetectedTickLabel[] = observations
    .map((obs, idx): DetectedTickLabel | null => {
      const chosen = inlierMap.get(idx) ?? obs.candidates[0];
      if (!chosen) return null;
      return {
        axis,
        px: obs.px,
        py: obs.py,
        rawText: chosen.rawText,
        value: chosen.value,
        confidence: chosen.confidence,
        isInlier: inlierMap.has(idx),
      };
    })
    .filter((t): t is DetectedTickLabel => t !== null)
    .sort((a, b) => (axis === 'x' ? a.px - b.px : b.py - a.py));

  const fitConfidence = Math.max(
    0,
    Math.min(
      1,
      win.meanConf * (0.75 + 0.25 * Math.min(1, win.inliers.length / 4)) -
        0.03 * win.rmsPxErr,
    ),
  );

  return {
    scale: win.scale,
    confidence: Number(fitConfidence.toFixed(3)),
    inlierCount: win.inliers.length,
    p1,
    v1,
    p2,
    v2,
    ticks,
  };
}

/* ============================================================================
 * 5. Main Tick-Label OCR Pipeline (`ocrAxisTicksSync` & `autoCalibrateWithOcrSync`)
 * ============================================================================ */

function formatSummaryNumber(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e4 || abs < 1e-3) {
    return v.toExponential(1).replace(/\.0e/, 'e');
  }
  return Number(v.toPrecision(4)).toString();
}

export function buildAutoCalibrateSummary(
  plotBox: DetectedPlotBox | null,
  xFit: AxisOcrAxisFit | null,
  yFit: AxisOcrAxisFit | null,
): string {
  if (!plotBox) return 'No plot axes detected';
  if (xFit && yFit) {
    return `X: ${formatSummaryNumber(xFit.v1)} to ${formatSummaryNumber(xFit.v2)} (${xFit.scale}), Y: ${formatSummaryNumber(yFit.v1)} to ${formatSummaryNumber(yFit.v2)} (${yFit.scale})`;
  }
  if (xFit) {
    return `X: ${formatSummaryNumber(xFit.v1)} to ${formatSummaryNumber(xFit.v2)} (${xFit.scale}), Y: not detected`;
  }
  if (yFit) {
    return `X: not detected, Y: ${formatSummaryNumber(yFit.v1)} to ${formatSummaryNumber(yFit.v2)} (${yFit.scale})`;
  }
  return 'Plot axes detected (tick labels not readable)';
}

function readXAxisTicks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  plotBox: DetectedPlotBox,
): AxisOcrAxisFit | null {
  const { x: x1, y: y1, width: pw, height: ph } = plotBox.rect;
  const x2 = x1 + pw;
  const y2 = y1 + ph;

  const scaleF = Math.max(1, Math.min(2.5, Math.max(pw, ph) / 650));
  const padX = Math.max(38, Math.round(pw * 0.08));
  const bandH = Math.max(54, Math.min(180, Math.round(ph * 0.16)));

  const roiX0 = Math.max(0, Math.floor(x1 - padX));
  const roiX1 = Math.min(width - 1, Math.ceil(x2 + padX));
  const roiY0 = Math.max(0, Math.floor(y2 - Math.round(8 * scaleF)));
  const roiY1 = Math.min(height - 1, Math.ceil(y2 + bandH));
  if (roiY1 - Math.ceil(y2) < 6) return null;

  const bgRgb = estimateLocalPaperRgb(
    rgba,
    width,
    height,
    roiX0,
    Math.min(roiY1, Math.ceil(y2) + 2),
    roiX1,
    roiY1,
  );
  const roi = buildBandInkRoi(rgba, width, height, roiX0, roiY0, roiX1, roiY1, bgRgb);
  const tickNotches = detectXTickNotches(roi, y2, x1, x2);

  // Extract 8-connected blobs strictly below bottom spine (skipping spine half-width)
  const textY0 = Math.min(roiY1, Math.ceil(y2) + Math.round(2 * scaleF));
  const nextIdRef = { id: 0 };
  const maxTickW = Math.round(5 * scaleF);
  const maxTickH = Math.round(12 * scaleF);
  const maxBlobH = Math.max(42, Math.round(ph * 0.12));
  const rawBlobs = extractBlobsInSubWindow(
    roi,
    roiX0,
    textY0,
    roiX1,
    roiY1,
    0.3,
    nextIdRef,
    0.16,
  ).filter((b) => {
    // Filter spine-touching outward tick marks & stray long border lines
    if (b.minY <= Math.ceil(y2) + Math.round(3 * scaleF) && b.bw <= maxTickW && b.bh <= maxTickH) {
      return false;
    }
    if (b.bw > pw * 0.3 || b.bh > maxBlobH || b.bh > ph * 0.25) return false;
    return true;
  });

  if (rawBlobs.length === 0) return null;

  // Step 1: Isolate FIRST contiguous text row below y2 (excludes X-axis title below!)
  const yStart = textY0;
  const rowSpan = roiY1 - yStart + 1;
  const rowInkCols = new Uint16Array(rowSpan);
  for (const b of rawBlobs) {
    const a = Math.max(0, b.minY - yStart);
    const z = Math.min(rowSpan - 1, b.maxY - yStart);
    for (let r = a; r <= z; r++) {
      rowInkCols[r] = rowInkCols[r]! + b.bw;
    }
  }

  let bandTop = -1;
  let bandBot = -1;
  let r = 0;
  while (r < rowSpan) {
    if (rowInkCols[r]! === 0) {
      r++;
      continue;
    }
    const start = r;
    let end = r;
    let gap = 0;
    r++;
    while (r < rowSpan) {
      if (rowInkCols[r]! > 0) {
        end = r;
        gap = 0;
      } else {
        gap++;
        if (gap > 2) break;
      }
      r++;
    }
    const h = end - start + 1;
    // Skip tiny detached 1-3px tick tips; take first real text row (height >= 5px)
    if (h >= 5) {
      bandTop = yStart + start;
      bandBot = yStart + end;
      break;
    }
  }

  if (bandTop < 0) return null;

  // Keep blobs belonging to the first tick label row
  const rowBlobs = rawBlobs.filter(
    (b) => b.maxY >= bandTop - 2 && b.minY <= bandBot + 2,
  );
  if (rowBlobs.length === 0) return null;

  const tallHeights = rowBlobs.filter((b) => b.bh >= 5).map((b) => b.bh);
  const medH = medianNum(tallHeights, bandBot - bandTop + 1);

  const mergedBlobs = mergeVerticalCharFragments(roi, rowBlobs, medH);
  const splitBlobs = splitTouchingBlobs(roi, mergedBlobs, medH, nextIdRef);
  splitBlobs.sort((a, b) => a.minX - b.minX);

  const charWidths = splitBlobs
    .filter((b) => b.bh >= Math.max(4, medH * 0.5))
    .map((b) => b.bw);
  const medCharW = medianNum(charWidths, Math.max(5, medH * 0.65));
  // Scale intra-token gap with character height `medH` so narrow '1's / superscripts on log plots
  // never shrink maxCharGap below normal kerning!
  const maxCharGap = Math.min(medH * 1.05, Math.max(5, medH * 0.72, medCharW * 0.95));

  // Step 2: Group adjacent character blobs into tick tokens
  const tokens: InkBlob[][] = [];
  for (const b of splitBlobs) {
    const cur = tokens[tokens.length - 1];
    if (!cur) {
      tokens.push([b]);
      continue;
    }
    const prevMaxX = Math.max(...cur.map((p) => p.maxX));
    const gap = b.minX - prevMaxX;
    if (gap <= maxCharGap && cur.length < 9) {
      cur.push(b);
    } else {
      tokens.push([b]);
    }
  }

  // Step 3: Parse each tick token & anchor to spine tick notch (or token center)
  const observations: TickObservation[] = [];
  for (const rawTok of tokens) {
    const tok = recoverFaintBaselineDots(roi, rawTok, medH, nextIdRef);
    const { candidates } = parseTickTokenBlobs(roi, tok, medH);
    if (candidates.length === 0) continue;

    const tokMinX = Math.min(...tok.map((b) => b.minX));
    const tokMaxX = Math.max(...tok.map((b) => b.maxX));
    const labelCx = 0.5 * (tokMinX + tokMaxX);

    // Snap to nearest vertical tick mark notch within +/-13 px
    let bestNotch = labelCx;
    let bestDist = 13.5;
    for (const nx of tickNotches) {
      const d = Math.abs(nx - labelCx);
      if (d < bestDist) {
        bestDist = d;
        bestNotch = nx;
      }
    }

    // Also allow matching base "10" center for wide power-of-10 labels like "10^-1"
    if (bestDist >= 13.5 && tok.length >= 3 && candidates[0]!.isExplicitPower10) {
      const baseCx = 0.5 * (tok[0]!.minX + tok[1]!.maxX);
      for (const nx of tickNotches) {
        const d = Math.abs(nx - baseCx);
        if (d < 13.5 && d < bestDist) {
          bestDist = d;
          bestNotch = nx;
        }
      }
    }

    observations.push({
      axis: 'x',
      pos: bestNotch,
      px: bestNotch,
      py: y2,
      candidates,
    });
  }

  // Step 4: RANSAC Linear/Log10 fit
  return fitAxisRansac('x', observations, x1, x2, y2);
}

function readYAxisTicks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  plotBox: DetectedPlotBox,
): AxisOcrAxisFit | null {
  const { x: x1, y: y1, width: pw, height: ph } = plotBox.rect;
  const y2 = y1 + ph;

  const scaleF = Math.max(1, Math.min(2.5, Math.max(pw, ph) / 650));
  const bandW = Math.max(105, Math.min(260, Math.round(pw * 0.24)));
  const padYTop = Math.max(18, Math.round(ph * 0.05));
  // Keep bottom padding tight so X-axis tick labels below y2 NEVER enter Y-band!
  const padYBot = Math.min(Math.round(10 * scaleF), Math.max(7, Math.round(ph * 0.025)));

  const roiX0 = Math.max(0, Math.floor(x1 - bandW));
  const roiX1 = Math.min(width - 1, Math.ceil(x1 + Math.round(8 * scaleF)));
  const roiY0 = Math.max(0, Math.floor(y1 - padYTop));
  const roiY1 = Math.min(height - 1, Math.ceil(y2 + padYBot));
  if (Math.floor(x1) - roiX0 < 8) return null;

  const bgRgb = estimateLocalPaperRgb(
    rgba,
    width,
    height,
    roiX0,
    roiY0,
    Math.max(roiX0, Math.floor(x1) - Math.round(3 * scaleF)),
    roiY1,
  );
  const roi = buildBandInkRoi(rgba, width, height, roiX0, roiY0, roiX1, roiY1, bgRgb);
  const tickNotches = detectYTickNotches(roi, x1, y1, y2);

  // Extract 8-connected blobs strictly left of left spine (skipping spine half-width)
  const textX1 = Math.max(roiX0, Math.floor(x1) - Math.round(2 * scaleF));
  const nextIdRef = { id: 0 };
  const maxTickH = Math.round(5 * scaleF);
  const maxTickW = Math.round(12 * scaleF);
  const maxBlobH = Math.max(42, Math.round(ph * 0.12));
  const maxBlobW = Math.max(64, Math.round(pw * 0.12));
  const rawBlobs = extractBlobsInSubWindow(
    roi,
    roiX0,
    roiY0,
    textX1,
    roiY1,
    0.3,
    nextIdRef,
    0.16,
  ).filter((b) => {
    // Filter spine-touching outward horizontal tick marks & stray long frame lines
    if (b.maxX >= Math.floor(x1) - Math.round(3 * scaleF) && b.bh <= maxTickH && b.bw <= maxTickW) {
      return false;
    }
    if (b.bh > ph * 0.25 || b.bh > maxBlobH || b.bw > maxBlobW) return false;
    return true;
  });

  if (rawBlobs.length === 0) return null;

  // Step 1: Isolate the rightmost tick-label column band (excludes rotated Y-axis title further left!)
  const colSpan = textX1 - roiX0 + 1;
  const colInkRows = new Uint16Array(colSpan);
  for (const b of rawBlobs) {
    const a = Math.max(0, b.minX - roiX0);
    const z = Math.min(colSpan - 1, b.maxX - roiX0);
    for (let c = a; c <= z; c++) {
      colInkRows[c] = colInkRows[c]! + b.bh;
    }
  }

  const allTallH = rawBlobs.filter((b) => b.bh >= 5).map((b) => b.bh);
  const approxMedH = medianNum(allTallH, 10);
  const gutterWidthThresh = Math.max(9, Math.round(approxMedH * 0.95));

  // Walk leftward from right edge of Y-band: require real tick column ink before cutting at gutter
  let tickColMinX = roiX0;
  let tickColInkAccum = 0;
  let emptyRun = 0;
  for (let c = colSpan - 1; c >= 0; c--) {
    if (colInkRows[c]! > 0) {
      tickColInkAccum += colInkRows[c]!;
      emptyRun = 0;
    } else if (tickColInkAccum >= Math.max(12, approxMedH * 1.4)) {
      emptyRun++;
      if (emptyRun >= gutterWidthThresh) {
        tickColMinX = roiX0 + c + emptyRun;
        break;
      }
    }
  }

  const colBlobs = rawBlobs.filter((b) => b.minX >= tickColMinX - 1);
  if (colBlobs.length === 0) return null;

  const tallHeights = colBlobs.filter((b) => b.bh >= 5).map((b) => b.bh);
  const medH = medianNum(tallHeights, approxMedH);
  const splitBlobs = splitTouchingBlobs(roi, colBlobs, medH, nextIdRef);

  // Step 2: Group blobs into horizontal Y-tick rows (attaching raised superscripts to their base row!)
  // Sort by vertical center (tall blobs first so base rows seed cleanly)
  const sortedByY = splitBlobs.slice().sort((a, b) => {
    const aTall = a.bh >= medH * 0.65 ? 0 : 1;
    const bTall = b.bh >= medH * 0.65 ? 0 : 1;
    if (aTall !== bTall) return aTall - bTall;
    return a.cy - b.cy;
  });

  interface YRow {
    blobs: InkBlob[];
    minY: number;
    maxY: number;
    baseMinY: number;
    baseMaxY: number;
  }
  const rows: YRow[] = [];

  for (const b of sortedByY) {
    let targetRow: YRow | null = null;
    let bestDist = Infinity;

    for (const row of rows) {
      const overlapY = Math.min(b.maxY, row.maxY) - Math.max(b.minY, row.minY);
      const rowH = Math.max(medH, row.baseMaxY - row.baseMinY + 1);
      // Direct vertical overlap OR elevated superscript right beside this row
      const isDirect = overlapY >= -1;
      const isSuperscriptAttach =
        b.bh <= rowH * 0.92 &&
        b.maxY <= row.baseMaxY &&
        b.minY >= row.baseMinY - 0.65 * rowH &&
        b.maxY >= row.baseMinY - 2;

      if (isDirect || isSuperscriptAttach) {
        const d = Math.abs(b.cy - 0.5 * (row.baseMinY + row.baseMaxY));
        if (d < bestDist) {
          bestDist = d;
          targetRow = row;
        }
      }
    }

    if (targetRow) {
      targetRow.blobs.push(b);
      if (b.minY < targetRow.minY) targetRow.minY = b.minY;
      if (b.maxY > targetRow.maxY) targetRow.maxY = b.maxY;
      if (b.bh >= medH * 0.72) {
        if (b.minY < targetRow.baseMinY) targetRow.baseMinY = b.minY;
        if (b.maxY > targetRow.baseMaxY) targetRow.baseMaxY = b.maxY;
      }
    } else {
      rows.push({
        blobs: [b],
        minY: b.minY,
        maxY: b.maxY,
        baseMinY: b.minY,
        baseMaxY: b.maxY,
      });
    }
  }

  const charWidths = splitBlobs
    .filter((b) => b.bh >= Math.max(4, medH * 0.5))
    .map((b) => b.bw);
  const medCharW = medianNum(charWidths, Math.max(5, medH * 0.65));
  const maxCharGap = Math.min(medH * 1.05, Math.max(5, medH * 0.75, medCharW * 0.95));

  // Per row, pick ONLY the rightmost contiguous token closest to x1 (safety net against left-margin text)
  const rowTokens: Array<{ blobs: InkBlob[]; rightX: number }> = [];
  for (const row of rows) {
    const rb = mergeVerticalCharFragments(roi, row.blobs, medH).sort(
      (a, b) => a.minX - b.minX,
    );
    const groups: InkBlob[][] = [];
    for (const b of rb) {
      const cur = groups[groups.length - 1];
      if (!cur) {
        groups.push([b]);
      } else {
        const prevMaxX = Math.max(...cur.map((p) => p.maxX));
        if (b.minX - prevMaxX <= maxCharGap && cur.length < 9) {
          cur.push(b);
        } else {
          groups.push([b]);
        }
      }
    }
    const rightmost = groups[groups.length - 1];
    if (rightmost && rightmost.length > 0) {
      const rightX = Math.max(...rightmost.map((b) => b.maxX));
      rowTokens.push({ blobs: rightmost, rightX });
    }
  }

  if (rowTokens.length === 0) return null;

  const medRightX = medianNum(
    rowTokens.map((t) => t.rightX),
    x1 - 10,
  );
  const maxRightOffset = Math.max(24, medCharW * 3.0);

  // Step 3: Parse each Y-tick token & anchor to spine tick notch (or base vertical center)
  const observations: TickObservation[] = [];
  for (const rt of rowTokens) {
    if (Math.abs(rt.rightX - medRightX) > maxRightOffset) continue;
    const tokBlobs = recoverFaintBaselineDots(roi, rt.blobs, medH, nextIdRef);
    const { candidates, baseCenterY } = parseTickTokenBlobs(roi, tokBlobs, medH);
    if (candidates.length === 0) continue;

    let bestNotch = baseCenterY;
    let bestDist = 10.5;
    for (const ny of tickNotches) {
      const d = Math.abs(ny - baseCenterY);
      if (d < bestDist) {
        bestDist = d;
        bestNotch = ny;
      }
    }

    observations.push({
      axis: 'y',
      pos: bestNotch,
      px: x1,
      py: bestNotch,
      candidates,
    });
  }

  // Step 4: RANSAC Linear/Log10 fit (spineStart = bottom y2, spineEnd = top y1)
  return fitAxisRansac('y', observations, y2, y1, x1);
}

/**
 * Run local offline tick-label OCR + linear/log10 scale fitting on a detected plot box.
 */
export function ocrAxisTicksSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  plotBox: DetectedPlotBox,
): { xFit: AxisOcrAxisFit | null; yFit: AxisOcrAxisFit | null; summary: string } {
  const fp = computeRgbaFingerprint(rgba, width, height);
  const r = plotBox.rect;
  const cacheKey = `${width}x${height}@${rgba.byteOffset}|${Math.round(r.x * 10)},${Math.round(r.y * 10)},${Math.round(r.width * 10)},${Math.round(r.height * 10)}`;
  let bufMap = ocrAxisCache.get(rgba.buffer);
  const cached = bufMap?.get(cacheKey);
  if (cached && cached.fp === fp) {
    return {
      xFit: cloneAxisFit(cached.xFit),
      yFit: cloneAxisFit(cached.yFit),
      summary: cached.summary,
    };
  }

  const xFit = readXAxisTicks(rgba, width, height, plotBox);
  const yFit = readYAxisTicks(rgba, width, height, plotBox);
  const summary = buildAutoCalibrateSummary(plotBox, xFit, yFit);

  if (!bufMap) {
    bufMap = new Map();
    ocrAxisCache.set(rgba.buffer, bufMap);
  }
  if (bufMap.size >= 16 && !bufMap.has(cacheKey)) {
    const oldest = bufMap.keys().next().value;
    if (oldest !== undefined) bufMap.delete(oldest);
  }
  bufMap.set(cacheKey, { fp, xFit, yFit, summary });
  return {
    xFit: cloneAxisFit(xFit),
    yFit: cloneAxisFit(yFit),
    summary,
  };
}

/**
 * Complete end-to-end auto-calibration pipeline:
 * 1) Detect 1-4 plot panels (`detectPlotPanelsSync`, falling back to `detectPlotBoxSync`)
 * 2) Select `panels[panelIndex ?? 0]`
 * 3) Read X/Y axis tick labels & auto-detect linear/log10 scales (`ocrAxisTicksSync`)
 */
export function autoCalibrateWithOcrSync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  panelIndex = 0,
): AutoCalibrateResult {
  let panels = detectPlotPanelsSync(rgba, width, height);
  if (panels.length === 0) {
    const legacy = detectPlotBoxSync(rgba, width, height);
    if (legacy) panels = [legacy];
  }

  const clampedIdx =
    panels.length > 0 ? Math.max(0, Math.min(panels.length - 1, panelIndex)) : 0;
  const plotBox = panels[clampedIdx] ?? null;

  if (!plotBox) {
    return {
      plotBox: null,
      panels: [],
      xFit: null,
      yFit: null,
      summary: 'No plot axes detected',
    };
  }

  const ocrRes = ocrAxisTicksSync(rgba, width, height, plotBox);
  let xFit = ocrRes.xFit;
  const yFit = ocrRes.yFit;

  // Stacked multi-panel shared X-axis inheritance:
  // When the active panel has no X-ticks directly below its bottom spine (e.g. top panel of a
  // vertically stacked 2-panel figure where X-ticks appear only under the bottom panel),
  // inherit X calibration from a vertically aligned sibling panel and project onto active.y2!
  if (xFit === null && panels.length > 1) {
    const activeX1 = plotBox.rect.x;
    const activeX2 = plotBox.rect.x + plotBox.rect.width;
    const activeY1 = plotBox.rect.y;
    const activeY2 = plotBox.rect.y + plotBox.rect.height;

    const alignedPeers = panels
      .filter((p) => {
        if (p === plotBox) return false;
        const px1 = p.rect.x;
        const px2 = p.rect.x + p.rect.width;
        return Math.abs(px1 - activeX1) <= 12 && Math.abs(px2 - activeX2) <= 12;
      })
      .sort((a, b) => {
        // Prefer panels below active (bottom-most first), then panels above active
        const aBelow = a.rect.y > activeY1 ? 0 : 1;
        const bBelow = b.rect.y > activeY1 ? 0 : 1;
        if (aBelow !== bBelow) return aBelow - bBelow;
        return b.rect.y - a.rect.y;
      });

    for (const peer of alignedPeers) {
      const peerX = readXAxisTicks(rgba, width, height, peer);
      if (peerX) {
        xFit = {
          ...peerX,
          p1: { px: peerX.p1.px, py: activeY2 },
          p2: { px: peerX.p2.px, py: activeY2 },
          ticks: peerX.ticks.map((t) => ({ ...t, py: activeY2 })),
        };
        break;
      }
    }
  }

  const summary = buildAutoCalibrateSummary(plotBox, xFit, yFit);
  return {
    plotBox,
    panels,
    xFit,
    yFit,
    summary,
  };
}
