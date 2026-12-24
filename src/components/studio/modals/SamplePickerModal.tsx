import { X } from 'lucide-react';
import { useId, useMemo } from 'react';
import { generateSampleImage, SAMPLE_CATALOG } from '../../../samples/index.ts';
import { getPlotTypeMeta } from '../../../store/constants.ts';
import { useStudioStore } from '../../../store/studioStore.ts';

export function SamplePickerModal() {
  const loadSample = useStudioStore((s) => s.loadSample);
  const closeModal = useStudioStore((s) => s.closeModal);
  const uid = useId();

  const samplesWithPreview = useMemo(
    () =>
      SAMPLE_CATALOG.map((def) => {
        const gen = generateSampleImage(def.id);
        return {
          def,
          dataUrl: gen.dataUrl,
          plotLabel: getPlotTypeMeta(def.plotType).label,
        };
      }),
    [],
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      className="fixed inset-0 z-[50] flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-[6px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        className="glass-island-strong flex max-h-[86dvh] w-full max-w-4xl flex-col overflow-hidden rounded-[16px] shadow-[var(--shadow-popover)]"
        style={{ animation: 'rams-popover-in 180ms var(--ease-spatial) both' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
          <div>
            <h2
              id={`${uid}-title`}
              className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]"
            >
              Calibrated reference specimens
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-secondary)]">
              Procedurally generated scientific figures with exact calibration pins and analytical ground truth.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close sample picker"
            className="rams-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Clean 2x4 Grid of Elevated Specimen Plates */}
        <div className="studio-scroll grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto bg-[var(--bg-canvas)]/55 p-5 sm:grid-cols-2 lg:grid-cols-4">
          {samplesWithPreview.map(({ def, dataUrl, plotLabel }) => (
            <button
              key={def.id}
              type="button"
              onClick={() => {
                loadSample(def.id);
                closeModal();
              }}
              className="group flex flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-plate)] text-left shadow-[var(--shadow-plate)] transition-interactive hover:-translate-y-0.5 hover:border-[var(--border-strong)]"
            >
              <div className="aspect-[4/3] w-full overflow-hidden border-b border-[var(--border-hairline)] bg-[var(--bg-plate)] p-2">
                <img
                  src={dataUrl}
                  alt={def.title}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="flex flex-1 flex-col gap-1.5 p-3">
                <div className="text-[12.5px] leading-snug font-semibold text-[var(--ink-primary)] transition-surface group-hover:text-[var(--accent)]">
                  {def.title}
                </div>
                <span className="rams-badge w-fit text-[10.5px]">{plotLabel}</span>
                <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--ink-secondary)]">
                  {def.summary}
                </p>
              </div>
            </button>
          ))}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 justify-end border-t border-[var(--border-hairline)] px-6 py-3.5">
          <button
            type="button"
            onClick={closeModal}
            className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
