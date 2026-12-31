import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'
import { generateUserKeyPair, openJson, BOT_INFO } from '../src/lib/bot/crypto.js'
import { openRoomSettingValue } from '../src/lib/bot/settings-form.js'

test('bot plugin lists room/bot settings and encrypts room setting writes with the room key', async () => {
  const calls = []
  const roomSecret = new Uint8Array(32).fill(17)
  const botKeys = generateUserKeyPair()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    if (String(url).endsWith('/settings/theme') && options.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ settings: [{ key: 'theme', type: 'text', scope: 'room', secret: false, value: null }] })
    }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      chat: { roomPublisherKey: async (roomId, epoch, options) => {
        assert.equal(roomId, 'room_1')
        assert.equal(epoch, 0)
        assert.equal(options.noPublish, true)
        return { epoch: 0, secretKey: roomSecret, publicKey: 'pub' }
      } },
      secureStorage: { get: async () => null }
    }))
    const roomSettings = await plugin.listRoomSettings('room_1', 'bot_1')
    assert.equal(roomSettings.settings[0].key, 'theme')
    assert.equal(calls[0].url, '/api/v1/rooms/room_1/bots/bot_1/settings')

    await plugin.listBotSettings('cap_1')
    assert.equal(calls[1].url, '/api/v1/capsules/cap_1/settings')

    await plugin.putBotSetting('cap_1', 'api_token', { value_encrypted_bot: 'bot-ct' })
    assert.equal(calls[2].method, 'PUT')
    assert.equal(calls[2].url, '/api/v1/capsules/cap_1/settings/api_token')

    const prepared = await plugin.prepareSettingFieldWrite({
      field: { key: 'theme', type: 'text', scope: 'room', secret: false },
      rawValue: 'dark',
      botCommandPubkey: botKeys.publicKey,
      roomId: 'room_1'
    })
    assert.equal(await openRoomSettingValue(prepared.payload.value_encrypted_client, roomSecret), 'dark')
    assert.equal(
      await openJson(JSON.parse(prepared.payload.value_encrypted_bot), botKeys.secretKey, BOT_INFO.settings),
      'dark'
    )

    await plugin.putRoomSetting('room_1', 'bot_1', 'theme', prepared.payload)
    assert.equal(calls[3].url, '/api/v1/rooms/room_1/bots/bot_1/settings/theme')
    assert.equal(calls[3].method, 'PUT')
  } finally {
    globalThis.fetch = originalFetch
  }
})
