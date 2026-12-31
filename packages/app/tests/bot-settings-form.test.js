import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  hydrateSettingFields,
  hydrateUserSettingFields,
  openRoomSettingValue,
  prepareSettingFieldWrite,
  prepareUserSettingWrite,
  sealRoomSettingValue
} from '../src/lib/bot/settings-form.js'
import { bytesToB64u, generateUserKeyPair, openJson, sealJson, BOT_INFO, prepareSettingWrite } from '../src/lib/bot/crypto.js'

async function sealedClientValue (value, userPublicKey) {
  return JSON.stringify(await sealJson(value, userPublicKey, BOT_INFO.settings))
}

test('settings form hydrates visible values, preserves secret state and reports decrypt errors', async () => {
  const user = generateUserKeyPair()
  const settings = [
    { key: 'greeting', type: 'text', scope: 'user', secret: false, isSet: true, value: await sealedClientValue('Hello', user.publicKey), label: 'Greeting' },
    { key: 'enabled', type: 'boolean', scope: 'user', secret: false, isSet: true, value: await sealedClientValue(true, user.publicKey) },
    { key: 'apiKey', type: 'secret', scope: 'user', secret: true, isSet: true, value: null, label: 'API key' },
    { key: 'broken', type: 'text', scope: 'user', secret: false, isSet: true, value: 'not-json' },
    { key: 'missing', type: 'text', scope: 'user', secret: false, isSet: false, value: null }
  ]
  const fields = await hydrateUserSettingFields({ settings, userSecret: user.secretKey })
  assert.equal(fields[0].value, 'Hello')
  assert.equal(fields[0].isSet, true)
  assert.equal(fields[1].value, true)
  assert.equal(fields[2].secret, true)
  assert.equal(fields[2].isSet, true)
  assert.equal(fields[2].value, '')
  assert.ok(fields[3].decryptError)
  assert.equal(fields[3].value, '')
  assert.equal(fields[4].isSet, false)
})

test('settings form validates input and prepares encrypted writes for each field type', async () => {
  const user = generateUserKeyPair()
  const bot = generateUserKeyPair()
  const textField = { key: 'greeting', type: 'text', scope: 'user', secret: false }
  const write = await prepareUserSettingWrite({
    field: textField,
    rawValue: ' Hello ',
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.equal(write.skip, false)
  assert.equal(write.error, null)
  assert.equal(write.payload.value_encrypted_client !== undefined, true)
  const clientEnvelope = JSON.parse(write.payload.value_encrypted_client)
  assert.equal(await openJson(clientEnvelope, user.secretKey, BOT_INFO.settings), ' Hello ')
  const botEnvelope = JSON.parse(write.payload.value_encrypted_bot)
  assert.equal(await openJson(botEnvelope, bot.secretKey, BOT_INFO.settings), ' Hello ')

  const secretField = { key: 'apiKey', type: 'secret', scope: 'user', secret: true }
  assert.deepEqual(await prepareUserSettingWrite({ field: secretField, rawValue: '', botCommandPubkey: bot.publicKey, clientPublicKey: user.publicKey }), { skip: true, payload: null })
  const secretWrite = await prepareUserSettingWrite({
    field: secretField,
    rawValue: 'shh',
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.equal(secretWrite.payload.value_encrypted_client, undefined)
  assert.equal(await openJson(JSON.parse(secretWrite.payload.value_encrypted_bot), bot.secretKey, BOT_INFO.settings), 'shh')

  const numberField = { key: 'count', type: 'number', scope: 'user', secret: false }
  const bad = await prepareUserSettingWrite({
    field: numberField,
    rawValue: 'many',
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.equal(bad.error, 'number')
  const good = await prepareUserSettingWrite({
    field: numberField,
    rawValue: '3',
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.equal(await openJson(JSON.parse(good.payload.value_encrypted_client), user.secretKey, BOT_INFO.settings), 3)

  const boolField = { key: 'enabled', type: 'boolean', scope: 'user', secret: false }
  const boolWrite = await prepareUserSettingWrite({
    field: boolField,
    rawValue: false,
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.equal(await openJson(JSON.parse(boolWrite.payload.value_encrypted_client), user.secretKey, BOT_INFO.settings), false)
})

test('settings form helper accepts pre-sealed payload shape compatibility', async () => {
  const user = generateUserKeyPair()
  const bot = generateUserKeyPair()
  const sealed = await prepareSettingWrite({
    declaration: { key: 'x', secret: false },
    value: 'abc',
    botCommandPubkey: bot.publicKey,
    clientPublicKey: user.publicKey
  })
  assert.ok(sealed.value_encrypted_bot)
  assert.equal(await openJson(JSON.parse(sealed.value_encrypted_client), user.secretKey, BOT_INFO.settings), 'abc')
  assert.equal(bytesToB64u(new Uint8Array([1, 2])), 'AQI')
})

test('room setting values encrypt symmetrically and generic field writes use custom client encryption', async () => {
  const roomSecret = new Uint8Array(32).fill(7)
  const sealedRoom = await sealRoomSettingValue('room value', roomSecret)
  assert.equal(await openRoomSettingValue(sealedRoom, roomSecret), 'room value')
  await assert.rejects(() => openRoomSettingValue(sealedRoom, new Uint8Array(32).fill(8)))
  await assert.rejects(() => openRoomSettingValue('not-json', roomSecret))

  const bot = generateUserKeyPair()
  const fields = await hydrateSettingFields({
    settings: [
      { key: 'topic', type: 'text', scope: 'room', secret: false, isSet: true, value: sealedRoom },
      { key: 'secret', type: 'text', scope: 'room', secret: true, isSet: true, value: null }
    ],
    openClientValue: (value, entry) => entry.scope === 'room' ? openRoomSettingValue(value, roomSecret) : value
  })
  assert.equal(fields[0].value, 'room value')
  assert.equal(fields[0].scope, 'room')
  assert.equal(fields[1].value, '')
  assert.equal(fields[1].isSet, true)

  const write = await prepareSettingFieldWrite({
    field: { key: 'topic', type: 'text', scope: 'room', secret: false },
    rawValue: 'new topic',
    botCommandPubkey: bot.publicKey,
    encryptClientValue: (value) => sealRoomSettingValue(value, roomSecret)
  })
  assert.equal(await openRoomSettingValue(write.payload.value_encrypted_client, roomSecret), 'new topic')
  assert.equal(await openJson(JSON.parse(write.payload.value_encrypted_bot), bot.secretKey, BOT_INFO.settings), 'new topic')
})
