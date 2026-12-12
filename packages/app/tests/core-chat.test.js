import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

test('chat plugin persists rooms, messages, and local message dismiss / bulk clear in per-user storage', async () => {
  const storage = (await storagePlugin.client.context({}))({})
  await storage.openSqlite('u-chat', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context({}))({})
  const outbox = (await outboxPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage
  })
  const socketHandlers = new Map()
  const triggered = []
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: (...args) => triggered.push(args),
    subscribeUser: () => {},
    connect: () => {}
  }
  const settingValues = new Map()
  const settings = { get: (key) => settingValues.get(key) }
  const chat = (await chatPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage,
    crypto: cryptoApi,
    outbox,
    socket,
    settings
  })

  const room = await chat.createRoom('Design Team')
  assert.equal(room.name, 'Design Team')
  const rooms = await chat.listRooms()
  assert.equal(rooms.length, 1)
  assert.equal(rooms[0].id, room.id)

  const sent = await chat.send(room.id, 'Hello MLS world!', { dispatch: false })
  assert.equal(sent.sendState, 'sending')
  const messages = await chat.listMessages(room.id)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].plaintext, 'Hello MLS world!')

  // Edit, react, and reply persistence
  const edited = await chat.updateMessage(room.id, sent.id, 'Hello edited world!')
  assert.equal(edited.edited, true)
  assert.equal(edited.plaintext, 'Hello edited world!')

  const reacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(reacted.reactions, [{ emoji: '👍', count: 1, byMe: true }])
  const unReacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(unReacted.reactions, [])

  const reply = await chat.send(room.id, 'Agreed!', {
    dispatch: false,
    replyTo: { id: sent.id, sender: 'You', plaintext: edited.plaintext }
  })
  assert.equal(reply.replyTo.id, sent.id)

  // V2-39: add local messages, dismiss one, bulk clear remaining
  const loc1 = await chat.addLocal(room.id, 'You rolled a 6', 'core.chat')
  const loc2 = await chat.addLocal(room.id, 'Status: ready', 'core.chat')
  const otherRoomLoc = await chat.addLocal('other-room', 'Keep me', 'core.chat')
  assert.equal((await chat.listLocal(room.id)).length, 2)

  await chat.dismissLocal(loc1.id, room.id)
  const afterDismiss = await chat.listLocal(room.id)
  assert.equal(afterDismiss.length, 1)
  assert.equal(afterDismiss[0].id, loc2.id)

  await chat.clearLocal(room.id)
  assert.equal((await chat.listLocal(room.id)).length, 0)
  // Other room's local messages untouched
  assert.equal((await chat.listLocal('other-room')).length, 1)
  assert.equal((await chat.listLocal('other-room'))[0].id, otherRoomLoc.id)

  // V2-114: outgoing client events and incoming per-room typing state.
  const stopRealtime = chat.startRealtime(new AbortController().signal)
  const typingSeen = []
  chat.onTyping(({ roomId, users }) => typingSeen.push([roomId, [...users]]))

  assert.equal(chat.sendTyping(room.id, true), true)
  assert.deepEqual(triggered.at(-1), [
    'client-typing.start',
    { user_id: 'u-chat' },
    `private-room-${room.id}`
  ])

  socketHandlers.get('client-typing.start')({
    user_id: 'bob',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), ['bob'])
  assert.deepEqual(typingSeen.at(-1), [room.id, ['bob']])

  socketHandlers.get('client-typing.stop')({
    user_id: 'bob',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), [])

  // The privacy setting suppresses both emission and display.
  settingValues.set('typingIndicators', false)
  assert.equal(chat.sendTyping(room.id, true), false)
  socketHandlers.get('client-typing.start')({
    user_id: 'carol',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), [])
  stopRealtime()
})
