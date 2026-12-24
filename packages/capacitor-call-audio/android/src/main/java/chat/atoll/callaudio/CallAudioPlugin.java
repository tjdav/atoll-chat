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
 * bridge puts the device in communication mode and selects the speaker when
 * enabled, or a connected Bluetooth/wired headset (falling back to the
 * earpiece) when disabled. Normal audio mode is restored when the call ends.
 */
@CapacitorPlugin(name = "CallAudio")
public class CallAudioPlugin extends Plugin {

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    private static boolean isHeadsetType(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            || type == AudioDeviceInfo.TYPE_BLE_HEADSET
            || type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_USB_HEADSET;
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
                    AudioDeviceInfo selected = null;
                    for (AudioDeviceInfo device : manager.getAvailableCommunicationDevices()) {
                        int type = device.getType();
                        if (enabled) {
                            if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                                selected = device;
                                break;
                            }
                        } else if (isHeadsetType(type)) {
                            selected = device;
                            break;
                        } else if (selected == null && type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                            selected = device;
                        }
                    }
                    if (selected != null) manager.setCommunicationDevice(selected);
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
