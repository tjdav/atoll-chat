# Phase J — Attachments

**File:** `spec/phases/10-phase-j-attachments.md`
**Tasks:** 9
**Purpose:** Build the complete attachments pipeline: media processing, C2SP chunked encryption, upload/download flows, rendering for every attachment type, the composer UI, blob URL lifecycle, and P2P fallback for oversized files. This is the phase that makes voice messages actually send to other devices, enables images/videos/documents to flow through chats, and completes the messaging surface Phase I left partially stubbed.
**Dependencies:** Phase I merged. Messaging features complete. Phase H's MLS sends and receives ciphertext. Phase F's composer has the attachment picker stub.

---

## 1. Phase outcome

When Phase J is done:

1. A user attaches an image to a message. The client probes the file, transcodes to AVIF at the configured quality preset, generates a 128×128 WebP thumbnail, strips EXIF/metadata, pads to a C2SP bucket size, encrypts with AES-256-GCM in chunks, uploads the ciphertext, and sends an MLS message referencing the file. Other users receive, decrypt, and render the image in the thread with a tappable thumbnail that opens the media viewer.
2. A user attaches a video. Same flow, with transcoding to VP9/VP8 MP4 in a WebCodecs worker, poster frame extraction, and in-thread playback with range-based seeking.
3. A user attaches a document. File uploaded, encrypted, rendered with an icon, size, and "Open in app" action per platform.
4. A user records a voice message. It uploads properly now (Phase I's local-only stub is replaced). Other users play it back.
5. A user tries to send a file larger than the room's `effective_max_file_size_bytes`. The P2P member picker opens. They select online recipients. The file transfers directly via WebRTC data channels (over TURN), encrypted per-recipient with ephemeral X25519. Chunk-level acknowledgment enables resume on network interruption.
6. Blob URLs for decrypted attachments are cached per-message and revoked on message unmount. Memory stays bounded even with hundreds of attachments in a session.

Phase J replaces Phase F's `<message-attachment>` stub, Phase I's voice upload stub, and enables the `<composer-attachment-preview>` from Phase F.

This is the largest content phase. Every media type requires its own processing pipeline, its own rendering, and its own failure modes.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — cross-platform webview parity. Confirms which codecs are available via WebCodecs on each platform, and any missing capabilities we need to fall back on.
- **V2-V-10** — SQLite migration behavior.

From Phase C:

- **V2-02** — Storage plugin (attachments table)
- **V2-02a** — Platform detection (for capability checks)
- **V2-01** — Auth (for API calls)

From Phase D:

- **V2-06** — Icons (file type icons)
- **V2-15d** — Media primitives (`<ui-image>`, `<ui-progress>`, `<ui-profile>`)
- **V2-36b** — Socket (for `message.new` attachment delivery)

From Phase F:

- **V2-45** — Message thread (attachment rendering slot)
- **V2-46** — Composer (attachment stub)
- **V2-47d** — Room settings (retention limits display)

From Phase H:

- **V2-94** — MLS message send/receive (attachment reference embedded in MLS payload)
- **V2-103** — Outbox (attachment messages also go through outbox)

From Phase I:

- **V2-119** — Voice messages (needs real upload)
- **V2-118** — Link previews (similar fetch-through-proxy pattern)

From Phase D:

- **V2-69** — TURN credentials service (needed for P2P)

From external:

- Server endpoints per Server Spec §8.6:
  - `POST /rooms/:id/attachments` (metadata + presigned URL for S3 backends)
  - `POST /attachments/:id/presign` (URL refresh)
  - `GET /attachments/:id` (download)
  - `GET /attachments/:id/range` (range requests)
  - `DELETE /attachments/:id`
- Server capabilities:
  - `storage_presign_supported` (true for S3, false for filesystem)
  - `storage_presign_max_ttl_seconds`
  - `attachment_format` (should be `c2sp-v1`)
  - `attachment_chunk_size` (16384)
  - `attachment_bucket_sizes` (padded size buckets)
  - `attachment_accept_ranges`
- `@mediabunny/core` or equivalent (WebCodecs-first transcoding library)
- ffmpeg.wasm (fallback for browsers without WebCodecs)

---

## 3. Wave structure

**Wave 1** — Foundation (2 tasks, parallel, no internal deps):

- V2-79 Media pipeline (L)
- V2-80 C2SP chunked encryption library (M)

**Wave 2** — Upload and download flows (2 tasks, parallel, depend on Wave 1):

- V2-81 Attachment upload flow (L)
- V2-82 Attachment download flow (M)

**Wave 3** — Rendering and composer UI (3 tasks, parallel, depend on Wave 2):

- V2-83 Attachment rendering components (M)
- V2-84 Attachment composer UI (M)
- V2-85 Blob URL lifecycle (S)

**Wave 4** — P2P fallback (2 tasks, parallel, depends on Wave 2):

- V2-86 P2P file transfer plugin (L)
- V2-87 P2P member picker and composer routing (M)

---

## 4. Wave 1 — Foundation

---

### V2-79 Media pipeline

**Size:** L
**Spec reference:** Client Spec §9 (Media Pipeline), Continuation Guide §7.4

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── media/
│   │       ├── probe.js                 (detect file type, dimensions, codec)
│   │       ├── transcode/
│   │       │   ├── image.js             (AVIF/WebP/JPEG transcode)
│   │       │   ├── video.js             (WebM/VP9, MP4/H.264)
│   │       │   ├── audio.js             (Opus/AAC)
│   │       │   └── fallback.js          (ffmpeg.wasm)
│   │       ├── thumbnail.js             (128×128 WebP)
│   │       ├── poster.js                (video poster frame)
│   │       ├── strip-metadata.js        (EXIF/GPS/XMP/IPTC/ICC/ID3)
│   │       ├── worker-pool.js           (concurrency management)
│   │       └── presets.js               (High/Balanced/Small)
```

**Requirements:**

1. **Dependency** — install `@mediabunny/core` (WebCodecs-first transcoding). Add `ffmpeg.wasm` as optional fallback (~30MB loaded lazily). The mediabunny package is the primary path; ffmpeg.wasm only when WebCodecs isn't available or a format needs deeper processing.

2. **Presets** (per spec §9.1):

   | Preset | Image | Video | Audio |
   |---|---|---|---|
   | High | AVIF q80, max 2560px | VP9, 1080p, ~4 Mbps | Opus 96 kbps |
   | Balanced | AVIF q70, max 1920px | VP9, 720p, ~2 Mbps | Opus 64 kbps |
   | Small | AVIF q60, max 1280px | VP9, 480p, ~1 Mbps | Opus 48 kbps |

   Fallback chain per format:
   - Video: WebM/VP9 → WebM/VP8 → MP4/H.264+AAC
   - Audio: Opus (Ogg/WebM) → AAC (M4A)
   - Image: AVIF → WebP → JPEG

   The preset also affects audio bitrate. Default is Balanced.

3. **`probe.js`** — detect file type without full decode:
   ```js
   export async function probe(file) {
     const mimeType = file.type
     const category = mimeCategory(mimeType)
     
     if (category === 'image') {
       const img = await createImageBitmap(file)
       return { category, mimeType, width: img.width, height: img.height }
     }
     if (category === 'video') {
       const { demux } = await import('@mediabunny/core')
       const info = await demux(file)
       return {
         category, mimeType,
         width: info.width, height: info.height,
         duration: info.duration,
         videoCodec: info.videoCodec, audioCodec: info.audioCodec
       }
     }
     if (category === 'audio') {
       const { demux } = await import('@mediabunny/core')
       const info = await demux(file)
       return { category, mimeType, duration: info.duration, audioCodec: info.audioCodec }
     }
     return { category: 'file', mimeType, size: file.size }
   }
   ```

4. **`transcode/image.js`** — takes a `File` or `Blob`, returns `{ blob, mimeType, width, height }`:
   ```js
   export async function transcodeImage(file, preset) {
     const target = presets[preset].image
     const img = await createImageBitmap(file)
     const { width, height } = fitWithin(img.width, img.height, target.maxDimension)
     
     // Try AVIF first
     if (supportsAvifEncoder()) {
       const blob = await encodeImage(img, 'image/avif', target.quality, width, height)
       if (blob) return { blob, mimeType: 'image/avif', width, height }
     }
     
     // Fallback to WebP
     const webp = await encodeImage(img, 'image/webp', target.quality, width, height)
     return { blob: webp, mimeType: 'image/webp', width, height }
   }
   ```

   `encodeImage` uses `OffscreenCanvas` + `convertToBlob` (fast, off-main-thread) or falls back to `HTMLCanvasElement` + `toBlob`.

5. **`transcode/video.js`** — takes a video file, returns transcoded `Blob`:
   ```js
   export async function transcodeVideo(file, preset) {
     const target = presets[preset].video
     
     if (supportsWebCodecs()) {
       const { transcode } = await import('@mediabunny/core')
       return await transcode(file, {
         videoCodec: 'vp9',
         audioCodec: 'opus',
         maxWidth: target.maxWidth,
         maxHeight: target.maxHeight,
         videoBitrate: target.bitrate,
         audioBitrate: target.audioBitrate
       })
     }
     
     // Fallback to ffmpeg.wasm
     return await transcodeWithFfmpeg(file, target)
   }
   ```

   Progress callback fires per-chunk encoded so the composer can show a progress ring.

6. **`transcode/audio.js`** — takes an audio file, returns `Blob`:
   ```js
   export async function transcodeAudio(file, preset) {
     const target = presets[preset].audio
     if (supportsWebCodecs('opus')) {
       return await transcode(file, { audioCodec: 'opus', audioBitrate: target.audioBitrate })
     }
     // Fallback to ffmpeg.wasm
     return await transcodeWithFfmpeg(file, target)
   }
   ```

7. **`fallback.js`** — ffmpeg.wasm transcoding:
   ```js
   let ffmpeg = null
   async function getFfmpeg() {
     if (ffmpeg) return ffmpeg
     const { createFFmpeg, fetchFile } = await import('@ffmpeg/ffmpeg')
     ffmpeg = createFFmpeg({ log: false })
     await ffmpeg.load()
     return ffmpeg
   }
   
   export async function transcodeWithFfmpeg(file, target) {
     const ff = await getFfmpeg()
     const inputName = 'input.' + extensionFor(file.type)
     const outputName = 'output.webm'
     ff.FS('writeFile', inputName, await fetchFile(file))
     await ff.run('-i', inputName, ...buildArgs(target), outputName)
     const output = ff.FS('readFile', outputName)
     ff.FS('unlink', inputName)
     ff.FS('unlink', outputName)
     return new Blob([output.buffer], { type: 'video/webm' })
   }
   ```

   ffmpeg.wasm is loaded lazily (only when needed) to avoid the 30MB cost on browsers that don't need it.

8. **`thumbnail.js`** — 128×128 WebP thumbnail:
   ```js
   export async function generateThumbnail(sourceBlob) {
     const bitmap = await createImageBitmap(sourceBlob)
     const canvas = new OffscreenCanvas(128, 128)
     const ctx = canvas.getContext('2d')
     
     // Cover fit
     const scale = Math.max(128 / bitmap.width, 128 / bitmap.height)
     const w = bitmap.width * scale
     const h = bitmap.height * scale
     const x = (128 - w) / 2
     const y = (128 - h) / 2
     ctx.drawImage(bitmap, x, y, w, h)
     
     return await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
   }
   ```

9. **`poster.js`** — extract first frame of video:
   ```js
   export async function extractPoster(videoFile, atTimeMs = 1000) {
     const video = document.createElement('video')
     video.src = URL.createObjectURL(videoFile)
     video.currentTime = atTimeMs / 1000
     await new Promise(r => video.addEventListener('seeked', r, { once: true }))
     
     const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight)
     canvas.getContext('2d').drawImage(video, 0, 0)
     const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
     
     URL.revokeObjectURL(video.src)
     return blob
   }
   ```

10. **`strip-metadata.js`** — remove EXIF/GPS/XMP/IPTC/ICC/ID3:
    ```js
    export async function stripMetadata(blob) {
      if (blob.type.startsWith('image/')) {
        // Re-encode via canvas (naturally strips all metadata)
        const bitmap = await createImageBitmap(blob)
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        canvas.getContext('2d').drawImage(bitmap, 0, 0)
        return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
      }
      
      if (blob.type.startsWith('video/')) {
        // Transcode (already strips metadata)
        return blob
      }
      
      if (blob.type.startsWith('audio/')) {
        // Re-encode via WebAudio (strips ID3)
        const arrayBuffer = await blob.arrayBuffer()
        const audioContext = new AudioContext()
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer)
        return await encodeAudioBuffer(audioBuffer, blob.type)
      }
      
      return blob
    }
    ```

    Documents (PDFs, etc.) are NOT modified — they're uploaded as-is. Per spec §9.5.

11. **`worker-pool.js`** — concurrency management:
    ```js
    class WorkerPool {
      constructor(concurrency = 2) {
        this.concurrency = concurrency
        this.queue = []
        this.active = 0
      }
      
      async run(task) {
        return new Promise((resolve, reject) => {
          this.queue.push({ task, resolve, reject })
          this.tick()
        })
      }
      
      tick() {
        while (this.active < this.concurrency && this.queue.length > 0) {
          const { task, resolve, reject } = this.queue.shift()
          this.active++
          task().then(
            v => { this.active--; resolve(v); this.tick() },
            e => { this.active--; reject(e); this.tick() }
          )
        }
      }
    }
    ```

    Concurrency cap: 2 on desktop/tablet, 1 on mobile. Per spec §9.2.

12. **Progress reporting** — every transcode operation accepts `{ onProgress }`:
    ```js
    onProgress({ percent, stage })
    ```
    Stages: `probing`, `transcoding`, `thumbnailing`, `stripping`, `encrypting`, `uploading`.

13. **Cancellation** — every operation accepts `{ signal }`. Long operations check `signal.aborted` between chunks and abort cleanly.

14. **Failure mode** — if transcoding fails (unsupported codec, corrupt file):
    - Fall back to passthrough: upload the original file unprocessed
    - Mark the message as `quality: 'passthrough'`
    - Show a small badge in the UI ("original file")

**Constraints:**

- Do not block the main thread. All transcoding goes through workers (WebCodecs runs in a worker; ffmpeg.wasm has its own worker).
- Do not exceed the concurrency cap. Queue the rest.
- Do not skip metadata stripping for images or audio. This is a security/privacy requirement.
- Do not attempt WebCodecs on browsers where V2-V-15 shows it unavailable — go straight to ffmpeg.wasm.
- Do not load ffmpeg.wasm unless needed. The 30MB download is significant.

**Acceptance criteria:**

1. `probe(file)` correctly identifies image, video, audio, or file category.
2. Image transcode produces AVIF (or WebP fallback) at the correct dimensions for each preset.
3. Video transcode produces WebM/VP9 with the correct resolution and bitrate.
4. Audio transcode produces WebM/Opus.
5. Thumbnail is 128×128 WebP.
6. Video poster frame is extracted.
7. Metadata is stripped from all images (verify with an EXIF-tagged JPEG — the output has no EXIF).
8. Audio ID3 tags are stripped.
9. Documents are not modified.
10. Concurrency cap respected (2 max on desktop, 1 on mobile).
11. Progress reports per stage.
12. Cancellation works.
13. Transcode failure falls back to passthrough.
14. ffmpeg.wasm only loads when needed.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "media pipeline"
# Unit tests:
#   - probe each category
#   - transcode a sample image at each preset
#   - verify metadata stripped
#   - verify thumbnail dimensions
#   - cancel mid-transcode
```

