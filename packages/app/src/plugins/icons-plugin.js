import { definePlugin } from 'coralite'
import { getIconModule as serverGetIconModule, listIcons as serverListIcons, isIconName as serverIsIconName } from '../lib/icons/index.js'

/** Level 0, position 3 — Solar icon name resolution. */
export default definePlugin({
  name: 'icons',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      get: (name, state = 'outline') => serverGetIconModule(name, state),
      list: () => serverListIcons(),
      has: (name) => serverIsIconName(name)
    })
  },
  client: {
    // The icon map is a static, tree-shaken import: resolve it once when the
    // context is created so `get` stays synchronous (a per-call dynamic import
    // made every glyph appear late, which looked like missing icons).
    context: async (_pluginContext) => {
      const { getIconModule, listIcons, isIconName } = await import('../lib/icons/index.js')
      return (_instanceContext) => ({
        get: (name, state = 'outline') => getIconModule(name, state),
        list: () => listIcons(),
        has: (name) => isIconName(name)
      })
    }
  }
})
