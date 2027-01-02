#!/bin/bash
# Installs the Mac package, opens it, then lets the installed version replace itself the way an update does.
set -euo pipefail
cd "$(dirname "$0")/.."; . .github/test-lib.sh
LOG=$HOME/Library/Logs/stremio-downloads.log
trap 'cat "$LOG"' ERR
S=/Applications/Stremio.app/Contents
if [ ! -d "$S" ]; then # Stremio itself isn't needed here: this one only writes down how it was started
    mkdir -p "$S/MacOS"
    printf '#!/bin/sh\necho "$@" > /tmp/stremio-arguments\nsleep 5\n' > "$S/MacOS/Stremio"; chmod +x "$S/MacOS/Stremio"
    plutil -create xml1 "$S/Info.plist"
    for pair in CFBundleShortVersionString=5.0.0 CFBundleExecutable=Stremio CFBundleIdentifier=test.stremio CFBundlePackageType=APPL; do
        plutil -insert "${pair%%=*}" -string "${pair#*=}" "$S/Info.plist"
    done
    STUB=1
fi
tar xzf dist/stremio-downloads-mac.tar.gz -C "$RUNNER_TEMP"
xattr -w com.apple.quarantine '0081;00000000;Safari;' "$RUNNER_TEMP"/stremio-downloads-mac/node-* # as if it came from a browser
bash "$RUNNER_TEMP/stremio-downloads-mac/install-mac.sh"
wait_for 20 "the page and the downloads list" page
is_version "$VERSION"
if [ -n "${STUB:-}" ]; then
    open "$HOME/Applications/Stremio + Downloads.app"
    wait_for 30 "it opens Stremio with our page" grep -qxF -- "--webui-url=$API/" /tmp/stremio-arguments
fi

APP="$HOME/Library/Application Support/stremio-downloads" SERVICE=gui/$UID/io.github.stremiodownloads
echo 0.0.1 > "$APP/version.txt"
mkdir -p "$APP/update.test"; cp dist/stremio-downloads-mac.tar.gz "$APP/update.test/"
# The service itself starts the installer, which has to survive that the service is stopped.
cat >> "$APP/server.mjs" <<'JS'
setTimeout(async () => (await import('./update.mjs')).installPackage(path.join(HERE, 'update.test', 'stremio-downloads-mac.tar.gz')), 8000);
JS
launchctl kickstart -k "$SERVICE"
wait_for 20 "an old version is running" is_version 0.0.1
wait_for 90 "it replaced itself with $VERSION" is_version "$VERSION"
wait_for 20 "the page after the update" page

bash "$RUNNER_TEMP/stremio-downloads-mac/install-mac.sh" --uninstall
[ ! -e "$APP" ] && ! curl -s -o /dev/null $API/
echo "OK: uninstalled"
