# PlotDigitizer — Studio-Grade Visual & UX Overhaul Plan

**Author:** Lead Design Director (`design-director`)  
**Scope:** Full aesthetic, typographic, structural, and ergonomic redesign of Portal (`/`) and Studio (`/studio`)  
**Grounding:** Precision scientific instrumentation (Carl Zeiss Jena / Leica optical comparators, Tektronix front-panel metrology benches) and archival physics monographs (*Physical Review* / Landolt-Börnstein specimen plates).

---

## 0. Honest Diagnostic Audit of the Previous Build

Reviewing the previous light and dark screenshots (`01-portal-desktop-light.png`, `02-portal-below-fold-light.png`, `05-studio-xy-light.png`, `06-studio-heatmap-dark.png`) reveals why the interface read as a generic developer SaaS template rather than a dedicated scientific instrument:

1. **SaaS Marketing Hero Cliché (Portal):** A faint 48 px square graph-paper grid over pale white `#F7F9FB`, dead-centered sans-serif H1, centered bright cobalt-blue rounded button with an appended `→` arrow (`Open Studio →`), and a giant rounded white dropbox card sitting above four identical bottom cards each bearing `→` arrows. The hero showed a file-upload form instead of the subject matter itself (optical curve metrology).
2. **Anonymous Typography & Flat Hierarchy:** IBM Plex Sans used uniformly for display headlines, body prose, buttons, and dense coordinates. Every selector level — page tabs, inspector tabs, zoom switches, and binary toggles — used the exact same rounded grey pill box (`SegmentedControl`), erasing visual hierarchy.
3. **Stock Tailwind Dark Mode & Native OS Form Controls (Studio):** Dark mode (`#0B0F14` / `#121821` / `#4DA3FF`) looked indistinguishable from stock Tailwind Slate-950 + Blue-400. Inside the Studio inspector, raw browser `<select>` menus and bright OS-blue `<input type="range">` sliders broke visual coherence immediately.
4. **Canvas Clutter & Drawer Clipping (Studio):** Floating white rounded pills sat *on top* of the figure margin (`Drag canvas to pan…` and `860 × 560 px 91% Fit`), the toast banner landed directly over the figure title, the canvas lacked calibrated X/Y vernier rulers along the optical well, the Data drawer clipped the `Excl.` column horizontally (`Ex…`), and the curve-fit summary dumped raw wrapped ASCII text mid-exponent.

---

## 1. Pass 1 — Visual Identity, Token System & Architecture

### 1.1 Anti-Default Guardrails (All 5 AI Tells Explicitly Eliminated)

- **No warm cream + terracotta (`#F4F1EA` / `#D97757`):** We commit to cool anodized mineral & milled slate surfaces paired with Deep Optical Viridian.
- **No `#0B0B0B` pitch black + neon acid-green / vermilion:** Dark mode uses calibrated Anodized Basalt (`#111619`) and Dark Titanium (`#181F24`) with Phosphor Emerald (`#2BC49F`).
- **No broadsheet newspaper mimicry:** Spacious architectural bench framing and monograph plates — not dense multi-column newspaper layouts.
- **No SaaS rounded-card kit:** Zero decorative drop shadows, zero gradient washes, zero identical rounded card stacks; sharp micro-chamfered instrument radii (`2px` controls, `0px` specimen plates & hairline ledgers, `4px` max for modals).
- **No template chrome:** Zero tracked-out `ALL CAPS` eyebrow labels, zero middle-dot meta strings (`A · B · C`), zero spaced em-dash label fragments (`WORD — fragment`), zero `→` arrows appended to links/buttons, zero single-word color/italic headline gimmicks, zero monospace on UI coordinate readouts (reserved strictly for `<pre><code>` export blocks), and zero unmotivated `01 / 02 / 03` numbering on non-sequential content.

### 1.2 Core Color Palettes (WCAG 2.2 AA Mathematically Verified)

#### Daylight Optical Bench (`[data-theme="light"]`) — 6 Core Named Values

