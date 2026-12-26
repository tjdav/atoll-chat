# Atoll Design Specification

**Status:** Normative — authoritative design specification for Atoll Chat UI
**Version:** 1.16.0
**Last updated:** 2026-12-26
**Changelog:** 1.16.0 — Media now owns all attachments: the separate Documents rail entry is removed, documents appear in the Media grid under the Documents filter, local Media Add accepts documents, and document tiles open document detail in the Media detail surface; the Media filter bar places All on its own row above a single row of Photos/Videos/Audio/Documents pills (`ADS-CMP-CURATION-001`, `ADS-CMP-CURATION-002`); 1.15.0 — auth brand lockup now uses a 96px brand mark above the themed Atoll Chat wordmark (`atoll-logo-text.svg`, 24px high) instead of 20px text (`ADS-CMP-AUTH-003`); 1.14.0 — conversation-list header now displays the duotone Atoll Chat wordmark (`atoll-logo-text.svg`) themed with `--color-text-primary` + `--color-accent-text` while keeping the localized accessible heading (`ADS-CMP-LIST-002`); 1.13.0 — the viewer thumbnail strip is a centered horizontal virtualized list (60px cells, 6px gutter, current item centered) using Coralite `lists.bind({ layout: 'horizontal', virtual: 'window' })` (`ADS-CMP-CURATION-003`); 1.12.0 — media grid is a flush 3-column square thumbnail grid with sticky date headers, video play/duration badges, inline hover/focus/long-press video previews, accessible hidden metadata and lazy thumbnails; media viewer is a full-screen dark stage with a glass top bar (back, counter, actions), floating zoom controls and a bottom thumbnail strip (`ADS-CMP-CURATION-002`–`ADS-CMP-CURATION-003`); 1.11.0 — compact composer attachment tray with a single batch quality control and clean message media grids/file cards (`ADS-CMP-SHELL-008`, `ADS-CMP-THREAD-006`); 1.10.0 — settings and room-settings menu rows with right chevrons now push inline sliding subpages instead of nested modals (`ADS-CMP-MODAL-015`–`ADS-CMP-MODAL-016`, `ADS-CMP-SETTINGS-002`, `ADS-CMP-ROOM-005`), using compositor-friendly `translate`/`opacity` motion (`ADS-FND-MOT-007`); 1.9.0 — preserved modal inset/safe-area padding across drawer, fullscreen and nested presentations (`ADS-CMP-MODAL-014`); 1.8.0 — switched icons to line-duotone defaults and bold-duotone active states (`ADS-FND-ICO-001`); 1.7.0 — added quiet transparent chat empty states over themed wallpapers (`ADS-ELM-STATE-005`); 1.6.0 — added compact portrait-tablet shell, room-avatar/chevron chat header and mobile video-call omission (`ADS-CMP-SHELL-007`, `ADS-PLT-TAB-001`–`ADS-PLT-TAB-002`); 1.5.0 — added per-room chat themes with eight presets, WCAG AA contrast matrix and room-settings picker (`ADS-CMP-ROOM-003`–`ADS-CMP-ROOM-004`); 1.4.0 — added conditional two-step invite validation, ALTCHA-gated invite checks and registration ticket rules (`ADS-CMP-AUTH-013`–`ADS-CMP-AUTH-014`); 1.3.0 — added generated-username preference, style, generator contract and disclosure rules (`ADS-CMP-AUTH-009`–`ADS-CMP-AUTH-012`); 1.2.0 — added auth surface/input/password-reveal rules (`ADS-CMP-AUTH-*`), `--color-input-border`, and `eye-closed` icon; 1.1.0 — defined canonical `--color-accent-text`, `--color-scrim`, `--color-focus-ring`, `--color-call-*`, font weight/line-height tokens and `--radius-sheet`; permitted 48px empty-state icon size (`2xl`); refreshed gap status.
**LDSM baseline:** LINE Design System for Messenger (LDSM) v3.5, public site snapshot retrieved 2026-12-25
**Companion:** [`docs/specs/atoll-design-gaps.md`](atoll-design-gaps.md) (non-normative implementation status)
**Coralite authoring authority:** [`AGENTS.md`](../../AGENTS.md)

This document is the single normative source for Atoll design-system rules. Where older design
documents differ, this specification wins for design rules; implementation gaps are recorded in the
companion gap register.

---

## Contents

