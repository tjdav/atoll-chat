# Phase K — Comms (Calls and Sessions)

**File:** `spec/phases/11-phase-k-comms.md`
**Tasks:** 11
**Purpose:** Build the full voice and video calling system plus the persistent-session system (voice rooms, watch-together, etc.). WebRTC mesh transport, TURN integration, pre-call preview, incoming call UI, four in-call screen variants, minimized PiP, call history, native CallKit (iOS), native ConnectionService (Android), and the full session UI. When Phase K closes, the app can call and join sessions across all six platforms with first-class mobile calling.
**Dependencies:** Phase J merged. Chat, messaging features, and attachments complete. Phase G wrappers exist with all native plugin packages installed but not wired.

---

## 1. Phase outcome

When Phase K is done:

1. **1:1 voice call** — user A taps the phone icon in the room header. Pre-call preview opens (voice default, camera off, mic on). A confirms. B's device shows an incoming call (full-screen if foreground, CallKit/ConnectionService banner if backgrounded). B accepts. Both enter the in-call screen with mute/speaker/switch-to-video/minimize/end controls. Audio flows via WebRTC mesh with TURN fallback for NAT traversal.
2. **1:1 video call** — user B selects "Switch to video" from the voice call. Both sides exchange video tracks. Camera permissions are requested on first use. Remote video fills the screen; self-view appears as a draggable PiP. Turning video off resumes the profile-based layout.
3. **Group voice call** — user A starts a call in a group room. Multiple members join. Participant grid shows profiles with mic indicators and active speaker ring. Calls up to 6 participants work over mesh.
4. **Group video call** — same, with video tiles. Grid of up to 6, or focus view with filmstrip.
5. **Minimize** — the user minimizes an active call. On desktop: floating PiP window. On mobile: native PiP (iOS `AVPictureInPictureController`, Android `PictureInPictureParams`).
6. **Incoming call from background** — user is in a different app, receives a call, sees the native iOS CallKit UI (with Decline/Accept) or Android ConnectionService notification. Answering brings the app to foreground and joins the call.
7. **Call history** — every call (incoming/outgoing, voice/video, completed/missed) appears in the Calls tab. Tapping an entry starts a new call to the same room.
8. **Sessions** — persistent, named, room-scoped voice (or future extension-owned) rooms. Users create sessions from room settings, join them, see the roster, and see the in-session bar. Occupancy is ephemeral (server memory only). The confidentiality disclosure is present at creation and while in-session.

Screen sharing and background blur are **deferred to v1.1** (confirmed earlier). The transport layer is designed to accommodate an SFU later without changing the UI.

**The transport is pluggable.** v1 uses WebRTC mesh (`MeshTransport`). The UI, controls, and state machine are transport-agnostic. A future `SfuTransport` (LiveKit, Mediasoup, custom) drops in without UI changes.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — WebRTC capability report per platform. Confirms mesh viability, video codec availability, and any platform-specific quirks (iOS audio session, Android permissions).

From Phase C:

- **V2-01** — Auth (session token for API calls)
- **V2-02** — Storage (call history table)
- **V2-02a** — Platform detection (for camera permission UI)

From Phase D:

- **V2-11** — Floating controller (for PiP, pre-call preview)
- **V2-15a-d** — All primitives
- **V2-36b** — Socket (for signaling delivery)

From Phase F:

- **V2-49** — Messenger shell (rail, panels)
- **V2-44** — Conversation list (room data)
- **V2-45** — Message thread (for call system messages)
- **V2-47b** — Member management (permissions)

From Phase G:

- **V2-55** — Capacitor project (for CallKit, ConnectionService)
- **V2-56** — Tauri project (for desktop PiP)

From external:

- TURN server provisioned (confirmed earlier — already running)
- `POST /calls/turn-credentials` functional
- `POST /rooms/:id/calls/:call_id/join`, `/leave`, `/signal`, `/end` functional
- `GET /rooms/:id/calls` (call history) functional
- Session endpoints: `GET/POST/PATCH/DELETE /rooms/:id/sessions`, `/join`, `/leave`, `/heartbeat`, `/signal`, `/roster`
- Capabilities: `calling`, `call_max_participants`, `sessions_enabled`, `max_sessions_per_room`, `max_session_participants`, `session_types`
- VoIP push certificates (iOS, for CallKit)
- Android foreground service declarations (installed in Phase G)
- Apple Developer Program active (for CallKit entitlement and VoIP push)

From the earlier design decision:

- Mesh cap enforced at 6 participants (UI prevents starting/joining above cap)
- Server advertises `call_max_participants` but client caps at `min(6, server_max)` for mesh

---

## 3. Wave structure

**Wave 1** — Call foundation (3 tasks, parallel):

- V2-62 Call plugin (transport abstraction + mesh) — L
- V2-69 TURN credentials service — S
- V2-63 Call permissions flow — M

**Wave 2** — Call UI (4 tasks, parallel, depend on Wave 1):

- V2-64 Pre-call preview + incoming call UI — M
- V2-66 Video rendering components — M
- V2-68 Call history — S
- V2-72 Session UI — L

**Wave 3** — In-call screen (1 task, sequential):

- V2-65 In-call screen — L (depends on V2-64, V2-66)

**Wave 4** — Minimized call (1 task, sequential):

- V2-67 Minimized call + PiP — M (depends on V2-65)

**Wave 5** — Native integration (2 tasks, parallel):

- V2-70 iOS CallKit integration — L
- V2-71 Android ConnectionService integration — L

---

## 4. Wave 1 — Call foundation

---

### V2-69 TURN credentials service

**Size:** S
**Spec reference:** Client Spec §15.4 (TURN credentials), Server Spec §8.7.3

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── turn/
│   │       └── credentials.js           (fetch, cache, refresh)
│   └── plugins/
│       └── turn-plugin.js
```

**Requirements:**

1. **Purpose** — provide ICE server configuration for any WebRTC connection (calls, P2P file transfer). Not coupled to the call plugin.

2. **Fetch** — `POST /calls/turn-credentials` returns:
   ```json
   {
     "url": "turn:turn.example.com:3478",
     "username": "expiring-userid",
     "credential": "expiring-password",
     "ttl": 600
   }
   ```

3. **Cache** — cache credentials until 90% of TTL has elapsed:
   ```js
   class TurnCredentials {
     constructor() {
       this.cached = null
       this.expiresAt = 0
     }

     async get() {
       if (this.cached && Date.now() < this.expiresAt - (this.cached.ttl * 100)) {
         return this.toIceServers(this.cached)
       }
       const fresh = await this.fetchFresh()
       this.cached = fresh
       this.expiresAt = Date.now() + (fresh.ttl * 1000)
       return this.toIceServers(fresh)
     }

     toIceServers(creds) {
       return [
         { urls: creds.url, username: creds.username, credential: creds.credential },
         { urls: 'stun:stun.l.google.com:19302' }  // Public STUN for faster fallback
       ]
     }
   }
   ```

4. **Refresh on failure** — if a peer connection fails due to ICE error, clear the cache and fetch fresh credentials, then retry.

5. **Multiple TURN servers** — if the server returns multiple URLs (rare in v1), support the array. The current endpoint returns a single URL, but the schema could extend.

6. **CSP** — WebRTC uses UDP/TCP to the TURN server. CSP `connect-src` must include the TURN URL if the CSP is strict. Per Phase Q, this is configured.

7. **Plugin context:**
   ```js
   {
     turn: {
       getCredentials: () => Promise<RTCIceServer[]>,
       invalidate: () => void
     }
   }
   ```

8. **Register in `coralite.config.js`** after auth.

**Constraints:**

- Do not cache credentials across sessions. On logout, clear.
- Do not fetch credentials if `capabilities.calling === false`.
- Do not include credentials in logs.
- Do not use credentials after their TTL — refresh proactively.

**Acceptance criteria:**

1. `turn.getCredentials()` returns an array of ICE server configs.
2. Second call within TTL returns cached credentials (no network request).
3. After 90% of TTL, next call fetches fresh.
4. `turn.invalidate()` forces a fetch on next call.
5. On logout, cache is cleared.
6. No credentials in logs.

**Verification steps:**

```bash
pnpm test:batch comms --grep "turn credentials"
# Unit test: cache behavior with mocked time
```

**Out of scope:**

- Configuring the actual TURN server (operator's job, already provisioned)
- Relay-only mode (not used — TURN is fallback for direct connections)

**Notes for future readers:**

TURN credentials are ephemeral (short TTL) for security. Long-lived TURN credentials would let an attacker relay traffic indefinitely. The server issues short-lived credentials that the client uses for the duration of a call.

The 90% refresh threshold prevents last-second expiry. If TTL is 10 minutes, refresh at 9 minutes. A new call starting at minute 9:30 gets fresh credentials rather than failing.

TURN is shared between calls and P2P file transfer. That's why this is a standalone plugin, not part of the call plugin. Both callers fetch from the same cache.

The public STUN server (`stun.l.google.com`) is included as a fallback. STUN helps discover public IPs for direct peer connections; TURN is only used when direct fails. Adding STUN reduces TURN usage (saves bandwidth, improves latency).

---

### V2-62 Call plugin

**Size:** L
**Spec reference:** Client Spec §15.1 (Call model), §8.10 (Call signaling encryption), §15.4 (In-call)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── call/
│   │       ├── transport/
│   │       │   ├── interface.js         (CallTransport abstract contract)
│   │       │   └── mesh.js              (mesh implementation)
│   │       ├── state-machine.js         (call state transitions)
│   │       ├── signaling.js             (encrypt/decrypt signaling envelopes)
│   │       └── api.js                   (server endpoints)
│   └── plugins/
│       └── call-plugin.js
```

**Requirements:**

1. **CallTransport interface** — every transport implementation must satisfy this contract:

   ```js
   class CallTransport {
     async init(config) {}
     async join(roomId, callId) {}
     async leave() {}
     async addTrack(track) {}
     async removeTrack(track) {}
     async replaceTrack(oldTrack, newTrack) {}
     async setMuted(muted) {}

     onParticipantJoined(cb) {}
     onParticipantLeft(cb) {}
     onTrackAdded(cb) {}
     onTrackRemoved(cb) {}
     onConnectionStateChange(cb) {}
     onLocalTrack(cb) {}

     async getStats() {}
   }
   ```

   Callers (UI, session plugin) interact only through this interface. A future `SfuTransport` implements the same interface without changing UI code.

2. **MeshTransport implementation** — v1's only transport:

   - One `RTCPeerConnection` per remote participant
   - Local tracks added to all peer connections
   - Offer/answer exchange: the participant with the lower `user_id` initiates (per spec §6.24)
   - ICE candidates buffered until `setRemoteDescription` completes
   - TURN credentials from `turn.getCredentials()`

3. **Signaling flow** (per Client Spec §8.10 and §6.24):

   **Join:**
   1. `POST /rooms/:id/calls/:call_id/join` with `{ client_id }`
   2. Generate ephemeral X25519 keypair for the call
   3. Sign ephemeral pubkey with MLS identity private key
   4. Send ephemeral pubkey via `POST /rooms/:id/calls/:call_id/signal` with envelope
   5. Server relays on target's user channel as `call.signal`

   **Ephemeral key exchange:**
   - Initiate to all existing participants on join
   - Wait for all responses before distributing call key

   **Call key generation (initiator only):**
   - Generate random 32-byte call key
   - Encrypt to each participant's ephemeral pubkey via X25519 ECDH + HKDF-SHA256 + AES-256-GCM
   - Distribute as `call_key` signal_type

   **Signaling envelopes:**
   - Plaintext: `{ signal_type, payload }`
   - `signal_type` is one of: `offer`, `answer`, `ice`, `call_key`, `ephemeral_key`, `leave`
   - Encryption: AES-256-GCM with call key
   - Associated data: `call_id || sender_user_id || target_user_id`
   - Wire: `nonce || ciphertext || tag`, base64url

   ```js
   async function sendSignal(targetUserId, targetClientId, signalType, payload) {
     const envelope = await encryptSignalEnvelope({
       signalType, payload,
       callId: state.callId,
       senderUserId: auth.getSession().userId,
       targetUserId,
       callKey: state.callKey
     })
     await fetch(`/api/v1/rooms/${state.roomId}/calls/${state.callId}/signal`, {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       body: JSON.stringify({
         sender_client_id: state.clientId,
         target_user_id: targetUserId,
         target_client_id: targetClientId,
         envelope: bytesToBase64Url(envelope)
       })
     })
   }
   ```

4. **Key rotation** — rotate the call key on join and leave (per spec §6.24):

   - When a new participant joins: the remaining participant with the lowest `user_id` generates a new call key and distributes it
   - When a participant leaves: same
   - No rotation on re-negotiation (video on/off, mute)

5. **State machine:**

   ```
   idle → ringing (outgoing) → connecting → connected → ending → ended
   idle → incoming → connecting → connected → ending → ended
   connecting → failed → ended
   ```

   Transitions:
   - `startCall()` → `ringing`, server notified via `POST /calls/:id/join`
   - Remote accepts (received `answer` signal) → `connecting`
   - All peers ICE-connected → `connected`
   - `leave()` or remote end → `ending` → `ended`
   - ICE failure or timeout → `failed`

