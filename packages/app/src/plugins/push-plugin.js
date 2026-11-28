import { definePlugin } from 'coralite'

/** Level 3, position 27 — push token registration. */
export default definePlugin({
  name: 'push',
  server: { context: (pluginContext) => (instanceContext) => ({ token: () => null }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      token: () => null,
      register: async () => {},
      onNotification: () => {}
    })
  }
})
