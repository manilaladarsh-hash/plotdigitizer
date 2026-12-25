//! Foreground color segmentation, fast packed-pixel extraction kernels
//! (x-step, y-step, averaging-window), and exact O(N) 2D Euclidean Distance Transform.

use crate::color::{ColorFilterCache, ColorMetric};

pub struct SegmentedFieldBuf {
    pub fg_mask: Vec<u8>,
    pub weights: Vec<f32>,
    pub distances: Vec<f32>,
    pub dirty_start: usize,
    pub dirty_end: usize,
    pub matched_count: u32,
    pub fg_min_x: usize,
    pub fg_max_x: i32,
    pub fg_min_y: usize,
    pub fg_max_y: i32,
}

impl SegmentedFieldBuf {
    pub fn new() -> Self {
        Self {
            fg_mask: Vec::new(),
            weights: Vec::new(),
            distances: Vec::new(),
            dirty_start: 0,
            dirty_end: 0,
            matched_count: 0,
            fg_min_x: 0,
            fg_max_x: -1,
            fg_min_y: 0,
            fg_max_y: -1,
        }
    }

    pub fn ensure_and_clear(&mut self, total: usize) {
        // Vec::resize preserves the old prefix, including any previous foreground.
        if self.dirty_end > self.dirty_start {
            let end = self.dirty_end.min(self.fg_mask.len());
            self.fg_mask[self.dirty_start..end].fill(0);
            self.weights[self.dirty_start..end].fill(0.0);
            self.dirty_start = 0;
            self.dirty_end = 0;
        }
        if self.fg_mask.len() < total {
            self.fg_mask.resize(total, 0);
            self.weights.resize(total, 0.0);
            self.distances.resize(total, 0.0);
        }
    }
}

