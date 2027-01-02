// Finds, downloads and installs new versions of this app. Only files signed with the release key are accepted.
import { spawn, execFile } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const RELEASES = 'https://github.com/shugi12345/stremio-downloads/releases';
// The public half of the key that also signs the Android app.
const KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAoBlLubWUr4EfQbAvI7Oy
HFOvcyCsKAZkNh6uFAwbuqFS9h+Ls1FtnfNe196B1TDwzsP5nm3Fxlm0NCQUpo0M
q6CbC1FMz9piMCw2Ulzdy0+J+Mebx02MsCFs/XC8Ue9LBKLmZxNrQWmU4gAxuIct
DbQpC8fHy425gQ7v3M2H5QrKsjrBbrur3bHU7mc6dA7BSOO8yUYeomfpbTCX+1Vh
mIXuEjVcAbfsH56BTJoVKzbAnlAsJwBC/rSIbDRXyx8Nivmzx14AyWZ9f1wYdwFz
w/1LRmS2JDOVkfrNxmzaUhLrwkyFqgGnVRJ89OFmOKlWLRM5Jykjy9PpuZl7Gc97
4BOQouftSv3UN220oLdy8W5I8LckY2CrkqywS0Xwu7WREcGSI0eLx0srzqbXOL/Z
qwmSGF05QnRgWF3fk4TxvBpnxd15mHypckEndPj9m74lGdreBki6lUwZUs0Y8G/H
JEGSeMZZRneTOLrK6jGp7EMnUxYtr1TOahy9W3GPjuBXAgMBAAE=
-----END PUBLIC KEY-----`;
const CHECK_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;

export const isNewer = (version, than) => {
    const [a, b] = [version, than].map((text) => text.split('.').map(Number));
    const index = a.findIndex((part, position) => part !== b[position]);
    return index >= 0 && a[index] > b[index];
};

/** Runs the installer from a downloaded package. It replaces this program, so it has to outlive it. */
export const installPackage = async (file) => {
    const dir = path.dirname(file);
    if (process.platform === 'win32') {
        const system = path.join(process.env.SystemRoot, 'System32');
        await promisify(execFile)(path.join(system, 'tar.exe'), ['-xf', file, '-C', dir], { windowsHide: true });
        const script = path.join(dir, 'stremio-downloads-windows', 'install-windows.ps1');
        const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        // wscript keeps the console window hidden. UTF-16, so folder names in any language work.
        const run = path.join(dir, 'install.vbs');
        await fsp.writeFile(run, `\ufeffCreateObject("WScript.Shell").Run """${powershell}"" -NoProfile -ExecutionPolicy Bypass -File ""${script}""", 0, False\r\n`, 'utf16le');
        spawn(path.join(system, 'wscript.exe'), [run], { cwd: system, detached: true, stdio: 'ignore' }).unref();
        return;
    }
    await promisify(execFile)('tar', ['-xzf', file, '-C', dir]);
    if (process.platform === 'darwin') {
        // Detached: launchd ends everything in the service's own process group when the installer stops it.
        spawn('/bin/bash', [path.join(dir, 'stremio-downloads-mac', 'install-mac.sh')], { detached: true, stdio: 'ignore' }).unref();
        return;
    }
    // A unit of its own: the installer stops this service, which also ends everything the service started.
    await promisify(execFile)('systemd-run', ['--user', '--collect', '--quiet', 'bash', path.join(dir, 'stremio-downloads-linux', 'install-linux.sh')]);
};

/** platform: which file of a release is ours. install: null when the page does it (Android). */
export default ({ version, platform, dir, install = installPackage, releases = RELEASES, key = KEY }) => {
    let latest = null;
    let next = 0;
    let checking = null;
    let status = 'idle'; // idle, downloading, ready (Android), installing, error
    let error = null;
    let downloaded = 0;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); // left over from the previous update

    const get = async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error(`${response.status} for ${url}`);
        return Buffer.from(await response.arrayBuffer());
    };
    const check = async () => {
        next = Date.now() + RETRY_MS;
        const [data, signature] = await Promise.all(['latest.json', 'latest.json.sig'].map((name) => get(`${releases}/latest/download/${name}`)));
        if (!verify('sha256', data, key, signature)) throw new Error('latest.json has a wrong signature');
        const found = JSON.parse(data);
        latest = found.files[platform] && isNewer(found.version, version) ? found : null;
        next = Date.now() + CHECK_MS;
    };
    const download = async () => {
        const { name, size, sha256 } = latest.files[platform];
        await fsp.rm(dir, { recursive: true, force: true });
        await fsp.mkdir(dir, { recursive: true });
        const response = await fetch(`${releases}/download/v${latest.version}/${name}`);
        if (!response.ok) throw new Error(`The download failed (${response.status})`);
        const hash = createHash('sha256');
        const file = path.join(dir, name);
        await pipeline(Readable.fromWeb(response.body), new Transform({
            transform(chunk, _, done) {
                downloaded += chunk.length;
                hash.update(chunk);
                done(downloaded > size ? new Error('The file is too large') : null, chunk);
            },
        }), fs.createWriteStream(file));
        if (hash.digest('hex') !== sha256) {
            await fsp.rm(file, { force: true });
            throw new Error('The file is damaged');
        }
        return file;
    };
    const fail = (reason) => {
        console.error('update:', reason);
        status = 'error';
        error = String(reason.message ?? reason);
    };

    return {
        async state() {
            if (Date.now() >= next && status !== 'downloading' && status !== 'installing') checking ??= check().catch((reason) => console.error('update check:', reason.message)).finally(() => { checking = null; });
            await checking;
            return { version, latest: latest?.version ?? null, status, error, progress: latest ? downloaded / latest.files[platform].size : 0 };
        },
        start() {
            if (!latest || !['idle', 'error'].includes(status)) return;
            status = 'downloading';
            error = null;
            downloaded = 0;
            download().then(async (file) => {
                if (!install) return void (status = 'ready');
                status = 'installing';
                await install(file);
                // Normally this program has been replaced long before.
                setTimeout(() => fail(new Error('The installer did not finish')), 2 * 60 * 1000).unref();
            }).catch(fail);
        },
    };
};
