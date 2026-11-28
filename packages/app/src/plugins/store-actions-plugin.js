import { definePlugin } from 'coralite'

/** Level 1, position 7 — top-level key store with subscribe. */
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
      const values = new Map()
      const subscribers = new Map()
      return (instanceContext) => ({
        get: (key) => values.get(key),
        set: (key, value) => {
          values.set(key, value)
          for (const [watched, callbacks] of subscribers) {
            if (watched === key) for (const callback of callbacks) callback(value)
          }
        },
        subscribe(key, callback, options) {
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          options?.signal?.addEventListener('abort', () => subscribers.get(key)?.delete(callback), { once: true })
        }
      })
    }
  }
})
