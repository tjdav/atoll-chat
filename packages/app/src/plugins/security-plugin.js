import { definePlugin } from 'coralite'

/** Level 3, position 31 — safety numbers and identity-change handling. */
export default definePlugin({
  name: 'security',
  server: {
    context: (pluginContext) => (instanceContext) => ({ mode: () => 'strict' })
  },
  client: {
    context: (pluginContext) => {
      const listeners = new Set()
      return (instanceContext) => ({
        mode: () => globalThis.SAFETY_NUMBER_MODE ?? 'strict',
        onIdentityChange(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        },
        identityChanged: (info) => {
          for (const callback of listeners) callback(info)
        },
        safetyNumber: async (identityPublicKey) => {
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', identityPublicKey))
          return [...hash.slice(0, 6)].map((byte) => String(byte).padStart(3, '0')).join(' ')
        }
      })
    }
  }
})
