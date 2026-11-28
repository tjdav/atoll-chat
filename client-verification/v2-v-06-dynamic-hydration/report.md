# Dynamic element creation and hydration (v2-v-06-dynamic-hydration)

**Status:** DEFERRED

**Question:** Dynamic element creation and hydration

**Method / evidence:** The design instance mounts components declaratively; imperative mounting was not exercised.

**Answer:** No definitive answer yet.

**Recommendation:** Add a fixture using `document.createElement("ui-button")` and assert hydration.

**Implications:** If imperative mounting fails, V2-08/V2-16 need declarative templates only.