/// Segment foreground pixels directly from WASM linear memory RGBA buffer into pooled
/// `SegmentedFieldBuf`. Uses 15-bit interval-bound LUT + packed u32 repeat-pixel fast path.
#[allow(clippy::too_many_arguments)]
pub fn segment_foreground_in_place(
    rgba: &[u8],
    width: usize,
    height: usize,
    clip_mask: Option<&[u8]>,
    scan_x0: usize,
    scan_x1: usize,
    scan_y0: usize,
    scan_y1: usize,
    metric: ColorMetric,
    is_foreground: bool,
    threshold: f64,
    swatches_rgb: &[[u8; 3]],
    filter_cache: &mut ColorFilterCache,
    out: &mut SegmentedFieldBuf,
) {
    let total = width * height;
    out.ensure_and_clear(total);
    out.matched_count = 0;
    out.fg_min_x = width;
    out.fg_max_x = -1;
    out.fg_min_y = height;
    out.fg_max_y = -1;

    if total == 0 || scan_x0 > scan_x1 || scan_y0 > scan_y1 || swatches_rgb.is_empty() {
        return;
    }

    let x0 = scan_x0.min(width - 1);
    let x1 = scan_x1.min(width - 1);
    let y0 = scan_y0.min(height - 1);
    let y1 = scan_y1.min(height - 1);

    let compiled = filter_cache.get_or_compile(metric, is_foreground, threshold, swatches_rgb);
    let thresh = threshold.max(1.0);
    let inv_thresh = 1.0 / thresh;
    let inv_bg_denom = 1.0 / thresh.max(20.0);

    let mut matched_count = 0u32;
    let mut fg_min_x = width;
    let mut fg_max_x: i32 = -1;
    let mut fg_min_y = height;
    let mut fg_max_y: i32 = -1;

    let mut last_reject_px: u32 = u32::MAX;
    let mut has_reject = false;
    let mut last_match_px: u32 = u32::MAX;
    let mut has_match = false;
    let mut last_match_dist: f32 = 0.0;
    let mut last_match_weight: f32 = 0.0;

    let fg_mask = &mut out.fg_mask;
    let weights = &mut out.weights;
    let distances = &mut out.distances;

    match clip_mask {
        None => {
            for y in y0..=y1 {
                let row = y * width;
                for x in x0..=x1 {
                    let i = row + x;
                    let off = i * 4;
                    let r = rgba[off];
                    let g = rgba[off + 1];
                    let b = rgba[off + 2];
                    let a = rgba[off + 3];
                    let px32 = (r as u32)
                        | ((g as u32) << 8)
                        | ((b as u32) << 16)
                        | ((a as u32) << 24);

                    if has_reject && px32 == last_reject_px {
                        continue;
                    }
                    if has_match && px32 == last_match_px {
                        fg_mask[i] = 1;
                        weights[i] = last_match_weight;
                        distances[i] = last_match_dist;
                        matched_count += 1;
                        if x < fg_min_x {
                            fg_min_x = x;
                        }
                        if (x as i32) > fg_max_x {
                            fg_max_x = x as i32;
                        }
                        if y < fg_min_y {
                            fg_min_y = y;
                        }
                        if (y as i32) > fg_max_y {
                            fg_max_y = y as i32;
                        }
                        continue;
                    }

                    if a == 255 {
                        let bin = (((r as usize) >> 3) << 10)
                            | (((g as usize) >> 3) << 5)
                            | ((b as usize) >> 3);
                        if compiled.bin_decision[bin] == 1 {
                            last_reject_px = px32;
                            has_reject = true;
                            continue;
                        }
                    }

                    let d = compiled.classify_pixel(r, g, b, a);
                    if d < 0.0 {
                        last_reject_px = px32;
                        has_reject = true;
                        continue;
                    }

                    let w = if is_foreground {
                        let ratio = d * inv_thresh;
                        ((-0.75 * ratio * ratio).exp().max(0.15)) as f32
                    } else {
                        ((0.35 + (d - thresh) * inv_bg_denom).min(1.0)) as f32
                    };

                    last_match_px = px32;
                    has_match = true;
                    last_match_dist = d as f32;
                    last_match_weight = w;

                    fg_mask[i] = 1;
                    weights[i] = w;
                    distances[i] = d as f32;
                    matched_count += 1;
                    if x < fg_min_x {
                        fg_min_x = x;
                    }
                    if (x as i32) > fg_max_x {
                        fg_max_x = x as i32;
                    }
                    if y < fg_min_y {
                        fg_min_y = y;
                    }
                    if (y as i32) > fg_max_y {
                        fg_max_y = y as i32;
                    }
                }
            }
        }
        Some(clip) => {
            for y in y0..=y1 {
                let row = y * width;
                for x in x0..=x1 {
                    let i = row + x;
                    if clip[i] == 0 {
                        continue;
                    }
                    let off = i * 4;
                    let r = rgba[off];
                    let g = rgba[off + 1];
                    let b = rgba[off + 2];
                    let a = rgba[off + 3];
                    let px32 = (r as u32)
                        | ((g as u32) << 8)
                        | ((b as u32) << 16)
                        | ((a as u32) << 24);

                    if has_reject && px32 == last_reject_px {
                        continue;
                    }
                    if has_match && px32 == last_match_px {
                        fg_mask[i] = 1;
                        weights[i] = last_match_weight;
                        distances[i] = last_match_dist;
                        matched_count += 1;
                        if x < fg_min_x {
                            fg_min_x = x;
                        }
                        if (x as i32) > fg_max_x {
                            fg_max_x = x as i32;
                        }
                        if y < fg_min_y {
                            fg_min_y = y;
                        }
                        if (y as i32) > fg_max_y {
                            fg_max_y = y as i32;
                        }
                        continue;
                    }

                    if a == 255 {
                        let bin = (((r as usize) >> 3) << 10)
                            | (((g as usize) >> 3) << 5)
                            | ((b as usize) >> 3);
                        if compiled.bin_decision[bin] == 1 {
                            last_reject_px = px32;
                            has_reject = true;
                            continue;
                        }
                    }

                    let d = compiled.classify_pixel(r, g, b, a);
                    if d < 0.0 {
                        last_reject_px = px32;
                        has_reject = true;
                        continue;
                    }

                    let w = if is_foreground {
                        let ratio = d * inv_thresh;
                        ((-0.75 * ratio * ratio).exp().max(0.15)) as f32
                    } else {
                        ((0.35 + (d - thresh) * inv_bg_denom).min(1.0)) as f32
                    };

                    last_match_px = px32;
                    has_match = true;
                    last_match_dist = d as f32;
                    last_match_weight = w;

                    fg_mask[i] = 1;
                    weights[i] = w;
                    distances[i] = d as f32;
                    matched_count += 1;
                    if x < fg_min_x {
                        fg_min_x = x;
                    }
                    if (x as i32) > fg_max_x {
                        fg_max_x = x as i32;
                    }
                    if y < fg_min_y {
                        fg_min_y = y;
                    }
                    if (y as i32) > fg_max_y {
                        fg_max_y = y as i32;
                    }
                }
            }
        }
    }

    out.matched_count = matched_count;
    out.fg_min_x = fg_min_x;
    out.fg_max_x = fg_max_x;
    out.fg_min_y = fg_min_y;
    out.fg_max_y = fg_max_y;
    if matched_count > 0 && fg_max_y >= 0 {
        out.dirty_start = fg_min_y * width + fg_min_x;
        out.dirty_end = (fg_max_y as usize) * width + (fg_max_x as usize) + 1;
    }
}

