import { definePlugin } from 'coralite'

/**
 * Level 2, position 20 - CoreCrypto MLS + multi-client sync + preferences
 * AES-GCM + two-phase MLS commit.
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
        deriveAesGcmKey,
        encryptPreferenceValue,
        decryptPreferenceValue
      } = await import('../lib/crypto/preferences-crypto.js')
      const {
        ensureKeyPackages,
        keyPackageCountForClient,
        createEncryptedRoomGroup,
        restoreRoomGroup,
        persistRoomGroup,
        addMemberByUserId,
        processPendingAdds,
        pollAndJoinWelcomes,
        processPendingRemoves
      } = await import('../lib/crypto/mls-sync.js')

      const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes))

      const canUseCoreCrypto =
        typeof globalThis.window !== 'undefined' &&
        typeof globalThis.WebAssembly !== 'undefined'

      // Plugin-wide: exactly one CoreCrypto engine may open the keystore.
      let coreEngine = null
      let coreUserId = null
      let coreEnginePromise = null
      const roomEpochs = new Map()

      return (instanceContext) => {

        const getToken = () => getSessionToken()
        const getUserId = () => instanceContext.auth.session()?.user_id ?? null

        const getClientId = async () => {
          try {
            const { getClientId: readClientId } = await import('../lib/auth/client-id.js')
            return readClientId()
          } catch {
            return 'client-web'
          }
        }

        const transportError = async (res, fallback) => {
          const error = new Error(`${fallback} with ${res.status}`)
          error.status = res.status
          try {
            const body = await res.json()
            error.code = body?.error ?? body?.code ?? null
          } catch {
            error.code = null
          }
          return error
        }

        const transport = {
          async sendCommitBundle(bundle, meta = {}) {
            const roomId = meta.roomId
            const token = getToken()
            if (!roomId || !token) throw new Error('Cannot deliver MLS commit without a room and session')
            const headers = { authorization: `Bearer ${token}` }

            // Submit the commit first. A Welcome must never exist on the server
            // when its commit was rejected (for example a 409 epoch race), or
            // the recipient can join a group that never materialised.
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
            if (!res.ok) throw await transportError(res, 'MLS commit submit failed')

            if (!bundle?.welcome || (!meta.targetUserId && !meta.targetBotId)) return
            const welcomeBytes = bundle.welcome instanceof Uint8Array
              ? bundle.welcome
              : bundle.welcome.serialize()
            const botTarget = Boolean(meta.targetBotId)
            const welcomeBody = botTarget
              ? {
                  welcome_data: toBase64(welcomeBytes),
                  client_id: meta.targetClientId ?? `bot-${meta.targetBotId}`
                }
              : {
                  user_id: meta.targetUserId,
                  welcome_data: toBase64(welcomeBytes)
                }
            if (!botTarget && meta.targetClientId) welcomeBody.client_id = meta.targetClientId
            if (meta.pendingAddId) welcomeBody.pending_add_id = meta.pendingAddId
            const welcomeUrl = botTarget
              ? `/api/v1/rooms/${encodeURIComponent(roomId)}/bots/${encodeURIComponent(meta.targetBotId)}/welcome`
              : `/api/v1/rooms/${encodeURIComponent(roomId)}/members`
            // The commit is already accepted, so the local group must merge.
            // Retry the Welcome; if all attempts fail, the target's next
            // self-repair performs an exact-client remove/re-add.
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                const welcomeRes = await fetch(welcomeUrl, {
                  method: 'POST',
                  headers: { ...headers, 'content-type': 'application/json' },
                  body: JSON.stringify(welcomeBody)
                })
                if (welcomeRes.ok) return
                if (welcomeRes.status === 409 || welcomeRes.status === 404) return
              } catch {}
              if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1) ** 2))
            }
          }
        }

        const ensureCoreEngine = async () => {
          const userId = getUserId()
          if (!userId) throw new Error('MLS requires an authenticated session')
          if (!canUseCoreCrypto) {
            const error = new Error('CoreCrypto MLS engine is unavailable in this runtime')
            error.code = 'corecrypto_unavailable'
            throw error
          }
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
              const raw = await instanceContext.secureStorage.get('derived:identity_private_key')
              if (raw) {
                const padded = String(raw).replace(/-/g, '+').replace(/_/g, '/')
                const exportBytes = Uint8Array.from(
                  atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)),
                  (char) => char.charCodeAt(0)
                )
                databaseKey = instanceContext.auth.mlsKeystoreKey(exportBytes) ?? null
              }
            } catch {}

            try {
              coreEngine = await createCoreCryptoEngine({
                userId,
                deviceId,
                domain: globalThis.location?.hostname || 'atoll.chat',
                transport,
                databaseKey,
                databaseName: `atoll-mls-${userId}`
              })
            } catch (cause) {
              const error = new Error('CoreCrypto MLS initialization failed')
              error.code = 'corecrypto_unavailable'
              error.cause = cause
              throw error
            }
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
          hasUser: async (roomId, userId) => (await ensureCoreEngine()).hasUser(roomId, userId),
          hasClient: async (roomId, userId, clientId) =>
            (await ensureCoreEngine()).hasClient(roomId, userId, clientId),
          ensureGroup: async (roomId) => (await ensureCoreEngine()).ensureGroup(roomId),
          createGroup: async (roomId) => (await ensureCoreEngine()).createGroup(roomId),
          addMember: async (roomId, keyPackage, meta) =>
            (await ensureCoreEngine()).addMember(roomId, keyPackage, meta),
          removeMembers: async (roomId, targetUserIds) =>
            (await ensureCoreEngine()).removeMembers(roomId, targetUserIds),
          removeClient: async (roomId, userId, clientId) =>
            (await ensureCoreEngine()).removeClient(roomId, userId, clientId),
          joinFromWelcome: async (roomId, welcome) =>
            (await ensureCoreEngine()).joinFromWelcome(roomId, welcome),
          encryptMessage: async (roomId, plaintext) =>
            (await ensureCoreEngine()).encryptMessage(roomId, plaintext),
          decryptMessage: async (roomId, wire) =>
            (await ensureCoreEngine()).decryptMessage(roomId, wire),
          getEpoch: async (roomId) => (await ensureCoreEngine()).getEpoch(roomId),
          generateKeyPackage: async (identity) => (await ensureCoreEngine()).generateKeyPackage(identity),
          exportGroupState: () => null,
          deleteGroup: (roomId) => coreEngine?.deleteGroup(roomId)
        }

        const mlsEngine = coreFacade

        const shareRoomKeyAfterAdd = async (roomId) => {
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              if (await instanceContext.chat.shareRoomKey(roomId)) return true
            } catch {
              // Retry once; the room key message is what lets the joiner read history.
            }
          }
          return false
        }

        const openMlsDb = async () => {
          const userId = getUserId()
          if (!userId) return null
          const session = await instanceContext.storage.open(userId)
          return {
            get: async (_table, key) => session.meta.get(key),
            put: async (_table, key, value) => session.meta.set(key, value)
          }
        }

        return {
          ready: () => true,
          opaque: () => null,
          mls: () => mlsEngine,
          sessions: () => null,
          derivePreferenceKey: (rawKey) => deriveAesGcmKey(rawKey, 'atoll-preferences-v1'),
          encryptPreference: encryptPreferenceValue,
          decryptPreference: decryptPreferenceValue,

          mlsSync: {
            ensureKeyPackages: async (opts = {}) => ensureKeyPackages({
              mls: mlsEngine,
              db: await openMlsDb(),
              userId: opts.userId ?? getUserId() ?? 'anon',
              clientId: opts.clientId ?? await getClientId(),
              token: opts.token ?? getToken(),
              minCount: opts.minCount,
              // Rotation metadata outlives the page: preferences are the only
              // encrypted per-user store available at this plugin level. The
              // client id keeps each device's rotation clock separate.
              meta: {
                get: (key) => instanceContext.preferences.get(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext.preferences.set(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              }
            }),
            createRoomGroup: async (roomId, userId) => createEncryptedRoomGroup({
              mls: mlsEngine,
              db: await openMlsDb(),
              roomId,
              userId: userId ?? getUserId() ?? 'anon'
            }),
            restoreRoomGroup: async (roomId) => restoreRoomGroup({
              mls: mlsEngine,
              db: await openMlsDb(),
              roomId
            }),
            persistRoomGroup: async (roomId) => persistRoomGroup({
              mls: mlsEngine,
              db: await openMlsDb(),
              roomId
            }),
            addMember: async (opts) => {
              const result = await addMemberByUserId({
                mls: mlsEngine,
                db: await openMlsDb(),
                clientId: opts.clientId ?? (await getClientId()),
                token: opts.token ?? getToken(),
                ...opts
              })
              // Hand the Room Metadata Key to the new member over MLS.
              if (result.added > 0) await shareRoomKeyAfterAdd(opts.roomId)
              return result
            },
            processPendingAdds: async (opts = {}) => {
              const result = await processPendingAdds({
                ...opts,
                mls: mlsEngine,
                db: await openMlsDb(),
                selfUserId: getUserId(),
                clientId: opts.clientId ?? (await getClientId()),
                token: opts.token ?? getToken()
              })
              const sharedRoomKey = result.added > 0
                ? await shareRoomKeyAfterAdd(opts.roomId)
                : null
              return { ...result, sharedRoomKey }
            },
            pollWelcomes: async (opts = {}) => pollAndJoinWelcomes({
              mls: mlsEngine,
              db: await openMlsDb(),
              token: opts.token ?? getToken(),
              clientId: opts.clientId ?? (await getClientId())
            }),
            processPendingRemoves: async (opts = {}) => processPendingRemoves({
              ...opts,
              mls: mlsEngine,
              db: await openMlsDb(),
              selfUserId: getUserId(),
              clientId: opts.clientId,
              token: opts.token ?? getToken()
            })
          },

          /** KeyPackage lifecycle (V2-89): replenish, count and manual rotation. */
          keyPackages: {
            replenish: async (opts = {}) => ensureKeyPackages({
              mls: mlsEngine,
              db: await openMlsDb(),
              meta: {
                get: (key) => instanceContext.preferences.get(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext.preferences.set(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              },
              userId: getUserId() ?? 'anon',
              clientId: opts.clientId ?? await getClientId(),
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
            rotate: async (opts = {}) => ensureKeyPackages({
              mls: mlsEngine,
              db: await openMlsDb(),
              meta: {
                get: (key) => instanceContext.preferences.get(`crypto:${opts.clientId ?? 'anon'}:${key}`) ?? null,
                put: (key, value) => instanceContext.preferences.set(`crypto:${opts.clientId ?? 'anon'}:${key}`, value)
              },
              userId: getUserId() ?? 'anon',
              clientId: opts.clientId ?? await getClientId(),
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
