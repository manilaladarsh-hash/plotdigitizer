import { describe, expect, it } from 'vitest';
import {
  combineTwoSeries,
  compileCustomFormula,
  detectOutliersMad,
  evaluateAtX,
  findPeaks,
  fitCurve,
  parseTabularCsvText,
  resampleSeries,
  smoothSeriesSavitzkyGolay,
  transformSeriesSingle,
} from '../../../src/core/analysis/index.ts';
import {
  applyImageEditsToRgba,
  computeAutoContrastParams,
} from '../../../src/core/io/index.ts';
import { DEFAULT_IMAGE_EDITS } from '../../../src/store/constants.ts';
import type { DigitizedPoint } from '../../../src/types/domain.ts';

function makePoints(
  pairs: Array<[number, number, number?]>,
): DigitizedPoint[] {
  return pairs.map(([x, y, yErr], idx) => ({
    id: `p_${idx}`,
    px: x,
    py: y,
    x,
    y,
    yErrPlus: yErr,
    yErrMinus: yErr,
    origin: 'manual',
    excluded: false,
  }));
}

describe('Expanded physics curve fitting & safe custom formula parser', () => {
  it('fits a Pseudo-Voigt peak with accurate center, FWHM, mixing eta, and LaTeX output', () => {
    const A = 12;
    const x0 = 33.4;
    const gamma = 0.8;
    const eta = 0.65;
    const y0 = 1.5;
    const pts = makePoints(
      Array.from({ length: 45 }, (_, i) => {
        const x = 30 + (i / 44) * 7;
        const u = (x - x0) / gamma;
        const y = A * (eta / (1 + u * u) + (1 - eta) * Math.exp(-Math.LN2 * u * u)) + y0;
        return [x, y];
      }),
    );

    const fit = fitCurve(pts, 'pseudo-voigt');
    expect(fit.converged).toBe(true);
    expect(fit.rSquared).toBeGreaterThan(0.9999);
    const paramMap = Object.fromEntries(fit.parameters.map((p) => [p.name, p.value]));
    expect(paramMap.A).toBeCloseTo(A, 2);
    expect(paramMap.x0).toBeCloseTo(x0, 2);
    expect(paramMap.gamma).toBeCloseTo(gamma, 2);
    expect(paramMap.eta).toBeCloseTo(eta, 2);
    expect(paramMap.y0).toBeCloseTo(y0, 2);
    expect(fit.latexEquation).toContain('L(x;');
    expect(fit.curveBand?.length).toBe(fit.curvePoints.length);
  });

  it('fits a Stretched Exponential (KWW) relaxation decay accurately', () => {
    const A = 5.0;
    const tau = 4.2;
    const beta = 0.65;
    const y0 = 0.2;
    const pts = makePoints(
      Array.from({ length: 30 }, (_, i) => {
        const x = (i / 29) * 16;
        const y = A * Math.exp(-Math.pow(x / tau, beta)) + y0;
        return [x, y];
      }),
    );

    const fit = fitCurve(pts, 'stretched-exp');
    expect(fit.converged).toBe(true);
    expect(fit.rSquared).toBeGreaterThan(0.9999);
    const paramMap = Object.fromEntries(fit.parameters.map((p) => [p.name, p.value]));
    expect(paramMap.A).toBeCloseTo(A, 2);
    expect(paramMap.tau).toBeCloseTo(tau, 2);
    expect(paramMap.beta).toBeCloseTo(beta, 2);
    expect(paramMap.y0).toBeCloseTo(y0, 2);
  });

  it('fits a Double Exponential and Damped Cosine oscillation accurately', () => {
    const dExpPts = makePoints(
      Array.from({ length: 35 }, (_, i) => {
        const x = (i / 34) * 10;
        const y = 6 * Math.exp(-1.5 * x) + 2.5 * Math.exp(-0.2 * x) + 0.4;
        return [x, y];
      }),
    );
    const dExpFit = fitCurve(dExpPts, 'double-exp');
    expect(dExpFit.rSquared).toBeGreaterThan(0.9995);

    const oscPts = makePoints(
      Array.from({ length: 50 }, (_, i) => {
        const x = (i / 49) * 10;
        const y = 4 * Math.exp(-0.25 * x) * Math.cos(2.4 * x + 0.3) + 1.0;
        return [x, y];
      }),
    );
    const oscFit = fitCurve(oscPts, 'damped-sine');
    expect(oscFit.rSquared).toBeGreaterThan(0.999);
  });

  it('parses and fits custom formulas safely without eval() (Arrhenius & Curie-Weiss)', () => {
    const compiled = compileCustomFormula('y = a * exp(-b / x) + c');
    expect(compiled.paramNames).toEqual(['a', 'b', 'c']);
    expect(compiled.evaluate(2, [10, 4, 1])).toBeCloseTo(10 * Math.exp(-2) + 1, 8);

    const arrPts = makePoints(
      Array.from({ length: 24 }, (_, i) => {
        const x = 1 + (i / 23) * 9;
        const y = 8 * Math.exp(-2.5 / x) + 0.5;
        return [x, y];
      }),
    );
    const fit = fitCurve(arrPts, 'custom', { customFormula: 'a * exp(-b / x) + c' });
    expect(fit.converged).toBe(true);
    expect(fit.rSquared).toBeGreaterThan(0.999);
    const paramMap = Object.fromEntries(fit.parameters.map((p) => [p.name, p.value]));
    expect(paramMap.a).toBeCloseTo(8, 1);
    expect(paramMap.b).toBeCloseTo(2.5, 1);
    expect(paramMap.c).toBeCloseTo(0.5, 1);
  });

  it('supports inverse-variance weighted linear fitting when error bars are present', () => {
    // Points 0..4 lie exactly on y = 2x + 1 with tight error bar 0.05; point 5 is noisy with huge error bar 20
    const pts = makePoints([
      [1, 3, 0.05],
      [2, 5, 0.05],
      [3, 7, 0.05],
      [4, 9, 0.05],
      [5, 11, 0.05],
      [6, 25, 20.0],
    ]);
    const unweighted = fitCurve(pts, 'linear', { weighted: false });
    const weighted = fitCurve(pts, 'linear', { weighted: true });
    expect(weighted.weighted).toBe(true);
    // Weighted slope should remain very close to true slope 2.0, unlike unweighted
    const wSlope = weighted.parameters[0]!.value;
    const uSlope = unweighted.parameters[0]!.value;
    expect(Math.abs(wSlope - 2)).toBeLessThan(0.05);
    expect(Math.abs(uSlope - 2)).toBeGreaterThan(0.5);
  });
});

