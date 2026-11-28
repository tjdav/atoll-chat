import { definePlugin } from 'coralite'

/** Level 1, position 8 — navigation primitives. */
export default definePlugin({
  name: 'router',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      pathname: () => '/'
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      navigate: (path) => history.pushState({}, '', path),
      back: () => history.back(),
      present: (route) => history.pushState({}, '', `#${route}`),
      dismiss: () => history.back()
    })
  }
})
