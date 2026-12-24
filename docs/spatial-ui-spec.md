# PlotDigitizer Spatial UI Contract & Layout Spec

This document defines the shared design tokens, frosted-glass utility classes, React primitives, and Zustand store contract for the **App-First Spatial Canvas + Crisp Apple / Dieter Rams Minimal Light** overhaul. Both `spatial-canvas` and `spatial-panels` build directly against these interfaces.

---

## 1. Spatial Architecture & Viewport Budget

The application opens directly into a full-bleed interactive canvas (`100vw × 100dvh`, `overflow: hidden`) where the scientific figure owns **80%+ of the viewport** at rest. Every control lives in a floating frosted island inset `12px` (`var(--inset-edge)`) from the viewport perimeter.

```text
+------------------------------------------------------------------------------+
|  [ Top-Left Glass Pill: Brand + Title ]      [ Top-Right Pill: Undo/CtrlK/   |
|                                                Theme/Export/Inspector ]      |
|                                                                              |
|  +----+                                                  +-----------------+ |
|  |Dock|                                                  |  Floating Right | |
|  |52px|             INFINITE SPATIAL CANVAS              |    Inspector    | |
|  |    |           (.spatial-canvas-bg, 100%)             |    (292px)      | |
|  |Tool|                                                  |   collapsible   | |
|  |Rail|         +-----------------------------+          |  [Cal|Ext|Data] | |
|  |    |         |  Elevated Figure Plate      |          |                 | |
|  +----+         |  (--bg-plate, --shadow-plate)|         |  Progressive    | |
|                 |  + contextual pin popover   |          |  Disclosure     | |
|                 +-----------------------------+          +-----------------+ |
|                                                                              |
|  [ Bottom-Left: Zoom + Loupe ]   [ Center: Preview Commit Bar ]  [Data/Fit]  |
+------------------------------------------------------------------------------+
```

### Layout & Z-Index Tokens (`src/styles/tokens.css`)

| Token | Value | Purpose |
| --- | --- | --- |
| `--inset-edge` | `12px` | Breathing margin between floating chrome and viewport edges |
| `--inset-gap` | `10px` | Gap between adjacent floating islands |
| `--dock-width` | `52px` | Left floating vertical tool dock |
| `--inspector-width` | `292px` | Right collapsible floating inspector |
| `--topbar-height` | `44px` | Floating top chrome pill height |
| `--sheet-height` | `272px` | Default on-demand slide-over Data/Fit sheet height |
| `--z-canvas` | `0` | Infinite spatial canvas & figure plate |
| `--z-overlay` | `10` | Canvas HUD overlays, preview commit bar |
| `--z-chrome` | `20` | Floating top bar, left dock, right inspector, floating loupe |
| `--z-sheet` | `30` | On-demand slide-over Data/Fit sheet |
| `--z-popover` | `40` | Contextual on-canvas pin popover, dropdown menus |
| `--z-modal` | `50` | Export dialog, PDF cropper, Image edits, Shortcuts |
| `--z-command` | `60` | `Ctrl+K` / `Cmd+K` Command Palette |
| `--z-toast` | `70` | Floating status toast pill |

---

## 2. Color, Typography & Elevation Tokens (`src/styles/tokens.css`)

### Typography (`index.html` + `tokens.css`)
- **Primary UI & Display (`--font-sans`, `--font-display`)**: `Inter` (`opsz,wght@14..32,400..700`). Zero serif fonts.
- **Numeric Readouts**: Apply `.tabular-nums` (`font-variant-numeric: tabular-nums`) to all coordinates, zoom percentages, ΔE values, stats, and table cells.
- **Code Exports Only (`--font-mono`, `.font-code`)**: `JetBrains Mono` (400, 500) strictly inside `<pre><code>` export blocks.

### Themes (`data-theme="light"` default / `data-theme="dark"`)

