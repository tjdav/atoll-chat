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
      let cached = null

      const load = async (origin = '') => {
        const base = origin ? origin.replace(/\/+$/, '') : ''
        const response = await fetch(`${base}/api/v1/capabilities`)
        if (!response.ok) throw new Error(`Capabilities fetch failed with ${response.status}`)
        cached = await response.json()
        return cached
      }

      return (_instanceContext) => ({
        get: async () => cached ?? load(),
        refresh: async (origin = '') => {
          cached = null
          return load(origin)
        },
        clear: () => { cached = null }
      })
    }
  }
})
