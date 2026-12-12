export const TYPING_TTL_MS = 5000
export const TYPING_DEBOUNCE_MS = 4000
export const TYPING_IDLE_MS = 3000

/**
 * Tracks who is typing in each room. Entries expire after `ttlMs`; callers run
 * `prune()` periodically to turn missed `stop` events into removals.
 */
export function createTypingTracker ({
  ttlMs = TYPING_TTL_MS,
  now = () => Date.now(),
  onChange = () => {}
} = {}) {
  const rooms = new Map()

  const snapshot = (roomId) => [...(rooms.get(roomId)?.keys() ?? [])]
  const notify = (roomId) => onChange(roomId, snapshot(roomId))

  const pruneRoom = (roomId, at) => {
    const users = rooms.get(roomId)
    if (!users) return false
    let changed = false
    for (const [userId, expiresAt] of users) {
      if (expiresAt <= at) {
        users.delete(userId)
        changed = true
      }
    }
    if (users.size === 0) rooms.delete(roomId)
    return changed
  }

  return {
    start (roomId, userId, { ttl = ttlMs } = {}) {
      if (!roomId || !userId) return
      if (!rooms.has(roomId)) rooms.set(roomId, new Map())
      rooms.get(roomId).set(userId, now() + ttl)
      notify(roomId)
    },

    stop (roomId, userId) {
      const users = rooms.get(roomId)
      if (!users?.delete(userId)) return
      if (users.size === 0) rooms.delete(roomId)
      notify(roomId)
    },

    list (roomId) {
      pruneRoom(roomId, now())
      return snapshot(roomId)
    },

    prune () {
      const at = now()
      for (const roomId of [...rooms.keys()]) {
        if (pruneRoom(roomId, at)) notify(roomId)
      }
    },

    clearRoom (roomId) {
      if (!rooms.delete(roomId)) return
      notify(roomId)
    }
  }
}

/**
 * Debounces outgoing typing starts and emits a stop after three idle seconds.
 * `emit(roomId, active)` should publish `client-typing.start` or `.stop`.
 */
export function createTypingEmitter ({
  emit = () => {},
  debounceMs = TYPING_DEBOUNCE_MS,
  idleMs = TYPING_IDLE_MS,
  now = () => Date.now(),
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(id)
} = {}) {
  let activeRoomId = null
  let lastStartAt = 0
  let idleTimer = null

  const clearIdle = () => {
    if (idleTimer == null) return
    clearTimeoutFn(idleTimer)
    idleTimer = null
  }

  const stop = () => {
    if (!activeRoomId) return
    const roomId = activeRoomId
    activeRoomId = null
    lastStartAt = 0
    clearIdle()
    emit(roomId, false)
  }

  return {
    input (roomId, hasText) {
      if (!roomId || !hasText) {
        stop()
        return
      }
      if (activeRoomId && activeRoomId !== roomId) stop()

      const at = now()
      if (!activeRoomId || at - lastStartAt >= debounceMs) {
        activeRoomId = roomId
        lastStartAt = at
        emit(roomId, true)
      }

      clearIdle()
      idleTimer = setTimeoutFn(() => {
        idleTimer = null
        stop()
      }, idleMs)
    },

    stop,

    dispose () {
      stop()
    }
  }
}
