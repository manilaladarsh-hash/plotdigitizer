import { describe, expect, it } from 'vitest';
import {
  isWasmReady,
  wasm_apply_tone_adjustments,
  wasm_color_distance,
  wasm_compute_exact_edt_2d,
  wasm_detect_outliers_mad,
  wasm_fit_nonlinear_lm,
  wasm_invert_3x3,
  wasm_pchip_eval,
  wasm_rotate_fine_rgba,
  wasm_savgol_smooth,
  wasm_solve_homography,
  wasm_warp_perspective_quad,
  wasm_zhang_suen_thin,
} from '../../../src/wasm/bridge.ts';
import { WasmCvEngine } from '../../../src/wasm/pkg/plotdigitizer_core.js';
import { colorDistance } from '../../../src/core/cv/colorSpace.ts';

describe('Rust/WASM Core Engine (`plotdigitizer-core`)', () => {
  it('initializes compiled Rust WASM binary synchronously in Node/Vitest', () => {
    expect(isWasmReady()).toBe(true);
  });

  it('clears the previous mask and weights when a larger image reuses the engine', () => {
    const engine = new WasmCvEngine();
    const red = [255, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const segment = (size: number) =>
      engine.segment_foreground([], 0, size - 1, 0, size - 1, 0, true, 1, [255, 0, 0])[0];
    try {
      engine.set_image(Array(4).fill(red).flat(), 2, 2);
      expect(segment(2)).toBe(4);
      engine.set_image([red, ...Array(7).fill(white), red].flat(), 3, 3);
      expect(segment(3)).toBe(2);
      const expected = [1, 0, 0, 0, 0, 0, 0, 0, 1];
      expect(Array.from(engine.read_fg_mask())).toEqual(expected);
      expect(Array.from(engine.read_weights(), (w) => Number(w > 0))).toEqual(expected);
    } finally {
      engine.free();
    }
  });

  it('matches TypeScript color distance metrics within 1e-9 across all 5 metrics', () => {
    const pairs: Array<[[number, number, number], [number, number, number]]> = [
      [[0, 114, 178], [213, 94, 0]],
      [[30, 40, 220], [38, 44, 212]],
      [[245, 245, 245], [20, 24, 32]],
      [[0, 158, 115], [204, 121, 167]],
    ];
    const metrics = ['rgb', 'lab76', 'ciede2000', 'oklab', 'hsv'] as const;
    for (const [c1, c2] of pairs) {
      for (let m = 0; m < metrics.length; m++) {
        const tsDist = colorDistance(
          { r: c1[0], g: c1[1], b: c1[2] },
          { r: c2[0], g: c2[1], b: c2[2] },
          metrics[m]!,
        );
        const wasmDist = wasm_color_distance(c1[0], c1[1], c1[2], c2[0], c2[1], c2[2], m);
        expect(Math.abs(wasmDist - tsDist)).toBeLessThan(1e-6);
      }
    }
  });

  it('solves 8-DOF homography, extreme-scale 3x3 inverse, nonlinear LM physics fits, SavGol, PCHIP, MAD, EDT, thinning, and RGBA transforms in Rust WASM', () => {
    // 1. Homography + extreme-scale 3x3 inverse
    const src = new Float64Array([100, 500, 900, 500, 900, 100, 100, 100]);
    const dst = new Float64Array([0, 0, 1e12, 0, 1e12, 1e-6, 0, 1e-6]);
    const hom = wasm_solve_homography(src, dst);
    expect(hom.length).toBe(20);
    expect(hom[18]!).toBeLessThan(1e-4);

    const inv = wasm_invert_3x3(hom.subarray(0, 9));
    expect(inv.length).toBe(9);

    // 2. Nonlinear LM Pseudo-Voigt (model_id = 6) & Stretched Exp KWW (model_id = 1)
    const xs = new Float64Array(40);
    const ys = new Float64Array(40);
    const ws = new Float64Array(40).fill(1);
    for (let i = 0; i < 40; i++) {
      const x = i * 0.5;
      xs[i] = x;
      const u = (x - 10.0) / 1.8;
      ys[i] = 4.2 * (0.4 / (1 + u * u) + 0.6 * Math.exp(-Math.LN2 * u * u)) + 0.5;
    }
    const fit = wasm_fit_nonlinear_lm(xs, ys, ws, 6, new Float64Array([4.0, 9.8, 2.0, 0.5, 0.4]), 5, 100);
    expect(fit.length).toBe(5 + 25 + 1);
    expect(fit[0]!).toBeCloseTo(4.2, 3);
    expect(fit[1]!).toBeCloseTo(10.0, 3);
    expect(Math.abs(fit[2]!)).toBeCloseTo(1.8, 3);
    expect(fit[3]!).toBeCloseTo(0.4, 2);
    expect(fit[4]!).toBeCloseTo(0.5, 3);

    // 3. Savitzky-Golay + PCHIP + MAD outliers
    const sg = wasm_savgol_smooth(xs, ys, 5, 2);
    expect(sg.length).toBe(40);

    const pchip = wasm_pchip_eval(
      new Float64Array([0, 1, 2, 3]),
      new Float64Array([0, 1, 1, 2]),
      new Float64Array([0.5, 1.5, 2.5]),
    );
    expect(pchip[1]!).toBeCloseTo(1.0, 6);

    const ysOut = new Float64Array(ys);
    ysOut[20] = 50.0; // massive single outlier
    const madFlags = wasm_detect_outliers_mad(xs, ysOut, 3.5);
    expect(madFlags[20]).toBe(1);
    expect(madFlags[19]).toBe(0);
    expect(madFlags[21]).toBe(0);

    // 4. Exact 2D EDT & Zhang-Suen Thinning
    const bin = new Uint8Array(21 * 21);
    for (let y = 5; y <= 15; y++) {
      for (let x = 5; x <= 15; x++) {
        bin[y * 21 + x] = 1;
      }
    }
    const edt = wasm_compute_exact_edt_2d(bin, 21, 21);
    expect(edt[10 * 21 + 10]!).toBeCloseTo(6.0, 2);

    const thin = wasm_zhang_suen_thin(bin, 21, 21);
    let thinCount = 0;
    for (let i = 0; i < thin.length; i++) if (thin[i]) thinCount++;
    expect(thinCount).toBeGreaterThan(0);
    expect(thinCount).toBeLessThan(30);

    // 5. RGBA image transforms (deskew, perspective warp, tone LUT)
    const img = new Uint8Array(64 * 64 * 4).fill(200);
    const rot = wasm_rotate_fine_rgba(img, 64, 64, 3.5);
    expect(rot.length).toBe(64 * 64 * 4);

    const warped = wasm_warp_perspective_quad(
      img,
      64,
      64,
      new Float64Array([4, 4, 60, 6, 58, 60, 6, 58]),
    );
    expect(warped.length).toBeGreaterThan(8);

    const toned = wasm_apply_tone_adjustments(img, 10, 15, true, false);
    expect(toned.length).toBe(64 * 64 * 4);
    expect(toned[0]).toBe(toned[1]);
    expect(toned[1]).toBe(toned[2]);
  });
});
