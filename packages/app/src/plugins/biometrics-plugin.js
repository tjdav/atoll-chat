import { definePlugin } from 'coralite'

/** Level 1, position 13 - V2-51 biometrics with native and WebAuthn implementations. */
export default definePlugin({
  name: 'biometrics',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ available: () => false })
  },
  client: {
    context: async (_pluginContext) => {
      const { callNative, nativePlatform } = await import('../lib/native-bridges.js')
      const encoder = new TextEncoder()
      const CREDENTIAL_KEY = 'biometrics_credential_id'

      const toBase64Url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

      const fromBase64Url = (value) => {
        let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) base64 += '='
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      }

      const challenge = () => crypto.getRandomValues(new Uint8Array(32))
      const unwrapBool = (value) => {
        if (value && typeof value === 'object' && 'value' in value) return Boolean(value.value)
        return Boolean(value)
      }

      return (instanceContext) => {
        let enrolled = false
        let credentialId = null
        let failures = 0

        const loadCredential = async () => {
          if (credentialId) return credentialId
          credentialId = (await instanceContext?.secureStorage?.get?.(CREDENTIAL_KEY)) ?? null
          enrolled = Boolean(credentialId)
          return credentialId
        }

        const platformAuthenticator = async () => {
          const check = globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable
          if (typeof check !== 'function') return false
          try {
            return await globalThis.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
          } catch {
            return false
          }
        }

        return {
          platform: () => nativePlatform(),

          available: async () => {
            const native = await callNative('Biometrics', 'available')
            if (native !== null) {
              // Native enrolment state lives in the OS vault/Keychain and
              // must be refreshed for the Settings toggle after reload.
              const nativeEnrolled = await callNative('Biometrics', 'enrolled')
              if (nativeEnrolled !== null) enrolled = unwrapBool(nativeEnrolled)
              return unwrapBool(native)
            }
            return platformAuthenticator()
          },

          enrolled: () => enrolled,

          enrol: async () => {
            const native = await callNative('Biometrics', 'enrol')
            if (native !== null) {
              enrolled = unwrapBool(native)
              return enrolled
            }
            if (typeof globalThis.navigator?.credentials?.create !== 'function') {
              throw new Error('WebAuthn unavailable')
            }
            if (!(await platformAuthenticator())) throw new Error('No platform authenticator')

            const userId = instanceContext?.auth?.session?.()?.user_id ?? 'local-user'
            const credential = await globalThis.navigator.credentials.create({
              publicKey: {
                challenge: challenge(),
                rp: { name: 'Atoll Chat' },
                user: { id: encoder.encode(userId), name: userId, displayName: userId },
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
                authenticatorSelection: {
                  authenticatorAttachment: 'platform',
                  userVerification: 'required',
                  residentKey: 'preferred'
                },
                timeout: 60_000
              }
            })
            if (!credential) return false

            credentialId = toBase64Url(credential.rawId)
            enrolled = true
            await instanceContext?.secureStorage?.set?.(CREDENTIAL_KEY, credentialId)
            return true
          },

          verify: async () => {
            const native = await callNative('Biometrics', 'verify')
            if (native !== null) return unwrapBool(native)

            const id = await loadCredential()
            if (!id || typeof globalThis.navigator?.credentials?.get !== 'function') return false
            try {
              const assertion = await globalThis.navigator.credentials.get({
                publicKey: {
                  challenge: challenge(),
                  allowCredentials: [{ id: fromBase64Url(id), type: 'public-key', transports: ['internal'] }],
                  userVerification: 'required',
                  timeout: 60_000
                }
              })
              if (!assertion) {
                failures += 1
                return false
              }
              failures = 0
              return true
            } catch {
              failures += 1
              return false
            }
          },

          failureCount: () => failures,
          resetFailures: () => { failures = 0 },

          wipePIN: async () => {
            await callNative('Biometrics', 'wipePIN')
            enrolled = false
            credentialId = null
            await instanceContext?.secureStorage?.delete?.(CREDENTIAL_KEY)
          }
        }
      }
    }
  }
})
