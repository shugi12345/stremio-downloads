#!/bin/bash
# Installs Stremio + Downloads for the current user (desktop Linux and Steam Deck). No root needed.
# Remove again with: ./install-linux.sh --uninstall   (your downloaded videos are kept)
set -euo pipefail
APP="${XDG_DATA_HOME:-$HOME/.local/share}/stremio-downloads"
UNIT="$HOME/.config/systemd/user/stremio-downloads.service"
DESKTOP="${XDG_DATA_HOME:-$HOME/.local/share}/applications/stremio-downloads.desktop"

if [ "${1:-}" = "--uninstall" ]; then
    systemctl --user disable --now stremio-downloads.service 2>/dev/null || true
    rm -rf "$APP" "$UNIT" "$DESKTOP"
    systemctl --user daemon-reload
    echo "Removed. Your videos are still in ~/Videos/Stremio."
    exit 0
fi

cd "$(dirname "$(readlink -f "$0")")"
if ! flatpak info com.stremio.Stremio >/dev/null 2>&1; then
    echo "Stremio isn't installed. Get it from the Discover store or run: flatpak install flathub com.stremio.Stremio"
    exit 1
fi

mkdir -p "$APP" "$(dirname "$UNIT")" "$(dirname "$DESKTOP")"
systemctl --user stop stremio-downloads.service 2>/dev/null || true
rm -rf "$APP/web"
cp -r node server.mjs update.mjs version.txt launch.sh icon.svg web "$APP/"
chmod +x "$APP/node" "$APP/launch.sh"

cat > "$UNIT" <<UNIT
[Unit]
Description=Stremio downloads

[Service]
ExecStart="$APP/node" "$APP/server.mjs"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

cat > "$DESKTOP" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Stremio + Downloads
Comment=Stremio with a Downloads section
Exec="$APP/launch.sh"
Icon=$APP/icon.svg
Categories=AudioVideo;Video;Player;
DESKTOP

systemctl --user daemon-reload
systemctl --user enable --now stremio-downloads.service
sleep 2
if ! curl -sf -o /dev/null http://127.0.0.1:11471/; then
    echo "The service didn't start. Details: journalctl --user -u stremio-downloads -n 30"
    exit 1
fi
echo "Done. Start 'Stremio + Downloads' from your app menu (it closes a regular Stremio if one is open)."
echo "Steam Deck: right-click it there and choose 'Add to Steam' to use it in Game Mode."
