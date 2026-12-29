/**
 * Pin land-deed (and other) timeline entries into Overview ## Timeline.
 *
 * - Manual: user pins from Timeline tab → summary bullet + metadata.summaryPinned
 * - Auto: counterparty name exact-matches a "strong" profile → same path
 *
 * Strong profile = non-trivial summary (≥ ~few paragraphs) AND
 * (at least one identifier OR an ownership link).
 */
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import { extractDeedInstrumentId } from '@/lib/research/profiles/landDeedLinkGuards';
import { normalizeText } from '@/lib/research/profiles/normalize';
import {
	extractDeedIndexRefs,
	formatDeedCountyLabel,
	formatDeedHeading,
	formatDeedIndexRefsBit,
	isPlaceholderDeedLegal,
	inferDeedStateFromCountyInstrument,
	isOkcrInstrumentId,
	isTexasStyleInstrumentId,
	landLegalMapsQueryFromParts,
	parseCleanDeedParties,
	normalizeDeedDocType,
	isPlaceholderDeedDocType,
	normalizeDeedLegalDescription,
	normalizeDeedStateCode,
} from '@/lib/research/profiles/deedPlaceInfer';

export {
	buildDeedInstrumentDedupeKey,
	DEED_STATE_NAMES,
	extractDeedIndexRefs,
	formatDeedCountyLabel,
	formatDeedHeading,
	formatDeedIndexRefsBit,
	isPlaceholderDeedLegal,
	hasDeedStatePlacePrefix,
	isBareCountyDeedTitle,
	normalizeDeedStateCode,
	normalizeDeedDocType,
	isPlaceholderDeedDocType,
} from '@/lib/research/profiles/deedPlaceInfer';
import {
	appendOverviewTimelineBullet,
	parseTimelineDateLabel,
	reorderSummaryTimelineNewestFirst,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import { getProfile, updateProfileFields } from '@/lib/research/profiles/store';

const MIN_STRONG_SUMMARY_CHARS = 600;
const DEED_GENERIC_SKIP = new Set(
	[
		'public',
		'usa',
		'united states',
		'united states of america',
		'unknown',
		'none',
		'state',
		'county',
		'city',
		'trust',
		'trust co',
		'trust company',
		'bank',
		'the bank',
		'a bank',
		'company',
		'co',
		'commercial bank',
		'national bank',
		'community bank',
		'industrial bank',
		'federal bank',
		'first bank',
		'state bank',
		'grantor',
		'grantee',
		'et al',
		'et ux',
		'et vir',
		'the public',
		'various',
		'self',
		'owner',
		'estate',
		'heirs',
		'state of oklahoma',
		'oklahoma',
		// Bare acronym only — full "farm service agency" may match government:farm-service-agency-fsa.
		'fsa',
		'investment company',
		'investment companies',
		'holding company',
		'financial corporation',
		'national association',
		'limited partnership',
		'limited liability company',
	].map((s) => normalizeText(s)),
);

/** Bare 2-token bank/trust labels that collide across unrelated charters (ICB / Commercial Bank, etc.). */
const BARE_BANK_GENERIC_RE =
	/^(?:industrial|commercial|national|federal|community|merchants|peoples|farmers|citizens|security|central|union|first|state|american|united)\s+bank$/i;

export type StrongProfileHit = {
	id: string;
	slug: string;
	name: string;
	profileType: string;
};

export type PinTimelineToSummaryResult = {
	ok: boolean;
	changed: boolean;
	reason?: string;
	summaryPinned?: boolean;
	claim?: string;
	matchedProfile?: StrongProfileHit | null;
};

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
	try {
		return JSON.parse(String(raw || '')) as T;
	} catch {
		return fallback;
	}
}