| Role | Token | Light (Apple / Rams Minimal) | Dark (Apple Graphite) |
| --- | --- | --- | --- |
| Infinite canvas | `--bg-canvas` | `#F3F4F6` (dots `#D5D9E0`) | `#121316` (dots `#24272D`) |
| Figure backing | `--bg-plate` | `#FFFFFF` | `#1A1C20` |
| Frosted glass | `--bg-glass` | `rgba(255, 255, 255, 0.84)` | `rgba(26, 28, 32, 0.84)` |
| Strong glass | `--bg-glass-strong` | `rgba(255, 255, 255, 0.97)` | `rgba(24, 26, 31, 0.97)` |
| Surface / Subtle / Hover | `--bg-surface`, `--bg-subtle`, `--bg-hover` | `#FFFFFF` / `#F2F3F5` / `#E8EAEE` | `#1B1D22` / `#24272E` / `#2D313A` |
| Ink | `--ink-primary`, `--ink-secondary`, `--ink-tertiary` | `#111214` / `#5A606B` / `#868D99` | `#F3F4F6` / `#9CA3AF` / `#6E7685` |
| Monochrome CTA | `--cta-bg`, `--cta-hover`, `--cta-ink` | `#111214` / `#26292E` / `#FFFFFF` | `#F3F4F6` / `#FFFFFF` / `#111214` |
| Braun Signal Orange | `--accent`, `--accent-hover`, `--accent-soft`, `--accent-ink` | `#D93D1A` / `#BD3213` / `10%` / `#FFFFFF` | `#FF5A36` / `#FF7050` / `14%` / `#111214` |
| Unified reticle needle | `--needle` | `#D93D1A` | `#FF5A36` |
| Borders | `--border-hairline`, `--border-strong` | `rgba(17,18,20,0.08)` / `0.15` | `rgba(255,255,255,0.08)` / `0.16` |
| Status | `--status-verified`, `--status-warn`, `--status-error` | `#0E7C5B` / `#B45309` / `#C82333` | `#34D399` / `#F59E0B` / `#F87171` |

**Color Restraint Rule**: Monochrome carbon (`--cta-bg`) handles standard primary actions (Export, New figure, Fit). Reserve **Braun Signal Orange (`--accent`)** strictly for active instrument state: active tool icon, active calibration pin, crosshair/reticle needle, slider progress fill, switch ON state, and primary Commit confirmation (`.rams-btn-accent`).

**Backwards-Compatible Aliases Preserved**: `--bg-ground`, `--bg-well`, `--bg-elevated`, `--accent-subtle`, `--scrim`, `--shadow-floating`, `--series-1` through `--series-8`.

---

## 3. Ready-to-Use CSS Classes (`src/styles/global.css`)

All classes live inside `@layer components` and use explicit property transitions with `--ease-spatial` (`cubic-bezier(0.16, 1, 0.3, 1)`). **Never use `transition: all`.**

| Class | Purpose & Visual Treatment |
| --- | --- |
| `.spatial-canvas-bg` | Infinite drafting surface (`--bg-canvas` + 20px subtle micro-dot grid) |
| `.glass-island` | Floating frosted container (`--bg-glass`, `blur(20px) saturate(180%)`, `14px` radius, `--shadow-float`) |
| `.glass-island-strong` | Higher-opacity frosted container (`--bg-glass-strong`) for Data/Fit sheet & Command Palette |
| `.glass-pill` | `999px` pill frosted bar (top bar pills, zoom pill, floating preview commit pill) |
| `.glass-popover` | `12px` radius strong frosted popover (`--shadow-popover`) with crisp 180ms entrance animation |
| `.rams-btn-primary` | Monochrome Apple/Rams carbon CTA (`--cta-bg` / `--cta-ink`, `9px` radius) |
| `.rams-btn-accent` | Braun Signal Orange confirm CTA (`--accent` / `--accent-ink`, `9px` radius) — use sparingly for Commit |
| `.rams-btn-ghost` | Quiet borderless flat button (hover `--bg-hover`, `8px` radius) |
| `.rams-btn-subtle` | Soft `--bg-subtle` fill secondary button (hover `--bg-hover`, `8px` radius) |
| `.rams-btn-sm` | Compact size modifier for `.rams-btn-*` inside floating inspectors & popovers |
| `.rams-icon-btn` | `32×32px` icon trigger (`8px` radius); set `aria-pressed="true"` or `.is-active` for Signal Orange active highlight |
| `.rams-input` / `.rams-input-sm` | Soft `--bg-subtle` input (`8px` radius, `tabular-nums`, Signal Orange focus halo `0 0 0 3px var(--accent-soft)`) |
| `.rams-select` / `.rams-select-sm` | Soft `--bg-subtle` select with custom SVG chevron (`8px` radius) |
| `.rams-range` | `4px` rounded track + `16px` white circular thumb with physical shadow; optionally pass inline `style={{ '--range-pct': '42%' }}` for Signal Orange track fill |
| `.rams-switch` | Tactile `34×20px` iOS/Braun pill toggle switch; works on `<input type="checkbox" className="rams-switch" />` AND `<button role="switch" aria-checked={...} className="rams-switch" />` |
| `.rams-kbd` | Minimal shortcut keycap badge (`6px` radius, `11px` tabular text) |
| `.rams-badge` | Quiet pill badge; combine with `.rams-badge-verified`, `.rams-badge-warn`, `.rams-badge-error`, or `.rams-badge-accent` |
| `.rams-divider` | `1px` hairline separator (`--border-hairline`) |
| `.studio-scroll` | Thin rounded spatial scrollbar |

