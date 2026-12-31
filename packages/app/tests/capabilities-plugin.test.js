import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import capabilitiesPlugin from '../src/plugins/capabilities-plugin.js'

const withFetch = async (capabilities, run) => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => capabilities }
  }
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

test('capabilities are fetched once and cached', async () => {
  await withFetch({ version: '3.0.6', calling: true, websocket: { protocol: 'pusher-v7', url: 'wss://ws' } }, async (calls) => {
    const api = (await capabilitiesPlugin.client.context(testContext({})))(testContext({}))
    const first = await api.get()
    const second = await api.get()
    assert.equal(first, second)
    assert.equal(calls.length, 1)
    assert.equal(api.has('calling'), true)
    assert.equal(api.has('sessions_enabled'), false)
    assert.equal(api.protocol(), 'pusher-v7')
    assert.equal(api.websocket().url, 'wss://ws')
    assert.equal(api.version(), '3.0.6')
    assert.equal(api.incompatible(), false)

    await api.refresh()
    assert.equal(calls.length, 2)

    api.clear()
    assert.equal(api.has('calling'), false)
    assert.equal(api.version(), null)
  })
})

test('a different major version marks the server incompatible', async () => {
  await withFetch({ version: '4.1.0' }, async () => {
    const api = (await capabilitiesPlugin.client.context(testContext({})))(testContext({}))
    await api.get()
    assert.equal(api.incompatible(), true)
  })
})

test('a failed fetch falls back to defaults and is not cached', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 503 })
  try {
    const api = (await capabilitiesPlugin.client.context(testContext({})))(testContext({}))
    const capabilities = await api.get()
    assert.equal(capabilities.version, undefined)
    assert.equal(api.has('calling'), false)
    assert.equal(api.version(), null)
    assert.equal(api.available(), false)
    assert.match(String(api.lastError()), /503/)

    // Defaults are not cached: the next call retries the fetch.
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      return { ok: true, status: 200, json: async () => ({ version: '3.0.6', calling: true }) }
    }
    const retried = await api.get()
    assert.equal(retried.version, '3.0.6')
    assert.equal(calls, 1)
    assert.equal(api.lastError(), null)
    assert.equal(api.available(), true)
  } finally {
    globalThis.fetch = original
  }
})
