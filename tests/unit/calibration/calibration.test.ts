import { describe, expect, it } from 'vitest';
import type {
  AxisScaleConfig,
  AxisSystem,
  CalibrationQuality,
  Dataset,
  Matrix3x3,
  PixelPoint,
  PlotType,
} from '../../../src/types/domain.ts';
import {
  calibrationModule,
  computeMeasurement,
  dataToPixel,
  evaluateCalibrationQuality,
  formatAxisValue,
  forwardScale,
  generateGridOverlay,
  getAxisBounds,
  inverseScale,
  parseAxisInput,
  pixelToData,
  recalibrateDataset,
  solveAxisSystem,
  solveHomography,
} from '../../../src/core/calibration/index.ts';
import { applyHomography } from '../../../src/core/calibration/homography.ts';

const EMPTY_QUALITY: CalibrationQuality = { isValid: false, warnings: [] };

function makeBaseAxis(overrides: Partial<AxisSystem> & { plotType: PlotType }): AxisSystem {
  return {
    id: overrides.id ?? `axis-${overrides.plotType}`,
    name: overrides.name ?? `Axis ${overrides.plotType}`,
    calibrationModel: overrides.calibrationModel ?? 'affine',
    pins: overrides.pins ?? [],
    xScale: overrides.xScale ?? { type: 'linear', label: 'X' },
    yScale: overrides.yScale ?? { type: 'linear', label: 'Y' },
    quality: overrides.quality ?? EMPTY_QUALITY,
    ...overrides,
  };
}

/* ============================================================================
 * 1. Scale Bijections, Input Parsing & Formatting (`scales.ts`)
 * ============================================================================ */

describe('Scale bijections, parsing, and formatting', () => {
  it('performs exact round-trips across all 8 AxisScaleType variants', () => {
    const cases: Array<{ cfg: AxisScaleConfig; values: number[] }> = [
      { cfg: { type: 'linear', label: 'lin' }, values: [-1e4, -0.5, 0, 3.14159, 1e5] },
      { cfg: { type: 'log10', label: 'log10+' }, values: [1e-6, 0.1, 1, 42.5, 1e8] },
      {
        cfg: { type: 'log10', label: 'log10-', logNegative: true },
        values: [-1e5, -1000, -10, -1, -0.001],
      },
      { cfg: { type: 'ln', label: 'ln+' }, values: [1e-4, 0.5, 1, Math.E, 1000] },
      { cfg: { type: 'ln', label: 'ln-', logNegative: true }, values: [-500, -Math.E, -0.05] },
      { cfg: { type: 'log2', label: 'log2+' }, values: [0.125, 1, 2, 16, 1024] },
      { cfg: { type: 'log2', label: 'log2-', logNegative: true }, values: [-512, -4, -0.25] },
      {
        cfg: { type: 'symlog', label: 'symlog', linthresh: 2, linscale: 0.5 },
        values: [-1e4, -10, -2, -0.5, 0, 0.5, 2, 10, 1e4],
      },
      {
        cfg: { type: 'date', label: 'date' },
        values: [Date.UTC(2020, 0, 1), Date.UTC(2024, 5, 15, 13, 45, 30)],
      },
      { cfg: { type: 'reciprocal', label: '1/x' }, values: [-100, -0.5, 0.25, 1, 500] },
      {
        cfg: { type: 'power', label: 'pow0.5', exponent: 0.5 },
        values: [-100, -4, 0, 2.25, 100],
      },
      {
        cfg: { type: 'power', label: 'pow2', exponent: 2 },
        values: [-25, -1, 0, 3.5, 40],
      },
    ];

    for (const { cfg, values } of cases) {
      for (const v of values) {
        const s = forwardScale(v, cfg);
        expect(Number.isFinite(s)).toBe(true);
        const back = inverseScale(s, cfg);
        expect(back).toBeCloseTo(v, 9);
      }
    }
  });

  it('enforces strict monotonicity on negative log10 and symlog scales', () => {
    const negLog: AxisScaleConfig = { type: 'log10', label: 'neg', logNegative: true };
    expect(forwardScale(-1000, negLog)).toBeLessThan(forwardScale(-100, negLog));
    expect(forwardScale(-100, negLog)).toBeLessThan(forwardScale(-1, negLog));
    expect(inverseScale(forwardScale(-1000, negLog), negLog)).toBeCloseTo(-1000, 10);

    const symlog: AxisScaleConfig = { type: 'symlog', label: 'sym', linthresh: 1, linscale: 1 };
    const pts = [-1000, -10, -1, -0.2, 0, 0.2, 1, 10, 1000];
    for (let i = 1; i < pts.length; i++) {
      expect(forwardScale(pts[i - 1]!, symlog)).toBeLessThan(forwardScale(pts[i]!, symlog));
    }
  });

  it('guards invalid domains cleanly without throwing or producing wrong signs', () => {
    expect(Number.isNaN(forwardScale(0, { type: 'log10', label: 'x' }))).toBe(true);
    expect(Number.isNaN(forwardScale(-5, { type: 'log10', label: 'x' }))).toBe(true);
    expect(Number.isNaN(forwardScale(5, { type: 'log10', label: 'x', logNegative: true }))).toBe(
      true,
    );
    expect(Number.isNaN(forwardScale(0, { type: 'reciprocal', label: 'x' }))).toBe(true);
    expect(Number.isNaN(inverseScale(0, { type: 'reciprocal', label: 'x' }))).toBe(true);
    expect(Number.isNaN(forwardScale(0, { type: 'power', label: 'x', exponent: -1 }))).toBe(true);
    expect(Number.isNaN(forwardScale(5, { type: 'power', label: 'x', exponent: 0 }))).toBe(true);
  });

  it('parses scientific inputs, UTC ISO-8601, WPD date formats, and rejects rollover dates', () => {
    const lin: AxisScaleConfig = { type: 'linear', label: 'x' };
    const logPos: AxisScaleConfig = { type: 'log10', label: 'x', logNegative: false };
    const logAuto: AxisScaleConfig = { type: 'log10', label: 'x' };
    const dateCfg: AxisScaleConfig = { type: 'date', label: 't' };

    expect(parseAxisInput('10^3', lin)).toBeCloseTo(1000, 12);
    expect(parseAxisInput('2.5×10^-4', lin)).toBeCloseTo(2.5e-4, 12);
    expect(parseAxisInput('\u221242.5', lin)).toBeCloseTo(-42.5, 12);
    expect(parseAxisInput('12abc', lin)).toBeNull();
    expect(parseAxisInput('0', logAuto)).toBeNull();
    expect(parseAxisInput('-10', logPos)).toBeNull();
    expect(parseAxisInput('-100', logAuto)).toBe(-100);

    // Date formats
    expect(parseAxisInput('2024-03-15', dateCfg)).toBe(Date.UTC(2024, 2, 15));
    expect(parseAxisInput('2024/03/15 14:30:45', dateCfg)).toBe(
      Date.UTC(2024, 2, 15, 14, 30, 45),
    );
    expect(parseAxisInput('2024-03-15T14:30:45.250Z', dateCfg)).toBe(
      Date.UTC(2024, 2, 15, 14, 30, 45, 250),
    );
    expect(parseAxisInput('2024/02/30', dateCfg)).toBeNull(); // calendar rollover rejected
    expect(formatAxisValue(Date.UTC(2024, 2, 15, 14, 30, 45), dateCfg)).toBe(
      '2024-03-15 14:30:45',
    );
  });
});

