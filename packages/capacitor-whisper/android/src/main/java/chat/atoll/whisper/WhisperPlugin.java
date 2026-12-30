package chat.atoll.whisper;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native local speech-to-text backed by whisper.cpp (JNI).
 *
 * Audio never leaves the device. Model files are downloaded directly to the
 * app-private, non-backed-up storage and verified before use.
 */
@CapacitorPlugin(name = "Whisper")
public class WhisperPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "atoll-whisper");
        thread.setDaemon(true);
        return thread;
    });
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, AtomicBoolean> downloads = new ConcurrentHashMap<>();
    private final AtomicBoolean transcribeCancel = new AtomicBoolean(false);

    private long nativeHandle = 0;
    private String loadedModelPath = null;
    private long tinyasrHandle = 0;
    private String loadedTinyAsrKey = null;
    private long lidHandle = 0;
    private String loadedLidKey = null;
    private boolean transcribing = false;
    private boolean destroyed = false;

    private static final class WhisperException extends Exception {
        WhisperException(String message) {
            super(message);
        }
    }

    @Override
    protected void handleOnPause() {
        transcribeCancel.set(true);
        synchronized (this) {
            long handle = nativeHandle;
            if (handle != 0) {
                WhisperLib.nativeCancel(handle);
            }
        }
        if (!destroyed) {
            try {
                executor.execute(this::releaseEngine);
            } catch (Exception ignored) {}
        }
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        transcribeCancel.set(true);
        for (AtomicBoolean flag : downloads.values()) {
            flag.set(true);
        }
        synchronized (this) {
            long handle = nativeHandle;
            if (handle != 0) {
                WhisperLib.nativeCancel(handle);
            }
        }
        try {
            executor.execute(this::releaseEngine);
            executor.shutdown();
        } catch (Exception ignored) {}
        super.handleOnDestroy();
    }

    @PluginMethod
    public void capabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("tinyasr", true);
        call.resolve(result);
    }

    @PluginMethod
    public void modelInfo(PluginCall call) {
        try {
            File file = modelFile(call.getString("modelId"), call.getInt("version", 1), call.getString("fileName"));
            JSObject result = new JSObject();
            result.put("path", file.getAbsolutePath());
            result.put("exists", file.isFile());
            result.put("sizeBytes", file.isFile() ? file.length() : 0);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("invalid_model_path");
        }
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        String modelId = call.getString("modelId");
        Integer version = call.getInt("version", 1);
        if (!validSegment(modelId) || version == null || version < 1) {
            call.reject("invalid_model_path");
            return;
        }
        executor.execute(() -> {
            try {
                File modelDir = new File(new File(nativeRoot(), "models"), modelId);
                String modelDirPrefix = modelDir.getAbsolutePath() + File.separator;
                if ((loadedModelPath != null && loadedModelPath.startsWith(modelDirPrefix)) ||
                    (loadedTinyAsrKey != null && loadedTinyAsrKey.startsWith(modelDirPrefix)) ||
                    (loadedLidKey != null && loadedLidKey.startsWith(modelDirPrefix))) {
                    releaseEngine();
                }
                File versionDir = new File(modelDir, String.valueOf(version));
                deleteRecursively(versionDir);
                JSObject result = new JSObject();
                result.put("deleted", true);
                resolveOnMain(call, result);
            } catch (Exception error) {
                rejectOnMain(call, "delete_failed");
            }
        });
    }

    @PluginMethod
    public void downloadModel(PluginCall call) {
        String urlString = call.getString("url");
        String modelId = call.getString("modelId");
        Integer version = call.getInt("version", 1);
        String fileName = call.getString("fileName");
        Long expectedSize = call.getLong("sizeBytes");
        String expectedSha = call.getString("sha256");
        String requestId = call.getString("requestId", UUID.randomUUID().toString());
        if (urlString == null || !validSegment(modelId) || version == null || !validFileName(fileName) || requestId == null) {
            call.reject("invalid_download_request");
            return;
        }
        AtomicBoolean cancelled = new AtomicBoolean(false);
        downloads.put(requestId, cancelled);
        executor.execute(() -> {
            File tempFile = null;
            HttpURLConnection connection = null;
            try {
                URL url = new URL(urlString);
                String protocol = url.getProtocol().toLowerCase(Locale.ROOT);
                if (!protocol.equals("https") && !protocol.equals("http")) {
                    throw new WhisperException("transcription_model_download_failed:scheme");
                }
                File target = modelFile(modelId, version, fileName);
                File parent = target.getParentFile();
                if (parent == null || !parent.exists() && !parent.mkdirs()) {
                    throw new WhisperException("transcription_model_download_failed:storage");
                }
                tempFile = new File(parent, fileName + ".part");
                if (tempFile.exists()) tempFile.delete();

                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(30000);
                connection.setRequestProperty("Accept-Encoding", "identity");
                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new WhisperException("transcription_model_download_failed:" + status);
                }
                long total = expectedSize != null && expectedSize > 0
                    ? expectedSize
                    : connection.getContentLengthLong();
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long loaded = 0;
                long lastEmit = 0;
                byte[] buffer = new byte[64 * 1024];
                try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(tempFile)) {
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (cancelled.get()) throw new WhisperException("transcription_aborted");
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        loaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 100 || (total > 0 && loaded >= total)) {
                            lastEmit = now;
                            emitDownloadProgress(requestId, loaded, total, false);
                        }
                    }
                }
                if (cancelled.get()) throw new WhisperException("transcription_aborted");
                if (expectedSize != null && expectedSize > 0 && loaded != expectedSize) {
                    throw new WhisperException("transcription_model_size_mismatch:" + loaded + ":" + expectedSize);
                }
                if (expectedSha != null && !expectedSha.isEmpty()) {
                    String actual = hex(digest.digest());
                    if (!actual.equalsIgnoreCase(expectedSha)) {
                        throw new WhisperException("transcription_model_download_failed:sha256");
                    }
                }
                if (target.exists() && !target.delete()) {
                    throw new WhisperException("transcription_model_download_failed:replace");
                }
                if (!tempFile.renameTo(target)) {
                    throw new WhisperException("transcription_model_download_failed:rename");
                }
                tempFile = null;
                emitDownloadProgress(requestId, loaded, loaded, true);
                JSObject result = new JSObject();
                result.put("path", target.getAbsolutePath());
                result.put("sizeBytes", loaded);
                resolveOnMain(call, result);
            } catch (Exception error) {
                if (tempFile != null) tempFile.delete();
                String message = error.getMessage();
                if (message == null || message.isEmpty()) {
                    message = error instanceof IOException ? "transcription_model_download_failed:network" : "transcription_model_download_failed";
                }
                rejectOnMain(call, message);
            } finally {
                downloads.remove(requestId);
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String requestId = call.getString("requestId");
        if (requestId != null) {
            AtomicBoolean flag = downloads.get(requestId);
            if (flag != null) flag.set(true);
        }
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    @PluginMethod
    public void createTempAudio(PluginCall call) {
        try {
            File dir = tempAudioDir();
            cleanupOldTempFiles(dir);
            File file = new File(dir, "audio-" + UUID.randomUUID() + ".f32");
            JSObject result = new JSObject();
            result.put("path", file.getAbsolutePath());
            call.resolve(result);
        } catch (Exception error) {
            call.reject("transcription_temp_audio_failed");
        }
    }

    @PluginMethod
    public void writeTempAudio(PluginCall call) {
        String path = call.getString("path");
        String data = call.getString("data");
        Boolean append = call.getBoolean("append", true);
        if (path == null || data == null) {
            call.reject("transcription_audio_decode_failed");
            return;
        }
        try {
            File file = checkedTempAudioFile(path);
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            try (FileOutputStream out = new FileOutputStream(file, Boolean.TRUE.equals(append))) {
                out.write(bytes);
            }
            JSObject result = new JSObject();
            result.put("sizeBytes", file.length());
            call.resolve(result);
        } catch (Exception error) {
            call.reject("transcription_audio_decode_failed");
        }
    }

    @PluginMethod
    public void deleteTempAudio(PluginCall call) {
        String path = call.getString("path");
        if (path != null) {
            try {
                checkedTempAudioFile(path).delete();
            } catch (Exception ignored) {}
        }
        JSObject result = new JSObject();
        result.put("deleted", true);
        call.resolve(result);
    }

    @PluginMethod
    public void transcribe(PluginCall call) {
        String audioPath = call.getString("path");
        String modelPath = call.getString("modelPath");
        String engine = call.getString("engine", "whisper");
        String language = call.getString("language", "auto");
        int threads = call.getInt("threads", defaultThreads());
        int beamSize = call.getInt("beamSize", 1);
        String vadPath = call.getString("vadPath");
        String paraPath = call.getString("paraPath");
        String contextTitle = call.getString("contextTitle");
        String contextDescription = call.getString("contextDescription");
        String contextCaption = call.getString("contextCaption");
        if (audioPath == null || modelPath == null) {
            call.reject("transcription_audio_decode_failed");
            return;
        }
        final File audioFile;
        final File modelFile;
        try {
            audioFile = checkedTempAudioFile(audioPath);
            modelFile = new File(modelPath);
        } catch (Exception error) {
            call.reject("transcription_audio_decode_failed");
            return;
        }
        final boolean tinyasr = "tinyasr".equals(engine);
        transcribeCancel.set(false);
        executor.execute(() -> {
            try {
                if (!modelFile.isFile()) {
                    throw new WhisperException("transcription_model_download_failed:missing");
                }
                if (transcribeCancel.get()) throw new WhisperException("transcription_aborted");
                float[] samples;
                if (tinyasr) {
                    if (vadPath == null) throw new WhisperException("transcription_model_download_failed:missing_vad");
                    File vadFile = new File(vadPath);
                    if (!vadFile.isFile()) throw new WhisperException("transcription_model_download_failed:missing_vad");
                    File paraFile = paraPath == null || paraPath.isEmpty() ? null : new File(paraPath);
                    if (paraFile != null && !paraFile.isFile()) paraFile = null;
                    ensureTinyAsrEngine(modelFile, vadFile, paraFile);
                    samples = readFloatPcm(audioFile);
                    if (samples.length == 0) throw new WhisperException("transcription_audio_decode_failed");
                    if (transcribeCancel.get()) throw new WhisperException("transcription_aborted");
                    transcribing = true;
                    String[] pieces;
                    try {
                        pieces = TinyAsrLib.nativeTranscribe(
                            tinyasrHandle,
                            samples,
                            language,
                            Math.max(1, Math.min(8, threads)),
                            Math.max(1, beamSize),
                            contextTitle,
                            contextDescription,
                            contextCaption
                        );
                    } finally {
                        transcribing = false;
                    }
                    if (pieces == null) {
                        throw new WhisperException("transcription_failed");
                    }
                    String text = parseTinyAsrPieces(pieces);
                    JSObject result = new JSObject();
                    result.put("text", text);
                    result.put("language", language == null || "auto".equals(language) ? "" : language);
                    resolveOnMain(call, result);
                    return;
                }
                ensureEngine(modelFile);
                samples = readFloatPcm(audioFile);
                if (samples.length == 0) throw new WhisperException("transcription_audio_decode_failed");
                if (transcribeCancel.get()) throw new WhisperException("transcription_aborted");
                transcribing = true;
                String[] output;
                try {
                    output = WhisperLib.nativeTranscribe(
                        nativeHandle,
                        samples,
                        Math.max(1, Math.min(8, threads)),
                        language,
                        Math.max(1, beamSize)
                    );
                } finally {
                    transcribing = false;
                }
                if (output == null || output.length < 2) {
                    throw new WhisperException("transcription_failed");
                }
                JSObject result = new JSObject();
                result.put("text", output[0] == null ? "" : output[0]);
                result.put("language", output[1] == null ? "" : output[1]);
                resolveOnMain(call, result);
            } catch (Exception error) {
                String message = error.getMessage();
                if (message == null || message.isEmpty()) message = "transcription_failed";
                rejectOnMain(call, message);
            }
        });
    }

    @PluginMethod
    public void detectLanguage(PluginCall call) {
        String audioPath = call.getString("path");
        String lidPath = call.getString("lidPath");
        String vadPath = call.getString("vadPath");
        String candidates = call.getString("candidates", "");
        int threads = call.getInt("threads", defaultThreads());
        if (audioPath == null || lidPath == null || vadPath == null) {
            call.reject("transcription_audio_decode_failed");
            return;
        }
        final File audioFile;
        final File lidFile;
        final File vadFile;
        try {
            audioFile = checkedTempAudioFile(audioPath);
            lidFile = new File(lidPath);
            vadFile = new File(vadPath);
        } catch (Exception error) {
            call.reject("transcription_audio_decode_failed");
            return;
        }
        transcribeCancel.set(false);
        executor.execute(() -> {
            try {
                if (!lidFile.isFile() || !vadFile.isFile()) {
                    throw new WhisperException("transcription_model_download_failed:missing_lid");
                }
                ensureLid(lidFile, vadFile);
                float[] samples = readFloatPcm(audioFile);
                if (samples.length == 0) throw new WhisperException("transcription_audio_decode_failed");
                transcribing = true;
                String[] output;
                try {
                    output = TinyAsrLib.nativeDetectLanguage(lidHandle, samples, candidates);
                } finally {
                    transcribing = false;
                }
                if (output == null || output.length < 2) {
                    throw new WhisperException("transcription_language_detect_failed");
                }
                JSObject result = new JSObject();
                result.put("language", output[0] == null ? "" : output[0]);
                try {
                    result.put("probability", Double.parseDouble(output[1]));
                } catch (Exception ignored) {
                    result.put("probability", 0.0);
                }
                resolveOnMain(call, result);
            } catch (Exception error) {
                String message = error.getMessage();
                if (message == null || message.isEmpty()) message = "transcription_language_detect_failed";
                rejectOnMain(call, message);
            }
        });
    }

    @PluginMethod
    public void cancelTranscribe(PluginCall call) {
        transcribeCancel.set(true);
        synchronized (this) {
            if (nativeHandle != 0) {
                WhisperLib.nativeCancel(nativeHandle);
            }
        }
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    @PluginMethod
    public void unloadModel(PluginCall call) {
        executor.execute(() -> {
            releaseEngine();
            JSObject result = new JSObject();
            result.put("unloaded", true);
            resolveOnMain(call, result);
        });
    }

    private static String parseTinyAsrPieces(String[] pieces) {
        StringBuilder text = new StringBuilder();
        for (String piece : pieces) {
            if (piece == null || piece.isEmpty()) continue;
            try {
                JSONArray words = new JSONArray(piece);
                for (int i = 0; i < words.length(); i++) {
                    JSONObject word = words.optJSONObject(i);
                    if (word == null) continue;
                    String value = word.optString("text", "");
                    if (value.isEmpty()) continue;
                    boolean join = word.optBoolean("join", false);
                    if (text.length() > 0 && !join) text.append(' ');
                    text.append(value);
                }
            } catch (Exception ignored) {
                if (text.length() > 0) text.append(' ');
                text.append(piece);
            }
        }
        return text.toString();
    }

    private void ensureTinyAsrEngine(File modelFile, File vadFile, File paraFile) throws WhisperException {
        String modelPath = modelFile.getAbsolutePath();
        String vadPath = vadFile.getAbsolutePath();
        String paraPath = paraFile != null ? paraFile.getAbsolutePath() : "";
        String key = modelPath + "|" + vadPath + "|" + paraPath;
        if (tinyasrHandle != 0 && key.equals(loadedTinyAsrKey)) return;
        releaseEngine();
        long handle = TinyAsrLib.nativeLoadModel(modelPath, vadPath, paraPath.isEmpty() ? null : paraPath);
        if (handle == 0) {
            throw new WhisperException("transcription_model_load_failed");
        }
        synchronized (this) {
            tinyasrHandle = handle;
            loadedTinyAsrKey = key;
        }
    }

    private void ensureLid(File lidFile, File vadFile) throws WhisperException {
        String key = lidFile.getAbsolutePath() + "|" + vadFile.getAbsolutePath();
        if (lidHandle != 0 && key.equals(loadedLidKey)) return;
        releaseEngine();
        long handle = TinyAsrLib.nativeLoadLid(lidFile.getAbsolutePath(), vadFile.getAbsolutePath());
        if (handle == 0) {
            throw new WhisperException("transcription_model_load_failed");
        }
        synchronized (this) {
            lidHandle = handle;
            loadedLidKey = key;
        }
    }

    private void ensureEngine(File modelFile) throws WhisperException {
        String path = modelFile.getAbsolutePath();
        if (nativeHandle != 0 && path.equals(loadedModelPath)) return;
        releaseEngine();
        long handle = WhisperLib.nativeLoadModel(path, false);
        if (handle == 0) {
            throw new WhisperException("transcription_model_load_failed");
        }
        synchronized (this) {
            nativeHandle = handle;
            loadedModelPath = path;
        }
    }

    private void releaseEngine() {
        synchronized (this) {
            if (transcribing) return;
            if (nativeHandle != 0) {
                WhisperLib.nativeFreeModel(nativeHandle);
                nativeHandle = 0;
            }
            if (tinyasrHandle != 0) {
                TinyAsrLib.nativeFreeModel(tinyasrHandle);
                tinyasrHandle = 0;
            }
            if (lidHandle != 0) {
                TinyAsrLib.nativeFreeLid(lidHandle);
                lidHandle = 0;
            }
            loadedModelPath = null;
            loadedTinyAsrKey = null;
            loadedLidKey = null;
        }
    }

    private float[] readFloatPcm(File file) throws IOException, WhisperException {
        long length = file.length();
        if (length <= 0 || length > 256L * 1024L * 1024L || length % 4 != 0) {
            throw new WhisperException("transcription_audio_decode_failed");
        }
        byte[] bytes = new byte[(int) length];
        try (FileInputStream in = new FileInputStream(file)) {
            int offset = 0;
            while (offset < bytes.length) {
                int read = in.read(bytes, offset, bytes.length - offset);
                if (read == -1) break;
                offset += read;
            }
            if (offset != bytes.length) throw new WhisperException("transcription_audio_decode_failed");
        }
        float[] samples = new float[bytes.length / 4];
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(samples);
        return samples;
    }

    private void emitDownloadProgress(String requestId, long loaded, long total, boolean done) {
        mainHandler.post(() -> {
            if (destroyed) return;
            JSObject data = new JSObject();
            data.put("requestId", requestId);
            data.put("loadedBytes", loaded);
            data.put("totalBytes", total);
            data.put("done", done);
            notifyListeners("whisperDownloadProgress", data);
        });
    }

    private void resolveOnMain(PluginCall call, JSObject result) {
        mainHandler.post(() -> call.resolve(result));
    }

    private void rejectOnMain(PluginCall call, String message) {
        mainHandler.post(() -> call.reject(message));
    }

    private File nativeRoot() {
        Context context = getContext().getApplicationContext();
        File root = new File(context.getNoBackupFilesDir(), "atoll-whisper");
        if (!root.exists()) root.mkdirs();
        return root;
    }

    private File modelFile(String modelId, int version, String fileName) throws WhisperException {
        if (!validSegment(modelId) || version < 1 || !validFileName(fileName)) {
            throw new WhisperException("valid_model_path_required");
        }
        File dir = new File(new File(new File(nativeRoot(), "models"), modelId), String.valueOf(version));
        if (!dir.exists() && !dir.mkdirs()) throw new WhisperException("invalid_model_path");
        return new File(dir, fileName);
    }

    private File tempAudioDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), "atoll-whisper-tmp");
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("temp_dir");
        return dir;
    }

    private File checkedTempAudioFile(String path) throws IOException, WhisperException {
        File dir = tempAudioDir();
        File file = new File(path);
        String root = dir.getCanonicalPath();
        String target = file.getCanonicalPath();
        if (!target.startsWith(root + File.separator)) {
            throw new WhisperException("invalid_temp_audio_path");
        }
        return file;
    }

    private void cleanupOldTempFiles(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
        for (File file : files) {
            if (file.isFile() && file.lastModified() < cutoff) file.delete();
        }
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursively(child);
            }
        }
        file.delete();
    }

    private static boolean validSegment(String value) {
        return value != null && !value.isEmpty() && !value.contains("..") && value.matches("[A-Za-z0-9._-]+");
    }

    private static boolean validFileName(String value) {
        return value != null && !value.isEmpty() && !value.contains("..") && !value.contains("/") && !value.contains("\\")
            && value.matches("[A-Za-z0-9._-]+");
    }

    private static String hex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            builder.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        }
        return builder.toString();
    }

    private static int defaultThreads() {
        int cores = Runtime.getRuntime().availableProcessors();
        return Math.max(1, Math.min(4, cores - 1));
    }
}
