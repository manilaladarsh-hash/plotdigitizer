/* tslint:disable */
/* eslint-disable */

/**
 * Persistent WASM linear-memory CV engine eliminating per-call JS<->WASM image buffer copies.
 */
export class WasmCvEngine {
    free(): void;
    [Symbol.dispose](): void;
    clear_mask(): void;
    /**
     * Compute Sobel H/V projections directly on WASM RGBA buffer.
     */
    compute_sobel_projections(stride: number): Float64Array;
    estimate_background_rgb(): Uint8Array;
    /**
     * Extract perceptual k-means++ palette directly from WASM image memory.
     * Returns packed f64: `[bgR, bgG, bgB, count, (r, g, b, pixelCount, role, suggestedDeltaE) * count]`.
     */
    extract_palette(use_mask: boolean, max_colors: number): Float64Array;
    fingerprint(): number;
    /**
     * Run perceptual 8-connected A* guided curve trace directly on WASM RGBA buffer.
     * Returns `[rawCount, resampledCount, totalLengthPx, rawXY..., resampledXY...]`.
     */
    guided_trace(waypoints_xy: Float64Array | number[], target_r: number, target_g: number, target_b: number, bg_r: number, bg_g: number, bg_b: number, step_px: number, search_radius_px: number): Float64Array;
    height(): number;
    /**
     * Run 4-connected CIELAB BFS magic wand directly on `mask` in WASM linear memory.
     * Returns affected pixel count; updated mask is read via `read_mask()`.
     */
    magic_wand_mask(mask_in: Uint8Array | number[], seed_x: number, seed_y: number, tolerance_de: number, erase: boolean): number;
    constructor();
    read_distances(): Float32Array;
    /**
     * Read back segmented foreground mask bytes for hybrid JS extractors.
     */
    read_fg_mask(): Uint8Array;
    read_mask(): Uint8Array;
    read_weights(): Float32Array;
    /**
     * Run batch QA ink-check directly on WASM RGBA buffer.
     */
    run_ink_check(points_xy: Float64Array | number[], search_r: number, metric: number, is_foreground: boolean, threshold: number, swatches_rgb: Uint8Array | number[]): Uint8Array;
    /**
     * Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
     * using previously cached `clip_mask` (or unclipped when `use_clip_mask == false`) — ZERO JS->WASM mask copy!
     */
    segment_and_extract_cached(algo: number, use_clip_mask: boolean, scan_x0: number, scan_x1: number, scan_y0: number, scan_y1: number, metric: number, is_foreground: boolean, threshold: number, swatches_rgb: Uint8Array | number[], dx_px: number, dy_px: number, merge_gap: number): Float64Array;
    /**
     * Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
     * in a single zero-copy WASM call!
     * Returns `[matchedPixelCount, (px, py, confidenceDeltaE) * N]`.
     */
    segment_and_extract_fast(algo: number, clip_mask: Uint8Array | number[], scan_x0: number, scan_x1: number, scan_y0: number, scan_y1: number, metric: number, is_foreground: boolean, threshold: number, swatches_rgb: Uint8Array | number[], dx_px: number, dy_px: number, merge_gap: number): Float64Array;
    /**
     * Run foreground segmentation directly on WASM linear memory.
     * `clip_mask`: empty slice means no clip mask; otherwise `width*height` bytes.
     * Returns `[matchedCount, fgMinX, fgMaxX, fgMinY, fgMaxY]`.
     */
    segment_foreground(clip_mask: Uint8Array | number[], scan_x0: number, scan_x1: number, scan_y0: number, scan_y1: number, metric: number, is_foreground: boolean, threshold: number, swatches_rgb: Uint8Array | number[]): Int32Array;
    set_clip_mask(clip_mask: Uint8Array | number[]): void;
    set_image(rgba: Uint8Array | number[], width: number, height: number): void;
    set_mask(mask: Uint8Array | number[]): void;
    width(): number;
}

export function wasm_apply_tone_adjustments(rgba: Uint8Array | number[], brightness: number, contrast: number, grayscale: boolean, invert: boolean): Uint8Array;