/* ============================================================================
 * 2. 8-DOF Normalized DLT + Jacobi SVD + LM Homography (`homography.ts`)
 * ============================================================================ */

describe('8-DOF Planar Homography (Normalized DLT + Jacobi SVD + LM)', () => {
  // Ground-truth projective transform from data space [0,10]x[0,5] -> skewed camera pixels
  const H_dataToPx: Matrix3x3 = [
    52.0, -4.5, 120.0,
    3.2, -74.0, 520.0,
    0.018, -0.014, 1.0,
  ];

  const dataGrid = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
    { x: 5, y: 2.5 },
    { x: 2.5, y: 4.0 },
  ];

  const exactPixels: PixelPoint[] = dataGrid.map((d) => {
    const p = applyHomography(H_dataToPx, d.x, d.y)!;
    return { px: p.x, py: p.y };
  });

  it('recovers synthetic 4-point perspective homography to < 1e-6 precision', () => {
    const solved = solveHomography(exactPixels.slice(0, 4), dataGrid.slice(0, 4));
    expect(solved).not.toBeNull();
    expect(solved!.rmsPixelError).toBeLessThan(1e-9);

    // Test on unseen interior & corner points
    const testData = [
      { x: 3.14159, y: 2.71828 },
      { x: 7.5, y: 1.25 },
      { x: 0.1, y: 4.9 },
      { x: 9.8, y: 0.2 },
    ];
    for (const d of testData) {
      const truePx = applyHomography(H_dataToPx, d.x, d.y)!;
      const recoveredData = applyHomography(solved!.H, truePx.x, truePx.y)!;
      expect(Math.abs(recoveredData.x - d.x)).toBeLessThan(1e-6);
      expect(Math.abs(recoveredData.y - d.y)).toBeLessThan(1e-6);

      const recoveredPx = applyHomography(solved!.Hinv, d.x, d.y)!;
      expect(Math.abs(recoveredPx.x - truePx.x)).toBeLessThan(1e-6);
      expect(Math.abs(recoveredPx.y - truePx.y)).toBeLessThan(1e-6);
    }
  });

  it('refines 6-point noisy projective correspondences via damped LM accurately', () => {
    // Deterministic sub-pixel noise (~0.3 px) on 6 calibration pins
    const noise: Array<[number, number]> = [
      [0.25, -0.18],
      [-0.22, 0.15],
      [0.19, 0.27],
      [-0.28, -0.14],
      [0.12, -0.24],
      [-0.16, 0.21],
    ];
    const noisyPixels = exactPixels.map((p, i) => ({
      px: p.px + noise[i]![0],
      py: p.py + noise[i]![1],
    }));

    const solved = solveHomography(noisyPixels, dataGrid);
    expect(solved).not.toBeNull();
    // RMS pixel error should be bounded by injected noise magnitude (~0.25 px)
    expect(solved!.rmsPixelError).toBeLessThan(0.35);

    // Interior ground-truth point should stay very close to true coordinates (< 0.02 data units)
    const testTrue = { x: 6.0, y: 3.0 };
    const truePx = applyHomography(H_dataToPx, testTrue.x, testTrue.y)!;
    const est = applyHomography(solved!.H, truePx.x, truePx.y)!;
    expect(Math.abs(est.x - testTrue.x)).toBeLessThan(0.02);
    expect(Math.abs(est.y - testTrue.y)).toBeLessThan(0.02);
  });

  it('stays numerically exact across extreme unit ratios (UTC epoch ms vs 1e-9 scale)', () => {
    const t0 = Date.UTC(2025, 0, 1);
    const dst = [
      { x: t0, y: 1e-9 },
      { x: t0 + 86_400_000 * 30, y: 1e-9 },
      { x: t0 + 86_400_000 * 30, y: 9e-9 },
      { x: t0, y: 9e-9 },
    ];
    const src: PixelPoint[] = [
      { px: 100, py: 500 },
      { px: 680, py: 485 },
      { px: 640, py: 110 },
      { px: 130, py: 120 },
    ];
    const solved = solveHomography(src, dst);
    expect(solved).not.toBeNull();
    expect(solved!.rmsPixelError).toBeLessThan(1e-7);

    const check = applyHomography(solved!.H, 640, 110)!;
    expect(Math.abs(check.x - (t0 + 86_400_000 * 30))).toBeLessThan(1e-2);
    expect(Math.abs(check.y - 9e-9)).toBeLessThan(1e-16);
  });

  it('rejects collinear / degenerate 4-point sets cleanly', () => {
    const collinearSrc: PixelPoint[] = [
      { px: 0, py: 0 },
      { px: 100, py: 100 },
      { px: 200, py: 200 },
      { px: 300, py: 300 },
    ];
    expect(solveHomography(collinearSrc, dataGrid.slice(0, 4))).toBeNull();
  });
});

/* ============================================================================
 * 3. XY Calibration: Affine, Homography, Broken Axes, Dual-Y, Neg Log10
 * ============================================================================ */

