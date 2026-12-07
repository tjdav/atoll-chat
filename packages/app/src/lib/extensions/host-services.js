import { getSessionToken } from '../auth/token-store.js'
import { seal } from '../x25519-envelope.js'

const CORE_PLUGIN_NAMES = [
  'auth', 'sync', 'socket', 'crypto', 'chat', 'call', 'session', 'turn',
  'p2p', 'push', 'notificationRouter', 'command', 'outbox', 'kt',
  'security', 'blocked', 'settings', 'biometrics', 'pickers', 'icons',
  'floating', 'transcription', 'speech', 'deepLink', 'lifecycle', 'storeActions'
]

/**
 * Bridges packages/app's 33 Coralite plugins into the services bag expected by
 * @atoll/extend's ExtensionRuntime and createCtx().
 *
 * @param {object} instanceContext - Coralite plugin instance context containing Layer 0 plugins.
 * @returns {object} Host services bag.
 */
export function resolveHostServices(instanceContext = {}) {
  const localKvFallback = new Map()

  const getKvStore = () => {
    const userId = instanceContext.auth?.session?.()?.user_id ?? '__anon__'
    const db = instanceContext.storage?.open?.(userId)
    if (db && db.tables) {
      if (!db.tables.ext_storage) db.tables.ext_storage = new Map()
      return db.tables.ext_storage
    }
    return localKvFallback
  }

  const getAuthToken = async () => {
    const secure = await instanceContext.secureStorage?.get?.('session_token')
    if (secure) return secure
    return getSessionToken()
  }

  const proxyFetch = (userUrl) => async (url, init = {}, meta = {}) => {
    const caps = await instanceContext.capabilities?.get?.()
    const proxyKey = caps?.extension_proxy_key ?? null
    if (!proxyKey) {
      throw new Error('Extension proxy is disabled on this instance (extension_proxy_key is unavailable).')
    }

    const envelope = await seal({
      url,
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: init?.body ?? null,
      extension_id: meta?.extensionId ?? null,
      user_url: userUrl
    }, proxyKey, 'extension-proxy-v1')

    const token = await getAuthToken()
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`

    return globalThis.fetch('/api/v1/extensions/proxy', {
      method: 'POST',
      headers,
      body: JSON.stringify(envelope),
      signal: meta?.signal ?? init?.signal
    })
  }

  const corePlugins = {}
  for (const name of CORE_PLUGIN_NAMES) {
    if (instanceContext[name] !== undefined) {
      corePlugins[name] = instanceContext[name]
    }
  }

  const sessionPlugin = instanceContext.session
  const sessionTransport = sessionPlugin ? {
    list: (roomId) => sessionPlugin.list(roomId),
    create: async (roomId, opts) => {
      const token = await getAuthToken()
      const headers = { 'content-type': 'application/json' }
      if (token) headers.authorization = `Bearer ${token}`
      const res = await globalThis.fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(opts)
      })
      if (!res.ok) throw new Error(`Session create failed with ${res.status}`)
      return res.json()
    },
    join: (roomId, sessionId) => sessionPlugin.join(roomId, sessionId),
    leave: (roomId, sessionId) => sessionPlugin.leave(roomId, sessionId),
    heartbeat: async (roomId, sessionId) => {
      const token = await getAuthToken()
      const headers = token ? { authorization: `Bearer ${token}` } : {}
      await globalThis.fetch(
        `/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/heartbeat`,
        { method: 'POST', headers }
      )
    },
    sendSignal: async (roomId, sessionId, payload) => {
      const token = await getAuthToken()
      const headers = { 'content-type': 'application/json' }
      if (token) headers.authorization = `Bearer ${token}`
      const res = await globalThis.fetch(
        `/api/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}/signal`,
        { method: 'POST', headers, body: JSON.stringify(payload) }
      )
      if (!res.ok) throw new Error(`Session signal failed with ${res.status}`)
      return res.json().catch(() => ({}))
    },
    onSignal: (roomId, sessionId, callback, signal) => {
      // The server emits session.signal on the user channel; filter to this session.
      const unsub = instanceContext.socket?.on?.('session.signal', (event) => {
        if (event?.room_id && event.room_id !== roomId) return
        if (event?.session_id && event.session_id !== sessionId) return
        callback(event)
      }, signal)
      return () => (typeof unsub === 'function' ? unsub() : {})
    },
    onRosterChange: (roomId, sessionId, callback, signal) => {
      const unsub = instanceContext.socket?.on?.('session.updated', (event) => {
        if (event?.room_id && event.room_id !== roomId) return
        if (event?.session_id && event.session_id !== sessionId) return
        callback(event)
      }, signal)
      return () => (typeof unsub === 'function' ? unsub() : {})
    }
  } : null

  return {
    platform: instanceContext.platform?.category?.() ?? 'desktop',
    runtime: instanceContext.platform?.runtime ?? 'web',
    capabilities: instanceContext.capabilities,
    $state: instanceContext.storeActions
      ? Object.freeze({ get: (key) => instanceContext.storeActions.get(key) })
      : undefined,

    storage: {
      get: (key) => getKvStore().get(key) ?? null,
      set: (key, value) => getKvStore().set(key, value),
      delete: (key) => getKvStore().delete(key),
      clear: (prefix) => {
        const kv = getKvStore()
        for (const k of [...kv.keys()]) {
          if (!prefix || k.startsWith(prefix)) kv.delete(k)
        }
      }
    },

    preferences: instanceContext.preferences,
    secureStorage: instanceContext.secureStorage,

    navigate: (target, opts) => instanceContext.router?.navigate?.(target, opts),
    back: () => instanceContext.router?.back?.(),
    present: (opts) => instanceContext.router?.present?.(opts),
    dismiss: () => instanceContext.router?.dismiss?.(),

    toast: (message, opts = {}) => {
      instanceContext.storeActions?.set?.('toast', { message, ...opts, ts: Date.now() })
    },
    notify: (message, opts = {}) => {
      instanceContext.notificationRouter?.show?.({ message, ...opts })
    },
    openExternal: (url) => {
      let parsed
      try {
        parsed = new URL(url)
      } catch {
        throw new Error(`Invalid external URL: '${url}'`)
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Blocked non-HTTP(S) external URL protocol: '${parsed.protocol}'`)
      }
      globalThis.open?.(parsed.href, '_blank', 'noopener,noreferrer')
    },
    asset: (path) => `/assets/extensions/${String(path).replace(/^\/+/, '')}`,
    t: (key, vars) => instanceContext.i18n ? instanceContext.i18n.t(key, vars) : key,

    fetch: proxyFetch(false),
    fetchUserUrl: proxyFetch(true),

    sessionTransport,
    corePlugins
  }
}
