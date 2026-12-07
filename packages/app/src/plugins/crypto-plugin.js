import { definePlugin } from 'coralite'

/** Level 2, position 20 — RFC 9420 MLS (ts-mls) + multi-client sync + preferences AES-GCM + two-phase MLS commit. */
export default definePlugin({
  name: 'crypto',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({ ready: () => false })
  },
  client: {
    context: async (_pluginContext) => {
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      const {
        createMlsEngine,
        deriveAesGcmKey,
        encryptPreferenceValue,
        decryptPreferenceValue
      } = await import('../lib/crypto/mls-engine.js')
      const {
        ensureKeyPackages,
        createEncryptedRoomGroup,
        restoreRoomGroup,
        persistRoomGroup,
        addMemberByUserId,
        pollAndJoinWelcomes
      } = await import('../lib/crypto/mls-sync.js')

      const mlsEngine = createMlsEngine()

      const getDb = (instanceContext) => {
        const userId = instanceContext?.auth?.session?.()?.user_id ?? '__anon__'
        return instanceContext?.storage?.open?.(userId) ?? null
      }

      const getToken = () => getSessionToken()

      return (instanceContext) => ({
        ready: () => true,
        opaque: () => null,
        mls: () => mlsEngine,
        sessions: () => null,
        derivePreferenceKey: (rawKey) => deriveAesGcmKey(rawKey, 'atoll-preferences-v1'),
        encryptPreference: encryptPreferenceValue,
        decryptPreference: decryptPreferenceValue,

        mlsSync: {
          ensureKeyPackages: (opts = {}) => ensureKeyPackages({
            mls: mlsEngine,
            db: getDb(instanceContext),
            userId: opts.userId ?? instanceContext?.auth?.session?.()?.user_id ?? 'anon',
            clientId: opts.clientId,
            token: opts.token ?? getToken(),
            minCount: opts.minCount
          }),
          createRoomGroup: (roomId, userId) => createEncryptedRoomGroup({
            mls: mlsEngine,
            db: getDb(instanceContext),
            roomId,
            userId: userId ?? instanceContext?.auth?.session?.()?.user_id ?? 'anon'
          }),
          restoreRoomGroup: (roomId) => restoreRoomGroup({
            mls: mlsEngine,
            db: getDb(instanceContext),
            roomId
          }),
          persistRoomGroup: (roomId) => persistRoomGroup({
            mls: mlsEngine,
            db: getDb(instanceContext),
            roomId
          }),
          addMember: (opts) => addMemberByUserId({
            mls: mlsEngine,
            db: getDb(instanceContext),
            token: opts.token ?? getToken(),
            ...opts
          }),
          pollWelcomes: (opts = {}) => pollAndJoinWelcomes({
            mls: mlsEngine,
            db: getDb(instanceContext),
            token: opts.token ?? getToken()
          })
        },

        /**
         * Two-phase commit: prepare locally, POST, then merge on 2xx.
         * On 409 the pending commit is cleared, the winner is processed, and the commit is retried.
         */
        async commitPendingProposals(roomId, proposals, processWinner = () => {}) {
          const pending = { roomId, proposals, epoch: Date.now() }
          const path = `/api/v1/rooms/${encodeURIComponent(roomId)}/mls/commit`

          const response = await fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(pending)
          })

          if (response.ok) {
            const merged = await fetch(`${path}/merge`, { method: 'POST' })
            if (!merged.ok) throw new Error('MLS merge failed')
            return { status: 'merged', pending }
          }

          if (response.status === 409) {
            await fetch(`${path}/clear`, { method: 'POST' })
            await processWinner(await response.json().catch(() => null))
            return this.commitPendingProposals(roomId, proposals, processWinner)
          }

          throw new Error(`MLS commit failed with ${response.status}`)
        }
      })
    }
  }
})