6. **Participant tracking** — maintain a local map:

   ```js
   state.participants = new Map()  // userId → { clientIds, joinedAt, tracks: Map }
   state.participants.set('u_alice', {
     clientIds: new Set(['client_1']),
     joinedAt: Date.now(),
     tracks: new Map([['video', MediaStreamTrack], ['audio', MediaStreamTrack]]),
     speaking: false
   })
   ```

   The speaking detection uses `AudioContext` + `AnalyserNode` per remote stream. Updates `speaking: true` when volume > threshold.

7. **Socket event handlers:**

   - `call.signal` (user channel) → route to signaling handler
   - `call.started` (room channel) → show "call in progress" indicator
   - `call.ended` (room channel) → cleanup if we're still in a call

8. **Call lifecycle API:**

   ```js
   {
     call: {
       start: ({ roomId, video }) => Promise<CallSession>,
       accept: (callId) => Promise<CallSession>,
       decline: (callId) => Promise<void>,
       end: () => Promise<void>,
       toggleMute: () => void,
       toggleVideo: () => Promise<void>,
       switchSpeaker: () => void,
       setVideoTrack: (track) => Promise<void>,
       setAudioTrack: (track) => Promise<void>,
       minimize: () => void,
       maximize: () => void,

       activeCall: () => CallSession | null,
       isMinimized: () => boolean,
       participants: () => Participant[]
     }
   }
   ```

9. **Capabilities check:**

   ```js
   client({ capabilities }) {
     if (!capabilities.has('calling')) {
       // Calls disabled on this server
       return
     }
   }
   ```

   The call button in the room header only shows if calls are enabled.

10. **Mesh cap enforcement:**

    ```js
    const maxParticipants = Math.min(6, capabilities.get().call_max_participants)
    if (state.participants.size >= maxParticipants) {
      toast(`This call has reached its participant limit (${maxParticipants}).`)
      return
    }
    ```

11. **Failure recovery:**

    - ICE failure → retry with fresh TURN credentials, up to 2 attempts
    - Signaling timeout (10s no answer) → fail the call, cleanup
    - WebSocket disconnect during call → socket reconnect triggers re-join
    - Server returns 404 (call ended) → cleanup locally

12. **Register plugin** in `coralite.config.js` after socket and turn.

**Constraints:**

- Do not hard-code mesh logic into the UI. Everything goes through the `CallTransport` interface.
- Do not expose `RTCPeerConnection` to callers. The transport owns it.
- Do not attempt to initiate a call if `capabilities.calling === false`.
- Do not exceed the mesh cap (6).
- Do not skip call key rotation on join/leave.
- Do not leak call keys or ephemeral private keys outside the plugin.

**Acceptance criteria:**

1. `call.start({ roomId, video: false })` initiates a call, transitions to `ringing`.
2. Remote receives `call.signal` with an `offer` envelope.
3. Remote accepts, transitions to `connected`.
4. Audio flows both ways.
5. `call.toggleVideo()` enables camera, both sides see video.
6. `call.end()` cleans up, ends the call for all participants.
7. Mesh cap enforced at 6.
8. Call key rotates on join (3rd participant joins, key changes).
9. Call key rotates on leave (2nd participant leaves, key changes).
10. ICE failure retries with fresh TURN credentials.
11. Signaling timeout fails the call after 10s.
12. Socket disconnect during call triggers re-join on reconnect.
13. `capabilities.calling === false` disables the call button.

**Verification steps:**

```bash
pnpm test:batch comms --grep "call plugin"
# Two-browser test:
#   - A starts call to B
#   - B accepts
#   - Audio flows (verify with fake mic)
#   - A ends call, both cleanup
# Three-browser test:
#   - mesh with 3 participants
#   - verify key rotation
```

**Out of scope:**

- UI (Waves 2-4)
- CallKit / ConnectionService (Wave 5)
- Screen sharing (v1.1)
- Background blur (v1.1)
- Group calls above 6 (SFU is future)

**Notes for future readers:**

The transport abstraction is the most important design choice in this phase. Bots, capsules, and future SFU integrations all need to work without touching UI code. `MeshTransport` is v1's only implementation, but the interface defines what an `SfuTransport` must do.

The signaling flow has one subtlety: call key distribution. The initiator generates a key, encrypts it to each participant's ephemeral pubkey, and distributes. This is a "star" pattern — the initiator is trusted to distribute the key fairly. Rotation on join/leave keeps the key current.

Rotation on join/leave is important for forward secrecy. If a participant leaves, they shouldn't be able to decrypt future signaling. Rotating the key ensures they can't. The rotation is initiated by the participant with the lowest `user_id` among remaining — a deterministic choice that prevents two participants racing to rotate.

The speaking detection is optional but improves UX (active speaker ring). It uses `AudioContext` on remote streams. `AudioContext` on a stream requires the stream to be a `MediaStream` with audio tracks — which it is.

Mesh cap at 6 is honest. 8-participant mesh is technically possible but the experience degrades badly. Better to cap at what works and offer a clear error than to pretend it scales.

The capabilities check means the call feature is gracefully absent on servers that don't support it. This is the same pattern as other features — feature detection at boot, no broken UI.

---

### V2-63 Call permissions flow

**Size:** M
**Spec reference:** Client Spec §15.2 (Pre-call preview), §19 (Cross-Platform)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── call/
│           └── permissions.js
```

**Requirements:**

1. **Permission categories:**
   - **Microphone:** required for any call (voice or video)
   - **Camera:** required only for video calls (or when switching to video mid-call)

2. **Platform-specific checks:**

   **Web:**
   ```js
   const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
   stream.getTracks().forEach(t => t.stop())
   ```

   **Capacitor (iOS/Android):**
   ```js
   import { Camera } from '@capacitor/camera'
   const micStatus = await Camera.checkPermissions()
   if (micStatus.microphone !== 'granted') {
     await Camera.requestPermissions({ permissions: ['microphone'] })
   }
   ```

   Note: Capacitor's Camera plugin exposes both camera and microphone permissions. Some apps use `@capacitor/microphone` (community) for finer control.

   **Tauri (desktop):**
   ```js
   // macOS/Windows handle permissions at the OS level on first getUserMedia call
   const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
   stream.getTracks().forEach(t => t.stop())
   ```

   The webview's `getUserMedia` triggers the OS permission prompt. No separate API needed.

3. **Permission request flow:**

   **Before call start:**
   ```js
   async function requestCallPermissions({ video }) {
     const permissions = { audio: true, video: !!video }
     
     if (platform.runtime === 'capacitor') {
       // Capacitor has pre-flight check
       const status = await checkCapacitorPermissions(permissions)
       if (!status.allGranted) {
         const result = await requestCapacitorPermissions(permissions)
         if (!result.allGranted) {
           throw new PermissionDeniedError('call_permission_denied')
         }
       }
     }
     
     // Acquire tracks (this triggers OS prompts if needed on all platforms)
     try {
       const stream = await navigator.mediaDevices.getUserMedia(permissions)
       return stream
     } catch (err) {
       if (err.name === 'NotAllowedError') {
         throw new PermissionDeniedError('call_permission_denied')
       }
       if (err.name === 'NotFoundError') {
         throw new PermissionDeniedError('call_device_not_found')
       }
       throw err
     }
   }
   ```

4. **Denied permission UX:**
   - Show a dialog: "Microphone access is required for calls."
   - Provide a "Open settings" action that deep-links to OS settings (Capacitor's `CapacitorApp.openUrl` or platform-specific deep link)
   - Cancel button returns to pre-call preview

5. **Capacitor-specific setting deep links:**

   **iOS:**
   ```js
   await CapacitorApp.openUrl({ url: 'app-settings:' })
   ```

   **Android:**
   ```js
   await CapacitorApp.openUrl({
     url: `package:${appId}`,
     android: { action: 'android.settings.APPLICATION_DETAILS_SETTINGS' }
   })
   ```

   The exact API depends on the installed `@capacitor/app` version. Implementer adapts.

6. **Re-prompt prevention** — once denied, don't auto-prompt again. Show the settings link instead. OS-level "denied" state persists.

7. **Audio session management (iOS)** — when acquiring a mic for a call on iOS, set the audio session category to `.playAndRecord` with mode `.voiceChat`:
   ```js
   if (platform.platform === 'ios' && platform.runtime === 'capacitor') {
     await AudioSession.setCategory({
       category: 'playAndRecord',
       mode: 'voiceChat',
       options: ['defaultToSpeaker', 'allowBluetooth']
     })
   }
   ```

   This is typically part of CallKit integration (V2-70) but happens before the call even starts. V2-63 sets the stage; V2-70 completes the integration.

   **Note:** audio session setup in v1 is handled by V2-70's CallKit integration. V2-63 focuses on the permission prompt UX and doesn't require native code.

8. **Permission state tracking** — cache permission state per session:
   ```js
   const permissionCache = new Map()
   async function hasPermission(kind) {
     if (permissionCache.has(kind)) return permissionCache.get(kind)
     const status = await checkPermission(kind)
     permissionCache.set(kind, status)
     return status
   }
   ```

9. **Battery impact warning** — for calls on mobile, show "Calls use battery" on first call in a session (once per session, dismissible).

10. **i18n keys:**
    - `call_permission_mic_required` — "Microphone access is required for calls."
    - `call_permission_camera_required` — "Camera access is required for video calls."
    - `call_permission_denied` — "Permission denied. Enable in system settings."
    - `call_permission_open_settings` — "Open settings"
    - `call_permission_cancel` — "Cancel"
    - `call_permission_device_missing` — "No microphone or camera found on this device."

**Constraints:**

- Do not request both permissions if only one is needed. Voice calls don't need camera.
- Do not re-prompt after denial. Show settings link instead.
- Do not proceed with the call if required permissions are denied.
- Do not request permissions outside of the call flow (e.g., no permission requests at app boot).

**Acceptance criteria:**

1. Voice call requests microphone only.
2. Video call requests microphone and camera.
3. Denied permission shows appropriate error dialog.
4. "Open settings" deep-links to OS settings (iOS, Android).
5. Second call in the session doesn't re-prompt if granted.
6. Missing device (no mic, no camera) shows appropriate error.
7. Pre-call preview shows permission status before starting.

**Verification steps:**

```bash
pnpm test:batch comms --grep "call permissions"
# Playwright (web): fake microphone via --use-fake-device-for-media-stream
# Mobile test: Simulator with permission denied, verify UX
```

**Out of scope:**

- CallKit audio session management (V2-70)
- ConnectionService audio routing (V2-71)
- Video permission requests during session join (session plugin handles separately)

**Notes for future readers:**

Permission UX is the first impression of calls for many users. If the app demands permissions without explanation, users deny them and have a bad first call.

The pattern here is: request at the moment of relevance (pre-call preview), explain what's needed and why, provide a path forward if denied.

iOS has a quirk: once denied, `getUserMedia` never prompts again for that session. The user must go to Settings. This is why the settings deep link is important.

Android is similar but has more granular control (per-app permission can be "asked every time"). The OS handles the prompt frequency; the app just requests.

Audio session category (`.playAndRecord` with `.voiceChat`) matters on iOS for routing audio through the speaker/earpiece correctly. Without it, audio can be routed to the wrong output (headphones when the user has none, earpiece for a video call where speaker is expected). V2-70's CallKit integration sets this up.

The `permissionCache` is per-session (in-memory). On app restart, permissions are re-checked. This is correct — permissions can change while the app is closed.

---

## 5. Wave 2 — Call UI

---

### V2-64 Pre-call preview and incoming call UI

**Size:** M
**Spec reference:** Client Spec §15.2 (Pre-call), §15.3 (Incoming call)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── call/
│           ├── pre-call-preview.html
│           ├── incoming-call-screen.html
│           └── call-avatar.html
```

**Requirements:**

1. **Pre-call preview** — shown when user taps the phone (voice) or camera (video) icon in the room header:

   ```html
   <template id="pre-call-preview">
     <div class="preview">
       <div class="preview-content">
         <call-avatar room-id="{{ roomId }}" size="xl"></call-avatar>
         <h2 class="preview-title">{{ roomName }}</h2>
         <p class="preview-subtitle">{{ subtitle }}</p>
       </div>
       <div class="preview-controls">
         <button ref="micBtn" class="control" data-active="{{ micActive }}" aria-label="{{ micLabel }}">
           <ui-icon name="{{ micIcon }}"></ui-icon>
         </button>
         <button ref="cameraBtn" class="control" data-active="{{ cameraActive }}" aria-label="{{ cameraLabel }}">
           <ui-icon name="{{ cameraIcon }}"></ui-icon>
         </button>
         <button ref="speakerBtn" class="control" data-active="{{ speakerActive }}" aria-label="{{ speakerLabel }}">
           <ui-icon name="{{ speakerIcon }}"></ui-icon>
         </button>
       </div>
       <div class="preview-actions">
         <ui-button ref="cancelBtn" label="{{ cancelLabel }}" variant="secondary"></ui-button>
         <ui-button ref="callBtn" label="{{ callLabel }}" variant="primary"></ui-button>
       </div>
     </div>
   </template>
   ```

   Behavior:
   - Default state: voice mode (camera off), mic on, speaker off (use earpiece on mobile, default speaker on desktop)
   - Tapping camera toggles video mode
   - Tapping mic toggles mute
   - Tapping speaker toggles speakerphone
   - Camera preview: if video mode and camera granted, show live self-view
   - Call button starts the call

   Layout: large centered card, blurred room background or solid surface.

