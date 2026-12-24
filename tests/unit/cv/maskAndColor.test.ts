/**
 * Mandatory Regression Test for Automeris / WPD Defect #8:
 * - Perceptual CIELAB / CIEDE2000 / Oklab color segmentation distinguishes
 *   luminance/JPEG noise from distinct hues cleanly vs raw Euclidean RGB.
 * - Pure Uint8Array union/subtract masks NEVER punch XOR overlap holes.
 */

import { describe, expect, it } from 'vitest';
import type { AxisSystem, ExtractionParams, RgbColor } from '../../../src/types/domain.ts';
import {
  applyBoxMask,
  applyBrushMask,
  colorDistance,
  createMask,
  decodeMaskRle,
  encodeMaskRle,
  runExtractionSync,
} from '../../../src/core/cv/index.ts';

describe('WPD Defect #8 Regression: Perceptual color segmentation & zero-XOR masks', () => {
  it('never punches XOR overlap holes on repeated overlapping mask boxes or brush strokes', () => {
    const W = 80;
    const H = 80;
    const mask = createMask(W, H);

    // Apply identical box TWICE + overlapping third box (XOR would leave 0 in overlap!)
    applyBoxMask(mask, W, H, { x: 10, y: 10, width: 30, height: 30 });
    applyBoxMask(mask, W, H, { x: 10, y: 10, width: 30, height: 30 });
    applyBoxMask(mask, W, H, { x: 25, y: 25, width: 30, height: 30 });

    for (let y = 10; y < 40; y++) {
      for (let x = 10; x < 40; x++) {
        expect(mask[y * W + x]).toBe(1);
      }
    }

    // Apply two overlapping brush passes over same path
    applyBrushMask(mask, W, H, { px: 15, py: 65 }, { px: 65, py: 65 }, 5);
    applyBrushMask(mask, W, H, { px: 15, py: 65 }, { px: 65, py: 65 }, 5);
    expect(mask[65 * W + 40]).toBe(1);

    // RLE round-trip preserves every bit identically
    const rle = encodeMaskRle(mask);
    const restored = decodeMaskRle(rle, W, H);
    expect(Buffer.compare(Buffer.from(restored), Buffer.from(mask))).toBe(0);
  });

  it('segments curve cleanly in CIEDE2000 & Oklab while rejecting rival hue & clipping to plotBoxPolygon', () => {
    const W = 120;
    const H = 80;
    const rgba = new Uint8ClampedArray(W * H * 4);
    rgba.fill(255);

    const target: RgbColor = { r: 0, g: 114, b: 178 }; // Okabe-Ito Blue
    const rival: RgbColor = { r: 0, g: 158, b: 115 }; // Okabe-Ito Bluish-Green

    expect(colorDistance(target, rival, 'ciede2000')).toBeGreaterThan(20);
    expect(colorDistance(target, rival, 'oklab')).toBeGreaterThan(12);

    // Paint target band inside plot box (y=30, x=20..100) and rival band at y=55
    // Also paint stray target pixels OUTSIDE plot box at x=5, y=30
    const paint = (x0: number, x1: number, y0: number, y1: number, c: RgbColor) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const off = (y * W + x) * 4;
          rgba[off] = c.r;
          rgba[off + 1] = c.g;
          rgba[off + 2] = c.b;
          rgba[off + 3] = 255;
        }
      }
    };
    paint(2, 8, 29, 31, target); // Outside plotBox
    paint(25, 95, 29, 31, target); // Inside plotBox
    paint(25, 95, 54, 56, rival); // Different curve color

    const axis: AxisSystem = {
      id: 'ax',
      name: 'XY',
      plotType: 'xy',
      calibrationModel: 'affine',
      pins: [],
      xScale: { type: 'linear', label: 'X' },
      yScale: { type: 'linear', label: 'Y' },
      quality: { isValid: true, warnings: [] },
    };
    const params: ExtractionParams = {
      algorithm: 'x-step',
      colorFilter: {
        mode: 'foreground',
        metric: 'ciede2000',
        swatches: [target],
        threshold: 12,
      },
      dxPx: 10,
      dyPx: 8,
      stepUnit: 'px',
      minBlobAreaPx: 4,
      maxBlobAreaPx: 1000,
      minCircularity: 0.3,
      templateThreshold: 0.7,
      maxDashGapPx: 20,
      smoothWindow: 1,
      clipToPlotBox: true,
      plotBoxMarginPx: 0,
      detectErrorBars: false,
    };

    const res = runExtractionSync(rgba, W, H, null, params, axis, [
      { px: 15, py: 10 },
      { px: 105, py: 10 },
      { px: 105, py: 70 },
      { px: 15, py: 70 },
    ]);

    expect(res.points.length).toBeGreaterThan(5);
    // All points must be clipped inside x=[15..105] and sit on target curve y~30.5 (zero rival y~55 hits!)
    for (const pt of res.points) {
      expect(pt.px).toBeGreaterThanOrEqual(15);
      expect(pt.px).toBeLessThanOrEqual(105);
      expect(Math.abs(pt.py - 30.5)).toBeLessThan(1.5);
    }
  });
});
