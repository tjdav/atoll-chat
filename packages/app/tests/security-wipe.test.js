import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import securityPlugin from '../src/plugins/security-plugin.js'

const createContext = () => {
  const calls = []
  const localStorage = {
    values: new Map([['atoll_session_token', 'token']]),
    clear () { calls.push('localStorage.clear'); this.values.clear() }
  }
  const sessionStorage = {
    values: new Map([['atoll_sec:key', 'secret']]),
    clear () { calls.push('sessionStorage.clear'); this.values.clear() }
  }
  const instanceContext = {
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: { remove: async (userId) => { calls.push(`storage.remove:${userId}`) } },
    secureStorage: { clear: async () => { calls.push('secureStorage.clear') } }
  }
  return { calls, instanceContext, localStorage, sessionStorage }
}

const withStorage = async ({ localStorage, sessionStorage }, run) => {
  const previousLocal = globalThis.localStorage
  const previousSession = globalThis.sessionStorage
  globalThis.localStorage = localStorage
  globalThis.sessionStorage = sessionStorage
  try {
    await run()
  } finally {
    globalThis.localStorage = previousLocal
    globalThis.sessionStorage = previousSession
  }
}

test('the emergency wipe requires the confirmation word', async () => {
  const { calls, instanceContext } = createContext()
  const security = (await securityPlugin.client.context(testContext({})))(testContext(instanceContext))

  await assert.rejects(() => security.executeWipe({ confirm: 'wipe' }), /Type WIPE/)
  await assert.rejects(() => security.executeWipe({ confirm: 'nope' }), /Type WIPE/)
  assert.deepEqual(calls, [])
})

test('the emergency wipe clears local state after confirmation', async () => {
  const context = createContext()
  const security = (await securityPlugin.client.context(testContext({})))(testContext(context.instanceContext))

  await withStorage(context, async () => {
    assert.equal(await security.executeWipe({ confirm: ' WIPE ' }), true)
  })

  assert.deepEqual(context.calls, [
    'storage.remove:u1',
    'secureStorage.clear',
    'localStorage.clear',
    'sessionStorage.clear'
  ])
  assert.equal(context.localStorage.values.size, 0)
  assert.equal(context.sessionStorage.values.size, 0)
})

test('a failing storage removal does not stop the wipe', async () => {
  const { calls, instanceContext, localStorage, sessionStorage } = createContext()
  instanceContext.storage.remove = async () => { throw new Error('locked') }
  const security = (await securityPlugin.client.context(testContext({})))(testContext(instanceContext))

  await withStorage({ localStorage, sessionStorage }, async () => {
    assert.equal(await security.executeWipe({ confirm: 'WIPE' }), true)
  })
  assert.ok(calls.includes('localStorage.clear'))
})
