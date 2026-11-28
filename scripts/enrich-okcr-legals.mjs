#!/usr/bin/env node
/**
 * Enrich OKCR filings from detail pages via FlareSolverr — capturing ALL detail
 * fields (all Grantors, all Grantees, all Legal tracts, Instrument Date, Filing
 * Fees, Mortgage Amount, Consideration, Book/Pages, extra party roles) — then
 * rebuild profile ## Land Deeds summaries.
 *
 * Modes:
 *   # Single profile (truncated Legal/Grantor/Grantee "N more…")
 *   PROFILE_SLUG=firm:xto-energy pnpm okcr:enrich-legals
 *
 *   # Single profile (ALL filings, to fill Instrument Date / Fees / Mortgage / Consideration too)
 *   PROFILE_SLUG=government:choctaw-nation-of-oklahoma pnpm okcr:enrich-legals --all-fields
 *
 *   # All profiles with ## Land Deeds (add --all-fields for every filing, not just "N more…")
 *   pnpm okcr:enrich-legals --all-profiles [--all-fields]
 *
 *   # All counties (or one county) in knowledge.sqlite — resumable via metadata_json.detailEnrichedAt
 *   pnpm okcr:enrich-legals --all-counties [--county="Carter County"] [--all-fields] [--limit=5000]
 *
 * Requires FlareSolverr on :8191 (FLARESOLVERR_URL).
 */
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { JSDOM } from 'jsdom';

const ROOT = '/home/lenny/Dev/webDev/ai-research-tool';
const FLARE = (process.env.FLARESOLVERR_URL || 'http://127.0.0.1:8191').replace(/\/$/, '');
const PDB = path.join(ROOT, '.data/profiles/profiles.sqlite');
const KDB = path.join(ROOT, '.data/knowledge/knowledge.sqlite');

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const flagVal = (prefix) => {
	const hit = argv.find((a) => a.startsWith(`${prefix}=`));
	return hit ? hit.slice(prefix.length + 1) : '';
};

const ALL_PROFILES = hasFlag('--all-profiles') || process.env.ALL_PROFILES === '1';
const ALL_COUNTIES = hasFlag('--all-counties') || process.env.ALL_COUNTIES === '1';
const ALL_FIELDS = hasFlag('--all-fields') || process.env.ALL_FIELDS === '1';
const COUNTY_FILTER = (flagVal('--county') || process.env.COUNTY || '').trim();
const LIMIT = Number(flagVal('--limit') || process.env.LIMIT || 0) || 0;
const DELAY_MS = Math.max(200, Number(flagVal('--delay-ms') || process.env.DELAY_MS || 800) || 800);
const PROFILE_SLUG = (flagVal('--profile') || process.env.PROFILE_SLUG || 'firm:bok-financial-corporation').trim();

export function normalizeText(value) {
	return String(value || '').replace(/\s+/g, ' ').trim();
}

export function hasMoreTruncation(value) {
	const s = String(value || '');
	return /\d+\s*more…/i.test(s) || /\d+\s*more\.\.\./i.test(s);
}

/**
 * Parse ALL structured fields from an OKCountyRecords /detail/... HTML page
 * using the exact DOM structure (#detail, #primary-details, #secondary-details,
 * #detail-fees, #detail-people, #detail-legals).
 */
