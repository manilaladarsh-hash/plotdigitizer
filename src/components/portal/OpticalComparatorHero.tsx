import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from 'react';
import type { LoadedImagePayload, SampleId } from '../../types/contracts.ts';
import type { ProjectDocument } from '../../types/domain.ts';
import { generateSampleImage } from '../../samples/index.ts';
import {
  SAMPLE_MODELS,
  SKEWED_CORNERS_PX,
  SKEWED_DATA_TO_PX,
  SKEWED_PX_TO_DATA,
  applyHomographyPoint,
} from '../../samples/catalog.ts';
import { SegmentedControl, type SegmentedOption } from '../common/index.ts';
import { ingestPortalDroppedFile } from './portalFileDrop.ts';

type ComparatorPlateId = 'xy-multicurve' | 'heatmap-spectroscopy' | 'skewed-photo';

export interface OpticalComparatorHeroProps {
  onSelectSample: (sampleId: SampleId) => void;
  onImageLoaded: (payload: LoadedImagePayload) => void;
  onPdfSelected: (file: File) => void;
  onProjectLoaded: (project: ProjectDocument) => void;
}

interface ProbeState {
  /** Data coordinates in calibrated physical units */
  x: number;
  y: number;
  z?: number;
  /** Plate image coordinates in natural specimen pixel space */
  imgPx: number;
  imgPy: number;
  /** Whether the crosshair snapped onto an analytical curve or peak */
  snapped: boolean;
  /** Concise trace status descriptor */
  traceLabel: string;
}

interface PlateGeometry {
  id: ComparatorPlateId;
  width: number;
  height: number;
  xUnit: string;
  yUnit: string;
  xLabel: string;
  yLabel: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  xTicks: number[];
  yTicks: number[];
  /** Axis pixel bounds for linear plates or deskewed ruler span */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  restProbe: ProbeState;
}

const PLATE_OPTIONS: Array<SegmentedOption<ComparatorPlateId>> = [
  { value: 'xy-multicurve', label: 'Crossing Spectra' },
  { value: 'heatmap-spectroscopy', label: '2D Spectroscopy Map' },
  { value: 'skewed-photo', label: 'Keystoned Scan' },
];

const SKEWED_REST_Y = SAMPLE_MODELS.skewedCurve(4.5);
const SKEWED_REST_PX = applyHomographyPoint(SKEWED_DATA_TO_PX, 4.5, SKEWED_REST_Y);
const HEATMAP_REST_Z = SAMPLE_MODELS.spectroscopyIntensity(5.06, 52);

const PLATE_GEOMETRIES: Record<ComparatorPlateId, PlateGeometry> = {
  'xy-multicurve': {
    id: 'xy-multicurve',
    width: 860,
    height: 560,
    xUnit: 'eV',
    yUnit: 'a.u.',
    xLabel: 'x',
    yLabel: 'y',
    xMin: 0,
    xMax: 10,
    yMin: 0,
    yMax: 100,
    xTicks: [0, 2, 4, 6, 8, 10],
    yTicks: [0, 20, 40, 60, 80, 100],
    x0: 110,
    x1: 790,
    y0: 56,
    y1: 476,
    restProbe: {
      x: 4.5,
      y: SAMPLE_MODELS.xyGaussian(4.5),
      imgPx: 110 + (4.5 / 10) * (790 - 110),
      imgPy: 476 - (SAMPLE_MODELS.xyGaussian(4.5) / 100) * (476 - 56),
      snapped: true,
      traceLabel: 'Gaussian peak',
    },
  },
  'heatmap-spectroscopy': {
    id: 'heatmap-spectroscopy',
    width: 880,
    height: 560,
    xUnit: 'MHz',
    yUnit: 'K',
    xLabel: 'f',
    yLabel: 'T',
    xMin: 0,
    xMax: 10,
    yMin: 0,
    yMax: 100,
    xTicks: [0, 2, 4, 6, 8, 10],
    yTicks: [0, 20, 40, 60, 80, 100],
    x0: 100,
    x1: 680,
    y0: 56,
    y1: 476,
    restProbe: {
      x: 5.06,
      y: 52,
      z: HEATMAP_REST_Z,
      imgPx: 100 + (5.06 / 10) * (680 - 100),
      imgPy: 476 - (52 / 100) * (476 - 56),
      snapped: true,
      traceLabel: 'Oklab LUT',
    },
  },
  'skewed-photo': {
    id: 'skewed-photo',
    width: 860,
    height: 580,
    xUnit: 'ms',
    yUnit: 'mT',
    xLabel: 't',
    yLabel: 'M',
    xMin: 0,
    xMax: 10,
    yMin: 0,
    yMax: 50,
    xTicks: [0, 2, 4, 6, 8, 10],
    yTicks: [0, 10, 20, 30, 40, 50],
    x0: 135,
    x1: 742,
    y0: 92,
    y1: 488,
    restProbe: {
      x: 4.5,
      y: SKEWED_REST_Y,
      imgPx: SKEWED_REST_PX.px,
      imgPy: SKEWED_REST_PX.py,
      snapped: true,
      traceLabel: '8-DOF homography',
    },
  },
};

