import type {
  AxisSystem,
  CalibrationPin,
  CalibrationPinRole,
  Dataset,
  DigitizedPoint,
  ExtractionParams,
  ImageEditState,
  LineDashStyle,
  MarkerShape,
  MeasurementItem,
  PlotType,
  ProjectDocument,
  UncertaintyType,
  WpdProjectJson,
} from '../../types/domain.ts';

const OKABE_ITO = [
  '#0072B2',
  '#D55E00',
  '#009E73',
  '#CC79A7',
  '#000000',
  '#332288',
  '#882255',
  '#44AA99',
];

const MARKER_SHAPES: MarkerShape[] = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'cross',
  'plus',
  'triangle-down',
  'star',
];

const LINE_DASHES: LineDashStyle[] = ['solid', 'dashed', 'dash-dot', 'dotted'];

function createDefaultImageEdits(): ImageEditState {
  return {
    rotationDeg: 0,
    flipH: false,
    flipV: false,
    brightness: 0,
    contrast: 0,
    invert: false,
    grayscale: false,
    gridRemoved: false,
  };
}

function createDefaultExtractionParams(): ExtractionParams {
  return {
    algorithm: 'averaging-window',
    colorFilter: {
      mode: 'foreground',
      metric: 'lab76',
      swatches: [{ r: 0, g: 114, b: 178 }],
      threshold: 25,
    },
    dxPx: 10,
    dyPx: 10,
    stepUnit: 'px',
    minBlobAreaPx: 8,
    maxBlobAreaPx: 5000,
    minCircularity: 0.3,
    templateThreshold: 0.65,
    maxDashGapPx: 18,
    smoothWindow: 5,
    clipToPlotBox: true,
    plotBoxMarginPx: 2,
    detectErrorBars: false,
  };
}

function hexToRgbaTuple(hex: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return [0, 114, 178, 255];
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16), 255];
}

function rgbaTupleToHex(rgba: readonly number[] | undefined, fallbackIdx: number): string {
  if (!rgba || rgba.length < 3) return OKABE_ITO[fallbackIdx % OKABE_ITO.length]!;
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const hex = (n: number) => clamp(n).toString(16).padStart(2, '0');
  return `#${hex(rgba[0]!)}${hex(rgba[1]!)}${hex(rgba[2]!)}`.toUpperCase();
}

type WpdAxesType = WpdProjectJson['axesColl'][number]['type'];

function plotTypeToWpdType(plotType: PlotType): WpdAxesType {
  switch (plotType) {
    case 'xy':
    case 'heatmap':
      return 'XYAxes';
    case 'bar':
      return 'BarAxes';
    case 'polar':
      return 'PolarAxes';
    case 'ternary':
      return 'TernaryAxes';
    case 'map':
      return 'MapAxes';
    case 'image':
      return 'ImageAxes';
    case 'pie':
      return 'PieAxes';
    case 'radar':
      return 'RadarAxes';
    case 'circular-chart':
      return 'CircularChartRecorderAxes';
  }
}

function wpdTypeToPlotType(wpdType: string, meta?: Record<string, unknown>): PlotType {
  if (meta && meta.plotDigitizerPlotType === 'heatmap') return 'heatmap';
  switch (wpdType) {
    case 'BarAxes':
      return 'bar';
    case 'PolarAxes':
      return 'polar';
    case 'TernaryAxes':
      return 'ternary';
    case 'MapAxes':
      return 'map';
    case 'ImageAxes':
      return 'image';
    case 'PieAxes':
      return 'pie';
    case 'RadarAxes':
      return 'radar';
    case 'CircularChartRecorderAxes':
      return 'circular-chart';
    case 'XYAxes':
    default:
      return 'xy';
  }
}

