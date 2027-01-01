import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'coralite'
import listsPlugin from 'coralite/plugins/lists'
import extensionPlugin from './src/plugins/extensions-plugin.js'
import { extensions } from './src/extensions/index.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const extensionComponents = [
  resolve(__dirname, 'src/components/auth/app-auth-login.html'),
  resolve(__dirname, 'src/components/auth/app-auth-register.html'),
  resolve(__dirname, 'src/components/auth/app-auth-recover.html'),
  resolve(__dirname, 'src/components/auth/app-link-device.html'),
  resolve(__dirname, 'src/components/auth/app-auth-username-save.html'),
  resolve(__dirname, 'src/components/auth/app-auth-recovery-codes.html'),
  resolve(__dirname, 'src/components/auth/app-auth-account-state.html'),
  resolve(__dirname, 'src/components/auth/app-auth-instance-modal.html'),
  resolve(__dirname, 'src/components/auth/app-auth-onboarding.html'),
  resolve(__dirname, 'src/components/shell/rail-host.html'),
  resolve(__dirname, 'src/components/shell/surface-host.html'),
  resolve(__dirname, 'src/components/shell/slot-host.html'),
  resolve(__dirname, 'src/components/shell/list-page-control.html'),
  resolve(__dirname, 'src/components/shell/extension-settings-section.html'),
  resolve(__dirname, 'src/components/bot/capsule-host.html'),
  resolve(__dirname, 'src/components/bot/capsule-surface-host.html'),
  resolve(__dirname, 'src/components/bot/bot-settings-form.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-detail-view.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-list.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-thread-view.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-header.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-message-body.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-emoji-picker.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-reaction-details.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-quick-reactions.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-voice-recorder.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-composer-bar.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-create.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-avatar-picker.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-settings-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-members-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-invite-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-nicknames-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-delete-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-room-transfer-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-edit-history-modal.html'),
  resolve(__dirname, 'src/extensions/chat/components/chat-share-target.html'),
  resolve(__dirname, 'src/extensions/chat/components/p2p-offers.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-nav-list.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-about.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-account.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-appearance.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-calls.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-voice.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-chats.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-extensions.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-instance.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-notifications.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-media.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-privacy.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-read-aloud.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-sign-out.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-section-transcription.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-detail-view.html'),
  resolve(__dirname, 'src/extensions/settings/components/instance-select-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-devices-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-blocked-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-passkeys-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-password-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-recovery-modal.html'),
  resolve(__dirname, 'src/extensions/settings/components/settings-delete-account-modal.html'),
  resolve(__dirname, 'src/extensions/profile/components/profile-edit-view.html'),
  resolve(__dirname, 'src/extensions/media/components/media-grid-view.html'),
  resolve(__dirname, 'src/extensions/media/components/media-viewer-panel.html'),
  resolve(__dirname, 'src/extensions/links/components/links-list-view.html'),
  resolve(__dirname, 'src/extensions/links/components/link-detail-view.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-history-view.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-in-call-view.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-in-call-settings.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-in-call-apps.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-pre-call-modal.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-incoming-modal.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-header-actions.html'),
  resolve(__dirname, 'src/extensions/calls/components/calls-pip-banner.html'),
  resolve(__dirname, 'src/extensions/calls/components/call-focus-view.html'),
  resolve(__dirname, 'src/extensions/calls/components/call-participant.html'),
  resolve(__dirname, 'src/extensions/calls/components/call-self-view.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-list-view.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-full-view.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-create-modal.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-close-modal.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-header-action.html'),
  resolve(__dirname, 'src/extensions/hangouts/components/hangouts-strip-banner.html'),
  resolve(__dirname, 'src/extensions/join/components/join-room-view.html'),
  resolve(__dirname, 'src/extensions/admin/components/admin-list.html'),
  resolve(__dirname, 'src/extensions/admin/components/admin-detail.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-list-view.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-detail-view.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-builder-modal.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-app-builder.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-room-grants-modal.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-capsule-preview-modal.html'),
  resolve(__dirname, 'src/extensions/bots/components/bots-capsule-surfaces-modal.html'),
  resolve(__dirname, 'src/extensions/operator-console/components/x-operator-console-list.html'),
  resolve(__dirname, 'src/extensions/operator-console/components/x-operator-console-detail.html')
]

