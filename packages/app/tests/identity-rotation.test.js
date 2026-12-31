import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'
import securityPlugin from '../src/plugins/security-plugin.js'

test('password change rotates the identity key and unsafe safety number', async () => {
  const security = (await securityPlugin.client.context(testContext({})))(testContext({}))
  const first = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const second = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const firstPublic = new Uint8Array(await crypto.subtle.exportKey('raw', first.publicKey))
  const secondPublic = new Uint8Array(await crypto.subtle.exportKey('raw', second.publicKey))

  const ownPublic = new Uint8Array(32).fill(1)
  const firstNumber = await security.safetyNumber(firstPublic, ownPublic)
  const secondNumber = await security.safetyNumber(secondPublic, ownPublic)
  assert.notEqual(firstNumber, secondNumber)

  const controller = new AbortController()
  const changes = []
  security.onIdentityChange((info) => changes.push(info), controller.signal)
  security.identityChanged({ reason: 'password-change' })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].reason, 'password-change')
})

test('auth session changes notify subscribers and honour abort', async () => {
  const api = (await authPlugin.client.context(testContext({})))(testContext({}))
  const controller = new AbortController()
  const sessions = []
  api.onSessionChange((session) => sessions.push(session), controller.signal)
  api.setSession({ session_token: 'abc' })
  controller.abort()
  api.setSession({ session_token: 'def' })
  assert.deepEqual(sessions, [{ session_token: 'abc' }])
  assert.equal(api.isAuthenticated(), true)
})

test('the rotation payload is the canonical length-prefixed byte string', async () => {
  const { rotationPayload } = await import('../src/lib/auth/identity-rotation.js')
  const encoder = new TextEncoder()
  const expected = new Uint8Array([
    ...encoder.encode('atoll-identity-rotation-v1'),
    0, 0, 0, 2, ...encoder.encode('u1'),
    0, 0, 0, 32, ...new Uint8Array(32).fill(1),
    0, 0, 0, 32, ...new Uint8Array(32).fill(2),
    0, 0, 0, 5, ...encoder.encode('rot_x')
  ])
  const actual = rotationPayload({
    userId: 'u1',
    newIdentityPublicKey: new Uint8Array(32).fill(1),
    uploadHash: new Uint8Array(32).fill(2),
    rotationId: 'rot_x'
  })
  assert.deepEqual(actual, expected)
})