function inferPinRole(plotType: PlotType, index: number, isHomography: boolean): CalibrationPinRole {
  switch (plotType) {
    case 'xy':
    case 'heatmap':
      if (isHomography) return 'corner';
      return (['x1', 'x2', 'y1', 'y2'][index] ?? 'corner') as CalibrationPinRole;
    case 'bar':
      return index === 0 ? 'barBase' : 'barTop';
    case 'polar':
      return (['polarOrigin', 'polarP1', 'polarP2'][index] ?? 'polarP2') as CalibrationPinRole;
    case 'ternary':
      return (['ternaryA', 'ternaryB', 'ternaryC'][index] ?? 'ternaryC') as CalibrationPinRole;
    case 'map':
      return index === 0 ? 'mapA' : 'mapB';
    case 'pie':
      return index === 0 ? 'pieCenter' : 'pieStart';
    case 'radar':
      return index === 0 ? 'radarCenter' : 'radarTip';
    case 'circular-chart':
      return (
        ['circularPen0', 'circularPen1', 'circularPen2', 'circularRim1', 'circularRim2'][index] ??
        'circularRim2'
      ) as CalibrationPinRole;
    case 'image':
    default:
      return 'corner';
  }
}

function parseMaybeNumber(v: string | number | null | undefined): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
    const ms = Date.parse(v.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

/**
 * Serialize native PlotDigitizer project document to formatted JSON.
 */
export function serializeProjectJson(project: ProjectDocument): string {
  return JSON.stringify(project, null, 2);
}

/**
 * Deserialize and validate a native PlotDigitizer `.pdproj.json` document.
 */
export function deserializeProjectJson(raw: string): ProjectDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid project JSON: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Project JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.app !== 'PlotDigitizer' || !Array.isArray(obj.axisSystems) || !Array.isArray(obj.datasets)) {
    throw new Error('JSON is not a valid PlotDigitizer project document');
  }

  const now = new Date().toISOString();
  const axisSystems = obj.axisSystems as AxisSystem[];
  const datasets = obj.datasets as Dataset[];

  return {
    schemaVersion: '1.0.0',
    app: 'PlotDigitizer',
    title: typeof obj.title === 'string' ? obj.title : 'Untitled Project',
    createdAtIso: typeof obj.createdAtIso === 'string' ? obj.createdAtIso : now,
    updatedAtIso: typeof obj.updatedAtIso === 'string' ? obj.updatedAtIso : now,
    imageMeta: (obj.imageMeta as ProjectDocument['imageMeta']) ?? null,
    imageEdits: {
      ...createDefaultImageEdits(),
      ...((obj.imageEdits as Partial<ImageEditState>) ?? {}),
    },
    imageDataUrl: typeof obj.imageDataUrl === 'string' ? obj.imageDataUrl : undefined,
    axisSystems,
    activeAxisSystemId:
      typeof obj.activeAxisSystemId === 'string'
        ? obj.activeAxisSystemId
        : (axisSystems[0]?.id ?? ''),
    datasets,
    activeDatasetId:
      typeof obj.activeDatasetId === 'string' ? obj.activeDatasetId : (datasets[0]?.id ?? ''),
    measurements: Array.isArray(obj.measurements) ? (obj.measurements as MeasurementItem[]) : [],
    extractionParams: {
      ...createDefaultExtractionParams(),
      ...((obj.extractionParams as Partial<ExtractionParams>) ?? {}),
    },
  };
}

/**
 * Export a PlotDigitizer project to the exact Automeris WebPlotDigitizer `version: [4, 2]` JSON schema.
 */
