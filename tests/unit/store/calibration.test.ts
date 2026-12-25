import { beforeEach, describe, expect, it } from 'vitest';
import { getActiveAxis, getActiveDataset, useStudioStore } from '../../../src/store/studioStore.ts';
import type { AutoCalibrateResult } from '../../../src/types/worker.ts';

const pins = {
  x1: { px: 10, py: 120 }, x2: { px: 110, py: 120 },
  y1: { px: 10, py: 120 }, y2: { px: 10, py: 20 },
};
const fit = { scale: 'linear', v1: 0, v2: 10, confidence: 1, inlierCount: 2 } as const;
const panel: AutoCalibrateResult = {
  plotBox: {
    rect: { x: 10, y: 20, width: 100, height: 100 },
    confidence: 1,
    proposedPins: pins,
  },
  panels: [],
  xFit: { ...fit, p1: pins.x1, p2: pins.x2, ticks: [] },
  yFit: { ...fit, p1: pins.y1, p2: pins.y2, ticks: [] },
  summary: '',
};
const state = useStudioStore.getState;
const pixel = (px: number, py: number) => ({ px: expect.closeTo(px, 9), py: expect.closeTo(py, 9) });
const axis = () => getActiveAxis(state());
const dataset = () => getActiveDataset(state());

beforeEach(() => useStudioStore.setState(useStudioStore.getInitialState(), true));

describe('Calibration and data coordinates', () => {
  it('projects imported coordinates and uncertainties while keeping manual points fixed in pixels', () => {
    const rows = [{ x: 2, y: 3, yErrPlus: 1, xErrMinus: 1 }, { x: 7, y: 8 }];
    state().createDerivedSeries('CSV', rows, { origin: 'imported' });
    state().addManualPoint(60, 70);
    expect(state().applyOcrCalibration(panel)).toBe(true);
    expect(dataset().points).toMatchObject([
      {
        ...rows[0],
        ...pixel(30, 90),
        errPx: { yTopPy: expect.closeTo(80, 9), xLeftPx: expect.closeTo(20, 9) },
      },
      { ...rows[1], ...pixel(80, 40) },
      { x: 5, y: 5, px: 60, py: 70 },
    ]);

    state().updateCalibrationPinValues(axis().pins[1]!.id, { valX: 20 });
    state().updateCalibrationPinValues(axis().pins[3]!.id, { valY: 20 });
    expect(dataset().points).toMatchObject([
      {
        ...rows[0],
        ...pixel(20, 105),
        errPx: { yTopPy: expect.closeTo(100, 9), xLeftPx: expect.closeTo(15, 9) },
      },
      { ...rows[1], ...pixel(45, 80) },
      { x: 10, y: 10, px: 60, py: 70 },
    ]);
    state().clearCalibrationPins();
    expect(dataset().points[0]).toMatchObject(rows[0]!);
    expect(dataset().points[0]!.errPx).toBeUndefined();
  });

  it('recovers an imported point after a temporary log scale excludes it', () => {
    state().applyOcrCalibration(panel);
    const row = { x: -1, y: 4, xErrPlus: 0.25, yErrMinus: 2 };
    state().createDerivedSeries('CSV', [row], { origin: 'imported' });
    state().applyOcrCalibration({
      ...panel,
      xFit: { ...panel.xFit!, scale: 'log10', v1: 1, v2: 100 },
    });
    expect(dataset().points[0]).toMatchObject({ ...row, px: 0, py: 0 });
    expect(dataset().points[0]!.errPx).toBeUndefined();
    state().applyOcrCalibration(panel);
    expect(dataset().points[0]).toMatchObject({
      ...row,
      ...pixel(0, 80),
      errPx: { xRightPx: expect.closeTo(2.5, 9), yBottomPy: expect.closeTo(100, 9) },
    });
  });

  it.each(['xFit', 'yFit'] as const)('requires both missing values when a later panel lacks %s', (missing) => {
    state().setupAllDetectedPanels([panel, { ...panel, [missing]: null }]);
    const [first, second] = state().project.axisSystems;
    expect(first!.quality.isValid).toBe(true);
    expect(second!.quality.isValid).toBe(false);
    expect(state().toast?.text).toContain('1/2 verified');
    expect(state().activeInspectorTab).toBe('calibrate');
    expect(state().activeTool).toBe('calibrate');
    expect(axis().id).toBe(second!.id);
    const offset = missing === 'xFit' ? 0 : 2;
    const key = missing === 'xFit' ? 'valX' : 'valY';
    const [start, end] = axis().pins.slice(offset);
    expect(state().selectedPinId).toBe(start!.id);
    expect(start![key]).toBeUndefined();
    expect(end![key]).toBeUndefined();
    state().updateCalibrationPinValues(start!.id, { [key]: 0 });
    expect(axis().quality.isValid).toBe(false);
    state().updateCalibrationPinValues(end!.id, { [key]: 10 });
    expect(axis().quality.isValid).toBe(true);
  });

  it('retains frame geometry without inventing either scale', () => {
    state().setupAllDetectedPanels([{ ...panel, xFit: null, yFit: null }]);
    expect(axis().pins).toMatchObject(Object.values(pins));
    expect(axis().quality.isValid).toBe(false);
    expect(state().selectedPinId).toBe(axis().pins[0]!.id);
    expect(state().toast?.tone).not.toBe('verified');
  });

  it('opens extraction for complete panels and saves analysis on the source axes', () => {
    state().setupAllDetectedPanels([panel, { ...panel, xFit: { ...panel.xFit!, v2: 20 } }]);
    expect(state().activeInspectorTab).toBe('extract');
    expect(state().toast?.text).toContain('2/2 verified');
    const source = dataset().axisSystemId;
    const other = state().project.axisSystems[1]!.id;
    state().selectAxisSystem(other);
    state().createDerivedSeries('Derivative', [{ x: 4, y: 3 }]);
    expect(dataset().axisSystemId).toBe(source);
    expect(dataset().points[0]!.px).toBeCloseTo(50);
    state().createDerivedSeries('Overlay', [{ x: 4, y: 3 }], { origin: 'imported' });
    expect(dataset().axisSystemId).toBe(other);
    expect(dataset().points[0]!.px).toBeCloseTo(30);
  });
});
