/**
 * Default room avatar (V2-47a): a small SVG composite of up to four member
 * initials. It is generated locally and never uploaded, so it costs nothing
 * on the wire and reveals no member data to the server.
 */

const PALETTE = Object.freeze([
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#ea580c',
  '#0d9488',
  '#4f46e5'
])

/** First letters of a name's words (max two), uppercased. */
export function initialsOf(name) {
  const clean = String(name ?? '').trim().replace(/^@/, '')
  if (!clean) return '?'
  const words = clean.split(/[\s._-]+/).filter(Boolean)
  if (words.length === 0) return clean.slice(0, 2).toUpperCase()
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words[1][0]}`.toUpperCase()
}

/** Stable color per identity so the same member keeps their tile color. */
export function colorFor(seed) {
  const value = String(seed ?? '')
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0
  }
  return PALETTE[hash % PALETTE.length]
}

/**
 * Removes the current user from the members used to compose a default room
 * avatar. The caller's own avatar/initials are redundant there; one-to-one
 * rooms already resolve to the peer only.
 *
 * @param {Array<{ userId?: string, id?: string, key?: string }>} members
 * @param {string | null | undefined} selfId
 */
export function excludeRoomAvatarSelf(members = [], selfId = null) {
  const list = (members ?? []).filter(Boolean)
  if (!selfId) return list
  return list.filter((member) => (member.userId ?? member.id ?? member.key) !== selfId)
}

const escapeXml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

/**
 * Builds the composite as an SVG data URL.
 *
 * @param {{ id?: string, name?: string }[]} members up to four are drawn
 * @param {{ size?: number }} [options]
 * @returns {string} `data:image/svg+xml;base64,...` (empty string without members)
 */
export function compositeAvatarDataUrl(members = [], { size = 96 } = {}) {
  const list = (members ?? []).filter(Boolean).slice(0, 4)
  if (list.length === 0) return ''

  const tiles = list.length === 1
    ? [{ x: 0, y: 0, width: size, height: size }]
    : list.length === 2
      ? [
          { x: 0, y: 0, width: size / 2, height: size },
          { x: size / 2, y: 0, width: size / 2, height: size }
        ]
      : [
          { x: 0, y: 0, width: size / 2, height: size / 2 },
          { x: size / 2, y: 0, width: size / 2, height: size / 2 },
          { x: 0, y: size / 2, width: size / 2, height: size / 2 },
          { x: size / 2, y: size / 2, width: size / 2, height: size / 2 }
        ]

  const parts = list.map((member, index) => {
    const tile = tiles[index]
    const fill = colorFor(member.id ?? member.name ?? index)
    const fontSize = Math.round(tile.height * 0.34)
    const cx = tile.x + tile.width / 2
    const cy = tile.y + tile.height / 2
    return `<rect x="${tile.x}" y="${tile.y}" width="${tile.width}" height="${tile.height}" fill="${fill}"/>` +
      `<text x="${cx}" y="${cy}" fill="#ffffff" font-family="system-ui, sans-serif" font-size="${fontSize}" font-weight="600" text-anchor="middle" dominant-baseline="central">${escapeXml(initialsOf(member.name))}</text>`
  })

  const radius = Math.round(size / 2)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<defs><clipPath id="rounded"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}"/></clipPath></defs>` +
    `<g clip-path="url(#rounded)">${parts.join('')}</g></svg>`

  // UTF-8 first: btoa only accepts Latin-1 and display names are arbitrary.
  const bytes = new TextEncoder().encode(svg)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const base64 = globalThis.btoa ? globalThis.btoa(binary) : Buffer.from(svg, 'utf8').toString('base64')
  return `data:image/svg+xml;base64,${base64}`
}

const tileLayouts = (count, size) => count === 1
  ? [{ x: 0, y: 0, width: size, height: size }]
  : count === 2
    ? [
        { x: 0, y: 0, width: size / 2, height: size },
        { x: size / 2, y: 0, width: size / 2, height: size }
      ]
    : [
        { x: 0, y: 0, width: size / 2, height: size / 2 },
        { x: size / 2, y: 0, width: size / 2, height: size / 2 },
        { x: 0, y: size / 2, width: size / 2, height: size / 2 },
        { x: size / 2, y: size / 2, width: size / 2, height: size / 2 }
      ]

const loadAvatarImage = (src) => new Promise((resolve) => {
  if (!src || typeof globalThis.Image !== 'function') {
    resolve(null)
    return
  }
  const image = new globalThis.Image()
  image.onload = () => resolve(image)
  image.onerror = () => resolve(null)
  image.src = src
})

const canvasToDataUrl = async (canvas) => {
  const { canvasToBlob } = await import('../media/transcode/image.js')
  const blob = await canvasToBlob(canvas, 'image/png')
  if (!blob) return ''
  if (typeof globalThis.FileReader === 'function') {
    return await new Promise((resolve) => {
      const reader = new globalThis.FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.onerror = () => resolve('')
      reader.readAsDataURL(blob)
    })
  }
  return typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(blob) : ''
}

