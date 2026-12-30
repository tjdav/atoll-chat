package chat.atoll.share;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native share bridge.
 *
 * Outgoing: stages files in the app cache and opens the Android system share
 * chooser with FileProvider URIs. File bytes cross the JS bridge in chunks so
 * large media does not need one huge base64 string.
 *
 * Incoming: consumes ACTION_SEND / ACTION_SEND_MULTIPLE intents, copies shared
 * content URIs into a short-lived cache inbox, and exposes the payload to the
 * web app for its room picker and encrypted composer.
 */
@CapacitorPlugin(name = "Share")
public class SharePlugin extends Plugin {
    private static final int MAX_INCOMING_FILES = 10;
    private static final long MAX_INCOMING_FILE_BYTES = 250L * 1024L * 1024L;
    private static final long STALE_SHARE_MS = 24L * 60L * 60L * 1000L;
    private static final long OUTGOING_CLEANUP_DELAY_MS = 10L * 60L * 1000L;

    private static class OutFile {
        String id;
        String name;
        String mimeType;
        File file;
    }

    private static class ShareSession {
        String id;
        String title;
        String text;
        String url;
        File dir;
        final List<OutFile> files = new ArrayList<>();
        final Map<String, OutFile> filesById = new ConcurrentHashMap<>();
    }

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private final Map<String, ShareSession> sessions = new ConcurrentHashMap<>();
    private final List<PluginCall> pendingTakeCalls = new ArrayList<>();

    private JSObject pendingShare = null;
    private boolean processing = false;

