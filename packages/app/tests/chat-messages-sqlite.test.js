import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import { encodeMessage } from '../src/lib/chat/message-envelope.js'

const createTable = (key) => {
  const rows = new Map()
  return {
    rows,
    repo: {
      all: async () => [...rows.values()],
      get: async (id) => rows.get(id) ?? null,
      upsert: async (row) => { rows.set(row[key], row) },
      remove: async (id) => { rows.delete(id) },
      clear: async () => rows.clear()
    }
  }
}

const createChatContext = () => {
  const messages = createTable('message_id')
  const attachments = createTable('attachment_id')
  const reactions = createTable('reaction_id')
  const rooms = createTable('room_id')
  const roomOrder = createTable('room_id')
  const readState = createTable('room_id')
  const versions = new Map()
  const messageVersions = {
    rows: versions,
    repo: {
      all: async () => [...versions.values()],
      get: async (messageId, seq) => versions.get(`${messageId}:${seq}`) ?? null,
      upsert: async (row) => { versions.set(`${row.message_id}:${row.version_seq}`, row) },
      remove: async (messageId, seq) => { versions.delete(`${messageId}:${seq}`) },
      clear: async () => versions.clear()
    }
  }
  const legacy = new Map()
  const legacyDb = {
    get: async (_table, key) => legacy.get(key) ?? null,
    put: async (_table, key, value) => { legacy.set(key, value) },
    delete: async (_table, key) => { legacy.delete(key) },
    getAll: async () => [...legacy.values()]
  }
  const sqlite = {
    repos: { messages: messages.repo, attachments: attachments.repo, reactions: reactions.repo, messageVersions: messageVersions.repo, rooms: rooms.repo, roomOrder: roomOrder.repo, readState: readState.repo },
    driver: {
      exec: async () => {},
      all: async () => [],
      transaction: async (fn) => fn(),
      run: async (sql, params = []) => {
        if (sql.includes('DELETE FROM reactions')) {
          for (const [key, row] of reactions.rows) {
            if (row.message_id === params[0] && row.emoji === params[1] && row.sender_id === params[2]) {
              reactions.rows.delete(key)
            }
          }
        }
        return { changes: 1 }
      }
    }
  }
  return {
    messages,
    attachments,
    rooms,
    roomOrder,
    reactions,
    readState,
    legacy,
    instanceContext: {
      auth: { session: () => ({ user_id: 'u1' }) },
      storage: { open: () => legacyDb, openSqlite: async () => sqlite }
    }
  }
}

test('sent messages are mirrored into SQLite while legacy stays authoritative', async () => {
  const { messages, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const sent = await chat.send('r1', 'hello world', { dispatch: false })
  const row = messages.rows.get(sent.id)

  assert.ok(row, 'message row written')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.plaintext, 'hello world')
  assert.equal(row.send_state, 'sending')
  assert.equal(row.content_type, 'application')
  assert.equal(row.ciphertext.length, 0)
  assert.ok(row.created_at > 0)
})

