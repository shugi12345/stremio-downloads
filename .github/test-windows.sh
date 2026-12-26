#!/bin/bash
# Installs the Windows package, then lets the installed version replace itself the way an update does.
set -euo pipefail
cd "$(dirname "$0")/.."; . .github/test-lib.sh
L=$(cygpath "$LOCALAPPDATA")
mkdir -p "$L/Programs/Stremio"; cp /c/Windows/System32/whoami.exe "$L/Programs/Stremio/stremio-shell-ng.exe" # Stremio itself isn't needed here
/c/Windows/System32/tar.exe -xf dist/stremio-downloads-windows.zip -C "$RUNNER_TEMP"
powershell -NoProfile -ExecutionPolicy Bypass -File "$RUNNER_TEMP\\stremio-downloads-windows\\install-windows.ps1"
wait_for 20 "the page and the downloads list" page
is_version "$VERSION"

APP=$L/StremioDownloads
echo 0.0.1 > "$APP/version.txt"
taskkill //F //IM node.exe >/dev/null; sleep 1
wscript "$(cygpath -w "$APP/start.vbs")"
wait_for 20 "an old version is running" is_version 0.0.1
mkdir -p "$APP/update"; cp dist/stremio-downloads-windows.zip "$APP/update/"
# With the installed node.exe, which the installer stops and replaces.
cat > "$RUNNER_TEMP/update.mjs" <<JS
import { pathToFileURL } from 'node:url';
const app = process.env.LOCALAPPDATA + '\\\\StremioDownloads\\\\';
const { installPackage } = await import(pathToFileURL(app + 'update.mjs'));
await installPackage(app + 'update\\\\stremio-downloads-windows.zip');
setInterval(() => {}, 1000);
JS
"$APP/node.exe" "$(cygpath -w "$RUNNER_TEMP/update.mjs")" || true
wait_for 60 "it replaced itself with $VERSION" is_version "$VERSION"
wait_for 20 "the page after the update" page
