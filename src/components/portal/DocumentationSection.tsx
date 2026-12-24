import { Fragment } from 'react';

interface PlotModelRow {
  plotType: string;
  pins: string;
  model: string;
}

interface ShortcutEntry {
  /** Groups of physical keycap chords separated by slashes (e.g. [['Ctrl', 'Z'], ['Ctrl', 'Shift', 'Z']]) */
  chords: string[][];
  action: string;
}

const PLOT_MODEL_ROWS: PlotModelRow[] = [
  {
    plotType: '2D X-Y',
    pins: '4+ pins (X1, X2, Y1, Y2 or corners)',
    model:
      '6-DOF affine or 8-DOF normalized DLT homography with LM refinement, linear, positive/negative log10, ln, log2, symlog, date, reciprocal, power, broken axes, and Dual-Y.',
  },
  {
    plotType: 'Bar chart',
    pins: '2 pins (baseline, reference)',
    model:
      'Vertical, horizontal, or rotated linear/log10 orthogonal projection with non-zero baseline audit and exact inverse.',
  },
  {
    plotType: 'Polar',
    pins: '3 pins (origin, P1, P2)',
    model:
      'Dual-angle calibration using both theta1 and theta2, CW/CCW, deg/rad, linear/log10 radius, singularity-safe when R1 equals R2.',
  },
  {
    plotType: 'Ternary',
    pins: '3 pins (vertices A, B, C)',
    model:
      'Exact 3x3 affine barycentric solver honoring all three vertices for non-equilateral triangles, sum 1 or 100, out-of-simplex flags.',
  },
  {
    plotType: 'Scale-bar map',
    pins: '2 pins (scale bar endpoints)',
    model:
      'Isotropic scale-bar calibration with top-left or bottom-left origin for physical coordinate, polyline, and area metrology.',
  },
  {
    plotType: 'Image metrology',
    pins: 'None (native pixel units)',
    model:
      'Direct sub-pixel coordinates with unsigned shoelace polygon area, 3-point angle, circle radius, and path distance.',
  },
  {
    plotType: 'Pie and donut',
    pins: '2 pins (center, start rim)',
    model:
      'Elliptical de-tilted unit-circle angular mapping supporting perspective oval charts and inner donut radius.',
  },
  {
    plotType: 'Radar',
    pins: '2 pins (center, spoke 1 tip)',
    model:
      'Multi-spoke projection (3 to 360 spokes) with global or per-spoke min/max bounds and exact inverse.',
  },
  {
    plotType: 'Circular chart',
    pins: '5 pins (3 pen arc, 2 outer rim)',
    model:
      'Curved pen-arm circumcircle solver mapping timestamp and radial scale with exact circle-intersection inverse.',
  },
  {
    plotType: '2D heatmap',
    pins: 'Spatial XY + colorbar strip',
    model:
      'XY affine or homography paired with a 256-stop Oklab/CIELAB colorbar LUT, linear/log10/symlog/twoSlope scales, and monotonicity audit.',
  },
];

/* 100%-synced with src/hooks/useStudioShortcuts.ts and ShortcutSheet.tsx */
const SHORTCUTS_LEFT: ShortcutEntry[] = [
  { chords: [['V'], ['Space', 'Drag']], action: 'Pan and select tool, or hold Space to pan temporarily' },
  { chords: [['Wheel'], ['+'], ['-'], ['0']], action: 'Cursor-centered smooth zoom or fit figure to stage' },
  { chords: [['\\']], action: 'Toggle full-canvas extended optical crosshair' },
  { chords: [['Ctrl', 'V']], action: 'Paste a figure from the clipboard in Portal or Studio' },
  { chords: [['A'], ['C']], action: 'Place calibration pins or calibrate heatmap colorbar strip' },
  { chords: [['P'], ['S'], ['Alt']], action: 'Place manual point, toggle magnetic snap, or hold Alt to bypass' },
  { chords: [['B'], ['M'], ['L'], ['W'], ['E']], action: 'Box, Brush, Lasso, CIELAB Magic Wand, and Mask Eraser' },
  { chords: [['T'], ['R'], ['D'], ['O']], action: 'Guided trace, error bars, measure tool, or verification overlay' },
];

const SHORTCUTS_RIGHT: ShortcutEntry[] = [
  {
    chords: [['Ctrl', 'Z'], ['Ctrl', 'Shift', 'Z']],
    action: 'Unified Undo and Redo across axes, datasets, masks, and edits',
  },
  { chords: [['Arrows']], action: 'Precision nudge selected point or calibration pin by 1 px' },
  { chords: [['Shift', 'Arrows']], action: 'Coarse nudge selected point or calibration pin by 10 px' },
  { chords: [['['], [']']], action: 'Select previous or next digitized point in the active dataset' },
  { chords: [['Del'], ['Backspace']], action: 'Delete the currently selected point or calibration pin' },
  { chords: [['Enter']], action: 'Commit active guided trace, measurement, or live extraction preview' },
  { chords: [['Esc']], action: 'Cancel active trace or measurement, or close open dialog' },
  { chords: [['?']], action: 'Open the interactive keyboard shortcut reference sheet' },
];

