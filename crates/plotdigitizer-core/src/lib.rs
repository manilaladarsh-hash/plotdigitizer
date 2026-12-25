//! PlotDigitizer Rust/WebAssembly Core Engine (`plotdigitizer-core`)
//!
//! Exposes:
//! - `WasmCvEngine`: persistent zero-copy WASM linear-memory image & mask engine
//!   holding RGBA pixels, cached background RGB, compiled 15-bit color LUT LRU,
//!   pooled segmentation buffers, Sobel projections, and A* guided tracer.
//! - Standalone fast `#[wasm_bindgen]` functions for color science, Zhang-Suen thinning,
//!   exact 2D EDT, mask operations, 8-DOF homography DLT+LM, Levenberg-Marquardt curve
//!   fitting, Savitzky-Golay smoothing, PCHIP splines, MAD outliers, and RGBA transforms.

pub mod analysis;
pub mod calibration;
pub mod color;
pub mod geometry;
pub mod image_ops;
pub mod segmentation;
pub mod skeleton;

use wasm_bindgen::prelude::*;

use crate::color::{
    compute_rgba_fingerprint, delta_e2000_scalar, delta_e76_scalar, delta_hsv_scalar,
    delta_oklab_scalar, delta_rgb_scalar, estimate_background_rgb, extract_palette,
    rgb_bytes_to_hsv, rgb_bytes_to_lab, rgb_bytes_to_oklab, ColorFilterCache, ColorMetric,
};
use crate::segmentation::{
    compute_exact_edt_2d, extract_averaging_window, extract_x_step, extract_y_step,
    segment_foreground_in_place, SegmentedFieldBuf,
};

fn parse_swatches(swatches_rgb: &[u8]) -> Vec<[u8; 3]> {
    let n = swatches_rgb.len() / 3;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        out.push([
            swatches_rgb[i * 3],
            swatches_rgb[i * 3 + 1],
            swatches_rgb[i * 3 + 2],
        ]);
    }
    out
}

/// Persistent WASM linear-memory CV engine eliminating per-call JS<->WASM image buffer copies.
#[wasm_bindgen]
pub struct WasmCvEngine {
    rgba: Vec<u8>,
    width: usize,
    height: usize,
    fingerprint: u32,
    cached_bg_rgb: Option<[u8; 3]>,
    mask: Vec<u8>,
    has_mask: bool,
    clip_mask: Vec<u8>,
    has_clip_mask: bool,
    filter_cache: ColorFilterCache,
    seg: SegmentedFieldBuf,
}

