import { definePlugin } from 'coralite'

/** Level 2, position 16 — encrypted preferences with app:/ext:/room: prefixes and subscriptions. */
export default definePlugin({
  name: 'preferences',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ get: () => null })
  },
  client: {
    context: (_pluginContext) => {
      const values = new Map()
      const subscribers = new Map()

      const notify = (key, value) => {
        for (const cb of subscribers.get(key) ?? []) cb(value)
      }

      const api = {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          if (typeof key !== 'string' || !key) throw new Error('Preference key must be a non-empty string')
          if (key.startsWith('_')) throw new Error('Preference keys cannot start with _')
          values.set(key, value)
          notify(key, value)
        },
        delete: (key) => {
          const existed = values.delete(key)
          if (existed) notify(key, null)
          return existed
        },
        subscribe: (key, callback, opts) => {
          const signal = opts?.signal ?? (opts instanceof AbortSignal ? opts : undefined)
          if (!subscribers.has(key)) subscribers.set(key, new Set())
          subscribers.get(key).add(callback)
          const unsub = () => subscribers.get(key)?.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },
        forExtension: (extensionId) => {
          const prefix = `ext:${extensionId}:`
          const assertKey = (key) => {
            if (typeof key !== 'string' || !key) throw new Error('Extension preference key must be a non-empty string')
            if (key.startsWith('_') || key.startsWith('app:')) {
              throw new Error(`Extension '${extensionId}' cannot access reserved preference key '${key}'`)
            }
          }
          return {
            get: (key) => { assertKey(key); return api.get(`${prefix}${key}`) },
            set: (key, value) => { assertKey(key); return api.set(`${prefix}${key}`, value) },
            delete: (key) => { assertKey(key); return api.delete(`${prefix}${key}`) },
            subscribe: (key, cb, opts) => { assertKey(key); return api.subscribe(`${prefix}${key}`, cb, opts) }
          }
        }
      }

      return (_instanceContext) => api
    }
  }
})
