package chat.atoll.callui;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/** Device-bound P-256 key and notification-preview-v1 decryption. */
public final class NotificationPreviewCrypto {
    private static final String TAG = "AtollPreview";
    private static final String PREFS = "atoll_call_ui";
    private static final String PREF_PRIVATE = "call_preview_private";
    private static final String PREF_PUBLIC = "call_preview_public";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS_STORE = "atoll_call_preview_store";
    private static final int GCM_TAG_BITS = 128;

    private NotificationPreviewCrypto() {}

    private static byte[] b64Decode(String value) {
        return Base64.decode(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static String b64Encode(byte[] value) {
        return Base64.encodeToString(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static SecretKey storeKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(ALIAS_STORE)) {
            return (SecretKey) ks.getKey(ALIAS_STORE, null);
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        kg.init(new KeyGenParameterSpec.Builder(
                ALIAS_STORE,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    private static byte[] encryptSecret(byte[] plaintext) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, storeKey());
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plaintext);
        byte[] combined = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(ct, 0, combined, iv.length, ct.length);
        return combined;
    }

    private static byte[] decryptSecret(byte[] combined) throws Exception {
        byte[] iv = new byte[12];
        byte[] ct = new byte[combined.length - 12];
        System.arraycopy(combined, 0, iv, 0, 12);
        System.arraycopy(combined, 12, ct, 0, ct.length);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, storeKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
        return cipher.doFinal(ct);
    }

    public static synchronized String getOrCreatePublicKey(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String storedPublic = prefs.getString(PREF_PUBLIC, null);
        String storedPrivate = prefs.getString(PREF_PRIVATE, null);
        if (storedPublic != null && !storedPublic.isEmpty()
                && storedPrivate != null && !storedPrivate.isEmpty()) {
            try {
                byte[] pkcs8 = decryptSecret(b64Decode(storedPrivate));
                KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
                return storedPublic;
            } catch (Exception error) {
                Log.w(TAG, "stored preview key unusable; regenerating");
            }
        }
        try {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp256r1"), new SecureRandom());
            KeyPair pair = generator.generateKeyPair();
            byte[] encrypted = encryptSecret(pair.getPrivate().getEncoded());
            String publicKey = b64Encode(pair.getPublic().getEncoded());
            prefs.edit()
                    .putString(PREF_PRIVATE, b64Encode(encrypted))
                    .putString(PREF_PUBLIC, publicKey)
                    .apply();
            return publicKey;
        } catch (Exception error) {
            Log.w(TAG, "preview key generation failed");
            return null;
        }
    }

    public static synchronized void reset(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().remove(PREF_PRIVATE).remove(PREF_PUBLIC).apply();
    }

    private static PrivateKey loadPrivateKey(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String stored = prefs.getString(PREF_PRIVATE, null);
        if (stored == null) return null;
        byte[] pkcs8 = decryptSecret(b64Decode(stored));
        return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
    }

    private static byte[] hkdfSha256(byte[] ikm, byte[] info) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(new byte[32], "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        byte[] input = new byte[info.length + 1];
        System.arraycopy(info, 0, input, 0, info.length);
        input[info.length] = 0x01;
        byte[] okm = mac.doFinal(input);
        byte[] out = new byte[32];
        System.arraycopy(okm, 0, out, 0, 32);
        return out;
    }

    public static String aad(String kind, String subscriptionId, String targetId, String roomId, String mode) {
        return "atoll-notification-preview-v1|" + kind + "|" + subscriptionId + "|" + targetId + "|" + roomId + "|" + (mode == null ? "" : mode);
    }

    /** Decrypts a notification-preview-v1 envelope. Returns null on any failure. */
    public static JSONObject decrypt(
            Context context,
            String envelopeJson,
            String kind,
            String subscriptionId,
            String targetId,
            String roomId,
            String mode) {
        if (envelopeJson == null || envelopeJson.isEmpty()) {
            Log.w(TAG, "preview decrypt failed: missing envelope");
            return null;
        }
        try {
            JSONObject envelope = new JSONObject(envelopeJson);
            if (envelope.optInt("v", 0) != 2) {
                Log.w(TAG, "preview decrypt failed: unsupported envelope");
                return null;
            }
            if (!kind.equals(envelope.optString("kind", kind))) {
                Log.w(TAG, "preview decrypt failed: kind mismatch");
                return null;
            }
            PrivateKey privateKey = loadPrivateKey(context);
            if (privateKey == null) {
                Log.w(TAG, "preview decrypt failed: missing private key");
                return null;
            }
            PublicKey ephemeral = KeyFactory.getInstance("EC").generatePublic(
                    new X509EncodedKeySpec(b64Decode(envelope.getString("epk"))));
            KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
            agreement.init(privateKey);
            agreement.doPhase(ephemeral, true);
            byte[] shared = agreement.generateSecret();
            byte[] key = hkdfSha256(shared, "atoll-notification-preview-v1".getBytes(StandardCharsets.UTF_8));
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"),
                    new GCMParameterSpec(GCM_TAG_BITS, b64Decode(envelope.getString("iv"))));
            cipher.updateAAD(aad(kind, subscriptionId, targetId, roomId, mode).getBytes(StandardCharsets.UTF_8));
            byte[] plaintext = cipher.doFinal(b64Decode(envelope.getString("ct")));
            return new JSONObject(new String(plaintext, StandardCharsets.UTF_8).trim());
        } catch (Exception error) {
            Log.w(TAG, "preview decrypt failed: " + error.getClass().getSimpleName());
            return null;
        }
    }
}
