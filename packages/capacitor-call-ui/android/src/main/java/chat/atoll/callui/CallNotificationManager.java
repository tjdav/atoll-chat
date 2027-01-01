package chat.atoll.callui;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Android native incoming-call notification, ringing, and action plumbing. */
public final class CallNotificationManager {
    public static final String PREFS = "atoll_call_ui";
    public static final String ACTION_ANSWER = "chat.atoll.callui.ANSWER";
    public static final String ACTION_DECLINE = "chat.atoll.callui.DECLINE";
    public static final String ACTION_DISMISS = "chat.atoll.callui.DISMISS";
    public static final String EXTRA_ACTION = "atoll_call_action";
    public static final String EXTRA_OPEN_ROOM = "atoll_open_room_id";
    private static final String TAG = "AtollNotifications";
    private static final String CHANNEL_MESSAGES = "messages_v2";
    private static final String CHANNEL_MESSAGES_SOUND = "messages_sound_v2";
    private static final String CHANNEL_MESSAGES_VIBRATE = "messages_vibrate_v2";
    private static final String CHANNEL_MESSAGES_SILENT = "messages_silent_v2";
    private static final String CHANNEL_RING_VIBRATE = "calls_ring_vibrate_v2";
    private static final String CHANNEL_RING = "calls_ring_v2";
    private static final String CHANNEL_VIBRATE = "calls_vibrate_v2";
    private static final String CHANNEL_SILENT = "calls_silent_v2";
    private static final String RAW_NOTIFICATION_MESSAGE = "atoll_notification_message";
    private static final String RAW_RINGTONE_DEFAULT = "atoll_ringtone_default";
    private static final int MESSAGE_NOTIFICATION_ID = 5200;
    private static final int NOTIFICATION_ID = 4201;
    private static final long[] CALL_VIBRATION_PATTERN = new long[] { 0, 800, 700 };
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static MediaPlayer ringtone;
    private static MediaPlayer outgoingRingtone;
    private static Vibrator callVibrator;
    private static Runnable previewTimeout;
    private static Runnable incomingRingtoneTimeout;
    private static JSONObject currentCall;
    private static WeakReference<CallIncomingActivity> currentActivity = new WeakReference<>(null);

    private CallNotificationManager() {}

    static synchronized void setCurrentActivity(CallIncomingActivity activity) {
        currentActivity = new WeakReference<>(activity);
    }

    static synchronized void clearCurrentActivity(CallIncomingActivity activity) {
        if (currentActivity.get() == activity) currentActivity = new WeakReference<>(null);
    }

    public static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String translate(Context context, String key) {
        String language = prefs(context).getString("pref_language", "");
        if (language == null || language.isEmpty()) language = Locale.getDefault().getLanguage();
        boolean fr = language != null && language.toLowerCase(Locale.ROOT).startsWith("fr");
        switch (key) {
            case "app_name": return "Atoll Chat";
            case "new_message": return fr ? "Nouveau message" : "New message";
            case "sent_photo": return fr ? "Photo envoyée" : "Sent a photo";
            case "sent_video": return fr ? "Vidéo envoyée" : "Sent a video";
            case "sent_voice": return fr ? "Message vocal envoyé" : "Sent a voice message";
            case "sent_attachment": return fr ? "Pièce jointe envoyée" : "Sent an attachment";
            case "incoming_voice": return fr ? "Appel vocal entrant" : "Incoming voice call";
            case "incoming_video": return fr ? "Appel vidéo entrant" : "Incoming video call";
            case "channel_messages": return fr ? "Messages" : "Messages";
            case "channel_messages_desc": return fr ? "Notifications de messages" : "Message notifications";
            case "channel_messages_sound": return fr ? "Messages (sans vibration)" : "Messages (no vibration)";
            case "channel_messages_vibrate": return fr ? "Messages (vibration uniquement)" : "Messages (vibrate only)";
            case "channel_messages_silent": return fr ? "Messages (silencieux)" : "Messages (silent)";
            default: return key;
        }
    }

    private static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        long[] pattern = new long[] { 0, 800, 700 };

