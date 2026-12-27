package chat.atoll.callui;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

public class CallActionReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        JSONObject call = CallNotificationManager.callFromIntent(intent);
        if (CallNotificationManager.ACTION_ANSWER.equals(action)) {
            CallNotificationManager.answerFromIntent(context, intent);
        } else if (CallNotificationManager.ACTION_DECLINE.equals(action)) {
            CallNotificationManager.declineInBackground(context, call);
        } else if (CallNotificationManager.ACTION_DISMISS.equals(action)) {
            CallNotificationManager.dismiss(context, call.optString("call_id", ""));
        }
    }
}
