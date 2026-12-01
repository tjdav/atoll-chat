import { definePlugin } from 'coralite'

/** Level 2, position 21 — persistent offline outbox with FIFO retry queue. */
export default definePlugin({
  name: 'outbox',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ pending: () => 0 })
  },
  client: {
    context: (_pluginContext) => {
      const queue = []

      const getDb = (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        return instanceContext?.storage?.open?.(userId) ?? null
      }

      return (instanceContext) => ({
        enqueue: (message) => {
          const entry = {
            id: message.id ?? `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            ...message,
            sendState: 'queued',
            retryCount: 0,
            queuedAt: Date.now()
          }
          queue.push(entry)
          const db = getDb(instanceContext)
          if (db && typeof db.put === 'function') {
            db.put('outbox', entry.id, entry).catch(() => {})
          }
          return queue.length
        },

        pending: () => queue.length,

        list: () => [...queue],

        drain: () => {
          const items = queue.splice(0, queue.length)
          const db = getDb(instanceContext)
          if (db && typeof db.clear === 'function') {
            db.clear('outbox').catch(() => {})
          }
          return items
        },

        async flush(senderFn) {
          if (typeof senderFn !== 'function') return { sent: 0, failed: 0 }
          const db = getDb(instanceContext)
          let sent = 0
          let failed = 0
          const remaining = []

          for (const entry of queue.splice(0, queue.length)) {
            try {
              await senderFn(entry)
              sent += 1
              if (db && typeof db.delete === 'function') {
                await db.delete('outbox', entry.id)
              }
            } catch {
              failed += 1
              const updated = { ...entry, sendState: 'failed', retryCount: (entry.retryCount ?? 0) + 1 }
              remaining.push(updated)
              if (db && typeof db.put === 'function') {
                await db.put('outbox', updated.id, updated)
              }
            }
          }

          queue.push(...remaining)
          return { sent, failed }
        }
      })
    }
  }
})
