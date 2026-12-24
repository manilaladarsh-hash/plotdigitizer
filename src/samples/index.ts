import type { SampleId, SamplePlotDefinition, SamplesModuleContract } from '../types/contracts.ts';
import { SAMPLE_CATALOG } from './catalog.ts';
import { generateSampleImage } from './renderer.ts';

export type { SampleId, SamplePlotDefinition };
export { SAMPLE_CATALOG, generateSampleImage };

export const samplesModule: SamplesModuleContract = {
  SAMPLE_CATALOG,
  generateSampleImage,
};
