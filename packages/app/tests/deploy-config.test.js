import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('CDN headers harden the web deployment', () => {
  const headers = read('public/_headers')
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1] ?? ''
  assert.match(csp, /default-src 'self'/)
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(csp, /connect-src 'self'/)
  assert.match(headers, /Strict-Transport-Security:/)
  assert.match(headers, /X-Content-Type-Options: nosniff/)
  assert.match(headers, /X-Frame-Options: DENY/)
  assert.match(headers, /\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/)
  assert.match(headers, /\/sw\.js\n {2}Cache-Control: no-cache/)
})

test('CDN redirects keep the SPA fallback and route /licenses', () => {
  const redirects = read('public/_redirects')
  assert.match(redirects, /^\/app\/\* {2}\/app\.html {2}200$/m)
  assert.match(redirects, /^\/licenses {2}\/licenses\.html {2}200$/m)
})
