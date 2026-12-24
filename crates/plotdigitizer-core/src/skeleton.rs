//! Topological Zhang-Suen active-pixel-list thinning + L-corner pruning,
//! normal centerline refinement, polyline smoothing/resampling, and
//! perceptual 8-connected A* guided curve tracer.

use crate::color::rgb_bytes_to_lab;

const DX8: [isize; 8] = [0, 1, 1, 1, 0, -1, -1, -1];
const DY8: [isize; 8] = [-1, -1, 0, 1, 1, 1, 0, -1];

/// Active-pixel-list Zhang-Suen 2-subiteration thinning + exact row-major L-corner pruning.
/// Produces bit-exact output matching `zhangSuenThin` in TypeScript.
pub fn zhang_suen_thin(binary: &[u8], width: usize, height: usize) -> Vec<u8> {
    let total = width * height;
    let mut out = binary[..total.min(binary.len())].to_vec();
    if width < 3 || height < 3 || out.len() < total {
        return out;
    }

    let mut active = Vec::with_capacity(total / 16);
    for y in 1..(height - 1) {
        let row = y * width;
        for x in 1..(width - 1) {
            let idx = row + x;
            if out[idx] != 0 {
                active.push(idx);
            }
        }
    }
    if active.is_empty() {
        return out;
    }

    let mut to_remove = Vec::with_capacity(active.len());
    let mut changed = true;
    let mut iter = 0usize;
    let max_iter = width.max(height);

    while changed && iter < max_iter && !active.is_empty() {
        changed = false;
        iter += 1;

        for step in 0..2 {
            to_remove.clear();
            for &idx in &active {
                let idx_up = idx - width;
                let idx_dn = idx + width;

                let p2 = out[idx_up];
                let p3 = out[idx_up + 1];
                let p4 = out[idx + 1];
                let p5 = out[idx_dn + 1];
                let p6 = out[idx_dn];
                let p7 = out[idx_dn - 1];
                let p8 = out[idx - 1];
                let p9 = out[idx_up - 1];

                let b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
                if !(2..=6).contains(&b) {
                    continue;
                }

                let mut a = 0u8;
                if p2 == 0 && p3 == 1 {
                    a += 1;
                }
                if p3 == 0 && p4 == 1 {
                    a += 1;
                }
                if p4 == 0 && p5 == 1 {
                    a += 1;
                }
                if p5 == 0 && p6 == 1 {
                    a += 1;
                }
                if p6 == 0 && p7 == 1 {
                    a += 1;
                }
                if p7 == 0 && p8 == 1 {
                    a += 1;
                }
                if p8 == 0 && p9 == 1 {
                    a += 1;
                }
                if p9 == 0 && p2 == 1 {
                    a += 1;
                }
                if a != 1 {
                    continue;
                }

                if step == 0 {
                    if p2 & p4 & p6 != 0 {
                        continue;
                    }
                    if p4 & p6 & p8 != 0 {
                        continue;
                    }
                } else {
                    if p2 & p4 & p8 != 0 {
                        continue;
                    }
                    if p2 & p6 & p8 != 0 {
                        continue;
                    }
                }
                to_remove.push(idx);
            }

            if !to_remove.is_empty() {
                changed = true;
                for &idx in &to_remove {
                    out[idx] = 0;
                }
                active.retain(|&idx| out[idx] != 0);
            }
        }
    }

    // L-corner medial pruning pass (exact row-major sequential order matching TS!)
    for &idx in &active {
        if out[idx] == 0 {
            continue;
        }
        let n = out[idx - width] != 0;
        let s = out[idx + width] != 0;
        let e = out[idx + 1] != 0;
        let w = out[idx - 1] != 0;
        let ne = out[idx - width + 1] != 0;
        let nw = out[idx - width - 1] != 0;
        let se = out[idx + width + 1] != 0;
        let sw = out[idx + width - 1] != 0;

        let is_l_corner = (n && e && !s && !w && !sw)
            || (e && s && !w && !n && !nw)
            || (s && w && !n && !e && !ne)
            || (w && n && !e && !s && !se);
        if is_l_corner {
            out[idx] = 0;
        }
    }

    out
}

