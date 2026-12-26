import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stremio-dl-'));
Object.assign(process.env, { PORT: '18471', DOWNLOADS_DIR: root, RETRY_MS: '50', BACKOFF_MS: '5' });
const { start, parseRange, pickSubtitles, safeName, videoBaseName } = await import('./server.mjs');

const VIDEO = Buffer.from(Array.from({ length: 300000 }, (_, index) => index % 251));
const seen = [];
let cut = true;
let limited = 2;
const source = http.createServer((request, response) => {
    const json = (data) => response.setHeader('Content-Type', 'application/json').end(JSON.stringify(data));
    const base = 'http://127.0.0.1:18472';
    if (request.url.startsWith('/meta/')) return json({ meta: { id: 'tt1', type: 'series', name: 'Show: One', releaseInfo: '2020-', poster: `${base}/p.png`, background: `${base}/p.png`,
        videos: [{ id: 'tt1:1:2', season: 1, episode: 2, title: 'Second', thumbnail: `${base}/p.png` }, { id: 'tt1:1:3', season: 1, episode: 3, title: 'Third' }] } });
    // An addon that writes names instead of codes, and only answers when it knows the file.
    if (request.url.startsWith('/picky/subtitles/')) return request.url.includes('/filename=My%20Show.mkv') ? json({ subtitles: [{ lang: 'Hebrew (SDH)', url: `${base}/h1` }, { lang: 'iw', url: `${base}/h2` }, { lang: 'he-IL', url: `${base}/h3` }, { lang: 'Spanish', url: `${base}/s1` }] }) : json({ subtitles: [] });
    if (request.url.startsWith('/subtitles/')) return json({ subtitles: [{ id: '1', lang: 'eng', url: `${base}/a` }, { id: '2', lang: 'spa', url: `${base}/b` }] });
    if (request.url === '/p.png') return response.end(Buffer.from('\x89PNG fake image', 'latin1'));
    if (request.url === '/page') return response.setHeader('Content-Type', 'text/html').end('<html>');
    if (request.url === '/gone' || request.url.startsWith('/broken/')) return response.writeHead(404).end();
    if (request.url.startsWith('/video.mp4')) {
        seen.push(request.headers.range ?? null);
        const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
        response.writeHead(from ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': VIDEO.length - from, ...(from ? { 'Content-Range': `bytes ${from}-${VIDEO.length - 1}/${VIDEO.length}` } : {}) });
        if (cut) {
            cut = false;
            return response.write(VIDEO.subarray(0, 100000), () => setTimeout(() => response.destroy(), 50));
        }
        return response.end(VIDEO.subarray(from));
    }
    if (request.url === '/a' && limited-- > 0) return response.writeHead(429).end();
    response.end('1\n00:00:01,000 --> 00:00:02,000\nhi\n');
});
await new Promise((resolve) => source.listen(18472, '127.0.0.1', resolve));
const server = await start();
test.after(() => { server.close(); server.closeAllConnections(); source.close(); source.closeAllConnections(); fs.rmSync(root, { recursive: true }); });

const api = 'http://127.0.0.1:18471';
const post = (body, headers = {}) => fetch(`${api}/api/downloads`, { method: 'POST', body: JSON.stringify(body), headers });
const request = { type: 'series', metaId: 'tt1', videoId: 'tt1:1:2', url: 'http://127.0.0.1:18472/video.mp4', metaTransportUrl: 'http://127.0.0.1:18472/manifest.json', subtitleAddons: ['http://127.0.0.1:18472/manifest.json'], langs: ['en', 'eng'] };
const settle = async (id, ...statuses) => {
    for (let i = 0; i < 200; i++) {
        const item = (await (await fetch(`${api}/api/downloads`)).json()).items.find((other) => other.id === id);
        if (statuses.includes(item.status)) return item;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('timed out');
};

test('helpers', () => {
    assert.deepEqual(parseRange('bytes=0-0', 10), { start: 0, end: 0 });
    assert.deepEqual(parseRange('bytes=5-', 10), { start: 5, end: 9 });
    assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
    assert.equal(parseRange('bytes=10-', 10), 'invalid');
    assert.equal(parseRange(undefined, 10), null);
    assert.equal(safeName('../../etc'), '.. .. etc');
    assert.equal(safeName('..'), 'Untitled');
    assert.equal(safeName('CON'), '_CON');
    assert.equal(videoBaseName({ id: 'a', name: 'Film' }, null), 'Film');
    assert.deepEqual(pickSubtitles([{ lang: 'ENG', url: 'http://x/1' }, { lang: 'eng', url: 'http://x/1' }, { lang: 'heb', url: 'http://x/2' }, { lang: 'eng', url: 'file:///etc/passwd' }], ['eng']).length, 1);
});

test('download survives a dropped connection, with art, subtitles, meta and seeking', async () => {
    const created = await (await post(request)).json();
    const item = await settle(created.id, 'done');
    assert.equal(seen[0], null);
    assert.match(seen[1], /^bytes=\d+-$/, 'resumed instead of restarting');
    assert.deepEqual(fs.readFileSync(path.join(root, 'Show One (2020)', 'S01E02 Second.mp4')), VIDEO);
    assert.deepEqual(item.subtitleLangs, ['eng']);
    assert.ok(item.poster && item.thumbnail);
    const part = await fetch(item.stream.url, { headers: { Range: 'bytes=1000-1999' } });
    assert.equal(part.status, 206);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), VIDEO.subarray(1000, 2000));
    assert.match(await (await fetch(item.stream.subtitles[0].url)).text(), /hi/);
    const { meta } = await (await fetch(`${api}/meta/series/tt1.json`)).json();
    assert.equal(meta.videos.length, 2, 'keeps every episode so watched state stays right');
    assert.match(meta.background, /11471|18471/);
    assert.match(meta.poster, /18472/, 'poster stays online for the synced library');
    assert.equal((await (await fetch(`${api}/stream/series/${encodeURIComponent('tt1:1:2')}.json`)).json()).streams.length, 1);
});

