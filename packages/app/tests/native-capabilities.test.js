import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { callNative, nativePlatform, TAURI_COMMANDS } from '../src/lib/native-bridges.js'
import biometricsPlugin from '../src/plugins/biometrics-plugin.js'
import deepLinkPlugin from '../src/plugins/deep-link-plugin.js'
import pickersPlugin from '../src/plugins/pickers-plugin.js'
import secureStoragePlugin from '../src/plugins/secure-storage-plugin.js'

const withWindow = async (value, run) => {
  globalThis.window = value
  try {
    await run()
  } finally {
    delete globalThis.window
  }
}

test('Capacitor plugins take precedence over the web fallback', async () => {
  await withWindow({
    Capacitor: {
      getPlatform: () => 'ios',
      Plugins: {
        Biometrics: { verify: async () => true },
        Pickers: { contact: async () => ({ name: 'Alice' }) }
      }
    }
  }, async () => {
    assert.equal(nativePlatform(), 'ios')
    assert.equal(await callNative('Biometrics', 'verify'), true)
    assert.deepEqual(await callNative('Pickers', 'contact'), { name: 'Alice' })

    const biometrics = (await biometricsPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(biometrics.platform(), 'ios')
    assert.equal(await biometrics.verify(), true)

    const pickers = (await pickersPlugin.client.context(testContext({})))(testContext({}))
    assert.deepEqual(await pickers.contact(), { name: 'Alice' })
  })
})

test('Tauri v2 core.invoke uses explicit mapped command names', async () => {
  const seen = []
  await withWindow({
    __TAURI__: {
      core: {
        invoke: async (command, args) => { seen.push([command, args]); return 'tauri-result' }
      }
    }
  }, async () => {
    assert.equal(nativePlatform(), 'tauri')
    assert.equal(await callNative('Biometrics', 'enrol', { force: true }), 'tauri-result')
    assert.equal(await callNative('SecureStorage', 'set', { key: 'k', value: 'v' }), 'tauri-result')
    assert.equal(await callNative('Pickers', 'file'), 'tauri-result')
    assert.deepEqual(seen, [
      ['biometrics_enrol', { force: true }],
      ['secure_storage_set', { key: 'k', value: 'v' }],
      ['pickers_file', {}]
    ])
  })
})

test('Tauri internals.invoke is used when the global core bridge is absent', async () => {
  const seen = []
  await withWindow({
    __TAURI_INTERNALS__: {
      invoke: async (command, args) => { seen.push([command, args]); return 'internals-result' }
    }
  }, async () => {
    assert.equal(nativePlatform(), 'tauri')
    assert.equal(await callNative('Biometrics', 'verify', { pin: '1234' }), 'internals-result')
    assert.deepEqual(seen, [['biometrics_verify', { pin: '1234' }]])
  })
})

test('the command map covers every native bridge call', () => {
  assert.deepEqual(TAURI_COMMANDS.SecureStorage, {
    get: 'secure_storage_get',
    set: 'secure_storage_set',
    delete: 'secure_storage_delete',
    clear: 'secure_storage_clear'
  })
  assert.equal(TAURI_COMMANDS.Biometrics.wipePIN, 'biometrics_wipe_pin')
  assert.equal(TAURI_COMMANDS.Pickers.camera, 'pickers_camera')
})

test('web platform reports no native bridge', async () => {
  await withWindow({}, async () => {
    assert.equal(nativePlatform(), 'web')
    assert.equal(await callNative('Biometrics', 'verify'), null)
  })
})

test('secure storage delegates to the native plugin on Capacitor without a JS cache', async () => {
  const calls = []
  await withWindow({
    Capacitor: {
      getPlatform: () => 'ios',
      Plugins: {
        SecureStorage: {
          get: async (args) => { calls.push(['get', args]); return { value: 'native-secret' } },
          set: async (args) => { calls.push(['set', args]); return true },
          delete: async (args) => { calls.push(['delete', args]); return true },
          clear: async (args) => { calls.push(['clear', args]); return true }
        }
      }
    }
  }, async () => {
    const storage = (await secureStoragePlugin.client.context(testContext({})))(testContext({}))
    assert.equal(await storage.get('token'), 'native-secret')
    assert.equal(await storage.set('token', 'native-secret'), 'native-secret')
    assert.equal(await storage.get('token'), 'native-secret')
    assert.equal(await storage.delete('token'), true)
    assert.equal(await storage.clear(), true)
    assert.deepEqual(calls, [
      ['get', { key: 'token' }],
      ['set', { key: 'token', value: 'native-secret' }],
      ['get', { key: 'token' }],
      ['delete', { key: 'token' }],
      ['clear', {}]
    ])
  })
})

test('secure storage fails closed on Capacitor when the native plugin is missing', async () => {
  await withWindow({
    Capacitor: { getPlatform: () => 'android', Plugins: {} }
  }, async () => {
    const storage = (await secureStoragePlugin.client.context(testContext({})))(testContext({}))
    await assert.rejects(() => storage.get('derived:key'), /SecureStorage native plugin is unavailable/)
    await assert.rejects(() => storage.set('derived:key', 'android-secret'), /SecureStorage native plugin is unavailable/)
    await assert.rejects(() => storage.delete('derived:key'), /SecureStorage native plugin is unavailable/)
    await assert.rejects(() => storage.clear(), /SecureStorage native plugin is unavailable/)
  })
})

test('secure storage falls back to an in-memory store on web', async () => {
  await withWindow({}, async () => {
    const storage = (await secureStoragePlugin.client.context(testContext({})))(testContext({}))
    assert.equal(await storage.get('missing'), null)
    await storage.set('derived:key', 'secret')
    assert.equal(await storage.get('derived:key'), 'secret')
    await storage.delete('derived:key')
    assert.equal(await storage.get('derived:key'), null)
    await storage.set('another', 'value')
    await storage.clear()
    assert.equal(await storage.get('another'), null)
  })
})

test('native secure storage failures reject instead of falling back', async () => {
  await withWindow({
    Capacitor: {
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          set: async () => { throw new Error('keystore unavailable') },
          get: async () => { throw new Error('keystore unavailable') },
          delete: async () => { throw new Error('keystore unavailable') },
          clear: async () => { throw new Error('keystore unavailable') }
        }
      }
    }
  }, async () => {
    const storage = (await secureStoragePlugin.client.context(testContext({})))(testContext({}))
    await assert.rejects(() => storage.get('token'), /keystore unavailable/)
    await assert.rejects(() => storage.set('token', 'cached'), /keystore unavailable/)
    await assert.rejects(() => storage.delete('token'), /keystore unavailable/)
    await assert.rejects(() => storage.clear(), /keystore unavailable/)
  })
})

