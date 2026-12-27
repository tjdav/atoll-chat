/**
 * Debounced read-state flushing (client spec §2.14).
 *
 * Read state advances locally immediately; the server is told after 30s per
 * room, immediately on room switch, and on backgrounding. Only the latest
 * message id per room is ever sent.
 *
 * @param {{ send: (roomId: string, messageId: string) => Promise<unknown>,
 *   delayMs?: number, timers?: { setTimeout: Function, clearTimeout: Function } }} options
 */
export function createReadStateFlusher(options) {
  const send = options.send
  const delayMs = options.delayMs ?? 30_000
  const timers = options.timers ?? {
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms)
      timer?.unref?.()
      return timer
    },
    clearTimeout: (handle) => clearTimeout(handle)
  }
  const pending = new Map()

  const flush = async (roomId) => {
    const entry = pending.get(roomId)
    if (!entry) return false
    pending.delete(roomId)
    timers.clearTimeout(entry.timer)
    try {
      await send(roomId, entry.messageId)
    } catch {}
    return true
  }

  return {
    /** Records the latest read position; the send is debounced per room. */
    push(roomId, messageId) {
      if (!roomId || !messageId) return
      const entry = pending.get(roomId)
      if (entry) timers.clearTimeout(entry.timer)
      pending.set(roomId, {
        messageId,
        timer: timers.setTimeout(() => { flush(roomId) }, delayMs)
      })
    },
    flush,
    flushAll: () => Promise.all([...pending.keys()].map((roomId) => flush(roomId))),
    pending: () => [...pending.keys()]
  }
}
