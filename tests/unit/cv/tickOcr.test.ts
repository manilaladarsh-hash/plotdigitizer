/**
 * Comprehensive Unit Tests for Local Offline Scientific Tick-Label OCR,
 * Auto Linear/Log10 Scale Detection, and Multi-Panel Plot Detection.
 *
 * Covers:
 * - Multi-font glyph template classification & Euler hole topology (0/1/2 holes, top/mid/bot)
 * - Rendered `xy-multicurve` (X: 0..10 linear, Y: 0..100 linear, < 2% pixelToData accuracy)
 * - Rendered `loglog-errorbars` (X: 1..1000 log10, Y: 0.1..100 log10, 10^-1..10^3 OCR)
 * - Rendered `heatmap-spectroscopy` (X: 0..10 linear, Y: 0..100 linear, Viridis + colorbar ignored)
 * - Rendered `dual-panel-inset` (Dual-Y colored blue #0072B2 left ticks: X 0..50, Y 0..10)
 * - Negative & decimal ticks (-2.5, 0, 2.5 and -100, -50, 0, 50, 100)
 * - Typographical superscript exponents (10^-2, 10^-1, 10^0, 10^1, 10^2) & E-notation (1e-3..1e0)
 * - Multi-panel detection (`detectPlotPanelsSync`): side-by-side 2-panel, main+inset, 2x2 grid
 * - Zero hallucinations on blank, unlabeled, and categorical-label images
 * - CVWorkerClient `autoCalibrateWithOcr` RPC & < 150ms performance budget
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { AxisSystem, RgbColor } from '../../../src/types/domain.ts';
import type { AxisOcrAxisFit } from '../../../src/types/worker.ts';
import { generateSampleImage } from '../../../src/samples/index.ts';
import { pixelToData, solveAxisSystem } from '../../../src/core/calibration/index.ts';
import {
  BITMAP_5X7_FONT,
  autoCalibrateWithOcrSync,
  classifyGlyphPatch,
  detectPlotPanelsSync,
  extractGlyphTopology,
  getGlyphTemplates,
  ocrAxisTicksSync,
} from '../../../src/core/cv/index.ts';
import type { GlyphChar } from '../../../src/core/cv/glyphTemplates.ts';
import { createCVWorkerClient } from '../../../src/workers/cvClient.ts';

/* ============================================================================
 * Pure-Node Scientific Plot & Crisp/Anti-Aliased Text Raster Helpers
 * ============================================================================ */

const DARK_INK: RgbColor = { r: 15, g: 23, b: 42 };
const BLUE_INK: RgbColor = { r: 0, g: 114, b: 178 };

// Extra uppercase letters purely for rendering realistic axis titles ("ENERGY", "INTENSITY")
// so tests verify tick-band isolation excludes axis titles cleanly!
const TITLE_LETTERS: Record<string, readonly string[]> = {
  A: ['01110', '10001', '11111', '10001', '10001', '10001', '10001'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  F: ['11111', '10000', '11110', '10000', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
};

function makeBlankRgba(
  width: number,
  height: number,
  bg: RgbColor = { r: 255, g: 255, b: 255 },
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    buf[off] = bg.r;
    buf[off + 1] = bg.g;
    buf[off + 2] = bg.b;
    buf[off + 3] = 255;
  }
  return buf;
}

function blendPx(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  color: RgbColor,
  alpha = 1,
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= width || iy < 0 || iy >= height || alpha <= 0) return;
  const off = (iy * width + ix) * 4;
  if (alpha >= 0.999) {
    buf[off] = color.r;
    buf[off + 1] = color.g;
    buf[off + 2] = color.b;
    buf[off + 3] = 255;
    return;
  }
  const inv = 1 - alpha;
  buf[off] = Math.round(color.r * alpha + buf[off]! * inv);
  buf[off + 1] = Math.round(color.g * alpha + buf[off + 1]! * inv);
  buf[off + 2] = Math.round(color.b * alpha + buf[off + 2]! * inv);
  buf[off + 3] = 255;
}

function strokeRectPx(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbColor = DARK_INK,
  thickness = 2,
): void {
  const half = Math.floor(thickness / 2);
  for (let x = Math.round(x0); x <= Math.round(x1); x++) {
    for (let d = -half; d <= half; d++) {
      blendPx(buf, width, height, x, Math.round(y0) + d, color);
      blendPx(buf, width, height, x, Math.round(y1) + d, color);
    }
  }
  for (let y = Math.round(y0); y <= Math.round(y1); y++) {
    for (let d = -half; d <= half; d++) {
      blendPx(buf, width, height, Math.round(x0) + d, y, color);
      blendPx(buf, width, height, Math.round(x1) + d, y, color);
    }
  }
}

function drawTickNotch(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbColor = DARK_INK,
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + t * (x1 - x0);
    const y = y0 + t * (y1 - y0);
    blendPx(buf, width, height, x, y, color);
    if (Math.abs(x1 - x0) < Math.abs(y1 - y0)) {
      blendPx(buf, width, height, x + 1, y, color, 0.7);
    } else {
      blendPx(buf, width, height, x, y + 1, color, 0.7);
    }
  }
}

function getCharBitmap(ch: string): readonly string[] | null {
  if (ch in BITMAP_5X7_FONT) {
    return BITMAP_5X7_FONT[ch as GlyphChar];
  }
  if (ch in TITLE_LETTERS) {
    return TITLE_LETTERS[ch]!;
  }
  return null;
}

