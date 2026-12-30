import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BOT_INFO,
  b64uToBytes,
  bytesToB64u,
  createBotKeyBundle,
  loadCommandEnvelopeVector,
  openBotEnvelope,
  openJson,
  publicBundleFromSecrets,
  sealBotEnvelope,
  sealJson
} from './helpers/bot-crypto.js'

test('shared fixed command envelope vector matches the Rust crypto crate', async () => {
  const v = loadCommandEnvelopeVector()
  assert.equal(v.envelope.alg, 'x25519-hkdf-sha256-aes256gcm')
  const opened = await openBotEnvelope(v.envelope, v.recipientSecretKey, v.info)
  assert.equal(opened, v.plaintext)

  const sealed = await sealBotEnvelope(v.plaintext, v.recipientPublicKey, v.info, {
    ephemeralSecret: b64uToBytes(v.ephemeralSecretKey),
    nonce: b64uToBytes(v.nonce)
  })
  assert.equal(sealed.ephemeralPubkey, v.ephemeralPublicKey)
  assert.equal(sealed.nonce, v.nonce)
  assert.equal(sealed.ciphertext, v.ciphertext)
  assert.deepEqual(sealed, v.envelope)
})

test('bot key bundle helpers produce stable public keys', () => {
  const bundle = createBotKeyBundle({
    identitySeed: new Uint8Array(32).fill(1),
    commandSecret: new Uint8Array(32).fill(2),
    mlsSeed: new Uint8Array(32).fill(3)
  })
  const pub = publicBundleFromSecrets(bundle)
  assert.equal(bytesToB64u(bundle.commandPublicKey), pub.botCommandPubkey)
  assert.equal(pub.botCommandPubkey.length, 43)
})

test('command and user-message envelopes round-trip with domain separation', async () => {
  const bot = createBotKeyBundle()
  const user = createBotKeyBundle()
  const command = { action: 'shake', args: { question: 'will it rain?' } }
  const commandEnvelope = await sealJson(command, bot.commandPublicKey, BOT_INFO.command)
  assert.equal(commandEnvelope.info, 'bot-command-v1')
  assert.deepEqual(await openJson(commandEnvelope, bot.commandSecret, BOT_INFO.command), command)
  await assert.rejects(() => openJson(commandEnvelope, bot.commandSecret, BOT_INFO.userMessage))

  const result = { schemaVersion: '1.0', kind: 'command_result', resultType: 'text', body: 'Yes.' }
  const userEnvelope = await sealJson(result, user.commandPublicKey, BOT_INFO.userMessage)
  assert.deepEqual(await openJson(userEnvelope, user.commandSecret, BOT_INFO.userMessage), result)
})
