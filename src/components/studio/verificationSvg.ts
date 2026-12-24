import type {
  AxisSystem,
  CurveFitResult,
  Dataset,
  MarkerShape,
} from '../../types/domain.ts';

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (Math.abs(max - min) < 1e-12) return [min - 1, min, min + 1];
  const span = max - min;
  const rawStep = span / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step =
    norm <= 1.5 ? mag : norm <= 3 ? 2 * mag : norm <= 7 ? 5 * mag : 10 * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6 && ticks.length < 16; v += step) {
    ticks.push(Math.abs(v) < 1e-12 ? 0 : v);
  }
  return ticks.length >= 2 ? ticks : [min, max];
}

function formatTick(v: number): string {
  if (Math.abs(v) === 0) return '0';
  if (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-3) return v.toExponential(1);
  return Number(v.toPrecision(4)).toString();
}

function dashArrayFor(dash: Dataset['lineDash']): string {
  switch (dash) {
    case 'solid':
      return '';
    case 'dashed':
      return '6 3';
    case 'dash-dot':
      return '7 3 2 3';
    case 'dotted':
      return '2 2.5';
  }
}

export function svgMarkerMarkup(
  shape: MarkerShape,
  cx: number,
  cy: number,
  r: number,
  color: string,
  hollow = false,
): string {
  const fill = hollow ? 'none' : color;
  const x = cx.toFixed(1);
  const y = cy.toFixed(1);
  switch (shape) {
    case 'circle':
      return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`;
    case 'square':
      return `<rect x="${(cx - r).toFixed(1)}" y="${(cy - r).toFixed(1)}" width="${(r * 2).toFixed(1)}" height="${(r * 2).toFixed(1)}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`;
    case 'triangle':
      return `<polygon points="${x},${(cy - r * 1.15).toFixed(1)} ${(cx + r * 1.05).toFixed(1)},${(cy + r * 0.9).toFixed(1)} ${(cx - r * 1.05).toFixed(1)},${(cy + r * 0.9).toFixed(1)}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`;
    case 'triangle-down':
      return `<polygon points="${x},${(cy + r * 1.15).toFixed(1)} ${(cx + r * 1.05).toFixed(1)},${(cy - r * 0.9).toFixed(1)} ${(cx - r * 1.05).toFixed(1)},${(cy - r * 0.9).toFixed(1)}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`;
    case 'diamond':
      return `<polygon points="${x},${(cy - r * 1.2).toFixed(1)} ${(cx + r * 1.2).toFixed(1)},${y} ${x},${(cy + r * 1.2).toFixed(1)} ${(cx - r * 1.2).toFixed(1)},${y}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`;
    case 'cross':
      return `<path d="M${(cx - r).toFixed(1)},${(cy - r).toFixed(1)} L${(cx + r).toFixed(1)},${(cy + r).toFixed(1)} M${(cx + r).toFixed(1)},${(cy - r).toFixed(1)} L${(cx - r).toFixed(1)},${(cy + r).toFixed(1)}" stroke="${color}" stroke-width="1.5"/>`;
    case 'plus':
      return `<path d="M${(cx - r * 1.15).toFixed(1)},${y} L${(cx + r * 1.15).toFixed(1)},${y} M${x},${(cy - r * 1.15).toFixed(1)} L${x},${(cy + r * 1.15).toFixed(1)}" stroke="${color}" stroke-width="1.5"/>`;
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r * 1.25 : r * 0.55;
        const ang = (i * Math.PI) / 5 - Math.PI / 2;
        pts.push(
          `${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`,
        );
      }
      return `<polygon points="${pts.join(' ')}" fill="${fill}" stroke="${color}" stroke-width="1.2"/>`;
    }
  }
}

