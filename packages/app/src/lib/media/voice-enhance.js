/**
 * GigaEdge Enhance microphone pipeline.
 *
 * Owns microphone acquisition constraints, the GigaEdge Web SDK audio graph,
 * far-end AEC references, runtime feature updates, and every fallback path.
 * Callers receive one MediaStream-like handle that keeps the published audio
 * track stable across browser fallbacks.
 */

export const VOICE_ENHANCE_SCOPES = Object.freeze(['calls', 'sessions', 'recordings'])
export const VOICE_ENHANCE_VERSION = '1.0.0'
export const VOICE_ENHANCE_ROOT = `/vendor/gigaedge/v${VOICE_ENHANCE_VERSION}`
export const VOICE_ENHANCE_SDK_URL = `${VOICE_ENHANCE_ROOT}/package/dist/index.js`
export const VOICE_ENHANCE_PRELOAD_MANIFEST_URL = `${VOICE_ENHANCE_ROOT}/preload-manifest.json`
export const VOICE_ENHANCE_CACHE_NAME = 'gigaedge-assets-v1'

const LIVE_SCOPES = new Set(['calls', 'sessions'])
const QUALITY_MODEL = 'quality48'
const FAST_MODEL = 'fast8'

/** Normalizes a scope name used for settings and feature policy. */
export function normalizeVoiceEnhanceScope (scope) {
  const value = String(scope ?? '').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]*$/.test(value) ? value : 'calls'
}

/** Preferences key for a scope's persistent noise-cancellation toggle. */
export function voiceEnhanceSettingKey (scope) {
  return `app:voiceEnhance.${normalizeVoiceEnhanceScope(scope)}.noiseCancellation`
}

/** Preferences key for a scope's persistent echo-cancellation toggle. */
export function voiceEnhanceEchoSettingKey (scope) {
  return `app:voiceEnhance.${normalizeVoiceEnhanceScope(scope)}.echoCancellation`
}

/** GigaEdge feature set for a scope and current audio processing preferences. */
export function voiceEnhanceScopeFeatures (scope, noiseCancellation = true, echoCancellation = true) {
  const normalized = normalizeVoiceEnhanceScope(scope)
  return {
    normalization: true,
    echoCancellation: LIVE_SCOPES.has(normalized) && echoCancellation !== false,
    noiseCancellation: noiseCancellation ? QUALITY_MODEL : false
  }
}

/** Browser getUserMedia constraints for the enhanced or fallback path. */
export function microphoneConstraints ({ scope = 'calls', noiseCancellation = true, echoCancellation = true, enhanced = false } = {}) {
  if (enhanced) {
    return {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  }
  const normalized = normalizeVoiceEnhanceScope(scope)
  return {
    echoCancellation: LIVE_SCOPES.has(normalized) && echoCancellation !== false,
    noiseSuppression: Boolean(noiseCancellation),
    autoGainControl: true
  }
}

/** True when the browser exposes the Web Audio/Worker/WASM APIs GigaEdge needs. */
export function isVoiceEnhanceSupported (env = globalThis) {
  const AudioContextImpl = env?.AudioContext ?? env?.webkitAudioContext
  return typeof AudioContextImpl === 'function' &&
    typeof env?.AudioWorkletNode === 'function' &&
    typeof env?.Worker === 'function' &&
    typeof env?.WebAssembly?.instantiate === 'function'
}

function defaultSdkUrl () {
  try {
    if (globalThis.location?.href) {
      return new URL(VOICE_ENHANCE_SDK_URL, globalThis.location.href).href
    }
  } catch {
  }
  return VOICE_ENHANCE_SDK_URL
}

/** Loads the self-hosted ESM entry point of the pinned GigaEdge Web SDK. */
export function loadVoiceEnhanceSdk (url = defaultSdkUrl()) {
  return import(url)
}

/**
 * Fetches the staged SDK files into the shared cache for offline reuse.
 * Failures are non-fatal; the next enhanced session retries lazily.
 */
export async function preloadVoiceEnhanceAssets ({
  fetchImpl = globalThis.fetch,
  cachesImpl = globalThis.caches,
  cacheName = VOICE_ENHANCE_CACHE_NAME,
  manifestUrl = VOICE_ENHANCE_PRELOAD_MANIFEST_URL
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return false
  }
  let cache = null
  try {
    if (typeof cachesImpl?.open === 'function') {
      cache = await cachesImpl.open(cacheName)
    }
  } catch {
    cache = null
  }

  const fetchOne = async (url, { json = false } = {}) => {
    try {
      if (cache) {
        const cached = await cache.match(url)
        if (cached) {
          return json ? await cached.json() : true
        }
      }
      const response = await fetchImpl(url)
      if (!response?.ok) {
        return null
      }
      if (cache) {
        try {
          await cache.put(url, response.clone())
        } catch {
        }
      }
      if (json) {
        return await response.json()
      }
      try {
        await response.body?.cancel?.()
      } catch {
      }
      return true
    } catch {
      return null
    }
  }

  const manifest = await fetchOne(manifestUrl, { json: true })
  if (!manifest || !Array.isArray(manifest.urls)) {
    return false
  }
  const results = await Promise.all(manifest.urls.map((url) => fetchOne(url)))
  return results.every(Boolean)
}

async function applyTrackConstraints (track, constraints) {
  if (!track || typeof track.applyConstraints !== 'function') {
    return false
  }
  try {
    await track.applyConstraints(constraints)
    return true
  } catch {
    return false
  }
}

function replaceAudioTrack (stream, oldTrack, nextTrack, MediaStreamCtor) {
  if (stream && typeof stream.removeTrack === 'function' && typeof stream.addTrack === 'function') {
    try {
      stream.removeTrack(oldTrack)
    } catch {
    }
    try {
      stream.addTrack(nextTrack)
    } catch {
    }
    return stream
  }
  if (typeof MediaStreamCtor === 'function') {
    const videoTracks = stream?.getVideoTracks?.() ?? []
    return new MediaStreamCtor([...videoTracks, nextTrack])
  }
  return stream
}

function trackSignature (stream) {
  const tracks = stream?.getAudioTracks?.() ?? []
  return tracks.map((track) => track?.id ?? '').join(',')
}

function stopTracks (stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try {
      track.stop?.()
    } catch {
    }
  }
}

