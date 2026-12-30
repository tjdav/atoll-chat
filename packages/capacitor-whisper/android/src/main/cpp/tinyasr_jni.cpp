#include <jni.h>
#include <android/log.h>
#include <sched.h>
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "tinyasr.h"
#include "tinylid.h"

#define LOG_TAG "AtollWhisper"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

struct TinyAsrHandle {
    tinyasr_models * models = nullptr;
};

struct TinyLidHandle {
    TinylidModel * lid = nullptr;
};

jstring new_string_utf8(JNIEnv * env, const std::string & input) {
    std::vector<jchar> out;
    out.reserve(input.size());
    const unsigned char * p = reinterpret_cast<const unsigned char *>(input.data());
    const size_t n = input.size();
    size_t i = 0;
    auto replacement = [&]() { out.push_back(0xFFFD); };
    while (i < n) {
        const unsigned char c = p[i];
        uint32_t cp = 0;
        size_t extra = 0;
        if (c < 0x80) {
            cp = c;
        } else if ((c & 0xE0) == 0xC0) {
            cp = c & 0x1F;
            extra = 1;
        } else if ((c & 0xF0) == 0xE0) {
            cp = c & 0x0F;
            extra = 2;
        } else if ((c & 0xF8) == 0xF0) {
            cp = c & 0x07;
            extra = 3;
        } else {
            replacement();
            ++i;
            continue;
        }
        if (i + extra >= n) {
            replacement();
            break;
        }
        bool valid = true;
        for (size_t k = 1; k <= extra; ++k) {
            const unsigned char cc = p[i + k];
            if ((cc & 0xC0) != 0x80) {
                valid = false;
                break;
            }
            cp = (cp << 6) | (cc & 0x3F);
        }
        if (!valid) {
            replacement();
            ++i;
            continue;
        }
        if ((extra == 1 && cp < 0x80) || (extra == 2 && cp < 0x800) ||
            (extra == 3 && cp < 0x10000) || cp > 0x10FFFF ||
            (cp >= 0xD800 && cp <= 0xDFFF)) {
            replacement();
            ++i;
            continue;
        }
        if (cp <= 0xFFFF) {
            out.push_back(static_cast<jchar>(cp));
        } else {
            cp -= 0x10000;
            out.push_back(static_cast<jchar>(0xD800 + (cp >> 10)));
            out.push_back(static_cast<jchar>(0xDC00 + (cp & 0x3FF)));
        }
        i += extra + 1;
    }
    return env->NewString(out.data(), static_cast<jsize>(out.size()));
}

void throw_runtime(JNIEnv * env, const char * message) {
    jclass cls = env->FindClass("java/lang/RuntimeException");
    if (cls != nullptr) {
        env->ThrowNew(cls, message);
    }
}

int pin_to_big_cores() {
    int cap[CPU_SETSIZE], n = 0, max = 0, big = 0;
    for (; n < CPU_SETSIZE; n++) {
        char path[64];
        snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
        FILE * f = fopen(path, "r");
        if (f == nullptr) break;
        if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
        fclose(f);
        if (cap[n] > max) max = cap[n];
    }
    cpu_set_t set;
    CPU_ZERO(&set);
    for (int i = 0; i < n; i++) {
        if (max > 0 && cap[i] * 10 >= max * 9) {
            CPU_SET(i, &set);
            big++;
        }
    }
    if (big > 0) {
        sched_setaffinity(0, sizeof set, &set);
    }
    return big;
}

bool read_file_bytes(const char * path, std::vector<uint8_t> & out) {
    FILE * f = fopen(path, "rb");
    if (f == nullptr) return false;
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return false;
    }
    const long size = ftell(f);
    if (size <= 0) {
        fclose(f);
        return false;
    }
    if (fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return false;
    }
    out.resize(static_cast<size_t>(size));
    const size_t got = fread(out.data(), 1, out.size(), f);
    fclose(f);
    return got == out.size();
}

