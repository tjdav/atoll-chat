# Extension SDK current state (v2-v-17-extension-sdk)

**Status:** PASS — usable with gaps

**Question:** Extension SDK current state

**Method / evidence:** Read all of `packages/extend/src`, ran a hello-world extension through `defineExtension`, `ExtensionRegistry`, `createCtx` and `buildVocabulary`, and imported the Coralite plugin factory.

**Answer:** Exports: `defineExtension`, `ExtensionRegistry`, `createCtx`, `normalizeExtension`, `validateExtensionShape`, `validateLink`, `buildVocabulary`, plus constants. SDK API version `1.0.0`. Lifecycle hooks `onRegister`/`onActivate`/`onDeactivate`, storage/preferences/fetch in ctx, events, slots, session types and `ext:` preferences are present. Shape validation and cross-extension link validation are implemented. Gaps: no `defineCommand`/`defineSetting`/`defineTrigger` exports; only some of the nine §26.13 build checks; `peerDependencies.coralite` is still `1.0.0-rc.5`. Ten first-party examples exist in `packages/app/src/extensions`.

**Recommendation:** Treat Phase N as scoped but add a small SDK-completion task for the missing define* helpers, an SDK-team peer-dependency bump to 1.5.0, and explicit coverage of the remaining §26.13 checks.

**Implications:** If the SDK team cannot bump the peer range, the extension plugin stays on an unsupported Coralite version — escalate before Phase N.
