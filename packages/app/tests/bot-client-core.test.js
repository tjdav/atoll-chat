import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBotApi } from '../src/lib/bot/api.js'
import { sealBotEnvelope, openBotEnvelope, bytesToB64u, b64uToBytes, BOT_INFO } from '../src/lib/bot/crypto.js'
import { mountCapsule, validateCapsuleSource } from '../src/lib/bot/capsule-host.js'
import { x25519 } from '@noble/curves/ed25519.js'

test('bot API wraps requests, errors and encrypted command invocation', async () => {
  const calls = []
  const responses = [
    { commands: [] },
    { command_id: 'cmd_1' }
  ]
  const api = createBotApi({
    token: 'session-token',
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, status: calls.length === 1 ? 200 : 201, json: async () => responses[calls.length - 1] }
    }
  })
  const listed = await api.listCommands('status=queued')
  assert.deepEqual(listed, { commands: [] })
  assert.equal(calls[0].url, '/api/v1/users/me/commands?status=queued')
  assert.equal(calls[0].options.headers.authorization, 'Bearer session-token')

  const botSecret = new Uint8Array(32).fill(4)
  const botPub = bytesToB64u(x25519.getPublicKey(botSecret))
  const result = await api.sendCommand({
    roomId: 'room_1', botId: 'bot_1', botCommandPubkey: botPub, action: 'shake', args: { question: 'yes?' }, requestId: 'r1'
  })
  assert.equal(result.command_id, 'cmd_1')
  const sent = JSON.parse(calls[1].options.body)
  assert.equal(sent.action, 'shake')
  assert.equal(sent.bot_id, 'bot_1')
  const envelope = JSON.parse(new TextDecoder().decode(b64uToBytes(sent.ciphertext)))
  const payload = JSON.parse(await openBotEnvelope(envelope, botSecret, BOT_INFO.command))
  assert.deepEqual(payload, { action: 'shake', args: { question: 'yes?' }, clientRequestId: 'r1' })

  const failing = createBotApi({
    token: 't',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: 'bots_disabled' }) })
  })
  await assert.rejects(() => failing.listCapsules(), (err) => err.status === 403 && err.code === 'bots_disabled')
})

test('capsule host validates through Coralite and requires safe raw mount API with error boundary', () => {
  const missing = validateCapsuleSource('<template><p>{{ x }}</p></template>', 'x-test', {})
  assert.equal(missing.valid, false)
  assert.equal(missing.errors[0].code, 'coralite_validator_unavailable')

  let mountedArgs = null
  const coralite = {
    validateModule: (source, options) => {
      if (!source.includes('<template')) {
        return { valid: false, componentTag: options.expectedTag, diagnostics: [{ code: 'CORALITE-E100', severity: 'error', message: 'missing template' }] }
      }
      if (options.expectedTag && options.expectedTag !== 'x-magic' && options.expectedTag !== 'x-bad' && options.expectedTag !== 'x-crash' && options.expectedTag !== 'x-ok') {
        return { valid: false, diagnostics: [{ code: 'CORALITE-E120', severity: 'error', message: 'tag mismatch' }] }
      }
      return { valid: true, componentTag: options.expectedTag, diagnostics: [] }
    },
    mountRawComponent: (args) => {
      mountedArgs = args
      if (args.state.crash) throw new Error('component crashed')
      return { destroy: () => { mountedArgs.destroyed = true }, update: () => {} }
    }
  }
  assert.equal(validateCapsuleSource('<template><button>Ask</button></template>', 'x-magic', coralite).valid, true)
  const badSource = validateCapsuleSource('<div>bad</div>', 'x-magic', coralite)
  assert.equal(badSource.valid, false)
  assert.equal(badSource.errors[0].code, 'CORALITE-E100')

  const container = {}
  const ok = mountCapsule({ container, tag: 'x-magic', source: '<template><button>Ask</button></template>', state: {}, coralite, onAction: () => {} })
  assert.equal(ok.mounted, true)
  assert.equal(mountedArgs.tag, 'x-magic')
  ok.destroy()
  assert.equal(mountedArgs.destroyed, true)

  const invalid = mountCapsule({ container, tag: 'x-bad', source: '<div>no template</div>', coralite })
  assert.equal(invalid.mounted, false)
  assert.equal(invalid.error, 'validation_failed')

  const crash = mountCapsule({ container, tag: 'x-crash', source: '<template></template>', state: { crash: true }, coralite })
  assert.equal(crash.mounted, false)
  assert.equal(crash.error, 'mount_failed')

  const noApi = mountCapsule({ container, tag: 'x-ok', source: '<template></template>', coralite: { validateModule: () => ({ valid: true }) } })
  assert.equal(noApi.mounted, false)
  assert.equal(noApi.error, 'coralite_raw_mount_api_required')
})

test('bot envelope crypto round-trips with base64url encoding', async () => {
  const secret = new Uint8Array(32).fill(7)
  const pub = bytesToB64u(x25519.getPublicKey(secret))
  const env = await sealBotEnvelope({ hello: 'world' }, pub, BOT_INFO.command)
  assert.equal(env.alg, 'x25519-hkdf-sha256-aes256gcm')
  assert.equal(JSON.parse(await openBotEnvelope(env, secret, BOT_INFO.command)).hello, 'world')
})
