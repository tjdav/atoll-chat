import { definePlugin } from 'coralite'

/** Level 2, position 21 - persistent offline outbox with FIFO retry queue. */
export default definePlugin({
  name: 'outbox',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ pending: () => 0 })
  },
  client: {
    context: async (_pluginContext) => {
      const MAX_ATTEMPTS = 5
      const sessions = new Map()

      const session = (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        let state = sessions.get(userId)
        if (!state) {
          state = { userId, queue: [], repo: null, hydration: null, writes: Promise.resolve() }
          sessions.set(userId, state)
        }
        return state
      }

      const hydrate = (instanceContext) => {
        const state = session(instanceContext)
        if (!state.hydration) {
          state.hydration = (async () => {
            const sqlite = await instanceContext.storage.openSqlite(state.userId)
            state.repo = sqlite.repos.outbox
            const rows = await state.repo.all()
            const known = new Set(state.queue.map((entry) => entry.id))
            const restored = rows
              .map((row) => {
                try {
                  return JSON.parse(row.payload)
                } catch {
                  return null
                }
              })
              .filter((entry) => entry && !known.has(entry.id))
              .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
            state.queue.unshift(...restored)
            return state.repo
          })()
        }
        return state.hydration
      }

      const track = (state, work) => {
        state.writes = state.writes.then(work).catch(() => {})
        return state.writes
      }

      const toRow = (entry) => ({
        outbox_id: entry.id,
        room_id: entry.roomId ?? '',
        payload: JSON.stringify(entry),
        attempt_count: entry.retryCount ?? 0,
        last_attempt_at: entry.lastAttemptAt ?? null,
        created_at: entry.queuedAt ?? Date.now()
      })

      return (instanceContext) => ({
        ready: () => hydrate(instanceContext).then(() => {}),
        settled: () => session(instanceContext).writes,

        enqueue: (message) => {
          const state = session(instanceContext)
          const entry = {
            id: message.id ?? `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            ...message,
            sendState: 'queued',
            retryCount: 0,
            queuedAt: Date.now()
          }
          state.queue.push(entry)
          track(state, async () => {
            const repo = await hydrate(instanceContext)
            if (state.queue.includes(entry)) await repo.upsert(toRow(entry))
          })
          return state.queue.length
        },

        pending: () => session(instanceContext).queue.length,

        list: () => [...session(instanceContext).queue],

        drain: () => {
          const state = session(instanceContext)
          const items = state.queue.splice(0, state.queue.length)
          track(state, async () => {
            const repo = await hydrate(instanceContext)
            await repo.clear()
          })
          return items
        },

        /**
         * Attempts every eligible queued entry in FIFO order.
         *
         * Entries stop after MAX_ATTEMPTS failures and stay queued for
         * retry()/discard(). After one entry of a room fails, later entries of
         * the same room are skipped this pass to preserve per-room order.
         */
        async flush(senderFn) {
          if (typeof senderFn !== 'function') return { sent: 0, failed: 0, skipped: 0 }
          const state = session(instanceContext)
          const repo = await hydrate(instanceContext).catch(() => null)
          let sent = 0
          let failed = 0
          let skipped = 0
          const remaining = []
          const blockedRooms = new Set()

          for (const entry of state.queue.splice(0, state.queue.length)) {
            if ((entry.retryCount ?? 0) >= MAX_ATTEMPTS || blockedRooms.has(entry.roomId)) {
              remaining.push(entry)
              skipped += 1
              continue
            }
            try {
              await senderFn(entry)
              sent += 1
              await repo?.remove(entry.id)
            } catch {
              failed += 1
              blockedRooms.add(entry.roomId)
              const updated = {
                ...entry,
                sendState: 'failed',
                retryCount: (entry.retryCount ?? 0) + 1,
                lastAttemptAt: Date.now()
              }
              remaining.push(updated)
              await repo?.upsert(toRow(updated))
            }
          }

          state.queue.push(...remaining)
          return { sent, failed, skipped }
        },

        retry: (id) => {
          const state = session(instanceContext)
          const entry = state.queue.find((item) => item.id === id)
          if (!entry) return false
          entry.retryCount = 0
          entry.sendState = 'queued'
          track(state, async () => {
            const repo = await hydrate(instanceContext)
            await repo.upsert(toRow(entry))
          })
          return true
        },

        discard: (id) => {
          const state = session(instanceContext)
          const index = state.queue.findIndex((item) => item.id === id)
          if (index < 0) return false
          state.queue.splice(index, 1)
          track(state, async () => {
            const repo = await hydrate(instanceContext)
            await repo.remove(id)
          })
          return true
        }
      })
    }
  }
})