        // The incoming-call MediaPlayer owns the custom ringtone loop; channels
        // stay silent so the device default ringtone never plays over it.
        NotificationChannel ringVibrate = new NotificationChannel(CHANNEL_RING_VIBRATE, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
        ringVibrate.setDescription("Incoming call ringtone and vibration");
        ringVibrate.setSound(null, null);
        ringVibrate.enableVibration(true);
        ringVibrate.setVibrationPattern(pattern);
        ringVibrate.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ringVibrate.setBypassDnd(false);
        nm.createNotificationChannel(ringVibrate);

        NotificationChannel ring = new NotificationChannel(CHANNEL_RING, "Incoming calls (no vibration)", NotificationManager.IMPORTANCE_HIGH);
        ring.setDescription("Incoming call ringtone");
        ring.setSound(null, null);
        ring.enableVibration(false);
        ring.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ring);

        NotificationChannel vibrate = new NotificationChannel(CHANNEL_VIBRATE, "Incoming calls (vibrate only)", NotificationManager.IMPORTANCE_HIGH);
        vibrate.setDescription("Incoming call vibration");
        vibrate.setSound(null, null);
        vibrate.enableVibration(true);
        vibrate.setVibrationPattern(pattern);
        vibrate.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(vibrate);

        NotificationChannel silent = new NotificationChannel(CHANNEL_SILENT, "Incoming calls (silent)", NotificationManager.IMPORTANCE_HIGH);
        silent.setDescription("Silent incoming call alerts");
        silent.setSound(null, null);
        silent.enableVibration(false);
        silent.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(silent);

        Uri notificationSound = rawUri(context, RAW_NOTIFICATION_MESSAGE);
        if (notificationSound == null) {
            notificationSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        }
        AudioAttributes notificationAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        NotificationChannel messages = new NotificationChannel(
                CHANNEL_MESSAGES,
                translate(context, "channel_messages"),
                NotificationManager.IMPORTANCE_DEFAULT);
        messages.setDescription(translate(context, "channel_messages_desc"));
        messages.setSound(notificationSound, notificationAttrs);
        messages.enableVibration(true);
        messages.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(messages);

        NotificationChannel messagesSound = new NotificationChannel(
                CHANNEL_MESSAGES_SOUND,
                translate(context, "channel_messages_sound"),
                NotificationManager.IMPORTANCE_DEFAULT);
        messagesSound.setSound(notificationSound, notificationAttrs);
        messagesSound.enableVibration(false);
        messagesSound.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(messagesSound);

        NotificationChannel messagesVibrate = new NotificationChannel(
                CHANNEL_MESSAGES_VIBRATE,
                translate(context, "channel_messages_vibrate"),
                NotificationManager.IMPORTANCE_DEFAULT);
        messagesVibrate.setSound(null, null);
        messagesVibrate.enableVibration(true);
        messagesVibrate.setVibrationPattern(new long[] { 0, 250 });
        messagesVibrate.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(messagesVibrate);

