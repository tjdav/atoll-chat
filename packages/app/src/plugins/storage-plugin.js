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
            sqliteDatabases.set(userId, (async () => {
              const { createStorageDriver } = await import('../lib/storage/factory.js')
              const { applyMigrations } = await import('../lib/storage/migrations.js')
              const { createMetaRepo, createRepos } = await import('../lib/storage/repos.js')
              const driver = await createStorageDriver({ userId, ...options })
              await applyMigrations(driver)
              return {
                userId,
                driver,
                repos: await createRepos(driver),
                meta: createMetaRepo(driver),
                close: () => driver.close()
              }
            })())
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
