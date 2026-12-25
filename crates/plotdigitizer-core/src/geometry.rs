//! Mask operations (box, capsule brush, scanline polygon, invert, CIELAB BFS magic wand, RLE),
//! Sobel H/V projection kernels, QA ink-check, and directional grid removal.

use crate::color::{
    delta_e76_scalar, rgb_bytes_to_lab, ColorFilterCache, ColorMetric,
};

pub fn apply_box_mask(
    mask: &mut [u8],
    width: usize,
    height: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    erase: bool,
) {
    if width == 0 || height == 0 || mask.len() < width * height {
        return;
    }
    let x0 = x.min(x + w).floor().max(0.0) as usize;
    let x1 = x.max(x + w).ceil().clamp(0.0, width as f64) as usize;
    let y0 = y.min(y + h).floor().max(0.0) as usize;
    let y1 = y.max(y + h).ceil().clamp(0.0, height as f64) as usize;
    let val = if erase { 0u8 } else { 1u8 };
    for py in y0..y1 {
        let row = py * width;
        mask[row + x0..row + x1].fill(val);
    }
}

#[allow(clippy::too_many_arguments)]
pub fn apply_brush_mask(
    mask: &mut [u8],
    width: usize,
    height: usize,
    x0_f: f64,
    y0_f: f64,
    x1_f: f64,
    y1_f: f64,
    radius_px: f64,
    erase: bool,
) {
    if width == 0 || height == 0 || mask.len() < width * height {
        return;
    }
    let r = radius_px.max(0.5);
    let r2 = r * r;
    let val = if erase { 0u8 } else { 1u8 };

    let min_x = (x0_f.min(x1_f) - r).floor().max(0.0) as usize;
    let max_x = (x0_f.max(x1_f) + r).ceil().min((width - 1) as f64) as usize;
    let min_y = (y0_f.min(y1_f) - r).floor().max(0.0) as usize;
    let max_y = (y0_f.max(y1_f) + r).ceil().min((height - 1) as f64) as usize;

    let dx = x1_f - x0_f;
    let dy = y1_f - y0_f;
    let seg_len2 = dx * dx + dy * dy;

    if seg_len2 < 1e-9 {
        for y in min_y..=max_y {
            let row = y * width;
            let py = (y as f64) + 0.5 - y0_f;
            let py2 = py * py;
            for x in min_x..=max_x {
                let px = (x as f64) + 0.5 - x0_f;
                if px * px + py2 <= r2 {
                    mask[row + x] = val;
                }
            }
        }
        return;
    }

    let inv_len2 = 1.0 / seg_len2;
    for y in min_y..=max_y {
        let row = y * width;
        let cy = (y as f64) + 0.5;
        for x in min_x..=max_x {
            let cx = (x as f64) + 0.5;
            let t = (((cx - x0_f) * dx + (cy - y0_f) * dy) * inv_len2).clamp(0.0, 1.0);
            let px = x0_f + t * dx - cx;
            let py = y0_f + t * dy - cy;
            if px * px + py * py <= r2 {
                mask[row + x] = val;
            }
        }
    }
}