/**
 * Draw crisp or lightly anti-aliased bitmap scientific tick text onto RGBA buffer.
 * Supports baseline alignment for '.', '-', '^', 'e', and optional scale factor.
 */
function drawBitmapText(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  text: string,
  anchorX: number,
  anchorY: number,
  opts: {
    align?: 'left' | 'center' | 'right';
    scale?: number;
    color?: RgbColor;
    antiAlias?: boolean;
  } = {},
): void {
  const scale = opts.scale ?? 1.6;
  const color = opts.color ?? DARK_INK;
  const gap = Math.max(2, Math.round(1.5 * scale));
  const fullH = Math.round(7 * scale);

  const items: Array<{ ch: string; rows: readonly string[]; pw: number; ph: number; yOff: number }> =
    [];
  let totalW = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ' ') {
      totalW += Math.round(3 * scale);
      continue;
    }
    const rows = getCharBitmap(ch);
    if (!rows) continue;
    const bw = rows[0]!.length;
    const bh = rows.length;
    const pw = Math.max(2, Math.round(bw * scale));
    const ph = Math.max(1, Math.round(bh * scale));
    let yOff = 0;
    if (ch === '.') yOff = fullH - ph;
    else if (ch === '-') yOff = Math.round((fullH - ph) * 0.5);
    else if (ch === '+') yOff = Math.round((fullH - ph) * 0.5);
    else if (ch === '^') yOff = 0;
    else if (ch === 'e') yOff = fullH - ph;

    items.push({ ch, rows, pw, ph, yOff });
    totalW += pw + (i < text.length - 1 ? gap : 0);
  }

  let curX = Math.round(anchorX);
  if (opts.align === 'center') curX = Math.round(anchorX - totalW * 0.5);
  else if (opts.align === 'right') curX = Math.round(anchorX - totalW);
  const topY = Math.round(anchorY - fullH * 0.5);

  for (const item of items) {
    const bh = item.rows.length;
    const bw = item.rows[0]!.length;
    for (let dy = 0; dy < item.ph; dy++) {
      const sy = Math.min(bh - 1, Math.floor((dy / item.ph) * bh));
      const row = item.rows[sy]!;
      for (let dx = 0; dx < item.pw; dx++) {
        const sx = Math.min(bw - 1, Math.floor((dx / item.pw) * bw));
        if (row[sx] === '1') {
          blendPx(buf, width, height, curX + dx, topY + item.yOff + dy, color, 1);
          if (opts.antiAlias) {
            blendPx(buf, width, height, curX + dx + 1, topY + item.yOff + dy, color, 0.28);
          }
        }
      }
    }
    curX += item.pw + gap;
  }
}

/**
 * Draw typographical superscript power-of-10 label (e.g. "10" + raised smaller "-2" or "2")
 * WITHOUT an explicit caret '^', simulating Matplotlib / LaTeX / Nature tick typography.
 */
function drawSuperscriptPower10(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  exponent: number,
  anchorX: number,
  anchorY: number,
  opts: { align?: 'center' | 'right'; baseScale?: number; color?: RgbColor } = {},
): void {
  const baseScale = opts.baseScale ?? 1.8;
  const supScale = baseScale * 0.62;
  const color = opts.color ?? DARK_INK;
  const expStr = String(exponent);

  const baseW = Math.round(12 * baseScale);
  const supCharW = Math.round(5 * supScale) + 2;
  const supW = expStr.length * supCharW;
  const totalW = baseW + 2 + supW;

  let startX = anchorX;
  if (opts.align === 'center') startX = anchorX - totalW * 0.5;
  else if (opts.align === 'right') startX = anchorX - totalW;

  drawBitmapText(buf, width, height, '10', startX, anchorY + 1, {
    align: 'left',
    scale: baseScale,
    color,
  });
  drawBitmapText(buf, width, height, expStr, startX + baseW + 2, anchorY - Math.round(4.5 * baseScale), {
    align: 'left',
    scale: supScale,
    color,
  });
}

function buildSolvedAxisFromFits(xFit: AxisOcrAxisFit, yFit: AxisOcrAxisFit): AxisSystem {
  return solveAxisSystem({
    id: 'ocr-calibrated',
    name: 'OCR Calibrated',
    plotType: 'xy',
    calibrationModel: 'affine',
    noRotation: true,
    pins: [
      { id: 'x1', role: 'x1', px: xFit.p1.px, py: xFit.p1.py, valX: xFit.v1 },
      { id: 'x2', role: 'x2', px: xFit.p2.px, py: xFit.p2.py, valX: xFit.v2 },
      { id: 'y1', role: 'y1', px: yFit.p1.px, py: yFit.p1.py, valY: yFit.v1 },
      { id: 'y2', role: 'y2', px: yFit.p2.px, py: yFit.p2.py, valY: yFit.v2 },
    ],
    xScale: { type: xFit.scale, label: 'X' },
    yScale: { type: yFit.scale, label: 'Y' },
    quality: { isValid: true, warnings: [] },
  });
}

/* ============================================================================
 * 1. Multi-Font Glyph Templates & Topological Features
 * ============================================================================ */

