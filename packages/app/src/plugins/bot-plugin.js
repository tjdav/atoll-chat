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
      const { getSessionToken } = await import('../lib/auth/token-store.js')
      return (instanceContext) => {
        const api = createBotApi()
        const capabilities = async () => {
          try { return await instanceContext?.capabilities?.get?.() ?? {} } catch { return {} }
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
        const currentUserId = () => instanceContext?.auth?.session?.()?.user_id ?? null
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
        const createSurfaceStateCache = (options = {}) => surfaceState.createSurfaceStateCache({
          repo: options.repo ?? instanceContext?.storage?.repos?.surfaceStateCache ?? instanceContext?.repos?.surfaceStateCache,
          ...options
        })
        return {
          enabled,
          capsulesEnabled,
          capabilities,
          api,
          crypto,
          surfaceState,
          token: getSessionToken,
          buildMatch: guarded('buildMatch', requireCapsules),
          buildCompose: guarded('buildCompose', requireCapsules),
          buildPreview: guarded('buildPreview', requireCapsules),
          buildCompile: guarded('buildCompile', requireCapsules),
          listCapsules: guarded('listCapsules', requireCapsules),
          getCapsule: guarded('getCapsule', requireCapsules),
          deployCapsule: guarded('deployCapsule', requireCapsules),
          patchCapsule: guarded('patchCapsule', requireCapsules),
          deleteCapsule: guarded('deleteCapsule', requireCapsules),
          listVersions: guarded('listVersions', requireCapsules),
          createVersion: guarded('createVersion', requireCapsules),
          activateVersion: guarded('activateVersion', requireCapsules),
          getManifest: guarded('getManifest', requireCapsules),
          listRoomBots: guarded('listRoomBots'),
          getGrant: guarded('getGrant'),
          grantBot: guarded('grantBot'),
          patchGrant: guarded('patchGrant'),
          revokeGrant: guarded('revokeGrant'),
          reapproveGrant: guarded('reapproveGrant'),
          sendCommand: guarded('sendCommand'),
          getCommand: guarded('getCommand'),
          listCommands: guarded('listCommands'),
          ackCommand: guarded('ackCommand'),
          getBot: guarded('getBot'),
          getBotKt: guarded('getBotKt'),
          listUserSettings: guarded('listUserSettings'),
          putUserSetting: guarded('putUserSetting'),
          putRoomSetting: guarded('putRoomSetting'),
          getBotPreferences: guarded('getBotPreferences'),
          updateBotPreferences: guarded('updateBotPreferences'),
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
          bindOperator: guarded('bindOperator'),
          unbindOperator: guarded('unbindOperator'),
          listQueue: guarded('listQueue'),
          getQueueEntry: guarded('getQueueEntry'),
          respondQueue: guarded('respondQueue'),
          createOperatorConsole: (options = {}) => operatorClient.createOperatorConsole({ api, ...options }),
          openOperatorPayload: (entry, secret) => operatorClient.openQueueEntryPayload(entry, secret),
          sealOperatorResponse: operatorClient.sealOperatorResponse,
          ensureUserEncryptionKey: async (options = {}) => {
            await requireBots()
            const userId = options.userId ?? currentUserId()
            if (!userId) throw Object.assign(new Error('user_id_required'), { code: 'user_id_required' })
            return userKeys.ensureUserEncryptionKey({
              api,
              secureStorage: instanceContext?.secureStorage,
              userId,
              rotate: Boolean(options.rotate)
            })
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
          onReconnect: (callback, abortSignal) => instanceContext?.socket?.onReconnect?.(callback, abortSignal) ?? (() => {}),
          subscribeQueueHints: (callback, abortSignal) => {
            const offs = []
            for (const eventName of ['bot.operator_queue.updated', 'bot.operator_queue.expired']) {
              const off = instanceContext?.socket?.on?.(eventName, callback, abortSignal)
              if (typeof off === 'function') offs.push(off)
            }
            return () => { for (const off of offs) off() }
          },
          subscribeInboxHints: (callback, abortSignal) => {
            const off = instanceContext?.socket?.on?.('bot.inbox.updated', callback, abortSignal)
            return typeof off === 'function' ? off : () => {}
          },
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
