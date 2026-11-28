import { ristretto255, ristretto255_hasher, ristretto255_oprf } from '@noble/curves/ed25519.js'
import { invert } from '@noble/curves/abstract/modular.js'
import { sha512 } from '@noble/hashes/sha2.js'

const SUITE = 'ristretto255-SHA512'
const encoder = new TextEncoder()

const concat = (...parts) => {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

// CreateContextString(modeOPRF = 0x00, identifier) from RFC 9497 §3.1
const CONTEXT = concat(encoder.encode('OPRFV1-'), new Uint8Array([0x00]), encoder.encode(`-${SUITE}`))

export const OPRF_DSTS = Object.freeze({
  hashToGroup: concat(encoder.encode('HashToGroup-'), CONTEXT),
  hashToScalar: concat(encoder.encode('HashToScalar-'), CONTEXT),
  deriveKeyPair: concat(encoder.encode('DeriveKeyPair'), CONTEXT)
})

const ORDER = BigInt('0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed')

const bytesToScalar = (bytes) => {
  let value = 0n
  for (let index = bytes.length - 1; index >= 0; index -= 1) {
    value = (value << 8n) | BigInt(bytes[index])
  }
  return value
}

const scalarToBytes = (value) => {
  const output = new Uint8Array(32)
  let remaining = value
  for (let index = 0; index < 32; index += 1) {
    output[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return output
}

export function hashToGroup(input) {
  return ristretto255_hasher.hashToCurve(input, { DST: OPRF_DSTS.hashToGroup })
}

export function blind(input, blindBytes) {
  const scalar = bytesToScalar(blindBytes)
  return hashToGroup(input).multiply(scalar)
}

export function blindEvaluate(secretKey, blindedElement) {
  return blindedElement.multiply(bytesToScalar(secretKey))
}

export function finalize(input, blindBytes, evaluatedElement) {
  const inverse = invert(bytesToScalar(blindBytes), ORDER)
  const unblinded = evaluatedElement.multiply(inverse).toBytes()
  const hashInput = concat(
    new Uint8Array([input.length >> 8, input.length & 0xff]), input,
    new Uint8Array([unblinded.length >> 8, unblinded.length & 0xff]), unblinded,
    encoder.encode('Finalize')
  )
  return sha512(hashInput)
}

export function deriveKeyPair(seed, keyInfo) {
  return ristretto255_oprf.oprf.deriveKeyPair(seed, keyInfo)
}

export { scalarToBytes }
