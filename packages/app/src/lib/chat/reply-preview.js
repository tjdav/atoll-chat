import {
  attachmentDisplay,
  attachmentKind,
  formatDuration as defaultFormatDuration,
  sanitizeFilename
} from '../media/attachment-display.js'

const clean = (value) => String(value ?? '').trim()

export function isVisualAttachment (attachment) {
  const kind = attachmentKind(attachment?.mimeType)
  return kind === 'image' || kind === 'video'
}

/**
 * Reply previews prefer the first visual attachment; otherwise the first
 * attachment of any kind. Returns null for messages without attachments.
 */
export function selectReplyAttachment (attachments = []) {
  const list = (Array.isArray(attachments) ? attachments : [])
    .filter((attachment) => attachment && typeof attachment === 'object')
  if (list.length === 0) return null
  return list.find(isVisualAttachment) ?? list[0]
}

/**
 * Builds a transport-free composer reply target from a displayed message.
 * Keeps the preview metadata needed by the composer and reply quote; the
 * wire format still carries only the replied-to message id.
 */
export function replyTargetFromMessage (msg, sender = null) {
  if (!msg?.id) return null
  const attachments = Array.isArray(msg.attachments) && msg.attachments.length > 0
    ? msg.attachments
    : (msg.attachment ? [msg.attachment] : [])
  const attachment = selectReplyAttachment(attachments)
  return {
    id: msg.id,
    sender: sender ?? msg.sender ?? 'Member',
    plaintext: msg.plaintext ?? '',
    ...(attachment ? { attachment } : {}),
    ...(msg.voice ? { voice: msg.voice } : {}),
    ...(msg.sticker ? { sticker: msg.sticker } : {}),
    ...(msg.linkPreview ? { linkPreview: msg.linkPreview } : {}),
    ...(msg.transcript ? { transcript: msg.transcript } : {})
  }
}

/**
 * Resolves the content-aware preview model for a reply target.
 * Precedence: expired/deleted → sticker → voice → attachment → link → text.
 */
export function replyPreviewModel (replyTo, {
  i18n = null,
  formatDuration = defaultFormatDuration
} = {}) {
  const t = (key, params) => i18n?.t?.(key, params) ?? key
  const base = {
    kind: 'text',
    label: '',
    detail: '',
    icon: null,
    tone: '',
    token: null,
    thumbnail: false,
    attachment: null,
    video: false,
    duration: 0,
    sticker: null,
    fullLabel: ''
  }
  if (!replyTo) return base
  if (replyTo.expired) {
    return {
      ...base,
      kind: 'expired',
      label: t('disappearing.expired')
    }
  }
  if (replyTo.deleted) {
    return {
      ...base,
      kind: 'deleted',
      label: t('chat.replyOriginalDeleted')
    }
  }
  const plaintext = clean(replyTo.plaintext)
  const sticker = replyTo.sticker?.pack_id && replyTo.sticker?.sticker_id ? replyTo.sticker : null
  if (sticker) {
    return {
      ...base,
      kind: 'sticker',
      label: t('chat.replySticker'),
      thumbnail: true,
      sticker
    }
  }
  const voice = replyTo.voice && typeof replyTo.voice === 'object' ? replyTo.voice : null
  if (voice) {
    const seconds = Math.max(0, Math.round(Number(voice.durationMs) / 1000) || 0)
    const durationText = seconds > 0 ? ` · ${formatDuration(seconds)}` : ''
    const transcript = clean(replyTo.transcript?.text)
    return {
      ...base,
      kind: 'voice',
      label: `${t('chat.replyVoiceMessage')}${durationText}`,
      detail: transcript || plaintext,
      icon: 'microphone',
      attachment: replyTo.attachment ?? null,
      duration: seconds
    }
  }
  const attachment = replyTo.attachment && typeof replyTo.attachment === 'object'
    ? replyTo.attachment
    : null
  if (attachment) {
    const kind = attachmentKind(attachment.mimeType)
    const rawName = clean(attachment.name)
    const fileName = rawName ? sanitizeFilename(rawName) : ''
    if (kind === 'image') {
      return {
        ...base,
        kind: 'image',
        label: plaintext || t('chat.replyPhoto'),
        thumbnail: true,
        attachment
      }
    }
    if (kind === 'video') {
      return {
        ...base,
        kind: 'video',
        label: plaintext || t('chat.replyVideo'),
        icon: 'clapperboard-play',
        thumbnail: true,
        attachment,
        video: true,
        duration: Math.max(0, Number(attachment.duration) || 0)
      }
    }
    if (kind === 'audio') {
      const label = fileName || t('chat.replyFile')
      return {
        ...base,
        kind: 'audio',
        label,
        fullLabel: rawName || label,
        icon: 'music-note',
        attachment
      }
    }
    const display = attachmentDisplay(attachment.name, attachment.mimeType)
    const label = fileName || t('chat.replyFile')
    return {
      ...base,
      kind: 'document',
      label,
      fullLabel: rawName || label,
      icon: display.icon,
      tone: display.tone,
      attachment
    }
  }
  const link = replyTo.linkPreview && typeof replyTo.linkPreview === 'object'
    ? replyTo.linkPreview
    : null
  if (link && (clean(link.title) || clean(link.url))) {
    const title = clean(link.title)
    const url = clean(link.url)
    const label = title || url || t('linkPreview.noTitle')
    let detail = plaintext && plaintext !== label ? plaintext : (url && url !== label ? url : '')
    if (detail === label) detail = ''
    return {
      ...base,
      kind: 'link',
      label,
      detail,
      icon: 'link'
    }
  }
  return {
    ...base,
    kind: 'text',
    label: plaintext || t('chat.replyEmptyMessage'),
    token: 'Aa'
  }
}