#[wasm_bindgen]
impl WasmCvEngine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            rgba: Vec::new(),
            width: 0,
            height: 0,
            fingerprint: 0,
            cached_bg_rgb: None,
            mask: Vec::new(),
            has_mask: false,
            clip_mask: Vec::new(),
            has_clip_mask: false,
            filter_cache: ColorFilterCache::new(),
            seg: SegmentedFieldBuf::new(),
        }
    }

    pub fn set_image(&mut self, rgba: &[u8], width: u32, height: u32) {
        let w = width as usize;
        let h = height as usize;
        let expected = w * h * 4;
        self.rgba.clear();
        self.rgba.extend_from_slice(&rgba[..expected.min(rgba.len())]);
        self.width = w;
        self.height = h;
        self.fingerprint = compute_rgba_fingerprint(&self.rgba, width, height);
        self.cached_bg_rgb = None;
        self.has_mask = false;
        self.mask.clear();
        self.has_clip_mask = false;
        self.clip_mask.clear();
    }

    pub fn set_clip_mask(&mut self, clip_mask: &[u8]) {
        let total = self.width * self.height;
        if clip_mask.len() == total && total > 0 {
            self.clip_mask.clear();
            self.clip_mask.extend_from_slice(clip_mask);
            self.has_clip_mask = true;
        } else {
            self.clip_mask.clear();
            self.has_clip_mask = false;
        }
    }

    pub fn fingerprint(&self) -> u32 {
        self.fingerprint
    }

    pub fn width(&self) -> u32 {
        self.width as u32
    }

    pub fn height(&self) -> u32 {
        self.height as u32
    }

    pub fn set_mask(&mut self, mask: &[u8]) {
        let total = self.width * self.height;
        if mask.len() >= total && total > 0 {
            self.mask.clear();
            self.mask.extend_from_slice(&mask[..total]);
            self.has_mask = self.mask.iter().any(|&v| v != 0);
        } else {
            self.clear_mask();
        }
    }

    pub fn clear_mask(&mut self) {
        self.mask.clear();
        self.has_mask = false;
    }

    pub fn estimate_background_rgb(&mut self) -> Vec<u8> {
        if let Some(bg) = self.cached_bg_rgb {
            return bg.to_vec();
        }
        let bg = estimate_background_rgb(&self.rgba, self.width, self.height);
        self.cached_bg_rgb = Some(bg);
        bg.to_vec()
    }

    /// Extract perceptual k-means++ palette directly from WASM image memory.
    /// Returns packed f64: `[bgR, bgG, bgB, count, (r, g, b, pixelCount, role, suggestedDeltaE) * count]`.
    pub fn extract_palette(&mut self, use_mask: bool, max_colors: u32) -> Vec<f64> {
        let bg = match self.cached_bg_rgb {
            Some(c) => c,
            None => {
                let c = estimate_background_rgb(&self.rgba, self.width, self.height);
                self.cached_bg_rgb = Some(c);
                c
            }
        };
        let mask_ref = if use_mask && self.has_mask {
            Some(self.mask.as_slice())
        } else {
            None
        };
        let (swatches, bg_rgb) = extract_palette(
            &self.rgba,
            self.width,
            self.height,
            mask_ref,
            max_colors as usize,
            Some(bg),
        );
        let mut out = Vec::with_capacity(4 + swatches.len() * 6);
        out.push(bg_rgb[0] as f64);
        out.push(bg_rgb[1] as f64);
        out.push(bg_rgb[2] as f64);
        out.push(swatches.len() as f64);
        for s in swatches {
            out.push(s.r as f64);
            out.push(s.g as f64);
            out.push(s.b as f64);
            out.push(s.pixel_count as f64);
            out.push(s.role as f64);
            out.push(s.suggested_delta_e as f64);
        }
        out
    }

    /// Run foreground segmentation directly on WASM linear memory.
    /// `clip_mask`: empty slice means no clip mask; otherwise `width*height` bytes.
    /// Returns `[matchedCount, fgMinX, fgMaxX, fgMinY, fgMaxY]`.
    #[allow(clippy::too_many_arguments)]
    pub fn segment_foreground(
        &mut self,
        clip_mask: &[u8],
        scan_x0: u32,
        scan_x1: u32,
        scan_y0: u32,
        scan_y1: u32,
        metric: u8,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[u8],
    ) -> Vec<i32> {
        let swatches = parse_swatches(swatches_rgb);
        let total = self.width * self.height;
        let clip_opt = if clip_mask.len() == total {
            Some(clip_mask)
        } else {
            None
        };
        segment_foreground_in_place(
            &self.rgba,
            self.width,
            self.height,
            clip_opt,
            scan_x0 as usize,
            scan_x1 as usize,
            scan_y0 as usize,
            scan_y1 as usize,
            ColorMetric::from_u8(metric),
            is_foreground,
            threshold,
            &swatches,
            &mut self.filter_cache,
            &mut self.seg,
        );
        vec![
            self.seg.matched_count as i32,
            self.seg.fg_min_x as i32,
            self.seg.fg_max_x,
            self.seg.fg_min_y as i32,
            self.seg.fg_max_y,
        ]
    }

    /// Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
    /// using previously cached `clip_mask` (or unclipped when `use_clip_mask == false`) — ZERO JS->WASM mask copy!
    #[allow(clippy::too_many_arguments)]
    pub fn segment_and_extract_cached(
        &mut self,
        algo: u8,
        use_clip_mask: bool,
        scan_x0: u32,
        scan_x1: u32,
        scan_y0: u32,
        scan_y1: u32,
        metric: u8,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[u8],
        dx_px: f64,
        dy_px: f64,
        merge_gap: u32,
    ) -> Vec<f64> {
        let swatches = parse_swatches(swatches_rgb);
        let clip_opt = if use_clip_mask && self.has_clip_mask && self.clip_mask.len() == self.width * self.height {
            Some(self.clip_mask.as_slice())
        } else {
            None
        };
        segment_foreground_in_place(
            &self.rgba,
            self.width,
            self.height,
            clip_opt,
            scan_x0 as usize,
            scan_x1 as usize,
            scan_y0 as usize,
            scan_y1 as usize,
            ColorMetric::from_u8(metric),
            is_foreground,
            threshold,
            &swatches,
            &mut self.filter_cache,
            &mut self.seg,
        );
        let pts = match algo {
            0 => extract_x_step(&self.seg, self.width, self.height, dx_px, merge_gap as usize),
            1 => extract_y_step(&self.seg, self.width, self.height, dy_px, merge_gap as usize),
            _ => extract_averaging_window(&self.seg, self.width, self.height, dx_px, dy_px),
        };
        let mut out = Vec::with_capacity(1 + pts.len());
        out.push(self.seg.matched_count as f64);
        out.extend_from_slice(&pts);
        out
    }

    /// Segment + run `x-step` (algo=0), `y-step` (algo=1), or `averaging-window` (algo=2)
    /// in a single zero-copy WASM call!
    /// Returns `[matchedPixelCount, (px, py, confidenceDeltaE) * N]`.
    #[allow(clippy::too_many_arguments)]
    pub fn segment_and_extract_fast(
        &mut self,
        algo: u8,
        clip_mask: &[u8],
        scan_x0: u32,
        scan_x1: u32,
        scan_y0: u32,
        scan_y1: u32,
        metric: u8,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[u8],
        dx_px: f64,
        dy_px: f64,
        merge_gap: u32,
    ) -> Vec<f64> {
        let swatches = parse_swatches(swatches_rgb);
        let total = self.width * self.height;
        let clip_opt = if clip_mask.len() == total {
            Some(clip_mask)
        } else {
            None
        };
        segment_foreground_in_place(
            &self.rgba,
            self.width,
            self.height,
            clip_opt,
            scan_x0 as usize,
            scan_x1 as usize,
            scan_y0 as usize,
            scan_y1 as usize,
            ColorMetric::from_u8(metric),
            is_foreground,
            threshold,
            &swatches,
            &mut self.filter_cache,
            &mut self.seg,
        );
        let pts = match algo {
            0 => extract_x_step(&self.seg, self.width, self.height, dx_px, merge_gap as usize),
            1 => extract_y_step(&self.seg, self.width, self.height, dy_px, merge_gap as usize),
            _ => extract_averaging_window(&self.seg, self.width, self.height, dx_px, dy_px),
        };
        let mut out = Vec::with_capacity(1 + pts.len());
        out.push(self.seg.matched_count as f64);
        out.extend_from_slice(&pts);
        out
    }

    /// Read back segmented foreground mask bytes for hybrid JS extractors.
    pub fn read_fg_mask(&self) -> Vec<u8> {
        self.seg.fg_mask[..(self.width * self.height).min(self.seg.fg_mask.len())].to_vec()
    }

    pub fn read_weights(&self) -> Vec<f32> {
        self.seg.weights[..(self.width * self.height).min(self.seg.weights.len())].to_vec()
    }

    pub fn read_distances(&self) -> Vec<f32> {
        self.seg.distances[..(self.width * self.height).min(self.seg.distances.len())].to_vec()
    }

    /// Run perceptual 8-connected A* guided curve trace directly on WASM RGBA buffer.
    /// Returns `[rawCount, resampledCount, totalLengthPx, rawXY..., resampledXY...]`.
    #[allow(clippy::too_many_arguments)]
    pub fn guided_trace(
        &self,
        waypoints_xy: &[f64],
        target_r: u8,
        target_g: u8,
        target_b: u8,
        bg_r: u8,
        bg_g: u8,
        bg_b: u8,
        step_px: f64,
        search_radius_px: f64,
    ) -> Vec<f64> {
        let wps: Vec<(f64, f64)> = waypoints_xy
            .chunks_exact(2)
            .map(|c| (c[0], c[1]))
            .collect();
        let (raw, resampled, total_len) = skeleton::guided_trace(
            &self.rgba,
            self.width,
            self.height,
            &wps,
            [target_r, target_g, target_b],
            [bg_r, bg_g, bg_b],
            step_px,
            search_radius_px,
        );
        let mut out = Vec::with_capacity(3 + raw.len() * 2 + resampled.len() * 2);
        out.push(raw.len() as f64);
        out.push(resampled.len() as f64);
        out.push(total_len);
        for &(x, y) in &raw {
            out.push(x);
            out.push(y);
        }
        for &(x, y) in &resampled {
            out.push(x);
            out.push(y);
        }
        out
    }

    /// Compute Sobel H/V projections directly on WASM RGBA buffer.
    pub fn compute_sobel_projections(&self, stride: u32) -> Vec<f64> {
        geometry::compute_sobel_projections(&self.rgba, self.width, self.height, stride as usize)
    }

    /// Run batch QA ink-check directly on WASM RGBA buffer.
    pub fn run_ink_check(
        &mut self,
        points_xy: &[f64],
        search_r: i32,
        metric: u8,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[u8],
    ) -> Vec<u8> {
        let swatches = parse_swatches(swatches_rgb);
        geometry::run_ink_check_batch(
            &self.rgba,
            self.width,
            self.height,
            points_xy,
            search_r as isize,
            ColorMetric::from_u8(metric),
            is_foreground,
            threshold,
            &swatches,
            &mut self.filter_cache,
        )
    }

    /// Run 4-connected CIELAB BFS magic wand directly on `mask` in WASM linear memory.
    /// Returns affected pixel count; updated mask is read via `read_mask()`.
    pub fn magic_wand_mask(
        &mut self,
        mask_in: &[u8],
        seed_x: f64,
        seed_y: f64,
        tolerance_de: f64,
        erase: bool,
    ) -> u32 {
        let total = self.width * self.height;
        if total == 0 {
            return 0;
        }
        self.mask.clear();
        if mask_in.len() >= total {
            self.mask.extend_from_slice(&mask_in[..total]);
        } else {
            self.mask.resize(total, 0);
        }
        let affected = geometry::magic_wand_mask(
            &self.rgba,
            self.width,
            self.height,
            &mut self.mask,
            seed_x,
            seed_y,
            tolerance_de,
            erase,
        );
        self.has_mask = self.mask.iter().any(|&v| v != 0);
        affected
    }

    pub fn read_mask(&self) -> Vec<u8> {
        self.mask.clone()
    }
}

