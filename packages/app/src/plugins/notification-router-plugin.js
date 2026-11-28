import { definePlugin } from 'coralite'

/** Level 3, position 28 — notification dispatch. */
export default definePlugin({
  name: 'notificationRouter',
  server: { context: (pluginContext) => (instanceContext) => ({ route: () => null }) },
  client: {
    context: (pluginContext) => {
      const categories = Object.freeze({
        message: { border: 'standard', durationMs: 5000 },
        mention: { border: 'accent', durationMs: 10000 },
        call: { border: 'danger', durationMs: null },
        'member-change': { border: 'muted', durationMs: 5000 }
      })
      return (instanceContext) => ({
        categories: () => categories,
        route: (notification) => notification?.category ?? 'message',
        present: (notification) => ({
          ...notification,
          style: categories[notification?.category ?? 'message']
        }),
        show: () => {}
      })
    }
  }
})
