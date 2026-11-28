# Phase P — Platform Native Integration

**File:** `spec/phases/16-phase-p-platform.md`
**Tasks:** 12
**Purpose:** Wire all the native integrations that earlier phases stubbed. Every plugin in the app has a web implementation; Phase P provides the native implementations for iOS, Android, macOS, Windows, and Linux. When Phase P closes, the app runs first-class on every platform with native performance, native UX, and native capabilities.
**Dependencies:** Phase O merged. Phase G wrappers exist with all native plugin packages installed. Every plugin's JS interface is defined. V2-V-15 (cross-platform webview parity) confirmed which capabilities work per platform.

**Scope note:** Phase P is large but mostly mechanical. Each task wires an existing plugin interface to installed native packages. The complexity is in testing (five platforms × multiple features) and in coordinating with native code (Swift, Kotlin, Rust) where plugins don't fully cover the requirement.

---

## 1. Phase outcome

When Phase P is done:

1. **Storage uses native SQLite.** On iOS and Android, `@capacitor-community/sqlite` provides hardware-accelerated SQLite. On macOS, Windows, Linux, `tauri-plugin-sql` uses the platform's SQLite library. Web continues with WASM. Same interface, same data, better performance.
2. **Secure storage uses the OS keychain.** Session tokens and MLS device secrets live in Keychain (iOS/macOS), Keystore (Android), or Stronghold (Windows/Linux Tauri). The web fallback (IndexedDB + SubtleCrypto) continues for the browser target.
3. **Biometric unlock works end-to-end.** Face ID, Touch ID, fingerprint, Windows Hello, Linux biometric (via PAM where available) — the user enrolls once, uses biometric to unlock the app without typing their password. Cold boot uses biometric to re-derive MLS keys.
4. **Deep links open the right place.** Tapping `atoll://app/chat/r_abc` (or an HTTPS Universal Link / App Link) opens the app to the specific room, message, or invite.
5. **App lifecycle is native.** Background/foreground transitions fire native events. Calls, sockets, and session heartbeats pause on background, resume on foreground.
6. **Native pickers work.** Camera capture uses the native camera UI. File picking uses the native file browser. Share sheets work on all platforms.
7. **Privacy screen protects the app switcher.** iOS shows a blur overlay. Android 13+ blocks recents screenshots. Blur on backgrounding.
8. **Device linking works.** A new device gets access to an existing account via QR code or short code, without re-registering.
9. **Auth edge cases are handled.** Session revocation, account disabled/deleted, multi-device state, and all 401 scenarios degrade gracefully with clear UX.
10. **Empty states are complete.** All 15+ surfaces have proper empty states (declarative or custom).
11. **Accessibility is audited and fixed.** Every surface passes `@axe-core/playwright`. Focus management, keyboard navigation, screen reader announcements, and reduced-motion respect are all verified.
12. **Emergency wipe has native triggers.** Biometric failure count and optional PIN sequence trigger the wipe. Configuration is in Settings.

Phase P is where the app stops being a web app in a wrapper and becomes a first-class native application on each target.

---

## 2. Prerequisites

From Phase G:

- `ios/` and `android/` directories exist and build
- `src-tauri/` exists and builds
- All native plugin packages installed:
  - `@capacitor-community/sqlite`
  - `@capacitor/preferences`
  - `@capacitor/biometrics`
  - `@capacitor/app`
  - `@capacitor/camera`
  - `@capacitor/filesystem`
  - `@capacitor/share`
  - `@capacitor/dialog`
  - `@capacitor/push-notifications`
  - `tauri-plugin-sql`
  - `tauri-plugin-stronghold`
  - `tauri-plugin-biometric`
  - `tauri-plugin-deep-link`
  - `tauri-plugin-window`
  - `tauri-plugin-dialog`
  - `tauri-plugin-fs`
  - `tauri-plugin-shell`
  - `tauri-plugin-os`

From Phase C:

- V2-02 (storage interface)
- V2-02b (secure storage interface)
- V2-02a (platform detection)
- V2-01 (auth plugin)

From Phase D:

- V2-02d (deep linking plugin)
- V2-02e (lifecycle plugin)

From Phase K:

- V2-70, V2-71 (CallKit / ConnectionService) — uses the same native patterns

From Phase L:

- V2-51-native (biometric interface)
- V2-54-native (pickers interface)
- V2-95 (settings for biometrics, screen lock, emergency wipe)

From Phase O:

- V2-202 (emergency wipe execution)

From external:

- Server endpoints:
  - `POST /devices/link` (generate link code)
  - `POST /devices/link/claim` (claim with code)
- Apple Developer Program, Google Play Developer, and Windows codesigning certificate status:
  - The codesigning cert is 1-2 week lead time; if it's not ready, V2-59's build pipeline is blocked but Phase P tasks complete

---

## 3. Wave structure

**Wave 1** — Data layer (2 tasks, parallel):

- V2-02c Native storage backends — L
- V2-02b-native Native secure storage — M

**Wave 2** — System integrations (5 tasks, parallel, depend on Wave 1):

- V2-02d-native Native deep linking — S
- V2-02e-native Native lifecycle — S
- V2-51-native Native biometrics — M
- V2-53 Native privacy screen — S
- V2-54-native Native pickers — L

**Wave 3** — Auth and security (3 tasks, parallel, depend on Wave 1 and V2-51-native):

- V2-133 Device linking — M
- V2-134 Auth edge cases — S
- V2-202-native Emergency wipe triggers — S

**Wave 4** — Polish (2 tasks, parallel, depend on all above):

- V2-137 Empty state components — M
- V2-138 Accessibility track — M

---

## 4. Wave 1 — Data layer

---

### V2-02c Native storage backends

**Size:** L
**Spec reference:** Client Spec §19 (Cross-Platform), Continuation Guide §7.4

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── storage/
│           ├── capacitor-sqlite.js      (iOS/Android implementation)
│           ├── tauri-sqlite.js          (macOS/Windows/Linux implementation)
│           └── factory.js               (runtime dispatch)
```

**Requirements:**

1. **Interface compatibility** — every method in the storage interface (from V2-02) must behave identically:

   ```js
   {
     open: () => Promise<DbHandle>,
     query: (sql, params) => Promise<Row[]>,
     execute: (sql, params) => Promise<{ changes, lastInsertId }>,
     meta: { get, set, delete, keys },
     repos: () => Repositories
   }
   ```

   Return shapes must match exactly. Rows returned as plain objects. `execute` returns the standard shape. `meta` values JSON-serialized strings.

2. **Capacitor implementation** (`capacitor-sqlite.js`) — uses `@capacitor-community/sqlite`:

   ```js
   import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite'

   export async function createCapacitorStorage() {
     const sqlite = new SQLiteConnection(CapacitorSQLite)
     const db = await sqlite.createConnection('atoll', false, 'no-encryption', 1, false)
     await db.open()

     // Same PRAGMAs as WASM
     await db.execute('PRAGMA foreign_keys = ON')
     await db.execute('PRAGMA journal_mode = WAL')
     await db.execute('PRAGMA synchronous = NORMAL')

     // Run migrations
     await runMigrations(db)

     return {
       open: async () => db,
       query: async (sql, params) => {
         const result = await db.query(sql, params)
         return result.values ?? []
       },
       execute: async (sql, params) => {
         const result = await db.run(sql, params)
         return {
           changes: result.changes?.changes ?? 0,
           lastInsertId: result.changes?.lastId ?? 0
         }
       },
       meta: createMetaStore(db),
       repos: () => createRepos(() => db)
     }
   }
   ```

3. **Tauri implementation** (`tauri-sqlite.js`) — uses `tauri-plugin-sql`:

   ```js
   import Database from '@tauri-apps/plugin-sql'

   export async function createTauriStorage() {
     const db = await Database.load('sqlite:atoll.db')

     await db.execute('PRAGMA foreign_keys = ON')
     await db.execute('PRAGMA journal_mode = WAL')
     await db.execute('PRAGMA synchronous = NORMAL')

     await runMigrations(db)

     return {
       open: async () => db,
       query: async (sql, params) => db.select(sql, params),
       execute: async (sql, params) => {
         const result = await db.execute(sql, params)
         return {
           changes: result.rowsAffected ?? 0,
           lastInsertId: result.lastInsertId ?? 0
         }
       },
       meta: createMetaStore(db),
       repos: () => createRepos(() => db)
     }
   }
   ```

4. **`factory.js`** — dispatches based on runtime:

   ```js
   import { detectRuntime } from '../platform/detect.js'

   export async function createStorage() {
     const runtime = detectRuntime()
     if (runtime === 'capacitor') {
       const { createCapacitorStorage } = await import('./capacitor-sqlite.js')
       return createCapacitorStorage()
     }
     if (runtime === 'tauri') {
       const { createTauriStorage } = await import('./tauri-sqlite.js')
       return createTauriStorage()
     }
     const { createWasmStorage } = await import('./sqlite-wasm.js')
     return createWasmStorage()
   }
   ```

   The storage plugin (V2-02) calls `createStorage()` instead of directly importing WASM.

5. **Migrations** — the same migration files run on all backends. `runMigrations` in the factory is shared logic; only the underlying DB API differs.

   Migration runner needs to work with each DB API:
   - WASM: `exec()` for multi-statement
   - Capacitor: `execute()` accepts multi-statement strings
   - Tauri: `execute()` per-statement (split by `;` carefully)

   Unify via an adapter inside each implementation's `runMigrations`.

6. **Encryption at rest** — native SQLite can optionally use OS-level encryption (iOS Data Protection, Android EncryptedSharedPreferences for the DB file). Enable this where the plugin supports it:

   - **Capacitor:** use `encrypted: true` mode with a key stored in Keychain
   - **Tauri:** rely on OS-level encryption (FileVault on macOS, BitLocker on Windows, LUKS on Linux)

   Add to `capacitor-sqlite.js`:
   ```js
   const db = await sqlite.createConnection('atoll', true, 'encryption', 1, false)
   // Retrieves encryption passphrase from Keychain
   ```

   The passphrase derivation: use the `mls_device_secret` (already in secure storage).

7. **Performance tuning:**
   - WAL mode: yes (all backends)
   - `synchronous = NORMAL`: yes
   - `cache_size = -8000` (8MB): yes
   - Native SQLite is ~5-10× faster than WASM for medium/complex queries. No tuning needed for typical chat loads.

8. **Migration between backends** — not needed for v1. If a user upgrades from an earlier version that used WASM on mobile (there is no such version), they'd need a one-time migration. Not applicable.

9. **Testing strategy:**
   - iOS Simulator: verify SQLite operations work
   - Android Emulator: same
   - macOS/Windows/Linux: verify Tauri SQL works
   - Web: existing WASM tests continue to pass
   - Performance test: measure insert/select timing on each platform

10. **Error handling:**
    - Database open fails → show "Could not open local database" with retry
    - Query fails → surface error to the calling code
    - Migration fails → show error, halt boot (don't continue with stale schema)

11. **Register the factory** — the storage plugin imports from `factory.js` instead of `sqlite-wasm.js` directly.

**Constraints:**

- Do not change the storage interface. Native backends implement the exact same surface.
- Do not skip migrations. Same migrations run on all backends.
- Do not expose platform-specific quirks to callers. If Capacitor has a quirk, handle it inside `capacitor-sqlite.js`.
- Do not use different SQL syntax per backend. All backends support standard SQLite.

**Acceptance criteria:**

1. `storage.query()` and `storage.execute()` work on all five native targets + web.
2. Migrations run on first boot on each platform.
3. Data persists across app restarts on all platforms.
4. WAL mode and foreign keys are enabled on all platforms.
5. Encrypted mode is active on mobile (Capacitor).
6. Performance on mobile is measurably faster than WASM (target: 5× for typical operations).
7. Storage interface unchanged — all existing storage tests pass.
8. Error handling works (retry, error messages).

**Verification steps:**

```bash
# iOS
npx cap run ios
# Log in, send messages, close, reopen — verify data persists

