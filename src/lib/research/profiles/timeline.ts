import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import { isCityLevelGeoKey } from '@/lib/research/profiles/edgeWeights';
import { parseOkcrFilingRaw } from '@/lib/research/profiles/landDeeds';
import {
	dateToEpochDays,
	normalizeIsoDate,
	normalizeText,
} from '@/lib/research/profiles/normalize';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import { tickerNeedsStrongContext } from '@/lib/research/profiles/appendMatchedMilestones';
import { getProfile, rowToTimeline } from '@/lib/research/profiles/store';
import type {
	GapFillLead,
	ProfileTimelineResult,
	TimelineEntry,
	TimelineGap,
} from '@/lib/research/profiles/types';

/**
 * Tokens that must never drive gap-fill FTS alone — they match unrelated
 * "World Cup games", "poker games", ICE "take down", etc.
 * Do not run aliases through stripLegalSuffixes (it turns "Take-Two" into
 * "take two" and then "take" matches every take-down headline).
 */
const GAP_FILL_STOP_TOKENS = new Set([
	'company',
	'corporation',
	'corp',
	'inc',
	'llc',
	'ltd',
	'group',
	'holdings',
	'partners',
	'capital',
	'services',
	'solutions',
	'systems',
	'technologies',
	'international',
	'global',
	'american',
	'national',
	'united',
	'the',
	'and',
	'of',
	'software',
	'games',
	'game',
	'gaming',
	'interactive',
	'entertainment',
	'studio',
	'studios',
	'music',
	'media',
	'digital',
	'online',
	'network',
	'networks',
	'label',
	'publishing',
	'division',
	'formerly',
	'former',
	'take',
	'make',
	'made',
	'based',
	'north',
	'south',
	'east',
	'west',
	'city',
	'street',
	'auto', // alone — "Grand Theft Auto" stays as a phrase
	'theft',
	'grand',
]);

type GapFillSearchTerms = { phrases: string[]; tokens: string[] };

