import type { SampleId, SamplePlotDefinition } from '../types/contracts.ts';
import type { PixelPoint } from '../types/domain.ts';
import {
  GROUPED_BAR_DATA,
  LOGLOG_X_POINTS,
  SAMPLE_CATALOG,
  SAMPLE_MODELS,
  SKEWED_CORNERS_PX,
  SKEWED_DATA_TO_PX,
  TERNARY_GROUND_TRUTH,
  TERNARY_VERTICES,
  applyHomographyPoint,
} from './catalog.ts';
import { sampleViridisRgb } from './colormap.ts';
import {
  SoftwareCanvas,
  encodeRgbaToPngDataUrl,
} from './rasterFallback.ts';

interface DrawBackend {
  readonly width: number;
  readonly height: number;
  fillRect(x: number, y: number, w: number, h: number, color: string, alpha?: number): void;
  strokeRect(x: number, y: number, w: number, h: number, color: string, lineWidth?: number): void;
  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: string,
    lineWidth?: number,
    alpha?: number,
    dashed?: boolean,
  ): void;
  drawPolyline(pts: ReadonlyArray<PixelPoint>, color: string, lineWidth?: number, dashed?: boolean): void;
  fillCircle(cx: number, cy: number, r: number, color: string): void;
  strokeCircle(cx: number, cy: number, r: number, color: string, lineWidth?: number): void;
  drawText(
    text: string,
    x: number,
    y: number,
    opts?: {
      color?: string;
      size?: number;
      weight?: '400' | '600' | '700';
      align?: CanvasTextAlign;
      baseline?: CanvasTextBaseline;
      rotateDeg?: number;
    },
  ): void;
  fillHeatmapRegion(
    x0: number,
    y0: number,
    w: number,
    h: number,
    pixelRgb: (px: number, py: number) => [number, number, number],
  ): void;
  finalize(): { dataUrl: string; imageData: ImageData };
}

function createDrawBackend(width: number, height: number): DrawBackend {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      return {
        width,
        height,
        fillRect(x, y, w, h, color, alpha = 1) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = color;
          ctx.fillRect(x, y, w, h);
          ctx.restore();
        },
        strokeRect(x, y, w, h, color, lineWidth = 1) {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.strokeRect(x, y, w, h);
          ctx.restore();
        },
        drawLine(x0, y0, x1, y1, color, lineWidth = 1.5, alpha = 1, dashed = false) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.lineCap = 'round';
          if (dashed) ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
          ctx.restore();
        },
        drawPolyline(pts, color, lineWidth = 2.5, dashed = false) {
          if (pts.length < 2) return;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          if (dashed) ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.moveTo(pts[0]!.px, pts[0]!.py);
          for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i]!.px, pts[i]!.py);
          }
          ctx.stroke();
          ctx.restore();
        },
        fillCircle(cx, cy, r, color) {
          ctx.save();
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        },
        strokeCircle(cx, cy, r, color, lineWidth = 1.2) {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        },
        drawText(text, x, y, opts) {
          ctx.save();
          ctx.fillStyle = opts?.color ?? '#0F172A';
          ctx.font = `${opts?.weight ?? '400'} ${opts?.size ?? 13}px "IBM Plex Sans", system-ui, sans-serif`;
          ctx.textAlign = opts?.align ?? 'left';
          ctx.textBaseline = opts?.baseline ?? 'middle';
          if (opts?.rotateDeg) {
            ctx.translate(x, y);
            ctx.rotate((opts.rotateDeg * Math.PI) / 180);
            ctx.fillText(text, 0, 0);
          } else {
            ctx.fillText(text, x, y);
          }
          ctx.restore();
        },
        fillHeatmapRegion(x0, y0, w, h, pixelRgb) {
          const img = ctx.createImageData(w, h);
          const d = img.data;
          for (let ry = 0; ry < h; ry++) {
            for (let rx = 0; rx < w; rx++) {
              const [r, g, b] = pixelRgb(x0 + rx, y0 + ry);
              const idx = (ry * w + rx) * 4;
              d[idx] = r;
              d[idx + 1] = g;
              d[idx + 2] = b;
              d[idx + 3] = 255;
            }
          }
          ctx.putImageData(img, x0, y0);
        },
        finalize() {
          const imageData = ctx.getImageData(0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/png');
          return { dataUrl, imageData };
        },
      };
    }
  }

  // Headless Node fallback with exact pixel geometry & valid PNG encoding
  const sw = new SoftwareCanvas(width, height);
  return {
    width,
    height,
    fillRect(x, y, w, h, color, alpha = 1) {
      sw.fillRect(x, y, w, h, color, alpha);
    },
    strokeRect(x, y, w, h, color, lineWidth = 1) {
      sw.strokeRect(x, y, w, h, color, lineWidth);
    },
    drawLine(x0, y0, x1, y1, color, lineWidth = 1.5, alpha = 1) {
      sw.drawLine(x0, y0, x1, y1, color, lineWidth, alpha);
    },
    drawPolyline(pts, color, lineWidth = 2.5) {
      sw.drawPolyline(pts, color, lineWidth, 1);
    },
    fillCircle(cx, cy, r, color) {
      sw.fillCircle(cx, cy, r, color, 1);
    },
    strokeCircle(cx, cy, r, color, lineWidth = 1.2) {
      sw.strokeCircle(cx, cy, r, color, lineWidth, 1);
    },
    drawText() {
      // Typography skipped in minimal headless fallback; geometric features are pixel-exact
    },
    fillHeatmapRegion(x0, y0, w, h, pixelRgb) {
      for (let ry = 0; ry < h; ry++) {
        for (let rx = 0; rx < w; rx++) {
          const [r, g, b] = pixelRgb(x0 + rx, y0 + ry);
          sw.blendPixel(x0 + rx, y0 + ry, r, g, b, 1);
        }
      }
    },
    finalize() {
      const imageData = sw.toImageData();
      const dataUrl = encodeRgbaToPngDataUrl(sw.data, width, height);
      return { dataUrl, imageData };
    },
  };
}

