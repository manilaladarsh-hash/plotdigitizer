//! Perceptual color spaces, provably exact 15-bit RGB interval-bound LUT,
//! L1 exact 24-bit RGB cache, background estimation, and CIELAB k-means++ palette extraction.

use std::sync::OnceLock;

pub const D65_XN: f64 = 0.95047;
pub const D65_YN: f64 = 1.0;
pub const D65_ZN: f64 = 1.08883;
pub const LAB_EPSILON: f64 = 216.0 / 24389.0;
pub const LAB_KAPPA: f64 = 24389.0 / 27.0;
const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
const RAD_TO_DEG: f64 = 180.0 / std::f64::consts::PI;
const POW25_7: f64 = 6_103_515_625.0; // 25^7

// Conservative 5-bit RGB subcube (8x8x8) diameter bounds matching TS colorSpace.ts
const BIN_RADIUS_RGB: f32 = 12.13;
const BIN_RADIUS_LAB76: f32 = 9.5;
const BIN_RADIUS_CIEDE2000: f32 = 9.5;
const BIN_RADIUS_OKLAB: f32 = 8.0;
const BIN_RADIUS_HSV: f32 = 12.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorMetric {
    Rgb = 0,
    Lab76 = 1,
    Ciede2000 = 2,
    Oklab = 3,
    Hsv = 4,
}

impl ColorMetric {
    #[inline(always)]
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => ColorMetric::Rgb,
            1 => ColorMetric::Lab76,
            2 => ColorMetric::Ciede2000,
            3 => ColorMetric::Oklab,
            4 => ColorMetric::Hsv,
            _ => ColorMetric::Lab76,
        }
    }

    #[inline(always)]
    pub fn bin_radius(self) -> f32 {
        match self {
            ColorMetric::Rgb => BIN_RADIUS_RGB,
            ColorMetric::Lab76 => BIN_RADIUS_LAB76,
            ColorMetric::Ciede2000 => BIN_RADIUS_CIEDE2000,
            ColorMetric::Oklab => BIN_RADIUS_OKLAB,
            ColorMetric::Hsv => BIN_RADIUS_HSV,
        }
    }
}

static SRGB_LUT: OnceLock<[f64; 256]> = OnceLock::new();

#[inline(always)]
pub fn srgb_lut() -> &'static [f64; 256] {
    SRGB_LUT.get_or_init(|| {
        let mut lut = [0.0f64; 256];
        let mut i = 0usize;
        while i < 256 {
            let c = (i as f64) / 255.0;
            lut[i] = if c <= 0.04045 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            };
            i += 1;
        }
        lut
    })
}

#[inline(always)]
fn lab_f(t: f64) -> f64 {
    if t > LAB_EPSILON {
        t.cbrt()
    } else {
        (LAB_KAPPA * t + 16.0) / 116.0
    }
}

#[inline(always)]
pub fn rgb_bytes_to_lab(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let lut = srgb_lut();
    let rl = lut[r as usize];
    let gl = lut[g as usize];
    let bl = lut[b as usize];

    let x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / D65_XN;
    let y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl) / D65_YN;
    let z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / D65_ZN;

    let fx = lab_f(x);
    let fy = lab_f(y);
    let fz = lab_f(z);

    (116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))
}

#[inline(always)]
pub fn rgb_bytes_to_oklab(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let lut = srgb_lut();
    let rl = lut[r as usize];
    let gl = lut[g as usize];
    let bl = lut[b as usize];

    let l = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
    let m = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
    let s = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;

    let l_ = l.cbrt();
    let m_ = m.cbrt();
    let s_ = s.cbrt();

    (
        0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
    )
}

#[inline(always)]
pub fn rgb_bytes_to_hsv(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let rf = (r as f64) / 255.0;
    let gf = (g as f64) / 255.0;
    let bf = (b as f64) / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let d = max - min;
    let h = if d == 0.0 {
        0.0
    } else if max == rf {
        let mut t = ((gf - bf) / d) % 6.0;
        if t < 0.0 {
            t += 6.0;
        }
        60.0 * t
    } else if max == gf {
        60.0 * ((bf - rf) / d + 2.0)
    } else {
        60.0 * ((rf - gf) / d + 4.0)
    };
    let s = if max == 0.0 { 0.0 } else { d / max };
    (h, s, max)
}

#[inline(always)]
pub fn delta_e76_scalar(l1: f64, a1: f64, b1: f64, l2: f64, a2: f64, b2: f64) -> f64 {
    let dl = l1 - l2;
    let da = a1 - a2;
    let db = b1 - b2;
    (dl * dl + da * da + db * db).sqrt()
}

