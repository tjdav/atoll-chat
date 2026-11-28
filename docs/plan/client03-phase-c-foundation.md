# Phase C — Foundation

**File:** `spec/phases/03-phase-c-foundation.md`
**Tasks:** 12
**Purpose:** Establish the plugin layer that every subsequent phase builds against. Auth, storage, secure storage, platform detection, i18n, icons, sync, preferences, chat, store, contexts, migrations.
**Dependencies:** Phase B merged. `packages/app` builds for all six platforms with "Hello World".

---

## 1. Phase outcome

When Phase C is done, the app can:

- Authenticate a user (login, register, recovery) with OPRF + OPAQUE, storing the session token in platform-appropriate secure storage.
- Persist user-scoped state to SQLite WASM and sync it from the server.
- Encrypt and sync preferences.
- Resolve display names for any user the client has seen.
- Detect whether the app is running on web, Capacitor, or Tauri, and whether the viewport is mobile, tablet, or desktop.
- Read the store and write to it from `client()`.
- Provide and consume tree-scoped contexts.

Twelve plugins and one migration batch. None of them render UI. All of them are services the UI phases consume.

The phase has four waves: independent plugins first, then auth, then the plugins that need auth, then store and contexts. This ordering exists because auth is the load-bearing plugin — everything downstream depends on it for keys and session.

If Phase C is done wrong, every later phase inherits the bug. The verification tasks from Phase A provide the facts; this phase uses them. Nothing here is exploratory.

---

## 2. Prerequisites

From Phase A (verified facts in `client-verification.md`):

- **V2-V-03** — store reactivity shape (drives V2-08's design)
- **V2-V-04** — provide/consume propagation (drives V2-09)
- **V2-V-07** — plugin context sharing and init order (drives every plugin here)
- **V2-V-09** — store nested write behavior (drives V2-08)
- **V2-V-10** — SQLite migration behavior (drives V2-10)

From Phase B:

- `packages/app` builds and serves the hello-world page
- Design tokens in `styles/main.css`
- Playwright + smoke batch operational
- Native test harness operational

From external:

- Server is running and reachable at the configured `API_BASE_URL`
- Auth endpoints (`/auth/register/*`, `/auth/login/*`, `/auth/recover/*`, `/oprf/blind`) are functional
- OPRF key on the server is stable (no rotation in progress)

---

## 3. Wave structure

**Wave 1** — Independent plugins (5 tasks, parallel):

- V2-02 Storage plugin (interface + WASM impl)
- V2-02a Platform detection plugin
- V2-02b Secure storage plugin (interface + web impl)
- V2-05 i18n plugin
- V2-06 Icons plugin

**Wave 2** — Auth (1 task, sequential, depends on V2-02b):

- V2-01 Auth plugin

**Wave 3** — Plugins that need auth (4 tasks, parallel):

- V2-03 Sync plugin (needs V2-01, V2-02)
- V2-04 Preferences plugin (needs V2-01, V2-02)
- V2-08 Store declaration, actions, persistence (needs V2-01)
- V2-10 Migrations 0001–0011 (needs V2-02)

**Wave 4** — Dependent plugins and contexts (2 tasks, parallel):

- V2-05a Chat plugin (needs V2-01, V2-03)
- V2-09 Context declarations (needs V2-08)

**Moved out of Phase C:**

- **V2-02c Native storage backends** — deferred to Phase P. It depends on V2-55 and V2-56 (wrapper projects), which are in Phase G. Keeping it here would create a forward dependency. The interface designed in V2-02 is what native backends will implement later.

---

## 4. Wave 1 — Independent plugins

---

### V2-02 Storage plugin

**Size:** M
**Spec reference:** Coralite guide §13 (Plugins), Continuation Guide §7.4 (WASM SQLite facts: C-V-G, C-INFRA-9)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── storage/
│   │       ├── interface.js           (documented shape only; no runtime)
│   │       ├── sqlite-wasm.js         (WASM implementation)
│   │       ├── migrations.js          (loader for migrations/*.sql)
│   │       └── meta.js                (key-value meta helpers over SQLite)
│   └── plugins/
│       └── storage-plugin.js
├── migrations/
│   └── 0001_init.sql                  (placeholder; real migrations in V2-10)
└── public/
    └── sqlite3.wasm                   (copied from node_modules at build time)
```

**Requirements:**

1. **The storage interface** is documented in `src/lib/storage/interface.js` as JSDoc-only typedefs. No runtime code. The shape:

   ```js
   /**
    * @typedef {Object} Storage
    * @property {(name?: string) => Promise<DbHandle>} open
    * @property {(db: DbHandle, sql: string, params?: any[]) => Promise<Row[]>} query
    * @property {(db: DbHandle, sql: string, params?: any[]) => Promise<{changes: number, lastInsertId: number}>} execute
    * @property {MetaStore} meta
    * @property {(db: DbHandle) => Repos} repos
    */
   ```

   **This interface is fixed.** Native backends (Capacitor SQLite, Tauri SQL) implemented in Phase P will match this exact shape. Do not extend it. If a native backend needs a different method, that's a Phase P conversation, not a Phase C extension.

2. **`sqlite-wasm.js`** implements the interface using `@sqlite.org/sqlite-wasm@3.53.4-build2`:
   - `open(name)` — opens an OPFS-backed database. Falls back to in-memory if OPFS is unavailable (log warning, do not throw).
   - `query(db, sql, params)` — executes a SELECT, returns rows as plain objects.
   - `execute(db, sql, params)` — executes INSERT/UPDATE/DELETE, returns `{ changes, lastInsertId }`.
   - `PRAGMA foreign_keys = ON` after every open.
   - `PRAGMA journal_mode = WAL` after every open (or `MEMORY` for in-memory fallback).
   - `PRAGMA synchronous = NORMAL`.

3. **`meta.js`** — key-value helpers over the `_meta` table. Methods: `get(key)`, `set(key, value)`, `delete(key)`, `keys()`. Values are JSON-serialized strings. Used for cursors, flags, timestamps that don't belong in domain tables.

4. **`migrations.js`** — loads `migrations/*.sql` in numeric order, tracks applied migrations in `_migrations`, runs unapplied migrations atomically. Signature: `runMigrations(db) → Promise<{applied: number[]}>`. Reads migration files from `client.config.migrations` (V2-00b configured this).

5. **`storage-plugin.js`** — the plugin. Structure:

   ```js
   import { definePlugin } from 'coralite'

   export default definePlugin({
     name: 'storage',
     client: {
       config: { /* serializable build-time data, if any */ },
       context: async (pluginContext) => {
         const { open, query, execute, meta, runMigrations } = await import('../lib/storage/sqlite-wasm.js')
         const { createRepos } = await import('../lib/storage/repos/index.js')
         const { migrations } = pluginContext.config || {}
         
         // Open database and run migrations ONCE at first context resolution.
         // Guarded against double-open by checking pluginContext.__storage_db__.
         let dbPromise = pluginContext.__storage_db__
         if (!dbPromise) {
           dbPromise = (async () => {
             const db = await open('atoll')
             await runMigrations(db, migrations)
             return db
           })()
           pluginContext.__storage_db__ = dbPromise
         }
         
         return () => {
           const getDb = () => dbPromise
           return {
             storage: {
               open: () => getDb(),
               query: async (sql, params) => query(await getDb(), sql, params),
               execute: async (sql, params) => execute(await getDb(), sql, params),
               meta: meta(getDb),
               repos: () => createRepos(getDb)
             }
           }
         }
       }
     }
   })
   ```

   Note: this is the one place in the plan where a singleton guard (`pluginContext.__storage_db__`) is acceptable — because opening the SQLite database twice corrupts it. The guard is not for plugin setup performance; it's for correctness.

6. **Asset registration** — `public/sqlite3.wasm` and `public/sqlite3-opfs-async-proxy.js` are copied from `node_modules/@sqlite.org/sqlite-wasm/jswasm/` at build time. Add a `prebuild` script that does the copy:
   ```json
   "prebuild": "cp node_modules/@sqlite.org/sqlite-wasm/jswasm/sqlite3.wasm public/ && cp node_modules/@sqlite.org/sqlite-wasm/jswasm/sqlite3-opfs-async-proxy.js public/"
   ```

7. **`_migrations` table** — created before any migration runs:
   ```sql
   CREATE TABLE IF NOT EXISTS _migrations (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL UNIQUE,
     applied_at INTEGER NOT NULL
   );
   ```

8. **Register in `coralite.config.js`:**
   ```js
   import storagePlugin from './src/plugins/storage-plugin.js'

   plugins: [storagePlugin()]
   ```

   Plugin order: first, so auth and everything else can depend on it.

9. **CSP impact** — SQLite WASM requires `wasm-unsafe-eval` in `script-src`. Note this for the CSP task (later phase). Do not enable CSP yet.

**Constraints:**

- Do not add any domain repositories (`users`, `rooms`, etc.) in this task. The `repos()` method exists but the actual repositories are added by the tasks that need them.
- Do not add migration files beyond `0001_init.sql` placeholder. Real migrations are V2-10.
- Do not expose the raw `db` handle outside the plugin. Every method goes through the interface.
- Do not use `eval` or `new Function` anywhere. CSP forbids it.

**Acceptance criteria:**

1. `storage.open()` resolves to a handle.
2. `storage.execute(sql, params)` on a `CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)` succeeds.
3. `storage.query(sql, params)` returns rows as plain objects with column names as keys.
4. `PRAGMA foreign_keys` returns `1` after every `open()`.
5. `storage.meta.set('test', {foo: 1})` then `storage.meta.get('test')` returns `{foo: 1}`.
6. `storage.meta.delete('test')` then `storage.meta.get('test')` returns `undefined`.
7. `runMigrations(db)` applies `0001_init.sql` and records it in `_migrations`.
8. Running `runMigrations(db)` twice applies the migration once.
9. In Chromium with OPFS available, data persists across page reloads.
10. In a browser without OPFS (firefox private browsing, test with `page.context().addInitScript(() => { delete window.OPFS })` — or the browser's actual no-OPFS state), the plugin falls back to in-memory and logs a warning. Data does not persist but no error is thrown.
11. `coralite.config.js` registers the plugin and the app builds.

**Verification steps:**

```bash
# Add the plugin, build
pnpm --filter @atoll/app build
grep -q "sqlite3.wasm" packages/app/dist/ && echo "WASM COPIED"