test('a language added later is fetched for a saved video', async () => {
    const [{ id }] = (await (await fetch(`${api}/api/downloads`)).json()).items;
    const again = () => fetch(`${api}/api/downloads/${id}/subtitles`, { method: 'POST', body: JSON.stringify({ subtitleAddons: request.subtitleAddons, langs: ['eng', 'spa'] }) });
    await again();
    assert.deepEqual((await (await again()).json()).subtitleLangs, ['eng', 'spa'], 'and nothing is fetched twice');
});

test('another version is kept next to the first', async () => {
    const { id } = await (await post({ ...request, url: 'http://127.0.0.1:18472/video.mp4?v=2' })).json();
    await settle(id, 'done');
    assert.equal((await (await post(request)).json()).status, 'done', 'the same version is not downloaded twice');
    const files = fs.readdirSync(path.join(root, 'Show One (2020)')).filter((name) => name.endsWith('.mp4'));
    assert.deepEqual(files.sort(), ['S01E02 Second (2).mp4', 'S01E02 Second.mp4']);
});

test('every addon is asked, however it writes the language, and pressing twice saves nothing twice', async () => {
    const addon = (name) => `http://127.0.0.1:18472${name}/manifest.json`;
    const langNames = { Hebrew: 'heb', 'עברית': 'heb', iw: 'heb' };
    const { id } = await (await post({ ...request, url: 'http://127.0.0.1:18472/video.mp4?v=3', filename: 'My Show.mkv', langs: ['fre'] })).json();
    await settle(id, 'done');
    const again = () => fetch(`${api}/api/downloads/${id}/subtitles`, { method: 'POST', body: JSON.stringify({ subtitleAddons: [addon(''), addon('/picky'), addon('/broken')], langs: ['heb', 'he', 'eng'], langNames }) });
    const [first, second] = await Promise.all([again(), again()]);
    assert.deepEqual((await first.json()).subtitleLangs, ['eng', 'heb', 'heb', 'he']);
    const item = await second.json();
    assert.deepEqual(item.subtitleLangs, ['eng', 'heb', 'heb', 'he']);
    assert.equal(new Set(item.stream.subtitles.map(({ url }) => url)).size, 4);
});

