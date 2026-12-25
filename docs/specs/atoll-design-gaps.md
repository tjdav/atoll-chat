# Atoll Design — Implementation Gap Register

**Status:** Non-normative — implementation status against the
[Atoll Design Specification](atoll-design-spec.md), version 1.0.0 (2026-12-25)
**Companion to:** [`atoll-design-spec.md`](atoll-design-spec.md)

This register records places where the current `packages/ui`, `packages/design`, and
`packages/app` implementation diverges from a MUST/SHOULD requirement, or where a requirement has no
verification yet. It is refreshed when the code changes; the specification, not this file, is
normative.

**Status (2026-12-25):** 28 of 65 gaps resolved in the calls/foundation/platform pass; 37 remain active.

## Severity

| Severity | Meaning |
|---|---|
| **blocker** | breaks accessibility, privacy, safety, or a core flow; must be fixed before shipping the affected surface |
| **major** | broad or prominent UX/system deviation, or a whole surface or device tier is wrong |
| **minor** | localized deviation, missing edge state, or documentation/terminology mismatch |

## ID scheme

`GAP-<area>-<NNN>` where area matches the requirement area (`FND`, `ELM`, `CMP`, `MOD`, `PAT`,
`PLT`, `A11Y`, `IMP`, `CAL`, `DOC`). Gap IDs are never reused.

---

## 1. Documentation, authority and terminology

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-DOC-001 — resolved 2026-12-25 | minor | ADS-IMP-BASE-001, ADS-IMP-BASE-002 | `docs/specs/DESIGN.md:5`; `docs/design/handover.md:4,27`; `packages/design/README.md:3`; `docs/specs/client-spec-v3.md:994` | Five overlapping "source of truth" claims remain in body text; readers can follow stale rules | Cross-links added at headers this pass; rewrite bodies to reference ADS or mark legacy |
| GAP-DOC-002 — resolved 2026-12-25 | major | ADS-FND-TKN-003, ADS-IMP-BASE-001 | `docs/design/handover.md` §2 (`--accent-500`, `--surface-0`, `--radius-md`); `docs/specs/DESIGN.md:16-73`; `docs/specs/client-spec-v3.md:1000-1040` | Documented tokens do not match `packages/ui/styles/tokens.css` namespace | Update handover/client-spec token tables to live tokens or link ADS §4; retire DESIGN.md token section |
| GAP-DOC-003 | major | ADS-CMP-MAP-001, ADS-IMP-BASE-001 | `docs/design/handover.md` §4 (no §4.11.5/§4.12); Appendix B stale (~5 `ui-*` vs 34); `packages/design/src/pages` has 87 pages | Screen/component inventory and gallery page count disagree; audit trail is unreliable | Regenerate inventory (`pnpm --filter @atoll/design inventory`) and align handover with gallery pages |
| GAP-DOC-004 — resolved 2026-12-25 | minor | ADS-FND-ICO-003 | `packages/ui/styles/base.css:65`; `packages/ui/components/ui-modal.html:165`; `packages/design/tests/modal-layout.spec.js:4` | "LDSM anatomy" label remains for the Atoll centered dialog, contradicting LDSM Popup/Modal distinction | Rename code comments/test titles to Atoll Popup/dialog anatomy in a follow-up |
| GAP-DOC-005 | minor | ADS-CMP-MODAL-011 | `docs/plan/conformance-worklist.md:89` | Historical note says close button is not part of "LDSM stack"; spec now distinguishes Popup action stack vs modal top-nav | Update documentation references when code/test names are cleaned |

---

