/**
 * Durable client bot flows: command result polling/decryption and encrypted
 * inbox/DM retrieval. Keeps server calls injectable for offline/cache layers.
 */
import { openBotUserMessage, openCommandResult } from './crypto.js'

const TERMINAL_COMMAND_STATES = new Set(['completed', 'failed', 'expired', 'cancelled'])

export async function fetchBotCommandResult ({
  api,
  commandId,
  userSecret,
  ack = false,
  decrypt = openCommandResult
} = {}) {
  if (!api || !commandId) throw new Error('api and commandId required')
  const command = await api.getCommand(commandId)
  let result = null
  if (command?.result_ciphertext && (command.state === 'completed' || command.state === 'failed')) {
    result = await decrypt(command.result_ciphertext, userSecret)
  }
  if (ack && command?.result_ciphertext && !command.result_acked_at && typeof api.ackCommand === 'function') {
    await api.ackCommand(commandId)
  }
  return {
    command,
    state: command?.state ?? 'unknown',
    result,
    errorCode: command?.error_code ?? null
  }
}

export async function waitForBotCommandResult ({
  api,
  commandId,
  userSecret,
  timeoutMs = 15_000,
  pollMs = 500,
  signal = null,
  ack = true,
  decrypt = openCommandResult,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now()
} = {}) {
  const deadline = now() + Math.max(0, timeoutMs)
  while (true) {
    if (signal?.aborted) {
      const err = new Error('Command wait aborted')
      err.code = 'aborted'
      throw err
    }
    const outcome = await fetchBotCommandResult({ api, commandId, userSecret, ack, decrypt })
    if (outcome.result !== null || TERMINAL_COMMAND_STATES.has(outcome.state)) {
      return outcome
    }
    if (now() >= deadline) return { ...outcome, timedOut: true }
    await sleep(Math.min(pollMs, Math.max(0, deadline - now())))
  }
}

export async function loadDecryptedInbox ({
  api,
  botId,
  userSecret,
  decrypt = openBotUserMessage
} = {}) {
  if (!api || !botId) throw new Error('api and botId required')
  const messages = await api.listInboxMessages(botId)
  const out = []
  for (const message of Array.isArray(messages) ? messages : []) {
    let payload = null
    let decryptionError = null
    try {
      payload = await decrypt(message.ciphertext, userSecret)
    } catch (err) {
      decryptionError = err?.message ?? String(err)
    }
    out.push({ message, payload, decryptionError })
  }
  return out
}

export async function acknowledgeDecryptedInbox ({ api, botId, messages = [] } = {}) {
  const ids = []
  for (const entry of messages) {
    const message = entry?.message ?? entry
    if (message?.id && !message.acked_at) ids.push(message.id)
  }
  if (ids.length === 0) return 0
  const response = await api.ackInbox(botId, ids)
  return Number(response?.acknowledged ?? ids.length)
}

export function normalizeInboxThreads (response) {
  const threads = Array.isArray(response) ? response : (response?.threads ?? [])
  return threads.map((thread) => ({
    botId: thread.botId ?? thread.bot_id,
    displayName: thread.displayName ?? thread.display_name ?? thread.handle ?? '',
    handle: thread.handle ?? '',
    messageCount: Number(thread.messageCount ?? thread.message_count ?? 0),
    unreadCount: Number(thread.unreadCount ?? thread.unread_count ?? 0),
    lastMessageAt: thread.lastMessageAt ?? thread.last_message_at ?? null
  }))
}