export function buildPublicationVerificationSvg(
  datasets: Dataset[],
  axis: AxisSystem,
  fit: CurveFitResult | null,
  options?: { width?: number; height?: number; title?: string },
): string {
  const width = options?.width ?? 640;
  const height = options?.height ?? 380;
  const padL = 64;
  const padR = 24;
  const padT = 32;
  const padB = 48;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const visible = datasets.filter((d) => d.visible);
  const allPts = visible.flatMap((d) =>
    d.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
  );

  let xMin = 0;
  let xMax = 10;
  let yMin = 0;
  let yMax = 10;

  if (allPts.length > 0) {
    xMin = Math.min(...allPts.map((p) => p.x - (p.xErrMinus ?? 0)));
    xMax = Math.max(...allPts.map((p) => p.x + (p.xErrPlus ?? 0)));
    yMin = Math.min(...allPts.map((p) => p.y - (p.yErrMinus ?? 0)));
    yMax = Math.max(...allPts.map((p) => p.y + (p.yErrPlus ?? 0)));
    if (fit) {
      for (const fp of fit.curvePoints) {
        if (Number.isFinite(fp.y)) {
          yMin = Math.min(yMin, fp.y);
          yMax = Math.max(yMax, fp.y);
        }
      }
    }
    const xPad = (xMax - xMin || 1) * 0.06;
    const yPad = (yMax - yMin || 1) * 0.08;
    xMin -= xPad;
    xMax += xPad;
    yMin -= yPad;
    yMax += yPad;
  }

  const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * plotW;
  const sy = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin || 1)) * plotH;

  const xTicks = niceTicks(xMin, xMax, 5);
  const yTicks = niceTicks(yMin, yMax, 5);

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'Inter', -apple-system, BlinkMacSystemFont, system-ui, sans-serif">`,
  );
  lines.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`);

  if (options?.title) {
    lines.push(
      `<text x="${padL}" y="20" font-size="13" font-weight="600" fill="#111214">${escapeXml(options.title)}</text>`,
    );
  }

  // Subtle hairline grid & outward publication ticks
  for (const xt of xTicks) {
    const px = sx(xt);
    lines.push(
      `<line x1="${px.toFixed(1)}" y1="${padT}" x2="${px.toFixed(1)}" y2="${padT + plotH}" stroke="#e5e7eb" stroke-width="0.75"/>`,
    );
    lines.push(
      `<line x1="${px.toFixed(1)}" y1="${padT + plotH}" x2="${px.toFixed(1)}" y2="${padT + plotH + 5}" stroke="#111214" stroke-width="1"/>`,
    );
    lines.push(
      `<text x="${px.toFixed(1)}" y="${padT + plotH + 18}" text-anchor="middle" font-size="11" fill="#5a606b">${escapeXml(formatTick(xt))}</text>`,
    );
  }
  for (const yt of yTicks) {
    const py = sy(yt);
    lines.push(
      `<line x1="${padL}" y1="${py.toFixed(1)}" x2="${padL + plotW}" y2="${py.toFixed(1)}" stroke="#e5e7eb" stroke-width="0.75"/>`,
    );
    lines.push(
      `<line x1="${padL - 5}" y1="${py.toFixed(1)}" x2="${padL}" y2="${py.toFixed(1)}" stroke="#111214" stroke-width="1"/>`,
    );
    lines.push(
      `<text x="${padL - 9}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" font-size="11" fill="#5a606b">${escapeXml(formatTick(yt))}</text>`,
    );
  }

  // Open top & right publication axes frame
  lines.push(
    `<path d="M${padL},${padT} L${padL},${padT + plotH} L${padL + plotW},${padT + plotH}" fill="none" stroke="#111214" stroke-width="1.25"/>`,
  );

  // Series curves, error bars, markers
  for (const ds of visible) {
    const inc = ds.points.filter(
      (p) => !p.excluded && Number.isFinite(p.x) && Number.isFinite(p.y),
    );
    if (inc.length > 1) {
      const pathD = inc
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`)
        .join(' ');
      const dash = dashArrayFor(ds.lineDash);
      lines.push(
        `<path d="${pathD}" fill="none" stroke="${ds.color}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ''} opacity="0.85"/>`,
      );
    }

    for (const pt of ds.points) {
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      const cx = sx(pt.x);
      const cy = sy(pt.y);
      if (pt.yErrPlus || pt.yErrMinus) {
        const yTop = sy(pt.y + (pt.yErrPlus ?? 0));
        const yBot = sy(pt.y - (pt.yErrMinus ?? 0));
        lines.push(
          `<path d="M${cx.toFixed(1)},${yTop.toFixed(1)} L${cx.toFixed(1)},${yBot.toFixed(1)} M${(cx - 3).toFixed(1)},${yTop.toFixed(1)} L${(cx + 3).toFixed(1)},${yTop.toFixed(1)} M${(cx - 3).toFixed(1)},${yBot.toFixed(1)} L${(cx + 3).toFixed(1)},${yBot.toFixed(1)}" stroke="${ds.color}" stroke-width="1.1"/>`,
        );
      }
      lines.push(
        svgMarkerMarkup(
          ds.markerShape,
          cx,
          cy,
          3.4,
          pt.excluded ? '#868d99' : ds.color,
          pt.excluded,
        ),
      );
    }
  }

  // Curve fit overlay in Braun Signal Orange
  if (fit && fit.curvePoints.length > 1) {
    const fitD = fit.curvePoints
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`)
      .join(' ');
    lines.push(
      `<path d="${fitD}" fill="none" stroke="#d93d1a" stroke-width="2"/>`,
    );
  }

  // Axis labels
  const xLabel = axis.xScale.unit
    ? `${axis.xScale.label} (${axis.xScale.unit})`
    : axis.xScale.label;
  const yLabel = axis.yScale.unit
    ? `${axis.yScale.label} (${axis.yScale.unit})`
    : axis.yScale.label;
  lines.push(
    `<text x="${(padL + plotW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="12" font-weight="500" fill="#111214">${escapeXml(xLabel)}</text>`,
  );
  lines.push(
    `<text x="16" y="${(padT + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="500" fill="#111214" transform="rotate(-90 16 ${(padT + plotH / 2).toFixed(1)})">${escapeXml(yLabel)}</text>`,
  );

  lines.push('</svg>');
  return lines.join('\n');
}
