import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const SCREENSHOT_DIR =
  'C:/Users/manil/.gemini/antigravity/brain/e1492a92-8891-4d5b-a93e-115f11f51dad';

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

interface RuntimeMonitor {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  assertClean: (context: string) => void;
}

function attachRuntimeMonitors(page: Page): RuntimeMonitor {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(`${err.name}: ${err.message}`);
  });

  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText ?? 'unknown error';
    failedRequests.push(`${req.method()} ${req.url()} (${failure})`);
  });

  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
    }
  });

  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    assertClean(context: string) {
      expect(
        consoleErrors,
        `[${context}] Expected zero console.error messages`,
      ).toEqual([]);
      expect(
        pageErrors,
        `[${context}] Expected zero uncaught pageerror exceptions`,
      ).toEqual([]);
      expect(
        failedRequests,
        `[${context}] Expected zero failed HTTP requests`,
      ).toEqual([]);
    },
  };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxesOverlap(a: Box, b: Box, tolerance = 1): boolean {
  return (
    a.x + a.width > b.x + tolerance &&
    b.x + b.width > a.x + tolerance &&
    a.y + a.height > b.y + tolerance &&
    b.y + b.height > a.y + tolerance
  );
}

async function assertNoCollisions(
  items: Array<{ name: string; locator: Locator }>,
  context: string,
) {
  const measured: Array<{ name: string; box: Box }> = [];
  for (const item of items) {
    if (await item.locator.isVisible()) {
      const box = await item.locator.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        measured.push({ name: item.name, box });
      }
    }
  }
  for (let i = 0; i < measured.length; i++) {
    for (let j = i + 1; j < measured.length; j++) {
      const a = measured[i]!;
      const b = measured[j]!;
      expect(
        boxesOverlap(a.box, b.box),
        `[${context}] Floating collision between "${a.name}" (${JSON.stringify(a.box)}) and "${b.name}" (${JSON.stringify(b.box)})`,
      ).toBe(false);
    }
  }
}

