#!/usr/bin/env node
/**
 * Downloads the companion free federal bridge datasets into `.data/nbi/`:
 *   1. USACE IENC Navigable Waterway Bridges (3,702 bridges w/ vertical & horizontal clearances)
 *   2. USCG 33 CFR Part 117 Drawbridge Operation Regulations (official eCFR XML)
 *   3. FRA / USDOT BTS NTAD Railroad Bridges (~69,510 U.S. railroad bridges)
 *
 * All endpoints are 100% free, public federal APIs (no API keys, no scraping).
 */

import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.join(process.cwd(), '.data', 'nbi');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function fetchJsonWithRetry(url, tries = 4) {
	let lastErr;
	for (let i = 0; i < tries; i++) {
		try {
			const res = await fetch(url, {
				headers: { 'User-Agent': 'AI-Research-Tool/1.0 (federal open data ingest)' },
				signal: AbortSignal.timeout(25000),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return await res.json();
		} catch (err) {
			lastErr = err;
			await new Promise((r) => setTimeout(r, 800 * (i + 1)));
		}
	}
	throw lastErr;
}

async function downloadUsaceIencBridges() {
	const outPath = path.join(OUT_DIR, 'usace-ienc-bridges.json');
	const base =
		'https://services7.arcgis.com/n1YM8pTrFmm7L4hs/arcgis/rest/services/USACE_IENC_Master_Service/FeatureServer/92/query';
	const countData = await fetchJsonWithRetry(`${base}?where=1%3D1&returnCountOnly=true&f=json`);
	const total = Number(countData.count || 0);
	console.log(`[USACE IENC] Downloading ${total.toLocaleString()} navigable waterway bridges...`);
	const features = [];
	const pageSize = 1000;
	for (let offset = 0; offset < total; offset += pageSize) {
		const q = `${base}?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&resultOffset=${offset}&resultRecordCount=${pageSize}&f=json`;
		const data = await fetchJsonWithRetry(q);
		const rows = Array.isArray(data.features) ? data.features : [];
		for (const f of rows) {
			// Compute polygon centroid (lat/lon) from first ring
			let lat = null;
			let lon = null;
			const ring = f.geometry?.rings?.[0];
			if (Array.isArray(ring) && ring.length > 0) {
				let sx = 0;
				let sy = 0;
				for (const pt of ring) {
					sx += Number(pt[0] || 0);
					sy += Number(pt[1] || 0);
				}
				lon = Number((sx / ring.length).toFixed(5));
				lat = Number((sy / ring.length).toFixed(5));
			}
			features.push({ ...(f.attributes || {}), lat, lon });
		}
		if (rows.length < pageSize) break;
	}
	fs.writeFileSync(outPath, JSON.stringify(features));
	console.log(`[USACE IENC] Saved ${features.length.toLocaleString()} bridges -> ${outPath}`);
	if (features[0]) console.log('[USACE IENC] Sample keys:', Object.keys(features[0]).slice(0, 18));
}

async function downloadUscgDrawbridges() {
	const outPath = path.join(OUT_DIR, 'uscg-33cfr117.xml');
	const url = 'https://www.ecfr.gov/api/versioner/v1/full/2026-11-01/title-33.xml?part=117';
	console.log('[USCG 33 CFR 117] Downloading official eCFR drawbridge operation regulations...');
	const res = await fetch(url, {
		headers: { 'User-Agent': 'AI-Research-Tool/1.0 (federal open data ingest)' },
		signal: AbortSignal.timeout(30000),
	});
	if (!res.ok) throw new Error(`eCFR HTTP ${res.status}`);
	const xml = await res.text();
	fs.writeFileSync(outPath, xml);
	console.log(`[USCG 33 CFR 117] Saved ${(xml.length / 1024).toFixed(1)} KB -> ${outPath}`);
}

async function downloadFraRailroadBridges() {
	const outPath = path.join(OUT_DIR, 'fra-railroad-bridges.ndjson');
	const base =
		'https://services.arcgis.com/xOi1kZaI0eWDREZv/ArcGIS/rest/services/NTAD_Railroad_Bridges/FeatureServer/0/query';
	const countData = await fetchJsonWithRetry(`${base}?where=1%3D1&returnCountOnly=true&f=json`);
	const total = Number(countData.count || 0);
	console.log(`[FRA/NTAD Rail Bridges] Downloading ${total.toLocaleString()} U.S. railroad bridges...`);
	const pageSize = 2000;
	const offsets = [];
	for (let off = 0; off < total; off += pageSize) offsets.push(off);

	const outStream = fs.createWriteStream(outPath, { encoding: 'utf8' });
	let downloaded = 0;
	const concurrency = 6;
	let cursor = 0;

	async function worker() {
		while (cursor < offsets.length) {
			const idx = cursor++;
			const off = offsets[idx];
			const q = `${base}?where=1%3D1&outFields=*&returnGeometry=false&resultOffset=${off}&resultRecordCount=${pageSize}&f=json`;
			const data = await fetchJsonWithRetry(q);
			const rows = Array.isArray(data.features) ? data.features : [];
			for (const f of rows) {
				if (f.attributes) {
					outStream.write(`${JSON.stringify(f.attributes)}\n`);
					downloaded += 1;
				}
			}
			if (downloaded % 16000 < pageSize) {
				console.log(`[FRA/NTAD Rail Bridges] ${downloaded.toLocaleString()} / ${total.toLocaleString()}`);
			}
		}
	}

	await Promise.all(Array.from({ length: concurrency }, () => worker()));
	await new Promise((resolve, reject) => {
		outStream.end((err) => (err ? reject(err) : resolve()));
	});
	console.log(`[FRA/NTAD Rail Bridges] Saved ${downloaded.toLocaleString()} bridges -> ${outPath}`);
}

async function main() {
	await Promise.all([
		downloadUsaceIencBridges(),
		downloadUscgDrawbridges(),
		downloadFraRailroadBridges(),
	]);
	console.log('All companion federal bridge feeds downloaded cleanly.');
}

main().catch((err) => {
	console.error('[download-us-bridges-feeds] fatal:', err);
	process.exit(1);
});