function stripMd(s: string): string {
	return String(s || '')
		.replace(/\*\*/g, '')
		.replace(/__/g, '')
		.replace(/`+/g, '')
		.trim();
}

/** Split OKCR party blobs into candidate name segments (no sliding partial pairs). */
export function splitDeedPartySegments(raw: string): string[] {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s || s === '—') return [];
	const parts: string[] = [];
	for (const chunk of s.split(/\s*;\s*/)) {
		const c = chunk.trim();
		if (!c) continue;
		if (/,/.test(c) && !/\b(?:LLC|INC|TRUST|BANK|CORP)\b/i.test(c)) {
			parts.push(c);
			continue;
		}
		parts.push(c);
		const toks = c.split(/\s+/).filter(Boolean);
		const isOrg = /\b(?:LLC|INC|TRUST|BANK|CORP|COMPANY|CORPORATION|LP|LLP|PLLC|NA|ASSOCIATION|SOCIETY|AGENCY)\b/i.test(c);
		// Person-style LAST FIRST [MI] LAST FIRST… — emit each person, never mid-phrase pairs.
		if (!isOrg && /^[A-Z0-9 .'\-/&]+$/.test(c) && toks.length >= 2) {
			let i = 0;
			while (i + 1 < toks.length) {
				const person = [toks[i]!, toks[i + 1]!];
				let j = i + 2;
				if (j < toks.length && (toks[j]!.length <= 2 || /^(JR|SR|II|III|IV|V)\.?$/i.test(toks[j]!))) {
					person.push(toks[j]!);
					j += 1;
				}
				parts.push(person.join(' '));
				i = j;
			}
		}
	}
	return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
}

export function extractDeedSides(summary: string): { grantor: string; grantee: string } {
	return parseCleanDeedParties(summary);
}

function partyKeysForMatch(raw: string): string[] {
	const keys: string[] = [];
	const push = (seg: string, opts?: { allowShort?: boolean; requireFullParty?: boolean }) => {
		const n = normalizeText(seg);
		if (!n || n.length < 5) return;
		if (DEED_GENERIC_SKIP.has(n)) return;
		if (BARE_BANK_GENERIC_RE.test(n)) return;
		if (/\bcounty\b/.test(n) || /\bdist(?:rict)?\s+court\b/.test(n)) return;
		const toks = n.split(/\s+/);
		if (toks.length < 2 && n.length < 10) return;
		// Full-token only: never emit a 2-token subset of a longer party string
		// ("commercial bank" from "COMMERCIAL BANK OF TEXAS NA" → Swiss ICB collisions).
		const whole = normalizeText(raw);
		if (toks.length === 2 && whole !== n) return;
		if (!opts?.allowShort && toks.length === 2 && n.length < 18) {
			if (whole !== n) return;
		}
		// Prefer the full party string as the primary key when present.
		if (opts?.requireFullParty && whole && whole !== n) return;
		keys.push(n);
		if (seg.includes(',')) {
			const [a, b] = seg.split(',', 2);
			const inv = normalizeText(`${a} ${b}`);
			if (
				inv &&
				inv.length >= 5 &&
				!DEED_GENERIC_SKIP.has(inv) &&
				!BARE_BANK_GENERIC_RE.test(inv)
			) {
				keys.push(inv);
			}
		}
	};

	const whole = String(raw || '').trim();
	// Exact/normalized full-party key first (strongest).
	if (whole) push(whole, { allowShort: true, requireFullParty: true });
	for (const seg of splitDeedPartySegments(raw)) {
		const toks = seg.split(/\s+/).filter(Boolean);
		// Person splits: 2–4 tokens only when the segment itself is that person (not a subset).
		if (toks.length >= 2 && toks.length <= 4) push(seg, { requireFullParty: toks.length === 2 });
		else if (toks.length > 4) push(seg, { allowShort: true });
	}
	return [...new Set(keys)];
}

export function isStrongProfileRow(row: {
	summaryLen: number;
	hasIdentifier: number | boolean;
	hasOwnershipLink: number | boolean;
}): boolean {
	if (Number(row.summaryLen || 0) < MIN_STRONG_SUMMARY_CHARS) return false;
	return Boolean(row.hasIdentifier) || Boolean(row.hasOwnershipLink);
}

/** Build normalizeText(name|alias) → strong profile map (multi-hit keys omitted). */
export function buildStrongProfileNameIndex(opts?: { limit?: number }): Map<string, StrongProfileHit> {
	const db = getProfilesDb();
	// Prefer identifier-anchored profiles (fast join) then ownership-linked ones.
	const limit = Math.max(1_000, Math.min(120_000, opts?.limit ?? 40_000));
	const withIds = db
		.prepare(
			`
      SELECT DISTINCT p.id, p.slug, p.name, p.profile_type AS profileType,
             length(COALESCE(p.summary, '')) AS summaryLen
      FROM profiles p
      JOIN profile_identifiers pi ON pi.profile_id = p.id
      WHERE p.profile_type IN ('person','firm','organization','government','structure')
        AND length(COALESCE(p.summary, '')) >= ?
      LIMIT ?
    `,
		)
		.all(MIN_STRONG_SUMMARY_CHARS, limit) as Array<{
		id: string;
		slug: string;
		name: string;
		profileType: string;
		summaryLen: number;
	}>;

	const withOwn = db
		.prepare(
			`
      SELECT DISTINCT p.id, p.slug, p.name, p.profile_type AS profileType,
             length(COALESCE(p.summary, '')) AS summaryLen
      FROM profiles p
      JOIN profile_links pl
        ON (pl.from_profile_id = p.id OR pl.to_profile_id = p.id)
       AND lower(pl.relation_type) IN ('owned_by','owns','subsidiary_of','parent_of','controlling_person')
      WHERE p.profile_type IN ('person','firm','organization','government','structure')
        AND length(COALESCE(p.summary, '')) >= ?
      LIMIT ?
    `,
		)
		.all(MIN_STRONG_SUMMARY_CHARS, Math.min(20_000, limit)) as Array<{
		id: string;
		slug: string;
		name: string;
		profileType: string;
		summaryLen: number;
	}>;

	const byId = new Map<string, (typeof withIds)[number]>();
	for (const r of [...withIds, ...withOwn]) {
		if (!byId.has(r.id)) byId.set(r.id, r);
	}
	const strong = [...byId.values()];
	const collisions = new Set<string>();
	const index = new Map<string, StrongProfileHit>();

	const addKey = (key: string, hit: StrongProfileHit) => {
		if (!key || key.length < 5 || DEED_GENERIC_SKIP.has(key)) return;
		if (collisions.has(key)) return;
		const prev = index.get(key);
		if (prev && prev.id !== hit.id) {
			index.delete(key);
			collisions.add(key);
			return;
		}
		index.set(key, hit);
	};

	for (const r of strong) {
		const hit: StrongProfileHit = {
			id: r.id,
			slug: r.slug,
			name: r.name,
			profileType: r.profileType,
		};
		addKey(normalizeText(r.name), hit);
	}

	const idList = strong.map((r) => r.id);
	const chunk = 500;
	for (let i = 0; i < idList.length; i += chunk) {
		const slice = idList.slice(i, i + chunk);
		const placeholders = slice.map(() => '?').join(',');
		const aliases = db
			.prepare(
				`
        SELECT profile_id AS profileId, alias, normalized_alias AS normalizedAlias
        FROM profile_aliases
        WHERE profile_id IN (${placeholders})
          AND lower(COALESCE(alias_kind, 'name')) IN ('name','other_name','former_name','formerly','aka','legal_name')
      `,
			)
			.all(...slice) as Array<{ profileId: string; alias: string; normalizedAlias: string | null }>;
		for (const a of aliases) {
			const base = byId.get(a.profileId);
			if (!base) continue;
			addKey(String(a.normalizedAlias || '').trim() || normalizeText(a.alias), {
				id: base.id,
				slug: base.slug,
				name: base.name,
				profileType: base.profileType,
			});
		}
	}

	return index;
}

/** Pull Legal:/Survey: land description from a filing summary body (line-start or inline ·/—). */
export function extractDeedLegal(summary: string): string {
	const raw = String(summary || '');
	const m =
		raw.match(/^(?:Legal|Survey):\s*(.+)$/im) ||
		raw.match(/(?:[·•]|[—–\-])\s*(?:Legal|Survey):\s*(.+)$/im) ||
		raw.match(/\b(?:Legal|Survey):\s*(.+?)(?:\s*[—–·•]\s*Filing fees:|\s*$)/im);
	const legalRaw = String(m?.[1] || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!legalRaw || /^unknown$/i.test(legalRaw) || /^long description$/i.test(legalRaw) || /^see instrument$/i.test(legalRaw)) {
		return '';
	}
	// GF / Doc Ref / Inst / Book / Page are index refs — not parcel Legal text.
	const refs = extractDeedIndexRefs(legalRaw);
	const legal = refs.remainder;
	if (!legal) return '';
	if (/^(?:unknown|long description|see instrument)$/i.test(legal)) return '';
	return legal.slice(0, 320);
}

/** Book / Pages from a filing summary (shown when Legal is absent on the recorder index).
 *  Never promote document pageCount (`Pages: 3`) or Doc/Date index crumbs as Book/Page.
 *  Require a real Book or Volume; page-only is not a recorder citation.
 */
export function extractDeedBookPages(summary: string): string {
	const raw = String(summary || '');
	const pick = (blob: string): string => {
		const refs = extractDeedIndexRefs(blob);
		const book = String(refs.book || '').trim();
		const page = String(refs.page || '').trim();
		const vol =
			refs.pairs.find((p) => /^volume$/i.test(p.key))?.value?.trim() ||
			'';
		if (book && /^-+$|^--\/--\/--$|^n\/?a$/i.test(book)) return '';
		if (page && /^-+$|^--\/--\/--$|^n\/?a$/i.test(page)) {
			/* keep book-only below */
		}
		if (book && page && !/^-+$|^--\/--\/--$/i.test(page)) {
			return `Book ${book}, Pages ${page}`;
		}
		if (book) return `Book ${book}`;
		if (vol && page) return `Volume ${vol}, Pages ${page}`;
		if (vol) return `Volume ${vol}`;
		return '';
	};

	// Prefer Book/Page embedded in Legal / Survey / Record lines — not the whole Type/Detail blob.
	const scoped =
		raw.match(/^(?:Legal|Survey|Record):\s*(.+)$/im)?.[1] ||
		raw.match(/(?:[·•]|[—–\-])\s*(?:Legal|Survey|Record):\s*(.+)$/im)?.[1] ||
		'';
	if (scoped) {
		const hit = pick(scoped);
		if (hit) return hit;
	}

	const book =
		raw.match(/^Book:\s*(.+)$/im)?.[1]?.trim() ||
		raw.match(/\bBook\s+(\d[\d\s-]*)/i)?.[1]?.trim() ||
		'';
	const pages =
		raw.match(/^Page:\s*(.+)$/im)?.[1]?.trim() ||
		'';
	// Deliberately ignore bare `Pages: N` / `pageCount` — that is image page count, not recorder Page.
	const bookClean = book.replace(/,?\s*Pages?\s+.*/i, '').replace(/\s+/g, ' ').trim();
	const pagesClean = pages.replace(/\s+/g, ' ').trim();
	if (bookClean && /^-+$|^--\/--\/--$/i.test(bookClean)) return '';
	if (bookClean && pagesClean) return `Book ${bookClean}, Pages ${pagesClean}`;
	if (bookClean) return `Book ${bookClean}`;
	return '';
}

const US_STATE_ABBR_TO_NAME: Record<string, string> = {
	AL: 'Alabama',
	AK: 'Alaska',
	AZ: 'Arizona',
	AR: 'Arkansas',
	CA: 'California',
	CO: 'Colorado',
	CT: 'Connecticut',
	DE: 'Delaware',
	FL: 'Florida',
	GA: 'Georgia',
	HI: 'Hawaii',
	ID: 'Idaho',
	IL: 'Illinois',
	IN: 'Indiana',
	IA: 'Iowa',
	KS: 'Kansas',
	KY: 'Kentucky',
	LA: 'Louisiana',
	ME: 'Maine',
	MD: 'Maryland',
	MA: 'Massachusetts',
	MI: 'Michigan',
	MN: 'Minnesota',
	MS: 'Mississippi',
	MO: 'Missouri',
	MT: 'Montana',
	NE: 'Nebraska',
	NV: 'Nevada',
	NH: 'New Hampshire',
	NJ: 'New Jersey',
	NM: 'New Mexico',
	NY: 'New York',
	NC: 'North Carolina',
	ND: 'North Dakota',
	OH: 'Ohio',
	OK: 'Oklahoma',
	OR: 'Oregon',
	PA: 'Pennsylvania',
	RI: 'Rhode Island',
	SC: 'South Carolina',
	SD: 'South Dakota',
	TN: 'Tennessee',
	TX: 'Texas',
	UT: 'Utah',
	VT: 'Vermont',
	VA: 'Virginia',
	WA: 'Washington',
	WV: 'West Virginia',
	WI: 'Wisconsin',
	WY: 'Wyoming',
	DC: 'District of Columbia',
};

/** Expand OK/TX/… to full state names for deed place labels. */
export function expandUsStateName(raw: string | null | undefined): string {
	const s = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return '';
	const upper = s.toUpperCase();
	if (US_STATE_ABBR_TO_NAME[upper]) return US_STATE_ABBR_TO_NAME[upper]!;
	// Canonicalize ALL-CAPS full names ("OKLAHOMA" → "Oklahoma")
	for (const name of Object.values(US_STATE_ABBR_TO_NAME)) {
		if (name.toUpperCase() === upper) return name;
	}
	// Already a full name (or close) — title-case lightly if all-caps
	if (/^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*$/.test(s)) return s;
	const fromAbbr = US_STATE_ABBR_TO_NAME[s.replace(/\./g, '').toUpperCase()];
	if (fromAbbr) return fromAbbr;
	return s;
}

/** County label from title/summary/meta for pin + Maps query. */
export function extractDeedCounty(
	title: string,
	summary: string,
	metaCounty?: string | null,
	geoLabel?: string | null,
): string {
	const fromMeta = String(metaCounty || '').trim();
	if (fromMeta) return fromMeta.replace(/,\s*[A-Z]{2}$/i, '').trim();
	const fromGeo = String(geoLabel || '').match(/^([^,]+County)\b/i)?.[1]?.trim();
	if (fromGeo) return fromGeo;
	return (
		String(title || '').match(/(?:^|·\s*)([^·:]+\sCounty)\s*:/i)?.[1]?.trim() ||
		String(title || '').match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		String(summary || '').match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+County)\b/)?.[1] ||
		''
	);
}

/**
 * State for a filing — prefers geo_label ("Beckham County, Oklahoma" / "Dallas County, TX"),
 * then County: … Oklahoma lines, then OKCR I-* → Oklahoma / PublicSearch|Tyler → Texas.
 */
export function extractDeedState(
	title: string,
	summary: string,
	opts?: {
		geoLabel?: string | null;
		metaState?: string | null;
		county?: string | null;
		sourceCorpus?: string | null;
	},
): string {
	const fromMeta = expandUsStateName(opts?.metaState);
	if (fromMeta) return fromMeta;
	const geo = String(opts?.geoLabel || '').trim();
	if (geo) {
		const afterComma = geo.match(/,\s*([^,]+)\s*$/)?.[1]?.trim();
		const expanded = expandUsStateName(afterComma);
		if (expanded) return expanded;
	}
	const fromTitleState =
		String(title || '').match(/,\s*([A-Z]{2})\b/)?.[1] ||
		String(title || '').match(/\b(Oklahoma|Texas|California|Kansas|Arkansas|New Mexico|Colorado)\b/i)?.[1];
	if (fromTitleState) return expandUsStateName(fromTitleState);
	const fromSummaryCountyLine = String(summary || '').match(/^County:\s*.+?,\s*([^,\n]+)\s*$/im)?.[1]?.trim();
	if (fromSummaryCountyLine) return expandUsStateName(fromSummaryCountyLine);
	const fromSummaryState = String(summary || '').match(/\b(Oklahoma|Texas|California|Kansas|Arkansas|New Mexico|Colorado)\b/i)?.[1];
	if (fromSummaryState) return expandUsStateName(fromSummaryState);
	const blob = `${title}\n${summary}`;
	const corpus = String(opts?.sourceCorpus || '').toLowerCase();
	if (
		corpus.startsWith('publicsearch') ||
		corpus.startsWith('tyler-deeds') ||
		/\bPublicSearch\b/i.test(blob)
	) {
		return 'Texas';
	}
	const instrument = extractDeedInstrumentId(title, summary);
	const inferred = inferDeedStateFromCountyInstrument({
		county: opts?.county || extractDeedCounty(title, summary, opts?.county, opts?.geoLabel),
		instrument,
		blob,
	});
	if (inferred) return inferred;
	// OKCountyRecords / OKCR instruments (I-YYYY-NNNNNN) are Oklahoma unless geo says otherwise
	if (isOkcrInstrumentId(instrument) || /\bI-\d{4}-\d+\b/i.test(blob)) return 'Oklahoma';
	// Never treat bare TX-style numeric / D-prefix instruments as Oklahoma
	if (isTexasStyleInstrumentId(instrument)) return 'Texas';
	if (corpus.includes('okcr') || corpus.includes('knowledge-sqlite') || corpus.includes('fill-all-deed')) {
		return 'Oklahoma';
	}
	return '';
}

/**
 * "Oklahoma · Beckham County" place prefix for deed titles / pins.
 * Always normalizes to `{State} · {County} County` when both are known.
 */
export function formatDeedPlacePrefix(state: string, county: string): string {
	const st = expandUsStateName(state);
	const coRaw = String(county || '')
		.replace(/,\s*[A-Za-z]{2}$/i, '')
		.trim();
	const co = coRaw ? formatDeedCountyLabel(coRaw) : '';
	if (st && co) return `${st} · ${co}`;
	if (co) return co;
	if (st) return st;
	return '';
}

/**
 * Expand PLSS / keep subdivision text for a Maps search query.
 * Uses normalizePlssCanonical / formatPlssHumanReadable so
 * `S30 T06S R09E NE` → `Northeast 1/4 of Section 30, Township 6 South, Range 9 East, Indian Meridian, …`
 */
export function landLegalMapsQuery(legal: string, county: string, state = 'Oklahoma'): string | null {
	return landLegalMapsQueryFromParts(legal, county, expandUsStateName(state) || state || 'Oklahoma');
}

/** Re-export PLSS exact-match key for callers that import from deedSummaryPins. */
export { normalizePlssCanonical, plssLegalsMatch } from '@/lib/research/profiles/deedPlaceInfer';


/** Backticked key:value clerk bullets (BancorpSouth-style) — not Option-1 Legal: pins. */
export function looksLikeKvDeedBullet(claim: string): boolean {
	const c = String(claim || '');
	return (
		/`instrument_type\s*:/i.test(c) ||
		/`instrument_number\s*:/i.test(c) ||
		/`legal\s*:/i.test(c) ||
		/`parcel`\s*:/i.test(c) ||
		(/`grantor\s*:/i.test(c) && /`grantee\s*:/i.test(c))
	);
}

