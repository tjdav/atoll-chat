# Coralite Upstream Feedback

Status: Active — tracks client-team friction with Coralite and its upstream disposition.

**Last re-verified:** 2026-12-26 against published `coralite@1.9.0`. Entries below keep their original report metadata and carry a `Re-check` note with the current status. **`coralite-scripts` is retired and no longer supported**; entries originally filed against it are retained only as historical reports and are re-checked against the unified `coralite` CLI.

**Coralite reference:** https://coralite.dev/llms.txt
**Coralite issue tracker:** https://codeberg.org/tjdavid/coralite/issues

## Entries

### CF-001 — `coralite` crashes when configured `components` directory is absent

- **Task:** C-INFRA-2
- **Tier:** T1 — Bug
- **Status:** resolved in 1.9.0 (verified)
- **Re-check 2026-12-26 (1.9.0):** A build with a configured but missing `components` directory now succeeds with a warning (`Components directory not found: … Continuing with an empty component collection`) and exit 0 (`create.js` accepts a missing components collection via `allowMissingRoot`). Missing pages or direct `getHtmlFiles` calls still throw.
- **Client-side action taken:** Provided the missing input directory originally; no longer required in 1.9.0.
- **Issue URL:** https://github.com/tjdav/coralite/issues
- **Component:** `coralite` v1.0.0-rc.5–v1.8.0; fixed in `coralite` v1.9.0
- **Description:** `createCoralite()` throws `CoraliteError: Root directory was not found: src/components` when `components: 'src/components'` is configured in `coralite.config.js` but `src/components` does not exist on disk. Framework documentation specifies that an absent components directory should be tolerated with a warning.
- **Impact:** Blocks build execution when starting projects or building initial skeletons prior to component creation.

### CF-002 — `coralite-scripts` crashes when configured `public` directory is absent

- **Task:** C-INFRA-2
- **Tier:** T1 — Bug
- **Status:** historical (retired `coralite-scripts`); resolved in unified `coralite` 1.8.0 (verified)
- **Re-check 2026-12-26:** A production build with `public: './public'` and no `public/` directory now succeeds. `lib/cli/commands/build.js` guards the copy with `if (publicDir && existsSync(publicDir))`; `tests/unit/lib/pack-consumer.spec.js` explicitly covers the missing-public case. No mitigation needed.
- **Client-side action taken:** Provided the missing input directory originally; no longer required in 1.8.0.
- **Issue URL:** https://codeberg.org/tjdavid/coralite/issues
- **Component:** `coralite-scripts` v1.0.0-rc.5 (retired package, folded into the unified `coralite` CLI); fixed in `coralite` v1.8.0
- **Description:** `buildCommand()` in the retired `coralite-scripts` attempts `copyDirectory(publicDir, config.output)` without checking `existsSync(publicDir)`. When `public: 'public'` is defined in `coralite.config.js` and `public/` does not exist, `copyDirectory` throws `Error: ENOENT: no such file or directory, lstat 'public'`.
- **Impact:** Blocks build execution when `public` is declared in configuration before static public assets are created.

### CF-003 — `coralite-scripts test` HTTP dev server omits client component JS script bundles

- **Task:** C-AUTH-1
- **Tier:** T2 — Missing feature, has clean alternative
- **Status:** historical (retired `coralite-scripts`); resolved in unified `coralite` 1.8.0 (verified)
- **Re-check 2026-12-26:** The `coralite test` server (replacing the retired `coralite-scripts test`) now emits an import map, readiness/runtime script and `manifest.js` references, writes ESM/runtime assets into the configured output, and serves them; a fixture component hydrated and updated its rendered text on button click (`Hello from SSR` → `Clicked 1`). The retired `coralite-scripts` package was folded into the `coralite` CLI; use `coralite test`.
- **Client-side action taken:** Verified component shell HTML structure, SSR output, event contracts, and build pipeline historically; no workaround needed in 1.8.0.
- **Issue URL:** https://codeberg.org/tjdavid/coralite/issues
- **Component:** `coralite-scripts` v1.0.0-rc.5 (retired package, folded into the unified `coralite` CLI); fixed in `coralite` v1.8.0
- **Description:** During the retired `coralite-scripts test`, the testing HTTP server SSR-renders custom components into static HTML with `active` attribute markup but does not inject client script tag bundle references (`manifest.js` / component JS modules) into HTML responses served at `/index.html`. As a result, client-side event listeners defined in component `<script>` blocks do not hydrate during Playwright test execution against the dev server.
- **Impact:** Playwright tests against `coralite-scripts test` verify static SSR component structure and markup, while interactive client behavior is wired via hydrated client scripts produced by `coralite-scripts build`.

### CF-004 — Dev/Prod CSS `@import` resolution divergence in default build pipeline

