interface MatrixRow {
  category: string;
  wpd: string;
  plotDigitizer: string;
}

const COMPARISON_ROWS: MatrixRow[] = [
  {
    category: 'Calibration',
    wpd: '6-DOF affine XY axes without direct homography, five plot modes with stubbed dataToPixel inverses, vertex C ignored on ternary plots, and sign loss on negative log bounds.',
    plotDigitizer:
      'Direct 8-DOF planar homography with residual telemetry, exact bi-directional dataToPixel across all 10 plot types, full 3-vertex barycentric ternary math, positive and negative log10, symlog, broken axes, and Dual-Y.',
  },
  {
    category: 'Computer vision',
    wpd: 'Main-thread RGB Euclidean matching that can block UI interaction, and XOR mask compositing that punches holes when strokes overlap.',
    plotDigitizer:
      'Off-thread Web Worker CV in CIELAB, CIEDE2000, and Oklab, deterministic Uint8Array union and erase masks, angular-continuity crossing tracer, Dijkstra guided trace, magnetic snapping, and live preview before commit.',
  },
  {
    category: '2D heatmaps',
    wpd: 'Not supported natively for quantitative colorbar inversion or 2D field sampling.',
    plotDigitizer:
      '256-stop Oklab and CIELAB colorbar LUT calibration with monotonicity audit, live cursor Z probe, arbitrary 1D intensity line cuts, and 2D matrix CSV or XLSX export.',
  },
  {
    category: 'Verification and curve fitting',
    wpd: 'Raw text area coordinate viewer with external Plotly export, no built-in curve fitting, and uniform-knot spline assumption.',
    plotDigitizer:
      'Editable data table with non-destructive exclusions, integrated publication SVG verification chart, 7-model Levenberg-Marquardt fitting with residuals, numerical integration, Savitzky-Golay derivatives, and true non-uniform cubic spline or PCHIP.',
  },
  {
    category: 'Exports and interop',
    wpd: 'CSV, JSON, and WebPlotDigitizer .tar archives without spreadsheet formula escaping or scientific script generators.',
    plotDigitizer:
      'Formula-safe CSV and TSV, native .xlsx workbooks, MATLAB Level 5 .mat binary, runnable Python Matplotlib, MATLAB, R ggplot2, LaTeX PGFPlots, Origin ASCII, plus bidirectional WPD v4.2 .json and .tar/.tar.gz import and export.',
  },
  {
    category: 'Architecture and privacy',
    wpd: 'Cloud AI endpoints, analytics telemetry pings, eval-based script hook, and fragmented undo without axis calibration history.',
    plotDigitizer:
      '100% local in-browser computation with zero uploads, zero telemetry, zero eval, non-destructive image edits, and a unified 50-step Undo/Redo stack covering axes, datasets, masks, and measurements.',
  },
];

export function ComparisonMatrix() {
  return (
    <section id="comparison" className="portal-section">
      <div className="portal-container">
        <div className="portal-section-head">
          <h2 className="portal-section-heading">
            Precision engineering versus legacy browser digitizers
          </h2>
          <p className="portal-section-intro">
            Built for complete workflow parity with Automeris WebPlotDigitizer v5.5 while resolving projective calibration, perceptual segmentation, and verification limits locally.
          </p>
        </div>

        <div className="portal-table-scroll">
          <table className="portal-matrix-table">
            <thead>
              <tr>
                <th scope="col">Capability</th>
                <th scope="col">Automeris WebPlotDigitizer v5.5</th>
                <th scope="col" className="portal-col-pd">
                  PlotDigitizer
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARISON_ROWS.map((row) => (
                <tr key={row.category}>
                  <th scope="row">{row.category}</th>
                  <td>{row.wpd}</td>
                  <td className="portal-col-pd">{row.plotDigitizer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