/** Light cleanup that keeps hyphenated brands like Take-Two intact. */
function cleanGapFillAlias(raw: string): string {
	return String(raw || '')
		.replace(/\b(incorporated|inc|llc|ltd|corp|corporation|company|co|plc|lp|llp)\b\.?/gi, ' ')
		.replace(/[^\w\s-]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function collectGapFillSearchTerms(name: string, aliases: string[]): GapFillSearchTerms {
	const phrases: string[] = [];
	const tokens: string[] = [];
	const seen = new Set<string>();

	for (const raw of [name, ...aliases]) {
		const cleaned = cleanGapFillAlias(raw);
		if (cleaned.length < 3) continue;
		const parts = cleaned.split(/\s+/).filter(Boolean);
		const distinctive = parts.filter((p) => {
			const compact = p.toLowerCase().replace(/[^a-z0-9]/g, '');
			return compact.length >= 3 && !GAP_FILL_STOP_TOKENS.has(compact) && !GAP_FILL_STOP_TOKENS.has(p.toLowerCase());
		});
		if (!distinctive.length) continue;

		const phraseKey = cleaned.toLowerCase();
		if (parts.length >= 2 && !seen.has(`p:${phraseKey}`)) {
			seen.add(`p:${phraseKey}`);
			phrases.push(cleaned);
		}
		for (const d of distinctive) {
			// Keep hyphens (take-two); FTS gets a quoted token, post-filter matches the brand.
			const t = d.toLowerCase().replace(/[^a-z0-9-]/g, '');
			const compact = t.replace(/[^a-z0-9]/g, '');
			const isShortTicker = parts.length === 1 && /^[a-z0-9]{2,5}$/.test(compact);
			// Require 5+ chars unless it is a short ticker/alias like TTWO / BMG.
			if ((!isShortTicker && compact.length < 5) || seen.has(`t:${t}`)) continue;
			if (GAP_FILL_STOP_TOKENS.has(compact) || GAP_FILL_STOP_TOKENS.has(t)) continue;
			seen.add(`t:${t}`);
			tokens.push(t);
		}
	}
	return { phrases: phrases.slice(0, 6), tokens: tokens.slice(0, 8) };
}

/** FTS5 OR of distinctive phrases/tokens — never bare stopwords like "games". */
function buildGapFillFtsQuery(terms: GapFillSearchTerms): string {
	const parts: string[] = [];
	for (const p of terms.phrases) {
		const safe = p.replace(/"/g, '').trim();
		if (safe.length >= 3) parts.push(`"${safe}"`);
	}
	for (const t of terms.tokens) {
		if (t.length >= 4) parts.push(`"${t}"`);
	}
	// Prefer phrases (company + employee full names) over bare tokens.
	return [...new Set(parts)].slice(0, 24).join(' OR ');
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Require title/snippet/profileName to mention a distinctive subject token/phrase. */
function leadMentionsSubject(lead: GapFillLead, terms: GapFillSearchTerms): boolean {
	if (!terms.phrases.length && !terms.tokens.length) return false;
	const hay = `${lead.title || ''} ${lead.snippet || ''} ${lead.profileName || ''}`.toLowerCase();
	for (const p of terms.phrases) {
		const pl = p.toLowerCase();
		if (hay.includes(pl) || hay.includes(pl.replace(/-/g, ' '))) return true;
	}
	for (const t of terms.tokens) {
		// Hyphenated brands: match "take-two" / "take two" / "taketwo", never bare "take".
		const variants = t.includes('-')
			? [t, t.replace(/-/g, ' '), t.replace(/-/g, '')]
			: [t];
		for (const v of variants) {
			if (v.length < 3) continue;
			const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(v)}(?:[^a-z0-9]|$)`, 'i');
			if (re.test(hay)) return true;
		}
	}
	return false;
}

/**
 * People employed at a firm (or employers of a person) via employment links.
 * Used so gap-fill may accept leads that name those people / companies.
 */
function employmentConnectionNames(
	db: DatabaseSync,
	profileId: string,
	profileType: string,
): string[] {
	const wantPerson = profileType === 'firm' || profileType === 'nonprofit' || profileType === 'medical_hospital';
	const wantOrg = profileType === 'person';
	if (!wantPerson && !wantOrg) return [];

	const rows = db
		.prepare(
			`SELECT p.name AS name, p.profile_type AS ptype
       FROM profile_links pl
       JOIN profiles p ON p.id = CASE
         WHEN pl.from_profile_id = ? THEN pl.to_profile_id
         ELSE pl.from_profile_id
       END
       WHERE (pl.from_profile_id = ? OR pl.to_profile_id = ?)
         AND pl.relation_type IN ('employed_by', 'affiliated_with')
       LIMIT 120`,
		)
		.all(profileId, profileId, profileId) as Array<{ name: string; ptype: string }>;

	const out: string[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const name = String(r.name || '').trim();
		const ptype = String(r.ptype || '');
		if (name.length < 5) continue;
		if (wantPerson && ptype !== 'person') continue;
		if (wantOrg && ptype === 'person') continue;
		const key = name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(name);
	}
	return out;
}

/** Add full person/org names as phrases only (avoid tokenizing common surnames). */
function addEmploymentConnectionPhrases(terms: GapFillSearchTerms, names: string[]): void {
	const seen = new Set(terms.phrases.map((p) => p.toLowerCase()));
	for (const name of names.slice(0, 40)) {
		const cleaned = cleanGapFillAlias(name);
		if (cleaned.length < 5) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		terms.phrases.push(cleaned);
	}
	terms.phrases = terms.phrases.slice(0, 30);
}

export type GetProfileTimelineOptions = {
	from?: string;
	to?: string;
	angle?: string;
	corpus?: string;
	includeLinkedEvents?: boolean;
	detectGaps?: boolean;
	minGapDays?: number;
	fillFromKnowledge?: boolean;
	limit?: number;
};

export type LinkedHistoricEventHit = { id: string; slug: string; name: string };

export function normTimelineTitle(s: string): string {
	return String(s || '')
		.toLowerCase()
		.replace(/^\[[^\]]+\]\s*/, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function prefixRangeEnd(prefix: string): string {
	for (let i = prefix.length - 1; i >= 0; i--) {
		const code = prefix.charCodeAt(i);
		if (code < 0xffff) {
			return prefix.slice(0, i) + String.fromCharCode(code + 1);
		}
	}
	return '\uffff';
}

function normalizeSourceUrl(raw?: string | null): string | null {
	const s = String(raw || '')
		.trim()
		.replace(/\/+$/, '');
	if (!s) return null;
	try {
		const u = new URL(s);
		u.hash = '';
		return u.toString().replace(/\/+$/, '');
	} catch {
		return s;
	}
}

/** Exact, prefix, long shared prefix, or shared EO / Operation label. */
export function historicEventTitlesMatch(a: string, b: string): boolean {
	const na = normTimelineTitle(a);
	const nb = normTimelineTitle(b);
	if (!na || !nb || na.length < 8 || nb.length < 8) return false;
	if (na === nb) return true;
	if (na.startsWith(nb) || nb.startsWith(na)) return true;
	let i = 0;
	const lim = Math.min(na.length, nb.length);
	while (i < lim && na[i] === nb[i]) i += 1;
	if (i >= 36) return true;
	const eoA = na.match(/\beo\s*(\d{4,5})\b/);
	const eoB = nb.match(/\beo\s*(\d{4,5})\b/);
	if (eoA && eoB && eoA[1] === eoB[1]) return true;
	const opA = na.match(/\boperation\s+([a-z0-9][a-z0-9 -]{2,40})/);
	const opB = nb.match(/\boperation\s+([a-z0-9][a-z0-9 -]{2,40})/);
	if (opA && opB && opA[1].trim() === opB[1].trim()) return true;
	return false;
}

function lookupHistoricEventByTitle(
	db: DatabaseSync,
	title: string,
	excludeProfileId?: string | null,
): LinkedHistoricEventHit | null {
	const stripped = String(title || '')
		.replace(/^\[[^\]]+\]\s*/, '')
		.trim();
	if (stripped.length < 8) return null;
	const like = `${stripped.slice(0, 72)}%`;
	const eo = stripped.match(/\bEO\s*(\d{4,5})\b/i);
	const op = stripped.match(/\bOperation\s+([A-Za-z0-9][A-Za-z0-9 -]{2,40})/i);
	if (!/[%_]/.test(stripped)) {
		const exact = stripped.slice(0, 160);
		const norm = normTimelineTitle(stripped).slice(0, 160);
		const prefix = asciiLower(stripped.slice(0, 72));
		const contains = asciiLower(stripped.slice(0, 48));
		const eoNeedle = eo ? asciiLower(`EO ${eo[1]}`) : null;
		const opNeedle = op ? asciiLower(`Operation ${op[1].trim().slice(0, 40)}`) : null;
		let candidates = 0;
		for (const h of historicEventIndex(db).hits) {
			if (excludeProfileId && h.id === excludeProfileId) continue;
			const matches =
				h.name === exact ||
				h.normalizedName === norm ||
				h.nameLower.startsWith(prefix) ||
				h.nameLower.includes(contains) ||
				(eoNeedle !== null && h.nameLower.includes(eoNeedle)) ||
				(opNeedle !== null && h.nameLower.includes(opNeedle));
			if (!matches) continue;
			if (historicEventTitlesMatch(stripped, h.name) || historicEventTitlesMatch(title, h.name)) {
				return { id: h.id, slug: h.slug, name: h.name };
			}
			if (++candidates >= 12) return null;
		}
		return null;
	}
	const rows = db
		.prepare(
			`SELECT id, slug, name FROM profiles
       WHERE profile_type = 'historic_event'
         AND status IN ('active', 'pinned')
         AND (? IS NULL OR id != ?)
         AND (
           name = ? OR normalized_name = ? OR name LIKE ? OR name LIKE ?
           OR (? IS NOT NULL AND name LIKE ?)
           OR (? IS NOT NULL AND name LIKE ?)
         )
       LIMIT 12`,
		)
		.all(
			excludeProfileId || null,
			excludeProfileId || null,
			stripped.slice(0, 160),
			normTimelineTitle(stripped).slice(0, 160),
			like,
			`%${stripped.slice(0, 48)}%`,
			eo ? 1 : null,
			eo ? `%EO ${eo[1]}%` : null,
			op ? 1 : null,
			op ? `%Operation ${op[1].trim().slice(0, 40)}%` : null,
		) as Array<Record<string, unknown>>;
	for (const r of rows) {
		const hit: LinkedHistoricEventHit = {
			id: String(r.id),
			slug: String(r.slug),
			name: String(r.name),
		};
		if (excludeProfileId && hit.id === excludeProfileId) continue;
		if (historicEventTitlesMatch(stripped, hit.name) || historicEventTitlesMatch(title, hit.name)) {
			return hit;
		}
	}
	return null;
}

type HistoricEventIndexHit = LinkedHistoricEventHit & { nameLower: string; normalizedName: string };

type HistoricEventIndex = {
	sig: string;
	checkedAt: number;
	/** Lowercased metadata_json of every active historic_event, NUL-joined in rowid order. */
	text: string;
	starts: number[];
	hits: HistoricEventIndexHit[];
	metaNeedleMemo: Map<string, number>;
};

const gHistoricIndex = globalThis as typeof globalThis & {
	__historicEventIndex?: HistoricEventIndex;
};

/** SQLite LIKE folds ASCII case only. */
function asciiLower(s: string): string {
	return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

const HISTORIC_INDEX_RECHECK_MS = 1000;

/**
 * Timeline decoration matches every entry against all active historic_events by title and by
 * source URL in metadata (~2ms + ~6ms of LIKE scans per entry; ICE: ~500 entries -> 8s). One cached
 * rowid-ordered copy of names + metadata answers both in JS with the same first-match order.
 */
function historicEventIndex(db: DatabaseSync): HistoricEventIndex {
	const cached = gHistoricIndex.__historicEventIndex;
	if (cached && Date.now() - cached.checkedAt < HISTORIC_INDEX_RECHECK_MS) return cached;
	const sigRow = db
		.prepare(
			`SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM profiles
       WHERE profile_type = 'historic_event' AND status IN ('active', 'pinned')`,
		)
		.get() as { n?: number; u?: string | null } | undefined;
	const sig = `${Number(sigRow?.n || 0)}|${String(sigRow?.u || '')}`;
	if (cached && cached.sig === sig) {
		cached.checkedAt = Date.now();
		return cached;
	}
	const rows = db
		.prepare(
			`SELECT id, slug, name, normalized_name, metadata_json FROM profiles
       WHERE profile_type = 'historic_event' AND status IN ('active', 'pinned')
       ORDER BY rowid`,
		)
		.all() as Array<{
		id: string;
		slug: string;
		name: string;
		normalized_name: string | null;
		metadata_json: string | null;
	}>;
	const parts: string[] = [];
	const starts: number[] = [];
	const hits: HistoricEventIndexHit[] = [];
	let pos = 0;
	for (const r of rows) {
		const meta = asciiLower(String(r.metadata_json || ''));
		starts.push(pos);
		parts.push(meta);
		const name = String(r.name);
		hits.push({
			id: String(r.id),
			slug: String(r.slug),
			name,
			nameLower: asciiLower(name),
			normalizedName: String(r.normalized_name || ''),
		});
		pos += meta.length + 1;
	}
	const next: HistoricEventIndex = {
		sig,
		checkedAt: Date.now(),
		text: parts.join('\u0000'),
		starts,
		hits,
		metaNeedleMemo: new Map(),
	};
	gHistoricIndex.__historicEventIndex = next;
	return next;
}

function historicEventByMetadataSubstring(
	db: DatabaseSync,
	needleRaw: string,
	excludeProfileId?: string | null,
): LinkedHistoricEventHit | null {
	const needle = asciiLower(needleRaw);
	if (!needle) return null;
	const hay = historicEventIndex(db);
	const memoKey = `${excludeProfileId || ''}|${needle}`;
	const memo = hay.metaNeedleMemo.get(memoKey);
	if (memo !== undefined) return memo < 0 ? null : hay.hits[memo]!;
	const found = metaHaystackFirstRow(hay, needle, excludeProfileId);
	if (hay.metaNeedleMemo.size > 50_000) hay.metaNeedleMemo.clear();
	hay.metaNeedleMemo.set(memoKey, found);
	return found < 0 ? null : hay.hits[found]!;
}

function metaHaystackFirstRow(hay: HistoricEventIndex, needle: string, excludeProfileId?: string | null): number {
	let from = 0;
	for (;;) {
		const at = hay.text.indexOf(needle, from);
		if (at < 0) return -1;
		let lo = 0;
		let hi = hay.starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (hay.starts[mid]! <= at) lo = mid;
			else hi = mid - 1;
		}
		if (!excludeProfileId || hay.hits[lo]!.id !== excludeProfileId) return lo;
		from = (hay.starts[lo + 1] ?? hay.text.length) as number;
	}
}

function lookupHistoricEventByUrl(
	db: DatabaseSync,
	rawUrl: string,
	excludeProfileId?: string | null,
): LinkedHistoricEventHit | null {
	const url = normalizeSourceUrl(rawUrl);
	if (!url) return null;
	// IN (url, url/) stays on idx_ident_scheme_val_profile; rtrim(i.value, '/') scanned every url identifier (~12ms/call).
	const viaId = db
		.prepare(
			`SELECT p.id, p.slug, p.name
       FROM profile_identifiers i
       JOIN profiles p ON p.id = i.profile_id
       WHERE p.profile_type = 'historic_event'
         AND p.status IN ('active', 'pinned')
         AND (? IS NULL OR p.id != ?)
         AND i.scheme = 'url'
         AND i.value IN (?, ?)
       LIMIT 1`,
		)
		.get(excludeProfileId || null, excludeProfileId || null, url, `${url}/`) as
		| Record<string, unknown>
		| undefined;
	if (viaId?.id) {
		return { id: String(viaId.id), slug: String(viaId.slug), name: String(viaId.name) };
	}
	return historicEventByMetadataSubstring(db, url.replace(/^https?:\/\//, ''), excludeProfileId);
}

type SourceProfileCorroborationCtx = {
	id: string;
	name: string;
	profileType: string;
	nameCores: string[];
	counties: Set<string>;
	cities: Set<string>;
	states: Set<string>;
	river: string | null;
	linkedPeerIds: Set<string>;
	confirmedAlignedIds: Set<string>;
};

const US_STATE_ABBREV_MAP: Record<string, string> = {
	alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca',
	colorado: 'co', connecticut: 'ct', delaware: 'de', 'district of columbia': 'dc',
	florida: 'fl', georgia: 'ga', hawaii: 'hi', idaho: 'id', illinois: 'il',
	indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la',
	maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi', minnesota: 'mn',
	mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv',
	'new hampshire': 'nh', 'new jersey': 'nj', 'new mexico': 'nm', 'new york': 'ny',
	'north carolina': 'nc', 'north dakota': 'nd', ohio: 'oh', oklahoma: 'ok',
	oregon: 'or', pennsylvania: 'pa', 'rhode island': 'ri', 'south carolina': 'sc',
	'south dakota': 'sd', tennessee: 'tn', texas: 'tx', utah: 'ut', vermont: 'vt',
	virginia: 'va', washington: 'wa', 'west virginia': 'wv', wisconsin: 'wi', wyoming: 'wy',
};

function normStateCode(raw: unknown): string {
	const s = String(raw || '').trim().toLowerCase();
	if (!s) return '';
	if (s.length === 2) return s;
	return US_STATE_ABBREV_MAP[s] || s;
}

function normCountyStem(raw: unknown): string {
	return String(raw || '')
		.toLowerCase()
		.replace(/\b(?:county|parish|borough)\b/g, '')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function buildSourceCorroborationCtx(
	db: DatabaseSync,
	sourceProfileId: string | null | undefined,
): SourceProfileCorroborationCtx | null {
	if (!sourceProfileId) return null;
	const row = db
		.prepare('SELECT id, name, profile_type, metadata_json FROM profiles WHERE id = ? LIMIT 1')
		.get(sourceProfileId) as Record<string, unknown> | undefined;
	if (!row?.id) return null;

	const id = String(row.id);
	const name = String(row.name || '').trim();
	const profileType = String(row.profile_type || '').trim();
	let meta: Record<string, unknown> = {};
	try {
		if (row.metadata_json) meta = JSON.parse(String(row.metadata_json)) as Record<string, unknown>;
	} catch {
		meta = {};
	}

	const counties = new Set<string>();
	const cities = new Set<string>();
	const states = new Set<string>();
	const pushLoc = (city: unknown, county: unknown, state: unknown) => {
		const st = normStateCode(state);
		const co = normCountyStem(county);
		const ci = normTimelineTitle(String(city || ''));
		if (st) states.add(st);
		if (co) counties.add(st ? `${co}|${st}` : co);
		if (ci && st) cities.add(`${ci}|${st}`);
	};
	pushLoc(meta.city, meta.county, meta.stateAbbrev || meta.state);

	const locRows = db
		.prepare('SELECT city, county, state FROM profile_locations WHERE profile_id = ? LIMIT 12')
		.all(id) as Array<Record<string, unknown>>;
	for (const l of locRows) pushLoc(l.city, l.county, l.state);

	const linkedPeerIds = new Set<string>();
	const linkRows = db
		.prepare('SELECT from_profile_id, to_profile_id FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ? LIMIT 200')
		.all(id, id) as Array<Record<string, unknown>>;
	for (const lr of linkRows) {
		const f = String(lr.from_profile_id || '');
		const t = String(lr.to_profile_id || '');
		if (f && f !== id) linkedPeerIds.add(f);
		if (t && t !== id) linkedPeerIds.add(t);
	}

	const confirmedAlignedIds = new Set<string>();
	try {
		const alignRows = db
			.prepare(
				`SELECT left_profile_id, right_profile_id FROM alignment_candidates
         WHERE status = 'confirmed' AND (left_profile_id = ? OR right_profile_id = ?) LIMIT 60`,
			)
			.all(id, id) as Array<Record<string, unknown>>;
		for (const ar of alignRows) {
			const l = String(ar.left_profile_id || '');
			const r = String(ar.right_profile_id || '');
			if (l && l !== id) confirmedAlignedIds.add(l);
			if (r && r !== id) confirmedAlignedIds.add(r);
		}
	} catch {
		/* non-fatal */
	}

	const nameCores: string[] = [];
	const pushCore = (s: string) => {
		const n = normTimelineTitle(s);
		if (n.length >= 5 && !nameCores.includes(n)) nameCores.push(n);
	};
	const strippedName = name.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
	pushCore(strippedName);
	const siteStem = strippedName
		.replace(/\b(?:dam|lock and dam|reservoir|lake|pond|levee|no\.?\s*\d+|#\d+)\b/gi, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (siteStem.length >= 5) pushCore(siteStem);
	const riverRaw = String(meta.river || '').replace(/^tr-/i, '').trim();
	const river = riverRaw.length >= 5 && !/^n\/a$/i.test(riverRaw) ? normTimelineTitle(riverRaw) : null;

	return {
		id,
		name,
		profileType,
		nameCores,
		counties,
		cities,
		states,
		river,
		linkedPeerIds,
		confirmedAlignedIds,
	};
}

/**
 * Strict person-entity validation: NEVER auto-link a `person` profile on a bare name/alias
 * match alone. Requires concrete corroboration via an existing link/confirmed alignment,
 * public-record county deed or county+state / city+state overlap, shared linked organization,
 * or non-FINRA biographical text explicitly referencing the source profile/site context.
 */
function isCorroboratedPersonMatch(
	db: DatabaseSync,
	personId: string,
	sourceCtx: SourceProfileCorroborationCtx | null,
): boolean {
	if (!sourceCtx) return false;
	if (sourceCtx.linkedPeerIds.has(personId) || sourceCtx.confirmedAlignedIds.has(personId)) {
		return true;
	}

	// Strict multi-signal contextual corroboration for unlinked `person` profiles:
	// Count distinct independent signals (location, deed/public-record, shared org, direct bio/site mention).
	// Require >= 2 distinct signals OR a direct public-record deed mentioning the specific site/river/entity!
	let signalCount = 0;
	let hasDirectDeedSiteMatch = false;
	let hasGeoMatch = false;

	if (sourceCtx.counties.size > 0 || sourceCtx.cities.size > 0) {
		const pLocs = db
			.prepare('SELECT city, county, state, raw FROM profile_locations WHERE profile_id = ? LIMIT 15')
			.all(personId) as Array<Record<string, unknown>>;
		for (const pl of pLocs) {
			const st = normStateCode(pl.state);
			const co = normCountyStem(pl.county);
			const ci = normTimelineTitle(String(pl.city || ''));
			if (co && ((st && sourceCtx.counties.has(`${co}|${st}`)) || sourceCtx.counties.has(co))) {
				hasGeoMatch = true;
				break;
			}
			if (ci && st && sourceCtx.cities.has(`${ci}|${st}`)) {
				hasGeoMatch = true;
				break;
			}
			const rawNorm = normTimelineTitle(String(pl.raw || ''));
			if (rawNorm && st && sourceCtx.states.has(st)) {
				for (const cKey of sourceCtx.counties) {
					const cStem = cKey.split('|')[0] || '';
					if (cStem.length >= 4 && rawNorm.includes(cStem)) {
						hasGeoMatch = true;
						break;
					}
				}
			}
			if (hasGeoMatch) break;
		}
	}
	if (hasGeoMatch) signalCount += 1;

	let hasDeedGeoMatch = false;
	const deedRows = db
		.prepare(
			`SELECT title, summary, geo_label FROM timeline_entries
       WHERE profile_id = ?
         AND (angle = 'land_records' OR source_corpus LIKE '%deed%' OR source_corpus LIKE '%okcr%')
       LIMIT 25`,
		)
		.all(personId) as Array<Record<string, unknown>>;
	for (const dr of deedRows) {
		const hay = normTimelineTitle(`${dr.title || ''} ${dr.summary || ''} ${dr.geo_label || ''}`);
		if (!hay) continue;
		for (const core of sourceCtx.nameCores) {
			if (core.length >= 6 && hay.includes(core)) {
				hasDirectDeedSiteMatch = true;
				break;
			}
		}
		if (sourceCtx.river && hay.includes(sourceCtx.river)) {
			hasDirectDeedSiteMatch = true;
		}
		if (hasDirectDeedSiteMatch) break;
		for (const cKey of sourceCtx.counties) {
			const [cStem, st] = cKey.split('|');
			if (cStem && cStem.length >= 4 && hay.includes(cStem)) {
				if (
					!st ||
					sourceCtx.states.size === 0 ||
					hay.includes(st) ||
					!/\b(?:al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy)\b/.test(
						hay,
					)
				) {
					hasDeedGeoMatch = true;
				}
			}
		}
	}
	if (hasDirectDeedSiteMatch) return true;
	if (hasDeedGeoMatch) signalCount += 1;

	let hasSharedOrg = false;
	if (sourceCtx.linkedPeerIds.size > 0 && sourceCtx.linkedPeerIds.size <= 60) {
		const pLinks = db
			.prepare('SELECT from_profile_id, to_profile_id FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ? LIMIT 80')
			.all(personId, personId) as Array<Record<string, unknown>>;
		for (const pl of pLinks) {
			const other = String(pl.from_profile_id) === personId ? String(pl.to_profile_id) : String(pl.from_profile_id);
			if (other && sourceCtx.linkedPeerIds.has(other)) {
				hasSharedOrg = true;
				break;
			}
		}
	}
	if (hasSharedOrg) signalCount += 1;

	const pRow = db
		.prepare('SELECT summary FROM profiles WHERE id = ? LIMIT 1')
		.get(personId) as { summary?: string } | undefined;
	const summaryRaw = String(pRow?.summary || '').trim();
	// Never auto-link a FINRA-only broker stub on contextual text alone
	if (summaryRaw && !/^FINRA\/SEC registered individual\b/i.test(summaryRaw)) {
		const summaryNorm = normTimelineTitle(summaryRaw.slice(0, 4000));
		let bioMentionsSite = false;
		for (const core of sourceCtx.nameCores) {
			if (core.length >= 6 && summaryNorm.includes(core)) {
				bioMentionsSite = true;
				break;
			}
		}
		if (!bioMentionsSite && sourceCtx.river && sourceCtx.river.length >= 6 && summaryNorm.includes(sourceCtx.river)) {
			bioMentionsSite = true;
		}
		if (bioMentionsSite) signalCount += 1;
	}

	return signalCount >= 2;
}

function lookupAnyProfileByTitle(
	db: DatabaseSync,
	rawTitle: string,
	excludeProfileId?: string | null,
	sourceCtx?: SourceProfileCorroborationCtx | null,
): LinkedHistoricEventHit | null {
	const cleaned = String(rawTitle || '')
		.replace(/^\[[^\]]+\]\s*/, '')
		.replace(/\*\*/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (cleaned.length < 3) return null;

	// Build progressively looser candidate strings: full, without trailing parenthetical, without leading "The " / trailing "event"/"profile"
	const variants: string[] = [];
	const pushVar = (s: string) => {
		const t = s.trim();
		if (t.length >= 2 && !variants.includes(t)) variants.push(t);
	};
	pushVar(cleaned);
	const noParen = cleaned.replace(/\s*\([^)]*\)\s*$/, '').trim();
	pushVar(noParen);
	pushVar(noParen.replace(/\s+(?:event|profile)$/i, '').trim());
	if (/^the\s+/i.test(noParen)) {
		pushVar(noParen.replace(/^the\s+/i, '').trim());
	} else if (noParen.split(/\s+/).length >= 2) {
		pushVar(`The ${noParen}`);
	}

	const resolvedSourceCtx = sourceCtx !== undefined ? sourceCtx : buildSourceCorroborationCtx(db, excludeProfileId);

	const acceptRow = (row: Record<string, unknown>): LinkedHistoricEventHit | null => {
		if (!row?.id) return null;
		const pid = String(row.id);
		const pType = String(row.profile_type || '');
		if (pType === 'person' && !isCorroboratedPersonMatch(db, pid, resolvedSourceCtx)) {
			return null;
		}
		return { id: pid, slug: String(row.slug), name: String(row.name) };
	};

	for (const candidate of variants) {
		const norm = normTimelineTitle(candidate);
		const wordCount = norm.split(/\s+/).filter(Boolean).length;
		const isSingleWord = wordCount === 1;
		const isUpperAcronym = /^[A-Z][A-Z0-9&-]{1,11}$/.test(candidate);
		if (isSingleWord && (isUpperAcronym || candidate.length < 8)) continue;
		if (norm.length < 3 && !isUpperAcronym) continue;

		// 1. Exact name / normalized_name / alias match (check up to 12 rows so corroborated person or non-person wins)
		const exactRows = db
			.prepare(
				`SELECT id, slug, name, profile_type FROM (
           SELECT id, slug, name, profile_type, status FROM profiles INDEXED BY idx_profiles_lower_name
           WHERE status IN ('active', 'pinned')
             AND (? IS NULL OR id != ?)
             AND lower(name) = lower(?)
           UNION
           SELECT id, slug, name, profile_type, status FROM profiles INDEXED BY idx_profiles_norm_name
           WHERE status IN ('active', 'pinned')
             AND (? IS NULL OR id != ?)
             AND normalized_name = ?
         )
         ORDER BY
           CASE WHEN status = 'pinned' THEN 0 ELSE 1 END ASC,
           CASE profile_type
             WHEN 'region' THEN 0
             WHEN 'structure' THEN 0
             WHEN 'historic_event' THEN 1
             WHEN 'person' THEN 3
             ELSE 2
           END ASC
         LIMIT 12`,
			)
			.all(
				excludeProfileId || null,
				excludeProfileId || null,
				candidate,
				excludeProfileId || null,
				excludeProfileId || null,
				norm,
			) as Array<Record<string, unknown>>;
		for (const r of exactRows) {
			if (isSingleWord && String(r.name || '') !== candidate) continue;
			const hit = acceptRow(r);
			if (hit) return hit;
		}

		if (isSingleWord) continue;

		const aliasRows = db
			.prepare(
				`SELECT p.id, p.slug, p.name, p.profile_type
         FROM profile_aliases pa
         JOIN profiles p ON p.id = pa.profile_id
         WHERE p.status IN ('active', 'pinned')
           AND (? IS NULL OR p.id != ?)
           AND pa.normalized_alias = ?
         ORDER BY
           CASE WHEN p.status = 'pinned' THEN 0 ELSE 1 END ASC,
           CASE p.profile_type
             WHEN 'region' THEN 0
             WHEN 'structure' THEN 0
             WHEN 'historic_event' THEN 1
             WHEN 'person' THEN 3
             ELSE 2
           END ASC
         LIMIT 12`,
			)
			.all(excludeProfileId || null, excludeProfileId || null, norm) as Array<Record<string, unknown>>;
		for (const r of aliasRows) {
			const hit = acceptRow(r);
			if (hit) return hit;
		}

		// 1b. Acronym parenthetical match: "HUD" → "U.S. Department of Housing and Urban Development (HUD)"
		// Strictly non-person, non-region entities AND case-sensitive exact "(ACRONYM)" match
		// so dams like "Kadoka (Nid)" or state-tagged regions never hijack technical acronyms.
		if (isUpperAcronym && candidate.length >= 3) {
			const exactParenToken = `(${candidate})`;
			const acronymTerms = candidate.match(/[A-Z0-9]+/g) || [];
			const acronymFtsQuery = acronymTerms.map((term) => `name:"${term}"`).join(' AND ');
			const acronymAliasFtsQuery = acronymTerms.map((term) => `alias:"${term}"`).join(' AND ');
			const acroRows = db
				.prepare(
					`SELECT p.id, p.slug, p.name, p.profile_type FROM profiles_fts
           JOIN profiles p ON p.rowid = profiles_fts.rowid
           WHERE profiles_fts MATCH ?
             AND p.status IN ('active', 'pinned')
             AND (? IS NULL OR p.id != ?)
             AND p.profile_type NOT IN ('person', 'region', 'structure')
             AND instr(p.name, ?) > 0
           ORDER BY
             CASE WHEN p.status = 'pinned' THEN 0 ELSE 1 END ASC,
             length(p.name) ASC
           LIMIT 10`,
				)
				.all(
					acronymFtsQuery,
					excludeProfileId || null,
					excludeProfileId || null,
					exactParenToken,
				) as Array<Record<string, unknown>>;
			for (const r of acroRows) {
				if (!String(r.name || '').includes(exactParenToken)) continue;
				const hit = acceptRow(r);
				if (hit) return hit;
			}
			const acroAliasRows = db
				.prepare(
					`SELECT p.id, p.slug, p.name, p.profile_type, pa.alias
           FROM profile_aliases_fts
           JOIN profile_aliases pa ON pa.rowid = profile_aliases_fts.rowid
           JOIN profiles p ON p.id = pa.profile_id
           WHERE profile_aliases_fts MATCH ?
             AND p.status IN ('active', 'pinned')
             AND (? IS NULL OR p.id != ?)
             AND p.profile_type NOT IN ('person', 'region', 'structure')
             AND instr(pa.alias, ?) > 0
           ORDER BY
             CASE WHEN p.status = 'pinned' THEN 0 ELSE 1 END ASC,
             length(p.name) ASC
           LIMIT 10`,
				)
				.all(
           acronymAliasFtsQuery,
           excludeProfileId || null,
           excludeProfileId || null,
           exactParenToken,
				) as Array<Record<string, unknown>>;
			for (const r of acroAliasRows) {
				if (!String(r.alias || '').includes(exactParenToken)) continue;
				const hit = acceptRow(r);
				if (hit) return hit;
			}
		}

		// 2. Strong prefix match ONLY for non-person entities when DB title extends query
		if (norm.length >= 8 && !/\b(?:opinion|ruling|decision|order|judgment|by|versus|vs|against)\b/i.test(candidate)) {
			const namePrefix = candidate.slice(0, 64);
			const prefixRows = db
				.prepare(
					`SELECT id, slug, name, normalized_name, profile_type FROM (
             SELECT id, slug, name, normalized_name, profile_type, status FROM profiles INDEXED BY idx_profiles_norm_name
             WHERE status IN ('active', 'pinned')
               AND (? IS NULL OR id != ?)
               AND profile_type != 'person'
               AND normalized_name >= ? AND normalized_name < ?
             UNION
             SELECT id, slug, name, normalized_name, profile_type, status FROM profiles INDEXED BY idx_profiles_lower_name
             WHERE status IN ('active', 'pinned')
               AND (? IS NULL OR id != ?)
               AND profile_type != 'person'
               AND lower(name) >= lower(?) AND lower(name) < (lower(?) || char(65535))
           )
           ORDER BY
             CASE WHEN status = 'pinned' THEN 0 ELSE 1 END ASC,
             CASE profile_type
               WHEN 'region' THEN 0
               WHEN 'structure' THEN 0
               WHEN 'historic_event' THEN 1
               ELSE 2
             END ASC,
             length(name) ASC
           LIMIT 10`,
				)
				.all(
					excludeProfileId || null,
					excludeProfileId || null,
					norm,
					prefixRangeEnd(norm),
					excludeProfileId || null,
					excludeProfileId || null,
					namePrefix,
					namePrefix,
				) as Array<Record<string, unknown>>;

			for (const r of prefixRows) {
				const dbNorm = normTimelineTitle(String(r.name || ''));
				if (!dbNorm || dbNorm.length < 6) continue;
				if (dbNorm === norm) {
					const hit = acceptRow(r);
					if (hit) return hit;
					continue;
				}
				if (dbNorm.startsWith(norm) && dbNorm.length - norm.length <= 28) {
					// Never prefix-match a bare geographic/short name (e.g. "Kentucky", "Perry County")
					// onto a different specific facility/dam/center region profile.
					if (String(r.profile_type || '') === 'region' || String(r.profile_type || '') === 'structure') {
						continue;
					}
					const hit = acceptRow(r);
					if (hit) return hit;
				}
			}
		}
	}
	return null;
}

/**
 * Resolve free-text profile names (from ## Related profiles / ## Linked regions / ## See also)
 * across ALL profile types with strict context corroboration for `person` entities.
 * Never returns the excluded profile.
 */
export function resolveAnyProfileLinks(
	titles: string[],
	opts: { excludeProfileId?: string | null } = {},
): Array<{ query: string; hit: LinkedHistoricEventHit | null }> {
	const db = getProfilesDb();
	const exclude = opts.excludeProfileId || null;
	const sourceCtx = buildSourceCorroborationCtx(db, exclude);
	const out: Array<{ query: string; hit: LinkedHistoricEventHit | null }> = [];
	const seen = new Set<string>();
	for (const raw of titles) {
		const q = String(raw || '').trim();
		if (!q || seen.has(q)) continue;
		seen.add(q);
		out.push({ query: q, hit: lookupAnyProfileByTitle(db, q, exclude, sourceCtx) });
	}
	return out;
}

/**
 * Resolve historic_event profiles for free-text titles / source URLs (Overview rail + tools).
 * Never returns the excluded profile.
 */
export function resolveHistoricEventLinks(
	titles: string[],
	opts: { excludeProfileId?: string | null; urls?: string[] } = {},
): Array<{ query: string; hit: LinkedHistoricEventHit | null }> {
	const db = getProfilesDb();
	const exclude = opts.excludeProfileId || null;
	const out: Array<{ query: string; hit: LinkedHistoricEventHit | null }> = [];
	const seen = new Set<string>();
	for (const raw of titles) {
		const q = String(raw || '').trim();
		if (!q || seen.has(q)) continue;
		seen.add(q);
		out.push({ query: q, hit: lookupHistoricEventByTitle(db, q, exclude) });
	}
	for (const raw of opts.urls || []) {
		const q = String(raw || '').trim();
		if (!q || seen.has(`url:${q}`)) continue;
		seen.add(`url:${q}`);
		out.push({ query: q, hit: lookupHistoricEventByUrl(db, q, exclude) });
	}
	return out;
}

/**
 * Attach linkedProfile* for in-app title navigation when an entry maps to another
 * historic_event (origin owner, exact/near title, or source URL). Never links to self.
 */
function attachLinkedEventProfiles(
	db: DatabaseSync,
	entries: TimelineEntry[],
	currentProfileId: string,
): void {
	if (!entries.length) return;

	for (const entry of entries) {
		let hit: LinkedHistoricEventHit | null = null;
		if (
			entry.originProfileId &&
			entry.originProfileId !== currentProfileId &&
			entry.originProfileSlug
		) {
			hit = {
				id: entry.originProfileId,
				slug: entry.originProfileSlug,
				name: entry.originProfileName || entry.title,
			};
		}
		if (!hit) {
			const metaId =
				entry.metadata && typeof entry.metadata.linkedProfileId === 'string'
					? entry.metadata.linkedProfileId
					: null;
			if (metaId && metaId !== currentProfileId) {
				const row = db
					.prepare(
						`SELECT id, slug, name FROM profiles WHERE id = ? AND profile_type = 'historic_event' LIMIT 1`,
					)
					.get(metaId) as Record<string, unknown> | undefined;
				if (row?.id) {
					hit = { id: String(row.id), slug: String(row.slug), name: String(row.name) };
				}
			}
		}
		if (!hit && entry.sourceUrl) {
			hit = lookupHistoricEventByUrl(db, entry.sourceUrl, currentProfileId);
		}
		if (!hit) {
			hit = lookupHistoricEventByTitle(db, entry.title, currentProfileId);
		}
		if (!hit || hit.id === currentProfileId) continue;
		entry.linkedProfileId = hit.id;
		entry.linkedProfileSlug = hit.slug;
		entry.linkedProfileName = hit.name;
	}
}

function openKnowledgeReadOnly(): DatabaseSync | null {
	const p = getKnowledgeSqlitePath();
	if (!fs.existsSync(p)) return null;
	try {
		return new DatabaseSync(p, { readOnly: true });
	} catch {
		return null;
	}
}

function searchKnowledgeForGap(
	kdb: DatabaseSync,
	terms: GapFillSearchTerms,
	fromDate: string,
	toDate: string,
	maxHits = 4,
): GapFillLead[] {
	const fts = buildGapFillFtsQuery(terms);
	if (!fts) return [];

	const fromYear = fromDate.slice(0, 4);
	const toYear = toDate.slice(0, 4);

	try {
		const rows = kdb
			.prepare(
				`SELECT d.id, d.title, d.url, p.name AS project_name, substr(c.text, 1, 320) AS snippet
         FROM chunks_fts
         JOIN chunks c ON c.rowid = chunks_fts.rowid
         JOIN documents d ON d.id = c.document_id
         JOIN projects p ON p.id = d.project_id
         WHERE chunks_fts MATCH ?
         LIMIT 24`,
			)
			.all(fts) as Array<Record<string, unknown>>;

		const leads: GapFillLead[] = [];
		const seenDoc = new Set<string>();
		const minDay = dateToEpochDays(fromDate);
		const maxDay = dateToEpochDays(toDate);

		for (const r of rows) {
			const docId = String(r.id || '');
			if (!docId || seenDoc.has(docId)) continue;
			const text = `${String(r.title || '')} ${String(r.snippet || '')}`;
			// Look for an explicit date in the title/snippet that falls inside the gap window
			const dateMatches = text.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\b/g) || [];
			let matchedDate: string | null = null;
			for (const dm of dateMatches) {
				const norm = normalizeIsoDate(dm).date;
				const ed = dateToEpochDays(norm);
				if (norm && ed != null && minDay != null && maxDay != null && ed >= minDay && ed <= maxDay) {
					matchedDate = norm;
					break;
				}
			}
			// Fallback: if no day-level date, accept matching year in title/snippet if gap spans months
			if (!matchedDate && (text.includes(fromYear) || text.includes(toYear))) {
				const ym = text.match(/\b(20\d{2}-\d{2})\b/);
				if (ym) {
					const ed = dateToEpochDays(ym[1]);
					if (ed != null && minDay != null && maxDay != null && ed >= minDay && ed <= maxDay) {
						matchedDate = ym[1];
					}
				}
			}
			if (!matchedDate) continue;

			const lead: GapFillLead = {
				source: 'knowledge_sqlite',
				corpus: `knowledge:${String(r.project_name || 'Default')}`,
				date: matchedDate,
				title: String(r.title || 'Knowledge document'),
				angle: /county|deeds/i.test(String(r.project_name || '')) ? 'land_records' : 'general',
				snippet: String(r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 260),
				reason: `Knowledge store FTS hit dated ${matchedDate} inside ${fromDate}→${toDate} gap`,
				sourceRef: `knowledge:doc:${docId}`,
				url: r.url != null ? String(r.url) : null,
			};
			if (!leadMentionsSubject(lead, terms)) continue;

			seenDoc.add(docId);
			leads.push(lead);
			if (leads.length >= maxHits) break;
		}
		return leads;
	} catch {
		return [];
	}
}

/**
 * Retrieve a merged multi-source timeline for any profile (especially historic_event),
 * compute angle/corpus breakdowns, detect chronological gaps,
 * and surface cross-source gap-fill leads.
 */
const DEED_TIMELINE_STOP_TERMS = new Set([
	'public',
	'usa',
	'u s a',
	'united states',
	'united states of america',
	'unknown',
	'none',
	'integrity',
	'state',
	'county',
	'city',
	'trust',
	'bank',
	'first',
	'general',
	'national',
	'american',
	'federal',
	'capital',
	'financial',
	'company',
	'corporation',
	'group',
	'partners',
	'holdings',
	'services',
	'management',
	'energy',
	'oil',
	'gas',
	'resources',
	'properties',
	'realty',
	'credit',
	'mortgage',
	'insurance',
	'oklahoma',
	'texas',
	'arkansas',
	'vision',
	'liberty',
	'heritage',
	'summit',
	'frontier',
	'pioneer',
	'standard',
	'premier',
	'citizens',
	'republic',
]);

/** Corporate / REIT suffixes that disambiguate short tickers and brand-first aliases on deed party lines. */
const DEED_ENTITY_SUFFIX =
	String.raw`(?:\s*[,.]?\s*|\s+)(?:L\.?L\.?C\.?|INC\.?|INCORPORATED|CORP\.?|CORPORATION|CO\.?|COMPANY|L\.?L\.?P\.?|L\.?P\.?|REIT|EQUITIES|PROPERTIES|HOLDINGS|GROUP|TRUST|PARTNERS|PLC|N\.?A\.?)\b`;

/**
 * Query local knowledge.sqlite via FTS5 (`chunks_fts`) to surface all matching OKCR county land deeds
 * where this profile's name, legal alias, or ticker appears in the Grantor/Grantee party lines.
 *
 * Ambiguous English-word tickers (ARE, AIR, WELL, …) and single-token firm brand aliases
 * (Alexandria) must appear with a corporate/REIT suffix on the party line so we do not pull
 * every OK deed mentioning a person named Alexandria or the word "are".
 */
function loadMatchingKnowledgeDeedsForTimeline(
	pdb: DatabaseSync,
	profile: { id: string; name: string; slug: string; profileType: string },
	opts: { from?: string; to?: string; maxDocs?: number },
): TimelineEntry[] {
	if (profile.profileType === 'historic_event' || profile.profileType === 'region' || profile.profileType === 'structure') return [];

	// Curated foreign / elite cards: surname-only OKCR hits (e.g. COAST DAVID ROWLAND vs
	// UK financier David John Rowland) must not pollute the chronological spine.
	try {
		const metaRow = pdb
			.prepare(`SELECT metadata_json FROM profiles WHERE id = ?`)
			.get(profile.id) as { metadata_json?: string } | undefined;
		const meta = JSON.parse(String(metaRow?.metadata_json || '{}')) as Record<string, unknown>;
		if (
			meta.okcrDeedMatchSkip === true ||
			meta.skipLandRecordsNameMatch === true ||
			meta.geographicFence === 'GG' ||
			meta.residence === 'Guernsey'
		) {
			return [];
		}
	} catch {
		/* ignore meta parse */
	}

	const aliasRows = pdb
		.prepare(
			`SELECT alias, alias_kind FROM profile_aliases
       WHERE profile_id = ? AND lower(coalesce(alias_kind, 'name')) IN ('name','other_name','former_name','formerly','aka','legal_name','ticker','acronym')`,
		)
		.all(profile.id) as Array<{ alias: string; alias_kind: string | null }>;
	const tickerRows = pdb
		.prepare(`SELECT value FROM profile_identifiers WHERE profile_id = ? AND lower(scheme) = 'ticker'`)
		.all(profile.id) as Array<{ value: string }>;

	const nameWords = normalizeText(profile.name).split(' ').filter(Boolean);
	const phrases: Array<{ raw: string; fts: string; exactCase: boolean; re: RegExp }> = [];
	const seen = new Set<string>();
	const addPhrase = (raw: string, optsIn?: { exactCase?: boolean; requireEntitySuffix?: boolean }) => {
		const clean = String(raw || '')
			.replace(/\s*\([^)]*\)\s*/g, ' ')
			.replace(/[,;:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!clean) return;
		const norm = normalizeText(clean);
		if (!norm || DEED_TIMELINE_STOP_TERMS.has(norm)) return;
		const words = norm.split(' ').filter(Boolean);
		if (words.length === 0) return;

		// For persons, require full name (>= 2 words) so last names alone never match
		if (profile.profileType === 'person' && words.length < 2) return;

		// exactCase only when caller marks ticker/acronym — do NOT promote every ≤4-char
		// name alias (EADS, ARE as "name") into ticker matching.
		const exactCase = Boolean(optsIn?.exactCase);
		let needsSuffix = Boolean(optsIn?.requireEntitySuffix);
		if (words.length === 1) {
			if (exactCase) {
				// Allow 3-5 char uppercase tickers/acronyms like BOKF, USAA, IBM — skip 1-2 char codes
				if (!/^[A-Z0-9]{3,5}$/.test(clean)) return;
				// English-word tickers (ARE/AIR/WELL) match prose ("are") and unrelated LLCs — skip;
				// prefer the multi-word legal name for those firms.
				if (tickerNeedsStrongContext(clean)) return;
				// Other short tickers/acronyms still need a corp/REIT suffix so unrelated
				// "AAR ENERGY LLC" / "EADS HOLDINGS LLC" parties do not attach.
				needsSuffix = true;
			} else if (norm.length < 6) {
				// Short non-ticker tokens (EADS, ARE as plain name aliases) are too noisy on deeds.
				return;
			}
		} else if (norm.length < 6) {
			return;
		}
		const seenKey = needsSuffix ? `${norm}::entity` : norm;
		if (seen.has(seenKey)) return;
		seen.add(seenKey);

		const pat = words.map((w) => escapeRegExp(exactCase ? w.toUpperCase() : w)).join('[\\s.,&\'’\\-/]+');
		const flags = exactCase ? '' : 'i';
		try {
			phrases.push({
				raw: clean,
				fts: `"${clean.replace(/"/g, '').trim()}"`,
				exactCase,
				re: needsSuffix
					? new RegExp(`(?<![A-Za-z0-9])${pat}${DEED_ENTITY_SUFFIX}`, flags)
					: new RegExp(`(?<![A-Za-z0-9])${pat}(?![A-Za-z0-9])`, flags),
			});
		} catch {
			/* skip invalid regex */
		}
	};

	addPhrase(profile.name);
	const stripped = profile.name
		.replace(
			/,?\s+\b(?:incorporated|inc\.?|l\.?l\.?c\.?|corporation|corp\.?|limited|ltd\.?|l\.?l\.?p\.?|l\.?p\.?|p\.?l\.?l\.?c\.?|p\.?c\.?|p\.?l\.?c\.?|n\.?a\.?|co\.?|company)\s*$/i,
			'',
		)
		.trim();
	if (stripped && stripped.toLowerCase() !== profile.name.toLowerCase()) {
		addPhrase(stripped);
	}
	for (const a of aliasRows) {
		const kind = String(a.alias_kind || 'name').toLowerCase();
		const val = String(a.alias || '').trim();
		const isCode = kind === 'ticker' || kind === 'acronym';
		const codeVal = isCode && val.includes(':') ? val.split(':').pop()!.trim() : val;
		const codeWords = normalizeText(codeVal).split(' ').filter(Boolean);
		// Firm single-token brand/surname alias that is any word of the multi-token legal name
		// (e.g. "Alexandria", "Northrop", "Grumman") matches people and unrelated parties —
		// require a corp/REIT suffix, or skip entirely for deed FTS (news matching keeps the alias).
		const isBareFirmNameToken =
			profile.profileType === 'firm' &&
			!isCode &&
			codeWords.length === 1 &&
			nameWords.length >= 2 &&
			nameWords.includes(codeWords[0]!);
		// Ambiguous ticker/acronym aliases are skipped inside addPhrase via tickerNeedsStrongContext.
		if (isBareFirmNameToken) {
			// Do not FTS-match bare surname tokens on county deeds; curated news/alias matching keeps them.
			continue;
		}
		addPhrase(codeVal, {
			exactCase: isCode && codeVal.length <= 4,
			requireEntitySuffix: false,
		});
	}
	for (const t of tickerRows) {
		const v = String(t.value || '').trim();
		const sym = v.includes(':') ? v.split(':').pop()!.trim() : v;
		// addPhrase drops ambiguous tickers; unambiguous ones (IBM, BOKF) still match.
		addPhrase(sym, { exactCase: sym.length <= 4 });
	}

	if (phrases.length === 0) return [];
	const ftsQuery = phrases
		.slice(0, 8)
		.map((p) => p.fts)
		.join(' OR ');

	const kdb = openKnowledgeReadOnly();
	if (!kdb) return [];

	const maxDocs = Math.max(50, Math.min(5000, opts.maxDocs ?? 2500));
	const out: TimelineEntry[] = [];
	const seenInst = new Set<string>();

	try {
		const rows = kdb
			.prepare(
				`SELECT DISTINCT d.id, d.title, d.url, d.raw_text, p.name AS project_name
         FROM chunks_fts f
         JOIN chunks c ON c.rowid = f.rowid
         JOIN documents d ON d.id = c.document_id
         JOIN projects p ON p.id = d.project_id
         WHERE chunks_fts MATCH ?
         LIMIT ?`,
			)
			.all(ftsQuery, maxDocs) as Array<{
			id: string;
			title: string;
			url: string | null;
			raw_text: string;
			project_name: string;
		}>;

		for (const row of rows) {
			const raw = String(row.raw_text || '');
			if (!/Grantor:|Grantee:|Buyer:|Seller:/i.test(raw)) continue;
			const parsed = parseOkcrFilingRaw(raw, {
				url: row.url || undefined,
				title: row.title,
				subjectName: profile.name,
			});
			if (!parsed) continue;

			// Strict verification: match phrase must appear in Grantor or Grantee party line (not just legal text)
			const partyLine = `${parsed.grantor} | ${parsed.grantee}`;
			const matched = phrases.some((p) => p.re.test(partyLine));
			if (!matched) continue;
			// "Northrop Grumman" must not attach NORTHROP GRUMMAN FEDERAL CREDIT UNION (or similar
			// employee FCU / credit-union parties) to the corporate card.
			const profileIsCreditUnion = /\b(federal\s+)?credit\s+union\b|\bfcu\b/i.test(profile.name);
			if (!profileIsCreditUnion && /\b(federal\s+)?credit\s+union\b|\bfcu\b/i.test(partyLine)) {
				continue;
			}

			const eventDate = parsed.recordedIso || null;
			if (opts.from && eventDate && eventDate < opts.from) continue;
			if (opts.to && eventDate && eventDate > opts.to) continue;

			const county = parsed.county && parsed.county !== 'Unknown County' ? parsed.county : row.project_name;
			const instKey = `${county.toLowerCase()}|${(parsed.instrument || row.id).toLowerCase()}`;
			if (seenInst.has(instKey)) continue;
			seenInst.add(instKey);

			const book = raw.match(/^-\s*Book\s*:\s*(.+)$/im)?.[1]?.trim() || '';
			const pages = raw.match(/^-\s*Pages\s*:\s*(.+)$/im)?.[1]?.trim() || '';
			const bookPages = [book && !/^unknown$/i.test(book) ? `Book ${book}` : '', pages && !/^unknown$/i.test(pages) ? `Pages ${pages}` : '']
				.filter(Boolean)
				.join(', ');

			const instBit = parsed.instrument ? ` (${parsed.instrument})` : '';
			const title = `${county}: ${parsed.type}${instBit}: ${parsed.grantor} → ${parsed.grantee}`.replace(/\s+/g, ' ').trim();
			const summaryParts: string[] = [];
			if (parsed.legal && !/^unknown$/i.test(parsed.legal)) {
				summaryParts.push(`Legal: ${parsed.legal.replace(/\s+/g, ' ').trim()}`);
			}
			if (bookPages) summaryParts.push(bookPages);

			out.push({
				id: `deed:${row.id}`,
				dedupeKey: `deed:${row.id}`,
				profileId: profile.id,
				eventDate,
				datePrecision: eventDate ? 'day' : 'unknown',
				endDate: null,
				title,
				summary: summaryParts.join(' · '),
				angle: 'land_records',
				entryKind: 'filing',
				geoKey: null,
				geoLabel: county,
				confidence: 0.92,
				sourceCorpus: 'okcr-deeds-match',
				sourceRecordId: null,
				metadata: {
					instrument: parsed.instrument,
					deedType: parsed.type,
					grantor: parsed.grantor,
					grantee: parsed.grantee,
				},
				createdAt: eventDate || '',
				sourceUrl: parsed.url || row.url || null,
				sourceRef: parsed.instrument || row.id,
				originProfileId: profile.id,
				originProfileName: profile.name,
				originProfileType: profile.profileType as TimelineEntry['originProfileType'],
				originProfileSlug: profile.slug,
			});
		}
	} catch {
		/* FTS edge case — non-fatal */
	} finally {
		try {
			kdb.close();
		} catch {
			/* ignore */
		}
	}

	return out;
}

