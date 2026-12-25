/**
 * Comprehensive Unit Tests for PlotDigitizer Core CV Library & Worker Client
 * Tests on synthetic RGBA buffers covering:
 * - CIELAB deltaE76, Sharma-2005 deltaE2000, and Ottosson Oklab reference accuracy
 * - Pure Uint8Array non-XOR mask union/subtract, polygon, magic wand & RLE round-trip
 * - Crossing curves + dashed curve recovery via skeleton-ridge & guidedTraceSync
 * - Sub-pixel snapMarkerSync (< 0.25 px error on synthetic circular markers)
 * - Asymmetric +/-Y & +/-X error bar whisker + T-cap recovery via detectErrorBarsSync
 * - Colorbar calibration, piecewise-linear lookup, heatmap 2D grid & 1D line cut (< 1% z error)
 *   plus non-monotonic rainbow/jet colormap warning
 * - Plot-box detection, tilted + legend-occluded grid removal (beating WPD x=7 defect),
 *   auto-palette extraction, ink-check QA, all extraction algorithms, and CVWorkerClient RPC.
 */

import { describe, expect, it } from 'vitest';
import type { AxisSystem, ExtractionParams, RgbColor } from '../../../src/types/domain.ts';
import { generateSampleImage } from '../../../src/samples/index.ts';
import {
  applyBoxMask,
  applyBrushMask,
  applyPolygonMask,
  calibrateColorbarSync,
  classifyInkAtPointSync,
  colorDistance,
  createMask,
  decodeMaskRle,
  deltaE2000,
  deltaE76,
  deltaOklab,
  detectBoxPlotsSync,
  detectErrorBarsSync,
  detectLegendBoxesSync,
  detectPlotBoxSync,
  encodeMaskRle,
  expandToEnclosingSpineBox,
  extractPaletteSync,
  guidedTraceSync,
  invertMask,
  lookupColorbarValue,
  magicWandMask,
  removeGridSync,
  rgbToLab,
  rgbToOklab,
  runExtractionSync,
  runInkCheckSync,
  sampleHeatmapGridSync,
  sampleHeatmapLineSync,
  snapMarkerSync,
} from '../../../src/core/cv/index.ts';
import { createCVWorkerClient } from '../../../src/workers/cvClient.ts';

/* ============================================================================
 * Synthetic RGBA Canvas Helpers (Pixel-Center Convention: pixel (x,y) -> (x+0.5, y+0.5))
 * ============================================================================ */

function makeBlankImage(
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

function setPx(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  c: RgbColor,
): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
  const off = (iy * width + ix) * 4;
  buf[off] = c.r;
  buf[off + 1] = c.g;
  buf[off + 2] = c.b;
  buf[off + 3] = 255;
}

function fillRect(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  c: RgbColor,
): void {
  const x0 = Math.max(0, Math.floor(x));
  const x1 = Math.min(width, Math.ceil(x + w));
  const y0 = Math.max(0, Math.floor(y));
  const y1 = Math.min(height, Math.ceil(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      setPx(buf, width, height, px, py, c);
    }
  }
}

function drawCircle(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  c: RgbColor,
  antiAlias = true,
): void {
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const x1 = Math.min(width - 1, Math.ceil(cx + radius + 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const y1 = Math.min(height - 1, Math.ceil(cy + radius + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      let cov = 0;
      if (antiAlias) {
        cov = Math.max(0, Math.min(1, radius + 0.5 - dist));
      } else {
        cov = dist <= radius ? 1 : 0;
      }
      if (cov <= 0) continue;
      const off = (y * width + x) * 4;
      buf[off] = Math.round(buf[off]! * (1 - cov) + c.r * cov);
      buf[off + 1] = Math.round(buf[off + 1]! * (1 - cov) + c.g * cov);
      buf[off + 2] = Math.round(buf[off + 2]! * (1 - cov) + c.b * cov);
    }
  }
}

function drawLine(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  c: RgbColor,
): void {
  const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  const r = Math.max(0.5, thickness * 0.5);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const cx = x0 + t * (x1 - x0);
    const cy = y0 + t * (y1 - y0);
    drawCircle(buf, width, height, cx, cy, r, c, false);
  }
}

function makeLinearAxis(
  x1Px: number,
  x2Px: number,
  y1Py: number,
  y2Py: number,
  xMin = 0,
  xMax = 10,
  yMin = 0,
  yMax = 100,
): AxisSystem {
  return {
    id: 'axis-1',
    name: 'XY',
    plotType: 'xy',
    calibrationModel: 'affine',
    noRotation: true,
    pins: [
      { id: 'p1', role: 'x1', px: x1Px, py: y1Py, valX: xMin },
      { id: 'p2', role: 'x2', px: x2Px, py: y1Py, valX: xMax },
      { id: 'p3', role: 'y1', px: x1Px, py: y1Py, valY: yMin },
      { id: 'p4', role: 'y2', px: x1Px, py: y2Py, valY: yMax },
    ],
    xScale: { type: 'linear', label: 'X' },
    yScale: { type: 'linear', label: 'Y' },
    quality: { isValid: true, warnings: [] },
  };
}

function makeDefaultParams(
  algorithm: ExtractionParams['algorithm'],
  swatch: RgbColor,
  overrides: Partial<ExtractionParams> = {},
): ExtractionParams {
  return {
    algorithm,
    colorFilter: {
      mode: 'foreground',
      metric: 'lab76',
      swatches: [swatch],
      threshold: 22,
    },
    dxPx: 8,
    dyPx: 8,
    stepUnit: 'px',
    minBlobAreaPx: 8,
    maxBlobAreaPx: 5000,
    minCircularity: 0.4,
    templateThreshold: 0.75,
    maxDashGapPx: 30,
    smoothWindow: 3,
    clipToPlotBox: false,
    plotBoxMarginPx: 0,
    detectErrorBars: false,
    ...overrides,
  };
}

/** Viridis-like perceptual colormap RGB for t in [0, 1] */
function viridisRgb(t: number): RgbColor {
  const stops: Array<[number, number, number]> = [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ];
  const cl = Math.max(0, Math.min(1, t));
  const scaled = cl * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx]!;
  const b = stops[idx + 1]!;
  return {
    r: Math.round(a[0] + f * (b[0] - a[0])),
    g: Math.round(a[1] + f * (b[1] - a[1])),
    b: Math.round(a[2] + f * (b[2] - a[2])),
  };
}

/** Classic non-monotonic rainbow/jet colormap RGB for t in [0, 1] */
function jetRainbowRgb(t: number): RgbColor {
  const stops: Array<[number, number, number]> = [
    [0, 0, 140],
    [0, 140, 255],
    [0, 255, 255],
    [255, 255, 0],
    [255, 100, 0],
    [130, 0, 0],
  ];
  const cl = Math.max(0, Math.min(1, t));
  const scaled = cl * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx]!;
  const b = stops[idx + 1]!;
  return {
    r: Math.round(a[0] + f * (b[0] - a[0])),
    g: Math.round(a[1] + f * (b[1] - a[1])),
    b: Math.round(a[2] + f * (b[2] - a[2])),
  };
}

/* ============================================================================
 * 1. Perceptual Color Space & Metric Accuracy
 * ============================================================================ */

describe('Color space conversions & Delta-E accuracy', () => {
  it('matches D65 CIELAB and Björn Ottosson Oklab reference values', () => {
    const whiteLab = rgbToLab({ r: 255, g: 255, b: 255 });
    expect(whiteLab.L).toBeCloseTo(100, 3);
    expect(whiteLab.a).toBeCloseTo(0, 2);
    expect(whiteLab.b).toBeCloseTo(0, 2);

    const blackLab = rgbToLab({ r: 0, g: 0, b: 0 });
    expect(blackLab.L).toBeCloseTo(0, 4);
    expect(deltaE76(whiteLab, blackLab)).toBeCloseTo(100, 3);

    // Exact D65 (Bruce Lindbloom sRGB->XYZ matching white [0.95047, 1.0, 1.08883])
    const redLab = rgbToLab({ r: 255, g: 0, b: 0 });
    expect(redLab.L).toBeCloseTo(53.2408, 3);
    expect(redLab.a).toBeCloseTo(80.0925, 3);
    expect(redLab.b).toBeCloseTo(67.2032, 3);

    // Björn Ottosson canonical Oklab values
    const redOk = rgbToOklab({ r: 255, g: 0, b: 0 });
    expect(redOk.L).toBeCloseTo(0.627955, 4);
    expect(redOk.a).toBeCloseTo(0.224863, 4);
    expect(redOk.b).toBeCloseTo(0.125846, 4);

    const greenOk = rgbToOklab({ r: 0, g: 255, b: 0 });
    expect(greenOk.L).toBeCloseTo(0.86644, 4);
    expect(greenOk.a).toBeCloseTo(-0.233887, 4);
    expect(greenOk.b).toBeCloseTo(0.179498, 4);

    const blueOk = rgbToOklab({ r: 0, g: 0, b: 255 });
    expect(blueOk.L).toBeCloseTo(0.452014, 4);
    expect(blueOk.a).toBeCloseTo(-0.032457, 4);
    expect(blueOk.b).toBeCloseTo(-0.311528, 4);

    expect(
      deltaOklab(rgbToOklab({ r: 255, g: 255, b: 255 }), rgbToOklab({ r: 0, g: 0, b: 0 })),
    ).toBeCloseTo(100, 3);
  });

  it('matches Sharma, Wu & Dalal (2005) CIEDE2000 reference test pairs to 1e-4', () => {
    // Sharma et al. 2005 Table 1 pairs 1, 2, 17, 21, 23
    expect(
      deltaE2000({ L: 50.0, a: 2.6772, b: -79.7751 }, { L: 50.0, a: 0.0, b: -82.7485 }),
    ).toBeCloseTo(2.0425, 4);
    expect(
      deltaE2000({ L: 50.0, a: 3.1571, b: -77.2803 }, { L: 50.0, a: 0.0, b: -82.7485 }),
    ).toBeCloseTo(2.8615, 4);
    expect(
      deltaE2000({ L: 50.0, a: 2.5, b: 0.0 }, { L: 73.0, a: 25.0, b: -18.0 }),
    ).toBeCloseTo(27.1492, 4);
    expect(
      deltaE2000({ L: 60.2574, a: -34.0099, b: 36.2677 }, { L: 60.4626, a: -34.1751, b: 39.4387 }),
    ).toBeCloseTo(1.2644, 4);
    expect(
      deltaE2000({ L: 63.0109, a: -31.0961, b: -5.8663 }, { L: 62.8187, a: -29.7946, b: -4.0864 }),
    ).toBeCloseTo(1.263, 4);
  });

  it('supports all 5 colorDistance metrics consistently', () => {
    const a: RgbColor = { r: 0, g: 114, b: 178 };
    const b: RgbColor = { r: 213, g: 94, b: 0 };
    expect(colorDistance(a, a, 'lab76')).toBe(0);
    expect(colorDistance(a, a, 'ciede2000')).toBe(0);
    expect(colorDistance(a, a, 'oklab')).toBe(0);
    expect(colorDistance(a, a, 'hsv')).toBe(0);
    expect(colorDistance(a, a, 'rgb')).toBe(0);

    expect(colorDistance(a, b, 'lab76')).toBeGreaterThan(50);
    expect(colorDistance(a, b, 'ciede2000')).toBeGreaterThan(40);
    expect(colorDistance(a, b, 'oklab')).toBeGreaterThan(25);
    expect(colorDistance(a, b, 'hsv')).toBeGreaterThan(40);
    expect(colorDistance(a, b, 'rgb')).toBeCloseTo(Math.hypot(213, 20, 178), 4);
  });
});

/* ============================================================================
 * 2. Non-XOR Binary Mask Ops & RLE Serialization
 * ============================================================================ */

