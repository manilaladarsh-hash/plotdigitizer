import type {
  AxisSystem,
  CsvExportOptions,
  Dataset,
  DigitizedPoint,
  HeatmapSampleGrid,
  SortOrder,
} from '../../types/domain.ts';

const NUMERIC_LITERAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

/**
 * Neutralize spreadsheet formula-injection payloads on non-numeric strings
 * (prefixing leading =, +, -, @, tab, CR with a single apostrophe).
 */
export function sanitizeCsvTextCell(raw: string, sanitizeFormulas: boolean): string {
  if (!sanitizeFormulas || raw.length === 0) return raw;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return raw;
  const normalizedNum = trimmed.replace(',', '.');
  if (NUMERIC_LITERAL_RE.test(normalizedNum)) return raw;
  const firstChar = raw[0]!;
  const firstTrimmed = trimmed[0]!;
  if (FORMULA_TRIGGERS.has(firstChar) || FORMULA_TRIGGERS.has(firstTrimmed)) {
    return `'${raw}`;
  }
  return raw;
}

export function escapeCsvCell(
  value: string,
  delimiter: string,
  isNumeric: boolean,
  sanitizeFormulas: boolean,
): string {
  const safe = isNumeric ? value : sanitizeCsvTextCell(value, sanitizeFormulas);
  if (
    safe.includes(delimiter) ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function formatNumericValue(
  value: number | null | undefined,
  precision = 6,
  decimalSeparator: '.' | ',' = '.',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const p = Math.max(1, Math.min(15, Math.round(precision)));
  let str: string;
  if (value === 0) {
    str = '0';
  } else {
    const abs = Math.abs(value);
    if (abs >= 1e-4 && abs < 1e7) {
      str = Number(value.toPrecision(p)).toString();
    } else {
      str = value.toExponential(Math.max(0, p - 1));
    }
  }
  return decimalSeparator === ',' ? str.replace('.', ',') : str;
}

export function sortDatasetPoints(
  points: readonly DigitizedPoint[],
  sortOrder: SortOrder = 'raw',
): DigitizedPoint[] {
  const arr = points.slice();
  if (sortOrder === 'raw' || arr.length <= 1) return arr;
  if (sortOrder === 'x-asc') return arr.sort((a, b) => a.x - b.x);
  if (sortOrder === 'x-desc') return arr.sort((a, b) => b.x - a.x);
  if (sortOrder === 'y-asc') return arr.sort((a, b) => a.y - b.y);
  if (sortOrder === 'y-desc') return arr.sort((a, b) => b.y - a.y);

  // Greedy nearest-neighbor path in normalized (x, y) space starting from minimum x
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let yMin = Number.POSITIVE_INFINITY;
  let yMax = Number.NEGATIVE_INFINITY;
  let startIdx = 0;
  for (let i = 0; i < arr.length; i++) {
    const pt = arr[i]!;
    if (pt.x < xMin) {
      xMin = pt.x;
      startIdx = i;
    }
    if (pt.x > xMax) xMax = pt.x;
    if (pt.y < yMin) yMin = pt.y;
    if (pt.y > yMax) yMax = pt.y;
  }
  const xSpan = Math.max(xMax - xMin, 1e-12);
  const ySpan = Math.max(yMax - yMin, 1e-12);

  const visited = new Uint8Array(arr.length);
  const ordered: DigitizedPoint[] = [];
  let currIdx = startIdx;
  visited[currIdx] = 1;
  ordered.push(arr[currIdx]!);

  for (let step = 1; step < arr.length; step++) {
    const curr = arr[currIdx]!;
    let bestIdx = -1;
    let bestDist2 = Number.POSITIVE_INFINITY;
    for (let j = 0; j < arr.length; j++) {
      if (visited[j]) continue;
      const cand = arr[j]!;
      const dx = (cand.x - curr.x) / xSpan;
      const dy = (cand.y - curr.y) / ySpan;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestIdx = j;
      }
    }
    if (bestIdx < 0) break;
    visited[bestIdx] = 1;
    ordered.push(arr[bestIdx]!);
    currIdx = bestIdx;
  }
  return ordered;
}

export interface DatasetColumnSpec {
  key: string;
  header: string;
  isNumeric: boolean;
  extract: (pt: DigitizedPoint) => string | number | null | undefined;
}

export function getAxisColumnLabels(axis: AxisSystem | undefined): {
  xLabel: string;
  yLabel: string;
  zLabel: string;
} {
  if (!axis) return { xLabel: 'x', yLabel: 'y', zLabel: 'z' };
  const fmt = (label: string, unit: string | undefined, fallback: string): string => {
    const base = label.trim() || fallback;
    return unit && unit.trim() ? `${base} (${unit.trim()})` : base;
  };
  if (axis.plotType === 'polar') {
    return {
      xLabel: fmt(axis.xScale.label, axis.xScale.unit, 'r'),
      yLabel: fmt(axis.yScale.label, axis.polarAngleUnit ?? axis.yScale.unit, 'theta'),
      zLabel: 'z',
    };
  }
  if (axis.plotType === 'ternary') {
    return {
      xLabel: axis.xScale.label.trim() || 'A',
      yLabel: axis.yScale.label.trim() || 'B',
      zLabel: 'C',
    };
  }
  if (axis.plotType === 'pie') {
    return { xLabel: 'angle_deg', yLabel: 'percent', zLabel: 'z' };
  }
  if (axis.plotType === 'radar') {
    return { xLabel: 'spoke', yLabel: fmt(axis.yScale.label, axis.yScale.unit, 'value'), zLabel: 'z' };
  }
  if (axis.plotType === 'heatmap' && axis.colorbar) {
    return {
      xLabel: fmt(axis.xScale.label, axis.xScale.unit, 'x'),
      yLabel: fmt(axis.yScale.label, axis.yScale.unit, 'y'),
      zLabel: fmt(axis.colorbar.label, axis.colorbar.unit, 'z'),
    };
  }
  return {
    xLabel: fmt(axis.xScale.label, axis.xScale.unit, 'x'),
    yLabel: fmt(axis.yScale.label, axis.yScale.unit, 'y'),
    zLabel: 'z',
  };
}

export function buildDatasetColumns(
  dataset: Dataset,
  axis: AxisSystem | undefined,
  pts: readonly DigitizedPoint[],
  includeUncertainty: boolean,
  includeExcluded: boolean,
): DatasetColumnSpec[] {
  const { xLabel, yLabel, zLabel } = getAxisColumnLabels(axis);
  const hasZ =
    axis?.plotType === 'ternary' ||
    axis?.plotType === 'heatmap' ||
    pts.some((p) => p.z !== undefined && p.z !== null);
  const hasYErr =
    includeUncertainty &&
    pts.some((p) => p.yErrMinus !== undefined || p.yErrPlus !== undefined);
  const hasXErr =
    includeUncertainty &&
    pts.some((p) => p.xErrMinus !== undefined || p.xErrPlus !== undefined);
  const hasLabels = pts.some((p) => p.label !== undefined && p.label.trim().length > 0);
  const hasExcluded = includeExcluded && pts.some((p) => p.excluded);

  const cols: DatasetColumnSpec[] = [
    { key: 'x', header: xLabel, isNumeric: true, extract: (p) => p.x },
    { key: 'y', header: yLabel, isNumeric: true, extract: (p) => p.y },
  ];
  if (hasZ) {
    cols.push({ key: 'z', header: zLabel, isNumeric: true, extract: (p) => p.z });
  }
  if (hasYErr) {
    const suffix = dataset.uncertaintyType !== 'unspecified' ? `_${dataset.uncertaintyType}` : '';
    cols.push({
      key: 'yErrMinus',
      header: `y_err_minus${suffix}`,
      isNumeric: true,
      extract: (p) => p.yErrMinus,
    });
    cols.push({
      key: 'yErrPlus',
      header: `y_err_plus${suffix}`,
      isNumeric: true,
      extract: (p) => p.yErrPlus,
    });
  }
  if (hasXErr) {
    const suffix = dataset.uncertaintyType !== 'unspecified' ? `_${dataset.uncertaintyType}` : '';
    cols.push({
      key: 'xErrMinus',
      header: `x_err_minus${suffix}`,
      isNumeric: true,
      extract: (p) => p.xErrMinus,
    });
    cols.push({
      key: 'xErrPlus',
      header: `x_err_plus${suffix}`,
      isNumeric: true,
      extract: (p) => p.xErrPlus,
    });
  }
  if (hasLabels) {
    cols.push({ key: 'label', header: 'label', isNumeric: false, extract: (p) => p.label ?? '' });
  }
  if (hasExcluded) {
    cols.push({
      key: 'excluded',
      header: 'excluded',
      isNumeric: false,
      extract: (p) => (p.excluded ? 'true' : 'false'),
    });
  }
  return cols;
}

/**
 * Export one or more datasets as RFC-4180 CSV with spreadsheet formula-injection protection.
 */
export function exportCsv(
  datasets: Dataset[],
  axisSystems: AxisSystem[],
  options?: CsvExportOptions,
): string {
  const decimalSeparator = options?.decimalSeparator ?? '.';
  let delimiter: string = options?.delimiter ?? ',';
  if (decimalSeparator === ',' && delimiter === ',') {
    delimiter = ';';
  }
  const precision = options?.precision ?? 6;
  const includeExcluded = options?.includeExcluded ?? false;
  const includeMetadataComments = options?.includeMetadataComments ?? false;
  const includeUncertainty = options?.includeUncertainty ?? true;
  const sanitizeFormulas = options?.sanitizeFormulas ?? true;
  const sortOrder = options?.sortOrder ?? 'raw';

  const axisById = new Map<string, AxisSystem>(axisSystems.map((a) => [a.id, a]));
  const lines: string[] = [];

  if (includeMetadataComments) {
    lines.push('# PlotDigitizer Scientific Data Export');
    lines.push(`# Datasets: ${datasets.map((d) => d.name).join(', ')}`);
    for (const ax of axisSystems) {
      lines.push(
        `# Axis "${ax.name}": plotType=${ax.plotType}, model=${ax.calibrationModel}, xScale=${ax.xScale.type}, yScale=${ax.yScale.type}`,
      );
    }
  }

  if (datasets.length === 0) {
    return lines.join('\n');
  }

  const blocks = datasets.map((ds) => {
    const axis = axisById.get(ds.axisSystemId);
    const filtered = includeExcluded ? ds.points : ds.points.filter((p) => !p.excluded);
    const sorted = sortDatasetPoints(filtered, sortOrder);
    const cols = buildDatasetColumns(ds, axis, sorted, includeUncertainty, includeExcluded);
    return { dataset: ds, points: sorted, cols };
  });

  if (blocks.length > 1) {
    const dsHeaderCells: string[] = [];
    for (const blk of blocks) {
      dsHeaderCells.push(escapeCsvCell(blk.dataset.name, delimiter, false, sanitizeFormulas));
      for (let c = 1; c < blk.cols.length; c++) {
        dsHeaderCells.push('');
      }
    }
    lines.push(dsHeaderCells.join(delimiter));
  }

  const colHeaderCells: string[] = [];
  for (const blk of blocks) {
    for (const col of blk.cols) {
      colHeaderCells.push(escapeCsvCell(col.header, delimiter, false, sanitizeFormulas));
    }
  }
  lines.push(colHeaderCells.join(delimiter));

  const maxRows = blocks.reduce((acc, b) => Math.max(acc, b.points.length), 0);
  for (let r = 0; r < maxRows; r++) {
    const rowCells: string[] = [];
    for (const blk of blocks) {
      const pt = blk.points[r];
      if (!pt) {
        for (let c = 0; c < blk.cols.length; c++) rowCells.push('');
        continue;
      }
      for (const col of blk.cols) {
        const val = col.extract(pt);
        if (col.isNumeric) {
          const formatted =
            typeof val === 'number' ? formatNumericValue(val, precision, decimalSeparator) : '';
          rowCells.push(escapeCsvCell(formatted, delimiter, true, sanitizeFormulas));
        } else {
          const text = val === null || val === undefined ? '' : String(val);
          rowCells.push(escapeCsvCell(text, delimiter, false, sanitizeFormulas));
        }
      }
    }
    lines.push(rowCells.join(delimiter));
  }

  return lines.join('\n');
}

export function exportTsv(
  datasets: Dataset[],
  axisSystems: AxisSystem[],
  options?: CsvExportOptions,
): string {
  return exportCsv(datasets, axisSystems, { ...options, delimiter: '\t' });
}

export function exportHeatmapCsv(grid: HeatmapSampleGrid, format: 'matrix' | 'long'): string {
  const lines: string[] = [];
  if (format === 'matrix') {
    const header = ['y/x', ...grid.xValues.map((x) => formatNumericValue(x, 6))];
    lines.push(header.join(','));
    for (let r = 0; r < grid.ny; r++) {
      const row: string[] = [formatNumericValue(grid.yValues[r], 6)];
      for (let c = 0; c < grid.nx; c++) {
        const z = grid.zValues[r * grid.nx + c];
        row.push(z === null || z === undefined ? '' : formatNumericValue(z, 6));
      }
      lines.push(row.join(','));
    }
    return lines.join('\n');
  }

  // Long format: x,y,z,delta_e,out_of_gamut
  lines.push('x,y,z,delta_e,out_of_gamut');
  for (let r = 0; r < grid.ny; r++) {
    const y = grid.yValues[r];
    for (let c = 0; c < grid.nx; c++) {
      const idx = r * grid.nx + c;
      const x = grid.xValues[c];
      const z = grid.zValues[idx];
      const de = grid.deltaEValues[idx];
      const oog = z === null || z === undefined ? 'true' : 'false';
      lines.push(
        [
          formatNumericValue(x, 6),
          formatNumericValue(y, 6),
          z === null || z === undefined ? '' : formatNumericValue(z, 6),
          formatNumericValue(de, 4),
          oog,
        ].join(','),
      );
    }
  }
  return lines.join('\n');
}
