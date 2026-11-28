# updateComplete timing (v2-v-05-update-complete)

**Status:** DEFERRED

**Question:** updateComplete timing

**Method / evidence:** Phase 0.1 observed deterministic SSR/hydration but did not measure `updateComplete`.

**Answer:** Partial: no hydration mismatch surfaced across 573 screenshot captures.

**Recommendation:** Measure timing with a component that mutates state before `updateComplete` resolves.

**Implications:** If timing is late, screenshot readiness must await `window.__coralite__.lifecycle.hydrated` (already done in `tests/screens.spec.js`).