## 2. Foundation: tokens, theme, typography, motion

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-FND-001 — resolved 2026-12-25 | major | ADS-FND-MOT-001, ADS-FND-MOT-002, ADS-FND-MOT-003 | `packages/ui/styles/tokens.css:44-51` (only durations/easings); `packages/ui/styles/floating.css:81-86` (literal 200ms/cubic-bezier); no LINE Spring tokens/implementation | Motion is generic CSS eases, not LDSM LINE Spring; reduced motion still relies on global override | Add spring tokens + implementation (CSS `linear()` or JS), convert overlays/sheets/calls; keep fade tokens |
| GAP-FND-002 — resolved 2026-12-25 | major | ADS-FND-TKN-002 | `packages/ui/styles/floating.css:10` (`--shadow-floating` undefined; only `--shadow-float`); `floating.css:18` (`--radius-chip` undefined); `packages/ui/components/ui-card.html:12`, `notification-banner.html:23`, `util-empty-state.html:48` (`--color-accent-600` fallback) | Referenced custom properties silently fall back or resolve to nothing; shadows/radius drift | Define tokens or fix references; add a token-reference check to CI |
| GAP-FND-003 | major | ADS-FND-TKN-001, ADS-FND-LAY-003 | `packages/ui/styles/base.css:58-66,127-128,145-151,180`; `packages/ui/styles/floating.css:52,65,78,81-86`; 13 `packages/ui/components/*.html` with hardcoded colors; 10 app HTML files with hardcoded colors | Raw hex/rgba/px bypass tokens; dark mode and theme can diverge; undefined token references hide errors | Replace hardcoded values with tokens; add token audit test; keep call palette tokens centrally defined |
| GAP-FND-004 — resolved 2026-12-25 | major | ADS-FND-THM-001, ADS-FND-THM-003, ADS-FND-THM-004, ADS-FND-SHA-002, ADS-FND-COL-004 | `tokens.css:1` comment; `:root` light + `[data-theme="dark"]` only (no `prefers-color-scheme` / System mode); `tokens.css:89` dark `--color-accent-700:#297370`; `base.css:74` uses it as link color on `surface-0:#1A1A1A`; dark shadows missing | System appearance unsupported; dark-mode accent links risk ~3.1:1 contrast; dark shadows undefined | Add System default + prefers-color-scheme, fix dark accent text token, add dark shadow tokens, add dark contrast tests |
| GAP-FND-005 | major | ADS-FND-TYP-002, ADS-FND-TYP-004, ADS-ELM-DISP-005 | `packages/ui/components/chat-message-thread.html:70-71` (11px timestamps/receipts), `ui-badge.html:15`, `ui-profile.html:18`, `ui-profile-group.html:27`, `chat-composer.html:60-62`, `chat-app-shell.html:38-49`, `calls-in-call.html:87`, `calls-pip.html:70`; app files `chat-thread-view.html:55,72,84`, `call-participant.html:56`, `settings-passkeys-modal.html:30`, `calls-in-call-view.html:24-25` all below 12px | Below-12px text fails the adopted LDSM legibility floor and hurts small-screen readability | Raise all sub-12 text to 12px minimum; add font-weight/line-height tokens and replace inline values |
| GAP-FND-006 — resolved 2026-12-25 | major | ADS-FND-COL-005, ADS-FND-TYP-004 | `packages/ui/styles/tokens.css` has no font-weight/line-height tokens, no scrim token, no focus-ring/contrast token, no call palette tokens | Components invent values; spec cannot be implemented uniformly | Add tokens in a single PR with contrast checks |
| GAP-FND-007 — resolved 2026-12-25 | minor | ADS-FND-ZND-001 | `packages/ui/styles/base.css:180` (`z-index: 2147483647`); `floating.css` has hardcoded z-indexes/literals outside `--z-*` | Overlay stacking cannot be reasoned about; modal/toast ordering can break | Replace with `--z-*` tokens; test overlay order |
| GAP-FND-008 — resolved 2026-12-25 | minor | ADS-FND-TKN-002, ADS-FND-RTP-001 | `packages/app/src/extensions/chat/components/chat-detail-view.html:109`, `packages/app/src/components/shell/surface-host.html:109` inject `--chat-*-inset`/`--mobile-back-inset` from JS without a spec or fallback table | Runtime custom properties are invisible to design tooling; missing values can collapse safe areas | Document runtime metrics alongside tokens; require fallbacks |

---

