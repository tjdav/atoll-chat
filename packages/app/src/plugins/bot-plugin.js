import { definePlugin } from 'coralite'

/** Level 3, position 32 — bot platform client core: feature gating, API wrappers and crypto helpers. */
export default definePlugin({
  name: 'bot',
  server: { context: (_pluginContext) => (_instanceContext) => ({ enabled: async () => false }) },
  client: {
    context: async () => {
      const { createBotApi } = await import('../lib/bot/api.js')
      const crypto = await import('../lib/bot/crypto.js')
      const surfaceState = await import('../lib/bot/surface-state.js')
      const slashCommands = await import('../lib/bot/slash-commands.js')
      const flows = await import('../lib/bot/flows.js')
      const management = await import('../lib/bot/management.js')
      const operatorClient = await import('../lib/bot/operators.js')
      const userKeys = await import('../lib/bot/user-keys.js')
      const publisherKeys = await import('../lib/bot/publisher-keys.js')
      const assetCrypto = await import('../lib/bot/assets.js')
      const settingsForm = await import('../lib/bot/settings-form.js')
      const { formatBotCommandResult } = await import('../lib/bot/command-result.js')
      const { grantRequiresMls, syncGrantMls } = await import('../lib/bot/grant-mls-sync.js')
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      return (instanceContext) => {
        const api = createBotApi()
        const capabilities = async () => {
          try { return await instanceContext.capabilities.get() ?? {} } catch { return {} }
        }
        const enabled = async () => Boolean((await capabilities()).bots_enabled)
        const capsulesEnabled = async () => Boolean((await capabilities()).capsules_enabled)
        const featureOffError = (feature) => {
          const err = new Error(`${feature} is disabled on this instance`)
          err.code = `${feature}_disabled`
          return err
        }
        const requireBots = async () => {
          if (!(await enabled())) throw featureOffError('bots')
        }
        const requireCapsules = async () => {
          if (!(await capsulesEnabled())) throw featureOffError('capsules')
        }
        const guarded = (method, guard = requireBots) => async (...args) => {
          await guard()
          return api[method](...args)
        }
        const listOperators = guarded('listOperators')
        const listOperatorBots = guarded('listOperatorBots')
        const currentUserId = () => instanceContext.auth.session()?.user_id ?? null
        const resolveUserKey = async (options = {}) => {
          await requireBots()
          const userId = options.userId ?? currentUserId()
          if (!userId) throw Object.assign(new Error('user_id_required'), { code: 'user_id_required' })
          return userKeys.ensureUserEncryptionKey({
            api,
            secureStorage: instanceContext.secureStorage,
            userId,
            rotate: Boolean(options.rotate)
          })
        }
        const pendingState = { timer: null, polling: false }
        const getPendingRepos = async () => {
          const repos = await instanceContext.storage.repos()
          return { commands: repos.botCommands, results: repos.botCommandResults }
        }
        const loadPendingCommandRows = async () => {
          try {
            const { commands } = await getPendingRepos()
            const rows = await commands.all()
            return (rows ?? []).filter((row) => row?.id && ['pending', 'queued'].includes(String(row.state)))
          } catch {
            return []
          }
        }
        const updatePendingLocalMessage = async (row, content) => {
          if (!row.room_id || !content) return
          try {
            const locals = await instanceContext.chat.listLocal(row.room_id)
            const match = (locals ?? []).find((entry) => {
              const card = entry?.cardData
              if (!card || card.kind !== 'bot_command_pending') return false
              if (card.commandId === row.id) return true
              return Array.isArray(card.rows) && card.rows.some((item) => /command id/i.test(String(item?.label ?? '')) && item?.value === row.id)
            })
            if (!match) return
            await instanceContext.chat.updateLocal(row.room_id, match.id, {
              content,
              contentType: 'text',
              cardData: null
            })
          } catch {}
        }
        const finalizePendingCommand = async (row, outcome) => {
          const { commands, results } = await getPendingRepos()
          const result = outcome?.result
          const text = formatBotCommandResult(result)
          const state = String(outcome?.state ?? 'completed')
          const failed = !text && ['failed', 'expired', 'cancelled'].includes(state)
          const display = text || (failed ? instanceContext.i18n.t('bots.commandNoResult') : instanceContext.i18n.t('bots.commandFinishedNoResult'))
          if (result !== null && result !== undefined) {
            const resultType = typeof result === 'string' ? 'text' : (result?.resultType ?? result?.result_type ?? 'text')
            try {
              await results.upsert({
                command_id: row.id,
                bot_id: row.bot_id ?? '',
                payload_json: JSON.stringify(result),
                result_type: resultType,
                fetched_at: Date.now(),
                acked_at: Date.now()
              })
            } catch {}
            await updatePendingLocalMessage(row, display)
            try {
              await commands.upsert({
                ...row,
                state: failed ? 'failed' : 'done',
                result_type: resultType,
                result_ciphertext: null,
                updated_at: Date.now()
              })
            } catch {}
          } else {
            await updatePendingLocalMessage(row, display)
            try {
              await commands.upsert({ ...row, state: failed ? 'failed' : 'done', updated_at: Date.now() })
            } catch {}
          }
        }
        const schedulePendingPoll = (delay = 0) => {
          if (pendingState.timer != null) return
          pendingState.timer = globalThis.setTimeout(() => {
            pendingState.timer = null
            void pollPendingCommands()
          }, Math.max(0, delay))
          pendingState.timer?.unref?.()
        }
        const pollPendingCommands = async () => {
          if (pendingState.polling) return
          pendingState.polling = true
          try {
            const rows = await loadPendingCommandRows()
            if (rows.length === 0) return
            let userKey = null
            for (const row of rows) {
              try {
                if (!userKey) userKey = await resolveUserKey()
                const outcome = await flows.fetchBotCommandResult({
                  api,
                  commandId: row.id,
                  userSecret: userKey.secretKey ?? userKey,
                  ack: true
                })
                const terminal = outcome.result !== null || ['completed', 'failed', 'expired', 'cancelled'].includes(String(outcome.state))
                if (terminal) await finalizePendingCommand(row, outcome)
              } catch {}
            }
            const remaining = await loadPendingCommandRows()
            if (remaining.length > 0) schedulePendingPoll(2000)
          } finally {
            pendingState.polling = false
          }
        }
        const recordPendingCommand = async ({ commandId, botId = '', roomId = '', action = '', requestId = '' } = {}) => {
          if (!commandId) return
          try {
            const { commands } = await getPendingRepos()
            const now = Date.now()
            await commands.upsert({
              id: commandId,
              bot_id: botId,
              room_id: roomId,
              action,
              request_id: requestId,
              ciphertext: '',
              state: 'pending',
              result_type: null,
              result_ciphertext: null,
              created_at: now,
              updated_at: now
            })
            schedulePendingPoll(0)
          } catch {}
        }
        const resumePendingCommands = async () => {
          if (pendingState.timer != null || pendingState.polling) return
          const rows = await loadPendingCommandRows()
          if (rows.length > 0) schedulePendingPoll(0)
        }
        const currentRoomEpoch = async (roomId) => {
          const epoch = await instanceContext.crypto.mls().getEpoch(roomId)
          return Number.isFinite(Number(epoch)) ? Number(epoch) : 0
        }
        const resolveRequester = async (entry = {}) => {
          const userId = String(entry?.requester_user_id ?? entry?.requesterUserId ?? '').trim()
          if (!userId) return { userId: '', displayName: '', isSelf: false }
          const selfId = currentUserId()
          if (selfId && userId === selfId) return { userId, displayName: '', isSelf: true }
          let displayName = ''
          try {
            const names = await instanceContext.chat.listPeerNames()
            displayName = String(names?.[userId] ?? '').trim()
          } catch {}
          return { userId, displayName, isSelf: false }
        }
        const isOperatorOf = async (botId, userId = null) => {
          const current = currentUserId()
          if (userId && current && userId !== current) {
            const operators = await listOperators(botId)
            return (operators ?? []).some((op) => op?.user_id === userId || op?.userId === userId)
          }
          const payload = await listOperatorBots()
          const bots = Array.isArray(payload) ? payload : (payload?.bots ?? [])
          return bots.some((item) => (item?.bot_id ?? item?.botId) === botId)
        }
        const createSurfaceStateCache = async (options = {}) => {
          const repo = options.repo ?? (await instanceContext.storage.repos()).surfaceStateCache
          return surfaceState.createSurfaceStateCache({ ...options, repo })
        }
        const uploadCapsuleAssetForSlot = async ({
          capsuleId,
          scopeKind = 'room',
          scopeKey = '',
          scopeRoomId = '',
          fileBytes,
          mimeType = 'application/octet-stream'
        } = {}) => {
          await requireCapsules()
          if (!capsuleId) throw Object.assign(new Error('capsule_id_required'), { code: 'capsule_id_required' })
          if (!fileBytes || typeof fileBytes.length !== 'number' || fileBytes.length === 0) {
            throw Object.assign(new Error('asset_file_required'), { code: 'asset_file_required' })
          }
          if (!['room', 'session', 'user'].includes(scopeKind)) {
            throw Object.assign(new Error('invalid_asset_scope'), { code: 'invalid_asset_scope' })
          }
          const encrypted = await assetCrypto.encryptCapsuleAssetBytes(fileBytes)
          const keyWraps = []
          let resolvedScopeKey = String(scopeKey ?? '')
          if (scopeKind === 'user') {
            const userIdValue = resolvedScopeKey || currentUserId()
            if (!userIdValue) throw Object.assign(new Error('user_id_required'), { code: 'user_id_required' })
            const userKey = await userKeys.ensureUserEncryptionKey({
              api,
              secureStorage: instanceContext.secureStorage,
              userId: userIdValue
            })
            keyWraps.push({
              recipient_kind: 'user',
              recipient_id: userIdValue,
              wrapped_key: await assetCrypto.wrapAssetContentKey(encrypted.contentKey, userKey.publicKey)
            })
            resolvedScopeKey = userIdValue
          } else {
            if (!resolvedScopeKey) {
              throw Object.assign(new Error('asset_scope_key_required'), { code: 'asset_scope_key_required' })
            }
            let roomId = scopeKind === 'session' ? String(scopeRoomId ?? '').trim() : resolvedScopeKey
            if (scopeKind === 'session' && !roomId) {
              const sessions = await instanceContext.session.list()
              const match = (Array.isArray(sessions) ? sessions : []).find((entry) =>
                String(entry?.id ?? entry?.sessionId ?? '') === resolvedScopeKey
              )
              roomId = String(match?.roomId ?? match?.room_id ?? '').trim()
            }
            if (!roomId) {
              throw Object.assign(new Error('session_room_unavailable'), { code: 'session_room_unavailable' })
            }
            const epoch = await currentRoomEpoch(roomId)
            const pair = instanceContext.chat.roomPublisherKey
              ? await instanceContext.chat.roomPublisherKey(roomId, epoch)
              : null
            if (!pair) throw Object.assign(new Error('room_key_unavailable'), { code: 'room_key_unavailable' })
            keyWraps.push({
              recipient_kind: 'room-epoch',
              recipient_id: roomId,
              epoch,
              wrapped_key: await assetCrypto.wrapAssetContentKey(encrypted.contentKey, pair.publicKey)
            })
          }
          return api.uploadCapsuleAsset(capsuleId, {
            scope_kind: scopeKind,
            scope_key: resolvedScopeKey,
            mime_type: mimeType,
            size_bytes: fileBytes.length,
            ciphertext: encrypted.ciphertext,
            key_wraps: keyWraps
          })
        }

        const roomSettingSecretFor = async (roomId) => {
          if (!roomId) throw Object.assign(new Error('room_id_required'), { code: 'room_id_required' })
          const chat = instanceContext.chat
          const pair = await chat.roomPublisherKey(roomId, 0, { noPublish: true })
          if (!pair?.secretKey) {
            throw Object.assign(new Error('room_key_unavailable'), { code: 'room_key_unavailable' })
          }
          return pair.secretKey
        }
        const hydrateSettingFields = async ({ settings = [], userSecret = null, roomId = null } = {}) => {
          await requireBots()
          return settingsForm.hydrateSettingFields({
            settings,
            userSecret,
            openClientValue: async (value, entry) => {
              if ((entry?.scope ?? entry?.scopeKind) === 'room') {
                const resolvedRoomId = roomId ?? entry?.scopeId ?? entry?.scope_id ?? null
                return settingsForm.openRoomSettingValue(value, await roomSettingSecretFor(resolvedRoomId))
              }
              return crypto.openClientSetting(value, userSecret)
            }
          })
        }
        const prepareSettingFieldWrite = async ({
          field,
          rawValue,
          botCommandPubkey,
          clientPublicKey = null,
          roomId = null
        } = {}) => {
          await requireBots()
          const encryptClientValue = field?.scope === 'room' && roomId
            ? async (value) => settingsForm.sealRoomSettingValue(value, await roomSettingSecretFor(roomId))
            : null
          return settingsForm.prepareSettingFieldWrite({
            field,
            rawValue,
            botCommandPubkey,
            clientPublicKey,
            encryptClientValue
          })
        }

        const publishedPublisherKeys = new Map()
        const publisherKeyInflight = new Map()
        const publishPublisherKeyForRoom = async (roomId, requestedEpoch = null) => {
          await requireBots()
          if (!roomId) throw Object.assign(new Error('room_id_required'), { code: 'room_id_required' })
          const chat = instanceContext.chat
          const epoch = Number.isInteger(requestedEpoch) ? requestedEpoch : await currentRoomEpoch(roomId)
          const pair = await chat.roomPublisherKey(roomId, epoch, { noPublish: true })
          if (!pair) throw Object.assign(new Error('room_key_unavailable'), { code: 'room_key_unavailable' })
          let signature = null
          try {
            const raw = await instanceContext.secureStorage.get('derived:identity_private_key')
            if (raw) {
              const bytes = typeof raw === 'string' ? crypto.b64uToBytes(raw) : raw
              const identitySecret = await instanceContext.auth.deriveIdentityKey(bytes)
              signature = publisherKeys.signPublisherKey(identitySecret, { roomId, epoch, publicKey: pair.publicKey })
            }
          } catch {}
          const view = await api.publishPublisherKey(roomId, {
            epoch,
            public_key: pair.publicKey,
            ...(signature ? { signature } : {})
          })
          const result = { ...pair, epoch, signature, view }
          publishedPublisherKeys.set(`${roomId}:${result.epoch}`, result)
          return result
        }
        const ensureRoomPublisherKey = async (roomId, requestedEpoch = null) => {
          await requireBots()
          if (!roomId) throw Object.assign(new Error('room_id_required'), { code: 'room_id_required' })
          const epoch = Number.isInteger(requestedEpoch) ? requestedEpoch : await currentRoomEpoch(roomId)
          const key = `${roomId}:${epoch}`
          if (publishedPublisherKeys.has(key)) return publishedPublisherKeys.get(key)
          if (publisherKeyInflight.has(key)) return publisherKeyInflight.get(key)
          const pending = publishPublisherKeyForRoom(roomId, epoch)
            .finally(() => publisherKeyInflight.delete(key))
          publisherKeyInflight.set(key, pending)
          return pending
        }

        const BOT_PREFERENCE_TTL_MS = 30_000
        const botPreferenceCache = new Map()
        const botPreferenceInflight = new Map()
        const normalizeBotPreferences = (raw) => ({
          allowDirectMessages: Boolean(raw?.allowDirectMessages ?? raw?.allow_direct_messages),
          blocked: Boolean(raw?.blocked),
          muted: Boolean(raw?.muted)
        })
        const rememberBotPreferences = (botId, raw) => {
          if (!botId) return null
          const entry = { ...normalizeBotPreferences(raw), loadedAt: Date.now() }
          botPreferenceCache.set(botId, entry)
          return entry
        }
        const botPreferences = async (botId, { force = false } = {}) => {
          if (!botId) return null
          const cached = botPreferenceCache.get(botId)
          if (!force && cached && Date.now() - cached.loadedAt < BOT_PREFERENCE_TTL_MS) return cached
          if (!force && botPreferenceInflight.has(botId)) return botPreferenceInflight.get(botId)
          await requireBots()
          const pending = Promise.resolve(api.getBotPreferences(botId))
            .then((raw) => rememberBotPreferences(botId, raw))
            .finally(() => botPreferenceInflight.delete(botId))
          botPreferenceInflight.set(botId, pending)
          return pending
        }

        const notifiedInboxMessageIds = new Set()
        const botNotificationMetaCache = new Map()
        const BOT_NOTIFICATION_META_TTL_MS = 60_000
        const botMetaForNotification = async (botId) => {
          if (!botId) return null
          const cached = botNotificationMetaCache.get(botId)
          if (cached && Date.now() - cached.loadedAt < BOT_NOTIFICATION_META_TTL_MS) return cached.meta
          let meta = null
          try {
            meta = await api.getBot(botId)
          } catch {}
          botNotificationMetaCache.set(botId, { meta: meta ?? null, loadedAt: Date.now() })
          return meta ?? null
        }
        const notifyInboxUpdate = async (payload = {}) => {
          const botId = payload?.botId ?? payload?.bot_id
          const messageId = payload?.messageId ?? payload?.message_id
          if (!botId || !messageId) return
          if (notifiedInboxMessageIds.has(messageId)) return
          notifiedInboxMessageIds.add(messageId)
          if (notifiedInboxMessageIds.size > 200) {
            notifiedInboxMessageIds.delete(notifiedInboxMessageIds.values().next().value)
          }
          const prefs = await botPreferences(botId).catch(() => null)
          if (!prefs || prefs.blocked || prefs.muted) return
          const route = instanceContext.router.getRoute()
          if (route?.rail === 'core.bots' && route?.detail === 'bot-detail' && route?.id === `inbox:${botId}`) return
          const meta = await botMetaForNotification(botId)
          const translate = (key, params) => instanceContext.i18n.t(key, params) ?? key
          const kind = String(payload?.kind ?? '')
          const bodyKey = kind === 'command_result'
            ? 'bots.inboxNotificationCommandResult'
            : kind === 'direct_message'
              ? 'bots.inboxNotificationDirectMessage'
              : 'bots.inboxNotificationLocalMessage'
          const title = String(meta?.displayName ?? meta?.display_name ?? '').trim() ||
            String(meta?.handle ?? '').trim() ||
            translate('bots.inboxNotificationTitle')
          instanceContext.notificationRouter.route({
            id: `bot-inbox:${messageId}`,
            senderUserId: botId,
            category: 'message',
            title,
            body: translate(bodyKey),
            route: { rail: 'core.bots', list: 'bots', detail: 'bot-detail', id: `inbox:${botId}` }
          }, {
            appState: instanceContext.lifecycle.isForeground() === false ? 'background' : 'foreground',
            backgroundedForMs: instanceContext.lifecycle.backgroundedFor() ?? 0,
            activeRoomId: null,
            mutedRooms: [],
            blockedSenders: [],
            ownUserId: currentUserId()
          })
        }

        const syncEventListeners = new Set()
        const capsuleChangeListeners = new Set()
        const roomBotsChangeListeners = new Set()
        const surfaceUpdateListeners = new Set()
        const settingUpdateListeners = new Set()
        const inboxHintListeners = new Set()
        const commandUpdateListeners = new Set()
        const queueHintListeners = new Set()
        const addListener = (set, callback, signal) => {
          if (typeof callback !== 'function') return () => {}
          set.add(callback)
          const unsub = () => set.delete(callback)
          signal?.addEventListener?.('abort', unsub, { once: true })
          return unsub
        }
        const notifyListeners = async (set, value) => {
          for (const callback of [...set]) {
            try {
              const result = callback(value)
              if (result && typeof result.then === 'function') await result
            } catch {}
          }
        }
        const mutate = (method, guard, sets = []) => async (...args) => {
          const result = await guarded(method, guard)(...args)
          for (const set of sets) await notifyListeners(set, result)
          return result
        }
        const grantMlsEntries = new Map()
        const grantMlsKey = (roomId, botId) => `${roomId}:${botId}`
        const stopGrantMlsEntry = (entry) => {
          if (entry?.timer) clearTimeout(entry.timer)
          if (entry) entry.timer = null
        }
        const startGrantMlsSync = (roomId, botId, { force = false } = {}) => {
          if (!roomId || !botId) return Promise.resolve({ status: 'pending' })
          const key = grantMlsKey(roomId, botId)
          let entry = grantMlsEntries.get(key)
          if (!entry) {
            entry = { status: 'pending', attempts: 0, timer: null, running: false }
            grantMlsEntries.set(key, entry)
          }
          if (entry.status === 'synced' && !force) return Promise.resolve({ status: 'synced' })
          if (force) {
            entry.status = 'pending'
            entry.attempts = 0
          }
          if (entry.running) return entry.current ?? Promise.resolve({ status: entry.status })
          stopGrantMlsEntry(entry)
          const run = async () => {
            if (entry.running) return { status: entry.status }
            entry.running = true
            let outcome = { status: 'pending' }
            try {
              outcome = await syncGrantMls({
                mlsSync: instanceContext.crypto.mlsSync,
                shareRoomKey: (rid) => instanceContext.chat.shareRoomKey(rid),
                getGrant: (rid, bid) => api.getGrant(rid, bid),
                roomId,
                botId
              })
            } catch {}
            entry.running = false
            if (outcome?.status === 'synced') {
              entry.status = 'synced'
              entry.attempts = 0
              stopGrantMlsEntry(entry)
              return { status: 'synced' }
            }
            entry.status = 'pending'
            entry.attempts += 1
            if (entry.attempts < 60 && !entry.timer) {
              entry.timer = globalThis.setTimeout(() => {
                entry.timer = null
                if (grantMlsEntries.get(key) === entry) void run()
              }, 2000)
              entry.timer?.unref?.()
            }
            return { status: 'pending' }
          }
          const promise = run()
          entry.current = promise
          return promise
        }
        const grantMlsStatus = (roomId, botId) => (
          grantMlsEntries.get(grantMlsKey(roomId, botId))?.status ?? 'idle'
        )
        const markGrantMlsChanged = (result) => {
          const roomId = result?.room_id ?? result?.roomId
          const botId = result?.bot_id ?? result?.botId
          if (!roomId || !botId) return
          if (grantRequiresMls(result?.scopes ?? [])) {
            void startGrantMlsSync(roomId, botId, { force: true })
          } else {
            const key = grantMlsKey(roomId, botId)
            const entry = grantMlsEntries.get(key)
            stopGrantMlsEntry(entry)
            grantMlsEntries.delete(key)
          }
        }
        const dispatchBotUpdate = async (update) => {
          if (!update || typeof update !== 'object') return
          const type = String(update.event_type ?? update.eventType ?? '')
          const payload = update.payload && typeof update.payload === 'object' ? update.payload : {}
          const event = { ...update, type, payload }
          await notifyListeners(syncEventListeners, event)
          if (type === 'bot.surface.updated') {
            await notifyListeners(surfaceUpdateListeners, payload)
          } else if (type === 'bot.setting.updated') {
            await notifyListeners(settingUpdateListeners, payload)
          } else if (type === 'bot.inbox.updated') {
            await notifyListeners(inboxHintListeners, payload)
            void notifyInboxUpdate(payload).catch(() => {})
          } else if (type === 'bot.command_created' || type === 'bot.command_result') {
            await notifyListeners(commandUpdateListeners, { type, payload })
            if (type === 'bot.command_result') schedulePendingPoll(0)
          } else if (type.startsWith('bot.operator_queue.')) {
            await notifyListeners(queueHintListeners, payload)
          }
        }
        instanceContext.sync.onBotUpdate((update) => dispatchBotUpdate(update))
        const dispatchSocketBotEvent = (eventName, envelope) => {
          const type = String(envelope?.event_type ?? envelope?.eventType ?? eventName)
          const payload = envelope?.payload && typeof envelope.payload === 'object'
            ? envelope.payload
            : envelope
          void dispatchBotUpdate({ ...(envelope ?? {}), event_type: type, payload }).catch(() => {})
        }
        for (const eventName of [
          'bot.inbox.updated',
          'bot.surface.updated',
          'bot.setting.updated',
          'bot.command_created',
          'bot.command_result',
          'bot.operator_queue.updated',
          'bot.operator_queue.expired'
        ]) {
          instanceContext.socket.on(eventName, (envelope) => dispatchSocketBotEvent(eventName, envelope))
        }
        const resumePending = () => { void resumePendingCommands() }
        instanceContext.lifecycle.onForeground(resumePending)
        instanceContext.socket.onReconnect(resumePending)
        instanceContext.auth.onSessionChange(resumePending)
        void resumePendingCommands()

        return {
          enabled,
          capsulesEnabled,
          capabilities,
          api,
          crypto,
          surfaceState,
          token: getSessionToken,
          getBuildCatalog: guarded('getBuildCatalog', requireCapsules),
          buildMatch: guarded('buildMatch', requireCapsules),
          buildCompose: guarded('buildCompose', requireCapsules),
          buildPreview: guarded('buildPreview', requireCapsules),
          buildCompile: guarded('buildCompile', requireCapsules),
          listCapsules: guarded('listCapsules', requireCapsules),
          getCapsule: guarded('getCapsule', requireCapsules),
          deployCapsule: mutate('deployCapsule', requireCapsules, [capsuleChangeListeners]),
          patchCapsule: mutate('patchCapsule', requireCapsules, [capsuleChangeListeners]),
          deleteCapsule: mutate('deleteCapsule', requireCapsules, [capsuleChangeListeners, roomBotsChangeListeners]),
          listVersions: guarded('listVersions', requireCapsules),
          createVersion: mutate('createVersion', requireCapsules, [capsuleChangeListeners]),
          activateVersion: mutate('activateVersion', requireCapsules, [capsuleChangeListeners, roomBotsChangeListeners]),
          getManifest: guarded('getManifest', requireCapsules),
          listRoomBots: guarded('listRoomBots'),
          getGrant: guarded('getGrant'),
          grantBot: async (...args) => {
            const result = await mutate('grantBot', requireBots, [roomBotsChangeListeners])(...args)
            markGrantMlsChanged(result)
            return result
          },
          patchGrant: async (...args) => {
            const result = await mutate('patchGrant', requireBots, [roomBotsChangeListeners])(...args)
            markGrantMlsChanged(result)
            return result
          },
          revokeGrant: async (...args) => {
            const result = await mutate('revokeGrant', requireBots, [roomBotsChangeListeners])(...args)
            const [roomId, botId] = args
            const key = grantMlsKey(roomId, botId)
            const entry = grantMlsEntries.get(key)
            stopGrantMlsEntry(entry)
            grantMlsEntries.delete(key)
            return result
          },
          reapproveGrant: async (...args) => {
            const result = await mutate('reapproveGrant', requireBots, [roomBotsChangeListeners])(...args)
            markGrantMlsChanged(result)
            return result
          },
          syncRoomBotMls: (roomId, botId) => startGrantMlsSync(roomId, botId),
          grantMlsSyncStatus: (roomId, botId) => grantMlsStatus(roomId, botId),
          sendCommand: guarded('sendCommand'),
          getCommand: guarded('getCommand'),
          listCommands: guarded('listCommands'),
          ackCommand: guarded('ackCommand'),
          getBot: guarded('getBot'),
          getBotKt: guarded('getBotKt'),
          listUserSettings: guarded('listUserSettings'),
          putUserSetting: guarded('putUserSetting'),
          listRoomSettings: guarded('listRoomSettings'),
          putRoomSetting: guarded('putRoomSetting'),
          listBotSettings: guarded('listBotSettings'),
          putBotSetting: guarded('putBotSetting'),
          hydrateSettingFields,
          prepareSettingFieldWrite,
          getBotPreferences: async (botId) => {
            await requireBots()
            const raw = await api.getBotPreferences(botId)
            rememberBotPreferences(botId, raw)
            return raw
          },
          getPublisherKeys: guarded('getPublisherKeys'),
          publishPublisherKey: guarded('publishPublisherKey'),
          updateBotPreferences: async (botId, prefs) => {
            await requireBots()
            const saved = await api.updateBotPreferences(botId, prefs)
            rememberBotPreferences(botId, saved ?? prefs)
            return saved
          },
          botPreferences,
          isBotBlocked: async (botId) => Boolean((await botPreferences(botId).catch(() => null))?.blocked),
          isBotMuted: async (botId) => Boolean((await botPreferences(botId).catch(() => null))?.muted),
          listInboxThreads: guarded('listInboxThreads'),
          listInboxMessages: guarded('listInboxMessages'),
          ackInbox: guarded('ackInbox'),
          fetchBotCommandResult: (options) => flows.fetchBotCommandResult({ api, ...options }),
          waitForBotCommandResult: (options) => flows.waitForBotCommandResult({ api, ...options }),
          loadDecryptedInbox: (options) => flows.loadDecryptedInbox({ api, ...options }),
          acknowledgeDecryptedInbox: (options) => flows.acknowledgeDecryptedInbox({ api, ...options }),
          normalizeInboxThreads: flows.normalizeInboxThreads,
          listOperators,
          listOperatorBots,
          isOperatorOf,
          resolveRequester,
          bindOperator: guarded('bindOperator'),
          unbindOperator: guarded('unbindOperator'),
          listQueue: guarded('listQueue'),
          getQueueEntry: guarded('getQueueEntry'),
          respondQueue: guarded('respondQueue'),
          createOperatorConsole: (options = {}) => operatorClient.createOperatorConsole({ api, ...options }),
          openOperatorPayload: (entry, secret) => operatorClient.openQueueEntryPayload(entry, secret),
          sealOperatorResponse: operatorClient.sealOperatorResponse,
          ensureUserEncryptionKey: (options = {}) => resolveUserKey(options),
          recordPendingCommand,
          resumePendingCommands,
          listPendingCommands: loadPendingCommandRows,
          publishRoomPublisherKey: (roomId, requestedEpoch = null) =>
            publishPublisherKeyForRoom(roomId, requestedEpoch),
          ensureRoomPublisherKey,
          decryptCapsuleAsset: async ({ asset, capsuleId = null, roomId = null, userSecret = null } = {}) => {
            await requireCapsules()
            if (!asset || typeof asset !== 'object') {
              throw Object.assign(new Error('asset_required'), { code: 'asset_required' })
            }
            const wraps = Array.isArray(asset.keyWraps)
              ? asset.keyWraps
              : (Array.isArray(asset.key_wraps) ? asset.key_wraps : [])
            const needsUserKey = wraps.some((wrap) => (wrap?.recipientKind ?? wrap?.recipient_kind) === 'user')
            let resolvedUserSecret = userSecret
            if (!resolvedUserSecret && needsUserKey) {
              const userIdValue = currentUserId()
              if (userIdValue) {
                const key = await userKeys.ensureUserEncryptionKey({
                  api,
                  secureStorage: instanceContext.secureStorage,
                  userId: userIdValue
                })
                resolvedUserSecret = key.secretKey
              }
            }
            const resolvedKey = await assetCrypto.resolveCapsuleAssetKey({
              asset,
              roomId,
              userId: currentUserId(),
              userSecret: resolvedUserSecret,
              roomSecretForEpoch: async (epoch) => {
                if (!roomId) return null
                const pair = instanceContext.chat.roomPublisherKey
                  ? await instanceContext.chat.roomPublisherKey(roomId, epoch)
                  : null
                return pair?.secretKey ?? null
              }
            })
            const bytes = await assetCrypto.decryptCapsuleAssetBytes(asset.ciphertext, resolvedKey.contentKey)
            if (resolvedKey.kind === 'room-epoch' && capsuleId && roomId && asset.id) {
              try {
                const currentEpoch = await currentRoomEpoch(roomId)
                const alreadyWrapped = wraps.some((wrap) =>
                  (wrap?.recipientKind ?? wrap?.recipient_kind) === 'room-epoch' &&
                  (wrap?.recipientId ?? wrap?.recipient_id) === roomId &&
                  Number(wrap?.epoch ?? 0) === currentEpoch
                )
                if (!alreadyWrapped) {
                  const currentPair = instanceContext.chat.roomPublisherKey
                    ? await instanceContext.chat.roomPublisherKey(roomId, currentEpoch)
                    : null
                  if (currentPair) {
                    const wrappedKey = await assetCrypto.wrapAssetContentKey(resolvedKey.contentKey, currentPair.publicKey)
                    await api.addCapsuleAssetWrap(capsuleId, asset.id, {
                      recipient_kind: 'room-epoch',
                      recipient_id: roomId,
                      epoch: currentEpoch,
                      wrapped_key: wrappedKey
                    })
                  }
                }
              } catch {}
            }
            return {
              bytes,
              mimeType: asset.mimeType ?? asset.mime_type ?? null
            }
          },
          decryptSurfaceState: async ({ roomId, snapshot, epoch = null, userSecret = null } = {}) => {
            await requireBots()
            if (!roomId) throw Object.assign(new Error('room_id_required'), { code: 'room_id_required' })
            const resolvedEpoch = Number.isInteger(epoch) ? epoch : await currentRoomEpoch(roomId)
            const pair = instanceContext.chat.roomPublisherKey
              ? await instanceContext.chat.roomPublisherKey(roomId, resolvedEpoch)
              : null
            let secret = userSecret
            if (!secret) {
              const userId = currentUserId()
              if (!userId) throw Object.assign(new Error('user_id_required'), { code: 'user_id_required' })
              const key = await userKeys.ensureUserEncryptionKey({
                api,
                secureStorage: instanceContext.secureStorage,
                userId
              })
              secret = key.secretKey
            }
            const decrypted = await publisherKeys.decryptSurfaceSnapshot({
              snapshot,
              sharedSecret: pair?.secretKey ?? null,
              userSecret: secret
            })
            return { ...decrypted, epoch: resolvedEpoch }
          },
          respondOperatorQueue: async ({ botId, requestId, response, note = null }) => {
            await requireBots()
            const meta = await api.getBot(botId)
            const pubkey = meta?.keyBundle?.botCommandPubkey ?? meta?.key_bundle?.bot_command_pubkey ?? null
            if (!pubkey) throw Object.assign(new Error('bot command key unavailable'), { code: 'bot_command_key_unavailable' })
            const ciphertext = await operatorClient.sealOperatorResponse(response, pubkey)
            const entry = await api.respondQueue(botId, requestId, ciphertext, note)
            return { entry, ciphertext }
          },
          onReconnect: (callback, abortSignal) => instanceContext.socket.onReconnect(callback, abortSignal) ?? (() => {}),
          onCapsulesChanged: (callback, abortSignal) => addListener(capsuleChangeListeners, callback, abortSignal),
          onRoomBotsChanged: (callback, abortSignal) => addListener(roomBotsChangeListeners, callback, abortSignal),
          onBotSyncEvent: (callback, abortSignal) => addListener(syncEventListeners, callback, abortSignal),
          onSurfaceUpdated: (callback, abortSignal) => addListener(surfaceUpdateListeners, callback, abortSignal),
          onSettingUpdated: (callback, abortSignal) => addListener(settingUpdateListeners, callback, abortSignal),
          onInboxUpdated: (callback, abortSignal) => addListener(inboxHintListeners, callback, abortSignal),
          onCommandUpdated: (callback, abortSignal) => addListener(commandUpdateListeners, callback, abortSignal),
          subscribeQueueHints: (callback, abortSignal) => {
            const offs = []
            for (const eventName of ['bot.operator_queue.updated', 'bot.operator_queue.expired']) {
              const off = instanceContext.socket.on(eventName, callback, abortSignal)
              if (typeof off === 'function') offs.push(off)
            }
            offs.push(addListener(queueHintListeners, callback, abortSignal))
            return () => { for (const off of offs) off() }
          },
          subscribeInboxHints: (callback, abortSignal) => addListener(inboxHintListeners, callback, abortSignal),
          listBotTokens: guarded('listBotTokens'),
          revokeBotToken: guarded('revokeBotToken'),
          getBotHealth: guarded('getBotHealth'),
          getBotActivity: guarded('getBotActivity'),
          resumeBot: guarded('resumeBot'),
          listRoomSurfaces: guarded('listRoomSurfaces'),
          getSurfaceState: guarded('getSurfaceState'),
          uploadCapsuleAsset: guarded('uploadCapsuleAsset', requireCapsules),
          getCapsuleAsset: guarded('getCapsuleAsset', requireCapsules),
          addCapsuleAssetWrap: guarded('addCapsuleAssetWrap', requireCapsules),
          listCapsuleAssetBindings: guarded('listCapsuleAssetBindings', requireCapsules),
          bindCapsuleAssetSlot: guarded('bindCapsuleAssetSlot', requireCapsules),
          uploadCapsuleAssetForSlot,
          assets: assetCrypto,
          encryptCapsuleAssetBytes: assetCrypto.encryptCapsuleAssetBytes,
          decryptCapsuleAssetBytes: assetCrypto.decryptCapsuleAssetBytes,
          wrapAssetContentKey: assetCrypto.wrapAssetContentKey,
          unwrapAssetContentKey: assetCrypto.unwrapAssetContentKey,
          createSurfaceStateCache,
          mergeSurfaceSnapshot: surfaceState.mergeSurfaceSnapshot,
          isNewerSurfaceSequence: surfaceState.isNewerSurfaceSequence,
          slashCommands,
          management,
          operatorClient,
          setUserEncryptionKey: guarded('setUserEncryptionKey'),
          getUserEncryptionKey: guarded('getUserEncryptionKey')
        }
      }
    }
  }
})