function noOpHandle ({ stream = null, mediaState = 'no-device', error = null, errorName = null, noiseCancellation = true, echoCancellation = true, state = 'fallback' } = {}) {
  const handle = {
    stream,
    mediaState,
    error,
    errorName,
    state,
    noiseCancellation: Boolean(noiseCancellation),
    echoCancellation: Boolean(echoCancellation),
    usesAudioContext: false,
    async setNoiseCancellation (enabled) {
      handle.noiseCancellation = Boolean(enabled)
      return handle.noiseCancellation
    },
    async setEchoCancellation (enabled) {
      handle.echoCancellation = Boolean(enabled)
      return handle.echoCancellation
    },
    setReferences () {
    },
    dispose () {
      if (stream) {
        stopTracks(stream)
      }
    }
  }
  return handle
}

async function acquireFallbackStream ({
  rawStream,
  rawAudioTrack,
  mediaDevices,
  scope,
  noiseCancellation,
  echoCancellation = true,
  MediaStreamCtor
}) {
  const constraints = microphoneConstraints({
    scope,
    noiseCancellation,
    echoCancellation,
    enhanced: false
  })
  let activeTrack = rawAudioTrack
  let outputStream = rawStream
  let extraStream = null
  const applied = await applyTrackConstraints(activeTrack, constraints)
  if (!applied && typeof mediaDevices?.getUserMedia === 'function') {
    try {
      const media = await mediaDevices.getUserMedia({
        audio: constraints,
        video: false
      })
      const nextTrack = media?.getAudioTracks?.()[0] ?? null
      if (nextTrack) {
        extraStream = media
        outputStream = replaceAudioTrack(rawStream, activeTrack, nextTrack, MediaStreamCtor)
        try {
          activeTrack?.stop?.()
        } catch {
        }
        activeTrack = nextTrack
      }
    } catch {
    }
  }
  return {
    outputStream,
    activeTrack,
    extraStream
  }
}

