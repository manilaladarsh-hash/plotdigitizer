//! High-speed RGBA image transformation kernels in compiled Rust:
//! - 4-point perspective quad rectification (bilinear inverse homography)
//! - Crop, 0/90/180/270 rotation & flip, fine arbitrary-angle bilinear deskew
//! - Brightness/contrast/grayscale/invert 256-entry LUT pass
//! - Bright-paper-safe 0.3rd-percentile auto-contrast parameter estimator

use crate::analysis::solve_linear;

#[inline(always)]
fn clamp_u8(v: f64) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        v.round() as u8
    }
}

fn solve_quad_homography(src: [(f64, f64); 4], dst: [(f64, f64); 4]) -> Option<[f64; 9]> {
    let mut a = vec![0.0f64; 64];
    let mut b = vec![0.0f64; 8];
    for i in 0..4 {
        let (x, y) = src[i];
        let (u, v) = dst[i];
        let r0 = (i * 2) * 8;
        a[r0] = x;
        a[r0 + 1] = y;
        a[r0 + 2] = 1.0;
        a[r0 + 6] = -u * x;
        a[r0 + 7] = -u * y;
        b[i * 2] = u;

        let r1 = (i * 2 + 1) * 8;
        a[r1 + 3] = x;
        a[r1 + 4] = y;
        a[r1 + 5] = 1.0;
        a[r1 + 6] = -v * x;
        a[r1 + 7] = -v * y;
        b[i * 2 + 1] = v;
    }
    let h = solve_linear(&a, &b, 8)?;
    Some([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0])
}

/// Bilinear 4-point perspective quad rectification.
/// Returns `(out_rgba, out_w, out_h)`.
pub fn warp_perspective_quad(
    src: &[u8],
    sw: usize,
    sh: usize,
    quad_xy: &[f64], // [tlx, tly, trx, try, brx, bry, blx, bly]
) -> (Vec<u8>, usize, usize) {
    if quad_xy.len() < 8 || sw == 0 || sh == 0 || src.len() < sw * sh * 4 {
        return (src.to_vec(), sw, sh);
    }
    let tl = (quad_xy[0], quad_xy[1]);
    let tr = (quad_xy[2], quad_xy[3]);
    let br = (quad_xy[4], quad_xy[5]);
    let bl = (quad_xy[6], quad_xy[7]);
    let dist = |p: (f64, f64), q: (f64, f64)| (q.0 - p.0).hypot(q.1 - p.1);
    let out_w = (0.5 * (dist(tl, tr) + dist(bl, br))).round().max(2.0) as usize;
    let out_h = (0.5 * (dist(tl, bl) + dist(tr, br))).round().max(2.0) as usize;

    let dst_rect = [
        (0.0, 0.0),
        ((out_w - 1) as f64, 0.0),
        ((out_w - 1) as f64, (out_h - 1) as f64),
        (0.0, (out_h - 1) as f64),
    ];
    let h_inv = match solve_quad_homography(dst_rect, [tl, tr, br, bl]) {
        Some(h) => h,
        None => return (src.to_vec(), sw, sh),
    };

    let mut out = vec![255u8; out_w * out_h * 4];
    let max_sx = (sw - 1) as f64;
    let max_sy = (sh - 1) as f64;

    for y in 0..out_h {
        let yf = y as f64;
        for x in 0..out_w {
            let xf = x as f64;
            let denom = h_inv[6] * xf + h_inv[7] * yf + 1.0;
            if denom.abs() < 1e-12 {
                continue;
            }
            let sx = (h_inv[0] * xf + h_inv[1] * yf + h_inv[2]) / denom;
            let sy = (h_inv[3] * xf + h_inv[4] * yf + h_inv[5]) / denom;
            if sx < 0.0 || sy < 0.0 || sx > max_sx || sy > max_sy {
                continue;
            }
            let x0 = sx.floor() as usize;
            let y0 = sy.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let y1 = (y0 + 1).min(sh - 1);
            let fx = sx - (x0 as f64);
            let fy = sy - (y0 as f64);
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let i00 = (y0 * sw + x0) * 4;
            let i10 = (y0 * sw + x1) * 4;
            let i01 = (y1 * sw + x0) * 4;
            let i11 = (y1 * sw + x1) * 4;
            let oi = (y * out_w + x) * 4;

            for ch in 0..4 {
                out[oi + ch] = clamp_u8(
                    w00 * (src[i00 + ch] as f64)
                        + w10 * (src[i10 + ch] as f64)
                        + w01 * (src[i01 + ch] as f64)
                        + w11 * (src[i11 + ch] as f64),
                );
            }
        }
    }
    (out, out_w, out_h)
}

