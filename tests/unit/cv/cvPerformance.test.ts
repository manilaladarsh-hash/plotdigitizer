import { describe, expect, it } from 'vitest';
import type { AxisSystem, ColorFilterConfig, ExtractionParams, PixelPoint, RgbColor } from '../../../src/types/domain.ts';
import {
  BITMAP_5X7_FONT,
  autoCalibrateWithOcrSync,
  detectPlotBoxSync,
  detectPlotPanelsSync,
  extractPaletteSync,
  guidedTraceSync,
  runExtractionSync,
} from '../../../src/core/cv/index.ts';
import {
  classifyCompiledPixel,
  colorDistance,
  compileColorFilter,
  matchesCompiledFilter,
} from '../../../src/core/cv/colorSpace.ts';

function paintRect(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  c: RgbColor,
): void {
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(w - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(h - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) {
    const row = y * w;
    for (let x = xa; x <= xb; x++) {
      const off = (row + x) * 4;
      rgba[off] = c.r;
      rgba[off + 1] = c.g;
      rgba[off + 2] = c.b;
      rgba[off + 3] = 255;
    }
  }
}

function strokeRect(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  c: RgbColor,
  t = 2,
): void {
  paintRect(rgba, w, h, x0, y0, x1, y0 + t - 1, c);
  paintRect(rgba, w, h, x0, y1 - t + 1, x1, y1, c);
  paintRect(rgba, w, h, x0, y0, x0 + t - 1, y1, c);
  paintRect(rgba, w, h, x1 - t + 1, y0, x1, y1, c);
}

function paintDisc(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  c: RgbColor,
): void {
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const off = (row + x) * 4;
        rgba[off] = c.r;
        rgba[off + 1] = c.g;
        rgba[off + 2] = c.b;
        rgba[off + 3] = 255;
      }
    }
  }
}

function drawText5x7(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  text: string,
  xStart: number,
  yStart: number,
  scale: number,
  c: RgbColor,
): void {
  let cx = Math.round(xStart);
  for (const ch of text) {
    const bmp = BITMAP_5X7_FONT[ch as keyof typeof BITMAP_5X7_FONT];
    if (bmp) {
      for (let r = 0; r < bmp.length; r++) {
        const rowStr = bmp[r]!;
        for (let col = 0; col < rowStr.length; col++) {
          if (rowStr[col] === '1') {
            paintRect(
              rgba,
              w,
              h,
              cx + col * scale,
              Math.round(yStart) + r * scale,
              cx + (col + 1) * scale - 1,
              Math.round(yStart) + (r + 1) * scale - 1,
              c,
            );
          }
        }
      }
    }
    cx += 6 * scale;
  }
}

function build1000x800Plot(): {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  plotPoly: PixelPoint[];
  blue: RgbColor;
  red: RgbColor;
  green: RgbColor;
} {
  const width = 1000;
  const height = 800;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);

  const black: RgbColor = { r: 20, g: 24, b: 32 };
  const blue: RgbColor = { r: 0, g: 114, b: 178 };
  const red: RgbColor = { r: 213, g: 94, b: 0 };
  const green: RgbColor = { r: 0, g: 158, b: 115 };
  const gray: RgbColor = { r: 160, g: 160, b: 160 };

  // Outer spines: [110..930] x [60..700]
  strokeRect(rgba, width, height, 110, 60, 930, 700, black, 2);

  // Bordered legend box inside plot: [710..905] x [85..185]
  strokeRect(rgba, width, height, 710, 85, 905, 185, gray, 2);
  paintRect(rgba, width, height, 725, 108, 755, 112, blue);
  drawText5x7(rgba, width, height, '100', 768, 102, 2, black);
  paintRect(rgba, width, height, 725, 145, 755, 149, red);
  drawText5x7(rgba, width, height, '200', 768, 139, 2, black);

  // 25 scatter dots (red) + crossing blue spline right over some dots
  for (let i = 0; i < 25; i++) {
    const cx = 150 + i * 30;
    const cy = 420 - 150 * Math.sin((i / 24) * Math.PI * 1.6);
    paintDisc(rgba, width, height, cx, cy, 6, red);
  }

  // Smooth blue spline (4px thick) crossing right through the scatter dots
  for (let x = 135; x <= 905; x++) {
    const t = (x - 135) / 770;
    const y = 420 - 150 * Math.sin(t * Math.PI * 1.6);
    paintDisc(rgba, width, height, x, y, 2.2, blue);
  }

  // Crossing green curve (3.5px thick)
  for (let x = 135; x <= 905; x++) {
    const t = (x - 135) / 770;
    const y = 260 + 260 * t + 60 * Math.cos(t * Math.PI * 3);
    paintDisc(rgba, width, height, x, y, 2.0, green);
  }

  // Inset calibrated tick polygon (triggers expandToEnclosingSpineBox!)
  const plotPoly: PixelPoint[] = [
    { px: 135, py: 85 },
    { px: 905, py: 85 },
    { px: 905, py: 675 },
    { px: 135, py: 675 },
  ];

  return { rgba, width, height, plotPoly, blue, red, green };
}

