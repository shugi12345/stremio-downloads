// Many videos carry subtitles without saying which language they are. Reads the first lines of those and recognises it.
import fsp from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { franc } from 'franc-min';

// franc's codes, and the ones Android knows. Limited to common subtitle languages, which also makes the guess better.
const CODES = {
    arb: 'ar', bul: 'bg', ces: 'cs', cmn: 'zh', deu: 'de', ell: 'el', eng: 'en', fra: 'fr', hin: 'hi', hrv: 'hr', hun: 'hu', ind: 'id', ita: 'it',
    jpn: 'ja', kor: 'ko', nld: 'nl', pes: 'fa', pol: 'pl', por: 'pt', ron: 'ro', rus: 'ru', spa: 'es', srp: 'sr', swe: 'sv', tha: 'th', tur: 'tr', ukr: 'uk', vie: 'vi',
};
const ENOUGH = 600; // characters per subtitle
const LIMIT_MS = 15000;

export const recognise = (text) => {
    if (text.length < 40) return undefined;
    if ((text.match(/[\u05d0-\u05ea]/g)?.length ?? 0) > text.length / 3) return 'he'; // franc-min doesn't know Hebrew
    return CODES[franc(text, { only: Object.keys(CODES) })];
};

const clean = (text) => text.replace(/<[^>]*>|\{[^}]*\}/g, '').replace(/\\[Nnh]/g, ' ').replace(/\s+/g, ' ').trim();

// Small reads: the video in between is skipped, not loaded.
const createReader = (handle, size) => {
    let start = 0;
    let buffer = Buffer.alloc(0);
    return async (position, length) => {
        if (position < start || position + length > start + buffer.length) {
            const wanted = Math.min(Math.max(length, 4096), size - position);
            if (wanted < length) return null;
            const { bytesRead } = await handle.read(buffer = Buffer.alloc(wanted), 0, wanted, position);
            buffer = buffer.subarray(0, bytesRead);
            start = position;
            if (bytesRead < length) return null;
        }
        return buffer.subarray(position - start, position - start + length);
    };
};

// ---------- Matroska ----------
const ID = {
    segment: 0x18538067, tracks: 0x1654ae6b, cluster: 0x1f43b675, blockGroup: 0xa0, block: 0xa1, simpleBlock: 0xa3, entry: 0xae, encodings: 0x6d80, encoding: 0x6240, compression: 0x5034,
    number: 0xd7, type: 0x83, codec: 0x86, language: 0x22b59c, languageTag: 0x22b59d, name: 0x536e, algorithm: 0x4254, settings: 0x4255,
};
const PARENTS = new Set([ID.segment, ID.tracks, ID.cluster, ID.blockGroup, ID.entry, ID.encodings, ID.encoding, ID.compression]);
const VALUES = new Map(Object.entries(ID).filter(([key]) => ['number', 'type', 'codec', 'language', 'languageTag', 'name', 'algorithm', 'settings'].includes(key)).map(([key, id]) => [id, key]));

const vint = (bytes, at, keepMarker) => {
    const length = Math.clz32(bytes[at]) - 23;
    if (length > 8 || at + length > bytes.length) return null;
    let value = keepMarker ? bytes[at] : bytes[at] & 0xff >> length;
    for (let i = 1; i < length; i++) value = value * 256 + bytes[at + i];
    return { value, length };
};

const unpack = (track, data) => {
    if (track.compression) {
        const algorithm = track.algorithm?.length ? track.algorithm.readUIntBE(0, track.algorithm.length) : 0;
        if (algorithm === 0) data = inflateSync(data);
        else if (algorithm === 3) data = Buffer.concat([track.settings ?? Buffer.alloc(0), data]);
        else return '';
    }
    const text = data.toString('utf8');
    // ASS lines start with eight fields: order, layer, style, name, margins, effect.
    return track.codec.startsWith('S_TEXT/ASS') || track.codec.startsWith('S_TEXT/SSA') ? text.split(',').slice(8).join(',') : text;
};

