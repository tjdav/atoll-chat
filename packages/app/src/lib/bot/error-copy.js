/**
 * Maps known bot error codes/messages to friendly, localized copy. Raw codes
 * belong in diagnostics disclosures, never in primary user-facing errors.
 */
const ERROR_KEYS = Object.freeze({
  session_room_unavailable: 'bots.assetScopeRequired',
  asset_mime_not_allowed: 'bots.assetMimeNotAllowed',
  asset_exceeds_slot_max_bytes: 'bots.assetFileTooLarge',
  asset_slot_unbound: 'capsuleHost.assetUnavailable',
  invalid_atoll_asset_ref: 'capsuleHost.assetUnavailable',
  room_key_unavailable: 'bots.assetUploadFailed',
  asset_upload_failed: 'bots.assetUploadFailed',
  asset_scope_mismatch: 'bots.assetUploadFailed',
  asset_slot_scope_mismatch: 'bots.assetUploadFailed',
  asset_slot_declared_scope: 'bots.assetUploadFailed',
  asset_file_required: 'bots.assetChooseFile',
  asset_scope_key_required: 'bots.assetScopeRequired',
  asset_slot_not_declared: 'bots.assetSlotUnavailable',
  handle_taken: 'bots.handleTaken',
  bot_not_granted_in_room: 'bots.settingsNotGranted',
  not_asset_authorized: 'bots.assetUploadFailed',
  direct_messages_not_opted_in: 'bots.dmNotOptedIn',
  bot_blocked: 'bots.botBlocked',
  no_operators: 'operatorConsole.noHelpers',
  not_operator: 'operatorConsole.notHelper',
  queue_entry_expired: 'operatorConsole.conflict',
  queue_entry_already_answered: 'operatorConsole.conflict'
})

export function friendlyBotError (i18n, error, fallbackKey = '') {
  const code = String(error?.code ?? '')
  const raw = String(error?.message ?? error ?? '')
  const key = ERROR_KEYS[code] ?? Object.entries(ERROR_KEYS).find(([token]) => raw.includes(token))?.[1]
  const resolvedKey = key ?? fallbackKey
  if (!resolvedKey) return String(i18n?.t?.('capsuleHost.actionFailed') ?? 'Something went wrong.')
  const translated = i18n.t(resolvedKey)
  return translated === resolvedKey ? String(i18n?.t?.('capsuleHost.actionFailed') ?? 'Something went wrong.') : translated
}
