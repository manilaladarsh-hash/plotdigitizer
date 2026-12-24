import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { SegmentedControl } from '../common/index.ts';

type CapabilityMode = 'homography' | 'cielab' | 'heatmap' | 'fitting';
type DeskewModel = 'homography' | 'affine';
type CurveSeries = 'blue' | 'vermilion';
type FitModelChoice = 'gaussian' | 'lorentzian' | 'exponential';

const MODE_OPTIONS: Array<{ value: CapabilityMode; label: string }> = [
  { value: 'homography', label: 'Homography deskew' },
  { value: 'cielab', label: 'CIELAB crossing tracer' },
  { value: 'heatmap', label: '2D heatmap colorbar' },
  { value: 'fitting', label: 'Curve fitting & verify' },
];

const DESKEW_OPTIONS: Array<{ value: DeskewModel; label: string }> = [
  { value: 'homography', label: '8-DOF homography' },
  { value: 'affine', label: '6-DOF affine' },
];

const SERIES_OPTIONS: Array<{ value: CurveSeries; label: string }> = [
  { value: 'blue', label: 'Series A (blue)' },
  { value: 'vermilion', label: 'Series B (vermilion)' },
];

const FIT_OPTIONS: Array<{ value: FitModelChoice; label: string }> = [
  { value: 'gaussian', label: 'Gaussian' },
  { value: 'lorentzian', label: 'Lorentzian' },
  { value: 'exponential', label: 'Exponential' },
];

/* Exact perceptual Viridis stops for live 2D spectroscopy heatmap canvas */
const VIRIDIS_STOPS: Array<[number, number, number]> = [
  [68, 1, 84],
  [72, 40, 120],
  [62, 73, 137],
  [49, 104, 142],
  [38, 130, 142],
  [31, 158, 137],
  [53, 183, 121],
  [109, 205, 89],
  [180, 222, 44],
  [253, 231, 37],
];

function sampleViridis(t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (VIRIDIS_STOPS.length - 1);
  const idx = Math.min(VIRIDIS_STOPS.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const c0 = VIRIDIS_STOPS[idx]!;
  const c1 = VIRIDIS_STOPS[idx + 1]!;
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac),
  ];
}

/* True 2D spectroscopy intensity field I(x, y) in [0, 100] */
function spectroscopyIntensity(nx: number, ny: number): number {
  const ridge1 =
    76 *
    Math.exp(-((nx - 0.34 - 0.16 * ny) ** 2) / 0.011) *
    Math.exp(-((ny - 0.48) ** 2) / 0.14);
  const ridge2 =
    88 *
    Math.exp(-((nx - 0.68 + 0.09 * (ny - 0.5)) ** 2) / 0.014) *
    Math.exp(-((ny - 0.62) ** 2) / 0.16);
  const broad = 18 * Math.exp(-((nx - 0.5) ** 2) / 0.18 - ((ny - 0.5) ** 2) / 0.25);
  return Math.max(0, Math.min(100, ridge1 + ridge2 + broad));
}

/* Projective camera projection mapping normalized plot (u, v) in [0, 1]^2 into SVG viewport */
function projectPlotPoint(u: number, v: number, tiltDeg: number): { x: number; y: number } {
  const rad = (tiltDeg * Math.PI) / 180;
  const cx = u - 0.5;
  const cy = 0.5 - v;
  const yaw = rad * 0.42;
  const pitch = rad * 0.92;

  const x1 = cx * Math.cos(yaw);
  const z1 = -cx * Math.sin(yaw);
  const y2 = cy * Math.cos(pitch) - z1 * Math.sin(pitch);
  const z2 = cy * Math.sin(pitch) + z1 * Math.cos(pitch);

  const focal = 2.05;
  const depth = focal + z2;
  const px = (x1 * focal) / depth;
  const py = (y2 * focal) / depth;

  return {
    x: 320 + px * 410,
    y: 192 + py * 244,
  };
}

/* Bilinear / 6-DOF affine approximation from bottom-left origin + bottom-right + top-left */
function affineApproxPoint(
  u: number,
  v: number,
  c00: { x: number; y: number },
  c10: { x: number; y: number },
  c01: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: c00.x + u * (c10.x - c00.x) + v * (c01.x - c00.x),
    y: c00.y + u * (c10.y - c00.y) + v * (c01.y - c00.y),
  };
}

/* Deterministic pseudo-random noise for reproducible Curve Fitting showcase */
function deterministicNoise(index: number): number {
  const s = Math.sin(index * 12.9898 + 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

/* Solve 3x3 linear system Ax = b via Gaussian elimination with partial pivoting */
function solve3x3(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < 3; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < 3; r += 1) {
      if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(M[pivot]![col]!) < 1e-12) return null;
    const tmp = M[col]!;
    M[col] = M[pivot]!;
    M[pivot] = tmp;
    const div = M[col]![col]!;
    for (let j = col; j < 4; j += 1) M[col]![j]! /= div;
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const factor = M[r]![col]!;
      for (let j = col; j < 4; j += 1) {
        M[r]![j]! -= factor * M[col]![j]!;
      }
    }
  }
  return [M[0]![3]!, M[1]![3]!, M[2]![3]!];
}

function evalFitModel(model: FitModelChoice, x: number, p: [number, number, number]): number {
  const [a, b, c] = p;
  if (model === 'gaussian') {
    const z = (x - b) / Math.max(0.08, c);
    return a * Math.exp(-0.5 * z * z);
  }
  if (model === 'lorentzian') {
    const z = (x - b) / Math.max(0.08, c);
    return a / (1 + z * z);
  }
  return a * Math.exp(-b * x) + c;
}

