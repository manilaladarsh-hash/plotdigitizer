/**
 * PlotDigitizer CV Web Worker RPC Client (`src/workers/cvClient.ts`)
 * - Wraps `new Worker(new URL('./cvWorker.ts', import.meta.url), { type: 'module' })`
 * - Monotonic jobId tracking + strict latest-wins coalescing for preview `RUN_EXTRACTION`
 *   and hover `SNAP_MARKER` (at most 1 in-flight per lane, intermediate calls dropped cleanly)
 * - Clones ImageData/mask buffers before Transferable postMessage so caller Canvas buffers stay intact
 * - Automatic lazy-loaded synchronous fallback when `typeof Worker === 'undefined'` (e.g. Node/Vitest),
 *   keeping the heavy CV engine tree-shaken out of the browser main bundle
 */

import type { CVModuleContract, CVWorkerClientContract } from '../types/contracts.ts';
import type {
  AxisSystem,
  ColorFilterConfig,
  ColorbarCalibration,
  ExtractionParams,
  HeatmapLineProfile,
  HeatmapSampleGrid,
  PixelPoint,
  RectPx,
  RgbColor,
} from '../types/domain.ts';
import type {
  AutoCalibrateResult,
  CVWorkerRequest,
  CVWorkerResponse,
  DetectedPlotBox,
  ErrorBarDetectionItem,
  ExtractedCandidatePoint,
  GridRemovalResult,
  GuidedTraceResult,
  InkCheckReport,
  InkClassificationResult,
  PaletteSwatch,
} from '../types/worker.ts';

function makeAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

interface PendingJob {
  resolve: (resp: CVWorkerResponse) => void;
  reject: (err: Error) => void;
}

interface QueuedPreview {
  params: ExtractionParams;
  axisSystem: AxisSystem;
  plotBoxPolygon?: PixelPoint[];
  resolve: (val: {
    points: ExtractedCandidatePoint[];
    matchedPixelCount: number;
    warnings: string[];
    durationMs: number;
  }) => void;
  reject: (err: Error) => void;
}

interface QueuedSnap {
  cursor: PixelPoint;
  radiusPx: number;
  colorFilter?: ColorFilterConfig;
  resolve: (val: {
    snapped: PixelPoint | null;
    featureKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';
    confidence: number;
  }) => void;
  reject: (err: Error) => void;
}

/**
 * Create a CV Worker RPC client with automatic Node/non-Worker fallback.
 */
