#!/bin/bash
# Installs the Linux package, then lets the installed version replace itself the way an update does.
set -euo pipefail
cd "$(dirname "$0")/.."; . .github/test-lib.sh
sudo loginctl enable-linger "$USER"
export XDG_RUNTIME_DIR=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus
printf '#!/bin/sh\nexit 0\n' | sudo tee /usr/local/bin/flatpak >/dev/null; sudo chmod +x /usr/local/bin/flatpak # Stremio itself isn't needed here
tar xzf dist/stremio-downloads-linux.tar.gz -C "$RUNNER_TEMP"
"$RUNNER_TEMP/stremio-downloads-linux/install-linux.sh"
wait_for 20 "the page and the downloads list" page
is_version "$VERSION"

APP=$HOME/.local/share/stremio-downloads
echo 0.0.1 > "$APP/version.txt"; systemctl --user restart stremio-downloads
wait_for 20 "an old version is running" is_version 0.0.1
mkdir -p "$APP/update"; cp dist/stremio-downloads-linux.tar.gz "$APP/update/"
# Inside the service, because the installer stops everything that belongs to it.
"$APP/node" --input-type=module -e "const { installPackage } = await import('$APP/update.mjs'); await installPackage('$APP/update/stremio-downloads-linux.tar.gz');"
wait_for 60 "it replaced itself with $VERSION" is_version "$VERSION"
wait_for 20 "the page after the update" page