/// Refine polyline vertices onto sub-pixel normal intensity ridge in `weights`.
pub fn refine_normal_centerline(
    pts: &[(f64, f64)],
    weights: &[f32],
    width: usize,
    height: usize,
    half_width: isize,
) -> Vec<(f64, f64)> {
    let n = pts.len();
    if n < 2 {
        return pts.to_vec();
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p = pts[i];
        let prev = pts[i.saturating_sub(1)];
        let next = pts[(i + 1).min(n - 1)];
        let tx = next.0 - prev.0;
        let ty = next.1 - prev.1;
        let tlen = tx.hypot(ty);
        if tlen < 1e-6 {
            out.push(p);
            continue;
        }
        let nx = -ty / tlen;
        let ny = tx / tlen;

        let mut sum_s = 0.0f64;
        let mut sum_w = 0.0f64;
        for s in -half_width..=half_width {
            let sx = (p.0 + (s as f64) * nx).floor() as isize;
            let sy = (p.1 + (s as f64) * ny).floor() as isize;
            if sx >= 0 && sx < width as isize && sy >= 0 && sy < height as isize {
                let w = weights[(sy as usize) * width + (sx as usize)] as f64;
                if w > 0.0 {
                    sum_s += (s as f64) * w;
                    sum_w += w;
                }
            }
        }
        if sum_w > 0.0 {
            let offset = (sum_s / sum_w).clamp(-(half_width as f64) * 0.75, (half_width as f64) * 0.75);
            out.push((p.0 + offset * nx, p.1 + offset * ny));
        } else {
            out.push(p);
        }
    }
    out
}

pub fn smooth_polyline(pts: &[(f64, f64)], window: usize) -> Vec<(f64, f64)> {
    if pts.len() < 3 || window <= 1 {
        return pts.to_vec();
    }
    let half = window / 2;
    let n = pts.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        if i == 0 || i == n - 1 {
            out.push(pts[i]);
            continue;
        }
        let lo = i.saturating_sub(half);
        let hi = (i + half).min(n - 1);
        let mut sx = 0.0;
        let mut sy = 0.0;
        let count = (hi - lo + 1) as f64;
        for p in &pts[lo..=hi] {
            sx += p.0;
            sy += p.1;
        }
        out.push((sx / count, sy / count));
    }
    out
}

pub fn resample_polyline(pts: &[(f64, f64)], step_px: f64) -> Vec<(f64, f64)> {
    if pts.len() <= 1 {
        return pts.to_vec();
    }
    let step = step_px.max(1.0);
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0f64);
    for i in 1..pts.len() {
        let d = (pts[i].0 - pts[i - 1].0).hypot(pts[i].1 - pts[i - 1].1);
        cum.push(cum[i - 1] + d);
    }
    let total_len = *cum.last().unwrap();
    if total_len < 1e-6 {
        return vec![pts[0]];
    }

    let mut out = Vec::with_capacity((total_len / step) as usize + 2);
    out.push(pts[0]);
    let mut target = step;
    let mut seg = 0usize;
    while target < total_len - 1e-6 {
        while seg + 1 < cum.len() && cum[seg + 1] < target {
            seg += 1;
        }
        if seg + 1 >= pts.len() {
            break;
        }
        let seg_len = (cum[seg + 1] - cum[seg]).max(1e-9);
        let t = (target - cum[seg]) / seg_len;
        let p0 = pts[seg];
        let p1 = pts[seg + 1];
        out.push((p0.0 + t * (p1.0 - p0.0), p0.1 + t * (p1.1 - p0.1)));
        target += step;
    }
    let last = *pts.last().unwrap();
    if let Some(prev) = out.last() {
        if (last.0 - prev.0).hypot(last.1 - prev.1) > 0.25 {
            out.push(last);
        }
    }
    out
}

struct MinHeap {
    keys: Vec<f64>,
    vals: Vec<usize>,
}

impl MinHeap {
    fn with_capacity(cap: usize) -> Self {
        Self {
            keys: Vec::with_capacity(cap),
            vals: Vec::with_capacity(cap),
        }
    }

    #[inline(always)]
    fn push(&mut self, key: f64, val: usize) {
        let mut i = self.keys.len();
        self.keys.push(key);
        self.vals.push(val);
        while i > 0 {
            let p = (i - 1) >> 1;
            if self.keys[p] <= self.keys[i] {
                break;
            }
            self.keys.swap(p, i);
            self.vals.swap(p, i);
            i = p;
        }
    }

    #[inline(always)]
    fn pop(&mut self) -> Option<usize> {
        if self.keys.is_empty() {
            return None;
        }
        let val = self.vals[0];
        let last_k = self.keys.pop().unwrap();
        let last_v = self.vals.pop().unwrap();
        let len = self.keys.len();
        if len > 0 {
            self.keys[0] = last_k;
            self.vals[0] = last_v;
            let mut i = 0usize;
            loop {
                let l = i * 2 + 1;
                let r = l + 1;
                let mut smallest = i;
                if l < len && self.keys[l] < self.keys[smallest] {
                    smallest = l;
                }
                if r < len && self.keys[r] < self.keys[smallest] {
                    smallest = r;
                }
                if smallest == i {
                    break;
                }
                self.keys.swap(i, smallest);
                self.vals.swap(i, smallest);
                i = smallest;
            }
        }
        Some(val)
    }
}

