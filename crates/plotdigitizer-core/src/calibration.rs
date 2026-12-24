//! 8-DOF Planar Homography Calibration Engine:
//! - Row/column-equilibrated exact 3x3 adjugate inverse (scale-invariant across 1e-9..1e12)
//! - Scale-adaptive Hartley isotropic/anisotropic normalization
//! - Normalized Direct Linear Transform (DLT)
//! - Jacobi symmetric eigendecomposition on A^T A (9x9)
//! - Analytical-Jacobian damped Levenberg-Marquardt symmetric reprojection refinement

#[inline]
pub fn multiply_3x3(a: &[f64; 9], b: &[f64; 9]) -> [f64; 9] {
    [
        a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
        a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
        a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
        a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
        a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
        a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
        a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
        a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
        a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
    ]
}

/// Row- and column-equilibrated exact 3x3 adjugate inverse.
pub fn invert_3x3(m: &[f64; 9]) -> Option<[f64; 9]> {
    for &v in m {
        if !v.is_finite() {
            return None;
        }
    }
    let r0 = m[0].abs().max(m[1].abs()).max(m[2].abs());
    let r1 = m[3].abs().max(m[4].abs()).max(m[5].abs());
    let r2 = m[6].abs().max(m[7].abs()).max(m[8].abs());
    if r0 == 0.0 || r1 == 0.0 || r2 == 0.0 {
        return None;
    }

    let s00 = m[0] / r0;
    let s01 = m[1] / r0;
    let s02 = m[2] / r0;
    let s10 = m[3] / r1;
    let s11 = m[4] / r1;
    let s12 = m[5] / r1;
    let s20 = m[6] / r2;
    let s21 = m[7] / r2;
    let s22 = m[8] / r2;

    let c0 = s00.abs().max(s10.abs()).max(s20.abs());
    let c1 = s01.abs().max(s11.abs()).max(s21.abs());
    let c2 = s02.abs().max(s12.abs()).max(s22.abs());
    if c0 == 0.0 || c1 == 0.0 || c2 == 0.0 {
        return None;
    }

    let m0 = s00 / c0;
    let m1 = s01 / c1;
    let m2 = s02 / c2;
    let m3 = s10 / c0;
    let m4 = s11 / c1;
    let m5 = s12 / c2;
    let m6 = s20 / c0;
    let m7 = s21 / c1;
    let m8 = s22 / c2;

    let cof00 = m4 * m8 - m5 * m7;
    let cof01 = -(m3 * m8 - m5 * m6);
    let cof02 = m3 * m7 - m4 * m6;
    let cof10 = -(m1 * m8 - m2 * m7);
    let cof11 = m0 * m8 - m2 * m6;
    let cof12 = -(m0 * m7 - m1 * m6);
    let cof20 = m1 * m5 - m2 * m4;
    let cof21 = -(m0 * m5 - m2 * m3);
    let cof22 = m0 * m4 - m1 * m3;

    let det = m0 * cof00 + m1 * cof01 + m2 * cof02;
    if !det.is_finite() || det.abs() < 1e-15 {
        return None;
    }
    let inv_det = 1.0 / det;
    let out = [
        (cof00 * inv_det) / (c0 * r0),
        (cof10 * inv_det) / (c0 * r1),
        (cof20 * inv_det) / (c0 * r2),
        (cof01 * inv_det) / (c1 * r0),
        (cof11 * inv_det) / (c1 * r1),
        (cof21 * inv_det) / (c1 * r2),
        (cof02 * inv_det) / (c2 * r0),
        (cof12 * inv_det) / (c2 * r1),
        (cof22 * inv_det) / (c2 * r2),
    ];
    for &v in &out {
        if !v.is_finite() {
            return None;
        }
    }
    Some(out)
}

#[inline(always)]
pub fn apply_homography(h: &[f64; 9], x: f64, y: f64) -> Option<(f64, f64)> {
    let w = h[6] * x + h[7] * y + h[8];
    if !w.is_finite() || w.abs() < 1e-15 {
        return None;
    }
    let ox = (h[0] * x + h[1] * y + h[2]) / w;
    let oy = (h[3] * x + h[4] * y + h[5]) / w;
    if ox.is_finite() && oy.is_finite() {
        Some((ox, oy))
    } else {
        None
    }
}