## 3. Elements and primitives

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-ELM-001 — resolved 2026-12-25 | major | ADS-ELM-BASE-005, ADS-IMP-API-001, ADS-IMP-ATTR-001 | `ui-avatar.html`, `ui-button.html`, `ui-text-field.html` use legacy `defineComponent`; `ui-input.html` has no exported `attributes` and reads raw attrs via `getAttribute`; `ui-panel.html` types `headless` as String not Boolean; `util-*` helpers lack attributes | Inconsistent component API violates AGENTS.md conventions; ARIA/state behavior harder to audit | Migrate legacy components to top-level exports; declare attribute types properly; fix Boolean `headless` |
| GAP-ELM-002 — resolved 2026-12-25 | major | ADS-ELM-BASE-002, ADS-ELM-BUTTON-001, ADS-A11Y-TARGET-001 | `base.css:83-112` `.c-btn` has no hover/active/focus rules beyond `.c-btn--icon`; `.c-btn--sm` 32px height; `ui-button.html` has no loading state | Buttons lack consistent states/loading; small buttons miss touch targets | Define button state matrix + loading, fix `.c-btn--sm` hit area, add state tests |
| GAP-ELM-003 — resolved 2026-12-25 | major | ADS-ELM-BASE-002, ADS-A11Y-FOCUS-001, ADS-PAT-KEY-001 | `ui-menu.html:12` (`outline: none` on focus-visible); `chat-composer.html:68` (`outline:none`); `chat-room-members-modal.html:65`, `chat-composer-bar.html:61` (inventory) | Keyboard users can lose visible focus | Restore a visible focus style (not removed without replacement), add keyboard tests |
| GAP-ELM-004 — resolved 2026-12-25 | major | ADS-ELM-STATE-004, ADS-FND-ICO-004 | `util-empty-state.html:12` passes `color="{{ iconTone }}"` to `ui-icon` (expects `tone`); empty-state icon size `xl` = 32px vs handover 48×48 | Error/empty icon tone is a no-op; empty-state icon too small | Fix attribute name/size; add snapshot/axe check |
| GAP-ELM-005 — resolved 2026-12-25 | minor | ADS-ELM-DISP-006, ADS-ELM-STATE-003 | `ui-skeleton`/`ui-spinner` duplicate `util-skeleton`/`util-spinner`; `ui-skeleton` lacks multi-line variants | Two loading component families drift; duplicated CSS and tests | Consolidate `util-*` loading into `ui-*`, keep old helpers as thin aliases if needed |
| GAP-ELM-006 | major | ADS-ELM-FORM-002, ADS-ELM-BASE-002 | `base.css:141` removes outline and uses border only (acceptable focus border) but `ui-text-field`/`ui-input` error wiring is inconsistent; `ui-search-bar.html:20` outline none → 2px border | Form errors/focus feedback depend on component; some controls have no visible focus-visible rule | Standardize form primitive state/error contract, add tests |
| GAP-ELM-007 | major | ADS-ELM-DISP-001 | `ui-avatar`/profile backgrounds can show presence-like rings? No ring currently, but `chat-app-shell` etc. use custom avatar styling; participant avatar has no presence dots | Risk of reintroducing presence indicators; no strong primitive contract | Add explicit avatar contract test/no-presence lint; align app avatars with `ui-avatar` where possible |
| GAP-ELM-008 | minor | ADS-ELM-BASE-003, ADS-CNT-I18N-001 | Default labels in many `packages/ui/components/*.html` are English literals (`calls-in-call.html:95-105`, `calls-pre-call.html:60-62`, `ui-modal` defaults) | Gallery/demo can show English; app relies on callers to pass i18n; fallback strings risk leaking untranslated copy | Keep defaults only as dev fallbacks; require app passes i18n; add i18n check |

---