# Android
npx cap run android
# Same test

# macOS
pnpm tauri dev
# Same test

# Windows/Linux
# Same test via VMs or CI runners

# Web
pnpm test:batch foundation --grep "storage"
# All existing tests pass
```

**Out of scope:**

- Data migration from WASM to native (not applicable)
- Custom schemas per platform (shared migrations)
- Multi-database support (single DB in v1)

**Notes for future readers:**

Native SQLite is the single biggest performance win in the entire app. On mobile, WASM-based SQLite is functional but slow (10-50ms per query for anything complex). Native SQLite is sub-millisecond.

The interface abstraction from V2-02 was designed for exactly this. Every repository method, every meta read/write, every migration — all the same code, different backends. When V2-02 was written, WASM was the only implementation. Now there are three.

Encryption at rest on mobile (Capacitor) uses the OS keychain to store the database passphrase. This means an attacker who gains filesystem access still can't read the database without unlocking the keychain. This is the same trust boundary as the OS.

The `factory.js` dispatches by `detectRuntime()`. On web, it falls back to WASM. On native, it uses the native backend. The storage plugin doesn't need to know which backend it's using — it just calls the interface.

WAL mode is enabled on all backends. This is critical for concurrent access — the SW, the main thread, and background tasks can all read without blocking each other.

---

### V2-02b-native Native secure storage

**Size:** M
**Spec reference:** Client Spec §16 (Auth), §19 (Cross-Platform)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── secure-storage/
│           ├── capacitor-keychain.js    (iOS/Android implementation)
│           ├── tauri-stronghold.js      (macOS/Windows/Linux implementation)
│           └── factory.js               (runtime dispatch)
```

**Requirements:**

1. **Interface compatibility** — same as V2-02b:

   ```js
   {
     get: (key) => Promise<string | undefined>,
     set: (key, value) => Promise<void>,
     delete: (key) => Promise<void>,
     clear: () => Promise<void>,
     keys: () => Promise<string[]>
   }
   ```

2. **Capacitor implementation** (`capacitor-keychain.js`) — uses `@capacitor/preferences` for basic secure storage, with `@capacitor-community/secure-storage` for hardware-backed encryption where available.

   **Note:** `@capacitor/preferences` uses Keychain (iOS) and SharedPreferences (Android). SharedPreferences is not encrypted by default; `@capacitor-community/secure-storage` uses Keystore on Android.

   **Decision:** install `@capacitor-community/secure-storage` (adds one small dependency) for hardware-backed encryption on both platforms. Fall back to `@capacitor/preferences` if unavailable.

   ```js
   import { SecureStorage } from '@capacitor-community/secure-storage'

   let storage
   async function getStorage() {
     if (!storage) {
       storage = await SecureStorage.create({
         appName: 'atoll',
         keychainGroup: 'chat.atoll.client',
         androidBiometricPromptTitle: 'Unlock Atoll Chat'
       })
     }
     return storage
   }

   export async function createCapacitorSecureStorage() {
     return {
       get: async (key) => {
         const s = await getStorage()
         return (await s.get(key)) ?? undefined
       },
       set: async (key, value) => {
         const s = await getStorage()
         await s.set(key, value)
       },
       delete: async (key) => {
         const s = await getStorage()
         await s.remove(key)
       },
       clear: async () => {
         const s = await getStorage()
         await s.clear()
       },
       keys: async () => {
         const s = await getStorage()
         return await s.keys()
       }
     }
   }
   ```

   `SecureStorage` uses:
   - iOS: Keychain with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` (device-bound, hardware-backed)
   - Android: Keystore with `AES-256-GCM` encryption, stored in SharedPreferences

3. **Tauri implementation** (`tauri-stronghold.js`) — uses `tauri-plugin-stronghold`:

   ```js
   import { Stronghold, Location } from '@tauri-apps/plugin-stronghold'

   export async function createTauriSecureStorage() {
     const vaultPath = await getVaultPath()  // app_data_dir/atoll.hold
     const vault = await Stronghold.load(vaultPath, await getPassword())

     let client
     try {
       client = await vault.loadClient('atoll-client')
     } catch {
       client = await vault.createClient('atoll-client')
     }

     const store = client.getStore()

     return {
       get: async (key) => {
         try {
           const value = await store.get(key)
           return value ? new TextDecoder().decode(new Uint8Array(value)) : undefined
         } catch {
           return undefined
         }
       },
       set: async (key, value) => {
         await store.insert(key, Array.from(new TextEncoder().encode(value)))
         await vault.save()
       },
       delete: async (key) => {
         await store.delete(key)
         await vault.save()
       },
       clear: async () => {
         // Stronghold doesn't have a clear; delete all keys
         const keys = await store.keys()
         for (const k of keys) {
           await store.delete(k)
         }
         await vault.save()
       },
       keys: async () => store.keys()
     }
   }
   ```

   **`getPassword()`** — Stronghold requires a password. Options:
   - Derive from device ID + app install date (weak)
   - Use OS keychain to store the Stronghold password (chicken-and-egg — need keychain for keychain)
   - Use `tauri-plugin-keyring` or `tauri-plugin-keychain`

   **Decision:** use `tauri-plugin-keyring` (macOS Keychain, Windows Credential Manager, Linux Secret Service) to store the Stronghold password. This is one more native dependency but necessary.

   Alternative: use the OS keychain directly as the secure storage (skip Stronghold). `tauri-plugin-keyring` provides this. Simpler, no Stronghold complexity.

   **Decision: use `tauri-plugin-keyring` directly** instead of Stronghold. Fewer moving parts, same security guarantee (OS-level encryption).

   ```js
   import { Entry } from 'tauri-plugin-keyring-api'

   export async function createTauriSecureStorage() {
     const service = 'chat.atoll.client'
     return {
       get: async (key) => {
         const entry = new Entry(service, key)
         try {
           return await entry.getPassword()
         } catch {
           return undefined
         }
       },
       set: async (key, value) => {
         const entry = new Entry(service, key)
         await entry.setPassword(value)
       },
       delete: async (key) => {
         const entry = new Entry(service, key)
         await entry.deleteCredential()
       },
       clear: async () => {
         // Enumerate known keys — keyring plugin doesn't support enumeration
         for (const key of KNOWN_KEYS) {
           try {
             const entry = new Entry(service, key)
             await entry.deleteCredential()
           } catch {}
         }
       },
       keys: async () => {
         // Return known keys that exist
         const existing = []
         for (const key of KNOWN_KEYS) {
           try {
             const entry = new Entry(service, key)
             await entry.getPassword()
             existing.push(key)
           } catch {}
         }
         return existing
       }
     }
   }
   ```

   `KNOWN_KEYS` is a hardcoded list of every secure storage key the app uses: `session_token`, `mls_device_secret:<userId>`, `screenLockEnabled`, `screenLockTimeout`, `biometric_enrolled`, etc.

   This is a limitation — apps can't enumerate keychain entries on most platforms. The known-keys list must be maintained.

4. **Session token storage** — auth plugin (V2-01) already calls `secureStorage.get('session_token')`. This now hits the OS keychain on native. No auth plugin changes needed.

5. **MLS device secret** — V2-88 calls `secureStorage.get('mls_device_secret:<userId>')`. Now OS-backed. No V2-88 changes needed.

6. **Cold boot key derivation** — session token persists in secure storage. Password requires biometric unlock or re-entry. The auth plugin handles this already.

7. **Biometric gating** — session token storage should be gated by biometric on mobile. Users who have enabled biometrics:
   - The Keychain/Keystore entry requires biometric to read
   - `getPassword()` prompts for Face ID/fingerprint
   - Wrong biometric → returns undefined → app shows re-login

   This is a native configuration on the storage entry, not a JS-side gate. Set at enrollment time (V2-51-native).

8. **Logout clears storage** — auth plugin's `logout()` calls `secureStorage.clear()`. The native implementation clears all keys in `KNOWN_KEYS`.

9. **Testing:**
   - Store session token → close app → reopen → verify token persists
   - Enable biometric → verify it prompts on cold boot
   - Store MLS secret → verify it persists
   - Logout → verify all keys cleared
   - Biometric failure on keychain → verify fallback to re-login

10. **Error handling:**
    - Keychain unavailable (device policy) → fall back to `@capacitor/preferences` with warning
    - Biometric failure → return undefined, app prompts for password
    - Keyring service unavailable (Linux without Secret Service) → fall back to file-based storage with warning

**Constraints:**

- Do not store session tokens in plaintext on any platform. Always encrypted.
- Do not skip biometric gating when enabled.
- Do not cache decrypted values across operations. Every `get` decrypts fresh.
- Do not use localStorage or sessionStorage on native.

**Acceptance criteria:**

1. All secure storage methods work on iOS, Android, macOS, Windows, Linux, web.
2. Session token persists across app restarts.
3. MLS device secret persists across restarts.
4. Data is encrypted at rest (verifiable via inspecting Keychain/Keystore/Keyring).
5. Biometric gating prompts on read when enabled.
6. Logout clears all keys.
7. Interface unchanged — auth plugin works unchanged.
8. Falls back gracefully when native backends unavailable.

**Verification steps:**

```bash
# iOS
npx cap run ios
# Login → close → reopen → verify auto-login (no re-entry)

# Android
npx cap run android
# Same

# macOS/Windows/Linux
pnpm tauri dev
# Same
```

**Out of scope:**

- Cross-device secure storage sync (each device is independent)
- Backup/restore of secure storage (not in spec)
- Custom encryption beyond OS-provided

**Notes for future readers:**

Secure storage is the "root of trust" for the app. The session token lets you act as the user; the MLS device secret encrypts the MLS keystore. Both must be protected.

On mobile, Keychain (iOS) and Keystore (Android) provide hardware-backed encryption. The keys literally can't be extracted from the secure enclave (iOS) or TEE (Android). Even a root/jailbreak can't extract them without physical access and specific vulnerabilities.

On desktop, macOS Keychain and Windows Credential Manager provide OS-level encryption. Linux's Secret Service (via GNOME Keyring / KWallet) is similar but less consistent. Stronghold was the original plan but keyring is simpler and sufficient for v1.

On web, we use IndexedDB with SubtleCrypto encryption. This is the weakest link — the "device key" is stored in IndexedDB, and any XSS could read it. This is why web is a lower-trust platform by design.

The `KNOWN_KEYS` enumeration limitation is real. Most keychain APIs don't let you list all entries — you have to know what you're looking for. The hardcoded list is fragile (new secure storage keys need to be added) but functional.

Biometric gating at the keychain level means the prompt fires on `get('session_token')`. This is the biometric unlock flow. On cold boot, the first API call triggers biometric; if it fails, the app shows the login screen.

---

## 5. Wave 2 — System integrations

---

### V2-02d-native Native deep linking

**Size:** S
**Spec reference:** Client Spec §19.5 (Deep Linking)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── deep-link/
│           ├── capacitor-listener.js     (iOS/Android registration)
│           └── tauri-listener.js         (desktop registration)
```

**Requirements:**

1. **Capacitor listener** — register for deep links via `@capacitor/app`:

   ```js
   import { App } from '@capacitor/app'

   export async function registerDeepLinkListener(deepLink, signal) {
     // Cold boot: was the app launched from a deep link?
     const launchUrl = await App.getLaunchUrl()
     if (launchUrl?.url) {
       await deepLink.receive(launchUrl.url, 'capacitor-launch')
     }

     // Hot boot: app already running, deep link arrives
     const handle = await App.addListener('appUrlOpen', async (event) => {
       await deepLink.receive(event.url, 'capacitor-appUrlOpen')
     })

     signal.addEventListener('abort', () => handle.remove())
   }
   ```

