import { definePlugin } from 'coralite'

/**
 * Per-room persistent outbound queue.
 *
 * The `outbox` table is the single source of truth for unsent messages:
 * one FIFO worker per room, rooms in parallel, transient retries with
 * backoff, and permanent failures that step aside so later messages pass.
 */
export default definePlugin({
  name: 'outbox',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ pending: () => 0 })
  },
  client: {
    context: async (_pluginContext) => {
      const MAX_ATTEMPTS = 5
      const BASE_BACKOFF_MS = 2_000
      const MAX_BACKOFF_MS = 30_000
      const sessions = new Map()
      const defaultTimers = {
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (id) => globalThis.clearTimeout(id)
      }

      /** Exponential backoff between attempts: 2s, 4s, 8s … capped at 30s. */
      const backoffFor = (retryCount = 0, { baseMs = BASE_BACKOFF_MS, maxMs = MAX_BACKOFF_MS } = {}) =>
        Math.min(maxMs, baseMs * 2 ** Math.max(0, Number(retryCount) || 0))

      const session = (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        let state = sessions.get(userId)
        if (!state) {
          state = {
            userId,
            instanceContext,
            entries: [],
            repo: null,
            hydration: null,
            writes: Promise.resolve(),
            seq: 0,
            eventListeners: new Set(),
            rooms: new Map(),
            activeControllers: new Map(),
            process: null,
            signal: null,
            now: () => Date.now(),
            timers: defaultTimers,
            stopping: false,
            stopStart: null
          }
          sessions.set(userId, state)
        } else {
          state.instanceContext = instanceContext
        }
        return state
      }

      const track = (state, work) => {
        state.writes = state.writes.then(work).catch(() => {})
        return state.writes
      }

      const emit = (state, event) => {
        for (const listener of [...state.eventListeners]) {
          try {
            listener(event)
          } catch {}
        }
      }

      const entryView = (entry) => ({
        id: entry.id,
        roomId: entry.roomId,
        payload: entry.payload,
        state: entry.state,
        attemptCount: entry.attemptCount,
        retryCount: entry.attemptCount,
        lastAttemptAt: entry.lastAttemptAt,
        lastError: entry.lastError,
        queueSeq: entry.queueSeq,
        createdAt: entry.createdAt
      })

      const toRow = (entry) => ({
        outbox_id: entry.id,
        room_id: entry.roomId,
        payload: JSON.stringify({ outboundVersion: 1, descriptor: entry.payload }),
        attempt_count: entry.attemptCount ?? 0,
        last_attempt_at: entry.lastAttemptAt ?? null,
        queue_seq: entry.queueSeq ?? 0,
        last_error: entry.lastError ?? null,
        state: entry.state ?? 'queued',
        created_at: entry.createdAt ?? Date.now()
      })

      const normalizeDescriptor = (value) => {
        const descriptor = value && typeof value === 'object' ? value : {}
        return {
          ...descriptor,
          text: typeof descriptor.text === 'string' ? descriptor.text : '',
          mentions: Array.isArray(descriptor.mentions) ? descriptor.mentions : [],
          attachments: Array.isArray(descriptor.attachments) ? descriptor.attachments : [],
          pendingAttachments: Array.isArray(descriptor.pendingAttachments) ? descriptor.pendingAttachments : []
        }
      }

      const decodeLegacyPayload = async (raw) => {
        if (raw?.outboundVersion === 1 && raw.descriptor) {
          return { payload: normalizeDescriptor(raw.descriptor), migrated: false }
        }
        if (raw && typeof raw.plaintext === 'string') {
          const { decodeMessage } = await import('../lib/chat/message-envelope.js')
          const decoded = decodeMessage(raw.plaintext)
          return {
            payload: normalizeDescriptor({
              text: decoded.text,
              mentions: decoded.mentions,
              attachments: decoded.attachments,
              voice: decoded.voice,
              linkPreview: decoded.linkPreview,
              expiresAt: decoded.expiresAt,
              sticker: decoded.sticker,
              senderName: decoded.senderName,
              senderAvatar: decoded.senderAvatar,
              replyTo: null,
              pendingAttachments: []
            }),
            migrated: true
          }
        }
        return { payload: normalizeDescriptor(raw), migrated: false }
      }

      const hydrate = (instanceContext) => {
        const state = session(instanceContext)
        if (!state.hydration) {
          state.hydration = (async () => {
            const sqlite = await instanceContext.storage.openSqlite(state.userId)
            state.repo = sqlite.repos.outbox
            const rows = await state.repo.all()
            const parsed = []
            for (const row of rows) {
              let raw = null
              try {
                raw = JSON.parse(row.payload)
              } catch {}
              const { payload, migrated } = await decodeLegacyPayload(raw)
              const attemptCount = Number(row.attempt_count) || 0
              const createdAt = Number(row.created_at) || Number(raw?.queuedAt) || Date.now()
              const storedState = typeof row.state === 'string' && row.state ? row.state : ''
              const interrupted = storedState === 'preparing' || storedState === 'sending'
              const stateName = interrupted
                ? 'queued'
                : storedState ||
                  (attemptCount >= MAX_ATTEMPTS ? 'failed' : 'queued')
              const lastAttemptAt = Number(row.last_attempt_at) || null
              const queueSeq = Number(row.queue_seq) || createdAt
              parsed.push({
                migrated: migrated || interrupted || !row.state || row.queue_seq == null,
                entry: {
                  id: row.outbox_id,
                  roomId: row.room_id ?? '',
                  payload,
                  state: stateName,
                  attemptCount,
                  lastAttemptAt,
                  lastError: row.last_error ?? null,
                  queueSeq,
                  createdAt,
                  nextAttemptAt: stateName === 'reconnecting' && lastAttemptAt
                    ? lastAttemptAt + backoffFor(Math.max(0, attemptCount - 1))
                    : 0
                }
              })
            }
            parsed.sort((a, b) => a.entry.queueSeq - b.entry.queueSeq)
            let nextSeq = 0
            for (const item of parsed) {
              if (item.entry.queueSeq > nextSeq) nextSeq = item.entry.queueSeq
              else item.entry.queueSeq = ++nextSeq
              state.entries.push(item.entry)
              if (item.migrated) {
                try {
                  await state.repo.upsert(toRow(item.entry))
                } catch {}
              }
            }
            state.seq = nextSeq
            return state.repo
          })()
        }
        return state.hydration
      }

      const persistEntry = (state, entry) => track(state, async () => {
        const repo = state.repo ?? await hydrate(state.instanceContext)
        if (!state.entries.includes(entry)) return
        await repo.upsert(toRow(entry))
      })

      const removePersisted = (state, id) => track(state, async () => {
        const repo = state.repo ?? await hydrate(state.instanceContext)
        await repo.remove(id)
      })

      const roomEntries = (state, roomId) =>
        state.entries
          .filter((entry) => entry.roomId === roomId)
          .sort((a, b) => a.queueSeq - b.queueSeq)

      const ensureWorker = (state, roomId) => {
        let worker = state.rooms.get(roomId)
        if (!worker) {
          worker = { running: false, rerun: false, timer: null, immediate: false }
          state.rooms.set(roomId, worker)
        }
        return worker
      }

      const clearWorkerTimer = (state, worker) => {
        if (!worker.timer) return
        state.timers.clearTimeout(worker.timer)
        worker.timer = null
      }

      const classifyFailure = (error) => {
        if (error?.failureKind === 'transient') return true
        if (error?.failureKind === 'permanent') return false
        const match = /(?:failed with|status|http)?\s*(\d{3})/i.exec(String(error?.message ?? ''))
        const status = Number(error?.status) || Number(match?.[1])
        if (Number.isFinite(status) && status > 0) return status >= 500 || status === 408 || status === 429
        return error?.name === 'TypeError' || error?.name === 'NetworkError' || error?.code === 'NETWORK'
      }

      const runRoom = async (state, roomId, worker) => {
        if (worker.running) {
          worker.rerun = true
          return
        }
        worker.running = true
        try {
          while (!state.stopping && !state.signal?.aborted && typeof state.process === 'function') {
            const candidate = roomEntries(state, roomId).find((entry) => entry.state !== 'failed')
            if (!candidate) break
            if (candidate.state === 'reconnecting') {
              const now = state.now()
              const due = Number(candidate.nextAttemptAt) || 0
              if (due > now && !worker.immediate) {
                const delay = Math.max(0, due - now)
                clearWorkerTimer(state, worker)
                worker.timer = state.timers.setTimeout(() => {
                  worker.timer = null
                  kickRoom(state, roomId)
                }, delay)
                worker.timer?.unref?.()
                break
              }
            }
            worker.immediate = false
            const controller = new AbortController()
            state.activeControllers.set(candidate.id, controller)
            const hooks = {
              signal: controller.signal,
              setPhase: (phase, extra = {}) => {
                if (!state.entries.includes(candidate)) return
                candidate.state = phase
                if (extra.error) candidate.lastError = String(extra.error)
                persistEntry(state, candidate)
                emit(state, {
                  type: 'phase',
                  roomId: candidate.roomId,
                  id: candidate.id,
                  phase,
                  ...extra
                })
              },
              progress: (stage, percent) => {
                if (!state.entries.includes(candidate)) return
                emit(state, {
                  type: 'progress',
                  roomId: candidate.roomId,
                  id: candidate.id,
                  stage,
                  percent: Number(percent) || 0
                })
              },
              updatePayload: (payload) => {
                if (!state.entries.includes(candidate)) return Promise.resolve()
                candidate.payload = normalizeDescriptor(payload)
                emit(state, {
                  type: 'update',
                  roomId: candidate.roomId,
                  id: candidate.id,
                  payload: candidate.payload
                })
                return persistEntry(state, candidate)
              }
            }
            let failure = null
            try {
              await state.process({
                id: candidate.id,
                roomId: candidate.roomId,
                payload: candidate.payload,
                createdAt: candidate.createdAt,
                attemptCount: candidate.attemptCount
              }, hooks)
            } catch (error) {
              failure = error
            }
            state.activeControllers.delete(candidate.id)
            if (!state.entries.includes(candidate)) continue
            if (failure) {
              if (state.stopping || state.signal?.aborted) break
              const message = failure?.message ? String(failure.message) : 'Send failed'
              const transient = classifyFailure(failure)
              if (transient) {
                candidate.attemptCount = (candidate.attemptCount ?? 0) + 1
                candidate.lastAttemptAt = state.now()
                candidate.lastError = message
                if (candidate.attemptCount >= MAX_ATTEMPTS) {
                  candidate.state = 'failed'
                  candidate.nextAttemptAt = 0
                  persistEntry(state, candidate)
                  emit(state, {
                    type: 'failed',
                    roomId: candidate.roomId,
                    id: candidate.id,
                    error: message,
                    permanent: false
                  })
                  continue
                }
                candidate.state = 'reconnecting'
                candidate.nextAttemptAt = candidate.lastAttemptAt + backoffFor(candidate.attemptCount - 1)
                persistEntry(state, candidate)
                emit(state, {
                  type: 'reconnecting',
                  roomId: candidate.roomId,
                  id: candidate.id,
                  error: message,
                  attempt: candidate.attemptCount,
                  nextAttemptAt: candidate.nextAttemptAt
                })
                const delay = Math.max(0, candidate.nextAttemptAt - state.now())
                clearWorkerTimer(state, worker)
                worker.timer = state.timers.setTimeout(() => {
                  worker.timer = null
                  kickRoom(state, roomId)
                }, delay)
                worker.timer?.unref?.()
                break
              }
              candidate.state = 'failed'
              candidate.lastError = message
              candidate.nextAttemptAt = 0
              persistEntry(state, candidate)
              emit(state, {
                type: 'failed',
                roomId: candidate.roomId,
                id: candidate.id,
                error: message,
                permanent: true
              })
              continue
            }
            state.entries = state.entries.filter((entry) => entry !== candidate)
            removePersisted(state, candidate.id)
            emit(state, {
              type: 'sent',
              roomId: candidate.roomId,
              id: candidate.id
            })
          }
        } finally {
          worker.running = false
          if (worker.rerun && !state.signal?.aborted) {
            worker.rerun = false
            kickRoom(state, roomId)
          }
        }
      }

      const kickRoom = (state, roomId, { immediate = false } = {}) => {
        if (!roomId) return
        const worker = ensureWorker(state, roomId)
        clearWorkerTimer(state, worker)
        if (immediate) worker.immediate = true
        if (!state.process) return
        if (worker.running) {
          worker.rerun = true
          return
        }
        void runRoom(state, roomId, worker)
      }

      const resetAndKickAll = (state) => {
        for (const entry of state.entries) {
          if (entry.state === 'reconnecting') entry.nextAttemptAt = 0
        }
        for (const roomId of new Set(state.entries.map((entry) => entry.roomId))) {
          kickRoom(state, roomId, { immediate: true })
        }
      }

      return (instanceContext) => ({
        ready: () => hydrate(instanceContext).then(() => {}),
        settled: () => session(instanceContext).writes,

        backoffFor,

        async enqueue (message = {}) {
          const state = session(instanceContext)
          await hydrate(instanceContext)
          const createdAt = Number(message.createdAt) || Date.now()
          const entry = {
            id: message.id ?? `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            roomId: message.roomId ?? '',
            payload: normalizeDescriptor(message.payload),
            state: message.state ?? 'queued',
            attemptCount: Number(message.attemptCount) || 0,
            lastAttemptAt: null,
            lastError: null,
            queueSeq: ++state.seq,
            createdAt,
            nextAttemptAt: 0
          }
          state.entries.push(entry)
          await persistEntry(state, entry)
          emit(state, {
            type: 'queued',
            roomId: entry.roomId,
            id: entry.id,
            createdAt: entry.createdAt,
            payload: entry.payload,
            retried: false
          })
          kickRoom(state, entry.roomId)
          return entryView(entry)
        },

        list: (roomId = null) => {
          const state = session(instanceContext)
          const entries = roomId ? state.entries.filter((entry) => entry.roomId === roomId) : state.entries
          return [...entries]
            .sort((a, b) => a.queueSeq - b.queueSeq)
            .map(entryView)
        },

        get: (id) => {
          const state = session(instanceContext)
          const entry = state.entries.find((item) => item.id === id)
          return entry ? entryView(entry) : null
        },

        pending: (roomId = null) => {
          const state = session(instanceContext)
          return (roomId ? state.entries.filter((entry) => entry.roomId === roomId) : state.entries).length
        },

        onEvent: (listener, signal) => {
          const state = session(instanceContext)
          if (typeof listener !== 'function') return () => {}
          state.eventListeners.add(listener)
          const unsub = () => state.eventListeners.delete(listener)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        },

        async retry (id, options = {}) {
          const state = session(instanceContext)
          await hydrate(instanceContext)
          const entry = state.entries.find((item) => item.id === id)
          if (!entry || entry.state !== 'failed') return null
          if (options?.payload !== undefined) entry.payload = normalizeDescriptor(options.payload)
          entry.state = 'queued'
          entry.attemptCount = 0
          entry.lastAttemptAt = null
          entry.lastError = null
          entry.nextAttemptAt = 0
          entry.createdAt = state.now()
          entry.queueSeq = ++state.seq
          await persistEntry(state, entry)
          emit(state, {
            type: 'queued',
            roomId: entry.roomId,
            id: entry.id,
            createdAt: entry.createdAt,
            payload: entry.payload,
            retried: true
          })
          kickRoom(state, entry.roomId)
          return entryView(entry)
        },

        async discard (id) {
          const state = session(instanceContext)
          await hydrate(instanceContext)
          const entry = state.entries.find((item) => item.id === id)
          if (!entry) return null
          state.activeControllers.get(id)?.abort?.()
          state.activeControllers.delete(id)
          state.entries = state.entries.filter((item) => item !== entry)
          await removePersisted(state, id)
          const worker = state.rooms.get(entry.roomId)
          if (worker) clearWorkerTimer(state, worker)
          emit(state, {
            type: 'discarded',
            roomId: entry.roomId,
            id: entry.id
          })
          kickRoom(state, entry.roomId)
          return entryView(entry)
        },

        async updatePayload (id, payload) {
          const state = session(instanceContext)
          await hydrate(instanceContext)
          const entry = state.entries.find((item) => item.id === id)
          if (!entry) return null
          entry.payload = normalizeDescriptor(payload)
          await persistEntry(state, entry)
          return entryView(entry)
        },

        start ({ process, signal, now = () => Date.now(), timers = defaultTimers } = {}) {
          const state = session(instanceContext)
          if (typeof process !== 'function') return null
          state.stopStart?.()
          state.process = process
          state.signal = signal ?? null
          state.now = now
          state.timers = timers
          state.stopping = false

          const onPageHide = () => { state.stopping = true }
          const onPageShow = (event) => {
            if (!event?.persisted) return
            state.stopping = false
            resetAndKickAll(state)
          }
          globalThis.addEventListener?.('pagehide', onPageHide)
          globalThis.addEventListener?.('beforeunload', onPageHide)
          globalThis.addEventListener?.('pageshow', onPageShow)

          const unsubReconnect = instanceContext?.socket?.onReconnect?.(() => {
            resetAndKickAll(state)
          })
          const onOnline = () => { resetAndKickAll(state) }
          globalThis.addEventListener?.('online', onOnline)

          const stop = () => {
            for (const worker of state.rooms.values()) clearWorkerTimer(state, worker)
            for (const controller of state.activeControllers.values()) controller.abort?.()
            state.activeControllers.clear()
            if (typeof unsubReconnect === 'function') unsubReconnect()
            globalThis.removeEventListener?.('online', onOnline)
            globalThis.removeEventListener?.('pagehide', onPageHide)
            globalThis.removeEventListener?.('beforeunload', onPageHide)
            globalThis.removeEventListener?.('pageshow', onPageShow)
            state.stopping = true
            state.process = null
            state.stopStart = null
          }
          signal?.addEventListener?.('abort', stop, { once: true })
          state.stopStart = stop

          void hydrate(instanceContext).then(() => {
            if (signal?.aborted) return
            for (const entry of state.entries) {
              if (entry.state === 'preparing' || entry.state === 'sending') {
                entry.state = 'queued'
                entry.nextAttemptAt = 0
                persistEntry(state, entry)
              }
              emit(state, {
                type: 'restored',
                roomId: entry.roomId,
                id: entry.id,
                state: entry.state,
                error: entry.lastError,
                createdAt: entry.createdAt,
                payload: entry.payload
              })
            }
            for (const roomId of new Set(state.entries.map((entry) => entry.roomId))) {
              kickRoom(state, roomId)
            }
          })
          return { stop, kick: () => resetAndKickAll(state) }
        }
      })
    }
  }
})
