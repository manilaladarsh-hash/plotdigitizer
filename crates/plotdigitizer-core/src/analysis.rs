//! Scientific Numerical Analysis Engine:
//! - Partial-pivoting Gaussian elimination & Gauss-Jordan matrix inversion
//! - Multi-start Levenberg-Marquardt nonlinear least-squares solver (weighted 1/sigma^2 + covariance)
//! - Savitzky-Golay smoothing & derivatives, PCHIP cubic spline interpolation,
//!   numerical integration, peak/FWHM finder, and 3x3-chord MAD outlier detector.

pub fn solve_linear(a: &[f64], b: &[f64], n: usize) -> Option<Vec<f64>> {
    if n == 0 || a.len() < n * n || b.len() < n {
        return None;
    }
    let cols = n + 1;
    let mut m = vec![0.0f64; n * cols];
    for r in 0..n {
        for c in 0..n {
            m[r * cols + c] = a[r * n + c];
        }
        m[r * cols + n] = b[r];
    }

    for col in 0..n {
        let mut piv_row = col;
        let mut max_abs = m[col * cols + col].abs();
        for r in (col + 1)..n {
            let v = m[r * cols + col].abs();
            if v > max_abs {
                max_abs = v;
                piv_row = r;
            }
        }
        if !max_abs.is_finite() || max_abs < 1e-18 {
            return None;
        }
        if piv_row != col {
            for c in col..cols {
                m.swap(col * cols + c, piv_row * cols + c);
            }
        }
        let piv = m[col * cols + col];
        for r in (col + 1)..n {
            let f = m[r * cols + col] / piv;
            for c in col..cols {
                m[r * cols + c] -= f * m[col * cols + c];
            }
        }
    }

    let mut x = vec![0.0f64; n];
    for r in (0..n).rev() {
        let mut s = m[r * cols + n];
        for c in (r + 1)..n {
            s -= m[r * cols + c] * x[c];
        }
        let val = s / m[r * cols + r];
        if !val.is_finite() {
            return None;
        }
        x[r] = val;
    }
    Some(x)
}

pub fn invert_matrix(a: &[f64], n: usize) -> Option<Vec<f64>> {
    if n == 0 || a.len() < n * n {
        return None;
    }
    let cols = 2 * n;
    let mut aug = vec![0.0f64; n * cols];
    for r in 0..n {
        for c in 0..n {
            aug[r * cols + c] = a[r * n + c];
        }
        aug[r * cols + n + r] = 1.0;
    }

    for col in 0..n {
        let mut piv_row = col;
        let mut max_abs = aug[col * cols + col].abs();
        for r in (col + 1)..n {
            let v = aug[r * cols + col].abs();
            if v > max_abs {
                max_abs = v;
                piv_row = r;
            }
        }
        if !max_abs.is_finite() || max_abs < 1e-18 {
            return None;
        }
        if piv_row != col {
            for c in 0..cols {
                aug.swap(col * cols + c, piv_row * cols + c);
            }
        }
        let piv = aug[col * cols + col];
        for c in 0..cols {
            aug[col * cols + c] /= piv;
        }
        for r in 0..n {
            if r == col {
                continue;
            }
            let f = aug[r * cols + col];
            if f != 0.0 {
                for c in 0..cols {
                    aug[r * cols + c] -= f * aug[col * cols + c];
                }
            }
        }
    }

    let mut out = vec![0.0f64; n * n];
    for r in 0..n {
        for c in 0..n {
            let v = aug[r * cols + n + c];
            if !v.is_finite() {
                return None;
            }
            out[r * n + c] = v;
        }
    }
    Some(out)
}

