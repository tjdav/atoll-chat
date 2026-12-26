import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ROLE_ACTIONS,
  ROOM_ROLES,
  canDo,
  moderationModeFromCapabilities,
  normalizeModerationMode
} from '../src/lib/chat/permissions.js'

test('owner inherits member actions and keeps administrative actions in every mode', () => {
  for (const mode of ['messenger', 'discord']) {
    assert.equal(canDo('owner', 'sendMessage', mode), true)
    assert.equal(canDo('owner', 'addReaction', mode), true)
    assert.equal(canDo('owner', 'leave', mode), true)
    assert.equal(canDo('owner', 'kick', mode), true)
    assert.equal(canDo('owner', 'promoteMember', mode), true)
    assert.equal(canDo('owner', 'demoteMember', mode), true)
    assert.equal(canDo('owner', 'transferOwnership', mode), true)
    assert.equal(canDo('owner', 'deleteRoom', mode), true)
    assert.equal(canDo('owner', 'deleteAnyMessage', mode), true)
    assert.equal(canDo('owner', 'editMetadata', mode), true)
    assert.equal(canDo('owner', 'changeDisappearingTimer', mode), true)
    assert.equal(canDo('owner', 'createSession', mode), true)
    assert.equal(canDo('owner', 'deleteSession', mode), true)
  }
})

test('moderator powers are Discord-mode only but member basics remain', () => {
  assert.equal(canDo('moderator', 'kick', 'discord'), true)
  assert.equal(canDo('moderator', 'deleteAnyMessage', 'discord'), true)
  assert.equal(canDo('moderator', 'grantBots', 'discord'), true)
  assert.equal(canDo('moderator', 'deleteSession', 'discord'), true)
  assert.equal(canDo('moderator', 'kick', 'messenger'), false)
  assert.equal(canDo('moderator', 'deleteAnyMessage', 'messenger'), false)
  assert.equal(canDo('moderator', 'deleteSession', 'messenger'), false)

  // Never granted to moderators.
  assert.equal(canDo('moderator', 'editMetadata', 'discord'), false)
  assert.equal(canDo('moderator', 'transferOwnership', 'discord'), false)
  assert.equal(canDo('moderator', 'deleteRoom', 'discord'), false)
  assert.equal(canDo('moderator', 'promoteMember', 'discord'), false)

  // Member basics still apply in either mode.
  assert.equal(canDo('moderator', 'sendMessage', 'messenger'), true)
  assert.equal(canDo('moderator', 'createSession', 'messenger'), true)
  assert.equal(canDo('moderator', 'createSession', 'discord'), true)
})

test('member actions follow the moderation mode for sessions', () => {
  assert.equal(canDo('member', 'sendMessage', 'messenger'), true)
  assert.equal(canDo('member', 'uploadAttachment', 'discord'), true)
  assert.equal(canDo('member', 'addMember', 'messenger'), true)
  assert.equal(canDo('member', 'createInvite', 'messenger'), true)
  assert.equal(canDo('member', 'leave', 'messenger'), true)
  assert.equal(canDo('member', 'deleteOwnMessage', 'messenger'), true)
  assert.equal(canDo('member', 'editOwnMessage', 'messenger'), true)
  assert.equal(canDo('member', 'addReaction', 'messenger'), true)

  assert.equal(canDo('member', 'createSession', 'messenger'), true)
  assert.equal(canDo('member', 'createSession', 'discord'), false)
  assert.equal(canDo('member', 'deleteSession', 'messenger'), false)
  assert.equal(canDo('member', 'deleteSession', 'discord'), false)

  assert.equal(canDo('member', 'kick', 'discord'), false)
  assert.equal(canDo('member', 'editMetadata', 'messenger'), false)
  assert.equal(canDo('member', 'deleteRoom', 'messenger'), false)
})

test('unknown roles and actions fail closed', () => {
  for (const role of [null, undefined, '', 'admin', 'bot', 'superuser']) {
    assert.equal(canDo(role, 'sendMessage'), false)
  }
  assert.equal(canDo('owner', 'unknownAction'), false)
  assert.equal(canDo('owner', ''), false)
  assert.equal(canDo('owner', null), false)
})

test('roles and modes are normalized before lookup', () => {
  assert.equal(canDo(' Owner ', 'kick'), true)
  assert.equal(canDo('MODERATOR', 'kick', ' DISCORD '), true)
  assert.equal(normalizeModerationMode(undefined), 'messenger')
  assert.equal(normalizeModerationMode('DISCORD'), 'discord')
  assert.equal(normalizeModerationMode('strict'), 'messenger')
  assert.equal(moderationModeFromCapabilities({ moderation_mode: 'discord' }), 'discord')
  assert.equal(moderationModeFromCapabilities(null), 'messenger')
})

test('the matrix only uses known roles and non-empty action names', () => {
  assert.deepEqual([...ROOM_ROLES], ['owner', 'moderator', 'member'])
  for (const [role, actions] of Object.entries(ROLE_ACTIONS)) {
    assert.ok(ROOM_ROLES.includes(role), role)
    assert.ok(actions.length > 0)
    for (const action of actions) {
      assert.equal(typeof action, 'string')
      assert.ok(action.length > 0)
      assert.equal(canDo(role, action, 'discord') || canDo(role, action, 'messenger'), true)
    }
  }
})