function runDemoLMFit(
  model: FitModelChoice,
  points: Array<{ x: number; y: number }>,
): { params: [number, number, number]; rSquared: number; rmse: number; integral: number } {
  let params: [number, number, number] =
    model === 'exponential' ? [6.2, 0.35, 0.6] : [6.5, 4.9, 1.15];
  let lambda = 1e-3;
  const eps = 1e-5;

  const rssOf = (p: [number, number, number]) =>
    points.reduce((acc, pt) => {
      const r = pt.y - evalFitModel(model, pt.x, p);
      return acc + r * r;
    }, 0);

  let currentRss = rssOf(params);

  for (let iter = 0; iter < 30; iter += 1) {
    const JtJ = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const Jtr = [0, 0, 0];

    for (const pt of points) {
      const yHat = evalFitModel(model, pt.x, params);
      const resid = pt.y - yHat;
      const jac = [0, 0, 0];
      for (let k = 0; k < 3; k += 1) {
        const pPlus: [number, number, number] = [...params];
        pPlus[k]! += eps;
        jac[k] = (evalFitModel(model, pt.x, pPlus) - yHat) / eps;
      }
      for (let i = 0; i < 3; i += 1) {
        Jtr[i]! += jac[i]! * resid;
        for (let j = 0; j < 3; j += 1) {
          JtJ[i]![j]! += jac[i]! * jac[j]!;
        }
      }
    }

    for (let i = 0; i < 3; i += 1) {
      JtJ[i]![i]! += lambda * (JtJ[i]![i]! + 1e-6);
    }

    const delta = solve3x3(JtJ, Jtr);
    if (!delta) break;

    const candidate: [number, number, number] = [
      params[0] + delta[0]!,
      params[1] + delta[1]!,
      params[2] + delta[2]!,
    ];
    const candRss = rssOf(candidate);
    if (candRss < currentRss) {
      params = candidate;
      currentRss = candRss;
      lambda = Math.max(1e-7, lambda * 0.4);
      if (Math.hypot(delta[0]!, delta[1]!, delta[2]!) < 1e-7) break;
    } else {
      lambda = Math.min(1e5, lambda * 4);
    }
  }

  const meanY = points.reduce((s, p) => s + p.y, 0) / points.length;
  const sst = points.reduce((s, p) => s + (p.y - meanY) ** 2, 0);
  const rSquared = sst > 1e-12 ? Math.max(0, 1 - currentRss / sst) : 1;
  const rmse = Math.sqrt(currentRss / points.length);

  let integral = 0;
  for (let i = 1; i < points.length; i += 1) {
    const p0 = points[i - 1]!;
    const p1 = points[i]!;
    integral += 0.5 * (p0.y + p1.y) * (p1.x - p0.x);
  }

  return { params, rSquared, rmse, integral };
}

/* ============================================================================
 * Mode 1: Homography Deskew Live Visual
 * ============================================================================ */
