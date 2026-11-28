import { definePlugin } from 'coralite'

/** Level 1, position 13 — V2-51 biometrics interface plus web implementation. */
export default definePlugin({
  name: 'biometrics',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      available: () => false
    })
  },
  client: {
    context: (pluginContext) => {
      let enrolled = false
      let failures = 0
      return (instanceContext) => ({
        available: () => Boolean(globalThis.PublicKeyCredential),
        enrolled: () => enrolled,
        enrol: async () => {
          if (!globalThis.PublicKeyCredential) throw new Error('WebAuthn unavailable')
          enrolled = true
          return true
        },
        verify: async () => {
          if (!enrolled) return false
          failures += 1
          return false
        },
        failureCount: () => failures,
        resetFailures: () => { failures = 0 },
        wipePIN: async () => { enrolled = false }
      })
    }
  }
})
