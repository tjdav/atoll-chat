import { definePlugin } from 'coralite'

/** Level 0, position 5 — server capabilities, cached once per session. */
export default definePlugin({
  name: 'capabilities',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      get: () => ({})
    })
  },
  client: {
    context: (pluginContext) => {
      let cached = null
      return (instanceContext) => ({
        get: async () => {
          if (!cached) {
            const response = await fetch('/api/v1/capabilities')
            cached = await response.json()
          }
          return cached
        }
      })
    }
  }
})
