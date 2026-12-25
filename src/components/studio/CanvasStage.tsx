import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  dataToPixel,
  generateGridOverlay,
} from '../../core/calibration/index.ts';
import { deltaE76, rgbToLab } from '../../core/cv/index.ts';
import { useCVActions } from '../../hooks/useCVWorker.tsx';
import { getPinShortLabel } from '../../store/constants.ts';
import {
  getActiveAxis,
  getActiveDataset,
  useStudioStore,
} from '../../store/studioStore.ts';
import type {
  AxisSystem,
  CalibrationPin,
  DigitizedPoint,
  LineDashStyle,
  MarkerShape,
  PixelPoint,
  RgbColor,
} from '../../types/domain.ts';

const ERASE_POINT_RADIUS_SCREEN_PX = 18;
const PIN_OVERLAP_DIST_SCREEN_PX = 22;

interface PinBadgeLayout {
  pinId: string;
  sx: number;
  sy: number;
  lx: number;
  ly: number;
  w: number;
  h: number;
  label: string;
  staggered: boolean;
}

type ErrorBarEdge = 'yTopPy' | 'yBottomPy' | 'xLeftPx' | 'xRightPx';
type HoverCursorKind = 'none' | 'pointer' | 'ns-resize' | 'ew-resize';

interface SampledClickableInk {
  rgb: RgbColor;
  pt: PixelPoint;
}

type DragInteraction =
  | {
      kind: 'pan';
      startClientX: number;
      startClientY: number;
      startPanX: number;
      startPanY: number;
      moved: boolean;
      isSecondaryButton: boolean;
      clickedImgPt: PixelPoint;
      clickedInkRgb: RgbColor | null;
    }
  | {
      kind: 'marquee';
      start: PixelPoint;
      current: PixelPoint;
    }
  | {
      kind: 'erase-points';
      last: PixelPoint;
      historyRecorded: boolean;
      erasedCount: number;
    }
  | {
      kind: 'pin';
      pinId: string;
      startClientX: number;
      startClientY: number;
      historyRecorded: boolean;
    }
  | {
      kind: 'point';
      pointId: string;
      startClientX: number;
      startClientY: number;
      historyRecorded: boolean;
    }
  | {
      kind: 'errorbar';
      pointId: string;
      edge: ErrorBarEdge;
      startClientX: number;
      startClientY: number;
      historyRecorded: boolean;
    }
  | { kind: 'colorbar'; endpoint: 'start' | 'end' }
  | { kind: 'box-mask'; start: PixelPoint; current: PixelPoint }
  | { kind: 'brush-mask'; last: PixelPoint; erase: boolean }
  | { kind: 'template-box'; start: PixelPoint; current: PixelPoint }
  | { kind: 'heatmap-line'; start: PixelPoint; current: PixelPoint };

function sampleClickableInk(
  imgPt: PixelPoint,
  imgData: ImageData | null,
  bgRgb: RgbColor | null,
  allowNeutralInk = false,
): SampledClickableInk | null {
  if (!imgData) return null;
  const cx = Math.floor(imgPt.px);
  const cy = Math.floor(imgPt.py);
  if (cx < 0 || cy < 0 || cx >= imgData.width || cy >= imgData.height) {
    return null;
  }

  const bgLab = bgRgb ? rgbToLab(bgRgb) : null;
  let bestVivid: SampledClickableInk | null = null;
  let bestVividScore = -Infinity;

  // Scan 7x7 neighborhood preferring vivid chromatic ink (chroma >= 16 && L <= 88)
  // over nearby dark-neutral error-bar stems or T-caps (chroma < 12)
  for (let dy = -3; dy <= 3; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= imgData.height) continue;
    for (let dx = -3; dx <= 3; dx++) {
      const nx = cx + dx;
      if (nx < 0 || nx >= imgData.width) continue;
      const idx = (ny * imgData.width + nx) * 4;
      const a = imgData.data[idx + 3] ?? 255;
      if (a < 128) continue;
      const r = imgData.data[idx] ?? 0;
      const g = imgData.data[idx + 1] ?? 0;
      const b = imgData.data[idx + 2] ?? 0;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (minC > 236 || maxC < 20 || maxC - minC < 14) continue;

      const rgb: RgbColor = { r, g, b };
      const lab = rgbToLab(rgb);
      const chroma = Math.hypot(lab.a, lab.b);
      if (lab.L > 88 || chroma < 16) continue;
      if (bgLab && deltaE76(lab, bgLab) < 15) continue;

      const dist = Math.hypot(dx, dy);
      const score = chroma - dist * 3;
      if (score > bestVividScore) {
        bestVividScore = score;
        bestVivid = { rgb, pt: { px: nx + 0.5, py: ny + 0.5 } };
      }
    }
  }

  if (bestVivid || !allowNeutralInk) {
    return bestVivid;
  }

  // Fallback for monochrome / grayscale / black curves and markers when no vivid chromatic ink is within 7x7
  let bestNeutralDark: SampledClickableInk | null = null;
  let bestNeutralDarkScore = -Infinity;
  let bestMutedDark: SampledClickableInk | null = null;
  let bestMutedDarkScore = -Infinity;

  for (let dy = -1; dy <= 1; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= imgData.height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx;
      if (nx < 0 || nx >= imgData.width) continue;
      const idx = (ny * imgData.width + nx) * 4;
      const a = imgData.data[idx + 3] ?? 255;
      if (a < 128) continue;
      const rgb: RgbColor = {
        r: imgData.data[idx] ?? 0,
        g: imgData.data[idx + 1] ?? 0,
        b: imgData.data[idx + 2] ?? 0,
      };
      const lab = rgbToLab(rgb);
      if (lab.L > 62) continue;
      const distBg = bgLab ? deltaE76(lab, bgLab) : 100 - lab.L;
      if (distBg < 28) continue;
      const chroma = Math.hypot(lab.a, lab.b);
      const score = distBg - Math.hypot(dx, dy) * 3;
      if (chroma < 12) {
        if (score > bestNeutralDarkScore) {
          bestNeutralDarkScore = score;
          bestNeutralDark = { rgb, pt: { px: nx + 0.5, py: ny + 0.5 } };
        }
      } else if (score > bestMutedDarkScore) {
        bestMutedDarkScore = score;
        bestMutedDark = { rgb, pt: { px: nx + 0.5, py: ny + 0.5 } };
      }
    }
  }

  return bestNeutralDark ?? bestMutedDark;
}

function sampleClickableInkRgb(
  imgPt: PixelPoint,
  imgData: ImageData | null,
  bgRgb: RgbColor | null,
  allowNeutralInk = false,
): RgbColor | null {
  return sampleClickableInk(imgPt, imgData, bgRgb, allowNeutralInk)?.rgb ?? null;
}

function pinClusterSortRank(role: CalibrationPin['role']): number {
  if (role === 'y1' || role === 'y2') return 0;
  if (role === 'x1' || role === 'x2') return 1;
  return 2;
}

function computePinBadgeLayouts(
  pins: CalibrationPin[],
  zoom: number,
  panX: number,
  panY: number,
  ctx?: CanvasRenderingContext2D | null,
): PinBadgeLayout[] {
  const n = pins.length;
  if (n === 0) return [];

  if (ctx) {
    ctx.font = '600 10.5px "Inter", system-ui, sans-serif';
  }

  const base = pins.map((pin, idx) => {
    const sx = pin.px * zoom + panX;
    const sy = pin.py * zoom + panY;
    const label = getPinShortLabel(pin, idx);
    const tw = ctx ? ctx.measureText(label).width : Math.max(14, label.length * 6.8);
    return {
      idx,
      pin,
      sx,
      sy,
      label,
      w: tw + 10,
      h: 18,
    };
  });

  // Group pins within 22px screen distance into connected clusters
  const visited = new Array<boolean>(n).fill(false);
  const layouts = new Array<PinBadgeLayout>(n);

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const cluster: number[] = [];
    const queue = [i];
    visited[i] = true;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      cluster.push(cur);
      const curItem = base[cur]!;
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        const other = base[j]!;
        if (
          Math.hypot(curItem.sx - other.sx, curItem.sy - other.sy) <=
          PIN_OVERLAP_DIST_SCREEN_PX
        ) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }

    if (cluster.length === 1) {
      const item = base[cluster[0]!]!;
      layouts[item.idx] = {
        pinId: item.pin.id,
        sx: item.sx,
        sy: item.sy,
        lx: item.sx + 11,
        ly: item.sy - 18,
        w: item.w,
        h: item.h,
        label: item.label,
        staggered: false,
      };
      continue;
    }

    // Order clustered pins so Y1 sits neatly above-right (+8, -16) and X1 sits neatly below-right (+8, +16)
    cluster.sort((a, b) => {
      const ra = pinClusterSortRank(base[a]!.pin.role);
      const rb = pinClusterSortRank(base[b]!.pin.role);
      if (ra !== rb) return ra - rb;
      return a - b;
    });

    cluster.forEach((memberIdx, slot) => {
      const item = base[memberIdx]!;
      let lx = item.sx + 8;
      let centerY = item.sy - 16;

      if (slot === 0) {
        lx = item.sx + 8;
        centerY = item.sy - 16;
      } else if (slot === 1) {
        lx = item.sx + 8;
        centerY = item.sy + 16;
      } else if (slot === 2) {
        lx = item.sx - item.w - 8;
        centerY = item.sy - 16;
      } else if (slot === 3) {
        lx = item.sx - item.w - 8;
        centerY = item.sy + 16;
      } else {
        lx = item.sx + 8;
        centerY = item.sy + (slot % 2 === 0 ? -1 : 1) * (16 + Math.floor(slot / 2) * 22);
      }

      layouts[item.idx] = {
        pinId: item.pin.id,
        sx: item.sx,
        sy: item.sy,
        lx,
        ly: centerY - item.h / 2,
        w: item.w,
        h: item.h,
        label: item.label,
        staggered: true,
      };
    });
  }

  return layouts;
}

function getDashPattern(style: LineDashStyle): number[] {
  switch (style) {
    case 'solid':
      return [];
    case 'dashed':
      return [7, 4];
    case 'dash-dot':
      return [8, 3, 2, 3];
    case 'dotted':
      return [2, 3];
  }
}

