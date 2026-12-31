import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import storagePlugin from '../src/plugins/storage-plugin.js'
import { createSqliteStorage } from '../src/lib/storage/session.js'
import { MIGRATIONS } from '../src/lib/storage/migrations.js'

function nodeDriver (db = new DatabaseSync(':memory:')) {
  let depth = 0
  let closed = false
  return {
    db,
    driver: {
      closed: () => closed,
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
      async close () { closed = true; db.close() }
    }
  }
}

test('createSqliteStorage migrates, exposes repos and closes', async () => {
  const { db, driver } = nodeDriver()
  const storage = await createSqliteStorage({ userId: 'u1', createDriver: async () => driver })

  assert.equal(storage.userId, 'u1')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n, MIGRATIONS.length)
  assert.equal(typeof storage.repos.rooms.upsert, 'function')
  assert.equal(typeof storage.meta.set, 'function')

  await storage.repos.rooms.upsert({ room_id: 'r1', created_at: 1, updated_at: 1 })
  assert.equal((await storage.repos.rooms.get('r1')).room_id, 'r1')

  await storage.close()
  assert.equal(driver.closed(), true)
})

test('createSqliteStorage closes the driver when migrations fail', async () => {
  const { driver } = nodeDriver()
  const broken = {
    ...driver,
    async exec (sql) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS _meta')) throw new Error('disk full')
      return driver.exec(sql)
    }
  }

  await assert.rejects(() => createSqliteStorage({ userId: 'u2', createDriver: async () => broken }), /disk full/)
  assert.equal(driver.closed(), true)
})

test('the storage plugin exposes the current user database and follows the session', async () => {
  const { driver } = nodeDriver()
  let session = null
  let sessionListener = null
  const instanceContext = {
    auth: {
      session: () => session,
      onSessionChange: (callback) => { sessionListener = callback }
    }
  }
  const storage = (await storagePlugin.client.context(testContext({})))(testContext(instanceContext))
  await storage.openSqlite('u1', { driver })

  // Login opens the database for the current user.
  session = { user_id: 'u1' }
  sessionListener(session)

  await storage.meta.set('cursor', '42')
  assert.equal(await storage.meta.get('cursor'), '42')
  assert.deepEqual(await storage.meta.keys(), ['cursor'])
  await storage.meta.delete('cursor')
  assert.equal(await storage.meta.get('cursor'), null)

  await storage.execute('CREATE TABLE probe (id TEXT PRIMARY KEY)')
  await storage.execute('INSERT INTO probe (id) VALUES (?)', ['p1'])
  assert.deepEqual((await storage.query('SELECT id FROM probe')).map((row) => row.id), ['p1'])
  assert.equal(typeof (await storage.repos()).rooms.upsert, 'function')

  // Logout closes the database but keeps its data.
  session = null
  sessionListener(null)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(driver.closed(), true)
})
