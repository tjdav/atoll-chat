import { definePlugin } from 'coralite'

/** Level 1, position 9 — floating surface manager. */
export default definePlugin({
  name: 'floating',
  server: {
    context: (pluginContext) => (instanceContext) => ({ open: () => [] })
  },
  client: {
    context: (pluginContext) => {
      const open = new Map()
      return (instanceContext) => ({
        open: (id, anchor) => open.set(id, { anchor, controller: new AbortController() }),
        close: (id) => open.get(id)?.controller.abort() ?? open.delete(id),
        isOpen: (id) => open.has(id),
        signalFor: (id) => open.get(id)?.controller.signal
      })
    }
  }
})
