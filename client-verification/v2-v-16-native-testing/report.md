# Native test infrastructure (v2-v-16-native-testing)

**Status:** DEFERRED

**Question:** Native test infrastructure

**Method / evidence:** No macOS/Windows runners, Xcode, Android SDK or Tauri driver available in this environment.

**Answer:** No definitive answer yet. Plan assumes Appium + WebdriverIO for Capacitor and `tauri-driver` for Tauri, with self-hosted macOS runners for iOS/macOS CI.

**Recommendation:** Provision one platform at a time; record runner config, setup time and monthly cost.

**Implications:** If iOS automation is not viable, ship native platforms with manual QA and simplify V2-00e.
