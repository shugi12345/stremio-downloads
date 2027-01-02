// Local download service for the forked Stremio web UI. Node stdlib only.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import createUpdates from './update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 11471);
const ROOT = path.resolve(process.env.DOWNLOADS_DIR ?? path.join(os.homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'Stremio'));
const WEB = path.resolve(process.env.WEB_DIR ?? path.join(HERE, 'web'));
const RETRY_MS = Number(process.env.RETRY_MS ?? 15000);
const BACKOFF_MS = Number(process.env.BACKOFF_MS ?? 1000);
const MAX_ACTIVE = 2;
const INDEX = path.join(ROOT, 'downloads.json');

const MIME = {
    html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
    ttf: 'font/ttf', woff2: 'font/woff2', srt: 'text/plain; charset=utf-8', vtt: 'text/vtt; charset=utf-8',
    mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', avi: 'video/x-msvideo', mov: 'video/quicktime', ts: 'video/mp2t',
};
const VIDEO_EXT = ['mkv', 'mp4', 'm4v', 'webm', 'avi', 'mov', 'ts'];

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

// ---------- names ----------
export const safeName = (name) => {
    // Valid on Windows too, so folders can be copied between devices.
    // eslint-disable-next-line no-control-regex
    const clean = String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120).replace(/[. ]+$/, '');
    if (!clean || /^\.+$/.test(clean)) return 'Untitled';
    return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
};

export const videoBaseName = (meta, video) => {
    if (video && Number.isInteger(video.season) && Number.isInteger(video.episode)) {
        const pad = (n) => String(n).padStart(2, '0');
        return safeName(`S${pad(video.season)}E${pad(video.episode)} ${video.title ?? video.name ?? ''}`);
    }
    return safeName(video && video.id !== meta.id ? video.title ?? video.name ?? video.id : meta.name);
};

