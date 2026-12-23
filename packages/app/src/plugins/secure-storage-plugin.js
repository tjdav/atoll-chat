import { definePlugin } from 'coralite'

/** Level 0, position 4 - derived keys and session tokens. */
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
      const LEGACY_PREFIX = 'atoll_sec:'
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      const { createWebSecureStore } = await import('../lib/storage/secure-store-web.js')
      const webStore = createWebSecureStore()
      const memory = new Map()

      const isNative = () => {
        const platform = nativePlatform()
        if (platform === 'tauri') return true
        // Capacitor builds only have a native secure store when the
        // SecureStorage plugin is actually registered; otherwise fall back to
        // the encrypted web store so sessions survive a reload.
        return Boolean(globalThis.window?.Capacitor?.Plugins?.SecureStorage)
      }

      // One-time move of plaintext sessionStorage secrets into the
      // encrypted store, then delete the plaintext copies.
      const migrateLegacy = async (key) => {
        try {
          const legacy = globalThis.sessionStorage?.getItem?.(`${LEGACY_PREFIX}${key}`)
          if (legacy === null || legacy === undefined) return null
          await webStore.set(key, legacy)
          globalThis.sessionStorage.removeItem(`${LEGACY_PREFIX}${key}`)
          return legacy
        } catch {
          return null
        }
      }

      return (_instanceContext) => ({
        get: async (key) => {
          if (memory.has(key)) return memory.get(key)
          let value = null
          if (isNative()) {
            try {
              value = await callNative('SecureStorage', 'get', { key })
            } catch {
              value = null
            }
          } else {
            value = (await webStore.get(key)) ?? (await migrateLegacy(key))
          }
          if (value !== null && value !== undefined) memory.set(key, value)
          return value ?? null
        },

        set: async (key, value) => {
          memory.set(key, value)
          if (isNative()) {
            await callNative('SecureStorage', 'set', { key, value }).catch(() => {})
          } else {
            await webStore.set(key, value)
          }
          return value
        },

        delete: async (key) => {
          memory.delete(key)
          if (isNative()) {
            await callNative('SecureStorage', 'delete', { key }).catch(() => {})
          } else {
            await webStore.delete(key)
          }
          return true
        },

        clear: async () => {
          memory.clear()
          if (isNative()) {
            await callNative('SecureStorage', 'clear').catch(() => {})
          } else {
            await webStore.clear()
          }
          try {
            const session = globalThis.sessionStorage
            for (let i = session.length - 1; i >= 0; i -= 1) {
              const key = session.key(i)
              if (key?.startsWith(LEGACY_PREFIX)) session.removeItem(key)
            }
          } catch {}
          return true
        }
      })
    }
  }
})