export function wasm_color_distance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number, metric: number): number;

export function wasm_compute_auto_contrast(rgba: Uint8Array | number[]): Float64Array;

export function wasm_compute_exact_edt_2d(binary: Uint8Array | number[], lw: number, lh: number): Float32Array;

export function wasm_detect_outliers_mad(xs: Float64Array | number[], ys: Float64Array | number[], z_threshold: number): Uint8Array;

export function wasm_fit_nonlinear_lm(xs: Float64Array | number[], ys: Float64Array | number[], ws: Float64Array | number[], model_id: number, init_starts: Float64Array | number[], num_params: number, max_iter: number): Float64Array;

export function wasm_invert_3x3(m: Float64Array | number[]): Float64Array;

export function wasm_pchip_eval(xs: Float64Array | number[], ys: Float64Array | number[], queries: Float64Array | number[]): Float64Array;

export function wasm_project_batch_homography(h: Float64Array | number[], coords: Float64Array | number[]): Float64Array;

export function wasm_rgb_to_lab(r: number, g: number, b: number): Float64Array;

export function wasm_rgb_to_oklab(r: number, g: number, b: number): Float64Array;

export function wasm_rotate_fine_rgba(src: Uint8Array | number[], w: number, h: number, angle_deg: number): Uint8Array;

export function wasm_savgol_smooth(xs: Float64Array | number[], ys: Float64Array | number[], window: number, poly_order: number): Float64Array;

export function wasm_solve_homography(src_xy: Float64Array | number[], dst_xy: Float64Array | number[]): Float64Array;

export function wasm_warp_perspective_quad(src: Uint8Array | number[], sw: number, sh: number, quad_xy: Float64Array | number[]): Uint8Array;

export function wasm_zhang_suen_thin(binary: Uint8Array | number[], width: number, height: number): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmcvengine_free: (a: number, b: number) => void;
    readonly wasm_apply_tone_adjustments: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly wasm_color_distance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly wasm_compute_auto_contrast: (a: number, b: number) => [number, number];
    readonly wasm_compute_exact_edt_2d: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasm_detect_outliers_mad: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly wasm_fit_nonlinear_lm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly wasm_invert_3x3: (a: number, b: number) => [number, number];
    readonly wasm_pchip_eval: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly wasm_project_batch_homography: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasm_rgb_to_lab: (a: number, b: number, c: number) => [number, number];
    readonly wasm_rgb_to_oklab: (a: number, b: number, c: number) => [number, number];
    readonly wasm_rotate_fine_rgba: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly wasm_savgol_smooth: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly wasm_solve_homography: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasm_warp_perspective_quad: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly wasm_zhang_suen_thin: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasmcvengine_clear_mask: (a: number) => void;
    readonly wasmcvengine_compute_sobel_projections: (a: number, b: number) => [number, number];
    readonly wasmcvengine_estimate_background_rgb: (a: number) => [number, number];
    readonly wasmcvengine_extract_palette: (a: number, b: number, c: number) => [number, number];
    readonly wasmcvengine_fingerprint: (a: number) => number;
    readonly wasmcvengine_guided_trace: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly wasmcvengine_height: (a: number) => number;
    readonly wasmcvengine_magic_wand_mask: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly wasmcvengine_new: () => number;
    readonly wasmcvengine_read_distances: (a: number) => [number, number];
    readonly wasmcvengine_read_fg_mask: (a: number) => [number, number];
    readonly wasmcvengine_read_mask: (a: number) => [number, number];
    readonly wasmcvengine_read_weights: (a: number) => [number, number];
    readonly wasmcvengine_run_ink_check: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly wasmcvengine_segment_and_extract_cached: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly wasmcvengine_segment_and_extract_fast: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => [number, number];
    readonly wasmcvengine_segment_foreground: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number];
    readonly wasmcvengine_set_clip_mask: (a: number, b: number, c: number) => void;
    readonly wasmcvengine_set_image: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly wasmcvengine_set_mask: (a: number, b: number, c: number) => void;
    readonly wasmcvengine_width: (a: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
