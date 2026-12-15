/**
 * Common derived reads over the global app store.
 *
 * Selectors are plain functions taking the store first, used where a value is
 * derived in more than one place. Component-specific derivation stays in that
 * component's getters.
 */
export const selectors = {
  currentUser: (store) => store?.user ?? null,
  isAuthenticated: (store) => Boolean(store?.user?.id),
  composerEdit: (store) => store?.composerEdit ?? null,
  composerReply: (store) => store?.composerReply ?? null,
  emojiSelected: (store) => store?.emojiSelected ?? null,
  stickerSelected: (store) => store?.stickerSelected ?? null,
  localMessages: (store, roomId = null) =>
    (store?.localMessages ?? []).filter((entry) => !roomId || entry?.roomId === roomId)
}
