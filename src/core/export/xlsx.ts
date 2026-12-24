import type { AxisSystem, Dataset, HeatmapSampleGrid } from '../../types/domain.ts';
import { buildDatasetColumns, sanitizeCsvTextCell } from './csv.ts';

const encoder = new TextEncoder();

// Standard IEEE 802.3 CRC-32 lookup table (polynomial 0xEDB88320)
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Pure-TS standards-compliant ZIP archive writer (STORE method 0, UTF-8 names, IEEE CRC-32).
 */
export function buildZipArchive(entries: readonly ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const checksum = crc32(data);
    const size = data.length;

    // Local file header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lView = new DataView(lfh.buffer);
    lView.setUint32(0, 0x04034b50, true);
    lView.setUint16(4, 20, true); // version needed: 2.0
    lView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lView.setUint16(8, 0, true); // compression: STORE
    lView.setUint16(10, 0, true); // mod time
    lView.setUint16(12, 0x5421, true); // mod date (2022-01-01)
    lView.setUint32(14, checksum, true);
    lView.setUint32(18, size, true);
    lView.setUint32(22, size, true);
    lView.setUint16(26, nameBytes.length, true);
    lView.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central directory header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cView = new DataView(cdh.buffer);
    cView.setUint32(0, 0x02014b50, true);
    cView.setUint16(4, 20, true); // version made by
    cView.setUint16(6, 20, true); // version needed
    cView.setUint16(8, 0x0800, true); // UTF-8 flag
    cView.setUint16(10, 0, true); // STORE
    cView.setUint16(12, 0, true);
    cView.setUint16(14, 0x5421, true);
    cView.setUint32(16, checksum, true);
    cView.setUint32(20, size, true);
    cView.setUint32(24, size, true);
    cView.setUint16(28, nameBytes.length, true);
    cView.setUint16(30, 0, true); // extra length
    cView.setUint16(32, 0, true); // comment length
    cView.setUint16(34, 0, true); // disk start
    cView.setUint16(36, 0, true); // internal attrs
    cView.setUint32(38, 0, true); // external attrs
    cView.setUint32(42, offset, true); // local header offset
    cdh.set(nameBytes, 46);
    centralParts.push(cdh);

    offset += lfh.length + size;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  // End of Central Directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(4, 0, true);
  eView.setUint16(6, 0, true);
  eView.setUint16(8, entries.length, true);
  eView.setUint16(10, entries.length, true);
  eView.setUint32(12, cdSize, true);
  eView.setUint32(16, cdOffset, true);
  eView.setUint16(20, 0, true);

  const totalSize = cdOffset + cdSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnLetters(colIndex0: number): string {
  let n = colIndex0 + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function sanitizeSheetName(raw: string, used: Set<string>): string {
  let clean = raw
    .replace(/[\\/?*[\]:]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!clean) clean = 'Sheet';
  clean = clean.slice(0, 31);

  if (!used.has(clean.toLowerCase())) {
    used.add(clean.toLowerCase());
    return clean;
  }
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tag = `_${suffix}`;
    const candidate = `${clean.slice(0, 31 - tag.length)}${tag}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `Sheet_${used.size + 1}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

type SheetCell = { type: 'number'; value: number } | { type: 'string'; value: string } | null;

function buildWorksheetXml(rows: readonly (readonly SheetCell[])[]): string {
  const rowXmlParts: string[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const cellXmlParts: string[] = [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (!cell) continue;
      const ref = `${columnLetters(c)}${r + 1}`;
      if (cell.type === 'number' && Number.isFinite(cell.value)) {
        cellXmlParts.push(`<c r="${ref}" t="n"><v>${cell.value}</v></c>`);
      } else if (cell.type === 'string') {
        const safe = sanitizeCsvTextCell(cell.value, true);
        cellXmlParts.push(`<c r="${ref}" t="inlineStr"><is><t>${escapeXml(safe)}</t></is></c>`);
      }
    }
    rowXmlParts.push(`<row r="${r + 1}">${cellXmlParts.join('')}</row>`);
  }

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowXmlParts.join('')}</sheetData>` +
    '</worksheet>'
  );
}

/**
 * Pure-TS Office Open XML (.xlsx) workbook generator (zero external dependencies).
 */
export async function exportXlsx(
  datasets: Dataset[],
  axisSystems: AxisSystem[],
  heatmapGrid?: HeatmapSampleGrid | null,
): Promise<Uint8Array> {
  const axisById = new Map<string, AxisSystem>(axisSystems.map((a) => [a.id, a]));
  const usedNames = new Set<string>();
  const sheets: Array<{ name: string; xml: string }> = [];

  for (const ds of datasets) {
    const sheetName = sanitizeSheetName(ds.name || 'Dataset', usedNames);
    const axis = axisById.get(ds.axisSystemId);
    const pts = ds.points.filter((p) => !p.excluded);
    const cols = buildDatasetColumns(ds, axis, pts, true, false);

    const rows: SheetCell[][] = [];
    rows.push(cols.map((col) => ({ type: 'string', value: col.header })));
    for (const pt of pts) {
      rows.push(
        cols.map((col): SheetCell => {
          const v = col.extract(pt);
          if (col.isNumeric) {
            return typeof v === 'number' && Number.isFinite(v)
              ? { type: 'number', value: v }
              : null;
          }
          return v !== undefined && v !== null && String(v).length > 0
            ? { type: 'string', value: String(v) }
            : null;
        }),
      );
    }
    sheets.push({ name: sheetName, xml: buildWorksheetXml(rows) });
  }

  if (heatmapGrid && heatmapGrid.nx > 0 && heatmapGrid.ny > 0) {
    const matrixName = sanitizeSheetName('Heatmap Matrix', usedNames);
    const rows: SheetCell[][] = [];
    rows.push([
      { type: 'string', value: 'y/x' },
      ...heatmapGrid.xValues.map((x): SheetCell => ({ type: 'number', value: x })),
    ]);
    for (let r = 0; r < heatmapGrid.ny; r++) {
      const row: SheetCell[] = [{ type: 'number', value: heatmapGrid.yValues[r] ?? 0 }];
      for (let c = 0; c < heatmapGrid.nx; c++) {
        const z = heatmapGrid.zValues[r * heatmapGrid.nx + c];
        row.push(typeof z === 'number' && Number.isFinite(z) ? { type: 'number', value: z } : null);
      }
      rows.push(row);
    }
    sheets.push({ name: matrixName, xml: buildWorksheetXml(rows) });
  }

  if (sheets.length === 0) {
    sheets.push({ name: 'Data', xml: buildWorksheetXml([[{ type: 'string', value: 'No data' }]]) });
  }

  const sheetOverrides = sheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheetOverrides +
    '</Types>';

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookSheetsXml = sheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join('');

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${workbookSheetsXml}</sheets>` +
    '</workbook>';

  const workbookRelsEntries = sheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join('');

  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    workbookRelsEntries +
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
    '</styleSheet>';

  const zipEntries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
    { name: 'xl/styles.xml', data: encoder.encode(stylesXml) },
  ];

  sheets.forEach((s, idx) => {
    zipEntries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: encoder.encode(s.xml),
    });
  });

  return buildZipArchive(zipEntries);
}
