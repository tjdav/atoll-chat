/**
 * Room-scoped query helpers for chat surfaces.
 *
 * These extend the generic CRUD repos without replacing them, so Node tests
 * and legacy stores that only implement `all/get/upsert` keep working through
 * the plugin's fallbacks. Display queries deliberately skip the ciphertext BLOB.
 */
export function createChatRepoExtras() {
  const placeholders = (values) => values.map(() => '?').join(', ')

  return {
    messages: (driver, repo) => {
      const displayColumns = repo.columns
        .filter((column) => column !== 'ciphertext')
        .map((column) => `"${column}"`)
        .join(', ')
      const summaryColumns = [
        'message_id',
        'room_id',
        'sender_id',
        'sender_type',
        'epoch',
        'seq',
        'content_type',
        'plaintext',
        'reply_to',
        'edit_of',
        'deleted_at',
        'created_at',
        'mentions',
        'voice',
        'sticker',
        'decrypt_state'
      ].filter((column) => repo.columns.includes(column)).map((column) => `"${column}"`).join(', ')

      return {
        listByRoom (roomId) {
          return driver.all(
            'SELECT * FROM messages WHERE room_id = ? ORDER BY created_at ASC, message_id ASC',
            [roomId]
          )
        },

        listByRoomForDisplay (roomId) {
          return driver.all(
            `SELECT ${displayColumns} FROM messages WHERE room_id = ?`,
            [roomId]
          )
        },

        listUndecryptedByRoom (roomId) {
          return driver.all(
            `SELECT * FROM messages
             WHERE room_id = ? AND plaintext IS NULL AND deleted_at IS NULL
             ORDER BY created_at ASC, message_id ASC`,
            [roomId]
          )
        },

        listProtocolByRoom (roomId) {
          return driver.all(
            `SELECT * FROM messages
             WHERE room_id = ? AND deleted_at IS NULL
               AND content_type IN ('commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome')
             ORDER BY created_at ASC, message_id ASC`,
            [roomId]
          )
        },

        countNeedsClassification (roomId) {
          return driver.all(
            `SELECT COUNT(*) AS n FROM messages
             WHERE room_id = ? AND deleted_at IS NULL AND plaintext IS NULL AND decrypt_state IS NULL
               AND content_type NOT IN ('commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome')`,
            [roomId]
          ).then((rows) => Number(rows[0]?.n ?? 0))
        },

        latestServerCursor (roomId) {
          return driver.all(
            `SELECT epoch, seq FROM messages
             WHERE room_id = ? AND send_state = 'sent'
               AND NOT (epoch = 0 AND seq = 0 AND message_id LIKE 'msg-%')
             ORDER BY epoch DESC, seq DESC LIMIT 1`,
            [roomId]
          ).then((rows) => rows[0] ?? null)
        },

        listRecentUndecryptedByRoom (roomId, limit = 50) {
          const capped = Math.max(1, Math.min(500, Number(limit) || 50))
          return driver.all(
            `SELECT * FROM messages
             WHERE room_id = ? AND deleted_at IS NULL AND plaintext IS NULL
             ORDER BY created_at DESC, message_id DESC
             LIMIT ?`,
            [roomId, capped]
          )
        },

        listRecentDisplayByRoom (roomId, limit = 100) {
          const capped = Math.max(1, Math.min(500, Number(limit) || 100))
          return driver.all(
            `SELECT * FROM messages
             WHERE room_id = ? AND deleted_at IS NULL
               AND content_type NOT IN ('commit', 'proposal', 'room-key', 'profile', 'attachment-variants', 'welcome')
               AND edit_of IS NULL
             ORDER BY created_at DESC, message_id DESC
             LIMIT ?`,
            [roomId, capped]
          ).then((rows) => rows.reverse())
        },

        listSummariesForRooms (roomIds = []) {
          const ids = [...new Set(roomIds.filter(Boolean))]
          if (ids.length === 0) return Promise.resolve([])
          return driver.all(
            `SELECT ${summaryColumns}, length(ciphertext) AS ciphertext_length FROM messages
             WHERE room_id IN (${placeholders(ids)})
             ORDER BY created_at ASC, message_id ASC`,
            ids
          )
        },

        getMany (messageIds = []) {
          const ids = [...new Set(messageIds.filter(Boolean))]
          if (ids.length === 0) return Promise.resolve([])
          return driver.all(
            `SELECT * FROM messages WHERE message_id IN (${placeholders(ids)})`,
            ids
          )
        },

        async upsertMany (rows = []) {
          if (rows.length === 0) return
          await driver.transaction(async () => {
            for (const row of rows) await repo.upsert(row)
          })
        }
      }
    },

    attachments: (driver) => ({
      listByRoom (roomId) {
        return driver.all(
          'SELECT * FROM attachments WHERE room_id = ?',
          [roomId]
        )
      },

      listPreviewsByRoom (roomId) {
        return driver.all(
          `SELECT attachment_id, message_id, room_id, file_name, content_type
           FROM attachments WHERE room_id = ?`,
          [roomId]
        )
      },

      listPreviewsForRooms (roomIds = []) {
        const ids = [...new Set(roomIds.filter(Boolean))]
        if (ids.length === 0) return Promise.resolve([])
        return driver.all(
          `SELECT attachment_id, message_id, room_id, file_name, content_type
           FROM attachments WHERE room_id IN (${placeholders(ids)})`,
          ids
        )
      }
    }),

    reactions: (driver) => ({
      listByRoom (roomId) {
        return driver.all(
          'SELECT * FROM reactions WHERE room_id = ?',
          [roomId]
        )
      }
    })
  }
}