# Playwright test (added to batch 'foundation')
pnpm test:batch foundation --grep "storage plugin"
```

**Out of scope:**

- Domain repositories (added per feature task)
- Migrations beyond 0001 placeholder (V2-10)
- Native backends (Phase P)
- The `_meta` schema (created by `0001_init.sql`)
- CSP configuration

**Notes for future readers:**

The interface is deliberately narrow. `open`, `query`, `execute`, `meta`, `repos` — that's the entire surface. Native backends implement the exact same shape. This means every feature task written against the WASM implementation works unchanged when the native backends land. The only difference is that `open()` returns a handle to a different underlying database.

The pluginContext singleton guard is one of the few allowed in the plan. It's guarding a single shared resource (the database connection) against duplicate initialization. It is not a general pattern — do not add similar guards to other plugins.

The `prebuild` script copies WASM assets into `public/`. This is deliberate — Coralite's asset pipeline expects static files under `public/`, and WASM needs to be served as a static file, not bundled. The copy runs on every build so the assets stay in sync with the installed package version.

---

### V2-02a Platform detection plugin

**Size:** S
**Spec reference:** Client Spec §19 (Cross-Platform), §2.3 (Plugin vs tree-scoped)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── platform/
│   │       ├── detect.js              (Capacitor/Tauri/browser detection)
│   │       └── viewport.js            (mobile/tablet/desktop resolution)
│   └── plugins/
│       └── platform-plugin.js
```

**Requirements:**

1. **`detect.js`** resolves the runtime:
   ```js
   export function detectRuntime() {
     if (typeof window === 'undefined') return 'unknown'
     if (window.Capacitor) return 'capacitor'
     if (window.__TAURI__ || window.__TAURI_INTERNALS__) return 'tauri'
     return 'web'
   }
   ```

2. **`detect.js`** also resolves platform (OS):
   ```js
   export function detectPlatform() {
     const rt = detectRuntime()
     if (rt === 'capacitor') {
       // Capacitor.getPlatform() returns 'ios' | 'android' | 'web'
       // Read the injected platform from the Capacitor global without importing @capacitor/core
       return window.Capacitor.getPlatform() === 'android' ? 'android' : 'ios'
     }
     if (rt === 'tauri') {
       // Tauri exposes the OS via window.__TAURI_INTERNALS__.metadata or userAgent
       const ua = navigator.userAgent
       if (ua.includes('Mac')) return 'macos'
       if (ua.includes('Win')) return 'windows'
       if (ua.includes('Linux')) return 'linux'
       return 'unknown'
     }
     return 'web'
   }
   ```

3. **`viewport.js`** resolves viewport class:
   ```js
   export function detectViewport() {
     if (typeof window === 'undefined') return 'desktop'
     const width = window.innerWidth
     if (width < 768) return 'mobile'
     if (width < 1024) return 'tablet'
     return 'desktop'
   }
   ```

   Note: viewport is width-based but the actual layout decisions also consider platform. An iPad with a wide viewport in landscape renders as desktop-class because the user expects the desktop experience. The component that decides layout reads both `viewport` and `platform`.

4. **`platform-plugin.js`** exposes:
   ```js
   {
     platform: 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'web' | 'unknown',
     runtime: 'capacitor' | 'tauri' | 'web' | 'unknown',
     viewport: 'mobile' | 'tablet' | 'desktop',
     isWeb: () => boolean,
     isMobile: () => boolean,  // ios or android
     isDesktop: () => boolean, // macos, windows, linux
     onViewportChange: (cb) => () => void   // fires when viewport class changes on resize
   }
   ```

5. **Boot-time capture** — the plugin captures `platform`, `runtime`, and `viewport` in `client.init` and stores them in `pluginContext`. This ensures they're stable for the session and readable by any block via the merged plugin context.

6. **Viewport change** — `onViewportChange` registers a `resize` listener. When the viewport class changes (mobile → tablet, tablet → desktop, etc.), callbacks fire. Returns an unsubscribe that the caller wires to `{ signal }`. Do not fire on every resize — only when the class changes.

7. **`isServer` handling** — on the server (`isServer: true`), the plugin returns `unknown` for platform and `web` for runtime. The store's viewport class defaults to `desktop`. This matters because the server-rendered HTML uses the default layout; the client hydrates into the correct one.

**Constraints:**

- Do not import `@capacitor/core` or `@tauri-apps/api` in this plugin. Read the globals directly. The full packages install in V2-55 and V2-56, and importing them now breaks the web build.
- Do not attempt to guess iPad vs. iPhone from user agent beyond viewport width. The component that needs to know reads `platform === 'ios'` and `viewport === 'tablet'`.
- Do not add session-time polling for viewport changes. `resize` events are sufficient.

**Acceptance criteria:**

1. In a browser, `platform.runtime === 'web'` and `platform.platform === 'web'`.
2. In a browser at 390px width, `platform.viewport === 'mobile'`. At 834px, `tablet`. At 1280px, `desktop`.
3. `isWeb()`, `isMobile()`, `isDesktop()` return correct booleans.
4. `onViewportChange` fires when the window is resized across a breakpoint.
5. `onViewportChange` does not fire on same-class resizes (e.g., 390px → 391px when both are mobile).
6. On the server (`isServer: true`), the plugin returns `runtime: 'web'`, `platform: 'unknown'`, `viewport: 'desktop'`.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "platform plugin"
# Playwright tests assert the resolution at each viewport
```

**Out of scope:**

- Detecting platform-specific capabilities (biometrics availability, push token type) — that's the push plugin and biometric plugin's job
- Detecting OS version
- Detecting hardware type (tablet vs phone hardware — the app uses viewport class)

**Notes for future readers:**

The split between `runtime` and `platform` matters. `runtime` is how the app was loaded (`web` in a browser, `capacitor` in an iOS/Android wrapper, `tauri` in a desktop app). `platform` is what OS the app is running on. A Tauri app running on macOS has `runtime: 'tauri'` and `platform: 'macos'`. A Capacitor app running on iOS has `runtime: 'capacitor'` and `platform: 'ios'`. A web app in Safari on macOS has `runtime: 'web'` and `platform: 'web'` (we don't try to detect the OS in web mode — it doesn't matter).

`viewport` is separate again. It's the layout class, determined by width alone. An iPad in landscape at 1024px is `desktop` for layout purposes but `ios` for platform. The distinction lets components branch independently on layout versus OS behavior.

Reading `window.Capacitor.getPlatform()` directly rather than importing the package avoids a dependency on the full Capacitor runtime. The global is present whenever the wrapper loaded, and its shape is stable across versions.

---

### V2-02b Secure storage plugin

**Size:** S
**Spec reference:** Client Spec §16 (Auth), Continuum Guide §16.6 (device linking, encrypted device names)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── secure-storage/
│   │       ├── interface.js            (JSDoc typedefs only)
│   │       └── indexeddb.js            (web implementation)
│   └── plugins/
│       └── secure-storage-plugin.js
```

**Requirements:**

1. **The interface** is documented but minimal:
   ```js
   /**
    * @typedef {Object} SecureStorage
    * @property {(key: string) => Promise<string | undefined>} get
    * @property {(key: string, value: string) => Promise<void>} set
    * @property {(key: string) => Promise<void>} delete
    * @property {() => Promise<void>} clear
    * @property {() => Promise<string[]>} keys
    */
   ```

   Values are always strings. If you need to store an object, JSON-serialize it yourself. This is deliberately primitive — the encryption layer wraps it, and the storage layer doesn't guess at what's being stored.

2. **`indexeddb.js`** implements the interface using IndexedDB + SubtleCrypto:
   - A single IndexedDB database `atoll-secure`, store `kv`, key `key`, value `{encrypted: Uint8Array, iv: Uint8Array}`.
   - A device key derived from a boot secret. The boot secret is generated once and stored in a **second** IndexedDB entry under key `__boot_secret__` in the same database. (Chicken-and-egg: the boot secret is what protects everything else, so it can't itself be encrypted with a key that requires storage. It is protected by the browser's IndexedDB origin isolation and any OS-level disk encryption.)
   - Every `set` encrypts with AES-256-GCM using `crypto.subtle` and a fresh IV.
   - Every `get` decrypts.
   - `clear()` deletes every entry except `__boot_secret__`.
   - On browsers without IndexedDB, throw a clear error.

3. **Device key derivation:**
   ```js
   async function getDeviceKey() {
     const bootSecret = await getIdb('__boot_secret__')
     if (bootSecret) return await deriveKey(bootSecret)
     const newSecret = crypto.getRandomValues(new Uint8Array(32))
     await setIdb('__boot_secret__', newSecret)
     return await deriveKey(newSecret)
   }
   
   async function deriveKey(secret) {
     const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
     return await crypto.subtle.deriveKey(
       { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('atoll-secure-storage-v1') },
       base,
       { name: 'AES-GCM', length: 256 },
       false,
       ['encrypt', 'decrypt']
     )
   }
   ```

4. **`secure-storage-plugin.js`** exposes:
   ```js
   {
     secureStorage: {
       get: async (key) => string | undefined,
       set: async (key, value) => void,
       delete: async (key) => void,
       clear: async () => void,
       keys: async () => string[]
     }
   }
   ```

5. **Session token storage** — the plugin is the sole consumer of the session token. V2-01 (auth) uses it. No other plugin or component reads from `secureStorage` directly.

6. **Register in `coralite.config.js`** before the auth plugin.

**Constraints:**

- Do not implement the native backends here. That's Phase P (V2-02b-native).
- Do not attempt to add server-side behavior. On `isServer: true`, all methods throw `Error('secureStorage unavailable on server')`.
- Do not cache decrypted values in memory beyond the duration of a single call. Every `get` decrypts from IndexedDB.
- Do not use `localStorage` or `sessionStorage` as a fallback. Both are readable by any script on the origin, defeating the purpose of "secure."

**Acceptance criteria:**