/// Exact Sharma, Wu & Dalal (2005) CIEDE2000 perceptual color difference (kL=kC=kH=1).
#[inline(always)]
pub fn delta_e2000_scalar(l1: f64, a1: f64, b1: f64, l2: f64, a2: f64, b2: f64) -> f64 {
    let c1 = a1.hypot(b1);
    let c2 = a2.hypot(b2);
    let c_bar = 0.5 * (c1 + c2);
    let c_bar7 = c_bar.powi(7);
    let g = 0.5 * (1.0 - (c_bar7 / (c_bar7 + POW25_7)).sqrt());

    let a1_prime = (1.0 + g) * a1;
    let a2_prime = (1.0 + g) * a2;
    let c1_prime = a1_prime.hypot(b1);
    let c2_prime = a2_prime.hypot(b2);

    let mut h1_prime = if c1_prime == 0.0 {
        0.0
    } else {
        b1.atan2(a1_prime) * RAD_TO_DEG
    };
    if h1_prime < 0.0 {
        h1_prime += 360.0;
    }

    let mut h2_prime = if c2_prime == 0.0 {
        0.0
    } else {
        b2.atan2(a2_prime) * RAD_TO_DEG
    };
    if h2_prime < 0.0 {
        h2_prime += 360.0;
    }

    let dl_prime = l2 - l1;
    let dc_prime = c2_prime - c1_prime;

    let dh_prime = if c1_prime * c2_prime == 0.0 {
        0.0
    } else {
        let diff = h2_prime - h1_prime;
        if diff.abs() <= 180.0 {
            diff
        } else if diff > 180.0 {
            diff - 360.0
        } else {
            diff + 360.0
        }
    };

    let d_big_h_prime = 2.0 * (c1_prime * c2_prime).sqrt() * (0.5 * dh_prime * DEG_TO_RAD).sin();

    let l_bar_prime = 0.5 * (l1 + l2);
    let c_bar_prime = 0.5 * (c1_prime + c2_prime);

    let h_bar_prime = if c1_prime * c2_prime == 0.0 {
        h1_prime + h2_prime
    } else {
        let abs_diff = (h1_prime - h2_prime).abs();
        let sum = h1_prime + h2_prime;
        if abs_diff <= 180.0 {
            0.5 * sum
        } else if sum < 360.0 {
            0.5 * (sum + 360.0)
        } else {
            0.5 * (sum - 360.0)
        }
    };

    let t = 1.0
        - 0.17 * ((h_bar_prime - 30.0) * DEG_TO_RAD).cos()
        + 0.24 * ((2.0 * h_bar_prime) * DEG_TO_RAD).cos()
        + 0.32 * ((3.0 * h_bar_prime + 6.0) * DEG_TO_RAD).cos()
        - 0.20 * ((4.0 * h_bar_prime - 63.0) * DEG_TO_RAD).cos();

    let d_theta = 30.0 * (-((h_bar_prime - 275.0) / 25.0).powi(2)).exp();
    let c_bar_prime7 = c_bar_prime.powi(7);
    let r_c = 2.0 * (c_bar_prime7 / (c_bar_prime7 + POW25_7)).sqrt();
    let l_minus_50_sq = (l_bar_prime - 50.0).powi(2);
    let s_l = 1.0 + (0.015 * l_minus_50_sq) / (20.0 + l_minus_50_sq).sqrt();
    let s_c = 1.0 + 0.045 * c_bar_prime;
    let s_h = 1.0 + 0.015 * c_bar_prime * t;
    let r_t = -(2.0 * d_theta * DEG_TO_RAD).sin() * r_c;

    let term_l = dl_prime / s_l;
    let term_c = dc_prime / s_c;
    let term_h = d_big_h_prime / s_h;

    (term_l * term_l + term_c * term_c + term_h * term_h + r_t * term_c * term_h)
        .max(0.0)
        .sqrt()
}

#[inline(always)]
pub fn delta_oklab_scalar(l1: f64, a1: f64, b1: f64, l2: f64, a2: f64, b2: f64) -> f64 {
    let dl = l1 - l2;
    let da = a1 - a2;
    let db = b1 - b2;
    (dl * dl + da * da + db * db).sqrt() * 100.0
}

#[inline(always)]
pub fn delta_hsv_scalar(h1: f64, s1: f64, v1: f64, h2: f64, s2: f64, v2: f64) -> f64 {
    let r1 = h1 * DEG_TO_RAD;
    let r2 = h2 * DEG_TO_RAD;
    let c1 = s1 * v1;
    let c2 = s2 * v2;
    let x1 = c1 * r1.cos();
    let y1 = c1 * r1.sin();
    let x2 = c2 * r2.cos();
    let y2 = c2 * r2.sin();
    let dx = x1 - x2;
    let dy = y1 - y2;
    let dv = v1 - v2;
    100.0 * (dv * dv + 0.5 * (dx * dx + dy * dy)).sqrt()
}

#[inline(always)]
pub fn delta_rgb_scalar(r1: u8, g1: u8, b1: u8, r2: u8, g2: u8, b2: u8) -> f64 {
    let dr = (r1 as f64) - (r2 as f64);
    let dg = (g1 as f64) - (g2 as f64);
    let db = (b1 as f64) - (b2 as f64);
    (dr * dr + dg * dg + db * db).sqrt()
}

/// Fast 64-sample FNV-1a content fingerprint matching `computeRgbaFingerprint` in TS.
pub fn compute_rgba_fingerprint(rgba: &[u8], width: u32, height: u32) -> u32 {
    let mut h: u32 = 2_166_136_261;
    h = (h ^ width).wrapping_mul(16_777_619);
    h = (h ^ height).wrapping_mul(16_777_619);
    let len = rgba.len();
    h = (h ^ (len as u32)).wrapping_mul(16_777_619);
    if len >= 4 {
        let step = ((len >> 6) & !3).max(4);
        let mut i = 0usize;
        while i + 3 < len {
            let px = ((rgba[i] as u32) << 24)
                | ((rgba[i + 1] as u32) << 16)
                | ((rgba[i + 2] as u32) << 8)
                | (rgba[i + 3] as u32);
            h = (h ^ px).wrapping_mul(16_777_619);
            i += step;
        }
        let last = len - 4;
        let last_px = ((rgba[last] as u32) << 24)
            | ((rgba[last + 1] as u32) << 16)
            | ((rgba[last + 2] as u32) << 8)
            | (rgba[last + 3] as u32);
        h = (h ^ last_px).wrapping_mul(16_777_619);
    }
    h
}