pub fn project_batch_homography(h: &[f64; 9], coords: &[f64]) -> Vec<f64> {
    let n = coords.len() / 2;
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        if let Some((ox, oy)) = apply_homography(h, coords[i * 2], coords[i * 2 + 1]) {
            out.push(ox);
            out.push(oy);
        } else {
            out.push(f64::NAN);
            out.push(f64::NAN);
        }
    }
    out
}

fn normalize_matrix_scale(h: &[f64; 9]) -> [f64; 9] {
    if h[8].abs() > 1e-12 {
        let s = 1.0 / h[8];
        return [
            h[0] * s, h[1] * s, h[2] * s,
            h[3] * s, h[4] * s, h[5] * s,
            h[6] * s, h[7] * s, 1.0,
        ];
    }
    let norm = h.iter().map(|v| v * v).sum::<f64>().sqrt();
    let s = if norm > 0.0 { 1.0 / norm } else { 1.0 };
    [
        h[0] * s, h[1] * s, h[2] * s,
        h[3] * s, h[4] * s, h[5] * s,
        h[6] * s, h[7] * s, h[8] * s,
    ]
}

fn hartley_normalize(pts: &[(f64, f64)]) -> (Vec<(f64, f64)>, [f64; 9]) {
    let n = pts.len() as f64;
    let mut cx = 0.0;
    let mut cy = 0.0;
    for &(x, y) in pts {
        cx += x;
        cy += y;
    }
    cx /= n;
    cy /= n;

    let mut mean_dx = 0.0;
    let mut mean_dy = 0.0;
    for &(x, y) in pts {
        mean_dx += (x - cx).abs();
        mean_dy += (y - cy).abs();
    }
    mean_dx /= n;
    mean_dy /= n;

    let ratio = if mean_dx > 1e-15 && mean_dy > 1e-15 {
        (mean_dx / mean_dy).max(mean_dy / mean_dx)
    } else {
        1.0
    };

    let (sx, sy) = if ratio > 20.0 {
        (
            if mean_dx > 1e-15 { 1.0 / mean_dx } else { 1.0 },
            if mean_dy > 1e-15 { 1.0 / mean_dy } else { 1.0 },
        )
    } else {
        let mut mean_dist = 0.0;
        for &(x, y) in pts {
            mean_dist += (x - cx).hypot(y - cy);
        }
        mean_dist /= n;
        let s = if mean_dist > 1e-15 {
            std::f64::consts::SQRT_2 / mean_dist
        } else {
            1.0
        };
        (s, s)
    };

    let norm_pts: Vec<(f64, f64)> = pts
        .iter()
        .map(|&(x, y)| ((x - cx) * sx, (y - cy) * sy))
        .collect();
    let t = [sx, 0.0, -sx * cx, 0.0, sy, -sy * cy, 0.0, 0.0, 1.0];
    (norm_pts, t)
}