/// Evaluate built-in physics curve models by numeric model ID:
/// 0: exponential `a * exp(b * x) + c`
/// 1: stretched-exp (KWW) `a * exp(-((max(0, x-x0)/tau)^beta)) + c` (here `a * exp(-(x/tau)^beta) + c`)
/// 2: double-exp `a1 * exp(-x/tau1) + a2 * exp(-x/tau2) + c`
/// 3: power `a * x^b + c`
/// 4: gaussian `a * exp(-0.5 * ((x - mu)/sigma)^2) + c`
/// 5: lorentzian `a / (1 + ((x - x0)/gamma)^2) + c`
/// 6: pseudo-voigt `a * (eta / (1 + ((x-x0)/g)^2) + (1 - eta) * exp(-ln2 * ((x-x0)/g)^2)) + c`
/// 7: logistic `L / (1 + exp(-k * (x - x0))) + c`
/// 8: hill `y0 + (ymax - y0) * x^n / (k^n + x^n)`
/// 9: sine `a * sin(omega * x + phi) + c`
/// 10: damped-cosine `a * exp(-x / tau) * cos(omega * x + phi) + c`
#[inline]
pub fn eval_physics_model(model_id: u32, x: f64, p: &[f64]) -> f64 {
    match model_id {
        0 => p[0] * (p[1] * x).clamp(-500.0, 500.0).exp() + p[2],
        1 => {
            let tau = p[1].abs().max(1e-12);
            let beta = p[2].clamp(0.05, 5.0);
            let ratio = (x.max(0.0) / tau).powf(beta).min(500.0);
            p[0] * (-ratio).exp() + p[3]
        }
        2 => {
            let t1 = p[1].abs().max(1e-12);
            let t2 = p[3].abs().max(1e-12);
            p[0] * (-x / t1).clamp(-500.0, 500.0).exp()
                + p[2] * (-x / t2).clamp(-500.0, 500.0).exp()
                + p[4]
        }
        3 => p[0] * x.max(1e-12).powf(p[1]) + p[2],
        4 => {
            let sig = p[2].abs().max(1e-12);
            let u = (x - p[1]) / sig;
            p[0] * (-0.5 * u * u).exp() + p[3]
        }
        5 => {
            let g = p[2].abs().max(1e-12);
            let u = (x - p[1]) / g;
            p[0] / (1.0 + u * u) + p[3]
        }
        6 => {
            let g = p[2].abs().max(1e-12);
            let eta = p[3].clamp(0.0, 1.0);
            let u = (x - p[1]) / g;
            let u2 = u * u;
            let lor = 1.0 / (1.0 + u2);
            let gau = (-std::f64::consts::LN_2 * u2).exp();
            p[0] * (eta * lor + (1.0 - eta) * gau) + p[4]
        }
        7 => p[0] / (1.0 + (-p[1] * (x - p[2])).clamp(-500.0, 500.0).exp()) + p[3],
        8 => {
            let xn = x.max(1e-12).powf(p[3].clamp(0.1, 20.0));
            let kn = p[2].abs().max(1e-12).powf(p[3].clamp(0.1, 20.0));
            p[0] + (p[1] - p[0]) * xn / (kn + xn)
        }
        9 => p[0] * (p[1] * x + p[2]).sin() + p[3],
        10 => {
            let tau = p[1].abs().max(1e-12);
            p[0] * (-x / tau).clamp(-500.0, 500.0).exp() * (p[2] * x + p[3]).cos() + p[4]
        }
        _ => f64::NAN,
    }
}

