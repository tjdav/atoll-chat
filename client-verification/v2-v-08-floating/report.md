# Floating open/close/abort behaviour (v2-v-08-floating)

**Status:** PARTIAL

**Question:** Floating open/close/abort behaviour

**Method / evidence:** Phase 0.4 anchored four floating surfaces to their triggers and captured them across three viewports.

**Answer:** Verified: dropdowns, popovers, hover bars and reaction pickers render attached to their trigger when the surface and trigger share a `position: relative` wrapper. Not verified: `autoUpdate` lifecycle, dismissal and signal abort.

**Recommendation:** Run a dedicated `@floating-ui/dom` fixture for open/close/abort; see V2-V-15 for webview placement parity.

**Implications:** If `autoUpdate` cleanup is not signalled, add explicit teardown in `client` blocks.
