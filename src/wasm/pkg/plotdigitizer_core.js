/* @ts-self-types="./plotdigitizer_core.d.ts" */

/**
 * Persistent WASM linear-memory CV engine eliminating per-call JS<->WASM image buffer copies.
 */
export class WasmCvEngine {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmCvEngineFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmcvengine_free(ptr, 0);
    }
    clear_mask() {
        wasm.wasmcvengine_clear_mask(this.__wbg_ptr);
    }
    /**
     * Compute Sobel H/V projections directly on WASM RGBA buffer.
     * @param {number} stride
     * @returns {Float64Array}
     */
    compute_sobel_projections(stride) {
        const ret = wasm.wasmcvengine_compute_sobel_projections(this.__wbg_ptr, stride);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    estimate_background_rgb() {
        const ret = wasm.wasmcvengine_estimate_background_rgb(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Extract perceptual k-means++ palette directly from WASM image memory.
     * Returns packed f64: `[bgR, bgG, bgB, count, (r, g, b, pixelCount, role, suggestedDeltaE) * count]`.
     * @param {boolean} use_mask
     * @param {number} max_colors
     * @returns {Float64Array}
     */
    extract_palette(use_mask, max_colors) {
        const ret = wasm.wasmcvengine_extract_palette(this.__wbg_ptr, use_mask, max_colors);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    fingerprint() {
        const ret = wasm.wasmcvengine_fingerprint(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Run perceptual 8-connected A* guided curve trace directly on WASM RGBA buffer.
     * Returns `[rawCount, resampledCount, totalLengthPx, rawXY..., resampledXY...]`.
     * @param {Float64Array | number[]} waypoints_xy
     * @param {number} target_r
     * @param {number} target_g
     * @param {number} target_b
     * @param {number} bg_r
     * @param {number} bg_g
     * @param {number} bg_b
     * @param {number} step_px
     * @param {number} search_radius_px
     * @returns {Float64Array}
     */
    guided_trace(waypoints_xy, target_r, target_g, target_b, bg_r, bg_g, bg_b, step_px, search_radius_px) {
        const val2 = +target_r;
        const val3 = +target_g;
        const val4 = +target_b;
        const val5 = +bg_r;
        const val6 = +bg_g;
        const val7 = +bg_b;
        const val8 = +step_px;
        const val9 = +search_radius_px;
        const ptr0 = passArrayF64ToWasm0(waypoints_xy, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmcvengine_guided_trace(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6, val7, val8, val9);
        var v10 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v10;
    }
    /**
     * @returns {number}
     */
    height() {
        const ret = wasm.wasmcvengine_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Run 4-connected CIELAB BFS magic wand directly on `mask` in WASM linear memory.
     * Returns affected pixel count; updated mask is read via `read_mask()`.
     * @param {Uint8Array | number[]} mask_in
     * @param {number} seed_x
     * @param {number} seed_y
     * @param {number} tolerance_de
     * @param {boolean} erase
     * @returns {number}
     */
    magic_wand_mask(mask_in, seed_x, seed_y, tolerance_de, erase) {
        const val2 = +seed_x;
        const val3 = +seed_y;
        const val4 = +tolerance_de;
        const val5 = +erase;
        const ptr0 = passArray8ToWasm0(mask_in, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmcvengine_magic_wand_mask(this.__wbg_ptr, ptr0, len0, val2, val3, val4, val5);
        return ret >>> 0;
    }
    constructor() {
        const ret = wasm.wasmcvengine_new();
        this.__wbg_ptr = ret;
        WasmCvEngineFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Float32Array}
     */
    read_distances() {
        const ret = wasm.wasmcvengine_read_distances(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Read back segmented foreground mask bytes for hybrid JS extractors.
     * @returns {Uint8Array}
     */
    read_fg_mask() {
        const ret = wasm.wasmcvengine_read_fg_mask(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Uint8Array}
     */
    read_mask() {
        const ret = wasm.wasmcvengine_read_mask(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {Float32Array}
     */
    read_weights() {
        const ret = wasm.wasmcvengine_read_weights(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Run batch QA ink-check directly on WASM RGBA buffer.
     * @param {Float64Array | number[]} points_xy
     * @param {number} search_r
     * @param {number} metric
     * @param {boolean} is_foreground
     * @param {number} threshold
     * @param {Uint8Array | number[]} swatches_rgb
     * @returns {Uint8Array}
     */
    run_ink_check(points_xy, search_r, metric, is_foreground, threshold, swatches_rgb) {
        const val3 = +search_r;
        const val4 = +metric;
        const val5 = +is_foreground;
        const val6 = +threshold;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArrayF64ToWasm0(points_xy, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(swatches_rgb, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
            throw e;
        }
        const ret = wasm.wasmcvengine_run_ink_check(this.__wbg_ptr, ptr0, len0, val3, val4, val5, val6, ptr1, len1);
        var v7 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v7;
    }
    /**
     * Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
     * using previously cached `clip_mask` (or unclipped when `use_clip_mask == false`) — ZERO JS->WASM mask copy!
     * @param {number} algo
     * @param {boolean} use_clip_mask
     * @param {number} scan_x0
     * @param {number} scan_x1
     * @param {number} scan_y0
     * @param {number} scan_y1
     * @param {number} metric
     * @param {boolean} is_foreground
     * @param {number} threshold
     * @param {Uint8Array | number[]} swatches_rgb
     * @param {number} dx_px
     * @param {number} dy_px
     * @param {number} merge_gap
     * @returns {Float64Array}
     */
    segment_and_extract_cached(algo, use_clip_mask, scan_x0, scan_x1, scan_y0, scan_y1, metric, is_foreground, threshold, swatches_rgb, dx_px, dy_px, merge_gap) {
        const val2 = +algo;
        const val3 = +use_clip_mask;
        const val4 = +scan_x0;
        const val5 = +scan_x1;
        const val6 = +scan_y0;
        const val7 = +scan_y1;
        const val8 = +metric;
        const val9 = +is_foreground;
        const val10 = +threshold;
        const val11 = +dx_px;
        const val12 = +dy_px;
        const val13 = +merge_gap;
        const ptr0 = passArray8ToWasm0(swatches_rgb, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmcvengine_segment_and_extract_cached(this.__wbg_ptr, val2, val3, val4, val5, val6, val7, val8, val9, val10, ptr0, len0, val11, val12, val13);
        var v14 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v14;
    }
    /**
     * Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
     * in a single zero-copy WASM call!
     * Returns `[matchedPixelCount, (px, py, confidenceDeltaE) * N]`.
     * @param {number} algo
     * @param {Uint8Array | number[]} clip_mask
     * @param {number} scan_x0
     * @param {number} scan_x1
     * @param {number} scan_y0
     * @param {number} scan_y1
     * @param {number} metric
     * @param {boolean} is_foreground
     * @param {number} threshold
     * @param {Uint8Array | number[]} swatches_rgb
     * @param {number} dx_px
     * @param {number} dy_px
     * @param {number} merge_gap
     * @returns {Float64Array}
     */
    segment_and_extract_fast(algo, clip_mask, scan_x0, scan_x1, scan_y0, scan_y1, metric, is_foreground, threshold, swatches_rgb, dx_px, dy_px, merge_gap) {
        const val3 = +algo;
        const val4 = +scan_x0;
        const val5 = +scan_x1;
        const val6 = +scan_y0;
        const val7 = +scan_y1;
        const val8 = +metric;
        const val9 = +is_foreground;
        const val10 = +threshold;
        const val11 = +dx_px;
        const val12 = +dy_px;
        const val13 = +merge_gap;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(clip_mask, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(swatches_rgb, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wasmcvengine_segment_and_extract_fast(this.__wbg_ptr, val3, ptr0, len0, val4, val5, val6, val7, val8, val9, val10, ptr1, len1, val11, val12, val13);
        var v14 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v14;
    }
    /**
     * Run foreground segmentation directly on WASM linear memory.
     * `clip_mask`: empty slice means no clip mask; otherwise `width*height` bytes.
     * Returns `[matchedCount, fgMinX, fgMaxX, fgMinY, fgMaxY]`.
     * @param {Uint8Array | number[]} clip_mask
     * @param {number} scan_x0
     * @param {number} scan_x1
     * @param {number} scan_y0
     * @param {number} scan_y1
     * @param {number} metric
     * @param {boolean} is_foreground
     * @param {number} threshold
     * @param {Uint8Array | number[]} swatches_rgb
     * @returns {Int32Array}
     */
    segment_foreground(clip_mask, scan_x0, scan_x1, scan_y0, scan_y1, metric, is_foreground, threshold, swatches_rgb) {
        const val3 = +scan_x0;
        const val4 = +scan_x1;
        const val5 = +scan_y0;
        const val6 = +scan_y1;
        const val7 = +metric;
        const val8 = +is_foreground;
        const val9 = +threshold;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(clip_mask, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(swatches_rgb, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.wasmcvengine_segment_foreground(this.__wbg_ptr, ptr0, len0, val3, val4, val5, val6, val7, val8, val9, ptr1, len1);
        var v10 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v10;
    }
    /**
     * @param {Uint8Array | number[]} clip_mask
     */
    set_clip_mask(clip_mask) {
        const ptr0 = passArray8ToWasm0(clip_mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.wasmcvengine_set_clip_mask(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @param {Uint8Array | number[]} rgba
     * @param {number} width
     * @param {number} height
     */
    set_image(rgba, width, height) {
        const val2 = +width;
        const val3 = +height;
        const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.wasmcvengine_set_image(this.__wbg_ptr, ptr0, len0, val2, val3);
    }
    /**
     * @param {Uint8Array | number[]} mask
     */
    set_mask(mask) {
        const ptr0 = passArray8ToWasm0(mask, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.wasmcvengine_set_mask(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @returns {number}
     */
    width() {
        const ret = wasm.wasmcvengine_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) WasmCvEngine.prototype[Symbol.dispose] = WasmCvEngine.prototype.free;

/**
 * @param {Uint8Array | number[]} rgba
 * @param {number} brightness
 * @param {number} contrast
 * @param {boolean} grayscale
 * @param {boolean} invert
 * @returns {Uint8Array}
 */
export function wasm_apply_tone_adjustments(rgba, brightness, contrast, grayscale, invert) {
    const val2 = +brightness;
    const val3 = +contrast;
    const val4 = +grayscale;
    const val5 = +invert;
    const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_apply_tone_adjustments(ptr0, len0, val2, val3, val4, val5);
    var v6 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v6;
}

/**
 * @param {number} r1
 * @param {number} g1
 * @param {number} b1
 * @param {number} r2
 * @param {number} g2
 * @param {number} b2
 * @param {number} metric
 * @returns {number}
 */
export function wasm_color_distance(r1, g1, b1, r2, g2, b2, metric) {
    const ret = wasm.wasm_color_distance(r1, g1, b1, r2, g2, b2, metric);
    return ret;
}

/**
 * @param {Uint8Array | number[]} rgba
 * @returns {Float64Array}
 */
export function wasm_compute_auto_contrast(rgba) {
    const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_compute_auto_contrast(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Uint8Array | number[]} binary
 * @param {number} lw
 * @param {number} lh
 * @returns {Float32Array}
 */
export function wasm_compute_exact_edt_2d(binary, lw, lh) {
    const val2 = +lw;
    const val3 = +lh;
    const ptr0 = passArray8ToWasm0(binary, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_compute_exact_edt_2d(ptr0, len0, val2, val3);
    var v4 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

/**
 * @param {Float64Array | number[]} xs
 * @param {Float64Array | number[]} ys
 * @param {number} z_threshold
 * @returns {Uint8Array}
 */
export function wasm_detect_outliers_mad(xs, ys, z_threshold) {
    const val3 = +z_threshold;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(xs, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(ys, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_detect_outliers_mad(ptr0, len0, ptr1, len1, val3);
    var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v4;
}

/**
 * @param {Float64Array | number[]} xs
 * @param {Float64Array | number[]} ys
 * @param {Float64Array | number[]} ws
 * @param {number} model_id
 * @param {Float64Array | number[]} init_starts
 * @param {number} num_params
 * @param {number} max_iter
 * @returns {Float64Array}
 */
export function wasm_fit_nonlinear_lm(xs, ys, ws, model_id, init_starts, num_params, max_iter) {
    const val5 = +model_id;
    const val6 = +num_params;
    const val7 = +max_iter;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArrayF64ToWasm0(xs, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(ys, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(ws, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayF64ToWasm0(init_starts, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 8, 8); }
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_fit_nonlinear_lm(ptr0, len0, ptr1, len1, ptr2, len2, val5, ptr3, len3, val6, val7);
    var v8 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v8;
}

/**
 * @param {Float64Array | number[]} m
 * @returns {Float64Array}
 */
export function wasm_invert_3x3(m) {
    const ptr0 = passArrayF64ToWasm0(m, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_invert_3x3(ptr0, len0);
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * @param {Float64Array | number[]} xs
 * @param {Float64Array | number[]} ys
 * @param {Float64Array | number[]} queries
 * @returns {Float64Array}
 */
export function wasm_pchip_eval(xs, ys, queries) {
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passArrayF64ToWasm0(xs, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(ys, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayF64ToWasm0(queries, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 8, 8); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_pchip_eval(ptr0, len0, ptr1, len1, ptr2, len2);
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {Float64Array | number[]} h
 * @param {Float64Array | number[]} coords
 * @returns {Float64Array}
 */
export function wasm_project_batch_homography(h, coords) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(h, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(coords, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_project_batch_homography(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {Float64Array}
 */
export function wasm_rgb_to_lab(r, g, b) {
    const ret = wasm.wasm_rgb_to_lab(r, g, b);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {Float64Array}
 */
export function wasm_rgb_to_oklab(r, g, b) {
    const ret = wasm.wasm_rgb_to_oklab(r, g, b);
    var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v1;
}

/**
 * @param {Uint8Array | number[]} src
 * @param {number} w
 * @param {number} h
 * @param {number} angle_deg
 * @returns {Uint8Array}
 */
export function wasm_rotate_fine_rgba(src, w, h, angle_deg) {
    const val2 = +w;
    const val3 = +h;
    const val4 = +angle_deg;
    const ptr0 = passArray8ToWasm0(src, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_rotate_fine_rgba(ptr0, len0, val2, val3, val4);
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * @param {Float64Array | number[]} xs
 * @param {Float64Array | number[]} ys
 * @param {number} window
 * @param {number} poly_order
 * @returns {Float64Array}
 */
export function wasm_savgol_smooth(xs, ys, window, poly_order) {
    const val3 = +window;
    const val4 = +poly_order;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(xs, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(ys, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_savgol_smooth(ptr0, len0, ptr1, len1, val3, val4);
    var v5 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v5;
}

/**
 * @param {Float64Array | number[]} src_xy
 * @param {Float64Array | number[]} dst_xy
 * @returns {Float64Array}
 */
export function wasm_solve_homography(src_xy, dst_xy) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayF64ToWasm0(src_xy, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(dst_xy, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 8, 8); }
        throw e;
    }
    const ret = wasm.wasm_solve_homography(ptr0, len0, ptr1, len1);
    var v3 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v3;
}

/**
 * @param {Uint8Array | number[]} src
 * @param {number} sw
 * @param {number} sh
 * @param {Float64Array | number[]} quad_xy
 * @returns {Uint8Array}
 */
export function wasm_warp_perspective_quad(src, sw, sh, quad_xy) {
    const val3 = +sw;
    const val4 = +sh;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(src, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(quad_xy, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.wasm_warp_perspective_quad(ptr0, len0, val3, val4, ptr1, len1);
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * @param {Uint8Array | number[]} binary
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function wasm_zhang_suen_thin(binary, width, height) {
    const val2 = +width;
    const val3 = +height;
    const ptr0 = passArray8ToWasm0(binary, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.wasm_zhang_suen_thin(ptr0, len0, val2, val3);
    var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v4;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./plotdigitizer_core_bg.js": import0,
    };
}

const WasmCvEngineFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmcvengine_free(ptr, 1));

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('plotdigitizer_core_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