/// Weighted Levenberg-Marquardt nonlinear least-squares solver in compiled Rust.
/// Takes `xs`, `ys`, `ws` (1/sigma^2 weights), `model_id`, and `init_params` (multiple flat
/// starts concatenated, each of length `m`).
/// Returns `[best_params (m), covariance_matrix (m*m), weighted_sse]`.
pub fn fit_nonlinear_lm(
    xs: &[f64],
    ys: &[f64],
    ws: &[f64],
    model_id: u32,
    init_starts: &[f64],
    num_params: usize,
    max_iter: usize,
) -> Vec<f64> {
    let n = xs.len().min(ys.len()).min(ws.len());
    let m = num_params;
    if n < m || m == 0 || init_starts.len() < m {
        return Vec::new();
    }
    let num_starts = init_starts.len() / m;

    let mut best_p = vec![0.0f64; m];
    let mut best_sse = f64::INFINITY;
    let mut jtj = vec![0.0f64; m * m];
    let mut jtr = vec![0.0f64; m];
    let mut j_row = vec![0.0f64; m];
    let mut cand = vec![0.0f64; m];
    let mut p_plus = vec![0.0f64; m];
    let mut p_minus = vec![0.0f64; m];

    for s_idx in 0..num_starts {
        let mut p = init_starts[s_idx * m..(s_idx + 1) * m].to_vec();
        let mut sse = 0.0f64;
        for i in 0..n {
            let r = ys[i] - eval_physics_model(model_id, xs[i], &p);
            sse += ws[i] * r * r;
        }
        if !sse.is_finite() {
            continue;
        }

        let mut lambda = 1e-3f64;
        for _iter in 0..max_iter {
            jtj.fill(0.0);
            jtr.fill(0.0);

            for i in 0..n {
                let x = xs[i];
                let w = ws[i];
                let fx = eval_physics_model(model_id, x, &p);
                let resid = ys[i] - fx;
                if !resid.is_finite() {
                    continue;
                }
                for j in 0..m {
                    let eps = (1e-6 * p[j].abs()).max(1e-7);
                    p_plus.copy_from_slice(&p);
                    p_minus.copy_from_slice(&p);
                    p_plus[j] += eps;
                    p_minus[j] -= eps;
                    let fp = eval_physics_model(model_id, x, &p_plus);
                    let fm = eval_physics_model(model_id, x, &p_minus);
                    let d = (fp - fm) / (2.0 * eps);
                    j_row[j] = if d.is_finite() { d } else { 0.0 };
                }
                for a in 0..m {
                    let ja_w = j_row[a] * w;
                    jtr[a] += ja_w * resid;
                    for b in a..m {
                        let v = ja_w * j_row[b];
                        jtj[a * m + b] += v;
                        if a != b {
                            jtj[b * m + a] += v;
                        }
                    }
                }
            }

            let mut damped = jtj.clone();
            for a in 0..m {
                let diag = damped[a * m + a].max(1e-6);
                damped[a * m + a] += lambda * diag;
            }

            if let Some(dp) = solve_linear(&damped, &jtr, m) {
                let mut step_sq = 0.0;
                for j in 0..m {
                    cand[j] = p[j] + dp[j];
                    step_sq += dp[j] * dp[j];
                }
                let mut next_sse = 0.0f64;
                for i in 0..n {
                    let r = ys[i] - eval_physics_model(model_id, xs[i], &cand);
                    next_sse += ws[i] * r * r;
                }
                if next_sse.is_finite() && next_sse < sse {
                    p.copy_from_slice(&cand);
                    let rel_improv = (sse - next_sse) / sse.max(1e-18);
                    sse = next_sse;
                    lambda = (lambda * 0.3).max(1e-10);
                    if rel_improv < 1e-12 && step_sq.sqrt() < 1e-10 {
                        break;
                    }
                } else {
                    lambda = (lambda * 5.0).min(1e10);
                    if lambda >= 1e10 {
                        break;
                    }
                }
            } else {
                lambda = (lambda * 10.0).min(1e10);
                if lambda >= 1e10 {
                    break;
                }
            }
        }

        if sse < best_sse {
            best_sse = sse;
            best_p.copy_from_slice(&p);
        }
    }

    if !best_sse.is_finite() {
        return Vec::new();
    }

    // Final Jacobian & covariance matrix at best_p
    jtj.fill(0.0);
    for i in 0..n {
        let x = xs[i];
        let w = ws[i];
        for j in 0..m {
            let eps = (1e-6 * best_p[j].abs()).max(1e-7);
            p_plus.copy_from_slice(&best_p);
            p_minus.copy_from_slice(&best_p);
            p_plus[j] += eps;
            p_minus[j] -= eps;
            let d = (eval_physics_model(model_id, x, &p_plus)
                - eval_physics_model(model_id, x, &p_minus))
                / (2.0 * eps);
            j_row[j] = if d.is_finite() { d } else { 0.0 };
        }
        for a in 0..m {
            let ja_w = j_row[a] * w;
            for b in a..m {
                let v = ja_w * j_row[b];
                jtj[a * m + b] += v;
                if a != b {
                    jtj[b * m + a] += v;
                }
            }
        }
    }
    let dof = (n.saturating_sub(m)).max(1) as f64;
    let s2 = best_sse / dof;
    let cov = invert_matrix(&jtj, m)
        .map(|inv| inv.into_iter().map(|v| v * s2).collect::<Vec<f64>>())
        .unwrap_or_else(|| vec![f64::NAN; m * m]);

    let mut out = Vec::with_capacity(m + m * m + 1);
    out.extend_from_slice(&best_p);
    out.extend_from_slice(&cov);
    out.push(best_sse);
    out
}

/// Non-uniform Savitzky-Golay polynomial smoothing (degree `poly_order`, odd `window`).
pub fn savgol_smooth(xs: &[f64], ys: &[f64], window: usize, poly_order: usize) -> Vec<f64> {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return Vec::new();
    }
    let w = (window | 1).clamp(3, n | 1).min(n);
    if w < 3 || n < 3 {
        return ys[..n].to_vec();
    }
    let deg = poly_order.min(w - 1).min(5);
    let m = deg + 1;
    let half = w / 2;
    let mut out = vec![0.0f64; n];

    for i in 0..n {
        let mut lo = i.saturating_sub(half);
        let mut hi = lo + w;
        if hi > n {
            hi = n;
            lo = hi.saturating_sub(w);
        }
        let x0 = xs[i];
        let mut scale = 0.0f64;
        for k in lo..hi {
            scale = scale.max((xs[k] - x0).abs());
        }
        if scale < 1e-12 {
            out[i] = ys[i];
            continue;
        }
        let mut ata = vec![0.0f64; m * m];
        let mut atb = vec![0.0f64; m];
        for k in lo..hi {
            let u = (xs[k] - x0) / scale;
            let mut pow = [1.0f64; 6];
            for p in 1..m {
                pow[p] = pow[p - 1] * u;
            }
            for r in 0..m {
                atb[r] += pow[r] * ys[k];
                for c in r..m {
                    ata[r * m + c] += pow[r] * pow[c];
                    if r != c {
                        ata[c * m + r] += pow[r] * pow[c];
                    }
                }
            }
        }
        if let Some(coeffs) = solve_linear(&ata, &atb, m) {
            out[i] = coeffs[0];
        } else {
            out[i] = ys[i];
        }
    }
    out
}

