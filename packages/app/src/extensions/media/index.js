import { defineExtension } from '@atoll/extend'

/**
 * First-party Media curation extension (`core.media`).
 */
export default defineExtension({
  id: 'core.media',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Media',
  permissions: ['storage'],
  rail: {
    icon: { name: 'gallery' },
    order: 20,
    mobile: { placement: 'bottom', order: 2 }
  },
  list: {
    route: 'media',
    title: 'Media',
    component: 'curation-media-grid',
    scope: { roomId: 'string' }
  },
  detail: {
    route: 'media-viewer',
    title: 'Media viewer',
    component: 'curation-media-viewer',
    surfaces: ['panel', 'overlay'],
    defaultSurface: 'panel',
    back: 'auto',
    scope: { roomId: 'string' }
  },
  listens: [
    {
      event: 'chat:room-selected',
      handler: (detail, ctx) => {
        ctx.state.activeRoomId = detail.roomId
      }
    }
  ]
})