export const videoExt = (hints, contentType) => {
    for (const hint of hints) {
        const ext = /\.([a-z0-9]{2,4})(?:$|[?#"])/i.exec(hint ?? '')?.[1]?.toLowerCase();
        if (VIDEO_EXT.includes(ext)) return ext;
    }
    return Object.keys(MIME).find((ext) => VIDEO_EXT.includes(ext) && MIME[ext] === contentType) ?? 'mkv';
};

// Addons disagree on how to write a language: "heb", "he-IL", "Hebrew", "Hebrew (SDH)". langNames maps names to codes.
export const pickSubtitles = (subtitles, langs, langNames = {}) => {
    const wanted = new Map([...Object.entries(langNames), ...langs.map((lang) => [lang, lang])].map(([name, code]) => [name.toLowerCase(), code]));
    const seen = new Set();
    return subtitles.flatMap((subtitle) => {
        const name = String(subtitle?.lang).toLowerCase().trim();
        const lang = wanted.get(name) ?? wanted.get(name.split(/[\s\d!-/:-@[-`{-~]+/).find(Boolean)); // no \p{L}: Node on Android can't
        if (!lang || !isHttp(subtitle.url) || seen.has(subtitle.url)) return [];
        seen.add(subtitle.url);
        return [{ ...subtitle, lang }];
    });
};

const isHttp = (url) => {
    try {
        return ['http:', 'https:'].includes(new URL(url).protocol);
    } catch {
        return false;
    }
};

// ---------- state ----------
let items = [];
let torrents = null; // set on Android, where Stremio's own streaming server isn't available
let trackLanguages = null; // set on Android, whose player shows the subtitles inside a video by language
let updates = null;
const active = new Map(); // id -> AbortController
let writing = Promise.resolve();

const save = () => {
    // Serialised, and renamed into place so a crash can't leave half a file.
    writing = writing.then(async () => {
        await fsp.writeFile(`${INDEX}.tmp`, JSON.stringify(items, null, 2));
        await fsp.rename(`${INDEX}.tmp`, INDEX);
    }).catch((error) => console.error('Could not save downloads.json:', error.message));
    return writing;
};

const load = async () => {
    await fsp.mkdir(ROOT, { recursive: true });
    try {
        items = JSON.parse(await fsp.readFile(INDEX, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') {
            // Never overwrite an index we failed to read.
            await fsp.copyFile(INDEX, `${INDEX}.broken-${Date.now()}`);
            console.error('downloads.json was unreadable; kept a copy and started a new one');
        }
        items = [];
    }
    for (const item of items) {
        if (item.status === 'downloading' || item.status === 'waiting') item.status = 'queued';
    }
};

const at = (item, ...rest) => path.join(ROOT, item.dir, ...rest);
const sizeOf = (file) => fsp.stat(file).then((stat) => stat.size, () => 0);

// ---------- downloading ----------
const fetchOk = async (url, options = {}) => {
    let response;
    for (let attempt = 0; attempt < 5; attempt++) {
        // Subtitle hosts rate-limit bursts (429), so back off: 1, 2, 4, 8 seconds.
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS * 2 ** (attempt - 1)));
        response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options });
        if (response.status !== 429 && response.status < 500) break;
    }
    if (!response.ok) throw new HttpError(response.status, `The source answered ${response.status}`);
    return response;
};

const saveSmall = async (url, file) => {
    const data = Buffer.from(await (await fetchOk(url)).arrayBuffer());
    if (data.length === 0) throw new Error('empty file');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, data);
};

const addonUrl = (transportUrl, resource, type, id) =>
    transportUrl.replace(/\/manifest\.json$/, `/${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`);

const listSubtitles = async (type, videoId, { subtitleAddons, subtitles, langs, langNames, filename, videoSize }) => {
    // Stremio tells addons which file is playing, and some only answer when they know it.
    const extra = [filename && `filename=${encodeURIComponent(filename)}`, videoSize && `videoSize=${videoSize}`].filter(Boolean).join('&');
    const lists = await Promise.all(subtitleAddons.map(async (transportUrl) => {
        const plain = addonUrl(transportUrl, 'subtitles', type, videoId);
        try {
            const response = extra ? await fetchOk(plain.replace(/\.json$/, `/${extra}.json`)).catch(() => fetchOk(plain)) : await fetchOk(plain);
            return (await response.json()).subtitles ?? [];
        } catch (error) {
            console.error('subtitles list:', error.message);
            return null;
        }
    }));
    return { wanted: pickSubtitles([...subtitles, ...lists.flatMap((list) => list ?? [])], langs, langNames), failures: lists.filter((list) => list === null).length };
};

// Art and subtitles. A missing extra never fails the video itself.
const fetching = new Map(); // item -> its running fetch, so pressing the button twice can't save everything twice
const fetchExtras = (item) => {
    if (!fetching.has(item)) fetching.set(item, saveExtras(item).finally(() => fetching.delete(item)));
    return fetching.get(item);
};

const saveExtras = async (item) => {
    const metaFile = at(item, 'meta.json');
    const meta = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
    const video = (meta.videos ?? []).find(({ id }) => id === item.videoId);
    const art = [['poster', meta.poster], ['background', meta.background], ['logo', meta.logo]];
    if (video?.thumbnail) art.push([item.id, video.thumbnail]);
    await Promise.all(art.map(async ([name, url]) => {
        if (!isHttp(url) || await sizeOf(at(item, 'art', name)) > 0) return;
        await saveSmall(url, at(item, 'art', name)).catch((error) => console.error(`art ${name}:`, error.message));
    }));

    const { wanted, failures } = await listSubtitles(item.type, item.videoId, { ...item.request, videoSize: item.status === 'done' ? item.total : 0 });
    let failed = failures;
    let number = item.subtitles.length;
    for (const { url, lang } of wanted) {
        if (item.subtitles.some((subtitle) => subtitle.url === url)) continue;
        const ext = /\.(vtt|ass|ssa)(?:$|\?)/i.exec(url)?.[1]?.toLowerCase() ?? 'srt';
        const file = `${item.base}.${safeName(lang)}.${++number}.${ext}`;
        try {
            await saveSmall(url, at(item, file));
            if (!items.includes(item)) return void await fsp.rm(at(item, file), { force: true });
            item.subtitles.push({ lang, url, file });
        } catch (error) {
            failed += 1;
            console.error(`subtitle ${file}:`, error.message);
        }
    }
    item.extras = failed === 0 ? 'done' : 'partial';
    await save();
};

const transfer = async (item, controller) => {
    const { signal } = controller;
    const part = at(item, `${item.base}.part`);
    if (torrents?.owns(item.request.url)) {
        const { file, name } = await torrents.download(item.request.url, signal, (progress) => Object.assign(item, progress));
        await fsp.rename(file, part);
        await finish(item, part, videoExt([item.request.filename, name]));
        return torrents.discard(item.request.url);
    }
    let offset = await sizeOf(part);
    let response = await fetch(item.request.url, { signal, headers: offset > 0 ? { Range: `bytes=${offset}-` } : {} });
    if (response.status === 416 || response.status === 206 && offset > 0) {
        const range = /bytes (?:(\d+)-\d+|\*)\/(\d+)/.exec(response.headers.get('content-range') ?? '');
        const total = Number(range?.[2]);
        const complete = response.status === 416 && total === offset;
        if (!complete && (response.status === 416 || Number(range?.[1]) !== offset || item.total && total !== item.total)) {
            // The source changed: the partial file is useless.
            await response.body?.cancel();
            response = await fetch(item.request.url, { signal });
            offset = 0;
        } else if (complete) {
            await response.body?.cancel();
            return finish(item, part, item.ext ?? 'mkv');
        }
    } else if (response.status === 200) {
        offset = 0;
    }
    if (!response.ok) throw new HttpError(response.status, `The source answered ${response.status}`);

    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (/mpegurl|dash\+xml/.test(contentType)) throw new HttpError(415, 'This is a live/HLS stream and can\'t be saved as a file');
    if (/^text\/|json|^image\//.test(contentType)) throw new HttpError(415, 'The source sent a web page instead of a video');

    const length = Number(response.headers.get('content-length') ?? 0);
    item.total = length > 0 ? offset + length : 0;
    item.downloaded = offset;
    item.ext = videoExt([item.request.filename, response.headers.get('content-disposition'), response.url], contentType);
    const { bavail, bsize } = await fsp.statfs(ROOT);
    if (length > bavail * bsize) throw new HttpError(507, 'Not enough free disk space');

    let windowStart = Date.now();
    let windowBytes = 0;
    const meter = new Transform({
        transform(chunk, _encoding, callback) {
            item.downloaded += chunk.length;
            windowBytes += chunk.length;
            const elapsed = Date.now() - windowStart;
            if (elapsed >= 1000) {
                item.speed = Math.round(windowBytes * 1000 / elapsed);
                windowStart = Date.now();
                windowBytes = 0;
            }
            callback(null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' }), { signal });
    if (item.total && item.downloaded !== item.total) throw new Error('The connection closed early');
    await finish(item, part, item.ext);
};

const finish = async (item, part, ext) => {
    item.file = `${item.base}.${ext}`;
    await fsp.rename(part, at(item, item.file));
    item.total = item.downloaded = await sizeOf(at(item, item.file));
    item.status = 'done';
};

const run = async (item) => {
    const controller = new AbortController();
    active.set(item.id, controller);
    Object.assign(item, { status: 'downloading', error: null, speed: 0 });
    try {
        if (item.extras !== 'done') await fetchExtras(item).catch((error) => console.error('extras:', error.message));
        controller.signal.throwIfAborted();
        await transfer(item, controller);
    } catch (error) {
        if (!controller.signal.aborted) {
            // A 4xx or a full disk won't fix itself. Anything else is usually Stremio being closed or the network dropping.
            const permanent = error.code === 'ENOSPC' || error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status) || error.status === 507;
            item.status = permanent ? 'error' : 'waiting';
            item.error = error.code === 'ENOSPC' ? 'Not enough free disk space' : error instanceof HttpError ? error.message : 'Connection lost. Retrying automatically (torrents need Stremio open).';
            console.error(`${item.base}:`, error.cause?.message ?? error.message);
            if (!permanent) {
                setTimeout(() => {
                    if (item.status === 'waiting') item.status = 'queued';
                    pump();
                }, RETRY_MS).unref();
            }
        }
    } finally {
        item.speed = 0;
        active.delete(item.id);
        await save();
        pump();
    }
};

const pump = () => {
    for (const item of items) {
        if (active.size >= MAX_ACTIVE) return;
        if (item.status === 'queued' && !active.has(item.id)) item.running = run(item);
    }
};

const stop = async (item, status) => {
    item.status = status;
    active.get(item.id)?.abort();
    await item.running;
};

const remove = async (item) => {
    items = items.filter((other) => other !== item);
    await stop(item, 'removed');
    if (torrents?.owns(item.request.url)) await torrents.discard(item.request.url);
    // Only ever delete files this service created, by name.
    const names = [item.file, `${item.base}.part`, path.join('art', item.id), ...item.subtitles.map(({ file }) => file)].filter(Boolean);
    await Promise.all(names.map((name) => fsp.rm(at(item, name), { force: true })));
    if (!items.some(({ dir }) => dir === item.dir)) {
        await Promise.all(['meta.json', 'art/poster', 'art/background', 'art/logo'].map((name) => fsp.rm(at(item, name), { force: true })));
        await fsp.rmdir(at(item, 'art')).catch(() => {});
        await fsp.rmdir(at(item)).catch(() => {}); // stays if you put your own files there
    }
    await save();
};

const strings = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
const names = (value) => Object.fromEntries(Object.entries(value ?? {}).filter(([, code]) => typeof code === 'string'));

const add = async (body) => {
    const { type, metaId, videoId, url, metaTransportUrl } = body;
    if (![type, metaId, videoId, url].every((value) => typeof value === 'string' && value)) throw new HttpError(400, 'type, metaId, videoId and url are required');
    if (!isHttp(url)) throw new HttpError(400, 'Only http(s) links can be downloaded');
    // The same version again: carry on with it. A different version is saved alongside.
    const existing = items.find((item) => item.metaId === metaId && item.videoId === videoId && item.request.url === url);
    if (existing) {
        if (existing.status === 'error' && !active.has(existing.id)) existing.status = 'queued';
        pump();
        return existing;
    }

    let meta = { id: metaId, type, name: typeof body.name === 'string' ? body.name : metaId };
    if (isHttp(metaTransportUrl)) {
        try {
            meta = (await (await fetchOk(addonUrl(metaTransportUrl, 'meta', type, metaId))).json()).meta ?? meta;
        } catch (error) {
            console.error('meta:', error.message);
        }
    }

    const sibling = items.find((item) => item.metaId === metaId);
    const year = /\d{4}/.exec(String(meta.releaseInfo ?? meta.year ?? meta.released ?? ''))?.[0];
    let dir = sibling?.dir ?? safeName(year ? `${meta.name} (${year})` : meta.name);
    if (!sibling && items.some((item) => item.dir.toLowerCase() === dir.toLowerCase())) dir = safeName(`${dir} ${metaId}`);
    const video = (meta.videos ?? []).find(({ id }) => id === videoId) ?? null;
    const name = videoBaseName(meta, video);
    let base = name;
    for (let n = 2; items.some((item) => item.dir === dir && item.base.toLowerCase() === base.toLowerCase()); n++) base = `${name} (${n})`;

    const item = {
        id: randomUUID(), type, metaId, videoId, dir, base, file: null, ext: null,
        name: meta.name,
        video: video && videoId !== metaId ? { title: video.title ?? video.name ?? '', season: video.season ?? null, episode: video.episode ?? null } : null,
        quality: typeof body.quality === 'string' ? body.quality.slice(0, 300) : '',
        status: 'queued', error: null, total: 0, downloaded: 0, speed: 0, addedAt: new Date().toISOString(),
        subtitles: [], extras: 'pending',
        request: {
            url, filename: typeof body.filename === 'string' ? body.filename : null,
            subtitleAddons: strings(body.subtitleAddons).filter(isHttp), langs: strings(body.langs), langNames: names(body.langNames),
            subtitles: Array.isArray(body.subtitles) ? body.subtitles.filter((subtitle) => subtitle && typeof subtitle === 'object') : [],
        },
    };
    await fsp.mkdir(at(item, 'art'), { recursive: true });
    await fsp.writeFile(at(item, 'meta.json'), JSON.stringify(meta));
    items.push(item);
    await save();
    pump();
    return item;
};

// ---------- responses ----------
const origin = `http://127.0.0.1:${PORT}`;
const fileUrl = (item, ...rest) => `${origin}/files/${[item.dir, ...rest].map(encodeURIComponent).join('/')}`;
const artUrl = (item, name) => fs.existsSync(at(item, 'art', name)) ? fileUrl(item, 'art', name) : null;

const toStream = (item) => ({
    name: item.name,
    description: item.quality,
    url: fileUrl(item, item.file),
    subtitles: item.subtitles.map(({ lang, file }) => ({ id: file, lang, url: fileUrl(item, file) })),
    behaviorHints: { bingeGroup: `offline-${item.metaId}`, filename: item.file },
});

const present = (item) => {
    const { request, running, base, dir, ext, file, subtitles, ...rest } = item;
    return {
        ...rest,
        sourceUrl: request.url,
        subtitleLangs: subtitles.map(({ lang }) => lang),
        poster: artUrl(item, 'poster'), background: artUrl(item, 'background'), logo: artUrl(item, 'logo'), thumbnail: artUrl(item, item.id),
        stream: item.status === 'done' ? toStream(item) : null,
    };
};

const localMeta = async (id) => {
    const item = items.find(({ metaId }) => metaId === id);
    if (!item) return null;
    const meta = JSON.parse(await fsp.readFile(at(item, 'meta.json'), 'utf8'));
    // The poster keeps its online address: Stremio copies it into your synced library, where a 127.0.0.1 link would break other devices.
    meta.background = artUrl(item, 'background') ?? meta.background;
    meta.logo = artUrl(item, 'logo') ?? meta.logo;
    for (const video of meta.videos ?? []) {
        const saved = items.find((other) => other.metaId === id && other.videoId === video.id);
        video.thumbnail = saved && artUrl(saved, saved.id) || video.thumbnail;
    }
    return meta;
};

const inside = (root, relative) => {
    const file = path.resolve(root, `./${relative}`);
    if (file !== root && !file.startsWith(root + path.sep)) throw new HttpError(403, 'Forbidden');
    return file;
};

export const parseRange = (header, size) => {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
    if (!match || !match[1] && !match[2]) return null; // none, or a form we may ignore
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    return start > end || start >= size ? 'invalid' : { start, end };
};

const imageType = async (file) => {
    const handle = await fsp.open(file);
    try {
        const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0);
        if (buffer.toString('latin1', 1, 4) === 'PNG') return 'image/png';
        if (buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
        if (buffer[0] === 0x3c) return 'image/svg+xml';
        return 'image/jpeg';
    } finally {
        await handle.close();
    }
};

const sendFile = async (request, response, file, headers = {}) => {
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat?.isFile()) throw new HttpError(404, 'Not found');
    const range = parseRange(request.headers.range, stat.size);
    if (range === 'invalid') return void response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
    const { start, end } = range ?? { start: 0, end: stat.size - 1 };
    const ext = path.extname(file).slice(1).toLowerCase();
    response.writeHead(range ? 206 : 200, {
        'Content-Type': path.basename(path.dirname(file)) === 'art' ? await imageType(file) : MIME[ext] ?? 'application/octet-stream',
        'Content-Length': stat.size === 0 ? 0 : end - start + 1,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
        ...headers,
    });
    if (request.method === 'HEAD' || stat.size === 0) return void response.end();
    await pipeline(fs.createReadStream(file, { start, end }), response).catch(() => {}); // the player hangs up on every seek
};

const readJson = async (request) => {
    let text = '';
    for await (const chunk of request) {
        text += chunk;
        if (text.length > 1e6) throw new HttpError(413, 'Too large');
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(400, 'Invalid JSON');
    }
};

const handle = async (request, response) => {
    // Only this machine's own UI may talk to us: blocks DNS rebinding and other websites posting to localhost.
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(request.headers.host)) throw new HttpError(403, 'Forbidden');
    const reading = request.method === 'GET' || request.method === 'HEAD';
    if (!reading && request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) throw new HttpError(403, 'Forbidden');

    const json = (data, status = 200) => void response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url, origin).pathname);
    } catch {
        throw new HttpError(400, 'Bad address');
    }

    if (pathname === '/api/downloads') {
        if (request.method === 'GET') return json({ items: items.map(present) });
        if (request.method === 'POST') return json(present(await add(await readJson(request))), 201);
    }
    const [, id, action] = /^\/api\/downloads\/([\w-]+)(?:\/(pause|resume|subtitles))?$/.exec(pathname) ?? [];
    if (id && !reading) {
        const item = items.find((other) => other.id === id);
        if (!item) throw new HttpError(404, 'Not found');
        if (request.method === 'DELETE' && !action) {
            await remove(item);
            return json({});
        }
        if (request.method === 'POST' && action === 'subtitles') {
            // Languages can change after a video was saved: fetch what is missing and keep the rest.
            if (item.status !== 'done') throw new HttpError(409, 'Wait until the download has finished');
            const { subtitleAddons, langs, langNames } = await readJson(request);
            Object.assign(item.request, { subtitleAddons: strings(subtitleAddons).filter(isHttp), langs: strings(langs), langNames: names(langNames) });
            await fetching.get(item); // one with the old languages may still be running
            await fetchExtras(item);
            return json(present(item));
        }
        if (request.method === 'POST' && action && action !== 'subtitles' && item.status !== 'done') {
            if (action === 'pause') await stop(item, 'paused');
            else if (!active.has(id)) item.status = 'queued';
            await save();
            pump();
            return json(present(item));
        }
    }
    if (pathname === '/api/update' && updates) {
        if (request.method === 'POST') updates.start();
        return json(await updates.state());
    }
    if (pathname === '/api/subtitles' && request.method === 'POST') {
        const { type, videoId, subtitleAddons, langs, langNames, filename, subtitles } = await readJson(request);
        if (typeof type !== 'string' || typeof videoId !== 'string') throw new HttpError(400, 'type and videoId are required');
        const { wanted } = await listSubtitles(type, videoId, { subtitleAddons: strings(subtitleAddons).filter(isHttp), langs: strings(langs), langNames: names(langNames), filename: typeof filename === 'string' ? filename : null, subtitles: Array.isArray(subtitles) ? subtitles : [] });
        return json({ subtitles: wanted.map(({ lang, url }) => ({ lang, url })) });
    }
    if (await torrents?.handle(request, response, pathname, json)) return;
    if (!reading) throw new HttpError(405, 'Not allowed');

    const [, resource, resourceId] = /^\/(meta|stream)\/[^/]+\/(.+)\.json$/.exec(pathname) ?? [];
    if (resource === 'meta') return json({ meta: await localMeta(resourceId) });
    if (resource === 'stream') return json({ streams: items.filter((item) => item.videoId === resourceId && item.status === 'done').map(toStream) });
    if (pathname === '/manifest.json') {
        return json({ id: 'local.stremio.downloads', version: '1.0.0', name: 'Downloads', description: 'Files saved on this device', resources: ['meta', 'stream'], types: ['movie', 'series'], catalogs: [] });
    }
    if (pathname.startsWith('/api/tracks/')) return json(await trackLanguages?.(inside(ROOT, pathname.slice(12))) ?? {});
    if (pathname.startsWith('/files/')) return sendFile(request, response, inside(ROOT, pathname.slice(7)));
    return sendFile(request, response, inside(WEB, pathname === '/' ? 'index.html' : pathname.slice(1)), { 'Cache-Control': 'no-cache' });
};

export const start = async (options = {}) => {
    torrents = options.torrents ?? null;
    trackLanguages = options.trackLanguages ?? null;
    updates = createUpdates({
        version: (await fsp.readFile(path.join(HERE, 'version.txt'), 'utf8')).trim(),
        platform: { win32: 'windows', linux: 'linux', darwin: 'mac' }[process.platform],
        dir: path.join(HERE, 'update'),
        ...options.updates,
    });
    await load();
    const server = http.createServer((request, response) => {
        handle(request, response).catch((error) => {
            if (!error.status) console.error(error);
            if (response.headersSent) return response.destroy();
            response.writeHead(error.status ?? 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.status ? error.message : 'Internal error' }));
        });
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', resolve));
    console.log(`Stremio downloads: ${origin}  files: ${ROOT}`);
    pump();
    return server;
};

if (!process.env.EMBEDDED && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await start();
    // Keep progress when the service or computer stops; the .part files resume on the next start.
    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, async () => {
            for (const controller of active.values()) controller.abort();
            await save();
            process.exit(0);
        });
    }
}
