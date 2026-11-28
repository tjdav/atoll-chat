# Store reactivity and subscribe semantics (v2-v-03-store-reactivity)

**Status:** DEFERRED

**Question:** Store reactivity and subscribe semantics

**Method / evidence:** Needs two components reading a shared `store` plugin; no store plugin exists in the Phase 0 design instance.

**Answer:** No definitive answer yet.

**Recommendation:** Create a minimal store plugin in the design instance and assert cross-component re-render and `subscribe(key, cb, { signal })`.

**Implications:** If subscribe is top-level-key only, every nested-store consumer must replace whole keys.
