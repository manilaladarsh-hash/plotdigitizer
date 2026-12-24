import { useCallback } from 'react';
import {
  deserializeProjectJson,
  importWpdJson,
  importWpdTarArchive,
} from '../core/export/index.ts';
import { loadImageFromFile } from '../core/io/index.ts';
import { useStudioStore } from '../store/studioStore.ts';

export function useFileIngestion() {
  const loadImage = useStudioStore((s) => s.loadImage);
  const loadProject = useStudioStore((s) => s.loadProject);
  const openPdfWithFile = useStudioStore((s) => s.openPdfWithFile);
  const showToast = useStudioStore((s) => s.showToast);

  return useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      try {
        if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
          openPdfWithFile(file);
          return;
        }

        if (lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const project = await importWpdTarArchive(bytes);
          await loadProject(project);
          return;
        }

        if (lower.endsWith('.json') || lower.endsWith('.pdproj.json')) {
          const text = await file.text();
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (parsed && parsed.app === 'PlotDigitizer') {
            const project = deserializeProjectJson(text);
            await loadProject(project);
            return;
          }
          if (parsed && Array.isArray(parsed.axesColl)) {
            const project = importWpdJson(parsed);
            await loadProject(project);
            return;
          }
          throw new Error('Unrecognized JSON project format.');
        }

        const payload = await loadImageFromFile(file);
        loadImage(payload);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `Could not open ${file.name}.`,
          'error',
        );
      }
    },
    [loadImage, loadProject, openPdfWithFile, showToast],
  );
}
