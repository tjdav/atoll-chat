import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  acknowledgeDecryptedInbox,
  fetchBotCommandResult,
  loadDecryptedInbox,
  normalizeInboxThreads,
  waitForBotCommandResult
} from '../src/lib/bot/flows.js'
import { bytesToB64u, generateUserKeyPair, sealJson } from '../src/lib/bot/crypto.js'

async function sealedCiphertext (value, userPublicKey) {
  const envelope = await sealJson(value, userPublicKey, 'bot-user-message-v1')
  return bytesToB64u(new TextEncoder().encode(JSON.stringify(envelope)))
}

test('command result flow polls durable command, decrypts result and acks once', async () => {
  const user = generateUserKeyPair()
  const payload = { schemaVersion: '1.0', kind: 'command_result', resultType: 'text', body: 'Yes.' }
  const resultCiphertext = await sealedCiphertext(payload, user.publicKey)
  let polls = 0
  let acks = 0
  const api = {
    getCommand: async (id) => {
      assert.equal(id, 'cmd_1')
      polls += 1
      if (polls < 3) return { command_id: 'cmd_1', state: 'queued' }
      return {
        command_id: 'cmd_1',
        state: 'completed',
        result_ciphertext: resultCiphertext,
        result_acked_at: null
      }
    },
    ackCommand: async (id) => {
      assert.equal(id, 'cmd_1')
      acks += 1
    }
  }
  const outcome = await waitForBotCommandResult({
    api,
    commandId: 'cmd_1',
    userSecret: user.secretKey,
    timeoutMs: 1000,
    pollMs: 1,
    sleep: async () => {}
  })
  assert.equal(outcome.state, 'completed')
  assert.deepEqual(outcome.result, payload)
  assert.equal(polls, 3)
  assert.equal(acks, 1)

  const direct = await fetchBotCommandResult({
    api: {
      getCommand: async () => ({ command_id: 'c', state: 'failed', error_code: 'boom', result_ciphertext: null })
    },
    commandId: 'c',
    userSecret: user.secretKey,
    ack: true
  })
  assert.equal(direct.state, 'failed')
  assert.equal(direct.errorCode, 'boom')
  assert.equal(direct.result, null)
})

test('command wait reports timeout and abort', async () => {
  let clock = 0
  const api = { getCommand: async () => ({ command_id: 'cmd_2', state: 'queued' }) }
  const timedOut = await waitForBotCommandResult({
    api,
    commandId: 'cmd_2',
    userSecret: new Uint8Array(32),
    timeoutMs: 10,
    pollMs: 5,
    now: () => clock,
    sleep: async (ms) => { clock += ms }
  })
  assert.equal(timedOut.timedOut, true)
  assert.equal(timedOut.state, 'queued')

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => waitForBotCommandResult({
    api,
    commandId: 'cmd_2',
    userSecret: new Uint8Array(32),
    signal: controller.signal
  }), (err) => err.code === 'aborted')
})

test('inbox flow decrypts messages, preserves failures and acks unread entries', async () => {
  const user = generateUserKeyPair()
  const hello = { schemaVersion: '1.0', kind: 'direct_message', resultType: 'text', body: 'Hello' }
  const ciphertext = await sealedCiphertext(hello, user.publicKey)
  const messages = [
    { id: 'msg_1', bot_id: 'bot_1', kind: 'direct_message', result_type: 'text', ciphertext, acked_at: null },
    { id: 'msg_2', bot_id: 'bot_1', kind: 'local_message', result_type: 'text', ciphertext, acked_at: '2026-01-01T00:00:00Z' },
    { id: 'msg_3', bot_id: 'bot_1', kind: 'direct_message', result_type: 'text', ciphertext: 'not-an-envelope', acked_at: null }
  ]
  let ackIds = null
  const api = {
    listInboxMessages: async (botId) => {
      assert.equal(botId, 'bot_1')
      return messages
    },
    ackInbox: async (botId, ids) => {
      assert.equal(botId, 'bot_1')
      ackIds = ids
      return { acknowledged: ids.length }
    }
  }
  const loaded = await loadDecryptedInbox({ api, botId: 'bot_1', userSecret: user.secretKey })
  assert.equal(loaded.length, 3)
  assert.deepEqual(loaded[0].payload, hello)
  assert.equal(loaded[1].payload !== null, true)
  assert.ok(loaded[2].decryptionError)
  assert.equal(await acknowledgeDecryptedInbox({ api, botId: 'bot_1', messages: loaded }), 2)
  assert.deepEqual(ackIds, ['msg_1', 'msg_3'])

  const threads = normalizeInboxThreads({
    threads: [
      { botId: 'bot_1', displayName: 'Bot', handle: 'bot', messageCount: 3, unreadCount: 1, lastMessageAt: '2026-01-01T00:00:00Z' },
      { bot_id: 'bot_2', handle: 'second', message_count: 1, unread_count: 0 }
    ]
  })
  assert.deepEqual(threads[0], {
    botId: 'bot_1', displayName: 'Bot', handle: 'bot', messageCount: 3, unreadCount: 1, lastMessageAt: '2026-01-01T00:00:00Z'
  })
  assert.equal(threads[1].displayName, 'second')
})
