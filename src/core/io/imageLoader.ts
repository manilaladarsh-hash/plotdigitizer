import type { LoadedImagePayload } from '../../types/contracts.ts';
import type { SourceImageMeta } from '../../types/domain.ts';

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export async function computeSha256Hex(data: ArrayBuffer | Uint8Array): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof subtle.digest !== 'function') return undefined;
    const view =
      data instanceof Uint8Array
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
    const copy = new Uint8Array(view.length);
    copy.set(view);
    const digest = await subtle.digest('SHA-256', copy.buffer);
    return bytesToHex(new Uint8Array(digest));
  } catch {
    return undefined;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64DataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  const mimeType = m[1]!;
  const b64 = m[2]!;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return { mimeType, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { mimeType, bytes };
}

function inferMimeType(dataUrl: string, fallback = 'image/png'): string {
  const m = /^data:([^;,]+)/.exec(dataUrl);
  return m?.[1] || fallback;
}

function loadHtmlImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('Image decoding requires a browser DOM environment'));
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image from data URL'));
    img.src = dataUrl;
  });
}

function renderImageToImageData(img: HTMLImageElement): ImageData {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width <= 0 || height <= 0) {
    throw new Error('Loaded image has zero dimensions');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas rendering context');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

/**
 * Decode an image from a `data:` URL into a `LoadedImagePayload` with SHA-256 provenance.
 */
export async function loadImageFromDataUrl(
  dataUrl: string,
  name = 'image.png',
): Promise<LoadedImagePayload> {
  const parsed = decodeBase64DataUrl(dataUrl);
  const mimeType = parsed?.mimeType ?? inferMimeType(dataUrl);
  const hashInput = parsed ? parsed.bytes : new TextEncoder().encode(dataUrl);

  const [img, sha256] = await Promise.all([
    loadHtmlImage(dataUrl),
    computeSha256Hex(hashInput),
  ]);

  const imageData = renderImageToImageData(img);
  const meta: SourceImageMeta = {
    name,
    width: imageData.width,
    height: imageData.height,
    mimeType,
    sha256,
    loadedAtIso: new Date().toISOString(),
  };

  return { dataUrl, imageData, meta };
}

/**
 * Load an image `File` (PNG, JPEG, WebP, GIF, SVG, BMP) locally with SHA-256 provenance.
 */
export async function loadImageFromFile(file: File): Promise<LoadedImagePayload> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const mimeType = file.type || 'image/png';
  const dataUrl = `data:${mimeType};base64,${uint8ToBase64(bytes)}`;

  const [img, sha256] = await Promise.all([
    loadHtmlImage(dataUrl),
    computeSha256Hex(bytes),
  ]);

  const imageData = renderImageToImageData(img);
  const meta: SourceImageMeta = {
    name: file.name || 'figure.png',
    width: imageData.width,
    height: imageData.height,
    mimeType,
    sha256,
    loadedAtIso: new Date().toISOString(),
  };

  return { dataUrl, imageData, meta };
}

/**
 * Extract and load an image pasted from the system clipboard (`Ctrl+V`).
 */
export async function loadImageFromClipboard(
  event: ClipboardEvent,
): Promise<LoadedImagePayload | null> {
  const clipboard = event.clipboardData;
  if (!clipboard) return null;

  if (clipboard.items) {
    for (let i = 0; i < clipboard.items.length; i++) {
      const item = clipboard.items[i];
      if (item && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          return loadImageFromFile(file);
        }
      }
    }
  }

  if (clipboard.files) {
    for (let i = 0; i < clipboard.files.length; i++) {
      const file = clipboard.files[i];
      if (file && file.type.startsWith('image/')) {
        return loadImageFromFile(file);
      }
    }
  }

  return null;
}
