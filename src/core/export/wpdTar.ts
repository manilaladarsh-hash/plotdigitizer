import type { ProjectDocument } from '../../types/domain.ts';
import { exportWpdJson, importWpdJson } from './projectInterop.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export interface TarEntry {
  name: string;
  data: Uint8Array;
  isDirectory?: boolean;
}

function writeString(buf: Uint8Array, offset: number, str: string, maxLen: number): void {
  const bytes = encoder.encode(str);
  const len = Math.min(bytes.length, maxLen);
  buf.set(bytes.subarray(0, len), offset);
}

function writeOctal(buf: Uint8Array, offset: number, value: number, width: number): void {
  const oct = Math.max(0, Math.floor(value)).toString(8);
  const padded = oct.padStart(width - 1, '0').slice(-(width - 1));
  writeString(buf, offset, padded, width - 1);
  buf[offset + width - 1] = 0;
}

function readString(buf: Uint8Array, offset: number, maxLen: number): string {
  let end = offset;
  const limit = offset + maxLen;
  while (end < limit && buf[end] !== 0) end++;
  return decoder.decode(buf.subarray(offset, end));
}

function readOctal(buf: Uint8Array, offset: number, maxLen: number): number {
  const raw = readString(buf, offset, maxLen).trim();
  if (!raw) return 0;
  return parseInt(raw, 8) || 0;
}

/**
 * Pure-TS POSIX USTAR `.tar` writer (512-byte header blocks + 1024-byte zero terminator).
 */
export function buildUstarTar(entries: readonly TarEntry[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  const mtime = Math.floor(Date.now() / 1000);

  for (const entry of entries) {
    const header = new Uint8Array(512);
    const isDir = Boolean(entry.isDirectory);
    const size = isDir ? 0 : entry.data.length;

    // Split long paths across USTAR prefix (155B) + name (100B) if needed
    let namePart = entry.name;
    let prefixPart = '';
    if (namePart.length > 100) {
      const splitIdx = namePart.lastIndexOf('/', 154);
      if (splitIdx > 0 && namePart.length - splitIdx - 1 <= 100) {
        prefixPart = namePart.slice(0, splitIdx);
        namePart = namePart.slice(splitIdx + 1);
      } else {
        namePart = namePart.slice(-100);
      }
    }

    writeString(header, 0, namePart, 100);
    writeOctal(header, 100, isDir ? 0o755 : 0o644, 8);
    writeOctal(header, 108, 0, 8);
    writeOctal(header, 116, 0, 8);
    writeOctal(header, 124, size, 12);
    writeOctal(header, 136, mtime, 12);

    // Fill checksum field with spaces prior to summing
    header.fill(0x20, 148, 156);
    header[156] = isDir ? 0x35 : 0x30; // '5' dir, '0' file
    writeString(header, 257, 'ustar', 6);
    header[262] = 0;
    writeString(header, 263, '00', 2);
    if (prefixPart) {
      writeString(header, 345, prefixPart, 155);
    }

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i]!;
    const chkOct = checksum.toString(8).padStart(6, '0').slice(-6);
    writeString(header, 148, chkOct, 6);
    header[154] = 0;
    header[155] = 0x20;

    blocks.push(header);

    if (!isDir && size > 0) {
      const paddedSize = Math.ceil(size / 512) * 512;
      const dataBlock = new Uint8Array(paddedSize);
      dataBlock.set(entry.data, 0);
      blocks.push(dataBlock);
    }
  }

  // Two 512-byte zero blocks terminate a POSIX TAR archive
  blocks.push(new Uint8Array(1024));

  let totalLen = 0;
  for (const b of blocks) totalLen += b.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const b of blocks) {
    out.set(b, cursor);
    cursor += b.length;
  }
  return out;
}

/**
 * Pure-TS POSIX USTAR `.tar` reader.
 */
export function parseUstarTar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const nameRaw = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const fullName = prefix ? `${prefix}/${nameRaw}` : nameRaw;
    const size = readOctal(header, 124, 12);
    const typeFlag = header[156];
    const isDirectory = typeFlag === 0x35 || fullName.endsWith('/');

    offset += 512;
    const dataEnd = Math.min(offset + size, bytes.length);
    const data = isDirectory ? new Uint8Array(0) : bytes.slice(offset, dataEnd);
    if (fullName) {
      entries.push({ name: fullName, data, isDirectory });
    }
    offset += Math.ceil(size / 512) * 512;
  }

  return entries;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function parseDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  return { mimeType: m[1]!, bytes: base64ToUint8(m[2]!) };
}

function mimeToExt(mime: string): string {
  switch (mime.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/svg+xml':
      return 'svg';
    default:
      return 'png';
  }
}

function extToMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/png';
}