2. **Live self-view (video mode)** — when video is enabled in pre-call:
   - Acquire camera stream
   - Show in a mirrored video element above the controls
   - Stop stream on cancel
   - Hand stream to call plugin on start

   ```js
   client({ state, refs, signal }) {
     async function updateSelfView() {
       if (state.cameraActive) {
         try {
           const stream = await requestCallPermissions({ video: true })
           state.localStream = stream
           refs('selfView').srcObject = stream
         } catch (err) {
           state.cameraActive = false
           showPermissionError(err)
         }
       } else {
         state.localStream?.getTracks().forEach(t => t.stop())
         state.localStream = null
         refs('selfView').srcObject = null
       }
     }
     observe('cameraActive', updateSelfView)
   }
   ```

3. **Incoming call screen** — full-screen overlay when a call arrives:
   ```html
   <template id="incoming-call-screen">
     <div class="incoming">
       <div class="incoming-info">
         <call-avatar room-id="{{ roomId }}" caller-user-id="{{ callerId }}" size="xl"></call-avatar>
         <h2 class="caller-name">{{ callerName }}</h2>
         <p class="caller-room">{{ roomName }}</p>
         <p class="call-type">{{ callTypeLabel }}</p>
       </div>
       <div class="incoming-actions">
         <button ref="declineBtn" class="decline" aria-label="{{ declineLabel }}">
           <ui-icon name="phone-down"></ui-icon>
         </button>
         <button ref="acceptBtn" class="accept" aria-label="{{ acceptLabel }}">
           <ui-icon name="{{ acceptIcon }}"></ui-icon>
         </button>
       </div>
       <button ref="messageBtn" class="message-reply">
         {{ messageLabel }}
       </button>
     </div>
   </template>
   ```

   Behavior:
   - Shown full-screen when foregrounded
   - Renders over the current view (uses `floating.open('modal', ...)` with a special "call-incoming" appearance)
   - Decline button ends the incoming call
   - Accept button joins the call
   - "Message" button sends a canned response to the room ("Can't talk right now") and declines

   On mobile, this is triggered by CallKit/ConnectionService (V2-70/V2-71) — the OS shows the UI, then the app accepts. The `<incoming-call-screen>` is a fallback for the case when the app is already foreground and CallKit defers to app UI.

4. **Ringtone** — play an audio ringtone on incoming call:
   ```js
   const ringtone = new Audio('/assets/sounds/ringtone.ogg')
   ringtone.loop = true
   ringtone.play()
   ```

   - Respects device silent mode (iOS: check `AudioSession`; Android: use notification channel with sound)
   - Vibrates on mobile (via `@capacitor/haptics` — Phase P wires this; V2-64 stubs)
   - Stops on accept, decline, or timeout (30s default)

5. **Timeout** — incoming call auto-declines after 30 seconds:
   ```js
   setTimeout(() => {
     if (state.incomingCall && !state.accepted) {
       declineIncoming()
     }
   }, 30000)
   ```

6. **Group call incoming** — for group calls, the display shows:
   - Room avatar (composite)
   - Room name
   - "{CallerName} is calling" or "{CallerName} started a call"
   - Participant count

7. **Deep link from notification** — clicking a call notification opens the app and shows the incoming call screen (or joins if accepted from notification).

8. **i18n keys:**
   - `precall_title` — "{roomName}"
   - `precall_subtitle` — "Voice call" or "Video call"
   - `precall_call` — "Call"
   - `precall_cancel` — "Cancel"
   - `precall_mic_on` — "Microphone on"
   - `precall_mic_off` — "Microphone off"
   - `precall_camera_on` — "Camera on"
   - `precall_camera_off` — "Camera off"
   - `precall_speaker_on` — "Speaker on"
   - `precall_speaker_off` — "Speaker off"
   - `incoming_accept` — "Accept"
   - `incoming_decline` — "Decline"
   - `incoming_message` — "Message"
   - `incoming_voice_call` — "Incoming voice call"
   - `incoming_video_call` — "Incoming video call"

**Constraints:**

- Do not start the call if permissions are denied.
- Do not request both mic and camera if the user only wants voice.
- Do not play ringtone if device is muted (iOS respects silent switch; Android uses notification channel settings).
- Do not lose the acquired camera stream if the user accepts — pass it to the call plugin.

**Acceptance criteria:**

1. Tapping phone icon in header opens pre-call preview in voice mode.
2. Tapping camera icon opens in video mode with self-view.
3. Toggle camera shows/hides self-view.
4. Call button starts the call with selected options.
5. Cancel dismisses preview and stops self-view.
6. Incoming call shows full-screen overlay.
7. Accept joins the call.
8. Decline ends the incoming call.
9. Timeout at 30s auto-declines.
10. Ringtone plays on incoming call.
11. Passes `@axe-core/playwright`.
12. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch comms --grep "pre-call preview"
# Playwright:
#   - click phone icon → assert preview
#   - toggle camera → assert self-view
#   - click call → assert call starts
#   - simulate incoming → assert overlay
```

**Out of scope:**

- CallKit's incoming call UI (V2-70)
- ConnectionService's notification (V2-71)
- Background blur on self-view (v1.1)
- Virtual backgrounds (v1.1)

**Notes for future readers:**

The pre-call preview exists for two reasons: to give the user a moment to configure (mic, camera, speaker) and to acquire permissions before the call starts (so the initial connection isn't delayed by permission prompts).

The live self-view in video mode is important UX. Users want to see what they look like before the call starts. Without it, they discover they're in poor lighting or have something stuck in their teeth mid-call.

The incoming call screen is a full-screen overlay because calls are urgent. A small banner would be missed. The Decline/Accept buttons are large and thumb-reachable on mobile.

The "Message" button is a small but thoughtful feature. It lets the user decline politely ("Can't talk right now") without ghosting. The message is sent as a regular room message.

Ringtone respects OS silent mode. On iOS, `AVAudioSession` with `.ambient` category (default) respects the silent switch. On Android, notification channels have their own sound settings. The client doesn't fight the OS.

Timeout at 30s is standard. Users who don't answer don't want the ringtone forever. 30s is long enough to notice, short enough to not be annoying.

---

### V2-66 Video rendering components

**Size:** M
**Spec reference:** Client Spec §15.4 (In-call screen), §15.5 (Minimized)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── call/
│           ├── call-participant.html       (one tile)
│           ├── call-self-view.html         (PiP self)
│           ├── call-focus-view.html        (main speaker + filmstrip)
│           └── call-participant-grid.html  (grid layout)
```

**Requirements:**

1. **`<call-participant>`** — one video or audio tile:

   ```html
   <template id="call-participant">
     <div class="participant" data-speaking="{{ speaking }}" data-video="{{ hasVideo }}">
       <video ref="video" autoplay playsinline muted="{{ muted }}"></video>
       <div class="audio-only" hidden="{{ hasVideo }}">
         <ui-profile user-id="{{ userId }}" size="lg"></ui-profile>
       </div>
       <div class="overlay">
         <span class="name">{{ displayName }}</span>
         <span class="mic-status" data-muted="{{ muted }}">
           <ui-icon name="{{ micIcon }}"></ui-icon>
         </span>
       </div>
     </div>
   </template>
   ```

   Attributes:
   - `user-id` — participant ID
   - `stream` — `MediaStream` (assigned via `refs('video').srcObject` in `client()`)
   - `has-video` — boolean, true if a video track is present
   - `muted` — boolean, whether the participant's mic is muted
   - `speaking` — boolean, computed from audio analysis
   - `display-name` — from chat plugin

   Speaking detection: passive audio analysis of the remote stream:
   ```js
   client({ refs, state, signal }) {
     if (!state.stream) return
     const audioTrack = state.stream.getAudioTracks()[0]
     if (!audioTrack) return

     const ctx = new AudioContext()
     const source = ctx.createMediaStreamSource(state.stream)
     const analyser = ctx.createAnalyser()
     analyser.fftSize = 512
     source.connect(analyser)
     const data = new Uint8Array(analyser.frequencyBinCount)

     let rafId
     const tick = () => {
       analyser.getByteFrequencyData(data)
       const avg = data.reduce((a, b) => a + b, 0) / data.length
       state.speaking = avg > 30  // threshold
       rafId = requestAnimationFrame(tick)
     }
     tick()

     signal.addEventListener('abort', () => {
       cancelAnimationFrame(rafId)
       ctx.close()
     })
   }
   ```

   The active speaker ring animates when `data-speaking="true"`.

2. **`<call-self-view>`** — draggable PiP for the local video:

   ```html
   <template id="call-self-view">
     <div class="self-view" ref="container">
       <video ref="video" autoplay playsinline muted></video>
       <button ref="expandBtn" class="expand" aria-label="Expand">↗</button>
     </div>
   </template>
   ```

   Behavior:
   - Local stream assigned to `refs('video').srcObject`
   - Draggable: pointer events update `transform: translate(x, y)`
   - Corner snapping: when released near a corner, snap to that corner
   - Expand button: swaps self-view and main view (self becomes full, remote becomes PiP)
   - Mirrored (`transform: scaleX(-1)`) for natural user perception

   Position is not persisted; it resets to bottom-right on each call.

3. **`<call-focus-view>`** — main view with filmstrip:

   ```html
   <template id="call-focus-view">
     <div class="focus">
       <call-participant ref="main" user-id="{{ mainUserId }}"></call-participant>
       <div class="filmstrip">
         <!-- Participant tiles rendered dynamically -->
       </div>
       <call-self-view ref="selfView"></call-self-view>
     </div>
   </template>
   ```

   Behavior:
   - Main tile shows the active speaker (or pinned participant)
   - Filmstrip at the top or side shows all participants (except main)
   - Clicking a filmstrip tile promotes it to main (pinning)
   - Auto-switch to active speaker when unpinned
   - Filmstrip scrolls horizontally if many participants

4. **`<call-participant-grid>`** — grid layout for group calls:

   ```html
   <template id="call-participant-grid">
     <div class="grid" data-count="{{ count }}">
       <!-- Participant tiles rendered dynamically -->
     </div>
   </template>
   ```

   Grid layouts:
   - 1: single tile, full size
   - 2: two equal columns
   - 3: 2 on top, 1 centered below (or 3 columns)
   - 4: 2×2
   - 5: 3 on top, 2 on bottom centered
   - 6: 3×2

   The self-view is overlaid as PiP in one corner, not part of the grid.

   Grid tiles use `aspect-ratio: 16/9` for video, `aspect-ratio: 1` for audio-only.

5. **Video track assignment** — for each remote participant:
   ```js
   const stream = new MediaStream([videoTrack, audioTrack])
   participantEl.setAttribute('user-id', userId)
   participantEl.setAttribute('has-video', 'true')
   participantEl.querySelector('video').srcObject = stream
   ```

   When a remote switches from video to voice (track removed), update the attribute and the component switches to audio-only display.

6. **Audio-only layout** — when a participant has no video:
   - Large `<ui-profile>` in the center
   - Speaking ring pulses when audio is detected
   - Mic status indicator
   - Name below the profile

7. **i18n keys:**
   - `call_muted` — "Muted"
   - `call_speaking` — "Speaking"
   - `call_expand_self` — "Expand self view"

**Constraints:**

- Do not render more than 6 participant tiles. Beyond that, show "+N more" (only relevant for group calls, but mesh caps at 6).
- Do not autoplay video without user consent — the call itself is the consent.
- Do not skip `playsinline` — without it, iOS tries to fullscreen the video.
- Do not skip `muted` on self-view — otherwise the user hears themselves.
- Do not attempt speaking detection without an audio track — silent tiles don't pulse.

**Acceptance criteria:**

