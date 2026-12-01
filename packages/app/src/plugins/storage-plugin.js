import { definePlugin } from 'coralite'

/** Level 0, position 1 — per-user encrypted IndexedDB + OPFS database (atoll_${userId}). */
export default definePlugin({
  name: 'storage',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      open: (userId) => ({ userId, tables: {} })
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { createUserDatabase } = await import('../lib/storage/idb-store.js')
      const openDatabases = new Map()

      return (_instanceContext) => ({
        open: (userId, options) => {
          if (!openDatabases.has(userId)) {
            openDatabases.set(userId, createUserDatabase(userId, options))
          }
          return openDatabases.get(userId)
        },
        close: async (userId) => {
          const db = openDatabases.get(userId)
          openDatabases.delete(userId)
          await db?.close?.()
        },
        remove: async (userId) => {
          const db = openDatabases.get(userId) ?? createUserDatabase(userId)
          openDatabases.delete(userId)
          await db.destroy()
        }
      })
    }
  }
})