describe('XY calibration, broken axes, Dual-Y, and negative log10 regression', () => {
  it('achieves < 1e-6 precision on tilted affine XY and enforces noRotation mode', () => {
    // Tilted 6-DOF affine axes (rotated ~5 deg with slight shear)
    const tilted = solveAxisSystem(
      makeBaseAxis({
        plotType: 'xy',
        calibrationModel: 'affine',
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 500, valX: 0 },
          { id: 'x2', role: 'x2', px: 598, py: 456, valX: 100 },
          { id: 'y1', role: 'y1', px: 100, py: 500, valY: 0 },
          { id: 'y2', role: 'y2', px: 144, py: 102, valY: 50 },
        ],
      }),
    );
    expect(tilted.quality.isValid).toBe(true);
    expect(tilted.quality.rmsPixelError!).toBeLessThan(1e-9);

    // Midpoint (50, 25) should map to exact affine combination of axis vectors
    const midPx = dataToPixel(tilted, 50, 25)!;
    expect(midPx.px).toBeCloseTo(100 + 0.5 * 498 + 0.5 * 44, 6);
    expect(midPx.py).toBeCloseTo(500 + 0.5 * -44 + 0.5 * -398, 6);
    const back = pixelToData(tilted, midPx.px, midPx.py)!;
    expect(Math.abs(back.x - 50)).toBeLessThan(1e-6);
    expect(Math.abs(back.y - 25)).toBeLessThan(1e-6);

    // noRotation mode snaps axes strictly horizontal/vertical
    const ortho = solveAxisSystem({ ...tilted, noRotation: true });
    expect(ortho.quality.isValid).toBe(true);
    const pA = pixelToData(ortho, 349, 500)!;
    const pB = pixelToData(ortho, 349, 200)!;
    expect(Math.abs(pA.x - pB.x)).toBeLessThan(1e-12); // X independent of py!
  });

  it('handles piecewise broken XY axes with exact forward and inverse round-trips', () => {
    const brokenAxis = solveAxisSystem(
      makeBaseAxis({
        plotType: 'xy',
        calibrationModel: 'affine',
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 400, valX: 0 },
          { id: 'x2', role: 'x2', px: 200, py: 400, valX: 10 },
          { id: 'y1', role: 'y1', px: 100, py: 400, valY: 0 },
          { id: 'y2', role: 'y2', px: 100, py: 100, valY: 100 },
        ],
        breaks: {
          x: [
            {
              id: 'bx1',
              p1: { px: 240, py: 400 },
              p2: { px: 340, py: 400 },
              v1: 100,
              v2: 110,
            },
          ],
          y: [],
        },
      }),
    );

    expect(brokenAxis.quality.isValid).toBe(true);

    // Point in base segment: px = 150 -> x = 5
    const baseCoord = pixelToData(brokenAxis, 150, 250)!;
    expect(baseCoord.x).toBeCloseTo(5, 8);
    expect(baseCoord.y).toBeCloseTo(50, 8);
    const baseInv = dataToPixel(brokenAxis, baseCoord.x, baseCoord.y)!;
    expect(baseInv.px).toBeCloseTo(150, 8);
    expect(baseInv.py).toBeCloseTo(250, 8);

    // Point in broken segment: px = 290 -> x = 105
    const breakCoord = pixelToData(brokenAxis, 290, 250)!;
    expect(breakCoord.x).toBeCloseTo(105, 8);
    expect(breakCoord.y).toBeCloseTo(50, 8);
    const breakInv = dataToPixel(brokenAxis, breakCoord.x, breakCoord.y)!;
    expect(breakInv.px).toBeCloseTo(290, 8);
    expect(breakInv.py).toBeCloseTo(250, 8);

    // Bounds include break endpoints
    const bounds = getAxisBounds(brokenAxis)!;
    expect(bounds.xMin).toBe(0);
    expect(bounds.xMax).toBe(110);
  });

  it('resolves Dual-Y sharedXAxisId inheritance cleanly', () => {
    const primary = solveAxisSystem(
      makeBaseAxis({
        id: 'primary-xy',
        plotType: 'xy',
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 400, valX: 0 },
          { id: 'x2', role: 'x2', px: 500, py: 400, valX: 20 },
          { id: 'y1', role: 'y1', px: 100, py: 400, valY: 0 },
          { id: 'y2', role: 'y2', px: 100, py: 100, valY: 10 },
        ],
      }),
    );
    const secondary = solveAxisSystem(
      makeBaseAxis({
        id: 'secondary-y',
        plotType: 'xy',
        sharedXAxisId: 'primary-xy',
        pins: [
          { id: 'y1', role: 'y1', px: 500, py: 400, valY: -50 },
          { id: 'y2', role: 'y2', px: 500, py: 100, valY: 150 },
        ],
      }),
      [primary],
    );

    expect(secondary.quality.isValid).toBe(true);
    const c = pixelToData(secondary, 300, 250, [primary, secondary])!;
    expect(c.x).toBeCloseTo(10, 8); // inherited X!
    expect(c.y).toBeCloseTo(50, 8); // secondary Y!

    const inv = dataToPixel(secondary, 10, 50, undefined, [primary, secondary])!;
    expect(inv.px).toBeCloseTo(300, 8);
    expect(inv.py).toBeCloseTo(250, 8);
  });

  it('[WPD Regression #5] preserves negative signs on negative log10 axes & getAxisBounds', () => {
    // Deliberately omit logNegative to verify automatic sign detection as well
    const negLogAxis = solveAxisSystem(
      makeBaseAxis({
        plotType: 'xy',
        xScale: { type: 'log10', label: 'X' },
        yScale: { type: 'log10', label: 'Y' },
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 400, valX: -1000 },
          { id: 'x2', role: 'x2', px: 400, py: 400, valX: -1 },
          { id: 'y1', role: 'y1', px: 100, py: 400, valY: -100 },
          { id: 'y2', role: 'y2', px: 100, py: 100, valY: -0.1 },
        ],
      }),
    );

    expect(negLogAxis.quality.isValid).toBe(true);
    expect(negLogAxis.xScale.logNegative).toBe(true);
    expect(negLogAxis.yScale.logNegative).toBe(true);

    // WPD bug dropped minus signs and returned +1..+1000; ours MUST preserve negative bounds!
    const bounds = getAxisBounds(negLogAxis)!;
    expect(bounds.xMin).toBe(-1000);
    expect(bounds.xMax).toBe(-1);
    expect(bounds.yMin).toBe(-100);
    expect(bounds.yMax).toBe(-0.1);

    // Midpoint in log10 space between -1000 (-3) and -1 (0) is -10^1.5 = -31.6227766...
    // At 1/3 along X (px = 200): -100; at 2/3 along Y (py = 200): -1
    const pt = pixelToData(negLogAxis, 200, 200)!;
    expect(pt.x).toBeCloseTo(-100, 8);
    expect(pt.y).toBeCloseTo(-1, 8);

    const inv = dataToPixel(negLogAxis, -100, -1)!;
    expect(inv.px).toBeCloseTo(200, 8);
    expect(inv.py).toBeCloseTo(200, 8);
  });
});