1. Participant tile shows video when track present.
2. Participant tile shows profile when no video.
3. Speaking ring activates when participant speaks.
4. Muted indicator shows when participant is muted.
5. Self-view is draggable and snaps to corners.
6. Expand button swaps self-view and main view.
7. Grid layout adjusts based on participant count.
8. Focus view shows main speaker and filmstrip.
9. Pinning overrides active speaker.
10. Passes `@axe-core/playwright`.
11. Screenshots of all layouts at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch comms --grep "video rendering"
# Playwright with fake camera:
#   - start 1:1 video call
#   - assert self-view PiP
#   - assert remote participant tile
#   - start group call with 3 participants
#   - assert grid layout
```

**Out of scope:**

- Video filters or effects (v1.1)
- Virtual backgrounds (v1.1)
- Screen sharing (v1.1)
- Recording (not in spec)

**Notes for future readers:**

The `<call-participant>` component is the atomic unit of call rendering. Every other layout (focus, grid, filmstrip) is a composition of these.

The active speaker detection via audio analysis is a lightweight alternative to WebRTC's built-in audio levels. WebRTC's `getStats()` provides `audioLevel` per track but requires polling. Direct `AnalyserNode` analysis is real-time and simpler.

The self-view draggable behavior is optional but expected. Users want to move themselves out of the way when the remote participant's face is behind the PiP. Corner snapping makes it easy to park it.

The `<video>` element's `playsinline` attribute is critical on iOS. Without it, iOS Safari (and the WKWebView) tries to enter fullscreen on play — breaking the whole call UI.

The `muted` attribute on self-view is critical for correctness. Without it, the user hears their own mic as an echo, which is extremely unpleasant.

Speaking detection is optional. It improves UX (glowing ring) but isn't required for the call to work. If it fails on some platform, the call still functions.

---

### V2-68 Call history

**Size:** S
**Spec reference:** Client Spec §15.6 (Call history)

**Deliverables:**

```
packages/app/
├── src/
│   ├── extensions/
│   │   └── core.calls/
│   │       ├── index.js
│   │       └── list.html
│   └── components/
│       └── call/
│           └── call-history-row.html
```

**Requirements:**

1. **Extension registration** — `core.calls` is a rail extension:
   ```js
   {
     id: 'core.calls',
     label: 'Calls',
     rail: { icon: { name: 'phone' }, order: 20, mobile: { placement: 'bottom', order: 20 } },
     list: {
       route: 'calls',
       title: 'Calls',
       component: 'calls-list',
       actions: [
         { id: 'new', icon: 'add-circle', label: 'New call', onSelect: (ctx) => openCallPicker(ctx) }
       ]
     }
   }
   ```

2. **`<calls-list>`** — the list surface. Uses `lists.bind` with `virtual: 'window'`, `anchorTo: 'start'`, `groupBy` day.

   Data source: `GET /rooms/:id/calls` per room, merged across rooms and sorted by timestamp.

   ```js
   client({ state, refs, signal, lists }) {
     const callStore = lists.createStore({
       key: (c) => c.id,
       initial: []
     })

     lists.bind({
       container: refs('container'),
       store: callStore,
       signal,
       virtual: 'window',
       size: 72,
       anchorTo: 'start',
       groupBy: (c) => dayKey(c.started_at),
       createHeader: (label) => {
         const el = document.createElement('date-separator')
         el.setAttribute('label', label)
         return el
       },
       emptyState: () => {
         const el = document.createElement('empty-message')
         el.setAttribute('icon', 'phone')
         el.setAttribute('title', 'No calls yet')
         return el
       },
       onReachEnd: async () => {
         const page = await api.getMoreCalls({ cursor: state.nextCursor, signal })
         state.nextCursor = page.next_cursor
         return page.calls
       },
       create: (call) => {
         const el = document.createElement('call-history-row')
         el.setAttribute('call-id', call.id)
         el.setAttribute('room-id', call.room_id)
         el.setAttribute('initiator-id', call.initiator_id)
         el.setAttribute('call-type', call.call_type ?? 'voice')
         el.setAttribute('started-at', call.started_at)
         el.setAttribute('ended-at', call.ended_at ?? '')
         el.setAttribute('duration-seconds', String(call.duration_seconds ?? 0))
         return el
       }
     })

     const first = await api.getCalls({ limit: 50, signal })
     callStore.set(first.calls)
     state.nextCursor = first.next_cursor

     // Real-time updates
     socket.on('call.started', (e) => {
       callStore.prepend({ id: e.call_id, room_id: e.room_id, initiator_id: e.initiator_id, started_at: e.started_at, call_type: 'voice' })
     }, { signal })
     socket.on('call.ended', (e) => {
       callStore.update(e.call_id, { ended_at: e.ended_at, duration_seconds: e.duration_seconds })
     }, { signal })
   }
   ```

3. **`<call-history-row>`** — one call in the list:
   ```html
   <template id="call-history-row">
     <button class="row" ref="btn">
       <div class="row-avatar">
         <ui-profile-group hidden="{{ notGroup }}" users="{{ memberProfiles }}" max="2" size="md"></ui-profile-group>
         <ui-profile hidden="{{ isGroup }}" user-id="{{ initiatorId }}" size="md"></ui-profile>
       </div>
       <div class="row-content">
         <div class="row-top">
           <span class="row-name">{{ roomName }}</span>
           <span class="row-time">{{ timeLabel }}</span>
         </div>
         <div class="row-bottom">
           <ui-icon name="{{ directionIcon }}" size="xs" color="muted"></ui-icon>
           <span class="row-type">{{ callTypeLabel }}</span>
           <span class="row-duration" hidden="{{ noDuration }}">{{ durationLabel }}</span>
         </div>
       </div>
     </button>
   </template>
   ```

   - Direction icon: incoming (phone-down), outgoing (phone-up), missed (phone-missed) — determined by whether the current user was the initiator and whether the call ended before connecting.
   - Type: Voice / Video
   - Duration: "3m 42s" for completed, "Missed" for missed

4. **Tap to call back** — tapping a row starts a new call to that room:
   ```js
   client({ refs, signal, call }) {
     refs('btn').addEventListener('click', async () => {
       await call.start({ roomId: state.roomId, video: state.callType === 'video' })
     }, { signal })
   }
   ```

5. **Empty state** — "No calls yet" with an icon.

6. **Grouping** — group calls by day (Today, Yesterday, etc.) using `groupBy` dayKey.

7. **Filter** — a header filter for "Missed" only (optional, deferrable to v1.1). For v1, no filter.

8. **i18n keys:**
   - `calls_title` — "Calls"
   - `calls_empty` — "No calls yet"
   - `call_type_voice` — "Voice call"
   - `call_type_video` — "Video call"
   - `call_direction_incoming` — "Incoming"
   - `call_direction_outgoing` — "Outgoing"
   - `call_missed` — "Missed"
   - `call_duration` — "{minutes}m {seconds}s"

**Constraints:**

- Do not persist calls separately — server is source of truth.
- Do not show ended calls that the current user wasn't part of (server handles visibility).
- Do not paginate more than 200 calls per page.

**Acceptance criteria:**

1. Calls rail entry appears on desktop and mobile.
2. List shows all calls from all rooms, sorted by time.
3. Day separators render correctly.
4. Direction icon reflects incoming/outgoing/missed.
5. Duration shown for completed calls.
6. Missed calls show "Missed".
7. Tap starts a new call to that room.
8. Empty state when no calls.
9. Real-time updates via `call.started` and `call.ended`.
10. Passes `@axe-core/playwright`.
11. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch comms --grep "call history"
# Playwright:
#   - make a call → assert appears in history
#   - tap history row → assert new call starts
```

**Out of scope:**

- Filtering by missed (v1.1)
- Multi-select for bulk delete (v1.1)
- Call recordings (not in spec)

**Notes for future readers:**

Call history is not a log of the message thread — it's a separate rail surface. Calls are ephemeral events, not messages. Users want a separate view for "when did I last talk to Alice" that isn't cluttered with chat messages.

The `call.started` / `call.ended` events fire on the room channel. Every room member receives them, whether they participated or not. This means a room with 20 members would show all calls to the whole room, even those between two other members. This is per spec — "Call history is visible to room members" (§14.6).

The direction determination (incoming/outgoing/missed) requires checking:
- Did the current user initiate? (outgoing)
- If not, was the call still active when the user joined? (incoming)
- If not, was the call ended before the user joined? (missed)

For v1, simplify: if `initiator_id === currentUser.id` → outgoing; else if `duration_seconds > 0` → incoming; else → missed.

The "tap to call back" behavior is the primary use case. Users open call history to redial. One tap should start a new call, not open a detail view.

---

### V2-72 Session UI