std::string jstring_to_string(JNIEnv * env, jstring value) {
    if (value == nullptr) return std::string();
    const char * chars = env->GetStringUTFChars(value, nullptr);
    if (chars == nullptr) return std::string();
    std::string out(chars);
    env->ReleaseStringUTFChars(value, chars);
    return out;
}

} // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeLoadModel(
        JNIEnv * env, jclass, jstring model_path, jstring vad_path, jstring para_path) {
    if (model_path == nullptr || vad_path == nullptr) return 0;
    const std::string model = jstring_to_string(env, model_path);
    const std::string vad = jstring_to_string(env, vad_path);
    const std::string para = jstring_to_string(env, para_path);
    if (model.empty() || vad.empty()) return 0;

    char err[512] = { 0 };
    tinyasr_models * models = tinyasr_load_file(model.c_str(), vad.c_str(), err, sizeof err);
    if (models == nullptr) {
        LOGE("tinyasr_load_file failed: %s", err);
        return 0;
    }
    if (!para.empty()) {
        if (!tinyasr_set_para_file(models, para.c_str(), err, sizeof err)) {
            LOGI("tinyasr_set_para_file failed (continuing without paragraphs): %s", err);
        }
    }
    auto * handle = new TinyAsrHandle();
    handle->models = models;
    return reinterpret_cast<jlong>(handle);
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeFreeModel(JNIEnv *, jclass, jlong handle_ptr) {
    auto * handle = reinterpret_cast<TinyAsrHandle *>(handle_ptr);
    if (handle == nullptr) return;
    if (handle->models != nullptr) {
        tinyasr_free(handle->models);
    }
    delete handle;
}

extern "C" JNIEXPORT jlong JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeLoadLid(JNIEnv * env, jclass, jstring lid_path, jstring vad_path) {
    if (lid_path == nullptr || vad_path == nullptr) return 0;
    const std::string lid_file = jstring_to_string(env, lid_path);
    const std::string vad_file = jstring_to_string(env, vad_path);
    if (lid_file.empty() || vad_file.empty()) return 0;

    std::vector<uint8_t> lid_bytes;
    std::vector<uint8_t> vad_bytes;
    if (!read_file_bytes(lid_file.c_str(), lid_bytes)) {
        LOGE("tinylid: failed to read %s", lid_file.c_str());
        return 0;
    }
    TinylidModel * lid = tinylid_load(lid_bytes.data(), lid_bytes.size());
    if (lid == nullptr) {
        LOGE("tinylid_load failed");
        return 0;
    }
    if (read_file_bytes(vad_file.c_str(), vad_bytes)) {
        if (tinylid_set_vad(lid, vad_bytes.data(), vad_bytes.size()) != 0) {
            LOGI("tinylid_set_vad failed; language detection will use raw audio");
        }
    }
    auto * handle = new TinyLidHandle();
    handle->lid = lid;
    return reinterpret_cast<jlong>(handle);
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeFreeLid(JNIEnv *, jclass, jlong handle_ptr) {
    auto * handle = reinterpret_cast<TinyLidHandle *>(handle_ptr);
    if (handle == nullptr) return;
    if (handle->lid != nullptr) {
        tinylid_free(handle->lid);
    }
    delete handle;
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeDetectLanguage(
        JNIEnv * env, jclass, jlong handle_ptr, jfloatArray samples_array, jstring candidates) {
    auto * handle = reinterpret_cast<TinyLidHandle *>(handle_ptr);
    if (handle == nullptr || handle->lid == nullptr || samples_array == nullptr) {
        return nullptr;
    }
    const jsize sample_count = env->GetArrayLength(samples_array);
    if (sample_count <= 0) return nullptr;
    jfloat * samples = env->GetFloatArrayElements(samples_array, nullptr);
    if (samples == nullptr) return nullptr;
    const std::string candidate_list = jstring_to_string(env, candidates);

    const int big = pin_to_big_cores();
    tinylid_set_threads(handle->lid, big > 0 ? static_cast<uint32_t>(big) : 1u);
    char lang[32] = { 0 };
    float probability = 0.0f;
    const int rc = tinylid_detect(handle->lid, samples, static_cast<size_t>(sample_count),
        candidate_list.empty() ? nullptr : candidate_list.c_str(), lang, sizeof lang, &probability);
    env->ReleaseFloatArrayElements(samples_array, samples, JNI_ABORT);
    if (rc != 1) return nullptr;

    jclass string_class = env->FindClass("java/lang/String");
    jobjectArray result = env->NewObjectArray(2, string_class, nullptr);
    if (result == nullptr) return nullptr;
    jstring j_lang = new_string_utf8(env, lang);
    char prob[32];
    snprintf(prob, sizeof prob, "%.6f", probability);
    jstring j_prob = new_string_utf8(env, prob);
    env->SetObjectArrayElement(result, 0, j_lang);
    env->SetObjectArrayElement(result, 1, j_prob);
    env->DeleteLocalRef(j_lang);
    env->DeleteLocalRef(j_prob);
    return result;
}

struct TinyAsrStream {
    tinyasr_file * file = nullptr;
};

extern "C" JNIEXPORT jlong JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeStreamNew(
        JNIEnv * env, jclass, jlong handle_ptr,
        jstring language, jint threads, jint beam_size,
        jstring context_title, jstring context_description, jstring context_caption) {
    auto * handle = reinterpret_cast<TinyAsrHandle *>(handle_ptr);
    if (handle == nullptr || handle->models == nullptr) {
        throw_runtime(env, "transcription_failed");
        return 0;
    }
    const std::string lang = jstring_to_string(env, language);
    if (lang.empty() || lang == "auto") {
        throw_runtime(env, "transcription_language_required");
        return 0;
    }
    const int big = pin_to_big_cores();
    int requested_threads = threads > 0 ? threads : 4;
    if (big > 0) requested_threads = std::min(requested_threads, big);
    tinyasr_set_threads(handle->models, static_cast<uint32_t>(std::max(1, requested_threads)));

    char err[512] = { 0 };
    tinyasr_file * file = tinyasr_file_new(handle->models, lang.c_str(),
        static_cast<uint32_t>(beam_size > 0 ? beam_size : 4), err, sizeof err);
    if (file == nullptr) {
        LOGE("tinyasr_file_new failed: %s", err);
        throw_runtime(env, "transcription_failed");
        return 0;
    }
    const std::string title = jstring_to_string(env, context_title);
    const std::string description = jstring_to_string(env, context_description);
    const std::string caption = jstring_to_string(env, context_caption);
    if (!title.empty() || !description.empty() || !caption.empty()) {
        tinyasr_file_set_context(file,
            title.empty() ? nullptr : title.c_str(),
            description.empty() ? nullptr : description.c_str(),
            caption.empty() ? nullptr : caption.c_str(),
            0.0f);
    }
    auto * stream = new TinyAsrStream();
    stream->file = file;
    return reinterpret_cast<jlong>(stream);
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeStreamPush(
        JNIEnv * env, jclass, jlong stream_ptr, jfloatArray samples_array, jint offset, jint count) {
    auto * stream = reinterpret_cast<TinyAsrStream *>(stream_ptr);
    if (stream == nullptr || stream->file == nullptr || samples_array == nullptr || count <= 0) return;
    const jsize total = env->GetArrayLength(samples_array);
    if (offset < 0 || offset > total || count > total - offset) return;
    jfloat * samples = env->GetFloatArrayElements(samples_array, nullptr);
    if (samples == nullptr) return;
    tinyasr_file_push(stream->file, samples + offset, static_cast<size_t>(count));
    env->ReleaseFloatArrayElements(samples_array, samples, JNI_ABORT);
}

extern "C" JNIEXPORT jstring JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeStreamNext(JNIEnv * env, jclass, jlong stream_ptr) {
    auto * stream = reinterpret_cast<TinyAsrStream *>(stream_ptr);
    if (stream == nullptr || stream->file == nullptr) return nullptr;
    const char * piece = tinyasr_file_next(stream->file);
    if (piece == nullptr) return nullptr;
    return new_string_utf8(env, piece);
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeStreamFinish(JNIEnv *, jclass, jlong stream_ptr) {
    auto * stream = reinterpret_cast<TinyAsrStream *>(stream_ptr);
    if (stream != nullptr && stream->file != nullptr) {
        tinyasr_file_finish(stream->file);
    }
}

extern "C" JNIEXPORT void JNICALL
Java_chat_atoll_whisper_TinyAsrLib_nativeStreamFree(JNIEnv *, jclass, jlong stream_ptr) {
    auto * stream = reinterpret_cast<TinyAsrStream *>(stream_ptr);
    if (stream == nullptr) return;
    if (stream->file != nullptr) {
        tinyasr_file_free(stream->file);
        stream->file = nullptr;
    }
    delete stream;
}
