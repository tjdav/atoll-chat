import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCapsulePatch,
  normalizeVersions,
  validateCapsuleMetadata,
  versionIsActive
} from '../src/lib/bot/capsule-manage.js'

test('capsule metadata validates names, handles and descriptions', () => {
  assert.deepEqual(validateCapsuleMetadata({ name: 'Magic Ball', handle: 'magic-ball', description: 'Answers' }), { valid: true, errors: {} })
  assert.equal(validateCapsuleMetadata({ name: '' }).errors.name, 'required')
  assert.equal(validateCapsuleMetadata({ name: 'x'.repeat(81) }).errors.name, 'too_long')
  assert.equal(validateCapsuleMetadata({ name: 'X', handle: 'Bad Handle' }).errors.handle, 'invalid')
  assert.equal(validateCapsuleMetadata({ name: 'X', description: 'x'.repeat(501) }).errors.description, 'too_long')
})

test('capsule patch includes only changed metadata fields', () => {
  const original = { name: 'Ball', handle: 'ball', description: 'Old' }
  assert.deepEqual(buildCapsulePatch(original, { name: 'New Ball', handle: 'new-ball', description: 'Old' }), {
    name: 'New Ball',
    handle: 'new-ball'
  })
  assert.deepEqual(buildCapsulePatch(original, { description: '' }), { description: '' })
  assert.deepEqual(buildCapsulePatch(original, { name: ' Ball ' }), {})
  assert.throws(
    () => buildCapsulePatch(original, { name: 'Valid', handle: 'not valid' }),
    (err) => err.code === 'invalid_capsule_metadata' && err.errors.handle === 'invalid'
  )
  assert.throws(() => buildCapsulePatch(original, { name: '' }), (err) => err.errors.name === 'required')
})

test('normalizes version lists and detects active versions', () => {
  const versions = normalizeVersions({
    versions: [
      { id: 'v1-id', version: '1.0.0', status: 'active', capabilities: ['read_commands'], created_at: 't1', activated_at: 't2' },
      { version: '2.0.0', status: 'ready', capabilities: ['read_commands', 'post_message'] },
      { status: 'bad' }
    ]
  })
  assert.equal(versions.length, 2)
  assert.deepEqual(versions[0], {
    id: 'v1-id',
    version: '1.0.0',
    status: 'active',
    capabilities: ['read_commands'],
    createdAt: 't1',
    activatedAt: 't2'
  })
  assert.equal(versionIsActive(versions[0], {}), true)
  assert.equal(versionIsActive(versions[1], { active_version: '2.0.0' }), true)
  assert.equal(versionIsActive({ version: '3.0.0', status: 'ready' }, { active_version: '2.0.0' }), false)
})
