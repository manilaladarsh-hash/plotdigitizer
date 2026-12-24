/**
 * Map (`map`), Image (`image`) calibration engines and geometric measurement computation
 * (distance, polyline, angle, strictly POSITIVE unsigned shoelace area, and circle).
 */

import type {
  AxisSystem,
  CalibratedCoordinate,
  MeasurementItem,
  PixelPoint,
} from '../../types/domain.ts';
import type { CalibrationBounds } from '../../types/contracts.ts';
import { formatAxisValue } from './scales.ts';
import { xyPixelToData } from './xyTransform.ts';
import { barPixelToData, solveBarModel } from './bar.ts';
import { polarPixelToData, solvePolarModel } from './polar.ts';
import { ternaryPixelToData } from './ternary.ts';
import {
  circularChartPixelToData,
  getCircleFrom3Pts,
  piePixelToData,
  radarPixelToData,
} from './pieRadarCircular.ts';

/* ============================================================================
 * 1. Map Axes (`map`)
 * ============================================================================ */

export interface SolvedMapModel {
  p1: PixelPoint;
  p2: PixelPoint;
  pixelSpan: number;
  scaleLength: number;
  /** Physical units per pixel */
  scalePerPx: number;
  unit: string;
  originLocation: 'top-left' | 'bottom-left';
  imageHeightPx: number;
  warnings: string[];
}

export function solveMapModel(
  axis: AxisSystem,
): { model: SolvedMapModel | null; warnings: string[] } {
  const warnings: string[] = [];

  const p1 = axis.pins.find((p) => p.role === 'mapA');
  const p2 = axis.pins.find((p) => p.role === 'mapB');
  if (!p1 || !p2) {
    warnings.push('Map calibration requires 2 scale-bar pins (mapA and mapB).');
    return { model: null, warnings };
  }

  const pixelSpan = Math.hypot(p2.px - p1.px, p2.py - p1.py);
  if (!Number.isFinite(pixelSpan) || pixelSpan < 1e-9) {
    warnings.push('Map scale-bar endpoints cannot coincide.');
    return { model: null, warnings };
  }

  const scaleLength = axis.mapScaleLength ?? p2.valX ?? 1;
  if (!Number.isFinite(scaleLength) || scaleLength <= 0) {
    warnings.push('Map scale-bar length must be strictly positive.');
    return { model: null, warnings };
  }

  const originLocation: 'top-left' | 'bottom-left' = axis.mapOriginLocation ?? 'top-left';
  const imageHeightPx = axis.imageHeightPx ?? 0;
  if (originLocation === 'bottom-left' && (!axis.imageHeightPx || axis.imageHeightPx <= 0)) {
    warnings.push('Bottom-left map origin requested without positive imageHeightPx; defaulting height to 0.');
  }

  return {
    model: {
      p1: { px: p1.px, py: p1.py },
      p2: { px: p2.px, py: p2.py },
      pixelSpan,
      scaleLength,
      scalePerPx: scaleLength / pixelSpan,
      unit: axis.mapUnit ?? 'units',
      originLocation,
      imageHeightPx,
      warnings,
    },
    warnings,
  };
}

export function mapPixelToData(
  axis: AxisSystem,
  px: number,
  py: number,
): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { model } = solveMapModel(axis);
  if (!model) return null;

  const x = px * model.scalePerPx;
  const y =
    model.originLocation === 'bottom-left'
      ? (model.imageHeightPx - py) * model.scalePerPx
      : py * model.scalePerPx;
  const fmtCfg = { type: 'linear' as const, label: '' };
  const unitSuffix = model.unit ? ` ${model.unit}` : '';

  return {
    x,
    y,
    formatted: `${formatAxisValue(x, fmtCfg)}, ${formatAxisValue(y, fmtCfg)}${unitSuffix}`,
  };
}

export function mapDataToPixel(
  axis: AxisSystem,
  x: number,
  y: number,
): PixelPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { model } = solveMapModel(axis);
  if (!model) return null;

  const px = x / model.scalePerPx;
  const py =
    model.originLocation === 'bottom-left'
      ? model.imageHeightPx - y / model.scalePerPx
      : y / model.scalePerPx;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;

  return { px, py };
}

export function mapPixelToDataDistance(axis: AxisSystem, dPx: number): number | null {
  const { model } = solveMapModel(axis);
  if (!model || !Number.isFinite(dPx)) return null;
  return dPx * model.scalePerPx;
}

