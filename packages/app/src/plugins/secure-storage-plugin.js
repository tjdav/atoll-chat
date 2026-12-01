import { definePlugin } from 'coralite'

/** Level 0, position 4 — derived keys and session tokens, web implementation. */
export default definePlugin({
  name: 'secureStorage',
  server: {
    context: (_pluginContext) => (_instanceContext) => {
      const secrets = new Map()
      return {
        get: (key) => secrets.get(key) ?? null,
        set: (key, value) => secrets.set(key, value),
        delete: (key) => secrets.delete(key)
      }
    }
  },
  client: {
    context: (_pluginContext) => {
      const PREFIX = 'atoll_sec:'
      const memory = new Map()

      return (_instanceContext) => ({
        get: (key) => {
          if (memory.has(key)) return memory.get(key)
          try {
            const stored = globalThis.sessionStorage?.getItem?.(`${PREFIX}${key}`)
            if (stored !== null && stored !== undefined) {
              memory.set(key, stored)
              return stored
            }
          } catch {}
          return null
        },
        set: (key, value) => {
          memory.set(key, value)
          try {
            if (typeof value === 'string') {
              globalThis.sessionStorage?.setItem?.(`${PREFIX}${key}`, value)
            }
          } catch {}
        },
        delete: (key) => {
          memory.delete(key)
          try {
            globalThis.sessionStorage?.removeItem?.(`${PREFIX}${key}`)
          } catch {}
        },
        clear: () => {
          memory.clear()
          try {
            const ss = globalThis.sessionStorage
            if (ss) {
              for (let i = ss.length - 1; i >= 0; i--) {
                const k = ss.key(i)
                if (k && k.startsWith(PREFIX)) ss.removeItem(k)
              }
            }
          } catch {}
        }
      })
    }
  }
})