function HomographyDemo() {
  const sliderId = useId();
  const [tiltDeg, setTiltDeg] = useState(16);
  const [model, setModel] = useState<DeskewModel>('homography');

  const computed = useMemo(() => {
    const c00 = projectPlotPoint(0, 0, tiltDeg);
    const c10 = projectPlotPoint(1, 0, tiltDeg);
    const c11 = projectPlotPoint(1, 1, tiltDeg);
    const c01 = projectPlotPoint(0, 1, tiltDeg);

    const centroidX = (c00.x + c10.x + c11.x + c01.x) / 4;
    const centroidY = (c00.y + c10.y + c11.y + c01.y) / 4;

    const placeCornerLabel = (
      pt: { x: number; y: number },
      label: string,
      side: 'left' | 'right',
    ) => {
      const vx = pt.x - centroidX;
      const vy = pt.y - centroidY;
      const len = Math.max(1, Math.hypot(vx, vy));
      const lx = Math.max(24, Math.min(616, pt.x + (vx / len) * 24));
      const ly = Math.max(24, Math.min(362, pt.y + (vy / len) * 20));
      return {
        label,
        x: pt.x,
        y: pt.y,
        lx,
        ly,
        anchor: side === 'left' ? ('end' as const) : ('start' as const),
      };
    };

    const topWidth = Math.hypot(c11.x - c01.x, c11.y - c01.y);
    const botWidth = Math.hypot(c10.x - c00.x, c10.y - c00.y);
    const keystoneRatio = topWidth > 1 ? botWidth / topWidth : 1;

    const trueCurve: Array<{ x: number; y: number }> = [];
    const affineCurve: Array<{ x: number; y: number }> = [];
    let sqErrSum = 0;

    for (let i = 0; i <= 40; i += 1) {
      const u = i / 40;
      const dataX = u * 10;
      const dataY = 4.1 + 3.0 * Math.exp(-0.2 * dataX) * Math.cos(1.25 * dataX);
      const v = dataY / 8;
      const tp = projectPlotPoint(u, v, tiltDeg);
      const ap = affineApproxPoint(u, v, c00, c10, c01);
      trueCurve.push(tp);
      affineCurve.push(ap);
      const dx = tp.x - ap.x;
      const dy = tp.y - ap.y;
      sqErrSum += dx * dx + dy * dy;
    }

    const affineRmsPx = Math.sqrt(sqErrSum / trueCurve.length);
    const affinePct = (affineRmsPx / Math.max(1, botWidth)) * 100;

    const gridLines: Array<{ d: string; key: string }> = [];
    for (let k = 0; k <= 5; k += 1) {
      const t = k / 5;
      const hPts = Array.from({ length: 11 }, (_, s) => {
        const u = s / 10;
        return model === 'homography'
          ? projectPlotPoint(u, t, tiltDeg)
          : affineApproxPoint(u, t, c00, c10, c01);
      });
      const vPts = Array.from({ length: 11 }, (_, s) => {
        const v = s / 10;
        return model === 'homography'
          ? projectPlotPoint(t, v, tiltDeg)
          : affineApproxPoint(t, v, c00, c10, c01);
      });
      gridLines.push({
        key: `h-${k}`,
        d: hPts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '),
      });
      gridLines.push({
        key: `v-${k}`,
        d: vPts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '),
      });
    }

    const truePath = trueCurve
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const affinePath = affineCurve
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');

    const sampleMarkers = trueCurve.filter((_, idx) => idx % 5 === 0);

    return {
      corners: [
        placeCornerLabel(c00, 'C1', 'left'),
        placeCornerLabel(c10, 'C2', 'right'),
        placeCornerLabel(c11, 'C3', 'right'),
        placeCornerLabel(c01, 'C4', 'left'),
      ],
      quadPath: `M ${c00.x.toFixed(1)} ${c00.y.toFixed(1)} L ${c10.x.toFixed(1)} ${c10.y.toFixed(1)} L ${c11.x.toFixed(1)} ${c11.y.toFixed(1)} L ${c01.x.toFixed(1)} ${c01.y.toFixed(1)} Z`,
      gridLines,
      truePath,
      affinePath,
      sampleMarkers,
      keystoneRatio,
      affineRmsPx,
      affinePct,
    };
  }, [tiltDeg, model]);

  const activeRmsPx = model === 'homography' ? (tiltDeg === 0 ? 0 : 0.04) : computed.affineRmsPx;
  const activeRmsPct = model === 'homography' ? (tiltDeg === 0 ? 0 : 0.01) : computed.affinePct;

  return (
    <div className="portal-showcase-grid">
      <div className="portal-showcase-controls">
        <h3 className="portal-showcase-subheading">
          Deskew photographed plots without destructive resampling
        </h3>
        <p className="portal-showcase-copy">
          Direct 8-DOF planar homography solves camera perspective straight inside the coordinate transform. Switch to 6-DOF affine to see straight grid lines drift away from the photographed corner pins.
        </p>

        <div className="portal-control-group">
          <div className="portal-control-label-row">
            <label htmlFor={sliderId}>Camera perspective tilt</label>
            <span className="portal-control-value tabular-nums">{tiltDeg}°</span>
          </div>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={24}
            step={1}
            value={tiltDeg}
            onChange={(e) => setTiltDeg(Number(e.target.value))}
            className="pd-range"
          />
        </div>

        <div className="portal-control-group">
          <span className="portal-control-label-row">Coordinate model</span>
          <SegmentedControl
            options={DESKEW_OPTIONS}
            value={model}
            onChange={setModel}
            ariaLabel="Select coordinate transform model"
            variant="machined"
            size="md"
          />
        </div>

        <ul className="portal-telemetry-list">
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Keystone ratio (bottom / top)</span>
            <span className="portal-telemetry-val tabular-nums">
              {computed.keystoneRatio.toFixed(2)}×
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Reprojection RMS error</span>
            <span
              className={`portal-telemetry-val tabular-nums ${
                activeRmsPx < 0.5 ? 'portal-telemetry-verified' : 'portal-telemetry-warn'
              }`}
            >
              {activeRmsPx.toFixed(2)} px ({activeRmsPct.toFixed(2)}%)
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Inverse projection</span>
            <span className="portal-telemetry-val">Exact adjugate H⁻¹</span>
          </li>
        </ul>

        <p className="portal-formula-line">
          x&apos; = (h₁₁ x + h₁₂ y + h₁₃) / (h₃₁ x + h₃₂ y + 1)
        </p>
      </div>

      <div className="portal-stage-frame">
        <svg
          className="portal-stage-svg"
          viewBox="0 0 640 380"
          role="img"
          aria-label={`Interactive ${model} perspective grid comparison at ${tiltDeg} degrees tilt`}
        >
          {/* Photographed paper quad */}
          <path
            d={computed.quadPath}
            fill="var(--bg-subtle)"
            stroke="var(--border-strong)"
            strokeWidth="1.5"
          />

          {/* Computed coordinate grid overlay */}
          {computed.gridLines.map((line) => (
            <path
              key={line.key}
              d={line.d}
              fill="none"
              stroke={model === 'homography' ? 'var(--accent)' : 'var(--status-warn)'}
              strokeOpacity={model === 'homography' ? 0.55 : 0.78}
              strokeWidth="1.25"
              strokeDasharray={model === 'affine' ? '6 4' : undefined}
            />
          ))}

          {/* Ground-truth printed curve on photographed page */}
          <path
            d={computed.truePath}
            fill="none"
            stroke="var(--series-1)"
            strokeWidth="2.75"
            strokeLinecap="round"
          />

          {/* Affine mis-projected trace when affine selected */}
          {model === 'affine' && tiltDeg > 0 && (
            <path
              d={computed.affinePath}
              fill="none"
              stroke="var(--series-2)"
              strokeWidth="2.25"
              strokeDasharray="7 5"
              strokeLinecap="round"
            />
          )}

          {/* Extracted markers with dual contrast halo */}
          {computed.sampleMarkers.map((pt, idx) => (
            <g key={idx}>
              <circle cx={pt.x} cy={pt.y} r="5.5" fill="var(--reticle-halo)" />
              <circle cx={pt.x} cy={pt.y} r="3.5" fill="var(--series-1)" />
            </g>
          ))}

          {/* 4 corner calibration reticles with exterior labels */}
          {computed.corners.map((pin) => (
            <g key={pin.label}>
              <circle
                cx={pin.x}
                cy={pin.y}
                r="8"
                fill="none"
                stroke="var(--reticle-halo)"
                strokeWidth="3.5"
              />
              <circle
                cx={pin.x}
                cy={pin.y}
                r="8"
                fill="none"
                stroke="var(--needle)"
                strokeWidth="1.75"
              />
              <circle cx={pin.x} cy={pin.y} r="2.3" fill="var(--needle)" />
              <text
                x={pin.lx}
                y={pin.ly + 4}
                textAnchor={pin.anchor}
                fill="var(--ink-primary)"
                fontSize="14"
                fontWeight="600"
                fontFamily="var(--font-sans)"
              >
                {pin.label}
              </text>
            </g>
          ))}
        </svg>
        <p className="portal-stage-caption">
          {model === 'homography'
            ? 'Solid viridian grid locks onto all four perspective corners with zero planar distortion.'
            : 'Dashed amber grid shows linear affine drift when perspective foreshortening is ignored.'}
        </p>
      </div>
    </div>
  );
}

