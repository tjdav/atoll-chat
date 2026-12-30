/**
 * Named mutations for the global app store.
 *
 * The store itself is declared in `coralite.config.js` and provided by the
 * framework. Every app-owned write goes through one of these actions so a
 * reviewer can read a single file to see every supported transition; the
 * `storeActions` plugin remains as the adapter used by extensions.
 *
 * Convention: `setX` replaces, `updateX` merges, `addX`/`removeX` mutate a
 * collection, `clearX` resets. The store is always the first argument.
 */
export const actions = {
  // Identity
  setUser: (store, user) => { store.user = user ?? null },
  clearUser: (store) => { store.user = null },

  // Composer commands (thread/picker -> composer bar)
  setComposerEdit: (store, value) => { store.composerEdit = value ?? null },
  setComposerReply: (store, value) => { store.composerReply = value ?? null },
  clearComposer: (store) => {
    store.composerEdit = null
    store.composerReply = null
  },
  insertIntoComposer: (store, detail) => {
    store.composerInsert = { ...detail, ts: Date.now() }
  },
  selectEmoji: (store, detail) => {
    store.emojiSelected = { ...detail, ts: Date.now() }
  },
  selectSticker: (store, detail) => {
    store.stickerSelected = { ...detail, ts: Date.now() }
  },
  setIncomingShare: (store, payload) => { store.incomingShare = payload ?? null },
  stageComposerShare: (store, detail) => {
    store.composerShare = detail ? { ...detail, ts: Date.now() } : null
  },

  // Local extension messages and notices
  addLocalMessage: (store, entry) => {
    store.localMessages = [...(store.localMessages ?? []), entry]
  },
  showToast: (store, toast) => {
    store.toast = { ...toast, ts: Date.now() }
  }
}