describe('Pure Uint8Array mask operations (zero XOR overlap holes)', () => {
  it('performs deterministic union/subtract on overlapping boxes & brush strokes with zero XOR holes', () => {
    const W = 64;
    const H = 64;
    const mask = createMask(W, H);

    // Two overlapping boxes (WPD XOR compositing would punch a hole in [20..30, 20..30]!)
    applyBoxMask(mask, W, H, { x: 10, y: 10, width: 20, height: 20 }, false);
    applyBoxMask(mask, W, H, { x: 20, y: 20, width: 20, height: 20 }, false);

    // Verify overlap interior is solidly 1 (zero XOR hole!)
    for (let y = 20; y < 30; y++) {
      for (let x = 20; x < 30; x++) {
        expect(mask[y * W + x]).toBe(1);
      }
    }

    // Overlapping brush strokes also remain solidly 1
    applyBrushMask(mask, W, H, { px: 10, py: 50 }, { px: 50, py: 50 }, 4, false);
    applyBrushMask(mask, W, H, { px: 30, py: 40 }, { px: 30, py: 60 }, 4, false);
    expect(mask[50 * W + 30]).toBe(1);

    // Explicit erase carves out cleanly
    applyBoxMask(mask, W, H, { x: 22, y: 22, width: 6, height: 6 }, true);
    expect(mask[25 * W + 25]).toBe(0);
    expect(mask[20 * W + 20]).toBe(1);

    // Polygon scanline fill + RLE round-trip + invert
    applyPolygonMask(
      mask,
      W,
      H,
      [
        { px: 45, py: 5 },
        { px: 60, py: 5 },
        { px: 55, py: 20 },
        { px: 45, py: 20 },
      ],
      false,
    );
    expect(mask[12 * W + 50]).toBe(1);

    const rle = encodeMaskRle(mask);
    expect(rle.length).toBeGreaterThan(0);
    const decoded = decodeMaskRle(rle, W, H);
    expect(Array.from(decoded)).toEqual(Array.from(mask));

    invertMask(decoded);
    expect(decoded[12 * W + 50]).toBe(0);
    expect(decoded[0]).toBe(1);
  });

  it('supports CIELAB iterative BFS magicWandMask add and subtract', () => {
    const W = 50;
    const H = 50;
    const img = makeBlankImage(W, H);
    fillRect(img, W, H, 15, 15, 20, 20, { r: 20, g: 110, b: 200 });

    const mask = createMask(W, H);
    const added = magicWandMask(img, W, H, mask, { px: 25, py: 25 }, 12, 'add');
    expect(added).toBe(400);
    expect(mask[25 * W + 25]).toBe(1);
    expect(mask[5 * W + 5]).toBe(0);

    const removed = magicWandMask(img, W, H, mask, { px: 25, py: 25 }, 12, 'subtract');
    expect(removed).toBe(400);
    expect(mask[25 * W + 25]).toBe(0);
  });
});

/* ============================================================================
 * 3. Crossing Curves + Dashed Curve Recovery & Guided Trace
 * ============================================================================ */

describe('Skeleton ridge crossing & dashed curve recovery + Guided Trace', () => {
  it('traces crossing same-color curves straight through X-junction using seedPoint', () => {
    const W = 220;
    const H = 160;
    const img = makeBlankImage(W, H);
    const curveColor: RgbColor = { r: 0, g: 90, b: 190 };

    // Curve A: y = 30 + 0.5 * (x - 20)  (passes through (110, 75))
    // Curve B: y = 120 - 0.5 * (x - 20) (crosses Curve A at (110, 75)!)
    drawLine(img, W, H, 20, 30, 200, 120, 3, curveColor);
    drawLine(img, W, H, 20, 120, 200, 30, 3, curveColor);

    const axis = makeLinearAxis(20, 200, 140, 20);
    const params = makeDefaultParams('skeleton-ridge', curveColor, {
      dxPx: 10,
      smoothWindow: 3,
      seedPoint: { px: 30, py: 35 }, // On Curve A (left side)
    });

    const res = runExtractionSync(img, W, H, null, params, axis);
    expect(res.points.length).toBeGreaterThan(10);

    // Every point of the resolved Curve A must stay close to y = 30 + 0.5*(x - 20),
    // proving it passed STRAIGHT through the crossing instead of bouncing onto Curve B!
    const rightSidePts = res.points.filter((p) => p.px > 140);
    expect(rightSidePts.length).toBeGreaterThan(3);
    for (const p of res.points) {
      const expectedY = 30 + 0.5 * (p.px - 20);
      expect(Math.abs(p.py - expectedY)).toBeLessThan(3.0);
    }
  });

  it('bridges dashed curve gaps via tangent-cone gap bridging', () => {
    const W = 220;
    const H = 100;
    const img = makeBlankImage(W, H);
    const dashColor: RgbColor = { r: 190, g: 40, b: 30 };

    // Dashed horizontal/slightly sloped line: 20px dashes separated by 12px gaps
    for (let x = 15; x < 195; x += 32) {
      const y0 = 60 - 0.12 * (x - 15);
      const y1 = 60 - 0.12 * (x + 18 - 15);
      drawLine(img, W, H, x, y0, x + 18, y1, 3, dashColor);
    }

    const axis = makeLinearAxis(15, 200, 90, 10);
    const params = makeDefaultParams('skeleton-ridge', dashColor, {
      dxPx: 10,
      maxDashGapPx: 25,
      seedPoint: { px: 20, py: 60 },
    });

    const res = runExtractionSync(img, W, H, null, params, axis);
    // Should unify all 6 dashes into ONE continuous curve spanning x ~ 15 to x ~ 190
    const minX = Math.min(...res.points.map((p) => p.px));
    const maxX = Math.max(...res.points.map((p) => p.px));
    expect(minX).toBeLessThan(25);
    expect(maxX).toBeGreaterThan(175);
    for (const p of res.points) {
      const expectedY = 60 - 0.12 * (p.px - 15);
      expect(Math.abs(p.py - expectedY)).toBeLessThan(2.5);
    }
  });

  it('filters tiny isolated legend-swatch stubs when skeleton-ridge runs without seedPoint', () => {
    const W = 400;
    const H = 260;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };

    // Small 26px blue legend swatch in top-right (above main curve, mimicking xy-multicurve!)
    drawLine(img, W, H, 290, 35, 316, 35, 3, blue);

    // Dominant ~320px Gaussian-like curve across the plot
    const curveY = (x: number): number =>
      220 - 150 * Math.exp(-Math.pow((x - 180) / 55, 2));
    for (let x = 30; x < 350; x++) {
      drawLine(img, W, H, x, curveY(x), x + 1, curveY(x + 1), 3, blue);
    }

    const axis = makeLinearAxis(30, 350, 230, 20);
    const params = makeDefaultParams('skeleton-ridge', blue, {
      dxPx: 12,
      seedPoint: undefined,
    });

    const res = runExtractionSync(img, W, H, null, params, axis);
    expect(res.points.length).toBeGreaterThan(20);
    // No point should come from the y=35 legend swatch!
    for (const p of res.points) {
      expect(p.py).toBeGreaterThan(60);
      expect(Math.abs(p.py - curveY(p.px))).toBeLessThan(3.5);
    }
  });

  it('follows a curved ridge between waypoints via Dijkstra guidedTraceSync', () => {
    const W = 200;
    const H = 140;
    const bg: RgbColor = { r: 255, g: 255, b: 255 };
    const fg: RgbColor = { r: 0, g: 130, b: 90 };
    const img = makeBlankImage(W, H, bg);

    // Draw parabolic arch y(x) = 110 - 70 * sin(pi * (x - 20) / 160)
    const curveY = (x: number): number => 110 - 70 * Math.sin((Math.PI * (x - 20)) / 160);
    for (let x = 20; x < 180; x++) {
      drawLine(img, W, H, x, curveY(x), x + 1, curveY(x + 1), 3, fg);
    }

    const traced = guidedTraceSync(
      img,
      W,
      H,
      [
        { px: 20, py: curveY(20) },
        { px: 180, py: curveY(180) },
      ],
      fg,
      bg,
      10,
      120,
    );

    expect(traced.resampledPoints.length).toBeGreaterThan(14);
    expect(traced.totalLengthPx).toBeGreaterThan(190);

    // Verify traced path tracks the curved ridge (not straight horizontal chord at y=110!)
    const midPts = traced.resampledPoints.filter((p) => p.px > 85 && p.px < 115);
    expect(midPts.length).toBeGreaterThan(0);
    for (const p of traced.resampledPoints) {
      expect(Math.abs(p.py - curveY(p.px))).toBeLessThan(3.0);
    }
  });
});

/* ============================================================================
 * 4. Sub-Pixel Magnetic Marker Snapping (< 0.25 px error)
 * ============================================================================ */

describe('Sub-pixel snapMarkerSync', () => {
  it('recovers synthetic circular marker center to < 0.25 px error', () => {
    const W = 120;
    const H = 120;
    const img = makeBlankImage(W, H);
    const trueCx = 57.35;
    const trueCy = 63.7;
    const markerColor: RgbColor = { r: 210, g: 55, b: 25 };

    drawCircle(img, W, H, trueCx, trueCy, 5.2, markerColor, true);

    // Click offset by ~4 pixels from true center
    const res = snapMarkerSync(img, W, H, { px: 60.8, py: 60.5 }, 14);
    expect(res.snapped).not.toBeNull();
    expect(res.featureKind).toBe('marker');
    expect(res.confidence).toBeGreaterThan(0.7);

    const err = Math.hypot(res.snapped!.px - trueCx, res.snapped!.py - trueCy);
    expect(err).toBeLessThan(0.25);
  });
});

/* ============================================================================
 * 5. Asymmetric Error-Bar Whisker & T-Cap Recovery
 * ============================================================================ */

describe('detectErrorBarsSync', () => {
  it('recovers exact asymmetric +/-Y and +/-X whisker T-cap positions', () => {
    const W = 180;
    const H = 180;
    const img = makeBlankImage(W, H);
    const dark: RgbColor = { r: 20, g: 20, b: 20 };

    const cx = 90.5;
    const cy = 95.5;
    const yTopCap = 58.5; // -37 px up
    const yBotCap = 114.5; // +19 px down (asymmetric!)
    const xLeftCap = 72.5; // -18 px left
    const xRightCap = 120.5; // +30 px right (asymmetric!)

    // Marker circle (radius 5)
    drawCircle(img, W, H, cx, cy, 5, { r: 0, g: 114, b: 178 }, false);

    // Vertical stems (include a 1-px AA gap on upper stem to verify <=2px gap tolerance!)
    for (let y = Math.floor(yTopCap); y < Math.floor(cy) - 5; y++) {
      if (y === 75) continue; // 1-px gap
      setPx(img, W, H, Math.floor(cx), y, dark);
    }
    for (let y = Math.floor(cy) + 6; y <= Math.floor(yBotCap); y++) {
      setPx(img, W, H, Math.floor(cx), y, dark);
    }
    // Horizontal T-caps (9 px wide)
    for (let dx = -4; dx <= 4; dx++) {
      setPx(img, W, H, Math.floor(cx) + dx, Math.floor(yTopCap), dark);
      setPx(img, W, H, Math.floor(cx) + dx, Math.floor(yBotCap), dark);
    }

    // Horizontal stems + vertical T-caps
    for (let x = Math.floor(xLeftCap); x < Math.floor(cx) - 5; x++) {
      setPx(img, W, H, x, Math.floor(cy), dark);
    }
    for (let x = Math.floor(cx) + 6; x <= Math.floor(xRightCap); x++) {
      setPx(img, W, H, x, Math.floor(cy), dark);
    }
    for (let dy = -4; dy <= 4; dy++) {
      setPx(img, W, H, Math.floor(xLeftCap), Math.floor(cy) + dy, dark);
      setPx(img, W, H, Math.floor(xRightCap), Math.floor(cy) + dy, dark);
    }

    const items = detectErrorBarsSync(
      img,
      W,
      H,
      [{ id: 'pt-1', px: cx, py: cy }],
      5,
      60,
      true,
    );

    expect(items).toHaveLength(1);
    const bar = items[0]!;
    expect(bar.mirrored).toBe(false);
    expect(bar.confidence).toBeGreaterThan(0.8);
    expect(bar.yTopPy).toBeDefined();
    expect(bar.yBottomPy).toBeDefined();
    expect(bar.xLeftPx).toBeDefined();
    expect(bar.xRightPx).toBeDefined();
    expect(Math.abs(bar.yTopPy! - yTopCap)).toBeLessThan(1.0);
    expect(Math.abs(bar.yBottomPy! - yBotCap)).toBeLessThan(1.0);
    expect(Math.abs(bar.xLeftPx! - xLeftCap)).toBeLessThan(1.0);
    expect(Math.abs(bar.xRightPx! - xRightCap)).toBeLessThan(1.0);
  });
});

/* ============================================================================
 * 6. Heatmap Colorbar Calibration, Lookup, 1D/2D Sampling & Rainbow Audit
 * ============================================================================ */

