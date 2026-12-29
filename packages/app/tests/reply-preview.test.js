import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createReplyPreviewParts,
  isVisualAttachment,
  replyPreviewModel,
  replyTargetFromMessage,
  selectReplyAttachment
} from '../src/lib/chat/reply-preview.js'
import en from '../src/locales/en.js'

const i18n = {
  t(key, params = {}) {
    const template = en[key] ?? key
    return String(template).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
  }
}

const attachment = (overrides = {}) => ({
  id: 'att-1',
  name: 'photo.png',
  mimeType: 'image/png',
  size: 1200,
  ...overrides
})

test('reply attachment selection prefers the first visual attachment', () => {
  const doc = attachment({ id: 'doc', name: 'notes.txt', mimeType: 'text/plain' })
  const image = attachment({ id: 'img', name: 'photo.png', mimeType: 'image/png' })
  const video = attachment({ id: 'vid', name: 'clip.mp4', mimeType: 'video/mp4' })
  assert.equal(isVisualAttachment(doc), false)
  assert.equal(isVisualAttachment(image), true)
  assert.equal(isVisualAttachment(video), true)
  assert.equal(selectReplyAttachment([doc, image, video]).id, 'img')
  assert.equal(selectReplyAttachment([doc]).id, 'doc')
  assert.equal(selectReplyAttachment([]), null)
})

test('reply preview model identifies every replyable content type', () => {
  const text = replyPreviewModel({ plaintext: 'hello there' }, { i18n })
  assert.deepEqual([text.kind, text.token, text.label], ['text', 'Aa', 'hello there'])

  const photo = replyPreviewModel({ plaintext: 'Sunset', attachment: attachment() }, { i18n })
  assert.deepEqual([photo.kind, photo.label, photo.thumbnail], ['image', 'Sunset', true])
  const uncaptionedPhoto = replyPreviewModel({ plaintext: '', attachment: attachment() }, { i18n })
  assert.equal(uncaptionedPhoto.label, 'Photo')

  const video = replyPreviewModel({
    plaintext: '',
    attachment: attachment({ name: 'clip.mp4', mimeType: 'video/mp4', duration: 4 })
  }, { i18n })
  assert.deepEqual([video.kind, video.label, video.video, video.duration], ['video', 'Video', true, 4])

  const document = replyPreviewModel({
    plaintext: '',
    attachment: attachment({ name: 'report.pdf', mimeType: 'application/pdf' })
  }, { i18n })
  assert.deepEqual([document.kind, document.label, document.icon, document.tone], ['document', 'report.pdf', 'document-text', 'document'])

  const audio = replyPreviewModel({
    plaintext: '',
    attachment: attachment({ name: 'song.mp3', mimeType: 'audio/mpeg' })
  }, { i18n })
  assert.deepEqual([audio.kind, audio.label, audio.icon], ['audio', 'song.mp3', 'music-note'])

  const voice = replyPreviewModel({
    plaintext: '',
    voice: { durationMs: 2300 },
    attachment: attachment({ name: 'voice.webm', mimeType: 'audio/webm' }),
    transcript: { text: 'Hello from the voice note' }
  }, { i18n })
  assert.deepEqual([voice.kind, voice.label, voice.detail, voice.icon], [
    'voice',
    'Voice message · 0:02',
    'Hello from the voice note',
    'microphone'
  ])

  const sticker = replyPreviewModel({
    plaintext: '',
    sticker: { pack_id: 'default', sticker_id: 'thumbs-up' }
  }, { i18n })
  assert.deepEqual([sticker.kind, sticker.label, sticker.sticker.sticker_id], ['sticker', 'Sticker', 'thumbs-up'])

  const link = replyPreviewModel({
    plaintext: 'https://example.com/story',
    linkPreview: { title: 'Example Story', url: 'https://example.com/story' }
  }, { i18n })
  assert.deepEqual([link.kind, link.label, link.detail, link.icon], [
    'link',
    'Example Story',
    'https://example.com/story',
    'link'
  ])

  const deleted = replyPreviewModel({ deleted: true }, { i18n })
  assert.equal(deleted.kind, 'deleted')
  assert.equal(deleted.label, 'Original message deleted')
  const expired = replyPreviewModel({ expired: true }, { i18n })
  assert.equal(expired.kind, 'expired')
  assert.equal(expired.label, '[message expired]')
})

class FakeElement {
  constructor (tagName) {
    this.tagName = String(tagName).toUpperCase()
    this.children = []
    this.dataset = {}
    this.attributes = {}
    this.className = ''
    this.textContent = ''
    this.title = ''
    this.src = ''
    this.alt = ''
    this.hidden = false
  }

