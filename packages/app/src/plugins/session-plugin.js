import { definePlugin } from 'coralite'

/** Level 3, position 25 — persistent sessions facade. */
export default definePlugin({
  name: 'session',
  server: { context: (pluginContext) => (instanceContext) => ({ list: () => [] }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      list: () => [],
      join: async () => null,
      leave: async () => {}
    })
  }
})