describe('Peak finder, resampler, smoother, outlier detector, series math & CSV parser', () => {
  it('detects peaks, refined centers, FWHM, and integrated peak areas', () => {
    const pts = makePoints(
      Array.from({ length: 81 }, (_, i) => {
        const x = (i / 80) * 20;
        const g1 = 10 * Math.exp(-0.5 * ((x - 6) / 0.9) ** 2);
        const g2 = 6 * Math.exp(-0.5 * ((x - 14.5) / 1.2) ** 2);
        return [x, g1 + g2 + 0.5];
      }),
    );

    const peaks = findPeaks(pts, { minProminenceFraction: 0.1 });
    expect(peaks.length).toBe(2);
    expect(peaks[0]!.refinedX).toBeCloseTo(6.0, 1);
    expect(peaks[0]!.fwhm!).toBeCloseTo(2.3548 * 0.9, 1);
    expect(peaks[1]!.refinedX).toBeCloseTo(14.5, 1);
    expect(peaks[1]!.fwhm!).toBeCloseTo(2.3548 * 1.2, 1);
  });

  it('resamples uniformly in linear and log10 space and evaluates at arbitrary X', () => {
    const pts = makePoints(
      Array.from({ length: 12 }, (_, i) => {
        const x = 1 + i * 2;
        return [x, x * x];
      }),
    );
    const linGrid = resampleSeries(pts, { count: 25, method: 'pchip', spacing: 'linear' });
    expect(linGrid.length).toBe(25);
    expect(linGrid[0]!.x).toBeCloseTo(1, 6);
    expect(linGrid[24]!.x).toBeCloseTo(23, 6);

    const logGrid = resampleSeries(pts, { count: 10, method: 'pchip', spacing: 'log10' });
    expect(logGrid.length).toBe(10);
    expect(logGrid[1]!.x / logGrid[0]!.x).toBeCloseTo(logGrid[2]!.x / logGrid[1]!.x, 5);

    const evaluated = evaluateAtX(pts, 5.5);
    expect(Math.abs(evaluated.yInterp! - 30.25)).toBeLessThan(0.15);
    expect(evaluated.dydx!).toBeCloseTo(11, 0);
  });

  it('flags erratic MAD outliers cleanly without false positives on smooth curves', () => {
    const clean = makePoints(
      Array.from({ length: 20 }, (_, i) => [i, Math.sin(i * 0.25) * 10]),
    );
    expect(detectOutliersMad(clean)).toEqual([]);

    const dirty = clean.map((p, idx) => (idx === 10 ? { ...p, y: p.y + 18 } : p));
    const flagged = detectOutliersMad(dirty);
    expect(flagged).toContain('p_10');
    expect(flagged.length).toBe(1);
  });

  it('smooths noisy data via Savitzky-Golay and runs single/two-series math transforms', () => {
    const pts = makePoints(
      Array.from({ length: 21 }, (_, i) => [i + 1, 2 * (i + 1) + (i % 2 === 0 ? 0.4 : -0.4)]),
    );
    const smoothed = smoothSeriesSavitzkyGolay(pts, 7);
    expect(smoothed.length).toBe(21);

    const norm = transformSeriesSingle(pts, 'normalize-01');
    expect(Math.min(...norm.points.map((p) => p.y))).toBeCloseTo(0, 6);
    expect(Math.max(...norm.points.map((p) => p.y))).toBeCloseTo(1, 6);

    const a = makePoints([
      [0, 10],
      [5, 20],
      [10, 30],
    ]);
    const b = makePoints([
      [0, 2],
      [10, 12],
    ]);
    const diff = combineTwoSeries(a, b, 'subtract');
    expect(diff.length).toBe(3);
    expect(diff[1]!.y).toBeCloseTo(20 - 7, 5);
  });

  it('parses comma, tab, and whitespace CSV/TSV tables with headers and error bars', () => {
    const raw = `# Experimental NQR data\nT_K\tinv_T1\ty_err\n10\t120.5\t4.2\n20\t240.0\t6.0\n40\t410.2\t8.5\n`;
    const parsed = parseTabularCsvText(raw);
    expect(parsed.xLabel).toBe('T_K');
    expect(parsed.yLabel).toBe('inv_T1');
    expect(parsed.hasYErr).toBe(true);
    expect(parsed.rows.length).toBe(3);
    expect(parsed.rows[0]).toEqual({ x: 10, y: 120.5, yErr: 4.2 });
  });
});