Legacy `.pd-*` classes (`.pd-btn-primary`, `.pd-btn-ghost`, `.pd-btn-quiet`, `.pd-input`, `.pd-select`, `.pd-range`, `.pd-check`, `.pd-kbd`, `.pd-divider`) remain supported and have been upgraded to match the Apple/Rams visual system.

---

## 4. Shared Primitives (`src/components/common/index.ts`)

```ts
import {
  BrandMark,
  ThemeToggle,
  SegmentedControl,
  FileDropZone,
  DisclosureSection,
} from '../common/index.ts';
```

### `BrandMark`
```ts
export interface BrandMarkProps {
  compact?: boolean;   // 22px vs 24px geometric crosshair-circle emblem
  iconOnly?: boolean;  // renders emblem only for ultra-minimal pills
  onClick?: () => void;
}
```

### `ThemeToggle`
```ts
export interface ThemeToggleProps {
  theme: 'light' | 'dark';
  onToggle: () => void;
  className?: string;
}
```

### `SegmentedControl`
```ts
export type SegmentedVariant = 'machined' | 'underline' | 'pill';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  variant?: SegmentedVariant; // default 'pill' (macOS elevated track); 'machined' aliases 'pill'
  fullWidth?: boolean;
  className?: string;
}
```

### `FileDropZone`
```ts
export type FileDropZoneVariant = 'bench' | 'strip';

export interface FileDropZoneProps {
  onImageLoaded: (payload: LoadedImagePayload) => void;
  onPdfSelected?: (file: File) => void;
  onProjectLoaded?: (project: ProjectDocument) => void;
  compact?: boolean;
  variant?: FileDropZoneVariant;
  label?: string;
  className?: string;
}
```
Includes built-in global `Ctrl+V` clipboard image paste listener, drag-and-drop highlight, PDF routing, native `.pdproj.json`, and WebPlotDigitizer `.json`/`.tar` import.

### `DisclosureSection`
```ts
export interface DisclosureSectionProps {
  title: string;
  summary?: string;                 // quiet right-aligned tabular summary (e.g., "Affine · Linear")
  defaultOpen?: boolean;            // default false — hides secondary parameters by default
  open?: boolean;                   // optional controlled state
  onOpenChange?: (open: boolean) => void;
  badge?: string | number;          // optional compact pill count
  className?: string;
  children: ReactNode;
}
```
Use `DisclosureSection` inside the floating right inspector to keep primary actions uncluttered while keeping advanced controls (Homography, Axis Breaks, Image Pre-processing, Advanced CV tolerances, Error-Bar Auto-Detect) one click away.

---

## 5. Additive Spatial Store Contract (`src/store/studioStore.ts`)

All existing `StudioState` properties and actions remain 100% preserved. The following spatial UI fields and actions are available on `useStudioStore`:

