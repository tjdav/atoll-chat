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
    context: (_pluginContext) => (_instanceContext) => ({
      isAuthenticated: () => false,
      session: () => null,
      deriveIdentityKey
    })
  },
  client: {
    context: (_pluginContext) => {
      const listeners = new Set()
      let session = null
      let bootPromise = null

      const fromBase64Url = (value) => {
        if (typeof value !== 'string' || !value) return ''
        try {
          let b64 = value.replace(/-/g, '+').replace(/_/g, '/')
          while (b64.length % 4 !== 0) b64 += '='
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
          if (bytes.length > 28) {
            try {
              const parsed = JSON.parse(new TextDecoder().decode(bytes.slice(28)))
              if (typeof parsed?.displayName === 'string') return parsed.displayName
            } catch {}
          }
          return new TextDecoder().decode(bytes)
        } catch {
          return value
        }
      }

      const deriveIdentityKey = async (exportKey) => {
        const key = await crypto.subtle.importKey('raw', exportKey, 'HKDF', false, ['deriveBits'])
        const bits = await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('identity-ed25519-v1') },
          key, 256
        )
        return new Uint8Array(bits)
      }

      const notify = (next) => {
        for (const callback of listeners) callback(next)
      }

      return (instanceContext) => ({
        deriveIdentityKey,
        async boot() {
          if (session) return session
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (!token || typeof globalThis.fetch !== 'function') return session
          if (!bootPromise) {
            bootPromise = (async () => {
              try {
                const res = await fetch('/api/v1/users/me', {
                  headers: { authorization: `Bearer ${token}` }
                })
                if (!res.ok) return null
                const me = await res.json().catch(() => null)
                if (!me?.id) return null
                const displayName = me.encrypted_display ? fromBase64Url(me.encrypted_display) : ''
                const next = {
                  user_id: me.id,
                  id: me.id,
                  displayName,
                  isAdmin: Boolean(me.is_owner || me.is_admin || (Array.isArray(me.roles) && me.roles.includes('owner'))),
                  is_owner: Boolean(me.is_owner),
                  roles: Array.isArray(me.roles) ? me.roles : []
                }
                session = next
                instanceContext?.storeActions?.set?.('user', next)
                notify(next)
                return next
              } catch {
                return null
              } finally {
                bootPromise = null
              }
            })()
          }
          return bootPromise
        },
        isAuthenticated: () => Boolean(session),
        session: () => session,
        onSessionChange(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener?.('abort', () => listeners.delete(callback), { once: true })
        },
        setSession(next) {
          session = next
          if (next) {
            instanceContext?.storeActions?.set?.('user', next)
          }
          notify(next)
        },
        async logout() {
          const token = globalThis.localStorage?.getItem?.('atoll_session_token')
          if (token && typeof globalThis.fetch === 'function') {
            try {
              await fetch('/api/v1/auth/logout', {
                method: 'POST',
                headers: { authorization: `Bearer ${token}` }
              })
            } catch {}
          }
          globalThis.localStorage?.removeItem?.('atoll_session_token')
          session = null
          instanceContext?.storeActions?.set?.('user', null)
          notify(null)
        }
      })
    }
  }
})