**Out of scope:**

- Encryption (V2-80)
- Upload (V2-81)
- Rendering (V2-83)
- Voice message integration (V2-84, V2-119 update)

**Notes for future readers:**

The media pipeline is the heaviest part of Phase J. It transforms arbitrary user files into standard, encrypted, uploadable blobs. Every detail matters — the exact codec, the pixel dimensions, the metadata stripping — because failures here mean users see broken or non-private media.

The preset system is user-facing (Settings → Media & Storage → Transcode quality). Default Balanced is a reasonable tradeoff between file size and visual quality for most use cases.

Metadata stripping via re-encoding is thorough but lossy for images (recompresses). For screenshots this is fine. For photos with careful color management, it slightly degrades quality. The spec accepts this — the privacy benefit outweighs the quality cost.

Video transcoding is slow. A 1-minute 1080p video takes 20-60 seconds on a modern laptop, longer on mobile. This is why the composer shows per-file progress and allows cancellation. The user knows what's happening.

The ffmpeg.wasm fallback is a heavy lifeline. When WebCodecs works, we never load it. When WebCodecs fails (old Safari, unusual codec), ffmpeg saves the day. It's worth the 30MB lazy load because it makes transcoding work everywhere.

Passthrough on failure means the user's file gets sent unprocessed. Not ideal, but better than "we couldn't transcode it, try again" — the file still works, just larger or with metadata intact. A badge indicates the fallback so the user knows what happened.

---

### V2-80 C2SP chunked encryption library

**Size:** M
**Spec reference:** Client Spec §8.4 (C2SP attachment encryption), Server Spec §5.13

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           └── c2sp.js                 (chunk encryption, range translation)
```

**Requirements:**

1. **C2SP format** — per Client Spec §8.4:
   ```
   1. input_key = random 32 bytes
   2. salt = random 24 bytes
   3. context = "attachment" || 0x00 || purpose || 0x00 || room_id
   4. info = "c2sp.org/chunked-encryption@v1+" || "AEAD_AES_256_GCM" || 0x00 || salt || context
   5. key_material = HKDF-Expand(input_key, info, 76)
   6. file_key = key_material[0..32]
      base_nonce = key_material[32..44]
      commitment = key_material[44..76]
   7. header = salt || commitment
   8. For chunk i: nonce_i = base_nonce XOR i
   9. Ciphertext = header || encrypted_chunks
   ```

2. **Purpose values** (per Client Spec §8.4):
   - `"message"` — regular message attachments
   - `"room-avatar"` — room avatars
   - `"user-avatar"` — user profile images
   - `"session-icon"` — session icons
   - `"sticker"` — custom stickers

3. **Encryption**:
   ```js
   export async function encryptAttachment(plaintext, { purpose, roomId, bucketSizes }) {
     // 1. Pad plaintext to nearest bucket
     const paddedSize = padToBucket(plaintext.length, bucketSizes)
     const padded = new Uint8Array(paddedSize)
     padded.set(plaintext, 0)
     
     // 2. Generate keys
     const inputKey = crypto.getRandomValues(new Uint8Array(32))
     const salt = crypto.getRandomValues(new Uint8Array(24))
     
     // 3. Derive file_key, base_nonce, commitment
     const context = concatUTF8('attachment', [0], purpose, [0], roomId)
     const info = concatUTF8('c2sp.org/chunked-encryption@v1+', 'AEAD_AES_256_GCM', [0], salt, context)
     const keyMaterial = await hkdfExpand(inputKey, info, 76)
     const fileKey = keyMaterial.slice(0, 32)
     const baseNonce = keyMaterial.slice(32, 44)
     const commitment = keyMaterial.slice(44, 76)
     
     // 4. Build header
     const header = new Uint8Array(48)
     header.set(salt, 0)
     header.set(commitment, 24)
     
     // 5. Encrypt chunks (16KB each)
     const chunkSize = 16384
     const chunks = []
     for (let i = 0; i * chunkSize < paddedSize; i++) {
       const chunk = padded.slice(i * chunkSize, (i + 1) * chunkSize)
       const nonce = xorNonce(baseNonce, i)
       const ciphertext = await aesGcmEncrypt(fileKey, nonce, chunk)
       chunks.push(ciphertext)
     }
     
     // 6. Concatenate
     const output = new Uint8Array(48 + chunks.reduce((a, c) => a + c.length, 0))
     output.set(header, 0)
     let offset = 48
     for (const chunk of chunks) {
       output.set(chunk, offset)
       offset += chunk.length
     }
     
     return {
       ciphertext: output,
       inputKey,       // Included in MLS payload for decryption
       salt,
       paddedSize,
       plaintextSize: plaintext.length,
       chunkCount: chunks.length
     }
   }
   ```

4. **Decryption**:
   ```js
   export async function decryptAttachment(ciphertext, inputKey, roomId, purpose) {
     const header = ciphertext.slice(0, 48)
     const salt = header.slice(0, 24)
     const commitment = header.slice(24, 48)
     
     const context = concatUTF8('attachment', [0], purpose, [0], roomId)
     const info = concatUTF8('c2sp.org/chunked-encryption@v1+', 'AEAD_AES_256_GCM', [0], salt, context)
     const keyMaterial = await hkdfExpand(inputKey, info, 76)
     const fileKey = keyMaterial.slice(0, 32)
     const baseNonce = keyMaterial.slice(32, 44)
     const expectedCommitment = keyMaterial.slice(44, 76)
     
     // Verify commitment
     if (!constantTimeEqual(commitment, expectedCommitment)) {
       throw new Error('Commitment mismatch — ciphertext corrupted or key wrong')
     }
     
     // Decrypt chunks
     const chunkSize = 16384
     const encryptedChunkSize = chunkSize + 16  // + GCM tag
     const totalChunks = (ciphertext.length - 48) / encryptedChunkSize
     const plaintext = new Uint8Array(totalChunks * chunkSize)
     
     for (let i = 0; i < totalChunks; i++) {
       const start = 48 + i * encryptedChunkSize
       const end = start + encryptedChunkSize
       const encryptedChunk = ciphertext.slice(start, end)
       const nonce = xorNonce(baseNonce, i)
       const decrypted = await aesGcmDecrypt(fileKey, nonce, encryptedChunk)
       plaintext.set(decrypted, i * chunkSize)
     }
     
     // Strip padding (caller knows original size from manifest)
     return plaintext
   }
   ```

5. **Range request translation** — for streaming media:
   ```js
   export function translateRange(plaintextStart, plaintextEnd) {
     const CHUNK_SIZE = 16384
     const ENCRYPTED_CHUNK_SIZE = CHUNK_SIZE + 16
     const HEADER_SIZE = 48
     
     const startChunk = Math.floor(plaintextStart / CHUNK_SIZE)
     const endChunk = Math.floor(plaintextEnd / CHUNK_SIZE)
     
     const encryptedStart = HEADER_SIZE + startChunk * ENCRYPTED_CHUNK_SIZE
     const encryptedEnd = HEADER_SIZE + (endChunk + 1) * ENCRYPTED_CHUNK_SIZE - 1
     
     return { encryptedStart, encryptedEnd, startChunk, endChunk }
   }
   ```

   When the client wants to seek to time T in a video, it computes the plaintext byte offset, translates to the encrypted byte range, fetches only those chunks, decrypts, and constructs a partial media stream.

6. **Helper: `xorNonce`** — XOR the last 4 bytes of base nonce with chunk counter:
   ```js
   function xorNonce(baseNonce, counter) {
     const nonce = new Uint8Array(baseNonce)
     // Assume counter fits in 4 bytes (up to 16TB per file, plenty)
     const counterBytes = new Uint8Array(4)
     new DataView(counterBytes.buffer).setUint32(0, counter, false)
     for (let i = 0; i < 4; i++) {
       nonce[baseNonce.length - 4 + i] ^= counterBytes[i]
     }
     return nonce
   }
   ```

7. **Helper: `padToBucket`**:
   ```js
   function padToBucket(size, bucketSizes) {
     for (const bucket of bucketSizes) {
       if (size <= bucket) return bucket
     }
     return bucketSizes[bucketSizes.length - 1]
   }
   ```

   Bucket sizes come from capabilities (`attachment_bucket_sizes`). Typical: `[1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 104857600]`.

8. **Purpose constants**:
   ```js
   export const PURPOSE = {
     MESSAGE: 'message',
     ROOM_AVATAR: 'room-avatar',
     USER_AVATAR: 'user-avatar',
     SESSION_ICON: 'session-icon',
     STICKER: 'sticker'
   }
   ```

9. **File ID computation** — SHA-256 of the padded ciphertext:
   ```js
   export async function computeFileId(ciphertext) {
     const hash = await crypto.subtle.digest('SHA-256', ciphertext)
     return base64UrlEncode(new Uint8Array(hash))
   }
   ```

   This is the content-addressed identifier. Same plaintext + same keys = same padded ciphertext ≠ same file ID because keys are random per upload.

   Actually, the file ID is of the CIPHERTEXT, which includes random keys. So the same file uploaded twice produces different file IDs. This is by design — content addressing is on the encrypted blob, not the plaintext.

10. **Test vectors** — include a known-answer test to verify interoperability with the server:
    ```js
    // Fixed input, fixed key, expected output
    // This proves our implementation matches the server's C2SP library
    ```

    Use the C2SP test vectors from the upstream spec if available.

**Constraints:**

- Do not reuse keys across uploads. `input_key` and `salt` are generated fresh per file.
- Do not skip commitment verification on decrypt. It detects tampering.
- Do not attempt decryption without the `input_key`. The key is included in the MLS payload; without it, the file is inaccessible.
- Do not use the wrong purpose. Purpose affects the derived key; using `"message"` for an avatar produces an incorrect key for the avatar's expected purpose.

**Acceptance criteria:**

1. `encryptAttachment` produces a valid C2SP ciphertext for known input.
2. Decrypt round-trips correctly.
3. Commitment verification catches tampered ciphertext.
4. Range translation is correct for edge cases (0, mid-chunk, end-of-file).
5. Decrypting with wrong `input_key` throws commitment mismatch.
6. Decrypting with wrong purpose throws commitment mismatch.
7. Padding to bucket size works with various input sizes.
8. File ID is stable for the same ciphertext.
9. Test vectors pass.
10. Large files (100MB) encrypt/decrypt without memory issues.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "c2sp"
# Unit tests:
#   - encrypt/decrypt round trip
#   - tampered ciphertext rejected
#   - range translation math
#   - test vectors from C2SP spec
#   - large file handling
```