import platformPlugin from './src/plugins/platform-plugin.js'
import storagePlugin from './src/plugins/storage-plugin.js'
import i18nPlugin from './src/plugins/i18n-plugin.js'
import { DEFAULT_LOCALE, LOCALES } from './src/locales/index.js'
import iconsPlugin from './src/plugins/icons-plugin.js'
import secureStoragePlugin from './src/plugins/secure-storage-plugin.js'
import capabilitiesPlugin from './src/plugins/capabilities-plugin.js'
import mediaPlugin from './src/plugins/media-plugin.js'
import authPlugin from './src/plugins/auth-plugin.js'
import storeActionsPlugin from './src/plugins/store-actions-plugin.js'
import routerPlugin from './src/plugins/router-plugin.js'
import floatingPlugin from './src/plugins/floating-plugin.js'
import lifecyclePlugin from './src/plugins/lifecycle-plugin.js'
import deepLinkPlugin from './src/plugins/deep-link-plugin.js'
import turnPlugin from './src/plugins/turn-plugin.js'
import biometricsPlugin from './src/plugins/biometrics-plugin.js'
import pickersPlugin from './src/plugins/pickers-plugin.js'
import syncPlugin from './src/plugins/sync-plugin.js'
import preferencesPlugin from './src/plugins/preferences-plugin.js'
import chatPlugin from './src/plugins/chat-plugin.js'
import socketPlugin from './src/plugins/socket-plugin.js'
import commandPlugin from './src/plugins/command-plugin.js'
import cryptoPlugin from './src/plugins/crypto-plugin.js'
import outboxPlugin from './src/plugins/outbox-plugin.js'
import transcriptionPlugin from './src/plugins/transcription-plugin.js'
import speechPlugin from './src/plugins/speech-plugin.js'
import voiceEnhancePlugin from './src/plugins/voice-enhance-plugin.js'
import callPlugin from './src/plugins/call-plugin.js'
import sessionPlugin from './src/plugins/session-plugin.js'
import p2pPlugin from './src/plugins/p2p-plugin.js'
import pushPlugin from './src/plugins/push-plugin.js'
import notificationRouterPlugin from './src/plugins/notification-router-plugin.js'
import ktPlugin from './src/plugins/kt-plugin.js'
import securityPlugin from './src/plugins/security-plugin.js'
import blockedPlugin from './src/plugins/blocked-plugin.js'
import settingsPlugin from './src/plugins/settings-plugin.js'
import botPlugin from './src/plugins/bot-plugin.js'
import capsulePlugin from './src/plugins/capsule-plugin.js'

export default defineConfig({
  output: './dist',
  components: '../ui/components',
  pages: './src/pages',
  public: './public',
  mode: process.env.CORALITE_MODE === 'testing' ? 'testing'
    : process.env.CORALITE_MODE === 'development' ? 'development' : 'production',
  server: { port: 3001 },
  // Global app state (Client Spec §1.6): one reactive store that survives
  // outlet swaps. lib/store/actions.js names the supported mutations.
  store: {
    user: null,
    composerEdit: null,
    composerInsert: null,
    composerReply: null,
    emojiSelected: null,
    stickerSelected: null,
    toast: null,
    localMessages: [],
    incomingShare: null,
    composerShare: null,
    capsuleDock: null
  },
  preserveTestId: true,
  compilerOptimizations: 'all',
  incremental: true,
  assets: [
    { src: '../ui/styles/tokens.css', dest: 'assets/css/tokens.css' },
    { src: '../ui/styles/base.css', dest: 'assets/css/base.css' },
    { src: '../ui/styles/floating.css', dest: 'assets/css/floating.css' }
  ],
  csp: {
    enabled: true,
    hashAlgorithm: 'sha256',
    injectMeta: true,
    externalScripts: false,
    externalStyles: false,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'", "'wasm-unsafe-eval'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'worker-src': ["'self'", 'blob:'],
      'media-src': ["'self'", 'blob:'],
      'img-src': ["'self'", 'data:', 'blob:', 'https:', process.env.S3_ORIGIN ?? 'https://storage.atoll.chat'],
      // Production web connects to the direct shared realtime endpoint
      // (wss://ws.atoll.chat) when advertised, so the deployment `_headers`
      // policy explicitly allows it; the built meta policy allows HTTPS/WSS
      // origins for native shells and user-selected instances.
      // Native shells (Capacitor/Tauri) talk to any user-selected HTTPS instance
      // and its WSS relay, so the built meta policy allows all HTTPS/WSS origins.
      // A development build may also talk to a local server or Sockudo on another
      // port, so only then allow local HTTP/WebSocket origins.
      'connect-src': [
        "'self'",
        'blob:',
        'https:',
        'wss:',
        process.env.S3_ORIGIN ?? 'https://storage.atoll.chat',
        ...(process.env.APP_ENV === 'production'
          ? []
          : ['http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*'])
      ]
    }
  },
  // All 39 canonical positions are registered in src/config/plugin-order.js.
  // See V2-00b / V2-00g.
  plugins: [
    listsPlugin(),
    platformPlugin(),
    storagePlugin(),
    i18nPlugin({ locales: LOCALES, defaultLocale: DEFAULT_LOCALE }),
    iconsPlugin(),
    secureStoragePlugin(),
    capabilitiesPlugin(),
    mediaPlugin(),
    authPlugin(),
    storeActionsPlugin(),
    routerPlugin(),
    floatingPlugin(),
    lifecyclePlugin(),
    deepLinkPlugin(),
    turnPlugin(),
    biometricsPlugin(),
    pickersPlugin(),
    syncPlugin(),
    preferencesPlugin(),
    chatPlugin(),
    socketPlugin(),
    commandPlugin(),
    cryptoPlugin(),
    outboxPlugin(),
    transcriptionPlugin(),
    speechPlugin(),
    voiceEnhancePlugin(),
    callPlugin(),
    sessionPlugin(),
    p2pPlugin(),
    pushPlugin(),
    notificationRouterPlugin(),
    ktPlugin(),
    botPlugin(),
    securityPlugin(),
    blockedPlugin(),
    settingsPlugin(),
    extensionPlugin({
      extensions,
      components: extensionComponents
    }),
    capsulePlugin()
  ]
})