- **Task:** C-INFRA-5b
- **Tier:** T4 — Enhancement / optimization
- **Status:** historical (retired `coralite-scripts`); dev/build divergence resolved in unified `coralite` 1.8.0 (verified); PostCSS bundling still opt-in
- **Re-check 2026-12-26:** In 1.8.0 both the dev server and `coralite build` call the same `buildStyles` path (`lib/cli/build-styles.js`); a fixture with `styles.input` and `@import './part.css'` produced the same `@import` text in both dev and build output, with no dev-only resolution. Note the build still does not bundle/follow `@import` unless a PostCSS plugin such as `postcss-import` is configured (and the imported file is not emitted automatically), so bundling guidance remains relevant even though the dev/prod divergence is fixed.
- **Client-side action taken:** Configured `styles.processors.postcss.plugins: [postcssImport()]` historically; later moved to explicit `assets` entries. Added build-output unit test.
- **Issue URL:** https://codeberg.org/tjdavid/coralite/issues
- **Component:** `coralite-scripts` v1.0.0-rc.5 (retired package, folded into the unified `coralite` CLI); unified in `coralite` v1.8.0
- **Description:** The retired `coralite-scripts dev`/`test` server resolves native CSS `@import` statements when serving styles, whereas `coralite-scripts build` preserves `@import` statements verbatim in `dist/assets/css/main.css` unless `postcss-import` is explicitly configured. This dev/prod divergence allows unbundled `@import` statements to silently ship to production where relative CSS import paths fail to load.
- **Impact:** Production build output contained unbundled `@import` statements resulting in unstyled pages until `postcss-import` was explicitly added as a PostCSS plugin.

### CF-005 — LLM Reference §6.4 vs Runtime Discrepancy: Getters Context Excludes Plugin Context

- **Task:** C-V-E
- **Tier:** T4 — Documentation bug / enhancement
- **Status:** resolved in 1.9.0 (verified)
- **Re-check 2026-12-26 (1.9.0):** `llms-full.txt` §6.4 and §7.4 now agree with the runtime: getters receive `{ state, route, root, refs, slots, signal, isServer, store }` plus ambient top-level plugin `context`, while environment-specific `server.context`/`client.context` is never injected into getters and emits a dev warning. The type signature, component guide, and diagnostic message were corrected in Coralite PR #360 (`96f80937`). Atoll's `i18n` getter usage remains valid via top-level context.
- **Client-side action taken:** Use top-level plugin `context` for getter helpers (e.g. `i18n`) or bridge server/client plugin data through `state`; never inject `server.context`/`client.context` into getters.
- **Issue URL:** https://github.com/tjdav/coralite/issues
- **Component:** `coralite` v1.0.0-rc.5–v1.8.0; fixed in `coralite` v1.9.0
- **Description:** Client Spec §26.4 and Design Decision #28 asserted that `t()` is available in getters, whereas Coralite LLM Reference §6.4 defined getter context as `{ state, root, refs, slots, signal }`. Inspection of `coralite-element.js` (lines 1858–1865) and `index.js` (line 11630) confirmed that `getter(context)` receives strictly `{ state, root, refs, slots, signal }` and does NOT receive plugin context.
- **Impact:** Attempting to call `t()` or access environment-specific plugin context inside `getters` results in `undefined` errors; resolved documentation/runtime alignment in 1.9.0.

### CF-006 — In-place SSR AST token mutation prevents multi-render SSR token substitution

- **Task:** C-INFRA-6b
- **Tier:** T1 — Bug / T2 Framework Constraint
- **Status:** resolved in 1.8.0 (verified)
- **Re-check 2026-12-26:** The renderer now caches a pristine page template AST and clones it per render (`parsedTemplateCache` + `cloneNode` in `renderer.js`) and clones component instances before evaluation. A fixture with three pages sharing one component and server token rendered the token value on all pages, and a second build after changing the server value also rendered the new value on all pages; no empty `<c-token>` placeholders remained.
- **Client-side action taken:** Translation keys were normalized to identifier-safe names historically; no workaround needed for repeated renders in 1.8.0.
- **Issue URL:** https://codeberg.org/tjdavid/coralite/issues
- **Component:** `coralite` v1.0.0-rc.5; fixed by v1.8.0
- **Description:** In `index.js` (`replaceToken`), Coralite performs SSR `<c-token>` substitution by directly mutating cached component AST text nodes (`node.data = node.data.replace(content, value)`). On subsequent SSR render passes, the cached AST nodes no longer contain the `{{ token }}` string pattern, leaving `<c-token></c-token>` placeholders empty in HTML responses.
- **Impact:** SSR renders empty `<c-token>` tags after the first render pass across all custom elements using server state bindings.

### CF-007 — LLM reference omits `client.config` from the plugin example

