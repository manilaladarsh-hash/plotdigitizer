/**
 * PlotDigitizer Dedicated Computer Vision Web Worker (`src/workers/cvWorker.ts`)
 * Caches RGBA image buffer and Uint8Array ROI mask off the main thread.
 * Handles all 16 `CVWorkerRequest` message variants with Transferable buffers and timing.
 */

import type { CVWorkerRequest, CVWorkerResponse } from '../types/worker.ts';
import { initWasmAsync, preloadWasmImage } from '../wasm/bridge.ts';
import {
  autoCalibrateWithOcrSync,
  calibrateColorbarSync,
  classifyInkAtPointSync,
  createMask,
  detectBoxPlotsSync,
  detectErrorBarsSync,
  detectPlotBoxSync,
  extractPaletteSync,
  guidedTraceSync,
  magicWandMask,
  removeGridSync,
  runExtractionSync,
  runInkCheckSync,
  sampleHeatmapGridSync,
  sampleHeatmapLineSync,
  snapMarkerSync,
} from '../core/cv/index.ts';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let cachedRgba: Uint8ClampedArray | null = null;
let cachedWidth = 0;
let cachedHeight = 0;
let cachedMask: Uint8Array | null = null;

// Boot compiled Rust/WASM engine once at worker startup; buffer any messages arriving during ~3ms init
let wasmInitialized = false;
const pendingMessages: MessageEvent<CVWorkerRequest>[] = [];
const wasmBootPromise = initWasmAsync().finally(() => {
  wasmInitialized = true;
  while (pendingMessages.length > 0) {
    const next = pendingMessages.shift()!;
    handleWorkerRequest(next);
  }
});
void wasmBootPromise;

function requireImage(): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (!cachedRgba || cachedWidth <= 0 || cachedHeight <= 0) {
    throw new Error('No image loaded in CV worker. Call SET_IMAGE first.');
  }
  return { rgba: cachedRgba, width: cachedWidth, height: cachedHeight };
}

function respond(msg: CVWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(msg, transfer);
  } else {
    workerScope.postMessage(msg);
  }
}

workerScope.onmessage = (event: MessageEvent<CVWorkerRequest>): void => {
  if (!wasmInitialized) {
    pendingMessages.push(event);
    return;
  }
  handleWorkerRequest(event);
};