const createIcon = (name, { tone = '', size = 'sm' } = {}) => {
  const icon = document.createElement('ui-icon')
  icon.className = 'chat-reply-tile__icon'
  icon.setAttribute('name', name)
  icon.setAttribute('size', size)
  if (tone) icon.setAttribute('data-tone', tone)
  icon.setAttribute('aria-hidden', 'true')
  return icon
}

const createImage = (src, className = 'chat-reply-tile__img') => {
  const img = document.createElement('img')
  img.className = className
  img.src = src
  img.alt = ''
  img.loading = 'lazy'
  img.decoding = 'async'
  return img
}

const createTile = (model, { chat, signal, stickerEntry = null, formatDuration }) => {
  if (model.kind === 'expired' || model.kind === 'deleted') return null
  const tile = document.createElement('span')
  tile.className = 'chat-reply-tile'
  tile.dataset.kind = model.kind
  tile.setAttribute('aria-hidden', 'true')

  if (model.kind === 'sticker') {
    if (stickerEntry?.file) {
      tile.appendChild(createImage(stickerEntry.file))
    } else {
      tile.appendChild(createIcon('emoji-funny-circle'))
    }
    return tile
  }

  if (model.token) {
    const token = document.createElement('span')
    token.className = 'chat-reply-tile__token'
    token.textContent = model.token
    tile.appendChild(token)
    return tile
  }

  const badge = () => {
    if (!model.video) return null
    const element = document.createElement('span')
    element.className = 'chat-reply-tile__badge'
    element.appendChild(createIcon('clapperboard-play', { size: 'xs' }))
    if (model.duration > 0) {
      const duration = document.createElement('span')
      duration.textContent = formatDuration(model.duration)
      element.appendChild(duration)
    }
    return element
  }

  const paint = (content) => {
    tile.replaceChildren()
    if (content) tile.appendChild(content)
    const videoBadge = badge()
    if (videoBadge) tile.appendChild(videoBadge)
  }

  if (!model.thumbnail || !model.attachment) {
    paint(createIcon(model.icon || 'paperclip', { tone: model.tone }))
    return tile
  }

  const attachment = model.attachment
  const thumbnailSrc = chat?.attachmentThumbnailPreviewUrl?.(attachment) ?? ''
  if (thumbnailSrc) {
    paint(createImage(thumbnailSrc))
    return tile
  }
  paint(createIcon(model.icon || (model.video ? 'clapperboard-play' : 'gallery')))

  const hasThumbnail = Boolean(attachment.thumbnailFileId || attachment.thumbnailKey || attachment.thumbnailData)
  if (hasThumbnail && typeof chat?.downloadAttachmentThumbnail === 'function') {
    void Promise.resolve(chat.downloadAttachmentThumbnail(attachment)).then((blob) => {
      if (!blob || signal?.aborted) return
      const url = URL.createObjectURL(blob)
      if (signal?.aborted) {
        URL.revokeObjectURL(url)
        return
      }
      signal?.addEventListener?.('abort', () => URL.revokeObjectURL(url), { once: true })
      paint(createImage(url))
    }).catch(() => {})
  }
  return tile
}

/**
 * Builds the DOM pieces for a reply preview. Callers compose the label with
 * the replying-to prefix and keep the outer quote/strip clickable.
 */
export function createReplyPreviewParts ({
  replyTo,
  chat,
  i18n,
  signal,
  stickerEntry = null,
  formatDuration = defaultFormatDuration
} = {}) {
  const model = replyPreviewModel(replyTo, { i18n, formatDuration })
  const tile = createTile(model, { chat, signal, stickerEntry, formatDuration })
  const label = document.createElement('span')
  label.className = 'chat-reply-label'
  label.textContent = model.label
  if (model.kind === 'document' || model.kind === 'audio') label.title = model.fullLabel || model.label
  const detail = model.detail
    ? Object.assign(document.createElement('span'), {
        className: 'chat-reply-detail',
        textContent: model.detail,
        title: model.detail
      })
    : null
  return { model, tile, label, detail }
}