| Field / Action | Type | Default | Consumer Guidance |
| --- | --- | --- | --- |
| `inspectorOpen` | `boolean` | `>= 1024px` (`true` desktop, `false` mobile) | Controls floating right inspector visibility |
| `setInspectorOpen(open)` | `(open: boolean) => void` | — | Explicit open/close for right inspector |
| `toggleInspector()` | `() => void` | — | Wire to top-right inspector toggle & `Ctrl+\\` / `]` shortcut |
| `dataSheetOpen` | `boolean` | `false` | Controls on-demand slide-over Data/Fit sheet (closed by default so figure owns 80%+ viewport) |
| `setDataSheetOpen(open)` | `(open: boolean) => void` | — | Explicit open/close for Data/Fit sheet |
| `toggleDataSheet()` | `() => void` | — | Wire to bottom-right Data/Fit pill & `Ctrl+K` action |
| `commandPaletteOpen` | `boolean` | `false` | Controls `Ctrl+K` / `Cmd+K` spotlight command palette |
| `setCommandPaletteOpen(open)` | `(open: boolean) => void` | — | Explicit open/close (Escape closes) |
| `toggleCommandPalette()` | `() => void` | — | Wire to `Ctrl+K` / `Cmd+K` & top bar search trigger |
| `selectedPinId` | `string \| null` | `null` | Drives contextual on-canvas pin value popover (`placeCalibrationPinAt` selects the newly placed pin automatically) |
| `setSelectedPinId(id)` | `(id: string \| null) => void` | — | Click pin to open popover; click canvas backdrop / Enter / Escape to dismiss |
| `loupePinned` | `boolean` | `false` | Keeps floating precision loupe pinned in corner even when cursor leaves figure |
| `setLoupePinned(pinned)` | `(pinned: boolean) => void` | — | Explicit loupe pin control |
| `toggleLoupePinned()` | `() => void` | — | Wire to loupe header pin button & bottom zoom pill |
| `clearImage()` | `() => void` | — | Resets workspace to empty Welcome Drop Stage (clears image, project, masks, previews, fits, closes sheets/palette) |

---

## 6. Integration Checklists

### For `spatial-canvas`
- Mount the canvas viewport at `100vw × 100dvh` with `.spatial-canvas-bg` and render the active figure on a crisp `.bg-plate` frame with `box-shadow: var(--shadow-plate)`.
- When `processedCanvas === null`, render the centered Welcome Drop Stage directly over `.spatial-canvas-bg` using `FileDropZone` + instant interactive sample pills (`loadSample`).
- Render the floating contextual Pin Popover (`.glass-popover`) anchored next to the pin matching `selectedPinId` so users type calibration values directly on the figure without glancing away.
- Render the floating Preview Commit Bar (`.glass-pill`) centered at the bottom whenever `previewPoints.length > 0` or `guidedPreviewPoints.length > 0`, using `.rams-btn-accent` for the Commit CTA.
- Show the floating Precision Loupe (`.glass-island`) only when actively hovering/dragging in precision tools or when `loupePinned === true`.

### For `spatial-panels`
- Keep top bar minimal as separated `.glass-pill` clusters (left: `BrandMark` + inline editable title; right: Undo/Redo, `Ctrl+K` trigger, `ThemeToggle`, monochrome `.rams-btn-primary` Export, Inspector toggle).
- Dock left tools in a floating `52px` `.glass-island` with `.rams-icon-btn` buttons (active state via `aria-pressed`).
- Keep right floating inspector (`292px`, `.glass-island`) collapsible via `inspectorOpen`, with `SegmentedControl` tabs and secondary settings tucked inside `DisclosureSection`.
- Keep the Data/Fit sheet hidden at rest (`dataSheetOpen === false`), sliding up as a `.glass-island-strong` sheet at `z-index: var(--z-sheet)` when toggled from the bottom pill or `Ctrl+K`.
- Bind `Ctrl+K` / `Cmd+K` to `toggleCommandPalette()` and wire `New figure` to `clearImage()`.
