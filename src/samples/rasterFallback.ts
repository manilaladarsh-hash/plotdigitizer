import { crc32 } from '../core/export/xlsx.ts';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

export function parseHexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return [15, 23, 42];
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
}

export function createImageDataSafe(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): ImageData {
  if (typeof ImageData !== 'undefined') {
    const out = new ImageData(width, height);
    out.data.set(data);
    return out;
  }
  return {
    data,
    width,
    height,
    colorSpace: 'srgb',
  } as ImageData;
}

/**
 * Lightweight deterministic RGBA software rasterizer used in headless Node environments
 * where HTML5 Canvas DOM is unavailable, guaranteeing real pixel-accurate sample images.
 */
export class SoftwareCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    this.fillRect(0, 0, width, height, '#FFFFFF');
  }

  blendPixel(x: number, y: number, r: number, g: number, b: number, alpha = 1): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || alpha <= 0) return;
    const idx = (y * this.width + x) * 4;
    if (alpha >= 0.999) {
      this.data[idx] = r;
      this.data[idx + 1] = g;
      this.data[idx + 2] = b;
      this.data[idx + 3] = 255;
      return;
    }
    const inv = 1 - alpha;
    this.data[idx] = clampByte(r * alpha + this.data[idx]! * inv);
    this.data[idx + 1] = clampByte(g * alpha + this.data[idx + 1]! * inv);
    this.data[idx + 2] = clampByte(b * alpha + this.data[idx + 2]! * inv);
    this.data[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, hex: string, alpha = 1): void {
    const [r, g, b] = parseHexRgb(hex);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.blendPixel(px, py, r, g, b, alpha);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, hex: string, lineWidth = 1): void {
    this.drawLine(x, y, x + w, y, hex, lineWidth);
    this.drawLine(x + w, y, x + w, y + h, hex, lineWidth);
    this.drawLine(x + w, y + h, x, y + h, hex, lineWidth);
    this.drawLine(x, y + h, x, y, hex, lineWidth);
  }

  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    hex: string,
    lineWidth = 1.5,
    alpha = 1,
  ): void {
    const [r, g, b] = parseHexRgb(hex);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const halfW = Math.max(0.5, lineWidth * 0.5);
    const pad = Math.ceil(halfW + 1);

    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1) + pad));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + pad));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        let dist: number;
        if (len2 < 1e-9) {
          dist = Math.hypot(px - x0, py - y0);
        } else {
          const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
          dist = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
        }
        const cov = Math.max(0, Math.min(1, halfW + 0.5 - dist));
        if (cov > 0) {
          this.blendPixel(px, py, r, g, b, cov * alpha);
        }
      }
    }
  }

  drawPolyline(
    pts: ReadonlyArray<{ px: number; py: number }>,
    hex: string,
    lineWidth = 2,
    alpha = 1,
  ): void {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      this.drawLine(a.px, a.py, b.px, b.py, hex, lineWidth, alpha);
    }
  }

  fillCircle(cx: number, cy: number, radius: number, hex: string, alpha = 1): void {
    const [r, g, b] = parseHexRgb(hex);
    const pad = Math.ceil(radius + 1);
    const minX = Math.max(0, Math.floor(cx - pad));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + pad));
    const minY = Math.max(0, Math.floor(cy - pad));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + pad));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dist = Math.hypot(px - cx, py - cy);
        const cov = Math.max(0, Math.min(1, radius + 0.5 - dist));
        if (cov > 0) this.blendPixel(px, py, r, g, b, cov * alpha);
      }
    }
  }

  strokeCircle(cx: number, cy: number, radius: number, hex: string, lineWidth = 1, alpha = 1): void {
    const [r, g, b] = parseHexRgb(hex);
    const halfW = Math.max(0.5, lineWidth * 0.5);
    const pad = Math.ceil(radius + halfW + 1);
    const minX = Math.max(0, Math.floor(cx - pad));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + pad));
    const minY = Math.max(0, Math.floor(cy - pad));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + pad));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dist = Math.abs(Math.hypot(px - cx, py - cy) - radius);
        const cov = Math.max(0, Math.min(1, halfW + 0.5 - dist));
        if (cov > 0) this.blendPixel(px, py, r, g, b, cov * alpha);
      }
    }
  }

  toImageData(): ImageData {
    return createImageDataSafe(this.data, this.width, this.height);
  }
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + payload.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(payload, 8);
  const crcInput = chunk.subarray(4, 8 + payload.length);
  view.setUint32(8 + payload.length, crc32(crcInput), false);
  return chunk;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Pure-TS standards-compliant PNG encoder (uncompressed zlib stored blocks)
 * used as Node fallback so `generateSampleImage()` always returns a genuine PNG data URL.
 */
export function encodeRgbaToPngDataUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): string {
  // Raw PNG scanlines: 1 filter byte (0 = None) + width*3 RGB bytes per row (opaque figures)
  const stride = 1 + width * 3;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const srcRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      raw[rowOff + 1 + x * 3] = rgba[srcRow + x * 4]!;
      raw[rowOff + 2 + x * 3] = rgba[srcRow + x * 4 + 1]!;
      raw[rowOff + 3 + x * 3] = rgba[srcRow + x * 4 + 2]!;
    }
  }

  // Wrap raw scanlines in valid zlib stream with stored (non-compressed) DEFLATE blocks (max 65535B each)
  const MAX_BLOCK = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const zlibLen = 2 + raw.length + numBlocks * 5 + 4;
  const zlib = new Uint8Array(zlibLen);
  zlib[0] = 0x78; // CMF: deflate, 32K window
  zlib[1] = 0x01; // FLG: no dict, check bits valid (0x7801 % 31 === 0)

  let outPos = 2;
  let inPos = 0;
  for (let b = 0; b < numBlocks; b++) {
    const rem = raw.length - inPos;
    const blockLen = Math.min(MAX_BLOCK, rem);
    const isFinal = b === numBlocks - 1 ? 1 : 0;
    zlib[outPos++] = isFinal; // BFINAL | BTYPE=00 (stored)
    zlib[outPos++] = blockLen & 0xff;
    zlib[outPos++] = (blockLen >>> 8) & 0xff;
    const nlen = ~blockLen & 0xffff;
    zlib[outPos++] = nlen & 0xff;
    zlib[outPos++] = (nlen >>> 8) & 0xff;
    zlib.set(raw.subarray(inPos, inPos + blockLen), outPos);
    outPos += blockLen;
    inPos += blockLen;
  }

  const zView = new DataView(zlib.buffer);
  zView.setUint32(outPos, adler32(raw), false);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', zlib);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let p = 0;
  png.set(sig, p);
  p += sig.length;
  png.set(cIhdr, p);
  p += cIhdr.length;
  png.set(cIdat, p);
  p += cIdat.length;
  png.set(cIend, p);

  return `data:image/png;base64,${uint8ToBase64(png)}`;
}
