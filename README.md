# Stremio downloads

Adds a download button to every stream and a Downloads page to Stremio. Videos, art and subtitles are saved, so everything plays offline. Unofficial: not made or supported by Stremio.

## Install

Get the file for your device from the [latest release](https://github.com/shugi12345/stremio-downloads/releases/latest).

| Device | Steps |
|---|---|
| Linux, Steam Deck | Install Stremio from Flathub. Unpack `stremio-downloads-linux.tar.gz` (Steam Deck: in Desktop Mode) and run `install-linux.sh`. Open **Stremio + Downloads**. For Game Mode, right-click it and choose "Add to Steam". |
| Windows | Install Stremio 5. Unzip `stremio-downloads-windows.zip` and run `install-windows.cmd`. Open **Stremio + Downloads**. |
| Mac (macOS 13.5+, Apple or Intel) | Install Stremio 5. Unpack `stremio-downloads-mac.tar.gz`. Open Terminal, type `bash` and a space, drag `install-mac.sh` into the window and press Enter. Open **Stremio + Downloads** from Launchpad or Spotlight. |
| Android 8+ | Open `stremio-downloads-android.apk` and allow installing from this source. Stremio itself isn't needed. |

Videos are saved in `Videos/Stremio` (Mac: `Movies/Stremio`). On Android they are in the app's own storage, so **uninstalling the app deletes them**.

Subtitle languages follow Settings → Player → Default and Secondary Subtitles Language.

On Linux, Windows and Mac, torrents only download while Stremio is open. On Android they continue in the background.

## Updates

The app shows a banner when there is a new version; **Update** installs it. Unfinished downloads continue afterwards. On Android, confirm the installation when asked, then open the app again.

New versions are made automatically (`.github/workflows/release.yml`). Every day, GitHub checks for a new Stremio release, puts the changes on top of it, runs the tests, tries the packages on Linux, Windows, a Mac and a virtual Android phone, and publishes only if all of that works. Otherwise it opens an issue, and the current version stays.

To publish a change of your own, raise the number in `version.txt` and push to `main`. Text for the release can go in `.github/notes/<version>.md`.

Updates are signed. The app only accepts a `latest.json` signed with the release key, and only files whose SHA-256 is in it. The key is a secret of the `release` environment, which only `main` can use, in a job that runs no code from Stremio, npm or the build.

## How it works

- `server.mjs`: local service on 127.0.0.1:11471. Serves the UI, downloads files and serves them back. Needs only Node.
- `update.mjs`: finds, checks and installs new versions.
- `stremio-web.patch`: the changes to [stremio-web](https://github.com/Stremio/stremio-web), on top of the commit named in `stremio-web.commit`. The full source is attached to each release.
- Linux, Windows and Mac start the official Stremio app with its address pointing at the service.
- `android/`: an app with the same UI and service (on nodejs-mobile), WebTorrent for torrents, and a Media3 player.

## Build

```sh
git clone https://github.com/Stremio/stremio-web ../stremio-web
git -C ../stremio-web checkout -b local-downloads "$(cat stremio-web.commit)"
git -C ../stremio-web am "$PWD/stremio-web.patch"
(cd ../stremio-web && pnpm install)
./fetch-android-tools.sh   # optional, about 6 GB, accepts the Android SDK licence
./build.sh
```

This works on Linux and in Git Bash on Windows. Node 24, Python 3 and pnpm must be installed. Without your own key in `~/.config/stremio-downloads/signing.properties` (`storeFile`, `password`), the Android app is signed with a debug key.

Tests: `node --test server.test.mjs`

## Licence

GPL-2.0, like stremio-web.
