#!/bin/bash
# Builds the web UI (../stremio-web) and all packages in dist/. SKIP_UI=1 reuses the last UI build.
# Works on Linux and in Git Bash on Windows (with Node and Python installed).
# The Android app needs ./fetch-android-tools.sh once; without it that package is skipped.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
if [[ $(uname -s) == MINGW* || $(uname -s) == MSYS* ]]; then
    # This computer's own Node does the building. The Linux one only goes into the Linux package.
    PYTHON=python
    if [ ! -f .tools/node/version ]; then
        V=$(curl -sf https://nodejs.org/dist/index.json | python -c "import json,sys; print(next(r['version'] for r in json.load(sys.stdin) if r['version'].startswith('v24.')))" | tr -d '\r')
        mkdir -p .tools/node/bin
        curl -sf -o .tools/node.tar.gz "https://nodejs.org/dist/$V/node-$V-linux-x64.tar.gz"
        echo "$(curl -sf "https://nodejs.org/dist/$V/SHASUMS256.txt" | awk -v f="node-$V-linux-x64.tar.gz" '$2 == f { print $1 }')  .tools/node.tar.gz" | sha256sum -c --quiet
        tar xzOf .tools/node.tar.gz "node-$V-linux-x64/bin/node" > .tools/node/bin/node
        rm .tools/node.tar.gz
        echo "$V" > .tools/node/version
    fi
    V=$(cat .tools/node/version)
else
    PYTHON=python3
    export PATH="$PWD/.tools/node/bin:$PATH"
    V=$(node -v)
fi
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
# Windows has no executable bit, so set it here.
(cd dist && P=stremio-downloads-linux && RUN="$P/node $P/install-linux.sh $P/launch.sh" && rm -f $P.tar &&
    tar --owner=0 --group=0 --mode=u=rwX,go=rX $(printf -- '--exclude=%s ' $RUN) -cf $P.tar $P && tar --owner=0 --group=0 --mode=755 -rf $P.tar $RUN && gzip -f $P.tar)
(cd dist && $PYTHON -m zipfile -c stremio-downloads-windows.zip stremio-downloads-windows)
git -C ../stremio-web archive --prefix=stremio-web/ -o "$PWD/dist/stremio-web-source.tar.gz" local-downloads
if [ -d .tools/sdk ]; then ./android/build.sh; fi
ls -lh dist/*.*
