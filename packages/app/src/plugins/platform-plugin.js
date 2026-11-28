import { definePlugin } from 'coralite'

/** Level 0, position 0 — platform identity and viewport hooks. */
export default definePlugin({
  name: 'platform',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      name: 'web',
      isNative: false
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      name: 'web',
      isNative: false,
      onResize: (callback, signal) => {
        window.addEventListener('resize', callback, { signal })
      }
    })
  }
})