function handleWorkerRequest(event: MessageEvent<CVWorkerRequest>): void {
  const req = event.data;
  const t0 = performance.now();

  try {
    switch (req.type) {
      case 'SET_IMAGE': {
        cachedRgba = new Uint8ClampedArray(req.rgbaBuffer);
        cachedWidth = req.width;
        cachedHeight = req.height;
        cachedMask = null;
        // Upload RGBA once into persistent Rust/WASM linear memory (zero per-call copies)
        preloadWasmImage(cachedRgba, cachedWidth, cachedHeight);
        respond({
          type: 'ACK',
          jobId: req.jobId,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'UPDATE_MASK': {
        cachedMask = new Uint8Array(req.maskBuffer);
        respond({
          type: 'ACK',
          jobId: req.jobId,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'CLEAR_MASK': {
        cachedMask = null;
        respond({
          type: 'ACK',
          jobId: req.jobId,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'RUN_EXTRACTION': {
        const { rgba, width, height } = requireImage();
        const res = runExtractionSync(
          rgba,
          width,
          height,
          cachedMask,
          req.params,
          req.axisSystem,
          req.plotBoxPolygon,
        );
        respond({
          type: 'EXTRACTION_RESULT',
          jobId: req.jobId,
          points: res.points,
          matchedPixelCount: res.matchedPixelCount,
          isPreview: Boolean(req.isPreview),
          warnings: res.warnings,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'GUIDED_TRACE': {
        const { rgba, width, height } = requireImage();
        const result = guidedTraceSync(
          rgba,
          width,
          height,
          req.waypoints,
          req.targetColor,
          req.bgColor,
          req.stepPx,
          req.searchRadiusPx,
        );
        respond({
          type: 'GUIDED_TRACE_RESULT',
          jobId: req.jobId,
          result,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'EXTRACT_PALETTE': {
        const { rgba, width, height } = requireImage();
        const res = extractPaletteSync(
          rgba,
          width,
          height,
          req.useMask ? cachedMask : null,
          req.maxColors,
        );
        respond({
          type: 'PALETTE_RESULT',
          jobId: req.jobId,
          swatches: res.swatches,
          backgroundRgb: res.backgroundRgb,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'DETECT_PLOT_BOX': {
        const { rgba, width, height } = requireImage();
        const detected = detectPlotBoxSync(rgba, width, height);
        respond({
          type: 'PLOT_BOX_RESULT',
          jobId: req.jobId,
          detected,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'REMOVE_GRID': {
        const { rgba, width, height } = requireImage();
        const result = removeGridSync(
          rgba,
          width,
          height,
          req.maxTiltDeg,
          req.plotBox,
        );
        respond(
          {
            type: 'GRID_REMOVAL_RESULT',
            jobId: req.jobId,
            result,
            durationMs: performance.now() - t0,
          },
          [result.cleanedRgba],
        );
        break;
      }

      case 'SNAP_MARKER': {
        const { rgba, width, height } = requireImage();
        const res = snapMarkerSync(
          rgba,
          width,
          height,
          req.cursor,
          req.radiusPx,
          req.colorFilter,
        );
        respond({
          type: 'SNAP_MARKER_RESULT',
          jobId: req.jobId,
          snapped: res.snapped,
          featureKind: res.featureKind,
          confidence: res.confidence,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'DETECT_ERROR_BARS': {
        const { rgba, width, height } = requireImage();
        const items = detectErrorBarsSync(
          rgba,
          width,
          height,
          req.points,
          req.markerRadiusPx,
          req.maxWhiskerPx,
          req.detectHorizontal,
        );
        respond({
          type: 'ERROR_BARS_RESULT',
          jobId: req.jobId,
          items,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'DETECT_BOX_PLOTS': {
        const { rgba, width, height } = requireImage();
        const items = detectBoxPlotsSync(
          rgba,
          width,
          height,
          req.points,
          req.orientation,
        );
        respond({
          type: 'BOX_PLOTS_RESULT',
          jobId: req.jobId,
          items,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'CALIBRATE_COLORBAR': {
        const { rgba, width, height } = requireImage();
        const colorbar = calibrateColorbarSync(rgba, width, height, {
          id: req.id,
          start: req.start,
          end: req.end,
          swathWidthPx: req.swathWidthPx,
          zMin: req.zMin,
          zMax: req.zMax,
          zCenter: req.zCenter,
          scale: req.scale,
          linthresh: req.linthresh,
          colorSpace: req.colorSpace,
          label: req.label,
          unit: req.unit,
          maxDeltaE: req.maxDeltaE,
        });
        respond({
          type: 'COLORBAR_RESULT',
          jobId: req.jobId,
          colorbar,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'SAMPLE_HEATMAP_GRID': {
        const { rgba, width, height } = requireImage();
        const grid = sampleHeatmapGridSync(
          rgba,
          width,
          height,
          req.axisSystem,
          req.colorbar,
          req.nx,
          req.ny,
          req.xMin,
          req.xMax,
          req.yMin,
          req.yMax,
        );
        respond({
          type: 'HEATMAP_GRID_RESULT',
          jobId: req.jobId,
          grid,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'SAMPLE_HEATMAP_LINE': {
        const { rgba, width, height } = requireImage();
        const profile = sampleHeatmapLineSync(
          rgba,
          width,
          height,
          req.axisSystem,
          req.colorbar,
          req.startPx,
          req.endPx,
          req.numSamples,
        );
        respond({
          type: 'HEATMAP_LINE_RESULT',
          jobId: req.jobId,
          profile,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'RUN_INK_CHECK': {
        const { rgba, width, height } = requireImage();
        const report = runInkCheckSync(
          rgba,
          width,
          height,
          req.points,
          req.colorFilter,
          req.plotBox,
        );
        respond({
          type: 'INK_CHECK_RESULT',
          jobId: req.jobId,
          report,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'MAGIC_WAND_MASK': {
        const { rgba, width, height } = requireImage();
        if (!cachedMask || cachedMask.length !== width * height) {
          cachedMask = createMask(width, height);
        }
        const affectedPixels = magicWandMask(
          rgba,
          width,
          height,
          cachedMask,
          req.seed,
          req.toleranceDeltaE,
          req.mode,
        );
        // Transfer a copy so worker retains cachedMask intact
        const maskCopy = new Uint8Array(cachedMask);
        respond(
          {
            type: 'MAGIC_WAND_RESULT',
            jobId: req.jobId,
            maskBuffer: maskCopy.buffer,
            affectedPixels,
            durationMs: performance.now() - t0,
          },
          [maskCopy.buffer],
        );
        break;
      }

      case 'CLASSIFY_INK': {
        const { rgba, width, height } = requireImage();
        const result = classifyInkAtPointSync(
          rgba,
          width,
          height,
          req.clickPx,
          req.colorFilter,
        );
        respond({
          type: 'CLASSIFY_INK_RESULT',
          jobId: req.jobId,
          result,
          durationMs: performance.now() - t0,
        });
        break;
      }

      case 'OCR_AUTO_CALIBRATE': {
        const { rgba, width, height } = requireImage();
        const result = autoCalibrateWithOcrSync(
          rgba,
          width,
          height,
          req.panelIndex ?? 0,
        );
        respond({
          type: 'OCR_AUTO_CALIBRATE_RESULT',
          jobId: req.jobId,
          result,
          durationMs: performance.now() - t0,
        });
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    respond({
      type: 'ERROR',
      jobId: req.jobId,
      message,
    });
  }
};
