#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <cstring>
#include <string>
#include <vector>

#include "whisper.h"

#define LOG_TAG "AtollWhisper"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

struct WhisperHandle {
    whisper_context * ctx = nullptr;
    std::atomic<bool> cancel{false};
    std::string last_language;
};

bool abort_callback(void * user_data) {
    auto * handle = static_cast<WhisperHandle *>(user_data);
    return handle != nullptr && handle->cancel.load(std::memory_order_relaxed);
}

void throw_runtime(JNIEnv * env, const char * message) {
    jclass cls = env->FindClass("java/lang/RuntimeException");
    if (cls != nullptr) {
        env->ThrowNew(cls, message);
    }
}

} // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_chat_atoll_whisper_WhisperLib_nativeLoadModel(
        JNIEnv * env, jclass, jstring model_path, jboolean use_gpu) {
    if (model_path == nullptr) return 0;
    const char * path = env->GetStringUTFChars(model_path, nullptr);
    if (path == nullptr) return 0;

    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = use_gpu == JNI_TRUE;
    cparams.flash_attn = false;
    whisper_context * ctx = whisper_init_from_file_with_params(path, cparams);
    env->ReleaseStringUTFChars(model_path, path);

    if (ctx == nullptr) {
        LOGE("whisper_init_from_file_with_params failed");
        return 0;
    }
    auto * handle = new WhisperHandle();
    handle->ctx = ctx;
    return reinterpret_cast<jlong>(handle);
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_WhisperLib_nativeFreeModel(JNIEnv *, jclass, jlong handle_ptr) {
    auto * handle = reinterpret_cast<WhisperHandle *>(handle_ptr);
    if (handle == nullptr) return;
    if (handle->ctx != nullptr) {
        whisper_free(handle->ctx);
    }
    delete handle;
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_WhisperLib_nativeCancel(JNIEnv *, jclass, jlong handle_ptr) {
    auto * handle = reinterpret_cast<WhisperHandle *>(handle_ptr);
    if (handle != nullptr) {
        handle->cancel.store(true, std::memory_order_relaxed);
    }
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_chat_atoll_whisper_WhisperLib_nativeTranscribe(
        JNIEnv * env, jclass, jlong handle_ptr, jfloatArray samples_array,
        jint threads, jstring language, jint beam_size) {
    auto * handle = reinterpret_cast<WhisperHandle *>(handle_ptr);
    if (handle == nullptr || handle->ctx == nullptr || samples_array == nullptr) {
        throw_runtime(env, "transcription_failed");
        return nullptr;
    }

    jsize sample_count = env->GetArrayLength(samples_array);
    if (sample_count <= 0) {
        throw_runtime(env, "transcription_audio_decode_failed");
        return nullptr;
    }
    jfloat * samples = env->GetFloatArrayElements(samples_array, nullptr);
    if (samples == nullptr) {
        throw_runtime(env, "transcription_failed");
        return nullptr;
    }

    const char * language_chars = nullptr;
    if (language != nullptr) {
        language_chars = env->GetStringUTFChars(language, nullptr);
    }
    bool auto_language = language_chars == nullptr || language_chars[0] == '\0' ||
        std::strcmp(language_chars, "auto") == 0;

    whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH);
    params.n_threads = threads > 0 ? threads : 4;
    params.translate = false;
    params.no_context = true;
    params.no_timestamps = true;
    params.single_segment = false;
    params.print_realtime = false;
    params.print_progress = false;
    params.print_timestamps = false;
    params.print_special = false;
    params.language = auto_language ? nullptr : language_chars;
    params.detect_language = false;
    params.beam_search.beam_size = beam_size > 0 ? beam_size : 1;
    const int duration_ms = static_cast<int>((static_cast<int64_t>(sample_count) * 1000) / 16000);
    if (duration_ms <= 10000) params.audio_ctx = 576;
    else if (duration_ms <= 15000) params.audio_ctx = 768;
    else if (duration_ms <= 20000) params.audio_ctx = 1024;
    params.abort_callback = abort_callback;
    params.abort_callback_user_data = handle;

    handle->cancel.store(false, std::memory_order_relaxed);
    whisper_reset_timings(handle->ctx);
    int rc = whisper_full(handle->ctx, params, samples, sample_count);

    if (language_chars != nullptr) {
        env->ReleaseStringUTFChars(language, language_chars);
    }
    env->ReleaseFloatArrayElements(samples_array, samples, JNI_ABORT);

    if (rc != 0) {
        if (handle->cancel.load(std::memory_order_relaxed)) {
            throw_runtime(env, "transcription_aborted");
        }
        throw_runtime(env, "transcription_failed");
        return nullptr;
    }

    std::string text;
    const int n_segments = whisper_full_n_segments(handle->ctx);
    for (int i = 0; i < n_segments; ++i) {
        const char * segment = whisper_full_get_segment_text(handle->ctx, i);
        if (segment != nullptr) {
            text += segment;
        }
    }

    const int lang_id = whisper_full_lang_id(handle->ctx);
    const char * lang_str = lang_id >= 0 ? whisper_lang_str(lang_id) : nullptr;
    handle->last_language = lang_str != nullptr ? lang_str : "";

    jclass string_class = env->FindClass("java/lang/String");
    jobjectArray result = env->NewObjectArray(2, string_class, nullptr);
    if (result == nullptr) {
        return nullptr;
    }
    jstring j_text = env->NewStringUTF(text.c_str());
    jstring j_lang = env->NewStringUTF(handle->last_language.c_str());
    env->SetObjectArrayElement(result, 0, j_text);
    env->SetObjectArrayElement(result, 1, j_lang);
    env->DeleteLocalRef(j_text);
    env->DeleteLocalRef(j_lang);
    return result;
}
