import { definePlugin } from 'coralite'

/** Level 0, position 1 — one database per user (opened by auth.onSessionChange). */
export default definePlugin({
  name: 'storage',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      open: (userId) => ({ userId, tables: {} })
    })
  },
  client: {
    context: (pluginContext) => {
      const openDatabases = new Map()
      return (instanceContext) => ({
        open: (userId) => {
          if (!openDatabases.has(userId)) {
            openDatabases.set(userId, { userId, tables: {} })
          }
          return openDatabases.get(userId)
        },
        close: (userId) => openDatabases.delete(userId),
        remove: (userId) => openDatabases.delete(userId)
      })
    }
  }
})
