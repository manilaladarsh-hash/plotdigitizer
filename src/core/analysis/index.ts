import type { AnalysisModuleContract } from '../../types/contracts.ts';
import { differentiateDataset, integrateDataset } from './calculus.ts';
import { findBestCurveFit, fitCurve } from './curveFit.ts';
import { compileCustomFormula } from './formulaParser.ts';
import { interpolateCurve } from './interpolation.ts';
import {
  combineTwoSeries,
  detectOutliersMad,
  evaluateAtX,
  findPeaks,
  parseTabularCsvText,
  resampleSeries,
  smoothSeriesSavitzkyGolay,
  transformSeriesSingle,
} from './seriesTools.ts';
import { computeDatasetStats } from './stats.ts';

export type {
  CleanXYPoint,
  ParsedCsvRow,
  ParsedCsvSeries,
  PeakInfo,
  SingleSeriesTransformOp,
  TwoSeriesCombineOp,
} from './seriesTools.ts';
export type { CompiledFormula } from './formulaParser.ts';

export {
  computeDatasetStats,
  fitCurve,
  findBestCurveFit,
  compileCustomFormula,
  integrateDataset,
  differentiateDataset,
  interpolateCurve,
  findPeaks,
  resampleSeries,
  smoothSeriesSavitzkyGolay,
  detectOutliersMad,
  evaluateAtX,
  transformSeriesSingle,
  combineTwoSeries,
  parseTabularCsvText,
};

export const analysisModule: AnalysisModuleContract = {
  computeDatasetStats,
  fitCurve,
  integrateDataset,
  differentiateDataset,
  interpolateCurve,
};
