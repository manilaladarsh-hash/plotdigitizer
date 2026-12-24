/**
 * Axis scale bijections, input parsing, and scientific value formatting.
 * Supports: linear, log10 (positive & strictly negative), ln, log2, symlog,
 * date (UTC ISO-8601 & WPD yyyy/mm/dd hh:ii:ss), reciprocal (1/x), and power (sgn(x)*|x|^p).
 */

import type { AxisScaleConfig, AxisScaleType } from '../../types/domain.ts';

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const MONTH_NAMES_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export function isLogScaleType(type: AxisScaleType): boolean {
  return type === 'log10' || type === 'ln' || type === 'log2';
}

function getSymlogParams(config: AxisScaleConfig): { linthresh: number; linscale: number } {
  const linthresh =
    config.linthresh !== undefined && Number.isFinite(config.linthresh) && config.linthresh > 0
      ? config.linthresh
      : 1;
  const linscale =
    config.linscale !== undefined && Number.isFinite(config.linscale) && config.linscale > 0
      ? config.linscale
      : 1;
  return { linthresh, linscale };
}

function getPowerExponent(config: AxisScaleConfig): number {
  const p = config.exponent ?? 1;
  return Number.isFinite(p) && p !== 0 ? p : Number.NaN;
}

/**
 * Forward bijection from physical data coordinate -> linear scaled coordinate.
 * Strictly guards domain boundaries (returns NaN rather than throwing or silently dropping sign).
 * Negative log scales map (-inf, 0) monotonically increasing via -log_b(-v).
 */
