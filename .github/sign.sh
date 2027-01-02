#!/bin/bash
# Signs the Android app and the list of files (latest.json) with the release key. Needs KEY (base64 of the .p12) and PASSWORD.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
P12=$(mktemp) PEM=$(mktemp)
trap 'rm -f "$P12" "$PEM"' EXIT
base64 -d <<< "$KEY" > "$P12"; unset KEY
CERTIFICATE=c2d1a8b37a80a9d36e7ca7a2e93f4c722facea8c5effa0ec20eb14aa78941985 # of every version so far: Android refuses updates signed with another

T=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
APK=dist/stremio-downloads-android.apk
"$T/apksigner" sign --ks "$P12" --ks-type PKCS12 --ks-key-alias release --ks-pass env:PASSWORD "$APK"
rm -f "$APK.idsig"
"$T/apksigner" verify --print-certs "$APK" | tee /dev/stderr | grep -q "certificate SHA-256 digest: $CERTIFICATE"
IFS=. read -r a b c <<< "$VERSION"
"$T/aapt2" dump badging "$APK" | grep -q "package: name='io.github.stremiodownloads' versionCode='$((a * 10000 + b * 100 + c))' versionName='$VERSION'"

python3 -I - <<'PY'
import hashlib, json, os
files = {}
for platform, name in {'android': 'stremio-downloads-android.apk', 'linux': 'stremio-downloads-linux.tar.gz', 'mac': 'stremio-downloads-mac.tar.gz', 'windows': 'stremio-downloads-windows.zip'}.items():
    data = open(f'dist/{name}', 'rb').read()
    files[platform] = {'name': name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
json.dump({'version': os.environ['VERSION'], 'stremio': os.environ['STREMIO'], 'files': files}, open('dist/latest.json', 'w'), indent=1)
PY
openssl pkcs12 -in "$P12" -passin env:PASSWORD -nocerts -nodes -out "$PEM"
openssl dgst -sha256 -sign "$PEM" -out dist/latest.json.sig dist/latest.json
# The app must accept it.
sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p' update.mjs | sed 's/.*`-----BEGIN/-----BEGIN/; s/-----`;/-----/' > "$PEM"
openssl dgst -sha256 -verify "$PEM" -signature dist/latest.json.sig dist/latest.json