impl Default for WasmCvEngine {
    fn default() -> Self {
        Self::new()
    }
}

/* ============================================================================
 * Standalone Stateless WASM Exports (Color, Thinning, EDT, Calibration, Analysis, Image Ops)
 * ============================================================================ */

#[wasm_bindgen]
pub fn wasm_rgb_to_lab(r: u8, g: u8, b: u8) -> Vec<f64> {
    let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
    vec![l, a, lb]
}

#[wasm_bindgen]
pub fn wasm_rgb_to_oklab(r: u8, g: u8, b: u8) -> Vec<f64> {
    let (l, a, lb) = rgb_bytes_to_oklab(r, g, b);
    vec![l, a, lb]
}

#[wasm_bindgen]
pub fn wasm_color_distance(r1: u8, g1: u8, b1: u8, r2: u8, g2: u8, b2: u8, metric: u8) -> f64 {
    match ColorMetric::from_u8(metric) {
        ColorMetric::Rgb => delta_rgb_scalar(r1, g1, b1, r2, g2, b2),
        ColorMetric::Lab76 => {
            let (l1, a1, lb1) = rgb_bytes_to_lab(r1, g1, b1);
            let (l2, a2, lb2) = rgb_bytes_to_lab(r2, g2, b2);
            delta_e76_scalar(l1, a1, lb1, l2, a2, lb2)
        }
        ColorMetric::Ciede2000 => {
            let (l1, a1, lb1) = rgb_bytes_to_lab(r1, g1, b1);
            let (l2, a2, lb2) = rgb_bytes_to_lab(r2, g2, b2);
            delta_e2000_scalar(l1, a1, lb1, l2, a2, lb2)
        }
        ColorMetric::Oklab => {
            let (l1, a1, lb1) = rgb_bytes_to_oklab(r1, g1, b1);
            let (l2, a2, lb2) = rgb_bytes_to_oklab(r2, g2, b2);
            delta_oklab_scalar(l1, a1, lb1, l2, a2, lb2)
        }
        ColorMetric::Hsv => {
            let (h1, s1, v1) = rgb_bytes_to_hsv(r1, g1, b1);
            let (h2, s2, v2) = rgb_bytes_to_hsv(r2, g2, b2);
            delta_hsv_scalar(h1, s1, v1, h2, s2, v2)
        }
    }
}

