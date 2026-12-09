import { definePlugin } from 'coralite'

/** Level 0, position 1 - per-user SQLite database (atoll_<userId>). */
export default definePlugin({
  name: 'storage',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      open: (userId) => ({ userId, tables: {} })
    })
  },
  client: {
    context: async (_pluginContext) => {
      const { createCurationStore } = await import('../lib/storage/curation-store.js')
      const sqliteDatabases = new Map()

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

      /** Read-only attachment/message view for curation surfaces. */
      const openCuration = async (userId) => {
        let sqlite = null
        try {
          sqlite = await openSqlite(userId)
        } catch {}
        return createCurationStore({ legacy: null, sqlite })
      }

      const close = async (userId) => {
        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        await (await sqlite)?.close?.()
      }

      const remove = async (userId) => {
        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        if (!sqlite) return
        const session = await sqlite
        if (typeof session?.driver?.destroy === 'function') await session.driver.destroy()
        else await session?.close?.()
      }

      return (_instanceContext) => ({
        openSqlite,
        openCuration,
        close,
        remove
      })
    }
  }
})
