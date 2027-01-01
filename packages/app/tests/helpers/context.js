/**
 * Test wrapper that fills in the plugin services guaranteed by the real app
 * runtime so plugin unit tests can provide only the behaviours they exercise.
 */

const unsubscribe = () => () => {}

const inMemorySecureStorage = () => {
  const values = new Map()
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value)
      return value
    },
    delete: async (key) => values.delete(key),
    clear: async () => values.clear()
  }
}

const inMemoryStorage = () => {
  const meta = new Map()
  const metaRepo = {
    get: async (key) => meta.get(key) ?? null,
    set: async (key, value) => {
      meta.set(key, value)
      return value
    },
    remove: async (key) => meta.delete(key),
    all: async () => [...meta.entries()].map(([key, value]) => ({ key, value }))
  }
  const genericRepo = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined
      return async (...args) => {
        const name = String(prop)
        if (name === 'get' || name === 'getMany' || name === 'find') return null
        if (name.startsWith('list') || name.startsWith('all') || name === 'count') return []
        if (name.startsWith('count')) return 0
        if (name === 'all') return []
        return null
      }
    }
  })
  const repos = new Proxy({}, {
    get: (_target, prop) => genericRepo
  })
  const openSqlite = async () => ({
    meta: metaRepo,
    repos,
    driver: {
      exec: async () => {},
      all: async () => [],
      run: async () => ({ changes: 1 }),
      transaction: async (fn) => fn()
    },
    close: async () => {}
  })
  return {
    meta: metaRepo,
    openSqlite,
    openCuration: async () => null,
    open: openSqlite,
    repos: async () => repos,
    close: async () => {},
    remove: async () => {}
  }
}

