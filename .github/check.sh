#!/bin/bash
# Decides whether to build a release, and on top of which Stremio commit. Prints the job's outputs.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(cat version.txt) base=$(cat stremio-web.commit)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $base =~ ^[0-9a-f]{40}$ ]]
released=$(gh api "repos/$GITHUB_REPOSITORY/releases" --paginate --jq '.[].tag_name' | grep -cxF "v$version" || true)
tag=$(gh api repos/Stremio/stremio-web/releases/latest --jq .tag_name)
[[ $tag =~ ^v[0-9.]+$ ]]
commit=$(gh api "repos/Stremio/stremio-web/commits/$tag" --jq .sha)
[[ $commit =~ ^[0-9a-f]{40}$ ]]
release=false
[ "$released" != 0 ] || release=true
# "ahead" and "identical" mean that our base already contains Stremio's latest release.
case $(gh api "repos/Stremio/stremio-web/compare/$commit...$base" --jq .status) in
    ahead|identical) ;;
    *)
        base=$commit release=true
        [ "$released" = 0 ] || version="${version%.*}.$((${version##*.} + 1))"
        ;;
esac
printf '%s\n' "release=$release" "version=$version" "base=$base" "stremio=${tag#v}" | tee /dev/stderr
