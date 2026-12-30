import { defineExtension } from '@atoll/extend'

/**
 * First-party Chat extension (`core.chat`).
 */
export default defineExtension({
  id: 'core.chat',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Chat',
  permissions: ['storage'],
  rail: {
    icon: { name: 'chat-round-line' },
    order: 10,
    mobile: { placement: 'bottom', order: 1 }
  },
  list: {
    route: 'chats',
    title: 'Chats',
    component: 'chat-room-list',
    actions: [],
    slots: {}
  },
  detail: {
    route: 'chat',
    title: 'Chat',
    component: 'chat-detail-view',
    actions: [],
    slots: {
      headerActions: { multiple: true },
      roomBanner: { multiple: true },
      global: { multiple: true },
      'composer.above': { multiple: true },
      'composer.attachMenu': { multiple: true },
      composerToolbar: { multiple: true },
      messageActions: { multiple: true }
    },
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  overlays: [
    { route: 'room-create', title: 'Create chat', component: 'chat-room-create', chrome: 'self' },
    { route: 'room-settings', title: 'Room settings', component: 'chat-room-settings-modal', scope: { roomId: 'string' }, presentation: 'drawer', chrome: 'self' },
    { route: 'room-members', title: 'Room members', component: 'chat-room-members-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'room-invite', title: 'Room invites', component: 'chat-room-invite-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'room-nicknames', title: 'Room nicknames', component: 'chat-room-nicknames-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'room-transfer', title: 'Transfer ownership', component: 'chat-room-transfer-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'room-delete', title: 'Leave or delete room', component: 'chat-room-delete-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'edit-history', title: 'Edit history', component: 'chat-edit-history-modal', scope: { roomId: 'string' }, chrome: 'self' },
    { route: 'safety-number', title: 'Safety number', component: 'safety-number-modal', scope: { userId: 'string' } },
    { route: 'share-target', title: 'Share', component: 'chat-share-target', chrome: 'self' }
  ],
  slots: [
    { slot: 'chat.global', component: 'p2p-offers', order: 20 }
  ],
  emits: [
    { event: 'chat:room-selected', schema: { roomId: 'string' } },    { event: 'chat:message-sent', schema: { roomId: 'string', messageId: 'string' } },
    { event: 'chat:message-received', schema: { roomId: 'string', messageId: 'string' } }
  ],
  publicEvents: [
    {
      event: 'chat:composer-insert',
      schema: { text: 'string', roomId: 'string?' },
      handler: (detail, ctx) => {
        ctx.storeActions?.set?.('composerInsert', { ...detail, ts: Date.now() })
      }
    },
    {
      event: 'chat:post-local-message',
      schema: { roomId: 'string', content: 'string', sourceExtId: 'string?', contentType: 'string?', cardData: 'string?', localSend: 'boolean?' },
      handler: async (detail, ctx) => {
        let cardData = null
        try { cardData = detail.cardData ? JSON.parse(detail.cardData) : null } catch {}
        const entry = ctx.chat?.addLocal
          ? await ctx.chat.addLocal(detail.roomId, detail.content, detail.sourceExtId ?? 'core.chat', {
              contentType: detail.contentType,
              cardData,
              localSend: detail.localSend === true
            })
          : {
              id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              roomId: detail.roomId,
              content: detail.content,
              sourceExtId: detail.sourceExtId ?? 'core.chat',
              createdAt: Date.now()
            }
        const current = ctx.storeActions?.get?.('localMessages') ?? []
        ctx.storeActions?.set?.('localMessages', [...current, entry])
      }
    }
  ],
  commands: [
    {
      name: 'roll',
      description: 'Roll dice (default 1 six-sided die)',
      args: [{ name: 'count', type: 'number', required: false, description: 'Number of dice (1-20)' }],
      handler: (_ctx, args) => {
        const raw = Number(args?.[0] ?? 1)
        const count = Number.isFinite(raw) ? Math.min(20, Math.max(1, Math.trunc(raw))) : 1
        const rolls = Array.from({ length: count }, () => Math.ceil(Math.random() * 6))
        return {
          type: 'local_message',
          content: count === 1 ? `You rolled a ${rolls[0]}` : `Rolled ${count} dice: ${rolls.join(', ')}`
        }
      }
    }
  ]
})
