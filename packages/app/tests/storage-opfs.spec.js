import { expect, test } from '@playwright/test'

// The opfs-sahpool VFS is exclusive per origin, so only one project exercises it.
test.skip(({ viewport }) => viewport.width < 1400, 'OPFS pool is origin-exclusive')

test('SQLite worker persists a database in OPFS @shell', async ({ page }) => {
  await page.goto('/')

  const rows = await page.evaluate(async () => {
    const worker = new Worker('/assets/sqlite-worker.js', { type: 'module' })
    const rpc = (type, args) => new Promise((resolve, reject) => {
      const id = crypto.randomUUID()
      const onMessage = (event) => {
        if (event.data?.id !== id) return
        worker.removeEventListener('message', onMessage)
        if (event.data.ok) resolve(event.data.result)
        else reject(new Error(event.data.error))
      }
      worker.addEventListener('message', onMessage)
      worker.postMessage({ id, type, args })
    })

    try {
      await rpc('open', { filename: '/smoke.db' })
      await rpc('exec', { sql: 'CREATE TABLE IF NOT EXISTS smoke (id TEXT PRIMARY KEY, value TEXT)' })
      await rpc('run', {
        sql: 'INSERT INTO smoke (id, value) VALUES (?, ?) ON CONFLICT ("id") DO UPDATE SET "value" = excluded."value"',
        params: ['a', '1']
      })
      await rpc('run', {
        sql: 'INSERT INTO smoke (id, value) VALUES (?, ?) ON CONFLICT ("id") DO UPDATE SET "value" = excluded."value"',
        params: ['a', '2']
      })
      return await rpc('all', { sql: 'SELECT id, value FROM smoke ORDER BY id' })
    } finally {
      await rpc('close').catch(() => {})
      worker.terminate()
    }
  })

  expect(rows).toEqual([{ id: 'a', value: '2' }])
})