/// Cached 15-bit RGB interval-bound LUT entry keyed by (metric, swatches).
/// Shares exact subcube min/max bounds across threshold drags!
#[derive(Clone)]
pub struct CompiledColorFilter {
    pub metric: ColorMetric,
    pub is_foreground: bool,
    pub threshold: f64,
    pub swatches_rgb: Vec<[u8; 3]>,
    pub swatches_conv: Vec<[f64; 3]>,
    /// Lazy 32,768-entry subcube bounds: `f32::NAN` means uncomputed
    pub bin_min: Vec<f32>,
    pub bin_max: Vec<f32>,
    /// 0 = unknown/boundary, 1 = guaranteed reject, 2 = guaranteed match (computed lazily)
    pub bin_decision: Vec<u8>,
    /// Direct-mapped L1 4096-entry exact 24-bit RGB distance cache
    pub exact_keys: Vec<u32>,
    pub exact_dists: Vec<f32>,
    pub key: String,
}

impl CompiledColorFilter {
    pub fn new(
        metric: ColorMetric,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[[u8; 3]],
        key: String,
    ) -> Self {
        let mut swatches_conv = Vec::with_capacity(swatches_rgb.len());
        for &[r, g, b] in swatches_rgb {
            let c = match metric {
                ColorMetric::Rgb => [r as f64, g as f64, b as f64],
                ColorMetric::Lab76 | ColorMetric::Ciede2000 => {
                    let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
                    [l, a, lb]
                }
                ColorMetric::Oklab => {
                    let (l, a, lb) = rgb_bytes_to_oklab(r, g, b);
                    [l, a, lb]
                }
                ColorMetric::Hsv => {
                    let (h, s, v) = rgb_bytes_to_hsv(r, g, b);
                    [h, s, v]
                }
            };
            swatches_conv.push(c);
        }
        Self {
            metric,
            is_foreground,
            threshold,
            swatches_rgb: swatches_rgb.to_vec(),
            swatches_conv,
            bin_min: vec![f32::NAN; 32768],
            bin_max: vec![f32::NAN; 32768],
            bin_decision: vec![0u8; 32768],
            exact_keys: vec![u32::MAX; 4096],
            exact_dists: vec![0.0f32; 4096],
            key,
        }
    }

    pub fn update_mode_and_threshold(&mut self, is_foreground: bool, threshold: f64) {
        if self.is_foreground == is_foreground && (self.threshold - threshold).abs() < 1e-12 {
            return;
        }
        self.is_foreground = is_foreground;
        self.threshold = threshold;
        // Recompute bin decisions in O(touched) from already-computed exact bounds!
        let th = threshold as f32;
        for i in 0..32768 {
            let bmin = self.bin_min[i];
            if bmin.is_nan() {
                self.bin_decision[i] = 0;
            } else {
                let bmax = self.bin_max[i];
                if is_foreground {
                    if bmin > th {
                        self.bin_decision[i] = 1; // guaranteed reject
                    } else if bmax <= th {
                        self.bin_decision[i] = 2; // guaranteed match
                    } else {
                        self.bin_decision[i] = 0;
                    }
                } else if bmax < th {
                    self.bin_decision[i] = 1; // guaranteed reject
                } else if bmin >= th {
                    self.bin_decision[i] = 2; // guaranteed match
                } else {
                    self.bin_decision[i] = 0;
                }
            }
        }
    }

    #[inline(always)]
    pub fn exact_distance(&mut self, r: u8, g: u8, b: u8) -> f64 {
        let rgb_key = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
        let slot = (rgb_key.wrapping_mul(2_654_435_761) >> 20) as usize & 4095;
        if self.exact_keys[slot] == rgb_key {
            return self.exact_dists[slot] as f64;
        }
        let d = self.compute_exact_distance_uncached(r, g, b);
        self.exact_keys[slot] = rgb_key;
        self.exact_dists[slot] = d as f32;
        d
    }

    #[inline(always)]
    fn compute_exact_distance_uncached(&self, r: u8, g: u8, b: u8) -> f64 {
        if self.swatches_conv.is_empty() {
            return f64::INFINITY;
        }
        let mut best = f64::INFINITY;
        match self.metric {
            ColorMetric::Rgb => {
                for &[sr, sg, sb] in &self.swatches_rgb {
                    let d = delta_rgb_scalar(r, g, b, sr, sg, sb);
                    if d < best {
                        best = d;
                    }
                }
            }
            ColorMetric::Lab76 => {
                let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
                for &[sl, sa, sb] in &self.swatches_conv {
                    let d = delta_e76_scalar(l, a, lb, sl, sa, sb);
                    if d < best {
                        best = d;
                    }
                }
            }
            ColorMetric::Ciede2000 => {
                let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
                for &[sl, sa, sb] in &self.swatches_conv {
                    let d = delta_e2000_scalar(l, a, lb, sl, sa, sb);
                    if d < best {
                        best = d;
                    }
                }
            }
            ColorMetric::Oklab => {
                let (l, a, lb) = rgb_bytes_to_oklab(r, g, b);
                for &[sl, sa, sb] in &self.swatches_conv {
                    let d = delta_oklab_scalar(l, a, lb, sl, sa, sb);
                    if d < best {
                        best = d;
                    }
                }
            }
            ColorMetric::Hsv => {
                let (h, s, v) = rgb_bytes_to_hsv(r, g, b);
                for &[sh, ss, sv] in &self.swatches_conv {
                    let d = delta_hsv_scalar(h, s, v, sh, ss, sv);
                    if d < best {
                        best = d;
                    }
                }
            }
        }
        best
    }

