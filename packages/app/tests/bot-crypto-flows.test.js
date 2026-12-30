import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BOT_INFO,
  b64uToBytes,
  bytesToB64u,
  generateUserKeyPair,
  openBotUserMessage,
  openClientSetting,
  openCommandResult,
  openSettingForBot,
  prepareSettingWrite,
  publicKeyForSecret,
  sealJson
} from '../src/lib/bot/crypto.js'
import { bytesToB64u as helperB64u, createBotKeyBundle, publicBundleFromSecrets, sealJson as helperSealJson } from './helpers/bot-crypto.js'

test('user key generation and setting write preparation handle secret and non-secret scopes', async () => {
  const user = generateUserKeyPair()
  assert.equal(publicKeyForSecret(user.secretKey), user.publicKey)
  assert.deepEqual(publicKeyForSecret(bytesToB64u(user.secretKey)), user.publicKey)
  const bot = createBotKeyBundle()
  const botPub = publicBundleFromSecrets(bot).botCommandPubkey

  const secretWrite = await prepareSettingWrite({
    declaration: { key: 'token', type: 'text', scope: 'user', secret: true },
    value: 's3cret',
    botCommandPubkey: botPub,
    clientPublicKey: user.publicKey
  })
  assert.equal(secretWrite.value_encrypted_client, undefined)
  assert.equal(await openSettingForBot(secretWrite.value_encrypted_bot, bot.commandSecret), 's3cret')

  const plainWrite = await prepareSettingWrite({
    declaration: { key: 'greeting', type: 'text', scope: 'user', secret: false },
    value: { text: 'hello' },
    botCommandPubkey: botPub,
    clientPublicKey: user.publicKey
  })
  assert.deepEqual(await openSettingForBot(plainWrite.value_encrypted_bot, bot.commandSecret), { text: 'hello' })
  assert.deepEqual(await openClientSetting(plainWrite.value_encrypted_client, user.secretKey), { text: 'hello' })
  await assert.rejects(() => prepareSettingWrite({
    declaration: { key: 'greeting', type: 'text', scope: 'user', secret: false },
    value: 'x',
    botCommandPubkey: botPub
  }), /client public key required/)
})

test('command results and bot user message ciphertexts decrypt to payloads', async () => {
  const user = generateUserKeyPair()
  const result = { schemaVersion: '1.0', kind: 'command_result', resultType: 'text', body: 'It is certain.' }
  const resultEnvelope = await helperSealJson(result, user.publicKey, BOT_INFO.userMessage)
  const resultCiphertext = helperB64u(new TextEncoder().encode(JSON.stringify(resultEnvelope)))
  assert.deepEqual(await openCommandResult(resultCiphertext, user.secretKey), result)
  await assert.rejects(() => openCommandResult(resultCiphertext, generateUserKeyPair().secretKey))

  const dm = { schemaVersion: '1.0', kind: 'direct_message', resultType: 'text', body: 'Hello' }
  const dmEnvelope = await sealJson(dm, user.publicKey, BOT_INFO.userMessage)
  const dmCiphertext = bytesToB64u(new TextEncoder().encode(JSON.stringify(dmEnvelope)))
  assert.deepEqual(await openBotUserMessage(dmCiphertext, user.secretKey), dm)
  assert.ok(b64uToBytes(dmCiphertext).length > 0)
})