## 4. Modals, sheets and overlays

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-MOD-001 | major | ADS-CMP-MODAL-001, ADS-CMP-MODAL-010, ADS-CMP-FULL-001 | `packages/ui/styles/base.css:65-70` `.room-scrim/.room-modal` duplicates centered dialog; `floating.css:47-66` `.floating-modal/.floating-drawer`; `modal-*.html` and `packages/app` still use `room-modal`/legacy patterns (e.g. `modal-logout-confirm.html`, `modal-delete-account-confirm.html`, `auth-instance-select.html`) | Three overlapping modal implementations; semantics/layout/focus drift per screen | Migrate all dialogs/sheets to `ui-modal`/`ui-sheet`; remove duplicate CSS |
| GAP-MOD-002 | major | ADS-CMP-MODAL-005, ADS-CMP-FULL-007, ADS-CMP-MODAL-010, ADS-FND-ZND-003 | `ui-modal.html` drawer/nested presentations exist; no runtime guard against opening a second modal/popup; focus trap/restore only partially implemented/tested | Nested popups can confuse context and focus; no code-enforced single-popup rule | Add single-popup guard/layer stack; test focus trap/restore; document nested vs modal |
| GAP-MOD-003 | major | ADS-CMP-FULL-002, ADS-CMP-FULL-003, ADS-CMP-FULL-004, ADS-CMP-FULL-005, ADS-CMP-FULL-006, ADS-CMP-FULL-010, ADS-ELM-OVR-004 | `ui-modal.html` lacks fullscreen presentation, top-nav X/Back placement rules, sheet 14px radius/handlebar/sheet-height mapping; `ui-sheet.html` only has a title; `floating.css` drawer 480px vs `ui-modal.html:56` 420px; `modal-layout.spec.js:105` asserts 420px | Phone/tablet LDSM modal/sheet behavior and desktop drawer geometry are inconsistent; no sheet drag/dismiss | Implement fullscreen/sheet presentation contract and device matrix; align width tokens; add gallery pages/tests |
| GAP-MOD-004 — resolved 2026-12-25 | major | ADS-CMP-MODAL-012 | `ui-modal.html` has no enter/exit transition; `floating.css` uses literal durations; no spring | Modal motion doesn't match LINE Spring; reduced motion only via global override | Use LINE Spring tokens + motion implementation; add reduced-motion test |
| GAP-MOD-005 — resolved 2026-12-25 | major | ADS-CMP-MODAL-010, ADS-A11Y-SEM-001 | `ui-modal.html` uses `aria-label` on dialog rather than heading relationship per inventory; tests cover geometry/Escape/scrim but not focus trap/restore | Screen-reader dialog name/heading hierarchy may be incomplete; focus behavior unverified | Associate `aria-labelledby` with title; add focus trap/restore tests |
| GAP-MOD-006 | major | ADS-CMP-MODAL-001, ADS-CMP-MODAL-009, ADS-CMP-FULL-003, ADS-CMP-ROOM-001 | Some app modals remain on `room-modal`/manual markup without typed-delete/confirm stack guarantees; `modal-delete-account-confirm` etc. need audit | Destructive dialogs may not enforce typed confirmation/label/action ordering uniformly | Audit each destructive modal against the modal requirement family; migrate to `ui-modal` |

---