describe('glyphTemplates: multi-font templates & Euler hole topology', () => {
  it('compiles multi-font templates and accurately extracts Euler hole topology', () => {
    const templates = getGlyphTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(96);

    const patchFromBitmap = (ch: GlyphChar): { patch: Float32Array; bw: number; bh: number } => {
      const rows = BITMAP_5X7_FONT[ch];
      const bh = rows.length;
      const bw = rows[0]!.length;
      const patch = new Float32Array(bw * bh);
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          patch[y * bw + x] = rows[y]![x] === '1' ? 1 : 0;
        }
      }
      return { patch, bw, bh };
    };

    // Verify canonical Euler hole counts & vertical hole positions
    const topo0 = extractGlyphTopology(
      patchFromBitmap('0').patch,
      patchFromBitmap('0').bw,
      patchFromBitmap('0').bh,
    );
    expect(topo0.holeCount).toBe(1);
    expect(topo0.holeVerticalPos).toBe('middle');

    const topo6 = extractGlyphTopology(
      patchFromBitmap('6').patch,
      patchFromBitmap('6').bw,
      patchFromBitmap('6').bh,
    );
    expect(topo6.holeCount).toBe(1);
    expect(topo6.holeVerticalPos).toBe('bottom');

    const topo9 = extractGlyphTopology(
      patchFromBitmap('9').patch,
      patchFromBitmap('9').bw,
      patchFromBitmap('9').bh,
    );
    expect(topo9.holeCount).toBe(1);
    expect(topo9.holeVerticalPos).toBe('top');

    const topo8 = extractGlyphTopology(
      patchFromBitmap('8').patch,
      patchFromBitmap('8').bw,
      patchFromBitmap('8').bh,
    );
    expect(topo8.holeCount).toBe(2);
    expect(topo8.holeVerticalPos).toBe('both');

    for (const openCh of ['1', '2', '3', '5', '7'] as const) {
      const p = patchFromBitmap(openCh);
      expect(extractGlyphTopology(p.patch, p.bw, p.bh).holeCount).toBe(0);
    }

    // Verify 100% top-1 digit recognition on all digits 0-9
    for (const d of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const) {
      const p = patchFromBitmap(d);
      const ranked = classifyGlyphPatch(p.patch, p.bw, p.bh, {
        lineTop: 0,
        lineHeight: 7,
        blobTop: 0,
        blobBottom: 6,
      });
      expect(ranked[0]?.char).toBe(d);
      expect(ranked[0]?.score).toBeGreaterThan(0.8);
    }
  });
});

/* ============================================================================
 * 2. Built-In Sample Plots: xy-multicurve, loglog-errorbars, heatmap-spectroscopy, dual-panel-inset
 * ============================================================================ */