**Size:** L
**Spec reference:** Client Spec §15.7 (Sessions), §15.8 (Session client behavior), §15.9 (Prohibitions), §15.13 (Confidentiality)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── session/
│   │       ├── state.js                 (session state machine)
│   │       ├── signaling.js             (session envelope)
│   │       ├── heartbeat.js             (15s heartbeat, disconnect detection)
│   │       └── api.js                   (endpoints)
│   └── components/
│       └── session/
│           ├── session-list.html
│           ├── session-card.html
│           ├── session-create.html
│           ├── session-roster.html
│           ├── session-strip.html       (active session bar above thread)
│           ├── session-bar.html         (in-session controls)
│           ├── session-full-view.html   (full-screen session UI)
│           └── session-confidentiality.html
```

**Requirements:**

1. **Session state machine:**

   ```
   idle → previewing → joining → connected → leaving → left
   connected → disconnected → rejoining → connected
   connected → error
   ```

   Previewing: pre-join check (mic permission, capacity, etc.)
   Joining: `POST /sessions/:id/join` in flight
   Connected: in the session, heartbeat running, media active
   Disconnected: heartbeat failures detected, rejoin prompt
   Error: fatal error (session deleted, feature disabled)

2. **Session signaling envelope** — per Client Spec §8.11:

   - Key derivation: `session_signal_key = HKDF-Expand(RMK, "session-signal-v1" || session_id, 32)`
   - Envelope plaintext: `{ session_id, sender_user_id, sender_client_id, signal_type, payload }`
   - Encryption: AES-256-GCM, 12-byte nonce
   - Signature: Ed25519 over `nonce || ciphertext || tag`
   - AAD: `session_id || sender_user_id || sender_client_id || (target_client_id or "")`
   - Wire: `signature(64) || nonce(12) || ciphertext || tag(16)`, base64url
   - Transmit: `{ sender_client_id, target_client_id, envelope }`

   ```js
   async function sendSessionSignal(sessionId, targetClientId, signalType, payload) {
     const rmk = await getRoomRMK(state.roomId)
     const signalKey = await hkdfExpand(rmk, concatUTF8('session-signal-v1', sessionId), 32)

     const envelopePlaintext = JSON.stringify({
       session_id: sessionId,
       sender_user_id: auth.getSession().userId,
       sender_client_id: crypto.getClientId(),
       signal_type: signalType,
       payload
     })

     const nonce = crypto.getRandomValues(new Uint8Array(12))
     const aad = concatUTF8(sessionId, auth.getSession().userId, crypto.getClientId(), targetClientId ?? '')
     const { ciphertext, tag } = await aesGcmEncryptWithTag(signalKey, nonce, envelopePlaintext, aad)

     const signature = await ed25519Sign(
       mlsIdentityPrivateKey,
       concat(nonce, ciphertext, tag)
     )

     const wire = concat(signature, nonce, ciphertext, tag)

     await fetch(`/api/v1/rooms/${state.roomId}/sessions/${sessionId}/signal`, {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       body: JSON.stringify({
         sender_client_id: crypto.getClientId(),
         target_client_id: targetClientId,
         envelope: bytesToBase64Url(wire)
       })
     })
   }
   ```

3. **Session list** — shows all sessions in the current room:

   Opened from headphones icon in room header. Renders in a floating sheet.

   ```html
   <template id="session-list">
     <div class="session-list">
       <div class="session-list-header">
         <h2>{{ title }}</h2>
         <ui-button ref="createBtn" label="{{ createLabel }}" variant="primary"></ui-button>
       </div>
       <div class="session-items" ref="container"></div>
       <empty-message
         hidden="{{ notEmpty }}"
         icon="headphones"
         title="{{ emptyTitle }}"
         body="{{ emptyBody }}"
       ></empty-message>
     </div>
   </template>
   ```

   Each `<session-card>` shows:
   - Session name (from encrypted metadata)
   - Icon (emoji or uploaded)
   - Participant count (from `session.occupancy` events)
   - Join button

4. **Session metadata** — name, icon, description, encrypted with `session_metadata_key = HKDF-Expand(RMK, "session-metadata-v1", 32)`:

   ```json
   {
     "schema_version": 1,
     "name": "The Lounge",
     "icon": "🌴",  // emoji or uploaded file_id
     "description": "Casual voice hangout"
   }
   ```

5. **`<session-create>`** — create/edit sheet:

   ```html
   <template id="session-create">
     <form ref="form" class="session-form">
       <h2>{{ title }}</h2>
       <auth-form-field name="name" label="{{ nameLabel }}" required></auth-form-field>
       <div class="icon-picker">
         <ui-button ref="emojiPickerBtn" label="{{ emojiLabel }}"></ui-button>
         <ui-button ref="uploadBtn" label="{{ uploadLabel }}"></ui-button>
       </div>
       <auth-form-field name="description" label="{{ descLabel }}" type="textarea"></auth-form-field>
       <ui-button ref="createBtn" type="submit" label="{{ submitLabel }}" variant="primary"></ui-button>
     </form>
   </template>
   ```

   On submit:
   1. Encrypt metadata with session metadata key
   2. `POST /rooms/:id/sessions` with `{ extension_id, session_type, metadata: base64url(encrypted) }`
   3. Server creates session, publishes `session.created` on room channel

6. **Session join flow:**

   1. `POST /rooms/:id/sessions/:session_id/join { client_id }`
   2. Server returns `{ ice_servers }` and roster with `{ user_id, client_ids }[]`
   3. Client opens a `CallTransport` (reuses V2-62's interface) with the session ID
   4. Client initiates WebRTC offers to all existing participants
   5. Existing participants answer
   6. Client sends `heartbeat` every 15s

7. **Heartbeat** — every 15s:
   ```js
   const heartbeatTimer = setInterval(async () => {
     try {
       await fetch(`/api/v1/rooms/${state.roomId}/sessions/${state.sessionId}/heartbeat`, {
         method: 'POST',
         headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
         body: JSON.stringify({ client_id: crypto.getClientId() })
       })
     } catch (err) {
       consecutiveFailures++
       if (consecutiveFailures >= 3) {
         transitionTo('disconnected')
       }
     }
   }, 15000)
   ```

   3 consecutive failures → treat as disconnected. Show rejoin button. No auto-rejoin.

8. **`<session-strip>`** — active session bar above the message thread:

   ```html
   <template id="session-strip">
     <div class="strip" hidden="{{ noActiveSessions }}">
       <div class="strip-icon">
         <ui-icon name="headphones"></ui-icon>
       </div>
       <div class="strip-content">
         <span class="strip-name">{{ sessionName }}</span>
         <span class="strip-count">{{ participantLabel }}</span>
       </div>
       <ui-button ref="joinBtn" label="{{ joinLabel }}" variant="primary"></ui-button>
     </div>
   </template>
   ```

   Shown when `state.activeSessions.length > 0` and the user hasn't joined. If multiple sessions are active, show a stacked/carousel view (or just the first, with a "more" link).

9. **`<session-bar>`** — in-session controls, replaces the strip when joined:

   ```html
   <template id="session-bar">
     <div class="bar">
       <span class="session-name">{{ name }}</span>
       <button ref="micBtn" class="control" data-active="{{ micActive }}">
         <ui-icon name="{{ micIcon }}"></ui-icon>
       </button>
       <button ref="speakerBtn" class="control" data-active="{{ speakerActive }}">
         <ui-icon name="{{ speakerIcon }}"></ui-icon>
       </button>
       <button ref="cameraBtn" class="control" data-active="{{ cameraActive }}">
         <ui-icon name="{{ cameraIcon }}"></ui-icon>
       </button>
       <button ref="expandBtn" class="control">{{ expandLabel }}</button>
       <button ref="leaveBtn" class="leave">{{ leaveLabel }}</button>
     </div>
   </template>
   ```

10. **`<session-full-view>`** — full-screen session UI:
    - Session name at the top
    - Participant grid (like group call)
    - Controls at the bottom (same as `<session-bar>` plus screen share when v1.1)
    - On desktop: opens as centered overlay
    - On mobile: full-screen sheet

11. **`<session-roster>`** — participant list:
    - Each participant: profile, display name, mute status
    - Current speaking participant highlighted
    - No join/leave history, just current occupants

    Fetched via `GET /rooms/:id/sessions/:session_id/roster` (gated on participation — non-participants get 403).

12. **Confidentiality disclosure** — `<session-confidentiality>`:

    ```html
    <template id="session-confidentiality">
      <details class="disclosure">
        <summary>{{ summaryLabel }}</summary>
        <p class="disclosure-body">{{ body }}</p>
      </details>
    </template>
    ```

    Exact text (per Client Spec §8.11, §15.13):

    > Session signaling is encrypted so the server cannot read it. It is not confidential from other participants — anyone in this session can decrypt any signal. If you would not share something with everyone in this session, do not send it through session signaling.

    Placement:
    - Session create sheet, in a collapsible "How this works" disclosure
    - Persistent `?` icon in in-session bar that opens the same disclosure

    Not in Settings, not in help articles, not elsewhere.

13. **Multi-device behavior** — a user may join a session from multiple devices:
    - Each device is a separate `client_id`
    - If device B opens the room and sees device A is in the session, show "You're in this session on another device"
    - Device B can call `POST /sessions/:id/leave { client_id: deviceA_clientId }` to leave on behalf of device A

14. **Prohibitions enforced** (per spec §15.9):
    - Do not cache roster beyond the session
    - Do not display identities to non-participants (counts only)
    - Do not log occupancy (no console logs, analytics, etc.)
    - Do not auto-rejoin (user must click rejoin)
    - Do not send notifications on session join
    - Do not put sessions in call history
    - Do not synthesize presence

15. **Session feature disabled** — if `capabilities.sessions_enabled === false`:
    - Headphones icon hidden
    - Session list shows "Sessions are disabled on this server"
    - Join/signal/heartbeat return 501 (server handles)

16. **i18n keys:**
    - `sessions_title` — "Sessions"
    - `session_create` — "New session"
    - `session_join` — "Join"
    - `session_leave` — "Leave"
    - `session_expand` — "Expand"
    - `session_collapse` — "Collapse"
    - `session_empty` — "No sessions yet. Create one to start a real-time space."
    - `session_participants` — "{count} people"
    - `session_name_label` — "Name"
    - `session_icon_label` — "Icon"
    - `session_description_label` — "Description (optional)"
    - `session_disconnected` — "Disconnected from session. Rejoin?"
    - `session_rejoin` — "Rejoin"
    - `session_disabled` — "Sessions are disabled on this server."
    - `session_confidentiality_summary` — "How this works"
    - `session_confidentiality_body` — (exact text above)
    - `session_other_device` — "You're in this session on another device"
    - `session_leave_other_device` — "Leave on other device"

17. **Register in `coralite.config.js`** after call plugin.

**Constraints:**

- Do not auto-rejoin after disconnect.
- Do not cache the roster.
- Do not log occupancy.
- Do not display identities to non-participants.
- Do not send notifications on session join.
- Do not put sessions in call history.
- Do not synthesize presence.
- Do not use plaintext signaling. All signaling goes through the encrypted envelope.
- Do not skip the confidentiality disclosure. It's required per spec.

**Acceptance criteria:**

1. Session list opens from room header.
2. Create session flow works.
3. Session joins with WebRTC mesh.
4. Heartbeat runs every 15s.
5. 3 consecutive heartbeat failures → disconnected state.
6. Rejoin button appears after disconnect.
7. No auto-rejoin.
8. Active strip shows when session has participants.
9. In-session bar shows when joined.
10. Full view opens on expand.
11. Roster shows current participants.
12. Confidentiality disclosure at creation and in-session.
13. Multi-device detection works.
14. Leave from other device works.
15. Passes `@axe-core/playwright`.
16. Screenshots of list, create, strip, bar, full view, confidentiality.

**Verification steps:**

```bash
pnpm test:batch comms --grep "sessions"
# Two-browser test:
#   - A creates session, B joins
#   - Both see each other's media
#   - A leaves, B sees roster updated
#   - Kill A's connection, 3 heartbeats fail, disconnected state
#   - Rejoin works
```

**Out of scope:**

- Watch-together or other session types (extension-owned; the UI is generic and works for any type when extensions declare them)
- Session recording
- Session transcripts

**Notes for future readers:**

Sessions are persistent voice rooms, distinct from calls. A call is a discrete event (start → talk → end). A session is a place (join → stay → leave). Users create a session once and join it repeatedly over days.

The confidentiality disclosure is a spec requirement, not a nice-to-have. Users must understand that session signaling is encrypted to the server but not between participants. This prevents users from sharing sensitive data in signaling that they wouldn't share in the room.

The heartbeat system is the source of truth for occupancy. Server occupancy is in-memory only; a client is "in" the session if its heartbeat is fresh. When the client stops heartbeating (disconnect, crash), the server removes it after 45s (3 missed heartbeats × 15s).

The prohibition against auto-rejoin is important UX. If the user is disconnected, they should choose to rejoin. Auto-rejoining could reconnect to a session they didn't want to be in, or join at an awkward moment.

The multi-device message is subtle but important. A user with two devices might be in a session on both without realizing it (each device is a separate `client_id`). The "you're in this session on another device" hint prevents confusion.

Session signaling uses a signed envelope (unlike call signaling, which is unsigned). This is because session signaling is shared among all participants — the signature proves the sender is who they claim to be, preventing a malicious participant from impersonating another.

The roster is gated on participation. A non-participant can see "3 people are in this session" (from `session.occupancy` events) but not who they are. Only participants can see the roster.

---

## 6. Wave 3 — In-call screen

---

### V2-65 In-call screen

**Size:** L
**Spec reference:** Client Spec §15.4 (In-call screen)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── call/
│           ├── call-screen.html          (root in-call UI, switches between variants)
│           ├── call-screen-voice-1on1.html
│           ├── call-screen-voice-group.html
│           ├── call-screen-video-1on1.html
│           ├── call-screen-video-group.html
│           └── call-controls.html
```

**Requirements:**

1. **`<call-screen>`** — root in-call UI. Renders full-screen (modal) when the call is active and not minimized.

   Determines variant based on participant count and video presence:
   ```js
   getters: {
     variant: ({ state }) => {
       const hasVideo = state.participants.some(p => p.tracks.has('video'))
       const isGroup = state.participants.size > 2
       if (isGroup && hasVideo) return 'video-group'
       if (isGroup && !hasVideo) return 'voice-group'
       if (hasVideo) return 'video-1on1'
       return 'voice-1on1'
     }
   }
   ```

   Renders the appropriate variant child.

2. **`<call-screen-voice-1on1>`** — profile-centric layout for two-person voice call:

   ```html
   <template id="call-screen-voice-1on1">
     <div class="screen voice-1on1">
       <div class="remote">
         <call-avatar user-id="{{ remoteUserId }}" size="xl"></call-avatar>
         <h2 class="remote-name">{{ remoteName }}</h2>
         <p class="call-status">{{ statusLabel }}</p>
         <p class="call-duration">{{ durationLabel }}</p>
       </div>
       <call-controls></call-controls>
     </div>
   </template>
   ```

   Layout:
   - Remote profile centered, huge
   - Name below
   - Call duration ticking every second
   - Status line ("Connecting...", "Connected", "Reconnecting...")
   - Controls at bottom

3. **`<call-screen-voice-group>`** — grid of profiles for group voice:

   ```html
   <template id="call-screen-voice-group">
     <div class="screen voice-group">
       <div class="participant-grid" data-count="{{ count }}">
         <!-- Participant profiles rendered dynamically -->
       </div>
       <call-controls></call-controls>
     </div>
   </template>
   ```

   Layout:
   - Grid of participant profiles (up to 9)
   - Each shows profile, name, mic status
   - Active speaker has a green ring
   - Controls at bottom

   Uses `<call-participant>` in audio-only mode (no video stream).

4. **`<call-screen-video-1on1>`** — remote full-screen, self PiP:

   ```html
   <template id="call-screen-video-1on1">
     <div class="screen video-1on1">
       <call-participant ref="remote" user-id="{{ remoteUserId }}"></call-participant>
       <call-self-view ref="selfView"></call-self-view>
       <call-controls></call-controls>
     </div>
   </template>
   ```

   Layout:
   - Remote video fills the screen (16:9 or object-fit cover)
   - Self-view PiP in a corner (draggable)
   - Controls at bottom (overlay on video)

5. **`<call-screen-video-group>`** — grid of video tiles:

   ```html
   <template id="call-screen-video-group">
     <div class="screen video-group">
       <call-focus-view hidden="{{ notFocused }}"></call-focus-view>
       <call-participant-grid hidden="{{ focused }}"></call-participant-grid>
       <call-self-view ref="selfView"></call-self-view>
       <call-controls></call-controls>
     </div>
   </template>
   ```

   Layout modes:
   - **Grid:** 2×2 to 3×2 grid of participants
   - **Focus:** active speaker large, others in filmstrip

   Toggle between modes via a button in controls.

   Self-view is PiP regardless of mode.

6. **`<call-controls>`** — shared controls for all variants:

   ```html
   <template id="call-controls">
     <div class="controls">
       <button ref="micBtn" data-active="{{ micActive }}" aria-label="{{ micLabel }}">
         <ui-icon name="{{ micIcon }}"></ui-icon>
       </button>
       <button ref="speakerBtn" data-active="{{ speakerActive }}" aria-label="{{ speakerLabel }}">
         <ui-icon name="{{ speakerIcon }}"></ui-icon>
       </button>
       <button ref="videoBtn" data-active="{{ videoActive }}" aria-label="{{ videoLabel }}">
         <ui-icon name="{{ videoIcon }}"></ui-icon>
       </button>
       <button ref="minimizeBtn" aria-label="{{ minimizeLabel }}">
         <ui-icon name="minimize"></ui-icon>
       </button>
       <button ref="endBtn" aria-label="{{ endLabel }}" class="end">
         <ui-icon name="phone-down"></ui-icon>
       </button>
     </div>
   </template>
   ```

   Actions:
   - **Mic:** toggle mute. Uses `call.toggleMute()`. Updates local audio track `enabled` flag.
   - **Speaker:** toggle speakerphone. On mobile: `RTCAudioSession` category change (V2-70 wires it). On desktop: no-op (OS handles it).
   - **Video:** toggle camera. On enable: acquire camera (permissions already granted), add track. On disable: remove track, stop camera.
   - **Minimize:** collapse to PiP (V2-67).
   - **End:** end the call for all.

   **Screen share button:** omitted in v1 (deferred to v1.1).

