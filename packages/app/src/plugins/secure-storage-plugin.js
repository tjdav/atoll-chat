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
      const platform = nativePlatform()
      const isTauri = platform === 'tauri'
      // Capacitor's getPlatform() returns android/ios natively, while the web
      // build of a Capacitor shell reports 'web' (or isNativePlatform false).
      const isCapacitor = platform === 'android' ||
        platform === 'ios' ||
        platform === 'capacitor' ||
        Boolean(globalThis.window?.Capacitor?.isNativePlatform?.())
      const hasCapacitorPlugin = () => Boolean(globalThis.window?.Capacitor?.Plugins?.SecureStorage)

      const unwrapValue = (result) => {
        if (result && typeof result === 'object' && !Array.isArray(result) && 'value' in result) {
          return result.value ?? null
        }
        return result ?? null
      }

      const capacitorCall = async (method, args = {}) => {
        if (!hasCapacitorPlugin()) {
          throw new Error('SecureStorage native plugin is unavailable')
        }
        return callNative('SecureStorage', method, args)
      }

      // One-time move of plaintext sessionStorage secrets into the
      // encrypted web store, then delete the plaintext copies. Only the web
      // backend migrates; native Capacitor storage starts fail-closed.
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
          if (isCapacitor) {
            return unwrapValue(await capacitorCall('get', { key }))
          }
          if (memory.has(key)) return memory.get(key)
          let value = null
          if (isTauri) {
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
          if (isCapacitor) {
            await capacitorCall('set', { key, value })
            return value
          }
          memory.set(key, value)
          if (isTauri) {
            await callNative('SecureStorage', 'set', { key, value }).catch(() => {})
          } else {
            await webStore.set(key, value)
          }
          return value
        },

        delete: async (key) => {
          if (isCapacitor) {
            await capacitorCall('delete', { key })
            return true
          }
          memory.delete(key)
          if (isTauri) {
            await callNative('SecureStorage', 'delete', { key }).catch(() => {})
          } else {
            await webStore.delete(key)
          }
          return true
        },

        clear: async () => {
          if (!isCapacitor) {
            memory.clear()
            if (isTauri) await callNative('SecureStorage', 'clear').catch(() => {})
            else await webStore.clear()
          } else {
            await capacitorCall('clear')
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
