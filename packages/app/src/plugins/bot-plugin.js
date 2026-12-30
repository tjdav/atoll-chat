import { definePlugin } from 'coralite'

/** Level 3, position 32 — bot platform client core: feature gating, API wrappers and crypto helpers. */
export default definePlugin({
  name: 'bot',
  server: { context: (_pluginContext) => (_instanceContext) => ({ enabled: async () => false }) },
  client: {
    context: async () => {
      const { createBotApi } = await import('../lib/bot/api.js')
      const crypto = await import('../lib/bot/crypto.js')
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
        return {
          enabled,
          capsulesEnabled,
          capabilities,
          api,
          crypto,
          token: getSessionToken,
          buildMatch: guarded('buildMatch', requireCapsules),
          buildCompose: guarded('buildCompose', requireCapsules),
          buildPreview: guarded('buildPreview', requireCapsules),
          buildCompile: guarded('buildCompile', requireCapsules),
          listCapsules: guarded('listCapsules', requireCapsules),
          deployCapsule: guarded('deployCapsule', requireCapsules),
          createVersion: guarded('createVersion', requireCapsules),
          activateVersion: guarded('activateVersion', requireCapsules),
          getManifest: guarded('getManifest'),
          sendCommand: guarded('sendCommand'),
          getCommand: guarded('getCommand'),
          ackCommand: guarded('ackCommand'),
          getBotKt: guarded('getBotKt'),
          listUserSettings: guarded('listUserSettings'),
          putUserSetting: guarded('putUserSetting'),
          listInboxThreads: guarded('listInboxThreads'),
          listInboxMessages: guarded('listInboxMessages'),
          ackInbox: guarded('ackInbox'),
          listOperators: guarded('listOperators'),
          bindOperator: guarded('bindOperator'),
          listQueue: guarded('listQueue'),
          respondQueue: guarded('respondQueue'),
          listRoomSurfaces: guarded('listRoomSurfaces'),
          getSurfaceState: guarded('getSurfaceState'),
          setUserEncryptionKey: guarded('setUserEncryptionKey'),
          getUserEncryptionKey: guarded('getUserEncryptionKey')
        }
      }
    }
  }
})
