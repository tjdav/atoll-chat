import assert from 'node:assert/strict'
import { test } from 'node:test'

import { colorFor, compositeAvatarDataUrl, excludeRoomAvatarSelf, initialsOf, resolveStoredRoomAvatar, validateAvatarSource } from '../src/lib/chat/room-avatar.js'

const decode = (dataUrl) => Buffer.from(dataUrl.split(',')[1], 'base64').toString('utf8')

test('initials come from words, single names and placeholders', () => {
  assert.equal(initialsOf('Alice Morgan'), 'AM')
  assert.equal(initialsOf('bob'), 'BO')
  assert.equal(initialsOf('@u-alice'), 'UA')
  assert.equal(initialsOf('@abc123'), 'AB')
  assert.equal(initialsOf('  '), '?')
})

test('colors are stable per identity and drawn from the palette', () => {
  assert.equal(colorFor('u-alice'), colorFor('u-alice'))
  assert.match(colorFor('u-alice'), /^#[0-9a-f]{6}$/)
})

test('default room avatar members exclude the current user', () => {
  const members = [
    { userId: 'u-me', name: 'Me' },
    { userId: 'u-a', name: 'Alice' },
    { key: 'bot:b1', isBot: true }
  ]
  assert.deepEqual(excludeRoomAvatarSelf(members, 'u-me').map((m) => m.userId ?? m.key), ['u-a', 'bot:b1'])
  assert.deepEqual(excludeRoomAvatarSelf([{ id: 'u-me' }], 'u-me'), [])
  assert.deepEqual(excludeRoomAvatarSelf(members, null), members)
  assert.deepEqual(excludeRoomAvatarSelf(null, 'u-me'), [])
})

test('the composite renders at most four rounded tiles', () => {
  assert.equal(compositeAvatarDataUrl([]), '')

  const one = compositeAvatarDataUrl([{ id: 'u-a', name: 'Alice' }])
  assert.match(one, /^data:image\/svg\+xml;base64,/)
  const oneSvg = decode(one)
  assert.equal((oneSvg.match(/<rect/g) ?? []).length, 2) // clip rect + one tile
  assert.match(oneSvg, />A<|>AL</)

  const four = compositeAvatarDataUrl([
    { id: 'u-a', name: 'Alice' },
    { id: 'u-b', name: 'Bob' },
    { id: 'u-c', name: 'Carol' },
    { id: 'u-d', name: 'Dave' },
    { id: 'u-e', name: 'Eve' }
  ], { size: 80 })
  const svg = decode(four)
  assert.equal((svg.match(/<rect/g) ?? []).length, 5) // clip rect + four tiles
  assert.doesNotMatch(svg, />EV</)
  assert.match(svg, /width="80"/)
})

test('XML-significant characters in names are escaped', () => {
  const svg = decode(compositeAvatarDataUrl([{ id: 'x', name: '<b> A&B "C"' }]))
  assert.doesNotMatch(svg, /<b>/)
  // Initials are '<' and 'A': the angle bracket is escaped.
  assert.match(svg, />&lt;A</)
  const quoted = decode(compositeAvatarDataUrl([{ id: 'y', name: '"quoted' }]))
  assert.match(quoted, />&quot;Q</)
})

test('avatar sources are validated against the §13.7 limits', () => {
  const image = { type: 'image/png', size: 1000, width: 256, height: 256 }
  assert.deepEqual(validateAvatarSource(image), { ok: true, reason: null })
  assert.equal(validateAvatarSource({ ...image, type: 'text/plain' }).reason, 'type')
  assert.equal(validateAvatarSource({ ...image, size: 21 * 1024 * 1024 }).reason, 'size')
  assert.equal(validateAvatarSource({ ...image, width: 127 }).reason, 'dimensions')
  assert.equal(validateAvatarSource({ ...image, height: 1 }).reason, 'dimensions')
})

test('stored room avatars prefer the attachment preview and fall back to legacy data', async () => {
  const chat = {
    attachmentPreviewUrl: (meta) => (meta?.id === 'cached' ? 'blob:cached' : null),
    loadAttachmentPreview: async (meta) => (meta?.id === 'remote' ? 'blob:remote' : null)
  }
  assert.equal(await resolveStoredRoomAvatar(chat, { avatar_meta: { id: 'cached' } }), 'blob:cached')
  assert.equal(await resolveStoredRoomAvatar(chat, { avatar_meta: { id: 'remote' } }), 'blob:remote')
  assert.equal(await resolveStoredRoomAvatar(chat, { avatar: 'data:image/png;base64,legacy' }), 'data:image/png;base64,legacy')
  assert.equal(await resolveStoredRoomAvatar(chat, null), '')
})