export function parseDetailHtml(html) {
	const document = new JSDOM(html).window.document;
	const section = document.getElementById('detail');
	if (!section) return null;

	const directText = (el) =>
		normalizeText(
			Array.from(el?.childNodes ?? [])
				.filter((n) => n.nodeType === 3)
				.map((n) => n.textContent)
				.join(''),
		);

	const instrumentType = directText(section.querySelector('#primary-details h2')) || null;

	const primaryFields = {};
	for (const tr of section.querySelectorAll('#primary-details table tr')) {
		const label = normalizeText(tr.querySelector('th')?.textContent || '');
		const value = normalizeText(tr.querySelector('td')?.textContent || '');
		if (label && value) primaryFields[label] = value;
	}

	const secondaryFields = {};
	for (const tr of section.querySelectorAll('#secondary-details table tr')) {
		const label = normalizeText(tr.querySelector('th')?.textContent || '');
		const value = normalizeText(tr.querySelector('td')?.textContent || '');
		if (label && value) secondaryFields[label] = value;
	}

	const county = directText(section.querySelector('#secondary-details h3')) || null;

	const feeMap = {};
	for (const tr of section.querySelectorAll('#detail-fees table tr')) {
		const label = normalizeText(tr.querySelector('th')?.textContent || '');
		const value = normalizeText(tr.querySelector('td')?.textContent || '');
		if (label && value) feeMap[label] = value;
	}

	const parties = [];
	for (const li of section.querySelectorAll('#detail-people > ul > li')) {
		const role = normalizeText(li.querySelector('.label')?.textContent || '');
		const names = Array.from(li.querySelectorAll('.people-type-list li'))
			.map((n) => directText(n) || normalizeText(n.textContent).replace(/\bSearch\b/gi, '').trim())
			.filter(Boolean);
		if (role && names.length) parties.push({ role, names });
	}

	const legalDescriptions = Array.from(section.querySelectorAll('#detail-legals ul li'))
		.map((li) => directText(li) || normalizeText(li.textContent).replace(/\bSearch\b/gi, '').trim())
		.filter(Boolean);

	const partyByRole = (wanted) => {
		const want = wanted.toLowerCase();
		const hit = parties.find((p) => {
			const have = p.role.toLowerCase();
			return have === want || have === `${want}s` || have.replace(/s$/, '') === want;
		});
		return hit ? hit.names : [];
	};

	const grantors = partyByRole('Grantor');
	const grantees = partyByRole('Grantee');
	const otherParties = parties.filter((p) => {
		const r = p.role.toLowerCase().replace(/s$/, '');
		return r !== 'grantor' && r !== 'grantee';
	});

	return {
		instrumentType,
		instrumentId: secondaryFields.Instrument || null,
		county,
		book: primaryFields.Book || null,
		pages: primaryFields.Pages || null,
		recorded: secondaryFields.Recorded || feeMap['Recorded on'] || null,
		instrumentDate: feeMap['Instrument date'] || null,
		filingFees: feeMap['Filing Fees'] || null,
		mortgageAmount: feeMap['Mortgage amount'] || null,
		consideration: feeMap['Consideration amount'] || null,
		grantors,
		grantees,
		otherParties,
		legalDescriptions,
		primaryFields,
		secondaryFields,
		feeMap,
	};
}

function replaceOrAppendField(raw, label, value) {
	if (!value) return raw;
	const clean = normalizeText(value);
	if (!clean) return raw;
	const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`^-\\s*${escaped}\\s*:\\s*.*$`, 'im');
	if (re.test(raw)) return raw.replace(re, `- ${label}: ${clean}`);
	// Insert before "- Detail URL:" if present, else append.
	const anchor = /^- Detail URL\s*:/im;
	if (anchor.test(raw)) return raw.replace(anchor, `- ${label}: ${clean}\n- Detail URL:`);
	return `${raw.trimEnd()}\n- ${label}: ${clean}\n`;
}

