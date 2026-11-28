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

Wrapper projects themselves are authored in Phase G.
