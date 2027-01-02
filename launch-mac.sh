#!/bin/bash
# Only a Stremio started with our address shows the downloads, and a running one ignores it. So close a
# regular Stremio first; if ours is already open, just bring it to the front.
URL=http://127.0.0.1:11471/
STREMIO=/Applications/Stremio.app
[ -d "$STREMIO" ] || STREMIO=$HOME/Applications/Stremio.app
if [ ! -d "$STREMIO" ]; then
    osascript -e 'display alert "Stremio was not found" message "Install Stremio 5 from stremio.com/downloads, then open this again."'
    exit 1
fi
if ! pgrep -u "$UID" -f -- "^$STREMIO/Contents/MacOS/.*--webui-url=$URL" >/dev/null; then
    # Includes the streaming server inside it, which would otherwise be in the way of the new one.
    pkill -u "$UID" -f -- "^$STREMIO/Contents/MacOS/"
    for _ in $(seq 25); do
        pgrep -u "$UID" -f -- "^$STREMIO/Contents/MacOS/" >/dev/null || break
        sleep 0.2
    done
fi
exec open -a "$STREMIO" --args "--webui-url=$URL"
