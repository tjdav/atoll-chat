import { definePlugin } from 'coralite'

/** Level 2, position 19 — unified slash command registry (core, ext, session, bot). */
export default definePlugin({
  name: 'command',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      list: () => ['help', 'status', 'theme', 'leave', 'whoami', 'commands']
    })
  },
  client: {
    context: (_pluginContext) => {
      const splitArgs = (input) => {
        const text = String(input ?? '').trim()
        if (!text) return []
        const tokens = []
        let current = ''
        let quote = null
        let active = false
        for (let index = 0; index < text.length; index += 1) {
          const ch = text[index]
          if (quote) {
            if (ch === '\\' && index + 1 < text.length) {
              index += 1
              current += text[index]
              active = true
              continue
            }
            if (ch === quote) {
              quote = null
              continue
            }
            current += ch
            active = true
            continue
          }
          if (ch === '"' || ch === "'") {
            quote = ch
            active = true
            continue
          }
          if (/\s/.test(ch)) {
            if (active) {
              tokens.push(current)
              current = ''
              active = false
            }
            continue
          }
          current += ch
          active = true
        }
        if (active) tokens.push(current)
        return tokens
      }
      // Recent command lines for the composer's ArrowUp/ArrowDown history.
      const HISTORY_LIMIT = 50
      const history = []

      const commands = new Map([
        ['help', {
          name: 'help',
          source: 'core',
          description: 'List every available command',
          args: [],
          handler: () => ({
            type: 'local_message',
            content: 'Available commands',
            contentType: 'card',
            cardData: { kind: 'help', groups: commandGroups() }
          })
        }],
        ['status', {
          name: 'status',
          source: 'core',
          description: 'Show connection and chat status',
          args: [],
          handler: async (_args, invocation, ctx) => {
            const capabilities = await Promise.resolve()
              .then(() => ctx.capabilities.get())
              .catch(() => null)
            // Room-scoped fields (§ V2-14): "—" when no room is selected.
            const roomId = invocation?.roomId ?? null
            const epoch = roomId
              ? await ctx.crypto.mls().getEpoch(roomId).catch(() => null)
              : null
            let pendingAdds = null
            let pendingRemoves = null
            if (roomId) {
              const token = ctx.auth.getToken() ?? null
              if (token && typeof globalThis.fetch === 'function') {
                const count = (path, key) => globalThis.fetch(path, {
                  headers: { authorization: `Bearer ${token}` }
                })
                  .then((res) => (res.ok ? res.json() : null))
                  .then((body) => (Array.isArray(body?.[key]) ? body[key].length : null))
                  .catch(() => null)
                ;[pendingAdds, pendingRemoves] = await Promise.all([
                  count(`/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds`, 'pending_adds'),
                  count(`/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes`, 'removes')
                ])
              }
            }
            const roomValue = (value) => (value == null ? '—' : String(value))
            return {
              type: 'local_message',
              content: 'Status',
              contentType: 'card',
              cardData: {
                kind: 'status',
                rows: [
                  { label: 'Connection', value: ctx.socket.connected() ? 'Connected' : 'Disconnected' },
                  { label: 'Updates', value: String(ctx.sync.status() ?? 'idle') },
                  { label: 'Waiting to send', value: `${ctx.outbox.pending() ?? 0} pending` },
                  { label: 'Server', value: String(capabilities?.version ?? 'unknown') },
                  { label: 'Chat', value: roomId ?? '—' },
                  { label: 'Chat version', value: roomValue(epoch) },
                  { label: 'Pending invites', value: roomValue(pendingAdds) },
                  { label: 'Pending removals', value: roomValue(pendingRemoves) }
                ]
              }
            }
          }
        }],
        ['theme', {
          name: 'theme',
          source: 'core',
          description: 'Switch appearance theme',
          args: [{ name: 'mode', type: 'select', options: ['light', 'dark', 'system'], required: false }],
          handler: (args, _invocation, ctx) => {
            const modes = ['light', 'dark', 'system']
            const current = ctx.settings.get('theme') ?? 'system'
            const mode = args?.[0] ?? modes[(modes.indexOf(current) + 1) % modes.length]
            ctx.settings.set('theme', mode)
            return { type: 'local_message', content: `Theme: ${mode}` }
          }
        }],
        ['leave', {
          name: 'leave',
          source: 'core',
          description: 'Leave the current room',
          args: [],
          // Leaving hits the server, so allow more than the default timeout.
          timeoutMs: 15_000,
          handler: async (_args, invocation, ctx) => {
            const roomId = invocation?.roomId
            if (!roomId) return { type: 'local_message', content: 'No room to leave', isError: true }
            const result = await ctx.chat.leaveRoom(roomId) ?? { ok: false, status: 0 }
            // A zero status is the local-only path (no session); a real HTTP
            // status means the server refused, e.g. an owner who must transfer.
            if (!result.ok && result.status) {
              return {
                type: 'local_message',
                content: `Could not leave the room (status ${result.status}). Transfer ownership first if you are the owner.`,
                isError: true
              }
            }
            ctx.router.navigate({ rail: 'core.chat', list: 'chats', detail: 'chat' })
            return { type: 'none' }
          }
        }],
        ['whoami', {
          name: 'whoami',
          source: 'core',
          description: 'Show current account identity',
          args: [],
          handler: (_args, _invocation, ctx) => {
            const session = ctx.auth.session() ?? null
            const token = ctx.auth.getToken() ?? ''
            const prefix = token
              ? Array.from(new TextEncoder().encode(token).slice(0, 4), (byte) => byte.toString(16).padStart(2, '0')).join('')
              : 'none'
            return {
              type: 'local_message',
              content: 'Who am I',
              contentType: 'card',
              cardData: {
                kind: 'whoami',
                rows: [
                  { label: 'Display name', value: session?.displayName || 'unknown' },
                  { label: 'User ID', value: session?.user_id ?? 'signed out' },
                  { label: 'Token prefix', value: prefix }
                ]
              }
            }
          }
        }],
        ['commands', {
          name: 'commands',
          source: 'core',
          description: 'List commands grouped by source',
          args: [],
          handler: () => ({
            type: 'local_message',
            content: 'Commands by source',
            contentType: 'card',
            cardData: { kind: 'help', groups: commandGroups() }
          })
        }]
      ])

      /** Commands grouped by their source for the help/commands cards. */
      const commandGroups = () => {
        const bySource = new Map()
        for (const command of commands.values()) {
          if (!bySource.has(command.source)) bySource.set(command.source, [])
          bySource.get(command.source).push({ name: command.name, description: command.description ?? '' })
        }
        return [...bySource.entries()].map(([source, list]) => ({ source, commands: list }))
      }

      const coerceArgs = (cmd, rawArgs) => {
        const tokens = Array.isArray(rawArgs)
          ? rawArgs
          : typeof rawArgs === 'string' && rawArgs.trim()
            ? splitArgs(rawArgs)
            : []

        if (!Array.isArray(cmd.args) || cmd.args.length === 0) {
          return tokens
        }

        const parsed = []
        for (let i = 0; i < cmd.args.length; i++) {
          const spec = cmd.args[i]
          const isFinalText = spec.type !== 'number' && spec.type !== 'boolean' && spec.type !== 'select' && i === cmd.args.length - 1
          const raw = isFinalText ? tokens.slice(i).join(' ') : tokens[i]
          if (raw === undefined || raw === '') {
            if (spec.required) {
              throw new Error(`Missing required argument #${i + 1} (${spec.type})`)
            }
            parsed.push(undefined)
            continue
          }
          if (spec.type === 'number') {
            const num = Number(raw)
            if (!Number.isFinite(num)) throw new Error(`Argument #${i + 1} expected a number, got '${raw}'`)
            parsed.push(num)
          } else if (spec.type === 'boolean') {
            const lower = String(raw).toLowerCase()
            if (lower === 'true' || lower === 'yes' || lower === '1') parsed.push(true)
            else if (lower === 'false' || lower === 'no' || lower === '0') parsed.push(false)
            else throw new Error(`Argument #${i + 1} expected a boolean, got '${raw}'`)
          } else if (spec.type === 'select') {
            if (Array.isArray(spec.options) && !spec.options.includes(String(raw))) {
              throw new Error(`Argument #${i + 1} must be one of: ${spec.options.join(', ')}`)
            }
            parsed.push(String(raw))
          } else {
            parsed.push(String(raw))
          }
        }
        return parsed
      }

      const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Command timed out')), ms)
        Promise.resolve(promise).then(
          (val) => { clearTimeout(timer); resolve(val) },
          (err) => { clearTimeout(timer); reject(err) }
        )
      })

      /** Consecutive duplicates collapse; the oldest entries fall off. */
      const recordHistory = (line) => {
        const value = String(line ?? '').trim()
        if (!value) return false
        if (history[0] === value) return false
        history.unshift(value)
        if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT
        return true
      }

      return (instanceContext) => ({
        list: (filter) => {
          const all = [...commands.values()]
          if (!filter) return all
          return all.filter((c) =>
            (filter.source ? c.source === filter.source : true) &&
            (filter.extensionId ? c.extensionId === filter.extensionId : true)
          )
        },
        get: (name) => commands.get(name) ?? null,
        /**
         * Registers a command. Names are case-insensitive and unique: a
         * duplicate (including a core command) is rejected and the existing
         * handler is kept.
         *
         * @returns {boolean} true when the command was added
         */
        register: (command) => {
          if (!command || typeof command.name !== 'string' || !command.name.trim()) {
            throw new Error('Command registration requires a non-empty name')
          }
          const name = command.name.trim().toLowerCase()
          if (commands.has(name)) return false
          commands.set(name, { source: 'core', args: [], ...command, name })
          return true
        },
        unregister: (name) => commands.delete(String(name ?? '').trim().toLowerCase()),
        run: (name, args) => commands.get(name)?.handler?.(args) ?? null,

        recordHistory,
        /** Most recent command lines, newest first. */
        history: () => [...history],
        execute: async (name, rawArgs = [], invocation = {}) => {
          const cmd = commands.get(name)
          if (!cmd || typeof cmd.handler !== 'function') {
            return { type: 'local_message', content: `Unknown command: /${name}`, isError: true }
          }

          let coerced
          try {
            coerced = coerceArgs(cmd, rawArgs)
          } catch (err) {
            return { type: 'local_message', content: `Invalid argument: ${err.message}`, isError: true }
          }

          recordHistory(`/${cmd.name}${rawArgs.length ? ` ${rawArgs.join(' ')}` : ''}`)

          let result
          try {
            const timeoutMs = typeof cmd.timeoutMs === 'number' ? cmd.timeoutMs : 5000
            result = await withTimeout(cmd.handler(coerced, invocation, instanceContext), timeoutMs)
          } catch (err) {
            result = {
              type: 'local_message',
              content: err?.message === 'Command timed out' ? 'Command timed out' : 'Command failed',
              isError: true
            }
          }

          const normalized = result ?? { type: 'none' }

          // Route local_message results through core.chat's chat:post-local-message publicEvent when available
          if (normalized.type === 'local_message' && invocation.roomId) {
            const emitFn = invocation.emitLocalMessage ??
              ((payload) => instanceContext.extensions.emit(cmd.extensionId ?? 'core.chat', 'chat:post-local-message', payload))
            await emitFn({
              roomId: invocation.roomId,
              content: normalized.content,
              sourceExtId: cmd.extensionId ?? 'core.chat',
              ...(normalized.contentType ? { contentType: normalized.contentType } : {}),
              // Public-event schemas only carry primitives: cards cross as JSON.
              ...(normalized.cardData ? { cardData: JSON.stringify(normalized.cardData) } : {})
            })
          }

          return normalized
        }
      })
    }
  }
})
