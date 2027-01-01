import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { applyMigrations, appliedMigrations, MIGRATIONS, SCHEMA_VERSION } from '../src/lib/storage/migrations.js'

function createNodeDriver() {
  const db = new DatabaseSync(':memory:')
  let depth = 0

  return {
    db,
    driver: {
      async exec(sql) {
        db.exec(sql)
      },
      async all(sql, params = []) {
        return db.prepare(sql).all(...params)
      },
      async run(sql, params = []) {
        const info = db.prepare(sql).run(...params)
        return { changes: Number(info.changes) }
      },
      async transaction(fn) {
        if (depth > 0) return fn()
        depth += 1
        db.exec('BEGIN')
        try {
          const result = await fn()
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        } finally {
          depth -= 1
        }
      },
      async close() {
        db.close()
      }
    }
  }
}

const tableNames = (db) => db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all()
  .map((row) => row.name)

const indexNames = (db) => db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((row) => row.name)

test('generated migrations match the SQL files on disk', () => {
  const dir = new URL('../migrations/', import.meta.url)
  const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()
  assert.deepEqual(MIGRATIONS.map((migration) => migration.name), files)
  for (const migration of MIGRATIONS) {
    assert.equal(migration.sql, readFileSync(new URL(migration.name, dir), 'utf8'), migration.name)
  }
})

test('all migrations apply in order on a fresh database', async () => {
  const { db, driver } = createNodeDriver()
  try {
    const appliedAt = []
    const result = await applyMigrations(driver, { now: () => 1700000000000 + appliedAt.length, onApply: (name) => appliedAt.push(name) })
    assert.equal(SCHEMA_VERSION, MIGRATIONS.length)
    assert.deepEqual(result.applied, MIGRATIONS.map((m) => m.name))
    assert.deepEqual(appliedAt, result.applied)
    assert.equal(result.version, MIGRATIONS.length)

    const rows = db.prepare('SELECT name, applied_at FROM _migrations ORDER BY id').all()
    assert.equal(rows.length, MIGRATIONS.length)
    assert.equal(rows[0].name, '0001_init.sql')
    assert.equal(rows.at(-1).name, MIGRATIONS.at(-1).name)
    assert.equal(rows[0].applied_at, 1700000000000)
  } finally {
    await driver.close()
  }
})

test('all expected tables and indexes exist', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    const tables = tableNames(db)
    for (const table of [
      '_migrations', '_meta', 'users', 'devices',
      'rooms', 'room_members', 'room_order',
      'messages', 'message_versions', 'reactions', 'local_messages',
      'attachments', 'read_state', 'drafts', 'outbox', 'blocked_users',
      'user_preferences', 'nicknames', 'device_names', 'sessions', 'calls',
      'mls_rooms', 'room_secrets', 'sync_state', 'processed_events', 'ext_storage'
    ]) {
      assert.ok(tables.includes(table), `missing table ${table}`)
    }

    const indexes = indexNames(db)
    for (const index of [
      'idx_devices_user', 'idx_room_order_position', 'idx_messages_room_epoch_seq',
      'idx_messages_room_created', 'idx_reactions_message', 'idx_local_messages_room',
      'idx_attachments_message', 'idx_outbox_room', 'idx_outbox_room_seq', 'idx_sessions_room',
      'idx_calls_room', 'idx_processed_events_time'
    ]) {
      assert.ok(indexes.includes(index), `missing index ${index}`)
    }
  } finally {
    await driver.close()
  }
})

test('amendment columns and tables are present', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
    assert.ok(columns('rooms').includes('left_at'))
    assert.ok(columns('rooms').includes('requires_rejoin'))
    assert.ok(columns('rooms').includes('server_room'))
    assert.ok(columns('rooms').includes('joined_at'))
    assert.ok(columns('messages').includes('send_state'))
    assert.ok(columns('messages').includes('decrypt_state'))
    assert.ok(columns('messages').includes('mentions'))
    assert.ok(columns('messages').includes('voice'))
    assert.ok(columns('messages').includes('link_preview'))
    assert.ok(columns('messages').includes('bot_key_leaf_index'))
    assert.ok(columns('messages').includes('bot_signature'))
    assert.ok(columns('messages').includes('bot_signature_valid'))
    assert.ok(columns('mls_rooms').includes('welcome_processed'))
    assert.ok(columns('attachments').includes('thumbnail_mime_type'))
    assert.ok(columns('attachments').includes('thumbnail_data'))
    assert.ok(columns('attachments').includes('variants'))
    assert.ok(columns('attachments').includes('video_preset'))
    assert.ok(columns('attachments').includes('video_codec'))
    assert.ok(columns('attachments').includes('audio_codec'))
    assert.ok(columns('local_messages').includes('speaker'))
    assert.ok(columns('local_messages').includes('content_type'))
    assert.ok(columns('local_messages').includes('card_data'))
    assert.ok(columns('outbox').includes('queue_seq'))
    assert.ok(columns('outbox').includes('last_error'))
    assert.ok(columns('outbox').includes('state'))
    assert.ok(tableNames(db).includes('room_secrets'))
  } finally {
    await driver.close()
  }
})

