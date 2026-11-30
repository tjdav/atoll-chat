import { definePlugin } from 'coralite'

const IDENTITY_KEY_INFO = 'identity-ed25519-v1'

async function deriveIdentityKey(exportKey) {
  const key = await crypto.subtle.importKey('raw', exportKey, 'HKDF', true, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(IDENTITY_KEY_INFO) },
    key,
    { name: 'Ed25519' },
    false,
    ['sign', 'verify']
  )
}

/** Level 1, position 6 — auth session boot and identity key derivation. */
export default definePlugin({
  name: 'auth',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      isAuthenticated: () => false,
      session: () => null,
      deriveIdentityKey
    })
  },
  client: {
    context: (pluginContext) => {
      const listeners = new Set()
      let session = null
      const deriveIdentityKey = async (exportKey) => {
        const key = await crypto.subtle.importKey('raw', exportKey, 'HKDF', false, ['deriveBits'])
        const bits = await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('identity-ed25519-v1') },
          key, 256
        )
        return new Uint8Array(bits)
      }
      return (instanceContext) => ({
        deriveIdentityKey,
        async boot() {
          return session
        },
        isAuthenticated: () => Boolean(session),
        session: () => session,
        onSessionChange(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener('abort', () => listeners.delete(callback), { once: true })
        },
        setSession(next) {
          session = next
          for (const callback of listeners) callback(next)
        }
      })
    }
  }
})
