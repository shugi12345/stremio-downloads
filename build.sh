#!/bin/bash
# Builds the web UI (../stremio-web) and all packages in dist/. SKIP_UI=1 reuses the last UI build.
# Works on Linux and in Git Bash on Windows (with Node and Python installed).
# The Android app needs ./fetch-android-tools.sh once; without it that package is skipped.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
# The Node that goes into the Linux package.
if [ ! -f .tools/node/version ]; then
    V=$(curl -sf https://nodejs.org/dist/index.json | grep -oE '"version":"v24[^"]*"' | head -1 | cut -d'"' -f4)
    mkdir -p .tools/node/bin
    curl -sf -o .tools/node.tar.gz "https://nodejs.org/dist/$V/node-$V-linux-x64.tar.gz"
    echo "$(curl -sf "https://nodejs.org/dist/$V/SHASUMS256.txt" | awk -v f="node-$V-linux-x64.tar.gz" '$2 == f { print $1 }')  .tools/node.tar.gz" | sha256sum -c --quiet
    tar xzOf .tools/node.tar.gz "node-$V-linux-x64/bin/node" > .tools/node/bin/node
    chmod +x .tools/node/bin/node
    rm .tools/node.tar.gz
    echo "$V" > .tools/node/version
fi
V=$(cat .tools/node/version)
if [[ $(uname -s) == MINGW* || $(uname -s) == MSYS* ]]; then
    PYTHON=python # and this computer's own Node does the building
else
    PYTHON=python3
    export PATH="$PWD/.tools/node/bin:$PATH"
fi
[ -n "${SKIP_UI:-}" ] || (cd ../stremio-web && SERVICE_WORKER_DISABLED=true npx webpack --mode production --no-devtool | grep -E "ERROR|compiled")

if [ ! -f ".tools/node-$V.exe" ]; then
    curl -sf -o .tools/node.exe.tmp "https://nodejs.org/dist/$V/win-x64/node.exe"
    echo "$(curl -sf "https://nodejs.org/dist/$V/SHASUMS256.txt" | awk '$2 == "win-x64/node.exe" { print $1 }')  .tools/node.exe.tmp" | sha256sum -c --quiet
    mv .tools/node.exe.tmp ".tools/node-$V.exe"
fi
for A in arm64 x64; do
    [ -f ".tools/node-$V-mac-$A" ] && continue
    F=node-$V-darwin-$A
    curl -sf -o .tools/node.tar.gz "https://nodejs.org/dist/$V/$F.tar.gz"
    echo "$(curl -sf "https://nodejs.org/dist/$V/SHASUMS256.txt" | awk -v f="$F.tar.gz" '$2 == f { print $1 }')  .tools/node.tar.gz" | sha256sum -c --quiet
    tar xzOf .tools/node.tar.gz "$F/bin/node" > .tools/node.mac.tmp
    mv .tools/node.mac.tmp ".tools/node-$V-mac-$A"
    rm .tools/node.tar.gz
done

rm -rf dist
L=dist/stremio-downloads-linux W=dist/stremio-downloads-windows M=dist/stremio-downloads-mac
mkdir -p $L $W $M
cp .tools/node/bin/node install-linux.sh launch.sh icon.svg $L/
cp ".tools/node-$V.exe" $W/node.exe
cp install-windows.ps1 install-windows.cmd icon.ico $W/
for A in arm64 x64; do cp ".tools/node-$V-mac-$A" $M/node-$A; done
cp install-mac.sh launch-mac.sh icon.icns $M/
for d in $L $W $M; do cp server.mjs update.mjs version.txt $d/; cp -r ../stremio-web/build $d/web; done
# Windows has no executable bit, so set it here.
pack() { # package, its executable files...
    local P=$1 RUN=() f; shift
    for f in "$@"; do RUN+=("$P/$f"); done
    (cd dist && tar --owner=0 --group=0 --mode=u=rwX,go=rX "${RUN[@]/#/--exclude=}" -cf $P.tar $P &&
        tar --owner=0 --group=0 --mode=755 -rf $P.tar "${RUN[@]}" && gzip -f $P.tar)
}
pack stremio-downloads-linux node install-linux.sh launch.sh
pack stremio-downloads-mac node-arm64 node-x64 install-mac.sh launch-mac.sh
(cd dist && $PYTHON -m zipfile -c stremio-downloads-windows.zip stremio-downloads-windows)
git -C ../stremio-web archive --prefix=stremio-web/ -o "$PWD/dist/stremio-web-source.tar.gz" local-downloads
if [ -d .tools/sdk ]; then ./android/build.sh; fi
ls -lh dist/*.*