export function forwardScale(value: number, config: AxisScaleConfig): number {
  if (!Number.isFinite(value)) return Number.NaN;

  switch (config.type) {
    case 'linear':
    case 'date':
      return value;

    case 'log10': {
      if (config.logNegative) {
        if (value >= 0) return Number.NaN;
        return -Math.log10(-value);
      }
      if (value <= 0) return Number.NaN;
      return Math.log10(value);
    }

    case 'ln': {
      if (config.logNegative) {
        if (value >= 0) return Number.NaN;
        return -Math.log(-value);
      }
      if (value <= 0) return Number.NaN;
      return Math.log(value);
    }

    case 'log2': {
      if (config.logNegative) {
        if (value >= 0) return Number.NaN;
        return -Math.log2(-value);
      }
      if (value <= 0) return Number.NaN;
      return Math.log2(value);
    }

    case 'symlog': {
      const { linthresh, linscale } = getSymlogParams(config);
      const absVal = Math.abs(value);
      if (absVal <= linthresh) {
        return (linscale / linthresh) * value;
      }
      const sign = value < 0 ? -1 : 1;
      return sign * (linscale + Math.log10(absVal / linthresh));
    }

    case 'reciprocal': {
      if (value === 0) return Number.NaN;
      const res = 1 / value;
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'power': {
      const p = getPowerExponent(config);
      if (!Number.isFinite(p)) return Number.NaN;
      if (value === 0) {
        return p > 0 ? 0 : Number.NaN;
      }
      const res = Math.sign(value) * Math.pow(Math.abs(value), p);
      return Number.isFinite(res) ? res : Number.NaN;
    }
  }
}

/**
 * Exact inverse bijection from linear scaled coordinate -> physical data coordinate.
 * Preserves negative log signs cleanly when `config.logNegative` is true.
 */
export function inverseScale(scaled: number, config: AxisScaleConfig): number {
  if (!Number.isFinite(scaled)) return Number.NaN;

  switch (config.type) {
    case 'linear':
    case 'date':
      return scaled;

    case 'log10': {
      if (config.logNegative) {
        const res = -Math.pow(10, -scaled);
        return Number.isFinite(res) ? res : Number.NaN;
      }
      const res = Math.pow(10, scaled);
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'ln': {
      if (config.logNegative) {
        const res = -Math.exp(-scaled);
        return Number.isFinite(res) ? res : Number.NaN;
      }
      const res = Math.exp(scaled);
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'log2': {
      if (config.logNegative) {
        const res = -Math.pow(2, -scaled);
        return Number.isFinite(res) ? res : Number.NaN;
      }
      const res = Math.pow(2, scaled);
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'symlog': {
      const { linthresh, linscale } = getSymlogParams(config);
      const absScaled = Math.abs(scaled);
      if (absScaled <= linscale) {
        return (linthresh / linscale) * scaled;
      }
      const sign = scaled < 0 ? -1 : 1;
      const res = sign * linthresh * Math.pow(10, absScaled - linscale);
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'reciprocal': {
      if (scaled === 0) return Number.NaN;
      const res = 1 / scaled;
      return Number.isFinite(res) ? res : Number.NaN;
    }

    case 'power': {
      const p = getPowerExponent(config);
      if (!Number.isFinite(p)) return Number.NaN;
      if (scaled === 0) {
        return p > 0 ? 0 : Number.NaN;
      }
      const res = Math.sign(scaled) * Math.pow(Math.abs(scaled), 1 / p);
      return Number.isFinite(res) ? res : Number.NaN;
    }
  }
}

/**
 * Infer effective AxisScaleConfig for log axes when calibration pin values are all strictly negative.
 */
export function resolveScaleConfig(
  config: AxisScaleConfig,
  sampleValues: number[],
): { config: AxisScaleConfig; error?: string } {
  const finite = sampleValues.filter((v) => Number.isFinite(v));

  if (isLogScaleType(config.type)) {
    if (finite.some((v) => v === 0)) {
      return { config, error: `Logarithmic scale (${config.type}) cannot include zero.` };
    }
    const hasPos = finite.some((v) => v > 0);
    const hasNeg = finite.some((v) => v < 0);
    if (hasPos && hasNeg) {
      return {
        config,
        error: `Logarithmic scale (${config.type}) cannot span both negative and positive values; use symlog instead.`,
      };
    }
    if (config.logNegative === true && hasPos) {
      return { config, error: `Negative log scale (${config.type}) requires strictly negative values.` };
    }
    if (config.logNegative === false && hasNeg) {
      return { config, error: `Positive log scale (${config.type}) requires strictly positive values.` };
    }
    if (config.logNegative === undefined && hasNeg) {
      return { config: { ...config, logNegative: true } };
    }
  }

  if (config.type === 'reciprocal') {
    if (finite.some((v) => v === 0)) {
      return { config, error: 'Reciprocal scale (1/x) cannot include zero.' };
    }
  }

  if (config.type === 'power') {
    const p = config.exponent ?? 1;
    if (!Number.isFinite(p) || p === 0) {
      return { config, error: 'Power scale requires a finite non-zero exponent.' };
    }
    if (p < 0 && finite.some((v) => v === 0)) {
      return { config, error: 'Negative power scale exponent cannot include zero.' };
    }
  }

  return { config };
}

/**
 * Parse UTC ISO-8601 and WPD date/time strings into UTC epoch milliseconds.
 * Valid formats:
 * - YYYY
 * - YYYY/MM or YYYY-MM
 * - YYYY/MM/DD or YYYY-MM-DD
 * - YYYY/MM/DD hh:ii[:ss[.frac]] or YYYY-MM-DD[T| ]hh:ii[:ss[.frac]][Z|±hh:mm]
 * - hh:ii[:ss[.frac]] (time-of-day on 1970-01-01 UTC)
 */
export function parseUtcDateString(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;

  // Time-only: hh:ii[:ss[.frac]]
  const timeOnlyMatch = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(s);
  if (timeOnlyMatch) {
    const hh = Number(timeOnlyMatch[1]);
    const ii = Number(timeOnlyMatch[2]);
    const ss = timeOnlyMatch[3] !== undefined ? Number(timeOnlyMatch[3]) : 0;
    const fracStr = timeOnlyMatch[4] ?? '';
    const ms = fracStr ? Math.round(Number(`0.${fracStr}`) * 1000) : 0;
    if (hh > 23 || ii > 59 || ss > 59) return null;
    return Date.UTC(1970, 0, 1, hh, ii, ss, ms);
  }

  // Year / Date / DateTime (ISO-8601 or WPD slash format)
  const dateMatch =
    /^(\d{4})(?:([/-])(\d{1,2})(?:\2(\d{1,2}))?)?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      s,
    );
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = dateMatch[3] !== undefined ? Number(dateMatch[3]) : 1;
    const day = dateMatch[4] !== undefined ? Number(dateMatch[4]) : 1;
    const hasTime = dateMatch[5] !== undefined;
    const hh = hasTime ? Number(dateMatch[5]) : 0;
    const ii = hasTime ? Number(dateMatch[6]) : 0;
    const ss = dateMatch[7] !== undefined ? Number(dateMatch[7]) : 0;
    const fracStr = dateMatch[8] ?? '';
    const ms = fracStr ? Math.round(Number(`0.${fracStr}`) * 1000) : 0;
    const tz = dateMatch[9];

    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (hh > 23 || ii > 59 || ss > 59) return null;

    let epoch = Date.UTC(year, month - 1, day, hh, ii, ss, ms);
    const check = new Date(epoch);
    // Strict calendar rollover check (rejects e.g. 2024/02/30)
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }

    if (tz && tz.toUpperCase() !== 'Z') {
      const sign = tz[0] === '-' ? -1 : 1;
      const digits = tz.slice(1).replace(':', '');
      const tzH = Number(digits.slice(0, 2));
      const tzM = Number(digits.slice(2, 4));
      if (tzH > 23 || tzM > 59) return null;
      const offsetMs = sign * (tzH * 60 + tzM) * 60_000;
      epoch -= offsetMs;
    }

    return Number.isFinite(epoch) ? epoch : null;
  }

  // Fallback for explicit numeric epoch milliseconds (at least 9 digits or negative epoch)
  if (/^[+-]?\d{9,16}(\.\d+)?$/.test(s)) {
    const num = Number(s);
    return Number.isFinite(num) ? num : null;
  }

  return null;
}

/**
 * Parse scientific numeric inputs including 10^k, a*10^k, a×10^k, unicode minus, and standard floats.
 */
function parseScientificNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/\u2212/g, '-');
  if (!cleaned) return null;

  // Match explicit base-10 power expressions: [coeff (x|×|*)] 10^exp
  const powMatch =
    /^(?:([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*[x×*]\s*)?([+-])?10\s*\^\s*\(?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\)?$/i.exec(
      cleaned,
    );
  if (powMatch) {
    const coeffStr = powMatch[1];
    const signStr = powMatch[2];
    const exp = Number(powMatch[3]);
    if (!Number.isFinite(exp)) return null;
    const coeff = coeffStr !== undefined ? Number(coeffStr) : signStr === '-' ? -1 : 1;
    if (!Number.isFinite(coeff)) return null;
    const val = coeff * Math.pow(10, exp);
    return Number.isFinite(val) ? val : null;
  }

  // Strict standard decimal / scientific notation (rejects trailing garbage)
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)) {
    return null;
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parse user-typed axis input according to AxisScaleConfig.
 * Returns null for invalid syntax or domain violations.
 */
export function parseAxisInput(raw: string, config: AxisScaleConfig): number | null {
  if (typeof raw !== 'string') return null;

  if (config.type === 'date') {
    return parseUtcDateString(raw);
  }

  const val = parseScientificNumber(raw);
  if (val === null) return null;

  if (isLogScaleType(config.type)) {
    if (val === 0) return null;
    if (config.logNegative === true && val > 0) return null;
    if (config.logNegative === false && val < 0) return null;
  } else if (config.type === 'reciprocal') {
    if (val === 0) return null;
  } else if (config.type === 'power') {
    const p = config.exponent ?? 1;
    if (!Number.isFinite(p) || p === 0) return null;
    if (p < 0 && val === 0) return null;
  }

  return val;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad3(n: number): string {
  if (n < 10) return `00${n}`;
  if (n < 100) return `0${n}`;
  return `${n}`;
}

function formatUtcDate(epochMs: number, pattern?: string): string {
  if (!Number.isFinite(epochMs)) return 'NaN';

  const d = new Date(Math.round(epochMs));
  if (!Number.isFinite(d.getTime())) return 'NaN';

  const hasSubDay =
    d.getUTCHours() !== 0 ||
    d.getUTCMinutes() !== 0 ||
    d.getUTCSeconds() !== 0 ||
    d.getUTCMilliseconds() !== 0;

  const fmt = pattern ?? (hasSubDay ? 'yyyy-mm-dd hh:ii:ss' : 'yyyy-mm-dd');

  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  const ms = d.getUTCMilliseconds();

  return fmt.replace(
    /yyyy|yy|mmmm|mmm|mm|dd|hh|ii|ss\.frac|ss/gi,
    (token) => {
      switch (token.toLowerCase()) {
        case 'yyyy':
          return String(year).padStart(4, '0');
        case 'yy':
          return pad2(((year % 100) + 100) % 100);
        case 'mmmm':
          return MONTH_NAMES_LONG[month] ?? '';
        case 'mmm':
          return MONTH_NAMES_SHORT[month] ?? '';
        case 'mm':
          return pad2(month + 1);
        case 'dd':
          return pad2(day);
        case 'hh':
          return pad2(hours);
        case 'ii':
          return pad2(minutes);
        case 'ss.frac':
          return `${pad2(seconds)}.${pad3(ms)}`;
        case 'ss':
          return pad2(seconds);
        default:
          return token;
      }
    },
  );
}

/**
 * Format a calibrated data value for display in tables, loupes, and grid labels.
 */
export function formatAxisValue(
  value: number,
  config: AxisScaleConfig,
  precision = 4,
): string {
  if (!Number.isFinite(value)) return 'NaN';

  if (config.type === 'date') {
    return formatUtcDate(value, config.dateFormat);
  }

  const p = Math.max(1, Math.min(15, Math.round(precision)));
  if (value === 0 || Object.is(value, -0)) return '0';

  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-3) {
    const expStr = value.toExponential(Math.max(0, p - 1));
    // Clean unnecessary trailing zeros in mantissa (e.g. 1.000e+6 -> 1e+6)
    return expStr.replace(/(\.\d*?[1-9])0+e/, '$1e').replace(/\.0+e/, 'e');
  }

  const rounded = Number(value.toPrecision(p));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}