| Role | Token | Hex | Verified Contrast |
| --- | --- | --- | --- |
| Anodized Mineral (ground) | `--bg-ground` | `#ECEFF1` | Base bench plane |
| Optical Plate (surface) | `--bg-surface` | `#F9FAFB` | Elevated reading & panel plate (`#FFFFFF` via `--bg-plate` strictly for raw figure canvases) |
| Machined Well (recessed stage) | `--bg-well` | `#DDE2E7` | Stage bed & vernier ruler track |
| Carbon Graphite (primary ink) | `--ink-primary` | `#14191D` | **15.32:1** on ground, **16.94:1** on surface |
| Machined Slate (secondary ink) | `--ink-secondary` | `#46525B` | **6.94:1** on ground, **7.67:1** on surface, **6.15:1** on well |
| Deep Optical Viridian (primary accent) | `--accent` | `#0A5C52` | **6.82:1** on ground, **7.54:1** on surface (`--accent-ink` `#F9FAFB`: **7.54:1**, hover `#07473F`: **10.14:1**) |

- **Vernier Copper (`--needle`: `#B45309`):** Secondary accent restricted *exclusively* to active measurement crosshairs, calibration pins, curve-snapping beads, and optical loupe target filaments (**5.02:1** on `#FFFFFF`, **4.81:1** on `#F9FAFB`, **3.85:1** on `#DDE2E7` — exceeds WCAG 1.4.11 3:1 graphical contrast everywhere). Never used for buttons or decorative badges.
- **Structural borders & semantics:** `--border-hairline: #C9D2D9`, `--border-strong: #748490` (**3.69:1** on surface / **3.34:1** on ground), `--status-verified: #0A5C52`, `--status-warn: #9A4404` (**6.27:1**), `--status-error: #A61B29` (**7.15:1**).

#### Darkroom Spectrometer (`[data-theme="dark"]`) — 6 Core Named Values

| Role | Token | Hex | Verified Contrast |
| --- | --- | --- | --- |
| Anodized Basalt (ground) | `--bg-ground` | `#111619` | Deep matte basalt instrument chassis |
| Dark Titanium (surface) | `--bg-surface` | `#181F24` | Machined dark panel face |
| Optical Well (recessed stage) | `--bg-well` | `#0C1013` | Recessed darkroom stage bed |
| Crisp Mineral Ink (primary ink) | `--ink-primary` | `#E9EFF2` | **15.70:1** on ground, **14.36:1** on surface |
| Etched Pewter (secondary ink) | `--ink-secondary` | `#9AA9B3` | **7.55:1** on ground, **6.90:1** on surface, **6.12:1** on subtle `#202930` |
| Phosphor Emerald (primary accent) | `--accent` | `#2BC49F` | **8.24:1** on ground, **7.54:1** on surface (`--accent-ink` `#091714`: **8.30:1**, hover `#4AD4B2`: **9.92:1**) |

- **Vernier Amber (`--needle`: `#E89B3C`):** Active measurement needle/reticle (**7.29:1** on surface, **8.36:1** on well).
- **Structural borders & semantics:** `--border-hairline: #28333B`, `--border-strong: #5C6F7D` (**3.19:1** on surface), `--status-verified: #2BC49F`, `--status-warn: #E89B3C`, `--status-error: #F06A6A` (**5.53:1**).

#### Colorblind-Safe Scientific Series Tokens (Okabe-Ito + Paul Tol, Redundant with Markers/Line Styles)

- **Light (on `#F9FAFB` / `#FFFFFF`):** `--series-1: #0072B2` (4.96:1), `--series-2: #D55E00` (3.70:1), `--series-3: #009E73` (3.27:1), `--series-4: #AA3377` (Paul Tol Bright magenta, 5.83:1 — upgraded from `#CC79A7` which fell at 2.93:1 on `#F9FAFB`), `--series-5: #14191D` (16.94:1), `--series-6: #332288` (11.65:1), `--series-7: #882255` (8.35:1), `--series-8: #117733` (5.42:1).
- **Dark (on `#181F24`):** `--series-1: #56B4E9` (7.22:1), `--series-2: #E69F00` (7.40:1), `--series-3: #2BC49F` (7.54:1), `--series-4: #E093BD` (7.20:1), `--series-5: #E9EFF2` (14.36:1), `--series-6: #88CCEE` (9.46:1), `--series-7: #EE6677` (5.40:1), `--series-8: #CCBB44` (8.54:1).

