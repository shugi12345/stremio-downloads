#!/bin/bash
# Downloads everything needed to build the Android app into .tools/ (about 6 GB).
# Running it means you accept the Android SDK licence: https://developer.android.com/studio/terms
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"; mkdir -p .tools/dl; cd .tools
curl -sfL -o dl/jdk.tgz "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse"; mkdir -p jdk; tar xzf dl/jdk.tgz -C jdk --strip-components=1
curl -sfL -o dl/node.zip https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v18.20.4/nodejs-mobile-v18.20.4-android.zip; unzip -qo dl/node.zip -d nodejs-mobile
curl -sfL -o dl/gradle.zip https://services.gradle.org/distributions/gradle-9.6.0-bin.zip; unzip -qo dl/gradle.zip -d gradle
C=$(curl -s https://dl.google.com/android/repository/repository2-3.xml | grep -oE 'commandlinetools-linux-[0-9]+_latest.zip' | sort -V | tail -1)
curl -sf -o dl/cmd.zip "https://dl.google.com/android/repository/$C"; mkdir -p sdk/cmdline-tools; unzip -qo dl/cmd.zip -d sdk/cmdline-tools; rm -rf sdk/cmdline-tools/latest; mv sdk/cmdline-tools/cmdline-tools sdk/cmdline-tools/latest
export JAVA_HOME=$PWD/jdk
(yes || true) | sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root="$PWD/sdk" --licenses >/dev/null
sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root="$PWD/sdk" "platform-tools" "platforms;android-36" "build-tools;36.0.0" "ndk;29.0.14206865" "cmake;3.31.6"
rm -rf dl