**Out of scope:**

- Uploading the ciphertext (V2-81)
- Downloading and decrypting (V2-82)
- Streaming decrypt during playback (V2-83 handles for media)

**Notes for future readers:**

C2SP chunked encryption is a standard format (from the C2SP project). The client implementation must be byte-exact with the server's reference implementation. If our key derivation, padding, or chunk layout differs by a single byte, decryption fails.

The commitment in the header is a security feature. It's derived from the same key material as the file key and base nonce. If an attacker swaps the ciphertext with another (say, a different file with a valid header), the commitment won't match the derived value from `input_key` — decryption fails immediately. This prevents certain classes of substitution attacks.

The chunk size (16384) is fixed by C2SP. Every implementation uses the same chunk size, which enables range requests to be translated the same way everywhere.

Range translation is essential for streaming media. Without it, seeking in a video would require downloading and decrypting the entire file. With it, the client fetches only the chunks containing the target timestamp's bytes.

The bucket sizes for padding are server-configured. This matters for privacy — if the padded sizes are coarse (few buckets), all files within a bucket look identical in size to the server. If the buckets are fine-grained, files leak approximate sizes. The server's default (from capabilities) picks a balance.

The `input_key` is critical. It's generated per-file, included in the MLS-encrypted payload, and never leaves the client-server exchange except inside the encrypted message. Without it, the ciphertext is undecryptable.

---

## 5. Wave 2 — Upload and download flows

---

### V2-81 Attachment upload flow

**Size:** L
**Spec reference:** Client Spec §10.1 (Upload flow), Server Spec §8.6

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── attachments/
│           ├── upload.js                 (orchestrates the full flow)
│           ├── presign.js                (presigned URL refresh for S3)
│           └── api.js                    (server endpoints)
```

**Requirements:**

1. **Full upload flow** — per Client Spec §10.1:
   ```
   1. User attaches file(s)
   2. Probe with Mediabunny
   3. Transcode per preset (worker pool)
   4. Extract poster frame (video)
   5. Generate 128×128 thumbnail
   6. Strip metadata
   7. Compute padded size; pad plaintext to bucket
   8. Chunk per C2SP
   9. Derive key, nonce, commitment
   10. Encrypt chunks
   11. Compute SHA-256 of padded ciphertext (file_id)
   12. Upload ciphertext (POST /rooms/:id/attachments)
   13. Send MLS message with manifest
   ```

2. **`upload.js`** — orchestrator:
   ```js
   export async function uploadAttachment(file, { roomId, preset = 'balanced', signal, onProgress }) {
     // 1. Probe
     onProgress({ percent: 0, stage: 'probing' })
     const info = await probe(file)
     
     // 2. Transcode if needed
     onProgress({ percent: 10, stage: 'transcoding' })
     let processed = file
     if (info.category === 'image') {
       processed = (await transcodeImage(file, preset)).blob
     } else if (info.category === 'video') {
       processed = await transcodeVideo(file, preset, signal)
     } else if (info.category === 'audio') {
       processed = await transcodeAudio(file, preset)
     }
     
     // 3. Generate thumbnail + poster
     onProgress({ percent: 40, stage: 'thumbnailing' })
     let thumbnail = null
     if (info.category === 'image' || info.category === 'video') {
       const thumbSource = info.category === 'video' 
         ? await extractPoster(processed)
         : processed
       thumbnail = await generateThumbnail(thumbSource)
     }
     
     // 4. Strip metadata
     onProgress({ percent: 50, stage: 'stripping' })
     processed = await stripMetadata(processed)
     
     // 5. Pad + encrypt
     onProgress({ percent: 60, stage: 'encrypting' })
     const plaintext = new Uint8Array(await processed.arrayBuffer())
     const encrypted = await encryptAttachment(plaintext, {
       purpose: 'message',
       roomId,
       bucketSizes: capabilities.get().attachment_bucket_sizes
     })
     
     // 6. Encrypt thumbnail (same purpose, same room)
     let encryptedThumbnail = null
     if (thumbnail) {
       const thumbPlain = new Uint8Array(await thumbnail.arrayBuffer())
       encryptedThumbnail = await encryptAttachment(thumbPlain, {
         purpose: 'message',
         roomId,
         bucketSizes: capabilities.get().attachment_bucket_sizes
       })
     }
     
     // 7. Compute file_id
     const fileId = await computeFileId(encrypted.ciphertext)
     const thumbnailFileId = encryptedThumbnail 
       ? await computeFileId(encryptedThumbnail.ciphertext) 
       : null
     
     // 8. Upload
     onProgress({ percent: 75, stage: 'uploading' })
     await uploadCiphertext(fileId, encrypted.ciphertext, { signal })
     if (encryptedThumbnail) {
       await uploadCiphertext(thumbnailFileId, encryptedThumbnail.ciphertext, { signal })
     }
     
     // 9. Return manifest for MLS payload
     onProgress({ percent: 100, stage: 'done' })
     return {
       fileId,
       thumbnailFileId,
       inputKey: bytesToBase64Url(encrypted.inputKey),
       paddedSize: encrypted.paddedSize,
       plaintextSize: encrypted.plaintextSize,
       chunkCount: encrypted.chunkCount,
       contentType: processed.type,
       fileName: file.name,
       // Thumbnail metadata
       thumbnailKey: encryptedThumbnail ? bytesToBase64Url(encryptedThumbnail.inputKey) : null,
       thumbnailPaddedSize: encryptedThumbnail?.paddedSize,
       thumbnailPlaintextSize: encryptedThumbnail?.plaintextSize,
       thumbnailContentType: thumbnail?.type
     }
   }
   ```

3. **`uploadCiphertext`** — sends the encrypted blob to the server:
   ```js
   async function uploadCiphertext(fileId, ciphertext, { signal }) {
     const response = await fetch(`/api/v1/attachments/${fileId}`, {
       method: 'POST',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/octet-stream',
         'X-Content-Length': ciphertext.length.toString()
       },
       body: ciphertext,
       signal
     })
     if (!response.ok) throw new Error(`Upload failed: ${response.status}`)
   }
   ```

   **Presigned URL flow (S3 backend):** if `capabilities.storage_presign_supported`:
   ```js
   async function uploadCiphertext(fileId, ciphertext, { signal }) {
     // 1. Get presigned URL
     const { url } = await fetch(`/api/v1/attachments/${fileId}/presign`, {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       body: JSON.stringify({ expires_in_seconds: 3600 })
     }).then(r => r.json())
     
     // 2. Upload directly to S3
     const response = await fetch(url, {
       method: 'PUT',
       body: ciphertext,
       signal
     })
     if (!response.ok) throw new Error(`S3 upload failed: ${response.status}`)
     
     // 3. Notify server that upload is complete
     await fetch(`/api/v1/attachments/${fileId}/complete`, {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` }
     })
   }
   ```

   For filesystem backend (`storage_presign_supported: false`), the first version (POST to `/api/v1/attachments/:id`) is used.

4. **Resumable uploads** — for large files, support resumption:
   ```js
   // Server tracks received bytes per file_id
   // Client queries state, resumes from last byte
   async function resumeUpload(fileId, ciphertext, { signal, onProgress }) {
     const { uploaded_bytes } = await fetch(`/api/v1/attachments/${fileId}/status`, {
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` }
     }).then(r => r.json())
     
     const remaining = ciphertext.slice(uploaded_bytes)
     await fetch(`/api/v1/attachments/${fileId}/append`, {
       method: 'PATCH',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/octet-stream',
         'X-Offset': uploaded_bytes.toString()
       },
       body: remaining,
       signal
     })
   }
   ```

   Server endpoint must exist for this; if not, do full-file upload on retry.

5. **Failure handling:**
   - Network error → retry up to 3 times with backoff
   - 413 (file too large) → check `effective_max_file_size_bytes`, offer P2P (V2-87)
   - 500 → retry with backoff, then surface error
   - 429 → wait `Retry-After`, retry

6. **Message assembly** — after successful upload, the attachment metadata is embedded in the MLS message payload:
   ```js
   const messagePayload = {
     text: captionText || '',
     content_type: 'attachment',
     attachment: {
       file_id: fileId,
       thumbnail_file_id: thumbnailFileId,
       input_key: bytesToBase64Url(encrypted.inputKey),
       thumbnail_key: encryptedThumbnail ? bytesToBase64Url(encryptedThumbnail.inputKey) : null,
       padded_size: encrypted.paddedSize,
       plaintext_size: encrypted.plaintextSize,
       chunk_count: encrypted.chunkCount,
       content_type: processed.type,
       file_name: file.name,
       width: info.width,
       height: info.height,
       duration: info.duration
     }
   }
   ```

   The message itself goes through the normal MLS send flow from Phase H. The attachment metadata is inside the encrypted message — the server never sees file names, dimensions, or the `input_key`.

7. **Multiple attachments** — the composer (V2-84) supports up to 10 attachments per message. Each goes through the upload flow independently, but they're batched into one message:
   ```js
   const attachments = await Promise.all(
     files.map(f => uploadAttachment(f, { roomId, preset, signal }))
   )
   const messagePayload = {
     text: captionText || '',
     content_type: 'attachments',
     attachments: attachments.map(a => ({ /* metadata */ }))
   }
   ```

   Upload in parallel with concurrency cap 2 to avoid saturating the network.

8. **Voice message integration** — Phase I's local-only voice message flow is updated here. Voice messages use the same upload pipeline:
   ```js
   // In voice message send flow
   const upload = await uploadAttachment(audioBlob, { roomId, preset, signal })
   const messagePayload = {
     content_type: 'voice',
     voice_duration_ms: durationMs,
     voice_peaks: peaks,
     attachment: upload
   }
   ```

   The voice message now plays on other devices, not just locally.

9. **Cancellation** — abort signal propagates through all stages. If cancelled mid-upload, the server may have partial data (filesystem backend) or a presigned URL that expires (S3). Both are cleaned up by background tasks (server-side).

10. **`api.js`** — typed wrappers for server endpoints:
    ```js
    export const attachmentsApi = {
      upload: (fileId, blob, { signal }) => { /* ... */ },
      presign: (fileId, ttl) => { /* ... */ },
      complete: (fileId) => { /* ... */ },
      status: (fileId) => { /* ... */ },
      download: (fileId, { range, signal }) => { /* ... */ },
      delete: (fileId) => { /* ... */ }
    }
    ```

**Constraints:**

- Do not upload plaintext. The file must be encrypted before upload.
- Do not include the encryption key in the request body. Keys go in the MLS payload, not the upload.
- Do not skip thumbnail generation for images/videos. The thumbnail is required for the media grid and attachment rendering.
- Do not upload the original file when transcoding succeeds. The transcoded version saves bandwidth and storage.
- Do not exceed `effective_max_file_size_bytes` per attachment (checked after padding). If exceeded, refuse and offer P2P.
- Do not upload without a valid MLS group. If the user is not in the MLS group for the room, upload fails at the message send step.

**Acceptance criteria:**

1. Image upload: encrypted + uploaded + MLS message sent + recipient decrypts.
2. Video upload: transcoded + encrypted + uploaded + MLS message sent + recipient plays.
3. Document upload: encrypted + uploaded + MLS message sent + recipient opens.
4. Voice message upload: encrypted + uploaded + recipient plays (replaces Phase I's stub).
5. Multiple attachments: batched into one message.
6. Progress reports through all stages.
7. Cancellation stops the upload.
8. Presigned URL path works when `storage_presign_supported: true`.
9. Filesystem path works when `storage_presign_supported: false`.
10. Files exceeding room limit → P2P offer (V2-87).
11. Failure retry works.
12. Server never receives plaintext (verify via network inspection).
13. Thumbnail is generated and uploaded for images and videos.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "upload"
# Playwright:
#   - attach image → assert upload progress → assert message appears
#   - attach video → assert transcode → assert playback
#   - attach document → assert download works
#   - attach oversized file → assert P2P offer
#   - cancel mid-upload → assert no message
```