2. **Tauri listener** — register for deep links via `tauri-plugin-deep-link`:

   ```js
   import { onOpenUrl } from '@tauri-apps/plugin-deep-link'

   export async function registerDeepLinkListener(deepLink, signal) {
     const unlisten = await onOpenUrl(async (urls) => {
       for (const url of urls) {
         await deepLink.receive(url, 'tauri-deep-link')
       }
     })
     signal.addEventListener('abort', unlisten)
   }
   ```

3. **Universal Links (iOS) / App Links (Android)** — the files (`apple-app-site-association`, `assetlinks.json`) were placed in `.well-known/` in Phase G. They're served from `chat.atoll.example`. The OS verifies them and routes HTTPS URLs to the app.

   No client code changes needed for the files — they're served by V2-60's web deploy pipeline.

4. **Custom scheme** — `atoll://` is registered in Info.plist (iOS) and AndroidManifest.xml (Android) via Phase G. The `appUrlOpen` listener catches both.

5. **Integration with lifecycle plugin** — the lifecycle plugin (V2-02e) already handles pause/resume events. Deep link registration is coordinated: register on lifecycle `resumed`, unregister on `paused` to avoid stale listeners.

   Actually, deep link listeners are typically registered once at boot and stay registered. No need to gate by lifecycle.

6. **Server-side invariant** — the deep link URL structure is: `?rail=chat&detail=chat&id=r_abc&messageId=m_xyz`. This works for HTTPS URLs (universal/app links) and custom scheme URLs (after parsing `atoll://app/...`).

7. **Failure modes:**
   - App launched from deep link → listener fires → navigates. If the app was killed and needs to log in first, deep link is queued in sessionStorage (V2-02d handles this).
   - Invalid deep link → warning, no navigation.

8. **Register in the deep-link plugin** — `deep-link-plugin.js` (V2-02d) imports the platform-specific listener and calls it in `client.init`.

**Constraints:**

- Do not navigate before the app is ready (auth checked, initial boot done). Queue deep links during boot.
- Do not fail the app if the deep link listener can't register. Log and continue.
- Do not rely on deep links arriving before login. Session token check happens first.

**Acceptance criteria:**

1. Tapping `atoll://app/chat/r_abc` opens the app to room `r_abc`.
2. Tapping `https://chat.atoll.example/app?rail=chat&detail=chat&id=r_abc` (universal link) opens the app.
3. Deep link while app is killed launches the app and navigates.
4. Deep link before login queues and navigates after login.
5. Invalid URL shows warning, doesn't crash.

**Verification steps:**

```bash
# iOS Simulator
xcrun simctl openurl booted "atoll://app/chat/r_abc"

# Android Emulator
adb shell am start -a android.intent.action.VIEW -d "atoll://app/chat/r_abc"

# macOS
open "atoll://app/chat/r_abc"

# Windows
start "" "atoll://app/chat/r_abc"

# Linux
xdg-open "atoll://app/chat/r_abc"
```

**Out of scope:**

- Universal Links verification (requires the deployed domain, V2-60)
- In-browser deep link handling (already handled by V2-02d web)

**Notes for future readers:**

Deep linking on native is mostly a configuration concern, not a code concern. The manifest and Info.plist entries (from Phase G) do the work. The listener just receives the URL and passes it to the existing deep-link plugin.

The interesting case is "app was killed and launch is due to deep link". `App.getLaunchUrl()` returns the initial URL. The app boots, checks auth, and if a deep link was the launch reason, navigates. If not authenticated, queues the deep link for after login.

Universal Links on iOS require the `apple-app-site-association` file to be served from the domain with correct MIME type (`application/json`) and CORS headers. The file deployment is handled by V2-60. The client-side registration is what this task does.

---

### V2-02e-native Native lifecycle

**Size:** S
**Spec reference:** Client Spec §19 (Cross-Platform)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── lifecycle/
│           ├── capacitor.js             (iOS/Android events)
│           └── tauri.js                 (desktop events)
```

**Requirements:**

1. **Capacitor lifecycle** — replace the web implementation (which uses `visibilitychange`) with native:

   ```js
   import { App } from '@capacitor/app'

   export async function createCapacitorLifecycle() {
     const listeners = { foreground: new Set(), background: new Set(), memoryWarning: new Set() }

     App.addListener('resume', () => {
       listeners.foreground.forEach(cb => cb())
     })

     App.addListener('pause', () => {
       listeners.background.forEach(cb => cb())
     })

     // Android back button
     App.addListener('backButton', ({ canGoBack }) => {
       if (!canGoBack) {
         App.exitApp()
       } else {
         window.history.back()
       }
     })

     let foreground = true
     App.addListener('appStateChange', ({ isActive }) => {
       foreground = isActive
       if (isActive) {
         listeners.foreground.forEach(cb => cb())
       } else {
         listeners.background.forEach(cb => cb())
       }
     })

     return {
       onForeground: (cb) => {
         listeners.foreground.add(cb)
         return () => listeners.foreground.delete(cb)
       },
       onBackground: (cb) => {
         listeners.background.add(cb)
         return () => listeners.background.delete(cb)
       },
       onMemoryWarning: (cb) => {
         listeners.memoryWarning.add(cb)
         return () => listeners.memoryWarning.delete(cb)
       },
       isForeground: () => foreground,
       currentState: () => foreground ? 'foreground' : 'background'
     }
   }
   ```

2. **Tauri lifecycle** — uses window focus events:

   ```js
   import { getCurrentWindow } from '@tauri-apps/api/window'

   export async function createTauriLifecycle() {
     const listeners = { foreground: new Set(), background: new Set() }
     const window = getCurrentWindow()

     const unlisten = await window.onFocusChanged(({ payload: focused }) => {
       if (focused) {
         listeners.foreground.forEach(cb => cb())
       } else {
         listeners.background.forEach(cb => cb())
       }
     })

     let foreground = await window.isFocused()

     return {
       onForeground: (cb) => {
         listeners.foreground.add(cb)
         return () => listeners.foreground.delete(cb)
       },
       onBackground: (cb) => {
         listeners.background.add(cb)
         return () => listeners.background.delete(cb)
       },
       onMemoryWarning: (cb) => {
         // No memory warning on desktop; return no-op
         return () => {}
       },
       isForeground: () => foreground,
       currentState: () => foreground ? 'foreground' : 'background'
     }
   }
   ```

3. **Back button handling (Android)** — Android's hardware back button pops the navigation stack:
   - If a modal/sheet is open, back closes it
   - If a detail view is shown, back goes to list
   - If at root, back exits app (or shows "Press again to exit" — configurable)

   The lifecycle plugin's `backButton` handler calls `router.back()` or `App.exitApp()`. This requires the router to be accessible. Wire in the plugin's `client.init`.

4. **Privacy screen integration** — when lifecycle fires `background`, trigger the privacy screen overlay (V2-53). When `foreground`, dismiss it.

5. **Socket pause/resume** — the socket plugin subscribes to lifecycle. On background, pause the WebSocket. On foreground, resume.

   Already specified in V2-36b's design; this task makes it actually work by providing native lifecycle events.

6. **Session heartbeat pause/resume** — the session plugin pauses heartbeats on background, resumes on foreground. Same pattern.

7. **Call audio continuity** — calls continue in background if CallKit/ConnectionService is active. The lifecycle event fires but doesn't stop the call. Call plugin handles this.

8. **Deep link registration** — register on boot, unregister on shutdown. Lifecycle plugin orchestrates.

9. **Memory warning** — on iOS, native apps can receive memory warnings. Capacitor's `App` plugin doesn't expose these directly. Use `@capacitor/app`'s event if available, or iOS-native listener via a small custom plugin.

   For v1: no-op on memory warning. The app's blob cache (V2-85) already has LRU eviction. Memory warnings trigger additional cache clearing (via V2-85's `blobCache.trimTo(10)`). Wire this only if `@capacitor/app` exposes the event; otherwise skip.

10. **Register in the lifecycle plugin** — `lifecycle-plugin.js` (V2-02e) dispatches to the platform-specific implementation.

**Constraints:**

- Do not use `visibilitychange` on native — it doesn't fire reliably on iOS WKWebView.
- Do not skip pause/resume for socket — it's critical for battery and server resources.
- Do not auto-resume calls — CallKit/ConnectionService handle this.

**Acceptance criteria:**

1. Backgrounding the app fires `onBackground`.
2. Foregrounding fires `onForeground`.
3. Android back button pops nav stack.
4. Socket pauses on background, resumes on foreground.
5. Session heartbeats pause/resume.
6. Calls continue through lifecycle changes.
7. Privacy screen shows on background.

**Verification steps:**

```bash
# iOS
npx cap run ios
# Background app → verify socket disconnects
# Foreground app → verify socket reconnects

# Android
npx cap run android
# Same, plus back button behavior

# Desktop
pnpm tauri dev
# Same
```

**Out of scope:**

- Memory warning handling (v1.1 if Capacitor plugin supports it)
- iOS background modes (audio, VoIP — handled by CallKit)
- Custom lifecycle extensions

**Notes for future readers:**

Lifecycle events are the "system hooks" that connect the app's behavior to the OS's app model. Without them, the app thinks it's always in the foreground.

On iOS, the OS suspends the app after a few seconds of backgrounding (except for specific background modes like audio, VoIP, location). The socket connection is severed. The lifecycle event lets the app close the socket cleanly (instead of waiting for the OS to kill it) and reconnect on resume.

On Android, the app can run in the background briefly (foreground services) but is also killable. The lifecycle events are more reliable here, but the OS may still kill the app without firing them.

On desktop, the app is typically a long-running process. Lifecycle events are only "window focused/unfocused", which affects notifications (V2-200's banner logic uses this) but not process state.

The Android back button is important UX. Users expect "back" to go to the previous screen. Not wiring it correctly means back exits the app unexpectedly.

---

### V2-51-native Native biometrics

**Size:** M
**Spec reference:** Client Spec §16.5 (Biometric unlock), §17.1 (Account — biometric toggle)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── biometrics/
│           ├── capacitor.js             (iOS Face ID/Touch ID, Android fingerprint/face)
│           └── tauri.js                 (macOS Touch ID, Windows Hello)
```

**Requirements:**

1. **Capacitor biometrics** — uses `@capacitor/biometrics`:

   ```js
   import { Biometrics, BiometryType } from '@capacitor/biometrics'

   export async function createCapacitorBiometrics() {
     async function isAvailable() {
       const result = await Biometrics.checkBiometry()
       return result.isAvailable
     }

     async function getBiometryType() {
       const result = await Biometrics.checkBiometry()
       return result.biometryType  // 'face' | 'touch' | 'fingerprint' | 'none'
     }

     async function enroll(reason) {
       const result = await Biometrics.verifyIdentity({
         reason,
         title: 'Enable biometric unlock',
         subtitle: 'Authenticate to enable',
         cancelTitle: 'Cancel'
       })
       if (!result.success) return false
       
       // Biometric verified. Now generate a device-bound secret
       // and store it in Keychain/Keystore gated by biometric.
       const secret = crypto.getRandomValues(new Uint8Array(32))
       await secureStorage.set('biometric_secret', bytesToBase64(secret))
       await secureStorage.set('biometric_enrolled', 'true')
       return true
     }

     async function verify(reason) {
       const result = await Biometrics.verifyIdentity({
         reason,
         title: 'Unlock Atoll Chat',
         subtitle: 'Authenticate to unlock',
         cancelTitle: 'Use password'
       })
       return result.success
     }

     async function unenroll() {
       await secureStorage.delete('biometric_secret')
       await secureStorage.delete('biometric_enrolled')
     }

     return {
       isAvailable,
       getBiometryType,
       enroll,
       verify,
       unenroll
     }
   }
   ```

   `@capacitor/biometrics` handles:
   - **iOS:** Face ID / Touch ID via `LAContext.evaluatePolicy`
   - **Android:** Fingerprint / face unlock via `BiometricPrompt`

   The `verifyIdentity` call prompts the OS biometric UI. On success, returns success.

