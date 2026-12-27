package chat.atoll.callui;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;

/** Native full-screen incoming-call screen shown by the Android full-screen intent. */
public class CallIncomingActivity extends Activity {
    private JSONObject call;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        CallNotificationManager.setCurrentActivity(this);
        call = CallNotificationManager.callFromIntent(getIntent());
        render();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        call = CallNotificationManager.callFromIntent(intent);
        render();
    }

    @Override
    protected void onDestroy() {
        CallNotificationManager.clearCurrentActivity(this);
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void render() {
        String caller = call.optString("caller_name", "Atoll Chat");
        String room = call.optString("room_name", "");
        String mode = call.optString("mode", "voice");
        String type = mode.equals("video") ? "Incoming video call" : "Incoming voice call";

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(dp(24), dp(48), dp(24), dp(40));
        root.setBackgroundColor(Color.rgb(17, 17, 17));

        TextView avatar = new TextView(this);
        avatar.setGravity(Gravity.CENTER);
        avatar.setTextColor(Color.WHITE);
        avatar.setTextSize(32);
        avatar.setTypeface(Typeface.DEFAULT_BOLD);
        avatar.setText(initials(caller));
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.rgb(41, 115, 112));
        avatar.setBackground(circle);
        LinearLayout.LayoutParams avatarParams = new LinearLayout.LayoutParams(dp(112), dp(112));
        avatarParams.bottomMargin = dp(24);
        root.addView(avatar, avatarParams);

        TextView callerView = new TextView(this);
        callerView.setText(caller);
        callerView.setTextColor(Color.WHITE);
        callerView.setTextSize(26);
        callerView.setTypeface(Typeface.DEFAULT_BOLD);
        callerView.setGravity(Gravity.CENTER);
        root.addView(callerView);

        TextView roomView = new TextView(this);
        roomView.setText(room.isEmpty() ? "Atoll Chat" : room);
        roomView.setTextColor(Color.rgb(190, 190, 190));
        roomView.setTextSize(16);
        roomView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams roomParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        roomParams.topMargin = dp(8);
        root.addView(roomView, roomParams);

        TextView typeView = new TextView(this);
        typeView.setText(type);
        typeView.setTextColor(Color.rgb(190, 190, 190));
        typeView.setTextSize(14);
        typeView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams typeParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        typeParams.topMargin = dp(4);
        root.addView(typeView, typeParams);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams actionsParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        actionsParams.topMargin = dp(48);

        Button decline = new Button(this);
        decline.setText("Decline");
        decline.setAllCaps(false);
        decline.setTextColor(Color.WHITE);
        decline.setTextSize(16);
        decline.setBackground(rounded(Color.rgb(229, 80, 80), 40));
        decline.setOnClickListener((View v) -> {
            CallNotificationManager.declineInBackground(this, call);
            finish();
        });
        LinearLayout.LayoutParams declineParams = new LinearLayout.LayoutParams(0, dp(56), 1f);
        declineParams.rightMargin = dp(12);
        actions.addView(decline, declineParams);

        Button answer = new Button(this);
        answer.setText("Answer");
        answer.setAllCaps(false);
        answer.setTextColor(Color.WHITE);
        answer.setTextSize(16);
        answer.setBackground(rounded(Color.rgb(41, 115, 112), 40));
        answer.setOnClickListener((View v) -> answer());
        LinearLayout.LayoutParams answerParams = new LinearLayout.LayoutParams(0, dp(56), 1f);
        answerParams.leftMargin = dp(12);
        actions.addView(answer, answerParams);

        root.addView(actions, actionsParams);
        setContentView(root);
    }

    private GradientDrawable rounded(int color, int radiusDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radiusDp));
        return drawable;
    }

    private String initials(String name) {
        String clean = name == null ? "" : name.trim();
        if (clean.isEmpty()) return "AT";
        String[] parts = clean.split("\\s+");
        if (parts.length >= 2) {
            return ("" + parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
        }
        return clean.substring(0, Math.min(2, clean.length())).toUpperCase();
    }

    private void answer() {
        CallNotificationManager.dismiss(this, call.optString("call_id", ""));
        Intent launch = new Intent();
        launch.setClassName(getPackageName(), "chat.atoll.app.MainActivity");
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launch.putExtra(CallNotificationManager.EXTRA_ACTION, "answer");
        CallNotificationManager.putCallExtras(launch, call);
        startActivity(launch);
        finish();
    }
}