export function mapPixelToDataArea(axis: AxisSystem, areaPx: number): number | null {
  const { model } = solveMapModel(axis);
  if (!model || !Number.isFinite(areaPx)) return null;
  return Math.abs(areaPx) * model.scalePerPx * model.scalePerPx;
}

export function getMapAxisBounds(axis: AxisSystem): CalibrationBounds | null {
  const { model } = solveMapModel(axis);
  if (!model) return null;
  const spanY =
    model.imageHeightPx > 0 ? model.imageHeightPx * model.scalePerPx : model.scaleLength;
  return {
    xMin: 0,
    xMax: model.scaleLength,
    yMin: 0,
    yMax: spanY,
  };
}

/* ============================================================================
 * 2. Image Axes (`image`)
 * ============================================================================ */

export function imagePixelToData(px: number, py: number): CalibratedCoordinate | null {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  return {
    x: px,
    y: py,
    formatted: `${px.toFixed(2)} px, ${py.toFixed(2)} px`,
  };
}

export function imageDataToPixel(x: number, y: number): PixelPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { px: x, py: y };
}

export function getImageAxisBounds(axis: AxisSystem): CalibrationBounds {
  const h = axis.imageHeightPx && axis.imageHeightPx > 0 ? axis.imageHeightPx : 1000;
  return { xMin: 0, xMax: h, yMin: 0, yMax: h };
}

/* ============================================================================
 * 3. Geometric Measurements (Distance, Polyline, Angle, Unsigned Area, Circle)
 * ============================================================================ */

/**
 * Strictly non-negative (unsigned) Shoelace polygon area.
 * Fixes Automeris / WPD v5.5.1's signed negative area bug for CCW polygons!
 */
export function computeUnsignedShoelaceArea(pts: Array<{ x: number; y: number }>): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function computeCircleGeometry(vertices: PixelPoint[]): {
  center: PixelPoint;
  radiusPx: number;
  areaPx: number;
  circumferencePx: number;
} | null {
  if (vertices.length < 2) return null;
  if (vertices.length === 2) {
    const c = vertices[0]!;
    const e = vertices[1]!;
    const radiusPx = Math.hypot(e.px - c.px, e.py - c.py);
    return {
      center: c,
      radiusPx,
      areaPx: Math.PI * radiusPx * radiusPx,
      circumferencePx: 2 * Math.PI * radiusPx,
    };
  }
  const fit = getCircleFrom3Pts(vertices[0]!, vertices[1]!, vertices[2]!);
  if (!fit) {
    // Fallback to center-edge if collinear
    const c = vertices[0]!;
    const e = vertices[1]!;
    const radiusPx = Math.hypot(e.px - c.px, e.py - c.py);
    return {
      center: c,
      radiusPx,
      areaPx: Math.PI * radiusPx * radiusPx,
      circumferencePx: 2 * Math.PI * radiusPx,
    };
  }
  return {
    center: { px: fit.cx, py: fit.cy },
    radiusPx: fit.radius,
    areaPx: Math.PI * fit.radius * fit.radius,
    circumferencePx: 2 * Math.PI * fit.radius,
  };
}

