#!/bin/bash
# Records what was built on main and publishes the release.
set -euo pipefail
cd "$(dirname "$0")/.."
cp source/version.txt source/stremio-web.commit source/stremio-web.patch .
[ "$(cat version.txt)" = "$VERSION" ]
if ! git diff --quiet; then
    git config user.name 'github-actions[bot]'
    git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
    git commit -qm "$VERSION: Stremio $STREMIO" version.txt stremio-web.commit stremio-web.patch
    git push -q origin HEAD:main
    notes="Now with Stremio $STREMIO."
elif [ -f ".github/notes/$VERSION.md" ]; then
    notes=$(cat ".github/notes/$VERSION.md")
else
    notes="Fixes and improvements. Based on Stremio $STREMIO."
fi
gh release create "v$VERSION" dist/*.* --target "$(git rev-parse HEAD)" --title "v$VERSION" --notes "$notes"