function drawMarkerShape(
  ctx: CanvasRenderingContext2D,
  shape: MarkerShape,
  x: number,
  y: number,
  r: number,
) {
  ctx.beginPath();
  switch (shape) {
    case 'circle':
      ctx.arc(x, y, r, 0, Math.PI * 2);
      break;
    case 'square':
      ctx.rect(x - r, y - r, r * 2, r * 2);
      break;
    case 'triangle':
      ctx.moveTo(x, y - r * 1.15);
      ctx.lineTo(x + r * 1.05, y + r * 0.9);
      ctx.lineTo(x - r * 1.05, y + r * 0.9);
      ctx.closePath();
      break;
    case 'triangle-down':
      ctx.moveTo(x, y + r * 1.15);
      ctx.lineTo(x + r * 1.05, y - r * 0.9);
      ctx.lineTo(x - r * 1.05, y - r * 0.9);
      ctx.closePath();
      break;
    case 'diamond':
      ctx.moveTo(x, y - r * 1.2);
      ctx.lineTo(x + r * 1.2, y);
      ctx.lineTo(x, y + r * 1.2);
      ctx.lineTo(x - r * 1.2, y);
      ctx.closePath();
      break;
    case 'cross':
      ctx.moveTo(x - r, y - r);
      ctx.lineTo(x + r, y + r);
      ctx.moveTo(x + r, y - r);
      ctx.lineTo(x - r, y + r);
      break;
    case 'plus':
      ctx.moveTo(x - r * 1.15, y);
      ctx.lineTo(x + r * 1.15, y);
      ctx.moveTo(x, y - r * 1.15);
      ctx.lineTo(x, y + r * 1.15);
      break;
    case 'star': {
      const spikes = 5;
      const outer = r * 1.25;
      const inner = r * 0.55;
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 === 0 ? outer : inner;
        const ang = (i * Math.PI) / spikes - Math.PI / 2;
        const sx = x + Math.cos(ang) * rad;
        const sy = y + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      break;
    }
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export function CanvasStage() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskOverlayImageDataRef = useRef<ImageData | null>(null);
  const maskCanvasVersionRef = useRef<number>(-1);
  const maskCanvasThemeRef = useRef<string | null>(null);
  const dragRef = useRef<DragInteraction | null>(null);
  const pinBadgeLayoutsRef = useRef<PinBadgeLayout[]>([]);
  const spaceHeldRef = useRef(false);
  const snapTimerRef = useRef<number | null>(null);
  const snapRequestSeqRef = useRef(0);
  const pointerRafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{
    clientX: number;
    clientY: number;
    altKey: boolean;
  } | null>(null);
  const pendingBrushSegmentsRef = useRef<
    Array<{ from: PixelPoint; to: PixelPoint; erase: boolean }>
  >([]);
  const pendingEraseSegmentsRef = useRef<
    Array<{ from: PixelPoint; to: PixelPoint }>
  >([]);
  const hoverCursorRef = useRef<HoverCursorKind>('none');
  const hoverCurveCueRef = useRef<{
    sx: number;
    sy: number;
    rgb: RgbColor;
  } | null>(null);

  const [stageSize, setStageSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [lassoPoints, setLassoPoints] = useState<PixelPoint[]>([]);
  const [boxPreview, setBoxPreview] = useState<{
    start: PixelPoint;
    current: PixelPoint;
  } | null>(null);
  const [marqueePreview, setMarqueePreview] = useState<{
    start: PixelPoint;
    current: PixelPoint;
  } | null>(null);
  const [hoverCurveCue, setHoverCurveCue] = useState<{
    sx: number;
    sy: number;
    rgb: RgbColor;
  } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<HoverCursorKind>('none');
  const [shiftHeld, setShiftHeld] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [isRightPanning, setIsRightPanning] = useState(false);

  const updateHoverCursor = useCallback((next: HoverCursorKind) => {
    if (hoverCursorRef.current === next) return;
    hoverCursorRef.current = next;
    setHoverCursor(next);
  }, []);

  const updateHoverCurveCue = useCallback(
    (next: { sx: number; sy: number; rgb: RgbColor } | null) => {
      const prev = hoverCurveCueRef.current;
      if (prev === null && next === null) return;
      if (
        prev !== null &&
        next !== null &&
        Math.abs(prev.sx - next.sx) < 0.75 &&
        Math.abs(prev.sy - next.sy) < 0.75 &&
        prev.rgb.r === next.rgb.r &&
        prev.rgb.g === next.rgb.g &&
        prev.rgb.b === next.rgb.b
      ) {
        return;
      }
      hoverCurveCueRef.current = next;
      setHoverCurveCue(next);
    },
    [],
  );

  const theme = useStudioStore((s) => s.theme);
  const processedCanvas = useStudioStore((s) => s.processedCanvas);
  const processedImageData = useStudioStore((s) => s.processedImageData);
  const imageVersion = useStudioStore((s) => s.imageVersion);
  const maskBuffer = useStudioStore((s) => s.maskBuffer);
  const maskVersion = useStudioStore((s) => s.maskVersion);
  const activeTool = useStudioStore((s) => s.activeTool);
  const activeInspectorTab = useStudioStore((s) => s.activeInspectorTab);
  const zoom = useStudioStore((s) => s.zoom);
  const panX = useStudioStore((s) => s.panX);
  const panY = useStudioStore((s) => s.panY);
  const fitRequestTick = useStudioStore((s) => s.fitRequestTick);
  const setViewport = useStudioStore((s) => s.setViewport);

  const axisSystems = useStudioStore((s) => s.project.axisSystems);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const datasets = useStudioStore((s) => s.project.datasets);
  const activeDatasetId = useStudioStore((s) => s.project.activeDatasetId);
  const measurements = useStudioStore((s) => s.project.measurements);
  const activeMeasureVertices = useStudioStore((s) => s.activeMeasureVertices);
  const measureKind = useStudioStore((s) => s.measureKind);

  const showGridOverlay = useStudioStore((s) => s.showGridOverlay);
  const showMaskOverlay = useStudioStore((s) => s.showMaskOverlay);
  const showVerificationOverlay = useStudioStore((s) => s.showVerificationOverlay);
  const extendedCrosshair = useStudioStore((s) => s.extendedCrosshair);
  const magneticSnap = useStudioStore((s) => s.magneticSnap);
  const brushRadiusPx = useStudioStore((s) => s.brushRadiusPx);

  // Targeted selectors: only subscribe CanvasStage to cursor/fit/heatmap slices when
  // the canvas actually renders them, avoiding redundant full-canvas redraws on mouse move.
  const cursorPx = useStudioStore((s) => {
    const needsCursor =
      s.extendedCrosshair ||
      s.activeTool === 'mask-brush' ||
      s.activeTool === 'mask-eraser' ||
      s.activeTool === 'erase-points' ||
      s.activeTool === 'mask-lasso' ||
      s.activeMeasureVertices.length > 0 ||
      (s.activeTool === 'manual-point' && s.magneticSnap && s.cursorSnapPx !== null);
    return needsCursor ? s.cursorPx : null;
  });
  const cursorSnapPx = useStudioStore((s) =>
    s.activeTool === 'manual-point' && s.magneticSnap ? s.cursorSnapPx : null,
  );
  const selectedPinId = useStudioStore((s) => s.selectedPinId);
  const selectedPointId = useStudioStore((s) => s.selectedPointId);
  const selectedPointIds = useStudioStore((s) => s.selectedPointIds);

  const previewPoints = useStudioStore((s) => s.previewPoints);
  const guidedWaypoints = useStudioStore((s) => s.guidedWaypoints);
  const guidedPreviewPath = useStudioStore((s) => s.guidedPreviewPath);
  const guidedPreviewPoints = useStudioStore((s) => s.guidedPreviewPoints);
  const colorbarDraft = useStudioStore((s) => {
    const ax =
      s.project.axisSystems.find((a) => a.id === s.project.activeAxisSystemId) ??
      s.project.axisSystems[0];
    const visible =
      s.activeInspectorTab === 'heatmap' ||
      s.activeTool === 'colorbar' ||
      s.activeTool === 'heatmap-line' ||
      ax?.plotType === 'heatmap';
    return visible ? s.colorbarDraft : null;
  });
  const heatmapLineDraft = useStudioStore((s) => {
    const ax =
      s.project.axisSystems.find((a) => a.id === s.project.activeAxisSystemId) ??
      s.project.axisSystems[0];
    const visible =
      s.activeInspectorTab === 'heatmap' ||
      s.activeTool === 'colorbar' ||
      s.activeTool === 'heatmap-line' ||
      ax?.plotType === 'heatmap';
    return visible ? s.heatmapLineDraft : null;
  });
  const activeCurveFit = useStudioStore((s) =>
    s.showVerificationOverlay ? s.activeCurveFit : null,
  );
  const extractionAlgorithm = useStudioStore(
    (s) => s.project.extractionParams.algorithm,
  );
  const templateBox = useStudioStore((s) => s.project.extractionParams.templateBox);
  const inkCheckReport = useStudioStore((s) => s.inkCheckReport);
  const detectedPlotBoxOffer = useStudioStore((s) => s.detectedPlotBoxOffer);

  const {
    runMagicWand,
    runSampleHeatmapLine,
    runSnapMarker,
    smartExtractAtPoint,
    detectErrorBarsForPoint,
  } = useCVActions();

  const activeAxis = useMemo<AxisSystem>(
    () =>
      axisSystems.find((a) => a.id === activeAxisSystemId) ??
      getActiveAxis(useStudioStore.getState()),
    [axisSystems, activeAxisSystemId],
  );

  // Track full-bleed viewport dimensions
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track spacebar hold for temporary Figma-style hand pan, Shift for marquee cue, and Alt to bypass snap
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setShiftHeld(true);
      }
      if (e.key === 'Alt') {
        setAltHeld(true);
        const s = useStudioStore.getState();
        if (s.cursorSnapPx !== null && s.cursorPx) {
          s.setCursorTelemetry(s.cursorPx, s.cursorRgb, null);
        }
      }
      if (
        e.code === 'Space' &&
        !(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement
        )
      ) {
        spaceHeldRef.current = true;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setShiftHeld(false);
      }
      if (e.key === 'Alt') {
        setAltHeld(false);
      }
      if (e.code === 'Space') {
        spaceHeldRef.current = false;
      }
    };
    const onBlur = () => {
      spaceHeldRef.current = false;
      setShiftHeld(false);
      setAltHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Clear hover cues when switching tools or deselecting the active point
  useEffect(() => {
    if (activeTool !== 'pan') {
      updateHoverCurveCue(null);
    }
    if (activeTool !== 'pan' && activeTool !== 'error-bars') {
      updateHoverCursor('none');
    }
  }, [activeTool, updateHoverCurveCue, updateHoverCursor]);

  useEffect(() => {
    if (activeTool === 'pan' && selectedPointId === null && !dragRef.current) {
      if (hoverCursorRef.current === 'ns-resize' || hoverCursorRef.current === 'ew-resize') {
        updateHoverCursor('none');
      }
    }
  }, [activeTool, selectedPointId, updateHoverCursor]);

  // Cancel any pending rAF / snap timer on unmount
  useEffect(() => {
    return () => {
      if (pointerRafRef.current !== null) {
        window.cancelAnimationFrame(pointerRafRef.current);
        pointerRafRef.current = null;
      }
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
      pendingPointerRef.current = null;
      pendingBrushSegmentsRef.current = [];
      pendingEraseSegmentsRef.current = [];
    };
  }, []);

  // Spatial fit-to-view: reserves generous safe-area margins around top bar, assist banner, dock & inspector
  useEffect(() => {
    if (!processedCanvas || stageSize.width <= 0 || stageSize.height <= 0) return;
    const { inspectorOpen } = useStudioStore.getState();
    const isDesktopWithInspector = stageSize.width >= 1024 && inspectorOpen;
    const topPad = stageSize.width <= 960 ? 116 : 94;
    const bottomPad = stageSize.width <= 768 ? 118 : 104;
    const leftPad = stageSize.width <= 768 ? 18 : 28;
    const rightPad = isDesktopWithInspector
      ? 340
      : stageSize.width <= 768
        ? 18
        : 28;

    const availW = Math.max(120, stageSize.width - leftPad - rightPad);
    const availH = Math.max(120, stageSize.height - topPad - bottomPad);
    const fitZoom = Math.max(
      0.2,
      Math.min(
        8,
        Math.min(availW / processedCanvas.width, availH / processedCanvas.height),
      ),
    );
    const nextPanX = leftPad + (availW - processedCanvas.width * fitZoom) / 2;
    const nextPanY = topPad + (availH - processedCanvas.height * fitZoom) / 2;
    setViewport(fitZoom, nextPanX, nextPanY);
  }, [fitRequestTick, processedCanvas, stageSize.width, stageSize.height, setViewport]);

  // 60fps cursor-centered wheel zoom (0.2x to 32x)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const state = useStudioStore.getState();
      if (!state.processedCanvas) return;
      const rect = canvas.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0014);
      const nextZoom = Math.max(0.2, Math.min(32, state.zoom * factor));
      const imgX = (cx - state.panX) / state.zoom;
      const imgY = (cy - state.panY) / state.zoom;
      const nextPanX = cx - imgX * nextZoom;
      const nextPanY = cy - imgY * nextZoom;
      state.setViewport(nextZoom, nextPanX, nextPanY);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const screenToImage = useCallback((clientX: number, clientY: number): PixelPoint => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { px: 0, py: 0 };
    const { panX: curPanX, panY: curPanY, zoom: curZoom } = useStudioStore.getState();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      px: (sx - curPanX) / curZoom,
      py: (sy - curPanY) / curZoom,
    };
  }, []);

  const sampleRgbAt = useCallback((pt: PixelPoint): RgbColor | null => {
    const imgData = useStudioStore.getState().processedImageData;
    if (!imgData) return null;
    const ix = Math.floor(pt.px);
    const iy = Math.floor(pt.py);
    if (ix < 0 || iy < 0 || ix >= imgData.width || iy >= imgData.height) {
      return null;
    }
    const idx = (iy * imgData.width + ix) * 4;
    return {
      r: imgData.data[idx] ?? 0,
      g: imgData.data[idx + 1] ?? 0,
      b: imgData.data[idx + 2] ?? 0,
    };
  }, []);

  // Cached warped coordinate grid overlay (never recomputed during pan/zoom/cursor moves)
  const gridLines = useMemo(() => {
    if (!showGridOverlay || !processedCanvas || !activeAxis.quality.isValid) return [];
    return generateGridOverlay(
      activeAxis,
      processedCanvas.width,
      processedCanvas.height,
      axisSystems,
    );
  }, [showGridOverlay, processedCanvas, activeAxis, axisSystems]);

  // Cached curve-fit pixel projection (never recomputed during pan/zoom/cursor moves)
  const projectedCurveFitPoints = useMemo(() => {
    if (!showVerificationOverlay || !activeCurveFit || !activeAxis.quality.isValid) {
      return [];
    }
    const projected: PixelPoint[] = [];
    for (const pt of activeCurveFit.curvePoints) {
      const p = dataToPixel(activeAxis, pt.x, pt.y, undefined, axisSystems);
      if (p !== null) projected.push(p);
    }
    return projected;
  }, [showVerificationOverlay, activeCurveFit, activeAxis, axisSystems]);

  const offInkSet = useMemo(
    () => new Set(inkCheckReport?.offInkPointIds ?? []),
    [inkCheckReport],
  );
  const multiSelectedSet = useMemo(
    () => new Set(selectedPointIds),
    [selectedPointIds],
  );

  // Cached non-XOR mask overlay in Braun Signal Orange translucent wash (reuses ImageData buffer)
  useEffect(() => {
    if (!maskBuffer || !processedImageData) {
      maskCanvasRef.current = null;
      maskOverlayImageDataRef.current = null;
      return;
    }
    if (!showMaskOverlay) return;
    if (
      maskCanvasVersionRef.current === maskVersion &&
      maskCanvasThemeRef.current === theme &&
      maskCanvasRef.current
    ) {
      return;
    }
    const w = processedImageData.width;
    const h = processedImageData.height;
    if (maskBuffer.length !== w * h) return;

    const mc = maskCanvasRef.current ?? document.createElement('canvas');
    if (mc.width !== w || mc.height !== h) {
      mc.width = w;
      mc.height = h;
    }
    const mctx = mc.getContext('2d');
    if (!mctx) return;

    let overlayImg = maskOverlayImageDataRef.current;
    if (!overlayImg || overlayImg.width !== w || overlayImg.height !== h) {
      overlayImg = new ImageData(w, h);
      maskOverlayImageDataRef.current = overlayImg;
    }
    const rgba = overlayImg.data;
    rgba.fill(0);

    const r = theme === 'dark' ? 255 : 217;
    const g = theme === 'dark' ? 90 : 61;
    const b = theme === 'dark' ? 54 : 26;
    const a = theme === 'dark' ? 68 : 56;
    for (let i = 0; i < maskBuffer.length; i++) {
      if (maskBuffer[i]) {
        const o = i * 4;
        rgba[o] = r;
        rgba[o + 1] = g;
        rgba[o + 2] = b;
        rgba[o + 3] = a;
      }
    }
    mctx.putImageData(overlayImg, 0, 0);
    maskCanvasRef.current = mc;
    maskCanvasVersionRef.current = maskVersion;
    maskCanvasThemeRef.current = theme;
  }, [maskBuffer, maskVersion, processedImageData, theme, showMaskOverlay]);

  // Main 60fps spatial canvas rendering pass
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const targetW = Math.max(1, Math.round(stageSize.width * dpr));
    const targetH = Math.max(1, Math.round(stageSize.height * dpr));
    // Avoid reallocating the GPU canvas backing store when dimensions are unchanged
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear transparent so .spatial-canvas-bg dotted surface shines through cleanly
    ctx.clearRect(0, 0, stageSize.width, stageSize.height);

    if (!processedCanvas) return;

    const isDark = theme === 'dark';
    const haloColor = isDark ? '#121316' : '#ffffff';
    const signalOrange = isDark ? '#ff5a36' : '#d93d1a';
    const signalSoft = isDark
      ? 'rgba(255, 90, 54, 0.28)'
      : 'rgba(217, 61, 26, 0.22)';
    const verifiedColor = isDark ? '#34d399' : '#0e7c5b';
    const inkPrimary = isDark ? '#f3f4f6' : '#111214';
    const plateBg = isDark ? '#1a1c20' : '#ffffff';
    const plateRing = isDark
      ? 'rgba(255, 255, 255, 0.08)'
      : 'rgba(17, 18, 20, 0.06)';

    const toSX = (px: number) => px * zoom + panX;
    const toSY = (py: number) => py * zoom + panY;
    const drawW = processedCanvas.width * zoom;
    const drawH = processedCanvas.height * zoom;

    // 1. Floating pure elevated figure plate (soft Apple elevation, zero clunky box frame)
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(17, 18, 20, 0.11)';
    ctx.shadowBlur = isDark ? 40 : 34;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = isDark ? 14 : 10;
    ctx.fillStyle = plateBg;
    ctx.fillRect(panX, panY, drawW, drawH);
    ctx.restore();

    ctx.save();
    ctx.imageSmoothingEnabled = zoom < 4;
    ctx.drawImage(processedCanvas, panX, panY, drawW, drawH);
    ctx.strokeStyle = plateRing;
    ctx.lineWidth = 1;
    ctx.strokeRect(panX - 0.5, panY - 0.5, drawW + 1, drawH + 1);
    ctx.restore();

    // 2. Warped / calibrated coordinate grid overlay
    if (showGridOverlay && gridLines.length > 0) {
      ctx.save();
      for (const line of gridLines) {
        if (line.polyline.length < 2) continue;
        ctx.beginPath();
        line.polyline.forEach((pt, idx) => {
          const sx = toSX(pt.px);
          const sy = toSY(pt.py);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.strokeStyle =
          line.kind === 'major'
            ? isDark
              ? 'rgba(255, 90, 54, 0.44)'
              : 'rgba(217, 61, 26, 0.36)'
            : isDark
              ? 'rgba(255, 255, 255, 0.14)'
              : 'rgba(17, 18, 20, 0.12)';
        ctx.lineWidth = line.kind === 'major' ? 1 : 0.75;
        ctx.stroke();

        if (line.kind === 'major' && line.label) {
          const anchor = line.polyline[0]!;
          ctx.font = '500 10px "Inter", system-ui, sans-serif';
          ctx.fillStyle = isDark
            ? 'rgba(243, 244, 246, 0.78)'
            : 'rgba(17, 18, 20, 0.68)';
          ctx.fillText(line.label, toSX(anchor.px) + 4, toSY(anchor.py) - 4);
        }
      }
      ctx.restore();
    }

    // 3. Non-XOR selection mask overlay
    if (showMaskOverlay && maskCanvasRef.current) {
      ctx.save();
      ctx.imageSmoothingEnabled = zoom < 4;
      ctx.drawImage(maskCanvasRef.current, panX, panY, drawW, drawH);
      ctx.restore();
    }

    // 4. Template match reference box
    if (templateBox) {
      ctx.save();
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 3;
      ctx.strokeRect(
        toSX(templateBox.x),
        toSY(templateBox.y),
        templateBox.width * zoom,
        templateBox.height * zoom,
      );
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        toSX(templateBox.x),
        toSY(templateBox.y),
        templateBox.width * zoom,
        templateBox.height * zoom,
      );
      ctx.restore();
    }

    // 5. Uncommitted live CV preview points (crisp Signal Orange rings)
    if (previewPoints.length > 0) {
      ctx.save();
      for (const cand of previewPoints) {
        const sx = toSX(cand.px);
        const sy = toSY(cand.py);
        ctx.beginPath();
        ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([2.5, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // 6. Guided trace path and waypoints
    if (guidedPreviewPath.length > 1) {
      ctx.save();
      ctx.beginPath();
      guidedPreviewPath.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(toSX(pt.px), toSY(pt.py));
        else ctx.lineTo(toSX(pt.px), toSY(pt.py));
      });
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = verifiedColor;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
    if (guidedPreviewPoints.length > 0) {
      ctx.save();
      for (const pt of guidedPreviewPoints) {
        ctx.beginPath();
        ctx.arc(toSX(pt.px), toSY(pt.py), 3.2, 0, Math.PI * 2);
        ctx.fillStyle = verifiedColor;
        ctx.fill();
      }
      ctx.restore();
    }
    if (guidedWaypoints.length > 0) {
      ctx.save();
      guidedWaypoints.forEach((wp, idx) => {
        const sx = toSX(wp.px);
        const sy = toSY(wp.py);
        ctx.beginPath();
        ctx.arc(sx, sy, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = signalOrange;
        ctx.fill();
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = isDark ? '#111214' : '#ffffff';
        ctx.font = '600 9.5px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), sx, sy + 0.5);
      });
      ctx.restore();
    }

    // 7. Committed datasets (dual-halo Okabe-Ito / Paul Tol points + error bar caps)
    const marqueeBounds = marqueePreview
      ? {
          minX: Math.min(marqueePreview.start.px, marqueePreview.current.px),
          maxX: Math.max(marqueePreview.start.px, marqueePreview.current.px),
          minY: Math.min(marqueePreview.start.py, marqueePreview.current.py),
          maxY: Math.max(marqueePreview.start.py, marqueePreview.current.py),
        }
      : null;
    const eraserCursorScreen =
      activeTool === 'erase-points' && cursorPx
        ? { cx: toSX(cursorPx.px), cy: toSY(cursorPx.py) }
        : null;

    const isScatterAlgorithm =
      extractionAlgorithm === 'blob-markers' ||
      extractionAlgorithm === 'marker-finder' ||
      extractionAlgorithm === 'template-matcher';
    const maxForwardJumpDx = 0.28 * processedCanvas.width;
    const maxAbsJumpDy = 0.35 * processedCanvas.height;

    for (const ds of datasets) {
      if (!ds.visible) continue;
      const isActiveDs = ds.id === activeDatasetId;
      const lowerHex = ds.color.toLowerCase();
      const strokeColor =
        isDark && (lowerHex === '#000000' || lowerHex === '#14191d' || lowerHex === '#111214')
          ? '#f3f4f6'
          : ds.color;

      const hasErrorBars = ds.points.some((p) => Boolean(p.errPx));
      const isDiscreteScatter =
        isScatterAlgorithm || (ds.points.length <= 25 && hasErrorBars);

      const includedPts = ds.points.filter((p) => !p.excluded);
      if (!isDiscreteScatter && includedPts.length > 1) {
        ctx.save();
        ctx.beginPath();
        let hasAnySegment = false;
        for (let idx = 0; idx < includedPts.length; idx++) {
          const pt = includedPts[idx]!;
          const sx = toSX(pt.px);
          const sy = toSY(pt.py);
          if (idx === 0) {
            ctx.moveTo(sx, sy);
            continue;
          }
          const prev = includedPts[idx - 1]!;
          const dx = pt.px - prev.px;
          const absDy = Math.abs(pt.py - prev.py);
          if (dx > maxForwardJumpDx || absDy > maxAbsJumpDy || dx < -40) {
            ctx.moveTo(sx, sy);
          } else {
            ctx.lineTo(sx, sy);
            hasAnySegment = true;
          }
        }
        if (hasAnySegment) {
          ctx.setLineDash(getDashPattern(ds.lineDash));
          ctx.strokeStyle = haloColor;
          ctx.lineWidth = 3;
          ctx.globalAlpha = 0.65;
          ctx.stroke();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = isActiveDs ? 1.6 : 1.15;
          ctx.globalAlpha = isActiveDs ? 0.88 : 0.55;
          ctx.stroke();
        }
        ctx.restore();
      }

      for (const pt of ds.points) {
        const sx = toSX(pt.px);
        const sy = toSY(pt.py);
        const inLiveMarquee =
          marqueeBounds !== null &&
          pt.px >= marqueeBounds.minX &&
          pt.px <= marqueeBounds.maxX &&
          pt.py >= marqueeBounds.minY &&
          pt.py <= marqueeBounds.maxY;
        const isMultiSelected = multiSelectedSet.has(pt.id) || inLiveMarquee;
        const isSelected = pt.id === selectedPointId || isMultiSelected;
        const isEraserTarget =
          eraserCursorScreen !== null &&
          Math.hypot(sx - eraserCursorScreen.cx, sy - eraserCursorScreen.cy) <=
            ERASE_POINT_RADIUS_SCREEN_PX;

        if (pt.errPx) {
          ctx.save();
          const drawBars = (color: string, width: number) => {
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.beginPath();
            if (pt.errPx?.yTopPy !== undefined) {
              const ty = toSY(pt.errPx.yTopPy);
              ctx.moveTo(sx, sy);
              ctx.lineTo(sx, ty);
              ctx.moveTo(sx - 5, ty);
              ctx.lineTo(sx + 5, ty);
            }
            if (pt.errPx?.yBottomPy !== undefined) {
              const by = toSY(pt.errPx.yBottomPy);
              ctx.moveTo(sx, sy);
              ctx.lineTo(sx, by);
              ctx.moveTo(sx - 5, by);
              ctx.lineTo(sx + 5, by);
            }
            if (pt.errPx?.xLeftPx !== undefined) {
              const lx = toSX(pt.errPx.xLeftPx);
              ctx.moveTo(sx, sy);
              ctx.lineTo(lx, sy);
              ctx.moveTo(lx, sy - 5);
              ctx.lineTo(lx, sy + 5);
            }
            if (pt.errPx?.xRightPx !== undefined) {
              const rx = toSX(pt.errPx.xRightPx);
              ctx.moveTo(sx, sy);
              ctx.lineTo(rx, sy);
              ctx.moveTo(rx, sy - 5);
              ctx.lineTo(rx, sy + 5);
            }
            ctx.stroke();
          };
          drawBars(haloColor, 3);
          drawBars(strokeColor, 1.5);

          const showErrHandles =
            isActiveDs &&
            (activeTool === 'error-bars' ||
              (activeTool === 'pan' && pt.id === selectedPointId));
          if (showErrHandles) {
            const handles: Array<[number, number]> = [];
            if (pt.errPx.yTopPy !== undefined)
              handles.push([sx, toSY(pt.errPx.yTopPy)]);
            if (pt.errPx.yBottomPy !== undefined)
              handles.push([sx, toSY(pt.errPx.yBottomPy)]);
            if (pt.errPx.xLeftPx !== undefined)
              handles.push([toSX(pt.errPx.xLeftPx), sy]);
            if (pt.errPx.xRightPx !== undefined)
              handles.push([toSX(pt.errPx.xRightPx), sy]);
            for (const [hx, hy] of handles) {
              ctx.beginPath();
              ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
              ctx.fillStyle = '#ffffff';
              ctx.fill();
              ctx.strokeStyle = signalOrange;
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          }
          ctx.restore();
        }

        ctx.save();
        const r = isSelected ? 5.6 : 4.5;
        if (isSelected || isEraserTarget) {
          ctx.beginPath();
          ctx.arc(sx, sy, isEraserTarget ? 9 : 10, 0, Math.PI * 2);
          ctx.fillStyle = signalSoft;
          ctx.fill();
          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
        if (offInkSet.has(pt.id)) {
          ctx.beginPath();
          ctx.arc(sx, sy, 8.5, 0, Math.PI * 2);
          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1.75;
          ctx.stroke();
        }

        drawMarkerShape(ctx, ds.markerShape, sx, sy, r);
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3.2;
        ctx.stroke();
        if (pt.excluded) {
          ctx.strokeStyle = isDark ? '#9ca3af' : '#5a606b';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sx - 5, sy - 5);
          ctx.lineTo(sx + 5, sy + 5);
          ctx.stroke();
        } else {
          if (ds.markerShape !== 'cross' && ds.markerShape !== 'plus') {
            ctx.fillStyle = strokeColor;
            ctx.fill();
          }
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 8. In-place Curve-Fit Verification Overlay projected back onto figure (memoized)
    if (showVerificationOverlay && projectedCurveFitPoints.length > 1) {
      ctx.save();
      ctx.beginPath();
      projectedCurveFitPoints.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(toSX(p.px), toSY(p.py));
        else ctx.lineTo(toSX(p.px), toSY(p.py));
      });
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 2.25;
      ctx.stroke();
      ctx.restore();
    }

    // 9. Calibration pins & geometric guides (Braun Signal Orange active reticles)
    if (detectedPlotBoxOffer && activeAxis.pins.length === 0) {
      const { x1, x2, y1, y2, ocrResult } = detectedPlotBoxOffer;
      const panels = ocrResult?.panels ?? [];
      const activePanelIdx = detectedPlotBoxOffer.selectedPanelIndex ?? 0;

      ctx.save();

      // Draw subtle dashed outlines for secondary panels in muted hairline
      if (panels.length > 1) {
        const secondaryStroke = isDark
          ? 'rgba(243, 244, 246, 0.36)'
          : 'rgba(17, 18, 20, 0.28)';
        const secondaryText = isDark
          ? 'rgba(243, 244, 246, 0.72)'
          : 'rgba(90, 96, 107, 0.92)';
        const secondaryBg = isDark
          ? 'rgba(26, 28, 32, 0.88)'
          : 'rgba(255, 255, 255, 0.9)';

        panels.forEach((panel, idx) => {
          if (idx === activePanelIdx) return;
          const rx = toSX(panel.rect.x);
          const ry = toSY(panel.rect.y);
          const rw = panel.rect.width * zoom;
          const rh = panel.rect.height * zoom;

          ctx.strokeStyle = haloColor;
          ctx.lineWidth = 2.2;
          ctx.setLineDash([]);
          ctx.strokeRect(rx, ry, rw, rh);

          ctx.strokeStyle = secondaryStroke;
          ctx.lineWidth = 1.1;
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(rx, ry, rw, rh);
          ctx.setLineDash([]);

          const tag = `Panel ${idx + 1}`;
          ctx.font = '600 10px "Inter", system-ui, sans-serif';
          const tw = ctx.measureText(tag).width;
          const tx = rx + 6;
          const ty = ry + 6;
          drawRoundedRectPath(ctx, tx, ty, tw + 10, 16, 5);
          ctx.fillStyle = secondaryBg;
          ctx.fill();
          ctx.strokeStyle = secondaryStroke;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.fillStyle = secondaryText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, tx + 5, ty + 8.5);
        });
      }

      // Highlight the active selected panel in Braun Signal Orange
      const activePanelRect =
        ocrResult?.plotBox?.rect ?? panels[activePanelIdx]?.rect ?? null;
      const bx = activePanelRect
        ? toSX(activePanelRect.x)
        : toSX(Math.min(x1.px, x2.px, y1.px, y2.px));
      const by = activePanelRect
        ? toSY(activePanelRect.y)
        : toSY(Math.min(x1.py, x2.py, y1.py, y2.py));
      const bw = activePanelRect
        ? activePanelRect.width * zoom
        : Math.abs(toSX(x2.px) - toSX(x1.px));
      const bh = activePanelRect
        ? activePanelRect.height * zoom
        : Math.abs(toSY(y1.py) - toSY(y2.py));

      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 3;
      ctx.setLineDash([]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.setLineDash([]);

      if (panels.length > 1) {
        const activeTag = `Panel ${activePanelIdx + 1}`;
        ctx.font = '600 10px "Inter", system-ui, sans-serif';
        const tw = ctx.measureText(activeTag).width;
        const tx = bx + 6;
        const ty = by + 6;
        drawRoundedRectPath(ctx, tx, ty, tw + 10, 16, 5);
        ctx.fillStyle = signalOrange;
        ctx.fill();
        ctx.fillStyle = isDark ? '#111214' : '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(activeTag, tx + 5, ty + 8.5);
      }

      // Render tiny crisp tick-confirmation dots along the spine for OCR inlier ticks
      const inlierTicks = [
        ...(ocrResult?.xFit?.ticks.filter((t) => t.isInlier) ?? []),
        ...(ocrResult?.yFit?.ticks.filter((t) => t.isInlier) ?? []),
      ];
      for (const tick of inlierTicks) {
        const tsx = toSX(tick.px);
        const tsy = toSY(tick.py);
        ctx.beginPath();
        if (tick.axis === 'x') {
          ctx.moveTo(tsx, tsy - 3.5);
          ctx.lineTo(tsx, tsy + 3.5);
        } else {
          ctx.moveTo(tsx - 3.5, tsy);
          ctx.lineTo(tsx + 3.5, tsy);
        }
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.strokeStyle = verifiedColor;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(tsx, tsy, 3.6, 0, Math.PI * 2);
        ctx.fillStyle = haloColor;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(tsx, tsy, 2.35, 0, Math.PI * 2);
        ctx.fillStyle = verifiedColor;
        ctx.fill();
      }

      const anchorX1 = ocrResult?.xFit?.p1 ?? x1;
      const anchorX2 = ocrResult?.xFit?.p2 ?? x2;
      const anchorY1 = ocrResult?.yFit?.p1 ?? y1;
      const anchorY2 = ocrResult?.yFit?.p2 ?? y2;

      const x1y1Overlap =
        Math.hypot(
          toSX(anchorX1.px) - toSX(anchorY1.px),
          toSY(anchorX1.py) - toSY(anchorY1.py),
        ) <= PIN_OVERLAP_DIST_SCREEN_PX;

      const previewPins: Array<{
        role: 'x1' | 'x2' | 'y1' | 'y2';
        pt: PixelPoint;
        label: string;
      }> = [
        { role: 'x1', pt: anchorX1, label: 'X1' },
        { role: 'x2', pt: anchorX2, label: 'X2' },
        { role: 'y1', pt: anchorY1, label: 'Y1' },
        { role: 'y2', pt: anchorY2, label: 'Y2' },
      ];

      // Draw preview anchor circles first, then crisp haloed pills above so labels never touch tick text below spines
      for (const { pt } of previewPins) {
        const sx = toSX(pt.px);
        const sy = toSY(pt.py);
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? 'rgba(26, 28, 32, 0.92)' : 'rgba(255, 255, 255, 0.94)';
        ctx.fill();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const pillBg = isDark
        ? 'rgba(26, 28, 32, 0.94)'
        : 'rgba(255, 255, 255, 0.95)';
      const badgeH = 16;
      ctx.font = '600 10px "Inter", system-ui, sans-serif';

      for (const { role, pt, label } of previewPins) {
        const sx = toSX(pt.px);
        const sy = toSY(pt.py);
        const badgeW = Math.ceil(ctx.measureText(label).width) + 9;
        let lx = sx + 8;
        let ly = sy - badgeH - 6;

        if (role === 'x1') {
          // Keep X1 cleanly above the bottom spine so wide/log labels like 10^0 or -100 underneath stay unobstructed
          lx = sx + 8;
          ly = sy - badgeH - 6;
        } else if (role === 'y1') {
          lx = sx + 8;
          ly = x1y1Overlap ? sy - badgeH * 2 - 9 : sy - badgeH - 6;
        } else if (role === 'x2') {
          // Keep X2 inside the bottom-right plot corner so it stays clear of bottom ticks and adjacent multi-panels
          lx = sx - badgeW - 8;
          ly = sy - badgeH - 6;
        } else {
          // Place Y2 cleanly above the top spine (clear of Panel N tag at bx+6, by+6), falling back inside if near plate top
          lx = sx + 8;
          ly =
            sy - badgeH - 6 < panY + 2
              ? sy + (panels.length > 1 ? 26 : 6)
              : sy - badgeH - 6;
        }

        drawRoundedRectPath(ctx, lx, ly, badgeW, badgeH, 5);
        ctx.fillStyle = pillBg;
        ctx.fill();
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = signalOrange;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + badgeW / 2, ly + badgeH / 2 + 0.5);
      }
      ctx.restore();
    }

    const badgeLayouts = computePinBadgeLayouts(
      activeAxis.pins,
      zoom,
      panX,
      panY,
      ctx,
    );
    pinBadgeLayoutsRef.current = badgeLayouts;

    if (activeAxis.pins.length > 0) {
      ctx.save();
      if (activeAxis.plotType === 'ternary' && activeAxis.pins.length >= 2) {
        ctx.beginPath();
        activeAxis.pins.forEach((p, i) => {
          if (i === 0) ctx.moveTo(toSX(p.px), toSY(p.py));
          else ctx.lineTo(toSX(p.px), toSY(p.py));
        });
        if (activeAxis.pins.length >= 3) ctx.closePath();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (activeAxis.plotType === 'map' && activeAxis.pins.length >= 2) {
        const a = activeAxis.pins[0]!;
        const b = activeAxis.pins[1]!;
        ctx.beginPath();
        ctx.moveTo(toSX(a.px), toSY(a.py));
        ctx.lineTo(toSX(b.px), toSY(b.py));
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.75;
        ctx.stroke();
      }

      // First draw pin reticles, then draw all badges above reticles so staggered badges stay 100% legible
      activeAxis.pins.forEach((pin, idx) => {
        const layout = badgeLayouts[idx]!;
        const { sx, sy } = layout;
        const selected = pin.id === selectedPinId;

        if (selected) {
          ctx.beginPath();
          ctx.arc(sx, sy, 13, 0, Math.PI * 2);
          ctx.fillStyle = signalSoft;
          ctx.fill();
        }

        const drawPin = (color: string, width: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.beginPath();
          ctx.moveTo(sx - 9, sy);
          ctx.lineTo(sx + 9, sy);
          ctx.moveTo(sx, sy - 9);
          ctx.lineTo(sx, sy + 9);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sx, sy, selected ? 7.5 : 5.5, 0, Math.PI * 2);
          ctx.stroke();
        };

        drawPin(haloColor, 3.2);
        drawPin(signalOrange, selected ? 1.85 : 1.5);
      });

      // Draw non-selected pin badges first and selected pin badge last so active pin always stays on top
      const badgeDrawOrder = activeAxis.pins
        .map((pin, idx) => ({ pin, layout: badgeLayouts[idx]! }))
        .sort((a, b) => {
          const aSel = a.pin.id === selectedPinId ? 1 : 0;
          const bSel = b.pin.id === selectedPinId ? 1 : 0;
          return aSel - bSel;
        });

      for (const { pin, layout } of badgeDrawOrder) {
        const { sx, sy, lx, ly, w: badgeW, h: badgeH, label, staggered } = layout;
        const selected = pin.id === selectedPinId;

        if (staggered) {
          const anchorX = lx > sx ? lx : lx + badgeW;
          const anchorY = ly + badgeH / 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(anchorX, anchorY);
          ctx.strokeStyle = haloColor;
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        ctx.font = '600 10.5px "Inter", system-ui, sans-serif';
        drawRoundedRectPath(ctx, lx, ly, badgeW, badgeH, 6);
        if (selected) {
          ctx.fillStyle = signalOrange;
          ctx.fill();
          ctx.fillStyle = isDark ? '#111214' : '#ffffff';
        } else {
          ctx.fillStyle = isDark
            ? 'rgba(26, 28, 32, 0.94)'
            : 'rgba(255, 255, 255, 0.96)';
          ctx.fill();
          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = inkPrimary;
        }
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 5, ly + badgeH / 2 + 0.5);
      }
      ctx.restore();
    }

    // 10. Colorbar strip & 1D line cut handles
    if (
      colorbarDraft &&
      (activeInspectorTab === 'heatmap' ||
        activeTool === 'colorbar' ||
        activeTool === 'heatmap-line' ||
        activeAxis.plotType === 'heatmap')
    ) {
      const s = colorbarDraft.start;
      const e = colorbarDraft.end;
      const sx1 = toSX(s.px);
      const sy1 = toSY(s.py);
      const sx2 = toSX(e.px);
      const sy2 = toSY(e.py);
      const dx = sx2 - sx1;
      const dy = sy2 - sy1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * (colorbarDraft.swathWidthPx * zoom * 0.5);
      const ny = (dx / len) * (colorbarDraft.swathWidthPx * zoom * 0.5);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx1 + nx, sy1 + ny);
      ctx.lineTo(sx2 + nx, sy2 + ny);
      ctx.lineTo(sx2 - nx, sy2 - ny);
      ctx.lineTo(sx1 - nx, sy1 - ny);
      ctx.closePath();
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const [hx, hy, lbl] of [
        [sx1, sy1, 'Zmin'],
        [sx2, sy2, 'Zmax'],
      ] as Array<[number, number, string]>) {
        ctx.beginPath();
        ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = signalOrange;
        ctx.fill();
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = '600 10px "Inter", system-ui, sans-serif';
        const tw = ctx.measureText(lbl).width;
        const bw = tw + 10;
        const bh = 18;
        const bx = hx + 9;
        const by = hy - bh / 2;
        drawRoundedRectPath(ctx, bx, by, bw, bh, 6);
        ctx.fillStyle = isDark
          ? 'rgba(26, 28, 32, 0.94)'
          : 'rgba(255, 255, 255, 0.95)';
        ctx.fill();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = inkPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, bx + 5, by + bh / 2 + 0.5);
      }
      ctx.restore();

      if (heatmapLineDraft && heatmapLineDraft.start && heatmapLineDraft.end) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(toSX(heatmapLineDraft.start.px), toSY(heatmapLineDraft.start.py));
        ctx.lineTo(toSX(heatmapLineDraft.end.px), toSY(heatmapLineDraft.end.py));
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.strokeStyle = verifiedColor;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 11. Completed & active measurements
    const renderMeasurementPoly = (
      verts: PixelPoint[],
      kind: string,
      label?: string,
      inProgress = false,
    ) => {
      if (verts.length === 0) return;
      ctx.save();
      ctx.strokeStyle = inProgress ? signalOrange : verifiedColor;
      ctx.lineWidth = 1.75;
      const areaFill = isDark
        ? 'rgba(52, 211, 153, 0.14)'
        : 'rgba(14, 124, 91, 0.12)';
      if (kind === 'circle' && verts.length >= 2) {
        const c = verts[0]!;
        const edge = verts[1]!;
        const rPx = Math.hypot(edge.px - c.px, edge.py - c.py) * zoom;
        ctx.beginPath();
        ctx.arc(toSX(c.px), toSY(c.py), rPx, 0, Math.PI * 2);
        ctx.fillStyle = areaFill;
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        verts.forEach((v, i) => {
          if (i === 0) ctx.moveTo(toSX(v.px), toSY(v.py));
          else ctx.lineTo(toSX(v.px), toSY(v.py));
        });
        if (kind === 'area' && verts.length >= 3) {
          ctx.closePath();
          ctx.fillStyle = areaFill;
          ctx.fill();
        }
        ctx.stroke();
      }

      for (const v of verts) {
        ctx.beginPath();
        ctx.arc(toSX(v.px), toSY(v.py), 3.5, 0, Math.PI * 2);
        ctx.fillStyle = inProgress ? signalOrange : verifiedColor;
        ctx.fill();
      }

      if (label && verts.length > 0) {
        const anchor = verts[0]!;
        ctx.font = '600 11px "Inter", system-ui, sans-serif';
        const tw = ctx.measureText(label).width;
        const bx = toSX(anchor.px) + 8;
        const by = toSY(anchor.py) - 22;
        drawRoundedRectPath(ctx, bx, by, tw + 10, 18, 6);
        ctx.fillStyle = isDark
          ? 'rgba(26, 28, 32, 0.92)'
          : 'rgba(255, 255, 255, 0.94)';
        ctx.fill();
        ctx.strokeStyle = inProgress ? signalOrange : verifiedColor;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = inkPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + 5, by + 9.5);
      }
      ctx.restore();
    };

    for (const m of measurements) {
      const valText =
        m.calibratedValue !== undefined
          ? `${m.label}: ${m.calibratedValue.toPrecision(4)} ${m.unit}`
          : `${m.label}: ${m.pixelValue.toFixed(1)} px`;
      renderMeasurementPoly(m.vertices, m.kind, valText, false);
    }
    if (activeMeasureVertices.length > 0) {
      const previewVerts = cursorPx
        ? [...activeMeasureVertices, cursorPx]
        : activeMeasureVertices;
      renderMeasurementPoly(previewVerts, measureKind, undefined, true);
    }

    // 12. Interactive drag overlays, marquee, swipe eraser, magnetic snap, and precision crosshair
    if (boxPreview) {
      const x1 = toSX(Math.min(boxPreview.start.px, boxPreview.current.px));
      const y1 = toSY(Math.min(boxPreview.start.py, boxPreview.current.py));
      const w = Math.abs(boxPreview.current.px - boxPreview.start.px) * zoom;
      const h = Math.abs(boxPreview.current.py - boxPreview.start.py) * zoom;
      ctx.save();
      ctx.fillStyle = signalSoft;
      ctx.fillRect(x1, y1, w, h);
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(x1, y1, w, h);
      ctx.restore();
    }

    if (marqueePreview) {
      const x1 = toSX(Math.min(marqueePreview.start.px, marqueePreview.current.px));
      const y1 = toSY(Math.min(marqueePreview.start.py, marqueePreview.current.py));
      const w = Math.abs(marqueePreview.current.px - marqueePreview.start.px) * zoom;
      const h = Math.abs(marqueePreview.current.py - marqueePreview.start.py) * zoom;
      ctx.save();
      ctx.fillStyle = isDark
        ? 'rgba(255, 90, 54, 0.16)'
        : 'rgba(217, 61, 26, 0.12)';
      ctx.fillRect(x1, y1, w, h);
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x1, y1, w, h);
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(x1, y1, w, h);
      ctx.restore();
    }

    if (lassoPoints.length > 0) {
      ctx.save();
      ctx.beginPath();
      lassoPoints.forEach((p, i) => {
        if (i === 0) ctx.moveTo(toSX(p.px), toSY(p.py));
        else ctx.lineTo(toSX(p.px), toSY(p.py));
      });
      if (cursorPx) ctx.lineTo(toSX(cursorPx.px), toSY(cursorPx.py));
      ctx.strokeStyle = signalOrange;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.restore();
    }

    if (cursorPx) {
      const cx = toSX(cursorPx.px);
      const cy = toSY(cursorPx.py);

      if (activeTool === 'mask-brush' || activeTool === 'mask-eraser') {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, brushRadiusPx * zoom, 0, Math.PI * 2);
        ctx.strokeStyle =
          activeTool === 'mask-eraser' ? inkPrimary : signalOrange;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      if (activeTool === 'erase-points') {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, ERASE_POINT_RADIUS_SCREEN_PX, 0, Math.PI * 2);
        ctx.fillStyle = isDark
          ? 'rgba(255, 90, 54, 0.14)'
          : 'rgba(217, 61, 26, 0.10)';
        ctx.fill();
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 1.75, 0, Math.PI * 2);
        ctx.fillStyle = signalOrange;
        ctx.fill();
        ctx.restore();
      }

      if (cursorSnapPx && activeTool === 'manual-point' && magneticSnap && !altHeld) {
        const snapSX = toSX(cursorSnapPx.px);
        const snapSY = toSY(cursorSnapPx.py);
        ctx.save();

        // Subtle magnetic pull tether when pointer differs from locked centroid
        if (Math.hypot(snapSX - cx, snapSY - cy) > 2) {
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(snapSX, snapSY);
          ctx.strokeStyle = signalOrange;
          ctx.lineWidth = 1;
          ctx.setLineDash([2.5, 2.5]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Soft Signal Orange lock aura
        ctx.beginPath();
        ctx.arc(snapSX, snapSY, 11, 0, Math.PI * 2);
        ctx.fillStyle = signalSoft;
        ctx.fill();

        // Crisp dual-halo locked target ring
        ctx.beginPath();
        ctx.arc(snapSX, snapSY, 8, 0, Math.PI * 2);
        ctx.strokeStyle = haloColor;
        ctx.lineWidth = 3.2;
        ctx.stroke();
        ctx.strokeStyle = signalOrange;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Precision cardinal lock ticks + sub-pixel center dot
        const drawLockTicks = (color: string, width: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.beginPath();
          ctx.moveTo(snapSX - 12, snapSY);
          ctx.lineTo(snapSX - 8.5, snapSY);
          ctx.moveTo(snapSX + 8.5, snapSY);
          ctx.lineTo(snapSX + 12, snapSY);
          ctx.moveTo(snapSX, snapSY - 12);
          ctx.lineTo(snapSX, snapSY - 8.5);
          ctx.moveTo(snapSX, snapSY + 8.5);
          ctx.lineTo(snapSX, snapSY + 12);
          ctx.stroke();
        };
        drawLockTicks(haloColor, 2.6);
        drawLockTicks(signalOrange, 1.4);

        ctx.beginPath();
        ctx.arc(snapSX, snapSY, 2, 0, Math.PI * 2);
        ctx.fillStyle = signalOrange;
        ctx.fill();
        ctx.restore();
      }

      if (extendedCrosshair) {
        ctx.save();
        ctx.strokeStyle = isDark
          ? 'rgba(255, 90, 54, 0.34)'
          : 'rgba(217, 61, 26, 0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, cy);
        ctx.lineTo(stageSize.width, cy);
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, stageSize.height);
        ctx.stroke();
        ctx.restore();
      }
    }
  }, [
    stageSize,
    theme,
    processedCanvas,
    imageVersion,
    zoom,
    panX,
    panY,
    showGridOverlay,
    gridLines,
    showMaskOverlay,
    maskVersion,
    templateBox,
    previewPoints,
    guidedWaypoints,
    guidedPreviewPath,
    guidedPreviewPoints,
    datasets,
    activeDatasetId,
    selectedPointId,
    multiSelectedSet,
    activeTool,
    extractionAlgorithm,
    showVerificationOverlay,
    projectedCurveFitPoints,
    activeAxis,
    selectedPinId,
    activeInspectorTab,
    colorbarDraft,
    heatmapLineDraft,
    measurements,
    activeMeasureVertices,
    measureKind,
    boxPreview,
    marqueePreview,
    lassoPoints,
    cursorPx,
    cursorSnapPx,
    magneticSnap,
    altHeld,
    brushRadiusPx,
    extendedCrosshair,
    offInkSet,
    detectedPlotBoxOffer,
  ]);

  const hitTestPin = (imgPt: PixelPoint): string | null => {
    const state = useStudioStore.getState();
    const curAxis = getActiveAxis(state);
    const clickSX = imgPt.px * state.zoom + state.panX;
    const clickSY = imgPt.py * state.zoom + state.panY;
    const layouts =
      pinBadgeLayoutsRef.current.length === curAxis.pins.length
        ? pinBadgeLayoutsRef.current
        : computePinBadgeLayouts(curAxis.pins, state.zoom, state.panX, state.panY, null);

    // 1. Check staggered badge rectangles first so co-located X1/Y1 pins are 100% individually clickable
    for (let i = layouts.length - 1; i >= 0; i--) {
      const b = layouts[i]!;
      if (
        clickSX >= b.lx - 3 &&
        clickSX <= b.lx + b.w + 3 &&
        clickSY >= b.ly - 3 &&
        clickSY <= b.ly + b.h + 3
      ) {
        return b.pinId;
      }
    }

    // 2. Fall back to pin circle reticles
    for (let i = layouts.length - 1; i >= 0; i--) {
      const b = layouts[i]!;
      if (Math.hypot(b.sx - clickSX, b.sy - clickSY) <= 14) {
        return b.pinId;
      }
    }
    return null;
  };

  const hitTestPoint = (imgPt: PixelPoint): DigitizedPoint | null => {
    const state = useStudioStore.getState();
    const ds = getActiveDataset(state);
    if (!ds.visible) return null;
    const tol = 10 / state.zoom;
    let best: DigitizedPoint | null = null;
    let bestDist = Infinity;
    for (let i = ds.points.length - 1; i >= 0; i--) {
      const p = ds.points[i]!;
      const dist = Math.hypot(p.px - imgPt.px, p.py - imgPt.py);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        best = p;
      }
    }
    return best;
  };

  const hitTestAnyVisiblePoint = (
    imgPt: PixelPoint,
  ): { datasetId: string; point: DigitizedPoint } | null => {
    const state = useStudioStore.getState();
    const activeHit = hitTestPoint(imgPt);
    if (activeHit) {
      return { datasetId: state.project.activeDatasetId, point: activeHit };
    }
    const tol = 10 / state.zoom;
    let best: { datasetId: string; point: DigitizedPoint } | null = null;
    let bestDist = Infinity;
    for (let dIdx = state.project.datasets.length - 1; dIdx >= 0; dIdx--) {
      const ds = state.project.datasets[dIdx]!;
      if (!ds.visible || ds.id === state.project.activeDatasetId) continue;
      for (let i = ds.points.length - 1; i >= 0; i--) {
        const p = ds.points[i]!;
        const dist = Math.hypot(p.px - imgPt.px, p.py - imgPt.py);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          best = { datasetId: ds.id, point: p };
        }
      }
    }
    return best;
  };

  const hitTestErrorBarHandle = (
    imgPt: PixelPoint,
    options?: { onlySelected?: boolean; radiusScreenPx?: number },
  ): {
    pointId: string;
    edge: ErrorBarEdge;
  } | null => {
    const state = useStudioStore.getState();
    const ds = getActiveDataset(state);
    if (!ds.visible) return null;

    const onlySelected = options?.onlySelected ?? false;
    if (onlySelected && !state.selectedPointId) return null;

    const radiusScreenPx = options?.radiusScreenPx ?? (onlySelected ? 8 : 11);
    const tol = radiusScreenPx / state.zoom;

    let bestHit: { pointId: string; edge: ErrorBarEdge } | null = null;
    let bestCapDist = Infinity;

    for (const p of ds.points) {
      if (!p.errPx) continue;
      if (onlySelected && p.id !== state.selectedPointId) continue;

      const pointDist = Math.hypot(p.px - imgPt.px, p.py - imgPt.py);
      const candidates: Array<{ edge: ErrorBarEdge; cx: number; cy: number }> = [];
      if (p.errPx.yTopPy !== undefined) {
        candidates.push({ edge: 'yTopPy', cx: p.px, cy: p.errPx.yTopPy });
      }
      if (p.errPx.yBottomPy !== undefined) {
        candidates.push({ edge: 'yBottomPy', cx: p.px, cy: p.errPx.yBottomPy });
      }
      if (p.errPx.xLeftPx !== undefined) {
        candidates.push({ edge: 'xLeftPx', cx: p.errPx.xLeftPx, cy: p.py });
      }
      if (p.errPx.xRightPx !== undefined) {
        candidates.push({ edge: 'xRightPx', cx: p.errPx.xRightPx, cy: p.py });
      }

      for (const c of candidates) {
        const capDist = Math.hypot(c.cx - imgPt.px, c.cy - imgPt.py);
        if (capDist <= tol && capDist < pointDist && capDist < bestCapDist) {
          bestCapDist = capDist;
          bestHit = { pointId: p.id, edge: c.edge };
        }
      }
    }

    return bestHit;
  };

  const erasePointsAlongSegment = (
    from: PixelPoint,
    to: PixelPoint,
    radiusImgPx: number,
    drag: Extract<DragInteraction, { kind: 'erase-points' }>,
  ) => {
    const state = useStudioStore.getState();
    const dist = Math.hypot(to.px - from.px, to.py - from.py);
    const stepSize = Math.max(1, radiusImgPx * 0.45);
    const steps = Math.max(1, Math.ceil(dist / stepSize));
    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 1 : i / steps;
      const sx = from.px + (to.px - from.px) * t;
      const sy = from.py + (to.py - from.py) * t;
      const removed = state.erasePointsWithinRadius(
        sx,
        sy,
        radiusImgPx,
        !drag.historyRecorded,
      );
      if (removed > 0) {
        drag.historyRecorded = true;
        drag.erasedCount += removed;
      }
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!processedCanvas) return;
    if (pointerRafRef.current !== null) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }
    pendingPointerRef.current = null;
    pendingBrushSegmentsRef.current = [];
    pendingEraseSegmentsRef.current = [];

    const canvas = canvasRef.current;
    canvas?.setPointerCapture(e.pointerId);

    const state = useStudioStore.getState();
    const imgPt = screenToImage(e.clientX, e.clientY);

    // Right-click drag, middle-click drag, or Space+drag pans smoothly in ANY tool
    if (e.button === 2 || e.button === 1 || spaceHeldRef.current) {
      if (e.button === 2) setIsRightPanning(true);
      updateHoverCurveCue(null);
      updateHoverCursor('none');
      dragRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: state.panX,
        startPanY: state.panY,
        moved: false,
        isSecondaryButton: e.button === 2 || e.button === 1,
        clickedImgPt: imgPt,
        clickedInkRgb: null,
      };
      return;
    }
    if (e.button !== 0) return;

    if (state.activeTool === 'erase-points') {
      state.setSelectedPinId(null);
      state.setSelectedPointId(null);
      const drag: Extract<DragInteraction, { kind: 'erase-points' }> = {
        kind: 'erase-points',
        last: imgPt,
        historyRecorded: false,
        erasedCount: 0,
      };
      dragRef.current = drag;
      erasePointsAlongSegment(
        imgPt,
        imgPt,
        ERASE_POINT_RADIUS_SCREEN_PX / state.zoom,
        drag,
      );
      return;
    }

    if (state.activeTool === 'eyedropper') {
      const sampled = sampleClickableInk(
        imgPt,
        state.processedImageData,
        state.detectedBackgroundRgb,
        true,
      );
      if (sampled) {
        void smartExtractAtPoint(sampled.pt, sampled.rgb);
      } else {
        const rgb = sampleRgbAt(imgPt);
        if (rgb) {
          void smartExtractAtPoint(imgPt, rgb);
        }
      }
      return;
    }

    if (state.activeTool === 'colorbar' || state.activeInspectorTab === 'heatmap') {
      const tol = 12 / state.zoom;
      if (
        Math.hypot(
          state.colorbarDraft.start.px - imgPt.px,
          state.colorbarDraft.start.py - imgPt.py,
        ) <= tol
      ) {
        dragRef.current = { kind: 'colorbar', endpoint: 'start' };
        return;
      }
      if (
        Math.hypot(
          state.colorbarDraft.end.px - imgPt.px,
          state.colorbarDraft.end.py - imgPt.py,
        ) <= tol
      ) {
        dragRef.current = { kind: 'colorbar', endpoint: 'end' };
        return;
      }
      if (state.activeTool === 'colorbar') {
        state.updateColorbarDraft({ start: imgPt, end: imgPt });
        dragRef.current = { kind: 'colorbar', endpoint: 'end' };
        return;
      }
    }

    if (state.activeTool === 'heatmap-line') {
      state.setHeatmapLineDraft({ start: imgPt, end: imgPt });
      dragRef.current = { kind: 'heatmap-line', start: imgPt, current: imgPt };
      return;
    }

    if (state.activeTool === 'error-bars') {
      const hitCap = hitTestErrorBarHandle(imgPt, { onlySelected: false });
      if (hitCap) {
        state.setSelectedPinId(null);
        state.setSelectedPointId(hitCap.pointId);
        updateHoverCursor(
          hitCap.edge === 'yTopPy' || hitCap.edge === 'yBottomPy'
            ? 'ns-resize'
            : 'ew-resize',
        );
        dragRef.current = {
          kind: 'errorbar',
          pointId: hitCap.pointId,
          edge: hitCap.edge,
          startClientX: e.clientX,
          startClientY: e.clientY,
          historyRecorded: false,
        };
        return;
      }
      const hitPt = hitTestPoint(imgPt);
      if (hitPt) {
        state.setSelectedPinId(null);
        state.setSelectedPointId(hitPt.id);
        updateHoverCursor('pointer');
        if (!hitPt.errPx) {
          state.pushHistorySnapshot('Add error bars');
          state.updatePointErrorBarPx(hitPt.id, 'yTopPy', hitPt.py - 18, false);
          state.updatePointErrorBarPx(hitPt.id, 'yBottomPy', hitPt.py + 18, false);
        }
        return;
      }
    }

    if (state.activeTool === 'calibrate') {
      const pinId = hitTestPin(imgPt);
      if (pinId) {
        state.setSelectedPointId(null);
        state.setSelectedPinId(pinId);
        dragRef.current = {
          kind: 'pin',
          pinId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          historyRecorded: false,
        };
        return;
      }
      state.placeCalibrationPinAt(imgPt.px, imgPt.py);
      return;
    }

    if (state.activeTool === 'manual-point') {
      state.setSelectedPinId(null);
      const hitPt = hitTestPoint(imgPt);
      if (hitPt) {
        state.setSelectedPointId(hitPt.id);
        dragRef.current = {
          kind: 'point',
          pointId: hitPt.id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          historyRecorded: false,
        };
        return;
      }
      const hasFreshSnap =
        state.magneticSnap &&
        !e.altKey &&
        state.cursorSnapPx !== null &&
        Math.hypot(
          imgPt.px - state.cursorSnapPx.px,
          imgPt.py - state.cursorSnapPx.py,
        ) <= 16;
      const target = hasFreshSnap && state.cursorSnapPx ? state.cursorSnapPx : imgPt;
      const newPointId = state.addManualPoint(target.px, target.py);
      if (state.autoErrorBarsOnManual && newPointId) {
        void detectErrorBarsForPoint(newPointId);
      }
      return;
    }

    if (state.activeTool === 'mask-box') {
      state.setSelectedPinId(null);
      dragRef.current = { kind: 'box-mask', start: imgPt, current: imgPt };
      setBoxPreview({ start: imgPt, current: imgPt });
      return;
    }
    if (state.activeTool === 'mask-brush' || state.activeTool === 'mask-eraser') {
      state.setSelectedPinId(null);
      const erase = state.activeTool === 'mask-eraser';
      state.pushHistorySnapshot(erase ? 'Erase mask' : 'Paint mask');
      state.applyMaskBrushStroke(imgPt, imgPt, erase, false);
      dragRef.current = { kind: 'brush-mask', last: imgPt, erase };
      return;
    }
    if (state.activeTool === 'mask-lasso') {
      state.setSelectedPinId(null);
      setLassoPoints((prev) => [...prev, imgPt]);
      return;
    }
    if (state.activeTool === 'mask-wand') {
      state.setSelectedPinId(null);
      void runMagicWand(imgPt, e.altKey);
      return;
    }

    if (state.activeTool === 'template-box') {
      state.setSelectedPinId(null);
      dragRef.current = { kind: 'template-box', start: imgPt, current: imgPt };
      setBoxPreview({ start: imgPt, current: imgPt });
      return;
    }

    if (state.activeTool === 'guided-trace') {
      state.setSelectedPinId(null);
      state.addGuidedWaypoint(imgPt);
      return;
    }

    if (state.activeTool === 'measure') {
      state.setSelectedPinId(null);
      state.addMeasureVertex(imgPt);
      return;
    }

    // Default pan/select tool: Shift+Drag marquee -> hit-test pins -> points -> selected error-bar handles -> click-on-curve / pan
    if (e.shiftKey) {
      state.setSelectedPinId(null);
      state.setSelectedPointId(null);
      updateHoverCurveCue(null);
      updateHoverCursor('none');
      dragRef.current = { kind: 'marquee', start: imgPt, current: imgPt };
      setMarqueePreview({ start: imgPt, current: imgPt });
      return;
    }

    const pinId = hitTestPin(imgPt);
    if (pinId) {
      state.setSelectedPointId(null);
      state.setSelectedPinId(pinId);
      updateHoverCurveCue(null);
      updateHoverCursor('pointer');
      dragRef.current = {
        kind: 'pin',
        pinId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        historyRecorded: false,
      };
      return;
    }
    const ptHit = hitTestAnyVisiblePoint(imgPt);
    if (ptHit) {
      if (ptHit.datasetId !== state.project.activeDatasetId) {
        state.selectDataset(ptHit.datasetId);
      }
      state.setSelectedPinId(null);
      state.setSelectedPointId(ptHit.point.id);
      updateHoverCurveCue(null);
      updateHoverCursor('pointer');
      dragRef.current = {
        kind: 'point',
        pointId: ptHit.point.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        historyRecorded: false,
      };
      return;
    }
    const errHit = hitTestErrorBarHandle(imgPt, { onlySelected: true });
    if (errHit) {
      state.setSelectedPinId(null);
      updateHoverCurveCue(null);
      updateHoverCursor(
        errHit.edge === 'yTopPy' || errHit.edge === 'yBottomPy'
          ? 'ns-resize'
          : 'ew-resize',
      );
      dragRef.current = {
        kind: 'errorbar',
        pointId: errHit.pointId,
        edge: errHit.edge,
        startClientX: e.clientX,
        startClientY: e.clientY,
        historyRecorded: false,
      };
      return;
    }

    const clickedInk =
      activeAxis.quality.isValid && activeAxis.plotType !== 'heatmap'
        ? sampleClickableInk(
            imgPt,
            state.processedImageData,
            state.detectedBackgroundRgb,
            true,
          )
        : null;

    // Clicking empty canvas dismisses open popovers immediately
    if (state.selectedPinId !== null) {
      state.setSelectedPinId(null);
    }
    if (state.selectedPointId !== null) {
      state.setSelectedPointId(null);
    }

    dragRef.current = {
      kind: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: state.panX,
      startPanY: state.panY,
      moved: false,
      isSecondaryButton: false,
      clickedImgPt: clickedInk?.pt ?? imgPt,
      clickedInkRgb: clickedInk?.rgb ?? null,
    };
  };

  const flushPendingPointerFrame = () => {
    if (pointerRafRef.current !== null) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }

    const state = useStudioStore.getState();
    if (!state.processedCanvas) {
      pendingPointerRef.current = null;
      pendingBrushSegmentsRef.current = [];
      pendingEraseSegmentsRef.current = [];
      return;
    }

    // 1. Flush any batched mask brush segments in a single store/buffer update per frame
    const brushSegs = pendingBrushSegmentsRef.current;
    if (brushSegs.length > 0) {
      pendingBrushSegmentsRef.current = [];
      state.applyMaskBrushSegments(brushSegs, brushSegs[0]!.erase, false);
    }

    // 2. Flush any batched swipe-eraser segments
    const eraseSegs = pendingEraseSegmentsRef.current;
    if (eraseSegs.length > 0) {
      pendingEraseSegmentsRef.current = [];
      const activeDrag = dragRef.current;
      if (activeDrag && activeDrag.kind === 'erase-points') {
        const radiusImgPx = ERASE_POINT_RADIUS_SCREEN_PX / state.zoom;
        for (let i = 0; i < eraseSegs.length; i++) {
          const seg = eraseSegs[i]!;
          erasePointsAlongSegment(seg.from, seg.to, radiusImgPx, activeDrag);
        }
      }
    }

    const pending = pendingPointerRef.current;
    if (!pending) return;
    pendingPointerRef.current = null;

    const { clientX, clientY, altKey } = pending;
    const latestState = useStudioStore.getState();
    const imgPt = screenToImage(clientX, clientY);
    const rgb = sampleRgbAt(imgPt);

    const preserveSnap =
      latestState.activeTool === 'manual-point' &&
      latestState.magneticSnap &&
      !altKey &&
      latestState.cursorSnapPx !== null &&
      Math.hypot(
        imgPt.px - latestState.cursorSnapPx.px,
        imgPt.py - latestState.cursorSnapPx.py,
      ) <= 14
        ? latestState.cursorSnapPx
        : null;

    latestState.setCursorTelemetry(imgPt, rgb, preserveSnap);

    if (
      latestState.activeTool === 'manual-point' &&
      latestState.magneticSnap &&
      !altKey &&
      !dragRef.current
    ) {
      if (snapTimerRef.current === null) {
        snapTimerRef.current = window.setTimeout(() => {
          snapTimerRef.current = null;
          const latest = useStudioStore.getState();
          if (
            !latest.cursorPx ||
            latest.activeTool !== 'manual-point' ||
            !latest.magneticSnap
          ) {
            return;
          }
          const queryCursor = latest.cursorPx;
          const reqSeq = ++snapRequestSeqRef.current;
          void runSnapMarker(queryCursor).then((snapped) => {
            if (snapRequestSeqRef.current !== reqSeq) return;
            const cur = useStudioStore.getState();
            if (
              cur.cursorPx &&
              cur.activeTool === 'manual-point' &&
              cur.magneticSnap &&
              Math.hypot(
                cur.cursorPx.px - queryCursor.px,
                cur.cursorPx.py - queryCursor.py,
              ) <= 16
            ) {
              cur.setCursorTelemetry(cur.cursorPx, cur.cursorRgb, snapped);
            }
          });
        }, 24);
      }
    }

    const drag = dragRef.current;
    if (!drag) {
      // Hover detection for interactive pins, points, error-bar handles, and click-on-curve tracing
      if (latestState.activeTool === 'pan' && !spaceHeldRef.current) {
        if (hitTestPin(imgPt) !== null || hitTestAnyVisiblePoint(imgPt) !== null) {
          updateHoverCursor('pointer');
          updateHoverCurveCue(null);
        } else {
          const errHit = hitTestErrorBarHandle(imgPt, { onlySelected: true });
          if (errHit) {
            updateHoverCursor(
              errHit.edge === 'yTopPy' || errHit.edge === 'yBottomPy'
                ? 'ns-resize'
                : 'ew-resize',
            );
            updateHoverCurveCue(null);
          } else {
            updateHoverCursor('none');
            const curAxis = getActiveAxis(latestState);
            if (curAxis.quality.isValid && curAxis.plotType !== 'heatmap') {
              const curveRgb = sampleClickableInkRgb(
                imgPt,
                latestState.processedImageData,
                latestState.detectedBackgroundRgb,
                false,
              );
              const rect = canvasRef.current?.getBoundingClientRect();
              if (curveRgb && rect) {
                updateHoverCurveCue({
                  sx: clientX - rect.left,
                  sy: clientY - rect.top,
                  rgb: curveRgb,
                });
              } else {
                updateHoverCurveCue(null);
              }
            } else {
              updateHoverCurveCue(null);
            }
          }
        }
      } else if (latestState.activeTool === 'error-bars' && !spaceHeldRef.current) {
        updateHoverCurveCue(null);
        const errHit = hitTestErrorBarHandle(imgPt, { onlySelected: false });
        if (errHit) {
          updateHoverCursor(
            errHit.edge === 'yTopPy' || errHit.edge === 'yBottomPy'
              ? 'ns-resize'
              : 'ew-resize',
          );
        } else if (hitTestPoint(imgPt) !== null) {
          updateHoverCursor('pointer');
        } else {
          updateHoverCursor('none');
        }
      } else {
        updateHoverCursor('none');
        updateHoverCurveCue(null);
      }
      return;
    }

    switch (drag.kind) {
      case 'pan': {
        const dx = clientX - drag.startClientX;
        const dy = clientY - drag.startClientY;
        if (Math.hypot(dx, dy) >= 4) {
          drag.moved = true;
          updateHoverCurveCue(null);
        }
        if (drag.moved || !drag.clickedInkRgb) {
          latestState.setViewport(
            latestState.zoom,
            drag.startPanX + dx,
            drag.startPanY + dy,
          );
        }
        break;
      }
      case 'marquee': {
        drag.current = imgPt;
        setMarqueePreview({ start: drag.start, current: imgPt });
        break;
      }
      case 'erase-points': {
        // Already flushed above from pendingEraseSegmentsRef
        break;
      }
      case 'pin': {
        if (
          !drag.historyRecorded &&
          Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY) < 2
        ) {
          break;
        }
        if (!drag.historyRecorded) {
          drag.historyRecorded = true;
          latestState.pushHistorySnapshot('Move calibration pin');
        }
        latestState.moveCalibrationPin(drag.pinId, imgPt.px, imgPt.py, false);
        break;
      }
      case 'point': {
        if (
          !drag.historyRecorded &&
          Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY) < 2
        ) {
          break;
        }
        if (!drag.historyRecorded) {
          drag.historyRecorded = true;
          latestState.pushHistorySnapshot('Move point');
        }
        latestState.moveDigitizedPoint(drag.pointId, imgPt.px, imgPt.py, false);
        break;
      }
      case 'errorbar': {
        if (
          !drag.historyRecorded &&
          Math.hypot(clientX - drag.startClientX, clientY - drag.startClientY) < 2
        ) {
          break;
        }
        if (!drag.historyRecorded) {
          drag.historyRecorded = true;
          latestState.pushHistorySnapshot('Adjust error bar');
        }
        const coord =
          drag.edge === 'yTopPy' || drag.edge === 'yBottomPy' ? imgPt.py : imgPt.px;
        latestState.updatePointErrorBarPx(drag.pointId, drag.edge, coord, false);
        break;
      }
      case 'colorbar': {
        latestState.updateColorbarDraft(
          drag.endpoint === 'start' ? { start: imgPt } : { end: imgPt },
        );
        break;
      }
      case 'box-mask':
      case 'template-box': {
        drag.current = imgPt;
        setBoxPreview({ start: drag.start, current: imgPt });
        break;
      }
      case 'brush-mask': {
        // Already flushed above from pendingBrushSegmentsRef
        break;
      }
      case 'heatmap-line': {
        drag.current = imgPt;
        latestState.setHeatmapLineDraft({ start: drag.start, end: imgPt });
        break;
      }
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!processedCanvas) return;

    const drag = dragRef.current;
    if (drag) {
      if (drag.kind === 'pan' && !drag.moved) {
        if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 4) {
          drag.moved = true;
        }
      } else if (drag.kind === 'brush-mask') {
        const imgPt = screenToImage(e.clientX, e.clientY);
        pendingBrushSegmentsRef.current.push({
          from: drag.last,
          to: imgPt,
          erase: drag.erase,
        });
        drag.last = imgPt;
      } else if (drag.kind === 'erase-points') {
        const imgPt = screenToImage(e.clientX, e.clientY);
        pendingEraseSegmentsRef.current.push({ from: drag.last, to: imgPt });
        drag.last = imgPt;
      }
    }

    pendingPointerRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      altKey: e.altKey,
    };

    if (pointerRafRef.current === null) {
      pointerRafRef.current = window.requestAnimationFrame(() => {
        pointerRafRef.current = null;
        flushPendingPointerFrame();
      });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    // Synchronously flush any queued rAF drag/brush/erase updates before committing pointerup
    if (
      pendingPointerRef.current !== null ||
      pendingBrushSegmentsRef.current.length > 0 ||
      pendingEraseSegmentsRef.current.length > 0
    ) {
      flushPendingPointerFrame();
    } else if (pointerRafRef.current !== null) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }

    const drag = dragRef.current;
    dragRef.current = null;
    if (isRightPanning) setIsRightPanning(false);
    if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
      canvasRef.current.releasePointerCapture(e.pointerId);
    }
    if (!drag) return;

    const state = useStudioStore.getState();

    if (drag.kind === 'pan' && !drag.moved && !drag.isSecondaryButton) {
      if (drag.clickedInkRgb) {
        void smartExtractAtPoint(drag.clickedImgPt, drag.clickedInkRgb);
        return;
      }
      if (state.selectedPointId !== null) state.setSelectedPointId(null);
      if (state.selectedPinId !== null) state.setSelectedPinId(null);
      if (state.selectedPointIds.length > 0) state.clearSelectedPoints();
      return;
    }

    if (drag.kind === 'marquee') {
      setMarqueePreview(null);
      const minX = Math.min(drag.start.px, drag.current.px);
      const maxX = Math.max(drag.start.px, drag.current.px);
      const minY = Math.min(drag.start.py, drag.current.py);
      const maxY = Math.max(drag.start.py, drag.current.py);
      const screenSpan = Math.hypot((maxX - minX) * state.zoom, (maxY - minY) * state.zoom);
      if (screenSpan >= 3) {
        const hits: string[] = [];
        for (const ds of state.project.datasets) {
          if (!ds.visible) continue;
          for (const pt of ds.points) {
            if (pt.px >= minX && pt.px <= maxX && pt.py >= minY && pt.py <= maxY) {
              hits.push(pt.id);
            }
          }
        }
        state.setSelectedPointIds(hits);
      } else {
        state.clearSelectedPoints();
      }
      return;
    }

    if (drag.kind === 'erase-points') {
      if (drag.erasedCount > 0) {
        state.showToast(
          `Erased ${drag.erasedCount} ${drag.erasedCount === 1 ? 'point' : 'points'}.`,
          'info',
        );
      }
      return;
    }

    if (drag.kind === 'box-mask') {
      setBoxPreview(null);
      const x = Math.min(drag.start.px, drag.current.px);
      const y = Math.min(drag.start.py, drag.current.py);
      const width = Math.abs(drag.current.px - drag.start.px);
      const height = Math.abs(drag.current.py - drag.start.py);
      if (width >= 2 && height >= 2) {
        state.applyMaskBoxRect({ x, y, width, height }, e.altKey);
      }
    } else if (drag.kind === 'template-box') {
      setBoxPreview(null);
      const x = Math.round(Math.min(drag.start.px, drag.current.px));
      const y = Math.round(Math.min(drag.start.py, drag.current.py));
      const width = Math.round(Math.abs(drag.current.px - drag.start.px));
      const height = Math.round(Math.abs(drag.current.py - drag.start.py));
      if (width >= 5 && height >= 5) {
        state.updateExtractionParams((p) => ({
          ...p,
          algorithm: 'template-matcher',
          templateBox: { x, y, width, height },
        }));
        state.setActiveTool('pan');
        state.showToast(
          `Captured ${width} x ${height} px marker template.`,
          'verified',
        );
      }
    } else if (drag.kind === 'heatmap-line') {
      if (
        Math.hypot(drag.current.px - drag.start.px, drag.current.py - drag.start.py) >=
        4
      ) {
        void runSampleHeatmapLine(
          drag.start,
          drag.current,
          state.heatmapLineDraft.numSamples,
        );
      }
    }
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const state = useStudioStore.getState();
    if (state.activeTool === 'mask-lasso' && lassoPoints.length >= 3) {
      state.applyMaskPolygonPoints(lassoPoints, false);
      setLassoPoints([]);
      return;
    }
    if (
      state.activeTool === 'measure' &&
      state.activeMeasureVertices.length >= 2
    ) {
      state.finishMeasurement();
      return;
    }
    if (
      state.activeTool === 'guided-trace' &&
      state.guidedPreviewPoints.length > 0
    ) {
      state.commitGuidedTrace();
      return;
    }

    // Double-clicking empty canvas margins runs Zoom-to-Fit
    if (processedCanvas) {
      const imgPt = screenToImage(e.clientX, e.clientY);
      const isOutsideImage =
        imgPt.px < 0 ||
        imgPt.py < 0 ||
        imgPt.px > processedCanvas.width ||
        imgPt.py > processedCanvas.height;
      if (isOutsideImage) {
        state.requestFitToView();
      }
    }
  };

  const totalPointCount = useMemo(
    () => datasets.reduce((sum, ds) => sum + ds.points.length, 0),
    [datasets],
  );

  const showCurveMicroCue =
    processedCanvas !== null &&
    hoverCurveCue !== null &&
    activeTool === 'pan' &&
    activeAxis.quality.isValid &&
    activeAxis.plotType !== 'heatmap' &&
    !isRightPanning &&
    !shiftHeld &&
    marqueePreview === null &&
    (activeInspectorTab === 'extract' || totalPointCount === 0);

  const cursorClass = !processedCanvas
    ? 'cursor-default'
    : isRightPanning
      ? 'cursor-grabbing'
      : activeTool === 'erase-points'
        ? cursorPx
          ? 'cursor-none'
          : 'cursor-crosshair'
        : activeTool === 'pan'
          ? shiftHeld
            ? 'cursor-crosshair'
            : hoverCursor === 'ns-resize'
              ? 'cursor-ns-resize'
              : hoverCursor === 'ew-resize'
                ? 'cursor-ew-resize'
                : hoverCurveCue !== null || hoverCursor === 'pointer'
                  ? 'cursor-pointer'
                  : 'cursor-grab active:cursor-grabbing'
          : activeTool === 'error-bars'
            ? hoverCursor === 'ns-resize'
              ? 'cursor-ns-resize'
              : hoverCursor === 'ew-resize'
                ? 'cursor-ew-resize'
                : hoverCursor === 'pointer'
                  ? 'cursor-pointer'
                  : 'cursor-crosshair'
            : 'cursor-crosshair';

  return (
    <div
      ref={containerRef}
      className="studio-canvas-layer spatial-canvas-bg select-none"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        onPointerLeave={() => {
          if (pointerRafRef.current !== null) {
            window.cancelAnimationFrame(pointerRafRef.current);
            pointerRafRef.current = null;
          }
          if (snapTimerRef.current !== null) {
            window.clearTimeout(snapTimerRef.current);
            snapTimerRef.current = null;
          }
          snapRequestSeqRef.current += 1;
          pendingPointerRef.current = null;
          updateHoverCurveCue(null);
          updateHoverCursor('none');
          useStudioStore.getState().setCursorTelemetry(null, null, null);
        }}
        className={`block h-full w-full touch-none ${cursorClass}`}
        aria-label="Interactive scientific figure digitization canvas"
      />

      {processedCanvas &&
        cursorSnapPx &&
        activeTool === 'manual-point' &&
        magneticSnap &&
        !altHeld && (
          <span
            aria-hidden="true"
            className="studio-snap-pulse"
            style={{
              transform: `translate3d(${Math.round(cursorSnapPx.px * zoom + panX)}px, ${Math.round(cursorSnapPx.py * zoom + panY)}px, 0)`,
            }}
          >
            <span className="studio-snap-pulse-ring" />
          </span>
        )}

      {showCurveMicroCue && hoverCurveCue && (
        <div
          aria-hidden="true"
          className="studio-curve-cue glass-pill"
          style={{
            left: Math.min(
              Math.max(8, hoverCurveCue.sx + 14),
              Math.max(8, stageSize.width - 172),
            ),
            top: Math.max(8, hoverCurveCue.sy - 20),
          }}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
            style={{
              backgroundColor: `rgb(${hoverCurveCue.rgb.r}, ${hoverCurveCue.rgb.g}, ${hoverCurveCue.rgb.b})`,
            }}
          />
          <span>Click to extract series</span>
        </div>
      )}
    </div>
  );
}
