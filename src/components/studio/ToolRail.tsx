import {
  Axis3d,
  Brush,
  Crosshair,
  Eraser,
  Eye,
  Frame,
  Hand,
  Keyboard,
  Lasso,
  Magnet,
  Maximize2,
  MoveVertical,
  Palette,
  Ruler,
  Spline,
  SquareDashedMousePointer,
  Wand2,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { useCVActions } from '../../hooks/useCVWorker.tsx';
import type { StudioTool } from '../../store/constants.ts';
import { useStudioStore } from '../../store/studioStore.ts';

interface ToolItem {
  id: string;
  label: string;
  shortcut?: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  tool?: StudioTool;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  dividerAfter?: boolean;
}

export function ToolRail() {
  const activeTool = useStudioStore((s) => s.activeTool);
  const setActiveTool = useStudioStore((s) => s.setActiveTool);
  const requestFitToView = useStudioStore((s) => s.requestFitToView);
  const magneticSnap = useStudioStore((s) => s.magneticSnap);
  const toggleMagneticSnap = useStudioStore((s) => s.toggleMagneticSnap);
  const showVerificationOverlay = useStudioStore((s) => s.showVerificationOverlay);
  const toggleVerificationOverlay = useStudioStore((s) => s.toggleVerificationOverlay);
  const openModal = useStudioStore((s) => s.openModal);
  const isCvBusy = useStudioStore((s) => s.isCvBusy);
  const { runAutoPlotBox } = useCVActions();

  const tools: ToolItem[] = [
    /* Navigate */
    {
      id: 'pan',
      label: 'Pan and select',
      shortcut: 'V',
      icon: Hand,
      tool: 'pan',
      active: activeTool === 'pan',
      onClick: () => setActiveTool('pan'),
    },
    {
      id: 'fit',
      label: 'Fit figure to viewport',
      shortcut: '0',
      icon: Maximize2,
      onClick: () => requestFitToView(),
      dividerAfter: true,
    },
    /* Calibrate */
    {
      id: 'calibrate',
      label: 'Calibrate axes',
      shortcut: 'A',
      icon: Axis3d,
      tool: 'calibrate',
      active: activeTool === 'calibrate',
      onClick: () => setActiveTool('calibrate'),
    },
    {
      id: 'auto-box',
      label: 'Auto detect plot box',
      icon: Frame,
      disabled: isCvBusy,
      onClick: () => void runAutoPlotBox(),
    },
    {
      id: 'colorbar',
      label: 'Calibrate colorbar strip',
      shortcut: 'C',
      icon: Palette,
      tool: 'colorbar',
      active: activeTool === 'colorbar',
      onClick: () => setActiveTool('colorbar'),
      dividerAfter: true,
    },
    /* Acquire & Mask */
    {
      id: 'manual-point',
      label: 'Add manual data point',
      shortcut: 'P',
      icon: Crosshair,
      tool: 'manual-point',
      active: activeTool === 'manual-point',
      onClick: () => setActiveTool('manual-point'),
    },
    {
      id: 'magnetic-snap',
      label: magneticSnap ? 'Disable magnetic marker snap' : 'Enable magnetic marker snap',
      shortcut: 'S',
      icon: Magnet,
      active: magneticSnap,
      onClick: () => toggleMagneticSnap(),
    },
    {
      id: 'mask-box',
      label: 'Box selection mask',
      shortcut: 'B',
      icon: SquareDashedMousePointer,
      tool: 'mask-box',
      active: activeTool === 'mask-box',
      onClick: () => setActiveTool('mask-box'),
    },
    {
      id: 'mask-brush',
      label: 'Brush selection mask',
      shortcut: 'M',
      icon: Brush,
      tool: 'mask-brush',
      active: activeTool === 'mask-brush',
      onClick: () => setActiveTool('mask-brush'),
    },
    {
      id: 'mask-lasso',
      label: 'Lasso polygon mask',
      shortcut: 'L',
      icon: Lasso,
      tool: 'mask-lasso',
      active: activeTool === 'mask-lasso',
      onClick: () => setActiveTool('mask-lasso'),
    },
    {
      id: 'mask-wand',
      label: 'Magic wand CIELAB mask',
      shortcut: 'W',
      icon: Wand2,
      tool: 'mask-wand',
      active: activeTool === 'mask-wand',
      onClick: () => setActiveTool('mask-wand'),
    },
    {
      id: 'mask-eraser',
      label: 'Erase mask',
      shortcut: 'E',
      icon: Eraser,
      tool: 'mask-eraser',
      active: activeTool === 'mask-eraser',
      onClick: () => setActiveTool('mask-eraser'),
    },
    {
      id: 'guided-trace',
      label: 'Guided shortest-path curve trace',
      shortcut: 'T',
      icon: Spline,
      tool: 'guided-trace',
      active: activeTool === 'guided-trace',
      onClick: () => setActiveTool('guided-trace'),
    },
    {
      id: 'error-bars',
      label: 'Edit error bar caps',
      shortcut: 'R',
      icon: MoveVertical,
      tool: 'error-bars',
      active: activeTool === 'error-bars',
      onClick: () => setActiveTool('error-bars'),
      dividerAfter: true,
    },
    /* Analyze */
    {
      id: 'measure',
      label: 'Measure distance, angle, or area',
      shortcut: 'D',
      icon: Ruler,
      tool: 'measure',
      active: activeTool === 'measure',
      onClick: () => setActiveTool('measure'),
    },
    {
      id: 'verify-overlay',
      label: showVerificationOverlay
        ? 'Hide curve-fit verification overlay'
        : 'Show curve-fit verification overlay',
      shortcut: 'O',
      icon: Eye,
      active: showVerificationOverlay,
      onClick: () => toggleVerificationOverlay(),
    },
    {
      id: 'shortcuts',
      label: 'Open keyboard shortcuts',
      shortcut: '?',
      icon: Keyboard,
      onClick: () => openModal('shortcuts'),
    },
  ];

  return (
    <nav
      aria-label="Precision tool rail"
      className="studio-tool-rail studio-scroll flex flex-col items-center overflow-y-auto py-1 select-none"
    >
      {tools.map((item) => {
        const Icon = item.icon;
        const tooltip = item.shortcut
          ? `${item.label} (${item.shortcut})`
          : item.label;
        return (
          <div key={item.id} className="w-full">
            <button
              type="button"
              onClick={item.onClick}
              disabled={item.disabled}
              aria-label={tooltip}
              aria-pressed={item.active !== undefined ? item.active : undefined}
              title={tooltip}
              className={`studio-tool-btn ${item.active ? 'studio-tool-btn-active' : ''}`}
            >
              {item.active && (
                <span aria-hidden="true" className="studio-tool-notch" />
              )}
              <Icon className="h-[16px] w-[16px]" strokeWidth={1.75} />
            </button>
            {item.dividerAfter && (
              <div aria-hidden="true" className="studio-tool-divider" />
            )}
          </div>
        );
      })}
    </nav>
  );
}
