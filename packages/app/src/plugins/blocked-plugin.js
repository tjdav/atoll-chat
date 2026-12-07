import { definePlugin } from 'coralite'

/** Level 3, position 29 - blocked users, persisted per user in `blocked_users`. */
export default definePlugin({
  name: 'blocked',
  server: { context: (_pluginContext) => (_instanceContext) => ({ list: () => [] }) },
  client: {
    context: async (_pluginContext) => {
      const blocked = new Set()
      const listeners = new Set()
      let loadedFor = null
      let repo = null
      let queue = Promise.resolve()

      const notify = () => {
        for (const listener of listeners) listener([...blocked])
      }

      return (instanceContext) => {
        const load = async () => {
          const userId = instanceContext.auth?.session?.()?.user_id ?? null
          if (!userId) {
            if (loadedFor) {
              blocked.clear()
              loadedFor = null
              repo = null
              notify()
            }
            return null
          }
          if (loadedFor === userId) return repo

          const sqlite = await instanceContext.storage.openSqlite(userId)
          repo = sqlite.repos.blockedUsers
          const rows = await repo.all()
          blocked.clear()
          for (const row of rows) blocked.add(row.user_id)
          loadedFor = userId
          notify()
          return repo
        }

        const mutate = (change) => {
          const next = queue.then(change)
          queue = next.catch(() => {})
          return next
        }

        return {
          ready: () => load(),
          list: () => [...blocked],
          isBlocked: (userId) => blocked.has(userId),
          onChange: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          add: (userId) => mutate(async () => {
            if (!userId) return false
            const target = await load()
            blocked.add(userId)
            notify()
            await target?.upsert({ user_id: userId, blocked_at: Date.now() })
            return true
          }),
          remove: (userId) => mutate(async () => {
            const target = await load()
            blocked.delete(userId)
            notify()
            await target?.remove(userId)
            return true
          }),
          clear: () => mutate(async () => {
            const target = await load()
            blocked.clear()
            notify()
            await target?.clear()
            return true
          })
        }
      }
    }
  }
})