function extractKvDeedField(claim: string, key: string): string | null {
	const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const tick = claim.match(new RegExp('`' + esc + '\\s*:\\s*([^`]+)`', 'i'));
	if (tick?.[1]) return tick[1].replace(/\s+/g, ' ').trim() || null;
	const plain = claim.match(new RegExp('(?:^|[·•—–\\-]|\\s)' + esc + '\\s*:\\s*([^·`\\n]+)', 'i'));
	if (plain?.[1]) return plain[1].replace(/\s+/g, ' ').trim() || null;
	return null;
}

/**
 * Rewrite Overview backtick key:value deed claims into Option-1 pins with trailing
 * `· Legal:` so ProfilesClient attaches clickable `.p-summary-tl-deed__parcel` Maps links.
 * Never emits placeholder docType "Instrument".
 */
export function rewriteKvDeedClaimToOption1(rawClaim: string): string | null {
	const raw = String(rawClaim || '').trim();
	if (!looksLikeKvDeedBullet(raw)) return null;
	const instrument =
		extractKvDeedField(raw, 'instrument_number') ||
		extractDeedInstrumentId(raw, '') ||
		raw.match(/\b(I-\d{4}-\d+)\b/i)?.[1] ||
		raw.match(/\((\d{8,14})\)/)?.[1] ||
		null;
	const rawType = extractKvDeedField(raw, 'instrument_type');
	const docType = normalizeDeedDocType(rawType);
	const grantor = extractKvDeedField(raw, 'grantor');
	const grantee = extractKvDeedField(raw, 'grantee');
	let legal =
		extractKvDeedField(raw, 'legal') ||
		extractDeedLegal(raw) ||
		null;
	// Prefer legal text from markdown parcel label when `legal:` absent.
	if (!legal) {
		const parcelLabel = raw.match(/`parcel`\s*:\s*\[([^\]]+)\]/i)?.[1];
		if (parcelLabel && !/^\s*[A-Za-z]+\s+County,\s*[A-Z]{2}\s*\(/i.test(parcelLabel)) {
			legal = parcelLabel.replace(/\s*[—–\-]\s*/, ' ').replace(/\s+/g, ' ').trim();
		}
	}
	if (legal) legal = normalizeDeedLegalDescription(legal) || legal;
	const bookPage =
		extractKvDeedField(raw, 'book_page') ||
		extractKvDeedField(raw, 'book_volume_page') ||
		null;
	const parcelLabel = raw.match(/`parcel`\s*:\s*\[([^\]]+)\]/i)?.[1] || '';
	const countyFromParcel =
		parcelLabel.match(/\b([A-Za-z][A-Za-z\s]+?)\s+County\b/i)?.[0] ||
		raw.match(/\b([A-Za-z][A-Za-z\s]+?)\s+County\b/i)?.[0] ||
		null;
	const stateFromParcel =
		parcelLabel.match(/\bCounty,\s*(OK|TX|Oklahoma|Texas)\b/i)?.[1] ||
		raw.match(/\b(Oklahoma|Texas|OK|TX)\b/i)?.[1] ||
		(instrument && /^I-\d{4}-/i.test(instrument) ? 'Oklahoma' : null);
	const stateCode =
		normalizeDeedStateCode(stateFromParcel, {
			corpus: /OKCountyRecords|okcr/i.test(raw) ? 'okcr' : null,
		}) || (instrument && /^I-\d{4}-/i.test(instrument) ? 'OK' : null);
	const stateName =
		(stateCode && ({ OK: 'Oklahoma', TX: 'Texas' } as Record<string, string>)[stateCode]) ||
		(stateFromParcel && /oklahoma|ok/i.test(stateFromParcel) ? 'Oklahoma' : null) ||
		(stateFromParcel && /texas|tx/i.test(stateFromParcel) ? 'Texas' : null) ||
		'';
	const county = countyFromParcel || '';
	const place = formatDeedPlacePrefix(stateName, county);
	const instBit = instrument
		? /^I-\d{4}-/i.test(instrument)
			? ` (\`${instrument.toUpperCase().replace(/^I-/i, 'I-')}\`)`
			: ` (${instrument})`
		: '';
	const typeBit = docType || '';
	const parties =
		grantor || grantee ? `${grantor || '—'} → ${grantee || '—'}` : '';
	if (!parties && !legal && !instrument) return null;
	const legalBit = legal ? ` · Legal: ${legal}` : '';
	let bookBit = '';
	if (bookPage && !legalBit) {
		bookBit = /book/i.test(bookPage) ? ` · ${bookPage}` : ` · Book ${bookPage}`;
	} else if (bookPage && legalBit) {
		const bp = /book/i.test(bookPage) ? bookPage : `Book ${bookPage.replace(/\s*\/\s*/g, ', Pages ')}`;
		bookBit = ` · ${bp}`;
	}
	const head = [place, [typeBit, instBit.trim()].filter(Boolean).join(' ').trim()]
		.filter(Boolean)
		.join(' · ');
	const nextClaim = `${head}${parties ? `: ${parties}` : ''}${bookBit}${legalBit}`
		.replace(/\s+/g, ' ')
		.trim();
	return nextClaim || null;
}

