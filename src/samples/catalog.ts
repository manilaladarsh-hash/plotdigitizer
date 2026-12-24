import type { SamplePlotDefinition } from '../types/contracts.ts';
import type { Matrix3x3, PixelPoint } from '../types/domain.ts';
import { buildViridisLuts } from './colormap.ts';

function solveHomography3x3(
  src: ReadonlyArray<{ x: number; y: number }>,
  dst: ReadonlyArray<{ x: number; y: number }>,
): Matrix3x3 {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const x = src[i]!.x;
    const y = src[i]!.y;
    const u = dst[i]!.x;
    const v = dst[i]!.y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const n = 8;
  const M = A.map((row, idx) => [...row, b[idx]!]);
  for (let col = 0; col < n; col++) {
    let pRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r]![col]!) > Math.abs(M[pRow]![col]!)) pRow = r;
    }
    const tmp = M[col]!;
    M[col] = M[pRow]!;
    M[pRow] = tmp;
    const piv = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / piv;
      for (let c = col; c <= n; c++) M[r]![c] = M[r]![c]! - f * M[col]![c]!;
    }
  }
  const h = new Array<number>(9);
  h[8] = 1;
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= M[r]![c]! * h[c]!;
    h[r] = s / M[r]![r]!;
  }
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, h[8]!];
}

export function applyHomographyPoint(H: Matrix3x3, x: number, y: number): PixelPoint {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    px: (H[0] * x + H[1] * y + H[2]) / w,
    py: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

// Analytical ground-truth models shared between SAMPLE_CATALOG and renderer
export const SAMPLE_MODELS = {
  xyGaussian: (x: number) => 8 + 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2)),
  xyExponential: (x: number) => 12 + 80 * Math.exp(-0.32 * x),
  loglogPower: (x: number) => 45 * Math.pow(x, -0.65),
  skewedCurve: (x: number) => 8 + 34 * (1 - Math.exp(-0.35 * x)),
  spectroscopyIntensity: (x: number, y: number) => {
    const ridgeCenter = 3.5 + 0.03 * y;
    const lorentz = 1 / (1 + ((x - ridgeCenter) / 1.1) ** 2);
    const tempEnv = Math.exp(-((y - 52) ** 2) / (2 * 24 ** 2));
    const secondaryPeak =
      0.26 * Math.exp(-((x - 7.5) ** 2) / (2 * 0.9 ** 2) - ((y - 28) ** 2) / (2 * 16 ** 2));
    return Math.max(0, Math.min(1, 0.06 + 0.86 * lorentz * tempEnv + secondaryPeak));
  },
  polarPattern: (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return 2.6 + 5.2 * Math.cos(rad - (20 * Math.PI) / 180) ** 2 + 1.1 * Math.cos(4 * rad);
  },
  dualLogistic: (x: number) => 0.5 + 8.8 / (1 + Math.exp(-0.18 * (x - 24))),
  dualLorentzian: (x: number) => 15 + 165 / (1 + ((x - 24) / 6.5) ** 2),
};

// Exact projective corners for `skewed-photo` (strong ~23% keystone distortion)
export const SKEWED_CORNERS_DATA = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 50 },
  { x: 0, y: 50 },
] as const;

export const SKEWED_CORNERS_PX = [
  { x: 135, y: 488 },
  { x: 742, y: 452 },
  { x: 684, y: 92 },
  { x: 192, y: 118 },
] as const;

export const SKEWED_DATA_TO_PX: Matrix3x3 = solveHomography3x3(SKEWED_CORNERS_DATA, SKEWED_CORNERS_PX);
export const SKEWED_PX_TO_DATA: Matrix3x3 = solveHomography3x3(SKEWED_CORNERS_PX, SKEWED_CORNERS_DATA);

// Non-equilateral Ternary triangle vertices (stretched + tilted to prove 3-vertex barycentric superiority)
export const TERNARY_VERTICES = {
  A: { px: 370, py: 80 },
  B: { px: 100, py: 520 },
  C: { px: 680, py: 490 },
} as const;

export const TERNARY_GROUND_TRUTH: ReadonlyArray<{ a: number; b: number; c: number }> = [
  { a: 75, b: 15, c: 10 },
  { a: 62, b: 22, c: 16 },
  { a: 50, b: 28, c: 22 },
  { a: 40, b: 30, c: 30 },
  { a: 32, b: 28, c: 40 },
  { a: 25, b: 23, c: 52 },
  { a: 20, b: 18, c: 62 },
  { a: 15, b: 12, c: 73 },
  { a: 33.33, b: 33.33, c: 33.34 },
];

export const GROUPED_BAR_DATA = [
  { category: 'Cu-16', control: 42, treated: 68 },
  { category: 'Cu-19', control: 58, treated: 84 },
  { category: 'Cu-22', control: 71, treated: 53 },
  { category: 'Cu-25', control: 36, treated: 77 },
  { category: 'Cu-28', control: 64, treated: 91 },
] as const;