- **Task:** C-INFRA-24
- **Tier:** T4 — Documentation bug / enhancement
- **Status:** resolved in 1.9.0 (verified)
- **Re-check 2026-12-26 (1.9.0):** `llms-full.txt` §7.1 and `llms/plugins.md` now include `client.config` in the `definePlugin` example and add a “Plugin Configuration Delivery (`config`, `server.config`, `client.config`)” section explaining serialization and client delivery (Coralite PR #360, `96f80937`).
- **Client-side action taken:** Authored `docs/plugins/authoring.md` documenting the `client.config` delivery pattern and updated `storage-plugin.js` to set `client.config`.
- **Issue URL:** https://github.com/tjdav/coralite/issues
- **Component:** `coralite` v1.0.0-rc.5–v1.8.0; fixed in `coralite` v1.9.0
- **Description:** The Coralite LLM reference's `definePlugin` example (§7.1) shows `client.context` but omits `client.config`. The published Coralite documentation at coralite.dev documents `client.config` as the sanctioned mechanism for passing build-time data to the client. The omission in the LLM reference caused the client team to conclude that no such mechanism existed, leading to a misdiagnosis (C-V-H) and an unnecessary workaround proposal.
- **Impact:** A verification task (C-V-H) concluded that plugin factory options cannot be delivered to the client at all. The correct mechanism (`client.config` → `pluginContext.config`) was discovered later. The misdiagnosis cost one verification cycle and one wrongly-scoped fix task.

### CF-008 — Horizontal virtualized `lists.bind` `scrollToKey` uses 800px fallback before layout

- **Task:** media viewer horizontal thumbnail strip (`feat/media-viewer-horizontal-thumb-strip`)
- **Tier:** T2 — Bug / integration footgun
- **Status:** resolved in 1.9.0 (verified)
- **Re-check 2026-12-26 (1.9.0):** Coralite PR #357 (`39f5a394`) queues windowed `scrollToKey()` requests while the active viewport size is zero and flushes the latest request through `ResizeObserver` once a real size is available (one animation frame for measured widths; missing keys preserve pending requests; removed keys drop; destroy cancels pending frames; visible calls stay immediate). Verified in 1.9.0: the 6 hidden-horizontal Coralite e2e tests pass; Atoll media viewer's 120-item strip centers correctly on first paint across mobile/tablet/desktop (`repeat-each=3`, 9 passed); and the Redmi Note 8T debug APK shows `61 of 120`, 16 mounted cells, `scrollWidth=7914`, current center `197` vs list center `196` (`delta=0`) using one `requestAnimationFrame` + `scrollToKey` call.
- **Client-side action taken:** Removed the previous non-zero `clientWidth` retry workaround from `media-viewer-panel.html`; the app calls `scrollToKey(currentId, { align: 'center' })` once after layout and relies on Coralite 1.9.0 to defer while hidden.
- **Issue URL:** https://github.com/tjdav/coralite/issues
- **Component:** `coralite` local `feat/lists-horizontal` (`a7c037cd` / merge `b16550ef`), fixed in `coralite` v1.9.0
- **Description:** In `virtual: 'window'` horizontal mode, `getContainerWidth()` returned `container.clientWidth || 800`. Calling `scrollToKey(key, { align: 'center' })` while the list container was still hidden/not laid out used the 800px fallback; after the container became visible the strip stayed off-center and did not self-correct. Reproduced in the media viewer on first paint of a 120-item strip: current thumbnail center was off by 217px on a 390px viewport, 100px at 1024px and 308px at 1440px.
- **Impact:** Horizontal virtual lists inside lazily revealed overlays/modals could land off-center when callers reasonably called `scrollToKey` right after a store update. Resolved in 1.9.0 by deferring until layout width is available.

---

## Coralite 1.5.0 findings from the living design spec (Phase 0)

Observed while building `packages/ui` + `packages/design` against 1.5.0; re-checked against `coralite@1.9.0` on 2026-12-26:

1. **Still valid (1.9.0):** `CORALITE-E105` — getters must destructure `{ state }` (or take the whole context identifier); a bare `state` parameter is rejected/analyzed as context. Validator `function-analyzer.js` and `CORALITE-E105` remain.
2. **Partly resolved (1.9.0):** Post-hydration parent→child attribute bindings (`<child label="{{ label }}">`) now update the child: a parent state change updated the child attribute and rendered text in a fixture. Pre-hydration attribute updates can still land before a child initializes its own state (Atoll `ui-panel` still re-reads its attributes in `client()` as a guard).
3. **Still valid (1.9.0):** `data-testid` is stripped from production builds unless `CORALITE_PRESERVE_TESTID=true` (or `preserveTestId: true`) is set; verified in a production fixture and `runtime.js`.
4. **Still valid (1.9.0):** `[hidden]` remains overridable by author CSS; a global `[hidden] { display: none !important; }` is needed (Coralite does not inject one).
5. **Still valid conceptually (1.9.0):** component CSS is scoped (`@scope` in current Coralite; formerly shadow/CSS scoping), so shared class names (`.c-btn`, etc.) must be defined in global CSS to reach every component.
6. **Resolved in 1.8.0 (still resolved in 1.9.0):** Binding the native `open` attribute on `<details open="{{ openAttr }}">` now expands/collapses the element on state change (fixture verified `details.open` toggled `false`→`true` with state).

These are documented in `docs/plan/authoring-rules.md` (which still records the historical 1.5.0 verification); no upstream issue has been filed for the remaining items.
