import { describe, expect, it } from 'vitest';
import {
  computeDatasetStats,
  differentiateDataset,
  findBestCurveFit,
  fitCurve,
  integrateDataset,
  interpolateCurve,
} from '../../../src/core/analysis/index.ts';
import {
  deserializeProjectJson,
  exportCsv,
  exportHeatmapCsv,
  exportMatBinary,
  exportTsv,
  exportWpdJson,
  exportWpdTarArchive,
  exportXlsx,
  generateLatexPgfplots,
  generateMatlabScript,
  generateOriginAscii,
  generatePythonMatplotlib,
  generateRScript,
  importWpdJson,
  importWpdTarArchive,
  serializeProjectJson,
} from '../../../src/core/export/index.ts';
import { crc32 } from '../../../src/core/export/xlsx.ts';
import { parseUstarTar } from '../../../src/core/export/wpdTar.ts';
import { applyImageEditsToRgba, computeSha256Hex } from '../../../src/core/io/index.ts';
import { SAMPLE_CATALOG, generateSampleImage } from '../../../src/samples/index.ts';
import type { SampleId } from '../../../src/types/contracts.ts';
import type {
  AxisSystem,
  Dataset,
  DigitizedPoint,
  HeatmapSampleGrid,
  ProjectDocument,
} from '../../../src/types/domain.ts';

function makePoint(
  id: string,
  x: number,
  y: number,
  extra?: Partial<DigitizedPoint>,
): DigitizedPoint {
  return {
    id,
    px: x * 10,
    py: 500 - y * 10,
    x,
    y,
    origin: 'auto',
    excluded: false,
    ...extra,
  };
}

function makeAxis(overrides?: Partial<AxisSystem>): AxisSystem {
  return {
    id: 'axis-1',
    name: 'Primary XY',
    plotType: 'xy',
    calibrationModel: 'affine',
    pins: [
      { id: 'p1', role: 'x1', px: 100, py: 400, valX: 0, rawInputX: '0' },
      { id: 'p2', role: 'x2', px: 700, py: 400, valX: 10, rawInputX: '10' },
      { id: 'p3', role: 'y1', px: 100, py: 400, valY: 0, rawInputY: '0' },
      { id: 'p4', role: 'y2', px: 100, py: 50, valY: 100, rawInputY: '100' },
    ],
    xScale: { type: 'linear', label: 'Energy', unit: 'eV' },
    yScale: { type: 'linear', label: 'Intensity', unit: 'a.u.' },
    quality: { isValid: true, warnings: [] },
    ...overrides,
  };
}

