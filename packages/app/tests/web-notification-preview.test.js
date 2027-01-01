import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  createPreviewKeyRecord,
  parsePreviewKeyRecord,
  parsePreviewMeta,
  previewAccountRecordId,
  previewKeyRecordId,
  previewMetaRecordId
} from '../src/lib/notifications/web-preview.js'
import { encryptNotificationPreview } from '../src/lib/notifications/preview.js'
import {
  decryptNotificationPreview,
  formatCallPreview,
  formatMessagePreview,
  previewIsFresh
} from '../public/notification-preview-sw.js'

test('browser preview key records decrypt envelopes created for the subscription', async () => {
  const record = await createPreviewKeyRecord()
  const parsed = parsePreviewKeyRecord(JSON.stringify(record))
  assert.equal(parsed.publicKey, record.publicKey)
  assert.equal(parsed.privateJwk.crv, 'P-256')
  const context = {
    kind: 'message',
    subscriptionId: 'sub-web-1',
    targetId: 'preview-1',
    roomId: 'room-1',
    mode: ''
  }
  const envelope = await encryptNotificationPreview(record.publicKey, {
    v: 2,
    kind: 'message',
    previewId: 'preview-1',
    senderName: 'Alice',
    roomName: 'Design',
    direct: false,
    previewKind: 'text',
    text: 'Hello desktop'
  }, context)

  const opened = await decryptNotificationPreview(record.privateJwk, envelope, context)
  assert.equal(opened.senderName, 'Alice')
  assert.equal(opened.text, 'Hello desktop')
  assert.equal(await decryptNotificationPreview(record.privateJwk, envelope, {
    ...context,
    subscriptionId: 'sub-web-2'
  }), null)
  assert.equal(await decryptNotificationPreview(null, envelope, context), null)
})

test('message preview formatting matches Android rules in English and French', () => {
  assert.deepEqual(formatMessagePreview({
    senderName: 'Alice',
    roomName: 'Design',
    direct: false,
    previewKind: 'text',
    text: 'Hello'
  }, 'en'), { title: 'Alice', body: 'Design: Hello', applied: true })
  assert.deepEqual(formatMessagePreview({
    senderName: 'Alice',
    roomName: 'Design',
    direct: true,
    previewKind: 'photo'
  }, 'fr'), { title: 'Alice', body: 'Photo envoyée', applied: true })
  assert.deepEqual(formatMessagePreview({
    senderName: '',
    roomName: 'Design'
  }, 'en'), { title: 'Design', body: 'New message', applied: true })
  assert.deepEqual(formatMessagePreview({}, 'en'), {
    title: 'Atoll Chat',
    body: 'New message',
    applied: false
  })
  assert.deepEqual(formatMessagePreview({
    senderName: 'Alice',
    previewKind: 'voice'
  }, 'fr'), { title: 'Alice', body: 'Message vocal envoyé', applied: true })
})

test('call preview formatting mirrors Android caller, room and mode text', () => {
  assert.deepEqual(formatCallPreview({
    callerName: 'Bob',
    roomName: 'Ops'
  }, { mode: 'video', locale: 'en' }), {
    title: 'Bob',
    body: 'Ops · Incoming video call',
    applied: true
  })
  assert.deepEqual(formatCallPreview({
    callerName: 'Bob',
    roomName: ''
  }, { mode: 'voice', locale: 'fr' }), {
    title: 'Bob',
    body: 'Appel vocal entrant',
    applied: true
  })
  assert.deepEqual(formatCallPreview({}, { mode: 'voice', locale: 'en' }), {
    title: 'Atoll Chat',
    body: 'Incoming voice call',
    applied: false
  })
})

test('preview freshness requires an unexpired ISO timestamp', () => {
  const now = Date.parse('2026-12-31T12:00:00Z')
  assert.equal(previewIsFresh({ expiresAt: '2026-12-31T12:00:01Z' }, now), true)
  assert.equal(previewIsFresh({ expiresAt: '2026-12-31T11:59:59Z' }, now), false)
  assert.equal(previewIsFresh({}, now), false)
  assert.equal(previewIsFresh({ expiresAt: 'not-a-date' }, now), false)
})

test('preview records are scoped by account and subscription', () => {
  assert.notEqual(previewKeyRecordId('sub-1'), previewKeyRecordId('sub-2'))
  assert.notEqual(previewMetaRecordId('sub-1'), previewMetaRecordId('sub-2'))
  assert.notEqual(previewAccountRecordId('user-1'), previewAccountRecordId('user-2'))
  assert.deepEqual(parsePreviewMeta(JSON.stringify({ enabled: false, locale: 'fr' })), {
    enabled: false,
    locale: 'fr'
  })
  assert.equal(parsePreviewMeta(JSON.stringify({ locale: 'fr' })), null)
})

test('service worker decrypts only when the local privacy guard is enabled', () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  assert.match(source, /notification_preview_meta:/)
  assert.match(source, /meta\?\.enabled !== true/)
  assert.match(source, /decryptNotificationPreview/)
  assert.match(source, /previewIsFresh/)
})

test('preview decryption reports only non-sensitive failure categories', async () => {
  const record = await createPreviewKeyRecord()
  const context = {
    kind: 'message',
    subscriptionId: 'sub-web-1',
    targetId: 'preview-1',
    roomId: 'room-1',
    mode: ''
  }
  const reasons = []
  const options = { onDiagnostic: (reason) => reasons.push(reason) }

  assert.equal(await decryptNotificationPreview(null, '{}', context, options), null)
  assert.deepEqual(reasons, ['missing-key'])
  reasons.length = 0

  assert.equal(await decryptNotificationPreview(record.privateJwk, '{', context, options), null)
  assert.deepEqual(reasons, ['malformed-envelope'])
  reasons.length = 0

  const envelope = await encryptNotificationPreview(record.publicKey, {
    v: 2,
    kind: 'message',
    previewId: 'preview-1',
    senderName: 'Alice',
    roomName: 'Design',
    direct: false,
    previewKind: 'text',
    text: 'private message'
  }, context)
  const other = await createPreviewKeyRecord()
  assert.equal(await decryptNotificationPreview(other.privateJwk, envelope, context, options), null)
  assert.deepEqual(reasons, ['decrypt-failed'])

  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
  const decoderSource = readFileSync(new URL('../public/notification-preview-sw.js', import.meta.url), 'utf8')
  assert.match(source, /previewDiagnostic/)
  assert.match(source, /'missing-key'/)
  assert.match(source, /'missing-meta'/)
  assert.match(decoderSource, /'decrypt-failed'/)
  assert.doesNotMatch(source, /console\.warn\([^\n]*payload\./)
})