export function exportWpdJson(project: ProjectDocument): WpdProjectJson {
  const axisNameById = new Map<string, string>(project.axisSystems.map((a) => [a.id, a.name]));

  const axesColl: WpdProjectJson['axesColl'] = project.axisSystems.map((ax) => {
    const isLogX = ax.xScale.type === 'log10';
    const isLogY = ax.yScale.type === 'log10';

    const wpdAxis: WpdProjectJson['axesColl'][number] = {
      name: ax.name,
      type: plotTypeToWpdType(ax.plotType),
      isLogX,
      isLogY,
      noRotation: ax.noRotation ?? false,
      isLog: ax.plotType === 'polar' ? ax.polarRadialScale === 'log10' : isLogY,
      isRotated: ax.barRotated ?? false,
      isDegrees: (ax.polarAngleUnit ?? 'deg') === 'deg',
      isClockwise:
        ax.plotType === 'polar'
          ? ax.polarDirection === 'cw'
          : ax.plotType === 'pie'
            ? (ax.pieDirection ?? 'cw') === 'cw'
            : ax.plotType === 'radar'
              ? (ax.radarDirection ?? 'cw') === 'cw'
              : false,
      isRange100: (ax.ternaryRangeSum ?? 100) === 100,
      isNormalOrientation: (ax.ternaryOrientation ?? 'ccw') === 'ccw',
      scaleLength: ax.mapScaleLength,
      unitString: ax.mapUnit,
      originLocation: ax.mapOriginLocation,
      calibrationPoints: ax.pins.map((pin) => ({
        px: pin.px,
        py: pin.py,
        dx: pin.rawInputX ?? (pin.valX !== undefined ? String(pin.valX) : null),
        dy: pin.rawInputY ?? (pin.valY !== undefined ? String(pin.valY) : null),
        dz: pin.valZ !== undefined ? String(pin.valZ) : null,
      })),
      metadata: {
        plotDigitizerId: ax.id,
        plotDigitizerPlotType: ax.plotType,
        calibrationModel: ax.calibrationModel,
        xScale: ax.xScale,
        yScale: ax.yScale,
        pinRoles: ax.pins.map((p) => p.role),
        sharedXAxisId: ax.sharedXAxisId,
        secondaryOf: ax.sharedXAxisId ? axisNameById.get(ax.sharedXAxisId) : undefined,
        barOrientation: ax.barOrientation,
        pieEllipse: ax.pieEllipse,
        radarSpokes: ax.radarSpokes,
        radarMin: ax.radarMin,
        radarMax: ax.radarMax,
        radarSpokeRanges: ax.radarSpokeRanges,
        circularChart: ax.circularChart,
        colorbar: ax.colorbar,
        homography: ax.homography,
        inverseHomography: ax.inverseHomography,
        imageHeightPx: ax.imageHeightPx,
      },
    };

    if (ax.breaks && (ax.breaks.x.length > 0 || ax.breaks.y.length > 0)) {
      wpdAxis.breaks = {
        x: ax.breaks.x.map((b) => ({
          p1: { x: b.p1.px, y: b.p1.py },
          p2: { x: b.p2.px, y: b.p2.py },
          v1: b.rawV1 ?? String(b.v1),
          v2: b.rawV2 ?? String(b.v2),
        })),
        y: ax.breaks.y.map((b) => ({
          p1: { x: b.p1.px, y: b.p1.py },
          p2: { x: b.p2.px, y: b.p2.py },
          v1: b.rawV1 ?? String(b.v1),
          v2: b.rawV2 ?? String(b.v2),
        })),
      };
    }

    return wpdAxis;
  });

  const datasetColl: WpdProjectJson['datasetColl'] = project.datasets.map((ds) => {
    const axesName = axisNameById.get(ds.axisSystemId) ?? project.axisSystems[0]?.name ?? 'XY';
    const data: WpdProjectJson['datasetColl'][number]['data'] = ds.points.map((pt) => {
      const value =
        pt.z !== undefined && pt.z !== null ? [pt.x, pt.y, pt.z] : [pt.x, pt.y];

      const metadata: Record<string, unknown> = {};
      if (pt.label !== undefined) metadata.label = pt.label;
      if (pt.areaPx !== undefined) metadata.area = pt.areaPx;
      if (pt.moment !== undefined) metadata.moment = pt.moment;
      if (pt.lowerValue !== undefined) metadata.lower = pt.lowerValue;
      if (pt.excluded) metadata.excluded = true;
      if (pt.excludeReason) metadata.excludeReason = pt.excludeReason;
      if (pt.origin) metadata.origin = pt.origin;
      if (pt.yErrMinus !== undefined) metadata.yErrMinus = pt.yErrMinus;
      if (pt.yErrPlus !== undefined) metadata.yErrPlus = pt.yErrPlus;
      if (pt.xErrMinus !== undefined) metadata.xErrMinus = pt.xErrMinus;
      if (pt.xErrPlus !== undefined) metadata.xErrPlus = pt.xErrPlus;
      if (pt.confidenceDeltaE !== undefined) metadata.confidenceDeltaE = pt.confidenceDeltaE;

      const entry: WpdProjectJson['datasetColl'][number]['data'][number] = {
        x: pt.px,
        y: pt.py,
        value,
        manual: pt.origin === 'manual',
        interpolated: pt.origin === 'interpolated',
        tuple: pt.tupleIndex,
        group: pt.groupIndex,
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      };

      if (pt.errPx) {
        const eb: NonNullable<typeof entry.errorBars> = {};
        if (pt.errPx.yTopPy !== undefined || pt.errPx.yBottomPy !== undefined) {
          eb.y = [
            { x: pt.px, y: pt.errPx.yTopPy ?? pt.py, mirrored: pt.errMirrored },
            { x: pt.px, y: pt.errPx.yBottomPy ?? pt.py, mirrored: pt.errMirrored },
          ];
        }
        if (pt.errPx.xLeftPx !== undefined || pt.errPx.xRightPx !== undefined) {
          eb.x = [
            { x: pt.errPx.xLeftPx ?? pt.px, y: pt.py, mirrored: pt.errMirrored },
            { x: pt.errPx.xRightPx ?? pt.px, y: pt.py, mirrored: pt.errMirrored },
          ];
        }
        if (eb.x || eb.y) entry.errorBars = eb;
      }

      if (pt.boxPlot) {
        entry.box = {
          dir: pt.boxPlot.orientation,
          edges: [
            { x: pt.boxPlot.q1Px.px, y: pt.boxPlot.q1Px.py },
            { x: pt.boxPlot.q3Px.px, y: pt.boxPlot.q3Px.py },
          ],
          whiskers:
            pt.boxPlot.whiskerLowPx && pt.boxPlot.whiskerHighPx
              ? [
                  { x: pt.boxPlot.whiskerLowPx.px, y: pt.boxPlot.whiskerLowPx.py },
                  { x: pt.boxPlot.whiskerHighPx.px, y: pt.boxPlot.whiskerHighPx.py },
                ]
              : undefined,
        };
      }

      return entry;
    });

    return {
      name: ds.name,
      axesName,
      colorRGB: hexToRgbaTuple(ds.color),
      metadataKeys: ['label', 'area', 'moment'],
      groupNames: ds.groupNames,
      metadata: {
        plotDigitizerId: ds.id,
        color: ds.color,
        markerShape: ds.markerShape,
        lineDash: ds.lineDash,
        visible: ds.visible,
        uncertaintyType: ds.uncertaintyType,
      },
      data,
      autoDetectionData: null,
    };
  });

  const measurementColl: NonNullable<WpdProjectJson['measurementColl']> = project.measurements
    .filter((m) => m.kind === 'distance' || m.kind === 'angle' || m.kind === 'area')
    .map((m) => ({
      type: m.kind === 'distance' ? 'Distance' : m.kind === 'angle' ? 'Angle' : 'Area',
      name: m.label,
      axesName: axisNameById.get(m.axisSystemId),
      data: [m.vertices.flatMap((v) => [v.px, v.py])],
    }));

  return {
    version: [4, 2],
    axesColl,
    datasetColl,
    measurementColl: measurementColl.length > 0 ? measurementColl : undefined,
    misc: {
      plotDigitizer: {
        title: project.title,
        createdAtIso: project.createdAtIso,
        updatedAtIso: project.updatedAtIso,
        imageMeta: project.imageMeta,
        imageEdits: project.imageEdits,
        activeAxisSystemId: project.activeAxisSystemId,
        activeDatasetId: project.activeDatasetId,
        extractionParams: project.extractionParams,
      },
    },
  };
}