/// Bilinear fine deskew rotation around image center (fills corners with border paper RGB).
pub fn rotate_fine_rgba(src: &[u8], w: usize, h: usize, angle_deg: f64) -> Vec<u8> {
    let clamped = angle_deg.clamp(-45.0, 45.0);
    if !clamped.is_finite() || clamped.abs() < 1e-3 || w == 0 || h == 0 || src.len() < w * h * 4 {
        return src.to_vec();
    }

    // Estimate border paper RGB
    let mut r_sum = 0u64;
    let mut g_sum = 0u64;
    let mut b_sum = 0u64;
    let mut count = 0u64;
    let step_x = (w / 40).max(1);
    let step_y = (h / 40).max(1);
    let mut add = |x: usize, y: usize| {
        let off = (y * w + x) * 4;
        r_sum += src[off] as u64;
        g_sum += src[off + 1] as u64;
        b_sum += src[off + 2] as u64;
        count += 1;
    };
    let mut x = 0;
    while x < w {
        add(x, 0);
        add(x, h - 1);
        x += step_x;
    }
    let mut y = 0;
    while y < h {
        add(0, y);
        add(w - 1, y);
        y += step_y;
    }
    let fill_r = if count > 0 { (r_sum / count) as u8 } else { 255 };
    let fill_g = if count > 0 { (g_sum / count) as u8 } else { 255 };
    let fill_b = if count > 0 { (b_sum / count) as u8 } else { 255 };

    let rad = clamped.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let cx = 0.5 * ((w - 1) as f64);
    let cy = 0.5 * ((h - 1) as f64);
    let max_x = (w - 1) as f64;
    let max_y = (h - 1) as f64;

    let mut out = vec![255u8; w * h * 4];
    for py in 0..h {
        let dy = (py as f64) - cy;
        let row_off = py * w;
        for px in 0..w {
            let dx = (px as f64) - cx;
            // Inverse rotate CW angle -> CCW (-angle)
            let sx = cx + dx * cos_a + dy * sin_a;
            let sy = cy - dx * sin_a + dy * cos_a;
            let oi = (row_off + px) * 4;
            if sx < 0.0 || sy < 0.0 || sx > max_x || sy > max_y {
                out[oi] = fill_r;
                out[oi + 1] = fill_g;
                out[oi + 2] = fill_b;
                out[oi + 3] = 255;
                continue;
            }
            let x0 = sx.floor() as usize;
            let y0 = sy.floor() as usize;
            let x1 = (x0 + 1).min(w - 1);
            let y1 = (y0 + 1).min(h - 1);
            let fx = sx - (x0 as f64);
            let fy = sy - (y0 as f64);
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;
            let i00 = (y0 * w + x0) * 4;
            let i10 = (y0 * w + x1) * 4;
            let i01 = (y1 * w + x0) * 4;
            let i11 = (y1 * w + x1) * 4;
            for ch in 0..4 {
                out[oi + ch] = clamp_u8(
                    w00 * (src[i00 + ch] as f64)
                        + w10 * (src[i10 + ch] as f64)
                        + w01 * (src[i01 + ch] as f64)
                        + w11 * (src[i11 + ch] as f64),
                );
            }
        }
    }
    out
}

/// Fast 256-entry LUT tone/brightness/contrast/grayscale/invert pass in-place.
pub fn apply_tone_adjustments(
    rgba: &mut [u8],
    brightness: f64,
    contrast: f64,
    grayscale: bool,
    invert: bool,
) {
    let b_off = brightness.clamp(-100.0, 100.0) * 2.55;
    let c_val = contrast.clamp(-100.0, 100.0) * 2.55;
    let c_factor = (259.0 * (c_val + 255.0)) / (255.0 * (259.0 - c_val).max(1.0));

    let mut lut = [0u8; 256];
    for v in 0..256 {
        let mut x = clamp_u8(c_factor * ((v as f64) - 128.0) + 128.0 + b_off);
        if invert && !grayscale {
            x = 255 - x;
        }
        lut[v] = x;
    }

    if !grayscale {
        for chunk in rgba.chunks_exact_mut(4) {
            chunk[0] = lut[chunk[0] as usize];
            chunk[1] = lut[chunk[1] as usize];
            chunk[2] = lut[chunk[2] as usize];
        }
    } else {
        for chunk in rgba.chunks_exact_mut(4) {
            let r = lut[chunk[0] as usize] as f64;
            let g = lut[chunk[1] as usize] as f64;
            let b = lut[chunk[2] as usize] as f64;
            let mut lum = clamp_u8(0.2126 * r + 0.7152 * g + 0.0722 * b);
            if invert {
                lum = 255 - lum;
            }
            chunk[0] = lum;
            chunk[1] = lum;
            chunk[2] = lum;
        }
    }
}

/// Bright-paper-safe 0.3rd-percentile auto-contrast estimator matching `computeAutoContrastParams`.
pub fn compute_auto_contrast(rgba: &[u8]) -> [f64; 2] {
    let mut hist = [0u32; 256];
    let mut total = 0u32;
    let mut i = 0usize;
    while i + 3 < rgba.len() {
        if rgba[i + 3] >= 128 {
            let lum = (0.2126 * (rgba[i] as f64)
                + 0.7152 * (rgba[i + 1] as f64)
                + 0.0722 * (rgba[i + 2] as f64))
                .round()
                .clamp(0.0, 255.0) as usize;
            hist[lum] += 1;
            total += 1;
        }
        i += 16; // stride-4 pixel sampling
    }
    if total < 16 {
        return [0.0, 0.0];
    }
    let lo_target = ((total as f64) * 0.003).max(1.0) as u32;
    let hi_target = ((total as f64) * 0.985) as u32;
    let mut acc = 0u32;
    let mut lo = 0usize;
    let mut hi = 255usize;
    let mut found_lo = false;
    for (v, &c) in hist.iter().enumerate() {
        acc += c;
        if !found_lo && acc >= lo_target {
            lo = v;
            found_lo = true;
        }
        if acc >= hi_target {
            hi = v;
            break;
        }
    }
    if lo <= 25 && hi >= 235 {
        return [0.0, 0.0];
    }
    let span = (hi as f64) - (lo as f64);
    if span < 8.0 {
        return [0.0, 0.0];
    }
    let gain = (240.0 / span).clamp(1.0, 2.5);
    let contrast = (((gain - 1.0) * 65.0).round()).clamp(0.0, 65.0);
    let mid = 0.5 * ((lo as f64) + (hi as f64));
    let brightness = (((128.0 - mid) * 0.35).round()).clamp(-35.0, 35.0);
    [brightness, contrast]
}
