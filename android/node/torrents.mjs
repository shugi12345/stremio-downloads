// The small part of Stremio's streaming server API that the UI needs for torrents, on top of WebTorrent.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import WebTorrent from 'webtorrent';
import { parseRange } from '../../server.mjs';

const TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce', 'udp://tracker.torrent.eu.org:451/announce',
    'udp://exodus.desync.com:6969/announce', 'udp://explodie.org:6969/announce',
];
const IDLE_MS = 5 * 60 * 1000;
const TORRENT_PATH = /^\/([0-9a-f]{40})(?:\/(-?\d+|create|remove|stats\.json))?(\/stats\.json)?\/?$/i;

export default ({ origin, root }) => {
    const client = new WebTorrent({ maxConns: 55, webSeeds: true });
    client.on('error', (error) => console.error('torrents:', error.message));
    const users = new Map(); // infoHash -> number of open streams and downloads
    const timers = new Map();
    const pending = new Map();
    const dirOf = (hash) => path.join(root, hash);

    const drop = async (hash, destroyStore) => {
        clearTimeout(timers.get(hash));
        timers.delete(hash);
        pending.delete(hash);
        const torrent = await client.get(hash);
        if (torrent) await new Promise((resolve) => client.remove(torrent, { destroyStore }, resolve));
        if (destroyStore) await fsp.rm(dirOf(hash), { recursive: true, force: true });
    };

    const release = (hash) => {
        users.set(hash, Math.max(0, (users.get(hash) ?? 1) - 1));
        if (users.get(hash) > 0) return;
        clearTimeout(timers.get(hash));
        // Nobody is watching any more: stop using data, and free the space.
        timers.set(hash, setTimeout(() => drop(hash, true).catch((error) => console.error('torrents:', error.message)), IDLE_MS));
    };

    const hold = (hash) => {
        clearTimeout(timers.get(hash));
        users.set(hash, (users.get(hash) ?? 0) + 1);
    };

    const open = (hash, announce = []) => {
        if (!pending.has(hash)) {
            pending.set(hash, (async () => {
                const known = await client.get(hash);
                const torrent = known ?? client.add(hash, { path: dirOf(hash), announce: [...new Set([...TRACKERS, ...announce])], deselect: true });
                if (!torrent.ready) await new Promise((resolve, reject) => torrent.once('ready', resolve).once('error', reject).once('close', () => reject(new Error('Torrent closed'))));
                return torrent;
            })().catch((error) => {
                pending.delete(hash);
                throw error;
            }));
        }
        return pending.get(hash);
    };

    const pick = (torrent, index) => torrent.files[index] ?? torrent.files.reduce((a, b) => b.length > a.length ? b : a);

    const parse = (url) => {
        const { origin: from, pathname, searchParams } = new URL(url);
        const [, hash, index] = from === origin && TORRENT_PATH.exec(pathname) || [];
        return hash && /^-?\d+$/.test(index ?? '') ? { hash: hash.toLowerCase(), index: Number(index), announce: searchParams.getAll('tr') } : null;
    };

    const stats = (hash, torrent, file) => ({
        infoHash: hash, name: torrent?.name ?? '', files: (torrent?.files ?? []).map(({ name, path: filePath, length, offset }) => ({ name, path: filePath, length, offset })),
        sources: [], opts: { connections: 55, dht: true, growler: { flood: 0, pulse: 0 }, handshakeTimeout: 20000, path: '', peerSearch: { max: 150, min: 40, sources: [] }, swarmCap: { maxSpeed: 0, minPeers: 0 }, timeout: 4000, tracker: true, virtual: true },
        downloadSpeed: torrent?.downloadSpeed ?? 0, uploadSpeed: torrent?.uploadSpeed ?? 0, downloaded: torrent?.downloaded ?? 0, uploaded: torrent?.uploaded ?? 0,
        unchoked: torrent?.numPeers ?? 0, peers: torrent?.numPeers ?? 0, queued: 0, unique: 0, connectionTries: 0, peerSearchRunning: true,
        streamLen: file?.length ?? null, streamName: file?.name ?? null, streamProgress: file?.progress ?? null, swarmConnections: torrent?.numPeers ?? 0, swarmPaused: false, swarmSize: torrent?.numPeers ?? 0,
    });

    return {
        owns: (url) => parse(url) !== null,

        // Downloads one file of a torrent to disk. Interrupted downloads are re-checked and continue.
        async download(url, signal, onProgress) {
            const { hash, index, announce } = parse(url);
            hold(hash);
            let timer;
            const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
            aborted.catch(() => {});
            try {
                const torrent = await Promise.race([open(hash, announce), aborted]);
                const file = pick(torrent, index);
                const { bavail, bsize } = await fsp.statfs(root);
                if (file.length - file.downloaded > bavail * bsize) throw Object.assign(new Error('Not enough free disk space'), { code: 'ENOSPC' });
                const report = () => onProgress({ total: file.length, downloaded: file.downloaded, speed: Math.round(torrent.downloadSpeed) });
                timer = setInterval(report, 1000);
                file.select();
                const closed = new Promise((_, reject) => torrent.once('error', reject).once('close', () => reject(new Error('Torrent closed'))));
                closed.catch(() => {});
                if (!file.done) await Promise.race([new Promise((resolve) => file.once('done', resolve)), aborted, closed]);
                report();
                const source = path.join(torrent.path, file.path);
                await drop(hash, false); // closes the file so it can be moved
                return { file: source, name: file.name };
            } catch (error) {
                clearInterval(timer);
                if (signal.aborted && (users.get(hash) ?? 0) <= 1) await drop(hash, false); // paused: keep what we have
                throw error;
            } finally {
                clearInterval(timer);
                users.set(hash, Math.max(0, (users.get(hash) ?? 1) - 1));
            }
        },

        async discard(url) {
            const { hash } = parse(url);
            if (!users.get(hash)) await drop(hash, true);
        },

        async handle(request, response, pathname, json) {
            if (pathname === '/settings') {
                if (request.method === 'POST') return json({ success: true }), true;
                return json({ options: [], baseUrl: origin, values: {
                    serverVersion: '4.20.0', appPath: root, cacheRoot: root, cacheSize: null, btMaxConnections: 55, btHandshakeTimeout: 20000, btRequestTimeout: 4000,
                    btDownloadSpeedSoftLimit: 0, btDownloadSpeedHardLimit: 0, btMinPeersForStable: 5, remoteHttps: '', transcodeProfile: null, proxyStreamsEnabled: false } }), true;
            }
            if (pathname === '/network-info') return json({ availableInterfaces: [] }), true;
            if (pathname === '/device-info') return json({ availableHardwareAccelerations: [] }), true;
            if (pathname === '/casting') return json([]), true;

            const [, rawHash, target, nested] = TORRENT_PATH.exec(pathname) ?? [];
            if (!rawHash) return false;
            const hash = rawHash.toLowerCase();
            if (target === 'create') {
                open(hash).catch((error) => console.error('torrents:', error.message));
                const torrent = await Promise.race([open(hash), new Promise((resolve) => setTimeout(resolve, 20000, null))]);
                return json(stats(hash, torrent)), true;
            }
            if (target === 'remove') return json({}), true;
            if (target === undefined || target === 'stats.json' || nested) {
                const torrent = await client.get(hash);
                return json(stats(hash, torrent, torrent?.ready && nested ? pick(torrent, Number(target)) : null)), true;
            }

            hold(hash);
            try {
                const torrent = await open(hash, new URL(request.url, origin).searchParams.getAll('tr'));
                const file = pick(torrent, Number(target));
                const range = parseRange(request.headers.range, file.length);
                if (range === 'invalid') return response.writeHead(416, { 'Content-Range': `bytes */${file.length}` }).end(), true;
                const { start, end } = range ?? { start: 0, end: file.length - 1 };
                response.writeHead(range ? 206 : 200, {
                    'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
                    'Content-Disposition': `inline; filename="${encodeURIComponent(file.name)}"`,
                    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${file.length}` } : {}),
                });
                if (request.method === 'HEAD') return response.end(), true;
                await pipeline(file.createReadStream({ start, end }), response).catch(() => {}); // the player hangs up on every seek
                return true;
            } finally {
                release(hash);
            }
        },

        close: () => new Promise((resolve) => client.destroy(resolve)),
    };
};