1. [Purpose, scope and conformance](#1-purpose-scope-and-conformance)
2. [LDSM baseline and superset model](#2-ldsm-baseline-and-superset-model)
3. [Requirement system](#3-requirement-system)
4. [Foundation](#4-foundation)
5. [Elements and primitives](#5-elements-and-primitives)
6. [Composed components and surfaces](#6-composed-components-and-surfaces)
7. [Modals, dialogs, sheets and drawers](#7-modals-dialogs-sheets-and-drawers)
8. [Interaction patterns](#8-interaction-patterns)
9. [Platform contracts](#9-platform-contracts)
10. [Accessibility](#10-accessibility)
11. [Content and copy](#11-content-and-copy)
12. [Atoll extensions beyond LDSM](#12-atoll-extensions-beyond-ldsm)
13. [Calls extension](#13-calls-extension)
14. [Coralite implementation conformance](#14-coralite-implementation-conformance)
15. [Assurance and traceability](#15-assurance-and-traceability)
16. [LDSM coverage appendix](#16-ldsm-coverage-appendix)
17. [Deferred and future annex](#17-deferred-and-future-annex)
18. [Source snapshot and limitations](#18-source-snapshot-and-limitations)

---

## 1. Purpose, scope and conformance

Atoll Chat is a privacy-first, end-to-end encrypted group messaging client. The server is untrusted;
the client is the trust boundary. The design posture is **modest chrome**, **proven patterns**, and
**visible security without being preachy**. There are no presence dots, no "last seen", and no read
receipts unless mutually opted in.

### 1.1 Scope

- **In scope:** product UI in `packages/ui` (primitives and shared styles), the real app extensions
  under `packages/app/src/extensions`, and the living gallery in `packages/design`.
- **Excluded from conformance:** test/demo harness artifacts — `verify-*` components, the gallery
  `index`, `demo` state helpers, build scripts, and screenshot tooling. They are not product
  surfaces.
- **Platforms:** phone, tablet, and desktop from one codebase; layout is keyed to viewport width,
  interaction affordances to input capability.

### 1.2 Conformance language

The key words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are to be interpreted as described in
RFC 2119. A product surface conforms when every applicable MUST rule is met and every SHOULD
deviation is recorded in the gap register.

- New UI code MUST conform to this specification and are reviewed against it.
- Existing implementation divergences are not silently tolerated; they are tracked in
  [`atoll-design-gaps.md`](atoll-design-gaps.md).
- Where this spec and an existing component disagree, this spec states the intended rule. The
  implementation does not override the specification.
- Rules tagged **[A]** are Atoll-specific additions beyond LDSM (the superset boundary).

---

## 2. LDSM baseline and superset model

Atoll adopts the public LDSM v3.5 corpus as its baseline and extends it. Every public LDSM section
receives a disposition in the [coverage appendix](#16-ldsm-coverage-appendix):

| Disposition | Meaning |
|---|---|
| **Adopt** | The LDSM rule applies unchanged to Atoll. |
| **Extend** | The LDSM rule applies with Atoll tokens, platforms, or product constraints. |
| **Override** | Atoll deliberately differs; the rationale is stated. |
| **N/A** | LDSM has the item but Atoll's product has no corresponding surface. |

### 2.1 Baseline rules

- **[A] ADS-IMP-BASE-001** LDSM rules are the phone baseline. The Atoll platform section (§9) is the
  authoritative **Extend/Override** layer for tablet and desktop. *(Verify: manual)*
- **[A] ADS-IMP-BASE-002** Any divergence from an LDSM rule MUST be an explicit `Override` or `N/A`
  entry with a rationale; no silent deviations. *(Verify: manual)*
- **ADS-IMP-BASE-003** Case Studies pages are non-normative illustrative references only; they do
  not create requirements. *(Verify: manual)*

### 2.2 Major Atoll overrides

| Area | LDSM baseline | Atoll rule | Spec |
|---|---|---|---|
| Palette | LINE brand colors | Lagoon blue, coral warm accent, semantic danger red; no presence dots | ADS-FND-COL, ADS-FND-THM |
| Typography | LINE OS font stacks, recommended 12–24 scale | Same 12px floor and system font principle; Atoll concrete token scale and weights | ADS-FND-TYP |
| Icons | LINE iconography | Solar icon set, tree-shaken outline system | ADS-FND-ICO |
| Navigation | Bottom navigation, mobile-first | Phone/tablet bottom nav; desktop 64px rail; no navigation drawer | ADS-PLT-DESK, ADS-PLT-TAB |
| Modal / sheets | Phone fullscreen and sheet modal views | Phone uses LDSM modal/ sheet; tablet/desktop use centered dialogs, sheets, and detail-pane drawers | ADS-PLT-OVER, ADS-CMP-MODAL |
| Dialogs | LDSM Popup | Atoll centered dialog adopts LDSM Popup rules with Atoll tokens | ADS-CMP-MODAL |
| Motion | LINE Spring; Easing | LINE Spring values recovered from LDSM bundle; Atoll easing tokens for fades | ADS-FND-MOT |
| Privacy | Messenger features | No presence dots/online rings, no read receipts without mutual opt-in | ADS-PAT-PRIV |
| Calls | Not covered by LDSM | Full Atoll Calls extension for phone/tablet/desktop | ADS-CAL-* |

---

## 3. Requirement system

### 3.1 Requirement IDs

Requirement IDs follow `ADS-<area>-<topic>-<NNN>` and MUST NOT be reused or renumbered once
published.

| Area | Covers |
|---|---|
| `FND` | Foundation: color, type, spacing, radii, shadows, motion, z-index, icons, theme, layout metrics |
| `ELM` | Elements and primitives |
| `CMP` | Composed components and surfaces |
| `PAT` | Interaction patterns |
| `PLT` | Platform contracts, viewports, layout tiers, input modality |
| `A11Y` | Accessibility |
| `CNT` | Content, labels, and copy |
| `EXT` | Atoll extensions beyond core messaging (non-call) |
| `CAL` | Calls extension |
| `IMP` | Coralite implementation conformance |

### 3.2 Verification tags

Every MUST/SHOULD carries one verification tag:

- `auto:<test path>` — exercised by an automated test or gallery check.
- `manual` — verified by design/manual review against the stated rule.
- `gap` — not currently met or not currently verified; a matching gap entry exists in the companion
  gap register.

### 3.3 ID stability

- **[A] ADS-IMP-IDS-001** Requirement IDs are immutable once published and MUST NOT be reused for a
  different rule. *(Verify: manual)*
- **[A] ADS-IMP-IDS-002** The requirement registry is plain Markdown in this file; no generated
  machine-readable registry is required until a test suite consumes one. *(Verify: manual)*

---

## 4. Foundation

### 4.1 Canonical token vocabulary

The live `packages/ui/styles/tokens.css` namespace is canonical:

`--color-*`, `--font-*`, `--space-*`, `--radius-*`, `--shadow-*`, `--motion-*`, `--z-*`, and layout
metrics (`--rail-width`, `--list-panel-width-*`, `--header-height`, `--bottom-nav-height`).

Legacy names in `handover.md` / `DESIGN.md` / `client-spec-v3.md` (for example `--accent-500`,
`--surface-0`, `--radius-md`, `--shadow-1`) are **non-normative legacy aliases** and MUST NOT be used
in new code.

- **ADS-FND-TKN-001** Components MUST consume tokens (or documented runtime custom properties such
  as `--mobile-back-inset` and chat inset metrics) rather than raw hex, rgb, or fixed design values.
  The only exception is a token definition block itself and the call palette (§13). *(Verify: gap)*
- **ADS-FND-TKN-002** Every referenced custom property MUST be defined in `tokens.css` or by a
  documented runtime owner; undefined fallbacks are not a token system. *(Verify: gap)*
- **ADS-FND-TKN-003** Token names use the live namespace; deprecated aliases MUST NOT be introduced.
  *(Verify: manual)*
- **ADS-FND-TKN-004** Semantic/status tokens MUST pair contrast-safe text tokens (`--color-danger-text`,
  `--color-accent-contrast`) with fill tokens; do not place white text on `#2FB6AA`/`#4DD0C4` where
  contrast fails. *(Verify: manual)*

### 4.2 Color

The canonical palette lives in `tokens.css`. Light mode:

| Token | Value | Role |
|---|---|---|
| `--color-accent-500` | `#2FB6AA` | Primary brand, active indicators, links, logos |
| `--color-accent-700` | `#297370` | Accent fill/hover; text uses `--color-accent-text` |
| `--color-accent-text` | `#297370` / `#4DD0C4` | Accent text/links/icons in both themes (AA contrast) |
| `--color-scrim` | `rgba(0,0,0,.5)` | Modal/drawer scrim |
| `--color-focus-ring` | `#297370` / `#4DD0C4` | Focus-visible ring |
| `--color-accent-contrast` | `#297370` (light) / `#4DD0C4` (dark) | Fill behind inverse text |
| `--color-accent-warm` | `#EC7562` | Reactions, mentions; NEVER destructive actions |
| `--color-accent-tint` | `#E6F7F6` / `rgba(77,208,196,.15)` | Selected rows, active backgrounds |
| `--color-gutter` | `#F0F2F5` / `#111111` | App shell gutter |
| `--color-surface-0…3` | `#FFFFFF`, `#F5F5F5`, `#EAEAEA`, `#D9D9D9` (light); `#1A1A1A`, `#252525`, `#333333`, `#444444` (dark) | Elevation tiers 0–3 |
| `--color-text-primary` | `#111111` / `#F5F5F5` | Primary text |
| `--color-text-muted` | `#666666` / `#B3B3B3` | Secondary text; AA on surface-2 |
| `--color-text-inverse` | `#FFFFFF` / `#111111` | Text on inverse fills |
| `--color-border` | `#E0E0E0` / `#333333` | Decorative borders/dividers, disabled controls |
| `--color-input-border` | `#8A8A8A` / `#7A7A7A` | Input/field boundary (3:1+ contrast) |
| `--color-divider` | `#EEEEEE` / `#2A2A2A` | Dividers |
| `--color-danger` | `#E55050` / `#FF6B6B` | Destructive fills; **not** warm accent |
| `--color-danger-text` | `#B42318` / `#FF9B9B` | Destructive text at AA contrast |
| `--color-warning-tint` / `--color-danger-tint` | translucent semantic tints | Callouts, error toast/confirm feedback |
| `--color-success` / warning / info | `#4CAF50` / `#FFA726` / `#2196F3` (light); `#66BB6A` / `#FFB74D` / `#64B5F6` (dark) | Semantic status |

- **ADS-FND-COL-001** All defaults MUST use the canonical token set; no new hues outside the locked palette. *(Verify: manual)*
- **ADS-FND-COL-002** Destructive actions MUST use the danger family, never coral `accent-warm`.
  *(Verify: manual)*
- **ADS-FND-COL-003** Color MUST NOT be the sole carrier of meaning; pair with text, icon, shape, or
  count (mute/camera/error/unread). *(Verify: manual)*
- **ADS-FND-COL-004** Text MUST meet WCAG 2.2 AA contrast (4.5:1 normal, 3:1 large); non-text UI and
  graphical objects MUST meet 3:1 against adjacent colors. *(Verify: gap)*
- **ADS-FND-COL-005** Add missing semantic tokens: scrim (`--color-scrim: rgba(0,0,0,.5)`), focus ring
  (`--color-focus-ring` aliasing accent with contrast against stage), and call-stage palette tokens
  in §13. *(Verify: gap)*
- **ADS-FND-COL-006** The four surface levels MUST be used by elevation role: `surface-0` app/panels,
  `surface-1` inert/secondary panels, `surface-2` hover/composer, `surface-3` popovers/tooltips.
  *(Verify: manual)*

### 4.3 Typography

- **ADS-FND-TYP-001** Font stacks: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` for UI;
  `ui-monospace, "SF Mono", Consolas, monospace` for code/timers. *(Verify: manual)*
- **ADS-FND-TYP-002** The minimum text size is **12px**. Text below 12px MUST NOT be used.
  *(Verify: gap)*
- **ADS-FND-TYP-003** Atoll type scale tokens: `--font-size-xs` 12, `sm` 14, `base` 16, `lg` 18,
  `xl` 20, `2xl` 24. *(Verify: manual)*
- **ADS-FND-TYP-004** Define and use font-weight tokens (regular 400, medium 500, semibold 600, bold
  700) and line-height tokens; ui primitives MUST NOT hardcode weights/line heights inline.
  *(Verify: gap)*
- **ADS-FND-TYP-005** AGENTS.md threshold: allow text expansion for localized strings (English,
  Japanese, Korean, Chinese, Thai); controls MUST not truncate critical actions. *(Verify: manual)*
- **ADS-FND-TYP-006** Modal titles are 24px / 700 when using the Atoll dialog anatomy; headings
  inside content follow role hierarchy and MUST NOT skip levels. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*

### 4.4 Spacing, radii, shadows

- **ADS-FND-SPC-001** Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64px (`--space-1…--space-16`);
  components MUST use scale tokens for margins, padding, and gaps. *(Verify: manual)*
- **ADS-FND-SPC-002** Control/input height is 48px with 8px radius; dense utility buttons may be 32px
  visually only when the hit area remains ≥24px (desktop) or ≥44px (touch). *(Verify: manual)*
- **ADS-FND-RAD-001** Radius roles: controls 8px, panels 12px, modals 16px, bubbles 18px/4px inner,
  pill 9999px, bottom-sheet 14px (`--radius-sheet`). *(Verify: manual)*
- **ADS-FND-SHA-001** Shadows are elevation tokens only (`--shadow-panel`, `--shadow-float`,
  `--shadow-modal`); no ad-hoc box shadows. *(Verify: manual)*
- **ADS-FND-SHA-002** Dark theme MUST define appropriate shadow values; current missing dark shadow
  overrides are a gap. *(Verify: gap)*
- **ADS-FND-LAY-001** Desktop pane geometry: 64px rail, list panel 320–400px (user-resizable),
  flexible detail panel; 16px gutter gap; 12px pane radius; subtle panel shadow; **no hard 1px
  separators between panes**. *(Verify: manual)*
- **ADS-FND-LAY-002** Phoneprints/margins: 16px side margin on phone and inside cards; tablet/desktop
  use 16px outer gutters; safe-area insets respected. *(Verify: manual)*
- **ADS-FND-LAY-003** Layout uses a 4px base grid; controls and list rows align to the scale.
  *(Verify: manual)*
- **ADS-FND-LAY-004** Vertical rhythm follows the spacing scale; chat thread reserves bottom space
  for the floating composer (at least 100px) so messages are never trapped underneath it.
  *(Verify: manual)*

### 4.5 Theme

- **ADS-FND-THM-001** Three appearance modes: System (default), Light, Dark. System follows the OS
  color scheme and resolves to an explicit root `data-theme` (`light` or `dark`) with the saved
  mode kept in `data-theme-preference`; explicit Light/Dark selection overrides the OS for all
  tokens and themed chat surfaces. Native Capacitor shells also read the platform appearance
  (`Appearance` bridge, Android DayNight theme) and update on configuration changes, so theme
  resolution never depends on a WebView honoring `prefers-color-scheme`. *(Verify: auto:packages/app/tests/appearance-scheme.test.js, packages/app/tests/app.spec.js)*
- **ADS-FND-THM-002** Root declares `color-scheme` to match the resolved active scheme and all tokens
  are defined for both themes; resolved theme changes apply without stale inherited text or
  surface colours. *(Verify: auto:packages/app/tests/room-themes.test.js, packages/app/tests/app.spec.js)*
- **ADS-FND-THM-003** Dark theme MUST be a first-class surface: every screen/state, contrast, focus
  ring, and shadow has a dark-theme definition. *(Verify: gap)*
- **ADS-FND-THM-004** Dark accent text (`--color-accent-700`) MUST NOT be used where contrast against
  dark surfaces fails; use a dark-appropriate accent text token. *(Verify: gap)*

### 4.6 Motion

- **ADS-FND-MOT-001** Transitional and gesture-driven motion uses **LINE Spring**. Non-gesture fades
  (opacity/color) use Atoll durations/easings: `--motion-duration-fast` 120ms, `normal` 200ms,
  `slow` 320ms; `ease-out` / `ease-in-out`. *(Verify: gap)*
- **ADS-FND-MOT-002** LINE Spring 0.6, 0.7, and 0.8 (damping ratios) are the normative spring
  vocabulary recovered from the LDSM v3.5 detail-page bundle:
  - iOS reference: `UIViewPropertyAnimator(duration: 0.33, dampingRatio: 0.6|0.7|0.8)`.
  - Android reference interpolator formula: `pow(1.6, -11 * input) * sin((input * strength - factor / 4) * (2π) / factor) + 1`, with factor/strength pairs **0.6/0.75**, **0.7/0.65**, **0.8/0.5**.
  - Modal/sheet transition reference duration: 330ms; scrim fade 200ms (where a scrim is used).
  *(Verify: manual)*
- **ADS-FND-MOT-003** Define spring tokens for the three levels (e.g. `--motion-line-spring-06/07/08`)
  and a documented CSS/JS fallback (CSS `linear()` approximation or script); standard cubic-bezier
  durations are not a substitute for spring transitions. *(Verify: gap)*
- **ADS-FND-MOT-004** `prefers-reduced-motion: reduce` makes all transitions/animations instant or
  static; no looping animation, waveform, shimmer, or spring motion survives reduced motion.
  *(Verify: gap)*
- **ADS-FND-MOT-005** No infinite decorative animation on interactive controls; skeleton/spinner
  loops are reduced-motion static. *(Verify: manual)*
- **ADS-FND-MOT-006** The LDSM Easing page body is publicly empty (video-only demos); Atoll does not
  invent missing LDSM numeric easing curves. Atoll's own duration/easing tokens above govern fades.
  *(Verify: manual)*
- **ADS-FND-MOT-007** Page/submenu push and pop motion MUST use compositor-friendly modern CSS
  independent `translate` plus `opacity` (e.g. `@starting-style` and `transition: translate 250ms,
  opacity`), with `will-change: translate, opacity` and paint containment while active; NEVER animate
  layout properties (`left`, `right`, `width`, `margin`, `padding`) for slides. Reduced motion makes
  push/pop instant. *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/modal-layout.spec.js)*

### 4.7 Z-index and elevation

- **ADS-FND-ZND-001** Z-index tiers: tooltip 100, dropdown 200, popover 300, context menu 400,
  drawer 500, sheet 600, modal 700, toast 800. Components MUST use tier tokens, never hardcoded
  values such as `2147483647`. *(Verify: gap)*
- **ADS-FND-ZND-002** Modals/popups sit above app chrome; toasts above modals; context menus above
  content but below modal scrims; sheets above drawer. *(Verify: manual)*
- **ADS-FND-ZND-003** No nested modal stack: never open a popup from inside a popup. *(Verify: gap)*

### 4.8 Icons

- **ADS-FND-ICO-001** Solar is the only icon system. Icons use `line-duotone` by default and
  `bold-duotone` for active/filled states; every registered canonical icon MUST provide both
  variants. *(Verify: auto:packages/app/tests/design-audit.test.js)*
- **ADS-FND-ICO-002** Every used icon name MUST be registered in `packages/app/src/lib/icons/solar-map.js`
  with tree-shaken `line-duotone` and `bold-duotone` imports; do not wildcard-import the icon package.
  *(Verify: auto:packages/app/tests/design-audit.test.js)*
- **ADS-FND-ICO-003** One glyph per meaning. Do not use a semantically different substitute (e.g.
  volume icons for microphone state, `chat-round-video` for camera, `close-circle` for end call).
  *(Verify: gap)*
- **ADS-FND-ICO-004** Icon sizes: xs 12, sm 16, md 20, lg 24, xl 32px; controls use a 24px glyph in
  a 48px target where specified; empty-state compositions may use 48px (`2xl`). Do not distort or
  rescale SVG internally. *(Verify: manual)*
- **ADS-FND-ICO-005** Icon-only buttons MUST carry a localized accessible name; tooltips are
  supplementary, never the only name. *(Verify: manual)*
- **ADS-FND-ICO-006** Icons are decorative (`aria-hidden`) unless they are the only label;
  decorative icons MUST NOT be announced. *(Verify: manual)*

### 4.9 Runtime custom properties

- **ADS-FND-RTP-001** Runtime-injected custom properties (`--chat-*-inset`, `--mobile-back-inset`)
  MUST be documented where injected and fall back safely where absent. *(Verify: manual)*
- **ADS-FND-RTP-002** They remain internal layout metrics, not public design tokens. *(Verify: manual)*

---

## 5. Elements and primitives

Primitives live in `packages/ui/components` as `ui-*` custom elements. Every primitive below is
available to app extensions and the design gallery. State helpers (`util-empty-state`,
`util-error-state`, `util-progress-ring`, `util-skeleton`, `util-spinner`) are covered by their
corresponding pattern rules; `ui-skeleton`/`ui-spinner` are the canonical loading primitives and the
`util-*` duplicates are tracked as gaps.

### 5.1 Shared primitive rules

- **ADS-ELM-BASE-001** Primitives accept only String/Number/Boolean attributes (or documented JSON
  strings for option lists); complex objects belong in `state`/`server()`. *(Verify: manual)*
- **ADS-ELM-BASE-002** Every interactive primitive exposes focus-visible styling using the focus
  ring (ADS-A11Y-FOCUS-001) and discoverable hover/pressed/disabled states. *(Verify: manual)*
- **ADS-ELM-BASE-003** Labels and accessible names are localized through `i18n`; components MUST
  NOT hardcode user-visible English in templates. *(Verify: manual)*
- **ADS-ELM-BASE-004** Primitives MUST NOT contain domain words or extension knowledge; domain
  composition lives in app extension components. *(Verify: gap)*
- **ADS-ELM-BASE-005** Legacy `defineComponent`/`definePage` is retained only for backward
  compatibility; new components use top-level named exports (`attributes`, `getters`, `server`,
  `client`, `style`). *(Verify: gap)*

### 5.2 Action and navigation primitives

- **ADS-ELM-BUTTON-001** `ui-button` variants: primary (accent-contrast fill, inverse text),
  secondary (transparent, 1px border), danger (danger fill, inverse text), ghost/text. States:
  default, hover, pressed, focus-visible, disabled, loading. Height 48px; radius 8px; full-width in
  dialog action stacks. *(Verify: gap)*
- **ADS-ELM-BUTTON-002** Primary action is affirmative and never destructive; destructive actions
  use danger variant. Never place two primary buttons side by side in the same group. *(Verify: manual)*
- **ADS-ELM-BUTTON-003** `ui-icon` usage in buttons follows icon rules; icon-only buttons use
  `.c-btn--icon`/equivalent and have a 44px minimum hit target on touch. *(Verify: manual)*
- **ADS-ELM-MENU-001** `ui-menu` is an overlay menu with roving focus, Escape dismiss, and
  type-ahead; right-click context menu follows ADS-PAT-CONTEXT-001. *(Verify: manual)*
- **ADS-ELM-DISCLOSURE-001** `ui-disclosure` toggles content with `aria-expanded`; keyboard
  operable with visible focus. *(Verify: manual)*

### 5.3 Form and input primitives

- **ADS-ELM-FORM-001** All text entry controls (`ui-input`, `ui-text-field`, `ui-textarea`,
  `ui-search-bar`, `ui-search-select`, `ui-select`) have a programmatically associated label,
  optional description/error, and 48px minimum height. *(Verify: manual)*
- **ADS-ELM-FORM-002** Focus uses a 2px accent border/outline; no background-color-only focus
  indication. Error text appears below the field; invalid fields set `aria-invalid` and describe the
  error. *(Verify: gap)*
- **ADS-ELM-FORM-003** `ui-checkbox`, `ui-radio`, `ui-switch`, `ui-slider` expose checked/selected
  state to assistive technology; labels are clickable; touch targets ≥44px. *(Verify: manual)*
- **ADS-ELM-FORM-004** `ui-search-bar` has search semantics and a clear/cancel action with an
  accessible name; `ui-select`/`ui-search-select` keyboard operable with visible focus.
  *(Verify: manual)*
- **ADS-ELM-FORM-005** Disabled controls are perceivable and remain labelled; disabled state is not
  conveyed only by opacity. *(Verify: manual)*

### 5.4 Display and structure primitives

- **ADS-ELM-DISP-001** `ui-avatar`: circles with initials fallback, sizes sm 32 / md 40 / lg 80;
  **no presence dots or online rings**. *(Verify: gap)*
- **ADS-ELM-DISP-002** `ui-badge` and `ui-chip` convey status/count with text; removable chips have
  an accessible remove action; chip remove target ≥24px fine / ≥44px coarse. *(Verify: manual)*
- **ADS-ELM-DISP-003** `ui-card`, `ui-panel`, `ui-stack`, `ui-divider` compose surfaces from tokens;
  panels support heading/header-actions/toolbar/empty slots; stacked spacing uses `--space-*`.
  *(Verify: manual)*
- **ADS-ELM-DISP-004** `ui-list-item` rows are 72px in conversation lists, expose active/selected
  state with accent-tint + 3px accent indicator inset, and support trailing slot and keyboard
  activation. *(Verify: manual)*
- **ADS-ELM-DISP-005** `ui-text`/`ui-timestamp` use semantic tokens; timestamps are relative with
  accessible absolute text where needed and never fall below 12px. *(Verify: gap)*
- **ADS-ELM-DISP-006** `ui-progress`, `ui-spinner`, `ui-skeleton` respect reduced motion and expose
  value/label semantics; skeletons are shaped to content, not generic blocks. *(Verify: manual)*
- **ADS-ELM-DISP-007** `ui-image` defines aspect ratio/alt text; missing media falls back to a
  token-colored placeholder/avatar, never a broken icon. *(Verify: manual)*

### 5.5 Overlay primitives

- **ADS-ELM-OVR-001** Overlay primitives are `ui-modal`, `ui-sheet`, `ui-menu`, `ui-tooltip`,
  `ui-toast`. They use the z-index tiers, trap focus where modal, restore focus to the trigger, and
  close with Escape/back where dismissal is allowed. *(Verify: manual)*
- **ADS-ELM-OVR-002** `ui-tooltip` is hover/focus supplemental text; it is never the only label and
  does not contain interactive content. *(Verify: manual)*
- **ADS-ELM-OVR-003** `ui-toast` announces via live region, has 0.5s fade-out (instant under reduced
  motion), and does not steal focus. *(Verify: manual)*
- **ADS-ELM-OVR-004** `ui-sheet` uses LDSM Bottom Sheet rules: modal vs interactive, handlebar for
  expandable sheets, 14px radius, focus behavior, and drag/dismiss thresholds. *(Verify: gap)*

### 5.6 Loading, empty, and error states

- **ADS-ELM-STATE-001** Empty states have an icon, heading, body, and optional single action;
  copy is localized. *(Verify: manual)*
- **ADS-ELM-STATE-002** Error states state what failed and offer a retry/action; no dead ends.
  *(Verify: manual)*
- **ADS-ELM-STATE-003** Loading states prefer skeletons for content to avoid layout jump; spinners
  indicate indeterminate work; errors clear loading. *(Verify: manual)*
- **ADS-ELM-STATE-004** State components use the same icon/size/tone contract as other primitives
  (e.g. pass `tone`, not unknown `color` attributes). *(Verify: gap)*
- **ADS-ELM-STATE-005** Empty states embedded over themed chat wallpaper MUST use the quiet
  transparent presentation so the room background remains visible; standalone list/auth empty
  states keep their surface background. *(Verify: auto:packages/app/tests/app.spec.js)*

---

## 6. Composed components and surfaces

Composed surfaces are organized by domain. The screen inventory, state variants, and layout details
live in the design handover §4 and the gallery pages under `packages/design/src/pages`; the rules
below are the normative system constraints that apply across them. `<component>` names below refer
to the handover's §4 numbering.

- **ADS-CMP-MAP-001** Screen layouts and states MUST map to the handover §4 inventory and the
  corresponding gallery pages; new surfaces MUST add a handover entry and gallery page.
  *(Verify: manual)*

### 6.1 Shell and navigation

- **ADS-CMP-SHELL-001** Desktop uses the three-pane shell (rail / list / detail); wider tablet
  layouts use two-pane master/detail with bottom navigation; phone and portrait tablet use the
  compact single-column shell with header, bottom nav or composer, and safe areas. See §9.
  *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-CMP-SHELL-002** Navigation selection state is visible and persistent; rail icons use
  `bold-duotone` for the active destination and `line-duotone` otherwise; labels accompany icons on
  the rail. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-CMP-SHELL-003** The header height is 56px on phone/tablet; settings/auth screens use the
  standard header/back pattern. No custom per-screen top chrome. *(Verify: manual)*
- **ADS-CMP-SHELL-004** Composer is floating at the bottom of the chat panel (pill, surface-0,
  4px/12px float shadow); the message thread reserves ≥100px bottom padding. Expanding attachments
  grows the composer into a card (16px radius) without covering messages. *(Verify: manual)*
- **ADS-CMP-SHELL-005** Settings surfaces use the settings shell: section list → section detail;
  destructive account actions use danger treatment and confirmation. *(Verify: manual)*
- **ADS-CMP-SHELL-006** Authentication gate surfaces (login, register, username save, recovery
  codes, recovery, account, instance selection) share `.auth-*` chrome, have keyboard-accessible
  forms, and never expose secrets in logs/URLs. *(Verify: manual)*
- **ADS-CMP-SHELL-008** Composer attachments render as a compact horizontal strip of 64px square thumbnails (video preview from embedded/generated thumbnail, image preview or category icon/extension) above the caption input, with an attachment count, one batch quality select, per-tile progress/status/retry and remove controls, and the caption placeholder `Add a caption…` while attachments are pending. Filenames stay in each tile's accessible label/title instead of verbose rows; sending without a caption stores an empty caption `''` and never synthesizes a `Shared …` fallback. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-CMP-SHELL-007** The chat detail header shows the room avatar before the room title. In
  compact (phone/portrait-tablet) detail view the back control is a chevron (`alt-arrow-left`) and
  is hidden on wider tiers; the video-call button is omitted in compact layout while voice call,
  sessions and settings remain. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-CMP-AUTH-001** Auth pages use a flat `surface-0` page with **no outer card border, radius,
  shadow, or contrasting card background**, 24px inline page padding, and a centered content column
  max 400px (login/recovery/link-device) or 480px (register). No horizontal overflow at 320px.
  *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-002** Phone auth layout uses three zones: brand header at top (safe-area padding +
  32px), form/actions in the flexible middle, instance/footer pinned near the bottom. Short or
  landscape viewports and the software keyboard fall back to a top-aligned scrollable stack without
  clipping fields or actions. Tablet/desktop center the column when it fits. *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-003** Brand lockup is a 96px brand mark above the Atoll Chat wordmark
  (`atoll-logo-text.svg`, 24px high, duotone primary + accent theme tokens) above the form
  heading (`Sign in` 24px/700) and muted 14px subtitle; the wordmark keeps the accessible heading
  name and gallery auth pages render the real logo asset (avatar fallback only when no logo is
  supplied). *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-004** Login actions: full-width 48px primary, full-width outlined secondary
  `Create an account`, and centered `Lost access? Use a recovery code` text link. Footer is outside
  the form: instance trigger (`Server / instance: <host>` + change link) above the small
  `Self-hosted · End-to-end encrypted` line. *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-005** Shared auth field contract: 48px height, 8px radius, 1px
  `--color-input-border` (light `#8A8A8A`, dark `#7A7A7A`; 3:1+), placeholder muted, label above
  (14px/500 primary, 8px gap), hover border `--color-text-muted`, focus 2px inset
  `--color-focus-ring` with no glow/layout shift, invalid border `--color-danger`, disabled
  `--color-surface-1`/`--color-border`. Required fields show `*` and `aria-required`; Display name
  optional with helper “Defaults to your username if left blank.” *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-006** Password fields (`type="password"`) automatically expose a trailing 44×44
  visibility toggle using Solar `eye` / `eye-closed`, always visible when enabled, independent per
  field, masked by default and on remount, preserving value and caret, with localized
  `Show password`/`Hide password` label and `aria-pressed`; it MUST NOT submit the form. Applies to
  login, register, recovery new/confirm, and settings password change. *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-007** Validation timing: required/format field errors appear only after the first
  submit attempt, then update live as corrected; password mismatch appears on confirm blur or submit.
  Form-level server/network/rate-limit errors use one `role="alert"` message under the password field
  and link the relevant input via `aria-describedby`; no layout shift when errors appear. *(Verify: auto:packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-008** Auth chrome and field styles are owned by shared `base.css` `.auth-*` /
  `.c-field` / `.c-input` rules; components do not duplicate layout/border/shadow definitions.
  Login/register/recover/link-device/username-save/recovery-code display share the same surface.
  *(Verify: manual)*
- **ADS-CMP-AUTH-009** Register username preference: a visible `Username preference` label sits
  directly above a two-option segmented control (`Choose your own` / `Generate one`) with
  radiogroup/radio semantics (`aria-labelledby`, `aria-describedby`, `aria-checked`, roving
  `tabindex`, ArrowLeft/ArrowRight/Home/End switching and focus movement) and the localized helper
  “Pick a name you’ll remember, or let Atoll generate a random one that isn’t tied to your
  identity.” In own mode, the username input is followed by “Use a name you’ll recognize. Avoid
  personal details you don’t want in your login name.” Applies identically to the app register
  surface and the `auth-register` fallback. *(Verify: auto:packages/app/tests/app.spec.js,
  packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-010** Generate-one style picker: the generic `Theme` label is replaced by visible
  `Username style` with localized helper “Ocean uses sea-inspired words; Forest uses woodland
  words.” Ocean/Forest remain two radio cards (roving tabindex, Arrow/Home/End keyboard switching,
  gradient treatments per handover), followed by `Suggested usernames` and five selectable
  candidate rows plus `Reroll`. *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-011** Generated username contract: format
  `adjective-adjective-animal-place-NNNN` (four lowercase hyphenated words plus four digits
  `1000`–`9999`, e.g. `coral-quiet-dolphin-lagoon-4729`). Each theme has its own 512-word pools
  for adjectives, animals and places; the two adjectives are drawn without replacement; selection
  uses a uniform `crypto.getRandomValues` rejection-sampling path (no modulo bias); a batch returns
  five unique candidates and reroll produces a fresh batch. Namespace per theme is
  `512 × 511 × 512 × 512 × 9000 ≈ 6.17 × 10^14` combinations (~49 bits) and is an identifier, not
  a cryptographic secret. The save screen preserves the warning, Copy/Download requirement and
  last-two-token confirmation (`place-NNNN`) and wraps longer four-word usernames without overflow
  at 320px. *(Verify: auto:packages/app/tests/username-generator.test.js, packages/app/tests/app.spec.js, packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-012** Generate-one includes an expandable `Why generate a username?` disclosure
  (`<details>`, keyboard-focusable summary ≥44px) containing the localized privacy rationale and
  honest limits: random words are not tied to name/email/handles; the larger pool makes offline
  candidate testing expensive; themed words aid recognition and the name is permanent and saved
  next; “A username is an identifier, not a secret:” people you share it with can see it and the
  server stores a lookup token; a server operator holding the username key can still test
  candidate usernames offline, though the larger word pool makes that expensive; chosen
  low-entropy usernames remain dependent on rate limiting. The UI MUST NOT claim generated
  usernames are secret or strictly non-enumerable. *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/auth-layout.spec.js)*

- **ADS-CMP-AUTH-013** Conditional invite gate: the register view reads
  `capabilities.registration.invite_required` before showing fields; when true it is a two-step
  form — Step 1 has only the `Invite code` field, ALTCHA (when enabled), helper “Enter the invite
  code from your server admin to continue.” and a `Continue` primary action; a correct code
  advances to Step 2, an invalid code keeps Step 1 and shows a field error (not found, expired,
  revoked, used, or required). Step 2 contains username preference/style/candidates, display name
  and password, omits the invite field and ALTCHA, and offers `Change invite code` to return to
  Step 1. When `invite_required` is false, Step 1 and the invite field are not rendered; the
  registration form opens directly with ALTCHA on the details step. `?invite=<code>` prefills
  Step 1 and `?claim=<token>` skips it. If capabilities cannot be loaded, fail closed to the
  invite gate. *(Verify: auto:packages/app/tests/app.spec.js,
  packages/design/tests/auth-layout.spec.js)*
- **ADS-CMP-AUTH-014** Invite validation and proof: Step 1 posts the code and solved ALTCHA to
  `POST /api/v1/invites/validate`; the server rate-limits by trusted client IP, verifies ALTCHA
  server-side before revealing code validity, and returns a short-lived single-use
  `invite_ticket` for a valid code. `register/start` and `register/finish` accept that ticket in
  place of a second ALTCHA payload, bind it to the validated invite and consume it at finish;
  the invite itself is still consumed atomically at finish, and expiry/rejection returns the user
  to Step 1 with an error. Public `GET /api/v1/invites/{code}` validation is also ALTCHA-gated
  when enabled and never bypasses the rate limit. *(Verify: auto:server/tests/registration.rs, packages/app/tests/auth-client.test.js)*

### 6.2 Conversation list and message thread

- **ADS-CMP-LIST-001** Conversation rows: 72px height, active = accent-tint + 3px left indicator
  inset, unread = bold title + accent time/count badge; no presence dots/rings. *(Verify: gap)*
- **ADS-CMP-LIST-002** The conversation-list panel header displays the Atoll Chat duotone wordmark (`atoll-logo-text.svg`) instead of visible `Chats` text: the `Atoll` paths use `var(--color-text-primary)` and `Chat` paths use `var(--color-accent-text)`, sized proportionally (~24px high) to fit the 56px header, injected through `ui-panel`'s `heading` slot; the semantic `<h1>` keeps the localized accessible name (`Chats` / `Conversations`). *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/screens.spec.js)*
- **ADS-CMP-THREAD-001** Incoming bubbles: surface-0, primary text, 4px inner bottom-left radius;
  outgoing: accent-500 with accessible text contrast; timestamps 12px minimum inside bubble with
  0.7 opacity. *(Verify: gap)*
- **ADS-CMP-THREAD-002** Grouped bubbles tighten inner corners; avatars align to bubble bottom for
  incoming only. *(Verify: manual)*
- **ADS-CMP-THREAD-003** Hover actions on desktop/tablet pointer appear on hover/focus and are also
  reachable via context menu/keyboard; context menu is right-click on desktop, long-press on touch.
  *(Verify: gap)*
- **ADS-CMP-THREAD-004** Reaction picker, edit history, attachments, slash palette, and P2P picker
  follow the overlay/pattern rules and remain keyboard operable; slash palette is a bottom sheet on
  phone and drop-up above composer on tablet/desktop. *(Verify: gap)*
- **ADS-CMP-THREAD-006** Message media (image/video) renders as clean square tiles in the spec grid (`1 full`, `2` columns, `3` left tall + right stack, `4` 2×2, `5+` 2×2 with `+N`): thumbnails cover the tile, video tiles carry a play icon and duration badge, filenames/sizes live in accessible labels rather than visible card text, tapping opens the media viewer, and full media is fetched lazily/on demand. Documents/audio stay compact file cards; mixed groups render the media grid plus file rows. Attachment-only messages omit any empty body, and legacy exact `Shared <names>` auto-captions are suppressed. *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/e2e/flows.spec.js)*
- **ADS-CMP-THREAD-005** Messages never rely on color alone for state; unread counts are text and
  read state is text, not only a dot. *(Verify: manual)*

### 6.3 Sessions, curation, rooms, settings, notifications

- **ADS-CMP-SESSION-001** The session bar passive/active states follow the handover: passive on
  surface-1 with Join; active accent-tint with inline mic/camera/speaker controls and Leave.
  *(Verify: manual)*
- **ADS-CMP-CURATION-002** Media grid renders a flush 3-column grid of square `object-fit: cover` thumbnails grouped under sticky date headers (`Today`, `Yesterday`, date). It is the single curation surface for all attachments shared in rooms: the Documents rail entry is removed, and the filter bar places the All pill on its own first row above a single row of Photos / Videos / Audio / Documents pills that fit without wrapping or overflow on mobile. Document tiles are included under All and Documents, use accessible `File: …` labels, and open document detail in the Media detail surface with preview, download, open in chat and delete; local Add accepts document files too. Tiles carry no visible filename/size cards: image/video filename, type, size and duration live in `aria-label`/`title`, video tiles show a play icon and duration badge bottom-right, and hover/focus/long-press shows subtle zoom plus an inline muted looping video preview after 250ms (disabled under reduced motion; long-press on touch). Video thumbnails prefer embedded container cover/poster art, fall back to a generated poster frame when the browser can decode the video, and are persisted with the attachment (including durable local-only media rows across reloads); thumbnails load lazily through the encrypted attachment/thumbnail blob cache; full media loads only on explicit hover preview/open, never as a prefetch regression. The media grid's local Add path runs video files through the same metadata/frame pipeline before storing the row and its data-URL thumbnail. The legacy separate preview bar is removed. *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/e2e/flows.spec.js, packages/app/tests/e2e/curation-live.spec.js)*
- **ADS-CMP-CURATION-003** Media viewer is a full-screen always-dark stage (`--color-call-bg`) with a glass top bar containing back/close, the `N of M` counter and actions (download, open in chat when room-scoped, delete), floating zoom controls (1×–5×), and a centered bottom horizontal thumbnail strip of 60px square cells with a 6px gutter, current item highlighted and centered, virtualized for long lists (Coralite horizontal `lists.bind` windowing so only visible/overscan items mount and load thumbnails). Filename/meta remain accessible metadata rather than visible chrome; arrow keys/swipe navigate at 1×, Escape/close dismisses, and media bytes load on demand through the attachment cache from either the grid panel or the chat overlay (`chrome: 'self'`). *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/e2e/curation-live.spec.js, packages/design/tests/screens.spec.js)*
- **ADS-CMP-CURATION-001** Media grid, link list, media viewer, and document detail (rendered inside the Media detail surface)
  follow list/grid density, keyboard focus, empty/error/loading states, and never show broken media.
  *(Verify: manual)*
- **ADS-CMP-ROOM-001** Room modals (create, invite, members, settings, transfer, delete, nicknames)
  use the dialog/sheet/drawer model of §7 according to platform tier. *(Verify: gap)*
- **ADS-CMP-ROOM-002** Destructive room deletion requires typed/confirmation treatment and danger
  actions; member removal is never one-tap without an undo or confirmation. *(Verify: manual)*
- **ADS-CMP-ROOM-003** Room settings `Customize chat` includes a per-user, per-room `Chat theme`
  radiogroup with eight presets: `Default`, `Ocean`, `Forest`, `Dusk`, `Sunrise`, `Midnight`,
  `Blossom`, `Plain`. Each option renders a mini preview of its wallpaper/gradient, bubble, header
  and composer colors; selection is per user per room (`room:theme:<roomId>`), applies immediately
  to that room only, persists across reopening/reloading and syncs across the user's devices.
  Radiogroup uses `aria-checked`, roving `tabindex`, Arrow/Home/End keyboard navigation and 44px
  targets. Cross-device sync is verified live via the encrypted preference `preference.updated`
  channel. *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/e2e/theme-sync-live.spec.js, packages/design/tests/screens.spec.js)*
- **ADS-CMP-ROOM-004** Chat themes scope their tokens inside the room detail surface so the room
  list, rail and settings modal keep the app theme. `Default` keeps the tiled Atoll wallpapers;
  other themes use solid/gradient backgrounds and theme-specific bubbles, header chrome and
  composer chrome, with light and dark variants following the app Light/Dark/System setting. Every
  theme × light/dark palette MUST meet WCAG 2.1 AA contrast (4.5:1 normal text, 3:1 large text/UI/
  focus/input borders) for bubbles, header, composer, date pills, placeholders, links and action
  buttons. Incoming and outgoing message bubbles consume per-theme `--chat-msg-in-bg/fg` and
  `--chat-msg-out-bg/fg` tokens declared in every preset's light and dark palettes (Plain inherits
  the root message tokens), so message text stays readable when a custom theme is selected in either
  scheme, including in WebViews whose media query disagrees with the OS. Chat-owned floating
  surfaces opened from the room (composer emoji/sticker picker,
  reaction picker, message action menu/sheet and tooltips) inherit the room theme; app-wide
  dialogs (Room settings, edit history, media viewer) intentionally remain on the app theme.
  *(Verify: auto:packages/app/tests/room-themes.test.js, packages/app/tests/app.spec.js)*
- **ADS-CMP-ROOM-005** Room settings rows with a trailing right chevron (`Members`, `Invite links`,
  `Nicknames`, `Transfer ownership`) MUST slide in an inline subpage inside the current Room
  settings surface with a header back chevron (`alt-arrow-left`) and return to the settings list on
  back/done; they MUST NOT open separate or nested modals. Verification inside Members stacks
  another inline subpage and returns to Members on back. Destructive `Leave or delete room` remains
  a modal confirmation. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-CMP-SETTINGS-001** Settings sections are ordered, unique, localized, and contain one clear
  heading; destructive actions are last and styled danger. *(Verify: auto:packages/app/tests/settings-sections.test.js)*
- **ADS-CMP-SETTINGS-002** Settings rows/menu items with a trailing right chevron (Profile, Linked
  devices, Password, Recovery codes, Passkeys, Blocked users, Emergency wipe, extension settings
  rows, plus Room settings submenus) MUST slide in an inline subpage within the current settings
  surface, with a header back chevron (`alt-arrow-left`) and preserved parent list/focus on return.
  Do not open a modal for these hierarchical submenus; reserve Popup dialogs for focused decisions
  and destructive confirmations (e.g. typed `Delete account`, `Leave or delete room`).
  *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/axe.spec.js)*
- **ADS-CMP-NOTIFY-001** In-app banners/notifications never obscure critical controls, are dated by
  live region, and respect reduced motion. *(Verify: manual)*
- **ADS-CMP-ADMIN-001** Admin surfaces are product UI and obey the same system (tokens, focus,
  contrast, modal rules) without bespoke chrome. *(Verify: manual)*

---

## 7. Modals, dialogs, sheets and drawers

Atoll uses three distinct overlay families. The **centered dialog** is governed by LDSM **Popup**;
the **fullscreen / sheet / drawer** overlays are governed by LDSM **Modal UX** and **Bottom Sheet**.
The term "LDSM modal anatomy" previously used for the centered dialog is retired; the centered
dialog is the **Atoll Popup dialog**.

### 7.1 Atoll Popup dialog (`ui-modal` centered presentation)

- **ADS-CMP-MODAL-001** Popup anatomy: scrim `rgba(0,0,0,.5)` with no blur; centered surface max-width
  480px (Atoll numeric concrete: 480px desktop/tablet; tablet dialog range 480–600px), radius 16px,
  padding 32px, centered content. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-002** Title is 24px/700; title identifies the task and uses the dialog's heading
  heading relationship (`aria-labelledby`). *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-003** Button area is separate from content, stacked vertically with 8px gap,
  affirmative above/right of dismissive, full-width buttons. Primary/affirmative first; dismissive
  below. Cancel label follows platform/action wording. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-004** A dismiss button MUST exist inside the button area; the dismissive action
  MUST NOT be disabled. Do not offer more than three vertical buttons; avoid 3 unless necessary.
  *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-005** Never expose more than one popup at once; no modal-in-modal. *(Verify: gap)*
- **ADS-CMP-MODAL-006** Content region is scrollable when it exceeds available height; the button
  area stays visible (scrolling excluding button area). *(Verify: manual)*
- **ADS-CMP-MODAL-007** Optional option area (progress/pagination/media) sits between content and
  buttons; simple vs vertical-button types follow content/action count. *(Verify: manual)*
- **ADS-CMP-MODAL-008** Scrim/backdrop tap dismisses only dismissible popups; interrupt/blocked/
  destructive confirmations do not dismiss on scrim or Escape; they shake/notify on blocked
  dismissal (static under reduced motion) — Cancel/Back remains. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-009** Danger confirmations that are irreversible require typed confirmation
  (`confirmWord`) before enabling the danger action; the confirm input is labelled and errors are
  announced. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-010** Modal surface: `role="dialog"` (or `alertdialog` for interrupt/destructive),
  `aria-modal="true"`, focus moves into the dialog, is trapped, Escape/Back closes when allowed, and
  focus returns to the trigger on close. *(Verify: gap)*
- **ADS-CMP-MODAL-011** While a popup with actions is shown there is no close (X) button; dismissals
  are the action stack, Escape/Back, and scrim where allowed. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-012** Motion: enter/exit uses LINE Spring (modal/sheet 330ms reference); scrim
  fades 200ms; reduced motion is instant. *(Verify: gap)*
- **ADS-CMP-MODAL-013** Drawer presentation uses 420px width on tablet/desktop where a drawer is
  selected, right-anchored; nested presentation has no scrim and exposes Back, not X. Platform
  overrides in §9 govern the chosen presentation. *(Verify: auto:packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-014** Drawer, fullscreen, and nested presentations MUST scope positioning rules
  to the scrim so the dialog surface keeps its design-system inset padding and safe-area spacing;
  the title and first content block remain visibly inset from viewport edges. *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-015** The `subpage` presentation of `ui-modal` is the inline drill-in surface:
  it is a non-modal `role="region"` (no `aria-modal`, scrim, or close X), uses the standard header
  with a leading `alt-arrow-left` back chevron next to its title, traps focus within the active
  subpage, restores focus to its trigger on pop, and stacks independently inside the host surface
  without creating another dialog. Popup dialogs remain for confirmations/decisions only.
  *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/modal-layout.spec.js)*
- **ADS-CMP-MODAL-016** On compact phone/portrait-tablet layouts, every off-canvas drawer header
  (including Room settings) MUST show the leading chevron back button (`alt-arrow-left`) beside
  its title; it closes/dismisses the drawer through the normal cancel path. Wider-tier drawer
  headers keep the right-anchored 420px drawer without an extra back control.
  *(Verify: auto:packages/app/tests/app.spec.js, packages/design/tests/modal-layout.spec.js)*

### 7.2 Fullscreen modal, sheet, and drawer (LDSM Modal UX + Bottom Sheet)

- **ADS-CMP-FULL-001** On phone, task-focused modal views use LDSM modal criteria: immersion,
  completeness, or LINE-service-like separation; simple, short, linear tasks only. Sequential
  complex flows use normal push navigation. *(Verify: manual)*
- **ADS-CMP-FULL-002** Modal view top navigation carries a title and a mandatory dismiss control
  (X/Close or Back); X is a close/dismiss control, Back is upward/hierarchical. Never hide both.
  *(Verify: gap)*
- **ADS-CMP-FULL-003** X placement: only-X → right; progressive task (Next/Search/Save/Done) → left,
  with a text Cancel alternative where applicable; additional task → right; with Back → Back left,
  X right. *(Verify: gap)*
- **ADS-CMP-FULL-004** Fullscreen modal height is 100%; sheet heights are 0–98% custom or
  50/70/98% (LIFF/configured). Bottom sheet radius 14px, screen-width, no outer margin; expandable
  sheets have a handlebar and may be dismissed by handlebar/scrim/swipe/close; non-expandable
  sheets omit the handlebar and have modal vs interactive types. *(Verify: gap)*
- **ADS-CMP-FULL-005** Modal sheet scrim is optional for interactive sheets; modal type requires a
  scrim and blocks interacting with the screen behind. *(Verify: manual)*
- **ADS-CMP-FULL-006** Fullscreen/sheet presentation uses pull-to-dismiss/swipe-back gestures where
  the platform provides them; swipe-down dismisses sheets, pull-to-dismiss returns to the previous
  screen. *(Verify: gap)*
- **ADS-CMP-FULL-007** No modal-in-modal: never stack modal views; if a task inside a modal needs a
  second step use in-place content or normal navigation. *(Verify: gap)*
- **ADS-CMP-FULL-008** Keyboard: sheets move with the virtual keyboard, keep the input above the
  keyboard, and preserve the header/dismiss control. *(Verify: manual)*
- **ADS-CMP-FULL-009** Focus is trapped in modal presentations and restored to the invoking control
  on dismissal; Escape/Back behavior is consistent with the platform. *(Verify: manual)*
- **ADS-CMP-FULL-010** Sheet corner radius and handlebar behavior are normative; native bottom-sheet
  implementations MUST match the 14px radius token. *(Verify: gap)*

### 7.3 Popup vs fullscreen vs sheet vs nested view

- **ADS-CMP-CHOICE-001** Use a Popup dialog for important information, confirmations, and decisions
  that require a response with a clear dismiss action. Use fullscreen/sheet modal views for
  contained multi-step or immersive tasks on phone/tablet. Use a nested/push view for hierarchical
  profile/devices/blocked-users/flows with Back. Use a drawer on desktop for contextual panel tasks
  (e.g. room settings). Menu rows with a trailing right chevron are navigation and MUST use the
  inline sliding subpage pattern (`ADS-CMP-MODAL-015`), never a Popup. *(Verify: manual)*
- **ADS-CMP-CHOICE-002** Do not use a Popup for navigation or a long form; do not use a fullscreen
  modal for a simple destructive confirm. *(Verify: manual)*
- **ADS-CMP-CHOICE-003** Device-tier presentation matrix is normative in §9.5. *(Verify: manual)*

---

## 8. Interaction patterns

### 8.1 Navigation

- **ADS-PAT-NAV-001** Primary navigation is consistent on every screen at each tier: phone/tablet
  bottom navigation 3–5 destinations (max 5; never more); desktop left rail with icons + labels.
  *(Verify: gap)*
- **ADS-PAT-NAV-002** Back is hierarchical/upward; Close/X is modal dismiss/jump return. After a
  direct forward navigation or search, Back returns toward the top level; after jump navigation,
  Close returns. Do not mix Back and Close for the same action. *(Verify: manual)*
- **ADS-PAT-NAV-003** Bottom navigation and top navigation are never duplicated; tabs sit below top
  navigation and never inside a tab; do not place tabs in bottom nav. *(Verify: manual)*
- **ADS-PAT-NAV-004** Deep links/open-from-notification land on the target with a way back to the
  app shell; modal/fullscreen surfaces are not dead ends. *(Verify: manual)*
- **ADS-PAT-NAV-005** Navigation state (selected item, unread counts, active call) persists across
  rotation, resize, and tab visibility changes. *(Verify: manual)*

### 8.2 Confirmation, deletion, selection, feedback

- **ADS-PAT-CONF-001** Confirm constructive actions only when irreversible, high wait, large service
  impact, or identity/payment risk; do not ask confirmations for every action. *(Verify: manual)*
- **ADS-PAT-CONF-002** Destructive actions (delete, wipe, remove) that cannot be undone require
  confirmation or an undo; destructive confirmations use danger styling and explicit wording, and
  inform what will be lost. *(Verify: manual)*
- **ADS-PAT-CONF-003** Never require confirmation for navigation, closing, or Back. Avoid
  unnecessary confirmations that desensitize users. *(Verify: manual)*
- **ADS-PAT-DEL-001** High-importance deletion uses a centered dialog stating what is deleted and
  that it cannot be restored; lower-importance deletion may use an action sheet or undo toast.
  *(Verify: manual)*
- **ADS-PAT-SEL-001** Single selection uses radio/check indicators; multi-selection shows selected
  state and order/count where order matters. Selection count and primary CTA have distinct visual
  hierarchy (count not presented as the CTA). *(Verify: manual)*
- **ADS-PAT-SEL-002** Select-all and editable selected lists are supported where selection exists;
  adding to a selection uses a subtle animation that respects reduced motion. *(Verify: manual)*
- **ADS-PAT-FB-001** Feedback appears for action results that are otherwise hard to perceive:
  inline validation, toast/snackbar for transient success/failure, banners for ongoing conditions.
  *(Verify: manual)*
- **ADS-PAT-FB-002** Motion/haptics are supplementary, never the only feedback; do not use haptics as
  the main indicator. Feedback announcements use polite live regions. *(Verify: manual)*
- **ADS-PAT-FB-003** Loading states never block navigation without explanation; errors are clear,
  actionable, and localized. *(Verify: manual)*

### 8.3 Context, hover, pointer, keyboard

- **ADS-PAT-HOVER-001** Hover affordances apply only on hover-capable devices; no action is
  available only on hover — provide keyboard and touch equivalents. *(Verify: gap)*
- **ADS-PAT-CONTEXT-001** Desktop pointer context menu opens on right-click/Shift+F10/Menu key;
  touch opens on long-press; menu is keyboard navigable and dismisses on Escape/outside click.
  *(Verify: manual)*
- **ADS-PAT-KEY-001** All interactive controls are keyboard reachable in DOM order; focus order is
  logical; roving focus is used in composite widgets (menus, lists, grids). *(Verify: gap)*
- **ADS-PAT-KEY-002** Enter/Space activate buttons; Escape dismisses overlays; Tab moves within
  modal traps; arrow keys navigate menus/filmstrips where applicable. *(Verify: manual)*
- **ADS-PAT-TOUCH-001** Touch targets are ≥44×44 CSS px on coarse pointers; fine-pointer dense
  controls are ≥24px (WCAG 2.2). Target size never shrinks when labels grow. *(Verify: gap)*
- **ADS-PAT-SCROLL-001** Scroll containers respect momentum/native scrolling, avoid nested scroll
  traps, and keep primary actions reachable without obscuring content. *(Verify: manual)*

### 8.4 Privacy and safety

- **ADS-PAT-PRIV-001** No presence dots, online rings, "last seen", typing state, or read receipts
  unless mutually opted in; no UI implying server-side plaintext. *(Verify: manual)*
- **ADS-PAT-PRIV-002** Encryption/security indicators are visible but not preachy: no modal per
  message, clear shield/E2EE labels where the handover specifies. *(Verify: manual)*
- **ADS-PAT-PRIV-003** Background privacy cover replaces content when the app is backgrounded;
  secrets and recovery codes are shown only on explicit flows with safe-area/keyboard handling.
  *(Verify: manual)*

---

## 9. Platform contracts

### 9.1 Tiers and input capability

- **[A] ADS-PLT-TIER-001** Layout tiers: phone `<768px`, tablet `768–1023px`, desktop `≥1024px`.
  *(Verify: manual)*
- **[A] ADS-PLT-INPUT-001** Interaction affordances are keyed to input capability (`hover: hover`,
  `pointer: coarse`/`fine`, keyboard presence), not only viewport: a tablet with trackpad/keyboard
  gets hover/keyboard rules; a touch laptop gets coarse-pointer targets. *(Verify: gap)*
- **[A] ADS-PLT-INPUT-002** Width chooses the shell; capability chooses hover/focus/context-menu/
  target rules. *(Verify: manual)*

### 9.2 Phone (`<768px`)

- **ADS-PLT-PHONE-001** Single-column stack: 56px header + content + bottom nav or composer; bottom
  nav 3–5 destinations (max 5). Safe areas respect `env(safe-area-inset-*)`. *(Verify: manual)*
- **ADS-PLT-PHONE-002** One view at a time; navigating list → detail pushes a full-screen view with
  Back; modal close uses X/Close. Virtual keyboard pushes composer/content up, keeping input above
  keyboard. *(Verify: manual)*
- **ADS-PLT-PHONE-003** Modals: LDSM fullscreen or sheet where appropriate; dialogs centered;
  incoming/pre-call and calls are full-screen per §13. *(Verify: manual)*
- **ADS-PLT-PHONE-004** Reference viewports: 390×844 portrait and 844×390 landscape. Landscape
  preserves access to call/control/safe areas without cropping content. *(Verify: gap)*

### 9.3 Tablet (`768–1023px`)

- **ADS-PLT-TAB-001** Wide/landscape tablet layouts use two-panel master/detail (list panel
  320–400px + flexible detail) with bottom navigation 3–5 items (max 5) following LDSM Bottom
  Navigation; portrait tablet uses the compact single-column mobile shell so panes are never
  squashed. Rail is not used at tablet. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-PLT-TAB-002** Selection, scroll position, and active surface survive rotation between the
  compact portrait shell and the wider landscape layout. *(Verify: auto:packages/app/tests/app.spec.js)*
- **ADS-PLT-TAB-003** Touch-first: 44px minimum targets; pointer/keyboard enhancements appear when
  the device reports hover/fine pointer/keyboard. *(Verify: gap)*
- **ADS-PLT-TAB-004** Modals/drawers use §9.5 matrix (centered popups, sheets where chosen, drawer
  in detail panel for room settings where specified). *(Verify: manual)*
- **ADS-PLT-TAB-005** Reference viewports: 834×1112 portrait and 1112×834 landscape. *(Verify: gap)*

### 9.4 Desktop (`≥1024px`)

- **ADS-PLT-DESK-001** Three-panel shell: 64px rail (icons + labels), 320–400px list panel
  (user-resizable), flexible detail panel; 16px gutter gaps; 12px pane radius; subtle pane shadow;
  no hard dividers between panes. *(Verify: gap)*
- **ADS-PLT-DESK-002** Minimum supported desktop target is 1024×600; below 1024px the shell falls
  back to tablet/mobile tiers. List panel is user-resizable within 320–400px. *(Verify: gap)*
- **ADS-PLT-DESK-003** Desktop is pointer/keyboard-first: hover states on interactive elements,
  focus-visible keyboard rings, context menus right-click, tooltips on hover/focus, no hover-only
  actions. *(Verify: gap)*
- **ADS-PLT-DESK-004** Desktop reference viewports: 1280×800 and 1920×1080. *(Verify: gap)*
- **ADS-PLT-DESK-005** Desktop drawers such as room settings are off-canvas right drawers within
  the detail panel, no scrim; keyboard reachable and dismissible with Escape. *(Verify: manual)*

### 9.5 Overlay and presentation matrix (normative)

| Surface | Phone | Tablet | Desktop |
|---|---|---|---|
| Popup dialog / confirmation | Centered dialog | Centered dialog (480–600px max) | Centered dialog (480–600px max) |
| Fullscreen modal | LDSM fullscreen | Centered or sheet per task | Centered dialog |
| Bottom sheet / action sheet | Bottom sheet | Sheet where chosen | Popover/centered dialog |
| Room settings | Fullscreen modal | Sheet | Off-canvas right drawer in detail panel, no scrim |
| Slash palette | Bottom sheet above keyboard | Drop-up above composer | Drop-up above composer |
| Context menu | Long-press | Long-press | Right-click |
| Hover bar | Not applicable | Hover available with pointer | Hover expected |
| Tooltips | Long-press/rely on label; optional | Hover/focus when pointer present | Hover/focus |
| Incoming/pre-call | Fullscreen | Centered Popup modal | Centered Popup modal |
| Active call | Full-window stage | Full-window stage | Full-window stage |
| Minimized call | Platform PiP (voice fallback banner) | Floating PiP bottom-right | Floating PiP bottom-right |

- **ADS-PLT-OVER-001** Implementations MUST follow this matrix; deviations are Overrides only if
  listed in the platform appendix. *(Verify: gap)*
- **ADS-PLT-OVER-002** Modal max width 480–600px on tablet/desktop; Popup dialog default 480px.
  *(Verify: auto:packages/design/tests/modal-layout.spec.js)*

### 9.6 Reference viewports and test coverage

- **ADS-PLT-VIEW-001** Canonical reference viewports for design and verification:
  phone `390×844` + `844×390`; tablet `834×1112` + `1112×834`; desktop `1280×800` + `1920×1080`.
  *(Verify: gap)*
- **ADS-PLT-VIEW-002** Existing automated projects remain `390×844`, `834×1112`, `1440×900`;
  missing landscape/large-desktop coverage is a gap, not a silent requirement change. *(Verify: gap)*

### 9.7 Platform chrome

- **ADS-PLT-OS-001** Platform rules remain toolkit-agnostic: layout, pointer, keyboard, focus, and
  dismiss conventions only; no invented OS-specific menu-bar/window-chrome rules. *(Verify: manual)*

---

## 10. Accessibility

Target: **WCAG 2.2 AA**.

- **ADS-A11Y-CONTRAST-001** Text contrast 4.5:1 (normal), 3:1 (large ≥24px or 18.66px bold);
  non-text UI/graphics 3:1. Do not rely on system colors for semantic meaning. *(Verify: gap)*
- **ADS-A11Y-FOCUS-001** Visible focus for keyboard/switch navigation: `2px solid var(--color-accent-500)`
  (or contrast-safe focus token on dark/call surfaces) with `2px` offset; focus rings never
  removed without an equally visible replacement. *(Verify: gap)*
- **ADS-A11Y-TARGET-001** Touch targets ≥44×44 CSS px on coarse pointers; fine-pointer controls
  ≥24×24 CSS px and spaced. *(Verify: gap)*
- **ADS-A11Y-MOTION-001** `prefers-reduced-motion: reduce` disables non-essential animation,
  transitions become instant, waveform/shimmer stop. *(Verify: gap)*
- **ADS-A11Y-COLOR-001** Color is never the only indicator; pair with icon, text, count, shape, or
  accessible state. *(Verify: manual)*
- **ADS-A11Y-SEM-001** Custom elements expose appropriate roles/states/names; dialogs use dialog
  semantics and focus trapping; menus/lists/grids use roving focus where applicable; unlabeled icons
  are not exposed to AT. *(Verify: gap)*
- **ADS-A11Y-SEM-002** Live regions announce errors, toasts, incoming messages/calls, participant
  changes; announcements are polite unless urgent; do not spam speaker changes in grid calls.
  *(Verify: gap)*
- **ADS-A11Y-FORM-001** Forms have visible/programmatic labels, inline errors tied through
  `aria-describedby`/`aria-invalid`, and errors announced. *(Verify: manual)*
- **ADS-A11Y-KEY-001** All actions reachable by keyboard; focus visible; no keyboard traps; focus
  restored after dialogs/menus; Escape cancels/dismisses where allowed. *(Verify: gap)*
- **ADS-A11Y-REFLOW-001** Content reflows at 320px width / 200% zoom without loss of function or
  horizontal scrolling (except intentionally 2D content like video stages). *(Verify: manual)*
- **ADS-A11Y-HIDDEN-001** `[hidden]` is honored (`display:none`) and is not overridden by component
  layout CSS; hidden controls are removed from the accessibility tree. *(Verify: gap)*
- **ADS-A11Y-LANG-001** Text expansion and localization: English, Japanese, Korean, Chinese, Thai;
  controls accommodate longer strings without truncating critical labels. *(Verify: manual)*
- **ADS-A11Y-AXE-001** Gallery and app pages MUST pass automated axe checks for interactive
  surfaces (currently `packages/design/tests/modal-axe.spec.js`, `axe.spec.js`); new surfaces add
  equivalent coverage. *(Verify: gap)*

---

## 11. Content and copy

- **ADS-CNT-TONE-001** Tone is clear, calm, privacy-respecting, and never preachy or alarmist.
  Encryption is stated positively, not as a warning per action. *(Verify: manual)*
- **ADS-CNT-LABEL-001** Buttons/links use action-oriented verbs; destructive labels state exactly
  what will happen ("Delete room", "Delete account"); no vague "OK" for destructive flows.
  *(Verify: manual)*
- **ADS-CNT-LABEL-002** Button labels are concise; allow expansion for translations; do not wrap
  primary actions into ellipsis at supported widths. *(Verify: manual)*
- **ADS-CNT-CONFIRM-001** Irreversible confirmation copy names the object and consequence; typed
  confirmation uses the exact word shown (e.g. DELETE). *(Verify: manual)*
- **ADS-CNT-ERROR-001** Errors say what happened and what to do next; avoid blaming the user or
  leaking secrets/stack traces. *(Verify: manual)*
- **ADS-CNT-TIME-001** Timestamps use relative text with absolute value available; durations use
  compact readable formats. Short call timers use monospace tabular numerals. *(Verify: manual)*
- **ADS-CNT-I18N-001** All user-visible strings are localized; no concatenated English fragments;
  pluralization and name interpolation use the i18n layer. *(Verify: manual)*
- **ADS-CNT-PRIV-001** Copy never claims plaintext/read state the client cannot guarantee; no
  presence/read-receipt wording outside mutual opt-in. *(Verify: manual)*

---

## 12. Atoll extensions beyond LDSM

These domains have no LDSM component pattern and are specified as Atoll extensions. They still obey
the foundation, accessibility, platform, and interaction rules above.

### 12.1 Settings, curation, sessions, notifications

- **ADS-EXT-CUR-001** Curation surfaces (media grid, document list, link list, viewer/detail)
  follow the list/grid/interaction rules, support keyboard and touch, and use empty/error/loading
  states. *(Verify: manual)*
- **ADS-EXT-SET-001** Settings group related preferences by section, use switches/radios/selects
  per form rules, persist explicit choices, and place sign-out/destructive items last.
  *(Verify: manual)*
- **ADS-EXT-SES-001** Session list/create/strip/bar/full follow the handover and active call state
  sync. The expanded full session view is an immersive stage above the shell: a full-screen sheet
  on compact/mobile layouts and a large centered dark overlay with scrim on desktop/tablet, with
  dialog semantics, focus containment/restoration, Escape/minimize handling, and safe-area-aware
  header and footer. Its participant stage follows the call-grid rules (container-width columns,
  equal 4:3 tiles below 600px / 16:9 tiles at or above 600px, 8px gaps, 12px radii, centered
  incomplete rows, avatar/name/mic fallback tiles, never black video tiles) and the focus view uses
  a large main participant plus a 16:9 filmstrip with pin/speaker updates. Authorized admins (room
  owner, Discord-mode moderator, or session creator) can close a persistent hangout from the full
  view and the Sessions list; a confirmation dialog explains that closing removes it for everyone
  and disconnects participants, and the server publishes `session.deleted` teardown. *(Verify: auto:packages/app/tests/app.spec.js, packages/app/tests/axe.spec.js, packages/app/tests/permissions.test.js, packages/app/tests/comms.test.js)*
- **ADS-EXT-NOTIF-001** In-app banners, permission prompts, and notification host surfaces use
  live regions, never cover controls, and respect reduced motion. *(Verify: manual)*
- **ADS-EXT-READ-001** Read-aloud/transcription controls use the same icon/button semantics and
  never auto-play audio without user action. *(Verify: manual)*

### 12.2 Extensions and plugins

- **ADS-EXT-PLUG-001** Extension UI composes `ui-*` primitives and shared tokens; extensions add
  components under `packages/app/src/extensions/<ext>/components`, not `packages/ui`. *(Verify: gap)*
- **ADS-EXT-PLUG-002** Plugin-provided surfaces follow the same shell/navigation/dialog/focus rules;
  no bespoke chrome or token overrides; sandbox/security rules are owned by the plugin spec.
  *(Verify: manual)*
- **ADS-EXT-PLUG-003** Any plugin-rendered strings are escaped and localized as the host allows;
  plugin settings use the settings shell pattern. *(Verify: manual)*

### 12.3 Wallpaper, notifications, auth

- **ADS-EXT-WALL-001** Wallpaper picker previews the selected wallpaper in context; destructive/
  clear actions follow danger rules; selection persists only while the picker is open. *(Verify: manual)*
- **ADS-EXT-AUTH-001** Auth/recovery flows use clear step hierarchy, code-copy affordances, and
  never display secrets after leaving the explicit flow. Keyboard/safe-area behavior follows
  platform rules. *(Verify: manual)*

---

## 13. Calls extension

Calls are a first-class Atoll extension (`ADS-CAL-*`). LDSM has no call pattern; these rules keep
LDSM's principles (clear start/end, predictable controls, forced clarity, safe restriction, feedback)
and define a modern experience for phone, tablet, and desktop.

### 13.1 Surfaces and scope

- **ADS-CAL-SCOPE-001** The calls experience covers: pre-call preview, incoming call, active 1:1
  and group calls (voice and video), minimized/PiP, and call history, across phone/tablet/desktop.
  *(Verify: gap)*
- **ADS-CAL-SCOPE-002** Screen-reader/state coverage: connecting, reconnecting, waiting for others,
  media denied/no device, camera off/avatar fallback, participant join/leave, and call end/error.
  Screen share, background blur, reactions, raise hand, captions, recording are deferred.
  *(Verify: gap)*

### 13.2 Pre-call and incoming call

- **ADS-CAL-PRE-001** Pre-call shows room identity (avatar/name), call type (voice/video), and
  toggle controls for mic, speaker (phone where applicable), camera, plus flip camera when the video
  preview is active. Primary Call and secondary Cancel actions follow button rules. *(Verify: gap)*
- **ADS-CAL-PRE-002** Pre-call is a full-screen modal on phone and a centered Popup-style dialog
  (480–600px) on tablet/desktop. Required permissions are requested on first toggle/use and failure
  is explained inline. *(Verify: manual)*
- **ADS-CAL-INC-001** Incoming call is a full-screen screen on phone and a centered Popup-style
  modal on tablet/desktop: caller avatar/name, room name/context, call type, Decline (danger,
  `end-call`, red), Accept (brand accent, `phone-calling`), and optional Message action. Buttons
  have visible labels and minimum 48px targets. *(Verify: gap)*
- **ADS-CAL-INC-002** Incoming ringtone respects silent/vibrate; auto-decline timeout 30s; accept/
  decline outcomes are announced and leave no stuck modal. *(Verify: manual)*
- **ADS-CAL-INC-003** Group incoming copy uses the room name plus participant summary/count
  (e.g. "Alice + 3 others") rather than a single caller name. *(Verify: manual)*

### 13.3 Active call stage and device tiers

- **ADS-CAL-STAGE-001** An active call enters a **full-window immersive stage** on phone, tablet,
  and desktop, covering the app shell; safe areas are respected; minimize collapses to PiP and
  restores the shell. *(Verify: gap)*
- **ADS-CAL-STAGE-002** Rotation/resize preserves call state, layout mode, focus/pin, and
  participant order; it never drops or rejoins the call. *(Verify: manual)*
- **ADS-CAL-STAGE-003** Active call surfaces are always-dark for video calls via the call palette
  tokens, independent of app theme; voice calls and history use the app theme. *(Verify: gap)*
- **ADS-CAL-STAGE-004** Chrome: top bar shows room/call identity, participant count (group), and
  duration; bottom-centered controls; no app navigation inside the call stage. *(Verify: gap)*

#### 1:1 video

- **ADS-CAL-VID-001** 1:1 video is symmetric on both sides: the **remote** participant fills the
  stage edge-to-edge (`object-fit: cover`, no padded card, no letterboxing); the **local** self-view
  is a top-right PiP. *(Verify: gap)*
- **ADS-CAL-VID-002** Self-view PiP is ~100×150 CSS px scaled by tier, rounded rectangle, mirrored
  preview, inside safe areas; fixed top-right on phone; draggable with corner-snap on tablet/desktop.
  Camera off shows the local avatar/off state, not a hidden or black PiP. *(Verify: gap)*
- **ADS-CAL-VID-003** Remote camera-off shows the remote avatar/name state, never a black video
  rectangle. *(Verify: manual)*

#### 1:1 voice

- **ADS-CAL-VOICE-001** 1:1 voice shows a centered large avatar (~160px), participant name,
  duration, and speaking waveform; animation is disabled/static under reduced motion. Controls are
  persistently visible (voice does not auto-hide chrome). *(Verify: gap)*

### 13.4 Group calls

#### Grid and ordering

- **ADS-CAL-GRP-001** Group call grid is the default. Columns derive from **stage width** and
  participant count including self:
  - `<600px` stage: 3 participants → 2 columns with the incomplete final row centered; 4 → 2×2;
    5–6 → 2×3 with incomplete row centered.
  - `≥600px` stage: 3 → 3 columns one row; 4 → 2×2; 5–6 → 3×2 with incomplete row centered.
  Tiles are equal size; centre incomplete rows without stretching. Mesh cap is 6 (layout defined
  through 9 as future headroom). *(Verify: gap)*
- **ADS-CAL-GRP-002** Tiles are 4:3 under 600px stage width and 16:9 at/above 600px; gaps 8px;
  radius 12px; grids center with a 1440px maximum width; tablet/desktop have 16px outer gutters.
  *(Verify: gap)*
- **ADS-CAL-GRP-003** Tile content: video uses `object-fit: cover` (faces centered); camera-off
  or audio-only participants show avatar tiles, never black. Every tile always shows a name label
  bottom-left and mic-status icon bottom-right with an accessible name; these overlays stay visible
  when call chrome hides. *(Verify: gap)*
- **ADS-CAL-GRP-004** Participant order is stable join order; speaking never reorders; joiners
  append; leavers are removed without reshuffling existing tiles. *(Verify: gap)*
- **ADS-CAL-GRP-005** Self appears as a normal tile labelled "You" in grid mode (mirrored when
  video), and as the top-right self-view PiP in focus mode; camera-off shows avatar fallback.
  *(Verify: gap)*
- **ADS-CAL-GRP-006** Active-speaker indication is a 2px accent ring plus a static speaking state
  with ~1s hysteresis; color is never the only signal (accessible state says "speaking"); in grid
  mode speaking never moves or resizes tiles. *(Verify: gap)*
- **ADS-CAL-GRP-007** Incomplete final rows center at equal tile size; grid columns respond to the
  actual call-stage container width (container query or equivalent), not device labels. *(Verify: gap)*

#### Focus view and filmstrip

- **ADS-CAL-GRP-008** Focus view shows a large main participant (`object-fit: cover`) plus a
  horizontal scrollable filmstrip of the remaining participants including self. Filmstrip stays
  visible as content; control chrome still follows auto-hide rules. Tapping/clicking/Enter on a
  grid tile or filmstrip tile promotes it. Grid/Focus toggle returns to the grid. *(Verify: gap)*
- **ADS-CAL-GRP-009** With no manual pin, the main tile follows the active speaker with ~1s
  hysteresis; a manual pin locks it until unpinned; if the pinned/main participant leaves, fall
  back to active speaker, then first remaining participant — never blank. Focus/pin changes are
  announced politely. *(Verify: gap)*
- **ADS-CAL-GRP-010** Filmstrip thumbnails are 16:9 (~120×68 on tablet/desktop; touch targets
  ≥44px), keyboard navigable (Tab into strip, arrows/Home/End, Enter/Space promotes); participants
  expose accessible list-item names including muted/speaking state. *(Verify: gap)*
- **ADS-CAL-GRP-011** In focus mode self appears as the top-right PiP when it is not the main tile;
  when self is main its preview is mirrored. *(Verify: manual)*

#### Group voice

- **ADS-CAL-GRP-012** Group voice uses the same grid columns/aspect rules with avatar tiles:
  avatar, name, mic-off indicator, active-speaker ring. No video/self PiP exists in voice grid.
  Controls stay persistently visible on every device. *(Verify: gap)*

#### Group states

- **ADS-CAL-GRP-013** Waiting-for-others shows a room identity panel (avatar/name), not an empty
  black grid; reconnecting shows an inline pill/banner without clearing tiles. *(Verify: manual)*
- **ADS-CAL-GRP-014** Participant join/leave uses a brief insertion/removal (instant under reduced
  motion); no tile flicker or full-grid reload; existing tile relative order is preserved.
  *(Verify: manual)*

### 13.5 Chrome auto-hide

- **ADS-CAL-CHROME-001** On active **video** calls the top info bar and bottom control bar fade out
  after 3 seconds of inactivity and return immediately on any touch, pointer move/click, or key
  press. *(Verify: gap)*
- **ADS-CAL-CHROME-002** Chrome MUST NOT hide while a control has keyboard focus, while a menu/
  sheet is open, under screen-reader focus, or during connecting/reconnecting/error states. Voice
  calls keep persistent chrome. *(Verify: gap)*
- **ADS-CAL-CHROME-003** On pointer-capable desktop, the pointer hides with idle chrome over the
  video stage and returns on movement. Reduced motion makes hide/show instant without animation.
  *(Verify: gap)*

### 13.6 Call controls, buttons, and icons

- **ADS-CAL-CTL-001** Available controls:
  - All calls: mic toggle, camera toggle (also in voice calls to upgrade), minimize to PiP where
    supported, end call.
  - Phone only: speaker toggle.
  - Phone/tablet with multiple cameras and active video: flip camera.
  - Group video: Grid/Focus view toggle in the top bar.
  - Deferred: reactions, raise hand, screen share, captions, recording. *(Verify: gap)*
- **ADS-CAL-CTL-002** Control order is fixed left-to-right: `[Mic] [Speaker*] [Camera] [Flip*]` —
  16px group gap — `[Minimize]` — wider separation — `[End call]` trailing. Omit inapplicable
  controls (desktop: `[Mic] [Camera] … [Minimize] [End]`). End call is always rightmost and
  visually separated. *(Verify: gap)*
- **ADS-CAL-CTL-003** If future controls exceed the phone bar, overflow moves to a top-bar More
  sheet; controls never shrink below their minimum target. *(Verify: manual)*
- **ADS-CAL-CTL-004** Call button visual system: 48×48 circular controls with 24px glyph on all
  devices; dark translucent neutral surface + white icon; hover/pressed/focus-visible states;
  toggled-off states (muted, camera off, speaker off) invert to a solid white surface with dark
  icon and crossed glyph; end call is the only danger-red control; temporarily unavailable controls
  are dimmed with an accessible reason; hit area never below 44px on touch. *(Verify: gap)*
- **ADS-CAL-CTL-005** Icon map (Solar only):
  - mic on/off `microphone` / `muted`
  - camera on/off `videocamera` / `videocamera-off`
  - speaker on/off `volume-loud` / `volume-cross`
  - flip camera `camera-rotate`
  - minimize to PiP `pip`
  - end call `end-call`
  - grid view `grid-2x2`
  - focus view `user-speak-rounded`
  - participant mic badge `microphone` / `muted`
  - history redial voice `phone-calling`, video `videocamera`
  *(Verify: gap)*
- **ADS-CAL-CTL-006** Every call button has a localized accessible name and a tooltip on
  hover/focus for pointer-capable devices; toggles expose `aria-pressed`; state is never conveyed
  by color or icon alone. *(Verify: gap)*
- **ADS-CAL-CTL-007** Pre-call: 48px circular mic/speaker/camera (+ flip when video preview active)
  toggles with secondary Cancel and primary Call text buttons. *(Verify: gap)*
- **ADS-CAL-CTL-008** Incoming: large Decline (danger red `end-call`, phone-down) and Accept (brand
  accent `phone-calling`) circle buttons with visible text labels; Message as text button below.
  *(Verify: gap)*
- **ADS-CAL-CTL-009** PiP: mute (`microphone`/`muted`), expand (`maximize`), end (`end-call`, red)
  with same semantics, revealed on pointer hover/tap, keyboard focusable; visuals ~32px with ≥44px
  touch hit regions. *(Verify: gap)*
- **ADS-CAL-CTL-010** History redial is a trailing icon button using the voice/video icon above and
  a localized label ("Call Alice"). *(Verify: gap)*

### 13.7 Minimized call (PiP)

- **ADS-CAL-PIP-001** On tablet/desktop the minimized call is a draggable floating window defaulting
  bottom-right (distinct from top-right self-view), ~200×120 scaled by tier, with name/duration
  overlay and mute/expand/end controls. It stays above the shell and respects safe areas.
  *(Verify: gap)*
- **ADS-CAL-PIP-002** Phone minimizes to native platform PiP where available; voice calls fall
  back to the compact in-app call banner. Expanding from PiP restores the full-window stage with
  prior focus/pin/order. *(Verify: gap)*

### 13.8 Call accessibility and feedback

- **ADS-CAL-A11Y-001** All call controls expose localized names, pressed state, and disabled
  reasons; call state changes (incoming, connecting, reconnecting, ended, media denied) are
  announced appropriately. *(Verify: gap)*
- **ADS-CAL-A11Y-002** Participant grid is exposed as a labelled list; each tile exposes name +
  muted/speaking state; focus/pin changes use polite live regions; grid mode does not announce every
  speaker change. *(Verify: gap)*
- **ADS-CAL-A11Y-003** Call controls are keyboard reachable and operable; modal call screens trap
  focus within the active call stage until minimized/ended; safe-area/focus-visible rings are never
  hidden by auto-hide. *(Verify: gap)*
- **ADS-CAL-A11Y-004** Call audio/video status never depends on color alone; media denied/no-device
  errors state the reason and next step. *(Verify: manual)*

---

## 14. Coralite implementation conformance

These rules summarize the binding authoring constraints from [`AGENTS.md`](../../AGENTS.md); if this
section and `AGENTS.md` ever diverge, `AGENTS.md` owns the authoring rule and this section must be
corrected.

- **ADS-IMP-TPL-001** Component `<template>` content uses flat `{{ token }}` placeholders only: no
  JavaScript expressions, no dot notation, no inline event handlers. All derived UI logic lives in
  synchronous `getters` (`({ state }) => ...`). *(Verify: manual)*
- **ADS-IMP-SER-001** The `export function client()` block is serialized into browser runtime code:
  no top-level static imports or outer module variables may be closed over. Use dynamic
  `await import(...)` inside `client()`/`server()`. *(Verify: manual)*
- **ADS-IMP-CSS-001** Lazy dependency stylesheets (`.css`) are loaded dynamically inside `client()`
  via `await import('...css', { signal })` — never top-level static import or inside `server()`.
  *(Verify: manual)*
- **ADS-IMP-ATTR-001** Component attributes support `String`, `Number`, and `Boolean` primitives
  only; Array/Object attributes are blocked. Complex state initializes in `server()` or `state`.
  *(Verify: gap)*
- **ADS-IMP-API-001** Components export top-level named functions/consts: `server`, `client`,
  `onError`, `attributes`, `getters`, `style`, `slots`, `provide`, `consume`, `formControl`,
  `listStrategy`; pages export `paths`, `meta`, `style`, `provide`, etc. Legacy `defineComponent`/
  `definePage` is compatibility-only. *(Verify: gap)*
- **ADS-IMP-CONTEXT-001** Do not defensively guard framework-guaranteed context keys or test
  `typeof window` in `client()`/`server()`. Target elements locally via `refs('name')` and pass
  `{ signal }` to every `addEventListener`. *(Verify: manual)*
- **ADS-IMP-ENC-001** Pages consume custom elements only; they do not reach into component
  internals. Standard semantic HTML is used for static document structure. *(Verify: manual)*
- **ADS-IMP-REUSE-001** Reuse `ui-*` primitives / existing components before creating new ones.
  Author a new primitive only when generic, domain-free, attribute/slot driven, and reused by at
  least two surfaces/extensions. Domain components belong in
  `packages/app/src/extensions/<ext>/components`, not `packages/ui`. *(Verify: gap)*
- **ADS-IMP-REG-001** Every new component MUST be registered in `packages/app/coralite.config.js`;
  the build does not discover new files automatically. *(Verify: manual)*
- **ADS-IMP-NAME-001** BEM-ish naming conventions: layout `l-*`, shared components `c-*`, utilities
  `u-*`, app primitives `ui-*`; modifiers `--*`, elements `__*`. Do not introduce a second naming
  scheme. *(Verify: manual)*

---

## 15. Assurance and traceability

### 15.1 Verification map

| Requirement family | Primary verification |
|---|---|
| Modal anatomy (Popup) | `packages/design/tests/modal-layout.spec.js` (geometry, typed confirm, actions, drawer/nested) |
| Modal/dialog accessibility | `packages/design/tests/modal-axe.spec.js` |
| App/page axe coverage | `packages/app/tests/axe.spec.js` (light theme only) |
| Design gallery screenshots/states | `packages/design/tests/screens.spec.js` + `packages/design/src/pages` |
| Call layout logic | `packages/app/tests/call-layout.test.js` (1:1 vs group/voice/video selection, basic focus order) |
| RTL/logical CSS | `packages/app/tests/rtl-logical.test.js` (app source only) |
| Settings sections | `packages/app/tests/settings-sections.test.js` |
| Visual review | manual against §4–§13 |

### 15.2 Gaps and findings

- **ADS-ASSUR-001** Any known deviation from a MUST/SHOULD is recorded in
  [`atoll-design-gaps.md`](atoll-design-gaps.md) with requirement IDs, severity, evidence, user
  impact, and follow-up. *(Verify: manual)*
- **ADS-ASSUR-002** A requirement with no automated check does not become optional; it is tagged
  `manual` until a test covers it. *(Verify: manual)*
- **ADS-ASSUR-003** The gap register is refreshed when the underlying implementation changes; it is
  not normative. *(Verify: manual)*

---

## 16. LDSM coverage appendix

Base URL for all pages: `https://designsystem.line.me` (paths shown). Baseline: LDSM v3.5 public
snapshot retrieved 2026-12-25. See §18 for the audit and limits.

### 16.1 Foundation

| Page | Path | Disposition | Spec refs / note |
|---|---|---|---|
| LINE Color Guide | `/LDSM/foundation/color/line-color-guide-ex-en` | Extend | Atoll palette overwrites LINE brand colors; semantic roles retained (ADS-FND-COL) |
| Rainbow Color | `/LDSM/foundation/color/rainbow-color-ex-en` | Override | Atoll uses locked token families + semantic tokens, not LINE rainbow states (ADS-FND-COL-001) |
| Color Usage | `/LDSM/foundation/color/color-usage-guide-ex-en` | Adopt | Token usage/semantic roles (ADS-FND-TKN, ADS-FND-COL) |
| LINE Semantic Colors | `/LDSM/foundation/color/line-semantic-colors-ex-en` | Extend | Atoll danger/success/warning/info + accent-warm, contrast-safe text tokens (ADS-FND-COL) |
| Color Contrast | `/LDSM/foundation/color/text-legibility-ex-en` | Adopt | WCAG 2.2 AA in ADS-A11Y-CONTRAST-001 |
| Icon Guideline | `/LDSM/foundation/iconography/iconography-ex-en` | Extend | Solar icon set replaces LINE icons; registration/semantic one-to-one rules (ADS-FND-ICO) |
| Object Graphic | `/LDSM/foundation/graphic-ex-en` | N/A | Atoll uses no illustrated object-graphic system in v1 |
| Character Graphic | `/LDSM/foundation/character-ex-en` | N/A | No mascot/character graphics in Atoll |
| Typography | `/LDSM/foundation/typography-ex-en` | Extend | System fonts + 12px minimum adopted; Atoll concrete scale/weights (ADS-FND-TYP) |
| Layout | `/LDSM/foundation/layout-ex-en` | Extend | 16px margins/guides mapped to phone; tablet/desktop rules in §9 (ADS-FND-LAY, ADS-PLT) |

### 16.2 Components

| Page | Path | Disposition | Spec refs / note |
|---|---|---|---|
| Badge | `/LDSM/components/badge-ex-en` | Adopt | `ui-badge`; text/count not color-only (ADS-ELM-DISP-002) |
| Banner | `/LDSM/components/banner-ex-en` | Adopt | Banners/in-app notices (ADS-CMP-NOTIFY-001) |
| Bottom Navigation | `/LDSM/components/bottom_navigation-ex-en` | Extend | Phone/tablet bottom nav 3–5, max 5; desktop uses rail override (ADS-PLT-DESK-001, ADS-PLT-TAB-001) |
| Bottom Sheet | `/LDSM/components/bottom_sheet-ex-en` | Extend | `ui-sheet`; 14px radius, handlebar, modal/interactive, sheet heights; per-device matrix §9.5 (ADS-CMP-FULL, ADS-ELM-OVR-004) |
| Box Button | `/LDSM/components/box-button-ex-en` | Adopt | Primary/secondary/danger buttons (ADS-ELM-BUTTON) |
| Capsule Button | `/LDSM/components/capsule-button-ex-en` | Extend | Composer pill/chip action shapes use token radii (ADS-CMP-SHELL-004) |
| Floating Action Button | `/LDSM/components/fab-ex-en` | N/A | Atoll v1 has no FAB surface; primary actions live in header/rail/composer |
| Icon button | `/LDSM/components/icon-button-ex-en` | Adopt | `.c-btn--icon`/icon button rules + 44px target (ADS-ELM-BUTTON-003, ADS-A11Y-TARGET) |
| Text Button | `/LDSM/components/text-button-ex-en` | Adopt | Ghost/text actions in dialogs/lists (ADS-ELM-BUTTON) |
| Chips | `/LDSM/components/chips-ex-en` | Adopt | `ui-chip`, removable action (ADS-ELM-DISP-002) |
| Checkbox | `/LDSM/components/checkbox-ex-en` | Adopt | `ui-checkbox` form rules (ADS-ELM-FORM) |
| Checkmark | `/LDSM/components/checkmark-ex-en` | N/A | Standalone checkmark control not used; success uses `check-circle`/text |
| Radio Button | `/LDSM/components/radiobutton-ex-en` | Adopt | `ui-radio` (ADS-ELM-FORM) |
| Slider | `/LDSM/components/slider-ex-en` | Adopt | `ui-slider` (ADS-ELM-FORM) |
| Switch | `/LDSM/components/switch-ex-en` | Adopt | `ui-switch` (ADS-ELM-FORM) |
| Snackbar | `/LDSM/components/snackbar-ex-en` | Extend | Atoll toast/banner feedback (ADS-ELM-OVR-003, ADS-PAT-FB-001) |
| Toast Overlay | `/LDSM/components/toast-ex-en` | Extend | `ui-toast`; 0.5s fade-out, live region, reduced motion (ADS-ELM-OVR-003) |
| Tooltip | `/LDSM/components/tooltip-ex-en` | Adopt | `ui-tooltip` (ADS-ELM-OVR-002) |
| Empty | `/LDSM/components/empty-ex-en` | Adopt | empty-state pattern (ADS-ELM-STATE-001) |
| Inputs | `/LDSM/components/input-ex-en` | Extend | Atoll inputs/text fields/search/select/textarea + label/error rules (ADS-ELM-FORM) |
| List Header | `/LDSM/components/list_header-ex-en` | Adopt | Group/section headers for lists (ADS-ELM-DISP-004) |
| Page Indicator | `/LDSM/components/pagination-ex-en` | N/A | No pagination dots control in Atoll v1 |
| Popup | `/LDSM/components/popup-ex-en` | Adopt | Atoll centered dialog adopts LDSM Popup rules (ADS-CMP-MODAL) |
| Profile | `/LDSM/components/profile-ex-en` | Adopt | `ui-profile`/`ui-profile-group`; no presence rings (ADS-ELM-DISP-001) |
| Progress Indicator | `/LDSM/components/progress_indicator-ex-en` | Adopt | `ui-progress`/progress ring (ADS-ELM-DISP-006) |
| Search Bar | `/LDSM/components/search-bar-ex-en` | Adopt | `ui-search-bar` (ADS-ELM-FORM-004) |
| Spinner | `/LDSM/components/spinner-ex-en` | Adopt | `ui-spinner` (ADS-ELM-DISP-006) |
| Tabs | `/LDSM/components/tabs-ex-en` | N/A | No tabbed surface in Atoll v1 (settings use list/sections) |
| Top Navigation | `/LDSM/components/top_navigation-ex-en` | Extend | Headers/back-close/nav patterns; call top bar auto-hide override (§13) (ADS-CMP-SHELL-003, ADS-PAT-NAV-002) |
| Video Player | `/LDSM/components/video-player-ex-en` | Extend | Curation media viewer video playback follows native/accessible controls (ADS-CMP-CURATION-001) |
| Card | `/LDSM/components/card-ex-en` | Adopt | `ui-card` (ADS-ELM-DISP-003) |
| Image Grid | `/LDSM/components/image_grid-ex-en` | Extend | Curation media grid (ADS-CMP-CURATION-001) |
| List | `/LDSM/components/list-ex-en` | Adopt | `ui-list-item` / list patterns (ADS-ELM-DISP-004) |
| Flex Message | `/LDSM/components/chatroom-component/flexmessage-ex-en` | N/A | LINE chat flex-message type has no Atoll equivalent |
| Tag | `/LDSM/components/tag` | Unavailable | Internal-only page (403); no rules invented |
| Toolbar | `/LDSM/components/toolbar` | Unavailable | Internal-only page (403); no rules invented |

### 16.3 UX guidelines

| Page | Path | Disposition | Spec refs / note |
|---|---|---|---|
| Confirmation | `/LDSM/ux/confirmation-ex-en` | Adopt | ADS-PAT-CONF |
| Delete | `/LDSM/ux/delete-ex-en` | Extend | ADS-PAT-CONF-002, ADS-PAT-DEL-001; typed DELETE confirmation added |
| Share | `/LDSM/ux/share-ex-en` | Extend | Invite/share/copy-link flows under ADS-CMP-ROOM, ADS-CNT |
| Select | `/LDSM/ux/selection-ex-en` | Extend | ADS-PAT-SEL |
| Feedback | `/LDSM/ux/feedback-ex-en` | Adopt | ADS-PAT-FB; toast/banner/motion/haptic principles |
| Modal | `/LDSM/ux/modal-ex-en` | Extend | Phone LDSM modal criteria/fullscreen/sheet/X vs Back adopted; tablet/desktop Override matrix in §9.5 (ADS-CMP-FULL, ADS-CMP-MODAL) |
| Navigation | `/LDSM/ux/navigation-ex-en` | Extend | Bottom nav 3–5, back/close/upward rules; desktop rail override (ADS-PAT-NAV) |
| Easing | `/LDSM/ux/easing-en` | Extend | Public page body empty (video-only). Atoll adopts own easing tokens for fades; no invented LDSM values (ADS-FND-MOT) |
| LINE Spring | `/LDSM/ux/line-spring-en` | Adopt | Values recovered from LDSM detail bundle: 0.6/0.7/0.8 damping, Android factor/strength pairs, 330ms reference (ADS-FND-MOT-002) |

### 16.4 Case Studies (non-normative references)

| Page | Path | Disposition | Note |
|---|---|---|---|
| Home | `/LDSM/case-studies/home-ex-en` | N/A | Non-normative example |
| Chats | `/LDSM/case-studies/chats-ex-en` | N/A | Non-normative example |
| Keep | `/LDSM/case-studies/keep-ex-en` | N/A | Non-normative example |
| LINE VOOM (timeline) | `/LDSM/case-studies/timeline-ex-en` | N/A | Non-normative example |
| LINE New Design | `/LDSM/case-studies/new-design-ex-en` | N/A | Non-normative example |
| LINE OpenChat | `/LDSM/case-studies/openchat-ex-en` | N/A | Non-normative example |

### 16.5 Unavailable internal-only LDSM pages

These 16 logical pages were enumerated from LDSM nav metadata but returned 403 in every locale and
every page-data/HTML probe. They are listed for completeness only; no rules are invented and they
create no Atoll gaps.

| Page | Internal path | Evidence |
|---|---|---|
| Tag | `/LDSM/components/tag` | nav metadata; 403 |
| Toolbar | `/LDSM/components/toolbar` | nav metadata; 403 |
| Graphic Guideline | `/LDSM/foundation/graphiclibrary` | nav metadata; 403 |
| Icon Library | `/LDSM/foundation/iconography/icon-library` | nav metadata; 403 |
| Accessibility Checklist | `/LDSM/ux/accessibility` | nav metadata; 403 |
| Add | `/LDSM/ux/add` | nav metadata; 403 |
| Edit | `/LDSM/ux/edit` | nav metadata; 403 |
| Landscape | `/LDSM/ux/landscape` | nav metadata; 403 |
| Large screen | `/LDSM/ux/largescreen` | nav metadata; 403 |
| Multimedia | `/LDSM/ux/multimedia` | nav metadata; 403 |
| Onboarding | `/LDSM/ux/onboarding` | nav metadata; 403 |
| Search | `/LDSM/ux/search` | nav metadata; 403 |
| About Figma Library | `/LDSM/how-to-use/figma-library/about` | nav metadata; 403 |
| Importing Figma Library | `/LDSM/how-to-use/figma-library/importing` | nav metadata; 403 |
| Using Component Library | `/LDSM/how-to-use/figma-library/using-component` | nav metadata; 403 |
| Using Template | `/LDSM/how-to-use/figma-library/using-template` | nav metadata; 403 |

### 16.6 Public overview pages

| Page | Path | Disposition |
|---|---|---|
| LDSM landing | `/LDSM` | Non-normative overview |
| Foundation overview | `/LDSM/foundation` | Non-normative overview |
| Components overview | `/LDSM/components` | Non-normative overview |
| UX overview | `/LDSM/ux` | Non-normative overview |
| Case Studies overview | `/LDSM/case-studies` | Non-normative overview |

### 16.7 Non-English public duplicates

| Page | Korean/Japanese path | Use |
|---|---|---|
| Popup (ko) | `/LDSM/components/popup-ex-ko` | Clarifies translation of the English Popup rule; no separate requirements |
| Easing (ja/ko) | `/LDSM/ux/easing-ja`, `/LDSM/ux/easing-ko` | Same empty-body limitation as English; no separate requirements |
| LINE Spring (ja/ko) | `/LDSM/ux/line-spring-ja`, `/LDSM/ux/line-spring-ko` | Same recovered values; no separate requirements |

---

## 17. Deferred and future annex

This annex is non-normative. Items marked `[DEFERRED]` in the handover are excluded from current
MUST/SHOULD conformance and do not create gaps unless an active surface claims them.

- `[DEFERRED]` Handover §4.10.2 permission prompt.
- `[DEFERRED]` Screen sharing, background blur, call reactions/raise hand/captions/recording.
- `[DEFERRED]` Tabbed navigation, pagination dots, FAB surfaces.
- `[DEFERRED]` Machine-readable requirement registry (defer until tests consume it).
- `[DEFERRED]` Modernizing the 75 domain components currently living in `packages/ui/components`
  into app extension components (currently a tracked gap, not a new feature).

---

## 18. Source snapshot and limitations

### 18.1 Audit summary

- LDSM nav universe: **267 records → 75 logical pages**.
- **59 accessible logical pages** (34 components, 10 foundation, 9 UX, 6 Case Studies) with **64
  public detail records** including non-English duplicates; plus **5 overview pages**, **9 static
  query JSONs**, and site JS chunks containing embedded simulator/code examples.
- Collected research corpus: 78 valid JSONs (64 detail records + 5 overviews + 9 static queries),
  aggregate SHA-256 digest
  `bbd5127611fb2efea19f434eb0ca7fb1ad234a571ee4df9d8945cc046ebdf5a6`, retrieved 2026-12-25. The
  research cache is not committed to the repository; media assets are not vendored.
- Asset manifest: **3,271 unique referenced assets** (3,064 PNG, 143 SVG, 36 MP4, 28 GIF; ~270.6MB);
  3,269 returned HTTP 200, 2 dead links (`Icon_Guideline` video, a banner SVG). The manifest is an
  audit artifact; no copyrighted media is redistributed in this spec.
- **16 internal-only pages** (listed in §16.5) returned 403 everywhere; only nav metadata is known.
- **LINE Spring** values were recovered from the LDSM detail-page JS bundle because the public
  page-data body is empty; **Easing** remains video-only with no extractable numeric text/curves.
- Korean/Japanese duplicates exist only for Popup/Easing/LINE Spring and do not create separate
  requirements. The eight Korean-only slugs in nav metadata are internal-scope and 403 (not public
  translations).

### 18.2 Source integrity rules

- **ADS-IMP-SRC-001** The spec MUST cite canonical LDSM URLs for adopted/extended/overridden rules
  and record retrieval date. *(Verify: manual)*
- **ADS-IMP-SRC-002** No rule may be invented for inaccessible internal pages; list them as
  unavailable. *(Verify: manual)*

### 18.3 Known limitations

- LDSM Easing numeric curves are unavailable; Atoll's own easing tokens govern non-gesture fades.
- LDSM Accessibility Checklist is internal-only; Atoll targets WCAG 2.2 AA independently.
- LDSM pages are visually rich (PNG/MP4); the research cache holds the asset manifest, not vendored
  media. Visual examples were referenced where they define geometry; the text/spec rules above do
  not rely on an uncollected image.
- The LDSM public site may change; this spec pins the v3.5 snapshot. Re-run the source audit if
  LDSM changes.