describe('Heatmap colorbar calibration, lookup & line/grid sampling', () => {
  it('inverts a Viridis-like heatmap with < 1% z error across 1D line cut & 2D grid', () => {
    const W = 220;
    const H = 140;
    const img = makeBlankImage(W, H);

    // Draw heatmap field inside x in [20, 140), y in [20, 120)
    // True scalar field z(x, y) = 100 * (0.6 * u + 0.4 * v) where u,v in [0,1]
    const trueZ = (px: number, py: number): number => {
      const u = (px - 20) / 120;
      const v = (120 - py) / 100;
      return 100 * (0.6 * u + 0.4 * v);
    };

    for (let y = 20; y < 120; y++) {
      for (let x = 20; x < 140; x++) {
        const z = trueZ(x + 0.5, y + 0.5);
        setPx(img, W, H, x, y, viridisRgb(z / 100));
      }
    }

    // Draw vertical Viridis colorbar at x in [170, 186), y from 120 (z=0) up to 20 (z=100)
    for (let y = 20; y < 120; y++) {
      const t = (119.5 - y) / 99;
      const c = viridisRgb(t);
      for (let x = 170; x < 186; x++) {
        setPx(img, W, H, x, y, c);
      }
    }

    const colorbar = calibrateColorbarSync(img, W, H, {
      id: 'cb-viridis',
      start: { px: 178, py: 119.5 },
      end: { px: 178, py: 20.5 },
      swathWidthPx: 14,
      zMin: 0,
      zMax: 100,
      scale: 'linear',
      colorSpace: 'oklab',
      label: 'Intensity',
      maxDeltaE: 8,
    });

    expect(colorbar.lutOklab).toHaveLength(256);
    expect(colorbar.isMonotonic).toBe(true);
    expect(colorbar.warnings).toHaveLength(0);

    // Direct lookup test
    const midLookup = lookupColorbarValue(viridisRgb(0.42), colorbar);
    expect(midLookup.outOfGamut).toBe(false);
    expect(midLookup.z).not.toBeNull();
    expect(Math.abs(midLookup.z! - 42)).toBeLessThan(1.0);

    // Out-of-gamut test (pure red is nowhere near Viridis)
    const oog = lookupColorbarValue({ r: 255, g: 0, b: 0 }, colorbar);
    expect(oog.outOfGamut).toBe(true);
    expect(oog.z).toBeNull();

    // 1D line cut accuracy (< 1% of full scale = < 1.0 z unit)
    const axis = makeLinearAxis(20, 140, 120, 20, 0, 12, 0, 10);
    const line = sampleHeatmapLineSync(
      img,
      W,
      H,
      axis,
      colorbar,
      { px: 25, py: 115 },
      { px: 135, py: 25 },
      25,
    );
    expect(line.samples).toHaveLength(25);
    let maxErr = 0;
    for (const s of line.samples) {
      expect(s.outOfGamut).toBe(false);
      expect(s.z).not.toBeNull();
      const err = Math.abs(s.z! - trueZ(s.px, s.py));
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1.0);

    // 2D grid sampling accuracy
    const grid = sampleHeatmapGridSync(img, W, H, axis, colorbar, 10, 8, 1, 11, 1, 9);
    expect(grid.zValues).toHaveLength(80);
    expect(grid.outOfGamutCount).toBe(0);
  });

  it('flags non-monotonic luminance warning on a rainbow/jet colorbar', () => {
    const W = 60;
    const H = 140;
    const img = makeBlankImage(W, H);
    for (let y = 10; y < 130; y++) {
      const t = (129.5 - y) / 119;
      const c = jetRainbowRgb(t);
      for (let x = 20; x < 36; x++) {
        setPx(img, W, H, x, y, c);
      }
    }

    const cb = calibrateColorbarSync(img, W, H, {
      id: 'cb-jet',
      start: { px: 28, py: 129.5 },
      end: { px: 28, py: 10.5 },
      swathWidthPx: 14,
      zMin: 0,
      zMax: 1,
      scale: 'linear',
      colorSpace: 'oklab',
      label: 'Jet',
      maxDeltaE: 10,
    });

    expect(cb.isMonotonic).toBe(false);
    expect(cb.warnings.length).toBeGreaterThan(0);
    expect(cb.warnings.some((w) => /non-monotonic/i.test(w))).toBe(true);
  });

  it('repairs dark border strokes at t=0 and t=1 on a framed Viridis colorbar without false non-monotonic warnings', () => {
    const W = 80;
    const H = 260;
    const img = makeBlankImage(W, H);
    const yTop = 20;
    const yBot = 240;
    const h = yBot - yTop;

    for (let y = yTop; y <= yBot; y++) {
      const t = (yBot - y) / h;
      const c = viridisRgb(t);
      for (let x = 24; x < 56; x++) {
        setPx(img, W, H, x, y, c);
      }
    }
    // Paint 2px dark #0F172A border frame directly on top/bottom edges of the colorbar
    const border: RgbColor = { r: 15, g: 23, b: 42 };
    fillRect(img, W, H, 24, yTop, 32, 2, border);
    fillRect(img, W, H, 24, yBot - 1, 32, 2, border);

    const cb = calibrateColorbarSync(img, W, H, {
      id: 'cb-bordered-viridis',
      start: { px: 40, py: yBot },
      end: { px: 40, py: yTop },
      swathWidthPx: 24,
      zMin: 0,
      zMax: 1,
      scale: 'linear',
      colorSpace: 'oklab',
      label: 'Intensity',
      maxDeltaE: 10,
    });

    expect(cb.isMonotonic).toBe(true);
    expect(cb.warnings).toHaveLength(0);

    // Top-end bright yellow (z=1.0) and bottom-end purple (z=0.0) must both invert cleanly (< 1% error)
    const highLookup = lookupColorbarValue(viridisRgb(0.98), cb);
    expect(highLookup.outOfGamut).toBe(false);
    expect(highLookup.z).not.toBeNull();
    expect(Math.abs(highLookup.z! - 0.98)).toBeLessThan(0.02);

    const lowLookup = lookupColorbarValue(viridisRgb(0.02), cb);
    expect(lowLookup.outOfGamut).toBe(false);
    expect(lowLookup.z).not.toBeNull();
    expect(Math.abs(lowLookup.z! - 0.02)).toBeLessThan(0.02);
  });
});

/* ============================================================================
 * 7. Auto Plot-Box, Legend-Aware Grid Removal, Auto-Palette & Ink-Check QA
 * ============================================================================ */

describe('detectPlotBoxSync, removeGridSync, extractPaletteSync & runInkCheckSync', () => {
  it('detects plot frame box accurately and fast (< 150 ms)', () => {
    const W = 320;
    const H = 240;
    const img = makeBlankImage(W, H);
    const frame: RgbColor = { r: 20, g: 20, b: 20 };

    // Draw crisp 2-px plot box at x=[50..290], y=[25..200]
    fillRect(img, W, H, 50, 25, 240, 2, frame);
    fillRect(img, W, H, 50, 199, 240, 2, frame);
    fillRect(img, W, H, 50, 25, 2, 176, frame);
    fillRect(img, W, H, 289, 25, 2, 176, frame);

    // Add a colored curve inside
    drawLine(img, W, H, 60, 180, 280, 45, 3, { r: 0, g: 114, b: 178 });

    const t0 = performance.now();
    const detected = detectPlotBoxSync(img, W, H);
    const dt = performance.now() - t0;

    expect(dt).toBeLessThan(150);
    expect(detected).not.toBeNull();
    expect(detected!.confidence).toBeGreaterThan(0.65);
    expect(Math.abs(detected!.rect.x - 50.5)).toBeLessThan(3);
    expect(Math.abs(detected!.rect.y - 25.5)).toBeLessThan(3);
    expect(Math.abs(detected!.rect.width - 239)).toBeLessThan(4);
    expect(Math.abs(detected!.rect.height - 174)).toBeLessThan(4);
  });

  it('removes grid lines including legend-occluded grid lines while preserving crossing curves', () => {
    const W = 260;
    const H = 200;
    const bg: RgbColor = { r: 255, g: 255, b: 255 };
    const gridCol: RgbColor = { r: 205, g: 205, b: 205 };
    const curveCol: RgbColor = { r: 213, g: 94, b: 0 };
    const frameCol: RgbColor = { r: 15, g: 15, b: 15 };
    const img = makeBlankImage(W, H, bg);

    // Plot box [30..230] x [20..180]
    fillRect(img, W, H, 30, 20, 200, 2, frameCol);
    fillRect(img, W, H, 30, 179, 200, 2, frameCol);
    fillRect(img, W, H, 30, 20, 2, 161, frameCol);
    fillRect(img, W, H, 229, 20, 2, 161, frameCol);

    // Regular periodic vertical grid lines every 40 px: x = 70, 110, 150, 190
    // Regular periodic horizontal grid lines every 40 px: y = 60, 100, 140
    for (const gx of [70, 110, 150, 190]) {
      fillRect(img, W, H, gx, 22, 1, 157, gridCol);
    }
    for (const gy of [60, 100, 140]) {
      fillRect(img, W, H, 32, gy, 197, 1, gridCol);
    }

    // Legend box covering 50% of the vertical grid line at x=190 (beating WPD's x=7 legend defect!)
    fillRect(img, W, H, 165, 30, 55, 80, bg);
    fillRect(img, W, H, 165, 30, 55, 1, frameCol);
    fillRect(img, W, H, 165, 110, 55, 1, frameCol);
    fillRect(img, W, H, 165, 30, 1, 80, frameCol);
    fillRect(img, W, H, 220, 30, 1, 80, frameCol);

    // Orange curve crossing grid lines horizontally at y=130
    drawLine(img, W, H, 40, 130, 220, 130, 3, curveCol);

    const res = removeGridSync(img, W, H, 0, {
      x: 30,
      y: 20,
      width: 200,
      height: 160,
    });
    const cleaned = new Uint8ClampedArray(res.cleanedRgba);

    expect(res.removedPixelCount).toBeGreaterThan(400);
    expect(res.xSpacingPx).toBeDefined();
    expect(Math.abs(res.xSpacingPx! - 40)).toBeLessThan(2);

    // Unobstructed grid line at x=110, y=80 should now be white background
    expect(cleaned[(80 * W + 110) * 4]).toBeGreaterThan(245);
    // Legend-occluded grid line at x=190 below the legend (y=155) should ALSO be removed!
    expect(cleaned[(155 * W + 190) * 4]).toBeGreaterThan(245);
    // Crossing orange curve at (110, 130) must be preserved intact!
    const curveOff = (130 * W + 110) * 4;
    expect(cleaned[curveOff]).toBeGreaterThan(180);
    expect(cleaned[curveOff + 2]).toBeLessThan(60);
  });

  it('auto-detects curve colors and white background via extractPaletteSync', () => {
    const W = 160;
    const H = 120;
    const img = makeBlankImage(W, H, { r: 252, g: 252, b: 252 });
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const orange: RgbColor = { r: 213, g: 94, b: 0 };

    drawLine(img, W, H, 10, 20, 150, 100, 4, blue);
    drawLine(img, W, H, 10, 100, 150, 25, 4, orange);

    const { swatches, backgroundRgb } = extractPaletteSync(img, W, H, null, 6);
    expect(backgroundRgb.r).toBeGreaterThan(240);
    expect(backgroundRgb.g).toBeGreaterThan(240);
    expect(backgroundRgb.b).toBeGreaterThan(240);

    const hasBlue = swatches.some((s) => colorDistance(s.rgb, blue, 'lab76') < 15);
    const hasOrange = swatches.some((s) => colorDistance(s.rgb, orange, 'lab76') < 15);
    expect(hasBlue).toBe(true);
    expect(hasOrange).toBe(true);
  });

  it('audits off-ink points and unexplained ink regions via runInkCheckSync', () => {
    const W = 120;
    const H = 80;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    drawLine(img, W, H, 10, 40, 110, 40, 3, blue);

    const filter = {
      mode: 'foreground' as const,
      metric: 'lab76' as const,
      swatches: [blue],
      threshold: 20,
    };
    const report = runInkCheckSync(
      img,
      W,
      H,
      [
        { id: 'good-1', px: 20, py: 40 },
        { id: 'good-2', px: 40, py: 40 },
        { id: 'bad-1', px: 30, py: 12 }, // Off ink!
      ],
      filter,
    );

    expect(report.offInkPointIds).toEqual(['bad-1']);
    expect(report.unexplainedRegions.length).toBeGreaterThan(0);
    expect(report.inkExplainedRatio).toBeLessThan(0.8);
  });
});

