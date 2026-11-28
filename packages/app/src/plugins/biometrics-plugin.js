import { definePlugin } from 'coralite'

/** Level 1, position 13 — V2-51 biometrics interface with native and web implementations. */
export default definePlugin({
  name: 'biometrics',
  server: {
    context: (pluginContext) => (instanceContext) => ({ available: () => false })
  },
  client: {
    context: async (pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      let enrolled = false
      let failures = 0

      return (instanceContext) => ({
        platform: () => nativePlatform(),
        available: async () => {
          const native = await callNative('Biometrics', 'available')
          if (native !== null) return Boolean(native)
          return Boolean(globalThis.PublicKeyCredential)
        },
        enrolled: () => enrolled,
        enrol: async () => {
          const native = await callNative('Biometrics', 'enrol')
          if (native !== null) {
            enrolled = Boolean(native)
            return enrolled
          }
          if (!globalThis.PublicKeyCredential) throw new Error('WebAuthn unavailable')
          enrolled = true
          return true
        },
        verify: async () => {
          const native = await callNative('Biometrics', 'verify')
          if (native !== null) return Boolean(native)
          if (!enrolled) return false
          failures += 1
          return false
        },
        failureCount: () => failures,
        resetFailures: () => { failures = 0 },
        wipePIN: async () => {
          await callNative('Biometrics', 'wipePIN')
          enrolled = false
        }
      })
    }
  }
})