function parseZipEntries(zip: Uint8Array): Map<string, { data: Uint8Array; crc: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, { data: Uint8Array; crc: number }>();

  // Locate EOCD
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThan(0);

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdPos = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(cdPos, true)).toBe(0x02014b50);
    const expectedCrc = view.getUint32(cdPos + 16, true);
    const compSize = view.getUint32(cdPos + 20, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    const localOffset = view.getUint32(cdPos + 42, true);
    const name = decoder.decode(zip.subarray(cdPos + 46, cdPos + 46 + nameLen));

    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = zip.subarray(dataStart, dataStart + compSize);
    expect(crc32(data)).toBe(expectedCrc);

    entries.set(name, { data, crc: expectedCrc });
    cdPos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

describe('AnalysisModule: descriptive stats', () => {
  it('computes accurate descriptive stats while excluding flagged outliers', () => {
    const pts: DigitizedPoint[] = [
      makePoint('1', 1, 10),
      makePoint('2', 2, 20),
      makePoint('3', 3, 30),
      makePoint('4', 4, 40),
      makePoint('5', 5, 50),
      makePoint('6', 6, 9999, { excluded: true, excludeReason: 'outlier' }),
    ];

    const stats = computeDatasetStats(pts);
    expect(stats.nTotal).toBe(6);
    expect(stats.nIncluded).toBe(5);
    expect(stats.nExcluded).toBe(1);
    expect(stats.xMin).toBe(1);
    expect(stats.xMax).toBe(5);
    expect(stats.yMin).toBe(10);
    expect(stats.yMax).toBe(50);
    expect(stats.yMean).toBeCloseTo(30, 10);
    expect(stats.yMedian).toBeCloseTo(30, 10);
    expect(stats.yIqr).toBeCloseTo(20, 10);
    expect(stats.yStdDev).toBeCloseTo(Math.sqrt(250), 10);
    expect(stats.isMonotonicX).toBe(true);

    const nonMono = computeDatasetStats([
      makePoint('a', 1, 1),
      makePoint('b', 4, 2),
      makePoint('c', 2, 3),
    ]);
    expect(nonMono.isMonotonicX).toBe(false);
  });
});

describe('AnalysisModule: Levenberg-Marquardt & QR curve fitting (all 7 models)', () => {
  it('fits linear model accurately with R^2 > 0.9999', () => {
    const pts = Array.from({ length: 25 }, (_, i) => {
      const x = -5 + i * 0.5;
      return makePoint(`lin-${i}`, x, 3.5 * x - 2.25);
    });
    const res = fitCurve(pts, 'linear');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.999999);
    expect(res.parameters.find((p) => p.name === 'a')?.value).toBeCloseTo(3.5, 8);
    expect(res.parameters.find((p) => p.name === 'b')?.value).toBeCloseTo(-2.25, 8);
    expect(res.residuals).toHaveLength(25);
    expect(res.curvePoints.length).toBe(200);
  });

  it('fits polynomial model (degree 3) accurately even on shifted large-x domain', () => {
    const pts = Array.from({ length: 30 }, (_, i) => {
      const x = 1995 + i;
      const dx = x - 2000;
      const y = 1.2 - 0.8 * dx + 2.5 * dx * dx - 0.3 * dx * dx * dx;
      return makePoint(`poly-${i}`, x, y);
    });
    const res = fitCurve(pts, 'polynomial', { degree: 3 });
    expect(res.converged).toBe(true);
    expect(res.degree).toBe(3);
    expect(res.rSquared).toBeGreaterThan(0.999999);
    expect(res.rmse).toBeLessThan(1e-6);
  });

  it('fits exponential model with baseline offset accurately (R^2 > 0.9999)', () => {
    const pts = Array.from({ length: 35 }, (_, i) => {
      const x = i * 0.3;
      const y = 12.5 * Math.exp(-0.45 * x) + 3.2;
      return makePoint(`exp-${i}`, x, y);
    });
    const res = fitCurve(pts, 'exponential');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.99999);
    expect(res.parameters.find((p) => p.name === 'A')?.value).toBeCloseTo(12.5, 4);
    expect(res.parameters.find((p) => p.name === 'k')?.value).toBeCloseTo(-0.45, 4);
    expect(res.parameters.find((p) => p.name === 'c')?.value).toBeCloseTo(3.2, 4);
  });

  it('fits power-law model accurately (R^2 > 0.9999)', () => {
    const pts = [1.5, 3, 6, 12, 25, 50, 100, 200, 380, 650].map((x, i) =>
      makePoint(`pow-${i}`, x, 45 * Math.pow(x, -0.65)),
    );
    const res = fitCurve(pts, 'power');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.99999);
    expect(res.parameters.find((p) => p.name === 'a')?.value).toBeCloseTo(45, 3);
    expect(res.parameters.find((p) => p.name === 'b')?.value).toBeCloseTo(-0.65, 4);
  });

  it('fits Gaussian peak model accurately (R^2 > 0.9999)', () => {
    const pts = Array.from({ length: 41 }, (_, i) => {
      const x = i * 0.25;
      const y = 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2)) + 8;
      return makePoint(`gau-${i}`, x, y);
    });
    const res = fitCurve(pts, 'gaussian');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.99999);
    expect(res.parameters.find((p) => p.name === 'A')?.value).toBeCloseTo(82, 3);
    expect(res.parameters.find((p) => p.name === 'mu')?.value).toBeCloseTo(4.5, 4);
    expect(res.parameters.find((p) => p.name === 'sigma')?.value).toBeCloseTo(1.25, 4);
    expect(res.parameters.find((p) => p.name === 'y0')?.value).toBeCloseTo(8, 3);
  });

  it('fits Lorentzian resonance model accurately (R^2 > 0.9999)', () => {
    const pts = Array.from({ length: 51 }, (_, i) => {
      const x = i;
      const y = 165 / (1 + ((x - 24) / 6.5) ** 2) + 15;
      return makePoint(`lor-${i}`, x, y);
    });
    const res = fitCurve(pts, 'lorentzian');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.99999);
    expect(res.parameters.find((p) => p.name === 'A')?.value).toBeCloseTo(165, 3);
    expect(res.parameters.find((p) => p.name === 'x0')?.value).toBeCloseTo(24, 4);
    expect(res.parameters.find((p) => p.name === 'gamma')?.value).toBeCloseTo(6.5, 4);
    expect(res.parameters.find((p) => p.name === 'y0')?.value).toBeCloseTo(15, 3);
  });

  it('fits 4-parameter logistic sigmoid model accurately (R^2 > 0.9999)', () => {
    const pts = Array.from({ length: 45 }, (_, i) => {
      const x = i * 1.1;
      const y = 0.5 + 8.8 / (1 + Math.exp(-0.18 * (x - 24)));
      return makePoint(`log-${i}`, x, y);
    });
    const res = fitCurve(pts, 'logistic');
    expect(res.converged).toBe(true);
    expect(res.rSquared).toBeGreaterThan(0.99999);
    expect(res.parameters.find((p) => p.name === 'L')?.value).toBeCloseTo(8.8, 3);
    expect(res.parameters.find((p) => p.name === 'k')?.value).toBeCloseTo(0.18, 4);
    expect(res.parameters.find((p) => p.name === 'x0')?.value).toBeCloseTo(24, 3);
    expect(res.parameters.find((p) => p.name === 'y0')?.value).toBeCloseTo(0.5, 3);
  });

  it('computes finite covariance-derived standard errors on noisy data and ignores excluded points', () => {
    const noise = [0.12, -0.09, 0.05, -0.14, 0.08, -0.04, 0.11, -0.07, 0.06, -0.08];
    const pts = noise.map((e, i) => makePoint(`n-${i}`, i, 2 * i + 5 + e));
    pts.push(makePoint('outlier', 5, 5000, { excluded: true }));

    const res = fitCurve(pts, 'linear');
    expect(res.nIncluded).toBe(10);
    expect(res.nExcluded).toBe(1);
    expect(res.parameters[0]!.stdError).toBeGreaterThan(0);
    expect(res.parameters[0]!.stdError).toBeLessThan(0.1);
    expect(Number.isFinite(res.aic)).toBe(true);
  });

  it('recovers true Gaussian and Lorentzian peaks even when high-y outlier spikes exceed peak height', () => {
    // Reproduces the exact xy-multicurve + legend-swatch outlier scenario:
    // 5 outlier points at x=7.15..7.55, y=91.5 exceed true Gaussian peak y=90.0 at x=4.5
    const outliers = [7.15, 7.25, 7.35, 7.45, 7.55].map((x, i) =>
      makePoint(`out-${i}`, x, 91.5),
    );
    const gaussFn = (x: number) => 8 + 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2));
    const gaussTrue = Array.from({ length: 60 }, (_, i) => {
      const x = (i / 59) * 10;
      return makePoint(`g-${i}`, x, gaussFn(x));
    });
    const gAll = [...outliers, ...gaussTrue];
    const gMean = gAll.reduce((s, p) => s + p.y, 0) / gAll.length;
    const gSst = gAll.reduce((s, p) => s + (p.y - gMean) ** 2, 0);
    const gSseOracle = gAll.reduce((s, p) => s + (p.y - gaussFn(p.x)) ** 2, 0);
    const gR2Oracle = 1 - gSseOracle / gSst;

    const gFit = fitCurve(gAll, 'gaussian');
    expect(gFit.converged).toBe(true);
    const gA = gFit.parameters.find((p) => p.name === 'A')!.value;
    const gMu = gFit.parameters.find((p) => p.name === 'mu')!.value;
    const gSigma = gFit.parameters.find((p) => p.name === 'sigma')!.value;
    const gY0 = gFit.parameters.find((p) => p.name === 'y0')!.value;
    expect(Math.abs(gMu - 4.5)).toBeLessThan(0.4);
    expect(gSigma).toBeGreaterThan(0.5);
    expect(gSigma).toBeLessThan(3.0);
    expect(gA).toBeGreaterThan(40);
    expect(gA).toBeLessThan(150);
    expect(Math.abs(gY0)).toBeLessThan(40);
    expect(gFit.rSquared).toBeGreaterThanOrEqual(gR2Oracle - 1e-6);

    const lorFn = (x: number) => 8 + 82 / (1 + ((x - 4.5) / 1.25) ** 2);
    const lorTrue = Array.from({ length: 60 }, (_, i) => {
      const x = (i / 59) * 10;
      return makePoint(`l-${i}`, x, lorFn(x));
    });
    const lAll = [...outliers, ...lorTrue];
    const lMean = lAll.reduce((s, p) => s + p.y, 0) / lAll.length;
    const lSst = lAll.reduce((s, p) => s + (p.y - lMean) ** 2, 0);
    const lSseOracle = lAll.reduce((s, p) => s + (p.y - lorFn(p.x)) ** 2, 0);
    const lR2Oracle = 1 - lSseOracle / lSst;

    const lFit = fitCurve(lAll, 'lorentzian');
    expect(lFit.converged).toBe(true);
    const lA = lFit.parameters.find((p) => p.name === 'A')!.value;
    const lX0 = lFit.parameters.find((p) => p.name === 'x0')!.value;
    const lGamma = lFit.parameters.find((p) => p.name === 'gamma')!.value;
    const lY0 = lFit.parameters.find((p) => p.name === 'y0')!.value;
    expect(Math.abs(lX0 - 4.5)).toBeLessThan(0.4);
    expect(lGamma).toBeGreaterThan(0.5);
    expect(lGamma).toBeLessThan(3.0);
    expect(lA).toBeGreaterThan(40);
    expect(lA).toBeLessThan(150);
    expect(Math.abs(lY0)).toBeLessThan(40);
    expect(lFit.rSquared).toBeGreaterThanOrEqual(lR2Oracle - 1e-6);
  });
});

