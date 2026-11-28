#!/usr/bin/env node
/**
 * Fast Bulk Importer for the Official USACE National Inventory of Dams (NID)
 *
 * Reads `.data/nid/nation.csv` (~62,500+ US dams) and upserts every dam as a
 * canonical `region` profile in `.data/profiles/profiles.sqlite` with:
 *   - Clean disambiguated slug & name (matches & enriches existing dam profiles)
 *   - Official NID ID identifier (`source_id: NID:<id>`), other/former names, county/state/lat/lon
 *   - Links to existing federal agency profiles (USACE, Bureau of Reclamation, TVA, NRCS, USFS, BIA)
 *   - Grounded initial Lead + newest-first ## Timeline (from official NID dates) + ### Dam Specifications table
 *   - Priority ranking (`nidPriorityRank` 1..4) so `scripts/enrich-us-dams-ollama.mjs` enriches
 *     landmark/federal & high-hazard dams first.
 *
 * Usage:
 *   node scripts/import-us-dams-nid.mjs [--limit=N] [--dry-run] [--redownload]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const NID_CSV_PATH = path.join(ROOT, '.data', 'nid', 'nation.csv');
const DB_PATH = path.join(ROOT, '.data', 'profiles', 'profiles.sqlite');
const MONITOR_PATH = path.join(ROOT, '.data', 'monitors', 'us-dams-nid-import.json');
const SOURCE_CORPUS = 'usace-nid-2026';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const REDOWNLOAD = args.includes('--redownload');
const LIMIT_ARG = args.find((a) => a.startsWith('--limit='));
const LIMIT = LIMIT_ARG ? Math.max(1, Number(LIMIT_ARG.split('=')[1]) || 0) : 0;

function normalizeText(raw) {
	return String(raw || '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function slugify(raw, maxLen = 76) {
	const s = normalizeText(raw).replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
	return s.slice(0, maxLen).replace(/-+$/g, '') || 'dam';
}

function parseNum(v) {
	const cleaned = String(v || '').replace(/,/g, '').trim();
	if (!cleaned) return null;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : null;
}

function fmtNum(n, unit = '') {
	if (n == null || !Number.isFinite(n) || n <= 0) return null;
	const formatted = n >= 1000 ? Math.round(n).toLocaleString('en-US') : Number(n.toFixed(1)).toLocaleString('en-US');
	return unit ? `${formatted} ${unit}` : formatted;
}

/** Convert NID MM/DD/YYYY or YYYY into ISO YYYY-MM-DD or YYYY. */
function parseNidDate(raw) {
	const s = String(raw || '').trim();
	if (!s || /^n\/a$/i.test(s) || /^unknown$/i.test(s)) return null;
	const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (mdy) {
		const mm = mdy[1].padStart(2, '0');
		const dd = mdy[2].padStart(2, '0');
		const yyyy = Number(mdy[3]);
		if (yyyy >= 1650 && yyyy <= 2030) return `${yyyy}-${mm}-${dd}`;
	}
	const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (iso) {
		const yyyy = Number(iso[1]);
		if (yyyy >= 1650 && yyyy <= 2030) return iso[0];
	}
	const yr = s.match(/\b(1[6-9]\d{2}|20[0-2]\d)\b/);
	return yr ? yr[1] : null;
}

/** Parse RFC-4180 CSV text into rows of string arrays. */
function* parseCsvRows(text) {
	let row = [];
	let field = '';
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i += 1;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
			continue;
		}
		if (ch === '"') {
			inQuotes = true;
		} else if (ch === ',') {
			row.push(field);
			field = '';
		} else if (ch === '\r') {
			if (text[i + 1] === '\n') i += 1;
			row.push(field);
			yield row;
			row = [];
			field = '';
		} else if (ch === '\n') {
			row.push(field);
			yield row;
			row = [];
			field = '';
		} else {
			field += ch;
		}
	}
	if (field.length > 0 || row.length > 0) {
		row.push(field);
		yield row;
	}
}

const STATE_ABBREV = {
	alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
	colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC',
	florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
	indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
	maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
	mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
	'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
	'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK',
	oregon: 'OR', pennsylvania: 'PA', 'puerto rico': 'PR', 'rhode island': 'RI',
	'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX',
	utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV',
	wisconsin: 'WI', wyoming: 'WY', guam: 'GU', 'virgin islands': 'VI',
};

