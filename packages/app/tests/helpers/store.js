/**
 * Stand-in for the Coralite global store in unit tests.
 *
 * Declared keys get per-key `subscribe`/notify, and new keys are created on
 * write like the real proxy-backed store.
 */
export const createFrameworkStore = (initial = {}) => {
  const values = { ...initial }
  const subscribers = new Map()

  const notify = (key, value) => {
    for (const callback of subscribers.get(key) ?? []) callback(value)
  }

  const store = {
    subscribe(key, callback) {
      if (!subscribers.has(key)) subscribers.set(key, new Set())
      subscribers.get(key).add(callback)
      return () => subscribers.get(key)?.delete(callback)
    }
  }

  const defineKey = (key) => {
    if (key in store) return
    Object.defineProperty(store, key, {
      enumerable: true,
      configurable: true,
      get: () => values[key],
      set: (value) => {
        values[key] = value
        notify(key, value)
      }
    })
  }

  for (const key of Object.keys(values)) defineKey(key)

  return new Proxy(store, {
    get: (target, key) => (key in target ? target[key] : values[key]),
    set: (target, key, value) => {
      defineKey(key)
      target[key] = value
      return true
    }
  })
}
