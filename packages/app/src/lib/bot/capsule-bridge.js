/**
 * Capsule action validation/command bridge and `atoll://` asset resolution.
 */
import { b64uToBytes } from './crypto.js'

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/
const SURFACE_RE = /^[a-z][a-z0-9-]{0,63}$/
const ACTION_RE = /^[a-z][a-z0-9_-]{0,63}$/

function validateValue (key, value, schema, required, errors) {
  if (value === undefined || value === null) {
    if (required) errors.push(`args.${key} is required`)
    return
  }
  if (!schema || typeof schema !== 'object') return
  const rawType = Array.isArray(schema.type) ? schema.type : (schema.type ? [schema.type] : [])
  const types = rawType.length > 0 ? rawType : null
  const typeOk = (type) => {
    if (type === 'string') return typeof value === 'string'
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
    if (type === 'integer') return Number.isInteger(value)
    if (type === 'boolean') return typeof value === 'boolean'
    if (type === 'array') return Array.isArray(value)
    if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
    if (type === 'null') return value === null
    return true
  }
  if (types && !types.some(typeOk)) {
    errors.push(`args.${key} expected ${types.join('|')}`)
    return
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`args.${key} is not an allowed value`)
  }
  if (typeof value === 'string' && typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
    errors.push(`args.${key} exceeds maxLength`)
  }
}

export function validateCapsuleEvent (manifest, event) {
  const errors = []
  if (!manifest || typeof manifest !== 'object') return { valid: false, errors: ['manifest required'] }
  if (!event || typeof event !== 'object') return { valid: false, errors: ['event required'] }
  if (event.schemaVersion !== '1.0') errors.push('schemaVersion must be 1.0')
  if (event.capsuleId !== manifest.capsuleId) errors.push('capsuleId mismatch')
  const manifestVersion = manifest.version ?? manifest.capsuleVersion
  if (manifestVersion && event.capsuleVersion !== manifestVersion) errors.push('capsuleVersion mismatch')
  if (!VERSION_RE.test(String(event.capsuleVersion ?? ''))) errors.push('invalid capsuleVersion')
  if (event.surfaceId !== undefined && !SURFACE_RE.test(String(event.surfaceId))) errors.push('invalid surfaceId')
  if (!ACTION_RE.test(String(event.action ?? ''))) errors.push('invalid action')
  const actions = Array.isArray(manifest.actions) ? manifest.actions : []
  const declaration = actions.find((a) => a?.name === event.action)
  if (!declaration) errors.push(`action not declared: ${event.action}`)
  if (event.args !== undefined && (event.args === null || typeof event.args !== 'object' || Array.isArray(event.args))) {
    errors.push('args must be an object')
  }
  if (declaration?.argsSchema && event.args && typeof event.args === 'object') {
    const schema = declaration.argsSchema
    const required = new Set(Array.isArray(schema.required) ? schema.required : [])
    const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {}
    for (const [key, prop] of Object.entries(properties)) {
      validateValue(key, event.args[key], prop, required.has(key), errors)
    }
    for (const key of required) {
      if (!(key in (event.args ?? {}))) errors.push(`args.${key} is required`)
    }
  }
  if (event.eventId !== undefined && String(event.eventId).length > 128) errors.push('eventId too long')
  return { valid: errors.length === 0, errors }
}

export function buildCapsuleEvent ({ manifest, capsuleId, capsuleVersion, action, args = {}, surfaceId, entryPoint, eventId } = {}) {
  return {
    schemaVersion: '1.0',
    capsuleId: capsuleId ?? manifest?.capsuleId,
    capsuleVersion: capsuleVersion ?? manifest?.version ?? manifest?.capsuleVersion,
    ...(surfaceId ? { surfaceId } : {}),
    ...(entryPoint ? { entryPoint } : {}),
    action,
    args,
    ...(eventId ? { eventId } : {})
  }
}

