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
      const BASE_BACKOFF_MS = 2_000
      const MAX_BACKOFF_MS = 30_000
      const sessions = new Map()

      /** Exponential backoff between attempts: 2s, 4s, 8s … capped at 30s. */
      const backoffFor = (retryCount = 0, { baseMs = BASE_BACKOFF_MS, maxMs = MAX_BACKOFF_MS } = {}) =>
        Math.min(maxMs, baseMs * 2 ** Math.max(0, Number(retryCount) || 0))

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
          // With the background runner active, a new message is sent at once
          // (the backoff of earlier attempts still applies).
          state.autoFlush?.kick?.()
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
         * retry()/discard(). A failed entry waits out its exponential backoff
         * (2s, 4s, … 30s) before the next attempt unless `force` is set. After
         * one entry of a room fails, later entries of the same room are
         * skipped this pass to preserve per-room order.
         */
        async flush(senderFn, { now = Date.now(), force = false } = {}) {
          if (typeof senderFn !== 'function') return { sent: 0, failed: 0, skipped: 0 }
          const state = session(instanceContext)
          const repo = await hydrate(instanceContext).catch(() => null)
          let sent = 0
          let failed = 0
          let skipped = 0
          const remaining = []
          const blockedRooms = new Set()

          for (const entry of state.queue.splice(0, state.queue.length)) {
            const waiting = !force &&
              entry.lastAttemptAt != null &&
              now - entry.lastAttemptAt < backoffFor(entry.retryCount)
            if ((entry.retryCount ?? 0) >= MAX_ATTEMPTS || blockedRooms.has(entry.roomId) || waiting) {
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
                lastAttemptAt: now
              }
              remaining.push(updated)
              await repo?.upsert(toRow(updated))
            }
          }

          state.queue.push(...remaining)
          return { sent, failed, skipped }
        },

        backoffFor,

        retry: (id) => {
          const state = session(instanceContext)
          const entry = state.queue.find((item) => item.id === id)
          if (!entry) return false
          entry.retryCount = 0
          entry.sendState = 'queued'
          entry.lastAttemptAt = null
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
        },

        /**
         * Runs the queue in the background: on start, after every enqueue, on
         * socket reconnect, when the browser comes back online and every
         * `intervalMs` while something is pending. Overlapping triggers share
         * one in-flight flush.
         *
         * @param {{ send: (entry: object) => Promise<unknown>, signal?: AbortSignal,
         *   intervalMs?: number, now?: () => number, timers?: { setInterval: Function, clearInterval: Function } }} options
         */
        startAutoFlush({
          send,
          signal,
          intervalMs = 30_000,
          now = () => Date.now(),
          // Wrapped so the browser's window methods keep their receiver
          // (`timers.setInterval` would otherwise be an illegal invocation).
          timers = {
            setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
            clearInterval: (id) => globalThis.clearInterval(id)
          }
        } = {}) {
          const state = session(instanceContext)
          if (typeof send !== 'function' || state.autoFlush) return state.autoFlush ?? null

          let running = null
          const kick = (options = {}) => {
            if (running) return running
            if (state.queue.length === 0) return null
            running = this.flush(send, { now: now(), ...options })
              .catch(() => ({ sent: 0, failed: 0, skipped: 0 }))
              .finally(() => { running = null })
            return running
          }

          const timer = timers.setInterval(() => { kick() }, intervalMs)
          timer?.unref?.()

          const unsubReconnect = instanceContext?.socket?.onReconnect?.(() => { kick() })
          const onOnline = () => { kick() }
          globalThis.addEventListener?.('online', onOnline)

          const stop = () => {
            timers.clearInterval(timer)
            if (typeof unsubReconnect === 'function') unsubReconnect()
            globalThis.removeEventListener?.('online', onOnline)
            state.autoFlush = null
          }
          signal?.addEventListener?.('abort', stop, { once: true })

          state.autoFlush = { kick, stop }
          // Boot: deliver whatever survived the last session right away.
          void kick()
          return state.autoFlush
        }
      })
    }
  }
})
