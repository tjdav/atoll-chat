# onReachStart anchor preservation with sticky groups (v2-v-02-reachstart-sticky)

**Status:** PASS

**Question:** Do sticky group headers render and does `onReachStart` fire when the list is scrolled to the top?

**Method / evidence:** The same `verify-list` fixture uses `groupBy: (item) => Math.floor(item.id / 20)`,
`createHeader`, `stickyGroups: true` and an `onReachStart` callback that writes to component state.
`packages/design/tests/verification.spec.js` asserts at least one `.verify-list__header` is visible,
then scrolls to the top and waits for the status output to contain `reach-start`. Passes on all three viewports.

**Answer:** Verified. Sticky headers are inserted between groups and `onReachStart` fires at the top edge.

**Recommendation:** V2-45 can use `onReachStart` for prepending older messages without a manual
anchor restoration step.

**Implications:** None for v1 date separators. The previous fallback (static separators) is unnecessary.
