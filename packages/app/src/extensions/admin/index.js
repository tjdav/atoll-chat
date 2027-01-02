import { defineExtension } from '@atoll/extend'

/**
 * First-party Operator Console / Admin extension (`core.admin`).
 * Canonical conditional-rail extension: visible only when the active user has admin privileges.
 */
export default defineExtension({
  id: 'core.admin',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Admin',
  permissions: [],
  rail: {
    icon: { name: 'shield-keyhole' },
    order: 95,
    placement: 'bottom',
    mobile: { placement: 'more' },
    visible: (ctx) => Boolean(ctx.$state?.get?.('user')?.isAdmin)
  },
  list: {
    route: 'admin',
    title: 'Admin',
    component: 'admin-list'
  },
  detail: {
    route: 'admin-section',
    title: 'Admin',
    component: 'admin-detail',
    surfaces: ['panel'],
    defaultSurface: 'panel',
    back: 'auto'
  }
})
