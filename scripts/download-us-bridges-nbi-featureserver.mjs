#!/usr/bin/env node
/**
 * Resumable download of USDOT BTS NTAD National Bridge Inventory FeatureServer
 * (point geometry + full NBI attributes) into `.data/nbi/`.
 *
 * Uses OBJECTID keyset pagination (WHERE OBJECTID > last) — ArcGIS resultOffset
 * pagination silently under-fetches on this ~624k layer.
 *
 *   https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_National_Bridge_Inventory/FeatureServer/0
 *
 * Output:
 *   .data/nbi/2025-nbi-featureserver.ndjson
 *   .data/nbi/2025-nbi-featureserver.ndjson.meta.json
 *   .data/nbi/2025-nbi-featureserver.checkpoint.json
 *
 * Usage:
 *   node scripts/download-us-bridges-nbi-featureserver.mjs [--fresh] [--page-size=2000]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const OUT_DIR = path.join(process.cwd(), '.data', 'nbi');
fs.mkdirSync(OUT_DIR, { recursive: true });

const OUT_PATH = path.join(OUT_DIR, '2025-nbi-featureserver.ndjson');
const META_PATH = `${OUT_PATH}.meta.json`;
const CHECKPOINT_PATH = path.join(OUT_DIR, '2025-nbi-featureserver.checkpoint.json');
const MONITOR_PATH = path.join(process.cwd(), '.data', 'monitors', 'us-bridges-nbi-featureserver-download.json');

const BASE =
	'https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_National_Bridge_Inventory/FeatureServer/0/query';

const args = process.argv.slice(2);
const FRESH = args.includes('--fresh');
const pageArg = args.find((a) => a.startsWith('--page-size='));
const PAGE_SIZE = Math.max(100, Math.min(2000, Number(pageArg?.slice('--page-size='.length)) || 2000));

async function fetchJsonWithRetry(url, tries = 6) {
	let lastErr;
	for (let i = 0; i < tries; i++) {
		try {
			const res = await fetch(url, {
				headers: { 'User-Agent': 'AI-Research-Tool/1.0 (federal open data ingest)' },
				signal: AbortSignal.timeout(90000),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return await res.json();
		} catch (err) {
			lastErr = err;
			await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
		}
	}
	throw lastErr;
}

function writeMonitor(partial) {
	fs.mkdirSync(path.dirname(MONITOR_PATH), { recursive: true });
	fs.writeFileSync(MONITOR_PATH, JSON.stringify({ ...partial, updatedAt: new Date().toISOString() }, null, 2));
}

function writeCheckpoint(cp) {
	fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify({ ...cp, updatedAt: new Date().toISOString() }, null, 2));
}

function rowFromFeature(f) {
	const attrs = { ...(f.attributes || {}) };
	const g = f.geometry || {};
	if (typeof g.x === 'number' && typeof g.y === 'number') {
		attrs.lon = Number(g.x.toFixed(6));
		attrs.lat = Number(g.y.toFixed(6));
	}
	return attrs;
}

async function lastObjectIdFromFile(filePath) {
	if (!fs.existsSync(filePath)) return 0;
	let last = 0;
	let lines = 0;
	const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
	for await (const line of rl) {
		if (!line.trim()) continue;
		lines += 1;
		try {
			const oid = Number(JSON.parse(line).OBJECTID || 0);
			if (oid > last) last = oid;
		} catch {
			/* skip bad line */
		}
	}
	return { lastOid: last, lines };
}