const readMatroska = async (read, size, result) => {
    const entries = [];
    let wanted = null; // track number -> track, known once the first cluster starts
    const deadline = Date.now() + LIMIT_MS;
    for (let position = 0; position < size && Date.now() < deadline;) {
        const header = await read(position, Math.min(12, size - position));
        const id = header && vint(header, 0, true);
        const length = id && vint(header, id.length, false);
        if (!length) break;
        const start = position + id.length + length.length;
        if (PARENTS.has(id.value)) {
            if (id.value === ID.entry) entries.push({});
            if (id.value === ID.compression && entries.length) entries.at(-1).compression = true;
            if (id.value === ID.cluster && !wanted) {
                wanted = new Map();
                for (const track of entries) {
                    if (track.type?.[0] !== 17) continue;
                    const text = (key) => track[key]?.toString('utf8').replace(/\0+$/, '') ?? '';
                    const number = track.number.readUIntBE(0, track.number.length);
                    if (text('language') !== 'und' || text('name')) continue;
                    if (text('languageTag') && text('languageTag') !== 'und') result[number] = text('languageTag');
                    else if (text('codec').startsWith('S_TEXT/')) wanted.set(number, { ...track, codec: text('codec'), text: '' });
                }
            }
            if (wanted?.size === 0) break;
            position = start;
            continue;
        }
        const key = VALUES.get(id.value);
        if (key && !wanted && entries.length && length.value > 0 && length.value < 4096) {
            const value = await read(start, length.value);
            if (value) entries.at(-1)[key] = Buffer.from(value);
        } else if (wanted && (id.value === ID.block || id.value === ID.simpleBlock)) {
            const number = vint(await read(start, Math.min(8, length.value)) ?? Buffer.alloc(1), 0, false);
            const track = number && wanted.get(number.value);
            if (track && length.value < 65536) {
                const data = await read(start + number.length + 3, length.value - number.length - 3);
                try {
                    if (data) track.text += `${clean(unpack(track, data))}\n`;
                } catch {
                    // a damaged line
                }
                if (track.text.length >= ENOUGH) {
                    result[number.value] = recognise(track.text);
                    wanted.delete(number.value);
                    if (wanted.size === 0) break;
                }
            }
        }
        position = start + length.value;
    }
    for (const [number, { text }] of wanted ?? []) result[number] = recognise(text);
};

// ---------- MP4 ----------
const boxes = (data) => {
    const found = {};
    for (let at = 0; at + 8 <= data.length;) {
        let length = data.readUInt32BE(at);
        let header = 8;
        if (length === 1 && at + 16 <= data.length) {
            length = Number(data.readBigUInt64BE(at + 8));
            header = 16;
        }
        if (length === 0) length = data.length - at;
        if (length < header) break;
        (found[data.toString('latin1', at + 4, at + 8)] ??= []).push(data.subarray(at + header, at + length));
        at += length;
    }
    return found;
};

const readMp4 = async (read, size, result) => {
    let moov = null;
    for (let position = 0; position + 16 <= size && !moov;) {
        const header = await read(position, 16);
        if (!header) return;
        let length = header.readUInt32BE(0);
        if (length === 1) length = Number(header.readBigUInt64BE(8));
        if (length === 0) length = size - position;
        if (length < 8) return;
        if (header.toString('latin1', 4, 8) === 'moov' && length < 1e8) moov = Buffer.from(await read(position + 8, length - 8) ?? []);
        position += length;
    }
    const deadline = Date.now() + LIMIT_MS;
    for (const trak of boxes(moov ?? Buffer.alloc(0)).trak ?? []) {
        const { tkhd: [tkhd], mdia: [mdia] } = boxes(trak);
        const { mdhd: [mdhd], minf: [minf] } = boxes(mdia);
        const { stsd, stsz: [stsz] = [], stsc: [stsc] = [], stco: [stco] = [], co64: [co64] = [] } = boxes(boxes(minf).stbl[0]);
        const packed = mdhd.readUInt16BE(mdhd[0] === 1 ? 32 : 20);
        const offsets = co64 ?? stco;
        if (![0, 0x55c4, 0x7fff].includes(packed) || stsd?.[0].toString('latin1', 12, 16) !== 'tx3g' || !stsz || !stsc || !offsets) continue;
        let text = '';
        let sample = 0;
        let run = 0;
        const samples = stsz.readUInt32BE(8);
        const runs = stsc.readUInt32BE(4);
        for (let chunk = 0; chunk < offsets.readUInt32BE(4) && text.length < ENOUGH && Date.now() < deadline; chunk++) {
            while (run + 1 < runs && stsc.readUInt32BE(8 + (run + 1) * 12) <= chunk + 1) run++;
            let position = co64 ? Number(co64.readBigUInt64BE(8 + chunk * 8)) : stco.readUInt32BE(8 + chunk * 4);
            for (let i = stsc.readUInt32BE(12 + run * 12); i > 0 && sample < samples; i--, sample++) {
                const length = stsz.readUInt32BE(4) || stsz.readUInt32BE(12 + sample * 4);
                const data = length > 2 && length < 65536 ? await read(position, length) : null;
                if (data) text += `${clean(data.toString('utf8', 2, 2 + data.readUInt16BE(0)))}\n`;
                position += length;
            }
        }
        result[tkhd.readUInt32BE(tkhd[0] === 1 ? 20 : 12)] = recognise(text);
    }
};

/** Track number to language, only for subtitles inside the video that have neither a language nor a name. */
export default async (file) => {
    const result = {};
    const handle = await fsp.open(file);
    try {
        const { size } = await handle.stat();
        const read = createReader(handle, size);
        const start = await read(0, 8);
        if (start?.readUInt32BE(0) === 0x1a45dfa3) await readMatroska(read, size, result);
        else if (start?.toString('latin1', 4, 8) === 'ftyp') await readMp4(read, size, result);
    } catch (error) {
        console.error('track languages:', error.message);
    } finally {
        await handle.close();
    }
    return result;
};
