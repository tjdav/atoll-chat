# Native test harness (V2-00e) — scaffold

Phase B records the intended setup; it is not provisioned in this environment.

| Platform | Wrapper | Automation | Status |
|---|---|---|---|
| iOS | Capacitor | Appium + WebdriverIO, simulator/device | Requires macOS + Xcode |
| Android | Capacitor | Appium + WebdriverIO, emulator/device | Requires Android SDK |
| macOS | Tauri | `tauri-driver` + WebDriver | Requires macOS runner |
| Windows | Tauri | `tauri-driver` + WebDriver on WebView2 | Requires Windows runner |
| Linux | Tauri | `tauri-driver` + WebDriver on WebKitGTK | Requires WebKitGTK dev packages |

CI requires self-hosted macOS runners for iOS/macOS. GitHub-hosted runners are sufficient for
Android, Windows and Linux. Per V2-V-16, the cost/setup-time matrix is still open and automated
native QA is not yet a release gate.

## Wrapper configuration

- iOS / Android: `packages/app/capacitor.config.json` — web dir `dist`, app id `chat.atoll.app`.
- macOS / Windows / Linux: `packages/app/src-tauri/tauri.conf.json` — frontend `../dist`, single
  resizable window. Final CSP lands in Phase Q.

These are configuration baselines only. Native platforms, signing, and driver setup are not built
or verified in this environment.

## Tracked native inputs

- `native/android/styles.xml` — copied into the generated Android project by Trapeze.
- `native/ios/NotificationServiceExtension/` — sources, `Info.plist` and entitlements for
  the message notification preview Notification Service Extension. The extension target is
  injected into the regenerated Xcode project by `scripts/configure-ios-notification-extension.mjs`
  (run from `capacitor:sync:after` after Trapeze).
- `native/ios/App.entitlements` — copied onto the App target so the app and extension share the
  preview key through a Keychain access group (`$(AppIdentifierPrefix)chat.atoll.shared`).
