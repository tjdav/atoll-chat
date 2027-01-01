import { expect, test } from '@playwright/test'

const screens = [
  {
    id: '4.1.1-login',
    path: '/4-1-1-login/',
    states: [
      { name: 'idle', ready: '[data-testid="submit"]' },
      { name: 'validating', ready: '[data-testid="submit"][disabled]' },
      { name: 'error', ready: 'text=Invalid username or password' },
      { name: 'rate-limited', ready: 'text=Too many attempts. Try again in 2 minutes.' },
      { name: 'network-error', ready: 'text=Could not reach the server. Check your connection.' }
    ]
  },
  {
    id: '4.1.2-register',
    path: '/4-1-2-register/',
    states: [
      { name: 'choose-own', ready: 'text=Create your account' },
      { name: 'invite-gate', ready: 'input[name="invite"]' },
      { name: 'generate-one', ready: 'text=Suggested usernames' },
      { name: 'altcha-loading', ready: 'text=Verifying...' },
      { name: 'altcha-ready', ready: "text=I'm not a robot" },
      { name: 'altcha-solved', ready: 'text=Verified' },
      { name: 'altcha-error', ready: 'text=Verification failed. Try again.' }
    ]
  },
  {
    id: '4.1.3-username-save',
    path: '/4-1-3-username-save/',
    states: [
      { name: 'pending', ready: 'text=Copy or download your username before continuing.' },
      { name: 'copied', ready: 'text=Copied' },
      { name: 'downloaded', ready: 'text=Downloaded' },
      { name: 'confirmed', ready: 'button[data-testid="continue"]:not([disabled])' },
      { name: 'confirm-error', ready: "text=That doesn't match. Check your saved file." }
    ]
  },
  {
    id: '4.1.4-recovery-codes',
    path: '/4-1-4-recovery-codes/',
    states: [
      { name: 'display', ready: 'text=Save your recovery codes' },
      { name: 'downloaded', ready: 'text=Downloaded' },
      { name: 'confirmed', ready: 'button[data-testid="continue"]:not([disabled])' },
      { name: 'confirm-error', ready: "text=Code doesn't match. Check your saved codes." }
    ]
  },
  {
    id: '4.1.5-recovery',
    path: '/4-1-5-recovery/',
    states: [
      { name: 'idle', ready: 'text=Recover your account' },
      { name: 'error', ready: 'text=Invalid username or recovery code' },
      { name: 'password-mismatch', ready: 'text=Passwords do not match' },
      { name: 'rate-limited', ready: 'text=Too many attempts. Try again in 2 minutes.' }
    ]
  },
  {
    id: '4.1.6-account',
    path: '/4-1-6-account/',
    states: [
      { name: 'disabled', ready: 'text=Account disabled' },
      { name: 'deleted', ready: 'text=Account deleted' }
    ]
  },
  {
    id: '4.1.7-instance-selection',
    path: '/4-1-7-instance-selection/',
    states: [
      { name: 'unconfigured', ready: 'text=Change chat location' },
      { name: 'invalid', ready: 'text=Enter a valid server domain or HTTPS address.' },
      { name: 'connecting', ready: '[data-testid="connect"][disabled]' },
      { name: 'switching', ready: 'text=Changing instance switches to a different local database.' },
      { name: 'offline', ready: 'text=Offline' }
    ]
  },
  {
    id: '4.2.1-shell',
    path: '/4-2-1-shell/',
    states: [
      { name: 'desktop', ready: '.app-shell' },
      { name: 'tablet', ready: '.app-shell' },
      { name: 'mobile-list', ready: '.app-shell' },
      { name: 'mobile-detail', ready: '.app-shell' }
    ]
  },
  {
    id: '4.2.2-conversation-list',
    path: '/4-2-2-conversation-list/',
    states: [
      { name: 'default', ready: 'text=Design Team' },
      { name: 'unread', ready: 'text=Design Team' },
      { name: 'active', ready: 'text=Design Team' },
      { name: 'muted', ready: 'text=Design Team' },
      { name: 'mention', ready: 'text=Design Team' },
      { name: 'typing', ready: 'text=Alice is typing…' },
      { name: 'draft', ready: 'text=Draft: check this out' },
      { name: 'mobile', ready: '[data-testid="primary-row"]' },
      { name: 'empty', ready: 'text=No chats yet' },
      { name: 'error', ready: "text=Couldn't load your chats" }
    ]
  },
  {
    id: '4.2.3-message-thread',
    path: '/4-2-3-message-thread/',
    states: [
      { name: 'populated', ready: 'text=Hi Alice' },
      { name: 'loading', ready: '.thread__skeleton' },
      { name: 'empty', ready: 'text=This is the beginning of the room.' },
      { name: 'mls-pending', ready: 'text=Setting up encryption…' },
      { name: 'error', ready: "text=Couldn't load messages" },
      { name: 'new-messages-divider', ready: 'text=New messages' },
      { name: 'scroll-to-bottom-fab', ready: '[data-testid="jump-latest"]' },
      { name: 'sending', ready: '[data-testid="own-bubble"]' },
      { name: 'failed', ready: '[data-testid="own-bubble"]' },
      { name: 'edited', ready: '[data-testid="own-bubble"]' },
      { name: 'read', ready: 'text=Read 2' },
      { name: 'tombstone', ready: 'text=This message was deleted.' },
      { name: 'local', ready: 'text=Only you can see this' }
    ]
  },
  {
    id: '4.2.4-composer',
    path: '/4-2-4-composer/',
    states: [
      { name: 'empty', ready: '[data-testid="message"]' },
      { name: 'has-text', ready: '[data-testid="message"]' },
      { name: 'reply-preview', ready: 'text=Replying to Alice' },
      { name: 'attachment-preview', ready: '[data-testid="caption"]' },
      { name: 'editing', ready: 'text=Editing message' },
      { name: 'sending', ready: '[data-testid="send"]' },
      { name: 'slash-open', ready: 'text=List every available command' }
    ]
  },
  {
    id: '4.3.1-attachment-picker',
    path: '/4-3-1-attachment-picker/',
    states: [
      { name: 'desktop', ready: '[data-testid="menu"]' },
      { name: 'mobile', ready: '[data-testid="camera"]' }
    ]
  },
  {
    id: '4.3.2-slash-palette',
    path: '/4-3-2-slash-palette/',
    states: [
      { name: 'open-unfiltered', ready: 'text=List every available command' },
      { name: 'filtering', ready: 'text=Showing matches for' },
      { name: 'no-matches', ready: 'text=No commands match' },
      { name: 'subcommand', ready: 'text=/roll d20' }
    ]
  },
  {
    id: '4.3.3-attachment-preview',
    path: '/4-3-3-attachment-preview/',
    states: [
      { name: 'pending', ready: 'text=Attachments (3 of 10)' },
      { name: 'transcoding', ready: 'text=Transcoding…' },
      { name: 'uploading', ready: 'text=Uploading…' },
      { name: 'ready', ready: 'button[data-testid="send"]:not([disabled])' },
      { name: 'failed', ready: 'text=Attachments (3 of 10)' },
      { name: 'send-disabled', ready: 'text=Waiting for uploads…' }
    ]
  },
  {
    id: '4.3.4-p2p-member-picker',
    path: '/4-3-4-p2p-member-picker/',
    states: [
      { name: 'idle', ready: 'text=Send file to specific members' },
      { name: 'offline-members', ready: 'text=member is offline and cannot receive this file.' }
    ]
  },
  {
    id: '4.4.1-context-menu',
    path: '/4-4-1-context-menu/',
    states: [
      { name: 'default', ready: '[data-testid="copy"]' },
      { name: 'own-message', ready: '[data-testid="edit"]' },
      { name: 'owner-moderation', ready: '[data-testid="remove"]' }
    ]
  },
  {
    id: '4.4.2-hover-bar',
    path: '/4-4-2-hover-bar/',
    states: [{ name: 'idle', ready: '[data-testid="react"]' }]
  },
  {
    id: '4.4.3-edit-history',
    path: '/4-4-3-edit-history/',
    states: [
      { name: 'desktop', ready: 'text=Edit history' },
      { name: 'mobile', ready: 'text=Edit history' }
    ]
  },
  {
    id: '4.4.4-reactions-picker',
    path: '/4-4-4-reactions-picker/',
    states: [{ name: 'idle', ready: '[data-testid="thumbs-up"]' }]
  },
  {
    id: '4.5.1-create-room',
    path: '/4-5-1-create-room/',
    states: [
      { name: 'step1-members', ready: '[data-testid="member-search"] input' },
      {
        name: 'step2-customize',
        action: async (page) => {
          await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
        },
        ready: 'ui-input[data-room-name] input'
      }
    ]
  },
  {
    id: '4.5.2-member-list',
    path: '/4-5-2-member-list/',
    states: [
      { name: 'populated', ready: '[data-testid="member-list"]' },
      { name: 'empty-search', ready: 'text=No members match that search.' }
    ]
  },
  {
    id: '4.5.3-invite',
    path: '/4-5-3-invite/',
    states: [
      { name: 'idle', ready: 'text=Invite to Design Team' },
      { name: 'copied', ready: 'text=Copied' },
      { name: 'regenerated', ready: 'text=Expires in 7 days (new link)' }
    ]
  },
  {
    id: '4.5.4-room-settings',
    path: '/4-5-4-room-settings/',
    states: [
      { name: 'profile', ready: 'text=Design Team' },
      { name: 'customize', ready: 'text=Customize chat' },
      { name: 'members', ready: 'text=Members' },
      { name: 'notifications', ready: 'text=Notifications' },
      { name: 'privacy', ready: 'text=Privacy' },
      { name: 'media-storage', ready: 'text=Media & storage' },
      { name: 'retention-limits', ready: 'text=Retention & limits' },
      { name: 'moderation', ready: 'text=Moderation' },
      { name: 'danger-zone', ready: 'text=Danger zone' },
      { name: 'leave-room', ready: 'text=Leave room' },
      { name: '1-to-1-variant', ready: 'text=This conversation' },
      { name: 'tablet', ready: 'text=Design Team' }
    ]
  },
  {
    id: '4.5.5-nicknames',
    path: '/4-5-5-nicknames/',
    states: [{ name: 'idle', ready: 'text=Room nicknames' }]
  },
  {
    id: '4.5.6-transfer',
    path: '/4-5-6-transfer/',
    states: [
      { name: 'initiate', ready: 'text=Transfer ownership' },
      { name: 'waiting-owner', ready: 'text=Waiting for Bob Chen to accept…' },
      { name: 'received-recipient', ready: "text=You've been asked to own this room" },
      { name: 'accepted-toast', ready: 'text=Ownership transferred' },
      { name: 'cancelled-toast', ready: 'text=Transfer cancelled' }
    ]
  },
  {
    id: '4.5.7-delete-room',
    path: '/4-5-7-delete-room/',
    states: [
      { name: 'idle', ready: 'text=Delete room' },
      { name: 'confirm-enabled', ready: 'button[data-testid="delete"]:not([disabled])' }
    ]
  },
  {
    id: '4.6.1-media-grid',
    path: '/4-6-1-media-grid/',
    states: [
      { name: 'populated', ready: '.media-tiles' },
      { name: 'empty', ready: 'text=No media yet' },
      { name: 'video-hover-preview', ready: '.media-tile[data-preview="true"]' }
    ]
  },
  {
    id: '4.6.2-documents',
    path: '/4-6-2-documents/',
    states: [
      { name: 'populated', ready: 'text=roadmap-v2.pdf' },
      { name: 'empty', ready: 'text=No documents yet' }
    ]
  },
  {
    id: '4.6.3-links',
    path: '/4-6-3-links/',
    states: [
      { name: 'populated', ready: 'text=Coralite — Isomorphic Web Components' },
      { name: 'empty', ready: 'text=No links yet' }
    ]
  },
  {
    id: '4.6.4-media-viewer',
    path: '/4-6-4-media-viewer/',
    states: [
      { name: 'image', ready: '[data-testid="media"]' },
      { name: 'video', ready: 'text=VIDEO' },
      { name: 'thumbnail-strip', ready: '.media-viewer__thumb' },
      { name: 'zoomed', ready: '[data-media="zoomed"]' }
    ]
  },
  {
    id: '4.6.5-document-detail',
    path: '/4-6-5-document-detail/',
    states: [
      { name: 'pdf', ready: 'text=PDF READER' },
      { name: 'image', ready: 'text=IMAGE PREVIEW' },
      { name: 'code', ready: 'text=const route' },
      { name: 'file-card', ready: 'text=assets.zip' }
    ]
  },
  {
    id: '4.6.6-link-detail',
    path: '/4-6-6-link-detail/',
    states: [
      { name: 'with-og-image', ready: '[data-testid="open"]' },
      { name: 'placeholder', ready: '.link-detail__hero--placeholder' }
    ]
  },
  {
    id: '4.7.1-pre-call',
    path: '/4-7-1-pre-call/',
    states: [
      { name: 'voice', ready: 'text=Voice call' },
      { name: 'video', ready: 'text=Video call' },
      { name: 'self-view', ready: '.precall-self' }
    ]
  },
  {
    id: '4.7.2-incoming-call',
    path: '/4-7-2-incoming-call/',
    states: [
      { name: 'voice', ready: 'text=Incoming voice call' },
      { name: 'video', ready: 'text=Incoming video call' },
      { name: 'group', ready: 'text=Alice Morgan + 3 others', action: async (page) => {
        await page.locator('calls-incoming').evaluate((el) => { el.roomMemberCount = 4 })
      } },
      { name: 'busy', ready: 'text=Connecting…', action: async (page) => {
        await page.locator('calls-incoming').evaluate((el) => { el.busy = true })
      } },
      { name: 'error', ready: "text=Couldn't accept the call. Try again.", action: async (page) => {
        await page.locator('calls-incoming').evaluate((el) => { el.error = "Couldn't accept the call. Try again." })
      } },
      { name: 'timeout', ready: 'text=Auto-declined after 30s' }
    ]
  },
  {
    id: '4.7.3-in-call',
    path: '/4-7-3-in-call/',
    states: [
      { name: 'voice-1to1', ready: '.incall[data-call="voice-1to1"]' },
      { name: 'voice-group', ready: '.incall[data-call="voice-group"]' },
      { name: 'video-1to1', ready: '.incall[data-call="video-1to1"]' },
      { name: 'video-group-grid', ready: '.incall[data-call="video-group-grid"]' },
      { name: 'video-group-focus', ready: '.incall[data-call="video-group-focus"]' },
      { name: 'controls-faded', ready: '.incall[data-call="controls-faded"]' }
    ]
  },
  {
    id: '4.7.4-pip',
    path: '/4-7-4-pip/',
    states: [
      { name: 'desktop-window', ready: '[data-testid="pip"]' },
      { name: 'mobile-native', ready: '.pip-window--mobile' }
    ]
  },
  {
    id: '4.7.5-call-history',
    path: '/4-7-5-call-history/',
    states: [
      { name: 'populated', ready: 'text=Design Team' },
      { name: 'empty', ready: 'text=No calls yet' }
    ]
  },
  {
    id: '4.8.1-session-list',
    path: '/4-8-1-session-list/',
    states: [
      { name: 'populated', ready: 'text=The Lounge' },
      { name: 'empty', ready: 'text=No sessions yet' }
    ]
  },
  {
    id: '4.8.2-session-create',
    path: '/4-8-2-session-create/',
    states: [
      { name: 'idle', ready: 'text=New session' },
      { name: 'disclosure-expanded', ready: 'text=Session signaling is encrypted' }
    ]
  },
  {
    id: '4.8.3-session-strip',
    path: '/4-8-3-session-strip/',
    states: [
      { name: 'single', ready: 'text=The Lounge' },
      { name: 'multiple', ready: '[data-testid="join-second"]' }
    ]
  },
  {
    id: '4.8.4-session-bar',
    path: '/4-8-4-session-bar/',
    states: [
      { name: 'idle', ready: 'text=The Lounge' },
      { name: 'disclosure-expanded', ready: 'text=Session signaling is encrypted' }
    ]
  },
  {
    id: '4.8.5-session-full',
    path: '/4-8-5-session-full/',
    states: [
      { name: 'grid', ready: '.session-full[data-layout="grid"]' },
      { name: 'focus', ready: '.session-full[data-layout="focus"]' }
    ]
  },
  {
    id: '4.9.1-settings-shell',
    path: '/4-9-1-settings-shell/',
    states: [
      { name: 'desktop', ready: '.settings-shell[data-layout="desktop"]' },
      { name: 'tablet', ready: '.settings-shell[data-layout="tablet"]' },
      { name: 'mobile', ready: '.settings-shell[data-layout="mobile"]' }
    ]
  },
  {
    id: '4.9.2-account',
    path: '/4-9-2-account/',
    states: [{ name: 'default', ready: 'text=Account' }]
  },
  {
    id: '4.9.3-privacy',
    path: '/4-9-3-privacy/',
    states: [{ name: 'default', ready: 'text=Privacy' }]
  },
  {
    id: '4.9.4-notifications',
    path: '/4-9-4-notifications/',
    states: [{ name: 'default', ready: 'text=Notifications' }]
  },
  {
    id: '4.9.5-chats',
    path: '/4-9-5-chats/',
    states: [{ name: 'default', ready: 'text=Chats' }]
  },
  {
    id: '4.9.6-media-storage',
    path: '/4-9-6-media-storage/',
    states: [{ name: 'default', ready: 'text=Media & Storage' }]
  },
  {
    id: '4.9.7-transcription',
    path: '/4-9-7-transcription/',
    states: [{ name: 'default', ready: 'text=Transcription' }]
  },
  {
    id: '4.9.8-read-aloud',
    path: '/4-9-8-read-aloud/',
    states: [{ name: 'default', ready: 'text=Read Aloud' }]
  },
  {
    id: '4.9.9-calls',
    path: '/4-9-9-calls/',
    states: [{ name: 'default', ready: 'text=Calls' }]
  },
  {
    id: '4.9.10-appearance',
    path: '/4-9-10-appearance/',
    states: [{ name: 'default', ready: 'text=Appearance' }]
  },
  {
    id: '4.9.11-extensions',
    path: '/4-9-11-extensions/',
    states: [{ name: 'default', ready: 'text=Extensions' }]
  },
  {
    id: '4.9.12-sign-out',
    path: '/4-9-12-sign-out/',
    states: [{ name: 'default', ready: 'text=Sign out' }]
  },
  {
    id: '4.9-modal-profile-edit',
    path: '/4-9-modal-profile-edit/',
    states: [{ name: 'default', ready: 'text=Profile' }]
  },
  {
    id: '4.9-modal-password-change',
    path: '/4-9-modal-password-change/',
    states: [{ name: 'default', ready: 'text=Change password' }]
  },
  {
    id: '4.9-modal-recovery-codes-regenerate',
    path: '/4-9-modal-recovery-codes-regenerate/',
    states: [{ name: 'default', ready: 'text=Regenerate recovery codes' }]
  },
  {
    id: '4.9-modal-devices-list',
    path: '/4-9-modal-devices-list/',
    states: [{ name: 'default', ready: 'text=Devices' }]
  },
  {
    id: '4.9-modal-blocked-users',
    path: '/4-9-modal-blocked-users/',
    states: [{ name: 'default', ready: 'text=Blocked users' }]
  },
  {
    id: '4.9-modal-emergency-wipe',
    path: '/4-9-modal-emergency-wipe/',
    states: [{ name: 'default', ready: 'text=Emergency wipe' }]
  },
  {
    id: '4.9-modal-downloaded-modes',
    path: '/4-9-modal-downloaded-modes/',
    states: [{ name: 'default', ready: 'text=Downloaded modes' }]
  },
  {
    id: '4.9-modal-downloaded-voices',
    path: '/4-9-modal-downloaded-voices/',
    states: [{ name: 'default', ready: 'text=Downloaded voices' }]
  },
  {
    id: '4.9-modal-wallpaper-picker',
    path: '/4-9-modal-wallpaper-picker/',
    states: [{ name: 'default', ready: 'text=Wallpaper' }]
  },
  {
    id: '4.9-modal-logout-confirm',
    path: '/4-9-modal-logout-confirm/',
    states: [{ name: 'default', ready: 'text=Log out of Atoll Chat?' }]
  },
  {
    id: '4.9-modal-logout-clear-confirm',
    path: '/4-9-modal-logout-clear-confirm/',
    states: [{ name: 'default', ready: 'text=Clear all local data?' }]
  },
  {
    id: '4.9-modal-delete-account-confirm',
    path: '/4-9-modal-delete-account-confirm/',
    states: [{ name: 'default', ready: 'text=Delete account' }]
  },
  {
    id: '4.10.1-in-app-banner',
    path: '/4-10-1-in-app-banner/',
    states: [
      { name: 'message', ready: '[data-testid="banner"]' },
      { name: 'mention', ready: 'text=Alice mentioned you' },
      { name: 'call', ready: 'text=Incoming call' },
      { name: 'member-change', ready: 'text=Members updated' }
    ]
  },
  {
    id: '4.11.1-toast',
    path: '/4-11-1-toast/',
    states: [
      { name: 'success', ready: 'text=Message sent' },
      { name: 'error', ready: 'text=Could not send message' },
      { name: 'info', ready: 'text=Ownership transferred' }
    ]
  },
  {
    id: '4.12.2-overlays',
    path: '/4-12-2-overlays/',
    states: [
      { name: 'default', ready: 'text=Content that starts visible.' },
      {
        name: 'expanded',
        action: async (page) => {
          const trigger = page.locator('.ui-disclosure__trigger').first()
          await trigger.waitFor()
          await trigger.click()
        },
        ready: 'text=Hidden content revealed by the trigger.'
      }
    ]
  },
  {
    id: '4.12.3-media-player',
    path: '/4-12-3-media-player/',
    states: [{ name: 'default', ready: 'ui-media-player .ui-player__controls' }]
  },
  {
    id: '4.12.1-primitives',
    path: '/4-12-1-primitives/',
    states: [
      { name: 'default', ready: 'textarea' }
    ]
  },
  {
    id: '4.11.2-empty-state',
    path: '/4-11-2-empty-state/',
    states: [
      { name: 'blocked-users', ready: 'text=No blocked users' },
      { name: 'modes', ready: 'text=No modes downloaded' },
      { name: 'voices', ready: 'text=No voices downloaded' }
    ]
  },
  {
    id: '4.11.3-error-state',
    path: '/4-11-3-error-state/',
    states: [{ name: 'default', ready: '[data-testid="retry"]' }]
  },
  {
    id: '4.11.4-skeleton',
    path: '/4-11-4-skeleton/',
    states: [{ name: 'default', ready: '.skeleton-list' }]
  },
  {
    id: '4.11.4-spinner',
    path: '/4-11-4-spinner/',
    states: [{ name: 'default', ready: '.spinner-state__ring' }]
  },
  {
    id: '4.11.5-modal-nested',
    path: '/4-11-5-modal-nested/',
    states: [{ name: 'default', ready: 'text=Linked devices' }]
  },
  {
    id: '4.11.5-modal-drawer',
    path: '/4-11-5-modal-drawer/',
    states: [{ name: 'default', ready: 'text=Room settings' }]
  },
  {
    id: '4.11.5-modal-confirm',
    path: '/4-11-5-modal-confirm/',
    states: [{ name: 'default', ready: 'text=Delete room' }]
  },
  {
    id: '4.11.5-modal-form',
    path: '/4-11-5-modal-form/',
    states: [{ name: 'default', ready: 'text=Change password' }]
  },
  {
    id: '4.11.5-modal-list',
    path: '/4-11-5-modal-list/',
    states: [{ name: 'default', ready: 'text=Blocked users' }]
  },
  {
    id: '4.11.5-modal-info',
    path: '/4-11-5-modal-info/',
    states: [{ name: 'default', ready: 'text=Recovery codes' }]
  },
  {
    id: '4.11.5-modal-interrupt',
    path: '/4-11-5-modal-interrupt/',
    states: [{
      name: 'default',
      ready: 'text=Incoming call',
      // A decision modal: the scrim cannot dismiss it, it nudges instead.
      action: async (page) => {
        await page.locator('.ui-modal__scrim').click({ position: { x: 4, y: 4 } })
        await expect(page.locator('ui-modal .ui-modal')).toHaveAttribute('data-nudge', 'true')
      }
    }]
  },
  {
    id: '4.11.5-modal-picker',
    path: '/4-11-5-modal-picker/',
    states: [{ name: 'default', ready: 'text=Wallpaper' }]
  },
  {
    id: '4.11.5-modal-custom',
    path: '/4-11-5-modal-custom/',
    states: [{ name: 'default', ready: 'text=Custom surface' }]
  },
  {
    id: '4.11.4-progress-ring',
    path: '/4-11-4-progress-ring/',
    states: [{ name: 'default', ready: '[data-testid="progress-ring"]' }]
  }
]

for (const screen of screens) {
  for (const { name, ready, action } of screen.states ?? []) {
    test(`${screen.id} — ${name}`, async ({ page }, testInfo) => {
      await page.goto(`${screen.path}#${name}`)
      await page.evaluate(() => window.__coralite__?.lifecycle?.hydrated)
      if (action) await action(page)
      await expect(page.locator(ready).first()).toBeVisible()

      await page.screenshot({
        path: `screenshots/${screen.id}-${testInfo.project.name}-${name}.png`,
        fullPage: false,
        animations: 'disabled'
      })
    })
  }
}
