package chat.atoll.callui;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Map;
import org.json.JSONObject;

@CapacitorPlugin(name = "CallUI")
public class CallUIPlugin extends Plugin {
    private static volatile boolean foreground = false;
    private static volatile CallUIPlugin instance;
    private static JSObject pendingAction;
    private static final java.util.List<JSObject> pendingDismissals = new java.util.ArrayList<>();

    public static boolean isAppForeground() {
        return foreground;
    }

    static void dispatchCallAction(Map<String, String> data) {
        try {
            JSONObject obj = new JSONObject();
            for (Map.Entry<String, String> entry : data.entrySet()) obj.put(entry.getKey(), entry.getValue());
            JSObject action = JSObject.fromJSONObject(obj);
            CallUIPlugin p = instance;
            if (p != null) {
                p.notifyListeners("callAction", action, true);
            } else {
                pendingAction = action;
            }
        } catch (Exception ignored) {}
    }

    /** Queues an answered/cancelled dismissal for delivery when the WebView resumes. */
    static void queueCallDismissal(Map<String, String> data) {
        try {
            JSONObject obj = new JSONObject();
            for (Map.Entry<String, String> entry : data.entrySet()) obj.put(entry.getKey(), entry.getValue());
            JSObject action = JSObject.fromJSONObject(obj);
            synchronized (pendingDismissals) {
                pendingDismissals.add(action);
                while (pendingDismissals.size() > 20) pendingDismissals.remove(0);
            }
        } catch (Exception ignored) {}
    }

    private void parseNotificationIntent(Intent intent) {
        if (intent == null) return;
        String roomId = intent.getStringExtra(CallNotificationManager.EXTRA_OPEN_ROOM);
        if (roomId == null || roomId.isEmpty()) return;
        intent.removeExtra(CallNotificationManager.EXTRA_OPEN_ROOM);
        try {
            JSObject event = new JSObject();
            event.put("type", "message");
            event.put("room_id", roomId);
            notifyListeners("notificationAction", event, true);
        } catch (Exception ignored) {}
    }

