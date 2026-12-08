import { definePlugin } from 'coralite'

/** Level 2, position 17 — messaging features facade backed by storage, MLS crypto, and outbox. */
export default definePlugin({
  name: 'chat',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ rooms: () => [] })
  },
  client: {
    context: async (_pluginContext) => {
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const { seal } = await import('../lib/x25519-envelope.js')
      const { blobCache } = await import('../lib/blob-cache.js')
      const {
        encryptAttachment,
        decryptAttachment,
        buildUploadForm,
        downloadRange,
        bytesToBase64Url
      } = await import('../lib/c2sp.js')
      const { createReadStateFlusher } = await import('../lib/chat/read-state.js')
      const {
        generateRmk,
        encryptJson,
        decryptJson,
        encryptRoomMetadata,
        decryptRoomMetadata
      } = await import('../lib/crypto/rmk.js')
      const messageListeners = new Set()
      const localListeners = new Set()
      const roomListeners = new Set()

      const getToken = () => getSessionToken()

      const post = async (path, body) => {
        const token = getToken()
        const response = await fetch(path, {
          method: 'POST',
          headers: token
            ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
            : { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
        if (!response.ok) throw new Error(`${path} failed with ${response.status}`)
        return response.json().catch(() => ({}))
      }

      const readStateFlusher = createReadStateFlusher({
        send: (roomId, messageId) => post('/api/v1/users/me/read-state', {
          room_id: roomId,
          last_read_message_id: messageId
        })
      })

      const getDb = (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        return instanceContext?.storage?.open?.(userId) ?? null
      }

      /**
       * SQLite-backed storage when the platform driver is available, else null
       * (Node unit tests and any environment without a native backend fall
       * back to the legacy key/value store).
       */
      const getSqlite = async (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        if (typeof instanceContext?.storage?.openSqlite !== 'function') return null
        try {
          return await instanceContext.storage.openSqlite(userId)
        } catch {
          return null
        }
      }

      const toLocalMessage = (row) => ({
        id: row.id,
        roomId: row.room_id,
        content: row.content,
        sourceExtId: row.speaker,
        createdAt: row.created_at
      })

      const toLocalRow = (entry) => ({
        id: entry.id,
        room_id: entry.roomId,
        speaker: entry.sourceExtId ?? 'core.chat',
        content: entry.content,
        content_type: 'text',
        created_at: entry.createdAt
      })

      const toRoom = (row) => ({
        id: row.room_id,
        name: row.name,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })

      const decodeBase64Url = (value) => {
        let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
      }

      const roomSecretsKey = async (instanceContext) => {
        const exportKey = await instanceContext?.secureStorage?.get?.('derived:identity_private_key')
        if (!exportKey) return null
        const bytes = typeof exportKey === 'string' ? decodeBase64Url(exportKey) : new Uint8Array(exportKey)
        return instanceContext?.auth?.roomSecretsKey?.(bytes) ?? null
      }

      /**
       * Creates the room's RMK, stores it encrypted at rest and returns the
       * encrypted metadata columns for the room row.
       */
      const ensureRoomSecrets = async (instanceContext, sqlite, room) => {
        const rmk = generateRmk()
        const key = await roomSecretsKey(instanceContext)
        const metadata = await encryptRoomMetadata(rmk, {
          name: room.name,
          created_by: instanceContext?.auth?.session?.()?.user_id ?? null
        })
        const metadataBlob = new TextEncoder().encode(JSON.stringify(metadata))

        if (key) {
          const sealed = await encryptJson(key, bytesToBase64Url(rmk))
          await sqlite.repos.roomSecrets.upsert({
            room_id: room.id,
            rmk_encrypted: new TextEncoder().encode(JSON.stringify(sealed)),
            created_at: Date.now()
          })
        }
        return { metadata_blob: metadataBlob, metadata_version: 1 }
      }

      const parseRoomKey = (text) => {
        if (typeof text !== 'string' || !text.includes('room-key')) return null
        try {
          const parsed = JSON.parse(text)
          if (parsed?.type === 'room-key' && typeof parsed.rmk === 'string') return parsed
        } catch {}
        return null
      }

      /** Stores a room-key message's RMK; returns true when it was one. */
      const handleRoomKey = async (instanceContext, roomId, plaintext) => {
        const roomKey = parseRoomKey(plaintext)
        if (!roomKey) return false
        await storeRoomKey(instanceContext, roomId, roomKey)
        return true
      }

      /** Stores a received RMK encrypted at rest; returns true when stored. */
      const storeRoomKey = async (instanceContext, roomId, roomKey) => {
        const sqlite = await getSqlite(instanceContext)
        const key = await roomSecretsKey(instanceContext)
        if (!sqlite || !key) return false
        const sealed = await encryptJson(key, roomKey.rmk)
        await sqlite.repos.roomSecrets.upsert({
          room_id: roomId,
          rmk_encrypted: new TextEncoder().encode(JSON.stringify(sealed)),
          created_at: Date.now()
        })
        return true
      }

      const openRoomSecretsKey = async (instanceContext, secret) => {
        const key = await roomSecretsKey(instanceContext)
        if (!key || !secret?.rmk_encrypted) return null
        const sealed = JSON.parse(new TextDecoder().decode(secret.rmk_encrypted))
        const encoded = await decryptJson(key, sealed)
        return typeof encoded === 'string' ? decodeBase64Url(encoded) : new Uint8Array(encoded)
      }

      /** Re-decrypts a room's metadata and updates its local display name. */
      const refreshRoomMetadata = async (instanceContext, sqlite, roomId) => {
        try {
          const secret = await sqlite.repos.roomSecrets.get(roomId)
          const row = await sqlite.repos.rooms.get(roomId)
          if (!secret || !row?.metadata_blob) return false
          const rmk = await openRoomSecretsKey(instanceContext, secret)
          if (!rmk) return false
          const metadata = await decryptRoomMetadata(
            rmk,
            JSON.parse(new TextDecoder().decode(row.metadata_blob))
          )
          if (metadata?.name) {
            await sqlite.driver.run('UPDATE rooms SET name = ? WHERE room_id = ?', [metadata.name, roomId])
          }
          return true
        } catch {
          return false
        }
      }

      const toRoomRow = (room) => ({
        room_id: room.id,
        name: room.name ?? null,
        created_at: room.createdAt ?? Date.now(),
        updated_at: room.updatedAt ?? room.createdAt ?? Date.now()
      })

      const textBytes = (value) => new TextEncoder().encode(value ?? '')

      const toMessageRow = (msg) => ({
        message_id: msg.id,
        room_id: msg.roomId,
        sender_id: msg.senderId ?? msg.sender ?? 'member',
        sender_type: 'user',
        epoch: msg.epoch ?? 0,
        seq: msg.seq ?? 0,
        content_type: 'text',
        ciphertext: textBytes(msg.plaintext),
        plaintext: msg.plaintext ?? null,
        reply_to: typeof msg.replyTo === 'object' ? (msg.replyTo?.id ?? null) : (msg.replyTo ?? null),
        edit_of: msg.editOf ?? null,
        edit_sequence: msg.editSequence ?? 0,
        send_state: msg.sendState ?? 'sent',
        created_at: msg.createdAt ?? Date.now(),
        edited_at: msg.editedAt ?? null,
        deleted_at: msg.deleted ? Date.now() : null,
        expires_at: msg.expiresAt ?? null
      })

      const toAttachmentRow = (meta) => ({
        attachment_id: meta.id,
        message_id: meta.messageId ?? '',
        room_id: meta.roomId ?? '',
        file_id: meta.serverAttachmentId ?? meta.id,
        thumbnail_file_id: meta.thumbnailFileId ?? null,
        file_size: meta.size ?? 0,
        padded_size: meta.paddedSize ?? meta.size ?? 0,
        content_type: meta.mimeType ?? 'application/octet-stream',
        file_name: meta.name ?? null,
        encryption_key: meta.inputKey ? textBytes(meta.inputKey) : null,
        encryption_salt: null,
        downloaded_at: meta.downloadedAt ?? null
      })

      const toAttachmentMeta = (row) => ({
        id: row.attachment_id,
        serverAttachmentId: row.file_id,
        name: row.file_name,
        mimeType: row.content_type,
        size: row.file_size,
        paddedSize: row.padded_size,
        originalPlaintextSize: row.file_size,
        encryptedSize: row.padded_size + 56 + 16 * Math.ceil(row.padded_size / 16384),
        inputKey: row.encryption_key ? new TextDecoder().decode(row.encryption_key) : null,
        encrypted: true,
        roomId: row.room_id,
        createdAt: row.downloaded_at ?? Date.now()
      })

      const aggregateReactions = (rows, me, excluded = new Set()) => {
        const grouped = new Map()
        for (const reaction of rows) {
          if (reaction.deleted_at != null) continue
          if (excluded.has(reaction.sender_id)) continue
          const entry = grouped.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, byMe: false }
          entry.count += 1
          if (me && reaction.sender_id === me) entry.byMe = true
          grouped.set(reaction.emoji, entry)
        }
        return [...grouped.values()]
      }

      const toMessage = (row, allRows, attachmentRows, reactionRows, me, excluded = new Set()) => {
        const attachment = attachmentRows.find((item) => item.message_id === row.message_id)
        const original = row.reply_to ? allRows.find((item) => item.message_id === row.reply_to) : null
        return {
          id: row.message_id,
          roomId: row.room_id,
          plaintext: row.plaintext ?? '',
          sendState: row.send_state,
          sender: row.sender_id,
          replyTo: row.reply_to
            ? {
                id: row.reply_to,
                sender: original?.sender_id ?? 'Member',
                plaintext: original?.plaintext ?? ''
              }
            : null,
          attachment: attachment ? toAttachmentMeta(attachment) : null,
          edited: row.edited_at != null,
          editedAt: row.edited_at ?? null,
          reactions: aggregateReactions(
            reactionRows.filter((item) => item.message_id === row.message_id),
            me,
            excluded
          ),
          createdAt: row.created_at,
          expiresAt: row.expires_at ?? null,
          deleted: row.deleted_at != null
        }
      }

      /** Explicitly mirrors one message into SQLite; never throws. */
      const mirrorMessage = async (instanceContext, msg) => {
        const sqlite = await getSqlite(instanceContext)
        if (!sqlite) return null
        try {
          if (msg.roomId) {
            await sqlite.driver.run(
              'INSERT INTO rooms (room_id, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT (room_id) DO NOTHING',
              [msg.roomId, msg.createdAt ?? Date.now(), msg.createdAt ?? Date.now()]
            )
          }
          await sqlite.repos.messages.upsert(toMessageRow(msg))
        } catch {}
        return sqlite
      }

      /** Mirrors one reaction row (server identity when known). */
      const mirrorReaction = async (instanceContext, { id, roomId, messageId, senderId, emoji, createdAt }) => {
        const sqlite = await getSqlite(instanceContext)
        if (!sqlite || !messageId || !emoji) return null
        try {
          await sqlite.repos.reactions.upsert({
            reaction_id: id,
            room_id: roomId ?? '',
            message_id: messageId,
            sender_id: senderId ?? 'member',
            emoji,
            created_at: createdAt ?? Date.now()
          })
        } catch {}
        return sqlite
      }

      /**
       * Makes the server id canonical for a delivered message (option 1):
       * children are re-pointed inside a deferred-FK transaction, then the
       * temporary row is removed.
       */
      const promoteMessageId = async (instanceContext, localId, serverId) => {
        const sqlite = await getSqlite(instanceContext)
        if (!sqlite || !serverId || serverId === localId) return
        try {
          await sqlite.driver.transaction(async () => {
            await sqlite.driver.exec('PRAGMA defer_foreign_keys = ON')
            const existing = await sqlite.driver.all('SELECT message_id FROM messages WHERE message_id = ?', [serverId])
            if (existing.length) {
              await sqlite.driver.run('DELETE FROM messages WHERE message_id = ?', [localId])
              return
            }
            await sqlite.driver.run('UPDATE messages SET message_id = ? WHERE message_id = ?', [serverId, localId])
            await sqlite.driver.run('UPDATE attachments SET message_id = ? WHERE message_id = ?', [serverId, localId])
            await sqlite.driver.run('UPDATE reactions SET message_id = ? WHERE message_id = ?', [serverId, localId])
            await sqlite.driver.run("UPDATE messages SET send_state = 'sent' WHERE message_id = ?", [serverId])
          })
        } catch {}
      }

      const notifyLocal = (roomId) => {
        for (const cb of localListeners) cb(roomId)
      }

      const notifyRooms = () => {
        for (const cb of roomListeners) cb()
      }

      return (instanceContext) => {
        let lastRoomId = instanceContext?.router?.getRoute?.()?.id ?? null
        instanceContext?.router?.subscribe?.((route) => {
          const roomId = route?.id ?? null
          if (lastRoomId && lastRoomId !== roomId) readStateFlusher.flush(lastRoomId)
          lastRoomId = roomId
        })
        instanceContext?.lifecycle?.onBackground?.(() => { readStateFlusher.flushAll() })

        return {
        async listRooms() {
          const db = getDb(instanceContext)
          const sqlite = await getSqlite(instanceContext)
          const token = getToken()
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const res = await fetch('/api/v1/rooms', { headers: { authorization: `Bearer ${token}` } })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                const remoteRooms = Array.isArray(body) ? body : (body.rooms ?? [])
                for (const r of remoteRooms) {
                  if (!r?.id) continue
                  if (sqlite) {
                    // Atomic merge: a concurrent writer must not have its name
                    // cleared by a stale read of the remote room.
                    const now = Date.now()
                    await sqlite.driver.run(
                      `INSERT INTO rooms (room_id, name, created_at, updated_at)
                       VALUES (?, ?, ?, ?)
                       ON CONFLICT (room_id) DO UPDATE SET
                         name = COALESCE(excluded.name, rooms.name),
                         updated_at = MAX(rooms.updated_at, excluded.updated_at)`,
                      [r.id, r.name ?? null, r.created_at ? Date.parse(r.created_at) || now : now, now]
                    )
                  } else if (db && typeof db.put === 'function') {
                    const existing = typeof db.get === 'function' ? await db.get('rooms', r.id) : null
                    const merged = { ...(existing || {}), ...r }
                    if (!merged.name && existing?.name) merged.name = existing.name
                    if (!merged.createdAt) merged.createdAt = existing?.createdAt ?? Date.now()
                    await db.put('rooms', r.id, merged)
                  }
                }
              }
            } catch {}
          }
          if (sqlite) {
            const all = (await sqlite.repos.rooms.all()).map(toRoom)
            return all.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
          }
          if (db && typeof db.getAll === 'function') {
            const all = await db.getAll('rooms')
            return all.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
          }
          return []
        },

        async createRoom(name = 'New Room') {
          const trimmed = String(name || 'New Room').trim()
          const db = getDb(instanceContext)
          const token = getToken()
          let room = null

          if (token && typeof globalThis.fetch === 'function') {
            try {
              const res = await post('/api/v1/rooms', { name: trimmed })
              room = {
                ...res,
                id: res.id ?? `room-${Date.now()}`,
                name: res.name || trimmed,
                createdAt: Date.now()
              }
            } catch {}
          }

          if (!room) {
            room = {
              id: `room-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: trimmed,
              createdAt: Date.now()
            }
          }

          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            const metadata = await ensureRoomSecrets(instanceContext, sqlite, room)
            await sqlite.repos.rooms.upsert({ ...toRoomRow(room), ...metadata })
          } else if (db && typeof db.put === 'function') {
            await db.put('rooms', room.id, room)
          }
          notifyRooms()
          return room
        },

        /** Sends the room's RMK to the group as an MLS-encrypted message. */
        async shareRoomKey(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const secret = await sqlite.repos.roomSecrets.get(roomId)
          if (!secret) return false
          const rmk = await openRoomSecretsKey(instanceContext, secret)
          const mls = instanceContext?.crypto?.mls?.()
          if (!rmk || !mls?.hasGroup(roomId)) return false

          const sealed = await mls.encryptMessage(
            roomId,
            JSON.stringify({ type: 'room-key', version: 1, rmk: bytesToBase64Url(rmk) })
          )
          const token = getToken()
          let clientId = null
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const devRes = await fetch('/api/v1/users/me/devices', {
                headers: { authorization: `Bearer ${token}` }
              })
              if (devRes.ok) {
                const devBody = await devRes.json().catch(() => ({}))
                clientId = devBody.devices?.[0]?.client_id ?? null
              }
            } catch {}
          }
          await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
            sender_client_id: clientId ?? 'client-web',
            epoch: sealed.epoch ?? 0,
            content_type: 'application',
            ciphertext: sealed.ciphertext
          })
          return true
        },

        /** Decrypts a room's metadata (name, avatar, description) from its RMK. */
        async roomMetadata(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return null
          const secret = await sqlite.repos.roomSecrets.get(roomId)
          const row = await sqlite.repos.rooms.get(roomId)
          if (!secret || !row?.metadata_blob) return null
          const rmk = await openRoomSecretsKey(instanceContext, secret)
          if (!rmk) return null
          return decryptRoomMetadata(rmk, JSON.parse(new TextDecoder().decode(row.metadata_blob)))
        },

        onRoomsChange(callback, signal) {
          roomListeners.add(callback)
          const unsub = () => roomListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async listMessages(roomId, options = {}) {
          const excluded = new Set(options.excludeSenders ?? [])
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            const me = instanceContext?.auth?.session?.()?.user_id ?? null
            const [rows, attachmentRows, reactionRows] = await Promise.all([
              sqlite.repos.messages.all(),
              sqlite.repos.attachments.all(),
              sqlite.repos.reactions.all()
            ])
            const roomRows = rows
              .filter((row) => row.room_id === roomId)
              .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))

            // Decrypt history once and cache the plaintext back into the row.
            const roomKeyIds = new Set()
            const mls = instanceContext?.crypto?.mls?.()
            if (mls?.hasGroup(roomId)) {
              for (const row of roomRows) {
                if (row.plaintext != null || !row.ciphertext) continue
                try {
                  const decrypted = await mls.decryptMessage(roomId, row.ciphertext)
                  if (decrypted?.plaintext) {
                    const isRoomKey = await handleRoomKey(instanceContext, roomId, decrypted.plaintext)
                    // Room-key messages are protocol payloads, not chat bubbles.
                    if (isRoomKey) roomKeyIds.add(row.message_id)
                    row.plaintext = isRoomKey ? '' : decrypted.plaintext
                    await sqlite.driver.run(
                      'UPDATE messages SET plaintext = ? WHERE message_id = ?',
                      [row.plaintext, row.message_id]
                    )
                    if (isRoomKey) await refreshRoomMetadata(instanceContext, sqlite, roomId)
                  }
                } catch {}
              }
            }

            return roomRows
              .filter((row) => !excluded.has(row.sender_id))
              .filter((row) => !roomKeyIds.has(row.message_id))
              .map((row) => toMessage(row, rows, attachmentRows, reactionRows, me, excluded))
          }
          const db = getDb(instanceContext)
          if (!db || typeof db.getAll !== 'function') return []
          const all = await db.getAll('messages')
          return all
            .filter((m) => m && m.roomId === roomId)
            .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        },

        async send(roomId, plaintext, opts = {}) {
          const msg = {
            id: opts.id ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            roomId,
            plaintext,
            sendState: 'sending',
            sender: opts.sender ?? 'You',
            replyTo: opts.replyTo ?? null,
            attachment: opts.attachment ?? null,
            edited: false,
            reactions: [],
            createdAt: Date.now()
          }

          const db = getDb(instanceContext)
          if (db && typeof db.put === 'function') {
            await db.put('messages', msg.id, msg)
          }
          await mirrorMessage(instanceContext, msg)

          if (opts.attachment?.id) {
            const sqlite = await getSqlite(instanceContext)
            try {
              // The attachment is linked to its message only once the message
              // exists: attachments.message_id is NOT NULL with a foreign key.
              await sqlite?.repos.attachments.upsert(toAttachmentRow({
                ...opts.attachment,
                messageId: msg.id
              }))
            } catch {}
          }

          for (const cb of messageListeners) cb(msg)

          // Encrypt via ts-mls if group state exists and post to server when authenticated
          const token = getToken()
          if (token && opts.dispatch !== false && typeof globalThis.fetch === 'function') {
            try {
              const authHeaders = { authorization: `Bearer ${token}` }
              let clientId = opts.clientId ?? null
              if (!clientId) {
                const devRes = await fetch('/api/v1/users/me/devices', { headers: authHeaders })
                if (devRes.ok) {
                  const devBody = await devRes.json().catch(() => ({}))
                  clientId = devBody.devices?.[0]?.client_id ?? null
                }
              }

              const mls = instanceContext?.crypto?.mls?.()
              if (!mls?.hasGroup(roomId)) {
                // Never send plaintext: try to create the room group first.
                try {
                  await instanceContext?.crypto?.mlsSync?.createRoomGroup?.(
                    roomId,
                    instanceContext?.auth?.session?.()?.user_id ?? 'anon'
                  )
                } catch {}
              }
              if (!mls?.hasGroup(roomId)) {
                throw new Error('MLS group unavailable for this room')
              }
              const sealed = await mls.encryptMessage(roomId, plaintext)
              const ciphertext = sealed.ciphertext
              const epoch = sealed.epoch
              const res = await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
                sender_client_id: clientId ?? 'client-web',
                epoch,
                content_type: 'application',
                ciphertext
              })
              if (res?.message_id) {
                const localId = msg.id
                msg.serverMessageId = res.message_id
                msg.sendState = 'sent'
                if (db && typeof db.put === 'function') {
                  if (typeof db.delete === 'function' && res.message_id !== localId) {
                    await db.delete('messages', localId)
                  }
                  await db.put('messages', res.message_id, { ...msg, id: res.message_id })
                }
                await promoteMessageId(instanceContext, localId, res.message_id)
                msg.id = res.message_id
                for (const cb of messageListeners) cb(msg)
              }
            } catch {
              instanceContext?.outbox?.enqueue?.({ id: msg.id, roomId, plaintext })
            }
          }

          return msg
        },

        async updateMessage(roomId, messageId, nextPlaintext) {
          const db = getDb(instanceContext)
          if (!db || typeof db.get !== 'function') return null
          const existing = await db.get('messages', messageId)
          if (!existing) return null
          const updated = { ...existing, plaintext: nextPlaintext, edited: true, editedAt: Date.now() }
          await db.put('messages', messageId, updated)
          await mirrorMessage(instanceContext, updated)
          for (const cb of messageListeners) cb(updated)

          const token = getToken()
          if (token && updated.serverMessageId && typeof globalThis.fetch === 'function') {
            try {
              const bytes = new TextEncoder().encode(nextPlaintext)
              const b64url = btoa(String.fromCharCode(...bytes))
                .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
              await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(updated.serverMessageId)}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ ciphertext: b64url, content_type: 'application' })
              })
            } catch {}
          }
          return updated
        },

        async toggleReaction(roomId, messageId, emoji) {
          const db = getDb(instanceContext)
          if (!db || typeof db.get !== 'function') return null
          const existing = await db.get('messages', messageId)
          if (!existing) return null
          const reactions = Array.isArray(existing.reactions) ? [...existing.reactions] : []
          const idx = reactions.findIndex((r) => r.emoji === emoji)
          if (idx >= 0) {
            if (reactions[idx].byMe) {
              if (reactions[idx].count <= 1) reactions.splice(idx, 1)
              else reactions[idx] = { ...reactions[idx], count: reactions[idx].count - 1, byMe: false }
            } else {
              reactions[idx] = { ...reactions[idx], count: reactions[idx].count + 1, byMe: true }
            }
          } else {
            reactions.push({ emoji, count: 1, byMe: true })
          }
          const updated = { ...existing, reactions }
          await db.put('messages', messageId, updated)
          await mirrorMessage(instanceContext, updated)
          for (const cb of messageListeners) cb(updated)

          const token = getToken()
          const me = instanceContext?.auth?.session?.()?.user_id ?? 'you'
          const own = reactions.find((reaction) => reaction.emoji === emoji && reaction.byMe)
          let reactionId = `local:${messageId}:${emoji}:${me}`

          if (token && updated.serverMessageId && typeof globalThis.fetch === 'function') {
            try {
              const res = await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(updated.serverMessageId)}/reactions`, { emoji })
              if (res?.id) reactionId = res.id
            } catch {}
          }

          if (own) {
            await mirrorReaction(instanceContext, {
              id: reactionId,
              roomId,
              messageId: updated.serverMessageId ?? messageId,
              senderId: me,
              emoji
            })
          } else {
            const sqlite = await getSqlite(instanceContext)
            await sqlite?.driver
              .run('DELETE FROM reactions WHERE message_id = ? AND emoji = ? AND sender_id = ?', [updated.serverMessageId ?? messageId, emoji, me])
              .catch(() => {})
          }
          return updated
        },

        onMessage(callback, signal) {
          messageListeners.add(callback)
          const unsub = () => messageListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /**
         * Wire live Sockudo realtime events into per-user IndexedDB and message listeners,
         * and run boot delta sync + outbox flush.
         */
        startRealtime(signal) {
          const sock = instanceContext?.socket
          if (!sock || typeof sock.on !== 'function') return () => {}

          const decodePayloadText = async (roomId, ciphertext) => {
            if (typeof ciphertext !== 'string' || !ciphertext) return ''
            try {
              await instanceContext?.crypto?.mlsSync?.restoreRoomGroup?.(roomId)
            } catch {}
            const mls = instanceContext?.crypto?.mls?.()
            if (mls && mls.hasGroup(roomId)) {
              try {
                const res = await mls.decryptMessage(roomId, ciphertext)
                if (typeof res?.plaintext === 'string') return res.plaintext
              } catch {}
              // The room is MLS-encrypted: never render the raw payload.
              return '[Unable to decrypt]'
            }
            try {
              let b64 = ciphertext.replace(/-/g, '+').replace(/_/g, '/')
              while (b64.length % 4 !== 0) b64 += '='
              return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))
            } catch {
              return ciphertext
            }
          }

          const unsubs = []
          let welcomeTimer = null

          unsubs.push(sock.on('message.new', async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const msgId = payload?.message_id ?? payload?.id
            if (!roomId || !msgId) return
            const db = getDb(instanceContext)
            if (!db || typeof db.put !== 'function') return
            const existing = await db.get('messages', msgId)
            if (existing) return
            const plaintext = payload.plaintext ?? await decodePayloadText(roomId, payload.ciphertext)

            // Room Metadata Key delivery: store it, never render it as a message.
            if (await handleRoomKey(instanceContext, roomId, plaintext)) return

            const msg = {
              id: msgId,
              serverMessageId: msgId,
              roomId,
              plaintext,
              sendState: 'sent',
              sender: payload.sender ?? payload.sender_id ?? 'Member',
              edited: false,
              reactions: Array.isArray(payload.reactions) ? payload.reactions : [],
              createdAt: payload.created_at ? Date.parse(payload.created_at) : Date.now()
            }
            await db.put('messages', msg.id, msg)
            await mirrorMessage(instanceContext, msg)
            for (const cb of messageListeners) cb(msg)
          }, signal))

          unsubs.push(sock.on('message.edited', async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const msgId = payload?.message_id ?? payload?.id
            if (!roomId || !msgId) return
            const db = getDb(instanceContext)
            if (!db || typeof db.get !== 'function') return
            const existing = await db.get('messages', msgId)
            if (!existing) return
            const plaintext = payload.plaintext ?? await decodePayloadText(roomId, payload.ciphertext)
            const updated = { ...existing, plaintext, edited: true, editedAt: Date.now() }
            await db.put('messages', msgId, updated)
            await mirrorMessage(instanceContext, updated)
            for (const cb of messageListeners) cb(updated)
          }, signal))

          unsubs.push(sock.on('message.deleted', async (payload) => {
            const msgId = payload?.message_id ?? payload?.id
            if (!msgId) return
            const db = getDb(instanceContext)
            if (!db || typeof db.delete !== 'function') return
            await db.delete('messages', msgId)
            const sqlite = await getSqlite(instanceContext)
            await sqlite?.repos.messages.remove(msgId).catch(() => {})
            for (const cb of messageListeners) cb({ id: msgId, deleted: true })
          }, signal))

          unsubs.push(sock.on('reaction.added', async (payload) => {
            const msgId = payload?.message_id ?? payload?.id
            const emoji = payload?.emoji
            if (!msgId || !emoji) return
            const db = getDb(instanceContext)
            if (!db || typeof db.get !== 'function') return
            const existing = await db.get('messages', msgId)
            if (!existing) return
            const reactions = Array.isArray(existing.reactions) ? [...existing.reactions] : []
            const idx = reactions.findIndex((r) => r.emoji === emoji)
            if (idx >= 0) reactions[idx] = { ...reactions[idx], count: reactions[idx].count + 1 }
            else reactions.push({ emoji, count: 1, byMe: false })
            const updated = { ...existing, reactions }
            await db.put('messages', msgId, updated)
            await mirrorMessage(instanceContext, updated)
            await mirrorReaction(instanceContext, {
              id: payload.id ?? `remote:${msgId}:${emoji}:${payload.sender_user_id ?? 'member'}`,
              roomId: payload.room_id ?? updated.roomId,
              messageId: msgId,
              senderId: payload.sender_user_id ?? payload.user_id ?? 'member',
              emoji: payload.reaction ?? emoji,
              createdAt: payload.created_at ? Date.parse(payload.created_at) : Date.now()
            })
            for (const cb of messageListeners) cb(updated)
          }, signal))

          unsubs.push(sock.on('epoch.updated', async () => {
            try { await instanceContext?.sync?.sync?.() } catch {}
          }, signal))

          // Kick off initial delta sync + outbox flush when authenticated
          const userId = instanceContext?.auth?.session?.()?.user_id
          if (userId) {
            sock.subscribeUser?.(userId)
            Promise.resolve(sock.connect?.()).catch(() => {})
            Promise.resolve(instanceContext?.sync?.sync?.()).catch(() => {})
            Promise.resolve(instanceContext?.outbox?.flush?.(async (item) => {
              await this.send(item.roomId, item.plaintext, { id: item.id })
            })).catch(() => {})

            // Publish device key packages and join any pending MLS welcomes.
            const pollWelcomes = () => Promise
              .resolve(instanceContext?.crypto?.mlsSync?.pollWelcomes?.())
              .catch(() => {})
            Promise.resolve((async () => {
              const { getClientId } = await import('../lib/auth/client-id.js')
              await instanceContext?.crypto?.mlsSync?.ensureKeyPackages?.({ clientId: getClientId() })
              await pollWelcomes()
            })()).catch(() => {})

            // Welcomes can arrive at any time: poll periodically and on the
            // server's ping event.
            welcomeTimer = setInterval(() => { pollWelcomes() }, 60_000)
            welcomeTimer?.unref?.()
            unsubs.push(sock.on('mls.welcome_ready', () => { pollWelcomes() }, signal))
          }

          return () => {
            if (welcomeTimer) clearInterval(welcomeTimer)
            welcomeTimer = null
            for (const unsub of unsubs) {
              if (typeof unsub === 'function') unsub()
            }
          }
        },

        // Local messages (V2-39: hard-delete individual dismiss + room bulk clear)
        async listLocal(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            const rows = await sqlite.repos.localMessages.all()
            return rows
              .filter((row) => row.room_id === roomId)
              .map(toLocalMessage)
              .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
          }
          const db = getDb(instanceContext)
          if (!db || typeof db.getAll !== 'function') return []
          const all = await db.getAll('local_messages')
          return all
            .filter((m) => m && m.roomId === roomId)
            .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        },

        async addLocal(roomId, content, sourceExtId = 'core.chat') {
          const entry = {
            id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            roomId,
            content,
            sourceExtId,
            createdAt: Date.now()
          }
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            await sqlite.repos.localMessages.upsert(toLocalRow(entry))
          } else {
            const db = getDb(instanceContext)
            if (db && typeof db.put === 'function') {
              await db.put('local_messages', entry.id, entry)
            }
          }
          notifyLocal(roomId)
          return entry
        },

        async dismissLocal(messageId, roomId = null) {
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            await sqlite.repos.localMessages.remove(messageId)
          } else {
            const db = getDb(instanceContext)
            if (db && typeof db.delete === 'function') {
              await db.delete('local_messages', messageId)
            }
          }
          notifyLocal(roomId)
        },

        async clearLocal(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            const rows = await sqlite.repos.localMessages.all()
            for (const row of rows) {
              if (row.room_id === roomId) {
                await sqlite.repos.localMessages.remove(row.id)
              }
            }
          } else {
            const db = getDb(instanceContext)
            if (db && typeof db.getAll === 'function' && typeof db.delete === 'function') {
              const all = await db.getAll('local_messages')
              for (const m of all) {
                if (m && m.roomId === roomId) {
                  await db.delete('local_messages', m.id)
                }
              }
            }
          }
          notifyLocal(roomId)
        },

        onLocalChange(callback, signal) {
          localListeners.add(callback)
          const unsub = () => localListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async uploadAttachment(roomId, file) {
          const db = getDb(instanceContext)
          const bytes = new Uint8Array(await file.arrayBuffer())
          const encrypted = await encryptAttachment(bytes, { roomId })
          const token = getToken()
          let serverAttachmentId = null

          if (token && typeof globalThis.fetch === 'function') {
            try {
              const form = buildUploadForm(encrypted, file)
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/attachments`, {
                method: 'POST',
                headers: { authorization: `Bearer ${token}` },
                body: form
              })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                serverAttachmentId = body.id ?? encrypted.fileId
              }
            } catch {}
          }

          const id = serverAttachmentId ?? `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          const meta = {
            id,
            serverAttachmentId,
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            size: file.size ?? bytes.byteLength,
            paddedSize: encrypted.paddedSize,
            encryptedSize: encrypted.encryptedSize,
            originalPlaintextSize: encrypted.originalPlaintextSize,
            inputKey: bytesToBase64Url(encrypted.inputKey),
            encrypted: true,
            roomId,
            sender: 'You',
            createdAt: Date.now()
          }

          blobCache.put(id, bytes, meta.mimeType)
          if (db && typeof db.put === 'function') await db.put('attachments', id, meta)

          return meta
        },

        async downloadAttachment(meta, opts = {}) {
          const token = getToken()
          const cached = opts.forceRemote ? null : blobCache.get(meta?.id)
          if (cached) {
            return { bytes: cached, status: 200, contentRange: null }
          }

          if (meta?.serverAttachmentId && token && typeof globalThis.fetch === 'function') {
            const endByte = Math.max(0, (meta.encryptedSize ?? 65536) - 1)
            const res = await downloadRange(meta.serverAttachmentId, 0, endByte, token)
            if (res.ok) {
              const ciphertext = new Uint8Array(await res.arrayBuffer())
              const bytes = meta.inputKey
                ? await decryptAttachment(ciphertext, {
                    inputKey: meta.inputKey,
                    originalPlaintextSize: meta.originalPlaintextSize,
                    purpose: meta.purpose ?? 'message',
                    roomId: meta.roomId ?? ''
                  })
                : ciphertext
              blobCache.put(meta.id, bytes, meta.mimeType)
              return { bytes, status: res.status, contentRange: res.headers.get('content-range') }
            }
          }

          const fallback = blobCache.get(meta.id)
          return { bytes: fallback, status: fallback ? 200 : 404, contentRange: null }
        },

        /** Advances locally at once; the server call is debounced per room. */
        readState: async (roomId, lastReadMessageId) => {
          const sqlite = await getSqlite(instanceContext)
          try {
            await sqlite?.repos.readState.upsert({
              room_id: roomId,
              last_read_message_id: lastReadMessageId,
              updated_at: Date.now()
            })
          } catch {}
          readStateFlusher.push(roomId, lastReadMessageId)
          return true
        },

        react: (messageId, emoji) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }),
        reply: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reply`, { text }),
        editMessage: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}`, { text }),
        setDisappearingTimer: (roomId, seconds) => post(`/api/v1/rooms/${encodeURIComponent(roomId)}/retention`, { seconds }),

        linkPreview: (url, publicKey) => seal({ url }, publicKey, 'link-preview-v1'),
        extensionProxy: (payload, publicKey) => seal(payload, publicKey, 'extension-proxy-v1')
        }
      }
    }
  }
})
