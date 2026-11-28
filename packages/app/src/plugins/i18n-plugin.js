import { definePlugin } from 'coralite'

/** Level 0, position 2 — translation lookup. English-only in v1. */
export default definePlugin({
  name: 'i18n',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      locale: 'en',
      t: (key) => key
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      locale: 'en',
      t: (key, params) => {
        let value = key
        if (params) {
          for (const [name, replacement] of Object.entries(params)) {
            value = value.replaceAll(`{${name}}`, String(replacement))
          }
        }
        return value
      }
    })
  }
})
