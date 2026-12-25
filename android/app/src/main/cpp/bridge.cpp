#include <jni.h>
#include <android/log.h>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <unistd.h>
#include "node.h"

// Sends Node's console output to logcat.
static void forwardOutput() {
    static int fds[2];
    if (pipe(fds) != 0) return;
    setvbuf(stdout, nullptr, _IOLBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    dup2(fds[1], STDOUT_FILENO);
    dup2(fds[1], STDERR_FILENO);
    std::thread([] {
        char buffer[1024];
        ssize_t size;
        while ((size = read(fds[0], buffer, sizeof(buffer) - 1)) > 0) {
            buffer[size] = 0;
            __android_log_write(ANDROID_LOG_INFO, "StremioNode", buffer);
        }
    }).detach();
}

// Blocks for as long as Node runs. Node can only be started once per process.
extern "C" JNIEXPORT jint JNICALL
Java_io_github_stremiodownloads_NodeService_runNode(JNIEnv *env, jclass, jstring script, jobjectArray variables) {
    forwardOutput();
    for (jsize i = 0; i + 1 < env->GetArrayLength(variables); i += 2) {
        auto name = (jstring) env->GetObjectArrayElement(variables, i);
        auto value = (jstring) env->GetObjectArrayElement(variables, i + 1);
        const char *n = env->GetStringUTFChars(name, nullptr), *v = env->GetStringUTFChars(value, nullptr);
        setenv(n, v, 1);
        env->ReleaseStringUTFChars(name, n);
        env->ReleaseStringUTFChars(value, v);
    }
    const char *path = env->GetStringUTFChars(script, nullptr);
    // libuv needs the arguments next to each other in memory.
    static std::string block = std::string("node") + '\0' + path + '\0';
    env->ReleaseStringUTFChars(script, path);
    char *argv[] = {&block[0], &block[5], nullptr};
    return node::Start(2, argv);
}
