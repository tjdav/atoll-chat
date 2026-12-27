package chat.atoll.callui;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.core.app.NotificationCompat;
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
    private static final String CHANNEL_RING_VIBRATE = "calls_ring_vibrate_v1";
    private static final String CHANNEL_RING = "calls_ring_v1";
    private static final String CHANNEL_VIBRATE = "calls_vibrate_v1";
    private static final String CHANNEL_SILENT = "calls_silent_v1";
    private static final int NOTIFICATION_ID = 4201;
    private static MediaPlayer ringtone;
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

    private static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        long[] pattern = new long[] { 0, 800, 700 };

        NotificationChannel ringVibrate = new NotificationChannel(CHANNEL_RING_VIBRATE, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
        ringVibrate.setDescription("Incoming call ringtone and vibration");
        ringVibrate.setSound(sound, attrs);
        ringVibrate.enableVibration(true);
        ringVibrate.setVibrationPattern(pattern);
        ringVibrate.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ringVibrate.setBypassDnd(false);
        nm.createNotificationChannel(ringVibrate);

        NotificationChannel ring = new NotificationChannel(CHANNEL_RING, "Incoming calls (no vibration)", NotificationManager.IMPORTANCE_HIGH);
        ring.setDescription("Incoming call ringtone");
        ring.setSound(sound, attrs);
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

    public static synchronized void stopRingtone() {
        if (ringtone != null) {
            try { ringtone.stop(); } catch (Exception ignored) {}
            try { ringtone.release(); } catch (Exception ignored) {}
            ringtone = null;
        }
    }

    private static void startRingtone(Context context) {
        stopRingtone();
        SharedPreferences p = prefs(context);
        if (!p.getBoolean("pref_ringtone", true) || !p.getBoolean("pref_sound", true)) return;
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) return;
            MediaPlayer player = new MediaPlayer();
            player.setDataSource(context, uri);
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setLooping(true);
            player.prepare();
            player.start();
            ringtone = player;
        } catch (Exception ignored) {}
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
        JSONObject preview = CallPreviewCrypto.decrypt(context, encrypted, subscriptionId, callId, roomId, mode);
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
            if (caller.isEmpty()) caller = "Atoll Chat";
            if (room.isEmpty()) room = mode.equals("video") ? "Incoming video call" : "Incoming voice call";
            call.put("caller_name", caller);
            call.put("room_name", room);
        } catch (Exception ignored) {}
        show(context, call);
    }

    public static synchronized void show(Context context, JSONObject call) {
        ensureChannels(context);
        currentCall = call;
        String callId = call.optString("call_id", "");
        String caller = call.optString("caller_name", "Atoll Chat");
        String room = call.optString("room_name", "");
        String mode = call.optString("mode", "voice");
        String typeLabel = mode.equals("video") ? "Incoming video call" : "Incoming voice call";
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
