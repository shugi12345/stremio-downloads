#!/bin/bash
# Builds the Android app into ../dist/. Needs ../../stremio-web/build (see ../build.sh) and the tools from ../fetch-android-tools.sh.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
T="$(readlink -f ../.tools)"
export JAVA_HOME="$T/jdk" ANDROID_HOME="$T/sdk" PATH="$T/jdk/bin:$PATH"
unset ANDROID_SDK_ROOT # may name another SDK, and Gradle refuses two
[[ $(uname -s) == MINGW* || $(uname -s) == MSYS* ]] || export PATH="$T/node/bin:$PATH"
A=app/src/main/assets
[ node/node_modules/.package-lock.json -nt node/package-lock.json ] || (cd node && npm ci --ignore-scripts --no-audit --no-fund && node node_modules/esbuild/install.js)
rm -rf $A && mkdir -p $A/node
(cd node && npm run -s build)
# Node on Android has no Unicode data: a regular expression with \p{...} stops the app from starting.
if grep -nE '^[^/]*/.*\\p\{' $A/node/main.mjs; then echo "Unsupported on Android, see above"; exit 1; fi
cp -r ../../stremio-web/build $A/web
cp ../version.txt $A/node/
rm -rf $A/web/screenshots $A/web/.well-known $A/web/images/splash $A/web/service-worker.js $A/web/workbox-*.js
"$T"/gradle/gradle-*/bin/gradle --console=plain -q :app:assembleRelease
mkdir -p ../dist && cp app/build/outputs/apk/release/app-release.apk ../dist/stremio-downloads-android.apk
ls -lh ../dist/stremio-downloads-android.apk