/// 8-connected perceptual CIELAB A* guided curve tracer between waypoints.
/// Returns `(raw_path, resampled_points, total_length_px)`.
#[allow(clippy::too_many_arguments)]
pub fn guided_trace(
    rgba: &[u8],
    width: usize,
    height: usize,
    waypoints: &[(f64, f64)],
    target_rgb: [u8; 3],
    bg_rgb: [u8; 3],
    step_px: f64,
    search_radius_px: f64,
) -> (Vec<(f64, f64)>, Vec<(f64, f64)>, f64) {
    if waypoints.is_empty() || width == 0 || height == 0 {
        return (Vec::new(), Vec::new(), 0.0);
    }
    if waypoints.len() == 1 {
        return (vec![waypoints[0]], vec![waypoints[0]], 0.0);
    }

    let (fg_l, fg_a, fg_b) = rgb_bytes_to_lab(target_rgb[0], target_rgb[1], target_rgb[2]);
    let (bg_l, bg_a, bg_b) = rgb_bytes_to_lab(bg_rgb[0], bg_rgb[1], bg_rgb[2]);
    let vl = fg_l - bg_l;
    let va = fg_a - bg_a;
    let vb = fg_b - bg_b;
    let inv_seg_len2 = 1.0 / (vl * vl + va * va + vb * vb).max(1e-6);
    let inv_direct_denom = 1.0 / (22.0 * 22.0);
    let inv_perp_denom = 1.0 / (14.0 * 14.0);

    let mut cov_keys = [u32::MAX; 4096];
    let mut cov_vals = [0.0f32; 4096];

    let step_lens = [
        1.0,
        std::f64::consts::SQRT_2,
        1.0,
        std::f64::consts::SQRT_2,
        1.0,
        std::f64::consts::SQRT_2,
        1.0,
        std::f64::consts::SQRT_2,
    ];
    let diag_extra = std::f64::consts::SQRT_2 - 1.0;

    let mut raw_path: Vec<(f64, f64)> = Vec::new();

    for w_idx in 0..(waypoints.len() - 1) {
        let p_start = waypoints[w_idx];
        let p_end = waypoints[w_idx + 1];

        let pad = search_radius_px.ceil().clamp(24.0, 300.0) as isize;
        let x0 = (p_start.0.min(p_end.0).floor() as isize - pad).max(0) as usize;
        let x1 = (p_start.0.max(p_end.0).ceil() as isize + pad).min((width as isize) - 1) as usize;
        let y0 = (p_start.1.min(p_end.1).floor() as isize - pad).max(0) as usize;
        let y1 = (p_start.1.max(p_end.1).ceil() as isize + pad).min((height as isize) - 1) as usize;
        let roi_w = x1 - x0 + 1;
        let roi_h = y1 - y0 + 1;
        let roi_n = roi_w * roi_h;

        let mut coverage = vec![0.0f32; roi_n];
        for ly in 0..roi_h {
            let g_row = (y0 + ly) * width;
            let l_row = ly * roi_w;
            for lx in 0..roi_w {
                let off = (g_row + x0 + lx) * 4;
                let r = rgba[off];
                let g = rgba[off + 1];
                let b = rgba[off + 2];
                let rgb_key = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
                let slot = (rgb_key.wrapping_mul(2_654_435_761) >> 20) as usize & 4095;
                if cov_keys[slot] == rgb_key {
                    coverage[l_row + lx] = cov_vals[slot];
                    continue;
                }

                let (l, a, lb) = rgb_bytes_to_lab(r, g, b);
                let wl = l - bg_l;
                let wa = a - bg_a;
                let wb = lb - bg_b;
                let d_bg_sq = wl * wl + wa * wa + wb * wb;
                let cov = if d_bg_sq < 25.0 {
                    0.0f32
                } else {
                    let dfl = l - fg_l;
                    let dfa = a - fg_a;
                    let dfb = lb - fg_b;
                    let direct_cov = (-(dfl * dfl + dfa * dfa + dfb * dfb) * inv_direct_denom).exp();

                    let t = ((wl * vl + wa * va + wb * vb) * inv_seg_len2).clamp(0.0, 1.0);
                    let el = l - (bg_l + t * vl);
                    let ea = a - (bg_a + t * va);
                    let eb = lb - (bg_b + t * vb);
                    let blend_cov = t * (-(el * el + ea * ea + eb * eb) * inv_perp_denom).exp();
                    direct_cov.max(blend_cov) as f32
                };
                cov_keys[slot] = rgb_key;
                cov_vals[slot] = cov;
                coverage[l_row + lx] = cov;
            }
        }

        let sx = ((p_start.0.floor() as isize) - (x0 as isize)).clamp(0, (roi_w as isize) - 1) as usize;
        let sy = ((p_start.1.floor() as isize) - (y0 as isize)).clamp(0, (roi_h as isize) - 1) as usize;
        let ex = ((p_end.0.floor() as isize) - (x0 as isize)).clamp(0, (roi_w as isize) - 1) as usize;
        let ey = ((p_end.1.floor() as isize) - (y0 as isize)).clamp(0, (roi_h as isize) - 1) as usize;

        let start_node = sy * roi_w + sx;
        let end_node = ey * roi_w + ex;

        let mut dist = vec![f64::INFINITY; roi_n];
        let mut closed = vec![0u8; roi_n];
        let mut prev = vec![-1i32; roi_n];
        let mut prev_dir = vec![-1i8; roi_n];

        let mut heap = MinHeap::with_capacity(roi_n.min(4096));
        dist[start_node] = 0.0;
        let sdx = sx.abs_diff(ex) as f64;
        let sdy = sy.abs_diff(ey) as f64;
        let h_start = 0.02 * (sdx.max(sdy) + diag_extra * sdx.min(sdy));
        heap.push(h_start, start_node);

        while let Some(u) = heap.pop() {
            if closed[u] != 0 {
                continue;
            }
            closed[u] = 1;
            if u == end_node {
                break;
            }

            let cur_dist = dist[u];
            let ux = (u % roi_w) as isize;
            let uy = (u / roi_w) as isize;
            let u_dir = prev_dir[u];

            for d in 0..8usize {
                let vx = ux + DX8[d];
                let vy = uy + DY8[d];
                if vx < 0 || vx >= roi_w as isize || vy < 0 || vy >= roi_h as isize {
                    continue;
                }
                let v = (vy as usize) * roi_w + (vx as usize);
                if closed[v] != 0 {
                    continue;
                }
                let cov = coverage[v] as f64;
                let miss = 1.0 - cov;
                let mut turn_penalty = 0.0;
                if u_dir != -1 && u_dir != d as i8 {
                    let diff = (u_dir as isize - d as isize).unsigned_abs();
                    let ang = diff.min(8 - diff) as f64;
                    turn_penalty = ang * 0.012;
                }
                let edge_cost = step_lens[d] * (0.02 + 18.0 * miss * miss + turn_penalty);
                let nd = cur_dist + edge_cost;
                if nd < dist[v] {
                    dist[v] = nd;
                    prev[v] = u as i32;
                    prev_dir[v] = d as i8;
                    let adx = (vx as usize).abs_diff(ex) as f64;
                    let ady = (vy as usize).abs_diff(ey) as f64;
                    let h = 0.02 * (adx.max(ady) + diag_extra * adx.min(ady));
                    heap.push(nd + h, v);
                }
            }
        }

        let mut seg_pts: Vec<(f64, f64)> = Vec::new();
        if prev[end_node] == -1 && end_node != start_node {
            seg_pts.push(p_start);
            seg_pts.push(p_end);
        } else {
            let mut cur = end_node as i32;
            while cur != -1 {
                let u = cur as usize;
                let lx = (u % roi_w) as f64;
                let ly = (u / roi_w) as f64;
                seg_pts.push((x0 as f64 + lx + 0.5, y0 as f64 + ly + 0.5));
                cur = prev[u];
            }
            seg_pts.reverse();
        }

        let roi_local: Vec<(f64, f64)> = seg_pts
            .iter()
            .map(|&(px, py)| (px - x0 as f64, py - y0 as f64))
            .collect();
        let refined_local = refine_normal_centerline(&roi_local, &coverage, roi_w, roi_h, 4);
        let global_pts: Vec<(f64, f64)> = refined_local
            .iter()
            .map(|&(px, py)| (px + x0 as f64, py + y0 as f64))
            .collect();
        let mut refined_global = smooth_polyline(&global_pts, 5);
        if !refined_global.is_empty() {
            refined_global[0] = p_start;
            let last = refined_global.len() - 1;
            refined_global[last] = p_end;
        }

        let skip = if !raw_path.is_empty() { 1 } else { 0 };
        raw_path.extend_from_slice(&refined_global[skip..]);
    }

    let mut total_length_px = 0.0f64;
    for i in 1..raw_path.len() {
        total_length_px += (raw_path[i].0 - raw_path[i - 1].0).hypot(raw_path[i].1 - raw_path[i - 1].1);
    }
    let resampled = resample_polyline(&raw_path, step_px.max(1.0));
    (raw_path, resampled, total_length_px)
}
