import { definePlugin } from 'coralite'

/** Level 0, position 5 — server capabilities, cached once per session and refreshable on instance switch. */
export default definePlugin({
  name: 'capabilities',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      get: () => ({}),
      refresh: async () => ({})
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { installInstanceFetch } = await import('../lib/instance.js')
      // Installed before any plugin or component issues a server request.
      installInstanceFetch()
      const TARGET_MAJOR = 3
      // Feature flags are off when the server cannot be reached: callers keep
      // working instead of crashing, and a later call retries the fetch.
      const DEFAULT_CAPABILITIES = Object.freeze({
        calling: false,
        sessions_enabled: false,
        client_events_enabled: false,
        extension_proxy_enabled: false,
        link_preview_proxy_enabled: false,
        storage_presign_supported: false,
        key_transparency_enabled: false,
        altcha: Object.freeze({ enabled: false })
      })
      let cached = null
      let incompatible = false
      let lastError = null

      const validate = (capabilities) => {
        if (!capabilities || typeof capabilities !== 'object') {
          throw new Error('Capabilities response is not an object')
        }
        const major = Number.parseInt(String(capabilities.version ?? '').split('.')[0], 10)
        incompatible = Number.isFinite(major) && major !== TARGET_MAJOR
        const protocol = capabilities.websocket?.protocol
        if (protocol && protocol !== 'pusher-v7') {
          console.warn(`[capabilities] unexpected websocket protocol '${protocol}'`)
        }
        return capabilities
      }

      const load = async (origin = '') => {
        const base = origin ? origin.replace(/\/+$/, '') : ''
        const response = await fetch(`${base}/api/v1/capabilities`)
        if (!response.ok) throw new Error(`Capabilities fetch failed with ${response.status}`)
        cached = validate(await response.json())
        lastError = null
        return cached
      }

      const loadOrDefaults = async (origin = '') => {
        try {
          return await load(origin)
        } catch (error) {
          lastError = error
          return DEFAULT_CAPABILITIES
        }
      }

      return (_instanceContext) => ({
        get: async () => cached ?? loadOrDefaults(),
        refresh: async (origin = '') => {
          cached = null
          return loadOrDefaults(origin)
        },
        /** The last failed capabilities fetch, or null. */
        lastError: () => lastError,
        /** True once real server capabilities are cached. */
        available: () => cached != null,
        clear: () => {
          cached = null
          incompatible = false
        },
        /** True when a feature flag is present in the cached capabilities. */
        has: (feature) => Boolean(cached?.[feature]),
        version: () => cached?.version ?? null,
        websocket: () => cached?.websocket ?? null,
        protocol: () => cached?.websocket?.protocol ?? null,
        /** True when the server's major API version differs from this client's. */
        incompatible: () => incompatible
      })
    }
  }
})
