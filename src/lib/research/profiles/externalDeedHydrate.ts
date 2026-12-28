/**
 * Hydrate step: brand-new region / empty-deed profiles → search external + local
 * deed corpora and pin hits onto Timeline land_records.
 *
 * Sources (bounded, quota-aware):
 *  1. Local Dallas PublicSearch JSONL (`.data/dallas-deeds`)
 *  2. Local Oklahoma County day JSONL (`.data/oklahoma-county-deeds`) when present
 *  3. OKCR API v1 (`okcrSearch`) when OKCR_API_KEY is set — party_name or place text
 *
 * Does not replace gatherLocalDeedsForProfile; runs when that path is empty/sparse
 * for a region or for a person/firm that already has a county/state hook.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { okcrSearch, partitionOkcrParties, type OkcrInstrumentHit } from '@/lib/research/profiles/okcrApi';
import { parseRegionPlaceHints } from '@/lib/research/profiles/seedQueryBuilder';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import { upsertTimelineEntry } from '@/lib/research/profiles/store';
import type { ProfileDetail } from '@/lib/research/profiles/types';

const STATE_EXPAND: Record<string, string> = {
	OK: 'Oklahoma',
	TX: 'Texas',
	AR: 'Arkansas',
	KS: 'Kansas',
	MO: 'Missouri',
	NM: 'New Mexico',
	CO: 'Colorado',
	LA: 'Louisiana',
};

function expandUsStateName(raw: string | null | undefined): { abbrev: string; full: string } {
	const s = String(raw || '').trim();
	if (!s) return { abbrev: '', full: '' };
	const up = s.toUpperCase();
	if (STATE_EXPAND[up]) return { abbrev: up, full: STATE_EXPAND[up]! };
	for (const [abbr, full] of Object.entries(STATE_EXPAND)) {
		if (full.toLowerCase() === s.toLowerCase()) return { abbrev: abbr, full };
	}
	if (/^[A-Za-z]{2}$/.test(s)) return { abbrev: up, full: s };
	return { abbrev: '', full: s };
}

export type ExternalDeedHit = {
	source: 'dallas-jsonl' | 'oklahoma-county-jsonl' | 'okcr-api';
	county: string;
	state: string;
	instrument: string;
	docType: string;
	date: string | null;
	grantors: string[];
	grantees: string[];
	legal: string | null;
	detailUrl: string | null;
	portalId?: string | null;
};

export type ExternalDeedHydrateResult = {
	ran: boolean;
	brandNew: boolean;
	reason: string;
	countiesTried: string[];
	queries: string[];
	hits: number;
	written: number;
	skipped: number;
	errors: string[];
	sources: string[];
};

const MAX_HITS_PER_SOURCE = 12;
const MAX_TIMELINE_WRITES = 20;
const MAX_COUNTIES = 3;

function normalizePartyNeedle(name: string): string {
	return String(name || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.replace(/\b(?:jr\.?|sr\.?|ii|iii|iv)\b/gi, ' ')
		.replace(/[^\w\s,'-]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/** OKCR / clerk style LAST, FIRST from "First Middle Last". */
export function personToRecorderPartyName(fullName: string): string | null {
	const clean = normalizePartyNeedle(fullName);
	const parts = clean.split(/\s+/).filter(Boolean);
	if (parts.length < 2) return null;
	const first = parts[0]!;
	const last = parts[parts.length - 1]!;
	if (first.length < 2 || last.length < 2) return null;
	return `${last.toUpperCase()}, ${first.toUpperCase()}`;
}

function loadOkcrCountySites(): Array<{ site: string; name: string }> {
	const out: Array<{ site: string; name: string }> = [];
	const seen = new Set<string>();
	for (const rel of [
		'scripts/okcr-bryan-area-counties.json',
		'scripts/okcr-east-i35-counties.json',
		'scripts/okcr-rest-ok-counties.json',
	]) {
		const p = path.join(process.cwd(), rel);
		if (!fs.existsSync(p)) continue;
		try {
			const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as {
				counties?: Array<{ site?: string; name?: string }>;
			};
			for (const c of raw.counties || []) {
				const site = String(c.site || '')
					.trim()
					.toLowerCase();
				const name = String(c.name || `${site} County`).trim();
				if (!site || seen.has(site)) continue;
				seen.add(site);
				out.push({ site, name });
			}
		} catch {
			/* ignore */
		}
	}
	return out;
}