/** Merge every extracted detail-page field into OKCR document raw_text. */
export function mergeDetailIntoRawText(rawText, detail) {
	let raw = String(rawText || '');
	if (!detail) return raw;
	if (detail.instrumentType) raw = replaceOrAppendField(raw, 'Type', detail.instrumentType);
	if (detail.recorded) raw = replaceOrAppendField(raw, 'Recorded', detail.recorded);
	if (detail.instrumentDate) raw = replaceOrAppendField(raw, 'Instrument date', detail.instrumentDate);
	if (detail.grantors?.length) raw = replaceOrAppendField(raw, 'Grantor', detail.grantors.join('; '));
	if (detail.grantees?.length) raw = replaceOrAppendField(raw, 'Grantee', detail.grantees.join('; '));
	if (detail.otherParties?.length) {
		const summary = detail.otherParties.map((p) => `${p.role}: ${p.names.join('; ')}`).join(' | ');
		raw = replaceOrAppendField(raw, 'Other parties', summary);
	}
	if (detail.book) raw = replaceOrAppendField(raw, 'Book', detail.book);
	if (detail.pages) raw = replaceOrAppendField(raw, 'Pages', detail.pages);
	if (detail.legalDescriptions?.length) {
		raw = replaceOrAppendField(raw, 'Legal', detail.legalDescriptions.join(' '));
	}
	if (detail.filingFees) raw = replaceOrAppendField(raw, 'Filing fees', detail.filingFees);
	if (detail.mortgageAmount) raw = replaceOrAppendField(raw, 'Mortgage amount', detail.mortgageAmount);
	if (detail.consideration) raw = replaceOrAppendField(raw, 'Consideration', detail.consideration);
	return raw;
}

function getRawField(rawText, label) {
	const m = String(rawText || '').match(new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'im'));
	return m ? String(m[1] || '').trim() : '';
}

function docNeedsEnrichment(doc, { allFields = false } = {}) {
	if (!doc?.raw_text || !doc?.url) return false;
	const meta = (() => {
		try {
			return JSON.parse(doc.metadata_json || '{}');
		} catch {
			return {};
		}
	})();
	const legal = getRawField(doc.raw_text, 'Legal');
	const grantor = getRawField(doc.raw_text, 'Grantor') || getRawField(doc.raw_text, 'Grantors');
	const grantee = getRawField(doc.raw_text, 'Grantee') || getRawField(doc.raw_text, 'Grantees');
	const hasTrunc = hasMoreTruncation(legal) || hasMoreTruncation(grantor) || hasMoreTruncation(grantee);
	if (hasTrunc) return true;
	if (!allFields) return false;
	if (meta.detailEnrichedAt) return false;
	// If any rich detail field is still unknown, fetch the detail page.
	const instDate = getRawField(doc.raw_text, 'Instrument date');
	const fees = getRawField(doc.raw_text, 'Filing fees');
	const mtg = getRawField(doc.raw_text, 'Mortgage amount');
	const cons = getRawField(doc.raw_text, 'Consideration');
	return [instDate, fees, mtg, cons].some((v) => !v || /^unknown$/i.test(v));
}

let flareSessionId = null;
async function ensureFlareSession() {
	if (flareSessionId) return flareSessionId;
	const res = await fetch(`${FLARE}/v1`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ cmd: 'sessions.create' }),
	});
	const data = await res.json();
	if (data.status === 'ok' && data.session) flareSessionId = data.session;
	return flareSessionId;
}

async function destroyFlareSession() {
	if (!flareSessionId) return;
	try {
		await fetch(`${FLARE}/v1`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ cmd: 'sessions.destroy', session: flareSessionId }),
		});
	} catch {}
	flareSessionId = null;
}

async function flareGet(url) {
	const session = await ensureFlareSession().catch(() => null);
	const payload = { cmd: 'request.get', url, maxTimeout: 60000 };
	if (session) payload.session = session;
	const res = await fetch(`${FLARE}/v1`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
	});
	const data = await res.json();
	if (data.status !== 'ok') throw new Error(data.message || 'flaresolverr failed');
	return data.solution?.response || '';
}

