package chat.atoll.whisper;

/** Thin JNI surface around whisper.cpp for Android. */
final class WhisperLib {
    static {
        System.loadLibrary("whisper_jni");
    }

    private WhisperLib() {}

    static native long nativeLoadModel(String modelPath, boolean useGpu);
    static native void nativeFreeModel(long handle);
    static native void nativeCancel(long handle);
    static native String[] nativeTranscribe(long handle, float[] samples, int threads, String language, int beamSize);
}