export function createCVWorkerClient(): CVWorkerClientContract {
  const canUseWorker = typeof Worker !== 'undefined';

  if (!canUseWorker) {
    return createSyncFallbackClient();
  }

  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./cvWorker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return createSyncFallbackClient();
  }

  let disposed = false;
  let nextJobId = 1;
  const pending = new Map<number, PendingJob>();

  // Strict latest-wins preview coalescing:
  // activePreviewJobId stays set until the worker ACTUALLY finishes that jobId,
  // preventing superseded slider ticks from piling up in the worker mailbox.
  let activePreviewJobId: number | null = null;
  let activePreviewItem: QueuedPreview | null = null;
  let queuedPreview: QueuedPreview | null = null;

  // Strict latest-wins snap coalescing:
  // at most 1 SNAP_MARKER job in flight; newer cursor hovers replace the single pending slot.
  let activeSnapJobId: number | null = null;
  let activeSnapItem: QueuedSnap | null = null;
  let queuedSnap: QueuedSnap | null = null;

  const dispatchPreviewNow = (item: QueuedPreview): void => {
    if (disposed || !worker) {
      item.reject(new Error('CV Worker client has been disposed.'));
      return;
    }
    const jobId = nextJobId++;
    activePreviewJobId = jobId;
    activePreviewItem = item;
    worker.postMessage({
      type: 'RUN_EXTRACTION',
      jobId,
      params: item.params,
      axisSystem: item.axisSystem,
      plotBoxPolygon: item.plotBoxPolygon,
      isPreview: true,
    } satisfies CVWorkerRequest);
  };

  const flushQueuedPreview = (): void => {
    if (disposed || activePreviewJobId !== null || !queuedPreview) return;
    const next = queuedPreview;
    queuedPreview = null;
    dispatchPreviewNow(next);
  };

  const dispatchSnapNow = (item: QueuedSnap): void => {
    if (disposed || !worker) {
      item.reject(new Error('CV Worker client has been disposed.'));
      return;
    }
    const jobId = nextJobId++;
    activeSnapJobId = jobId;
    activeSnapItem = item;
    worker.postMessage({
      type: 'SNAP_MARKER',
      jobId,
      cursor: item.cursor,
      radiusPx: item.radiusPx,
      colorFilter: item.colorFilter,
    } satisfies CVWorkerRequest);
  };

  const flushQueuedSnap = (): void => {
    if (disposed || activeSnapJobId !== null || !queuedSnap) return;
    const next = queuedSnap;
    queuedSnap = null;
    dispatchSnapNow(next);
  };

  worker.onmessage = (event: MessageEvent<CVWorkerResponse>): void => {
    const resp = event.data;

    if (activePreviewJobId !== null && resp.jobId === activePreviewJobId) {
      activePreviewJobId = null;
      const item = activePreviewItem;
      activePreviewItem = null;
      if (item) {
        if (resp.type === 'ERROR') {
          item.reject(new Error(resp.message));
        } else if (resp.type !== 'EXTRACTION_RESULT') {
          item.reject(new Error(`Unexpected response type: ${resp.type}`));
        } else {
          item.resolve({
            points: resp.points,
            matchedPixelCount: resp.matchedPixelCount,
            warnings: resp.warnings,
            durationMs: resp.durationMs,
          });
        }
      }
      flushQueuedPreview();
      return;
    }

    if (activeSnapJobId !== null && resp.jobId === activeSnapJobId) {
      activeSnapJobId = null;
      const item = activeSnapItem;
      activeSnapItem = null;
      if (item) {
        if (resp.type === 'ERROR') {
          item.reject(new Error(resp.message));
        } else if (resp.type !== 'SNAP_MARKER_RESULT') {
          item.reject(new Error(`Unexpected response type: ${resp.type}`));
        } else {
          item.resolve({
            snapped: resp.snapped,
            featureKind: resp.featureKind,
            confidence: resp.confidence,
          });
        }
      }
      flushQueuedSnap();
      return;
    }

    const job = pending.get(resp.jobId);
    if (!job) return;
    pending.delete(resp.jobId);

    if (resp.type === 'ERROR') {
      job.reject(new Error(resp.message));
      return;
    }
    job.resolve(resp);
  };

  const rejectAllInFlight = (err: Error): void => {
    for (const [, job] of pending) {
      job.reject(err);
    }
    pending.clear();

    if (activePreviewItem) {
      activePreviewItem.reject(err);
      activePreviewItem = null;
    }
    if (queuedPreview) {
      queuedPreview.reject(err);
      queuedPreview = null;
    }
    activePreviewJobId = null;

    if (activeSnapItem) {
      activeSnapItem.reject(err);
      activeSnapItem = null;
    }
    if (queuedSnap) {
      queuedSnap.reject(err);
      queuedSnap = null;
    }
    activeSnapJobId = null;
  };

  worker.onerror = (event: ErrorEvent): void => {
    const err = new Error(event.message || 'CV Worker encountered a runtime error.');
    rejectAllInFlight(err);
  };

  const sendRequest = (
    req: CVWorkerRequest,
    transfer?: Transferable[],
  ): Promise<CVWorkerResponse> => {
    if (disposed || !worker) {
      return Promise.reject(new Error('CV Worker client has been disposed.'));
    }
    return new Promise<CVWorkerResponse>((resolve, reject) => {
      pending.set(req.jobId, { resolve, reject });
      if (transfer && transfer.length > 0) {
        worker!.postMessage(req, transfer);
      } else {
        worker!.postMessage(req);
      }
    });
  };

  return {
    async setImage(imageData: ImageData): Promise<void> {
      const jobId = nextJobId++;
      // Clone backing buffer so transferring does not neuter caller's ImageData
      const copy = new Uint8ClampedArray(imageData.data);
      await sendRequest(
        {
          type: 'SET_IMAGE',
          jobId,
          width: imageData.width,
          height: imageData.height,
          rgbaBuffer: copy.buffer,
        },
        [copy.buffer],
      );
    },

    async updateMask(mask: Uint8Array): Promise<void> {
      const jobId = nextJobId++;
      const copy = new Uint8Array(mask);
      await sendRequest(
        {
          type: 'UPDATE_MASK',
          jobId,
          maskBuffer: copy.buffer,
        },
        [copy.buffer],
      );
    },

    async clearMask(): Promise<void> {
      const jobId = nextJobId++;
      await sendRequest({ type: 'CLEAR_MASK', jobId });
    },

    runExtraction(
      params: ExtractionParams,
      axisSystem: AxisSystem,
      options?: { plotBoxPolygon?: PixelPoint[]; isPreview?: boolean },
    ): Promise<{
      points: ExtractedCandidatePoint[];
      matchedPixelCount: number;
      warnings: string[];
      durationMs: number;
    }> {
      if (options?.isPreview) {
        if (disposed || !worker) {
          return Promise.reject(new Error('CV Worker client has been disposed.'));
        }
        // Supersede any queued older preview (latest preview wins, intermediate frames dropped)
        if (queuedPreview) {
          const prevQueued = queuedPreview;
          queuedPreview = null;
          prevQueued.reject(makeAbortError('Superseded by newer preview extraction.'));
        }
        // Detach caller of in-flight preview immediately while keeping activePreviewJobId
        // occupied until the worker actually finishes that jobId
        if (activePreviewItem) {
          const prevActive = activePreviewItem;
          activePreviewItem = null;
          prevActive.reject(makeAbortError('Superseded by newer preview extraction.'));
        }
        return new Promise((resolve, reject) => {
          const item: QueuedPreview = {
            params,
            axisSystem,
            plotBoxPolygon: options.plotBoxPolygon,
            resolve,
            reject,
          };
          if (activePreviewJobId === null) {
            dispatchPreviewNow(item);
          } else {
            queuedPreview = item;
          }
        });
      }

      const jobId = nextJobId++;
      return sendRequest({
        type: 'RUN_EXTRACTION',
        jobId,
        params,
        axisSystem,
        plotBoxPolygon: options?.plotBoxPolygon,
        isPreview: false,
      }).then((resp) => {
        if (resp.type !== 'EXTRACTION_RESULT') {
          throw new Error(`Unexpected response type: ${resp.type}`);
        }
        return {
          points: resp.points,
          matchedPixelCount: resp.matchedPixelCount,
          warnings: resp.warnings,
          durationMs: resp.durationMs,
        };
      });
    },

    async guidedTrace(
      waypoints: PixelPoint[],
      targetColor: RgbColor,
      bgColor: RgbColor,
      stepPx: number,
    ): Promise<GuidedTraceResult> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'GUIDED_TRACE',
        jobId,
        waypoints,
        targetColor,
        bgColor,
        stepPx,
      });
      if (resp.type !== 'GUIDED_TRACE_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.result;
    },

    async extractPalette(
      maxColors?: number,
      useMask?: boolean,
    ): Promise<{ swatches: PaletteSwatch[]; backgroundRgb: RgbColor }> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'EXTRACT_PALETTE',
        jobId,
        maxColors,
        useMask,
      });
      if (resp.type !== 'PALETTE_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return { swatches: resp.swatches, backgroundRgb: resp.backgroundRgb };
    },

    async detectPlotBox(): Promise<DetectedPlotBox | null> {
      const jobId = nextJobId++;
      const resp = await sendRequest({ type: 'DETECT_PLOT_BOX', jobId });
      if (resp.type !== 'PLOT_BOX_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.detected;
    },

    async removeGrid(maxTiltDeg?: number, plotBox?: RectPx): Promise<GridRemovalResult> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'REMOVE_GRID',
        jobId,
        maxTiltDeg,
        plotBox,
      });
      if (resp.type !== 'GRID_REMOVAL_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.result;
    },

    snapMarker(
      cursor: PixelPoint,
      radiusPx: number,
      colorFilter?: ColorFilterConfig,
    ): Promise<{
      snapped: PixelPoint | null;
      featureKind: 'marker' | 'ridge' | 'crossing' | 'corner' | 'none';
      confidence: number;
    }> {
      if (disposed || !worker) {
        return Promise.reject(new Error('CV Worker client has been disposed.'));
      }
      if (queuedSnap) {
        const prevQueued = queuedSnap;
        queuedSnap = null;
        prevQueued.reject(makeAbortError('Superseded by newer snap marker query.'));
      }
      if (activeSnapItem) {
        const prevActive = activeSnapItem;
        activeSnapItem = null;
        prevActive.reject(makeAbortError('Superseded by newer snap marker query.'));
      }
      return new Promise((resolve, reject) => {
        const item: QueuedSnap = {
          cursor,
          radiusPx,
          colorFilter,
          resolve,
          reject,
        };
        if (activeSnapJobId === null) {
          dispatchSnapNow(item);
        } else {
          queuedSnap = item;
        }
      });
    },

    async detectErrorBars(
      points: Array<{ id: string; px: number; py: number }>,
      markerRadiusPx: number,
      maxWhiskerPx: number,
      detectHorizontal?: boolean,
    ): Promise<ErrorBarDetectionItem[]> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'DETECT_ERROR_BARS',
        jobId,
        points,
        markerRadiusPx,
        maxWhiskerPx,
        detectHorizontal,
      });
      if (resp.type !== 'ERROR_BARS_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.items;
    },

    async calibrateColorbar(
      config: Parameters<CVModuleContract['calibrateColorbarSync']>[3],
    ): Promise<ColorbarCalibration> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'CALIBRATE_COLORBAR',
        jobId,
        ...config,
      });
      if (resp.type !== 'COLORBAR_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.colorbar;
    },

    async sampleHeatmapGrid(
      axisSystem: AxisSystem,
      colorbar: ColorbarCalibration,
      nx: number,
      ny: number,
      xMin: number,
      xMax: number,
      yMin: number,
      yMax: number,
    ): Promise<HeatmapSampleGrid> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'SAMPLE_HEATMAP_GRID',
        jobId,
        axisSystem,
        colorbar,
        nx,
        ny,
        xMin,
        xMax,
        yMin,
        yMax,
      });
      if (resp.type !== 'HEATMAP_GRID_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.grid;
    },

    async sampleHeatmapLine(
      axisSystem: AxisSystem,
      colorbar: ColorbarCalibration,
      startPx: PixelPoint,
      endPx: PixelPoint,
      numSamples: number,
    ): Promise<HeatmapLineProfile> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'SAMPLE_HEATMAP_LINE',
        jobId,
        axisSystem,
        colorbar,
        startPx,
        endPx,
        numSamples,
      });
      if (resp.type !== 'HEATMAP_LINE_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.profile;
    },

    async magicWandMask(
      seed: PixelPoint,
      toleranceDeltaE: number,
      mode: 'add' | 'subtract',
    ): Promise<{ mask: Uint8Array; affectedPixels: number }> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'MAGIC_WAND_MASK',
        jobId,
        seed,
        toleranceDeltaE,
        mode,
      });
      if (resp.type !== 'MAGIC_WAND_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return {
        mask: new Uint8Array(resp.maskBuffer),
        affectedPixels: resp.affectedPixels,
      };
    },

    async runInkCheck(
      points: Array<{ id: string; px: number; py: number }>,
      colorFilter: ColorFilterConfig,
      plotBox?: RectPx,
    ): Promise<InkCheckReport> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'RUN_INK_CHECK',
        jobId,
        points,
        colorFilter,
        plotBox,
      });
      if (resp.type !== 'INK_CHECK_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.report;
    },

    async classifyInkAtPoint(
      clickPx: PixelPoint,
      colorFilter?: ColorFilterConfig,
    ): Promise<InkClassificationResult> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'CLASSIFY_INK',
        jobId,
        clickPx,
        colorFilter,
      });
      if (resp.type !== 'CLASSIFY_INK_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.result;
    },

    async autoCalibrateWithOcr(panelIndex?: number): Promise<AutoCalibrateResult> {
      const jobId = nextJobId++;
      const resp = await sendRequest({
        type: 'OCR_AUTO_CALIBRATE',
        jobId,
        panelIndex,
      });
      if (resp.type !== 'OCR_AUTO_CALIBRATE_RESULT') {
        throw new Error(`Unexpected response type: ${resp.type}`);
      }
      return resp.result;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      rejectAllInFlight(makeAbortError('CV Worker client disposed.'));
      worker?.terminate();
      worker = null;
    },
  };
}

