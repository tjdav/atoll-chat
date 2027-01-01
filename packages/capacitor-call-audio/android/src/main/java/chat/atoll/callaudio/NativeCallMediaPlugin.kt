package chat.atoll.callaudio

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.util.Log
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.gigaedge.enhance.Features
import com.gigaedge.enhance.Processor as GigaEdgeProcessor
import com.twilio.audioswitch.AudioDevice
import io.livekit.android.AudioOptions
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.LiveKitOverrides
import io.livekit.android.RoomOptions
import io.livekit.android.audio.AudioProcessorInterface
import io.livekit.android.audio.AudioProcessorOptions
import io.livekit.android.audio.AudioSwitchHandler
import io.livekit.android.room.Room
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.LocalAudioTrackOptions
import io.livekit.android.room.track.Track
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Native Android LiveKit call media used behind the local experiment flag.
 *
 * Audio capture, publication, WebRTC transport, and remote playback all stay
 * inside the native LiveKit Android SDK instead of Android WebView.
 */
@CapacitorPlugin(name = "NativeCallMedia")
class NativeCallMediaPlugin : Plugin() {
    private var room: Room? = null
    private var scope: CoroutineScope? = null
    private var generation = 0
    private var speakerOn = false
    private var muted = false
    private var echoCancellation = true
    private var gigaEdgeEnabled = true
    private var captureProcessor: GigaEdgeCaptureProcessor? = null
    private var routeJob: Job? = null

    companion object {
        private const val TAG = "NativeCallMedia"
    }

    private class GigaEdgeCaptureProcessor(
        private val appContext: Context,
        private val enabled: Boolean,
        noiseCancellation: Boolean
    ) : AudioProcessorInterface {
        @Volatile
        private var processor: GigaEdgeProcessor? = null
        private var processorRate = 0
        @Volatile
        private var noiseCancellationEnabled = noiseCancellation
        private var sampleRate = 48000
        private var channels = 1
        private var initialized = false
        private var inputBuffer = FloatArray(0)
        private var outputBuffer = FloatArray(0)
        private var totalFrames = 0L
        private var totalNanos = 0L
        private var maxNanos = 0L
        @Volatile
        var lowPerformanceEvents = 0
            private set

        override fun isEnabled(): Boolean = enabled && initialized

        override fun getName(): String = "gigaedge-capture-post"

        private fun applyFeatures(target: GigaEdgeProcessor) {
            target.setFeatures(
                Features(
                    normalization = true,
                    noiseSuppression = if (noiseCancellationEnabled) "quality48" else null
                )
            )
        }

        fun setNoiseCancellation(enabled: Boolean) {
            noiseCancellationEnabled = enabled
            val current = processor ?: return
            try {
                applyFeatures(current)
            } catch (error: Exception) {
                Log.w(TAG, "GigaEdge feature update failed: ${error.javaClass.simpleName}")
            }
        }

        override fun initializeAudioProcessing(sampleRateHz: Int, numChannels: Int) {
            sampleRate = sampleRateHz
            channels = numChannels
            if (!enabled) return
            // LiveKit prewarms a 16 kHz pipeline before the 48 kHz call path.
            // Defer model loading to the actual full-band capture pipeline.
            if (sampleRateHz < 48000) {
                if (processor == null) return
                return
            }
            if (processor != null && initialized && processorRate == sampleRateHz) return
            closeProcessor()
            try {
                val next = GigaEdgeProcessor(appContext, sampleRateHz)
                applyFeatures(next)
                next.onLowPerformance = {
                    lowPerformanceEvents += 1
                    Log.w(TAG, "GigaEdge low performance event")
                }
                processor = next
                processorRate = sampleRateHz
                initialized = true
                Log.i(TAG, "GigaEdge initialized rate=$sampleRateHz channels=$numChannels")
            } catch (error: Exception) {
                Log.w(TAG, "GigaEdge init failed: ${error.javaClass.simpleName}: ${error.message}")
            }
        }

        override fun resetAudioProcessing(newRate: Int) {
            sampleRate = newRate
            try {
                processor?.reset()
            } catch (error: Exception) {
                Log.w(TAG, "GigaEdge reset failed: ${error.javaClass.simpleName}")
            }
        }

        override fun processAudio(numBands: Int, numFrames: Int, buffer: ByteBuffer) {
            val active = processor
            if (!enabled || active == null) return
            val dup = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
            val totalSamples = dup.remaining() / 4
            if (totalSamples <= 0) return
            if (inputBuffer.size != totalSamples) {
                inputBuffer = FloatArray(totalSamples)
                outputBuffer = FloatArray(totalSamples)
            }
            for (i in 0 until totalSamples) {
                // LiveKit's capture post-processor buffer is float32 PCM in
                // int16 sample scale; GigaEdge expects normalized floats.
                inputBuffer[i] = dup.getFloat(i * 4) / 32768f
            }
            val started = System.nanoTime()
            try {
                active.process(inputBuffer, outputBuffer, totalSamples)
            } catch (error: Exception) {
                return
            }
            val elapsed = System.nanoTime() - started
            totalFrames += 1
            totalNanos += elapsed
            if (elapsed > maxNanos) maxNanos = elapsed
            val write = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until totalSamples) {
                val sample = outputBuffer[i].coerceIn(-1f, 1f) * 32768f
                write.putFloat(i * 4, sample)
            }
        }