/* ============================================================================
 * 8. Additional Extraction Algorithms & CVWorkerClient Node Fallback RPC
 * ============================================================================ */

describe('All extractors (blob, template NCC, x-step-interp, bar, area, pie, radar) & CVWorkerClient', () => {
  it('runs blob-markers, template-matcher NCC, x-step-interp, and bar-smart accurately', () => {
    const W = 180;
    const H = 120;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const axis = makeLinearAxis(10, 170, 110, 10);

    // 1. Blob markers & template matcher on 3 circular dots
    const dotImg = makeBlankImage(W, H);
    const centers = [
      { x: 40.2, y: 60.4 },
      { x: 90.6, y: 40.3 },
      { x: 140.4, y: 80.7 },
    ];
    for (const c of centers) drawCircle(dotImg, W, H, c.x, c.y, 5, blue, true);

    const blobRes = runExtractionSync(
      dotImg,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', blue, { minBlobAreaPx: 25, minCircularity: 0.65 }),
      axis,
    );
    expect(blobRes.points).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(Math.hypot(blobRes.points[i]!.px - centers[i]!.x, blobRes.points[i]!.py - centers[i]!.y)).toBeLessThan(0.5);
    }

    const tplRes = runExtractionSync(
      dotImg,
      W,
      H,
      null,
      makeDefaultParams('template-matcher', blue, {
        templateBox: { x: 33, y: 53, width: 15, height: 15 },
        templateThreshold: 0.85,
      }),
      axis,
    );
    expect(tplRes.points).toHaveLength(3);

    // 2. x-step-interp tags synthetic points origin === 'interpolated' & includes right endpoint
    const lineImg = makeBlankImage(W, H);
    drawLine(lineImg, W, H, 20, 90, 160, 30, 3, blue);
    const interpRes = runExtractionSync(
      lineImg,
      W,
      H,
      null,
      makeDefaultParams('x-step-interp', blue, { dxPx: 15, interpolationMethod: 'cubic-spline' }),
      axis,
    );
    expect(interpRes.points.length).toBeGreaterThan(8);
    expect(interpRes.points.every((p) => p.origin === 'interpolated')).toBe(true);

    // 3. bar-smart recovers 3 vertical bars with Sobel tip accuracy
    const barImg = makeBlankImage(W, H);
    fillRect(barImg, W, H, 30, 60, 20, 50, blue); // top at y=60
    fillRect(barImg, W, H, 80, 35, 20, 75, blue); // top at y=35
    fillRect(barImg, W, H, 130, 80, 20, 30, blue); // top at y=80
    const barAxis: AxisSystem = {
      ...axis,
      plotType: 'bar',
      barOrientation: 'vertical',
      pins: [
        { id: 'b1', role: 'barBase', px: 20, py: 110, valY: 0 },
        { id: 'b2', role: 'barTop', px: 20, py: 10, valY: 100 },
      ],
    };
    const barRes = runExtractionSync(
      barImg,
      W,
      H,
      null,
      makeDefaultParams('bar-smart', blue, { dxPx: 10 }),
      barAxis,
    );
    expect(barRes.points).toHaveLength(3);
    expect(Math.abs(barRes.points[0]!.py - 60)).toBeLessThan(1.5);
    expect(Math.abs(barRes.points[1]!.py - 35)).toBeLessThan(1.5);
    expect(Math.abs(barRes.points[2]!.py - 80)).toBeLessThan(1.5);
  });

  it('works cleanly end-to-end through createCVWorkerClient() fallback in Node', async () => {
    const W = 100;
    const H = 80;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const buf = makeBlankImage(W, H);
    drawCircle(buf, W, H, 50.25, 40.75, 5, blue, true);

    const client = createCVWorkerClient();
    await client.setImage({ data: buf, width: W, height: H } as ImageData);

    const pal = await client.extractPalette(4);
    expect(pal.swatches.length).toBeGreaterThan(0);

    const snap = await client.snapMarker({ px: 52, py: 39 }, 12);
    expect(snap.snapped).not.toBeNull();
    expect(Math.hypot(snap.snapped!.px - 50.25, snap.snapped!.py - 40.75)).toBeLessThan(0.25);

    const ext = await client.runExtraction(
      makeDefaultParams('blob-markers', blue, { minBlobAreaPx: 20 }),
      makeLinearAxis(0, 100, 80, 0),
      { isPreview: true },
    );
    expect(ext.points).toHaveLength(1);
    expect(ext.durationMs).toBeGreaterThanOrEqual(0);

    client.dispose();
  });

  it('covers averaging-window, y-step, custom-independents, area-fill (alpha), pie-wedges, radar-vertices, box-plots, and log10/twoSlope colorbars', () => {
    const W = 180;
    const H = 140;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const axis = makeLinearAxis(20, 160, 120, 20, 0, 14, 0, 100);

    // 1. averaging-window, y-step & custom-independents on diagonal line
    const lineImg = makeBlankImage(W, H);
    drawLine(lineImg, W, H, 20, 110, 160, 30, 3, blue);

    const avgRes = runExtractionSync(
      lineImg,
      W,
      H,
      null,
      makeDefaultParams('averaging-window', blue, { dxPx: 14, dyPx: 14 }),
      axis,
    );
    expect(avgRes.points.length).toBeGreaterThan(5);

    const yStepRes = runExtractionSync(
      lineImg,
      W,
      H,
      null,
      makeDefaultParams('y-step', blue, { dyPx: 12 }),
      axis,
    );
    expect(yStepRes.points.length).toBeGreaterThan(4);

    const customRes = runExtractionSync(
      lineImg,
      W,
      H,
      null,
      makeDefaultParams('custom-independents', blue, {
        customXValues: [2, 6, 10, 12],
        interpolationMethod: 'pchip',
      }),
      axis,
    );
    expect(customRes.points).toHaveLength(4);
    expect(customRes.points.every((p) => p.origin === 'interpolated')).toBe(true);

    // 2. area-fill with Porter-Duff alpha = 0.45 semi-transparent fill over white
    const areaImg = makeBlankImage(W, H);
    const alpha = 0.45;
    const blended: RgbColor = {
      r: Math.round(blue.r * alpha + 255 * (1 - alpha)),
      g: Math.round(blue.g * alpha + 255 * (1 - alpha)),
      b: Math.round(blue.b * alpha + 255 * (1 - alpha)),
    };
    fillRect(areaImg, W, H, 30, 45, 110, 40, blended); // upper=45, lower=85
    const areaRes = runExtractionSync(
      areaImg,
      W,
      H,
      null,
      makeDefaultParams('area-fill', blue, { dxPx: 15 }),
      axis,
    );
    expect(areaRes.points.length).toBeGreaterThan(5);
    for (const p of areaRes.points) {
      expect(Math.abs(p.py - 45.5)).toBeLessThan(2);
      expect(Math.abs((p.lowerPy ?? 0) - 84.5)).toBeLessThan(2);
    }

    // 3. pie-wedges on a 4-quadrant pie chart
    const pieImg = makeBlankImage(W, H);
    const cx = 90;
    const cy = 70;
    const r = 45;
    const qColors: RgbColor[] = [
      { r: 0, g: 114, b: 178 },
      { r: 213, g: 94, b: 0 },
      { r: 0, g: 158, b: 115 },
      { r: 204, g: 121, b: 167 },
    ];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) {
          const ang = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2);
          const qIdx = Math.min(3, Math.floor((ang / (Math.PI * 2)) * 4));
          setPx(pieImg, W, H, x, y, qColors[qIdx]!);
        }
      }
    }
    const pieAxis: AxisSystem = {
      ...axis,
      plotType: 'pie',
      pieDirection: 'cw',
      pins: [
        { id: 'pc', role: 'pieCenter', px: cx, py: cy },
        { id: 'ps', role: 'pieStart', px: cx + r, py: cy },
      ],
    };
    const pieRes = runExtractionSync(
      pieImg,
      W,
      H,
      null,
      makeDefaultParams('pie-wedges', qColors[0]!),
      pieAxis,
    );
    expect(pieRes.points).toHaveLength(4);

    // 4. radar-vertices on a 6-spoke radar polygon
    const radarImg = makeBlankImage(W, H);
    const radarRadii = [30, 42, 24, 36, 40, 28];
    const radarPts = radarRadii.map((rr, k) => {
      const ang = -Math.PI / 2 + k * ((Math.PI * 2) / 6);
      return { x: cx + rr * Math.cos(ang), y: cy + rr * Math.sin(ang) };
    });
    for (let k = 0; k < 6; k++) {
      const a = radarPts[k]!;
      const b = radarPts[(k + 1) % 6]!;
      drawLine(radarImg, W, H, a.x, a.y, b.x, b.y, 3, blue);
    }
    const radarAxis: AxisSystem = {
      ...axis,
      plotType: 'radar',
      radarSpokes: 6,
      radarDirection: 'cw',
      pins: [
        { id: 'rc', role: 'radarCenter', px: cx, py: cy },
        { id: 'rt', role: 'radarTip', px: cx, py: cy - 50 },
      ],
    };
    const radarRes = runExtractionSync(
      radarImg,
      W,
      H,
      null,
      makeDefaultParams('radar-vertices', blue),
      radarAxis,
    );
    expect(radarRes.points).toHaveLength(6);
    for (let k = 0; k < 6; k++) {
      const dist = Math.hypot(radarRes.points[k]!.px - cx, radarRes.points[k]!.py - cy);
      expect(Math.abs(dist - radarRadii[k]!)).toBeLessThan(2.5);
    }

    // 5. detectBoxPlotsSync on a synthetic vertical box plot
    const boxImg = makeBlankImage(W, H);
    const dark: RgbColor = { r: 20, g: 20, b: 20 };
    fillRect(boxImg, W, H, 78, 50, 24, 34, { r: 190, g: 215, b: 240 }); // Q3=50..Q1=84
    fillRect(boxImg, W, H, 78, 66, 24, 2, dark); // median at y=66
    fillRect(boxImg, W, H, 90, 28, 1, 22, dark); // upper whisker
    fillRect(boxImg, W, H, 85, 28, 11, 1, dark); // upper cap
    fillRect(boxImg, W, H, 90, 84, 1, 22, dark); // lower whisker
    fillRect(boxImg, W, H, 85, 106, 11, 1, dark); // lower cap
    const boxRes = detectBoxPlotsSync(boxImg, W, H, [{ id: 'bp1', px: 90, py: 66 }], 'y');
    expect(boxRes[0]?.boxPlot).not.toBeNull();
    expect(Math.abs(boxRes[0]!.boxPlot!.median - 67)).toBeLessThan(2);

    // 6. Log10 & TwoSlope colorbar inversion
    const cbImg = makeBlankImage(40, 120);
    for (let y = 10; y < 110; y++) {
      const t = (109.5 - y) / 99;
      const c = viridisRgb(t);
      for (let x = 12; x < 28; x++) setPx(cbImg, 40, 120, x, y, c);
    }
    const logCb = calibrateColorbarSync(cbImg, 40, 120, {
      id: 'cb-log',
      start: { px: 20, py: 109.5 },
      end: { px: 20, py: 10.5 },
      swathWidthPx: 12,
      zMin: 1,
      zMax: 1000,
      scale: 'log10',
      colorSpace: 'lab76',
      label: 'Log',
      maxDeltaE: 10,
    });
    const logMid = lookupColorbarValue(viridisRgb(0.5), logCb);
    expect(logMid.z).not.toBeNull();
    expect(Math.abs(Math.log10(logMid.z!) - 1.5)).toBeLessThan(0.05);

    const twoCb = calibrateColorbarSync(cbImg, 40, 120, {
      id: 'cb-two',
      start: { px: 20, py: 109.5 },
      end: { px: 20, py: 10.5 },
      swathWidthPx: 12,
      zMin: -10,
      zCenter: 0,
      zMax: 100,
      scale: 'twoSlope',
      colorSpace: 'oklab',
      label: 'TwoSlope',
      maxDeltaE: 10,
    });
    const twoMid = lookupColorbarValue(viridisRgb(0.5), twoCb);
    expect(twoMid.z).not.toBeNull();
    expect(Math.abs(twoMid.z! - 0)).toBeLessThan(1.5);
  });

  it('supersedes stale preview extractions and preserves caller ImageData in Worker mode', async () => {
    const posted: Array<{ data: unknown; transfer?: Transferable[] }> = [];
    const workerRef: { onMessage: ((ev: MessageEvent) => void) | null } = {
      onMessage: null,
    };

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage(data: unknown, transfer?: Transferable[]) {
        posted.push({ data, transfer });
        workerRef.onMessage = this.onmessage;
        const msg = data as { type: string; jobId: number };
        if (msg.type === 'SET_IMAGE') {
          queueMicrotask(() => {
            this.onmessage?.({
              data: { type: 'ACK', jobId: msg.jobId, durationMs: 1 },
            } as MessageEvent);
          });
        }
      }
      terminate() {
        workerRef.onMessage = null;
      }
    }

    const prevWorker = globalThis.Worker;
    (globalThis as unknown as { Worker: unknown }).Worker = MockWorker;
    try {
      const client = createCVWorkerClient();
      const buf = makeBlankImage(20, 20);
      await client.setImage({ data: buf, width: 20, height: 20 } as ImageData);
      // Caller buffer must NOT be neutered/detached
      expect(buf.byteLength).toBe(20 * 20 * 4);

      const blue: RgbColor = { r: 0, g: 114, b: 178 };
      const axis = makeLinearAxis(0, 20, 20, 0);
      const p1 = client.runExtraction(makeDefaultParams('x-step', blue), axis, { isPreview: true });
      const p2 = client.runExtraction(makeDefaultParams('x-step', blue), axis, { isPreview: true });
      const p3 = client.runExtraction(makeDefaultParams('x-step', blue), axis, { isPreview: true });

      await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
      await expect(p2).rejects.toMatchObject({ name: 'AbortError' });

      // Simulate worker finishing in-flight job 2 (p1) -> triggers queued latest preview (p3)!
      const firstExtJob = (posted[1]!.data as { jobId: number }).jobId;
      workerRef.onMessage?.({
        data: {
          type: 'EXTRACTION_RESULT',
          jobId: firstExtJob,
          points: [],
          matchedPixelCount: 0,
          isPreview: true,
          warnings: [],
          durationMs: 2,
        },
      } as MessageEvent);

      // Flush microtask so queued p3 posts to worker
      await new Promise((r) => setTimeout(r, 0));
      const latestExtJob = (posted[posted.length - 1]!.data as { jobId: number }).jobId;
      workerRef.onMessage?.({
        data: {
          type: 'EXTRACTION_RESULT',
          jobId: latestExtJob,
          points: [{ px: 10, py: 10, origin: 'auto' }],
          matchedPixelCount: 5,
          isPreview: true,
          warnings: [],
          durationMs: 1.5,
        },
      } as MessageEvent);

      const res3 = await p3;
      expect(res3.points).toHaveLength(1);
      client.dispose();
    } finally {
      (globalThis as unknown as { Worker: unknown }).Worker = prevWorker;
    }
  });

  it('passes real rendered xy-multicurve skeleton-ridge and heatmap-spectroscopy colorbar calibration', () => {
    // 1. xy-multicurve: skeleton-ridge without seedPoint or manual mask must NOT include the legend swatch!
    const xySample = generateSampleImage('xy-multicurve');
    const xyAxis = xySample.definition.suggestedAxisSystem;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const xyRes = runExtractionSync(
      xySample.imageData.data,
      xySample.imageData.width,
      xySample.imageData.height,
      null,
      makeDefaultParams('skeleton-ridge', blue, { dxPx: 10, clipToPlotBox: true }),
      xyAxis,
      [
        { px: 110, py: 56 },
        { px: 790, py: 56 },
        { px: 790, py: 476 },
        { px: 110, py: 476 },
      ],
    );
    expect(xyRes.points.length).toBeGreaterThan(30);
    // Legend blue line sits at px=596..624, py=92 — verify ZERO points fall inside the legend box!
    const legendHits = xyRes.points.filter(
      (p) => p.px >= 584 && p.px <= 772 && p.py >= 72 && p.py <= 132,
    );
    expect(legendHits).toHaveLength(0);
    // Curve must progress monotonically left-to-right (no jump back from legend!)
    expect(xyRes.points[0]!.px).toBeLessThan(150);

    // 2. heatmap-spectroscopy: bordered Viridis colorbar at py=476..56 must be monotonic with 0 warnings!
    const hmSample = generateSampleImage('heatmap-spectroscopy');
    const hmCbCfg = hmSample.definition.suggestedAxisSystem.colorbar!;
    const calCb = calibrateColorbarSync(
      hmSample.imageData.data,
      hmSample.imageData.width,
      hmSample.imageData.height,
      {
        id: hmCbCfg.id,
        start: hmCbCfg.start,
        end: hmCbCfg.end,
        swathWidthPx: hmCbCfg.swathWidthPx,
        zMin: hmCbCfg.zMin,
        zMax: hmCbCfg.zMax,
        scale: hmCbCfg.scale,
        colorSpace: hmCbCfg.colorSpace,
        label: hmCbCfg.label,
        unit: hmCbCfg.unit,
        maxDeltaE: hmCbCfg.maxDeltaE,
      },
    );
    expect(calCb.isMonotonic).toBe(true);
    expect(calCb.warnings).toHaveLength(0);
  });
});