/**
 * Composite default group avatar using member avatar images when available,
 * falling back to colored initials for members without an image.
 *
 * @param {{ id?: string, name?: string, avatarSrc?: string }[]} members
 * @param {{ size?: number }} [options]
 * @returns {Promise<string>}
 */
export async function compositeAvatarMembersDataUrl(members = [], { size = 96 } = {}) {
  const list = (members ?? []).filter(Boolean).slice(0, 4)
  if (list.length === 0) return ''
  if (!list.some((member) => member.avatarSrc)) return compositeAvatarDataUrl(list, { size })
  const { createCanvas } = await import('../media/transcode/image.js')
  const canvas = createCanvas(size, size)
  const context = canvas?.getContext?.('2d')
  if (!context) return compositeAvatarDataUrl(list, { size })
  const tiles = tileLayouts(list.length, size)
  context.save()
  context.beginPath()
  context.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
  context.clip()
  for (const [index, member] of list.entries()) {
    const tile = tiles[index]
    context.fillStyle = colorFor(member.id ?? member.name ?? index)
    context.fillRect(tile.x, tile.y, tile.width, tile.height)
    const image = await loadAvatarImage(member.avatarSrc)
    if (image && image.width > 0 && image.height > 0) {
      const scale = Math.max(tile.width / image.width, tile.height / image.height)
      const width = image.width * scale
      const height = image.height * scale
      context.drawImage(
        image,
        tile.x + (tile.width - width) / 2,
        tile.y + (tile.height - height) / 2,
        width,
        height
      )
    } else {
      const fontSize = Math.round(tile.height * 0.34)
      context.fillStyle = '#ffffff'
      context.font = `600 ${fontSize}px system-ui, sans-serif`
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(initialsOf(member.name), tile.x + tile.width / 2, tile.y + tile.height / 2)
    }
  }
  context.restore()
  const url = await canvasToDataUrl(canvas).catch(() => '')
  return url || compositeAvatarDataUrl(list, { size })
}

/** Room avatar limits from client spec §13.7. */
export const ROOM_AVATAR_LIMITS = Object.freeze({
  maxBytes: 20 * 1024 * 1024,
  minDimension: 128,
  size: 512,
  quality: 0.8
})

/**
 * Validates a picked avatar source before cropping.
 *
 * @param {{ type?: string, size?: number, width?: number, height?: number }} source
 * @returns {{ ok: boolean, reason: 'type'|'size'|'dimensions'|null }}
 */
export function validateAvatarSource(source = {}) {
  const type = String(source.type ?? '').toLowerCase()
  if (!type.startsWith('image/')) return { ok: false, reason: 'type' }
  if (Number(source.size ?? 0) > ROOM_AVATAR_LIMITS.maxBytes) return { ok: false, reason: 'size' }
  const min = ROOM_AVATAR_LIMITS.minDimension
  if (Number(source.width ?? 0) < min || Number(source.height ?? 0) < min) {
    return { ok: false, reason: 'dimensions' }
  }
  return { ok: true, reason: null }
}

/**
 * Center-crops a bitmap 1:1 and encodes it as PNG. The media pipeline turns
 * this into the final AVIF/WebP avatar attachment.
 *
 * @param {ImageBitmap} bitmap
 * @param {{ size?: number }} [options]
 * @returns {Promise<Blob|null>}
 */
export async function squareAvatarBlob(bitmap, { size = ROOM_AVATAR_LIMITS.size } = {}) {
  const { createCanvas } = await import('../media/transcode/image.js')
  const side = Math.min(bitmap.width, bitmap.height)
  if (!side) return null
  const canvas = createCanvas(size, size)
  const context = canvas?.getContext?.('2d')
  if (!context) return null
  context.drawImage(
    bitmap,
    Math.floor((bitmap.width - side) / 2),
    Math.floor((bitmap.height - side) / 2),
    side,
    side,
    0,
    0,
    size,
    size
  )
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' })
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}

/**
 * Display source for a room's stored avatar: encrypted attachment preview
 * first, then the legacy inline data URL. Returns '' when none exists.
 *
 * @param {object | null | undefined} chat
 * @param {object | null | undefined} metadata
 * @returns {Promise<string>}
 */
export async function resolveStoredRoomAvatar(chat, metadata) {
  if (!metadata) return ''
  if (metadata.avatar_meta) {
    const cached = chat?.attachmentPreviewUrl?.(metadata.avatar_meta)
    if (cached) return cached
    const loaded = await chat?.loadAttachmentPreview?.(metadata.avatar_meta).catch?.(() => null)
    if (loaded) return loaded
  }
  return metadata.avatar ?? ''
}