describe('Fine rotation deskew & auto-contrast image helpers', () => {
  it('rotates an RGBA buffer smoothly and computes auto-contrast for faded images', () => {
    const w = 24;
    const h = 24;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        // Low-contrast faded scan range [95..165]
        const v = x === 12 ? 95 : 165;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }
    const rotated = applyImageEditsToRgba(
      { data, width: w, height: h },
      { ...DEFAULT_IMAGE_EDITS, fineRotationDeg: 5.5 },
    );
    expect(rotated.width).toBe(w);
    expect(rotated.height).toBe(h);

    const auto = computeAutoContrastParams({ data, width: w, height: h });
    expect(auto.contrast).toBeGreaterThan(20);
  });
});

describe('Scientific data input and extrema', () => {
  it('binds powers before signs and accepts signed, right-associative exponents', () => {
    const evaluate = (expr: string) => compileCustomFormula('a * ' + expr).evaluate(2, [1]);
    expect(evaluate('exp(-x^2)')).toBeCloseTo(Math.exp(-4), 12);
    expect(evaluate('(-x)^2')).toBe(4);
    expect(evaluate('x^-2')).toBe(0.25);
    expect(evaluate('-x^2^3')).toBe(-256);
  });

  it('skips missing cells without shifting TSV columns or rejecting real zeros', () => {
    const data = parseTabularCsvText('X,Y\n1,\n,2\n,\n"  ",3\n\t4\t5\n6\t\t7\n0,0');
    expect(data.rows).toEqual([{ x: 0, y: 0 }]);
    expect(data.skippedLines).toBe(6);
  });

  it('counts flat peaks and valleys once and preserves other peaks under the limit', () => {
    const points = makePoints([[0, 0], [1, 2], [2, 2], [3, 0], [4, 1], [5, 0]]);
    const peaks = findPeaks(points, { maxPeaks: 2 });
    expect(peaks.map((p) => p.refinedX)).toEqual([1.5, 4]);
    expect(peaks[0]).toMatchObject({ fwhm: 2, area: 4 });
    const valley = makePoints([[0, 2], [1, 0], [2, 0], [5, 0], [6, 2]]);
    expect(findPeaks(valley, { includeValleys: true })).toMatchObject([
      { kind: 'valley', refinedX: 3, fwhm: 5 },
    ]);
  });
});