/// Fast X-Step extractor operating directly on WASM `SegmentedFieldBuf`.
/// Returns packed triples `[px, py, confidenceDeltaE, ...]`.
pub fn extract_x_step(
    field: &SegmentedFieldBuf,
    width: usize,
    height: usize,
    dx_px: f64,
    merge_gap: usize,
) -> Vec<f64> {
    let mut out = Vec::new();
    if field.matched_count == 0 || field.fg_max_x < 0 || field.fg_max_y < 0 {
        return out;
    }
    let step_x = dx_px.max(1.0);
    let fg_min_x = field.fg_min_x;
    let fg_max_x = field.fg_max_x as usize;
    let fg_min_y = field.fg_min_y;
    let fg_max_y = field.fg_max_y as usize;

    let mut x = 0.0f64;
    while x < (width as f64) {
        let ix = (x.floor() as isize).clamp(0, (width as isize) - 1) as usize;
        if ix + 1 >= fg_min_x && ix <= fg_max_x + 1 {
            let x_lo = fg_min_x.max(ix.saturating_sub(1));
            let x_hi = fg_max_x.min(ix + 1);
            let mut in_run = false;
            let mut last_y = 0usize;
            let mut sum_x = 0.0f64;
            let mut sum_y = 0.0f64;
            let mut sum_w = 0.0f64;
            let mut de_sum = 0.0f64;

            for y in fg_min_y..=fg_max_y {
                let row = y * width;
                let mut row_w = 0.0f64;
                let mut row_x = 0.0f64;
                let mut row_de = 0.0f64;
                for xx in x_lo..=x_hi {
                    let idx = row + xx;
                    if field.fg_mask[idx] != 0 {
                        let w = (field.weights[idx] as f64) * if xx == ix { 1.5 } else { 0.6 };
                        row_w += w;
                        row_x += ((xx as f64) + 0.5) * w;
                        row_de += (field.distances[idx] as f64) * w;
                    }
                }
                if row_w > 0.0 {
                    let py = (y as f64) + 0.5;
                    if !in_run {
                        in_run = true;
                        sum_x = row_x;
                        sum_y = py * row_w;
                        sum_w = row_w;
                        de_sum = row_de;
                        last_y = y;
                    } else if y - last_y <= merge_gap {
                        sum_x += row_x;
                        sum_y += py * row_w;
                        sum_w += row_w;
                        de_sum += row_de;
                        last_y = y;
                    } else {
                        out.push(sum_x / sum_w);
                        out.push(sum_y / sum_w);
                        out.push(de_sum / sum_w);
                        sum_x = row_x;
                        sum_y = py * row_w;
                        sum_w = row_w;
                        de_sum = row_de;
                        last_y = y;
                    }
                }
            }
            if in_run && sum_w > 0.0 {
                out.push(sum_x / sum_w);
                out.push(sum_y / sum_w);
                out.push(de_sum / sum_w);
            }
        }
        x += step_x;
    }
    let _ = height;
    out
}