7. **Call duration timer** — displayed in voice variants, optional in video variants:
   ```js
   client({ state, signal }) {
     if (!state.startTime) return
     const tick = setInterval(() => {
       state.duration = Math.floor((Date.now() - state.startTime) / 1000)
     }, 1000)
     signal.addEventListener('abort', () => clearInterval(tick))
   }
   ```

8. **Speaking indicator overlay** — for video group, active speaker is highlighted:
   - Speaking participant's tile has green ring
   - Non-speakers have subtle border
   - Self-view has no ring (you know if you're speaking)

9. **Blur/hide controls on inactivity** — in video calls, controls fade out after 3s of no movement:
   - Any pointer movement or tap shows them again
   - Reduced motion: never auto-hide

10. **Full-screen enforcement** — the call screen uses `floating.open('modal', ...)` with a full-screen variant (no margins, no rounded corners). On mobile, prevents back button from dismissing accidentally (uses history state).

11. **Video quality indicator** — small icon near the participant tile shows connection quality:
    - Good (all green)
    - Degraded (yellow, high packet loss)
    - Poor (red, critical loss)

    Computed from `RTCPeerConnection.getStats()` every 3s. Optional for v1.

12. **i18n keys:**
    - `call_status_connecting` — "Connecting..."
    - `call_status_connected` — "Connected"
    - `call_status_reconnecting` — "Reconnecting..."
    - `call_status_ringing` — "Ringing..."
    - `call_mute` — "Mute"
    - `call_unmute` — "Unmute"
    - `call_speaker_on` — "Speaker on"
    - `call_speaker_off` — "Speaker off"
    - `call_video_on` — "Turn camera on"
    - `call_video_off` — "Turn camera off"
    - `call_minimize` — "Minimize"
    - `call_end` — "End call"
    - `call_grid_view` — "Grid"
    - `call_focus_view` — "Focus"

13. **Accessibility:**
    - All controls have `aria-label` and `aria-pressed` (for toggles)
    - Controls are keyboard-navigable (Tab, Enter, Space)
    - Escape key ends the call (with confirmation on mobile)
    - Screen reader announces state changes ("Muted", "Video on")

**Constraints:**

- Do not show controls permanently — fade out in video calls after inactivity.
- Do not auto-hide controls in voice calls (they're the main UI).
- Do not fail the call if video track fails to add — continue audio-only.
- Do not block the call on speaker toggle — speaker toggle is best-effort on platforms that support it.
- Do not show the end call button smaller than the others — it's the most important control.

**Acceptance criteria:**

1. Voice 1:1 shows remote profile, name, duration, controls.
2. Voice group shows grid of profiles with mic indicators.
3. Video 1:1 shows remote full-screen with self PiP.
4. Video group shows grid or focus view with self PiP.
5. Mic toggle works (muted indicator updates for all).
6. Speaker toggle works on mobile.
7. Video toggle acquires/releases camera.
8. Minimize collapses to PiP.
9. End call ends for all participants.
10. Duration timer ticks.
11. Controls fade in video calls after inactivity.
12. Passes `@axe-core/playwright`.
13. Screenshots of all four variants at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch comms --grep "in-call screen"
# Playwright:
#   - start voice call → assert voice layout
#   - switch to video → assert video layout
#   - add 3rd participant → assert group layout
#   - toggle mic → assert muted state
#   - end call → assert cleanup
```

**Out of scope:**

- Screen sharing button (v1.1)
- Blur/filters (v1.1)
- Virtual backgrounds (v1.1)
- Call recording (not in spec)
- Live captions (v1.1)
- Reactions during call (v1.1)

**Notes for future readers:**

The four variants exist because the UI needs differ fundamentally between 1:1 and group, and between voice and video. A single component with conditional layout would be unmaintainable.

Voice 1:1 is the simplest: remote profile, name, duration. This is the WhatsApp/Signal voice call UI pattern. It's familiar to users.

Voice group is the participant grid. Each participant is a profile with a speaking ring. This is Discord's voice channel UI (adapted for rooms).

Video 1:1 is remote full-screen with self PiP. This is FaceTime/Zoom's 1:1 video UI.

Video group is either grid (like Zoom's gallery view) or focus (like Zoom's speaker view). Users toggle between them.

The fade-controls-in-video-calls behavior is important. Permanent controls on a video call are visually noisy. Fading them out lets the video content shine. Fading back on interaction keeps them accessible.

The duration timer is subtly important. Users want to know how long they've been on a call. Updates every second, formatted as MM:SS or HH:MM:SS.

The end call button is red, larger, and clearly distinct. It's the most important action — ending a call shouldn't require finding the button.

---

## 7. Wave 4 — Minimized call

---

### V2-67 Minimized call and PiP

**Size:** M
**Spec reference:** Client Spec §15.5 (Minimized call)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── call/
│           ├── call-pip.html              (desktop floating PiP)
│           └── call-pip-native.ts         (native PiP integration — Phase P wires)
```

**Requirements:**

1. **Minimize trigger** — the minimize button in `<call-controls>`:

   ```js
   client({ refs, signal, call }) {
     refs('minimizeBtn').addEventListener('click', () => {
       call.minimize()
     }, { signal })
   }
   ```

2. **Desktop PiP** — floating window:

   ```html
   <template id="call-pip">
     <div class="pip" ref="container">
       <div class="pip-video" ref="videoContainer">
         <video ref="remoteVideo" autoplay playsinline></video>
         <video ref="selfVideo" autoplay playsinline muted></video>
       </div>
       <div class="pip-overlay">
         <span class="pip-name">{{ displayName }}</span>
         <span class="pip-duration">{{ durationLabel }}</span>
       </div>
       <div class="pip-controls">
         <button ref="micBtn" aria-label="{{ micLabel }}">
           <ui-icon name="{{ micIcon }}"></ui-icon>
         </button>
         <button ref="expandBtn" aria-label="{{ expandLabel }}">
           <ui-icon name="expand"></ui-icon>
         </button>
         <button ref="endBtn" aria-label="{{ endLabel }}" class="end">
           <ui-icon name="phone-down"></ui-icon>
         </button>
       </div>
     </div>
   </template>
   ```

   Behavior:
   - Floating window (`floating.open('call-pip', ...)` — new floating type)
   - Draggable (position not persisted, resets on next call)
   - Resizable (min 160×100, max 320×180)
   - Remains on top of other surfaces
   - Click on video area expands back to full call screen
   - Controls remain accessible

3. **`call-pip` floating type** — add to `lib/floating/types.js`:

   ```js
   call_pip: {
     placement: 'bottom-right',
     offset: 16,
     padding: 0,
     motion: { enter: 'fade-scale-in', exit: 'fade-scale-out', duration: 200 },
     dismiss: [],  // No auto-dismiss — user must minimize/end
     backdrop: 'none',
     arrow: false,
     focus: 'none',
     role: 'region',
     zIndex: 'toast'  // Above everything except toasts
   }
   ```

   Note: `zIndex: 'toast'` — the PiP is above modal (since it's persistent across views), so the user can navigate while on a call.

4. **Native PiP on mobile:**

   **iOS (Capacitor):**
   ```js
   import { Pip } from '@capacitor/pip'
   await Pip.enter({ webContentsElement: videoElement })
   ```

   Or via `AVPictureInPictureController` directly (V2-70 wires it). The plugin wraps the native API.

   **Android (Capacitor):**
   ```js
   import { Pip } from '@capacitor/pip'
   await Pip.enter({ videoElement })
   ```

   The native PiP shows the video in a system-level window that floats over other apps.

5. **Native PiP requirements:**
   - The video element must be playing
   - The app must have `AVAudioSession` in the right category (iOS)
   - Android's `PictureInPictureParams` requires an aspect ratio

   If native PiP isn't available (unsupported device, WebView limitation), fall back to in-app PiP (overlay in the app that persists across navigation).

6. **Maximize** — tapping the PiP (or expand button) restores the full call screen:

   ```js
   call.maximize()
   ```

   Clears minimized state, reopens the full call screen.

7. **Background behavior** — if the user backgrounds the app while in a call:
   - On mobile: iOS keeps the audio session active if CallKit is set up (V2-70); Android keeps it if there's a foreground service (V2-71)
   - On web: the browser may pause audio if the tab is backgrounded (depends on the browser)
   - On desktop: continues (Tauri apps run in background)

   The PiP doesn't automatically appear on background — the user must minimize. But native PiP can be triggered via the OS (Android's PiP button, iOS's PiP button if available).

8. **Persistence across navigation** — the PiP stays visible while the user navigates within the app. Opening a different room, going to settings — PiP remains.

   The PiP is rendered by `app-root` (the shell), not by the current room. This ensures it's always visible when the call is active and minimized.

9. **End from PiP** — clicking end in the PiP ends the call. The PiP disappears.

10. **Mute from PiP** — toggles the call's mute state. Updates propagate to all participants.

11. **i18n keys:**
    - `pip_minimize` — "Minimize"
    - `pip_expand` — "Expand"
    - `pip_end` — "End call"
    - `pip_mute` — "Mute"
    - `pip_unmute` — "Unmute"

12. **Register PiP floating type** in `lib/floating/types.js`.

**Constraints:**

- Do not auto-minimize on background. Only user action minimizes.
- Do not lose the call if the PiP is dismissed (PiP has no dismiss, only expand/end).
- Do not show PiP while the full call screen is open.
- Do not use native PiP without checking platform availability.

**Acceptance criteria:**

1. Minimize button collapses to PiP.
2. PiP is draggable.
3. PiP persists across navigation.
4. Click PiP video area expands to full call screen.
5. PiP mute button works.
6. PiP end button ends call.
7. Native PiP works on iOS/Android (via plugin, Phase P wires).
8. Fallback to in-app PiP when native unavailable.
9. Passes `@axe-core/playwright`.
10. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch comms --grep "pip"
# Playwright:
#   - start call → minimize → assert PiP
#   - navigate to another view → assert PiP persists
#   - expand PiP → assert full call screen
#   - end from PiP → assert call ends
```

**Out of scope:**

- Native PiP wiring (Phase P for Capacitor plugins)
- Screen sharing in PiP (v1.1)
- PiP position persistence (not needed)

**Notes for future readers:**

The PiP is rendered by the app shell, not the call screen. This is what makes it persist across navigation. If it were rendered inside the call screen component, navigating away would unmount it.

The floating type `call_pip` has `zIndex: 'toast'` — above modals and sheets. This is unusual but necessary: if the user opens settings during a call, the PiP should still be visible.

Native PiP on mobile uses `@capacitor/pip` (community plugin) or is wired directly via native code in V2-70/V2-71. The web plugin interface normalizes both to `enter()` / `exit()` calls.

The PiP video shows the remote participant's stream (or a composite for groups). Self-view is optional in the PiP — some apps include it, some don't. For v1, include self-view as a small overlay in the corner (helps users know if they're on camera).

The "expand" action is the primary action from PiP. Users click the PiP to return to the full screen. The end and mute are secondary actions.

---

## 8. Wave 5 — Native integration

---

### V2-70 iOS CallKit integration

**Size:** L
**Spec reference:** Client Spec §15.3 (Incoming call — CallKit), §19.1 (Capacitor)

**Deliverables:**

```
packages/app/
├── ios/
│   └── App/
│       ├── App/
│       │   ├── CallKit/
│       │   │   ├── CallKitManager.swift
│       │   │   ├── CallKitBridge.swift        (bridges to JS)
│       │   │   └── Info.plist                 (additions)
│       │   └── AppDelegate.swift              (add push handling)
│       └── App.entitlements                   (add VoIP push)
├── src/
│   └── lib/
│       └── call/
│           └── native/
│               └── callkit.ts                 (JS bridge)
```

**Requirements:**

1. **VoIP push registration** — the app registers for VoIP push (per Apple's CallKit requirements):

   **In `AppDelegate.swift`:**
   ```swift
   func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
       PKPushRegistry(queue: .main).delegate = self
       let pushRegistry = PKPushRegistry(queue: DispatchQueue.main)
       pushRegistry.delegate = self
       pushRegistry.desiredPushTypes = [.voIP]
       return true
   }

   extension AppDelegate: PKPushRegistryDelegate {
       func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
           // Send VoIP token to server
           let token = credentials.token.map { String(format: "%02x", $0) }.joined()
           NotificationCenter.default.post(name: .voipTokenReceived, object: token)
       }

       func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
           // MUST report to CallKit within the callback, or iOS will kill the app
           CallKitManager.shared.reportIncomingCall(payload: payload.dictionaryPayload) {
               completion()
           }
       }
   }
   ```

2. **Server-side VoIP push** — the server must send VoIP push notifications (not standard APNs) for incoming calls:
   - Server requires the VoIP push token (uploaded from the client)
   - Server sends VoIP push when a call is initiated to an offline/backgrounded user
   - This is a **server change** — coordinate with server team

   **Server endpoint needed:** `POST /users/me/voip-token` with `{ token }` — server associates VoIP token with the user's device for VoIP push delivery.

   If this endpoint doesn't exist yet, the feature is partial — VoIP push won't be sent, and calls won't ring when backgrounded. Client-side implementation ships but the full experience depends on server support.

3. **CallKitManager.swift** — manages CallKit lifecycle:

   ```swift
   import CallKit
   import AVFoundation

   class CallKitManager: NSObject {
       static let shared = CallKitManager()
       private let provider: CXProvider
       private let callController = CXCallController()
       private var currentCall: UUID?

       override init() {
           let config = CXProviderConfiguration()
           config.supportsVideo = true
           config.maximumCallGroups = 1
           config.maximumCallsPerCallGroup = 1
           config.supportedHandleTypes = [.generic]
           config.iconTemplateImageData = UIImage(named: "CallIcon")?.pngData()

           provider = CXProvider(configuration: config)
           super.init()
           provider.setDelegate(self, queue: nil)
       }

       func reportIncomingCall(payload: [AnyHashable: Any], completion: @escaping () -> Void) {
           guard let callId = payload["call_id"] as? String,
                 let roomId = payload["room_id"] as? String,
                 let callerName = payload["caller_name"] as? String else {
               completion()
               return
           }

           let update = CXCallUpdate()
           update.localizedCallerName = callerName
           update.hasVideo = payload["has_video"] as? Bool ?? false
           update.supportsHolding = false
           update.supportsGrouping = false
           update.supportsUngrouping = false
           update.supportsDTMF = false

           let uuid = UUID()
           currentCall = uuid

           provider.reportNewIncomingCall(with: uuid, update: update) { error in
               if let error = error {
                   print("CallKit report failed: \(error)")
               }
               completion()
           }

           // Notify JS of incoming call
           NotificationCenter.default.post(
               name: .callkitIncomingCall,
               object: nil,
               userInfo: ["callId": callId, "roomId": roomId, "callerName": callerName]
           )
       }

       func reportOutgoingCall(callId: String) {
           let uuid = UUID()
           currentCall = uuid
           let handle = CXHandle(type: .generic, value: callId)
           let action = CXStartCallAction(call: uuid, handle: handle)
           callController.request(CXTransaction(action: action)) { _ in }
       }

       func endCall() {
           guard let uuid = currentCall else { return }
           let action = CXEndCallAction(call: uuid)
           callController.request(CXTransaction(action: action)) { _ in }
           currentCall = nil
       }
   }

   extension CallKitManager: CXProviderDelegate {
       func providerDidReset(_ provider: CXProvider) {
           currentCall = nil
       }

       func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
           // Answer action from CallKit UI
           NotificationCenter.default.post(name: .callkitAnswer, object: nil)
           action.fulfill()
       }

       func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
           NotificationCenter.default.post(name: .callkitEnd, object: nil)
           action.fulfill()
       }

       func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
           // Audio session activated — configure for voice
           try? audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
           try? audioSession.setActive(true)
       }

       func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
           // Audio session deactivated
       }
   }
   ```

4. **JS bridge** — Capacitor plugin wrapper around CallKitManager:

   ```ts
   import { registerPlugin } from '@capacitor/core'

   interface CallKitPlugin {
     registerVoIPToken(): Promise<void>
     reportIncomingCall(opts: { callId: string, roomId: string, callerName: string, hasVideo: boolean }): Promise<void>
     reportOutgoingCall(opts: { callId: string }): Promise<void>
     endCall(): Promise<void>
     addListener(eventName: 'answer' | 'end', listenerFunc: (data: any) => void): Promise<PluginListenerHandle>
   }

   export const CallKit = registerPlugin<CallKitPlugin>('CallKit')
   ```

5. **App integration** — hooks in the call plugin:

   ```js
   client({ signal, platform }) {
     if (platform.platform !== 'ios') return

     CallKit.addListener('answer', () => {
       state.pendingAnswer = true
       // Show pre-join UI for user to accept
     })

     CallKit.addListener('end', () => {
       call.end()
     })

     // Report outgoing calls to CallKit
     observe('activeCall', (call) => {
       if (call && call.state === 'ringing' && !call.isIncoming) {
         CallKit.reportOutgoingCall({ callId: call.id })
       }
     })
   }
   ```

6. **VoIP push payload** — the server sends:

   ```json
   {
     "call_id": "c_xyz",
     "room_id": "r_abc",
     "caller_name": "Alice",
     "has_video": true
   }
   ```

   The iOS app receives this, calls `CallKitManager.reportIncomingCall`, and iOS shows the native incoming call UI.

7. **Audio session management** — handled by CallKit's delegate methods:

   - `didActivate audioSession` → configure for voice chat (`.playAndRecord`, `.voiceChat`, `defaultToSpeaker`, `allowBluetooth`)
   - `didDeactivate audioSession` → clean up

   This ensures audio routing works correctly (speaker for video, earpiece for voice unless speaker toggled, Bluetooth when connected).

8. **Interruption handling** — incoming cellular calls, Siri, etc., trigger audio session interruptions:
   ```swift
   NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { notification in
       guard let info = notification.userInfo else { return }
       let type = info[AVAudioSessionInterruptionTypeKey] as? UInt ?? 0
       if type == AVAudioSession.InterruptionType.began.rawValue {
           // Pause call UI
       } else if type == AVAudioSession.InterruptionType.ended.rawValue {
           // Resume if allowed
       }
   }
   ```

   This is defined here but wired in a later refinement.

9. **Entitlements** — add VoIP push entitlement (already in Phase G's `App.entitlements`):
   ```xml
   <key>aps-environment</key>
   <string>development</string>
   <key>com.apple.developer.push-to-talk</key>
   <true/>
   <key>com.apple.developer.voip</key>
   <true/>
   ```

   VoIP push requires the `com.apple.developer.voip` entitlement. iOS requires the app to declare it.

10. **Server coordination** — the server needs to:
    - Store VoIP tokens per user per device
    - Send VoIP push on incoming call to offline users
    - Include required payload fields

    **Endpoints needed (coordinate with server team):**
    - `POST /users/me/voip-token` (register)
    - `DELETE /users/me/voip-token` (unregister)

    If not yet implemented, the client side ships but VoIP push is disabled until server supports it.

11. **Fallback behavior** — if CallKit fails to report (e.g., another call in progress, missing permissions), fall back to in-app incoming call UI (`<incoming-call-screen>`).

12. **Testing** — CallKit is notoriously hard to test:
    - Simulator supports CallKit UI but not real VoIP push (needs physical device + APNs)
    - Use `xcrun simctl push` to simulate VoIP push on simulator
    - Physical device testing required for full verification

**Constraints:**

- Do not report VoIP push to CallKit without a valid call (iOS will kill the app if you don't report within 5s).
- Do not skip the VoIP push entitlement — CallKit won't work without it.
- Do not modify the audio session outside of CallKit's callbacks — it will conflict.
- Do not attempt to intercept the audio session while CallKit owns it.
- Do not use standard APNs for call invitations — only VoIP push works with CallKit.

**Acceptance criteria:**

1. App registers for VoIP push on launch.
2. VoIP token sent to server (once server endpoint exists).
3. Incoming call (from background) shows iOS CallKit UI.
4. Accept from CallKit brings app to foreground and joins the call.
5. Decline from CallKit ends the call.
6. Outgoing calls are reported to CallKit.
7. CallKit appears in system's recent calls.
8. Audio routing works (earpiece, speaker, Bluetooth).
9. Audio interruptions (cellular call) handled.
10. CallKit falls back to in-app UI if reporting fails.
11. Passes on iOS Simulator with simulated VoIP push.
12. Passes on physical iOS device.

**Verification steps:**

```bash
# Simulator test
npx cap run ios
xcrun simctl push <device> chat.atoll.client voip-payload.apns

