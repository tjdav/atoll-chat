package chat.atoll.callui

import android.app.Activity
import android.content.Context
import org.unifiedpush.android.connector.INSTANCE_DEFAULT
import org.unifiedpush.android.connector.UnifiedPush
import java.util.function.Consumer

/** Kotlin facade around the UnifiedPush connector for the Java plugin. */
object UnifiedPushBridge {
    @JvmStatic
    fun distributors(context: Context): List<String> = UnifiedPush.getDistributors(context)

    @JvmStatic
    fun savedDistributor(context: Context): String? = UnifiedPush.getSavedDistributor(context)

    @JvmStatic
    fun register(activity: Activity, vapid: String?, callback: Consumer<Boolean>) {
        UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { success ->
            if (success) {
                UnifiedPush.register(
                    activity,
                    INSTANCE_DEFAULT,
                    "Atoll Chat notifications",
                    vapid?.trim()?.takeIf { it.isNotEmpty() },
                )
            }
            callback.accept(success)
        }
    }

    @JvmStatic
    fun pickDistributor(activity: Activity, callback: Consumer<Boolean>) {
        UnifiedPush.tryPickDistributor(activity) { success -> callback.accept(success) }
    }

    @JvmStatic
    fun unregister(context: Context) {
        UnifiedPush.unregister(context, INSTANCE_DEFAULT)
    }
}