function createFallbackHandle ({
  outputStream,
  rawStream,
  activeTrack,
  extraStream,
  mediaDevices,
  scope,
  noiseCancellation,
  echoCancellation = true,
  MediaStreamCtor
}) {
  let track = activeTrack
  let currentNoise = Boolean(noiseCancellation)
  let currentEcho = Boolean(echoCancellation)
  let disposed = false
  const ownedStreams = new Set([rawStream, outputStream, extraStream].filter(Boolean))

  const syncConstraints = async () => {
    const constraints = microphoneConstraints({
      scope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      enhanced: false
    })
    if (await applyTrackConstraints(track, constraints)) {
      return
    }
    if (typeof mediaDevices?.getUserMedia === 'function') {
      try {
        const media = await mediaDevices.getUserMedia({
          audio: constraints,
          video: false
        })
        const nextTrack = media?.getAudioTracks?.()[0] ?? null
        if (nextTrack) {
          ownedStreams.add(media)
          const nextOutput = replaceAudioTrack(handle.stream, track, nextTrack, MediaStreamCtor)
          if (nextOutput && nextOutput !== handle.stream) {
            ownedStreams.add(nextOutput)
            handle.stream = nextOutput
          }
          try {
            track?.stop?.()
          } catch {
          }
          track = nextTrack
        }
      } catch {
      }
    }
  }

  const handle = {
    stream: outputStream,
    mediaState: 'live',
    error: null,
    errorName: null,
    state: 'fallback',
    noiseCancellation: currentNoise,
    echoCancellation: currentEcho,
    usesAudioContext: false,
    async setNoiseCancellation (enabled) {
      const next = Boolean(enabled)
      currentNoise = next
      handle.noiseCancellation = next
      if (disposed) {
        return next
      }
      await syncConstraints()
      return next
    },
    async setEchoCancellation (enabled) {
      const next = Boolean(enabled)
      currentEcho = next
      handle.echoCancellation = next
      if (disposed) {
        return next
      }
      await syncConstraints()
      return next
    },
    setReferences () {
    },
    dispose () {
      if (disposed) {
        return
      }
      disposed = true
      for (const stream of ownedStreams) {
        stopTracks(stream)
      }
      try {
        track?.stop?.()
      } catch {
      }
    }
  }
  return handle
}

/**
 * Acquires the microphone and builds the GigaEdge processing graph.
 *
 * @param {{
 *   scope?: string,
 *   audio?: boolean,
 *   video?: boolean | object,
 *   videoConstraints?: boolean | object,
 *   mediaDevices?: object,
 *   noiseCancellation?: boolean,
 *   echoCancellation?: boolean,
 *   references?: object[],
 *   audioContext?: object | null,
 *   env?: object,
 *   loadSdk?: (() => Promise<any>) | null,
 *   logger?: object
 * }} [options]
 */
