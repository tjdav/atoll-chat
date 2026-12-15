/**
 * Opt-in persistence for the global store.
 *
 * The adapter is a tiny async key/value surface:
 *   { get(key): Promise<string|null>, set(key, value): Promise<void>|void }
 * (SQLite meta, localStorage or a test stub). Only the listed keys are
 * persisted; everything else stays in memory because its owning subsystem
 * already persists it (rooms, preferences, read state, session).
 */
export function createStorePersistence({
  store,
  storage,
  keys = [],
  prefix = 'store:',
  debounceMs = 250,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle)
} = {}) {
  const timers = new Map()

  const save = (key) => {
    const write = () => {
      timers.delete(key)
      const value = store?.[key]
      Promise.resolve(storage.set(`${prefix}${key}`, JSON.stringify(value ?? null))).catch(() => {})
    }
    const pending = timers.get(key)
    if (pending) cancel(pending)
    if (!debounceMs) {
      write()
      return
    }
    timers.set(key, schedule(write, debounceMs))
  }

  const unsubscribers = []

  /** Subscribes the persisted keys; returns a cleanup that unsubscribes all. */
  const subscribe = () => {
    for (const key of keys) unsubscribers.push(store.subscribe(key, () => save(key)))
    return () => {
      for (const off of unsubscribers.splice(0)) off?.()
      for (const handle of timers.values()) cancel(handle)
      timers.clear()
    }
  }

  /** Applies saved values before the UI reads them. */
  const restore = async () => {
    for (const key of keys) {
      const raw = await storage.get(`${prefix}${key}`)
      if (raw == null) continue
      try {
        store[key] = JSON.parse(raw)
      } catch {}
    }
  }

  return { restore, subscribe }
}
