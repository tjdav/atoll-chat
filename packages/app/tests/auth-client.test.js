import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  base64UrlToBytes,
  bytesToBase64Url,
  classifyAuthError,
  fetchAuthCapabilities,
  formatRecoveryCode,
  generateUsernames,
  isPrecomputedLookupToken,
  lastTwoWords,
  normalizeRecoveryCode,
  resolveUsernameToken,
  solveAltchaChallenge,
  validateInviteCode
} from '../src/lib/auth/auth-client.js'
import { blindEvaluate } from '../src/lib/oprf.js'
import { ristretto255 } from '@noble/curves/ed25519.js'

test('generateUsernames creates unique four-word + four-digit usernames for ocean and forest themes', () => {
  const ocean = generateUsernames('ocean', 5)
  const forest = generateUsernames('forest', 5)
  assert.equal(ocean.length, 5)
  assert.equal(forest.length, 5)
  assert.equal(new Set(ocean).size, 5)
  for (const name of [...ocean, ...forest]) {
    assert.match(name, /^[a-z]+-[a-z]+-[a-z]+-[a-z]+-\d{4}$/)
  }
})

test('validateInviteCode posts the code and ALTCHA payload to the validation endpoint', async () => {
  let captured = null
  const result = await validateInviteCode(' TICKET42 ', 'altcha-payload', async (url, opts) => {
    captured = { url, method: opts.method, body: JSON.parse(opts.body) }
    return {
      ok: true,
      status: 200,
      json: async () => ({ valid: true, remaining_uses: 1, invite_ticket: 'ticket-1' })
    }
  })
  assert.deepEqual(captured, {
    url: '/api/v1/invites/validate',
    method: 'POST',
    body: { code: 'TICKET42', altcha: 'altcha-payload' }
  })
  assert.deepEqual(result, { valid: true, remaining_uses: 1, invite_ticket: 'ticket-1' })
})

test('fetchAuthCapabilities fails closed to an invite-required registration fallback', async () => {
  const caps = await fetchAuthCapabilities(async () => ({ ok: false, status: 404 }))
  assert.equal(caps.registration.invite_required, true)
  assert.equal(caps.altcha.enabled, false)
})

test('resolveUsernameToken passes through 86-char tokens and blinds human usernames via OPRF', async () => {
  const precomputed = 'A'.repeat(86)
  assert.equal(isPrecomputedLookupToken(precomputed), true)
  assert.equal(await resolveUsernameToken(precomputed, () => { throw new Error('should not fetch') }), precomputed)

  const serverKey = new Uint8Array(32).fill(7)
  serverKey[31] &= 0x0f
  const token = await resolveUsernameToken('alice', async (url, opts) => {
    assert.equal(url, '/api/v1/oprf/blind')
    const { blinded } = JSON.parse(opts.body)
    const pt = ristretto255.Point.fromBytes(base64UrlToBytes(blinded))
    const evaluated = blindEvaluate(serverKey, pt).toBytes()
    return { ok: true, status: 200, json: async () => ({ evaluated: bytesToBase64Url(evaluated) }) }
  })
  assert.equal(isPrecomputedLookupToken(token), true)
})

test('solveAltchaChallenge finds the matching SHA-256 number', async () => {
  const salt = 'test-salt-'
  const expectedNumber = 42
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}${expectedNumber}`)))
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')

  const payloadB64 = await solveAltchaChallenge({
    parameters: { algorithm: 'SHA-256', salt, challenge: hex, maxnumber: 100 },
    signature: 'sig-123'
  })
  const decoded = JSON.parse(atob(payloadB64))
  assert.equal(decoded.number, expectedNumber)
  assert.equal(decoded.signature, 'sig-123')
})

test('solveAltchaChallenge produces a valid PBKDF2/SHA-256 v2 payload', async () => {
  const algorithm = 'PBKDF2/SHA-256'
  const cost = 50
  const keyLength = 32
  const salt = '00112233445566778899aabbccddeeff'
  const nonce = '000102030405060708090a0b0c0d0e0f'
  const expectedCounter = 37
  const password = new Uint8Array(20)
  for (let i = 0; i < 16; i += 1) password[i] = Number.parseInt(nonce.slice(i * 2, i * 2 + 2), 16)
  new DataView(password.buffer).setUint32(16, expectedCounter, false)
  const saltBytes = new Uint8Array(16)
  for (let i = 0; i < 16; i += 1) saltBytes[i] = Number.parseInt(salt.slice(i * 2, i * 2 + 2), 16)
  const key = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits'])
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: cost },
    key,
    keyLength * 8
  ))
  const expectedKey = Array.from(bits, (b) => b.toString(16).padStart(2, '0')).join('')
  const challenge = {
    parameters: {
      algorithm,
      cost,
      keyLength,
      keyPrefix: expectedKey.slice(0, 12),
      nonce,
      salt
    },
    signature: 'sig-v2'
  }

  const payloadB64 = await solveAltchaChallenge(challenge)
  const decoded = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8'))
  assert.deepEqual(decoded.challenge, challenge)
  assert.equal(decoded.solution.counter, expectedCounter)
  assert.equal(decoded.solution.derivedKey, expectedKey)
})

test('normalizeRecoveryCode, formatRecoveryCode, lastTwoWords, and classifyAuthError handle edge cases', () => {
  assert.equal(normalizeRecoveryCode(' a9ws-4dfg-7hjk-0pqr '), 'A9WS4DFG7HJK0PQR')
  assert.equal(normalizeRecoveryCode('ZVXW.WDYD_M8YK-XZDS 4M94'), 'ZVXWWDYDM8YKXZDS4M94')
  assert.equal(formatRecoveryCode('zvxw wdyd-m8yk xzds4m94'), 'ZVXW-WDYD-M8YK-XZDS-4M94')
  assert.equal(normalizeRecoveryCode(' o0-i1-l2 '), '001112')
  assert.equal(lastTwoWords('coral-quiet-dolphin-lagoon-4729'), 'lagoon-4729')
  assert.equal(classifyAuthError(429, { retry_after: 90 }).kind, 'rate-limited')
  assert.equal(classifyAuthError(0, {}, new TypeError('Failed to fetch')).kind, 'network-error')
  assert.equal(classifyAuthError(401, { error: 'bad credentials' }).kind, 'error')
})
