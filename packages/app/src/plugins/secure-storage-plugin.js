import { definePlugin } from 'coralite'

/** Level 0, position 4 — derived keys and session tokens. */
export default definePlugin({
  name: 'secureStorage',
  server: {
    context: (_pluginContext) => (_instanceContext) => {
      const secrets = new Map()
      return {
        get: (key) => secrets.get(key) ?? null,
        set: (key, value) => secrets.set(key, value),
        delete: (key) => secrets.delete(key),
        clear: () => secrets.clear()
      }
    }
  },
  client: {
    context: async (_pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      const PREFIX = 'atoll_sec:'
      const memory = new Map()

      const isNative = () => {
        const platform = nativePlatform()
        return platform === 'tauri' || (platform !== 'web' && platform !== 'unknown')
      }

      const readCache = (key) => {
        if (memory.has(key)) {
          return memory.get(key)
        }
        try {
          const stored = globalThis.sessionStorage?.getItem?.(`${PREFIX}${key}`)
          if (stored !== null && stored !== undefined) {
            memory.set(key, stored)
            return stored
          }
        } catch {
        }
        return null
      }

      const writeCache = (key, value) => {
        memory.set(key, value)
        try {
          if (typeof value === 'string') {
            globalThis.sessionStorage?.setItem?.(`${PREFIX}${key}`, value)
          }
        } catch {
        }
      }

      const removeCache = (key) => {
        memory.delete(key)
        try {
          globalThis.sessionStorage?.removeItem?.(`${PREFIX}${key}`)
        } catch {
        }
      }

      return (_instanceContext) => ({
        get: async (key) => {
          const cached = readCache(key)
          if (!isNative()) {
            return cached
          }
          try {
            const stored = await callNative('SecureStorage', 'get', { key })
            if (stored !== null && stored !== undefined) {
              writeCache(key, stored)
              return stored
            }
          } catch {
          }
          return cached
        },
        set: async (key, value) => {
          writeCache(key, value)
          if (isNative()) {
            try {
              await callNative('SecureStorage', 'set', {
                key,
                value
              })
            } catch {
            }
          }
          return value
        },
        delete: async (key) => {
          removeCache(key)
          if (isNative()) {
            try {
              await callNative('SecureStorage', 'delete', { key })
            } catch {
            }
          }
          return true
        },
        clear: async () => {
          memory.clear()
          try {
            const ss = globalThis.sessionStorage
            if (ss) {
              for (let i = ss.length - 1; i >= 0; i--) {
                const key = ss.key(i)
                if (key && key.startsWith(PREFIX)) {
                  ss.removeItem(key)
                }
              }
            }
          } catch {
          }
          if (isNative()) {
            try {
              await callNative('SecureStorage', 'clear')
            } catch {
            }
          }
          return true
        }
      })
    }
  }
})