/// Fast Y-Step extractor operating directly on WASM `SegmentedFieldBuf`.
/// Returns packed triples `[px, py, confidenceDeltaE, ...]`.
pub fn extract_y_step(
    field: &SegmentedFieldBuf,
    width: usize,
    height: usize,
    dy_px: f64,
    merge_gap: usize,
) -> Vec<f64> {
    let mut out = Vec::new();
    if field.matched_count == 0 || field.fg_max_x < 0 || field.fg_max_y < 0 {
        return out;
    }
    let step_y = dy_px.max(1.0);
    let fg_min_x = field.fg_min_x;
    let fg_max_x = field.fg_max_x as usize;
    let fg_min_y = field.fg_min_y;
    let fg_max_y = field.fg_max_y as usize;

    let mut y = 0.0f64;
    while y < (height as f64) {
        let iy = (y.floor() as isize).clamp(0, (height as isize) - 1) as usize;
        if iy + 1 >= fg_min_y && iy <= fg_max_y + 1 {
            let y_lo = fg_min_y.max(iy.saturating_sub(1));
            let y_hi = fg_max_y.min(iy + 1);
            let mut in_run = false;
            let mut last_x = 0usize;
            let mut sum_x = 0.0f64;
            let mut sum_y = 0.0f64;
            let mut sum_w = 0.0f64;
            let mut de_sum = 0.0f64;

            for x in fg_min_x..=fg_max_x {
                let mut col_w = 0.0f64;
                let mut col_y = 0.0f64;
                let mut col_de = 0.0f64;
                for yy in y_lo..=y_hi {
                    let idx = yy * width + x;
                    if field.fg_mask[idx] != 0 {
                        let w = (field.weights[idx] as f64) * if yy == iy { 1.5 } else { 0.6 };
                        col_w += w;
                        col_y += ((yy as f64) + 0.5) * w;
                        col_de += (field.distances[idx] as f64) * w;
                    }
                }
                if col_w > 0.0 {
                    let px = (x as f64) + 0.5;
                    if !in_run {
                        in_run = true;
                        sum_x = px * col_w;
                        sum_y = col_y;
                        sum_w = col_w;
                        de_sum = col_de;
                        last_x = x;
                    } else if x - last_x <= merge_gap {
                        sum_x += px * col_w;
                        sum_y += col_y;
                        sum_w += col_w;
                        de_sum += col_de;
                        last_x = x;
                    } else {
                        out.push(sum_x / sum_w);
                        out.push(sum_y / sum_w);
                        out.push(de_sum / sum_w);
                        sum_x = px * col_w;
                        sum_y = col_y;
                        sum_w = col_w;
                        de_sum = col_de;
                        last_x = x;
                    }
                }
            }
            if in_run && sum_w > 0.0 {
                out.push(sum_x / sum_w);
                out.push(sum_y / sum_w);
                out.push(de_sum / sum_w);
            }
        }
        y += step_y;
    }
    out
}