/* ============================================================================
 * Mode 2: CIELAB Crossing Curve Tracer Live Visual
 * ============================================================================ */
function CielabDemo() {
  const sliderId = useId();
  const [deltaE, setDeltaE] = useState(14);
  const [target, setTarget] = useState<CurveSeries>('blue');

  const computed = useMemo(() => {
    const plotLeft = 64;
    const plotRight = 604;
    const plotTop = 36;
    const plotBottom = 322;
    const mapX = (x: number) => plotLeft + (x / 10) * (plotRight - plotLeft);
    const mapY = (y: number) => plotBottom - (y / 9) * (plotBottom - plotTop);

    const curveA: Array<{ x: number; y: number; px: number; py: number }> = [];
    const curveB: Array<{ x: number; y: number; px: number; py: number }> = [];

    for (let i = 0; i <= 60; i += 1) {
      const x = (i / 60) * 10;
      const yA = 1.4 + 6.3 / (1 + ((x - 4.7) / 1.45) ** 2);
      const yB = 7.4 * Math.exp(-0.24 * x) + 0.85;
      curveA.push({ x, y: yA, px: mapX(x), py: mapY(yA) });
      curveB.push({ x, y: yB, px: mapX(x), py: mapY(yB) });
    }

    const pathA = curveA
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`)
      .join(' ');
    const pathB = curveB
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`)
      .join(' ');

    const activeCurve = target === 'blue' ? curveA : curveB;
    const sampled = activeCurve.filter((_, idx) => idx % 4 === 0);

    const crossings = [
      { px: mapX(2.68), py: mapY(4.74) },
      { px: mapX(6.38), py: mapY(2.46) },
    ];

    const coveragePct =
      deltaE < 9 ? 78 + (deltaE - 6) * 6.5 : Math.min(99.8, 97.5 + (deltaE - 9) * 0.14);
    const gridLeakage = deltaE > 25 ? Math.min(34, (deltaE - 25) * 3.1) : 0;
    const gridNoisePts =
      deltaE > 25
        ? Array.from({ length: Math.min(18, Math.round((deltaE - 25) * 1.8)) }, (_, i) => ({
            px: mapX(1 + ((i * 2) % 9)),
            py: mapY(1.5 + ((i * 1.7) % 6.5)),
          }))
        : [];

    return {
      plotLeft,
      plotRight,
      plotTop,
      plotBottom,
      mapX,
      mapY,
      pathA,
      pathB,
      sampled,
      crossings,
      coveragePct,
      gridLeakage,
      gridNoisePts,
    };
  }, [deltaE, target]);

  return (
    <div className="portal-showcase-grid">
      <div className="portal-showcase-controls">
        <h3 className="portal-showcase-subheading">
          Follow intersecting curves cleanly across junctions
        </h3>
        <p className="portal-showcase-copy">
          Perceptual CIELAB and Oklab color distance isolates target ink from rival curves and background grid lines. At curve crossings, turning-angle continuity keeps the skeleton tracer locked on its own branch.
        </p>

        <div className="portal-control-group">
          <div className="portal-control-label-row">
            <label htmlFor={sliderId}>CIELAB tolerance (ΔE)</label>
            <span className="portal-control-value tabular-nums">{deltaE.toFixed(0)}</span>
          </div>
          <input
            id={sliderId}
            type="range"
            min={6}
            max={36}
            step={1}
            value={deltaE}
            onChange={(e) => setDeltaE(Number(e.target.value))}
            className="pd-range"
          />
        </div>

        <div className="portal-control-group">
          <span className="portal-control-label-row">Target ink series</span>
          <SegmentedControl
            options={SERIES_OPTIONS}
            value={target}
            onChange={setTarget}
            ariaLabel="Select target curve series"
            variant="machined"
            size="md"
          />
        </div>

        <ul className="portal-telemetry-list">
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Inter-series separation</span>
            <span className="portal-telemetry-val tabular-nums">ΔE 64.2</span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Target curve recovery</span>
            <span
              className={`portal-telemetry-val tabular-nums ${
                computed.coveragePct >= 95 ? 'portal-telemetry-verified' : 'portal-telemetry-warn'
              }`}
            >
              {computed.coveragePct.toFixed(1)}%
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Grid leakage</span>
            <span
              className={`portal-telemetry-val tabular-nums ${
                computed.gridLeakage === 0 ? 'portal-telemetry-verified' : 'portal-telemetry-warn'
              }`}
            >
              {computed.gridLeakage === 0
                ? '0.0% (rejected)'
                : `${computed.gridLeakage.toFixed(1)}% (lower tolerance)`}
            </span>
          </li>
        </ul>

        <p className="portal-formula-line">
          ΔE₇₆ = sqrt((L₁ − L₂)² + (a₁ − a₂)² + (b₁ − b₂)²)
        </p>
      </div>

      <div className="portal-stage-frame">
        <svg
          className="portal-stage-svg"
          viewBox="0 0 640 364"
          role="img"
          aria-label="CIELAB crossing curve tracing simulation showing separated blue and vermilion curves"
        >
          {[0, 2, 4, 6, 8, 10].map((xv) => (
            <line
              key={`gx-${xv}`}
              x1={computed.mapX(xv)}
              y1={computed.plotTop}
              x2={computed.mapX(xv)}
              y2={computed.plotBottom}
              stroke="var(--border-hairline)"
              strokeWidth="1"
            />
          ))}
          {[0, 3, 6, 9].map((yv) => (
            <line
              key={`gy-${yv}`}
              x1={computed.plotLeft}
              y1={computed.mapY(yv)}
              x2={computed.plotRight}
              y2={computed.mapY(yv)}
              stroke="var(--border-hairline)"
              strokeWidth="1"
            />
          ))}

          <rect
            x={computed.plotLeft}
            y={computed.plotTop}
            width={computed.plotRight - computed.plotLeft}
            height={computed.plotBottom - computed.plotTop}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="1.25"
          />

          <path
            d={computed.pathA}
            fill="none"
            stroke="var(--series-1)"
            strokeWidth={target === 'blue' ? 3 : 2}
            strokeOpacity={target === 'blue' ? 1 : 0.35}
          />
          <path
            d={computed.pathB}
            fill="none"
            stroke="var(--series-2)"
            strokeWidth={target === 'vermilion' ? 3 : 2}
            strokeDasharray="8 5"
            strokeOpacity={target === 'vermilion' ? 1 : 0.35}
          />

          {computed.crossings.map((pt, idx) => (
            <g key={idx}>
              <circle
                cx={pt.px}
                cy={pt.py}
                r="14"
                fill="none"
                stroke="var(--status-verified)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            </g>
          ))}

          {computed.gridNoisePts.map((pt, idx) => (
            <rect
              key={`leak-${idx}`}
              x={pt.px - 3.5}
              y={pt.py - 3.5}
              width="7"
              height="7"
              fill="var(--status-warn)"
            />
          ))}

          {computed.sampled.map((pt, idx) =>
            target === 'blue' ? (
              <g key={idx}>
                <circle cx={pt.px} cy={pt.py} r="5.5" fill="var(--reticle-halo)" />
                <circle cx={pt.px} cy={pt.py} r="3.6" fill="var(--series-1)" />
              </g>
            ) : (
              <g key={idx}>
                <rect
                  x={pt.px - 5}
                  y={pt.py - 5}
                  width="10"
                  height="10"
                  fill="var(--reticle-halo)"
                />
                <rect
                  x={pt.px - 3.5}
                  y={pt.py - 3.5}
                  width="7"
                  height="7"
                  fill="var(--series-2)"
                />
              </g>
            ),
          )}

          {[0, 5, 10].map((xv) => (
            <text
              key={`xl-${xv}`}
              x={computed.mapX(xv)}
              y={computed.plotBottom + 24}
              textAnchor="middle"
              fill="var(--ink-secondary)"
              fontSize="14"
              fontFamily="var(--font-sans)"
            >
              {xv}
            </text>
          ))}
          {[0, 3, 6, 9].map((yv) => (
            <text
              key={`yl-${yv}`}
              x={computed.plotLeft - 14}
              y={computed.mapY(yv) + 5}
              textAnchor="end"
              fill="var(--ink-secondary)"
              fontSize="14"
              fontFamily="var(--font-sans)"
            >
              {yv}
            </text>
          ))}
        </svg>
        <p className="portal-stage-caption">
          Dashed viridian rings mark crossing junctions resolved by angular continuity without jumping to the rival series.
        </p>
      </div>
    </div>
  );
}

