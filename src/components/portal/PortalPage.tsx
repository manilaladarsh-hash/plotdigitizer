import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { LoadedImagePayload, SampleId } from '../../types/contracts.ts';
import type { ProjectDocument } from '../../types/domain.ts';
import { BrandMark, FileDropZone, ThemeToggle } from '../common/index.ts';
import { OpticalComparatorHero } from './OpticalComparatorHero.tsx';
import { CapabilityShowcase } from './CapabilityShowcase.tsx';
import { ComparisonMatrix } from './ComparisonMatrix.tsx';
import { SampleGallery } from './SampleGallery.tsx';
import { DocumentationSection } from './DocumentationSection.tsx';
import { PortalPdfModal } from './PortalPdfModal.tsx';
import './portal.css';

export interface PortalPageProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onOpenStudio: () => void;
  onImageLoaded: (payload: LoadedImagePayload) => void;
  onProjectLoaded: (project: ProjectDocument) => void;
  onSelectSample: (sampleId: SampleId) => void;
}

export function PortalPage({
  theme,
  onToggleTheme,
  onOpenStudio,
  onImageLoaded,
  onProjectLoaded,
  onSelectSample,
}: PortalPageProps) {
  const [isScrolled, setIsScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pendingPdfFile, setPendingPdfFile] = useState<File | null>(null);

  useEffect(() => {
    const onScroll = () => {
      setIsScrolled(window.scrollY > 16);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const scrollToSection = (sectionId: string) => {
    setMobileMenuOpen(false);
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleOpenStudioFromNav = () => {
    setMobileMenuOpen(false);
    onOpenStudio();
  };

  const handlePdfCropped = (payload: LoadedImagePayload) => {
    setPendingPdfFile(null);
    onImageLoaded(payload);
  };

  const headerClass = [
    'portal-header',
    isScrolled ? 'portal-header-scrolled' : '',
    mobileMenuOpen ? 'portal-header-menu-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="portal-root">
      <header className={headerClass}>
        <div className="portal-container portal-header-inner">
          <BrandMark
            onClick={() => {
              setMobileMenuOpen(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />

          <nav className="portal-nav-desktop" aria-label="Primary navigation">
            <button
              type="button"
              className="portal-nav-link portal-nav-link-studio"
              onClick={handleOpenStudioFromNav}
            >
              Workbench
            </button>
            <a
              href="#capabilities"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('capabilities');
              }}
            >
              Verification
            </a>
            <a
              href="#samples"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('samples');
              }}
            >
              Specimens
            </a>
            <a
              href="#docs"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('docs');
              }}
            >
              Reference
            </a>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          </nav>

          <div className="portal-mobile-controls">
            <button
              type="button"
              className="portal-nav-link portal-nav-link-studio"
              onClick={handleOpenStudioFromNav}
            >
              Workbench
            </button>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button
              type="button"
              className="portal-menu-btn"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              title={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            >
              {mobileMenuOpen ? (
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <nav
          className={`portal-mobile-drawer${mobileMenuOpen ? ' portal-mobile-drawer-open' : ''}`}
          aria-label="Mobile navigation"
        >
          <button
            type="button"
            className="portal-mobile-link"
            onClick={handleOpenStudioFromNav}
          >
            Workbench
          </button>
          <a
            href="#capabilities"
            className="portal-mobile-link"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('capabilities');
            }}
          >
            Verification
          </a>
          <a
            href="#samples"
            className="portal-mobile-link"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('samples');
            }}
          >
            Specimens
          </a>
          <a
            href="#docs"
            className="portal-mobile-link"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('docs');
            }}
          >
            Reference
          </a>
        </nav>
      </header>

      <main>
        <section className="portal-hero">
          <div className="portal-container portal-hero-grid">
            <div className="portal-hero-editorial">
              <h1 className="portal-hero-title">
                Digitize scientific figures with optical precision.
              </h1>
              <p className="portal-hero-lead">
                Deskew photographed plots, trace crossing curves in perceptual color space, sample 2D spectroscopy maps, and verify nonlinear fits locally in your browser.
              </p>

              <div className="portal-hero-cta-row">
                <button
                  type="button"
                  className="pd-btn-primary portal-hero-primary-btn"
                  onClick={onOpenStudio}
                >
                  Open workbench
                </button>
                <span className="portal-hero-paste-cue">
                  or paste a figure with <kbd className="pd-kbd">Ctrl+V</kbd>
                </span>
              </div>

              <div className="portal-hero-drop-wrap">
                <FileDropZone
                  variant="strip"
                  className="portal-hero-dropzone"
                  label="Drop a figure or browse local files"
                  onImageLoaded={onImageLoaded}
                  onPdfSelected={(file) => setPendingPdfFile(file)}
                  onProjectLoaded={onProjectLoaded}
                />
              </div>
            </div>

            <div className="portal-hero-stage">
              <OpticalComparatorHero
                onSelectSample={onSelectSample}
                onImageLoaded={onImageLoaded}
                onPdfSelected={(file) => setPendingPdfFile(file)}
                onProjectLoaded={onProjectLoaded}
              />
            </div>
          </div>
        </section>

        <CapabilityShowcase />
        <ComparisonMatrix />
        <SampleGallery onSelectSample={onSelectSample} />
        <DocumentationSection />
      </main>

      <footer className="portal-footer">
        <div className="portal-container portal-footer-inner">
          <div className="portal-footer-left">
            <BrandMark
              compact
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            />
            <p className="portal-footer-note">
              Local-first optical metrology. Every calculation runs in your browser with zero uploads and zero telemetry.
            </p>
          </div>

          <div className="portal-footer-links">
            <button
              type="button"
              className="portal-nav-link portal-nav-link-studio"
              onClick={onOpenStudio}
            >
              Workbench
            </button>
            <a
              href="#capabilities"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('capabilities');
              }}
            >
              Verification
            </a>
            <a
              href="#samples"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('samples');
              }}
            >
              Specimens
            </a>
            <a
              href="#docs"
              className="portal-nav-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('docs');
              }}
            >
              Reference
            </a>
          </div>
        </div>
      </footer>

      <PortalPdfModal
        file={pendingPdfFile}
        onClose={() => setPendingPdfFile(null)}
        onCropped={handlePdfCropped}
      />
    </div>
  );
}
