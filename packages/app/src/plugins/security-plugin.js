import { definePlugin } from 'coralite'

/** Level 3, position 31 - safety numbers, identity-change handling and emergency wipe. */
export default definePlugin({
  name: 'security',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ mode: () => 'strict' })
  },
  client: {
    context: async (_pluginContext) => {
      const { blobCache } = await import('../lib/blob-cache.js')
      const { computeSafetyNumber } = await import('../lib/security/safety-numbers.js')
      const listeners = new Set()

      return (instanceContext) => ({
        mode: () => globalThis.SAFETY_NUMBER_MODE ?? 'strict',
        onIdentityChange(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        },
        identityChanged(info) {
          for (const callback of listeners) callback(info)
        },
        /**
         * 60-digit safety number for two parties, in 12 groups of 5.
         *
         * @param {Uint8Array} theirIdentityKey
         * @param {Uint8Array} ownIdentityKey
         */
        safetyNumber: (theirIdentityKey, ownIdentityKey) => computeSafetyNumber(theirIdentityKey, ownIdentityKey),

        /**
         * Erases every piece of local state, then returns to the auth gate.
         * Requires the literal confirmation word.
         *
         * @param {{ confirm: string, userId?: string }} options
         */
        async executeWipe({ confirm, userId } = {}) {
          if (String(confirm ?? '').trim() !== 'WIPE') {
            throw new Error('Type WIPE to confirm the emergency wipe')
          }

          const safe = async (fn) => {
            try {
              await fn()
            } catch {}
          }

          const target = userId ?? instanceContext.auth.session()?.user_id ?? null
          if (target && instanceContext.storage.remove) {
            await safe(() => instanceContext.storage.remove(target))
          }
          await safe(() => instanceContext.secureStorage.clear())

          blobCache.clear()
          await safe(async () => {
            const { clearVideoStreamCache } = await import('../lib/media/video-stream.js')
            await clearVideoStreamCache({ all: true })
          })
          try {
            globalThis.localStorage?.clear?.()
          } catch {}
          try {
            globalThis.sessionStorage?.clear?.()
          } catch {}
          try {
            const registration = await globalThis.navigator?.serviceWorker?.getRegistration?.()
            await registration?.unregister?.()
          } catch {}

          globalThis.location?.assign?.('/')
          return true
        }
      })
    }
  }
})
