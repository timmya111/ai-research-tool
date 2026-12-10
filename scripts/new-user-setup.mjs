#!/usr/bin/env node
/**
 * New-user baseline setup (safe on an empty or existing .data/).
 *
 * - Ensures .data/{profiles,knowledge,wikipedia,news-feeds,monitors}
 * - Copies config/news-feeds/*.json → .data/news-feeds/ when missing
 * - Creates .env.local from .env.example when .env.local is absent
 *
 * Usage: pnpm new-user:setup
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.data');
const SEED = path.join(ROOT, 'config', 'news-feeds');
const RUNTIME_FEEDS = path.join(DATA, 'news-feeds');

const DIRS = [
	DATA,
	path.join(DATA, 'profiles'),
	path.join(DATA, 'knowledge'),
	path.join(DATA, 'wikipedia'),
	path.join(DATA, 'news-feeds'),
	path.join(DATA, 'monitors'),
];

function log(msg) {
	console.log(`[new-user:setup] ${msg}`);
}

for (const dir of DIRS) {
	fs.mkdirSync(dir, { recursive: true });
}
log(`data dirs ready under ${DATA}`);

let copied = 0;
if (fs.existsSync(SEED)) {
	for (const name of fs.readdirSync(SEED)) {
		if (!name.endsWith('.json')) continue;
		const dest = path.join(RUNTIME_FEEDS, name);
		if (fs.existsSync(dest)) continue;
		fs.copyFileSync(path.join(SEED, name), dest);
		copied += 1;
		log(`copied news feed catalog ${name}`);
	}
} else {
	log(`no seed catalogs at ${SEED} (optional)`);
}
if (copied === 0) log('news-feeds: catalogs already present or none to copy');

const envLocal = path.join(ROOT, '.env.local');
const envExample = path.join(ROOT, '.env.example');
if (!fs.existsSync(envLocal) && fs.existsSync(envExample)) {
	fs.copyFileSync(envExample, envLocal);
	log('wrote .env.local from .env.example — edit if needed');
} else if (fs.existsSync(envLocal)) {
	log('.env.local already present');
} else {
	log('no .env.example found — create .env.local manually if needed');
}

console.log(`
Next:
  pnpm install
  pnpm dev                 # http://localhost:3333
  open /data               # Wikipedia picker + first-run checklist
  pnpm new-user:smoke      # after the app is up
  pnpm wikipedia:download  # optional mini ZIM (~13GB)
`);