/* ============================================================================
 * 9. Smart 1-Click Ink Classification (Scatter Markers vs Curves vs Bars vs BG)
 * ============================================================================ */

describe('Smart 1-click ink classification (classifyInkAtPointSync & Worker RPC)', () => {
  const defaultLabFilter = {
    mode: 'foreground' as const,
    metric: 'lab76' as const,
    swatches: [] as RgbColor[],
    threshold: 22,
  };

  it('classifies real rendered loglog-errorbars scatter markers (including off-center clicks) and yields accurate marker area bounds', () => {
    const sample = generateSampleImage('loglog-errorbars');
    const { data, width, height } = sample.imageData;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };

    // Marker at x = 12 Hz -> y = 45 * 12^(-0.65)
    const xVal = 12;
    const yVal = 45 * Math.pow(xVal, -0.65);
    const markerPx = 115 + (Math.log10(xVal) / 3) * (795 - 115);
    const markerPy = 476 - ((Math.log10(yVal) + 1) / 3) * (476 - 56);

    // Direct center click
    const centerRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: markerPx, py: markerPy },
      defaultLabFilter,
    );
    expect(centerRes.kind).toBe('scatter-marker');
    expect(centerRes.suggestedAlgorithm).toBe('blob-markers');
    expect(colorDistance(centerRes.suggestedColor, blue, 'lab76')).toBeLessThan(4);
    expect(centerRes.bboxWidth).toBeLessThanOrEqual(44);
    expect(centerRes.bboxHeight).toBeLessThanOrEqual(44);
    expect(centerRes.componentPixelCount).toBeGreaterThanOrEqual(40);
    expect(centerRes.componentPixelCount).toBeLessThanOrEqual(250);
    expect(centerRes.suggestedMinBlobAreaPx).toBeDefined();
    expect(centerRes.suggestedMaxBlobAreaPx).toBeDefined();
    expect(centerRes.suggestedMinBlobAreaPx!).toBeGreaterThanOrEqual(4);
    expect(centerRes.suggestedMinBlobAreaPx!).toBeLessThan(centerRes.componentPixelCount);
    expect(centerRes.suggestedMaxBlobAreaPx!).toBeGreaterThanOrEqual(400);

    // Slightly off-center click (2 px from outer rim, hitting AA edge / white halo)
    const offsetRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: markerPx + 5, py: markerPy },
      defaultLabFilter,
    );
    expect(offsetRes.kind).toBe('scatter-marker');
    expect(offsetRes.suggestedAlgorithm).toBe('blob-markers');
    expect(colorDistance(offsetRes.suggestedColor, blue, 'lab76')).toBeLessThan(6);

    // Using the suggested algorithm, color & area bounds extracts all 10 markers cleanly
    const ext = runExtractionSync(
      data,
      width,
      height,
      null,
      makeDefaultParams(centerRes.suggestedAlgorithm, centerRes.suggestedColor, {
        minBlobAreaPx: centerRes.suggestedMinBlobAreaPx!,
        maxBlobAreaPx: centerRes.suggestedMaxBlobAreaPx!,
        minCircularity: 0.45,
        clipToPlotBox: true,
      }),
      sample.definition.suggestedAxisSystem,
      [
        { px: 115, py: 56 },
        { px: 795, py: 56 },
        { px: 795, py: 476 },
        { px: 115, py: 476 },
      ],
    );
    expect(ext.points).toHaveLength(10);
  });

  it('classifies real rendered xy-multicurve Gaussian and Exponential traces as curves', () => {
    const sample = generateSampleImage('xy-multicurve');
    const { data, width, height } = sample.imageData;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const orange: RgbColor = { r: 213, g: 94, b: 0 };

    // Blue Gaussian peak at x = 4.5, y = 90 -> px = 416, py = 98 (plus 2px off-center test)
    const gaussRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: 416, py: 96 },
      defaultLabFilter,
    );
    expect(gaussRes.kind).toBe('curve');
    expect(gaussRes.suggestedAlgorithm).toBe('skeleton-ridge');
    expect(colorDistance(gaussRes.suggestedColor, blue, 'lab76')).toBeLessThan(5);
    expect(Math.max(gaussRes.bboxWidth, gaussRes.bboxHeight)).toBeGreaterThan(44);
    expect(gaussRes.suggestedMinBlobAreaPx).toBeUndefined();

    // Orange Exponential at x = 2.0 -> y = 12 + 80 * exp(-0.64)
    const expY = 12 + 80 * Math.exp(-0.32 * 2.0);
    const expPx = 110 + (2.0 / 10) * (790 - 110);
    const expPy = 476 - (expY / 100) * (476 - 56);
    const expRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: expPx, py: expPy + 1.5 },
      defaultLabFilter,
    );
    expect(expRes.kind).toBe('curve');
    expect(expRes.suggestedAlgorithm).toBe('skeleton-ridge');
    expect(colorDistance(expRes.suggestedColor, orange, 'lab76')).toBeLessThan(5);
    expect(Math.max(expRes.bboxWidth, expRes.bboxHeight)).toBeGreaterThan(44);
  });

  it('classifies real rendered grouped-bars vertical bars as bars', () => {
    const sample = generateSampleImage('grouped-bars');
    const { data, width, height } = sample.imageData;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const green: RgbColor = { r: 0, g: 158, b: 115 };

    // Group 0 (Cu-16): center = 178; Control blue bar x in [137..173], y in [296..456]
    const blueBarRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: 155, py: 375 },
      defaultLabFilter,
    );
    expect(blueBarRes.kind).toBe('bar');
    expect(blueBarRes.suggestedAlgorithm).toBe('bar-smart');
    expect(colorDistance(blueBarRes.suggestedColor, blue, 'lab76')).toBeLessThan(3);
    expect(blueBarRes.bboxWidth).toBeGreaterThanOrEqual(34);
    expect(blueBarRes.bboxHeight).toBeGreaterThanOrEqual(150);

    // Group 1 (Cu-19): center = 314; Treated green bar x in [319..355], y in [137..456]
    const greenBarRes = classifyInkAtPointSync(
      data,
      width,
      height,
      { px: 337, py: 260 },
      defaultLabFilter,
    );
    expect(greenBarRes.kind).toBe('bar');
    expect(greenBarRes.suggestedAlgorithm).toBe('bar-smart');
    expect(colorDistance(greenBarRes.suggestedColor, green, 'lab76')).toBeLessThan(3);
  });

  it('classifies white canvas background and large >35% gray backdrop as background', () => {
    const sample = generateSampleImage('xy-multicurve');
    const bgRes = classifyInkAtPointSync(
      sample.imageData.data,
      sample.imageData.width,
      sample.imageData.height,
      { px: 200, py: 110 },
      defaultLabFilter,
    );
    expect(bgRes.kind).toBe('background');

    // Non-white gray backdrop covering > 35% of image area (e.g., 75% of 240x200 canvas)
    const W = 240;
    const H = 200;
    const grayBg = makeBlankImage(W, H, { r: 195, g: 202, b: 212 });
    fillRect(grayBg, W, H, 180, 150, 50, 40, { r: 255, g: 255, b: 255 });
    const largeBgRes = classifyInkAtPointSync(
      grayBg,
      W,
      H,
      { px: 60, py: 60 },
      defaultLabFilter,
    );
    expect(largeBgRes.kind).toBe('background');

    // Out-of-bounds click returns background safely
    const oobRes = classifyInkAtPointSync(grayBg, W, H, { px: -5, py: 10 }, defaultLabFilter);
    expect(oobRes.kind).toBe('background');
  });

  it('still classifies scatter markers with attached SAME-COLOR error-bar whiskers as scatter-marker with core area bounds', () => {
    const W = 220;
    const H = 220;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const orange: RgbColor = { r: 213, g: 94, b: 0 };

    // Marker A: blue r=5 circle + SAME-COLOR 2px vertical error bar (h=88 > 44!) + T-caps
    const ax = 65;
    const ay = 110;
    drawLine(img, W, H, ax, ay - 46, ax, ay + 42, 2, blue);
    drawLine(img, W, H, ax - 6, ay - 46, ax + 6, ay - 46, 2, blue);
    drawLine(img, W, H, ax - 6, ay + 42, ax + 6, ay + 42, 2, blue);
    drawCircle(img, W, H, ax, ay, 5, blue, false);

    const vertWhiskerRes = classifyInkAtPointSync(
      img,
      W,
      H,
      { px: ax, py: ay },
      defaultLabFilter,
    );
    expect(vertWhiskerRes.kind).toBe('scatter-marker');
    expect(vertWhiskerRes.suggestedAlgorithm).toBe('blob-markers');
    expect(vertWhiskerRes.bboxHeight).toBeGreaterThan(44);
    expect(vertWhiskerRes.suggestedMinBlobAreaPx).toBeDefined();
    expect(vertWhiskerRes.suggestedMaxBlobAreaPx).toBeDefined();
    // Core area of r=5 circle is ~79 px -> min ~ 28 (well below full 250+ px whisker component)
    expect(vertWhiskerRes.suggestedMinBlobAreaPx!).toBeGreaterThanOrEqual(15);
    expect(vertWhiskerRes.suggestedMinBlobAreaPx!).toBeLessThanOrEqual(45);

    // Marker B: orange r=4.5 circle + SAME-COLOR vertical AND horizontal error bars (cross)
    const bx = 155;
    const by = 100;
    drawLine(img, W, H, bx, by - 36, bx, by + 34, 1.6, orange);
    drawLine(img, W, H, bx - 32, by, bx + 32, by, 1.6, orange);
    drawLine(img, W, H, bx - 5, by - 36, bx + 5, by - 36, 1.6, orange);
    drawLine(img, W, H, bx - 5, by + 34, bx + 5, by + 34, 1.6, orange);
    drawCircle(img, W, H, bx, by, 4.5, orange, false);

    const crossWhiskerRes = classifyInkAtPointSync(
      img,
      W,
      H,
      { px: bx, py: by },
      defaultLabFilter,
    );
    expect(crossWhiskerRes.kind).toBe('scatter-marker');
    expect(crossWhiskerRes.suggestedAlgorithm).toBe('blob-markers');

    // Pure horizontal thin curve (160x3) must still classify as curve, not bar or marker
    const curveImg = makeBlankImage(W, H);
    drawLine(curveImg, W, H, 20, 110, 180, 110, 3, blue);
    const horizCurveRes = classifyInkAtPointSync(
      curveImg,
      W,
      H,
      { px: 100, py: 110 },
      defaultLabFilter,
    );
    expect(horizCurveRes.kind).toBe('curve');
    expect(horizCurveRes.suggestedAlgorithm).toBe('skeleton-ridge');
  });

  it('exposes classifyInkAtPoint via createCVWorkerClient() and runs in < 15 ms on a 1 MP plot', async () => {
    const sample = generateSampleImage('loglog-errorbars');
    const client = createCVWorkerClient();
    await client.setImage(sample.imageData);

    const xVal = 25;
    const yVal = 45 * Math.pow(xVal, -0.65);
    const px = 115 + (Math.log10(xVal) / 3) * (795 - 115);
    const py = 476 - ((Math.log10(yVal) + 1) / 3) * (476 - 56);

    const rpcRes = await client.classifyInkAtPoint({ px, py }, defaultLabFilter);
    expect(rpcRes.kind).toBe('scatter-marker');
    expect(rpcRes.suggestedAlgorithm).toBe('blob-markers');
    client.dispose();

    // Worker-mode CLASSIFY_INK -> CLASSIFY_INK_RESULT RPC message framing test
    const prevWorker = globalThis.Worker;
    class ClassifyMockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage(data: unknown) {
        const msg = data as { type: string; jobId: number };
        queueMicrotask(() => {
          if (msg.type === 'SET_IMAGE') {
            this.onmessage?.({
              data: { type: 'ACK', jobId: msg.jobId, durationMs: 0.5 },
            } as MessageEvent);
          } else if (msg.type === 'CLASSIFY_INK') {
            this.onmessage?.({
              data: {
                type: 'CLASSIFY_INK_RESULT',
                jobId: msg.jobId,
                result: {
                  kind: 'bar',
                  suggestedAlgorithm: 'bar-smart',
                  componentPixelCount: 5400,
                  bboxWidth: 36,
                  bboxHeight: 150,
                  suggestedColor: { r: 0, g: 114, b: 178 },
                },
                durationMs: 1.2,
              },
            } as MessageEvent);
          }
        });
      }
      terminate() {
        this.onmessage = null;
      }
    }
    (globalThis as unknown as { Worker: unknown }).Worker = ClassifyMockWorker;
    try {
      const workerClient = createCVWorkerClient();
      await workerClient.setImage(sample.imageData);
      const workerRes = await workerClient.classifyInkAtPoint({ px: 155, py: 375 }, defaultLabFilter);
      expect(workerRes.kind).toBe('bar');
      expect(workerRes.suggestedAlgorithm).toBe('bar-smart');
      workerClient.dispose();
    } finally {
      (globalThis as unknown as { Worker: unknown }).Worker = prevWorker;
    }

    // 1 MP (1000 x 1000) performance budget check (< 15 ms)
    const W = 1000;
    const H = 1000;
    const megapixel = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    for (let x = 80; x < 920; x += 2) {
      const y0 = 500 - 260 * Math.sin(((x - 80) / 840) * Math.PI);
      const y1 = 500 - 260 * Math.sin(((x + 2 - 80) / 840) * Math.PI);
      drawLine(megapixel, W, H, x, y0, x + 2, y1, 3, blue);
    }

    // Warm up JIT once, then measure
    classifyInkAtPointSync(megapixel, W, H, { px: 500, py: 240 }, defaultLabFilter);
    const t0 = performance.now();
    const mpRes = classifyInkAtPointSync(megapixel, W, H, { px: 500, py: 240 }, defaultLabFilter);
    const dt = performance.now() - t0;

    expect(mpRes.kind).toBe('curve');
    expect(dt).toBeLessThan(15);
  });
});

