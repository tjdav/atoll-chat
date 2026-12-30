import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  OPERATOR_PAYLOAD_INFO,
  OPERATOR_RESPONSE_INFO,
  createOperatorConsole,
  createOperatorPayloadWrap,
  openOperatorWrap,
  openQueueEntryPayload,
  sealOperatorResponse
} from '../src/lib/bot/operators.js'
import { b64uToBytes, generateUserKeyPair, openJson } from '../src/lib/bot/crypto.js'

test('operator payload wraps decrypt operator-side payloads', async () => {
  const operator = generateUserKeyPair()
  const payload = { question: 'Refund order?', customer: 'u1' }
  const { envelope } = await createOperatorPayloadWrap({
    payload,
    operatorUserId: 'op_1',
    operatorPublicKey: operator.publicKey
  })
  assert.equal(envelope.info, OPERATOR_PAYLOAD_INFO)
  const opened = await openOperatorWrap(envelope, operator.secretKey)
  assert.deepEqual(opened, payload)
  assert.deepEqual(await openQueueEntryPayload({
    operator_wrap: { operator_user_id: 'op_1', envelope }
  }, operator.secretKey), payload)
  await assert.rejects(() => openOperatorWrap(envelope, generateUserKeyPair().secretKey))
})

test('operator console lists/opens/responds with encrypted response envelopes', async () => {
  const operator = generateUserKeyPair()
  const bot = generateUserKeyPair()
  const payload = { question: 'Approve?' }
  const { envelope } = await createOperatorPayloadWrap({
    payload,
    operatorUserId: 'op_1',
    operatorPublicKey: operator.publicKey
  })
  const calls = []
  const api = {
    listQueue: async (botId, status) => {
      calls.push(['list', botId, status])
      return [{ id: 'opq_1', status: 'pending' }]
    },
    getQueueEntry: async (botId, requestId) => {
      calls.push(['get', botId, requestId])
      return { id: 'opq_1', request_id: requestId, operator_wrap: envelope, payload_wraps: [] }
    },
    respondQueue: async (botId, requestId, ciphertext, note) => {
      calls.push(['respond', botId, requestId, ciphertext, note])
      return { id: 'opq_1', status: 'answered' }
    }
  }
  const consoleClient = createOperatorConsole({ api, botId: 'bot_1', operatorSecret: operator.secretKey })
  const listed = await consoleClient.list('pending')
  assert.equal(listed.length, 1)
  const opened = await consoleClient.open('opq_1')
  assert.deepEqual(opened.payload, payload)
  const replied = await consoleClient.respond('opq_1', { approved: true }, { note: 'ok', botCommandPubkey: bot.publicKey })
  assert.equal(replied.entry.status, 'answered')
  const env = JSON.parse(new TextDecoder().decode(b64uToBytes(replied.ciphertext)))
  assert.equal(env.info, OPERATOR_RESPONSE_INFO)
  assert.deepEqual(await openJson(env, bot.secretKey, OPERATOR_RESPONSE_INFO), { approved: true })

  const direct = await sealOperatorResponse({ ok: true }, bot.publicKey)
  const directEnv = JSON.parse(new TextDecoder().decode(b64uToBytes(direct)))
  assert.deepEqual(await openJson(directEnv, bot.secretKey, OPERATOR_RESPONSE_INFO), { ok: true })
  assert.deepEqual(calls.map((c) => c[0]), ['list', 'get', 'respond'])
})
