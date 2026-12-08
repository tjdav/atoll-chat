import { definePlugin } from 'coralite'

/**
 * Level 1, position 9 - floating surface manager.
 *
 * `openSurface(type, params)` is the shared controller (positioning, focus,
 * dismissal, z-index); the id-based `open`/`close`/`signalFor` API remains for
 * callers that only need a scoped open/close handle.
 */
export default definePlugin({
  name: 'floating',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ open: () => [] })
  },
  client: {
    context: async (_pluginContext) => {
      const { createFloatingController } = await import('../lib/floating/controller.js')
      const controller = createFloatingController()
      const open = new Map()

      return (_instanceContext) => ({
        open: (id, anchor) => open.set(id, { anchor, controller: new AbortController() }),
        close: (id) => open.get(id)?.controller.abort() ?? open.delete(id),
        isOpen: (id) => open.has(id),
        signalFor: (id) => open.get(id)?.controller.signal,

        /** Opens a typed floating surface; resolves to { id, element, close, update }. */
        openSurface: (type, params) => controller.open(type, params),
        closeSurface: (id) => controller.close(id),
        closeAllSurfaces: () => controller.closeAll(),
        openSurfaces: () => controller.openSurfaces()
      })
    }
  }
})