/* ============================================================================
 * 10. Error-Bar Separation (Blob Extraction, Magnetic Snapping, 1-Click Seed)
 * ============================================================================ */

describe('Error-bar separation in extractBlobMarkers, snapMarkerSync & classifyInkAtPointSync', () => {
  it('extracts ALL Matplotlib-style same-color scatter dots with strongly asymmetric vertical error bars (+28/-10 px + T-caps) to < 0.6 px unbiased centroid accuracy', () => {
    const W = 280;
    const H = 180;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const axis = makeLinearAxis(20, 260, 160, 20);

    const trueCenters = [
      { x: 55.3, y: 110.4 },
      { x: 115.7, y: 88.2 },
      { x: 175.4, y: 96.8 },
      { x: 230.2, y: 78.6 },
    ];

    for (const c of trueCenters) {
      // Strongly asymmetric same-color error bar: +28 px up (smaller py), -10 px down (larger py)
      const topY = c.y - 28;
      const botY = c.y + 10;
      drawLine(img, W, H, c.x, topY, c.x, botY, 2, blue);
      // Horizontal T-caps (10 px wide)
      drawLine(img, W, H, c.x - 5, topY, c.x + 5, topY, 2, blue);
      drawLine(img, W, H, c.x - 5, botY, c.x + 5, botY, 2, blue);
      // Scatter dot (r = 5 px, anti-aliased)
      drawCircle(img, W, H, c.x, c.y, 5, blue, true);
    }

    const res = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', blue, {
        minBlobAreaPx: 25,
        maxBlobAreaPx: 600,
        minCircularity: 0.55,
      }),
      axis,
    );

    expect(res.points).toHaveLength(trueCenters.length);
    for (let i = 0; i < trueCenters.length; i++) {
      const pt = res.points[i]!;
      const expected = trueCenters[i]!;
      const err = Math.hypot(pt.px - expected.x, pt.py - expected.y);
      expect(err).toBeLessThan(0.6);
    }
  });

  it('extracts scatter dots even when overlapping same-color error bars merge two dots into one large component and produces zero false positives on plain curves', () => {
    const W = 220;
    const H = 180;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const axis = makeLinearAxis(10, 210, 170, 10);

    // Two vertically stacked dots whose same-color error bars touch into ONE component
    const p1 = { x: 80.5, y: 65.5 };
    const p2 = { x: 80.5, y: 115.5 };
    drawLine(img, W, H, p1.x, p1.y - 26, p2.x, p2.y + 22, 2, blue);
    drawLine(img, W, H, p1.x - 5, p1.y - 26, p1.x + 5, p1.y - 26, 2, blue);
    drawLine(img, W, H, p2.x - 5, p2.y + 22, p2.x + 5, p2.y + 22, 2, blue);
    drawCircle(img, W, H, p1.x, p1.y, 5, blue, true);
    drawCircle(img, W, H, p2.x, p2.y, 5, blue, true);

    // Also add a plain 2px curve elsewhere that must NOT produce false blob markers
    drawLine(img, W, H, 130, 30, 200, 150, 2, blue);

    const res = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', blue, {
        minBlobAreaPx: 25,
        maxBlobAreaPx: 200, // Tighter than merged component area!
        minCircularity: 0.55,
      }),
      axis,
    );

    expect(res.points).toHaveLength(2);
    const sortedByY = res.points.slice().sort((a, b) => a.py - b.py);
    expect(Math.hypot(sortedByY[0]!.px - p1.x, sortedByY[0]!.py - p1.y)).toBeLessThan(0.6);
    expect(Math.hypot(sortedByY[1]!.px - p2.x, sortedByY[1]!.py - p2.y)).toBeLessThan(0.6);
  });

  it('snaps snapMarkerSync cleanly to < 0.5 px marker center on strongly asymmetric same-color AND dark-charcoal error bars while preserving curve crossing detection', () => {
    const W = 240;
    const H = 160;
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const charcoal: RgbColor = { r: 30, g: 41, b: 59 };

    // Case 1: Same-color blue dot with strongly asymmetric (+28/-10 px) blue error bars
    const sameColorImg = makeBlankImage(W, H);
    const cx1 = 75.3;
    const cy1 = 82.6;
    drawLine(sameColorImg, W, H, cx1, cy1 - 28, cx1, cy1 + 10, 2, blue);
    drawLine(sameColorImg, W, H, cx1 - 5, cy1 - 28, cx1 + 5, cy1 - 28, 2, blue);
    drawLine(sameColorImg, W, H, cx1 - 5, cy1 + 10, cx1 + 5, cy1 + 10, 2, blue);
    drawCircle(sameColorImg, W, H, cx1, cy1, 5, blue, true);

    const snapSame = snapMarkerSync(sameColorImg, W, H, { px: cx1 + 3.2, py: cy1 - 3.5 }, 14);
    expect(snapSame.snapped).not.toBeNull();
    expect(snapSame.featureKind).toBe('marker');
    expect(Math.hypot(snapSame.snapped!.px - cx1, snapSame.snapped!.py - cy1)).toBeLessThan(0.5);

    // Case 2: Blue dot with strongly asymmetric (+28/-10 px) dark-charcoal error bars
    // (window borders touched on BOTH top and bottom with radiusPx=9, AND one border with radiusPx=14)
    const darkBarImg = makeBlankImage(W, H);
    const cx2 = 140.7;
    const cy2 = 84.3;
    drawLine(darkBarImg, W, H, cx2, cy2 - 28, cx2, cy2 + 12, 2, charcoal);
    drawLine(darkBarImg, W, H, cx2 - 5, cy2 - 28, cx2 + 5, cy2 - 28, 2, charcoal);
    drawLine(darkBarImg, W, H, cx2 - 5, cy2 + 12, cx2 + 5, cy2 + 12, 2, charcoal);
    drawCircle(darkBarImg, W, H, cx2, cy2, 5, blue, true);

    const snapDark14 = snapMarkerSync(darkBarImg, W, H, { px: cx2 - 2.8, py: cy2 - 3.1 }, 14);
    expect(snapDark14.snapped).not.toBeNull();
    expect(snapDark14.featureKind).toBe('marker');
    expect(Math.hypot(snapDark14.snapped!.px - cx2, snapDark14.snapped!.py - cy2)).toBeLessThan(0.5);

    // Both top and bottom borders of radiusPx=10 search window touched by whiskers
    const snapDark10 = snapMarkerSync(darkBarImg, W, H, { px: cx2 + 1.5, py: cy2 - 1.5 }, 10);
    expect(snapDark10.snapped).not.toBeNull();
    expect(snapDark10.featureKind).toBe('marker');
    expect(Math.hypot(snapDark10.snapped!.px - cx2, snapDark10.snapped!.py - cy2)).toBeLessThan(0.5);

    // Case 3: Regression guard — X-crossing of two 3px curves must still snap as 'crossing',
    // and a clean 3px straight line must still snap as 'ridge' (NOT 'marker')
    const crossImg = makeBlankImage(W, H);
    drawLine(crossImg, W, H, 20, 40, 200, 120, 3, blue);
    drawLine(crossImg, W, H, 20, 120, 200, 40, 3, blue);
    const snapCross = snapMarkerSync(crossImg, W, H, { px: 111, py: 79 }, 14);
    expect(snapCross.snapped).not.toBeNull();
    expect(snapCross.featureKind).toBe('crossing');

    const ridgeImg = makeBlankImage(W, H);
    drawLine(ridgeImg, W, H, 20, 80, 220, 80, 3, blue);
    const snapRidge = snapMarkerSync(ridgeImg, W, H, { px: 120, py: 82.5 }, 14);
    expect(snapRidge.snapped).not.toBeNull();
    expect(snapRidge.featureKind).toBe('ridge');
    expect(Math.abs(snapRidge.snapped!.py - 80)).toBeLessThan(0.8);
  });

  it('upgrades classifyInkAtPointSync when clicking directly on a dark error-bar stem 2 px above a blue scatter dot while preserving dark-only plots', () => {
    const W = 200;
    const H = 160;
    const img = makeBlankImage(W, H);
    const blue: RgbColor = { r: 0, g: 114, b: 178 };
    const black: RgbColor = { r: 20, g: 20, b: 20 };
    const defaultLabFilter = {
      mode: 'foreground' as const,
      metric: 'lab76' as const,
      swatches: [] as RgbColor[],
      threshold: 22,
    };

    // Blue scatter dot (r = 5) at (60.5, 90.5) with black vertical error bar & T-caps
    const bx = 60.5;
    const by = 90.5;
    drawLine(img, W, H, bx, by - 30, bx, by + 20, 2, black);
    drawLine(img, W, H, bx - 5, by - 30, bx + 5, by - 30, 2, black);
    drawLine(img, W, H, bx - 5, by + 20, bx + 5, by + 20, 2, black);
    drawCircle(img, W, H, bx, by, 5, blue, true);

    // Click directly on the dark error-bar stem 2 px above the top rim of the blue dot (by - 5 - 2 = 83.5)
    const stemClickRes = classifyInkAtPointSync(
      img,
      W,
      H,
      { px: bx, py: by - 7 },
      defaultLabFilter,
    );
    expect(stemClickRes.kind).toBe('scatter-marker');
    expect(stemClickRes.suggestedAlgorithm).toBe('blob-markers');
    expect(colorDistance(stemClickRes.suggestedColor, blue, 'lab76')).toBeLessThan(6);

    // Dark-only scatter dot with black error bars (far from any chromatic ink) must remain black
    const dx = 150.5;
    const dy = 90.5;
    drawLine(img, W, H, dx, dy - 28, dx, dy + 18, 2, black);
    drawLine(img, W, H, dx - 5, dy - 28, dx + 5, dy - 28, 2, black);
    drawLine(img, W, H, dx - 5, dy + 18, dx + 5, dy + 18, 2, black);
    drawCircle(img, W, H, dx, dy, 5, black, false);

    const darkOnlyRes = classifyInkAtPointSync(
      img,
      W,
      H,
      { px: dx, py: dy - 7 },
      defaultLabFilter,
    );
    expect(darkOnlyRes.kind).toBe('scatter-marker');
    expect(colorDistance(darkOnlyRes.suggestedColor, black, 'lab76')).toBeLessThan(6);
  });
});

