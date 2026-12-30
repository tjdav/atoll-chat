package chat.atoll.whisper;

/** Thin JNI surface around the TinyASR Rust library for Android. */
final class TinyAsrLib {
    static {
        System.loadLibrary("whisper_jni");
    }

    private TinyAsrLib() {}

    static native long nativeLoadModel(String modelPath, String vadPath, String paraPath);
    static native void nativeFreeModel(long handle);

    static native long nativeStreamNew(
        long handle,
        String language,
        int threads,
        int beamSize,
        String contextTitle,
        String contextDescription,
        String contextCaption
    );
    static native void nativeStreamPush(long stream, float[] samples, int offset, int count);
    static native String nativeStreamNext(long stream);
    static native void nativeStreamFinish(long stream);
    static native void nativeStreamFree(long stream);

    static native long nativeLoadLid(String lidPath, String vadPath);
    static native void nativeFreeLid(long handle);
    static native String[] nativeDetectLanguage(long handle, float[] samples, String candidates);
}