describe('tickOcr: scientific sample plots & calibration accuracy', () => {
  beforeAll(() => {
    // Warm up template bank & full OCR hot path (panel detection + glyph NCC + RANSAC) once
    // so steady-state < 150ms timing never flakes under parallel Vitest CPU load.
    getGlyphTemplates();
    const warm = makeBlankRgba(360, 260);
    strokeRectPx(warm, 360, 260, 60, 24, 320, 200);
    for (const [i, lbl] of ['0', '5', '10'].entries()) {
      const px = 60 + (i / 2) * 260;
      drawTickNotch(warm, 360, 260, px, 200, px, 205);
      drawBitmapText(warm, 360, 260, lbl, px, 218, { align: 'center', scale: 1.5 });
    }
    for (const [i, lbl] of ['0', '50', '100'].entries()) {
      const py = 200 - (i / 2) * 176;
      drawTickNotch(warm, 360, 260, 55, py, 60, py);
      drawBitmapText(warm, 360, 260, lbl, 50, py, { align: 'right', scale: 1.5 });
    }
    autoCalibrateWithOcrSync(warm, 360, 260);
  });

  it('auto-calibrates xy-multicurve (X: 0..10 linear, Y: 0..100 linear) with < 2% pixelToData error', () => {
    const sample = generateSampleImage('xy-multicurve');
    const W = sample.imageData.width;
    const H = sample.imageData.height;
    const rgba = new Uint8ClampedArray(sample.imageData.data);

    // Overlay exact xy-multicurve tick labels & axis titles at renderer.ts coordinates
    const x0 = 110;
    const x1 = 790;
    const y0 = 56;
    const y1 = 476;
    for (let x = 0; x <= 10; x += 2) {
      const px = x0 + (x / 10) * (x1 - x0);
      drawBitmapText(rgba, W, H, String(x), px, y1 + 20, { align: 'center', scale: 1.7, antiAlias: true });
    }
    for (let y = 0; y <= 100; y += 20) {
      const py = y1 - (y / 100) * (y1 - y0);
      drawBitmapText(rgba, W, H, String(y), x0 - 12, py, { align: 'right', scale: 1.7, antiAlias: true });
    }
    // Axis titles (MUST be excluded from tick bands!)
    drawBitmapText(rgba, W, H, 'ENERGY', (x0 + x1) / 2, 526, { align: 'center', scale: 1.8 });
    drawBitmapText(rgba, W, H, 'INT', 24, (y0 + y1) / 2, { align: 'center', scale: 1.8 });

    const t0 = performance.now();
    const res = autoCalibrateWithOcrSync(rgba, W, H);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(150);
    expect(res.panels.length).toBe(1);
    expect(res.plotBox).not.toBeNull();
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();

    expect(res.xFit!.scale).toBe('linear');
    expect(res.yFit!.scale).toBe('linear');
    expect(res.xFit!.v1).toBeCloseTo(0, 3);
    expect(res.xFit!.v2).toBeCloseTo(10, 3);
    expect(res.yFit!.v1).toBeCloseTo(0, 3);
    expect(res.yFit!.v2).toBeCloseTo(100, 3);
    expect(res.xFit!.inlierCount).toBeGreaterThanOrEqual(5);
    expect(res.yFit!.inlierCount).toBeGreaterThanOrEqual(5);
    expect(res.summary).toContain('linear');

    // Verify end-to-end calibrated pixelToData accuracy < 2% across the entire plot
    const axis = buildSolvedAxisFromFits(res.xFit!, res.yFit!);
    for (const [trueX, trueY] of [
      [2.5, 25],
      [5.0, 50],
      [7.5, 85],
      [1.0, 90],
    ] as const) {
      const px = x0 + (trueX / 10) * (x1 - x0);
      const py = y1 - (trueY / 100) * (y1 - y0);
      const pt = pixelToData(axis, px, py);
      expect(pt).not.toBeNull();
      expect(Math.abs(pt!.x - trueX) / 10).toBeLessThan(0.02);
      expect(Math.abs(pt!.y - trueY) / 100).toBeLessThan(0.02);
    }
  });

  it('auto-calibrates loglog-errorbars (X: 1..1000 log10, Y: 0.1..100 log10) from 10^-1..10^3 labels', () => {
    const sample = generateSampleImage('loglog-errorbars');
    const W = sample.imageData.width;
    const H = sample.imageData.height;
    const rgba = new Uint8ClampedArray(sample.imageData.data);

    const x0 = 115;
    const x1 = 795;
    const y0 = 56;
    const y1 = 476;
    const toPxX = (x: number) => x0 + (Math.log10(x) / 3) * (x1 - x0);
    const toPxY = (y: number) => y1 - ((Math.log10(y) + 1) / 3) * (y1 - y0);

    for (const [val, label] of [
      [1, '10^0'],
      [10, '10^1'],
      [100, '10^2'],
      [1000, '10^3'],
    ] as const) {
      drawBitmapText(rgba, W, H, label, toPxX(val), y1 + 20, { align: 'center', scale: 1.6 });
    }
    for (const [val, label] of [
      [0.1, '10^-1'],
      [1, '10^0'],
      [10, '10^1'],
      [100, '10^2'],
    ] as const) {
      drawBitmapText(rgba, W, H, label, x0 - 12, toPxY(val), { align: 'right', scale: 1.6 });
    }
    drawBitmapText(rgba, W, H, 'FREQ', (x0 + x1) / 2, 526, { align: 'center', scale: 1.8 });

    const res = autoCalibrateWithOcrSync(rgba, W, H);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.scale).toBe('log10');
    expect(res.yFit!.scale).toBe('log10');
    expect(res.xFit!.v1).toBeCloseTo(1, 3);
    expect(res.xFit!.v2).toBeCloseTo(1000, 1);
    expect(res.yFit!.v1).toBeCloseTo(0.1, 3);
    expect(res.yFit!.v2).toBeCloseTo(100, 1);
    expect(res.xFit!.inlierCount).toBe(4);
    expect(res.yFit!.inlierCount).toBe(4);
    expect(res.summary).toContain('log10');

    // Verify log-space calibration accuracy (< 2% relative error across 3 decades)
    const axis = buildSolvedAxisFromFits(res.xFit!, res.yFit!);
    const mid = pixelToData(axis, toPxX(31.6227766), toPxY(3.16227766));
    expect(mid).not.toBeNull();
    expect(Math.abs(Math.log10(mid!.x) - 1.5)).toBeLessThan(0.03);
    expect(Math.abs(Math.log10(mid!.y) - 0.5)).toBeLessThan(0.03);
  });

  it('auto-calibrates heatmap-spectroscopy (X: 0..10 linear, Y: 0..100 linear) ignoring Viridis interior & colorbar', () => {
    const sample = generateSampleImage('heatmap-spectroscopy');
    const W = sample.imageData.width;
    const H = sample.imageData.height;
    const rgba = new Uint8ClampedArray(sample.imageData.data);

    const x0 = 100;
    const x1 = 680;
    const y0 = 56;
    const y1 = 476;
    for (let x = 0; x <= 10; x += 2) {
      const px = x0 + (x / 10) * (x1 - x0);
      drawBitmapText(rgba, W, H, String(x), px, y1 + 20, { align: 'center', scale: 1.7 });
    }
    for (let y = 0; y <= 100; y += 20) {
      const py = y1 - (y / 100) * (y1 - y0);
      drawBitmapText(rgba, W, H, String(y), x0 - 12, py, { align: 'right', scale: 1.7 });
    }

    const res = autoCalibrateWithOcrSync(rgba, W, H);
    // Must detect ONLY the main heatmap frame (NOT colorbar or solid Viridis interior!)
    expect(res.panels.length).toBe(1);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.scale).toBe('linear');
    expect(res.yFit!.scale).toBe('linear');
    expect(res.xFit!.v1).toBeCloseTo(0, 3);
    expect(res.xFit!.v2).toBeCloseTo(10, 3);
    expect(res.yFit!.v1).toBeCloseTo(0, 3);
    expect(res.yFit!.v2).toBeCloseTo(100, 3);
  });

  it('reads colored blue Y-axis ticks on dual-panel-inset (X: 0..50, Y: 0..10)', () => {
    const sample = generateSampleImage('dual-panel-inset');
    const W = sample.imageData.width;
    const H = sample.imageData.height;
    const rgba = new Uint8ClampedArray(sample.imageData.data);

    const x0 = 105;
    const x1 = 755;
    const y0 = 58;
    const y1 = 478;
    for (let x = 0; x <= 50; x += 10) {
      const px = x0 + (x / 50) * (x1 - x0);
      drawBitmapText(rgba, W, H, String(x), px, y1 + 20, { align: 'center', scale: 1.7 });
    }
    for (let y = 0; y <= 10; y += 2) {
      const py = y1 - (y / 10) * (y1 - y0);
      drawBitmapText(rgba, W, H, String(y), x0 - 12, py, {
        align: 'right',
        scale: 1.7,
        color: BLUE_INK,
      });
    }

    const res = autoCalibrateWithOcrSync(rgba, W, H);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.v1).toBeCloseTo(0, 3);
    expect(res.xFit!.v2).toBeCloseTo(50, 3);
    expect(res.yFit!.v1).toBeCloseTo(0, 3);
    expect(res.yFit!.v2).toBeCloseTo(10, 3);
  });
});