function updateKnowledgeDoc(kdb, doc, nextRaw, detail) {
	const prevMeta = (() => {
		try {
			return JSON.parse(doc.metadata_json || '{}');
		} catch {
			return {};
		}
	})();
	const nextMeta = {
		...prevMeta,
		detailEnrichedAt: new Date().toISOString(),
		instrumentDate: detail.instrumentDate || prevMeta.instrumentDate || null,
		filingFees: detail.filingFees || prevMeta.filingFees || null,
		mortgageAmount: detail.mortgageAmount || prevMeta.mortgageAmount || null,
		consideration: detail.consideration || prevMeta.consideration || null,
		grantorCount: detail.grantors?.length || 0,
		granteeCount: detail.grantees?.length || 0,
		legalCount: detail.legalDescriptions?.length || 0,
	};
	kdb.prepare(
		`UPDATE documents SET raw_text = ?, metadata_json = ?, updated_at = datetime('now') WHERE id = ?`,
	).run(nextRaw, JSON.stringify(nextMeta), doc.id);

	// Keep single-chunk FTS index synced with expanded Grantors/Grantees/Legals.
	const chunkRows = kdb.prepare(`SELECT id FROM chunks WHERE document_id = ?`).all(doc.id);
	if (chunkRows.length === 1) {
		kdb.prepare(`UPDATE chunks SET content = ? WHERE id = ?`).run(nextRaw, chunkRows[0].id);
	}
}

function nameTokens(name) {
	return String(name || '')
		.toUpperCase()
		.replace(/[^A-Z0-9\s]/g, ' ')
		.split(/\s+/)
		.filter((t) => t.length >= 3 && !/^(THE|AND|INC|LLC|NA|BANK|CORP|COMPANY|INCORPORATED|OF)$/.test(t));
}

function partyMentionsSubject(party, subjectName) {
	const p = String(party || '').toUpperCase();
	const tokens = nameTokens(subjectName).filter((t) => t.length >= 4);
	if (tokens.length === 0) return false;
	const need = tokens.slice(0, 2);
	return need.length >= 2 ? need.every((t) => p.includes(t)) : need.some((t) => p.includes(t));
}

function subjectShortName(name) {
	const parts = String(name || '')
		.replace(/,?\s*(N\.?A\.?|INC\.?|INCORPORATED|LLC|L\.L\.C\.|CORP\.?|COMPANY)\s*$/i, '')
		.trim()
		.split(/\s+/);
	return parts.length <= 2 ? parts.join(' ') || 'Subject' : parts.slice(0, 2).join(' ');
}

function parseFiling(rawText, { url, title, subjectName }) {
	const county = (getRawField(rawText, 'County') || 'Unknown County').replace(/^LeFlore County$/i, 'Le Flore County');
	const instrument =
		getRawField(rawText, 'Instrument') ||
		String(title || '').match(/\b(I-?\d{4}-\d+)\b/i)?.[1] ||
		'';
	const type = getRawField(rawText, 'Type') || String(title || '').split(/\s+I-/i)[0]?.trim() || 'Filing';
	const recorded = getRawField(rawText, 'Recorded') || null;
	const grantor = getRawField(rawText, 'Grantor') || getRawField(rawText, 'Grantors') || '—';
	const grantee = getRawField(rawText, 'Grantee') || getRawField(rawText, 'Grantees') || '—';
	const legal = getRawField(rawText, 'Legal');
	const iso = (() => {
		const s = String(recorded || '').trim();
		const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
		if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
		const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
		return isoM ? `${isoM[1]}-${isoM[2]}-${isoM[3]}` : null;
	})();
	let subjectRole = 'unknown';
	if (subjectName) {
		const g1 = partyMentionsSubject(grantor, subjectName);
		const g2 = partyMentionsSubject(grantee, subjectName);
		if (g1 && g2) subjectRole = 'both';
		else if (g1) subjectRole = 'grantor';
		else if (g2) subjectRole = 'grantee';
	}
	return {
		url: getRawField(rawText, 'Detail URL') || url || '',
		county,
		instrument,
		type,
		recorded: recorded && !/^unknown$/i.test(recorded) ? recorded : null,
		recordedIso: iso,
		grantor,
		grantee,
		legal,
		subjectRole,
	};
}