export function formatPinClaim(input: {
	title: string;
	summary: string;
	eventDate: string | null;
	matchedName?: string | null;
	metaCounty?: string | null;
	metaState?: string | null;
	geoLabel?: string | null;
}): { dateLabel: string; claim: string; legal: string; county: string; state: string; mapQuery: string | null } {
	const metaCounty = extractDeedCounty(input.title, input.summary, input.metaCounty, input.geoLabel);
	const state = extractDeedState(input.title, input.summary, {
		geoLabel: input.geoLabel,
		metaState: input.metaState,
		county: metaCounty,
	});
	const instrument =
		extractDeedInstrumentId(input.title, input.summary) ||
		String(input.title || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		'';
	const docType =
		normalizeDeedDocType(String(input.summary || '').match(/^Type:\s*(.+)$/im)?.[1]) ||
		normalizeDeedDocType(String(input.title || '').match(/:\s*(.+?)\s+(?:I-\d{4}-|\d{8,})/i)?.[1]) ||
		'';
	const { grantor, grantee } = extractDeedSides(input.summary);
	const parties =
		grantor || grantee ?
			`${grantor || '—'} → ${grantee || '—'}`
		:	stripMd(input.title).slice(0, 160);
	const legal = extractDeedLegal(input.summary);
	const bookPages = extractDeedBookPages(input.summary);
	const matchBit = input.matchedName ? ` · matched **${stripMd(input.matchedName)}**` : '';
	// OKCR I-* keep backticks; TX PublicSearch numeric ids stay bare parentheses.
	const instBit = instrument
		? /^I-\d{4}-/i.test(instrument)
			? ` (\`${instrument}\`)`
			: ` (${instrument})`
		: '';
	const place = formatDeedPlacePrefix(state, metaCounty);
	const placeBit = place ? `${place} · ` : '';
	const legalBit = legal ? ` · Legal: ${legal}` : '';
	// Recorder index often omits Legal on judgments / tax liens — still show Book/Pages.
	const bookBit = !legal && bookPages ? ` · ${bookPages}` : '';
	const claim = `${placeBit}${docType}${instBit}${matchBit}: ${parties}${legalBit}${bookBit}`
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 700);

	let dateLabel = input.eventDate || '';
	if (/^\d{4}-\d{2}-\d{2}$/.test(dateLabel)) {
		const [y, m, d] = dateLabel.split('-').map(Number);
		const months = [
			'',
			'January',
			'February',
			'March',
			'April',
			'May',
			'June',
			'July',
			'August',
			'September',
			'October',
			'November',
			'December',
		];
		dateLabel = `${months[m!]} ${d}, ${y}`;
	} else if (!dateLabel) {
		dateLabel = 'Undated';
	}
	return {
		dateLabel,
		claim,
		legal,
		county: metaCounty,
		state,
		mapQuery: landLegalMapsQuery(legal, metaCounty, state || 'Oklahoma'),
	};
}