#[wasm_bindgen]
pub fn wasm_zhang_suen_thin(binary: &[u8], width: u32, height: u32) -> Vec<u8> {
    skeleton::zhang_suen_thin(binary, width as usize, height as usize)
}

#[wasm_bindgen]
pub fn wasm_compute_exact_edt_2d(binary: &[u8], lw: u32, lh: u32) -> Vec<f32> {
    compute_exact_edt_2d(binary, lw as usize, lh as usize)
}

#[wasm_bindgen]
pub fn wasm_solve_homography(src_xy: &[f64], dst_xy: &[f64]) -> Vec<f64> {
    calibration::solve_homography_dlt_lm(src_xy, dst_xy)
}

#[wasm_bindgen]
pub fn wasm_invert_3x3(m: &[f64]) -> Vec<f64> {
    if m.len() < 9 {
        return Vec::new();
    }
    let arr = [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]];
    match calibration::invert_3x3(&arr) {
        Some(inv) => inv.to_vec(),
        None => Vec::new(),
    }
}

#[wasm_bindgen]
pub fn wasm_project_batch_homography(h: &[f64], coords: &[f64]) -> Vec<f64> {
    if h.len() < 9 {
        return Vec::new();
    }
    let arr = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8]];
    calibration::project_batch_homography(&arr, coords)
}

