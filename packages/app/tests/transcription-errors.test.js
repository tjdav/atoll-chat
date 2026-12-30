import assert from 'node:assert/strict'
import { test } from 'node:test'

import { classifyTranscriptionError } from '../src/lib/transcription/errors.js'

test('transcription failures map to distinct user-facing error classes', () => {
  assert.deepEqual(
    classifyTranscriptionError(new Error('transcription_model_unavailable:tinyasr-en-es-it-pt')),
    { code: 'unavailable', messageKey: 'voice.transcribeUnavailable' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('model_unavailable:stt:tinyasr-en-es-it-pt')),
    { code: 'unavailable', messageKey: 'voice.transcribeUnavailable' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('transcription_manifest_unavailable:HTTP 503')),
    { code: 'manifest', messageKey: 'voice.transcribeManifestError' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('transcription_model_download_failed:404:model.onnx')),
    { code: 'download', messageKey: 'voice.transcribeDownloadFailed' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new TypeError('Failed to fetch')),
    { code: 'download', messageKey: 'voice.transcribeDownloadFailed' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('std::bad_alloc')),
    { code: 'memory', messageKey: 'voice.transcribeMemory' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('transcription_audio_decode_unavailable')),
    { code: 'audio', messageKey: 'voice.transcribeAudioFailed' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('transcription_audio_load_failed:Failed to fetch')),
    { code: 'audio', messageKey: 'voice.transcribeAudioFailed' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('voice_attachment_unavailable')),
    { code: 'audio', messageKey: 'voice.transcribeAudioFailed' }
  )
  assert.deepEqual(
    classifyTranscriptionError(new Error('unexpected runtime failure')),
    { code: 'failed', messageKey: 'voice.transcribeError' }
  )
  assert.equal(classifyTranscriptionError(null).code, 'failed')
})