        NotificationChannel messagesSilent = new NotificationChannel(
                CHANNEL_MESSAGES_SILENT,
                translate(context, "channel_messages_silent"),
                NotificationManager.IMPORTANCE_DEFAULT);
        messagesSilent.setSound(null, null);
        messagesSilent.enableVibration(false);
        messagesSilent.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(messagesSilent);
    }

    private static String messageChannelFor(Context context) {
        SharedPreferences p = prefs(context);
        boolean sound = p.getBoolean("pref_sound", true);
        boolean vibrate = p.getBoolean("pref_vibration", true);
        if (sound && vibrate) return CHANNEL_MESSAGES;
        if (sound) return CHANNEL_MESSAGES_SOUND;
        if (vibrate) return CHANNEL_MESSAGES_VIBRATE;
        return CHANNEL_MESSAGES_SILENT;
    }

    private static String channelFor(Context context) {
        SharedPreferences p = prefs(context);
        boolean ring = p.getBoolean("pref_ringtone", true);
        boolean sound = p.getBoolean("pref_sound", true);
        boolean vibrate = p.getBoolean("pref_vibration", true);
        if (ring && sound) return vibrate ? CHANNEL_RING_VIBRATE : CHANNEL_RING;
        if (vibrate) return CHANNEL_VIBRATE;
        return CHANNEL_SILENT;
    }

    private static void releaseRingtonePlayer(MediaPlayer player) {
        if (player == null) return;
        try { player.stop(); } catch (Exception ignored) {}
        try { player.release(); } catch (Exception ignored) {}
    }

    private static Vibrator defaultVibrator(Context context) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager manager = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                return manager != null ? manager.getDefaultVibrator() : null;
            }
            return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static void stopCallVibration() {
        if (callVibrator != null) {
            try { callVibrator.cancel(); } catch (Exception ignored) {}
            callVibrator = null;
        }
    }

    private static void startCallVibration(Context context) {
        stopCallVibration();
        try {
            Vibrator vibrator = defaultVibrator(context);
            if (vibrator == null || !vibrator.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                vibrator.vibrate(VibrationEffect.createWaveform(CALL_VIBRATION_PATTERN, 0), attrs);
            } else {
                vibrator.vibrate(CALL_VIBRATION_PATTERN, 0);
            }
            callVibrator = vibrator;
        } catch (Exception ignored) {}
    }

    public static synchronized void stopRingtone() {
        if (previewTimeout != null) {
            MAIN_HANDLER.removeCallbacks(previewTimeout);
            previewTimeout = null;
        }
        if (incomingRingtoneTimeout != null) {
            MAIN_HANDLER.removeCallbacks(incomingRingtoneTimeout);
            incomingRingtoneTimeout = null;
        }
        if (ringtone != null) {
            MediaPlayer player = ringtone;
            ringtone = null;
            releaseRingtonePlayer(player);
        }
        stopCallVibration();
    }

    /**
     * Plays/stops the outgoing dial tone while waiting for the callee to
     * answer. Uses voice-communication attributes so it follows the active
     * call route and isn't muted by the system's call-mode media muting.
     */
    public static synchronized boolean startOutgoingRingtone(Context context) {
        stopOutgoingRingtone();
        SharedPreferences p = prefs(context);
        if (!p.getBoolean("pref_ringtone", true) || !p.getBoolean("pref_sound", true)) return true;
        MediaPlayer created = null;
        try {
            int rawId = rawResourceFor(context, "ringback");
            if (rawId == 0) throw new Exception("missing ringback resource");
            created = new MediaPlayer();
            final MediaPlayer player = created;
            AssetFileDescriptor afd = context.getResources().openRawResourceFd(rawId);
            try {
                player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            } finally {
                try { afd.close(); } catch (Exception ignored) {}
            }
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            player.setLooping(true);
            player.prepare();
            player.start();
            outgoingRingtone = player;
            return true;
        } catch (Exception ignored) {
            if (created != null) releaseRingtonePlayer(created);
            stopOutgoingRingtone();
            return false;
        }
    }

    public static synchronized void stopOutgoingRingtone() {
        if (outgoingRingtone != null) {
            MediaPlayer player = outgoingRingtone;
            outgoingRingtone = null;
            releaseRingtonePlayer(player);
        }
    }

    private static String normalizeRingtoneSound(String sound) {
        return "system".equals(sound) ? "system" : "default";
    }

    private static boolean hasRawResource(Context context, String name) {
        return context.getResources().getIdentifier(name, "raw", context.getPackageName()) != 0;
    }

    private static Uri rawUri(Context context, String name) {
        if (!hasRawResource(context, name)) return null;
        return Uri.parse("android.resource://" + context.getPackageName() + "/raw/" + name);
    }

    private static int rawResourceFor(Context context, String sound) {
        if ("system".equals(sound)) return 0;
        String id = sound == null ? "default" : sound.replaceAll("[^a-z0-9]+", "_");
        String name = id.isEmpty() ? RAW_RINGTONE_DEFAULT : "atoll_ringtone_" + id;
        int resourceId = context.getResources().getIdentifier(name, "raw", context.getPackageName());
        if (resourceId == 0) {
            resourceId = context.getResources().getIdentifier(RAW_RINGTONE_DEFAULT, "raw", context.getPackageName());
        }
        return resourceId;
    }

    /**
     * Plays/stops the foreground incoming-call alert (and one-shot previews).
     * Preview ignores the app's ringtone on/off switch and never vibrates.
     */
    public static synchronized boolean startIncomingRingtone(Context context, String requestedSound, boolean preview) {
        stopRingtone();
        SharedPreferences p = prefs(context);
        boolean playSound = preview || (p.getBoolean("pref_ringtone", true) && p.getBoolean("pref_sound", true));
        boolean vibrate = !preview && p.getBoolean("pref_vibration", true);
        String sound = normalizeRingtoneSound(requestedSound);
        if (vibrate) startCallVibration(context);
        if (!playSound) return true;
        MediaPlayer created = null;
        try {
            boolean fromRaw = !"system".equals(sound);
            int rawId = 0;
            Uri uri = null;
            if (fromRaw) {
                rawId = rawResourceFor(context, sound);
                if (rawId == 0) throw new Exception("missing ringtone resource");
            } else {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                if (uri == null) throw new Exception("no system ringtone");
            }
            created = new MediaPlayer();
            final MediaPlayer player = created;
            if (fromRaw) {
                AssetFileDescriptor afd = context.getResources().openRawResourceFd(rawId);
                try {
                    player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                } finally {
                    try { afd.close(); } catch (Exception ignored) {}
                }
            } else {
                player.setDataSource(context, uri);
            }
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setLooping(!preview);
            player.prepare();
            if (preview) {
                player.setOnCompletionListener(mp -> {
                    synchronized (CallNotificationManager.class) {
                        if (ringtone == mp) {
                            ringtone = null;
                            releaseRingtonePlayer(mp);
                        }
                    }
                });
                final MediaPlayer timeoutPlayer = player;
                previewTimeout = () -> {
                    synchronized (CallNotificationManager.class) {
                        if (ringtone == timeoutPlayer) stopRingtone();
                    }
                };
                MAIN_HANDLER.postDelayed(previewTimeout, 8000);
            }
            player.start();
            ringtone = player;
            return true;
        } catch (Exception ignored) {
            if (created != null) releaseRingtonePlayer(created);
            stopRingtone();
            return false;
        }
    }

    private static void startRingtone(Context context) {
        stopRingtone();
        SharedPreferences p = prefs(context);
        if (!p.getBoolean("pref_ringtone", true) || !p.getBoolean("pref_sound", true)) return;
        MediaPlayer created = null;
        try {
            String sound = normalizeRingtoneSound(p.getString("pref_ringtone_sound", "default"));
            boolean fromRaw = !"system".equals(sound);
            int rawId = 0;
            Uri uri = null;
            if (fromRaw) {
                rawId = rawResourceFor(context, sound);
                if (rawId == 0) throw new Exception("missing ringtone resource");
            } else {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                if (uri == null) return;
            }
            created = new MediaPlayer();
            final MediaPlayer player = created;
            if (fromRaw) {
                AssetFileDescriptor afd = context.getResources().openRawResourceFd(rawId);
                try {
                    player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                } finally {
                    try { afd.close(); } catch (Exception ignored) {}
                }
            } else {
                player.setDataSource(context, uri);
            }
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setLooping(true);
            player.prepare();
            player.start();
            ringtone = player;
        } catch (Exception ignored) {
            if (created != null) releaseRingtonePlayer(created);
            stopRingtone();
        }
    }

    private static PendingIntent actionIntent(Context context, String action, JSONObject call, int requestCode) {
        Intent intent = new Intent(context, CallActionReceiver.class);
        intent.setAction(action);
        putCallExtras(intent, call);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, requestCode, intent, flags);
    }

    static void putCallExtras(Intent intent, JSONObject call) {
        if (call == null) return;
        Bundle extras = new Bundle();
        extras.putString("call_id", call.optString("call_id", ""));
        extras.putString("room_id", call.optString("room_id", ""));
        extras.putString("mode", call.optString("mode", "voice"));
        extras.putString("caller_name", call.optString("caller_name", ""));
        extras.putString("room_name", call.optString("room_name", ""));
        extras.putString("action_token", call.optString("action_token", ""));
        extras.putString("expires_at", call.optString("expires_at", ""));
        intent.putExtras(extras);
    }

    static JSONObject callFromIntent(Intent intent) {
        JSONObject call = new JSONObject();
        try {
            Bundle extras = intent != null ? intent.getExtras() : null;
            if (extras == null) return call;
            for (String key : new String[] {"call_id", "room_id", "mode", "caller_name", "room_name", "action_token", "expires_at"}) {
                String value = extras.getString(key);
                if (value != null) call.put(key, value);
            }
        } catch (Exception ignored) {}
        return call;
    }

    /** Handles a leading-edge foreground call push. */
    public static void handlePush(Context context, JSONObject data) {
        String type = data.optString("type", "");
        String callId = data.optString("call_id", "");
        if (type.equals("call.cancel") || type.equals("call.answered")) {
            dismiss(context, callId);
            return;
        }
        if (!type.equals("call")) return;
        String roomId = data.optString("room_id", "");
        String mode = data.optString("mode", "voice");
        String subscriptionId = data.optString("subscription_id", "");
        String encrypted = data.optString("encrypted_payload", "");
        boolean previewsEnabled = prefs(context).getBoolean("pref_previews", true);
        JSONObject preview = null;
        if (previewsEnabled) {
            if (encrypted.isEmpty() || subscriptionId.isEmpty() || callId.isEmpty()) {
                Log.w(TAG, "call preview unavailable: missing payload fields");
            } else {
                preview = NotificationPreviewCrypto.decrypt(
                        context, encrypted, "call", subscriptionId, callId, roomId, mode);
                if (preview == null) {
                    Log.w(TAG, "call preview unavailable: undecryptable payload");
                }
            }
        }
        JSONObject call = new JSONObject();
        try {
            call.put("call_id", callId);
            call.put("room_id", roomId);
            call.put("mode", mode);
            call.put("subscription_id", subscriptionId);
            call.put("action_token", data.optString("action_token", ""));
            call.put("expires_at", data.optString("expires_at", ""));
            String caller = preview != null ? preview.optString("callerName", "") : "";
            String room = preview != null ? preview.optString("roomName", "") : "";
            if (caller.isEmpty()) caller = translate(context, "app_name");
            if (room.isEmpty()) room = translate(context, mode.equals("video") ? "incoming_video" : "incoming_voice");
            call.put("caller_name", caller);
            call.put("room_name", room);
        } catch (Exception ignored) {}
        show(context, call);
    }

    public static synchronized void show(Context context, JSONObject call) {
        ensureChannels(context);
        currentCall = call;
        String callId = call.optString("call_id", "");
        String caller = call.optString("caller_name", translate(context, "app_name"));
        String room = call.optString("room_name", "");
        String mode = call.optString("mode", "voice");
        String typeLabel = translate(context, mode.equals("video") ? "incoming_video" : "incoming_voice");
        String text = room.isEmpty() || room.equals(typeLabel) ? typeLabel : room + " · " + typeLabel;

        Intent incomingIntent = new Intent(context, CallIncomingActivity.class);
        incomingIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        putCallExtras(incomingIntent, call);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent fullScreen = PendingIntent.getActivity(context, callId.hashCode(), incomingIntent, piFlags);

        PendingIntent answer = actionIntent(context, ACTION_ANSWER, call, 11);
        PendingIntent decline = actionIntent(context, ACTION_DECLINE, call, 12);
        PendingIntent dismiss = actionIntent(context, ACTION_DISMISS, call, 13);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelFor(context))
                .setSmallIcon(android.R.drawable.ic_menu_call)
                .setContentTitle(caller)
                .setContentText(text)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setOnlyAlertOnce(false)
                .setFullScreenIntent(fullScreen, true)
                .setContentIntent(fullScreen)
                .setDeleteIntent(dismiss)
                .setTimeoutAfter(30_000)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", decline)
                .addAction(android.R.drawable.sym_action_call, "Answer", answer)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text));

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFICATION_ID, builder.build());
        startRingtone(context);
        if (incomingRingtoneTimeout != null) {
            MAIN_HANDLER.removeCallbacks(incomingRingtoneTimeout);
            incomingRingtoneTimeout = null;
        }
        final String shownCallId = callId;
        incomingRingtoneTimeout = () -> {
            synchronized (CallNotificationManager.class) {
                JSONObject activeCall = currentCall;
                if (activeCall != null && shownCallId.equals(activeCall.optString("call_id", ""))) {
                    dismiss(context.getApplicationContext(), shownCallId);
                }
            }
        };
        MAIN_HANDLER.postDelayed(incomingRingtoneTimeout, 30_000);
    }

    public static synchronized void dismiss(Context context, String callId) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID);
        stopRingtone();
        if (callId != null && !callId.isEmpty() && currentCall != null && !callId.equals(currentCall.optString("call_id", ""))) {
            return;
        }
        CallIncomingActivity activity = currentActivity.get();
        if (activity != null) activity.finish();
        currentCall = null;
    }

    private static boolean previewIsFresh(JSONObject preview) {
        if (preview == null) return false;
        String expiresAt = preview.optString("expiresAt", "");
        if (expiresAt.isEmpty()) return false;
        for (String pattern : new String[] {
                "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
                "yyyy-MM-dd'T'HH:mm:ss'Z'"
        }) {
            try {
                SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.ROOT);
                format.setTimeZone(TimeZone.getTimeZone("UTC"));
                format.setLenient(false);
                Date expires = format.parse(expiresAt);
                return expires != null && expires.getTime() > System.currentTimeMillis();
            } catch (Exception ignored) {}
        }
        return false;
    }

    private static String messageSnippet(Context context, JSONObject preview) {
        String kind = preview.optString("previewKind", "generic");
        switch (kind) {
            case "text": {
                String text = preview.optString("text", "").trim();
                return text.isEmpty() ? translate(context, "new_message") : text;
            }
            case "photo": return translate(context, "sent_photo");
            case "video": return translate(context, "sent_video");
            case "voice": return translate(context, "sent_voice");
            case "attachment": return translate(context, "sent_attachment");
            default: return translate(context, "new_message");
        }
    }

    /** Shows or replaces the active message notification for a room. */
    public static void handleMessagePush(Context context, JSONObject data) {
        ensureChannels(context);
        String roomId = data.optString("room_id", "");
        String subscriptionId = data.optString("subscription_id", "");
        String previewId = data.optString("preview_id", "");
        String encrypted = data.optString("encrypted_payload", "");
        JSONObject preview = null;
        boolean previewsEnabled = prefs(context).getBoolean("pref_previews", true);
        if (previewsEnabled) {
            if (encrypted.isEmpty() || subscriptionId.isEmpty() || previewId.isEmpty()) {
                Log.w(TAG, "message preview unavailable: missing payload fields");
            } else {
                preview = NotificationPreviewCrypto.decrypt(
                        context, encrypted, "message", subscriptionId, previewId, roomId, "");
                if (preview != null && !previewIsFresh(preview)) {
                    Log.w(TAG, "message preview unavailable: stale preview");
                    preview = null;
                }
            }
        }

        String genericTitle = translate(context, "app_name");
        String genericBody = translate(context, "new_message");
        String title = genericTitle;
        String body = genericBody;
        if (preview != null) {
            String sender = preview.optString("senderName", "").trim();
            String room = preview.optString("roomName", "").trim();
            boolean direct = preview.optBoolean("direct", false);
            if (!sender.isEmpty()) {
                title = sender;
                String snippet = messageSnippet(context, preview);
                body = !room.isEmpty() && !direct ? room + ": " + snippet : snippet;
            } else if (!room.isEmpty()) {
                title = room;
                body = genericBody;
            }
        }

        Intent launch = new Intent();
        launch.setClassName(context.getPackageName(), "chat.atoll.app.MainActivity");
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launch.putExtra(EXTRA_OPEN_ROOM, roomId);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(
                context, ("room:" + roomId).hashCode(), launch, piFlags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
                context, messageChannelFor(context))
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setAutoCancel(true)
                .setContentIntent(contentIntent);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            SharedPreferences p = prefs(context);
            if (p.getBoolean("pref_sound", true)) {
                Uri notificationSound = rawUri(context, RAW_NOTIFICATION_MESSAGE);
                builder.setSound(notificationSound != null
                        ? notificationSound
                        : RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION));
            }
            if (p.getBoolean("pref_vibration", true)) builder.setVibrate(new long[] { 0, 250 });
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            String tag = "message:" + (roomId.isEmpty() ? data.optString("notification_id", "unknown") : roomId);
            nm.notify(tag, MESSAGE_NOTIFICATION_ID, builder.build());
        }
    }

    public static void declineInBackground(Context context, JSONObject call) {
        dismiss(context, call.optString("call_id", ""));
        String token = call.optString("action_token", "");
        String serverUrl = prefs(context).getString("server_url", "");
        if (token.isEmpty() || serverUrl.isEmpty()) return;
        final String url = serverUrl.replaceAll("/+$", "") + "/api/v1/calls/decline";
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setDoOutput(true);
                connection.setRequestProperty("content-type", "application/json");
                String body = new JSONObject().put("token", token).toString();
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
                connection.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    public static void answerFromIntent(Context context, Intent intent) {
        JSONObject call = callFromIntent(intent);
        dismiss(context, call.optString("call_id", ""));
        Intent launch = new Intent();
        launch.setClassName(context.getPackageName(), "chat.atoll.app.MainActivity");
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launch.putExtra(EXTRA_ACTION, "answer");
        putCallExtras(launch, call);
        context.startActivity(launch);
    }
}
