import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createWebSqliteDriver } from '../src/lib/storage/drivers/web.js'

class FakeWorker {
  constructor (handler) {
    this.handler = handler
    this.messages = []
    this.listeners = new Set()
    this.terminated = false
  }

  addEventListener (type, fn) {
    if (type === 'message') this.listeners.add(fn)
  }

  removeEventListener (type, fn) {
    this.listeners.delete(fn)
  }

  postMessage (message) {
    this.messages.push(message)
    queueMicrotask(async () => {
      try {
        const result = await this.handler(message)
        this.#emit({ id: message.id, ok: true, result })
      } catch (error) {
        this.#emit({ id: message.id, ok: false, error: String(error?.message ?? error) })
      }
    })
  }

  #emit (data) {
    for (const listener of this.listeners) listener({ data })
  }

  terminate () {
    this.terminated = true
  }
}

const createDriver = (handler) => {
  const worker = new FakeWorker(handler)
  return { worker, driver: createWebSqliteDriver({ worker }) }
}

test('web driver maps operations to worker requests', async () => {
  const { worker, driver } = createDriver(async (message) => {
    if (message.type === 'all') return [{ one: 1 }]
    if (message.type === 'run') return { changes: 2 }
    return true
  })

  assert.equal(await driver.exec('CREATE TABLE t (id TEXT)'), true)
  assert.deepEqual(await driver.all('SELECT 1 AS one'), [{ one: 1 }])
  assert.deepEqual(await driver.run('INSERT INTO t VALUES (?)', ['a']), { changes: 2 })

  assert.deepEqual(worker.messages.map((m) => m.type), ['exec', 'all', 'run'])
  assert.deepEqual(worker.messages[2].args, { sql: 'INSERT INTO t VALUES (?)', params: ['a'] })
})

test('a transaction holds the queue until commit', async () => {
  const { worker, driver } = createDriver(async (message) => {
    if (message.type === 'exec' && message.args.sql.startsWith('SELECT')) return true
    return message.args?.sql ?? true
  })

  const order = []
  const transaction = driver.transaction(async () => {
    await driver.exec('A')
    await driver.exec('B')
    order.push('callback-done')
  })
  const concurrent = driver.exec('C')
  await Promise.all([transaction, concurrent])

  assert.deepEqual(worker.messages.map((m) => m.args?.sql), ['BEGIN', 'A', 'B', 'COMMIT', 'C'])
  assert.deepEqual(order, ['callback-done'])
})

test('a failing transaction rolls back and rethrows', async () => {
  const { worker, driver } = createDriver(async (message) => {
    if (message.args?.sql === 'FAIL') throw new Error('boom')
    return true
  })

  await assert.rejects(() => driver.transaction(async () => {
    await driver.exec('OK')
    await driver.exec('FAIL')
  }), /boom/)

  assert.deepEqual(worker.messages.map((m) => m.args?.sql), ['BEGIN', 'OK', 'FAIL', 'ROLLBACK'])
})

test('nested transactions join the outer one', async () => {
  const { worker, driver } = createDriver(async () => true)

  await driver.transaction(async () => {
    await driver.exec('OUTER')
    await driver.transaction(async () => {
      await driver.exec('INNER')
    })
  })

  assert.deepEqual(worker.messages.map((m) => m.args?.sql), ['BEGIN', 'OUTER', 'INNER', 'COMMIT'])
})

test('worker errors reject the operation', async () => {
  const { driver } = createDriver(async (message) => {
    if (message.type === 'all') throw new Error('SQL error')
    return true
  })

  await assert.rejects(() => driver.all('SELECT broken'), /SQL error/)
})

test('close sends a close request and terminates the worker', async () => {
  const { worker, driver } = createDriver(async () => true)
  await driver.close()
  assert.equal(worker.messages.at(-1).type, 'close')
  assert.equal(worker.terminated, true)
})
