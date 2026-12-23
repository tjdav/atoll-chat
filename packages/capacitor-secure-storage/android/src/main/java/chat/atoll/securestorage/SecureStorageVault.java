package chat.atoll.securestorage;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Device-bound encrypted vault shared by the SecureStorage and Biometrics
 * plugins.
 *
 * A random 256-bit vault key encrypts every stored secret. The vault key
 * itself is wrapped by an Android Keystore AES-GCM key: a device-bound key by
 * default, or a biometric-gated key once the user enables biometric unlock.
 * The unwrapped vault key is cached in native memory only until the app is
 * backgrounded (or {@link #lock()} is called), so the user sees one biometric
 * prompt per unlock session rather than one per secret access.
 */
final class SecureStorageVault {

    interface UnlockCallback {
        void onSuccess(byte[] key);

        void onError(String message);
    }

    interface SecretCallback {
        void onSuccess(String value);

        void onError(String message);
    }

    interface ResultCallback {
        void onSuccess();

        void onError(String message);
    }

    interface BoolCallback {
        void onResult(boolean value);
    }

    private static final String PREFS = "atoll_secure_storage";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS_DEVICE = "atoll_vault_wrap_device";
    private static final String ALIAS_BIOMETRIC = "atoll_vault_wrap_biometric";
    private static final String SECRET_PREFIX = "secret:";
    private static final String PREF_ENROLLED = "meta:biometric_enrolled";
    private static final String PREF_WRAP_MODE = "meta:vault_wrap_mode";
    private static final String PREF_VAULT_IV = "meta:vault_iv";
    private static final String PREF_VAULT_CT = "meta:vault_ct";
    private static final String MODE_DEVICE = "device";
    private static final String MODE_BIOMETRIC = "biometric";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int VAULT_KEY_BYTES = 32;
    private static final String UNLOCK_TITLE = "Unlock Atoll Chat";
    private static final String UNLOCK_SUBTITLE = "Authenticate to unlock your session";
    private static final String UNLOCK_CANCEL = "Use password";

    private static SecureStorageVault instance;

    private final SharedPreferences prefs;
    private byte[] vaultKey;

    private SecureStorageVault(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static synchronized SecureStorageVault get(Context context) {
        if (instance == null) {
            instance = new SecureStorageVault(context);
        }
        return instance;
    }

    static boolean isBiometricAvailable(Context context) {
        int result = BiometricManager.from(context.getApplicationContext())
            .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        return result == BiometricManager.BIOMETRIC_SUCCESS;
    }

    synchronized boolean isBiometricEnrolled() {
        return prefs.getBoolean(PREF_ENROLLED, false);
    }

    synchronized void lock() {
        if (vaultKey != null) {
            Arrays.fill(vaultKey, (byte) 0);
            vaultKey = null;
        }
    }

    void getSecret(Activity activity, String key, SecretCallback callback) {
        withVaultKey(activity, UNLOCK_TITLE, UNLOCK_SUBTITLE, false, new UnlockCallback() {
            @Override
            public void onSuccess(byte[] keyBytes) {
                try {
                    String stored = prefs.getString(SECRET_PREFIX + key, null);
                    if (stored == null) {
                        callback.onSuccess(null);
                        return;
                    }
                    callback.onSuccess(decryptSecret(keyBytes, stored));
                } catch (Exception error) {
                    callback.onError("Unable to read secure storage: " + error.getMessage());
                }
            }

            @Override
            public void onError(String message) {
                callback.onError(message);
            }
        });
    }

    void setSecret(Activity activity, String key, String value, ResultCallback callback) {
        withVaultKey(activity, UNLOCK_TITLE, UNLOCK_SUBTITLE, false, new UnlockCallback() {
            @Override
            public void onSuccess(byte[] keyBytes) {
                try {
                    String sealed = encryptSecret(keyBytes, value);
                    if (!prefs.edit().putString(SECRET_PREFIX + key, sealed).commit()) {
                        callback.onError("Unable to write secure storage");
                        return;
                    }
                    callback.onSuccess();
                } catch (Exception error) {
                    callback.onError("Unable to write secure storage: " + error.getMessage());
                }
            }

            @Override
            public void onError(String message) {
                callback.onError(message);
            }
        });
    }

    void deleteSecret(String key) {
        prefs.edit().remove(SECRET_PREFIX + key).commit();
    }

    void clearSecrets() {
        SharedPreferences.Editor editor = prefs.edit();
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if (entry.getKey().startsWith(SECRET_PREFIX)) {
                editor.remove(entry.getKey());
            }
        }
        editor.commit();
    }

    void enableBiometrics(Activity activity, BoolCallback callback) {
        withVaultKey(activity, UNLOCK_TITLE, UNLOCK_SUBTITLE, false, new UnlockCallback() {
            @Override
            public void onSuccess(byte[] keyBytes) {
                enableBiometricsWithKey(activity, keyBytes, callback);
            }

            @Override
            public void onError(String message) {
                callback.onResult(false);
            }
        });
    }

    void disableBiometrics(Activity activity, BoolCallback callback) {
        withVaultKey(activity, UNLOCK_TITLE, UNLOCK_SUBTITLE, false, new UnlockCallback() {
            @Override
            public void onSuccess(byte[] keyBytes) {
                disableBiometricsWithKey(keyBytes, callback);
            }

            @Override
            public void onError(String message) {
                callback.onResult(false);
            }
        });
    }

    void verifyBiometric(Activity activity, BoolCallback callback) {
        if (!isBiometricAvailable(activity)) {
            callback.onResult(false);
            return;
        }
        if (isBiometricEnrolled()) {
            withVaultKey(activity, UNLOCK_TITLE, UNLOCK_SUBTITLE, true, new UnlockCallback() {
                @Override
                public void onSuccess(byte[] keyBytes) {
                    callback.onResult(true);
                }

                @Override
                public void onError(String message) {
                    callback.onResult(false);
                }
            });
            return;
        }
        activity.runOnUiThread(() -> authenticate(activity, null, UNLOCK_TITLE, UNLOCK_SUBTITLE, UNLOCK_CANCEL, new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                callback.onResult(true);
            }

            @Override
            public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                callback.onResult(false);
            }
        }));
    }

    private void withVaultKey(Activity activity, String title, String subtitle, boolean forcePrompt, UnlockCallback callback) {
        synchronized (this) {
            if (!forcePrompt && vaultKey != null) {
                callback.onSuccess(vaultKey);
                return;
            }
            if (!isBiometricEnrolled()) {
                try {
                    if (vaultKey == null) {
                        vaultKey = loadOrCreateDeviceVaultKeyLocked();
                    }
                    callback.onSuccess(vaultKey);
                } catch (Exception error) {
                    callback.onError("Unable to open secure storage: " + error.getMessage());
                }
                return;
            }
        }
        unlockBiometric(activity, title, subtitle, callback);
    }

    private void unlockBiometric(Activity activity, String title, String subtitle, UnlockCallback callback) {
        String ivB64;
        String ctB64;
        synchronized (this) {
            ivB64 = prefs.getString(PREF_VAULT_IV, null);
            ctB64 = prefs.getString(PREF_VAULT_CT, null);
            if (!MODE_BIOMETRIC.equals(prefs.getString(PREF_WRAP_MODE, MODE_DEVICE))) {
                callback.onError("Biometric vault key is not configured");
                return;
            }
        }
        if (ivB64 == null || ctB64 == null) {
            callback.onError("Vault key is unavailable");
            return;
        }
        try {
            byte[] iv = decode(ivB64);
            byte[] wrapped = decode(ctB64);
            SecretKey wrappingKey = getExistingKey(ALIAS_BIOMETRIC);
            if (wrappingKey == null) {
                callback.onError("Biometric vault key is missing");
                return;
            }
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, wrappingKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
            activity.runOnUiThread(() -> authenticate(activity, cipher, title, subtitle, UNLOCK_CANCEL, new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                    try {
                        Cipher authenticated = result.getCryptoObject() != null && result.getCryptoObject().getCipher() != null
                            ? result.getCryptoObject().getCipher()
                            : cipher;
                        byte[] keyBytes = authenticated.doFinal(wrapped);
                        if (keyBytes.length != VAULT_KEY_BYTES) {
                            throw new IllegalStateException("Invalid vault key length");
                        }
                        synchronized (SecureStorageVault.this) {
                            vaultKey = keyBytes;
                        }
                        callback.onSuccess(keyBytes);
                    } catch (Exception error) {
                        callback.onError("Unable to unlock secure storage: " + error.getMessage());
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                    callback.onError(errString != null ? errString.toString() : "Biometric authentication failed");
                }
            }));
        } catch (Exception error) {
            callback.onError("Unable to initialize biometric unlock: " + error.getMessage());
        }
    }

    private void enableBiometricsWithKey(Activity activity, byte[] keyBytes, BoolCallback callback) {
        activity.runOnUiThread(() -> {
            try {
                deleteAlias(ALIAS_BIOMETRIC);
                SecretKey wrappingKey = getOrCreateKey(ALIAS_BIOMETRIC, true);
                Cipher cipher = Cipher.getInstance(CIPHER);
                cipher.init(Cipher.ENCRYPT_MODE, wrappingKey);
                byte[] iv = cipher.getIV();
                authenticate(activity, cipher, "Enable biometric unlock", "Authenticate to enable", "Cancel", new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        try {
                            Cipher authenticated = result.getCryptoObject() != null && result.getCryptoObject().getCipher() != null
                                ? result.getCryptoObject().getCipher()
                                : cipher;
                            byte[] wrapped = authenticated.doFinal(keyBytes);
                            boolean saved = prefs
                                .edit()
                                .putString(PREF_VAULT_IV, encode(iv))
                                .putString(PREF_VAULT_CT, encode(wrapped))
                                .putString(PREF_WRAP_MODE, MODE_BIOMETRIC)
                                .putBoolean(PREF_ENROLLED, true)
                                .commit();
                            deleteAlias(ALIAS_DEVICE);
                            callback.onResult(saved);
                        } catch (Exception error) {
                            callback.onResult(false);
                        }
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                        callback.onResult(false);
                    }
                });
            } catch (Exception error) {
                callback.onResult(false);
            }
        });
    }

    private void disableBiometricsWithKey(byte[] keyBytes, BoolCallback callback) {
        synchronized (this) {
            try {
                SecretKey wrappingKey = getOrCreateKey(ALIAS_DEVICE, false);
                Cipher cipher = Cipher.getInstance(CIPHER);
                cipher.init(Cipher.ENCRYPT_MODE, wrappingKey);
                byte[] iv = cipher.getIV();
                byte[] wrapped = cipher.doFinal(keyBytes);
                boolean saved = prefs
                    .edit()
                    .putString(PREF_VAULT_IV, encode(iv))
                    .putString(PREF_VAULT_CT, encode(wrapped))
                    .putString(PREF_WRAP_MODE, MODE_DEVICE)
                    .putBoolean(PREF_ENROLLED, false)
                    .commit();
                deleteAlias(ALIAS_BIOMETRIC);
                callback.onResult(saved);
            } catch (Exception error) {
                callback.onResult(false);
            }
        }
    }

    private byte[] loadOrCreateDeviceVaultKeyLocked() throws Exception {
        String ivB64 = prefs.getString(PREF_VAULT_IV, null);
        String ctB64 = prefs.getString(PREF_VAULT_CT, null);
        String mode = prefs.getString(PREF_WRAP_MODE, MODE_DEVICE);
        if (ivB64 != null && ctB64 != null) {
            if (!MODE_DEVICE.equals(mode)) {
                throw new IllegalStateException("Vault requires biometric unlock");
            }
            SecretKey wrappingKey = getExistingKey(ALIAS_DEVICE);
            if (wrappingKey == null) {
                throw new IllegalStateException("Device vault key is missing");
            }
            Cipher cipher = Cipher.getInstance(CIPHER);
            cipher.init(Cipher.DECRYPT_MODE, wrappingKey, new GCMParameterSpec(GCM_TAG_BITS, decode(ivB64)));
            byte[] keyBytes = cipher.doFinal(decode(ctB64));
            if (keyBytes.length != VAULT_KEY_BYTES) {
                throw new IllegalStateException("Invalid vault key length");
            }
            return keyBytes;
        }
        byte[] keyBytes = new byte[VAULT_KEY_BYTES];
        new SecureRandom().nextBytes(keyBytes);
        SecretKey wrappingKey = getOrCreateKey(ALIAS_DEVICE, false);
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey);
        byte[] iv = cipher.getIV();
        byte[] wrapped = cipher.doFinal(keyBytes);
        boolean saved = prefs
            .edit()
            .putString(PREF_VAULT_IV, encode(iv))
            .putString(PREF_VAULT_CT, encode(wrapped))
            .putString(PREF_WRAP_MODE, MODE_DEVICE)
            .putBoolean(PREF_ENROLLED, false)
            .commit();
        if (!saved) {
            throw new IllegalStateException("Unable to persist vault key");
        }
        return keyBytes;
    }

    private SecretKey getExistingKey(String alias) throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        java.security.Key key = keyStore.getKey(alias, null);
        return key instanceof SecretKey ? (SecretKey) key : null;
    }

    private SecretKey getOrCreateKey(String alias, boolean biometric) throws Exception {
        SecretKey existing = getExistingKey(alias);
        if (existing != null) {
            return existing;
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256);
        if (biometric) {
            builder.setUserAuthenticationRequired(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setInvalidatedByBiometricEnrollment(true);
            }
        }
        generator.init(builder.build());
        return generator.generateKey();
    }

    private void deleteAlias(String alias) {
        try {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            if (keyStore.containsAlias(alias)) {
                keyStore.deleteEntry(alias);
            }
        } catch (Exception ignored) {}
    }

    private void authenticate(Activity activity, Cipher cipher, String title, String subtitle, String cancel, BiometricPrompt.AuthenticationCallback callback) {
        if (!(activity instanceof FragmentActivity)) {
            throw new IllegalStateException("Biometric authentication needs a FragmentActivity");
        }
        FragmentActivity fragmentActivity = (FragmentActivity) activity;
        BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)
            .setNegativeButtonText(cancel)
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setConfirmationRequired(false)
            .build();
        BiometricPrompt prompt = new BiometricPrompt(
            fragmentActivity,
            ContextCompat.getMainExecutor(fragmentActivity),
            callback
        );
        if (cipher != null) {
            prompt.authenticate(promptInfo, new BiometricPrompt.CryptoObject(cipher));
        } else {
            prompt.authenticate(promptInfo);
        }
    }

    private static String encryptSecret(byte[] keyBytes, String value) throws Exception {
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(keyBytes, "AES"));
        byte[] iv = cipher.getIV();
        byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return encode(iv) + ":" + encode(ciphertext);
    }

    private static String decryptSecret(byte[] keyBytes, String stored) throws Exception {
        String[] parts = stored.split(":", 2);
        if (parts.length != 2) {
            throw new IllegalStateException("Malformed secure storage record");
        }
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(
            Cipher.DECRYPT_MODE,
            new SecretKeySpec(keyBytes, "AES"),
            new GCMParameterSpec(GCM_TAG_BITS, decode(parts[0]))
        );
        byte[] plaintext = cipher.doFinal(decode(parts[1]));
        return new String(plaintext, StandardCharsets.UTF_8);
    }

    private static String encode(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }

    private static byte[] decode(String value) {
        return Base64.decode(value, Base64.NO_WRAP);
    }
}
