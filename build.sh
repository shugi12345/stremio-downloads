#!/bin/bash
# Builds the web UI (../stremio-web) and all packages in dist/. SKIP_UI=1 reuses the last UI build.
# The Android app needs ./fetch-android-tools.sh once; without it that package is skipped.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
export PATH="$PWD/.tools/node/bin:$PATH"
V=$(node -v)
[ -n "${SKIP_UI:-}" ] || (cd ../stremio-web && SERVICE_WORKER_DISABLED=true npx webpack --mode production --no-devtool | grep -E "ERROR|compiled")

if [ ! -f ".tools/node-$V.exe" ]; then
    curl -sf -o .tools/node.exe.tmp "https://nodejs.org/dist/$V/win-x64/node.exe"
    echo "$(curl -sf "https://nodejs.org/dist/$V/SHASUMS256.txt" | awk '$2 == "win-x64/node.exe" { print $1 }')  .tools/node.exe.tmp" | sha256sum -c --quiet
    mv .tools/node.exe.tmp ".tools/node-$V.exe"
fi

rm -rf dist
L=dist/stremio-downloads-linux W=dist/stremio-downloads-windows
mkdir -p $L $W
cp .tools/node/bin/node install-linux.sh launch.sh icon.svg $L/
cp ".tools/node-$V.exe" $W/node.exe
cp install-windows.ps1 install-windows.cmd icon.ico $W/
for d in $L $W; do cp server.mjs $d/; cp -r ../stremio-web/build $d/web; done
(cd dist && tar --owner=0 --group=0 -czf stremio-downloads-linux.tar.gz stremio-downloads-linux & cd dist && python3 -m zipfile -c stremio-downloads-windows.zip stremio-downloads-windows & wait)
git -C ../stremio-web archive --prefix=stremio-web/ -o "$PWD/dist/stremio-web-source.tar.gz" local-downloads
if [ -d .tools/sdk ]; then ./android/build.sh; fi
ls -lh dist/*.*
