import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'
import { BOT_INFO, bytesToB64u, generateUserKeyPair, sealJson } from '../src/lib/bot/crypto.js'
import { testContext } from './helpers/context.js'

test('late bot command results update the pending local message and persist', async () => {
  const user = generateUserKeyPair()
  const secure = new Map([['bot.user-encryption-key:user_1', bytesToB64u(user.secretKey)]])
  const commandRows = []
  const resultRows = []
  const localRows = [{
    id: 'local-1',
    roomId: 'room_1',
    content: 'Sent /ask to bot',
    sourceExtId: 'bot',
    contentType: 'card',
    cardData: { kind: 'bot_command_pending', commandId: 'cmd_late', botId: 'bot_1', roomId: 'room_1', action: 'ask', rows: [] },
    createdAt: 1
  }]
  const repos = {
    botCommands: {
      all: async () => commandRows.map((row) => ({ ...row })),
      upsert: async (row) => {
        const index = commandRows.findIndex((entry) => entry.id === row.id)
        if (index >= 0) commandRows[index] = { ...commandRows[index], ...row }
        else commandRows.push({ ...row })
      }
    },
    botCommandResults: {
      all: async () => resultRows,
      upsert: async (row) => {
        const index = resultRows.findIndex((entry) => entry.command_id === row.command_id)
        if (index >= 0) resultRows[index] = row
        else resultRows.push(row)
      }
    }
  }
  const envelope = await sealJson(
    { schemaVersion: '1.0', kind: 'command_result', resultType: 'text', body: 'Approved' },
    user.publicKey,
    BOT_INFO.userMessage
  )
  const resultCiphertext = bytesToB64u(new TextEncoder().encode(JSON.stringify(envelope)))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    if (href.includes('/api/v1/users/me/encryption-key') && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ encryption_pubkey: user.publicKey }), { status: 200 })
    }
    if (href.includes('/api/v1/users/me/commands/cmd_late/ack')) {
      return new Response('{}', { status: 200 })
    }
    if (href.includes('/api/v1/users/me/commands/cmd_late')) {
      return new Response(JSON.stringify({
        id: 'cmd_late',
        state: 'completed',
        result_type: 'text',
        result_ciphertext: resultCiphertext,
        result_acked_at: null
      }), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  }
  try {
    const overrides = testContext({
      auth: {
        session: () => ({ user_id: 'user_1' }),
        onSessionChange: () => () => {}
      },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      secureStorage: {
        get: async (key) => secure.get(key) ?? null,
        set: async (key, value) => { secure.set(key, value); return value },
        delete: async (key) => { secure.delete(key) }
      },
      storage: {
        repos: async () => repos,
        openSqlite: async () => ({ repos })
      },
      chat: {
        listLocal: async () => localRows.map((entry) => ({ ...entry, cardData: entry.cardData ? { ...entry.cardData } : null })),
        updateLocal: async (roomId, id, patch) => {
          const row = localRows.find((entry) => entry.id === id && entry.roomId === roomId)
          if (!row) return null
          Object.assign(row, patch)
          return row
        }
      }
    })
    const factory = await botPlugin.client.context(testContext({}))
    const bot = factory(overrides)
    assert.deepEqual(await bot.listPendingCommands(), [])
    await bot.recordPendingCommand({ commandId: 'cmd_late', botId: 'bot_1', roomId: 'room_1', action: 'ask' })
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && localRows[0].content !== 'Approved') {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(localRows[0].content, 'Approved')
    assert.equal(localRows[0].cardData, null)
    assert.equal(localRows[0].contentType, 'text')
    assert.equal(commandRows[0].state, 'done')
    assert.equal(JSON.parse(resultRows[0].payload_json).body, 'Approved')
    assert.equal(await bot.listPendingCommands().then((rows) => rows.length), 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