# Physical device test (requires APNs)
# 1. Build with proper signing
# 2. Install on device
# 3. Initiate call from another device
# 4. Verify CallKit UI appears even when app is closed
```

**Out of scope:**

- Server VoIP push implementation (coordinate with server team)
- Group call handling in CallKit (iOS CallKit doesn't support group calls well; group calls use in-app UI)
- Picture-in-Picture integration (V2-67 handles this separately)

**Notes for future readers:**

CallKit is Apple's framework for native call UI. When an app integrates CallKit, incoming calls appear in the system UI (like a phone call), with Decline/Accept buttons, even when the app is not running. This is required for a "first-class" mobile experience — users expect calls to work like phone calls.

VoIP push is Apple's mechanism for waking the app to receive a call invitation. It's separate from regular APNs notifications. VoIP push requires the `com.apple.developer.voip` entitlement.

The hard requirement: **report to CallKit within 5 seconds of receiving VoIP push, or iOS kills the app.** This is Apple's policy to prevent VoIP push abuse. If you receive a VoIP push but don't report a call to CallKit, your app crashes.

Audio session management is critical. CallKit handles most of it via delegate callbacks. The app must configure the session category in `didActivate` and clean up in `didDeactivate`. Getting this wrong causes audio routing issues (audio goes to earpiece when speaker expected, or vice versa).

The server-side VoIP push is a required dependency. Without server support, this feature can't work end-to-end. The client ships with the wiring ready; when the server adds VoIP push, the feature activates.

CallKit has limitations with group calls — the native UI expects 1:1 calls. Group calls use in-app UI even when CallKit is available. This is Apple's limitation, not ours.

---

### V2-71 Android ConnectionService integration

**Size:** L
**Spec reference:** Client Spec §15.3 (Incoming call — ConnectionService), §19.1 (Capacitor)

**Deliverables:**

```
packages/app/
├── android/
│   └── app/
│       ├── src/
│       │   └── main/
│       │       ├── java/
│       │       │   └── chat/atoll/client/
│       │       │       ├── MainActivity.java
│       │       │       ├── CallConnectionService.java
│       │       │       ├── CallConnection.java
│       │       │       └── CallManager.java
│       │       └── AndroidManifest.xml     (foreground service, permissions)
├── src/
│   └── lib/
│       └── call/
│           └── native/
│               └── connection-service.ts
```

**Requirements:**

1. **Android ConnectionService** — Android's equivalent of CallKit. Provides:
   - Native incoming call UI (full-screen or notification)
   - System dialer integration
   - Audio routing
   - Bluetooth headset support
   - Foreground service management

2. **Foreground service** — Android requires a foreground service for calls (per Android 10+):

   ```xml
   <!-- In AndroidManifest.xml -->
   <service
       android:name=".CallConnectionService"
       android:permission="android.permission.BIND_TELECOM_CONNECTION_SERVICE"
       android:exported="true">
       <intent-filter>
           <action android:name="android.telecom.ConnectionService" />
       </intent-filter>
   </service>

   <service
       android:name=".CallForegroundService"
       android:foregroundServiceType="microphone|phoneCall"
       android:exported="false" />

   <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
   <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
   <uses-permission android:name="android.permission.FOREGROUND_SERVICE_PHONE_CALL" />
   <uses-permission android:name="android.permission.MANAGE_OWN_CALLS" />
   ```

3. **CallConnectionService.java** — the Telecom integration:

   ```java
   public class CallConnectionService extends ConnectionService {
       @Override
       public Connection onCreateOutgoingConnection(PhoneAccountHandle connectionManagerPhoneAccount, ConnectionRequest request) {
           CallConnection connection = new CallConnection(getApplicationContext());
           connection.setAddress(request.getAddress(), TelecomManager.PRESENTATION_ALLOWED);
           connection.setCallerDisplayName("Atoll Call", TelecomManager.PRESENTATION_ALLOWED);
           connection.setConnectionProperties(Connection.PROPERTY_SELF_MANAGED);
           connection.setInitializing();
           connection.setActive();
           connection.onCallAccepted();
           return connection;
       }

       @Override
       public Connection onCreateIncomingConnection(PhoneAccountHandle connectionManagerPhoneAccount, ConnectionRequest request) {
           CallConnection connection = new CallConnection(getApplicationContext());
           connection.setAddress(request.getAddress(), TelecomManager.PRESENTATION_ALLOWED);
           connection.setCallerDisplayName(request.getExtras().getString("caller_name", "Incoming Call"), TelecomManager.PRESENTATION_ALLOWED);
           connection.setConnectionProperties(Connection.PROPERTY_SELF_MANAGED);
           connection.setRinging();
           return connection;
       }
   }
   ```

4. **CallConnection.java** — manages one call:

   ```java
   public class CallConnection extends Connection {
       private Context context;

       public CallConnection(Context context) {
           this.context = context;
       }

       @Override
       public void onAnswer() {
           // Answer from system UI
           Intent intent = new Intent(context, MainActivity.class);
           intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
           intent.putExtra("call_action", "answer");
           context.startActivity(intent);
           setActive();
       }

       @Override
       public void onReject() {
           Intent intent = new Intent(context, MainActivity.class);
           intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
           intent.putExtra("call_action", "reject");
           context.startActivity(intent);
           setDisconnected(new DisconnectCause(DisconnectCause.REJECTED));
       }

       @Override
       public void onDisconnect() {
           // Call ended
           setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
       }

       @Override
       public void onSetAudioRoute(int route) {
           // Audio routing (speaker/earpiece/bluetooth)
           AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
           if (route == CallAudioState.ROUTE_SPEAKER) {
               am.setSpeakerphoneOn(true);
           } else {
               am.setSpeakerphoneOn(false);
           }
       }
   }
   ```

5. **CallManager.java** — manages the Telecom connection:

   ```java
   public class CallManager {
       private static CallManager instance;
       private Connection connection;
       private PhoneAccountHandle phoneAccount;

       public static CallManager getInstance(Context context) {
           if (instance == null) {
               instance = new CallManager(context);
           }
           return instance;
       }

       private CallManager(Context context) {
           TelecomManager telecomManager = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
           PhoneAccountHandle handle = new PhoneAccountHandle(
               new ComponentName(context, CallConnectionService.class),
               "chat.atoll.client"
           );
           PhoneAccount account = PhoneAccount.builder(handle, "Atoll Chat")
               .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
               .build();
           telecomManager.registerPhoneAccount(account);
           this.phoneAccount = handle;
       }

       public void reportIncomingCall(String callId, String callerName, boolean hasVideo) {
           Bundle extras = new Bundle();
           extras.putString("caller_name", callerName);
           extras.putString("call_id", callId);
           extras.putBoolean("has_video", hasVideo);

           PhoneAccountHandle handle = new PhoneAccountHandle(
               new ComponentName(getContext(), CallConnectionService.class),
               "chat.atoll.client"
           );

           TelecomManager telecomManager = (TelecomManager) getContext().getSystemService(Context.TELECOM_SERVICE);
           telecomManager.addNewIncomingCall(handle, extras);
       }

       public void reportOutgoingCall(String callId) {
           Bundle extras = new Bundle();
           extras.putString("call_id", callId);

           PhoneAccountHandle handle = new PhoneAccountHandle(
               new ComponentName(getContext(), CallConnectionService.class),
               "chat.atoll.client"
           );

           TelecomManager telecomManager = (TelecomManager) getContext().getSystemService(Context.TELECOM_SERVICE);
           telecomManager.placeCall(Uri.parse("tel:" + callId), extras);
       }
   }
   ```

6. **FCM integration** — incoming calls via FCM push:

   **Server sends FCM push with data payload:**
   ```json
   {
     "notification": { "title": "Incoming call", "body": "Alice is calling" },
     "data": {
       "type": "call",
       "call_id": "c_xyz",
       "room_id": "r_abc",
       "caller_name": "Alice",
       "has_video": "true"
     },
     "android": {
       "priority": "high"
     }
   }
   ```

   **Client handles FCM in FirebaseMessagingService.java:**
   ```java
   public class FCMService extends FirebaseMessagingService {
       @Override
       public void onMessageReceived(RemoteMessage message) {
           if ("call".equals(message.getData().get("type"))) {
               CallManager.getInstance(this).reportIncomingCall(
                   message.getData().get("call_id"),
                   message.getData().get("caller_name"),
                   Boolean.parseBoolean(message.getData().get("has_video"))
               );
           }
       }
   }
   ```

7. **JS bridge** — Capacitor plugin:

   ```ts
   import { registerPlugin } from '@capacitor/core'

   interface ConnectionServicePlugin {
     reportIncomingCall(opts: { callId: string, callerName: string, hasVideo: boolean }): Promise<void>
     reportOutgoingCall(opts: { callId: string }): Promise<void>
     endCall(): Promise<void>
     addListener(eventName: 'answer' | 'reject' | 'end', listenerFunc: (data: any) => void): Promise<PluginListenerHandle>
   }

   export const ConnectionService = registerPlugin<ConnectionServicePlugin>('ConnectionService')
   ```

8. **App integration** — hooks similar to V2-70:

   ```js
   client({ signal, platform }) {
     if (platform.platform !== 'android') return

     ConnectionService.addListener('answer', () => {
       state.pendingAnswer = true
     })

     ConnectionService.addListener('reject', () => {
       call.decline()
     })

     observe('activeCall', (call) => {
       if (call && call.state === 'ringing' && !call.isIncoming) {
         ConnectionService.reportOutgoingCall({ callId: call.id })
       }
     })
   }
   ```

9. **Foreground service** — starts when a call begins, stops when ended:

   ```java
   public class CallForegroundService extends Service {
       @Override
       public int onStartCommand(Intent intent, int flags, int startId) {
           Notification notification = new Notification.Builder(this, "calls")
               .setContentTitle("Ongoing call")
               .setContentText("You're in a call")
               .setSmallIcon(R.drawable.ic_call)
               .setOngoing(true)
               .build();
           startForeground(1, notification);
           return START_STICKY;
       }
   }
   ```

10. **Testing** — Android's Telecom requires testing on a physical device or emulator with the Telecom service active:
    - Use `adb shell am start` to simulate calls
    - Test audio routing
    - Test Bluetooth headset integration
    - Test incoming call while in another app

11. **Server-side coordination** — server must send FCM with the `type: "call"` data payload for offline users. Coordinate with server team.

**Constraints:**

- Do not report a call to Telecom without a valid `call_id` — Telecom will reject.
- Do not skip the foreground service — Android 10+ requires it for background microphone access.
- Do not modify audio routing outside of `onSetAudioRoute` — conflicts with Telecom.
- Do not skip the `MANAGE_OWN_CALLS` permission — required for self-managed calls.
- Do not attempt to handle calls without proper push (FCM) — calls from background require server push.

**Acceptance criteria:**

1. App registers PhoneAccount on launch.
2. Incoming call (from background) shows Android Telecom UI.
3. Accept from Telecom brings app to foreground and joins the call.
4. Reject from Telecom ends the call.
5. Outgoing calls are reported to Telecom.
6. Foreground service notification shows during calls.
7. Audio routing works (earpiece, speaker, Bluetooth).
8. Bluetooth headset integration works.
9. FCM push triggers native call UI.
10. Passes on Android Emulator with simulated FCM.
11. Passes on physical Android device.

**Verification steps:**

```bash
# Emulator test
npx cap run android
adb shell am start -a android.intent.action.VIEW -d "tel:c_test"