function removeOverviewTimelineBullet(
	summary: string,
	opts: { dateLabel?: string; claim?: string; instrument?: string },
): { summary: string; changed: boolean } {
	const src = String(summary || '');
	const lines = src.split('\n');
	const claimNorm = normalizeText(opts.claim || '');
	const inst = String(opts.instrument || '')
		.trim()
		.toUpperCase();
	const dateNorm = stripMd(opts.dateLabel || '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();

	let removed = false;
	const next = lines.filter((line) => {
		const m = line.trim().match(/^[-*•]\s+(.+)$/);
		if (!m) return true;
		const body = m[1]!;
		const dated = body.match(/^(?:\*\*)?(.+?)(?:\*\*)?\s*[—–:\-]\s*(.+)$/);
		if (!dated) return true;
		const d = stripMd(dated[1] || '')
			.toLowerCase()
			.replace(/\s+/g, ' ')
			.trim();
		const c = dated[2] || '';
		if (inst && c.toUpperCase().includes(inst) && (!dateNorm || d === dateNorm || d.includes(dateNorm.slice(0, 4)))) {
			removed = true;
			return false;
		}
		if (claimNorm && normalizeText(c).includes(claimNorm.slice(0, 48))) {
			removed = true;
			return false;
		}
		return true;
	});
	if (!removed) return { summary: src, changed: false };
	return { summary: next.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n', changed: true };
}

function loadTimelineEntry(entryId: string) {
	const db = getProfilesDb();
	return db
		.prepare(
			`
      SELECT id, profile_id AS profileId, event_date AS eventDate, title, summary,
             angle, metadata_json AS metadataJson, dedupe_key AS dedupeKey,
             source_corpus AS sourceCorpus, source_record_id AS sourceRecordId,
             geo_label AS geoLabel
      FROM timeline_entries WHERE id = ?
    `,
		)
		.get(entryId) as
		| {
				id: string;
				profileId: string;
				eventDate: string | null;
				title: string;
				summary: string;
				angle: string;
				metadataJson: string;
				dedupeKey: string;
				sourceCorpus: string;
				sourceRecordId: string | null;
				geoLabel: string | null;
		  }
		| undefined;
}

function writeEntryMetadata(entryId: string, meta: Record<string, unknown>) {
	const db = getProfilesDb();
	db.prepare(`UPDATE timeline_entries SET metadata_json = ? WHERE id = ?`).run(JSON.stringify(meta), entryId);
}

/** Replace ## Land Deeds bulk list with a short Timeline-tab pointer. */
export function replaceLandDeedsWithTimelinePointer(
	summary: string,
	opts: { instrumentCount?: number; countyCount?: number } = {},
): { summary: string; changed: boolean } {
	const countBit =
		opts.instrumentCount != null ?
			`${opts.instrumentCount.toLocaleString()} instruments${opts.countyCount != null ? ` across ${opts.countyCount} counties` : ''}`
		:	'county recorder filings';
	const md = [
		'## Land Deeds',
		'',
		`Oklahoma county recorder filings (${countBit}, via OKCountyRecords) live on the **Timeline** tab.`,
		'',
	].join('\n');

	const prev = String(summary || '');
	if (/^##\s+Land Deeds\b/im.test(prev)) {
		const next = prev.replace(/^##\s+Land Deeds\b[\s\S]*?(?=^##\s+|\Z)/im, md + '\n');
		return { summary: next.trim() + '\n', changed: next.trim() !== prev.trim() };
	}
	if (/^##\s+Timeline\b/im.test(prev)) {
		const next = prev.replace(/(^##\s+Timeline\b)/im, `${md}\n$1`);
		return { summary: next.trim() + '\n', changed: true };
	}
	return { summary: `${prev.trim()}\n\n${md}`.trim() + '\n', changed: true };
}

export function pinTimelineEntryToSummary(
	profileIdOrSlug: string,
	entryId: string,
	opts: {
		matchedProfile?: StrongProfileHit | null;
		source?: 'manual' | 'strong_profile_match';
		dryRun?: boolean;
	} = {},
): PinTimelineToSummaryResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, changed: false, reason: 'profile_not_found' };
	const entry = loadTimelineEntry(entryId);
	if (!entry) return { ok: false, changed: false, reason: 'entry_not_found' };
	if (entry.profileId !== profile.id) return { ok: false, changed: false, reason: 'entry_wrong_profile' };

	const prevMeta = safeJsonParse<Record<string, unknown>>(entry.metadataJson, {});
	if (prevMeta.summaryPinned === true && opts.source === 'strong_profile_match') {
		return { ok: true, changed: false, reason: 'already_pinned', summaryPinned: true };
	}

	const matched = opts.matchedProfile || null;
	const { dateLabel, claim } = formatPinClaim({
		title: entry.title,
		summary: entry.summary,
		eventDate: entry.eventDate,
		matchedName: matched?.name || (typeof prevMeta.matchedProfileName === 'string' ? prevMeta.matchedProfileName : null),
		metaCounty: typeof prevMeta.county === 'string' ? prevMeta.county : null,
		metaState: typeof prevMeta.state === 'string' ? prevMeta.state : null,
		geoLabel: entry.geoLabel,
	});

	if (opts.dryRun) {
		return { ok: true, changed: true, reason: 'dry_run', claim, matchedProfile: matched, summaryPinned: true };
	}

	const appended = appendOverviewTimelineBullet(profile.summary || '', { dateLabel, claim });
	const instrument = extractDeedInstrumentId(entry.title, entry.summary) || '';

	const nextMeta: Record<string, unknown> = {
		...prevMeta,
		summaryPinned: true,
		summaryPinSource: opts.source || 'manual',
		summaryPinClaim: claim,
		summaryPinDateLabel: dateLabel,
		summaryPinInstrument: instrument || null,
		summaryPinnedAt: new Date().toISOString(),
	};
	if (matched) {
		nextMeta.matchedProfileId = matched.id;
		nextMeta.matchedProfileSlug = matched.slug;
		nextMeta.matchedProfileName = matched.name;
	}

	writeEntryMetadata(entry.id, nextMeta);
	let nextSummary = appended.changed ? appended.summary : profile.summary || '';
	if (appended.changed) {
		updateProfileFields(profile.id, { summary: nextSummary });
		try {
			syncSummaryTimelineToEntries(profile.id, { summary: nextSummary, mirrorToRelated: false });
		} catch {
			/* best-effort */
		}
	}
	// Lazy: upgrade any other Overview deed bullets missing Legal from land_records.
	const upgraded = upgradeOverviewDeedBulletsFromLandRecords(profile.id);
	const changed =
		appended.changed || prevMeta.summaryPinned !== true || (upgraded.ok && upgraded.upgraded > 0);

	return {
		ok: true,
		changed,
		reason: appended.reason || (upgraded.upgraded ? 'pinned_and_upgraded' : 'pinned'),
		claim,
		matchedProfile: matched,
		summaryPinned: true,
	};
}

export function unpinTimelineEntryFromSummary(
	profileIdOrSlug: string,
	entryId: string,
): PinTimelineToSummaryResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, changed: false, reason: 'profile_not_found' };
	const entry = loadTimelineEntry(entryId);
	if (!entry) return { ok: false, changed: false, reason: 'entry_not_found' };
	if (entry.profileId !== profile.id) return { ok: false, changed: false, reason: 'entry_wrong_profile' };

	const prevMeta = safeJsonParse<Record<string, unknown>>(entry.metadataJson, {});
	const claim = typeof prevMeta.summaryPinClaim === 'string' ? prevMeta.summaryPinClaim : '';
	const dateLabel = typeof prevMeta.summaryPinDateLabel === 'string' ? prevMeta.summaryPinDateLabel : '';
	const instrument =
		(typeof prevMeta.summaryPinInstrument === 'string' && prevMeta.summaryPinInstrument) ||
		String(entry.title || '').match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
		'';

	const removed = removeOverviewTimelineBullet(profile.summary || '', { dateLabel, claim, instrument });
	const nextMeta = { ...prevMeta };
	delete nextMeta.summaryPinned;
	delete nextMeta.summaryPinSource;
	delete nextMeta.summaryPinClaim;
	delete nextMeta.summaryPinDateLabel;
	delete nextMeta.summaryPinInstrument;
	delete nextMeta.summaryPinnedAt;
	writeEntryMetadata(entry.id, nextMeta);

	if (removed.changed) {
		updateProfileFields(profile.id, { summary: removed.summary });
		try {
			syncSummaryTimelineToEntries(profile.id, { summary: removed.summary, mirrorToRelated: false });
		} catch {
			/* best-effort */
		}
	}

	return {
		ok: true,
		changed: removed.changed || prevMeta.summaryPinned === true,
		reason: removed.changed ? 'unpinned' : 'cleared_flag',
		summaryPinned: false,
	};
}

export type AutoPromoteDeedsResult = {
	scanned: number;
	matched: number;
	pinned: number;
	skippedAlready: number;
	strongIndexSize: number;
	samples: Array<{ entryId: string; instrument: string; matchedName: string; claim: string }>;
};

/**
 * Scan land_records on a profile; pin filings whose counterparty matches a strong profile.
 */
export function autoPromoteMatchedDeedsToSummary(
	profileIdOrSlug: string,
	opts: { limit?: number; dryRun?: boolean; strongIndex?: Map<string, StrongProfileHit> } = {},
): AutoPromoteDeedsResult {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) {
		return { scanned: 0, matched: 0, pinned: 0, skippedAlready: 0, strongIndexSize: 0, samples: [] };
	}
	const db = getProfilesDb();
	const index = opts.strongIndex || buildStrongProfileNameIndex();
	// Exclude the viewing profile itself from matches
	for (const [k, v] of [...index.entries()]) {
		if (v.id === profile.id) index.delete(k);
	}

	const limit = Math.max(1, Math.min(100_000, opts.limit ?? 50_000));
	const landSelectSql = `
      SELECT id, title, summary, event_date AS eventDate, metadata_json AS metadataJson
      FROM timeline_entries
      WHERE profile_id = ? AND angle = 'land_records'
      ORDER BY event_date DESC, title ASC
      LIMIT ?
    `;
	const sorRows = db.prepare(landSelectSql).all(profile.id, limit) as Array<{
		id: string;
		title: string;
		summary: string;
		eventDate: string | null;
		metadataJson: string;
	}>;
	let deedRows: typeof sorRows = [];
	try {
		deedRows = getProfilesDeedsDb().prepare(landSelectSql).all(profile.id, limit) as typeof sorRows;
	} catch {
		deedRows = [];
	}
	const seenLand = new Set<string>();
	const rows: typeof sorRows = [];
	for (const row of [...deedRows, ...sorRows]) {
		if (!row.id || seenLand.has(row.id)) continue;
		seenLand.add(row.id);
		rows.push(row);
		if (rows.length >= limit) break;
	}

	let matched = 0;
	let pinned = 0;
	let skippedAlready = 0;
	const samples: AutoPromoteDeedsResult['samples'] = [];
	const sorLandN = Number(
		(
			db
				.prepare(
					`SELECT COUNT(*) AS n FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records'`,
				)
				.get(profile.id) as { n?: number }
		)?.n || 0,
	);
	let deedsLandN = 0;
	try {
		deedsLandN = Number(
			(
				getProfilesDeedsDb()
					.prepare(
						`SELECT COUNT(*) AS n FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records'`,
					)
					.get(profile.id) as { n?: number }
			)?.n || 0,
		);
	} catch {
		deedsLandN = 0;
	}
	const hubLandCount = sorLandN + deedsLandN;
	// High-volume hubs (debt buyers / judgment filers): pin onto matched peers only.
	const pinOntoHub = hubLandCount < 30;

	for (const row of rows) {
		const meta = safeJsonParse<Record<string, unknown>>(row.metadataJson, {});
		const { grantor, grantee } = extractDeedSides(row.summary);
		const subjectNorm = normalizeText(profile.name);
		const candidates = [
			...partyKeysForMatch(grantor),
			...partyKeysForMatch(grantee),
		].filter((k) => k !== subjectNorm);

		let hit: StrongProfileHit | null = null;
		for (const key of candidates) {
			const found = index.get(key);
			if (!found) continue;
			const nameToks = normalizeText(found.name).split(/\s+/).filter(Boolean);
			const keyToks = key.split(/\s+/).filter(Boolean);
			// Avoid partial hits: 2-token key must not match a much longer firm/person name
			// unless the key equals the full normalized profile name.
			if (keyToks.length <= 2 && nameToks.length >= keyToks.length + 1 && key !== normalizeText(found.name)) {
				continue;
			}
			hit = found;
			break;
		}
		if (!hit) continue;
		const instrument =
			extractDeedInstrumentId(row.title, row.summary) ||
			String(row.title).match(/\b(I-\d{4}-\d+)\b/i)?.[1]?.toUpperCase() ||
			'';
		// Anchor pins on a concrete instrument id — never promote bare name-only dumps.
		if (!instrument) continue;
		// Full-token confirm: a party segment (or indexed alias key) must equal the
		// strong profile's full normalized name — never a loose substring (TRUST CO. /
		// Commercial Bank → unrelated global firms).
		const hitNorm = normalizeText(hit.name);
		const partyNorms = [
			normalizeText(grantor),
			normalizeText(grantee),
			...splitDeedPartySegments(grantor).map((s) => normalizeText(s)),
			...splitDeedPartySegments(grantee).map((s) => normalizeText(s)),
		].filter(Boolean);
		const fullTokenOk =
			partyNorms.some((n) => n === hitNorm) || candidates.some((k) => k === hitNorm);
		if (!fullTokenOk) continue;
		matched += 1;

		let didPin = false;
		if (pinOntoHub) {
			if (meta.summaryPinned === true) {
				skippedAlready += 1;
			} else {
				const res = pinTimelineEntryToSummary(profile.id, row.id, {
					matchedProfile: hit,
					source: 'strong_profile_match',
					dryRun: opts.dryRun,
				});
				if (res.changed || res.reason === 'dry_run') {
					pinned += 1;
					didPin = true;
					if (samples.length < 12) {
						samples.push({
							entryId: row.id,
							instrument,
							matchedName: hit.name,
							claim: res.claim || '',
						});
					}
				} else if (res.reason === 'already_pinned') {
					skippedAlready += 1;
				}
			}
		}

		// Always try the matched peer's own land_records copy of this instrument.
		if (instrument && !opts.dryRun) {
			const peerRow = db
				.prepare(
					`SELECT id, metadata_json AS metadataJson FROM timeline_entries
           WHERE profile_id = ? AND angle = 'land_records'
             AND (title LIKE ? OR summary LIKE ? OR title LIKE ? OR summary LIKE ?)
           ORDER BY event_date DESC LIMIT 1`,
				)
				.get(
					hit.id,
					`%${instrument}%`,
					`%${instrument}%`,
					`%${instrument.toLowerCase()}%`,
					`%${instrument.toLowerCase()}%`,
				) as { id: string; metadataJson: string } | undefined;
			if (peerRow) {
				const peerMeta = safeJsonParse<Record<string, unknown>>(peerRow.metadataJson, {});
				if (peerMeta.summaryPinned === true) {
					if (!didPin) skippedAlready += 1;
				} else {
					const peerRes = pinTimelineEntryToSummary(hit.id, peerRow.id, {
						matchedProfile: {
							id: profile.id,
							slug: profile.slug,
							name: profile.name,
							profileType: profile.profileType,
						},
						source: 'strong_profile_match',
					});
					if (peerRes.changed) {
						pinned += 1;
						if (samples.length < 12) {
							samples.push({
								entryId: peerRow.id,
								instrument,
								matchedName: hit.name,
								claim: peerRes.claim || '',
							});
						}
					}
				}
			}
		} else if (instrument && opts.dryRun && !didPin) {
			pinned += 1;
		}
	}

	if (!opts.dryRun && pinned > 0) {
		const latest = getProfile(profile.id);
		if (latest?.summary) {
			const reordered = reorderSummaryTimelineNewestFirst(latest.summary);
			if (reordered.changed) {
				updateProfileFields(profile.id, { summary: reordered.summary });
				try {
					syncSummaryTimelineToEntries(profile.id, {
						summary: reordered.summary,
						mirrorToRelated: false,
					});
				} catch {
					/* best-effort */
				}
			}
		}
	}

	return {
		scanned: rows.length,
		matched,
		pinned,
		skippedAlready,
		strongIndexSize: index.size,
		samples,
	};
}

