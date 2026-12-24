package chat.atoll.speech;

import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Native read-aloud bridge backed by Android's TextToSpeech service.
 *
 * The plugin keeps speech local to the device: network-required voices are
 * excluded from the voice list and never selected. Long messages are split
 * into engine-sized chunks while still reporting a single utterance lifecycle.
 */
@CapacitorPlugin(name = "Speech")
public class SpeechPlugin extends Plugin {

    private interface ReadyCallback {
        void onReady(boolean available);
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private final List<ReadyCallback> readyCallbacks = new ArrayList<>();
    private final AtomicInteger utteranceCounter = new AtomicInteger(1);

    private TextToSpeech tts;
    private boolean initializing = false;
    private boolean initialized = false;
    private boolean available = false;
    private boolean destroyed = false;
    private String activeUtteranceId = null;
    private int activeChunkTotal = 0;
    private int activeChunkDone = 0;

    private final UtteranceProgressListener progressListener = new UtteranceProgressListener() {
        @Override
        public void onStart(String utteranceId) {}

        @Override
        public void onDone(String utteranceId) {
            handleChunkFinished(utteranceId, false, null);
        }

        @Override
        public void onError(String utteranceId) {
            handleChunkFinished(utteranceId, false, "tts_error");
        }

        @Override
        public void onError(String utteranceId, int errorCode) {
            handleChunkFinished(utteranceId, false, "tts_error_" + errorCode);
        }

        @Override
        public void onStop(String utteranceId, boolean interrupted) {
            handleChunkFinished(utteranceId, true, null);
        }
    };

    private void ensureReady(ReadyCallback callback) {
        synchronized (lock) {
            if (destroyed) {
                callback.onReady(false);
                return;
            }
            if (initialized) {
                callback.onReady(available);
                return;
            }
            readyCallbacks.add(callback);
            if (initializing) return;
            initializing = true;
        }

        mainHandler.post(() -> {
            if (destroyed) {
                finishInit(false);
                return;
            }
            try {
                tts = new TextToSpeech(getContext().getApplicationContext(), status -> {
                    if (status == TextToSpeech.SUCCESS && tts != null) {
                        tts.setOnUtteranceProgressListener(progressListener);
                        finishInit(true);
                    } else {
                        shutdownEngine();
                        finishInit(false);
                    }
                });
            } catch (Exception error) {
                shutdownEngine();
                finishInit(false);
            }
        });
    }

    private void finishInit(boolean ok) {
        List<ReadyCallback> callbacks;
        synchronized (lock) {
            initializing = false;
            initialized = true;
            available = ok;
            callbacks = new ArrayList<>(readyCallbacks);
            readyCallbacks.clear();
        }
        for (ReadyCallback callback : callbacks) {
            callback.onReady(ok);
        }
    }