        fun stats(): Map<String, Any> = mapOf(
            "frames" to totalFrames,
            "avgUs" to if (totalFrames > 0) totalNanos / totalFrames / 1000 else 0,
            "maxUs" to maxNanos / 1000,
            "lowPerformanceEvents" to lowPerformanceEvents,
            "rate" to processorRate,
            "channels" to channels,
            "sampleRate" to sampleRate,
            "noiseCancellation" to noiseCancellationEnabled
        )

        fun closeProcessor() {
            initialized = false
            processorRate = 0
            val current = processor
            processor = null
            try {
                current?.close()
            } catch (error: Exception) {
                Log.w(TAG, "GigaEdge close failed: ${error.javaClass.simpleName}")
            }
        }
    }

    override fun load() {
        super.load()
        try {
            LiveKit.init(context.applicationContext)
        } catch (error: Exception) {
            Log.w(TAG, "LiveKit init failed: ${error.javaClass.simpleName}")
        }
    }

    private fun selectSpeakerDevice(handler: AudioSwitchHandler, devices: List<AudioDevice>) {
        val selected = devices.firstOrNull { device ->
            val name = device.javaClass.simpleName
            if (speakerOn) {
                name.contains("Speaker", ignoreCase = true)
            } else {
                name.contains("Bluetooth", ignoreCase = true) ||
                    name.contains("Wired", ignoreCase = true) ||
                    name.contains("Earpiece", ignoreCase = true)
            }
        } ?: devices.firstOrNull { device ->
            if (speakerOn) {
                device.javaClass.simpleName.contains("Speaker", ignoreCase = true)
            } else {
                device.javaClass.simpleName.contains("Earpiece", ignoreCase = true)
            }
        }
        if (selected != null) {
            handler.selectDevice(selected)
            Log.i(TAG, "Audio route requested speaker=$speakerOn device=${selected.javaClass.simpleName}:${selected.name}")
            scope?.launch {
                delay(300)
                ensureAudibleCallVolume()
            }
        }
    }

    /**
     * Some devices persist a near-zero voice-call volume per output device
     * (for example earpiece index 1/15). A call that connects with that
     * setting is effectively silent, so raise the voice-call stream to an
     * audible minimum while leaving normal user-selected volumes untouched.
     */
    private fun ensureAudibleCallVolume() {
        try {
            val manager = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val current = manager.getStreamVolume(AudioManager.STREAM_VOICE_CALL)
            val max = manager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
            if (max <= 0 || current > 1) return
            val target = minOf(max, maxOf(4, max / 3))
            manager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, target, 0)
            Log.i(TAG, "Raised voice call volume from $current to $target (max=$max)")
        } catch (error: Exception) {
            Log.w(TAG, "Call volume check failed: ${error.javaClass.simpleName}")
        }
    }

    private fun applySpeaker() {
        val currentRoom = room ?: return
        try {
            val handler = currentRoom.audioSwitchHandler ?: return
            val devices = handler.availableAudioDevices
            if (devices.isNotEmpty()) {
                selectSpeakerDevice(handler, devices)
                return
            }
            // AudioSwitchHandler.start() runs asynchronously when the room
            // transitions to CONNECTING; the device list may still be empty
            // immediately after connect(). Retry briefly so the requested
            // route is applied once devices are discovered.
            val runScope = scope ?: return
            if (routeJob?.isActive == true) return
            val expectedGeneration = generation
            routeJob = runScope.launch {
                repeat(40) {
                    delay(50)
                    if (expectedGeneration != generation) return@launch
                    val activeRoom = room ?: return@launch
                    val activeHandler = activeRoom.audioSwitchHandler ?: return@launch
                    val available = activeHandler.availableAudioDevices
                    if (available.isNotEmpty()) {
                        selectSpeakerDevice(activeHandler, available)
                        return@launch
                    }
                }
                Log.w(TAG, "Audio route could not be applied: no devices discovered")
            }
        } catch (error: Exception) {
            Log.w(TAG, "Audio route update failed: ${error.javaClass.simpleName}")
        }
    }

    private fun disconnectRoom(target: Room?, completion: (() -> Unit)? = null) {
        if (target == null) {
            completion?.invoke()
            return
        }
        val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        cleanupScope.launch {
            try {
                target.disconnect()
            } catch (_: Exception) {
            }
            try {
                target.release()
            } catch (_: Exception) {
            }
            completion?.invoke()
            cleanupScope.cancel()
        }
    }

    private fun captureOptions(echo: Boolean): LocalAudioTrackOptions =
        LocalAudioTrackOptions(
            noiseSuppression = false,
            echoCancellation = echo,
            autoGainControl = false,
            highPassFilter = false
        )

    private suspend fun applyEchoCancellation(target: Room, enabled: Boolean) {
        val nextOptions = if (gigaEdgeEnabled) {
            captureOptions(enabled)
        } else {
            target.localParticipant.audioTrackCaptureDefaults.copy(echoCancellation = enabled)
        }
        target.localParticipant.audioTrackCaptureDefaults = nextOptions
        val publication = target.localParticipant.getTrackPublication(Track.Source.MICROPHONE)
        val track = publication?.track as? LocalAudioTrack ?: return
        val result = track.applyOptions(nextOptions)
        if (result.isFailure) {
            throw result.exceptionOrNull() ?: IllegalStateException("echo_cancellation_update_failed")
        }
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val result = JSObject()
        result.put("available", true)
        result.put("backend", "livekit-android")
        call.resolve(result)
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")
        if (url.isNullOrEmpty() || token.isNullOrEmpty()) {
            call.reject("native_call_media_missing_join")
            return
        }
        val initialMuted = call.getBoolean("muted", false) ?: false
        val initialSpeaker = call.getBoolean("speakerOn", false) ?: false
        val useGigaEdge = (call.getBoolean("useGigaEdge", true) ?: true) && Build.VERSION.SDK_INT >= 26
        val noiseCancellation = call.getBoolean("noiseCancellation", true) ?: true
        val nextEchoCancellation = call.getBoolean("echoCancellation", true) ?: true
        val currentGeneration = ++generation
        val previousRoom = room
        val previousProcessor = captureProcessor
        routeJob?.cancel()
        routeJob = null
        room = null
        captureProcessor = null
        scope?.cancel()
        scope = null
        muted = initialMuted
        speakerOn = initialSpeaker
        echoCancellation = nextEchoCancellation
        gigaEdgeEnabled = useGigaEdge

        val runScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        scope = runScope
        runScope.launch {
            if (previousRoom != null) {
                try {
                    previousRoom.disconnect()
                } catch (_: Exception) {
                }
                try {
                    previousRoom.release()
                } catch (_: Exception) {
                }
                try {
                    previousProcessor?.closeProcessor()
                } catch (_: Exception) {
                }
            }
            if (currentGeneration != generation) return@launch
            try {
                LiveKit.init(context.applicationContext)
                previousProcessor?.closeProcessor()
                val processor = if (useGigaEdge) {
                    GigaEdgeCaptureProcessor(context.applicationContext, true, noiseCancellation).also { captureProcessor = it }
                } else {
                    null
                }
                val audioOptions = AudioOptions(
                    audioProcessorOptions = AudioProcessorOptions(capturePostProcessor = processor)
                )
                val roomOptions = if (useGigaEdge) {
                    RoomOptions(
                        audioTrackCaptureDefaults = captureOptions(echoCancellation)
                    )
                } else {
                    RoomOptions(
                        audioTrackCaptureDefaults = LocalAudioTrackOptions(
                            echoCancellation = echoCancellation
                        )
                    )
                }
                val newRoom = LiveKit.create(
                    context.applicationContext,
                    roomOptions,
                    LiveKitOverrides(audioOptions = audioOptions)
                )
                room = newRoom
                newRoom.connect(url, token, ConnectOptions())
                if (currentGeneration != generation) {
                    processor?.closeProcessor()
                    disconnectRoom(newRoom)
                    return@launch
                }
                newRoom.localParticipant.setMicrophoneEnabled(!muted)
                newRoom.setSpeakerMute(false)
                applySpeaker()
                Log.i(
                    TAG,
                    "Connected participants=${newRoom.remoteParticipants.size} speakerOn=$speakerOn " +
                        "gigaEdge=$useGigaEdge noiseCancellation=$noiseCancellation echoCancellation=$echoCancellation"
                )
                val result = JSObject()
                result.put("connected", true)
                result.put("backend", "livekit-android")
                result.put("participants", newRoom.remoteParticipants.size)
                call.resolve(result)
            } catch (error: Exception) {
                Log.w(TAG, "Connect failed: ${error.javaClass.simpleName}: ${error.message}")
                if (currentGeneration == generation) {
                    val failed = room
                    room = null
                    captureProcessor?.closeProcessor()
                    captureProcessor = null
                    disconnectRoom(failed)
                }
                call.reject("native_call_media_connect_failed", error)
            }
        }
    }

    @PluginMethod
    fun setMicrophoneMuted(call: PluginCall) {
        val nextMuted = call.getBoolean("muted", true) ?: true
        muted = nextMuted
        val currentRoom = room
        val runScope = scope
        if (currentRoom == null || runScope == null) {
            call.resolve()
            return
        }
        runScope.launch {
            try {
                currentRoom.localParticipant.setMicrophoneEnabled(!nextMuted)
                call.resolve()
            } catch (error: Exception) {
                call.reject("native_call_media_mute_failed", error)
            }
        }
    }

    @PluginMethod
    fun setSpeaker(call: PluginCall) {
        speakerOn = call.getBoolean("enabled", true) ?: true
        applySpeaker()
        call.resolve()
    }

    @PluginMethod
    fun setNoiseCancellation(call: PluginCall) {
        val enabled = call.getBoolean("enabled", true) ?: true
        captureProcessor?.setNoiseCancellation(enabled)
        call.resolve()
    }

    @PluginMethod
    fun setEchoCancellation(call: PluginCall) {
        val enabled = call.getBoolean("enabled", true) ?: true
        echoCancellation = enabled
        val currentRoom = room
        val runScope = scope
        if (currentRoom == null || runScope == null) {
            call.resolve()
            return
        }
        runScope.launch {
            try {
                applyEchoCancellation(currentRoom, enabled)
                call.resolve()
            } catch (error: Exception) {
                call.reject("native_call_media_echo_failed", error)
            }
        }
    }

    @PluginMethod
    fun getState(call: PluginCall) {
        val currentRoom = room
        val result = JSObject()
        result.put("connected", currentRoom != null)
        result.put("participants", currentRoom?.remoteParticipants?.size ?: 0)
        result.put("muted", muted)
        result.put("speakerOn", speakerOn)
        result.put("echoCancellation", echoCancellation)
        val capture = captureProcessor
        if (capture != null) {
            val stats = JSObject()
            for ((key, value) in capture.stats()) stats.put(key, value)
            result.put("gigaEdge", stats)
        }
        call.resolve(result)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        ++generation
        routeJob?.cancel()
        routeJob = null
        val previousRoom = room
        room = null
        val processor = captureProcessor
        captureProcessor = null
        val previousScope = scope
        scope = null
        previousScope?.cancel()
        disconnectRoom(previousRoom) {
            processor?.closeProcessor()
            call.resolve()
        }
    }

    override fun handleOnDestroy() {
        ++generation
        routeJob?.cancel()
        routeJob = null
        val previousRoom = room
        room = null
        val processor = captureProcessor
        captureProcessor = null
        scope?.cancel()
        scope = null
        disconnectRoom(previousRoom)
        processor?.closeProcessor()
        super.handleOnDestroy()
    }
}