/// Monotone Fritsch-Carlson PCHIP cubic spline interpolation evaluated at `queries`.
pub fn pchip_eval(xs: &[f64], ys: &[f64], queries: &[f64]) -> Vec<f64> {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![ys[0]; queries.len()];
    }
    let mut h = vec![0.0f64; n - 1];
    let mut delta = vec![0.0f64; n - 1];
    for i in 0..(n - 1) {
        h[i] = (xs[i + 1] - xs[i]).max(1e-12);
        delta[i] = (ys[i + 1] - ys[i]) / h[i];
    }

    let mut d = vec![0.0f64; n];
    if n == 2 {
        d[0] = delta[0];
        d[1] = delta[0];
    } else {
        for i in 1..(n - 1) {
            if delta[i - 1] * delta[i] > 0.0 {
                let w1 = 2.0 * h[i] + h[i - 1];
                let w2 = h[i] + 2.0 * h[i - 1];
                d[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
            }
        }
        let mut d0 = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1]);
        if d0 * delta[0] <= 0.0 {
            d0 = 0.0;
        } else if delta[0] * delta[1] < 0.0 && d0.abs() > 3.0 * delta[0].abs() {
            d0 = 3.0 * delta[0];
        }
        d[0] = d0;

        let m = n - 2;
        let mut dn =
            ((2.0 * h[m] + h[m - 1]) * delta[m] - h[m] * delta[m - 1]) / (h[m] + h[m - 1]);
        if dn * delta[m] <= 0.0 {
            dn = 0.0;
        } else if delta[m] * delta[m - 1] < 0.0 && dn.abs() > 3.0 * delta[m].abs() {
            dn = 3.0 * delta[m];
        }
        d[n - 1] = dn;
    }

    let mut out = Vec::with_capacity(queries.len());
    for &qx in queries {
        let idx = if qx <= xs[0] {
            0
        } else if qx >= xs[n - 1] {
            n - 2
        } else {
            let mut lo = 0usize;
            let mut hi = n - 2;
            while lo < hi {
                let mid = (lo + hi + 1) >> 1;
                if xs[mid] <= qx {
                    lo = mid;
                } else {
                    hi = mid - 1;
                }
            }
            lo
        };
        let hi_len = h[idx];
        let t = (qx - xs[idx]) / hi_len;
        let t2 = t * t;
        let t3 = t2 * t;
        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        out.push(h00 * ys[idx] + h10 * hi_len * d[idx] + h01 * ys[idx + 1] + h11 * hi_len * d[idx + 1]);
    }
    out
}

/// 3x3-chord local-median MAD outlier detector (robust against single-point neighbor pollution).
/// Returns 1 byte per point (`1` = outlier, `0` = inlier).
pub fn detect_outliers_mad(xs: &[f64], ys: &[f64], z_threshold: f64) -> Vec<u8> {
    let n = xs.len().min(ys.len());
    let mut flags = vec![0u8; n];
    if n < 5 {
        return flags;
    }
    let mut resids = vec![0.0f64; n];
    let mut chords = Vec::with_capacity(12);

    for i in 0..n {
        chords.clear();
        let left_lo = i.saturating_sub(3);
        let right_hi = (i + 3).min(n - 1);
        for l in left_lo..i {
            for r in (i + 1)..=right_hi {
                let dx = xs[r] - xs[l];
                if dx.abs() > 1e-12 {
                    let t = (xs[i] - xs[l]) / dx;
                    chords.push(ys[l] + t * (ys[r] - ys[l]));
                }
            }
        }
        if chords.is_empty() {
            resids[i] = 0.0;
        } else {
            chords.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let med = chords[chords.len() / 2];
            resids[i] = (ys[i] - med).abs();
        }
    }

    let mut y_min = f64::INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    for &y in &ys[..n] {
        if y < y_min {
            y_min = y;
        }
        if y > y_max {
            y_max = y;
        }
    }
    let y_span = y_max - y_min;
    if y_span <= 1e-12 {
        return flags;
    }
    let abs_floor = 0.04 * y_span;

    let mut sorted = resids.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let med_r = sorted[n / 2];
    let mut abs_dev: Vec<f64> = resids.iter().map(|&r| (r - med_r).abs()).collect();
    abs_dev.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mad = (abs_dev[n / 2] * 1.4826).max(1e-9);
    let cutoff = abs_floor.max(med_r + z_threshold * mad);

    for i in 0..n {
        if resids[i] > cutoff {
            flags[i] = 1;
        }
    }
    flags
}
