import { definePlugin } from 'coralite'

/** Level 3, position 29 — blocked users. */
export default definePlugin({
  name: 'blocked',
  server: { context: (pluginContext) => (instanceContext) => ({ list: () => [] }) },
  client: {
    context: (pluginContext) => {
      const blocked = new Set()
      return (instanceContext) => ({
        list: () => [...blocked],
        isBlocked: (userId) => blocked.has(userId),
        add: (userId) => blocked.add(userId),
        remove: (userId) => blocked.delete(userId)
      })
    }
  }
})