### 1.3 Deliberate 2-Typeface System

1. **`Newsreader` (`--font-display`, optical-size 6..72, weights 400–600 + italic):** Scholarly physics-journal serif for monumental Portal H1 display, Portal section headings, and archival specimen titles. Uses `font-optical-sizing: auto` and tight optical leading (`1.02` display / `1.18` headings). Never split with single-word accent gimmicks.
2. **`Archivo` (`--font-sans`, weights 400/500/600/700):** Tight Swiss technical neo-grotesk inspired by instrument barrel engravings. Carries all body prose (`< 72ch` line lengths), navigation, Studio controls, vernier ruler ticks, coordinate readouts, and tabular data grids (`font-variant-numeric: tabular-nums`).
3. **System Monospace (`--font-mono`, zero extra webfont loaded):** Used *strictly* inside `<pre><code>` export blocks (Python, MATLAB, JSON, CSV previews) and mathematical equation formulas where code alignment is functional. Never used for small UI labels or ordinary coordinate rows.

### 1.4 Layout Concept, Alignment Rules & ASCII Wireframes

- **Alignment rule:** **Left-aligned throughout** (Portal editorial columns, section headings, comparison ledger, specimen captions, and all Studio forms). Numeric table cells and ruler readouts are **right-aligned with `tabular-nums`**. Center alignment is eliminated from all Portal marketing sections.
- **Spend boldness in one place:** On Portal, the **Interactive Live Optical Comparator Stage** occupying the right 58% of the opening viewport IS the memorable artifact; everything around it is calm, quiet, and hairline-ruled. In Studio, the **Live Calibrated X/Y Vernier Rulers + Frameless Optical Loupe** anchor the metrology instrument feel.

#### Portal (`/`) Wireframe

```text
+----------------------------------------------------------------------------------+
| [Reticle] PlotDigitizer             Capabilities  Comparison  Specimens  Ref [O] |
+----------------------------------------------------------------------------------+
|                                                                                  |
|  LEFT COLUMN (~42%, left-aligned)       RIGHT COLUMN (~58%, Signature Stage)     |
|                                         +--+-----------------------------------+ |
|  Digitize scientific figures            |eV| 0   2   4  [4.5]  6   8   10  eV  | |
|  with optical precision.                +--+-----------------------------------+ |
|  (Newsreader 56-68px, optical)          |100|        .-~~~-.                   | |
|                                         | 80|       /   +   \  <-- Vernier     | |
|  Deskew photographed plots, trace       | 60| \    /    |    \    Copper snap  | |
|  crossing curves in perceptual color    | 40|  \  /-----+-----\   crosshair    | |
|  space, sample 2D spectroscopy maps,    | 20|   \/             \               | |
|  and verify nonlinear fits locally.     |  0|____\______________\______________| |
|                                         +--+-----------------------------------+ |
|  [ Open Studio ]                        | x 4.50 eV  y 89.2 a.u.  | XY | 8-DOF | |
|                                         +--------------------------------------+ |
|  +-----------------------------------+   (Direct file drag-drop works onto       |
|  | [↑] Drop figure, Ctrl+V, or open  |    BOTH the stage and the bench slot)     |
|  |     PNG, SVG, PDF, .pdproj.json   |                                           |
|  +-----------------------------------+                                           |
+----------------------------------------------------------------------------------+
|  Verify the mathematics before trusting a point.                                 |
|  Homography deskew | CIELAB crossing tracer | 2D colorbar | Nonlinear fit        |
|  =================-------------------------------------------------------------  |
|  [Machined slider & telemetry ledger]   [Framed optical SVG/Canvas workbench]    |
+----------------------------------------------------------------------------------+
|  Precision engineering versus legacy web digitizers (Typographic Ledger)         |
|  ==============================================================================  |
|  Capability          | Legacy browser tools      | | PlotDigitizer               |
|  --------------------+---------------------------+-+---------------------------  |
|  Camera perspective  | 4-point affine drift      | | Exact 8-DOF homography      |
+----------------------------------------------------------------------------------+
|  Calibrated reference specimens (0px sharp-edged archival plates, 4-col grid)    |
|  +------------------+------------------+------------------+------------------+   |
|  | [Raw white plate]| [Raw white plate]| [Raw white plate]| [Raw white plate]|   |
|  | Crossing spectra | Keystoned photo  | 2D dispersion    | Log-log power    |   |
|  | Linear XY        | 8-DOF Homography | Oklab LUT        | Asymmetric bars  |   |
|  +------------------+------------------+------------------+------------------+   |
+----------------------------------------------------------------------------------+
|  Reference: 1-4 Ordered workflow  |  Mathematical models  |  Physical [kbd] keys |
+----------------------------------------------------------------------------------+
```