/// Fast Averaging-Window extractor operating directly on WASM `SegmentedFieldBuf`.
/// Returns packed triples `[px, py, confidenceDeltaE, ...]`.
pub fn extract_averaging_window(
    field: &SegmentedFieldBuf,
    width: usize,
    height: usize,
    dx_px: f64,
    dy_px: f64,
) -> Vec<f64> {
    let mut out = Vec::new();
    if field.matched_count == 0 || field.fg_max_x < 0 || field.fg_max_y < 0 {
        return out;
    }
    let step_x = dx_px.max(2.0).round() as usize;
    let step_y = dy_px.max(2.0).round() as usize;
    let fg_min_x = field.fg_min_x;
    let fg_max_x = field.fg_max_x as usize;
    let fg_min_y = field.fg_min_y;
    let fg_max_y = field.fg_max_y as usize;

    let start_x = (fg_min_x / step_x) * step_x;
    let start_y = (fg_min_y / step_y) * step_y;

    let mut gx = start_x;
    while gx <= fg_max_x {
        let x_end = (gx + step_x).min(width);
        let mut gy = start_y;
        while gy <= fg_max_y {
            let y_end = (gy + step_y).min(height);
            let mut sum_x = 0.0f64;
            let mut sum_y = 0.0f64;
            let mut sum_w = 0.0f64;
            let mut de_sum = 0.0f64;
            let mut count = 0u32;

            for y in gy..y_end {
                let row = y * width;
                for x in gx..x_end {
                    let idx = row + x;
                    if field.fg_mask[idx] != 0 {
                        let w = field.weights[idx] as f64;
                        sum_x += ((x as f64) + 0.5) * w;
                        sum_y += ((y as f64) + 0.5) * w;
                        sum_w += w;
                        de_sum += (field.distances[idx] as f64) * w;
                        count += 1;
                    }
                }
            }
            if count > 0 && sum_w > 0.0 {
                out.push(sum_x / sum_w);
                out.push(sum_y / sum_w);
                out.push(de_sum / sum_w);
            }
            gy += step_y;
        }
        gx += step_x;
    }
    out
}

/// Exact O(N) 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher, 2012).
fn edt_1d(f: &[f64], n: usize, out: &mut [f64], v: &mut [usize], z: &mut [f64]) {
    let mut k = 0usize;
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;

    for q in 1..n {
        let fq = f[q];
        let qf = q as f64;
        let mut vk = v[k];
        let mut vkf = vk as f64;
        let mut s = ((fq + qf * qf) - (f[vk] + vkf * vkf)) / (2.0 * qf - 2.0 * vkf);
        while k > 0 && s <= z[k] {
            k -= 1;
            vk = v[k];
            vkf = vk as f64;
            s = ((fq + qf * qf) - (f[vk] + vkf * vkf)) / (2.0 * qf - 2.0 * vkf);
        }
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = f64::INFINITY;
    }

    k = 0;
    for q in 0..n {
        let qf = q as f64;
        while z[k + 1] < qf {
            k += 1;
        }
        let dq = qf - (v[k] as f64);
        out[q] = dq * dq + f[v[k]];
    }
}

/// Exact 2D Euclidean Distance Transform on a binary grid (`!= 0` = fg, `0` = bg).
pub fn compute_exact_edt_2d(binary: &[u8], lw: usize, lh: usize) -> Vec<f32> {
    if lw == 0 || lh == 0 || binary.len() < lw * lh {
        return Vec::new();
    }
    const INF: f64 = 1e12;
    let max_dim = lw.max(lh);
    let mut f = vec![0.0f64; max_dim];
    let mut d = vec![0.0f64; max_dim];
    let mut v = vec![0usize; max_dim];
    let mut z = vec![0.0f64; max_dim + 1];
    let mut tmp = vec![0.0f64; lw * lh];

    for x in 0..lw {
        for y in 0..lh {
            f[y] = if binary[y * lw + x] != 0 { INF } else { 0.0 };
        }
        edt_1d(&f, lh, &mut d, &mut v, &mut z);
        for y in 0..lh {
            tmp[y * lw + x] = d[y];
        }
    }

    let mut dt = vec![0.0f32; lw * lh];
    for y in 0..lh {
        let row = y * lw;
        for x in 0..lw {
            f[x] = tmp[row + x];
        }
        edt_1d(&f, lw, &mut d, &mut v, &mut z);
        for x in 0..lw {
            dt[row + x] = d[x].sqrt() as f32;
        }
    }
    dt
}
