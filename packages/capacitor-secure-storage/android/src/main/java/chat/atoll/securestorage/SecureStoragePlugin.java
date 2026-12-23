package chat.atoll.securestorage;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {

    private SecureStorageVault vault() {
        return SecureStorageVault.get(getContext());
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key is required");
            return;
        }
        vault().getSecret(getActivity(), key, new SecureStorageVault.SecretCallback() {
            @Override
            public void onSuccess(String value) {
                resolveValue(call, value);
            }

            @Override
            public void onError(String message) {
                // Fail closed: no secret is returned (and no fallback store is
                // used) when the vault cannot be unlocked or decrypted.
                resolveValue(call, null);
            }
        });
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("key and value are required");
            return;
        }
        vault().setSecret(getActivity(), key, value, new SecureStorageVault.ResultCallback() {
            @Override
            public void onSuccess() {
                call.resolve();
            }

            @Override
            public void onError(String message) {
                call.reject(message);
            }
        });
    }

    @PluginMethod
    public void delete(PluginCall call) {
        String key = call.getString("key");
        if (key != null && !key.isEmpty()) {
            vault().deleteSecret(key);
        }
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        vault().clearSecrets();
        call.resolve();
    }

    @PluginMethod
    public void lock(PluginCall call) {
        vault().lock();
        call.resolve();
    }

    private void resolveValue(PluginCall call, String value) {
        JSObject result = new JSObject();
        result.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(result);
    }
}