1. `set('token', 'abc123')` succeeds. IndexedDB entry is created.
2. `get('token')` returns `'abc123'`.
3. Inspecting the IndexedDB entry directly (via `page.evaluate(() => indexedDB.open(...))`) shows encrypted bytes, not plaintext.
4. `get('nonexistent')` returns `undefined`.
5. `delete('token')` removes the entry. Subsequent `get` returns `undefined`.
6. `clear()` removes all keys except `__boot_secret__`.
7. Data persists across page reloads.
8. Calling any method on the server throws.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "secure storage"
# Playwright test: set, reload, get, assert
```

**Out of scope:**

- Native implementations (Phase P)
- Device linking (V2-133 — uses this plugin when it lands)
- Biometric unlock (V2-51 — integrates with this plugin by gating access to a specific key)

**Notes for future readers:**

The boot secret storage mechanism is deliberately not encrypted with itself. If we tried to encrypt the boot secret with a key derived from itself, we'd need to store the key first, which means the boot secret can't be the first thing stored. In practice, the boot secret is protected by IndexedDB origin isolation (only code from this origin can read it) plus whatever disk encryption the OS provides. This is the standard pattern for web-based secure storage — the browser is the trust boundary, not the app.

The native backends (Keychain, Keystore, Stronghold) have real hardware-backed encryption. The web implementation is the weakest link, and that's honest. If a user needs hardware-backed storage, they use the native app.

---

### V2-05 i18n plugin

**Size:** S
**Spec reference:** Continuation Guide §5 (four-part i18n pattern), Client Spec §19 (i18n infrastructure, English only in v1)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── i18n/
│   │       ├── loader.js              (dynamic import of locale files)
│   │       └── formatter.js           (interpolation)
│   ├── locales/
│   │   └── en/
│   │       ├── common.json            (button labels, nav items)
│   │       ├── auth.json              (login, register, recovery)
│   │       ├── chat.json              (rooms, messages, composer)
│   │       ├── calls.json
│   │       ├── settings.json
│   │       ├── errors.json
│   │       └── kiko.json              (system voice, v1 framework)
│   └── plugins/
│       └── i18n-plugin.js
```

**Requirements:**

1. **Locale file format** — flat JSON. No nested keys. Every key is a snake_case identifier:
   ```json
   {
     "auth_login_title": "Sign in",
     "auth_login_subtitle": "Welcome back",
     "auth_login_button": "Sign in",
     "auth_login_error_invalid": "Invalid username or password"
   }
   ```

   No dots in keys. Dots confuse Coralite's template parser (per Continuation Guide §7.3). Underscores only.

2. **`loader.js`** — dynamic import of locale files. Signature: `loadLocale(locale) → Promise<Record<string, string>>`. Merges all JSON files in `locales/<locale>/` into one flat object. On missing locale, falls back to `en`.

3. **`formatter.js`** — interpolation. `format(template, vars)` replaces `{varName}` with `vars.varName`. Simple `String.replace` — no template literals, no expression evaluation. Nested object values are not supported (no `{user.name}` — pass `userName` as a flat var instead).

4. **`i18n-plugin.js`** exposes:
   ```js
   {
     t: (key, vars?) => string,
     locale: string,           // current locale, defaults to 'en'
     setLocale: (locale) => Promise<void>,
     subscribe: (cb, { signal }) => unsubscribe
   }
   ```

5. **Missing key behavior** — if `t('nonexistent_key')` is called, return the key itself (or the key in angled brackets). Do not throw. Do not silently return empty string. Missing keys are visible in the UI as the key name, making them easy to spot in testing.

6. **Locale loading** — the plugin loads the initial locale in `client.init` (English). Calling `setLocale` loads additional locale files via dynamic import. The `locale` state key is written to the store's `settings` key so other blocks can read it.

7. **`t` is available in every block** — since it's on the plugin context, `getters`, `style`, `slots`, `provide`, and `client()` all get it. Components use it like:
   ```js
   getters: {
     loginTitle: ({ i18n }) => i18n.t('auth_login_title')
   }
   ```

8. **Boot-time population** — the plugin loads the stored locale from `store.settings.locale` on init. If absent, defaults to `'en'`.

**Constraints:**

- Do not use ICU MessageFormat or any interpolation syntax more complex than `{varName}`. If a message needs pluralization, use separate keys (`"items_count_one"`, `"items_count_other"`) and branch in a getter.
- Do not concatenate strings inside `t()`. Build the full template in the locale file.
- Do not add a second locale in this task. English only in v1. Other locales are a v1.1 or community-contribution feature.
- Do not add the `kiko.*` namespace keys. Kiko is deferred to v2. The locale file exists but is empty (or contains placeholder).

**Acceptance criteria:**

1. `i18n.t('auth_login_title')` returns `'Sign in'`.
2. `i18n.t('nonexistent')` returns `'nonexistent'` (or `<nonexistent>`).
3. `i18n.t('greeting_user', { name: 'Alice' })` where the locale is `"Hello, {name}"` returns `"Hello, Alice"`.
4. `i18n.locale` is `'en'` by default.
5. `i18n.subscribe(cb)` fires when `setLocale` is called.
6. `i18n.setLocale('en')` is a no-op (already English).
7. The plugin loads the locale in `client.init` before any component renders.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "i18n"
# Component test: render a component that reads i18n.t, assert the localized string appears
```

**Out of scope:**

- Non-English locales (v1.1 or later)
- Pluralization rules
- RTL support
- Locale-specific number/date formatting (use `Intl.*` directly in getters where needed)
- ICU MessageFormat

**Notes for future readers:**

Flat JSON with underscore keys is not just a stylistic choice — it's required by Coralite's template parser. If keys had dots (`auth.login.title`), the parser would treat the dot as a member access operation and fail. Underscores avoid this entirely.

The "return the key on missing" behavior is intentional. It turns missing translations into visible bugs rather than silent empty strings. When you see `auth_login_title` rendered instead of "Sign in", you know exactly which key is missing and can add it to the locale file.

`t` is available in every block via plugin context, but it's most commonly used in getters. The pattern is: getter calls `i18n.t(...)`, template reads `{{ loginTitle }}`. The template stays flat; the localization happens in the getter.

---

### V2-06 Icons plugin

**Size:** S
**Spec reference:** Client Spec §5.4 (Icons: Solar icon set, tree-shaken)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── icons/
│   │       ├── registry.js             (icon name → SVG path resolver)
│   │       └── solar.js                (bundled icon data)
│   └── plugins/
│       └── icon-plugin.js
```

**Requirements:**

1. **Dependency** — install `@solar-icons/static`. This package ships each icon as an importable module so a bundler can tree-shake unused icons.

2. **Icon registry** — a mapping from canonical names to importable references. Names match Solar's naming (`home`, `chat-round`, `settings`, `microphone`, `video`, `paperclip`, `send`, `search`, `bell`, `user`, `lock`, etc.). Only icons used by the app are imported; the rest are omitted from the bundle.

3. **`solar.js`** — an explicit import map. Do not wildcard-import all of Solar. Enumerate only the icons the app uses:
   ```js
   import Home from '@solar-icons/static/Home'
   import ChatRound from '@solar-icons/static/ChatRound'
   import Settings from '@solar-icons/static/Settings'
   // ...

   export const icons = {
     'home': { outline: Home, filled: HomeFill },
     'chat-round': { outline: ChatRound, filled: ChatRoundFill },
     'settings': { outline: Settings, filled: SettingsFill },
     // ...
   }
   ```

   When a component needs an icon that isn't in the map, that component's task adds it. Do not preemptively import.

4. **`registry.js`** — the resolver:
   ```js
   export function getIcon(name, state = 'outline') {
     const icon = icons[name]
     if (!icon) {
       console.warn(`[icons] Unknown icon: ${name}. Add it to solar.js.`)
       return icons['question-circle']?.['outline']
     }
     return icon[state] || icon['outline']
   }
   ```

5. **`icon-plugin.js`** exposes:
   ```js
   {
     icons: {
       get: (name, state?) => SVGElement | null,
       list: () => string[],       // all registered icon names
       has: (name) => boolean
     }
   }
   ```

6. **Usage in `<ui-icon>` primitive (later task)** — the `<ui-icon>` primitive (V2-15b) accepts `name` and `state` attributes and renders the SVG. It calls `icons.get(name, state)` and appends the returned SVG to its refs container.

7. **Styling** — icons inherit `currentColor` from their parent. Setting `color: red` on a parent colors the icon red. Size is set via `width` and `height` on the icon element or its container.

**Constraints:**

- Do not import icons the app doesn't use. Every import is bundle weight.
- Do not bundle SVG files as static assets. Every icon is inline SVG.
- Do not add the `emoji` state. Solar icons have `outline`, `bold`, `broken`, `linear`, `filled`. Only expose `outline` and `filled` (or whichever two are used) — other states are unnecessary weight.
- Do not add a fallback icon if the requested name is missing. Log a warning and return `null`. The parent component decides what to render in place of an icon.

**Acceptance criteria:**

1. `icons.get('home')` returns an SVG element.
2. `icons.get('home', 'filled')` returns the filled variant (or falls back to outline if only outline is imported).
3. `icons.get('nonexistent')` returns `null` and logs a warning.
4. `icons.has('home')` returns `true`.
5. `icons.list()` returns the registered icon names.
6. Icons inherit `currentColor`.
7. Adding a new icon to `solar.js` immediately makes it available via `icons.get` after rebuild.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "icons"
# Component test: render an icon, assert the SVG exists in the DOM
```

**Out of scope:**

- Building the `<ui-icon>` primitive (V2-15b)
- Icon animation
- Icon theming beyond `currentColor`
- Emoji rendering

**Notes for future readers:**

The import map is explicit because tree-shaking Solar requires an explicit list of what's used. Wildcard imports (`import * from '@solar-icons/static'`) pull in every icon in the package — tens of thousands — and destroy bundle size.

The two-state convention (`outline` and `filled`) covers most UI needs. Adding a third state (e.g., `broken`) triples the import count for negligible benefit. If a specific icon needs a third state later, that's a one-line addition in `solar.js`.

The warning-on-missing behavior prevents silent bugs. A component asking for an icon that isn't registered will log a warning but not crash. The parent component renders without the icon, and the developer sees the warning in the console.

---

## 5. Wave 2 — Auth plugin

---

### V2-01 Auth plugin

**Size:** M
**Spec reference:** Continuation Guide §7.8 (OPRF/OPAQUE facts: C-V-C, C-V-D), Client Spec §8.3 (OPRF), §8.4 (derived keys), §16 (Auth flows), Server Spec §6.2 (OPAQUE), §6.19 (token construction)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── auth/
│   │       ├── opaque.js              (OPAQUE wrapper)
│   │       ├── oprf.js                (OPRF wrapper)
│   │       ├── keys.js                (derived key helpers)
│   │       ├── session.js             (session token helpers)
│   │       └── flows/
│   │           ├── login.js
│   │           ├── register.js
│   │           └── recover.js
│   └── plugins/
│       └── auth-plugin.js
```