function renderXyMulticurve(g: DrawBackend): void {
  const x0 = 110;
  const x1 = 790;
  const y0 = 56;
  const y1 = 476;
  const toPxX = (x: number) => x0 + (x / 10) * (x1 - x0);
  const toPxY = (y: number) => y1 - (y / 100) * (y1 - y0);

  // Subtle background grid
  for (let x = 0; x <= 10; x += 2) {
    const px = toPxX(x);
    g.drawLine(px, y0, px, y1, '#D8E0EA', 1);
    g.drawLine(px, y1, px, y1 + 6, '#0F172A', 1.4);
    g.drawText(String(x), px, y1 + 20, { align: 'center', size: 13 });
  }
  for (let y = 0; y <= 100; y += 20) {
    const py = toPxY(y);
    g.drawLine(x0, py, x1, py, '#D8E0EA', 1);
    g.drawLine(x0 - 6, py, x0, py, '#0F172A', 1.4);
    g.drawText(String(y), x0 - 12, py, { align: 'right', size: 13 });
  }

  g.strokeRect(x0, y0, x1 - x0, y1 - y0, '#0F172A', 1.8);

  const gaussPts: PixelPoint[] = [];
  const expPts: PixelPoint[] = [];
  for (let i = 0; i <= 200; i++) {
    const x = (i / 200) * 10;
    gaussPts.push({ px: toPxX(x), py: toPxY(SAMPLE_MODELS.xyGaussian(x)) });
    expPts.push({ px: toPxX(x), py: toPxY(SAMPLE_MODELS.xyExponential(x)) });
  }
  g.drawPolyline(gaussPts, '#0072B2', 3);
  g.drawPolyline(expPts, '#D55E00', 3);

  // Legend
  g.fillRect(584, 72, 188, 60, '#FFFFFF', 0.94);
  g.strokeRect(584, 72, 188, 60, '#CBD5E1', 1);
  g.drawLine(596, 92, 624, 92, '#0072B2', 3);
  g.drawText('Gaussian Peak', 634, 92, { size: 12, weight: '600' });
  g.drawLine(596, 114, 624, 114, '#D55E00', 3);
  g.drawText('Exponential Decay', 634, 114, { size: 12, weight: '600' });

  g.drawText('Energy (eV)', (x0 + x1) / 2, 526, { align: 'center', size: 14, weight: '600' });
  g.drawText('Intensity (a.u.)', 36, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    rotateDeg: -90,
  });
  g.drawText('Crossing Gaussian and Exponential Spectra', (x0 + x1) / 2, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderLogLogErrorBars(g: DrawBackend): void {
  const x0 = 115;
  const x1 = 795;
  const y0 = 56;
  const y1 = 476;
  const toPxX = (x: number) => x0 + (Math.log10(x) / 3) * (x1 - x0);
  const toPxY = (y: number) => y1 - ((Math.log10(y) + 1) / 3) * (y1 - y0);

  // Minor log grid
  for (const dec of [1, 10, 100]) {
    for (let m = 2; m <= 9; m++) {
      const px = toPxX(dec * m);
      g.drawLine(px, y0, px, y1, '#EEF2F7', 1);
    }
  }
  for (const dec of [0.1, 1, 10]) {
    for (let m = 2; m <= 9; m++) {
      const py = toPxY(dec * m);
      g.drawLine(x0, py, x1, py, '#EEF2F7', 1);
    }
  }

  // Major log ticks
  for (const [val, label] of [
    [1, '10^0'],
    [10, '10^1'],
    [100, '10^2'],
    [1000, '10^3'],
  ] as const) {
    const px = toPxX(val);
    g.drawLine(px, y0, px, y1, '#CBD5E1', 1.1);
    g.drawLine(px, y1, px, y1 + 6, '#0F172A', 1.4);
    g.drawText(label, px, y1 + 20, { align: 'center', size: 13 });
  }
  for (const [val, label] of [
    [0.1, '10^-1'],
    [1, '10^0'],
    [10, '10^1'],
    [100, '10^2'],
  ] as const) {
    const py = toPxY(val);
    g.drawLine(x0, py, x1, py, '#CBD5E1', 1.1);
    g.drawLine(x0 - 6, py, x0, py, '#0F172A', 1.4);
    g.drawText(label, x0 - 12, py, { align: 'right', size: 13 });
  }

  g.strokeRect(x0, y0, x1 - x0, y1 - y0, '#0F172A', 1.8);

  // Subtle dashed power-law guide line
  const guidePts: PixelPoint[] = [];
  for (let i = 0; i <= 100; i++) {
    const x = Math.pow(10, (i / 100) * 3);
    const y = SAMPLE_MODELS.loglogPower(x);
    if (y >= 0.1 && y <= 100) guidePts.push({ px: toPxX(x), py: toPxY(y) });
  }
  g.drawPolyline(guidePts, '#94A3B8', 1.3, true);

  // Scatter points + asymmetric +/- error bars with crisp T-caps
  for (const x of LOGLOG_X_POINTS) {
    const y = SAMPLE_MODELS.loglogPower(x);
    const yHi = y * 1.28;
    const yLo = y * 0.8;
    const px = toPxX(x);
    const py = toPxY(y);
    const pyTop = toPxY(yHi);
    const pyBot = toPxY(yLo);

    g.drawLine(px, pyTop, px, pyBot, '#1E293B', 1.8);
    g.drawLine(px - 6, pyTop, px + 6, pyTop, '#1E293B', 1.8);
    g.drawLine(px - 6, pyBot, px + 6, pyBot, '#1E293B', 1.8);
    g.fillCircle(px, py, 5.5, '#0072B2');
    g.strokeCircle(px, py, 5.5, '#FFFFFF', 1.2);
  }

  g.drawText('Frequency (Hz)', (x0 + x1) / 2, 526, { align: 'center', size: 14, weight: '600' });
  g.drawText('Spectral Density (V^2/Hz)', 34, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    rotateDeg: -90,
  });
  g.drawText('Log-Log Power-Law Scaling with Asymmetric Error Bars', (x0 + x1) / 2, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderSkewedPhoto(g: DrawBackend): void {
  // Subtle desk backdrop to make the photographed page frame visually distinct
  g.fillRect(0, 0, g.width, g.height, '#E2E8F0');

  // Paper quad slightly outside the data frame
  const paperCorners = [
    applyHomographyPoint(SKEWED_DATA_TO_PX, -1.6, -9),
    applyHomographyPoint(SKEWED_DATA_TO_PX, 11.2, -9),
    applyHomographyPoint(SKEWED_DATA_TO_PX, 11.2, 58),
    applyHomographyPoint(SKEWED_DATA_TO_PX, -1.6, 58),
  ];
  // Fill clean bright paper box bounding the page (exact polygon in browser or rect fallback)
  const minX = Math.min(...paperCorners.map((p) => p.px));
  const maxX = Math.max(...paperCorners.map((p) => p.px));
  const minY = Math.min(...paperCorners.map((p) => p.py));
  const maxY = Math.max(...paperCorners.map((p) => p.py));
  g.fillRect(minX, minY, maxX - minX, maxY - minY, '#FBFBFD');
  g.strokeRect(minX, minY, maxX - minX, maxY - minY, '#CBD5E1', 1.2);

  // Projective grid lines
  for (let x = 0; x <= 10; x += 2) {
    const p0 = applyHomographyPoint(SKEWED_DATA_TO_PX, x, 0);
    const p1 = applyHomographyPoint(SKEWED_DATA_TO_PX, x, 50);
    g.drawLine(p0.px, p0.py, p1.px, p1.py, '#CBD5E1', 1);
    g.drawText(String(x), p0.px, p0.py + 18, { align: 'center', size: 12 });
  }
  for (let y = 0; y <= 50; y += 10) {
    const p0 = applyHomographyPoint(SKEWED_DATA_TO_PX, 0, y);
    const p1 = applyHomographyPoint(SKEWED_DATA_TO_PX, 10, y);
    g.drawLine(p0.px, p0.py, p1.px, p1.py, '#CBD5E1', 1);
    g.drawText(String(y), p0.px - 14, p0.py, { align: 'right', size: 12 });
  }

  // Projective axis frame border
  const frame: PixelPoint[] = [
    { px: SKEWED_CORNERS_PX[0].x, py: SKEWED_CORNERS_PX[0].y },
    { px: SKEWED_CORNERS_PX[1].x, py: SKEWED_CORNERS_PX[1].y },
    { px: SKEWED_CORNERS_PX[2].x, py: SKEWED_CORNERS_PX[2].y },
    { px: SKEWED_CORNERS_PX[3].x, py: SKEWED_CORNERS_PX[3].y },
    { px: SKEWED_CORNERS_PX[0].x, py: SKEWED_CORNERS_PX[0].y },
  ];
  g.drawPolyline(frame, '#0F172A', 2);

  // Projected recovery curve + markers
  const curvePts: PixelPoint[] = [];
  for (let i = 0; i <= 160; i++) {
    const x = (i / 160) * 10;
    const y = SAMPLE_MODELS.skewedCurve(x);
    curvePts.push(applyHomographyPoint(SKEWED_DATA_TO_PX, x, y));
  }
  g.drawPolyline(curvePts, '#0072B2', 3.2);

  for (let x = 0; x <= 10; x += 1) {
    const p = applyHomographyPoint(SKEWED_DATA_TO_PX, x, SAMPLE_MODELS.skewedCurve(x));
    g.fillCircle(p.px, p.py, 4, '#0072B2');
  }

  g.drawText('Photographed Figure with Keystone Perspective', g.width / 2, 28, {
    align: 'center',
    size: 14,
    weight: '700',
  });
}

function renderHeatmapSpectroscopy(g: DrawBackend): void {
  const x0 = 100;
  const x1 = 680;
  const y0 = 56;
  const y1 = 476;
  const w = x1 - x0;
  const h = y1 - y0;

  // Render exact 2D Viridis field
  g.fillHeatmapRegion(x0, y0, w, h, (px, py) => {
    const x = ((px - x0) / w) * 10;
    const y = ((y1 - py) / h) * 100;
    const z = SAMPLE_MODELS.spectroscopyIntensity(x, y);
    return sampleViridisRgb(z);
  });
  g.strokeRect(x0, y0, w, h, '#0F172A', 1.6);

  // Ticks
  for (let x = 0; x <= 10; x += 2) {
    const px = x0 + (x / 10) * w;
    g.drawLine(px, y1, px, y1 + 6, '#0F172A', 1.4);
    g.drawText(String(x), px, y1 + 20, { align: 'center', size: 13 });
  }
  for (let y = 0; y <= 100; y += 20) {
    const py = y1 - (y / 100) * h;
    g.drawLine(x0 - 6, py, x0, py, '#0F172A', 1.4);
    g.drawText(String(y), x0 - 12, py, { align: 'right', size: 13 });
  }

  // Right-hand Viridis colorbar
  const cbX = 728;
  const cbW = 32;
  g.fillHeatmapRegion(cbX, y0, cbW, h, (_px, py) => {
    const t = (y1 - py) / h;
    return sampleViridisRgb(t);
  });
  g.strokeRect(cbX, y0, cbW, h, '#0F172A', 1.4);

  for (let z = 0; z <= 1.001; z += 0.2) {
    const py = y1 - z * h;
    g.drawLine(cbX + cbW, py, cbX + cbW + 5, py, '#0F172A', 1.2);
    g.drawText(z.toFixed(1), cbX + cbW + 10, py, { align: 'left', size: 12 });
  }

  g.drawText('Frequency (MHz)', (x0 + x1) / 2, 524, { align: 'center', size: 14, weight: '600' });
  g.drawText('Temperature (K)', 34, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    rotateDeg: -90,
  });
  g.drawText('Intensity (norm.)', 844, (y0 + y1) / 2, {
    align: 'center',
    size: 13,
    weight: '600',
    rotateDeg: -90,
  });
  g.drawText('2D Spectroscopy Dispersion Map (Viridis)', (x0 + x1) / 2, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderGroupedBars(g: DrawBackend): void {
  const x0 = 110;
  const x1 = 790;
  const y0 = 76;
  const y1 = 456;
  const toPxY = (val: number) => y1 - (val / 100) * (y1 - y0);

  for (let y = 0; y <= 100; y += 20) {
    const py = toPxY(y);
    g.drawLine(x0, py, x1, py, '#E2E8F0', 1);
    g.drawLine(x0 - 6, py, x0, py, '#0F172A', 1.4);
    g.drawText(String(y), x0 - 12, py, { align: 'right', size: 13 });
  }

  const groupWidth = (x1 - x0) / GROUPED_BAR_DATA.length;
  const barWidth = 36;
  const barGap = 10;

  GROUPED_BAR_DATA.forEach((d, idx) => {
    const center = x0 + (idx + 0.5) * groupWidth;
    const cTop = toPxY(d.control);
    const tTop = toPxY(d.treated);

    g.fillRect(center - barWidth - barGap / 2, cTop, barWidth, y1 - cTop, '#0072B2');
    g.fillRect(center + barGap / 2, tTop, barWidth, y1 - tTop, '#009E73');
    g.drawText(d.category, center, y1 + 22, { align: 'center', size: 13, weight: '600' });
  });

  // Axes L-frame
  g.drawLine(x0, y0, x0, y1, '#0F172A', 1.8);
  g.drawLine(x0, y1, x1, y1, '#0F172A', 1.8);

  // Legend
  g.fillRect(610, 82, 166, 56, '#FFFFFF', 0.95);
  g.strokeRect(610, 82, 166, 56, '#CBD5E1', 1);
  g.fillRect(624, 94, 16, 12, '#0072B2');
  g.drawText('Control', 650, 100, { size: 12, weight: '600' });
  g.fillRect(624, 114, 16, 12, '#009E73');
  g.drawText('Treated', 650, 120, { size: 12, weight: '600' });

  g.drawText('Yield (%)', 36, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    rotateDeg: -90,
  });
  g.drawText('Grouped Sample Yield Comparison', (x0 + x1) / 2, 32, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderPolarPattern(g: DrawBackend): void {
  const cx = 340;
  const cy = 320;
  const maxR = 240;

  // Concentric rings r = 2, 4, 6, 8, 10
  for (const rVal of [2, 4, 6, 8, 10]) {
    const rPx = (rVal / 10) * maxR;
    g.strokeCircle(cx, cy, rPx, rVal === 10 ? '#0F172A' : '#CBD5E1', rVal === 10 ? 1.8 : 1);
    g.drawText(String(rVal), cx + rPx + 6, cy - 10, { size: 11, color: '#475569' });
  }

  // Radial spokes every 30 deg
  for (let deg = 0; deg < 360; deg += 30) {
    const rad = (deg * Math.PI) / 180;
    const ex = cx + maxR * Math.cos(rad);
    const ey = cy - maxR * Math.sin(rad);
    g.drawLine(cx, cy, ex, ey, '#CBD5E1', 1);
    const lx = cx + (maxR + 24) * Math.cos(rad);
    const ly = cy - (maxR + 24) * Math.sin(rad);
    g.drawText(`${deg} deg`, lx, ly, { align: 'center', size: 11, color: '#334155' });
  }

  // Radiation pattern curve
  const pts: PixelPoint[] = [];
  for (let deg = 0; deg <= 360; deg += 2) {
    const r = SAMPLE_MODELS.polarPattern(deg);
    const rPx = (r / 10) * maxR;
    const rad = (deg * Math.PI) / 180;
    pts.push({ px: cx + rPx * Math.cos(rad), py: cy - rPx * Math.sin(rad) });
  }
  g.drawPolyline(pts, '#0072B2', 3);

  g.drawText('Polar Anisotropy Radiation Pattern', cx, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderTernaryPhase(g: DrawBackend): void {
  const { A, B, C } = TERNARY_VERTICES;
  const baryToPx = (a: number, b: number, c: number): PixelPoint => ({
    px: (a * A.px + b * B.px + c * C.px) / 100,
    py: (a * A.py + b * B.py + c * C.py) / 100,
  });

  // Interior barycentric grid lines at 20, 40, 60, 80%
  for (const frac of [20, 40, 60, 80]) {
    const rem = 100 - frac;
    const pA1 = baryToPx(frac, rem, 0);
    const pA2 = baryToPx(frac, 0, rem);
    g.drawLine(pA1.px, pA1.py, pA2.px, pA2.py, '#CBD5E1', 1);

    const pB1 = baryToPx(rem, frac, 0);
    const pB2 = baryToPx(0, frac, rem);
    g.drawLine(pB1.px, pB1.py, pB2.px, pB2.py, '#CBD5E1', 1);

    const pC1 = baryToPx(rem, 0, frac);
    const pC2 = baryToPx(0, rem, frac);
    g.drawLine(pC1.px, pC1.py, pC2.px, pC2.py, '#CBD5E1', 1);
  }

  // Outer triangle border
  g.drawPolyline([A, B, C, A], '#0F172A', 2.2);

  // Vertex labels
  g.drawText('Phase A (100%)', A.px, A.py - 22, { align: 'center', size: 13, weight: '700' });
  g.drawText('Phase B (100%)', B.px - 10, B.py + 26, { align: 'center', size: 13, weight: '700' });
  g.drawText('Phase C (100%)', C.px + 10, C.py + 26, { align: 'center', size: 13, weight: '700' });

  // Phase boundary polyline + composition markers
  const boundaryPts = TERNARY_GROUND_TRUTH.slice(0, 8).map((p) => baryToPx(p.a, p.b, p.c));
  g.drawPolyline(boundaryPts, '#D55E00', 2.6);

  for (const p of TERNARY_GROUND_TRUTH) {
    const pt = baryToPx(p.a, p.b, p.c);
    g.fillCircle(pt.px, pt.py, 5.5, '#D55E00');
    g.strokeCircle(pt.px, pt.py, 5.5, '#FFFFFF', 1.2);
  }

  g.drawText('Non-Equilateral Ternary Phase Diagram', g.width / 2, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

function renderDualPanelInset(g: DrawBackend): void {
  const x0 = 105;
  const x1 = 755;
  const y0 = 58;
  const y1 = 478;
  const toPxX = (x: number) => x0 + (x / 50) * (x1 - x0);
  const toPxYLeft = (y: number) => y1 - (y / 10) * (y1 - y0);
  const toPxYRight = (y: number) => y1 - (y / 200) * (y1 - y0);

  for (let x = 0; x <= 50; x += 10) {
    const px = toPxX(x);
    g.drawLine(px, y0, px, y1, '#E2E8F0', 1);
    g.drawLine(px, y1, px, y1 + 6, '#0F172A', 1.4);
    g.drawText(String(x), px, y1 + 20, { align: 'center', size: 13 });
  }
  for (let y = 0; y <= 10; y += 2) {
    const py = toPxYLeft(y);
    g.drawLine(x0, py, x1, py, '#E2E8F0', 1);
    g.drawLine(x0 - 6, py, x0, py, '#0072B2', 1.6);
    g.drawText(String(y), x0 - 12, py, { align: 'right', size: 13, color: '#0072B2' });
  }
  for (let y = 0; y <= 200; y += 40) {
    const py = toPxYRight(y);
    g.drawLine(x1, py, x1 + 6, py, '#D55E00', 1.6);
    g.drawText(String(y), x1 + 12, py, { align: 'left', size: 13, color: '#D55E00' });
  }

  g.strokeRect(x0, y0, x1 - x0, y1 - y0, '#0F172A', 1.8);

  const leftPts: PixelPoint[] = [];
  const rightPts: PixelPoint[] = [];
  for (let i = 0; i <= 150; i++) {
    const x = (i / 150) * 50;
    leftPts.push({ px: toPxX(x), py: toPxYLeft(SAMPLE_MODELS.dualLogistic(x)) });
    rightPts.push({ px: toPxX(x), py: toPxYRight(SAMPLE_MODELS.dualLorentzian(x)) });
  }
  g.drawPolyline(leftPts, '#0072B2', 3);
  g.drawPolyline(rightPts, '#D55E00', 3, true);

  g.drawText('Temperature (K)', (x0 + x1) / 2, 526, { align: 'center', size: 14, weight: '600' });
  g.drawText('Conductance (mS)', 32, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    color: '#0072B2',
    rotateDeg: -90,
  });
  g.drawText('Susceptibility (emu/mol)', 826, (y0 + y1) / 2, {
    align: 'center',
    size: 14,
    weight: '600',
    color: '#D55E00',
    rotateDeg: -90,
  });
  g.drawText('Dual-Y Logistic Transition and Lorentzian Susceptibility', (x0 + x1) / 2, 26, {
    align: 'center',
    size: 15,
    weight: '700',
  });
}

/**
 * Procedurally render one of the 8 built-in publication-grade ground-truth scientific figures.
 */
export function generateSampleImage(sampleId: SampleId): {
  definition: SamplePlotDefinition;
  dataUrl: string;
  imageData: ImageData;
} {
  const definition = SAMPLE_CATALOG.find((s) => s.id === sampleId);
  if (!definition) {
    throw new Error(`Unknown sample plot ID: ${sampleId}`);
  }

  const backend = createDrawBackend(definition.width, definition.height);
  switch (sampleId) {
    case 'xy-multicurve':
      renderXyMulticurve(backend);
      break;
    case 'loglog-errorbars':
      renderLogLogErrorBars(backend);
      break;
    case 'skewed-photo':
      renderSkewedPhoto(backend);
      break;
    case 'heatmap-spectroscopy':
      renderHeatmapSpectroscopy(backend);
      break;
    case 'grouped-bars':
      renderGroupedBars(backend);
      break;
    case 'polar-pattern':
      renderPolarPattern(backend);
      break;
    case 'ternary-phase':
      renderTernaryPhase(backend);
      break;
    case 'dual-panel-inset':
      renderDualPanelInset(backend);
      break;
  }

  const { dataUrl, imageData } = backend.finalize();
  return { definition, dataUrl, imageData };
}