function cleanDamName(rawName, stateFull) {
	let s = String(rawName || '').replace(/\s+/g, ' ').trim();
	if (!s) return '';
	// Title-case ALL-CAPS NID dam names cleanly while preserving acronyms
	const letters = s.replace(/[^a-zA-Z]/g, '');
	if (letters.length >= 4 && letters === letters.toUpperCase()) {
		s = s
			.toLowerCase()
			.replace(/\b([a-z])([a-z']*)/g, (_, a, b) => `${a.toUpperCase()}${b}`)
			.replace(/\b(Usace|Tva|Nrcs|Scs|Usbr|Bia|Usfs|Dod|Usa|Wcd|Ws|No|Ii|Iii|Iv|Vi|Vii|Viii)\b/gi, (m) => {
				const u = m.toUpperCase();
				if (u === 'NO') return 'No.';
				return u;
			})
			.replace(/\b(Of|And|The|At|In|On|For|To|By)\b/g, (m, _, off) => (off === 0 ? m : m.toLowerCase()));
	}
	return s;
}

function buildInitialSummaryAndMilestones(rec) {
	const name = rec.displayName;
	const locBits = [
		rec.county ? `${rec.county} County` : '',
		rec.state || '',
	].filter(Boolean);
	const locPhrase = locBits.join(', ');
	const riverPhrase = rec.river && !/^n\/a$/i.test(rec.river) ? ` on ${rec.river}` : '';
	const purposePhrase = rec.primaryPurpose ? ` primarily for ${rec.primaryPurpose.toLowerCase()}` : '';
	const heightPhrase = rec.nidHeightFt ? `${fmtNum(rec.nidHeightFt, 'ft')} high` : '';
	const storagePhrase = rec.nidStorageAcreFt ? `${fmtNum(rec.nidStorageAcreFt, 'acre-feet')} storage capacity` : '';
	const sizeBits = [heightPhrase, storagePhrase].filter(Boolean).join(', ');
	const ownerPhrase = rec.ownerNames ? ` Owned/operated by ${rec.ownerNames}.` : '';
	const completedPhrase = rec.yearCompleted ? ` Completed in ${rec.yearCompleted}.` : '';

	const lead = `**${name}** (NID ID \`${rec.nidId}\`) is a ${rec.primaryDamType ? `${rec.primaryDamType.toLowerCase()} ` : ''}dam${riverPhrase}${locPhrase ? ` in ${locPhrase}` : ''}${purposePhrase}${sizeBits ? ` (${sizeBits})` : ''}.${completedPhrase}${ownerPhrase}`;

	const milestones = [];
	const seenM = new Set();
	const addM = (date, title, summary) => {
		if (!date || !summary) return;
		const k = `${date}|${title.toLowerCase().slice(0, 40)}`;
		if (seenM.has(k)) return;
		seenM.add(k);
		milestones.push({ date, title, summary });
	};

	if (rec.yearCompleted) {
		addM(
			rec.yearCompleted,
			'Dam Completed',
			`Original construction completed (${rec.primaryDamType || 'dam'}${rec.nidHeightFt ? `, ${fmtNum(rec.nidHeightFt, 'ft')} tall` : ''}${rec.nidStorageAcreFt ? `, ${fmtNum(rec.nidStorageAcreFt, 'acre-ft')} NID storage` : ''})${rec.designerNames && !/^n\/a$/i.test(rec.designerNames) ? `; designer: ${rec.designerNames}` : ''}.`,
		);
	}

	if (rec.yearsModified) {
		const modParts = rec.yearsModified.split(/[;,]+/).map((p) => p.trim()).filter(Boolean);
		for (const mp of modParts.slice(0, 6)) {
			const yr = parseNidDate(mp);
			if (yr && yr !== rec.yearCompleted) {
				addM(yr, 'Dam Modification', `Recorded structural/operational modification in NID (${mp}).`);
			}
		}
	}

	if (rec.operationalStatusDate && rec.operationalStatus) {
		addM(
			rec.operationalStatusDate,
			`Operational Status: ${rec.operationalStatus}`,
			`Operational status recorded as **${rec.operationalStatus}** in the USACE National Inventory of Dams.`,
		);
	}

	if (rec.conditionAssessmentDate && rec.conditionAssessment && !/^not rated$/i.test(rec.conditionAssessment)) {
		addM(
			rec.conditionAssessmentDate,
			`Condition Assessment: ${rec.conditionAssessment}`,
			`Condition assessment rated **${rec.conditionAssessment}** (Hazard Potential: ${rec.hazardPotential || 'Not listed'}).`,
		);
	}

	if (rec.lastInspectionDate) {
		addM(
			rec.lastInspectionDate,
			'Safety Inspection Recorded',
			`Most recent dam safety inspection logged in NID${rec.inspectionFrequency ? ` (inspection cycle: every ${rec.inspectionFrequency} years)` : ''}.`,
		);
	}

	if (rec.eapLastRevisionDate && rec.eapPrepared && /^yes$/i.test(rec.eapPrepared)) {
		addM(
			rec.eapLastRevisionDate,
			'Emergency Action Plan Revised',
			`Emergency Action Plan (EAP) revised and logged in NID.`,
		);
	}

	if (milestones.length === 0 && rec.dataLastUpdated) {
		addM(
			rec.dataLastUpdated,
			'NID Inventory Record Updated',
			`Dam inventory record updated in the USACE National Inventory of Dams (NID ID \`${rec.nidId}\`).`,
		);
	}

	// Sort newest-first
	milestones.sort((a, b) => b.date.localeCompare(a.date));

	const specRows = [
		['NID ID', `\`${rec.nidId}\`${rec.federalId && rec.federalId !== rec.nidId ? ` (Federal ID: \`${rec.federalId}\`)` : ''}`],
		['Location', [rec.city, rec.county ? `${rec.county} County` : '', rec.state].filter(Boolean).join(', ') || 'United States'],
		rec.river && !/^n\/a$/i.test(rec.river) ? ['River / Stream', rec.river] : null,
		rec.lat != null && rec.lon != null ? ['Coordinates', `${rec.lat.toFixed(5)}, ${rec.lon.toFixed(5)}`] : null,
		rec.tribalArea ? ['Tribal / Native Area', rec.tribalArea] : null,
		rec.ownerNames ? ['Owner(s)', `${rec.ownerNames}${rec.primaryOwnerType ? ` (${rec.primaryOwnerType})` : ''}`] : null,
		rec.federalAgencyOwners ? ['Federal Agency', rec.federalAgencyOwners] : null,
		rec.primaryPurpose ? ['Purpose(s)', rec.purposes || rec.primaryPurpose] : null,
		rec.primaryDamType ? ['Dam Type', rec.damTypes || rec.primaryDamType] : null,
		rec.nidHeightFt ? ['Height / Length', [fmtNum(rec.nidHeightFt, 'ft high'), fmtNum(rec.damLengthFt, 'ft long')].filter(Boolean).join(' · ')] : null,
		rec.nidStorageAcreFt || rec.maxStorageAcreFt ? ['Storage Capacity', [fmtNum(rec.nidStorageAcreFt, 'acre-ft (NID)'), fmtNum(rec.maxStorageAcreFt, 'acre-ft (max)'), fmtNum(rec.surfaceAreaAcres, 'acres')].filter(Boolean).join(' · ')] : null,
		rec.hazardPotential ? ['Hazard / Condition', `${rec.hazardPotential} hazard${rec.conditionAssessment ? ` · Condition: ${rec.conditionAssessment}` : ''}`] : null,
		rec.congressionalDistrict ? ['Congressional District', rec.congressionalDistrict] : null,
	].filter(Boolean);

	const lines = [lead, ''];
	if (milestones.length > 0) {
		lines.push('## Timeline');
		for (const m of milestones) {
			lines.push(`- **${m.date}** — **${m.title}:** ${m.summary}`);
		}
		lines.push('');
	}
	if (specRows.length > 0) {
		lines.push('### Dam Specifications', '', '| Attribute | Value |', '| --- | --- |');
		for (const [k, v] of specRows) {
			lines.push(`| **${k}** | ${String(v).replace(/\|/g, '/')} |`);
		}
		lines.push('');
	}
	const sources = [`https://nid.sec.usace.army.mil/#/dams/system/${encodeURIComponent(rec.nidId)}/summary`];
	if (rec.websiteUrl && /^https?:\/\//i.test(rec.websiteUrl)) {
		sources.push(rec.websiteUrl);
	}
	lines.push('## Sources', ...sources.map((u) => `- ${u}`));

	return { summary: lines.join('\n').trim(), milestones };
}

async function main() {
	if (REDOWNLOAD || !fs.existsSync(NID_CSV_PATH)) {
		console.log('Downloading official USACE NID nation.csv...');
		fs.mkdirSync(path.dirname(NID_CSV_PATH), { recursive: true });
		const res = await fetch('https://nid.sec.usace.army.mil/api/nation/csv');
		if (!res.ok) throw new Error(`NID download failed: HTTP ${res.status}`);
		const buf = Buffer.from(await res.arrayBuffer());
		fs.writeFileSync(NID_CSV_PATH, buf);
		console.log(`Downloaded ${(buf.length / 1e6).toFixed(1)} MB to ${NID_CSV_PATH}`);
	}

	const rawText = fs.readFileSync(NID_CSV_PATH, 'utf8');
	const rowIter = parseCsvRows(rawText);

	// Skip optional "Data Last Updated:,YYYY-MM-DD" preamble line
	let header = rowIter.next().value;
	if (!header) throw new Error('Empty NID CSV');
	if (header[0] && /^data last updated/i.test(header[0])) {
		console.log('NID CSV preamble:', header.slice(0, 2).join(' '));
		header = rowIter.next().value;
	}
	if (!header || !header.includes('NID ID')) {
		throw new Error(`Unexpected NID CSV headers: ${JSON.stringify(header?.slice(0, 8))}`);
	}

	const colIdx = new Map();
	header.forEach((h, i) => colIdx.set(String(h || '').trim(), i));
	const get = (row, col) => {
		const idx = colIdx.get(col);
		return idx == null ? '' : String(row[idx] ?? '').trim();
	};

	// First pass: collect parsed records & count normalized names so duplicate names get NID-ID disambiguation
	const records = [];
	const nameCounts = new Map();
	for (const row of rowIter) {
		if (!row || row.length < 10) continue;
		const nidId = get(row, 'NID ID');
		const rawName = get(row, 'Dam Name');
		if (!nidId || !rawName) continue;
		const state = get(row, 'State');
		const displayName = cleanDamName(rawName, state);
		if (!displayName) continue;

		const stateAbbrev = STATE_ABBREV[state.toLowerCase()] || (state.length === 2 ? state.toUpperCase() : null);
		const county = get(row, 'County').replace(/\s+county$/i, '').trim();
		const city = get(row, 'City');
		const river = get(row, 'River or Stream Name');
		const ownerNames = get(row, 'Owner Names');
		const primaryOwnerType = get(row, 'Primary Owner Type');
		const federalAgencyOwners = get(row, 'Federal Agency Owners');
		const fedConstruction = get(row, 'Federal Agency Involvement Construction');
		const fedOperation = get(row, 'Federal Agency Involvement Operation');
		const primaryPurpose = get(row, 'Primary Purpose');
		const purposes = get(row, 'Purposes');
		const primaryDamType = get(row, 'Primary Dam Type');
		const damTypes = get(row, 'Dam Types');
		const nidHeightFt = parseNum(get(row, 'NID Height (Ft)')) ?? parseNum(get(row, 'Dam Height (Ft)'));
		const damLengthFt = parseNum(get(row, 'Dam Length (Ft)'));
		const nidStorageAcreFt = parseNum(get(row, 'NID Storage (Acre-Ft)'));
		const maxStorageAcreFt = parseNum(get(row, 'Max Storage (Acre-Ft)'));
		const surfaceAreaAcres = parseNum(get(row, 'Surface Area (Acres)'));
		const lat = parseNum(get(row, 'Latitude'));
		const lon = parseNum(get(row, 'Longitude'));
		const hazardPotential = get(row, 'Hazard Potential Classification');
		const conditionAssessment = get(row, 'Condition Assessment');
		const conditionAssessmentDate = parseNidDate(get(row, 'Condition Assessment Date'));
		const operationalStatus = get(row, 'Operational Status');
		const operationalStatusDate = parseNidDate(get(row, 'Operational Status Date'));
		const yearCompleted = parseNidDate(get(row, 'Year Completed'));
		const yearsModified = get(row, 'Years Modified');
		const lastInspectionDate = parseNidDate(get(row, 'Last Inspection Date'));
		const inspectionFrequency = get(row, 'Inspection Frequency');
		const eapPrepared = get(row, 'EAP Prepared');
		const eapLastRevisionDate = parseNidDate(get(row, 'EAP Last Revision Date'));
		const dataLastUpdated = parseNidDate(get(row, 'Data Last Updated'));
		const otherNames = get(row, 'Other Names');
		const formerNames = get(row, 'Former Names');
		const federalId = get(row, 'Federal ID');
		const designerNames = get(row, 'Designer Names');
		const congressionalDistrict = get(row, 'Congressional District');
		const tribalArea = get(row, 'American Indian/Alaska Native/Native Hawaiian');
		const websiteUrl = get(row, 'Website URL');
		const section7 = get(row, 'Non-USACE Dam with USACE Flood Control Storage Authority (Section 7, Flood Control Act of 1944)');

		const isFederal =
			/^federal$/i.test(primaryOwnerType) ||
			Boolean(federalAgencyOwners) ||
			/\b(?:USACE|USBR|TVA|BIA|USFS|IBWC|CORPS OF ENGINEERS|RECLAMATION)\b/i.test(`${ownerNames} ${federalAgencyOwners} ${fedOperation}`);
		const isMajor =
			(nidStorageAcreFt != null && nidStorageAcreFt >= 50000) ||
			(nidHeightFt != null && nidHeightFt >= 100);
		const nidPriorityRank =
			isFederal || isMajor ? 1
			: /^high$/i.test(hazardPotential) ? 2
			: /^significant$/i.test(hazardPotential) ? 3
			: 4;

		const normName = normalizeText(displayName);
		nameCounts.set(normName, (nameCounts.get(normName) || 0) + 1);

		records.push({
			nidId,
			federalId,
			rawName,
			displayName,
			normName,
			otherNames,
			formerNames,
			state,
			stateAbbrev,
			county,
			city,
			river,
			lat,
			lon,
			ownerNames,
			primaryOwnerType,
			federalAgencyOwners,
			fedConstruction,
			fedOperation,
			designerNames,
			primaryPurpose,
			purposes,
			primaryDamType,
			damTypes,
			nidHeightFt,
			damLengthFt,
			nidStorageAcreFt,
			maxStorageAcreFt,
			surfaceAreaAcres,
			hazardPotential,
			conditionAssessment,
			conditionAssessmentDate,
			operationalStatus,
			operationalStatusDate,
			yearCompleted,
			yearsModified,
			lastInspectionDate,
			inspectionFrequency,
			eapPrepared,
			eapLastRevisionDate,
			dataLastUpdated,
			congressionalDistrict,
			tribalArea,
			websiteUrl,
			section7,
			nidPriorityRank,
		});
		if (LIMIT > 0 && records.length >= LIMIT) break;
	}

	const prioCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
	for (const r of records) prioCounts[r.nidPriorityRank] += 1;
	console.log(`Parsed ${records.length.toLocaleString()} NID dams. Priority breakdown:`, prioCounts);
	if (DRY_RUN) {
		console.log('Dry-run sample:', records.slice(0, 3));
		return;
	}

	const db = new DatabaseSync(DB_PATH);
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;');

	// Lookup existing federal agency profile IDs for linking
	const agencyMap = new Map();
	for (const a of db.prepare("SELECT id, slug FROM profiles WHERE slug IN ('government:u-s-army-corps-of-engineers','government:bureau-of-reclamation','government:tennessee-valley-authority-tva','government:natural-resources-conservation-service-nrcs','government:united-states-forest-service-usfs','government:bureau-of-indian-affairs')").all()) {
		agencyMap.set(String(a.slug), String(a.id));
	}

	// Pre-load existing NID identifiers and region slugs/names
	const existingByNid = new Map();
	for (const r of db.prepare("SELECT profile_id, value FROM profile_identifiers WHERE scheme = 'source_id' AND value LIKE 'NID:%'").all()) {
		existingByNid.set(String(r.value).slice(4).toUpperCase(), String(r.profile_id));
	}
	const existingRegionsBySlug = new Map();
	const existingRegionsByNorm = new Map();
	for (const r of db.prepare("SELECT id, slug, normalized_name, summary, metadata_json FROM profiles WHERE profile_type = 'region'").all()) {
		existingRegionsBySlug.set(String(r.slug), r);
		const n = String(r.normalized_name || '');
		if (n && !existingRegionsByNorm.has(n)) existingRegionsByNorm.set(n, r);
	}

	const insertProfile = db.prepare(`
		INSERT INTO profiles (id, slug, profile_type, name, normalized_name, status, summary, start_date, end_date, metadata_json, created_at, updated_at)
		VALUES (?, ?, 'region', ?, ?, 'active', ?, ?, NULL, ?, ?, ?)
	`);
	const updateProfileMeta = db.prepare(`
		UPDATE profiles SET start_date = COALESCE(start_date, ?), metadata_json = ?, updated_at = ? WHERE id = ?
	`);
	const insertIdent = db.prepare(`
		INSERT OR IGNORE INTO profile_identifiers (id, profile_id, scheme, value, normalized_value, source_corpus)
		VALUES (?, ?, ?, ?, ?, ?)
	`);
	const insertAlias = db.prepare(`
		INSERT OR IGNORE INTO profile_aliases (id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus)
		VALUES (?, ?, ?, ?, ?, 0.95, ?)
	`);
	const insertLoc = db.prepare(`
		INSERT OR IGNORE INTO profile_locations (id, profile_id, raw, city, county, state, country, geo_key, lat, lon, role, source_corpus, confirmed)
		VALUES (?, ?, ?, ?, ?, ?, 'US', ?, ?, ?, 'site', ?, 1)
	`);
	const insertTl = db.prepare(`
		INSERT OR IGNORE INTO timeline_entries (id, dedupe_key, profile_id, event_date, date_precision, title, summary, angle, entry_kind, geo_key, geo_label, confidence, source_corpus, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'infrastructure', 'observation', ?, ?, 0.92, ?, ?, ?)
	`);
	const insertLink = db.prepare(`
		INSERT OR IGNORE INTO profile_links (id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label, start_date, end_date, status, confidence, angle, source_corpus, evidence_note, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'affiliated_with', ?, ?, NULL, 'observed', 0.92, 'infrastructure', ?, ?, ?, ?)
	`);

	const now = new Date().toISOString();
	let created = 0;
	let matchedExisting = 0;
	let linksAdded = 0;
	const BATCH_SIZE = 1500;
	const usedSlugs = new Set(existingRegionsBySlug.keys());

	const resolveAgencyLinks = (rec) => {
		const hay = `${rec.federalAgencyOwners} ${rec.ownerNames} ${rec.fedConstruction} ${rec.fedOperation}`.toUpperCase();
		const out = [];
		if (/\bUSACE\b|ARMY CORPS OF ENGINEERS|CORPS OF ENGINEERS/.test(hay) || /^yes$/i.test(rec.section7)) {
			const id = agencyMap.get('government:u-s-army-corps-of-engineers');
			if (id) out.push({ agencyId: id, role: /^yes$/i.test(rec.section7) ? 'USACE Section 7 Flood Control Authority' : 'USACE Federal Dam' });
		}
		if (/\bUSBR\b|BUREAU OF RECLAMATION/.test(hay)) {
			const id = agencyMap.get('government:bureau-of-reclamation');
			if (id) out.push({ agencyId: id, role: 'Bureau of Reclamation Dam' });
		}
		if (/\bTVA\b|TENNESSEE VALLEY AUTHORITY/.test(hay)) {
			const id = agencyMap.get('government:tennessee-valley-authority-tva');
			if (id) out.push({ agencyId: id, role: 'TVA Dam' });
		}
		if (/\bNRCS\b|NATURAL RESOURCES CONSERVATION/.test(hay)) {
			const id = agencyMap.get('government:natural-resources-conservation-service-nrcs');
			if (id) out.push({ agencyId: id, role: 'NRCS Assisted Dam' });
		}
		if (/\bUSFS\b|FOREST SERVICE/.test(hay)) {
			const id = agencyMap.get('government:united-states-forest-service-usfs');
			if (id) out.push({ agencyId: id, role: 'USFS Dam' });
		}
		if (/\bBIA\b|BUREAU OF INDIAN AFFAIRS/.test(hay)) {
			const id = agencyMap.get('government:bureau-of-indian-affairs');
			if (id) out.push({ agencyId: id, role: 'BIA Dam' });
		}
		return out;
	};

	const t0 = Date.now();
	for (let start = 0; start < records.length; start += BATCH_SIZE) {
		const chunk = records.slice(start, start + BATCH_SIZE);
		db.exec('BEGIN IMMEDIATE');
		try {
			for (const rec of chunk) {
				const nidKey = rec.nidId.toUpperCase();
				const nidUrl = `https://nid.sec.usace.army.mil/#/dams/system/${encodeURIComponent(rec.nidId)}/summary`;
				let profileId = existingByNid.get(nidKey) || null;
				let existingRow = null;
				if (!profileId && nameCounts.get(rec.normName) === 1) {
					const byNorm = existingRegionsByNorm.get(rec.normName);
					if (byNorm) {
						profileId = String(byNorm.id);
						existingRow = byNorm;
					}
				}

				const nidMetaFields = {
					nidId: rec.nidId,
					nidFederalId: rec.federalId || null,
					nidPriorityRank: rec.nidPriorityRank,
					regionCategory: 'dam',
					river: rec.river || null,
					state: rec.state || null,
					stateAbbrev: rec.stateAbbrev || null,
					county: rec.county || null,
					city: rec.city || null,
					lat: rec.lat,
					lon: rec.lon,
					ownerNames: rec.ownerNames || null,
					primaryOwnerType: rec.primaryOwnerType || null,
					federalAgencyOwners: rec.federalAgencyOwners || null,
					primaryPurpose: rec.primaryPurpose || null,
					purposes: rec.purposes || null,
					primaryDamType: rec.primaryDamType || null,
					nidHeightFt: rec.nidHeightFt,
					damLengthFt: rec.damLengthFt,
					nidStorageAcreFt: rec.nidStorageAcreFt,
					maxStorageAcreFt: rec.maxStorageAcreFt,
					surfaceAreaAcres: rec.surfaceAreaAcres,
					hazardPotential: rec.hazardPotential || null,
					conditionAssessment: rec.conditionAssessment || null,
					conditionAssessmentDate: rec.conditionAssessmentDate || null,
					operationalStatus: rec.operationalStatus || null,
					operationalStatusDate: rec.operationalStatusDate || null,
					yearCompleted: rec.yearCompleted || null,
					yearsModified: rec.yearsModified || null,
					lastInspectionDate: rec.lastInspectionDate || null,
					eapPrepared: rec.eapPrepared || null,
					eapLastRevisionDate: rec.eapLastRevisionDate || null,
					tribalArea: rec.tribalArea || null,
					congressionalDistrict: rec.congressionalDistrict || null,
					websiteUrl: rec.websiteUrl || null,
					nidUrl,
				};

				const geoLabel = [rec.county ? `${rec.county} County` : '', rec.stateAbbrev || rec.state].filter(Boolean).join(', ');
				const geoKey = normalizeText(`${rec.county || ''} ${rec.stateAbbrev || rec.state || ''} us`);

				if (profileId) {
					matchedExisting += 1;
					let curMeta = {};
					if (existingRow?.metadata_json) {
						try { curMeta = JSON.parse(String(existingRow.metadata_json)); } catch {}
					} else {
						const rowMeta = db.prepare('SELECT metadata_json FROM profiles WHERE id = ?').get(profileId);
						if (rowMeta?.metadata_json) {
							try { curMeta = JSON.parse(String(rowMeta.metadata_json)); } catch {}
						}
					}
					const prevCorpora = Array.isArray(curMeta.corpora) ? curMeta.corpora.map(String) : [];
					if (!prevCorpora.includes(SOURCE_CORPUS)) prevCorpora.push(SOURCE_CORPUS);
					const mergedMeta = { ...curMeta, ...nidMetaFields, corpora: prevCorpora };
					updateProfileMeta.run(rec.yearCompleted || null, JSON.stringify(mergedMeta), now, profileId);
				} else {
					const isDupName = (nameCounts.get(rec.normName) || 0) > 1;
					const isSingleWord = !/\s/.test(rec.displayName.trim());
					const hasDamWord = /\b(?:dam|lake|pond|reservoir|levee|lock|dike|weir|basin|creek|river|branch|canal|impoundment|retention|detention|site|structure|tank|lagoon|watershed)\b/i.test(rec.displayName);
					const baseTitle = !hasDamWord ? `${rec.displayName} Dam` : rec.displayName;
					const locSuffix = [rec.county ? `${rec.county} County` : '', rec.stateAbbrev || rec.state].filter(Boolean).join(', ');
					const displayTitle =
						(isSingleWord || isDupName) && locSuffix && !baseTitle.includes(rec.stateAbbrev || '__none__')
							? `${baseTitle} (${locSuffix})`
							: isSingleWord
								? `${baseTitle} (${rec.nidId})`
								: baseTitle;
					const baseSlug = `region:${slugify(baseTitle, 64)}`;
					let slug =
						isSingleWord || isDupName || usedSlugs.has(baseSlug)
							? `region:${slugify(baseTitle, 52)}-${slugify(rec.nidId, 18)}`
							: baseSlug;
					if (usedSlugs.has(slug)) {
						slug = `region:${slugify(baseTitle, 44)}-${slugify(rec.nidId, 18)}-${crypto.randomBytes(2).toString('hex')}`;
					}
					usedSlugs.add(slug);
					const { summary, milestones } = buildInitialSummaryAndMilestones({ ...rec, displayName: displayTitle });

					profileId = crypto.randomUUID();
					const fullMeta = {
						...nidMetaFields,
						overviewStyle: 'lead_plus_timeline_rail',
						formatMode: 'dated_expressive',
						corpora: [SOURCE_CORPUS],
					};
					insertProfile.run(
						profileId,
						slug,
						displayTitle,
						normalizeText(displayTitle),
						summary,
						rec.yearCompleted || null,
						JSON.stringify(fullMeta),
						now,
						now,
					);
					existingByNid.set(nidKey, profileId);
					created += 1;

					for (const m of milestones) {
						const prec = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? 'day' : /^\d{4}-\d{2}$/.test(m.date) ? 'month' : 'year';
						const dedupe = crypto.createHash('md5').update(`${profileId}|${m.date}|${m.title}`).digest('hex');
						insertTl.run(
							crypto.randomUUID(),
							dedupe,
							profileId,
							m.date,
							prec,
							m.title.slice(0, 140),
							m.summary.slice(0, 500),
							geoKey || null,
							geoLabel || null,
							SOURCE_CORPUS,
							JSON.stringify({ fromSummaryTimeline: true, rawDateLabel: m.date, nidId: rec.nidId, sourceUrl: nidUrl }),
							now,
						);
					}
				}

				// Identifiers
				insertIdent.run(crypto.randomUUID(), profileId, 'source_id', `NID:${rec.nidId}`, `nid:${rec.nidId.toLowerCase()}`, SOURCE_CORPUS);
				insertIdent.run(crypto.randomUUID(), profileId, 'url', nidUrl, nidUrl.toLowerCase(), SOURCE_CORPUS);

				// Aliases (Other Names & Former Names)
				const aliasInputs = [
					...(rec.otherNames ? rec.otherNames.split(/[;|]+/).map((a) => ({ alias: a.trim(), kind: 'other_name' })) : []),
					...(rec.formerNames ? rec.formerNames.split(/[;|]+/).map((a) => ({ alias: a.trim(), kind: 'former_name' })) : []),
				];
				for (const al of aliasInputs) {
					if (!al.alias || al.alias.length < 3 || /^n\/a$/i.test(al.alias)) continue;
					const na = normalizeText(al.alias);
					if (!na || na === rec.normName) continue;
					insertAlias.run(crypto.randomUUID(), profileId, al.alias, na, al.kind, SOURCE_CORPUS);
				}

				// Location
				const locRaw = [rec.city, rec.county ? `${rec.county} County` : '', rec.stateAbbrev || rec.state].filter(Boolean).join(', ');
				if (locRaw) {
					insertLoc.run(
						crypto.randomUUID(),
						profileId,
						locRaw,
						rec.city || null,
						rec.county ? `${rec.county} County` : null,
						rec.stateAbbrev || rec.state || null,
						geoKey || normalizeText(locRaw),
						rec.lat,
						rec.lon,
						SOURCE_CORPUS,
					);
				}

				// Federal agency links
				for (const ag of resolveAgencyLinks(rec)) {
					const dedupe = crypto.createHash('md5').update(`${profileId}|${ag.agencyId}|affiliated_with`).digest('hex');
					const info = insertLink.run(
						crypto.randomUUID(),
						dedupe,
						profileId,
						ag.agencyId,
						ag.role,
						rec.yearCompleted || null,
						SOURCE_CORPUS,
						`NID ID ${rec.nidId}${rec.ownerNames ? ` · ${rec.ownerNames}` : ''}`,
						now,
						now,
					);
					if (info.changes > 0) linksAdded += 1;
				}
			}
			db.exec('COMMIT');
		} catch (err) {
			db.exec('ROLLBACK');
			throw err;
		}
		const done = Math.min(start + chunk.length, records.length);
		const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
		if (done % 6000 < BATCH_SIZE || done === records.length) {
			console.log(`Progress: ${done.toLocaleString()}/${records.length.toLocaleString()} (${elapsed}s) — created: ${created.toLocaleString()}, matched: ${matchedExisting.toLocaleString()}, agency links: ${linksAdded.toLocaleString()}`);
		}
	}

	fs.mkdirSync(path.dirname(MONITOR_PATH), { recursive: true });
	fs.writeFileSync(
		MONITOR_PATH,
		JSON.stringify(
			{
				ok: true,
				finishedAt: new Date().toISOString(),
				totalCsvRows: records.length,
				created,
				matchedExisting,
				linksAdded,
				priorityBreakdown: prioCounts,
			},
			null,
			2,
		),
	);
	console.log(`Done! Created ${created.toLocaleString()} new US dam region profiles, enriched ${matchedExisting.toLocaleString()} existing, added ${linksAdded.toLocaleString()} federal agency links.`);
}

main().catch((err) => {
	console.error('[import-us-dams-nid] fatal:', err);
	process.exit(1);
});
