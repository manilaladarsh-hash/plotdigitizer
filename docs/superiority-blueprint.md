# PlotDigitizer: Product, Visual Design & Technical Superiority Blueprint (Reconciled v2.0)

**Status**: Final Reconciled Architecture & Phase 2 Step 0 Specification  
**Target**: Rebuild and dramatically surpass `https://automeris.io/` (Automeris / WebPlotDigitizer v5.5.1)  
**Workspace**: `c:\Drive 1\Antigravity Projects\PlotDigitizer`  
**RE Reconciliation Source**: Reconciled against `re-evidence/engine-and-algorithms.md` (WPD v5.5.1 `wpd.min.js` 678 KB / 242 modules + `templateMatcherWorker.js`, v4.8 archive, and SvelteKit portal).

---

## 1. Executive Vision & Local Environment Readiness

### 1.1 Product Positioning

**PlotDigitizer** is a precision, local-first scientific data extraction workbench and documentation portal delivering **100% functional parity with Automeris WebPlotDigitizer v5.5.1** while resolving all 9 concrete mathematical, computer-vision, and architectural defects identified in reverse engineering and adding next-generation scientific capabilities:

- **100% Local-First & Private**: Zero cloud uploads, zero telemetry pings (`/api/analytics`), zero `eval()` script injection, zero accounts or paywalls. All CV, PDF cropping, homography calibration, colorbar LUT extraction, and Levenberg-Marquardt curve fitting execute locally in-browser via Canvas + dedicated Web Workers.
- **All 10 Plot Calibration Systems + Exact Bi-Directional `dataToPixel` Inverse**: Full support for `xy` (including 4+ pt **direct 8-DOF planar homography**, classic 6-DOF tilted affine, **piecewise broken axes**, **positive & negative log10**, linear/ln/log2/symlog/date/reciprocal/power, and Dual-Y), `bar`, `polar`, `ternary`, `map`, `image`, `pie` (elliptical/donut), `radar`, `circular-chart`, and `heatmap`. Every single axis type implements exact `pixelToData` **and** `dataToPixel` inverse (fixing WPD's 5 unimplemented inverse stubs), live warped grid overlay, and calibration residual telemetry.
- **Off-Thread Perceptual Computer Vision**: Every extraction and CV routine (CIELAB `ΔE76`/`CIEDE2000`, Oklab, HSV, RGB, Guided Trace Dijkstra, Skeleton/Curve Tracker BIC crossing resolver, Template Matcher NCC w/ SAT + NMS + parabolic sub-pixel peak, Marker Finder & Magnetic Snap, Area Fill Porter-Duff alpha unmixing, Heatmap Oklab LUT + 1D RANSAC grid, Pie Wedges, Radar Vertices, Bar/Histogram Fourier period detector, Grid Removal directional inpaint, Error-Bar & Box-Plot detectors, Auto Plot-Box, Ink-Check QA) runs **off the main thread** in a unified Web Worker with `Transferable` buffers, real-time live preview before commit, and pure `Uint8Array` union/subtract masks (eliminating WPD's main-thread freezes and XOR mask overlap holes).
- **Scientific Analysis, Verification & Pure-TS Exports**: Unified Undo/Redo covering axes + datasets + masks + measurements, editable data table with non-destructive exclusions & uncertainty semantics, in-place verification overlay + built-in publication Verification Chart with residuals, 7-model Levenberg-Marquardt nonlinear curve fitting, Trapezoidal/Simpson calculus, Savitzky-Golay differentiation, true non-uniform Cubic Spline / PCHIP resampling, and pure-TS exporters for CSV (formula-injection safe), TSV, `.xlsx`, MATLAB Level 5 `.mat`, Python/Matplotlib `.py`, R/ggplot2 `.R`, LaTeX/PGFPlots `.tex`, OriginLab ASCII, SVG, native `.pdproj.json`, and bidirectional WPD `version: [4, 2]` `.json` & USTAR `.tar`/`.tar.gz`.

### 1.2 Verified Local Toolchain Readiness

| Tool | Verified Version | Notes |
| :--- | :--- | :--- |
| Git | `2.55.0.windows.3` | Clean `main` repository initialized with `.gitignore` |
| Node.js | `v26.15.1` | Vite 6 + React 19 + TypeScript 5.8 + Vitest |
| npm | `11.5.2` | Workspace package management |
| Python | `3.13.14` | Available for optional verification scripts |
| Playwright (Node) | `1.64.1` | Available via `npx` + `@playwright/test` |

---

## 2. Visual Direction & Design System (`gemini-frontend-design` + `scientific-visualization`)

### 2.1 Aesthetic Identity: Precision Optical Metrology

Drawn from precision optical metrology instruments (Zeiss optical comparators, stage micrometers, drafting tables, calibrated darkroom benches). Zero warm-beige/terracotta clichés and zero dark-neon-purple tropes.

#### Dual Calibrated Theme Tokens (`src/styles/tokens.css`)

| Token | Optical Studio (Light) | Optical Darkroom (Dark) | Contrast & Role |
| :--- | :--- | :--- | :--- |
| `--bg-ground` | `#F7F9FB` | `#0B0F14` | Primary page background |
| `--bg-surface` | `#FFFFFF` | `#121821` | Panels, header, tables, dialogs |
| `--bg-well` | `#E8EEF5` | `#070A0E` | Recessed canvas bench well |
| `--bg-subtle` | `#EEF2F7` | `#1A2230` | Segmented tracks, hover fills, row striping |
| `--border-hairline` | `#D5DEE8` | `#243041` | `1px` structural dividers |
| `--border-strong` | `#94A3B8` | `#3E4F66` | Active borders, input focus frames |
| `--ink-primary` | `#0F172A` | `#F1F5F9` | Primary headings, labels, values (`> 15:1`) |
| `--ink-secondary` | `#475569` | `#94A3B8` | Supporting text, units, table headers (`> 6.4:1`) |
| `--accent` | `#0057B8` | `#4DA3FF` | International Optical Cobalt (`6.8:1` on white; `#07111E` ink on dark fill) |
| `--accent-hover` | `#004494` | `#74B9FF` | Interactive CTA hover |
| `--status-verified` | `#0E7C5B` | `#34D399` | Calibrated lock / low residual (`> 5.1:1`) |
| `--status-warn` | `#B45309` | `#FBBF24` | Skew alert / non-zero baseline / ambiguous LUT (`> 5.0:1`) |
| `--status-error` | `#B91C1C` | `#F87171` | Invalid domain / high residual / destructive (`> 6.4:1`) |

#### Redundant Scientific Data-Series Palette (`scientific-visualization`)
Every dataset uses WCAG-audited **Okabe-Ito on White** extended with **Paul Tol Muted**, ALWAYS paired redundantly with marker shape + line dash so color is never the sole visual encoding (WCAG SC 1.4.1):
1. `#0072B2` + `circle` + `solid`
2. `#D55E00` + `square` + `dashed`
3. `#009E73` + `triangle` + `dash-dot`
4. `#CC79A7` + `diamond` + `dotted`
5. `#000000` (`#F1F5F9` in Darkroom overlay) + `cross` + `solid`
6. `#332288` + `plus` + `dashed`
7. `#882255` + `triangle-down` + `dash-dot`
8. `#44AA99` + `star` + `dotted`

All canvas pins, reticles, and extracted points use **dual-stroke contrast halos** (`1.5px` high-contrast outer ring + `1.5px` core stroke).

### 2.2 Typography Discipline (2 Font Families, 3-Size Portal Body Hierarchy)

- **Font 1 (`--font-sans`)**: `'IBM Plex Sans', system-ui, -apple-system, sans-serif` (weights `400, 500, 600, 700`), with `font-variant-numeric: tabular-nums` on all numeric readouts, coordinates, and tables.
- **Font 2 (`--font-mono`)**: `'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace` (weights `400, 500`) — strictly scoped to runnable code exports and mathematical fit equations.
- **Scale**:
  - Exempt above-the-fold portal `<h1>` (`clamp(3rem, 6.2vw, 5.25rem)`, `line-height: 0.96`, `letter-spacing: -0.035em`) and navbar wordmark (`1.125rem`, weight `700`).
  - Portal body sizes (strictly 3): `--text-heading: 1.75rem`, `--text-body: 1rem` (prose, lists, and `<h3>` differentiated via `font-weight: 600`), `--text-sm: 0.875rem` (never `< 13px` above the fold).
  - Studio-only dense 4th compact step (scoped strictly to `.studio-root`): `--text-xs: 0.75rem` (`tabular-nums`) for high-density coordinate tables and optical loupe readouts.
- **Casing & Copy**: Strict sentence case on all UI controls and table headers. Zero em-dashes (`—`) or spaced en-dashes (` – `) in UI copy.

### 2.3 Opening Screens & Anti-Pattern Bans

- **Portal (`/`)**: Single-line borderless header (`y = 0` bleed), monumental centered benefit-led `<h1>` (whole sentence, no `<br><em>` italic split, zero eyebrow kicker), `<= 25` words supporting copy, single primary CTA (`Open Studio`), and wide immediate above-the-fold drop/paste + sample launch workbench. Zero 50/50 split hero, zero bottom 3–4 KPI stat strip, zero decorative chips/badges/pills of any shape, zero nested card-in-card cages, zero button walls, zero decorative `01`/`02` prefixes, zero fake `LIVE`/`SCROLL` cues, zero `transition: all`.
- **Studio (`/studio`)**: Opens directly into a `100dvh` instrument workbench: 44px top instrument bar, 52px left segmented tool rail, central GPU-smooth multi-layer canvas stage, right docked inspector with persistent `180×180px` Optical Loupe + segmented tabs (`Calibrate` | `Extract` | `Heatmap` | `Datasets` | `Measure`), and bottom collapsible Data Table + Publication Verification Chart & Curve-Fit split drawer.

---

## 3. Complete 10-Mode Calibration & Mathematics Specification (`src/core/calibration/`)

Every axis mode MUST implement both `pixelToData` AND exact `dataToPixel` inverse, plus `computeCalibrationQuality` and `generateGridOverlay`:

1. **`xy` (`XYAxes`)**:
   - **6-DOF Affine / Tilted 4-point** (`X1, X2, Y1, Y2`, `noRotation` option) **AND** **8-DOF 4+ point Planar Homography** (Hartley-normalized DLT via $9\times 9$ Jacobi SVD + damped Gauss-Newton/LM reprojection refinement for $N > 4$) directly inside the coordinate transform — zero destructive pre-warp blur!
   - **Axis Scales**: `linear`, `log10` (**supporting both positive and strictly negative ranges without sign loss**), `ln`, `log2`, `symlog` (explicit `linthresh`, `linscale`), `date` (UTC ISO-8601 / `yyyy/mm/dd hh:mm:ss.frac`), `reciprocal` (`1/x`), `power` (`x^p`).
   - **Piecewise Broken Axes**: Optional `breaks: { x: AxisBreakSegment[], y: AxisBreakSegment[] }` partitioning scaled coordinates at exact inter-segment midpoints, invertible in `dataToPixel`.
   - **Dual-Y / Multi-Axes**: Unlimited `AxisSystem` instances per image; `sharedXAxisId` / `secondaryOf` links secondary Y-axes to a primary X calibration with scientific-visualization dual-axis disclosure.
   - **Diagnostics**: Axis orthogonality error (`deg`), perspective keystone factor, RMS pixel & relative reprojection errors, and live warped major/minor coordinate grid projected through `dataToPixel`.
2. **`bar` (`BarAxes`)**: 2-point baseline & reference (`vertical` | `horizontal`, `linear` | `log10`, `isRotated`), orthogonal projection, explicit `nonZeroBaselineWarning` audit, plus exact `dataToPixel(categoryPosPx, value)` inverse.
3. **`polar` (`PolarAxes`)**: Origin $O$, $P_1(r_1, \theta_1)$, $P_2(r_2, \theta_2)$, `cw`/`ccw`, `deg`/`rad`, `linear`/`log10` radial scale. **Fixes WPD's ignored $\theta_2$ and $R_1 = R_2$ division-by-zero**: uses both angular references to verify/calibrate angular span & detect elliptical aspect distortion, gracefully handles $R_1 = R_2$ when calibrating from origin + perimeter points, and implements exact `dataToPixel(r, theta)`.
4. **`ternary` (`TernaryAxes`)**: 3 vertices $A, B, C$, `cw`/`ccw`, `rangeSum` (`1` | `100`). **Fixes WPD's ignored vertex C bug**: solves the exact $3\times 3$ affine barycentric matrix $\begin{bmatrix}x_A & x_B & x_C \\ y_A & y_B & y_C \\ 1 & 1 & 1\end{bmatrix}\begin{bmatrix}a\\b\\c\end{bmatrix}=\begin{bmatrix}x\\y\\1\end{bmatrix}$ for *any* non-degenerate triangle, flags out-of-simplex points, and implements exact `dataToPixel(a, b, c) = a P_A + b P_B + c P_C`.
5. **`map` (`MapAxes`)**: Scale bar endpoints $(P_1, P_2)$, `mapScaleLength`, `mapUnit`, `originLocation` (`top-left` | `bottom-left`), exact `pixelToData`, `dataToPixel`, `pixelToDataDistance`, `pixelToDataArea`.
6. **`image` (`ImageAxes`)**: Direct pixel coordinate metrology + Distance, Polyline, 3-point Angle, Polygon Area (using `Math.abs(shoelaceSum)` — **fixing WPD's signed negative area bug!**), and Circle area/radius.
7. **`pie` (`PieAxes`)**: Elliptical / donut chart calibration (`Center`, `Start`, `isClockwise`, `{ ratio, tilt, inner }`), de-tilted unit-circle angle mapping (`Angle`, `Percent`), wedge sweep calculator, and exact `dataToPixel(angleDeg, radiusFrac)`.
8. **`radar` (`RadarAxes`)**: Multi-spoke spider calibration (`Center`, `Spoke 1 Tip`, `spokes` $3..360$, `isClockwise`, global `[min, max]`, optional per-spoke `ranges`), orthogonal projection onto nearest spoke, and exact `dataToPixel(spoke1Based, value)`.
9. **`circular-chart` (`CircularChartRecorderAxes`)**: 5-point calibration ($P_0, P_1, P_2$ on pen arc; $P_2, P_3, P_4$ on outer rim circle), circumcircle fits, `penSide` cross-product orientation, clamped $\arccos$ avoiding `NaN`, `startTime` + `rotationDurationMs` (`day`/`week`/custom) + `cw`/`ccw`, AND exact inverse `dataToPixel(timestampMs, value)` solving pen-arc/radius circle intersection!
10. **`heatmap` (`HeatmapAxes`)**: Combines spatial `xy` (or `map`/`image`) calibration with a calibrated **Colorbar LUT** (`start`, `end`, `swathWidthPx`, `zMin`, `zMax`, `zCenter`, `scale: linear|log10|symlog|twoSlope`, `colorSpace: oklab|lab76`, 256-stop LUT sampled from image pixels, non-monotonicity/ambiguity audit, `maxDeltaE` out-of-gamut flagging).

---

## 4. Complete Off-Thread Web Worker CV Suite (`src/core/cv/` + `src/workers/`)

All CV routines execute inside `src/workers/cvWorker.ts` using `Transferable` RGBA/mask `ArrayBuffer`s with `jobId` superseding cancellation and **real-time live extraction preview**:

- **Color Spaces & Segmentation**: `lab76` (CIE76), `ciede2000` (Sharma et al. 2005), `oklab` (Björn Ottosson exact LMS-cbrt), `hsv`, and `rgb` (WPD parity); foreground & background modes; multi-swatch matching; k-means/5-bit Lab **Auto-Palette** with anti-aliasing blend suppression.
- **Mask Engine (Zero XOR Holes)**: Dense `Uint8Array(W*H)` with union (`add`), subtract (`erase`), Box, Brush, Lasso Polygon, Magic Wand (CIELAB flood-fill), Invert, **Auto-Mask Plot Box**, and WPD-compatible RLE `[start, len]` serialization.
- **All 14 Extraction & Analysis Algorithms**:
  1. `averaging-window` (unit-aware `dx, dy` clustering)
  2. `x-step` / `y-step` (calibrated column/row stepping)
  3. `x-step-interp` (uses **true non-uniform Natural Cubic Spline / PCHIP** with inclusive right endpoint — fixing WPD's unit-knot spline bug! — and explicitly marks points `origin: 'interpolated'`)
  4. `custom-independents` (evaluates smoothed curve at user-supplied `xvals`)
  5. `blob-markers` (8-connected run-length union-find with area, circularity, second central moment, intensity-weighted sub-pixel centroid)
  6. `marker-finder` (shape descriptors + iterative greedy template subtraction for overlapping markers on curves + **Magnetic Click-to-Feature Snap**)
  7. `template-matcher` (Normalized Cross-Correlation `TM_CCORR_NORMED` with $O(1)$ summed-area table integral image + NMS + 1D parabolic sub-pixel peak refinement)
  8. `skeleton-ridge` / `curve-tracker` (Zhang-Suen thinning + angular-continuity & BIC quadratic/linear crossing resolver + dash-style chaining)
  9. `guided-trace` (8-connected Dijkstra shortest-path on continuous color coverage + normal centerline refinement + arc-length resampling)
  10. `area-fill` (Lab + Porter-Duff $\alpha$-unmixing for stacked/overlapping semi-transparent regions)
  11. `bar-smart` (sub-pixel anti-aliased tip refinement, hollow/stacked/grouped bar detection, circular-mean Fourier period detection for histograms)
  12. `heatmap-grid` & `heatmap-slice` (Oklab/CIELAB piecewise-linear LUT inverse projection, 1D RANSAC discrete grid detector, 2D matrix + arbitrary 1D line cut with per-sample `deltaE` confidence)
  13. `pie-wedges` (ellipse/donut boundary detection + Lab concentric ring wedge finder)
  14. `radar-vertices` (radial spoke scanning + TLS polygon corner intersection)
- **Auxiliary Local CV Tools**:
  - `detectErrorBars` (Lab whisker stem + T-cap tracker with symmetric fallback flag and draggable canvas handles)
  - `detectBoxPlots` (Q1/Q3/median/whiskers/outliers)
  - `removeGrid` (tilted projection + 1D RANSAC periodic grid detection + directional curve-preserving inpainting)
  - `detectPlotBox` (Sobel edge-projection automatic axis frame proposer)
  - `runInkCheck` (post-extraction `% ink explained`, `offInk` point indices, sudden-jump warnings)

---

## 5. Analysis, WPD `[4, 2]` Interop & Pure-TS Export Suite (`src/core/analysis/`, `src/core/export/`, `src/core/io/`)

- **Statistics & Nonlinear Curve Fitting**: Descriptive stats (`nIncluded`, `nExcluded`, min, max, mean, median, SD, IQR, monotonicity); 7-model **Levenberg-Marquardt** + QR linear least-squares (`linear`, `polynomial` deg 2–6, `exponential`, `power`, `gaussian`, `lorentzian`, `logistic`) with parameter standard errors (`±SE`), `R²`, Adjusted `R²`, `RMSE`, `AIC`, and point residuals; **Trapezoidal & Composite Simpson's** numerical integration; **Savitzky-Golay / central-difference** differentiation; **True Non-Uniform Natural Cubic Spline & Fritsch-Carlson PCHIP** resampling.
- **Bidirectional WPD `[4, 2]` & `.tar`/`.tar.gz` Compatibility**:
  - Parses & migrates WPD `v3 -> [4,0] -> [4,2]` `.json` (`axesColl`, `datasetColl` w/ RLE `autoDetectionData.mask`, `errorBars`, `box`, `measurementColl`, `misc`).
  - Pure-TS POSIX USTAR `.tar` reader/writer (`<name>/info.json`, `<name>/wpd.json`, raw images) + transparent gzip via Web `CompressionStream`/`DecompressionStream` (`0x1F 0x8B` magic detection).
- **Pure-TS Publication Exporters**:
  - **CSV / TSV**: RFC-4180 + **spreadsheet formula-injection quoting** (`=`, `+`, `-`, `@`, `\t`, `\r` prefixed safely for non-numeric strings), locale decimal/delimiter conflict avoidance, `raw` / `asc` / `desc` / `nearest-neighbor` sorting.
  - **Excel `.xlsx`**: Pure-TS OpenXML + IEEE CRC-32 ZIP writer (raw DEFLATE / store), 31-char sanitized sheets, plus `<name> matrix` pivot sheet for heatmaps.
  - **MATLAB `.mat` (Level 5 binary)** + runnable **MATLAB `.m`** script.
  - **Python / Matplotlib `.py`** (`layout="constrained"`, `pdf.fonttype = 42`, Okabe-Ito + redundant markers, embedded data/error bars/fits).
  - **R / ggplot2 `.R`**, **LaTeX / PGFPlots `.tex`**, **OriginLab ASCII `.csv`**, **SVG** (verification plot), **Native `.pdproj.json`** (full scientific provenance), **Clipboard** (`navigator.clipboard.writeText`).
- **Ingestion & Ground-Truth Samples**: Drag-and-drop (multi-file friendly), global `Ctrl+V` paste, local multi-page **PDF.js High-DPI Figure Cropper** (`150/300/600` DPI selectable before rasterizing crop box!), and **8 procedural ground-truth scientific sample plots** (Multi-Curve Crossing XY, Log-Log Asymmetric Error Bars, Perspective-Skewed Journal Photo, 2D `viridis` Spectroscopy Heatmap, Grouped Bar Chart, Polar Pattern, Non-Equilateral Ternary Diagram, Dual-Panel / Inset Multi-Axis Figure).

---

## 6. Mandatory Regression Targets (All 9 Automeris Defects Eliminated)

Every defect discovered in `re-evidence/engine-and-algorithms.md` MUST have an explicit automated unit or E2E regression test:

| # | Automeris / WPD Defect (`re-evidence/engine-and-algorithms.md`) | PlotDigitizer Fix & Mandatory Test |
|---:|---|---|
| 1 | `XYAxes` is 6-DOF affine only (no direct planar homography or residual telemetry) | Direct 8-DOF Normalized DLT + LM Homography in `XYAxes` + RMS error & warped grid (`tests/unit/calibration/homography.test.ts`, `tests/e2e/calibration.spec.ts`) |
| 2 | `TernaryAxes` completely ignores vertex C (fails on non-equilateral triangles) | Exact $3\times 3$ 3-vertex barycentric solver tested on sheared/stretched triangles (`tests/unit/calibration/ternary.test.ts`) |
| 3 | `PolarAxes` ignores `theta2` & divides by zero if `R1 == R2` | Dual-reference angular calibration + singularity-free `R1 == R2` handling (`tests/unit/calibration/polar.test.ts`) |
| 4 | 5 axis types (`Bar`, `Polar`, `Ternary`, `Map`, `CircularChartRecorder`) return stub `{0,0}` from `dataToPixel` | Exact round-trip `dataToPixel(pixelToData(p)) ≈ p` unit tests across ALL 10 axis types (`tests/unit/calibration/roundtrip.test.ts`) |
| 5 | `XYAxes.getBounds()` drops minus sign on negative log axes | Preserves negative sign on `[-1000, -1]` log10 bounds & transforms (`tests/unit/calibration/scales.test.ts`) |
| 6 | `AreaMeasurement.getArea()` returns signed negative area for CCW polygons | Always returns non-negative `Math.abs(shoelace)` for both CW & CCW windings (`tests/unit/calibration/mapAndMeasure.test.ts`) |
| 7 | `cspline` assumes uniform unit knots (`h = 1`) and excludes right endpoint | Non-uniform Natural Cubic Spline & PCHIP tested on irregular knots + exact `x[n-1]` evaluation (`tests/unit/data/interpolation.test.ts`) |
| 8 | Core `AutoDetectionData` uses raw Euclidean RGB & XOR mask compositing punches overlap holes | Perceptual CIELAB/Oklab segmentation + deterministic `Uint8Array` union masks with zero overlap holes (`tests/unit/cv/maskAndColor.test.ts`) |
| 9 | Main-thread CV freezes, fragmented dual undo (no axes undo), zero curve-fitting/stats/calculus, and `eval()` script injector | Unified Worker CV, unified 50-step Undo/Redo (axes + datasets + masks + measurements), 7-model LM fitting + calculus, and static assertion verifying zero `eval()` (`tests/unit/data/analysis.test.ts`, `tests/e2e/`) |

---

## 7. Zero-Collision Phase 2 Parallel File Ownership Map

- **Step 0 (Completed by `architect`)**: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `index.html`, `src/types/domain.ts`, `src/types/worker.ts`, `src/types/contracts.ts`, `src/styles/tokens.css`, `src/styles/global.css`.
- **Step 1 (5 Disjoint Parallel Workers)**:
  1. **`core-calibration`**: `src/core/calibration/**`, `tests/unit/calibration/**`
  2. **`core-cv`**: `src/core/cv/**`, `src/workers/cvWorker.ts`, `src/workers/cvClient.ts`, `tests/unit/cv/**`
  3. **`core-data`**: `src/core/analysis/**`, `src/core/export/**`, `src/core/io/**`, `src/samples/**`, `tests/unit/data/**`
  4. **`ui-studio`**: `src/store/**`, `src/components/studio/**`, `src/hooks/**`
  5. **`ui-portal`**: `src/components/portal/**`, `src/components/common/**`, `src/App.tsx`, `src/main.tsx`
- **Step 2 (`qa-verifier`)**: `tests/e2e/**` — full build, Vitest, ground-truth Playwright scientific accuracy benchmarks, and desktop/mobile light+dark visual design audit.

---

## 8. Reconciled UX, Non-Destructive Image Edits, Shortcuts & Accessibility Guarantees (from `re-evidence/site-and-runtime-inventory.md`)

### 8.1 Non-Destructive Image Edit Pipeline (`ImageEditState`)
- Preserves the immutable original source figure inside `ProjectDocument` while applying composable non-destructive display/processing operations: `rotationDeg` (`0/90/180/270`), `flipH`, `flipV`, `brightness`, `contrast`, `invert`, `grayscale`, `gridRemoved`, `cropRect`, and optional 4-corner `perspectiveQuad`.
- Every image edit participates in the **unified 50-step Undo/Redo stack** alongside axes calibrations, dataset edits, masks, and measurements (eliminating WPD's fragmented dual undo & missing axes undo).

### 8.2 Power-User Keyboard Shortcuts (Full WPD v5.5.1 Muscle-Memory Parity)
- `Ctrl/Cmd + V`: Paste figure from clipboard anywhere in Portal or Studio.
- `Ctrl/Cmd + Z` / `Ctrl/Cmd + Shift + Z` (`Ctrl + Y`): Unified Undo / Redo across axes, datasets, masks, image edits, and measurements.
- `Ctrl/Cmd + Wheel` (or `+`/`-`/`0`): Smooth zoom around cursor / zoom-to-fit.
- `\` (Backslash): Toggle full-canvas extended crosshair.
- `Alt` (Hold): Temporarily bypass magnetic click-to-feature snapping.
- `A` Add manual point | `S` Select/adjust point | `D` Delete point | `E` Edit point label | `T` Guided trace | `B` Error bars | `O` Toggle verification overlay | `V` Pan/select.
- `Arrow keys`: Precision nudge selected point or calibration pin by `0.5 / zoom` image px (`Shift + Arrow`: `5 / zoom` image px).
- `Q` / `W`: Select previous / next point in active dataset; `Del` / `Backspace`: Delete selected point; `X`: Swap crossing curve branches; `Enter`: Commit active tool/trace; `Esc`: Cancel active operation.

### 8.3 Accessibility & Layout Fixes Over Automeris v5.5.1
1. **100% Labeled Icon Controls**: Every icon-only button in the Tool Rail, Top Instrument Bar, Inspector, and Data Drawer MUST carry a descriptive `aria-label` and visible `title` tooltip (eliminating WPD's unlabeled raw PUA font glyphs).
2. **Zero Duplicate DOM IDs**: All form controls use unique `useId()` or deterministic scoped IDs (eliminating WPD's duplicate `wpd-helpmenu-manual`).
3. **Sticky Action Footers on `1440×900` Viewports**: Color picker, Extraction Inspector, and Modals use flex-column layouts (`overflow-y: auto` body + pinned footer action bar) so close buttons and primary action buttons (`Commit points`, `Run`, `Export`) NEVER clip off-screen on a `1440×900` laptop viewport.
4. **Interactive Data Table + Live Re-Plot Verification Chart**: Replaces WPD's raw `<textarea>` modal (and missing Plotly integration) with a keyboard-navigable tabular spreadsheet paired with a built-in SVG scientific verification chart, curve fitter, and residual plot.
