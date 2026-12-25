#!/bin/bash
# Builds the Android app into ../dist/. Needs ../../stremio-web/build (see ../build.sh) and the tools from ../fetch-android-tools.sh.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
T="$(readlink -f ../.tools)"
export JAVA_HOME="$T/jdk" ANDROID_HOME="$T/sdk" PATH="$T/node/bin:$T/jdk/bin:$PATH"
A=app/src/main/assets
[ -d node/node_modules ] || (cd node && npm ci --ignore-scripts --no-audit --no-fund && node node_modules/esbuild/install.js)
rm -rf $A && mkdir -p $A/node
(cd node && npm run -s build)
cp -r ../../stremio-web/build $A/web
rm -rf $A/web/screenshots $A/web/.well-known $A/web/images/splash $A/web/service-worker.js $A/web/workbox-*.js
"$T"/gradle/gradle-*/bin/gradle --console=plain -q :app:assembleRelease
mkdir -p ../dist && cp app/build/outputs/apk/release/app-release.apk ../dist/stremio-downloads-android.apk
ls -lh ../dist/stremio-downloads-android.apk
