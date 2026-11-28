import { definePlugin } from 'coralite'

/** Level 0, position 3 — Solar icon name resolution. */
export default definePlugin({
  name: 'icons',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      icon: (name) => name
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      icon: (name) => name
    })
  }
})
