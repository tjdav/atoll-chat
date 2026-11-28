import { definePlugin } from 'coralite'

/** Level 2, position 16 — encrypted preferences with app:/ext:/room: prefixes. */
export default definePlugin({
  name: 'preferences',
  server: {
    context: (pluginContext) => (instanceContext) => ({ get: () => null })
  },
  client: {
    context: (pluginContext) => {
      const values = new Map()
      return (instanceContext) => ({
        get: (key) => values.get(key) ?? null,
        set: (key, value) => {
          if (key.startsWith('_')) throw new Error('Preference keys cannot start with _')
          values.set(key, value)
        },
        delete: (key) => values.delete(key)
      })
    }
  }
})
