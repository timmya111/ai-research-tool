#!/usr/bin/env node
/**
 * Resumable Background Ollama Timeline & History Worker for US Dams (USACE NID)
 *
 * Processes imported US dam `region` profiles in priority order:
 *   Priority 1: Federal (USACE / USBR / TVA / BIA / USFS) & major dams (>=50k acre-ft or >=100 ft)
 *   Priority 2: High-Hazard Potential dams
 *   Priority 3: Significant-Hazard dams
 *   Priority 4: Low-Hazard / smaller dams
 *
 * For each dam:
 *   1. Checks local offline Wikipedia (kiwix-serve) or Wikipedia summary API (for Priority 1-2 dams)
 *      with strict state/river verification so namesakes never cross-contaminate.
 *   2. Calls local Ollama `/api/chat` with strict JSON Schema `format` + `think: false`
 *      grounded ONLY in official NID specs/dates + verified Wikipedia text.
 *   3. Upgrades the profile's Overview (`Lead + ## Timeline + ### Dam Specifications + ## Sources`),
 *      resyncs `summary-timeline` entries, and marks `metadata.nidOllamaEnrichedAt` so runs are
 *      100% resumable across restarts.
 *   4. Writes live progress to `.data/monitors/us-dams-ollama.json`.
 *
 * Usage:
 *   node scripts/enrich-us-dams-ollama.mjs [--limit=N] [--max-priority=4] [--model=ornith:latest] [--small-model=lfm3:latest]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const DB_PATH = path.join(ROOT, '.data', 'profiles', 'profiles.sqlite');
const MONITOR_PATH = path.join(ROOT, '.data', 'monitors', 'us-dams-ollama.json');
const LIVE_MONITOR_PATH = path.join(os.tmpdir(), 'ai-research-ollama-monitors', 'us-dams-ollama.json');
const OLLAMA_BASE = String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const KIWIX_BASE = String(process.env.KIWIX_SERVE_ORIGIN || 'http://127.0.0.1:8765').replace(/\/$/, '');

const args = process.argv.slice(2);
const getArg = (prefix, fallback = '') => {
	const found = args.find((a) => a.startsWith(prefix));
	return found ? found.slice(prefix.length) : fallback;
};

const LIMIT = Number(getArg('--limit=', '0')) || 0;
const MAX_PRIORITY = Math.max(1, Math.min(4, Number(getArg('--max-priority=', '4')) || 4));
const PRIMARY_MODEL = getArg('--model=', process.env.DAMS_OLLAMA_MODEL || 'ornith:latest');
const SMALL_MODEL = getArg('--small-model=', process.env.DAMS_SMALL_MODEL || 'lfm3:latest');
const SKIP_WIKI = args.includes('--no-wiki');
const ALLOW_LIVE_WIKI = !args.includes('--offline-only');

const DAM_HISTORY_SCHEMA = {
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

function wikiMatchesDam(extract, title, meta) {
	const hay = `${title} ${extract}`.toLowerCase();
	if (!/\b(?:dam|reservoir|lock|spillway|hydroelectric|impoundment|levee|weir)\b/.test(hay)) return false;
	const state = String(meta.state || '').toLowerCase();
	const county = String(meta.county || '').toLowerCase();
	const river = String(meta.river || '').toLowerCase().replace(/^tr-/, '').trim();
	const hasState = state && state.length >= 4 && hay.includes(state);
	const hasCounty = county && county.length >= 4 && hay.includes(county);
	const hasRiver = river && river.length >= 5 && hay.includes(river);
	return Boolean(hasState || hasCounty || hasRiver);
}

async function lookupDamWikipedia(damName, meta, kiwixAvailable) {
	const baseName = String(damName || '')
		.replace(/\s*\([^)]*\)\s*$/, '')
		.replace(/\s+No\.?\s*\d+$/i, '')
		.trim();
	if (!baseName || baseName.length < 4) return null;
	// Skip generic numbered watershed/farm pond names unlikely to have dedicated Wikipedia articles
	if (/^(?:site|structure|pond|detention|retention|farm|ws|scs|nrcs|unnamed|dam\s+#?\d)/i.test(baseName)) {
		return null;
	}
	const searchTitle = /\bdam\b/i.test(baseName) ? baseName : `${baseName} Dam`;

	// 1. Try local offline Kiwix first (zero network latency, 100% local)
	if (kiwixAvailable) {
		try {
			const q = encodeURIComponent(searchTitle);
			const res = await fetch(`${KIWIX_BASE}/search?pattern=${q}&pageLength=10`, {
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
						if (!nt || /\b(?:in popular culture|list of|category|template|disambiguation|bypass|bridge)\b/i.test(h.title)) {
							return false;
						}
						return nt === normTarget || nt === normBase || nt.startsWith(`${normTarget} `) || nt.startsWith(`${normBase} `);
					})
					.sort((a, b) => {
						const na = normalizeText(a.title);
						const nb = normalizeText(b.title);
						const score = (n) => (n === normTarget ? 0 : n === normBase ? 1 : n.length);
						return score(na) - score(nb);
					});
				for (const hit of links.slice(0, 2)) {
					const pageUrl = hit.href.startsWith('http') ? hit.href : `${KIWIX_BASE}${hit.href.startsWith('/') ? '' : '/'}${hit.href}`;
					const pRes = await fetch(pageUrl, { signal: AbortSignal.timeout(4000) });
					if (!pRes.ok) continue;
					const html = await pRes.text();
					const text = stripHtml(html).slice(0, 5000);
					if (wikiMatchesDam(text, hit.title, meta)) {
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

	// 2. Fallback to Wikipedia REST/Action API for Priority 1-2 dams
	if (ALLOW_LIVE_WIKI && Number(meta.nidPriorityRank || 4) <= 2) {
		const candidates = [searchTitle, meta.state ? `${searchTitle} (${meta.state})` : ''].filter(Boolean);
		for (const cand of candidates) {
			try {
				const url = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=4200&redirects=1&titles=${encodeURIComponent(cand)}&format=json`;
				const res = await fetch(url, {
					headers: { 'User-Agent': 'AI-Research-Tool/1.0 (local US dam history; +http://localhost:3333)' },
					signal: AbortSignal.timeout(6000),
				});
				if (!res.ok) continue;
				const data = await res.json();
				const page = Object.values(data?.query?.pages || {})[0];
				if (!page || page.missing != null || !page.extract) continue;
				if (wikiMatchesDam(page.extract, page.title || cand, meta)) {
					return {
						title: String(page.title || cand),
						url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page.title || cand).replace(/\s+/g, '_'))}`,
						extract: String(page.extract).slice(0, 4200),
						source: 'wikipedia-api',
					};
				}
			} catch {
				/* non-fatal */
			}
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
		const match = names.find((n) => n.startsWith(`${base}:`) || n === base);
		return match || names[0] || preferred;
	} catch {
		return preferred;
	}
}

