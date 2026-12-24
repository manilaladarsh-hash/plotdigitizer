import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { dataToPixel, getAxisBounds } from '../core/calibration/index.ts';
import { deltaE76, rgbToLab } from '../core/cv/index.ts';
import {
  getActiveAxis,
  getActiveDataset,
  useStudioStore,
  type DetectedPlotBoxOffer,
} from '../store/studioStore.ts';
import type { CVWorkerClientContract } from '../types/contracts.ts';
import type {
  AxisSystem,
  ColorFilterConfig,
  ExtractionParams,
  PixelPoint,
  RectPx,
  RgbColor,
} from '../types/domain.ts';
import type {
  AutoCalibrateResult,
  ExtractedCandidatePoint,
  PaletteSwatch,
} from '../types/worker.ts';
import { createCVWorkerClient } from '../workers/cvClient.ts';

export interface CVActions {
  runExtractionNow: (commitImmediately?: boolean) => Promise<void>;
  runTraceAllCurves: () => Promise<void>;
  smartExtractAtPoint: (imgPt: PixelPoint, rgb: RgbColor) => Promise<void>;
  commitAndOptionallyDetectErrorBars: () => Promise<void>;
  detectErrorBarsForPoint: (pointId: string) => Promise<void>;
  runAutoPlotBox: () => Promise<void>;
  runAutoCalibrateWithOcr: (options?: {
    silent?: boolean;
    panelIndex?: number;
    autoApply?: boolean;
  }) => Promise<AutoCalibrateResult | null>;
  runFullAutoDigitize: () => Promise<void>;
  runRemoveGrid: () => Promise<void>;
  runDetectErrorBars: () => Promise<void>;
  runInkCheck: () => Promise<void>;
  runMagicWand: (seed: PixelPoint, erase?: boolean) => Promise<void>;
  runCalibrateColorbar: () => Promise<void>;
  runSampleHeatmapGrid: (
    nx: number,
    ny: number,
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
  ) => Promise<void>;
  runSampleHeatmapLine: (
    startPx: PixelPoint,
    endPx: PixelPoint,
    numSamples: number,
  ) => Promise<void>;
  runSnapMarker: (cursor: PixelPoint) => Promise<PixelPoint | null>;
  runExtractPalette: () => Promise<void>;
}

const CVContext = createContext<CVActions | null>(null);

function computePlotBoxPolygon(
  axis: AxisSystem,
  allAxes: AxisSystem[],
): PixelPoint[] | undefined {
  if (!axis.quality.isValid || axis.plotType === 'bar') return undefined;
  const bounds = getAxisBounds(axis, allAxes);
  if (!bounds) return undefined;
  const c1 = dataToPixel(axis, bounds.xMin, bounds.yMin, undefined, allAxes);
  const c2 = dataToPixel(axis, bounds.xMax, bounds.yMin, undefined, allAxes);
  const c3 = dataToPixel(axis, bounds.xMax, bounds.yMax, undefined, allAxes);
  const c4 = dataToPixel(axis, bounds.xMin, bounds.yMax, undefined, allAxes);
  if (!c1 || !c2 || !c3 || !c4) return undefined;
  const poly = [c1, c2, c3, c4];
  const xs = poly.map((p) => p.px);
  const ys = poly.map((p) => p.py);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 8 || height < 8) {
    return undefined;
  }
  return poly;
}

