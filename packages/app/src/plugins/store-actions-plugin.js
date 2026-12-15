import { definePlugin } from 'coralite'

/**
 * Level 1, position 7 - extension-facing view of the global app store.
 *
 * The app state is the Coralite global store declared in `coralite.config.js`
 * (`store` is a guaranteed context key). This plugin keeps the legacy
 * `storeActions` API (get/set/subscribe) used by extension host services and
 * plugins, while every read and write goes through the framework store, so
 * subscribers and reactive getters both see the same values.
 *
 * App-owned components should prefer the `store` context key and the named
 * actions in `lib/store/actions.js`.
 */
export default definePlugin({
  name: 'storeActions',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      get: () => null,
      set: () => {}
    })
  },
  client: {
    context: (pluginContext) => {
      // The framework store is part of the plugin's global context.
      const store = pluginContext?.store
      return () => ({
        get: (key) => store?.[key],
        set: (key, value) => {
          if (store) store[key] = value
        },
        subscribe(key, callback, options) {
          if (!store?.subscribe) return () => {}
          const unsubscribe = store.subscribe(key, callback)
          options?.signal?.addEventListener('abort', unsubscribe, { once: true })
          return unsubscribe
        }
      })
    }
  }
})