/** Drop instructional Land Deeds / pin helper lines from an existing overview summary. */
export function stripLandDeedsHelperBlurb(summary: string): { summary: string; changed: boolean } {
	const src = String(summary || '');
	const next = src
		.replace(
			/\nPin any filing from(?: the)? Timeline(?: tab)?[^\n]*(?:\nFilings whose grantor\/grantee match a strong existing profile are promoted automatically\.)?/gi,
			'\n',
		)
		.replace(
			/\nFilings whose grantor\/grantee match a strong existing profile are promoted automatically\.\n?/gi,
			'\n',
		)
		.replace(
			/\nNotable land filings appear here[^\n]*\n?/gi,
			'\n',
		)
		.replace(
			/\s*Shared filings with[^\n.]*are pinned below\./gi,
			'',
		)
		.replace(/\n{3,}/g, '\n\n');
	const trimmed = next.trim() + (next.trim() ? '\n' : '');
	return { summary: trimmed, changed: trimmed !== src.trim() + (src.trim() ? '\n' : '') };
}

/**
 * Rebuild Overview ## Timeline bullets for summaryPinned land filings
 * with full type / parties / Legal (and Map query metadata).
 * Also runs lazy Legal upgrade for non-pinned deed bullets that match land_records.
 */
export function refreshPinnedDeedClaims(profileIdOrSlug: string): {
	ok: boolean;
	rewritten: number;
	helperStripped: boolean;
	reason?: string;
} {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, rewritten: 0, helperStripped: false, reason: 'profile_not_found' };

	const db = getProfilesDb();
	const rows = db
		.prepare(
			`
      SELECT id, title, summary, event_date AS eventDate, metadata_json AS metadataJson,
             geo_label AS geoLabel
      FROM timeline_entries
      WHERE profile_id = ?
        AND json_extract(metadata_json, '$.summaryPinned') = 1
      ORDER BY event_date DESC, id
    `,
		)
		.all(profile.id) as Array<{
		id: string;
		title: string;
		summary: string;
		eventDate: string | null;
		metadataJson: string;
		geoLabel: string | null;
	}>;

	let summary = profile.summary || '';
	const stripped = stripLandDeedsHelperBlurb(summary);
	summary = stripped.summary;
	let rewritten = 0;

	for (const row of rows) {
		const meta = safeJsonParse<Record<string, unknown>>(row.metadataJson, {});
		const matchedName =
			typeof meta.matchedProfileName === 'string' ? meta.matchedProfileName : null;
		const { dateLabel, claim, state } = formatPinClaim({
			title: row.title,
			summary: row.summary,
			eventDate: row.eventDate,
			matchedName,
			metaCounty: typeof meta.county === 'string' ? meta.county : null,
			metaState: typeof meta.state === 'string' ? meta.state : null,
			geoLabel: row.geoLabel,
		});
		const instrument = extractDeedInstrumentId(row.title, row.summary) || '';

		const removed = removeOverviewTimelineBullet(summary, {
			dateLabel,
			claim,
			instrument: instrument || undefined,
		});
		summary = removed.summary;
		const appended = appendOverviewTimelineBullet(summary, { dateLabel, claim });
		summary = appended.summary;
		if (removed.changed || appended.changed || claim !== meta.summaryPinClaim) {
			rewritten += 1;
			const county = extractDeedCounty(
				row.title,
				row.summary,
				typeof meta.county === 'string' ? meta.county : null,
				row.geoLabel,
			);
			writeEntryMetadata(row.id, {
				...meta,
				summaryPinned: true,
				summaryPinClaim: claim,
				summaryPinDateLabel: dateLabel,
				summaryPinInstrument: instrument || null,
				summaryPinLegal: extractDeedLegal(row.summary) || null,
				summaryPinState: state || null,
				summaryPinMapQuery: landLegalMapsQuery(extractDeedLegal(row.summary), county, state || 'Oklahoma'),
			});
		}
	}

	const ordered = reorderSummaryTimelineNewestFirst(summary);
	summary = ordered.summary;
	const changed = summary.trim() !== String(profile.summary || '').trim() || rewritten > 0 || stripped.changed;
	if (changed) {
		updateProfileFields(profile.id, { summary });
		try {
			syncSummaryTimelineToEntries(profile.id, { summary, mirrorToRelated: false });
		} catch {
			/* best-effort */
		}
	}

	const upgraded = upgradeOverviewDeedBulletsFromLandRecords(profile.id);
	return {
		ok: true,
		rewritten: rewritten + (upgraded.upgraded || 0),
		helperStripped: stripped.changed,
		reason: changed || upgraded.upgraded ? 'refreshed' : 'unchanged',
	};
}

