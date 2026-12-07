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
      const { createCurationStore } = await import('../lib/storage/curation-store.js')
      const openDatabases = new Map()
      const sqliteDatabases = new Map()

      const open = (userId, options) => {
        if (!openDatabases.has(userId)) {
          openDatabases.set(userId, createUserDatabase(userId, options))
        }
        return openDatabases.get(userId)
      }

      const openSqlite = (userId, options = {}) => {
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
      }

      const openCuration = async (userId) => {
        let sqlite = null
        try {
          sqlite = await openSqlite(userId)
        } catch {}
        return createCurationStore({ legacy: open(userId), sqlite })
      }

      const close = async (userId) => {
        const db = openDatabases.get(userId)
        openDatabases.delete(userId)
        await db?.close?.()

        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        await (await sqlite)?.close?.()
      }

      const remove = async (userId) => {
        const db = openDatabases.get(userId) ?? createUserDatabase(userId)
        openDatabases.delete(userId)
        await db.destroy()

        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        await (await sqlite)?.close?.()
      }

      return (_instanceContext) => ({
        open,
        openSqlite,
        openCuration,
        close,
        remove
      })
    }
  }
})