async function readAllStreamChunks(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    return bytes;
  }
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());
  const readPromise = readAllStreamChunks(cs.readable);
  const [, result] = await Promise.all([writePromise, readPromise]);
  return result;
}

async function gzipDecompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Gzip decompression requires Web DecompressionStream support');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());
  const readPromise = readAllStreamChunks(ds.readable);
  const [, result] = await Promise.all([writePromise, readPromise]);
  return result;
}

/**
 * Export a PlotDigitizer project into an Automeris WebPlotDigitizer-compatible
 * POSIX USTAR `.tar` (or `.tar.gz` when `options.gzip` is true).
 */
export async function exportWpdTarArchive(
  project: ProjectDocument,
  options?: { gzip?: boolean },
): Promise<Uint8Array> {
  const slug =
    (project.title || 'wpd_project')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'wpd_project';

  const wpdJson = exportWpdJson(project);
  const wpdBytes = encoder.encode(JSON.stringify(wpdJson, null, 2));

  const entries: TarEntry[] = [];
  const imageNames: string[] = [];

  if (project.imageDataUrl) {
    const parsed = parseDataUrl(project.imageDataUrl);
    if (parsed) {
      const ext = mimeToExt(parsed.mimeType);
      const rawName = project.imageMeta?.name?.replace(/[^A-Za-z0-9._-]/g, '_') || `plot.${ext}`;
      const imageFileName = rawName.includes('.') ? rawName : `${rawName}.${ext}`;
      imageNames.push(imageFileName);
      entries.push({ name: `${slug}/${imageFileName}`, data: parsed.bytes });
    }
  }

  const infoObj = {
    version: [4, 0],
    json: 'wpd.json',
    images: imageNames,
  };
  const infoBytes = encoder.encode(JSON.stringify(infoObj, null, 2));

  const tarEntries: TarEntry[] = [
    { name: `${slug}/`, data: new Uint8Array(0), isDirectory: true },
    { name: `${slug}/info.json`, data: infoBytes },
    { name: `${slug}/wpd.json`, data: wpdBytes },
    ...entries,
  ];

  const tarBytes = buildUstarTar(tarEntries);
  if (options?.gzip) {
    return gzipCompress(tarBytes);
  }
  return tarBytes;
}

/**
 * Import an Automeris WebPlotDigitizer `.tar` or `.tar.gz` project archive.
 * Automatically detects gzip magic bytes `0x1F 0x8B` and decompresses transparently.
 */
export async function importWpdTarArchive(bytes: Uint8Array): Promise<ProjectDocument> {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const tarBytes = isGzip ? await gzipDecompress(bytes) : bytes;
  const entries = parseUstarTar(tarBytes);

  const findBySuffix = (suffix: string): TarEntry | undefined =>
    entries.find(
      (e) =>
        !e.isDirectory &&
        (e.name === suffix || e.name.endsWith(`/${suffix}`)),
    );

  const infoEntry = findBySuffix('info.json');
  let jsonFileName = 'wpd.json';
  let imageFileNames: string[] = [];

  if (infoEntry) {
    try {
      const info = JSON.parse(decoder.decode(infoEntry.data)) as {
        json?: string;
        images?: string[];
      };
      if (typeof info.json === 'string' && info.json.length > 0) {
        jsonFileName = info.json;
      }
      if (Array.isArray(info.images)) {
        imageFileNames = info.images.filter((s): s is string => typeof s === 'string');
      }
    } catch {
      // Fallback to wpd.json lookup if info.json is malformed
    }
  }

  const jsonEntry =
    findBySuffix(jsonFileName) ??
    entries.find((e) => !e.isDirectory && e.name.toLowerCase().endsWith('.json') && !e.name.endsWith('info.json'));

  if (!jsonEntry) {
    throw new Error('WPD TAR archive does not contain a wpd.json project file');
  }

  const project = importWpdJson(decoder.decode(jsonEntry.data));

  // Locate embedded source image if present
  let imageEntry: TarEntry | undefined;
  for (const imgName of imageFileNames) {
    imageEntry = findBySuffix(imgName);
    if (imageEntry) break;
  }
  if (!imageEntry) {
    imageEntry = entries.find(
      (e) =>
        !e.isDirectory &&
        /\.(png|jpe?g|webp|gif|svg)$/i.test(e.name),
    );
  }

  if (imageEntry && imageEntry.data.length > 0) {
    const fileName = imageEntry.name.split('/').pop() ?? 'plot.png';
    const mimeType = extToMime(fileName);
    const b64 = uint8ToBase64(imageEntry.data);
    project.imageDataUrl = `data:${mimeType};base64,${b64}`;
    if (!project.imageMeta) {
      project.imageMeta = {
        name: fileName,
        width: 0,
        height: 0,
        mimeType,
        loadedAtIso: new Date().toISOString(),
      };
    }
  }

  return project;
}
