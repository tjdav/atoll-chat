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
    context: (_pluginContext) => {
      const TARGET_MAJOR = 3
      let cached = null
      let incompatible = false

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
        return cached
      }

      return (_instanceContext) => ({
        get: async () => cached ?? load(),
        refresh: async (origin = '') => {
          cached = null
          return load(origin)
        },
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
