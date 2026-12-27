/**
 * Call-preview compatibility wrappers over the generic notification-preview
 * encryption (`notification-preview-v1`).
 */
export {
  base64UrlToBytes,
  bytesToBase64Url,
  NOTIFICATION_PREVIEW_INFO as CALL_PREVIEW_INFO,
  generateNotificationPreviewKeyPair as generateCallPreviewKeyPair
} from '../notifications/preview.js'

import {
  decryptNotificationPreview,
  encryptNotificationPreview
} from '../notifications/preview.js'

export async function encryptCallPreview(publicKeySpki, data, context) {
  return encryptNotificationPreview(publicKeySpki, data, {
    kind: 'call',
    subscriptionId: context.subscriptionId,
    targetId: context.targetId ?? context.callId,
    roomId: context.roomId,
    mode: context.mode
  })
}

export async function decryptCallPreview(envelopeJson, privateKey, context) {
  return decryptNotificationPreview(envelopeJson, privateKey, {
    kind: 'call',
    subscriptionId: context.subscriptionId,
    targetId: context.targetId ?? context.callId,
    roomId: context.roomId,
    mode: context.mode
  })
}

export function callPreviewAad({ subscriptionId, callId, roomId, mode }) {
  return new TextEncoder().encode(`atoll-notification-preview-v1|call|${subscriptionId}|${callId}|${roomId}|${mode}`)
}
