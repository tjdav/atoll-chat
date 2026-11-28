# Store nested writes and subscriber firing (v2-v-09-store-nested-writes)

**Status:** RESOLVED BY CONTRACT

**Question:** Do nested store writes notify subscribers?

**Answer:** The client store contract is top-level key replacement only. V2-V-03 verified that
`subscribe(key, cb, { signal })` fires on key writes and honours abort. Nested mutations are not
supported; consumers must replace the whole key (`store.user = { ...store.user, name: 'Bob' }`).

**Evidence:** `client-verification/v2-v-03-store-reactivity/report.md` and
`packages/design/tests/verification.spec.js`.

**Recommendation:** Enforce top-level writes in `@atoll/app`'s store plugin; no nested-write support.
