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

/** Level 1, position 6 — auth session boot, identity key derivation, and AES-GCM profile crypto. */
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
    context: async (_pluginContext) => {
      const { getSessionToken, setSessionToken, clearSessionToken } = await import('../lib/auth/token-store.js')
      const { ed25519 } = await import('@noble/curves/ed25519.js')
      const { hkdf, expand } = await import('@noble/hashes/hkdf.js')
      const { sha256 } = await import('@noble/hashes/sha2.js')

      // Public half of the derived identity key from the same HKDF output
      // (WebCrypto cannot export the public key of a non-extractable key).
      const deriveIdentityPublicKey = (exportKey) => ed25519.getPublicKey(
        hkdf(sha256, exportKey, new Uint8Array(32), new TextEncoder().encode('identity-ed25519-v1'), 32)
      )

      const decodeBase64Url = (value) => {
        let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
      }

      const encodeBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

      // Populate the in-memory token before any component runs (Phase 1 is
      // awaited during plugin initialization). Legacy Web Storage tokens are
      // migrated into secure storage and deleted.
      {
        const legacy = globalThis.localStorage?.getItem?.('atoll_session_token')
        const storage = _pluginContext?.secureStorage
        if (legacy) {
          setSessionToken(legacy)
          if (typeof storage?.set === 'function') {
            try {
              await storage.set('session_token', legacy)
              globalThis.localStorage?.removeItem?.('atoll_session_token')
            } catch {}
          }
        } else {
          const stored = await Promise.resolve(storage?.get?.('session_token')).catch(() => null)
          if (stored) setSessionToken(stored)
        }
      }
      const {
        deriveProfileKey,
        sealProfileField,
        openProfileField
      } = await import('../lib/crypto/profile-crypto.js')
      const {
        decodeUserProfile,
        deleteUserAvatar,
        encodeUserProfile,
        loadUserAvatar,
        uploadUserAvatar
      } = await import('../lib/profile/user-avatar.js')

      const listeners = new Set()
      let session = null
      let sessionFromCache = false
      // HTTP status of the last /users/me boot attempt (null when it succeeded
      // or never ran): the shell uses it to tell "invalid session" from
      // "server unreachable", which must keep the app usable offline.
      let bootStatus = null
      let bootPromise = null
      let revalidatePromise = null
      const BOOT_TIMEOUT_MS = 5000
      const SESSION_CACHE_KEY = 'cached_session_identity'
      const ACCOUNT_USERNAME_KEY = 'account_username'
      const SESSION_CACHE_VERSION = 1
      const backfilledDisplayNames = new Set()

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

      const tokenFingerprint = (token) => encodeBase64Url(
        sha256(new TextEncoder().encode(String(token ?? '')))
      )

      const readCachedIdentity = async (instanceContext, token) => {
        if (!token) return null
        try {
          const raw = await instanceContext?.secureStorage?.get?.(SESSION_CACHE_KEY)
          if (!raw) return null
          const parsed = JSON.parse(String(raw))
          if (!parsed || parsed.version !== SESSION_CACHE_VERSION) return null
          if (parsed.tokenHash !== tokenFingerprint(token)) return null
          const cached = parsed.session
          if (!cached || typeof cached !== 'object' || !cached.user_id) return null
          return {
            ...cached,
            user_id: String(cached.user_id),
            id: String(cached.id ?? cached.user_id),
            displayName: typeof cached.displayName === 'string' ? cached.displayName : '',
            avatarFileId: cached.avatarFileId ?? null,
            avatarMeta: cached.avatarMeta && typeof cached.avatarMeta === 'object' ? cached.avatarMeta : null,
            isAdmin: Boolean(cached.isAdmin),
            is_owner: Boolean(cached.is_owner),
            roles: Array.isArray(cached.roles) ? cached.roles.filter((role) => typeof role === 'string') : []
          }
        } catch {
          return null
        }
      }

      const writeCachedIdentity = async (instanceContext, next, token) => {
        if (!next?.user_id || !token) return
        try {
          await instanceContext?.secureStorage?.set?.(SESSION_CACHE_KEY, JSON.stringify({
            version: SESSION_CACHE_VERSION,
            tokenHash: tokenFingerprint(token),
            session: next
          }))
        } catch {}
      }

      const clearCachedIdentity = async (instanceContext) => {
        try {
          await instanceContext?.secureStorage?.delete?.(SESSION_CACHE_KEY)
        } catch {}
      }

      const readStoredUsername = async (instanceContext, userId) => {
        if (!userId) return ''
        try {
          const raw = await instanceContext?.secureStorage?.get?.(ACCOUNT_USERNAME_KEY)
          if (!raw) return ''
          const parsed = JSON.parse(String(raw))
          if (!parsed || parsed.user_id !== userId) return ''
          return String(parsed.username ?? '').trim()
        } catch {
          return ''
        }
      }

      const writeStoredUsername = async (instanceContext, userId, username) => {
        const trimmed = String(username ?? '').trim()
        if (!trimmed || !userId) return false
        try {
          await instanceContext?.secureStorage?.set?.(ACCOUNT_USERNAME_KEY, JSON.stringify({
            user_id: String(userId),
            username: trimmed
          }))
          return true
        } catch {
          return false
        }
      }

      // Legacy accounts registered before blank display names defaulted to the
      // username can be repaired once they sign in again on this device.
      const maybeBackfillDisplayName = async (instanceContext, me, displayName, token) => {
        if (!me?.id || me.encrypted_display || !displayName || !token) return
        const marker = `${me.id}:${displayName}`
        if (backfilledDisplayNames.has(marker)) return
        backfilledDisplayNames.add(marker)
        try {
          const key = await resolveProfileKey(instanceContext)
          if (!key) return
          const encrypted = await sealProfileField(displayName, key)
          await fetch('/api/v1/users/me', {
            method: 'PATCH',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ encrypted_display: encrypted })
          })
        } catch {}
      }

      const restoreCachedIdentity = async (instanceContext, token) => {
        const cached = await readCachedIdentity(instanceContext, token)
        if (!cached) return null
        session = cached
        sessionFromCache = true
        instanceContext?.storeActions?.set?.('user', cached)
        notify(cached)
        return cached
      }

      const saveActiveSession = async (instanceContext, next, token) => {
        session = next
        sessionFromCache = false
        instanceContext?.storeActions?.set?.('user', next)
        notify(next)
        await writeCachedIdentity(instanceContext, next, token)
        return next
      }

      const clearLocalSession = async (instanceContext) => {
        clearSessionToken()
        try {
          await instanceContext?.secureStorage?.delete?.('session_token')
        } catch {}
        try {
          await instanceContext?.secureStorage?.delete?.(ACCOUNT_USERNAME_KEY)
        } catch {}
        await clearCachedIdentity(instanceContext)
        session = null
        sessionFromCache = false
        instanceContext?.storeActions?.set?.('user', null)
        notify(null)
      }

      const resolveProfileKey = async (instanceContext) => {
        const exportKey = await instanceContext?.secureStorage?.get?.('derived:identity_private_key')
        if (!exportKey) return null
        return deriveProfileKey(exportKey)
      }

      const sessionFromMe = async (me, instanceContext) => {
        const key = await resolveProfileKey(instanceContext)
        let displayName = ''
        if (me.encrypted_display && key) {
          try {
            displayName = await openProfileField(me.encrypted_display, key)
          } catch {}
        }
        if (!String(displayName ?? '').trim()) {
          displayName = await readStoredUsername(instanceContext, me.id)
        }
        let profileRaw = ''
        if (me.profile && key) {
          try {
            profileRaw = await openProfileField(me.profile, key)
          } catch {}
        }
        const avatarFileId = me.avatar_file_id ?? null
        const { avatarMeta: storedAvatarMeta } = decodeUserProfile(profileRaw)
        const storedMetaId = storedAvatarMeta?.serverAttachmentId ?? storedAvatarMeta?.id
        const avatarMeta = avatarFileId && storedMetaId === avatarFileId
          ? storedAvatarMeta
          : null
        return {
          user_id: me.id,
          id: me.id,
          displayName,
          avatarFileId,
          avatarMeta,
          isAdmin: Boolean(me.is_owner || me.is_admin || (Array.isArray(me.roles) && me.roles.includes('owner'))),
          is_owner: Boolean(me.is_owner),
          roles: Array.isArray(me.roles) ? me.roles : []
        }
      }

      /** Restores the token from secure storage or legacy Web Storage without network I/O. */
      const restoreToken = async (instanceContext) => {
        let token = getSessionToken()
        const legacy = globalThis.localStorage?.getItem?.('atoll_session_token')
        if (legacy) {
          token = setSessionToken(legacy)
          const storage = instanceContext?.secureStorage
          if (typeof storage?.set === 'function') {
            try {
              await storage.set('session_token', legacy)
              globalThis.localStorage?.removeItem?.('atoll_session_token')
            } catch {}
          }
          return token
        }
        if (!token) {
          const stored = await Promise.resolve()
            .then(() => instanceContext?.secureStorage?.get?.('session_token'))
            .catch(() => null)
          token = setSessionToken(stored)
        }
        return token || null
      }

      return (instanceContext) => ({
        deriveIdentityKey,
        identityPublicKey: (exportKey) => deriveIdentityPublicKey(exportKey),
        /**
         * Key protecting room secrets (RMK) at rest. Derived from the OPAQUE
         * export key so it is stable per account and never stored.
         *
         * @param {Uint8Array} exportKey
         */
        roomSecretsKey: (exportKey) => hkdf(
          sha256,
          exportKey,
          new Uint8Array(32),
          new TextEncoder().encode('room-secrets-v1'),
          32
        ),
        /**
         * Derives the token-based symmetric keys (spec §3.3) and stores them in
         * secure storage. The raw OPRF token itself is never persisted.
         *
         * @param {string | Uint8Array} token
         */
        async storeDerivedKeys(token) {
          if (!token) return false
          const tokenBytes = typeof token === 'string' ? decodeBase64Url(token) : token
          const derive = (info) => expand(sha256, tokenBytes, new TextEncoder().encode(info), 32)
          await instanceContext?.secureStorage?.set?.('derived:display_name_key', encodeBase64Url(derive('display-name-encryption-v1')))
          await instanceContext?.secureStorage?.set?.('derived:device_name_key', encodeBase64Url(derive('device-name-encryption-v1')))
          await instanceContext?.secureStorage?.set?.('derived:preferences_key', encodeBase64Url(derive('preferences-encryption-v1')))
          return true
        },
        /** Key for the encrypted CoreCrypto keystore (MLS state at rest). */
        mlsKeystoreKey: (exportKey) => hkdf(
          sha256,
          exportKey,
          new Uint8Array(32),
          new TextEncoder().encode('mls-keystore-v1'),
          32
        ),
        async sealProfile(plaintext) {
          const key = await resolveProfileKey(instanceContext)
          if (!key) return null
          return sealProfileField(plaintext, key)
        },
        async openProfile(b64url) {
          const key = await resolveProfileKey(instanceContext)
          if (!key || !b64url) return ''
          try {
            return await openProfileField(b64url, key)
          } catch {
            return ''
          }
        },
        /** Loads the current user's avatar preview URL from the encrypted manifest. */
        async loadAvatar(opts = {}) {
          const current = session
          if (!current?.avatarFileId || !current?.avatarMeta) return ''
          const token = getSessionToken()
          if (!token) return ''
          try {
            return await loadUserAvatar(current.avatarMeta, { token, signal: opts.signal })
          } catch {
            return ''
          }
        },
        /** Encrypts and uploads a square avatar; returns its attachment manifest. */
        async uploadAvatar(squareBlob, opts = {}) {
          const token = getSessionToken()
          return uploadUserAvatar(squareBlob, {
            token,
            processAttachment: instanceContext?.media?.processAttachment,
            signal: opts.signal
          })
        },
        /** Removes the user's avatar reference server-side. */
        async deleteAvatar(opts = {}) {
          const token = getSessionToken()
          return deleteUserAvatar({ token, signal: opts.signal })
        },
        /**
         * PATCHes the encrypted display name and, when changed, the encrypted
         * profile payload holding the avatar attachment manifest.
         */
        async saveProfile({ displayName, avatarMeta = null, profileChanged = false, signal } = {}) {
          const token = getSessionToken()
          if (!token) {
            const error = new Error('Not authenticated')
            error.status = 401
            throw error
          }
          const key = await resolveProfileKey(instanceContext)
          const payload = {}
          if (typeof displayName === 'string') {
            if (!key) throw new Error('Missing profile key')
            payload.encrypted_display = await sealProfileField(displayName, key)
          }
          if (profileChanged) {
            if (avatarMeta) {
              if (!key) throw new Error('Missing profile key')
              payload.profile = await sealProfileField(encodeUserProfile({ avatarMeta }), key)
            } else {
              payload.profile = null
            }
          }
          const response = await fetch('/api/v1/users/me', {
            method: 'PATCH',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body: JSON.stringify(payload),
            signal
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) {
            const error = new Error(body.message || body.error || `Profile update failed (${response.status})`)
            error.status = response.status
            error.code = body.error
            throw error
          }
          const resolvedAvatarId = Object.prototype.hasOwnProperty.call(body, 'avatar_file_id')
            ? (body.avatar_file_id ?? null)
            : (session?.avatarFileId ?? null)
          const resolvedAvatarMeta = profileChanged
            ? (avatarMeta ?? null)
            : (session?.avatarMeta ?? null)
          const next = {
            ...(session ?? {}),
            displayName: typeof displayName === 'string' ? displayName : (session?.displayName ?? ''),
            avatarFileId: resolvedAvatarId,
            avatarMeta: resolvedAvatarMeta
          }
          session = next
          sessionFromCache = false
          instanceContext?.storeActions?.set?.('user', next)
          notify(next)
          await writeCachedIdentity(instanceContext, next, token)
          return next
        },
        restoreToken: () => restoreToken(instanceContext),
        rememberUsername(username, userId = session?.user_id ?? null) {
          return writeStoredUsername(instanceContext, userId, username)
        },
        async boot() {
          if (session) return session
          const token = await restoreToken(instanceContext)
          if (!token) return session
          if (typeof globalThis.fetch !== 'function') {
            return (await restoreCachedIdentity(instanceContext, token)) ?? session
          }
          if (!bootPromise) {
            bootPromise = (async () => {
              const controller = new AbortController()
              const timer = setTimeout(() => controller.abort(), BOOT_TIMEOUT_MS)
              try {
                const res = await fetch('/api/v1/users/me', {
                  headers: { authorization: `Bearer ${token}` },
                  signal: controller.signal
                })
                if (!res.ok) {
                  bootStatus = res.status
                  if (res.status === 401 || res.status === 403) {
                    await clearLocalSession(instanceContext)
                    return null
                  }
                  return (await restoreCachedIdentity(instanceContext, token)) ?? null
                }
                const me = await res.json().catch(() => null)
                if (!me?.id) return null
                const next = await sessionFromMe(me, instanceContext)
                void maybeBackfillDisplayName(instanceContext, me, next.displayName, token)
                bootStatus = null
                return saveActiveSession(instanceContext, next, token)
              } catch {
                bootStatus = null
                return (await restoreCachedIdentity(instanceContext, token)) ?? null
              } finally {
                clearTimeout(timer)
                bootPromise = null
              }
            })()
          }
          return bootPromise
        },
        /**
         * Revalidates a cached offline identity against /users/me and refreshes
         * the cached session. Transient failures keep the cached identity.
         */
        async revalidate() {
          const token = await restoreToken(instanceContext)
          if (!token || typeof globalThis.fetch !== 'function') return session
          if (revalidatePromise) return revalidatePromise
          revalidatePromise = (async () => {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), BOOT_TIMEOUT_MS)
            try {
              const res = await fetch('/api/v1/users/me', {
                headers: { authorization: `Bearer ${token}` },
                signal: controller.signal
              })
              if (!res.ok) {
                bootStatus = res.status
                if (res.status === 401 || res.status === 403) {
                  await clearLocalSession(instanceContext)
                  return null
                }
                return session
              }
              const me = await res.json().catch(() => null)
              if (!me?.id) return session
              const next = await sessionFromMe(me, instanceContext)
              void maybeBackfillDisplayName(instanceContext, me, next.displayName, token)
              bootStatus = null
              return saveActiveSession(instanceContext, next, token)
            } catch {
              bootStatus = null
              return session
            } finally {
              clearTimeout(timer)
              revalidatePromise = null
            }
          })()
          return revalidatePromise
        },
        /** Refetches and decrypts /users/me, updating the session and avatar live. */
        async refreshProfile() {
          const token = getSessionToken()
          if (!token || typeof globalThis.fetch !== 'function') return session
          try {
            const res = await fetch('/api/v1/users/me', {
              headers: { authorization: `Bearer ${token}` }
            })
            if (!res.ok) {
              if (res.status === 401 || res.status === 403) {
                bootStatus = res.status
                await clearLocalSession(instanceContext)
                return null
              }
              return session
            }
            const me = await res.json().catch(() => null)
            if (!me?.id) return session
            const next = await sessionFromMe(me, instanceContext)
            void maybeBackfillDisplayName(instanceContext, me, next.displayName, token)
            bootStatus = null
            return saveActiveSession(instanceContext, next, token)
          } catch {
            return session
          }
        },
        isAuthenticated: () => Boolean(session),
        /** True while the current session was restored from the offline cache. */
        isOfflineSession: () => sessionFromCache,
        /** HTTP status of the last failed boot check, or null. */
        bootStatus: () => bootStatus,
        session: () => session,
        onSessionChange(callback, signal) {
          listeners.add(callback)
          signal?.addEventListener?.('abort', () => listeners.delete(callback), { once: true })
        },
        setSession(next) {
          session = next
          sessionFromCache = false
          void clearCachedIdentity(instanceContext)
          if (next?.session_token) setSessionToken(next.session_token)
          else if (next === null) clearSessionToken()
          if (next) {
            instanceContext?.storeActions?.set?.('user', next)
          }
          notify(next)
        },
        getToken: () => getSessionToken(),
        /** Invalidates all previous recovery codes and returns the new set. */
        async regenerateRecoveryCodes() {
          const token = getSessionToken()
          const response = await fetch('/api/v1/users/me/recovery-codes/regenerate', {
            method: 'POST',
            headers: token ? { authorization: `Bearer ${token}` } : {}
          })
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}))
            const error = new Error(payload.error || `Recovery code regeneration failed with ${response.status}`)
            error.status = response.status
            error.code = payload.error
            throw error
          }
          const body = await response.json().catch(() => ({}))
          return Array.isArray(body.recovery_codes) ? body.recovery_codes : []
        },
        async logout() {
          const token = getSessionToken()
          if (token && typeof globalThis.fetch === 'function') {
            try {
              await fetch('/api/v1/auth/logout', {
                method: 'POST',
                headers: { authorization: `Bearer ${token}` }
              })
            } catch {}
          }
          await clearLocalSession(instanceContext)
        }
      })
    }
  }
})