  setAttribute (name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute (name) {
    return this.attributes[name] ?? null
  }

  appendChild (child) {
    this.children.push(child)
    return child
  }

  replaceChildren (...children) {
    this.children = [...children]
  }
}

async function withFakeDom (fn) {
  const previousDocument = globalThis.document
  const previousCreate = URL.createObjectURL
  const previousRevoke = URL.revokeObjectURL
  const created = []
  const revoked = []
  URL.createObjectURL = (blob) => {
    const url = `blob:fake-${created.length + 1}`
    created.push({ blob, url })
    return url
  }
  URL.revokeObjectURL = (url) => { revoked.push(url) }
  globalThis.document = { createElement: (tag) => new FakeElement(tag) }
  try {
    return await fn({ created, revoked })
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    URL.createObjectURL = previousCreate
    URL.revokeObjectURL = previousRevoke
  }
}

test('reply thumbnails fetch only the thumbnail range and revoke object URLs on abort', async () => {
  await withFakeDom(async ({ created, revoked }) => {
    let resolveThumbnail
    let thumbnailCalls = 0
    let fullCalls = 0
    let cachedFullLookups = 0
    const meta = attachment({
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      duration: 5,
      thumbnailFileId: 'thumb-file',
      thumbnailKey: 'thumb-key'
    })
    const chat = {
      attachmentThumbnailPreviewUrl: () => null,
      attachmentPreviewUrl: () => { cachedFullLookups += 1; return 'blob:full-cached' },
      loadAttachmentPreview: async () => { fullCalls += 1; return 'blob:full' },
      downloadAttachment: async () => { fullCalls += 1; return new Blob() },
      downloadAttachmentThumbnail: () => {
        thumbnailCalls += 1
        return new Promise((resolve) => { resolveThumbnail = resolve })
      }
    }
    const controller = new AbortController()
    const preview = createReplyPreviewParts({
      replyTo: { plaintext: '', attachment: meta },
      chat,
      signal: controller.signal
    })
    assert.equal(preview.model.kind, 'video')
    assert.equal(thumbnailCalls, 1)
    assert.equal(fullCalls, 0)
    assert.equal(cachedFullLookups, 0)
    // Placeholder icon and video duration badge while the thumbnail loads.
    assert.equal(preview.tile.children[0].tagName, 'UI-ICON')
    assert.equal(preview.tile.children[0].getAttribute('name'), 'clapperboard-play')
    const badge = preview.tile.children.find((child) => child.className === 'chat-reply-tile__badge')
    assert.ok(badge)
    assert.equal(badge.children[1].textContent, '0:05')

    resolveThumbnail(new Blob(['thumb'], { type: 'image/webp' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const image = preview.tile.children[0]
    assert.equal(image.tagName, 'IMG')
    assert.equal(image.src, created[0].url)
    assert.equal(fullCalls, 0)

    controller.abort()
    assert.deepEqual(revoked, [created[0].url])
  })
})

test('reply media without a thumbnail stays a placeholder without downloading the full file', async () => {
  await withFakeDom(async () => {
    let fullCalls = 0
    let cachedFullLookups = 0
    const chat = {
      attachmentThumbnailPreviewUrl: () => null,
      attachmentPreviewUrl: () => { cachedFullLookups += 1; return 'blob:full-cached' },
      loadAttachmentPreview: async () => { fullCalls += 1; return 'blob:full' },
      downloadAttachment: async () => { fullCalls += 1; return new Blob() },
      downloadAttachmentThumbnail: async () => { fullCalls += 1; return null }
    }
    const preview = createReplyPreviewParts({
      replyTo: { plaintext: '', attachment: attachment() },
      chat,
      signal: new AbortController().signal
    })
    assert.equal(preview.model.kind, 'image')
    assert.equal(preview.tile.children.length, 1)
    assert.equal(preview.tile.children[0].tagName, 'UI-ICON')
    assert.equal(preview.tile.children[0].getAttribute('name'), 'gallery')
    assert.equal(fullCalls, 0)
    assert.equal(cachedFullLookups, 0)
  })
})

test('reply parts keep the document full name in the title and render voice transcript detail', async () => {
  await withFakeDom(async () => {
    const documentPreview = createReplyPreviewParts({
      replyTo: {
        plaintext: '',
        attachment: attachment({ name: 'quarterly-report.pdf', mimeType: 'application/pdf' })
      },
      i18n
    })
    assert.equal(documentPreview.tile.dataset.kind, 'document')
    assert.equal(documentPreview.tile.children[0].getAttribute('name'), 'document-text')
    assert.equal(documentPreview.label.textContent, 'quarterly-report.pdf')
    assert.equal(documentPreview.label.title, 'quarterly-report.pdf')
    assert.equal(documentPreview.detail, null)

    const voicePreview = createReplyPreviewParts({
      replyTo: {
        plaintext: '',
        voice: { durationMs: 4200 },
        transcript: { text: 'A local transcript excerpt' }
      },
      i18n
    })
    assert.equal(voicePreview.tile.dataset.kind, 'voice')
    assert.equal(voicePreview.tile.children[0].getAttribute('name'), 'microphone')
    assert.equal(voicePreview.label.textContent, 'Voice message · 0:04')
    assert.equal(voicePreview.detail.textContent, 'A local transcript excerpt')

    const expiredPreview = createReplyPreviewParts({
      replyTo: {
        plaintext: 'hidden',
        attachment: attachment(),
        sticker: { pack_id: 'default', sticker_id: 'wave' },
        expired: true
      },
      i18n
    })
    assert.equal(expiredPreview.tile, null)
    assert.equal(expiredPreview.detail, null)
    assert.equal(expiredPreview.label.textContent, '[message expired]')
  })
})

test('reply target carries preview metadata but keeps the message id anchor', () => {
  const image = attachment({ id: 'img-1', mimeType: 'image/png' })
  const doc = attachment({ id: 'doc-1', mimeType: 'application/pdf' })
  const target = replyTargetFromMessage({
    id: 'm-1',
    sender: 'u-2',
    plaintext: 'Look',
    attachments: [doc, image],
    voice: null,
    sticker: null,
    linkPreview: null
  }, 'Grandalf')
  assert.equal(target.id, 'm-1')
  assert.equal(target.sender, 'Grandalf')
  assert.equal(target.attachment.id, 'img-1')
  assert.equal(target.plaintext, 'Look')
  assert.equal('voice' in target, false)
})
