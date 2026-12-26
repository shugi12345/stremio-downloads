// Entry point inside the Android app: the same service as on desktop, plus torrents.
import fs from 'node:fs';
import path from 'node:path';
import { start } from '../../server.mjs';
import createTorrents from './torrents.mjs';
import trackLanguages from './languages.mjs';

process.on('uncaughtException', (error) => console.error('uncaught:', error));
process.on('unhandledRejection', (error) => console.error('unhandled:', error));
const root = path.join(process.env.DOWNLOADS_DIR, '.torrents');
fs.mkdirSync(root, { recursive: true });
await start({ torrents: createTorrents({ origin: `http://127.0.0.1:${process.env.PORT ?? 11471}`, root }), trackLanguages, updates: { platform: 'android', install: null } });