/* ============================================================================
 * 4. WPD Regression #2: Non-Equilateral Ternary Triangle (Vertex C Honored!)
 * ============================================================================ */

describe('[WPD Regression #2] Ternary 3-vertex affine barycentric calibration', () => {
  // Strongly non-equilateral & sheared triangle (height squeezed + top shifted far right)
  const stretchedTernary = solveAxisSystem(
    makeBaseAxis({
      plotType: 'ternary',
      ternaryOrientation: 'ccw',
      ternaryRangeSum: 100,
      pins: [
        { id: 'a', role: 'ternaryA', px: 100, py: 500 },
        { id: 'b', role: 'ternaryB', px: 500, py: 500 },
        { id: 'c', role: 'ternaryC', px: 430, py: 210 },
      ],
    }),
  );

  it('honors vertex C exactly on non-equilateral sheared triangles', () => {
    expect(stretchedTernary.quality.isValid).toBe(true);

    // Vertex C itself MUST decode to (0, 0, 100) — WPD's equilateral formula gives huge error here!
    const atC = pixelToData(stretchedTernary, 430, 210)!;
    expect(atC.x).toBeCloseTo(0, 8);
    expect(atC.y).toBeCloseTo(0, 8);
    expect(atC.z!).toBeCloseTo(100, 8);

    // Arbitrary interior barycentric combination: A=25%, B=45%, C=30%
    const targetPx = 0.25 * 100 + 0.45 * 500 + 0.3 * 430;
    const targetPy = 0.25 * 500 + 0.45 * 500 + 0.3 * 210;
    const decoded = pixelToData(stretchedTernary, targetPx, targetPy)!;
    expect(decoded.x).toBeCloseTo(25, 8);
    expect(decoded.y).toBeCloseTo(45, 8);
    expect(decoded.z!).toBeCloseTo(30, 8);
    expect(decoded.warning).toBeUndefined();

    // Exact inverse both with and without explicit z
    const invFull = dataToPixel(stretchedTernary, 25, 45, 30)!;
    const invInferZ = dataToPixel(stretchedTernary, 25, 45)!;
    expect(invFull.px).toBeCloseTo(targetPx, 8);
    expect(invFull.py).toBeCloseTo(targetPy, 8);
    expect(invInferZ.px).toBeCloseTo(targetPx, 8);
    expect(invInferZ.py).toBeCloseTo(targetPy, 8);
  });

  it('flags out-of-simplex points and supports cw orientation + rangeSum = 1', () => {
    const outside = pixelToData(stretchedTernary, 50, 50)!;
    expect(outside.warning).toBeDefined();

    const cwUnit = solveAxisSystem({
      ...stretchedTernary,
      ternaryOrientation: 'cw',
      ternaryRangeSum: 1,
    });
    const pt = pixelToData(cwUnit, 320, 380)!;
    expect(pt.x + pt.y + pt.z!).toBeCloseTo(1, 10);
    const inv = dataToPixel(cwUnit, pt.x, pt.y, pt.z ?? undefined)!;
    expect(inv.px).toBeCloseTo(320, 8);
    expect(inv.py).toBeCloseTo(380, 8);
  });
});

/* ============================================================================
 * 5. WPD Regression #3: Polar theta2 & R1 == R2
 * ============================================================================ */

describe('[WPD Regression #3] Polar theta2 angular calibration & R1 == R2 guard', () => {
  it('calibrates cleanly without NaN when R1 == R2 (both pins on outer perimeter)', () => {
    const sameRadiusPolar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'polar',
        polarDirection: 'ccw',
        polarAngleUnit: 'deg',
        polarRadialScale: 'linear',
        pins: [
          { id: 'o', role: 'polarOrigin', px: 300, py: 300 },
          { id: 'p1', role: 'polarP1', px: 500, py: 300, valX: 10, valY: 0 },
          { id: 'p2', role: 'polarP2', px: 300, py: 100, valX: 10, valY: 90 },
        ],
      }),
    );

    expect(sameRadiusPolar.quality.isValid).toBe(true);

    // Halfway along 45 deg ray: r = 5, theta = 45
    const testPx = 300 + 100 * Math.cos(Math.PI / 4);
    const testPy = 300 - 100 * Math.sin(Math.PI / 4);
    const coord = pixelToData(sameRadiusPolar, testPx, testPy)!;
    expect(coord.x).toBeCloseTo(5, 8);
    expect(coord.y).toBeCloseTo(45, 8);

    const inv = dataToPixel(sameRadiusPolar, 5, 45)!;
    expect(inv.px).toBeCloseTo(testPx, 8);
    expect(inv.py).toBeCloseTo(testPy, 8);
  });

  it('honors theta2 for custom angular sector scaling (0..180 deg across 90 deg pixels)', () => {
    const sectorPolar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'polar',
        polarDirection: 'ccw',
        polarAngleUnit: 'deg',
        polarRadialScale: 'linear',
        pins: [
          { id: 'o', role: 'polarOrigin', px: 300, py: 300 },
          { id: 'p1', role: 'polarP1', px: 400, py: 300, valX: 5, valY: 0 },
          { id: 'p2', role: 'polarP2', px: 300, py: 100, valX: 10, valY: 180 },
        ],
      }),
    );

    expect(sectorPolar.quality.isValid).toBe(true);
    // At 45 deg pixel azimuth, angular scale = 2 => theta = 90 deg!
    const px = 300 + 150 * Math.cos(Math.PI / 4);
    const py = 300 - 150 * Math.sin(Math.PI / 4);
    const coord = pixelToData(sectorPolar, px, py)!;
    expect(coord.x).toBeCloseTo(7.5, 8);
    expect(coord.y).toBeCloseTo(90, 8);

    // At P2 itself, theta must equal exact theta2 = 180 deg
    const atP2 = pixelToData(sectorPolar, 300, 100)!;
    expect(atP2.x).toBeCloseTo(10, 8);
    expect(atP2.y).toBeCloseTo(180, 8);

    const inv = dataToPixel(sectorPolar, 7.5, 90)!;
    expect(inv.px).toBeCloseTo(px, 8);
    expect(inv.py).toBeCloseTo(py, 8);
  });
});

