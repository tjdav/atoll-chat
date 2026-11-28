# Phase G — Wrapper Projects

**File:** `spec/phases/07-phase-g-wrapper-projects.md`
**Tasks:** 2
**Purpose:** Create the native wrapper projects that host the web app: Capacitor for iOS + Android, Tauri for macOS + Windows + Linux. Wire up icons, launch screens, URL schemes, permissions, and the native plugin dependency graph that Phase P will build on.
**Dependencies:** Phase F merged. `packages/app` builds a usable chat app (`dist/`), and Phase D's wrapper stubs (`capacitor.config.ts`, `tauri.conf.json`) are in place.

---

## 1. Phase outcome

When Phase G is done:

- `ios/` and `android/` directories exist, generated from `capacitor.config.ts`. Each builds a real app that loads the `dist/` bundle.
- `src-tauri/` exists, generated from `tauri.conf.json`. It builds a macOS `.app`, a Windows `.exe`/`.msi`, and a Linux `.AppImage`/`.deb`.
- All five native targets install and launch on their respective test devices (iOS Simulator, Android Emulator, macOS host, Windows VM, Linux host).
- Each target displays the app's boot sequence: auth gate → login → messenger shell.
- All native plugin packages are installed (not wired to native implementations yet — that's Phase P).
- URL schemes (`atoll://`) are registered. Universal Links and App Links are configured (files deployed). Push entitlements are enabled. Camera, microphone, and photo library usage descriptions are set.
- Phase D's native smoke tests (V2-00e) now pass against real built apps instead of stubs.
- The build pipelines from Phase Q will have real project structures to work with.

This is the last phase before native implementations begin. Nothing here writes a single line of native (Swift/Kotlin/Rust) code — it's all configuration and scaffolding. Phase K, M, and P are where the native implementations of CallKit, push, biometrics, and lifecycle land.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — cross-platform webview parity report confirms which capabilities are guaranteed across WKWebView (iOS/macOS), WebView2 (Windows), WebKitGTK (Linux), and Android WebView.
- **V2-V-16** — native test infrastructure report confirms the CI runners, Appium configurations, and `tauri-driver` setup.

From Phase B (V2-00b, V2-00e):

- `capacitor.config.ts` and `tauri.conf.json` stubs exist, pointed at `dist/`.
- Native smoke tests exist, pointed at paths that will exist after this phase.
- CI runners for iOS, Android, macOS, Windows, and Linux are provisioned.

From Phase D:

- The app builds a `dist/` bundle that renders the auth gate.
- Deep-link plugin (`V2-02d`) is present, awaiting native listener registration (Phase P).

From external:

- **Apple Developer Program** membership active. Signing certificates provisioned (App ID created, provisioning profile ready, APNs key generated).
- **Google Play Console** developer account active. Signing keystore created. FCM project created.
- **Windows codesigning certificate** status: if not yet acquired (1–2 week lead time), this phase proceeds but Windows distribution is blocked until V2-59's pipeline. Local Windows dev builds work without signing.
- **Tauri prerequisites** installed on dev machines and CI: Rust toolchain (via `rustup`), platform-specific toolchains (Xcode CLI tools for macOS, Visual Studio Build Tools + WebView2 SDK for Windows, WebKitGTK dev + patchelf for Linux).

---

## 3. Wave structure

**Wave 1** — Parallel scaffolding:

- V2-55 Capacitor project (iOS + Android)
- V2-56 Tauri project (macOS + Windows + Linux)

**Wave 2** — Verification and integration:

- First real build for all five platforms
- Phase D's native smoke tests run against real apps
- Documentation update

---

## 4. V2-55 Capacitor project

**Size:** L
**Spec reference:** Client Spec §19.1 (Capacitor), Continuation Guide §7.1–§7.5 (tooling facts), §19.4–§19.5 (privacy screen, deep linking)

**Deliverables:**

```
packages/app/
├── ios/
│   ├── App/
│   │   ├── App.xcodeproj/
│   │   ├── App/
│   │   │   ├── AppDelegate.swift
│   │   │   ├── Info.plist                    (with permissions, URL schemes, entitlements refs)
│   │   │   ├── App.entitlements              (push, associated domains, aps-environment)
│   │   │   ├── Assets.xcassets/
│   │   │   │   ├── AppIcon.appiconset/       (1024×1024 + all sizes)
│   │   │   │   └── LaunchImage.imageset/
│   │   │   └── public/                       (synced from dist/ by `npx cap sync`)
│   │   └── Podfile                           (Capacitor + native plugins)
│   ├── App.xcworkspace/
│   └── capacitor-cordova-ios-plugins/
├── android/
│   ├── app/
│   │   ├── src/main/
│   │   │   ├── AndroidManifest.xml           (permissions, intent filters, activity)
│   │   │   ├── assets/public/                (synced from dist/)
│   │   │   └── res/                          (icons, launch screens, mipmaps)
│   │   ├── build.gradle                      (applicationId, signing configs)
│   │   └── capacitor.build.gradle
│   ├── build.gradle
│   ├── gradle.properties
│   └── variables.gradle
├── capacitor.config.ts                       (updated: appId, plugins, server config)
├── .well-known/
│   ├── apple-app-site-association            (Universal Links file)
│   └── assetlinks.json                       (App Links file)
└── assets/
    ├── icon-only.png                         (1024×1024 source; fed to `capacitor-assets` or `cordova-res`)
    ├── icon-foreground.png                   (Android adaptive icon)
    ├── icon-background.png
    └── splash.png                            (2732×2732 source)
```

**Requirements:**

1. **Run `npx cap add ios` and `npx cap add android`** from `packages/app`. This generates the native project scaffolds from `capacitor.config.ts`.

2. **Update `capacitor.config.ts`** with the full configuration for Phase G:

   ```ts
   import type { CapacitorConfig } from '@capacitor/cli'

   const config: CapacitorConfig = {
     appId: 'chat.atoll.client',
     appName: 'Atoll Chat',
     webDir: 'dist',
     bundledWebRuntime: false,
     server: {
       androidScheme: 'https',
       iosScheme: 'atoll',
       hostname: 'app.atoll.local'
     },
     plugins: {
       SplashScreen: {
         launchShowDuration: 1500,
         backgroundColor: '#0f1419',
         androidScaleType: 'CENTER_CROP',
         showSpinner: false
       },
       PushNotifications: {
         presentationOptions: ['badge', 'sound', 'alert']
       },
       App: {
         enableURLScheme: true
       }
     },
     ios: {
       contentInset: 'always',
       limitsNavigationsToAppBoundDomains: true,
       scheme: 'Atoll Chat'
     },
     android: {
       allowMixedContent: false,
       captureInput: true,
       webContentsDebuggingEnabled: false
     }
   }

   export default config
   ```

3. **Install native plugin dependencies** in `packages/app`:

   ```
   @capacitor/core
   @capacitor/app
   @capacitor/camera
   @capacitor/filesystem
   @capacitor/share
   @capacitor/preferences
   @capacitor/push-notifications
   @capacitor/biometrics
   @capacitor-community/sqlite
   @capacitor/splash-screen
   @capacitor/status-bar
   @capacitor/keyboard
   ```

   These are installed now but not wired to application code. Phase P wires them to the platform plugin's implementations (V2-02c, V2-02b-native, V2-50b, V2-50c, V2-51-native, V2-54).

   Note: `@capacitor/status-bar` is needed for status bar color/style control on both iOS and Android. `@capacitor/keyboard` is needed for virtual keyboard detection on Android (the `keyboardWillShow` events are more reliable than `visualViewport` on Android).

4. **Generate icons and launch screens.** Use `@capacitor/assets` (modern replacement for `cordova-res`):

   ```
   npx capacitor-assets generate --iconBackgroundColor '#0f1419' --splashBackgroundColor '#0f1419'
   ```

   This reads `assets/icon-only.png` and `assets/splash.png` (both provided as 1024×1024 and 2732×2732 base sources) and generates all required sizes for iOS and Android.

   **Icon source:** The Atoll logo (coral/teal mark on dark background). Provided by the design team as SVG, converted to 1024×1024 PNG with no transparency (iOS requires opaque icons).

   **Splash source:** The logo centered on `#0f1419` background, 2732×2732 for landscape/portrait compatibility.

5. **iOS configuration — `ios/App/App/Info.plist`.**

   Required keys to add:
   - `NSCameraUsageDescription` = "Atoll Chat needs camera access for video calls and taking photos to share."
   - `NSMicrophoneUsageDescription` = "Atoll Chat needs microphone access for voice messages and calls."
   - `NSPhotoLibraryUsageDescription` = "Atoll Chat needs photo library access to share images."
   - `NSPhotoLibraryAddUsageDescription` = "Atoll Chat needs photo library access to save images you receive."
   - `NSFaceIDUsageDescription` = "Atoll Chat uses Face ID to securely unlock your account."
   - `UIBackgroundModes` = `["audio", "voip", "remote-notification"]`
   - `UIViewControllerBasedStatusBarAppearance` = `false`
   - `CFBundleURLTypes` = an array with one entry registering the `atoll` scheme:
     ```xml
     <key>CFBundleURLTypes</key>
     <array>
       <dict>
         <key>CFBundleURLName</key>
         <string>chat.atoll.client</string>
         <key>CFBundleURLSchemes</key>
         <array>
           <string>atoll</string>
         </array>
       </dict>
     </array>
     ```

6. **iOS entitlements — `ios/App/App/App.entitlements`:**

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>aps-environment</key>
     <string>development</string>
     <key>com.apple.developer.associated-domains</key>
     <array>
       <string>applinks:chat.atoll.example</string>
     </array>
     <key>com.apple.developer.push-to-talk</key>
     <true/>
     <key>com.apple.developer.voip</key>
     <true/>
     <key>keychain-access-groups</key>
     <array>
       <string>$(AppIdentifierPrefix)chat.atoll.client</string>
     </array>
   </dict>
   </plist>
   ```

   Set `aps-environment` to `production` when doing a release build. The development value is correct for TestFlight/dev provisioning.

7. **Android configuration — `android/app/src/main/AndroidManifest.xml`.**

   Required changes:
   - Permissions:
     ```xml
     <uses-permission android:name="android.permission.INTERNET" />
     <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
     <uses-permission android:name="android.permission.CAMERA" />
     <uses-permission android:name="android.permission.RECORD_AUDIO" />
     <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
     <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
     <uses-permission android:name="android.permission.VIBRATE" />
     <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
     <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
     <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
     <uses-permission android:name="android.permission.FOREGROUND_SERVICE_PHONE_CALL" />
     ```
   - Inside `<activity android:name=".MainActivity">`, add intent filters for the custom scheme and App Links:
     ```xml
     <intent-filter>
       <action android:name="android.intent.action.VIEW" />
       <category android:name="android.intent.category.DEFAULT" />
       <category android:name="android.intent.category.BROWSABLE" />
       <data android:scheme="atoll" />
     </intent-filter>
     <intent-filter android:autoVerify="true">
       <action android:name="android.intent.action.VIEW" />
       <category android:name="android.intent.category.DEFAULT" />
       <category android:name="android.intent.category.BROWSABLE" />
       <data android:scheme="https" android:host="chat.atoll.example" />
     </intent-filter>
     ```

8. **Android `applicationId`** — in `android/app/build.gradle`:
   ```gradle
   defaultConfig {
     applicationId "chat.atoll.client"
     minSdkVersion 24
     targetSdkVersion 34
     versionCode 1
     versionName "2.0.0"
   }
   ```

   `minSdkVersion 24` (Android 7.0) is the minimum for reliable WKWebView-equivalent features, SQLite, and push. Below 24 lacks several APIs the app needs.

9. **Signing configuration stub** — in `android/app/build.gradle`, add:
   ```gradle
   signingConfigs {
     release {
       storeFile file(System.getenv("ANDROID_KEYSTORE_PATH") ?: "keystore/release.keystore")
       storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
       keyAlias System.getenv("ANDROID_KEY_ALIAS")
       keyPassword System.getenv("ANDROID_KEY_PASSWORD")
     }
   }
   buildTypes {
     release {
       signingConfig signingConfigs.release
       minifyEnabled false
     }
     debug {
       // Debug uses default Android debug keystore
     }
   }
   ```

   The actual keystore is not committed. It's provisioned in CI via env vars in V2-58.

10. **Universal Links file — `packages/app/.well-known/apple-app-site-association`:**

    ```json
    {
      "applinks": {
        "apps": [],
        "details": [
          {
            "appID": "TEAMID.chat.atoll.client",
            "paths": ["/app*", "/invite/*", "/reset/*"]
          }
        ]
      }
    }
    ```

    Replaces `TEAMID` with the actual Apple Team ID. Served from `https://chat.atoll.example/.well-known/apple-app-site-association` (deployed by V2-60 web deploy pipeline).

11. **App Links file — `packages/app/.well-known/assetlinks.json`:**

    ```json
    [
      {
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {
          "namespace": "android_app",
          "package_name": "chat.atoll.client",
          "sha256_cert_fingerprints": ["SHA256_FROM_KEYSTORE"]
        }
      }
    ]
    ```

    The fingerprint comes from the release keystore. For Phase G with debug keystore, add a second entry with the debug fingerprint. V2-58 updates this for release.

12. **Sync web app into native projects.** Run `npx cap sync` after every `pnpm build`. Add this to the build script in `packages/app/package.json`:
    ```json
    "build": "coralite build && npx cap sync"
    ```

13. **Verify builds:**
    - iOS: `npx cap open ios` opens Xcode. Build for iOS Simulator. Confirm the app launches and shows the auth gate.
    - Android: `npx cap open android` opens Android Studio. Build debug APK. Confirm the app installs and shows the auth gate.

14. **iOS Info.plist for Keyboard:**
    - Set `UIViewControllerBasedStatusBarAppearance` to `false` (needed for Capacitor StatusBar plugin control).
    - Set `UIStatusBarStyle` to `UIStatusBarStyleDefault` (dark icons on light background).

15. **Update `docs/native-testing.md`** with:
    - Where the built iOS `.app` lands (`ios/App/build/Release-iphonesimulator/Atoll Chat.app`)
    - Where the built Android APK lands (`android/app/build/outputs/apk/debug/app-debug.apk`)
    - Any config caveats for the test harness

**Constraints:**

- Do not add native code (Swift, Kotlin, Java). Only configuration files.
- Do not modify `AppDelegate.swift` or `MainActivity.java` beyond what Capacitor generates. Phase P adds the CallKit, push, and lifecycle integration.
- Do not wire native plugins into the app code. Phase P does the wiring; this phase installs the packages.
- Do not commit the release keystore or any signing credentials.
- Do not hardcode the Apple Team ID in committed files. Use a build-time placeholder replaced by CI (V2-57 and V2-58 do this).
- Do not commit generated `ios/App/Pods/`, `android/app/build/`, or `node_modules` inside native dirs.
- Do not use `cordova-res` — it's deprecated. Use `capacitor-assets`.

**Acceptance criteria:**

1. `npx cap sync` runs successfully after `pnpm build`.
2. Xcode build succeeds (`xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Debug -sdk iphonesimulator build`).
3. The iOS Simulator app launches and displays the auth gate.
4. Gradle build succeeds (`cd android && ./gradlew assembleDebug`).
5. The debug APK installs on an Android emulator and displays the auth gate.
6. Deep link `atoll://app?rail=chat&detail=chat&id=r_1` opens the app on both platforms (before login, it lands on the login form; after login, it lands on the room — but Phase F doesn't have this wired yet, so it opens the app at the login form and the deep-link plugin queues it).
7. iOS Universal Links file exists at `.well-known/apple-app-site-association` with the correct appID.
8. Android App Links file exists at `.well-known/assetlinks.json` with the correct package name.
9. Icons render at correct sizes on both home screens.
10. Launch screen shows on cold start and dismisses when the auth gate mounts.
11. Phase D's `pnpm test:native ios` and `pnpm test:native android` pass against the real apps.

**Verification steps:**

```bash
cd packages/app
pnpm build  # builds dist + runs cap sync

# iOS
npx cap open ios
# In Xcode: Product > Build
# Then: Product > Run (iPhone 15 Simulator)
# Assert: app launches, shows auth gate

# Verify build artifacts exist
ls ios/App/build/Release-iphonesimulator/Atoll\ Chat.app
ls android/app/build/outputs/apk/debug/app-debug.apk

# Run Phase D native smoke tests
pnpm test:native ios
pnpm test:native android
```

**Out of scope:**

- Real APNs token registration (V2-50b)
- Real FCM token registration (V2-50c)
- CallKit integration (V2-70)
- ConnectionService integration (V2-71)
- Native biometrics (V2-51-native)
- Native SQLite (V2-02c)
- Native secure storage (V2-02b-native)
- Native deep link listeners (V2-02d-native)
- Native lifecycle (V2-02e-native)
- Signing certificates and store submission (V2-57, V2-58)
- Privacy screen implementation (V2-53 wires the native side in Phase P)
- Actual Universal Links verification (requires deployment to `chat.atoll.example` via V2-60)

**Notes for future readers:**

This task is almost entirely configuration. The actual `npx cap add` commands generate hundreds of files, but almost all of them are boilerplate that Capacitor maintains. The meaningful work is the Info.plist, AndroidManifest, entitlements, and asset files.

The `bundledWebRuntime: false` setting is important — it means the JS runtime is loaded from `dist/` rather than baked into the native binary. This lets us ship web-only updates without a native rebuild (within App Store / Play Store review boundaries).

The `limitsNavigationsToAppBoundDomains: true` on iOS is a security measure. It restricts the webview to URLs the app declares, preventing injection attacks. This requires the "App Bound Domains" entitlement, which the provisioning profile provides.

The `androidScheme: 'https'` and `iosScheme: 'atoll'` distinction matters for the webview's security model. Android WebView requires HTTPS for secure storage APIs. iOS treats `atoll://` scheme with the same trust as HTTPS within the app's sandbox.

`@capacitor/biometrics` is the community package (`@capacitor/biometrics` on npm) — there are several biometric plugins, and this is the one that supports Face ID, Touch ID, fingerprint, and Android face unlock under one API. Phase P's V2-51-native wires it.

The `ios/` and `android/` directories are large (they contain all the Xcode project files, Gradle configuration, etc.). They should be committed but Pods/build directories should be gitignored.

The `.well-known/` files must be deployed to the actual domain (`chat.atoll.example`) for Universal Links and App Links to work. V2-60's web deploy pipeline copies these to `dist/.well-known/` and serves them from the deployed domain. For Phase G local testing, they exist in the repo but aren't yet served.

---

## 5. V2-56 Tauri project

**Size:** L
**Spec reference:** Client Spec §19.2 (Tauri), Continuation Guide §7.1–§7.5

**Deliverables:**

```
packages/app/
├── src-tauri/
│   ├── Cargo.toml
│   ├── Cargo.lock
│   ├── build.rs
│   ├── tauri.conf.json                  (verified against schema v2)
│   ├── src/
│   │   ├── main.rs                      (minimal entry; Phase P adds lifecycle)
│   │   └── lib.rs                       (plugin registration; Phase P wires)
│   ├── capabilities/
│   │   └── default.json                 (Tauri v2 capability declarations)
│   ├── icons/
│   │   ├── 32x32.png
│   │   ├── 128x128.png
│   │   ├── 128x128@2x.png
│   │   ├── icon.icns                    (macOS)
│   │   ├── icon.ico                     (Windows)
│   │   └── icon.png                     (Linux)
│   ├── Info.plist                       (macOS-specific: deep link, camera, mic)
│   ├── entitlements.plist               (macOS codesigning entitlements)
│   └── Windows/
│       └── appxmanifest.xml             (Windows Store manifest)
└── tauri.conf.json                      (moved into src-tauri/)
```

**Requirements:**

1. **Run `npx tauri init`** from `packages/app`. This generates `src-tauri/` scaffolding.

   Answer the prompts:
   - App name: `Atoll Chat`
   - Window title: `Atoll Chat`
   - Frontend dist: `../dist`
   - Dev URL: `http://localhost:3000`
   - Frontend command: `pnpm dev`
   - Frontend build command: `pnpm build`

   Alternatively, since `tauri.conf.json` exists from Phase D as a stub at `packages/app/tauri.conf.json`, move it to `src-tauri/tauri.conf.json` and run `npx tauri init --force` to regenerate the rest.

2. **Update `src-tauri/tauri.conf.json`** with the full config:

   ```json
   {
     "$schema": "https://schema.tauri.app/config/2",
     "productName": "Atoll Chat",
     "version": "2.0.0",
     "identifier": "chat.atoll.client",
     "build": {
       "frontendDist": "../dist",
       "devUrl": "http://localhost:3000",
       "beforeDevCommand": "pnpm dev",
       "beforeBuildCommand": "pnpm build"
     },
     "app": {
       "windows": [
         {
           "title": "Atoll Chat",
           "width": 1280,
           "height": 800,
           "minWidth": 800,
           "minHeight": 600,
           "resizable": true,
           "fullscreen": false,
           "decorations": true,
           "transparent": false,
           "titleBarStyle": "Overlay",
           "hiddenTitle": true
         }
       ],
       "security": {
         "csp": null
       },
       "trayIcon": {
         "iconPath": "icons/icon.png",
         "iconAsTemplate": true
       }
     },
     "bundle": {
       "active": true,
       "targets": "all",
       "identifier": "chat.atoll.client",
       "icon": [
         "icons/32x32.png",
         "icons/128x128.png",
         "icons/128x128@2x.png",
         "icons/icon.icns",
         "icons/icon.ico"
       ],
       "windows": {
         "wix": { "language": "en-US" },
         "nsis": { "installerIcon": "icons/icon.ico" }
       },
       "macOS": {
         "frameworks": [],
         "minimumSystemVersion": "11.0",
         "entitlements": "./entitlements.plist"
       },
       "linux": {
         "appimage": { "bundleMediaFramework": false },
         "deb": { "depends": [] }
       },
       "createUpdaterArtifacts": false
     },
     "plugins": {
       "deep-link": {
         "desktop": {
           "schemes": ["atoll"]
         }
       }
     }
   }
   ```

   Notes:
   - `titleBarStyle: "Overlay"` on macOS gives a native-feel window without a title bar but with the traffic lights overlaid. On Windows/Linux it's ignored (uses default).
   - `csp: null` here — the web app CSP is enforced by the HTTP headers in production (V2-60) and by `coralite.config.js` when enabled. Tauri's own CSP would conflict.
   - `minimumSystemVersion: "11.0"` — Big Sur and later, matching WKWebView's capability baseline from V2-V-15.

3. **Install Tauri plugin dependencies** in `src-tauri/Cargo.toml`:

   ```toml
   [dependencies]
   tauri = { version = "2", features = ["tray-icon", "protocol-asset"] }
   tauri-plugin-notification = "2"
   tauri-plugin-deep-link = "2"
   tauri-plugin-dialog = "2"
   tauri-plugin-fs = "2"
   tauri-plugin-shell = "2"
   tauri-plugin-window = "2"
   tauri-plugin-biometric = "2"
   tauri-plugin-sql = { version = "2", features = ["sqlite"] }
   tauri-plugin-stronghold = "2"
   tauri-plugin-os = "2"
   tauri-plugin-safe-area-insets-css = "2"
   serde = { version = "1", features = ["derive"] }
   serde_json = "1"
   ```

   Also add the corresponding npm packages:

   ```
   @tauri-apps/api
   @tauri-apps/plugin-notification
   @tauri-apps/plugin-deep-link
   @tauri-apps/plugin-dialog
   @tauri-apps/plugin-fs
   @tauri-apps/plugin-shell
   @tauri-apps/plugin-window
   @tauri-apps/plugin-biometric
   @tauri-apps/plugin-sql
   @tauri-apps/plugin-stronghold
   @tauri-apps/plugin-os
   @tauri-apps/plugin-safe-area-insets-css
   ```

   These are installed but not wired to app code. Phase P wires them.

4. **`src-tauri/src/main.rs`** — minimal, generated by `tauri init`:

   ```rust
   #![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

   fn main() {
       atoll_chat_lib::run()
   }
   ```

5. **`src-tauri/src/lib.rs`** — register all plugins:

   ```rust
   #[cfg_attr(mobile, tauri::mobile_entry_point)]
   pub fn run() {
       tauri::Builder::default()
           .plugin(tauri_plugin_notification::init())
           .plugin(tauri_plugin_deep_link::init())
           .plugin(tauri_plugin_dialog::init())
           .plugin(tauri_plugin_fs::init())
           .plugin(tauri_plugin_shell::init())
           .plugin(tauri_plugin_window::init())
           .plugin(tauri_plugin_biometric::init())
           .plugin(tauri_plugin_sql::Builder::default().build())
           .plugin(tauri_plugin_stronghold::Builder::new(|_| Ok(vec![])).build())
           .plugin(tauri_plugin_os::init())
           .plugin(tauri_plugin_safe_area_insets_css::init())
           .run(tauri::generate_context!())
           .expect("error while running tauri application");
   }
   ```

   The stronghold plugin's callback is a stub (`|_| Ok(vec![])`) that returns an empty password. Phase P's V2-02b-native replaces this with a proper password derivation.

6. **`src-tauri/capabilities/default.json`** — Tauri v2 permissions:

   ```json
   {
     "$schema": "../gen/schemas/desktop-schema.json",
     "identifier": "default",
     "description": "Default capability for the main window",
     "windows": ["main"],
     "permissions": [
       "core:default",
       "notification:default",
       "notification:allow-is-permission-granted",
       "notification:allow-request-permission",
       "notification:allow-notify",
       "deep-link:default",
       "dialog:default",
       "dialog:allow-open",
       "dialog:allow-save",
       "fs:default",
       "fs:allow-read-file",
       "fs:allow-write-file",
       "shell:default",
       "shell:allow-open",
       "window:default",
       "biometric:default",
       "sql:default",
       "sql:allow-execute",
       "sql:allow-select",
       "stronghold:default",
       "os:default",
       "safe-area-insets-css:default"
     ]
   }
   ```

   Each permission is explicitly granted. Tauri v2's capability system prevents accidental access to unpermitted APIs — a plugin installed but not declared in capabilities cannot be called.

7. **Icons — `src-tauri/icons/`.** Use `npx tauri icon`:

   ```
   npx tauri icon assets/icon-only.png --output src-tauri/icons
   ```

   This generates all required sizes including `.icns` (macOS) and `.ico` (Windows) from the 1024×1024 PNG. Shared with Capacitor's icon source.

8. **`src-tauri/Info.plist`** (macOS-specific):

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>CFBundleURLTypes</key>
     <array>
       <dict>
         <key>CFBundleURLName</key>
         <string>chat.atoll.client</string>
         <key>CFBundleURLSchemes</key>
         <array>
           <string>atoll</string>
         </array>
       </dict>
     </array>
     <key>NSCameraUsageDescription</key>
     <string>Atoll Chat needs camera access for video calls and taking photos to share.</string>
     <key>NSMicrophoneUsageDescription</key>
     <string>Atoll Chat needs microphone access for voice messages and calls.</string>
     <key>NSPhotoLibraryUsageDescription</key>
     <string>Atoll Chat needs photo library access to share images.</string>
     <key>NSAppleEventsUsageDescription</key>
     <string>Atoll Chat needs to communicate with other applications for deep linking.</string>
   </dict>
   </plist>
   ```

9. **`src-tauri/entitlements.plist`** (macOS codesigning):

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>com.apple.security.network.client</key>
     <true/>
     <key>com.apple.security.network.server</key>
     <false/>
     <key>com.apple.security.device.camera</key>
     <true/>
     <key>com.apple.security.device.microphone</key>
     <true/>
     <key>com.apple.security.device.audio-input</key>
     <true/>
     <key>com.apple.security.files.user-selected.read-write</key>
     <true/>
     <key>com.apple.security.automation.apple-events</key>
     <true/>
   </dict>
   </plist>
   ```

   These are the entitlements required for the app to function when signed and notarized. `network.client` for API calls. `device.camera` and `device.microphone` for calls. `files.user-selected.read-write` for file picker. `automation.apple-events` for deep-link handling.

10. **`src-tauri/Windows/appxmanifest.xml`** — Windows Store manifest for `.msix` packaging (created by `tauri init`). Only modify if targeting Windows Store distribution. For v1, `.msi`/`.exe` via NSIS is sufficient; this file is present but not used unless the build pipeline targets MSIX (V2-59 decides).

11. **Windows WebView2 requirement** — in `src-tauri/tauri.conf.json`, WebView2 runtime is bootstrapped automatically by Tauri's installer. No config needed. Document in the native testing docs that WebView2 Runtime must be present on the user's system (Windows 11 has it by default; Windows 10 gets it via the installer).

12. **Verify builds:**
    - macOS: `cd src-tauri && cargo build --release` then `pnpm tauri build --bundles app,dmg`. Confirm the `.app` launches and shows the auth gate.
    - Windows: on a Windows machine or CI runner, `pnpm tauri build --bundles nsis,msi`. Confirm the installer runs and the app displays the auth gate.
    - Linux: on a Linux runner, `pnpm tauri build --bundles appimage,deb`. Confirm the AppImage runs.

13. **Update `docs/native-testing.md`** with:
    - Where the built macOS app lands: `src-tauri/target/release/bundle/macos/Atoll Chat.app/Contents/MacOS/atoll-chat`
    - Where the built Windows .exe lands: `src-tauri/target/release/Atoll Chat.exe`
    - Where the built Linux AppImage lands: `src-tauri/target/release/bundle/appimage/atoll-chat_2.0.0_amd64.AppImage`
    - The `tauri-driver` invocation for each

**Constraints:**

- Do not write native Rust code beyond plugin registration. Phase P adds Rust implementations for native behavior (lifecycle, secure storage password derivation, deep link handling).
- Do not wire plugins into app code yet. Phase P does the wiring.
- Do not commit signing certificates. Use environment variables in the build pipeline (V2-59).
- Do not use `csp: {}` in `tauri.conf.json`. Leave it as `null` so the web app's own CSP (from `coralite.config.js`) applies.
- Do not enable `createUpdaterArtifacts` — auto-update is out of scope for v1.
- Do not add server-side tunneling in `tauri.conf.json` (`build.devPath`). The app loads from `dist/` at build time and from `devUrl` during development.
- Do not commit `src-tauri/target/` — it's the Rust build directory and is large.

**Acceptance criteria:**

1. `cargo build` succeeds in `src-tauri/`.
2. `pnpm tauri dev` launches the app with hot reload from `http://localhost:3000`.
3. `pnpm tauri build` succeeds for macOS producing `.app` and `.dmg`.
4. The built macOS app launches and displays the auth gate.
5. Windows build succeeds producing `.exe` and `.msi`.
6. The Windows installer installs and the app displays the auth gate.
7. Linux build succeeds producing `.AppImage` and `.deb`.
8. The AppImage runs and displays the auth gate.
9. Deep link `atoll://app?rail=chat&detail=chat&id=r_1` opens the app (or brings it to focus if already running).
10. macOS entitlements file validates against the App Store notarization requirements (verify with `codesign --verify` on a signed build in V2-59).
11. Windows app runs from a fresh Windows 11 VM with only WebView2 Runtime preinstalled.
12. Phase D's `pnpm test:native macos`, `pnpm test:native windows`, `pnpm test:native linux` pass against the real apps.

**Verification steps:**

```bash
cd packages/app

# macOS
pnpm tauri dev  # verify hot reload works
pnpm tauri build  # produces .app + .dmg
open "src-tauri/target/release/bundle/macos/Atoll Chat.app"
# Assert: app launches, shows auth gate

# Run Phase D native smoke tests
pnpm test:native macos

# Windows (on a Windows VM)
pnpm tauri build --bundles nsis,msi
pnpm test:native windows

# Linux (on a Linux host or CI)
pnpm tauri build --bundles appimage,deb
pnpm test:native linux
```

**Out of scope:**

- Native notification implementation (V2-50d)
- Native biometrics (V2-51-native)
- Native SQLite (V2-02c)
- Native secure storage (V2-02b-native, which replaces the stronghold stub password)
- Native deep link listeners (V2-02d-native)
- Native lifecycle (V2-02e-native)
- Native file pickers (V2-54)
- Signing and notarization (V2-59)
- Auto-update mechanism (out of scope for v1)
- Windows Store MSIX packaging (may be v1.1)
- Linux Snap/Flatpak packaging (v1.1)

**Notes for future readers:**

Tauri v2's capability system is a significant departure from v1. Every plugin's permissions must be explicitly declared in `capabilities/default.json`. A plugin installed but not granted permission cannot be called from the frontend — the call fails at runtime with a permission error. This is intentional: it prevents supply-chain attacks where a malicious dependency tries to read files it shouldn't.

The `titleBarStyle: "Overlay"` on macOS gives the app a native-feel appearance. The traffic lights (close/minimize/maximize) float over the content, and the app can draw its own title area. Combined with `hiddenTitle: true`, this creates a title-bar-less window that looks modern. Phase F's app header provides the app's own navigation chrome.

The `stronghold` plugin is initialized with a stub password (`|_| Ok(vec![])`). This means Stronghold currently encrypts with an empty password, which is essentially no encryption. Phase P's V2-02b-native replaces this callback with a real password derived from the OS keychain. Until then, secure storage on desktop is insecure — but Phase F's app doesn't use stronghold yet (it uses the web IndexedDB-based secure storage), so this stub is not a security hole in the shipped app.

The `bundledWebRuntime: false` equivalent in Tauri is the `frontendDist: "../dist"` config. The web assets are bundled into the binary at build time, not loaded from a URL. This is different from a web app that loads from a server — the Tauri app runs entirely locally, which is why it works offline.

The `.deb` package declares `depends: []` — this is intentional. On Linux, the app relies on WebKitGTK being present. On modern distros (Ubuntu 22.04+, Debian 12+, Fedora 38+), WebKitGTK is available. Older distros will need to install it manually. V2-59's packaging pipeline adds distro-specific `depends` entries.

---

## 6. Wave 2 — Verification and integration

No new tasks. This wave is about the acceptance criteria of V2-55 and V2-56 being satisfied together:

1. **All five native targets build.** iOS, Android, macOS, Windows, Linux each produce a working app.
2. **All five native smoke tests pass.** Phase D's V2-00e smoke tests run against real apps (not stubs) and pass.
3. **The auth gate renders on all five platforms.** Visual verification: screenshot each platform showing the login form.
4. **Deep links open the app on all five.** Verifiable via shell commands:
   - iOS Simulator: `xcrun simctl openurl booted "atoll://app?rail=chat"`
   - Android Emulator: `adb shell am start -a android.intent.action.VIEW -d "atoll://app?rail=chat"`
   - macOS: `open "atoll://app?rail=chat"`
   - Windows: `start "" "atoll://app?rail=chat"`
   - Linux: `xdg-open "atoll://app?rail=chat"`
5. **Docs updated.** `docs/native-testing.md` reflects the real paths and commands for all five platforms.

This is a "checkpoint" wave rather than a task wave — no new deliverable tasks, just integrated verification of the two tasks above.

---

## 7. Phase acceptance criteria

The phase is complete when:

1. V2-55 and V2-56 have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase G section documenting:
   - Native project paths (`ios/`, `android/`, `src-tauri/`)
   - Bundle identifier (`chat.atoll.client`)
   - URL scheme (`atoll://`)
   - Universal Links / App Links configuration
   - List of installed native plugins and their Tauri / Capacitor package names
   - Build commands per platform
3. **Integration verification** (from Wave 2) passes on all five targets.
4. **Build pipeline support** — the CI runners from Phase B can build all five targets. No CI integration yet (that's V2-61), but the underlying infrastructure works.
5. **Documentation** — `docs/native-testing.md` covers all five platforms with real paths and commands.
6. **No regression** — `pnpm --filter @atoll/app build` still succeeds, Playwright web tests still pass.
7. **Icons and launch screens** verified visually on each platform (home screen icon, launch screen).
8. **Screenshots** — the auth gate from all five platforms saved to `test-results/phase-g/`.
9. **Signing prerequisites started** — Apple provisioning profiles and Google Play signing are initiated (status tracked separately; completion is V2-57/V2-58).

---

## 8. What this unlocks

- **Phase H (MLS)** can proceed. Nothing in the crypto layer depends on native code. MLS integration is web-based (Coralite WASM). The native wrappers just host the web app, and the app already works in the wrappers (with the auth gate rendering).
- **Phase K (Comms)** can begin the native-side work for CallKit and ConnectionService — those tasks (V2-70, V2-71) need the wrappers as their foundation.
- **Phase P (Platform)** can begin every native task:
  - V2-02c (native storage backends) — `@capacitor-community/sqlite` and `tauri-plugin-sql` are installed
  - V2-02b-native (native secure storage) — Capacitor Preferences and Tauri Stronghold are installed
  - V2-50b (APNs) — iOS entitlements and Info.plist already declare the capability
  - V2-50c (FCM) — Android permissions already declare `POST_NOTIFICATIONS`
  - V2-50d (Tauri notification) — plugin installed
  - V2-51-native (native biometrics) — `@capacitor/biometrics` and `tauri-plugin-biometric` installed
  - V2-02d-native (native deep links) — URL schemes registered
  - V2-02e-native (native lifecycle) — Capacitor App and Tauri Window plugins installed
  - V2-54 (native pickers) — Camera, Filesystem, Share, Dialog plugins installed
- **Phase Q (Build pipelines)** can begin immediately after Phase G — the project structures exist, the icons exist, and the only missing piece is the signing configuration and CI workflow.

---

## 9. Deferred from this phase

- **Native plugin wiring** — all native integrations (biometrics, push, deep link listeners, lifecycle, SQLite, secure storage, pickers) are installed but not wired. Phase P wires them.
- **CallKit and ConnectionService** — V2-70 and V2-71 (Phase K). Entitlements and permissions are present in the config, but the Swift/Kotlin code that uses them isn't written yet.
- **Signing and distribution** — V2-57, V2-58, V2-59 (Phase Q). Certificates are provisioned outside the codebase; the build pipeline that uses them doesn't exist yet.
- **CI integration** — V2-61 (Phase Q). The dev workflow from this phase runs builds locally; the CI workflow that does it automatically comes later.
- **Auto-update** — out of scope for v1 entirely. No Tauri updater, no CodePush-style web update beyond what's already handled by `bundledWebRuntime: false`.
- **Windows Store / MSIX** — `.msi`/`.exe` via NSIS is sufficient for v1. Windows Store distribution may be v1.1.
- **Linux Snap / Flatpak** — `.AppImage` and `.deb` are sufficient for v1.
- **macOS App Store** — the entitlements are configured for notarization (direct distribution). App Store distribution requires additional entitlements and a different notarization path; v1.1 if at all.
- **Privacy screen native integration** — V2-53's native side (iOS app switcher blur, Android `setRecentsScreenshotEnabled`) is wired in Phase P. This phase installs no native code for it; the web-only privacy screen (blur overlay on visibility change) works from Phase D.
- **Device linking native** — V2-133 (Phase P) uses the installed plugins.
- **Splash screen customization** — the default splash from `capacitor-assets` is used. Custom splash animations are v1.1.
- **Native font loading** — the web app uses system fonts, which render natively on every platform. No custom font loading needed.

---

**End of Phase G.**

---

## Ready for Phase H?

Say "yes" and I'll write `08-phase-h-mls.md`. This is the encryption phase — the biggest technical risk in the entire plan. Tasks: CoreCrypto WASM load, key package lifecycle, group creation and welcome processing, commit/proposal lifecycle, self-leave, error handling, RMK derivation, room metadata encryption. Six L-sized tasks plus two M-sized ones. When Phase H is done, messages are actually end-to-end encrypted and the app is functional as a secure messenger.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: all wrapper tasks on Coralite 1.5.0.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Capacitor baseline: `packages/app/capacitor.config.json` (iOS/Android, web dir `dist`).
- Tauri baseline: `packages/app/src-tauri/tauri.conf.json` (macOS/Windows/Linux, frontend `../dist`).
- Two unit tests assert both wrappers point at the Coralite build output.
- Native binaries, signing, platform projects and driver setup are not built here; V2-V-16 remains
  the blocker for automated native QA. Phase Q handles CI and final CSP.