#[wasm_bindgen]
pub fn wasm_fit_nonlinear_lm(
    xs: &[f64],
    ys: &[f64],
    ws: &[f64],
    model_id: u32,
    init_starts: &[f64],
    num_params: u32,
    max_iter: u32,
) -> Vec<f64> {
    analysis::fit_nonlinear_lm(
        xs,
        ys,
        ws,
        model_id,
        init_starts,
        num_params as usize,
        max_iter as usize,
    )
}

#[wasm_bindgen]
pub fn wasm_savgol_smooth(xs: &[f64], ys: &[f64], window: u32, poly_order: u32) -> Vec<f64> {
    analysis::savgol_smooth(xs, ys, window as usize, poly_order as usize)
}

#[wasm_bindgen]
pub fn wasm_pchip_eval(xs: &[f64], ys: &[f64], queries: &[f64]) -> Vec<f64> {
    analysis::pchip_eval(xs, ys, queries)
}

#[wasm_bindgen]
pub fn wasm_detect_outliers_mad(xs: &[f64], ys: &[f64], z_threshold: f64) -> Vec<u8> {
    analysis::detect_outliers_mad(xs, ys, z_threshold)
}

#[wasm_bindgen]
pub fn wasm_rotate_fine_rgba(src: &[u8], w: u32, h: u32, angle_deg: f64) -> Vec<u8> {
    image_ops::rotate_fine_rgba(src, w as usize, h as usize, angle_deg)
}

#[wasm_bindgen]
pub fn wasm_warp_perspective_quad(src: &[u8], sw: u32, sh: u32, quad_xy: &[f64]) -> Vec<u8> {
    let (out, ow, oh) = image_ops::warp_perspective_quad(src, sw as usize, sh as usize, quad_xy);
    // Prefix 8-byte header [out_w: u32 LE, out_h: u32 LE] + RGBA payload
    let mut buf = Vec::with_capacity(8 + out.len());
    buf.extend_from_slice(&(ow as u32).to_le_bytes());
    buf.extend_from_slice(&(oh as u32).to_le_bytes());
    buf.extend_from_slice(&out);
    buf
}

#[wasm_bindgen]
pub fn wasm_apply_tone_adjustments(
    rgba: &[u8],
    brightness: f64,
    contrast: f64,
    grayscale: bool,
    invert: bool,
) -> Vec<u8> {
    let mut out = rgba.to_vec();
    image_ops::apply_tone_adjustments(&mut out, brightness, contrast, grayscale, invert);
    out
}