/* ============================================================================
 * 6. WPD Regression #4: ALL 10 Plot Types pixelToData <-> dataToPixel Round-Trip
 * ============================================================================ */

describe('[WPD Regression #4] All 10 plot types exact pixelToData <-> dataToPixel round-trips', () => {
  const startTime = Date.UTC(2025, 0, 1, 0, 0, 0);

  // Build exact synthetic circular chart recorder geometry
  const ccCenter = { px: 400, py: 400 };
  const penPivot = { px: 700, py: 400 }; // D = 300, psiPen = 0
  const pivotDist = Math.hypot(penPivot.px - ccCenter.px, penPivot.py - ccCenter.py);
  const penRadius = 280;
  const pointOnInitialPenArc = (rPx: number): PixelPoint => {
    const cosG = (pivotDist * pivotDist + rPx * rPx - penRadius * penRadius) / (2 * pivotDist * rPx);
    const gamma = Math.acos(cosG);
    // penSide = -1 (upward arc in canvas)
    return {
      px: ccCenter.px + rPx * Math.cos(-gamma),
      py: ccCenter.py + rPx * Math.sin(-gamma),
    };
  };
  const pen0 = pointOnInitialPenArc(60);
  const pen1 = pointOnInitialPenArc(150);
  const pen2 = pointOnInitialPenArc(240);
  const rim1: PixelPoint = { px: 400, py: 400 - 240 };
  const rim2: PixelPoint = { px: 400 - 240, py: 400 };

  const allTenAxes: Array<{
    name: string;
    axis: AxisSystem;
    samplePixels: PixelPoint[];
  }> = [
    {
      name: '1. xy (homography)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'xy',
          calibrationModel: 'homography',
          pins: [
            { id: 'c0', role: 'corner', px: 110, py: 490, valX: 0, valY: 0 },
            { id: 'c1', role: 'corner', px: 620, py: 470, valX: 100, valY: 0 },
            { id: 'c2', role: 'corner', px: 590, py: 105, valX: 100, valY: 50 },
            { id: 'c3', role: 'corner', px: 135, py: 120, valX: 0, valY: 50 },
          ],
        }),
      ),
      samplePixels: [
        { px: 350, py: 300 },
        { px: 220, py: 180 },
        { px: 510, py: 410 },
      ],
    },
    {
      name: '2. bar (vertical, rotated, log10)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'bar',
          barOrientation: 'vertical',
          barRotated: true,
          yScale: { type: 'log10', label: 'Intensity' },
          pins: [
            { id: 'b0', role: 'barBase', px: 100, py: 450, valY: 1 },
            { id: 'b1', role: 'barTop', px: 120, py: 150, valY: 1000 },
          ],
        }),
      ),
      samplePixels: [
        { px: 250, py: 350 },
        { px: 420, py: 210 },
      ],
    },
    {
      name: '3. polar (CW, log10 radial, radians)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'polar',
          polarDirection: 'cw',
          polarAngleUnit: 'rad',
          polarRadialScale: 'log10',
          pins: [
            { id: 'o', role: 'polarOrigin', px: 320, py: 280 },
            { id: 'p1', role: 'polarP1', px: 320, py: 180, valX: 1, valY: 0 },
            { id: 'p2', role: 'polarP2', px: 520, py: 280, valX: 100, valY: Math.PI / 2 },
          ],
        }),
      ),
      samplePixels: [
        { px: 430, py: 210 },
        { px: 250, py: 370 },
      ],
    },
    {
      name: '4. ternary (non-equilateral)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'ternary',
          ternaryOrientation: 'ccw',
          ternaryRangeSum: 1,
          pins: [
            { id: 'a', role: 'ternaryA', px: 80, py: 480 },
            { id: 'b', role: 'ternaryB', px: 520, py: 460 },
            { id: 'c', role: 'ternaryC', px: 340, py: 140 },
          ],
        }),
      ),
      samplePixels: [
        { px: 290, py: 340 },
        { px: 400, py: 390 },
      ],
    },
    {
      name: '5. map (bottom-left origin)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'map',
          mapScaleLength: 50,
          mapUnit: 'km',
          mapOriginLocation: 'bottom-left',
          imageHeightPx: 600,
          pins: [
            { id: 'm1', role: 'mapA', px: 50, py: 550 },
            { id: 'm2', role: 'mapB', px: 250, py: 550 },
          ],
        }),
      ),
      samplePixels: [
        { px: 123.5, py: 412.25 },
        { px: 480, py: 90 },
      ],
    },
    {
      name: '6. image',
      axis: solveAxisSystem(makeBaseAxis({ plotType: 'image', imageHeightPx: 800 })),
      samplePixels: [
        { px: 123.45, py: 678.9 },
        { px: 0, py: 0 },
      ],
    },
    {
      name: '7. pie (tilted elliptical donut, CW)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'pie',
          pieDirection: 'cw',
          pieEllipse: { ratio: 0.65, tiltRad: 0.35, innerFraction: 0.3 },
          pins: [
            { id: 'pc', role: 'pieCenter', px: 350, py: 300 },
            { id: 'ps', role: 'pieStart', px: 350, py: 170 },
          ],
        }),
      ),
      samplePixels: [
        { px: 470, py: 260 },
        { px: 280, py: 390 },
      ],
    },
    {
      name: '8. radar (6-spoke with per-spoke ranges, points on spokes)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'radar',
          radarSpokes: 6,
          radarDirection: 'cw',
          radarMin: 0,
          radarMax: 100,
          radarSpokeRanges: [
            { label: 'S1', min: 0, max: 100 },
            { label: 'S2', min: 10, max: 50 },
            { label: 'S3', min: -20, max: 20 },
            { label: 'S4', min: 0, max: 10 },
            { label: 'S5', min: 0, max: 500 },
            { label: 'S6', min: 0, max: 1 },
          ],
          pins: [
            { id: 'rc', role: 'radarCenter', px: 300, py: 300 },
            { id: 'rt', role: 'radarTip', px: 300, py: 100 },
          ],
        }),
      ),
      // Pick points directly on spokes 1, 2, 4 at fractional radii 0.6, 0.75, 0.4
      samplePixels: [
        { px: 300, py: 300 - 120 },
        {
          px: 300 + 150 * Math.cos(-Math.PI / 2 + Math.PI / 3),
          py: 300 + 150 * Math.sin(-Math.PI / 2 + Math.PI / 3),
        },
        { px: 300, py: 300 + 80 },
      ],
    },
    {
      name: '9. circular-chart (curved pen arm recorder, CW)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'circular-chart',
          circularChart: {
            startTimeMs: startTime,
            rotationDurationMs: 86_400_000,
            rotationDirection: 'cw',
            rMin: 0,
            rMax: 100,
          },
          pins: [
            { id: 'cp0', role: 'circularPen0', px: pen0.px, py: pen0.py, valY: 0 },
            { id: 'cp1', role: 'circularPen1', px: pen1.px, py: pen1.py, valY: 50 },
            { id: 'cp2', role: 'circularPen2', px: pen2.px, py: pen2.py, valY: 100 },
            { id: 'cr1', role: 'circularRim1', px: rim1.px, py: rim1.py },
            { id: 'cr2', role: 'circularRim2', px: rim2.px, py: rim2.py },
          ],
        }),
      ),
      samplePixels: [
        pen1,
        // Rotated point inside pen reach: r = 180, arbitrary azimuth
        { px: 400 - 130, py: 400 + 125 },
        { px: 400 + 95, py: 400 + 145 },
      ],
    },
    {
      name: '10. heatmap (XY affine spatial delegation)',
      axis: solveAxisSystem(
        makeBaseAxis({
          plotType: 'heatmap',
          pins: [
            { id: 'x1', role: 'x1', px: 80, py: 480, valX: 30 },
            { id: 'x2', role: 'x2', px: 580, py: 480, valX: 40 },
            { id: 'y1', role: 'y1', px: 80, py: 480, valY: 4.2 },
            { id: 'y2', role: 'y2', px: 80, py: 80, valY: 95.0 },
          ],
        }),
      ),
      samplePixels: [
        { px: 330, py: 280 },
        { px: 195, py: 140 },
      ],
    },
  ];

  for (const entry of allTenAxes) {
    it(`round-trips ${entry.name} to < 1e-6 px`, () => {
      expect(entry.axis.quality.isValid).toBe(true);
      for (const p of entry.samplePixels) {
        const data = pixelToData(entry.axis, p.px, p.py);
        expect(data).not.toBeNull();
        expect(Number.isFinite(data!.x)).toBe(true);
        expect(Number.isFinite(data!.y)).toBe(true);

        const back = dataToPixel(
          entry.axis,
          data!.x,
          data!.y,
          data!.z ?? undefined,
        );
        expect(back).not.toBeNull();
        expect(Math.hypot(back!.px - p.px, back!.py - p.py)).toBeLessThan(1e-6);
      }
    });
  }

  it('verifies circular-chart pen arc maps exactly to startTimeMs and clamps out-of-reach points safely', () => {
    const ccAxis = allTenAxes[8]!.axis;
    const atPen1 = pixelToData(ccAxis, pen1.px, pen1.py)!;
    expect(Math.abs(atPen1.x - startTime)).toBeLessThan(1e-3);
    expect(atPen1.y).toBeCloseTo(50, 6);

    // Point very close to center (outside pen arm reach |D - rPen| = 20) must NOT return NaN
    const unreachable = pixelToData(ccAxis, 405, 400)!;
    expect(Number.isFinite(unreachable.x)).toBe(true);
    expect(Number.isFinite(unreachable.y)).toBe(true);
    expect(unreachable.warning).toBeDefined();
  });

  it('emits non-zero baseline audit warning for truncated linear bar charts', () => {
    const truncatedBar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'bar',
        barOrientation: 'vertical',
        pins: [
          { id: 'b0', role: 'barBase', px: 100, py: 400, valY: 50 },
          { id: 'b1', role: 'barTop', px: 100, py: 100, valY: 100 },
        ],
      }),
    );
    expect(truncatedBar.quality.isValid).toBe(true);
    expect(
      truncatedBar.quality.warnings.some((w) => w.toLowerCase().includes('baseline')),
    ).toBe(true);
  });
});

