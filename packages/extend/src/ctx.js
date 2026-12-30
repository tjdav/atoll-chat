import {
  DEFAULT_MAX_PREFERENCE_BYTES,
  DEFAULT_STORAGE_QUOTA_BYTES,
  RESERVED_KEY_LEADING_CHAR,
  RESERVED_PREFERENCE_KEYS,
  RESERVED_PREFERENCE_PREFIXES
} from './constants.js'

const CORE_PLUGIN_KEYS = Object.freeze([
  'auth',
  'sync',
  'socket',
  'crypto',
  'chat',
  'call',
  'session',
  'turn',
  'p2p',
  'push',
  'notificationRouter',
  'command',
  'outbox',
  'kt',
  'bot',
  'capsule',
  'security',
  'blocked',
  'settings',
  'biometrics',
  'pickers',
  'icons',
  'floating',
  'transcription',
  'speech',
  'deepLink',
  'lifecycle',
  'storeActions'
])

/**
 * Creates a fresh context (ctx) object for an extension invocation point.
 *
 * @param {object} options
 * @param {object} options.extension - Normalized extension object.
 * @param {object} [options.services] - Bag of backing service implementations.
 * @param {object} [options.invocation] - Invocation parameters.
 * @param {object} [options.limits] - Configurable storage/preference byte quotas.
 * @param {number} [options.limits.maxStorageBytes] - Per-extension storage cap (default 5 MB; Infinity to disable).
 * @param {number} [options.limits.maxPreferenceValueBytes] - Per-value preference cap (default 64 KB; Infinity to disable).
 * @param {Map<string, Map<string, number>>} [options.storageUsage] - Shared byte-usage tracker per extension.
 * @returns {object} Fresh ctx object.
 */
export function createCtx({ extension, services = {}, invocation = {}, limits = {}, storageUsage = null }) {
  if (!extension || typeof extension !== 'object' || !extension.id) {
    throw new Error('createCtx requires a valid extension object with an id')
  }

  const maxStorageBytes = limits.maxStorageBytes ?? DEFAULT_STORAGE_QUOTA_BYTES
  const maxPreferenceValueBytes = limits.maxPreferenceValueBytes ?? DEFAULT_MAX_PREFERENCE_BYTES

  const surface = invocation.surface ?? null
  const scope = invocation.scope ?? null
  const selection = invocation.selection ?? null
  const position = invocation.position ?? null
  const signal = invocation.signal ?? services.signal ?? new AbortController().signal

  const declaredPermissions = new Set(Array.isArray(extension.permissions) ? extension.permissions : [])
  const secretKeys = new Set(
    Array.isArray(extension.settings)
      ? extension.settings.filter((s) => s && s.type === 'secret').map((s) => s.key)
      : []
  )

  const hasPermission = (permission) => {
    if (!declaredPermissions.has(permission)) return false
    if (typeof services.hasPermission === 'function') {
      return Boolean(services.hasPermission(extension.id, permission))
    }
    return true
  }

  const keyPrefix = `ext:${extension.id}:`

  const storage = createScopedStorage({
    extensionId: extension.id,
    keyPrefix,
    hasPermission,
    backing: services.storage,
    maxStorageBytes,
    storageUsage
  })

  const preferences = createScopedPreferences({
    extensionId: extension.id,
    keyPrefix,
    secretKeys,
    backing: services.preferences,
    secureStorage: services.secureStorage,
    maxPreferenceValueBytes
  })

  const guardedFetch = (methodName) => async (url, init) => {
    if (!hasPermission('network')) {
      throw new Error(`Extension '${extension.id}' does not declare the 'network' permission required for ctx.${methodName}().`)
    }
    assertAllowedDomain(extension, url)
    const impl = services[methodName]
    if (typeof impl !== 'function') {
      throw new Error(`ctx.${methodName} is not available. The network plugin is not registered.`)
    }
    return impl(url, init, { extensionId: extension.id, signal })
  }

  const ctx = {
    id: extension.id,
    $state: services.$state ?? undefined,
    capabilities: services.capabilities ?? undefined,
    platform: services.platform ?? 'desktop',
    runtime: services.runtime ?? 'web',
    state: services.state ?? {},
    signal,
    storage,
    preferences,
    surface,
    scope,
    selection,
    position,
    onScopeChange: typeof invocation.onScopeChange === 'function'
      ? invocation.onScopeChange
      : () => () => {},
    navigate: requireService('navigate', services, 'router'),
    back: requireService('back', services, 'router'),
    present: requireService('present', services, 'router'),
    dismiss: requireService('dismiss', services, 'router'),
    toast: requireService('toast', services, 'toast'),
    notify: requireService('notify', services, 'notification'),
    openExternal: requireService('openExternal', services, 'external-link'),
    asset: requireService('asset', services, 'asset'),
    hasPermission,
    fetch: guardedFetch('fetch'),
    fetchUserUrl: guardedFetch('fetchUserUrl'),
    emit: (eventName, detail) => {
      if (typeof services.emit !== 'function') {
        throw new Error('ctx.emit is not available. The extension runtime is not attached.')
      }
      return services.emit(extension.id, eventName, detail)
    },
    t: requireService('t', services, 'i18n')
  }

  // Sandboxed schema-enforced sessions facade for extensions declaring sessions[]
  if (Array.isArray(extension.sessions) && extension.sessions.length > 0 && services.sessions) {
    ctx.sessions = services.sessions
  }

  // Gate raw Layer 0 core plugins exclusively to first-party core.* extensions
  if (extension.id.startsWith('core.') && services.corePlugins && typeof services.corePlugins === 'object') {
    for (const key of CORE_PLUGIN_KEYS) {
      if (services.corePlugins[key] !== undefined) {
        ctx[key] = services.corePlugins[key]
      }
    }
  }

  // Standard extensions receive only the safe bot helper facade (operator
  // helpers, queue list/respond, metadata, key lifecycle and reconnect hints),
  // never the raw bot plugin's management/full API surface.
  if (!ctx.bot && services.botExtensionApi) {
    ctx.bot = services.botExtensionApi
  }

  return ctx
}

