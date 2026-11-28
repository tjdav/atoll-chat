import { definePlugin } from 'coralite'

/** Level 2, position 21 — durable outbox with send_state. */
export default definePlugin({
  name: 'outbox',
  server: {
    context: (pluginContext) => (instanceContext) => ({ pending: () => 0 })
  },
  client: {
    context: (pluginContext) => {
      const queue = []
      return (instanceContext) => ({
        enqueue: (message) => queue.push({ ...message, sendState: 'queued' }),
        pending: () => queue.length,
        drain: () => queue.splice(0, queue.length)
      })
    }
  }
})
