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

const memoryStorage = () => {
  const values = new Map()
  return {
    get length () { return values.size },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear()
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

    const biometrics = (await biometricsPlugin.client.context({}))({})
    assert.equal(biometrics.platform(), 'ios')
    assert.equal(await biometrics.verify(), true)

    const pickers = (await pickersPlugin.client.context({}))({})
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

test('secure storage delegates to the native plugin on Capacitor', async () => {
  const calls = []
  await withWindow({
    Capacitor: {
      getPlatform: () => 'ios',
      Plugins: {
        SecureStorage: {
          get: async (args) => { calls.push(['get', args]); return 'native-secret' },
          set: async (args) => { calls.push(['set', args]); return true },
          delete: async (args) => { calls.push(['delete', args]); return true },
          clear: async (args) => { calls.push(['clear', args]); return true }
        }
      }
    }
  }, async () => {
    const storage = (await secureStoragePlugin.client.context({}))({})
    assert.equal(await storage.set('token', 'native-secret'), 'native-secret')
    assert.equal(await storage.get('token'), 'native-secret')
    assert.equal(await storage.delete('token'), true)
    assert.equal(await storage.clear(), true)
    assert.deepEqual(calls, [
      ['set', { key: 'token', value: 'native-secret' }],
      ['get', { key: 'token' }],
      ['delete', { key: 'token' }],
      ['clear', {}]
    ])
  })
})

test('secure storage falls back to sessionStorage and memory on web', async () => {
  globalThis.sessionStorage = memoryStorage()
  await withWindow({}, async () => {
    const storage = (await secureStoragePlugin.client.context({}))({})
    assert.equal(await storage.get('missing'), null)
    await storage.set('derived:key', 'secret')
    assert.equal(await storage.get('derived:key'), 'secret')
    assert.equal(globalThis.sessionStorage.getItem('atoll_sec:derived:key'), 'secret')
    await storage.delete('derived:key')
    assert.equal(await storage.get('derived:key'), null)
    await storage.set('another', 'value')
    await storage.clear()
    assert.equal(await storage.get('another'), null)
  })
  delete globalThis.sessionStorage
})

test('native secure storage failures are non-fatal', async () => {
  globalThis.sessionStorage = memoryStorage()
  await withWindow({
    Capacitor: {
      getPlatform: () => 'android',
      Plugins: {
        SecureStorage: {
          set: async () => { throw new Error('keychain unavailable') },
          get: async () => { throw new Error('keychain unavailable') },
          delete: async () => { throw new Error('keychain unavailable') },
          clear: async () => { throw new Error('keychain unavailable') }
        }
      }
    }
  }, async () => {
    const storage = (await secureStoragePlugin.client.context({}))({})
    assert.equal(await storage.set('token', 'cached'), 'cached')
    assert.equal(await storage.get('token'), 'cached')
    assert.equal(await storage.delete('token'), true)
    assert.equal(await storage.clear(), true)
  })
  delete globalThis.sessionStorage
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
    const deepLink = (await deepLinkPlugin.client.context({}))({})
    const received = []
    const stop = await deepLink.onOpenUrl((url) => received.push(url))
    registeredHandler({ payload: 'atoll://join?code=abc123' })
    assert.deepEqual(received, ['atoll://join?code=abc123'])
    stop()
    assert.equal(unlistened, true)
  })
})
