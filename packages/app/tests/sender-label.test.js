import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveSenderLabel } from '../src/lib/chat/sender-label.js'

test('sender label never leaks a raw user id and follows the agreed precedence', () => {
  const id = '6ncaT4oPSbeyarfnXddxtA'
  assert.equal(resolveSenderLabel(id, { directRoomTitle: 'Grandalf' }), 'Grandalf')
  assert.equal(
    resolveSenderLabel(id, {
      nickname: 'Local Alias',
      peerName: 'Shared Name',
      directRoomTitle: 'Grandalf'
    }),
    'Local Alias'
  )
  assert.equal(
    resolveSenderLabel(id, { peerName: 'Shared Name', directRoomTitle: 'Grandalf' }),
    'Shared Name'
  )
  assert.equal(resolveSenderLabel(id, {}), '@XddxtA')
  assert.equal(resolveSenderLabel('You', { directRoomTitle: 'Grandalf' }), 'You')
  assert.equal(resolveSenderLabel('You', { nickname: 'Local Me' }), 'Local Me')
})