function computePlotBoxRect(
  axis: AxisSystem,
  allAxes: AxisSystem[],
): RectPx | undefined {
  const poly = computePlotBoxPolygon(axis, allAxes);
  if (!poly || poly.length < 4) return undefined;
  const xs = poly.map((p) => p.px);
  const ys = poly.map((p) => p.py);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (maxX <= minX || maxY <= minY) return undefined;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function selectCurveSwatchesForMultiTrace(
  palette: PaletteSwatch[],
  backgroundRgb: RgbColor | null,
): PaletteSwatch[] {
  const bgLab = backgroundRgb ? rgbToLab(backgroundRgb) : null;

  const analyzed = palette.map((sw) => {
    const lab = rgbToLab(sw.rgb);
    const chroma = Math.hypot(lab.a, lab.b);
    const hueDeg = ((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360;
    const distBg = bgLab ? deltaE76(lab, bgLab) : 999;
    return { sw, lab, chroma, hueDeg, distBg };
  });

  // Prefer genuine chromatic curves (skip near-white background L* > 90 and near-black/dark-slate axis/whisker ink)
  const chromatic = analyzed.filter(
    (item) =>
      item.sw.role !== 'background' &&
      item.lab.L <= 90 &&
      item.distBg >= 14 &&
      item.chroma >= 14 &&
      !(item.lab.L < 22 && item.chroma < 18),
  );

  // Fallback for grayscale / monochrome plots when no chromatic curves exist
  const pool =
    chromatic.length > 0
      ? chromatic
      : analyzed.filter(
          (item) =>
            item.sw.role !== 'background' &&
            item.lab.L <= 85 &&
            item.distBg >= 18,
        );

  const kept: typeof analyzed = [];
  for (const cand of pool) {
    let duplicate = false;
    for (const prev of kept) {
      const dE = deltaE76(cand.lab, prev.lab);
      if (dE < 22) {
        duplicate = true;
        break;
      }
      if (cand.chroma >= 14 && prev.chroma >= 14) {
        const rawDiff = Math.abs(cand.hueDeg - prev.hueDeg);
        const hueDiff = Math.min(rawDiff, 360 - rawDiff);
        if (hueDiff < 20 && Math.abs(cand.lab.L - prev.lab.L) < 22) {
          duplicate = true;
          break;
        }
      }
    }
    if (!duplicate) {
      kept.push(cand);
      if (kept.length >= 5) break;
    }
  }

  return kept.map((item) => item.sw);
}

function sampleLocalChromaticInkForSnap(
  cursor: PixelPoint,
  imgData: ImageData,
  backgroundRgb: RgbColor | null,
): RgbColor | null {
  const cx = Math.floor(cursor.px);
  const cy = Math.floor(cursor.py);
  if (cx < 0 || cy < 0 || cx >= imgData.width || cy >= imgData.height) {
    return null;
  }

  const bgLab = backgroundRgb ? rgbToLab(backgroundRgb) : null;
  let bestRgb: RgbColor | null = null;
  let bestScore = -Infinity;

  // 9x9 local patch prioritizes vivid chromatic ink directly under the cursor (ignores nearby dark whiskers/axes)
  for (let dy = -4; dy <= 4; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= imgData.height) continue;
    for (let dx = -4; dx <= 4; dx++) {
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
      if (minC > 234 || maxC < 24 || maxC - minC < 18) continue;

      const rgb: RgbColor = { r, g, b };
      const lab = rgbToLab(rgb);
      const chroma = Math.hypot(lab.a, lab.b);
      if (lab.L > 90 || chroma < 14 || (lab.L < 22 && chroma < 18)) continue;
      if (bgLab && deltaE76(lab, bgLab) < 14) continue;

      const score = chroma - Math.hypot(dx, dy) * 4;
      if (score > bestScore) {
        bestScore = score;
        bestRgb = rgb;
      }
    }
  }

  return bestRgb;
}

function buildDetectedPlotBoxOffer(
  result: AutoCalibrateResult,
  requestedPanelIndex?: number,
): DetectedPlotBoxOffer | null {
  const hasConfidentOcr = Boolean(result.xFit && result.yFit);
  const selectedPanelIndex =
    requestedPanelIndex !== undefined &&
    requestedPanelIndex >= 0 &&
    requestedPanelIndex < result.panels.length
      ? requestedPanelIndex
      : 0;
  const activeBox = result.plotBox ?? result.panels[selectedPanelIndex] ?? null;
  const x1 = activeBox?.proposedPins.x1 ?? result.xFit?.p1;
  const x2 = activeBox?.proposedPins.x2 ?? result.xFit?.p2;
  const y1 = activeBox?.proposedPins.y1 ?? result.yFit?.p1;
  const y2 = activeBox?.proposedPins.y2 ?? result.yFit?.p2;
  if (!x1 || !x2 || !y1 || !y2) return null;
  return {
    x1,
    x2,
    y1,
    y2,
    ocrResult: result,
    selectedPanelIndex,
    hasConfidentOcr,
  };
}

function findInteriorSwatchSamplePoints(
  imgData: ImageData,
  swatch: PaletteSwatch,
  plotBoxRect: RectPx | undefined,
): PixelPoint[] {
  const targetLab = rgbToLab(swatch.rgb);
  const maxDelta = Math.max(12, Math.min(28, swatch.suggestedDeltaE));
  const box = plotBoxRect ?? {
    x: imgData.width * 0.1,
    y: imgData.height * 0.1,
    width: imgData.width * 0.8,
    height: imgData.height * 0.8,
  };
  const margin = Math.min(12, Math.floor(Math.min(box.width, box.height) * 0.08));
  const minX = Math.max(1, Math.floor(box.x + margin));
  const maxX = Math.min(imgData.width - 2, Math.ceil(box.x + box.width - margin));
  const minY = Math.max(1, Math.floor(box.y + margin));
  const maxY = Math.min(imgData.height - 2, Math.ceil(box.y + box.height - margin));
  if (maxX <= minX || maxY <= minY) return [];

  const matchesAt = (x: number, y: number): boolean => {
    const idx = (y * imgData.width + x) * 4;
    if ((imgData.data[idx + 3] ?? 255) < 128) return false;
    const lab = rgbToLab({
      r: imgData.data[idx] ?? 0,
      g: imgData.data[idx + 1] ?? 0,
      b: imgData.data[idx + 2] ?? 0,
    });
    return deltaE76(lab, targetLab) <= maxDelta;
  };

  const picks: PixelPoint[] = [];
  const scanRegion = (x0: number, x1: number, y0: number, y1: number) => {
    for (let y = y0; y <= y1 && picks.length < 3; y += 3) {
      for (let x = x0; x <= x1 && picks.length < 3; x += 3) {
        if (!matchesAt(x, y)) continue;
        // Require a local cluster (>= 4 matching pixels in 3x3) to avoid isolated anti-aliasing specks
        let cluster = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (matchesAt(x + dx, y + dy)) cluster += 1;
          }
        }
        if (cluster < 4) continue;
        if (picks.some((p) => Math.hypot(p.px - x, p.py - y) < 28)) continue;
        picks.push({ px: x + 0.5, py: y + 0.5 });
      }
    }
  };

  // Prefer the central plot band first to avoid corner legend boxes
  const coreX0 = Math.max(minX, Math.floor(box.x + box.width * 0.14));
  const coreX1 = Math.min(maxX, Math.ceil(box.x + box.width * 0.78));
  const coreY0 = Math.max(minY, Math.floor(box.y + box.height * 0.2));
  const coreY1 = Math.min(maxY, Math.ceil(box.y + box.height * 0.88));
  if (coreX1 > coreX0 && coreY1 > coreY0) {
    scanRegion(coreX0, coreX1, coreY0, coreY1);
  }
  if (picks.length < 3) {
    scanRegion(minX, maxX, minY, maxY);
  }
  return picks;
}

