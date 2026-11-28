import { definePlugin } from 'coralite'

/** Level 0, position 4 — derived keys and session tokens, web implementation. */
export default definePlugin({
  name: 'secureStorage',
  server: {
    context: (pluginContext) => (instanceContext) => {
      const secrets = new Map()
      return {
        get: (key) => secrets.get(key) ?? null,
        set: (key, value) => secrets.set(key, value),
        delete: (key) => secrets.delete(key)
      }
    }
  },
  client: {
    context: (pluginContext) => {
      const memory = new Map()
      return (instanceContext) => ({
        get: (key) => memory.get(key) ?? null,
        set: (key, value) => memory.set(key, value),
        delete: (key) => memory.delete(key),
        clear: () => memory.clear()
      })
    }
  }
})
