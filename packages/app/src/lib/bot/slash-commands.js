/**
 * Builds namespaced slash-command entries for room-granted bots from public
 * bot metadata declarations (`commands[]` with `argsSchema`).
 */

function argTypeFromSchema (property = {}) {
  const type = Array.isArray(property.type) ? property.type[0] : property.type
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'boolean') return 'boolean'
  if (Array.isArray(property.enum) && property.enum.length > 0) return 'select'
  return 'text'
}

export function argsFromSchema (schema) {
  if (!schema || typeof schema !== 'object') return []
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {}
  return Object.entries(properties).map(([name, property]) => ({
    name,
    type: argTypeFromSchema(property),
    required: required.has(name),
    ...(property?.description ? { description: property.description } : {}),
    ...(Array.isArray(property?.enum) ? { options: property.enum.map(String) } : {})
  }))
}

export function botCommandAllowedForRole (command, role) {
  if (!command) return false
  const roleName = String(role ?? '').toLowerCase()
  if (command.invocableBy && Array.isArray(command.invocableBy) && command.invocableBy.length > 0) {
    if (!command.invocableBy.map(String).map((r) => r.toLowerCase()).includes(roleName)) return false
  }
  if (command.requiredRole) {
    const required = String(command.requiredRole).toLowerCase()
    if (required === 'member') return roleName === 'owner' || roleName === 'admin' || roleName === 'moderator' || roleName === 'member'
    return roleName === required
  }
  return true
}

export function buildBotSlashCommands ({ bots = [], role = null } = {}) {
  const out = []
  for (const bot of bots) {
    const botId = bot?.botId ?? bot?.bot_id ?? bot?.id
    const handle = String(bot?.handle ?? bot?.botHandle ?? '').trim()
    if (!botId || !handle) continue
    for (const command of Array.isArray(bot?.commands) ? bot.commands : []) {
      const action = String(command?.name ?? '').trim()
      if (!action) continue
      if (role && !botCommandAllowedForRole(command, role)) continue
      out.push({
        name: `${handle}:${action}`,
        source: 'bot',
        extensionId: 'bot',
        botId,
        botHandle: handle,
        action,
        description: command.description ?? '',
        args: argsFromSchema(command.argsSchema),
        ...(command.requiredRole ? { requiredRole: command.requiredRole } : {}),
        ...(command.invocableBy ? { invocableBy: command.invocableBy } : {})
      })
    }
  }
  return out
}

export function createBotSlashHandler ({ api, roomId, botId, action, args: argSpecs = [], origin = null, waitingLabel = null }) {
  return async (args, invocation, ctx) => {
    const argsObject = {}
    const rawArgs = Array.isArray(args) ? args : []
    const singleText = argSpecs.length === 1 && argSpecs[0]?.type !== 'number' && argSpecs[0]?.type !== 'boolean' && argSpecs[0]?.type !== 'select'
    if (singleText) {
      const joined = rawArgs.filter((value) => value !== undefined && value !== null).join(' ')
      if (joined) argsObject[argSpecs[0].name] = joined
    } else {
      for (const [index, value] of rawArgs.entries()) {
        if (value === undefined) continue
        const name = argSpecs[index]?.name ?? String(index)
        argsObject[name] = value
      }
    }
    if (!api?.sendCommand) {
      return { type: 'local_message', content: 'App commands are unavailable', isError: true }
    }
    let meta = null
    try {
      meta = ctx?.bot?.getBot ? await ctx.bot.getBot(botId) : ctx?.api?.request ? await ctx.api.request(`/api/v1/bots/${encodeURIComponent(botId)}`) : null
    } catch {
      meta = null
    }
    const pubkey = meta?.keyBundle?.botCommandPubkey
    if (!pubkey) {
      return { type: 'local_message', content: 'App command key unavailable', isError: true }
    }
    try {
      const sent = await api.sendCommand({
        roomId: roomId ?? invocation?.roomId,
        botId,
        botCommandPubkey: pubkey,
        action,
        args: argsObject,
        requestId: globalThis.crypto?.randomUUID?.(),
        ...(origin ? { origin } : {})
      })
      const commandId = sent?.command_id ?? sent?.commandId ?? ''
      const botLabel = meta?.displayName ?? meta?.handle ?? botId
      const waiting = typeof waitingLabel === 'function' ? waitingLabel(botLabel) : null
      return {
        type: 'local_message',
        content: `Sent /${action} to app`,
        contentType: 'card',
        cardData: {
          kind: 'bot_command_pending',
          commandId,
          botId,
          roomId: roomId ?? invocation?.roomId ?? '',
          action,
          rows: [
            { label: 'App', value: meta.handle ?? botId },
            { label: 'Action', value: action },
            { label: 'Command ID', value: commandId },
            ...(waiting ? [{ label: 'Status', value: waiting }] : [])
          ]
        }
      }
    } catch (error) {
      return { type: 'local_message', content: error?.message ?? 'App command failed', isError: true }
    }
  }
}