test('0026 normalizes legacy chat rows without resurrecting tombstones', async () => {
  const { db, driver } = createNodeDriver()
  try {
    const before = MIGRATIONS.filter((migration) => migration.name !== '0026_chat_legacy_cleanup.sql')
    await applyMigrations(driver, { migrations: before })
    db.exec(`
      INSERT INTO rooms (room_id, created_at, updated_at, joined_at, server_room)
        VALUES ('r1', 1, 1, 1, 1);
    `)
    const insert = db.prepare(`
      INSERT INTO messages
        (message_id, room_id, sender_id, sender_type, epoch, seq, content_type, ciphertext, plaintext, decrypt_state, created_at, deleted_at)
      VALUES (?, 'r1', 'u1', 'user', 1, 1, ?, ?, ?, ?, 10, ?)
    `)
    const fallbackEn = new TextEncoder().encode('Unable to decrypt')
    const fallbackFr = new TextEncoder().encode('Déchiffrement impossible')
    const validText = new TextEncoder().encode('hello')
    insert.run('live-en', 'text', fallbackEn, 'Unable to decrypt', null, null)
    insert.run('live-fr', 'text', fallbackFr, 'Déchiffrement impossible', null, null)
    insert.run('valid-text', 'text', validText, 'hello', null, null)
    insert.run('deleted-fallback', 'text', fallbackEn, 'Unable to decrypt', 'pending', 99)
    insert.run('protocol-commit', 'commit', new Uint8Array([1, 2, 3]), null, 'pending', null)

    const applied = await applyMigrations(driver)
    assert.deepEqual(applied.applied, ['0026_chat_legacy_cleanup.sql'])

    const get = (id) => db.prepare('SELECT message_id, content_type, plaintext, length(ciphertext) AS clen, decrypt_state FROM messages WHERE message_id = ?').get(id)
    for (const id of ['live-en', 'live-fr']) {
      assert.deepEqual({ ...get(id) }, {
        message_id: id,
        content_type: 'application',
        plaintext: null,
        clen: 0,
        decrypt_state: 'pending'
      })
    }
    assert.deepEqual({ ...get('valid-text') }, {
      message_id: 'valid-text',
      content_type: 'application',
      plaintext: 'hello',
      clen: 5,
      decrypt_state: null
    })
    const deleted = get('deleted-fallback')
    assert.equal(deleted.content_type, 'application')
    assert.equal(deleted.plaintext, 'Unable to decrypt')
    assert.equal(deleted.clen, 17)
    assert.equal(deleted.decrypt_state, null)
    assert.deepEqual({ ...get('protocol-commit') }, {
      message_id: 'protocol-commit',
      content_type: 'commit',
      plaintext: null,
      clen: 3,
      decrypt_state: null
    })
  } finally {
    await driver.close()
  }
})

test('foreign keys are enforced and cascades delete children', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)

    db.exec(`
      INSERT INTO rooms (room_id, created_at, updated_at) VALUES ('r1', 1, 1);
      INSERT INTO messages (message_id, room_id, sender_id, sender_type, epoch, seq, content_type, ciphertext, created_at)
        VALUES ('m1', 'r1', 'u1', 'user', 1, 1, 'text', x'00', 1);
      INSERT INTO attachments (attachment_id, message_id, room_id, file_id, file_size, padded_size, content_type)
        VALUES ('a1', 'm1', 'r1', 'f1', 1, 1, 'text/plain');
    `)

    assert.throws(() => {
      db.exec("INSERT INTO messages (message_id, room_id, sender_id, sender_type, epoch, seq, content_type, ciphertext, created_at) VALUES ('m2', 'missing', 'u1', 'user', 1, 1, 'text', x'00', 1)")
    })

    db.exec("DELETE FROM messages WHERE message_id = 'm1'")
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n, 0)

    db.exec(`
      INSERT INTO messages (message_id, room_id, sender_id, sender_type, epoch, seq, content_type, ciphertext, created_at)
        VALUES ('m3', 'r1', 'u1', 'user', 1, 1, 'text', x'00', 1);
      DELETE FROM rooms WHERE room_id = 'r1';
    `)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0)
  } finally {
    await driver.close()
  }
})

test('re-running migrations is a no-op', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    const second = await applyMigrations(driver)
    assert.deepEqual(second.applied, [])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n, MIGRATIONS.length)
    assert.deepEqual(await appliedMigrations(driver), MIGRATIONS.map((m) => m.name))
  } finally {
    await driver.close()
  }
})

test('a failing migration rolls back and is not recorded', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    const broken = { name: '9999_broken.sql', sql: 'CREATE TABLE ok_table (id TEXT); THIS IS NOT SQL;' }
    await assert.rejects(() => applyMigrations(driver, { migrations: [...MIGRATIONS, broken] }))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n, MIGRATIONS.length)
    assert.ok(!tableNames(db).includes('ok_table'))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE name = ?').get(broken.name).n, 0)
  } finally {
    await driver.close()
  }
})

test('attachments may exist without a message but still cascade when one is deleted', async () => {
  const { db, driver } = createNodeDriver()
  try {
    await applyMigrations(driver)
    db.exec(`
      INSERT INTO rooms (room_id, created_at, updated_at) VALUES ('r1', 1, 1);
      INSERT INTO messages (message_id, room_id, sender_id, sender_type, epoch, seq, content_type, ciphertext, created_at)
        VALUES ('m1', 'r1', 'u1', 'user', 1, 1, 'text', x'00', 1);
      INSERT INTO attachments (attachment_id, message_id, room_id, file_id, file_size, padded_size, content_type)
        VALUES ('a-local', NULL, 'r1', 'f1', 10, 10, 'text/plain');
      INSERT INTO attachments (attachment_id, message_id, room_id, file_id, file_size, padded_size, content_type)
        VALUES ('a-linked', 'm1', 'r1', 'f2', 10, 10, 'text/plain');
    `)

    // A NULL message_id is allowed (local curation documents/media).
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE message_id IS NULL").get().n, 1)

    // Deleting the message still cascades to its attachment only.
    db.exec("DELETE FROM messages WHERE message_id = 'm1'")
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n, 1)
    assert.equal(db.prepare('SELECT attachment_id FROM attachments').get().attachment_id, 'a-local')
  } finally {
    await driver.close()
  }
})