export async function acquireEnhancedMedia ({
  scope = 'calls',
  audio = true,
  video = false,
  videoConstraints,
  mediaDevices = globalThis.navigator?.mediaDevices,
  noiseCancellation = true,
  echoCancellation = true,
  references = [],
  audioContext = null,
  env = globalThis,
  loadSdk = null,
  logger = globalThis.console
} = {}) {
  const normalizedScope = normalizeVoiceEnhanceScope(scope)
  let currentNoise = Boolean(noiseCancellation)
  let currentEcho = Boolean(echoCancellation)
  if (typeof mediaDevices?.getUserMedia !== 'function') {
    return noOpHandle({
      mediaState: 'no-device',
      error: 'MediaDevices unavailable',
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho
    })
  }

  const videoOption = videoConstraints ?? video
  const canUseGigaEdge = audio && isVoiceEnhanceSupported(env) && audioContext
  let audioConstraint = false
  if (audio) {
    audioConstraint = microphoneConstraints({
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      enhanced: Boolean(canUseGigaEdge)
    })
  }

  let rawStream = null
  try {
    rawStream = await mediaDevices.getUserMedia({
      audio: audioConstraint,
      video: videoOption
    })
  } catch (error) {
    const name = error?.name ?? ''
    return noOpHandle({
      mediaState: name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'no-device',
      error: error?.message ?? name ?? 'Media unavailable',
      errorName: name || null,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho
    })
  }

  if (!audio || !canUseGigaEdge) {
    if (!audio) {
      return noOpHandle({
        stream: rawStream,
        mediaState: 'live',
        noiseCancellation: currentNoise,
        echoCancellation: currentEcho,
        state: 'bypass'
      })
    }
    const rawAudioTrack = rawStream?.getAudioTracks?.()[0] ?? null
    return createFallbackHandle({
      outputStream: rawStream,
      rawStream,
      activeTrack: rawAudioTrack,
      extraStream: null,
      mediaDevices,
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      MediaStreamCtor: env?.MediaStream ?? globalThis.MediaStream
    })
  }

  const rawAudioTrack = rawStream?.getAudioTracks?.()[0] ?? null
  if (!rawAudioTrack) {
    return createFallbackHandle({
      outputStream: rawStream,
      rawStream,
      activeTrack: null,
      extraStream: null,
      mediaDevices,
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      MediaStreamCtor: env?.MediaStream ?? globalThis.MediaStream
    })
  }

  let sourceNode = null
  let destinationNode = null
  let gigaEdgeNode = null
  let processedTrack = null
  let outputStream = rawStream
  let activeRawTrack = rawAudioTrack
  const rawStreams = new Set([rawStream])
  const rawTracks = new Set([rawAudioTrack])
  const referenceSources = new Map()
  let disposed = false
  let fellBack = false
  let model = currentNoise ? QUALITY_MODEL : null
  let switchingModel = false
  let state = 'enhanced'

  const cleanupGraphNodes = () => {
    for (const entry of referenceSources.values()) {
      try {
        entry.source.disconnect()
      } catch {
      }
    }
    referenceSources.clear()
    if (sourceNode) {
      try {
        sourceNode.disconnect()
      } catch {
      }
    }
    if (destinationNode) {
      try {
        destinationNode.disconnect()
      } catch {
      }
    }
    if (gigaEdgeNode) {
      try {
        gigaEdgeNode.disconnect()
      } catch {
      }
      try {
        gigaEdgeNode.destroy?.()
      } catch {
      }
    }
  }

  const setNodeFeatures = async (enabled, echo = currentEcho) => {
    const features = voiceEnhanceScopeFeatures(normalizedScope, enabled, echo)
    if (enabled) {
      features.noiseCancellation = model ?? QUALITY_MODEL
    }
    const result = await gigaEdgeNode.setFeatures(features)
    if (result instanceof Error) {
      throw result
    }
  }

  const maybeReconnectFallback = async () => {
    const browserConstraints = microphoneConstraints({
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      enhanced: false
    })
    try {
      sourceNode.disconnect(gigaEdgeNode)
    } catch {
      try {
        sourceNode.disconnect()
      } catch {
      }
    }
    if (await applyTrackConstraints(activeRawTrack, browserConstraints)) {
      sourceNode.connect(destinationNode)
      return
    }
    if (typeof mediaDevices.getUserMedia === 'function') {
      try {
        const media = await mediaDevices.getUserMedia({
          audio: browserConstraints,
          video: false
        })
        const nextTrack = media?.getAudioTracks?.()[0] ?? null
        if (nextTrack) {
          rawStreams.add(media)
          rawTracks.add(nextTrack)
          try {
            activeRawTrack?.stop?.()
          } catch {
          }
          activeRawTrack = nextTrack
          try {
            sourceNode.disconnect()
          } catch {
          }
          sourceNode = audioContext.createMediaStreamSource(media)
          sourceNode.connect(destinationNode)
          return
        }
      } catch {
      }
    }
    sourceNode.connect(destinationNode)
  }

  const fallbackToBrowser = async () => {
    if (disposed || fellBack) {
      return
    }
    fellBack = true
    state = 'fallback'
    if (handle) {
      handle.state = 'fallback'
    }
    if (gigaEdgeNode) {
      try {
        gigaEdgeNode.removeEventListener('low_performance', handleLowPerformance)
      } catch {
      }
    }
    for (const entry of referenceSources.values()) {
      try {
        entry.source.disconnect()
      } catch {
      }
    }
    referenceSources.clear()
    const oldNode = gigaEdgeNode
    gigaEdgeNode = null
    if (oldNode) {
      try {
        oldNode.disconnect()
      } catch {
      }
      try {
        oldNode.destroy?.()
      } catch {
      }
    }
    await maybeReconnectFallback()
  }

  const applyFellBackConstraints = async () => {
    const constraints = microphoneConstraints({
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      enhanced: false
    })
    if (!(await applyTrackConstraints(activeRawTrack, constraints)) && typeof mediaDevices.getUserMedia === 'function') {
      try {
        const media = await mediaDevices.getUserMedia({
          audio: constraints,
          video: false
        })
        const nextTrack = media?.getAudioTracks?.()[0] ?? null
        if (nextTrack) {
          rawStreams.add(media)
          rawTracks.add(nextTrack)
          try {
            activeRawTrack?.stop?.()
          } catch {
          }
          activeRawTrack = nextTrack
          try {
            sourceNode.disconnect()
          } catch {
          }
          sourceNode = audioContext.createMediaStreamSource(media)
          sourceNode.connect(destinationNode)
        }
      } catch {
      }
    }
  }

  const handleLowPerformance = () => {
    if (disposed || fellBack || switchingModel) {
      return
    }
    if (model === QUALITY_MODEL) {
      model = FAST_MODEL
      switchingModel = true
      void setNodeFeatures(currentNoise, currentEcho)
        .catch(() => fallbackToBrowser())
        .finally(() => {
          switchingModel = false
        })
      return
    }
    void fallbackToBrowser()
  }

  let handle = null
  try {
    const sdkModule = loadSdk ? await loadSdk() : await loadVoiceEnhanceSdk()
    const sdk = sdkModule.GigaEdgeEnhanceSDK.create(audioContext, { loggerVerbosity: 'silent' })
    const features = voiceEnhanceScopeFeatures(normalizedScope, currentNoise, currentEcho)
    gigaEdgeNode = await sdk.createAudioNode(features)
    if (!gigaEdgeNode || gigaEdgeNode instanceof Error || typeof gigaEdgeNode.connect !== 'function') {
      throw gigaEdgeNode instanceof Error ? gigaEdgeNode : new Error('GigaEdge node unavailable')
    }
    sourceNode = audioContext.createMediaStreamSource(rawStream)
    destinationNode = audioContext.createMediaStreamDestination()
    processedTrack = destinationNode.stream?.getAudioTracks?.()[0] ?? null
    if (!processedTrack) {
      throw new Error('Processed audio track unavailable')
    }
    sourceNode.connect(gigaEdgeNode, 0, 0)
    gigaEdgeNode.connect(destinationNode)
    outputStream = replaceAudioTrack(rawStream, rawAudioTrack, processedTrack, env?.MediaStream ?? globalThis.MediaStream)
    if (outputStream !== rawStream && outputStream) {
      rawStreams.add(outputStream)
    }
    gigaEdgeNode.addEventListener('low_performance', handleLowPerformance)
  } catch (error) {
    try {
      if (gigaEdgeNode) {
        gigaEdgeNode.destroy?.()
      }
    } catch {
    }
    cleanupGraphNodes()
    const fallback = await acquireFallbackStream({
      rawStream,
      rawAudioTrack,
      mediaDevices,
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      MediaStreamCtor: env?.MediaStream ?? globalThis.MediaStream
    })
    try {
      logger?.debug?.('[voice-enhance] GigaEdge unavailable, using browser processing', error)
    } catch {
    }
    return createFallbackHandle({
      outputStream: fallback.outputStream,
      rawStream,
      activeTrack: fallback.activeTrack,
      extraStream: fallback.extraStream,
      mediaDevices,
      scope: normalizedScope,
      noiseCancellation: currentNoise,
      echoCancellation: currentEcho,
      MediaStreamCtor: env?.MediaStream ?? globalThis.MediaStream
    })
  }

  const setReferences = (streams = []) => {
    if (disposed || fellBack || !gigaEdgeNode) {
      return
    }
    const next = new Set()
    for (const stream of Array.isArray(streams) ? streams : []) {
      if (stream) {
        next.add(stream)
      }
    }
    for (const [stream, entry] of [...referenceSources.entries()]) {
      const signature = trackSignature(stream)
      if (!next.has(stream) || !signature || entry.signature !== signature) {
        try {
          entry.source.disconnect()
        } catch {
        }
        referenceSources.delete(stream)
      }
    }
    for (const stream of next) {
      const signature = trackSignature(stream)
      if (!signature || referenceSources.has(stream)) {
        continue
      }
      try {
        const source = audioContext.createMediaStreamSource(stream)
        source.connect(gigaEdgeNode, 0, 1)
        referenceSources.set(stream, {
          source,
          signature
        })
      } catch {
      }
    }
  }

  handle = {
    stream: outputStream,
    mediaState: 'live',
    error: null,
    errorName: null,
    state,
    noiseCancellation: currentNoise,
    echoCancellation: currentEcho,
    usesAudioContext: true,
    async setNoiseCancellation (enabled) {
      const next = Boolean(enabled)
      currentNoise = next
      handle.noiseCancellation = next
      if (disposed) {
        return next
      }
      if (fellBack) {
        await applyFellBackConstraints()
        return next
      }
      if (next && !model) {
        model = QUALITY_MODEL
      }
      try {
        await setNodeFeatures(next, currentEcho)
      } catch {
        await fallbackToBrowser()
      }
      return next
    },
    async setEchoCancellation (enabled) {
      const next = Boolean(enabled)
      currentEcho = next
      handle.echoCancellation = next
      if (disposed) {
        return next
      }
      if (fellBack) {
        await applyFellBackConstraints()
        return next
      }
      try {
        await setNodeFeatures(currentNoise, next)
      } catch {
        await fallbackToBrowser()
      }
      return next
    },
    setReferences,
    dispose () {
      if (disposed) {
        return
      }
      disposed = true
      if (gigaEdgeNode) {
        try {
          gigaEdgeNode.removeEventListener('low_performance', handleLowPerformance)
        } catch {
        }
      }
      cleanupGraphNodes()
      for (const stream of rawStreams) {
        stopTracks(stream)
      }
      for (const track of rawTracks) {
        try {
          track.stop?.()
        } catch {
        }
      }
      try {
        processedTrack?.stop?.()
      } catch {
      }
      if (outputStream && outputStream !== rawStream) {
        stopTracks(outputStream)
      }
    }
  }
  setReferences(references)
  return handle
}