## 5. Composed components, gallery and platform

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-CMP-001 | major | ADS-IMP-REUSE-001, ADS-ELM-BASE-004, ADS-EXT-PLUG-001 | `packages/ui/components` contains 75 domain components (`chat-*`, `room-*`, `modal-*`, `settings-*`, `calls-*`, `curation-*`, `auth-*`, etc.) while app has separate extension components; AGENTS.md places domain components under `packages/app/src/extensions/<ext>/components` | Two parallel component worlds; duplicated logic/markup, gallery drift | Move/alias domain components into app extensions; keep `packages/ui` generic; add config/import enforcement |
| GAP-CMP-002 | major | ADS-CMP-MAP-001, ADS-IMP-REUSE-001 | `packages/design/README.md` claims gallery uses "same components" as the app; real app uses separate `packages/app/src/extensions/*/components`, gallery renders prototypes in `packages/ui/components` | Design gallery screenshots do not prove the real app UI; false confidence in QA | Render real extension components in gallery where possible; label prototype screens; add parity test |
| GAP-CMP-003 — resolved 2026-12-25 | major | ADS-CMP-SHELL-001, ADS-PLT-DESK-001, ADS-PLT-DESK-002 | `packages/app/src/components/shell/surface-host.html:54-55` list width clamps `320–360px` (not 400) via `clamp()`, no user-resize control; `messenger-layout` in `base.css:154` uses 360px list | Desktop list panel cannot reach 400px or be resized; spec geometry not met | Implement 320–400px user-resizable list; verify at 1024–1920 viewports |
| GAP-CMP-004 | major | ADS-PLT-VIEW-001, ADS-PLT-VIEW-002, ADS-PLT-TAB-005, ADS-A11Y-AXE-001 | `packages/design/playwright.config.js` projects mobile 390×844, tablet 834×1112, desktop 1440×900; no 844×390, 1112×834, 1280×800, 1920×1080; `packages/design/tests/screens.spec.js` has no dark-theme coverage | Landscape phone/tablet and large-desktop surfaces are unverified; dark mode screenshots absent | Add reference viewport projects and dark-mode screenshots/axe tests |
| GAP-CMP-005 | major | ADS-A11Y-AXE-001, ADS-CMP-ADMIN-001 | `packages/app/tests/axe.spec.js` only disables `region` for floating menus; no dark-mode axe run; only one dark assertion (`axe.spec.js:302`); admin e2e separate | Accessibility regressions in dark mode/admin can ship | Add dark-theme axe and admin surface axe in CI |
| GAP-CMP-006 | major | ADS-PAT-HOVER-001, ADS-PLT-INPUT-001, ADS-PLT-TAB-003, ADS-PLT-OVER-001 | `base.css`/components define hover states only for some controls; `floating.css:48-51,69-71` physical `left/right` properties; tablet touch + pointer capability and device-overlay matrix not systematically tested | Hover-only affordances and capability mixing; platform overlay matrix unproven | Add hover/keyboard parity tests, capability media queries, logical properties |
| GAP-CMP-009 | major | ADS-CMP-LIST-001, ADS-CMP-THREAD-001, ADS-CMP-THREAD-003, ADS-CMP-THREAD-004 | `packages/ui/components/chat-conversation-list.html`, `chat-message-thread.html:70-71`, `chat-hover-bar.html`, `chat-context-menu.html` (prototype vs app `packages/app/src/extensions/chat/components/chat-thread-view.html`); active row/unread/timestamp/hover-action rules differ between gallery and app and are not covered by design tests | Conversation list/thread geometry and unread/timestamp treatment can drift; no shared verification | Unify chat list/thread primitives across gallery/app; add states/screenshots |
| GAP-CMP-007 | minor | ADS-CMP-SETTINGS-001, ADS-CMP-ROOM-002 | Settings sections test exists (`packages/app/tests/settings-sections.test.js`), but modal/room destructive flows use varying button/confirm patterns across prototype vs app | Inconsistent destructive affordances | Audit room/settings modals after modal migration |
| GAP-CMP-008 | minor | ADS-PAT-NAV-001, ADS-PLT-TAB-001 | Bottom nav appears on tablet per handover/tests; rail only desktop; `chat-app-shell.html` variants support layouts, but there is no tablet pointer/keyboard-specific test | Tablet navigation/input behavior unproven beyond screenshots | Add tablet landscape/input capability tests |

---

## 6. Accessibility

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-A11Y-001 | blocker | ADS-A11Y-TARGET-001, ADS-PAT-TOUCH-001, ADS-CAL-CTL-004, ADS-CAL-CTL-009 | `calls-pip.html:72` PiP action buttons 26×26px; `.c-btn--sm` 32px (`base.css`); call participant overlay text 11px | Touch users miss PiP/small controls; controls below 44px target | Enlarge visual/hit areas (≥44px hit region on touch); audit all small controls |
| GAP-A11Y-002 | major | ADS-A11Y-CONTRAST-001, ADS-FND-COL-004 | No automated token contrast test beyond axe on light pages; dark accent link issue (`base.css:74` + `tokens.css:89,94`) | Contrast regressions possible across themes/components | Add token contrast test for both themes (luminance helper exists in `status-bar.test.js`) |
| GAP-A11Y-003 | major | ADS-A11Y-MOTION-001, ADS-FND-MOT-004 | Global reduced-motion override (`base.css:29-36`); explicit local handling only ~11 files; `floating.css:113` only disables `.floating-surface` animations; utility spinners rely on global `!important` | Looping/nonessential motion can remain or be over-broadly disabled; calls/animations untested under reduced motion | Add explicit local reduced-motion for every animated component + test |
| GAP-A11Y-004 | major | ADS-A11Y-SEM-001, ADS-A11Y-SEM-002 | Modal dialog naming uses `aria-label` not heading; no call live-region announcements; global tests only axe, not focus trap/SR flow | Assistive-tech users may miss dialog context/call/participant changes | Add dialog labelling, call live regions, focus-trap tests |
| GAP-A11Y-005 — resolved 2026-12-25 | major | ADS-A11Y-FOCUS-001, ADS-A11Y-KEY-001 | Focus removed without replacement in menu/composer (`ui-menu.html:12`, `chat-composer.html:68` etc.); many primitives rely on global outline but hover/focus parity not tested | Keyboard users can lose orientation/operability | Focus style audit + keyboard tests across primitives/overlays |
| GAP-A11Y-006 | minor | ADS-A11Y-HIDDEN-001 | Global `[hidden] { display:none !important }` exists in `base.css:20`; component scoped layout CSS may still be relied on in places; no explicit test | Hidden controls could remain readable/focusable if specificity changes | Add `[hidden]` audit test |
| GAP-A11Y-007 | minor | ADS-A11Y-COLOR-001 | Unread/active/mute states often rely on color plus counts/icons, but some active nav/row states use color accents without extra non-color cue (`chat-app-shell`, list active) | Color-vision users may miss selected/unread states | Audit state indicators; add underline/weight/icon cues |

