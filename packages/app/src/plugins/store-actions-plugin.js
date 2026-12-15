import { definePlugin } from 'coralite'

/**
 * Level 1, position 7 - top-level app key store with subscribe.
 *
 * The shape is declared here because Coralite 1.6.1 normalizes away the
 * top-level `store` option (its runtime supports one, but the config never
 * carries it through), so the plugin owns the store. App code mutates it
 * through `lib/store/actions.js`, reads derive through `lib/store/selectors.js`
 * and persistence is the opt-in helper in `lib/store/persistence.js`.
 */
export default definePlugin({
  name: 'storeActions',
  server: {
    context: (pluginContext) => (instanceContext) => {
      const values = new Map()
      return {
        get: (key) => values.get(key),
        set: (key, value) => values.set(key, value)
      }
    }
  },
  client: {
    context: (pluginContext) => {
      // Declared inside the serialized context (outer-scope values cannot be
      // closed over). Every key is declared up front so subscribers can
      // attach before the first write.
      const initialState = {
        user: null,
        composerEdit: null,
        composerInsert: null,
        composerReply: null,
        emojiSelected: null,
        stickerSelected: null,
        toast: null,
        localMessages: []
      }
      const values = new Map(Object.entries(initialState))
      const subscribers = new Map()
      return (instanceContext) => ({
        get: (key) => values.get(key),
        keys: () => [...values.keys()],
        snapshot: () => Object.fromEntries(values),
        set: (key, value) => {
          values.set(key, value)
          for (const [watched, callbacks] of subscribers) {
            if (watched === key) for (const callback of callbacks) callback(value)
          }
        },
        subscribe(key, callback, options) {
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          const unsubscribe = () => subscribers.get(key)?.delete(callback)
          options?.signal?.addEventListener('abort', unsubscribe, { once: true })
          return unsubscribe
        }
      })
    }
  }
})