#### Studio (`/studio`) Wireframe

```text
+----------------------------------------------------------------------------------+
| [Reticle] PlotDigitizer | Project title  [Linear XY v] [+ Axis]  [↩↪][Edits][Load][O][Export] |
+---+-------------------------------------------------------+----------------------+
|   | +----+----------------------------------------------+ | Optical loupe 4x|8x|16x|
| T | | eV | 0     2     4    [4.5]    6     8     10     | | +---------+ x 4.50  |
| O | +----+----------------------------------------------+ | |  --+--  | y 89.2  |
| O | |100 |                                              | | |    |    | #0072B2 |
| L | | 80 |        [Raw Scientific Figure Plate]         | | +---------+         |
|   | | 60 |         with dual-halo crosshairs &          | +----------------------+
| R | | 40 |         Vernier Copper active pins           | | Cal | Ext | Map | .. |
| A | | 20 |                                              | |       ===            |
| I | |  0 |                                              | | Algorithm            |
| L | +----+----------------------------------------------+ | [Skeleton ridge   v] |
|   | [Docked status rail: Tool prompt | x, y | - 91% + Fit]| Color tolerance   19 |
|   +-----------------------------------------------------+ | ---|==============-- |
|   | === Drag handle to resize Data & Verification ===   | | (Zero nested cards;  |
|   | v Data & verification [Series 1 v] 135 pts R² 1.000 | |  1px hairline rules) |
|   | #  Energy  Int.  +/-Y Origin Excl. | Model [Gauss v]| |                      |
|   | 1  0.007   8.26  0    auto   [ ] x | [SVG + Resid]  | |                      |
|   | 2  0.125   8.26  0    auto   [ ] x | R²     1.0000  | |                      |
|   | 3  0.242   8.30  0    auto   [ ] x | RMSE   0.0476  | | [ Run ] [ Commit ]   |
+---+-----------------------------------------------------+----------------------+
```

---

## 2. Pass 2 — Self-Critique & Revisions Before Implementation

Challenging Pass 1 honestly against generic defaults led to five concrete design revisions:

