const base64ToBytes = (base64) => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

const bytesToBase64 = (bytes) => {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/** Serializes a small Blob into a data URL suitable for SQLite TEXT storage. */
export async function blobToDataUrl(blob) {
  const mimeType = blob?.type || 'application/octet-stream'
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`
}

/** Deserializes a data URL produced by {@link blobToDataUrl} back into a Blob. */
export function dataUrlToBlob(dataUrl) {
  const text = String(dataUrl ?? '')
  if (!text.startsWith('data:')) return null
  const separator = text.indexOf(',')
  if (separator < 0) return null
  const header = text.slice(5, separator)
  const payload = text.slice(separator + 1)
  const isBase64 = header.endsWith(';base64')
  const mimeType = (isBase64 ? header.slice(0, -7) : header) || 'application/octet-stream'
  try {
    if (isBase64) return new Blob([base64ToBytes(payload)], { type: mimeType })
    return new Blob([decodeURIComponent(payload)], { type: mimeType })
  } catch {
    return null
  }
}