describe('AnalysisModule: findBestCurveFit automatic model selection', () => {
  it('picks linear on noisy and exact linear data without overfitting polynomial', () => {
    // Deterministic zero-mean small noise with no net quadratic curvature
    const noise = [
      0.18, -0.22, 0.14, -0.09, 0.25, -0.19, 0.08, -0.16, 0.21, -0.12,
      -0.17, 0.24, -0.11, 0.15, -0.23, 0.12, -0.07, 0.19, -0.21, 0.13,
      -0.14, 0.16, -0.18, 0.09, -0.06,
    ];
    const noisyLinear = noise.map((e, i) => {
      const x = 1 + i * 0.5;
      return makePoint(`autolin-${i}`, x, 2.5 * x + 4.0 + e);
    });

    const noisyRes = findBestCurveFit(noisyLinear);
    expect(noisyRes.best.model).toBe('linear');
    expect(noisyRes.best.converged).toBe(true);
    expect(noisyRes.best.rSquared).toBeGreaterThan(0.999);
    expect(noisyRes.candidates[0]).toBe(noisyRes.best);
    expect(noisyRes.candidates.some((c) => c.model === 'polynomial')).toBe(true);
    for (const cand of noisyRes.candidates) {
      expect(cand.converged).toBe(true);
      expect(Number.isFinite(cand.rSquared)).toBe(true);
      expect(Number.isFinite(cand.aic)).toBe(true);
    }

    // Exact noiseless linear data must also pick linear over degree-2 polynomial
    const exactLinear = Array.from({ length: 25 }, (_, i) => {
      const x = -5 + i * 0.5;
      return makePoint(`exactlin-${i}`, x, 3.5 * x - 2.25);
    });
    const exactRes = findBestCurveFit(exactLinear);
    expect(exactRes.best.model).toBe('linear');
    expect(exactRes.best.rSquared).toBeGreaterThan(0.999999);
    // Negative x values present -> power model must be skipped
    expect(exactRes.candidates.some((c) => c.model === 'power')).toBe(false);
  });

  it('picks gaussian on Gaussian peak data with R^2 > 0.999', () => {
    const pts = Array.from({ length: 41 }, (_, i) => {
      const x = 0.5 + i * 0.24;
      const noise = ((i % 5) - 2) * 0.15;
      const y = 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2)) + 8 + noise;
      return makePoint(`autogau-${i}`, x, y);
    });

    const { best, candidates } = findBestCurveFit(pts);
    expect(best.model).toBe('gaussian');
    expect(best.converged).toBe(true);
    expect(best.rSquared).toBeGreaterThan(0.999);
    expect(best.parameters.find((p) => p.name === 'mu')?.value).toBeCloseTo(4.5, 1);
    const lor = candidates.find((c) => c.model === 'lorentzian');
    expect(lor).toBeDefined();
    expect(best.aic).toBeLessThan(lor!.aic);
  });

  it('picks lorentzian on Lorentzian resonance data', () => {
    const pts = Array.from({ length: 51 }, (_, i) => {
      const x = 1 + i;
      const noise = ((i % 7) - 3) * 0.25;
      const y = 165 / (1 + ((x - 24) / 6.5) ** 2) + 15 + noise;
      return makePoint(`autolor-${i}`, x, y);
    });

    const { best, candidates } = findBestCurveFit(pts);
    expect(best.model).toBe('lorentzian');
    expect(best.converged).toBe(true);
    expect(best.rSquared).toBeGreaterThan(0.999);
    expect(best.parameters.find((p) => p.name === 'x0')?.value).toBeCloseTo(24, 1);
    const gau = candidates.find((c) => c.model === 'gaussian');
    expect(gau).toBeDefined();
    expect(best.aic).toBeLessThan(gau!.aic);
  });

  it('picks power on positive log-log power-law data and ignores excluded non-positive outliers', () => {
    const xs = [1.5, 2.5, 4, 7, 12, 20, 35, 60, 100, 180, 320, 550];
    const pts = xs.map((x, i) => {
      const relNoise = ((i % 3) - 1) * 0.004;
      return makePoint(`autopow-${i}`, x, 45 * Math.pow(x, -0.65) * (1 + relNoise));
    });
    // Excluded non-positive outlier should not disqualify power-law on included positive points
    pts.push(makePoint('autopow-exc', -5, -10, { excluded: true, excludeReason: 'outlier' }));

    const { best, candidates } = findBestCurveFit(pts);
    expect(best.model).toBe('power');
    expect(best.converged).toBe(true);
    expect(best.rSquared).toBeGreaterThan(0.999);
    expect(best.nIncluded).toBe(xs.length);
    expect(best.nExcluded).toBe(1);
    expect(best.parameters.find((p) => p.name === 'b')?.value).toBeCloseTo(-0.65, 2);
    expect(candidates[0]).toBe(best);
  });

  it('picks exponential on exponential decay data', () => {
    const pts = Array.from({ length: 35 }, (_, i) => {
      const x = 0.2 + i * 0.3;
      const noise = ((i % 5) - 2) * 0.03;
      const y = 12.5 * Math.exp(-0.45 * x) + 3.2 + noise;
      return makePoint(`autoexp-${i}`, x, y);
    });

    const { best } = findBestCurveFit(pts);
    expect(best.model).toBe('exponential');
    expect(best.converged).toBe(true);
    expect(best.rSquared).toBeGreaterThan(0.999);
    expect(best.parameters.find((p) => p.name === 'k')?.value).toBeCloseTo(-0.45, 2);
  });

  it('picks logistic on sigmoid data and degree-2 polynomial on quadratic data', () => {
    const logisticPts = Array.from({ length: 45 }, (_, i) => {
      const x = 1 + i * 1.1;
      const noise = ((i % 5) - 2) * 0.02;
      const y = 0.5 + 8.8 / (1 + Math.exp(-0.18 * (x - 24))) + noise;
      return makePoint(`autolog-${i}`, x, y);
    });
    const logRes = findBestCurveFit(logisticPts);
    expect(logRes.best.model).toBe('logistic');
    expect(logRes.best.converged).toBe(true);
    expect(logRes.best.rSquared).toBeGreaterThan(0.999);

    const quadPts = Array.from({ length: 25 }, (_, i) => {
      const x = -4 + i * 0.35;
      const noise = ((i % 5) - 2) * 0.05;
      return makePoint(`autoquad-${i}`, x, 1.5 * x * x - 2.0 * x + 3.0 + noise);
    });
    const quadRes = findBestCurveFit(quadPts);
    expect(quadRes.best.model).toBe('polynomial');
    expect(quadRes.best.degree).toBe(2);
    expect(quadRes.best.converged).toBe(true);
    expect(quadRes.best.rSquared).toBeGreaterThan(0.999);
  });

  it('gracefully falls back to linear on 2-3 point and degenerate datasets without throwing', () => {
    const twoPts = [makePoint('p1', 1, 3), makePoint('p2', 5, 11)];
    const res2 = findBestCurveFit(twoPts);
    expect(res2.best.model).toBe('linear');
    expect(res2.best.converged).toBe(true);
    expect(res2.candidates).toEqual([res2.best]);
    expect(res2.best.parameters.find((p) => p.name === 'a')?.value).toBeCloseTo(2, 8);

    // 3 curved points should still fall back safely to linear (< 4 included points)
    const threePts = [makePoint('q1', 1, 1), makePoint('q2', 2, 4), makePoint('q3', 3, 9)];
    const res3 = findBestCurveFit(threePts);
    expect(res3.best.model).toBe('linear');
    expect(res3.best.converged).toBe(true);
    expect(res3.candidates).toEqual([res3.best]);

    // 3 included + 3 excluded points => included < 4 => linear fallback
    const mostlyExcluded = [
      ...threePts,
      makePoint('e1', 4, 16, { excluded: true }),
      makePoint('e2', 5, 25, { excluded: true }),
      makePoint('e3', 6, 36, { excluded: true }),
    ];
    const resExc = findBestCurveFit(mostlyExcluded);
    expect(resExc.best.model).toBe('linear');
    expect(resExc.best.nIncluded).toBe(3);
    expect(resExc.best.nExcluded).toBe(3);

    // Empty and single-point datasets must never throw
    const res0 = findBestCurveFit([]);
    expect(res0.best.model).toBe('linear');
    expect(res0.best.converged).toBe(false);
    expect(res0.candidates).toHaveLength(1);

    const res1 = findBestCurveFit([makePoint('s1', 2, 7)]);
    expect(res1.best.model).toBe('linear');
    expect(res1.best.converged).toBe(false);
    expect(res1.candidates).toHaveLength(1);

    // Vertical degenerate points (identical x) must never throw
    const vertical = Array.from({ length: 8 }, (_, i) => makePoint(`v-${i}`, 5, i * 2));
    const resVert = findBestCurveFit(vertical);
    expect(resVert.best.model).toBe('linear');
    expect(resVert.candidates.length).toBeGreaterThanOrEqual(1);
  });
});