export const LOGLOG_X_POINTS = [1.5, 3, 6, 12, 25, 50, 100, 200, 380, 650] as const;

function buildSampleCatalog(): SamplePlotDefinition[] {
  const viridisLuts = buildViridisLuts(256);

  const xyXs = Array.from({ length: 41 }, (_, i) => Number((i * 0.25).toFixed(2)));
  const skewedXs = Array.from({ length: 21 }, (_, i) => i * 0.5);
  const heatmapSliceXs = Array.from({ length: 21 }, (_, i) => i * 0.5);
  const polarAngles = Array.from({ length: 36 }, (_, i) => i * 10);
  const dualXs = Array.from({ length: 26 }, (_, i) => i * 2);

  return [
    {
      id: 'xy-multicurve',
      title: 'Crossing Gaussian and exponential curves',
      summary:
        'Two intersecting spectra on a gridded linear XY frame for testing CIELAB segmentation, grid removal, crossing separation, and nonlinear curve fitting.',
      plotType: 'xy',
      width: 860,
      height: 560,
      suggestedAxisSystem: {
        id: 'sample-xy-multicurve',
        name: 'Linear XY',
        plotType: 'xy',
        calibrationModel: 'affine',
        noRotation: true,
        pins: [
          { id: 'x1', role: 'x1', px: 110, py: 476, valX: 0, rawInputX: '0' },
          { id: 'x2', role: 'x2', px: 790, py: 476, valX: 10, rawInputX: '10' },
          { id: 'y1', role: 'y1', px: 110, py: 476, valY: 0, rawInputY: '0' },
          { id: 'y2', role: 'y2', px: 110, py: 56, valY: 100, rawInputY: '100' },
        ],
        xScale: { type: 'linear', label: 'Energy', unit: 'eV' },
        yScale: { type: 'linear', label: 'Intensity', unit: 'a.u.' },
        quality: { isValid: true, orthogonalityErrorDeg: 0, rmsPixelError: 0, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Gaussian Peak',
          color: '#0072B2',
          points: xyXs.map((x) => ({ x, y: SAMPLE_MODELS.xyGaussian(x) })),
        },
        {
          name: 'Exponential Decay',
          color: '#D55E00',
          points: xyXs.map((x) => ({ x, y: SAMPLE_MODELS.xyExponential(x) })),
        },
      ],
    },

    {
      id: 'loglog-errorbars',
      title: 'Log-log power law with asymmetric error bars',
      summary:
        'Three-decade logarithmic scaling with distinct circular markers and asymmetric uncertainty whiskers for testing log calibration and error-bar detection.',
      plotType: 'xy',
      width: 860,
      height: 560,
      suggestedAxisSystem: {
        id: 'sample-loglog-errorbars',
        name: 'Log-Log XY',
        plotType: 'xy',
        calibrationModel: 'affine',
        noRotation: true,
        pins: [
          { id: 'x1', role: 'x1', px: 115, py: 476, valX: 1, rawInputX: '1' },
          { id: 'x2', role: 'x2', px: 795, py: 476, valX: 1000, rawInputX: '1000' },
          { id: 'y1', role: 'y1', px: 115, py: 476, valY: 0.1, rawInputY: '0.1' },
          { id: 'y2', role: 'y2', px: 115, py: 56, valY: 100, rawInputY: '100' },
        ],
        xScale: { type: 'log10', label: 'Frequency', unit: 'Hz' },
        yScale: { type: 'log10', label: 'Spectral Density', unit: 'V^2/Hz' },
        quality: { isValid: true, orthogonalityErrorDeg: 0, rmsPixelError: 0, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Power-Law Decay',
          color: '#0072B2',
          points: LOGLOG_X_POINTS.map((x) => {
            const y = SAMPLE_MODELS.loglogPower(x);
            return {
              x,
              y,
              yErrPlus: y * 0.28,
              yErrMinus: y * 0.2,
            };
          }),
        },
      ],
    },

    {
      id: 'skewed-photo',
      title: 'Perspective-keystoned photographed plot',
      summary:
        'Journal figure captured under strong projective perspective distortion where 8-DOF homography achieves sub-0.1% accuracy while affine calibration drifts.',
      plotType: 'xy',
      width: 860,
      height: 580,
      suggestedAxisSystem: {
        id: 'sample-skewed-photo',
        name: 'Homography XY',
        plotType: 'xy',
        calibrationModel: 'homography',
        pins: [
          {
            id: 'c1',
            role: 'corner',
            px: SKEWED_CORNERS_PX[0].x,
            py: SKEWED_CORNERS_PX[0].y,
            valX: 0,
            valY: 0,
            rawInputX: '0',
            rawInputY: '0',
          },
          {
            id: 'c2',
            role: 'corner',
            px: SKEWED_CORNERS_PX[1].x,
            py: SKEWED_CORNERS_PX[1].y,
            valX: 10,
            valY: 0,
            rawInputX: '10',
            rawInputY: '0',
          },
          {
            id: 'c3',
            role: 'corner',
            px: SKEWED_CORNERS_PX[2].x,
            py: SKEWED_CORNERS_PX[2].y,
            valX: 10,
            valY: 50,
            rawInputX: '10',
            rawInputY: '50',
          },
          {
            id: 'c4',
            role: 'corner',
            px: SKEWED_CORNERS_PX[3].x,
            py: SKEWED_CORNERS_PX[3].y,
            valX: 0,
            valY: 50,
            rawInputX: '0',
            rawInputY: '50',
          },
        ],
        xScale: { type: 'linear', label: 'Time', unit: 'ms' },
        yScale: { type: 'linear', label: 'Magnetization', unit: 'mT' },
        homography: SKEWED_PX_TO_DATA,
        inverseHomography: SKEWED_DATA_TO_PX,
        quality: { isValid: true, perspectiveKeystone: 0.23, rmsPixelError: 0, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Recovery Curve',
          color: '#0072B2',
          points: skewedXs.map((x) => ({ x, y: SAMPLE_MODELS.skewedCurve(x) })),
        },
      ],
    },

    {
      id: 'heatmap-spectroscopy',
      title: '2D spectroscopy intensity heatmap',
      summary:
        'Perceptually uniform Viridis 2D frequency-temperature intensity landscape with calibrated right-hand colorbar for 2D grid and 1D line-slice extraction.',
      plotType: 'heatmap',
      width: 880,
      height: 560,
      suggestedAxisSystem: {
        id: 'sample-heatmap-spectroscopy',
        name: 'Spectroscopy Heatmap',
        plotType: 'heatmap',
        calibrationModel: 'affine',
        noRotation: true,
        pins: [
          { id: 'x1', role: 'x1', px: 100, py: 476, valX: 0, rawInputX: '0' },
          { id: 'x2', role: 'x2', px: 680, py: 476, valX: 10, rawInputX: '10' },
          { id: 'y1', role: 'y1', px: 100, py: 476, valY: 0, rawInputY: '0' },
          { id: 'y2', role: 'y2', px: 100, py: 56, valY: 100, rawInputY: '100' },
        ],
        xScale: { type: 'linear', label: 'Frequency', unit: 'MHz' },
        yScale: { type: 'linear', label: 'Temperature', unit: 'K' },
        colorbar: {
          id: 'cb-viridis',
          start: { px: 744, py: 476 },
          end: { px: 744, py: 56 },
          swathWidthPx: 20,
          zMin: 0,
          zMax: 1,
          scale: 'linear',
          colorSpace: 'oklab',
          label: 'Normalized Intensity',
          unit: 'a.u.',
          maxDeltaE: 15,
          lutRgb: viridisLuts.lutRgb,
          lutLab: viridisLuts.lutLab,
          lutOklab: viridisLuts.lutOklab,
          isMonotonic: true,
          warnings: [],
        },
        quality: { isValid: true, orthogonalityErrorDeg: 0, rmsPixelError: 0, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Line Cut at T = 50 K',
          color: '#0072B2',
          points: heatmapSliceXs.map((x) => ({
            x,
            y: 50,
            z: SAMPLE_MODELS.spectroscopyIntensity(x, 50),
          })),
        },
      ],
    },

    {
      id: 'grouped-bars',
      title: 'Grouped vertical bar chart',
      summary:
        'Five categorical sample groups comparing Control and Treated measurements against a calibrated zero baseline.',
      plotType: 'bar',
      width: 860,
      height: 540,
      suggestedAxisSystem: {
        id: 'sample-grouped-bars',
        name: 'Vertical Bar',
        plotType: 'bar',
        calibrationModel: 'affine',
        barOrientation: 'vertical',
        barRotated: false,
        pins: [
          { id: 'b1', role: 'barBase', px: 110, py: 456, valY: 0, rawInputY: '0' },
          { id: 'b2', role: 'barTop', px: 110, py: 76, valY: 100, rawInputY: '100' },
        ],
        xScale: { type: 'linear', label: 'Sample Group' },
        yScale: { type: 'linear', label: 'Yield', unit: '%' },
        quality: { isValid: true, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Control',
          color: '#0072B2',
          points: GROUPED_BAR_DATA.map((d, i) => ({ x: i + 1, y: d.control })),
        },
        {
          name: 'Treated',
          color: '#009E73',
          points: GROUPED_BAR_DATA.map((d, i) => ({ x: i + 1, y: d.treated })),
        },
      ],
    },

    {
      id: 'polar-pattern',
      title: 'Polar anisotropy radiation pattern',
      summary:
        'Concentric polar coordinate chart with 30 degree spokes and a smooth angular response profile for validating radial and angular calibration.',
      plotType: 'polar',
      width: 680,
      height: 640,
      suggestedAxisSystem: {
        id: 'sample-polar-pattern',
        name: 'Polar Axes',
        plotType: 'polar',
        calibrationModel: 'affine',
        polarDirection: 'ccw',
        polarAngleUnit: 'deg',
        polarRadialScale: 'linear',
        pins: [
          { id: 'po', role: 'polarOrigin', px: 340, py: 320, valX: 0, valY: 0 },
          { id: 'p1', role: 'polarP1', px: 460, py: 320, valX: 5, valY: 0, rawInputX: '5', rawInputY: '0' },
          { id: 'p2', role: 'polarP2', px: 340, py: 80, valX: 10, valY: 90, rawInputX: '10', rawInputY: '90' },
        ],
        xScale: { type: 'linear', label: 'Radius', unit: 'dB' },
        yScale: { type: 'linear', label: 'Azimuth', unit: 'deg' },
        quality: { isValid: true, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Anisotropy Gain',
          color: '#0072B2',
          points: polarAngles.map((deg) => ({ x: SAMPLE_MODELS.polarPattern(deg), y: deg })),
        },
      ],
    },

    {
      id: 'ternary-phase',
      title: 'Non-equilateral ternary phase diagram',
      summary:
        'Stretched and slightly tilted three-component phase triangle demonstrating exact 3-vertex barycentric calibration.',
      plotType: 'ternary',
      width: 760,
      height: 620,
      suggestedAxisSystem: {
        id: 'sample-ternary-phase',
        name: 'Ternary Phase',
        plotType: 'ternary',
        calibrationModel: 'affine',
        ternaryOrientation: 'ccw',
        ternaryRangeSum: 100,
        pins: [
          { id: 'ta', role: 'ternaryA', px: TERNARY_VERTICES.A.px, py: TERNARY_VERTICES.A.py, valX: 100, valY: 0, valZ: 0 },
          { id: 'tb', role: 'ternaryB', px: TERNARY_VERTICES.B.px, py: TERNARY_VERTICES.B.py, valX: 0, valY: 100, valZ: 0 },
          { id: 'tc', role: 'ternaryC', px: TERNARY_VERTICES.C.px, py: TERNARY_VERTICES.C.py, valX: 0, valY: 0, valZ: 100 },
        ],
        xScale: { type: 'linear', label: 'Phase A', unit: 'mol%' },
        yScale: { type: 'linear', label: 'Phase B', unit: 'mol%' },
        quality: { isValid: true, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Phase Boundary',
          color: '#D55E00',
          points: TERNARY_GROUND_TRUTH.map((p) => ({ x: p.a, y: p.b, z: p.c })),
        },
      ],
    },

    {
      id: 'dual-panel-inset',
      title: 'Dual-Y logistic and Lorentzian response',
      summary:
        'Coupled left and right vertical scales sharing a common horizontal axis for testing Dual-Y calibration and simultaneous sigmoid and peak fitting.',
      plotType: 'xy',
      width: 860,
      height: 560,
      suggestedAxisSystem: {
        id: 'sample-dual-panel-inset',
        name: 'Primary Left Y',
        plotType: 'xy',
        calibrationModel: 'affine',
        noRotation: true,
        pins: [
          { id: 'x1', role: 'x1', px: 105, py: 478, valX: 0, rawInputX: '0' },
          { id: 'x2', role: 'x2', px: 755, py: 478, valX: 50, rawInputX: '50' },
          { id: 'y1', role: 'y1', px: 105, py: 478, valY: 0, rawInputY: '0' },
          { id: 'y2', role: 'y2', px: 105, py: 58, valY: 10, rawInputY: '10' },
        ],
        xScale: { type: 'linear', label: 'Temperature', unit: 'K' },
        yScale: { type: 'linear', label: 'Conductance', unit: 'mS' },
        quality: { isValid: true, orthogonalityErrorDeg: 0, rmsPixelError: 0, warnings: [] },
      },
      groundTruthSeries: [
        {
          name: 'Conductance (Left Y)',
          color: '#0072B2',
          points: dualXs.map((x) => ({ x, y: SAMPLE_MODELS.dualLogistic(x) })),
        },
        {
          name: 'Susceptibility (Right Y)',
          color: '#D55E00',
          points: dualXs.map((x) => ({ x, y: SAMPLE_MODELS.dualLorentzian(x) })),
        },
      ],
    },
  ];
}

export const SAMPLE_CATALOG: SamplePlotDefinition[] = buildSampleCatalog();