/* ============================================================================
 * 3. Negative/Decimal Ticks, Typographical Superscripts & Scientific E-Notation
 * ============================================================================ */

describe('tickOcr: negative/decimal ticks, typographical superscripts & E-notation', () => {
  it('parses negative decimals (-2.5, 0, 2.5) and negative integer ranges (-100..100)', () => {
    const W = 820;
    const H = 520;
    const rgba = makeBlankRgba(W, H);
    const x0 = 120;
    const x1 = 740;
    const y0 = 50;
    const y1 = 430;
    strokeRectPx(rgba, W, H, x0, y0, x1, y1);

    const xTicks: Array<[number, string]> = [
      [-2.5, '-2.5'],
      [0, '0'],
      [2.5, '2.5'],
    ];
    for (const [val, lbl] of xTicks) {
      const px = x0 + ((val + 2.5) / 5) * (x1 - x0);
      drawTickNotch(rgba, W, H, px, y1, px, y1 + 6);
      drawBitmapText(rgba, W, H, lbl, px, y1 + 22, { align: 'center', scale: 1.8 });
    }

    const yTicks = [-100, -50, 0, 50, 100];
    for (const val of yTicks) {
      const py = y1 - ((val + 100) / 200) * (y1 - y0);
      drawTickNotch(rgba, W, H, x0 - 6, py, x0, py);
      drawBitmapText(rgba, W, H, String(val), x0 - 12, py, { align: 'right', scale: 1.7 });
    }

    const res = autoCalibrateWithOcrSync(rgba, W, H);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.scale).toBe('linear');
    expect(res.yFit!.scale).toBe('linear');
    expect(res.xFit!.v1).toBeCloseTo(-2.5, 2);
    expect(res.xFit!.v2).toBeCloseTo(2.5, 2);
    expect(res.yFit!.v1).toBeCloseTo(-100, 1);
    expect(res.yFit!.v2).toBeCloseTo(100, 1);
  });

  it('parses typographical superscript powers (10^-2 .. 10^2) AND E-notation (1e-3 .. 1e0)', () => {
    const W = 820;
    const H = 520;
    const rgba = makeBlankRgba(W, H);
    const x0 = 130;
    const x1 = 740;
    const y0 = 50;
    const y1 = 430;
    strokeRectPx(rgba, W, H, x0, y0, x1, y1);

    // X: typographical superscripts 10^-1, 10^0, 10^1, 10^2 (NO caret!)
    for (let exp = -1; exp <= 2; exp++) {
      const px = x0 + ((exp + 1) / 3) * (x1 - x0);
      drawTickNotch(rgba, W, H, px, y1, px, y1 + 6);
      drawSuperscriptPower10(rgba, W, H, exp, px, y1 + 24, { align: 'center', baseScale: 1.9 });
    }

    // Y: scientific E-notation 1e-3, 1e-2, 1e-1, 1e0
    const yLabels: Array<[number, string]> = [
      [1e-3, '1e-3'],
      [1e-2, '1e-2'],
      [1e-1, '1e-1'],
      [1, '1e0'],
    ];
    yLabels.forEach(([, lbl], i) => {
      const py = y1 - (i / 3) * (y1 - y0);
      drawTickNotch(rgba, W, H, x0 - 6, py, x0, py);
      drawBitmapText(rgba, W, H, lbl, x0 - 12, py, { align: 'right', scale: 1.7 });
    });

    const res = autoCalibrateWithOcrSync(rgba, W, H);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.scale).toBe('log10');
    expect(res.yFit!.scale).toBe('log10');
    expect(res.xFit!.v1).toBeCloseTo(0.1, 3);
    expect(res.xFit!.v2).toBeCloseTo(100, 1);
    expect(res.yFit!.v1).toBeCloseTo(0.001, 4);
    expect(res.yFit!.v2).toBeCloseTo(1, 3);
  });
});

/* ============================================================================
 * 4. Multi-Panel Detection (`detectPlotPanelsSync`)
 * ============================================================================ */