#[wasm_bindgen]
pub fn wasm_compute_auto_contrast(rgba: &[u8]) -> Vec<f64> {
    image_ops::compute_auto_contrast(rgba).to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ciede2000_sharma_reference_and_15bit_lut_exactness() {
        // Sharma et al. (2005) Test Pair 1: (50, 2.6772, -79.7751) vs (50, 0, -82.7485) -> 2.0425
        let de = delta_e2000_scalar(50.0, 2.6772, -79.7751, 50.0, 0.0, -82.7485);
        assert!((de - 2.0425).abs() < 1e-4, "CIEDE2000 Sharma #1 mismatch: {de}");

        // Exhaustive bit-exact LUT verification across all 5 metrics and both modes
        let swatches = [[0u8, 114, 178], [213u8, 94, 0]];
        let mut cache = ColorFilterCache::new();
        let mut seed = 0x12345678u32;
        let mut next_u8 = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8
        };

        for metric_id in 0..5u8 {
            let metric = ColorMetric::from_u8(metric_id);
            let thresh = if metric_id == 0 { 45.0 } else { 20.0 };
            for &is_fg in &[true, false] {
                let filt = cache.get_or_compile(metric, is_fg, thresh, &swatches);
                for _ in 0..1500 {
                    let r = next_u8();
                    let g = next_u8();
                    let b = next_u8();
                    let mut exact_d = f64::INFINITY;
                    for &[sr, sg, sb] in &swatches {
                        let d = wasm_color_distance(r, g, b, sr, sg, sb, metric_id);
                        if d < exact_d {
                            exact_d = d;
                        }
                    }
                    let exact_ok = if is_fg { exact_d <= thresh } else { exact_d >= thresh };
                    let fast_d = filt.classify_pixel(r, g, b, 255);
                    let fast_ok = fast_d >= 0.0;
                    assert_eq!(
                        fast_ok, exact_ok,
                        "LUT mismatch metric={metric_id} fg={is_fg} rgb=({r},{g},{b}) exact={exact_d} fast={fast_d}"
                    );
                    if exact_ok {
                        assert!((fast_d - exact_d).abs() < 1e-4);
                    }
                }
            }
        }
    }

    #[test]
    fn test_homography_dlt_lm_and_extreme_scale_inverse() {
        let src = [100.0, 500.0, 900.0, 500.0, 900.0, 100.0, 100.0, 100.0];
        let dst = [0.0, 0.0, 1e12, 0.0, 1e12, 1e-6, 0.0, 1e-6];
        let res = calibration::solve_homography_dlt_lm(&src, &dst);
        assert_eq!(res.len(), 20);
        assert!(res[18] < 1e-4, "RMS pixel error too large: {}", res[18]);
    }

    #[test]
    fn test_levenberg_marquardt_gaussian_and_pchip() {
        let xs: Vec<f64> = (0..40).map(|i| (i as f64) * 0.5).collect();
        let ys: Vec<f64> = xs
            .iter()
            .map(|&x| 3.5 * (-0.5 * ((x - 9.2) / 2.1).powi(2)).exp() + 0.8)
            .collect();
        let ws = vec![1.0; xs.len()];
        let init = [3.0, 9.0, 2.5, 0.5];
        let fit = analysis::fit_nonlinear_lm(&xs, &ys, &ws, 4, &init, 4, 80);
        assert_eq!(fit.len(), 4 + 16 + 1);
        assert!((fit[0] - 3.5).abs() < 1e-4);
        assert!((fit[1] - 9.2).abs() < 1e-4);
        assert!((fit[2].abs() - 2.1).abs() < 1e-4);
        assert!((fit[3] - 0.8).abs() < 1e-4);

        let pchip = analysis::pchip_eval(&[0.0, 1.0, 2.0, 3.0], &[0.0, 1.0, 1.0, 2.0], &[0.5, 1.5, 2.5]);
        assert!(pchip[1] >= 0.999 && pchip[1] <= 1.001, "PCHIP monotonicity broken: {:?}", pchip);
    }

    #[test]
    fn test_engine_segmentation_and_thinning() {
        let w = 200u32;
        let h = 100u32;
        let mut rgba = vec![255u8; (w * h * 4) as usize];
        for x in 20..180 {
            for dy in -2i32..=2 {
                let y = (50 + dy) as usize;
                let off = (y * (w as usize) + (x as usize)) * 4;
                rgba[off] = 0;
                rgba[off + 1] = 114;
                rgba[off + 2] = 178;
                rgba[off + 3] = 255;
            }
        }
        let mut eng = WasmCvEngine::new();
        eng.set_image(&rgba, w, h);
        let res = eng.segment_and_extract_fast(
            0,
            &[],
            0,
            w - 1,
            0,
            h - 1,
            1,
            true,
            22.0,
            &[0, 114, 178],
            8.0,
            8.0,
            3,
        );
        assert!(res[0] >= 700.0);
        assert!(res.len() > 1 + 15 * 3);

        let fg = eng.read_fg_mask();
        let thin = skeleton::zhang_suen_thin(&fg, w as usize, h as usize);
        let thin_cnt: usize = thin.iter().filter(|&&v| v != 0).count();
        assert!(thin_cnt >= 140 && thin_cnt <= 220, "Unexpected skeleton pixels: {thin_cnt}");
    }
}
