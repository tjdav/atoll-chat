import { defineExtension } from '@atoll/extend'

/**
 * First-party Links curation extension (`core.links`).
 */
export default defineExtension({
  id: 'core.links',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Links',
  permissions: ['storage', 'network'],
  rail: {
    icon: { name: 'link' },
    order: 40,
    mobile: { placement: 'more' }
  },
  list: {
    route: 'links',
    title: 'Links',
    component: 'curation-links',
    scope: { roomId: 'string' }
  },
  detail: {
    route: 'link',
    title: 'Link',
    component: 'curation-link-detail',
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  settings: [
    {
      key: 'showPreviews',
      type: 'boolean',
      label: 'Show link previews',
      default: true
    }
  ],
  listens: [
    {
      event: 'chat:room-selected',
      handler: (detail, ctx) => {
        ctx.state.activeRoomId = detail.roomId
      }
    }
  ]
})