function KeycapChords({ chords }: { chords: string[][] }) {
  return (
    <span className="portal-kbd-group">
      {chords.map((chord, chordIdx) => (
        <Fragment key={chord.join('+') + chordIdx}>
          {chordIdx > 0 && <span className="portal-kbd-sep" aria-hidden="true">/</span>}
          <span className="portal-kbd-chord">
            {chord.map((keyLabel, keyIdx) => (
              <Fragment key={keyLabel + keyIdx}>
                {keyIdx > 0 && <span className="portal-kbd-plus" aria-hidden="true">+</span>}
                <kbd className="pd-kbd">{keyLabel}</kbd>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

export function DocumentationSection() {
  return (
    <section id="docs" className="portal-section">
      <div className="portal-container">
        <div className="portal-section-head">
          <h2 className="portal-section-heading">
            Field reference, mathematical models, and shortcuts
          </h2>
          <p className="portal-section-intro">
            Calibrate figures accurately, import legacy WebPlotDigitizer projects without conversion scripts, and drive the workbench entirely from the keyboard.
          </p>
        </div>

        <div className="portal-docs-layout">
          <div className="portal-docs-block">
            <h3 className="portal-docs-h3">Four-step local extraction workflow</h3>
            <ol className="portal-workflow-list">
              <li>
                <span className="portal-workflow-num tabular-nums" aria-hidden="true">1</span>
                <span>
                  <strong>Load or capture a figure.</strong> Drop a PNG, JPG, WebP, or SVG, press{' '}
                  <kbd className="pd-kbd">Ctrl+V</kbd> to paste a screenshot, or crop a journal PDF locally at 150, 300, or 600 DPI.
                </span>
              </li>
              <li>
                <span className="portal-workflow-num tabular-nums" aria-hidden="true">2</span>
                <span>
                  <strong>Calibrate and inspect the grid.</strong> Place reference pins for any of the 10 plot types, enable 8-DOF homography for tilted photographs, and verify RMS reprojection error on the live warped coordinate grid.
                </span>
              </li>
              <li>
                <span className="portal-workflow-num tabular-nums" aria-hidden="true">3</span>
                <span>
                  <strong>Extract with live perceptual preview.</strong> Click manually with magnetic snapping or run off-thread CIELAB, Oklab, skeleton crossing tracing, or Dijkstra guided trace before committing points.
                </span>
              </li>
              <li>
                <span className="portal-workflow-num tabular-nums" aria-hidden="true">4</span>
                <span>
                  <strong>Verify fits and export cleanly.</strong> Exclude outliers non-destructively, inspect Levenberg-Marquardt curve fits and residuals, and export formula-safe CSV, Excel{' '}
                  <span className="portal-inline-token">.xlsx</span>, MATLAB{' '}
                  <span className="portal-inline-token">.mat</span>, or publication scripts.
                </span>
              </li>
            </ol>
          </div>

          <div className="portal-docs-block">
            <h3 className="portal-docs-h3">Migrating from Automeris WebPlotDigitizer</h3>
            <p className="portal-docs-prose">
              Drop any WebPlotDigitizer <span className="portal-inline-token">.json</span> project or{' '}
              <span className="portal-inline-token">.tar</span> /{' '}
              <span className="portal-inline-token">.tar.gz</span> archive directly onto the optical comparator, file slot, or workbench canvas. PlotDigitizer reads WPD{' '}
              <span className="portal-inline-token">version [4, 2]</span> project schemas including calibration pins, broken axes, RLE detection masks, error bars, box plots, and measurements.
            </p>
            <p className="portal-docs-prose">
              Export back to WebPlotDigitizer <span className="portal-inline-token">.json</span> or POSIX USTAR{' '}
              <span className="portal-inline-token">.tar</span> at any point, or save native{' '}
              <span className="portal-inline-token">.pdproj.json</span> files preserving SHA-256 image digests, non-destructive image edits, uncertainty types, and colorbar calibrations.
            </p>
          </div>
        </div>

        <div className="portal-docs-subsection">
          <h3 className="portal-docs-h3">Supported calibration modes and mathematical models</h3>
          <div className="portal-table-scroll">
            <table className="portal-ref-table">
              <thead>
                <tr>
                  <th scope="col">Plot type</th>
                  <th scope="col">Calibration points</th>
                  <th scope="col">Mathematical model and inverse</th>
                </tr>
              </thead>
              <tbody>
                {PLOT_MODEL_ROWS.map((row) => (
                  <tr key={row.plotType}>
                    <th scope="row">{row.plotType}</th>
                    <td>{row.pins}</td>
                    <td>{row.model}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="portal-docs-subsection">
          <h3 className="portal-docs-h3">Workbench keyboard shortcuts</h3>
          <div className="portal-shortcuts-grid">
            <table className="portal-ref-table portal-shortcuts-table">
              <thead>
                <tr>
                  <th scope="col">Shortcut</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {SHORTCUTS_LEFT.map((row) => (
                  <tr key={row.action}>
                    <td className="portal-shortcut-cell">
                      <KeycapChords chords={row.chords} />
                    </td>
                    <td>{row.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <table className="portal-ref-table portal-shortcuts-table">
              <thead>
                <tr>
                  <th scope="col">Shortcut</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {SHORTCUTS_RIGHT.map((row) => (
                  <tr key={row.action}>
                    <td className="portal-shortcut-cell">
                      <KeycapChords chords={row.chords} />
                    </td>
                    <td>{row.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