/// Jacobi symmetric eigendecomposition on a 9x9 matrix.
/// Returns `(eigenvalues, eigenvectors_by_col)` where column `j` is `[v[0][j], ..., v[8][j]]`.
fn jacobi_eigen_9x9(mut a: [[f64; 9]; 9]) -> ([f64; 9], [[f64; 9]; 9]) {
    let mut v = [[0.0f64; 9]; 9];
    for i in 0..9 {
        v[i][i] = 1.0;
    }

    for _sweep in 0..80 {
        let mut max_off = 0.0f64;
        let mut p = 0usize;
        let mut q = 1usize;
        for i in 0..9 {
            for j in (i + 1)..9 {
                let val = a[i][j].abs();
                if val > max_off {
                    max_off = val;
                    p = i;
                    q = j;
                }
            }
        }
        if max_off < 1e-14 {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        for r in 0..9 {
            if r == p || r == q {
                continue;
            }
            let arp = a[r][p];
            let arq = a[r][q];
            a[r][p] = c * arp - s * arq;
            a[p][r] = a[r][p];
            a[r][q] = s * arp + c * arq;
            a[q][r] = a[r][q];
        }
        for r in 0..9 {
            let vrp = v[r][p];
            let vrq = v[r][q];
            v[r][p] = c * vrp - s * vrq;
            v[r][q] = s * vrp + c * vrq;
        }
    }

    let mut evals = [0.0f64; 9];
    for i in 0..9 {
        evals[i] = a[i][i];
    }
    (evals, v)
}

fn solve_linear_8x8(mut a: [[f64; 8]; 8], mut b: [f64; 8]) -> Option<[f64; 8]> {
    for col in 0..8 {
        let mut piv = col;
        let mut max_v = a[col][col].abs();
        for r in (col + 1)..8 {
            let v = a[r][col].abs();
            if v > max_v {
                max_v = v;
                piv = r;
            }
        }
        if !max_v.is_finite() || max_v < 1e-18 {
            return None;
        }
        if piv != col {
            a.swap(col, piv);
            b.swap(col, piv);
        }
        let diag = a[col][col];
        for r in (col + 1)..8 {
            let f = a[r][col] / diag;
            for c in col..8 {
                a[r][c] -= f * a[col][c];
            }
            b[r] -= f * b[col];
        }
    }
    let mut x = [0.0f64; 8];
    for r in (0..8).rev() {
        let mut s = b[r];
        for c in (r + 1)..8 {
            s -= a[r][c] * x[c];
        }
        let val = s / a[r][r];
        if !val.is_finite() {
            return None;
        }
        x[r] = val;
    }
    Some(x)
}

/// Full normalized DLT + Jacobi 9x9 + Levenberg-Marquardt homography solver.
/// Input: `src_xy` (pixel coords) and `dst_xy` (data coords), length = 2*N (N >= 4).
/// Returns packed `[H (9), Hinv (9), rmsPixelError, conditionNumber]` (20 f64s) or empty on failure.
pub fn solve_homography_dlt_lm(src_xy: &[f64], dst_xy: &[f64]) -> Vec<f64> {
    let n = (src_xy.len() / 2).min(dst_xy.len() / 2);
    if n < 4 {
        return Vec::new();
    }
    let src: Vec<(f64, f64)> = (0..n).map(|i| (src_xy[i * 2], src_xy[i * 2 + 1])).collect();
    let dst: Vec<(f64, f64)> = (0..n).map(|i| (dst_xy[i * 2], dst_xy[i * 2 + 1])).collect();

    let (src_n, t_src) = hartley_normalize(&src);
    let (dst_n, t_dst) = hartley_normalize(&dst);

    // Build A^T A (9x9)
    let mut ata = [[0.0f64; 9]; 9];
    for i in 0..n {
        let (x, y) = src_n[i];
        let (u, v) = dst_n[i];
        let r1 = [-x, -y, -1.0, 0.0, 0.0, 0.0, u * x, u * y, u];
        let r2 = [0.0, 0.0, 0.0, -x, -y, -1.0, v * x, v * y, v];
        for a in 0..9 {
            for b in a..9 {
                let s = r1[a] * r1[b] + r2[a] * r2[b];
                ata[a][b] += s;
                if a != b {
                    ata[b][a] += s;
                }
            }
        }
    }

    let (evals, evecs) = jacobi_eigen_9x9(ata);
    let mut min_idx = 0usize;
    let mut max_ev = 0.0f64;
    for i in 0..9 {
        if evals[i] < evals[min_idx] {
            min_idx = i;
        }
        if evals[i] > max_ev {
            max_ev = evals[i];
        }
    }
    // Second smallest eigenvalue for condition number estimate
    let mut second_min = f64::INFINITY;
    for i in 0..9 {
        if i != min_idx && evals[i] < second_min {
            second_min = evals[i];
        }
    }
    let cond = if second_min > 1e-18 {
        (max_ev / second_min).sqrt()
    } else {
        1e12
    };

    let mut h_norm = [0.0f64; 9];
    for r in 0..9 {
        h_norm[r] = evecs[r][min_idx];
    }

    // Optional Levenberg-Marquardt refinement in normalized space when N > 4
    if n > 4 && h_norm[8].abs() > 1e-12 {
        let mut p = [
            h_norm[0] / h_norm[8],
            h_norm[1] / h_norm[8],
            h_norm[2] / h_norm[8],
            h_norm[3] / h_norm[8],
            h_norm[4] / h_norm[8],
            h_norm[5] / h_norm[8],
            h_norm[6] / h_norm[8],
            h_norm[7] / h_norm[8],
        ];
        let eval_err = |par: &[f64; 8]| -> f64 {
            let mut sum = 0.0;
            for i in 0..n {
                let (x, y) = src_n[i];
                let (u, v) = dst_n[i];
                let w = par[6] * x + par[7] * y + 1.0;
                if w.abs() < 1e-12 {
                    return f64::INFINITY;
                }
                let du = (par[0] * x + par[1] * y + par[2]) / w - u;
                let dv = (par[3] * x + par[4] * y + par[5]) / w - v;
                sum += du * du + dv * dv;
            }
            sum
        };
        let mut cur_err = eval_err(&p);
        let mut lambda = 1e-3f64;
        for _iter in 0..25 {
            let mut jtj = [[0.0f64; 8]; 8];
            let mut jtr = [0.0f64; 8];
            for i in 0..n {
                let (x, y) = src_n[i];
                let (u, v) = dst_n[i];
                let w = p[6] * x + p[7] * y + 1.0;
                if w.abs() < 1e-12 {
                    continue;
                }
                let inv_w = 1.0 / w;
                let pu = (p[0] * x + p[1] * y + p[2]) * inv_w;
                let pv = (p[3] * x + p[4] * y + p[5]) * inv_w;
                let ru = pu - u;
                let rv = pv - v;
                let ju = [x * inv_w, y * inv_w, inv_w, 0.0, 0.0, 0.0, -pu * x * inv_w, -pu * y * inv_w];
                let jv = [0.0, 0.0, 0.0, x * inv_w, y * inv_w, inv_w, -pv * x * inv_w, -pv * y * inv_w];
                for a in 0..8 {
                    jtr[a] -= ju[a] * ru + jv[a] * rv;
                    for b in a..8 {
                        let s = ju[a] * ju[b] + jv[a] * jv[b];
                        jtj[a][b] += s;
                        if a != b {
                            jtj[b][a] += s;
                        }
                    }
                }
            }
            for a in 0..8 {
                jtj[a][a] += lambda * jtj[a][a].max(1e-6);
            }
            if let Some(dp) = solve_linear_8x8(jtj, jtr) {
                let mut cand = [0.0f64; 8];
                let mut step_norm = 0.0;
                for a in 0..8 {
                    cand[a] = p[a] + dp[a];
                    step_norm += dp[a] * dp[a];
                }
                let next_err = eval_err(&cand);
                if next_err < cur_err {
                    p = cand;
                    cur_err = next_err;
                    lambda = (lambda * 0.3).max(1e-10);
                    if step_norm.sqrt() < 1e-11 {
                        break;
                    }
                } else {
                    lambda *= 5.0;
                }
            } else {
                lambda *= 10.0;
            }
        }
        h_norm = [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], 1.0];
    }

    let t_dst_inv = match invert_3x3(&t_dst) {
        Some(inv) => inv,
        None => return Vec::new(),
    };
    let h_raw = multiply_3x3(&multiply_3x3(&t_dst_inv, &h_norm), &t_src);
    let h = normalize_matrix_scale(&h_raw);
    let h_inv = match invert_3x3(&h) {
        Some(inv) => inv,
        None => return Vec::new(),
    };

    // Compute RMS pixel reprojection error (dst -> H^-1 -> pixel)
    let mut sum_sq = 0.0;
    for i in 0..n {
        if let Some((px_est, py_est)) = apply_homography(&h_inv, dst[i].0, dst[i].1) {
            let dx = px_est - src[i].0;
            let dy = py_est - src[i].1;
            sum_sq += dx * dx + dy * dy;
        }
    }
    let rms_px = (sum_sq / (n as f64)).sqrt();

    let mut out = Vec::with_capacity(20);
    out.extend_from_slice(&h);
    out.extend_from_slice(&h_inv);
    out.push(rms_px);
    out.push(cond);
    out
}