/**
 * Overview ## Timeline bullets:
 *   - **January 1, 2010**: Texas · … claim
 *   - **2010-11-29** — Texas · … claim   (curated em-dash form)
 */
const OVERVIEW_DEED_BULLET_RE =
	/^(\s*[-*]\s+)(?:\*\*)?([^:*\n]+?)(?:\*\*)?\s*(?::|—|–|-)\s+(.+)$/;

function looksLikeOverviewDeedBullet(datePart: string, claim: string): boolean {
	const blob = `${datePart}\n${claim}`;
	// Option-1 trailing Legal: is done; backtick `legal:` / `parcel` kv still needs rewrite.
	if (looksLikeKvDeedBullet(claim)) return true;
	if (/[·•—–\-]\s*Legal:/i.test(claim) || /\bLegal:\s*\S+/i.test(claim)) return false; // already has Legal
	if (extractDeedInstrumentId(claim, datePart)) return true;
	// Backticked TX / OKCR ids in curated prose: (`201000302672`) / (`I-2026-…`)
	if (/\(`?(?:I-\d{4}-\d+|\d{8,})`?\)/i.test(claim)) return true;
	if (
		/\b(Deed of Trust|Release|Assignment|Mortgage|Warranty Deed|Quit\s*Claim|Lien|MTG|WD|QCD|DOT|APPOINTMENT OF SUBSTITUTE TRUST)\b/i.test(
			blob,
		)
	) {
		return true;
	}
	if (/\b(Texas|Oklahoma)\s*·\s*\w+\s+County\b/i.test(claim)) return true;
	if (/\bGrantor\b.+\bGrantee\b/i.test(claim) || /→/.test(claim)) return true;
	return false;
}

/**
 * Lazy Overview upgrade: for ## Timeline bullets that look like land deeds but lack
 * `· Legal:`, match profile land_records by instrument id and rewrite via formatPinClaim.
 * Profile-scoped only — no corpus-wide rewrite.
 */