/* Unified SVG stage frame geometry (zero layout shift across plates) */
const RULER_LEFT = 54;
const RULER_TOP = 34;
const STAGE_PLATE_W = 860;
const STAGE_PLATE_H = 560;
const SVG_W = RULER_LEFT + STAGE_PLATE_W;
const SVG_H = RULER_TOP + STAGE_PLATE_H;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function evaluateProbe(plate: PlateGeometry, rawImgPx: number, rawImgPy: number): ProbeState {
  if (plate.id === 'xy-multicurve') {
    const px = clamp(rawImgPx, plate.x0, plate.x1);
    const py = clamp(rawImgPy, plate.y0, plate.y1);
    const x = ((px - plate.x0) / (plate.x1 - plate.x0)) * (plate.xMax - plate.xMin) + plate.xMin;
    const freeY =
      ((plate.y1 - py) / (plate.y1 - plate.y0)) * (plate.yMax - plate.yMin) + plate.yMin;

    const yGauss = SAMPLE_MODELS.xyGaussian(x);
    const yExp = SAMPLE_MODELS.xyExponential(x);
    const pyGauss = plate.y1 - ((yGauss - plate.yMin) / (plate.yMax - plate.yMin)) * (plate.y1 - plate.y0);
    const pyExp = plate.y1 - ((yExp - plate.yMin) / (plate.yMax - plate.yMin)) * (plate.y1 - plate.y0);

    const distGauss = Math.abs(py - pyGauss);
    const distExp = Math.abs(py - pyExp);
    const snapBandPx = 34;

    if (distGauss <= distExp && distGauss <= snapBandPx) {
      return {
        x,
        y: yGauss,
        imgPx: px,
        imgPy: pyGauss,
        snapped: true,
        traceLabel: 'Gaussian peak',
      };
    }
    if (distExp < distGauss && distExp <= snapBandPx) {
      return {
        x,
        y: yExp,
        imgPx: px,
        imgPy: pyExp,
        snapped: true,
        traceLabel: 'Exponential decay',
      };
    }
    return {
      x,
      y: freeY,
      imgPx: px,
      imgPy: py,
      snapped: false,
      traceLabel: 'Free reticle',
    };
  }

  if (plate.id === 'heatmap-spectroscopy') {
    const px = clamp(rawImgPx, plate.x0, plate.x1);
    const py = clamp(rawImgPy, plate.y0, plate.y1);
    const x = ((px - plate.x0) / (plate.x1 - plate.x0)) * (plate.xMax - plate.xMin) + plate.xMin;
    const y = ((plate.y1 - py) / (plate.y1 - plate.y0)) * (plate.yMax - plate.yMin) + plate.yMin;
    const z = SAMPLE_MODELS.spectroscopyIntensity(x, y);
    return {
      x,
      y,
      z,
      imgPx: px,
      imgPy: py,
      snapped: true,
      traceLabel: 'Oklab LUT',
    };
  }

  // Keystoned photo: invert via exact 8-DOF homography and snap magnetically to recovery curve
  const dataRaw = applyHomographyPoint(SKEWED_PX_TO_DATA, rawImgPx, rawImgPy);
  const x = clamp(dataRaw.px, plate.xMin, plate.xMax);
  const freeY = clamp(dataRaw.py, plate.yMin, plate.yMax);
  const freeProjected = applyHomographyPoint(SKEWED_DATA_TO_PX, x, freeY);

  const curveY = SAMPLE_MODELS.skewedCurve(x);
  const curveProjected = applyHomographyPoint(SKEWED_DATA_TO_PX, x, curveY);
  const distToCurve = Math.hypot(
    freeProjected.px - curveProjected.px,
    freeProjected.py - curveProjected.py,
  );

  if (distToCurve <= 38) {
    return {
      x,
      y: curveY,
      imgPx: curveProjected.px,
      imgPy: curveProjected.py,
      snapped: true,
      traceLabel: '8-DOF homography',
    };
  }

  return {
    x,
    y: freeY,
    imgPx: freeProjected.px,
    imgPy: freeProjected.py,
    snapped: false,
    traceLabel: 'Projective cursor',
  };
}