/// Deterministic even-odd scanline polygon fill matching `applyPolygonMask`.
pub fn apply_polygon_mask(
    mask: &mut [u8],
    width: usize,
    height: usize,
    coords: &[f64], // [x0, y0, x1, y1, ...]
    erase: bool,
) {
    let n = coords.len() / 2;
    if width == 0 || height == 0 || n < 3 || mask.len() < width * height {
        return;
    }
    let val = if erase { 0u8 } else { 1u8 };
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for i in 0..n {
        let py = coords[i * 2 + 1];
        if py < min_y {
            min_y = py;
        }
        if py > max_y {
            max_y = py;
        }
    }
    let y0 = (min_y.floor().max(0.0)) as usize;
    let y1 = (max_y.ceil().min((height - 1) as f64)) as usize;
    let mut xs: Vec<f64> = Vec::with_capacity(n);

    for y in y0..=y1 {
        let sy = (y as f64) + 0.5;
        xs.clear();
        for i in 0..n {
            let j = (i + 1) % n;
            let x1 = coords[i * 2];
            let y1_p = coords[i * 2 + 1];
            let x2 = coords[j * 2];
            let y2_p = coords[j * 2 + 1];
            if (y1_p <= sy && y2_p > sy) || (y2_p <= sy && y1_p > sy) {
                let t = (sy - y1_p) / (y2_p - y1_p);
                xs.push(x1 + t * (x2 - x1));
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let row = y * width;
        let mut k = 0;
        while k + 1 < xs.len() {
            let xa = xs[k].floor().max(0.0) as usize;
            let xb = xs[k + 1].ceil().min(width as f64) as usize;
            if xa < xb {
                mask[row + xa..row + xb].fill(val);
            }
            k += 2;
        }
    }
}

/// 4-connected CIELAB iterative BFS magic wand flood fill.
pub fn magic_wand_mask(
    rgba: &[u8],
    width: usize,
    height: usize,
    mask: &mut [u8],
    seed_x: f64,
    seed_y: f64,
    tolerance_de: f64,
    erase: bool,
) -> u32 {
    let total = width * height;
    if total == 0 || rgba.len() < total * 4 || mask.len() < total {
        return 0;
    }
    let sx = (seed_x.floor() as isize).clamp(0, (width as isize) - 1) as usize;
    let sy = (seed_y.floor() as isize).clamp(0, (height as isize) - 1) as usize;
    let seed_idx = sy * width + sx;
    let soff = seed_idx * 4;
    let (sl, sa, sb) = rgb_bytes_to_lab(rgba[soff], rgba[soff + 1], rgba[soff + 2]);
    let tol = tolerance_de.max(1.0);
    let val = if erase { 0u8 } else { 1u8 };

    let mut visited = vec![0u8; total];
    let mut queue = Vec::with_capacity(4096);
    visited[seed_idx] = 1;
    queue.push(seed_idx);

    let mut head = 0usize;
    let mut affected = 0u32;
    let mut cache_keys = [u32::MAX; 4096];
    let mut cache_ok = [0u8; 4096];

    while head < queue.len() {
        let idx = queue[head];
        head += 1;
        mask[idx] = val;
        affected += 1;

        let x = idx % width;
        let y = idx / width;

        let mut try_push = |nidx: usize| {
            if visited[nidx] != 0 {
                return;
            }
            let off = nidx * 4;
            let r = rgba[off];
            let g = rgba[off + 1];
            let b = rgba[off + 2];
            let rgb_key = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
            let slot = (rgb_key.wrapping_mul(2_654_435_761) >> 20) as usize & 4095;
            let ok = if cache_keys[slot] == rgb_key {
                cache_ok[slot] != 0
            } else {
                let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
                let pass = delta_e76_scalar(l, a, lb, sl, sa, sb) <= tol;
                cache_keys[slot] = rgb_key;
                cache_ok[slot] = if pass { 1 } else { 0 };
                pass
            };
            if ok {
                visited[nidx] = 1;
                queue.push(nidx);
            }
        };

        if x > 0 {
            try_push(idx - 1);
        }
        if x + 1 < width {
            try_push(idx + 1);
        }
        if y > 0 {
            try_push(idx - width);
        }
        if y + 1 < height {
            try_push(idx + width);
        }
    }
    affected
}

/// Fast grayscale + Sobel H/V projection accelerator used by `detectPlotBoxSync` & `detectPlotPanelsSync`.
/// Returns concatenated `[h_proj (sh), v_proj (sw)]`.
pub fn compute_sobel_projections(rgba: &[u8], width: usize, height: usize, stride: usize) -> Vec<f64> {
    let s = stride.max(1);
    let sw = (width / s).max(1);
    let sh = (height / s).max(1);
    let mut gray = vec![0.0f32; sw * sh];
    for y in 0..sh {
        let gy = y * s;
        let g_row = gy * width;
        let s_row = y * sw;
        for x in 0..sw {
            let off = (g_row + x * s) * 4;
            gray[s_row + x] = 0.299 * (rgba[off] as f32)
                + 0.587 * (rgba[off + 1] as f32)
                + 0.114 * (rgba[off + 2] as f32);
        }
    }

    let mut out = vec![0.0f64; sh + sw];
    if sw < 3 || sh < 3 {
        return out;
    }

    for y in 1..(sh - 1) {
        let up = (y - 1) * sw;
        let mid = y * sw;
        let dn = (y + 1) * sw;
        let mut row_gy = 0.0f64;
        for x in 1..(sw - 1) {
            let gx = (-gray[up + x - 1] + gray[up + x + 1]
                - 2.0 * gray[mid + x - 1]
                + 2.0 * gray[mid + x + 1]
                - gray[dn + x - 1]
                + gray[dn + x + 1])
                .abs() as f64;
            let gy = (-gray[up + x - 1] - 2.0 * gray[up + x] - gray[up + x + 1]
                + gray[dn + x - 1]
                + 2.0 * gray[dn + x]
                + gray[dn + x + 1])
                .abs() as f64;
            if gy > 24.0 && gy > gx * 1.4 {
                row_gy += gy;
            }
            if gx > 24.0 && gx > gy * 1.4 {
                out[sh + x] += gx;
            }
        }
        out[y] = row_gy;
    }
    out
}

/// Fast QA ink-check verifying whether each digitized point `(px, py)` hits matching foreground ink
/// within radius `search_r` pixels. Returns 1 byte per point (`1` = on ink, `0` = off ink).
#[allow(clippy::too_many_arguments)]
pub fn run_ink_check_batch(
    rgba: &[u8],
    width: usize,
    height: usize,
    points_xy: &[f64],
    search_r: isize,
    metric: ColorMetric,
    is_foreground: bool,
    threshold: f64,
    swatches_rgb: &[[u8; 3]],
    filter_cache: &mut ColorFilterCache,
) -> Vec<u8> {
    let n = points_xy.len() / 2;
    let mut hits = vec![0u8; n];
    if width == 0 || height == 0 || n == 0 || swatches_rgb.is_empty() {
        return hits;
    }
    let compiled = filter_cache.get_or_compile(metric, is_foreground, threshold, swatches_rgb);
    let r = search_r.max(1);

    for i in 0..n {
        let cx = points_xy[i * 2].round() as isize;
        let cy = points_xy[i * 2 + 1].round() as isize;
        let x0 = (cx - r).max(0) as usize;
        let x1 = (cx + r).min((width as isize) - 1) as usize;
        let y0 = (cy - r).max(0) as usize;
        let y1 = (cy + r).min((height as isize) - 1) as usize;

        'pt: for y in y0..=y1 {
            let row = y * width;
            for x in x0..=x1 {
                let off = (row + x) * 4;
                if compiled.classify_pixel(rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]) >= 0.0
                {
                    hits[i] = 1;
                    break 'pt;
                }
            }
        }
    }
    hits
}
