/**
 * PlotDigitizer Rust/WebAssembly Core Bridge (`src/wasm/bridge.ts`)
 *
 * Manages:
 * - Browser/Worker async initialization via Vite `?url` asset import
 * - Node/Vitest synchronous initialization via `initWasmSync(bytes)`
 * - Persistent zero-copy `WasmCvEngine` holding RGBA + mask in WASM linear memory
 *   (uploads image bytes ONCE per image load, validated by buffer identity + fingerprint)
 */

import initWasmModule, {
  initSync,
  WasmCvEngine,
  wasm_apply_tone_adjustments,
  wasm_color_distance,
  wasm_compute_auto_contrast,
  wasm_compute_exact_edt_2d,
  wasm_detect_outliers_mad,
  wasm_fit_nonlinear_lm,
  wasm_invert_3x3,
  wasm_pchip_eval,
  wasm_project_batch_homography,
  wasm_rgb_to_lab,
  wasm_rgb_to_oklab,
  wasm_rotate_fine_rgba,
  wasm_savgol_smooth,
  wasm_solve_homography,
  wasm_warp_perspective_quad,
  wasm_zhang_suen_thin,
} from './pkg/plotdigitizer_core.js';
import wasmAssetUrl from './pkg/plotdigitizer_core_bg.wasm?url';
import type { ColorSpaceMetric, RgbColor } from '../types/domain.ts';

let ready = false;
let initPromise: Promise<boolean> | null = null;
let sharedEngine: WasmCvEngine | null = null;

// Fast cache descriptor so repeated CV calls on the same image NEVER re-upload RGBA to WASM
let cachedBuf: ArrayBufferLike | null = null;
let cachedByteOffset = -1;
let cachedWidth = 0;
let cachedHeight = 0;
let cachedFp = -1;

export function isWasmReady(): boolean {
  return ready;
}

/** Initialize compiled Rust WASM asynchronously in Browser / Web Worker. */
export function initWasmAsync(): Promise<boolean> {
  if (ready) return Promise.resolve(true);
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      await initWasmModule({ module_or_path: wasmAssetUrl });
      ready = true;
      return true;
    } catch {
      return false;
    }
  })();
  return initPromise;
}

/** Synchronously initialize compiled Rust WASM from raw `.wasm` bytes (Node/Vitest). */
export function initWasmSyncFromBytes(bytes: BufferSource): boolean {
  if (ready) return true;
  try {
    initSync({ module: bytes });
    ready = true;
    return true;
  } catch {
    return false;
  }
}

function fastFingerprint(rgba: Uint8ClampedArray, width: number, height: number): number {
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ width, 16777619) >>> 0;
  h = Math.imul(h ^ height, 16777619) >>> 0;
  h = Math.imul(h ^ rgba.byteOffset, 16777619) >>> 0;
  const len = rgba.length;
  h = Math.imul(h ^ len, 16777619) >>> 0;
  if (len >= 4) {
    const step = Math.max(4, (len >> 6) & ~3);
    for (let i = 0; i < len; i += step) {
      const px =
        (rgba[i]! << 24) |
        (rgba[i + 1]! << 16) |
        (rgba[i + 2]! << 8) |
        rgba[i + 3]!;
      h = Math.imul(h ^ px, 16777619) >>> 0;
    }
    const last = len - 4;
    const lastPx =
      (rgba[last]! << 24) |
      (rgba[last + 1]! << 16) |
      (rgba[last + 2]! << 8) |
      rgba[last + 3]!;
    h = Math.imul(h ^ lastPx, 16777619) >>> 0;
  }
  return h;
}

/**
 * Get the persistent `WasmCvEngine` synced to `rgba`.
 * Uploads RGBA to WASM linear memory ONLY when image buffer/dimensions/fingerprint change!
 */
export function getSyncedWasmEngine(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): WasmCvEngine | null {
  if (!ready || width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return null;
  }
  if (!sharedEngine) {
    sharedEngine = new WasmCvEngine();
  }
  const fp = fastFingerprint(rgba, width, height);
  if (
    cachedBuf !== rgba.buffer ||
    cachedByteOffset !== rgba.byteOffset ||
    cachedWidth !== width ||
    cachedHeight !== height ||
    cachedFp !== fp
  ) {
    const view = new Uint8Array(rgba.buffer, rgba.byteOffset, width * height * 4);
    sharedEngine.set_image(view, width, height);
    cachedBuf = rgba.buffer;
    cachedByteOffset = rgba.byteOffset;
    cachedWidth = width;
    cachedHeight = height;
    cachedFp = fp;
  }
  return sharedEngine;
}

/** Explicitly pre-upload image into WASM linear memory (called on Worker `SET_IMAGE`). */
export function preloadWasmImage(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  getSyncedWasmEngine(rgba, width, height);
}

export function metricToId(metric: ColorSpaceMetric): number {
  switch (metric) {
    case 'rgb':
      return 0;
    case 'lab76':
      return 1;
    case 'ciede2000':
      return 2;
    case 'oklab':
      return 3;
    case 'hsv':
      return 4;
    default:
      return 1;
  }
}

export function packSwatchesRgb(swatches: readonly RgbColor[]): Uint8Array {
  const out = new Uint8Array(swatches.length * 3);
  for (let i = 0; i < swatches.length; i++) {
    const sw = swatches[i]!;
    out[i * 3] = sw.r & 255;
    out[i * 3 + 1] = sw.g & 255;
    out[i * 3 + 2] = sw.b & 255;
  }
  return out;
}

export {
  wasm_apply_tone_adjustments,
  wasm_color_distance,
  wasm_compute_auto_contrast,
  wasm_compute_exact_edt_2d,
  wasm_detect_outliers_mad,
  wasm_fit_nonlinear_lm,
  wasm_invert_3x3,
  wasm_pchip_eval,
  wasm_project_batch_homography,
  wasm_rgb_to_lab,
  wasm_rgb_to_oklab,
  wasm_rotate_fine_rgba,
  wasm_savgol_smooth,
  wasm_solve_homography,
  wasm_warp_perspective_quad,
  wasm_zhang_suen_thin,
};
