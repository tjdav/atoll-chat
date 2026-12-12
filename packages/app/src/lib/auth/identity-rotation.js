/**
 * Canonical password-rotation payload (docs/identity-rotation.md).
 *
 * Must match the server byte for byte:
 *   "atoll-identity-rotation-v1" || u32(len) || user_id
 *   || u32(len) || new_identity_pubkey(32) || u32(len) || sha256(upload)
 *   || u32(len) || rotation_id
 */

const encoder = new TextEncoder()
const TAG = encoder.encode('atoll-identity-rotation-v1')

export function rotationPayload({ userId, newIdentityPublicKey, uploadHash, rotationId }) {
  const fields = [
    encoder.encode(String(userId ?? '')),
    new Uint8Array(newIdentityPublicKey),
    new Uint8Array(uploadHash),
    encoder.encode(String(rotationId ?? ''))
  ]

  const total = TAG.length + fields.reduce((sum, field) => sum + 4 + field.length, 0)
  const out = new Uint8Array(total)
  out.set(TAG)
  const view = new DataView(out.buffer)
  let offset = TAG.length
  for (const field of fields) {
    view.setUint32(offset, field.length, false)
    offset += 4
    out.set(field, offset)
    offset += field.length
  }
  return out
}
