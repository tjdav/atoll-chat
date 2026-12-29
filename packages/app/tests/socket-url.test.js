import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSocketUrl } from '../src/lib/realtime/socket-url.js'

test('socket url appends the app path only when the base lacks it', () => {
  // Bare origin: the Sockudo path is added once.
  assert.equal(
    buildSocketUrl('ws://localhost:6001', 'chat'),
    'ws://localhost:6001/app/chat?protocol=7&client=atoll-web'
  )
  // Already a full app URL: no duplication (the bug seen in the console).
  assert.equal(
    buildSocketUrl('ws://localhost:6001/app/chat', 'chat'),
    'ws://localhost:6001/app/chat?protocol=7&client=atoll-web'
  )
  // Trailing slashes and existing query strings are handled.
  assert.equal(
    buildSocketUrl('wss://realtime.example.com/app/chat/', 'chat'),
    'wss://realtime.example.com/app/chat?protocol=7&client=atoll-web'
  )
  assert.equal(
    buildSocketUrl('ws://localhost:6001?cluster=eu', 'chat'),
    'ws://localhost:6001/app/chat?cluster=eu&protocol=7&client=atoll-web'
  )
  // Direct shared realtime endpoint advertised by production capabilities.
  assert.equal(
    buildSocketUrl('wss://ws.atoll.chat', 'chat'),
    'wss://ws.atoll.chat/app/chat?protocol=7&client=atoll-web'
  )
  // No app key, no path.
  assert.equal(buildSocketUrl('ws://localhost:6001', null), 'ws://localhost:6001?protocol=7&client=atoll-web')
  assert.equal(buildSocketUrl('', 'chat'), '')
})
