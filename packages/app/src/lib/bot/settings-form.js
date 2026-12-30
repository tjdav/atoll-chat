/**
 * Bot settings form helpers: hydrate client-readable settings by decrypting
 * their client-side envelopes, validate typed inputs, and prepare encrypted
 * writes for the bot command key and current user's public key.
 */
import { buildSettingFields, validateSettingFields } from './management.js'
import { openClientSetting, prepareSettingWrite } from './crypto.js'

export async function hydrateUserSettingFields ({ settings = [], userSecret = null } = {}) {
  const entries = Array.isArray(settings) ? settings : []
  const fields = buildSettingFields(entries)
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i]
    const entry = entries[i] ?? {}
    field.isSet = Boolean(entry.isSet ?? entry.is_set ?? (field.secret ? false : field.isSet))
    field.scope = entry.scope ?? field.scope ?? 'user'
    if (!field.secret && entry.value) {
      if (!userSecret) {
        field.decryptError = 'user_key_unavailable'
        field.value = ''
      } else {
        try {
          field.value = await openClientSetting(entry.value, userSecret)
          field.decryptError = null
        } catch (err) {
          field.decryptError = err?.message ?? String(err)
          field.value = ''
        }
      }
    } else if (!field.secret) {
      field.decryptError = null
    }
  }
  return fields
}

function normalizeFieldValue (field, rawValue) {
  if (field.type === 'boolean') return Boolean(rawValue)
  if (field.type === 'number') {
    if (rawValue === '' || rawValue === null || rawValue === undefined) return ''
    const parsed = Number(rawValue)
    return Number.isFinite(parsed) ? parsed : rawValue
  }
  return rawValue === null || rawValue === undefined ? '' : String(rawValue)
}

export async function prepareUserSettingWrite ({ field, rawValue, botCommandPubkey, clientPublicKey = null } = {}) {
  if (!field) throw new Error('setting field required')
  if (field.secret && (rawValue === '' || rawValue === null || rawValue === undefined)) {
    return { skip: true, payload: null }
  }
  const value = normalizeFieldValue(field, rawValue)
  const validation = validateSettingFields([field], { [field.key]: value })
  if (!validation.valid) {
    return { skip: false, payload: null, error: validation.errors[field.key] ?? 'invalid' }
  }
  if (!botCommandPubkey) throw new Error('bot command public key required')
  const payload = await prepareSettingWrite({
    declaration: { key: field.key, secret: Boolean(field.secret) },
    value,
    botCommandPubkey,
    clientPublicKey: field.secret ? null : clientPublicKey
  })
  return { skip: false, payload, error: null }
}
