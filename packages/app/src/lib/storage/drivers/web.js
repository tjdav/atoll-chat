const DEFAULT_WORKER_URL = '/assets/sqlite-worker.js'

/**
 * SQLite driver for the web target.
 *
 * Persistence lives in the OPFS-backed worker (opfs-sahpool VFS). This side is
 * an RPC client: operations are serialized, and a transaction holds the queue
 * for the whole callback so BEGIN/COMMIT can never interleave.
 *
 * @param {{ workerUrl?: string, worker?: Worker, openConfig?: object }} [options]
 * @returns {import('../driver.js').SqliteDriver & { open: (config?: object) => Promise<unknown> }}
 */
export function createWebSqliteDriver(options = {}) {
  const worker = options.worker ?? new Worker(options.workerUrl ?? DEFAULT_WORKER_URL, { type: 'module' })
  const pending = new Map()
  const listeners = new Set()
  let nextId = 0
  let queue = Promise.resolve()
  let transactionToken = null
  let openPromise = null

  const onMessage = (event) => {
    const { id, ok, result, error } = event.data ?? {}
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    if (ok) request.resolve(result)
    else request.reject(new Error(error))
  }
  worker.addEventListener('message', onMessage)

  const send = (type, args) => {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      worker.postMessage({ id, type, args })
    })
  }

  const schedule = (fn) => {
    const result = queue.then(fn)
    queue = result.then(() => {}, () => {})
    return result
  }

  const guarded = (type, args) => (transactionToken ? send(type, args) : schedule(() => send(type, args)))

  return {
    open(config = {}) {
      openPromise ??= schedule(() => send('open', { ...options.openConfig, ...config }))
      return openPromise
    },
    exec(sql) {
      return guarded('exec', { sql })
    },
    all(sql, params = []) {
      return guarded('all', { sql, params })
    },
    run(sql, params = []) {
      return guarded('run', { sql, params })
    },
    async transaction(fn) {
      if (transactionToken) return fn()
      return schedule(async () => {
        transactionToken = {}
        await send('exec', { sql: 'BEGIN' })
        try {
          const result = await fn()
          await send('exec', { sql: 'COMMIT' })
          return result
        } catch (error) {
          await send('exec', { sql: 'ROLLBACK' })
          throw error
        } finally {
          transactionToken = null
        }
      })
    },
    async destroy() {
      await schedule(() => send('destroy'))
      worker.terminate?.()
    },
    async close() {
      await schedule(() => send('close'))
      worker.removeEventListener?.('message', onMessage)
      for (const listener of listeners) listener()
      listeners.clear()
      worker.terminate?.()
    }
  }
}