function resolveOkcrSite(countyLabel: string): string | null {
	const raw = String(countyLabel || '')
		.replace(/\s+County$/i, '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
	if (!raw) return null;
	const aliases: Record<string, string> = {
		leflore: 'leflore',
		'le flore': 'leflore',
		mccurtain: 'mccurtain',
		mcintosh: 'mcintosh',
		mcclain: 'mcclain',
	};
	if (aliases[raw]) return aliases[raw];
	const sites = loadOkcrCountySites();
	for (const c of sites) {
		const n = c.name
			.replace(/\s+County$/i, '')
			.toLowerCase()
			.replace(/[^a-z0-9]/g, '');
		if (n === raw || c.site === raw) return c.site;
	}
	// Accept bare slug if it looks like an OKCR site token.
	if (/^[a-z]{3,20}$/.test(raw)) return raw;
	return null;
}

export function resolveDeedSearchContext(detail: ProfileDetail): {
	stateAbbrev: string;
	stateFull: string;
	counties: string[];
	city: string;
	placeName: string;
	partyNames: string[];
	isRegion: boolean;
} {
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	const isRegion = detail.profile.profileType === 'region';
	let city = '';
	let county = '';
	let stateRaw = '';
	for (const loc of detail.locations || []) {
		if (!city && loc.city) city = String(loc.city).trim();
		if (!county && loc.county) county = String(loc.county).trim();
		if (!stateRaw && loc.state) stateRaw = String(loc.state).trim();
		const raw = String(loc.raw || '');
		const mCty = raw.match(/\b([A-Za-z][A-Za-z .'-]+ County)\b/i);
		if (!county && mCty) county = mCty[1]!.trim();
	}
	if (typeof meta.county === 'string' && !county) county = meta.county.trim();
	if (typeof meta.city === 'string' && !city) city = meta.city.trim();
	if (typeof meta.stateAbbrev === 'string' && !stateRaw) stateRaw = meta.stateAbbrev.trim();
	if (typeof meta.state === 'string' && !stateRaw) stateRaw = meta.state.trim();

	if (isRegion) {
		const hints = parseRegionPlaceHints({
			name: detail.profile.name,
			slug: detail.profile.slug,
			city: city || undefined,
			county: county || undefined,
			state: stateRaw || undefined,
			country: typeof meta.country === 'string' ? meta.country : undefined,
		});
		if (hints.city) city = hints.city;
		if (hints.county) county = hints.county;
		if (hints.stateAbbrev || hints.stateFull) stateRaw = hints.stateAbbrev || hints.stateFull || stateRaw;
	}

	const st = expandUsStateName(stateRaw || (county ? 'OK' : ''));
	const counties: string[] = [];
	if (county) counties.push(county.endsWith('County') ? county : `${county} County`);
	// Region named "X County" itself
	if (isRegion && /\bCounty\b/i.test(detail.profile.name) && !counties.length) {
		counties.push(detail.profile.name.replace(/\s*\([^)]*\)\s*$/, '').trim());
	}

	const partyNames: string[] = [];
	const pushParty = (s: string) => {
		const t = normalizePartyNeedle(s);
		if (t.length >= 5 && !partyNames.some((p) => p.toLowerCase() === t.toLowerCase())) {
			partyNames.push(t);
		}
	};
	if (detail.profile.profileType === 'person') {
		const rec = personToRecorderPartyName(detail.profile.name);
		if (rec) partyNames.push(rec);
		pushParty(detail.profile.name);
		for (const al of detail.aliases || []) {
			if (al.aliasKind === 'slug') continue;
			const a = String(al.alias || '').trim();
			if (a.includes(',')) partyNames.push(a.toUpperCase());
			else {
				const r = personToRecorderPartyName(a);
				if (r) partyNames.push(r);
			}
		}
	} else if (detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit') {
		pushParty(detail.profile.name);
		for (const al of detail.aliases || []) {
			if (al.aliasKind === 'slug') continue;
			pushParty(String(al.alias || ''));
		}
	}

	const placeName = isRegion
		? detail.profile.name.replace(/\s*\([^)]*\)\s*$/, '').trim()
		: city || '';

	return {
		stateAbbrev: st.abbrev || '',
		stateFull: st.full || '',
		counties: counties.slice(0, MAX_COUNTIES),
		city,
		placeName,
		partyNames: partyNames.slice(0, 4),
		isRegion,
	};
}

/** Brand-new = region with no/few land_records, or person/firm with place hook but no local deeds. */
export function isBrandNewDeedScope(
	detail: ProfileDetail,
	localDeedCount: number,
): { brandNew: boolean; reason: string } {
	const ctx = resolveDeedSearchContext(detail);
	const landCount = countLandRecords(detail.profile.id);
	if (detail.profile.profileType === 'region') {
		if (landCount === 0) {
			return { brandNew: true, reason: 'region_zero_land_records' };
		}
		if (landCount < 3 && (ctx.counties.length > 0 || ctx.placeName)) {
			return { brandNew: true, reason: 'region_sparse_land_records' };
		}
		return { brandNew: false, reason: 'region_already_has_deeds' };
	}
	if (localDeedCount > 0 || landCount > 0) {
		return { brandNew: false, reason: 'has_local_deeds' };
	}
	if (!ctx.counties.length && !ctx.stateAbbrev && !ctx.city) {
		return { brandNew: false, reason: 'no_place_hook' };
	}
	if (detail.profile.profileType === 'person' || detail.profile.profileType === 'firm') {
		return { brandNew: true, reason: 'person_or_firm_empty_deeds_with_place' };
	}
	return { brandNew: false, reason: `skip_type_${detail.profile.profileType}` };
}

function countLandOn(db: { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } }, profileId: string): number {
	try {
		const row = db
			.prepare(
				`SELECT COUNT(*) AS n FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records'`,
			)
			.get(profileId) as { n?: number } | undefined;
		return Number(row?.n || 0);
	} catch {
		return 0;
	}
}

/** Dual-read: Phase-3 land_records live on profiles_deeds; SoR may still hold legacy rows. */
function countLandRecords(profileId: string): number {
	let n = 0;
	try {
		n += countLandOn(getProfilesDeedsDb(), profileId);
	} catch {
		/* deeds db unavailable */
	}
	try {
		n += countLandOn(getProfilesDb(), profileId);
	} catch {
		/* SoR unavailable */
	}
	return n;
}

async function searchDallasJsonl(needles: string[]): Promise<ExternalDeedHit[]> {
	const root = path.join(process.cwd(), '.data/dallas-deeds/records/RP');
	if (!fs.existsSync(root) || !needles.length) return [];
	const lows = needles.map((n) => n.toLowerCase()).filter((n) => n.length >= 5);
	if (!lows.length) return [];
	const hits: ExternalDeedHit[] = [];
	const years = fs
		.readdirSync(root)
		.filter((y) => /^\d{4}$/.test(y))
		.sort()
		.reverse()
		.slice(0, 8);
	for (const year of years) {
		if (hits.length >= MAX_HITS_PER_SOURCE) break;
		const yearDir = path.join(root, year);
		let files: string[] = [];
		try {
			files = fs
				.readdirSync(yearDir)
				.filter((f) => f.endsWith('.jsonl'))
				.sort()
				.reverse();
		} catch {
			continue;
		}
		for (const file of files.slice(0, 40)) {
			if (hits.length >= MAX_HITS_PER_SOURCE) break;
			const fp = path.join(yearDir, file);
			const rl = createInterface({
				input: fs.createReadStream(fp, { encoding: 'utf8' }),
				crlfDelay: Infinity,
			});
			for await (const line of rl) {
				if (hits.length >= MAX_HITS_PER_SOURCE) break;
				const low = line.toLowerCase();
				if (!lows.some((n) => low.includes(n))) continue;
				try {
					const rec = JSON.parse(line) as {
						id?: string;
						docNumber?: string;
						docType?: string;
						docTypeCode?: string;
						recordedDate?: string;
						grantor?: string[];
						grantee?: string[];
						legalDescription?: string[];
						legals?: Array<{ developmentName?: string }>;
					};
					const grantors = Array.isArray(rec.grantor) ? rec.grantor.map(String) : [];
					const grantees = Array.isArray(rec.grantee) ? rec.grantee.map(String) : [];
					const blob = `${grantors.join(' ')} ${grantees.join(' ')}`.toLowerCase();
					const placeBlob = [
						...(Array.isArray(rec.legalDescription) ? rec.legalDescription : []),
						...(Array.isArray(rec.legals)
							? rec.legals.map((l) => String(l.developmentName || ''))
							: []),
					]
						.join(' ')
						.toLowerCase();
					const matched =
						lows.some((n) => blob.includes(n)) || lows.some((n) => placeBlob.includes(n));
					if (!matched) continue;
					const instrument = String(rec.docNumber || rec.id || '').trim();
					if (!instrument) continue;
					hits.push({
						source: 'dallas-jsonl',
						county: 'Dallas County',
						state: 'TX',
						instrument,
						docType: String(rec.docType || rec.docTypeCode || 'Deed'),
						date: rec.recordedDate ? String(rec.recordedDate).slice(0, 10) : null,
						grantors,
						grantees,
						legal: Array.isArray(rec.legalDescription)
							? rec.legalDescription.join('; ').slice(0, 400)
							: null,
						detailUrl: rec.id
							? `https://dallas.tx.publicsearch.us/doc/${rec.id}`
							: null,
						portalId: rec.id || null,
					});
				} catch {
					/* skip bad line */
				}
			}
			rl.close();
		}
	}
	return hits;
}

async function searchOklahomaCountyJsonl(needles: string[]): Promise<ExternalDeedHit[]> {
	const root = path.join(process.cwd(), '.data/oklahoma-county-deeds/records/RP');
	if (!fs.existsSync(root) || !needles.length) return [];
	const lows = needles.map((n) => n.toLowerCase()).filter((n) => n.length >= 5);
	const hits: ExternalDeedHit[] = [];
	const years = fs
		.readdirSync(root)
		.filter((y) => /^\d{4}$/.test(y))
		.sort()
		.reverse()
		.slice(0, 6);
	for (const year of years) {
		if (hits.length >= MAX_HITS_PER_SOURCE) break;
		const yearDir = path.join(root, year);
		let files: string[] = [];
		try {
			files = fs
				.readdirSync(yearDir)
				.filter((f) => f.endsWith('.jsonl'))
				.sort()
				.reverse()
				.slice(0, 30);
		} catch {
			continue;
		}
		for (const file of files) {
			if (hits.length >= MAX_HITS_PER_SOURCE) break;
			const rl = createInterface({
				input: fs.createReadStream(path.join(yearDir, file), { encoding: 'utf8' }),
				crlfDelay: Infinity,
			});
			for await (const line of rl) {
				if (hits.length >= MAX_HITS_PER_SOURCE) break;
				const low = line.toLowerCase();
				if (!lows.some((n) => low.includes(n))) continue;
				try {
					const rec = JSON.parse(line) as Record<string, unknown>;
					const grantors = []
						.concat(rec.grantor as string[] | string | undefined || [])
						.concat(rec.grantors as string[] | string | undefined || [])
						.flatMap((x) => (Array.isArray(x) ? x : [x]))
						.map(String)
						.filter(Boolean);
					const grantees = []
						.concat(rec.grantee as string[] | string | undefined || [])
						.concat(rec.grantees as string[] | string | undefined || [])
						.flatMap((x) => (Array.isArray(x) ? x : [x]))
						.map(String)
						.filter(Boolean);
					const instrument = String(
						rec.docno || rec.docNumber || rec.instrument || rec.id || '',
					).trim();
					if (!instrument) continue;
					hits.push({
						source: 'oklahoma-county-jsonl',
						county: 'Oklahoma County',
						state: 'OK',
						instrument,
						docType: String(rec.dtype || rec.docType || 'Deed'),
						date: String(rec.recordedDate || rec.date || '').slice(0, 10) || null,
						grantors,
						grantees,
						legal: String(rec.legal || rec.legalDescription || '').slice(0, 400) || null,
						detailUrl: null,
					});
				} catch {
					/* skip */
				}
			}
			rl.close();
		}
	}
	return hits;
}

function okcrHitToExternal(hit: OkcrInstrumentHit, countyLabel: string): ExternalDeedHit | null {
	const instrument = String(hit.instrument_number || '').trim();
	if (!instrument) return null;
	const parts = partitionOkcrParties(hit.parties);
	const grantors =
		parts.grantors.length > 0
			? parts.grantors
			: hit.grantor
				? [String(hit.grantor)]
				: [];
	const grantees =
		parts.grantees.length > 0
			? parts.grantees
			: hit.grantee
				? [String(hit.grantee)]
				: [];
	return {
		source: 'okcr-api',
		county: countyLabel,
		state: 'OK',
		instrument,
		docType: String(hit.type || 'Deed'),
		date: String(hit.recorded_date || hit.indexed_date || '').slice(0, 10) || null,
		grantors,
		grantees,
		legal: String(hit.legal || hit.legal_description || '').slice(0, 400) || null,
		detailUrl: String(hit.detail_url || hit.url || '') || null,
	};
}

async function searchOkcrApi(opts: {
	counties: string[];
	partyNames: string[];
	placeName: string;
	isRegion: boolean;
}): Promise<{ hits: ExternalDeedHit[]; queries: string[]; errors: string[] }> {
	const hits: ExternalDeedHit[] = [];
	const queries: string[] = [];
	const errors: string[] = [];
	if (!process.env.OKCR_API_KEY && !process.env.OKCOUNTYRECORDS_API_KEY) {
		for (const c of opts.counties.slice(0, MAX_COUNTIES)) {
			queries.push(`okcr:${resolveOkcrSite(c) || c}:skipped_no_key`);
		}
		return { hits, queries, errors: ['okcr_api_key_missing'] };
	}
	for (const countyLabel of opts.counties.slice(0, MAX_COUNTIES)) {
		const site = resolveOkcrSite(countyLabel);
		if (!site) {
			errors.push(`okcr_unknown_county:${countyLabel}`);
			continue;
		}
		if (opts.isRegion && opts.placeName) {
			const q = opts.placeName.slice(0, 80);
			queries.push(`okcr:${site}:text:${q}`);
			try {
				const res = await okcrSearch({
					county: site,
					text: q,
					results_per_page: 10,
				});
				if (!res.ok) errors.push(`okcr_${site}:${res.error || res.status}`);
				else {
					for (const item of res.items) {
						const ext = okcrHitToExternal(item, countyLabel);
						if (ext) hits.push(ext);
					}
				}
			} catch (e: unknown) {
				errors.push(`okcr_${site}:${e instanceof Error ? e.message : String(e)}`);
			}
		} else {
			for (const party of opts.partyNames.slice(0, 2)) {
				queries.push(`okcr:${site}:party:${party}`);
				try {
					const res = await okcrSearch({
						county: site,
						party_name: party,
						results_per_page: 10,
					});
					if (!res.ok) errors.push(`okcr_${site}:${res.error || res.status}`);
					else {
						for (const item of res.items) {
							const ext = okcrHitToExternal(item, countyLabel);
							if (ext) hits.push(ext);
						}
					}
				} catch (e: unknown) {
					errors.push(`okcr_${site}:${e instanceof Error ? e.message : String(e)}`);
				}
			}
		}
	}
	return { hits: hits.slice(0, MAX_HITS_PER_SOURCE), queries, errors };
}

function persistExternalHits(
	detail: ProfileDetail,
	hits: ExternalDeedHit[],
): { written: number; skipped: number } {
	let written = 0;
	let skipped = 0;
	const seen = new Set<string>();
	for (const hit of hits.slice(0, MAX_TIMELINE_WRITES)) {
		const key = `${hit.state}|${hit.county}|${hit.instrument}`.toLowerCase();
		if (seen.has(key)) {
			skipped += 1;
			continue;
		}
		seen.add(key);
		const grantor = hit.grantors.join('; ') || '—';
		const grantee = hit.grantees.join('; ') || '—';
		const summaryParts = [
			`${grantor} → ${grantee}`,
			hit.legal ? `Legal: ${hit.legal}` : null,
		].filter(Boolean);
		try {
			upsertTimelineEntry({
				profileId: detail.profile.id,
				eventDate: hit.date,
				title: `${hit.county}: ${hit.docType} ${hit.instrument}`.trim(),
				summary: summaryParts.join(' · '),
				angle: 'land_records',
				entryKind: 'observation',
				geoLabel: `${hit.county}, ${hit.state === 'TX' ? 'Texas' : hit.state === 'OK' ? 'Oklahoma' : hit.state}`,
				sourceCorpus: `external-deed-hydrate:${hit.source}`,
				dedupeHint: `ext_deed|${detail.profile.id}|${hit.state}|${hit.instrument}`,
				confidence: hit.source === 'okcr-api' ? 0.85 : 0.75,
				metadata: {
					instrument: hit.instrument,
					docType: hit.docType,
					county: hit.county,
					state: hit.state,
					detailUrl: hit.detailUrl || undefined,
					portalId: hit.portalId || undefined,
					grantors: grantor,
					grantees: grantee,
					externalDeedSource: hit.source,
					brandNewExternalDeed: true,
				},
			});
			written += 1;
		} catch {
			skipped += 1;
		}
	}
	return { written, skipped };
}

/**
 * Brand-new / empty-deed external search + Timeline land_records write.
 */
export async function hydrateExternalDeedsForBrandNew(
	detail: ProfileDetail,
	opts?: { localDeedCount?: number; force?: boolean },
): Promise<ExternalDeedHydrateResult> {
	const localDeedCount = opts?.localDeedCount ?? 0;
	const gate = isBrandNewDeedScope(detail, localDeedCount);
	if (!gate.brandNew && !opts?.force) {
		return {
			ran: false,
			brandNew: false,
			reason: gate.reason,
			countiesTried: [],
			queries: [],
			hits: 0,
			written: 0,
			skipped: 0,
			errors: [],
			sources: [],
		};
	}

	const ctx = resolveDeedSearchContext(detail);
	const countiesTried = [...ctx.counties];
	const queries: string[] = [];
	const errors: string[] = [];
	const allHits: ExternalDeedHit[] = [];
	const sources = new Set<string>();

	const needles: string[] = [];
	if (ctx.isRegion) {
		if (ctx.placeName) needles.push(ctx.placeName);
		if (ctx.city) needles.push(ctx.city);
	} else {
		needles.push(...ctx.partyNames);
		if (ctx.city) needles.push(ctx.city);
	}

	// Default OK counties when state is OK but county missing (Bryan-area first for SE OK work).
	if (!countiesTried.length && /^OK|Oklahoma$/i.test(ctx.stateAbbrev || ctx.stateFull || '')) {
		countiesTried.push('Bryan County');
	}

	const okish =
		/^OK|Oklahoma$/i.test(ctx.stateAbbrev || ctx.stateFull || '') ||
		countiesTried.some((c) => resolveOkcrSite(c));
	// Local JSONL corpora are county-scoped and only useful with party needles.
	// Region profiles use OKCR text search — bare city/county needles match everything.
	const partyNeedles = ctx.partyNames.filter((n) => n.length >= 5);
	const useDallasJsonl =
		partyNeedles.length > 0 &&
		(/dallas/i.test(ctx.city) ||
			countiesTried.some((c) => /dallas|collin|tarrant|denton/i.test(c)));
	const useOklahomaCountyJsonl =
		partyNeedles.length > 0 &&
		countiesTried.some((c) =>
			/^oklahoma(\s+county)?$/i.test(String(c).replace(/\s+County$/i, '').trim()),
		);

	if (useDallasJsonl) {
		queries.push(`dallas-jsonl:${partyNeedles.slice(0, 2).join('|')}`);
		try {
			const hits = await searchDallasJsonl(partyNeedles);
			for (const h of hits) {
				allHits.push(h);
				sources.add(h.source);
			}
		} catch (e: unknown) {
			errors.push(`dallas:${e instanceof Error ? e.message : String(e)}`);
		}
	}

	if (useOklahomaCountyJsonl) {
		queries.push(`oklahoma-county-jsonl:${partyNeedles.slice(0, 2).join('|')}`);
		try {
			const hits = await searchOklahomaCountyJsonl(partyNeedles);
			for (const h of hits) {
				allHits.push(h);
				sources.add(h.source);
			}
		} catch (e: unknown) {
			errors.push(`ok_county_jsonl:${e instanceof Error ? e.message : String(e)}`);
		}
	}

	if (okish && countiesTried.length) {
		const okcrPlace = (
			ctx.counties[0] ||
			ctx.placeName ||
			ctx.city ||
			''
		)
			.replace(/,\s*(?:OK|Oklahoma|TX|Texas)\s*$/i, '')
			.replace(/\s+County$/i, ' County')
			.trim();
		const api = await searchOkcrApi({
			counties: countiesTried,
			partyNames: ctx.partyNames,
			placeName: okcrPlace || ctx.placeName || ctx.city,
			isRegion: ctx.isRegion,
		});
		queries.push(...api.queries);
		errors.push(...api.errors.filter((e) => e !== 'okcr_api_key_missing'));
		if (api.errors.includes('okcr_api_key_missing')) {
			errors.push('okcr_api_key_missing');
		}
		for (const h of api.hits) {
			allHits.push(h);
			sources.add(h.source);
		}
	}

	const { written, skipped } = persistExternalHits(detail, allHits);

	return {
		ran: true,
		brandNew: true,
		reason: gate.reason,
		countiesTried,
		queries,
		hits: allHits.length,
		written,
		skipped,
		errors: errors.slice(0, 12),
		sources: [...sources],
	};
}
