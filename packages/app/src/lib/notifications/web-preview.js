/**
 * Browser-side notification-preview key and preference storage helpers.
 *
 * Records live in the encrypted IndexedDB secure store so the module service
 * worker can read them while the app is closed.
 */
import { generateNotificationPreviewKeyPair } from './preview.js'

export const PREVIEW_KEY_PREFIX = 'notification_preview_key:'
export const PREVIEW_META_PREFIX = 'notification_preview_meta:'
export const PREVIEW_ACCOUNT_PREFIX = 'notification_preview_account:'

export function previewKeyRecordId(subscriptionId) {
  return `${PREVIEW_KEY_PREFIX}${subscriptionId}`
}

export function previewMetaRecordId(subscriptionId) {
  return `${PREVIEW_META_PREFIX}${subscriptionId}`
}

export function previewAccountRecordId(userId) {
  return `${PREVIEW_ACCOUNT_PREFIX}${userId}`
}

export async function createPreviewKeyRecord() {
  const { keyPair, publicKey } = await generateNotificationPreviewKeyPair()
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey)
  return { publicKey, privateJwk }
}

export function parsePreviewKeyRecord(raw) {
  if (!raw) return null
  try {
    const record = JSON.parse(raw)
    if (typeof record?.publicKey !== 'string' || !record.publicKey) return null
    if (!record?.privateJwk || typeof record.privateJwk !== 'object') return null
    return { publicKey: record.publicKey, privateJwk: record.privateJwk }
  } catch {
    return null
  }
}

export function serializePreviewKeyRecord(record) {
  return JSON.stringify({ publicKey: record.publicKey, privateJwk: record.privateJwk })
}

export async function loadPreviewKeyRecord(secureStorage, subscriptionId) {
  const raw = await secureStorage.get(previewKeyRecordId(subscriptionId))
  return parsePreviewKeyRecord(raw)
}

export async function savePreviewKeyRecord(secureStorage, subscriptionId, record) {
  await secureStorage.set(previewKeyRecordId(subscriptionId), serializePreviewKeyRecord(record))
}

export async function deletePreviewKeyRecord(secureStorage, subscriptionId) {
  await secureStorage.delete(previewKeyRecordId(subscriptionId))
}

export function parsePreviewMeta(raw) {
  if (!raw) return null
  try {
    const meta = JSON.parse(raw)
    if (typeof meta?.enabled !== 'boolean') return null
    return {
      enabled: meta.enabled,
      locale: typeof meta.locale === 'string' && meta.locale ? meta.locale : 'en'
    }
  } catch {
    return null
  }
}

export async function loadPreviewMeta(secureStorage, subscriptionId) {
  const raw = await secureStorage.get(previewMetaRecordId(subscriptionId))
  return parsePreviewMeta(raw)
}

export async function savePreviewMeta(secureStorage, subscriptionId, meta) {
  await secureStorage.set(previewMetaRecordId(subscriptionId), JSON.stringify({
    enabled: meta.enabled === true,
    locale: meta.locale || 'en'
  }))
}

export async function deletePreviewMeta(secureStorage, subscriptionId) {
  await secureStorage.delete(previewMetaRecordId(subscriptionId))
}