export function upgradeOverviewDeedBulletsFromLandRecords(profileIdOrSlug: string): {
	ok: boolean;
	upgraded: number;
	reason?: string;
} {
	const profile = getProfile(profileIdOrSlug);
	if (!profile) return { ok: false, upgraded: 0, reason: 'profile_not_found' };

	const src = String(profile.summary || '');
	// JS has no \Z — slice from ## Timeline through the next ## heading or EOF.
	const head = src.match(/^##\s+Timeline\b[^\n]*/im);
	if (!head || head.index == null) {
		return { ok: true, upgraded: 0, reason: 'no_timeline_section' };
	}
	const sectionStart = head.index;
	const afterHead = src.slice(sectionStart + head[0].length);
	const nextH2 = afterHead.search(/\n##\s+/);
	const section =
		nextH2 === -1
			? src.slice(sectionStart)
			: src.slice(sectionStart, sectionStart + head[0].length + nextH2);
	const lines = section.split('\n');

	const instrumentFromClaim = (claim: string, datePart: string): string | null => {
		const fromGuard = extractDeedInstrumentId(claim, datePart);
		if (fromGuard) return fromGuard;
		const tick = claim.match(/\(`?((?:I-\d{4}-\d+)|\d{8,})`?\)/i);
		if (tick?.[1]) return tick[1].toUpperCase().replace(/^I-/, 'I-');
		return null;
	};

	// Collect instrument ids from Overview bullets that still lack Legal (bounded).
	const neededInstruments = new Set<string>();
	for (const line of lines) {
		const m = line.match(OVERVIEW_DEED_BULLET_RE);
		if (!m) continue;
		const datePart = m[2]!.trim();
		const claim = m[3]!.trim();
		if (!looksLikeOverviewDeedBullet(datePart, claim)) continue;
		const instrument = instrumentFromClaim(claim, datePart);
		if (instrument) neededInstruments.add(instrument);
	}
	if (!neededInstruments.size) {
		// Still rewrite kv-style bullets that carry inline `legal:` without land_records join.
		let kvOnly = 0;
		const kvLines = lines.map((line) => {
			const m = line.match(OVERVIEW_DEED_BULLET_RE);
			if (!m) return line;
			const prefix = m[1]!;
			const datePart = m[2]!.trim();
			const claim = m[3]!.trim();
			const sepMatch = line.match(/(?:\*\*)?\s*(:|—|–|-)\s+/);
			const sep = sepMatch?.[1] === ':' ? ':' : '—';
			if (!looksLikeKvDeedBullet(claim)) return line;
			const rewritten = rewriteKvDeedClaimToOption1(claim);
			if (!rewritten || !/[·•—–\-]\s*Legal:/i.test(rewritten)) return line;
			const nextLine = `${prefix}**${datePart}** ${sep} ${rewritten}`;
			if (nextLine !== line) kvOnly += 1;
			return nextLine;
		});
		if (!kvOnly) return { ok: true, upgraded: 0, reason: 'no_sparse_deed_bullets' };
		const nextSection = kvLines.join('\n');
		const nextSummary =
			src.slice(0, sectionStart) + nextSection + src.slice(sectionStart + section.length);
		const ordered = reorderSummaryTimelineNewestFirst(nextSummary);
		updateProfileFields(profile.id, { summary: ordered.summary });
		try {
			syncSummaryTimelineToEntries(profile.id, {
				summary: ordered.summary,
				mirrorToRelated: false,
			});
		} catch {
			/* best-effort */
		}
		return { ok: true, upgraded: kvOnly, reason: 'kv_rewritten' };
	}

	const db = getProfilesDb();
	// Load only land_records that can satisfy those instruments (title/summary LIKE).
	const entries: Array<{
		id: string;
		title: string;
		summary: string;
		eventDate: string | null;
		metadataJson: string;
		geoLabel: string | null;
	}> = [];
	const stmt = db.prepare(
		`
      SELECT id, title, summary, event_date AS eventDate, metadata_json AS metadataJson,
             geo_label AS geoLabel
      FROM timeline_entries
      WHERE profile_id = ?
        AND angle = 'land_records'
        AND (title LIKE ? OR summary LIKE ?)
      ORDER BY event_date DESC, id
      LIMIT 24
    `,
	);
	for (const inst of neededInstruments) {
		const like = `%${inst}%`;
		const rows = stmt.all(profile.id, like, like) as typeof entries;
		for (const r of rows) entries.push(r);
	}

	if (!entries.length) return { ok: true, upgraded: 0, reason: 'no_land_records' };

	const byInstrument = new Map<string, (typeof entries)[0]>();
	for (const e of entries) {
		const id = extractDeedInstrumentId(e.title, e.summary);
		if (!id || !neededInstruments.has(id)) continue;
		const legal = extractDeedLegal(e.summary);
		const existing = byInstrument.get(id);
		if (!existing) {
			byInstrument.set(id, e);
			continue;
		}
		const exLegal = extractDeedLegal(existing.summary);
		if (legal && !exLegal) byInstrument.set(id, e);
	}

	let upgraded = 0;
	const nextLines = lines.map((line) => {
		const m = line.match(OVERVIEW_DEED_BULLET_RE);
		if (!m) return line;
		const prefix = m[1]!;
		const datePart = m[2]!.trim();
		const claim = m[3]!.trim();
		const sepMatch = line.match(/(?:\*\*)?\s*(:|—|–|-)\s+/);
		const sep = sepMatch?.[1] === ':' ? ':' : '—';
		if (!looksLikeOverviewDeedBullet(datePart, claim)) return line;
		// Inline kv → Option-1 (works even when land_records row is absent).
		if (looksLikeKvDeedBullet(claim)) {
			const rewritten = rewriteKvDeedClaimToOption1(claim);
			if (rewritten && /[·•—–\-]\s*Legal:/i.test(rewritten)) {
				const nextLine = `${prefix}**${datePart}** ${sep} ${rewritten}`;
				if (nextLine !== line) upgraded += 1;
				return nextLine;
			}
		}
		const instrument = instrumentFromClaim(claim, datePart);
		if (!instrument) return line;
		const entry = byInstrument.get(instrument) || byInstrument.get(instrument.toUpperCase());
		if (!entry) return line;
		if (!extractDeedLegal(entry.summary)) return line;

		const meta = safeJsonParse<Record<string, unknown>>(entry.metadataJson, {});
		const { dateLabel, claim: nextClaim } = formatPinClaim({
			title: entry.title,
			summary: entry.summary,
			eventDate: entry.eventDate,
			matchedName:
				typeof meta.matchedProfileName === 'string' ? meta.matchedProfileName : null,
			metaCounty: typeof meta.county === 'string' ? meta.county : null,
			metaState: typeof meta.state === 'string' ? meta.state : null,
			geoLabel: entry.geoLabel,
		});
		if (!/[·•—–\-]\s*Legal:/i.test(nextClaim) && !/\bLegal:\s*\S+/i.test(nextClaim)) {
			return line;
		}
		const useDate = dateLabel && dateLabel !== 'Undated' ? dateLabel : datePart;
		const nextLine = `${prefix}**${useDate}** ${sep} ${nextClaim}`;
		if (nextLine !== line) upgraded += 1;
		return nextLine;
	});

	if (!upgraded) return { ok: true, upgraded: 0, reason: 'unchanged' };

	const nextSection = nextLines.join('\n');
	const nextSummary =
		src.slice(0, sectionStart) + nextSection + src.slice(sectionStart + section.length);
	const ordered = reorderSummaryTimelineNewestFirst(nextSummary);
	updateProfileFields(profile.id, { summary: ordered.summary });
	try {
		syncSummaryTimelineToEntries(profile.id, {
			summary: ordered.summary,
			mirrorToRelated: false,
		});
	} catch {
		/* best-effort */
	}
	return { ok: true, upgraded, reason: 'upgraded' };
}

/** Pretty date helper used by callers that only have ISO. */
export function isoToTimelineDateLabel(iso: string | null | undefined): string {
	const parsed = parseTimelineDateLabel(String(iso || ''));
	if (parsed.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.eventDate)) {
		const { dateLabel } = formatPinClaim({
			title: '',
			summary: '',
			eventDate: parsed.eventDate,
		});
		return dateLabel;
	}
	return String(iso || 'Undated');
}
