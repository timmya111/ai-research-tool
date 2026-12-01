#!/usr/bin/env node
/**
 * Resumable Background Ollama Timeline & History Worker for U.S. Bridges
 * (FHWA NBI + USACE IENC + USCG 33 CFR Part 117 + FRA Railroad Bridges)
 *
 * Processes imported U.S. bridge `region` profiles in strict priority order:
 *   Priority 1: Federal (USACE/NPS/USFS/BIA/BOR/TVA/DOD), National Register Historic,
 *               Major Spans (Suspension/Cable-Stayed/Arch/Truss/Movable or >=500 ft),
 *               USACE IENC / USCG Navigable Waterway & Drawbridges, Amtrak bridges
 *   Priority 2: Interstate / U.S. Highway / Poor-condition / High-ADT (>=25k) & named FRA rail bridges
 *   Priority 3: State highway, Fair-condition & remaining waterway rail bridges
 *   Priority 4: Local/county smaller bridges & culverts
 *
 * Uses 100% free/local Ollama (`/api/chat` with strict JSON Schema `format` + `think: false`)
 * + local offline Wikipedia (`kiwix-serve`) for Priority 1-2 bridges with strict state/river verification.
 * Writes live JSON progress to `.data/monitors/us-bridges-ollama.json`.
 *
 * Usage:
 *   node scripts/enrich-us-bridges-ollama.mjs [--limit=N] [--max-priority=4] [--bridge-source=fra-railroad|fhwa-nbi|usace-ienc] [--model=ornith:latest] [--small-model=lfm3:latest]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const DB_PATH = path.join(ROOT, '.data', 'profiles', 'profiles.sqlite');
const OLLAMA_BASE = String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const KIWIX_BASE = String(process.env.KIWIX_SERVE_ORIGIN || 'http://127.0.0.1:8765').replace(/\/$/, '');

const args = process.argv.slice(2);
const getArg = (prefix, fallback = '') => {
	const found = args.find((a) => a.startsWith(prefix));
	return found ? found.slice(prefix.length) : fallback;
};

const LIMIT = Number(getArg('--limit=', '0')) || 0;
const MAX_PRIORITY = Math.max(1, Math.min(4, Number(getArg('--max-priority=', '4')) || 4));
const BRIDGE_SOURCE = String(getArg('--bridge-source=', process.env.BRIDGES_SOURCE || '') || '').trim();
const PRIMARY_MODEL = getArg('--model=', process.env.BRIDGES_OLLAMA_MODEL || 'ornith:latest');
const SMALL_MODEL = getArg('--small-model=', process.env.BRIDGES_SMALL_MODEL || 'lfm3:latest');
const SKIP_WIKI = args.includes('--no-wiki');
const ALLOW_LIVE_WIKI = !args.includes('--offline-only');

// Source-scoped monitor so FRA / NBI / IENC workers do not clobber each other.
const MONITOR_BASENAME = BRIDGE_SOURCE
	? `us-bridges-${BRIDGE_SOURCE}-ollama.json`
	: 'us-bridges-ollama.json';
const MONITOR_PATH = path.join(ROOT, '.data', 'monitors', MONITOR_BASENAME);
const LIVE_MONITOR_PATH = path.join(os.tmpdir(), 'ai-research-ollama-monitors', MONITOR_BASENAME);

const BRIDGE_HISTORY_SCHEMA = {
	type: 'object',
	properties: {
		lead: { type: 'string' },
		milestones: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					date: { type: 'string' },
					title: { type: 'string' },
					summary: { type: 'string' },
				},
				required: ['date', 'title', 'summary'],
			},
		},
	},
	required: ['lead', 'milestones'],
};

let stopRequested = false;
process.on('SIGINT', () => { stopRequested = true; });
process.on('SIGTERM', () => { stopRequested = true; });

function normalizeText(raw) {
	return String(raw || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function stripHtml(html) {
	return String(html || '')
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, ' ')
		.trim();
}

async function isKiwixUp() {
	try {
		const res = await fetch(`${KIWIX_BASE}/`, { signal: AbortSignal.timeout(2000) });
		return res.ok;
	} catch {
		return false;
	}
}

function wikiMatchesBridge(extract, title, meta) {
	const hay = `${title} ${extract}`.toLowerCase();
	if (!/\b(?:bridge|viaduct|causeway|drawbridge|tunnel|crossing|truss|suspension|arch|span|railroad)\b/.test(hay)) {
		return false;
	}
	const state = String(meta.state || '').toLowerCase();
	const county = String(meta.county || '').replace(/\s+county$/i, '').toLowerCase();
	const feat = String(meta.featureCrossed || '').toLowerCase();
	const hasState = state && state.length >= 4 && hay.includes(state);
	const hasCounty = county && county.length >= 4 && hay.includes(county);
	const hasFeat = feat && feat.length >= 5 && hay.includes(feat);
	return Boolean(hasState && (hasCounty || hasFeat || (meta.yearBuilt && hay.includes(String(meta.yearBuilt)))));
}

async function lookupBridgeWikipedia(bridgeName, meta, kiwixAvailable) {
	// Skip generic highway-number-only bridge names unlikely to have dedicated Wikipedia articles
	const baseName = String(bridgeName || '')
		.replace(/\s*\([^)]*\)\s*$/, '')
		.trim();
	if (!baseName || baseName.length < 6) return null;
	if (/^(?:CR|SR|SH|FM|I-\d+|US-\d+|County|State|Local|Town|City|Railroad|BNSF|UP|NS|CSX|CN|CPKC)\b/i.test(baseName) && !meta.usaceIencFeatureId) {
		return null;
	}
	const searchTitle = /\b(?:bridge|viaduct|causeway|tunnel)\b/i.test(baseName) ? baseName : `${baseName} Bridge`;

	if (kiwixAvailable) {
		try {
			const res = await fetch(`${KIWIX_BASE}/search?pattern=${encodeURIComponent(searchTitle)}&pageLength=8`, {
				signal: AbortSignal.timeout(4000),
			});
			if (res.ok) {
				const body = await res.text();
				const normTarget = normalizeText(searchTitle);
				const normBase = normalizeText(baseName);
				const links = [...body.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
					.map((m) => ({ href: m[1], title: stripHtml(m[2]) }))
					.filter((h) => {
						const nt = normalizeText(h.title);
						if (!nt || /\b(?:in popular culture|list of|category|template|disambiguation)\b/i.test(h.title)) return false;
						return nt === normTarget || nt === normBase || nt.startsWith(`${normTarget} `);
					});
				for (const hit of links.slice(0, 2)) {
					const pageUrl = hit.href.startsWith('http') ? hit.href : `${KIWIX_BASE}${hit.href.startsWith('/') ? '' : '/'}${hit.href}`;
					const pRes = await fetch(pageUrl, { signal: AbortSignal.timeout(4000) });
					if (!pRes.ok) continue;
					const text = stripHtml(await pRes.text()).slice(0, 5000);
					if (wikiMatchesBridge(text, hit.title, meta)) {
						return {
							title: hit.title,
							url: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/\s+/g, '_'))}`,
							extract: text.slice(0, 4200),
							source: 'kiwix-local',
						};
					}
				}
			}
		} catch {
			/* fall through */
		}
	}

	if (ALLOW_LIVE_WIKI && Number(meta.nbiPriorityRank || 4) === 1 && meta.usaceIencFeatureId) {
		try {
			const url = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=4200&redirects=1&titles=${encodeURIComponent(searchTitle)}&format=json`;
			const res = await fetch(url, {
				headers: { 'User-Agent': 'AI-Research-Tool/1.0 (local US bridge history; +http://localhost:3333)' },
				signal: AbortSignal.timeout(6000),
			});
			if (res.ok) {
				const data = await res.json();
				const page = Object.values(data?.query?.pages || {})[0];
				if (page && page.missing == null && page.extract && wikiMatchesBridge(page.extract, page.title || searchTitle, meta)) {
					return {
						title: String(page.title || searchTitle),
						url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page.title || searchTitle).replace(/\s+/g, '_'))}`,
						extract: String(page.extract).slice(0, 4200),
						source: 'wikipedia-api',
					};
				}
			}
		} catch {
			/* non-fatal */
		}
	}
	return null;
}

