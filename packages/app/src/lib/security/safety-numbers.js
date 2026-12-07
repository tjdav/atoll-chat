/**
 * Safety numbers (V2-129).
 *
 * Both parties' MLS identity public keys are combined in sorted order and
 * hashed iteratively (Signal's pattern, 5200 rounds), then rendered as 60
 * digits in 12 groups of 5. The result is order-independent and changes
 * whenever either identity key changes.
 */

const ITERATIONS = 5200

const toBytes = (value) => (value instanceof Uint8Array ? value : new Uint8Array(value))

/** Lexicographic comparison, shorter array first when it is a prefix. */
export const compareBytes = (a, b) => {
  const length = Math.min(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

const uint32BigEndian = (value) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value, false)
  return out
}

const concat = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

/**
 * @param {Uint8Array} keyA
 * @param {Uint8Array} keyB
 * @param {{ iterations?: number }} [options]
 * @returns {Promise<string>} 12 groups of 5 digits
 */
export async function computeSafetyNumber(keyA, keyB, options = {}) {
  const a = toBytes(keyA)
  const b = toBytes(keyB)
  const [first, second] = compareBytes(a, b) < 0 ? [a, b] : [b, a]
  const input = concat(uint32BigEndian(first.length), first, uint32BigEndian(second.length), second)

  const iterations = options.iterations ?? ITERATIONS
  let hash = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  for (let i = 0; i < iterations; i += 1) {
    hash = new Uint8Array(await crypto.subtle.digest('SHA-256', concat(hash, input)))
  }

  const groups = []
  for (let i = 0; i < 24 && groups.length < 12; i += 2) {
    const value = (hash[i] * 256 + hash[i + 1]) % 100000
    groups.push(String(value).padStart(5, '0'))
  }
  return groups.join(' ')
}

/** Digits only, for QR codes and copying. */
export const digitsOnly = (safetyNumber) => String(safetyNumber ?? '').replace(/\s+/g, '')