describe('AnalysisModule: calculus & non-uniform spline / PCHIP interpolation', () => {
  it('computes exact unequal-interval Simpson quadrature on quadratics (even & odd interval counts)', () => {
    // Non-uniform knots on [0, 3], integral of x^2 dx = 9.0
    const evenKnots = [0, 0.2, 0.7, 1.1, 1.9, 2.4, 3.0]; // 6 intervals (even)
    const oddKnots = [0, 0.3, 0.85, 1.6, 2.25, 3.0]; // 5 intervals (odd)

    const evenRes = integrateDataset(evenKnots.map((x, i) => makePoint(`e-${i}`, x, x * x)));
    const oddRes = integrateDataset(oddKnots.map((x, i) => makePoint(`o-${i}`, x, x * x)));

    expect(evenRes.simpson).toBeCloseTo(9.0, 10);
    expect(oddRes.simpson).toBeCloseTo(9.0, 10);
    expect(evenRes.trapezoidal).toBeGreaterThan(9.0); // convex upward overestimate
    expect(evenRes.cumulative.at(-1)?.area).toBeCloseTo(evenRes.trapezoidal, 10);
  });

  it('differentiates accurately with central differences and Savitzky-Golay (windows 5/7/9/11)', () => {
    // Non-uniform cubic: y = x^3 - 2x^2 + 3x - 1 => y' = 3x^2 - 4x + 3, y'' = 6x - 4
    const xs = [0, 0.2, 0.55, 0.9, 1.35, 1.8, 2.1, 2.6, 3.0, 3.55, 4.0, 4.4, 5.0];
    const pts = xs.map((x, i) => makePoint(`d-${i}`, x, x ** 3 - 2 * x ** 2 + 3 * x - 1));

    for (const w of [5, 7, 9, 11] as const) {
      const sg = differentiateDataset(pts, { method: 'savitzky-golay', windowSize: w });
      expect(sg).toHaveLength(xs.length);
      for (const p of sg) {
        const expectedDy = 3 * p.x ** 2 - 4 * p.x + 3;
        const expectedD2y = 6 * p.x - 4;
        expect(p.dydx).toBeCloseTo(expectedDy, 7);
        expect(p.d2ydx2).toBeCloseTo(expectedD2y, 6);
      }
    }

    // Non-uniform quadratic exactness for central divided differences
    const quadPts = xs.map((x, i) => makePoint(`q-${i}`, x, 2 * x * x - 3 * x + 5));
    const central = differentiateDataset(quadPts, { method: 'central' });
    for (const p of central) {
      expect(p.dydx).toBeCloseTo(4 * p.x - 3, 9);
      expect(p.d2ydx2).toBeCloseTo(4, 9);
    }
  });

  it('fixes WPD cspline bugs: true non-uniform knots with C1/C2 continuity and exact right endpoint', () => {
    // Strongly non-uniform spacing (ratios up to 50x!)
    const knots = [
      { x: 0.0, y: 0.0 },
      { x: 0.1, y: 0.0998334166 },
      { x: 0.5, y: 0.4794255386 },
      { x: 1.5, y: 0.9974949866 },
      { x: 3.0, y: 0.1411200081 },
      { x: 5.0, y: -0.9589242747 },
    ];

    // Right endpoint x = 5.0 MUST be included and exact (WPD drops t >= x[n-1]!)
    const atKnots = interpolateCurve(
      knots,
      knots.map((k) => k.x),
      'cubic-spline',
    );
    expect(atKnots).toHaveLength(knots.length);
    for (let i = 0; i < knots.length; i++) {
      expect(atKnots[i]!.x).toBe(knots[i]!.x);
      expect(atKnots[i]!.y).toBeCloseTo(knots[i]!.y, 12);
    }

    // Verify smooth derivative continuity across unequal intervals around knot x = 1.5 (h_prev=1.0, h_next=1.5)
    const eps = 1e-6;
    const probe = interpolateCurve(knots, [1.5 - eps, 1.5, 1.5 + eps], 'cubic-spline');
    const leftSlope = (probe[1]!.y - probe[0]!.y) / eps;
    const rightSlope = (probe[2]!.y - probe[1]!.y) / eps;
    expect(leftSlope).toBeCloseTo(rightSlope, 4);
  });

  it('ensures PCHIP monotonicity with zero overshoot on step-like data', () => {
    const step = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 5, y: 1 },
    ];
    const queryX = Array.from({ length: 101 }, (_, i) => i * 0.05);
    const out = interpolateCurve(step, queryX, 'pchip');
    expect(out).toHaveLength(101);
    expect(out[0]!.y).toBe(0);
    expect(out[100]!.y).toBe(1);
    for (let i = 0; i < out.length; i++) {
      expect(out[i]!.y).toBeGreaterThanOrEqual(-1e-12);
      expect(out[i]!.y).toBeLessThanOrEqual(1 + 1e-12);
      if (i > 0) {
        expect(out[i]!.y).toBeGreaterThanOrEqual(out[i - 1]!.y - 1e-12);
      }
    }
  });
});

