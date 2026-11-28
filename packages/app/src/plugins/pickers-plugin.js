import { definePlugin } from 'coralite'

/** Level 1, position 14 — V2-54 pickers interface with native and web implementations. */
export default definePlugin({
  name: 'pickers',
  server: {
    context: (pluginContext) => (instanceContext) => ({ supported: () => [] })
  },
  client: {
    context: async (pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')

      const pick = (accept, capture) => new Promise((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = accept
        if (capture) input.setAttribute('capture', capture)
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
        input.click()
      })

      return (instanceContext) => ({
        platform: () => nativePlatform(),
        supported: () => ['file', 'image', 'camera', 'contact'],
        file: async () => (await callNative('Pickers', 'file')) ?? pick('*/*'),
        image: async () => (await callNative('Pickers', 'image')) ?? pick('image/*'),
        camera: async () => (await callNative('Pickers', 'camera')) ?? pick('image/*', 'environment'),
        contact: async () => (await callNative('Pickers', 'contact')) ?? null
      })
    }
  }
})