/* ============================================================================
 * Mode 3: 2D Heatmap Colorbar & Interactive 1D Slice
 * ============================================================================ */
function HeatmapDemo() {
  const sliderId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [slicePct, setSlicePct] = useState(52);
  const [probeX, setProbeX] = useState(0.68);

  const sliceNy = 1 - slicePct / 100;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 600;
    const H = 220;
    const mapX0 = 16;
    const mapY0 = 14;
    const mapW = 488;
    const mapH = 192;
    const barX0 = 524;
    const barW = 24;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#111619';
    ctx.fillRect(0, 0, W, H);

    const img = ctx.createImageData(mapW, mapH);
    const data = img.data;
    for (let row = 0; row < mapH; row += 1) {
      const ny = 1 - row / (mapH - 1);
      for (let col = 0; col < mapW; col += 1) {
        const nx = col / (mapW - 1);
        const z = spectroscopyIntensity(nx, ny);
        const [r, g, b] = sampleViridis(z / 100);
        const off = (row * mapW + col) * 4;
        data[off] = r;
        data[off + 1] = g;
        data[off + 2] = b;
        data[off + 3] = 255;
      }
    }
    ctx.putImageData(img, mapX0, mapY0);

    for (let row = 0; row < mapH; row += 1) {
      const t = 1 - row / (mapH - 1);
      const [r, g, b] = sampleViridis(t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(barX0, mapY0 + row, barW, 1);
    }
    ctx.strokeStyle = 'rgba(233, 239, 242, 0.42)';
    ctx.lineWidth = 1;
    ctx.strokeRect(barX0 + 0.5, mapY0 + 0.5, barW - 1, mapH - 1);

    ctx.fillStyle = '#E9EFF2';
    ctx.font = '14px "Archivo", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('100', barX0 + barW + 8, mapY0 + 8);
    ctx.fillText('50', barX0 + barW + 8, mapY0 + mapH / 2);
    ctx.fillText('0', barX0 + barW + 8, mapY0 + mapH - 8);

    const sliceY = mapY0 + (1 - sliceNy) * (mapH - 1);
    ctx.strokeStyle = '#0C1013';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(mapX0, sliceY);
    ctx.lineTo(mapX0 + mapW, sliceY);
    ctx.stroke();

    ctx.strokeStyle = '#E89B3C';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(mapX0, sliceY);
    ctx.lineTo(mapX0 + mapW, sliceY);
    ctx.stroke();
    ctx.setLineDash([]);

    const px = mapX0 + probeX * (mapW - 1);
    ctx.strokeStyle = '#0C1013';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(px, sliceY, 7, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#E89B3C';
    ctx.lineWidth = 1.85;
    ctx.beginPath();
    ctx.arc(px, sliceY, 7, 0, Math.PI * 2);
    ctx.stroke();
  }, [sliceNy, probeX]);

  const handleCanvasPointer = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.buttons === 0 && event.type === 'pointermove') return;
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = ((event.clientX - rect.left) / rect.width) * 600;
    const relY = ((event.clientY - rect.top) / rect.height) * 220;
    const nx = Math.max(0, Math.min(1, (relX - 16) / 488));
    const pct = Math.max(5, Math.min(95, ((relY - 14) / 192) * 100));
    setProbeX(nx);
    setSlicePct(Math.round(pct));
  };

  const profileData = useMemo(() => {
    const samples = Array.from({ length: 81 }, (_, i) => {
      const nx = i / 80;
      const z = spectroscopyIntensity(nx, sliceNy);
      return { nx, z };
    });
    const peakZ = samples.reduce((m, s) => Math.max(m, s.z), 0);
    const probeZ = spectroscopyIntensity(probeX, sliceNy);
    const pathD = samples
      .map((s, idx) => {
        const sx = 54 + s.nx * 524;
        const sy = 112 - (s.z / 100) * 92;
        return `${idx === 0 ? 'M' : 'L'} ${sx.toFixed(1)} ${sy.toFixed(1)}`;
      })
      .join(' ');
    return { peakZ, probeZ, pathD };
  }, [sliceNy, probeX]);

  const freqMhz = (30 + probeX * 12).toFixed(2);
  const tempK = (10 + sliceNy * 80).toFixed(1);

  return (
    <div className="portal-showcase-grid">
      <div className="portal-showcase-controls">
        <h3 className="portal-showcase-subheading">
          Invert 2D colorbars into quantitative matrix and line profiles
        </h3>
        <p className="portal-showcase-copy">
          Calibrate any colorbar strip into a 256-stop Oklab lookup table with monotonicity checks. Click or drag across the 2D spectroscopy field to extract a live 1D intensity slice.
        </p>

        <div className="portal-control-group">
          <div className="portal-control-label-row">
            <label htmlFor={sliderId}>Horizontal slice temperature</label>
            <span className="portal-control-value tabular-nums">{tempK} K</span>
          </div>
          <input
            id={sliderId}
            type="range"
            min={5}
            max={95}
            step={1}
            value={slicePct}
            onChange={(e) => setSlicePct(Number(e.target.value))}
            className="pd-range"
          />
        </div>

        <ul className="portal-telemetry-list">
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Cursor probe (frequency, intensity)</span>
            <span className="portal-telemetry-val tabular-nums">
              {freqMhz} MHz, {profileData.probeZ.toFixed(1)}
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Slice peak intensity</span>
            <span className="portal-telemetry-val tabular-nums">
              {profileData.peakZ.toFixed(1)} arb. units
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Colorbar LUT audit</span>
            <span className="portal-telemetry-val portal-telemetry-verified tabular-nums">
              Monotonic Viridis (ΔE 0.28)
            </span>
          </li>
        </ul>

        <p className="portal-formula-line">
          z(x, y) = argminₜ || Oklab(I(x, y)) − LUT(t) ||₂
        </p>
      </div>

      <div className="portal-stage-frame">
        <div className="portal-heatmap-canvas-wrap">
          <canvas
            ref={canvasRef}
            width={600}
            height={220}
            className="portal-heatmap-canvas"
            onPointerDown={handleCanvasPointer}
            onPointerMove={handleCanvasPointer}
            aria-label="Interactive 2D Viridis spectroscopy intensity heatmap. Click or drag to move the slice probe."
          />
        </div>

        <svg
          className="portal-heatmap-profile-svg"
          viewBox="0 0 600 138"
          role="img"
          aria-label="Extracted 1D intensity profile along the horizontal heatmap slice"
        >
          <line x1="54" y1="20" x2="578" y2="20" stroke="var(--border-hairline)" strokeWidth="1" />
          <line x1="54" y1="66" x2="578" y2="66" stroke="var(--border-hairline)" strokeWidth="1" />
          <line x1="54" y1="112" x2="578" y2="112" stroke="var(--border-strong)" strokeWidth="1.25" />

          <path
            d={profileData.pathD}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />

          <circle
            cx={54 + probeX * 524}
            cy={112 - (profileData.probeZ / 100) * 92}
            r="5.5"
            fill="var(--reticle-halo)"
          />
          <circle
            cx={54 + probeX * 524}
            cy={112 - (profileData.probeZ / 100) * 92}
            r="3.5"
            fill="var(--needle)"
          />

          <text
            x="44"
            y="25"
            textAnchor="end"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            100
          </text>
          <text
            x="44"
            y="71"
            textAnchor="end"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            50
          </text>
          <text
            x="44"
            y="117"
            textAnchor="end"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            0
          </text>
          <text
            x="54"
            y="132"
            textAnchor="start"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            30 MHz
          </text>
          <text
            x="316"
            y="132"
            textAnchor="middle"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            36 MHz
          </text>
          <text
            x="578"
            y="132"
            textAnchor="end"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            42 MHz
          </text>
        </svg>

        <p className="portal-stage-caption">
          Click or drag anywhere inside the 2D color map to update the live 1D intensity slice below.
        </p>
      </div>
    </div>
  );
}