export function OpticalComparatorHero({
  onSelectSample,
  onImageLoaded,
  onPdfSelected,
  onProjectLoaded,
}: OpticalComparatorHeroProps) {
  const [activePlateId, setActivePlateId] = useState<ComparatorPlateId>('xy-multicurve');
  const [plateUrls, setPlateUrls] = useState<Partial<Record<ComparatorPlateId, string>>>({});
  const [probe, setProbe] = useState<ProbeState>(() => PLATE_GEOMETRIES['xy-multicurve'].restProbe);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Render the 3 authentic procedural specimen plates once on mount
  useEffect(() => {
    let active = true;
    const generated: Partial<Record<ComparatorPlateId, string>> = {};
    const ids: ComparatorPlateId[] = ['xy-multicurve', 'heatmap-spectroscopy', 'skewed-photo'];
    for (const id of ids) {
      try {
        generated[id] = generateSampleImage(id).dataUrl;
      } catch {
        // Fallback safely if canvas is unavailable
      }
    }
    if (active) {
      setPlateUrls(generated);
    }
    return () => {
      active = false;
    };
  }, []);

  const plate = PLATE_GEOMETRIES[activePlateId];
  const plateDataUrl = plateUrls[activePlateId];

  const handlePlateChange = (nextId: ComparatorPlateId) => {
    setActivePlateId(nextId);
    setProbe(PLATE_GEOMETRIES[nextId].restProbe);
    setDropError(null);
  };

  // Aspect-preserving transform mapping natural plate pixels into the fixed 860x560 stage window
  const layout = useMemo(() => {
    const scale = Math.min(STAGE_PLATE_W / plate.width, STAGE_PLATE_H / plate.height);
    const drawW = plate.width * scale;
    const drawH = plate.height * scale;
    const offX = RULER_LEFT + (STAGE_PLATE_W - drawW) / 2;
    const offY = RULER_TOP + (STAGE_PLATE_H - drawH) / 2;

    const toSvgX = (imgX: number) => offX + imgX * scale;
    const toSvgY = (imgY: number) => offY + imgY * scale;

    const dataXToRulerX = (xVal: number) => {
      const t = (xVal - plate.xMin) / (plate.xMax - plate.xMin);
      return toSvgX(plate.x0 + t * (plate.x1 - plate.x0));
    };

    const dataYToRulerY = (yVal: number) => {
      const t = (yVal - plate.yMin) / (plate.yMax - plate.yMin);
      return toSvgY(plate.y1 - t * (plate.y1 - plate.y0));
    };

    return {
      scale,
      drawW,
      drawH,
      offX,
      offY,
      toSvgX,
      toSvgY,
      dataXToRulerX,
      dataYToRulerY,
    };
  }, [plate]);

  const handleStagePointer = (event: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const svgX = ((event.clientX - rect.left) / rect.width) * SVG_W;
    const svgY = ((event.clientY - rect.top) / rect.height) * SVG_H;

    // Only track when inside the optical plate window
    if (svgX < RULER_LEFT || svgY < RULER_TOP) return;

    const imgPx = (svgX - layout.offX) / layout.scale;
    const imgPy = (svgY - layout.offY) / layout.scale;
    setProbe(evaluateProbe(plate, imgPx, imgPy));
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (!isDraggingFile) setIsDraggingFile(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFile(false);
    setDropError(null);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    void ingestPortalDroppedFile(file, {
      onImageLoaded,
      onPdfSelected,
      onProjectLoaded,
    }).catch((err: unknown) => {
      setDropError(err instanceof Error ? err.message : 'Unable to open dropped file.');
    });
  };

  // Compute active crosshair geometry in SVG coordinates
  const crossX = layout.toSvgX(probe.imgPx);
  const crossY = layout.toSvgY(probe.imgPy);
  const rulerNeedleX = layout.dataXToRulerX(probe.x);
  const rulerNeedleY = layout.dataYToRulerY(probe.y);

  // Projective crosshair rails for the keystoned photograph
  const projectiveLines = useMemo(() => {
    if (activePlateId !== 'skewed-photo') return null;
    const vStart = applyHomographyPoint(SKEWED_DATA_TO_PX, probe.x, plate.yMin);
    const vEnd = applyHomographyPoint(SKEWED_DATA_TO_PX, probe.x, plate.yMax);
    const hStart = applyHomographyPoint(SKEWED_DATA_TO_PX, plate.xMin, probe.y);
    const hEnd = applyHomographyPoint(SKEWED_DATA_TO_PX, plate.xMax, probe.y);
    return {
      v: {
        x1: layout.toSvgX(vStart.px),
        y1: layout.toSvgY(vStart.py),
        x2: layout.toSvgX(vEnd.px),
        y2: layout.toSvgY(vEnd.py),
      },
      h: {
        x1: layout.toSvgX(hStart.px),
        y1: layout.toSvgY(hStart.py),
        x2: layout.toSvgX(hEnd.px),
        y2: layout.toSvgY(hEnd.py),
      },
    };
  }, [activePlateId, probe.x, probe.y, plate.xMin, plate.xMax, plate.yMin, plate.yMax, layout]);

  // Minor vernier ticks between major divisions
  const xMinorTicks = useMemo(() => {
    const out: number[] = [];
    const span = plate.xMax - plate.xMin;
    const steps = 20;
    for (let i = 0; i <= steps; i += 1) {
      const val = plate.xMin + (i / steps) * span;
      if (!plate.xTicks.some((m) => Math.abs(m - val) < 1e-6)) {
        out.push(val);
      }
    }
    return out;
  }, [plate]);

  const yMinorTicks = useMemo(() => {
    const out: number[] = [];
    const span = plate.yMax - plate.yMin;
    const steps = 20;
    for (let i = 0; i <= steps; i += 1) {
      const val = plate.yMin + (i / steps) * span;
      if (!plate.yTicks.some((m) => Math.abs(m - val) < 1e-6)) {
        out.push(val);
      }
    }
    return out;
  }, [plate]);

  // Heatmap colorbar Z indicator height (matches renderer.ts cbX=728..760, y0=56..476)
  const colorbarIndicator =
    activePlateId === 'heatmap-spectroscopy' && typeof probe.z === 'number'
      ? {
          x1: layout.toSvgX(722),
          x2: layout.toSvgX(766),
          y: layout.toSvgY(476 - probe.z * (476 - 56)),
        }
      : null;

  const plotRect = {
    x: layout.toSvgX(plate.x0),
    y: layout.toSvgY(plate.y0),
    w: layout.toSvgX(plate.x1) - layout.toSvgX(plate.x0),
    h: layout.toSvgY(plate.y1) - layout.toSvgY(plate.y0),
  };

  /* On bright white specimen plates (#FFFFFF), hold Vernier Copper (#b45309, 5.02:1 contrast)
   * and Deep Optical Viridian (#0a5c52, 7.79:1) even in Darkroom theme so crosshairs stay crisp.
   * On the dark Viridis heatmap field and outer rulers, use theme-adaptive var(--needle). */
  const isHeatmapPlate = activePlateId === 'heatmap-spectroscopy';
  const plateNeedleColor = isHeatmapPlate ? 'var(--needle)' : '#b45309';
  const plateHaloColor = isHeatmapPlate ? '#0c1013' : '#ffffff';

  return (
    <div
      className={`portal-comparator${isDraggingFile ? ' portal-comparator-dragging' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Top plate selector bar: flush hairline underline tabs */}
      <div className="portal-comparator-head">
        <SegmentedControl
          options={PLATE_OPTIONS}
          value={activePlateId}
          onChange={handlePlateChange}
          ariaLabel="Select optical comparator specimen plate"
          variant="underline"
          size="md"
        />
      </div>

      {/* Unified SVG optical comparator bed with pixel-locked X/Y vernier rulers */}
      <div className="portal-comparator-stage">
        <svg
          ref={svgRef}
          className="portal-comparator-svg"
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={`Interactive optical comparator inspecting ${PLATE_OPTIONS.find((o) => o.value === activePlateId)?.label ?? 'specimen'}. Current coordinate ${plate.xLabel} equals ${probe.x.toFixed(2)} ${plate.xUnit}, ${plate.yLabel} equals ${probe.y.toFixed(1)} ${plate.yUnit}.`}
          onPointerMove={handleStagePointer}
          onPointerDown={handleStagePointer}
        >
          {/* Recessed stage well backing */}
          <rect x="0" y="0" width={SVG_W} height={SVG_H} fill="var(--bg-well)" />

          {/* Top X vernier ruler track */}
          <rect
            x={RULER_LEFT}
            y="0"
            width={STAGE_PLATE_W}
            height={RULER_TOP}
            fill="var(--ruler-bg)"
          />
          <line
            x1="0"
            y1={RULER_TOP}
            x2={SVG_W}
            y2={RULER_TOP}
            stroke="var(--border-hairline)"
            strokeWidth="1"
          />

          {/* Left Y vernier ruler track */}
          <rect
            x="0"
            y={RULER_TOP}
            width={RULER_LEFT}
            height={STAGE_PLATE_H}
            fill="var(--ruler-bg)"
          />
          <line
            x1={RULER_LEFT}
            y1="0"
            x2={RULER_LEFT}
            y2={SVG_H}
            stroke="var(--border-hairline)"
            strokeWidth="1"
          />

          {/* Top-left origin unit cell */}
          <rect
            x="0"
            y="0"
            width={RULER_LEFT}
            height={RULER_TOP}
            fill="var(--ruler-bg)"
          />
          <text
            x={RULER_LEFT / 2}
            y={RULER_TOP / 2 + 1}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--ruler-text)"
            fontSize="12"
            fontWeight="600"
            fontFamily="var(--font-sans)"
          >
            {plate.xUnit}
          </text>

          {/* X ruler minor and major ticks */}
          {xMinorTicks.map((val) => {
            const tx = layout.dataXToRulerX(val);
            return (
              <line
                key={`xm-${val}`}
                x1={tx}
                y1={RULER_TOP - 6}
                x2={tx}
                y2={RULER_TOP}
                stroke="var(--ruler-tick-minor)"
                strokeWidth="1"
              />
            );
          })}
          {plate.xTicks.map((val) => {
            const tx = layout.dataXToRulerX(val);
            return (
              <g key={`xM-${val}`}>
                <line
                  x1={tx}
                  y1={RULER_TOP - 11}
                  x2={tx}
                  y2={RULER_TOP}
                  stroke="var(--ruler-tick-major)"
                  strokeWidth="1.15"
                />
                <text
                  x={tx}
                  y={14}
                  textAnchor="middle"
                  fill="var(--ruler-text)"
                  fontSize="12.5"
                  fontWeight="500"
                  fontFamily="var(--font-sans)"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {val}
                </text>
              </g>
            );
          })}

          {/* Y ruler minor and major ticks */}
          {yMinorTicks.map((val) => {
            const ty = layout.dataYToRulerY(val);
            return (
              <line
                key={`ym-${val}`}
                x1={RULER_LEFT - 6}
                y1={ty}
                x2={RULER_LEFT}
                y2={ty}
                stroke="var(--ruler-tick-minor)"
                strokeWidth="1"
              />
            );
          })}
          {plate.yTicks.map((val) => {
            const ty = layout.dataYToRulerY(val);
            return (
              <g key={`yM-${val}`}>
                <line
                  x1={RULER_LEFT - 11}
                  y1={ty}
                  x2={RULER_LEFT}
                  y2={ty}
                  stroke="var(--ruler-tick-major)"
                  strokeWidth="1.15"
                />
                <text
                  x={RULER_LEFT - 15}
                  y={ty + 4}
                  textAnchor="end"
                  fill="var(--ruler-text)"
                  fontSize="12.5"
                  fontWeight="500"
                  fontFamily="var(--font-sans)"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {val}
                </text>
              </g>
            );
          })}

          {/* Untouched white archival specimen plate */}
          <rect
            x={layout.offX}
            y={layout.offY}
            width={layout.drawW}
            height={layout.drawH}
            fill="var(--bg-plate)"
          />
          {plateDataUrl && (
            <image
              href={plateDataUrl}
              x={layout.offX}
              y={layout.offY}
              width={layout.drawW}
              height={layout.drawH}
              preserveAspectRatio="none"
            />
          )}

          {/* Keystoned photo: 4 subtle calibrated corner registration reticles */}
          {activePlateId === 'skewed-photo' &&
            SKEWED_CORNERS_PX.map((corner, idx) => {
              const cx = layout.toSvgX(corner.x);
              const cy = layout.toSvgY(corner.y);
              return (
                <g key={`kc-${idx}`} pointerEvents="none">
                  <circle cx={cx} cy={cy} r="7" fill="none" stroke="#ffffff" strokeWidth="3" />
                  <circle cx={cx} cy={cy} r="7" fill="none" stroke="#0a5c52" strokeWidth="1.5" />
                  <circle cx={cx} cy={cy} r="2" fill="#0a5c52" />
                </g>
              );
            })}

          {/* Dual-axis Vernier Copper / Amber optical hairlines */}
          {projectiveLines ? (
            <g pointerEvents="none">
              {/* Subtle contrast backing for crisp legibility on bright paper */}
              <line
                x1={projectiveLines.v.x1}
                y1={projectiveLines.v.y1}
                x2={projectiveLines.v.x2}
                y2={projectiveLines.v.y2}
                stroke="#ffffff"
                strokeOpacity="0.82"
                strokeWidth="3.2"
              />
              <line
                x1={projectiveLines.h.x1}
                y1={projectiveLines.h.y1}
                x2={projectiveLines.h.x2}
                y2={projectiveLines.h.y2}
                stroke="#ffffff"
                strokeOpacity="0.82"
                strokeWidth="3.2"
              />
              <line
                x1={projectiveLines.v.x1}
                y1={projectiveLines.v.y1}
                x2={projectiveLines.v.x2}
                y2={projectiveLines.v.y2}
                stroke={plateNeedleColor}
                strokeWidth="1.65"
              />
              <line
                x1={projectiveLines.h.x1}
                y1={projectiveLines.h.y1}
                x2={projectiveLines.h.x2}
                y2={projectiveLines.h.y2}
                stroke={plateNeedleColor}
                strokeWidth="1.65"
              />
            </g>
          ) : (
            <g pointerEvents="none">
              <line
                x1={crossX}
                y1={plotRect.y}
                x2={crossX}
                y2={plotRect.y + plotRect.h}
                stroke={plateHaloColor}
                strokeOpacity="0.82"
                strokeWidth="3.2"
              />
              <line
                x1={plotRect.x}
                y1={crossY}
                x2={plotRect.x + plotRect.w}
                y2={crossY}
                stroke={plateHaloColor}
                strokeOpacity="0.82"
                strokeWidth="3.2"
              />
              <line
                x1={crossX}
                y1={plotRect.y}
                x2={crossX}
                y2={plotRect.y + plotRect.h}
                stroke={plateNeedleColor}
                strokeWidth="1.65"
              />
              <line
                x1={plotRect.x}
                y1={crossY}
                x2={plotRect.x + plotRect.w}
                y2={crossY}
                stroke={plateNeedleColor}
                strokeWidth="1.65"
              />
            </g>
          )}

          {/* Synchronized Viridis colorbar Z-level pointer on the 2D spectroscopy plate */}
          {colorbarIndicator && (
            <g pointerEvents="none">
              <line
                x1={colorbarIndicator.x1}
                y1={colorbarIndicator.y}
                x2={colorbarIndicator.x2}
                y2={colorbarIndicator.y}
                stroke="#0c1013"
                strokeWidth="3.5"
              />
              <line
                x1={colorbarIndicator.x1}
                y1={colorbarIndicator.y}
                x2={colorbarIndicator.x2}
                y2={colorbarIndicator.y}
                stroke="var(--needle)"
                strokeWidth="1.75"
              />
              <polygon
                points={`${colorbarIndicator.x1 - 7},${colorbarIndicator.y - 5} ${colorbarIndicator.x1 + 1},${colorbarIndicator.y} ${colorbarIndicator.x1 - 7},${colorbarIndicator.y + 5}`}
                fill="var(--needle)"
              />
            </g>
          )}

          {/* Optical target reticle & magnetic snap ring */}
          <g pointerEvents="none">
            {probe.snapped && (
              <>
                <circle
                  cx={crossX}
                  cy={crossY}
                  r="11.5"
                  fill="none"
                  stroke={plateHaloColor}
                  strokeOpacity="0.9"
                  strokeWidth="3.5"
                />
                <circle
                  cx={crossX}
                  cy={crossY}
                  r="11.5"
                  fill="none"
                  stroke={plateNeedleColor}
                  strokeWidth="1.65"
                />
              </>
            )}
            <circle cx={crossX} cy={crossY} r="4.5" fill={plateHaloColor} />
            <circle cx={crossX} cy={crossY} r="3" fill={plateNeedleColor} />
          </g>

          {/* Live moving vernier needle markers on X and Y rulers */}
          <g pointerEvents="none">
            <line
              x1={rulerNeedleX}
              y1={0}
              x2={rulerNeedleX}
              y2={RULER_TOP}
              stroke="var(--needle)"
              strokeWidth="1.5"
            />
            <polygon
              points={`${rulerNeedleX - 5.5},${RULER_TOP - 8} ${rulerNeedleX + 5.5},${RULER_TOP - 8} ${rulerNeedleX},${RULER_TOP}`}
              fill="var(--needle)"
            />

            <line
              x1={0}
              y1={rulerNeedleY}
              x2={RULER_LEFT}
              y2={rulerNeedleY}
              stroke="var(--needle)"
              strokeWidth="1.5"
            />
            <polygon
              points={`${RULER_LEFT - 8},${rulerNeedleY - 5.5} ${RULER_LEFT - 8},${rulerNeedleY + 5.5} ${RULER_LEFT},${rulerNeedleY}`}
              fill="var(--needle)"
            />
          </g>
        </svg>

        {isDraggingFile && (
          <div className="portal-comparator-drop-veil" aria-live="polite">
            <span>Release plate to open in workbench</span>
          </div>
        )}
      </div>

      {/* Bottom optical bench readout strip */}
      <div className="portal-comparator-rail">
        <div className="portal-comparator-readouts" aria-live="polite">
          <div className="portal-readout-cell">
            <span className="portal-readout-axis">{plate.xLabel}</span>
            <span className="portal-readout-num tabular-nums">
              {probe.x.toFixed(2)} {plate.xUnit}
            </span>
          </div>

          <div className="portal-readout-cell">
            <span className="portal-readout-axis">{plate.yLabel}</span>
            <span className="portal-readout-num tabular-nums">
              {probe.y.toFixed(1)} {plate.yUnit}
            </span>
          </div>

          {typeof probe.z === 'number' && (
            <div className="portal-readout-cell">
              <span className="portal-readout-axis">I</span>
              <span className="portal-readout-num tabular-nums">{probe.z.toFixed(2)}</span>
            </div>
          )}

          <div className="portal-readout-cell portal-readout-trace">
            <span
              className={`portal-readout-dot${probe.snapped ? ' portal-readout-dot-locked' : ''}`}
              aria-hidden="true"
            />
            <span className="portal-readout-status">{probe.traceLabel}</span>
          </div>
        </div>

        <button
          type="button"
          className="pd-btn-ghost portal-comparator-launch"
          onClick={() => onSelectSample(activePlateId)}
        >
          Digitize this plate
        </button>
      </div>

      {dropError && (
        <p className="portal-comparator-error" role="alert">
          {dropError}
        </p>
      )}
    </div>
  );
}