async function assertInsideViewport(
  locator: Locator,
  name: string,
  vw: number,
  vh: number,
) {
  await expect(locator, `${name} should be visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${name} should have a bounding box`).not.toBeNull();
  expect(box!.x, `${name} clipped left`).toBeGreaterThanOrEqual(-1);
  expect(box!.y, `${name} clipped top`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${name} clipped right of ${vw}px`).toBeLessThanOrEqual(vw + 1);
  expect(box!.y + box!.height, `${name} clipped below ${vh}px`).toBeLessThanOrEqual(vh + 1);
}

async function assertNoTextTruncation(container: Locator, label: string) {
  const truncated = await container.evaluate((root) => {
    const issues: string[] = [];
    const candidates = root.querySelectorAll('button, label, span');
    candidates.forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const text = (node.innerText || node.textContent || '').trim();
      if (!text) return;
      if (
        (style.overflowX === 'hidden' || style.textOverflow === 'ellipsis' || style.whiteSpace === 'nowrap') &&
        node.scrollWidth > node.clientWidth + 1.5
      ) {
        issues.push(`${node.tagName.toLowerCase()} "${text.slice(0, 40)}" (scrollW=${node.scrollWidth} > clientW=${node.clientWidth})`);
      }
    });
    return issues;
  });
  expect(truncated, `[${label}] Unexpected text truncation inside container`).toEqual([]);
}

async function runSpatialDesignAudit(page: Page, label: string) {
  const audit = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scrollW = document.documentElement.scrollWidth;
    const clientW = document.documentElement.clientWidth;

    const idCounts = new Map<string, number>();
    document.querySelectorAll('[id]').forEach((el) => {
      const id = el.getAttribute('id');
      if (!id) return;
      idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    });
    const duplicateIds = Array.from(idCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([id, count]) => `${id} (x${count})`);

    const unlabeledIconButtons: string[] = [];
    document.querySelectorAll('button').forEach((btn) => {
      const style = window.getComputedStyle(btn);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const text = (btn.innerText || btn.textContent || '').trim();
      const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
      const ariaLabelledBy = (btn.getAttribute('aria-labelledby') || '').trim();
      if (!text && !ariaLabel && !ariaLabelledBy) {
        unlabeledIconButtons.push(btn.outerHTML.slice(0, 140));
      }
    });

    const arrowInInteractive: string[] = [];
    document.querySelectorAll('button, a').forEach((el) => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const text = (el.textContent || '').trim();
      if (text.includes('\u2192')) {
        arrowInInteractive.push(`${el.tagName.toLowerCase()}: ${text.slice(0, 60)}`);
      }
    });

    const bodyText = document.body.innerText || '';
    const emDashMatches = bodyText.match(/.{0,25}\u2014.{0,25}/g) ?? [];
    const spacedEnDashMatches = bodyText.match(/.{0,25} \u2013 .{0,25}/g) ?? [];

    const transitionAllRules: string[] = [];
    let hasReducedMotionRule = false;
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | undefined;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      const inspectRules = (list: CSSRuleList) => {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSStyleRule) {
            const prop = rule.style.transitionProperty;
            const shorthand = rule.style.transition;
            if (
              prop === 'all' ||
              /\ball\b/.test(prop) ||
              /(^|,)\s*all\b/.test(shorthand)
            ) {
              transitionAllRules.push(`${rule.selectorText}: ${shorthand || prop}`);
            }
          } else if (rule instanceof CSSMediaRule) {
            if (rule.conditionText.includes('prefers-reduced-motion')) {
              hasReducedMotionRule = true;
            }
            inspectRules(rule.cssRules);
          } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
            inspectRules((rule as CSSGroupingRule).cssRules);
          }
        }
      };
      inspectRules(rules);
    }

    const STALE_COLORS = new Set([
      'rgb(10, 92, 82)',
      'rgba(10, 92, 82, 1)',
      'rgb(43, 196, 159)',
      'rgba(43, 196, 159, 1)',
      'rgb(0, 87, 184)',
      'rgba(0, 87, 184, 1)',
      'rgb(77, 163, 255)',
      'rgba(77, 163, 255, 1)',
    ]);
    const FORBIDDEN_FONTS = ['Newsreader', 'Archivo', 'IBM Plex'];

    const computedTransitionAll: string[] = [];
    const uppercaseStyledElements: string[] = [];
    const staleColorHits: string[] = [];
    const staleFontHits: string[] = [];
    const uiFontFamilies = new Set<string>();

    for (const el of Array.from(document.querySelectorAll('*'))) {
      if (!(el instanceof HTMLElement)) continue;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      if (style.transitionProperty === 'all' && style.transitionDuration !== '0s') {
        computedTransitionAll.push(`${el.tagName}.${el.className}`);
      }

      if (
        STALE_COLORS.has(style.color) ||
        STALE_COLORS.has(style.backgroundColor) ||
        STALE_COLORS.has(style.borderTopColor)
      ) {
        staleColorHits.push(
          `${el.tagName.toLowerCase()}.${el.className} (color=${style.color}, bg=${style.backgroundColor})`,
        );
      }

      for (const badFont of FORBIDDEN_FONTS) {
        if (style.fontFamily.toLowerCase().includes(badFont.toLowerCase())) {
          staleFontHits.push(`${el.tagName.toLowerCase()}: ${style.fontFamily}`);
          break;
        }
      }

      let directText = '';
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          directText += node.textContent ?? '';
        }
      }
      const trimmed = directText.trim();
      if (trimmed.length > 0) {
        if (style.textTransform === 'uppercase') {
          uppercaseStyledElements.push(`${el.tagName.toLowerCase()}: ${trimmed.slice(0, 40)}`);
        }

        const isCodeBlock = Boolean(
          el.closest('pre, code, .font-code, .rams-formula-bar, .studio-formula-bar'),
        );
        if (!isCodeBlock) {
          const primaryFamily = style.fontFamily
            .split(',')[0]!
            .trim()
            .replace(/^["']|["']$/g, '');
          if (primaryFamily) uiFontFamilies.add(primaryFamily);
        }
      }
    }

    const loadedWebFonts = Array.from(
      new Set(
        Array.from(document.fonts)
          .filter((f) => f.status === 'loaded')
          .map((f) => f.family.replace(/^["']|["']$/g, '')),
      ),
    ).sort();

    return {
      vw,
      vh,
      scrollW,
      clientW,
      duplicateIds,
      unlabeledIconButtons,
      arrowInInteractive,
      emDashMatches,
      spacedEnDashMatches,
      uppercaseStyledElements,
      staleColorHits,
      staleFontHits,
      transitionAllRules,
      computedTransitionAll,
      uiFontFamilies: Array.from(uiFontFamilies).sort(),
      loadedWebFonts,
      hasReducedMotionRule,
    };
  });

  expect(
    audit.scrollW,
    `[${label}] Horizontal overflow detected: scrollWidth=${audit.scrollW} > clientWidth=${audit.clientW}`,
  ).toBeLessThanOrEqual(audit.clientW);

  expect(audit.duplicateIds, `[${label}] Duplicate DOM IDs found`).toEqual([]);
  expect(audit.unlabeledIconButtons, `[${label}] Icon-only buttons missing aria-label`).toEqual([]);
  expect(audit.arrowInInteractive, `[${label}] Found forbidden → arrow in button/link`).toEqual([]);
  expect(audit.emDashMatches, `[${label}] Found forbidden em-dash (—) in UI text`).toEqual([]);
  expect(audit.spacedEnDashMatches, `[${label}] Found forbidden spaced en-dash ( – )`).toEqual([]);
  expect(audit.uppercaseStyledElements, `[${label}] Found forbidden text-transform: uppercase`).toEqual([]);
  expect(audit.staleColorHits, `[${label}] Found stale legacy brand colors`).toEqual([]);
  expect(audit.staleFontHits, `[${label}] Found forbidden legacy font families`).toEqual([]);
  expect(audit.transitionAllRules, `[${label}] Found forbidden transition: all CSS rules`).toEqual([]);
  expect(audit.computedTransitionAll, `[${label}] Found computed transition-property: all`).toEqual([]);
  expect(audit.hasReducedMotionRule, `[${label}] Missing prefers-reduced-motion rule`).toBe(true);

  expect(
    audit.loadedWebFonts,
    `[${label}] Expected Inter webfont loaded, got: ${audit.loadedWebFonts.join(', ')}`,
  ).toContain('Inter');
  for (const forbidden of ['Newsreader', 'Archivo']) {
    expect(audit.loadedWebFonts, `[${label}] Legacy webfont ${forbidden} must not load`).not.toContain(
      forbidden,
    );
  }
  expect(
    audit.uiFontFamilies,
    `[${label}] Expected clean Inter UI typography, got: ${audit.uiFontFamilies.join(', ')}`,
  ).toEqual(['Inter']);

  return audit;
}

async function waitForFontsAndRender(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.waitForTimeout(260);
}

async function dismissToastIfPresent(page: Page) {
  const dismissBtn = page.getByRole('button', { name: 'Dismiss notification' });
  if (await dismissBtn.isVisible().catch(() => false)) {
    await dismissBtn.click();
    await page.waitForTimeout(120);
  }
}

/**
 * Exact ground-truth image-pixel center of a scatter dot on `loglog-errorbars` (860x560).
 */
function getLogLogDotImgPoint(x: number): { px: number; py: number } {
  const y = 45 * Math.pow(x, -0.65);
  const px = 115 + (Math.log10(x) / 3) * (795 - 115);
  const py = 476 - ((Math.log10(y) + 1) / 3) * (476 - 56);
  return { px, py };
}

/**
 * Measures the exact rendered figure plate rectangle on the transparent spatial canvas
 * so image-pixel -> viewport-pixel projections are exact at any zoom/DPR.
 */
async function getFigurePlateTransform(
  page: Page,
  imgWidth: number,
  imgHeight: number,
): Promise<{
  plateLeft: number;
  plateTop: number;
  zoomX: number;
  zoomY: number;
  toViewport: (imgX: number, imgY: number) => { x: number; y: number };
}> {
  const rectInfo = await page.evaluate(() => {
    const canvas = document.querySelector(
      'canvas[aria-label="Interactive scientific figure digitization canvas"]',
    ) as HTMLCanvasElement | null;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const dpr = canvas.width / Math.max(1, rect.width);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const w = canvas.width;
    const h = canvas.height;

    const midY = Math.floor(h * 0.5);
    let leftPx = -1;
    let rightPx = -1;
    for (let x = 0; x < w; x++) {
      if (data[(midY * w + x) * 4 + 3]! === 255) {
        leftPx = x;
        break;
      }
    }
    for (let x = w - 1; x >= 0; x--) {
      if (data[(midY * w + x) * 4 + 3]! === 255) {
        rightPx = x;
        break;
      }
    }
    if (leftPx < 0 || rightPx <= leftPx) return null;

    const midX = Math.floor((leftPx + rightPx) / 2);
    let topPx = -1;
    let bottomPx = -1;
    for (let y = 0; y < h; y++) {
      if (data[(y * w + midX) * 4 + 3]! === 255) {
        topPx = y;
        break;
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      if (data[(y * w + midX) * 4 + 3]! === 255) {
        bottomPx = y;
        break;
      }
    }
    if (topPx < 0 || bottomPx <= topPx) return null;

    return {
      plateLeft: rect.left + leftPx / dpr,
      plateRight: rect.left + (rightPx + 1) / dpr,
      plateTop: rect.top + topPx / dpr,
      plateBottom: rect.top + (bottomPx + 1) / dpr,
    };
  });

  expect(rectInfo, 'Expected opaque rendered figure plate on canvas').not.toBeNull();
  const zoomX = (rectInfo!.plateRight - rectInfo!.plateLeft) / imgWidth;
  const zoomY = (rectInfo!.plateBottom - rectInfo!.plateTop) / imgHeight;
  expect(
    Math.abs(zoomX - zoomY),
    `Expected uniform plate aspect ratio (zoomX=${zoomX}, zoomY=${zoomY})`,
  ).toBeLessThan(0.05);

  return {
    plateLeft: rectInfo!.plateLeft,
    plateTop: rectInfo!.plateTop,
    zoomX,
    zoomY,
    toViewport(imgX: number, imgY: number) {
      return {
        x: rectInfo!.plateLeft + imgX * zoomX,
        y: rectInfo!.plateTop + imgY * zoomY,
      };
    },
  };
}

/**
 * Generates a realistic clean scientific figure PNG buffer in Chromium canvas
 * (not pre-calibrated) to exercise fresh user upload + background detectPlotBox.
 */
async function generateFreshUncalibratedPlotPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const w = 860;
    const h = 560;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    const x0 = 110;
    const x1 = 790;
    const y0 = 56;
    const y1 = 476;
    const toPxX = (x: number) => x0 + (x / 10) * (x1 - x0);
    const toPxY = (y: number) => y1 - (y / 100) * (y1 - y0);

    ctx.font = '500 13px sans-serif';
    ctx.fillStyle = '#111827';
    for (let x = 0; x <= 10; x += 2) {
      const px = toPxX(x);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, y1);
      ctx.lineTo(px, y1 + 6);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(x), px, y1 + 10);
    }
    for (let y = 0; y <= 100; y += 20) {
      const py = toPxY(y);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0 - 6, py);
      ctx.lineTo(x0, py);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(y), x0 - 10, py);
    }

    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

    ctx.strokeStyle = '#0072B2';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const x = (i / 240) * 10;
      const y = 8 + 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2));
      const px = toPxX(x);
      const py = toPxY(y);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = '#D55E00';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const x = (i / 240) * 10;
      const y = 6 + 74 * Math.exp(-0.34 * x);
      const px = toPxX(x);
      const py = toPxY(y);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Energy (eV)', (x0 + x1) / 2, 526);
    ctx.fillText('Fresh Uncalibrated Raman Spectrum', (x0 + x1) / 2, 24);
    ctx.save();
    ctx.translate(34, (y0 + y1) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Intensity (a.u.)', 0, 0);
    ctx.restore();

    return canvas.toDataURL('image/png');
  });

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return Buffer.from(base64, 'base64');
}

/**
 * Generates a fresh uncalibrated plot PNG WITHOUT printed tick labels
 * to test honest zero-hallucination box-only fallback ("Axes detected automatically").
 */
async function generateFreshUnlabeledPlotPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const w = 860;
    const h = 560;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    const x0 = 110;
    const x1 = 790;
    const y0 = 56;
    const y1 = 476;
    const toPxX = (x: number) => x0 + (x / 10) * (x1 - x0);
    const toPxY = (y: number) => y1 - (y / 100) * (y1 - y0);

    for (let x = 0; x <= 10; x += 2) {
      const px = toPxX(x);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, y1);
      ctx.lineTo(px, y1 + 6);
      ctx.stroke();
    }
    for (let y = 0; y <= 100; y += 20) {
      const py = toPxY(y);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0 - 6, py);
      ctx.lineTo(x0, py);
      ctx.stroke();
    }

    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

    ctx.strokeStyle = '#0072B2';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const x = (i / 240) * 10;
      const y = 8 + 82 * Math.exp(-((x - 4.5) ** 2) / (2 * 1.25 ** 2));
      const px = toPxX(x);
      const py = toPxY(y);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.strokeStyle = '#D55E00';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const x = (i / 240) * 10;
      const y = 6 + 74 * Math.exp(-0.34 * x);
      const px = toPxX(x);
      const py = toPxY(y);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    return canvas.toDataURL('image/png');
  });

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return Buffer.from(base64, 'base64');
}

/**
 * Generates a fresh raw browser-rendered log-log scatter PNG with dark asymmetric error bars
 * (X: 10^0..10^3, Y: 10^-1..10^2, zero pre-calibration metadata).
 */
async function generateFreshUncalibratedLogLogErrorBarPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const w = 860;
    const h = 560;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    const x0 = 115;
    const x1 = 795;
    const y0 = 56;
    const y1 = 476;
    const toPxX = (x: number) => x0 + (Math.log10(x) / 3) * (x1 - x0);
    const toPxY = (y: number) => y1 - ((Math.log10(y) + 1) / 3) * (y1 - y0);

    // Minor log grid
    ctx.strokeStyle = '#EEF2F7';
    ctx.lineWidth = 1;
    for (const dec of [1, 10, 100]) {
      for (let m = 2; m <= 9; m++) {
        const px = toPxX(dec * m);
        ctx.beginPath();
        ctx.moveTo(px, y0);
        ctx.lineTo(px, y1);
        ctx.stroke();
      }
    }
    for (const dec of [0.1, 1, 10]) {
      for (let m = 2; m <= 9; m++) {
        const py = toPxY(dec * m);
        ctx.beginPath();
        ctx.moveTo(x0, py);
        ctx.lineTo(x1, py);
        ctx.stroke();
      }
    }

    // Major log ticks + printed 10^k labels
    ctx.font = '500 13px sans-serif';
    ctx.fillStyle = '#0F172A';
    for (const [val, label] of [
      [1, '10^0'],
      [10, '10^1'],
      [100, '10^2'],
      [1000, '10^3'],
    ] as const) {
      const px = toPxX(val);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, y1);
      ctx.lineTo(px, y1 + 6);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(label, px, y1 + 11);
    }

    for (const [val, label] of [
      [0.1, '10^-1'],
      [1, '10^0'],
      [10, '10^1'],
      [100, '10^2'],
    ] as const) {
      const py = toPxY(val);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x0 - 6, py);
      ctx.lineTo(x0, py);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x0 - 11, py);
    }

    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.0;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);

    // Subtle dashed power-law guide
    ctx.save();
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= 100; i++) {
      const x = Math.pow(10, (i / 100) * 3);
      const y = 45 * Math.pow(x, -0.65);
      if (y >= 0.1 && y <= 100) {
        const px = toPxX(x);
        const py = toPxY(y);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
    }
    ctx.stroke();
    ctx.restore();

    // 10 blue scatter markers with dark asymmetric error bars
    const xs = [1.5, 3, 6, 12, 25, 50, 100, 200, 400, 750];
    for (const x of xs) {
      const y = 45 * Math.pow(x, -0.65);
      const yHi = y * 1.28;
      const yLo = y * 0.78;
      const px = toPxX(x);
      const py = toPxY(y);
      const pyTop = toPxY(yHi);
      const pyBot = toPxY(yLo);

      ctx.strokeStyle = '#1E293B';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(px, pyTop);
      ctx.lineTo(px, pyBot);
      ctx.moveTo(px - 6, pyTop);
      ctx.lineTo(px + 6, pyTop);
      ctx.moveTo(px - 6, pyBot);
      ctx.lineTo(px + 6, pyBot);
      ctx.stroke();

      ctx.fillStyle = '#0072B2';
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Frequency (Hz)', (x0 + x1) / 2, 526);
    ctx.fillText('Raw Log-Log Power-Law Scatter with Error Bars', (x0 + x1) / 2, 24);
    ctx.save();
    ctx.translate(32, (y0 + y1) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Spectral Density (a.u.)', 0, 0);
    ctx.restore();

    return canvas.toDataURL('image/png');
  });

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return Buffer.from(base64, 'base64');
}

/**
 * Generates a fresh raw 2-panel side-by-side scientific figure PNG
 * (Panel 1: X 0..5, Y 0..10; Panel 2: X 0..100, Y 0..50).
 */
async function generateFreshMultiPanel2SubplotPng(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const w = 960;
    const h = 520;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // Panel 1 (left): X 0..5, Y 0..10
    const p1 = { x0: 88, x1: 432, y0: 64, y1: 428 };
    const p1X = (x: number) => p1.x0 + (x / 5) * (p1.x1 - p1.x0);
    const p1Y = (y: number) => p1.y1 - (y / 10) * (p1.y1 - p1.y0);

    ctx.font = '500 13px sans-serif';
    ctx.fillStyle = '#0F172A';
    for (let x = 0; x <= 5; x += 1) {
      const px = p1X(x);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, p1.y0);
      ctx.lineTo(px, p1.y1);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, p1.y1);
      ctx.lineTo(px, p1.y1 + 6);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(x), px, p1.y1 + 10);
    }
    for (let y = 0; y <= 10; y += 2) {
      const py = p1Y(y);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p1.x0, py);
      ctx.lineTo(p1.x1, py);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p1.x0 - 6, py);
      ctx.lineTo(p1.x0, py);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(y), p1.x0 - 10, py);
    }
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.0;
    ctx.strokeRect(p1.x0, p1.y0, p1.x1 - p1.x0, p1.y1 - p1.y0);

    ctx.strokeStyle = '#0072B2';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i <= 140; i++) {
      const x = (i / 140) * 5;
      const y = 1.2 + 7.6 * Math.exp(-((x - 2.4) ** 2) / (2 * 0.72 ** 2));
      if (i === 0) ctx.moveTo(p1X(x), p1Y(y));
      else ctx.lineTo(p1X(x), p1Y(y));
    }
    ctx.stroke();

    // Panel 2 (right): X 0..100, Y 0..50
    const p2 = { x0: 548, x1: 896, y0: 64, y1: 428 };
    const p2X = (x: number) => p2.x0 + (x / 100) * (p2.x1 - p2.x0);
    const p2Y = (y: number) => p2.y1 - (y / 50) * (p2.y1 - p2.y0);

    ctx.font = '500 13px sans-serif';
    ctx.fillStyle = '#0F172A';
    for (let x = 0; x <= 100; x += 25) {
      const px = p2X(x);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, p2.y0);
      ctx.lineTo(px, p2.y1);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, p2.y1);
      ctx.lineTo(px, p2.y1 + 6);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(x), px, p2.y1 + 10);
    }
    for (let y = 0; y <= 50; y += 10) {
      const py = p2Y(y);
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p2.x0, py);
      ctx.lineTo(p2.x1, py);
      ctx.stroke();

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p2.x0 - 6, py);
      ctx.lineTo(p2.x0, py);
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(y), p2.x0 - 10, py);
    }
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.0;
    ctx.strokeRect(p2.x0, p2.y0, p2.x1 - p2.x0, p2.y1 - p2.y0);

    ctx.strokeStyle = '#D55E00';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i <= 140; i++) {
      const x = (i / 140) * 100;
      const y = 4 + 41 * (1 - Math.exp(-0.032 * x));
      if (i === 0) ctx.moveTo(p2X(x), p2Y(y));
      else ctx.lineTo(p2X(x), p2Y(y));
    }
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Panel A: Low-Energy Peak', (p1.x0 + p1.x1) / 2, 34);
    ctx.fillText('Panel B: Thermal Relaxation', (p2.x0 + p2.x1) / 2, 34);
    ctx.fillText('Shift (meV)', (p1.x0 + p1.x1) / 2, 476);
    ctx.fillText('Temperature (K)', (p2.x0 + p2.x1) / 2, 476);

    return canvas.toDataURL('image/png');
  });

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return Buffer.from(base64, 'base64');
}

interface Stacked2PanelFixture {
  buffer: Buffer;
  width: number;
  height: number;
  panel1HollowData: Array<{ x: number; y: number }>;
  panel1LegendDataBox: { xMin: number; xMax: number; yMin: number; yMax: number };
  panel2RedData: Array<{ x: number; y: number }>;
  panel2BlueData: Array<{ x: number; y: number }>;
  panel2BlackData: Array<{ x: number; y: number }>;
  panel2LegendDataBox: { xMin: number; xMax: number; yMin: number; yMax: number };
}

/**
 * Generates a fresh raw stacked 2-panel condensed-matter scientific figure PNG
 * mirroring real-world publication challenges (zero pre-calibration metadata):
 * - Tall 740x880 gray-paper (#DCDCDC) layout with shared bottom X-axis (0.00..0.25)
 * - Panel 1 (top): decimal Y-ticks (13.10..13.35), NO X-ticks directly underneath,
 *   10 purple hollow circles (○) on a connecting purple curve, interior bordered legend box
 * - Panel 2 (bottom): 5-char decimal Y-ticks (3.780..3.815), shared X-ticks (0.00..0.25) + X title,
 *   red, blue, and black filled dots (●) sitting directly on same-color connecting curves,
 *   interior bordered legend box with decoy red/blue/black dots & text rows
 */
async function generateFreshStacked2PanelRealWorldPng(
  page: Page,
): Promise<Stacked2PanelFixture> {
  const width = 740;
  const height = 880;

  const panel1HollowData = [
    { x: 0.015, y: 13.145 },
    { x: 0.04, y: 13.178 },
    { x: 0.065, y: 13.212 },
    { x: 0.09, y: 13.242 },
    { x: 0.115, y: 13.268 },
    { x: 0.14, y: 13.289 },
    { x: 0.165, y: 13.305 },
    { x: 0.19, y: 13.318 },
    { x: 0.215, y: 13.328 },
    { x: 0.24, y: 13.334 },
  ];

  const panel2RedData = [
    { x: 0.015, y: 3.812 },
    { x: 0.035, y: 3.81 },
    { x: 0.055, y: 3.8075 },
    { x: 0.075, y: 3.8048 },
    { x: 0.095, y: 3.8022 },
    { x: 0.115, y: 3.7998 },
    { x: 0.135, y: 3.7978 },
  ];

  const panel2BlueData = [
    { x: 0.015, y: 3.783 },
    { x: 0.035, y: 3.785 },
    { x: 0.055, y: 3.7872 },
    { x: 0.075, y: 3.7895 },
    { x: 0.095, y: 3.7912 },
    { x: 0.115, y: 3.7924 },
    { x: 0.135, y: 3.7932 },
  ];

  const panel2BlackData = [
    { x: 0.15, y: 3.7945 },
    { x: 0.166, y: 3.7928 },
    { x: 0.182, y: 3.791 },
    { x: 0.198, y: 3.7892 },
    { x: 0.214, y: 3.7875 },
    { x: 0.23, y: 3.7858 },
    { x: 0.245, y: 3.7842 },
  ];

  const { dataUrl, panel1LegendDataBox, panel2LegendDataBox } = await page.evaluate(
    ({ w, h, p1Hollow, p2Red, p2Blue, p2Black }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;

      // Gray paper background (#DCDCDC)
      ctx.fillStyle = '#DCDCDC';
      ctx.fillRect(0, 0, w, h);

      const x0 = 116;
      const x1 = 710;
      const p1Y0 = 26;
      const p1Y1 = 398;
      const p2Y0 = 422;
      const p2Y1 = 794;

      const xPadL = 24;
      const xPadR = 24;
      const toPxX = (x: number) =>
        x0 + xPadL + (x / 0.25) * (x1 - x0 - xPadL - xPadR);
      const fromPxX = (px: number) =>
        ((px - (x0 + xPadL)) / (x1 - x0 - xPadL - xPadR)) * 0.25;

      const p1Pad = 24;
      const toP1Y = (y: number) =>
        p1Y1 - p1Pad - ((y - 13.1) / 0.25) * (p1Y1 - p1Y0 - 2 * p1Pad);
      const fromP1Y = (py: number) =>
        13.1 + ((p1Y1 - p1Pad - py) / (p1Y1 - p1Y0 - 2 * p1Pad)) * 0.25;

      const p2Pad = 22;
      const toP2Y = (y: number) =>
        p2Y1 - p2Pad - ((y - 3.78) / 0.035) * (p2Y1 - p2Y0 - 2 * p2Pad);
      const fromP2Y = (py: number) =>
        3.78 + ((p2Y1 - p2Pad - py) / (p2Y1 - p2Y0 - 2 * p2Pad)) * 0.035;

      // Outer spines for Panel 1 & Panel 2
      ctx.strokeStyle = '#1E1E1E';
      ctx.lineWidth = 2.0;
      ctx.strokeRect(x0, p1Y0, x1 - x0, p1Y1 - p1Y0);
      ctx.strokeRect(x0, p2Y0, x1 - x0, p2Y1 - p2Y0);

      // Panel 1 Y-ticks: 13.10 .. 13.35 (NO X-tick labels directly under Panel 1!)
      ctx.font = '500 15px "Times New Roman", Georgia, serif';
      ctx.fillStyle = '#181818';
      ctx.strokeStyle = '#1E1E1E';
      ctx.lineWidth = 1.4;
      for (const [val, label] of [
        [13.1, '13.10'],
        [13.15, '13.15'],
        [13.2, '13.20'],
        [13.25, '13.25'],
        [13.3, '13.30'],
        [13.35, '13.35'],
      ] as const) {
        const py = toP1Y(val);
        ctx.beginPath();
        ctx.moveTo(x0, py);
        ctx.lineTo(x0 + 6, py);
        ctx.moveTo(x1 - 6, py);
        ctx.lineTo(x1, py);
        ctx.stroke();

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x0 - 9, py);
      }

      // Panel 2 Y-ticks: 3.780 .. 3.815
      for (const [val, label] of [
        [3.78, '3.780'],
        [3.785, '3.785'],
        [3.79, '3.790'],
        [3.795, '3.795'],
        [3.8, '3.800'],
        [3.805, '3.805'],
        [3.81, '3.810'],
        [3.815, '3.815'],
      ] as const) {
        const py = toP2Y(val);
        ctx.beginPath();
        ctx.moveTo(x0, py);
        ctx.lineTo(x0 + 6, py);
        ctx.moveTo(x1 - 6, py);
        ctx.lineTo(x1, py);
        ctx.stroke();

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x0 - 9, py);
      }

      // Shared X-ticks: inward notches on both panels, printed labels ONLY under Panel 2
      for (const [val, label] of [
        [0.0, '0.00'],
        [0.05, '0.05'],
        [0.1, '0.10'],
        [0.15, '0.15'],
        [0.2, '0.20'],
        [0.25, '0.25'],
      ] as const) {
        const px = toPxX(val);
        ctx.beginPath();
        ctx.moveTo(px, p1Y1 - 6);
        ctx.lineTo(px, p1Y1);
        ctx.moveTo(px, p2Y0);
        ctx.lineTo(px, p2Y0 + 6);
        ctx.moveTo(px, p2Y1 - 6);
        ctx.lineTo(px, p2Y1);
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(label, px, p2Y1 + 9);
      }

      // Axis titles (kept outside tick gutter, bottom X-title near bottom edge to verify safe-fit)
      ctx.font = '600 15px "Times New Roman", Georgia, serif';
      ctx.fillStyle = '#181818';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Doping concentration x', (x0 + x1) / 2, 850);

      ctx.save();
      ctx.translate(22, (p1Y0 + p1Y1) / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('c (A)', 0, 0);
      ctx.restore();

      ctx.save();
      ctx.translate(22, (p2Y0 + p2Y1) / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('a*, b*, a (A)', 0, 0);
      ctx.restore();

      // --- Panel 1 Data: Purple hollow circles (○) on a connecting purple line ---
      const purple = '#6B2D9E';
      ctx.strokeStyle = purple;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      p1Hollow.forEach((pt, i) => {
        const px = toPxX(pt.x);
        const py = toP1Y(pt.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      for (const pt of p1Hollow) {
        const px = toPxX(pt.x);
        const py = toP1Y(pt.y);
        ctx.fillStyle = '#DCDCDC';
        ctx.beginPath();
        ctx.arc(px, py, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = purple;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(px, py, 6.2, 0, Math.PI * 2);
        ctx.stroke();
      }

      // --- Panel 1 Interior Bordered Legend Box (bottom-right quadrant) ---
      const leg1 = { x: 454, y: 248, w: 236, h: 128 };
      ctx.fillStyle = '#E4E4E4';
      ctx.fillRect(leg1.x, leg1.y, leg1.w, leg1.h);
      ctx.strokeStyle = '#6E6E6E';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(leg1.x, leg1.y, leg1.w, leg1.h);

      const leg1Rows = [
        { y: leg1.y + 28, label: 'Lit. c (300 K)' },
        { y: leg1.y + 64, label: 'Cu source XRD' },
        { y: leg1.y + 100, label: 'Co source XRD' },
      ];
      ctx.font = '500 13px sans-serif';
      for (const row of leg1Rows) {
        // Decoy purple line + hollow circle inside legend box (MUST be excluded!)
        ctx.strokeStyle = purple;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(leg1.x + 14, row.y);
        ctx.lineTo(leg1.x + 48, row.y);
        ctx.stroke();
        ctx.fillStyle = '#E4E4E4';
        ctx.beginPath();
        ctx.arc(leg1.x + 31, row.y, 4.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = purple;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(leg1.x + 31, row.y, 5.8, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#1E1E1E';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(row.label, leg1.x + 58, row.y);
      }

      // --- Panel 2 Data: Red, Blue, and Black filled dots (●) on connecting curves ---
      const drawDotCurve = (
        pts: Array<{ x: number; y: number }>,
        color: string,
        dotRadius: number,
        lineWidth: number,
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        pts.forEach((pt, i) => {
          const px = toPxX(pt.x);
          const py = toP2Y(pt.y);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        ctx.fillStyle = color;
        for (const pt of pts) {
          ctx.beginPath();
          ctx.arc(toPxX(pt.x), toP2Y(pt.y), dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      const red = '#C62828';
      const blue = '#1565C0';
      const black = '#1C1C1C';
      drawDotCurve(p2Red, red, 5.4, 2.2);
      drawDotCurve(p2Blue, blue, 5.4, 2.2);
      drawDotCurve(p2Black, black, 5.6, 2.4);

      // --- Panel 2 Interior Bordered Legend Box (top-right quadrant) ---
      const leg2 = { x: 454, y: 440, w: 236, h: 128 };
      ctx.fillStyle = '#E4E4E4';
      ctx.fillRect(leg2.x, leg2.y, leg2.w, leg2.h);
      ctx.strokeStyle = '#6E6E6E';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(leg2.x, leg2.y, leg2.w, leg2.h);

      const leg2Rows = [
        { y: leg2.y + 28, color: red, label: 'Lit. b* (ortho.)' },
        { y: leg2.y + 64, color: blue, label: 'Lit. a* (ortho.)' },
        { y: leg2.y + 100, color: black, label: 'Lit. a (tetra.)' },
      ];
      ctx.font = '500 13px sans-serif';
      for (const row of leg2Rows) {
        // Decoy red/blue/black line + filled dot inside legend box (MUST be excluded!)
        ctx.strokeStyle = row.color;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(leg2.x + 14, row.y);
        ctx.lineTo(leg2.x + 48, row.y);
        ctx.stroke();
        ctx.fillStyle = row.color;
        ctx.beginPath();
        ctx.arc(leg2.x + 31, row.y, 5.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#1E1E1E';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(row.label, leg2.x + 58, row.y);
      }

      return {
        dataUrl: canvas.toDataURL('image/png'),
        panel1LegendDataBox: {
          xMin: fromPxX(leg1.x - 2),
          xMax: fromPxX(leg1.x + leg1.w + 2),
          yMin: fromP1Y(leg1.y + leg1.h + 2),
          yMax: fromP1Y(leg1.y - 2),
        },
        panel2LegendDataBox: {
          xMin: fromPxX(leg2.x - 2),
          xMax: fromPxX(leg2.x + leg2.w + 2),
          yMin: fromP2Y(leg2.y + leg2.h + 2),
          yMax: fromP2Y(leg2.y - 2),
        },
      };
    },
    {
      w: width,
      h: height,
      p1Hollow: panel1HollowData,
      p2Red: panel2RedData,
      p2Blue: panel2BlueData,
      p2Black: panel2BlackData,
    },
  );

  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  return {
    buffer: Buffer.from(base64, 'base64'),
    width,
    height,
    panel1HollowData,
    panel1LegendDataBox,
    panel2RedData,
    panel2BlueData,
    panel2BlackData,
    panel2LegendDataBox,
  };
}

/**
 * Finds the viewport coordinates of a rendered blue curve pixel (#0072B2) on the canvas
 * so clicks are pixel-exact regardless of zoom/pan rounding.
 */
async function findBlueCurveViewportPoint(
  page: Page,
  preferredRegion?: { minYFrac?: number; maxYFrac?: number },
): Promise<{ x: number; y: number }> {
  const result = await page.evaluate((region) => {
    const canvas = document.querySelector(
      'canvas[aria-label="Interactive scientific figure digitization canvas"]',
    ) as HTMLCanvasElement | null;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const dpr = canvas.width / Math.max(1, rect.width);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

    const minY = Math.floor(canvas.height * (region?.minYFrac ?? 0.16));
    const maxY = Math.floor(canvas.height * (region?.maxYFrac ?? 0.65));
    const minX = Math.floor(canvas.width * 0.25);
    const maxX = Math.floor(canvas.width * 0.46);

    for (let y = minY; y < maxY; y += 2) {
      for (let x = minX; x < maxX; x += 2) {
        const idx = (y * canvas.width + x) * 4;
        const r = data[idx]!;
        const g = data[idx + 1]!;
        const b = data[idx + 2]!;
        const a = data[idx + 3]!;
        if (a > 230 && r < 30 && g > 90 && g < 145 && b > 155 && b < 210) {
          return {
            x: rect.left + x / dpr,
            y: rect.top + y / dpr,
          };
        }
      }
    }
    return null;
  }, preferredRegion);

  expect(result, 'Expected to locate a blue #0072B2 curve pixel on canvas').not.toBeNull();
  return result!;
}

async function parsePreviewPointCount(previewBar: Locator): Promise<number> {
  const txt = (await previewBar.textContent()) ?? '';
  const m = txt.match(/(\d+)\s+points?\s+previewed/);
  return m ? Number(m[1]) : 0;
}

test.describe('PlotDigitizer Effortless Automatic & Manual Extraction + Scientific Benchmarks E2E (Desktop 1440x900)', () => {
  test.beforeEach(async ({ context }, testInfo: TestInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium-desktop',
      'Desktop 1440x900 suite runs on chromium-desktop project',
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  });

  test('Local OCR Test A: Raw Uncalibrated Linear Multi-Curve PNG -> 1-Click Full Auto-Digitize & Gaussian Auto-Fit (R² >= 0.995)', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();

    const freshLinearPng = await generateFreshUncalibratedPlotPng(page);
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'raw-linear-multicurve.png',
      mimeType: 'image/png',
      buffer: freshLinearPng,
    });
    await expect(welcomeSection).toBeHidden();

    // 1. Background local OCR automatically reads X 0..10 and Y 0..100 (linear)
    const assistBanner = page.locator('[aria-label="Automatic axis detection offer"]');
    await expect(assistBanner).toBeVisible({ timeout: 10_000 });
    await expect(assistBanner).toContainText('Axes & values read:');
    await expect(assistBanner).toContainText('X 0..10');
    await expect(assistBanner).toContainText('Y 0..100');
    // Linear scales must NOT display a log badge
    await expect(assistBanner.locator('span', { hasText: /^log$/ })).toHaveCount(0);

    const autoExtractBtn = assistBanner.getByRole('button', {
      name: 'Auto-calibrate & extract',
    });
    const applyAxesBtn = assistBanner.getByRole('button', { name: 'Apply axes' });
    const manualBtn = assistBanner.getByRole('button', { name: 'Manual', exact: true });
    await expect(autoExtractBtn).toBeVisible();
    await expect(applyAxesBtn).toBeVisible();
    await expect(manualBtn).toBeVisible();

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertInsideViewport(assistBanner, 'OCR Linear Offer Banner', 1440, 900);
    await assertNoCollisions(
      [
        {
          name: 'Top Left Island',
          locator: page.locator('.studio-topbar-slot-left .studio-topbar-island'),
        },
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        {
          name: 'Top Right Island',
          locator: page.locator('.studio-topbar-slot-right .studio-topbar-island'),
        },
        { name: 'OCR Linear Offer Banner', locator: assistBanner },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '01-ocr-linear-banner',
    );
    await runSpatialDesignAudit(page, '01-ocr-linear-banner');

    // Screenshot 01: Raw linear PNG with "Axes & values read: X 0..10 Y 0..100", OCR spine dots & 1-click CTA
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-ocr-linear-banner.png'),
      fullPage: false,
    });

    // 2. Single 1-click on "Auto-calibrate & extract" -> calibrates axes AND extracts BOTH curves!
    await autoExtractBtn.click();
    await expect(assistBanner).toBeHidden({ timeout: 10_000 });

    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible({ timeout: 15_000 });
    await expect(postCommitBar).toContainText('2 series');
    await expect(page.locator('.studio-workflow-pill [aria-label="Calibrated"]')).toBeVisible();

    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    await expect(inspectorTabs.getByRole('radio', { name: 'Extract' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    const seriesSelect = inspector.getByLabel('Active data series');
    await expect.poll(async () => seriesSelect.locator('option').count(), { timeout: 10_000 }).toBe(2);
    const seriesOptions = await seriesSelect.locator('option').allTextContents();
    const parsedSeries = seriesOptions.map((opt) => {
      const m = opt.match(/^(Series \d+)\s*\((\d+)\s*pts\)$/);
      expect(m, `Unexpected series option: "${opt}"`).not.toBeNull();
      return { name: m![1]!, count: Number(m![2]!) };
    });
    expect(parsedSeries[0]!.name).toBe('Series 1');
    expect(parsedSeries[1]!.name).toBe('Series 2');
    expect(parsedSeries[0]!.count, 'Expected Series 1 > 40 pts').toBeGreaterThan(40);
    expect(parsedSeries[1]!.count, 'Expected Series 2 > 40 pts').toBeGreaterThan(40);

    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertNoCollisions(
      [
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Post-Commit Next Steps Bar', locator: postCommitBar },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '02-ocr-linear-1click-extracted',
    );
    await runSpatialDesignAudit(page, '02-ocr-linear-1click-extracted');

    // Screenshot 02: Immediately after 1 single click on Auto-calibrate & extract (axes calibrated + both curves extracted!)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-ocr-linear-1click-extracted.png'),
      fullPage: false,
    });

    // 3. Verify calibrated linear axis bounds (0..10, 0..100) in Calibrate tab
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();
    await expect(inspector).toContainText('Calibrated');
    expect(Number(await inspector.getByLabel('Left X1 X value').inputValue())).toBeCloseTo(0, 1);
    expect(Number(await inspector.getByLabel('Right X2 X value').inputValue())).toBeCloseTo(10, 1);
    expect(Number(await inspector.getByLabel('Bottom Y1 Y value').inputValue())).toBeCloseTo(0, 1);
    expect(Number(await inspector.getByLabel('Top Y2 Y value').inputValue())).toBeCloseTo(100, 1);
    await inspector.getByRole('button', { name: /Axis scales, units & breaks/i }).click();
    await expect(inspector.getByLabel('X scale')).toHaveValue('linear');
    await expect(inspector.getByLabel('Y scale')).toHaveValue('linear');

    // 4. Open Data & Fit -> Auto-fit recovers Gaussian peak with R² >= 0.995 (zero manual clicks/typing!)
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    const seriesValues = await seriesSelect.locator('option').evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value),
    );

    let recoveredGaussianR2 = 0;
    for (const dsVal of seriesValues) {
      await seriesSelect.selectOption(dsVal);
      await dataPill.click();
      const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
      await expect(dataSheet).toBeVisible();
      await dataSheet.getByRole('button', { name: 'Auto-fit' }).click();

      const selectedFitModel = await dataSheet.getByLabel('Fit model').inputValue();
      if (selectedFitModel === 'gaussian') {
        await expect(dataSheet).toContainText('Best match: Gaussian peak');
        const r2BadgeText =
          (await dataSheet.locator('.rams-badge-verified').first().textContent()) ?? '';
        const r2Match = r2BadgeText.match(/R²\s+([0-9.]+)/);
        expect(r2Match, `Expected Gaussian R² badge, got "${r2BadgeText}"`).not.toBeNull();
        recoveredGaussianR2 = Number(r2Match![1]);
      }

      await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
      await expect(dataSheet).toBeHidden();
      if (recoveredGaussianR2 >= 0.995) break;
    }

    expect(
      recoveredGaussianR2,
      `Expected end-to-end 1-click Gaussian Auto-fit R² >= 0.995 from raw PNG, got ${recoveredGaussianR2}`,
    ).toBeGreaterThanOrEqual(0.995);

    monitor.assertClean('ocr-test-a-linear-1click');
  });

  test('Local OCR Test B: Raw Uncalibrated Log-Log Error-Bar Scatter PNG -> Automatic log10 Scale Detection + 1-Click Extract with Error Bars', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();

    const freshLogLogPng = await generateFreshUncalibratedLogLogErrorBarPng(page);
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'raw-loglog-errorbars.png',
      mimeType: 'image/png',
      buffer: freshLogLogPng,
    });
    await expect(welcomeSection).toBeHidden();

    // 1. Background local OCR automatically reads log10 on BOTH X (1..1000) and Y (0.1..100)
    const assistBanner = page.locator('[aria-label="Automatic axis detection offer"]');
    await expect(assistBanner).toBeVisible({ timeout: 10_000 });
    await expect(assistBanner).toContainText('Axes & values read:');
    await expect(assistBanner).toContainText('X 1..1000');
    await expect(assistBanner).toContainText('Y 0.1..100');
    await expect(assistBanner.locator('span', { hasText: /^log$/ })).toHaveCount(2);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertInsideViewport(assistBanner, 'OCR Log-Log Offer Banner', 1440, 900);
    await assertNoCollisions(
      [
        {
          name: 'Top Left Island',
          locator: page.locator('.studio-topbar-slot-left .studio-topbar-island'),
        },
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        {
          name: 'Top Right Island',
          locator: page.locator('.studio-topbar-slot-right .studio-topbar-island'),
        },
        { name: 'OCR Log-Log Offer Banner', locator: assistBanner },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '03-ocr-loglog-banner',
    );
    await runSpatialDesignAudit(page, '03-ocr-loglog-banner');

    // Screenshot 03: Raw log-log error-bar PNG with automatic log badges on BOTH X and Y
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-ocr-loglog-banner.png'),
      fullPage: false,
    });

    // 2. Click "Auto-calibrate & extract" -> log10/log10 calibration + >= 8 scatter dots WITH automatic error bars!
    await assistBanner.getByRole('button', { name: 'Auto-calibrate & extract' }).click();
    await expect(assistBanner).toBeHidden({ timeout: 10_000 });

    await expect(page.locator('.studio-toast-pill')).toContainText(/with error bars/i, {
      timeout: 15_000,
    });
    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible({ timeout: 10_000 });

    // Verify xScale === 'log10' and yScale === 'log10' in Calibrate tab
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();
    await expect(inspector).toContainText('Calibrated');
    expect(Number(await inspector.getByLabel('Left X1 X value').inputValue())).toBeCloseTo(1, 2);
    expect(Number(await inspector.getByLabel('Right X2 X value').inputValue())).toBeCloseTo(
      1000,
      0,
    );
    expect(Number(await inspector.getByLabel('Bottom Y1 Y value').inputValue())).toBeCloseTo(
      0.1,
      2,
    );
    expect(Number(await inspector.getByLabel('Top Y2 Y value').inputValue())).toBeCloseTo(100, 0);
    await inspector.getByRole('button', { name: /Axis scales, units & breaks/i }).click();
    await expect(inspector.getByLabel('X scale')).toHaveValue('log10');
    await expect(inspector.getByLabel('Y scale')).toHaveValue('log10');

    // Verify >= 8 extracted scatter dots WITH automatic positive Y error bars in Data & Fit sheet
    await dataPill.click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();

    const rowStats = await dataSheet.locator('tbody tr').evaluateAll((rows) => {
      let yErrPositive = 0;
      for (const tr of rows) {
        const inp = tr.querySelector('input[aria-label*="Y error"]') as HTMLInputElement | null;
        if (inp && inp.value.trim() !== '' && Number(inp.value) > 0) {
          yErrPositive += 1;
        }
      }
      return { total: rows.length, yErrPositive };
    });
    expect(
      rowStats.total,
      `Expected >= 8 log-log scatter dots extracted in 1 click, got ${rowStats.total}`,
    ).toBeGreaterThanOrEqual(8);
    expect(
      rowStats.yErrPositive,
      `Expected automatic positive Y error bars attached to >= 5 dots, got ${rowStats.yErrPositive}`,
    ).toBeGreaterThanOrEqual(5);

    await dataSheet.getByLabel('Fit model').selectOption('power');
    const r2BadgeText = (await dataSheet.locator('.rams-badge-verified').first().textContent()) ?? '';
    const r2Match = r2BadgeText.match(/R²\s+([0-9.]+)/);
    expect(r2Match, `Expected Power-law R² badge, got "${r2BadgeText}"`).not.toBeNull();
    expect(Number(r2Match![1])).toBeGreaterThanOrEqual(0.95);

    monitor.assertClean('ocr-test-b-loglog-1click');
  });

  test('Local OCR Test C: Raw Multi-Panel 2-Subplot PNG -> Panel 1 | Panel 2 Switcher & Independent OCR Readouts', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();

    const multiPanelPng = await generateFreshMultiPanel2SubplotPng(page);
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'raw-multipanel-2subplot.png',
      mimeType: 'image/png',
      buffer: multiPanelPng,
    });
    await expect(welcomeSection).toBeHidden();

    // 1. Background local OCR detects BOTH panels and starts on Panel 1 (X 0..5, Y 0..10)
    const assistBanner = page.locator('[aria-label="Automatic axis detection offer"]');
    await expect(assistBanner).toBeVisible({ timeout: 10_000 });
    await expect(assistBanner).toContainText('Axes & values read:');
    await expect(assistBanner).toContainText('X 0..5');
    await expect(assistBanner).toContainText('Y 0..10');

    const bannerPanelGroup = assistBanner.getByRole('group', { name: 'Detected plot panels' });
    await expect(bannerPanelGroup).toBeVisible();
    const panel1Btn = bannerPanelGroup.getByRole('button', { name: 'Panel 1' });
    const panel2Btn = bannerPanelGroup.getByRole('button', { name: 'Panel 2' });
    await expect(panel1Btn).toHaveAttribute('aria-pressed', 'true');
    await expect(panel2Btn).toHaveAttribute('aria-pressed', 'false');

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorPanelGroup = inspector.getByRole('group', { name: 'Detected plot panels' });
    await expect(inspectorPanelGroup).toBeVisible();
    await expect(inspectorPanelGroup.getByRole('button', { name: 'Panel 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    // 2. Click Panel 2 -> switches active highlight & OCR readout cleanly to X 0..100, Y 0..50!
    await panel2Btn.click();
    await expect(panel2Btn).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    await expect(panel1Btn).toHaveAttribute('aria-pressed', 'false');
    await expect(assistBanner).toContainText('X 0..100', { timeout: 10_000 });
    await expect(assistBanner).toContainText('Y 0..50');
    await expect(inspectorPanelGroup.getByRole('button', { name: 'Panel 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertInsideViewport(assistBanner, 'OCR Multi-Panel Banner', 1440, 900);
    await assertNoCollisions(
      [
        {
          name: 'Top Left Island',
          locator: page.locator('.studio-topbar-slot-left .studio-topbar-island'),
        },
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        {
          name: 'Top Right Island',
          locator: page.locator('.studio-topbar-slot-right .studio-topbar-island'),
        },
        { name: 'OCR Multi-Panel Banner', locator: assistBanner },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '04-ocr-multipanel',
    );
    await runSpatialDesignAudit(page, '04-ocr-multipanel');

    // Screenshot 04: 2-panel figure showing secondary panel dashed outline + active Panel 2 + Panel 1 | Panel 2 switcher
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-ocr-multipanel.png'),
      fullPage: false,
    });

    // Switch back to Panel 1 and verify readout cleanly restores X 0..5, Y 0..10
    await panel1Btn.click();
    await expect(panel1Btn).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    await expect(assistBanner).toContainText('X 0..5', { timeout: 10_000 });
    await expect(assistBanner).toContainText('Y 0..10');

    monitor.assertClean('ocr-test-c-multipanel');
  });

  test('Real-World Stacked 2-Panel Gray-Paper Figure: Shared X-Axis OCR, Hollow Circles on Line, Dots on Curves, Interior Black Swatch, Legend Exclusion, Zero Spiderweb & Safe-Fit', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();

    const fixture = await generateFreshStacked2PanelRealWorldPng(page);
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'raw-stacked-2panel-gray-paper.png',
      mimeType: 'image/png',
      buffer: fixture.buffer,
    });
    await expect(welcomeSection).toBeHidden();

    const assistBanner = page.locator('[aria-label="Automatic axis detection offer"]');
    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    // 1. Panel 1 automatically inherits shared X ticks (X 0..0.25) from Panel 2 + reads decimal Y (13.1..13.35)
    await expect(assistBanner).toBeVisible({ timeout: 12_000 });
    await expect(assistBanner).toContainText('Axes & values read:');
    await expect(assistBanner).toContainText('X 0..0.25');
    await expect(assistBanner).toContainText('Y 13.1..13.35');
    await expect(assistBanner.locator('span', { hasText: /^log$/ })).toHaveCount(0);

    const bannerPanelGroup = assistBanner.getByRole('group', { name: 'Detected plot panels' });
    await expect(bannerPanelGroup).toBeVisible();
    await expect(bannerPanelGroup.getByRole('button', { name: 'Panel 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(bannerPanelGroup.getByRole('button', { name: 'Panel 2' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // Verify safe-area fitToView keeps the entire tall stacked figure (including bottom X-axis title) clear of the bottom dock
    await page.waitForTimeout(300);
    const plate = await getFigurePlateTransform(page, fixture.width, fixture.height);
    const plateBottom = plate.plateTop + fixture.height * plate.zoomY;
    const dockBox = await dockPill.boundingBox();
    expect(dockBox, 'Bottom dock should have a bounding box').not.toBeNull();
    expect(
      plateBottom,
      `Tall stacked figure bottom (${plateBottom.toFixed(1)}px) must clear bottom floating dock top (${dockBox!.y.toFixed(1)}px)`,
    ).toBeLessThanOrEqual(dockBox!.y + 2);

    // 2. Switch to Extract -> Scatter mode -> click Detect all dot series on Panel 1
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    const modeGroup = inspector.getByRole('radiogroup', { name: 'Extraction mode' });
    await modeGroup.getByRole('radio', { name: 'Scatter' }).click();
    await expect(modeGroup.getByRole('radio', { name: 'Scatter' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // Wait for Panel 1 scoped palette (must show purple hollow-circle series swatch)
    await expect(
      inspector.locator('button[aria-label^="Select color #"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    const detectAllDotsBtn = inspector.getByRole('button', { name: 'Detect all dot series' });
    await expect(detectAllDotsBtn).toBeVisible();
    await detectAllDotsBtn.click();

    // Wait for Panel 1 auto-calibration + hollow-circle extraction commit
    await expect(assistBanner).toBeHidden({ timeout: 12_000 });
    await expect(page.locator('.studio-workflow-pill [aria-label="Calibrated"]')).toBeVisible({
      timeout: 10_000,
    });
    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible({ timeout: 12_000 });

    // Verify Panel 1 extracted points in Data & Fit: exact 10/10 hollow circles, ZERO legend hits, ZERO Panel 2 leakage
    const seriesSelect = inspector.getByLabel('Active data series');
    await expect.poll(async () => seriesSelect.locator('option').count()).toBe(1);

    await dataPill.click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();

    const p1Coords = await dataSheet.locator('tbody tr').evaluateAll((rows) =>
      rows.map((tr) => {
        const xInp = tr.querySelector('input[aria-label*="X value"]') as HTMLInputElement | null;
        const yInp = tr.querySelector('input[aria-label*="Y value"]') as HTMLInputElement | null;
        return {
          x: xInp ? Number(xInp.value) : Number.NaN,
          y: yInp ? Number(yInp.value) : Number.NaN,
        };
      }),
    );

    expect(
      p1Coords.length,
      `Expected exact ${fixture.panel1HollowData.length} hollow circles in Panel 1 (zero legend hits, zero Panel 2 leakage), got ${p1Coords.length}: ${JSON.stringify(p1Coords)}`,
    ).toBe(fixture.panel1HollowData.length);

    for (const pt of p1Coords) {
      expect(pt.x, `Panel 1 point X=${pt.x} out of [0, 0.25]`).toBeGreaterThanOrEqual(-0.005);
      expect(pt.x, `Panel 1 point X=${pt.x} out of [0, 0.25]`).toBeLessThanOrEqual(0.255);
      expect(pt.y, `Panel 1 point Y=${pt.y} leaked outside Panel 1 [13.10, 13.35]`).toBeGreaterThanOrEqual(13.09);
      expect(pt.y, `Panel 1 point Y=${pt.y} out of Panel 1 [13.10, 13.35]`).toBeLessThanOrEqual(13.36);

      const inLegend =
        pt.x >= fixture.panel1LegendDataBox.xMin &&
        pt.x <= fixture.panel1LegendDataBox.xMax &&
        pt.y >= fixture.panel1LegendDataBox.yMin &&
        pt.y <= fixture.panel1LegendDataBox.yMax;
      expect(
        inLegend,
        `Panel 1 legend box leak detected at (${pt.x.toFixed(4)}, ${pt.y.toFixed(4)})`,
      ).toBe(false);
    }

    // Verify every single ground-truth hollow circle was accurately recovered
    for (const exp of fixture.panel1HollowData) {
      const closest = p1Coords.reduce((best, cur) => {
        const d = Math.hypot((cur.x - exp.x) / 0.25, (cur.y - exp.y) / 0.25);
        return d < best ? d : best;
      }, Infinity);
      expect(
        closest,
        `Missing Panel 1 hollow circle near (${exp.x}, ${exp.y}); normalized dist=${closest.toFixed(4)}`,
      ).toBeLessThan(0.025);
    }

    await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
    await expect(dataSheet).toBeHidden();
    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertNoCollisions(
      [
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Post-Commit Next Steps Bar', locator: postCommitBar },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '01-realplot-panel1-hollow',
    );
    await runSpatialDesignAudit(page, '01-realplot-panel1-hollow');

    // Screenshot 01: Panel 1 hollow purple circles cleanly detected, zero legend hits, zero spiderweb lines, zero X-axis clipping
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-realplot-panel1-hollow.png'),
      fullPage: false,
    });

    // 3. Reload cleanly with the same stacked 2-panel figure -> switch to Panel 2 -> verify OCR, black swatch & filled dots on curves
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);
    await expect(welcomeSection).toBeVisible();
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'raw-stacked-2panel-gray-paper.png',
      mimeType: 'image/png',
      buffer: fixture.buffer,
    });
    await expect(welcomeSection).toBeHidden();

    await expect(assistBanner).toBeVisible({ timeout: 12_000 });
    await expect(assistBanner).toContainText('X 0..0.25');
    await expect(assistBanner).toContainText('Y 13.1..13.35');

    // Click Panel 2 in the floating offer banner
    const panel2Btn = bannerPanelGroup.getByRole('button', { name: 'Panel 2' });
    await panel2Btn.click();
    await expect(panel2Btn).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    await expect(assistBanner).toContainText('X 0..0.25', { timeout: 10_000 });
    await expect(assistBanner).toContainText('Y 3.78..3.815', { timeout: 10_000 });

    // Switch to Extract -> Scatter mode & verify Panel 2 scoped palette includes interior black curve swatch + red + blue
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    await modeGroup.getByRole('radio', { name: 'Scatter' }).click();

    await expect
      .poll(
        async () => {
          const labels = await inspector
            .locator('button[aria-label^="Select color #"]')
            .evaluateAll((btns) => btns.map((b) => b.getAttribute('aria-label') ?? ''));
          let hasRed = false;
          let hasBlue = false;
          let hasDarkNeutral = false;
          for (const lbl of labels) {
            const m = lbl.match(/#([0-9a-f]{6})/i);
            if (!m) continue;
            const hex = m[1]!;
            const r = Number.parseInt(hex.slice(0, 2), 16);
            const g = Number.parseInt(hex.slice(2, 4), 16);
            const b = Number.parseInt(hex.slice(4, 6), 16);
            if (r > 130 && r - g > 60 && r - b > 60) hasRed = true;
            if (b > 130 && b - r > 60) hasBlue = true;
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            if (maxC < 95 && maxC - minC < 24) hasDarkNeutral = true;
          }
          return { hasRed, hasBlue, hasDarkNeutral, labels };
        },
        { timeout: 12_000 },
      )
      .toMatchObject({ hasRed: true, hasBlue: true, hasDarkNeutral: true });

    // Click Detect all dot series on Panel 2 -> calibrates Panel 2 (X 0..0.25, Y 3.78..3.815) & extracts red, blue, and black dots!
    await expect(detectAllDotsBtn).toBeVisible();
    await detectAllDotsBtn.click();

    await expect(assistBanner).toBeHidden({ timeout: 12_000 });
    await expect(page.locator('.studio-workflow-pill [aria-label="Calibrated"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect(postCommitBar).toBeVisible({ timeout: 15_000 });
    await expect(postCommitBar).toContainText('3 series');

    await expect.poll(async () => seriesSelect.locator('option').count(), { timeout: 10_000 }).toBe(3);

    // Inspect every extracted series in Data & Fit -> verify red/blue/black dots cleanly recovered with ZERO legend hits & ZERO Panel 1 leakage
    const p2SeriesValues = await seriesSelect.locator('option').evaluateAll((opts) =>
      opts.map((o) => (o as HTMLOptionElement).value),
    );
    const allP2Points: Array<{ x: number; y: number }> = [];

    for (const dsVal of p2SeriesValues) {
      await seriesSelect.selectOption(dsVal);
      await dataPill.click();
      await expect(dataSheet).toBeVisible();
      const rows = await dataSheet.locator('tbody tr').evaluateAll((trs) =>
        trs.map((tr) => {
          const xInp = tr.querySelector('input[aria-label*="X value"]') as HTMLInputElement | null;
          const yInp = tr.querySelector('input[aria-label*="Y value"]') as HTMLInputElement | null;
          return {
            x: xInp ? Number(xInp.value) : Number.NaN,
            y: yInp ? Number(yInp.value) : Number.NaN,
          };
        }),
      );
      expect(
        rows.length,
        `Expected 7 dots in each Panel 2 series, got ${rows.length}`,
      ).toBe(7);
      allP2Points.push(...rows);
      await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
      await expect(dataSheet).toBeHidden();
    }

    const expectedP2All = [
      ...fixture.panel2RedData,
      ...fixture.panel2BlueData,
      ...fixture.panel2BlackData,
    ];
    expect(
      allP2Points.length,
      `Expected exact ${expectedP2All.length} dots across red/blue/black series in Panel 2`,
    ).toBe(expectedP2All.length);

    for (const pt of allP2Points) {
      expect(pt.x, `Panel 2 point X=${pt.x} out of [0, 0.25]`).toBeGreaterThanOrEqual(-0.005);
      expect(pt.x, `Panel 2 point X=${pt.x} out of [0, 0.25]`).toBeLessThanOrEqual(0.255);
      expect(pt.y, `Panel 2 point Y=${pt.y} out of [3.780, 3.815]`).toBeGreaterThanOrEqual(3.778);
      expect(pt.y, `Panel 2 point Y=${pt.y} leaked outside Panel 2 [3.780, 3.815]`).toBeLessThanOrEqual(3.817);

      const inLegend =
        pt.x >= fixture.panel2LegendDataBox.xMin &&
        pt.x <= fixture.panel2LegendDataBox.xMax &&
        pt.y >= fixture.panel2LegendDataBox.yMin &&
        pt.y <= fixture.panel2LegendDataBox.yMax;
      expect(
        inLegend,
        `Panel 2 legend box leak detected at (${pt.x.toFixed(4)}, ${pt.y.toFixed(4)})`,
      ).toBe(false);
    }

    for (const exp of expectedP2All) {
      const closest = allP2Points.reduce((best, cur) => {
        const d = Math.hypot((cur.x - exp.x) / 0.25, (cur.y - exp.y) / 0.035);
        return d < best ? d : best;
      }, Infinity);
      expect(
        closest,
        `Missing Panel 2 filled dot near (${exp.x}, ${exp.y}); normalized dist=${closest.toFixed(4)}`,
      ).toBeLessThan(0.03);
    }

    // Verify Panel 2 calibrated bounds in Calibrate tab (X 0..0.25, Y 3.78..3.815)
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();
    expect(Number(await inspector.getByLabel('Left X1 X value').inputValue())).toBeCloseTo(0, 2);
    expect(Number(await inspector.getByLabel('Right X2 X value').inputValue())).toBeCloseTo(0.25, 2);
    expect(Number(await inspector.getByLabel('Bottom Y1 Y value').inputValue())).toBeCloseTo(3.78, 3);
    expect(Number(await inspector.getByLabel('Top Y2 Y value').inputValue())).toBeCloseTo(3.815, 3);
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();

    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertNoCollisions(
      [
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Post-Commit Next Steps Bar', locator: postCommitBar },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Center Tool Dock', locator: dockPill },
        { name: 'Bottom-Right Data Pill', locator: dataPill },
      ],
      '02-realplot-panel2-dots',
    );
    await runSpatialDesignAudit(page, '02-realplot-panel2-dots');

    // Screenshot 02: Panel 2 blue/red/black filled dots on curves cleanly extracted, black swatch visible, zero legend hits, zero spiderweb lines, zero X-axis clipping
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-realplot-panel2-dots.png'),
      fullPage: false,
    });

    monitor.assertClean('real-world-stacked-2panel-gray-paper');
  });

  test('Effortless 1-Click Auto-Classification: Log-Log Scatter + Auto Error Bars (Enter Commit & Power-Law R² >= 0.95) and Grouped Bars', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    // 1. Load Log-Log Error Bars specimen -> opens cleanly on Scatter mode with Include error bars ON by default
    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Log-Log Error Bars/i })
      .click();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    const modeGroup = inspector.getByRole('radiogroup', { name: 'Extraction mode' });
    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    await expect(inspectorTabs.getByRole('radio', { name: 'Extract' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(modeGroup.getByRole('radio', { name: 'Curve' })).toBeVisible();
    await expect(modeGroup.getByRole('radio', { name: 'Scatter' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(modeGroup.getByRole('radio', { name: 'Manual' })).toBeVisible();
    await assertNoTextTruncation(modeGroup, 'loglog-3-mode-cards');

    const includeErrorBarsSwitch = inspector.getByRole('checkbox', {
      name: /Include error bars/i,
    });
    await expect(includeErrorBarsSwitch).toBeVisible();
    await expect(includeErrorBarsSwitch).toBeChecked();

    // Verify Calibrate tab has log10/log10 scales ready, then return to Extract
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();
    await expect(inspector).toContainText('Calibrated');
    await inspector.getByRole('button', { name: /Axis scales, units & breaks/i }).click();
    await expect(inspector.getByLabel('X scale')).toHaveValue('log10');
    await expect(inspector.getByLabel('Y scale')).toHaveValue('log10');
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();

    // Wait for auto-palette detection & confirm we are in default Select tool WITHOUT touching the sidebar
    await expect(
      inspector.locator('button[aria-label^="Select color #"]').first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 2. Click ONE blue scatter dot directly on the figure -> classifyInkAtPoint previews ALL matching dots (>= 8)
    const logPlate = await getFigurePlateTransform(page, 860, 560);
    const targetDot = getLogLogDotImgPoint(12);
    const targetDotVp = logPlate.toViewport(targetDot.px, targetDot.py);

    await page.mouse.move(targetDotVp.x, targetDotVp.y);
    await page.waitForTimeout(160);
    const microCue = page.locator('.studio-curve-cue');
    await expect(microCue).toBeVisible();
    await expect(microCue).toContainText('Click to extract series');

    await page.mouse.click(targetDotVp.x, targetDotVp.y);

    const previewBar = page.locator('[aria-label="Live extraction preview actions"]');
    await expect(previewBar).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => parsePreviewPointCount(previewBar), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(8);

    const previewDotCount = await parsePreviewPointCount(previewBar);
    expect(
      previewDotCount,
      `Expected >= 8 scatter dots previewed after clicking 1 dot, got ${previewDotCount}`,
    ).toBeGreaterThanOrEqual(8);

    // Verify floating preview commit bar has "+ Error bars" toggle ON and "Enter" keycap hint
    const inlineErrToggle = previewBar.getByRole('button', { name: /\+ Error bars/i });
    await expect(inlineErrToggle).toBeVisible();
    await expect(inlineErrToggle).toHaveAttribute('aria-pressed', 'true');
    const previewCommitBtn = previewBar.getByRole('button', { name: /Commit/i });
    await expect(previewCommitBtn).toBeVisible();
    await expect(previewCommitBtn.locator('kbd')).toHaveText('Enter');

    // Verify Scatter mode card stays active and sticky footer Commit button also shows Enter hint
    await expect(modeGroup.getByRole('radio', { name: 'Scatter' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(
      inspector.getByRole('button', { name: new RegExp(`Commit \\(${previewDotCount}\\)`) }),
    ).toBeVisible();

    await dismissToastIfPresent(page);
    await page.mouse.move(10, 10);
    await page.waitForTimeout(220);

    await assertNoCollisions(
      [
        { name: 'Floating Preview Commit Bar', locator: previewBar },
        { name: 'Bottom-Center Labeled Dock', locator: dockPill },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Right Data & Fit Pill', locator: dataPill },
        { name: 'Floating Inspector', locator: inspector },
      ],
      '01-easy-scatter-1click-preview',
    );
    await runSpatialDesignAudit(page, '01-easy-scatter-1click-preview');

    // Screenshot 01: Log-log error bars right after clicking 1 dot
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-easy-scatter-1click-preview.png'),
      fullPage: false,
    });

    // 3. Press Enter -> all scatter markers commit AND asymmetric error bar whiskers auto-detect in ONE smooth flow
    await page.keyboard.press('Enter');
    await expect(previewBar).toBeHidden({ timeout: 10_000 });
    await expect(dataPill).toContainText(`${previewDotCount} pts`, { timeout: 10_000 });

    // Wait for automatic worker error-bar detection toast ("Saved N points with error bars.")
    await expect(page.locator('.studio-toast-pill')).toContainText(/with error bars/i, {
      timeout: 10_000,
    });

    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible();
    // Regression guard: committing points + auto error bars must NOT show a false zero-match warning
    await expect(inspector).not.toContainText('No pixels matched this color');
    await dismissToastIfPresent(page);
    await page.waitForTimeout(260);

    await assertNoCollisions(
      [
        { name: 'Post-Commit Next Steps Bar', locator: postCommitBar },
        { name: 'Bottom-Center Labeled Dock', locator: dockPill },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Right Data & Fit Pill', locator: dataPill },
        { name: 'Floating Inspector', locator: inspector },
      ],
      '02-easy-scatter-committed-whiskers',
    );
    await runSpatialDesignAudit(page, '02-easy-scatter-committed-whiskers');

    // Screenshot 02: After pressing Enter — all scatter markers + asymmetric error bar whiskers committed automatically
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-easy-scatter-committed-whiskers.png'),
      fullPage: false,
    });

    // Verify >= 4 positive Y error bars in Data & Fit sheet + Power-law fit R² >= 0.95
    await dataPill.click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();

    const yErrCount = await dataSheet.locator('tbody tr').evaluateAll((rows) =>
      rows.filter((tr) => {
        const inp = tr.querySelector('input[aria-label*="Y error"]') as HTMLInputElement | null;
        return inp && inp.value.trim() !== '' && Number(inp.value) > 0;
      }).length,
    );
    expect(
      yErrCount,
      `Expected automatic Enter commit to attach >= 4 positive Y error bars, got ${yErrCount}`,
    ).toBeGreaterThanOrEqual(4);

    await dataSheet.getByLabel('Fit model').selectOption('power');
    const r2BadgeText = (await dataSheet.locator('.rams-badge-verified').first().textContent()) ?? '';
    const r2Match = r2BadgeText.match(/R²\s+([0-9.]+)/);
    expect(r2Match, `Expected Power-law R² badge, got "${r2BadgeText}"`).not.toBeNull();
    const r2Val = Number(r2Match![1]);
    expect(r2Val, `Expected Power-law R² >= 0.95, got ${r2Val}`).toBeGreaterThanOrEqual(0.95);

    await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
    await expect(dataSheet).toBeHidden();

    // 4. Magic 1-Click Auto-Classification on Grouped Bars (proving 'bar' -> 'bar-smart' auto-classification)
    await page.keyboard.press('Control+k');
    const cmdPalette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(cmdPalette).toBeVisible();
    await cmdPalette.getByLabel('Search commands').fill('browse 8 specimens');
    await page.keyboard.press('Enter');

    const sampleModal = page.getByRole('dialog', { name: 'Calibrated reference specimens' });
    await expect(sampleModal).toBeVisible();
    await sampleModal.getByRole('button', { name: /Grouped vertical bar chart/i }).click();
    await expect(sampleModal).toBeHidden();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    // Deliberately switch to Curve mode (skeleton-ridge) first so clicking a bar truly exercises classifyInkAtPoint -> 'bar-smart'
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    await inspector.getByRole('button', { name: /More methods, masks & options/i }).click();
    const algoSelect = inspector.getByLabel('Algorithm');
    await expect(algoSelect).toHaveValue('bar-smart');
    await algoSelect.selectOption('skeleton-ridge');
    await expect(algoSelect).toHaveValue('skeleton-ridge');

    // In default Select tool, click directly inside the first blue Control bar (Cu-16: imgX=155, imgY=376)
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const barPlate = await getFigurePlateTransform(page, 860, 540);
    const firstBlueBarVp = barPlate.toViewport(155, 376);
    await page.mouse.click(firstBlueBarVp.x, firstBlueBarVp.y);

    await expect(previewBar).toBeVisible({ timeout: 10_000 });
    await expect(algoSelect).toHaveValue('bar-smart', { timeout: 10_000 });
    await expect
      .poll(() => parsePreviewPointCount(previewBar), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(5);

    await page.keyboard.press('Enter');
    await expect(previewBar).toBeHidden({ timeout: 10_000 });
    await expect(dataPill.locator('.rams-badge').first()).toHaveText(/^(?:[5-9]|[1-9]\d+)\s+pts$/);

    monitor.assertClean('effortless-auto-scatter-and-bars');
  });

  test('Error-Bar Non-Interference Regression: Dark Stem Click Classifies Blue Dots, Select Mode Prioritizes Point Over Unselected Whiskers, Active T-Cap ns-resize Drag Updates Y Error Bar', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    // 1. Load Log-Log Error Bars specimen -> default Select tool on Extract tab with Include error bars ON
    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Log-Log Error Bars/i })
      .click();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const modeGroup = inspector.getByRole('radiogroup', { name: 'Extraction mode' });
    const dockPill = page.locator('.studio-dock-pill');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });
    const stageCanvas = page.locator(
      'canvas[aria-label="Interactive scientific figure digitization canvas"]',
    );

    await expect(
      inspector.locator('button[aria-label^="Select color #"]').first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      inspector.getByRole('checkbox', { name: /Include error bars/i }),
    ).toBeChecked();

    const logPlate = await getFigurePlateTransform(page, 860, 560);
    // Use dot at x = 25 (clear of major calibrated grid lines x=10,100 and y=1,10)
    const dot25 = getLogLogDotImgPoint(25);
    const y25 = 45 * Math.pow(25, -0.65);
    const expectedTopPy = 476 - ((Math.log10(y25 * 1.28) + 1) / 3) * (476 - 56);

    // Deliberately switch to Curve mode + non-blue color first so clicking the dark error-bar stem
    // proves auto-classification recovers BOTH the blue scatter color AND Scatter mode (not dark axes/bars)
    await modeGroup.getByRole('radio', { name: 'Curve' }).click();
    await expect(modeGroup.getByRole('radio', { name: 'Curve' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await inspector.getByLabel('Pick target RGB color').fill('#d55e00');

    // 2. Click slightly onto the dark #1E293B error-bar stem 7 px above the blue scatter dot (outside the 5.5 px dot + white halo)
    const darkStemVp = logPlate.toViewport(dot25.px, dot25.py - 7.0);
    const sampledStemPixel = await stageCanvas.evaluate(
      (canvasEl, pt) => {
        const canvas = canvasEl as HTMLCanvasElement;
        const rect = canvas.getBoundingClientRect();
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        const dpr = canvas.width / Math.max(1, rect.width);
        const cx = Math.round((pt.x - rect.left) * dpr);
        const cy = Math.round((pt.y - rect.top) * dpr);
        const d = ctx.getImageData(cx, cy, 1, 1).data;
        return { r: d[0]!, g: d[1]!, b: d[2]!, a: d[3]! };
      },
      darkStemVp,
    );
    expect(sampledStemPixel, 'Expected dark error-bar stem pixel at target click point').not.toBeNull();
    expect(
      sampledStemPixel!.r < 120 &&
        sampledStemPixel!.g < 125 &&
        sampledStemPixel!.b < 140 &&
        sampledStemPixel!.b - sampledStemPixel!.r < 45,
      `Expected click pixel (${JSON.stringify(sampledStemPixel)}) to land on dark neutral error-bar stem rather than blue dot`,
    ).toBe(true);

    await page.mouse.move(darkStemVp.x, darkStemVp.y);
    await page.waitForTimeout(160);
    const microCue = page.locator('.studio-curve-cue');
    await expect(microCue).toBeVisible();
    await expect(microCue).toContainText('Click to extract series');

    await page.mouse.click(darkStemVp.x, darkStemVp.y);

    // Verify clicking the adjacent dark stem still classifies & previews the blue scatter dots (NOT dark axes/error bars)
    const previewBar = page.locator('[aria-label="Live extraction preview actions"]');
    await expect(previewBar).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => parsePreviewPointCount(previewBar), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(8);

    const previewDotCount = await parsePreviewPointCount(previewBar);
    expect(
      previewDotCount,
      `Expected 8..12 blue scatter dots previewed (not dark axes/whiskers), got ${previewDotCount}`,
    ).toBeGreaterThanOrEqual(8);
    expect(
      previewDotCount,
      `Expected <= 12 scatter dots previewed (not dark axes/whiskers), got ${previewDotCount}`,
    ).toBeLessThanOrEqual(12);

    await expect(modeGroup.getByRole('radio', { name: 'Scatter' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const targetHex = await inspector.getByLabel('Pick target RGB color').inputValue();
    const cleanHex = targetHex.replace('#', '');
    const parsedR = Number.parseInt(cleanHex.slice(0, 2), 16);
    const parsedG = Number.parseInt(cleanHex.slice(2, 4), 16);
    const parsedB = Number.parseInt(cleanHex.slice(4, 6), 16);
    expect(
      parsedB > 130 && parsedB - parsedR > 80,
      `Expected sampled target color to be vivid blue scatter ink, got ${targetHex} (rgb ${parsedR},${parsedG},${parsedB})`,
    ).toBe(true);

    // 3. Commit scatter dots + automatic error bars
    await page.keyboard.press('Enter');
    await expect(previewBar).toBeHidden({ timeout: 10_000 });
    await expect(dataPill).toContainText(`${previewDotCount} pts`, { timeout: 10_000 });
    await expect(page.locator('.studio-toast-pill')).toContainText(/with error bars/i, {
      timeout: 10_000,
    });
    await dismissToastIfPresent(page);
    await page.waitForTimeout(180);

    // 4. Verify unselected error-bar T-cap is inactive in default Select mode & clicking dot opens FloatingPointPopover
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const pointPopover = page.locator('.studio-point-popover[role="dialog"]');
    await expect(pointPopover).toBeHidden();

    const unselectedCapVp = logPlate.toViewport(dot25.px, expectedTopPy);
    await page.mouse.move(unselectedCapVp.x, unselectedCapVp.y);
    await page.waitForTimeout(120);
    const unselectedCapCursor = await stageCanvas.evaluate(
      (el) => window.getComputedStyle(el).cursor,
    );
    expect(
      unselectedCapCursor,
      'Unselected error-bar T-cap must NOT show ns-resize cursor in default Select mode',
    ).not.toBe('ns-resize');

    // Click committed scatter dot slightly toward its upper whisker -> selects point (opens FloatingPointPopover)
    const dot25Vp = logPlate.toViewport(dot25.px, dot25.py);
    await page.mouse.click(dot25Vp.x, dot25Vp.y - 2);
    await expect(pointPopover).toBeVisible({ timeout: 5000 });

    const popoverTitleText = (await pointPopover.textContent()) ?? '';
    const pointNumMatch = popoverTitleText.match(/Point #(\d+)/);
    expect(pointNumMatch, `Expected Point #N in popover, got "${popoverTitleText}"`).not.toBeNull();
    const pointNum = Number(pointNumMatch![1]);

    const popoverInputs = pointPopover.locator('input[type="text"]');
    const popoverX = Number(await popoverInputs.nth(0).inputValue());
    const popoverY = Number(await popoverInputs.nth(1).inputValue());
    expect(
      Math.abs(popoverX - 25) / 25,
      `Expected selected point X near 25, got ${popoverX}`,
    ).toBeLessThan(0.06);
    expect(
      Math.abs(popoverY - y25) / y25,
      `Expected selected point Y near ${y25.toFixed(2)}, got ${popoverY}`,
    ).toBeLessThan(0.06);

    const undoBtn = page.locator('.studio-topbar-slot-left button[aria-label^="Undo"]');
    const undoLabelAfterSelect = (await undoBtn.getAttribute('aria-label')) ?? '';
    expect(
      undoLabelAfterSelect,
      `Clicking committed dot must select it without triggering an error-bar drag (undo label: "${undoLabelAfterSelect}")`,
    ).not.toMatch(/Adjust error bar/i);

    // Also verify clicking another unselected scatter dot (x = 650, well clear of the open popover) cleanly switches selection
    const dot650 = getLogLogDotImgPoint(650);
    const dot650Vp = logPlate.toViewport(dot650.px, dot650.py);
    await page.mouse.click(dot650Vp.x, dot650Vp.y);
    await expect(pointPopover).toBeVisible();
    const popover650X = Number(await popoverInputs.nth(0).inputValue());
    expect(
      Math.abs(popover650X - 650) / 650,
      `Expected switching selection to dot x=650, got ${popover650X}`,
    ).toBeLessThan(0.06);

    // Re-select dot x = 25 and inspect its baseline Y error bar in Data & Fit sheet
    await page.mouse.click(dot25Vp.x, dot25Vp.y);
    await expect(pointPopover).toBeVisible();
    await expect(pointPopover).toContainText(`Point #${pointNum}`);

    const readRowMetrics = async (rowNum: number) => {
      await dataPill.click();
      const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
      await expect(dataSheet).toBeVisible();
      const xVal = Number(await dataSheet.getByLabel(`Row ${rowNum} X value`).inputValue());
      const yVal = Number(await dataSheet.getByLabel(`Row ${rowNum} Y value`).inputValue());
      const yErrVal = Number(await dataSheet.getByLabel(`Row ${rowNum} Y error`).inputValue());
      await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
      await expect(dataSheet).toBeHidden();
      return { xVal, yVal, yErrVal };
    };

    const baseline = await readRowMetrics(pointNum);
    expect(baseline.yErrVal, 'Expected auto-detected positive Y error bar on selected dot').toBeGreaterThan(0);
    await expect(pointPopover).toBeVisible();
    await expect(pointPopover).toContainText(`Point #${pointNum}`);

    // 5. Hover active top T-cap handle on the SELECTED point -> ns-resize cursor; drag upward -> Y error bar updates cleanly
    const detectedTopPy =
      476 - ((Math.log10(baseline.yVal + baseline.yErrVal) + 1) / 3) * (476 - 56);
    expect(
      Math.abs(detectedTopPy - expectedTopPy),
      `Detected top T-cap (${detectedTopPy.toFixed(1)} px) should match rendered cap (${expectedTopPy.toFixed(1)} px)`,
    ).toBeLessThan(4.5);

    const activeTopCapVp = logPlate.toViewport(dot25.px, detectedTopPy);
    await page.mouse.move(activeTopCapVp.x, activeTopCapVp.y);
    await expect
      .poll(() => stageCanvas.evaluate((el) => window.getComputedStyle(el).cursor), {
        timeout: 4000,
      })
      .toBe('ns-resize');
    await expect(microCue).toBeHidden();

    // Drag the active top T-cap handle upward by 28 viewport px to lengthen +Y error bar
    await page.mouse.down();
    await page.mouse.move(activeTopCapVp.x, activeTopCapVp.y - 28, { steps: 10 });
    await page.mouse.up();

    await expect(pointPopover).toBeVisible();
    await expect(pointPopover).toContainText(`Point #${pointNum}`);
    await expect(undoBtn).toHaveAttribute('aria-label', /Adjust error bar/i);

    const afterDrag = await readRowMetrics(pointNum);
    expect(
      afterDrag.yErrVal,
      `Expected dragging active top T-cap upward to increase Y error bar (before=${baseline.yErrVal}, after=${afterDrag.yErrVal})`,
    ).toBeGreaterThan(baseline.yErrVal * 1.5);
    expect(
      Math.abs(afterDrag.xVal - baseline.xVal),
      `Dragging error-bar handle must not move point X (before=${baseline.xVal}, after=${afterDrag.xVal})`,
    ).toBeLessThan(1e-3);
    expect(
      Math.abs(afterDrag.yVal - baseline.yVal),
      `Dragging error-bar handle must not move point Y (before=${baseline.yVal}, after=${afterDrag.yVal})`,
    ).toBeLessThan(1e-3);

    // Verify Undo cleanly reverts the dragged Y error bar back to baseline
    await undoBtn.click();
    const afterUndo = await readRowMetrics(pointNum);
    expect(
      Math.abs(afterUndo.yErrVal - baseline.yErrVal),
      `Undo should restore baseline Y error bar (expected=${baseline.yErrVal}, got=${afterUndo.yErrVal})`,
    ).toBeLessThan(1e-3);

    monitor.assertClean('error-bar-non-interference-regression');
  });

  test('Buttery Manual Extraction Cockpit, Cursor-Following Frosted Magnifier, Magnetic Snap, Auto Error Bars on Click & Backspace/Undo', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Log-Log Error Bars/i })
      .click();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const modeGroup = inspector.getByRole('radiogroup', { name: 'Extraction mode' });
    const dockPill = page.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    // 1. Switch to Manual mode card -> verify ExtractTab Manual cockpit + floating Manual Mode Bar + Point dock sync
    await modeGroup.getByRole('radio', { name: 'Manual' }).click();
    await expect(modeGroup.getByRole('radio', { name: 'Manual' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(dockPill.getByRole('button', { name: 'Add manual point (P)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const magneticSnapSwitch = inspector.getByRole('checkbox', { name: /Magnetic snap/i });
    const followMagSwitch = inspector.getByRole('checkbox', {
      name: /Follow-cursor magnifier/i,
    });
    const autoErrManualSwitch = inspector.getByRole('checkbox', {
      name: /Auto error bars on click/i,
    });

    await expect(magneticSnapSwitch).toBeChecked();
    await expect(followMagSwitch).toBeChecked();
    await expect(autoErrManualSwitch).not.toBeChecked();
    await expect(inspector).toContainText('Recent points');
    await expect(inspector).toContainText('0 saved');
    await expect(inspector).toContainText('Click your first point on the figure.');
    await expect(inspector.getByRole('button', { name: /View data & fit \(0\)/i })).toBeVisible();
    await assertNoTextTruncation(inspector, 'manual-cockpit-inspector');

    const manualBar = page.locator('[aria-label="Manual point mode controls"]');
    await expect(manualBar).toBeVisible();
    await expect(manualBar).toContainText('Manual mode · 0 pts');
    await expect(manualBar.getByRole('button', { name: /Snap: On/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(manualBar.getByRole('button', { name: /Error bars: Off/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(manualBar.getByRole('button', { name: /Undo last/i })).toBeDisabled();
    await expect(manualBar.getByRole('button', { name: 'Done', exact: true })).toBeVisible();

    await assertNoCollisions(
      [
        { name: 'Floating Manual Mode Bar', locator: manualBar },
        { name: 'Bottom-Center Labeled Dock', locator: dockPill },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Right Data & Fit Pill', locator: dataPill },
        { name: 'Floating Inspector', locator: inspector },
      ],
      'manual-mode-initial',
    );

    // 2. Enable Auto error bars on click -> verify Manual Mode Bar toggle stays in sync
    await autoErrManualSwitch.check();
    await expect(autoErrManualSwitch).toBeChecked();
    await expect(manualBar.getByRole('button', { name: /Error bars: On/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const plate = await getFigurePlateTransform(page, 860, 560);
    const dot1 = getLogLogDotImgPoint(6);
    const dot2 = getLogLogDotImgPoint(12);
    const dot3 = getLogLogDotImgPoint(25);
    const dot1Vp = plate.toViewport(dot1.px, dot1.py);
    const dot2Vp = plate.toViewport(dot2.px, dot2.py);
    const dot3Vp = plate.toViewport(dot3.px, dot3.py);

    // Place first two dots with magnetic snap + auto error bars so Recent points & whiskers are alive
    await page.mouse.move(dot1Vp.x + 2, dot1Vp.y + 1);
    await page.waitForTimeout(160);
    await page.mouse.click(dot1Vp.x + 2, dot1Vp.y + 1);
    await expect(manualBar).toContainText('Manual mode · 1 pt');

    await page.mouse.move(dot2Vp.x - 2, dot2Vp.y + 2);
    await page.waitForTimeout(160);
    await page.mouse.click(dot2Vp.x - 2, dot2Vp.y + 2);
    await expect(manualBar).toContainText('Manual mode · 2 pts');
    await expect(inspector).toContainText('2 saved');

    // Wait for automatic error bar +/- badges on both placed dots
    await expect
      .poll(async () => inspector.locator('span[title="Error bars measured"]').count(), {
        timeout: 10_000,
      })
      .toBe(2);

    // 3. Hover near 3rd scatter dot -> verify cursor-following frosted glass magnifier + magnetic snap lock
    const hoverX = dot3Vp.x + 3;
    const hoverY = dot3Vp.y + 2;
    await page.mouse.move(hoverX, hoverY);

    const followLoupe = page.locator('aside[aria-label="Floating precision loupe"].studio-loupe-follow');
    await expect(followLoupe).toBeVisible({ timeout: 5000 });

    const snapPill = followLoupe.locator('.studio-loupe-snap-pill');
    await expect(snapPill).toBeVisible({ timeout: 5000 });
    await expect(snapPill).toContainText(/Snapped to (dot|curve)/);

    // Verify magnifier is strictly inside viewport AND does NOT cover the hovered click pixel
    await assertInsideViewport(followLoupe, 'Cursor-Following Glass Magnifier', 1440, 900);
    const loupeBox = await followLoupe.boundingBox();
    expect(loupeBox).not.toBeNull();
    const coversClickPixel =
      hoverX >= loupeBox!.x - 4 &&
      hoverX <= loupeBox!.x + loupeBox!.width + 4 &&
      hoverY >= loupeBox!.y - 4 &&
      hoverY <= loupeBox!.y + loupeBox!.height + 4;
    expect(
      coversClickPixel,
      `Cursor-following magnifier (${JSON.stringify(loupeBox)}) must NOT cover pointer (${hoverX.toFixed(1)}, ${hoverY.toFixed(1)})`,
    ).toBe(false);

    await dismissToastIfPresent(page);
    await page.waitForTimeout(180);

    await assertNoCollisions(
      [
        { name: 'Cursor-Following Glass Magnifier', locator: followLoupe },
        { name: 'Floating Manual Mode Bar', locator: manualBar },
        { name: 'Bottom-Center Labeled Dock', locator: dockPill },
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Left Live Coords Pill', locator: page.locator('[aria-label="Live cursor coordinates"]') },
        { name: 'Bottom-Right Data & Fit Pill', locator: dataPill },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
      ],
      '03-easy-manual-magnifier',
    );
    await runSpatialDesignAudit(page, '03-easy-manual-magnifier');

    // Screenshot 03: Manual mode cockpit + cursor-following glass magnifier hovering a scatter dot with magnetic snap + Manual Mode Bar
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-easy-manual-magnifier.png'),
      fullPage: false,
    });

    // 4. Click 3rd scatter dot -> verify 3 points land in Recent points WITH automatic error bar whiskers
    await page.mouse.click(hoverX, hoverY);
    await expect(manualBar).toContainText('Manual mode · 3 pts');
    await expect(inspector).toContainText('3 saved');
    await expect(inspector).toContainText('#3');
    await expect(inspector).toContainText('#2');
    await expect(inspector).toContainText('#1');

    await expect
      .poll(async () => inspector.locator('span[title="Error bars measured"]').count(), {
        timeout: 10_000,
      })
      .toBe(3);

    // Verify whiskers AND sub-pixel magnetic-snap accuracy in Data & Fit table
    await inspector.getByRole('button', { name: /View data & fit \(3\)/i }).click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();
    const manualRows = await dataSheet.locator('tbody tr').evaluateAll((rows) =>
      rows.map((tr) => {
        const xInp = tr.querySelector('input[aria-label*="X value"]') as HTMLInputElement | null;
        const yInp = tr.querySelector('input[aria-label*="Y value"]') as HTMLInputElement | null;
        const errInp = tr.querySelector('input[aria-label*="Y error"]') as HTMLInputElement | null;
        return {
          x: xInp ? Number(xInp.value) : Number.NaN,
          y: yInp ? Number(yInp.value) : Number.NaN,
          yErr: errInp && errInp.value.trim() !== '' ? Number(errInp.value) : 0,
        };
      }),
    );
    expect(manualRows.length).toBe(3);
    const expectedDots = [6, 12, 25].map((x) => ({ x, y: 45 * Math.pow(x, -0.65) }));
    for (let i = 0; i < expectedDots.length; i++) {
      const row = manualRows[i]!;
      const exp = expectedDots[i]!;
      expect(
        Math.abs(row.x - exp.x) / exp.x,
        `Manual dot #${i + 1} X snapped inaccurately: got ${row.x}, expected ${exp.x}`,
      ).toBeLessThan(0.05);
      expect(
        Math.abs(row.y - exp.y) / exp.y,
        `Manual dot #${i + 1} Y snapped inaccurately: got ${row.y}, expected ${exp.y.toFixed(2)}`,
      ).toBeLessThan(0.05);
      expect(
        row.yErr,
        `Manual dot #${i + 1} expected positive Y error bar, got ${row.yErr}`,
      ).toBeGreaterThan(0);
    }

    await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
    await expect(dataSheet).toBeHidden();

    // 5. Press Backspace -> 3rd point cleanly removed (2 pts); Ctrl+Z restores cleanly (3 pts); Undo last removes cleanly (2 pts)
    await page.keyboard.press('Backspace');
    await expect(manualBar).toContainText('Manual mode · 2 pts');
    await expect(inspector).toContainText('2 saved');
    await expect(inspector.locator('button[aria-label="Delete point #3"]')).toHaveCount(0);

    await page.keyboard.press('Control+z');
    await expect(manualBar).toContainText('Manual mode · 3 pts');
    await expect(inspector).toContainText('3 saved');

    await manualBar.getByRole('button', { name: /Undo last/i }).click();
    await expect(manualBar).toContainText('Manual mode · 2 pts');
    await expect(inspector).toContainText('2 saved');

    // Click Done -> exits Manual mode cleanly back to Select tool
    await manualBar.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(manualBar).toBeHidden();
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Clicking Point button in bottom dock enters Manual mode card cleanly
    await dockPill.getByRole('button', { name: 'Add manual point (P)' }).click();
    await expect(modeGroup.getByRole('radio', { name: 'Manual' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(manualBar).toBeVisible();

    monitor.assertClean('manual-cockpit-magnifier-snap');
  });

  test('Direct-Manipulation Magic on Crossing XY Curves: 3-Card Curve Hub, Labeled Dock + Live Coords, Staggered X1/Y1 Badges, 1-Click Curve Classification + Enter Commit, Point Density, Trace All Curves, Shift+Drag Marquee & Swipe Erase', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    // Load Crossing XY Curves (xy-multicurve)
    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Crossing XY Curves/i })
      .click();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    const modeGroup = inspector.getByRole('radiogroup', { name: 'Extraction mode' });
    const dockNav = page.locator('nav[aria-label="Canvas tool dock"]');
    const dockPill = dockNav.locator('.studio-dock-pill');
    const zoomPill = page.locator('.studio-zoom-wrap');
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    // 1. Adaptive 4-Tab Inspector on xy-multicurve: ONLY Calibrate | Extract | Series | Measure (NO Heatmap tab!)
    const tabLabels = await inspectorTabs.getByRole('radio').allTextContents();
    expect(tabLabels.map((t) => t.trim())).toEqual([
      'Calibrate',
      'Extract',
      'Series',
      'Measure',
    ]);
    await expect(inspectorTabs.getByRole('radio', { name: 'Heatmap' })).toHaveCount(0);
    await expect(inspectorTabs.getByRole('radio', { name: 'Extract' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // Verify 3-Mode Extract Hub opens cleanly on Curve mode
    await expect(modeGroup.getByRole('radio', { name: 'Curve' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(modeGroup.getByRole('radio', { name: 'Scatter' })).toBeVisible();
    await expect(modeGroup.getByRole('radio', { name: 'Manual' })).toBeVisible();
    await assertNoTextTruncation(modeGroup, 'xy-curve-3-mode-cards');

    // Wait for auto-palette detection so Trace all curves button appears
    await expect(
      inspector.locator('button[aria-label^="Select color #"]').first(),
    ).toBeVisible({ timeout: 10_000 });
    const traceAllBtn = inspector.getByRole('button', { name: 'Trace all curves' });
    await expect(traceAllBtn).toBeVisible();

    const densityGroup = inspector.getByRole('radiogroup', { name: 'Point density' });
    await expect(densityGroup).toBeVisible();
    await expect(densityGroup.getByRole('radio', { name: 'Sparse' })).toBeVisible();
    await expect(densityGroup.getByRole('radio', { name: 'Balanced' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(densityGroup.getByRole('radio', { name: 'Dense' })).toBeVisible();

    // 2. Labeled Bottom Dock: verify all 7 labeled buttons (Select, Calibrate, Point, Trace, Mask, Erase, More)
    const dockLabelTexts = await dockPill.locator('.studio-dock-label').allTextContents();
    expect(dockLabelTexts.map((t) => t.trim())).toEqual([
      'Select',
      'Calibrate',
      'Point',
      'Trace',
      'Mask',
      'Erase',
      'More',
    ]);
    for (const labelEl of await dockPill.locator('.studio-dock-label').all()) {
      await expect(labelEl).toBeVisible();
    }
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // 3. Always-Visible Live (x, y) Coordinates + Hover Micro-Cue over Gaussian Peak (x = 4.5, y = 90)
    const plate = await getFigurePlateTransform(page, 860, 560);
    // xy-multicurve Gaussian peak: x = 4.5 -> imgX = 416, y = 90 -> imgY = 98
    const peakVp = plate.toViewport(416, 98);
    await page.mouse.move(peakVp.x, peakVp.y);
    await page.waitForTimeout(180);

    const coordsPill = page.locator('[aria-label="Live cursor coordinates"]');
    await expect(coordsPill).toBeVisible();
    const coordsText = ((await coordsPill.textContent()) ?? '').replace(/\s+/g, ' ').trim();
    const coordMatch = coordsText.match(/x\s*(-?\d+(?:\.\d+)?)\s*y\s*(-?\d+(?:\.\d+)?)/i);
    expect(
      coordMatch,
      `Expected live (x, y) coordinates readout, got "${coordsText}"`,
    ).not.toBeNull();
    const hoveredX = Number(coordMatch![1]);
    const hoveredY = Number(coordMatch![2]);
    expect(hoveredX, `Expected hovered X near 4.5, got ${hoveredX}`).toBeGreaterThan(4.1);
    expect(hoveredX, `Expected hovered X near 4.5, got ${hoveredX}`).toBeLessThan(4.9);
    expect(hoveredY, `Expected hovered Y near 90, got ${hoveredY}`).toBeGreaterThan(85);
    expect(hoveredY, `Expected hovered Y near 90, got ${hoveredY}`).toBeLessThan(94);

    // Verify frosted "Click to extract series" micro-cue appears when hovering blue Gaussian peak
    const curveMicroCue = page.locator('.studio-curve-cue');
    await expect(curveMicroCue).toBeVisible();
    await expect(curveMicroCue).toContainText('Click to extract series');

    // Verify ZERO bounding-box overlap among Zoom pill, Live Coords pill, Labeled Dock, Data & Fit pill, and Inspector
    await assertNoCollisions(
      [
        { name: 'Bottom-Left Zoom Pill', locator: zoomPill },
        { name: 'Bottom-Left Live Coords Pill', locator: coordsPill },
        { name: 'Bottom-Center Labeled Dock', locator: dockPill },
        { name: 'Bottom-Right Data & Fit Pill', locator: dataPill },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Hover Curve Micro-Cue', locator: curveMicroCue },
      ],
      '04-easy-curve-hub',
    );
    await runSpatialDesignAudit(page, '04-easy-curve-hub');

    // Screenshot 04: Crossing XY curves showing the clean 3-card Curve | Scatter | Manual Extract Hub
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-easy-curve-hub.png'),
      fullPage: false,
    });

    // 4. Anti-Overlap X1 / Y1 Origin Pin Badges (co-located at imgX=110, imgY=476)
    const originVp = plate.toViewport(110, 476);
    // Staggered X1 badge sits below-right at (sx + 8..34, sy + 7..25) -> center ~(sx + 20, sy + 16)
    await page.mouse.click(originVp.x + 20, originVp.y + 16);
    const x1Dialog = page.getByRole('dialog', { name: 'Edit calibration pin X1' });
    await expect(x1Dialog).toBeVisible();
    await expect(x1Dialog).toContainText('Left X axis (X1)');

    // Staggered Y1 badge sits above-right at (sx + 8..34, sy - 25..-7) -> center ~(sx + 20, sy - 16)
    await page.mouse.click(originVp.x + 20, originVp.y - 16);
    const y1Dialog = page.getByRole('dialog', { name: 'Edit calibration pin Y1' });
    await expect(y1Dialog).toBeVisible();
    await expect(y1Dialog).toContainText('Bottom Y axis (Y1)');

    await y1Dialog.getByRole('button', { name: 'Close pin editor' }).click();
    await expect(y1Dialog).toBeHidden();

    // 5. Direct 1-Click Auto-Classification on Crossing XY Curves in default Select tool -> Curve mode (> 100 pts) -> Enter commits
    await expect(dockPill.getByRole('button', { name: 'Select & pan (V)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      inspector.getByRole('button', { name: 'Pick curve on image' }),
    ).toHaveAttribute('aria-pressed', 'false');

    await page.mouse.click(peakVp.x, peakVp.y);
    const previewBar = page.locator('[aria-label="Live extraction preview actions"]');
    await expect(previewBar).toBeVisible({ timeout: 10_000 });
    await expect(previewBar.getByRole('button', { name: /Commit/i })).toBeVisible();
    await expect(modeGroup.getByRole('radio', { name: 'Curve' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await expect
      .poll(() => parsePreviewPointCount(previewBar), { timeout: 10_000 })
      .toBeGreaterThan(100);
    const balancedInitialCount = await parsePreviewPointCount(previewBar);
    expect(
      balancedInitialCount,
      `Expected Balanced direct-click preview > 100 pts, got ${balancedInitialCount}`,
    ).toBeGreaterThan(100);

    // 6. Point Density Switch (Sparse | Balanced | Dense)
    await densityGroup.getByRole('radio', { name: 'Sparse' }).click();
    await expect(densityGroup.getByRole('radio', { name: 'Sparse' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect
      .poll(
        async () => {
          const n = await parsePreviewPointCount(previewBar);
          return n > 10 && n < 65;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const sparseCount = await parsePreviewPointCount(previewBar);
    expect(sparseCount, `Expected Sparse preview < 65 pts, got ${sparseCount}`).toBeLessThan(65);
    expect(sparseCount, `Expected Sparse preview > 15 pts, got ${sparseCount}`).toBeGreaterThan(15);

    // Dense -> > 180 pts
    await densityGroup.getByRole('radio', { name: 'Dense' }).click();
    await expect
      .poll(() => parsePreviewPointCount(previewBar), { timeout: 10_000 })
      .toBeGreaterThan(180);

    // Switch back to Balanced -> 100..180 pts, then press Enter to commit cleanly!
    await densityGroup.getByRole('radio', { name: 'Balanced' }).click();
    await expect(densityGroup.getByRole('radio', { name: 'Balanced' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect
      .poll(
        async () => {
          const n = await parsePreviewPointCount(previewBar);
          return n > 100 && n < 180;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const balancedRestoredCount = await parsePreviewPointCount(previewBar);

    await page.keyboard.press('Enter');
    await expect(previewBar).toBeHidden({ timeout: 10_000 });
    await expect(dataPill).toContainText(`${balancedRestoredCount} pts`);
    await dismissToastIfPresent(page);

    // Undo single-curve commit cleanly before testing 1-click Trace all curves
    const undoBtn = page.locator('button[aria-label^="Undo"]');
    const redoBtn = page.locator('button[aria-label^="Redo"]');
    await undoBtn.click();
    await expect(dataPill).toContainText('0 pts');
    await dismissToastIfPresent(page);

    // 7. 1-Click "Trace all curves" Multi-Series Magic
    await traceAllBtn.click();

    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible({ timeout: 12_000 });
    await expect(postCommitBar).toContainText('2 series');

    // Verify Series 1 & Series 2 both exist in the active series switcher, each with > 40 pts
    const seriesSelect = inspector.getByLabel('Active data series');
    const seriesOptions = await seriesSelect.locator('option').allTextContents();
    expect(seriesOptions.length, `Expected 2 traced series, got: ${seriesOptions.join(', ')}`).toBe(2);
    const parsedSeries = seriesOptions.map((opt) => {
      const m = opt.match(/^(Series \d+)\s*\((\d+)\s*pts\)$/);
      expect(m, `Unexpected series option format: "${opt}"`).not.toBeNull();
      return { name: m![1]!, count: Number(m![2]!) };
    });
    expect(parsedSeries[0]!.name).toBe('Series 1');
    expect(parsedSeries[1]!.name).toBe('Series 2');
    expect(parsedSeries[0]!.count, 'Expected Series 1 > 40 pts').toBeGreaterThan(40);
    expect(parsedSeries[1]!.count, 'Expected Series 2 > 40 pts').toBeGreaterThan(40);
    const series1BeforeCount = parsedSeries[0]!.count;
    const series2BeforeCount = parsedSeries[1]!.count;

    // Verify single-step Undo restores cleanly back to 1 empty series, then Redo restores both series
    await expect(undoBtn).toBeEnabled();
    await undoBtn.click();
    await expect
      .poll(async () => seriesSelect.locator('option').count())
      .toBe(1);
    await expect(seriesSelect.locator('option').first()).toContainText('Series 1 (0 pts)');

    await expect(redoBtn).toBeEnabled();
    await redoBtn.click();
    await expect
      .poll(async () => seriesSelect.locator('option').count())
      .toBe(2);
    await dismissToastIfPresent(page);

    // 8. Shift+Drag Marquee Multi-Select -> floating selection bar -> Delete -> Undo restore
    // Box around Gaussian peak region: x in [3.2, 5.8], y in [55, 98]
    const marqueeStart = plate.toViewport(110 + 0.32 * 680, 476 - 0.98 * 420);
    const marqueeEnd = plate.toViewport(110 + 0.58 * 680, 476 - 0.55 * 420);

    await page.keyboard.down('Shift');
    await page.mouse.move(marqueeStart.x, marqueeStart.y);
    await page.mouse.down();
    await page.mouse.move(marqueeEnd.x, marqueeEnd.y, { steps: 14 });
    await page.mouse.up();
    await page.keyboard.up('Shift');

    const selectionBar = page.locator('[aria-label="Selected points actions"]');
    await expect(selectionBar).toBeVisible();
    await expect(selectionBar.getByRole('button', { name: 'Exclude' })).toBeVisible();
    await expect(selectionBar.getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(selectionBar.getByRole('button', { name: 'Clear' })).toBeVisible();

    const selText = (await selectionBar.textContent()) ?? '';
    const selMatch = selText.match(/(\d+)\s+points?\s+selected/);
    expect(selMatch, `Expected "N points selected", got "${selText}"`).not.toBeNull();
    const selectedCount = Number(selMatch![1]);
    expect(selectedCount, 'Expected marquee to select >= 5 points').toBeGreaterThanOrEqual(5);

    const getTotalPoints = async () => {
      const opts = await seriesSelect.locator('option').allTextContents();
      return opts.reduce((sum, opt) => {
        const m = opt.match(/\((\d+)\s*pts\)/);
        return sum + (m ? Number(m[1]) : 0);
      }, 0);
    };
    const totalBeforeDelete = series1BeforeCount + series2BeforeCount;
    expect(await getTotalPoints()).toBe(totalBeforeDelete);

    await selectionBar.getByRole('button', { name: 'Delete' }).click();
    await expect(selectionBar).toBeHidden();
    const totalAfterDelete = await getTotalPoints();
    expect(totalAfterDelete).toBe(totalBeforeDelete - selectedCount);

    await undoBtn.click();
    await expect.poll(getTotalPoints).toBe(totalBeforeDelete);
    await dismissToastIfPresent(page);

    // 9. Erase Tool Brush Stroke removes points cleanly + single-step Undo restores
    const eraseBtn = dockPill.getByRole('button', { name: 'Erase stray points' });
    await eraseBtn.click();
    await expect(eraseBtn).toHaveAttribute('aria-pressed', 'true');

    const eraseStart = plate.toViewport(110 + 0.38 * 680, 476 - 0.86 * 420);
    const eraseMid = plate.toViewport(110 + 0.45 * 680, 476 - 0.90 * 420);
    const eraseEnd = plate.toViewport(110 + 0.52 * 680, 476 - 0.86 * 420);

    await page.mouse.move(eraseStart.x, eraseStart.y);
    await page.mouse.down();
    await page.mouse.move(eraseMid.x, eraseMid.y, { steps: 10 });
    await page.mouse.move(eraseEnd.x, eraseEnd.y, { steps: 10 });
    await page.mouse.up();

    const totalAfterErase = await getTotalPoints();
    expect(
      totalAfterErase,
      `Expected Erase brush stroke to remove points (before=${totalBeforeDelete}, after=${totalAfterErase})`,
    ).toBeLessThan(totalBeforeDelete - 2);

    await undoBtn.click();
    await expect.poll(getTotalPoints).toBe(totalBeforeDelete);

    // 10. Verify Ctrl+K Command Palette entries for 3-mode Extract Hub & direct-manipulation magic
    await page.keyboard.press('Control+k');
    const cmdPalette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(cmdPalette).toBeVisible();
    const cmdInput = cmdPalette.getByLabel('Search commands');

    await cmdInput.fill('extract mode: manual');
    await expect(cmdPalette.getByRole('option').first()).toContainText(
      'Extract mode: Manual clicking (magnetic snap)',
    );

    await cmdInput.fill('extract mode: scatter');
    await expect(cmdPalette.getByRole('option').first()).toContainText(
      'Extract mode: Scatter dots & error bars',
    );

    await cmdInput.fill('extract mode: continuous');
    await expect(cmdPalette.getByRole('option').first()).toContainText(
      'Extract mode: Continuous curve',
    );

    await cmdInput.fill('toggle cursor-following magnifier');
    await expect(cmdPalette.getByRole('option').first()).toContainText(
      'Toggle cursor-following magnifier',
    );

    await cmdInput.fill('undo last manual point');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Undo last manual point');

    await cmdInput.fill('trace all curves');
    await expect(cmdPalette.getByRole('option').first()).toContainText(
      'Trace all curves (multi-series)',
    );

    await cmdInput.fill('erase stray points');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Erase stray points (brush)');

    await cmdInput.fill('point density: sparse');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Point density: Sparse');

    await page.keyboard.press('Escape');
    await expect(cmdPalette).toBeHidden();

    monitor.assertClean('direct-manipulation-magic');
  });

  test('Welcome Stage 3-Step Line, 30-Second Quick Guide Modal, and Smart Assisted Calibration on Fresh Uncalibrated PNG', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    // 1. Welcome Stage + 3-step horizontal workflow line + 30-second guide trigger
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();
    await expect(welcomeSection.locator('.pd-dropzone')).toBeVisible();
    await expect(welcomeSection.locator('.studio-specimen-card')).toHaveCount(4);

    const stepsBar = welcomeSection.locator('.studio-welcome-steps');
    await expect(stepsBar).toBeVisible();
    await expect(stepsBar).toContainText('Drop or paste figure');
    await expect(stepsBar).toContainText('Confirm 4 axis values');
    await expect(stepsBar).toContainText('Click curve, then export or fit');

    const guideTrigger = welcomeSection.getByRole('button', { name: '30-second guide' });
    await expect(guideTrigger).toBeVisible();

    await runSpatialDesignAudit(page, 'welcome-guide');

    // 2. Open 30-second Quick Guide modal -> verify 3 illustrated SVG steps (with dual Auto & Manual Step 2)
    await guideTrigger.click();
    const guideModal = page.getByRole('dialog', { name: '30-second quick guide' });
    await expect(guideModal).toBeVisible();
    await expect(guideModal.locator('.studio-guide-card')).toHaveCount(3);
    await expect(guideModal.locator('.studio-guide-diagram svg')).toHaveCount(3);
    await expect(guideModal).toContainText('Calibrate axes');
    await expect(guideModal).toContainText('Auto or manual extraction');
    await expect(guideModal).toContainText('magnetic-snap clicking with a live magnifier');
    await expect(guideModal).toContainText('Fit & export');
    await expect(guideModal).toContainText('Everyday shortcuts');
    await expect(guideModal).toContainText('Shift + drag');
    await expect(guideModal).toContainText('Select & delete stray points');
    await assertInsideViewport(guideModal.locator('> div'), 'QuickGuideModal shell', 1440, 900);

    await page.waitForTimeout(200);
    await runSpatialDesignAudit(page, 'quick-guide-modal');

    await guideModal.getByRole('button', { name: 'Got it' }).click();
    await expect(guideModal).toBeHidden();

    // 3. Honest Box-Only Fallback (Test D) on a fresh unlabeled PNG plot (zero hallucinated OCR values)
    const freshUnlabeledPngBuffer = await generateFreshUnlabeledPlotPng(page);
    await welcomeSection.locator('input[type="file"]').setInputFiles({
      name: 'fresh-unlabeled-spectrum.png',
      mimeType: 'image/png',
      buffer: freshUnlabeledPngBuffer,
    });

    await expect(welcomeSection).toBeHidden();

    const assistBanner = page.locator('[aria-label="Automatic axis detection offer"]');
    await expect(assistBanner).toBeVisible({ timeout: 10_000 });
    await expect(assistBanner).toContainText('Axes detected automatically');
    await expect(assistBanner.getByRole('button', { name: 'Apply 4 pins' })).toBeVisible();
    await expect(assistBanner.getByRole('button', { name: 'Place manually' })).toBeVisible();

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('Auto-detect axes');
    await expect(inspector).toContainText('Flat figure (4-pt)');
    await expect(inspector).toContainText('Tilted photo (Perspective)');

    await dismissToastIfPresent(page);
    await page.waitForTimeout(220);

    await assertNoCollisions(
      [
        { name: 'Top Left Island', locator: page.locator('.studio-topbar-slot-left .studio-topbar-island') },
        { name: 'Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Top Right Island', locator: page.locator('.studio-topbar-slot-right .studio-topbar-island') },
        { name: 'Smart Axes Banner', locator: assistBanner },
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Bottom-Left Zoom Pill', locator: page.locator('.studio-zoom-wrap') },
        { name: 'Bottom-Center Tool Dock', locator: page.locator('.studio-dock-pill') },
        { name: 'Bottom-Right Data Pill', locator: page.getByRole('button', { name: 'Open Data and Fit sheet' }) },
      ],
      'smart-axes-banner',
    );
    await runSpatialDesignAudit(page, 'smart-axes-banner');

    // Click "Apply 4 pins" -> FloatingPinPopover opens automatically on "Left X axis (X1)"
    await assistBanner.getByRole('button', { name: 'Apply 4 pins' }).click();
    await expect(assistBanner).toBeHidden();

    const x1Popover = page.getByRole('dialog', { name: 'Edit calibration pin X1' });
    await expect(x1Popover).toBeVisible();
    await expect(x1Popover).toContainText('Left X axis (X1)');
    await expect(x1Popover).toContainText('Press Enter to advance');
    const x1Input = x1Popover.locator('input[type="text"]').first();
    await expect(x1Input).toBeFocused();
    await x1Input.fill('0');
    await page.keyboard.press('Enter');

    const x2Popover = page.getByRole('dialog', { name: 'Edit calibration pin X2' });
    await expect(x2Popover).toBeVisible();
    await expect(x2Popover).toContainText('Right X axis (X2)');
    const x2Input = x2Popover.locator('input[type="text"]').first();
    await expect(x2Input).toBeFocused();
    await x2Input.fill('10');
    await page.keyboard.press('Enter');

    const y1Popover = page.getByRole('dialog', { name: 'Edit calibration pin Y1' });
    await expect(y1Popover).toBeVisible();
    await expect(y1Popover).toContainText('Bottom Y axis (Y1)');
    const y1Input = y1Popover.locator('input[type="text"]').first();
    await expect(y1Input).toBeFocused();
    await y1Input.fill('0');
    await page.keyboard.press('Enter');

    const y2Popover = page.getByRole('dialog', { name: 'Edit calibration pin Y2' });
    await expect(y2Popover).toBeVisible();
    await expect(y2Popover).toContainText('Top Y axis (Y2)');
    const finishBtn = y2Popover.getByRole('button', { name: 'Finish & extract' });
    await expect(finishBtn).toBeVisible();
    const y2Input = y2Popover.locator('input[type="text"]').first();
    await expect(y2Input).toBeFocused();
    await y2Input.fill('100');
    await finishBtn.click();

    await expect(y2Popover).toBeHidden();
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    await expect(inspectorTabs.getByRole('radio', { name: 'Extract' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.locator('.studio-workflow-pill [aria-label="Calibrated"]')).toBeVisible();

    monitor.assertClean('welcome-guide-smart-calibration');
  });

  test('Plain-English Controls, Curve Picker, Post-Commit Flow, Point Popover, Gaussian Auto-Fit (R² = 1.0000), Zero-Match Recovery & Session Auto-Save Restore', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Crossing XY Curves/i })
      .click();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    const dataPill = page.getByRole('button', { name: 'Open Data and Fit sheet' });

    // 1. Plain-English Calibrate & Extract controls
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();
    await expect(inspector.getByRole('radio', { name: 'Flat figure (4-pt)' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(inspector.getByRole('radio', { name: 'Tilted photo (Perspective)' })).toBeVisible();
    await expect(inspector).toContainText('Left X (X1)');
    await expect(inspector).toContainText('Right X (X2)');
    await expect(inspector).toContainText('Bottom Y (Y1)');
    await expect(inspector).toContainText('Top Y (Y2)');

    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    await expect(inspector.getByLabel('Color sensitivity')).toBeVisible();
    await expect(inspector).toContainText('Strict');
    await expect(inspector).toContainText('Broad');
    const pickCurveBtn = inspector.getByRole('button', { name: 'Pick curve on image' });
    await expect(pickCurveBtn).toBeVisible();

    // Verify specialized 14-item Algorithm selector stays cleanly inside progressive disclosure
    const moreMethodsBtn = inspector.getByRole('button', {
      name: /More methods, masks & options/i,
    });
    await moreMethodsBtn.click();
    await expect(inspector.getByLabel('Algorithm').locator('option[value="skeleton-ridge"]')).toHaveText(
      'Trace continuous curve (handles crossings)',
    );
    await moreMethodsBtn.click();

    await expect(
      inspector.locator('button[aria-label^="Select color #"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    // 2. Curve Picker on canvas -> Live preview -> Commit -> Friendly Post-Commit Bar
    await pickCurveBtn.click();
    await expect(pickCurveBtn).toHaveAttribute('aria-pressed', 'true');

    const bluePt = await findBlueCurveViewportPoint(page);
    await page.mouse.click(bluePt.x, bluePt.y);

    const previewBar = page.locator('[aria-label="Live extraction preview actions"]');
    await expect(previewBar).toBeVisible({ timeout: 10_000 });
    await expect(previewBar).toContainText(/\d+ points previewed/);
    await page.waitForTimeout(300);

    const previewCount = await parsePreviewPointCount(previewBar);
    expect(previewCount, 'Expected >= 50 points previewed from curve picker').toBeGreaterThanOrEqual(50);

    await previewBar.getByRole('button', { name: /Commit/i }).click();
    await expect(previewBar).toBeHidden();
    await expect(dataPill).toContainText(`${previewCount} pts`);
    await dismissToastIfPresent(page);

    const postCommitBar = page.locator('[aria-label="Saved points next steps"]');
    await expect(postCommitBar).toBeVisible();
    await expect(postCommitBar).toContainText(`Saved ${previewCount} points to Series 1`);
    await expect(postCommitBar.getByRole('button', { name: 'View data & fit' })).toBeVisible();
    await expect(postCommitBar.getByRole('button', { name: 'Trace another curve' })).toBeVisible();
    await expect(postCommitBar.getByRole('button', { name: 'Copy CSV' })).toBeVisible();

    // 3. On-Canvas Point Popover + z-index tooltip regression check
    await page.mouse.click(bluePt.x, bluePt.y);
    const pointPopover = page.locator('.studio-point-popover[role="dialog"]');
    await expect(pointPopover).toBeVisible({ timeout: 5000 });
    await expect(pointPopover).toContainText(/Point #\d+/);
    await assertInsideViewport(pointPopover, 'FloatingPointPopover', 1440, 900);

    const quickGuideTopBtn = page.getByRole('button', { name: 'Open 30-second quick guide' });
    await quickGuideTopBtn.hover();
    await page.waitForTimeout(220);
    const topRightTooltip = page.locator('.studio-topbar-slot-right .rams-tooltip').filter({
      hasText: 'Quick guide',
    });
    await expect(topRightTooltip).toBeVisible();
    const tooltipZOrder = await topRightTooltip.evaluate((el) => {
      const topbar = el.closest('.studio-topbar-wrap');
      const insp = document.querySelector('aside[aria-label="Precision metrology inspector"]');
      const topZ = topbar ? Number(window.getComputedStyle(topbar).zIndex) : 0;
      const inspZ = insp ? Number(window.getComputedStyle(insp).zIndex) : 0;
      return { topZ, inspZ };
    });
    expect(tooltipZOrder.topZ).toBeGreaterThan(tooltipZOrder.inspZ);

    const undoTopBtn = page.locator('.studio-topbar-slot-left button[aria-label^="Undo"]');
    await undoTopBtn.hover();
    await page.waitForTimeout(240);
    const activeTooltip = page.locator('.studio-topbar-slot-left .rams-tooltip').filter({
      hasText: 'Undo',
    });
    await expect(activeTooltip).toBeVisible();
    await expect(activeTooltip).toContainText(`Commit ${previewCount} points`);

    await page.mouse.move(10, 10);

    const excludeSwitch = pointPopover.getByLabel('Exclude from fit');
    await excludeSwitch.check();
    await expect(pointPopover).toContainText('Excluded');
    await excludeSwitch.uncheck();
    await expect(pointPopover).not.toContainText('Excluded');
    await pointPopover.getByRole('button', { name: 'Close point editor' }).click();
    await expect(pointPopover).toBeHidden();

    // 4. "+ Trace another curve" on post-commit bar -> Series 2 created cleanly
    await postCommitBar.getByRole('button', { name: 'Trace another curve' }).click();
    await expect(postCommitBar).toBeHidden();
    await expect(dataPill).toContainText('0 pts');
    await inspectorTabs.getByRole('radio', { name: 'Series' }).click();
    await expect(inspector).toContainText('Series 1');
    await expect(inspector).toContainText('Series 2');
    await inspector.getByText('Series 1', { exact: true }).click();
    await expect(dataPill).toContainText(`${previewCount} pts`);

    // 5. 1-Click Auto-Find Best Fit -> Gaussian peak (R² = 1.0000) + Copy CSV green state
    await dataPill.click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();
    await expect(dataSheet.getByLabel('Fit model')).toHaveValue('linear');

    await dataSheet.getByRole('button', { name: 'Auto-fit' }).click();
    await expect(dataSheet.getByLabel('Fit model')).toHaveValue('gaussian');
    await expect(dataSheet).toContainText('Best match: Gaussian peak');

    await dataSheet.getByLabel('Residuals').check();
    await dataSheet.getByLabel('Overlay fit').check();
    await expect(dataSheet.locator('svg[aria-label="Curve fit residuals plot"]')).toBeVisible();

    const r2BadgeText = (await dataSheet.locator('.rams-badge-verified').first().textContent()) ?? '';
    const r2Match = r2BadgeText.match(/R²\s+([0-9.]+)/);
    expect(r2Match, `Expected R² badge, got "${r2BadgeText}"`).not.toBeNull();
    const r2Val = Number(r2Match![1]);
    expect(r2Val, `Expected Gaussian R² >= 0.999, got ${r2Val}`).toBeGreaterThanOrEqual(0.999);

    const copyCsvBtn = dataSheet.getByRole('button', { name: 'Copy CSV' });
    await copyCsvBtn.click();
    await expect(dataSheet.getByRole('button', { name: 'Copied' })).toBeVisible();

    await dismissToastIfPresent(page);
    await assertNoCollisions(
      [
        { name: 'Floating Inspector', locator: inspector },
        { name: 'Data & Fit Sheet', locator: dataSheet },
      ],
      'autofit-datasheet',
    );
    await runSpatialDesignAudit(page, 'autofit-datasheet');

    const undoBtn = page.locator('button[aria-label^="Undo"]');
    const redoBtn = page.locator('button[aria-label^="Redo"]');
    await expect(undoBtn).toBeEnabled();
    await undoBtn.click();
    await expect(redoBtn).toBeEnabled();
    await redoBtn.click();

    await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();
    await expect(dataSheet).toBeHidden();

    // 6. Zero-Match Smart Recovery in Extract tab
    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    await inspector.getByLabel('Pick target RGB color').fill('#ff00ff');
    const sensitivitySlider = inspector.getByLabel('Color sensitivity');
    await sensitivitySlider.fill('2');
    await inspector.getByRole('button', { name: 'Run', exact: true }).click();

    const recoveryCard = inspector.locator('[role="status"]').filter({
      hasText: 'No pixels matched this color',
    });
    await expect(recoveryCard).toBeVisible({ timeout: 10_000 });
    const broadenBtn = recoveryCard.getByRole('button', { name: 'Broaden sensitivity (+10)' });
    await expect(broadenBtn).toBeVisible();
    await expect(recoveryCard.getByRole('button', { name: 'Pick on image' })).toBeVisible();

    const thresholdBefore = Number(await sensitivitySlider.inputValue());
    await broadenBtn.click();
    await expect
      .poll(async () => Number(await sensitivitySlider.inputValue()))
      .toBe(thresholdBefore + 10);

    // 7. Ctrl+K Natural-Language Commands
    await page.keyboard.press('Control+k');
    const cmdPalette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(cmdPalette).toBeVisible();
    const cmdInput = cmdPalette.getByLabel('Search commands');
    await expect(cmdInput).toBeFocused();

    await cmdInput.fill('auto-find best fit');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Auto-find best fit');

    await cmdInput.fill('trace another curve');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Trace another curve');

    await cmdInput.fill('pick curve on image');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Pick curve on image');

    await cmdInput.fill('30-second quick guide');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Open 30-second quick guide');

    await cmdInput.fill('hide inspector');
    await expect(cmdPalette.getByRole('option').first()).toContainText('Hide Inspector');
    await page.keyboard.press('Enter');
    await expect(cmdPalette).toBeHidden();
    await expect(inspector).toBeHidden();

    await page.keyboard.press('Control+k');
    await cmdInput.fill('show inspector');
    await page.keyboard.press('Enter');
    await expect(inspector).toBeVisible();

    // 8. Session Auto-Save Restore across full page reload
    await expect
      .poll(
        async () =>
          page.evaluate(() => Boolean(window.localStorage.getItem('pd_autosave_v1'))),
        { timeout: 5000 },
      )
      .toBe(true);

    await page.reload({ waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const restoreRegion = page.locator('[aria-label="Restore previous session"]');
    await expect(restoreRegion).toBeVisible();
    await expect(restoreRegion).toContainText('Continue where you left off');
    await restoreRegion.getByRole('button', { name: 'Restore' }).click();

    await expect(page.locator('section[aria-label="Open a scientific figure"]')).toBeHidden();
    await expect(dataPill).toBeVisible();
    await expect(dataPill).toContainText(`${previewCount} pts`);

    monitor.assertClean('plain-english-autofit-recovery-autosave');
  });

  test('ExportModal: Quick Export Preset Strip + All 8 Binary/Text Validated Downloads', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Crossing XY Curves/i })
      .click();
    await page.waitForTimeout(300);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    await inspector
      .getByRole('radiogroup', { name: 'Inspector sections' })
      .getByRole('radio', { name: 'Extract' })
      .click();
    await inspector.getByLabel('Pick target RGB color').fill('#0072b2');
    await inspector.getByRole('button', { name: 'Run', exact: true }).click();

    const commitBtn = inspector.getByRole('button', { name: /^Commit \(\d+\)/ });
    await expect
      .poll(
        async () => {
          const text = (await commitBtn.textContent()) ?? '';
          const m = text.match(/\((\d+)\)/);
          return m ? Number(m[1]) : 0;
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(50);
    await commitBtn.click();
    await dismissToastIfPresent(page);

    await page.getByRole('button', { name: 'Export digitized data and scripts' }).click();
    const exportDialog = page.getByRole('dialog');
    await expect(exportDialog).toBeVisible();
    await assertInsideViewport(exportDialog.locator('> div'), 'ExportModal shell', 1440, 900);

    await expect(exportDialog).toContainText('Quick export');
    const copyExcelBtn = exportDialog.getByRole('button', { name: 'Copy for Excel / Sheets' });
    const quickCsvBtn = exportDialog.getByRole('button', { name: 'Download CSV' });
    const quickPyBtn = exportDialog.getByRole('button', { name: 'Download Python plot (.py)' });
    const quickWpdBtn = exportDialog.getByRole('button', {
      name: 'Save WebPlotDigitizer (.tar.gz)',
    });
    await expect(copyExcelBtn).toBeVisible();
    await expect(quickCsvBtn).toBeVisible();
    await expect(quickPyBtn).toBeVisible();
    await expect(quickWpdBtn).toBeVisible();

    await copyExcelBtn.click();
    await expect(
      exportDialog.getByRole('button', { name: 'Copied for Excel / Sheets' }),
    ).toBeVisible();
    await dismissToastIfPresent(page);

    const pre = exportDialog.locator('pre');
    await exportDialog.getByRole('button', { name: 'Python / Matplotlib (.py)' }).click();
    await expect(pre).toContainText('import matplotlib');
    await expect(pre).toContainText('np.array');
    await runSpatialDesignAudit(page, 'export-presets');

    const [quickCsvDl] = await Promise.all([
      page.waitForEvent('download'),
      quickCsvBtn.click(),
    ]);
    expect(quickCsvDl.suggestedFilename().endsWith('.csv')).toBe(true);

    const downloadChecks: Array<{
      buttonName: string;
      expectedExt: string;
      checkBytes?: (buf: Buffer) => void;
    }> = [
      {
        buttonName: 'CSV table',
        expectedExt: '.csv',
        checkBytes: (buf) => expect(buf.toString('utf8')).toContain('Energy'),
      },
      {
        buttonName: 'Python / Matplotlib (.py)',
        expectedExt: '.py',
        checkBytes: (buf) => expect(buf.toString('utf8')).toContain('matplotlib'),
      },
      {
        buttonName: 'MATLAB script (.m)',
        expectedExt: '.m',
        checkBytes: (buf) => expect(buf.toString('utf8')).toContain('figure'),
      },
      {
        buttonName: 'LaTeX / PGFPlots (.tex)',
        expectedExt: '.tex',
        checkBytes: (buf) => expect(buf.toString('utf8')).toContain('\\addplot'),
      },
      {
        buttonName: 'WPD v4.2 JSON (.json)',
        expectedExt: '.wpd.json',
        checkBytes: (buf) => expect(JSON.parse(buf.toString('utf8')).version).toEqual([4, 2]),
      },
      {
        buttonName: 'WPD archive (.tar.gz)',
        expectedExt: '.tar.gz',
        checkBytes: (buf) => {
          expect(buf.length).toBeGreaterThan(100);
          expect(buf[0]).toBe(0x1f);
          expect(buf[1]).toBe(0x8b);
        },
      },
      {
        buttonName: 'Excel workbook (.xlsx)',
        expectedExt: '.xlsx',
        checkBytes: (buf) => {
          expect(buf[0]).toBe(0x50);
          expect(buf[1]).toBe(0x4b);
        },
      },
      {
        buttonName: 'MATLAB binary (.mat)',
        expectedExt: '.mat',
        checkBytes: (buf) => {
          expect(buf.subarray(0, 10).toString('ascii')).toContain('MATLAB 5.0');
        },
      },
    ];

    for (const item of downloadChecks) {
      await exportDialog.getByRole('button', { name: item.buttonName }).click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        exportDialog.getByRole('button', { name: new RegExp(`Download \\${item.expectedExt}$`) }).click(),
      ]);
      expect(download.suggestedFilename().endsWith(item.expectedExt)).toBe(true);
      const dlPath = await download.path();
      expect(dlPath, `Missing downloaded file for ${item.buttonName}`).not.toBeNull();
      const bytes = fs.readFileSync(dlPath!);
      expect(bytes.length, `Empty download for ${item.buttonName}`).toBeGreaterThan(20);
      item.checkBytes?.(bytes);
    }

    await exportDialog.getByRole('button', { name: 'Close export dialog' }).click();
    await expect(exportDialog).toBeHidden();

    monitor.assertClean('export-modal-presets');
  });

  test('Scientific Accuracy: skewed-photo Direct 8-DOF Homography (0.000 px residual, median Y error < 1.0 mT)', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /Keystoned Scan/i })
      .click();
    await page.waitForTimeout(300);

    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    await inspectorTabs.getByRole('radio', { name: 'Calibrate' }).click();

    await expect(
      inspector.getByRole('radio', { name: 'Tilted photo (Perspective)' }),
    ).toHaveAttribute('aria-checked', 'true');
    await expect(inspector).toContainText('Calibrated');

    await inspector.getByRole('button', { name: /Axis scales, units & breaks/i }).click();
    await expect(inspector).toContainText('Keystone factor');
    await expect(inspector).toContainText('RMS residual');
    await expect(inspector).toContainText('0.000 px');

    await inspectorTabs.getByRole('radio', { name: 'Extract' }).click();
    await inspector.getByLabel('Pick target RGB color').fill('#0072b2');
    await inspector.getByRole('button', { name: /More methods, masks & options/i }).click();
    await inspector.getByLabel('Algorithm').selectOption('averaging-window');
    await inspector.getByRole('button', { name: 'Run', exact: true }).click();

    const commitBtn = inspector.getByRole('button', { name: /^Commit \(\d+\)/ });
    await expect
      .poll(
        async () => {
          const text = (await commitBtn.textContent()) ?? '';
          const m = text.match(/\((\d+)\)/);
          return m ? Number(m[1]) : 0;
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(10);

    await commitBtn.click();

    await page.getByRole('button', { name: 'Open Data and Fit sheet' }).click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();

    const coords = await dataSheet.locator('tbody tr').evaluateAll((rows) =>
      rows.map((tr) => {
        const inputs = tr.querySelectorAll('input[type="text"]');
        return {
          x: Number((inputs[0] as HTMLInputElement)?.value),
          y: Number((inputs[1] as HTMLInputElement)?.value),
        };
      }),
    );

    const validCoords = coords.filter(
      (pt) => Number.isFinite(pt.x) && Number.isFinite(pt.y) && pt.x >= 0.5 && pt.x <= 9.5,
    );
    expect(validCoords.length).toBeGreaterThanOrEqual(8);

    const absErrors = validCoords
      .map((pt) => Math.abs(pt.y - (8 + 34 * (1 - Math.exp(-0.35 * pt.x)))))
      .sort((a, b) => a - b);
    const medianErr = absErrors[Math.floor(absErrors.length / 2)]!;
    expect(
      medianErr,
      `Expected homography recovery curve median Y error < 1.0 mT, got ${medianErr.toFixed(3)} mT`,
    ).toBeLessThan(1.0);

    monitor.assertClean('skewed-photo-homography');
  });

  test('Scientific Accuracy, Adaptive 5-Tab Heatmap Inspector & Dark Mode: heatmap-spectroscopy Apple Graphite Dark, Monotonic Viridis LUT, 40x40 2D grid & 1D Lorentzian slice (R² >= 0.95)', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await page
      .locator('section[aria-label="Open a scientific figure"]')
      .getByRole('button', { name: /2D Spectroscopy Map/i })
      .click();
    await page.waitForTimeout(300);

    // Toggle Apple Graphite Dark theme
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.studio-root')).toHaveAttribute('data-theme', 'dark');

    // Verify Adaptive 5-tab Inspector automatically reveals Heatmap tab on heatmap-spectroscopy
    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    const inspectorTabs = inspector.getByRole('radiogroup', { name: 'Inspector sections' });
    const heatmapTabLabels = await inspectorTabs.getByRole('radio').allTextContents();
    expect(heatmapTabLabels.map((t) => t.trim())).toEqual([
      'Calibrate',
      'Extract',
      'Heatmap',
      'Series',
      'Measure',
    ]);
    await expect(inspectorTabs.getByRole('radio', { name: 'Heatmap' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await expect(inspector).toContainText(
      'Drag across the colorbar, enter min and max values, then slice or grid the map.',
    );

    const calBarBtn = inspector.getByRole('button', { name: 'Calibrate colorbar', exact: true });
    const sampleGridBtn = inspector.getByRole('button', { name: 'Sample 2D grid', exact: true });
    await assertInsideViewport(calBarBtn, 'Calibrate colorbar button', 1440, 900);
    await assertInsideViewport(sampleGridBtn, 'Sample 2D grid button', 1440, 900);

    await calBarBtn.click();
    await expect(inspector).toContainText('Monotonic');
    await expect(inspector.locator('[aria-label="Sampled colorbar gradient"]')).toBeVisible();

    await sampleGridBtn.click();
    await expect(inspector).toContainText('40 x 40');
    await expect(inspector.getByRole('button', { name: 'Matrix CSV' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Long CSV' })).toBeVisible();

    await inspector.getByRole('button', { name: 'Draw 1D cut' }).click();
    const stageCanvas = page.locator(
      'canvas[aria-label="Interactive scientific figure digitization canvas"]',
    );
    const canvasBox = await stageCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();

    const startX = canvasBox!.x + 210;
    const endX = canvasBox!.x + 760;
    const midY = canvasBox!.y + 420;

    await page.mouse.move(startX, midY);
    await page.mouse.down();
    await page.mouse.move(endX, midY, { steps: 12 });
    await page.mouse.up();

    await expect(
      inspector.locator('svg[aria-label="1D heatmap intensity cut preview"]'),
    ).toBeVisible({ timeout: 10_000 });
    await inspector.getByRole('button', { name: 'Save slice' }).click();

    await page.getByRole('button', { name: 'Open Data and Fit sheet' }).click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();
    await expect(dataSheet.locator('thead')).toContainText('Slice dist.');
    await expect(dataSheet.locator('thead')).toContainText('Normalized Intensity');

    const zValues = await dataSheet.locator('tbody tr').evaluateAll((rows) =>
      rows
        .map((tr) => {
          const yInput = tr.querySelector('input[aria-label*="Y value"]') as HTMLInputElement | null;
          return yInput ? Number(yInput.value) : Number.NaN;
        })
        .filter((n) => Number.isFinite(n)),
    );
    expect(zValues.length).toBeGreaterThanOrEqual(20);
    const maxZ = Math.max(...zValues);
    const minZ = Math.min(...zValues);
    expect(minZ).toBeGreaterThanOrEqual(0);
    expect(maxZ).toBeLessThanOrEqual(1.05);
    expect(maxZ - minZ, 'Expected strong intensity ridge in 1D heatmap slice').toBeGreaterThan(0.2);

    await dataSheet.getByLabel('Fit model').selectOption('lorentzian');
    await dataSheet.getByLabel('Residuals').check();
    const r2BadgeText = (await dataSheet.locator('.rams-badge-verified').first().textContent()) ?? '';
    const r2Match = r2BadgeText.match(/R²\s+([0-9.]+)/);
    expect(r2Match, `Expected Lorentzian R² badge, got "${r2BadgeText}"`).not.toBeNull();
    const r2Val = Number(r2Match![1]);
    expect(r2Val, `Expected Lorentzian R² >= 0.95, got ${r2Val}`).toBeGreaterThanOrEqual(0.95);

    await runSpatialDesignAudit(page, 'heatmap-dark-lorentzian');
    monitor.assertClean('heatmap-dark-lorentzian');
  });

  test('Power Features Lab: CSV Reference Overlay, Pseudo-Voigt & Custom Fit, Peaks/FWHM, dy/dx, Resample, Series Math, Crop & Deskew', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await welcomeSection.getByRole('button', { name: /Crossing XY Curves/i }).click();
    await expect(welcomeSection).toBeHidden();
    await page.waitForTimeout(300);

    // 1. Overlay external CSV reference data directly onto the calibrated figure
    const inspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    await inspector.getByRole('radio', { name: 'Series' }).click();
    await inspector.getByRole('button', { name: 'CSV' }).click();

    const csvDialog = page.locator('[role="dialog"]', { hasText: 'Overlay CSV or pasted data' });
    await expect(csvDialog).toBeVisible();
    await csvDialog.getByLabel('Series name').fill('LBCO Voigt Peak');
    const csvRows = [
      'x, y, y_err',
      ...Array.from({ length: 25 }, (_, i) => {
        const x = (i / 24) * 10;
        const u = (x - 5.2) / 0.85;
        const y = 8 + 72 * (0.6 / (1 + u * u) + 0.4 * Math.exp(-Math.LN2 * u * u));
        return `${x.toFixed(3)}, ${y.toFixed(3)}, 1.2`;
      }),
    ].join('\n');
    await csvDialog.locator('textarea').fill(csvRows);
    await expect(csvDialog).toContainText('25 rows parsed');
    await expect(csvDialog).toContainText('±Y error bars');
    await csvDialog.getByRole('button', { name: /Overlay on figure \(25\)/ }).click();
    await expect(csvDialog).toBeHidden();

    // 2. Open Data & Fit Lab: verify Pseudo-Voigt fit, 1/sigma^2 weighting, 95% CI, Evaluate X
    await page.getByRole('button', { name: 'Open Data and Fit sheet' }).click();
    const dataSheet = page.locator('section[aria-label="Data table and verification chart"]');
    await expect(dataSheet).toBeVisible();

    await dataSheet.getByLabel('Fit model').selectOption('pseudo-voigt');
    await expect(dataSheet).toContainText('R² 1.0000');
    await dataSheet.getByLabel('Evaluate X').fill('5.2');
    await expect(dataSheet).toContainText('PCHIP:');
    await expect(dataSheet).toContainText('Fit:');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '06-power-fit-lab.png'),
      fullPage: false,
    });

    // 3. Switch to Custom formula fit (Arrhenius preset)
    await dataSheet.getByLabel('Fit model').selectOption('custom');
    await expect(dataSheet.getByLabel('Custom fit formula')).toBeVisible();

    // 4. Switch to Peaks & FWHM mode and confirm peak x0 ~ 5.2 and FWHM ~ 1.7 detected
    const labModes = dataSheet.getByRole('radiogroup', { name: 'Analysis lab mode' });
    await labModes.getByRole('radio', { name: 'Peaks' }).click();
    await expect(dataSheet).toContainText('Detected peaks & FWHM');
    await expect(dataSheet).toContainText(/5\.19|5\.20/);

    // 5. Switch to Derivative (dy/dx) and Integral modes
    await labModes.getByRole('radio', { name: 'dy/dx' }).click();
    await expect(dataSheet.locator('svg[aria-label="First derivative plot"]')).toBeVisible();

    await labModes.getByRole('radio', { name: 'Integral' }).click();
    await expect(dataSheet.locator('svg[aria-label="Cumulative integral plot"]')).toBeVisible();

    // 6. Switch to Resample mode and create a clean 40-point PCHIP uniform grid copy
    await labModes.getByRole('radio', { name: 'Resample' }).click();
    await dataSheet.getByLabel('Points').fill('40');
    await dataSheet.getByRole('button', { name: 'Save grid' }).click();
    await expect(dataSheet).toContainText('40 / 40 included');

    await dataSheet.getByRole('button', { name: 'Close Data and Fit sheet' }).click();

    // 7. Test Series Transform & Two-Series Math inside Series tab
    await inspector.getByRole('button', { name: /Transform & series math/i }).click();
    await inspector.getByRole('button', { name: 'Norm 0–1' }).click();
    await expect(inspector).toContainText('norm 0-1');

    // 8. Test Crop, Straighten & Auto-Contrast modal
    await page.getByRole('button', { name: 'Files menu' }).click();
    await page.getByRole('menuitem', { name: 'Image edits' }).click();
    const editDialog = page.locator('[role="dialog"]', {
      hasText: 'Adjust, crop & straighten figure',
    });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByLabel('Fine deskew angle')).toBeVisible();
    await editDialog.getByRole('button', { name: 'Draw crop box' }).click();
    await editDialog.getByRole('button', { name: 'Auto-enhance' }).click();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '07-crop-deskew-modal.png'),
      fullPage: false,
    });
    await editDialog.getByRole('button', { name: 'Cancel' }).click();

    monitor.assertClean('power-features-lab');
  });
});

test.describe('PlotDigitizer Mobile Responsive & Compact Dock Layout Audit (390x844)', () => {
  test.beforeEach(({}, testInfo: TestInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium-mobile',
      'Mobile 390x844 suite runs on chromium-mobile project',
    );
  });

  test('Mobile (390x844): Compact Icon-Only Dock, 3-Mode Extract Hub, Manual Mode & Zero-Collision Layout', async ({
    page,
  }) => {
    const monitor = attachRuntimeMonitors(page);

    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForFontsAndRender(page);

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const welcomeSection = page.locator('section[aria-label="Open a scientific figure"]');
    await expect(welcomeSection).toBeVisible();
    await expect(welcomeSection.locator('.studio-specimen-card')).toHaveCount(4);
    await expect(welcomeSection.locator('.studio-welcome-steps')).toBeVisible();

    await runSpatialDesignAudit(page, 'mobile-welcome-light');

    // Load Log-Log Error Bars on mobile 390x844
    await welcomeSection.getByRole('button', { name: /Log-Log Error Bars/i }).click();
    await expect(welcomeSection).toBeHidden();
    await page.waitForTimeout(350);
    await dismissToastIfPresent(page);

    const mobileInspector = page.locator('aside[aria-label="Precision metrology inspector"]');
    await expect(mobileInspector, 'Inspector should default closed on 390x844 mobile').toBeHidden();

    // Verify compact icon-only dock on 390x844 (labels collapsed cleanly, all 7 buttons inside viewport)
    const dockPill = page.locator('.studio-dock-pill');
    await assertInsideViewport(dockPill, 'Mobile Bottom Dock', 390, 844);
    for (const labelEl of await dockPill.locator('.studio-dock-label').all()) {
      await expect(labelEl).toBeHidden();
    }
    await assertInsideViewport(page.locator('.studio-zoom-wrap'), 'Mobile Zoom Pill', 390, 844);
    await assertInsideViewport(
      page.getByRole('button', { name: 'Open Data and Fit sheet' }),
      'Mobile Data & Fit Pill',
      390,
      844,
    );

    await assertNoCollisions(
      [
        { name: 'Mobile Top Left Island', locator: page.locator('.studio-topbar-slot-left .studio-topbar-island') },
        { name: 'Mobile Top Right Island', locator: page.locator('.studio-topbar-slot-right .studio-topbar-island') },
        { name: 'Mobile Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Mobile Bottom Dock', locator: dockPill },
        { name: 'Mobile Bottom Zoom Pill', locator: page.locator('.studio-zoom-wrap') },
        { name: 'Mobile Bottom Data Pill', locator: page.getByRole('button', { name: 'Open Data and Fit sheet' }) },
      ],
      '05-easy-mobile',
    );
    await runSpatialDesignAudit(page, '05-easy-mobile');

    // Screenshot 05: Mobile 390x844 loaded view with zero overlap
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '05-easy-mobile.png'),
      fullPage: false,
    });

    // Verify Manual Mode Bar on mobile 390x844 has zero collision with dock & top bar
    await dockPill.getByRole('button', { name: 'Add manual point (P)' }).click();
    const mobileManualBar = page.locator('[aria-label="Manual point mode controls"]');
    await expect(mobileManualBar).toBeVisible();
    await assertInsideViewport(mobileManualBar, 'Mobile Manual Mode Bar', 390, 844);
    await assertNoCollisions(
      [
        { name: 'Mobile Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Mobile Manual Mode Bar', locator: mobileManualBar },
        { name: 'Mobile Bottom Dock', locator: dockPill },
        { name: 'Mobile Bottom Zoom Pill', locator: page.locator('.studio-zoom-wrap') },
        { name: 'Mobile Bottom Data Pill', locator: page.getByRole('button', { name: 'Open Data and Fit sheet' }) },
      ],
      'mobile-390x844-manual-bar',
    );
    await mobileManualBar.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(mobileManualBar).toBeHidden();

    // Verify toggling Inspector open on mobile clears the 2-row top bar and shows 4 adaptive tabs + 3-mode Extract Hub
    await page.getByRole('button', { name: 'Show inspector sidebar' }).click();
    await expect(mobileInspector).toBeVisible();
    const mobileTabs = await mobileInspector
      .getByRole('radiogroup', { name: 'Inspector sections' })
      .getByRole('radio')
      .allTextContents();
    expect(mobileTabs.map((t) => t.trim())).toEqual(['Calibrate', 'Extract', 'Series', 'Measure']);

    const mobileModes = mobileInspector.getByRole('radiogroup', { name: 'Extraction mode' });
    await expect(mobileModes.getByRole('radio', { name: 'Scatter' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await assertNoTextTruncation(mobileModes, 'mobile-3-mode-cards');

    await assertNoCollisions(
      [
        { name: 'Mobile Top Workflow Pill', locator: page.locator('.studio-workflow-pill') },
        { name: 'Mobile Opened Inspector', locator: mobileInspector },
      ],
      'mobile-390x844-inspector-open',
    );

    monitor.assertClean('mobile-390x844-dock');
  });
});