function createScopedStorage({ extensionId, keyPrefix, hasPermission, backing, maxStorageBytes, storageUsage }) {
  const usageMap = storageUsage
    ? (storageUsage.get(extensionId) ?? (storageUsage.set(extensionId, new Map()), storageUsage.get(extensionId)))
    : new Map()

  const ensurePermAndMethod = (method) => {
    if (!hasPermission('storage')) {
      throw new Error(`Extension '${extensionId}' does not declare the 'storage' permission required for ctx.storage.${method}().`)
    }
    if (!backing || typeof backing[method] !== 'function') {
      throw new Error(`ctx.storage.${method} is not available.`)
    }
  }

  return {
    get: (key) => {
      ensurePermAndMethod('get')
      return backing.get(`${keyPrefix}${key}`)
    },
    set: (key, value) => {
      ensurePermAndMethod('set')
      const nextBytes = measureByteSize(value)
      if (Number.isFinite(maxStorageBytes)) {
        const prevBytes = usageMap.get(key) ?? 0
        let total = 0
        for (const bytes of usageMap.values()) total += bytes
        if (total - prevBytes + nextBytes > maxStorageBytes) {
          throw new Error(
            `Extension '${extensionId}' exceeded its ctx.storage quota of ${maxStorageBytes} bytes.`
          )
        }
      }
      usageMap.set(key, nextBytes)
      return backing.set(`${keyPrefix}${key}`, value)
    },
    delete: (key) => {
      ensurePermAndMethod('delete')
      usageMap.delete(key)
      return backing.delete(`${keyPrefix}${key}`)
    },
    clear: () => {
      ensurePermAndMethod('clear')
      usageMap.clear()
      return backing.clear(keyPrefix)
    }
  }
}