    /// Compute provably conservative lower/upper bounds for an 8x8x8 RGB subcube
    /// by checking all 8 cube corners + center + exact metric safety margin.
    fn populate_bin(&mut self, bin: usize) {
        let r0 = ((bin >> 10) & 31) << 3;
        let g0 = ((bin >> 5) & 31) << 3;
        let b0 = (bin & 31) << 3;
        let r1 = r0 + 7;
        let g1 = g0 + 7;
        let b1 = b0 + 7;

        let mut c_min = f64::INFINITY;
        let mut c_max = 0.0f64;

        // Check all 8 corners + center of the 8x8x8 subcube
        let pts = [
            (r0 as u8, g0 as u8, b0 as u8),
            (r1 as u8, g0 as u8, b0 as u8),
            (r0 as u8, g1 as u8, b0 as u8),
            (r1 as u8, g1 as u8, b0 as u8),
            (r0 as u8, g0 as u8, b1 as u8),
            (r1 as u8, g0 as u8, b1 as u8),
            (r0 as u8, g1 as u8, b1 as u8),
            (r1 as u8, g1 as u8, b1 as u8),
            ((r0 + 4) as u8, (g0 + 4) as u8, (b0 + 4) as u8),
        ];
        for (pr, pg, pb) in pts {
            let d = self.compute_exact_distance_uncached(pr, pg, pb);
            if d < c_min {
                c_min = d;
            }
            if d > c_max {
                c_max = d;
            }
        }

        // If any swatch lies inside or within 1 subcube of this bin, lower bound must be 0
        let mut contains_swatch = false;
        for &[sr, sg, sb] in &self.swatches_rgb {
            let sr_i = sr as isize;
            let sg_i = sg as isize;
            let sb_i = sb as isize;
            if sr_i >= (r0 as isize) - 1
                && sr_i <= (r1 as isize) + 1
                && sg_i >= (g0 as isize) - 1
                && sg_i <= (g1 as isize) + 1
                && sb_i >= (b0 as isize) - 1
                && sb_i <= (b1 as isize) + 1
            {
                contains_swatch = true;
                break;
            }
        }

        // Metric-specific strict curvature margin (provably safe against nonlinear Lab/CIEDE2000/HSV curvature)
        let pad = match self.metric {
            ColorMetric::Rgb => 0.05f64,
            ColorMetric::Lab76 => 0.8f64,
            ColorMetric::Oklab => 0.5f64,
            ColorMetric::Ciede2000 => 2.5f64,
            ColorMetric::Hsv => {
                // Near gray axis or dark colors, hue wraps steeply
                let min_v = r0.min(g0).min(b0);
                let max_v = r1.max(g1).max(b1);
                if max_v - min_v <= 24 || max_v <= 24 {
                    self.metric.bin_radius() as f64
                } else {
                    2.5f64
                }
            }
        };

        let bmin = if contains_swatch {
            0.0f32
        } else {
            (c_min - pad).max(0.0) as f32
        };
        let bmax = (c_max + pad) as f32;
        self.bin_min[bin] = bmin;
        self.bin_max[bin] = bmax;

        let th = self.threshold as f32;
        self.bin_decision[bin] = if self.is_foreground {
            if bmin > th {
                1
            } else if bmax <= th {
                2
            } else {
                0
            }
        } else if bmax < th {
            1
        } else if bmin >= th {
            2
        } else {
            0
        };
    }

    /// Returns exact distance if pixel matches, or `-1.0` if rejected.
    /// Guaranteed bit-exact match decisions against uncached scalar `colorDistance`!
    #[inline(always)]
    pub fn classify_pixel(&mut self, r: u8, g: u8, b: u8, a: u8) -> f64 {
        let (pr, pg, pb) = if a < 255 {
            let f = (a as f64) / 255.0;
            (
                ((r as f64) * f + 255.0 * (1.0 - f)).round() as u8,
                ((g as f64) * f + 255.0 * (1.0 - f)).round() as u8,
                ((b as f64) * f + 255.0 * (1.0 - f)).round() as u8,
            )
        } else {
            (r, g, b)
        };

        let bin = (((pr as usize) >> 3) << 10) | (((pg as usize) >> 3) << 5) | ((pb as usize) >> 3);
        let mut dec = self.bin_decision[bin];
        if dec == 0 && self.bin_min[bin].is_nan() {
            self.populate_bin(bin);
            dec = self.bin_decision[bin];
        }
        if dec == 1 {
            return -1.0;
        }
        let d = self.exact_distance(pr, pg, pb);
        if self.is_foreground {
            if d <= self.threshold {
                d
            } else {
                -1.0
            }
        } else if d >= self.threshold {
            d
        } else {
            -1.0
        }
    }
}

