import assert from 'node:assert/strict'
import { test } from 'node:test'

import { callNative, nativePlatform } from '../src/lib/native-bridges.js'
import biometricsPlugin from '../src/plugins/biometrics-plugin.js'
import pickersPlugin from '../src/plugins/pickers-plugin.js'

test('Capacitor plugins take precedence over the web fallback', async () => {
  globalThis.window = {
    Capacitor: {
      getPlatform: () => 'ios',
      Plugins: {
        Biometrics: { verify: async () => true },
        Pickers: { contact: async () => ({ name: 'Alice' }) }
      }
    }
  }
  try {
    assert.equal(nativePlatform(), 'ios')
    assert.equal(await callNative('Biometrics', 'verify'), true)
    assert.deepEqual(await callNative('Pickers', 'contact'), { name: 'Alice' })

    const biometrics = (await biometricsPlugin.client.context({}))({})
    assert.equal(biometrics.platform(), 'ios')
    assert.equal(await biometrics.verify(), true)

    const pickers = (await pickersPlugin.client.context({}))({})
    assert.deepEqual(await pickers.contact(), { name: 'Alice' })
  } finally {
    delete globalThis.window
  }
})

test('Tauri invoke is used when Capacitor is absent', async () => {
  const seen = []
  globalThis.window = {
    __TAURI__: {
      invoke: async (command, args) => { seen.push([command, args]); return 'tauri-result' }
    }
  }
  try {
    assert.equal(nativePlatform(), 'tauri')
    assert.equal(await callNative('Biometrics', 'enrol', { force: true }), 'tauri-result')
    assert.deepEqual(seen, [['plugin:Biometrics|enrol', { force: true }]])
  } finally {
    delete globalThis.window
  }
})

test('web platform reports no native bridge', async () => {
  globalThis.window = {}
  try {
    assert.equal(nativePlatform(), 'web')
    assert.equal(await callNative('Biometrics', 'verify'), null)
  } finally {
    delete globalThis.window
  }
})