---

## 7. Calls extension

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-CAL-001 — resolved 2026-12-25 | blocker | ADS-CAL-VID-001, ADS-CAL-VID-002, ADS-CAL-VID-003 | `calls-in-call.html:55-62` remote is a padded `min(80%, 900px)` 16:9 `.incall__big` (not full-bleed); self `.incall__self` is bottom-right, fixed 100×150 (`calls-in-call.html:62`; app `calls-in-call-view.html:46`); no camera-off avatar state for remote/self PiP | 1:1 video does not match the intended fullscreen remote + top-right self PiP; circular/awareness issues | Rebuild 1:1 video stage: remote full-bleed `cover`, self top-right PiP, camera-off avatar fallback |
| GAP-CAL-002 — resolved 2026-12-25 | major | ADS-CAL-CHROME-001, ADS-CAL-CHROME-002, ADS-CAL-CHROME-003 | `calls-in-call.html:88` only dims controls to `opacity:.25` for a hash state; no 3s inactivity timer/input listener/focus protection in `calls-in-call-view.html`; app has no auto-hide logic | Video call chrome never hides properly; screen stays cluttered | Implement auto-hide controller with timer/input/focus/reduced-motion guards |
| GAP-CAL-003 — resolved 2026-12-25 | blocker | ADS-CAL-CTL-005, ADS-FND-ICO-002, ADS-FND-ICO-003 | `calls-in-call.html:129` camera ON = `chat-round-video`; `calls-in-call.html:36`, `calls-pip.html:14` end = `close-circle`; `call-participant.html:88` mic badge = `volume-cross`/`volume-loud`; `calls-history-view.html:111` video redial = `chat-round-video`; `solar-map.js` lacks `camera-rotate`, `pip`, `end-call`, `grid-2x2`, `user-speak-rounded` | Icons miscommunicate actions (camera/end/mute); redial/participant states wrong | Register icons and replace mappings per ADS-CAL-CTL-005; remove wrong glyphs from call controls |
| GAP-CAL-004 — resolved 2026-12-25 | major | ADS-CAL-CTL-001, ADS-CAL-CTL-002 | `calls-in-call.html` always renders 5 controls `[mic, speaker, video, minimize, end]` on every device; no speaker phone-only logic, no flip camera, no Grid/Focus top-bar toggle; order/labels differ from spec (`video` vs camera, `minimize` icon, `end` last) | Desktop shows useless speaker control; no flip camera/Grid-Focus; control order/labels inconsistent | Implement capability-driven control inventory and fixed order; add device tests |
| GAP-CAL-005 — resolved 2026-12-25 | major | ADS-CAL-CTL-004, ADS-CAL-CTL-006 | Call control styles use `#333`, `#555`, red `#b71c1c` for muted, icon-only no hover/focus/tooltip rules; toggled-off states not inverted; call controls lack `focus-visible`/tooltip implementation; `calls-in-call.html:60-67` raw colors | Call controls don't match visual system; muted vs danger confusing; hover/focus unclear | Apply call button tokens/states, add tooltips for pointer devices, ensure aria-pressed labels |
| GAP-CAL-006 — resolved 2026-12-25 | blocker | ADS-CAL-GRP-001, ADS-CAL-GRP-002, ADS-CAL-GRP-004, ADS-CAL-GRP-007 | `callLayout()` (`packages/app/src/lib/calls/layout.js:12-16`) returns only `voice-1to1`, `video-1to1`, `voice-group`, `video-group-grid`; app `calls-in-call-view.html:48-58` uses `auto-fit minmax(160px,1fr)` grid; no 2/3-column, 4:3 vs 16:9, 1440 cap, incomplete-row centering, or container-width rules | Group call layout is not the agreed device-aware grid; screens may look uneven on tablet/desktop | Implement container-driven grid layout in call stage + tests at reference viewports |
| GAP-CAL-007 — resolved 2026-12-25 | blocker | ADS-CAL-GRP-005, ADS-CAL-GRP-008, ADS-CAL-GRP-009, ADS-CAL-GRP-010, ADS-CAL-GRP-011 | App `callLayout` never returns `video-group-focus`; `focusOrder()` (`packages/app/src/lib/calls/layout.js:28-33`) picks pinned or first peer (not active-speaker follow); no Grid/Focus toggle/tap-to-promote; CSS hides `.incall__self` for `video-group-grid`/`video-group-focus` (`calls-in-call.html:74-76,84-85`) | No focus view in real calls; self missing in group grid; no active-speaker following | Build focus mode + toggle/tap interactions, self tile/PiP behavior, active-speaker hysteresis and fallback |
| GAP-CAL-008 — resolved 2026-12-25 | major | ADS-CAL-GRP-003, ADS-CAL-GRP-006, ADS-CAL-GRP-012 | `calls-in-call.html:12-16` group grid renders plain spans with names only; no participant mic badge/overlay/active-speaker ring/waveform in UI prototype; app participant component exists but mic icon wrong; `calls-in-call.html` `.incall__grid span` has no per-tile name/mic overlay contract | Group voice/video tiles don't show mute/speaking status consistently; black/empty tiles risk | Compose tiles with `call-participant` or equivalent with name + mic + speaking ring + avatar fallback |
| GAP-CAL-009 | major | ADS-CAL-GRP-013, ADS-CAL-GRP-014 | No waiting-for-others state; reconnect pill/live participant join/leave handling absent in `calls-in-call-view.html`; call state only idle/active | Users see empty grid/disconnected state; no feedback for waits/reconnects/join-leave | Add waiting/reconnect/participant announcement states |
| GAP-CAL-010 | major | ADS-CAL-STAGE-001, ADS-CAL-STAGE-002, ADS-CAL-STAGE-003, ADS-CAL-STAGE-004 | `calls-in-call` takes the detail/route surface with per-view CSS; app places it inside `calls-stage` with idle/active states; no full-window takeover/minimize restore logic, no rotation/state-preservation tests, call surface uses `#111`/hardcoded dark regardless of tokens/theme | Call stage behavior across phone/tablet/desktop is unproven; rotation may re-layout/reset | Implement full-window call stage + device/resize tests |
| GAP-CAL-011 | major | ADS-CAL-VOICE-001 | UI voice 1:1 uses 160px avatar + waveform/hardcoded colors (`calls-in-call.html:71-73`); app uses 144px (`calls-in-call-view.html:50`) and different waveform spacing; no persistent controls test | Voice stage geometry inconsistent between gallery and app | Align voice layout with tokens and both implementations |
| GAP-CAL-012 | major | ADS-CAL-PRE-001, ADS-CAL-PRE-002 | `calls-pre-call.html` toggles are 48px circles with active/inactive opacity and English default labels; no flip-camera/preview device rules; pre-call dimensions hardcoded; no tablet/desktop centered popup handling verified | Pre-call doesn't match agreed controls/device presentation; media preview states missing | Implement pre-call layout per tier and button rules |
| GAP-CAL-013 | major | ADS-CAL-INC-001, ADS-CAL-INC-002, ADS-CAL-INC-003 | `calls-incoming.html` uses rectangular `.c-btn` Decline/Accept actions, not the agreed large labeled circle controls; no group participant summary copy; no tablet/desktop centered Popup treatment; timeout/ringtone behavior not proven here | Incoming call hierarchy/labels differ; group calls lack participant context | Apply incoming button/copy/device rules |
| GAP-CAL-014 | major | ADS-CAL-PIP-001, ADS-CAL-PIP-002 | `calls-pip.html` is draggable (`:121-170`) but action buttons are 26px (`:72`) and use `close-circle`; no per-tier sizing/labels/safe-area rules; `calls-pip-banner.html` fallback only for minimized state | PiP controls too small/wrong icon; tablet/desktop vs phone behavior not matched | Update PiP controls/icons/sizes per spec; test drag/snap/expand/restore |
| GAP-CAL-015 | major | ADS-CAL-A11Y-001, ADS-CAL-A11Y-002, ADS-CAL-A11Y-003, ADS-CAL-A11Y-004 | No call live-region updates/participant announcements in `calls-in-call-view.html`; tests only `call-layout.test.js` unit-level; no focus-trap/reduced-motion call tests; call controls' `aria-pressed` semantics vary (`muted` state vs labels) | Screen-reader and keyboard call experience unverified; changes may be silent | Add call accessibility semantics/tests (labels, live regions, focus, reduced motion) |
| GAP-CAL-016 — resolved 2026-12-25 | major | ADS-CAL-CTL-007, ADS-CAL-CTL-008, ADS-CAL-CTL-009, ADS-CAL-CTL-010 | Pre-call/incoming/PiP/history icons and controls do not follow new call button map; history redial uses `chat-round-video`/`phone`; PiP uses `maximize` and `close-circle`; `calls-in-call.html` camera toggle uses wrong icon | Visual vocabulary inconsistent across call surfaces | Apply §13.6 mapping/button treatment across all call surfaces |
| GAP-CAL-017 — resolved 2026-12-25 | minor | ADS-CAL-SCOPE-002 | Deferred features explicitly not implemented (screen share, blur, reactions, raise hand, captions, recording) | None currently; out of v1 scope | Keep deferred; revisit when features are scheduled |
| GAP-CAL-018 | major | ADS-CAL-SCOPE-001 | `packages/design/src/pages` call pages (`4-7-1-pre-call` … `4-7-5-call-history`) do not cover all call surfaces/states or device tiers; `packages/app/tests` has only `call-layout.test.js` unit coverage plus incidental call expectations in `app.spec.js` | No end-to-end verification that the complete calls journey meets the spec across phone/tablet/desktop | Add gallery states + e2e/visual tests for every call surface/tier/state |

