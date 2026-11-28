import { definePlugin } from 'coralite'

/** Level 3, position 33 — settings facade over app: keys. */
export default definePlugin({
  name: 'settings',
  server: { context: (pluginContext) => (instanceContext) => ({ get: () => null }) },
  client: {
    context: (pluginContext) => {
      const values = new Map()
      const subscribers = new Map()
      return (instanceContext) => ({
        get: (key) => values.get(`app:${key}`) ?? null,
        set: (key, value) => {
          if (key.startsWith('_') || key.startsWith('ext:')) {
            throw new Error('Settings plugin only writes app: keys')
          }
          values.set(`app:${key}`, value)
          for (const callback of subscribers.get(key) ?? []) callback(value)
        },
        subscribe: (key, callback, signal) => {
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          signal?.addEventListener('abort', () => subscribers.get(key)?.delete(callback), { once: true })
        },
        list: () => [...values.keys()]
      })
    }
  }
})
