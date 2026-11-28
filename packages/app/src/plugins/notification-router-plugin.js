import { definePlugin } from 'coralite'

/** Level 3, position 28 — notification dispatch. */
export default definePlugin({
  name: 'notificationRouter',
  server: { context: (pluginContext) => (instanceContext) => ({ route: () => null }) },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      route: (notification) => notification?.category ?? 'message',
      show: () => {}
    })
  }
})