type CVIndexModule = typeof import('../core/cv/index.ts');

/**
 * Synchronous in-process fallback client used automatically in Node/Vitest environments
 * where global `Worker` is undefined. Dynamically imports `../core/cv/index.ts` on demand
 * so production browser bundles never ship duplicate CV code on the main thread.
 */
function createSyncFallbackClient(): CVWorkerClientContract {
  let disposed = false;
  let cachedRgba: Uint8ClampedArray | null = null;
  let cachedWidth = 0;
  let cachedHeight = 0;
  let cachedMask: Uint8Array | null = null;

  const cvModulePromise: Promise<CVIndexModule> = import('../core/cv/index.ts');

  const requireImage = (): { rgba: Uint8ClampedArray; width: number; height: number } => {
    if (disposed) throw new Error('CV Worker client has been disposed.');
    if (!cachedRgba || cachedWidth <= 0 || cachedHeight <= 0) {
      throw new Error('No image loaded in CV client. Call setImage first.');
    }
    return { rgba: cachedRgba, width: cachedWidth, height: cachedHeight };
  };

  return {
    async setImage(imageData: ImageData): Promise<void> {
      if (disposed) throw new Error('CV Worker client has been disposed.');
      cachedRgba = new Uint8ClampedArray(imageData.data);
      cachedWidth = imageData.width;
      cachedHeight = imageData.height;
      cachedMask = null;
      await cvModulePromise;
    },

    async updateMask(mask: Uint8Array): Promise<void> {
      if (disposed) throw new Error('CV Worker client has been disposed.');
      cachedMask = new Uint8Array(mask);
    },

    async clearMask(): Promise<void> {
      if (disposed) throw new Error('CV Worker client has been disposed.');
      cachedMask = null;
    },

    async runExtraction(
      params: ExtractionParams,
      axisSystem: AxisSystem,
      options?: { plotBoxPolygon?: PixelPoint[]; isPreview?: boolean },
    ) {
      const cv = await cvModulePromise;
      const t0 = performance.now();
      const { rgba, width, height } = requireImage();
      const res = cv.runExtractionSync(
        rgba,
        width,
        height,
        cachedMask,
        params,
        axisSystem,
        options?.plotBoxPolygon,
      );
      return {
        points: res.points,
        matchedPixelCount: res.matchedPixelCount,
        warnings: res.warnings,
        durationMs: performance.now() - t0,
      };
    },

    async guidedTrace(waypoints, targetColor, bgColor, stepPx) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.guidedTraceSync(
        rgba,
        width,
        height,
        waypoints,
        targetColor,
        bgColor,
        stepPx,
      );
    },

    async extractPalette(maxColors, useMask) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.extractPaletteSync(
        rgba,
        width,
        height,
        useMask ? cachedMask : null,
        maxColors,
      );
    },

    async detectPlotBox() {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.detectPlotBoxSync(rgba, width, height);
    },

    async removeGrid(maxTiltDeg, plotBox) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.removeGridSync(rgba, width, height, maxTiltDeg, plotBox);
    },

    async snapMarker(cursor, radiusPx, colorFilter) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.snapMarkerSync(rgba, width, height, cursor, radiusPx, colorFilter);
    },

    async detectErrorBars(points, markerRadiusPx, maxWhiskerPx, detectHorizontal) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.detectErrorBarsSync(
        rgba,
        width,
        height,
        points,
        markerRadiusPx,
        maxWhiskerPx,
        detectHorizontal,
      );
    },

    async calibrateColorbar(config) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.calibrateColorbarSync(rgba, width, height, config);
    },

    async sampleHeatmapGrid(axisSystem, colorbar, nx, ny, xMin, xMax, yMin, yMax) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.sampleHeatmapGridSync(
        rgba,
        width,
        height,
        axisSystem,
        colorbar,
        nx,
        ny,
        xMin,
        xMax,
        yMin,
        yMax,
      );
    },

    async sampleHeatmapLine(axisSystem, colorbar, startPx, endPx, numSamples) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.sampleHeatmapLineSync(
        rgba,
        width,
        height,
        axisSystem,
        colorbar,
        startPx,
        endPx,
        numSamples,
      );
    },

    async magicWandMask(seed, toleranceDeltaE, mode) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      if (!cachedMask || cachedMask.length !== width * height) {
        cachedMask = cv.createMask(width, height);
      }
      const affectedPixels = cv.magicWandMask(
        rgba,
        width,
        height,
        cachedMask,
        seed,
        toleranceDeltaE,
        mode,
      );
      return { mask: new Uint8Array(cachedMask), affectedPixels };
    },

    async runInkCheck(points, colorFilter, plotBox) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.runInkCheckSync(rgba, width, height, points, colorFilter, plotBox);
    },

    async classifyInkAtPoint(clickPx, colorFilter) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.classifyInkAtPointSync(rgba, width, height, clickPx, colorFilter);
    },

    async autoCalibrateWithOcr(panelIndex?: number) {
      const cv = await cvModulePromise;
      const { rgba, width, height } = requireImage();
      return cv.autoCalibrateWithOcrSync(rgba, width, height, panelIndex ?? 0);
    },

    dispose(): void {
      disposed = true;
      cachedRgba = null;
      cachedMask = null;
    },
  };
}