describe('detectPlotPanelsSync: multi-panel & inset detection', () => {
  it('detects 2 side-by-side panels in reading order and calibrates each panel independently', () => {
    const W = 860;
    const H = 520;
    const rgba = makeBlankRgba(W, H);

    // Panel 1 (left): X 0..10, Y 0..100
    strokeRectPx(rgba, W, H, 80, 60, 380, 420);
    for (const [i, v] of [0, 5, 10].entries()) {
      const px = 80 + (i / 2) * 300;
      drawTickNotch(rgba, W, H, px, 420, px, 425);
      drawBitmapText(rgba, W, H, String(v), px, 440, { align: 'center', scale: 1.6 });
    }
    for (const [i, v] of [0, 50, 100].entries()) {
      const py = 420 - (i / 2) * 360;
      drawTickNotch(rgba, W, H, 75, py, 80, py);
      drawBitmapText(rgba, W, H, String(v), 69, py, { align: 'right', scale: 1.6 });
    }

    // Panel 2 (right): X -100..100, Y 0..6
    strokeRectPx(rgba, W, H, 490, 60, 800, 420);
    for (const [i, v] of [-100, 0, 100].entries()) {
      const px = 490 + (i / 2) * 310;
      drawTickNotch(rgba, W, H, px, 420, px, 425);
      drawBitmapText(rgba, W, H, String(v), px, 440, { align: 'center', scale: 1.6 });
    }
    for (const [i, v] of [0, 2, 4, 6].entries()) {
      const py = 420 - (i / 3) * 360;
      drawTickNotch(rgba, W, H, 485, py, 490, py);
      drawBitmapText(rgba, W, H, String(v), 479, py, { align: 'right', scale: 1.6 });
    }

    const panels = detectPlotPanelsSync(rgba, W, H);
    expect(panels.length).toBe(2);
    expect(panels[0]!.rect.x).toBeLessThan(panels[1]!.rect.x);

    const p1 = autoCalibrateWithOcrSync(rgba, W, H, 0);
    expect(p1.xFit?.v1).toBeCloseTo(0, 2);
    expect(p1.xFit?.v2).toBeCloseTo(10, 2);
    expect(p1.yFit?.v1).toBeCloseTo(0, 2);
    expect(p1.yFit?.v2).toBeCloseTo(100, 2);

    const p2 = autoCalibrateWithOcrSync(rgba, W, H, 1);
    expect(p2.xFit?.v1).toBeCloseTo(-100, 1);
    expect(p2.xFit?.v2).toBeCloseTo(100, 1);
    expect(p2.yFit?.v1).toBeCloseTo(0, 2);
    expect(p2.yFit?.v2).toBeCloseTo(6, 2);
  });

  it('detects main plot + nested inset panel (primary plot at panels[0], >= 2 panels)', () => {
    const sample = generateSampleImage('dual-panel-inset');
    const W = sample.imageData.width;
    const H = sample.imageData.height;
    const rgba = new Uint8ClampedArray(sample.imageData.data);

    // Add a real nested inset sub-plot box inside the upper-right quadrant
    for (let y = 85; y <= 255; y++) {
      for (let x = 455; x <= 730; x++) {
        blendPx(rgba, W, H, x, y, { r: 255, g: 255, b: 255 }, 1);
      }
    }
    strokeRectPx(rgba, W, H, 470, 95, 720, 240);

    const panels = detectPlotPanelsSync(rgba, W, H);
    expect(panels.length).toBeGreaterThanOrEqual(2);
    // Primary outer plot must be panels[0]
    expect(panels[0]!.rect.width).toBeGreaterThan(550);
    expect(panels[1]!.rect.width).toBeGreaterThan(200);
    expect(panels[1]!.rect.width).toBeLessThan(300);
  });

  it('detects 2x2 four-panel grid in clean reading order (TL, TR, BL, BR)', () => {
    const W = 860;
    const H = 560;
    const rgba = makeBlankRgba(W, H);
    strokeRectPx(rgba, W, H, 70, 40, 400, 250);
    strokeRectPx(rgba, W, H, 470, 40, 800, 250);
    strokeRectPx(rgba, W, H, 70, 300, 400, 510);
    strokeRectPx(rgba, W, H, 470, 300, 800, 510);

    const panels = detectPlotPanelsSync(rgba, W, H);
    expect(panels.length).toBe(4);
    // Reading order: top-left, top-right, bottom-left, bottom-right
    expect(panels[0]!.rect.x).toBeLessThan(200);
    expect(panels[0]!.rect.y).toBeLessThan(150);
    expect(panels[1]!.rect.x).toBeGreaterThan(350);
    expect(panels[1]!.rect.y).toBeLessThan(150);
    expect(panels[2]!.rect.x).toBeLessThan(200);
    expect(panels[2]!.rect.y).toBeGreaterThan(220);
    expect(panels[3]!.rect.x).toBeGreaterThan(350);
    expect(panels[3]!.rect.y).toBeGreaterThan(220);
  });
});

/* ============================================================================
 * 5. Zero Hallucination Guards & Worker Client RPC
 * ============================================================================ */

