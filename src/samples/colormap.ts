// Perceptual Viridis key stops (matplotlib canonical anchors)
const VIRIDIS_ANCHORS: ReadonlyArray<[number, number, number]> = [
  [68, 1, 84],
  [72, 36, 117],
  [65, 68, 135],
  [53, 95, 141],
  [42, 120, 142],
  [33, 145, 140],
  [34, 168, 132],
  [68, 191, 112],
  [122, 209, 81],
  [189, 223, 38],
  [253, 231, 37],
];

export function sampleViridisRgb(t: number): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  const scaled = u * (VIRIDIS_ANCHORS.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(VIRIDIS_ANCHORS.length - 1, lo + 1);
  const f = scaled - lo;
  const a = VIRIDIS_ANCHORS[lo]!;
  const b = VIRIDIS_ANCHORS[hi]!;
  return [
    Math.round(a[0] + f * (b[0] - a[0])),
    Math.round(a[1] + f * (b[1] - a[1])),
    Math.round(a[2] + f * (b[2] - a[2])),
  ];
}

function srgbToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function rgbTupleToLab(rgb: readonly [number, number, number]): [number, number, number] {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);

  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function rgbTupleToOklab(rgb: readonly [number, number, number]): [number, number, number] {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bv = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, a, bv];
}

export function buildViridisLuts(stops = 256): {
  lutRgb: Array<[number, number, number]>;
  lutLab: Array<[number, number, number]>;
  lutOklab: Array<[number, number, number]>;
} {
  const lutRgb: Array<[number, number, number]> = [];
  const lutLab: Array<[number, number, number]> = [];
  const lutOklab: Array<[number, number, number]> = [];
  for (let i = 0; i < stops; i++) {
    const rgb = sampleViridisRgb(i / (stops - 1));
    lutRgb.push(rgb);
    lutLab.push(rgbTupleToLab(rgb));
    lutOklab.push(rgbTupleToOklab(rgb));
  }
  return { lutRgb, lutLab, lutOklab };
}