# Physical device test (requires FCM)
# 1. Build with proper signing
# 2. Install on device
# 3. Initiate call from another device
# 4. Verify Telecom UI appears even when app is closed
```

**Out of scope:**

- Server FCM call push implementation (coordinate with server team)
- Group call handling in Telecom (Android Telecom handles 1:1 well; group calls use in-app UI)
- Call recording (not in spec)

**Notes for future readers:**

Android's ConnectionService is the equivalent of iOS CallKit. It provides system-level call UI, integration with the dialer, Bluetooth headset support, and audio routing.

Android is more fragmented than iOS in call handling. Different manufacturers implement Telecom differently. Testing on Samsung, Pixel, and other devices is recommended.

The foreground service is mandatory. Without it, Android 10+ will kill the microphone access during a call, and the call will fail. The notification is required — the user must see that an app is using the microphone.

FCM push for incoming calls has higher latency than VoIP push on iOS (typically 1-3 seconds vs <500ms). This affects how quickly the user sees the incoming call UI. Best-effort.

The `MANAGE_OWN_CALLS` permission allows the app to manage its own calls through Telecom without being the default dialer. Without it, the app would need to be the system dialer to use Telecom.

Audio routing is complex. `onSetAudioRoute` is called by Telecom when the user selects an audio route. The app should honor it and set the system audio accordingly. Mismatches cause "audio goes to the wrong place" bugs.

The peer-to-peer pattern (V2-86) for file transfer uses call signal channel but not Telecom. Telecom is only for voice/video calls.

---

## 9. Phase acceptance criteria

The phase is complete when:

1. All 11 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase K section documenting:
   - Mesh cap (6 participants)
   - TURN URL and TTL from server capabilities
   - CallKit entitlement requirements
   - ConnectionService manifest declarations
   - Session signal envelope wire format
   - Confidentiality disclosure text and placement
3. Feature checklist against Client Spec §15:
   - 15.1 Call model ✅ (V2-62)
   - 15.2 Pre-call preview ✅ (V2-64)
   - 15.3 Incoming call (CallKit/ConnectionService) ✅ (V2-64, V2-70, V2-71)
   - 15.4 In-call screen (four variants) ✅ (V2-65, V2-66)
   - 15.5 Minimized call ✅ (V2-67)
   - 15.6 Call history ✅ (V2-68)
   - 15.7 Sessions ✅ (V2-72)
   - 15.8 Session client behavior ✅ (V2-72)
   - 15.9 Sessions prohibitions ✅ (V2-72)
   - 15.10 Session rate limits ✅ (V2-72)
   - 15.11 Sessions feature disabled ✅ (V2-72)
   - 15.12 Other session types ✅ (V2-72 — generic UI)
   - 15.13 Session confidentiality ✅ (V2-72)
4. End-to-end tests pass:
   - 1:1 voice call end-to-end (web + mobile)
   - 1:1 video call end-to-end
   - Group voice call (3+ participants)
   - Group video call (3+ participants)
   - Minimize + restore
   - Incoming call from background (iOS + Android)
   - Call history persists
   - Session create/join/leave
   - Multi-device session leave
5. All Playwright tests pass across mobile, tablet, desktop viewports.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on all UI.
8. Native tests pass on iOS Simulator and Android Emulator.
9. CallKit works on physical iOS device (requires Apple Developer Program, VoIP push certificates).
10. ConnectionService works on physical Android device (requires FCM).
11. Native PiP works on iOS and Android devices.
12. No regressions to earlier phases.

---

## 10. What this unlocks

- **The app is a complete communications platform.** Chat, calls, sessions all work. The user experience matches what users expect from modern messaging apps (WhatsApp, Signal, Telegram).
- **Phase L (Settings)** — Settings exposes call preferences (default call mode, ringtone, video quality, show calls tab).
- **Phase M (Notifications)** — Call notifications (missed call, incoming call) integrate with the notification system. CallKit and ConnectionService have their own notification mechanisms; they layer with push notifications.
- **Phase N (Extensions)** — Extension-owned session types can use the generic session infrastructure. Any extension can define a session type and reuse the session UI.
- **Phase P (Platform)** — Native plugin wiring (push, biometrics, deep links) is already covered by other phases. CallKit and ConnectionService tasks (V2-70, V2-71) are their own native implementations.
- **v1.1 features** — screen sharing, background blur, and richer session types all build on this foundation.

**One architectural limitation remains:** the mesh transport caps at 6 participants. Beyond that, an SFU is needed (separate server-side service). The transport abstraction (V2-62) makes the SFU a drop-in replacement when it lands.

---

## 11. Deferred from this phase

- **Screen sharing** — v1.1 (confirmed earlier). The `screen-share` button in `<call-controls>` is omitted.
- **Background blur** — v1.1 (confirmed earlier). The `blur` option in pre-call preview is omitted.
- **SFU transport** — future. Mesh is v1.
- **Group calls beyond 6** — future. Mesh cap enforced.
- **Call recording** — not in spec.
- **Live captions** — v1.1.
- **Virtual backgrounds** — v1.1.
- **Reactions during calls** — v1.1.
- **Screen share from mobile** — v1.1 (iOS/Android support varies).
- **Watch-together session type** — Phase N (extension-owned) or v1.1.
- **Native PiP wiring** — Phase P wires the `@capacitor/pip` plugin. V2-67 ships the JS bridge.
- **Server VoIP push for iOS** — coordinate with server team. Client-side ships; feature activates when server supports it.
- **Server FCM call push for Android** — same as above.

---

**End of Phase K.**

---

## Ready for Phase L?

Say "yes" and I'll write `12-phase-l-settings.md`. This phase builds the full Settings surface: shell with search, 11 sections (Account, Privacy, Notifications, Chats, Media & Storage, Transcription, Read Aloud, Calls, Appearance, Extensions, Sign-out). Plus the operations that back each section (device management, session revocation, blocked users, emergency wipe). Roughly 3 tasks. When Phase L is done, all user-configurable options in the spec are exposed.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-69 removed; V2-51-native / V2-54-native; TURN urls array.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- V2-69 is no longer in this phase; it lives in Phase D and supplies TURN credentials to calls and P2P.
- Call start consumes `{ urls, username, credential, ttl }` and sends `ice_servers` with a `urls` array.
- P2P signalling posts to `/api/v1/rooms/{id}/p2p/signal` and listens on the `p2p.signal` user-channel event.
- Session signals are verified client-side against the KT-verified `identity_pubkey` — the server does
  not verify the Ed25519 envelope signature.
- Push registration posts to `/api/v1/users/me/push-token`.
- The §4.7/§4.8 components remain in `@atoll/ui`; composing them into a comms outlet is remaining UI work.
