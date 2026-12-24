import type { AnalysisModuleContract } from '../../types/contracts.ts';
import { differentiateDataset, integrateDataset } from './calculus.ts';
import { findBestCurveFit, fitCurve } from './curveFit.ts';
import { interpolateCurve } from './interpolation.ts';
import { computeDatasetStats } from './stats.ts';

export {
  computeDatasetStats,
  fitCurve,
  findBestCurveFit,
  integrateDataset,
  differentiateDataset,
  interpolateCurve,
};

export const analysisModule: AnalysisModuleContract = {
  computeDatasetStats,
  fitCurve,
  integrateDataset,
  differentiateDataset,
  interpolateCurve,
};
