import { definePlugin } from 'coralite'

/** Level 0, position 1 — per-user database (atoll_${userId}). */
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
      const sqliteDatabases = new Map()

      return (_instanceContext) => ({
        open: (userId, options) => {
          if (!openDatabases.has(userId)) {
            openDatabases.set(userId, createUserDatabase(userId, options))
          }
          return openDatabases.get(userId)
        },
        openSqlite: (userId, options = {}) => {
          if (!sqliteDatabases.has(userId)) {
            const pending = (async () => {
              const { createSqliteStorage } = await import('../lib/storage/session.js')
              const { createStorageDriver } = await import('../lib/storage/factory.js')
              return createSqliteStorage({
                userId,
                createDriver: () => createStorageDriver({ userId, ...options })
              })
            })()
            sqliteDatabases.set(userId, pending)
          }
          return sqliteDatabases.get(userId)
        },
        close: async (userId) => {
          const db = openDatabases.get(userId)
          openDatabases.delete(userId)
          await db?.close?.()

          const sqlite = sqliteDatabases.get(userId)
          sqliteDatabases.delete(userId)
          await (await sqlite)?.close?.()
        },
        remove: async (userId) => {
          const db = openDatabases.get(userId) ?? createUserDatabase(userId)
          openDatabases.delete(userId)
          await db.destroy()

          const sqlite = sqliteDatabases.get(userId)
          sqliteDatabases.delete(userId)
          await (await sqlite)?.close?.()
        }
      })
    }
  }
})
