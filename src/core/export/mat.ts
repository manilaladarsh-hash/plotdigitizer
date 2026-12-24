import type { AxisSystem, Dataset } from '../../types/domain.ts';

const MI_INT8 = 1;
const MI_INT32 = 5;
const MI_UINT32 = 6;
const MI_DOUBLE = 9;
const MI_MATRIX = 14;
const MX_DOUBLE_CLASS = 6;

const encoder = new TextEncoder();

function pad8(n: number): number {
  const rem = n % 8;
  return rem === 0 ? n : n + (8 - rem);
}

function sanitizeMatlabName(raw: string, used: Set<string>, fallbackIndex: number): string {
  let clean = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z]/.test(clean)) {
    clean = `ds_${clean}`;
  }
  clean = clean.slice(0, 63);
  if (!clean) clean = `dataset_${fallbackIndex}`;
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  for (let i = 2; i < 1000; i++) {
    const tag = `_${i}`;
    const cand = `${clean.slice(0, 63 - tag.length)}${tag}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
  return `dataset_${fallbackIndex}`;
}

/**
 * Encode one 2D numeric double matrix as a MATLAB Level 5 miMATRIX data element.
 * Values are stored in column-major IEEE-754 float64 order per MathWorks specification.
 */
function encodeDoubleMatrix(name: string, columns: readonly (readonly number[])[]): Uint8Array {
  const nCols = columns.length;
  const nRows = nCols > 0 ? (columns[0]?.length ?? 0) : 0;
  const nameBytes = encoder.encode(name);
  const namePaddedLen = pad8(nameBytes.length);
  const dataByteLen = nRows * nCols * 8;

  // Subelements:
  // 1) Array Flags: 8B tag + 8B data = 16B
  // 2) Dimensions:  8B tag + 8B data = 16B
  // 3) Array Name:  8B tag + pad8(nameLen)
  // 4) Real Part:   8B tag + dataByteLen
  const subBytes = 16 + 16 + (8 + namePaddedLen) + (8 + dataByteLen);
  const totalBytes = 8 + subBytes;

  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);
  let off = 0;

  // Outer miMATRIX tag
  view.setUint32(off, MI_MATRIX, true);
  view.setUint32(off + 4, subBytes, true);
  off += 8;

  // 1. Array Flags (mxDOUBLE_CLASS)
  view.setUint32(off, MI_UINT32, true);
  view.setUint32(off + 4, 8, true);
  view.setUint32(off + 8, MX_DOUBLE_CLASS, true);
  view.setUint32(off + 12, 0, true);
  off += 16;

  // 2. Dimensions [nRows, nCols]
  view.setUint32(off, MI_INT32, true);
  view.setUint32(off + 4, 8, true);
  view.setInt32(off + 8, nRows, true);
  view.setInt32(off + 12, nCols, true);
  off += 16;

  // 3. Array Name (miINT8)
  view.setUint32(off, MI_INT8, true);
  view.setUint32(off + 4, nameBytes.length, true);
  off += 8;
  buf.set(nameBytes, off);
  off += namePaddedLen;

  // 4. Real Part (miDOUBLE, column-major)
  view.setUint32(off, MI_DOUBLE, true);
  view.setUint32(off + 4, dataByteLen, true);
  off += 8;
  for (let c = 0; c < nCols; c++) {
    const col = columns[c]!;
    for (let r = 0; r < nRows; r++) {
      view.setFloat64(off, col[r] ?? Number.NaN, true);
      off += 8;
    }
  }

  return buf;
}

/**
 * Pure-TS MATLAB Level 5 (.mat) binary file writer.
 * Emits standard 128-byte header + one `miMATRIX` double array per dataset.
 */
export function exportMatBinary(datasets: Dataset[], axisSystems: AxisSystem[]): Uint8Array {
  const axisById = new Map<string, AxisSystem>(axisSystems.map((a) => [a.id, a]));
  const header = new Uint8Array(128);
  header.fill(0x20, 0, 116); // Space-padded ASCII text header
  const descText = `MATLAB 5.0 MAT-file, Platform: PlotDigitizer, Created on: ${new Date().toISOString()}`;
  const descBytes = encoder.encode(descText.slice(0, 116));
  header.set(descBytes, 0);
  // Bytes 116..123 remain 0 (subsystem data offset)
  const hView = new DataView(header.buffer);
  hView.setUint16(124, 0x0100, true); // Version 0x0100
  header[126] = 0x49; // 'I'
  header[127] = 0x4d; // 'M' (little-endian indicator)

  const usedNames = new Set<string>();
  const elements: Uint8Array[] = [];

  for (let i = 0; i < datasets.length; i++) {
    const ds = datasets[i]!;
    const axis = axisById.get(ds.axisSystemId);
    const pts = ds.points.filter((p) => !p.excluded);
    const varName = sanitizeMatlabName(ds.name || `dataset_${i + 1}`, usedNames, i + 1);

    const hasZ =
      axis?.plotType === 'ternary' ||
      axis?.plotType === 'heatmap' ||
      pts.some((p) => p.z !== undefined && p.z !== null);
    const hasYErr = pts.some((p) => p.yErrMinus !== undefined || p.yErrPlus !== undefined);
    const hasXErr = pts.some((p) => p.xErrMinus !== undefined || p.xErrPlus !== undefined);

    const cols: number[][] = [
      pts.map((p) => p.x),
      pts.map((p) => p.y),
    ];
    if (hasZ) cols.push(pts.map((p) => p.z ?? Number.NaN));
    if (hasYErr) {
      cols.push(pts.map((p) => p.yErrMinus ?? 0));
      cols.push(pts.map((p) => p.yErrPlus ?? 0));
    }
    if (hasXErr) {
      cols.push(pts.map((p) => p.xErrMinus ?? 0));
      cols.push(pts.map((p) => p.xErrPlus ?? 0));
    }

    elements.push(encodeDoubleMatrix(varName, cols));
  }

  if (elements.length === 0) {
    elements.push(encodeDoubleMatrix('data', [[], []]));
  }

  let totalLen = header.length;
  for (const el of elements) totalLen += el.length;

  const out = new Uint8Array(totalLen);
  out.set(header, 0);
  let cursor = header.length;
  for (const el of elements) {
    out.set(el, cursor);
    cursor += el.length;
  }
  return out;
}
