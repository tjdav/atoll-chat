import { definePlugin } from 'coralite'

/**
 * Level 2, position 20 - MLS (CoreCrypto in the browser, ts-mls in Node tests)
 * + multi-client sync + preferences AES-GCM + two-phase MLS commit.
 */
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
        keyPackageCountForClient,
        createEncryptedRoomGroup,
        restoreRoomGroup,
        persistRoomGroup,
        addMemberByUserId,
        pollAndJoinWelcomes,
        processPendingRemoves
      } = await import('../lib/crypto/mls-sync.js')

      const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes))

      const canUseCoreCrypto =
        typeof globalThis.window !== 'undefined' &&
        typeof globalThis.WebAssembly !== 'undefined'

      const tsEngine = createMlsEngine()

      // Plugin-wide: exactly one CoreCrypto engine may open the keystore.
      let coreEngine = null
      let coreUserId = null
      let coreEnginePromise = null
      const roomEpochs = new Map()

      return (instanceContext) => {

        const getToken = () => getSessionToken()
        const getUserId = () => instanceContext?.auth?.session?.()?.user_id ?? null

        const getClientId = async () => {
          try {
            const { getClientId: readClientId } = await import('../lib/auth/client-id.js')
            return readClientId()
          } catch {
            return 'client-web'
          }
        }

        const transport = {
          async sendCommitBundle(bundle, meta = {}) {
            const roomId = meta.roomId
            const token = getToken()
            if (!roomId || !token) throw new Error('Cannot deliver MLS commit without a room and session')
            const headers = { authorization: `Bearer ${token}` }

            if (bundle?.welcome && meta.targetUserId) {
              const welcomeBytes = bundle.welcome instanceof Uint8Array
                ? bundle.welcome
                : bundle.welcome.serialize()
              const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
                method: 'POST',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ user_id: meta.targetUserId, welcome_data: toBase64(welcomeBytes) })
              })
              if (!res.ok) throw new Error(`Add room member failed with ${res.status}`)
            }

            const commitBytes = bundle?.commit instanceof Uint8Array
              ? bundle.commit
              : new Uint8Array(bundle?.commit ?? [])
            const res = await fetch(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
              method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({
                sender_client_id: await getClientId(),
                epoch: meta.epoch ?? 0,
                content_type: 'commit',
                ciphertext: toBase64(commitBytes)
              })
            })
            if (!res.ok) throw new Error(`MLS commit submit failed with ${res.status}`)
          }
        }

        const ensureCoreEngine = async () => {
          const userId = getUserId()
          if (!userId) throw new Error('MLS requires an authenticated session')
          if (coreEngine && coreUserId === userId) return coreEngine
          // One engine per user: the browser keystore VFS cannot be opened twice.
          coreEnginePromise ??= (async () => {
            const { createCoreCryptoEngine } = await import('../lib/crypto/corecrypto-engine.js')
            const { getClientId: readClientId } = await import('../lib/auth/client-id.js')
            const clientId = readClientId()
            let deviceId = 0n
            for (const char of clientId) {
              deviceId = BigInt.asUintN(64, deviceId * 0x100000001b3n ^ BigInt(char.charCodeAt(0)))
            }

            let databaseKey = null
            try {
              const raw = await instanceContext?.secureStorage?.get?.('derived:identity_private_key')
              if (raw) {
                const padded = String(raw).replace(/-/g, '+').replace(/_/g, '/')
                const exportBytes = Uint8Array.from(
                  atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)),
                  (char) => char.charCodeAt(0)
                )
                databaseKey = instanceContext?.auth?.mlsKeystoreKey?.(exportBytes) ?? null
              }
            } catch {}

            coreEngine = await createCoreCryptoEngine({
              userId,
              deviceId,
              domain: globalThis.location?.hostname || 'atoll.chat',
              transport,
              databaseKey,
              databaseName: `atoll-mls-${userId}`
            })
            coreUserId = userId
            return coreEngine
          })()
          return coreEnginePromise
        }

        const coreFacade = {
          engineKind: 'corecrypto',
          get module() {
            return coreEngine?.module ?? null
          },
          ready: () => ensureCoreEngine().then(() => {}),
          hasGroup: (roomId) => coreEngine?.hasGroup(roomId) ?? false,
          ensureGroup: async (roomId) => (await ensureCoreEngine()).ensureGroup(roomId),
          createGroup: async (roomId) => (await ensureCoreEngine()).createGroup(roomId),
          addMember: async (roomId, keyPackage, meta) =>
            (await ensureCoreEngine()).addMember(roomId, keyPackage, meta),
          joinFromWelcome: async (roomId, welcome) =>
            (await ensureCoreEngine()).joinFromWelcome(roomId, welcome),
          encryptMessage: async (roomId, plaintext) =>
            (await ensureCoreEngine()).encryptMessage(roomId, plaintext),
          decryptMessage: async (roomId, wire) =>
            (await ensureCoreEngine()).decryptMessage(roomId, wire),
          generateKeyPackage: async (identity) => (await ensureCoreEngine()).generateKeyPackage(identity),
          exportGroupState: () => null,
          deleteGroup: (roomId) => coreEngine?.deleteGroup(roomId)
        }

        const mlsEngine = canUseCoreCrypto ? coreFacade : tsEngine

        return {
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
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              userId: opts.userId ?? getUserId() ?? 'anon',
              clientId: opts.clientId ?? (canUseCoreCrypto ? undefined : opts.clientId),
              token: opts.token ?? getToken(),
              minCount: opts.minCount,
              // Rotation metadata outlives the page: preferences are the only
              // encrypted per-user store available at this plugin level. The
              // client id keeps each device's rotation clock separate.
              meta: {
                get: (key) => instanceContext?.preferences?.get?.(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext?.preferences?.set?.(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              }
            }),
            createRoomGroup: (roomId, userId) => createEncryptedRoomGroup({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              roomId,
              userId: userId ?? getUserId() ?? 'anon'
            }),
            restoreRoomGroup: (roomId) => restoreRoomGroup({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              roomId
            }),
            persistRoomGroup: (roomId) => persistRoomGroup({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              roomId
            }),
            addMember: async (opts) => {
              const result = await addMemberByUserId({
                mls: mlsEngine,
                db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
                clientId: opts.clientId,
                token: opts.token ?? getToken(),
                ...opts
              })
              // Hand the Room Metadata Key to the new member over MLS.
              Promise.resolve(instanceContext?.chat?.shareRoomKey?.(opts.roomId)).catch(() => {})
              return result
            },
            pollWelcomes: (opts = {}) => pollAndJoinWelcomes({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              token: opts.token ?? getToken()
            }),
            processPendingRemoves: (opts = {}) => processPendingRemoves({
              ...opts,
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              selfUserId: getUserId(),
              clientId: opts.clientId,
              token: opts.token ?? getToken()
            })
          },

          /** KeyPackage lifecycle (V2-89): replenish, count and manual rotation. */
          keyPackages: {
            replenish: (opts = {}) => ensureKeyPackages({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              meta: {
                get: (key) => instanceContext?.preferences?.get?.(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext?.preferences?.set?.(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              },
              userId: getUserId() ?? 'anon',
              clientId: opts.clientId,
              token: opts.token ?? getToken()
            }),
            getCount: async (opts = {}) => {
              const token = opts.token ?? getToken()
              if (!token) return 0
              const res = await fetch('/api/v1/keypackages/count', { headers: { authorization: `Bearer ${token}` } })
              if (!res.ok) return 0
              const body = await res.json().catch(() => ({}))
              return keyPackageCountForClient(body, opts.clientId)
            },
            rotate: (opts = {}) => ensureKeyPackages({
              mls: mlsEngine,
              db: instanceContext?.storage?.open?.(getUserId() ?? '__anon__') ?? null,
              meta: {
                get: (key) => instanceContext?.preferences?.get?.(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext?.preferences?.set?.(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              },
              userId: getUserId() ?? 'anon',
              clientId: opts.clientId,
              token: opts.token ?? getToken(),
              // A manual rotation ignores the 30-day clock.
              rotateAfterMs: -1,
              now: opts.now ?? Date.now()
            })
          },

          /**
           * Two-phase commit: prepare locally, POST, then merge on 2xx.
           * On 409 the pending commit is cleared, the winner is processed, and the commit is retried.
           */
          async commitPendingProposals(roomId, proposals, processWinner = () => {}) {
            const pending = { roomId, proposals, epoch: roomEpochs.get(roomId) ?? 0 }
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
        }
      }
    }
  }
})
