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
            content: [...commands.values()].map((c) => `/${c.name} — ${c.description || ''}`).join('\n')
          })
        }],
        ['status', {
          name: 'status',
          source: 'core',
          description: 'Show connection, encryption, and sync state',
          args: [],
          handler: async (_args, _invocation, ctx) => {
            const capabilities = await Promise.resolve()
              .then(() => ctx?.capabilities?.get?.())
              .catch(() => null)
            return {
              type: 'local_message',
              content: [
                `Connection: ${ctx?.socket?.connected?.() ? 'Connected' : 'Disconnected'}`,
                `Sync: ${ctx?.sync?.status?.() ?? 'idle'}`,
                `Outbox: ${ctx?.outbox?.pending?.() ?? 0} pending`,
                `Server: ${capabilities?.version ?? 'unknown'}`
              ].join('\n')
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
            const current = ctx?.settings?.get?.('theme') ?? 'system'
            const mode = args?.[0] ?? modes[(modes.indexOf(current) + 1) % modes.length]
            ctx?.settings?.set?.('theme', mode)
            if (typeof document !== 'undefined') document.documentElement.dataset.theme = mode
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
            const result = await ctx?.chat?.leaveRoom?.(roomId) ?? { ok: false, status: 0 }
            // A zero status is the local-only path (no session); a real HTTP
            // status means the server refused, e.g. an owner who must transfer.
            if (!result.ok && result.status) {
              return {
                type: 'local_message',
                content: `Could not leave the room (status ${result.status}). Transfer ownership first if you are the owner.`,
                isError: true
              }
            }
            ctx?.router?.navigate?.({ rail: 'core.chat', list: 'chats', detail: 'chat' })
            return { type: 'none' }
          }
        }],
        ['whoami', {
          name: 'whoami',
          source: 'core',
          description: 'Show current account identity',
          args: [],
          handler: (_args, _invocation, ctx) => {
            const session = ctx?.auth?.session?.() ?? null
            const token = ctx?.auth?.getToken?.() ?? ''
            const prefix = token
              ? Array.from(new TextEncoder().encode(token).slice(0, 4), (byte) => byte.toString(16).padStart(2, '0')).join('')
              : 'none'
            return {
              type: 'local_message',
              content: [
                `Display name: ${session?.displayName || 'unknown'}`,
                `User ID: ${session?.user_id ?? 'signed out'}`,
                `Token prefix: ${prefix}`
              ].join('\n')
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
            content: [...commands.values()].map((c) => `[${c.source}] /${c.name}`).join('\n')
          })
        }]
      ])

      const coerceArgs = (cmd, rawArgs) => {
        const tokens = Array.isArray(rawArgs)
          ? rawArgs
          : typeof rawArgs === 'string' && rawArgs.trim()
            ? rawArgs.trim().split(/\s+/)
            : []

        if (!Array.isArray(cmd.args) || cmd.args.length === 0) {
          return tokens
        }

        const parsed = []
        for (let i = 0; i < cmd.args.length; i++) {
          const spec = cmd.args[i]
          const raw = tokens[i]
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
              (instanceContext?.extensions?.emit
                ? (payload) => instanceContext.extensions.emit(cmd.extensionId ?? 'core.chat', 'chat:post-local-message', payload)
                : null)
            if (typeof emitFn === 'function') {
              await emitFn({
                roomId: invocation.roomId,
                content: normalized.content,
                sourceExtId: cmd.extensionId ?? 'core.chat'
              })
            }
          }

          return normalized
        }
      })
    }
  }
})