2. **Tauri biometrics** — uses `tauri-plugin-biometric`:

   ```js
   import { checkStatus, authenticate } from '@tauri-apps/plugin-biometric'

   export async function createTauriBiometrics() {
     async function isAvailable() {
       try {
         const status = await checkStatus()
         return status.available
       } catch {
         return false
       }
     }

     async function getBiometryType() {
       const status = await checkStatus()
       return status.biometryType  // 'touchId' | 'windowsHello' | 'none'
     }

     async function enroll(reason) {
       const success = await authenticate(reason)
       if (!success) return false
       const secret = crypto.getRandomValues(new Uint8Array(32))
       await secureStorage.set('biometric_secret', bytesToBase64(secret))
       await secureStorage.set('biometric_enrolled', 'true')
       return true
     }

     async function verify(reason) {
       return await authenticate(reason)
     }

     async function unenroll() {
       await secureStorage.delete('biometric_secret')
       await secureStorage.delete('biometric_enrolled')
     }

     return { isAvailable, getBiometryType, enroll, verify, unenroll }
   }
   ```

   `tauri-plugin-biometric` supports:
   - **macOS:** Touch ID (via `LocalAuthentication`)
   - **Windows:** Windows Hello (via Windows Biometric Framework)
   - **Linux:** Not supported (returns `available: false`)

3. **Biometric unlock flow (cold boot)** — when the user has biometrics enrolled:

   **Current behavior without biometrics:**
   - App boots
   - Secure storage returns session token (no biometric gate)
   - App loads cached data
   - User re-authenticates for MLS key derivation (password or nothing if token is still valid)

   **New behavior with biometrics:**
   - App boots
   - Secure storage returns session token (biometric gate fires on access)
   - Face ID / fingerprint prompts
   - On success, token returned, app loads fully
   - MLS key derivation happens using the biometric-gated secret

   The biometric gate on secure storage is set at enrollment time via Keychain attributes (`kSecAccessControlBiometryCurrentSet` on iOS, `setUserAuthenticationRequired(true)` on Android). Subsequent `get('session_token')` calls require biometric.

4. **Biometric toggle in Settings** — Account section (V2-95) already has a "Biometric unlock" toggle. This task wires it to the native implementation.

   ```js
   // In settings-account.html
   client({ refs, signal, biometrics }) {
     const available = await biometrics.isAvailable()
     if (!available) {
       refs('biometricRow').setAttribute('hidden', 'true')
       return
     }

     const enrolled = await secureStorage.get('biometric_enrolled')
     state.biometricEnabled = enrolled === 'true'

     refs('biometricToggle').addEventListener('change', async (e) => {
       if (e.target.checked) {
         const success = await biometrics.enroll('Enable biometric unlock')
         if (!success) {
           e.target.checked = false
           toast('Biometric enrollment failed')
         }
       } else {
         await biometrics.unenroll()
       }
     }, { signal })
   }
   ```

5. **Fallback when unavailable:**
   - No biometric hardware → toggle hidden
   - User cancels biometric prompt → check password fallback
   - Biometric hardware fails repeatedly → offer password

6. **Security considerations:**
   - The biometric secret is device-bound (Keychain `ThisDeviceOnly` on iOS, Keystore on Android)
   - Lost device = lost biometric secret (no sync)
   - Biometric can be disabled by OS policies (e.g., after 5 failed attempts, fall back to passcode)
   - The secret is not the same as the password — the OPAQUE record is still required for full re-auth

7. **Register in the biometric plugin** — `biometric-plugin.js` (V2-51-native) dispatches to the platform-specific implementation.

**Constraints:**

- Do not bypass biometric gating when enabled. If Keychain/Keystore requires biometric, honor it.
- Do not store the biometric secret in a way that can be extracted without biometric.
- Do not auto-enroll biometrics without explicit user action.
- Do not fail the app if biometric fails — offer password fallback.

**Acceptance criteria:**

1. `biometrics.isAvailable()` returns true on iOS/Android/macOS/Windows with biometrics, false on Linux or devices without hardware.
2. `biometrics.enroll()` prompts for biometric and stores a secret on success.
3. Cold boot with biometrics enabled prompts for biometric.
4. Biometric success → app unlocks.
5. Biometric failure → fallback to password.
6. Settings toggle enrolls/unenrolls.
7. Unenroll removes the biometric secret.
8. Enrollment persists across app restarts.

**Verification steps:**

```bash
# iOS Simulator with Face ID enabled
npx cap run ios
# Settings → Enable biometric
# Close app → reopen → verify Face ID prompt

# Android Emulator with fingerprint
npx cap run android
# Same

# macOS
pnpm tauri dev
# Same with Touch ID
```

**Out of scope:**

- Biometric for individual actions (e.g., "confirm wipe with Face ID" — v1.1)
- Multiple biometric users on the same device (one user per app)
- Biometric sync across devices (each device enrolls independently)

**Notes for future readers:**

Biometric unlock is one of the most user-visible security improvements. Users hate typing passwords on mobile. Face ID / fingerprint unlock is fast, secure, and expected.

The key insight: biometric doesn't replace the password cryptographically. It gates access to the password (or to the biometric secret that unlocks the password). The OPAQUE record is still required for full re-authentication.

On iOS, Keychain entries with `kSecAccessControlBiometryCurrentSet` require biometric on every read. This is what enforces the gate — the app doesn't need to call `evaluatePolicy` separately; the Keychain does it.

On Android, `setUserAuthenticationRequired(true)` with `BiometricPrompt` provides similar gating.

On Linux, biometric support is fragmented (fingerprint via libfprint, no Face ID equivalent). `tauri-plugin-biometric` returns `available: false` on Linux. Users without biometric use password.

The biometric secret is what unlocks the MLS keystore on cold boot. Without it, the user must re-enter their password to derive MLS keys. This is why biometric enrollment is valuable — it lets the app fully unlock without password re-entry.

---

### V2-53 Native privacy screen

**Size:** S
**Spec reference:** Client Spec §19.4 (Privacy Screen)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── privacy/
│           ├── capacitor.js             (iOS/Android)
│           └── tauri.js                 (desktop)
├── ios/
│   └── App/
│       └── App/
│           └── PrivacyScreen.swift       (iOS-specific overlay)
├── android/
│   └── app/
│       └── src/main/
│           └── java/
│               └── chat/atoll/client/
│                   └── PrivacyScreenHelper.java
```

**Requirements:**

1. **Purpose** — when the app is backgrounded, the OS shows a snapshot in the app switcher. This snapshot can contain sensitive information (open message, room name, etc.). The privacy screen prevents this by:
   - **iOS:** showing a blur overlay in `applicationWillResignActive`
   - **Android 13+:** `setRecentsScreenshotEnabled(false)` disables the snapshot entirely
   - **Android 12 and below:** blur overlay (fallback)

2. **iOS implementation (Swift):**

   ```swift
   import UIKit

   class PrivacyScreenManager {
       static let shared = PrivacyScreenManager()
       private var blurView: UIVisualEffectView?

       func addBlur() {
           guard let window = UIApplication.shared.windows.first else { return }
           let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
           blur.frame = window.bounds
           blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
           window.addSubview(blur)
           blurView = blur
       }

       func removeBlur() {
           blurView?.removeFromSuperview()
           blurView = nil
       }
   }
   ```

   Hook into `AppDelegate`:
   ```swift
   func applicationWillResignActive(_ application: UIApplication) {
       PrivacyScreenManager.shared.addBlur()
   }

   func applicationDidBecomeActive(_ application: UIApplication) {
       PrivacyScreenManager.shared.removeBlur()
   }
   ```

3. **Android implementation (Java):**

   In `MainActivity.java`:
   ```java
   @Override
   protected void onPause() {
       super.onPause();
       if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
           // Android 13+: disable recents screenshot
           setRecentsScreenshotEnabled(false);
       } else {
           // Fallback: add blur overlay
           PrivacyScreenHelper.addOverlay(this);
       }
   }

   @Override
   protected void onResume() {
       super.onResume();
       if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
           setRecentsScreenshotEnabled(true);
       } else {
           PrivacyScreenHelper.removeOverlay(this);
       }
   }
   ```

4. **Tauri (desktop)** — desktop apps don't have a "recents snapshot" concept. Some apps blur on unfocus. Tauri's window API can hide content on blur:

   ```js
   import { getCurrentWindow } from '@tauri-apps/api/window'

   const window = getCurrentWindow()
   await window.onFocusChanged(({ payload: focused }) => {
     if (!focused) {
       document.documentElement.classList.add('privacy-blur')
     } else {
       document.documentElement.classList.remove('privacy-blur')
     }
   })
   ```

   With CSS:
   ```css
   .privacy-blur {
     filter: blur(20px);
     pointer-events: none;
   }
   ```

5. **Web fallback** — on web, the browser's tab snapshot is less of a concern (tab thumbnails, but no fullscreen recents). Optional blur on `visibilitychange`:
   ```js
   document.addEventListener('visibilitychange', () => {
     if (document.visibilityState === 'hidden') {
       document.documentElement.classList.add('privacy-blur')
     } else {
       document.documentElement.classList.remove('privacy-blur')
     }
   })
   ```

6. **User control** — privacy screen is always on (no toggle). It's a security feature users expect. If they want to disable it, that's a v1.1 feature.

7. **Testing:**
   - iOS: home button → swipe up to see recent apps → verify blurred
   - Android: home button → recent apps → verify snapshot blocked (13+) or blurred (<13)

8. **Native code placement** — the Swift and Java code is added to the existing `AppDelegate.swift` and `MainActivity.java`. This is the only place Phase P touches native code directly (CallKit/ConnectionService are in Phase K).

**Constraints:**

- Do not blur content the user is actively viewing (only on background).
- Do not blur on iOS screenshot intent (only app switcher) — user screenshots are their choice.
- Do not add a toggle in v1 — always on.

**Acceptance criteria:**

1. iOS: app switcher shows blurred content.
2. Android 13+: recent apps shows blank/last-frame (screenshot disabled).
3. Android 12 and below: blurred content.
4. Web: blurred on tab switch (optional, nice-to-have).
5. Desktop: blurred on window unfocus (optional).
6. Does not affect foreground behavior.

**Verification steps:**

```bash
# iOS
npx cap run ios
# Background → double-tap home → verify blur

# Android
npx cap run android
# Background → recent apps → verify blur/no screenshot
```

**Out of scope:**

- Screenshot prevention (users are allowed to screenshot)
- Screen recording prevention
- Content hiding during active use (only on background)

**Notes for future readers:**

The privacy screen is a subtle but important feature. Without it, a user's last-viewed message is visible in the app switcher, which can leak sensitive content if the user's phone is briefly unattended.

The blur overlay on iOS uses `UIBlurEffect` which is GPU-accelerated and looks native. The blur is added in `applicationWillResignActive` (fires before the snapshot is captured) and removed in `applicationDidBecomeActive`.

On Android 13+, `setRecentsScreenshotEnabled(false)` is cleaner than a blur overlay — no visual glitch, the snapshot is simply not taken. On older Android, we fall back to a blur overlay in `onPause`.

The blur is deliberately not on user screenshots. Screenshots are a user choice; the blur is for passive leakage in the app switcher.

Desktop blur is optional. Some users find it annoying (their own window becomes unreadable when they click elsewhere). Include it but consider making it configurable in v1.1.

---

### V2-54-native Native pickers

**Size:** L
**Spec reference:** Client Spec §10 (Attachments — picker source), §19 (Cross-Platform)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── pickers/
│           ├── capacitor.js             (iOS/Android)
│           └── tauri.js                 (macOS/Windows/Linux)
```

