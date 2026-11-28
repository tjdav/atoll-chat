import { definePlugin } from 'coralite'

/** Level 1, position 14 — V2-54 pickers interface plus web implementation. */
export default definePlugin({
  name: 'pickers',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      supported: () => []
    })
  },
  client: {
    context: (pluginContext) => {
      const pick = (accept, capture) => new Promise((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = accept
        if (capture) input.setAttribute('capture', capture)
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
        input.click()
      })
      return (instanceContext) => ({
        supported: () => ['file', 'image', 'camera'],
        file: () => pick('*/*'),
        image: () => pick('image/*'),
        camera: () => pick('image/*', 'environment'),
        contact: async () => null
      })
    }
  }
})
