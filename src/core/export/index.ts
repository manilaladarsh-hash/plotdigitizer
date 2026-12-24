import type { ExportModuleContract } from '../../types/contracts.ts';
import {
  generateLatexPgfplots,
  generateMatlabScript,
  generateOriginAscii,
  generatePythonMatplotlib,
  generateRScript,
} from './codeGen.ts';
import { exportCsv, exportHeatmapCsv, exportTsv } from './csv.ts';
import { exportMatBinary } from './mat.ts';
import {
  deserializeProjectJson,
  exportWpdJson,
  importWpdJson,
  serializeProjectJson,
} from './projectInterop.ts';
import { exportWpdTarArchive, importWpdTarArchive } from './wpdTar.ts';
import { exportXlsx } from './xlsx.ts';

export {
  exportCsv,
  exportTsv,
  exportHeatmapCsv,
  exportXlsx,
  exportMatBinary,
  generatePythonMatplotlib,
  generateMatlabScript,
  generateRScript,
  generateLatexPgfplots,
  generateOriginAscii,
  serializeProjectJson,
  deserializeProjectJson,
  exportWpdJson,
  importWpdJson,
  exportWpdTarArchive,
  importWpdTarArchive,
};

export const exportModule: ExportModuleContract = {
  exportCsv,
  exportTsv,
  exportHeatmapCsv,
  exportXlsx,
  exportMatBinary,
  generatePythonMatplotlib,
  generateMatlabScript,
  generateRScript,
  generateLatexPgfplots,
  generateOriginAscii,
  serializeProjectJson,
  deserializeProjectJson,
  exportWpdJson,
  importWpdJson,
  exportWpdTarArchive,
  importWpdTarArchive,
};
