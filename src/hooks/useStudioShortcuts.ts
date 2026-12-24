import { useEffect, useRef } from 'react';
import { loadImageFromClipboard } from '../core/io/index.ts';
import { getActiveAxis, getActiveDataset, useStudioStore } from '../store/studioStore.ts';
import { useCVActions } from './useCVWorker.tsx';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

function zoomAroundViewportCenter(factor: number) {
  const state = useStudioStore.getState();
  if (!state.processedCanvas) return;
  const cx = typeof window !== 'undefined' ? window.innerWidth / 2 : 640;
  const cy = typeof window !== 'undefined' ? window.innerHeight / 2 : 400;
  const nextZoom = Math.max(0.2, Math.min(32, state.zoom * factor));
  const imgX = (cx - state.panX) / state.zoom;
  const imgY = (cy - state.panY) / state.zoom;
  state.setViewport(nextZoom, cx - imgX * nextZoom, cy - imgY * nextZoom);
}

export function useStudioShortcuts() {
  const { commitAndOptionallyDetectErrorBars } = useCVActions();
  const commitPreviewRef = useRef(commitAndOptionallyDetectErrorBars);
  commitPreviewRef.current = commitAndOptionallyDetectErrorBars;

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isEditableElement(e.target)) return;
      void loadImageFromClipboard(e).then((payload) => {
        if (payload) {
          useStudioStore.getState().loadImage(payload);
        }
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const state = useStudioStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const editable = isEditableElement(e.target);
      const lowerKey = e.key.toLowerCase();

      // Spotlight Command Palette (Ctrl+K / Cmd+K) works globally
      if (mod && lowerKey === 'k') {
        e.preventDefault();
        state.toggleCommandPalette();
        return;
      }

      // Ctrl+\ / Cmd+\ toggles floating right inspector
      if (mod && e.key === '\\') {
        e.preventDefault();
        state.toggleInspector();
        return;
      }

      // Escape closes overlays in priority order: palette -> modal -> pin popover -> trace/measure -> data sheet
      if (e.key === 'Escape') {
        if (state.commandPaletteOpen) {
          e.preventDefault();
          state.setCommandPaletteOpen(false);
          return;
        }
        if (state.activeModal !== null) {
          e.preventDefault();
          state.closeModal();
          return;
        }
        if (state.selectedPinId !== null) {
          e.preventDefault();
          state.setSelectedPinId(null);
          return;
        }
        if (state.guidedWaypoints.length > 0) {
          e.preventDefault();
          state.clearGuidedTrace();
          return;
        }
        if (state.activeMeasureVertices.length > 0) {
          e.preventDefault();
          state.cancelMeasurement();
          return;
        }
        if (state.dataSheetOpen) {
          e.preventDefault();
          state.setDataSheetOpen(false);
          return;
        }
        return;
      }

      // Unified Undo / Redo (except inside text inputs or command palette)
      if (mod && !editable && !state.commandPaletteOpen) {
        if (lowerKey === 'z' && !e.shiftKey) {
          e.preventDefault();
          state.undo();
          return;
        }
        if ((lowerKey === 'z' && e.shiftKey) || lowerKey === 'y') {
          e.preventDefault();
          state.redo();
          return;
        }
      }

      if (
        editable ||
        state.activeModal !== null ||
        state.commandPaletteOpen ||
        state.quickGuideOpen ||
        mod
      ) {
        return;
      }

      // Tab toggles on-demand Data & Fit slide-over sheet when a figure is active
      if (e.key === 'Tab' && !e.altKey && state.processedCanvas !== null) {
        e.preventDefault();
        state.toggleDataSheet();
        return;
      }

      // Precision arrow-key nudging for selected calibration pin or digitized point
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;

        if (state.selectedPinId) {
          const axis = getActiveAxis(state);
          const pin = axis.pins.find((p) => p.id === state.selectedPinId);
          if (pin) {
            e.preventDefault();
            state.moveCalibrationPin(pin.id, pin.px + dx, pin.py + dy, true);
            return;
          }
        }
        if (state.selectedPointId) {
          const ds = getActiveDataset(state);
          const pt = ds.points.find((p) => p.id === state.selectedPointId);
          if (pt) {
            e.preventDefault();
            state.moveDigitizedPoint(pt.id, pt.px + dx, pt.py + dy, true);
            return;
          }
        }
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedPointIds.length > 0) {
          return;
        }
        if (state.selectedPointId) {
          e.preventDefault();
          state.deleteDigitizedPoint(state.selectedPointId);
          return;
        }
        if (state.selectedPinId) {
          e.preventDefault();
          state.removeCalibrationPin(state.selectedPinId);
          return;
        }
        if (e.key === 'Backspace' && state.activeTool === 'manual-point') {
          e.preventDefault();
          state.undoLastPoint();
          return;
        }
      }

      if (e.key === 'Enter') {
        if (state.guidedPreviewPoints.length > 0) {
          e.preventDefault();
          state.commitGuidedTrace();
          return;
        }
        if (state.activeMeasureVertices.length >= 2) {
          e.preventDefault();
          state.finishMeasurement();
          return;
        }
        if (state.previewPoints.length > 0) {
          e.preventDefault();
          void commitPreviewRef.current();
          return;
        }
      }

      if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
        e.preventDefault();
        state.openModal('shortcuts');
        return;
      }

      if (e.key === '\\') {
        e.preventDefault();
        state.toggleExtendedCrosshair();
        return;
      }

      if (e.key === '[' || lowerKey === 'q') {
        e.preventDefault();
        state.selectAdjacentPoint(-1);
        return;
      }

      if (e.key === ']') {
        e.preventDefault();
        state.selectAdjacentPoint(1);
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomAroundViewportCenter(1.25);
        return;
      }

      if (e.key === '-') {
        e.preventDefault();
        zoomAroundViewportCenter(1 / 1.25);
        return;
      }

      switch (lowerKey) {
        case '0':
          e.preventDefault();
          state.requestFitToView();
          break;
        case 'i':
          e.preventDefault();
          state.toggleInspector();
          break;
        case 'v':
          e.preventDefault();
          state.setActiveTool('pan');
          break;
        case 'a':
          e.preventDefault();
          state.setActiveTool('calibrate');
          break;
        case 'c':
          e.preventDefault();
          state.setActiveTool('colorbar');
          break;
        case 'p':
          e.preventDefault();
          state.setActiveTool('manual-point');
          break;
        case 's':
          e.preventDefault();
          state.toggleMagneticSnap();
          break;
        case 'b':
          e.preventDefault();
          state.setActiveTool('mask-box');
          break;
        case 'm':
          e.preventDefault();
          state.setActiveTool('mask-brush');
          break;
        case 'l':
          e.preventDefault();
          state.setActiveTool('mask-lasso');
          break;
        case 'w':
          e.preventDefault();
          state.setActiveTool('mask-wand');
          break;
        case 'e':
          e.preventDefault();
          state.setActiveTool('mask-eraser');
          break;
        case 't':
          e.preventDefault();
          state.setActiveTool('guided-trace');
          break;
        case 'r':
          e.preventDefault();
          state.setActiveTool('error-bars');
          break;
        case 'd':
          e.preventDefault();
          state.setActiveTool('measure');
          break;
        case 'o':
          e.preventDefault();
          state.toggleVerificationOverlay();
          break;
        default:
          break;
      }
    };

    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
