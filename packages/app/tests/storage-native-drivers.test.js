import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStorageDriver } from '../src/lib/storage/factory.js'
import { openCapacitorConnection, wrapCapacitorDatabase } from '../src/lib/storage/drivers/capacitor.js'
import { wrapTauriDatabase } from '../src/lib/storage/drivers/tauri.js'

test('tauri driver maps the plugin API onto the driver contract', async () => {
  const calls = []
  const database = {
    execute: async (sql, params) => {
      calls.push(['execute', sql, params])
      return { rowsAffected: 3 }
    },
    select: async (sql, params) => {
      calls.push(['select', sql, params])
      return [{ id: 'a' }]
    },
    close: async () => { calls.push(['close']) }
  }

  const driver = wrapTauriDatabase(database)
  await driver.exec('CREATE TABLE t (id TEXT)')
  assert.deepEqual(await driver.all('SELECT * FROM t WHERE id = ?', ['a']), [{ id: 'a' }])
  assert.deepEqual(await driver.run('UPDATE t SET id = ?', ['b']), { changes: 3 })
  await driver.close()

  assert.deepEqual(calls, [
    ['execute', 'CREATE TABLE t (id TEXT)', undefined],
    ['select', 'SELECT * FROM t WHERE id = ?', ['a']],
    ['execute', 'UPDATE t SET id = ?', ['b']],
    ['close']
  ])
})

test('tauri driver transactions commit and roll back', async () => {
  const seen = []
  const driver = wrapTauriDatabase({
    execute: async (sql) => { seen.push(sql) },
    select: async () => []
  })

  await driver.transaction(async () => {
    await driver.exec('A')
  })
  assert.deepEqual(seen, ['BEGIN', 'A', 'COMMIT'])

  seen.length = 0
  await assert.rejects(() => driver.transaction(async () => {
    await driver.exec('B')
    throw new Error('boom')
  }), /boom/)
  assert.deepEqual(seen, ['BEGIN', 'B', 'ROLLBACK'])
})

test('capacitor driver maps query/run/transaction', async () => {
  const calls = []
  const database = {
    execute: async (sql, transaction) => { calls.push(['execute', sql, transaction]) },
    query: async (sql, params) => { calls.push(['query', sql, params]); return { values: [{ id: 'a' }] } },
    run: async (sql, params, transaction) => { calls.push(['run', sql, params, transaction]); return { changes: { changes: 2 } } },
    beginTransaction: async () => { calls.push(['begin']) },
    commitTransaction: async () => { calls.push(['commit']) },
    rollbackTransaction: async () => { calls.push(['rollback']) },
    close: async () => { calls.push(['close']) }
  }

  const driver = wrapCapacitorDatabase(database, { platform: 'android' })
  await driver.exec('PRAGMA foreign_keys = ON')
  assert.deepEqual(await driver.all('SELECT * FROM t', []), [{ id: 'a' }])
  assert.deepEqual(await driver.run('DELETE FROM t WHERE id = ?', ['a']), { changes: 2 })
  await driver.transaction(async () => {
    await driver.exec('A')
    await driver.run('B')
  })
  await assert.rejects(() => driver.transaction(async () => {
    throw new Error('boom')
  }), /boom/)
  await driver.close()

  assert.deepEqual(calls, [
    ['execute', 'PRAGMA foreign_keys = ON', true],
    ['query', 'SELECT * FROM t', []],
    ['run', 'DELETE FROM t WHERE id = ?', ['a'], true],
    ['begin'],
    ['execute', 'A', false],
    ['run', 'B', [], false],
    ['commit'],
    ['begin'],
    ['rollback'],
    ['close']
  ])
})

test('capacitor driver translates blobs for Android and restores byte arrays', async () => {
  const seen = []
  const database = {
    execute: async () => {},
    query: async (sql, params) => {
      seen.push(['query', sql, params])
      return { values: [{ id: 'a', payload: [1, 2, 255] }] }
    },
    run: async (sql, params, transaction) => {
      seen.push(['run', sql, params, transaction])
      return { changes: { changes: 1 } }
    }
  }

  const android = wrapCapacitorDatabase(database, { platform: 'android' })
  await android.run('INSERT INTO t (payload) VALUES (?)', [new Uint8Array([1, 2, 255])])
  const rows = await android.all('SELECT payload FROM t')
  assert.deepEqual(seen[0], ['run', 'INSERT INTO t (payload) VALUES (?)', [{ type: 'Buffer', data: [1, 2, 255] }], true])
  assert.ok(rows[0].payload instanceof Uint8Array)
  assert.deepEqual(Array.from(rows[0].payload), [1, 2, 255])

  const ios = wrapCapacitorDatabase(database, { platform: 'ios' })
  await ios.run('INSERT INTO t (payload) VALUES (?)', [new Uint8Array([3, 4])])
  assert.ok(seen[2][2][0] instanceof Uint8Array)
})

test('capacitor connection opens and recovers a connection left by a reload', async () => {
  const calls = []
  let attempts = 0
  const connection = {
    createConnection: async (name, encrypted, mode, version, readonly) => {
      attempts += 1
      calls.push(['create', name, encrypted, mode, version, readonly])
      if (attempts === 1) throw new Error('CreateConnection: Connection atoll_u1 already exists')
      return { name }
    },
    closeConnection: async (name, readonly) => { calls.push(['close', name, readonly]) }
  }
  const database = await openCapacitorConnection(connection, 'atoll_u1')
  assert.deepEqual(database, { name: 'atoll_u1' })
  assert.deepEqual(calls, [
    ['create', 'atoll_u1', false, 'no-encryption', 1, false],
    ['close', 'atoll_u1', false],
    ['create', 'atoll_u1', false, 'no-encryption', 1, false]
  ])

  await assert.rejects(() => openCapacitorConnection({
    createConnection: async () => { throw new Error('disk full') },
    closeConnection: async () => {}
  }, 'atoll_u1'), /disk full/)
})

test('storage driver factory selects the platform backend', async () => {
  const made = []
  const loaders = {
    tauri: async () => (userId) => { made.push(['tauri', userId]); return { name: 'tauri' } },
    capacitor: async () => (userId) => { made.push(['capacitor', userId]); return { name: 'capacitor' } },
    web: async () => (options) => {
      made.push(['web', options.openConfig.filename])
      return { open: async () => { made.push(['web-open']) } }
    }
  }

  assert.deepEqual(await createStorageDriver({ userId: 'u1', platform: 'tauri', loaders }), { name: 'tauri' })
  assert.deepEqual(await createStorageDriver({ userId: 'u1', platform: 'ios', loaders }), { name: 'capacitor' })
  await createStorageDriver({ userId: 'u1', platform: 'web', loaders })
  // Web is the default when no native platform is present (Node).
  await createStorageDriver({ userId: 'u2', loaders })

  assert.deepEqual(made, [
    ['tauri', 'u1'],
    ['capacitor', 'u1'],
    ['web', '/atoll_u1.db'],
    ['web-open'],
    ['web', '/atoll_u2.db'],
    ['web-open']
  ])
})
