# Phase B — Setup

**File:** `spec/phases/02-phase-b-setup.md`
**Tasks:** 4
**Purpose:** Wipe `packages/app` clean, install the Coralite build pipeline, add the wrapper stubs, establish design tokens with safe-area insets, provision the test infrastructure (web + native), and land a "Hello World" page that builds for all six target platforms.
**Dependencies:** Phase A merged. All 14 verification reports in `client-verification.md`.

---

## 1. Phase outcome

When Phase B is done, `packages/app` is an empty-but-wired Coralite application. The build pipeline produces a `dist/` that Capacitor and Tauri can wrap. The design tokens and safe-area insets are in place. Playwright runs against a hello-world page across three viewports. Appium and `tauri-driver` can drive the wrapper stubs and produce a green smoke test on each of the six target platforms.

The phase ends with six green "Hello World" tests — one per platform — proving the entire build and test chain works. Every subsequent phase adds features to this skeleton without touching the pipeline.

If Phase B is done wrong, every phase after it pays the cost. This is the phase where shortcuts compound. It is deliberately not rushed.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — cross-platform webview parity. Tells us which webviews we're building against, what capabilities are guaranteed, and any platform-specific quirks the build pipeline must account for.
- **V2-V-16** — native test infrastructure. Tells us which CI runners are required, which automation framework works per platform, and any procurement that must happen before V2-00e can complete.

From the environment:

- Monorepo skeleton at `<repo>/` with `pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.nvmrc` (Node version pinned)
- `packages/app/` exists and is empty
- `packages/bot/` exists (owned by bot team, do not modify)
- Coralite v1 installed as workspace dependency
- Apple Developer Program membership (for signing, TestFlight, APNs — needed by V2-00e if iOS is required)
- Google Play Developer account (for Play Console internal track — needed by V2-00e if Android is required)
- Windows codesigning certificate — **start the acquisition now if not already started**. 1–2 week lead time. Not needed by V2-00e (test harness doesn't require distribution signing) but will gate V2-59 later.

---

## 3. Task bodies

### Wave structure

- **Wave 1** — V2-00b (sequential — everything else depends on it)
- **Wave 2** — V2-00c, V2-00d, V2-00e (parallel)

---

### V2-00b — Clean slate, Coralite config, build pipeline, wrapper stubs

**Size:** M
**Spec reference:** Coralite guide §1 (Getting Started), §13 (Plugins), §14 (Configuration); Client Spec §4.3 (Directory Structure), §4.4 (Plugin Architecture)

**Deliverables:**

```
packages/app/
├── package.json
├── tsconfig.json
├── coralite.config.js
├── capacitor.config.ts
├── tauri.conf.json
├── playwright.config.js                (initial stub; expanded in V2-00d)
├── .gitignore
├── src/
│   └── pages/
│       └── index.html                  (Hello World)
└── styles/
    └── main.css                        (minimal; expanded in V2-00c)
```

**Requirements:**

1. **Wipe `packages/app/`.** The task begins with `rm -rf packages/app/* packages/app/.[!.]*`. Verify with `ls -la packages/app` that only `.` and `..` remain. Do not touch `packages/bot/` or anything at the repo root.

2. **`package.json`** — name `@atoll/app`, private, ESM (`"type": "module"`). Scripts:
   ```json
   {
     "dev": "coralite dev",
     "build": "coralite build",
     "preview": "coralite preview",
     "test": "pnpm test:batch smoke",
     "test:batch": "playwright test --project=$0",
     "test:native": "node scripts/native-test-runner.js --batch=$0",
     "check-batches": "node scripts/check-batches.js",
     "typecheck": "tsc --noEmit"
   }
   ```
   Dependencies: `coralite` (pinned to the exact version in the root lockfile), `@floating-ui/dom`. Dev dependencies: `@playwright/test`, `@axe-core/playwright`. Full dependency list grows in later phases; this is the minimum for a hello-world build.

3. **`tsconfig.json`** — extends `../../tsconfig.base.json`. `compilerOptions.checkJs: true`, `allowJs: true`, `module: "esnext"`, `moduleResolution: "bundler"`, `target: "ES2024"`, `strict: true`, `noEmit: true`. Include `src/**/*.js`, `src/**/*.ts`, `coralite.config.js`, `capacitor.config.ts`. Exclude `node_modules`, `dist`, `.coralite`.

4. **`coralite.config.js`** — minimal but complete:
   ```js
   import { defineConfig } from 'coralite'

   export default defineConfig({
     output: 'dist',
     components: 'src/components',
     pages: 'src/pages',
     public: 'public',
     baseURL: '/',
     cleanUrls: true,
     viewTransitions: true,
     incremental: true,
     store: {
       currentUser: null,
       isAuthenticated: false,
       capabilities: null,
       rooms: {},
       roomOrder: [],
       selectedRoomId: null,
       unreadCounts: {},
       members: {},
       activeCall: null,
       activeSessions: {},
       settings: {},
       ui: { activeRail: 'chat', modal: null, toasts: [] }
     },
     plugins: [],
     assets: [],
     csp: { enabled: false },
     server: { port: 3000 },
     styles: { input: ['styles/main.css'] }
   })
   ```
   Notes:
   - `plugins` is empty. Auth, storage, and other plugins are added in Phase C.
   - `components` and `pages` directories are declared but may not exist yet; Coralite creates them on first build.
   - `csp.enabled: false` during setup. The production CSP configuration is added in the CSP task (later phase).
   - `store` shape is declared here so the config file doesn't churn later. No store code ships yet — the store plugin lands in Phase C.

5. **`capacitor.config.ts`** — stub pointing at `dist/`:
   ```ts
   import type { CapacitorConfig } from '@capacitor/cli'

   const config: CapacitorConfig = {
     appId: 'chat.atoll.client',
     appName: 'Atoll Chat',
     webDir: 'dist',
     server: {
       androidScheme: 'https'
     }
   }

   export default config
   ```
   Do not run `npx cap add ios` or `npx cap add android` yet. Those directories are created in V2-55. This task produces the config file only.

6. **`tauri.conf.json`** — stub pointing at `dist/`:
   ```json
   {
     "$schema": "https://schema.tauri.app/config/2",
     "productName": "Atoll Chat",
     "version": "0.1.0",
     "identifier": "chat.atoll.client",
     "build": {
       "frontendDist": "../dist",
       "devUrl": "http://localhost:3000"
     },
     "app": {
       "windows": [{ "title": "Atoll Chat", "width": 1280, "height": 800 }]
     },
     "bundle": {
       "active": true,
       "identifier": "chat.atoll.client"
     }
   }
   ```
   Do not create `src-tauri/` yet. That's V2-56. This task produces the config file only.

7. **`src/pages/index.html`** — Hello World page:
   ```html
   <!DOCTYPE html>
   <html lang="en">
   <head>
     <meta charset="UTF-8">
     <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
     <title>Atoll Chat — Setup</title>
   </head>
   <body>
     <main class="app-setup">
       <h1>Atoll Chat</h1>
       <p>Build pipeline operational.</p>
       <p class="check">Coralite version: <span data-coralite-version>loading</span></p>
       <p class="check">Safe area top: <span data-safe-area-top>—</span></p>
     </main>
     <script type="module">
       import { version } from 'coralite'
       document.querySelector('[data-coralite-version]').textContent = version
       const probe = getComputedStyle(document.documentElement)
         .getPropertyValue('--safe-area-inset-top')
       document.querySelector('[data-safe-area-top]').textContent =
         probe.trim() || '0px (not yet defined)'
     </script>
   </body>
   </html>
   ```
   `viewport-fit=cover` is required for safe-area insets to resolve on iOS. On the web it's harmless. On Tauri it's harmless.

8. **`styles/main.css`** — minimal file for the build pipeline. This will be fully replaced by V2-00c. For now:
   ```css
   :root {
     --safe-area-inset-top: env(safe-area-inset-top, 0px);
     --safe-area-inset-right: env(safe-area-inset-right, 0px);
     --safe-area-inset-bottom: env(safe-area-inset-bottom, 0px);
     --safe-area-inset-left: env(safe-area-inset-left, 0px);
   }
   body {
     margin: 0;
     font-family: system-ui, sans-serif;
   }
   .app-setup {
     padding: 2rem;
     padding-top: calc(2rem + var(--safe-area-inset-top));
     padding-bottom: calc(2rem + var(--safe-area-inset-bottom));
   }
   ```

9. **`.gitignore`** — ignore `dist/`, `.coralite/`, `node_modules/`, `test-results/`, `playwright-report/`, `ios/`, `android/`, `src-tauri/`, `*.log`.

10. **Build pipeline verification.** `pnpm install` at the repo root. `pnpm --filter @atoll/app build`. Verify:
    - Build completes without errors
    - `dist/index.html` exists
    - `dist/assets/` exists (may be empty or contain JS/CSS hashes depending on Coralite output)
    - No `.coralite/` directory left behind after build (or it's emptied — check Coralite's incremental cache behavior)

11. **Dev pipeline verification.** `pnpm --filter @atoll/app dev`. Verify:
    - Server starts on `http://localhost:3000`
    - Page loads with "Atoll Chat" heading
    - Coralite version is printed
    - Safe area inset is displayed as `0px` on desktop browsers (correct — no inset)
    - Ctrl+C stops the server cleanly

12. **Wrapper stub verification.**
    - `capacitor.config.ts` parses without error (run `npx tsc --noEmit` on it)
    - `tauri.conf.json` parses without error (validate with the Tauri schema URL)
    - Both point at `dist/` (relative path `../dist` from `src-tauri/` for Tauri — this is the intended final location even though `src-tauri/` doesn't exist yet)

**Constraints:**

- Do not create `src/components/`, `src/extensions/`, `src/lib/`, `src/plugins/`, `migrations/`, `public/`, `locales/`, `assets/`. Those directories are created by the tasks that populate them.
- Do not install Coralite's peer plugins yet (auth, storage, etc.). Only `coralite` itself.
- Do not install any native packages (`@capacitor/core`, `@tauri-apps/api`). The wrappers stubs reference configs only; the actual packages install in V2-55 and V2-56.
- Do not configure CSP. It's enabled in a later phase with a full directive set.
- Do not run `npx cap init` or `npx tauri init`. Those commands generate directory structures that will be superseded by V2-55/V2-56.

**Acceptance criteria:**

1. `ls -la packages/app` after the wipe shows only `.` and `..` — the wipe completed before any new files are written.
2. `pnpm --filter @atoll/app build` exits 0 and produces `dist/index.html`.
3. `dist/index.html` contains `<h1>Atoll Chat</h1>` in the built output.
4. `pnpm --filter @atoll/app dev` serves the page, and Playwright (once V2-00d exists) can load it at `http://localhost:3000`.
5. `npx tsc --noEmit packages/app/capacitor.config.ts` exits 0.
6. The Tauri config validates against its published schema (via `tauri dev` dry run or a JSON schema validator).
7. `packages/bot/` is unchanged (diff before/after shows no modifications).
8. `git diff --stat` at end of task lists every file created, none at repo root modified.

**Verification steps:**

```bash
cd packages/app
rm -rf * .[!.]*        # wipe (must happen first)
ls -la                 # confirm empty
# ... create files ...
cd ../..
pnpm install
pnpm --filter @atoll/app build
test -f packages/app/dist/index.html && echo "BUILD OK"
pnpm --filter @atoll/app dev &
DEV_PID=$!
sleep 2
curl -sf http://localhost:3000 | grep -q "Atoll Chat" && echo "DEV OK"
kill $DEV_PID
npx tsc --noEmit packages/app/capacitor.config.ts && echo "CAPACITOR CONFIG OK"
```

**Out of scope:**

- Real components, plugins, or extensions
- Coralite plugin registration (Phase C)
- Tailwind, design tokens (V2-00c)
- Playwright setup beyond the config file (V2-00d)
- Capacitor or Tauri project directories (V2-55, V2-56)
- Any native dependencies

**Notes for future readers:**

The `coralite.config.js` file declares the full store shape even though no store code ships until V2-08. This is deliberate — it means the config file doesn't churn when the store plugin lands. Future you will appreciate not seeing `store: {}` replaced with `store: { ... 20 keys ... }` in a diff.

The `viewport-fit=cover` meta tag is not optional. Without it, `env(safe-area-inset-*)` resolves to `0px` even on iOS devices with a notch. This is the single most-missed line in native webview setup, and it produces no error — just subtly broken layouts on specific devices. It's here so it can't be missed.

The wrapper stubs point at `dist/` even though neither `ios/`, `android/`, nor `src-tauri/` exist yet. This means when V2-55 and V2-56 run `cap add` and `tauri init`, the configs already know where to find the build output. The stubs are load-bearing for those tasks.

---

### V2-00c — Design tokens, safe-area insets, base CSS

**Size:** S
**Spec reference:** Client Spec §5 (Design System), §6.5 (Safe Areas), §19.3 (Shared CSS)

**Deliverables:**

```
packages/app/styles/
├── main.css                    (entry; imports the rest)
├── tokens.css                  (all custom properties)
├── reset.css                   (minimal reset)
├── base.css                    (body, typography, common element styles)
└── utilities.css               (Tailwind directives + a small set of utility classes)
```

**Requirements:**

1. **`tokens.css`** — full token set, grouped and documented. Every token is a CSS custom property under `:root`. Categories:

   - **Safe areas:**
     ```css
     --safe-area-inset-top: env(safe-area-inset-top, 0px);
     --safe-area-inset-right: env(safe-area-inset-right, 0px);
     --safe-area-inset-bottom: env(safe-area-inset-bottom, 0px);
     --safe-area-inset-left: env(safe-area-inset-left, 0px);
     --safe-area-inset-top-including-navbar: calc(env(safe-area-inset-top, 0px) + var(--navbar-height, 0px));
     --safe-area-inset-bottom-including-navbar: calc(env(safe-area-inset-bottom, 0px) + var(--navbar-height, 0px));
     ```

   - **Accent palette (locked per §5.3):**
     ```css
     --accent-500: #2FB6AA;          /* Lagoon Blue */
     --accent-700: #297370;          /* Dark Aquamarine */
     --accent-warm-500: #EC7562;     /* Coral Reef */
     --neutral-warm-50: #F9F1E4;     /* Papaya Whip */
     --neutral-warm-200: #E0C0A9;    /* Beige Skin */
     ```

   - **Semantic surfaces:**
     ```css
     --surface-0: #ffffff;
     --surface-1: #f5f5f5;
     --surface-2: #eaeaea;
     --surface-3: #d9d9d9;
     --text-primary: #111111;
     --text-muted: #666666;
     --border-1: #e0e0e0;
     --divider: #eeeeee;
     --bubble-incoming: var(--surface-1);
     --bubble-outgoing: var(--accent-500);
     --danger: #e55050;
     --success: #4caf50;
     --warning: #ffa726;
     ```

   - **Spacing scale (4px base):**
     ```css
     --space-0: 0;
     --space-1: 0.25rem;
     --space-2: 0.5rem;
     --space-3: 0.75rem;
     --space-4: 1rem;
     --space-6: 1.5rem;
     --space-8: 2rem;
     --space-12: 3rem;
     --space-16: 4rem;
     ```

   - **Typography:**
     ```css
     --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
     --font-mono: ui-monospace, "SF Mono", Consolas, monospace;
     --font-size-xs: 0.75rem;
     --font-size-sm: 0.875rem;
     --font-size-base: 1rem;
     --font-size-lg: 1.125rem;
     --font-size-xl: 1.25rem;
     --font-size-2xl: 1.5rem;
     --font-weight-normal: 400;
     --font-weight-medium: 500;
     --font-weight-semibold: 600;
     --font-weight-bold: 700;
     --line-height-tight: 1.25;
     --line-height-normal: 1.5;
     ```

   - **Radii, shadows, motion:**
     ```css
     --radius-sm: 4px;
     --radius-md: 8px;
     --radius-lg: 12px;
     --radius-xl: 18px;
     --radius-full: 9999px;
     --shadow-1: 0 1px 2px rgba(0,0,0,0.05);
     --shadow-2: 0 2px 8px rgba(0,0,0,0.08);
     --shadow-3: 0 4px 16px rgba(0,0,0,0.12);
     --motion-duration-fast: 120ms;
     --motion-duration-normal: 200ms;
     --motion-duration-slow: 320ms;
     --motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
     --motion-ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
     ```

   - **Z-index scale:**
     ```css
     --z-tooltip: 100;
     --z-dropdown: 200;
     --z-popover: 300;
     --z-autocomplete: 300;
     --z-picker: 300;
     --z-contextmenu: 400;
     --z-drawer: 500;
     --z-sheet: 600;
     --z-modal: 700;
     --z-toast: 800;
     ```

   - **Layout metrics:**
     ```css
     --rail-width: 64px;
     --list-panel-width-min: 320px;
     --list-panel-width-max: 400px;
     --header-height: 56px;
     --bottom-nav-height: 56px;
     --navbar-height: 0px;   /* overridden on platforms with a chrome bar */
     ```

2. **`reset.css`** — minimal reset. `box-sizing: border-box` on all elements. `margin: 0` on body, h1–h6, p, ul, ol, figure, blockquote, dl, dd. `padding: 0` on ul, ol. `list-style: none` on ul, ol. `button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer }`. `a { color: inherit; text-decoration: none }`. `img, video { max-width: 100%; height: auto; display: block }`. `input, textarea, select { font: inherit }`. `[hidden] { display: none !important }`. No aggressive stripping.

3. **`base.css`** — body typography, link styling, code styling. `body { font-family: var(--font-sans); font-size: var(--font-size-base); line-height: var(--line-height-normal); color: var(--text-primary); background: var(--surface-0); -webkit-font-smoothing: antialiased }`. Safe-area aware `main { min-height: 100dvh }`. Root-level `overflow-x: hidden` to prevent horizontal scroll from full-bleed content.

4. **`utilities.css`** — Tailwind directives (if using Tailwind) or a minimal set of utility classes:
   ```css
   @tailwind base;
   @tailwind components;
   @tailwind utilities;
   ```
   Plus a small handful of project-specific utilities that Tailwind doesn't cover: `.sr-only`, `.safe-top`, `.safe-bottom`, `.safe-left`, `.safe-right` (each applying the corresponding safe-area inset as padding). If not using Tailwind, provide a minimal utility set for `display: flex`, `gap`, `padding`, `margin`, `text-align`, `hidden`.

   **Decision for this task:** use Tailwind. The plan's design-system section assumes Tailwind utilities plus Coralite scoped styles. Install `tailwindcss`, `postcss`, `autoprefixer`. Add `tailwind.config.js` and `postcss.config.js`. `tailwind.config.js` extends theme with the design tokens (spacing scale, colors, fonts).

5. **`main.css`** — imports in the correct order:
   ```css
   @import './tokens.css';
   @import './reset.css';
   @import './base.css';
   @import './utilities.css';
   ```

6. **`dark` mode scaffolding.** Define semantic tokens that will be overridden under `[data-theme="dark"]`. V2-00c only needs to *establish* the mechanism, not the full dark palette. Add a stub:
   ```css
   [data-theme="dark"] {
     /* Populated in the theme task; mechanism established now */
     --surface-0: #1a1a1a;
     --surface-1: #252525;
     --surface-2: #333333;
     --surface-3: #444444;
     --text-primary: #f5f5f5;
     --text-muted: #999999;
     --accent-500: #4DD0C4;          /* brightened per §5.3 */
     --border-1: #333333;
     --divider: #333333;
   }
   ```
   Full dark-mode completion happens in the theme plugin task.

7. **Reduce motion:**
   ```css
   @media (prefers-reduced-motion: reduce) {
     *, *::before, *::after {
       animation-duration: 0.01ms !important;
       animation-iteration-count: 1 !important;
       transition-duration: 0.01ms !important;
       scroll-behavior: auto !important;
     }
   }
   ```

8. **Update `src/pages/index.html`** to use tokens and safe areas:
   ```html
   <main class="app-setup safe-top safe-bottom">
     <h1>Atoll Chat</h1>
     <p>Design tokens loaded.</p>
     <div class="token-preview">
       <span class="swatch" data-swatch="accent">Accent</span>
       <span class="swatch" data-swatch="surface-2">Surface 2</span>
       <span class="swatch" data-swatch="danger">Danger</span>
     </div>
   </main>
   ```

   Add to the page CSS (or `<style>` block):
   ```css
   .swatch {
     display: inline-block;
     padding: var(--space-2) var(--space-3);
     border-radius: var(--radius-md);
   }
   .swatch[data-swatch="accent"] { background: var(--accent-500); color: var(--surface-0); }
   .swatch[data-swatch="surface-2"] { background: var(--surface-2); }
   .swatch[data-swatch="danger"] { background: var(--danger); color: var(--surface-0); }
   ```

**Constraints:**

- Do not define light/dark variations of every token yet. Only the semantic tokens that the theme plugin will fully populate.
- Do not add Tailwind plugins (`@tailwindcss/forms`, `@tailwindcss/typography`) yet. Add them in the task that first needs them.
- Do not add component-scoped tokens. Tokens live globally.
- Do not hardcode color values in `main.css` or `base.css`. Everything reads from tokens.

**Acceptance criteria:**

1. `pnpm --filter @atoll/app build` succeeds.
2. `dist/assets/*.css` exists and contains `--accent-500: #2FB6AA` and the safe-area tokens.
3. `pnpm --filter @atoll/app dev` serves a page where:
   - The heading "Atoll Chat" renders
   - Three swatches render with the expected colors
   - On a desktop browser, safe-area insets resolve to `0px`
4. Playwright screenshot (once V2-00d exists) on:
   - Desktop viewport (1920×1080): swatches visible, no safe-area gaps
   - Tablet viewport (834×1112): swatches visible, no safe-area gaps
   - Mobile viewport (390×844): swatches visible, safe-area gaps where simulated (Playwright can't simulate iOS notch; verify with empty env vars)
5. `prefers-reduced-motion: reduce` disables animations (verify with `page.emulateMedia({ reducedMotion: 'reduce' })`).
6. `[data-theme="dark"]` set on `<html>` produces a dark background and light text.

**Verification steps:**

```bash
pnpm --filter @atoll/app build
grep -q "accent-500" packages/app/dist/assets/*.css && echo "TOKENS BUILT"
grep -q "safe-area-inset-top" packages/app/dist/assets/*.css && echo "SAFE AREAS BUILT"
pnpm --filter @atoll/app dev &
DEV_PID=$!
sleep 2
curl -sf http://localhost:3000 | grep -q "Atoll Chat" && echo "SERVES"
kill $DEV_PID
```

**Out of scope:**

- Full dark-mode palette (theme plugin)
- Per-room theme tokens (per-room theme UI deferred to v1.1; the token architecture supports it)
- Component-specific design tokens (each component uses the global tokens)
- Additional Tailwind plugins beyond the base

**Notes for future readers:**

The safe-area tokens are defined at `:root` and use `env()` with fallbacks. This means they resolve to `0px` everywhere safe areas don't apply, and to the actual inset on iOS devices with notches. Every full-screen surface reads `var(--safe-area-inset-top)` etc. and applies them as padding. This is the single mechanism by which the app respects iOS notches, Android gesture bars, and macOS traffic-light buttons — no per-component safe-area code is ever needed.

The `.safe-top`, `.safe-bottom`, `.safe-left`, `.safe-right` utility classes apply the insets as padding. Any component that renders edge-to-edge can opt in by adding the class. The rest of the app uses the raw token values inside its own styles.

The dark-mode block is a stub. It's here so the `[data-theme="dark"]` attribute has a mechanism to hang off when the theme plugin lands. Populating it fully is the theme plugin's job.

---

### V2-00d — Test batch model and Playwright

**Size:** S
**Spec reference:** Continuation Guide §10.6 (Tests), Client Spec §22 (Plugin Inventory)

**Deliverables:**

```
packages/app/
├── playwright.config.js
├── test-batches.js
├── scripts/
│   └── check-batches.js
├── tests/
│   └── smoke/
│       ├── app-loads.spec.js
│       └── viewports.spec.js
└── test-results/
    └── .gitkeep
```

**Requirements:**

1. **`playwright.config.js`** — configures Playwright with:
   - `testDir: './tests'`
   - Projects for each viewport: `desktop-chromium`, `desktop-firefox`, `desktop-safari`, `mobile-chromium`, `mobile-safari`, `tablet-chromium`
   - Desktop viewport: `{ width: 1920, height: 1080 }`
   - Mobile viewport: `{ width: 390, height: 844 }` (iPhone 14)
   - Tablet viewport: `{ width: 834, height: 1112 }` (iPad Air)
   - `webServer: { command: 'pnpm dev', url: 'http://localhost:3000', reuseExistingServer: !process.env.CI }`
   - Screenshots: `only-on-failure` by default; `trace: 'retain-on-failure'`
   - `reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]`
   - `use: { baseURL: 'http://localhost:3000', trace: 'retain-on-failure' }`

2. **`test-batches.js`** — manifest of test batches:
   ```js
   export const batches = {
     smoke: ['tests/smoke/**/*.spec.js'],
     // Additional batches added by later tasks:
     // foundation: [...],
     // auth: [...],
     // chat: [...],
     // messaging: [...],
     // attachments: [...],
     // calls: [...],
     // settings: [...],
     // curation: [...],
     // extensions: [...],
     // accessibility: [...],
     // v2-smoke: [...]
   }

   export const nativeBatches = {
     smoke: ['tests/native/smoke/**/*.spec.js']
   }
   ```

3. **`scripts/check-batches.js`** — verifies:
   - Every test file under `tests/` matches exactly one batch in `test-batches.js`
   - No test file is orphaned (present on disk but not in any batch)
   - No batch lists a file that doesn't exist
   - No file is listed in multiple batches
   - Exits 0 if valid, exits 1 with a list of violations otherwise

4. **`pnpm test:batch <name>`** — runs the batch's tests:
   ```bash
   playwright test $(node -e "import('./test-batches.js').then(m => console.log(m.batches[process.argv[1]].join(' ')))" <name>)
   ```

5. **`tests/smoke/app-loads.spec.js`** — one test that verifies:
   - The page loads at `http://localhost:3000`
   - The heading "Atoll Chat" is visible
   - No console errors (via `page.on('console', ...)`)
   - No uncaught page errors (via `page.on('pageerror', ...)`)

6. **`tests/smoke/viewports.spec.js`** — three tests that verify the page renders at each viewport:
   - Desktop: `.app-setup` heading is visible, swatches are visible
   - Tablet: same
   - Mobile: same
   - Each captures a screenshot into `test-results/smoke-<viewport>.png`

7. **`@axe-core/playwright` integration** in `tests/smoke/app-loads.spec.js`:
   - Run `await new AxeBuilder({ page }).analyze()` on the page
   - Assert `violations.length === 0`
   - If violations exist, list them in the failure message

8. **`test-results/.gitkeep`** — ensures the directory exists in git but its contents don't.

9. **Playwright install verification.** In CI and locally, `npx playwright install --with-deps chromium firefox webkit` must succeed. Add to a README note.

**Constraints:**

- Do not set up native test infrastructure here. That's V2-00e.
- Do not write any test that isn't a smoke test. Feature tests land with the features.
- Do not use test IDs beyond what's on the hello-world page. The `data-coralite-version` and `data-safe-area-top` attributes are the only selectors this task relies on.
- Do not configure Playwright sharding or workers. Defaults are fine for a single-page test.

**Acceptance criteria:**

1. `pnpm test:batch smoke` runs the smoke batch and passes across all six viewports.
2. `pnpm check-batches` exits 0.
3. Playwright report generates at `playwright-report/index.html`.
4. Screenshots from `viewports.spec.js` are saved and non-blank (verify by opening them — no all-white or all-black images).
5. `@axe-core/playwright` reports zero WCAG violations on the hello-world page.
6. Console error listener catches a deliberately broken page when temporarily injected (verify the mechanism works by temporarily adding `throw new Error('test')` — confirm the test fails, then remove).
7. `webServer` reuses an existing dev server when `reuseExistingServer: !process.env.CI` is true.

**Verification steps:**

```bash
cd packages/app
npx playwright install --with-deps chromium firefox webkit
pnpm test:batch smoke
pnpm check-batches
test -f playwright-report/index.html && echo "REPORT OK"
ls test-results/*.png | wc -l   # should be 6 (3 viewports x 2 shots)
```

**Out of scope:**

- Feature tests
- Native test setup (V2-00e)
- Visual regression testing (Playwright's `toHaveScreenshot` is available; visual regression baselines start in Phase C)
- CI workflow file (V2-61 configures the full CI)

**Notes for future readers:**

The test batch model is essential for keeping test runs fast. Without it, running the full suite on every change takes minutes. With it, a single feature's tests run in seconds. Every task that adds tests adds a batch to `test-batches.js`. `check-batches.js` enforces this — no orphan test files, no orphan batch entries.

The `webServer.reuseExistingServer` setting means that in local development, if you already have `pnpm dev` running in another terminal, Playwright uses it instead of starting a new one. In CI, it always starts fresh (`!process.env.CI` evaluates to `false`).

The six viewports are not five separate feature tests — they're five runs of the same test. The `smoke` batch is one file, but Playwright runs it six times (once per project). This is how cross-platform coverage scales without multiplying the test files.

`@axe-core/playwright` runs on the smoke test to establish the a11y baseline. Every subsequent task that adds a user-facing surface should also run `@axe-core/playwright` on its tests. The a11y track (V2-138) formalizes this, but the mechanism is here from day one.

---

### V2-00e — Native test harness (Appium, tauri-driver, CI)

**Size:** L
**Spec reference:** Client Spec §19 (Cross-Platform), §10.10 (Native test runs)

**Deliverables:**

```
packages/app/
├── scripts/
│   └── native-test-runner.js
├── tests/
│   └── native/
│       └── smoke/
│           ├── ios.spec.js
│           ├── android.spec.js
│           ├── macos.spec.js
│           ├── windows.spec.js
│           └── linux.spec.js
├── native-tests/
│   ├── ios/
│   │   ├── appium.config.js
│   │   └── wdio.config.js
│   ├── android/
│   │   ├── appium.config.js
│   │   └── wdio.config.js
│   └── tauri/
│       ├── wdio.config.js               (macOS)
│       ├── wdio.windows.config.js       (Windows)
│       └── wdio.linux.config.js         (Linux)
└── docs/
    └── native-testing.md
```

**Requirements:**

1. **Provision CI runners.** Based on V2-V-16's report, configure the following GitHub Actions runners in a workflow file (not yet wired to run on every commit — that's V2-61):
   - iOS: `macos-14` or a self-hosted Mac runner (per V2-V-16's determination)
   - Android: `ubuntu-latest` with an emulator setup step
   - macOS: `macos-14`
   - Windows: `windows-latest`
   - Linux: `ubuntu-latest` with WebKitGTK dependencies installed
   
   Document the runner setup in `docs/native-testing.md`.

2. **iOS Appium config.** `native-tests/ios/appium.config.js`:
   ```js
   export default {
     platformName: 'iOS',
     'appium:automationName': 'XCUITest',
     'appium:deviceName': 'iPhone 15',
     'appium:platformVersion': '17.0',
     'appium:app': 'ios/App/build/Release-iphonesimulator/Atoll Chat.app', // path stub; real app arrives in V2-55
     'appium:noReset': true,
     'appium:wdaStartupRetries': 4,
     'appium:wdaStartupRetryInterval': 20000
   }
   ```

3. **Android Appium config.** `native-tests/android/appium.config.js`:
   ```js
   export default {
     platformName: 'Android',
     'appium:automationName': 'UiAutomator2',
     'appium:deviceName': 'emulator-5554',
     'appium:app': 'android/app/build/outputs/apk/debug/app-debug.apk', // path stub; real app arrives in V2-55
     'appium:autoGrantPermissions': true,
     'appium:noReset': true
   }
   ```

4. **Tauri driver configs.** `native-tests/tauri/wdio.config.js` (macOS), `wdio.windows.config.js` (Windows), `wdio.linux.config.js` (Linux). Each uses `tauri-driver` as the WebDriver backend. Example for macOS:
   ```js
   export const config = {
     runner: 'local',
     specs: ['./tests/native/smoke/macos.spec.js'],
     capabilities: [{
       'tauri:options': {
         application: 'src-tauri/target/release/bundle/macos/Atoll Chat.app/Contents/MacOS/atoll-chat' // stub; real app arrives in V2-56
       }
     }],
     port: 4444,
     path: '/',
     maxInstances: 1
   }
   ```

5. **`scripts/native-test-runner.js`** — orchestrates:
   - Starts `tauri-driver` for the target platform (or Appium server for iOS/Android)
   - Runs the corresponding WDIO spec
   - Reports pass/fail
   - Cleans up the driver process
   
   Usage: `pnpm test:native ios` / `pnpm test:native android` / `pnpm test:native macos` / `pnpm test:native windows` / `pnpm test:native linux`

6. **Smoke tests.** Each of the five files under `tests/native/smoke/`:
   - Loads the app in the target platform's webview
   - Asserts the page title is "Atoll Chat"
   - Asserts `h1` text content contains "Atoll Chat"
   - Asserts no uncaught errors (via webview console listener)
   - Captures a screenshot into `test-results/native-<platform>.png`
   
   These tests initially target a stub app (per V2-00b's wrapper configs). They become real once V2-55 (Capacitor) and V2-56 (Tauri) produce actual apps. The smoke tests are written now and pass against the empty stub webview; later phases add real feature tests.

7. **Native test cadence.** In `test-batches.js`, `nativeBatches.smoke` is registered. The nightly workflow (a placeholder GitHub Actions file, `ci/native-nightly.yml`) runs all five native smoke tests nightly. Not on every commit — the cost per run is high.

8. **Documentation.** `docs/native-testing.md` covers:
   - How to run native tests locally on each platform
   - Which CI runners are required
   - How to update the Appium/tauri-driver configs when the app path changes (per V2-55/56)
   - Known quirks per platform (from V2-V-16)
   - Cost estimate per nightly run

9. **Failure handling.** If a native test fails:
   - Log the screenshot to `test-results/native-<platform>-fail.png`
   - Log the webview console to `test-results/native-<platform>-console.log`
   - Do not retry automatically — native test flakiness indicates infrastructure problems that should be investigated

**Constraints:**

- Do not add real feature tests here. Only the smoke tests described above.
- Do not wire native tests to per-PR CI. They run nightly.
- Do not install Appium globally. Use `npx appium` or a workspace dev dependency.
- Do not add platform-specific test IDs to components. The tests use the standard `[data-testid]` attribute; components add those attributes as features arrive.

**Acceptance criteria:**

1. `pnpm test:native ios` runs against the iOS Simulator and passes with a screenshot saved.
2. `pnpm test:native android` runs against the Android Emulator and passes.
3. `pnpm test:native macos` runs against the macOS Tauri stub and passes.
4. `pnpm test:native windows` runs against Windows (locally on a Windows machine or in a Windows CI runner) and passes.
5. `pnpm test:native linux` runs against Linux WebKitGTK and passes.
6. `ci/native-nightly.yml` exists and is syntactically valid (does not need to have run yet — it runs on schedule once merged).
7. `docs/native-testing.md` documents the setup and cost for each platform.

**Verification steps:**

```bash
# iOS (requires macOS with Xcode installed)
pnpm test:native ios

# Android (requires Android SDK + emulator)
pnpm test:native android

# macOS (requires macOS with tauri-driver installed)
npx tauri-driver --port 4444 &
pnpm test:native macos
kill %1

# Windows (on a Windows machine or CI)
pnpm test:native windows

# Linux (requires WebKitGTK dev packages)
pnpm test:native linux
```

**Out of scope:**

- Feature tests on native platforms (added per-feature)
- Distribution build pipeline (V2-57, V2-58, V2-59)
- Signing configuration
- App Store / Play Store submission
- Automated visual regression on native (screenshots are captured but not diffed)

**Notes for future readers:**

Native test infrastructure has to exist before features land, or the features ship untested on mobile. It's tempting to defer this until "we have something worth testing," but by the time we have something worth testing, the infrastructure setup takes a week and delays the features.

The stub app paths in the Appium and tauri-driver configs point at paths that don't exist yet (e.g., `ios/App/build/Release-iphonesimulator/Atoll Chat.app`). This is intentional. When V2-55 and V2-56 produce real builds, they land at exactly these paths. The smoke tests will start working against the real app without any config changes.

The native tests are deliberately minimal. Five tests, one per platform, each asserting "the webview loads, the title is correct, no errors." That's enough to prove the harness works. When features arrive, their tests get added to the same directories, and they inherit all the harness scaffolding.

The nightly cadence is a cost decision. Native CI runs are expensive — macOS runners cost ~$0.08/min, and iOS test suites take 5–15 minutes per run. Running nightly means ~$10–30/month per platform. Running per-PR would be 20–50× that. The nightly cadence catches infrastructure regressions without blowing the budget.

---

## 4. Phase acceptance criteria

The phase is complete when:

1. `packages/app` builds for web and produces `dist/index.html` that loads with "Atoll Chat" rendered.
2. Design tokens are in `dist/assets/*.css`, including accent palette and safe-area insets.
3. `pnpm test:batch smoke` passes across all six webview test projects (desktop/mobile/tablet × Chromium/Firefox/Safari where applicable).
4. `pnpm check-batches` exits 0.
5. `@axe-core/playwright` reports zero violations on the hello-world page.
6. All five native smoke tests (`pnpm test:native <platform>`) pass against their target platforms using the wrapper stubs.
7. `docs/native-testing.md` documents the harness for future task authors.
8. `packages/bot/` is unchanged from the beginning of the phase (verified by `git diff --stat packages/bot/`).
9. Windows codesigning certificate acquisition has been initiated (status tracked separately, but confirmed started during this phase).
10. `client-verification.md` has been appended with a new section "Phase B environment" documenting:
    - The Coralite version pinned
    - The design tokens file path
    - The Playwright config
    - The Appium/tauri-driver config paths
    - The CI runner identifiers per platform

---

## 5. What this unlocks

- **Phase C (Foundation)** begins immediately — the plugin authoring tasks need the config file, the tokens, and the test harness. All three are in place.
- **All subsequent phases** inherit the build pipeline, the test batch model, and the native test harness. None of them need to touch `coralite.config.js` for infrastructure reasons — only to add plugin registrations and (later) CSP configuration.
- **Phase P (Platform capabilities)** can start writing native transports as soon as V2-00e is merged — they'll add tests to the existing native test scaffold rather than building it from scratch.
- **Phase Q (Build pipelines)** uses the CI runners and configs from V2-00e as the foundation for distribution builds.

---

## 6. Deferred from this phase

- **Full CSP configuration** — enabled in the CSP task once we know the exact script/style/connect sources from all plugins. Deliberately off during setup so plugin authoring isn't blocked by CSP violations.
- **Tailwind plugins** (`@tailwindcss/forms`, `@tailwindcss/typography`) — added when the first form and first typography-heavy surface land.
- **Visual regression testing** — baselines set in Phase C once real surfaces exist.
- **CI workflow file for per-PR tests** — V2-61 wires the full CI orchestration. Phase B produces the `check-batches` script and the native nightly workflow, but not the per-commit pipeline.
- **Signing certificates for iOS, Android, macOS** — procurement tracked separately. Used by V2-57 and V2-59.
- **Windows codesigning certificate** — 1–2 week lead time. Acquisition started during this phase, not completed.
- **Distribution build tasks** (V2-57, V2-58, V2-59) — depend on wrapper projects (V2-55, V2-56) which are in a later phase.

---

**End of Phase B.**

---

## Ready for Phase C?

Say "yes" and I'll write `03-phase-c-foundation.md` (13 tasks: auth, storage, platform detection, i18n, icons, secure storage, sync, preferences, chat, store, contexts, migrations, native storage backends). This is the largest phase so far — it establishes the plugin layer that every subsequent phase builds against.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-00b, V2-00c, V2-00d, V2-00e, new V2-00g.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- **V2-00b**: complete. `packages/app` emptied; `coralite.config.js` uses `defineConfig` from
  `coralite@1.5.0`; no `coralite-scripts`; shared components come from `@atoll/ui`.
- **V2-00c**: complete via `@atoll/ui/styles/tokens.css` and `base.css`, copied as build assets.
- **V2-00d**: complete — Playwright projects for mobile/tablet/desktop plus a hello-world smoke test.
- **V2-00e**: scaffolded only (`packages/app/native/README.md`); device/CI provisioning remains blocked by V2-V-16.
- **V2-00g**: the canonical 34-name order is defined in `src/config/plugin-order.js` with four unit
  tests. The assertion against the live `coralite.config.js` plugin array runs once the first plugins land.