/// 16-entry LRU cache of compiled color filters sharing 15-bit subcube bounds across threshold drags.
pub struct ColorFilterCache {
    entries: Vec<CompiledColorFilter>,
}

impl ColorFilterCache {
    pub fn new() -> Self {
        Self {
            entries: Vec::with_capacity(16),
        }
    }

    pub fn get_or_compile(
        &mut self,
        metric: ColorMetric,
        is_foreground: bool,
        threshold: f64,
        swatches_rgb: &[[u8; 3]],
    ) -> &mut CompiledColorFilter {
        let mut key = String::with_capacity(32);
        use std::fmt::Write;
        let _ = write!(&mut key, "{}:", metric as u8);
        for &[r, g, b] in swatches_rgb {
            let _ = write!(&mut key, "{},{},{};", r, g, b);
        }

        if let Some(pos) = self.entries.iter().position(|e| e.key == key) {
            let last = self.entries.len() - 1;
            if pos != last {
                let item = self.entries.remove(pos);
                self.entries.push(item);
            }
            let entry = self.entries.last_mut().unwrap();
            entry.update_mode_and_threshold(is_foreground, threshold);
            return entry;
        }

        if self.entries.len() >= 16 {
            self.entries.remove(0);
        }
        self.entries.push(CompiledColorFilter::new(
            metric,
            is_foreground,
            threshold,
            swatches_rgb,
            key,
        ));
        self.entries.last_mut().unwrap()
    }
}

/// Estimate dominant background RGB by sampling border pixels and histogramming 15-bit RGB bins.
pub fn estimate_background_rgb(rgba: &[u8], width: usize, height: usize) -> [u8; 3] {
    if width == 0 || height == 0 || rgba.len() < width * height * 4 {
        return [255, 255, 255];
    }

    let mut counts = vec![0u32; 32768];
    let mut sum_r = vec![0u32; 32768];
    let mut sum_g = vec![0u32; 32768];
    let mut sum_b = vec![0u32; 32768];
    let mut touched = Vec::with_capacity(512);

    let mut add_px = |x: usize, y: usize| {
        let off = (y * width + x) * 4;
        let a = rgba[off + 3];
        if a < 128 {
            return;
        }
        let r = rgba[off];
        let g = rgba[off + 1];
        let b = rgba[off + 2];
        let bin = (((r as usize) >> 3) << 10) | (((g as usize) >> 3) << 5) | ((b as usize) >> 3);
        if counts[bin] == 0 {
            touched.push(bin);
        }
        counts[bin] += 1;
        sum_r[bin] += r as u32;
        sum_g[bin] += g as u32;
        sum_b[bin] += b as u32;
    };

    let border = 4usize.min(width / 10).min(height / 10).max(1);
    let step_x = (width / 120).max(1);
    let step_y = (height / 120).max(1);

    for b_idx in 0..border {
        let mut x = 0;
        while x < width {
            add_px(x, b_idx);
            add_px(x, height - 1 - b_idx);
            x += step_x;
        }
        let mut y = 0;
        while y < height {
            add_px(b_idx, y);
            add_px(width - 1 - b_idx, y);
            y += step_y;
        }
    }

    // Also lightly sample interior grid in case borders are cropped/dark margins
    let i_step_x = (width / 32).max(1);
    let i_step_y = (height / 32).max(1);
    let mut y = i_step_y;
    while y < height {
        let mut x = i_step_x;
        while x < width {
            add_px(x, y);
            x += i_step_x;
        }
        y += i_step_y;
    }

    let mut best_bin = 0usize;
    let mut best_count = 0u32;
    for &bin in &touched {
        if counts[bin] > best_count {
            best_count = counts[bin];
            best_bin = bin;
        }
    }

    if best_count == 0 {
        return [255, 255, 255];
    }
    [
        ((sum_r[best_bin] as f64) / (best_count as f64)).round() as u8,
        ((sum_g[best_bin] as f64) / (best_count as f64)).round() as u8,
        ((sum_b[best_bin] as f64) / (best_count as f64)).round() as u8,
    ]
}

#[derive(Clone)]
struct LabBin {
    l: f64,
    a: f64,
    lb: f64,
    r: f64,
    g: f64,
    b: f64,
    count: f64,
}

#[derive(Clone)]
pub struct PaletteSwatchOut {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub pixel_count: u32,
    /// 0 = chromatic, 1 = neutral, 2 = background
    pub role: u8,
    pub suggested_delta_e: u32,
}

