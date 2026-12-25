import { definePlugin } from 'coralite'
import { getIconModule as serverGetIconModule, listIcons as serverListIcons, isIconName as serverIsIconName } from '../lib/icons/index.js'

/** Level 0, position 3 — Solar icon name resolution. */
export default definePlugin({
  name: 'icons',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      get: (name, state = 'line-duotone') => serverGetIconModule(name, state),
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

      // A parent component can replace or empty a nested ui-icon after its
      // own client ran, leaving the svg blank (the icon disappears). Fill any
      // empty icon again whenever the DOM changes.
      const fill = (element) => {
        const name = element?.getAttribute?.('name')
        const svg = element?.querySelector?.('svg')
        if (!name || !svg || svg.childElementCount > 0) return
        const markup = getIconModule(name, element.getAttribute('variant') || 'line-duotone')
        if (markup) svg.innerHTML = markup
      }
      const sweep = (node) => {
        if (node?.nodeType !== 1) return
        if (node.matches?.('ui-icon')) fill(node)
        for (const element of node.querySelectorAll?.('ui-icon') ?? []) fill(element)
      }
      const document = globalThis.document
      if (document?.documentElement && typeof globalThis.MutationObserver === 'function') {
        sweep(document.documentElement)
        const observer = new globalThis.MutationObserver((mutations) => {
          for (const mutation of mutations) {
            if (mutation.type === 'attributes') {
              fill(mutation.target)
              continue
            }
            for (const node of mutation.addedNodes) sweep(node)
            fill(mutation.target?.closest?.('ui-icon'))
          }
        })
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['name', 'variant']
        })
      }

      return (_instanceContext) => ({
        get: (name, state = 'line-duotone') => getIconModule(name, state),
        list: () => listIcons(),
        has: (name) => isIconName(name)
      })
    }
  }
})