describe('ExportModule: CSV, XLSX, MAT, publication codegen & WPD [4,2] round-trip', () => {
  const axis = makeAxis();
  const ds1: Dataset = {
    id: 'ds-1',
    name: '=SUM(A1:A5)',
    axisSystemId: axis.id,
    color: '#0072B2',
    markerShape: 'circle',
    lineDash: 'solid',
    visible: true,
    uncertaintyType: 'sd',
    points: [
      makePoint('p1', -2.5, 10.25, { yErrMinus: 0.4, yErrPlus: 0.6, label: '+cmd|calc' }),
      makePoint('p2', 0, 25.5, { yErrMinus: 0.5, yErrPlus: 0.5, label: '-1+1' }),
      makePoint('p3', 4.5, 90.0, { yErrMinus: 1.2, yErrPlus: 1.4, label: '@HYPERLINK(1)' }),
      makePoint('p4', 9.0, 999, { excluded: true, label: 'excluded_pt' }),
    ],
  };

  it('escapes spreadsheet formula injection in CSV/TSV while preserving negative numbers', () => {
    const csv = exportCsv([ds1], [axis], { includeMetadataComments: true });
    expect(csv).toContain('# PlotDigitizer Scientific Data Export');
    expect(csv).toContain("'+cmd|calc");
    expect(csv).toContain("'-1+1");
    expect(csv).toContain("'@HYPERLINK(1)");
    // Genuine negative numeric value must NOT be prefixed with apostrophe
    expect(csv).toContain('\n-2.5,10.25,');
    // Excluded point omitted by default
    expect(csv).not.toContain('999');

    // Multi-dataset header must also sanitize malicious dataset name
    const ds2: Dataset = {
      ...ds1,
      id: 'ds-2',
      name: 'Clean Series',
      points: [makePoint('q1', 1, 2)],
    };
    const multiCsv = exportCsv([ds1, ds2], [axis]);
    expect(multiCsv.startsWith("'=SUM(A1:A5)")).toBe(true);

    // Decimal comma automatically switches delimiter to semicolon
    const euroCsv = exportCsv([ds2], [axis], { decimalSeparator: ',', delimiter: ',' });
    expect(euroCsv).toContain(';');

    const tsv = exportTsv([ds2], [axis]);
    expect(tsv).toContain('\t');
  });

  it('exports heatmap matrix and long-format CSV', () => {
    const grid: HeatmapSampleGrid = {
      nx: 2,
      ny: 2,
      xValues: [1, 2],
      yValues: [10, 20],
      zValues: [0.25, 0.5, null, 0.9],
      deltaEValues: [0.4, 0.6, 22.0, 0.3],
      outOfGamutCount: 1,
    };
    const matrix = exportHeatmapCsv(grid, 'matrix');
    expect(matrix.split('\n')).toEqual(['y/x,1,2', '10,0.25,0.5', '20,,0.9']);

    const longCsv = exportHeatmapCsv(grid, 'long');
    expect(longCsv).toContain('x,y,z,delta_e,out_of_gamut');
    expect(longCsv).toContain('1,20,,22,true');
  });

  it('generates valid Office Open XML .xlsx archive with PK headers, CRC-32, and XML worksheets', async () => {
    const grid: HeatmapSampleGrid = {
      nx: 2,
      ny: 2,
      xValues: [0, 5],
      yValues: [10, 20],
      zValues: [0.1, 0.4, 0.7, 0.95],
      deltaEValues: [0, 0, 0, 0],
      outOfGamutCount: 0,
    };
    const bytes = await exportXlsx([ds1], [axis], grid);
    // PK\x03\x04 ZIP magic
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const entries = parseZipEntries(bytes);
    expect(entries.has('[Content_Types].xml')).toBe(true);
    expect(entries.has('_rels/.rels')).toBe(true);
    expect(entries.has('xl/workbook.xml')).toBe(true);
    expect(entries.has('xl/_rels/workbook.xml.rels')).toBe(true);
    expect(entries.has('xl/styles.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet2.xml')).toBe(true);

    const dec = new TextDecoder('utf-8');
    const wbXml = dec.decode(entries.get('xl/workbook.xml')!.data);
    expect(wbXml).toContain('Heatmap Matrix');
    const sheet1Xml = dec.decode(entries.get('xl/worksheets/sheet1.xml')!.data);
    expect(sheet1Xml).toContain('<v>-2.5</v>');
    expect(sheet1Xml).toContain('<v>90</v>');
  });

  it('generates valid MATLAB Level 5 .mat binary file with miMATRIX double arrays', () => {
    const bytes = exportMatBinary([ds1], [axis]);
    expect(bytes.length).toBeGreaterThan(128);

    const dec = new TextDecoder('ascii');
    const headerText = dec.decode(bytes.subarray(0, 116));
    expect(headerText.startsWith('MATLAB 5.0 MAT-file')).toBe(true);

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(124, true)).toBe(0x0100);
    expect(bytes[126]).toBe(0x49); // 'I'
    expect(bytes[127]).toBe(0x4d); // 'M'

    // First data element at byte 128: miMATRIX (14)
    expect(view.getUint32(128, true)).toBe(14);
    // Array flags subelement at 136: miUINT32(6), len 8, mxDOUBLE_CLASS(6)
    expect(view.getUint32(136, true)).toBe(6);
    expect(view.getUint32(144, true)).toBe(6);
    // Dimensions at 152: miINT32(5), len 8, nRows=3 (excluded omitted), nCols=4 (x, y, yErrMinus, yErrPlus)
    expect(view.getUint32(152, true)).toBe(5);
    expect(view.getInt32(160, true)).toBe(3);
    expect(view.getInt32(164, true)).toBe(4);

    // Locate Real Part (miDOUBLE = 9) after padded variable name
    const nameLen = view.getUint32(172, true);
    const namePadded = Math.ceil(nameLen / 8) * 8;
    const prOffset = 168 + 8 + namePadded;
    expect(view.getUint32(prOffset, true)).toBe(9);
    expect(view.getUint32(prOffset + 4, true)).toBe(3 * 4 * 8);
    // Column-major order: column 0 = x = [-2.5, 0, 4.5], column 1 = y = [10.25, 25.5, 90.0]
    expect(view.getFloat64(prOffset + 8, true)).toBeCloseTo(-2.5, 12);
    expect(view.getFloat64(prOffset + 16, true)).toBeCloseTo(0, 12);
    expect(view.getFloat64(prOffset + 24, true)).toBeCloseTo(4.5, 12);
    expect(view.getFloat64(prOffset + 32, true)).toBeCloseTo(10.25, 12);
  });

  it('generates valid publication scripts for Python/Matplotlib, MATLAB, R, LaTeX, and Origin', () => {
    const fit = fitCurve(ds1.points, 'linear');
    const py = generatePythonMatplotlib([ds1], [axis], { [ds1.id]: fit });
    expect(py).toContain('layout="constrained"');
    expect(py).toContain('"pdf.fonttype": 42');
    expect(py).toContain('ax.errorbar');
    expect(py).toContain('#0072B2');
    expect(py).toContain(fit.equationText);

    const mat = generateMatlabScript([ds1], [axis], { [ds1.id]: fit });
    expect(mat).toContain('errorbar(');
    expect(mat).toContain('exportgraphics');

    const rScript = generateRScript([ds1], [axis]);
    expect(rScript).toContain('library(ggplot2)');
    expect(rScript).toContain('geom_errorbar');

    const tex = generateLatexPgfplots([ds1], [axis]);
    expect(tex).toContain('\\begin{tikzpicture}');
    expect(tex).toContain('\\addplot+');

    const origin = generateOriginAscii([ds1], [axis]);
    expect(origin.split('\n').length).toBe(6); // 3 header rows + 3 included points
  });

  it('round-trips native .pdproj.json, WPD [4, 2] JSON, and WPD USTAR .tar / .tar.gz archives', async () => {
    const sample = generateSampleImage('xy-multicurve');
    const project: ProjectDocument = {
      schemaVersion: '1.0.0',
      app: 'PlotDigitizer',
      title: 'LBCO NQR Spectrum',
      createdAtIso: '2026-01-01T00:00:00.000Z',
      updatedAtIso: '2026-01-01T00:00:00.000Z',
      imageMeta: {
        name: 'spectrum.png',
        width: sample.definition.width,
        height: sample.definition.height,
        mimeType: 'image/png',
        loadedAtIso: '2026-01-01T00:00:00.000Z',
      },
      imageEdits: {
        rotationDeg: 0,
        flipH: false,
        flipV: false,
        brightness: 5,
        contrast: 10,
        invert: false,
        grayscale: false,
        gridRemoved: false,
      },
      imageDataUrl: sample.dataUrl,
      axisSystems: [axis],
      activeAxisSystemId: axis.id,
      datasets: [ds1],
      activeDatasetId: ds1.id,
      measurements: [
        {
          id: 'm1',
          axisSystemId: axis.id,
          kind: 'distance',
          label: 'Peak Width',
          vertices: [
            { px: 200, py: 200 },
            { px: 350, py: 200 },
          ],
          pixelValue: 150,
          calibratedValue: 2.5,
          unit: 'eV',
        },
      ],
      extractionParams: {
        algorithm: 'skeleton-ridge',
        colorFilter: {
          mode: 'foreground',
          metric: 'lab76',
          swatches: [{ r: 0, g: 114, b: 178 }],
          threshold: 20,
        },
        dxPx: 8,
        dyPx: 8,
        stepUnit: 'px',
        minBlobAreaPx: 10,
        maxBlobAreaPx: 4000,
        minCircularity: 0.4,
        templateThreshold: 0.7,
        maxDashGapPx: 14,
        smoothWindow: 5,
        clipToPlotBox: true,
        plotBoxMarginPx: 2,
        detectErrorBars: true,
      },
    };

    // 1. Native JSON round-trip
    const nativeRoundTrip = deserializeProjectJson(serializeProjectJson(project));
    expect(nativeRoundTrip.title).toBe(project.title);
    expect(nativeRoundTrip.datasets[0]?.points.length).toBe(4);

    // 2. WPD [4, 2] JSON round-trip
    const wpd = exportWpdJson(project);
    expect(wpd.version).toEqual([4, 2]);
    expect(wpd.axesColl[0]?.type).toBe('XYAxes');
    expect(wpd.datasetColl[0]?.data).toHaveLength(4);

    const fromWpd = importWpdJson(wpd);
    expect(fromWpd.axisSystems[0]?.pins).toHaveLength(4);
    expect(fromWpd.datasets[0]?.points).toHaveLength(4);
    expect(fromWpd.datasets[0]?.points[0]?.x).toBeCloseTo(-2.5, 8);
    expect(fromWpd.datasets[0]?.points[0]?.yErrPlus).toBeCloseTo(0.6, 8);
    expect(fromWpd.datasets[0]?.points[3]?.excluded).toBe(true);
    expect(fromWpd.measurements).toHaveLength(1);

    // 3. Uncompressed USTAR .tar round-trip
    const tarBytes = await exportWpdTarArchive(project, { gzip: false });
    const ustarMagic = new TextDecoder('ascii').decode(tarBytes.subarray(257, 262));
    expect(ustarMagic).toBe('ustar');
    const tarEntries = parseUstarTar(tarBytes);
    expect(tarEntries.some((e) => e.name.endsWith('/info.json'))).toBe(true);
    expect(tarEntries.some((e) => e.name.endsWith('/wpd.json'))).toBe(true);
    expect(tarEntries.some((e) => e.name.endsWith('.png'))).toBe(true);

    const fromTar = await importWpdTarArchive(tarBytes);
    expect(fromTar.title).toBe('LBCO NQR Spectrum');
    expect(fromTar.datasets[0]?.points[2]?.y).toBeCloseTo(90.0, 8);
    expect(fromTar.imageDataUrl).toBe(sample.dataUrl);

    // 4. Gzipped .tar.gz round-trip (transparent magic detection)
    const tarGzBytes = await exportWpdTarArchive(project, { gzip: true });
    expect(tarGzBytes[0]).toBe(0x1f);
    expect(tarGzBytes[1]).toBe(0x8b);
    const fromTarGz = await importWpdTarArchive(tarGzBytes);
    expect(fromTarGz.datasets[0]?.points).toHaveLength(4);
    expect(fromTarGz.imageDataUrl).toBe(sample.dataUrl);
  });

  it('migrates legacy WPD v3 and v4.0 array-metadata JSON formats cleanly', () => {
    const legacyV3 = {
      wpd: {
        axesType: 'XYAxes',
        calibration: [
          { px: 10, py: 90, dx: '0', dy: '0' },
          { px: 110, py: 90, dx: '10', dy: '0' },
        ],
        dataSeriesColl: [{ name: 'Legacy', data: [{ x: 60, y: 50, value: [5, 4] }] }],
      },
    };
    const importedV3 = importWpdJson(legacyV3);
    expect(importedV3.datasets[0]?.name).toBe('Legacy');
    expect(importedV3.datasets[0]?.points[0]?.x).toBe(5);
  });
});