/* ============================================================================
 * 7. WPD Regression #6: Unsigned Shoelace Area & All 5 Measurements
 * ============================================================================ */

describe('[WPD Regression #6] Geometric measurements & strictly positive unsigned area', () => {
  const mapAxis = solveAxisSystem(
    makeBaseAxis({
      plotType: 'map',
      mapScaleLength: 10, // 100 px = 10 mm -> 0.1 mm/px
      mapUnit: 'mm',
      pins: [
        { id: 'm1', role: 'mapA', px: 0, py: 0 },
        { id: 'm2', role: 'mapB', px: 100, py: 0 },
      ],
    }),
  );

  it('returns identical strictly POSITIVE area for both CW and CCW polygon windings', () => {
    const cwSquare: PixelPoint[] = [
      { px: 0, py: 0 },
      { px: 100, py: 0 },
      { px: 100, py: 50 },
      { px: 0, py: 50 },
    ];
    const ccwSquare = [...cwSquare].reverse();

    const mCw = computeMeasurement(
      { id: 'a1', axisSystemId: mapAxis.id, kind: 'area', label: 'CW', vertices: cwSquare, unit: '' },
      mapAxis,
    );
    const mCcw = computeMeasurement(
      { id: 'a2', axisSystemId: mapAxis.id, kind: 'area', label: 'CCW', vertices: ccwSquare, unit: '' },
      mapAxis,
    );

    expect(mCw.pixelValue).toBeCloseTo(5000, 9);
    expect(mCcw.pixelValue).toBeCloseTo(5000, 9);
    expect(mCw.pixelValue).toBeGreaterThan(0);
    expect(mCcw.pixelValue).toBeGreaterThan(0);
    expect(mCw.calibratedValue).toBeCloseTo(50, 9); // 10mm * 5mm = 50 mm^2
    expect(mCcw.calibratedValue).toBeCloseTo(50, 9);
    expect(mCw.perimeterPx).toBeCloseTo(300, 9);
    expect(mCw.calibratedPerimeter).toBeCloseTo(30, 9);
  });

  it('computes distance, polyline, 3-point angle, and 2-pt/3-pt circle accurately', () => {
    const dist = computeMeasurement(
      {
        id: 'd1',
        axisSystemId: mapAxis.id,
        kind: 'distance',
        label: 'D',
        vertices: [{ px: 0, py: 0 }, { px: 30, py: 40 }],
        unit: '',
      },
      mapAxis,
    );
    expect(dist.pixelValue).toBeCloseTo(50, 9);
    expect(dist.calibratedValue).toBeCloseTo(5, 9);

    const poly = computeMeasurement(
      {
        id: 'p1',
        axisSystemId: mapAxis.id,
        kind: 'polyline',
        label: 'P',
        vertices: [{ px: 0, py: 0 }, { px: 30, py: 40 }, { px: 130, py: 40 }],
        unit: '',
      },
      mapAxis,
    );
    expect(poly.pixelValue).toBeCloseTo(150, 9);
    expect(poly.calibratedValue).toBeCloseTo(15, 9);

    const angle = computeMeasurement(
      {
        id: 'ang1',
        axisSystemId: mapAxis.id,
        kind: 'angle',
        label: '90',
        vertices: [{ px: 100, py: 0 }, { px: 0, py: 0 }, { px: 0, py: 100 }],
        unit: '',
      },
      mapAxis,
    );
    expect(angle.pixelValue).toBeCloseTo(90, 9);
    expect(angle.calibratedValue).toBeCloseTo(90, 9);
    expect(angle.unit).toBe('deg');

    // 3-point circle of radius 50 px centered at (50, 50)
    const circle = computeMeasurement(
      {
        id: 'c1',
        axisSystemId: mapAxis.id,
        kind: 'circle',
        label: 'C',
        vertices: [{ px: 100, py: 50 }, { px: 50, py: 100 }, { px: 0, py: 50 }],
        unit: '',
      },
      mapAxis,
    );
    expect(circle.pixelValue).toBeCloseTo(Math.PI * 2500, 6);
    expect(circle.perimeterPx).toBeCloseTo(2 * Math.PI * 50, 6);
    expect(circle.calibratedValue).toBeCloseTo(Math.PI * 25, 6);
    expect(circle.calibratedPerimeter).toBeCloseTo(2 * Math.PI * 5, 6);
  });
});