**Out of scope:**

- Download and decryption (V2-82)
- Rendering (V2-83)
- Composer UI (V2-84)
- P2P fallback (V2-86)

**Notes for future readers:**

The upload flow is a long chain of transformations, each of which can fail. The error handling at each stage matters — a transcode failure doesn't block the upload (passthrough); an upload failure retries; an MLS send failure leaves the message queued in the outbox.

The distinction between "server endpoints" in the flow matters. The `POST /attachments/:id` endpoint may or may not exist depending on the backend. With S3 presigned URLs, the flow is: presign → PUT to S3 → notify server. Without, the flow is: POST to server. The client detects which path to use via `capabilities.storage_presign_supported`.

The `input_key` is the critical piece for decryption. It's derived per-file, embedded in the MLS payload, and never sent to the server outside the encrypted message. An attacker who intercepts the ciphertext upload doesn't have the key — they only have encrypted bytes.

Thumbnails are encrypted separately from the main file. This lets the media grid load thumbnails without decrypting full files. Each thumbnail has its own `input_key` and `file_id`.

Multiple attachments are batched because a single message with 5 images is better UX than 5 separate messages. The composer preview screen (V2-84) shows all attachments before send.

The voice message integration here is the actual flip from Phase I's stub. Phase I recorded and stored locally; Phase J uploads to the server, so other users can hear the message. This is a small change to the voice message send flow but a big user-facing feature.

---

### V2-82 Attachment download flow

**Size:** M
**Spec reference:** Client Spec §10.2 (Download flow)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── attachments/
│           └── download.js              (single GET, chunk fetch, ranges)
```

**Requirements:**

1. **Download strategy** per spec §10.2:
   - Files ≤ 1 MB: single GET (whole file)
   - Files > 1 MB: lazy chunk fetch
   - Media (audio/video): always lazy (range-based)

   "Lazy" means: fetch only the bytes needed for the current view. For playback, the client fetches chunks around the playhead. For thumbnails, fetch the thumbnail separately (already small).

2. **Single GET** (small files):
   ```js
   async function downloadWhole(fileId, { signal }) {
     const response = await fetch(`/api/v1/attachments/${fileId}`, {
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       signal
     })
     if (!response.ok) throw new Error(`Download failed: ${response.status}`)
     return new Uint8Array(await response.arrayBuffer())
   }
   ```

3. **Presigned URL download** (S3):
   ```js
   async function downloadWhole(fileId, { signal }) {
     const { url } = await fetch(`/api/v1/attachments/${fileId}/presign`, {
       method: 'POST',
       headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
       body: JSON.stringify({ expires_in_seconds: 3600 })
     }).then(r => r.json())
     
     const response = await fetch(url, { signal })
     return new Uint8Array(await response.arrayBuffer())
   }
   ```

4. **Range download** (large files, media):
   ```js
   async function downloadRange(fileId, encryptedStart, encryptedEnd, { signal }) {
     const response = await fetch(`/api/v1/attachments/${fileId}/range`, {
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Range': `bytes=${encryptedStart}-${encryptedEnd}`
       },
       signal
     })
     if (!response.ok) throw new Error(`Range download failed: ${response.status}`)
     return new Uint8Array(await response.arrayBuffer())
   }
   ```

   Uses the `translateRange` function from V2-80 to compute encrypted byte range from plaintext byte range.

5. **Lazy download with caching** — the key piece for streaming:
   ```js
   class ChunkedDownloader {
     constructor(fileId, { totalSize, chunkCount, inputKey, signal }) {
       this.fileId = fileId
       this.totalSize = totalSize
       this.chunkCount = chunkCount
       this.inputKey = inputKey
       this.signal = signal
       this.chunks = new Map()  // chunkIndex → decrypted bytes
       this.downloading = new Map()  // chunkIndex → Promise
     }
     
     async getChunk(index) {
       if (this.chunks.has(index)) return this.chunks.get(index)
       if (this.downloading.has(index)) return this.downloading.get(index)
       
       const promise = this._downloadChunk(index)
       this.downloading.set(index, promise)
       
       try {
         const data = await promise
         this.chunks.set(index, data)
         this.downloading.delete(index)
         return data
       } catch (err) {
         this.downloading.delete(index)
         throw err
       }
     }
     
     async _downloadChunk(index) {
       const { encryptedStart, encryptedEnd } = translateRange(index * 16384, (index + 1) * 16384 - 1)
       const encrypted = await downloadRange(this.fileId, encryptedStart, encryptedEnd, { signal: this.signal })
       return await decryptChunk(encrypted, this.inputKey, index)
     }
     
     async getRange(plaintextStart, plaintextEnd) {
       const startChunk = Math.floor(plaintextStart / 16384)
       const endChunk = Math.floor(plaintextEnd / 16384)
       
       const chunks = await Promise.all(
         Array.from({ length: endChunk - startChunk + 1 }, (_, i) => this.getChunk(startChunk + i))
       )
       
       const result = new Uint8Array((endChunk - startChunk + 1) * 16384)
       chunks.forEach((chunk, i) => result.set(chunk, i * 16384))
       
       // Slice to exact range
       const offsetStart = plaintextStart - startChunk * 16384
       const offsetEnd = offsetStart + (plaintextEnd - plaintextStart + 1)
       return result.slice(offsetStart, offsetEnd)
     }
   }
   ```

6. **Media playback via chunked download** — for videos and audio, wrap the chunked downloader in a `MediaSource`:
   ```js
   async function setupMediaStream(videoEl, downloader, mimeType) {
     const mediaSource = new MediaSource()
     videoEl.src = URL.createObjectURL(mediaSource)
     
     await new Promise(resolve => mediaSource.addEventListener('sourceopen', resolve))
     
     const sourceBuffer = mediaSource.addSourceBuffer(mimeType)
     let currentTime = 0
     
     // Download chunks as needed as the video plays
     videoEl.addEventListener('seeking', async () => {
       const newTime = videoEl.currentTime
       // Estimate byte offset from time (needs duration + total bytes)
       const byteOffset = (newTime / videoEl.duration) * downloader.totalSize
       const range = await downloader.getRange(byteOffset, byteOffset + 1024 * 1024)
       sourceBuffer.appendBuffer(range)
     })
   }
   ```

   **Note:** this is complex. For v1, a simpler approach: download the full encrypted file, decrypt in chunks, assemble into a `Blob`, and use the blob URL directly. This requires full download first (bad for large videos) but works reliably.

   **Decision:** Phase J ships the simpler "download full then play" approach for videos. Streaming via `MediaSource` and byte-range seeking is a v1.1 improvement. Document the limitation.

7. **Download thumbnail separately** — thumbnails have their own `file_id`, so:
   ```js
   async function downloadThumbnail(thumbnailFileId, thumbnailKey, { signal }) {
     const encrypted = await downloadWhole(thumbnailFileId, { signal })
     return await decryptAttachment(encrypted, base64ToBytes(thumbnailKey), roomId, 'message')
   }
   ```

   Thumbnails are always < 1MB, so single GET is always used.

8. **Caching** — decrypted blobs are cached per `file_id` in the blob URL lifecycle (V2-85):
   ```js
   async function getDecryptedBlob(fileId, inputKey, roomId, { signal }) {
     const cached = blobCache.get(fileId)
     if (cached) return cached
     
     const encrypted = await downloadWhole(fileId, { signal })
     const decrypted = await decryptAttachment(encrypted, base64ToBytes(inputKey), roomId, 'message')
     const blob = new Blob([decrypted], { type: detectMimeType(decrypted) })
     
     blobCache.set(fileId, blob)
     return blob
   }
   ```

   Cache is bounded (max 100 blobs, LRU eviction). Blob URLs are generated on-demand from cached blobs.

9. **Presigned URL expiry** — presigned URLs expire. If a download starts, the URL is fetched first, then used. If download takes longer than TTL (rare, TTL is usually 1 hour), the download may fail mid-flight. Handle by refreshing the presigned URL and retrying.

10. **Failure handling:**
    - 401 → redirect to login (unusual for a user who's already authenticated)
    - 403 → remove from local store, show "Attachment no longer available"
    - 404 → same
    - 500 → retry with backoff
    - 429 → wait Retry-After

11. **Progress reporting** — for large downloads:
    ```js
    onProgress({ percent, bytesDownloaded, totalBytes })
    ```

**Constraints:**

- Do not download the full file when only a thumbnail is needed. Fetch the thumbnail separately.
- Do not cache decrypted blobs longer than needed. LRU eviction on V2-85.
- Do not store decrypted blobs in SQLite. Blobs stay in memory (blob URLs) only.
- Do not attempt to download attachments that don't exist (404). Trust the MLS payload's reference.
- For videos, do not attempt streaming via MediaSource in v1. Download full, decrypt, play.

**Acceptance criteria:**

1. Small file (< 1MB) downloads in one request, decrypts correctly.
2. Thumbnail downloads separately, decrypts correctly.
3. Video downloads, decrypts, plays from blob URL.
4. Audio downloads, decrypts, plays.
5. Document downloads, decrypts, enables "Open in app".
6. Presigned URL path works when supported.
7. Filesystem path works when not.
8. Caching prevents re-downloads (fetch the same image twice, only one request).
9. LRU eviction bounds memory (100 blobs max).
10. Failure cases surface with meaningful messages.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "download"
# Playwright:
#   - send attachment from A, B downloads
#   - verify decrypted content matches original
#   - verify caching (count network requests)
#   - test all file types
```

**Out of scope:**

- Streaming playback (v1.1)
- Range-based seeking during playback (v1.1)
- Chunk prefetching beyond what's needed (v1.1)

**Notes for future readers:**

The download flow is simpler than upload because there's no transcoding or metadata processing — just download and decrypt. But the caching and blob URL lifecycle make it non-trivial for the UI.

The single-GET vs lazy-download split matters for bandwidth. A user scrolling through a room with 50 images should see thumbnails instantly (from a single small GET each) but only download full images when tapped. Lazy download makes this efficient.

For videos, v1's "download full then play" is a conscious tradeoff. Streaming via `MediaSource` requires careful buffering, seek handling, and error recovery that's out of scope for Phase J. A 5MB video downloads in a few seconds on decent network — acceptable for v1.

Presigned URLs are the standard pattern for direct-to-S3 uploads and downloads. The URL contains authentication as query params, so no headers needed. The server doesn't handle the actual bytes — just signs the URL. This is why the client fetches `/presign` first, then hits S3 directly.

LRU caching bounds memory. Without it, a user who scrolls through 500 images would exhaust memory. With 100 max (roughly 10MB for typical images), memory stays reasonable.

---

## 6. Wave 3 — Rendering and composer UI

---

### V2-83 Attachment rendering components

