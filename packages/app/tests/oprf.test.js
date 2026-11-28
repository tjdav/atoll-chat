import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OPRF_DSTS, blind, blindEvaluate, deriveKeyPair, finalize } from '../src/lib/oprf.js'

const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (byte) => parseInt(byte, 16))
const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

// RFC 9497 Appendix A.1.1 — OPRF(ristretto255, SHA-512), Test Vector 1
const SEED = fromHex('a3'.repeat(32))
const KEY_INFO = fromHex('74657374206b6579')
const INPUT = fromHex('00')
const BLIND = fromHex('64d37aed22a27f5191de1c1d69fadb899d8862b58eb4220029e036ec4c1f6706')
const SK_SM = '5ebcea5ee37023ccb9fc2d2019f9d7737be85591ae8652ffa9ef0f4d37063b0e'
const BLINDED = '609a0ae68c15a3cf6903766461307e5c8bb2f95e7e6550e1ffa2dc99e412803c'
const EVALUATED = '7ec6578ae5120958eb2db1745758ff379e77cb64fe77b0b2d8cc917ea0869c7e'
const OUTPUT = '527759c3d9366f277d8c6020418d96bb393ba2afb20ff90df23fb7708264e2f3ab9135e3bd69955851de4b1f9fe8a0973396719b7912ba9ee8aa7d0b5e24bcf6'

test('RFC 9497 domain separation tags carry the OPRF mode and suite', () => {
  const context = 'OPRFV1-\x00-ristretto255-SHA512'
  assert.equal(new TextDecoder().decode(OPRF_DSTS.hashToGroup), `HashToGroup-${context}`)
  assert.equal(new TextDecoder().decode(OPRF_DSTS.hashToScalar), `HashToScalar-${context}`)
  assert.equal(new TextDecoder().decode(OPRF_DSTS.deriveKeyPair), `DeriveKeyPair${context}`)
})

test('RFC 9497 ristretto255-SHA512 OPRF test vector 1', () => {
  const keys = deriveKeyPair(SEED, KEY_INFO)
  assert.equal(toHex(keys.secretKey), SK_SM)

  const blindedElement = blind(INPUT, BLIND)
  assert.equal(toHex(blindedElement.toBytes()), BLINDED)

  const evaluatedElement = blindEvaluate(keys.secretKey, blindedElement)
  assert.equal(toHex(evaluatedElement.toBytes()), EVALUATED)

  assert.equal(toHex(finalize(INPUT, BLIND, evaluatedElement)), OUTPUT)
})
