cmake_minimum_required(VERSION 3.22)
project(atoll_whisper C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_IS_DEV OFF CACHE BOOL "" FORCE)
set(WHISPER_ALL_WARNINGS OFF CACHE BOOL "" FORCE)
set(WHISPER_ALL_WARNINGS_3RD_PARTY OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

set(WHISPER_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../third_party/whisper.cpp")
set(TINYASR_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../third_party/tinyasr")
add_subdirectory("${WHISPER_ROOT}" "${CMAKE_CURRENT_BINARY_DIR}/whisper.cpp_build")

# Build TinyASR (Rust, no dependencies) as a static library for Android arm64.
find_program(CARGO_EXECUTABLE cargo REQUIRED)
set(TINYASR_TARGET_DIR "${CMAKE_CURRENT_BINARY_DIR}/tinyasr-target")
set(TINYASR_LIB "${TINYASR_TARGET_DIR}/aarch64-linux-android/release/libtinyasr.a")
file(GLOB_RECURSE TINYASR_SOURCES CONFIGURE_DEPENDS
    "${TINYASR_ROOT}/Cargo.toml"
    "${TINYASR_ROOT}/src/*.rs"
)
add_custom_command(
    OUTPUT "${TINYASR_LIB}"
    COMMAND ${CMAKE_COMMAND} -E env
        "CARGO_TARGET_DIR=${TINYASR_TARGET_DIR}"
        "CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=${CMAKE_C_COMPILER}"
        "CC_aarch64_linux_android=${CMAKE_C_COMPILER}"
        "AR_aarch64_linux_android=${CMAKE_AR}"
        "${CARGO_EXECUTABLE}" build --release --features c-api --target aarch64-linux-android --manifest-path "${TINYASR_ROOT}/Cargo.toml"
    DEPENDS ${TINYASR_SOURCES}
    WORKING_DIRECTORY "${TINYASR_ROOT}"
    COMMENT "Building TinyASR static library for aarch64-linux-android"
    VERBATIM
)
add_custom_target(tinyasr_build DEPENDS "${TINYASR_LIB}")

add_library(whisper_jni SHARED whisper_jni.cpp tinyasr_jni.cpp)
add_dependencies(whisper_jni tinyasr_build)
target_include_directories(whisper_jni PRIVATE
    "${WHISPER_ROOT}/include"
    "${WHISPER_ROOT}/ggml/include"
    "${WHISPER_ROOT}/src"
    "${TINYASR_ROOT}/include"
)
target_compile_options(whisper_jni PRIVATE -O3)
target_link_libraries(whisper_jni PRIVATE whisper "${TINYASR_LIB}" log dl m)
