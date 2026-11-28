import { definePlugin } from 'coralite'

/** Level 2, position 23 — read-aloud facade. */
export default definePlugin({
  name: 'speech',
  server: {
    context: (pluginContext) => (instanceContext) => ({ voices: () => [] })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      voices: () => [],
      speak: async () => {},
      stop: () => {}
    })
  }
})