test('bad sources fail clearly', async () => {
    for (const [videoId, url] of [['tt1:1:3', '/page'], ['tt1:1:4', '/gone']]) {
        const { id } = await (await post({ ...request, videoId, url: `http://127.0.0.1:18472${url}` })).json();
        assert.ok((await settle(id, 'error')).error);
    }
    assert.equal((await post({ ...request, url: 'file:///etc/passwd' })).status, 400);
});

test('other websites and path tricks are refused', async () => {
    assert.equal((await post(request, { Origin: 'https://evil.example' })).status, 403);
    const raw = (options) => new Promise((resolve) => http.get({ port: 18471, host: '127.0.0.1', ...options }, (response) => { response.resume(); resolve(response.statusCode); }));
    assert.equal(await raw({ path: '/api/downloads', headers: { Host: 'evil.example' } }), 403);
    assert.equal(await raw({ path: '/files/..%2f..%2f..%2fetc%2fpasswd' }), 403);
});

test('delete removes our files and keeps yours', async () => {
    const dir = path.join(root, 'Show One (2020)');
    fs.writeFileSync(path.join(dir, 'mine.txt'), 'x');
    for (const { id } of (await (await fetch(`${api}/api/downloads`)).json()).items) assert.equal((await fetch(`${api}/api/downloads/${id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(fs.readdirSync(dir), ['mine.txt']);
});

test('updates: only newer versions signed with the release key', async (t) => {
    const { default: createUpdates, isNewer } = await import('./update.mjs');
    assert.deepEqual([['1.10.0', '1.9.9'], ['1.3.0', '1.3.0'], ['1.2.9', '1.3.0'], ['2.0.0', '1.9.0']].map(([a, b]) => isNewer(a, b)), [true, false, false, true]);

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const file = Buffer.from('new version');
    const release = (version, content = file) => ({ version, files: { linux: { name: 'app.tar.gz', size: file.length, sha256: crypto.createHash('sha256').update(content).digest('hex') } } });
    let latest, signer = privateKey;
    const host = http.createServer((request, response) => {
        const data = JSON.stringify(latest);
        if (request.url === '/latest/download/latest.json') return response.end(data);
        if (request.url === '/latest/download/latest.json.sig') return response.end(crypto.sign('sha256', Buffer.from(data), signer));
        if (request.url === `/download/v${latest.version}/app.tar.gz`) return response.end(file);
        response.writeHead(404).end();
    });
    await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
    t.after(() => { host.close(); host.closeAllConnections(); });
    const installed = [];
    const dir = path.join(root, 'update');
    const create = () => createUpdates({ version: '1.3.0', platform: 'linux', dir, key: publicKey, releases: `http://127.0.0.1:${host.address().port}`, install: async (name) => { installed.push(fs.readFileSync(name, 'utf8')); } });
    const settle = async (updates) => {
        updates.start();
        for (;;) {
            const state = await updates.state();
            if (state.status !== 'downloading') return state;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    };

    latest = release('1.3.0');
    assert.equal((await create().state()).latest, null);
    latest = release('1.4.0');
    const good = create();
    assert.equal((await good.state()).latest, '1.4.0');
    assert.equal((await settle(good)).status, 'installing');
    assert.deepEqual(installed, ['new version']);

    // Someone else's signature, and a file that isn't the signed one.
    signer = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const forged = create();
    assert.equal((await forged.state()).latest, null);
    assert.equal((await settle(forged)).status, 'idle');
    signer = privateKey;
    latest = release('1.4.0', Buffer.from('other'));
    const damaged = create();
    await damaged.state();
    const state = await settle(damaged);
    assert.deepEqual([state.status, state.error], ['error', 'The file is damaged']);
    assert.equal(installed.length, 1);
});
