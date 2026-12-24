import { BookOpen, History, Layers, X } from 'lucide-react';
import { useMemo } from 'react';
import { generateSampleImage, type SampleId } from '../../samples/index.ts';
import { useStudioStore } from '../../store/studioStore.ts';
import { FileDropZone } from '../common/index.ts';

interface FeaturedSpecimen {
  id: SampleId;
  title: string;
  caption: string;
}

const FEATURED_SPECIMENS: FeaturedSpecimen[] = [
  {
    id: 'xy-multicurve',
    title: 'Crossing XY Curves',
    caption: 'Linear XY spectra',
  },
  {
    id: 'skewed-photo',
    title: 'Keystoned Scan',
    caption: '8-DOF homography',
  },
  {
    id: 'heatmap-spectroscopy',
    title: '2D Spectroscopy Map',
    caption: 'Viridis colorbar LUT',
  },
  {
    id: 'loglog-errorbars',
    title: 'Log-Log Error Bars',
    caption: 'Asymmetric whiskers',
  },
];

export function WelcomeStage() {
  const loadImage = useStudioStore((s) => s.loadImage);
  const loadProject = useStudioStore((s) => s.loadProject);
  const loadSample = useStudioStore((s) => s.loadSample);
  const openPdfWithFile = useStudioStore((s) => s.openPdfWithFile);
  const openModal = useStudioStore((s) => s.openModal);
  const hasSavedSession = useStudioStore((s) => s.hasSavedSession);
  const savedSessionTitle = useStudioStore((s) => s.savedSessionTitle);
  const restoreSavedSession = useStudioStore((s) => s.restoreSavedSession);
  const dismissSavedSession = useStudioStore((s) => s.dismissSavedSession);
  const setQuickGuideOpen = useStudioStore((s) => s.setQuickGuideOpen);

  const cards = useMemo(
    () =>
      FEATURED_SPECIMENS.map((spec) => {
        const generated = generateSampleImage(spec.id);
        return {
          ...spec,
          dataUrl: generated.dataUrl,
        };
      }),
    [],
  );

  return (
    <section
      aria-label="Open a scientific figure"
      className="studio-welcome-layer studio-scroll"
    >
      <div className="studio-welcome-card flex flex-col gap-6">
        {/* Saved Session Recovery Pill */}
        {hasSavedSession && (
          <div
            role="region"
            aria-label="Restore previous session"
            className="studio-welcome-session glass-pill mx-auto"
          >
            <History
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <span className="truncate text-[12px] text-[var(--ink-secondary)]">
              Continue where you left off:{' '}
              <strong className="font-semibold text-[var(--ink-primary)]">
                {savedSessionTitle || 'Untitled digitization'}
              </strong>
            </span>
            <button
              type="button"
              onClick={() => void restoreSavedSession()}
              className="rams-btn-primary rams-btn-sm rounded-[var(--radius-pill)] px-3"
            >
              Restore
            </button>
            <button
              type="button"
              onClick={dismissSavedSession}
              aria-label="Dismiss saved session"
              className="rams-icon-btn h-6 w-6 rounded-[var(--radius-pill)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Clean Apple / Dieter Rams typographic header */}
        <div className="mx-auto max-w-xl text-center">
          <h1 className="text-hero m-0 text-[var(--ink-primary)]">
            Digitize any scientific figure
          </h1>
          <p className="text-body mt-2.5 text-[var(--ink-secondary)]">
            Drop a plot image, paste from clipboard, or open a calibrated specimen to extract publication-ready coordinates locally in your browser.
          </p>
        </div>

        {/* Elevated Spatial Drop Zone */}
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
          <FileDropZone
            onImageLoaded={(payload) => loadImage(payload)}
            onPdfSelected={(file) => openPdfWithFile(file)}
            onProjectLoaded={(project) => {
              void loadProject(project);
            }}
            className="shadow-[var(--shadow-plate)]"
          />

          {/* Concise 3-step human workflow strip + centered 30-second guide trigger */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="studio-welcome-steps">
              <span className="studio-welcome-step-item">
                <span className="studio-welcome-step-num" aria-hidden="true">
                  1
                </span>
                <span>Drop or paste figure</span>
              </span>
              <span className="studio-welcome-step-sep" aria-hidden="true" />
              <span className="studio-welcome-step-item">
                <span className="studio-welcome-step-num" aria-hidden="true">
                  2
                </span>
                <span>Confirm 4 axis values</span>
              </span>
              <span className="studio-welcome-step-sep" aria-hidden="true" />
              <span className="studio-welcome-step-item">
                <span className="studio-welcome-step-num" aria-hidden="true">
                  3
                </span>
                <span>Click curve, then export or fit</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setQuickGuideOpen(true)}
              className="rams-btn-ghost rams-btn-sm h-7 rounded-[var(--radius-pill)] px-2.5 text-[12px] text-[var(--accent)] hover:text-[var(--accent-hover)]"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>30-second guide</span>
            </button>
          </div>
        </div>

        {/* 4 Rendered Visual Specimen Cards */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
              Try a calibrated specimen
            </span>
            <button
              type="button"
              onClick={() => openModal('samples')}
              className="rams-btn-ghost rams-btn-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>View all 8 specimens</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {cards.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => loadSample(card.id)}
                className="studio-specimen-card group"
              >
                <div className="studio-specimen-thumb-wrap">
                  <img
                    src={card.dataUrl}
                    alt={card.title}
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="flex flex-col gap-0.5 px-3 py-2.5">
                  <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent)]">
                    {card.title}
                  </span>
                  <span className="truncate text-[11px] text-[var(--ink-tertiary)]">
                    {card.caption}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Quiet shortcut whisper */}
        <div className="flex flex-wrap items-center justify-center gap-4 text-[12px] text-[var(--ink-tertiary)]">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rams-kbd">Ctrl V</kbd>
            <span>Paste image</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rams-kbd">Ctrl K</kbd>
            <span>Command palette</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rams-kbd">?</kbd>
            <span>Shortcuts</span>
          </span>
        </div>
      </div>
    </section>
  );
}
