# Cross-platform webview parity (v2-v-15-webview-parity)

**Status:** DEFERRED

**Question:** Cross-platform webview parity

**Method / evidence:** Requires iOS simulator, Android emulator, WebView2, WKWebView (macOS), WebKitGTK and three browsers. None available here.

**Answer:** No definitive answer yet.

**Recommendation:** Provision wrappers and run a capability suite for `crypto.subtle`, WASM, floating UI, service workers, `AbortSignal`, `getRandomValues`, and Intl per platform.

**Implications:** If a platform fails a critical capability, that target is delayed or the capability is disabled there.
