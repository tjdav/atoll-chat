import { definePlugin } from 'coralite'
import { getIconModule as serverGetIconModule, listIcons as serverListIcons, isIconName as serverIsIconName } from '../lib/icons/index.js'

/** Level 0, position 3 — Solar icon name resolution. */
export default definePlugin({
  name: 'icons',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      icons: {
        get: (name, state = 'outline') => serverGetIconModule(name, state),
        list: () => serverListIcons(),
        has: (name) => serverIsIconName(name)
      }
    })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      icons: {
        get: async (name, state = 'outline') => {
          const { getIconModule } = await import('../lib/icons/index.js')
          return getIconModule(name, state)
        },
        list: async () => {
          const { listIcons } = await import('../lib/icons/index.js')
          return listIcons()
        },
        has: async (name) => {
          const { isIconName } = await import('../lib/icons/index.js')
          return isIconName(name)
        }
      }
    })
  }
})
