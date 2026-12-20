import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createPasskey,
  fromBase64Url,
  parseCreationOptions,
  serializeRegistrationCredential,
  toBase64Url
} from '../src/lib/auth/passkeys.js'

test('base64url round-trips arbitrary bytes', () => {
  const bytes = new Uint8Array([251, 255, 0, 1, 62, 63])
  assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes)
})

test('parseCreationOptions converts the challenge, user id and excluded ids', () => {
  const options = parseCreationOptions({
    publicKey: {
      challenge: toBase64Url(new Uint8Array([1, 2, 3])),
      user: { id: toBase64Url(new Uint8Array([4, 5])), name: 'alice' },
      excludeCredentials: [{ id: toBase64Url(new Uint8Array([6])), type: 'public-key' }]
    }
  })
  assert.deepEqual(new Uint8Array(options.challenge), new Uint8Array([1, 2, 3]))
  assert.deepEqual(new Uint8Array(options.user.id), new Uint8Array([4, 5]))
  assert.deepEqual(new Uint8Array(options.excludeCredentials[0].id), new Uint8Array([6]))
})

test('serializeRegistrationCredential base64url-encodes the attestation', () => {
  const credential = {
    id: 'cred',
    rawId: new Uint8Array([1]).buffer,
    type: 'public-key',
    response: {
      clientDataJSON: new Uint8Array([2]).buffer,
      attestationObject: new Uint8Array([3]).buffer,
      getTransports: () => ['internal']
    },
    getClientExtensionResults: () => ({ credProps: { rk: true } })
  }
  const json = serializeRegistrationCredential(credential)
  assert.equal(json.id, 'cred')
  assert.equal(json.rawId, toBase64Url(new Uint8Array([1])))
  assert.equal(json.response.clientDataJSON, toBase64Url(new Uint8Array([2])))
  assert.equal(json.response.attestationObject, toBase64Url(new Uint8Array([3])))
  assert.deepEqual(json.response.transports, ['internal'])
  assert.deepEqual(json.clientExtensionResults, { credProps: { rk: true } })
})

test('createPasskey runs the server ceremony and posts the credential', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push([url, init.method ?? 'GET', init.body])
    if (url.endsWith('/register/start')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ceremony_id: 'c1',
          options: {
            publicKey: {
              challenge: 'AAAA',
              user: { id: 'AAAA' },
              excludeCredentials: []
            }
          }
        })
      }
    }
    return { ok: true, status: 201, json: async () => ({ passkey: { id: 'pk' } }) }
  }
  const credentials = {
    create: async ({ publicKey }) => {
      assert.ok(publicKey.challenge instanceof Uint8Array)
      return {
        id: 'cred',
        rawId: new Uint8Array([1]).buffer,
        type: 'public-key',
        response: {
          clientDataJSON: new Uint8Array([2]).buffer,
          attestationObject: new Uint8Array([3]).buffer
        },
        getClientExtensionResults: () => ({})
      }
    }
  }

  const result = await createPasskey({ token: 't', name: 'Phone', credentials, fetchImpl })
  assert.deepEqual(result, { passkey: { id: 'pk' } })
  assert.equal(calls.length, 2)
  assert.match(calls[0][0], /register\/start$/)
  assert.match(calls[1][0], /register\/finish$/)
  assert.equal(JSON.parse(calls[1][2]).ceremony_id, 'c1')
  assert.equal(JSON.parse(calls[1][2]).name, 'Phone')
})

test('createPasskey rejects when the prompt is dismissed', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ceremony_id: 'c1', options: { publicKey: { challenge: 'AAAA', user: { id: 'AAAA' } } } })
  })
  const credentials = { create: async () => null }
  await assert.rejects(
    createPasskey({ credentials, fetchImpl }),
    /passkey_creation_cancelled/
  )
})
