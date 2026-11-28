# Lists window mode and anchor behavior (v2-v-01-lists-window)

**Status:** DEFERRED

**Question:** Lists window mode and anchor behavior

**Method / evidence:** Needs a scratch Coralite app with the `lists` plugin and 100 seeded items; not run in this environment.

**Answer:** No definitive answer yet. The thread component in `packages/ui/components/chat-message-thread.html` implements the *visual* states but not `lists.bind` behaviour.

**Recommendation:** Do not author V2-45/V2-16 list behaviour until the scratch app runs. Fix: create `scratch/v2-v-01` with Playwright scroll assertions.

**Implications:** If `scrollToKey` needs >2 iterations or `followOnAppend` ignores reduced motion, add a manual convergence loop to V2-45.
