/**
 * SQLite worker for the web target.
 *
 * Runs the official SQLite WASM build with the opfs-sahpool VFS, which needs a
 * dedicated worker (synchronous OPFS access handles) but no COOP/COEP headers.
 * Requests are plain messages; the client driver serializes transactions.
 */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'

let db = null
let pool = null
let openedFile = null

const reply = (id, ok, payload) => {
  self.postMessage(ok ? { id, ok, result: payload } : { id, ok, error: String(payload?.message ?? payload) })
}

async function open({ directory = '/atoll', filename = '/app.db', capacity = 8 } = {}) {
  if (db) return true
  const sqlite3 = await sqlite3InitModule({ locateFile: (file) => `/assets/${file}` })
  pool = await sqlite3.installOpfsSAHPoolVfs({
    name: 'atoll',
    directory,
    initialCapacity: capacity
  })
  db = new pool.OpfsSAHPoolDb(filename)
  openedFile = filename
  return true
}

async function handle(type, args = {}) {
  if (type === 'open') return open(args)
  if (!db) throw new Error('SQLite database is not open')

  if (type === 'exec') {
    db.exec(args.sql)
    return true
  }
  if (type === 'all') {
    return db.selectObjects(args.sql, args.params ?? [])
  }
  if (type === 'run') {
    db.exec({ sql: args.sql, bind: args.params ?? [] })
    return { changes: db.changes() }
  }
  if (type === 'close') {
    db?.close()
    db = null
    return true
  }
  if (type === 'destroy') {
    db?.close()
    db = null
    if (pool && openedFile) {
      try {
        await pool.unlink(openedFile)
      } catch {}
    }
    openedFile = null
    return true
  }
  throw new Error(`Unknown SQLite worker request '${type}'`)
}

self.onmessage = async (event) => {
  const { id, type, args } = event.data ?? {}
  try {
    reply(id, true, await handle(type, args))
  } catch (error) {
    reply(id, false, error)
  }
}