function formatBullet(f, subjectName) {
	const date = f.recordedIso || f.recorded || 'undated';
	const inst = f.instrument ? ` (\`${f.instrument}\`)` : '';
	const short = subjectShortName(subjectName);
	const role =
		f.subjectRole === 'grantor' ? `*(${short} grantor)*`
		: f.subjectRole === 'grantee' ? `*(${short} grantee)*`
		: f.subjectRole === 'both' ? `*(${short} both sides)*`
		: '';
	const legal = String(f.legal || '').replace(/\s+/g, ' ').trim();
	const legalBit = legal && !/^unknown$/i.test(legal) ? ` · _${legal}_` : '';
	return `- **${date}** — ${f.type}${inst} ${role}: ${f.grantor} → ${f.grantee}${legalBit}`
		.replace(/\s+/g, ' ')
		.replace(/\s+:/g, ':')
		.trim();
}

function formatMarkdown(profileName, filings) {
	const byCounty = new Map();
	for (const f of filings) {
		const list = byCounty.get(f.county) || [];
		list.push(f);
		byCounty.set(f.county, list);
	}
	for (const list of byCounty.values()) {
		list.sort((a, b) => String(b.recordedIso || '').localeCompare(String(a.recordedIso || '')));
	}
	const counties = [...byCounty.keys()].sort((a, b) => a.localeCompare(b));
	const lines = [
		'## Land Deeds',
		'',
		`Oklahoma county recorder filings where **${profileName}** appears as grantor or grantee (${filings.length} instrument${filings.length === 1 ? '' : 's'} across ${counties.length} count${counties.length === 1 ? 'y' : 'ies'}, via OKCountyRecords). Raw instrument URLs removed from Sources & Identifiers; content summarized here.`,
		'',
	];
	for (const county of counties) {
		const all = byCounty.get(county) || [];
		lines.push(`### ${county} (${all.length})`, '');
		for (const f of all) lines.push(formatBullet(f, profileName));
		lines.push('');
	}
	return lines.join('\n').trim() + '\n';
}

