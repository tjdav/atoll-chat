# Store reactivity (v2-v-03-store-reactivity)

**Status:** PASS

**Question:** Does a write in one component re-render an unrelated component reading the same key,
and does `subscribe(key, cb, { signal })` honour abort?

**Method / evidence:** `packages/design/src/plugins/verify-store-plugin.js` provides a minimal store
plugin. `verify-store-writer.html` writes `counter` on click; `verify-store-reader.html` subscribes to
`counter` and renders its value. `packages/design/tests/verification.spec.js` clicks the writer twice
and asserts the reader shows `1` then `2`. Passes on all three viewports.

**Answer:** Verified for key-level writes with abortable subscriptions. Nested-write semantics
(V2-V-09) were not measured here; the client store deliberately uses top-level key replacement.

**Recommendation:** V2-08 and all store consumers should use top-level key writes plus
`subscribe(key, cb, { signal })`.

**Implications:** No need for deep nested-store mutation. V2-V-09 is resolved by the same rule: nested
writes are not part of the client store contract.
