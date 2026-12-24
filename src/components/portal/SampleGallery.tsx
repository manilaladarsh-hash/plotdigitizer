import { useEffect, useState } from 'react';
import type { PlotType } from '../../types/domain.ts';
import type { SampleId, SamplePlotDefinition } from '../../types/contracts.ts';
import { SAMPLE_CATALOG, generateSampleImage } from '../../samples/index.ts';

export interface SampleGalleryProps {
  onSelectSample: (sampleId: SampleId) => void;
}

const PLOT_TYPE_LABELS: Record<PlotType, string> = {
  xy: '2D X-Y axes',
  bar: 'Bar chart',
  polar: 'Polar coordinates',
  ternary: 'Ternary simplex',
  map: 'Scale-bar map',
  image: 'Image metrology',
  pie: 'Pie and donut',
  radar: 'Radar polygon',
  'circular-chart': 'Circular recorder',
  heatmap: '2D heatmap',
};

export function SampleGallery({ onSelectSample }: SampleGalleryProps) {
  const [thumbnails, setThumbnails] = useState<Partial<Record<SampleId, string>>>({});

  useEffect(() => {
    let active = true;
    const generated: Partial<Record<SampleId, string>> = {};
    const catalog: SamplePlotDefinition[] = SAMPLE_CATALOG;
    for (const def of catalog) {
      try {
        const result = generateSampleImage(def.id);
        generated[def.id] = result.dataUrl;
      } catch {
        // Resilient fallback if canvas is unavailable in a headless test environment
      }
    }
    if (active) {
      setThumbnails(generated);
    }
    return () => {
      active = false;
    };
  }, []);

  return (
    <section id="samples" className="portal-section portal-section-surface">
      <div className="portal-container">
        <div className="portal-section-head">
          <h2 className="portal-section-heading">
            Calibrated archival specimen plates
          </h2>
          <p className="portal-section-intro">
            Each specimen is synthesized locally from analytical ground-truth equations and exact reference pins. Select any plate to open the workbench ready for extraction and verification.
          </p>
        </div>

        <div className="portal-sample-grid">
          {(SAMPLE_CATALOG as SamplePlotDefinition[]).map((sample: SamplePlotDefinition) => {
            const thumb = thumbnails[sample.id];
            const seriesCount = sample.groundTruthSeries.length;
            const seriesLabel =
              seriesCount === 1 ? '1 reference series' : `${seriesCount} reference series`;
            const metaText = `${PLOT_TYPE_LABELS[sample.plotType]}, ${seriesLabel}`;

            return (
              <button
                key={sample.id}
                type="button"
                className="portal-sample-tile"
                onClick={() => onSelectSample(sample.id)}
                aria-label={`Open ${sample.title} sample in workbench`}
              >
                <div className="portal-sample-thumb-wrap">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={`Preview of ${sample.title}`}
                      className="portal-sample-thumb"
                      loading="lazy"
                    />
                  ) : (
                    <span className="portal-sample-meta tabular-nums">
                      {sample.width} x {sample.height} px
                    </span>
                  )}
                </div>
                <div className="portal-sample-body">
                  <h3 className="portal-sample-title">{sample.title}</h3>
                  <p className="portal-sample-summary">{sample.summary}</p>
                  <p className="portal-sample-meta tabular-nums">{metaText}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