**Requirements:**

1. **Dependencies** — install `@noble/curves@2.4.0`, `@noble/hashes@1.8.0`, `@serenity-kit/opaque@1.1.0`. These are byte-exact with the server's `voprf 0.5.0` and `opaque-ke 4.0.1` per Continuation Guide §7.8.

2. **`oprf.js`** — OPRF blinding:
   ```js
   import { ristretto255 } from '@noble/curves/ed25519'
   import { sha512 } from '@noble/hashes/sha2'

   export function blind(username) {
     const hash = ristretto255.hashToCurve(sha512(username))
     const blindScalar = ristretto255.randomScalar()
     const blinded = ristretto255.Scalar.multiply(hash, blindScalar)
     return {
       blinded: encodeBase64Url(blinded),
       unblindFactor: blindScalar
     }
   }

   export function finalize(username, evaluated, unblindFactor) {
     // Unblind: evaluated^(1/blind)
     const invBlind = ristretto255.Scalar.invert(unblindFactor)
     const unblinded = ristretto255.Scalar.multiply(evaluated, invBlind)

     // RFC 9497 §2.2 construction:
     // hash_input = I2OSP(len(username), 2) || username ||
     //              I2OSP(len(unblinded_element), 2) || unblinded_element ||
     //              "Finalize"
     // token = SHA-512(hash_input)
     const usernameBytes = new TextEncoder().encode(username)
     const elementBytes = unblinded.toRawBytes()
     const input = new Uint8Array(2 + usernameBytes.length + 2 + elementBytes.length + 8)
     const view = new DataView(input.buffer)
     view.setUint16(0, usernameBytes.length, false)
     input.set(usernameBytes, 2)
     view.setUint16(2 + usernameBytes.length, elementBytes.length, false)
     input.set(elementBytes, 4 + usernameBytes.length)
     input.set(new TextEncoder().encode('Finalize'), 4 + usernameBytes.length + elementBytes.length)

     return sha512(input)   // 64 bytes
   }
   ```

3. **`keys.js`** — derived key helpers using HKDF-Expand (no Extract — the token is already a uniform PRK from SHA-512):
   ```js
   import { hkdf } from '@noble/hashes/hkdf'
   import { sha256 } from '@noble/hashes/sha2'

   export function deriveLookupToken(token) {
     return hkdf(sha256, token, new Uint8Array(0), 'username-lookup-v1', 64)
   }

   export function derivePreferencesKey(token) {
     return hkdf(sha256, token, new Uint8Array(0), 'preferences-encryption-v1', 32)
   }

   export function deriveDisplayNameKey(token) {
     return hkdf(sha256, token, new Uint8Array(0), 'display-name-encryption-v1', 32)
   }

   export function deriveDeviceNameKey(token) {
     return hkdf(sha256, token, new Uint8Array(0), 'device-name-encryption-v1', 32)
   }
   ```

4. **`session.js`** — session token management:
   - `loadSession()` — reads `session_token` from secureStorage.
   - `saveSession(token)` — writes `session_token` to secureStorage.
   - `clearSession()` — deletes `session_token` from secureStorage.
   - `verifySession(token)` — calls `GET /users/me` with the token; returns user or `null`.

5. **`flows/login.js`**:
   ```js
   export async function login({ username, password }) {
     // 1. Blind username
     const { blinded, unblindFactor } = blind(username)

     // 2. POST /api/v1/oprf/blind
     const { evaluated } = await fetchJSON('/api/v1/oprf/blind', {
       method: 'POST',
       body: { blinded }
     })

     // 3. Finalize token
     const token = finalize(username, decodeBase64Url(evaluated), unblindFactor)
     const lookupToken = deriveLookupToken(token)

     // 4. OPAQUE login start
     const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
     const startRes = await fetchJSON('/api/v1/auth/login/start', {
       method: 'POST',
       body: {
         lookup_token: encodeBase64Url(lookupToken),
         client_id: getDeviceClientId(),
         credential_request: encodeBase64Url(startLoginRequest)
       }
     })

     // 5. OPAQUE login finish
     const { finishLoginRequest, sessionKey, exportKey } = opaque.client.finishLogin({
       clientLoginState,
       password,
       loginResponse: decodeBase64Url(startRes.credential_response),
       identifiers: { client: encodeBase64Url(lookupToken), server: 'atoll' }
     })

     const finishRes = await fetchJSON('/api/v1/auth/login/finish', {
       method: 'POST',
       body: {
         login_id: startRes.login_id,
         credential_finalization: encodeBase64Url(finishLoginRequest),
         identity_pubkey: encodeBase64Url(exportKey)
       }
     })

     // 6. Cache session
     await saveSession(finishRes.session_token)
     return {
       sessionToken: finishRes.session_token,
       userId: finishRes.user_id,
       token,
       lookupToken,
       displayNameKey: deriveDisplayNameKey(token),
       preferencesKey: derivePreferencesKey(token),
       deviceNameKey: deriveDeviceNameKey(token)
     }
   }
   ```

   Note: the exact OPAQUE API shape comes from `@serenity-kit/opaque@1.1.0`. The task implementer adapts to the actual export names. The flow logic is what matters.

6. **`flows/register.js`** — similar flow with `opaque.client.startRegistration`, encrypts the display name with `deriveDisplayNameKey`, sends `encrypted_display` and `registration_upload`. Response includes `recovery_codes` (array of plaintext strings, shown once).

7. **`flows/recover.js`** — username blind → OPRF → token → `POST /auth/recover/start` with `{recovery_code, lookup_token}` → OPAQUE registration → `POST /auth/recover/finish` → new session token.

8. **`auth-plugin.js`** — the plugin. Context:
   ```js
   {
     auth: {
       // Session (in-memory)
       getSession: () => { sessionToken, userId, token, lookupToken } | null,
       isAuthenticated: () => boolean,

       // Keys (in-memory, only available when authenticated)
       getToken: () => Uint8Array | null,
       getLookupToken: () => Uint8Array | null,
       derivePreferencesKey: () => Uint8Array,
       deriveDisplayNameKey: () => Uint8Array,
       deriveDeviceNameKey: () => Uint8Array,

       // Flows
       login: (username, password) => Promise<Session>,
       register: (username, password, displayName, altcha, inviteCode?) => Promise<RegisterResponse>,
       recover: (recoveryCode, username, newPassword) => Promise<Session>,
       logout: () => Promise<void>,

       // Boot
       boot: () => Promise<void>   // called once from client.init
     }
   }
   ```