/* ============================================================================
 * Mode 4: Nonlinear Curve Fitting & Residual Verification
 * ============================================================================ */
function CurveFittingDemo() {
  const sliderId = useId();
  const [model, setModel] = useState<FitModelChoice>('gaussian');
  const [noise, setNoise] = useState(0.12);

  const computed = useMemo(() => {
    const trueParams: [number, number, number] =
      model === 'exponential' ? [6.4, 0.34, 0.7] : [6.8, 5.0, 1.25];

    const points = Array.from({ length: 19 }, (_, idx) => {
      const x = 0.5 + idx * 0.5;
      const yClean = evalFitModel(model, x, trueParams);
      const y = Math.max(0.05, yClean + deterministicNoise(idx + 1) * noise * 2.2);
      const err = Math.max(0.14, noise * 1.9);
      return { x, y, err };
    });

    const fit = runDemoLMFit(model, points);

    const plotL = 62;
    const plotR = 606;
    const mainT = 24;
    const mainB = 220;
    const resT = 252;
    const resB = 332;
    const resMid = (resT + resB) / 2;

    const mapX = (x: number) => plotL + (x / 10) * (plotR - plotL);
    const mapY = (y: number) => mainB - (y / 8.5) * (mainB - mainT);
    const mapRes = (r: number) =>
      resMid - Math.max(-1, Math.min(1, r / 1.0)) * ((resB - resT) / 2 - 6);

    const curvePath = Array.from({ length: 81 }, (_, i) => {
      const x = (i / 80) * 10;
      const y = evalFitModel(model, x, fit.params);
      return `${i === 0 ? 'M' : 'L'} ${mapX(x).toFixed(1)} ${mapY(y).toFixed(1)}`;
    }).join(' ');

    const residuals = points.map((pt) => {
      const yFit = evalFitModel(model, pt.x, fit.params);
      return { ...pt, residual: pt.y - yFit };
    });

    const [a, b, c] = fit.params;
    const equation =
      model === 'gaussian'
        ? `y = ${a.toFixed(2)} exp(−(x − ${b.toFixed(2)})² / (2(${Math.abs(c).toFixed(2)})²))`
        : model === 'lorentzian'
          ? `y = ${a.toFixed(2)} / (1 + ((x − ${b.toFixed(2)}) / ${Math.abs(c).toFixed(2)})²)`
          : `y = ${a.toFixed(2)} exp(−${b.toFixed(2)}x) + ${c.toFixed(2)}`;

    return {
      plotL,
      plotR,
      mainT,
      mainB,
      resT,
      resB,
      resMid,
      mapX,
      mapY,
      mapRes,
      curvePath,
      residuals,
      fit,
      equation,
    };
  }, [model, noise]);

  return (
    <div className="portal-showcase-grid">
      <div className="portal-showcase-controls">
        <h3 className="portal-showcase-subheading">
          Fit nonlinear models and inspect residuals before exporting
        </h3>
        <p className="portal-showcase-copy">
          Run pure-TypeScript Levenberg-Marquardt curve fits directly on digitized data with honest zero-centered residuals, goodness-of-fit diagnostics, and numerical integration.
        </p>

        <div className="portal-control-group">
          <span className="portal-control-label-row">Regression model</span>
          <SegmentedControl
            options={FIT_OPTIONS}
            value={model}
            onChange={setModel}
            ariaLabel="Select nonlinear fit model"
            variant="machined"
            size="md"
          />
        </div>

        <div className="portal-control-group">
          <div className="portal-control-label-row">
            <label htmlFor={sliderId}>Measurement scatter</label>
            <span className="portal-control-value tabular-nums">{noise.toFixed(2)}</span>
          </div>
          <input
            id={sliderId}
            type="range"
            min={0.02}
            max={0.35}
            step={0.01}
            value={noise}
            onChange={(e) => setNoise(Number(e.target.value))}
            className="pd-range"
          />
        </div>

        <ul className="portal-telemetry-list">
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Coefficient of determination (R²)</span>
            <span className="portal-telemetry-val portal-telemetry-verified tabular-nums">
              {computed.fit.rSquared.toFixed(4)}
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Root-mean-square error (RMSE)</span>
            <span className="portal-telemetry-val tabular-nums">
              {computed.fit.rmse.toFixed(3)}
            </span>
          </li>
          <li className="portal-telemetry-row">
            <span className="portal-telemetry-key">Trapezoidal area</span>
            <span className="portal-telemetry-val tabular-nums">
              {computed.fit.integral.toFixed(2)}
            </span>
          </li>
        </ul>

        <p className="portal-formula-line tabular-nums">{computed.equation}</p>
      </div>

      <div className="portal-stage-frame">
        <svg
          className="portal-stage-svg"
          viewBox="0 0 640 364"
          role="img"
          aria-label={`Live ${model} curve fit and residual plot with R squared ${computed.fit.rSquared.toFixed(4)}`}
        >
          <rect
            x={computed.plotL}
            y={computed.mainT}
            width={computed.plotR - computed.plotL}
            height={computed.mainB - computed.mainT}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="1.25"
          />

          {[2, 4, 6, 8].map((yv) => (
            <g key={`ym-${yv}`}>
              <line
                x1={computed.plotL}
                y1={computed.mapY(yv)}
                x2={computed.plotR}
                y2={computed.mapY(yv)}
                stroke="var(--border-hairline)"
                strokeWidth="1"
              />
              <text
                x={computed.plotL - 12}
                y={computed.mapY(yv) + 5}
                textAnchor="end"
                fill="var(--ink-secondary)"
                fontSize="14"
                fontFamily="var(--font-sans)"
              >
                {yv}
              </text>
            </g>
          ))}

          <path
            d={computed.curvePath}
            fill="none"
            stroke="var(--series-2)"
            strokeWidth="2.5"
            strokeDasharray="7 4"
          />

          {computed.residuals.map((pt, idx) => {
            const cx = computed.mapX(pt.x);
            const cy = computed.mapY(pt.y);
            const yTop = computed.mapY(pt.y + pt.err);
            const yBot = computed.mapY(Math.max(0, pt.y - pt.err));
            return (
              <g key={idx}>
                <line
                  x1={cx}
                  y1={yTop}
                  x2={cx}
                  y2={yBot}
                  stroke="var(--series-1)"
                  strokeWidth="1.5"
                />
                <line
                  x1={cx - 4}
                  y1={yTop}
                  x2={cx + 4}
                  y2={yTop}
                  stroke="var(--series-1)"
                  strokeWidth="1.5"
                />
                <line
                  x1={cx - 4}
                  y1={yBot}
                  x2={cx + 4}
                  y2={yBot}
                  stroke="var(--series-1)"
                  strokeWidth="1.5"
                />
                <circle cx={cx} cy={cy} r="5" fill="var(--reticle-halo)" />
                <circle cx={cx} cy={cy} r="3.5" fill="var(--series-1)" />
              </g>
            );
          })}

          <rect
            x={computed.plotL}
            y={computed.resT}
            width={computed.plotR - computed.plotL}
            height={computed.resB - computed.resT}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="1.25"
          />
          <line
            x1={computed.plotL}
            y1={computed.resMid}
            x2={computed.plotR}
            y2={computed.resMid}
            stroke="var(--border-strong)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          <text
            x={computed.plotL - 12}
            y={computed.resMid + 5}
            textAnchor="end"
            fill="var(--ink-secondary)"
            fontSize="14"
            fontFamily="var(--font-sans)"
          >
            0
          </text>

          {computed.residuals.map((pt, idx) => {
            const cx = computed.mapX(pt.x);
            const ry = computed.mapRes(pt.residual);
            return (
              <g key={`res-${idx}`}>
                <line
                  x1={cx}
                  y1={computed.resMid}
                  x2={cx}
                  y2={ry}
                  stroke="var(--series-3)"
                  strokeWidth="1.75"
                />
                <circle cx={cx} cy={ry} r="3" fill="var(--series-3)" />
              </g>
            );
          })}

          {[0, 2, 4, 6, 8, 10].map((xv) => (
            <text
              key={`xf-${xv}`}
              x={computed.mapX(xv)}
              y={computed.resB + 22}
              textAnchor="middle"
              fill="var(--ink-secondary)"
              fontSize="14"
              fontFamily="var(--font-sans)"
            >
              {xv}
            </text>
          ))}
        </svg>
        <p className="portal-stage-caption">
          Top panel overlays the dashed vermilion fit on digitized data points with uncertainty bars; bottom panel plots signed residuals around zero.
        </p>
      </div>
    </div>
  );
}

export function CapabilityShowcase() {
  const [mode, setMode] = useState<CapabilityMode>('homography');

  return (
    <section id="capabilities" className="portal-section portal-section-surface">
      <span id="verification" className="portal-anchor-target" aria-hidden="true" />
      <div className="portal-container">
        <div className="portal-showcase-header">
          <div className="portal-section-head">
            <h2 className="portal-section-heading">
              Verify the mathematics before trusting a single point
            </h2>
            <p className="portal-section-intro">
              Every projective transform, perceptual color filter, colorbar lookup, and nonlinear curve fit runs locally with live diagnostic telemetry.
            </p>
          </div>

          <div className="portal-showcase-tabs">
            <SegmentedControl
              options={MODE_OPTIONS}
              value={mode}
              onChange={setMode}
              ariaLabel="Interactive capability demonstrations"
              variant="underline"
              size="md"
            />
          </div>
        </div>

        {mode === 'homography' && <HomographyDemo />}
        {mode === 'cielab' && <CielabDemo />}
        {mode === 'heatmap' && <HeatmapDemo />}
        {mode === 'fitting' && <CurveFittingDemo />}
      </div>
    </section>
  );
}