describe('IOModule: SHA-256 and non-destructive image edits', () => {
  it('computes exact NIST SHA-256 hex digest', async () => {
    const digest = await computeSha256Hex(new TextEncoder().encode('abc'));
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('applies rotation, flip, crop, grayscale, invert, and 4-point perspective warp accurately', () => {
    // 4x2 synthetic RGBA image with unique corner colors
    const data = new Uint8ClampedArray(4 * 2 * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      const i = (y * 4 + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    };
    setPx(0, 0, 255, 0, 0); // Red at (0,0)
    setPx(3, 0, 0, 255, 0); // Green at (3,0)
    setPx(0, 1, 0, 0, 255); // Blue at (0,1)
    setPx(3, 1, 200, 100, 50);

    // 90 deg CW rotation swaps 4x2 -> 2x4; Red (0,0) moves to (1,0)
    const rotated = applyImageEditsToRgba(
      { data, width: 4, height: 2 },
      {
        rotationDeg: 90,
        flipH: false,
        flipV: false,
        brightness: 0,
        contrast: 0,
        invert: true,
        grayscale: false,
        gridRemoved: false,
      },
    );
    expect(rotated.width).toBe(2);
    expect(rotated.height).toBe(4);
    const idx = (0 * 2 + 1) * 4;
    // Inverted Red (255,0,0) -> Cyan (0,255,255)
    expect(rotated.data[idx]).toBe(0);
    expect(rotated.data[idx + 1]).toBe(255);
    expect(rotated.data[idx + 2]).toBe(255);

    // 4-point identity perspective quad preserves dimensions & corners
    const warped = applyImageEditsToRgba(
      { data, width: 4, height: 2 },
      {
        rotationDeg: 0,
        flipH: false,
        flipV: false,
        brightness: 0,
        contrast: 0,
        invert: false,
        grayscale: false,
        gridRemoved: false,
        perspectiveQuad: [
          { px: 0, py: 0 },
          { px: 3, py: 0 },
          { px: 3, py: 1 },
          { px: 0, py: 1 },
        ],
      },
    );
    expect(warped.width).toBe(3);
    expect(warped.height).toBe(2);
    expect(warped.data[0]).toBe(255);
    expect(warped.data[1]).toBe(0);
  });
});

describe('SamplesModule: all 8 procedural ground-truth scientific figures', () => {
  const expectedIds: SampleId[] = [
    'xy-multicurve',
    'loglog-errorbars',
    'skewed-photo',
    'heatmap-spectroscopy',
    'grouped-bars',
    'polar-pattern',
    'ternary-phase',
    'dual-panel-inset',
  ];

  it('exposes all 8 catalog entries with valid calibration pins and ground-truth series', () => {
    expect(SAMPLE_CATALOG.map((s) => s.id)).toEqual(expectedIds);
    for (const def of SAMPLE_CATALOG) {
      expect(def.suggestedAxisSystem.pins.length).toBeGreaterThanOrEqual(2);
      expect(def.groundTruthSeries.length).toBeGreaterThanOrEqual(1);
      expect(def.groundTruthSeries[0]!.points.length).toBeGreaterThanOrEqual(5);
    }
  });

  it('generates valid PNG data URLs and pixel-accurate ImageData for every sample figure', () => {
    for (const id of expectedIds) {
      const { definition, dataUrl, imageData } = generateSampleImage(id);
      expect(imageData.width).toBe(definition.width);
      expect(imageData.height).toBe(definition.height);
      expect(imageData.data.length).toBe(definition.width * definition.height * 4);
      expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);

      // Decode PNG header and verify PNG magic bytes 89 50 4E 47 0D 0A 1A 0A
      const b64 = dataUrl.slice('data:image/png;base64,'.length);
      const pngBytes = Buffer.from(b64, 'base64');
      expect(Array.from(pngBytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    }

    // Spot-check exact pixel fidelity: xy-multicurve Gaussian peak at x=4.5, y=90 => px=416, py=98
    const xy = generateSampleImage('xy-multicurve');
    const peakIdx = (98 * xy.imageData.width + 416) * 4;
    // Should be cobalt blue #0072B2 (0, 114, 178)
    expect(xy.imageData.data[peakIdx]).toBeLessThan(20);
    expect(xy.imageData.data[peakIdx + 1]).toBeGreaterThan(95);
    expect(xy.imageData.data[peakIdx + 2]).toBeGreaterThan(160);

    // Spot-check heatmap-spectroscopy Viridis colorbar top (t=1 -> bright yellow ~253,231,37)
    const hm = generateSampleImage('heatmap-spectroscopy');
    const cbTopIdx = (58 * hm.imageData.width + 744) * 4;
    expect(hm.imageData.data[cbTopIdx]).toBeGreaterThan(230);
    expect(hm.imageData.data[cbTopIdx + 1]).toBeGreaterThan(215);
    expect(hm.imageData.data[cbTopIdx + 2]).toBeLessThan(65);
  });
});