export function createCapsuleActionBridge ({
  api,
  manifest,
  botId,
  roomId,
  capsuleId,
  capsuleVersion,
  getBot,
  waitForResult,
  onPending,
  onResult,
  onError
} = {}) {
  const loadBot = async () => {
    if (typeof getBot === 'function') return getBot(botId)
    if (api?.getBot) return api.getBot(botId)
    return null
  }
  const emit = async (actionOrEvent, detail = {}) => {
    const event = typeof actionOrEvent === 'string'
      ? buildCapsuleEvent({
          manifest,
          capsuleId,
          capsuleVersion,
          action: actionOrEvent,
          args: detail?.args ?? (detail && typeof detail === 'object' ? detail : {}),
          surfaceId: detail?.surfaceId,
          entryPoint: detail?.entryPoint,
          eventId: detail?.eventId ?? globalThis.crypto?.randomUUID?.()
        })
      : actionOrEvent
    const validation = validateCapsuleEvent(manifest, event)
    if (!validation.valid) {
      const failure = { ok: false, errors: validation.errors, event }
      onError?.(failure)
      return failure
    }
    try {
      const meta = await loadBot()
      const pubkey = meta?.keyBundle?.botCommandPubkey
      if (!pubkey) throw new Error('bot command key unavailable')
      const sent = await api.sendCommand({
        roomId,
        botId: botId ?? meta.botId,
        botCommandPubkey: pubkey,
        action: event.action,
        args: event.args ?? {},
        requestId: event.eventId,
        origin: {
          capsule_id: event.capsuleId,
          capsule_version: event.capsuleVersion,
          surface_id: event.surfaceId,
          action: event.action
        }
      })
      const pending = {
        ok: true,
        commandId: sent?.command_id ?? sent?.commandId ?? null,
        event,
        command: sent
      }
      onPending?.(pending)
      if (typeof waitForResult === 'function') {
        const resolved = await waitForResult(pending.commandId, event)
        onResult?.({ ...resolved, event })
      }
      return pending
    } catch (err) {
      const failure = { ok: false, error: err?.message ?? String(err), event }
      onError?.(failure)
      return failure
    }
  }
  return { emit, validate: (event) => validateCapsuleEvent(manifest, event) }
}

export function parseAtollAssetRef (ref) {
  const value = String(ref ?? '').trim()
  const match = /^atoll:\/\/(asset|slot)\/([A-Za-z0-9_.-]+)(?:[?#].*)?$/.exec(value)
  if (!match) return null
  return match[1] === 'asset'
    ? { kind: 'asset', assetId: match[2] }
    : { kind: 'slot', slotId: match[2] }
}

export function createCapsuleAssetResolver ({
  api,
  capsuleId,
  version,
  decrypt
} = {}) {
  const resolveAsset = async (assetId) => {
    const asset = await api.getCapsuleAsset(capsuleId, assetId)
    const ciphertext = asset?.ciphertext ? b64uToBytes(asset.ciphertext) : new Uint8Array()
    const plaintext = typeof decrypt === 'function'
      ? await decrypt(ciphertext, asset)
      : ciphertext
    return {
      assetId,
      asset,
      mimeType: asset?.mime_type ?? asset?.mimeType ?? null,
      bytes: plaintext
    }
  }
  const resolve = async (ref) => {
    const parsed = parseAtollAssetRef(ref)
    if (!parsed) throw Object.assign(new Error('invalid_atoll_asset_ref'), { code: 'invalid_atoll_asset_ref' })
    let assetId = parsed.assetId
    if (parsed.kind === 'slot') {
      const bindings = await api.listCapsuleAssetBindings(capsuleId, version)
      const binding = (Array.isArray(bindings) ? bindings : []).find((b) => (b?.slot_id ?? b?.slotId) === parsed.slotId)
      assetId = binding?.asset_id ?? binding?.assetId
      if (!assetId) throw Object.assign(new Error('asset_slot_unbound'), { code: 'asset_slot_unbound', slotId: parsed.slotId })
    }
    return { ...(await resolveAsset(assetId)), ref: String(ref), ...parsed }
  }
  const resolveValue = async (value) => {
    if (typeof value !== 'string' || !value.startsWith('atoll://')) return value
    if (!parseAtollAssetRef(value)) return value
    return resolve(value)
  }
  return { resolve, resolveAsset, resolveValue, parse: parseAtollAssetRef }
}
