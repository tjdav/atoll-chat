import { definePlugin } from 'coralite'

/** Level 2, position 17 — messaging features facade backed by storage, MLS crypto, and outbox. */
export default definePlugin({
  name: 'chat',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ rooms: () => [] })
  },
  client: {
    context: async (_pluginContext) => {
      // Serialized context: event names are imported at runtime (no outer scope).
      const { SOCKET_EVENTS } = await import('../lib/realtime/events.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const { getClientId: readClientId } = await import('../lib/auth/client-id.js')
      let cachedClientId = null
      const localClientId = () => cachedClientId ??= readClientId()
      const { seal } = await import('../lib/x25519-envelope.js')
      const { encryptNotificationPreview } = await import('../lib/notifications/preview.js')
      const { buildMessagePreviewPayload } = await import('../lib/notifications/message-preview.js')
      const { blobCache } = await import('../lib/blob-cache.js')
      const {
        cacheAttachmentThumbnail,
        cachedAttachmentThumbnail,
        cachedAttachmentThumbnailUrl,
        removeAttachmentThumbnail
      } = await import('../lib/attachment-thumbnail-cache.js')
      const { dataUrlToBlob } = await import('../lib/media/data-url.js')
      const {
        encryptAttachment,
        decryptAttachment,
        buildUploadForm,
        downloadRange,
        bytesToBase64Url,
        requiredEncryptedEnd,
        selectAttachmentBuckets
      } = await import('../lib/c2sp.js')
      const { decodeMessage, encodeMessage, isEnvelope, normalizeAttachmentVariants, normalizeLinkPreview, normalizeSticker, normalizeVoice } = await import('../lib/chat/message-envelope.js')
      const { derivePublisherKeyPair, openRoomMessageCiphertext } = await import('../lib/bot/publisher-keys.js')
      const { verifyBotMessageSignature } = await import('../lib/bot/message-signature-verify.js')
      const { normalizeUserAvatarMeta } = await import('../lib/profile/avatar-meta.js')
      const { authorizeIncomingVideoVariants, mergeAttachmentVariantMetadata } = await import('../lib/media/video-renditions.js')
      const { loadUserAvatar } = await import('../lib/profile/user-avatar.js')
      const { normalizeMentions } = await import('../lib/chat/mentions.js')
      const { selectReplyAttachment } = await import('../lib/chat/reply-preview.js')
      const { currentRoomTheme, normalizeRoomTheme, roomThemePreferenceKey } = await import('../lib/chat/themes.js')
      const { expiresAtFor, partitionExpired } = await import('../lib/chat/disappearing.js')
      const { createReadStateFlusher } = await import('../lib/chat/read-state.js')
      const {
        generateRmk,
        encryptJson,
        decryptJson,
        encryptRoomMetadata,
        decryptRoomMetadata
      } = await import('../lib/crypto/rmk.js')
      const {
        decodeRoomEnvelope,
        encodeRoomEnvelopeBase64,
        encryptRoomHistoryCopy,
        decryptRoomHistoryCopy
      } = await import('../lib/crypto/room-history.js')
      const { fetchRoomMembers, displayNameFor, placeholderName } = await import('../lib/chat/room-members.js')
      const { resolveRoomTitle } = await import('../lib/chat/room-create.js')
      const { summarizeRoom } = await import('../lib/chat/room-summary.js')
      const messageListeners = new Set()
      const sendEventListeners = new Set()
      const outboundHandles = new Map()
      const outboundPendingAttachments = new Map()
      const pendingVideoVariantSources = new Map()
      const outboundStates = new Map()
      const outboundErrors = new Map()
      const outboundProgress = new Map()
      const outboundRoomStates = new Map()
      const outboundRoomListeners = new Set()
      let outboundEventChain = Promise.resolve()
      let outboundEventsWiredUserId = null
      // Last room the user was in, so returning to the rail reopens it.
      let lastVisitedRoomId = null
      let routerBound = false
      // Latest aggregate read receipt per room: { messageId, epoch, seq, count }.
      const readCounts = new Map()
      const readCountListeners = new Set()
      const localListeners = new Set()
      const roomListeners = new Set()
      const readStateListeners = new Set()
      const membershipListeners = new Set()
      const userAvatarListeners = new Set()
      const draftListeners = new Set()
      const profileListeners = new Set()
      const draftCache = new Map()
      const mlsControlProcessedCache = new Set()
      const attachmentRepairChecked = new Set()
      // Bot message metadata/profile caches: keyed by bot id; profiles are
      // mirrored to the `bots` SQLite table so deleted bots keep their names.
      const botProfileCache = new Map()
      const botKeyCache = new Map()
      const botProfileFetchAt = new Map()
      const roomCatchUpAt = new Map()
      const directPeerCache = new Map()
      const roomDefaultAvatarCache = new Map()
      // Last known role for the current user, per room (from /rooms payloads).
      const roomRoles = new Map()
      // Last server-reported room member count, used as a non-blocking fallback
      // for call previews when an event payload does not carry one.
      const roomMemberCounts = new Map()
      // Effective limits per room, from `/rooms` and single-room GETs.
      const roomLimits = new Map()
      // Per-room moderation override (`messenger`/`discord`), or null.
      const roomModeration = new Map()
      // Room disappearing timers for this page session; preferences persist them.
      const retentionTimers = new Map()
      const typingListeners = new Set()
      const { createTypingTracker } = await import('../lib/chat/typing.js')
      const typingTracker = createTypingTracker({
        onChange: (roomId, users) => {
          for (const callback of typingListeners) callback({ roomId, users })
        }
      })

      const getToken = () => getSessionToken()
      const UPLOAD_TIMEOUT_MS = 30_000
      const SEND_ATTEMPT_TIMEOUT_MS = 15_000
      const INTERRUPTED_UPLOAD_ERROR = 'Attachment upload was interrupted — remove and re-add the missing attachment.'

      const newLocalMessageId = () => {
        const uuid = globalThis.crypto?.randomUUID?.()
        if (uuid) return `msg-${uuid}`
        const bytes = new Uint8Array(16)
        if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
        else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
        return `msg-${Date.now()}-${hex}`
      }

      const canceledError = (message = 'Send canceled') => {
        const error = new Error(message)
        error.name = 'AbortError'
        return error
      }
      const timeoutError = (message = 'Request timed out') => {
        const error = new Error(message)
        error.name = 'TimeoutError'
        error.code = 'TIMEOUT'
        error.failureKind = 'transient'
        return error
      }
      /** Runs one outbound attempt with linked abort + timeout signals. */
      const runWithTimeout = async (task, {
        signal = null,
        timeoutMs,
        message = 'Request timed out',
        onTimeout = null,
        onAbort = null
      } = {}) => {
        const controller = new AbortController()
        let timeoutFailure = null
        let abortFailure = null
        let timer = null
        let rejectTimeout
        let rejectAbort
        const timeoutPromise = new Promise((_, reject) => { rejectTimeout = reject })
        const abortPromise = new Promise((_, reject) => { rejectAbort = reject })
        const handleAbort = () => {
          if (abortFailure) return
          abortFailure = canceledError()
          controller.abort(abortFailure)
          rejectAbort(abortFailure)
          try { onAbort?.(abortFailure) } catch {}
        }
        if (signal?.aborted) handleAbort()
        else signal?.addEventListener?.('abort', handleAbort, { once: true })
        if (!abortFailure && Number.isFinite(timeoutMs) && timeoutMs >= 0) {
          timer = setTimeout(() => {
            timeoutFailure = timeoutError(message)
            controller.abort(timeoutFailure)
            rejectTimeout(timeoutFailure)
            try { onTimeout?.(timeoutFailure) } catch {}
          }, timeoutMs)
        }
        try {
          if (abortFailure) throw abortFailure
          return await Promise.race([
            Promise.resolve().then(() => task(controller.signal)),
            timeoutPromise,
            abortPromise
          ])
        } catch (error) {
          if (abortFailure) throw abortFailure
          if (timeoutFailure) throw timeoutFailure
          throw error
        } finally {
          if (timer != null) clearTimeout(timer)
          signal?.removeEventListener?.('abort', handleAbort)
        }
      }

      const post = async (path, body, { signal = null } = {}) => {
        const token = getToken()
        const response = await fetch(path, {
          method: 'POST',
          headers: token
            ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
            : { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {})
        })
        if (!response.ok) {
          const error = new Error(`${path} failed with ${response.status}`)
          error.status = response.status
          throw error
        }
        return response.json().catch(() => ({}))
      }

      const classifySendFailure = (error) => {
        if (error?.failureKind === 'transient' || error?.failureKind === 'permanent') {
          return error.failureKind
        }
        const status = Number(error?.status)
        if (Number.isFinite(status) && status > 0) {
          return status >= 500 || status === 408 || status === 429 ? 'transient' : 'permanent'
        }
        const message = String(error?.message ?? '')
        if (/MLS group unavailable|cannot encrypt|not a member|too large|413|400|401|403|404|422/i.test(message)) {
          return 'permanent'
        }
        if (
          error?.name === 'TimeoutError' ||
          error?.code === 'TIMEOUT' ||
          error?.name === 'TypeError' ||
          error?.name === 'NetworkError' ||
          error?.code === 'NETWORK'
        ) {
          return 'transient'
        }
        return 'permanent'
      }

      /** Best-effort removal of a message accepted just after local discard. */
      const deleteLateServerMessage = (roomId, messageId) => {
        const token = getToken()
        if (!messageId || !token || typeof globalThis.fetch !== 'function') return
        void fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${token}` }
        }).catch(() => {})
      }

      const readStateFlusher = createReadStateFlusher({
        send: (roomId, messageId) => post('/api/v1/users/me/read-state', {
          room_id: roomId,
          last_read_message_id: messageId
        })
      })

      const userAvatarLoads = new Map()
      /** Downloads/decrypts one user avatar manifest, coalescing concurrent loads. */
      const loadUserAvatarUrl = (meta) => {
        const normalized = normalizeUserAvatarMeta(meta)
        const id = normalized?.serverAttachmentId ?? normalized?.id
        if (!id) return Promise.resolve('')
        const cached = blobCache.url(id)
        if (cached) return Promise.resolve(cached)
        if (userAvatarLoads.has(id)) return userAvatarLoads.get(id)
        const pending = loadUserAvatar(normalized, { token: getToken() })
          .then((url) => url || '')
          .catch(() => '')
          .finally(() => userAvatarLoads.delete(id))
        userAvatarLoads.set(id, pending)
        return pending
      }

      /**
       * Per-room privacy flags: an explicit room override wins over the global
       * setting; absent means follow the global setting.
       */
      const roomFlag = (ctx, roomId, key, globalSetting) => {
        const override = ctx.preferences.get(`room:${key}:${roomId}`)
        if (override != null) return Boolean(override)
        return ctx.settings.get(globalSetting) !== false
      }

      /**
       * SQLite-backed storage when the platform driver is available, else null
       * (Node unit tests and any environment without a native backend fall
       * back to the legacy key/value store).
       */
      const getSqlite = async (instanceContext) => {
        const userId = instanceContext.auth.session()?.user_id ?? '__anon__'
        return instanceContext.storage.openSqlite(userId)
      }

      const createLruMap = (limit) => {
        const map = new Map()
        return {
          get (key) {
            if (!map.has(key)) return null
            const value = map.get(key)
            map.delete(key)
            map.set(key, value)
            return value
          },
          set (key, value) {
            if (map.has(key)) map.delete(key)
            map.set(key, value)
            while (map.size > limit) map.delete(map.keys().next().value)
            return value
          },
          delete: (key) => map.delete(key),
          clear: () => map.clear(),
          get size () { return map.size }
        }
      }

      // Decrypted room secrets/metadata are session-memory only and cleared on
      // logout or account switch. They are bounded so large accounts stay small.
      const roomRmkCache = createLruMap(32)
      const roomMetadataCache = createLruMap(128)
      let cacheUserId = null
      let reconciledRoomNamesUserId = null
      const ensureUserCaches = (ctx) => {
        const userId = ctx.auth.session()?.user_id ?? '__anon__'
        if (cacheUserId === userId) return
        cacheUserId = userId
        reconciledRoomNamesUserId = null
        roomRmkCache.clear()
        roomMetadataCache.clear()
        roomDefaultAvatarCache.clear()
        directPeerCache.clear()
      }

      /**
       * Resolves the title the local viewer should see for a room. Direct
       * rooms and auto-named groups use their encrypted participant-name
       * snapshot; groups with custom names keep their shared name.
       */
      const roomDisplayNameForViewer = async (ctx, sqlite, roomId, metadata) => {
        if (!metadata) return ''
        if (!metadata.direct && !metadata.name_auto) return String(metadata.name ?? '').trim()
        const selfId = ctx.auth.session()?.user_id ?? null
        const session = ctx.auth.session()
        const selfNames = [
          ctx.storeActions.get('user')?.displayName,
          session?.displayName,
          session?.display_name
        ].filter(Boolean)
        const peerNames = {}
        const nicknames = {}
        try {
          const userRows = await sqlite?.repos?.users?.all?.() ?? []
          for (const row of userRows) {
            if (row?.user_id && row.display_name) peerNames[row.user_id] = row.display_name
          }
          const nicknameRows = await sqlite?.repos?.nicknames?.all?.() ?? []
          for (const row of nicknameRows) {
            if (row?.room_id === roomId && row.user_id && row.nickname) {
              nicknames[row.user_id] = row.nickname
            }
          }
        } catch {}
        return resolveRoomTitle({
          metadata,
          selfId,
          selfNames,
          peerNames,
          nicknames,
          peerIdHint: directPeerCache.get(roomId) ?? null,
          fallback: ctx.i18n.t('chat.unnamedRoom') ?? ''
        })
      }
      const invalidateRoomCaches = (ctx, roomId) => {
        ensureUserCaches(ctx)
        if (roomId) {
          roomRmkCache.delete(roomId)
          roomMetadataCache.delete(roomId)
        } else {
          roomRmkCache.clear()
          roomMetadataCache.clear()
        }
      }

      const loadRoomMessageRows = async (sqlite, roomId, mode = 'full') => {
        const repo = sqlite?.repos?.messages
        if (!repo || !roomId) return []
        try {
          if (mode === 'display' && typeof repo.listByRoomForDisplay === 'function') {
            return await repo.listByRoomForDisplay(roomId)
          }
          if (mode === 'undecrypted' && typeof repo.listUndecryptedByRoom === 'function') {
            return await repo.listUndecryptedByRoom(roomId)
          }
          if (mode === 'protocol' && typeof repo.listProtocolByRoom === 'function') {
            return await repo.listProtocolByRoom(roomId)
          }
          if (typeof repo.listByRoom === 'function') {
            return await repo.listByRoom(roomId)
          }
        } catch {}
        const rows = await repo.all().catch(() => [])
        const inRoom = rows.filter((row) => row.room_id === roomId)
        if (mode === 'undecrypted') {
          return inRoom.filter((row) => row.plaintext == null && row.deleted_at == null)
        }
        if (mode === 'protocol') {
          return inRoom.filter((row) =>
            row.deleted_at == null &&
            ['commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome'].includes(String(row.content_type ?? ''))
          )
        }
        if (mode === 'display') {
          return inRoom.map(({ ciphertext: _ciphertext, ...row }) => row)
        }
        return inRoom
      }

      const loadRoomAttachmentRows = async (sqlite, roomId, { preview = false } = {}) => {
        const repo = sqlite?.repos?.attachments
        if (!repo || !roomId) return []
        try {
          if (preview && typeof repo.listPreviewsByRoom === 'function') {
            return await repo.listPreviewsByRoom(roomId)
          }
          if (!preview && typeof repo.listByRoom === 'function') {
            return await repo.listByRoom(roomId)
          }
        } catch {}
        return (await repo.all().catch(() => []))
          .filter((row) => row.room_id === roomId)
      }

      const loadRecentUndecryptedRoomRows = async (sqlite, roomId, limit = 50) => {
        const repo = sqlite?.repos?.messages
        if (!repo || !roomId) return []
        if (typeof repo.listRecentUndecryptedByRoom === 'function') {
          try { return await repo.listRecentUndecryptedByRoom(roomId, limit) } catch {}
        }
        const rows = await loadRoomMessageRows(sqlite, roomId, 'undecrypted')
        return rows
          .filter((row) => row.deleted_at == null && row.plaintext == null)
          .sort((a, b) => (Number(b.created_at) || 0) - (Number(a.created_at) || 0) ||
            String(b.message_id ?? '').localeCompare(String(a.message_id ?? '')))
          .slice(0, Math.max(1, Number(limit) || 50))
      }

      const loadRoomReactionRows = async (sqlite, roomId) => {
        const repo = sqlite?.repos?.reactions
        if (!repo || !roomId) return []
        try {
          if (typeof repo.listByRoom === 'function') return await repo.listByRoom(roomId)
        } catch {}
        return (await repo.all().catch(() => []))
          .filter((row) => row.room_id === roomId)
      }

      const loadRecentRoomRows = async (sqlite, roomId, limit = 100) => {
        const repo = sqlite?.repos?.messages
        if (!repo || !roomId) return []
        try {
          if (typeof repo.listRecentDisplayByRoom === 'function') {
            return await repo.listRecentDisplayByRoom(roomId, limit)
          }
        } catch {}
        const rows = await loadRoomMessageRows(sqlite, roomId, 'full')
        return rows
          .filter((row) =>
            row.deleted_at == null &&
            !['commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome'].includes(String(row.content_type ?? '')) &&
            !row.edit_of
          )
          .slice(-Math.max(1, Number(limit) || 100))
      }

      const latestServerCursorFor = async (sqlite, roomId) => {
        const repo = sqlite?.repos?.messages
        if (!repo || !roomId) return null
        if (typeof repo.latestServerCursor === 'function') {
          const row = await repo.latestServerCursor(roomId).catch(() => null)
          if (!row) return null
          return { epoch: Number(row.epoch) || 0, seq: Number(row.seq) || 0 }
        }
        const rows = await repo.all().catch(() => [])
        let best = null
        for (const row of rows) {
          if (row.room_id !== roomId || row.send_state !== 'sent') continue
          if ((Number(row.epoch) || 0) === 0 && (Number(row.seq) || 0) === 0 &&
              String(row.message_id ?? '').startsWith('msg-')) continue
          const epoch = Number(row.epoch) || 0
          const seq = Number(row.seq) || 0
          if (!best || epoch > best.epoch || (epoch === best.epoch && seq > best.seq)) {
            best = { epoch, seq }
          }
        }
        return best
      }

      const roomNeedsClassification = async (sqlite, roomId) => {
        const repo = sqlite?.repos?.messages
        if (!repo || !roomId) return false
        if (typeof repo.countNeedsClassification === 'function') {
          return (await repo.countNeedsClassification(roomId).catch(() => 0)) > 0
        }
        const rows = await loadRoomMessageRows(sqlite, roomId, 'display').catch(() => [])
        return rows.some((row) =>
          row.deleted_at == null &&
          row.plaintext == null &&
          row.decrypt_state == null &&
          !['commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome'].includes(String(row.content_type ?? ''))
        )
      }

      const loadMessagesByIds = async (sqlite, ids) => {
        const repo = sqlite?.repos?.messages
        const unique = [...new Set(ids.filter(Boolean))]
        if (!repo || unique.length === 0) return new Map()
        if (typeof repo.getMany === 'function') {
          try {
            const rows = await repo.getMany(unique)
            return new Map(rows.map((row) => [row.message_id, row]))
          } catch {}
        }
        const entries = await Promise.all(unique.map(async (id) => [id, await repo.get(id).catch(() => null)]))
        return new Map(entries.filter(([, row]) => row))
      }

      const flushMessageRows = async (sqlite, rows) => {
        const unique = [...new Map(rows.filter(Boolean).map((row) => [row.message_id, row])).values()]
        if (unique.length === 0) return
        const repo = sqlite?.repos?.messages
        if (!repo) return
        if (typeof repo.upsertMany === 'function') {
          await repo.upsertMany(unique)
          return
        }
        for (const row of unique) await repo.upsert(row)
      }

      const loadSummaryRowsForRooms = async (sqlite, roomIds) => {
        const ids = [...new Set((roomIds ?? []).filter(Boolean))]
        if (ids.length === 0) return []
        const repo = sqlite?.repos?.messages
        if (repo && typeof repo.listSummariesForRooms === 'function') {
          try { return await repo.listSummariesForRooms(ids) } catch {}
        }
        const out = []
        for (const id of ids) {
          out.push(...await loadRoomMessageRows(sqlite, id, 'display'))
        }
        return out
      }

      const loadAttachmentPreviewsForRooms = async (sqlite, roomIds) => {
        const ids = [...new Set((roomIds ?? []).filter(Boolean))]
        if (ids.length === 0) return []
        const repo = sqlite?.repos?.attachments
        if (repo && typeof repo.listPreviewsForRooms === 'function') {
          try { return await repo.listPreviewsForRooms(ids) } catch {}
        }
        const out = []
        for (const id of ids) {
          out.push(...await loadRoomAttachmentRows(sqlite, id, { preview: true }))
        }
        return out
      }

      const buildRoomSummary = (roomId, roomRows, attachmentRows, readRow, me, ctx = null) => {
        const attachmentsByMessage = new Map()
        for (const attachment of attachmentRows) {
          if (attachment.room_id !== roomId) continue
          const list = attachmentsByMessage.get(attachment.message_id) ?? []
          list.push(attachment)
          attachmentsByMessage.set(attachment.message_id, list)
        }
        const contentRows = (roomRows ?? []).filter((row) => !isProtocolContentType(row.content_type))
        const summary = summarizeRoom(contentRows, {
          lastReadMessageId: readRow?.last_read_message_id ?? null,
          selfId: me,
          attachmentsByMessage
        })
        const lastLive = [...contentRows]
          .filter((row) => row.deleted_at == null && !row.edit_of)
          .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
          .at(-1)
        if (lastLive && lastLive.plaintext == null) {
          const entry = pendingMessages.get(lastLive.message_id)
          if (entry?.failed) summary.preview = ctx.i18n.t('chat.chatNotReady') ?? summary.preview
          else if (entry) summary.preview = ctx.i18n.t('chat.gettingChatReadyPreview') ?? summary.preview
          else if (lastLive.decrypt_state === 'history') summary.preview = ctx.i18n.t('chat.earlierMessagesUnavailable') ?? summary.preview
        }
        return summary
      }

      // CoreCrypto persists conversations in its own database but its
      // hasGroup() only reflects the in-memory set; restore from storage
      // before any hasGroup gate (e.g. decrypting history after a reload).
      const ensureMlsGroup = async (instanceContext, roomId) => {
        const mls = instanceContext.crypto.mls()
        if (!mls || mls.hasGroup(roomId)) return Boolean(mls.hasGroup(roomId))
        try {
          const restored = await instanceContext.crypto.mlsSync.restoreRoomGroup(roomId)
          return Boolean(restored ?? mls.hasGroup(roomId))
        } catch {
          return false
        }
      }

      // Room history is not part of the user sync delta: fetch it once per room
      // per session so a new device (or a joiner) gets the MLS commit, Welcome
      // related protocol messages and the Room Metadata Key message.
      const historySynced = new Set()
      const historyInFlight = new Map()
      // Failed server history fetches back off instead of re-notifying the
      // room on every render (which would abort and retry the render forever).
      const historyRetryAfter = new Map()
      const HISTORY_RETRY_MS = 30_000
      const syncingRooms = new Map()
      const historyKey = (instanceContext, roomId) =>
        `${instanceContext.auth.session()?.user_id ?? ''}:${roomId}`

      const beginRoomSync = (roomId) => {
        const count = (syncingRooms.get(roomId) ?? 0) + 1
        syncingRooms.set(roomId, count)
        if (count === 1) notifyRooms()
      }
      const endRoomSync = (roomId) => {
        const count = (syncingRooms.get(roomId) ?? 0) - 1
        if (count > 0) syncingRooms.set(roomId, count)
        else syncingRooms.delete(roomId)
        if (count <= 1) notifyRooms()
      }

      /** Applies a decrypted edit row to its original message row. */
      const applyEditToOriginal = async (sqlite, originalId, editRow, decoded) => {
        const original = await sqlite.repos.messages.get(originalId)
        if (!original) return null
        const updated = {
          ...original,
          plaintext: decoded.text,
          mentions: decoded.mentions.length > 0 ? JSON.stringify(decoded.mentions) : null,
          voice: decoded.voice ? JSON.stringify(decoded.voice) : null,
          link_preview: decoded.linkPreview ? JSON.stringify(decoded.linkPreview) : null,
          sticker: decoded.sticker ? JSON.stringify(decoded.sticker) : null,
          expires_at: decoded.expiresAt ?? original.expires_at ?? null,
          edited_at: editRow.edited_at ?? editRow.created_at ?? Date.now(),
          edit_sequence: Number(editRow.edit_sequence ?? (Number(original.edit_sequence ?? 0) + 1))
        }
        await sqlite.driver.run(
          'UPDATE messages SET plaintext = ?, mentions = ?, voice = ?, link_preview = ?, sticker = ?, expires_at = ?, edited_at = ?, edit_sequence = ? WHERE message_id = ?',
          [
            updated.plaintext,
            updated.mentions,
            updated.voice,
            updated.link_preview,
            updated.sticker,
            updated.expires_at ?? null,
            updated.edited_at,
            updated.edit_sequence,
            originalId
          ]
        )
        return updated
      }

      // ---- Room readiness and message-open retry state ----
      // A message that arrives before its room is ready is kept as raw wire
      // data and retried automatically. Timers count active foreground time;
      // after the grace window the UI offers a friendly retry state.
      const ROOM_READY_GRACE_MS = 30_000
      const STATUS_TICK_MS = 1000
      const STATUS_RETRY_EVERY_MS = 2000
      const STATUS_RETRY_MAX_MS = 8000
      const SELF_REPAIR_COOLDOWN_MS = 30_000
      const EXACT_REPAIR_COOLDOWN_MS = 5 * 60_000
      const BACKGROUND_RETRY_LIMIT = 3
      const pendingRooms = new Map()
      const pendingMessages = new Map()
      const roomStatusKnown = new Set()
      const readyConfirmations = new Set()
      const selfRepairAttempts = new Map()
      const exactRepairAttempts = new Map()
      const statusAbort = new AbortController()
      let statusTimer = null
      let statusCtx = null
      let statusLifecycleBound = false
      let statusRetrying = false

      const isForeground = (ctx) => ctx.lifecycle.isForeground() !== false

      const parseServerTime = (value) => {
        if (typeof value === 'number' && Number.isFinite(value)) {
          return value < 1e12 ? value * 1000 : value
        }
        const parsed = Date.parse(String(value ?? ''))
        return Number.isFinite(parsed) ? parsed : 0
      }

      // Explicit decrypt_state wins: a realtime message is always pending,
      // while history rows fetched by syncRoomHistory have no state and fall
      // back to the join boundary.
      const isHistoryRow = (row, joinedAt) => {
        if (row.decrypt_state === 'history') return true
        if (row.decrypt_state === 'pending') return false
        return joinedAt > 0 && Number(row.created_at) < joinedAt
      }

      // MLS protocol traffic (commits, proposals, welcomes, room-key delivery)
      // shares the message table but is never a chat bubble or unread item.
      const PROTOCOL_CONTENT_TYPES = new Set(['room-key', 'profile', 'attachment-variants', 'commit', 'proposal', 'welcome'])
      const isProtocolContentType = (type) => PROTOCOL_CONTENT_TYPES.has(type)
      const normalizeContentType = (type) => (isProtocolContentType(type) ? type : 'application')

      const roomStatusValue = (roomId) => {
        const entry = pendingRooms.get(roomId)
        if (!entry) return 'ready'
        return entry.failed ? 'failed' : 'pending'
      }

      const messageStatusValue = (messageId) => {
        const entry = pendingMessages.get(messageId)
        if (!entry) return 'ready'
        return entry.failed ? 'failed' : 'pending'
      }

      const resetStatusEntry = (entry, now = Date.now()) => {
        entry.elapsedMs = 0
        entry.failed = false
        entry.activeSince = isForeground(statusCtx) ? now : null
        entry.nextRetryAt = 0
        entry.retryAttempt = 0
        entry.retrying = false
        entry.backgroundAttempts = 0
        entry.nextBackgroundAt = 0
        entry.backgroundDue = false
      }

      const ensureStatusTimer = (ctx) => {
        statusCtx = ctx
        if (statusTimer) return
        statusTimer = setInterval(() => tickStatus(ctx), STATUS_TICK_MS)
        statusTimer?.unref?.()
      }

      const addRoomPending = (ctx, roomId) => {
        statusCtx = ctx
        bindStatusLifecycle(ctx)
        if (pendingRooms.has(roomId)) return pendingRooms.get(roomId)
        roomStatusKnown.delete(roomId)
        const now = Date.now()
        const entry = {
          roomId,
          elapsedMs: 0,
          activeSince: isForeground(ctx) ? now : null,
          failed: false,
          retrying: false,
          nextRetryAt: 0,
          retryAttempt: 0,
          backgroundAttempts: 0,
          nextBackgroundAt: 0,
          backgroundDue: false
        }
        pendingRooms.set(roomId, entry)
        ensureStatusTimer(ctx)
        notifyRooms()
        return entry
      }

      const addMessagePending = (ctx, roomId, messageId, { notify = true } = {}) => {
        statusCtx = ctx
        bindStatusLifecycle(ctx)
        if (pendingMessages.has(messageId)) return pendingMessages.get(messageId)
        const now = Date.now()
        const entry = {
          roomId,
          elapsedMs: 0,
          activeSince: isForeground(ctx) ? now : null,
          failed: false,
          retrying: false,
          nextRetryAt: 0,
          retryAttempt: 0,
          backgroundAttempts: 0,
          nextBackgroundAt: 0,
          backgroundDue: false
        }
        pendingMessages.set(messageId, entry)
        ensureStatusTimer(ctx)
        if (notify) notifyRooms()
        return entry
      }

      const removeMessagePending = (messageId) => {
        return pendingMessages.delete(messageId)
      }

      const markRoomReady = (ctx, roomId) => {
        const had = pendingRooms.delete(roomId)
        const known = roomStatusKnown.has(roomId)
        roomStatusKnown.add(roomId)
        if (had || !known) notifyRooms()
      }

      const bindStatusLifecycle = (ctx) => {
        // Every component has its own plugin context proxy, but these global
        // lifecycle hooks are shared by the plugin instance. Always track the
        // latest context and only register the hooks once.
        statusCtx = ctx
        if (statusLifecycleBound) return
        statusLifecycleBound = true
        const onForeground = () => {
          const now = Date.now()
          let changed = false
          for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
            entry.backgroundAttempts = 0
            entry.nextBackgroundAt = 0
            entry.backgroundDue = false
            if (entry.failed) {
              resetStatusEntry(entry, now)
              changed = true
            } else if (entry.activeSince == null) {
              entry.activeSince = now
            }
          }
          if (changed) notifyRooms()
          if (pendingRooms.size > 0 || pendingMessages.size > 0) ensureStatusTimer(statusCtx)
          void retryPendingEntries(statusCtx, { force: true })
        }
        const onBackground = () => {
          const now = Date.now()
          for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
            if (entry.activeSince != null) {
              entry.elapsedMs += Math.max(0, now - entry.activeSince)
              entry.activeSince = null
            }
            entry.backgroundAttempts = 0
            entry.nextBackgroundAt = 0
            entry.backgroundDue = false
          }
        }
        ctx.lifecycle.onForeground(onForeground, statusAbort.signal)
        ctx.lifecycle.onBackground(onBackground, statusAbort.signal)
        globalThis.addEventListener?.('online', () => {
          const now = Date.now()
          let changed = false
          for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
            if (entry.failed) {
              resetStatusEntry(entry, now)
              changed = true
            }
          }
          if (changed) notifyRooms()
          void retryPendingEntries(statusCtx, { force: true })
        }, { signal: statusAbort.signal })
      }

      const tickStatus = (ctx) => {
        const now = Date.now()
        const foreground = isForeground(ctx)
        let changed = false
        let backgroundDue = false
        for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
          if (!foreground) {
            if (entry.activeSince != null) {
              entry.elapsedMs += Math.max(0, now - entry.activeSince)
              entry.activeSince = null
            }
            if (!entry.failed && !entry.retrying &&
                entry.backgroundAttempts < BACKGROUND_RETRY_LIMIT &&
                now >= (entry.nextBackgroundAt || 0)) {
              entry.backgroundAttempts += 1
              entry.nextBackgroundAt = now + STATUS_RETRY_EVERY_MS
              entry.backgroundDue = true
              backgroundDue = true
            }
            continue
          }
          entry.backgroundDue = false
          if (entry.activeSince == null) entry.activeSince = now
          if (!entry.failed && entry.elapsedMs + (now - entry.activeSince) >= ROOM_READY_GRACE_MS) {
            entry.elapsedMs = ROOM_READY_GRACE_MS
            entry.failed = true
            entry.activeSince = null
            changed = true
          }
        }
        if (changed) {
          notifyRooms()
          const failedMessageRooms = new Set()
          for (const entry of pendingMessages.values()) {
            if (entry.failed) failedMessageRooms.add(entry.roomId)
          }
          for (const roomId of failedMessageRooms) {
            if (ctx.crypto.mls().hasGroup(roomId)) {
              void requestRoomSelfRepair(ctx, roomId, { allowExistingGroup: true })
            }
          }
        }
        if (foreground) void retryPendingEntries(ctx)
        else if (backgroundDue) void retryPendingEntries(ctx, { allowBackground: true })
        if (statusTimer) {
          let needsTimer = false
          for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
            if (entry.retrying) { needsTimer = true; break }
            if (entry.failed) continue
            if (foreground || entry.backgroundAttempts < BACKGROUND_RETRY_LIMIT) {
              needsTimer = true
              break
            }
          }
          if (!needsTimer) {
            clearInterval(statusTimer)
            statusTimer = null
          }
        }
      }

      const retryDelayFor = (entry, now) => {
        entry.retryAttempt = (entry.retryAttempt ?? 0) + 1
        const delay = Math.min(
          STATUS_RETRY_MAX_MS,
          STATUS_RETRY_EVERY_MS * (2 ** (entry.retryAttempt - 1))
        )
        entry.nextRetryAt = now + delay
      }

      const retryPendingEntries = async (ctx, { force = false, allowBackground = false } = {}) => {
        if ((!isForeground(ctx) && !allowBackground) || statusRetrying) return
        const now = Date.now()
        const rooms = []
        const messageGroups = new Map()
        const retryingRooms = new Set()
        for (const [roomId, entry] of pendingRooms) {
          if (entry.failed || entry.retrying) continue
          if (!isForeground(ctx) && (!allowBackground || !entry.backgroundDue)) continue
          if (!force && now < entry.nextRetryAt) continue
          entry.retrying = true
          entry.backgroundDue = false
          retryDelayFor(entry, now)
          retryingRooms.add(roomId)
          rooms.push([roomId, entry])
        }
        for (const [messageId, entry] of pendingMessages) {
          if (entry.failed || entry.retrying) continue
          if (retryingRooms.has(entry.roomId)) continue
          if (!isForeground(ctx) && (!allowBackground || !entry.backgroundDue)) continue
          if (!force && now < entry.nextRetryAt) continue
          entry.retrying = true
          entry.backgroundDue = false
          retryDelayFor(entry, now)
          if (!messageGroups.has(entry.roomId)) messageGroups.set(entry.roomId, [])
          messageGroups.get(entry.roomId).push([messageId, entry])
        }
        if (rooms.length === 0 && messageGroups.size === 0) return
        statusRetrying = true
        try {
          await Promise.all([
            ...rooms.map(async ([roomId, entry]) => {
              try { await retryRoomInternal(ctx, roomId) } catch {}
              finally { entry.retrying = false }
            }),
            ...[...messageGroups.entries()].map(async ([roomId, entries]) => {
              try { await retryMessagesInternal(ctx, roomId, entries) } catch {}
              finally {
                for (const [, entry] of entries) entry.retrying = false
              }
            })
          ])
        } finally {
          statusRetrying = false
        }
      }

      const resetFailedEntries = (ctx, roomId = null) => {
        const now = Date.now()
        let changed = false
        for (const entry of [...pendingRooms.values(), ...pendingMessages.values()]) {
          if (roomId && entry.roomId !== roomId) continue
          if (!entry.failed) continue
          resetStatusEntry(entry, now)
          changed = true
        }
        if (changed) {
          ensureStatusTimer(ctx)
          notifyRooms()
        }
        return changed
      }

      // Requests a pending add for this exact device when its local MLS group is
      // missing, or an exact-client remove/re-add when the device has a stale
      // or diverged local group and normal catch-up has failed.
      const requestRoomSelfRepair = async (ctx, roomId, {
        force = false,
        allowExistingGroup = false
      } = {}) => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return false
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return false
        const room = await sqlite.repos.rooms.get(roomId).catch(() => null)
        if (!room?.server_room) return false
        const hasGroup = Boolean(ctx.crypto.mls().hasGroup(roomId))
        if (hasGroup && !allowExistingGroup) return false
        let clientId = null
        try {
          const { getClientId } = await import('../lib/auth/client-id.js')
          clientId = getClientId()
        } catch {}
        if (!clientId) return false
        const key = `${ctx.auth.session()?.user_id ?? ''}:${roomId}`
        const now = Date.now()
        const attempts = allowExistingGroup ? exactRepairAttempts : selfRepairAttempts
        const cooldownMs = allowExistingGroup ? EXACT_REPAIR_COOLDOWN_MS : SELF_REPAIR_COOLDOWN_MS
        if (!force && now < (attempts.get(key) ?? 0)) return false
        attempts.set(key, now + cooldownMs)
        try {
          await ctx.crypto.mlsSync.ensureKeyPackages({ clientId })
        } catch {}
        try {
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/mls/self-repair`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body: JSON.stringify({ client_id: clientId })
          })
          return res.ok
        } catch {
          return false
        }
      }

      const fetchMessageCiphertext = async (ctx, roomId, messageId) => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return ''
        try {
          const res = await fetch(
            `/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/ciphertext`,
            { headers: { authorization: `Bearer ${token}` } }
          )
          if (!res.ok) return ''
          const body = await res.json().catch(() => ({}))
          return typeof body?.ciphertext === 'string' ? body.ciphertext : ''
        } catch {
          return ''
        }
      }

      const decodeWireCiphertext = (wire) => {
        if (!wire) return null
        try {
          const bytes = typeof wire === 'string' ? decodeBase64Url(wire) : new Uint8Array(wire)
          return bytes.length > 0 ? bytes : null
        } catch {
          return null
        }
      }

      const safeJsonObject = (value) => {
        if (!value) return {}
        if (typeof value === 'object' && !Array.isArray(value)) return value
        try {
          const parsed = JSON.parse(value)
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch {
          return {}
        }
      }

      const botProfileView = (row, fallbackId = '') => ({
        id: row?.id ?? fallbackId,
        displayName: row?.display_name ?? '',
        handle: row?.handle ?? '',
        status: row?.status ?? 'unknown',
        deleted: row?.status === 'deleted',
        metadata: safeJsonObject(row?.metadata_json)
      })

      const loadStoredBotRow = async (sqlite, botId) => {
        if (!botId) return null
        if (botProfileCache.has(botId)) return botProfileCache.get(botId)
        let row = await sqlite?.repos?.bots?.get?.(botId).catch(() => null) ?? null
        if (row) botProfileCache.set(botId, row)
        return row
      }

      const fetchBotProfile = async (ctx, sqlite, botId, { force = false } = {}) => {
        if (!botId) return null
        const stored = await loadStoredBotRow(sqlite, botId)
        if (stored && !force && (stored.display_name || stored.status === 'deleted')) return stored
        const fetchKey = `${ctx.auth.session()?.user_id ?? ''}:${botId}`
        if (!force && Date.now() - (botProfileFetchAt.get(fetchKey) ?? 0) < 15_000) return stored
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return stored
        botProfileFetchAt.set(fetchKey, Date.now())
        try {
          const res = await fetch(`/api/v1/bots/${encodeURIComponent(botId)}`, {
            headers: { authorization: `Bearer ${token}` }
          })
          if (res.ok) {
            const meta = await res.json().catch(() => ({}))
            const metadata = safeJsonObject(stored?.metadata_json)
            const keyBundle = meta?.keyBundle ?? meta?.key_bundle
            if (keyBundle) metadata.keyBundle = keyBundle
            const row = {
              id: botId,
              capsule_id: meta?.capsuleId ?? meta?.capsule_id ?? stored?.capsule_id ?? '',
              display_name: meta?.displayName ?? meta?.display_name ?? stored?.display_name ?? '',
              handle: meta?.handle ?? stored?.handle ?? '',
              status: meta?.status ?? stored?.status ?? 'active',
              key_bundle_version: meta?.keyBundleVersion ?? meta?.key_bundle_version ?? stored?.key_bundle_version ?? null,
              metadata_json: JSON.stringify(metadata),
              updated_at: Date.now()
            }
            await sqlite?.repos?.bots?.upsert?.(row).catch(() => {})
            botProfileCache.set(botId, row)
            return row
          }
          if (res.status === 404 || res.status === 410) {
            const base = stored ?? {
              id: botId,
              capsule_id: '',
              display_name: '',
              handle: '',
              status: 'deleted',
              key_bundle_version: null,
              metadata_json: '{}',
              updated_at: Date.now()
            }
            const row = { ...base, status: 'deleted', updated_at: Date.now() }
            await sqlite?.repos?.bots?.upsert?.(row).catch(() => {})
            botProfileCache.set(botId, row)
            return row
          }
        } catch {}
        return stored
      }

      const loadBotPreferencesMap = async (ctx, botIds) => {
        const ids = [...new Set((botIds ?? []).filter(Boolean))]
        const map = new Map()
        if (ids.length === 0) return map
        await Promise.all(ids.map(async (botId) => {
          try {
            const prefs = await ctx.bot.botPreferences(botId)
            if (prefs && typeof prefs === 'object') map.set(botId, prefs)
          } catch {}
        }))
        return map
      }

      const ensureBotProfiles = async (ctx, sqlite, botIds, { fetchMissing = true } = {}) => {
        const ids = [...new Set((botIds ?? []).filter(Boolean))]
        const profiles = new Map()
        for (const botId of ids) {
          let row = await loadStoredBotRow(sqlite, botId)
          if (fetchMissing && (!row || (!row.display_name && row.status !== 'deleted'))) {
            row = await fetchBotProfile(ctx, sqlite, botId)
          }
          if (row) profiles.set(botId, botProfileView(row, botId))
        }
        return profiles
      }

      const normalizeBotKeyEntry = (entry) => ({
        version: entry?.version ?? entry?.keyBundleVersion ?? entry?.key_bundle_version ?? null,
        leafIndex: entry?.leafIndex ?? entry?.leaf_index ?? entry?.kt_leaf_index ?? null,
        identityPublicKey: entry?.identityPublicKey ?? entry?.bot_identity_pubkey ?? entry?.botIdentityPubkey ?? entry?.identity_pubkey ?? null,
        commandPublicKey: entry?.commandPublicKey ?? entry?.bot_command_pubkey ?? entry?.botCommandPubkey ?? null,
        active: Boolean(entry?.active)
      })

      const loadBotKeyEntries = async (ctx, sqlite, botId) => {
        if (!botId) return []
        const cached = botKeyCache.get(botId)
        if (cached?.length) return cached
        let row = await loadStoredBotRow(sqlite, botId)
        if (!row) row = await fetchBotProfile(ctx, sqlite, botId)
        const metadata = safeJsonObject(row?.metadata_json)
        let rawEntries = []
        if (Array.isArray(metadata.keyHistory)) rawEntries = metadata.keyHistory
        else if (Array.isArray(metadata.keys)) rawEntries = metadata.keys
        else if (metadata.keyBundle) rawEntries = [metadata.keyBundle]
        if (rawEntries.length === 0) {
          const token = getToken()
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const res = await fetch(`/api/v1/kt/bot/${encodeURIComponent(botId)}`, {
                headers: { authorization: `Bearer ${token}` }
              })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                if (Array.isArray(body.keys)) rawEntries = body.keys
                else if (Array.isArray(body.entries)) rawEntries = body.entries
                else if (body.bot_identity_pubkey) rawEntries = [body]
              }
            } catch {}
          }
        }
        const entries = rawEntries.map(normalizeBotKeyEntry).filter((entry) => entry.identityPublicKey)
        if (entries.length > 0) {
          botKeyCache.set(botId, entries)
          if (sqlite && row) {
            const metadataNext = { ...metadata, keyHistory: entries }
            const updated = { ...row, metadata_json: JSON.stringify(metadataNext), updated_at: Date.now() }
            await sqlite.repos?.bots?.upsert?.(updated).catch(() => {})
            botProfileCache.set(botId, updated)
          }
        }
        return entries
      }

      const resolveBotIdentityPublicKey = async (ctx, sqlite, botId, leafIndex = null) => {
        const entries = await loadBotKeyEntries(ctx, sqlite, botId)
        if (!entries.length) return null
        const target = leafIndex == null || leafIndex === '' ? NaN : Number(leafIndex)
        if (Number.isFinite(target)) {
          const match = entries.find((entry) =>
            Number(entry.version) === target || Number(entry.leafIndex) === target
          )
          if (match) return match.identityPublicKey
        }
        const active = entries.find((entry) => entry.active) ?? entries[entries.length - 1]
        return active?.identityPublicKey ?? null
      }

      const decodeBotPayload = (payload) => {
        if (typeof payload === 'string') return decodeMessage(payload)
        const object = payload && typeof payload === 'object' ? payload : {}
        const text = typeof object.text === 'string' ? object.text : ''
        const wrapped = encodeMessage(text, {
          attachments: Array.isArray(object.attachments) ? object.attachments : [],
          mentions: Array.isArray(object.mentions) ? object.mentions : [],
          voice: object.voice ?? null,
          linkPreview: object.linkPreview ?? object.link_preview ?? null,
          expiresAt: object.expiresAt ?? object.expires_at ?? null,
          sticker: object.sticker ?? null
        })
        return decodeMessage(wrapped)
      }

      const decryptBotRoomRow = async (ctx, sqlite, roomId, row, {
        rmk = null,
        ciphertext = null,
        signature = row?.bot_signature ?? null,
        leafIndex = row?.bot_key_leaf_index ?? null,
        epoch = row?.epoch ?? 0,
        contentType = row?.content_type ?? 'application'
      } = {}) => {
        if (!rmk) return null
        const bytes = ciphertext instanceof Uint8Array
          ? ciphertext
          : (ciphertext ? decodeWireCiphertext(ciphertext) : row?.ciphertext)
        if (!bytes || !bytes.length) return null
        let payload
        try {
          payload = await openRoomMessageCiphertext(bytes, rmk, Number(epoch) || 0)
        } catch {
          return null
        }
        let verified = null
        if (signature) {
          const botId = row?.sender_id ?? row?.bot_id ?? row?.botId ?? null
          const publicKey = botId
            ? await resolveBotIdentityPublicKey(ctx, sqlite, botId, leafIndex)
            : null
          if (publicKey) {
            verified = verifyBotMessageSignature({
              signature,
              publicKey,
              roomId,
              ciphertext: bytes,
              epoch: Number(epoch) || 0,
              contentType: contentType ?? 'application'
            })
            if (!verified) return { invalidSignature: true }
          }
        }
        return { payload, decoded: decodeBotPayload(payload), verified }
      }

      // Fetches and persists the authoritative wire for a row whose ciphertext
      // is missing. Recovery-only; rendering and decryption never call this.
      const storeFetchedCiphertext = async (ctx, sqlite, row) => {
        if (row.ciphertext && row.ciphertext.length > 0) return row
        if (isProtocolContentType(row.content_type) && row.content_type !== 'room-key') return row
        const wire = await fetchMessageCiphertext(ctx, row.room_id, row.message_id)
        const bytes = decodeWireCiphertext(wire)
        if (!bytes) return null
        const contentType = normalizeContentType(row.content_type)
        const decryptState = row.decrypt_state ?? (row.plaintext == null ? 'pending' : null)
        await sqlite.driver.run(
          'UPDATE messages SET ciphertext = ?, content_type = ?, decrypt_state = ? WHERE message_id = ?',
          [bytes, contentType, decryptState, row.message_id]
        )
        return { ...row, ciphertext: bytes, content_type: contentType, decrypt_state: decryptState }
      }

      const fetchMissingCiphertextsForRoom = async (ctx, sqlite, roomId) => {
        const rows = await loadRoomMessageRows(sqlite, roomId, 'undecrypted').catch(() => [])
        for (const row of rows) {
          if (row.deleted_at != null || row.plaintext != null) continue
          if (isProtocolContentType(row.content_type)) continue
          if (row.ciphertext && row.ciphertext.length > 0) continue
          const isPending = row.decrypt_state === 'pending' || pendingMessages.has(row.message_id)
          if (!isPending) continue
          await storeFetchedCiphertext(ctx, sqlite, row).catch(() => null)
        }
      }

      const classifyRoomMessages = async (ctx, sqlite, roomId) => {
        const room = await sqlite.repos.rooms.get(roomId).catch(() => null)
        const joinedAt = Number(room?.joined_at ?? 0) || 0
        const rows = await loadRoomMessageRows(sqlite, roomId, 'display').catch(() => [])
        let changed = false
        for (const row of rows) {
          if (row.deleted_at != null || isProtocolContentType(row.content_type)) {
            if (removeMessagePending(row.message_id)) changed = true
            if (row.decrypt_state != null) {
              await sqlite.driver.run(
                'UPDATE messages SET decrypt_state = NULL WHERE message_id = ?',
                [row.message_id]
              )
              changed = true
            }
            continue
          }
          if (row.plaintext == null) {
            if (row.decrypt_state === 'invalid') {
              if (removeMessagePending(row.message_id)) changed = true
              continue
            }
            const history = isHistoryRow(row, joinedAt)
            const nextState = history ? 'history' : 'pending'
            if (row.decrypt_state !== nextState) {
              await sqlite.driver.run(
                'UPDATE messages SET decrypt_state = ? WHERE message_id = ?',
                [nextState, row.message_id]
              )
              changed = true
            }
            if (history) {
              if (removeMessagePending(row.message_id)) changed = true
            } else {
              addMessagePending(ctx, roomId, row.message_id, { notify: false })
            }
          } else {
            if (removeMessagePending(row.message_id)) changed = true
            if (row.decrypt_state != null) {
              await sqlite.driver.run(
                'UPDATE messages SET decrypt_state = NULL WHERE message_id = ?',
                [row.message_id]
              )
              changed = true
            }
          }
        }
        return changed
      }

      async function retryRoomInternal (ctx, roomId, { forceSelfRepair = false } = {}) {
        const sqlite = await getSqlite(ctx)
        if (!sqlite) {
          markRoomReady(ctx, roomId)
          return
        }
        const mls = ctx.crypto.mls()
        let ready = Boolean(mls.hasGroup(roomId))
        if (!ready) {
          try { ready = Boolean(await ensureMlsGroup(ctx, roomId)) } catch {}
        }
        if (!ready) {
          try { await ctx.crypto.mlsSync.pollWelcomes() } catch {}
          try {
            ready = Boolean(ctx.crypto.mls().hasGroup(roomId)) ||
              Boolean(await ensureMlsGroup(ctx, roomId))
          } catch {}
        }
        if (!ready) {
          await requestRoomSelfRepair(ctx, roomId, { force: forceSelfRepair }).catch(() => {})
        }
        if (ready) {
          markRoomReady(ctx, roomId)
          try { await syncRoomHistory(ctx, roomId, sqlite) } catch {}
          try { await fetchMissingCiphertextsForRoom(ctx, sqlite, roomId) } catch {}
          try { await decryptRoomHistory(ctx, roomId, sqlite) } catch {}
          await classifyRoomMessages(ctx, sqlite, roomId)
        } else {
          addRoomPending(ctx, roomId)
        }
      }

      // Retries all pending messages for one room together: restoring the
      // group and decrypting/classifying history are room-scoped work, not
      // per-message work. Without a group there is nothing to decrypt yet, so
      // leave the messages pending rather than rescanning the room each tick.
      async function retryMessagesInternal (ctx, roomId, entries = []) {
        const sqlite = await getSqlite(ctx)
        if (!sqlite) {
          let removed = false
          for (const [messageId] of entries) removed = removeMessagePending(messageId) || removed
          if (removed) notifyRooms()
          return
        }
        let groupReady = Boolean(ctx.crypto.mls().hasGroup(roomId))
        if (!groupReady) {
          try {
            await ctx.crypto.mlsSync.pollWelcomes()
            groupReady = Boolean(ctx.crypto.mls().hasGroup(roomId)) ||
              Boolean(await ensureMlsGroup(ctx, roomId))
          } catch {}
        }

        const before = new Map()
        const active = []
        let removed = false
        for (const [messageId] of entries) {
          let row = await sqlite.repos.messages.get(messageId).catch(() => null)
          if (!row || row.deleted_at != null || isProtocolContentType(row.content_type)) {
            if (removeMessagePending(messageId)) removed = true
            continue
          }
          if (row.plaintext != null) {
            if (removeMessagePending(messageId)) removed = true
            continue
          }
          if (!row.ciphertext || row.ciphertext.length === 0) {
            const fetched = await storeFetchedCiphertext(ctx, sqlite, row).catch(() => null)
            if (fetched) row = fetched
          }
          before.set(messageId, {
            wasPending: pendingMessages.has(messageId),
            plaintext: row.plaintext ?? null
          })
          active.push(messageId)
        }
        if (active.length === 0) {
          if (removed) notifyRooms()
          return
        }
        if (!groupReady) {
          for (const messageId of active) {
            if (!pendingMessages.has(messageId)) addMessagePending(ctx, roomId, messageId, { notify: false })
          }
          if (removed) notifyRooms()
          return
        }

        let changed = false
        try {
          changed = await decryptRoomHistory(ctx, roomId, sqlite, { notify: false })
        } catch {}
        await classifyRoomMessages(ctx, sqlite, roomId).catch(() => {})
        let stateChanged = removed
        for (const messageId of active) {
          const previous = before.get(messageId)
          const after = await sqlite.repos.messages.get(messageId).catch(() => null)
          if (!after || after.deleted_at != null || isProtocolContentType(after.content_type) || after.plaintext != null) {
            if (removeMessagePending(messageId)) stateChanged = true
          } else if (!pendingMessages.has(messageId)) {
            addMessagePending(ctx, roomId, messageId, { notify: false })
          }
          const nowPending = pendingMessages.has(messageId)
          if (previous.wasPending !== nowPending || previous.plaintext !== (after?.plaintext ?? null)) {
            stateChanged = true
          }
        }
        if (changed || stateChanged) notifyRooms()
      }

      async function retryMessageInternal (ctx, roomId, messageId) {
        await retryMessagesInternal(ctx, roomId, [[messageId, pendingMessages.get(messageId) ?? null]])
      }

      const reconcileRoomStatus = async (ctx, roomId) => {
        bindStatusLifecycle(ctx)
        const sqlite = await getSqlite(ctx)
        if (!sqlite) {
          roomStatusKnown.add(roomId)
          return 'ready'
        }
        const room = await sqlite.repos.rooms.get(roomId).catch(() => null)
        if (!room || !room.server_room) {
          pendingRooms.delete(roomId)
          roomStatusKnown.add(roomId)
          return 'ready'
        }
        if (roomStatusKnown.has(roomId) && !pendingRooms.has(roomId)) return 'ready'
        const mls = ctx.crypto.mls()
        let ready = Boolean(mls.hasGroup(roomId))
        if (!ready) {
          try { ready = Boolean(await ensureMlsGroup(ctx, roomId)) } catch {}
        }
        const wasNotReady = pendingRooms.has(roomId)
        if (!ready) {
          addRoomPending(ctx, roomId)
          await requestRoomSelfRepair(ctx, roomId).catch(() => {})
        } else {
          // The chat just became ready: any failed message waits reset to a
          // fresh window and existing pending messages are decrypted now.
          if (wasNotReady) {
            const now = Date.now()
            for (const entry of pendingMessages.values()) {
              if (entry.roomId === roomId) resetStatusEntry(entry, now)
            }
          }
          markRoomReady(ctx, roomId)
          if (wasNotReady) {
            try { await fetchMissingCiphertextsForRoom(ctx, sqlite, roomId) } catch {}
            try { await decryptRoomHistory(ctx, roomId, sqlite) } catch {}
          }
        }
        try { await classifyRoomMessages(ctx, sqlite, roomId) } catch {}
        if (ready && pendingMessages.size > 0) ensureStatusTimer(ctx)
        return roomStatusValue(roomId)
      }

      const MLS_CONTROL_TYPES = new Set(['commit', 'proposal'])
      const isMlsControlType = (type) => MLS_CONTROL_TYPES.has(String(type ?? ''))
      const mlsControlEventKey = (ctx, roomId, messageId) =>
        `mls-control:${ctx.auth.session()?.user_id ?? ''}:${roomId}:${messageId}`

      const markMlsControlProcessed = async (sqlite, key) => {
        mlsControlProcessedCache.add(key)
        if (!sqlite?.repos?.processedEvents?.upsert) return
        await sqlite.repos.processedEvents.upsert({
          event_id: key,
          processed_at: Date.now()
        }).catch(() => {})
      }

      /**
       * Applies one MLS control row to the local group when it is the next
       * expected epoch. Older rows are marked processed; newer rows stay for
       * catch-up; failures remain retryable protocol state.
       */
      const applyMlsControlRow = async (ctx, sqlite, roomId, row) => {
        if (!sqlite || !row?.message_id) return { status: 'ignored' }
        const contentType = normalizeContentType(row.content_type)
        if (!isMlsControlType(contentType)) return { status: 'ignored' }
        const ciphertext = row.ciphertext instanceof Uint8Array
          ? row.ciphertext
          : decodeWireCiphertext(row.ciphertext)
        if (!ciphertext || ciphertext.length === 0) return { status: 'empty' }

        const key = mlsControlEventKey(ctx, roomId, row.message_id)
        if (mlsControlProcessedCache.has(key)) return { status: 'already' }
        const already = sqlite.repos.processedEvents?.get
          ? await sqlite.repos.processedEvents.get(key).catch(() => null)
          : null
        if (already) {
          mlsControlProcessedCache.add(key)
          return { status: 'already' }
        }

        const mls = ctx.crypto.mls()
        if (!mls) return { status: 'no-engine' }
        if (!mls.hasGroup(roomId)) {
          try { await ensureMlsGroup(ctx, roomId) } catch {}
        }
        if (!mls.hasGroup(roomId)) return { status: 'no-group' }
        if (typeof mls.getEpoch !== 'function') return { status: 'no-epoch' }
        const localEpoch = Number(await mls.getEpoch(roomId))
        if (!Number.isFinite(localEpoch)) return { status: 'no-epoch' }
        const messageEpoch = Number(row.epoch ?? 0)

        if (localEpoch > messageEpoch) {
          await markMlsControlProcessed(sqlite, key)
          return { status: 'past', epoch: localEpoch }
        }
        if (localEpoch < messageEpoch) {
          return { status: 'behind', epoch: localEpoch }
        }

        try {
          await mls.decryptMessage(roomId, ciphertext)
          await ctx.crypto.mlsSync.persistRoomGroup(roomId)
          await markMlsControlProcessed(sqlite, key)
          const nextEpoch = Number(await mls.getEpoch(roomId))
          return { status: 'applied', epoch: nextEpoch }
        } catch (error) {
          return { status: 'failed', epoch: localEpoch, error }
        }
      }

      /** Decrypts fetched history rows in place, consuming room-key payloads. */
      const decryptRoomHistory = async (instanceContext, roomId, sqlite, options = {}) => {
        const {
          scope = 'all',
          limit = 50,
          notify = true,
          rows: providedRows = null
        } = options
        watchRoomKeyPreference(instanceContext, roomId)
        ensureUserCaches(instanceContext)
        let rows
        if (Array.isArray(providedRows)) {
          rows = [...providedRows]
        } else if (scope === 'recent') {
          const pendingRows = await loadRecentUndecryptedRoomRows(sqlite, roomId, limit)
          rows = []
          for (const row of pendingRows) {
            if (!row?.message_id) continue
            if (row.deleted_at != null) {
              if (row.decrypt_state != null) rows.push(row)
              continue
            }
            if (isMlsControlType(row.content_type)) {
              const key = mlsControlEventKey(instanceContext, roomId, row.message_id)
              if (mlsControlProcessedCache.has(key)) {
                if (row.decrypt_state != null) rows.push(row)
              } else {
                rows.push(row)
              }
              continue
            }
            if (isProtocolContentType(row.content_type) && row.content_type !== 'room-key') {
              if (row.decrypt_state != null) rows.push(row)
              continue
            }
            if (row.decrypt_state === 'history') continue
            rows.push(row)
          }
          if (rows.length === 0) return false
        } else {
          rows = await loadRoomMessageRows(sqlite, roomId, 'full')
        }
        rows.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) ||
          String(a.message_id ?? '').localeCompare(String(b.message_id ?? '')))
        const room = await sqlite.repos.rooms.get(roomId).catch(() => null)
        const joinedAt = Number(room?.joined_at ?? 0) || 0
        const mls = instanceContext.crypto.mls()
        await ensureMlsGroup(instanceContext, roomId)
        const rmk = await roomRmk(instanceContext, sqlite, roomId)
        let changed = false
        const dirtyRows = new Map()
        const markChanged = (row) => {
          changed = true
          if (row?.message_id) dirtyRows.set(row.message_id, row)
        }
        for (const row of rows) {
          if (row.deleted_at == null && isMlsControlType(row.content_type)) {
            if (row.ciphertext && row.ciphertext.length) {
              await applyMlsControlRow(instanceContext, sqlite, roomId, row)
            }
            if (removeMessagePending(row.message_id)) changed = true
            if (row.decrypt_state != null) {
              row.decrypt_state = null
              markChanged(row)
            }
            continue
          }
          if (row.deleted_at != null ||
              (isProtocolContentType(row.content_type) && row.content_type !== 'room-key')) {
            if (removeMessagePending(row.message_id)) changed = true
            if (row.decrypt_state != null) {
              row.decrypt_state = null
              markChanged(row)
            }
            continue
          }
          if (row.plaintext != null) {
            if (removeMessagePending(row.message_id)) changed = true
            if (row.decrypt_state != null) {
              row.decrypt_state = null
              markChanged(row)
            }
            continue
          }
          if (!row.ciphertext || !row.ciphertext.length) continue
          try {
            const isBotMessage = row.sender_type === 'bot'
            let rawPlaintext = null
            let decoded = null
            let isRoomKey = false
            if (isBotMessage) {
              const outcome = await decryptBotRoomRow(instanceContext, sqlite, roomId, row, { rmk })
              if (outcome?.invalidSignature) {
                row.bot_signature_valid = 0
                row.decrypt_state = 'invalid'
                row.plaintext = null
                markChanged(row)
                if (removeMessagePending(row.message_id)) changed = true
                continue
              }
              if (!outcome) {
                const history = isHistoryRow(row, joinedAt)
                const nextState = history ? 'history' : 'pending'
                if (row.decrypt_state !== nextState) {
                  row.decrypt_state = nextState
                  markChanged(row)
                }
                if (history) {
                  if (removeMessagePending(row.message_id)) changed = true
                } else {
                  addMessagePending(instanceContext, roomId, row.message_id, { notify: false })
                }
                continue
              }
              decoded = outcome.decoded
              row.bot_signature_valid = outcome.verified === true ? 1 : null
            } else {
              const envelope = decodeRoomEnvelope(row.ciphertext)
              if (mls.hasGroup(roomId)) {
                try {
                  const decrypted = await mls.decryptMessage(roomId, envelope ? envelope.mls : row.ciphertext)
                  if (typeof decrypted?.plaintext === 'string') rawPlaintext = decrypted.plaintext
                } catch {}
              }
              if (rawPlaintext == null && envelope?.history && rmk) {
                try {
                  rawPlaintext = await decryptRoomHistoryCopy(rmk, envelope.history, roomId)
                } catch {}
              }
              if (rawPlaintext == null) {
                if (row.content_type === 'room-key') {
                  if (removeMessagePending(row.message_id)) changed = true
                  continue
                }
                const history = isHistoryRow(row, joinedAt)
                const nextState = history ? 'history' : 'pending'
                if (row.decrypt_state !== nextState) {
                  row.decrypt_state = nextState
                  markChanged(row)
                }
                if (history) {
                  if (removeMessagePending(row.message_id)) changed = true
                } else {
                  addMessagePending(instanceContext, roomId, row.message_id, { notify: false })
                }
                continue
              }
              isRoomKey = await handleRoomKey(instanceContext, roomId, rawPlaintext)
              decoded = isRoomKey
                ? { text: '', attachments: [], mentions: [], senderName: null, senderAvatar: undefined, profileUpdate: false }
                : decodeMessage(rawPlaintext)
              if (decoded.profileUpdate) {
                await cachePeerProfile(instanceContext, sqlite, row.sender_id, decoded.senderName, decoded.senderAvatar)
                row.content_type = 'profile'
                row.plaintext = null
                row.decrypt_state = null
                markChanged(row)
                if (removeMessagePending(row.message_id)) changed = true
                continue
              }
            }
            if (decoded.attachmentVariants) {
              await applyIncomingAttachmentVariants(sqlite, roomId, row.sender_id, decoded.attachmentVariants)
              row.content_type = 'attachment-variants'
              row.plaintext = null
              row.decrypt_state = null
              markChanged(row)
              if (removeMessagePending(row.message_id)) changed = true
              continue
            }
            if (row.edit_of) {
              if (decoded.attachments.length > 0) {
                await persistAttachmentManifest(sqlite, row.edit_of, roomId, decoded.attachments)
              }
              if (!isBotMessage) {
                await cachePeerProfile(instanceContext, sqlite, row.sender_id, decoded.senderName, decoded.senderAvatar)
              }
              row.plaintext = decoded.text
              row.decrypt_state = null
              markChanged(row)
              await applyEditToOriginal(sqlite, row.edit_of, row, decoded)
              if (removeMessagePending(row.message_id)) changed = true
              continue
            }
            if (decoded.attachments.length > 0) {
              await persistAttachmentManifest(sqlite, row.message_id, roomId, decoded.attachments)
            }
            if (!isBotMessage) {
              await cachePeerProfile(instanceContext, sqlite, row.sender_id, decoded.senderName, decoded.senderAvatar)
            }
            row.plaintext = decoded.text
            row.mentions = decoded.mentions.length > 0 ? JSON.stringify(decoded.mentions) : null
            row.voice = decoded.voice ? JSON.stringify(decoded.voice) : null
            row.link_preview = decoded.linkPreview ? JSON.stringify(decoded.linkPreview) : null
            row.sticker = decoded.sticker ? JSON.stringify(decoded.sticker) : null
            if (decoded.expiresAt) row.expires_at = decoded.expiresAt
            row.content_type = isRoomKey ? 'room-key' : 'application'
            row.decrypt_state = null
            markChanged(row)
            if (removeMessagePending(row.message_id)) changed = true
            if (isRoomKey) await refreshRoomMetadata(instanceContext, sqlite, roomId, { notify })
          } catch {}
        }
        if (rmk) {
          try {
            if (await repairMissingAttachments(instanceContext, roomId, sqlite, rmk)) changed = true
          } catch {}
        }
        if (dirtyRows.size > 0) {
          try {
            await flushMessageRows(sqlite, [...dirtyRows.values()])
          } catch {}
        }
        if (changed && notify) notifyRooms()
        return changed
      }

      const historyFirstPage = new Set()
      const backgroundHistoryInFlight = new Set()
      const backgroundHistoryPaused = new Map()

      const isBackgroundWorkPaused = (ctx) => (
        ctx.lifecycle.isForeground() === false ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      )

      const scheduleBackgroundHistorySync = (instanceContext, roomId, sqlite = null) => {
        const key = historyKey(instanceContext, roomId)
        if (historySynced.has(key) || backgroundHistoryInFlight.has(key)) return
        if (isBackgroundWorkPaused(instanceContext)) {
          backgroundHistoryPaused.set(key, roomId)
          return
        }
        backgroundHistoryInFlight.add(key)
        setTimeout(() => {
          void (async () => {
            try {
              if (isBackgroundWorkPaused(instanceContext)) {
                backgroundHistoryPaused.set(key, roomId)
                return
              }
              const db = sqlite ?? await getSqlite(instanceContext)
              if (!db) return
              backgroundHistoryPaused.delete(key)
              await syncRoomHistory(instanceContext, roomId, db, {
                maxPages: 20,
                decrypt: 'none',
                background: true
              })
            } catch {} finally {
              backgroundHistoryInFlight.delete(key)
            }
          })()
        }, 0)
      }

      const resumeBackgroundHistory = (instanceContext) => {
        if (isBackgroundWorkPaused(instanceContext)) return
        for (const [key, roomId] of [...backgroundHistoryPaused.entries()]) {
          backgroundHistoryPaused.delete(key)
          scheduleBackgroundHistorySync(instanceContext, roomId)
        }
      }

      const syncRoomHistory = async (instanceContext, roomId, sqlite, options = {}) => {
        if (!sqlite) return
        const key = historyKey(instanceContext, roomId)
        if (historyInFlight.has(key)) return historyInFlight.get(key)
        if (!options.force && historySynced.has(key)) return
        if (!options.force && (historyRetryAfter.get(key) ?? 0) > Date.now()) return
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return
        // Local-only rooms do not exist on the server: never fetch history for
        // them (the 404 would otherwise trigger a room notification loop).
        const roomRow = await sqlite.repos.rooms.get(roomId).catch(() => null)
        if (roomRow && !roomRow.server_room) {
          if (!options.since) historySynced.add(key)
          return
        }
        const maxPages = Math.max(1, Math.min(20, Number(options.maxPages) || 20))
        const decryptMode = options.decrypt ?? 'all'
        const notifySyncing = !options.background && options.notifySyncing !== false
        const task = (async () => {
          if (notifySyncing) beginRoomSync(roomId)
          let pagesFetched = 0
          let inserted = 0
          let rowsChanged = false
          let decryptedChanged = false
          let exhausted = false
          try {
            let cursor = options.since
              ? { epoch: options.since.epoch, seq: options.since.seq }
              : null
            for (let page = 0; page < maxPages; page += 1) {
              if (options.background && isBackgroundWorkPaused(instanceContext)) {
                backgroundHistoryPaused.set(key, roomId)
                return { inserted, changed: rowsChanged }
              }
              const query = cursor
                ? `?since_epoch=${encodeURIComponent(cursor.epoch)}&since_seq=${encodeURIComponent(cursor.seq)}&limit=100`
                : '?limit=100'
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages${query}`, {
                headers: { authorization: `Bearer ${token}` }
              })
              if (!res.ok) {
                if (res.status === 403 || res.status === 404) {
                  if (!options.since) historySynced.add(key)
                } else {
                  historyRetryAfter.set(key, Date.now() + HISTORY_RETRY_MS)
                }
                return { inserted, changed: rowsChanged }
              }
              const body = await res.json().catch(() => ({}))
              const messages = Array.isArray(body) ? body : (body.messages ?? [])
              pagesFetched += 1
              const ids = messages.map((entry) => entry?.id).filter(Boolean)
              const existingById = await loadMessagesByIds(sqlite, ids)
              const room = existingById.size > 0 || messages.length > 0
                ? await sqlite.repos.rooms.get(roomId).catch(() => null)
                : null
              const joinedAt = Number(room?.joined_at ?? 0) || 0
              const upserts = []
              for (const entry of messages) {
                if (!entry?.id || entry.ciphertext == null) continue
                const bytes = typeof entry.ciphertext === 'string'
                  ? decodeBase64Url(entry.ciphertext)
                  : new Uint8Array(entry.ciphertext)
                const existing = existingById.get(entry.id)
                if (existing) {
                  // Fill a missing wire from the authoritative server row (the
                  // legacy placeholder migration clears corrupted wire to '')
                  // and reconcile cursor fields: a realtime commit event can
                  // have been stored with the post-commit epoch, hiding the
                  // commit from the local MLS epoch gate until re-fetched.
                  const missingWire = !existing.ciphertext || existing.ciphertext.length === 0
                  const serverEpoch = Number(entry.epoch ?? existing.epoch ?? 0)
                  const serverSeq = Number(entry.seq ?? existing.seq ?? 0)
                  const cursorChanged = Number(existing.epoch ?? 0) !== serverEpoch ||
                    Number(existing.seq ?? 0) !== serverSeq
                  const serverReplyTo = entry.reply_to ?? null
                  const replyToChanged = (existing.reply_to ?? null) !== serverReplyTo
                  if (missingWire || cursorChanged || replyToChanged) {
                    const serverType = normalizeContentType(entry.content_type ?? existing.content_type)
                    const contentType = isProtocolContentType(existing.content_type)
                      ? existing.content_type
                      : serverType
                    const createdAt = Date.parse(entry.created_at ?? '') || existing.created_at
                    const keepPlaintext = existing.plaintext != null
                    const decryptState = keepPlaintext
                      ? existing.decrypt_state ?? null
                      : existing.decrypt_state ?? (missingWire ? 'pending' : null)
                    const serverSenderType = entry.sender_type ?? existing.sender_type ?? 'user'
                    const serverBotLeaf = entry.bot_key_leaf_index ?? entry.bot_kt_leaf_index ?? existing.bot_key_leaf_index ?? null
                    const serverBotSignature = entry.bot_signature ?? existing.bot_signature ?? null
                    const botMetaChanged = serverSenderType !== (existing.sender_type ?? 'user') ||
                      (serverBotLeaf ?? null) !== (existing.bot_key_leaf_index ?? null) ||
                      (serverBotSignature ?? null) !== (existing.bot_signature ?? null)
                    await sqlite.driver.run(
                      'UPDATE messages SET ciphertext = ?, epoch = ?, seq = ?, content_type = ?, sender_id = ?, sender_type = ?, bot_key_leaf_index = ?, bot_signature = ?, reply_to = ?, decrypt_state = ?, created_at = ? WHERE message_id = ?',
                      [
                        missingWire ? bytes : existing.ciphertext,
                        serverEpoch,
                        serverSeq,
                        contentType,
                        entry.sender_id ?? existing.sender_id,
                        serverSenderType,
                        serverBotLeaf,
                        serverBotSignature,
                        serverReplyTo,
                        decryptState,
                        createdAt,
                        existing.message_id
                      ]
                    )
                    if (botMetaChanged || missingWire) {
                      await sqlite.driver.run(
                        'UPDATE messages SET bot_signature_valid = NULL, plaintext = NULL WHERE message_id = ?',
                        [existing.message_id]
                      ).catch(() => {})
                    }
                    rowsChanged = true
                    if (missingWire && !keepPlaintext && !isProtocolContentType(contentType)) {
                      const nextRow = {
                        ...existing,
                        created_at: createdAt,
                        content_type: contentType,
                        decrypt_state: decryptState
                      }
                      if (isHistoryRow(nextRow, joinedAt)) removeMessagePending(existing.message_id)
                      else addMessagePending(instanceContext, roomId, existing.message_id)
                    }
                  }
                  continue
                }
                upserts.push({
                  message_id: entry.id,
                  room_id: entry.room_id ?? roomId,
                  sender_id: entry.sender_id ?? entry.sender_type ?? 'member',
                  sender_type: entry.sender_type ?? 'user',
                  bot_key_leaf_index: entry.bot_key_leaf_index ?? entry.bot_kt_leaf_index ?? null,
                  bot_signature: entry.bot_signature ?? null,
                  bot_signature_valid: null,
                  epoch: Number(entry.epoch ?? 0),
                  seq: Number(entry.seq ?? 0),
                  content_type: normalizeContentType(entry.content_type),
                  ciphertext: bytes,
                  reply_to: entry.reply_to ?? null,
                  edit_of: entry.edit_of ?? null,
                  edit_sequence: Number(entry.edit_sequence ?? 0),
                  edited_at: entry.edited_at ? Date.parse(entry.edited_at) || null : null,
                  created_at: Date.parse(entry.created_at ?? '') || Date.now()
                })
              }
              if (upserts.length > 0) {
                inserted += upserts.length
                rowsChanged = true
                if (typeof sqlite.repos.messages.upsertMany === 'function') {
                  await sqlite.repos.messages.upsertMany(upserts)
                } else {
                  for (const row of upserts) await sqlite.repos.messages.upsert(row)
                }
              }
              if (!body.has_more || !body.next_cursor) {
                exhausted = true
                break
              }
              cursor = body.next_cursor
              if (page + 1 >= maxPages) break
            }
            if (!options.since) {
              if (exhausted || maxPages >= 20) historySynced.add(key)
              else if (pagesFetched > 0) historyFirstPage.add(key)
            }
            if (!options.background && (rowsChanged || !options.since)) {
              try {
                if (decryptMode === 'all') {
                  decryptedChanged = Boolean(await decryptRoomHistory(instanceContext, roomId, sqlite))
                } else if (decryptMode === 'recent') {
                  decryptedChanged = Boolean(await decryptRoomHistory(instanceContext, roomId, sqlite, {
                    scope: 'recent',
                    limit: Number(options.recentLimit) || 50,
                    notify: false
                  }))
                }
              } catch {}
            }
            return { inserted, changed: rowsChanged || decryptedChanged }
          } catch {
            historyRetryAfter.set(key, Date.now() + HISTORY_RETRY_MS)
            return { inserted, changed: rowsChanged || decryptedChanged }
          } finally {
            if (notifySyncing) endRoomSync(roomId)
          }
        })()
        historyInFlight.set(key, task)
        try {
          return await task
        } finally {
          historyInFlight.delete(key)
        }
      }

      const catchUpRoomMessages = async (ctx, roomId, sqlite = null) => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return false
        const db = sqlite ?? await getSqlite(ctx)
        if (!db) return false
        const room = await db.repos.rooms.get(roomId).catch(() => null)
        if (!room || !room.server_room || room.left_at) return false
        const since = await latestServerCursorFor(db, roomId)
        const result = await syncRoomHistory(ctx, roomId, db, {
          force: true,
          since,
          decrypt: 'all',
          notifySyncing: false
        })
        if (result?.inserted > 0 || result?.changed) {
          notifyRooms()
          return true
        }
        return false
      }

      const catchUpRoomNow = async (ctx, roomId, sqlite = null, { force = false, throttleMs = 2000 } = {}) => {
        if (!roomId) return false
        const key = `${ctx.auth.session()?.user_id ?? ''}:${roomId}`
        const now = Date.now()
        if (!force && now - (roomCatchUpAt.get(key) ?? 0) < throttleMs) return false
        roomCatchUpAt.set(key, now)
        return catchUpRoomMessages(ctx, roomId, sqlite)
      }

      const catchUpRoomMls = async (ctx, roomId, sqlite = null) => {
        const db = sqlite ?? await getSqlite(ctx)
        if (!db) return false
        const room = await db.repos.rooms.get(roomId).catch(() => null)
        if (!room || !room.server_room || room.left_at) return false
        const mls = ctx.crypto.mls()
        if (!mls || typeof mls.getEpoch !== 'function') return false
        if (!mls.hasGroup(roomId)) {
          try {
            if (!(await ensureMlsGroup(ctx, roomId))) return false
          } catch {
            return false
          }
        }
        const epoch = Number(await mls.getEpoch(roomId))
        if (!Number.isFinite(epoch)) return false
        const key = `${ctx.auth.session()?.user_id ?? ''}:${roomId}`
        roomCatchUpAt.set(key, Date.now())
        // Anchor on the local MLS epoch, not the latest stored message cursor:
        // the room may already contain messages from a later epoch while our
        // group is stuck one or more commits behind. Re-fetching from the
        // previous epoch from seq 0 includes the commit stored at
        // `(localEpoch, 0)` and repairs its stored epoch metadata.
        const since = epoch > 0 ? { epoch: epoch - 1, seq: 0 } : null
        const result = await syncRoomHistory(ctx, roomId, db, {
          force: true,
          since,
          decrypt: 'all',
          notifySyncing: false
        })
        if (result?.inserted > 0 || result?.changed) notifyRooms()
        return Boolean(result?.inserted > 0 || result?.changed)
      }

      const catchUpMlsRooms = (ctx, onlyRoomId = null) => Promise.resolve((async () => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return
        const rooms = onlyRoomId
          ? [await sqlite.repos.rooms.get(onlyRoomId)].filter(Boolean)
          : (await sqlite.repos.rooms.all()).filter((room) => !room.left_at && room.server_room)
        for (const room of rooms) {
          if (!room || room.left_at || !room.server_room) continue
          try { await catchUpRoomMls(ctx, room.room_id, sqlite) } catch {}
        }
      })()).catch(() => {})

      /**
       * Persists an authoritative server join boundary without disturbing
       * explicit per-message decrypt states.
       */
      const applyAuthoritativeJoinedAt = async (ctx, sqlite, roomId, joinedAt) => {
        if (!sqlite || !roomId || !(Number(joinedAt) > 0)) return false
        const existing = await sqlite.repos.rooms.get(roomId).catch(() => null)
        const now = Date.now()
        await sqlite.repos.rooms.upsert(existing
          ? { ...existing, joined_at: Number(joinedAt), server_room: 1 }
          : {
              room_id: roomId,
              name: null,
              created_at: now,
              updated_at: now,
              joined_at: Number(joinedAt),
              server_room: 1
            })
        return classifyRoomMessages(ctx, sqlite, roomId).catch(() => false)
      }

      /** Authoritative join time for the local user from GET /rooms/:id/members. */
      const resolveSelfJoinedAt = async (ctx, roomId) => {
        const token = getToken()
        const selfId = ctx.auth.session()?.user_id ?? null
        if (!token || !selfId || typeof globalThis.fetch !== 'function') return 0
        try {
          const { members, truncated } = await fetchRoomMembers(roomId, { token })
          if (truncated) return 0
          const self = members.find((member) => !member.isBot && member.userId === selfId)
          return parseServerTime(self?.joinedAt)
        } catch {
          return 0
        }
      }

      // Removed members/clients stay in the MLS group until a remaining
      // member commits the remove: the server queues them, any member applies
      // them in the background.
      const processPendingRemovesForRooms = (ctx, onlyRoomId = null) => Promise.resolve((async () => {
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return
        let clientId = null
        try {
          const { getClientId } = await import('../lib/auth/client-id.js')
          clientId = getClientId()
        } catch {}
        const rooms = onlyRoomId
          ? [await sqlite.repos.rooms.get(onlyRoomId)].filter(Boolean)
          : await sqlite.repos.rooms.all()
        for (const room of rooms) {
          if (!room || room.left_at || !room.server_room) continue
          await ctx.crypto.mlsSync
            ?.processPendingRemoves?.({ roomId: room.room_id, clientId })
            .catch(() => {})
        }
      })()).catch(() => {})

      // Pending user-target MLS adds are completed by any existing member.
      const processPendingAddsForRooms = (ctx, onlyRoomId = null) => Promise.resolve((async () => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return
        let clientId = 'client-web'
        try {
          const { getClientId } = await import('../lib/auth/client-id.js')
          clientId = getClientId()
        } catch {}
        const rooms = onlyRoomId
          ? [await sqlite.repos.rooms.get(onlyRoomId)].filter(Boolean)
          : (await sqlite.repos.rooms.all()).filter((room) => !room.left_at && room.server_room)
        for (const room of rooms) {
          if (!room || room.left_at || !room.server_room) continue
          try {
            await ctx.crypto.mlsSync.processPendingAdds({
              roomId: room.room_id,
              clientId
            })
          } catch {}
        }
      })()).catch(() => {})

      // Owner-side membership reconciliation: server members missing from the
      // local MLS roster are repaired with an owner-only welcome.
      const ownerReconcileAttempts = new Map()
      const OWNER_RECONCILE_RETRY_MS = 5 * 60_000
      const reconcileOwnerRooms = (ctx, onlyRoomId = null) => Promise.resolve((async () => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return
        const mls = ctx.crypto.mls()
        if (!mls || (typeof mls.hasClient !== 'function' && typeof mls.hasUser !== 'function')) return
        const rooms = onlyRoomId
          ? [await sqlite.repos.rooms.get(onlyRoomId)].filter(Boolean)
          : (await sqlite.repos.rooms.all()).filter((room) => !room.left_at && room.server_room)
        for (const room of rooms) {
          const roomId = room?.room_id
          if (!roomId || room.left_at || !room.server_room) continue
          let role = roomRoles.get(roomId) ?? null
          if (!role) {
            try {
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
                headers: { authorization: `Bearer ${token}` }
              })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                const info = body.room ?? body
                if (info?.current_user_role) {
                  roomRoles.set(roomId, String(info.current_user_role))
                  role = roomRoles.get(roomId)
                }
              }
            } catch {}
          }
          if (role !== 'owner') continue

          let hasGroup = Boolean(mls.hasGroup(roomId))
          if (!hasGroup) {
            try { hasGroup = Boolean(await ensureMlsGroup(ctx, roomId)) } catch {}
          }
          if (!hasGroup) continue

          let clients = []
          try {
            const res = await fetch(
              `/api/v1/rooms/${encodeURIComponent(roomId)}/mls/clients`,
              { headers: { authorization: `Bearer ${token}` } }
            )
            if (!res.ok) continue
            const body = await res.json().catch(() => ({}))
            clients = Array.isArray(body.clients) ? body.clients : []
          } catch {
            continue
          }

          const pendingKeys = new Set()
          try {
            const res = await fetch(
              `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds`,
              { headers: { authorization: `Bearer ${token}` } }
            )
            if (res.ok) {
              const body = await res.json().catch(() => ({}))
              for (const row of body.pending_adds ?? []) {
                if (row?.target_user_id && row?.target_client_id) {
                  pendingKeys.add(`${row.target_user_id}:${row.target_client_id}`)
                }
              }
            }
          } catch {}

          const missingUsers = new Set()
          for (const client of clients) {
            const userId = client?.user_id
            const clientId = client?.client_id
            if (!userId || !clientId) continue
            if (pendingKeys.has(`${userId}:${clientId}`)) continue
            let present = false
            try {
              if (typeof mls.hasClient === 'function') {
                present = Boolean(await mls.hasClient(roomId, userId, clientId))
              } else if (typeof mls.hasUser === 'function') {
                present = Boolean(await mls.hasUser(roomId, userId))
              }
            } catch {
              present = false
            }
            if (!present) missingUsers.add(userId)
          }

          for (const userId of missingUsers) {
            const attemptKey = `${roomId}:${userId}`
            const now = Date.now()
            if ((ownerReconcileAttempts.get(attemptKey) ?? 0) > now) continue
            ownerReconcileAttempts.set(attemptKey, now + OWNER_RECONCILE_RETRY_MS)
            try {
              await ctx.crypto.mlsSync.addMember({
                roomId,
                targetUserId: userId
              })
            } catch {}
          }
        }
      })()).catch(() => {})

      const parseCardData = (value) => {
        if (!value) return null
        try { return JSON.parse(value) } catch { return null }
      }

      const toLocalMessage = (row) => ({
        id: row.id,
        roomId: row.room_id,
        content: row.content,
        sourceExtId: row.speaker,
        contentType: row.content_type ?? 'text',
        cardData: parseCardData(row.card_data),
        createdAt: row.created_at
      })

      const toLocalRow = (entry) => ({
        id: entry.id,
        room_id: entry.roomId,
        speaker: entry.sourceExtId ?? 'core.chat',
        content: entry.content,
        content_type: entry.contentType ?? 'text',
        card_data: entry.cardData ? JSON.stringify(entry.cardData) : null,
        created_at: entry.createdAt
      })

      const toRoom = (row) => ({
        id: row.room_id,
        name: row.name,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        memberCount: roomMemberCounts.get(row.room_id) ?? 0
      })

      const readLocalRooms = async (sqlite) => {
        if (!sqlite) return []
        const all = (await sqlite.repos.rooms.all())
          // Left rooms keep their rows (and local history) but are not part
          // of the conversation list any more.
          .filter((row) => !row.left_at)
          .map(toRoom)
        const positions = new Map((await sqlite.repos.roomOrder.all()).map((row) => [row.room_id, row.position]))
        return all.sort((a, b) => {
          const pa = positions.get(a.id)
          const pb = positions.get(b.id)
          if (pa != null && pb != null) return pa - pb
          if (pa != null) return -1
          if (pb != null) return 1
          return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
        })
      }

      /** Caches the limits and effective values from a `RoomWithRole` payload. */
      const rememberRoomLimits = (room) => {
        if (!room?.id) return
        roomModeration.set(room.id, room.moderation_override ?? null)
        roomLimits.set(room.id, {
          retentionDays: room.retention_days ?? null,
          effectiveRetentionDays: Number(room.effective_message_retention_days ?? 0),
          maxFileSizeBytes: room.max_file_size_bytes ?? null,
          effectiveMaxFileSizeBytes: Number(room.effective_max_file_size_bytes ?? 0)
        })
      }

      const decodeBase64Url = (value) => {
        let b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
      }

      const roomSecretsKey = async (instanceContext) => {
        const exportKey = await instanceContext.secureStorage.get('derived:identity_private_key')
        if (!exportKey) return null
        const bytes = typeof exportKey === 'string' ? decodeBase64Url(exportKey) : new Uint8Array(exportKey)
        return instanceContext.auth.roomSecretsKey(bytes) ?? null
      }

      const roomKeyPreferenceKey = (roomId) => `room:key:${String(roomId ?? '').trim()}`

      /** Mirrors a room RMK into the account's encrypted preference sync. */
      const backupRoomKey = async (ctx, roomId, rmkBase64) => {
        if (!roomId || !rmkBase64) return false
        try {
          await ctx.preferences.set(roomKeyPreferenceKey(roomId), rmkBase64)
          return true
        } catch {
          return false
        }
      }

      const readRoomKeyBackup = (ctx, roomId) => {
        const value = ctx.preferences.get(roomKeyPreferenceKey(roomId))
        if (typeof value === 'string' && value) return value
        if (value && typeof value === 'object' && typeof value.rmk === 'string') return value.rmk
        return null
      }

      /** Hydrates a missing local room secret from the synced account backup. */
      const hydrateRoomSecret = async (ctx, sqlite, roomId) => {
        const repo = sqlite?.repos?.roomSecrets
        if (!repo?.get || !repo?.upsert || !roomId) return null
        const existing = await Promise.resolve(repo.get(roomId)).catch(() => null)
        if (existing) return existing
        const backup = readRoomKeyBackup(ctx, roomId)
        if (!backup) return null
        const key = await roomSecretsKey(ctx)
        if (!key) return null
        try {
          const sealed = await encryptJson(key, backup)
          await repo.upsert({
            room_id: roomId,
            rmk_encrypted: new TextEncoder().encode(JSON.stringify(sealed)),
            created_at: Date.now()
          })
          invalidateRoomCaches(ctx, roomId)
          return await Promise.resolve(repo.get(roomId)).catch(() => null)
        } catch {
          return null
        }
      }

      const ensureRoomSecret = async (ctx, sqlite, roomId) => {
        const repo = sqlite?.repos?.roomSecrets
        if (!repo?.get || !roomId) return null
        const existing = await Promise.resolve(repo.get(roomId)).catch(() => null)
        return existing ?? hydrateRoomSecret(ctx, sqlite, roomId)
      }

      /** Current RMK bytes for a room, hydrating from account preferences if needed. */
      const roomRmk = async (ctx, sqlite, roomId) => {
        ensureUserCaches(ctx)
        const cached = roomRmkCache.get(roomId)
        if (cached) return cached
        const secret = await ensureRoomSecret(ctx, sqlite, roomId)
        if (!secret) return null
        return openRoomSecretsKey(ctx, secret, roomId)
      }

      const watchedRoomKeys = new Set()
      const watchRoomKeyPreference = (ctx, roomId) => {
        if (!roomId || watchedRoomKeys.has(roomId) || !ctx.preferences.subscribe) return
        watchedRoomKeys.add(roomId)
        ctx.preferences.subscribe(roomKeyPreferenceKey(roomId), async (value) => {
          if (!value) return
          const sqlite = await getSqlite(ctx)
          if (!sqlite) return
          invalidateRoomCaches(ctx, roomId)
          const before = (await sqlite.repos.rooms.get(roomId).catch(() => null))?.name ?? null
          const secret = await ensureRoomSecret(ctx, sqlite, roomId)
          if (!secret) return
          const refreshed = await refreshRoomMetadata(ctx, sqlite, roomId, { notify: false })
          if (!refreshed) return
          const after = (await sqlite.repos.rooms.get(roomId).catch(() => null))?.name ?? null
          if (after !== before) notifyRooms()
        })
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
          created_by: instanceContext.auth.session()?.user_id ?? null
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
        await backupRoomKey(instanceContext, room.id, bytesToBase64Url(rmk))
        invalidateRoomCaches(instanceContext, room.id)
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
        await backupRoomKey(instanceContext, roomId, roomKey.rmk)
        invalidateRoomCaches(instanceContext, roomId)
        return true
      }

      const openRoomSecretsKey = async (instanceContext, secret, roomId = null) => {
        ensureUserCaches(instanceContext)
        if (roomId) {
          const cached = roomRmkCache.get(roomId)
          if (cached) return cached
        }
        const key = await roomSecretsKey(instanceContext)
        if (!key || !secret?.rmk_encrypted) return null
        const sealed = JSON.parse(new TextDecoder().decode(secret.rmk_encrypted))
        const encoded = await decryptJson(key, sealed)
        const rmk = typeof encoded === 'string' ? decodeBase64Url(encoded) : new Uint8Array(encoded)
        if (roomId) roomRmkCache.set(roomId, rmk)
        return rmk
      }

      /** Wraps outbound MLS ciphertext with an RMK-encrypted portable history copy. */
      const sealOutboundCiphertext = async (instanceContext, roomId, mlsCiphertext, plaintext) => {
        const sqlite = await getSqlite(instanceContext)
        if (!sqlite) return mlsCiphertext
        const rmk = await roomRmk(instanceContext, sqlite, roomId)
        if (!rmk) return mlsCiphertext
        try {
          const history = await encryptRoomHistoryCopy(rmk, plaintext, roomId)
          return encodeRoomEnvelopeBase64(mlsCiphertext, history)
        } catch {
          return mlsCiphertext
        }
      }

      /**
       * Decrypts a wire message/edit/room-key payload via MLS first, then via
       * the RMK-encrypted portable history copy when this device lacks MLS state.
       */
      const decryptWireText = async (instanceContext, roomId, input) => {
        const envelope = decodeRoomEnvelope(input)
        const mlsWire = envelope ? envelope.mls : input
        const mls = instanceContext.crypto.mls()
        if (mls && !mls.hasGroup(roomId)) {
          try { await ensureMlsGroup(instanceContext, roomId) } catch {}
        }
        if (mls.hasGroup(roomId)) {
          try {
            const res = await mls.decryptMessage(roomId, mlsWire)
            if (typeof res?.plaintext === 'string') return res.plaintext
          } catch {}
        }
        if (envelope?.history) {
          const sqlite = await getSqlite(instanceContext)
          const rmk = await roomRmk(instanceContext, sqlite, roomId)
          if (rmk) {
            try { return await decryptRoomHistoryCopy(rmk, envelope.history, roomId) } catch {}
          }
        }
        return null
      }

      /** Re-decrypts a room's metadata and updates its local display name. */
      const refreshRoomMetadata = async (instanceContext, sqlite, roomId, { notify = true } = {}) => {
        try {
          watchRoomKeyPreference(instanceContext, roomId)
          ensureUserCaches(instanceContext)
          const row = await sqlite.repos.rooms.get(roomId)
          if (!row?.metadata_blob) return false
          const version = Number(row.metadata_version ?? 0)
          let cached = roomMetadataCache.get(roomId)
          if (!cached || cached.version !== version || cached.blobLength !== row.metadata_blob.byteLength) {
            const secret = await ensureRoomSecret(instanceContext, sqlite, roomId)
            if (!secret) return false
            const rmk = await openRoomSecretsKey(instanceContext, secret, roomId)
            if (!rmk) return false
            const metadata = await decryptRoomMetadata(
              rmk,
              JSON.parse(new TextDecoder().decode(row.metadata_blob))
            )
            cached = roomMetadataCache.set(roomId, {
              version,
              blobLength: row.metadata_blob.byteLength,
              metadata
            })
          }
          const metadata = cached.metadata
          const displayName = await roomDisplayNameForViewer(instanceContext, sqlite, roomId, metadata)
          const nextName = displayName || metadata?.name || null
          if (nextName && nextName !== row.name) {
            await sqlite.driver.run('UPDATE rooms SET name = ? WHERE room_id = ?', [nextName, roomId])
            if (notify) notifyRooms()
          }
          // The disappearing timer is room metadata: every member must see it.
          if (metadata?.disappearing_timer != null) {
            retentionTimers.set(roomId, Math.max(0, Number(metadata.disappearing_timer) || 0))
          }
          return true
        } catch {
          return false
        }
      }

      /** Pulls a room's encrypted metadata from the server and decrypts its name. */
      const fetchAndRefreshRoomMetadata = async (instanceContext, roomId) => {
        const token = getToken()
        if (!token || typeof globalThis.fetch !== 'function') return null
        const sqlite = await getSqlite(instanceContext)
        if (!sqlite) return null
        const stored = await sqlite.repos.rooms.get(roomId)
        // Local-only rooms (e.g. the default room) do not exist on the server.
        if (!stored) return null
        try {
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
            headers: { authorization: `Bearer ${token}` }
          })
          if (!res.ok) return null
          const body = await res.json().catch(() => ({}))
          const room = body.room ?? body
          if (room?.current_user_role) roomRoles.set(roomId, String(room.current_user_role))
          if (room) rememberRoomLimits({ ...room, id: room.id ?? roomId })
          const metadata = room?.metadata
          if (metadata == null || metadata === '') return null
          const version = Number(room?.metadata_version ?? 0)
          if (stored?.metadata_blob && stored.metadata_version === version) {
            return readRoomMetadata(instanceContext, roomId)
          }
          const now = await ensureRoomRow(sqlite, roomId)
          await sqlite.driver.run(
            'UPDATE rooms SET metadata_blob = ?, metadata_version = ?, updated_at = ? WHERE room_id = ?',
            [metadataFromWire(metadata), version, now, roomId]
          )
          roomMetadataCache.delete(roomId)
          await refreshRoomMetadata(instanceContext, sqlite, roomId)
          notifyRooms()
          return readRoomMetadata(instanceContext, roomId)
        } catch {
          return null
        }
      }

      const toRoomRow = (room) => ({
        room_id: room.id,
        name: room.name ?? null,
        created_at: room.createdAt ?? Date.now(),
        updated_at: room.updatedAt ?? room.createdAt ?? Date.now(),
        joined_at: room.joinedAt ?? Date.now()
      })

      // The server stores room metadata as a base64url string; locally it is
      // kept as the raw JSON bytes so it can be decryptd directly.
      const metadataToWire = (blob) => {
        const bytes = blob instanceof Uint8Array ? blob : new TextEncoder().encode(String(blob))
        let binary = ''
        for (const byte of bytes) binary += String.fromCharCode(byte)
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      }
      const metadataFromWire = (value) => {
        let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) base64 += '='
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      }

      /** Ensures a rooms row exists before metadata columns are updated. */
      const ensureRoomRow = async (sqlite, roomId) => {
        const now = Date.now()
        await sqlite.driver.run(
          'INSERT INTO rooms (room_id, created_at, updated_at, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT (room_id) DO NOTHING',
          [roomId, now, now, now]
        )
        return now
      }

      /** Decrypts a room's metadata from its RMK, or null. */
      const readRoomMetadata = async (ctx, roomId) => {
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return null
        ensureUserCaches(ctx)
        watchRoomKeyPreference(ctx, roomId)
        const row = await sqlite.repos.rooms.get(roomId)
        if (!row?.metadata_blob) return null
        const version = Number(row.metadata_version ?? 0)
        const cached = roomMetadataCache.get(roomId)
        if (cached && cached.version === version && cached.blobLength === row.metadata_blob.byteLength) {
          return cached.metadata
        }
        const secret = await ensureRoomSecret(ctx, sqlite, roomId)
        if (!secret) return null
        const rmk = await openRoomSecretsKey(ctx, secret, roomId)
        if (!rmk) return null
        try {
          const metadata = await decryptRoomMetadata(rmk, JSON.parse(new TextDecoder().decode(row.metadata_blob)))
          roomMetadataCache.set(roomId, {
            version,
            blobLength: row.metadata_blob.byteLength,
            metadata
          })
          return metadata
        } catch {
          return null
        }
      }

      /**
       * Encrypts metadata with the room RMK and stores it locally.
       * @returns {Promise<string | null>} the wire blob, or null without an RMK
       */
      const storeRoomMetadata = async (ctx, roomId, metadata) => {
        const sqlite = await getSqlite(ctx)
        const secret = await ensureRoomSecret(ctx, sqlite, roomId)
        if (!sqlite || !secret) return null
        const rmk = await openRoomSecretsKey(ctx, secret, roomId)
        if (!rmk) return null
        const blob = new TextEncoder().encode(JSON.stringify(await encryptRoomMetadata(rmk, metadata)))
        const now = await ensureRoomRow(sqlite, roomId)
        roomMetadataCache.delete(roomId)
        const displayName = await roomDisplayNameForViewer(ctx, sqlite, roomId, metadata)
        const storedName = displayName || metadata?.name || null
        await sqlite.driver.run(
          'UPDATE rooms SET metadata_blob = ?, metadata_version = metadata_version + 1, name = COALESCE(?, name), updated_at = ? WHERE room_id = ?',
          [blob, storedName, now, roomId]
        )
        return blob
      }

      /** Stores encrypted metadata and PATCHes it to the server. */
      const persistRoomMetadata = async (ctx, roomId, metadata) => {
        const sqlite = await getSqlite(ctx)
        const wire = await storeRoomMetadata(ctx, roomId, metadata)
        if (!wire) return null
        notifyRooms()
        const token = getToken()
        if (token && typeof globalThis.fetch === 'function') {
          try {
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
              method: 'PATCH',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
              body: JSON.stringify({ metadata: metadataToWire(wire) })
            })
            if (res.ok) {
              const body = await res.json().catch(() => ({}))
              if (body.metadata_version) {
                await sqlite?.driver.run(
                  'UPDATE rooms SET metadata_version = ? WHERE room_id = ?',
                  [body.metadata_version, roomId]
                )
              }
            }
          } catch {}
        }
        return metadata
      }

      const selfDisplayName = (ctx) => {
        const session = ctx.auth.session()
        return String(
          ctx.storeActions.get('user')?.displayName ??
          session?.displayName ??
          session?.display_name ??
          ''
        ).trim()
      }

      /**
       * Legacy direct rooms stored the peer label as `metadata.name` only on
       * the creator. Recover that name for the local peer cache so a second
       * direct room with the same person resolves immediately.
       */
      const backfillLegacyPeerNames = async (ctx, sqlite) => {
        const token = getToken()
        const selfId = ctx.auth.session()?.user_id ?? null
        if (!sqlite || !token || !selfId) return false
        const rows = (await sqlite.repos.rooms.all().catch(() => []))
          .filter((row) => row && !row.left_at && row.server_room && row.metadata_blob)
        let changed = false
        for (const row of rows) {
          const metadata = await readRoomMetadata(ctx, row.room_id).catch(() => null)
          if (!metadata?.direct || metadata.member_names) continue
          if (String(metadata.created_by ?? '') !== String(selfId)) continue
          const legacyName = String(metadata.name ?? '').trim()
          if (!legacyName || legacyName === 'Untitled room') continue
          let peerId = directPeerCache.get(row.room_id) ?? null
          if (!peerId) {
            try {
              const { members, truncated } = await fetchRoomMembers(row.room_id, { token })
              if (truncated) continue
              const peers = members.filter((member) => !member.isBot && member.userId && member.userId !== selfId)
              if (peers.length !== 1) continue
              peerId = peers[0].userId
              directPeerCache.set(row.room_id, peerId)
            } catch {
              continue
            }
          }
          const existing = await sqlite.repos.users.get(peerId).catch(() => null)
          if (existing?.display_name) continue
          await sqlite.repos.users.upsert({
            user_id: peerId,
            display_name: legacyName,
            avatar_file_id: existing?.avatar_file_id ?? null,
            avatar_meta: existing?.avatar_meta ?? null,
            updated_at: Date.now()
          })
          roomDefaultAvatarCache.clear()
          notifyProfile(peerId)
          changed = true
        }
        return changed
      }

      /**
       * Ensures direct-room metadata carries this viewer's display name when a
       * snapshot already exists but omitted the creator (legacy nameless user).
       */
      const repairDirectRoomMetadata = async (ctx, sqlite) => {
        if (!sqlite) return false
        const selfId = ctx.auth.session()?.user_id ?? null
        const selfName = selfDisplayName(ctx)
        if (!selfId || !selfName) return false
        const rows = (await sqlite.repos.rooms.all().catch(() => []))
          .filter((row) => row && !row.left_at && row.server_room && row.metadata_blob)
        let changed = false
        for (const row of rows) {
          const metadata = await readRoomMetadata(ctx, row.room_id).catch(() => null)
          if (!metadata?.direct) continue
          const names = metadata.member_names && typeof metadata.member_names === 'object'
            ? metadata.member_names
            : null
          if (!names) continue
          if (String(names[selfId] ?? '').trim() === selfName) continue
          const next = {
            ...metadata,
            name_auto: true,
            member_names: { ...names, [selfId]: selfName }
          }
          if (await persistRoomMetadata(ctx, row.room_id, next)) changed = true
        }
        return changed
      }

      const repairRoomNames = async (ctx, sqlite = null) => {
        const db = sqlite ?? await getSqlite(ctx)
        if (!db) return false
        ensureUserCaches(ctx)
        let changed = false
        try { if (await repairDirectRoomMetadata(ctx, db)) changed = true } catch {}
        try { if (await updateAutoRoomDisplayNames(ctx, db)) changed = true } catch {}
        if (changed) notifyRooms()
        return changed
      }

      /**
       * Recomputes local titles for direct and auto-named group rooms. Used
       * after profile changes, nickname edits, and the one-time startup
       * backfill for rooms created before viewer-relative titles existed.
       */
      const updateAutoRoomDisplayNames = async (ctx, sqlite, { roomIds = null } = {}) => {
        if (!sqlite) return false
        let rows = []
        if (Array.isArray(roomIds)) {
          rows = (await Promise.all(
            roomIds.map((roomId) => sqlite.repos.rooms.get(roomId).catch(() => null))
          )).filter(Boolean)
        } else {
          rows = await sqlite.repos.rooms.all().catch(() => [])
        }
        let changed = false
        for (const row of rows) {
          if (!row || row.left_at || !row.metadata_blob) continue
          const metadata = await readRoomMetadata(ctx, row.room_id).catch(() => null)
          if (!metadata || (!metadata.direct && !metadata.name_auto)) continue
          const displayName = await roomDisplayNameForViewer(ctx, sqlite, row.room_id, metadata)
          const nextName = displayName || metadata.name || row.name
          if (nextName && nextName !== row.name) {
            await sqlite.driver.run('UPDATE rooms SET name = ? WHERE room_id = ?', [nextName, row.room_id])
            changed = true
          }
        }
        return changed
      }

      const reconcileRoomDisplayNames = async (ctx, sqlite) => {
        if (!sqlite) return false
        ensureUserCaches(ctx)
        const userId = ctx.auth.session()?.user_id ?? '__anon__'
        if (reconciledRoomNamesUserId === userId) return false
        reconciledRoomNamesUserId = userId
        let changed = false
        try { if (await backfillLegacyPeerNames(ctx, sqlite)) changed = true } catch {}
        try { if (await repairDirectRoomMetadata(ctx, sqlite)) changed = true } catch {}
        if (await updateAutoRoomDisplayNames(ctx, sqlite)) changed = true
        if (changed) notifyRooms()
        return changed
      }

      const textBytes = (value) => new TextEncoder().encode(value ?? '')

      const toMessageRow = (msg) => ({
        message_id: msg.id,
        room_id: msg.roomId,
        sender_id: msg.senderId ?? msg.bot?.id ?? msg.sender ?? 'member',
        sender_type: msg.senderType ?? (msg.bot ? 'bot' : 'user'),
        bot_key_leaf_index: msg.botKeyLeafIndex ?? msg.bot?.keyLeafIndex ?? null,
        bot_signature: msg.botSignature ?? null,
        bot_signature_valid: msg.botSignatureValid === true
          ? 1
          : msg.botSignatureValid === false
            ? 0
            : (msg.bot?.signatureValid === true ? 1 : (msg.bot?.signatureValid === false ? 0 : null)),
        epoch: msg.epoch ?? 0,
        seq: msg.seq ?? 0,
        content_type: 'application',
        ciphertext: msg.ciphertext instanceof Uint8Array
          ? msg.ciphertext
          : (Array.isArray(msg.ciphertext) ? new Uint8Array(msg.ciphertext) : undefined),
        plaintext: msg.plaintext ?? null,
        reply_to: typeof msg.replyTo === 'object' ? (msg.replyTo?.id ?? null) : (msg.replyTo ?? null),
        edit_of: msg.editOf ?? null,
        edit_sequence: msg.editSequence ?? 0,
        send_state: msg.sendState ?? 'sent',
        created_at: msg.createdAt ?? Date.now(),
        edited_at: msg.editedAt ?? null,
        deleted_at: msg.deleted ? Date.now() : null,
        expires_at: msg.expiresAt ?? null,
        mentions: Array.isArray(msg.mentions) && msg.mentions.length > 0
          ? JSON.stringify(msg.mentions)
          : null,
        voice: msg.voice ? JSON.stringify(msg.voice) : null,
        link_preview: msg.linkPreview ? JSON.stringify(msg.linkPreview) : null,
        sticker: msg.sticker ? JSON.stringify(msg.sticker) : null
      })

      const parseStoredVariants = (raw) => {
        if (!raw) return []
        try {
          const value = typeof raw === 'string' ? JSON.parse(raw) : raw
          return normalizeAttachmentVariants(value)
        } catch {
          return []
        }
      }

      const toAttachmentRow = (meta) => ({
        attachment_id: meta.id,
        message_id: meta.messageId ?? null,
        room_id: meta.roomId ?? '',
        file_id: meta.serverAttachmentId ?? meta.id,
        thumbnail_file_id: meta.thumbnailFileId ?? null,
        file_size: meta.size ?? 0,
        duration_seconds: meta.duration ?? null,
        padded_size: meta.paddedSize ?? meta.size ?? 0,
        content_type: meta.mimeType ?? 'application/octet-stream',
        file_name: meta.name ?? null,
        encryption_key: meta.inputKey ? textBytes(meta.inputKey) : null,
        encryption_salt: null,
        thumbnail_size: meta.thumbnailSize ?? null,
        thumbnail_padded_size: meta.thumbnailPaddedSize ?? null,
        thumbnail_key: meta.thumbnailKey ? textBytes(meta.thumbnailKey) : null,
        thumbnail_mime_type: meta.thumbnailMimeType ?? null,
        thumbnail_data: meta.thumbnailData ?? null,
        variants: Array.isArray(meta.variants) && meta.variants.length > 0
          ? JSON.stringify(meta.variants)
          : null,
        video_preset: meta.videoPreset ?? null,
        video_codec: meta.videoCodec ?? null,
        audio_codec: meta.audioCodec ?? null,
        created_at: meta.createdAt ?? meta.downloadedAt ?? null,
        downloaded_at: meta.downloadedAt ?? null
      })

      const toAttachmentMeta = (row) => ({
        id: row.attachment_id,
        serverAttachmentId: row.file_id,
        thumbnailFileId: row.thumbnail_file_id,
        thumbnailSize: row.thumbnail_size,
        thumbnailPaddedSize: row.thumbnail_padded_size,
        thumbnailKey: row.thumbnail_key ? new TextDecoder().decode(row.thumbnail_key) : null,
        thumbnailMimeType: row.thumbnail_mime_type ?? null,
        thumbnailData: row.thumbnail_data ?? null,
        name: row.file_name,
        mimeType: row.content_type,
        size: row.file_size,
        duration: row.duration_seconds ?? null,
        paddedSize: row.padded_size,
        originalPlaintextSize: row.file_size,
        encryptedSize: row.padded_size + 56 + 16 * Math.ceil(row.padded_size / 16384),
        inputKey: row.encryption_key ? new TextDecoder().decode(row.encryption_key) : null,
        encrypted: true,
        roomId: row.room_id,
        messageId: row.message_id || null,
        variants: parseStoredVariants(row.variants),
        videoPreset: row.video_preset ?? null,
        videoCodec: row.video_codec ?? null,
        audioCodec: row.audio_codec ?? null,
        createdAt: row.created_at ?? row.downloaded_at ?? 0
      })

      /** Persists attachment manifests that arrived inside an MLS payload. */
      const persistAttachmentManifest = async (sqlite, messageId, roomId, attachments) => {
        for (const manifest of attachments ?? []) {
          if (!manifest?.id) continue
          try {
            await sqlite.repos.attachments.upsert(toAttachmentRow({
              ...manifest,
              messageId,
              roomId
            }))
          } catch {}
        }
      }

      const writeAttachmentVariants = async (sqlite, attachmentId, incomingVariants) => {
        if (!sqlite?.repos?.attachments?.get) return null
        const row = await sqlite.repos.attachments.get(attachmentId).catch(() => null)
        if (!row) return null
        const existing = parseStoredVariants(row.variants)
        const merged = mergeAttachmentVariantMetadata(existing, incomingVariants)
        if (merged.length === 0 && existing.length === 0) return null
        await sqlite.repos.attachments.upsert({
          ...row,
          variants: JSON.stringify(merged)
        }).catch(() => {})
        const payload = {
          attachmentId,
          roomId: row.room_id,
          variants: merged
        }
        try {
          globalThis.dispatchEvent?.(new CustomEvent('atoll:attachment-variants', { detail: payload }))
        } catch {}
        return payload
      }

      const applyIncomingAttachmentVariants = async (sqlite, roomId, senderId, update) => {
        if (!sqlite || !update?.attachmentId || !Array.isArray(update.variants)) return null
        const row = await sqlite.repos.attachments.get(update.attachmentId).catch(() => null)
        if (!row?.message_id) return null
        const original = await sqlite.repos.messages.get(row.message_id).catch(() => null)
        if (!original) return null
        const originalRetained = !row.video_preset && Boolean(row.video_codec)
        const incoming = authorizeIncomingVideoVariants({
          senderId,
          originalSenderId: original.sender_id,
          primaryPreset: row.video_preset,
          originalRetained,
          variants: update.variants
        })
        if (incoming.length === 0) return null
        const payload = await writeAttachmentVariants(sqlite, update.attachmentId, incoming)
        if (payload) payload.roomId = roomId || payload.roomId
        return payload
      }

      /**
       * One-time repair for rows decrypted before attachment manifests were
       * persisted (the old realtime path inserted attachments before the
       * message row existed, failing the foreign key). The portable history
       * copy lets us recover the manifest without touching the MLS ratchet.
       */
      const repairMissingAttachments = async (instanceContext, roomId, sqlite, rmk) => {
        const userId = instanceContext.auth.session()?.user_id ?? ''
        const marker = `attachments-repair:v1:${userId}:${roomId}`
        if (attachmentRepairChecked.has(marker)) return false
        const already = sqlite.repos.processedEvents?.get
          ? await sqlite.repos.processedEvents.get(marker).catch(() => null)
          : null
        if (already) {
          attachmentRepairChecked.add(marker)
          return false
        }
        let changed = false
        try {
          const [rows, attachmentRows] = await Promise.all([
            sqlite.repos.messages.all().catch(() => []),
            sqlite.repos.attachments?.all?.().catch(() => []) ?? []
          ])
          const attachedMessages = new Set((attachmentRows ?? []).map((row) => row.message_id))
          const candidates = (rows ?? []).filter((row) =>
            row.room_id === roomId &&
            row.deleted_at == null &&
            row.edit_of == null &&
            row.content_type === 'application' &&
            row.plaintext != null &&
            !attachedMessages.has(row.message_id) &&
            row.ciphertext &&
            row.ciphertext.length > 0
          )
          for (const row of candidates) {
            try {
              const envelope = decodeRoomEnvelope(row.ciphertext)
              if (!envelope?.history) continue
              const rawPlaintext = await decryptRoomHistoryCopy(rmk, envelope.history, roomId)
              const decoded = decodeMessage(rawPlaintext)
              if (!decoded.attachments?.length) continue
              await persistAttachmentManifest(sqlite, row.message_id, roomId, decoded.attachments)
              const nextRow = {
                ...row,
                plaintext: decoded.text,
                mentions: decoded.mentions?.length ? JSON.stringify(decoded.mentions) : row.mentions ?? null,
                voice: decoded.voice ? JSON.stringify(decoded.voice) : row.voice ?? null,
                link_preview: decoded.linkPreview ? JSON.stringify(decoded.linkPreview) : row.link_preview ?? null,
                sticker: decoded.sticker ? JSON.stringify(decoded.sticker) : row.sticker ?? null,
                expires_at: decoded.expiresAt ?? row.expires_at ?? null
              }
              await sqlite.repos.messages.upsert(nextRow)
              changed = true
            } catch {}
          }
        } catch {}
        if (sqlite.repos.processedEvents?.upsert) {
          await sqlite.repos.processedEvents.upsert({
            event_id: marker,
            processed_at: Date.now()
          }).catch(() => {})
        }
        attachmentRepairChecked.add(marker)
        return changed
      }

      const aggregateReactions = (rows, me, excluded = new Set()) => {
        const grouped = new Map()
        // First-reacted order is the stable order used by the badge and list.
        const ordered = [...rows].sort((a, b) => (Number(a.created_at) || 0) - (Number(b.created_at) || 0))
        for (const reaction of ordered) {
          if (reaction.deleted_at != null) continue
          if (excluded.has(reaction.sender_id)) continue
          const entry = grouped.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, byMe: false, by: [] }
          entry.count += 1
          entry.by.push(reaction.sender_id)
          // Without a session the local sender convention is 'you'.
          if (reaction.sender_id === (me ?? 'you')) entry.byMe = true
          grouped.set(reaction.emoji, entry)
        }
        return [...grouped.values()]
      }

      const parseMentions = (value) => {
        if (!value) return []
        try {
          const parsed = JSON.parse(value)
          return Array.isArray(parsed) ? parsed : []
        } catch {
          return []
        }
      }

      const parseVoice = (value) => {
        if (!value) return null
        try {
          const parsed = JSON.parse(value)
          return parsed && typeof parsed === 'object' ? parsed : null
        } catch {
          return null
        }
      }

      const parseLinkPreview = (value) => {
        if (!value) return null
        try {
          return normalizeLinkPreview(JSON.parse(value))
        } catch {
          return null
        }
      }

      const parseSticker = (value) => {
        if (!value) return null
        try {
          return normalizeSticker(JSON.parse(value))
        } catch {
          return null
        }
      }

      const resolveBotProfileForMessage = (row, botProfiles = null) => {
        if (row?.sender_type !== 'bot') return null
        if (botProfiles?.has?.(row.sender_id)) return botProfiles.get(row.sender_id)
        const cached = botProfileCache.get(row.sender_id)
        return cached ? botProfileView(cached, row.sender_id) : null
      }

      const toMessage = (row, allRows, attachmentRows, reactionRows, me, excluded = new Set(), botProfiles = null) => {
        const storedAttachments = attachmentRows
          .filter((item) => item.message_id === row.message_id)
          .map(toAttachmentMeta)
        const pendingAttachments = outboundPendingAttachments.get(row.message_id) ?? []
        const attachments = [...storedAttachments, ...pendingAttachments]
        const attachment = attachments[0] ?? null
        const original = row.reply_to ? allRows.find((item) => item.message_id === row.reply_to) : null
        const originalLive = original && original.deleted_at == null ? original : null
        const originalAttachments = originalLive
          ? attachmentRows
              .filter((item) => item.message_id === original.message_id)
              .map(toAttachmentMeta)
          : []
        const replyAttachment = selectReplyAttachment(originalAttachments)
        const replyVoice = originalLive ? parseVoice(original.voice) : null
        const replySticker = originalLive ? parseSticker(original.sticker) : null
        const replyLinkPreview = originalLive ? parseLinkPreview(original.link_preview) : null
        const replyTranscript = originalLive && original.transcript
          ? {
              text: original.transcript,
              mode: original.transcript_mode ?? 'fast',
              transcribedAt: original.transcribed_at ?? null
            }
          : null
        const originalIsBot = original?.sender_type === 'bot'
        const originalBotProfile = originalIsBot ? resolveBotProfileForMessage(original, botProfiles) : null
        const replyTo = row.reply_to
          ? {
              id: row.reply_to,
              sender: (original?.sender_id === 'You' || (me && original?.sender_id === me))
                ? 'You'
                : (original?.sender_id ?? 'Member'),
              ...(originalIsBot
                ? {
                    senderType: 'bot',
                    bot: {
                      id: original?.sender_id ?? '',
                      displayName: originalBotProfile?.displayName ?? '',
                      handle: originalBotProfile?.handle ?? '',
                      deleted: Boolean(originalBotProfile?.deleted),
                      keyLeafIndex: original?.bot_key_leaf_index ?? null
                    }
                  }
                : {}),
              plaintext: original?.plaintext ?? '',
              expiresAt: original?.expires_at ?? null,
              expired: !original,
              deleted: Boolean(original?.deleted_at != null)
            }
          : null
        if (replyTo) {
          if (replyAttachment) replyTo.attachment = replyAttachment
          if (replyVoice) replyTo.voice = replyVoice
          if (replySticker) replyTo.sticker = replySticker
          if (replyLinkPreview) replyTo.linkPreview = replyLinkPreview
          if (replyTranscript) replyTo.transcript = replyTranscript
        }
        const pendingEntry = pendingMessages.get(row.message_id)
        const pending = Boolean(pendingEntry && !pendingEntry.failed)
        const failed = Boolean(pendingEntry?.failed)
        const isBot = row.sender_type === 'bot'
        const botProfile = isBot ? resolveBotProfileForMessage(row, botProfiles) : null
        const state = row.deleted_at != null
          ? 'ready'
          : pending
            ? 'pending'
            : failed
              ? 'failed'
              : row.plaintext == null
                ? (row.decrypt_state === 'history'
                    ? 'history'
                    : row.decrypt_state === 'invalid'
                      ? 'invalid'
                      : 'pending')
                : 'ready'
        return {
          id: row.message_id,
          roomId: row.room_id,
          plaintext: row.plaintext ?? '',
          state,
          sendState: row.send_state,
          sender: me && row.sender_id === me ? 'You' : row.sender_id,
          ...(isBot
            ? {
                senderType: 'bot',
                bot: {
                  id: row.sender_id,
                  displayName: botProfile?.displayName ?? '',
                  handle: botProfile?.handle ?? '',
                  status: botProfile?.status ?? 'unknown',
                  deleted: Boolean(botProfile?.deleted),
                  keyLeafIndex: row.bot_key_leaf_index ?? null,
                  signatureValid: row.bot_signature_valid === 1
                    ? true
                    : row.bot_signature_valid === 0
                      ? false
                      : null
                }
              }
            : {}),
          replyTo,
          attachment,
          attachments,
          mentions: parseMentions(row.mentions),
          voice: parseVoice(row.voice),
          transcript: row.transcript
            ? {
                text: row.transcript,
                mode: row.transcript_mode ?? 'fast',
                transcribedAt: row.transcribed_at ?? null
              }
            : null,
          linkPreview: parseLinkPreview(row.link_preview),
          sticker: parseSticker(row.sticker),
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
              'INSERT INTO rooms (room_id, created_at, updated_at, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT (room_id) DO NOTHING',
              [msg.roomId, msg.createdAt ?? Date.now(), msg.createdAt ?? Date.now(), msg.createdAt ?? Date.now()]
            )
          }
          const row = toMessageRow(msg)
          const existing = await sqlite.repos.messages.get(msg.id).catch(() => null)
          if (row.ciphertext === undefined) {
            const current = existing?.ciphertext
            row.ciphertext = current instanceof Uint8Array
              ? current
              : (current ? new Uint8Array(current) : new Uint8Array())
          }
          if (existing) {
            if (msg.senderType === undefined && !msg.bot) {
              row.sender_type = existing.sender_type ?? 'user'
            }
            if (msg.botKeyLeafIndex === undefined && msg.bot?.keyLeafIndex === undefined) {
              row.bot_key_leaf_index = existing.bot_key_leaf_index ?? null
            }
            if (msg.botSignature === undefined) {
              row.bot_signature = existing.bot_signature ?? null
            }
            if (msg.botSignatureValid === undefined && msg.bot?.signatureValid === undefined) {
              row.bot_signature_valid = existing.bot_signature_valid ?? null
            }
          }
          await sqlite.repos.messages.upsert(row)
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

      const notifyLocal = (roomId, detail = null) => {
        for (const cb of localListeners) cb(roomId, detail)
      }

      const notifyRooms = () => {
        for (const cb of roomListeners) cb()
      }

      const notifyDraft = (roomId, draft) => {
        for (const cb of draftListeners) cb({ roomId, draft })
      }

      const draftCacheKey = (ctx, roomId) =>
        `${ctx.auth.session()?.user_id ?? ''}:${roomId}`

      const notifyProfile = (userId) => {
        for (const cb of profileListeners) cb(userId)
      }

      const notifyReadState = (roomId) => {
        for (const cb of readStateListeners) cb(roomId)
      }

      /**
       * Attachment kinds (and the stored group names themselves) map onto the
       * three auto-download groups; anything else counts as a document.
       */
      const autoDownloadGroupFor = (kind) =>
        ({ image: 'photos', photos: 'photos', video: 'videos', videos: 'videos' }[kind] ?? 'documents')

      /** The local user's display name, as learned at login. */
      const localSenderName = (ctx) =>
        ctx.storeActions.get('user')?.displayName ??
        ctx.auth.session()?.displayName ??
        ctx.auth.session()?.display_name ??
        null

      /** Makes `roomIds` the local display order (the server's list is authoritative). */
      const applyRoomOrder = async (sqlite, roomIds) => {
        if (!sqlite || !Array.isArray(roomIds)) return false
        const now = Date.now()
        await sqlite.driver.run('DELETE FROM room_order')
        for (const [position, roomId] of roomIds.entries()) {
          if (!roomId) continue
          await sqlite.repos.roomOrder.upsert({ room_id: String(roomId), position, updated_at: now })
        }
        return true
      }

      /**
       * Caches a peer profile learned from an encrypted envelope (never from
       * the server). `avatar === undefined` leaves the cached avatar alone;
       * `null` clears it; a manifest replaces it and notifies avatar views.
       */
      const cachePeerProfile = async (ctx, sqlite, userId, name, avatar) => {
        if (!sqlite || !userId || userId === 'You') return false
        try {
          const existing = await sqlite.repos.users.get(userId)
          const nextName = name && String(name).trim()
            ? String(name).trim()
            : (existing?.display_name ?? null)
          let nextAvatarId = existing?.avatar_file_id ?? null
          let nextAvatarMeta = existing?.avatar_meta ?? null
          let avatarChanged = false
          if (avatar !== undefined) {
            const normalized = normalizeUserAvatarMeta(avatar)
            nextAvatarId = normalized?.serverAttachmentId ?? normalized?.id ?? null
            nextAvatarMeta = normalized ? JSON.stringify(normalized) : null
            avatarChanged = (existing?.avatar_file_id ?? null) !== nextAvatarId ||
              (existing?.avatar_meta ?? null) !== nextAvatarMeta
          }
          const nameChanged = (existing?.display_name ?? null) !== nextName
          if (
            existing &&
            !nameChanged &&
            (existing.avatar_file_id ?? null) === nextAvatarId &&
            (existing.avatar_meta ?? null) === nextAvatarMeta
          ) return false
          await sqlite.repos.users.upsert({
            user_id: userId,
            display_name: nextName,
            avatar_file_id: nextAvatarId,
            avatar_meta: nextAvatarMeta,
            updated_at: Date.now()
          })
          if (nameChanged || avatarChanged) {
            roomDefaultAvatarCache.clear()
            if (avatarChanged) {
              for (const cb of userAvatarListeners) {
                try { cb(userId) } catch {}
              }
            }
            if (nameChanged && await updateAutoRoomDisplayNames(ctx, sqlite)) notifyRooms()
            notifyProfile(userId)
          }
          return nameChanged || avatarChanged
        } catch {
          return false
        }
      }
      const cachePeerName = async (ctx, sqlite, userId, name) => cachePeerProfile(ctx, sqlite, userId, name, undefined)

      /** Rooms the user muted (mentions still override in the router). */
      const mutedRoomIds = (ctx) => (ctx.preferences.keys() ?? [])
        .filter((key) => key.startsWith('room:muted:') && ctx.preferences.get(key))
        .map((key) => key.slice('room:muted:'.length))

      const notifyMembership = (payload) => {
        for (const cb of membershipListeners) cb(payload)
      }

      /**
       * Marks a room as left once. Returns false when it was already marked, so
       * reconciliation and realtime events never double-announce a removal.
       */
      const markRoomLeft = async (sqlite, roomId) => {
        const now = Date.now()
        const result = await sqlite.driver.run(
          'UPDATE rooms SET left_at = ?, updated_at = ? WHERE room_id = ? AND left_at IS NULL',
          [now, now, roomId]
        )
        return Number(result?.changes ?? 0) > 0
      }

      /** Banners the local user when they are removed from a room. */
      const announceRemoval = async (ctx, roomId) => {
        const metadata = await readRoomMetadata(ctx, roomId).catch(() => null)
        const resolvedName = metadata
          ? await roomDisplayNameForViewer(ctx, await getSqlite(ctx), roomId, metadata).catch(() => '')
          : ''
        const roomName = resolvedName || metadata?.name || roomId
        const translate = ctx.i18n.t.bind(ctx.i18n)
        ctx.notificationRouter.show({
          id: `member-removed:${roomId}`,
          roomId,
          title: translate ? translate('chat.removedFromRoomTitle') : 'Removed from room',
          body: translate
            ? translate('chat.removedFromRoomBody', { room: roomName })
            : `You are no longer a member of ${roomName}.`,
          category: 'member-change'
        })
      }

      /** Deletes expired messages in full (their attachments/reactions cascade). */
      const purgeExpiredRows = async (ctx, now = Date.now()) => {
        const sqlite = await getSqlite(ctx)
        if (!sqlite) return []
        const rows = await sqlite.driver.all(
          'SELECT message_id, room_id, expires_at FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?',
          [now]
        )
        const { expired } = partitionExpired(rows, now)
        for (const row of expired) {
          await sqlite.repos.messages.remove(row.message_id)
        }
        if (expired.length > 0) {
          for (const row of expired) {
            for (const cb of messageListeners) cb({ id: row.message_id, roomId: row.room_id, deleted: true, expired: true })
          }
          notifyRooms()
        }
        return expired.map((row) => row.message_id)
      }

      return (instanceContext) => {
        bindStatusLifecycle(instanceContext)
        if (!routerBound) {
          routerBound = true
          let lastRoomId = instanceContext.router.getRoute()?.id ?? null
          instanceContext.router.subscribe((route) => {
            const roomId = route?.id ?? null
            if (roomId) lastVisitedRoomId = roomId
            if (lastRoomId && lastRoomId !== roomId) readStateFlusher.flush(lastRoomId)
            lastRoomId = roomId
            // Expired messages are cleaned on a timer and on room open.
            if (roomId) {
              Promise.resolve(purgeExpiredRows(instanceContext)).catch(() => {})
              void catchUpRoomNow(instanceContext, roomId, null, { throttleMs: 2000 }).catch(() => false)
              if (roomId !== 'default') {
                void Promise.resolve(instanceContext.bot.ensureRoomPublisherKey(roomId)).catch(() => {})
              }
            }
          })
          instanceContext.lifecycle.onBackground(() => { readStateFlusher.flushAll() })
        }

        const readReceiptsFor = (roomId) => roomFlag(instanceContext, roomId, 'readReceipts', 'readReceipts')
        const typingIndicatorsFor = (roomId) => roomFlag(instanceContext, roomId, 'typingIndicators', 'typingIndicators')

        const localAvatarForEnvelope = () => {
          const session = instanceContext.auth.session()
          if (!session) return undefined
          return normalizeUserAvatarMeta(session.avatarMeta)
        }

        const userAvatar = async (userId) => {
          if (!userId) return ''
          const selfId = instanceContext.auth.session()?.user_id
          if (selfId && userId === selfId) {
            const session = instanceContext.auth.session()
            if (!session?.avatarFileId || !session?.avatarMeta) return ''
            try { return await instanceContext.auth.loadAvatar() ?? '' } catch { return '' }
          }
          const sqlite = await getSqlite(instanceContext)
          const row = await sqlite?.repos.users.get(userId).catch(() => null)
          if (!row?.avatar_meta) return ''
          let parsed = null
          try { parsed = JSON.parse(row.avatar_meta) } catch { return '' }
          const meta = normalizeUserAvatarMeta(parsed)
          if (!meta) return ''
          return loadUserAvatarUrl(meta)
        }

        const directPeerIdForRoom = async (roomId) => {
          if (!roomId) return null
          if (directPeerCache.has(roomId)) return directPeerCache.get(roomId)
          const metadata = await readRoomMetadata(instanceContext, roomId).catch(() => null)
          if (!metadata?.direct) {
            directPeerCache.set(roomId, null)
            return null
          }
          const token = getToken()
          const selfId = instanceContext.auth.session()?.user_id ?? null
          if (!token || !selfId) return null
          try {
            const { members, truncated } = await fetchRoomMembers(roomId, { token })
            if (truncated) return null
            const peer = members.find((member) => !member.isBot && member.userId && member.userId !== selfId)
            if (peer?.userId) {
              directPeerCache.set(roomId, peer.userId)
              return peer.userId
            }
          } catch {}
          return null
        }

        const roomDefaultAvatar = async (roomId, metadata = undefined) => {
          if (!roomId) return ''
          const meta = metadata === undefined
            ? await readRoomMetadata(instanceContext, roomId).catch(() => null)
            : metadata
          if (meta?.avatar || meta?.avatar_meta) return ''
          if (roomDefaultAvatarCache.has(roomId)) return roomDefaultAvatarCache.get(roomId)
          const pending = (async () => {
            if (meta?.direct) {
              const peerId = await directPeerIdForRoom(roomId)
              if (!peerId) return ''
              return userAvatar(peerId)
            }
            const token = getToken()
            if (!token) return ''
            let members = []
            try {
              const result = await fetchRoomMembers(roomId, { token })
              if (result.truncated) return ''
              const selfId = instanceContext.auth.session()?.user_id ?? null
              const { excludeRoomAvatarSelf } = await import('../lib/chat/room-avatar.js')
              members = excludeRoomAvatarSelf(result.members, selfId)
            } catch {
              return ''
            }
            if (members.length === 0) return ''
            const sqlite = await getSqlite(instanceContext)
            const nicknameRows = await sqlite?.repos.nicknames.all().catch(() => []) ?? []
            const userRows = await sqlite?.repos.users.all().catch(() => []) ?? []
            const aliases = new Map(nicknameRows
              .filter((row) => row.room_id === roomId)
              .map((row) => [row.user_id, row.nickname]))
            const peerNames = Object.fromEntries(userRows
              .filter((row) => row.user_id && row.display_name)
              .map((row) => [row.user_id, row.display_name]))
            const selfId = instanceContext.auth.session()?.user_id ?? null
            const entries = []
            for (const member of members.slice(0, 4)) {
              const name = member.isBot
                ? (member.displayName || 'App')
                : displayNameFor(member, {
                    nickname: aliases.get(member.userId),
                    peerName: peerNames[member.userId],
                    selfId
                  })
              const avatarSrc = !member.isBot && member.userId
                ? await userAvatar(member.userId)
                : ''
              entries.push({ id: member.userId ?? member.key, name, avatarSrc })
            }
            const { compositeAvatarMembersDataUrl } = await import('../lib/chat/room-avatar.js')
            return compositeAvatarMembersDataUrl(entries)
          })()
          roomDefaultAvatarCache.set(roomId, pending)
          return await pending
        }

        const directPeerAvatar = async (roomId, metadata = undefined) => {
          if (!roomId) return ''
          const meta = metadata === undefined
            ? await readRoomMetadata(instanceContext, roomId).catch(() => null)
            : metadata
          if (!meta?.direct || meta.avatar || meta.avatar_meta) return ''
          const peerId = await directPeerIdForRoom(roomId)
          if (!peerId) return ''
          return userAvatar(peerId)
        }

        const shareProfile = async (roomId = null) => {
          const session = await instanceContext.auth.boot()
          if (!session?.user_id) return 0
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite || !getToken()) return 0
          roomDefaultAvatarCache.clear()
          const rows = roomId
            ? [await sqlite.repos.rooms.get(roomId).catch(() => null)]
            : await sqlite.repos.rooms.all().catch(() => [])
          const targets = (rows ?? []).filter((row) => row?.server_room && !row.left_at)
          const senderName = localSenderName(instanceContext)
          const senderAvatar = localAvatarForEnvelope()
          const signature = JSON.stringify({
            name: senderName || '',
            avatar: senderAvatar
              ? `${senderAvatar.serverAttachmentId}:${senderAvatar.inputKey}`
              : null
          })
          let sent = 0
          for (const row of targets) {
            try {
              const metaKey = `profile_shared:${row.room_id}`
              if (!roomId) {
                const previous = await sqlite.meta?.get?.(metaKey).catch(() => null)
                if (previous === signature) continue
              }
              const mls = instanceContext.crypto.mls()
              await ensureMlsGroup(instanceContext, row.room_id)
              if (!mls.hasGroup(row.room_id)) continue
              const wirePlaintext = encodeMessage('', {
                senderName,
                senderAvatar,
                profileUpdate: true
              })
              const sealed = await mls.encryptMessage(row.room_id, wirePlaintext)
              const ciphertext = await sealOutboundCiphertext(instanceContext, row.room_id, sealed.ciphertext, wirePlaintext)
              let clientId = null
              try {
                const { getClientId } = await import('../lib/auth/client-id.js')
                clientId = getClientId()
              } catch {}
              await post(`/api/v1/rooms/${encodeURIComponent(row.room_id)}/messages`, {
                sender_client_id: clientId ?? 'client-web',
                epoch: sealed.epoch,
                content_type: 'application',
                ciphertext,
                silent: true
              })
              await sqlite.meta?.set?.(metaKey, signature).catch(() => {})
              sent += 1
            } catch {}
          }
          return sent
        }

        const resolveUploadBuckets = async (roomId) => {
          const capabilities = await Promise.resolve(instanceContext.capabilities.get()).catch(() => null)
          const limit = Number(roomLimits.get(roomId)?.effectiveMaxFileSizeBytes)
          return selectAttachmentBuckets(
            capabilities?.attachment_bucket_sizes,
            Number.isFinite(limit) && limit > 0 ? limit : null
          )
        }

        /** Encrypts and uploads one blob; returns the server id (null when offline). */
        const uploadBlob = async (roomId, bytes, { name, type }, signal) => {
          const buckets = await resolveUploadBuckets(roomId)
          const encrypted = await encryptAttachment(bytes, { roomId, buckets })
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') return { id: null, encrypted }
          const form = buildUploadForm(encrypted, { name, type })
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/attachments`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
            body: form,
            signal
          })
          if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            const err = new Error(body.message || body.error || `Attachment upload failed (${res.status})`)
            err.status = res.status
            throw err
          }
          const body = await res.json().catch(() => ({}))
          return { id: body.id ?? encrypted.fileId, encrypted }
        }

        /** Fetches, decrypts and caches attachment bytes; never throws on a miss. */
        const readAttachment = async (meta, opts = {}) => {
          const token = getToken()
          const cached = opts.forceRemote ? null : blobCache.get(meta?.id)
          if (cached) return { bytes: cached, status: 200, contentRange: null }

          if (meta?.serverAttachmentId && token && typeof globalThis.fetch === 'function') {
            const { end: requiredEnd } = requiredEncryptedEnd(
              meta.originalPlaintextSize,
              meta.paddedSize,
              meta.encryptedSize
            )
            const endByte = Math.max(0, requiredEnd)
            const res = await downloadRange(
              meta.serverAttachmentId,
              0,
              endByte,
              token,
              opts.signal ? { signal: opts.signal } : {}
            )
            if (res.ok) {
              let ciphertext = new Uint8Array(await res.arrayBuffer())
              if (ciphertext.byteLength > endByte + 1) ciphertext = ciphertext.subarray(0, endByte + 1)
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

          const fallback = blobCache.get(meta?.id)
          return { bytes: fallback, status: fallback ? 200 : 404, contentRange: null }
        }

        const attachmentPreviewLoads = new Map()
        const VIDEO_PRESET_LADDER = ['high', 'balanced', 'small']
        const videoVariantStatusMap = new Map()

        const emitVariantStatus = (attachmentId, roomId, status) => {
          try {
            globalThis.dispatchEvent?.(new CustomEvent('atoll:attachment-variants', {
              detail: { attachmentId, roomId, status }
            }))
          } catch {}
        }

        const setVariantStatus = (attachmentId, roomId, status) => {
          videoVariantStatusMap.set(attachmentId, status)
          emitVariantStatus(attachmentId, roomId, status)
        }

        const videoVariantsMeteredAllowed = () => {
          try {
            if (globalThis.localStorage?.getItem('atoll.videoVariantsAllowMetered') === '1') return true
            return instanceContext.settings.get('videoVariantsMetered') === true
          } catch {
            return false
          }
        }

        const connectionIsMetered = () => {
          const conn = globalThis.navigator?.connection
          // Unknown connection details are treated as metered so background
          // uploads never consume mobile data without an explicit opt-in.
          if (!conn) return true
          if (conn.saveData === true) return true
          if (conn.type === 'cellular') return true
          if (conn.type === 'wifi' || conn.type === 'ethernet') return false
          if (/^(slow-2g|2g|3g)$/.test(String(conn.effectiveType ?? ''))) return true
          if (!conn.type && !conn.effectiveType) return true
          return false
        }

        const batteryPaused = async () => {
          try {
            const battery = await globalThis.navigator?.getBattery?.()
            if (!battery) return false
            if (battery.charging) return false
            return Number(battery.level) <= 0.2
          } catch {
            return false
          }
        }

        let thermalPressure = 'nominal'
        let pressureObserver = null
        let pressureObserverUnsupported = false
        const thermalStressPaused = () => {
          if (typeof globalThis.PressureObserver !== 'function') return false
          if (!pressureObserver && !pressureObserverUnsupported) {
            try {
              pressureObserver = new globalThis.PressureObserver((records) => {
                const state = records.at(-1)?.state
                if (state) thermalPressure = state
              })
              Promise.resolve(
                pressureObserver.observe('cpu', { sampleInterval: 2000 })
              ).catch(() => { pressureObserverUnsupported = true })
            } catch {
              pressureObserver = null
              pressureObserverUnsupported = true
            }
          }
          return thermalPressure === 'serious' || thermalPressure === 'critical'
        }

        const waitForVariantEncodingAllowed = async () => {
          while (getToken()) {
            if (!(await batteryPaused()) && !thermalStressPaused()) return true
            await new Promise((resolve) => setTimeout(resolve, 500))
          }
          return false
        }

        const waitForVariantUploadAllowed = async () => {
          while (getToken()) {
            if (!connectionIsMetered() || videoVariantsMeteredAllowed()) return true
            await new Promise((resolve) => setTimeout(resolve, 500))
          }
          return false
        }

        const publishAttachmentVariants = async (roomId, attachmentId, variants) => {
          const token = getToken()
          if (!token) return false
          try {
            const mls = instanceContext.crypto.mls()
            await ensureMlsGroup(instanceContext, roomId)
            if (!mls.hasGroup(roomId)) return false
            const wirePlaintext = encodeMessage('', {
              attachmentVariants: { attachmentId, variants }
            })
            const sealed = await mls.encryptMessage(roomId, wirePlaintext)
            const ciphertext = await sealOutboundCiphertext(instanceContext, roomId, sealed.ciphertext, wirePlaintext)
            let clientId = null
            try {
              const { getClientId } = await import('../lib/auth/client-id.js')
              clientId = getClientId()
            } catch {}
            await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
              sender_client_id: clientId ?? 'client-web',
              epoch: sealed.epoch,
              content_type: 'application',
              ciphertext,
              silent: true
            })
            return true
          } catch {
            return false
          }
        }

        const scheduleVideoVariantJob = async (roomId, primaryMeta, source) => {
          if (!roomId || !primaryMeta?.id || !source?.file) return
          const primaryIndex = VIDEO_PRESET_LADDER.indexOf(source.preset)
          if (primaryIndex < 0) return
          const lowerPresets = source.retainedPrimary
            ? VIDEO_PRESET_LADDER.slice(primaryIndex)
            : VIDEO_PRESET_LADDER.slice(primaryIndex + 1)
          if (lowerPresets.length === 0) return
          const status = {
            state: 'preparing',
            pending: [...lowerPresets],
            done: []
          }
          setVariantStatus(primaryMeta.id, roomId, status)
          const { PRESETS, fileNameForMime } = await import('../lib/media/presets.js')
          const transcodeVideo = instanceContext.media.transcodeVideo
          let smallerSize = Number(primaryMeta.size) || Infinity
          const accumulated = []
          try {
            for (const preset of lowerPresets) {
              if (!getToken()) break
              if (!(await waitForVariantEncodingAllowed())) break
              let output = null
              try {
                output = await transcodeVideo(source.file, preset, {
                  stripMetadata: instanceContext.settings.get('stripMetadata') !== false,
                  allowRetainedOriginal: false
                })
              } catch {
                status.pending = status.pending.filter((value) => value !== preset)
                continue
              }
              if (!output?.blob || output.blob.size >= smallerSize) {
                status.pending = status.pending.filter((value) => value !== preset)
                continue
              }
              if (!(await waitForVariantUploadAllowed())) break
              const bytes = new Uint8Array(await output.blob.arrayBuffer())
              if (bytes.byteLength >= smallerSize) {
                status.pending = status.pending.filter((value) => value !== preset)
                continue
              }
              const mimeType = output.mimeType || 'video/mp4'
              const name = fileNameForMime(primaryMeta.name || source.file.name || 'video.mp4', mimeType)
              let uploaded = null
              try {
                uploaded = await uploadBlob(roomId, bytes, { name, type: mimeType })
              } catch {
                status.pending = status.pending.filter((value) => value !== preset)
                continue
              }
              if (!uploaded?.id || !uploaded.encrypted) {
                status.pending = status.pending.filter((value) => value !== preset)
                continue
              }
              smallerSize = bytes.byteLength
              accumulated.push({
                preset,
                serverAttachmentId: uploaded.id,
                name,
                mimeType,
                size: bytes.byteLength,
                originalPlaintextSize: bytes.byteLength,
                paddedSize: uploaded.encrypted.paddedSize,
                encryptedSize: uploaded.encrypted.encryptedSize,
                inputKey: bytesToBase64Url(uploaded.encrypted.inputKey),
                encrypted: true,
                width: output.width ?? null,
                height: output.height ?? null,
                duration: source.duration ?? null,
                videoBitrate: Number(PRESETS?.[preset]?.video?.videoBitrate) || 0,
                videoCodec: output.videoCodec ?? null,
                audioCodec: output.audioCodec ?? null
              })
              const sqlite = await getSqlite(instanceContext)
              const payload = await writeAttachmentVariants(sqlite, primaryMeta.id, accumulated)
              const variants = payload?.variants ?? accumulated
              status.pending = status.pending.filter((value) => value !== preset)
              status.done.push(preset)
              videoVariantStatusMap.set(primaryMeta.id, { ...status, pending: [...status.pending], done: [...status.done] })
              emitVariantStatus(primaryMeta.id, roomId, { ...status, pending: [...status.pending], done: [...status.done] })
              await publishAttachmentVariants(roomId, primaryMeta.id, variants)
            }
          } finally {
            const finalStatus = {
              state: status.pending.length === 0 ? 'done' : 'idle',
              pending: [...status.pending],
              done: [...status.done]
            }
            setVariantStatus(primaryMeta.id, roomId, finalStatus)
          }
        }

        // Serialize per-room read-state writes so rapid scroll updates cannot
        // finish out of order and move the cursor backwards.
        const readStateWrites = new Map()
        const enqueueReadStateWrite = (roomId, task) => {
          const previous = readStateWrites.get(roomId) ?? Promise.resolve()
          const next = previous.catch(() => {}).then(task)
          readStateWrites.set(roomId, next)
          const cleanup = () => {
            if (readStateWrites.get(roomId) === next) readStateWrites.delete(roomId)
          }
          next.then(cleanup, cleanup)
          return next
        }

        /**
         * Marks a room read up to its newest stored message. Used by the
         * service worker's "Mark as read" notification action, which only
         * knows the room id.
         */
        const markRoomRead = async (roomId) => {
          if (!roomId) return false
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const rows = await sqlite.repos.messages.all().catch(() => [])
          const latest = rows
            .filter((row) => row.room_id === roomId)
            .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
            .at(-1)
          if (!latest) return false
          return enqueueReadStateWrite(roomId, async () => {
            try {
              await sqlite.repos.readState.upsert({
                room_id: roomId,
                last_read_message_id: latest.message_id,
                updated_at: Date.now()
              })
            } catch {}
            // Read receipts are optional per room; local unread state still
            // advances so the divider and badges behave.
            if (readReceiptsFor(roomId)) readStateFlusher.push(roomId, latest.message_id)
            notifyReadState(roomId)
            return true
          })
        }

        // Encrypted native notification previews for messages. Keys are cached
        // briefly per room; senders encrypt sender/room/message preview for
        // each recipient push subscription without exposing plaintext to the
        // server.
        const previewKeysCache = new Map()
        const fetchNotificationPreviewKeys = async (roomId, signal = null) => {
          const cached = previewKeysCache.get(roomId)
          if (cached && cached.expiresAt > Date.now()) return cached.keys
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') return []
          try {
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/notification-preview-keys`, {
              headers: { authorization: `Bearer ${token}` },
              ...(signal ? { signal } : {})
            })
            if (!res.ok) return []
            const body = await res.json().catch(() => ({}))
            const keys = Array.isArray(body?.keys) ? body.keys : []
            previewKeysCache.set(roomId, { keys, expiresAt: Date.now() + 60_000 })
            return keys
          } catch {
            return []
          }
        }
        const buildMessageNotificationPreviews = async (roomId, message, signal = null) => {
          // Recipient device preference controls delivery: the keys endpoint
          // only returns enabled subscriptions. Never consult the sender's
          // own preference here — it must not affect other recipients.
          const keys = await fetchNotificationPreviewKeys(roomId, signal)
          if (!keys.length) return { previewId: null, previews: {} }
          let metadata = null
          try {
            metadata = await readRoomMetadata(instanceContext, roomId)
          } catch {}
          let roomName = ''
          if (metadata) {
            const resolved = await roomDisplayNameForViewer(
              instanceContext,
              await getSqlite(instanceContext),
              roomId,
              metadata
            ).catch(() => '')
            roomName = resolved && resolved !== 'Untitled room' ? resolved : ''
          }
          const previewId = crypto.randomUUID()
          const { payload } = buildMessagePreviewPayload({
            previewId,
            roomId,
            senderName: message?.senderName ?? '',
            roomName,
            direct: Boolean(metadata?.direct),
            plaintext: message?.plaintext ?? '',
            attachments: message?.attachments ?? [],
            voice: message?.voice ?? null,
            sticker: message?.sticker ?? null,
            disappearing: Boolean(message?.disappearing) || Number(metadata?.disappearing_timer) > 0
          })
          const previews = {}
          await Promise.all(keys.map(async (entry) => {
            if (!entry?.subscription_id || !entry?.public_key) return
            try {
              previews[entry.subscription_id] = await encryptNotificationPreview(
                entry.public_key,
                payload,
                { kind: 'message', subscriptionId: entry.subscription_id, targetId: previewId, roomId, mode: '' }
              )
            } catch {}
          }))
          return { previewId: Object.keys(previews).length ? previewId : null, previews }
        }

        const emitSendEvent = (event) => {
          for (const callback of [...sendEventListeners]) {
            try { callback(event) } catch {}
          }
        }

        const partialRecoveryPayload = (entry) => {
          if (!entry || entry.state !== 'failed') return null
          const payload = entry.payload ?? {}
          const pending = Array.isArray(payload.pendingAttachments) ? payload.pendingAttachments : []
          if (!pending.some((item) => !item?.meta)) return null
          const remaining = Array.isArray(payload.attachments) ? [...payload.attachments] : []
          for (const item of pending) {
            const meta = item?.meta
            if (meta?.id && !remaining.some((existing) => existing?.id === meta.id)) {
              remaining.push(meta)
            }
          }
          const hasContent = String(payload.text ?? '').trim().length > 0 ||
            Boolean(payload.sticker) ||
            Boolean(payload.voice)
          if (remaining.length === 0 && !hasContent) return null
          return {
            payload: {
              ...payload,
              attachments: remaining,
              pendingAttachments: []
            },
            attachments: remaining
          }
        }

        const outboundInfo = (messageId) => {
          const error = outboundErrors.get(messageId) ?? null
          const entry = error === INTERRUPTED_UPLOAD_ERROR
            ? instanceContext.outbox.get(messageId) ?? null
            : null
          return {
            state: outboundStates.get(messageId) ?? null,
            error,
            progress: outboundProgress.get(messageId) ?? null,
            retryable: error !== INTERRUPTED_UPLOAD_ERROR,
            partialRecoverable: Boolean(error === INTERRUPTED_UPLOAD_ERROR && partialRecoveryPayload(entry))
          }
        }

        const setRoomOutboundState = (event, state) => {
          const roomId = event?.roomId
          if (!roomId) return
          let messages = outboundRoomStates.get(roomId)
          if (state == null) {
            messages?.delete(event.id)
            if (messages && messages.size === 0) outboundRoomStates.delete(roomId)
            return
          }
          if (!messages) {
            messages = new Map()
            outboundRoomStates.set(roomId, messages)
          }
          messages.set(event.id, state)
        }

        const outboundRoomState = (roomId) => {
          const messages = outboundRoomStates.get(roomId)
          if (!messages?.size) return null
          const states = new Set(messages.values())
          if (states.has('failed')) return 'failed'
          if (states.has('reconnecting')) return 'reconnecting'
          if (states.has('preparing')) return 'preparing'
          if (states.has('sending')) return 'sending'
          return 'queued'
        }

        const notifyRoomOutbound = (event) => {
          for (const callback of [...outboundRoomListeners]) {
            try { callback(event) } catch {}
          }
        }

        const cleanupOutboundHandle = (messageId) => {
          const handle = outboundHandles.get(messageId)
          if (!handle) return
          outboundHandles.delete(messageId)
          for (const entry of handle.entries ?? []) {
            try { entry.controller?.abort?.() } catch {}
            if (entry.previewUrl) {
              try { URL.revokeObjectURL(entry.previewUrl) } catch {}
            }
          }
        }

        const enqueueOutboundWrite = (work) => {
          outboundEventChain = outboundEventChain.then(work).catch(() => {})
          return outboundEventChain
        }

        const writeMessageSendState = (messageId, roomId, state, { createdAt = null, notify = true } = {}) => {
          outboundStates.set(messageId, state)
          return enqueueOutboundWrite(async () => {
            const sqlite = await getSqlite(instanceContext)
            if (createdAt != null) {
              await sqlite?.driver.run(
                'UPDATE messages SET send_state = ?, created_at = ? WHERE message_id = ?',
                [state, createdAt, messageId]
              ).catch(() => {})
            } else {
              await sqlite?.driver.run(
                'UPDATE messages SET send_state = ? WHERE message_id = ?',
                [state, messageId]
              ).catch(() => {})
            }
            if (!notify) return
            for (const cb of messageListeners) {
              try { cb({ id: messageId, roomId, sendState: state }) } catch {}
            }
          })
        }

        const outboundStateForEvent = (event) => {
          if (event.type === 'phase') return event.phase
          if (event.type === 'failed') return 'failed'
          if (event.type === 'reconnecting') return 'reconnecting'
          if (event.type === 'queued') return 'queued'
          if (event.type === 'restored') return event.state ?? 'queued'
          return null
        }

        const handleOutboundEvent = (event) => {
          if (!event?.id) return
          const state = outboundStateForEvent(event)
          if (event.type === 'progress') {
            outboundProgress.set(event.id, {
              stage: event.stage ?? '',
              percent: Number(event.percent) || 0
            })
            emitSendEvent(event)
            return
          }
          if (event.type === 'update') {
            emitSendEvent(event)
            enqueueOutboundWrite(async () => {
              for (const cb of messageListeners) {
                try { cb({ id: event.id, roomId: event.roomId }) } catch {}
              }
            })
            return
          }
          if (event.type === 'sent' || event.type === 'discarded') {
            cleanupOutboundHandle(event.id)
            outboundPendingAttachments.delete(event.id)
            outboundStates.delete(event.id)
            outboundErrors.delete(event.id)
            outboundProgress.delete(event.id)
            setRoomOutboundState(event, null)
            if (event.type === 'sent') {
              // Serialize the final sent write behind earlier phase writes so
              // an asynchronous 'sending' update cannot overwrite it.
              enqueueOutboundWrite(async () => {
                const sqlite = await getSqlite(instanceContext)
                await sqlite?.driver.run(
                  "UPDATE messages SET send_state = 'sent' WHERE message_id = ?",
                  [event.id]
                ).catch(() => {})
              })
            }
            emitSendEvent(event)
            notifyRoomOutbound(event)
            return
          }
          if (!state) return
          if (event.type === 'restored') {
            const payload = event.payload ?? {}
            const pendingRestored = Array.isArray(payload.pendingAttachments)
              ? payload.pendingAttachments.filter((attachment) => !attachment?.meta)
              : []
            if (pendingRestored.length > 0 && !outboundPendingAttachments.has(event.id)) {
              outboundPendingAttachments.set(event.id, pendingRestored.map((attachment, index) => ({
                id: `local-${event.id}-${index}`,
                name: attachment.name ?? 'Attachment',
                mimeType: attachment.mimeType ?? 'application/octet-stream',
                size: Number(attachment.size) || 0,
                duration: attachment.duration ?? null,
                pending: true,
                pendingKey: attachment.key ?? `pending-${index}`,
                messageId: event.id,
                roomId: event.roomId
              })))
            }
          }
          outboundStates.set(event.id, state)
          setRoomOutboundState(event, state)
          if (event.type === 'failed' || event.type === 'reconnecting') {
            outboundErrors.set(event.id, event.error ?? '')
          } else {
            outboundErrors.delete(event.id)
          }
          if (event.type === 'failed' || event.type === 'sent') {
            outboundProgress.delete(event.id)
          }
          emitSendEvent(event)
          notifyRoomOutbound(event)
          const notify = event.type === 'restored' || (event.type === 'queued' && event.retried)
          void writeMessageSendState(event.id, event.roomId, state, {
            createdAt: event.type === 'queued' && event.retried ? event.createdAt : null,
            notify
          })
        }


        return {
        async listRooms() {
          const sqlite = await getSqlite(instanceContext)
          const token = getToken()
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const res = await fetch('/api/v1/rooms', { headers: { authorization: `Bearer ${token}` } })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                const remoteRooms = Array.isArray(body) ? body : (body.rooms ?? [])
                const remoteIds = new Set()
                let remoteChanged = false
                let rolesChanged = false
                for (const r of remoteRooms) {
                  if (!r?.id) continue
                  remoteIds.add(r.id)
                  if (r.current_user_role) {
                    const role = String(r.current_user_role)
                    if (roomRoles.get(r.id) !== role) {
                      roomRoles.set(r.id, role)
                      rolesChanged = true
                    }
                  }
                  rememberRoomLimits(r)
                  const memberCount = Number(r.member_count ?? r.memberCount)
                  if (Number.isFinite(memberCount) && memberCount > 0) {
                    const nextCount = Math.round(memberCount)
                    if (roomMemberCounts.get(r.id) !== nextCount) {
                      roomMemberCounts.set(r.id, nextCount)
                      remoteChanged = true
                    }
                  }
                  if (sqlite) {
                    // Atomic merge: a concurrent writer must not have its name
                    // cleared by a stale read of the remote room.
                    const now = Date.now()
                    const metadataBytes = r.metadata != null && r.metadata !== ''
                      ? metadataFromWire(r.metadata)
                      : null
                    const metadataVersion = Number(r.metadata_version ?? 1)
                    const localRoom = await sqlite.repos.rooms.get(r.id).catch(() => null)
                    const needsMetadataRefresh = !localRoom ||
                      !localRoom.metadata_blob ||
                      Number(localRoom.metadata_version ?? 0) !== metadataVersion ||
                      !localRoom.name
                    if (!localRoom) {
                      roomStatusKnown.delete(r.id)
                      remoteChanged = true
                    } else if (needsMetadataRefresh || (!localRoom.metadata_blob && r.name && r.name !== localRoom.name)) {
                      remoteChanged = true
                    }
                    await sqlite.driver.run(
                      `INSERT INTO rooms (room_id, name, created_at, updated_at, joined_at, server_room, metadata_blob, metadata_version)
                       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                       ON CONFLICT (room_id) DO UPDATE SET
                         name = CASE
                           WHEN rooms.metadata_blob IS NOT NULL THEN rooms.name
                           ELSE COALESCE(excluded.name, rooms.name)
                         END,
                         server_room = 1,
                         joined_at = COALESCE(rooms.joined_at, excluded.joined_at),
                         metadata_blob = COALESCE(excluded.metadata_blob, rooms.metadata_blob),
                         metadata_version = CASE WHEN excluded.metadata_blob IS NOT NULL THEN excluded.metadata_version ELSE rooms.metadata_version END,
                         updated_at = MAX(rooms.updated_at, excluded.updated_at)`,
                      [r.id, r.name ?? null, r.created_at ? Date.parse(r.created_at) || now : now, now, now, metadataBytes, metadataVersion]
                    )
                    watchRoomKeyPreference(instanceContext, r.id)
                    if (needsMetadataRefresh && metadataBytes) {
                      await refreshRoomMetadata(instanceContext, sqlite, r.id, { notify: false }).catch(() => false)
                    }
                  }
                }

                // The server's room list is authoritative for server-backed
                // rooms: a room that is missing means this account was kicked,
                // left elsewhere or the room was deleted. Mark it left once,
                // keep its local history, and banner the local user.
                if (sqlite) {
                  let removedAny = false
                  for (const row of await sqlite.repos.rooms.all()) {
                    if (!row.server_room || row.left_at || remoteIds.has(row.room_id)) continue
                    if (await markRoomLeft(sqlite, row.room_id)) {
                      roomRoles.delete(row.room_id)
                      roomStatusKnown.delete(row.room_id)
                      pendingRooms.delete(row.room_id)
                      for (const [messageId, entry] of pendingMessages) {
                        if (entry.roomId === row.room_id) pendingMessages.delete(messageId)
                      }
                      await announceRemoval(instanceContext, row.room_id)
                      removedAny = true
                    }
                  }
                  if (removedAny) remoteChanged = true
                }
                if (remoteChanged || rolesChanged) notifyRooms()
              }
            } catch {}
          }
          await reconcileRoomDisplayNames(instanceContext, sqlite)
          return readLocalRooms(sqlite)
        },

        /** Local cached rooms only; never touches the network. */
        async listCachedRooms() {
          const sqlite = await getSqlite(instanceContext)
          await reconcileRoomDisplayNames(instanceContext, sqlite)
          return readLocalRooms(sqlite)
        },

        /** Local (non-left) room ids, used to keep room channels subscribed. */
        async listRoomIds() {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return []
          return (await sqlite.repos.rooms.all())
            .filter((row) => !row.left_at)
            .map((row) => row.room_id)
        },

        /** Persists the user's room order (local to this device). */
        /** Reorders locally at once and pushes the order to the server. */
        async reorderRooms(roomIds = []) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const ids = [...roomIds].filter(Boolean)
          const now = Date.now()
          for (const [position, roomId] of ids.entries()) {
            await sqlite.repos.roomOrder.upsert({ room_id: roomId, position, updated_at: now })
          }
          notifyRooms()

          // The order syncs across devices (server spec §8.2.6); a failure
          // keeps the local order and the next reorder retries.
          const token = getToken()
          if (token && typeof globalThis.fetch === 'function') {
            try {
              const res = await fetch('/api/v1/users/me/room-order', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ room_ids: ids })
              })
              if (res.ok) {
                const body = await res.json().catch(() => ({}))
                const ordered = Array.isArray(body?.room_ids) ? body.room_ids : null
                if (ordered) await applyRoomOrder(sqlite, ordered)
                notifyRooms()
              }
            } catch {}
          }
          return true
        },

        async createRoom(name = 'New Room') {
          const trimmed = String(name || 'New Room').trim()
          const token = getToken()
          let room = null
          let serverBacked = false

          if (token && typeof globalThis.fetch === 'function') {
            try {
              let clientId = null
              try {
                const { getClientId } = await import('../lib/auth/client-id.js')
                clientId = getClientId()
              } catch {}
              const res = await post('/api/v1/rooms', {
                name: trimmed,
                ...(clientId ? { client_id: clientId } : {})
              })
              room = {
                ...res,
                id: res.id ?? `room-${Date.now()}`,
                // The server cannot read encrypted room names; its value is a
                // placeholder. Keep the chosen name until metadata refreshes.
                name: trimmed,
                createdAt: Date.now()
              }
              serverBacked = Boolean(res.id)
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
            await sqlite.repos.rooms.upsert({
              ...toRoomRow(room),
              ...metadata,
              server_room: serverBacked ? 1 : 0
            })
          }
          roomStatusKnown.delete(room.id)
          roomRoles.set(room.id, 'owner')
          notifyRooms()
          return room
        },

        /** Three-step ownership transfer (the target must accept). */
        initiateOwnershipTransfer: (roomId, userId) =>
          post(`/api/v1/rooms/${encodeURIComponent(roomId)}/transfer-ownership`, { user_id: userId }),
        acceptOwnershipTransfer: (roomId) =>
          post(`/api/v1/rooms/${encodeURIComponent(roomId)}/transfer-ownership/accept`),
        cancelOwnershipTransfer: (roomId) =>
          post(`/api/v1/rooms/${encodeURIComponent(roomId)}/transfer-ownership/cancel`),

        /** Sends the room's RMK to the group as an MLS-encrypted message. */
        async shareRoomKey(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const secret = await sqlite.repos.roomSecrets.get(roomId)
          if (!secret) return false
          const rmk = await openRoomSecretsKey(instanceContext, secret, roomId)
          const mls = instanceContext.crypto.mls()
          if (!rmk) return false
          await ensureMlsGroup(instanceContext, roomId)
          if (!mls.hasGroup(roomId)) return false

          const roomKeyPlaintext = JSON.stringify({ type: 'room-key', version: 1, rmk: bytesToBase64Url(rmk) })
          const sealed = await mls.encryptMessage(roomId, roomKeyPlaintext)
          const ciphertext = await sealOutboundCiphertext(instanceContext, roomId, sealed.ciphertext, roomKeyPlaintext)
          const { getClientId } = await import('../lib/auth/client-id.js')
          await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
            sender_client_id: getClientId(),
            epoch: sealed.epoch ?? 0,
            content_type: 'application',
            ciphertext
          })
          return true
        },

        /** Derives the shared per-epoch room publisher X25519 keypair from the room RMK. */
        async roomPublisherKey(roomId, epoch = 0, options = {}) {
          const sqlite = await getSqlite(instanceContext)
          const rmk = await roomRmk(instanceContext, sqlite, roomId)
          if (!rmk) return null
          const pair = derivePublisherKeyPair(rmk, epoch)
          if (pair && !options?.noPublish) {
            void Promise.resolve(instanceContext.bot.ensureRoomPublisherKey(roomId, pair.epoch)).catch(() => {})
          }
          return pair
        },

        /** Decrypts a room's metadata (name, avatar, description) from its RMK. */
        roomMetadata: (roomId) => readRoomMetadata(instanceContext, roomId),

        /**
         * Resolves the title this viewer should see for a room. Pass
         * `metadata` when it is already available to avoid another decrypt.
         */
        async roomTitle(roomId, metadata = undefined) {
          const sqlite = await getSqlite(instanceContext)
          const meta = metadata === undefined
            ? await readRoomMetadata(instanceContext, roomId).catch(() => null)
            : metadata
          if (!meta) {
            const row = await sqlite?.repos?.rooms?.get?.(roomId).catch(() => null)
            return row?.name || ''
          }
          return roomDisplayNameForViewer(instanceContext, sqlite, roomId, meta)
        },

        /**
         * Cached room display title from local storage. Reads the already
         * resolved row field and never unlocks the vault or decrypts metadata.
         */
        async cachedRoomName(roomId) {
          const sqlite = await getSqlite(instanceContext)
          const row = await sqlite?.repos?.rooms?.get?.(roomId).catch(() => null)
          return row?.name || null
        },

        /**
         * Merges a metadata patch, stores it encrypted and PATCHes it to the
         * server (the only path by which a room name leaves the device).
         */
        async updateRoomMetadata(roomId, patch = {}) {
          const current = (await readRoomMetadata(instanceContext, roomId)) ?? {}
          const next = { ...current, ...patch }
          return persistRoomMetadata(instanceContext, roomId, next)
        },

        /** Re-repairs missing viewer names in direct-room snapshots. */
        repairRoomNames: () => repairRoomNames(instanceContext),

        /**
         * Finds an existing direct room with this peer, preferring the most
         * recently active conversation so duplicate rooms are reused.
         */
        async findDirectRoomForPeer(peerId) {
          if (!peerId) return null
          const sqlite = await getSqlite(instanceContext)
          const token = getToken()
          const selfId = instanceContext.auth.session()?.user_id ?? null
          if (!sqlite || !token || !selfId) return null
          const rows = (await sqlite.repos.rooms.all().catch(() => []))
            .filter((row) => row && !row.left_at && row.server_room)
          const matches = []
          for (const row of rows) {
            const metadata = await readRoomMetadata(instanceContext, row.room_id).catch(() => null)
            if (!metadata?.direct) continue
            let peer = directPeerCache.get(row.room_id) ?? null
            if (!peer) {
              try {
                const { members, truncated } = await fetchRoomMembers(row.room_id, { token })
                if (truncated) continue
                const peers = members.filter((member) => !member.isBot && member.userId && member.userId !== selfId)
                if (peers.length !== 1) continue
                peer = peers[0].userId
                directPeerCache.set(row.room_id, peer)
              } catch {
                continue
              }
            }
            if (peer !== peerId) continue
            let activity = Number(row.updated_at) || 0
            try {
              const latest = await sqlite.driver.all(
                'SELECT MAX(created_at) AS last_at FROM messages WHERE room_id = ?',
                [row.room_id]
              )
              activity = Math.max(activity, Number(latest?.[0]?.last_at ?? 0) || 0)
            } catch {}
            const name = await roomDisplayNameForViewer(instanceContext, sqlite, row.room_id, metadata)
              .catch(() => '') || row.name || metadata?.name || ''
            matches.push({ id: row.room_id, name, activity })
          }
          matches.sort((a, b) => b.activity - a.activity)
          return matches[0] ?? null
        },

        /** Pulls the room's metadata from the server and decrypts its name. */
        refreshRoomMetadata: (roomId) => fetchAndRefreshRoomMetadata(instanceContext, roomId),

        /** True while a room's welcome/history sync and decryption is running. */
        isRoomSyncing: (roomId) => (syncingRooms.get(roomId) ?? 0) > 0,

        /** Pending/ready/failed setup state for a chat. */
        async roomStatus(roomId) {
          return reconcileRoomStatus(instanceContext, roomId)
        },
        roomStatusNow: (roomId) => roomStatusValue(roomId),
        messageStatus: (messageId) => messageStatusValue(messageId),

        /** Retry preparing a chat and all its pending messages. */
        async retryRoom(roomId) {
          const now = Date.now()
          const roomEntry = pendingRooms.get(roomId)
          if (roomEntry) resetStatusEntry(roomEntry, now)
          for (const entry of pendingMessages.values()) {
            if (entry.roomId === roomId) resetStatusEntry(entry, now)
          }
          if (!roomEntry) addRoomPending(instanceContext, roomId)
          ensureStatusTimer(instanceContext)
          notifyRooms()
          await processPendingRemovesForRooms(instanceContext, roomId).catch(() => {})
          await processPendingAddsForRooms(instanceContext, roomId).catch(() => {})
          await reconcileOwnerRooms(instanceContext, roomId).catch(() => {})
          await retryRoomInternal(instanceContext, roomId, { forceSelfRepair: true }).catch(() => {})
          let hasPendingMessages = false
          for (const entry of pendingMessages.values()) {
            if (entry.roomId === roomId) {
              hasPendingMessages = true
              break
            }
          }
          if (hasPendingMessages && instanceContext.crypto.mls().hasGroup(roomId)) {
            await requestRoomSelfRepair(instanceContext, roomId, {
              force: true,
              allowExistingGroup: true
            }).catch(() => {})
          }
          return roomStatusValue(roomId)
        },

        /** Retry opening one message. */
        async retryMessage(roomId, messageId) {
          const entry = pendingMessages.get(messageId)
          if (entry) resetStatusEntry(entry)
          else addMessagePending(instanceContext, roomId, messageId)
          ensureStatusTimer(instanceContext)
          notifyRooms()
          await retryMessageInternal(instanceContext, roomId, messageId).catch(() => {})
          if (messageStatusValue(messageId) !== 'ready' &&
              instanceContext.crypto.mls().hasGroup(roomId)) {
            await requestRoomSelfRepair(instanceContext, roomId, {
              force: true,
              allowExistingGroup: true
            }).catch(() => {})
          }
          return messageStatusValue(messageId)
        },

        /** Opening a chat resets any failed state with a fresh retry window. */
        async markRoomOpened(roomId) {
          const changed = resetFailedEntries(instanceContext, roomId)
          const status = await reconcileRoomStatus(instanceContext, roomId)
          if (changed) void retryPendingEntries(instanceContext, { force: true })
          void processPendingRemovesForRooms(instanceContext, roomId)
            .then(() => processPendingAddsForRooms(instanceContext, roomId))
            .then(() => reconcileOwnerRooms(instanceContext, roomId))
          return status
        },

        /** Show a brief "Chat ready" confirmation once this room is ready. */
        expectReadyConfirmation(roomId) {
          if (roomId) readyConfirmations.add(roomId)
        },
        consumeReadyConfirmation(roomId) {
          if (!roomId || !readyConfirmations.has(roomId)) return false
          if (roomStatusValue(roomId) !== 'ready') return false
          readyConfirmations.delete(roomId)
          return true
        },

        /** Persists the authoritative server join time for a newly joined room. */
        async recordRoomJoinedAt(roomId, joinedAt) {
          const ms = parseServerTime(joinedAt)
          if (!roomId || !(ms > 0)) return false
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const changed = await applyAuthoritativeJoinedAt(
            instanceContext,
            sqlite,
            roomId,
            ms
          ).catch(() => false)
          if (changed) notifyRooms()
          return true
        },

        /** Event-driven server delta catch-up for one joined room. */
        async catchUpRoom(roomId, options = {}) {
          if (!roomId) return false
          const sqlite = await getSqlite(instanceContext)
          return catchUpRoomNow(instanceContext, roomId, sqlite, options)
        },

        /** True when this server room has not fetched its history this session. */
        async needsRoomHistorySync(roomId) {
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') return false
          const key = historyKey(instanceContext, roomId)
          if (historySynced.has(key) || historyInFlight.has(key) || (syncingRooms.get(roomId) ?? 0) > 0) return false
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const row = await sqlite.repos.rooms.get(roomId).catch(() => null)
          return Boolean(row?.server_room)
        },

        /** Per-room auto-download preference for an attachment kind. */
        autoDownload: (roomId, kind) => {
          // A per-room choice wins; otherwise the global Media & Storage
          // setting decides (off by default).
          const group = autoDownloadGroupFor(kind)
          const room = instanceContext.preferences.get(`room:autoDownload:${group}:${roomId}`)
          if (room != null) return Boolean(room)
          const globalKey = { photos: 'autoDownloadPhotos', videos: 'autoDownloadVideos', documents: 'autoDownloadDocuments' }[group]
          return Boolean(instanceContext.preferences.get(`app:${globalKey}`))
        },

        setAutoDownload: (roomId, kind, enabled) => {
          instanceContext.preferences.set(
            `room:autoDownload:${autoDownloadGroupFor(kind)}:${roomId}`,
            Boolean(enabled)
          )
          return Boolean(enabled)
        },

        /** Bytes this room holds on disk plus what its decrypted blobs use in memory. */
        async roomStorageUsage(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return { attachmentCount: 0, attachmentBytes: 0, cachedEntries: 0, cachedBytes: 0 }
          const rows = (await sqlite.repos.attachments.all()).filter((row) => row.room_id === roomId)
          const attachmentBytes = rows.reduce(
            (sum, row) => sum + Number(row.file_size ?? row.padded_size ?? 0),
            0
          )
          let cachedEntries = 0
          let cachedBytes = 0
          for (const row of rows) {
            const bytes = blobCache.get(row.attachment_id)
            if (!bytes) continue
            cachedEntries += 1
            cachedBytes += bytes.byteLength ?? 0
          }
          return { attachmentCount: rows.length, attachmentBytes, cachedEntries, cachedBytes }
        },

        /** Local storage footprint: attachments on disk, decrypted blobs and the SQLite size. */
        async storageUsage() {
          const sqlite = await getSqlite(instanceContext)
          const cached = blobCache.stats()
          if (!sqlite) {
            return { attachmentCount: 0, attachmentBytes: 0, cachedEntries: cached.entries, cachedBytes: cached.bytes, databaseBytes: 0 }
          }
          const rows = await sqlite.repos.attachments.all()
          const attachmentBytes = rows.reduce(
            (sum, row) => sum + Number(row.file_size ?? row.padded_size ?? 0),
            0
          )
          let databaseBytes = 0
          try {
            const pages = await sqlite.driver.all('PRAGMA page_count')
            const size = await sqlite.driver.all('PRAGMA page_size')
            databaseBytes = Number(pages?.[0]?.page_count ?? 0) * Number(size?.[0]?.page_size ?? 0)
          } catch {}
          return {
            attachmentCount: rows.length,
            attachmentBytes,
            cachedEntries: cached.entries,
            cachedBytes: cached.bytes,
            databaseBytes
          }
        },

        /** Revokes every decrypted media blob (disk data is untouched). */
        clearCache() {
          const before = blobCache.stats()
          blobCache.clear()
          void import('../lib/media/video-stream.js')
            .then(({ clearVideoStreamCache }) => clearVideoStreamCache({ all: true }))
            .catch(() => {})
          return { cleared: before.entries }
        },

        /** Revokes the decrypted media cached for this room (disk data is untouched). */
        async clearRoomCache(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return { cleared: 0 }
          const rows = (await sqlite.repos.attachments.all()).filter((row) => row.room_id === roomId)
          let cleared = 0
          for (const row of rows) {
            if (blobCache.remove(row.attachment_id)) cleared += 1
            removeAttachmentThumbnail(row.attachment_id)
          }
          void import('../lib/media/video-stream.js')
            .then(({ clearVideoStreamCache }) => clearVideoStreamCache({ roomId }))
            .catch(() => {})
          return { cleared }
        },

        /** Muted rooms suppress banners/push (mentions still get through). */
        isRoomMuted: (roomId) => Boolean(instanceContext.preferences.get(`room:muted:${roomId}`)),

        /** Per-user, per-room chat theme (`room:theme:<roomId>`). */
        roomTheme: (roomId) => currentRoomTheme(instanceContext.preferences, roomId),
        setRoomTheme: (roomId, theme) => {
          const next = normalizeRoomTheme(theme)
          instanceContext.preferences.set(roomThemePreferenceKey(roomId), next)
          return next
        },

        /**
         * Per-room read receipts. An explicit room override wins over the
         * global privacy setting; absent means follow the global setting.
         */
        readReceipts: (roomId) => readReceiptsFor(roomId),

        setRoomReadReceipts(roomId, enabled) {
          instanceContext.preferences.set(`room:readReceipts:${roomId}`, Boolean(enabled))
          return Boolean(enabled)
        },

        /** Per-room typing indicators, with the same override semantics. */
        typingIndicators: (roomId) => typingIndicatorsFor(roomId),

        setRoomTypingIndicators(roomId, enabled) {
          instanceContext.preferences.set(`room:typingIndicators:${roomId}`, Boolean(enabled))
          return Boolean(enabled)
        },

        mutedRooms: () => mutedRoomIds(instanceContext),

        setRoomMuted: (roomId, muted) => {
          if (muted) instanceContext.preferences.set(`room:muted:${roomId}`, true)
          else instanceContext.preferences.delete(`room:muted:${roomId}`)
          notifyRooms()
          return Boolean(muted)
        },

        /** Resolves a user's avatar to a local blob URL, or '' when unavailable. */
        userAvatar,

        /** Resolves the peer's avatar for a 1:1 room with no custom room avatar. */
        directPeerAvatar,

        /** Resolves the default avatar for a room without a custom avatar. */
        roomDefaultAvatar,

        /** Subscribes to peer/self avatar cache updates; called with the user id. */
        onUserAvatarChange(callback, signal) {
          userAvatarListeners.add(callback)
          const unsub = () => userAvatarListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /** Subscribes to learned peer profile name/avatar changes. */
        onPeerProfileChange(callback, signal) {
          profileListeners.add(callback)
          const unsub = () => profileListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /**
         * Saves a username as a provisional peer name only while no shared or
         * earlier name exists. A real shared profile name later replaces it.
         */
        async rememberPeerName(userId, name) {
          const trimmed = String(name ?? '').trim()
          if (!userId || !trimmed) return false
          if (userId === instanceContext.auth.session()?.user_id) return false
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const existing = await sqlite.repos.users.get(userId).catch(() => null)
          if (existing?.display_name) return false
          return cachePeerProfile(instanceContext, sqlite, userId, trimmed, undefined)
        },

        /**
         * Sends a hidden encrypted profile update to one room or every joined
         * server-backed room so peers learn the current name/avatar.
         */
        shareProfile,

        /** Names peers shared inside their encrypted messages, `{ userId: name }`. */
        async listPeerNames() {
          const sqlite = await getSqlite(instanceContext)
          const rows = (await sqlite?.repos.users.all()) ?? []
          return Object.fromEntries(
            rows
              .filter((row) => row.user_id && row.display_name)
              .map((row) => [row.user_id, row.display_name])
          )
        },

        /** Per-member aliases for a room, as `{ user_id, nickname }` rows. */
        async listNicknames(roomId) {
          const sqlite = await getSqlite(instanceContext)
          const rows = (await sqlite?.repos.nicknames.all()) ?? []
          return rows
            .filter((row) => row.room_id === roomId)
            .map((row) => ({ user_id: row.user_id, nickname: row.nickname }))
        },

        async setNickname(roomId, userId, nickname) {
          const sqlite = await getSqlite(instanceContext)
          await sqlite?.repos.nicknames.upsert({
            room_id: roomId,
            user_id: userId,
            nickname,
            updated_at: Date.now()
          })
          await updateAutoRoomDisplayNames(instanceContext, sqlite, { roomIds: [roomId] })
          notifyRooms()
          return true
        },

        async removeNickname(roomId, userId) {
          const sqlite = await getSqlite(instanceContext)
          await sqlite?.repos.nicknames.remove(roomId, userId)
          await updateAutoRoomDisplayNames(instanceContext, sqlite, { roomIds: [roomId] })
          notifyRooms()
          return true
        },

        onRoomsChange(callback, signal) {
          roomListeners.add(callback)
          const unsub = () => roomListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        onReadStateChange(callback, signal) {
          readStateListeners.add(callback)
          const unsub = () => readStateListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /** The signed-in user id, used to label the local user's reactions. */
        currentUserId: () => instanceContext.auth.session()?.user_id ?? null,

        /**
         * The current user's role in a room, from the last `/rooms` payload.
         * Server rooms fail closed (`null`) until the role is known; locally
         * created rooms are owned by the local user.
         */
        roomRole(roomId) {
          if (roomRoles.has(roomId)) return roomRoles.get(roomId)
          const id = String(roomId ?? '')
          if (id === 'default' || id.startsWith('room-')) return 'owner'
          return null
        },

        /** Last known retention/limits for a room, or null before a fetch. */
        roomLimits: (roomId) => roomLimits.get(roomId) ?? null,

        /** The room's own moderation override, or null when it inherits. */
        roomModerationOverride: (roomId) => roomModeration.get(roomId) ?? null,

        /**
         * Room override wins over the instance's moderation mode. Used by
         * every surface that gates moderator powers.
         */
        async effectiveModerationMode(roomId) {
          const override = roomModeration.get(roomId)
          if (override) return override
          const caps = await instanceContext.capabilities.get().catch(() => null)
          return String(caps?.moderation_mode ?? '').toLowerCase() === 'discord' ? 'discord' : 'messenger'
        },

        /** Owner-only: sets (or clears with null) the per-room moderation mode. */
        async updateRoomModeration(roomId, mode) {
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') throw new Error('not_authenticated')
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify({ moderation_override: mode == null ? null : String(mode) })
          })
          if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            const error = new Error(body?.error ?? `moderation_update_failed_${res.status}`)
            error.status = res.status
            error.code = body?.error ?? ''
            throw error
          }
          const body = await res.json().catch(() => ({}))
          roomModeration.set(roomId, body?.moderation_override ?? null)
          notifyRooms()
          return body?.moderation_override ?? null
        },

        /** Owner-only: preview how many messages/attachments a retention change prunes. */
        roomRetentionPreview: (roomId, retentionDays) =>
          post(`/api/v1/rooms/${encodeURIComponent(roomId)}/retention/preview`, {
            retention_days: Number(retentionDays)
          }),

        /**
         * Owner-only: applies a retention change (null resets to the instance
         * default, 0 means forever). Returns the effective value.
         */
        async updateRoomRetention(roomId, retentionDays) {
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') {
            throw new Error('not_authenticated')
          }
          const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify({ retention_days: retentionDays == null ? null : Number(retentionDays) })
          })
          if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            const error = new Error(body?.error ?? `retention_update_failed_${res.status}`)
            error.status = res.status
            error.code = body?.error ?? ''
            throw error
          }
          const body = await res.json().catch(() => ({}))
          const effectiveRetentionDays = Number(body?.effective_message_retention_days ?? 0)
          roomLimits.set(roomId, {
            ...(roomLimits.get(roomId) ?? {}),
            retentionDays: body?.retention_days ?? null,
            effectiveRetentionDays
          })
          notifyRooms()
          return { retentionDays: body?.retention_days ?? null, effectiveRetentionDays }
        },

        /** Fires for member additions/removals; `type` is added/removed/self-removed. */
        onMembershipChange(callback, signal) {
          membershipListeners.add(callback)
          const unsub = () => membershipListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async listMessages(roomId, options = {}) {
          const excluded = new Set(options.excludeSenders ?? [])
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            await syncRoomHistory(instanceContext, roomId, sqlite)
            await decryptRoomHistory(instanceContext, roomId, sqlite)
            if (await roomNeedsClassification(sqlite, roomId)) {
              await classifyRoomMessages(instanceContext, sqlite, roomId).catch(() => {})
            }
            const me = instanceContext.auth.session()?.user_id ?? null
            const [rows, attachmentRows, reactionRows] = await Promise.all([
              loadRoomMessageRows(sqlite, roomId, 'display'),
              loadRoomAttachmentRows(sqlite, roomId),
              loadRoomReactionRows(sqlite, roomId)
            ])
            const roomRows = rows.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
            const botProfiles = await ensureBotProfiles(
              instanceContext,
              sqlite,
              roomRows.filter((row) => row.sender_type === 'bot').map((row) => row.sender_id)
            )
            const botPreferences = await loadBotPreferencesMap(
              instanceContext,
              roomRows.filter((row) => row.sender_type === 'bot').map((row) => row.sender_id)
            )
            return roomRows
              .filter((row) => !isProtocolContentType(row.content_type) && !row.edit_of)
              .filter((row) => !excluded.has(row.sender_id))
              .filter((row) => row.sender_type !== 'bot' || !botPreferences.get(row.sender_id)?.blocked)
              .map((row) => toMessage(row, roomRows, attachmentRows, reactionRows, me, excluded, botProfiles))
          }
          return []
        },

        /**
         * Windowed room load for the thread: syncs the newest server page only,
         * decrypts the newest `limit` messages first, and queues the rest of the
         * raw history in the background.
         */
        async listMessageWindow(roomId, options = {}) {
          const excluded = new Set(options.excludeSenders ?? [])
          const limit = Math.max(1, Math.min(500, Number(options.limit) || 50))
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return { messages: [], hasMore: false, total: 0 }
          const key = historyKey(instanceContext, roomId)
          if (!historySynced.has(key) && !historyFirstPage.has(key)) {
            await syncRoomHistory(instanceContext, roomId, sqlite, {
              maxPages: 1,
              decrypt: 'none'
            })
          }
          if (!historySynced.has(key)) {
            scheduleBackgroundHistorySync(instanceContext, roomId, sqlite)
          }
          await decryptRoomHistory(instanceContext, roomId, sqlite, {
            scope: 'recent',
            limit,
            notify: false
          })
          if (await roomNeedsClassification(sqlite, roomId)) {
            await classifyRoomMessages(instanceContext, sqlite, roomId).catch(() => {})
          }
          const me = instanceContext.auth.session()?.user_id ?? null
          const [rows, attachmentRows, reactionRows] = await Promise.all([
            loadRoomMessageRows(sqlite, roomId, 'display'),
            loadRoomAttachmentRows(sqlite, roomId),
            loadRoomReactionRows(sqlite, roomId)
          ])
          const roomRows = rows.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
          const filtered = roomRows
            .filter((row) => !isProtocolContentType(row.content_type) && !row.edit_of)
            .filter((row) => !excluded.has(row.sender_id))
          const botSenderIds = roomRows.filter((row) => row.sender_type === 'bot').map((row) => row.sender_id)
          const [botProfiles, botPreferences] = await Promise.all([
            ensureBotProfiles(instanceContext, sqlite, botSenderIds),
            loadBotPreferencesMap(instanceContext, botSenderIds)
          ])
          const allowedRows = filtered.filter((row) =>
            row.sender_type !== 'bot' || !botPreferences.get(row.sender_id)?.blocked
          )
          const windowRows = allowedRows.slice(-limit)
          return {
            messages: windowRows.map((row) => toMessage(row, roomRows, attachmentRows, reactionRows, me, excluded, botProfiles)),
            hasMore: allowedRows.length > limit,
            total: allowedRows.length
          }
        },

        /** Stores a local-only voice transcript for one message. */
        async saveTranscript(roomId, messageId, transcript) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite || !messageId) return null
          const row = await sqlite.repos.messages.get(messageId)
          if (!row) return null
          const text = typeof transcript === 'string'
            ? transcript
            : String(transcript?.text ?? '')
          const mode = typeof transcript === 'object' && transcript?.mode
            ? String(transcript.mode)
            : 'fast'
          const transcribedAt = Number(transcript?.transcribedAt) || Date.now()
          await sqlite.driver.run(
            'UPDATE messages SET transcript = ?, transcript_mode = ?, transcribed_at = ? WHERE message_id = ?',
            [text, mode, transcribedAt, messageId]
          )
          const updatedRow = {
            ...row,
            transcript: text,
            transcript_mode: mode,
            transcribed_at: transcribedAt
          }
          return { ...toMessage(updatedRow, [updatedRow], [], [], null), roomId }
        },

        /**
         * Mirrors a local bubble immediately and hands delivery to the
         * per-room outbound queue. The composer never awaits upload or POST.
         */
        async enqueueMessage(roomId, rawPlaintext, opts = {}) {
          const outbox = instanceContext.outbox
          const plaintext = typeof rawPlaintext === 'string' ? rawPlaintext : ''
          const mentions = normalizeMentions(plaintext, opts.mentions ?? [])
          const voice = normalizeVoice(opts.voice)
          const sticker = normalizeSticker(opts.sticker)
          const linkPreview = normalizeLinkPreview(opts.linkPreview)
          const timerSeconds = retentionTimers.has(roomId)
            ? retentionTimers.get(roomId)
            : Number(instanceContext.preferences.get(`room:retention:${roomId}`)) || 0
          const expiresAt = opts.expiresAt ?? expiresAtFor(timerSeconds)
          const pendingInput = Array.isArray(opts.pendingAttachments)
            ? opts.pendingAttachments.filter(Boolean)
            : []
          const alreadyUploaded = Array.isArray(opts.attachments) ? [...opts.attachments] : []
          const id = opts.id ?? newLocalMessageId()
          const createdAt = Date.now()
          const localAttachments = pendingInput.map((attachmentEntry, index) => {
            if (attachmentEntry.meta) return attachmentEntry.meta
            const previewUrl = attachmentEntry.previewUrl ?? attachmentEntry.filePreviewUrl ?? null
            return {
              id: `local-${id}-${index}`,
              name: attachmentEntry.name ?? attachmentEntry.file?.name ?? 'Attachment',
              mimeType: attachmentEntry.mimeType ?? attachmentEntry.file?.type ?? 'application/octet-stream',
              size: Number(attachmentEntry.size ?? attachmentEntry.file?.size) || 0,
              duration: attachmentEntry.duration ?? null,
              pending: true,
              previewUrl,
              messageId: id,
              roomId
            }
          })
          const descriptor = {
            text: plaintext,
            mentions,
            attachments: alreadyUploaded,
            pendingAttachments: pendingInput.map((attachmentEntry, index) => ({
              key: attachmentEntry.key ?? `pending-${index}`,
              name: attachmentEntry.name ?? attachmentEntry.file?.name ?? attachmentEntry.meta?.name ?? 'Attachment',
              mimeType: attachmentEntry.mimeType ?? attachmentEntry.meta?.mimeType ?? attachmentEntry.file?.type ?? 'application/octet-stream',
              size: Number(attachmentEntry.size ?? attachmentEntry.meta?.size ?? attachmentEntry.file?.size) || 0,
              duration: attachmentEntry.duration ?? null,
              ...(attachmentEntry.meta ? { meta: attachmentEntry.meta } : {})
            })),
            voice,
            sticker,
            linkPreview,
            expiresAt,
            replyTo: opts.replyTo ?? null,
            senderName: opts.senderName ?? localSenderName(instanceContext),
            senderAvatar: opts.senderAvatar !== undefined ? opts.senderAvatar : localAvatarForEnvelope()
          }
          const msg = {
            id,
            roomId,
            plaintext,
            mentions,
            voice,
            linkPreview,
            sticker,
            expiresAt,
            sendState: 'queued',
            sender: opts.sender ?? 'You',
            replyTo: opts.replyTo ?? null,
            attachment: alreadyUploaded[0] ?? localAttachments[0] ?? null,
            attachments: [...alreadyUploaded, ...localAttachments],
            edited: false,
            reactions: [],
            createdAt
          }
          await mirrorMessage(instanceContext, msg)
          if (alreadyUploaded.length > 0) {
            const sqlite = await getSqlite(instanceContext)
            for (const attachment of alreadyUploaded) {
              if (!attachment?.id) continue
              try {
                await sqlite?.repos.attachments.upsert(toAttachmentRow({
                  ...attachment,
                  messageId: id,
                  roomId
                }))
              } catch {}
            }
          }
          if (pendingInput.length > 0) {
            const entries = pendingInput.map((attachmentEntry) => ({
              ...attachmentEntry,
              previewUrl: attachmentEntry.previewUrl ?? attachmentEntry.filePreviewUrl ?? null,
              progressListeners: attachmentEntry.progressListeners ?? new Set()
            }))
            outboundHandles.set(id, { entries })
            outboundPendingAttachments.set(id, localAttachments.map((attachment, index) => ({
              ...attachment,
              pendingKey: pendingInput[index]?.key ?? `pending-${index}`
            })))
          }
          outboundStates.set(id, 'queued')
          outboundErrors.delete(id)
          outboundProgress.delete(id)
          for (const cb of messageListeners) {
            try { cb(msg, { localSend: opts.localSend === true, queued: true }) } catch {}
          }
          await outbox.enqueue({
            id,
            roomId,
            payload: descriptor,
            createdAt,
            state: 'queued'
          })
          return { id, messageId: id, message: msg }
        },

        /** Queue worker: finish preparing attachments, then encrypt and POST. */
        async processOutbound(entry, hooks) {
          const roomId = entry.roomId
          const descriptor = {
            ...(entry.payload ?? {}),
            mentions: Array.isArray(entry.payload?.mentions) ? [...entry.payload.mentions] : [],
            attachments: Array.isArray(entry.payload?.attachments) ? [...entry.payload.attachments] : [],
            pendingAttachments: Array.isArray(entry.payload?.pendingAttachments) ? [...entry.payload.pendingAttachments] : []
          }
          if (descriptor.pendingAttachments.length > 0) {
            hooks.setPhase('preparing')
            const handle = outboundHandles.get(entry.id)
            const pendingItems = descriptor.pendingAttachments.map((item) => ({ ...(item ?? {}) }))
            descriptor.pendingAttachments = pendingItems
            if (!handle || !Array.isArray(handle.entries) || handle.entries.length === 0) {
              const restoredMetas = descriptor.pendingAttachments.map((item) => item?.meta ?? null)
              const availableMetas = restoredMetas.filter(Boolean)
              for (const meta of availableMetas) {
                if (!descriptor.attachments.some((item) => item?.id === meta?.id)) {
                  descriptor.attachments.push(meta)
                }
              }
              if (availableMetas.length > 0) {
                const sqlite = await getSqlite(instanceContext)
                for (const meta of availableMetas) {
                  if (!meta?.id) continue
                  try {
                    await sqlite?.repos.attachments.upsert(toAttachmentRow({
                      ...meta,
                      messageId: entry.id,
                      roomId
                    }))
                  } catch {}
                }
              }
              if (!restoredMetas.every(Boolean)) {
                if (availableMetas.length > 0) {
                  await hooks.updatePayload({
                    ...descriptor,
                    attachments: [...descriptor.attachments],
                    pendingAttachments: descriptor.pendingAttachments.map((item) => ({ ...item }))
                  })
                }
                const interrupted = new Error(INTERRUPTED_UPLOAD_ERROR)
                interrupted.failureKind = 'permanent'
                throw interrupted
              }
            }
            const listenerByEntry = new Map()
            const listen = (attachmentEntry) => {
              if (!attachmentEntry.progressListeners) attachmentEntry.progressListeners = new Set()
              const listener = (event) => {
                if (event?.stage) hooks.progress(event.stage, event.percent)
              }
              attachmentEntry.progressListeners.add(listener)
              listenerByEntry.set(attachmentEntry, listener)
            }
            try {
              for (const attachmentEntry of handle?.entries ?? []) {
                if (!attachmentEntry.meta && attachmentEntry.promise && attachmentEntry.status === 'processing') {
                  listen(attachmentEntry)
                }
              }
              const entries = handle?.entries ?? []
              for (let index = 0; index < entries.length; index += 1) {
                const attachmentEntry = entries[index]
                let meta = attachmentEntry.meta ?? null
                if (!meta) {
                  const needsRestart = entry.attemptCount > 0 ||
                    attachmentEntry.status === 'failed' ||
                    !attachmentEntry.promise
                  const runUpload = (uploadSignal) => {
                    if (needsRestart) {
                      attachmentEntry.status = 'processing'
                      attachmentEntry.error = null
                      attachmentEntry.promise = this.uploadAttachment(roomId, attachmentEntry.file, {
                        preset: attachmentEntry.preset,
                        signal: uploadSignal,
                        onProgress: (event) => {
                          attachmentEntry.percent = event.percent
                          if (event.stage) hooks.progress(event.stage, event.percent)
                          for (const listener of attachmentEntry.progressListeners ?? []) listener(event)
                        }
                      }).then((result) => {
                        attachmentEntry.meta = result
                        attachmentEntry.status = 'ready'
                        return result
                      }).catch((error) => {
                        if (uploadSignal.aborted && uploadSignal.reason?.name === 'TimeoutError') return null
                        attachmentEntry.status = 'failed'
                        attachmentEntry.error = error
                        return null
                      })
                    }
                    return attachmentEntry.promise.then((result) => {
                      if (result) return result
                      const uploadError = attachmentEntry.error ?? uploadSignal.reason ?? new Error('Attachment upload failed')
                      const failure = uploadError instanceof Error ? uploadError : new Error(String(uploadError))
                      if (!failure.failureKind) failure.failureKind = classifySendFailure(uploadError)
                      throw failure
                    })
                  }
                  const result = await runWithTimeout(runUpload, {
                    signal: hooks.signal,
                    timeoutMs: UPLOAD_TIMEOUT_MS,
                    message: 'Attachment upload timed out',
                    onTimeout: (error) => {
                      attachmentEntry.status = 'failed'
                      attachmentEntry.error = error
                      attachmentEntry.controller?.abort?.()
                    },
                    onAbort: () => attachmentEntry.controller?.abort?.()
                  })
                  if (result) {
                    meta = result
                  } else {
                    const uploadError = attachmentEntry.error ?? new Error('Attachment upload failed')
                    const failure = uploadError instanceof Error ? uploadError : new Error(String(uploadError))
                    if (!failure.failureKind) failure.failureKind = classifySendFailure(uploadError)
                    throw failure
                  }
                }
                if (meta) {
                  if (!descriptor.attachments.some((item) => item?.id === meta.id)) {
                    descriptor.attachments.push(meta)
                  }
                  if (pendingItems[index]) pendingItems[index].meta = meta
                  // Persist each uploaded attachment as soon as it is ready so a
                  // later retry, restart, or partial failure preserves its tile.
                  const sqlite = await getSqlite(instanceContext)
                  await sqlite?.repos.attachments.upsert(toAttachmentRow({
                    ...meta,
                    messageId: entry.id,
                    roomId
                  })).catch(() => {})
                  const pendingKey = pendingItems[index]?.key
                  const pendingSoFar = outboundPendingAttachments.get(entry.id)
                  if (Array.isArray(pendingSoFar)) {
                    const remainingPending = pendingSoFar.filter((item) => item?.pendingKey !== pendingKey)
                    if (remainingPending.length > 0) outboundPendingAttachments.set(entry.id, remainingPending)
                    else outboundPendingAttachments.delete(entry.id)
                  }
                  await hooks.updatePayload({
                    ...descriptor,
                    attachments: [...descriptor.attachments],
                    pendingAttachments: pendingItems.map((item) => ({ ...item }))
                  })
                }
              }
            } finally {
              for (const [attachmentEntry, listener] of listenerByEntry) {
                attachmentEntry.progressListeners?.delete?.(listener)
              }
            }
            descriptor.attachments = descriptor.attachments.filter((meta, index, all) =>
              meta?.id && all.findIndex((item) => item.id === meta.id) === index
            )
            descriptor.pendingAttachments = []
            const sqlite = await getSqlite(instanceContext)
            for (const meta of descriptor.attachments) {
              if (!meta?.id) continue
              try {
                await sqlite?.repos.attachments.upsert(toAttachmentRow({
                  ...meta,
                  messageId: entry.id,
                  roomId
                }))
              } catch {}
            }
            outboundPendingAttachments.delete(entry.id)
            outboundHandles.delete(entry.id)
            await hooks.updatePayload(descriptor)
          }
          if (hooks.signal.aborted) {
            const canceled = new Error('Send canceled')
            canceled.name = 'AbortError'
            throw canceled
          }
          hooks.setPhase('sending')
          const sent = await runWithTimeout(
            (attemptSignal) => this.send(roomId, descriptor.text ?? '', {
              signal: attemptSignal,
              cancelSignal: hooks.signal,
              id: entry.id,
              createdAt: entry.createdAt,
              attachments: descriptor.attachments,
              mentions: descriptor.mentions,
              voice: descriptor.voice,
              sticker: descriptor.sticker,
              replyTo: descriptor.replyTo,
              expiresAt: descriptor.expiresAt,
              linkPreview: descriptor.linkPreview,
              senderName: descriptor.senderName,
              senderAvatar: descriptor.senderAvatar,
              fromQueue: true,
              localSend: false
            }),
            {
              signal: hooks.signal,
              timeoutMs: SEND_ATTEMPT_TIMEOUT_MS,
              message: 'Message send timed out'
            }
          )
          if (sent && sent.sendState !== 'sent') {
            const previewAdded = Boolean(sent.linkPreview && !descriptor.linkPreview)
            sent.sendState = 'sent'
            const sqlite = await getSqlite(instanceContext)
            await sqlite?.driver.run(
              "UPDATE messages SET send_state = 'sent' WHERE message_id = ?",
              [sent.id]
            ).catch(() => {})
            if (previewAdded) {
              for (const cb of messageListeners) {
                try { cb(sent) } catch {}
              }
            }
          }
          if (sent) {
            for (const meta of descriptor.attachments ?? []) {
              const source = pendingVideoVariantSources.get(meta?.id)
              if (!source) continue
              pendingVideoVariantSources.delete(meta.id)
              void scheduleVideoVariantJob(roomId, meta, source)
            }
          }
          return sent
        },

        async send(roomId, rawPlaintext, opts = {}) {
          const attemptSignal = opts.signal ?? null
          const cancelSignal = opts.cancelSignal ?? attemptSignal
          const throwIfCanceled = () => {
            if (!cancelSignal?.aborted) return
            throw canceledError()
          }
          const throwIfAborted = () => {
            if (cancelSignal?.aborted) throw canceledError()
            if (attemptSignal?.aborted) throw canceledError('Attempt abandoned')
          }
          throwIfCanceled()
          // Outbox replays hand back the wire envelope. Unwrap it first so the
          // local row, preview and mentions stay human-readable instead of
          // showing the raw envelope.
          const replayed = isEnvelope(rawPlaintext) ? decodeMessage(rawPlaintext) : null
          const plaintext = replayed ? replayed.text : rawPlaintext
          const localSend = opts.localSend === true && !opts.fromOutbox
          // Display names travel inside the encrypted envelope: the server
          // never sees them, and this is how peers learn who is who.
          const senderName = opts.senderName ?? replayed?.senderName ?? localSenderName(instanceContext)
          const senderAvatar = replayed?.senderAvatar !== undefined
            ? replayed.senderAvatar
            : localAvatarForEnvelope()
          const attachments = opts.attachments ??
            (opts.attachment ? [opts.attachment] : (replayed?.attachments ?? []))
          const mentions = normalizeMentions(plaintext, opts.mentions ?? replayed?.mentions ?? [])
          const voice = normalizeVoice(opts.voice ?? replayed?.voice)
          const sticker = normalizeSticker(opts.sticker ?? replayed?.sticker)

          // Sender-side preview: the first URL is fetched through the server
          // proxy (if enabled) before encryption, so receivers never contact
          // the linked site. Replayed envelopes already carry their preview.
          let linkPreview = normalizeLinkPreview(opts.linkPreview ?? replayed?.linkPreview)
          if (!linkPreview && !replayed) {
            const { extractFirstUrl, fetchLinkPreview, fallbackPreview } =
              await import('../lib/links/preview.js')
            const url = extractFirstUrl(plaintext)
            if (url) {
              try {
                const token = getToken()
                const caps = token ? await instanceContext.capabilities.get() : null
                const publicKey = caps?.link_preview_proxy_enabled === true
                  ? (caps?.extension_proxy_key ?? caps?.link_preview_key ?? null)
                  : null
                linkPreview = await fetchLinkPreview(url, { serverPublicKey: publicKey, token })
              } catch {
                linkPreview = fallbackPreview(url)
              }
            }
          }

          throwIfAborted()
          const timerSeconds = retentionTimers.has(roomId)
            ? retentionTimers.get(roomId)
            : Number(instanceContext.preferences.get(`room:retention:${roomId}`)) || 0
          // A replay keeps the expiry stamped when it was first composed.
          const expiresAt = replayed?.expiresAt ?? expiresAtFor(timerSeconds)
          const msg = {
            id: opts.id ?? newLocalMessageId(),
            roomId,
            plaintext,
            mentions,
            voice,
            linkPreview,
            sticker,
            expiresAt,
            sendState: 'sending',
            sender: opts.sender ?? 'You',
            replyTo: opts.replyTo ?? null,
            attachment: attachments[0] ?? null,
            attachments,
            edited: false,
            reactions: [],
            createdAt: Number(opts.createdAt) || Date.now()
          }

          await mirrorMessage(instanceContext, msg)
          if (attemptSignal?.aborted) {
            if (cancelSignal?.aborted) {
              const sqlite = await getSqlite(instanceContext)
              await sqlite?.driver.run('DELETE FROM messages WHERE message_id = ?', [msg.id]).catch(() => {})
            }
            throwIfAborted()
          }

          if (attachments.length > 0) {
            const sqlite = await getSqlite(instanceContext)
            for (const attachment of attachments) {
              if (!attachment?.id) continue
              try {
                // Attachments are linked to their message only once the message
                // exists: attachments.message_id is NOT NULL with a foreign key.
                await sqlite?.repos.attachments.upsert(toAttachmentRow({
                  ...attachment,
                  messageId: msg.id
                }))
              } catch {}
            }
          }

          if (!opts.fromQueue) {
            for (const cb of messageListeners) cb(msg, { localSend })
          }

          // Encrypt via CoreCrypto MLS if group state exists and post to server when
          // this is a server-backed room and the user is authenticated.
          const sendSqlite = await getSqlite(instanceContext)
          const roomRow = sendSqlite
            ? await sendSqlite.repos.rooms.get(roomId).catch(() => null)
            : null
          const serverBacked = !sendSqlite || Boolean(roomRow?.server_room)
          const token = getToken()
          if (token && serverBacked && opts.dispatch !== false && typeof globalThis.fetch === 'function') {
            try {
              let clientId = opts.clientId ?? null
              if (!clientId) {
                const { getClientId } = await import('../lib/auth/client-id.js')
                clientId = getClientId()
              }

              const mls = instanceContext.crypto.mls()
              await ensureMlsGroup(instanceContext, roomId)
              if (!mls.hasGroup(roomId)) {
                // Never send plaintext: try to create the room group first.
                try {
                  await instanceContext.crypto.mlsSync.createRoomGroup(
                    roomId,
                    instanceContext.auth.session()?.user_id ?? 'anon'
                  )
                } catch {}
              }
              if (!mls.hasGroup(roomId)) {
                throw new Error('MLS group unavailable for this room')
              }
              // Attachment manifests, mention spans, voice metadata and the link
              // preview travel inside the MLS plaintext.
              const wirePlaintext = encodeMessage(plaintext, {
                attachments, mentions, voice, linkPreview, expiresAt, sticker, senderName, senderAvatar
              })
              const sealed = await mls.encryptMessage(roomId, wirePlaintext)
              const ciphertext = await sealOutboundCiphertext(instanceContext, roomId, sealed.ciphertext, wirePlaintext)
              const epoch = sealed.epoch
              let notificationPreviewId = null
              let notificationPreviews = {}
              try {
                const preview = await buildMessageNotificationPreviews(roomId, {
                  plaintext,
                  senderName,
                  attachments,
                  voice,
                  sticker,
                  disappearing: Number(expiresAt) > 0
                }, attemptSignal)
                notificationPreviewId = preview.previewId
                notificationPreviews = preview.previews
              } catch {}
              throwIfAborted()
              const res = await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
                sender_client_id: clientId ?? 'client-web',
                client_message_id: msg.id,
                epoch,
                content_type: 'application',
                ciphertext,
                ...(notificationPreviewId
                  ? {
                      notification_preview_id: notificationPreviewId,
                      notification_previews: notificationPreviews
                    }
                  : {})
              }, { signal: attemptSignal })
              if (attemptSignal?.aborted) {
                if (cancelSignal?.aborted) deleteLateServerMessage(roomId, res?.message_id)
                throwIfAborted()
              }
              if (res?.message_id) {
                const localId = msg.id
                msg.serverMessageId = res.message_id
                msg.sendState = 'sent'
                msg.epoch = Number(res.epoch) || 0
                msg.seq = Number(res.seq) || 0
                await promoteMessageId(instanceContext, localId, res.message_id)
                await sendSqlite?.driver.run(
                  'UPDATE messages SET epoch = ?, seq = ? WHERE message_id = ?',
                  [msg.epoch, msg.seq, res.message_id]
                ).catch(() => {})
                if (attemptSignal?.aborted) {
                  if (cancelSignal?.aborted) {
                    deleteLateServerMessage(roomId, res.message_id)
                    await sendSqlite?.repos.messages.remove(res.message_id).catch(() => {})
                  }
                  throwIfAborted()
                }
                msg.id = res.message_id
                for (const cb of messageListeners) cb(msg)
              }
            } catch (error) {
              if (opts.fromQueue) {
                if (error && typeof error === 'object' && !error.failureKind) {
                  error.failureKind = classifySendFailure(error)
                }
                throw error
              }
              // Direct (non-queue) sends still surface their failed bubble.
              msg.sendState = 'failed'
              await mirrorMessage(instanceContext, msg)
              for (const cb of messageListeners) cb(msg)
            }
          }

          return msg
        },

        /** Unsend (sender) or moderate-delete a message for everyone. */
        async deleteMessage(roomId, messageId) {
          const token = getToken()
          if (token && typeof globalThis.fetch === 'function') {
            await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`, {
              method: 'DELETE',
              headers: { authorization: `Bearer ${token}` }
            }).catch(() => {})
          }
          const sqlite = await getSqlite(instanceContext)
          // Keep the row so the bubble becomes an in-place tombstone.
          await sqlite?.driver
            .run('UPDATE messages SET deleted_at = ?, plaintext = NULL WHERE message_id = ?', [Date.now(), messageId])
            .catch(() => {})
          for (const cb of messageListeners) cb({ id: messageId, deleted: true })
          return true
        },

        /** Hides a message on this device only (a full resync could restore it). */
        async deleteForMe(messageId) {
          const sqlite = await getSqlite(instanceContext)
          await sqlite?.repos.messages.remove(messageId).catch(() => {})
          for (const cb of messageListeners) cb({ id: messageId, deleted: true })
          return true
        },

        /** Retries a failed send from the outbox once. */
        async retrySend(messageId) {
          const box = instanceContext.outbox
          if (!box?.retry) return false
          const existing = box.get?.(messageId)
          if (!existing || existing.state !== 'failed') return false
          const entry = await box.retry(messageId)
          return Boolean(entry)
        },

        /** Requeues an interrupted partial upload without its missing attachments. */
        async retrySendWithoutMissingAttachments(messageId) {
          const box = instanceContext.outbox
          if (!box?.retry) return false
          const existing = box.get?.(messageId)
          if (!existing || existing.state !== 'failed') return false
          const recovery = partialRecoveryPayload(existing)
          if (!recovery) return false
          const sqlite = await getSqlite(instanceContext)
          for (const meta of recovery.attachments) {
            if (!meta?.id) continue
            try {
              await sqlite?.repos.attachments.upsert(toAttachmentRow({
                ...meta,
                messageId,
                roomId: existing.roomId
              }))
            } catch {}
          }
          outboundPendingAttachments.delete(messageId)
          const entry = await box.retry(messageId, { payload: recovery.payload })
          return Boolean(entry)
        },

        /** Drops an unsent/failed message and its local message row. */
        async discardSend(messageId) {
          const box = instanceContext.outbox
          const entry = await box?.discard?.(messageId)
          cleanupOutboundHandle(messageId)
          outboundPendingAttachments.delete(messageId)
          outboundStates.delete(messageId)
          outboundErrors.delete(messageId)
          outboundProgress.delete(messageId)
          const sqlite = await getSqlite(instanceContext)
          await sqlite?.repos.messages.remove(messageId).catch(() => {})
          for (const cb of messageListeners) cb({ id: messageId, roomId: entry?.roomId, deleted: true })
          return Boolean(entry)
        },

        onSendEvent(callback, signal) {
          if (typeof callback !== 'function') return () => {}
          sendEventListeners.add(callback)
          const unsub = () => sendEventListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        outboundInfo,
        outboundRoomState,

        onRoomOutboundChange(callback, signal) {
          if (typeof callback !== 'function') return () => {}
          outboundRoomListeners.add(callback)
          const unsub = () => outboundRoomListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async updateMessage(roomId, messageId, nextPlaintext, opts = {}) {
          const sqlite = await getSqlite(instanceContext)
          const existingRow = await sqlite?.repos.messages.get(messageId)
          if (!existingRow) return null
          const existing = toMessage(existingRow, [existingRow], [], [], null)
          // Only own messages, and only inside the server's edit window.
          if (existing.sender !== 'You') return null
          const capabilities = await Promise.resolve(instanceContext.capabilities.get()).catch(() => null)
          const windowSeconds = Number(capabilities?.edit_window_seconds) > 0
            ? Number(capabilities.edit_window_seconds)
            : 15 * 60
          const createdAt = Number(existingRow.created_at ?? 0)
          if (createdAt && Date.now() - createdAt > windowSeconds * 1000) return null
          // Unchanged text is not a new version.
          if (String(nextPlaintext ?? '') === String(existingRow.plaintext ?? '')) return existing
          const nextMentions = normalizeMentions(nextPlaintext, opts.mentions ?? existing.mentions ?? [])
          const nextSeq = Number(existingRow.edit_sequence ?? 0)
          // The server keeps no versions, so archive the previous content locally.
          try {
            await sqlite?.repos?.messageVersions?.upsert?.({
              message_id: messageId,
              version_seq: nextSeq + 1,
              ciphertext: existingRow.ciphertext ?? new Uint8Array(),
              plaintext: existingRow.plaintext ?? '',
              edit_sequence: nextSeq,
              edited_at: Date.now()
            })
          } catch {}
          const updated = {
            ...existing,
            plaintext: nextPlaintext,
            mentions: nextMentions,
            edited: true,
            editSequence: nextSeq + 1,
            editedAt: Date.now()
          }
          await mirrorMessage(instanceContext, updated)
          for (const cb of messageListeners) cb(updated)

          const roomRow = sqlite
            ? await sqlite.repos.rooms.get(roomId).catch(() => null)
            : null
          const serverBacked = !sqlite || Boolean(roomRow?.server_room)
          const token = getToken()
          const targetMessageId = existingRow.message_id
          if (token && serverBacked && targetMessageId && typeof globalThis.fetch === 'function') {
            try {
              // The edit is MLS-encrypted like a send: the server must never
              // receive the plaintext. Without a group the edit stays local.
              const mls = instanceContext.crypto.mls()
              await ensureMlsGroup(instanceContext, roomId)
              if (!mls.hasGroup(roomId)) throw new Error('MLS group unavailable')
              const editPlaintext = encodeMessage(nextPlaintext, { mentions: nextMentions })
              const sealed = await mls.encryptMessage(roomId, editPlaintext)
              const ciphertext = await sealOutboundCiphertext(instanceContext, roomId, sealed.ciphertext, editPlaintext)
              await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(targetMessageId)}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ ciphertext, content_type: 'application' })
              })
            } catch {}
          }
          return updated
        },

        /** Locally archived versions of an edited message (oldest first). */
        async messageHistory(messageId) {
          const sqlite = await getSqlite(instanceContext)
          const rows = (await sqlite?.repos?.messageVersions?.all?.()) ?? []
          return rows
            .filter((row) => row.message_id === messageId)
            .sort((a, b) => a.version_seq - b.version_seq)
            .map((row) => ({
              seq: row.version_seq,
              plaintext: row.plaintext ?? '',
              editSequence: row.edit_sequence,
              editedAt: row.edited_at
            }))
        },

        async toggleReaction(roomId, messageId, emoji) {
          const sqlite = await getSqlite(instanceContext)
          const existingRow = await sqlite?.repos.messages.get(messageId)
          if (!existingRow) return null
          const me = instanceContext.auth.session()?.user_id ?? 'you'
          const targetMessageId = existingRow.message_id
          const reactionRows = (await sqlite?.repos?.reactions?.all?.() ?? [])
            .filter((row) => row.message_id === messageId)
          const existing = toMessage(existingRow, [existingRow], [], reactionRows, me)
          const current = (existing.reactions ?? []).find((reaction) => reaction.emoji === emoji)
          const own = !current?.byMe
          const previousRow = reactionRows.find((row) =>
            row.deleted_at == null &&
            row.message_id === targetMessageId &&
            row.emoji === emoji &&
            row.sender_id === me
          )
          const localReactionId = `local:${targetMessageId}:${emoji}:${me}`
          const localCreatedAt = Date.now()

          // Apply locally first so the badge updates immediately; the server
          // id (when available) replaces the temporary row below.
          if (own) {
            await mirrorReaction(instanceContext, {
              id: localReactionId,
              roomId,
              messageId: targetMessageId,
              senderId: me,
              emoji,
              createdAt: localCreatedAt
            })
          } else {
            await sqlite?.driver
              .run('DELETE FROM reactions WHERE message_id = ? AND emoji = ? AND sender_id = ?', [targetMessageId, emoji, me])
              .catch(() => {})
          }
          const nextReactionRows = (await sqlite?.repos?.reactions?.all?.() ?? [])
            .filter((row) => row.message_id === messageId)
          const updated = toMessage(existingRow, [existingRow], [], nextReactionRows, me)
          await mirrorMessage(instanceContext, updated)
          for (const cb of messageListeners) cb(updated)

          const roomRow = sqlite
            ? await sqlite.repos.rooms.get(roomId).catch(() => null)
            : null
          const serverBacked = !sqlite || Boolean(roomRow?.server_room)
          const token = getToken()
          if (token && serverBacked && typeof globalThis.fetch === 'function') {
            try {
              if (own) {
                const { getClientId } = await import('../lib/auth/client-id.js')
                const res = await post(
                  `/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(targetMessageId)}/reactions`,
                  { reaction: emoji, sender_client_id: getClientId() }
                )
                if (res?.id && res.id !== localReactionId) {
                  await sqlite?.repos?.reactions?.remove?.(localReactionId).catch(() => {})
                  await mirrorReaction(instanceContext, {
                    id: res.id,
                    roomId,
                    messageId: targetMessageId,
                    senderId: me,
                    emoji,
                    createdAt: localCreatedAt
                  })
                }
              } else if (previousRow?.reaction_id && !String(previousRow.reaction_id).startsWith('local:')) {
                await fetch(
                  `/api/v1/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(targetMessageId)}/reactions/${encodeURIComponent(previousRow.reaction_id)}`,
                  { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }
                )
              }
            } catch {}
          }
          return updated
        },

        onTyping(callback, signal) {
          typingListeners.add(callback)
          const unsub = () => typingListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        typingUsers(roomId) {
          if (!typingIndicatorsFor(roomId)) return []
          return typingTracker.list(roomId)
        },

        /** Publishes an ephemeral typing event on the room channel (V2-114). */
        sendTyping(roomId, active) {
          const sock = instanceContext.socket
          const userId = instanceContext.auth.session()?.user_id
          if (!sock || !userId || !roomId) return false
          if (!typingIndicatorsFor(roomId)) return false
          sock.trigger(
            `client-typing.${active ? 'start' : 'stop'}`,
            { user_id: userId },
            `private-room-${roomId}`
          )
          return true
        },

        /** Last room the user was in (null until one was opened). */
        lastVisitedRoomId: () => lastVisitedRoomId,
        rememberRoom: (roomId) => {
          if (roomId) lastVisitedRoomId = roomId
        },

        /** Aggregate read receipt for a room, or null. */
        readCount: (roomId) => readCounts.get(roomId) ?? null,

        onReadCount(callback, signal) {
          readCountListeners.add(callback)
          const unsub = () => readCountListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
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
        startOutbound(signal) {
          const userId = instanceContext.auth.session()?.user_id ?? '__anon__'
          if (outboundEventsWiredUserId !== userId) {
            outboundEventsWiredUserId = userId
            instanceContext.outbox.onEvent((event) => handleOutboundEvent(event))
          }
          instanceContext.outbox.start({
            process: (entry, hooks) => this.processOutbound(entry, hooks),
            signal
          })
        },

        startRealtime(signal) {
          const sock = instanceContext.socket
          if (!sock || typeof sock.on !== 'function') return () => {}

          const unsubs = []
          let lastSelfProfileKey = null
          const selfProfileKey = (session) => [
            session?.avatarFileId ?? '',
            session?.avatarMeta?.inputKey ?? '',
            session?.displayName ?? ''
          ].join(':')
          lastSelfProfileKey = selfProfileKey(instanceContext.auth.session())
          const unsubSelfProfile = instanceContext.auth.onSessionChange((session) => {
            const nextKey = selfProfileKey(session)
            if (nextKey === lastSelfProfileKey) return
            lastSelfProfileKey = nextKey
            if (!selfUserId) return
            roomDefaultAvatarCache.clear()
            for (const cb of userAvatarListeners) {
              try { cb(selfUserId) } catch {}
            }
          }, signal)
          if (typeof unsubSelfProfile === 'function') unsubs.push(unsubSelfProfile)
          let welcomeTimer = null
          let keyPackageTimer = null
          let typingTimer = null
          let expiryTimer = null
          const selfUserId = instanceContext.auth.session()?.user_id

          // Disappearing messages are discarded locally every minute (V2-116).
          const purge = () => Promise.resolve(purgeExpiredRows(instanceContext)).catch(() => {})
          purge()
          expiryTimer = setInterval(purge, 60_000)
          expiryTimer?.unref?.()

          const typingRoomId = (payload) => {
            const explicit = payload?.room_id ?? payload?.roomId
            if (explicit) return explicit
            const channel = payload?.channel
            return typeof channel === 'string' && channel.startsWith('private-room-')
              ? channel.slice('private-room-'.length)
              : null
          }
          const onTyping = (active) => (payload) => {
            const roomId = typingRoomId(payload)
            const userId = payload?.user_id
            if (!roomId || !userId || userId === selfUserId) return
            if (active) typingTracker.start(roomId, userId)
            else typingTracker.stop(roomId, userId)
          }
          unsubs.push(sock.on(SOCKET_EVENTS.typingStart, onTyping(true), signal))
          unsubs.push(sock.on(SOCKET_EVENTS.typingStop, onTyping(false), signal))
          typingTimer = setInterval(() => typingTracker.prune(), 1000)
          typingTimer?.unref?.()

          unsubs.push(sock.on(SOCKET_EVENTS.messageNew, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const msgId = payload?.message_id ?? payload?.id
            if (!roomId || !msgId) return
            // The local send path owns same-client echoes (they can arrive
            // before the local row is promoted to its server id). Messages from
            // this account's other signed-in devices must be persisted and shown
            // just like local own messages.
            const rawSenderId = payload?.sender_id ?? payload?.sender
            const senderType = payload?.sender_type === 'bot' || payload?.bot_id ? 'bot' : 'user'
            const isBotMessage = senderType === 'bot'
            const botId = isBotMessage ? (payload?.bot_id ?? rawSenderId ?? null) : null
            const senderId = isBotMessage ? (botId ?? rawSenderId) : rawSenderId
            const botKeyLeafIndex = isBotMessage
              ? (payload?.bot_key_leaf_index ?? payload?.bot_kt_leaf_index ?? null)
              : null
            const botSignature = isBotMessage ? (payload?.bot_signature ?? null) : null
            const senderClientId = payload?.sender_client_id ?? null
            const isSelfSender = Boolean(selfUserId && (payload?.sender_id === selfUserId || payload?.sender === selfUserId))
            if (isSelfSender && (!senderClientId || senderClientId === localClientId())) return
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return
            const existing = await sqlite.repos.messages.get(msgId)
            if (existing) return

            // New incoming activity gives a failed chat a fresh attempt.
            if (resetFailedEntries(instanceContext, roomId)) {
              void retryPendingEntries(instanceContext, { force: true })
            }

            const createdAt = payload.created_at ? Date.parse(payload.created_at) || Date.now() : Date.now()
            const wire = typeof payload.ciphertext === 'string' && payload.ciphertext
              ? payload.ciphertext
              : await fetchMessageCiphertext(instanceContext, roomId, msgId)
            const incomingContentType = normalizeContentType(payload.content_type)
            if (isMlsControlType(incomingContentType)) {
              await ensureRoomRow(sqlite, roomId)
              const bytes = decodeWireCiphertext(wire) ?? new Uint8Array()
              await sqlite.repos.messages.upsert({
                message_id: msgId,
                room_id: roomId,
                sender_id: senderId ?? 'member',
                sender_type: senderType,
                epoch: Number(payload.epoch ?? 0),
                seq: Number(payload.seq ?? 0),
                content_type: incomingContentType,
                ciphertext: bytes,
                plaintext: null,
                reply_to: payload.reply_to ?? null,
                decrypt_state: null,
                send_state: 'sent',
                created_at: createdAt
              }).catch(() => {})
              const outcome = await applyMlsControlRow(instanceContext, sqlite, roomId, {
                message_id: msgId,
                content_type: incomingContentType,
                ciphertext: bytes,
                epoch: Number(payload.epoch ?? 0)
              })
              if (outcome.status === 'applied') {
                try { await decryptRoomHistory(instanceContext, roomId, sqlite) } catch {}
              }
              notifyRooms()
              return
            }
            let decodedPayload = null
            let botVerified = null
            let botInvalidSignature = false
            if (isBotMessage) {
              const bytes = decodeWireCiphertext(wire)
              const rmk = await roomRmk(instanceContext, sqlite, roomId)
              const outcome = await decryptBotRoomRow(instanceContext, sqlite, roomId, {
                sender_id: botId,
                sender_type: 'bot',
                bot_signature: botSignature,
                bot_key_leaf_index: botKeyLeafIndex,
                epoch: Number(payload.epoch ?? 0),
                content_type: payload.content_type ?? 'application'
              }, { rmk, ciphertext: bytes })
              if (outcome?.invalidSignature) {
                botInvalidSignature = true
              } else if (outcome) {
                botVerified = outcome.verified
                const botDecoded = outcome.decoded
                decodedPayload = encodeMessage(botDecoded.text, {
                  attachments: botDecoded.attachments,
                  mentions: botDecoded.mentions,
                  voice: botDecoded.voice,
                  linkPreview: botDecoded.linkPreview,
                  expiresAt: botDecoded.expiresAt,
                  sticker: botDecoded.sticker
                })
              }
            } else {
              decodedPayload = wire ? await decryptWireText(instanceContext, roomId, wire) : null
              if (decodedPayload == null && wire) {
                // The message may have raced ahead of the room's secure setup.
                // Catch up pending welcomes, missed MLS control messages, and
                // retry once before storing it as pending; the retry engine will
                // keep trying without losing data.
                try { await instanceContext.crypto.mlsSync.pollWelcomes() } catch {}
                try { await ensureMlsGroup(instanceContext, roomId) } catch {}
                try { await catchUpRoomMls(instanceContext, roomId, sqlite) } catch {}
                decodedPayload = await decryptWireText(instanceContext, roomId, wire)
              }
            }
            const sender = isSelfSender ? 'You' : (isBotMessage ? (botId ?? 'App') : (payload.sender ?? payload.sender_id ?? 'Member'))
            const routeNotification = (notification) => {
              instanceContext.notificationRouter.route(notification, {
                appState: instanceContext.lifecycle.isForeground() === false ? 'background' : 'foreground',
                backgroundedForMs: instanceContext.lifecycle.backgroundedFor() ?? 0,
                activeRoomId: instanceContext.router.getRoute()?.id ?? null,
                mutedRooms: mutedRoomIds(instanceContext),
                blockedSenders: instanceContext.blocked.list() ?? [],
                ownUserId: selfUserId
              })
            }

            if (botInvalidSignature) {
              await ensureRoomRow(sqlite, roomId)
              await sqlite.repos.messages.upsert({
                message_id: msgId,
                room_id: roomId,
                sender_id: senderId ?? 'member',
                sender_type: 'bot',
                bot_key_leaf_index: botKeyLeafIndex,
                bot_signature: botSignature,
                bot_signature_valid: 0,
                epoch: Number(payload.epoch ?? 0),
                seq: Number(payload.seq ?? 0),
                content_type: normalizeContentType(payload.content_type),
                ciphertext: decodeWireCiphertext(wire) ?? new Uint8Array(),
                plaintext: null,
                reply_to: payload.reply_to ?? null,
                decrypt_state: 'invalid',
                send_state: 'sent',
                created_at: createdAt
              }).catch(() => {})
              notifyRooms()
              return
            }

            if (decodedPayload == null) {
              // A realtime message is always a current message, never
              // pre-join history. Persist the raw wire bytes untouched and
              // resolve it once the room is ready.
              await ensureRoomRow(sqlite, roomId)
              const bytes = decodeWireCiphertext(wire) ?? new Uint8Array()
              const contentType = normalizeContentType(payload.content_type)
              const protocol = isProtocolContentType(contentType)
              if (protocol) {
                // Protocol traffic is stored for history/replay, never shown
                // as a bubble or announced as a chat message.
                await sqlite.repos.messages.upsert({
                  message_id: msgId,
                  room_id: roomId,
                  sender_id: senderId ?? 'member',
                  sender_type: senderType,
                  epoch: Number(payload.epoch ?? 0),
                  seq: Number(payload.seq ?? 0),
                  content_type: contentType,
                  ciphertext: bytes,
                  plaintext: null,
                  reply_to: payload.reply_to ?? null,
                  decrypt_state: null,
                  send_state: 'sent',
                  created_at: createdAt
                }).catch(() => {})
                notifyRooms()
                return
              }
              const decryptState = 'pending'
              await sqlite.repos.messages.upsert({
                message_id: msgId,
                room_id: roomId,
                sender_id: senderId ?? 'member',
                sender_type: senderType,
                bot_key_leaf_index: botKeyLeafIndex,
                bot_signature: botSignature,
                epoch: Number(payload.epoch ?? 0),
                seq: Number(payload.seq ?? 0),
                content_type: contentType,
                ciphertext: bytes,
                plaintext: null,
                reply_to: payload.reply_to ?? null,
                decrypt_state: decryptState,
                send_state: 'sent',
                created_at: createdAt
              }).catch(() => {})
              addMessagePending(instanceContext, roomId, msgId, { notify: false })
              notifyRooms()
              const pendingMsg = {
                id: msgId,
                serverMessageId: msgId,
                roomId,
                plaintext: '',
                state: 'pending',
                sendState: 'sent',
                sender,
                ...(isBotMessage ? { senderType: 'bot' } : {}),
                senderId: senderId ?? 'member',
                edited: false,
                reactions: Array.isArray(payload.reactions) ? payload.reactions : [],
                createdAt
              }
              for (const cb of messageListeners) cb(pendingMsg)
              if (!isSelfSender) {
                routeNotification({
                  id: `msg-${msgId}`,
                  roomId,
                  senderUserId: senderId ?? null,
                  category: 'message',
                  title: instanceContext.i18n.t('app.name') ?? 'Atoll Chat',
                  body: instanceContext.i18n.t('notification.newMessage') ?? 'New message'
                })
              }
              return
            }

            const rawPlaintext = decodedPayload

            // Room Metadata Key delivery: store it, never render it as a message.
            if (!isBotMessage && await handleRoomKey(instanceContext, roomId, rawPlaintext)) {
              await refreshRoomMetadata(instanceContext, sqlite, roomId)
              notifyRooms()
              return
            }

            const decoded = decodeMessage(rawPlaintext)
            if (!isBotMessage && decoded.profileUpdate) {
              await cachePeerProfile(instanceContext, sqlite, senderId, decoded.senderName, decoded.senderAvatar)
              await ensureRoomRow(sqlite, roomId)
              await sqlite.repos.messages.upsert({
                message_id: msgId,
                room_id: roomId,
                sender_id: senderId ?? 'member',
                sender_type: senderType,
                epoch: Number(payload.epoch ?? 0),
                seq: Number(payload.seq ?? 0),
                content_type: 'profile',
                ciphertext: decodeWireCiphertext(wire) ?? new Uint8Array(),
                plaintext: null,
                reply_to: payload.reply_to ?? null,
                decrypt_state: null,
                send_state: 'sent',
                created_at: createdAt
              }).catch(() => {})
              return
            }
            if (!isBotMessage && decoded.attachmentVariants) {
              await ensureRoomRow(sqlite, roomId)
              await applyIncomingAttachmentVariants(sqlite, roomId, senderId ?? 'member', decoded.attachmentVariants)
              await sqlite.repos.messages.upsert({
                message_id: msgId,
                room_id: roomId,
                sender_id: senderId ?? 'member',
                sender_type: senderType,
                epoch: Number(payload.epoch ?? 0),
                seq: Number(payload.seq ?? 0),
                content_type: 'attachment-variants',
                ciphertext: decodeWireCiphertext(wire) ?? new Uint8Array(),
                plaintext: null,
                reply_to: payload.reply_to ?? null,
                decrypt_state: null,
                send_state: 'sent',
                created_at: createdAt
              }).catch(() => {})
              notifyRooms()
              return
            }
            if (!isBotMessage) {
              await cachePeerProfile(instanceContext, sqlite, senderId, decoded.senderName, decoded.senderAvatar)
            }
            const botProfile = isBotMessage ? await fetchBotProfile(instanceContext, sqlite, botId) : null
            const botPrefs = isBotMessage
              ? await Promise.resolve(instanceContext.bot.botPreferences(botId)).catch(() => null)
              : null
            const plaintext = decoded.text

            const msg = {
              id: msgId,
              serverMessageId: msgId,
              roomId,
              plaintext,
              state: 'ready',
              mentions: decoded.mentions,
              voice: decoded.voice,
              linkPreview: decoded.linkPreview,
              sticker: decoded.sticker,
              expiresAt: decoded.expiresAt ?? undefined,
              epoch: Number(payload.epoch ?? 0),
              seq: Number(payload.seq ?? 0),
              sendState: 'sent',
              senderId: senderId ?? 'member',
              sender,
              replyTo: payload.reply_to ?? null,
              ...(isBotMessage
                ? {
                    senderType: 'bot',
                    bot: {
                      id: botId,
                      displayName: botProfile?.display_name ?? '',
                      handle: botProfile?.handle ?? '',
                      status: botProfile?.status ?? 'unknown',
                      deleted: botProfile?.status === 'deleted',
                      keyLeafIndex: botKeyLeafIndex ?? null,
                      signatureValid: botVerified
                    },
                    botKeyLeafIndex,
                    botSignature,
                    botSignatureValid: botVerified
                  }
                : {}),
              edited: false,
              reactions: Array.isArray(payload.reactions) ? payload.reactions : [],
              createdAt,
              ciphertext: decodeWireCiphertext(wire) ?? new Uint8Array()
            }
            await mirrorMessage(instanceContext, msg)
            if (decoded.attachments.length > 0) {
              await persistAttachmentManifest(sqlite, msgId, roomId, decoded.attachments)
            }
            for (const cb of messageListeners) cb(msg)

            if (!isSelfSender) {
              // In-app notification, routed here because only this point knows
              // the decrypted text and mention spans (the server never does).
              // A mention of the local user overrides a room mute.
              const isMention = Boolean(selfUserId) &&
                decoded.mentions.some((mention) => mention.user_id === selfUserId)
              const suppressBotNotification = Boolean(isBotMessage) &&
                (Boolean(botPrefs?.blocked) || (Boolean(botPrefs?.muted) && !isMention))
              if (!suppressBotNotification) {
                // Message previews are a privacy setting with a per-room override:
                // when off, the banner keeps the sender but not the text.
                const roomPreview = instanceContext.preferences.get(`room:previews:${roomId}`)
                const previewsEnabled = roomPreview != null
                  ? Boolean(roomPreview)
                  : instanceContext.preferences.get('app:messagePreviews') !== false
                let notificationTitle = decoded.senderName || (isBotMessage
                  ? (botProfile?.display_name ?? '')
                  : (payload.sender ?? ''))
                if (!notificationTitle && senderId) {
                  const metadata = await readRoomMetadata(instanceContext, roomId).catch(() => null)
                  const resolvedTitle = metadata?.direct
                    ? await roomDisplayNameForViewer(instanceContext, sqlite, roomId, metadata).catch(() => '')
                    : ''
                  notificationTitle = resolvedTitle || placeholderName(senderId)
                }
                routeNotification({
                  id: `msg-${msgId}`,
                  roomId,
                  senderUserId: senderId ?? null,
                  category: isMention ? 'mention' : 'message',
                  title: notificationTitle || 'New message',
                  body: previewsEnabled ? plaintext : ''
                })
              }
            }
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.messageEdited, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            // The server stores edits as child rows: `id` is the edit row and
            // `edit_of` is the original bubble id.
            const editId = payload?.message_id ?? payload?.id
            const originalId = payload?.edit_of ?? payload?.message_id ?? editId
            if (!roomId || !editId || !originalId) return
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return
            const existing = await sqlite.repos.messages.get(originalId)
            if (!existing) return
            const wire = typeof payload.ciphertext === 'string' && payload.ciphertext
              ? payload.ciphertext
              : await fetchMessageCiphertext(instanceContext, roomId, editId)
            const isBotMessage = existing.sender_type === 'bot'
            const botSignature = payload.bot_signature ?? existing.bot_signature ?? null
            const botLeaf = payload.bot_key_leaf_index ?? payload.bot_kt_leaf_index ?? existing.bot_key_leaf_index ?? null
            let decoded = null
            let botVerified = null
            if (isBotMessage) {
              const rmk = await roomRmk(instanceContext, sqlite, roomId)
              const outcome = await decryptBotRoomRow(instanceContext, sqlite, roomId, {
                ...existing,
                sender_id: existing.sender_id,
                bot_signature: botSignature,
                bot_key_leaf_index: botLeaf,
                epoch: payload.epoch ?? existing.epoch,
                content_type: existing.content_type
              }, { rmk, ciphertext: wire })
              if (outcome?.invalidSignature) {
                await sqlite.driver.run(
                  'UPDATE messages SET ciphertext = ?, bot_signature = ?, bot_key_leaf_index = ?, bot_signature_valid = 0, plaintext = NULL, decrypt_state = ? WHERE message_id = ?',
                  [decodeWireCiphertext(wire) ?? existing.ciphertext, botSignature, botLeaf, 'invalid', originalId]
                ).catch(() => {})
                notifyRooms()
                return
              }
              if (!outcome) return
              decoded = outcome.decoded
              botVerified = outcome.verified
            } else {
              const rawPlaintext = wire ? await decryptWireText(instanceContext, roomId, wire) : null
              // Keep the local plaintext when an edit cannot be decrypted on this
              // device (e.g. the sender's own edit event arriving after the local
              // edit already advanced the group state).
              if (rawPlaintext == null) return
              decoded = decodeMessage(rawPlaintext)
            }
            if (decoded.attachments.length > 0) {
              await persistAttachmentManifest(sqlite, originalId, roomId, decoded.attachments)
            }
            if (!isBotMessage) {
              await cachePeerProfile(instanceContext, sqlite, existing.sender_id, decoded.senderName, decoded.senderAvatar)
            }
            const baseUpdated = toMessage(existing, [existing], [], [], null)
            const updated = {
              ...baseUpdated,
              plaintext: decoded.text,
              mentions: decoded.mentions,
              edited: true,
              editedAt: payload.edited_at ? Date.parse(payload.edited_at) || Date.now() : Date.now(),
              editSequence: Number(payload.edit_sequence ?? (Number(existing.edit_sequence ?? 0) + 1)),
              ...(isBotMessage
                ? {
                    ciphertext: decodeWireCiphertext(wire) ?? existing.ciphertext,
                    botSignature,
                    botKeyLeafIndex: botLeaf,
                    botSignatureValid: botVerified,
                    bot: {
                      ...(baseUpdated.bot ?? {}),
                      keyLeafIndex: botLeaf,
                      signatureValid: botVerified
                    }
                  }
                : {})
            }
            await mirrorMessage(instanceContext, updated)
            for (const cb of messageListeners) cb(updated)
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.messageDeleted, async (payload) => {
            const msgId = payload?.message_id ?? payload?.id
            if (!msgId) return
            const sqlite = await getSqlite(instanceContext)
            // Tombstone in place; the row is kept for history.
            await sqlite?.driver
              .run('UPDATE messages SET deleted_at = ?, plaintext = NULL WHERE message_id = ?', [Date.now(), msgId])
              .catch(() => {})
            for (const cb of messageListeners) cb({ id: msgId, deleted: true })
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.readCount, (payload) => {
            const roomId = payload?.room_id
            if (!roomId) return
            readCounts.set(roomId, {
              messageId: payload.message_id ?? null,
              epoch: Number(payload.epoch) || 0,
              seq: Number(payload.seq) || 0,
              count: Number(payload.count) || 0
            })
            for (const cb of readCountListeners) cb(roomId)
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.reactionAdded, async (payload) => {
            const msgId = payload?.message_id
            const emoji = payload?.emoji ?? payload?.reaction
            if (!msgId || !emoji) return
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return
            const existingRow = await sqlite.repos.messages.get(msgId)
            if (!existingRow) return
            const senderId = payload.sender_user_id ?? payload.user_id ?? payload.sender_id ?? 'member'
            const reactionId = payload.id ?? `remote:${msgId}:${emoji}:${senderId}`
            const me = instanceContext.auth.session()?.user_id ?? null
            // A local optimistic row for this same reaction is superseded by
            // the server-identified event; drop it before inserting the server row.
            if (me && senderId === me && payload.id) {
              const rows = await sqlite.repos.reactions.all().catch(() => []) ?? []
              for (const row of rows) {
                if (
                  row.message_id === msgId &&
                  row.emoji === emoji &&
                  row.sender_id === senderId &&
                  String(row.reaction_id).startsWith('local:')
                ) {
                  await sqlite.repos.reactions.remove(row.reaction_id).catch(() => {})
                }
              }
            }
            await mirrorReaction(instanceContext, {
              id: reactionId,
              roomId: payload.room_id ?? existingRow.room_id,
              messageId: msgId,
              senderId,
              emoji,
              createdAt: payload.created_at ? Date.parse(payload.created_at) : Date.now()
            })
            const reactionRows = (await sqlite.repos.reactions.all().catch(() => []) ?? [])
              .filter((row) => row.message_id === msgId)
            const updated = toMessage(existingRow, [existingRow], [], reactionRows, me)
            await mirrorMessage(instanceContext, updated)
            for (const cb of messageListeners) cb(updated)
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.reactionRemoved, async (payload) => {
            const msgId = payload?.message_id
            if (!msgId) return
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return
            if (payload?.id) await sqlite.repos.reactions.remove(payload.id).catch(() => {})
            const existingRow = await sqlite.repos.messages.get(msgId)
            if (!existingRow) return
            const reactionRows = (await sqlite.repos.reactions.all().catch(() => []) ?? [])
              .filter((row) => row.message_id === msgId)
            const me = instanceContext.auth.session()?.user_id ?? null
            const updated = toMessage(existingRow, [existingRow], [], reactionRows, me)
            await mirrorMessage(instanceContext, updated)
            for (const cb of messageListeners) cb(updated)
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.roomUpdated, async (payload) => {
            const roomId = payload?.room_id
            const hasMetadata = payload?.metadata !== undefined && payload.metadata !== null
            const hasRetention = payload?.retention_days !== undefined
            if (!roomId || (!hasMetadata && !hasRetention)) return
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return

            if (hasMetadata) {
              const now = await ensureRoomRow(sqlite, roomId)
              await sqlite.driver.run(
                'UPDATE rooms SET metadata_blob = ?, metadata_version = metadata_version + 1, updated_at = ? WHERE room_id = ?',
                [metadataFromWire(payload.metadata), now, roomId]
              )
              await refreshRoomMetadata(instanceContext, sqlite, roomId)
            }
            if (hasRetention) {
              // The event carries the raw override; refetch for effective limits.
              roomLimits.set(roomId, {
                ...(roomLimits.get(roomId) ?? {}),
                retentionDays: payload.retention_days ?? null
              })
              await instanceContext.chat.refreshRoomMetadata(roomId).catch(() => null)
            }
            notifyRooms()
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.roomMemberAdded, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            if (!roomId) return
            const isSelf = Boolean(payload?.user_id && payload.user_id === selfUserId)
            if (isSelf && payload.role) {
              roomRoles.set(roomId, String(payload.role))
            }
            if (isSelf) {
              const joinedAt = parseServerTime(payload?.joined_at)
              if (joinedAt > 0) {
                const sqlite = await getSqlite(instanceContext)
                if (sqlite) {
                  const changed = await applyAuthoritativeJoinedAt(
                    instanceContext,
                    sqlite,
                    roomId,
                    joinedAt
                  ).catch(() => false)
                  if (changed) notifyRooms()
                }
              }
            }
            roomDefaultAvatarCache.delete(roomId)
            notifyMembership({ roomId, type: 'added', userId: payload?.user_id ?? null })
            if (payload?.user_id) void shareProfile(roomId)
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.roomMemberRemoved, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const userId = payload?.user_id ?? null
            if (!roomId) return

            // Someone else left or was kicked: open member lists refresh and
            // the remaining members commit the queued MLS remove.
            if (!userId || userId !== selfUserId) {
              roomDefaultAvatarCache.delete(roomId)
              notifyMembership({ roomId, type: 'removed', userId })
              void processPendingRemovesForRooms(instanceContext, roomId)
              return
            }

            // The local user lost access. Keep local history (left_at) but
            // drop the room from the list and tell them why.
            const sqlite = await getSqlite(instanceContext)
            if (!sqlite) return
            if (await markRoomLeft(sqlite, roomId)) {
              roomRoles.delete(roomId)
              await announceRemoval(instanceContext, roomId)
              notifyRooms()
            }
            notifyMembership({ roomId, type: 'self-removed' })
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.roomDeleted, async (payload) => {
            const roomId = payload?.room_id
            if (!roomId) return
            // The room is gone for everyone: drop the local copy (and its
            // cascaded messages) instead of keeping a dead conversation.
            const sqlite = await getSqlite(instanceContext)
            await sqlite?.repos.rooms.remove(roomId).catch(() => {})
            roomRoles.delete(roomId)
            roomLimits.delete(roomId)
            notifyMembership({ roomId, type: 'deleted' })
            notifyRooms()
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.roomOrderSync, async (payload) => {
            // Another device reordered the conversation list.
            const roomIds = payload?.room_ids ?? payload?.data?.room_ids
            if (!Array.isArray(roomIds)) return
            const sqlite = await getSqlite(instanceContext)
            if (!(await applyRoomOrder(sqlite, roomIds))) return
            notifyRooms()
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.epochUpdated, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const epoch = Number(payload?.epoch)
            if (roomId) {
              void Promise.resolve(
                instanceContext.bot.ensureRoomPublisherKey(roomId, Number.isFinite(epoch) ? epoch : null)
              ).catch(() => {})
            }
            try { await instanceContext.sync.sync() } catch {}
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.publisherKeyUpdated, async (payload) => {
            const roomId = payload?.room_id ?? payload?.roomId
            const epoch = Number(payload?.epoch)
            const publicKey = payload?.publisher_public_key ?? payload?.publisherPublicKey
            if (!roomId || !Number.isFinite(epoch) || !publicKey) return
            try {
              const sqlite = await getSqlite(instanceContext)
              if (!sqlite) return
              const rmk = await roomRmk(instanceContext, sqlite, roomId)
              if (!rmk) return
              const local = derivePublisherKeyPair(rmk, epoch)
              if (local.publicKey !== publicKey) return
              await sqlite.repos.roomPublisherKeys.upsert({
                room_id: roomId,
                epoch,
                user_id: payload?.signer_user_id ?? payload?.signerUserId ?? '',
                public_key: publicKey,
                signature: payload?.signature ?? null,
                kt_leaf_index: payload?.kt_leaf_index ?? payload?.ktLeafIndex ?? null,
                updated_at: Date.now()
              })
            } catch {}
          }, signal))

          // Kick off initial delta sync + outbox flush when authenticated
          if (selfUserId) {
            sock.subscribeUser?.(selfUserId)
            Promise.resolve(sock.connect?.()).catch(() => {})
            Promise.resolve(instanceContext.sync.sync()).then(() => shareProfile()).catch(() => {})
            const ensureRoutePublisherKey = () => {
              const route = instanceContext.router.getRoute()
              const roomId = route?.rail === 'core.chat' ? route?.id : null
              if (!roomId || roomId === 'default') return
              void Promise.resolve(instanceContext.bot.ensureRoomPublisherKey(roomId)).catch(() => {})
            }
            ensureRoutePublisherKey()


            // A newly joined room syncs and decrypts its history (including the
            // room-key message) and metadata before the user first opens it.
            const syncJoinedRooms = async (joined) => {
              const roomIds = [...new Set((Array.isArray(joined) ? joined : [])
                .map((entry) => entry?.roomId ?? entry?.room_id ?? (typeof entry === 'string' ? entry : null))
                .filter(Boolean))]
              if (roomIds.length === 0) return
              const sqlite = await getSqlite(instanceContext)
              if (!sqlite) return
              for (const roomId of roomIds) {
                beginRoomSync(roomId)
                try {
                  const existing = await sqlite.repos.rooms.get(roomId).catch(() => null)
                  const authoritative = await resolveSelfJoinedAt(instanceContext, roomId)
                  const now = Date.now()
                  if (!existing) {
                    await sqlite.repos.rooms.upsert({
                      room_id: roomId,
                      name: null,
                      created_at: now,
                      updated_at: now,
                      joined_at: authoritative || now,
                      left_at: null,
                      requires_rejoin: 0,
                      server_room: 1
                    }).catch(() => {})
                    roomStatusKnown.delete(roomId)
                  } else if (!existing.server_room ||
                      (authoritative > 0 && Number(existing.joined_at) !== authoritative)) {
                    await applyAuthoritativeJoinedAt(
                      instanceContext,
                      sqlite,
                      roomId,
                      authoritative || Number(existing.joined_at) || now
                    ).catch(() => false)
                    roomStatusKnown.delete(roomId)
                  }
                  // A Welcome means the room-key message/history may have been
                  // fetched before the group existed: force a fresh sync.
                  const key = historyKey(instanceContext, roomId)
                  historySynced.delete(key)
                  historyRetryAfter.delete(key)
                  await syncRoomHistory(instanceContext, roomId, sqlite)
                  await fetchAndRefreshRoomMetadata(instanceContext, roomId).catch(() => null)
                  resetFailedEntries(instanceContext, roomId)
                  markRoomReady(instanceContext, roomId)
                  await classifyRoomMessages(instanceContext, sqlite, roomId).catch(() => false)
                  notifyRooms()
                  void shareProfile(roomId)
                } finally {
                  endRoomSync(roomId)
                }
              }
            }
            // Publish device key packages and join any pending MLS welcomes.
            const pollWelcomes = () => Promise.resolve((async () => {
              const joined = await instanceContext.crypto.mlsSync.pollWelcomes()
              await syncJoinedRooms(joined)
              return joined
            })()).catch(() => {})
            // KeyPackage lifecycle (V2-89): top up below the low-water mark,
            // rotate after 30 days, on boot, on foreground and every 5 minutes.
            const replenishKeyPackages = () => Promise.resolve((async () => {
              const { getClientId } = await import('../lib/auth/client-id.js')
              return instanceContext.crypto.mlsSync.ensureKeyPackages({ clientId: getClientId() })
            })()).catch(() => {})
            Promise.resolve((async () => {
              await replenishKeyPackages()
              await pollWelcomes()
              await catchUpMlsRooms(instanceContext)
              await processPendingRemovesForRooms(instanceContext)
              await processPendingAddsForRooms(instanceContext)
              await reconcileOwnerRooms(instanceContext)
            })()).catch(() => {})

            instanceContext.lifecycle.onForeground(() => {
              replenishKeyPackages()
              resumeBackgroundHistory(instanceContext)
              void instanceContext.sync.sync().catch(() => {})
              void (async () => {
                await pollWelcomes()
                await catchUpMlsRooms(instanceContext)
                await processPendingRemovesForRooms(instanceContext)
                await processPendingAddsForRooms(instanceContext)
                await reconcileOwnerRooms(instanceContext)
              })().catch(() => {})
            }, signal)
            sock.onReconnect?.(() => {
              const changed = resetFailedEntries(instanceContext)
              if (changed) notifyRooms()
              void instanceContext.sync.sync().catch(() => {})
              void (async () => {
                await pollWelcomes()
                await catchUpMlsRooms(instanceContext)
                await processPendingRemovesForRooms(instanceContext)
                await retryPendingEntries(instanceContext, { force: true })
              })().catch(() => {})
            }, signal)
            keyPackageTimer = setInterval(replenishKeyPackages, 5 * 60_000)
            keyPackageTimer?.unref?.()

            // Welcomes can arrive at any time: poll periodically and on the
            // server's ping event.
            welcomeTimer = setInterval(() => { pollWelcomes() }, 60_000)
            welcomeTimer?.unref?.()
            unsubs.push(sock.on(SOCKET_EVENTS.mlsWelcomeReady, () => { pollWelcomes() }, signal))
            unsubs.push(sock.on(SOCKET_EVENTS.mlsAddPending, (payload) => {
              const roomId = payload?.room_id ?? payload?.roomId ?? null
              void processPendingAddsForRooms(instanceContext, roomId)
            }, signal))
            unsubs.push(sock.on(SOCKET_EVENTS.userUpdated, async (payload) => {
            if (!selfUserId) return
            const target = payload?.user_id ?? payload?.user?.id
            if (target && target !== selfUserId) return
            try { await instanceContext.auth.refreshProfile() } catch {}
            void shareProfile()
          }, signal))

          unsubs.push(sock.on(SOCKET_EVENTS.deviceRevoked, () => {
              void processPendingRemovesForRooms(instanceContext)
            }, signal))
          }

          return () => {
            if (welcomeTimer) clearInterval(welcomeTimer)
            welcomeTimer = null
            if (keyPackageTimer) clearInterval(keyPackageTimer)
            keyPackageTimer = null
            if (typingTimer) clearInterval(typingTimer)
            typingTimer = null
            if (expiryTimer) clearInterval(expiryTimer)
            expiryTimer = null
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
          return []
        },

        async addLocal(roomId, content, sourceExtId = 'core.chat', options = {}) {
          const entry = {
            id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            roomId,
            content,
            sourceExtId,
            contentType: options.contentType ?? 'text',
            cardData: options.cardData ?? null,
            createdAt: Date.now()
          }
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            await sqlite.repos.localMessages.upsert(toLocalRow(entry))
          }
          notifyLocal(roomId, options.localSend ? { localSend: true, messageId: entry.id } : null)
          return entry
        },

        async updateLocal(roomId, messageId, patch = {}) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return null
          const rows = await sqlite.repos.localMessages.all()
          const row = rows.find((entry) => entry.id === messageId && entry.room_id === roomId)
          if (!row) return null
          const entry = toLocalMessage(row)
          if (Object.hasOwn(patch, 'content')) entry.content = patch.content
          if (Object.hasOwn(patch, 'contentType')) entry.contentType = patch.contentType
          if (Object.hasOwn(patch, 'cardData')) entry.cardData = patch.cardData
          await sqlite.repos.localMessages.upsert(toLocalRow(entry))
          notifyLocal(roomId)
          return entry
        },

        async dismissLocal(messageId, roomId = null) {
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) {
            await sqlite.repos.localMessages.remove(messageId)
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
          }
          notifyLocal(roomId)
        },

        onLocalChange(callback, signal) {
          localListeners.add(callback)
          const unsub = () => localListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /** Fires only when a room's draft content actually changes. */
        onDraftChange(callback, signal) {
          draftListeners.add(callback)
          const unsub = () => draftListeners.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        /**
         * Leaves a room and keeps its local history (hidden behind left_at).
         * The server deletes the room when the last member leaves.
         *
         * @returns {Promise<{ ok: boolean, status: number, outcome: string | null, newOwnerId: string | null }>}
         */
        async leaveRoom(roomId) {
          if (!roomId) return { ok: false, status: 0, outcome: null, newOwnerId: null }
          const token = getToken()
          let status = 0
          let outcome = null
          let newOwnerId = null
          if (token && typeof globalThis.fetch === 'function') {
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/leave`, {
              method: 'POST',
              headers: { authorization: `Bearer ${token}` }
            }).catch(() => null)
            status = res?.status ?? 0
            // A failed leave (offline, 4xx) keeps the room: hiding it locally
            // would be undone by the next authoritative room list anyway.
            if (!res?.ok) return { ok: false, status, outcome: null, newOwnerId: null }
            const body = await res.json().catch(() => ({}))
            outcome = body?.outcome ?? null
            newOwnerId = body?.new_owner_id ?? null
          }
          const sqlite = await getSqlite(instanceContext)
          if (sqlite) await markRoomLeft(sqlite, roomId)
          roomRoles.delete(roomId)
          notifyMembership({ roomId, type: 'left' })
          notifyRooms()
          return { ok: status === 200 || status === 204, status, outcome, newOwnerId }
        },

        /**
         * Deletes a room for every member (owner only) and drops the local copy.
         *
         * @returns {Promise<{ ok: boolean, status: number }>}
         */
        async deleteRoom(roomId) {
          if (!roomId) return { ok: false, status: 0 }
          const token = getToken()
          let status = 0
          if (token && typeof globalThis.fetch === 'function') {
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}`, {
              method: 'DELETE',
              headers: { authorization: `Bearer ${token}` }
            }).catch(() => null)
            status = res?.status ?? 0
            if (!res?.ok) return { ok: false, status }
          }
          const sqlite = await getSqlite(instanceContext)
          // Deleting is explicit and permanent: drop the room (cascading its
          // messages, attachments and secrets) instead of hiding it.
          await sqlite?.repos.rooms.remove(roomId).catch(() => {})
          roomRoles.delete(roomId)
          roomLimits.delete(roomId)
          notifyMembership({ roomId, type: 'deleted' })
          notifyRooms()
          return { ok: status === 204 || status === 200, status }
        },

        async uploadAttachment(roomId, file, opts = {}) {
          const processAttachment = instanceContext.media.processAttachment ??
            (await import('../lib/media/pipeline.js')).processAttachment
          const { fileNameForMime, PRESETS } = await import('../lib/media/presets.js')
          const requestedPreset = opts.preset ?? instanceContext.settings.get('transcodeQuality') ?? 'balanced'
          const presetName = typeof requestedPreset === 'string' && PRESETS[requestedPreset]
            ? requestedPreset
            : null
          const processed = await processAttachment(file, {
            preset: requestedPreset,
            // Metadata stripping is on unless the user turned it off.
            stripMetadata: instanceContext.settings.get('stripMetadata') !== false,
            signal: opts.signal,
            onProgress: opts.onProgress
          })
          opts.onProgress?.({ percent: 0, stage: 'encrypting' })

          const bytes = new Uint8Array(await processed.blob.arrayBuffer())
          const name = fileNameForMime(file.name, processed.mimeType)

          opts.onProgress?.({ percent: 50, stage: 'uploading' })
          const uploaded = await uploadBlob(roomId, bytes, { name, type: processed.mimeType }, opts.signal)
          const encrypted = uploaded.encrypted
          const serverAttachmentId = uploaded.id

          const thumbnailBlob = processed.thumbnail
          const thumbnailBytes = thumbnailBlob ? new Uint8Array(await thumbnailBlob.arrayBuffer()) : null
          const thumbnailMimeType = thumbnailBytes ? thumbnailBlob.type || 'image/webp' : null
          let thumbnailMeta = null
          if (thumbnailBytes && serverAttachmentId && opts.thumbnail !== false) {
            try {
              const thumbnailUpload = await uploadBlob(
                roomId,
                thumbnailBytes,
                { name: `${name}.thumb`, type: thumbnailMimeType },
                opts.signal
              )
              if (thumbnailUpload.id) {
                thumbnailMeta = {
                  thumbnailFileId: thumbnailUpload.id,
                  thumbnailSize: thumbnailBytes.length,
                  thumbnailPaddedSize: thumbnailUpload.encrypted.paddedSize,
                  thumbnailKey: bytesToBase64Url(thumbnailUpload.encrypted.inputKey),
                  thumbnailMimeType
                }
              }
            } catch (err) {
              if (err?.name === 'AbortError') throw err
            }
          }
          opts.onProgress?.({ percent: 100, stage: 'uploading' })

          const id = serverAttachmentId ?? `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          const meta = {
            id,
            serverAttachmentId,
            name,
            mimeType: processed.mimeType,
            size: bytes.byteLength,
            paddedSize: encrypted.paddedSize,
            encryptedSize: encrypted.encryptedSize,
            originalPlaintextSize: encrypted.originalPlaintextSize,
            width: processed.width,
            height: processed.height,
            duration: processed.duration,
            quality: processed.quality,
            ...(processed.category === 'video'
              ? {
                  videoPreset: processed.quality === 'transcoded' ? presetName : null,
                  videoCodec: processed.videoCodec ?? null,
                  audioCodec: processed.audioCodec ?? null,
                  variants: []
                }
              : {}),
            inputKey: bytesToBase64Url(encrypted.inputKey),
            encrypted: true,
            roomId,
            sender: 'You',
            createdAt: Date.now(),
            ...(thumbnailMeta ?? {}),
            ...(thumbnailMimeType ? { thumbnailMimeType } : {})
          }

          blobCache.put(id, bytes, meta.mimeType)
          if (thumbnailBytes) cacheAttachmentThumbnail(id, thumbnailBytes, thumbnailMimeType)

          const transcodedVideo = processed.category === 'video' && processed.quality === 'transcoded'
          const retainedVideo = processed.category === 'video' && processed.retainedOriginal === true
          if (processed.category === 'video' && presetName) {
            const index = VIDEO_PRESET_LADDER.indexOf(presetName)
            const scheduleTranscoded = transcodedVideo && index >= 0 && index < VIDEO_PRESET_LADDER.length - 1
            const scheduleRetained = retainedVideo && processed.fallbackAvailable === true && index >= 0
            if (scheduleTranscoded || scheduleRetained) {
              pendingVideoVariantSources.set(id, {
                file,
                preset: presetName,
                duration: processed.duration ?? meta.duration ?? null,
                retainedPrimary: scheduleRetained
              })
            }
          }
          return meta
        },

        /** Background preparation status for an attachment's lower renditions. */
        videoVariantStatus(attachmentId) {
          return videoVariantStatusMap.get(attachmentId) ?? null
        },

        setVideoVariantsAllowMetered(enabled) {
          try {
            globalThis.localStorage?.setItem('atoll.videoVariantsAllowMetered', enabled ? '1' : '0')
          } catch {}
          return Boolean(enabled)
        },

        async downloadAttachment(meta, opts = {}) {
          return readAttachment(meta, opts)
        },

        /** Synchronous object URL for an already cached attachment, or null. */
        attachmentPreviewUrl: (meta) => (
          meta?.previewUrl ?? (meta?.id ? blobCache.url(meta.id) : null)
        ),

        /** Synchronous preview URL (data URL or cached blob URL) for a thumbnail. */
        attachmentThumbnailPreviewUrl: (meta) => {
          if (!meta) return null
          if (meta.previewUrl) return meta.previewUrl
          if (meta.thumbnailData) return meta.thumbnailData
          return cachedAttachmentThumbnailUrl(meta.id)
        },

        /** Downloads and decrypts an attachment for inline rendering. */
        async loadAttachmentPreview(meta, opts = {}) {
          if (!meta?.id) return null
          const cached = blobCache.get(meta.id)
          if (cached) return blobCache.url(meta.id)
          const existing = attachmentPreviewLoads.get(meta.id)
          if (existing) return existing
          const task = (async () => {
            const { bytes } = await readAttachment(meta, {
              forceRemote: Boolean(meta.serverAttachmentId),
              signal: opts.signal
            })
            if (!bytes) return null
            blobCache.put(meta.id, bytes, meta.mimeType)
            return blobCache.url(meta.id)
          })().finally(() => {
            if (attachmentPreviewLoads.get(meta.id) === task) attachmentPreviewLoads.delete(meta.id)
          })
          attachmentPreviewLoads.set(meta.id, task)
          return task
        },

        /** Returns the small thumbnail image as a Blob with its real MIME type, or null. */
        async downloadAttachmentThumbnail(meta) {
          if (!meta) return null
          const cached = cachedAttachmentThumbnail(meta.id)
          if (cached) {
            return new Blob([cached], { type: meta.thumbnailMimeType || 'image/webp' })
          }
          if (meta.thumbnailData) {
            const persisted = dataUrlToBlob(meta.thumbnailData)
            if (!persisted) return null
            const bytes = new Uint8Array(await persisted.arrayBuffer())
            cacheAttachmentThumbnail(meta.id, bytes, persisted.type)
            return persisted
          }
          if (!meta.thumbnailFileId || !meta.thumbnailKey) return null
          const token = getToken()
          if (!token || typeof globalThis.fetch !== 'function') return null
          const padded = meta.thumbnailPaddedSize ?? 65536
          const { end: requiredEnd } = requiredEncryptedEnd(meta.thumbnailSize, padded)
          const endByte = Math.max(0, requiredEnd)
          const res = await downloadRange(meta.thumbnailFileId, 0, endByte, token)
          if (!res.ok) return null
          let ciphertext = new Uint8Array(await res.arrayBuffer())
          if (ciphertext.byteLength > endByte + 1) ciphertext = ciphertext.subarray(0, endByte + 1)
          const bytes = await decryptAttachment(ciphertext, {
            inputKey: meta.thumbnailKey,
            originalPlaintextSize: meta.thumbnailSize ?? 0,
            purpose: meta.purpose ?? 'message',
            roomId: meta.roomId ?? ''
          })
          const mimeType = meta.thumbnailMimeType || 'image/webp'
          cacheAttachmentThumbnail(meta.id, bytes, mimeType)
          return new Blob([bytes], { type: mimeType })
        },

        /**
         * Unread/mention/last-message summary for the conversation list (V2-44).
         * Own messages never count as unread; without a session the local
         * sender label 'You' is treated as self.
         */
        async roomSummary(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return { unread: 0, mention: false, preview: '' }
          const me = instanceContext.auth.session()?.user_id ?? null
          const [rows, attachmentRows, readRow] = await Promise.all([
            loadRoomMessageRows(sqlite, roomId, 'display'),
            loadRoomAttachmentRows(sqlite, roomId, { preview: true }),
            sqlite.repos.readState.get(roomId).catch(() => null)
          ])
          return buildRoomSummary(roomId, rows, attachmentRows, readRow, me, instanceContext)
        },

        /** Batched overview used by the chat list (one query per table). */
        async roomOverviews(roomIds = []) {
          const ids = [...new Set((roomIds ?? []).filter(Boolean))]
          if (ids.length === 0) return {}
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return {}
          const me = instanceContext.auth.session()?.user_id ?? null
          const [messageRows, attachmentRows, readRows, drafts] = await Promise.all([
            loadSummaryRowsForRooms(sqlite, ids),
            loadAttachmentPreviewsForRooms(sqlite, ids),
            sqlite.repos.readState?.all?.().catch(() => []) ?? Promise.resolve([]),
            sqlite.repos.drafts?.all?.().catch(() => []) ?? Promise.resolve([])
          ])
          const rowsByRoom = new Map()
          for (const row of messageRows) {
            const list = rowsByRoom.get(row.room_id) ?? []
            list.push(row)
            rowsByRoom.set(row.room_id, list)
          }
          const readByRoom = new Map((readRows ?? []).map((row) => [row.room_id, row]))
          const draftByRoom = new Map((drafts ?? []).map((row) => [row.room_id, row]))
          const metadataEntries = await Promise.all(ids.map(async (id) => [
            id,
            await readRoomMetadata(instanceContext, id).catch(() => null)
          ]))
          const metadataById = new Map(metadataEntries)
          const overviews = {}
          for (const id of ids) {
            const roomRows = rowsByRoom.get(id) ?? []
            const summary = buildRoomSummary(
              id,
              roomRows,
              attachmentRows,
              readByRoom.get(id) ?? null,
              me,
              instanceContext
            )
            const lastLive = roomRows
              .filter((row) => !isProtocolContentType(row.content_type) && row.deleted_at == null && !row.edit_of)
              .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0))
              .at(-1)
            const previewPending = Boolean(
              lastLive &&
              lastLive.plaintext == null &&
              Number(lastLive.ciphertext_length ?? lastLive.ciphertext?.length ?? 0) > 0 &&
              !pendingMessages.get(lastLive.message_id) &&
              lastLive.decrypt_state !== 'history' &&
              !summary.preview
            )
            overviews[id] = {
              summary,
              previewPending,
              metadata: metadataById.get(id) ?? null,
              draft: (() => {
                const row = draftByRoom.get(id)
                return row
                  ? { text: row.text ?? '', replyTo: row.reply_to ?? null, updatedAt: row.updated_at ?? null }
                  : null
              })(),
              status: roomStatusValue(id)
            }
          }
          return overviews
        },

        /** Decrypts only the newest visible message so the list preview can fill in. */
        async decryptRoomPreview(roomId) {
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite || !roomId) return false
          const recent = await loadRecentRoomRows(sqlite, roomId, 1)
          const row = recent[0]
          if (!row) return false
          if (row.plaintext != null) return false
          if (!row.ciphertext || !row.ciphertext.length) return false
          await decryptRoomHistory(instanceContext, roomId, sqlite, {
            rows: [row],
            notify: false
          })
          const updated = await sqlite.repos.messages.get(row.message_id).catch(() => null)
          const decrypted = Boolean(updated && updated.plaintext != null)
          if (decrypted) notifyRooms()
          return decrypted
        },

        /** Reconciles server room status without blocking list rendering. */
        async reconcileRoomStatuses(roomIds = []) {
          const ids = [...new Set((roomIds ?? []).filter(Boolean))]
          await Promise.all(ids.map(async (id) => {
            try { await reconcileRoomStatus(instanceContext, id) } catch {}
          }))
          return Object.fromEntries(ids.map((id) => [id, roomStatusValue(id)]))
        },

        /** Last message the user read in a room, or null when unknown. */
        async lastReadMessageId(roomId) {
          const sqlite = await getSqlite(instanceContext)
          const row = await sqlite?.repos.readState.get(roomId).catch(() => null)
          return row?.last_read_message_id ?? null
        },

        /** Per-room unsent composer draft, or null. */
        async getDraft(roomId) {
          const sqlite = await getSqlite(instanceContext)
          const row = await sqlite?.repos.drafts.get(roomId).catch(() => null)
          draftCache.set(
            draftCacheKey(instanceContext, roomId),
            row ? { text: row.text ?? '', replyTo: row.reply_to ?? null } : null
          )
          if (!row) return null
          return { text: row.text ?? '', replyTo: row.reply_to ?? null, updatedAt: row.updated_at ?? null }
        },

        /** Stores (or clears) a draft; called debounced by the composer. */
        async saveDraft(roomId, text, replyTo = null) {
          if (!roomId) return false
          const sqlite = await getSqlite(instanceContext)
          if (!sqlite) return false
          const key = draftCacheKey(instanceContext, roomId)
          let previous = draftCache.get(key)
          if (!draftCache.has(key)) {
            const row = await sqlite.repos.drafts.get(roomId).catch(() => null)
            previous = row ? { text: row.text ?? '', replyTo: row.reply_to ?? null } : null
            draftCache.set(key, previous)
          }
          const value = String(text ?? '')
          const reply = replyTo ?? null
          if (!value.trim() && !reply) {
            if (!previous) return false
            await sqlite.repos.drafts.remove(roomId).catch(() => {})
            draftCache.set(key, null)
            notifyDraft(roomId, null)
            return false
          }
          if (previous && previous.text === value && previous.replyTo === reply) return true
          await sqlite.repos.drafts.upsert({
            room_id: roomId,
            text: value,
            reply_to: reply,
            updated_at: Date.now()
          })
          const draft = { text: value, replyTo: reply }
          draftCache.set(key, draft)
          notifyDraft(roomId, draft)
          return true
        },

        async clearDraft(roomId) {
          if (!roomId) return false
          const sqlite = await getSqlite(instanceContext)
          const key = draftCacheKey(instanceContext, roomId)
          let previous = draftCache.get(key)
          if (!draftCache.has(key)) {
            const row = await sqlite?.repos.drafts.get(roomId).catch(() => null)
            previous = row ? { text: row.text ?? '', replyTo: row.reply_to ?? null } : null
          }
          await sqlite?.repos.drafts.remove(roomId).catch(() => {})
          draftCache.set(key, null)
          if (previous) notifyDraft(roomId, null)
          return true
        },

        /** Advances locally at once; the server call is debounced per room. */
        /** Marks a room read up to its newest stored message. */
        markRoomRead,

        readState: (roomId, lastReadMessageId) => enqueueReadStateWrite(roomId, async () => {
          const sqlite = await getSqlite(instanceContext)
          try {
            await sqlite?.repos.readState.upsert({
              room_id: roomId,
              last_read_message_id: lastReadMessageId,
              updated_at: Date.now()
            })
          } catch {}
          // Read receipts are optional per room; local unread state still
          // advances so the divider and badges behave.
          if (readReceiptsFor(roomId)) readStateFlusher.push(roomId, lastReadMessageId)
          // Notify the conversation list without re-rendering the active
          // thread (which marks read while rendering).
          notifyReadState(roomId)
          return true
        }),

        react: (messageId, emoji) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }),
        reply: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}/reply`, { text }),
        editMessage: (messageId, text) => post(`/api/v1/messages/${encodeURIComponent(messageId)}`, { text }),
        /**
         * Stores the room's disappearing timer in the encrypted room metadata
         * (so every member stamps `expires_at` and shows the banner) and keeps
         * a local mirror for sends. The server only receives it for retention
         * previews: expiry is client-enforced.
         */
        setDisappearingTimer: async (roomId, seconds) => {
          const value = Math.max(0, Number(seconds) || 0)
          retentionTimers.set(roomId, value)
          instanceContext.preferences.set(`room:retention:${roomId}`, value)
          notifyRooms()
          await Promise.resolve(
            instanceContext.chat.updateRoomMetadata(roomId, { disappearing_timer: value })
          ).catch(() => null)
          await post(`/api/v1/rooms/${encodeURIComponent(roomId)}/retention`, { seconds: value }).catch(() => {})
          return value
        },

        disappearingTimer: (roomId) => (retentionTimers.has(roomId)
          ? retentionTimers.get(roomId)
          : Number(instanceContext.preferences.get(`room:retention:${roomId}`)) || 0),

        purgeExpired: (now) => purgeExpiredRows(instanceContext, now),

        linkPreview: (url, publicKey) => seal({ url }, publicKey, 'link-preview-v1'),
        extensionProxy: (payload, publicKey) => seal(payload, publicKey, 'extension-proxy-v1')
        }
      }
    }
  }
})