const defaults = {
  config: {},
  auth: {
    session: () => null,
    onSessionChange: () => unsubscribe(),
    getToken: () => null,
    restoreToken: async () => null,
    boot: async () => null,
    revalidate: async () => null,
    refreshProfile: async () => null,
    loadAvatar: async () => '',
    deriveIdentityKey: async () => new Uint8Array(32),
    roomSecretsKey: () => new Uint8Array(32),
    mlsKeystoreKey: () => new Uint8Array(32),
    isAuthenticated: () => false,
    isOfflineSession: () => false
  },
  preferences: {
    get: () => null,
    set: () => Promise.resolve(),
    delete: () => Promise.resolve(),
    keys: () => [],
    subscribe: () => unsubscribe(),
    reload: async () => {},
    ready: async () => {}
  },
  lifecycle: {
    state: () => 'active',
    isForeground: () => true,
    currentState: () => 'foreground',
    onForeground: () => unsubscribe(),
    onBackground: () => unsubscribe(),
    onPause: () => unsubscribe(),
    onResume: () => unsubscribe(),
    backgroundedFor: () => 0,
    subscribe: () => unsubscribe()
  },
  socket: {
    connected: () => false,
    socketId: () => null,
    state: () => 'disconnected',
    connect: async () => {},
    disconnect: () => {},
    pause: () => {},
    resume: () => {},
    on: () => unsubscribe(),
    onReconnect: () => unsubscribe(),
    trigger: () => {},
    subscribeChannel: () => {},
    unsubscribeChannel: () => {},
    subscribeUser: () => {},
    subscribeRoom: () => {},
    reconnect: () => {}
  },
  sync: {
    status: () => 'idle',
    cursor: () => 0,
    sync: async () => ({}),
    onBotUpdate: () => unsubscribe(),
    onRoomsChange: () => unsubscribe(),
    onStarredChange: () => unsubscribe(),
    onReadStateChange: () => unsubscribe(),
    onPreferencesChange: () => unsubscribe(),
    onRoomOrderChange: () => unsubscribe(),
    subscribe: () => unsubscribe()
  },
  i18n: {
    locale: 'en',
    t: (key) => key,
    getLocale: () => 'en',
    isRtl: () => false,
    direction: () => 'ltr',
    availableLocales: () => ['en'],
    setLocale: () => false,
    subscribe: () => unsubscribe(),
    formatNumber: (value) => String(value),
    formatDate: (value) => String(value),
    formatRelativeTime: (value) => String(value)
  },
  router: {
    pathname: () => '/',
    getRoute: () => ({ rail: 'core.chat', list: null, detail: null, overlay: null, id: null, params: {} }),
    getActiveRail: () => 'core.chat',
    navigate: () => {},
    back: () => {},
    present: () => {},
    dismiss: () => {},
    subscribe: () => unsubscribe()
  },
  crypto: {
    ready: () => true,
    opaque: () => null,
    mls: () => ({
      engineKind: 'test',
      hasGroup: () => false,
      hasUser: async () => false,
      hasClient: async () => false,
      ensureGroup: async () => {},
      createGroup: async () => {},
      addMember: async () => {},
      removeMembers: async () => {},
      removeClient: async () => {},
      joinFromWelcome: async () => {},
      encryptMessage: async (_roomId, plaintext) => ({ ciphertext: plaintext, epoch: 1 }),
      decryptMessage: async (_roomId, wire) => ({ plaintext: String(wire) }),
      getEpoch: async () => 0,
      generateKeyPackage: async () => ({}),
      exportGroupState: () => null,
      deleteGroup: () => {}
    }),
    mlsSync: {
      ensureKeyPackages: async () => ({}),
      pollWelcomes: async () => [],
      restoreRoomGroup: async () => false,
      persistRoomGroup: async () => {},
      createRoomGroup: async () => {},
      processPendingAdds: async () => ({}),
      addMember: async () => ({}),
      replenish: async () => ({}),
      rotate: async () => ({})
    },
    sessions: () => null
  },
  outbox: {
    pending: () => 0,
    start: () => {},
    stop: () => {},
    enqueue: async () => ({ id: 'outbox_1' }),
    get: () => null,
    retry: async () => {},
    discard: async () => {},
    onEvent: () => unsubscribe(),
    flush: async () => {}
  },
  settings: {
    get: () => null,
    set: () => {},
    subscribe: () => unsubscribe(),
    list: () => []
  },
  capabilities: {
    get: async () => ({}),
    refresh: async () => ({}),
    clear: () => {}
  },
  platform: {
    name: 'web',
    runtime: 'web',
    isNative: false,
    category: () => 'desktop'
  },
  storeActions: {
    get: () => null,
    set: () => {},
    subscribe: () => unsubscribe()
  },
  notificationRouter: {
    show: () => {},
    route: () => null
  },
  call: {
    active: () => null,
    incoming: () => null,
    history: () => [],
    historyReady: async () => {},
    localStream: () => null,
    remoteStreams: () => [],
    peerStates: () => ({}),
    preCallDraft: () => null,
    onChange: () => unsubscribe(),
    stopRingtonePreview: () => {},
    previewRingtone: async () => {},
    loadServerHistory: async () => [],
    loadAllServerHistory: async () => [],
    switchCamera: async () => {},
    toggleSpeaker: () => false,
    toggleVideo: () => {},
    setMinimized: () => {},
    receiveIncoming: () => {}
  },
  blocked: {
    list: () => [],
    isBlocked: () => false,
    ready: async () => {},
    remove: async () => {},
    add: async () => {},
    onChange: () => unsubscribe()
  },
  biometrics: {
    available: async () => false,
    verify: async () => false,
    enroll: async () => false
  },
  speech: {
    voices: () => [],
    availability: () => 'unavailable',
    ready: async () => 'unavailable',
    available: async () => false,
    onAvailabilityChange: () => unsubscribe(),
    onVoicesChange: () => unsubscribe(),
    refreshVoices: async () => [],
    speaking: () => false,
    speak: async () => false,
    stop: () => {},
    getModelInfo: async () => null,
    downloadModel: async () => null,
    deleteModel: async () => false
  },
  voiceEnhance: {
    scopes: () => ['calls', 'sessions', 'recordings'],
    isSupported: () => false,
    isNoiseCancellationEnabled: () => true,
    setNoiseCancellation: () => true,
    subscribe: () => unsubscribe(),
    isEchoCancellationEnabled: () => true,
    setEchoCancellation: () => true,
    subscribeEcho: () => unsubscribe(),
    preload: async () => false,
    prime: () => null,
    acquire: async () => ({
      stream: null,
      mediaState: 'no-device',
      error: 'MediaDevices unavailable',
      errorName: null,
      state: 'fallback',
      noiseCancellation: true,
      echoCancellation: true,
      usesAudioContext: false,
      setNoiseCancellation: async () => true,
      setEchoCancellation: async () => true,
      setReferences: () => {},
      dispose: () => {}
    })
  },
  floating: {
    open: () => [],
    openSurface: () => {},
    close: () => {},
    closeSurface: () => {},
    toggle: () => {},
    subscribe: () => unsubscribe()
  },
  bot: {
    enabled: async () => false,
    api: undefined,
    isOperatorOf: async () => false,
    listOperatorBots: async () => [],
    listQueue: async () => [],
    getQueueEntry: async () => null,
    respondQueue: async () => null,
    respondOperatorQueue: async () => null,
    getBot: async () => null,
    getBotPreferences: async () => null,
    botPreferences: async () => null,
    getPublisherKeys: async () => [],
    publishRoomPublisherKey: async () => null,
    ensureRoomPublisherKey: async () => {},
    decryptSurfaceState: async () => null,
    ensureUserEncryptionKey: async () => ({ secretKey: new Uint8Array(32), publicKey: new Uint8Array(32) }),
    listRoomSurfaces: async () => [],
    onSurfaceUpdated: () => unsubscribe(),
    createOperatorConsole: async () => null,
    openOperatorPayload: async () => null,
    sealOperatorResponse: async () => null,
    operatorClient: {},
    onReconnect: () => unsubscribe(),
    subscribeQueueHints: () => unsubscribe(),
    subscribeInboxHints: () => unsubscribe(),
    listRoomBots: async () => [],
    waitForBotCommandResult: async () => ({ result: null }),
    decryptCapsuleAsset: async () => ({ bytes: new Uint8Array() }),
    decryptCapsuleAssetBytes: async () => new Uint8Array()
  },
  capsule: {
    enabled: async () => false,
    createSurfaceStateCache: async () => ({}),
    mergeSurfaceSnapshot: () => null,
    validateSource: () => ({ valid: false, errors: [] }),
    mount: () => ({ mounted: false, error: 'unavailable' }),
    fetchManifest: async () => null,
    fetchSurfaceState: async () => null,
    validateEvent: () => true,
    createActionBridge: () => ({}),
    createAssetResolver: () => ({}),
    parseAssetRef: () => null
  },
  command: {
    list: () => [],
    register: () => {},
    unregister: () => {},
    execute: async () => ({ type: 'none' })
  },
  media: {
    processAttachment: async (file, opts) => {
      const { processAttachment } = await import('../../src/lib/media/pipeline.js')
      return processAttachment(file, opts)
    },
    extractMetadataThumbnails: async () => [],
    extractMetadataThumbnail: async () => null,
    extractPoster: async () => null,
    generateThumbnail: async () => null,
    transcodeVideo: async (source, preset, options) => {
      const { transcodeVideo } = await import('../../src/lib/media/transcode/video.js')
      return transcodeVideo(source, preset, options)
    },
    capabilities: () => ({ webCodecs: false })
  },
  extensions: {
    registry: {},
    runtime: null,
    get: () => null,
    list: () => [],
    byRailOrder: () => [],
    ownerOfRoute: () => null,
    resolveRoute: () => null,
    size: () => 0,
    activate: async () => {},
    deactivate: async () => {},
    isActive: () => false,
    emit: () => {},
    getSlotFillers: () => [],
    registerMount: () => {},
    updateScope: () => {},
    bindComponent: () => {},
    createCtxFor: () => ({})
  },
  chat: {
    updateRoomMetadata: async () => null,
    refreshRoomMetadata: async () => null,
    roomMetadata: async () => null,
    roomTitle: (_roomId, metadata) => metadata?.name ?? '',
    cachedRoomName: async () => null,
    listNicknames: async () => [],
    listPeerNames: async () => ({}),
    listRooms: async () => [],
    listCachedRooms: async () => [],
    roomRole: () => null,
    mutedRooms: () => [],
    userAvatar: async () => '',
    onUserAvatarChange: () => () => {},
    roomPublisherKey: async () => null,
    shareRoomKey: async () => false,
    attachmentPreviewUrl: () => null,
    loadAttachmentPreview: async () => null,
    downloadAttachmentThumbnail: async () => null,
    attachmentThumbnailPreviewUrl: () => null,
    downloadAttachment: async () => null,
    addLocal: async (roomId, content, sourceExtId = 'core.chat', options = {}) => ({
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      roomId,
      content,
      sourceExtId,
      contentType: options.contentType ?? null,
      cardData: options.cardData ?? null,
      localSend: options.localSend === true,
      createdAt: Date.now()
    }),
    listLocal: async () => [],
    updateLocal: async () => null,
    repairRoomNames: async () => {}
  },
  push: {
    supported: () => false,
    status: async () => null,
    init: async () => {},
    subscribe: async () => null,
    unsubscribe: async () => {}
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function mergeInto(target, base) {
  for (const [key, value] of Object.entries(base)) {
    if (!Object.hasOwn(target, key)) target[key] = value
  }
  return target
}

export function testContext(overrides = {}) {
  const ctx = overrides
  for (const [name, service] of Object.entries(defaults)) {
    if (!Object.hasOwn(ctx, name) || ctx[name] == null) {
      ctx[name] = isPlainObject(service) ? { ...service } : service
      continue
    }
    if (isPlainObject(service) && isPlainObject(ctx[name])) {
      mergeInto(ctx[name], service)
    }
  }
  const freshServices = {
    secureStorage: inMemorySecureStorage(),
    storage: inMemoryStorage()
  }
  for (const [name, fresh] of Object.entries(freshServices)) {
    if (!Object.hasOwn(ctx, name) || ctx[name] == null) ctx[name] = fresh
    else if (isPlainObject(ctx[name])) mergeInto(ctx[name], fresh)
  }
  return ctx
}