    private void shutdownEngine() {
        TextToSpeech engine = tts;
        tts = null;
        if (engine != null) {
            try {
                engine.stop();
            } catch (Exception ignored) {}
            try {
                engine.shutdown();
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void handleOnDestroy() {
        List<ReadyCallback> callbacks;
        synchronized (lock) {
            destroyed = true;
            available = false;
            activeUtteranceId = null;
            activeChunkTotal = 0;
            activeChunkDone = 0;
            callbacks = new ArrayList<>(readyCallbacks);
            readyCallbacks.clear();
        }
        for (ReadyCallback callback : callbacks) {
            callback.onReady(false);
        }
        mainHandler.post(this::shutdownEngine);
        super.handleOnDestroy();
    }

    @PluginMethod
    public void available(PluginCall call) {
        ensureReady(ok -> {
            JSObject result = new JSObject();
            result.put("available", ok);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void voices(PluginCall call) {
        ensureReady(ok -> {
            JSArray list = new JSArray();
            if (ok && tts != null) {
                Set<Voice> voiceSet = null;
                try {
                    voiceSet = tts.getVoices();
                } catch (Exception ignored) {}
                if (voiceSet != null) {
                    List<Voice> localVoices = new ArrayList<>();
                    for (Voice voice : voiceSet) {
                        if (voice != null && !voice.isNetworkConnectionRequired()) {
                            localVoices.add(voice);
                        }
                    }
                    Collections.sort(localVoices, (left, right) -> {
                        String leftLanguage = left.getLocale() != null ? left.getLocale().toLanguageTag() : "";
                        String rightLanguage = right.getLocale() != null ? right.getLocale().toLanguageTag() : "";
                        int byLanguage = leftLanguage.compareToIgnoreCase(rightLanguage);
                        if (byLanguage != 0) return byLanguage;
                        String leftName = left.getName() != null ? left.getName() : "";
                        String rightName = right.getName() != null ? right.getName() : "";
                        return leftName.compareToIgnoreCase(rightName);
                    });
                    for (Voice voice : localVoices) {
                        String name = voice.getName() != null ? voice.getName() : "";
                        if (name.isEmpty()) continue;
                        JSObject item = new JSObject();
                        item.put("id", name);
                        item.put("name", name);
                        item.put("language", voice.getLocale() != null ? voice.getLocale().toLanguageTag() : "");
                        item.put("local", true);
                        list.put(item);
                    }
                }
            }
            JSObject result = new JSObject();
            result.put("voices", list);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.trim().isEmpty()) {
            resolveStarted(call, false, null);
            return;
        }
        String requestedId = call.getString("utteranceId");
        final String utteranceId = (requestedId != null && !requestedId.isEmpty())
            ? requestedId
            : "tts-" + utteranceCounter.getAndIncrement();
        double rate = clamp(call.getDouble("rate", 1.0), 0.25, 3.0);
        double pitch = clamp(call.getDouble("pitch", 1.0), 0.5, 2.0);
        boolean cancel = !Boolean.FALSE.equals(call.getBoolean("cancel", true));
        String voiceName = call.getString("voice");
        String language = call.getString("language");

        ensureReady(ok -> {
            if (!ok || tts == null) {
                resolveStarted(call, false, utteranceId);
                return;
            }
            if (cancel) {
                finishActive(true);
            }
            applyVoice(voiceName, language);
            tts.setSpeechRate((float) rate);
            tts.setPitch((float) pitch);

            List<String> chunks = splitText(text, TextToSpeech.getMaxSpeechInputLength());
            synchronized (lock) {
                activeUtteranceId = utteranceId;
                activeChunkTotal = chunks.size();
                activeChunkDone = 0;
            }

            int result = TextToSpeech.SUCCESS;
            for (int index = 0; index < chunks.size(); index++) {
                String chunkId = chunks.size() == 1 ? utteranceId : utteranceId + "#" + index;
                int mode = index == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
                int status = tts.speak(chunks.get(index), mode, null, chunkId);
                if (status != TextToSpeech.SUCCESS) {
                    result = status;
                    break;
                }
            }

            if (result != TextToSpeech.SUCCESS) {
                synchronized (lock) {
                    if (utteranceId.equals(activeUtteranceId)) {
                        activeUtteranceId = null;
                        activeChunkTotal = 0;
                        activeChunkDone = 0;
                    }
                }
                resolveStarted(call, false, utteranceId);
            } else {
                resolveStarted(call, true, utteranceId);
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        String id;
        synchronized (lock) {
            id = activeUtteranceId;
            activeUtteranceId = null;
            activeChunkTotal = 0;
            activeChunkDone = 0;
        }
        TextToSpeech engine = tts;
        if (engine != null) {
            try {
                engine.stop();
            } catch (Exception ignored) {}
        }
        if (id != null) {
            emitEnd(id, true, null);
        }
        JSObject result = new JSObject();
        result.put("stopped", true);
        call.resolve(result);
    }

    private void finishActive(boolean cancelled) {
        String id;
        synchronized (lock) {
            id = activeUtteranceId;
            activeUtteranceId = null;
            activeChunkTotal = 0;
            activeChunkDone = 0;
        }
        TextToSpeech engine = tts;
        if (engine != null) {
            try {
                engine.stop();
            } catch (Exception ignored) {}
        }
        if (id != null) {
            emitEnd(id, cancelled, null);
        }
    }

    private void handleChunkFinished(String chunkId, boolean cancelled, String error) {
        String finishedId = null;
        synchronized (lock) {
            if (activeUtteranceId == null || !isChunkOf(chunkId, activeUtteranceId)) return;
            if (cancelled || error != null) {
                finishedId = activeUtteranceId;
                activeUtteranceId = null;
                activeChunkTotal = 0;
                activeChunkDone = 0;
            } else {
                activeChunkDone += 1;
                if (activeChunkDone >= activeChunkTotal) {
                    finishedId = activeUtteranceId;
                    activeUtteranceId = null;
                    activeChunkTotal = 0;
                    activeChunkDone = 0;
                }
            }
        }
        if (finishedId != null) {
            if (error != null) {
                TextToSpeech engine = tts;
                if (engine != null) {
                    try {
                        engine.stop();
                    } catch (Exception ignored) {}
                }
            }
            emitEnd(finishedId, cancelled, error);
        }
    }

    private static boolean isChunkOf(String chunkId, String utteranceId) {
        return chunkId != null && (chunkId.equals(utteranceId) || chunkId.startsWith(utteranceId + "#"));
    }

    private void emitEnd(String utteranceId, boolean cancelled, String error) {
        JSObject data = new JSObject();
        data.put("utteranceId", utteranceId);
        data.put("cancelled", cancelled);
        if (error != null) data.put("error", error);
        mainHandler.post(() -> {
            if (!destroyed) {
                notifyListeners("speechEnd", data);
            }
        });
    }

    private void applyVoice(String voiceName, String language) {
        TextToSpeech engine = tts;
        if (engine == null) return;
        Set<Voice> voiceSet = null;
        try {
            voiceSet = engine.getVoices();
        } catch (Exception ignored) {}

        Voice selected = null;
        if (voiceSet != null) {
            if (voiceName != null && !voiceName.isEmpty()) {
                for (Voice voice : voiceSet) {
                    if (voice != null && !voice.isNetworkConnectionRequired() && voiceName.equals(voice.getName())) {
                        selected = voice;
                        break;
                    }
                }
            }
            if (selected == null && language != null && !language.isEmpty()) {
                Locale wanted = Locale.forLanguageTag(language);
                int bestScore = 0;
                for (Voice voice : voiceSet) {
                    if (voice == null || voice.isNetworkConnectionRequired() || voice.getLocale() == null) continue;
                    Locale locale = voice.getLocale();
                    if (!locale.getLanguage().equalsIgnoreCase(wanted.getLanguage())) continue;
                    int score = locale.getCountry().equalsIgnoreCase(wanted.getCountry()) ? 3 : 2;
                    if (score > bestScore) {
                        bestScore = score;
                        selected = voice;
                    }
                }
            }
            if (selected == null && (voiceName == null || voiceName.isEmpty()) && (language == null || language.isEmpty())) {
                try {
                    Voice defaultVoice = engine.getDefaultVoice();
                    if (defaultVoice != null && !defaultVoice.isNetworkConnectionRequired()) {
                        selected = defaultVoice;
                    }
                } catch (Exception ignored) {}
            }
        }

        if (selected != null) {
            try {
                engine.setVoice(selected);
            } catch (Exception ignored) {}
            return;
        }
        if (language != null && !language.isEmpty()) {
            try {
                engine.setLanguage(Locale.forLanguageTag(language));
            } catch (Exception ignored) {}
        } else if (voiceName == null || voiceName.isEmpty()) {
            try {
                engine.setLanguage(Locale.getDefault());
            } catch (Exception ignored) {}
        }
    }

    private static List<String> splitText(String text, int maxLength) {
        List<String> chunks = new ArrayList<>();
        int limit = maxLength > 0 ? maxLength - 1 : 3500;
        if (limit < 1) limit = 1;
        int start = 0;
        while (start < text.length()) {
            int end = Math.min(text.length(), start + limit);
            if (end < text.length()) {
                int split = -1;
                for (int index = end; index > start; index--) {
                    char character = text.charAt(index - 1);
                    if (character == ' ' || character == '\n' || character == '\t'
                        || character == '.' || character == ',' || character == ';'
                        || character == ':' || character == '!' || character == '?') {
                        split = index;
                        break;
                    }
                }
                if (split > start) end = split;
            }
            chunks.add(text.substring(start, end));
            start = end;
        }
        if (chunks.isEmpty()) chunks.add("");
        return chunks;
    }

    private static double clamp(Double value, double min, double max) {
        double resolved = value == null ? 1.0 : value;
        return Math.max(min, Math.min(max, resolved));
    }

    private void resolveStarted(PluginCall call, boolean started, String utteranceId) {
        JSObject result = new JSObject();
        result.put("started", started);
        if (utteranceId != null) result.put("utteranceId", utteranceId);
        call.resolve(result);
    }
}
