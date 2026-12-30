import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCapabilityChecklist,
  buildGrantView,
  buildSettingFields,
  canManageOwnedCapsules,
  canManageRoomBots,
  denyCapability,
  deriveBotPermissionState,
  deriveCapabilityMode,
  expandCapabilities,
  validateSettingFields
} from '../src/lib/bot/management.js'

test('capability dependency expansion, denial and checklist', () => {
  assert.deepEqual(expandCapabilities(['read_history', 'send_direct_messages']), [
    'read_commands', 'read_content', 'read_history', 'send_direct_messages'
  ])
  assert.deepEqual(denyCapability(['read_commands', 'read_history', 'read_content', 'post_reaction'], 'read_content'), ['read_commands'])
  assert.deepEqual(denyCapability(['post_message', 'post_attachment'], 'post_message'), [])
  assert.equal(deriveCapabilityMode(['manage_sessions']), 'member')
  assert.equal(deriveCapabilityMode(['read_metadata']), 'observer')
  assert.equal(deriveCapabilityMode(['post_message']), 'write_only')

  const list = buildCapabilityChecklist({
    ceiling: ['read_commands', 'read_content', 'read_history', 'post_message', 'post_attachment'],
    selected: ['read_history']
  })
  const byId = Object.fromEntries(list.map((item) => [item.id, item]))
  assert.equal(byId.read_history.selected, true)
  assert.equal(byId.read_history.requires, 'read_content')
  assert.equal(byId.read_content.selected, true)
  assert.equal(byId.post_attachment.selected, false)
  assert.equal(byId.post_attachment.dependency, 'post_message')
})

test('grant view and setting field models normalize server shapes', () => {
  const grant = buildGrantView({
    id: 'g1', room_id: 'r1', bot_id: 'b1', capsule_id: 'c1', capsule_name: 'Bot', capsule_handle: 'bot',
    status: 'active', scopes: ['read_history'], version: '1.0.0', revoke_grace_until: null
  })
  assert.deepEqual(grant.scopes, ['read_content', 'read_history'])
  assert.equal(grant.mode, 'member')
  assert.equal(grant.name, 'Bot')

  const fields = buildSettingFields([
    { key: 'greeting', type: 'text', scope: 'user', label: 'Greeting', required: true },
    { key: 'token', type: 'text', scope: 'user', secret: true, required: true },
    { key: 'count', type: 'number', scope: 'room', default: 3 }
  ], {
    greeting: { value: 'hello' },
    token: { value: 'never-shown' }
  })
  assert.equal(fields[0].value, 'hello')
  assert.equal(fields[0].isSet, true)
  assert.equal(fields[1].value, '')
  assert.equal(fields[1].isSet, true)
  assert.equal(fields[2].value, 3)

  assert.equal(validateSettingFields(fields, { greeting: '', count: 'nope' }).valid, false)
  assert.deepEqual(validateSettingFields(fields, { greeting: '', count: 'nope' }).errors, { greeting: 'required', count: 'number' })
  assert.equal(validateSettingFields(fields.slice(0, 1), { greeting: 'ok' }).valid, true)
})

test('permission helpers gate room/owner/operator UI states', () => {
  assert.equal(canManageRoomBots('owner'), true)
  assert.equal(canManageRoomBots('admin'), true)
  assert.equal(canManageRoomBots('member'), false)
  assert.equal(canManageOwnedCapsules({ id: 'u1' }, { owner_user_id: 'u1' }), true)
  assert.equal(canManageOwnedCapsules({ id: 'u1' }, { owner_user_id: 'u2' }), false)
  assert.deepEqual(deriveBotPermissionState({
    capabilities: { bots_enabled: true, capsules_enabled: false },
    role: 'member'
  }), {
    visible: true,
    canManageRoom: false,
    canManageCapsules: false,
    canOperate: false,
    canInvoke: true
  })
  assert.equal(deriveBotPermissionState({
    capabilities: { bots_enabled: true, capsules_enabled: true },
    role: 'owner',
    isOwner: true,
    isOperator: true
  }).canManageCapsules, true)
})
