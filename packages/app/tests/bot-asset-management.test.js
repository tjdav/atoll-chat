import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assetSlotAccept,
  buildSessionScopeOptions,
  defaultMimeTypeForSlot,
  findAssetBinding,
  normalizeAssetBindings,
  normalizeAssetSlots,
  validateAssetFileForSlot
} from '../src/lib/bot/asset-management.js'

test('asset slot and binding normalization defaults malformed fields safely', () => {
  const slots = normalizeAssetSlots({
    assetSlots: [
      { id: 'cover', type: 'image', scope: 'room', required: true, label: 'Cover', mimeTypes: ['image/png'], maxBytes: 1024 },
      { id: 'theme', scope: 'invalid' },
      { id: '' },
      null
    ]
  })
  assert.equal(slots.length, 2)
  assert.deepEqual(slots[0], {
    id: 'cover',
    type: 'image',
    scope: 'room',
    required: true,
    multiple: false,
    label: 'Cover',
    description: '',
    mimeTypes: ['image/png'],
    maxBytes: 1024
  })
  assert.equal(slots[1].scope, 'room')
  assert.equal(slots[1].type, 'file')

  const bindings = normalizeAssetBindings([
    { slot_id: 'cover', scope_kind: 'room', scope_key: 'r1', asset_id: 'a1', asset: { mime_type: 'image/png', size_bytes: 12 } },
    { slotId: 'icon', scopeKind: 'user', scopeKey: 'u1', assetId: 'a2', asset: { mimeType: 'image/svg+xml', sizeBytes: 5 } }
  ])
  assert.deepEqual(bindings[0], {
    slotId: 'cover',
    scopeKind: 'room',
    scopeKey: 'r1',
    assetId: 'a1',
    mimeType: 'image/png',
    sizeBytes: 12,
    updatedBy: null,
    updatedAt: null
  })
  assert.equal(bindings[1].assetId, 'a2')
  assert.equal(findAssetBinding(bindings, slots[0], 'r1')?.assetId, 'a1')
  assert.equal(findAssetBinding(bindings, slots[0], 'r2'), null)
})

test('asset file validation and accept hints follow slot constraints', () => {
  assert.equal(assetSlotAccept({ type: 'image' }), 'image/*')
  assert.equal(assetSlotAccept({ mimeTypes: ['image/png', 'image/webp'] }), 'image/png,image/webp')
  assert.equal(defaultMimeTypeForSlot({ type: 'audio' }, ''), 'audio/mpeg')
  assert.equal(defaultMimeTypeForSlot({ type: 'image' }, 'image/webp'), 'image/webp')
  assert.deepEqual(validateAssetFileForSlot({ type: 'image' }, null), { valid: false, code: 'file_required' })
  assert.deepEqual(
    validateAssetFileForSlot({ maxBytes: 10, mimeTypes: ['image/png'] }, { size: 20, mimeType: 'image/png' }),
    { valid: false, code: 'file_too_large' }
  )
  assert.deepEqual(
    validateAssetFileForSlot({ mimeTypes: ['image/png'] }, { size: 4, mimeType: 'image/jpeg' }),
    { valid: false, code: 'mime_not_allowed' }
  )
  assert.deepEqual(
    validateAssetFileForSlot({ maxBytes: 10, mimeTypes: ['image/png'] }, { size: 4, mimeType: 'image/png' }),
    { valid: true, code: null }
  )
})

test('session scope options list room sessions, dedupe ids and preserve existing bindings', () => {
  const options = buildSessionScopeOptions({
    rooms: [
      { id: 'r1', name: 'Lounge' },
      { id: 'r2', name: 'Studio' },
      { name: 'no-id' }
    ],
    sessionsByRoom: {
      r1: [
        { id: 's1', name: 'Game night' },
        { id: 's2', title: 'Planning' },
        { id: 's1', name: 'Duplicate' },
        { name: 'missing id' }
      ],
      r2: [{ id: 's3', name: 'Retro' }]
    },
    currentScopeKey: 'legacy-session'
  })
  assert.deepEqual(options, [
    { value: 'legacy-session', label: 'legacy-session', roomId: null, sessionName: '' },
    { value: 's1', label: 'Lounge · Game night', roomId: 'r1', sessionName: 'Game night' },
    { value: 's2', label: 'Lounge · Planning', roomId: 'r1', sessionName: 'Planning' },
    { value: 's3', label: 'Studio · Retro', roomId: 'r2', sessionName: 'Retro' }
  ])
  const fallback = buildSessionScopeOptions({
    rooms: [{ id: 'r1', name: 'Lounge' }],
    sessionsByRoom: new Map([['r1', [{ id: 's1', name: 'Game night' }]]]),
    currentScopeKey: 's1'
  })
  assert.deepEqual(fallback.map((entry) => entry.value), ['s1'])
  assert.equal(fallback[0].label, 'Lounge · Game night')
})
