import { definePlugin } from 'coralite'

/** Level 1, position 11 — deep link parsing. */
export default definePlugin({
  name: 'deepLink',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      parse: (url) => ({ route: new URL(url, 'https://local').pathname, params: {} })
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      parse: (url) => {
        const parsed = new URL(url, location.origin)
        return { route: parsed.pathname, params: Object.fromEntries(parsed.searchParams) }
      }
    })
  }
})