test('biometrics unwraps native Capacitor results and refreshes enrolled state', async () => {
  await withWindow({
    Capacitor: {
      getPlatform: () => 'android',
      Plugins: {
        Biometrics: {
          available: async () => ({ value: true }),
          enrolled: async () => ({ value: true }),
          enrol: async () => ({ value: true }),
          verify: async () => ({ value: true }),
          wipePIN: async () => ({ value: true })
        }
      }
    }
  }, async () => {
    const api = (await biometricsPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(api.platform(), 'android')
    assert.equal(await api.available(), true)
    assert.equal(api.enrolled(), true)
    assert.equal(await api.verify(), true)
    assert.equal(await api.enrol(), true)
    await api.wipePIN()
    assert.equal(api.enrolled(), false)
  })
})

test('deepLink listens to Tauri atoll:deep-link events and calls UnlistenFn on cleanup', async () => {
  let unlistened = false
  let registeredHandler = null
  await withWindow({
    __TAURI__: {
      core: { invoke: async () => null },
      event: {
        listen: async (eventName, cb) => {
          assert.equal(eventName, 'atoll:deep-link')
          registeredHandler = cb
          return () => { unlistened = true }
        }
      }
    }
  }, async () => {
    const deepLink = (await deepLinkPlugin.client.context(testContext({})))(testContext({}))
    const received = []
    const stop = await deepLink.onOpenUrl((url) => received.push(url))
    registeredHandler({ payload: 'atoll://join?code=abc123' })
    assert.deepEqual(received, ['atoll://join?code=abc123'])
    stop()
    assert.equal(unlistened, true)
  })
})

test('biometrics falls back to a WebAuthn platform credential', async () => {
  const stored = new Map()
  const credential = { rawId: Uint8Array.from([1, 2, 3]).buffer }
  const credentials = {
    create: async () => credential,
    get: async () => ({ id: 'assertion' })
  }
  const previousCredentials = Object.getOwnPropertyDescriptor(globalThis.navigator, 'credentials')
  const previousPublicKeyCredential = globalThis.PublicKeyCredential
  Object.defineProperty(globalThis.navigator, 'credentials', { configurable: true, value: credentials })
  globalThis.PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true }
  try {
    const api = (await biometricsPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      secureStorage: {
        get: async (key) => stored.get(key) ?? null,
        set: async (key, value) => stored.set(key, value),
        delete: async (key) => stored.delete(key)
      }
    }))

    assert.equal(await api.available(), true)
    assert.equal(await api.enrol(), true)
    assert.equal(api.enrolled(), true)
    assert.equal(stored.get('biometrics_credential_id'), 'AQID')
    assert.equal(await api.verify(), true)
    assert.equal(api.failureCount(), 0)

    credentials.get = async () => { throw new Error('cancelled') }
    assert.equal(await api.verify(), false)
    assert.equal(api.failureCount(), 1)
    api.resetFailures()
    assert.equal(api.failureCount(), 0)

    await api.wipePIN()
    assert.equal(api.enrolled(), false)
    assert.equal(stored.has('biometrics_credential_id'), false)
  } finally {
    if (previousCredentials) Object.defineProperty(globalThis.navigator, 'credentials', previousCredentials)
    else delete globalThis.navigator.credentials
    if (previousPublicKeyCredential === undefined) delete globalThis.PublicKeyCredential
    else globalThis.PublicKeyCredential = previousPublicKeyCredential
  }
})