    private void parseIntentAction(Intent intent) {
        if (intent == null) return;
        parseNotificationIntent(intent);
        String action = intent.getStringExtra(CallNotificationManager.EXTRA_ACTION);
        if (action == null || action.isEmpty()) return;
        JSONObject call = CallNotificationManager.callFromIntent(intent);
        try {
            call.put("action", action);
            JSObject event = JSObject.fromJSONObject(call);
            if (action.equals("answer")) {
                pendingAction = event;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && getActivity() != null) {
                    KeyguardManager keyguard = (KeyguardManager) getActivity().getSystemService(Context.KEYGUARD_SERVICE);
                    if (keyguard != null && keyguard.isKeyguardLocked()) {
                        getActivity().runOnUiThread(() -> keyguard.requestDismissKeyguard(getActivity(), null));
                    }
                }
                notifyListeners("callAction", event, true);
            }
        } catch (Exception ignored) {}
        intent.removeExtra(CallNotificationManager.EXTRA_ACTION);
        getActivity().setIntent(intent);
    }

    @Override
    public void load() {
        instance = this;
        foreground = true;
        parseIntentAction(getActivity().getIntent());
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        foreground = true;
        parseIntentAction(getActivity().getIntent());
    }

    @Override
    protected void handleOnPause() {
        foreground = false;
        super.handleOnPause();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        parseIntentAction(intent);
    }

    @PluginMethod
    public void pushAvailable(PluginCall call) {
        boolean available = false;
        try {
            available = !com.google.firebase.FirebaseApp.getApps(getContext()).isEmpty();
        } catch (Exception ignored) {}
        JSObject result = new JSObject();
        result.put("available", available);
        call.resolve(result);
    }

    @PluginMethod
    public void configure(PluginCall call) {
        String serverUrl = call.getString("serverUrl", "");
        if (serverUrl != null && !serverUrl.isEmpty()) {
            CallNotificationManager.prefs(getContext()).edit().putString("server_url", serverUrl).apply();
        }
        call.resolve();
    }

    @PluginMethod
    public void getPreviewKey(PluginCall call) {
        JSObject result = new JSObject();
        result.put("publicKey", NotificationPreviewCrypto.getOrCreatePublicKey(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void getVoipToken(PluginCall call) {
        call.resolve(new JSObject());
    }

    @PluginMethod
    public void resetPreviewKey(PluginCall call) {
        NotificationPreviewCrypto.reset(getContext());
        call.resolve();
    }

    @PluginMethod
    public void setAlertPreferences(PluginCall call) {
        Boolean ringtone = call.getBoolean("ringtone", true);
        Boolean sound = call.getBoolean("sound", true);
        Boolean vibration = call.getBoolean("vibration", true);
        Boolean previews = call.getBoolean("previews", true);
        String language = call.getString("language", "en");
        String ringtoneSound = call.getString("ringtoneSound", null);
        android.content.SharedPreferences.Editor editor = CallNotificationManager.prefs(getContext()).edit()
                .putBoolean("pref_ringtone", ringtone == null || ringtone)
                .putBoolean("pref_sound", sound == null || sound)
                .putBoolean("pref_vibration", vibration == null || vibration)
                .putBoolean("pref_previews", previews == null || previews)
                .putString("pref_language", language == null ? "en" : language);
        if (ringtoneSound != null && !ringtoneSound.isEmpty()) {
            editor.putString("pref_ringtone_sound", ringtoneSound);
        }
        editor.apply();
        call.resolve();
    }

    @PluginMethod
    public void startIncomingRingtone(PluginCall call) {
        String sound = call.getString("sound", "default");
        Boolean preview = call.getBoolean("preview", false);
        boolean handled = CallNotificationManager.startIncomingRingtone(getContext(), sound, preview != null && preview);
        JSObject result = new JSObject();
        result.put("handled", handled);
        call.resolve(result);
    }

    @PluginMethod
    public void stopIncomingRingtone(PluginCall call) {
        CallNotificationManager.stopRingtone();
        call.resolve();
    }

    @PluginMethod
    public void startOutgoingRingtone(PluginCall call) {
        boolean handled = CallNotificationManager.startOutgoingRingtone(getContext());
        JSObject result = new JSObject();
        result.put("handled", handled);
        call.resolve(result);
    }

    @PluginMethod
    public void stopOutgoingRingtone(PluginCall call) {
        CallNotificationManager.stopOutgoingRingtone();
        call.resolve();
    }

    @PluginMethod
    public void showIncomingCall(PluginCall call) {
        try {
            String encrypted = call.getString("encryptedPayload", call.getString("encrypted_payload", ""));
            if (encrypted != null && !encrypted.isEmpty()) {
                JSONObject data = new JSONObject();
                data.put("type", "call");
                data.put("call_id", call.getString("callId", call.getString("call_id", "")));
                data.put("room_id", call.getString("roomId", call.getString("room_id", "")));
                data.put("mode", call.getString("mode", "voice"));
                data.put("subscription_id", call.getString("subscriptionId", call.getString("subscription_id", "")));
                data.put("encrypted_payload", encrypted);
                data.put("action_token", call.getString("actionToken", call.getString("action_token", "")));
                data.put("expires_at", call.getString("expiresAt", call.getString("expires_at", "")));
                CallNotificationManager.handlePush(getContext(), data);
                call.resolve();
                return;
            }
            JSONObject info = new JSONObject();
            info.put("call_id", call.getString("callId", call.getString("call_id", "")));
            info.put("room_id", call.getString("roomId", call.getString("room_id", "")));
            info.put("mode", call.getString("mode", "voice"));
            info.put("caller_name", call.getString("callerName", call.getString("caller_name", "Atoll Chat")));
            info.put("room_name", call.getString("roomName", call.getString("room_name", "")));
            info.put("action_token", call.getString("actionToken", call.getString("action_token", "")));
            info.put("expires_at", call.getString("expiresAt", call.getString("expires_at", "")));
            CallNotificationManager.show(getContext(), info);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to show incoming call", error);
        }
    }

    @PluginMethod
    public void dismissIncomingCall(PluginCall call) {
        String callId = call.getString("callId", call.getString("call_id", ""));
        CallNotificationManager.dismiss(getContext(), callId);
        call.resolve();
    }

    @PluginMethod
    public void consumePendingAction(PluginCall call) {
        JSObject action = pendingAction;
        pendingAction = null;
        call.resolve(action == null ? new JSObject() : action);
    }

    @PluginMethod
    public void consumePendingCallDismissals(PluginCall call) {
        JSArray actions = new JSArray();
        synchronized (pendingDismissals) {
            for (JSObject action : pendingDismissals) actions.put(action);
            pendingDismissals.clear();
        }
        JSObject result = new JSObject();
        result.put("actions", actions);
        call.resolve(result);
    }
}
