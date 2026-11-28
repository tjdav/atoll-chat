import { definePlugin } from 'coralite'

/** Level 3, position 24 — voice/video call facade. */
export default definePlugin({
  name: 'call',
  server: { context: (pluginContext) => (instanceContext) => ({ active: () => null }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      active: () => null,
      start: async () => null,
      end: async () => {}
    })
  }
})
