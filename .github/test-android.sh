#!/bin/bash
# Starts the app on a virtual phone and opens the Downloads page.
set -euo pipefail
cd "$(dirname "$0")/.."; . .github/test-lib.sh
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm.rules >/dev/null
sudo udevadm control --reload-rules; sudo udevadm trigger --name-match=kvm
B=$ANDROID_HOME/cmdline-tools/latest/bin IMAGE="system-images;android-35;google_apis;x86_64"
export PATH="$ANDROID_HOME/platform-tools:$PATH" ANDROID_AVD_HOME="$PWD/avd"
mkdir -p "$ANDROID_AVD_HOME"
(yes || true) | "$B/sdkmanager" --licenses >/dev/null
"$B/sdkmanager" emulator platform-tools "$IMAGE" >/dev/null
echo no | "$B/avdmanager" create avd -n phone -k "$IMAGE" -d pixel_5 >/dev/null
"$ANDROID_HOME/emulator/emulator" -avd phone -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect > emulator.log 2>&1 &
booted() { [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
wait_for 300 "the phone has started" booted || { tail -30 emulator.log; exit 1; }

adb install -g dist/stremio-downloads-android.apk
adb forward tcp:11471 tcp:11471
adb shell am start -n io.github.stremiodownloads/.MainActivity
trap 'adb exec-out screencap -p > screen.png; adb logcat -d | grep -E " nodejs |StremioNode|FATAL EXCEPTION|AndroidRuntime" | tail -40' EXIT
wait_for 120 "the page and the downloads list" page
is_version "$VERSION"

screen() { adb shell uiautomator dump /sdcard/u.xml >/dev/null 2>&1; adb shell cat /sdcard/u.xml 2>/dev/null; }
shows() { screen | grep -F "\"$1" >/dev/null; }
wait_for 120 "the Downloads button" shows Downloads
adb exec-out screencap -p > screen-start.png
read -r x1 y1 x2 y2 <<< "$(screen | grep -oE '<node[^>]*(text|content-desc)="Downloads"[^>]*' | head -1 | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | tr '\n' ' ')"
adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
wait_for 60 "the Downloads page" shows "Nothing here yet." || { screen | grep -oE 'text="[^"]+"' | sort -u | head -40; exit 1; }
