/**
 * Bot settings form helpers: hydrate client-readable settings by decrypting
 * their client-side envelopes, validate typed inputs, and prepare encrypted
 * writes for the bot command key and the relevant client-readable key.
 */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { decryptJson, encryptJson } from '../crypto/rmk.js'
import { buildSettingFields, validateSettingFields } from './management.js'
import { b64uToBytes, openClientSetting, prepareSettingWrite, sealSettingForBot } from './crypto.js'

const enc = new TextEncoder()
const ROOM_SETTING_CLIENT_INFO = 'room-setting-client-v1'

function deriveRoomSettingKey (secret) {
  const bytes = secret instanceof Uint8Array ? secret : b64uToBytes(secret)
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new Error('room_setting_key_required')
  return hkdf(sha256, bytes, undefined, enc.encode(ROOM_SETTING_CLIENT_INFO), 32)
}

export async function sealRoomSettingValue (value, secret) {
  return JSON.stringify(await encryptJson(deriveRoomSettingKey(secret), value))
}

export async function openRoomSettingValue (serialized, secret) {
  let blob = serialized
  if (typeof serialized === 'string') {
    try {
      blob = JSON.parse(serialized)
    } catch {
      throw new Error('invalid_room_setting')
    }
  }
  return decryptJson(deriveRoomSettingKey(secret), blob)
}

export async function hydrateSettingFields ({ settings = [], userSecret = null, openClientValue = null } = {}) {
  const entries = Array.isArray(settings) ? settings : []
  const fields = buildSettingFields(entries)
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i]
    const entry = entries[i] ?? {}
    field.isSet = Boolean(entry.isSet ?? entry.is_set ?? (field.secret ? false : field.isSet))
    field.scope = entry.scope ?? entry.scopeKind ?? field.scope ?? 'user'
    if (!field.secret && entry.value) {
      if (typeof openClientValue === 'function') {
        try {
          field.value = await openClientValue(entry.value, entry)
          field.decryptError = null
        } catch (err) {
          field.decryptError = err?.message ?? String(err)
          field.value = ''
        }
      } else if (!userSecret) {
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

export const hydrateUserSettingFields = (options = {}) => hydrateSettingFields(options)

function normalizeFieldValue (field, rawValue) {
  if (field.type === 'boolean') return Boolean(rawValue)
  if (field.type === 'number') {
    if (rawValue === '' || rawValue === null || rawValue === undefined) return ''
    const parsed = Number(rawValue)
    return Number.isFinite(parsed) ? parsed : rawValue
  }
  return rawValue === null || rawValue === undefined ? '' : String(rawValue)
}

export async function prepareSettingFieldWrite ({
  field,
  rawValue,
  botCommandPubkey,
  clientPublicKey = null,
  encryptClientValue = null
} = {}) {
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
  if (!field.secret && typeof encryptClientValue === 'function') {
    return {
      skip: false,
      payload: {
        value_encrypted_bot: await sealSettingForBot(value, botCommandPubkey),
        value_encrypted_client: await encryptClientValue(value)
      },
      error: null
    }
  }
  const payload = await prepareSettingWrite({
    declaration: { key: field.key, secret: Boolean(field.secret) },
    value,
    botCommandPubkey,
    clientPublicKey: field.secret ? null : clientPublicKey
  })
  return { skip: false, payload, error: null }
}

export const prepareUserSettingWrite = (options = {}) => prepareSettingFieldWrite(options)