async function synthesizeDamTimelineWithOllama({ name, meta, currentSummary, wiki, model }) {
	const nidFacts = [
		`Dam Name: ${name}`,
		`NID ID: ${meta.nidId}`,
		meta.state ? `State: ${meta.state}` : '',
		meta.county ? `County: ${meta.county}` : '',
		meta.city ? `Nearest City: ${meta.city}` : '',
		meta.river ? `River / Stream: ${meta.river}` : '',
		meta.tribalArea ? `Tribal / Native Area: ${meta.tribalArea}` : '',
		meta.ownerNames ? `Owner(s): ${meta.ownerNames} (${meta.primaryOwnerType || 'unspecified'})` : '',
		meta.federalAgencyOwners ? `Federal Agency Owners: ${meta.federalAgencyOwners}` : '',
		meta.primaryPurpose ? `Purpose(s): ${meta.purposes || meta.primaryPurpose}` : '',
		meta.primaryDamType ? `Dam Type: ${meta.primaryDamType}` : '',
		meta.nidHeightFt ? `NID Height: ${meta.nidHeightFt} ft` : '',
		meta.damLengthFt ? `Dam Length: ${meta.damLengthFt} ft` : '',
		meta.nidStorageAcreFt ? `NID Storage: ${meta.nidStorageAcreFt} acre-ft` : '',
		meta.maxStorageAcreFt ? `Max Storage: ${meta.maxStorageAcreFt} acre-ft` : '',
		meta.surfaceAreaAcres ? `Surface Area: ${meta.surfaceAreaAcres} acres` : '',
		meta.yearCompleted ? `Year Completed: ${meta.yearCompleted}` : '',
		meta.yearsModified ? `Years Modified: ${meta.yearsModified}` : '',
		meta.hazardPotential ? `Hazard Potential: ${meta.hazardPotential}` : '',
		meta.conditionAssessment ? `Condition Assessment: ${meta.conditionAssessment}${meta.conditionAssessmentDate ? ` (${meta.conditionAssessmentDate})` : ''}` : '',
		meta.operationalStatus ? `Operational Status: ${meta.operationalStatus}${meta.operationalStatusDate ? ` (${meta.operationalStatusDate})` : ''}` : '',
		meta.lastInspectionDate ? `Last Inspection Date: ${meta.lastInspectionDate}` : '',
		meta.eapLastRevisionDate ? `EAP Last Revision Date: ${meta.eapLastRevisionDate}` : '',
	]
		.filter(Boolean)
		.join('\n');

	const wikiBlock = wiki
		? `\n\n=== VERIFIED WIKIPEDIA ARTICLE (${wiki.title} — ${wiki.url}) ===\n${wiki.extract}`
		: '';

	const prompt = `Write a concise, strictly factual regional infrastructure dossier and chronological timeline for the U.S. dam below using ONLY the verified NID record${wiki ? ' and Wikipedia article' : ''} provided.

Rules:
- "lead": 2–3 sentences naming **${name}** in bold, stating its EXACT river/stream, county, state, owner/agency, dam type, height, length, storage capacity, and primary purpose from the OFFICIAL USACE NID RECORD below. NEVER substitute dimensions, county, or facts from memory or from a different dam/structure.
- "milestones": 2 to 10 dated milestones sorted NEWEST first. Every milestone MUST have a real date present in the evidence below (YYYY, YYYY-MM, or YYYY-MM-DD). Preserve all official NID dates (completion year, modifications, operational status date, condition assessment, inspection, EAP revision) AND any verified historical dates from the Wikipedia article (authorizing acts/laws, construction start/completion, dedications, major floods, rehabilitations, legal/water-rights settlements). NEVER fabricate dates, laws, or events.

=== OFFICIAL USACE NID RECORD ===
${nidFacts}${wikiBlock}`;

	const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model,
			stream: false,
			think: false,
			format: DAM_HISTORY_SCHEMA,
			keep_alive: '30m',
			options: { num_ctx: wiki ? 8192 : 4096, temperature: 0.2 },
			messages: [
				{
					role: 'system',
					content:
						'You are a careful U.S. water-resources and civil-engineering historian. Never hallucinate dates, laws, or measurements. Output valid JSON matching the schema.',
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
	const content = String(raw?.message?.content || '').trim();
	const parsed = JSON.parse(content);
	const lead = String(parsed?.lead || '').replace(/\s+/g, ' ').trim();
	const rawM = Array.isArray(parsed?.milestones) ? parsed.milestones : [];
	const milestones = [];
	const seen = new Set();
	for (const m of rawM) {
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

function rebuildSummaryWithExistingSpecs(currentSummary, lead, milestones, meta, wiki) {
	// Keep the existing ### Dam Specifications table intact if present
	const specMatch = String(currentSummary || '').match(/(###\s+Dam Specifications[\s\S]*?)(?=\n##\s+Sources|\n*$)/i);
	const specSection = specMatch ? specMatch[1].trim() : '';

	const lines = [lead, ''];
	if (milestones.length > 0) {
		lines.push('## Timeline');
		for (const m of milestones) {
			const hasTitle = m.title && m.summary.toLowerCase().includes(m.title.toLowerCase().slice(0, 20));
			lines.push(hasTitle ? `- **${m.date}** — ${m.summary}` : `- **${m.date}** — **${m.title}:** ${m.summary}`);
		}
		lines.push('');
	}
	if (specSection) {
		lines.push(specSection, '');
	}

	const sources = [];
	if (meta.nidUrl) sources.push(meta.nidUrl);
	if (wiki?.url) sources.push(wiki.url);
	if (meta.websiteUrl && /^https?:\/\//i.test(meta.websiteUrl) && !sources.includes(meta.websiteUrl)) {
		sources.push(meta.websiteUrl);
	}
	if (sources.length) {
		lines.push('## Sources', ...sources.map((u) => `- ${u}`));
	}
	return lines.join('\n').trim();
}

async function main() {
	const db = new DatabaseSync(DB_PATH);
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;');

	const primaryModel = await resolveOllamaModel(PRIMARY_MODEL);
	const smallModel = await resolveOllamaModel(SMALL_MODEL);
	const kiwixAvailable = SKIP_WIKI ? false : await isKiwixUp();

	// Lakes minted from NID also carry nidId — restrict to dam cards only.
	const damFilter = `profile_type = 'region'
		AND json_extract(metadata_json, '$.regionCategory') = 'dam'
		AND json_extract(metadata_json, '$.nidId') IS NOT NULL`;
	const totalDams = db.prepare(`SELECT COUNT(*) as c FROM profiles WHERE ${damFilter}`).get().c;
	const alreadyEnriched = db
		.prepare(`SELECT COUNT(*) as c FROM profiles WHERE ${damFilter} AND json_extract(metadata_json, '$.nidOllamaEnrichedAt') IS NOT NULL`)
		.get().c;

	console.log(`US Dams Ollama Worker starting — primary=${primaryModel}, small=${smallModel}, kiwix=${kiwixAvailable}, total=${totalDams}, alreadyEnriched=${alreadyEnriched}, maxPriority=${MAX_PRIORITY}, limit=${LIMIT || 'all'}`);

	const updateProfile = db.prepare('UPDATE profiles SET summary = ?, metadata_json = ?, updated_at = ? WHERE id = ?');
	const deleteOldTl = db.prepare("DELETE FROM timeline_entries WHERE profile_id = ? AND source_corpus IN ('usace-nid-2026', 'usace-nid-ollama', 'summary-timeline')");
	const insertTl = db.prepare(`
		INSERT OR IGNORE INTO timeline_entries (id, dedupe_key, profile_id, event_date, date_precision, title, summary, angle, entry_kind, confidence, source_corpus, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'infrastructure', 'observation', 0.92, 'usace-nid-ollama', ?, ?)
	`);
	const insertIdent = db.prepare(`
		INSERT OR IGNORE INTO profile_identifiers (id, profile_id, scheme, value, normalized_value, source_corpus)
		VALUES (?, ?, 'url', ?, ?, 'usace-nid-ollama')
	`);

	const selectBatch = db.prepare(`
		SELECT id, slug, name, summary, metadata_json
		FROM profiles
		WHERE ${damFilter}
		  AND json_extract(metadata_json, '$.nidOllamaEnrichedAt') IS NULL
		  AND COALESCE(CAST(json_extract(metadata_json, '$.nidPriorityRank') AS INTEGER), 4) <= ?
		ORDER BY
		  COALESCE(CAST(json_extract(metadata_json, '$.nidPriorityRank') AS INTEGER), 4) ASC,
		  COALESCE(CAST(json_extract(metadata_json, '$.nidStorageAcreFt') AS REAL), 0) DESC,
		  COALESCE(CAST(json_extract(metadata_json, '$.nidHeightFt') AS REAL), 0) DESC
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
	let lastDam = '';
	let currentStep = 'Loading priority queue batch';
	let currentModel = primaryModel;

	const writeMonitor = (state = 'running', persistArchive = false) => {
		const ratePerMin = computeRatePerMin();
		const enrichedTotal = alreadyEnriched + processed;
		const remaining = Math.max(0, totalDams - enrichedTotal);
		const payload = JSON.stringify(
			{
				state,
				pid: process.pid,
				primaryModel,
				smallModel,
				currentModel,
				currentStep,
				kiwixAvailable,
				totalDams,
				enrichedTotal,
				remaining,
				processedThisRun: processed,
				wikiHitsThisRun: wikiHits,
				errorsThisRun: errors,
				ratePerMin,
				etaHours: ratePerMin > 0 ? Number((remaining / ratePerMin / 60).toFixed(1)) : null,
				lastDam,
				updatedAt: new Date().toISOString(),
			},
			null,
			2,
		);
		fs.mkdirSync(path.dirname(LIVE_MONITOR_PATH), { recursive: true });
		const tmpLive = `${LIVE_MONITOR_PATH}.tmp`;
		fs.writeFileSync(tmpLive, payload);
		fs.renameSync(tmpLive, LIVE_MONITOR_PATH);
		// Always mirror to .data/monitors so external watchers see progress
		// (not only on start/stop). persistArchive kept for call-site clarity.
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
		const batch = selectBatch.all(MAX_PRIORITY, fetchSize);
		if (!batch.length) break;

		for (const row of batch) {
			if (stopRequested) break;
			if (LIMIT > 0 && processed >= LIMIT) break;
			let meta = {};
			try { meta = JSON.parse(String(row.metadata_json || '{}')); } catch {}
			const prio = Number(meta.nidPriorityRank || 4);
			lastDam = `${row.name} (${meta.nidId})`;

			try {
				currentStep = 'Step 1/3: Checking offline Wikipedia (Kiwix)';
				writeMonitor('running');
				const wiki = SKIP_WIKI || prio > 2 ? null : await lookupDamWikipedia(row.name, meta, kiwixAvailable);
				if (wiki) wikiHits += 1;

				// Use primary 9B model for Priority 1-2 or Wikipedia-backed dams; fast 1.7B model for smaller Priority 3-4 dams
				const modelToUse = prio <= 2 || wiki ? primaryModel : smallModel;
				currentModel = modelToUse;
				currentStep = `Step 2/3: Synthesizing timeline via Ollama (${modelToUse})`;
				writeMonitor('running');
				const { lead, milestones } = await synthesizeDamTimelineWithOllama({
					name: row.name,
					meta,
					currentSummary: row.summary,
					wiki,
					model: modelToUse,
				});

				currentStep = 'Step 3/3: Writing timeline & specs to SQLite';
				writeMonitor('running');

				const now = new Date().toISOString();
				const nextSummary =
					lead && milestones.length > 0 && !meta.userTouchedAt
						? rebuildSummaryWithExistingSpecs(row.summary, lead, milestones, meta, wiki)
						: String(row.summary || '');

				const nextMeta = {
					...meta,
					nidOllamaEnrichedAt: now,
					nidOllamaModel: modelToUse,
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
								JSON.stringify({ fromSummaryTimeline: true, rawDateLabel: m.date, nidId: meta.nidId, model: modelToUse, sourceUrl: wiki?.url || meta.nidUrl || null }),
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
					console.log(`[${processed}] enriched ${row.slug} (p${prio}, model=${modelToUse}, wiki=${wiki ? 'yes' : 'no'}, milestones=${milestones.length})`);
				}
			} catch (err) {
				errors += 1;
				console.error(`[error] ${row.slug}:`, err instanceof Error ? err.message : String(err));
				// Mark attempted with error so a bad row doesn't wedge the queue forever
				const now = new Date().toISOString();
				meta.nidOllamaEnrichedAt = now;
				meta.nidOllamaError = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
				updateProfile.run(String(row.summary || ''), JSON.stringify(meta), now, row.id);
				writeMonitor('running');
			}
		}
	}

	writeMonitor(stopRequested ? 'stopped' : 'completed');
	console.log(`Worker finished (${stopRequested ? 'stopped' : 'completed'}): processed=${processed}, wikiHits=${wikiHits}, errors=${errors}`);
}

main().catch((err) => {
	console.error('[enrich-us-dams-ollama] fatal:', err);
	process.exit(1);
});
