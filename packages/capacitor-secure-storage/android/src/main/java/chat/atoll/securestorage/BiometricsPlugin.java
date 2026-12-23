package chat.atoll.securestorage;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Biometrics")
public class BiometricsPlugin extends Plugin {

    private SecureStorageVault vault() {
        return SecureStorageVault.get(getContext());
    }

    private void resolveBool(PluginCall call, boolean value) {
        JSObject result = new JSObject();
        result.put("value", value);
        call.resolve(result);
    }

    @PluginMethod
    public void available(PluginCall call) {
        resolveBool(call, SecureStorageVault.isBiometricAvailable(getContext()));
    }

    @PluginMethod
    public void enrolled(PluginCall call) {
        resolveBool(call, vault().isBiometricEnrolled());
    }

    @PluginMethod
    public void enrol(PluginCall call) {
        vault().enableBiometrics(getActivity(), new SecureStorageVault.BoolCallback() {
            @Override
            public void onResult(boolean value) {
                resolveBool(call, value);
            }
        });
    }

    @PluginMethod
    public void verify(PluginCall call) {
        vault().verifyBiometric(getActivity(), new SecureStorageVault.BoolCallback() {
            @Override
            public void onResult(boolean value) {
                resolveBool(call, value);
            }
        });
    }

    @PluginMethod
    public void wipePIN(PluginCall call) {
        vault().disableBiometrics(getActivity(), new SecureStorageVault.BoolCallback() {
            @Override
            public void onResult(boolean value) {
                resolveBool(call, value);
            }
        });
    }
}