function createScopedPreferences({ extensionId, keyPrefix, secretKeys, backing, secureStorage, maxPreferenceValueBytes }) {
  const validateKey = (key) => {
    if (typeof key !== 'string' || !key) {
      throw new Error(`Extension '${extensionId}' preference key must be a non-empty string.`)
    }
    if (key.startsWith(RESERVED_KEY_LEADING_CHAR)) {
      throw new Error(`Extension '${extensionId}' cannot access reserved '_' preference key '${key}'.`)
    }
    if (RESERVED_PREFERENCE_KEYS.includes(key)) {
      throw new Error(`Extension '${extensionId}' cannot access reserved preference key '${key}'.`)
    }
    for (const pfx of RESERVED_PREFERENCE_PREFIXES) {
      if (key.startsWith(pfx)) {
        throw new Error(`Extension '${extensionId}' cannot access reserved prefix '${pfx}' in preference key '${key}'.`)
      }
    }
  }

  const requirePrefMethod = (method) => {
    if (!backing || typeof backing[method] !== 'function') {
      throw new Error(`ctx.preferences.${method} is not available.`)
    }
  }

  const requireSecureMethod = (method) => {
    if (!secureStorage || typeof secureStorage[method] !== 'function') {
      throw new Error(`ctx.preferences.${method} for secret key requires secureStorage service.`)
    }
  }

  return {
    get: async (key) => {
      validateKey(key)
      if (secretKeys.has(key)) {
        requireSecureMethod('get')
        const val = await secureStorage.get(`${keyPrefix}${key}`)
        return val !== null && val !== undefined && val !== ''
      }
      requirePrefMethod('get')
      return backing.get(`${keyPrefix}${key}`)
    },
    set: (key, value) => {
      validateKey(key)
      if (secretKeys.has(key)) {
        requireSecureMethod('set')
        return secureStorage.set(`${keyPrefix}${key}`, value)
      }
      requirePrefMethod('set')
      const bytes = measureByteSize(value)
      if (Number.isFinite(maxPreferenceValueBytes) && bytes > maxPreferenceValueBytes) {
        throw new Error(
          `Extension '${extensionId}' preference '${key}' (${bytes} bytes) exceeds the ${maxPreferenceValueBytes}-byte limit.`
        )
      }
      return backing.set(`${keyPrefix}${key}`, value)
    },
    delete: (key) => {
      validateKey(key)
      if (secretKeys.has(key)) {
        requireSecureMethod('delete')
        return secureStorage.delete(`${keyPrefix}${key}`)
      }
      requirePrefMethod('delete')
      return backing.delete(`${keyPrefix}${key}`)
    },
    subscribe: (key, callback, opts) => {
      validateKey(key)
      if (secretKeys.has(key)) {
        throw new Error(`Extension '${extensionId}' cannot subscribe to write-only secret setting '${key}'.`)
      }
      requirePrefMethod('subscribe')
      return backing.subscribe(`${keyPrefix}${key}`, callback, opts)
    }
  }
}

function assertAllowedDomain(extension, url) {
  if (!Array.isArray(extension.domains) || extension.domains.length === 0) return
  let hostname
  try {
    hostname = new URL(url).hostname.toLowerCase()
  } catch {
    throw new Error(`Extension '${extension.id}' passed invalid URL '${url}' to ctx.fetch().`)
  }
  const allowed = extension.domains.some((pattern) => {
    const p = pattern.toLowerCase()
    if (p.startsWith('*.')) {
      const suffix = p.slice(1) // ".example.com"
      return hostname.endsWith(suffix) && hostname.length > suffix.length
    }
    return hostname === p
  })
  if (!allowed) {
    throw new Error(
      `Extension '${extension.id}' cannot fetch '${hostname}'; allowed domains: ${extension.domains.join(', ')}.`
    )
  }
}

function measureByteSize(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return new TextEncoder().encode(serialized).byteLength
}

function requireService(name, services, pluginName) {
  return (...args) => {
    const impl = services[name]
    if (typeof impl !== 'function') {
      const pluginText = pluginName ? `The ${pluginName} plugin` : 'The plugin that provides it'
      throw new Error(`ctx.${name} is not available. ${pluginText} is not registered.`)
    }
    return impl(...args)
  }
}
