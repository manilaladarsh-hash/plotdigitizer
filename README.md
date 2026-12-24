# PlotDigitizer

Local-first scientific figure digitization workbench built with React, TypeScript, Vite, Tailwind CSS, and off-thread Web Worker computer vision.

Everything runs locally in your browser — zero cloud uploads, zero accounts, zero paywalls.

## Highlights

- **100% Local Tick-Label OCR & 1-Click Auto-Digitize**: Automatically locates plot boxes (and multi-panel subplots), reads printed X/Y tick labels (integers, decimals, negatives, `1e-3`, `10^-1`, and rendered superscripts like `10²`), detects linear vs `log10` scales via RANSAC, and extracts curves or scatter series in one click.
- **10 Calibration Models with Exact Forward & Inverse Math**:
  - 2D X-Y (6-DOF affine, 8-DOF Normalized DLT planar homography with Levenberg-Marquardt refinement for tilted/photographed plots, piecewise broken axes, Dual-Y sharing, and 8 axis scales: `linear`, positive & negative `log10`/`ln`/`log2`, `symlog`, UTC `date`, `reciprocal`, `power`)
  - 2D Heatmap / Colorbar LUT (`Oklab` / `CIELAB` continuous lookup with monotonicity audit, 2D grids, and 1D intensity line cuts)
  - Bar / Histogram, Polar, true 3-vertex barycentric Ternary, Map, Image measurements, Pie / Donut, Radar, and Circular Chart Recorder
- **Effortless Automatic & Manual Extraction**:
  - Smart 1-click ink classification: click any curve, scatter dot, or bar on the figure to auto-select the right algorithm and marker size.
  - 1-click **Trace all curves** multi-series extraction, **CIELAB ΔE76 / CIEDE2000 / Oklab / HSV / RGB** filtering, crossing-curve skeleton tracer, Dijkstra guided trace, whisker-stripped scatter blob detection, automatic asymmetric error-bar detection, legend-aware grid removal, and Ink Check QA.
  - Dedicated **Manual** mode with cursor-following frosted glass magnifier, core-aware sub-pixel magnetic snap, instant error-bar probing, `Shift + Drag` marquee selection, and swipe point eraser.
- **Built-In Analysis, Verification & Interop**:
  - 1-click **Auto-fit** (parsimonious AIC/Adj-R² selection across 7 models: Linear, Polynomial, Exponential, Power, Gaussian, Lorentzian, Logistic) with parameter `± SE`, `R²`, `RMSE`, residuals, Trapezoidal/Simpson quadrature, Savitzky-Golay differentiation, and PCHIP / Natural Cubic Spline interpolation.
  - Local high-DPI (150/300/600 DPI) PDF figure cropper, clipboard paste (`Ctrl+V`), quota-safe session recovery, and 8 built-in ground-truth scientific samples.
  - Pure-TypeScript exports: formula-safe CSV/TSV, Excel (`.xlsx`), MATLAB Level 5 (`.mat`), runnable Python/Matplotlib, MATLAB, R/ggplot2, LaTeX/PGFPlots, OriginLab ASCII, SVG, native `.pdproj.json`, and bidirectional WebPlotDigitizer v4.2 `.json` / `.tar.gz` archives.

## Local Development

```bash
npm install
npm run dev
```

## Verification

```bash
npm run typecheck
npm run test
npm run build
npm run test:e2e
```
