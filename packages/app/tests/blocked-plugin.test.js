import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import blockedPlugin from '../src/plugins/blocked-plugin.js'

function createInstanceContext (userId = 'u-1') {
  const rows = new Map()
  const repo = {
    async all () { return [...rows.values()] },
    async upsert (row) { rows.set(row.user_id, row) },
    async remove (key) { rows.delete(key) },
    async clear () { rows.clear() }
  }
  let session = userId ? { user_id: userId } : null
  const instanceContext = {
    auth: { session: () => session },
    storage: { openSqlite: async (id) => ({ userId: id, repos: { blockedUsers: repo } }) }
  }
  return { instanceContext, rows, setSession: (value) => { session = value } }
}

test('blocked users persist through the blocked_users repo', async () => {
  const { instanceContext, rows } = createInstanceContext()
  const blocked = (await blockedPlugin.client.context(testContext({})))(testContext(instanceContext))

  await blocked.ready()
  assert.deepEqual(blocked.list(), [])

  await blocked.add('u-2')
  assert.equal(blocked.isBlocked('u-2'), true)
  assert.deepEqual([...rows.keys()], ['u-2'])

  await blocked.add('u-3')
  await blocked.remove('u-2')
  assert.deepEqual(blocked.list(), ['u-3'])
  assert.deepEqual([...rows.keys()], ['u-3'])

  await blocked.clear()
  assert.deepEqual(blocked.list(), [])
  assert.equal(rows.size, 0)
})

test('a new session hydrates the stored block list', async () => {
  const { instanceContext, rows } = createInstanceContext()
  rows.set('u-9', { user_id: 'u-9', blocked_at: 1 })

  const blocked = (await blockedPlugin.client.context(testContext({})))(testContext(instanceContext))
  await blocked.ready()
  assert.deepEqual(blocked.list(), ['u-9'])
})

test('changing users clears the cache and reloads', async () => {
  const perUser = new Map([
    ['u-1', new Map([['a', { user_id: 'a', blocked_at: 1 }]])],
    ['u-2', new Map([['b', { user_id: 'b', blocked_at: 2 }]])]
  ])
  let session = { user_id: 'u-1' }

  const blocked = (await blockedPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => session },
    storage: {
      openSqlite: async (id) => ({
        userId: id,
        repos: {
          blockedUsers: {
            all: async () => [...(perUser.get(id)?.values() ?? [])],
            upsert: async () => {},
            remove: async () => {},
            clear: async () => perUser.get(id)?.clear()
          }
        }
      })
    }
  }))

  await blocked.ready()
  assert.deepEqual(blocked.list(), ['a'])

  session = { user_id: 'u-2' }
  await blocked.ready()
  assert.deepEqual(blocked.list(), ['b'])

  session = null
  await blocked.ready()
  assert.deepEqual(blocked.list(), [])
})

test('onChange notifies subscribers', async () => {
  const { instanceContext } = createInstanceContext()
  const blocked = (await blockedPlugin.client.context(testContext({})))(testContext(instanceContext))
  const seen = []
  const off = blocked.onChange((items) => seen.push(items))

  await blocked.add('u-2')
  off()
  await blocked.add('u-3')

  assert.deepEqual(seen.at(-1), ['u-2'])
})