9. **`client.init`** — calls `auth.boot()`:
   - Read session token from secureStorage.
   - If present, verify via `GET /users/me`.
   - On success, populate the in-memory session (but NOT the token/key material — the token derivation requires the password, so on cold boot after a page reload, only the session token is available).
   - On 401, clear session.
   - Note: because the OPRF token requires the password, after a cold boot the user can authenticate but cannot derive keys (they're used by preferences, display name, etc.). The **first login** after boot triggers a re-entry of the password (or biometric unlock, if enabled). This is the intended flow per Client Spec §16.5.

10. **`logout()`** — `POST /auth/logout`, then `clearSession()`, then clear in-memory keys.

11. **Refresh** — the in-memory token is valid for the session. No refresh mechanism in v1. On 401 from any API call, the app redirects to the auth gate (handled by the error-handling layer, not this plugin).

12. **Register in `coralite.config.js`** after storage, platform, secure-storage, i18n, icons.

**Constraints:**

- Tokens (OPRF token, lookup token, derived keys) never leave the plugin closure. They are never written to state, store, secureStorage (except the session token), or any log.
- The session token is the only thing stored in secureStorage.
- OPRF, OPAQUE, and key derivation run in the browser. The server sees only the blinded element, the OPAQUE messages, and (on login) the `lookup_token`.
- Do not add biometric unlock here. That's V2-51, and it integrates by gating access to a specific secureStorage key.
- Do not add device linking here. That's V2-133.
- Do not add the generated username flow here. That's V2-20, and it only affects the register view.

**Acceptance criteria:**

1. `auth.login(username, password)` completes against a live server and returns a session object with all derived keys.
2. `auth.getSession()` returns the session after login.
3. `auth.isAuthenticated()` returns `true` after login, `false` before, `false` after logout.
4. `auth.register(...)` completes against a live server with a valid ALTCHA and invite code, returns recovery codes.
5. `auth.recover(recoveryCode, username, newPassword)` completes against a live server and returns a new session.
6. `auth.logout()` calls the server and clears the session token from secureStorage.
7. After login, reload the page. `auth.boot()` runs and `auth.getSession()` returns `{ userId, sessionToken }` but `auth.getToken()` returns `null` (password required to re-derive). The app shows a "Re-enter password" prompt or biometric unlock if enabled.
8. The OPRF token is byte-identical to what the server computes for the same username (verified via a known-answer test in `client-verification/v2-v-01/` or a fresh verification).
9. The server cannot distinguish a valid username from an invalid one during login (rate-limited dummy response).

**Verification steps:**

```bash
# Integration test against live server
API_BASE_URL=http://localhost:8080 pnpm test:batch foundation --grep "auth plugin"
# Test: register → login → derive keys → assert keys match server-side computation
# Test: login with wrong password → 401
# Test: recovery flow end-to-end
```

**Out of scope:**

- Biometric unlock (V2-51)
- Device linking (V2-133)
- Generated username flow (V2-20)
- Auth edge case handling (V2-134 — 401 redirect, session.revoked, account.disabled/deleted)
- The auth gate UI (Phase E)

**Notes for future readers:**

The cold-boot behavior is deliberate and important. After a page reload, the session token is still valid (stored in secureStorage), but the password is gone. The OPRF token requires re-running the OPRF protocol, which requires the username and password. Without them, the client cannot derive any keys. The user is asked to re-enter the password (or use biometrics, which unlock a stored password) before the app fully unlocks.

This means: a session token alone is not enough to fully use the app. The token authenticates API calls, but preferences and display names can't be decrypted without the derived keys. The app must handle this gracefully — showing a "loading" state until the user re-authenticates for the current session.

The OPRF blinding factor is critical for privacy. The server sees `blinded = h(username) * r`. Without knowing `r`, the server cannot compute `h(username)` from the blinded value. When the server returns `evaluated = blinded^k`, the client unblinds to get `h(username)^k`. The `token` is `SHA-512(...(h(username)^k)...)`. The server has `h(username)^k` but not the blinding factor, so it cannot compute the token directly.

Registration reuses the same OPRF token. The client sends `lookup_token = HKDF-Expand(token, "username-lookup-v1", 64)` to the server. The server stores `lookup_token` in `users.username_token`. When another user looks up this username, they compute the same `lookup_token` and send it to the server, which finds the row. The server never sees `token` itself — only the derived lookup token.

---

## 6. Wave 3 — Plugins that need auth

---

### V2-03 Sync plugin

**Size:** M
**Spec reference:** Client Spec §4.8 (Sync & Offline), Server Spec §8.2.4 (`GET /users/me/sync`), §6.22 (sync cursor)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── sync/
│   │       ├── cursor.js              (user_seq tracking)
│   │       ├── apply.js               (state application logic)
│   │       └── entries.js             (extract typed entries from raw response)
│   └── plugins/
│       └── sync-plugin.js
```

**Requirements:**

1. **Cursor management** — the user_seq cursor is stored in `storage.meta` under key `user_seq`. Loaded on plugin init; updated after each sync response.

2. **`apply.js`** — takes a `SyncResponse` from the server and applies it to local state. Entries:
   - `read_state` → update `read_state` table via storage repositories
   - `user_preferences` → update `user_preferences` table (encrypted values; decryption happens in preferences plugin)
   - `device_state` → update `device_names` table
   - `room_order` → update `room_order` table
   - `bot_settings` → **skipped in v1** (bots deferred)
   - `starred_items` → **skipped in v1** (starring deferred)

3. **Atomicity** — the entire response is applied inside a single transaction. If any entry fails to apply, the whole transaction rolls back and the cursor does not advance.

4. **`full_resync_required`** — if the server returns `full_resync_required: true` (cursor too old, retention expired), discard the local cursor and re-fetch everything from `since_seq=0`. The plugin sets a flag `store.ui.fullResyncInProgress = true` during this re-fetch so the UI can show "Syncing...".

5. **`sync-plugin.js`** exposes:
   ```js
   {
     sync: {
       runUserScopedSync: () => Promise<{ applied: number }>,
       getCursor: () => Promise<number>,
       setCursor: (value: number) => Promise<void>,
       onSynced: (cb, { signal }) => unsubscribe   // fires after successful sync
     }
   }
   ```

6. **Boot integration** — `auth.boot()` calls `sync.runUserScopedSync()` after session verification, before the UI renders. This is the first sync on app load.

7. **Live event handling** — the sync plugin does not subscribe to socket events. That's the socket plugin's job (V2-36b). The socket plugin, on `read.sync`, `room_order.sync`, `device.added`, etc., calls back into the sync plugin to apply the event and advance the cursor. This is a coordination point that socket plugin task will handle.

8. **Register in `coralite.config.js`** after auth.

**Constraints:**

- Do not handle `read.sync` events here — those are applied by the socket plugin's event handlers, which call `apply()` on the sync plugin's API.
- Do not decrypt preferences. The `user_preferences` entries store ciphertext; the preferences plugin (V2-04) decrypts on read.
- Do not skip entries. Every entry in the response is applied or the transaction rolls back.
- Do not advance the cursor until the transaction commits.

**Acceptance criteria:**

1. `sync.runUserScopedSync()` fetches from `GET /users/me/sync?since_seq=<cursor>` and applies all entries.
2. After sync, `sync.getCursor()` returns `max_seq` from the response.
3. `sync.onSynced(cb)` fires after each successful sync.
4. A partial failure (one entry that violates a constraint) rolls back the entire transaction. Cursor does not advance.
5. `full_resync_required: true` triggers a re-fetch from `since_seq=0`.
6. On app boot after login, sync runs automatically.
7. On the second boot, sync with the stored cursor applies only the delta.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "sync plugin"
# Integration: register, seed data via API, sync, assert local tables match
```

**Out of scope:**

- Socket event handling (V2-36b)
- Preferences decryption (V2-04)
- Bot settings (v2)
- Starred items (v1.1)

**Notes for future readers:**

The sync cursor is the single source of truth for "how far has this device seen." Every response returns `max_seq`, and the cursor advances to that value after successful application. If the device comes back online after a long absence and the cursor is beyond the retention window (`sync_event_retention_days`, default 90 days), the server returns `full_resync_required: true`, and the client re-fetches from scratch.

The transaction is critical. Half-applied sync state is worse than stale sync state — a read receipt applied but a preference not applied means the user sees a "read" message but not the preference change, with no way to reconcile. All-or-nothing preserves consistency.

The coordination with the socket plugin is subtle. Sync handles the "catch up from where I left off" case. Socket handles the "apply events that arrive while I'm online" case. Both need to advance the same cursor. The socket plugin's event handlers, when they successfully apply a `read.sync` event, call `sync.setCursor(newCursor)`. This is a contract between the two plugins.

---

### V2-04 Preferences plugin

**Size:** M
**Spec reference:** Client Spec §8.12 (Preferences Encryption), §6.29 (Client-side encryption pattern), Server Spec §8.2.8

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── preferences/
│   │       ├── encrypt.js             (AES-256-GCM with preferences_key)
│   │       ├── decrypt.js
│   │       └── validate.js            (key patterns, size limits)
│   └── plugins/
│       └── preferences-plugin.js
```

**Requirements:**

1. **Encryption** — `encrypt(key, plaintext, preferencesKey)`:
   - AES-256-GCM
   - 12-byte random nonce
   - Associated data = the full preference key (UTF-8 encoded, including any prefix like `ext:<id>:` or `_system:`)
   - Output format: `nonce || ciphertext || tag`, base64url-encoded
   - Plaintext limit: 96 KB (enforced before encryption)
   - Encrypted limit: 128 KB (server also enforces)

2. **Decryption** — `decrypt(key, ciphertext, preferencesKey)` — reverse of above. Throws on tampering (GCM auth failure).

3. **Key validation** — reject:
   - `room_order` (has its own endpoint)
   - Keys starting with `_` (reserved)
   - Keys containing invalid characters (allow alphanumeric, `:`, `_`, `-`, `.`)

4. **`preferences-plugin.js`** exposes:
   ```js
   {
     preferences: {
       get: (key) => Promise<unknown>,
       set: (key, value) => Promise<void>,
       delete: (key) => Promise<void>,
       subscribe: (key, cb, { signal }) => unsubscribe,
       listKeys: () => Promise<string[]>
     }
   }
   ```

5. **`get(key)`**:
   - Read ciphertext from `storage.repos().preferences.get(userId, key)`.
   - If absent, fall back to `GET /users/me/preferences/:key`. If 404, return `undefined`.
   - Decrypt with preferences key from auth plugin.
   - Return parsed JSON.

6. **`set(key, value)`**:
   - JSON.stringify the value.
   - Encrypt with preferences key.
   - Write locally to `storage.repos().preferences.put(userId, key, ciphertext)`.
   - Fire `PATCH /users/me/preferences/:key` with the ciphertext.
   - Notify subscribers.

7. **`delete(key)`** — delete local, fire `DELETE /users/me/preferences/:key`, notify subscribers.

8. **`subscribe(key, cb)`** — registers a callback. Fires when:
   - `set` or `delete` is called locally.
   - A `preference.updated` socket event arrives for this key (via sync plugin).

9. **Local encryption at rest** — local SQLite stores ciphertext, not plaintext. On read, decrypt from SQLite.

10. **In-memory cache** — decrypted values are cached in a `Map<key, decryptedValue>` in the plugin closure. Cache is invalidated on `preference.updated` events. Cache is cleared on logout.

11. **Register in `coralite.config.js`** after auth and sync.

**Constraints:**

- Do not store plaintext preferences anywhere. Local SQLite holds ciphertext only.
- Do not cache preferences across sessions. On logout, the in-memory cache is cleared; on next login, all values are re-read from SQLite and decrypted with the fresh preferences key.
- Do not add typed helpers (`getTheme()`, `setTheme()`) — the plugin is generic key/value. Typed wrappers live in the modules that use preferences (theme plugin, etc.).
- Do not extend the key pattern. If a plugin needs a prefix like `ext:`, the caller supplies it. The preferences plugin doesn't know about extensions.

**Acceptance criteria:**

1. `preferences.set('theme', 'dark')` encrypts, stores locally, POSTs to server.
2. `preferences.get('theme')` returns `'dark'` (from cache if warm, from SQLite if cold).
3. Restart the app. `preferences.get('theme')` returns `'dark'` (decrypted from SQLite with the re-derived preferences key).
4. `preferences.set('big', 'x'.repeat(100 * 1024))` throws "exceeds plaintext limit".
5. `preferences.set('_system:test', 'value')` throws "reserved key".
6. `preferences.delete('theme')` removes local entry, DELETEs from server.
7. `preferences.subscribe('theme', cb)` fires when `set('theme', ...)` is called.
8. Tampering with SQLite ciphertext (flip a byte) causes `preferences.get` to throw.
9. Different preference keys produce different ciphertext for identical plaintext (because associated data differs).

**Verification steps:**

```bash
pnpm test:batch foundation --grep "preferences plugin"
# Test: round-trip, size limit, tamper detection, cache behavior
```

**Out of scope:**

- Typed preference schemas (callers provide their own)
- Reserved keys `_system:` — the plugin rejects them but doesn't manage them (a future task may add server-managed system preferences)
- Preference migration between schema versions

**Notes for future readers:**

The associated data is the preference key. This means the same plaintext value encrypted under key `theme` produces different ciphertext than under key `locale`. This prevents an attacker from moving ciphertext between keys — a `theme` ciphertext can't be replayed as a `locale` value.

The 96 KB plaintext limit is enforced client-side before encryption. The 128 KB ciphertext limit (which includes nonce and tag overhead) is also enforced client-side, but the server enforces it authoritatively. If a client bug lets a 130 KB ciphertext through, the server rejects it.

Local SQLite holds ciphertext. This means the local database is safe even if an attacker gains read access — they see only encrypted blobs. Decryption requires the preferences key, which requires the OPRF token, which requires the password.

The in-memory cache is a performance optimization. Without it, every preference read would decrypt from SQLite. With it, the common case (repeated reads of the same preference) is a memory read. The cache is invalidated by `preference.updated` events to prevent stale values after another device changes the preference.

---

### V2-08 Store declaration, actions, persistence

**Size:** M
**Spec reference:** Coralite guide §10 (Global State), Client Spec §1.6 (Store), §2.1 (State layering)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── store/
│   │       ├── actions.js             (named mutation functions)
│   │       ├── persistence.js         (subscribe-and-persist logic)
│   │       └── selectors.js           (common derived getters)
│   └── plugins/
│       └── store-plugin.js            (only registers subscriptions; store itself is in config)
```

**Requirements:**

1. **Store shape** is already declared in `coralite.config.js` (V2-00b). No changes to the config shape. This task adds behavior.

2. **`actions.js`** — named mutation functions, one per store interaction. Every mutation in the app goes through an action. Never write to the store directly from a component.

   ```js
   export const actions = {
     // Auth
     setCurrentUser: (store, user) => { store.currentUser = user },
     setAuthenticated: (store, value) => { store.isAuthenticated = value },
     clearAuth: (store) => { store.currentUser = null; store.isAuthenticated = false },

     // Rooms
     setRooms: (store, rooms) => { store.rooms = rooms },
     addRoom: (store, room) => { store.rooms = { ...store.rooms, [room.id]: room } },
     updateRoom: (store, roomId, patch) => {
       const existing = store.rooms[roomId]
       if (!existing) return
       store.rooms = { ...store.rooms, [roomId]: { ...existing, ...patch } }
     },
     removeRoom: (store, roomId) => {
       const next = { ...store.rooms }
       delete next[roomId]
       store.rooms = next
     },
     selectRoom: (store, roomId) => { store.selectedRoomId = roomId },

     // Room order
     setRoomOrder: (store, order) => { store.roomOrder = order },
     moveRoom: (store, roomId, newIndex) => {
       const order = store.roomOrder.filter(id => id !== roomId)
       order.splice(newIndex, 0, roomId)
       store.roomOrder = order
     },

     // Unread counts
     setUnread: (store, roomId, count) => {
       store.unreadCounts = { ...store.unreadCounts, [roomId]: count }
     },
     clearUnread: (store, roomId) => {
       const next = { ...store.unreadCounts }
       delete next[roomId]
       store.unreadCounts = next
     },

     // Members
     setMembers: (store, roomId, members) => {
       store.members = { ...store.members, [roomId]: members }
     },

     // UI
     setActiveRail: (store, rail) => {
       store.ui = { ...store.ui, activeRail: rail }
     },
     setModal: (store, modal) => {
       store.ui = { ...store.ui, modal }
     },
     pushToast: (store, toast) => {
       store.ui = { ...store.ui, toasts: [...store.ui.toasts, toast] }
     },
     dismissToast: (store, toastId) => {
       store.ui = { ...store.ui, toasts: store.ui.toasts.filter(t => t.id !== toastId) }
     },

     // Capabilities
     setCapabilities: (store, capabilities) => { store.capabilities = capabilities },

     // Calls
     setActiveCall: (store, call) => { store.activeCall = call },
     clearActiveCall: (store) => { store.activeCall = null },

     // Sessions
     setActiveSessions: (store, roomId, sessions) => {
       store.activeSessions = { ...store.activeSessions, [roomId]: sessions }
     },

     // Settings
     setSettings: (store, settings) => { store.settings = settings },
     updateSetting: (store, key, value) => {
       store.settings = { ...store.settings, [key]: value }
     }
   }
   ```

   **Naming convention:** `setX` for whole-value replacement, `updateX` for merge, `addX`/`removeX` for collection mutations, `clearX` for resetting. Every action takes `store` as its first argument.

3. **`selectors.js`** — common derived getters that components use. These are not getters on components; they're standalone functions that take `store`:
   ```js
   export const selectors = {
     orderedRooms: (store) => store.roomOrder.map(id => store.rooms[id]).filter(Boolean),
     activeRoom: (store) => store.rooms[store.selectedRoomId] ?? null,
     unreadTotal: (store) => Object.values(store.unreadCounts).reduce((a, b) => a + b, 0),
     hasUnreadIn: (store, roomId) => (store.unreadCounts[roomId] ?? 0) > 0,
     isMobile: (store) => store.settings.viewportClass === 'mobile'
   }
   ```

4. **`persistence.js`** — subscribes to specific store keys and persists them to SQLite. Runs once at plugin init. Subscriptions:
   - `selectedRoomId` → `storage.meta.set('selectedRoomId', value)`
   - `ui.activeRail` → `storage.meta.set('activeRail', value)`
   - `settings` → `storage.meta.set('settings', JSON.stringify(value))`
   - `roomOrder` → persisted via `PATCH /users/me/room-order` (debounced 500ms)
   - `unreadCounts` → `storage.meta.set('unreadCounts', JSON.stringify(value))` (debounced 1s)

   On plugin init, `persistence.js` reads these back and applies them to the store so state survives reloads.

5. **`store-plugin.js`** — the plugin. `client.init` calls `persistence.restore(store)` and `persistence.subscribe(store, onCleanup)`.

6. **No direct store writes outside actions.** This is an authoring rule. Components call `actions.selectRoom(store, roomId)`, not `store.selectedRoomId = roomId`. The action is one function call; it wraps the write. The rule makes it easy to find every write in the codebase (`grep "store\." + grep "= "` in `actions.js`).

**Constraints:**

- Do not add typed getters to the store. Derived values go in `selectors.js` or in component getters.
- Do not persist `currentUser`, `capabilities`, or `rooms` — those are re-fetched on boot.
- Do not persist decrypted preference values (they're already persisted by the preferences plugin).
- Do not add store writes outside `actions.js`. If a task needs a new mutation, add an action.
- Do not use `store.subscribe` for cross-component communication — that's what the store itself does. Subscriptions are only for side effects (persistence, external sync).

**Acceptance criteria:**

1. `actions.selectRoom(store, 'r_123')` writes to `store.selectedRoomId`, and every component reading that key re-renders.
2. `actions.addRoom(store, { id: 'r_new', name: 'New' })` adds to `store.rooms`.
3. Persistence: change `selectedRoomId`, reload the page. The value persists.
4. `store.subscribe('selectedRoomId', cb)` fires on write.
5. `actions.moveRoom` produces a new `roomOrder` array (does not mutate in place).
6. `persistence.restore` applies saved values on init.
7. No component writes to `store` directly (verified by grep).

**Verification steps:**

```bash
pnpm test:batch foundation --grep "store"
# Test: each action produces the expected store state
# Test: persistence round-trips
# Test: subscribed components re-render
```

**Out of scope:**

- The store shape itself (declared in `coralite.config.js`, V2-00b)
- Store reactivity mechanism (Coralite framework provides this)
- Socket event handling that writes to the store (V2-36b)
- Any component-level getters

**Notes for future readers:**

The action pattern is not just organizational — it's a discipline. Direct writes to the store are easy to write and impossible to audit. When every mutation goes through `actions.js`, a reviewer can read one file and understand every state transition the app supports. When a bug appears ("why is `selectedRoomId` null?"), the answer is either in one of the actions or in the initial store shape, not scattered across 40 components.

The persistence layer subscribes only to keys that need to survive reloads. `rooms`, `currentUser`, `capabilities` are re-fetched from the server on boot — persisting them would create stale data. `selectedRoomId`, `activeRail`, `settings`, `unreadCounts` are UI state that should survive.

The debouncing on `roomOrder` and `unreadCounts` matters. `PATCH /users/me/room-order` fires a network request. Without debouncing, dragging rooms around would fire 20 requests in a second. 500ms after the last drag is enough.

`store-plugin.js` is trivially small — it just wires up persistence. The real work is in `actions.js` and `persistence.js`. The plugin exists so the persistence subscriptions have a clean lifecycle owner (`onCleanup`).

---

### V2-10 Migrations 0001–0011

**Size:** S
**Spec reference:** Client Spec §23.1 (SQLite Schema), Continuum Guide §7.4

**Deliverables:**

```
packages/app/migrations/
├── 0001_init.sql              (core tables: _migrations, _meta, users, devices)
├── 0002_rooms.sql             (rooms, room_members, room_order)
├── 0003_messages.sql          (messages, message_versions, reactions)
├── 0004_attachments.sql       (attachments)
├── 0005_user_state.sql        (read_state, drafts, outbox, blocked_users)
├── 0006_preferences.sql       (user_preferences)
├── 0007_nicknames.sql         (nicknames, device_names)
├── 0008_sessions.sql          (sessions — session metadata cache only)
├── 0009_calls.sql             (calls — call history cache)
├── 0010_mls.sql               (mls_rooms — MLS state)
└── 0011_sync.sql              (sync_state, processed_events)
```

**Requirements:**

1. **`0001_init.sql`** — foundation tables:
   ```sql
   CREATE TABLE IF NOT EXISTS _migrations (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL UNIQUE,
     applied_at INTEGER NOT NULL
   );

   CREATE TABLE IF NOT EXISTS _meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );

   CREATE TABLE IF NOT EXISTS users (
     user_id TEXT PRIMARY KEY,
     display_name TEXT,
     avatar_file_id TEXT,
     updated_at INTEGER NOT NULL
   );

   CREATE TABLE IF NOT EXISTS devices (
     device_id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     client_id TEXT NOT NULL,
     platform TEXT NOT NULL,
     name_encrypted TEXT,
     last_seen_at INTEGER,
     FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);
   ```

2. **`0002_rooms.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS rooms (
     room_id TEXT PRIMARY KEY,
     name TEXT,
     avatar_file_id TEXT,
     metadata_blob BLOB,       -- encrypted room metadata JSON
     metadata_version INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );

   CREATE TABLE IF NOT EXISTS room_members (
     room_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     role TEXT NOT NULL,
     joined_at INTEGER NOT NULL,
     PRIMARY KEY (room_id, user_id),
     FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
   );

   CREATE TABLE IF NOT EXISTS room_order (
     room_id TEXT PRIMARY KEY,
     position INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );

   CREATE INDEX IF NOT EXISTS idx_room_order_position ON room_order(position);
   ```

3. **`0003_messages.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS messages (
     message_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     sender_id TEXT NOT NULL,
     sender_type TEXT NOT NULL,    -- 'user' | 'bot' | 'system'
     epoch INTEGER NOT NULL,
     seq INTEGER NOT NULL,
     content_type TEXT NOT NULL,
     ciphertext BLOB NOT NULL,
     plaintext TEXT,               -- decrypted cache; cleared on logout
     reply_to TEXT,
     edit_of TEXT,
     edit_sequence INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     edited_at INTEGER,
     deleted_at INTEGER,
     expires_at INTEGER,
     FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_messages_room_epoch_seq ON messages(room_id, epoch, seq);
   CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages(room_id, created_at);

   CREATE TABLE IF NOT EXISTS message_versions (
     message_id TEXT NOT NULL,
     version_seq INTEGER NOT NULL,
     ciphertext BLOB NOT NULL,
     plaintext TEXT,
     edit_sequence INTEGER NOT NULL,
     edited_at INTEGER NOT NULL,
     PRIMARY KEY (message_id, version_seq),
     FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
   );

   CREATE TABLE IF NOT EXISTS reactions (
     reaction_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     sender_id TEXT NOT NULL,
     emoji TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     deleted_at INTEGER,
     FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_reactions_message ON reactions(message_id) WHERE deleted_at IS NULL;
   ```

4. **`0004_attachments.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS attachments (
     attachment_id TEXT PRIMARY KEY,
     message_id TEXT NOT NULL,
     room_id TEXT NOT NULL,
     file_id TEXT NOT NULL,         -- SHA-256 of padded ciphertext
     thumbnail_file_id TEXT,
     file_size INTEGER NOT NULL,
     padded_size INTEGER NOT NULL,
     content_type TEXT NOT NULL,
     file_name TEXT,
     encryption_key BLOB,           -- C2SP input key; cleared on logout
     encryption_salt BLOB,
     downloaded_at INTEGER,
     FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
   ```

5. **`0005_user_state.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS read_state (
     room_id TEXT PRIMARY KEY,
     last_read_message_id TEXT,
     updated_at INTEGER NOT NULL
   );

   CREATE TABLE IF NOT EXISTS drafts (
     room_id TEXT PRIMARY KEY,
     text TEXT NOT NULL,
     reply_to TEXT,
     updated_at INTEGER NOT NULL
   );

   CREATE TABLE IF NOT EXISTS outbox (
     outbox_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     payload TEXT NOT NULL,          -- JSON of the message being sent
     attempt_count INTEGER NOT NULL DEFAULT 0,
     last_attempt_at INTEGER,
     created_at INTEGER NOT NULL
   );

   CREATE INDEX IF NOT EXISTS idx_outbox_room ON outbox(room_id, created_at);

   CREATE TABLE IF NOT EXISTS blocked_users (
     user_id TEXT PRIMARY KEY,
     blocked_at INTEGER NOT NULL
   );
   ```

6. **`0006_preferences.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS user_preferences (
     key TEXT PRIMARY KEY,
     value_encrypted BLOB NOT NULL,
     user_seq INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   ```

7. **`0007_nicknames.sql`**:
   ```sql
   CREATE TABLE IF NOT EXISTS nicknames (
     room_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     nickname TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (room_id, user_id)
   );

   CREATE TABLE IF NOT EXISTS device_names (
     device_id TEXT PRIMARY KEY,
     encrypted_device_name BLOB NOT NULL,
     user_seq INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   ```

8. **`0008_sessions.sql`** — session metadata cache (occupancy not persisted):
   ```sql
   CREATE TABLE IF NOT EXISTS sessions (
     session_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     extension_id TEXT NOT NULL,
     session_type TEXT NOT NULL,
     metadata_encrypted BLOB,
     position INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_sessions_room ON sessions(room_id, position);
   ```

9. **`0009_calls.sql`** — call history cache:
   ```sql
   CREATE TABLE IF NOT EXISTS calls (
     call_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     initiator_id TEXT NOT NULL,
     call_type TEXT NOT NULL,        -- 'voice' | 'video'
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     duration_seconds INTEGER,
     FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
   );

   CREATE INDEX IF NOT EXISTS idx_calls_room ON calls(room_id, started_at DESC);
   ```

10. **`0010_mls.sql`** — MLS state:
    ```sql
    CREATE TABLE IF NOT EXISTS mls_rooms (
      room_id TEXT PRIMARY KEY,
      epoch INTEGER NOT NULL DEFAULT 0,
      group_state BLOB NOT NULL,      -- CoreCrypto serialized state
      pending_commit BLOB,
      updated_at INTEGER NOT NULL
    );
    ```

11. **`0011_sync.sql`**:
    ```sql
    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS processed_events (
      event_id TEXT PRIMARY KEY,
      processed_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_processed_events_time ON processed_events(processed_at);
    ```

12. **No `starred_items` table.** Starring deferred to v1.1.

13. **No `bot_*` tables.** Bots deferred to v2.

14. **`processed_events` cleanup** — old entries pruned periodically. Retention 30 days, enforced by a background task (added by whatever task needs it).

15. **Encryption-at-rest** — columns marked "cleared on logout" contain decrypted plaintext (for performance). On logout, `UPDATE messages SET plaintext = NULL`, `UPDATE message_versions SET plaintext = NULL`, `UPDATE attachments SET encryption_key = NULL, encryption_salt = NULL`. This is enforced by the auth plugin's logout flow.

**Constraints:**

- Every table has a foreign key where applicable. `PRAGMA foreign_keys = ON` is already set by the storage plugin.
- Every lookup column has an index.
- No `TEXT` columns for large blobs. Large data uses `BLOB`.
- No `NULL` columns where a default makes sense. Prefer `NOT NULL DEFAULT <value>`.
- All timestamps are `INTEGER` (milliseconds since epoch).
- No JSON columns. If structured data is needed, use explicit columns or a separate table.

**Acceptance criteria:**

1. All eleven migrations run in order on a fresh database.
2. `_migrations` has eleven entries after migrations complete.
3. All tables exist with the expected columns.
4. All indexes exist.
5. Foreign key constraints are enforced (`PRAGMA foreign_keys` returns `1`).
6. Deleting a room cascades to its messages.
7. Deleting a message cascades to its attachments.
8. Re-running migrations is a no-op (already applied).

**Verification steps:**

```bash
pnpm test:batch foundation --grep "migrations"
# Test: fresh database, apply migrations, assert schema
# Test: idempotent re-run
# Test: FK cascade
```

**Out of scope:**

- Repository implementations (added per feature task)
- Migration from v1.0 schema (there is no v1.0 for this rebuild)
- Data migration from any previous version

**Notes for future readers:**

Eleven migrations, not one, is a policy: each migration targets one domain. If a domain's schema needs to change later (e.g., add a column to `messages`), a new migration adds it. The existing migrations are never edited — they're immutable historical records. This is standard practice for production databases.

The "cleared on logout" columns exist for performance. Decrypting every message on every render would be slow. Caching plaintext locally is faster. But it means the local database contains plaintext while the user is logged in. On logout, the plaintext is wiped. On device loss while logged in, the plaintext is exposed — this is the same trust model as any app that caches messages locally, and it's mitigated by the privacy screen (V2-53) and app lock timeout.

The `mls_rooms.group_state` blob is the serialized CoreCrypto state. It must be preserved across app restarts and reloads. The crypto plugin (V2-88) reads and writes it. Losing this state means losing access to the room's encryption — the user has to be re-added.

No `starred_items`, no `bot_settings`, no `bot_accounts`, no `bot_grants`, no `command_history`, no `room_publisher_keys`. These are all deferred (starring v1.1, bots v2, capsules v2, publisher keys v2).

---

## 7. Wave 4 — Dependent plugins and contexts

---

### V2-05a Chat plugin

**Size:** M
**Spec reference:** Client Spec §2.2 (plugin contexts), §13.2 (display name resolution chain), §7.3 (chat context helpers)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       ├── display-name.js        (resolution chain)
│   │       ├── avatar.js              (resolution chain)
│   │       └── user-cache.js          (populated from sync + messages)
│   └── plugins/
│       └── chat-plugin.js
```

**Requirements:**

1. **The plugin replaces the tree-scoped `chatContext` design.** Display name resolution is a client-wide capability, not a subtree-scoped value. Extension components mounted into `settings.bot.actions` need to resolve display names — they aren't descendants of any chat provider.

2. **User cache** — a `Map<userId, UserRecord>` in the plugin closure. Populated from:
   - `GET /users/me/sync` → `device_state` entries (own devices)
   - `messages` loaded into a room → `senderId`, `senderDisplayName` (if present in payload)
   - `room_member_added` events → `userId`, `displayName` (if present)
   - `user.updated` events → `userId`, `displayName` (if present)
   - Explicit `GET /users/:id` calls (if needed; not in v1 endpoints — see note)

3. **Display name resolution chain** (per Client Spec §13.2):
   1. Cached display name from the user cache
   2. Message payload (sender's display name embedded in the MLS-encrypted message)
   3. `encrypted_display` from member list response (only if the current user has the OPRF token to decrypt it — but they don't, only the user themselves can decrypt their own display name)
   4. Fallback: `user_id` truncated to last 6 characters, prefixed with `@`

   The practical consequence from the spec: "Member lists show placeholders until a message is received from that member." This is correct and expected behavior — the client cannot decrypt another user's display name without their OPRF token.

4. **Avatar resolution** — same chain, falls back to a generated color-avatar based on `userId` hash.

5. **`chat-plugin.js`** exposes:
   ```js
   {
     chat: {
       getDisplayName: (userId) => string,
       getAvatar: (userId) => { fileId: string | null, color: string, initial: string },
       getNickname: (roomId, userId) => string | null,
       getMentionUsers: (roomId) => Array<{ userId, displayName, avatar }>,
       setUserRecord: (userId, record) => void,     // called by message load, sync, socket
       clearCache: () => void,                       // on logout
       registerThread: (roomId, handle) => () => void
     }
   }
   ```

6. **`registerThread`** — the message thread component calls this on mount with its `lists.bind` handle. Other components (mentions, search results, reply-jump) call `chat.getThread(roomId).scrollToKey(id, { align })` to jump. Returns an unsubscribe that unregisters the thread on unmount.

7. **Nickname lookup** — reads from `nicknames` table via storage repositories. Falls back to display name if no nickname is set.

8. **`getMentionUsers(roomId)`** — returns the merged list of users and bots (bots v2) in the room, sorted by display name, for the mention autocomplete. Consumes `store.members[roomId]` if present, otherwise falls back to a storage query.

9. **Register in `coralite.config.js`** after sync.

**Constraints:**

- Do not cache decrypted display names across sessions. On logout, `clearCache()` wipes the map.
- Do not attempt to decrypt `encrypted_display` values from the server. Only the user themselves has the key. Other users' display names come from message payloads only.
- Do not expose the underlying user cache map. Only typed getters.
- Do not add thread registration inside the plugin's init. Threads register themselves.

**Acceptance criteria:**

1. After loading messages, `chat.getDisplayName(senderId)` returns the sender's display name.
2. For a user with no cached record, `chat.getDisplayName('u_abcdef')` returns `'@abcdef'` (last 6 chars).
3. `chat.getAvatar(userId)` returns a generated fallback for uncached users.
4. `chat.getNickname(roomId, userId)` returns the local nickname if set.
5. `chat.registerThread('r_1', handle)` returns an unsubscribe that works.
6. After `clearCache()`, `getDisplayName` returns the fallback again.
7. `getMentionUsers` returns users in `store.members[roomId]`.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "chat plugin"
# Test: display name resolution
# Test: cache population
# Test: thread registration
```

**Out of scope:**

- Mention autocomplete UI (V2-115)
- Message thread binding (V2-45)
- Bot display names (v2 — bots deferred)
- Room member list UI (V2-47)

**Notes for future readers:**

The "member lists show placeholders" behavior is a real UX gap, but it's correct. Without seeing a message from another user, the client has no way to know their display name. The server could theoretically return `encrypted_display` values for all members, but decrypting them requires the OPRF token — and only the user themselves has it. So the client is limited to what it can learn from messages and events.

This is why the message payload includes `sender_display_name` in the MLS-encrypted content. When a message arrives, the client learns the sender's display name. Over time, as users message more, the cache fills in. Members who have never spoken show as `@user_id`.

`registerThread` is a coordination mechanism. The message thread binds its list handle here. Reply-jump, search-jump, and mention-jump all call `chat.getThread(roomId).scrollToKey(...)`. If the thread isn't registered (e.g., user is in settings), the jump is a no-op — the app should first navigate to the thread, then jump. This coordination lives in the caller (e.g., the search result click handler).

---

### V2-09 Context declarations

**Size:** S
**Spec reference:** Coralite guide §6 (Context), Client Spec §2.2

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── contexts/
│           ├── room.js
│           └── theme.js
```

**Requirements:**

1. **`room.js`** — declares the room context:
   ```js
   import { createContext } from 'coralite'
   export const roomContext = createContext('atoll:room')
   ```

   The shape is declared as a JSDoc typedef for reference:
   ```js
   /**
    * @typedef {Object} RoomContextValue
    * @property {string} id
    * @property {object | null} metadata
    * @property {Array} members
    * @property {object | null} publisherKey   // v2; null in v1
    */
   ```

2. **`theme.js`** — declares the theme context:
   ```js
   import { createContext } from 'coralite'
   export const themeContext = createContext('atoll:theme')
   ```

   Typedef:
   ```js
   /**
    * @typedef {Object} ThemeContextValue
    * @property {'light' | 'dark'} mode
    * @property {Record<string, string>} colors
    * @property {Record<string, string>} spacing
    */
   ```

3. **No provider components in this task.** The providers (`<room-provider>`, `<theme-provider>`) are built by the tasks that need them — V2-49 (shell) provides theme, V2-45 (message thread) provides room.

4. **`chatContext` does not exist.** Display names are a plugin (V2-05a), not a tree-scoped context. This task explicitly does not create it.

**Constraints:**

- Do not add `provide` blocks here. This task creates the identifiers only.
- Do not add provider components. Those come with their first consumer.
- Do not add a third context for a use case that doesn't exist yet.

**Acceptance criteria:**

1. `import { roomContext } from './lib/contexts/room.js'` resolves.
2. `import { themeContext } from './lib/contexts/theme.js'` resolves.
3. Both are `createContext` identifiers (opaque objects usable as `provide` keys).

**Verification steps:**

```bash
pnpm test:batch foundation --grep "contexts"
# Test: importing the modules works, no runtime error
```

**Out of scope:**

- Provider components (added by consumer tasks)
- Context values (provided by consumer tasks)
- Consumer components (added by consumer tasks)

**Notes for future readers:**

This task is intentionally minimal. It creates two context identifiers. Everything else — providers, consumers, values — comes from the tasks that actually use contexts.

The decision to keep `chat` as a plugin instead of a tree-scoped context is important. Tree-scoped contexts are for values that genuinely vary by subtree (room metadata, theme overrides). A display name lookup does not vary by subtree — it's the same answer regardless of where you are in the tree. Plugin context is the right mechanism.

---

## 8. Phase acceptance criteria

The phase is complete when:

1. All twelve tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has been updated with a Phase C section documenting:
   - Plugin init order (from V2-V-07 verification, applied here)
   - Store shape (from `coralite.config.js`)
   - Migration list (0001–0011)
   - The twelve plugin names and their context keys
3. A smoke test authenticates end-to-end:
   - Register a new user against the live server
   - Login as that user
   - Verify the session token is stored in secureStorage
   - Verify the derived keys are byte-identical to the server's expectation
   - Call `sync.runUserScopedSync()` and verify tables are populated
   - Call `preferences.set('test', 'value')` and read it back
   - Call `actions.selectRoom(store, 'r_test')` and verify persistence across reload
4. `pnpm test:batch foundation` passes (all twelve tasks' tests).
5. `pnpm --filter @atoll/app build` succeeds for all six platforms.
6. The hello-world page from Phase B still renders.

---

## 9. What this unlocks

- **Phase D (Infrastructure)** begins immediately. The floating plugin, primitives, router, and socket plugin need the store, contexts, and auth — all three are in place.
- **Phase E (Auth gate)** can begin writing the login/register/recovery UI. The auth plugin provides every flow the UI needs.
- **Phase F (Chat core)** can begin writing the messenger shell, conversation list, and message thread. The chat plugin provides display names. The store provides room data.
- **Phase H (MLS)** can begin writing the crypto plugin. Auth provides the derived keys.
- **Every subsequent phase** can read from the store, call actions, and use the plugin contexts.

---

## 10. Deferred from this phase

- **V2-02c Native storage backends** — moved to Phase P. The interface from V2-02 is what native backends will implement; without wrappers (V2-55, V2-56), they can't be built.
- **V2-02b-native Native secure storage backends** — same reasoning, moved to Phase P.
- **Biometric unlock integration** — V2-51 lands in Phase M. Until then, the auth plugin's cold-boot behavior requires password re-entry.
- **Device linking** — V2-133 lands in Phase P.
- **The auth gate UI** — Phase E. Phase C only builds the auth service.
- **Socket-driven sync** — V2-36b wires the socket plugin to call `sync.apply()` on events. Phase C's sync plugin handles the initial catch-up only.
- **Bot settings in sync** — v2.
- **Starred items in sync** — v1.1.

---

**End of Phase C.**

---

## Ready for Phase D?

Say "yes" and I'll write `04-phase-d-infrastructure.md` (10 tasks: floating plugin, router, deep linking, lifecycle, form primitives, display primitives, overlay primitives, media primitives, capabilities consumption, socket reconnect listener, socket plugin). This is the phase that produces the rendering infrastructure every UI phase builds on.

## User

Yes.

## DeepSeek

---

## Amendment note — component inventory (2026-11-28)

The primitive and composite component set is now derived from the living design spec at
`packages/design/INVENTORY.md`, generated from `packages/ui/components`. As of Phase 0.3 it contains
13 components, including `ui-button`, `ui-text-field`, `ui-avatar`, `chat-app-shell`,
`chat-conversation-list`, `chat-message-thread`, and `chat-composer`.

Component-bearing task bodies in this phase must reference those exact tag names, attributes,
getters, and test IDs. See `docs/plan/authoring-rules.md` for the 1.5.0 rules they must obey.

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: all component-bearing tasks; inventory-driven names.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Canonical plugin order is authoritative in `packages/app/src/config/plugin-order.js` (34 names).
- Level 0 plugins 0–5 are implemented in `packages/app/src/plugins/` with `definePlugin`:
  platform, storage, i18n, icons, secureStorage, capabilities. All use two-phase context resolvers;
  none use `init`. The remaining 28 plugins land in later phases at their canonical positions.
- Shared primitives and composites come from `@atoll/ui` (75 components), not new app-local copies.
- V2-00g now asserts the live config plugin names against the canonical order.
- Still open from Phase A: store reactivity/subscribe, lists anchoring, provide/consume, and
  dynamic hydration. Those gate the dependent foundation tasks; see `client-verification.md`.
