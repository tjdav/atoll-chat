import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LINK_PREVIEW_CONTEXT,
  extractFirstUrl,
  fallbackPreview,
  fetchLinkPreview,
  fromBase64Flexible,
  parseOpenGraph
} from '../src/lib/links/preview.js'

const b64 = (text) => Buffer.from(text).toString('base64')

test('the first URL is extracted and trailing punctuation trimmed', () => {
  assert.equal(extractFirstUrl('see https://a.test/x and https://b.test'), 'https://a.test/x')
  assert.equal(extractFirstUrl('(https://a.test/x).'), 'https://a.test/x')
  assert.equal(extractFirstUrl('no links here'), null)
  assert.equal(extractFirstUrl('ftp://a.test'), null)
})

test('Open Graph metadata wins over title and description fallbacks', () => {
  const html = `
    <html><head>
      <title>Fallback &amp; title</title>
      <meta name="description" content="Fallback description">
      <meta property="og:title" content="OG Title">
      <meta property="og:description" content="OG description">
      <meta property="og:image" content="/img/og.png">
      <meta property="og:site_name" content="Example">
    </head></html>`
  assert.deepEqual(parseOpenGraph(html, 'https://example.com/article'), {
    url: 'https://example.com/article',
    title: 'OG Title',
    description: 'OG description',
    image: 'https://example.com/img/og.png',
    site_name: 'Example',
    fallback: false
  })

  const plain = parseOpenGraph('<title>Only a title</title>', 'https://example.com/')
  assert.equal(plain.title, 'Only a title')
  assert.equal(plain.site_name, 'example.com')
  assert.equal(plain.image, '')
})

test('the fallback card shows only the domain', () => {
  assert.deepEqual(fallbackPreview('https://example.com/x'), {
    url: 'https://example.com/x',
    title: 'example.com',
    description: '',
    image: '',
    site_name: 'example.com',
    fallback: true
  })
})

test('fetchLinkPreview decrypts the proxy envelope and parses the page', async () => {
  const { x25519 } = await import('@noble/curves/ed25519.js')
  const { hkdf } = await import('@noble/hashes/hkdf.js')
  const { sha256 } = await import('@noble/hashes/sha2.js')

  const serverPrivate = crypto.getRandomValues(new Uint8Array(32))
  const serverPublic = x25519.getPublicKey(serverPrivate)

  const fetchImpl = async (path, init) => {
    assert.equal(path, '/api/v1/link-preview/proxy')
    assert.equal(init.headers.authorization, 'Bearer token-1')
    const body = JSON.parse(init.body)
    const ephemeral = fromBase64Flexible(body.ephemeral_pubkey)
    const shared = x25519.getSharedSecret(serverPrivate, ephemeral)
    const raw = hkdf(sha256, shared, undefined, new TextEncoder().encode(LINK_PREVIEW_CONTEXT), 32)
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

    const request = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Flexible(body.nonce) },
      key,
      fromBase64Flexible(body.ciphertext)
    )))
    assert.equal(request.url, 'https://example.com/article')

    const payload = JSON.stringify({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: b64('<meta property="og:title" content="Proxied"><meta property="og:image" content="https://example.com/i.png">'),
      request_id: null
    })
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce }, key, new TextEncoder().encode(payload)
    ))
    const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')
    return new Response(JSON.stringify({ nonce: toBase64(nonce), ciphertext: toBase64(ciphertext) }), { status: 200 })
  }

  const preview = await fetchLinkPreview('https://example.com/article', {
    serverPublicKey: Buffer.from(serverPublic).toString('base64'),
    token: 'token-1',
    fetchImpl
  })
  assert.equal(preview.title, 'Proxied')
  assert.equal(preview.image, 'https://example.com/i.png')
  assert.equal(preview.fallback, false)
})

test('fetchLinkPreview degrades to the fallback without a key or on errors', async () => {
  assert.equal((await fetchLinkPreview('https://example.com/x')).fallback, true)

  const failing = await fetchLinkPreview('https://example.com/x', {
    serverPublicKey: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    fetchImpl: async () => { throw new Error('offline') }
  })
  assert.equal(failing.fallback, true)
  assert.equal(failing.title, 'example.com')
})
