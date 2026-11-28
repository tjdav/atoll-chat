import { definePlugin } from 'coralite'

/** Verification-only store plugin for V2-V-03. */
export default definePlugin({
  name: 'verifyStore',
  server: {
    context: (pluginContext) => (instanceContext) => ({ get: () => null })
  },
  client: {
    context: (pluginContext) => {
      const values = new Map()
      const subscribers = new Map()
      return (instanceContext) => ({
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          values.set(key, value)
          for (const callback of subscribers.get(key) ?? []) callback(value)
        },
        subscribe: (key, callback, signal) => {
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          signal?.addEventListener('abort', () => subscribers.get(key)?.delete(callback), { once: true })
        }
      })
    }
  }
})