function build1000x800TwoPanelOcr(): { rgba: Uint8ClampedArray; width: number; height: number } {
  const width = 1000;
  const height = 800;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  const black: RgbColor = { r: 15, g: 23, b: 42 };

  const panels = [
    { x0: 90, y0: 70, x1: 460, y1: 660 },
    { x0: 560, y0: 70, x1: 930, y1: 660 },
  ];

  for (const p of panels) {
    strokeRect(rgba, width, height, p.x0, p.y0, p.x1, p.y1, black, 2);
    // X ticks: 0, 5, 10
    const xTicks = [
      { frac: 0, label: '0' },
      { frac: 0.5, label: '5' },
      { frac: 1, label: '10' },
    ];
    for (const t of xTicks) {
      const tx = Math.round(p.x0 + t.frac * (p.x1 - p.x0));
      paintRect(rgba, width, height, tx, p.y1, tx + 1, p.y1 + 6, black);
      drawText5x7(rgba, width, height, t.label, tx - t.label.length * 6, p.y1 + 14, 2, black);
    }
    // Y ticks: 0, 50, 100
    const yTicks = [
      { frac: 1, label: '0' },
      { frac: 0.5, label: '50' },
      { frac: 0, label: '100' },
    ];
    for (const t of yTicks) {
      const ty = Math.round(p.y0 + t.frac * (p.y1 - p.y0));
      paintRect(rgba, width, height, p.x0 - 6, ty, p.x0, ty + 1, black);
      drawText5x7(rgba, width, height, t.label, p.x0 - 12 - t.label.length * 12, ty - 7, 2, black);
    }
  }

  return { rgba, width, height };
}

const dummyAxis: AxisSystem = {
  id: 'ax',
  name: 'XY',
  plotType: 'xy',
  calibrationModel: 'affine',
  pins: [],
  xScale: { type: 'linear', label: 'X' },
  yScale: { type: 'linear', label: 'Y' },
  quality: { isValid: true, warnings: [] },
};

function makeParams(
  algorithm: ExtractionParams['algorithm'],
  swatch: RgbColor,
  threshold = 22,
  metric: ColorFilterConfig['metric'] = 'lab76',
): ExtractionParams {
  return {
    algorithm,
    colorFilter: {
      mode: 'foreground',
      metric,
      swatches: [swatch],
      threshold,
    },
    dxPx: 8,
    dyPx: 8,
    stepUnit: 'px',
    minBlobAreaPx: 10,
    maxBlobAreaPx: 1500,
    minCircularity: 0.35,
    templateThreshold: 0.7,
    maxDashGapPx: 20,
    smoothWindow: 3,
    clipToPlotBox: true,
    plotBoxMarginPx: 0,
    detectErrorBars: false,
  };
}

