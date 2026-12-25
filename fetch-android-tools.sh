#!/bin/bash
# Downloads everything needed to build the Android app into .tools/ (about 6 GB). Works on Linux and in Git Bash on Windows.
# Running it means you accept the Android SDK licence: https://developer.android.com/studio/terms
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"; mkdir -p .tools/dl; cd .tools
case "$(uname -s)" in
    MINGW*|MSYS*) OS=windows SDK_OS=win BAT=.bat ;;
    *) OS=linux SDK_OS=linux BAT= ;;
esac
get() { curl -fL --retry 3 -sS -o "$1" "$2"; }

jdk() {
    get dl/jdk "https://api.adoptium.net/v3/binary/latest/21/ga/$OS/x64/jdk/hotspot/normal/eclipse"
    rm -rf jdk dl/jdk.d; mkdir -p dl/jdk.d
    if [ $OS = windows ]; then unzip -qo dl/jdk -d dl/jdk.d; else tar xzf dl/jdk -C dl/jdk.d; fi
    mv dl/jdk.d/* jdk
}
node_mobile() {
    get dl/node.zip https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v18.20.4/nodejs-mobile-v18.20.4-android.zip
    unzip -qo dl/node.zip -d nodejs-mobile
}
gradle() {
    get dl/gradle.zip https://services.gradle.org/distributions/gradle-9.6.0-bin.zip
    echo "$(curl -sfL https://services.gradle.org/distributions/gradle-9.6.0-bin.zip.sha256)  dl/gradle.zip" | sha256sum -c --quiet
    unzip -qo dl/gradle.zip -d gradle
}
sdk() {
    local name
    name=$(curl -sf https://dl.google.com/android/repository/repository2-3.xml | grep -oE "commandlinetools-$SDK_OS-[0-9]+_latest.zip" | sort -V | tail -1)
    get dl/cmd.zip "https://dl.google.com/android/repository/$name"
    mkdir -p sdk/cmdline-tools; unzip -qo dl/cmd.zip -d sdk/cmdline-tools
    rm -rf sdk/cmdline-tools/latest; mv sdk/cmdline-tools/cmdline-tools sdk/cmdline-tools/latest
}
pids=()
for part in jdk node_mobile gradle sdk; do $part & pids+=($!); done
for pid in "${pids[@]}"; do wait "$pid"; done

export JAVA_HOME=$PWD/jdk
manager() { "sdk/cmdline-tools/latest/bin/sdkmanager$BAT" --sdk_root="$(cygpath -m "$PWD/sdk" 2>/dev/null || echo "$PWD/sdk")" "$@"; }
(yes || true) | manager --licenses >/dev/null
# From a file, because Windows batch files split arguments at the semicolons.
printf '%s\n' "platform-tools" "platforms;android-36" "build-tools;36.0.0" "ndk;29.0.14206865" "cmake;3.31.6" > dl/packages
manager --package_file=dl/packages
rm -rf dl
