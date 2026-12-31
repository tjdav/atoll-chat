import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCapsuleEvent,
  createCapsuleActionBridge,
  createCapsuleAssetResolver,
  parseAtollAssetRef,
  validateCapsuleEvent
} from '../src/lib/bot/capsule-bridge.js'
import { bytesToB64u } from '../src/lib/bot/crypto.js'

const manifest = {
  schemaVersion: '1.0',
  capsuleId: 'cap_1',
  version: '1.2.0',
  actions: [
    {
      name: 'shake',
      argsSchema: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', maxLength: 200 },
          style: { type: 'string', enum: ['soft', 'hard'] }
        }
      }
    }
  ]
}

test('capsule event validation enforces manifest declaration and args schema', () => {
  const ok = buildCapsuleEvent({
    manifest,
    capsuleVersion: '1.2.0',
    surfaceId: 'main',
    action: 'shake',
    args: { question: 'yes?', style: 'soft' }
  })
  assert.equal(validateCapsuleEvent(manifest, ok).valid, true)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, action: 'unknown' }).valid, false)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, capsuleVersion: '2.0.0' }).valid, false)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, args: {} }).valid, false)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, args: { question: 5 } }).valid, false)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, args: { question: 'x', style: 'bad' } }).valid, false)
  assert.equal(validateCapsuleEvent(manifest, { ...ok, surfaceId: 'Bad!' }).valid, false)
})

test('action bridge encrypts validated actions and reports pending/result/errors', async () => {
  let sent = null
  let pending = null
  let result = null
  const errors = []
  const api = {
    sendCommand: async (payload) => {
      sent = payload
      return { command_id: 'cmd_1' }
    }
  }
  const bridge = createCapsuleActionBridge({
    api,
    manifest,
    botId: 'bot_1',
    roomId: 'room_1',
    capsuleId: 'cap_1',
    capsuleVersion: '1.2.0',
    getBot: async () => ({ handle: 'bot', keyBundle: { botCommandPubkey: 'pub' } }),
    waitForResult: async () => ({ state: 'completed', result: { body: 'Certain' } }),
    onPending: (value) => { pending = value },
    onResult: (value) => { result = value },
    onError: (value) => errors.push(value)
  })
  const emitted = await bridge.emit('shake', { args: { question: 'will it?' }, surfaceId: 'main', eventId: 'evt_1' })
  assert.equal(emitted.ok, true)
  assert.equal(emitted.commandId, 'cmd_1')
  assert.equal(pending.commandId, 'cmd_1')
  assert.equal(result.result.body, 'Certain')
  assert.equal(sent.action, 'shake')
  assert.deepEqual(sent.args, { question: 'will it?' })
  assert.equal(sent.requestId, 'evt_1')
  assert.deepEqual(sent.origin, {
    capsule_id: 'cap_1',
    capsule_version: '1.2.0',
    surface_id: 'main',
    action: 'shake'
  })

  const bad = await bridge.emit('unknown', { args: {} })
  assert.equal(bad.ok, false)
  assert.equal(errors.length, 1)
  assert.ok(errors[0].errors.some((e) => e.includes('not declared')))
})

test('atoll asset resolver handles direct and slot references with decryption', async () => {
  assert.deepEqual(parseAtollAssetRef('atoll://asset/asset_1'), { kind: 'asset', assetId: 'asset_1' })
  assert.deepEqual(parseAtollAssetRef('atoll://slot/cover'), { kind: 'slot', slotId: 'cover' })
  assert.deepEqual(parseAtollAssetRef('atoll://slot/cover.image'), { kind: 'slot', slotId: 'cover.image' })
  assert.equal(parseAtollAssetRef('https://example.com/a'), null)

  const bytes = new TextEncoder().encode('ciphertext-bytes')
  const calls = []
  const api = {
    getCapsuleAsset: async (capsuleId, assetId) => {
      calls.push(['get', capsuleId, assetId])
      return { id: assetId, mime_type: 'image/png', ciphertext: bytesToB64u(bytes) }
    },
    listCapsuleAssetBindings: async (capsuleId, version) => {
      calls.push(['bindings', capsuleId, version])
      return [{ slot_id: 'cover', asset_id: 'asset_9' }]
    }
  }
  const resolver = createCapsuleAssetResolver({
    api,
    capsuleId: 'cap_1',
    version: '1.2.0',
    decrypt: async (ciphertext) => `decrypted:${new TextDecoder().decode(ciphertext)}`
  })
  const direct = await resolver.resolve('atoll://asset/asset_1')
  assert.equal(direct.assetId, 'asset_1')
  assert.equal(direct.mimeType, 'image/png')
  assert.equal(direct.bytes, 'decrypted:ciphertext-bytes')

  const slot = await resolver.resolve('atoll://slot/cover')
  assert.equal(slot.assetId, 'asset_9')
  assert.equal(slot.kind, 'slot')
  assert.equal(slot.slotId, 'cover')
  assert.equal(await resolver.resolveValue('plain value'), 'plain value')
  await assert.rejects(() => resolver.resolve('atoll://slot/missing'), (err) => err.code === 'asset_slot_unbound')
  await assert.rejects(() => resolver.resolve('atoll://bad'), (err) => err.code === 'invalid_atoll_asset_ref')
  assert.equal(calls.some((c) => c[0] === 'bindings'), true)
})
