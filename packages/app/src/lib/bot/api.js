import { getSessionToken } from '../auth/token-store.js'
import { sealCommandPayload, bytesToB64u } from './crypto.js'

export function createBotApi ({ fetchImpl = (...a) => fetch(...a), token = null } = {}) {
  const auth = async () => token ?? getSessionToken()
  const request = async (path, options = {}) => {
    const bearer = await auth()
    const headers = { ...(options.headers ?? {}) }
    if (bearer) headers.authorization = `Bearer ${bearer}`
    if (options.body !== undefined && !(options.body instanceof FormData)) headers['content-type'] = 'application/json'
    const res = await fetchImpl(path, {
      method: options.method ?? 'GET', headers,
      body: options.body === undefined || options.body instanceof FormData ? options.body : JSON.stringify(options.body)
    })
    if (!res.ok) {
      let code = `http_${res.status}`
      try { const b = await res.json(); code = b?.error?.code ?? b?.error ?? code } catch {}
      const err = new Error(`App API request failed (${res.status}): ${code}`)
      err.status = res.status; err.code = code; throw err
    }
    return res.status === 204 ? null : res.json()
  }
  const api = {
    request,
    getBuildCatalog: ({ capabilities = null, kind = null, locale = null } = {}) => {
      const params = new URLSearchParams()
      if (Array.isArray(capabilities) && capabilities.length > 0) params.set('capabilities', capabilities.join(','))
      else if (typeof capabilities === 'string' && capabilities) params.set('capabilities', capabilities)
      if (kind) params.set('kind', kind)
      if (locale) params.set('locale', locale)
      const query = params.toString()
      return request(`/api/v1/capsules/build/catalog${query ? `?${query}` : ''}`)
    },
    buildMatch: (intent, locale, telemetry = null) => request('/api/v1/capsules/build/match', { method: 'POST', body: { intent, ...(locale ? { locale } : {}), ...(telemetry ?? {}) } }),
    buildCompose: (payload) => request('/api/v1/capsules/build/compose', { method: 'POST', body: payload }),
    buildPreview: (payload) => request('/api/v1/capsules/build/preview', { method: 'POST', body: payload }),
    buildCompile: (payload) => request('/api/v1/capsules/build/compile', { method: 'POST', body: payload }),
    listCapsules: () => request('/api/v1/capsules'),
    getCapsule: (id) => request(`/api/v1/capsules/${encodeURIComponent(id)}`),
    deployCapsule: (p) => request('/api/v1/capsules', { method: 'POST', body: p }),
    patchCapsule: (id, p) => request(`/api/v1/capsules/${encodeURIComponent(id)}`, { method: 'PATCH', body: p }),
    deleteCapsule: (id) => request(`/api/v1/capsules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listVersions: (id) => request(`/api/v1/capsules/${encodeURIComponent(id)}/versions`),
    createVersion: (id, manifest) => request(`/api/v1/capsules/${encodeURIComponent(id)}/versions`, { method: 'POST', body: manifest }),
    activateVersion: (id, version) => request(`/api/v1/capsules/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/activate`, { method: 'POST' }),
    getManifest: (id, v) => request(`/api/v1/capsules/${encodeURIComponent(id)}/versions/${encodeURIComponent(v)}/manifest`),
    listRoomBots: (r) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots`),
    grantBot: (r, p) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots`, { method: 'POST', body: p }),
    patchGrant: (r, b, scopes) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}`, { method: 'PATCH', body: { scopes } }),
    revokeGrant: (r, b) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}`, { method: 'DELETE' }),
    reapproveGrant: (r, b, scopes) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}/reapprove`, { method: 'POST', body: scopes ? { scopes } : {} }),
    inviteBotCommand: ({ roomId, botId, action, payload, requestId, origin }) => request(`/api/v1/rooms/${encodeURIComponent(roomId)}/bot-commands`, { method: 'POST', body: { bot_id: botId, ciphertext: payload, request_id: requestId, action, origin } }),
    async sendCommand ({ roomId, botId, botCommandPubkey, action, args = {}, requestId, origin }) {
      const envelope = await sealCommandPayload({ action, args, ...(requestId ? { clientRequestId: requestId } : {}) }, botCommandPubkey)
      const ciphertext = bytesToB64u(new TextEncoder().encode(JSON.stringify(envelope)))
      return api.inviteBotCommand({ roomId, botId, action, payload: ciphertext, requestId, origin })
    },
    getCommand: (id) => request(`/api/v1/users/me/commands/${encodeURIComponent(id)}`),
    listCommands: (q = '') => request(`/api/v1/users/me/commands${q ? `?${q}` : ''}`),
    ackCommand: (id) => request(`/api/v1/users/me/commands/${encodeURIComponent(id)}/ack`, { method: 'POST' }),
    getBot: (botId) => request(`/api/v1/bots/${encodeURIComponent(botId)}`),
    uploadCapsuleAsset: (capsuleId, payload) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/assets`, { method: 'POST', body: payload }),
    getCapsuleAsset: (capsuleId, assetId) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/assets/${encodeURIComponent(assetId)}`),
    addCapsuleAssetWrap: (capsuleId, assetId, payload) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/assets/${encodeURIComponent(assetId)}/wraps`, { method: 'POST', body: payload }),
    listCapsuleAssetBindings: (capsuleId, version) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/versions/${encodeURIComponent(version)}/assets`),
    bindCapsuleAssetSlot: (capsuleId, version, slotId, payload) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/versions/${encodeURIComponent(version)}/assets/${encodeURIComponent(slotId)}`, { method: 'PUT', body: payload }),
    getBotKt: (botId) => request(`/api/v1/kt/bot/${encodeURIComponent(botId)}`),
    listUserSettings: (botId) => request(`/api/v1/users/me/bots/${encodeURIComponent(botId)}/settings`),
    putUserSetting: (b, k, p) => request(`/api/v1/users/me/bots/${encodeURIComponent(b)}/settings/${encodeURIComponent(k)}`, { method: 'PUT', body: p }),
    listRoomSettings: (r, b) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}/settings`),
    putRoomSetting: (r, b, k, p) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}/settings/${encodeURIComponent(k)}`, { method: 'PUT', body: p }),
    listBotSettings: (capsuleId) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/settings`),
    putBotSetting: (capsuleId, k, p) => request(`/api/v1/capsules/${encodeURIComponent(capsuleId)}/settings/${encodeURIComponent(k)}`, { method: 'PUT', body: p }),
    getBotPreferences: (botId) => request(`/api/v1/users/me/bots/${encodeURIComponent(botId)}/preferences`),
    updateBotPreferences: (botId, prefs) => request(`/api/v1/users/me/bots/${encodeURIComponent(botId)}/preferences`, { method: 'PUT', body: prefs }),
    listInboxThreads: () => request('/api/v1/users/me/bot-inbox'),
    listInboxMessages: (botId) => request(`/api/v1/users/me/bot-inbox/${encodeURIComponent(botId)}`),
    ackInbox: (botId, ids) => request(`/api/v1/users/me/bot-inbox/${encodeURIComponent(botId)}/ack`, { method: 'POST', body: { message_ids: ids } }),
    getGrant: (r, b) => request(`/api/v1/rooms/${encodeURIComponent(r)}/bots/${encodeURIComponent(b)}`),
    listOperatorBots: () => request('/api/v1/users/me/operator-bots'),
    listOperators: (botId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/operators`),
    bindOperator: (botId, userId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/operators`, { method: 'POST', body: { user_id: userId } }),
    unbindOperator: (botId, userId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/operators/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
    listQueue: (botId, status = 'pending') => request(`/api/v1/bots/${encodeURIComponent(botId)}/operator-queue?status=${encodeURIComponent(status)}`),
    getQueueEntry: (botId, reqId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/operator-queue/${encodeURIComponent(reqId)}`),
    respondQueue: (botId, reqId, ct, note) => request(`/api/v1/bots/${encodeURIComponent(botId)}/operator-queue/${encodeURIComponent(reqId)}/respond`, { method: 'POST', body: { response_ciphertext: ct, ...(note ? { note } : {}) } }),
    listBotTokens: (botId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/tokens`),
    revokeBotToken: (botId, tokenId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' }),
    getBotHealth: (botId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/health`),
    getBotActivity: (botId, limit) => request(`/api/v1/bots/${encodeURIComponent(botId)}/activity${limit ? `?limit=${encodeURIComponent(limit)}` : ''}`),
    resumeBot: (botId) => request(`/api/v1/bots/${encodeURIComponent(botId)}/resume`, { method: 'POST' }),
    listRoomSurfaces: (r) => request(`/api/v1/rooms/${encodeURIComponent(r)}/surfaces`),
    getPublisherKeys: (roomId, epoch) => request(`/api/v1/rooms/${encodeURIComponent(roomId)}/publisher-keys${epoch != null ? `?epoch=${encodeURIComponent(epoch)}` : ''}`),
    publishPublisherKey: (roomId, payload) => request(`/api/v1/rooms/${encodeURIComponent(roomId)}/publisher-keys`, { method: 'POST', body: payload }),
    getSurfaceState: (s) => request(`/api/v1/surfaces/${encodeURIComponent(s)}/state`),
    setUserEncryptionKey: (pubkey) => request('/api/v1/users/me/encryption-key', { method: 'PUT', body: { encryption_pubkey: pubkey } }),
    getUserEncryptionKey: () => request('/api/v1/users/me/encryption-key')
  }
  return api
}