export function CVWorkerProvider({ children }: { children: ReactNode }) {
  const clientRef = useRef<CVWorkerClientContract | null>(null);
  const previewSeqRef = useRef(0);
  const guidedSeqRef = useRef(0);
  const syncedImageVersionRef = useRef(-1);
  const syncPromiseRef = useRef<{ version: number; promise: Promise<void> } | null>(null);

  const imageVersion = useStudioStore((s) => s.imageVersion);
  const maskVersion = useStudioStore((s) => s.maskVersion);
  const livePreviewEnabled = useStudioStore((s) => s.livePreviewEnabled);
  const activeInspectorTab = useStudioStore((s) => s.activeInspectorTab);
  const extractionParams = useStudioStore((s) => s.project.extractionParams);
  const activeAxisSystemId = useStudioStore((s) => s.project.activeAxisSystemId);
  const guidedWaypoints = useStudioStore((s) => s.guidedWaypoints);

  const getClient = useCallback((): CVWorkerClientContract => {
    if (!clientRef.current) {
      clientRef.current = createCVWorkerClient();
    }
    return clientRef.current;
  }, []);

  useEffect(() => {
    return () => {
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, []);

  const syncImageIfNeeded = useCallback(
    async (imgData: ImageData, version: number): Promise<void> => {
      if (syncedImageVersionRef.current === version) return;
      if (syncPromiseRef.current && syncPromiseRef.current.version === version) {
        await syncPromiseRef.current.promise;
        return;
      }
      const client = getClient();
      const promise = client.setImage(imgData).then(() => {
        syncedImageVersionRef.current = version;
      });
      syncPromiseRef.current = { version, promise };
      try {
        await promise;
      } finally {
        if (syncPromiseRef.current?.promise === promise) {
          syncPromiseRef.current = null;
        }
      }
    },
    [getClient],
  );

  // Sync image pixels to worker whenever processedImageData changes, and auto-detect palette
  useEffect(() => {
    const state = useStudioStore.getState();
    const imgData = state.processedImageData;
    if (!imgData) return;

    let cancelled = false;
    const client = getClient();

    void (async () => {
      try {
        await syncImageIfNeeded(imgData, imageVersion);
        if (cancelled) return;
        if (state.maskBuffer) {
          await client.updateMask(state.maskBuffer);
        }
        const pal = await client.extractPalette(8, false);
        if (cancelled) return;
        useStudioStore.getState().setPaletteResult(pal.swatches, pal.backgroundRgb);
      } catch (err) {
        if (!cancelled) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Failed to initialize CV worker.',
              'error',
            );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [imageVersion, getClient, syncImageIfNeeded]);

  // Sync mask buffer whenever maskVersion changes
  useEffect(() => {
    const state = useStudioStore.getState();
    if (!state.processedImageData) return;
    const client = getClient();
    if (state.maskBuffer) {
      void client.updateMask(state.maskBuffer);
    } else {
      void client.clearMask();
    }
  }, [maskVersion, getClient]);

  // Real-time debounced extraction preview when on Extract tab (ignoring post-commit detectErrorBars toggle)
  const previewParamsKey = useMemo(() => {
    const { detectErrorBars: _ignored, ...rest } = extractionParams;
    return JSON.stringify(rest);
  }, [extractionParams]);

  useEffect(() => {
    if (!livePreviewEnabled || activeInspectorTab !== 'extract') return;
    const state = useStudioStore.getState();
    if (!state.processedImageData) return;

    const seq = ++previewSeqRef.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        const latest = useStudioStore.getState();
        if (!latest.processedImageData) return;
        const axis = getActiveAxis(latest);
        const plotBoxPolygon = latest.project.extractionParams.clipToPlotBox
          ? computePlotBoxPolygon(axis, latest.project.axisSystems)
          : undefined;
        try {
          const client = getClient();
          if (syncedImageVersionRef.current !== latest.imageVersion) {
            await client.setImage(latest.processedImageData);
            syncedImageVersionRef.current = latest.imageVersion;
          }
          const res = await client.runExtraction(
            latest.project.extractionParams,
            axis,
            { plotBoxPolygon, isPreview: true },
          );
          if (previewSeqRef.current !== seq) return;
          useStudioStore.getState().setPreviewResult(res);
        } catch {
          // Ignore transient superseded preview errors
        }
      })();
    }, 90);

    return () => window.clearTimeout(timer);
  }, [
    livePreviewEnabled,
    activeInspectorTab,
    previewParamsKey,
    activeAxisSystemId,
    imageVersion,
    maskVersion,
    getClient,
  ]);

  // Live guided trace update whenever waypoints >= 2
  useEffect(() => {
    if (guidedWaypoints.length < 2) return;
    const state = useStudioStore.getState();
    if (!state.processedImageData) return;
    const seq = ++guidedSeqRef.current;
    const targetColor = state.project.extractionParams.colorFilter.swatches[0] ?? {
      r: 0,
      g: 114,
      b: 178,
    };
    const bgColor = state.detectedBackgroundRgb ?? { r: 255, g: 255, b: 255 };
    const stepPx = Math.max(2, state.project.extractionParams.dxPx);

    void (async () => {
      try {
        const res = await getClient().guidedTrace(
          guidedWaypoints,
          targetColor,
          bgColor,
          stepPx,
        );
        if (guidedSeqRef.current !== seq) return;
        useStudioStore
          .getState()
          .setGuidedPreview(res.rawPath, res.resampledPoints);
      } catch {
        // Ignore superseded trace errors
      }
    })();
  }, [guidedWaypoints, extractionParams.dxPx, extractionParams.colorFilter.swatches, getClient]);

  const actions = useMemo<CVActions>(() => {
    const ensureImageSynced = async (silent = false): Promise<boolean> => {
      const state = useStudioStore.getState();
      if (!state.processedImageData) {
        if (!silent) {
          state.showToast('Load a figure image before running computer vision tools.', 'warn');
        }
        return false;
      }
      await syncImageIfNeeded(state.processedImageData, state.imageVersion);
      return true;
    };

    const runTraceAllCurvesImpl = async () => {
      if (!(await ensureImageSynced())) return;
      const client = getClient();
      let state = useStudioStore.getState();
      const baseParams = state.project.extractionParams;
      const safeAlgorithm =
        baseParams.algorithm === 'template-matcher' && !baseParams.templateBox
          ? 'skeleton-ridge'
          : baseParams.algorithm;
      const isMarkers = safeAlgorithm === 'blob-markers';
      const isBars = safeAlgorithm === 'bar-smart';
      const modeNoun = isMarkers ? 'marker series' : isBars ? 'bar series' : 'curve';

      state.setCvBusy(
        true,
        isMarkers
          ? 'Extracting all detected marker series...'
          : isBars
            ? 'Extracting all detected bar series...'
            : 'Tracing all detected curves...',
      );
      try {
        if (state.autoPalette.length === 0) {
          const pal = await client.extractPalette(8, false);
          useStudioStore.getState().setPaletteResult(pal.swatches, pal.backgroundRgb);
          state = useStudioStore.getState();
        }

        const swatches = selectCurveSwatchesForMultiTrace(
          state.autoPalette,
          state.detectedBackgroundRgb,
        );
        if (swatches.length === 0) {
          useStudioStore
            .getState()
            .showToast(
              'No distinct series colors were detected. Click directly on a curve, dot, or bar to extract it.',
              'warn',
            );
          return;
        }

        const axis = getActiveAxis(state);
        const plotBoxPolygon = isBars
          ? undefined
          : computePlotBoxPolygon(axis, state.project.axisSystems);

        const entries: Array<{
          name: string;
          colorHex: string;
          points: ExtractedCandidatePoint[];
        }> = [];

        for (let i = 0; i < swatches.length; i++) {
          const sw = swatches[i]!;
          useStudioStore
            .getState()
            .setCvBusy(true, `Extracting ${modeNoun} ${i + 1} of ${swatches.length}...`);

          const swatchParams: ExtractionParams = {
            ...baseParams,
            algorithm: safeAlgorithm,
            clipToPlotBox: plotBoxPolygon ? true : baseParams.clipToPlotBox,
            colorFilter: {
              ...baseParams.colorFilter,
              mode: 'foreground',
              swatches: [sw.rgb],
              threshold: Math.max(10, Math.min(28, Math.round(sw.suggestedDeltaE))),
            },
          };

          const res = await client.runExtraction(swatchParams, axis, {
            plotBoxPolygon,
            isPreview: false,
          });
          if (res.points.length >= 2 || (swatches.length === 1 && res.points.length > 0)) {
            entries.push({
              name: `Series ${entries.length + 1}`,
              colorHex: sw.hex,
              points: res.points,
            });
          }
        }

        if (entries.length === 0) {
          useStudioStore
            .getState()
            .showToast(
              'No data points matched the detected palette. Click directly on a curve, dot, or bar to extract it.',
              'warn',
            );
          return;
        }

        const prevDatasetIds = new Set(
          useStudioStore.getState().project.datasets.map((d) => d.id),
        );
        useStudioStore.getState().commitMultiSeriesExtraction(entries);

        if (isMarkers && baseParams.detectErrorBars) {
          const after = useStudioStore.getState();
          const createdPoints = after.project.datasets
            .filter((d) => !prevDatasetIds.has(d.id))
            .flatMap((d) => d.points);
          if (createdPoints.length > 0) {
            after.setCvBusy(true, 'Measuring error bars...');
            const ebItems = await client.detectErrorBars(
              createdPoints.map((p) => ({ id: p.id, px: p.px, py: p.py })),
              5,
              120,
              true,
            );
            const detected = ebItems.filter(
              (it) =>
                it.yTopPy !== undefined ||
                it.yBottomPy !== undefined ||
                it.xLeftPx !== undefined ||
                it.xRightPx !== undefined,
            );
            if (detected.length > 0) {
              useStudioStore
                .getState()
                .applyErrorBarDetections(detected, { recordHistory: false, silent: true });
              useStudioStore
                .getState()
                .showToast(
                  `Extracted ${entries.length} ${entries.length === 1 ? 'series' : 'series'} (${createdPoints.length} points) with error bars.`,
                  'verified',
                );
            }
          }
        }
      } catch (err) {
        useStudioStore
          .getState()
          .showToast(
            err instanceof Error ? err.message : 'Multi-series extraction failed.',
            'error',
          );
      } finally {
        useStudioStore.getState().setCvBusy(false, null);
      }
    };

    return {
      runExtractionNow: async (commitImmediately = false) => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const axis = getActiveAxis(state);
        const plotBoxPolygon = state.project.extractionParams.clipToPlotBox
          ? computePlotBoxPolygon(axis, state.project.axisSystems)
          : undefined;
        state.setCvBusy(true, 'Running extraction...');
        try {
          const res = await getClient().runExtraction(
            state.project.extractionParams,
            axis,
            { plotBoxPolygon, isPreview: !commitImmediately },
          );
          useStudioStore.getState().setPreviewResult(res);
          if (commitImmediately) {
            useStudioStore.getState().commitPreviewPoints(false);
          } else {
            useStudioStore
              .getState()
              .showToast(
                `Preview ready: ${res.points.length} candidate points (${Math.round(res.durationMs)} ms).`,
                'info',
              );
          }
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Extraction failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runTraceAllCurves: runTraceAllCurvesImpl,

      smartExtractAtPoint: async (imgPt, rgb) => {
        if (!(await ensureImageSynced())) return;
        const client = getClient();
        const state = useStudioStore.getState();
        try {
          const result = await client.classifyInkAtPoint(
            imgPt,
            state.project.extractionParams.colorFilter,
          );
          if (result.kind === 'background') {
            useStudioStore
              .getState()
              .showToast(
                'Clicked background area. Click directly on a curve, scatter dot, or bar.',
                'info',
              );
            return;
          }

          const targetColor = result.suggestedColor ?? rgb;
          const latest = useStudioStore.getState();
          latest.updateExtractionParams((prev) => ({
            ...prev,
            algorithm: result.suggestedAlgorithm,
            ...(result.kind === 'scatter-marker'
              ? {
                  minBlobAreaPx: result.suggestedMinBlobAreaPx ?? prev.minBlobAreaPx,
                  maxBlobAreaPx: result.suggestedMaxBlobAreaPx ?? prev.maxBlobAreaPx,
                }
              : {}),
            colorFilter: {
              ...prev.colorFilter,
              mode: 'foreground',
              swatches: [targetColor],
            },
          }));
          latest.setActiveTool('pan');
          latest.setActiveInspectorTab('extract');
          latest.setLivePreviewEnabled(true);
          latest.clearSelectedPoints();

          const toastMessage =
            result.kind === 'scatter-marker'
              ? 'Detected scatter markers. Previewing all matching dots.'
              : result.kind === 'bar'
                ? 'Detected bars. Previewing all matching bars.'
                : 'Detected continuous curve. Previewing trace.';
          latest.showToast(toastMessage, 'info');
        } catch {
          // Graceful fallback to direct color preview if classification fails
          const latest = useStudioStore.getState();
          latest.updateExtractionParams((prev) => ({
            ...prev,
            colorFilter: {
              ...prev.colorFilter,
              mode: 'foreground',
              swatches: [rgb],
            },
          }));
          latest.setActiveTool('pan');
          latest.setActiveInspectorTab('extract');
          latest.setLivePreviewEnabled(true);
          latest.clearSelectedPoints();
          latest.showToast('Previewing matching series points.', 'info');
        }
      },

      commitAndOptionallyDetectErrorBars: async () => {
        const state = useStudioStore.getState();
        if (state.guidedPreviewPoints.length > 0) {
          state.commitGuidedTrace();
          return;
        }
        if (state.previewPoints.length === 0) return;

        const shouldDetectErrorBars = state.project.extractionParams.detectErrorBars;
        const committed = state.commitPreviewPoints(false);
        if (!shouldDetectErrorBars || committed.length === 0) return;

        if (!(await ensureImageSynced())) return;
        useStudioStore.getState().setCvBusy(true, 'Measuring error bars...');
        try {
          const items = await getClient().detectErrorBars(
            committed.map((p) => ({ id: p.id, px: p.px, py: p.py })),
            5,
            120,
            true,
          );
          const detected = items.filter(
            (it) =>
              it.yTopPy !== undefined ||
              it.yBottomPy !== undefined ||
              it.xLeftPx !== undefined ||
              it.xRightPx !== undefined,
          );
          if (detected.length > 0) {
            useStudioStore
              .getState()
              .applyErrorBarDetections(detected, { recordHistory: false, silent: true });
            const n = committed.length;
            useStudioStore
              .getState()
              .showToast(
                `Saved ${n} ${n === 1 ? 'point' : 'points'} with error bars.`,
                'verified',
              );
          }
        } catch {
          // Keep committed points intact even if error bar scan fails
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      detectErrorBarsForPoint: async (pointId) => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        let targetPt: { id: string; px: number; py: number } | null = null;
        for (const ds of state.project.datasets) {
          const hit = ds.points.find((p) => p.id === pointId);
          if (hit) {
            targetPt = { id: hit.id, px: hit.px, py: hit.py };
            break;
          }
        }
        if (!targetPt) return;

        try {
          const items = await getClient().detectErrorBars([targetPt], 5, 120, true);
          const detected = items.filter(
            (it) =>
              it.yTopPy !== undefined ||
              it.yBottomPy !== undefined ||
              it.xLeftPx !== undefined ||
              it.xRightPx !== undefined,
          );
          if (detected.length > 0) {
            useStudioStore
              .getState()
              .applyErrorBarDetections(detected, { recordHistory: false, silent: true });
          }
        } catch {
          // Keep manual placement non-blocking
        }
      },

      runAutoPlotBox: async () => {
        if (!(await ensureImageSynced())) return;
        useStudioStore.getState().setCvBusy(true, 'Detecting plot frame...');
        try {
          const detected = await getClient().detectPlotBox();
          if (detected) {
            useStudioStore.getState().applyDetectedPlotBox(detected);
          } else {
            useStudioStore
              .getState()
              .showToast(
                'No rectangular plot frame found automatically. Place pins manually.',
                'warn',
              );
          }
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Auto plot-box detection failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runAutoCalibrateWithOcr: async (options) => {
        const silent = Boolean(options?.silent);
        const autoApply = Boolean(options?.autoApply);
        const startImageVersion = useStudioStore.getState().imageVersion;

        if (!(await ensureImageSynced(silent))) return null;
        if (!silent) {
          useStudioStore.getState().setCvBusy(true, 'Reading axes and tick numbers...');
        }

        try {
          const result = await getClient().autoCalibrateWithOcr(options?.panelIndex);
          const latest = useStudioStore.getState();
          if (latest.imageVersion !== startImageVersion) {
            return null;
          }

          const latestAxis = getActiveAxis(latest);
          const hasConfidentOcr = Boolean(result.xFit && result.yFit);
          const offer = buildDetectedPlotBoxOffer(result, options?.panelIndex);

          if (autoApply) {
            if (hasConfidentOcr) {
              latest.applyOcrCalibration(result, { openPopoverIfIncomplete: true });
            } else if (offer) {
              if (latestAxis.pins.length === 0) {
                latest.setDetectedPlotBoxOffer(offer);
                if (!silent) {
                  latest.showToast(
                    result.xFit || result.yFit
                      ? 'Detected plot frame and 1 axis automatically. Review or apply pins.'
                      : 'Plot frame detected automatically. Click Apply 4 pins to enter values.',
                    'info',
                  );
                }
              } else {
                latest.applyOcrCalibration(result, { openPopoverIfIncomplete: true });
              }
            } else if (!silent) {
              latest.showToast(
                'No rectangular plot frame found automatically. Place pins manually.',
                'warn',
              );
            }
          } else if (silent) {
            const isExplicitPanelSwitch = options?.panelIndex !== undefined;
            if (
              offer &&
              (isExplicitPanelSwitch ||
                (!latestAxis.quality.isValid && latestAxis.pins.length === 0))
            ) {
              latest.setDetectedPlotBoxOffer(offer);
            }
          } else if (offer) {
            latest.setDetectedPlotBoxOffer(offer);
          } else {
            latest.showToast(
              'No rectangular plot frame found automatically. Place pins manually.',
              'warn',
            );
          }

          return result;
        } catch (err) {
          if (!silent) {
            useStudioStore
              .getState()
              .showToast(
                err instanceof Error ? err.message : 'Auto-calibration failed.',
                'error',
              );
          }
          return null;
        } finally {
          if (!silent) {
            useStudioStore.getState().setCvBusy(false, null);
          }
        }
      },

      runFullAutoDigitize: async () => {
        if (!(await ensureImageSynced())) return;
        const client = getClient();
        let state = useStudioStore.getState();
        let axis = getActiveAxis(state);

        if (!axis.quality.isValid) {
          const existingOffer = state.detectedPlotBoxOffer;
          let ocrResult: AutoCalibrateResult | null = existingOffer?.ocrResult ?? null;

          if (!ocrResult) {
            state.setCvBusy(true, 'Reading axes and tick numbers...');
            try {
              ocrResult = await client.autoCalibrateWithOcr(
                existingOffer?.selectedPanelIndex,
              );
            } catch (err) {
              useStudioStore.getState().setCvBusy(false, null);
              useStudioStore
                .getState()
                .showToast(
                  err instanceof Error ? err.message : 'Auto-calibration failed.',
                  'error',
                );
              return;
            }
            useStudioStore.getState().setCvBusy(false, null);
          }

          if (!ocrResult || (!ocrResult.plotBox && !ocrResult.xFit && !ocrResult.yFit)) {
            useStudioStore
              .getState()
              .showToast(
                'Could not read axes automatically. Place 4 calibration pins to continue.',
                'warn',
              );
            return;
          }

          const fullyCalibrated = useStudioStore
            .getState()
            .applyOcrCalibration(ocrResult, { openPopoverIfIncomplete: true });

          if (!fullyCalibrated) {
            return;
          }

          state = useStudioStore.getState();
          axis = getActiveAxis(state);
          if (!axis.quality.isValid) return;
        }

        if (axis.plotType === 'heatmap') {
          useStudioStore.getState().setActiveInspectorTab('heatmap');
          return;
        }

        if (state.autoPalette.length === 0) {
          state.setCvBusy(true, 'Detecting series colors...');
          try {
            const pal = await client.extractPalette(8, false);
            useStudioStore.getState().setPaletteResult(pal.swatches, pal.backgroundRgb);
            state = useStudioStore.getState();
          } catch {
            // Proceed gracefully even if palette extraction fails
          } finally {
            useStudioStore.getState().setCvBusy(false, null);
          }
        }

        const swatches = selectCurveSwatchesForMultiTrace(
          state.autoPalette,
          state.detectedBackgroundRgb,
        );

        if (swatches.length === 0) {
          useStudioStore
            .getState()
            .showToast(
              'Axes calibrated. Click directly on any curve, dot, or bar to extract it.',
              'verified',
            );
          return;
        }

        // Auto-classify primary swatch inside calibrated plot box so scatter/bar/curve all work in 1 click
        const imgData = state.processedImageData;
        if (imgData) {
          const plotBoxRect = computePlotBoxRect(axis, state.project.axisSystems);
          const samplePts = findInteriorSwatchSamplePoints(imgData, swatches[0]!, plotBoxRect);
          for (const samplePt of samplePts) {
            try {
              const classification = await client.classifyInkAtPoint(samplePt);
              if (classification.kind === 'background') continue;
              useStudioStore.getState().updateExtractionParams((prev) => ({
                ...prev,
                algorithm: classification.suggestedAlgorithm,
                detectErrorBars: classification.kind === 'scatter-marker',
                ...(classification.kind === 'scatter-marker'
                  ? {
                      minBlobAreaPx:
                        classification.suggestedMinBlobAreaPx ?? prev.minBlobAreaPx,
                      maxBlobAreaPx:
                        classification.suggestedMaxBlobAreaPx ?? prev.maxBlobAreaPx,
                    }
                  : {}),
              }));
              break;
            } catch {
              // Fall back to default curve tracer
            }
          }
        }

        await runTraceAllCurvesImpl();
      },

      runRemoveGrid: async () => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const axis = getActiveAxis(state);
        const plotBox = computePlotBoxRect(axis, state.project.axisSystems);
        state.setCvBusy(true, 'Removing periodic grid lines...');
        try {
          const result = await getClient().removeGrid(5, plotBox);
          useStudioStore.getState().applyGridRemovalResult(result);
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Grid removal failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runDetectErrorBars: async () => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const ds = getActiveDataset(state);
        if (ds.points.length === 0) {
          state.showToast('Digitize data markers before detecting error bars.', 'warn');
          return;
        }
        state.setCvBusy(true, 'Scanning error bar whiskers...');
        try {
          const items = await getClient().detectErrorBars(
            ds.points.map((p) => ({ id: p.id, px: p.px, py: p.py })),
            5,
            120,
            true,
          );
          useStudioStore.getState().applyErrorBarDetections(items);
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Error bar detection failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runInkCheck: async () => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const ds = getActiveDataset(state);
        const axis = getActiveAxis(state);
        const plotBox = computePlotBoxRect(axis, state.project.axisSystems);
        state.setCvBusy(true, 'Running Ink Check audit...');
        try {
          const report = await getClient().runInkCheck(
            ds.points.map((p) => ({ id: p.id, px: p.px, py: p.py })),
            state.project.extractionParams.colorFilter,
            plotBox,
          );
          useStudioStore.getState().setInkCheckReport(report);
          useStudioStore
            .getState()
            .showToast(
              `Ink check: ${Math.round(report.inkExplainedRatio * 100)}% foreground ink covered.`,
              report.offInkPointIds.length === 0 ? 'verified' : 'warn',
            );
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Ink Check failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runMagicWand: async (seed, erase = false) => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        try {
          const res = await getClient().magicWandMask(
            seed,
            state.wandToleranceDeltaE,
            erase ? 'subtract' : 'add',
          );
          useStudioStore.getState().replaceMaskBuffer(res.mask, true);
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Magic wand selection failed.',
              'error',
            );
        }
      },

      runCalibrateColorbar: async () => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const draft = state.colorbarDraft;
        state.setCvBusy(true, 'Sampling colorbar LUT...');
        try {
          const colorbar = await getClient().calibrateColorbar({
            id: getActiveAxis(state).colorbar?.id ?? `cbar_${Date.now().toString(36)}`,
            start: draft.start,
            end: draft.end,
            swathWidthPx: draft.swathWidthPx,
            zMin: draft.zMin,
            zMax: draft.zMax,
            zCenter: draft.scale === 'twoSlope' ? draft.zCenter : undefined,
            scale: draft.scale,
            linthresh: draft.scale === 'symlog' ? draft.linthresh : undefined,
            colorSpace: draft.colorSpace,
            label: draft.label,
            unit: draft.unit || undefined,
            maxDeltaE: draft.maxDeltaE,
          });
          useStudioStore.getState().setCalibratedColorbar(colorbar);
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Colorbar calibration failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runSampleHeatmapGrid: async (nx, ny, xMin, xMax, yMin, yMax) => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const axis = getActiveAxis(state);
        if (!axis.colorbar) {
          state.showToast('Calibrate the colorbar strip before sampling a 2D grid.', 'warn');
          return;
        }
        if (!axis.quality.isValid) {
          state.showToast('Calibrate the spatial X and Y axes before sampling a 2D grid.', 'warn');
          return;
        }
        state.setCvBusy(true, 'Sampling 2D heatmap grid...');
        try {
          const grid = await getClient().sampleHeatmapGrid(
            axis,
            axis.colorbar,
            nx,
            ny,
            xMin,
            xMax,
            yMin,
            yMax,
          );
          useStudioStore.getState().setHeatmapGrid(grid);
          useStudioStore
            .getState()
            .showToast(
              `Sampled ${grid.nx} x ${grid.ny} heatmap grid (${grid.outOfGamutCount} out-of-gamut cells).`,
              'verified',
            );
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Heatmap grid sampling failed.',
              'error',
            );
        } finally {
          useStudioStore.getState().setCvBusy(false, null);
        }
      },

      runSampleHeatmapLine: async (startPx, endPx, numSamples) => {
        if (!(await ensureImageSynced())) return;
        const state = useStudioStore.getState();
        const axis = getActiveAxis(state);
        if (!axis.colorbar) {
          state.showToast('Calibrate the colorbar strip first.', 'warn');
          return;
        }
        try {
          const profile = await getClient().sampleHeatmapLine(
            axis,
            axis.colorbar,
            startPx,
            endPx,
            numSamples,
          );
          useStudioStore.getState().setHeatmapProfile(profile);
        } catch (err) {
          useStudioStore
            .getState()
            .showToast(
              err instanceof Error ? err.message : 'Heatmap line cut failed.',
              'error',
            );
        }
      },

      runSnapMarker: async (cursor) => {
        const state = useStudioStore.getState();
        if (!state.processedImageData) return null;
        try {
          const client = getClient();
          const localRgb = sampleLocalChromaticInkForSnap(
            cursor,
            state.processedImageData,
            state.detectedBackgroundRgb,
          );
          let res;
          if (localRgb) {
            const localColorFilter: ColorFilterConfig = {
              mode: 'foreground',
              metric: 'lab76',
              swatches: [localRgb],
              threshold: 22,
            };
            res = await client.snapMarker(cursor, 14, localColorFilter);
            if (!res.snapped) {
              res = await client.snapMarker(cursor, 14, undefined);
            }
          } else {
            res = await client.snapMarker(cursor, 14, undefined);
          }

          const cur = useStudioStore.getState();
          if (cur.activeTool === 'manual-point' && cur.magneticSnap) {
            cur.setLastSnapKind(res.snapped ? res.featureKind : 'none');
          } else {
            cur.setLastSnapKind('none');
          }
          return res.snapped;
        } catch {
          useStudioStore.getState().setLastSnapKind('none');
          return null;
        }
      },

      runExtractPalette: async () => {
        if (!(await ensureImageSynced())) return;
        try {
          const pal = await getClient().extractPalette(8, false);
          useStudioStore.getState().setPaletteResult(pal.swatches, pal.backgroundRgb);
        } catch {
          // Ignore
        }
      },
    };
  }, [getClient, syncImageIfNeeded]);

  return <CVContext.Provider value={actions}>{children}</CVContext.Provider>;
}

export function useCVActions(): CVActions {
  const ctx = useContext(CVContext);
  if (!ctx) {
    throw new Error('useCVActions must be used inside CVWorkerProvider');
  }
  return ctx;
}