describe('CV Engine Performance Benchmark & Exactness', () => {
  it('benchmarks 1000x800 CV operations and checks accuracy', () => {
    const plot = build1000x800Plot();
    const twoPanel = build1000x800TwoPanelOcr();

    // 1. Cold extraction (lab76 x-step)
    const tCold0 = performance.now();
    const coldRes = runExtractionSync(
      plot.rgba,
      plot.width,
      plot.height,
      null,
      makeParams('x-step', plot.blue, 22, 'lab76'),
      dummyAxis,
      plot.plotPoly,
    );
    const coldMs = performance.now() - tCold0;
    expect(coldRes.points.length).toBeGreaterThan(50);

    // 1b. Cold extraction (ciede2000 x-step on a fresh copy)
    const rgbaCopy2000 = new Uint8ClampedArray(plot.rgba);
    const tCold2000 = performance.now();
    const cold2000Res = runExtractionSync(
      rgbaCopy2000,
      plot.width,
      plot.height,
      null,
      makeParams('x-step', plot.blue, 20, 'ciede2000'),
      dummyAxis,
      plot.plotPoly,
    );
    const cold2000Ms = performance.now() - tCold2000;
    expect(cold2000Res.points.length).toBeGreaterThan(50);

    // 2. Repeat slider-drag extraction (10 consecutive drags varying threshold)
    const tDrag0 = performance.now();
    let dragPts = 0;
    for (let i = 0; i < 10; i++) {
      const r = runExtractionSync(
        plot.rgba,
        plot.width,
        plot.height,
        null,
        makeParams('x-step', plot.blue, 14 + i * 2, 'lab76'),
        dummyAxis,
        plot.plotPoly,
      );
      dragPts += r.points.length;
    }
    const repeatDragAvgMs = (performance.now() - tDrag0) / 10;
    expect(dragPts).toBeGreaterThan(500);

    // 3. Blob markers on spline-over-dots
    const tBlob0 = performance.now();
    const blobRes = runExtractionSync(
      plot.rgba,
      plot.width,
      plot.height,
      null,
      makeParams('blob-markers', plot.red, 24, 'lab76'),
      dummyAxis,
      plot.plotPoly,
    );
    const blobMs = performance.now() - tBlob0;
    expect(blobRes.points.length).toBeGreaterThanOrEqual(20);

    // 4. Skeleton ridge on crossing curves
    const tSkel0 = performance.now();
    const skelRes = runExtractionSync(
      plot.rgba,
      plot.width,
      plot.height,
      null,
      makeParams('skeleton-ridge', plot.green, 24, 'lab76'),
      dummyAxis,
      plot.plotPoly,
    );
    const skelMs = performance.now() - tSkel0;
    expect(skelRes.points.length).toBeGreaterThan(40);

    // 3b. Warm repeat blob-markers & skeleton-ridge (steady-state JIT & pooled buffers)
    const tBlobWarm0 = performance.now();
    for (let i = 0; i < 5; i++) {
      runExtractionSync(
        plot.rgba,
        plot.width,
        plot.height,
        null,
        makeParams('blob-markers', plot.red, 20 + i, 'lab76'),
        dummyAxis,
        plot.plotPoly,
      );
    }
    const blobWarmAvgMs = (performance.now() - tBlobWarm0) / 5;

    const tSkelWarm0 = performance.now();
    for (let i = 0; i < 5; i++) {
      runExtractionSync(
        plot.rgba,
        plot.width,
        plot.height,
        null,
        makeParams('skeleton-ridge', plot.green, 20 + i, 'lab76'),
        dummyAxis,
        plot.plotPoly,
      );
    }
    const skelWarmAvgMs = (performance.now() - tSkelWarm0) / 5;

    // 5. extractPaletteSync
    const tPal0 = performance.now();
    const palRes = extractPaletteSync(plot.rgba, plot.width, plot.height, null, 8);
    const palMs = performance.now() - tPal0;
    expect(palRes.swatches.length).toBeGreaterThanOrEqual(3);

    // 6. autoCalibrateWithOcrSync (cold Panel 0, then cached switch Panel 1 -> Panel 0)
    const tOcrCold0 = performance.now();
    const ocr0 = autoCalibrateWithOcrSync(twoPanel.rgba, twoPanel.width, twoPanel.height, 0);
    const ocrColdMs = performance.now() - tOcrCold0;
    expect(ocr0.panels.length).toBe(2);

    const tOcrSwitch0 = performance.now();
    const ocr1 = autoCalibrateWithOcrSync(twoPanel.rgba, twoPanel.width, twoPanel.height, 1);
    const ocr0Again = autoCalibrateWithOcrSync(twoPanel.rgba, twoPanel.width, twoPanel.height, 0);
    const ocrSwitchAvgMs = (performance.now() - tOcrSwitch0) / 2;
    expect(ocr1.plotBox).not.toBeNull();
    expect(ocr0Again.plotBox).not.toBeNull();

    // 7. detectPlotBoxSync (cold & cached)
    const tBoxCold0 = performance.now();
    const box1 = detectPlotBoxSync(plot.rgba, plot.width, plot.height);
    const boxColdMs = performance.now() - tBoxCold0;
    const tBoxWarm0 = performance.now();
    const box2 = detectPlotBoxSync(plot.rgba, plot.width, plot.height);
    const boxWarmMs = performance.now() - tBoxWarm0;
    expect(box1).not.toBeNull();
    expect(box2).not.toBeNull();

    // 8. detectPlotPanelsSync cached repeat
    const tPanWarm0 = performance.now();
    const pan2 = detectPlotPanelsSync(twoPanel.rgba, twoPanel.width, twoPanel.height);
    const panWarmMs = performance.now() - tPanWarm0;
    expect(pan2.length).toBe(2);

    // 9. guidedTraceSync
    const tGuide0 = performance.now();
    const guideRes = guidedTraceSync(
      plot.rgba,
      plot.width,
      plot.height,
      [
        { px: 140, py: 420 },
        { px: 890, py: 420 - 150 * Math.sin(((890 - 135) / 770) * Math.PI * 1.6) },
      ],
      plot.blue,
      { r: 255, g: 255, b: 255 },
      10,
      160,
    );
    const guideMs = performance.now() - tGuide0;
    expect(guideRes.resampledPoints.length).toBeGreaterThan(20);

    console.log(
      [
        '=== CV 1000x800 BENCHMARK ===',
        `cold x-step (lab76):       ${coldMs.toFixed(2)} ms`,
        `cold x-step (ciede2000):   ${cold2000Ms.toFixed(2)} ms`,
        `repeat drag avg (lab76):   ${repeatDragAvgMs.toFixed(2)} ms`,
        `blob-markers (dots+curve): ${blobMs.toFixed(2)} ms (warm repeat: ${blobWarmAvgMs.toFixed(2)} ms, ${blobRes.points.length} pts)`,
        `skeleton-ridge:            ${skelMs.toFixed(2)} ms (warm repeat: ${skelWarmAvgMs.toFixed(2)} ms, ${skelRes.points.length} pts)`,
        `extractPaletteSync:        ${palMs.toFixed(2)} ms`,
        `autoCalibrateOcr cold:     ${ocrColdMs.toFixed(2)} ms`,
        `autoCalibrateOcr switch:   ${ocrSwitchAvgMs.toFixed(2)} ms`,
        `detectPlotBox cold/warm:   ${boxColdMs.toFixed(2)} / ${boxWarmMs.toFixed(2)} ms`,
        `detectPlotPanels warm:     ${panWarmMs.toFixed(2)} ms`,
        `guidedTraceSync:           ${guideMs.toFixed(2)} ms`,
      ].join('\n'),
    );
  });

  it('guarantees bit-for-bit identical 15-bit LUT matches across all 5 metrics, modes, and adversarial edge colors', () => {
    const swatchSets: RgbColor[][] = [
      [
        { r: 0, g: 114, b: 178 }, // blue (~275 deg region for CIEDE2000)
        { r: 213, g: 94, b: 0 },
      ],
      [
        { r: 30, g: 40, b: 220 }, // deep royal blue (RT peak in CIEDE2000)
        { r: 245, g: 245, b: 245 }, // near-white (background mode stress)
      ],
      [{ r: 12, g: 12, b: 12 }], // dark neutral ink
    ];
    const metrics: ColorFilterConfig['metric'][] = ['rgb', 'lab76', 'ciede2000', 'oklab', 'hsv'];
    const modes: ColorFilterConfig['mode'][] = ['foreground', 'background'];

    // Deterministic PRNG for reproducible stress testing across RGB cube + boundary colors
    let seed = 0x12345678;
    const nextByte = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 24) & 255;
    };

    let checked = 0;
    for (const swatches of swatchSets) {
      for (const metric of metrics) {
        for (const mode of modes) {
          const thresh = metric === 'rgb' ? 45 : 20;
          const compiled = compileColorFilter({
            mode,
            metric,
            swatches,
            threshold: thresh,
          });

          for (let i = 0; i < 1200; i++) {
            // Mix pure random RGB, cube corners (multiples of 8 / +7), gray axis, and near-swatch perturbations
            let r: number;
            let g: number;
            let b: number;
            if (i < 200) {
              const sw = swatches[i % swatches.length]!;
              r = Math.max(0, Math.min(255, sw.r + ((nextByte() % 41) - 20)));
              g = Math.max(0, Math.min(255, sw.g + ((nextByte() % 41) - 20)));
              b = Math.max(0, Math.min(255, sw.b + ((nextByte() % 41) - 20)));
            } else if (i < 320) {
              const v = nextByte();
              r = v;
              g = v;
              b = v;
            } else {
              r = nextByte();
              g = nextByte();
              b = nextByte();
            }
            const a = i % 10 === 0 ? nextByte() : 255;

            // Compute ground-truth reference via uncached scalar `colorDistance`
            let pr = r;
            let pg = g;
            let pb = b;
            if (a < 255) {
              const f = a / 255;
              pr = Math.round(r * f + 255 * (1 - f));
              pg = Math.round(g * f + 255 * (1 - f));
              pb = Math.round(b * f + 255 * (1 - f));
            }
            let exactDist = Infinity;
            for (const sw of swatches) {
              const d = colorDistance({ r: pr, g: pg, b: pb }, sw, metric);
              if (d < exactDist) exactDist = d;
            }
            const exactMatch = mode === 'foreground' ? exactDist <= thresh : exactDist >= thresh;

            // 1. Verify 15-bit LUT fast path `classifyCompiledPixel`
            const classified = classifyCompiledPixel(r, g, b, a, compiled);
            const fastMatch = classified >= 0;
            if (fastMatch !== exactMatch) {
              throw new Error(
                `LUT match mismatch (${metric}/${mode}): rgba(${r},${g},${b},${a}) exact=${exactMatch}(${exactDist}) fast=${fastMatch}(${classified})`,
              );
            }
            if (exactMatch && Math.abs(classified - exactDist) >= 1e-4) {
              throw new Error(
                `LUT dist mismatch (${metric}/${mode}): rgba(${r},${g},${b},${a}) exact=${exactDist} fast=${classified}`,
              );
            }

            // 2. Verify `matchesCompiledFilter` API parity
            const legacy = matchesCompiledFilter(r, g, b, a, compiled);
            if (legacy.match !== exactMatch || Math.abs(legacy.distance - exactDist) >= 1e-4) {
              throw new Error(
                `matchesCompiledFilter mismatch (${metric}/${mode}): rgba(${r},${g},${b},${a}) exact=${exactMatch}(${exactDist}) legacy=${legacy.match}(${legacy.distance})`,
              );
            }
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(swatchSets.length * metrics.length * modes.length * 1200);
  });
});