export function getProfileTimeline(
	idOrSlug: string,
	opts: GetProfileTimelineOptions = {},
): ProfileTimelineResult | null {
	const db = getProfilesDb();
	const profile = getProfile(idOrSlug, db);
	if (!profile) return null;

	// Default OFF for actor cards (firm/person/…). Ecosystem hubs (global-institutional-re,
	// krupp multifamily, CRE capital stack, …) used to flood firm timelines via
	// mentioned_in / affiliated_with historic_event links (Brookfield Asset Management:
	// 1 own row → 200 peer Greystar/Prologis/… rows). Opt in with includeLinkedEvents=1.
	// Historic-event cards may still pull linked child/parent rails by default.
	const includeLinked =
		opts.includeLinkedEvents !== undefined
			? Boolean(opts.includeLinkedEvents)
			: profile.profileType === 'historic_event';
	const detectGaps = opts.detectGaps !== false;
	const fillFromKnowledge = opts.fillFromKnowledge !== false;
	const minGapDays = Math.max(7, Math.min(3650, Math.floor(Number(opts.minGapDays ?? 30))));
	const limit = Math.max(10, Math.min(5000, Math.floor(Number(opts.limit ?? 2000))));

	// Collect direct profileId + narrowly linked historic_event IDs (never wholesale ecosystem peers)
	const targetIds = new Set<string>([profile.id]);
	const relatedActorIds = new Set<string>([profile.id]);
	if (includeLinked) {
		const linkRows = db
			.prepare(
				`SELECT pl.from_profile_id, pl.to_profile_id, pl.relation_type,
                fp.profile_type AS from_type, tp.profile_type AS to_type
         FROM profile_links pl
         JOIN profiles fp ON fp.id = pl.from_profile_id
         JOIN profiles tp ON tp.id = pl.to_profile_id
         WHERE pl.from_profile_id = ? OR pl.to_profile_id = ?
         LIMIT 600`,
			)
			.all(profile.id, profile.id) as Array<Record<string, unknown>>;

		for (const lr of linkRows) {
			const weAreFrom = String(lr.from_profile_id) === profile.id;
			const otherId = weAreFrom ? String(lr.to_profile_id) : String(lr.from_profile_id);
			const otherType = weAreFrom ? String(lr.to_type) : String(lr.from_type);
			const rel = String(lr.relation_type);

			relatedActorIds.add(otherId);

			// Only merge true participation / subject rails — not mentioned_in / affiliated_with
			// ecosystem hubs (those chronologies belong on the hub card, not every named firm).
			// part_of_subject is directional: only the child (from) pulls the parent subject (to).
			const mergeHistoric =
				otherType === 'historic_event' &&
				(rel === 'participated_in' || (rel === 'part_of_subject' && weAreFrom));
			const mergeSubject =
				rel === 'part_of_subject' && weAreFrom && otherType !== 'historic_event';
			if (mergeHistoric || mergeSubject) {
				targetIds.add(otherId);
			}
		}
	}

	const idList = [...targetIds].slice(0, 400);
	const placeholders = idList.map(() => '?').join(',');
	const where: string[] = [`te.profile_id IN (${placeholders})`];
	const params: Array<string | number> = [...idList];

	if (opts.from) {
		where.push('te.event_date >= ?');
		params.push(opts.from);
	}
	if (opts.to) {
		where.push('te.event_date <= ?');
		params.push(opts.to);
	}
	if (opts.angle) {
		where.push('te.angle = ?');
		params.push(opts.angle);
	}
	if (opts.corpus) {
		where.push('te.source_corpus = ?');
		params.push(opts.corpus);
	}

	const whereSql = where.join(' AND ');
	const selectSql = `SELECT te.*, sr.source_url, sr.source_ref,
              op.id AS origin_profile_id, op.name AS origin_profile_name, op.profile_type AS origin_profile_type,
              op.slug AS origin_profile_slug
       FROM timeline_entries te
       LEFT JOIN source_records sr ON sr.id = te.source_record_id
       JOIN profiles op ON op.id = te.profile_id
       WHERE ${whereSql}`;
	const orderSql = `ORDER BY te.event_date IS NULL ASC, te.event_date DESC, te.created_at DESC`;

	const angleFilter = opts.angle ? String(opts.angle) : '';
	const wantsLand = !angleFilter || angleFilter === 'land_records';
	const wantsNonLand = !angleFilter || angleFilter !== 'land_records';

	// Phase 3 dual-read: land_records live on profiles_deeds.sqlite (+ SoR until purge).
	const landWhere: string[] = [`te.profile_id IN (${placeholders})`, `te.angle = 'land_records'`];
	const landParams: Array<string | number> = [...idList];
	if (opts.from) {
		landWhere.push('te.event_date >= ?');
		landParams.push(opts.from);
	}
	if (opts.to) {
		landWhere.push('te.event_date <= ?');
		landParams.push(opts.to);
	}
	if (opts.corpus) {
		landWhere.push('te.source_corpus = ?');
		landParams.push(opts.corpus);
	}
	const landWhereSql = landWhere.join(' AND ');

	const countLandOn = (target: DatabaseSync) =>
		Number(
			(
				target
					.prepare(`SELECT COUNT(*) AS n FROM timeline_entries te WHERE ${landWhereSql}`)
					.get(...landParams) as { n?: number }
			)?.n || 0,
		);

	let landCount = 0;
	if (wantsLand) {
		landCount = countLandOn(db);
		try {
			landCount += countLandOn(getProfilesDeedsDb());
		} catch {
			/* deeds db optional until first open */
		}
	}

	const nonLandWhereSql =
		angleFilter && angleFilter !== 'land_records'
			? whereSql
			: `${whereSql} AND te.angle != 'land_records'`;
	const nonLandCount = wantsNonLand
		? Number(
				(
					db
						.prepare(`SELECT COUNT(*) AS n FROM timeline_entries te WHERE ${nonLandWhereSql}`)
						.get(...params) as { n?: number }
				)?.n || 0,
			)
		: 0;

	// Total before fetch-cap (UI tab badge / "Land Records (N)" need the real count).
	const totalRowCount =
		angleFilter === 'land_records' ? landCount : wantsLand ? nonLandCount + landCount : nonLandCount;

	const originById = new Map<string, { id: string; name: string; profileType: string; slug: string }>();
	for (const pid of idList) {
		const p = getProfile(pid, db);
		if (p) {
			originById.set(p.id, {
				id: p.id,
				name: p.name,
				profileType: p.profileType,
				slug: p.slug,
			});
		}
	}

	const decorateDeedRows = (raw: Array<Record<string, unknown>>) =>
		raw.map((r) => {
			const pid = String(r.profile_id || '');
			const op = originById.get(pid);
			return {
				...r,
				origin_profile_id: op?.id ?? pid,
				origin_profile_name: op?.name ?? null,
				origin_profile_type: op?.profileType ?? null,
				origin_profile_slug: op?.slug ?? null,
				source_url: r.source_url ?? null,
				source_ref: r.source_ref ?? null,
			};
		});

	const fetchLandRows = (lim: number): Array<Record<string, unknown>> => {
		if (lim <= 0) return [];
		const q = `SELECT te.* FROM timeline_entries te WHERE ${landWhereSql} ${orderSql} LIMIT ?`;
		const fromSor = db.prepare(q).all(...landParams, lim) as Array<Record<string, unknown>>;
		let fromDeeds: Array<Record<string, unknown>> = [];
		try {
			const remain = Math.max(0, lim - fromSor.length);
			if (remain > 0) {
				fromDeeds = getProfilesDeedsDb()
					.prepare(q)
					.all(...landParams, remain) as Array<Record<string, unknown>>;
			}
		} catch {
			/* ignore */
		}
		const seen = new Set<string>();
		const out: Array<Record<string, unknown>> = [];
		for (const row of [...fromDeeds, ...fromSor]) {
			const id = String(row.id || '');
			if (!id || seen.has(id)) continue;
			seen.add(id);
			out.push(row);
		}
		return decorateDeedRows(out).slice(0, lim);
	};

	// Never materialize tens of thousands of land_records rows in JS (Midland Funding:
	// 44k+ deeds hung /timeline and froze the Timeline tab). Prefer non-land milestones,
	// then fill the remaining limit budget with newest land_records for the footer.
	const fetchCap = Math.min(5000, Math.max(limit + 50, Math.floor(limit * 1.25)));
	let rows: Array<Record<string, unknown>>;
	if (!angleFilter) {
		const nonLand = db
			.prepare(`${selectSql} AND te.angle != 'land_records' ${orderSql} LIMIT ?`)
			.all(...params, Math.min(500, fetchCap)) as Array<Record<string, unknown>>;
		const landBudget = Math.max(0, fetchCap - nonLand.length);
		const land = wantsLand ? fetchLandRows(landBudget) : [];
		rows = [...nonLand, ...land];
	} else if (angleFilter === 'land_records') {
		rows = fetchLandRows(fetchCap);
	} else {
		rows = db
			.prepare(`${selectSql} ${orderSql} LIMIT ?`)
			.all(...params, fetchCap) as Array<Record<string, unknown>>;
	}

	// Deduplicate when merged from child historic_events. Prefer this profile's own
	// rows over summary-timeline-mirror copies that restate the same fact with a
	// "Name: …" title prefix (Bruce King Timeline was showing every bullet twice).
	const normalizeDedupeTitle = (title: string) =>
		String(title || '')
			.toLowerCase()
			.replace(/^[^:]{2,80}:\s+/, '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 100);
	const contentKey = (entry: TimelineEntry) =>
		`${entry.eventDate || ''}|${entry.endDate || ''}|${normalizeDedupeTitle(entry.title)}`;
	const mapped = rows.map((r) => rowToTimeline(r));

	// Pull matching county land deeds from knowledge.sqlite FTS5 when fillFromKnowledge is on
	// (default). ProfilesClient loadTimeline passes fillFromKnowledge=0 so a defense firm with
	// 17 milestones does not suddenly show hundreds of credit-union / surname deed hits.
	const matchedDeedEntries =
		fillFromKnowledge &&
		(!opts.angle || opts.angle === 'land_records') &&
		(!opts.corpus || opts.corpus === 'okcr-deeds-match')
			? loadMatchingKnowledgeDeedsForTimeline(db, profile, {
					from: opts.from,
					to: opts.to,
					maxDocs: Math.min(5000, Math.max(2000, limit)),
				})
			: [];

	const extractInstrumentKey = (e: TimelineEntry): string | null => {
		const m =
			String(e.sourceRef || '').match(/\b(I-\d{4}-\d+)\b/i) ||
			String(e.title || '').match(/\b(I-\d{4}-\d+)\b/i);
		return m ? m[1]!.toUpperCase() : null;
	};
	const richDeedInstruments = new Set<string>();
	for (const d of matchedDeedEntries) {
		const k = extractInstrumentKey(d);
		if (k) richDeedInstruments.add(k);
	}

	const combined = [
		...matchedDeedEntries,
		...mapped.filter((e) => {
			// Replace thin "Exact name match on county deed" placeholders when we have the full deed entry
			if (e.angle === 'land_records' && /Exact name match on county deed/i.test(e.summary || '')) {
				const k = extractInstrumentKey(e);
				if (k && richDeedInstruments.has(k)) return false;
			}
			return true;
		}),
	];

	combined.sort((a, b) => {
		const da = a.eventDate || '';
		const dbDate = b.eventDate || '';
		if (da && !dbDate) return -1;
		if (!da && dbDate) return 1;
		if (da !== dbDate) return dbDate.localeCompare(da);
		const aOwn = a.originProfileId === profile.id ? 0 : 1;
		const bOwn = b.originProfileId === profile.id ? 0 : 1;
		if (aOwn !== bOwn) return aOwn - bOwn;
		const aMirror = a.sourceCorpus === 'summary-timeline-mirror' ? 1 : 0;
		const bMirror = b.sourceCorpus === 'summary-timeline-mirror' ? 1 : 0;
		if (aMirror !== bMirror) return aMirror - bMirror;
		return 0;
	});
	const deduped: TimelineEntry[] = [];
	const seen = new Set<string>();
	for (const entry of combined) {
		const exact = `${entry.sourceCorpus}|${entry.eventDate || ''}|${entry.title.toLowerCase().slice(0, 90)}`;
		const soft = contentKey(entry);
		if (seen.has(exact) || seen.has(soft)) continue;
		seen.add(exact);
		seen.add(soft);
		deduped.push(entry);
	}

	attachLinkedEventProfiles(db, deduped, profile.id);

	// Prefer DB total when we fetch-capped; add knowledge-deed extras that are not already in DB.
	const knowledgeExtra = matchedDeedEntries.length;
	const totalEntries = Math.max(deduped.length, totalRowCount + (fillFromKnowledge ? knowledgeExtra : 0));
	const entries = deduped.slice(0, limit);
	const truncated = totalRowCount > rows.length;

	// Breakdowns by angle, corpus, and overlapping multi-angle months
	const angleMap = new Map<string, { count: number; corpora: Set<string> }>();
	const corpusMap = new Map<string, { count: number; angles: Set<string> }>();
	const monthMap = new Map<string, { angles: Set<string>; corpora: Set<string>; count: number }>();

	let minDate: string | null = null;
	let maxDate: string | null = null;

	if (truncated) {
		// Accurate filter chips without scanning 40k+ rows in JS.
		const angleRows = db
			.prepare(
				`SELECT te.angle AS angle, COUNT(*) AS n
         FROM timeline_entries te
         WHERE ${whereSql}
         GROUP BY te.angle`,
			)
			.all(...params) as Array<{ angle: string; n: number }>;
		for (const ar of angleRows) {
			angleMap.set(String(ar.angle || 'general'), {
				count: Number(ar.n) || 0,
				corpora: new Set<string>(),
			});
		}
		const corpusRows = db
			.prepare(
				`SELECT te.source_corpus AS corpus, COUNT(*) AS n
         FROM timeline_entries te
         WHERE ${whereSql}
         GROUP BY te.source_corpus`,
			)
			.all(...params) as Array<{ corpus: string; n: number }>;
		for (const cr of corpusRows) {
			corpusMap.set(String(cr.corpus || 'unknown'), {
				count: Number(cr.n) || 0,
				angles: new Set<string>(),
			});
		}
		const dateBounds = db
			.prepare(
				`SELECT MIN(te.event_date) AS min_d, MAX(te.event_date) AS max_d
         FROM timeline_entries te
         WHERE ${whereSql} AND te.event_date IS NOT NULL AND te.event_date != ''`,
			)
			.get(...params) as { min_d: string | null; max_d: string | null };
		minDate = dateBounds?.min_d || null;
		maxDate = dateBounds?.max_d || null;
		// Month overlap windows only from the fetched window (cheap).
		for (const e of deduped) {
			if (e.eventDate && e.eventDate.length >= 7) {
				const ym = e.eventDate.slice(0, 7);
				const mm = monthMap.get(ym) || { angles: new Set<string>(), corpora: new Set<string>(), count: 0 };
				mm.angles.add(e.angle);
				mm.corpora.add(e.sourceCorpus);
				mm.count += 1;
				monthMap.set(ym, mm);
			}
			const a = angleMap.get(e.angle);
			if (a) a.corpora.add(e.sourceCorpus);
			const c = corpusMap.get(e.sourceCorpus);
			if (c) c.angles.add(e.angle);
		}
	} else {
		for (const e of deduped) {
			const a = angleMap.get(e.angle) || { count: 0, corpora: new Set<string>() };
			a.count += 1;
			a.corpora.add(e.sourceCorpus);
			angleMap.set(e.angle, a);

			const c = corpusMap.get(e.sourceCorpus) || { count: 0, angles: new Set<string>() };
			c.count += 1;
			c.angles.add(e.angle);
			corpusMap.set(e.sourceCorpus, c);

			if (e.eventDate) {
				if (!minDate || e.eventDate < minDate) minDate = e.eventDate;
				if (!maxDate || e.eventDate > maxDate) maxDate = e.eventDate;
				if (e.eventDate.length >= 7) {
					const ym = e.eventDate.slice(0, 7);
					const mm = monthMap.get(ym) || { angles: new Set<string>(), corpora: new Set<string>(), count: 0 };
					mm.angles.add(e.angle);
					mm.corpora.add(e.sourceCorpus);
					mm.count += 1;
					monthMap.set(ym, mm);
				}
			}
		}
	}

	const angleBreakdown = [...angleMap.entries()]
		.map(([angle, v]) => ({ angle, count: v.count, corpora: [...v.corpora].sort() }))
		.sort((a, b) => b.count - a.count);

	const corpusBreakdown = [...corpusMap.entries()]
		.map(([corpus, v]) => ({ corpus, count: v.count, angles: [...v.angles].sort() }))
		.sort((a, b) => b.count - a.count);

	const overlappingWindows = [...monthMap.entries()]
		.filter(([, v]) => v.angles.size >= 2 || v.corpora.size >= 2)
		.map(([month, v]) => ({
			month,
			angles: [...v.angles].sort(),
			corpora: [...v.corpora].sort(),
			count: v.count,
		}))
		.sort((a, b) => b.month.localeCompare(a.month));

	// Timeline Gap Detection + Cross-Source Gap-Fill Leads
	const gaps: TimelineGap[] = [];
	if (detectGaps) {
		// Ascending for adjacent-gap math; display order is newest-first below.
		const dated = deduped
			.map((e) => ({ entry: e, day: dateToEpochDays(e.eventDate) }))
			.filter((x): x is { entry: TimelineEntry; day: number } => x.day != null && Boolean(x.entry.eventDate))
			.sort((a, b) => a.day - b.day);

		// Collect profile geo keys + aliases for gap-fill matching
		const geoRows = db
			.prepare('SELECT DISTINCT geo_key FROM profile_locations WHERE profile_id = ?')
			.all(profile.id) as Array<{ geo_key: string }>;
		const geoKeys = new Set<string>(geoRows.map((g) => String(g.geo_key)));
		for (const e of deduped) {
			if (e.geoKey) geoKeys.add(e.geoKey);
		}

		const aliasRows = db
			.prepare('SELECT alias FROM profile_aliases WHERE profile_id = ? LIMIT 12')
			.all(profile.id) as Array<{ alias: string }>;
		const gapFillTerms = collectGapFillSearchTerms(
			profile.name,
			aliasRows.map((a) => String(a.alias)),
		);
		// Employment graph: firm ← employees, or person → employers. Gap-fill
		// leads must mention the company (aliases) or these connected names.
		addEmploymentConnectionPhrases(
			gapFillTerms,
			employmentConnectionNames(db, profile.id, profile.profileType),
		);
		const gapFillFts = buildGapFillFtsQuery(gapFillTerms);
		const hasSubjectTerms =
			gapFillTerms.phrases.length > 0 || gapFillTerms.tokens.length > 0;

		const existingCorpora = new Set(deduped.map((e) => e.sourceCorpus));
		const isFirmProfile = profile.profileType === 'firm';

		// Identify top gaps (cap at 10 largest/chronological gaps for speed & clarity)
		const rawGaps: Array<{
			fromDate: string;
			toDate: string;
			gapDays: number;
			before: TimelineEntry;
			after: TimelineEntry;
		}> = [];

		for (let i = 0; i < dated.length - 1; i++) {
			const diff = dated[i + 1].day - dated[i].day;
			if (diff >= minGapDays) {
				rawGaps.push({
					fromDate: dated[i].entry.eventDate!,
					toDate: dated[i + 1].entry.eventDate!,
					gapDays: diff,
					before: dated[i].entry,
					after: dated[i + 1].entry,
				});
			}
		}

		// Prioritize the largest gaps (up to 8) then show most recent first
		const topGaps = rawGaps
			.sort((a, b) => b.gapDays - a.gapDays)
			.slice(0, 8)
			.sort((a, b) => b.toDate.localeCompare(a.toDate) || b.fromDate.localeCompare(a.fromDate));

		const kdb = fillFromKnowledge && topGaps.length > 0 ? openKnowledgeReadOnly() : null;
		// City-only geo (e.g. us:ny:city:new-york) is far too broad for firm HQ —
		// it pulls unrelated NY events into gap fill. Keep street/building keys only.
		const geoKeyList = [...geoKeys]
			.filter((gk) => !(isFirmProfile && isCityLevelGeoKey(gk)))
			.slice(0, 20);
		const relatedIdList = [...relatedActorIds].filter((id) => !targetIds.has(id)).slice(0, 80);

		try {
			for (const g of topGaps) {
				const fillLeads: GapFillLead[] = [];
				const seenLead = new Set<string>();

				// 1. Other timeline entries in profiles.sqlite during this exact gap matching geo_key OR related actors
				if (geoKeyList.length > 0) {
					const gp = geoKeyList.map(() => '?').join(',');
					const geoHits = db
						.prepare(
							`SELECT te.*, p.slug AS p_slug, p.name AS p_name, sr.source_url, sr.source_ref
               FROM timeline_entries te
               JOIN profiles p ON p.id = te.profile_id
               LEFT JOIN source_records sr ON sr.id = te.source_record_id
               WHERE te.event_date > ? AND te.event_date < ?
                 AND te.geo_key IN (${gp})
                 AND te.profile_id NOT IN (${placeholders})
               ORDER BY te.event_date ASC
               LIMIT 6`,
						)
						.all(g.fromDate, g.toDate, ...geoKeyList, ...idList) as Array<Record<string, unknown>>;

					for (const h of geoHits) {
						const k = `p:${String(h.id)}`;
						if (seenLead.has(k)) continue;
						const lead: GapFillLead = {
							source: 'profiles',
							corpus: String(h.source_corpus),
							date: h.event_date != null ? String(h.event_date) : null,
							title: String(h.title),
							angle: String(h.angle || 'general'),
							snippet: String(h.summary || '').slice(0, 240),
							reason: `Shared geography (${String(h.geo_label || h.geo_key)}) in ${String(h.source_corpus)} during gap`,
							profileId: String(h.profile_id),
							profileSlug: String(h.p_slug),
							profileName: String(h.p_name),
							sourceRef: h.source_ref != null ? String(h.source_ref) : null,
							url: h.source_url != null ? String(h.source_url) : null,
							geoLabel: h.geo_label != null ? String(h.geo_label) : null,
						};
						// Always require company / employment-connected person mention.
						if (!hasSubjectTerms || !leadMentionsSubject(lead, gapFillTerms)) continue;
						seenLead.add(k);
						fillLeads.push(lead);
					}
				}

				// 2. Timeline entries from employment-linked people (or other related
				// actors) — still require the lead text/name to mention the company
				// or an employment-connected person (business_tie-only peers alone
				// are not enough).
				if (relatedIdList.length > 0 && fillLeads.length < 6 && hasSubjectTerms) {
					const rp = relatedIdList.map(() => '?').join(',');
					const relHits = db
						.prepare(
							`SELECT te.*, p.slug AS p_slug, p.name AS p_name, sr.source_url, sr.source_ref
               FROM timeline_entries te
               JOIN profiles p ON p.id = te.profile_id
               LEFT JOIN source_records sr ON sr.id = te.source_record_id
               WHERE te.event_date > ? AND te.event_date < ?
                 AND te.profile_id IN (${rp})
               ORDER BY te.event_date ASC
               LIMIT 12`,
						)
						.all(g.fromDate, g.toDate, ...relatedIdList) as Array<Record<string, unknown>>;

					for (const h of relHits) {
						const k = `p:${String(h.id)}`;
						if (seenLead.has(k)) continue;
						const lead: GapFillLead = {
							source: 'profiles',
							corpus: String(h.source_corpus),
							date: h.event_date != null ? String(h.event_date) : null,
							title: String(h.title),
							angle: String(h.angle || 'general'),
							snippet: String(h.summary || '').slice(0, 240),
							reason: `Linked actor (${String(h.p_name)}) active in ${String(h.source_corpus)} during gap`,
							profileId: String(h.profile_id),
							profileSlug: String(h.p_slug),
							profileName: String(h.p_name),
							sourceRef: h.source_ref != null ? String(h.source_ref) : null,
							url: h.source_url != null ? String(h.source_url) : null,
							geoLabel: h.geo_label != null ? String(h.geo_label) : null,
						};
						if (!leadMentionsSubject(lead, gapFillTerms)) continue;
						seenLead.add(k);
						fillLeads.push(lead);
						if (fillLeads.length >= 6) break;
					}
				}

				// 3. FTS match in other timeline entries during this gap (distinctive
				// company / employment-connected phrases only).
				if (gapFillFts && fillLeads.length < 8 && hasSubjectTerms) {
					try {
						const ftsHits = db
							.prepare(
								`SELECT te.*, p.slug AS p_slug, p.name AS p_name, sr.source_url, sr.source_ref
                 FROM timeline_entries_fts f
                 JOIN timeline_entries te ON te.rowid = f.rowid
                 JOIN profiles p ON p.id = te.profile_id
                 LEFT JOIN source_records sr ON sr.id = te.source_record_id
                 WHERE timeline_entries_fts MATCH ?
                   AND te.event_date > ? AND te.event_date < ?
                   AND te.profile_id NOT IN (${placeholders})
                 ORDER BY te.event_date ASC
                 LIMIT 12`,
							)
							.all(gapFillFts, g.fromDate, g.toDate, ...idList) as Array<Record<string, unknown>>;

						for (const h of ftsHits) {
							const k = `p:${String(h.id)}`;
							if (seenLead.has(k)) continue;
							const otherCorpus = !existingCorpora.has(String(h.source_corpus));
							const lead: GapFillLead = {
								source: 'profiles',
								corpus: String(h.source_corpus),
								date: h.event_date != null ? String(h.event_date) : null,
								title: String(h.title),
								angle: String(h.angle || 'general'),
								snippet: String(h.summary || '').slice(0, 240),
								reason: otherCorpus
									? `Cross-corpus keyword hit in ${String(h.source_corpus)} (${String(h.angle)}) during gap`
									: `Related keyword hit in ${String(h.p_name)} during gap`,
								profileId: String(h.profile_id),
								profileSlug: String(h.p_slug),
								profileName: String(h.p_name),
								sourceRef: h.source_ref != null ? String(h.source_ref) : null,
								url: h.source_url != null ? String(h.source_url) : null,
								geoLabel: h.geo_label != null ? String(h.geo_label) : null,
							};
							if (!leadMentionsSubject(lead, gapFillTerms)) continue;
							seenLead.add(k);
							fillLeads.push(lead);
							if (fillLeads.length >= 8) break;
						}
					} catch {
						/* ignore FTS syntax edge cases */
					}
				}

				// 4. Read-only FTS5 match in knowledge.sqlite during this gap
				if (kdb && fillLeads.length < 10 && (gapFillTerms.tokens.length || gapFillTerms.phrases.length)) {
					const kLeads = searchKnowledgeForGap(
						kdb,
						gapFillTerms,
						g.fromDate,
						g.toDate,
						3,
					);
					for (const kl of kLeads) {
						fillLeads.push(kl);
					}
				}

				fillLeads.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
				gaps.push({
					fromDate: g.fromDate,
					toDate: g.toDate,
					gapDays: g.gapDays,
					beforeEntryTitle: g.before.title,
					afterEntryTitle: g.after.title,
					beforeCorpus: g.before.sourceCorpus,
					afterCorpus: g.after.sourceCorpus,
					fillLeads: fillLeads.slice(0, 10),
				});
			}
		} finally {
			if (kdb) {
				try {
					kdb.close();
				} catch {
					/* ignore */
				}
			}
		}
	}

	return {
		profile,
		entries,
		totalEntries,
		dateRange: { min: minDate, max: maxDate },
		angleBreakdown,
		corpusBreakdown,
		gaps,
		overlappingWindows,
	};
}