async function main() {
	const countData = await fetchJsonWithRetry(`${BASE}?where=1%3D1&returnCountOnly=true&f=json`);
	const total = Number(countData.count || 0);
	if (!total) throw new Error('ArcGIS returned count=0');

	let lastOid = 0;
	let downloaded = 0;
	if (FRESH && fs.existsSync(OUT_PATH)) fs.unlinkSync(OUT_PATH);

	if (!FRESH && fs.existsSync(OUT_PATH)) {
		console.log('[NBI FeatureServer] Scanning existing file for resume OBJECTID...');
		const scan = await lastObjectIdFromFile(OUT_PATH);
		lastOid = scan.lastOid;
		downloaded = scan.lines;
		console.log(`[NBI FeatureServer] Resume after OBJECTID=${lastOid} lines=${downloaded.toLocaleString()}`);
	} else {
		writeCheckpoint({ lastOid: 0, downloaded: 0, total, mode: 'objectid-keyset' });
	}

	console.log(
		`[NBI FeatureServer] total=${total.toLocaleString()} pageSize=${PAGE_SIZE} mode=OBJECTID-keyset startAfter=${lastOid}`,
	);

	const outStream = fs.createWriteStream(OUT_PATH, { flags: downloaded > 0 ? 'a' : 'w', encoding: 'utf8' });
	const startedAt = Date.now();
	let pages = 0;
	let emptyStreak = 0;
	writeMonitor({ state: 'running', downloaded, total, lastOid, pct: Number(((downloaded / total) * 100).toFixed(2)), mode: 'objectid-keyset' });

	while (downloaded < total && emptyStreak < 3) {
		const where = lastOid > 0 ? `OBJECTID>${lastOid}` : '1=1';
		const q =
			`${BASE}?where=${encodeURIComponent(where)}` +
			`&outFields=*&returnGeometry=true&outSR=4326` +
			`&orderByFields=OBJECTID` +
			`&resultRecordCount=${PAGE_SIZE}&f=json`;
		const data = await fetchJsonWithRetry(q);
		const features = Array.isArray(data.features) ? data.features : [];
		if (features.length === 0) {
			emptyStreak += 1;
			console.log(`[NBI FeatureServer] empty page after OBJECTID=${lastOid} streak=${emptyStreak}`);
			continue;
		}
		emptyStreak = 0;
		pages += 1;
		let pageMax = lastOid;
		for (const f of features) {
			const row = rowFromFeature(f);
			const oid = Number(row.OBJECTID || 0);
			if (oid > pageMax) pageMax = oid;
			outStream.write(`${JSON.stringify(row)}\n`);
			downloaded += 1;
		}
		lastOid = pageMax;
		if (pages % 5 === 0 || features.length < PAGE_SIZE) {
			writeCheckpoint({ lastOid, downloaded, total, mode: 'objectid-keyset' });
			writeMonitor({
				state: 'running',
				downloaded,
				total,
				lastOid,
				pct: Number(((downloaded / total) * 100).toFixed(2)),
				mode: 'objectid-keyset',
			});
			console.log(
				`[NBI FeatureServer] ${downloaded.toLocaleString()} / ${total.toLocaleString()} (${((downloaded / total) * 100).toFixed(1)}%) lastOid=${lastOid}`,
			);
		}
		if (features.length < PAGE_SIZE) break;
	}

	await new Promise((resolve, reject) => outStream.end((err) => (err ? reject(err) : resolve())));

	const lineCount = await new Promise((resolve, reject) => {
		let n = 0;
		const rl = fs.createReadStream(OUT_PATH);
		rl.on('data', (buf) => {
			for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
		});
		rl.on('end', () => resolve(n));
		rl.on('error', reject);
	});

	const sha = crypto.createHash('sha256');
	await new Promise((resolve, reject) => {
		const s = fs.createReadStream(OUT_PATH);
		s.on('data', (chunk) => sha.update(chunk));
		s.on('end', resolve);
		s.on('error', reject);
	});

	const elapsedSec = Number(((Date.now() - startedAt) / 1000).toFixed(1));
	const ok = lineCount === total;
	const meta = {
		dataset: 'National Bridge Inventory (NTAD FeatureServer)',
		provider: 'USDOT Bureau of Transportation Statistics / NTAD; FHWA source',
		sourceUrl:
			'https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_National_Bridge_Inventory/FeatureServer/0',
		format: 'NDJSON; one ArcGIS feature attributes object per line (+ lat/lon from point geometry)',
		pagination: 'OBJECTID keyset (WHERE OBJECTID>last ORDER BY OBJECTID)',
		arcgisCount: total,
		recordCount: lineCount,
		downloadedAt: new Date().toISOString(),
		elapsedSec,
		sha256: sha.digest('hex'),
		geometry: 'esriGeometryPoint (WGS84)',
	};
	fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2));
	writeCheckpoint({ lastOid, downloaded: lineCount, total, complete: true, ok, mode: 'objectid-keyset' });
	writeMonitor({
		state: ok ? 'completed' : 'failed',
		downloaded: lineCount,
		total,
		lastOid,
		pct: Number(((lineCount / total) * 100).toFixed(2)),
		elapsedSec,
		ok,
		error: ok ? null : `line count ${lineCount} != arcgis ${total}`,
	});

	console.log(
		`[NBI FeatureServer] Done lines=${lineCount.toLocaleString()} expected=${total.toLocaleString()} ok=${ok} -> ${OUT_PATH}`,
	);
	if (!ok) process.exitCode = 2;
}

main().catch((err) => {
	console.error('[download-us-bridges-nbi-featureserver] fatal:', err);
	writeMonitor({ state: 'failed', error: String(err?.message || err) });
	process.exit(1);
});
