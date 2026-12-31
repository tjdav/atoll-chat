import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { x25519 } from '@noble/curves/ed25519.js'

import chatPlugin from '../src/plugins/chat-plugin.js'
import { open, seal } from '../src/lib/x25519-envelope.js'

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body })

function stubFetch(responses = []) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return responses.shift() ?? ok()
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

const chat = async () => (await chatPlugin.client.context(testContext({})))(testContext({}))

test('read state is debounced and then posts the exact server payload', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const api = await chat()
  const { calls, restore } = stubFetch()
  try {
    assert.equal(await api.readState('room-1', 'message-42'), true)
    assert.equal(calls.length, 0, 'not sent immediately')

    t.mock.timers.tick(30_000)
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(calls[0].url, '/api/v1/users/me/read-state')
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      room_id: 'room-1',
      last_read_message_id: 'message-42'
    })
  } finally {
    restore()
  }
})

test('reactions, replies, edits and disappearing timers use the documented endpoints', async () => {
  const api = await chat()
  const { calls, restore } = stubFetch()
  try {
    await api.react('m1', '🎉')
    await api.reply('m1', 'agreed')
    await api.editMessage('m1', 'updated')
    await api.setDisappearingTimer('r1', 3600)
    assert.deepEqual(calls.map((call) => call.url), [
      '/api/v1/messages/m1/reactions',
      '/api/v1/messages/m1/reply',
      '/api/v1/messages/m1',
      '/api/v1/rooms/r1/retention'
    ])
  } finally {
    restore()
  }
})

test('X25519 envelope round-trips a link preview payload', async () => {
  const privateKey = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = x25519.getPublicKey(privateKey)
  const envelope = await seal({ url: 'https://example.com/a' }, publicKey)
  assert.deepEqual(Object.keys(envelope).sort(), ['ciphertext', 'ephemeral_pubkey', 'nonce'])
  const decoded = JSON.parse(await open(envelope, privateKey))
  assert.equal(decoded.url, 'https://example.com/a')
})

test('link preview and extension proxy use distinct HKDF contexts', async () => {
  const api = await chat()
  const privateKey = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = x25519.getPublicKey(privateKey)
  const link = await api.linkPreview('https://example.com/a', publicKey)
  const proxied = await api.extensionProxy({ method: 'GET' }, publicKey)
  assert.equal(JSON.parse(await open(link, privateKey, 'link-preview-v1')).url, 'https://example.com/a')
  assert.equal(JSON.parse(await open(proxied, privateKey, 'extension-proxy-v1')).method, 'GET')
  await assert.rejects(() => open(link, privateKey, 'extension-proxy-v1'))
})