/* ============================================================================
 * 11. Real-World Condensed-Matter Plot Extraction:
 *     Hollow Markers on Curves, Filled Dots on Curves, Legend Exclusion,
 *     Hollow-Circle Skeleton Micro-Loop Prevention, and Interior Black Swatch
 * ============================================================================ */

describe('Real-world plot CV: hollow markers, dots-on-curves, legend exclusion & dark-ink palette', () => {
  function drawHollowCircle(
    buf: Uint8ClampedArray,
    width: number,
    height: number,
    cx: number,
    cy: number,
    outerR: number,
    innerR: number,
    strokeColor: RgbColor,
    bgColor: RgbColor,
  ): void {
    drawCircle(buf, width, height, cx, cy, outerR, strokeColor, true);
    drawCircle(buf, width, height, cx, cy, innerR, bgColor, true);
  }

  it('recovers 100% of hollow circles (○) connected by a curve to < 0.5 px error with zero false hits on the line, AND traces skeleton-ridge without micro-loops or zigzag chords', () => {
    const W = 460;
    const H = 260;
    const bg: RgbColor = { r: 220, g: 220, b: 220 }; // Gray paper #DCDCDC
    const purple: RgbColor = { r: 88, g: 58, b: 122 };
    const img = makeBlankImage(W, H, bg);

    // 8 hollow purple circles along a smooth ascending curve (mimicking LBCO Panel 1 c(x))
    const centers = [
      { x: 52.4, y: 210.3 },
      { x: 102.6, y: 184.7 },
      { x: 154.2, y: 156.5 },
      { x: 205.8, y: 129.4 },
      { x: 256.3, y: 105.6 },
      { x: 308.5, y: 85.2 },
      { x: 358.7, y: 70.8 },
      { x: 408.2, y: 62.4 },
    ];

    // Draw connecting line first, then hollow rings on top (hollow interior stays paper bg)
    for (let i = 0; i + 1 < centers.length; i++) {
      const a = centers[i]!;
      const b = centers[i + 1]!;
      drawLine(img, W, H, a.x, a.y, b.x, b.y, 2.2, purple);
    }
    for (const c of centers) {
      drawHollowCircle(img, W, H, c.x, c.y, 7.2, 4.4, purple, bg);
    }

    const axis = makeLinearAxis(30, 430, 235, 30);

    // 1. blob-markers must recover 100% (8/8) of hollow circles to < 0.5 px with ZERO false hits on line
    const blobRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', purple, {
        minBlobAreaPx: 8,
        maxBlobAreaPx: 4000,
        minCircularity: 0.4,
      }),
      axis,
    );
    expect(blobRes.points).toHaveLength(centers.length);
    for (let i = 0; i < centers.length; i++) {
      const pt = blobRes.points[i]!;
      const exp = centers[i]!;
      expect(Math.hypot(pt.px - exp.x, pt.py - exp.y)).toBeLessThan(0.5);
    }

    // 2. skeleton-ridge on the exact same hollow-circle curve must trace smoothly left-to-right
    //    with ZERO backward zigzag chords or micro-loops!
    const skelRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('skeleton-ridge', purple, { dxPx: 8, smoothWindow: 3 }),
      axis,
    );
    expect(skelRes.points.length).toBeGreaterThan(35);
    for (let i = 1; i < skelRes.points.length; i++) {
      const prev = skelRes.points[i - 1]!;
      const curr = skelRes.points[i]!;
      // Strictly forward progression (no backward micro-loop or cross-plot zigzag chord!)
      expect(curr.px - prev.px).toBeGreaterThan(-2.5);
      expect(Math.hypot(curr.px - prev.px, curr.py - prev.py)).toBeLessThan(14);
    }
  });

  it('recovers 100% of filled dots (●) sitting directly on a same-color connecting curve with zero false hits on the line', () => {
    const W = 440;
    const H = 220;
    const bg: RgbColor = { r: 220, g: 220, b: 220 };
    const black: RgbColor = { r: 28, g: 28, b: 28 };
    const img = makeBlankImage(W, H, bg);

    // 7 filled black circles (r = 5.2 px) connected by a same-color 2.4px black curve
    const centers = [
      { x: 50.3, y: 78.6 },
      { x: 105.7, y: 106.4 },
      { x: 162.4, y: 128.2 },
      { x: 220.6, y: 143.8 },
      { x: 278.2, y: 154.5 },
      { x: 335.8, y: 161.2 },
      { x: 392.4, y: 166.7 },
    ];
    for (let i = 0; i + 1 < centers.length; i++) {
      const a = centers[i]!;
      const b = centers[i + 1]!;
      drawLine(img, W, H, a.x, a.y, b.x, b.y, 2.4, black);
    }
    for (const c of centers) {
      drawCircle(img, W, H, c.x, c.y, 5.2, black, true);
    }

    // Also draw a plain 2.4px same-color curve elsewhere with ZERO dots -> must yield 0 false positives!
    drawLine(img, W, H, 60, 35, 380, 48, 2.4, black);

    const axis = makeLinearAxis(30, 410, 200, 20);
    const res = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', black, {
        minBlobAreaPx: 12,
        maxBlobAreaPx: 4000,
        minCircularity: 0.4,
      }),
      axis,
    );

    expect(res.points).toHaveLength(centers.length);
    for (let i = 0; i < centers.length; i++) {
      const pt = res.points[i]!;
      const exp = centers[i]!;
      expect(Math.hypot(pt.px - exp.x, pt.py - exp.y)).toBeLessThan(0.6);
    }
  });

  it('detects bordered interior legend boxes via detectLegendBoxesSync and excludes 100% of legend symbols in runExtractionSync', () => {
    const W = 520;
    const H = 360;
    const bg: RgbColor = { r: 220, g: 220, b: 220 };
    const spine: RgbColor = { r: 30, g: 30, b: 30 };
    const legBorder: RgbColor = { r: 145, g: 145, b: 145 };
    const red: RgbColor = { r: 175, g: 35, b: 40 };
    const blue: RgbColor = { r: 25, g: 85, b: 155 };
    const img = makeBlankImage(W, H, bg);

    // Outer plot box [60..480] x [30..310]
    fillRect(img, W, H, 60, 30, 420, 2, spine);
    fillRect(img, W, H, 60, 309, 420, 2, spine);
    fillRect(img, W, H, 60, 30, 2, 281, spine);
    fillRect(img, W, H, 479, 30, 2, 281, spine);

    // Real data: 5 red scatter dots on the left/bottom
    const realRedDots = [
      { x: 95, y: 265 },
      { x: 145, y: 235 },
      { x: 195, y: 205 },
      { x: 245, y: 178 },
      { x: 295, y: 155 },
    ];
    for (const d of realRedDots) drawCircle(img, W, H, d.x, d.y, 5, red, true);

    // Real data: continuous blue curve across bottom half
    drawLine(img, W, H, 80, 280, 440, 210, 3, blue);

    // Interior bordered legend box in top-right quadrant [300..470] x [42..142] (170x100)
    fillRect(img, W, H, 300, 42, 170, 2, legBorder);
    fillRect(img, W, H, 300, 140, 170, 2, legBorder);
    fillRect(img, W, H, 300, 42, 2, 100, legBorder);
    fillRect(img, W, H, 468, 42, 2, 100, legBorder);

    // Legend symbols (MUST be excluded!) + realistic rows of dark glyph blobs
    drawCircle(img, W, H, 318, 66, 5, red, true);
    drawLine(img, W, H, 310, 96, 328, 96, 3, blue);
    drawCircle(img, W, H, 318, 122, 5, red, true);
    for (const rowY of [61, 91, 117]) {
      // Simulate 8 small character glyphs per legend text row
      for (let k = 0; k < 8; k++) {
        fillRect(img, W, H, 340 + k * 12, rowY, 7, 10, spine);
      }
    }

    const plotBox = { x: 60, y: 30, width: 420, height: 280 };
    const legends = detectLegendBoxesSync(img, W, H, plotBox);
    expect(legends).toHaveLength(1);
    expect(Math.abs(legends[0]!.x - 300)).toBeLessThan(6);
    expect(Math.abs(legends[0]!.y - 42)).toBeLessThan(6);
    expect(Math.abs(legends[0]!.width - 170)).toBeLessThan(8);
    expect(Math.abs(legends[0]!.height - 100)).toBeLessThan(8);

    const plotPoly = [
      { px: 64, py: 34 },
      { px: 476, py: 34 },
      { px: 476, py: 306 },
      { px: 64, py: 306 },
    ];
    const axis = makeLinearAxis(60, 480, 310, 30);

    // Scatter extraction must return ONLY the 5 real red dots (0 legend red dots!)
    const redRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', red, { clipToPlotBox: true }),
      axis,
      plotPoly,
    );
    expect(redRes.points).toHaveLength(realRedDots.length);
    expect(redRes.points.every((p) => !(p.px >= 298 && p.py <= 144))).toBe(true);

    // Curve extraction must return ONLY the bottom blue curve (0 legend blue line points!)
    const blueRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('skeleton-ridge', blue, { clipToPlotBox: true, dxPx: 10 }),
      axis,
      plotPoly,
    );
    expect(blueRes.points.length).toBeGreaterThan(25);
    expect(blueRes.points.every((p) => !(p.px >= 298 && p.py <= 144))).toBe(true);

    // Post-OCR calibrated tick-pin polygon inset ~24px inside outer spines (Matplotlib 5% margin!):
    // corner legend at [300..470] x [42..142] extends past tick-pin rect [84..456] x [54..286],
    // yet expandToEnclosingSpineBox MUST still detect & exclude 100% of legend symbols!
    const calibratedTickPoly = [
      { px: 84, py: 54 },
      { px: 456, py: 54 },
      { px: 456, py: 286 },
      { px: 84, py: 286 },
    ];
    const tickBoxLegends = detectLegendBoxesSync(img, W, H, {
      x: 84,
      y: 54,
      width: 372,
      height: 232,
    });
    expect(tickBoxLegends).toHaveLength(1);
    const calibratedRedRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', red, { clipToPlotBox: true }),
      axis,
      calibratedTickPoly,
    );
    expect(calibratedRedRes.points).toHaveLength(realRedDots.length);
    expect(calibratedRedRes.points.every((p) => !(p.px >= 298 && p.py <= 144))).toBe(true);
  });

  it('surfaces a clean interior dark/black data curve swatch in extractPaletteSync (both masked and unmasked)', () => {
    const W = 320;
    const H = 220;
    const bg: RgbColor = { r: 220, g: 220, b: 220 };
    const red: RgbColor = { r: 175, g: 40, b: 45 };
    const blue: RgbColor = { r: 30, g: 95, b: 165 };
    const black: RgbColor = { r: 24, g: 24, b: 24 };
    const img = makeBlankImage(W, H, bg);

    // Outer frame + 2 vivid curves + 1 interior black curve with black dots
    fillRect(img, W, H, 30, 20, 260, 2, black);
    fillRect(img, W, H, 30, 198, 260, 2, black);
    fillRect(img, W, H, 30, 20, 2, 180, black);
    fillRect(img, W, H, 288, 20, 2, 180, black);

    drawLine(img, W, H, 45, 45, 130, 145, 3, red);
    drawLine(img, W, H, 45, 175, 130, 145, 3, blue);
    drawLine(img, W, H, 130, 145, 275, 180, 3, black);
    for (const bx of [150, 185, 220, 255]) {
      drawCircle(img, W, H, bx, 145 + ((bx - 130) / 145) * 35, 4.5, black, true);
    }

    // Masked to plot interior inset 6px from spines
    const mask = createMask(W, H);
    applyBoxMask(mask, W, H, { x: 36, y: 26, width: 248, height: 168 }, false);

    const maskedPal = extractPaletteSync(img, W, H, mask, 6);
    const hasDarkMasked = maskedPal.swatches.some(
      (s) => rgbToLab(s.rgb).L < 42 && Math.hypot(rgbToLab(s.rgb).a, rgbToLab(s.rgb).b) < 14,
    );
    expect(hasDarkMasked).toBe(true);
    // Vivid chromatic curves stay first before the dark neutral swatch
    expect(maskedPal.swatches[0]!.role).toBe('chromatic');

    // Unmasked (10%-inset interior scan) also surfaces the interior dark curve swatch
    const unmaskedPal = extractPaletteSync(img, W, H, null, 6);
    const hasDarkUnmasked = unmaskedPal.swatches.some(
      (s) => rgbToLab(s.rgb).L < 42 && Math.hypot(rgbToLab(s.rgb).a, rgbToLab(s.rgb).b) < 14,
    );
    expect(hasDarkUnmasked).toBe(true);
  });

  it('recovers 100% of red dots bisected by an overlying blue spline (including dots above Y2=250 in Matplotlib margins and at (0,0)) with 1 centered hit per dot and 0 subtle-legend hits', () => {
    const W = 720;
    const H = 480;
    const bg: RgbColor = { r: 235, g: 235, b: 235 };
    const spine: RgbColor = { r: 24, g: 24, b: 24 };
    const gridColor: RgbColor = { r: 165, g: 165, b: 165 };
    const legBorder: RgbColor = { r: 198, g: 198, b: 198 }; // Subtle Matplotlib #C6C6C6 legend edge
    const red: RgbColor = { r: 215, g: 20, b: 20 };
    const blue: RgbColor = { r: 10, g: 30, b: 180 };
    const img = makeBlankImage(W, H, bg);

    // Outer black spines [70..680] x [36..420]
    const spL = 70;
    const spR = 680;
    const spT = 36;
    const spB = 420;
    fillRect(img, W, H, spL, spT, spR - spL + 1, 2, spine);
    fillRect(img, W, H, spL, spB - 1, spR - spL + 1, 2, spine);
    fillRect(img, W, H, spL, spT, 2, spB - spT + 1, spine);
    fillRect(img, W, H, spR - 1, spT, 2, spB - spT + 1, spine);

    // Matplotlib padded data coordinate mapping: ticks X 0..800, Y 0..250 sit inset from spines!
    // Data extends to y = 277 (above Y2=250!) and starts at (0, 0) right at (X1, Y1)!
    const toPxX = (x: number) => 98 + (x / 800) * (654 - 98);
    const toPxY = (y: number) => 400 - (y / 250) * (400 - 92);

    // Draw interior gray gridlines right through X=0, 100..800 and Y=0, 50..250
    for (let x = 0; x <= 800; x += 100) {
      const gx = Math.round(toPxX(x));
      fillRect(img, W, H, gx, spT + 2, 1, spB - spT - 4, gridColor);
    }
    for (let y = 0; y <= 250; y += 50) {
      const gy = Math.round(toPxY(y));
      fillRect(img, W, H, spL + 2, gy, spR - spL - 4, 1, gridColor);
    }

    // 24 red Original Data dots from (0, 0) up to (780, 276) — including 4 dots ABOVE Y2=250!
    const dataPts: Array<{ x: number; y: number; px: number; py: number }> = [];
    for (let i = 0; i < 24; i++) {
      const t = i / 23;
      const x = t * 780;
      const y =
        t < 0.85
          ? 250 * Math.pow(t / 0.85, 1.05)
          : 250 + 26 * Math.sin(((t - 0.85) / 0.15) * (Math.PI / 2));
      dataPts.push({ x, y, px: toPxX(x), py: toPxY(y) });
    }
    expect(dataPts.filter((p) => p.y > 250).length).toBeGreaterThanOrEqual(3);

    // Draw red circles FIRST, then draw a 3.5px BLUE Cubic Spline Fit ON TOP of the red circles!
    // This bisects every red circle diagonally into 2 disconnected red crescent halves!
    for (const p of dataPts) {
      drawCircle(img, W, H, p.px, p.py, 5.5, red, true);
    }
    for (let i = 0; i + 1 < dataPts.length; i++) {
      const a = dataPts[i]!;
      const b = dataPts[i + 1]!;
      drawLine(img, W, H, a.px, a.py, b.px, b.py, 3.6, blue);
    }

    // Subtle Matplotlib rounded-style legend box in top-left corner [80..260] x [46..126]
    fillRect(img, W, H, 80, 46, 180, 80, { r: 244, g: 244, b: 244 });
    fillRect(img, W, H, 80, 46, 180, 2, legBorder);
    fillRect(img, W, H, 80, 124, 180, 2, legBorder);
    fillRect(img, W, H, 80, 46, 2, 80, legBorder);
    fillRect(img, W, H, 258, 46, 2, 80, legBorder);
    // Decoy red dot + blue line + dark text glyphs inside top-left legend
    drawCircle(img, W, H, 100, 64, 5.2, red, true);
    drawLine(img, W, H, 90, 90, 112, 90, 3, blue);
    for (const rowY of [59, 85, 108]) {
      for (let k = 0; k < 9; k++) {
        fillRect(img, W, H, 122 + k * 12, rowY, 7, 9, spine);
      }
    }

    // Calibrated tick-pin polygon strictly covering [X=0..800] x [Y=0..250] (inset from spines!)
    const tickBox = {
      x: toPxX(0),
      y: toPxY(250),
      width: toPxX(800) - toPxX(0),
      height: toPxY(0) - toPxY(250),
    };
    const tickPoly = [
      { px: tickBox.x, py: tickBox.y + tickBox.height },
      { px: tickBox.x + tickBox.width, py: tickBox.y + tickBox.height },
      { px: tickBox.x + tickBox.width, py: tickBox.y },
      { px: tickBox.x, py: tickBox.y },
    ];

    // 1. expandToEnclosingSpineBox must ignore interior gray gridlines and snap to all 4 black spines
    const expanded = expandToEnclosingSpineBox(img, W, H, tickBox);
    expect(Math.abs(expanded.x - spL)).toBeLessThanOrEqual(3);
    expect(Math.abs(expanded.y - spT)).toBeLessThanOrEqual(3);
    expect(Math.abs(expanded.x + expanded.width - spR)).toBeLessThanOrEqual(3);
    expect(Math.abs(expanded.y + expanded.height - spB)).toBeLessThanOrEqual(3);

    // 2. Subtle Matplotlib #C6C6C6 top-left legend box must be detected
    const legends = detectLegendBoxesSync(img, W, H, tickBox);
    expect(legends.length).toBeGreaterThanOrEqual(1);
    expect(legends.some((l) => l.x <= 88 && l.y <= 54 && l.width >= 150)).toBe(true);

    // 3. blob-markers on red with calibrated tickPoly must recover ALL 24/24 red dots
    //    (including all dots above Y2=250 and (0,0)), 1 exact centered point per dot (NO 2x split!), 0 legend hits!
    const axis = makeLinearAxis(toPxX(0), toPxX(800), toPxY(0), toPxY(250));
    const redRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('blob-markers', red, {
        clipToPlotBox: true,
        minBlobAreaPx: 12,
        maxBlobAreaPx: 2500,
        minCircularity: 0.35,
        colorFilter: {
          mode: 'foreground',
          metric: 'lab76',
          swatches: [red],
          threshold: 25,
        },
      }),
      axis,
      tickPoly,
    );

    expect(redRes.points).toHaveLength(dataPts.length);
    // Zero legend hits
    expect(redRes.points.every((p) => !(p.px >= 78 && p.px <= 262 && p.py >= 44 && p.py <= 128))).toBe(true);
    // Every single dot recovered within < 1.2 px of true center (even though bisected by blue spline!)
    for (let i = 0; i < dataPts.length; i++) {
      const exp = dataPts[i]!;
      const nearestDist = Math.min(
        ...redRes.points.map((p) => Math.hypot(p.px - exp.px, p.py - exp.py)),
      );
      expect(nearestDist).toBeLessThan(1.2);
    }

    // 4. skeleton-ridge on blue must trace past Y2=250 all the way up to (780, 276) with 0 legend hits
    const blueRes = runExtractionSync(
      img,
      W,
      H,
      null,
      makeDefaultParams('skeleton-ridge', blue, {
        clipToPlotBox: true,
        dxPx: 8,
      }),
      axis,
      tickPoly,
    );
    expect(blueRes.points.length).toBeGreaterThan(45);
    expect(blueRes.points.every((p) => !(p.px >= 78 && p.px <= 262 && p.py >= 44 && p.py <= 128))).toBe(true);
    // Topmost traced blue pixel must extend well above the Y2=250 line (py < toPxY(250) - 20)
    const minBluePy = Math.min(...blueRes.points.map((p) => p.py));
    expect(minBluePy).toBeLessThan(toPxY(250) - 20);
  });
});
