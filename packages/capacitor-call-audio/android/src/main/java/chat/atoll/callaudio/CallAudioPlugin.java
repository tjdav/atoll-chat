package chat.atoll.callaudio;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Native call audio routing backed by Android's AudioManager.
 *
 * WebView's HTMLMediaElement.setSinkId is unsupported on Android, so this
 * bridge puts the device in communication mode and selects the speaker or
 * earpiece for active calls, restoring normal mode when the call ends.
 */
@CapacitorPlugin(name = "CallAudio")
public class CallAudioPlugin extends Plugin {

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        Boolean requested = call.getBoolean("enabled", true);
        boolean enabled = requested == null || requested;
        try {
            AudioManager manager = audioManager();
            if (manager != null) {
                manager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    int targetType = enabled
                        ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                        : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
                    for (AudioDeviceInfo device : manager.getAvailableCommunicationDevices()) {
                        if (device.getType() == targetType) {
                            manager.setCommunicationDevice(device);
                            break;
                        }
                    }
                } else {
                    manager.setSpeakerphoneOn(enabled);
                }
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Failed to set call audio route", error);
        }
    }

    @PluginMethod
    public void reset(PluginCall call) {
        try {
            AudioManager manager = audioManager();
            if (manager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    manager.clearCommunicationDevice();
                } else {
                    manager.setSpeakerphoneOn(false);
                }
                manager.setMode(AudioManager.MODE_NORMAL);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Failed to reset call audio route", error);
        }
    }
}
