import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { applyMigrations } from '../src/lib/storage/migrations.js'
import { createMetaRepo, createRepos, STORAGE_TABLES } from '../src/lib/storage/repos.js'

function createDriver () {
  const db = new DatabaseSync(':memory:')
  let depth = 0
  return {
    db,
    driver: {
      async exec (sql) { db.exec(sql) },
      async all (sql, params = []) { return db.prepare(sql).all(...params) },
      async run (sql, params = []) { return { changes: Number(db.prepare(sql).run(...params).changes) } },
      async transaction (fn) {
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
      async close () { db.close() }
    }
  }
}

const openRepos = async () => {
  const { db, driver } = createDriver()
  await applyMigrations(driver)
  return { db, driver, repos: await createRepos(driver) }
}

test('a repo exists for every storage table with schema-derived columns', async () => {
  const { driver, repos } = await openRepos()
  try {
    assert.deepEqual(Object.keys(repos).length, STORAGE_TABLES.length)
    assert.deepEqual(repos.rooms.primaryKey, ['room_id'])
    assert.ok(repos.attachments.columns.includes('downloaded_at'))
    assert.ok(repos.messages.columns.includes('send_state'))
    assert.deepEqual(repos.roomMembers.primaryKey, ['room_id', 'user_id'])
  } finally {
    await driver.close()
  }
})

test('single-key repos round-trip rows', async () => {
  const { driver, repos } = await openRepos()
  try {
    await repos.rooms.upsert({ room_id: 'r1', name: 'First', created_at: 1, updated_at: 1 })
    // node:sqlite returns null-prototype rows; normalize before comparing.
    assert.deepEqual({ ...(await repos.rooms.get('r1')) }, {
      room_id: 'r1',
      name: 'First',
      avatar_file_id: null,
      metadata_blob: null,
      metadata_version: 1,
      created_at: 1,
      updated_at: 1,
      left_at: null,
      requires_rejoin: 0,
      server_room: 0,
      joined_at: null
    })
    assert.equal(await repos.rooms.has('r1'), true)
    assert.equal(await repos.rooms.has('missing'), false)

    await repos.rooms.upsert({ room_id: 'r1', name: 'Renamed', created_at: 1, updated_at: 2 })
    assert.equal((await repos.rooms.get('r1')).name, 'Renamed')
    assert.equal((await repos.rooms.get('r1')).updated_at, 2)
    assert.equal(await repos.rooms.count(), 1)

    await repos.rooms.remove('r1')
    assert.equal(await repos.rooms.get('r1'), null)
  } finally {
    await driver.close()
  }
})

test('composite primary keys upsert and delete correctly', async () => {
  const { driver, repos } = await openRepos()
  try {
    await repos.rooms.upsert({ room_id: 'r1', created_at: 1, updated_at: 1 })
    await repos.roomMembers.upsert({ room_id: 'r1', user_id: 'u1', role: 'owner', joined_at: 1 })
    await repos.roomMembers.upsert({ room_id: 'r1', user_id: 'u2', role: 'member', joined_at: 2 })
    await repos.roomMembers.upsert({ room_id: 'r1', user_id: 'u1', role: 'moderator', joined_at: 1 })
    assert.equal(await repos.roomMembers.count(), 2)
    assert.equal((await repos.roomMembers.get('r1', 'u1')).role, 'moderator')

    await repos.roomMembers.remove('r1', 'u2')
    assert.equal(await repos.roomMembers.count(), 1)
  } finally {
    await driver.close()
  }
})

test('feature extras extend a repo without duplicating CRUD', async () => {
  const { driver, repos } = await openRepos()
  try {
    const custom = await createRepos(driver, {
      tables: ['messages'],
      extras: {
        messages: (driver, repo) => ({
          byRoom: (roomId) => driver.all('SELECT * FROM messages WHERE room_id = ? ORDER BY created_at', [roomId])
        })
      }
    })
    assert.equal(typeof custom.messages.byRoom, 'function')
    assert.equal(typeof custom.messages.upsert, 'function')
  } finally {
    await driver.close()
  }
})

test('meta repo stores and updates bookkeeping values', async () => {
  const { driver } = await openRepos()
  try {
    const meta = createMetaRepo(driver)
    assert.equal(await meta.get('last_user_seq'), null)
    await meta.set('last_user_seq', 12)
    await meta.set('last_user_seq', 13)
    assert.equal(await meta.get('last_user_seq'), '13')
    await meta.remove('last_user_seq')
    assert.equal(await meta.get('last_user_seq'), null)
  } finally {
    await driver.close()
  }
})
