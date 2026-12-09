/**
 * Presentation helpers for attachment rows (client spec §10.5, §11.6).
 */

const EXTENSION_TONES = Object.freeze({
  document: Object.freeze({
    tone: 'document',
    icon: 'document-text',
    mime: Object.freeze(['application/pdf', 'application/msword', 'application/rtf']),
    extensions: Object.freeze(['pdf', 'doc', 'docx', 'odt', 'rtf', 'pages'])
  }),
  sheet: Object.freeze({
    tone: 'sheet',
    icon: 'document-text',
    mime: Object.freeze([
      'text/csv',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]),
    extensions: Object.freeze(['xls', 'xlsx', 'csv', 'ods', 'numbers'])
  }),
  presentation: Object.freeze({
    tone: 'presentation',
    icon: 'clapperboard-play',
    mime: Object.freeze([
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ]),
    extensions: Object.freeze(['ppt', 'pptx', 'odp', 'key'])
  }),
  code: Object.freeze({
    tone: 'code',
    icon: 'document-text',
    mime: Object.freeze(['text/plain', 'application/json', 'text/markdown', 'text/javascript', 'text/html', 'text/css']),
    extensions: Object.freeze(['txt', 'md', 'json', 'js', 'ts', 'py', 'rs', 'go', 'html', 'css', 'log'])
  }),
  archive: Object.freeze({
    tone: 'archive',
    icon: 'paperclip',
    mime: Object.freeze(['application/zip', 'application/gzip', 'application/x-tar', 'application/x-7z-compressed']),
    extensions: Object.freeze(['zip', 'rar', '7z', 'gz', 'tar', 'bz2'])
  }),
  design: Object.freeze({
    tone: 'design',
    icon: 'palette',
    mime: Object.freeze(['application/postscript']),
    extensions: Object.freeze(['fig', 'sketch', 'xd', 'psd', 'ai'])
  }),
  audio: Object.freeze({
    tone: 'audio',
    icon: 'music-note',
    mime: Object.freeze(['audio/']),
    extensions: Object.freeze(['mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac', 'aac', 'wma'])
  })
})

const MIME_ICONS = Object.freeze({
  image: Object.freeze({ tone: 'image', icon: 'gallery' }),
  video: Object.freeze({ tone: 'video', icon: 'chat-round-video' }),
  audio: Object.freeze({ tone: 'audio', icon: 'music-note' })
})

const GENERIC = Object.freeze({ tone: 'generic', icon: 'paperclip' })

/** Coarse attachment kind used to pick a renderer. */
export function attachmentKind(mimeType) {
  const type = String(mimeType ?? '').toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  return 'document'
}

/** Icon + colour tone for a non-media document, MIME first then extension. */
export function documentCategory(fileName = '', mimeType = '') {
  const mime = String(mimeType ?? '').toLowerCase()
  const extension = String(fileName ?? '').split('.').pop()?.toLowerCase() ?? ''

  for (const entry of Object.values(EXTENSION_TONES)) {
    const hit = entry.mime.some((candidate) => candidate.endsWith('/') ? mime.startsWith(candidate) : mime === candidate)
    if (hit) return { tone: entry.tone, icon: entry.icon }
  }
  for (const entry of Object.values(EXTENSION_TONES)) {
    if (entry.extensions.includes(extension)) return { tone: entry.tone, icon: entry.icon }
  }
  return GENERIC
}

/** Icon + colour tone for any attachment. */
export function attachmentDisplay(fileName, mimeType) {
  const kind = attachmentKind(mimeType)
  if (MIME_ICONS[kind]) return MIME_ICONS[kind]
  return documentCategory(fileName, mimeType)
}

/** Filesystem-safe, truncated display name. */
export function sanitizeFilename(name) {
  const safe = String(name ?? '')
    .replace(/[/\\?%*:|"<>]/g, '-')
    .slice(0, 100)
  return safe || 'Attachment'
}

/** Compact byte size, e.g. 1.4 MB. */
export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  const scaled = value / 1024 ** exponent
  const rounded = exponent === 0 || scaled >= 10 ? Math.round(scaled) : Math.round(scaled * 10) / 10
  return `${rounded} ${units[exponent]}`
}

/** m:ss duration label. */
export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const minutes = Math.floor(total / 60)
  return `${minutes}:${String(total % 60).padStart(2, '0')}`
}