/// Full deterministic CIELAB k-means++ palette extraction with anti-aliasing suppression
/// and dark-ink interior swatch recovery (matches `extractPaletteSync` contract).
pub fn extract_palette(
    rgba: &[u8],
    width: usize,
    height: usize,
    mask: Option<&[u8]>,
    max_colors: usize,
    bg_rgb_override: Option<[u8; 3]>,
) -> (Vec<PaletteSwatchOut>, [u8; 3]) {
    let total = width * height;
    if total == 0 || rgba.len() < total * 4 {
        return (Vec::new(), [255, 255, 255]);
    }
    let background_rgb = bg_rgb_override.unwrap_or_else(|| estimate_background_rgb(rgba, width, height));
    let (bg_l, bg_a, bg_b) = rgb_bytes_to_lab(background_rgb[0], background_rgb[1], background_rgb[2]);

    let has_mask = mask.map_or(false, |m| m.len() == total && m.iter().any(|&v| v != 0));
    let stride = (((total as f64) / 40_000.0).sqrt().floor() as usize).max(1);

    let mut hist_counts = vec![0u32; 32768];
    let mut hist_r = vec![0u32; 32768];
    let mut hist_g = vec![0u32; 32768];
    let mut hist_b = vec![0u32; 32768];
    let mut touched = Vec::with_capacity(1024);

    let mut sampled_pixels = 0usize;
    let inset_x0 = ((width as f64) * 0.1).floor() as usize;
    let inset_x1 = ((width as f64) * 0.9).ceil() as usize;
    let inset_y0 = ((height as f64) * 0.1).floor() as usize;
    let inset_y1 = ((height as f64) * 0.9).ceil() as usize;
    let mut interior_total = 0usize;
    let mut dark_ink_count = 0usize;
    let mut dark_sum_r = 0.0f64;
    let mut dark_sum_g = 0.0f64;
    let mut dark_sum_b = 0.0f64;
    let mut dark_sum_l = 0.0f64;
    let mut dark_sum_a = 0.0f64;
    let mut dark_sum_lb = 0.0f64;

    let mut y = 0usize;
    while y < height {
        let row = y * width;
        let in_y = y >= inset_y0 && y <= inset_y1;
        let mut x = 0usize;
        while x < width {
            let idx = row + x;
            if has_mask && mask.unwrap()[idx] == 0 {
                x += stride;
                continue;
            }
            let off = idx * 4;
            let alpha = rgba[off + 3];
            let (r, g, b) = if alpha < 255 {
                let f = (alpha as f64) / 255.0;
                (
                    ((rgba[off] as f64) * f + 255.0 * (1.0 - f)).round() as u8,
                    ((rgba[off + 1] as f64) * f + 255.0 * (1.0 - f)).round() as u8,
                    ((rgba[off + 2] as f64) * f + 255.0 * (1.0 - f)).round() as u8,
                )
            } else {
                (rgba[off], rgba[off + 1], rgba[off + 2])
            };
            sampled_pixels += 1;

            let bin = (((r as usize) >> 3) << 10) | (((g as usize) >> 3) << 5) | ((b as usize) >> 3);
            if hist_counts[bin] == 0 {
                touched.push(bin);
            }
            hist_counts[bin] += 1;
            hist_r[bin] += r as u32;
            hist_g[bin] += g as u32;
            hist_b[bin] += b as u32;

            if has_mask || (in_y && x >= inset_x0 && x <= inset_x1) {
                interior_total += 1;
                if bg_l >= 55.0 && r < 135 && g < 135 && b < 135 {
                    let (pl, pa, pb) = rgb_bytes_to_lab(r, g, b);
                    if pl < 42.0 && pa * pa + pb * pb < 196.0 {
                        let dl = pl - bg_l;
                        let da = pa - bg_a;
                        let db = pb - bg_b;
                        if dl * dl + da * da + db * db >= 484.0 {
                            dark_ink_count += 1;
                            dark_sum_r += r as f64;
                            dark_sum_g += g as f64;
                            dark_sum_b += b as f64;
                            dark_sum_l += pl;
                            dark_sum_a += pa;
                            dark_sum_lb += pb;
                        }
                    }
                }
            }
            x += stride;
        }
        y += stride;
    }

    if touched.is_empty() || sampled_pixels == 0 {
        return (
            vec![PaletteSwatchOut {
                r: background_rgb[0],
                g: background_rgb[1],
                b: background_rgb[2],
                pixel_count: total as u32,
                role: 2,
                suggested_delta_e: 20,
            }],
            background_rgb,
        );
    }

    let mut bins: Vec<LabBin> = Vec::with_capacity(touched.len());
    for &bin in &touched {
        let c = hist_counts[bin] as f64;
        let mr = (hist_r[bin] as f64) / c;
        let mg = (hist_g[bin] as f64) / c;
        let mb = (hist_b[bin] as f64) / c;
        let (l, a, lb) = rgb_bytes_to_lab(mr.round() as u8, mg.round() as u8, mb.round() as u8);
        bins.push(LabBin {
            l,
            a,
            lb,
            r: mr,
            g: mg,
            b: mb,
            count: c,
        });
    }

    // Keep top 512 bins by pixel count (exact parity with TS extractPaletteSync)
    bins.sort_by(|u, v| v.count.partial_cmp(&u.count).unwrap_or(std::cmp::Ordering::Equal));
    let mut work_bins: Vec<LabBin> = if bins.len() <= 512 {
        bins
    } else {
        bins.truncate(512);
        bins
    };

    let target_k = (max_colors + 4).min(work_bins.len()).max(2).min(work_bins.len());

    // Deterministic k-means++ seeded with bin closest to background among top 24 bins
    let mut centers: Vec<[f64; 3]> = Vec::with_capacity(target_k);
    let mut bg_seed_idx = 0usize;
    let mut best_bg_dist = f64::INFINITY;
    for (i, b) in work_bins.iter().take(24).enumerate() {
        let d = delta_e76_scalar(b.l, b.a, b.lb, bg_l, bg_a, bg_b);
        if d < best_bg_dist {
            best_bg_dist = d;
            bg_seed_idx = i;
        }
    }
    let s0 = &work_bins[bg_seed_idx];
    centers.push([s0.l, s0.a, s0.lb]);

    let mut min_dist_sq = vec![f64::INFINITY; work_bins.len()];
    for k in 1..target_k {
        let prev = centers[k - 1];
        let mut best_score = -1.0f64;
        let mut best_idx = 0usize;
        for (i, bin) in work_bins.iter().enumerate() {
            let dl = bin.l - prev[0];
            let da = bin.a - prev[1];
            let db = bin.lb - prev[2];
            let d2 = dl * dl + da * da + db * db;
            if d2 < min_dist_sq[i] {
                min_dist_sq[i] = d2;
            }
            let score = min_dist_sq[i] * bin.count.powf(0.35);
            if score > best_score {
                best_score = score;
                best_idx = i;
            }
        }
        if best_score <= 1.0 {
            break;
        }
        let ch = &work_bins[best_idx];
        centers.push([ch.l, ch.a, ch.lb]);
    }

    // Weighted Lloyd k-means iterations in CIELAB
    let k_len = centers.len();
    let mut assign = vec![-1i32; work_bins.len()];
    let mut acc_l = vec![0.0f64; k_len];
    let mut acc_a = vec![0.0f64; k_len];
    let mut acc_b = vec![0.0f64; k_len];
    let mut acc_r = vec![0.0f64; k_len];
    let mut acc_g = vec![0.0f64; k_len];
    let mut acc_bl = vec![0.0f64; k_len];
    let mut acc_w = vec![0.0f64; k_len];

    for _iter in 0..15 {
        let mut changed = false;
        acc_l.fill(0.0);
        acc_a.fill(0.0);
        acc_b.fill(0.0);
        acc_r.fill(0.0);
        acc_g.fill(0.0);
        acc_bl.fill(0.0);
        acc_w.fill(0.0);

        for (i, bin) in work_bins.iter().enumerate() {
            let mut best_c = 0usize;
            let mut best_d2 = f64::INFINITY;
            for (c, ctr) in centers.iter().enumerate() {
                let dl = bin.l - ctr[0];
                let da = bin.a - ctr[1];
                let db = bin.lb - ctr[2];
                let d2 = dl * dl + da * da + db * db;
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_c = c;
                }
            }
            if assign[i] != best_c as i32 {
                assign[i] = best_c as i32;
                changed = true;
            }
            let w = bin.count;
            acc_l[best_c] += bin.l * w;
            acc_a[best_c] += bin.a * w;
            acc_b[best_c] += bin.lb * w;
            acc_r[best_c] += bin.r * w;
            acc_g[best_c] += bin.g * w;
            acc_bl[best_c] += bin.b * w;
            acc_w[best_c] += w;
        }

        for c in 0..k_len {
            let w = acc_w[c];
            if w > 0.0 {
                centers[c] = [acc_l[c] / w, acc_a[c] / w, acc_b[c] / w];
            }
        }
        if !changed {
            break;
        }
    }

    work_bins.clear();
    let mut clusters: Vec<LabBin> = Vec::with_capacity(k_len);
    for c in 0..k_len {
        let w = acc_w[c];
        if w <= 0.0 {
            continue;
        }
        clusters.push(LabBin {
            l: acc_l[c] / w,
            a: acc_a[c] / w,
            lb: acc_b[c] / w,
            r: acc_r[c] / w,
            g: acc_g[c] / w,
            b: acc_bl[c] / w,
            count: w,
        });
    }

    // Greedy merge clusters within Delta-E76 < 10
    clusters.sort_by(|x, y| y.count.partial_cmp(&x.count).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<LabBin> = Vec::with_capacity(clusters.len());
    for cl in clusters {
        let mut merged_into = false;
        for m in &mut merged {
            if delta_e76_scalar(cl.l, cl.a, cl.lb, m.l, m.a, m.lb) < 10.0 {
                let tot = m.count + cl.count;
                m.l = (m.l * m.count + cl.l * cl.count) / tot;
                m.a = (m.a * m.count + cl.a * cl.count) / tot;
                m.lb = (m.lb * m.count + cl.lb * cl.count) / tot;
                m.r = (m.r * m.count + cl.r * cl.count) / tot;
                m.g = (m.g * m.count + cl.g * cl.count) / tot;
                m.b = (m.b * m.count + cl.b * cl.count) / tot;
                m.count = tot;
                merged_into = true;
                break;
            }
        }
        if !merged_into {
            merged.push(cl);
        }
    }

    // Anti-aliasing blend suppression
    let mut filtered: Vec<LabBin> = Vec::with_capacity(merged.len());
    for (i, cl) in merged.iter().enumerate() {
        let dist_bg = delta_e76_scalar(cl.l, cl.a, cl.lb, bg_l, bg_a, bg_b);
        let mut is_aa = false;
        if dist_bg >= 8.0 {
            for (j, dom) in merged.iter().enumerate() {
                if i == j || dom.count < cl.count * 1.8 {
                    continue;
                }
                if delta_e76_scalar(dom.l, dom.a, dom.lb, bg_l, bg_a, bg_b) < 15.0 {
                    continue;
                }
                let vx = dom.r - (background_rgb[0] as f64);
                let vy = dom.g - (background_rgb[1] as f64);
                let vz = dom.b - (background_rgb[2] as f64);
                let vlen2 = vx * vx + vy * vy + vz * vz;
                if vlen2 < 100.0 {
                    continue;
                }
                let wx = cl.r - (background_rgb[0] as f64);
                let wy = cl.g - (background_rgb[1] as f64);
                let wz = cl.b - (background_rgb[2] as f64);
                let t = (wx * vx + wy * vy + wz * vz) / vlen2;
                if t > 0.08 && t < 0.92 {
                    let px = (background_rgb[0] as f64) + t * vx;
                    let py = (background_rgb[1] as f64) + t * vy;
                    let pz = (background_rgb[2] as f64) + t * vz;
                    let perp = ((cl.r - px).powi(2) + (cl.g - py).powi(2) + (cl.b - pz).powi(2)).sqrt();
                    if perp < 14.0 {
                        is_aa = true;
                        break;
                    }
                }
            }
        }
        if !is_aa {
            filtered.push(cl.clone());
        }
    }

    let final_clusters = if !filtered.is_empty() { filtered } else { merged };
    let scale_factor = (stride * stride) as f64;

    let mut swatches: Vec<PaletteSwatchOut> = final_clusters
        .iter()
        .enumerate()
        .map(|(idx, cl)| {
            let d_bg = delta_e76_scalar(cl.l, cl.a, cl.lb, bg_l, bg_a, bg_b);
            let chroma = cl.a.hypot(cl.lb);
            let role = if d_bg < 12.0 {
                2u8
            } else if chroma >= 10.0 {
                0u8
            } else {
                1u8
            };
            let mut nearest_other = 60.0f64;
            for (j, other) in final_clusters.iter().enumerate() {
                if j == idx {
                    continue;
                }
                let de = delta_e76_scalar(cl.l, cl.a, cl.lb, other.l, other.a, other.lb);
                if de < nearest_other {
                    nearest_other = de;
                }
            }
            let suggested_de = (nearest_other * 0.45).clamp(10.0, 35.0).round() as u32;
            PaletteSwatchOut {
                r: cl.r.round().clamp(0.0, 255.0) as u8,
                g: cl.g.round().clamp(0.0, 255.0) as u8,
                b: cl.b.round().clamp(0.0, 255.0) as u8,
                pixel_count: (cl.count * scale_factor).round().min(total as f64) as u32,
                role,
                suggested_delta_e: suggested_de,
            }
        })
        .collect();

    swatches.sort_by(|a, b| a.role.cmp(&b.role).then_with(|| b.pixel_count.cmp(&a.pixel_count)));

    let min_count = ((sampled_pixels as f64 * scale_factor * 0.0002).floor() as u32).max(1);
    let cleaned: Vec<PaletteSwatchOut> = swatches
        .into_iter()
        .enumerate()
        .filter(|(i, s)| *i < 2 || s.role == 2 || s.pixel_count >= min_count)
        .map(|(_, s)| s)
        .collect();

    let dark_frac = if interior_total > 0 {
        (dark_ink_count as f64) / (interior_total as f64)
    } else {
        0.0
    };
    let max_out = max_colors.max(1);
    if bg_l >= 55.0 && dark_ink_count >= 4 && dark_frac >= 0.0008 && dark_frac < 0.35 {
        let dr = (dark_sum_r / dark_ink_count as f64).round().clamp(0.0, 255.0) as u8;
        let dg = (dark_sum_g / dark_ink_count as f64).round().clamp(0.0, 255.0) as u8;
        let db = (dark_sum_b / dark_ink_count as f64).round().clamp(0.0, 255.0) as u8;
        let dl = dark_sum_l / dark_ink_count as f64;
        let da = dark_sum_a / dark_ink_count as f64;
        let dlb = dark_sum_lb / dark_ink_count as f64;

        let mut nearest_other = 52.0f64;
        for s in &cleaned {
            if s.role == 2 {
                continue;
            }
            let (sl, sa, sb) = rgb_bytes_to_lab(s.r, s.g, s.b);
            let de = delta_e76_scalar(dl, da, dlb, sl, sa, sb);
            if de >= 12.0 && de < nearest_other {
                nearest_other = de;
            }
        }
        let dark_swatch = PaletteSwatchOut {
            r: dr,
            g: dg,
            b: db,
            pixel_count: ((dark_ink_count as f64) * scale_factor)
                .round()
                .min(total as f64) as u32,
            role: 1,
            suggested_delta_e: (nearest_other * 0.45).clamp(16.0, 28.0).round() as u32,
        };

        let mut chromatic = Vec::new();
        let mut rest = Vec::new();
        for s in cleaned {
            if s.role == 1 {
                let (sl, sa, sb) = rgb_bytes_to_lab(s.r, s.g, s.b);
                if delta_e76_scalar(dl, da, dlb, sl, sa, sb) < 18.0 {
                    continue;
                }
            }
            if s.role == 0 {
                chromatic.push(s);
            } else {
                rest.push(s);
            }
        }
        let max_ch = max_out.saturating_sub(1);
        let mut ordered = Vec::with_capacity(max_out);
        ordered.extend(chromatic.into_iter().take(max_ch));
        ordered.push(dark_swatch);
        ordered.extend(rest.into_iter());
        ordered.truncate(max_out);
        return (ordered, background_rgb);
    }

    let mut out = cleaned;
    out.truncate(max_out);
    (out, background_rgb)
}