function mapVertexToCartesian(
  axis: AxisSystem,
  p: PixelPoint,
  allAxes?: AxisSystem[],
): { x: number; y: number } | null {
  switch (axis.plotType) {
    case 'xy':
    case 'heatmap': {
      const c = xyPixelToData(axis, p.px, p.py, allAxes);
      if (c) return { x: c.x, y: c.y };
      if (axis.plotType === 'heatmap') {
        const mc = mapPixelToData(axis, p.px, p.py);
        if (mc) return { x: mc.x, y: mc.y };
        return { x: p.px, y: p.py };
      }
      return null;
    }
    case 'map': {
      const c = mapPixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'image':
      return { x: p.px, y: p.py };
    case 'polar': {
      const c = polarPixelToData(axis, p.px, p.py);
      const { model } = solvePolarModel(axis);
      if (!c || !model) return null;
      const rad = model.angleUnit === 'deg' ? (c.y * Math.PI) / 180 : c.y;
      return { x: c.x * Math.cos(rad), y: c.x * Math.sin(rad) };
    }
    case 'bar': {
      const c = barPixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'ternary': {
      const c = ternaryPixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'pie': {
      const c = piePixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'radar': {
      const c = radarPixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'circular-chart': {
      const c = circularChartPixelToData(axis, p.px, p.py);
      return c ? { x: c.x, y: c.y } : null;
    }
  }
}

function inferDefaultUnit(
  kind: MeasurementItem['kind'],
  axis: AxisSystem,
  providedUnit: string,
): string {
  if (providedUnit && providedUnit.trim().length > 0) return providedUnit;
  if (kind === 'angle') return 'deg';

  const baseUnit =
    axis.plotType === 'map'
      ? axis.mapUnit ?? 'units'
      : axis.plotType === 'image'
        ? 'px'
        : axis.xScale.unit ?? '';

  if (kind === 'area' || kind === 'circle') {
    return baseUnit ? `${baseUnit}^2` : 'px^2';
  }
  return baseUnit || 'px';
}

/**
 * Compute geometric measurement (distance, polyline, angle, unsigned area, circle)
 * in both pixel space and calibrated physical space.
 */
export function computeMeasurement(
  item: Omit<
    MeasurementItem,
    'pixelValue' | 'calibratedValue' | 'perimeterPx' | 'calibratedPerimeter'
  >,
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): MeasurementItem {
  const verts = item.vertices;
  const unit = inferDefaultUnit(item.kind, axis, item.unit);

  switch (item.kind) {
    case 'distance': {
      if (verts.length < 2) {
        return { ...item, unit, pixelValue: 0 };
      }
      const p0 = verts[0]!;
      const p1 = verts[1]!;
      const pixelValue = Math.hypot(p1.px - p0.px, p1.py - p0.py);

      let calibratedValue: number | undefined;
      if (axis.plotType === 'map') {
        calibratedValue = mapPixelToDataDistance(axis, pixelValue) ?? undefined;
      } else if (axis.plotType === 'image') {
        calibratedValue = pixelValue;
      } else if (axis.plotType === 'bar') {
        const { model } = solveBarModel(axis);
        const c0 = barPixelToData(axis, p0.px, p0.py);
        const c1 = barPixelToData(axis, p1.px, p1.py);
        if (model && c0 && c1) {
          calibratedValue =
            model.orientation === 'vertical'
              ? Math.abs(c1.y - c0.y)
              : Math.abs(c1.x - c0.x);
        }
      } else {
        const c0 = mapVertexToCartesian(axis, p0, allAxes);
        const c1 = mapVertexToCartesian(axis, p1, allAxes);
        if (c0 && c1) {
          calibratedValue = Math.hypot(c1.x - c0.x, c1.y - c0.y);
        }
      }

      return { ...item, unit, pixelValue, calibratedValue };
    }

    case 'polyline': {
      if (verts.length < 2) {
        return { ...item, unit, pixelValue: 0 };
      }
      let pixelValue = 0;
      for (let i = 0; i < verts.length - 1; i++) {
        const a = verts[i]!;
        const b = verts[i + 1]!;
        pixelValue += Math.hypot(b.px - a.px, b.py - a.py);
      }

      let calibratedValue: number | undefined;
      if (axis.plotType === 'map') {
        calibratedValue = mapPixelToDataDistance(axis, pixelValue) ?? undefined;
      } else if (axis.plotType === 'image') {
        calibratedValue = pixelValue;
      } else {
        const mapped = verts.map((v) => mapVertexToCartesian(axis, v, allAxes));
        if (mapped.every((m) => m !== null)) {
          let sum = 0;
          for (let i = 0; i < mapped.length - 1; i++) {
            const a = mapped[i]!;
            const b = mapped[i + 1]!;
            sum += Math.hypot(b.x - a.x, b.y - a.y);
          }
          calibratedValue = sum;
        }
      }

      return { ...item, unit, pixelValue, calibratedValue };
    }

    case 'angle': {
      if (verts.length < 3) {
        return { ...item, unit, pixelValue: 0 };
      }
      const p0 = verts[0]!;
      const p1 = verts[1]!;
      const p2 = verts[2]!;

      const angleBetween = (
        ax: number,
        ay: number,
        bx: number,
        by: number,
      ): number => {
        const la = Math.hypot(ax, ay);
        const lb = Math.hypot(bx, by);
        if (la < 1e-12 || lb < 1e-12) return 0;
        const cosA = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
        return (Math.acos(cosA) * 180) / Math.PI;
      };

      const pixelValue = angleBetween(
        p0.px - p1.px,
        p0.py - p1.py,
        p2.px - p1.px,
        p2.py - p1.py,
      );

      let calibratedValue: number | undefined;
      if (axis.plotType === 'map' || axis.plotType === 'image') {
        calibratedValue = pixelValue;
      } else {
        const c0 = mapVertexToCartesian(axis, p0, allAxes);
        const c1 = mapVertexToCartesian(axis, p1, allAxes);
        const c2 = mapVertexToCartesian(axis, p2, allAxes);
        if (c0 && c1 && c2) {
          calibratedValue = angleBetween(
            c0.x - c1.x,
            c0.y - c1.y,
            c2.x - c1.x,
            c2.y - c1.y,
          );
        }
      }

      return { ...item, unit, pixelValue, calibratedValue };
    }

    case 'area': {
      if (verts.length < 3) {
        return { ...item, unit, pixelValue: 0, perimeterPx: 0 };
      }
      const pixelValue = computeUnsignedShoelaceArea(
        verts.map((v) => ({ x: v.px, y: v.py })),
      );
      let perimeterPx = 0;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i]!;
        const b = verts[(i + 1) % verts.length]!;
        perimeterPx += Math.hypot(b.px - a.px, b.py - a.py);
      }

      let calibratedValue: number | undefined;
      let calibratedPerimeter: number | undefined;

      if (axis.plotType === 'map') {
        calibratedValue = mapPixelToDataArea(axis, pixelValue) ?? undefined;
        calibratedPerimeter = mapPixelToDataDistance(axis, perimeterPx) ?? undefined;
      } else if (axis.plotType === 'image') {
        calibratedValue = pixelValue;
        calibratedPerimeter = perimeterPx;
      } else {
        const mapped = verts.map((v) => mapVertexToCartesian(axis, v, allAxes));
        if (mapped.every((m) => m !== null)) {
          const valid = mapped as Array<{ x: number; y: number }>;
          calibratedValue = computeUnsignedShoelaceArea(valid);
          let perim = 0;
          for (let i = 0; i < valid.length; i++) {
            const a = valid[i]!;
            const b = valid[(i + 1) % valid.length]!;
            perim += Math.hypot(b.x - a.x, b.y - a.y);
          }
          calibratedPerimeter = perim;
        }
      }

      return {
        ...item,
        unit,
        pixelValue,
        calibratedValue,
        perimeterPx,
        calibratedPerimeter,
      };
    }

    case 'circle': {
      const geom = computeCircleGeometry(verts);
      if (!geom) {
        return { ...item, unit, pixelValue: 0, perimeterPx: 0 };
      }
      const pixelValue = geom.areaPx;
      const perimeterPx = geom.circumferencePx;

      let calibratedValue: number | undefined;
      let calibratedPerimeter: number | undefined;

      if (axis.plotType === 'map') {
        calibratedValue = mapPixelToDataArea(axis, pixelValue) ?? undefined;
        calibratedPerimeter = mapPixelToDataDistance(axis, perimeterPx) ?? undefined;
      } else if (axis.plotType === 'image') {
        calibratedValue = pixelValue;
        calibratedPerimeter = perimeterPx;
      } else if (geom.radiusPx > 0) {
        // Sample 4 cardinal circle boundary points to support both isotropic and anisotropic calibrated spaces
        const r = geom.radiusPx;
        const c = geom.center;
        const pRight = mapVertexToCartesian(axis, { px: c.px + r, py: c.py }, allAxes);
        const pLeft = mapVertexToCartesian(axis, { px: c.px - r, py: c.py }, allAxes);
        const pDown = mapVertexToCartesian(axis, { px: c.px, py: c.py + r }, allAxes);
        const pUp = mapVertexToCartesian(axis, { px: c.px, py: c.py - r }, allAxes);
        if (pRight && pLeft && pDown && pUp) {
          const rx = Math.hypot(pRight.x - pLeft.x, pRight.y - pLeft.y) * 0.5;
          const ry = Math.hypot(pDown.x - pUp.x, pDown.y - pUp.y) * 0.5;
          calibratedValue = Math.PI * rx * ry;
          // Ramanujan's accurate ellipse perimeter approximation (exact for circles rx == ry)
          const sum = rx + ry;
          calibratedPerimeter =
            sum > 0
              ? Math.PI * (3 * sum - Math.sqrt(Math.max(0, (3 * rx + ry) * (rx + 3 * ry))))
              : 0;
        }
      }

      return {
        ...item,
        unit,
        pixelValue,
        calibratedValue,
        perimeterPx,
        calibratedPerimeter,
      };
    }
  }
}
