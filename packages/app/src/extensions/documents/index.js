import { defineExtension } from '@atoll/extend'

/**
 * First-party Documents curation extension (`core.documents`).
 */
export default defineExtension({
  id: 'core.documents',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Documents',
  permissions: ['storage'],
  rail: {
    icon: { name: 'document-text' },
    order: 30,
    mobile: { placement: 'bottom', order: 3 }
  },
  list: {
    route: 'documents',
    title: 'Documents',
    component: 'curation-documents',
    scope: { roomId: 'string' }
  },
  detail: {
    route: 'document',
    title: 'Document',
    component: 'curation-document-detail',
    surfaces: ['panel'],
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