async function enrichProfileSlug(pdb, kdb, slug) {
	const prof = pdb.prepare(`SELECT id, slug, name, summary FROM profiles WHERE slug = ?`).get(slug);
	if (!prof) throw new Error(`profile not found: ${slug}`);
	const rows = pdb.prepare(`SELECT metadata_json FROM timeline_entries WHERE profile_id = ?`).all(prof.id);
	const docIds = [];
	for (const r of rows) {
		try {
			const m = JSON.parse(r.metadata_json || '{}');
			if (m.knowledgeDocumentId) docIds.push(m.knowledgeDocumentId);
		} catch {}
	}
	const unique = [...new Set(docIds)];
	console.log(JSON.stringify({ profile: slug, docs: unique.length, allFields: ALL_FIELDS }));

	let enriched = 0;
	let failed = 0;
	const filings = [];
	for (const kid of unique) {
		const doc = kdb.prepare(`SELECT id, title, url, raw_text, metadata_json FROM documents WHERE id = ?`).get(kid);
		if (!doc?.raw_text) continue;
		let raw = doc.raw_text;
		if (docNeedsEnrichment(doc, { allFields: ALL_FIELDS })) {
			process.stdout.write(`enrich ${doc.title} … `);
			try {
				const html = await flareGet(doc.url);
				const detail = parseDetailHtml(html);
				if (detail) {
					raw = mergeDetailIntoRawText(raw, detail);
					updateKnowledgeDoc(kdb, doc, raw, detail);
					enriched += 1;
					console.log(
						`ok grantors=${detail.grantors.length} grantees=${detail.grantees.length} tracts=${detail.legalDescriptions.length} date=${detail.instrumentDate || '-'} mtg=${detail.mortgageAmount || '-'}`,
					);
				} else {
					console.log('no #detail section');
				}
			} catch (e) {
				failed += 1;
				console.log('FAIL', e.message || e);
			}
			await new Promise((r) => setTimeout(r, DELAY_MS));
		}
		const parsed = parseFiling(raw, { url: doc.url, title: doc.title, subjectName: prof.name });
		if (parsed) filings.push(parsed);
	}

	const markdown = formatMarkdown(prof.name, filings);
	const prev = String(prof.summary || '');
	const stripped = prev.replace(/\n*##\s+Land Deeds\b[\s\S]*?(?=\n##\s+|$)/i, '\n').trimEnd();
	const nextSummary = (stripped ? `${stripped}\n\n${markdown}` : markdown).trim() + '\n';
	pdb.prepare(`UPDATE profiles SET summary = ?, updated_at = datetime('now') WHERE id = ?`).run(nextSummary, prof.id);
	const stillTrunc = (nextSummary.match(/\d+\s*more(?:…|\.\.\.)/gi) || []).length;
	console.log(
		JSON.stringify({
			profile: slug,
			enriched,
			failed,
			filings: filings.length,
			summaryChars: nextSummary.length,
			stillTruncatedMarkers: stillTrunc,
		}),
	);
}

async function enrichAllCounties(kdb) {
	const where = [`url LIKE '%okcountyrecords.com/detail/%'`];
	const params = [];
	if (COUNTY_FILTER) {
		where.push(`raw_text LIKE ?`);
		params.push(`%- County: ${COUNTY_FILTER}%`);
	}
	if (!ALL_FIELDS) {
		where.push(`(raw_text LIKE '%more…%' OR raw_text LIKE '%more...%')`);
	} else {
		where.push(`(metadata_json IS NULL OR metadata_json NOT LIKE '%"detailEnrichedAt"%')`);
	}
	const limitSql = LIMIT > 0 ? `LIMIT ${LIMIT}` : '';
	const docs = kdb
		.prepare(`SELECT id, title, url, raw_text, metadata_json FROM documents WHERE ${where.join(' AND ')} ${limitSql}`)
		.all(...params);
	console.log(
		JSON.stringify({
			mode: 'all-counties',
			county: COUNTY_FILTER || 'ALL',
			allFields: ALL_FIELDS,
			queued: docs.length,
		}),
	);

	let enriched = 0;
	let skipped = 0;
	let failed = 0;
	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i];
		if (!docNeedsEnrichment(doc, { allFields: ALL_FIELDS })) {
			skipped += 1;
			continue;
		}
		process.stdout.write(`[${i + 1}/${docs.length}] ${doc.title} … `);
		try {
			const html = await flareGet(doc.url);
			const detail = parseDetailHtml(html);
			if (detail) {
				const nextRaw = mergeDetailIntoRawText(doc.raw_text, detail);
				updateKnowledgeDoc(kdb, doc, nextRaw, detail);
				enriched += 1;
				console.log(
					`ok g1=${detail.grantors.length} g2=${detail.grantees.length} leg=${detail.legalDescriptions.length}`,
				);
			} else {
				console.log('no #detail');
			}
		} catch (e) {
			failed += 1;
			console.log('FAIL', e.message || e);
		}
		await new Promise((r) => setTimeout(r, DELAY_MS));
	}
	console.log(JSON.stringify({ done: true, enriched, skipped, failed }));
}

async function main() {
	const health = await fetch(`${FLARE}/health`).then((r) => r.json()).catch(() => null);
	if (!health || health.status !== 'ok') throw new Error(`FlareSolverr down at ${FLARE}`);

	const pdb = new DatabaseSync(PDB);
	const kdb = new DatabaseSync(KDB);
	try {
		if (ALL_COUNTIES) {
			await enrichAllCounties(kdb);
		} else if (ALL_PROFILES) {
			const profs = pdb
				.prepare(`SELECT slug, summary FROM profiles WHERE status != 'merged' AND summary LIKE '%## Land Deeds%'`)
				.all();
			const targets = ALL_FIELDS
				? profs
				: profs.filter((p) => /\d+\s*more(?:…|\.\.\.)/i.test(String(p.summary || '')));
			console.log(JSON.stringify({ mode: 'all-profiles', allFields: ALL_FIELDS, profiles: targets.length }));
			for (const p of targets) {
				await enrichProfileSlug(pdb, kdb, p.slug);
			}
		} else {
			await enrichProfileSlug(pdb, kdb, PROFILE_SLUG);
		}
	} finally {
		await destroyFlareSession();
	}
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
	main().catch((e) => {
		console.error(e);
		process.exit(1);
	});
}