1. **Removed Roman-numeral `Plate I–IV` numbering on Specimens:** In Pass 1, numbering the four sample figures looked tempting, but those four specimens are *not* a sequential workflow — a user may jump directly to the 2D spectroscopy map. Per strict visual-structure discipline, sequential numbers (`1–4`) are reserved strictly for the actual 4-step calibration-to-export workflow in Reference; specimens use clean `Newsreader` figure titles with plain sentence-case coordinate descriptors (`Linear XY`, `8-DOF Homography`, `2D Colorbar LUT`, `Log-Log + Error Bars`).
2. **Removed redundant secondary CTA in the Portal Hero:** Having `Open Studio`, a secondary `Browse specimens` button, a drop strip, *and* quick specimen switches inside the Live Optical Comparator added one accessory too many. Cutting the separate `Browse specimens` button leaves ONE crisp Viridian `Open Studio` primary action, ONE sleek horizontal machined bench slot (`FileDropZone variant="strip"`), and ONE interactive Live Optical Comparator stage on the right.
3. **Split `SegmentedControl` into two distinct hierarchy variants (`variant="machined" | "underline"`):** Using the same pill control for top-level navigation tabs AND low-level binary toggles flattened hierarchy in the previous build. Top-level mode tabs (Portal Capability Workbench, Studio Inspector tabs) now use `variant="underline"` (flush hairline baseline + `2px` Viridian indicator), while inner sub-switches (`4× 8× 16×`, `Foreground / Background`, `Oklab / CIELAB`, `8-DOF / 6-DOF`) use `variant="machined"` (anodized track + `2px` chamfered active plate with top Viridian micro-accent).
4. **Upgraded `--series-4` for WCAG 1.4.11 graphical contrast on `#F9FAFB`:** Standard Okabe-Ito reddish-purple `#CC79A7` measured `2.93:1` against `#F9FAFB` (just below 3:1). Substituting Paul Tol Bright magenta `#AA3377` lifts graphical contrast to `5.83:1` while remaining colorblind-safe, and switching `--series-1..8` to luminous dark-ground Okabe-Ito/Paul Tol values in Darkroom Spectrometer ensures `>= 5.4:1` contrast across every dark-theme SVG chart.
5. **Eliminated CSS specificity clashes with Tailwind v4 layers:** Element resets live strictly inside `@layer base`, reusable machined instrument primitives (`.pd-btn-primary`, `.pd-btn-ghost`, `.pd-input`, `.pd-select`, `.pd-range`, `.pd-check`, `.pd-kbd`) live in `@layer components`, and `common.css` uses single-class selectors without `!important`. Portal (`portal.css`) and Studio (`studio.css`) classes compose cleanly with Tailwind utilities without cancelling margins or paddings.

---

## 3. Shared Foundation Contract for `portal-craft` and `studio-craft`

### Reusable Machined Control Classes (`src/styles/global.css`)

- **Buttons:** `.pd-btn-primary` (Optical Viridian primary action), `.pd-btn-ghost` (hairline anodized secondary button), `.pd-btn-quiet` (borderless hairline hover utility button). Zero `→` arrows; active plain verbs only.
- **Form inputs:** `.pd-input` (recessed tabular-nums input), `.pd-select` (custom SVG optical chevron, zero native OS dropdown look), `.pd-range` (2 px anodized track + chamfered Vernier thumb), `.pd-check` (custom Viridian square check).
- **Keycaps & Rules:** `.pd-kbd` (beveled tactile keycap), `.pd-divider` (1 px hairline rule), `.studio-scroll` (thin anodized scrollbar).
- **Typography Helpers:** `.font-display` (`Newsreader`), `.text-hero`, `.text-heading`, `.text-body`, `.text-ui`, `.tabular-nums`, `.font-code` (strictly for `<pre><code>`), `.studio-root .text-studio-xs`.

### Shared Common Primitives (`src/components/common/index.ts`)

- `<BrandMark compact?: boolean onClick?: () => void />` — Engraved optical vernier reticle emblem (corner registration ticks, graduated aperture, Viridian curve, Vernier Copper focal dot) + `Archivo` wordmark.
- `<ThemeToggle theme: 'light' | 'dark' onToggle: () => void />` — Machined chamfered switch between Daylight Optical Bench and Darkroom Spectrometer.
- `<SegmentedControl options value onChange ariaLabel size?: 'sm' | 'md' variant?: 'machined' | 'underline' />` — Full ARIA `radiogroup` with arrow/Home/End keyboard navigation.
- `<FileDropZone onImageLoaded onPdfSelected? onProjectLoaded? compact? variant?: 'bench' | 'strip' label? className? />` — Architectural corner-bracketed optical drop plate (`bench`) or compact horizontal hero/modal slot (`strip`) with global `Ctrl+V` clipboard paste support.
