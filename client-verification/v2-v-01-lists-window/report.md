# Lists window mode and anchor behavior (v2-v-01-lists-window)

**Status:** PASS

**Question:** Does `lists.bind` with `virtual: 'window'`, `anchorTo: 'end'` and `followOnAppend`
pin to bottom on append, leave the viewport alone when scrolled up, and converge for `scrollToKey`?

**Method / evidence:** `packages/design/src/pages/verify-lists.html` and
`packages/ui/components/verify-list.html` create a 100-item grouped store and bind it with the
Coralite `lists` plugin. `packages/design/tests/verification.spec.js` drives it in Playwright at
mobile/tablet/desktop:

- append while pinned to bottom → `scrollTop` remains within `scrollEndThreshold` (50px) of the new bottom;
- append after scrolling to top → `scrollTop` is unchanged;
- `scrollToKey(42, { align: 'center' })` → the "Item 42" row becomes visible;
- sticky group headers render.

All 12 checks (4 assertions × 3 viewports) pass.

**Answer:** Verified. `anchorTo: 'end'` + `followOnAppend: true` behaves as specified;
`scrollToKey` converges in one call; grouped sticky headers render.

**Recommendation:** V2-45 (message thread) can rely on `lists.bind` window mode for anchoring and
pagination; no manual convergence loop is required.

**Implications:** None. The previously planned fallback of manual scroll handling is not needed.