**Size:** M
**Spec reference:** Client Spec §10.5 (Icon mapping), §11.6 (Multi-attachment layout)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           ├── message-attachment.html         (replaces Phase F stub)
│           ├── message-image.html              (inline image with thumbnail)
│           ├── message-video.html              (poster + play button)
│           ├── message-audio.html              (audio player)
│           ├── message-document.html           (file card)
│           └── attachment-grid.html            (multi-attachment layout)
```

**Requirements:**

1. **`<message-attachment>`** — dispatcher that renders based on `content_type`:
   ```js
   getters: {
     kind: ({ state }) => {
       if (state.contentType?.startsWith('image/')) return 'image'
       if (state.contentType?.startsWith('video/')) return 'video'
       if (state.contentType?.startsWith('audio/')) return 'audio'
       return 'document'
     }
   }
   ```

   Renders the appropriate child component in `client()` by creating the element and appending.

2. **`<message-image>`** — inline image with progressive loading:
   ```html
   <template id="message-image">
     <button class="image-wrapper" ref="btn" style="aspect-ratio: {{ aspect }}">
       <img
         class="thumbnail"
         src="{{ thumbnailUrl }}"
         alt="{{ alt }}"
         loading="lazy"
         hidden="{{ noThumbnail }}"
       >
       <div class="placeholder" hidden="{{ hasThumbnail }}"></div>
     </button>
   </template>
   ```

   Behavior:
   - Loads thumbnail first (fast)
   - On click, downloads full image and opens media viewer (Phase J's media viewer in a future phase or this phase — actually Phase J's spec §14.5 says media viewer, which is Phase J's scope)
   - Hover (desktop) shows subtle zoom effect

3. **`<message-video>`** — poster + play overlay:
   ```html
   <template id="message-video">
     <button class="video-wrapper" ref="btn" style="aspect-ratio: {{ aspect }}">
       <img class="poster" src="{{ posterUrl }}" alt="">
       <div class="play-overlay">
         <ui-icon name="play-circle" size="lg"></ui-icon>
       </div>
       <span class="duration-badge">{{ durationLabel }}</span>
     </button>
   </template>
   ```

   On click: downloads video, plays inline via `<video>` element.

4. **`<message-audio>`** — audio player:
   ```html
   <template id="message-audio">
     <div class="audio">
       <button ref="playBtn">
         <ui-icon name="{{ playIcon }}"></ui-icon>
       </button>
       <div class="audio-info">
         <span class="audio-name">{{ fileName }}</span>
         <span class="audio-duration">{{ durationLabel }}</span>
       </div>
     </div>
   </template>
   ```

5. **`<message-document>`** — file card:
   ```html
   <template id="message-document">
     <button class="document" ref="btn">
       <div class="doc-icon" data-category="{{ category }}">
         <ui-icon name="{{ iconName }}" size="md"></ui-icon>
       </div>
       <div class="doc-info">
         <span class="doc-name">{{ fileName }}</span>
         <span class="doc-meta">{{ sizeLabel }} · {{ extensionLabel }}</span>
       </div>
     </button>
   </template>
   ```

   Icon mapping per spec §10.5:
   - document: pdf/doc/docx/odt/rtf/pages → `document` icon, red
   - spreadsheet: xls/xlsx/csv/ods/numbers → `sheet` icon, green
   - presentation: ppt/pptx/odp/key → `presentation` icon, orange
   - text: txt/md/json/js/ts/py/rs/go/html/css/log → `code` icon, blue
   - archive: zip/rar/7z/gz/tar/bz2 → `archive` icon, amber
   - design: fig/sketch/xd/psd/ai → `design` icon, purple
   - audio: mp3/m4a/wav/ogg/opus/flac/aac/wma → `music` icon, teal
   - generic: everything else → `document` icon, grey

   Resolution: MIME type first, then extension, then generic.

   On click: opens document detail view (media viewer or "Open in app" per platform).

6. **`<attachment-grid>`** — multi-attachment layout per spec §11.6:
   ```html
   <template id="attachment-grid">
     <div class="grid" data-count="{{ count }}">
       <!-- Children rendered dynamically -->
     </div>
   </template>
   ```

   Layout:
   - 1: full-width
   - 2: two equal columns
   - 3: left full-height, right has two stacked
   - 4: 2×2 grid
   - 5+: 2×2 grid with "+N" overlay on last tile

   Grid items are `<message-attachment>` children (images become tiles, videos get play buttons, documents get file cards).

7. **Filename handling** — sanitize filenames:
   ```js
   function sanitizeFilename(name) {
     return name
       .replace(/[/\\?%*:|"<>]/g, '-')
       .slice(0, 100)
   }
   ```

8. **Alt text** — required for images per a11y:
   - Use the message caption if available
   - Otherwise use the filename
   - Otherwise use "Image"

9. **Failure states:**
   - Thumbnail fails to load → placeholder with icon
   - Full download fails → toast, retry button
   - Decryption fails → "Unable to decrypt" placeholder

10. **Integration with `<message-bubble>`** — Phase F's stub:
    ```html
    <message-attachment
      hidden="{{ noAttachment }}"
      attachment-json="{{ attachmentJson }}"
      room-id="{{ roomId }}"
    ></message-attachment>
    ```

    Phase F's `<message-attachment>` accepted `attachment-id` only. Phase J changes to `attachment-json` (the full metadata object) and `room-id`.

**Constraints:**

- Do not auto-download full images on message render. Only thumbnails load automatically. Full images load on tap.
- Do not auto-play videos. Click to play.
- Do not auto-play audio. Click to play.
- Do not render full video/audio in the thread without user interaction (save bandwidth).
- Do not block thread rendering on attachment downloads. Show placeholders, load in background.

**Acceptance criteria:**

1. Image renders with thumbnail, full image loads on click.
2. Video shows poster with play button, plays on click.
3. Audio shows inline player with controls.
4. Document shows file icon with correct category and color.
5. Multi-attachment grid layout matches spec for 1, 2, 3, 4, 5+ items.
6. Filenames sanitized and truncated.
7. Alt text present for images.
8. Failure states show appropriately.
9. Passes `@axe-core/playwright`.
10. Screenshots of every attachment type in both themes.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "rendering"
# Playwright:
#   - send image → assert thumbnail renders → click → assert full image
#   - send video → assert poster → click → assert plays
#   - send document → assert icon color matches category
#   - send 1, 2, 3, 4, 5 attachments → assert grid layouts
```

**Out of scope:**

- Media viewer (full-screen slideshow) — the media viewer is specced in §14.5 which is curation views. For Phase J, clicking an image opens it in a basic modal overlay. Full slideshow with list-detail navigation is Phase J's curation companion or a later phase.
- Video streaming via MediaSource (v1.1)
- Audio waveform visualization (only for voice messages, which have custom rendering in Phase I)

**Notes for future readers:**

The attachment rendering components are the visible face of the entire pipeline. Every image, video, document in every message goes through them.

The two-step loading (thumbnail first, full file on click) is a bandwidth strategy. A room with 50 images shouldn't download 50 full images when the user scrolls through. Thumbnails (128×128 WebP, ~5KB each) total 250KB for the whole room. Full images would be 50MB+. This matters on mobile.

The video poster is effectively a thumbnail of the video's first frame. Combined with the duration badge, it gives users enough info to decide whether to watch.

Document icons are important UX. A PDF and a video file look very different — users recognize PDFs by red icons, spreadsheets by green icons. The color mapping per spec §10.5 follows standard conventions.

The multi-attachment grid respects the spec's layout for 1-5+ items. This is a well-established pattern (WhatsApp, iMessage, Slack all have similar layouts). The tricky part is 3 attachments (left full-height + right stacked) and 5+ (2×2 with +N).

Failure states are the difference between a robust app and a fragile one. If a thumbnail fails, show a placeholder. If full download fails, offer retry. If decryption fails, show a clear "unable to decrypt" message. Never crash.

---

### V2-84 Attachment composer UI

**Size:** M
**Spec reference:** Client Spec §12.3 (Attachment preview), §9.7 (Progress states)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           ├── composer-attachment-preview.html    (replace Phase F stub)
│           ├── attachment-preview-card.html        (one attachment)
│           ├── attachment-picker.html              (native picker trigger)
│           └── attachment-progress-card.html       (per-file progress)
```

**Requirements:**

1. **Attachment picker** — click `+` in composer opens a menu (`floating.open('dropdown')`) with options:
   - Photo (opens image picker)
   - Video (opens video picker)
   - File (opens document picker)
   - Camera (mobile only, opens camera)

   Uses native `<input type="file">` for web, `@capacitor/camera` on mobile (Phase P wires the native side; Phase J uses standard file inputs).

2. **File selection** — on select, files go into a preview state:
   ```js
   const files = Array.from(input.files)
   if (files.length + state.attachments.length > 10) {
     toast('Maximum 10 attachments per message')
     return
   }
   state.attachments = [...state.attachments, ...files.map(f => ({
     file: f,
     id: crypto.randomUUID(),
     status: 'pending',
     progress: 0
   }))]
   ```

3. **`<composer-attachment-preview>`** — the preview strip above the composer:
   ```html
   <template id="composer-attachment-preview">
     <div class="preview-strip">
       <div class="preview-items" ref="container"></div>
       <input
         type="text"
         ref="captionInput"
         class="caption-input"
         placeholder="{{ captionPlaceholder }}"
       >
     </div>
   </template>
   ```

   Renders up to 4 preview cards with horizontal scroll for more. Caption input below or above.

4. **`<attachment-preview-card>`** — one attachment in preview:
   ```html
   <template id="attachment-preview-card">
     <div class="card" data-status="{{ status }}">
       <div class="preview">
         <img src="{{ thumbnailUrl }}" alt="" hidden="{{ noThumbnail }}">
         <div class="placeholder" hidden="{{ hasThumbnail }}">
           <ui-icon name="{{ iconName }}"></ui-icon>
         </div>
         <div class="progress-overlay" hidden="{{ notTranscoding }}">
           <ui-progress value="{{ progress }}" max="100"></ui-progress>
         </div>
       </div>
       <div class="info">
         <span class="filename">{{ fileName }}</span>
         <span class="size">{{ sizeLabel }}</span>
       </div>
       <button ref="removeBtn" class="remove" aria-label="Remove">
         <ui-icon name="close-circle"></ui-icon>
       </button>
     </div>
   </template>
   ```

   State transitions:
   - `pending` → just picked, no processing yet
   - `transcoding` → transcode in progress, progress bar
   - `uploading` → upload in progress, progress bar
   - `ready` → uploaded, ready to send
   - `failed` → error, retry button

5. **Transcode + upload happens in the background** — as soon as files are selected, the pipeline starts:
   ```js
   client({ state, signal }) {
     // Watch for new attachments
     observe('attachments', async (attachments) => {
       for (const att of attachments) {
         if (att.status === 'pending') {
           await processAttachment(att, { signal })
         }
       }
     })
   }
   ```

   Files upload while the user types the caption. This makes the eventual send instantaneous.

6. **Progress tracking** — the `<attachment-progress-card>` shows live progress:
   ```js
   // In upload flow
   onProgress({ percent, stage }) => {
     state.attachments.find(a => a.id === attId).progress = percent
     state.attachments.find(a => a.id === attId).status = stage
   }
   ```

   UI shows:
   - Transcoding: circular progress
   - Uploading: linear progress bar
   - Failed: retry button

7. **Caption input** — the composer's main input becomes a caption input when attachments are present. Per spec, the caption renders below the attachment grid in the sent message.

   Actually, the spec says the caption input is separate from the composer text. The composer shows attachments above, text input below. The user can type a caption in the composer as normal, and it becomes the message's caption.

   **Decision:** the composer's standard text input acts as the caption when attachments are present. Simpler than a separate caption input.

8. **File size display** — show the file size after transcode:
   ```js
   getters: {
     sizeLabel: ({ state }) => formatBytes(state.processedSize || state.originalSize)
   }
   ```

9. **Quality override** — the preview card has a "quality" link that opens a small dropdown:
   - High / Balanced / Small (default from settings)
   - Re-triggers transcode with the new preset

10. **Cancel** — removing an attachment from the preview:
    - Cancels in-flight processing (aborts signal)
    - Removes from `state.attachments`

11. **Send** — when the user clicks send:
    - If any attachments are still processing, wait for them to finish (or prompt "X attachments still uploading")
    - Then construct the MLS message with attachment metadata
    - Clear the composer and attachments

12. **Drag-and-drop (desktop)** — dropping files onto the composer area adds them to attachments. Standard `dragover` / `drop` events.

13. **Paste from clipboard** — pasting an image from clipboard adds it as an attachment.

14. **Voice message integration** — the composer's mic button (Phase F) still works. When the user records a voice message, it goes through the same attachment preview (with a "voice message" preview card), then uploads on send.

    Actually, voice messages typically send immediately on record-complete, not via preview. Let me keep voice messages separate: record → auto-send. But voice messages DO use V2-81's upload flow internally.

15. **i18n keys:**
    - `composer_attach_photo` — "Photo"
    - `composer_attach_video` — "Video"
    - `composer_attach_file` — "File"
    - `composer_attach_camera` — "Camera"
    - `composer_attachment_count` — "{count} of 10"
    - `composer_attachment_cancel` — "Cancel"
    - `composer_attachment_retry` — "Retry"
    - `composer_attachment_failed` — "Upload failed"
    - `composer_attachment_max` — "Maximum 10 attachments per message"
    - `composer_attachment_wait` — "Waiting for uploads to finish"

**Constraints:**

- Do not send before uploads complete. The user must wait (or see a "Waiting..." state).
- Do not exceed 10 attachments per message.
- Do not exceed the room's `effective_max_file_size_bytes` per attachment. If exceeded, offer P2P (V2-87) instead.
- Do not auto-send on file selection. Always preview first.
- Do not lose attachments on network errors. They stay in preview with retry option.

**Acceptance criteria:**

1. Selecting a file adds it to preview.
2. Preview shows thumbnail, filename, size.
3. Upload starts immediately.
4. Progress bar updates during transcode and upload.
5. Remove button cancels the attachment.
6. Quality override changes the preset.
7. Caption input works.
8. Send waits for uploads to finish.
9. Drag-and-drop works on desktop.
10. Paste-from-clipboard works.
11. Max 10 attachments enforced.
12. Voice message records → uploads → sends.
13. Passes `@axe-core/playwright`.
14. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "composer"
# Playwright:
#   - select image → assert preview
#   - assert upload progress
#   - wait for ready → click send → assert message
#   - remove attachment → assert preview clears
#   - paste image → assert added
#   - attach 11 files → assert error
```

**Out of scope:**

- Camera capture on mobile (Phase P wires `@capacitor/camera`)
- Screen recording (not in spec)
- Multi-file drag from OS (works but not explicitly tested)

**Notes for future readers:**

The composer attachment UI is the user-facing front of the whole pipeline. Good UX here means:
- Immediate feedback when files are picked (preview appears)
- Clear progress during processing (no ambiguity about "is it working?")
- Ability to cancel at any point
- No surprise failures (upload errors are visible, not silent)

The "upload while typing" flow is important. A user attaches a 5MB video and starts typing a caption. The video transcodes and uploads in the background (30+ seconds for video). By the time the user hits send, the attachment is ready — the send is instant.

If the user hits send while uploads are still pending, we wait. This is better than sending without the attachment (which would be confusing) or blocking the input (which prevents composing the caption while uploading).

Voice messages are a special case. They're not "previewed" like other attachments. When you finish recording, the message is sent immediately. But internally, voice messages use the same upload pipeline — recording produces a Blob that goes through transcode (skip), encrypt, upload, send.

Quality override is a power-user feature. Most users use the default. Some users want to force "Small" to save bandwidth on cellular, or "High" for an important photo. The override exists but isn't prominent.

The 10-attachment limit is per spec. A message with 11 attachments doesn't fit well in the UI (the grid stops at 5+ items, so 11 items means 2 grids or a scroll). 10 is a reasonable max.

---

### V2-85 Blob URL lifecycle

**Size:** S
**Spec reference:** Client Spec §10.2, §9.7

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── attachments/
│           └── blob-cache.js             (LRU cache + blob URL management)
```

**Requirements:**

1. **Blob cache** — LRU cache of decrypted `Blob` objects keyed by `file_id`:
   ```js
   class BlobCache {
     constructor(maxSize = 100) {
       this.maxSize = maxSize
       this.cache = new Map()  // fileId → { blob, lastAccess }
       this.urlCache = new Map()  // fileId → blobUrl
     }
     
     get(fileId) {
       const entry = this.cache.get(fileId)
       if (entry) {
         entry.lastAccess = Date.now()
         return entry.blob
       }
       return null
     }
     
     put(fileId, blob) {
       // Evict if over capacity
       if (this.cache.size >= this.maxSize) {
         const oldest = [...this.cache.entries()]
           .sort((a, b) => a[1].lastAccess - b[1].lastAccess)[0]
         if (oldest) {
           this.revokeUrl(oldest[0])
           this.cache.delete(oldest[0])
         }
       }
       this.cache.set(fileId, { blob, lastAccess: Date.now() })
     }
     
     getUrl(fileId) {
       if (this.urlCache.has(fileId)) {
         return this.urlCache.get(fileId)
       }
       const entry = this.cache.get(fileId)
       if (!entry) return null
       const url = URL.createObjectURL(entry.blob)
       this.urlCache.set(fileId, url)
       return url
     }
     
     revokeUrl(fileId) {
       const url = this.urlCache.get(fileId)
       if (url) {
         URL.revokeObjectURL(url)
         this.urlCache.delete(fileId)
       }
     }
     
     clear() {
       for (const url of this.urlCache.values()) {
         URL.revokeObjectURL(url)
       }
       this.cache.clear()
       this.urlCache.clear()
     }
   }
   ```

2. **Blob URL creation** — components that need to display an attachment:
   ```js
   async function getAttachmentUrl(fileId, inputKey, roomId, { signal }) {
     // 1. Check URL cache
     let url = blobCache.getUrl(fileId)
     if (url) return url
     
     // 2. Check blob cache
     let blob = blobCache.get(fileId)
     if (!blob) {
       // 3. Download and decrypt
       const encrypted = await downloadWhole(fileId, { signal })
       const decrypted = await decryptAttachment(encrypted, inputKey, roomId, 'message')
       blob = new Blob([decrypted], { type: getMimeType(fileId, roomId) })
       blobCache.put(fileId, blob)
     }
     
     // 4. Create URL
     return blobCache.getUrl(fileId)
   }
   ```

3. **Revocation on unmount** — the message bubble's `signal.abort()` listener revokes the URL:
   ```js
   client({ state, signal }) {
     let url = null
     async function load() {
       url = await getAttachmentUrl(state.fileId, state.inputKey, state.roomId, { signal })
       state.imageUrl = url
     }
     load()
     
     signal.addEventListener('abort', () => {
       if (url) blobCache.revokeUrl(state.fileId)
     })
   }
   ```

   **Caveat:** if multiple messages reference the same file (reply preview, etc.), revoking on one unmount breaks the other. Track refcount per file_id:
   ```js
   class BlobCache {
     acquireUrl(fileId) {
       this.refCounts.set(fileId, (this.refCounts.get(fileId) || 0) + 1)
       return this.getUrl(fileId)
     }
     
     releaseUrl(fileId) {
       const count = (this.refCounts.get(fileId) || 1) - 1
       this.refCounts.set(fileId, count)
       if (count <= 0) {
         this.revokeUrl(fileId)
         this.refCounts.delete(fileId)
       }
     }
   }
   ```

4. **Cache size limit** — 100 blobs (LRU eviction). Large files (> 5MB) may take significant memory. Adjust to 50 blobs for mobile platforms.

5. **Clear on logout** — `blobCache.clear()` on logout. Revokes all URLs.

6. **Clear on room switch** — optionally, clear non-selected-room blobs to free memory. Not strictly needed if LRU eviction works, but reduces peak memory during room switches.

7. **Persistence** — blobs are NOT persisted to SQLite. If the app closes, cache is cleared. Next launch re-downloads as needed.

   This is deliberate — decrypted content shouldn't be on disk (except when the user explicitly saves to device, which is a separate flow).

8. **Blob URL creation timing** — URL created lazily when the component needs it. Not preemptively.

9. **Memory monitoring** — on very low-memory devices, clear cache more aggressively. Use `performance.memory` (Chrome) or `navigator.deviceMemory` (all browsers) to detect.

10. **Debugging** — expose `blobCache.stats()` returning `{ size, bytes, urls }` for `/status` command integration.

**Constraints:**

- Do not leak blob URLs. Every `URL.createObjectURL` needs a matching `URL.revokeObjectURL`.
- Do not cache decrypted content beyond the current session (no SQLite persistence).
- Do not exceed max cache size (LRU eviction enforces this).
- Do not revoke URLs that are still in use (refcount tracking).

**Acceptance criteria:**

1. Blob cache holds decrypted blobs.
2. URLs are created on-demand, cached per file_id.
3. LRU eviction when cache exceeds max size.
4. Revocation on unmount doesn't break other consumers (refcount).
5. Clear on logout.
6. Cache is cleared on reload (in-memory only).
7. Stats accessible for debugging.
8. Memory usage reasonable (100 max images).

**Verification steps:**

```bash
pnpm test:batch attachments --grep "blob cache"
# Unit tests:
#   - put/get
#   - LRU eviction
#   - URL creation
#   - refcount
#   - clear
```

**Out of scope:**

- Disk caching of decrypted blobs (deliberately avoided for security)
- Cross-tab caching (each tab has its own cache)

**Notes for future readers:**

Blob URLs are the way the browser can render decrypted content without it being in the DOM as a data URL (which is slower and larger). A blob URL is a reference to an in-memory Blob.

The critical bug to avoid is blob URL leakage. `URL.createObjectURL` requires a matching `URL.revokeObjectURL`. If you forget, the Blob stays in memory forever. For a chat app with hundreds of images, this becomes a memory leak that kills the tab.

The refcount is essential. Two components might display the same file — a message and its reply preview, or a media viewer and its thumbnail strip. If one unmounts and revokes the URL while the other is still using it, the second breaks. Refcount ensures the URL lives until all consumers release.

LRU eviction bounds memory. Without it, a user with 1000 image attachments would keep all 1000 decrypted blobs in memory (potentially 100MB+). With 100 max, memory stays at ~10MB.

The decision not to persist decrypted blobs to disk is a security choice. If the device is lost while the user is logged in, decrypted content in SQLite is accessible. Blob URLs are in-memory only — lost on tab close.

For very large files (videos), the cache may struggle. A 100MB video takes 100MB of memory as a blob. This is why videos use range-based streaming in v1.1 (not v1). For v1, the LRU cap of 100 blobs protects against runaway memory (a single 100MB video evicts as soon as it's over 100 total).

---

## 7. Wave 4 — P2P fallback

---

### V2-86 P2P file transfer plugin

**Size:** L
**Spec reference:** Client Spec §10.3 (P2P fallback)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── p2p/
│   │       ├── connection.js            (WebRTC data channel establishment)
│   │       ├── transfer.js              (chunk send/receive with ack)
│   │       ├── encryption.js            (ephemeral X25519 per recipient)
│   │       └── resume.js                (chunk-level resume protocol)
│   └── plugins/
│       └── p2p-plugin.js
```

**Requirements:**

1. **P2P flow** per spec §10.3:
   ```
   1. File exceeds effective_max_file_size_bytes
   2. Member picker modal appears (V2-87)
   3. WebRTC data channels established (one per recipient)
   4. File transfers directly, encrypted with ephemeral key per recipient
   5. Chunk-level acknowledgment enables resume
   6. Cancel discards partial data on both sides
   ```

2. **Connection establishment** — for each recipient:
   - Create `RTCPeerConnection` with ICE servers from TURN service (V2-69)
   - Create a data channel `file-<transfer_id>`
   - Exchange SDP offer/answer via call signaling channel (V2-30's mechanism, reused for P2P)
   - Exchange ICE candidates
   - Wait for `channel.onopen`

   ```js
   async function establishChannel(recipientId, { signal }) {
     const pc = new RTCPeerConnection({
       iceServers: await turn.getCredentials()
     })
     const channel = pc.createDataChannel(`file-${transferId}`, { ordered: true })
     
     // Signaling via call.signal channel
     pc.onicecandidate = (e) => {
       if (e.candidate) {
         socket.emit('p2p-ice-candidate', { to: recipientId, candidate: e.candidate })
       }
     }
     
     const offer = await pc.createOffer()
     await pc.setLocalDescription(offer)
     socket.emit('p2p-offer', { to: recipientId, sdp: offer.sdp })
     
     // Wait for answer
     const answer = await waitForSignal('p2p-answer', recipientId, { signal })
     await pc.setRemoteDescription(answer)
     
     await new Promise(resolve => channel.onopen = resolve)
     return { pc, channel }
   }
   ```

   **Note:** P2P signaling uses its own event names (`p2p-offer`, `p2p-answer`, `p2p-ice-candidate`) on the user channel. The server routes them like `call.signal` — ephemeral, non-durable.

3. **Per-recipient encryption** — each recipient gets a different ephemeral key:
   ```js
   async function encryptForRecipient(plaintext, recipientPubkey) {
     const ephemeral = await generateX25519Keypair()
     const shared = await x25519(ephemeral.privateKey, recipientPubkey)
     const key = await hkdfExpand(shared, 'p2p-file-v1', 32)
     
     const chunks = []
     for (let i = 0; i < plaintext.length; i += 16384) {
       const chunk = plaintext.slice(i, i + 16384)
       const nonce = crypto.getRandomValues(new Uint8Array(12))
       const ciphertext = await aesGcmEncrypt(key, nonce, chunk)
       chunks.push({ nonce, ciphertext })
     }
     
     return {
       ephemeralPubkey: ephemeral.publicKey,
       chunks
     }
   }
   ```

   Recipient gets a fresh ephemeral key per file. This prevents cross-recipient linking — no two recipients see the same encrypted data.

4. **Chunk send with acknowledgment** — reliable transfer with resume:
   ```js
   async function sendFile(channel, encrypted, { signal, onProgress }) {
     const CHUNK_SIZE = 16 * 1024  // 16KB chunks for WebRTC safety
     const total = encrypted.chunks.length
     let sent = 0
     
     for (let i = 0; i < total; i++) {
       if (signal.aborted) throw new Error('Cancelled')
       
       const chunk = encrypted.chunks[i]
       
       // Wait for ack of previous chunk (windowed)
       if (i > 0 && i % 10 === 0) {
         await waitForAck(channel, i - 10)
       }
       
       channel.send(JSON.stringify({
         type: 'chunk',
         index: i,
         nonce: bytesToBase64(chunk.nonce),
         data: bytesToBase64(chunk.ciphertext)
       }))
       
       sent++
       onProgress({ sent, total, percent: (sent / total) * 100 })
     }
     
     // Send completion
     channel.send(JSON.stringify({ type: 'complete' }))
   }
   ```

   Ack window: every 10 chunks, wait for ack of the 10th-prior chunk. This bounds the buffer without slowing transfer.

5. **Chunk receive with acknowledgment**:
   ```js
   async function receiveFile(channel, { signal, onProgress, onComplete }) {
     const chunks = []
     let lastAcked = -1
     
     channel.onmessage = (event) => {
       const msg = JSON.parse(event.data)
       
       if (msg.type === 'chunk') {
         chunks[msg.index] = {
           nonce: base64ToBytes(msg.nonce),
           ciphertext: base64ToBytes(msg.data)
         }
         onProgress({ received: chunks.filter(Boolean).length, total: msg.total })
         
         // Ack every 10 chunks
         if (msg.index % 10 === 9) {
           channel.send(JSON.stringify({ type: 'ack', index: msg.index }))
           lastAcked = msg.index
         }
       }
       
       if (msg.type === 'complete') {
         channel.send(JSON.stringify({ type: 'ack', index: chunks.length - 1 }))
         onComplete(chunks)
       }
     }
   }
   ```

6. **Resume protocol** — if the channel drops mid-transfer, resume from last acked chunk:
   ```js
   async function resumeTransfer(recipientId, transferId, lastAckedIndex) {
     const { pc, channel } = await establishChannel(recipientId, { signal })
     
     channel.send(JSON.stringify({
       type: 'resume',
       from: lastAckedIndex + 1
     }))
     
     // Continue sending from lastAckedIndex + 1
     return { pc, channel, startIndex: lastAckedIndex + 1 }
   }
   ```

   The sender resumes from `lastAckedIndex + 1`. The receiver keeps its already-received chunks and continues from there.

7. **Cancel** — either side can cancel:
   ```js
   function cancelTransfer(transferId) {
     const transfer = activeTransfers.get(transferId)
     if (!transfer) return
     
     transfer.channel.send(JSON.stringify({ type: 'cancel' }))
     transfer.channel.close()
     transfer.pc.close()
     activeTransfers.delete(transferId)
     
     // Discard partial data
     transfer.tempChunks = []
   }
   ```

   Both sides discard partial data and close the connection.

8. **Online-only** — P2P requires both parties online. If the recipient goes offline mid-transfer:
   - Channel closes (WebRTC detects this)
   - Transfer fails
   - Sender can retry when recipient comes back online

   No offline queue for P2P. The sender must be online and the recipient must be online.

9. **Message on the thread** — after successful P2P transfer, the message is sent via MLS as usual, but with a special marker:
   ```js
   {
     text: captionText,
     content_type: 'attachment',
     attachment: {
       file_id: null,          // No server-stored file
       p2p: true,
       transfer_id: transferId,
       recipients: [recipientIds],
       plaintext_size: fileSize,
       content_type: file.type,
       file_name: file.name,
       encryption_keys: {
         [recipientId]: base64KeyForRecipient
       }
     }
   }
   ```

   **Wait** — the MLS message itself is encrypted to all room members. If the attachment is P2P only (no server upload), the MLS message is sent to all room members but only the selected recipients have the P2P transfer. Other members see the message but can't download the file.

   This is a design question. Options:
   - **A.** MLS message to all, only selected recipients see the download link.
   - **B.** MLS message only to recipients (uses separate encrypted message per recipient).

   Per spec §10.3: "the file transfers directly, encrypted with an ephemeral key per recipient". This suggests option A — the message is public (all room members see it), but the attachment is only accessible to selected recipients.

   Non-recipients see the message with a placeholder: "This file is only available to some members."

   **Decision:** Option A. The message text is visible to all (it's MLS-encrypted like any message). The attachment reference includes the list of recipients. Recipients can decrypt via their per-recipient key. Non-recipients see "File shared with select members."

10. **Progress UI** — during P2P transfer, both sender and receiver see progress:
    - Sender: "Sending to Alice, Bob" with per-recipient progress
    - Receiver: "Receiving from Carol..." with progress bar

11. **Register plugin** in `coralite.config.js` after call plugin.

12. **i18n keys:**
    - `p2p_sending_to` — "Sending to {recipients}"
    - `p2p_receiving_from` — "Receiving from {sender}"
    - `p2p_complete` — "Sent"
    - `p2p_cancelled` — "Transfer cancelled"
    - `p2p_failed` — "Transfer failed"
    - `p2p_recipient_offline` — "{name} went offline"
    - `p2p_placeholder_shared` — "File shared with select members"
    - `p2p_placeholder_unavailable` — "File not shared with you"

**Constraints:**

- Do not use P2P for files under the room limit. Use the server for all files within limits.
- Do not upload the file to the server AND use P2P. P2P is fallback-only.
- Do not store P2P files on the server. They never touch the server's storage.
- Do not include P2P file content in the MLS message. Only metadata.
- Do not allow non-recipients to download P2P files. Enforce via the recipient list in the metadata.
- Do not cache P2P files on the sender after transfer completes (unless the user explicitly saves).

**Acceptance criteria:**

1. File exceeding room limit triggers P2P member picker (V2-87).
2. Selecting recipients opens WebRTC data channels.
3. File transfers with per-recipient encryption.
4. Progress updates during transfer.
5. Ack window (every 10 chunks) works.
6. Channel drop mid-transfer allows resume.
7. Cancel works on both sides.
8. Both online requirement enforced.
9. Message posted to thread (visible to all room members).
10. Recipients can access file; non-recipients see placeholder.
11. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "p2p"
# Integration test:
#   - A sends file to B via P2P
#   - B receives and decrypts
#   - C (non-recipient) sees placeholder
#   - Kill B's connection mid-transfer → resume works
#   - Cancel test
```

**Out of scope:**

- Multi-recipient parallel transfers (sequential is fine for v1)
- P2P for media streaming (only full file transfer)
- P2P file history (files are gone after transfer)

**Notes for future readers:**

P2P file transfer is a genuine feature differentiator. When a user wants to send a 500MB video to a friend, the server's 100MB limit doesn't apply — the file goes directly between browsers over WebRTC. The server never sees the bytes.

The encryption scheme is per-recipient. Each recipient gets a fresh ephemeral key pair, a fresh shared secret, a fresh AES key. This means:
- A's video sent to B and C uses different ciphertext for B and C
- Intercepting one transfer doesn't help decrypt another
- No cross-recipient linking

The ack window is critical for WebRTC data channel reliability. Without acks, chunks can be silently dropped (the channel buffers but doesn't guarantee delivery). With acks every 10 chunks, the sender knows the receiver got the data. If a channel drops, both sides know exactly where to resume.

Resume requires coordination. The receiver has to remember which chunks it received. The sender has to start from the last acked chunk. Both sides need the same `transfer_id` (persisted in `_meta` during the transfer).

The "select members" model is a design choice. P2P files aren't in the room for everyone. This is per spec §10.3. Non-recipients see the message text but not the file. This is honest — the file was sent to specific people, not the whole room.

The persistence question: does the P2P file live on the recipient's device after transfer? Per v1, no — it's held in memory as a blob URL for playback/display, then discarded. If the recipient wants to keep it, they save it to device storage (future feature). This means re-opening the message after closing the app re-triggers a P2P transfer (if sender is online) or shows "unavailable" (if not).

---

### V2-87 P2P member picker and composer routing

**Size:** M
**Spec reference:** Client Spec §10.3 (P2P fallback), §12 (Composer)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           ├── p2p-member-picker.html      (recipient selection modal)
│           └── p2p-transfer-card.html      (progress UI for P2P)
```

**Requirements:**

1. **Trigger** — when the user tries to attach a file that exceeds `effective_max_file_size_bytes`:
   - The composer detects the size
   - Shows a modal: "This file is larger than the room limit. Send directly to online members?"
   - Two options: Cancel / Send via P2P

2. **`<p2p-member-picker>`** — modal listing online members:
   ```html
   <template id="p2p-member-picker">
     <div class="picker">
       <h2>{{ title }}</h2>
       <p class="subtitle">{{ subtitle }}</p>
       <div class="file-info">
         <span class="file-name">{{ fileName }}</span>
         <span class="file-size">{{ fileSize }}</span>
       </div>
       <ul class="members" role="list">
         <!-- Member rows rendered dynamically -->
       </ul>
       <p class="offline-note" hidden="{{ noOfflineMembers }}">
         {{ offlineNote }}
       </p>
       <div class="actions">
         <ui-button ref="cancel" label="{{ cancelLabel }}" variant="secondary"></ui-button>
         <ui-button ref="send" label="{{ sendLabel }}" variant="primary" disabled="{{ noSelection }}"></ui-button>
       </div>
     </div>
   </template>
   ```

   Each member row:
   ```html
   <li class="member">
     <ui-profile user-id="{{ userId }}" size="md"></ui-profile>
     <span class="member-name">{{ displayName }}</span>
     <span class="member-status" data-online="{{ online }}">{{ statusLabel }}</span>
     <ui-checkbox ref="checkbox-{{ userId }}" checked="{{ selected }}"></ui-checkbox>
   </li>
   ```

   Online members: selectable. Offline members: shown greyed out, not selectable.

3. **Online detection** — "online" here means "has an active WebSocket connection". The socket plugin doesn't expose presence (presence is refused per spec §2.2), but P2P transfers require the recipient to be connected. Use a heuristic:
   - Track `lastSeenAt` per member (updated on any event from that member)
   - Consider "online" if `lastSeenAt < 5 minutes ago`
   - This is a soft heuristic — the actual WebRTC connection will fail if they're not really online

   ```js
   getters: {
     onlineMembers: ({ state, store }) => {
       const now = Date.now()
       return store.members[state.roomId].filter(m => {
         const lastSeen = store.memberPresence[m.userId]?.lastSeenAt
         return lastSeen && now - lastSeen < 5 * 60 * 1000
       })
     }
   }
   ```

   **Note:** server does not track presence, so this is client-side estimation. Better than nothing, worse than real presence.

4. **Selection** — checkboxes toggle selection. At least one member required to enable send.

5. **Send flow** — clicking Send:
   - Close the modal
   - Start P2P transfer for each selected recipient (V2-86)
   - Show transfer progress in the composer (replaces attachment preview with transfer progress)
   - When all transfers complete: send the MLS message with P2P metadata

6. **`<p2p-transfer-card>`** — shows progress during P2P transfer:
   ```html
   <template id="p2p-transfer-card">
     <div class="transfer">
       <div class="header">
         <span class="title">{{ title }}</span>
         <button ref="cancel" class="cancel" aria-label="{{ cancelLabel }}">
           <ui-icon name="close-circle"></ui-icon>
         </button>
       </div>
       <div class="recipients">
         <!-- Per-recipient rows -->
       </div>
     </div>
   </template>
   ```

   Each recipient row:
   ```html
   <div class="recipient" data-status="{{ status }}">
     <ui-profile user-id="{{ userId }}" size="sm"></ui-profile>
     <span class="name">{{ displayName }}</span>
     <ui-progress value="{{ progress }}" max="100"></ui-progress>
     <span class="status">{{ statusLabel }}</span>
   </div>
   ```

   Statuses: `connecting`, `transferring`, `complete`, `failed`, `cancelled`.

7. **Cancel** — clicking X cancels all in-flight transfers. Partial data discarded on both sides.

8. **Retry** — if a transfer fails, the transfer card shows a retry button for that recipient:
   ```html
   <button ref="retry" data-recipient="{{ userId }}">Retry</button>
   ```

9. **Partial success** — if 3 of 5 recipients succeed and 2 fail, the message still sends. The message metadata includes the successful recipient list. Failed recipients can retry via the message.

   Actually, this is complex. For v1, simpler approach:
   - Wait for all transfers to settle (success or failure)
   - If any succeed, send the message with the successful recipients
   - Failed recipients can retry by clicking a "Retry transfer" button on the message in the thread (v1.1)

   For Phase J v1: if all fail, don't send the message. If any succeed, send. The message metadata includes the successful recipient list.

10. **Composer integration** — after P2P transfer completes, the composer's attachment preview becomes the "message" state:
    - The attachment reference includes `p2p: true`, `recipients`, `transfer_id`
    - The message text is the caption (if any)
    - Send the MLS message as usual

11. **Non-recipient rendering** — when a non-recipient receives a P2P message (see V2-86):
    - Message text renders normally
    - Attachment area shows "File shared with select members"
    - No download button

12. **i18n keys:**
    - `p2p_picker_title` — "Send file to specific members"
    - `p2p_picker_subtitle` — "This file is larger than the room limit ({maxSize}). Send directly to online members."
    - `p2p_picker_cancel` — "Cancel"
    - `p2p_picker_send` — "Send"
    - `p2p_picker_offline_note` — "{count} members are offline and cannot receive this file."
    - `p2p_picker_online` — "Online"
    - `p2p_picker_offline` — "Offline"
    - `p2p_picker_no_selection` — "Select at least one member"
    - `p2p_transfer_title` — "Sending to {count} members"
    - `p2p_transfer_connecting` — "Connecting…"
    - `p2p_transfer_transferring` — "{percent}%"
    - `p2p_transfer_complete` — "Complete"
    - `p2p_transfer_failed` — "Failed"
    - `p2p_transfer_cancelled` — "Cancelled"
    - `p2p_transfer_retry` — "Retry"

**Constraints:**

- Do not offer P2P when the file is under the limit. Use the server.
- Do not require P2P for all attachments. Only oversized ones.
- Do not allow selecting offline members. They can't receive P2P files.
- Do not send the message before transfers complete (or all settle).
- Do not lose the file if all transfers fail. Keep it in the composer for retry or cancel.

**Acceptance criteria:**

1. Oversized file triggers P2P member picker.
2. Picker shows all room members with online/offline status.
3. Offline members not selectable.
4. At least one selection required to send.
5. Send starts transfers, shows per-recipient progress.
6. Cancel stops transfers.
7. Partial success sends message with successful recipients.
8. Total failure keeps file in composer.
9. Non-recipients see "File shared with select members" placeholder.
10. Passes `@axe-core/playwright`.
11. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch attachments --grep "p2p picker"
# Playwright:
#   - attach oversized file → assert picker opens
#   - select members → send → assert transfers start
#   - cancel → assert transfers cancelled
#   - complete → assert message sends
#   - non-recipient context → assert placeholder
```

**Out of scope:**

- Real presence integration (would require server changes)
- Transfer queueing (multi-file P2P)
- P2P transfer history

**Notes for future readers:**

The P2P member picker is the user-facing front of the P2P flow. It's the "this file is too big, who do you want to send it to?" moment.

The online/offline heuristic is imperfect. Without real presence (refused by spec), we estimate "online" from recent activity. A member who's been idle for 4 minutes might be offline — P2P will fail, but the UI said "online." This is acceptable given the constraints.

The partial success handling is a design decision. If 3 of 5 recipients succeed, we send the message. The 2 failed recipients don't get the file (they see "unavailable"). They could be retried via the message later (v1.1). For v1, this is the simplest correct behavior.

The composer integration is seamless from the user's perspective. They pick a file, pick recipients, and the message sends. The complexity of WebRTC, encryption per recipient, chunking, and acking is hidden behind a progress bar.

The "select members" model means P2P messages look different from regular messages. Regular messages go to the whole room; P2P messages go to selected members. This is honest — the user explicitly chose recipients.

The offline note is important UX. Without it, a user might select a member who's actually offline and wonder why the transfer hangs. The note tells them upfront.

---

## 8. Phase acceptance criteria

The phase is complete when:

1. All 9 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase J section documenting:
   - Media pipeline presets (High/Balanced/Small)
   - C2SP encryption chunk size (16384) and bucket sizes
   - Upload/download flow paths (presigned vs direct)
   - Blob URL cache limits (100 blobs, LRU)
   - P2P transfer ack window (10 chunks)
   - Online heuristic (5-minute last-seen)
3. Feature checklist against Client Spec §9–10:
   - Media pipeline ✅ (V2-79)
   - C2SP chunked encryption ✅ (V2-80)
   - Upload flow ✅ (V2-81)
   - Download flow ✅ (V2-82)
   - Rendering (all types) ✅ (V2-83)
   - Composer UI ✅ (V2-84)
   - Blob URL lifecycle ✅ (V2-85)
   - P2P fallback ✅ (V2-86)
   - P2P member picker ✅ (V2-87)
   - Voice messages real upload ✅ (V2-119 update in V2-81)
4. End-to-end tests pass:
   - Image send/receive with thumbnail + full
   - Video transcode/playback
   - Document open/download
   - Voice message record/playback across users
   - P2P transfer with resume and cancel
   - Oversized file picker
   - Non-recipient placeholder
5. All Playwright tests pass across mobile, tablet, desktop viewports.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on all UI.
8. No regressions to Phase H (MLS) or Phase I (messaging features).
9. Blob URL cache stats show bounded memory (via `/status` command).
10. P2P transfers work end-to-end (requires two real browsers).
11. Voice message from Phase I now uploads and plays on all devices.
12. Attachments render correctly in the media viewer (if Phase J's V2-99 lands — actually media viewer is curation views, likely Phase F or a separate phase. For Phase J, basic overlay view is sufficient.)

---

## 9. What this unlocks

- **The app is feature-complete for chat.** Every messaging feature from editing to voice to files now works end-to-end.
- **Phase K (Calls + sessions)** can proceed. Call UI uses the same media pipeline for camera/microphone permissions and native plugin wiring. Session recording (if in scope) can reuse the media pipeline.
- **Phase L (Settings)** can expose media preferences (transcode quality, auto-download, cache clear).
- **Phase M (Notifications)** — attachments send notifications with appropriate previews (photos as thumbnails, docs as filenames).
- **Phase N (Extensions)** — extensions can use the attachment upload flow for their own assets.
- **Phase P (Platform)** — native file pickers, camera, share sheets wire into the existing attachment flow.
- **v1.1 features** — screen sharing (Phase K), custom stickers (uploading uses this pipeline), richer media viewer (curation views).

The chat surface is now feature-complete for v1. Only calls, settings, and notifications remain as major features.

---

## 10. Deferred from this phase

- **Video streaming via MediaSource** — v1.1. V1 downloads full file, decrypts, plays.
- **Range-based seeking during playback** — v1.1. V1 plays from blob URL, no seeking optimization.
- **Chunk prefetching for scroll** — v1.1. V1 fetches only what's needed.
- **P2P transfer history** — not in spec. P2P files are ephemeral.
- **P2P file save to device** — v1.1. V1 streams only.
- **Advanced image editing before send** — v1.1 (crop, rotate, filter).
- **Multi-file P2P queueing** — v1.1. V1 one file at a time.
- **Camera capture in composer** — Phase P (V2-54 wires native camera).
- **Media viewer (full screen slideshow)** — Phase J's curation views task or v1.1. V1 has basic overlay view.
- **Attachment deletion from server** — v1.1. V1 uploads are permanent until retention cleanup.
- **Attachment metadata caching for offline** — not in v1. Blob URLs are per-session.
- **Screen recording** — not in spec.
- **Video transcoding on older devices** — v1.1. V1 falls back to ffmpeg.wasm (slow) or passthrough.

---

**End of Phase J.**

---

## Ready for Phase K?

Say "yes" and I'll write `11-phase-k-comms.md`. This phase builds the full calls and sessions experience: WebRTC mesh transport, TURN integration, pre-call preview, incoming call UI, in-call screen (all four variants), minimized PiP, call history, iOS CallKit, Android ConnectionService, and the complete session UI (list, create, roster, strip, bar, full view). Roughly 11 tasks. When Phase K is done, the app can make voice and video calls on all platforms.

## User

Yes.

## DeepSeek

---

## Amendment note — final v3.0.6 attachment contract (2026-11-28)

Supersedes every earlier attachment size rule in this document and in the spec.

- Buckets: `[65536, 524288, 4194304, 16777216, 33554432, 67108864, 134217728]`; limit 150 MiB;
  tolerance 256 bytes.
- `plaintext_size` is the **padded** bucket value; `encrypted_size` is the actual ciphertext length;
  `claimed_id` is lowercase hex SHA-256 of the full blob; `nonce_prefix` is 7 bytes of salt as base64url.
- Bucket validation uses `P + 56 + 16·ceil(P/16384) + tolerance`. `next_bucket_above` is not used.
- V2-80 `padToBucket` must throw a typed `AttachmentTooLargeError` instead of clamping to the last bucket.
- V2-80's stale "Typical bucket sizes" comment is replaced by the list above; capabilities is authoritative.
- V2-81 documents the 128 MiB per-room clamped ceiling and P2P routing for larger files.
- V2-84 preview shows `originalPlaintextSize`; V2-87 picker triggers at the clamped top bucket,
  not at `room.effective_max_file_size_bytes`.
- V2-80/81/82 are authored now but integration testing is `blocked-on-server-v3.0.6`.
- The v3.0.5 ciphertext-padding workaround remains documented as an interim fallback.

See `docs/plan/server-coordination.md` for the full rule set and arithmetic.

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-80/81/82/84/86/87; V2-205…208 curation added.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- V2-80/81/82 implemented in `src/lib/c2sp.js`: bucket padding with typed `AttachmentTooLargeError`,
  56-byte header (24-byte salt + 32-byte commitment), 16 KiB chunks with 16-byte tags, SHA-256 hex
  `claimed_id`, 7-byte base64url `nonce_prefix`, padded `plaintext_size`, actual `encrypted_size`,
  and ranged download.
- v3.0.6 validation bound implemented as `P + 56 + 16·ceil(P/16384) + 256`; `next_bucket_above` is not used.
- V2-205–208 curation surfaces are composed through `<curation-outlet>` inside `/app/` using URL
  hashes (`#media`, `#documents`, `#links`, `#viewer`, `#detail`, `#link`) — no new top-level URLs.
- Integration testing against the server remains `blocked-on-server-v3.0.6`; the v3.0.5 ciphertext-padding
  workaround stays documented as an interim fallback.
