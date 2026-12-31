import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'
import biometricsPlugin from '../src/plugins/biometrics-plugin.js'
import pickersPlugin from '../src/plugins/pickers-plugin.js'
import turnPlugin from '../src/plugins/turn-plugin.js'

test('auth plugin exposes boot and session-change surface', () => {
  const api = authPlugin.server.context(testContext({}))(testContext({}))
  assert.equal(typeof api.deriveIdentityKey, 'function')
  assert.equal(api.isAuthenticated(), false)
})

test('TURN plugin exposes the credentials contract', () => {
  const api = turnPlugin.server.context(testContext({}))(testContext({}))
  assert.equal(typeof api.credentials, 'function')
})

test('biometrics plugin exposes V2-51 interface', async () => {
  const api = (await biometricsPlugin.client.context(testContext({})))(testContext({}))
  for (const method of ['available', 'enrol', 'verify', 'failureCount', 'wipePIN']) {
    assert.equal(typeof api[method], 'function', `missing ${method}`)
  }
})

test('pickers plugin exposes V2-54 interface', async () => {
  const api = (await pickersPlugin.client.context(testContext({})))(testContext({}))
  for (const method of ['file', 'image', 'camera', 'contact']) {
    assert.equal(typeof api[method], 'function', `missing ${method}`)
  }
})
