package chat.atoll.callui;

import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import org.json.JSONObject;

/**
 * Replaces Capacitor's FCM service so call and message pushes are handled
 * natively even when the WebView is backgrounded or killed.
 */
public class CallMessagingService extends MessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        Map<String, String> data = remoteMessage.getData();
        String type = data.get("type");
        if (type != null && (type.equals("call") || type.startsWith("call."))) {
            JSONObject payload = new JSONObject(data);
            if (type.equals("call") && CallUIPlugin.isAppForeground()) {
                CallUIPlugin.dispatchCallAction(remoteMessage.getData());
                return;
            }
            CallNotificationManager.handlePush(getApplicationContext(), payload);
            if (type.equals("call.answered") || type.equals("call.cancel")) {
                if (CallUIPlugin.isAppForeground()) {
                    CallUIPlugin.dispatchCallAction(remoteMessage.getData());
                } else {
                    CallUIPlugin.queueCallDismissal(remoteMessage.getData());
                }
            }
            return;
        }
        if ("message".equals(type)) {
            // Foreground delivery is handled by the in-app WebSocket banner.
            if (CallUIPlugin.isAppForeground()) return;
            JSONObject payload = new JSONObject(data);
            CallNotificationManager.handleMessagePush(getApplicationContext(), payload);
            return;
        }
        super.onMessageReceived(remoteMessage);
    }
}