async function resolveOllamaModel(preferred) {
	try {
		const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return preferred;
		const data = await res.json();
		const names = (data.models || []).map((m) => String(m.name || ''));
		if (names.includes(preferred)) return preferred;
		const base = preferred.split(':')[0];
		return names.find((n) => n.startsWith(`${base}:`) || n === base) || names[0] || preferred;
	} catch {
		return preferred;
	}
}

async function synthesizeBridgeTimelineWithOllama({ name, meta, wiki, model }) {
	const facts = [
		`Bridge Name: ${name}`,
		`Source Dataset: ${meta.bridgeSource}`,
		meta.nbiId ? `FHWA NBI Structure ID: ${meta.nbiId}` : '',
		meta.fraBridgeId ? `FRA Railroad Bridge ID: ${meta.fraBridgeId}` : '',
		meta.usaceIencFeatureId ? `USACE IENC Feature ID: ${meta.usaceIencFeatureId}` : '',
		meta.state ? `State: ${meta.state}` : '',
		meta.county ? `County: ${meta.county}` : '',
		meta.locationDesc ? `Location Description: ${meta.locationDesc}` : '',
		meta.facilityCarried ? `Facility Carried: ${meta.facilityCarried}` : '',
		meta.featureCrossed ? `Feature Crossed: ${meta.featureCrossed}` : '',
		meta.ownerLabel ? `Owner: ${meta.ownerLabel}` : '',
		meta.rrOwnerName ? `Railroad Operator: ${meta.rrOwnerName}` : '',
		meta.subdivision ? `Rail Subdivision: ${meta.subdivision}` : '',
		meta.structureKind || meta.structureType ? `Structure Type: ${[meta.structureKind, meta.structureType].filter(Boolean).join(' ')}` : '',
		meta.designType ? `Design Type: ${meta.designType}` : '',
		meta.yearBuilt ? `Year Built: ${meta.yearBuilt}` : '',
		meta.yearReconstructed ? `Year Reconstructed: ${meta.yearReconstructed}` : '',
		meta.structureLenFt ? `Total Length: ${meta.structureLenFt} ft` : '',
		meta.maxSpanFt ? `Max Span Length: ${meta.maxSpanFt} ft` : '',
		meta.mainSpans ? `Main Spans: ${meta.mainSpans}` : '',
		meta.adt ? `Average Daily Traffic (ADT): ${meta.adt} (${meta.yearAdt || 'recent'})` : '',
		meta.condition ? `FHWA Condition: ${meta.condition} (Deck ${meta.deckCond || 'N'}, Super ${meta.superCond || 'N'}, Sub ${meta.subCond || 'N'})` : '',
		meta.inspectDate ? `Most Recent Inspection: ${meta.inspectDate}` : '',
		meta.historyLabel && meta.historyCode !== '5' ? `Historic Status: ${meta.historyLabel}` : '',
		meta.isNavigable ? `Navigable Waterway: Yes (USCG Navigation Control)` : '',
		meta.usaceIencRiverMile ? `USACE River Mile: ${meta.usaceIencRiverMile}` : '',
		meta.navVertClrM ? `Navigable Vertical Clearance: ${meta.navVertClrM >= 300 ? 'Unlimited (open movable span)' : `${(meta.navVertClrM * 3.28084).toFixed(1)} ft (${meta.navVertClrM} m)`}` : '',
		meta.navHorizClrM ? `Navigable Horizontal Clearance: ${(meta.navHorizClrM * 3.28084).toFixed(1)} ft (${meta.navHorizClrM} m)` : '',
		meta.uscgCfrSection ? `USCG Drawbridge Regulation: 33 CFR § ${meta.uscgCfrSection}` : '',
	]
		.filter(Boolean)
		.join('\n');

	const wikiBlock = wiki
		? `\n\n=== VERIFIED WIKIPEDIA ARTICLE (${wiki.title} — ${wiki.url}) ===\n${wiki.extract}`
		: '';

	const prompt = `Write a concise, strictly factual U.S. infrastructure dossier and chronological timeline for the bridge below using ONLY the official federal record${wiki ? ' and verified Wikipedia article' : ''} provided.

Rules:
- "lead": 2–3 sentences naming **${name}** in bold, stating its EXACT location, feature crossed, structure type, dimensions, ownership/railroad operator, and navigable/historic status strictly from the FEDERAL RECORD below. NEVER invent measurements, counties, or facts from memory.
- "milestones": 2 to 8 dated milestones sorted NEWEST first. Every milestone MUST have a real date from the evidence below (YYYY, YYYY-MM, or YYYY-MM-DD). Preserve all official federal dates (construction year, reconstruction year, FHWA inspection date, USACE survey date) plus verified historical events (dedications, NRHP listings, drawbridge rules, rehabilitations, floods/collisions) from the Wikipedia article if provided. NEVER fabricate dates or laws.

=== OFFICIAL FEDERAL BRIDGE RECORD ===
${facts}${wikiBlock}`;

	const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model,
			stream: false,
			think: false,
			format: BRIDGE_HISTORY_SCHEMA,
			keep_alive: '30m',
			options: { num_ctx: wiki ? 8192 : 4096, temperature: 0.2 },
			messages: [
				{
					role: 'system',
					content: 'You are a careful U.S. civil-engineering and transportation historian. Never fabricate dates, laws, or measurements. Output valid JSON matching the schema.',
				},
				{ role: 'user', content: prompt },
			],
		}),
		signal: AbortSignal.timeout(90_000),
	});
	if (!res.ok) {
		throw new Error(`Ollama HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
	}
	const raw = await res.json();
	const parsed = JSON.parse(String(raw?.message?.content || '').trim());
	const lead = String(parsed?.lead || '').replace(/\s+/g, ' ').trim();
	const milestones = [];
	const seen = new Set();
	for (const m of Array.isArray(parsed?.milestones) ? parsed.milestones : []) {
		const date = String(m?.date || '').trim();
		const title = String(m?.title || '').replace(/\s+/g, ' ').trim();
		const summary = String(m?.summary || '').replace(/\s+/g, ' ').trim();
		if (!date || !/\b(1[6-9]\d{2}|20[0-2]\d)\b/.test(date) || !summary) continue;
		const k = `${date}|${title.toLowerCase().slice(0, 36)}`;
		if (seen.has(k)) continue;
		seen.add(k);
		milestones.push({ date, title: title.slice(0, 140), summary: summary.slice(0, 500) });
	}
	milestones.sort((a, b) => b.date.localeCompare(a.date));
	return { lead, milestones };
}

function rebuildBridgeSummary(currentSummary, lead, milestones, meta, wiki) {
	const specMatch = String(currentSummary || '').match(/(###\s+Bridge Specifications[\s\S]*?)(?=\n##\s+Sources|\n*$)/i);
	const specSection = specMatch ? specMatch[1].trim() : '';
	const srcMatch = String(currentSummary || '').match(/##\s+Sources[\s\S]*$/i);
	const existingSources = srcMatch
		? [...srcMatch[0].matchAll(/https?:\/\/\S+/g)].map((m) => m[0])
		: [];
	if (wiki?.url && !existingSources.includes(wiki.url)) existingSources.push(wiki.url);

	const lines = [lead, ''];
	if (milestones.length > 0) {
		lines.push('## Timeline');
		for (const m of milestones) {
			const hasTitle = m.title && m.summary.toLowerCase().includes(m.title.toLowerCase().slice(0, 20));
			lines.push(hasTitle ? `- **${m.date}** — ${m.summary}` : `- **${m.date}** — **${m.title}:** ${m.summary}`);
		}
		lines.push('');
	}
	if (specSection) lines.push(specSection, '');
	if (existingSources.length) {
		lines.push('## Sources', ...existingSources.map((u) => `- ${u}`));
	}
	return lines.join('\n').trim();
}

async function main() {
	const db = new DatabaseSync(DB_PATH);
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 60000;');

	const primaryModel = await resolveOllamaModel(PRIMARY_MODEL);
	const smallModel = await resolveOllamaModel(SMALL_MODEL);
	const kiwixAvailable = SKIP_WIKI ? false : await isKiwixUp();

	const sourceFilterSql = BRIDGE_SOURCE
		? ` AND json_extract(metadata_json, '$.bridgeSource') = '${BRIDGE_SOURCE.replace(/'/g, "''")}'`
		: ` AND json_extract(metadata_json, '$.bridgeSource') IS NOT NULL`;
	const totalBridges = db
		.prepare(
			`SELECT COUNT(*) as c FROM profiles WHERE profile_type = 'region'${sourceFilterSql}`,
		)
		.get().c;
	const alreadyEnriched = db
		.prepare(
			`SELECT COUNT(*) as c FROM profiles WHERE profile_type = 'region'${sourceFilterSql} AND json_extract(metadata_json, '$.nbiOllamaEnrichedAt') IS NOT NULL`,
		)
		.get().c;

	console.log(
		`US Bridges Ollama Worker starting — primary=${primaryModel}, small=${smallModel}, kiwix=${kiwixAvailable}, bridgeSource=${BRIDGE_SOURCE || 'all'}, total=${totalBridges.toLocaleString()}, alreadyEnriched=${alreadyEnriched.toLocaleString()}, maxPriority=${MAX_PRIORITY}, limit=${LIMIT || 'all'}`,
	);

	const updateProfile = db.prepare('UPDATE profiles SET summary = ?, metadata_json = ?, updated_at = ? WHERE id = ?');
	const deleteOldTl = db.prepare(
		"DELETE FROM timeline_entries WHERE profile_id = ? AND source_corpus IN ('fhwa-nbi-2025', 'fra-ntad-bridges-2025', 'usace-ienc-bridges', 'us-bridges-ollama', 'summary-timeline')",
	);
	const insertTl = db.prepare(`
		INSERT OR IGNORE INTO timeline_entries (id, dedupe_key, profile_id, event_date, date_precision, title, summary, angle, entry_kind, confidence, source_corpus, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'infrastructure', 'observation', 0.92, 'us-bridges-ollama', ?, ?)
	`);
	const insertIdent = db.prepare(`
		INSERT OR IGNORE INTO profile_identifiers (id, profile_id, scheme, value, normalized_value, source_corpus)
		VALUES (?, ?, 'url', ?, ?, 'us-bridges-ollama')
	`);

	const selectBatch = db.prepare(`
		SELECT id, slug, name, summary, metadata_json
		FROM profiles
		WHERE profile_type = 'region'
		  ${BRIDGE_SOURCE ? `AND json_extract(metadata_json, '$.bridgeSource') = ?` : `AND json_extract(metadata_json, '$.bridgeSource') IS NOT NULL`}
		  AND json_extract(metadata_json, '$.nbiOllamaEnrichedAt') IS NULL
		  AND COALESCE(CAST(json_extract(metadata_json, '$.nbiPriorityRank') AS INTEGER), 4) <= ?
		ORDER BY
		  COALESCE(CAST(json_extract(metadata_json, '$.nbiPriorityRank') AS INTEGER), 4) ASC,
		  COALESCE(CAST(json_extract(metadata_json, '$.structureLenFt') AS REAL), 0) DESC
		LIMIT ?
	`);

	const startedAt = Date.now();
	const recentCompletions = [];
	const RATE_WINDOW_MS = 5 * 60_000;
	const PAUSE_GAP_MS = 2 * 60_000;
	const recordCompletion = () => {
		const now = Date.now();
		if (recentCompletions.length && now - recentCompletions[recentCompletions.length - 1] > PAUSE_GAP_MS) {
			recentCompletions.length = 0;
		}
		recentCompletions.push(now);
		while (recentCompletions.length > 30 || (recentCompletions.length > 2 && now - recentCompletions[0] > RATE_WINDOW_MS)) {
			recentCompletions.shift();
		}
	};
	const computeRatePerMin = () => {
		const now = Date.now();
		while (recentCompletions.length > 0 && now - recentCompletions[0] > RATE_WINDOW_MS) {
			recentCompletions.shift();
		}
		if (recentCompletions.length >= 2) {
			const spanMs = recentCompletions[recentCompletions.length - 1] - recentCompletions[0];
			if (spanMs >= 3_000) {
				return Number((((recentCompletions.length - 1) / spanMs) * 60_000).toFixed(1));
			}
		}
		const elapsedMin = Math.max(0.01, (now - startedAt) / 60_000);
		return Number((processed / elapsedMin).toFixed(1));
	};
	let processed = 0;
	let wikiHits = 0;
	let errors = 0;
	let lastBridge = '';
	let currentStep = 'Loading priority queue batch';
	let currentModel = primaryModel;

	const writeMonitor = (state = 'running', persistArchive = false) => {
		const ratePerMin = computeRatePerMin();
		const enrichedTotal = alreadyEnriched + processed;
		const remaining = Math.max(0, totalBridges - enrichedTotal);
		const payload = JSON.stringify(
			{
				state,
				pid: process.pid,
				primaryModel,
				smallModel,
				currentModel,
				currentStep,
				kiwixAvailable,
				totalBridges,
				enrichedTotal,
				remaining,
				processedThisRun: processed,
				wikiHitsThisRun: wikiHits,
				errorsThisRun: errors,
				ratePerMin,
				etaHours: ratePerMin > 0 ? Number((remaining / ratePerMin / 60).toFixed(1)) : null,
				lastBridge,
				updatedAt: new Date().toISOString(),
			},
			null,
			2,
		);
		// Live heartbeat in /tmp (Next.js idle) + always mirror archive for watchers
		fs.mkdirSync(path.dirname(LIVE_MONITOR_PATH), { recursive: true });
		const tmpLive = `${LIVE_MONITOR_PATH}.tmp`;
		fs.writeFileSync(tmpLive, payload);
		fs.renameSync(tmpLive, LIVE_MONITOR_PATH);
		void persistArchive;
		fs.mkdirSync(path.dirname(MONITOR_PATH), { recursive: true });
		const tmpArch = `${MONITOR_PATH}.tmp`;
		fs.writeFileSync(tmpArch, payload);
		fs.renameSync(tmpArch, MONITOR_PATH);
	};

	writeMonitor('running', true);

	while (!stopRequested) {
		const fetchSize = LIMIT > 0 ? Math.min(25, LIMIT - processed) : 25;
		if (fetchSize <= 0) break;
		currentStep = 'Querying next priority batch from SQLite';
		writeMonitor('running');
		const batch = BRIDGE_SOURCE
			? selectBatch.all(BRIDGE_SOURCE, MAX_PRIORITY, fetchSize)
			: selectBatch.all(MAX_PRIORITY, fetchSize);
		if (!batch.length) break;

		for (const row of batch) {
			if (stopRequested) break;
			if (LIMIT > 0 && processed >= LIMIT) break;
			let meta = {};
			try { meta = JSON.parse(String(row.metadata_json || '{}')); } catch {}
			const prio = Number(meta.nbiPriorityRank || 4);
			lastBridge = `${row.name} (${meta.nbiId || meta.fraBridgeId || meta.usaceIencFeatureId || row.slug})`;

			try {
				currentStep = 'Step 1/3: Checking offline Wikipedia (Kiwix)';
				writeMonitor('running');
				const wiki = SKIP_WIKI || prio > 2 ? null : await lookupBridgeWikipedia(row.name, meta, kiwixAvailable);
				if (wiki) wikiHits += 1;

				const modelToUse = prio === 1 || wiki ? primaryModel : smallModel;
				currentModel = modelToUse;
				currentStep = `Step 2/3: Synthesizing timeline via Ollama (${modelToUse})`;
				writeMonitor('running');
				const { lead, milestones } = await synthesizeBridgeTimelineWithOllama({
					name: row.name,
					meta,
					wiki,
					model: modelToUse,
				});

				currentStep = 'Step 3/3: Writing timeline & specs to SQLite';
				writeMonitor('running');

				const now = new Date().toISOString();
				const nextSummary =
					lead && milestones.length > 0 && !meta.userTouchedAt
						? rebuildBridgeSummary(row.summary, lead, milestones, meta, wiki)
						: String(row.summary || '');

				const nextMeta = {
					...meta,
					nbiOllamaEnrichedAt: now,
					nbiOllamaModel: modelToUse,
					...(wiki ? { wikipediaTitle: wiki.title, wikipediaUrl: wiki.url } : {}),
				};

				db.exec('BEGIN IMMEDIATE');
				try {
					updateProfile.run(nextSummary, JSON.stringify(nextMeta), now, row.id);
					if (milestones.length > 0 && !meta.userTouchedAt) {
						deleteOldTl.run(row.id);
						for (const m of milestones) {
							const yMatch = m.date.match(/(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
							const iso = yMatch ? (yMatch[3] ? yMatch[0] : yMatch[2] ? `${yMatch[1]}-${yMatch[2]}` : yMatch[1]) : null;
							const prec = yMatch?.[3] ? 'day' : yMatch?.[2] ? 'month' : yMatch?.[1] ? 'year' : 'unknown';
							const dedupe = crypto.createHash('md5').update(`${row.id}|${m.date}|${m.title}`).digest('hex');
							insertTl.run(
								crypto.randomUUID(),
								dedupe,
								row.id,
								iso,
								prec,
								m.title || m.summary.slice(0, 120),
								m.summary,
								JSON.stringify({ fromSummaryTimeline: true, rawDateLabel: m.date, nbiId: meta.nbiId || null, model: modelToUse, sourceUrl: wiki?.url || null }),
								now,
							);
						}
					}
					if (wiki?.url) {
						insertIdent.run(crypto.randomUUID(), row.id, wiki.url, wiki.url.toLowerCase());
					}
					db.exec('COMMIT');
				} catch (dbErr) {
					db.exec('ROLLBACK');
					throw dbErr;
				}

				processed += 1;
				recordCompletion();
				if (processed % 10 === 0 || (LIMIT > 0 && processed === LIMIT)) {
					writeMonitor('running');
					console.log(
						`[${processed}] enriched ${row.slug} (p${prio}, model=${modelToUse}, wiki=${wiki ? 'yes' : 'no'}, milestones=${milestones.length})`,
					);
				}
			} catch (err) {
				errors += 1;
				console.error(`[error] ${row.slug}:`, err instanceof Error ? err.message : String(err));
				const now = new Date().toISOString();
				meta.nbiOllamaEnrichedAt = now;
				meta.nbiOllamaError = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
				updateProfile.run(String(row.summary || ''), JSON.stringify(meta), now, row.id);
				writeMonitor('running');
			}
		}
	}

	writeMonitor(stopRequested ? 'stopped' : 'completed');
	console.log(`Worker finished (${stopRequested ? 'stopped' : 'completed'}): processed=${processed}, wikiHits=${wikiHits}, errors=${errors}`);
}

main().catch((err) => {
	console.error('[enrich-us-bridges-ollama] fatal:', err);
	process.exit(1);
});