    @Override
    public void load() {
        cleanupOldShares();
        Intent intent = getActivity() == null ? null : getActivity().getIntent();
        if (isShareIntent(intent)) {
            processShareIntent(intent);
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (isShareIntent(intent)) {
            processShareIntent(intent);
        }
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
        super.handleOnDestroy();
    }

    private boolean isShareIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return false;
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private void processShareIntent(Intent intent) {
        String action = intent.getAction();
        String title = firstNonEmpty(charSequenceExtra(intent, Intent.EXTRA_TITLE), charSequenceExtra(intent, Intent.EXTRA_SUBJECT));
        String text = charSequenceExtra(intent, Intent.EXTRA_TEXT);
        String intentType = intent.getType();
        LinkedHashSet<Uri> uris = new LinkedHashSet<>();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) {
                for (Uri uri : streams) {
                    if (uri != null) uris.add(uri);
                }
            }
        }
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) uris.add(uri);
            }
        }

        // Avoid replaying the same share intent if Android recreates the task.
        intent.removeExtra(Intent.EXTRA_STREAM);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.removeExtra(Intent.EXTRA_SUBJECT);
        intent.removeExtra(Intent.EXTRA_TITLE);
        intent.setClipData(null);
        intent.setAction(Intent.ACTION_MAIN);

        synchronized (lock) {
            processing = true;
        }

        final String finalTitle = title;
        final String finalText = text;
        final String finalIntentType = intentType;
        io.execute(() -> copyIncomingShare(finalTitle, finalText, finalIntentType, new ArrayList<>(uris)));
    }

    private static String charSequenceExtra(Intent intent, String key) {
        CharSequence value = intent.getCharSequenceExtra(key);
        return value == null ? null : value.toString();
    }

    private static String firstNonEmpty(String first, String second) {
        if (first != null && !first.trim().isEmpty()) return first;
        return second;
    }

    private void copyIncomingShare(String title, String text, String intentType, List<Uri> uris) {
        String shareId = UUID.randomUUID().toString();
        File dir = new File(new File(getContext().getCacheDir(), "share-inbox"), shareId);
        dir.mkdirs();

        JSArray files = new JSArray();
        JSArray errors = new JSArray();
        int copied = 0;
        ContentResolver resolver = getContext().getContentResolver();

        for (int index = 0; index < uris.size(); index++) {
            Uri uri = uris.get(index);
            if (copied >= MAX_INCOMING_FILES) {
                JSObject error = new JSObject();
                error.put("name", displayName(resolver, uri, "file"));
                error.put("message", "Too many shared files");
                errors.put(error);
                continue;
            }
            String name = sanitizeName(displayName(resolver, uri, "shared-file-" + (index + 1)));
            String mimeType = resolver.getType(uri);
            if (mimeType == null || mimeType.trim().isEmpty()) {
                mimeType = intentType == null || intentType.trim().isEmpty()
                    ? "application/octet-stream"
                    : intentType;
            }
            File outFile = new File(dir, index + "-" + name);
            try {
                long size = copyUriToFile(resolver, uri, outFile);
                JSObject file = new JSObject();
                file.put("name", name);
                file.put("mimeType", mimeType);
                file.put("path", outFile.getAbsolutePath());
                file.put("size", size);
                files.put(file);
                copied += 1;
            } catch (Exception error) {
                outFile.delete();
                JSObject failure = new JSObject();
                failure.put("name", name);
                failure.put("message", error.getMessage() == null ? "Could not read shared file" : error.getMessage());
                errors.put(failure);
            }
        }

        JSObject payload = new JSObject();
        payload.put("id", shareId);
        payload.put("title", title == null ? "" : title);
        payload.put("text", text == null ? "" : text);
        payload.put("files", files);
        payload.put("errors", errors);

        mainHandler.post(() -> finishIncomingShare(payload));
    }

    private void finishIncomingShare(JSObject payload) {
        List<PluginCall> waiters;
        synchronized (lock) {
            processing = false;
            waiters = new ArrayList<>(pendingTakeCalls);
            pendingTakeCalls.clear();
            pendingShare = waiters.isEmpty() ? payload : null;
        }
        for (PluginCall call : waiters) {
            JSObject result = new JSObject();
            result.put("share", payload);
            call.resolve(result);
        }
        notifyListeners("shareReceived", payload, true);
    }

    private String displayName(ContentResolver resolver, Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, new String[]{ OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String value = cursor.getString(index);
                    if (value != null && !value.trim().isEmpty()) return value;
                }
            }
        } catch (Exception ignored) {}
        String last = uri.getLastPathSegment();
        return last == null || last.trim().isEmpty() ? fallback : last;
    }

    private long copyUriToFile(ContentResolver resolver, Uri uri, File target) throws IOException {
        InputStream input = null;
        OutputStream output = null;
        try {
            if ("file".equalsIgnoreCase(uri.getScheme())) {
                input = new FileInputStream(uri.getPath());
            } else {
                input = resolver.openInputStream(uri);
            }
            if (input == null) throw new IOException("Could not open shared file");
            output = new FileOutputStream(target);
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > MAX_INCOMING_FILE_BYTES) {
                    throw new IOException("Shared file is too large");
                }
                output.write(buffer, 0, read);
            }
            output.flush();
            return total;
        } finally {
            try { if (input != null) input.close(); } catch (Exception ignored) {}
            try { if (output != null) output.close(); } catch (Exception ignored) {}
        }
    }

    private static String sanitizeName(String raw) {
        String name = raw == null ? "shared-file" : raw.replace('\\', '_').replace('/', '_');
        name = name.replaceAll("[\\p{Cntrl}<>:\"|?*]", "_").trim();
        if (name.isEmpty()) name = "shared-file";
        if (name.length() > 120) name = name.substring(0, 120);
        return name;
    }

    @PluginMethod
    public void takePendingShare(PluginCall call) {
        boolean resolveNow = false;
        JSObject share = null;
        synchronized (lock) {
            if (pendingShare != null) {
                share = pendingShare;
                pendingShare = null;
                resolveNow = true;
            } else if (!processing) {
                resolveNow = true;
            } else {
                pendingTakeCalls.add(call);
            }
        }
        if (resolveNow) {
            if (share != null) {
                JSObject result = new JSObject();
                result.put("share", share);
                call.resolve(result);
            } else {
                JSObject result = new JSObject();
                result.put("share", null);
                call.resolve(result);
            }
        }
    }

    @PluginMethod
    public void acknowledgeShare(PluginCall call) {
        String id = call.getString("id");
        synchronized (lock) {
            if (pendingShare != null && (id == null || id.equals(pendingShare.optString("id")))) {
                pendingShare = null;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void discardShare(PluginCall call) {
        String id = call.getString("id");
        if (id != null && id.matches("[a-zA-Z0-9-]+")) {
            deleteRecursively(new File(new File(getContext().getCacheDir(), "share-inbox"), id));
        }
        call.resolve();
    }

    @PluginMethod
    public void beginShare(PluginCall call) {
        String id = UUID.randomUUID().toString();
        ShareSession session = new ShareSession();
        session.id = id;
        session.title = call.getString("title", "");
        session.text = call.getString("text", "");
        session.url = call.getString("url", "");
        session.dir = new File(new File(getContext().getCacheDir(), "share-out"), id);
        session.dir.mkdirs();
        sessions.put(id, session);
        JSObject result = new JSObject();
        result.put("shareId", id);
        call.resolve(result);
    }

    @PluginMethod
    public void beginShareFile(PluginCall call) {
        String shareId = call.getString("shareId");
        ShareSession session = shareId == null ? null : sessions.get(shareId);
        if (session == null) {
            call.reject("Unknown share session");
            return;
        }
        String name = sanitizeName(call.getString("name", "shared-file"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String fileId = UUID.randomUUID().toString();
        File file = new File(session.dir, session.files.size() + "-" + name);
        OutFile outFile = new OutFile();
        outFile.id = fileId;
        outFile.name = name;
        outFile.mimeType = mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType;
        outFile.file = file;
        session.files.add(outFile);
        session.filesById.put(fileId, outFile);
        JSObject result = new JSObject();
        result.put("fileId", fileId);
        call.resolve(result);
    }

    @PluginMethod
    public void appendShareFile(PluginCall call) {
        ShareSession session = sessionFor(call);
        if (session == null) {
            call.reject("Unknown share session");
            return;
        }
        OutFile outFile = session.filesById.get(call.getString("fileId"));
        if (outFile == null) {
            call.reject("Unknown share file");
            return;
        }
        String data = call.getString("data");
        if (data == null) {
            call.reject("Missing file data");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            try (FileOutputStream output = new FileOutputStream(outFile.file, true)) {
                output.write(bytes);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not stage shared file", error);
        }
    }

    @PluginMethod
    public void launchShare(PluginCall call) {
        ShareSession session = sessionFor(call);
        if (session == null) {
            call.reject("Unknown share session");
            return;
        }
        String displayText = combineText(session.text, session.url);
        if (session.files.isEmpty() && displayText.isEmpty()) {
            call.reject("Nothing to share");
            return;
        }
        try {
            Intent send;
            if (session.files.isEmpty()) {
                send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, displayText);
            } else if (session.files.size() == 1) {
                OutFile file = session.files.get(0);
                send = new Intent(Intent.ACTION_SEND);
                send.setType(file.mimeType);
                send.putExtra(Intent.EXTRA_STREAM, fileUri(file));
                send.setClipData(ClipData.newRawUri(file.name, fileUri(file)));
            } else {
                send = new Intent(Intent.ACTION_SEND_MULTIPLE);
                send.setType(commonMimeType(session.files));
                ArrayList<Uri> uris = new ArrayList<>();
                ClipData clip = ClipData.newRawUri(session.files.get(0).name, fileUri(session.files.get(0)));
                for (OutFile file : session.files) {
                    Uri uri = fileUri(file);
                    uris.add(uri);
                    if (clip.getItemAt(0).getUri() == null || !clip.getItemAt(0).getUri().equals(uri)) {
                        clip.addItem(new ClipData.Item(uri));
                    }
                }
                send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                send.setClipData(clip);
            }
            if (!displayText.isEmpty() && !session.files.isEmpty()) {
                send.putExtra(Intent.EXTRA_TEXT, displayText);
            }
            if (session.title != null && !session.title.trim().isEmpty()) {
                send.putExtra(Intent.EXTRA_SUBJECT, session.title);
            }
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, session.title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);
            sessions.remove(session.id);
            File dir = session.dir;
            mainHandler.postDelayed(() -> deleteRecursively(dir), OUTGOING_CLEANUP_DELAY_MS);
            JSObject result = new JSObject();
            result.put("launched", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not open share sheet", error);
        }
    }

    @PluginMethod
    public void cancelShare(PluginCall call) {
        ShareSession session = sessionFor(call);
        if (session != null) {
            sessions.remove(session.id);
            deleteRecursively(session.dir);
        }
        call.resolve();
    }

    private ShareSession sessionFor(PluginCall call) {
        String shareId = call.getString("shareId");
        return shareId == null ? null : sessions.get(shareId);
    }

    private Uri fileUri(OutFile file) {
        return FileProvider.getUriForFile(
            getContext(),
            getContext().getPackageName() + ".fileprovider",
            file.file
        );
    }

    private static String combineText(String text, String url) {
        String safeText = text == null ? "" : text.trim();
        String safeUrl = url == null ? "" : url.trim();
        if (safeText.isEmpty()) return safeUrl;
        if (safeUrl.isEmpty() || safeText.contains(safeUrl)) return safeText;
        return safeText + "\n" + safeUrl;
    }

    private static String commonMimeType(List<OutFile> files) {
        String common = files.get(0).mimeType;
        for (OutFile file : files) {
            if (!common.equals(file.mimeType)) return "*/*";
        }
        return common == null || common.isEmpty() ? "*/*" : common;
    }

    private void cleanupOldShares() {
        io.execute(() -> {
            File cache = getContext().getCacheDir();
            cleanDirectory(new File(cache, "share-inbox"));
            cleanDirectory(new File(cache, "share-out"));
        });
    }

    private void cleanDirectory(File root) {
        File[] children = root.listFiles();
        if (children == null) return;
        long cutoff = System.currentTimeMillis() - STALE_SHARE_MS;
        for (File child : children) {
            if (child.lastModified() < cutoff) deleteRecursively(child);
        }
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }
}