test('message notifications mark only initial local sends', async () => {
  const { instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const seen = []
  chat.onMessage((message, detail) => seen.push({ plaintext: message.plaintext, detail }))

  await chat.send('r1', 'local', { dispatch: false, localSend: true })
  await chat.send('r1', 'remote', { dispatch: false })
  await chat.send('r1', 'replay', { dispatch: false, localSend: true, fromOutbox: true })

  assert.deepEqual(seen.map((entry) => entry.detail?.localSend), [true, false, false])
})

test('attachments are linked to their message when sent', async () => {
  const { attachments, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const file = new File([new Uint8Array(2048)], 'report.txt', { type: 'text/plain' })
  const meta = await chat.uploadAttachment('r1', file)
  // attachments.message_id is NOT NULL with a foreign key, so nothing is
  // stored before the message exists.
  assert.equal(attachments.rows.size, 0)

  const sent = await chat.send('r1', 'Shared report.txt', { dispatch: false, attachment: meta })

  const row = attachments.rows.get(meta.id)
  assert.ok(row, 'attachment row written')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.file_name, 'report.txt')
  assert.equal(row.content_type, 'text/plain')
  assert.equal(row.file_size, 2048)
  assert.equal(row.message_id, sent.id)

  const message = (await chat.listMessages('r1')).find((item) => item.id === sent.id)
  assert.equal(message.attachment.name, 'report.txt')
})

test('multiple attachments are linked to one message', async () => {
  const { attachments, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const first = await chat.uploadAttachment('r1', new File([new Uint8Array(100)], 'a.txt', { type: 'text/plain' }))
  const second = await chat.uploadAttachment('r1', new File([new Uint8Array(200)], 'b.txt', { type: 'text/plain' }))
  const sent = await chat.send('r1', 'two files', { dispatch: false, attachments: [first, second] })

  assert.equal(attachments.rows.size, 2)
  assert.equal(attachments.rows.get(first.id).message_id, sent.id)
  assert.equal(attachments.rows.get(second.id).message_id, sent.id)

  const message = (await chat.listMessages('r1')).find((item) => item.id === sent.id)
  assert.deepEqual(message.attachments.map((item) => item.name), ['a.txt', 'b.txt'])
  assert.equal(message.attachment.name, 'a.txt')
})

test('reactions are mirrored as rows and removed when toggled off', async () => {
  const { reactions, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const sent = await chat.send('r1', 'hi', { dispatch: false })
  const liked = await chat.toggleReaction('r1', sent.id, '👍')

  assert.equal(liked.reactions[0].emoji, '👍')
  assert.equal(liked.reactions[0].byMe, true)
  assert.equal(reactions.rows.size, 1)
  const row = [...reactions.rows.values()][0]
  assert.equal(row.message_id, sent.id)
  assert.equal(row.sender_id, 'u1')
  assert.equal(row.emoji, '👍')

  await chat.toggleReaction('r1', sent.id, '👍')
  assert.equal(reactions.rows.size, 0)
})

test('listMessages reconstructs messages and aggregates reactions from SQLite', async () => {
  const { instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  await chat.send('r1', 'first', { dispatch: false })
  const second = await chat.send('r1', 'second', { dispatch: false })
  await chat.toggleReaction('r1', second.id, '👍')
  await chat.send('r2', 'other room', { dispatch: false })

  const list = await chat.listMessages('r1')
  assert.deepEqual(list.map((message) => message.plaintext), ['first', 'second'])
  assert.deepEqual(list[1].reactions, [{ emoji: '👍', count: 1, byMe: true, by: ['u1'] }])
  assert.deepEqual(list[0].reactions, [])
  assert.equal(list[0].sendState, 'sending')

  await chat.send('r1', 'reply text', {
    dispatch: false,
    replyTo: { id: second.id, sender: 'You', plaintext: 'second' }
  })
  const reply = (await chat.listMessages('r1')).find((message) => message.plaintext === 'reply text')
  assert.deepEqual(reply.replyTo, { id: second.id, sender: 'You', plaintext: 'second', expiresAt: null, expired: false, deleted: false })
})

test('reply previews resolve original attachment, voice, sticker, and link metadata', async () => {
  const { messages, attachments, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  messages.rows.set('m-gallery', {
    message_id: 'm-gallery',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: 'Look at this',
    created_at: 1,
    send_state: 'sent'
  })
  // The document comes first, but reply previews prefer the first visual item.
  attachments.rows.set('att-doc', {
    attachment_id: 'att-doc',
    message_id: 'm-gallery',
    room_id: 'r1',
    file_id: 'file-doc',
    file_name: 'notes.txt',
    content_type: 'text/plain',
    file_size: 12,
    padded_size: 65536,
    created_at: 1
  })
  attachments.rows.set('att-image', {
    attachment_id: 'att-image',
    message_id: 'm-gallery',
    room_id: 'r1',
    file_id: 'file-image',
    file_name: 'sunset.png',
    content_type: 'image/png',
    file_size: 1024,
    padded_size: 65536,
    thumbnail_file_id: 'thumb-image',
    thumbnail_size: 128,
    thumbnail_padded_size: 65536,
    thumbnail_key: new TextEncoder().encode('thumb-key'),
    thumbnail_mime_type: 'image/webp',
    thumbnail_data: 'data:image/webp;base64,AAAA',
    created_at: 2
  })
  messages.rows.set('m-voice', {
    message_id: 'm-voice',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: '',
    voice: JSON.stringify({ durationMs: 2400, peaks: [0.2, 0.4] }),
    transcript: 'Hello from the voice note',
    transcript_mode: 'fast',
    transcribed_at: 123,
    created_at: 3,
    send_state: 'sent'
  })
  messages.rows.set('m-sticker', {
    message_id: 'm-sticker',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: '',
    sticker: JSON.stringify({ pack_id: 'default', sticker_id: 'wave' }),
    created_at: 4,
    send_state: 'sent'
  })
  messages.rows.set('m-link', {
    message_id: 'm-link',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: 'https://example.com/story',
    link_preview: JSON.stringify({
      url: 'https://example.com/story',
      title: 'Example Story',
      description: '',
      image: '',
      site_name: '',
      fallback: false
    }),
    created_at: 5,
    send_state: 'sent'
  })
  messages.rows.set('m-deleted', {
    message_id: 'm-deleted',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: 'gone',
    deleted_at: 100,
    created_at: 6,
    send_state: 'sent'
  })

  await chat.send('r1', 'reply to gallery', { dispatch: false, replyTo: { id: 'm-gallery' } })
  await chat.send('r1', 'reply to voice', { dispatch: false, replyTo: { id: 'm-voice' } })
  await chat.send('r1', 'reply to sticker', { dispatch: false, replyTo: { id: 'm-sticker' } })
  await chat.send('r1', 'reply to link', { dispatch: false, replyTo: { id: 'm-link' } })
  await chat.send('r1', 'reply to deleted', { dispatch: false, replyTo: { id: 'm-deleted' } })
  await chat.send('r1', 'reply to expired', { dispatch: false, replyTo: { id: 'm-gone' } })

  const list = await chat.listMessages('r1')
  const find = (text) => list.find((message) => message.plaintext === text)

  const gallery = find('reply to gallery').replyTo
  assert.equal(gallery.attachment.id, 'att-image')
  assert.equal(gallery.attachment.name, 'sunset.png')
  assert.equal(gallery.attachment.thumbnailFileId, 'thumb-image')
  assert.equal(gallery.attachment.thumbnailData, 'data:image/webp;base64,AAAA')
  assert.equal(gallery.attachment.thumbnailKey, 'thumb-key')
  assert.equal(gallery.plaintext, 'Look at this')

  const voice = find('reply to voice').replyTo
  assert.equal(voice.plaintext, '')
  assert.deepEqual(voice.voice, { durationMs: 2400, peaks: [0.2, 0.4] })
  assert.deepEqual(voice.transcript, {
    text: 'Hello from the voice note',
    mode: 'fast',
    transcribedAt: 123
  })

  const sticker = find('reply to sticker').replyTo
  assert.deepEqual(sticker.sticker, { pack_id: 'default', sticker_id: 'wave' })

  const link = find('reply to link').replyTo
  assert.equal(link.linkPreview.title, 'Example Story')
  assert.equal(link.linkPreview.url, 'https://example.com/story')

  const deleted = find('reply to deleted').replyTo
  assert.equal(deleted.deleted, true)
  assert.equal('attachment' in deleted, false)
  assert.equal('voice' in deleted, false)
  assert.equal('sticker' in deleted, false)
  assert.equal('linkPreview' in deleted, false)
  assert.equal('transcript' in deleted, false)

  const expired = find('reply to expired').replyTo
  assert.equal(expired.expired, true)
  assert.equal(expired.deleted, false)
  assert.equal('attachment' in expired, false)
  assert.equal('voice' in expired, false)
})

test('voice transcripts persist locally and are returned with messages', async () => {
  const { messages, instanceContext } = createChatContext()
  const sqlite = await instanceContext.storage.openSqlite('u1')
  const originalRun = sqlite.driver.run
  sqlite.driver.run = async (sql, params = []) => {
    if (sql.includes('UPDATE messages SET transcript')) {
      const row = messages.rows.get(params[3])
      if (row) {
        row.transcript = params[0]
        row.transcript_mode = params[1]
        row.transcribed_at = params[2]
      }
      return { changes: 1 }
    }
    return originalRun(sql, params)
  }
  messages.rows.set('m-voice', {
    message_id: 'm-voice',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: '',
    voice: JSON.stringify({ durationMs: 1000, peaks: [] }),
    created_at: 1,
    send_state: 'sent'
  })
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const saved = await chat.saveTranscript('r1', 'm-voice', { text: 'hello', mode: 'fast', transcribedAt: 123 })
  assert.deepEqual(saved.transcript, { text: 'hello', mode: 'fast', transcribedAt: 123 })
  const [message] = await chat.listMessages('r1')
  assert.deepEqual(message.transcript, { text: 'hello', mode: 'fast', transcribedAt: 123 })
})

test('blocked senders are excluded from messages and reaction counts', async () => {
  const { messages, reactions, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  messages.rows.set('m-blocked', {
    message_id: 'm-blocked', room_id: 'r1', sender_id: 'u-blocked', plaintext: 'spam', created_at: 1, send_state: 'sent'
  })
  messages.rows.set('m-friend', {
    message_id: 'm-friend', room_id: 'r1', sender_id: 'u-friend', plaintext: 'hello', created_at: 2, send_state: 'sent'
  })
  reactions.rows.set('rx-blocked', {
    reaction_id: 'rx-blocked', room_id: 'r1', message_id: 'm-friend', sender_id: 'u-blocked', emoji: '👍', created_at: 1
  })
  reactions.rows.set('rx-friend', {
    reaction_id: 'rx-friend', room_id: 'r1', message_id: 'm-friend', sender_id: 'u-friend', emoji: '👍', created_at: 2
  })

  const list = await chat.listMessages('r1', { excludeSenders: ['u-blocked'] })
  assert.deepEqual(list.map((message) => message.id), ['m-friend'])
  assert.deepEqual(list[0].reactions, [{ emoji: '👍', count: 1, byMe: false, by: ['u-friend'] }])

  const unfiltered = await chat.listMessages('r1')
  assert.equal(unfiltered.length, 2)
  assert.equal(unfiltered[1].reactions[0].count, 2)
})

test('synced ciphertext history is decrypted once and cached in the row', async () => {
  const { messages, instanceContext } = createChatContext()
  const updates = []
  const upsert = messages.repo.upsert
  messages.repo.upsert = async (row) => {
    updates.push(row)
    return upsert(row)
  }
  const sqlite = await instanceContext.storage.openSqlite('u1')
  sqlite.driver.run = async () => ({ changes: 1 })

  let decryptCalls = 0
  instanceContext.crypto = {
    mls: () => ({
      hasGroup: () => true,
      decryptMessage: async (_roomId, bytes) => {
        decryptCalls += 1
        return { plaintext: new TextDecoder().decode(bytes) }
      }
    })
  }
  messages.rows.set('m1', {
    message_id: 'm1',
    room_id: 'r1',
    sender_id: 'u2',
    ciphertext: new TextEncoder().encode('secret text'),
    plaintext: null,
    created_at: 1,
    send_state: 'sent'
  })

  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const first = await chat.listMessages('r1')
  assert.equal(first[0].plaintext, 'secret text')
  assert.equal(decryptCalls, 1)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].plaintext, 'secret text')
  assert.equal(updates[0].decrypt_state, null)

  const second = await chat.listMessages('r1')
  assert.equal(second[0].plaintext, 'secret text')
  assert.equal(decryptCalls, 1, 'no second decryption')
})

test('synced messages unwrap the attachment manifest into rows', async () => {
  const { messages, attachments, instanceContext } = createChatContext()
  const manifest = encodeMessage('photo', { attachments: [{
    id: 'att-1',
    serverAttachmentId: 'att-1',
    name: 'photo.webp',
    mimeType: 'image/webp',
    size: 512,
    paddedSize: 65536,
    inputKey: 'a2V5',
    encrypted: true
  }] })
  await messages.repo.upsert({
    message_id: 'm1',
    room_id: 'r1',
    sender_id: 'u2',
    content_type: 'application',
    ciphertext: new TextEncoder().encode('ciphertext'),
    plaintext: null,
    created_at: 1
  })
  instanceContext.crypto = {
    mls: () => ({ hasGroup: () => true, decryptMessage: async () => ({ plaintext: manifest }) })
  }

  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const [message] = await chat.listMessages('r1')

  assert.equal(message.plaintext, 'photo')
  assert.equal(message.attachments.length, 1)
  assert.equal(message.attachments[0].name, 'photo.webp')
  assert.equal(message.attachments[0].inputKey, 'a2V5')
  const row = attachments.rows.get('att-1')
  assert.equal(row.message_id, 'm1')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.file_size, 512)
})

test('edits archive previous versions locally', async () => {
  const { instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const sent = await chat.send('r1', 'first version', { dispatch: false })
  await chat.updateMessage('r1', sent.id, 'second version')
  await chat.updateMessage('r1', sent.id, 'third version')

  const history = await chat.messageHistory(sent.id)
  assert.deepEqual(history.map((version) => version.plaintext), ['first version', 'second version'])
  assert.deepEqual(history.map((version) => version.seq), [1, 2])
})

test('a room timer stamps expires_at on new messages only', async () => {
  const { messages, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const before = await chat.send('r1', 'no timer yet', { dispatch: false })
  assert.equal(messages.rows.get(before.id).expires_at, null)

  instanceContext.preferences = { get: (key) => (key === 'room:retention:r1' ? 3600 : undefined) }
  const startedAt = Date.now()
  const timed = await chat.send('r1', 'expires later', { dispatch: false })
  const expiresAt = messages.rows.get(timed.id).expires_at
  assert.ok(expiresAt >= startedAt + 3600 * 1000)
  assert.equal(messages.rows.get(before.id).expires_at, null, 'existing messages are untouched')
})

test('expired messages are purged in full and announced', async () => {
  const { messages, instanceContext } = createChatContext()
  const sqlite = await instanceContext.storage.openSqlite('u1')
  sqlite.driver.all = async (sql, params = []) => {
    if (!sql.includes('FROM messages WHERE expires_at')) return []
    return [...messages.rows.values()]
      .filter((row) => row.expires_at != null && row.expires_at <= params[0])
      .map((row) => ({ message_id: row.message_id, room_id: row.room_id, expires_at: row.expires_at }))
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  messages.rows.set('old', { message_id: 'old', room_id: 'r1', expires_at: 100 })
  messages.rows.set('future', { message_id: 'future', room_id: 'r1', expires_at: Date.now() + 60_000 })
  messages.rows.set('none', { message_id: 'none', room_id: 'r1', expires_at: null })

  const seen = []
  chat.onMessage((message) => seen.push(message))

  assert.deepEqual(await chat.purgeExpired(1000), ['old'])
  assert.equal(messages.rows.has('old'), false, 'the whole row is deleted')
  assert.equal(messages.rows.has('future'), true)
  assert.equal(messages.rows.has('none'), true)
  assert.equal(seen.length, 1)
  assert.deepEqual({ id: seen[0].id, deleted: seen[0].deleted, expired: seen[0].expired }, { id: 'old', deleted: true, expired: true })
})

test('room summaries expose unread counts, mentions and the last preview', async () => {
  const { messages, readState, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  messages.rows.set('m1', { message_id: 'm1', room_id: 'r1', sender_id: 'u2', plaintext: 'first', created_at: 1 })
  messages.rows.set('m2', {
    message_id: 'm2',
    room_id: 'r1',
    sender_id: 'u2',
    plaintext: '@me ping',
    mentions: JSON.stringify([{ user_id: 'u1', offset: 1, length: 3 }]),
    created_at: 2
  })
  messages.rows.set('m3', { message_id: 'm3', room_id: 'r1', sender_id: 'u1', plaintext: 'mine', created_at: 3 })
  messages.rows.set('other', { message_id: 'other', room_id: 'r2', sender_id: 'u2', plaintext: 'elsewhere', created_at: 4 })

  // No read state yet: every message from someone else is unread.
  assert.deepEqual(await chat.roomSummary('r1'), { unread: 2, mention: true, preview: 'mine' })

  readState.rows.set('r1', { room_id: 'r1', last_read_message_id: 'm2', updated_at: 5 })
  assert.deepEqual(await chat.roomSummary('r1'), { unread: 0, mention: false, preview: 'mine' })

  // A read marker that no longer exists is treated as read, not as a flood.
  messages.rows.delete('m2')
  assert.equal((await chat.roomSummary('r1')).unread, 0)
})

test('read-state updates notify listeners for the conversation list', async () => {
  const { messages, instanceContext } = createChatContext()
  instanceContext.settings = { get: (key) => key === 'readReceipts' ? false : true }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const seen = []
  chat.onReadStateChange((roomId) => seen.push(roomId))

  await chat.readState('r1', 'm1')
  assert.deepEqual(seen, ['r1'])

  messages.rows.set('m1', {
    message_id: 'm1', room_id: 'r1', sender_id: 'u2', plaintext: 'latest', created_at: 1, send_state: 'sent'
  })
  assert.equal(await chat.markRoomRead('r1'), true)
  assert.deepEqual(seen, ['r1', 'r1'])
})

test('rapid per-room read-state writes finish in order', async () => {
  const { readState, instanceContext } = createChatContext()
  instanceContext.settings = { get: (key) => key === 'readReceipts' ? false : true }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const originalUpsert = readState.repo.upsert
  let releaseFirst
  readState.repo.upsert = async (row) => {
    if (row.last_read_message_id === 'm1') {
      await new Promise((resolve) => { releaseFirst = resolve })
    }
    await originalUpsert(row)
  }

  const first = chat.readState('r1', 'm1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const second = chat.readState('r1', 'm2')
  releaseFirst()
  await Promise.all([first, second])

  assert.equal(readState.rows.get('r1').last_read_message_id, 'm2')
})

test('reordering rooms persists positions and listRooms honours them', async () => {
  const { instanceContext, rooms, roomOrder } = createChatContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  for (const id of ['r1', 'r2', 'r3']) {
    await rooms.repo.upsert({ room_id: id, name: id.toUpperCase(), created_at: 1, updated_at: 1 })
  }
  await chat.reorderRooms(['r3', 'r1', 'r2'])

  assert.equal(roomOrder.rows.size, 3)
  assert.deepEqual((await chat.listRooms()).map((room) => room.id), ['r3', 'r1', 'r2'])
})
