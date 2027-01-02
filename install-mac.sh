#!/bin/bash
# Installs Stremio + Downloads for the current user (macOS 13.5 or newer). No administrator rights needed.
# Remove again with: bash install-mac.sh --uninstall   (your downloaded videos are kept)
set -euo pipefail
NAME=io.github.stremiodownloads
APP="$HOME/Library/Application Support/stremio-downloads"
AGENT="$HOME/Library/LaunchAgents/$NAME.plist"
LOG="$HOME/Library/Logs/stremio-downloads.log"
LAUNCHER="$HOME/Applications/Stremio + Downloads.app"

stop_service() {
    launchctl bootout "gui/$UID/$NAME" 2>/dev/null || true
    # It saves its progress first, and can't be started again before it is gone.
    for _ in $(seq 100); do
        launchctl print "gui/$UID/$NAME" >/dev/null 2>&1 || break
        sleep 0.2
    done
}

if [ "${1:-}" = "--uninstall" ]; then
    stop_service
    rm -rf "$APP" "$AGENT" "$LOG" "$LAUNCHER"
    echo "Removed. Your videos are still in Movies/Stremio."
    exit 0
fi

cd "$(dirname "$0")"
STREMIO=/Applications/Stremio.app
[ -d "$STREMIO" ] || STREMIO=$HOME/Applications/Stremio.app
VERSION=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$STREMIO/Contents/Info.plist" 2>/dev/null || echo 0)
if [ "${VERSION%%.*}" -lt 5 ]; then
    echo "Stremio 5 was not found. Install it from https://www.stremio.com/downloads and run this again."
    exit 1
fi
# Also right when this Terminal itself runs under Rosetta.
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then ARCH=arm64; else ARCH=x64; fi
if ! "./node-$ARCH" --version >/dev/null 2>&1; then
    xattr -d com.apple.quarantine "./node-$ARCH" 2>/dev/null || true
    "./node-$ARCH" --version >/dev/null || { echo "This needs macOS 13.5 or newer."; exit 1; }
fi

stop_service
mkdir -p "$APP" "$(dirname "$AGENT")" "$(dirname "$LOG")"
# Removed first: macOS refuses to run a signed program that was overwritten in place.
rm -rf "$APP/web" "$APP/node"
cp "node-$ARCH" "$APP/node"
cp -R server.mjs update.mjs version.txt web "$APP/"
chmod +x "$APP/node"

rm -rf "$LAUNCHER"
mkdir -p "$LAUNCHER/Contents/MacOS" "$LAUNCHER/Contents/Resources"
cp launch-mac.sh "$LAUNCHER/Contents/MacOS/launch"
chmod +x "$LAUNCHER/Contents/MacOS/launch"
cp icon.icns "$LAUNCHER/Contents/Resources/"
# The architectures keep macOS from asking to install Rosetta for a script.
cat > "$LAUNCHER/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>$NAME.launcher</string>
    <key>CFBundleName</key><string>Stremio + Downloads</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleExecutable</key><string>launch</string>
    <key>CFBundleIconFile</key><string>icon</string>
    <key>CFBundleShortVersionString</key><string>$(cat version.txt)</string>
    <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
    <key>LSUIElement</key><true/>
</dict></plist>
PLIST
# What was copied still carries the browser's "downloaded" mark, which would block the service.
xattr -dr com.apple.quarantine "$APP" "$LAUNCHER" 2>/dev/null || true

cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>Label</key><string>$NAME</string>
    <key>ProgramArguments</key><array><string>$APP/node</string><string>$APP/server.mjs</string></array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
    <key>ThrottleInterval</key><integer>5</integer>
    <key>ProcessType</key><string>Interactive</string>
    <key>StandardOutPath</key><string>$LOG</string>
    <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST
launchctl enable "gui/$UID/$NAME"
launchctl bootstrap "gui/$UID" "$AGENT"
for _ in $(seq 20); do
    if curl -sf -o /dev/null http://127.0.0.1:11471/; then
        echo "Done. Open 'Stremio + Downloads' from Launchpad or Spotlight (it closes a regular Stremio if one is open)."
        exit 0
    fi
    sleep 1
done
echo "The service didn't start. Details: $LOG"
exit 1
