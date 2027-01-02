package chat.atoll.callui

import android.content.Context
import android.util.Log
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.nio.charset.StandardCharsets

/** Receives encrypted UnifiedPush messages from the ntfy distributor. */
class UnifiedPushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val pubKey = endpoint.pubKeySet
        prefs(this).edit()
            .putString(KEY_ENDPOINT, endpoint.url)
            .putString(KEY_P256DH, pubKey?.pubKey)
            .putString(KEY_AUTH, pubKey?.auth)
            .putString(KEY_DISTRIBUTOR, UnifiedPushBridge.savedDistributor(this))
            .apply()
        CallUIPlugin.deliverUnifiedPushEndpoint(
            endpoint.url,
            pubKey?.pubKey.orEmpty(),
            pubKey?.auth.orEmpty(),
            UnifiedPushBridge.savedDistributor(this).orEmpty(),
        )
    }

    override fun onMessage(message: PushMessage, instance: String) {
        if (!message.decrypted) {
            Log.w(TAG, "UnifiedPush message was not decrypted")
            return
        }
        val text = String(message.content, StandardCharsets.UTF_8)
        val data = try {
            JSONObject(text)
        } catch (error: Exception) {
            Log.w(TAG, "UnifiedPush message was not valid JSON", error)
            return
        }
        val type = data.optString("type")
        if (type == "call" || type.startsWith("call.")) {
            if (type == "call" && CallUIPlugin.isAppForeground()) {
                CallUIPlugin.dispatchCallAction(data.toStringMap())
                return
            }
            CallNotificationManager.handlePush(applicationContext, data)
            if (type == "call.answered" || type == "call.cancel") {
                if (CallUIPlugin.isAppForeground()) {
                    CallUIPlugin.dispatchCallAction(data.toStringMap())
                } else {
                    CallUIPlugin.queueCallDismissal(data.toStringMap())
                }
            }
            return
        }
        if (type == "message") {
            if (CallUIPlugin.isAppForeground()) return
            CallNotificationManager.handleMessagePush(applicationContext, data)
        }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        CallUIPlugin.deliverUnifiedPushFailure(reason.name)
    }

    override fun onUnregistered(instance: String) {
        prefs(this).edit()
            .remove(KEY_ENDPOINT)
            .remove(KEY_P256DH)
            .remove(KEY_AUTH)
            .apply()
        CallUIPlugin.deliverUnifiedPushUnregistered()
    }

    override fun onTempUnavailable(instance: String) {
        CallUIPlugin.deliverUnifiedPushFailure("TEMP_UNAVAILABLE")
    }

    private fun prefs(context: Context) = context.getSharedPreferences(CallNotificationManager.PREFS, Context.MODE_PRIVATE)

    companion object {
        private const val TAG = "AtollUnifiedPush"
        const val KEY_ENDPOINT = "unifiedpush_endpoint"
        const val KEY_P256DH = "unifiedpush_p256dh"
        const val KEY_AUTH = "unifiedpush_auth"
        const val KEY_DISTRIBUTOR = "unifiedpush_distributor"
    }
}

private fun JSONObject.toStringMap(): Map<String, String> {
    val map = mutableMapOf<String, String>()
    val iterator = keys()
    while (iterator.hasNext()) {
        val key = iterator.next()
        map[key] = optString(key)
    }
    return map
}