---

## 8. Verification and platform coverage

| Gap ID | Severity | Requirement(s) | Evidence | User/team impact | Suggested follow-up |
|---|---|---|---|---|---|
| GAP-PLT-001 | major | ADS-PLT-VIEW-001, ADS-PLT-VIEW-002, ADS-PLT-DESK-004 | `packages/design/playwright.config.js` projects mobile 390×844, tablet 834×1112, desktop 1440×900; no 844×390, 1112×834, 1280×800 or 1920×1080 projects | Landscape phone/tablet and large desktop designs can regress unseen | Add viewport projects or a dedicated device-matrix suite |
| GAP-PLT-002 | major | ADS-PLT-PHONE-004, ADS-PLT-TAB-002 | No landscape call/overlay tests; handover requires landscape mobile (844×390) for critical surfaces and dark mode for every surface | Rotation/layout failures on critical surfaces (calls/media viewer) unverified | Add landscape screenshots and dark variants with design review |
| GAP-PLT-003 | major | ADS-PLT-DESK-001, ADS-PLT-DESK-002, ADS-PLT-DESK-003 | `surface-host.html:54-55` clamps list pane to 320–360, not 320–400/resizable; desktop hover/tooltip rules only partially implemented; no desktop 1280/1920 tests | Desktop shell doesn't match spec; pointer/keyboard behavior unverified at target sizes | Implement resizable list and hover/tooltips; add desktop viewport tests |
| GAP-PLT-004 | minor | ADS-PLT-INPUT-001, ADS-PLT-INPUT-002, ADS-PLT-TAB-003 | No automated tests for hover-capable tablet vs touch laptop capability media queries; components mostly key interactions off viewport/size | Input-capability mismatches could ship unnoticed | Add capability/pointer tests or documented manual matrix |

---

## 9. Maintenance checklist

- Every requirement tagged `gap` in `atoll-design-spec.md` must have at least one entry here (or be
  included in a grouped entry).
- When a gap is fixed, remove or mark the entry resolved with a date; do not reuse the gap ID.
- When adding a new primitive/component, add a gallery page/screen entry and verify the spec's
  traceability map; add gaps for any unimplemented states.

_Last refresh: 2026-12-25._