describe('tickOcr: zero-hallucination safety & CVWorkerClient RPC', () => {
  it('returns null fits on blank image and unlabeled plot box (zero hallucinated numbers)', () => {
    const blank = makeBlankRgba(640, 480);
    const blankRes = autoCalibrateWithOcrSync(blank, 640, 480);
    expect(blankRes.plotBox).toBeNull();
    expect(blankRes.panels).toHaveLength(0);
    expect(blankRes.xFit).toBeNull();
    expect(blankRes.yFit).toBeNull();

    // Unlabeled xy-multicurve (curves + grid + legend, zero tick text)
    const unlabeled = generateSampleImage('xy-multicurve').imageData;
    const unlabeledRes = autoCalibrateWithOcrSync(
      new Uint8ClampedArray(unlabeled.data),
      unlabeled.width,
      unlabeled.height,
    );
    expect(unlabeledRes.plotBox).not.toBeNull();
    expect(unlabeledRes.xFit).toBeNull();
    expect(unlabeledRes.yFit).toBeNull();

    // Direct ocrAxisTicksSync on unlabeled box also returns null fits
    const direct = ocrAxisTicksSync(
      new Uint8ClampedArray(unlabeled.data),
      unlabeled.width,
      unlabeled.height,
      unlabeledRes.plotBox!,
    );
    expect(direct.xFit).toBeNull();
    expect(direct.yFit).toBeNull();
  });

  it('wires autoCalibrateWithOcr cleanly through CVWorkerClient within < 150ms', async () => {
    const W = 760;
    const H = 500;
    const rgba = makeBlankRgba(W, H);
    strokeRectPx(rgba, W, H, 100, 50, 700, 420);
    for (let x = 0; x <= 10; x += 2) {
      const px = 100 + (x / 10) * 600;
      drawTickNotch(rgba, W, H, px, 420, px, 426);
      drawBitmapText(rgba, W, H, String(x), px, 442, { align: 'center', scale: 1.7 });
    }
    for (let y = 0; y <= 100; y += 25) {
      const py = 420 - (y / 100) * 370;
      drawTickNotch(rgba, W, H, 94, py, 100, py);
      drawBitmapText(rgba, W, H, String(y), 88, py, { align: 'right', scale: 1.7 });
    }

    const client = createCVWorkerClient();
    await client.setImage({ data: rgba, width: W, height: H, colorSpace: 'srgb' } as ImageData);
    const t0 = performance.now();
    const res = await client.autoCalibrateWithOcr(0);
    const dt = performance.now() - t0;
    client.dispose();

    expect(dt).toBeLessThan(150);
    expect(res.xFit?.scale).toBe('linear');
    expect(res.yFit?.scale).toBe('linear');
    expect(res.xFit?.v1).toBeCloseTo(0, 3);
    expect(res.xFit?.v2).toBeCloseTo(10, 3);
    expect(res.yFit?.v1).toBeCloseTo(0, 3);
    expect(res.yFit?.v2).toBeCloseTo(100, 3);
  });

  it('auto-calibrates stacked 2-panel gray-paper (#DCDCDC) LBCO plot with shared X-axis (0.00..0.25) and 5-char decimal Y-ticks (13.10..13.35 & 3.780..3.815)', () => {
    const W = 740;
    const H = 860;
    const grayPaper: RgbColor = { r: 220, g: 220, b: 220 }; // #DCDCDC
    const rgba = makeBlankRgba(W, H, grayPaper);

    // Vertically aligned Panel 1 (top) and Panel 2 (bottom)
    const x0 = 115;
    const x1 = 710;
    const p1Y0 = 24;
    const p1Y1 = 396;
    const p2Y0 = 420;
    const p2Y1 = 792;

    strokeRectPx(rgba, W, H, x0, p1Y0, x1, p1Y1, DARK_INK, 2);
    strokeRectPx(rgba, W, H, x0, p2Y0, x1, p2Y1, DARK_INK, 2);

    // Panel 1 Y-ticks: 13.10 .. 13.35 (NO X-ticks under Panel 1!)
    const p1YTicks: Array<[number, string]> = [
      [13.1, '13.10'],
      [13.15, '13.15'],
      [13.2, '13.20'],
      [13.25, '13.25'],
      [13.3, '13.30'],
      [13.35, '13.35'],
    ];
    for (const [val, lbl] of p1YTicks) {
      const py = p1Y1 - ((val - 13.1) / 0.25) * (p1Y1 - p1Y0 - 40);
      drawTickNotch(rgba, W, H, x0, py, x0 + 6, py);
      drawBitmapText(rgba, W, H, lbl, x0 - 8, py, { align: 'right', scale: 1.5, antiAlias: true });
    }

    // Panel 2 Y-ticks: 3.780 .. 3.815 (5-character decimal labels!)
    const p2YTicks: Array<[number, string]> = [
      [3.78, '3.780'],
      [3.785, '3.785'],
      [3.79, '3.790'],
      [3.795, '3.795'],
      [3.8, '3.800'],
      [3.805, '3.805'],
      [3.81, '3.810'],
      [3.815, '3.815'],
    ];
    for (const [val, lbl] of p2YTicks) {
      const py = p2Y1 - 24 - ((val - 3.78) / 0.035) * (p2Y1 - p2Y0 - 60);
      drawTickNotch(rgba, W, H, x0, py, x0 + 6, py);
      drawBitmapText(rgba, W, H, lbl, x0 - 8, py, { align: 'right', scale: 1.5, antiAlias: true });
    }

    // Shared X-ticks ONLY under Panel 2: 0.00 .. 0.25
    const xTicks: Array<[number, string]> = [
      [0.0, '0.00'],
      [0.05, '0.05'],
      [0.1, '0.10'],
      [0.15, '0.15'],
      [0.2, '0.20'],
      [0.25, '0.25'],
    ];
    for (const [val, lbl] of xTicks) {
      const px = x0 + 20 + (val / 0.27) * (x1 - x0 - 20);
      drawTickNotch(rgba, W, H, px, p1Y1 - 6, px, p1Y1);
      drawTickNotch(rgba, W, H, px, p2Y1 - 6, px, p2Y1);
      drawBitmapText(rgba, W, H, lbl, px, p2Y1 + 18, { align: 'center', scale: 1.5, antiAlias: true });
    }

    // Panel 1 (panelIndex = 0) must detect both panels, inherit shared X-axis (0..0.25) onto p1Y1, AND read Y (13.10..13.35)
    const p1Res = autoCalibrateWithOcrSync(rgba, W, H, 0);
    expect(p1Res.panels).toHaveLength(2);
    expect(p1Res.xFit).not.toBeNull();
    expect(p1Res.yFit).not.toBeNull();
    expect(p1Res.xFit!.scale).toBe('linear');
    expect(p1Res.yFit!.scale).toBe('linear');
    expect(p1Res.xFit!.v1).toBeCloseTo(0, 3);
    expect(p1Res.xFit!.v2).toBeCloseTo(0.25, 3);
    expect(Math.abs(p1Res.xFit!.p1.py - p1Y1)).toBeLessThan(3);
    expect(p1Res.yFit!.v1).toBeCloseTo(13.1, 2);
    expect(p1Res.yFit!.v2).toBeCloseTo(13.35, 2);

    // Panel 2 (panelIndex = 1) must read X (0..0.25) AND Y (3.780..3.815)
    const p2Res = autoCalibrateWithOcrSync(rgba, W, H, 1);
    expect(p2Res.panels).toHaveLength(2);
    expect(p2Res.xFit).not.toBeNull();
    expect(p2Res.yFit).not.toBeNull();
    expect(p2Res.xFit!.v1).toBeCloseTo(0, 3);
    expect(p2Res.xFit!.v2).toBeCloseTo(0.25, 3);
    expect(p2Res.yFit!.v1).toBeCloseTo(3.78, 3);
    expect(p2Res.yFit!.v2).toBeCloseTo(3.815, 3);
  });

  it('preserves 1px-tall minus signs and tight carets in 13px-style anti-aliased log-log ticks (10^-1..10^2)', () => {
    const W = 760;
    const H = 500;
    const rgba = makeBlankRgba(W, H, { r: 255, g: 255, b: 255 });
    const x0 = 115;
    const x1 = 710;
    const y0 = 48;
    const y1 = 428;
    strokeRectPx(rgba, W, H, x0, y0, x1, y1, DARK_INK, 2);

    // Draw tight 13px-like labels with faint anti-aliased bridges between '0', '^', and 1px-tall '-'
    const drawTightLogLabel = (text: string, anchorX: number, anchorY: number, align: 'center' | 'right') => {
      // Scale ~1.3 yields ~9px tall digits and 1px tall minus sign '-', with tight 1px AA bridge
      const scale = 1.3;
      const gap = 1;
      const fullH = Math.round(7 * scale);
      const items: Array<{ ch: string; rows: readonly string[]; pw: number; ph: number; yOff: number }> = [];
      let totalW = 0;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        const rows = getCharBitmap(ch);
        if (!rows) continue;
        const bw = rows[0]!.length;
        const bh = rows.length;
        const pw = ch === '-' ? 4 : Math.max(2, Math.round(bw * scale));
        const ph = ch === '-' ? 1 : Math.max(1, Math.round(bh * scale));
        let yOff = 0;
        if (ch === '-') yOff = Math.round((fullH - ph) * 0.5);
        else if (ch === '^') yOff = 0;
        items.push({ ch, rows, pw, ph, yOff });
        totalW += pw + (i < text.length - 1 ? gap : 0);
      }
      let curX = align === 'center' ? Math.round(anchorX - totalW * 0.5) : Math.round(anchorX - totalW);
      const topY = Math.round(anchorY - fullH * 0.5);
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx]!;
        const bh = item.rows.length;
        const bw = item.rows[0]!.length;
        for (let dy = 0; dy < item.ph; dy++) {
          const sy = Math.min(bh - 1, Math.floor((dy / item.ph) * bh));
          const row = item.rows[sy]!;
          for (let dx = 0; dx < item.pw; dx++) {
            const sx = Math.min(bw - 1, Math.floor((dx / item.pw) * bw));
            if (row[sx] === '1') {
              blendPx(rgba, W, H, curX + dx, topY + item.yOff + dy, DARK_INK, 0.95);
              // Simulate Chromium 13px anti-aliased fringe (~lumaDelta = 26) bridging adjacent glyphs
              blendPx(rgba, W, H, curX + dx + 1, topY + item.yOff + dy, DARK_INK, 0.11);
            }
          }
        }
        curX += item.pw + gap;
      }
    };

    for (let i = 0; i < 4; i++) {
      const px = x0 + (i / 3) * (x1 - x0);
      drawTickNotch(rgba, W, H, px, y1, px, y1 + 6);
      drawTightLogLabel(`10^${i}`, px, y1 + 19, 'center');
    }
    const yExps = [-1, 0, 1, 2];
    for (let i = 0; i < yExps.length; i++) {
      const py = y1 - (i / 3) * (y1 - y0);
      drawTickNotch(rgba, W, H, x0 - 6, py, x0, py);
      drawTightLogLabel(`10^${yExps[i]!}`, x0 - 10, py, 'right');
    }

    const res = autoCalibrateWithOcrSync(rgba, W, H, 0);
    expect(res.xFit).not.toBeNull();
    expect(res.yFit).not.toBeNull();
    expect(res.xFit!.scale).toBe('log10');
    expect(res.yFit!.scale).toBe('log10');
    expect(res.xFit!.v1).toBeCloseTo(1, 3);
    expect(res.xFit!.v2).toBeCloseTo(1000, 1);
    expect(res.xFit!.inlierCount).toBe(4);
    expect(res.yFit!.v1).toBeCloseTo(0.1, 3);
    expect(res.yFit!.v2).toBeCloseTo(100, 1);
    expect(res.yFit!.inlierCount).toBe(4);
  });
});
