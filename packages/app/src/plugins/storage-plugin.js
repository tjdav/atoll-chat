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
          // A failed open must not poison the cache for later attempts.
          pending.catch(() => sqliteDatabases.delete(userId))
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

      // Spec §2.10: the database follows the auth session - opened on login,
      // closed on logout (data kept) and deleted only by an explicit remove.
      let sessionUserId = null
      let sessionWired = false

      const close = async (userId = sessionUserId) => {
        if (!userId) return
        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        await (await sqlite)?.close?.()
      }

      const remove = async (userId = sessionUserId) => {
        if (!userId) return
        const sqlite = sqliteDatabases.get(userId)
        sqliteDatabases.delete(userId)
        if (!sqlite) return
        const session = await sqlite
        if (typeof session?.driver?.destroy === 'function') await session.driver.destroy()
        else await session?.close?.()
      }

      const wireSession = (instanceContext) => {
        if (sessionWired) return
        sessionWired = true
        const apply = (session) => {
          const userId = session?.user_id ?? null
          if (userId) {
            sessionUserId = userId
            void openSqlite(userId).catch(() => {})
            return
          }
          const previous = sessionUserId
          sessionUserId = null
          if (previous) void close(previous).catch(() => {})
        }
        instanceContext?.auth?.onSessionChange?.(apply)
        apply(instanceContext?.auth?.session?.() ?? null)
      }

      return (instanceContext) => {
        wireSession(instanceContext)

        const currentUserId = () => sessionUserId ?? instanceContext?.auth?.session?.()?.user_id ?? null
        const ensureDb = async () => {
          const userId = currentUserId()
          if (!userId) throw new Error('Storage requires an authenticated session')
          return openSqlite(userId)
        }

        return {
          openSqlite,
          openCuration,
          close,
          remove,
          // Interface from spec §2.10, bound to the current user's database.
          open: ensureDb,
          query: async (sql, params) => (await ensureDb()).driver.all(sql, params),
          execute: async (sql, params) => (await ensureDb()).driver.run(sql, params),
          meta: {
            get: async (key) => (await ensureDb()).meta.get(key),
            set: async (key, value) => (await ensureDb()).meta.set(key, value),
            delete: async (key) => (await ensureDb()).meta.remove(key),
            keys: async () => (await (await ensureDb()).meta.all()).map((row) => row.key)
          },
          repos: async () => (await ensureDb()).repos
        }
      }
    }
  }
})
