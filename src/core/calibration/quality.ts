/**
 * Calibration diagnostics & quality telemetry evaluator across all 10 plot types.
 * Reports validity, orthogonality deviation, perspective keystone distortion,
 * RMS pixel & relative reprojection errors, condition number, and actionable warnings.
 */

import type { AxisSystem, CalibrationQuality } from '../../types/domain.ts';
import { computeXYRmsRelativeError, solveXYModel } from './xyTransform.ts';
import { solveBarModel } from './bar.ts';
import { solvePolarModel } from './polar.ts';
import { solveTernaryModel } from './ternary.ts';
import { solveMapModel } from './mapAndMeasure.ts';
import {
  solveCircularChartModel,
  solvePieModel,
  solveRadarModel,
} from './pieRadarCircular.ts';

export function evaluateCalibrationQuality(
  axis: AxisSystem,
  allAxes?: AxisSystem[],
): CalibrationQuality {
  switch (axis.plotType) {
    case 'xy': {
      const { model, warnings } = solveXYModel(axis, allAxes);
      if (!model) {
        return { isValid: false, warnings };
      }
      return {
        isValid: true,
        orthogonalityErrorDeg: model.orthogonalityErrorDeg,
        perspectiveKeystone: model.perspectiveKeystone,
        rmsPixelError: model.rmsPixelError,
        rmsRelativeError: computeXYRmsRelativeError(model),
        conditionNumber: model.conditionNumber,
        warnings: model.warnings,
      };
    }

    case 'heatmap': {
      const { model: xyModel, warnings: xyWarnings } = solveXYModel(axis, allAxes);
      const extraWarnings: string[] = [];
      if (axis.colorbar) {
        if (!axis.colorbar.isMonotonic) {
          extraWarnings.push(
            'Heatmap colorbar LUT is non-monotonic; color-to-value inversion may be ambiguous.',
          );
        }
        extraWarnings.push(...axis.colorbar.warnings);
      }

      if (xyModel) {
        return {
          isValid: true,
          orthogonalityErrorDeg: xyModel.orthogonalityErrorDeg,
          perspectiveKeystone: xyModel.perspectiveKeystone,
          rmsPixelError: xyModel.rmsPixelError,
          rmsRelativeError: computeXYRmsRelativeError(xyModel),
          conditionNumber: xyModel.conditionNumber,
          warnings: [...xyModel.warnings, ...extraWarnings],
        };
      }

      // Heatmap fallback: Map scale bar or Image pixel space
      if (axis.pins.some((p) => p.role === 'mapA') && axis.pins.some((p) => p.role === 'mapB')) {
        const { model: mapModel, warnings: mapWarnings } = solveMapModel(axis);
        return {
          isValid: mapModel !== null,
          rmsPixelError: mapModel ? 0 : undefined,
          warnings: [...mapWarnings, ...extraWarnings],
        };
      }

      if (axis.pins.length === 0) {
        return {
          isValid: true,
          rmsPixelError: 0,
          warnings: extraWarnings,
        };
      }

      return {
        isValid: false,
        warnings: [...xyWarnings, ...extraWarnings],
      };
    }

    case 'bar': {
      const { model, warnings } = solveBarModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        orthogonalityErrorDeg: model.orthogonalityErrorDeg,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }

    case 'polar': {
      const { model, warnings } = solvePolarModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }

    case 'ternary': {
      const { model, warnings } = solveTernaryModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        conditionNumber: model.conditionNumber,
        warnings: model.warnings,
      };
    }

    case 'map': {
      const { model, warnings } = solveMapModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }

    case 'image':
      return {
        isValid: true,
        rmsPixelError: 0,
        orthogonalityErrorDeg: 0,
        perspectiveKeystone: 0,
        conditionNumber: 1,
        warnings: [],
      };

    case 'pie': {
      const { model, warnings } = solvePieModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }

    case 'radar': {
      const { model, warnings } = solveRadarModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }

    case 'circular-chart': {
      const { model, warnings } = solveCircularChartModel(axis);
      if (!model) return { isValid: false, warnings };
      return {
        isValid: true,
        rmsPixelError: 0,
        warnings: model.warnings,
      };
    }
  }
}