**Requirements:**

1. **Interface** — the pickers plugin (from V2-54-native's earlier interface):

   ```js
   {
     pickFile: (opts?) => Promise<File | null>,
     pickPhoto: (opts?) => Promise<File | null>,
     capturePhoto: (opts?) => Promise<File | null>,
     share: (opts) => Promise<void>
   }
   ```

2. **Capacitor implementation:**

   **`pickFile`** — `@capacitor/filesystem` + `@capacitor/dialog`:

   ```js
   import { Filesystem } from '@capacitor/filesystem'
   import { Dialog } from '@capacitor/dialog'

   async function pickFile({ accept } = {}) {
     // Native file picker via Documents plugin or custom
     // Capacitor's Filesystem doesn't have a picker; use @capacitor/document-picker
     const result = await DocumentPicker.pick({
       types: accept ?? ['*/*']
     })
     if (!result.uri) return null
     const { data } = await Filesystem.readFile({ path: result.uri })
     return base64ToFile(data, result.name, result.mimeType)
   }
   ```

   **`pickPhoto`** — `@capacitor/camera`:

   ```js
   import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'

   async function pickPhoto() {
     const photo = await Camera.getPhoto({
       quality: 90,
       allowEditing: false,
       resultType: CameraResultType.Uri,
       source: CameraSource.Photos
     })
     return uriToFile(photo.webPath, photo.format)
   }
   ```

   **`capturePhoto`** — same plugin with `source: CameraSource.Camera`:

   ```js
   async function capturePhoto() {
     const photo = await Camera.getPhoto({
       quality: 90,
       allowEditing: false,
       resultType: CameraResultType.Uri,
       source: CameraSource.Camera
     })
     return uriToFile(photo.webPath, photo.format)
   }
   ```

   **`share`** — `@capacitor/share`:

   ```js
   import { Share } from '@capacitor/share'

   async function share({ title, text, url, files }) {
     await Share.share({
       title,
       text,
       url,
       files
     })
   }
   ```

3. **Tauri implementation:**

   **`pickFile`** — `@tauri-apps/plugin-dialog`:

   ```js
   import { open } from '@tauri-apps/plugin-dialog'
   import { readFile } from '@tauri-apps/plugin-fs'

   async function pickFile({ accept } = {}) {
     const selected = await open({
       multiple: false,
       filters: accept ? [{ name: 'Files', extensions: parseExts(accept) }] : undefined
     })
     if (!selected) return null
     const contents = await readFile(selected)
     return new File([contents], getFileName(selected))
   }
   ```

   **`pickPhoto`** — same as `pickFile` with image filter:

   ```js
   async function pickPhoto() {
     return pickFile({ accept: 'image/*' })
   }
   ```

   **`capturePhoto`** — Tauri doesn't have a camera API. Fall back to `pickPhoto`:

   ```js
   async function capturePhoto() {
     return pickPhoto()
   }
   ```

   **`share`** — Tauri doesn't have a native share API. Use `shell.open` for URLs, or copy to clipboard for text:

   ```js
   import { open } from '@tauri-apps/plugin-shell'
   import { writeText } from '@tauri-apps/plugin-clipboard-manager'

   async function share({ title, text, url }) {
     if (url) {
       await open(url)
     } else if (text) {
       await writeText(text)
       // Show toast "Copied"
     }
   }
   ```

4. **Composer integration** — the attachment picker dropdown (V2-84) shows:
   - "Photo" → `pickPhoto()` (or `capturePhoto()` on mobile)
   - "Video" → `pickFile({ accept: 'video/*' })`
   - "File" → `pickFile()`
   - "Camera" → `capturePhoto()` (mobile only)

   The picked file goes through the standard upload flow (V2-81).

5. **Camera capture flow (mobile):**
   - User taps "Camera"
   - Native camera UI opens (full-screen)
   - User captures photo or cancels
   - Photo returns as a File
   - Composer preview shows the photo
   - Normal transcode + upload

6. **File type restrictions** — accept attributes are respected where the platform allows. iOS and Android native pickers support type filters. Tauri filters via extensions.

7. **Permissions:**
   - Camera capture requires camera permission (already granted for video calls)
   - Photo library requires photo library permission
   - File picker doesn't require special permission (user gesture)

8. **Register in the pickers plugin** — `pickers-plugin.js` (V2-54-native) dispatches to platform implementation.

**Constraints:**

- Do not ask for camera permission for file picking (only camera capture).
- Do not fail silently if the user cancels the picker — return null.
- Do not block the UI while the picker is open — it's an OS-level modal.
- Do not skip file-type validation — reject files above the size limit early.

**Acceptance criteria:**

1. Photo picker opens native photo library on iOS/Android.
2. Camera capture opens native camera on mobile.
3. File picker opens native file browser on all platforms.
4. Share sheet works (native on mobile, clipboard/URL on desktop).
5. Cancellation returns null.
6. Picked files upload successfully.
7. Web fallback uses `<input type="file">`.

**Verification steps:**

```bash
# iOS
npx cap run ios
# Tap + → Photo → assert native picker opens
# Tap + → Camera → assert camera opens

# Android
npx cap run android
# Same

# macOS
pnpm tauri dev
# Tap + → Photo → assert file dialog opens
```

**Out of scope:**

- Screen recording (v1.1)
- Multi-select from camera roll (v1.1)
- Custom file browser UI (use OS native)

**Notes for future readers:**

Native pickers are what make the app feel like a real native app. Users expect the camera icon to open the camera, not a web-based file input.

On iOS, `@capacitor/camera` uses `UIImagePickerController` for photo library and camera. Native UI, native permissions, native experience.

On Android, same plugin uses `Intent.ACTION_PICK` (photo library) and `MediaStore.ACTION_IMAGE_CAPTURE` (camera).

On desktop, Tauri's dialog plugin uses the OS file picker (macOS NSOpenPanel, Windows IFileOpenDialog, Linux GTK FileChooser).

Share on desktop is limited. Tauri doesn't have a universal share API. For URLs, `shell.open` works. For text, clipboard is a reasonable fallback. For files, the user would manually attach.

Camera capture on desktop isn't available (no camera API in Tauri). Falls back to file picker. Documented limitation.

---

## 6. Wave 3 — Auth and security

---

### V2-133 Device linking

**Size:** M
**Spec reference:** Client Spec §16.6 (Device linking)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── auth/
│   │       ├── device-link.js            (flow logic)
│   │       └── device-link-modal.html    (UI)
│   └── components/
│       └── auth/
│           ├── device-link-generate.html
│           └── device-link-claim.html
```

**Requirements:**

1. **Server endpoints** (need coordination — likely not yet implemented):

   - `POST /devices/link` — existing device requests a link code
   - `POST /devices/link/claim` — new device claims with the code

   **`POST /devices/link`** request:
   ```json
   {
     "device_id": "d_abc",
     "expires_in_seconds": 300
   }
   ```
   Response:
   ```json
   {
     "code": "ABCD-EFGH",
     "qr_url": "atoll://link/ABCD-EFGH",
     "expires_at": "2026-01-15T10:05:00Z"
   }
   ```

   **`POST /devices/link/claim`** request:
   ```json
   {
     "code": "ABCD-EFGH",
     "client_id": "c_xyz",
     "key_package": "<base64url>",
     "device_name": "Alice's iPhone"
   }
   ```
   Response:
   ```json
   {
     "session_token": "...",
     "user_id": "...",
     "username_token": "...",
     "device_id": "..."
   }
   ```

   **This task assumes the endpoints exist.** If they don't, file a coordination task; ship the UI with a stub.

2. **Generate link flow (existing device):**
   - User opens Settings → Account → Devices → "Link a device"
   - `POST /devices/link` generates a code and QR
   - Shows the code prominently, plus QR
   - Code expires after 5 minutes
   - User can cancel before expiration

3. **Generate UI** (`device-link-generate.html`):

   ```html
   <template id="device-link-generate">
     <div class="link-generate">
       <h2>{{ title }}</h2>
       <p>{{ subtitle }}</p>
       <div class="qr" ref="qr"></div>
       <div class="code" ref="code">{{ code }}</div>
       <p class="expiry">{{ expiryLabel }}</p>
       <ui-button ref="cancelBtn" label="{{ cancelLabel }}" variant="secondary"></ui-button>
     </div>
   </template>
   ```

   Behavior:
   - QR code generated from `qr_url` (uses `qr-code-styling`)
   - Code shown as 4-4 alphanumeric (e.g., `ABCD-EFGH`)
   - Expiry timer counts down
   - On expiry, shows "Link expired" with regenerate option

4. **Claim flow (new device):**
   - App boots (fresh install or post-logout state)
   - Auth gate shows "Link a device" option below login
   - User taps → shows code entry UI (or QR scan if camera available)
   - On successful claim:
     - Session token is stored
     - MLS key package is uploaded (the new device generates one during claim)
     - User-scoped sync populates data
     - App goes to messenger shell

5. **Claim UI** (`device-link-claim.html`):

   ```html
   <template id="device-link-claim">
     <div class="link-claim">
       <h2>{{ title }}</h2>
       <p>{{ subtitle }}</p>
       <auth-form-field
         name="code"
         label="{{ codeLabel }}"
         placeholder="ABCD-EFGH"
         autocomplete="off"
         required
       ></auth-form-field>
       <ui-button ref="scanBtn" label="{{ scanLabel }}" variant="secondary"></ui-button>
       <ui-button ref="claimBtn" label="{{ claimLabel }}" variant="primary" loading="{{ claiming }}"></ui-button>
     </div>
   </template>
   ```

6. **Claim logic:**

   ```js
   async function claimLink(code, deviceName) {
     // 1. Generate MLS key package
     const keyPackage = await crypto.keyPackages.generate()

     // 2. Generate client_id
     const clientId = await crypto.getClientId()

     // 3. Call server
     const response = await fetch('/api/v1/devices/link/claim', {
       method: 'POST',
       body: JSON.stringify({
         code,
         client_id: clientId,
         key_package: bytesToBase64Url(keyPackage.serialize()),
         device_name: deviceName
       })
     })

     if (!response.ok) {
       if (response.status === 404) throw new Error('Invalid or expired link code')
       throw new Error('Link claim failed')
     }

     const { session_token, user_id, username_token, device_id } = await response.json()

     // 4. Store session
     await secureStorage.set('session_token', session_token)
     await auth.boot()

     // 5. Redirect to app
     window.location.href = '/app.html'
   }
   ```

7. **Device name generation** — the new device needs a display name. Auto-generate from platform:

   ```js
   function getDefaultDeviceName() {
     if (platform.platform === 'ios') return 'iPhone'
     if (platform.platform === 'android') return 'Android Device'
     if (platform.platform === 'macos') return 'Mac'
     if (platform.platform === 'windows') return 'PC'
     return 'Device'
   }
   ```

   The name is encrypted with `device_name_key` before transmission.

8. **QR scanning (mobile)** — if `capturePhoto` or a dedicated QR scanner is available, the claim UI offers "Scan QR" as an alternative to typing.

   Uses `@capacitor-mlkit/barcode-scanning` (adds a dependency) or a custom scanner. For v1, if the dependency is too heavy, skip scanning and require manual code entry.

   **Decision:** skip QR scanning in v1. Manual code entry only.

9. **Session revocation on claim** — claiming a link doesn't revoke existing sessions. The existing device's session remains active. This is intentional — users may want to keep both devices.

10. **Coordination with server team:**
    - Document the required endpoints and payloads
    - If endpoints aren't ready, ship UI with a "This feature requires server support" message
    - Coordinator logs the dependency

11. **i18n keys:**
    - `device_link_title` — "Link a device"
    - `device_link_subtitle` — "Scan this QR code or enter the code on your new device"
    - `device_link_code_label` — "Link code"
    - `device_link_expiry` — "Expires in {time}"
    - `device_link_expired` — "Link expired. Generate a new code."
    - `device_link_regenerate` — "Generate new code"
    - `device_link_cancel` — "Cancel"
    - `device_link_claim_title` — "Link this device"
    - `device_link_claim_subtitle` — "Enter the code shown on your other device"
    - `device_link_claim_button` — "Link"
    - `device_link_claim_error_invalid` — "Invalid or expired code"
    - `device_link_claim_error_network` — "Could not reach the server"

**Constraints:**

- Do not reuse link codes across claims. Each code is single-use.
- Do not store link codes in logs or preferences.
- Do not skip MLS key package upload — the new device needs one to participate in groups.
- Do not require the existing device to be online during claim — the server mediates.

**Acceptance criteria:**

1. Generate link creates a code that can be claimed within 5 minutes.
2. Claim UI accepts the code and completes login.
3. New device has a working session.
4. MLS key package is uploaded for the new device.
5. Device name is encrypted and visible in existing device's device list.
6. Expired codes are rejected.
7. Both devices show each other in device list.
8. Coordination with server team is documented.

**Verification steps:**

```bash
# Two-device test:
# 1. Existing device: Settings → Devices → Link a device
# 2. Get the code
# 3. New device: Auth gate → Link a device → Enter code
# 4. New device logs in and appears in device list

# If server endpoints not ready: verify UI renders, shows message about server support
```

**Out of scope:**

- QR code scanning (v1.1)
- One-click linking (v1.1 if UX demands)
- Linking multiple devices simultaneously (each code is single-use)

**Notes for future readers:**

Device linking is the "onboarding" flow for new devices. Without it, users must re-register on every new device (creating separate accounts). With it, one account spans multiple devices, all sharing MLS state.

The security model: the existing device generates a code, the new device claims it, the server hands over the session token. The existing device can revoke the new device at any time via the device list.

The new device doesn't need the password. The session token is enough for API access. But the MLS keys need to be re-derived (the new device doesn't have the existing device's MLS state). It generates a fresh key package, and other members add it to their groups.

**This means the new device starts with no messages.** The user sees their rooms, but historical messages are encrypted to the existing device, not the new one. Messages sent after the new device joins are decryptable by both.

This is a known limitation of MLS. True message history sharing requires additional protocol (encrypted backups, key export/import). Not in v1.

For the user experience: "Linked device. New messages will be available on both devices. Historical messages may not appear on the new device." Honest disclosure.

The server-side endpoints are the primary dependency. If the server team hasn't implemented `/devices/link`, this task is blocked on coordination. Ship the client UI, mark the feature as "server-dependent", and unblock when the server catches up.

---

### V2-134 Auth edge cases

**Size:** S
**Spec reference:** Client Spec §16.8 (Session expiry), §16.9 (Multi-Device Session Semantics), §21.2 (Auth layer errors)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── auth/
│           └── edge-cases.js            (401 handling, session events)
```

**Requirements:**

1. **401 handling** — every API call goes through a wrapper that catches 401:

   ```js
   async function apiFetch(url, opts = {}) {
     const response = await fetch(url, {
       ...opts,
       headers: {
         ...opts.headers,
         'Authorization': `Bearer ${auth.getSession()?.sessionToken}`
       }
     })

     if (response.status === 401) {
       // Session expired or revoked
       await handleSessionExpired()
       throw new SessionExpiredError()
     }

     return response
   }

   async function handleSessionExpired() {
     await auth.logout({ skipServerCall: true })
     // Preserve current route for post-login return
     const currentRoute = router.getCurrentRoute()
     sessionStorage.setItem('return_route', JSON.stringify(currentRoute))
     window.location.href = '/index.html'
   }
   ```

2. **`session.revoked` event** — the socket delivers this when the current session is revoked (e.g., admin action, another device revoked it):

   ```js
   socket.on('session.revoked', async (event) => {
     await auth.logout({ skipServerCall: true })
     window.location.href = '/index.html'
   })
   ```

   No return route preservation (the session is definitively gone).

3. **`account.disabled` / `account.deleted` events:**

   ```js
   socket.on('account.disabled', async (event) => {
     await auth.logout({ skipServerCall: true })
     await storage.destroy()  // Clear local data (account is gone)
     window.location.href = '/index.html'
   })

   socket.on('account.deleted', async (event) => {
     await auth.logout({ skipServerCall: true })
     await storage.destroy()
     await secureStorage.clear()
     window.location.href = '/index.html'
   })
   ```

4. **Recovery-triggered session revocation** — when another device performs recovery, all other sessions are revoked. Same as `session.revoked` — the local session is cleared, redirect to login.

5. **Multi-device session semantics:**

   - **Log out on device A:** Only A is logged out. B, C unaffected.
   - **Revoke device B from device A:** B receives `session.revoked`, logs out. A, C unaffected.
   - **Delete account from device A:** Server anonymizes account, A clears local data and logs out. B, C receive `account.deleted`, clear local data and log out.
   - **Change password from device A:** Server revokes all other sessions. B, C receive `session.revoked`. A stays logged in with the new password.
   - **Complete recovery on device A:** Server revokes all other sessions. B, C receive `session.revoked`. A stays logged in.

6. **Cold boot with expired token** — session token in secure storage, but server rejects on first API call:

   ```js
   // In app-root.html boot sequence
   client({ auth, signal }) {
     await auth.boot()
     if (!auth.isAuthenticated()) {
       window.location.href = '/index.html'
     }
     // ... continue boot
   }
   ```

   `auth.boot()` already handles the 401 case internally (verifies with `GET /users/me`, clears session on 401).

7. **OPAQUE session expiry** — the OPAQUE session (during login/register) expires after 5 minutes. If the user takes longer, the login fails:

   ```js
   // In login flow
   try {
     await auth.login(username, password)
   } catch (err) {
     if (err.code === 'opaque_session_expired') {
       throw new Error('Login took too long. Try again.')
     }
     throw err
   }
   ```

   The auth plugin already handles this per Server Spec §6.2.

8. **Password change flow** — the auth plugin needs a `changePassword(currentPassword, newPassword)` method:

   ```js
   async function changePassword(currentPassword, newPassword) {
     // 1. Re-authenticate with current password (OPAQUE login)
     // 2. Generate new OPAQUE registration record with new password
     // 3. Submit to server
     // 4. Server revokes other sessions
     // 5. Local session remains valid
   }
   ```

   Server endpoint: `POST /auth/password/change` (assumed; coordinate with server team).

9. **Recovery flow from cold boot** — the auth gate's recovery view (V2-48c) already handles this. No changes needed beyond confirming it works after Phase P's secure storage changes.

10. **Logout from server-side logout** — the auth plugin's `logout()` calls `POST /auth/logout` and clears local state. If the server call fails (network error), proceed with local logout (best effort).

11. **Deep link after 401** — if the user clicked a deep link, was 401'd, and logs back in, redirect to the deep link destination:

    ```js
    async function afterLogin() {
       const returnRoute = sessionStorage.getItem('return_route')
       if (returnRoute) {
         sessionStorage.removeItem('return_route')
         router.navigate(JSON.parse(returnRoute))
       } else {
         router.navigate('chat', {})
       }
     }
     ```

12. **Session lifetime** — the session token is valid for 30 days per `SESSION_EXPIRY_DAYS`. Sliding expiry means active sessions don't expire. Inactive sessions expire after 30 days.

13. **i18n keys:**
    - `auth_session_expired` — "Your session has expired. Please log in again."
    - `auth_session_revoked` — "Your session was revoked. Please log in again."
    - `auth_account_disabled` — "Your account has been disabled."
    - `auth_account_deleted` — "Your account has been deleted."
    - `auth_opaque_expired` — "Login took too long. Please try again."
    - `auth_password_changed` — "Password changed. Other devices have been logged out."

**Constraints:**

- Do not show a confirmation for session expiry. It's automatic.
- Do not attempt to recover a session that the server rejected. Only re-login works.
- Do not clear local data on session expiry (only on account deletion/disable). Session expiry is recoverable.
- Do not skip the return route preservation — it's important UX.

**Acceptance criteria:**

1. Expired session → redirect to login, save return route, restore after login.
2. `session.revoked` → logout, redirect.
3. `account.disabled` → logout, clear data, redirect.
4. `account.deleted` → logout, clear data + secure storage, redirect.
5. Password change → other sessions revoked, current stays.
6. Recovery flow works from cold boot.
7. OPAQUE timeout shows error.
8. Deep link after 401 works.

**Verification steps:**

```bash
pnpm test:batch security --grep "auth edge cases"
# Simulate 401, session.revoked, account.deleted
# Verify correct handling
```

**Out of scope:**

- Automatic session refresh (token refresh is not in v1)
- Biometric-triggered re-auth (handled by V2-51-native)
- Cross-device session inspection (device list shows, can't inspect details)

**Notes for future readers:**

The edge cases are what keep the app coherent when things go wrong. Most of the time the user logs in once and stays logged in. When something breaks (session expires, another device revokes, password changes), the app must degrade gracefully.

The distinction between "session expired" (recoverable, just re-login) and "account disabled" (not recoverable without admin action) matters. Session expiry preserves local data; account disable wipes it. The user sees different messages.

Return route preservation is subtle but valuable. A user who was reading a message in room X, gets 401'd, and logs back in should land in room X, not the default room. Without this, users who hit 401 mid-session lose their context.

Multi-device password change is the most important edge case. When Alice changes her password on her phone, her laptop shouldn't stay logged in with the old password. The server revokes the laptop's session, the laptop receives `session.revoked`, and prompts for re-login. The phone (where the change happened) stays logged in.

This is standard security. Users expect it. Without it, a stolen laptop could still access the account even after the user changed their password.

The OPAQUE timeout is a subtle UX issue. Users who start a login, get distracted, and come back 10 minutes later will find the session expired. The error message ("Login took too long") is clearer than a generic failure.

---

### V2-202-native Emergency wipe triggers

**Size:** S
**Spec reference:** Client Spec §17.2 (Emergency wipe)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── security/
│           ├── wipe-triggers.js         (biometric failure counter, PIN detection)
│           └── wipe-config.js           (read/write trigger settings)
```

**Requirements:**

1. **Trigger configuration** (from Settings — V2-95 already has the UI):

   Stored in `secureStorage` (device-local):
   - `wipe_biometric_failures_enabled`: boolean
   - `wipe_biometric_failures_threshold`: number (default 10)
   - `wipe_pin_enabled`: boolean
   - `wipe_pin`: hashed PIN
   - `wipe_pin_trigger_action`: 'wipe' | 'logout' | 'lock'

2. **Biometric failure counter** — increments on each failed biometric unlock:

   ```js
   // In biometric plugin
   async function verify(reason) {
     const success = await Biometrics.verifyIdentity({ reason, ... })

     if (!success) {
       const threshold = await getBiometricFailureThreshold()
       if (threshold > 0) {
         const currentFailures = (await secureStorage.get('biometric_failures')) ?? '0'
         const newFailures = parseInt(currentFailures) + 1
         await secureStorage.set('biometric_failures', String(newFailures))

         if (newFailures >= threshold) {
           await security.executeWipe()
         }
       }
     } else {
       // Success — reset counter
       await secureStorage.delete('biometric_failures')
     }

     return success
   }
   ```

   **Important:** the counter must persist across app restarts. If a user fails biometric 5 times, kills the app, and reopens, the counter should still be 5. This is why it's in secure storage, not memory.

   **Threshold default:** 10 failures. Configurable in Settings (min 3, max 50). Users who want aggressive wipe set it low (3-5). Users who don't want accidental wipe set it high (20+) or disable.

3. **PIN sequence trigger** — an alternative trigger for users who want an explicit "wipe gesture":

   **Configured in Settings:** User enters a PIN (4-8 digits). When this PIN is entered in the auth gate's login password field (in a specific way), it triggers the wipe instead of attempting login.

   **Detection:**
   ```js
   // In auth plugin's login flow
   async function login(username, password) {
     const wipePin = await secureStorage.get('wipe_pin')
     if (wipePin && await verifyWipePin(password, wipePin)) {
       await security.executeWipe()
       throw new Error('Wipe triggered')
     }
     // ... normal login
   }
   ```

   The wipe PIN is hashed (Argon2id, salt in secure storage). It's checked before attempting OPAQUE login. If the user enters the wipe PIN, the app wipes instead of logging in.

   **Important:** the wipe PIN is NOT the user's password. It's a separate secret. If the user forgets which PIN is which, they might accidentally wipe — this is by design (the wipe PIN is meant to be the "panic" code, so it must be distinct).

4. **Wipe config UI** — Settings → Privacy → Emergency wipe (already exists in V2-95). This task wires the config:

   ```js
   // In settings-privacy.html
   client({ refs, signal, secureStorage }) {
     const enabled = await secureStorage.get('wipe_biometric_failures_enabled')
     state.wipeBiometricEnabled = enabled === 'true'

     refs('wipeBiometricToggle').addEventListener('change', async (e) => {
       await secureStorage.set('wipe_biometric_failures_enabled', String(e.target.checked))
     }, { signal })

     refs('wipeThresholdSelect').addEventListener('change', async (e) => {
       await secureStorage.set('wipe_biometric_failures_threshold', e.target.value)
     }, { signal })
   }
   ```

5. **Confirmation for wipe config** — changing the wipe config requires biometric confirmation:

   ```js
   async function confirmWipeConfigChange() {
     const success = await biometrics.verify('Confirm wipe settings change')
     if (!success) throw new Error('Biometric verification failed')
   }
   ```

   This prevents an attacker who has physical access to change the wipe config to something benign.

6. **Integration with `security.executeWipe()`** — the wipe triggers call `executeWipe()` from V2-202 (Phase O). No changes to the wipe function.

7. **Testing:**
   - Configure biometric wipe threshold to 3
   - Fail biometric 3 times → verify wipe
   - Configure wipe PIN
   - Enter wipe PIN at login → verify wipe
   - Enter wrong PIN → verify no wipe

8. **i18n keys:**
   - `security_wipe_biometric_label` — "Wipe after N biometric failures"
   - `security_wipe_biometric_hint` — "Automatically wipe all local data after this many failed biometric attempts. Use with caution."
   - `security_wipe_threshold_label` — "Failure threshold"
   - `security_wipe_pin_label` — "Wipe PIN"
   - `security_wipe_pin_hint` — "Entering this PIN at the login screen will wipe all local data."
   - `security_wipe_pin_set` — "Set PIN"
   - `security_wipe_pin_replace` — "Change PIN"
   - `security_wipe_config_biometric` — "Verify to change wipe settings"

**Constraints:**

- Do not wipe on the first biometric failure — only after threshold.
- Do not leak the wipe PIN through logs or errors.
- Do not allow changing wipe config without biometric confirmation.
- Do not use a shared secret for both password and wipe PIN.
- Do not require network for the wipe.

**Acceptance criteria:**

1. Biometric failures accumulate and persist across restarts.
2. Reaching threshold triggers wipe.
3. Successful biometric resets the counter.
4. Wipe PIN configured, entered at login triggers wipe.
5. Wipe config changes require biometric confirmation.
6. Config persists across restarts.
7. Wipe PIN hash is not recoverable.

**Verification steps:**

```bash
# iOS
npx cap run ios
# Settings → Enable biometric wipe with threshold 3
# Fail biometric 3 times → verify wipe triggers

# Android
npx cap run android
# Same
```

**Out of scope:**

- Time-based wipe (if app not opened for N days — v1.1)
- Geographic wipe (if device leaves a region — v1.1)
- Remote wipe (initiated by another device — not in spec)

**Notes for future readers:**

Emergency wipe triggers are the "panic button" for compromised devices. The biometric failure count protects against a thief who's trying to guess biometrics. The wipe PIN is a manual trigger for a user who wants to wipe immediately.

The biometric failure count persists across app restarts because a thief who's trying to brute-force biometric will kill the app to reset the counter. If the counter is in-memory, they can reset it by killing the app. If it's in secure storage, it survives the kill.

The threshold default of 10 is a compromise. iOS locks Face ID after 5 failed attempts and requires the passcode — so 10 biometric failures is really "two rounds of Face ID lockouts". Aggressive but not paranoid.

The wipe PIN is separate from the password to prevent accidental wipes. A user who's stressed and types the wrong password shouldn't accidentally wipe their account. The wipe PIN is a specific sequence the user set up deliberately.

The biometric confirmation for config changes prevents a thief from disabling the wipe config. If a thief steals the device and somehow unlocks it (found the password written down, etc.), they can't easily turn off the wipe triggers.

**Design lesson:** destructive triggers must be:
- **Hard to trigger accidentally** (wipe PIN is distinct from password)
- **Hard to disable** (biometric confirmation for config)
- **Easy to trigger when needed** (biometric failure threshold reaches automatically)
- **Persistent** (survives app restarts)

The design balances all four.

---

## 7. Wave 4 — Polish

---

### V2-137 Empty state components

**Size:** M
**Spec reference:** Client Spec §20 (Empty states)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── composed/
│           └── empty-message.html       (the primary empty state component)
│           └── empty-states/
│               ├── room-list-empty.html
│               ├── no-results.html
│               ├── error-state.html
│               ├── chat-thread-empty.html
│               ├── media-empty.html
│               ├── documents-empty.html
│               ├── links-empty.html
│               ├── sessions-empty.html
│               ├── calls-empty.html
│               ├── blocked-users-empty.html
│               └── downloaded-modes-empty.html
```

**Requirements:**

1. **`<empty-message>`** — the primary empty state primitive:

   ```html
   <template id="empty-message">
     <div class="empty-state" role="region">
       <div class="empty-icon" hidden="{{ noIcon }}">
         <ui-icon name="{{ iconName }}" size="xl" color="muted"></ui-icon>
       </div>
       <h2 class="empty-title" hidden="{{ noTitle }}">{{ title }}</h2>
       <p class="empty-body" hidden="{{ noBody }}">{{ body }}</p>
       <div class="empty-action" hidden="{{ noAction }}">
         <ui-button ref="actionBtn" label="{{ actionLabel }}" variant="primary"></ui-button>
       </div>
     </div>
   </template>
   ```

   Attributes:
   - `icon` — icon name from the registry
   - `title` — short headline
   - `body` — optional longer text
   - `action-label` — button text (if action exists)
   - `variant` — `empty` | `no-results` | `error`

   Behavior:
   - Renders all 15+ spec variants using this component with different attributes
   - Action button fires `action` event (contextually handled by parent)
   - `variant: no-results` uses a slightly different style (search/magnifier icon)
   - `variant: error` uses a warning icon and red accent

2. **Specific variants** — the spec lists 15+ empty states. Each is `<empty-message>` with specific attributes:

   | Surface | Icon | Title | Body | Action |
   |---|---|---|---|---|
   | Room list (new) | chat-round | "No chats yet" | "Create a room or join with an invite link." | "Create room" |
   | Room list (search) | magnifier | "No results for '{query}'" | — | — |
   | Room list (error) | warning | "Couldn't load your chats" | — | "Try again" |
   | Chat thread (new) | chat-round | "This is the beginning of the room." | — | — |
   | Chat thread (MLS pending) | lock | "Setting up encryption…" | — | — |
   | Media | gallery | "No media yet" | "Photos and videos shared in your chats will appear here." | — |
   | Documents | document | "No documents yet" | — | — |
   | Links | link | "No links yet" | — | — |
   | Curation (filtered) | filter | "No {type} match your filters" | — | — |
   | Session list | headphones | "No sessions yet" | "Create one to start a real-time space." | "Create session" |
   | Session list (filtered) | filter | "No sessions match your filters" | — | — |
   | Calls | phone | "No calls yet" | — | — |
   | Blocked users | shield | "No blocked users" | — | — |
   | Downloaded modes | download | "No modes downloaded" | — | — |
   | In-thread search | magnifier | "Nothing to search yet" | — | — |

   Each is a use of `<empty-message>` with specific attributes. Only 2-3 custom components are needed:
   - `<room-list-empty>` — has the "Create room" action wired
   - `<chat-thread-empty>` — the "beginning of room" state
   - `<error-state>` — retry action

   Others use `<empty-message>` directly.

3. **Room list empty** (`room-list-empty.html`):

   ```html
   <template id="room-list-empty">
     <empty-message
       icon="chat-round"
       title="{{ title }}"
       body="{{ body }}"
       action-label="{{ actionLabel }}"
     ></empty-message>
   </template>
   ```

   In `client()`: wires the action button to open the create room modal (from V2-47a).

4. **Chat thread empty** (`chat-thread-empty.html`):

   ```html
   <template id="chat-thread-empty">
     <empty-message
       icon="chat-round"
       title="{{ title }}"
     ></empty-message>
   </template>
   ```

   Just informational, no action.

5. **Error state** (`error-state.html`):

   ```html
   <template id="error-state">
     <empty-message
       icon="warning"
       title="{{ title }}"
       body="{{ body }}"
       action-label="{{ retryLabel }}"
       variant="error"
     ></empty-message>
   </template>
   ```

   In `client()`: wires the retry button to a provided retry callback.

6. **Integration with lists** — every `lists.bind` call passes an `emptyState` factory that returns the appropriate empty component:

   ```js
   lists.bind({
     container,
     emptyState: () => {
       const el = document.createElement('room-list-empty')
       return el
     },
     // ...
   })
   ```

   The list plugin shows the empty state when the store is empty. When data arrives, the empty state hides.

7. **Shared-rooms section** — per spec §20, the shared-rooms section is hidden when empty. This is handled at the section level, not by an empty state.

8. **Loading states** — for each empty state, there's a loading state that shows while data is being fetched. Uses `<ui-skeleton>` or `<ui-spinner>`. These exist from Phase D.

   Empty vs loading distinction:
   - Loading: brief, shown during initial data fetch
   - Empty: persistent, shown when there's no data
   - Never show both simultaneously — loading replaces empty

9. **i18n keys:** ~20 keys covering the empty state text.

**Constraints:**

- Do not show empty states while loading. Use loading state.
- Do not show empty states for non-empty data.
- Do not include actions that duplicate obvious UI (e.g., "create room" button when there's already a + button).
- Do not use emojis as icons (use the Solar icon registry).

**Acceptance criteria:**

1. `<empty-message>` renders correctly with all variants.
2. Every surface has the correct empty state.
3. Empty states hide when data arrives.
4. Loading states show during fetch.
5. Actions work (create room, retry, etc.).
6. Passes `@axe-core/playwright`.
7. Screenshots of all empty state variants in both themes.

**Verification steps:**

```bash
pnpm test:batch foundation --grep "empty states"
# Screenshot each empty state variant
# Test interactions (create room from empty, retry from error)
```

**Out of scope:**

- Custom illustrations (icon + text is sufficient)
- Animated empty states (reduced motion complexity)
- Contextual empty states beyond the spec list

**Notes for future readers:**

Empty states are the "first impression" of every new surface. A well-designed empty state (icon + clear title + helpful action) makes the app feel polished. A poorly-designed one (blank screen) makes the app feel broken.

The 15+ variants from the spec are not 15 separate components — they're 15 uses of one `<empty-message>` component with different attributes. This keeps the codebase small.

The action button is important. An empty room list with just "No chats yet" is dead-end. With "Create room" as an action, the user has a path forward.

Loading vs empty is a subtle distinction. During the initial fetch, showing "No chats yet" for 200ms then showing the chat list is jarring. Showing a loading skeleton during fetch is smoother.

The shared-rooms section hiding when empty is a spec requirement. This avoids empty UI clutter — if you have no shared rooms, that section doesn't exist in the UI.

---

### V2-138 Accessibility track

**Size:** M
**Spec reference:** Client Spec §3 (Accessibility as a first-class mode), §19 (Accessibility — WCAG 2.1 AA)

**Deliverables:**

No new components. This is an audit-and-fix task across the entire app.

**Requirements:**

1. **`@axe-core/playwright` in every test batch** — every Playwright test file should run `@axe-core/playwright` on each rendered surface:

   ```js
   import { test, expect } from '@playwright/test'
   import AxeBuilder from '@axe-core/playwright'

   test('chat thread', async ({ page }) => {
     await page.goto('/app.html?rail=chat&detail=chat&id=r_test')
     await page.waitForSelector('message-thread')

     const results = await new AxeBuilder({ page }).analyze()
     expect(results.violations).toEqual([])
   })
   ```

   This is already partially in place from Phase D (smoke test). This task ensures every test batch includes an axe audit.

2. **Focus management audit** — verify:
   - Tab order is logical in every surface
   - Focus traps work in modals (from V2-11's `focus: trap`)
   - Focus returns to trigger after modal close
   - Focus is visible (no `outline: none` without replacement)
   - Skip links (or equivalent) to main content
   - Screen reader announcements for dynamic content (via `aria-live`)

3. **Keyboard navigation** — verify:
   - Every interactive element is reachable via Tab
   - Enter/Space activate buttons and links
   - Arrow keys navigate within composite widgets (dropdowns, tabs, menus)
   - Escape closes modals and popovers
   - No keyboard traps (except intentional ones in modals)

4. **Screen reader announcements** — verify:
   - Loading states announce "Loading"
   - Empty states announce their content
   - New messages announce via `aria-live` (polite)
   - Errors announce via `aria-live` (assertive)
   - Toast notifications announce
   - Form errors linked to fields via `aria-describedby`

5. **Reduced motion** — verify:
   - `prefers-reduced-motion: reduce` disables all non-essential animations
   - Transitions still provide sufficient feedback (instant state changes)
   - Floating motion skipped (from V2-11's controller)

6. **Color contrast** — verify:
   - Text meets WCAG AA (4.5:1 for normal, 3:1 for large)
   - UI elements meet WCAG AA (3:1)
   - Focus indicators meet contrast requirements
   - Both light and dark themes pass

7. **Form labels** — verify:
   - Every input has an associated label
   - Labels are announced by screen readers
   - Required fields are marked (`aria-required`)
   - Error messages are associated

8. **Touch targets** — verify:
   - All interactive elements are ≥ 44×44 CSS pixels on mobile
   - Spacing between touch targets is adequate (≥ 8px)

9. **Zoom and reflow** — verify:
   - At 200% zoom, content is readable
   - At 320px viewport width, content doesn't horizontal scroll
   - Landscape orientation works

10. **Audit process:**
    - Run axe on every surface (via the test batch updates)
    - Manual keyboard testing on desktop
    - Manual screen reader testing (VoiceOver on iOS, TalkBack on Android, NVDA on Windows)
    - Fix issues found
    - Re-run audits

11. **Documentation** — the accessibility checklist becomes part of the extension authoring guide (V2-43) and component authoring guide (Phase F's docs). Extension authors know the rules.

12. **Fix list** — this task doesn't invent new features. It fixes:
    - Missing `aria-label` on icon-only buttons
    - Unassociated form labels
    - Non-focusable interactive elements (should be buttons, not divs)
    - Missing `role` on custom widgets
    - Missing `aria-live` on dynamic content
    - Contrast failures
    - Focus indicators removed without replacement
    - Missing keyboard handlers

**Constraints:**

- Do not add accessibility in a "retrofit" mindset. If a component is fundamentally inaccessible (unfocusable, wrong semantics), refactor it.
- Do not silence axe warnings without fixing the underlying issue.
- Do not add `aria-hidden` to focusable elements.
- Do not use `aria-label` when visible text is more appropriate.

**Acceptance criteria:**

1. Every Playwright test batch runs axe and passes.
2. Keyboard navigation works on every surface.
3. Screen reader announces correctly on iOS (VoiceOver), Android (TalkBack), Windows (NVDA).
4. Focus is always visible and logical.
5. Reduced motion is respected everywhere.
6. Contrast passes in both light and dark themes.
7. Touch targets are ≥ 44×44 on mobile.
8. Zoom to 200% is usable.
9. No horizontal scroll at 320px width.
10. Documentation includes accessibility checklist.

**Verification steps:**

```bash
# Automated
pnpm test:batch accessibility
# Runs axe on every surface

# Manual
# iOS: Enable VoiceOver, navigate through app
# Android: Enable TalkBack
# Windows: Enable NVDA
# Desktop: Tab through every surface
```

**Out of scope:**

- WCAG AAA compliance (AA is the target)
- Custom accessibility features beyond the spec
- Screen reader testing for every language (English only in v1)

**Notes for future readers:**

Accessibility is a "first-class mode" per the spec (§3). This isn't an afterthought — it's a design principle. The audit-and-fix task makes it real.

The most common issues in a web app:
1. Icon buttons without `aria-label`
2. Custom widgets without proper roles (dropdowns, tabs)
3. Focus indicators removed for "clean" design
4. `aria-live` missing on dynamic content
5. Form fields without labels
6. Modal focus traps broken or missing
7. Contrast failing in dark mode

Each is fixable with small changes. The task is systematic — go through every component, run axe, fix what fails, re-run.

**The "attitudes" that break accessibility:**
- "Users can figure it out" — no, screen reader users can't see anything
- "We'll add aria later" — later never comes
- "The mockup doesn't show focus rings" — mockups are aspirational, focus rings are required
- "It's just a prototype" — prototypes ship

The audit enforces the attitude that accessibility is not optional. Every commit runs axe. Every PR is checked for regressions. Extensions inherit the same standard via the authoring guide.

Manual testing is essential for some things (keyboard navigation, screen reader announcements) that automated tools can't check. The task includes manual test runs on iOS, Android, and Windows.

The reduced-motion check is often forgotten. Animations that seem tasteful to most users cause discomfort for users with vestibular disorders. Respecting `prefers-reduced-motion` is a genuine accessibility need, not a nice-to-have.

---

## 8. Phase acceptance criteria

The phase is complete when:

1. All 12 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase P section documenting:
   - Native backend paths (Capacitor SQLite, Tauri SQL, Keychain, Keyring)
   - Biometric enrollment flow and secret storage
   - Deep link handling per platform
   - Lifecycle events per platform
   - Native picker availability per platform
   - Privacy screen behavior per platform
   - Device linking coordination status
   - Emergency wipe triggers and thresholds
   - Accessibility audit results
3. Feature checklist:
   - Native storage (V2-02c) ✅
   - Native secure storage (V2-02b-native) ✅
   - Native deep linking (V2-02d-native) ✅
   - Native lifecycle (V2-02e-native) ✅
   - Native biometrics (V2-51-native) ✅
   - Native pickers (V2-54-native) ✅
   - Native privacy screen (V2-53) ✅
   - Device linking (V2-133) ✅ (or coordinated with server)
   - Auth edge cases (V2-134) ✅
   - Emergency wipe triggers (V2-202-native) ✅
   - Empty state components (V2-137) ✅
   - Accessibility (V2-138) ✅
4. End-to-end tests pass:
   - Cold boot with biometric unlock works
   - Native SQLite performance is measurably better than WASM
   - Deep links open the right room
   - Native pickers open the OS UI
   - Privacy screen blurs on background
   - Emergency wipe triggers on biometric failure threshold
   - Device linking (if server endpoints exist)
   - Every surface passes axe
5. All Playwright tests pass across viewports.
6. Native tests pass on iOS Simulator and Android Emulator.
7. Physical device tests pass on iOS and Android (biometrics, privacy screen, camera).
8. `pnpm --filter @atoll/app build` succeeds for all six platforms.
9. `@axe-core/playwright` passes on all UI.
10. No regressions to earlier phases.
11. Manual accessibility testing passes on iOS (VoiceOver) and Android (TalkBack).
12. Documentation updated with native-specific considerations.

---

## 9. What this unlocks

- **The app is native-first on every platform.** iOS, Android, macOS, Windows, Linux all have native SQLite, native secure storage, biometric unlock, and native pickers.
- **Security is defense-in-depth.** Hardware-backed key storage (Keychain, Keystore, Keyring) on every platform. Biometric gating. Emergency wipe with native triggers.
- **Accessibility is verified.** Every surface passes axe. Screen reader users can use the app.
- **Phase Q (Build pipelines)** can proceed. The app is ready to build, sign, and ship to all platforms.
- **v1.1 features** — advanced biometric integrations, extended native capabilities (custom Quick Actions, share extensions), richer empty states — all build on this foundation.

**The app is now functionally complete for v1.** Every feature from the spec works on every platform. The only remaining task is building and shipping.

---

## 10. Deferred from this phase

- **QR code scanning for device linking** — v1.1
- **Biometric for individual actions** (e.g., confirm wipe with Face ID) — v1.1
- **Camera-based QR scanning for safety numbers** — v1.1
- **Custom Quick Actions on iOS** — v1.1
- **iOS/Android share extensions** — v1.1
- **Background sync while app is killed** — v1.1
- **Custom empty state illustrations** — v1.1
- **Time-based emergency wipe trigger** — v1.1
- **Accessibility beyond WCAG AA** — AAA is not a v1 target
- **VoiceOver/TalkBack-specific optimizations beyond axe-passing** — v1.1
- **Server-side device link endpoints** — server team; client ships with UI ready
- **Memory warning handling** — v1.1 if Capacitor plugin supports it
- **Dynamic type support (iOS Dynamic Type, Android font scaling)** — v1.1
- **High contrast mode** — v1.1

---

**End of Phase P.**

---

## Ready for Phase Q?

Say "yes" and I'll write `17-phase-q-build-pipelines.md`. This is the final production phase before v1 ships: iOS build pipeline (Xcode → TestFlight → App Store), Android build pipeline (Gradle → Play Console), Tauri build pipelines (macOS notarized, Windows signed, Linux AppImage/deb), web deployment (CDN with CSP headers), and CI/CD orchestration across all four. Roughly 6 tasks. When Phase Q is done, every artifact the app needs to ship is produced automatically.

## User

Yes

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-51-native, V2-54-native.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- V2-51-native and V2-54-native are implemented as platform bridges in `src/lib/native-bridges.js`,
  with Capacitor plugin dispatch, Tauri `invoke()` fallback, and web defaults.
- Biometrics prefers native `available`/`enrol`/`verify`/`wipePIN` calls; pickers prefer native
  `file`/`image`/`camera`/`contact` calls and return blobs, never paths.
- Tests assert Capacitor precedence, Tauri command naming (`plugin:<name>|<method>`), and web fallback.
- Native binaries, signing and CI runners remain blocked by V2-V-16; Phase Q handles workflows.
