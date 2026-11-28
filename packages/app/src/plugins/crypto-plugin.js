import { definePlugin } from 'coralite'

/** Level 2, position 20 — OPRF/MLS/session crypto facade. */
export default definePlugin({
  name: 'crypto',
  server: {
    context: (pluginContext) => (instanceContext) => ({ ready: () => false })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      opaque: () => null,
      mls: () => null,
      sessions: () => null
    })
  }
})