/**
 * Migrate legacy WPD v3 / v4.0 / v4.1 JSON structures to normalized WPD [4, 2] shape.
 */
function normalizeWpdRaw(raw: unknown): WpdProjectJson {
  let obj: Record<string, unknown>;
  if (typeof raw === 'string') {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  } else {
    throw new Error('Invalid WPD JSON input');
  }

  // Handle legacy v3 root wrapper { wpd: { ... } }
  if (obj.wpd && typeof obj.wpd === 'object' && !Array.isArray(obj.axesColl)) {
    const legacy = obj.wpd as Record<string, unknown>;
    const legacyCal = Array.isArray(legacy.calibration) ? legacy.calibration : [];
    const axesName = 'XY';
    const axesColl: WpdProjectJson['axesColl'] = [
      {
        name: axesName,
        type: (typeof legacy.axesType === 'string' ? legacy.axesType : 'XYAxes') as WpdAxesType,
        calibrationPoints: legacyCal.map((p: unknown) => {
          const pt = (p ?? {}) as Record<string, unknown>;
          return {
            px: Number(pt.px ?? pt.x ?? 0),
            py: Number(pt.py ?? pt.y ?? 0),
            dx: (pt.dx as string | number | null | undefined) ?? null,
            dy: (pt.dy as string | number | null | undefined) ?? null,
            dz: (pt.dz as string | number | null | undefined) ?? null,
          };
        }),
      },
    ];

    const legacyDatasets = Array.isArray(legacy.dataSeriesColl) ? legacy.dataSeriesColl : [];
    const datasetColl: WpdProjectJson['datasetColl'] = legacyDatasets.map((ds: unknown, i: number) => {
      const d = (ds ?? {}) as Record<string, unknown>;
      const rawPts = Array.isArray(d.data) ? d.data : [];
      return {
        name: typeof d.name === 'string' ? d.name : `Dataset ${i + 1}`,
        axesName,
        data: rawPts.map((pt: unknown) => {
          const p = (pt ?? {}) as Record<string, unknown>;
          return {
            x: Number(p.x ?? 0),
            y: Number(p.y ?? 0),
            value: Array.isArray(p.value) ? (p.value as number[]) : undefined,
          };
        }),
      };
    });

    return {
      version: [4, 2],
      axesColl,
      datasetColl,
    };
  }

  if (!Array.isArray(obj.axesColl) || !Array.isArray(obj.datasetColl)) {
    throw new Error('WPD JSON missing required axesColl or datasetColl arrays');
  }

  // Migrate v4.0/v4.1 array-based point metadata into v4.2 key-value objects
  const datasetColl = (obj.datasetColl as WpdProjectJson['datasetColl']).map((ds) => {
    const keys = ds.metadataKeys ?? [];
    const data = (ds.data ?? []).map((pt) => {
      if (Array.isArray(pt.metadata)) {
        const mapped: Record<string, unknown> = {};
        for (let k = 0; k < keys.length; k++) {
          const key = keys[k];
          if (key) mapped[key] = (pt.metadata as unknown[])[k];
        }
        return { ...pt, metadata: mapped };
      }
      return pt;
    });
    return { ...ds, data };
  });

  return {
    version: Array.isArray(obj.version) ? [Number(obj.version[0] ?? 4), Number(obj.version[1] ?? 2)] : [4, 2],
    axesColl: obj.axesColl as WpdProjectJson['axesColl'],
    datasetColl,
    measurementColl: Array.isArray(obj.measurementColl)
      ? (obj.measurementColl as WpdProjectJson['measurementColl'])
      : undefined,
    misc: obj.misc && typeof obj.misc === 'object' ? (obj.misc as Record<string, unknown>) : undefined,
  };
}