/* ============================================================================
 * 8. Warped Grid Overlays, Dataset Recalibration & Diagnostics
 * ============================================================================ */

describe('Grid overlays, dataset recalibration, and quality diagnostics', () => {
  it('generates warped coordinate grids for homography XY, polar, ternary, and radar', () => {
    const homXY = solveAxisSystem(
      makeBaseAxis({
        plotType: 'xy',
        calibrationModel: 'homography',
        pins: [
          { id: 'c0', role: 'corner', px: 100, py: 500, valX: 0, valY: 0 },
          { id: 'c1', role: 'corner', px: 600, py: 480, valX: 10, valY: 0 },
          { id: 'c2', role: 'corner', px: 560, py: 100, valX: 10, valY: 10 },
          { id: 'c3', role: 'corner', px: 140, py: 110, valX: 0, valY: 10 },
        ],
      }),
    );

    const gridXY = generateGridOverlay(homXY, 800, 600);
    expect(gridXY.length).toBeGreaterThan(8);
    expect(gridXY.some((g) => g.axis === 'x' && g.kind === 'major')).toBe(true);
    expect(gridXY.some((g) => g.axis === 'y' && g.kind === 'major')).toBe(true);
    // Homography lines are sampled densely (>= 20 points) to show perspective curvature
    expect(gridXY[0]!.polyline.length).toBeGreaterThanOrEqual(20);

    // Perspective keystone diagnostic fires cleanly
    const qual = evaluateCalibrationQuality(homXY);
    expect(qual.isValid).toBe(true);
    expect(qual.perspectiveKeystone!).toBeGreaterThan(0.05);
    expect(qual.warnings.some((w) => w.toLowerCase().includes('keystone'))).toBe(true);

    const ternary = solveAxisSystem(
      makeBaseAxis({
        plotType: 'ternary',
        ternaryRangeSum: 100,
        pins: [
          { id: 'a', role: 'ternaryA', px: 100, py: 500 },
          { id: 'b', role: 'ternaryB', px: 500, py: 500 },
          { id: 'c', role: 'ternaryC', px: 350, py: 150 },
        ],
      }),
    );
    expect(generateGridOverlay(ternary, 800, 600).length).toBeGreaterThan(20);

    const polar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'polar',
        pins: [
          { id: 'o', role: 'polarOrigin', px: 300, py: 300 },
          { id: 'p1', role: 'polarP1', px: 500, py: 300, valX: 10, valY: 0 },
          { id: 'p2', role: 'polarP2', px: 300, py: 100, valX: 10, valY: 90 },
        ],
      }),
    );
    const polarGrid = generateGridOverlay(polar, 800, 600);
    expect(polarGrid.some((g) => g.axis === 'radial')).toBe(true);
    expect(polarGrid.some((g) => g.axis === 'angular')).toBe(true);
  });

  it('recalibrates digitized points, pixel-anchored error bars, and box plots immutably', () => {
    const axis = solveAxisSystem(
      makeBaseAxis({
        plotType: 'xy',
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 400, valX: 0 },
          { id: 'x2', role: 'x2', px: 500, py: 400, valX: 100 },
          { id: 'y1', role: 'y1', px: 100, py: 400, valY: 0 },
          { id: 'y2', role: 'y2', px: 100, py: 100, valY: 30 },
        ],
      }),
    );

    const original: Dataset = {
      id: 'ds-1',
      name: 'Series 1',
      axisSystemId: axis.id,
      color: '#0072B2',
      markerShape: 'circle',
      lineDash: 'solid',
      visible: true,
      uncertaintyType: 'sd',
      points: [
        {
          id: 'pt-1',
          px: 300,
          py: 250,
          x: 0,
          y: 0,
          z: 42, // e.g., preserved heatmap z
          errPx: { yTopPy: 200, yBottomPy: 280, xLeftPx: 280, xRightPx: 340 },
          boxPlot: {
            orientation: 'y',
            q1Px: { px: 300, py: 300 },
            medianPx: { px: 300, py: 250 },
            q3Px: { px: 300, py: 200 },
            whiskerLowPx: { px: 300, py: 350 },
            whiskerHighPx: { px: 300, py: 150 },
            q1: 0,
            median: 0,
            q3: 0,
          },
          origin: 'manual',
          excluded: false,
        },
      ],
    };

    const recalibrated = recalibrateDataset(original, axis);
    expect(recalibrated).not.toBe(original);
    expect(original.points[0]!.x).toBe(0); // original not mutated

    const pt = recalibrated.points[0]!;
    expect(pt.x).toBeCloseTo(50, 8);
    expect(pt.y).toBeCloseTo(15, 8);
    expect(pt.z).toBe(42); // preserved!
    expect(pt.yErrPlus).toBeCloseTo(5, 8); // py=200 -> y=20 (+5)
    expect(pt.yErrMinus).toBeCloseTo(3, 8); // py=280 -> y=12 (-3)
    expect(pt.xErrMinus).toBeCloseTo(5, 8); // px=280 -> x=45 (-5)
    expect(pt.xErrPlus).toBeCloseTo(10, 8); // px=340 -> x=60 (+10)
    expect(pt.boxPlot!.q1).toBeCloseTo(10, 8);
    expect(pt.boxPlot!.median).toBeCloseTo(15, 8);
    expect(pt.boxPlot!.q3).toBeCloseTo(20, 8);
    expect(pt.boxPlot!.whiskerLow).toBeCloseTo(5, 8);
    expect(pt.boxPlot!.whiskerHigh).toBeCloseTo(25, 8);

    // Exported contract object exposes all methods
    expect(typeof calibrationModule.solveAxisSystem).toBe('function');
    expect(typeof calibrationModule.recalibrateDataset).toBe('function');
  });

  it('covers horizontal bar, CCW pie/radar/circular-chart, signed polar sector, and heatmap colorbar warnings', () => {
    // Horizontal bar chart
    const hBar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'bar',
        barOrientation: 'horizontal',
        pins: [
          { id: 'b0', role: 'barBase', px: 100, py: 400, valX: 0 },
          { id: 'b1', role: 'barTop', px: 500, py: 400, valX: 200 },
        ],
      }),
    );
    expect(hBar.quality.isValid).toBe(true);
    const hb = pixelToData(hBar, 300, 220)!;
    expect(hb.x).toBeCloseTo(100, 8);
    expect(hb.y).toBeCloseTo(220, 8);
    const hbInv = dataToPixel(hBar, hb.x, hb.y)!;
    expect(hbInv.px).toBeCloseTo(300, 8);
    expect(hbInv.py).toBeCloseTo(220, 8);
    expect(generateGridOverlay(hBar, 600, 500).length).toBeGreaterThan(2);

    // Signed negative polar sector [-45 deg, +45 deg]
    const negSector = solveAxisSystem(
      makeBaseAxis({
        plotType: 'polar',
        polarDirection: 'ccw',
        polarAngleUnit: 'deg',
        pins: [
          { id: 'o', role: 'polarOrigin', px: 300, py: 300 },
          {
            id: 'p1',
            role: 'polarP1',
            px: 300 + 200 * Math.cos(Math.PI / 4),
            py: 300 - 200 * Math.sin(Math.PI / 4),
            valX: 10,
            valY: -45,
          },
          {
            id: 'p2',
            role: 'polarP2',
            px: 300 + 200 * Math.cos((3 * Math.PI) / 4),
            py: 300 - 200 * Math.sin((3 * Math.PI) / 4),
            valX: 10,
            valY: 45,
          },
        ],
      }),
    );
    const topMid = pixelToData(negSector, 300, 200)!; // 90 deg CCW -> midpoint 0 deg, r = 5
    expect(topMid.x).toBeCloseTo(5, 8);
    expect(topMid.y).toBeCloseTo(0, 8);
    const topInv = dataToPixel(negSector, 5, 0)!;
    expect(topInv.px).toBeCloseTo(300, 8);
    expect(topInv.py).toBeCloseTo(200, 8);

    // Pie CCW + inside donut hole warning
    const ccwPie = solveAxisSystem(
      makeBaseAxis({
        plotType: 'pie',
        pieDirection: 'ccw',
        pieEllipse: { ratio: 1, tiltRad: 0, innerFraction: 0.4 },
        pins: [
          { id: 'c', role: 'pieCenter', px: 200, py: 200 },
          { id: 's', role: 'pieStart', px: 300, py: 200 },
        ],
      }),
    );
    const pieTop = pixelToData(ccwPie, 200, 100)!; // 90 deg CCW from right
    expect(pieTop.x).toBeCloseTo(90, 8);
    expect(pieTop.z!).toBeCloseTo(25, 8);
    const holePt = pixelToData(ccwPie, 210, 200)!;
    expect(holePt.warning).toBeDefined();
    expect(generateGridOverlay(ccwPie, 400, 400).length).toBeGreaterThan(5);

    // Radar CCW + grid overlay
    const ccwRadar = solveAxisSystem(
      makeBaseAxis({
        plotType: 'radar',
        radarSpokes: 5,
        radarDirection: 'ccw',
        radarMin: 0,
        radarMax: 10,
        pins: [
          { id: 'c', role: 'radarCenter', px: 250, py: 250 },
          { id: 't', role: 'radarTip', px: 250, py: 100 },
        ],
      }),
    );
    expect(generateGridOverlay(ccwRadar, 500, 500).length).toBeGreaterThan(7);
    const rPt = dataToPixel(ccwRadar, 3, 7.5)!;
    const rBack = pixelToData(ccwRadar, rPt.px, rPt.py)!;
    expect(rBack.x).toBe(3);
    expect(rBack.y).toBeCloseTo(7.5, 8);

    // Heatmap with non-monotonic colorbar warning propagates to quality
    const hm = solveAxisSystem(
      makeBaseAxis({
        plotType: 'heatmap',
        pins: [
          { id: 'x1', role: 'x1', px: 50, py: 450, valX: 0 },
          { id: 'x2', role: 'x2', px: 450, py: 450, valX: 10 },
          { id: 'y1', role: 'y1', px: 50, py: 450, valY: 0 },
          { id: 'y2', role: 'y2', px: 50, py: 50, valY: 10 },
        ],
        colorbar: {
          id: 'cb1',
          start: { px: 480, py: 450 },
          end: { px: 480, py: 50 },
          swathWidthPx: 10,
          zMin: 0,
          zMax: 1,
          scale: 'linear',
          colorSpace: 'oklab',
          label: 'Intensity',
          maxDeltaE: 15,
          lutOklab: [],
          lutLab: [],
          lutRgb: [],
          isMonotonic: false,
          warnings: ['Rainbow self-collision near z=0.4'],
        },
      }),
    );
    expect(hm.quality.isValid).toBe(true);
    expect(hm.quality.warnings.some((w) => w.includes('non-monotonic'))).toBe(true);
    expect(hm.quality.warnings.some((w) => w.includes('Rainbow'))).toBe(true);
    expect(generateGridOverlay(hm, 500, 500).length).toBeGreaterThan(6);
  });
});
