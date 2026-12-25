#!/bin/bash
# Only one Stremio can run at a time, and a running one ignores --url. So close a regular
# Stremio first; if ours is already open, just bring it to the front.
URL=http://127.0.0.1:11471/
if ! pgrep -u "$(id -u)" -f -- "stremio --url $URL" >/dev/null; then
    flatpak kill com.stremio.Stremio 2>/dev/null
    for _ in $(seq 25); do
        flatpak ps --columns=application | grep -q '^com\.stremio\.Stremio' || break
        sleep 0.2
    done
fi
exec flatpak run com.stremio.Stremio --url "$URL"