/**
 * Import an Automeris WebPlotDigitizer `.json` (v3, v4.0, v4.2, v5.5.1) into a PlotDigitizer `ProjectDocument`.
 */
export function importWpdJson(raw: unknown): ProjectDocument {
  const wpd = normalizeWpdRaw(raw);
  const now = new Date().toISOString();
  const pdMisc = (wpd.misc?.plotDigitizer as Record<string, unknown> | undefined) ?? undefined;

  const axisIdByName = new Map<string, string>();
  const axisSystems: AxisSystem[] = wpd.axesColl.map((ax, idx): AxisSystem => {
    const meta = (ax.metadata ?? {}) as Record<string, unknown>;
    const id = typeof meta.plotDigitizerId === 'string' ? meta.plotDigitizerId : `axis_${idx + 1}`;
    axisIdByName.set(ax.name, id);

    const plotType = wpdTypeToPlotType(ax.type, meta);
    const calibrationModel =
      meta.calibrationModel === 'homography' ? 'homography' : 'affine';
    const savedRoles = Array.isArray(meta.pinRoles) ? (meta.pinRoles as CalibrationPinRole[]) : null;

    const pins: CalibrationPin[] = (ax.calibrationPoints ?? []).map((cp, pIdx) => ({
      id: `${id}_pin_${pIdx + 1}`,
      role: savedRoles?.[pIdx] ?? inferPinRole(plotType, pIdx, calibrationModel === 'homography'),
      px: Number(cp.px ?? 0),
      py: Number(cp.py ?? 0),
      valX: parseMaybeNumber(cp.dx),
      valY: parseMaybeNumber(cp.dy),
      valZ: parseMaybeNumber(cp.dz),
      rawInputX: cp.dx !== null && cp.dx !== undefined ? String(cp.dx) : undefined,
      rawInputY: cp.dy !== null && cp.dy !== undefined ? String(cp.dy) : undefined,
    }));

    const xScale: AxisSystem['xScale'] =
      meta.xScale && typeof meta.xScale === 'object'
        ? (meta.xScale as AxisSystem['xScale'])
        : {
            type: ax.isLogX ? 'log10' : 'linear',
            label: plotType === 'polar' ? 'r' : plotType === 'ternary' ? 'A' : 'x',
          };

    const yScale: AxisSystem['yScale'] =
      meta.yScale && typeof meta.yScale === 'object'
        ? (meta.yScale as AxisSystem['yScale'])
        : {
            type: ax.isLogY || (plotType === 'bar' && ax.isLog) ? 'log10' : 'linear',
            label: plotType === 'polar' ? 'theta' : plotType === 'ternary' ? 'B' : 'y',
          };

    const breaks = ax.breaks
      ? {
          x: (ax.breaks.x ?? []).map((b, bIdx) => ({
            id: `${id}_bx_${bIdx}`,
            p1: { px: b.p1.x, py: b.p1.y },
            p2: { px: b.p2.x, py: b.p2.y },
            v1: parseMaybeNumber(b.v1) ?? 0,
            v2: parseMaybeNumber(b.v2) ?? 0,
            rawV1: b.v1,
            rawV2: b.v2,
          })),
          y: (ax.breaks.y ?? []).map((b, bIdx) => ({
            id: `${id}_by_${bIdx}`,
            p1: { px: b.p1.x, py: b.p1.y },
            p2: { px: b.p2.x, py: b.p2.y },
            v1: parseMaybeNumber(b.v1) ?? 0,
            v2: parseMaybeNumber(b.v2) ?? 0,
            rawV1: b.v1,
            rawV2: b.v2,
          })),
        }
      : undefined;

    return {
      id,
      name: ax.name || `Axis ${idx + 1}`,
      plotType,
      calibrationModel,
      noRotation: ax.noRotation,
      pins,
      xScale,
      yScale,
      breaks,
      sharedXAxisId: typeof meta.sharedXAxisId === 'string' ? meta.sharedXAxisId : undefined,
      barOrientation:
        meta.barOrientation === 'horizontal' || meta.barOrientation === 'vertical'
          ? meta.barOrientation
          : 'vertical',
      barRotated: ax.isRotated,
      polarDirection: ax.isClockwise ? 'cw' : 'ccw',
      polarAngleUnit: ax.isDegrees === false ? 'rad' : 'deg',
      polarRadialScale: ax.isLog ? 'log10' : 'linear',
      ternaryOrientation: ax.isNormalOrientation === false ? 'cw' : 'ccw',
      ternaryRangeSum: ax.isRange100 === false ? 1 : 100,
      mapScaleLength: ax.scaleLength,
      mapUnit: ax.unitString,
      mapOriginLocation: ax.originLocation ?? 'top-left',
      imageHeightPx: typeof meta.imageHeightPx === 'number' ? meta.imageHeightPx : undefined,
      pieDirection: ax.isClockwise === false ? 'ccw' : 'cw',
      pieEllipse: meta.pieEllipse as AxisSystem['pieEllipse'],
      radarSpokes: typeof meta.radarSpokes === 'number' ? meta.radarSpokes : undefined,
      radarDirection: ax.isClockwise === false ? 'ccw' : 'cw',
      radarMin: typeof meta.radarMin === 'number' ? meta.radarMin : undefined,
      radarMax: typeof meta.radarMax === 'number' ? meta.radarMax : undefined,
      radarSpokeRanges: meta.radarSpokeRanges as AxisSystem['radarSpokeRanges'],
      circularChart: meta.circularChart as AxisSystem['circularChart'],
      colorbar: meta.colorbar as AxisSystem['colorbar'],
      homography: meta.homography as AxisSystem['homography'],
      inverseHomography: meta.inverseHomography as AxisSystem['inverseHomography'],
      quality: { isValid: pins.length >= 2 || plotType === 'image', warnings: [] },
    };
  });

  // Resolve secondaryOf axis names to IDs if sharedXAxisId wasn't directly set
  wpd.axesColl.forEach((ax, idx) => {
    const meta = (ax.metadata ?? {}) as Record<string, unknown>;
    const target = axisSystems[idx];
    if (target && !target.sharedXAxisId && typeof meta.secondaryOf === 'string') {
      target.sharedXAxisId = axisIdByName.get(meta.secondaryOf);
    }
  });

  const datasets: Dataset[] = wpd.datasetColl.map((ds, dsIdx) => {
    const meta = (ds.metadata ?? {}) as Record<string, unknown>;
    const id = typeof meta.plotDigitizerId === 'string' ? meta.plotDigitizerId : `ds_${dsIdx + 1}`;
    const axisSystemId = axisIdByName.get(ds.axesName) ?? axisSystems[0]?.id ?? 'axis_1';

    const points: DigitizedPoint[] = (ds.data ?? []).map((pt, pIdx) => {
      const pMeta = (pt.metadata ?? {}) as Record<string, unknown>;
      const val = Array.isArray(pt.value) ? pt.value : [];
      const x = typeof val[0] === 'number' && Number.isFinite(val[0]) ? val[0] : pt.x;
      const y = typeof val[1] === 'number' && Number.isFinite(val[1]) ? val[1] : pt.y;
      const z = typeof val[2] === 'number' && Number.isFinite(val[2]) ? val[2] : undefined;

      const origin: DigitizedPoint['origin'] =
        typeof pMeta.origin === 'string'
          ? (pMeta.origin as DigitizedPoint['origin'])
          : pt.interpolated
            ? 'interpolated'
            : pt.manual
              ? 'manual'
              : 'auto';

      const errPx: DigitizedPoint['errPx'] = pt.errorBars
        ? {
            yTopPy: pt.errorBars.y?.[0]?.y,
            yBottomPy: pt.errorBars.y?.[1]?.y,
            xLeftPx: pt.errorBars.x?.[0]?.x,
            xRightPx: pt.errorBars.x?.[1]?.x,
          }
        : undefined;

      return {
        id: `${id}_pt_${pIdx + 1}`,
        px: pt.x,
        py: pt.y,
        x,
        y,
        z,
        yErrMinus: typeof pMeta.yErrMinus === 'number' ? pMeta.yErrMinus : undefined,
        yErrPlus: typeof pMeta.yErrPlus === 'number' ? pMeta.yErrPlus : undefined,
        xErrMinus: typeof pMeta.xErrMinus === 'number' ? pMeta.xErrMinus : undefined,
        xErrPlus: typeof pMeta.xErrPlus === 'number' ? pMeta.xErrPlus : undefined,
        errMirrored: Boolean(pt.errorBars?.y?.[0]?.mirrored || pt.errorBars?.x?.[0]?.mirrored),
        errPx,
        tupleIndex: pt.tuple,
        groupIndex: pt.group,
        lowerValue: typeof pMeta.lower === 'number' ? pMeta.lower : undefined,
        areaPx: typeof pMeta.area === 'number' ? pMeta.area : undefined,
        moment: typeof pMeta.moment === 'number' ? pMeta.moment : undefined,
        origin,
        excluded: Boolean(pMeta.excluded),
        excludeReason: typeof pMeta.excludeReason === 'string' ? pMeta.excludeReason : undefined,
        label: typeof pMeta.label === 'string' ? pMeta.label : undefined,
        confidenceDeltaE:
          typeof pMeta.confidenceDeltaE === 'number' ? pMeta.confidenceDeltaE : undefined,
      };
    });

    return {
      id,
      name: ds.name || `Dataset ${dsIdx + 1}`,
      axisSystemId,
      color:
        typeof meta.color === 'string' ? meta.color : rgbaTupleToHex(ds.colorRGB, dsIdx),
      markerShape:
        typeof meta.markerShape === 'string'
          ? (meta.markerShape as MarkerShape)
          : MARKER_SHAPES[dsIdx % MARKER_SHAPES.length]!,
      lineDash:
        typeof meta.lineDash === 'string'
          ? (meta.lineDash as LineDashStyle)
          : LINE_DASHES[dsIdx % LINE_DASHES.length]!,
      visible: typeof meta.visible === 'boolean' ? meta.visible : true,
      uncertaintyType:
        typeof meta.uncertaintyType === 'string'
          ? (meta.uncertaintyType as UncertaintyType)
          : 'unspecified',
      groupNames: ds.groupNames,
      points,
    };
  });

  const measurements: MeasurementItem[] = (wpd.measurementColl ?? []).flatMap((m, mIdx) => {
    const kind = m.type === 'Distance' ? 'distance' : m.type === 'Angle' ? 'angle' : 'area';
    const axisSystemId =
      (m.axesName ? axisIdByName.get(m.axesName) : undefined) ?? axisSystems[0]?.id ?? 'axis_1';
    return (m.data ?? []).map((flat, subIdx): MeasurementItem => {
      const vertices: Array<{ px: number; py: number }> = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        vertices.push({ px: flat[i]!, py: flat[i + 1]! });
      }
      return {
        id: `meas_${mIdx + 1}_${subIdx + 1}`,
        axisSystemId,
        kind,
        label: m.name || m.type,
        vertices,
        pixelValue: 0,
        unit: kind === 'angle' ? 'deg' : 'px',
      };
    });
  });

  return {
    schemaVersion: '1.0.0',
    app: 'PlotDigitizer',
    title: typeof pdMisc?.title === 'string' ? pdMisc.title : 'Imported WPD Project',
    createdAtIso: typeof pdMisc?.createdAtIso === 'string' ? pdMisc.createdAtIso : now,
    updatedAtIso: now,
    imageMeta: (pdMisc?.imageMeta as ProjectDocument['imageMeta']) ?? null,
    imageEdits: {
      ...createDefaultImageEdits(),
      ...((pdMisc?.imageEdits as Partial<ImageEditState>) ?? {}),
    },
    axisSystems,
    activeAxisSystemId:
      typeof pdMisc?.activeAxisSystemId === 'string'
        ? pdMisc.activeAxisSystemId
        : (axisSystems[0]?.id ?? ''),
    datasets,
    activeDatasetId:
      typeof pdMisc?.activeDatasetId === 'string'
        ? pdMisc.activeDatasetId
        : (datasets[0]?.id ?? ''),
    measurements,
    extractionParams: {
      ...createDefaultExtractionParams(),
      ...((pdMisc?.extractionParams as Partial<ExtractionParams>) ?? {}),
    },
  };
}
