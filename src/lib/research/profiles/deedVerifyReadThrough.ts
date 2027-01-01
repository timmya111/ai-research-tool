/**
 * Deed read-through verification — Ollama is a **bounded extractor and adjudicator**,
 * not the source of truth for DB reads, web fetches, or parcel keys.
 *
 * Deterministic application code owns (WAL + busy_timeout on profiles_deeds.sqlite):
 *   1) Local SQLite lookup first — primary (county, instrument_number); secondary
 *      (book_page) / recorded_date via parameterized statements.
 *   2) Completeness gate — non-empty instrument_type, normalized parties (roles /
 *      nominee flags), un-truncated legal_raw, book_page, and source_url or content hash.
 *      Missing / truncated / stale → live check.
 *   3) Live recorder fetch — OKCR / knowledge snapshot (+ content hash, fetched_at);
 *      compare to local; never invent from model memory.
 *   4) Conflict & collision fences — WD vs REL MTG, Partial aliquot, Trust Company /
 *      First State Bank name splits → quarantine/review; never silent overwrite of locked rows.
 *   5) Jurisdiction parcelizers — OK PLSS + contiguous lots; TX survey / subdivision;
 *      legal_raw stays verbatim for audit.
 *   6) Atomic upsert — deed_instruments + deed_parties + deed_parcels + deed_sources
 *      with verification_state: local_only | live_verified | truncated_remote | conflict |
 *      incomplete | quarantine.
 *   7) Idempotent timeline pins — buildDeedInstrumentDedupeKey so re-runs upgrade in place.
 *
 * Ollama: tool payloads only + JSON `format` + temperature 0. Entity/charter edges
 * (business_tie / owned_by) require deedPartyCharterMatchGate — not bare surname /
 * bank-alias substrings.
 */
import { createHash } from 'node:crypto';
import { DatabaseSync as DatabaseSyncCtor, type DatabaseSync } from 'node:sqlite';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import {
	buildInstrumentUid,
	hashDeedPageBytes,
	isTruncatedPartyName,
	normalizeCountySlug,
	normalizeInstrumentNumber,
	normalizePartyName,
	type DeedInstrumentInput,
	type DeedPartyInput,
	type DeedPartyRole,
	upsertDeedInstrument,
} from '@/lib/research/profiles/deedInstrumentStore';
import {
	partySideNeedsLiveLookup,
	splitParties,
} from '@/lib/research/profiles/deedOkTxParse';
import {
	classifyDeedLegalKind,
	oklahomaCountyGeoKey,
	parseOkDeedParcels,
	parseTxSubdivisionParcels,
	parseTxSurveyParcels,
	type OkDeedParcel,
	type TxSubdivisionParcelParse,
	type TxSurveyParcelParse,
} from '@/lib/research/profiles/deedLegalKind';
import { okcrLookupInstrument, partitionOkcrParties, type OkcrInstrumentHit } from '@/lib/research/profiles/okcrApi';
import {
	assessTxPublicsearchIndexThinness,
	fetchLiveTxPublicsearchSnapshot,
	isBlankTxBookVolumePage,
	type TxPublicsearchIndexRecord,
	type TxPublicsearchLiveSnapshot,
} from '@/lib/research/profiles/txPublicsearchLive';
import { buildDeedInstrumentDedupeKey, formatDeedHeading,
	normalizeDeedDocType,
	isPlaceholderDeedDocType,
} from '@/lib/research/profiles/deedPlaceInfer';
import { buildDenseDeedSummary } from '@/lib/research/profiles/deedDenseSummary';
import {
	deedLegalExtractInstructions,
	resolveDeedLegalApproach,
} from '@/lib/research/profiles/deedLegalCurated';

export type DeedVerificationState =
	| 'local_only'
	| 'live_verified'
	| 'truncated_remote'
	| 'conflict'
	| 'incomplete'
	| 'quarantine';

export type DeedCompletenessReport = {
	complete: boolean;
	missing: string[];
	truncatedLegal: boolean;
	truncatedParties: boolean;
	stale: boolean;
};

export type LocalDeedRecord = {
	instrumentUid: string;
	state: string;
	county: string;
	instrumentNumber: string | null;
	bookPage: string | null;
	instrumentType: string | null;
	recordedDate: string | null;
	instrumentDate: string | null;
	legalRaw: string | null;
	legalKind: string | null;
	isPartialLegal: boolean;
	sourceUrl: string | null;
	detailFetchedAt: string | null;
	ocrStatus: string | null;
	contentHash: string | null;
	verificationState: DeedVerificationState | null;
	locked: boolean;
	parties: Array<{
		partyRole: string;
		partyNameRaw: string;
		partyNameNorm: string;
		matchedProfileSlug: string | null;
		matchConfidence: number | null;
	}>;
	rawJson: unknown;
};

export type LiveDeedSnapshot = {
	source: 'okcr_api' | 'knowledge_cache' | 'manual' | 'tx_publicsearch_doc' | 'tx_publicsearch_flare' | 'tx_publicsearch_blocked';
	fetchedAt: string;
	contentHash: string;
	sourceUrl: string | null;
	instrumentType: string | null;
	bookPage: string | null;
	recordedDate: string | null;
	legalRaw: string | null;
	parties: DeedPartyInput[];
	raw: unknown;
};

export type DeedConflict = {
	field: string;
	local: string | null;
	live: string | null;
	severity: 'hard' | 'soft';
};

export type DeedParcelRecord = {
	canonicalKey: string | null;
	system: string;
	display: string | null;
	subdivision: string | null;
	block: string | null;
	lot: string | null;
	lotEnd: string | null;
	lotRange: [number, number] | null;
	isContiguousRange: boolean;
	partial: boolean;
	section: number | null;
	township: string | null;
	range: string | null;
	aliquot: string | null;
	acres: number | null;
	payload: Record<string, unknown>;
};

export type DeedVerifyResult = {
	instrumentUid: string;
	verificationState: DeedVerificationState;
	completeness: DeedCompletenessReport;
	local: LocalDeedRecord | null;
	live: LiveDeedSnapshot | null;
	conflicts: DeedConflict[];
	parcels: DeedParcelRecord[];
	wrote: boolean;
	quarantineReason: string | null;
	adjudication: Record<string, unknown> | null;
};

const VERIFICATION_STATES: DeedVerificationState[] = [
	'local_only',
	'live_verified',
	'truncated_remote',
	'conflict',
	'incomplete',
	'quarantine',
];

/** Mid-word / broken legal tails that must trigger re-fetch, not summarization. */
export function isTruncatedLegalRaw(legal: string | null | undefined): boolean {
	const s = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!s) return true;
	if (s.length < 8) return true;
	// Ends mid-token: "Referenc", "SE S", "Partial Contai"
	if (/\b[A-Za-z]{2,}$/i.test(s) && /(?:Referenc|Contai|Subdivi|Additio|Partial\s+Contai|SE\s+S|NW\s+N)$/i.test(s)) {
		return true;
	}
	if (/,\s*$/.test(s)) return true;
	// Unbalanced parentheses
	const opens = (s.match(/\(/g) || []).length;
	const closes = (s.match(/\)/g) || []).length;
	if (opens !== closes) return true;
	// Ends with incomplete Reference tail
	if (/\bReference\s*[-–—:]?\s*$/i.test(s)) return true;
	if (/\bLot:\s*$/i.test(s) || /\bBlock:\s*$/i.test(s)) return true;
	return false;
}

export function assessDeedCompleteness(
	row: Partial<LocalDeedRecord> | null | undefined,
	opts: { maxAgeDays?: number } = {},
): DeedCompletenessReport {
	const missing: string[] = [];
	if (!row) {
		return { complete: false, missing: ['record'], truncatedLegal: true, truncatedParties: true, stale: true };
	}
	const normalizedType = normalizeDeedDocType(row.instrumentType);
	if (!normalizedType || isPlaceholderDeedDocType(row.instrumentType)) missing.push('instrument_type');
	const parties = row.parties || [];
	if (!parties.length) missing.push('parties');
	const truncatedParties = parties.some((p) => isTruncatedPartyName(p.partyNameRaw));
	if (truncatedParties) missing.push('parties_truncated');
	const legal = String(row.legalRaw || '').trim();
	const truncatedLegal = isTruncatedLegalRaw(legal);
	if (!legal) missing.push('legal_raw');
	else if (truncatedLegal) missing.push('legal_raw_truncated');
	const bookPage = String(row.bookPage || '').trim();
	if (!bookPage || isBlankTxBookVolumePage(bookPage)) missing.push('book_page');
	if (!String(row.sourceUrl || '').trim() && !String(row.contentHash || '').trim()) {
		missing.push('source_url_or_hash');
	}
	let stale = false;
	const maxAge = opts.maxAgeDays ?? 45;
	if (row.detailFetchedAt) {
		const t = Date.parse(row.detailFetchedAt);
		if (Number.isFinite(t) && Date.now() - t > maxAge * 86_400_000) stale = true;
	} else {
		stale = true;
	}
	if (stale) missing.push('stale_or_unfetched');
	return {
		complete: missing.length === 0 && !truncatedLegal && !truncatedParties,
		missing,
		truncatedLegal,
		truncatedParties,
		stale,
	};
}


/**
 * Entity & charter gate — require an instrument-level party/charter match before
 * attaching business_tie or owned_by. Rejects bare surname tokens and bank-alias
 * fragments ("Trust Company", "Bank", "N.A.") that are not the full party string.
 */
export function deedPartyCharterMatchGate(opts: {
	profileName: string;
	profileAliases?: string[] | null;
	partyNameRaw: string;
	/** When set, prefer matches only in the context of a concrete instrument id. */
	instrumentNumber?: string | null;
}): { ok: boolean; reason: string | null; matchedAs: 'name' | 'alias' | null } {
	const party = normalizePartyName(opts.partyNameRaw);
	if (!party) return { ok: false, reason: 'empty_party', matchedAs: null };
	// Bare / split bank fragments — never equity or business_tie anchors
	if (
		/^(?:trust company|first state bank|united bank|bank|n\.?a\.?|national association|llc|inc|corp|company|co)$/i.test(
			party,
		)
	) {
		return { ok: false, reason: 'bare_bank_or_capacity_fragment', matchedAs: null };
	}
	const partyTokens = party.split(/\s+/).filter(Boolean);
	if (partyTokens.length === 1 && partyTokens[0]!.length <= 12) {
		// Single short token — surname / brand shard; require multi-token alias hit instead
		const aliases = (opts.profileAliases || [])
			.map((a) => normalizePartyName(a))
			.filter((a) => a.split(/\s+/).filter(Boolean).length >= 2);
		const hit = aliases.find((a) => a === party || a.includes(party));
		if (!hit) return { ok: false, reason: 'bare_surname_or_brand_token', matchedAs: null };
	}
	const profileNorm = normalizePartyName(opts.profileName);
	const candidates = [profileNorm, ...(opts.profileAliases || []).map((a) => normalizePartyName(a))].filter(
		Boolean,
	);
	for (const c of candidates) {
		if (c === party) {
			return {
				ok: true,
				reason: null,
				matchedAs: c === profileNorm ? 'name' : 'alias',
			};
		}
	}
	// Multi-token containment only when party is the longer clerk string and profile is a
	// known multi-token charter (not the reverse — avoids "Bank" ⊂ "First United Bank…").
	const profileToks = profileNorm.split(/\s+/).filter(Boolean);
	if (
		profileToks.length >= 2 &&
		partyTokens.length >= profileToks.length &&
		party.includes(profileNorm)
	) {
		return { ok: true, reason: null, matchedAs: 'name' };
	}
	for (const a of opts.profileAliases || []) {
		const an = normalizePartyName(a);
		const at = an.split(/\s+/).filter(Boolean);
		if (at.length >= 2 && partyTokens.length >= at.length && party.includes(an)) {
			return { ok: true, reason: null, matchedAs: 'alias' };
		}
	}
	return { ok: false, reason: 'no_instrument_level_charter_match', matchedAs: null };
}

function stateCode(state: string | null | undefined): string {
	const s = String(state || '')
		.trim()
		.toUpperCase();
	if (s === 'OKLAHOMA' || s === 'OK') return 'OK';
	if (s === 'TEXAS' || s === 'TX') return 'TX';
	return s.slice(0, 2) || 'OK';
}

function parseRawJson(raw: unknown): unknown {
	if (raw == null) return null;
	if (typeof raw === 'object') return raw;
	try {
		return JSON.parse(String(raw));
	} catch {
		return { raw: String(raw).slice(0, 400) };
	}
}

/** Local SQLite lookup first — primary (county, instrument), secondary book/page / recorded_date. */
export function lookupLocalDeed(opts: {
	state: string;
	county: string;
	instrumentNumber?: string | null;
	bookPage?: string | null;
	recordedDate?: string | null;
	db?: DatabaseSync;
}): LocalDeedRecord | null {
	const db = opts.db || getProfilesDeedsDb();
	const st = stateCode(opts.state);
	const county = String(opts.county || '')
		.replace(/\s+County$/i, '')
		.trim();
	const num = normalizeInstrumentNumber(opts.instrumentNumber, { state: st });
	let row: Record<string, unknown> | undefined;
	if (num) {
		const uid = buildInstrumentUid({ state: st, county, instrumentNumber: num });
		row = db
			.prepare(`SELECT * FROM deed_instruments WHERE instrument_uid = ?`)
			.get(uid) as Record<string, unknown> | undefined;
		if (!row) {
			row = db
				.prepare(
					`SELECT * FROM deed_instruments
           WHERE upper(state) = ? AND lower(replace(county, ' County', '')) = lower(?)
             AND instrument_number = ?
           LIMIT 1`,
				)
				.get(st, county, num) as Record<string, unknown> | undefined;
		}
	}
	if (!row && opts.bookPage) {
		row = db
			.prepare(
				`SELECT * FROM deed_instruments
         WHERE upper(state) = ? AND lower(replace(county, ' County', '')) = lower(?)
           AND book_page = ?
           ${opts.recordedDate ? 'AND recorded_date = ?' : ''}
         LIMIT 1`,
			)
			.get(
				...(opts.recordedDate
					? [st, county, opts.bookPage, opts.recordedDate]
					: [st, county, opts.bookPage]),
			) as Record<string, unknown> | undefined;
	}
	if (!row) return null;

	const instrumentUid = String(row.instrument_uid || '');
	const parties = db
		.prepare(
			`SELECT party_role, party_name_raw, party_name_norm, matched_profile_slug, match_confidence
       FROM deed_parties WHERE instrument_uid = ? ORDER BY id`,
		)
		.all(instrumentUid) as Array<{
		party_role: string;
		party_name_raw: string;
		party_name_norm: string;
		matched_profile_slug: string | null;
		match_confidence: number | null;
	}>;

	const vs = String(row.verification_state || '') as DeedVerificationState;
	return {
		instrumentUid,
		state: String(row.state || st),
		county: String(row.county || county),
		instrumentNumber: row.instrument_number != null ? String(row.instrument_number) : null,
		bookPage: row.book_page != null ? String(row.book_page) : null,
		instrumentType: row.instrument_type != null ? String(row.instrument_type) : null,
		recordedDate: row.recorded_date != null ? String(row.recorded_date) : null,
		instrumentDate: row.instrument_date != null ? String(row.instrument_date) : null,
		legalRaw: row.legal_raw != null ? String(row.legal_raw) : null,
		legalKind: row.legal_kind != null ? String(row.legal_kind) : null,
		isPartialLegal: Number(row.is_partial_legal || 0) === 1,
		sourceUrl: row.source_url != null ? String(row.source_url) : null,
		detailFetchedAt: row.detail_fetched_at != null ? String(row.detail_fetched_at) : null,
		ocrStatus: row.ocr_status != null ? String(row.ocr_status) : null,
		contentHash: row.content_hash != null ? String(row.content_hash) : null,
		verificationState: VERIFICATION_STATES.includes(vs) ? vs : null,
		locked: Number(row.locked || 0) === 1,
		parties: parties.map((p) => ({
			partyRole: p.party_role,
			partyNameRaw: p.party_name_raw,
			partyNameNorm: p.party_name_norm,
			matchedProfileSlug: p.matched_profile_slug,
			matchConfidence: p.match_confidence,
		})),
		rawJson: parseRawJson(row.raw_json),
	};
}

function normType(t: string | null | undefined): string {
	return String(t || '')
		.toUpperCase()
		.replace(/\s+/g, ' ')
		.replace(/RELEASE OF MORTGAGE|RELEASE MORTGAGE/g, 'REL MTG')
		.replace(/PARTIAL RELEASE(?: OF (?:LIEN|MORTGAGE))?/g, 'PAR REL')
		.replace(/WARRANTY DEED/g, 'WD')
		.trim();
}

function normLegal(s: string | null | undefined): string {
	return String(s || '')
		.replace(/\s+/g, ' ')
		.replace(/\s*,?\s*Reference\s*[-–—:]\s*[^;]*/gi, '')
		.trim()
		.toUpperCase();
}

/** Hard conflicts: instrument class, Partial flag, trust/bank name splits. Soft: book/page drift. */
export function compareLocalVsLive(local: LocalDeedRecord, live: LiveDeedSnapshot): DeedConflict[] {
	const out: DeedConflict[] = [];
	const lt = normType(local.instrumentType);
	const rt = normType(live.instrumentType);
	if (lt && rt && lt !== rt) {
		const hardPair =
			(/WD|WARRANTY|DEED/.test(lt) && /REL|RELEASE/.test(rt)) ||
			(/REL|RELEASE/.test(lt) && /WD|WARRANTY/.test(rt)) ||
			(/PAR REL|PARTIAL/.test(lt) !== /PAR REL|PARTIAL/.test(rt) && (/REL/.test(lt) || /REL/.test(rt)));
		out.push({
			field: 'instrument_type',
			local: local.instrumentType,
			live: live.instrumentType,
			severity: hardPair ? 'hard' : 'soft',
		});
	}
	const localPartial = local.isPartialLegal || /\bPARTIAL\b/i.test(local.legalRaw || '');
	const livePartial = /\bPARTIAL\b/i.test(live.legalRaw || '') || /PAR\s*REL|PARTIAL\s+RELEASE/i.test(live.instrumentType || '');
	if (localPartial !== livePartial && (local.legalRaw || live.legalRaw)) {
		out.push({
			field: 'partial_flag',
			local: localPartial ? 'partial' : 'full',
			live: livePartial ? 'partial' : 'full',
			severity: 'hard',
		});
	}
	const ll = normLegal(local.legalRaw);
	const rl = normLegal(live.legalRaw);
	if (ll && rl && ll !== rl && !(ll.includes(rl) || rl.includes(ll))) {
		out.push({
			field: 'legal_raw',
			local: local.legalRaw,
			live: live.legalRaw,
			severity: ll.length > 40 && rl.length > 40 ? 'hard' : 'soft',
		});
	}
	const localNames = new Set(local.parties.map((p) => normalizePartyName(p.partyNameRaw)));
	for (const p of live.parties) {
		const n = normalizePartyName(p.partyNameRaw);
		if (!n) continue;
		// Malformed bank splits: bare "Trust Company" / "First State Bank" when full name exists locally
		if (/^(?:TRUST COMPANY|FIRST STATE BANK|UNITED BANK|BANK)$/i.test(n)) {
			const fuller = [...localNames].some((x) => {
				const xl = x.toLowerCase();
				const nl = n.toLowerCase();
				return (
					xl.includes(nl) &&
					xl !== nl &&
					(xl.includes('united') || xl.includes('first') || xl.includes('trust'))
				);
			});
			if (fuller) {
				out.push({
					field: 'party_name_split',
					local: [...localNames].find((x) => x.includes(n)) || null,
					live: p.partyNameRaw,
					severity: 'hard',
				});
			}
		}
	}
	if (local.bookPage && live.bookPage && local.bookPage.replace(/\s+/g, '') !== live.bookPage.replace(/\s+/g, '')) {
		out.push({
			field: 'book_page',
			local: local.bookPage,
			live: live.bookPage,
			severity: 'soft',
		});
	}
	return out;
}

/** Jurisdiction parcelizers — never mutate legal_raw; emit structured parcel rows. */
export function parcelizeLegal(opts: {
	legalRaw: string | null | undefined;
	state: string;
	county?: string | null;
}): DeedParcelRecord[] {
	const legal = String(opts.legalRaw || '').trim();
	if (!legal) return [];
	const st = stateCode(opts.state);
	const geo = st === 'OK' ? oklahomaCountyGeoKey(opts.county) : null;
	const out: DeedParcelRecord[] = [];

	if (st === 'OK' || /\bS\d{1,2}\s+T\d{1,3}[NS]\s+R\d{1,3}[EW]\b/i.test(legal) || /\bB\d+[A-Z]?\s+L\d+/i.test(legal)) {
		const parsed: OkDeedParcel[] = parseOkDeedParcels(legal, { countyGeoKey: geo });
		for (const p of parsed) {
			if (p.system === 'plat') {
				out.push({
					canonicalKey: p.canonicalKey,
					system: 'plat',
					display: p.display,
					subdivision: p.subdivision,
					block: p.block,
					lot: p.lot,
					lotEnd: p.lotEnd,
					lotRange:
						p.isContiguousRange && p.rangeStart != null && p.rangeEnd != null
							? [p.rangeStart, p.rangeEnd]
							: null,
					isContiguousRange: p.isContiguousRange,
					partial: p.partial,
					section: null,
					township: null,
					range: null,
					aliquot: null,
					acres: null,
					payload: { ...p },
				});
			} else {
				const acresKey =
					p.acres != null && Number.isFinite(p.acres)
						? `:${String(p.acres).replace(/\./g, '_')}ac`
						: '';
				out.push({
					canonicalKey: p.canonicalKey ? `${p.canonicalKey}${acresKey}` : null,
					system: 'plss',
					display: p.display,
					subdivision: null,
					block: null,
					lot: null,
					lotEnd: null,
					lotRange: null,
					isContiguousRange: false,
					partial: p.partial,
					section: p.section,
					township: p.township,
					range: p.range,
					aliquot: p.aliquot,
					acres: p.acres,
					payload: { ...p },
				});
			}
		}
	}

	if (st === 'TX' || /Subdivision\s*:/i.test(legal)) {
		const txs: TxSubdivisionParcelParse[] = parseTxSubdivisionParcels(legal);
		for (const p of txs) {
			out.push({
				canonicalKey: p.canonicalKey,
				system: 'tx_subdivision',
				display: p.display,
				subdivision: p.subdivision,
				block: p.block,
				lot: p.lot,
				lotEnd: null,
				lotRange: null,
				isContiguousRange: false,
				partial: /\bPARTIAL\b/i.test(legal),
				section: null,
				township: null,
				range: null,
				aliquot: null,
				acres: null,
				payload: { ...p },
			});
		}
	}

	// TX survey (Grayson / Denton PublicSearch "Survey- Name:") when subdiv did not match
	if (
		!out.some((p) => p.system === 'tx_subdivision') &&
		(st === 'TX' || /Survey-\s*Name\s*:/i.test(legal) || (/\bSURVEY\b/i.test(legal) && !/\bLOT\b/i.test(legal)))
	) {
		const surs: TxSurveyParcelParse[] = parseTxSurveyParcels(legal);
		for (const p of surs) {
			out.push({
				canonicalKey: p.canonicalKey,
				system: 'tx_survey',
				display: p.display,
				subdivision: p.surveyName,
				block: null,
				lot: null,
				lotEnd: null,
				lotRange: null,
				isContiguousRange: false,
				partial: p.acresPartial || /\bPARTIAL\b|\bPT\b/i.test(legal),
				section: null,
				township: null,
				range: null,
				aliquot: null,
				acres: p.acres,
				payload: { ...p },
			});
		}
	}
	const approach = resolveDeedLegalApproach({
		state: st,
		county: opts.county,
		legalRaw: legal,
		kind: out[0]?.system === 'tx_survey' ? 'tx_survey' : out[0]?.system === 'tx_subdivision' ? 'tx_subdivision' : out[0]?.system === 'plss' ? 'ok_plss' : out[0]?.system === 'plat' ? 'ok_platted_lot' : null,
	});
	if (approach) {
		for (const p of out) {
			p.payload = { ...p.payload, approach_id: approach.id };
		}
	}
	return out;
}

function hitToSnapshot(hit: OkcrInstrumentHit, source: LiveDeedSnapshot['source']): LiveDeedSnapshot {
	const parts = partitionOkcrParties(hit.parties || []);
	const parties: DeedPartyInput[] = [];
	for (const g of parts.grantors) parties.push({ partyRole: 'GRANTOR', partyNameRaw: g });
	for (const g of parts.grantees) parties.push({ partyRole: 'GRANTEE', partyNameRaw: g });
	if (!parts.grantors.length && hit.grantor) {
		parties.push({ partyRole: 'GRANTOR', partyNameRaw: String(hit.grantor) });
	}
	if (!parts.grantees.length && hit.grantee) {
		parties.push({ partyRole: 'GRANTEE', partyNameRaw: String(hit.grantee) });
	}
	const legal = String(hit.legal || hit.legal_description || '').trim() || null;
	const book =
		hit.book && hit.page
			? `Book ${hit.book}, Pages ${hit.page}${hit.pages && hit.pages !== hit.page ? `-${hit.pages}` : ''}`
			: hit.book
				? `Book ${hit.book}`
				: null;
	const sourceUrl = String(hit.detail_url || hit.url || '').trim() || null;
	const rawStr = JSON.stringify(hit);
	return {
		source,
		fetchedAt: new Date().toISOString(),
		contentHash: createHash('sha256').update(rawStr).digest('hex'),
		sourceUrl,
		instrumentType: hit.type ? String(hit.type) : null,
		bookPage: book,
		recordedDate: hit.recorded_date ? String(hit.recorded_date) : hit.indexed_date ? String(hit.indexed_date) : null,
		legalRaw: legal,
		parties,
		raw: hit,
	};
}

/** Knowledge.sqlite OKCR detail cache — mid-tier before live API when present. */
export function lookupKnowledgeOkcrSnapshot(opts: {
	county: string;
	instrumentNumber: string;
	knowledgeDbPath?: string;
}): LiveDeedSnapshot | null {
	const countySlug = normalizeCountySlug(opts.county);
	const num = normalizeInstrumentNumber(opts.instrumentNumber, { state: 'OK' });
	if (!num) return null;
	const bare = num.replace(/^I-/i, '');
	const path =
		opts.knowledgeDbPath ||
		'/home/techno/Dev/webDev/ai-research-tool/.data/knowledge/knowledge.sqlite';
	let kdb: DatabaseSync;
	try {
		kdb = new DatabaseSyncCtor(path, { readonly: true });
	} catch {
		return null;
	}
	try {
		// Keep short — large knowledge DB; prefer exact OKCR detail URL prefixes.
		kdb.exec('PRAGMA busy_timeout=8000');
		const prefixes = [
			`https://okcountyrecords.com/detail/${countySlug}/${bare}`,
			`http://okcountyrecords.com/detail/${countySlug}/${bare}`,
		];
		let row: { url?: string; raw_text?: string } | undefined;
		for (const prefix of prefixes) {
			row = kdb
				.prepare(
					`SELECT url, raw_text FROM documents
           WHERE url = ? OR url LIKE ?
           ORDER BY length(raw_text) DESC
           LIMIT 1`,
				)
				.get(prefix, `${prefix}/%`) as { url?: string; raw_text?: string } | undefined;
			if (row?.raw_text) break;
		}
		if (!row?.raw_text) return null;
		const text = String(row.raw_text);
		const type = text.match(/^- Type:\s*(.+)$/m)?.[1]?.trim() || null;
		const legal = text.match(/^- Legal:\s*(.+)$/m)?.[1]?.trim() || null;
		const book = text.match(/^- Book:\s*(.+)$/m)?.[1]?.trim();
		const pages = text.match(/^- Pages:\s*(.+)$/m)?.[1]?.trim();
		const recorded = text.match(/^- Recorded:\s*(.+)$/m)?.[1]?.trim() || null;
		const grantor = text.match(/^- Grantor:\s*(.+)$/m)?.[1]?.trim();
		const grantee = text.match(/^- Grantee:\s*(.+)$/m)?.[1]?.trim();
		const parties: DeedPartyInput[] = [];
		const pushSide = (raw: string | undefined, role: 'GRANTOR' | 'GRANTEE') => {
			if (!raw) return;
			const parsed = splitParties(raw, 'OK');
			if (parsed.length) {
				for (const p of parsed) {
					if (p.kind === 'truncated_marker' || p.raw) {
						parties.push({ partyRole: role, partyNameRaw: p.raw });
					}
				}
				return;
			}
			for (const seg of raw.split(/;+/)) {
				const n = seg.trim();
				if (n) parties.push({ partyRole: role, partyNameRaw: n });
			}
		};
		pushSide(grantor, 'GRANTOR');
		pushSide(grantee, 'GRANTEE');
		const bookPage = book ? `Book ${book}${pages ? `, Pages ${pages}` : ''}` : null;
		const rawStr = text;
		return {
			source: 'knowledge_cache',
			fetchedAt: new Date().toISOString(),
			contentHash: createHash('sha256').update(rawStr).digest('hex'),
			sourceUrl: row.url || null,
			instrumentType: type,
			bookPage,
			recordedDate: recorded,
			legalRaw: legal,
			parties,
			raw: { url: row.url, raw_text: text.slice(0, 4000) },
		};
	} finally {
		try {
			kdb.close();
		} catch {
			/* ignore */
		}
	}
}


function txLiveSnapshotToLive(snap: TxPublicsearchLiveSnapshot): LiveDeedSnapshot {
	return {
		source: snap.source,
		fetchedAt: snap.fetchedAt,
		contentHash: snap.contentHash,
		sourceUrl: snap.sourceUrl,
		instrumentType: snap.instrumentType,
		bookPage: snap.bookPage,
		recordedDate: snap.recordedDate,
		legalRaw: snap.legalRaw,
		parties: snap.parties,
		raw: {
			...(typeof snap.raw === 'object' && snap.raw ? (snap.raw as Record<string, unknown>) : { value: snap.raw }),
			clerkPdf: snap.clerkPdf,
			relatedInstrument: snap.relatedInstrument,
			instrumentDate: snap.instrumentDate,
			pageCount: snap.pageCount,
		},
	};
}

export async function fetchLiveOkcrSnapshot(opts: {
	county: string;
	instrumentNumber: string;
	fetchImpl?: typeof fetch;
}): Promise<LiveDeedSnapshot | null> {
	const res = await okcrLookupInstrument(opts.county, opts.instrumentNumber, {
		fetchImpl: opts.fetchImpl,
	});
	if (!res.ok || !res.items.length) return null;
	const want = normalizeInstrumentNumber(opts.instrumentNumber, { state: 'OK' });
	const hit =
		res.items.find((h) => normalizeInstrumentNumber(h.instrument_number, { state: 'OK' }) === want) ||
		res.items[0]!;
	return hitToSnapshot(hit, 'okcr_api');
}

/** JSON schema for Ollama format= — adjudicate fields from tool payloads only. */
export const DEED_ADJUDICATION_SCHEMA = {
	type: 'object',
	properties: {
		instrument_type: { type: ['string', 'null'] },
		grantors: { type: 'array', items: { type: 'string' } },
		grantees: { type: 'array', items: { type: 'string' } },
		nominee_flags: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					party: { type: 'string' },
					role: { type: 'string' },
					nominee: { type: 'boolean' },
				},
				required: ['party', 'nominee'],
			},
		},
		legal_raw_choice: { type: 'string', enum: ['local', 'live', 'merge_note', 'conflict'] },
		legal_raw: { type: ['string', 'null'] },
		book_page: { type: ['string', 'null'] },
		release_scope: { type: ['string', 'null'], enum: ['full_or_stated', 'partial', null] },
		conflicts: { type: 'array', items: { type: 'string' } },
		confidence: { type: 'number' },
		notes: { type: 'string' },
	},
	required: ['instrument_type', 'grantors', 'grantees', 'legal_raw_choice', 'confidence'],
} as const;

export async function adjudicateDeedFieldsWithOllama(opts: {
	local: LocalDeedRecord | null;
	live: LiveDeedSnapshot;
	conflicts: DeedConflict[];
	model?: string;
	ollamaChat?: (args: {
		model: string;
		messages: Array<{ role: string; content: string }>;
		format?: unknown;
		ollamaOptions?: Record<string, unknown>;
		optionMode?: string;
	}) => Promise<{ content?: string }>;
}): Promise<Record<string, unknown> | null> {
	if (!opts.ollamaChat) return null;
	const model = opts.model || process.env.RESEARCH_EXTRACT_MODEL || 'ornith:latest';
	const payload = {
		local: opts.local
			? {
					instrument_type: opts.local.instrumentType,
					legal_raw: opts.local.legalRaw,
					book_page: opts.local.bookPage,
					parties: opts.local.parties,
					locked: opts.local.locked,
				}
			: null,
		live: {
			source: opts.live.source,
			instrument_type: opts.live.instrumentType,
			legal_raw: opts.live.legalRaw,
			book_page: opts.live.bookPage,
			parties: opts.live.parties,
			source_url: opts.live.sourceUrl,
		},
		conflicts: opts.conflicts,
	};
	const approach = resolveDeedLegalApproach({
		state: opts.local?.state || undefined,
		county: opts.local?.county || undefined,
		legalRaw: opts.live.legalRaw || opts.local?.legalRaw || undefined,
		kind: opts.local?.legalKind || undefined,
	});
	const legalHint = deedLegalExtractInstructions(approach);
	const system = `You are a deed field adjudicator. You ONLY choose among values present in the JSON tool payloads.
Never invent instrument numbers, parties, legal descriptions, book/page, parcel keys, or URLs.
Never emit placeholder instrument_type values like "Instrument", "Filing", "Document", or "Record" — use the real clerk type (REL, PAR REL, MTG, RELEASE, DEED OF TRUST, …) or null when unknown.
Application code owns SQLite lookup, live fetch, completeness, and parcel splitting — you adjudicate fields only.
If local is locked and conflicts are hard, set legal_raw_choice to "conflict" and list conflicts.
Prefer the longer non-truncated legal_raw. If legal ends mid-word (Referenc/Contai/Subdivi) or lacks closing parentheses, prefer re-fetch (legal_raw_choice conflict) over summarizing a partial string.
Mark MERS as nominee when present. Never treat bare "Trust Company" / "First State Bank" as a separate co-party when a fuller bank name is present.
Strip clerk labels "Survey- Name:" / "Subdivision- Name:" from display notes; keep legal_raw verbatim for audit.
${legalHint}
Output JSON only matching the schema.`;
	try {
		const res = await opts.ollamaChat({
			model,
			messages: [
				{ role: 'system', content: system },
				{ role: 'user', content: JSON.stringify(payload) },
			],
			format: DEED_ADJUDICATION_SCHEMA,
			optionMode: 'extract',
			ollamaOptions: { temperature: 0, num_predict: 1200 },
		});
		const text = String(res?.content || '').trim();
		if (!text) return null;
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		return null;
	}
}

function replaceDeedParcels(
	db: DatabaseSync,
	instrumentUid: string,
	parcels: DeedParcelRecord[],
): void {
	db.prepare(`DELETE FROM deed_parcels WHERE instrument_uid = ?`).run(instrumentUid);
	const ins = db.prepare(
		`INSERT INTO deed_parcels (
      instrument_uid, canonical_key, system, display, subdivision, block, lot, lot_end,
      lot_range_json, is_contiguous_range, is_partial, section_num, township, range_dir,
      aliquot, acres, payload_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const p of parcels) {
		ins.run(
			instrumentUid,
			p.canonicalKey,
			p.system,
			p.display,
			p.subdivision,
			p.block,
			p.lot,
			p.lotEnd,
			p.lotRange ? JSON.stringify(p.lotRange) : null,
			p.isContiguousRange ? 1 : 0,
			p.partial ? 1 : 0,
			p.section != null ? String(p.section) : null,
			p.township,
			p.range,
			p.aliquot,
			p.acres,
			JSON.stringify(p.payload || {}),
		);
	}
}

function insertDeedSource(
	db: DatabaseSync,
	opts: {
		instrumentUid: string;
		sourceKind: string;
		sourceUrl: string | null;
		contentHash: string | null;
		fetchedAt: string;
		rawJson: unknown;
		verificationState: DeedVerificationState;
	},
): void {
	db.prepare(
		`INSERT INTO deed_sources (instrument_uid, source_kind, source_url, content_hash, fetched_at, raw_json, verification_state)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).run(
		opts.instrumentUid,
		opts.sourceKind,
		opts.sourceUrl,
		opts.contentHash,
		opts.fetchedAt,
		opts.rawJson == null ? null : JSON.stringify(opts.rawJson),
		opts.verificationState,
	);
}

/** Atomic upsert of instrument + parties + parcels + source row; sets verification_state. */
export function persistVerifiedDeed(opts: {
	state: string;
	county: string;
	instrumentNumber: string;
	instrument: DeedInstrumentInput;
	parties: DeedPartyInput[];
	parcels: DeedParcelRecord[];
	verificationState: DeedVerificationState;
	contentHash?: string | null;
	sourceKind?: string;
	liveRaw?: unknown;
	locked?: boolean;
	db?: DatabaseSync;
}): { instrumentUid: string; wrote: boolean } {
	const db = opts.db || getProfilesDeedsDb();
	db.exec('BEGIN IMMEDIATE');
	try {
		const { instrumentUid } = upsertDeedInstrument(
			{
				...opts.instrument,
				state: opts.state,
				county: opts.county,
				instrumentNumber: opts.instrumentNumber,
			},
			{ db, parties: opts.parties, replaceParties: opts.parties.length > 0 },
		);
		db.prepare(
			`UPDATE deed_instruments SET
         verification_state = ?,
         content_hash = COALESCE(?, content_hash),
         locked = CASE WHEN ? THEN 1 ELSE locked END,
         updated_at = ?
       WHERE instrument_uid = ?`,
		).run(
			opts.verificationState,
			opts.contentHash || null,
			opts.locked ? 1 : 0,
			new Date().toISOString(),
			instrumentUid,
		);
		replaceDeedParcels(db, instrumentUid, opts.parcels);
		insertDeedSource(db, {
			instrumentUid,
			sourceKind: opts.sourceKind || 'verify_read_through',
			sourceUrl: opts.instrument.sourceUrl || null,
			contentHash: opts.contentHash || null,
			fetchedAt: opts.instrument.detailFetchedAt || new Date().toISOString(),
			rawJson: opts.liveRaw ?? null,
			verificationState: opts.verificationState,
		});
		db.exec('COMMIT');
		return { instrumentUid, wrote: true };
	} catch (e) {
		try {
			db.exec('ROLLBACK');
		} catch {
			/* ignore */
		}
		throw e;
	}
}

/**
 * Idempotent timeline sync from canonical instrument — upgrades in place via
 * buildDeedInstrumentDedupeKey / upsert path (caller supplies profile write).
 */
export function buildVerifiedTimelinePin(opts: {
	state: string;
	county: string;
	instrumentNumber: string;
	instrumentType: string | null;
	partyRole: 'grantor' | 'grantee';
	recordedDate: string | null;
	grantors: string[];
	grantees: string[];
	legalRaw: string | null;
	bookPage: string | null;
	sourceUrl: string | null;
	verificationState: DeedVerificationState;
	parcels: DeedParcelRecord[];
}): {
	dedupeKey: string;
	title: string;
	summary: string;
	eventDate: string | null;
	metadata: Record<string, unknown>;
} {
	const st = stateCode(opts.state);
	const stateName = st === 'OK' ? 'Oklahoma' : st === 'TX' ? 'Texas' : st;
	const county = String(opts.county || '').replace(/\s+County$/i, '').trim() + ' County';
	const title = formatDeedHeading({
		stateCode: st,
		state: stateName,
		county,
		docType: opts.instrumentType || undefined,
		instrument: opts.instrumentNumber,
		partyRole: opts.partyRole === 'grantor' ? 'Grantor' : 'Grantee',
	});
	const summary = buildDenseDeedSummary({
		docType: opts.instrumentType || undefined,
		grantors: opts.grantors.join('; ') || undefined,
		grantees: opts.grantees.join('; ') || undefined,
		recorded: opts.recordedDate || undefined,
		book: opts.bookPage || undefined,
		legal: opts.legalRaw || undefined,
		detailUrl: opts.sourceUrl || undefined,
	});
	const dedupeKey = buildDeedInstrumentDedupeKey({
		stateCode: st,
		county,
		instrument: opts.instrumentNumber,
		partyRole: opts.partyRole,
	});
	return {
		dedupeKey,
		title,
		summary,
		eventDate: (() => {
			const raw = String(opts.recordedDate || "").trim();
			if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
			const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
			if (m) return `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
			return raw || null;
		})(),
		metadata: {
			state: stateName,
			stateCode: st,
			county,
			instrument: opts.instrumentNumber,
			docType: opts.instrumentType,
			legal: opts.legalRaw,
			legalKind: classifyDeedLegalKind({
				state: st,
				county,
				legalRaw: opts.legalRaw,
				instrumentType: opts.instrumentType,
			}),
			parcels: opts.parcels.map((p) => p.payload),
			verificationState: opts.verificationState,
			sourceUrl: opts.sourceUrl,
		},
	};
}

export type DeedOllamaChatFn = NonNullable<
	Parameters<typeof adjudicateDeedFieldsWithOllama>[0]['ollamaChat']
>;

export type VerifyDeedReadThroughOptions = {
	state: string;
	county: string;
	instrumentNumber: string;
	bookPage?: string | null;
	recordedDate?: string | null;
	/** Skip live network; knowledge cache only. */
	offline?: boolean;
	/** Skip knowledge.sqlite mid-tier (slow without url index). */
	skipKnowledge?: boolean;
	/** Persist upgrades when verification succeeds. */
	apply?: boolean;
	/** Treat local curated lock as blocking overwrite. */
	respectLock?: boolean;
	db?: DatabaseSync;
	fetchImpl?: typeof fetch;
	ollamaChat?: DeedOllamaChatFn;
	model?: string;
};

/**
 * Main orchestrator: SQLite → completeness → live/knowledge → conflict fence →
 * optional Ollama adjudication → parcelize → atomic persist.
 */
export async function verifyDeedReadThrough(
	opts: VerifyDeedReadThroughOptions,
): Promise<DeedVerifyResult> {
	const db = opts.db || getProfilesDeedsDb();
	const st = stateCode(opts.state);
	const county = String(opts.county || '')
		.replace(/\s+County$/i, '')
		.trim();
	const instrumentNumber =
		normalizeInstrumentNumber(opts.instrumentNumber, { state: st }) || String(opts.instrumentNumber);

	const local = lookupLocalDeed({
		state: st,
		county,
		instrumentNumber,
		bookPage: opts.bookPage,
		recordedDate: opts.recordedDate,
		db,
	});
	const completeness = assessDeedCompleteness(local);

	let live: LiveDeedSnapshot | null = null;
	const needsLive =
		!completeness.complete ||
		completeness.stale ||
		completeness.truncatedLegal ||
		completeness.truncatedParties;
	if (needsLive) {
		if (!opts.skipKnowledge) {
			try {
				live = lookupKnowledgeOkcrSnapshot({ county, instrumentNumber });
			} catch {
				live = null;
			}
		}
		const livePartiesTrunc =
			Boolean(live?.parties?.some((p) => isTruncatedPartyName(p.partyNameRaw))) ||
			Boolean(live?.parties?.some((p) => partySideNeedsLiveLookup(p.partyNameRaw)));
		if (
			(!live || isTruncatedLegalRaw(live.legalRaw) || livePartiesTrunc) &&
			!opts.offline &&
			st === 'OK'
		) {
			try {
				const remote = await fetchLiveOkcrSnapshot({
					county,
					instrumentNumber,
					fetchImpl: opts.fetchImpl,
				});
				if (remote) live = remote;
			} catch {
				/* keep knowledge/local */
			}
		}
		// TX PublicSearch JSONL is metadata-only — when thin/incomplete, hit clerk /doc/{id}.
		if (st === 'TX' && !opts.offline && (!live || live.source === 'manual')) {
			try {
				const rawLocal = (local?.rawJson && typeof local.rawJson === 'object'
					? (local.rawJson as Record<string, unknown>)
					: null);
				const indexRec = (rawLocal?.publicsearchIndex || rawLocal?.indexRecord || rawLocal) as
					| TxPublicsearchIndexRecord
					| null;
				const thin = assessTxPublicsearchIndexThinness(
					indexRec && typeof indexRec === 'object' ? indexRec : {
						docNumber: instrumentNumber,
						docType: local?.instrumentType,
						bookVolumePage: local?.bookPage,
						instrumentDate: local?.instrumentDate,
						legalDescription: local?.legalRaw ? [local.legalRaw] : [],
						id: null,
					},
				);
				if (thin.thin || !completeness.complete) {
					const host =
						String((rawLocal as any)?.host || (rawLocal as any)?.publicsearchHost || '').trim() ||
						(String(county).toLowerCase().includes('dallas')
							? 'dallas.tx.publicsearch.us'
							: `${String(county).toLowerCase().replace(/\s+county$/i, '').replace(/[^a-z0-9]+/g, '')}.tx.publicsearch.us`);
					const txLive = await fetchLiveTxPublicsearchSnapshot({
						host,
						portalId: thin.portalId,
						docNumber: instrumentNumber,
						indexRecord: indexRec && typeof indexRec === 'object' ? indexRec : null,
						fetchImpl: opts.fetchImpl,
						offline: opts.offline,
					});
					if (txLive) {
						live = txLiveSnapshotToLive(txLive);
					}
				}
			} catch {
				/* keep local */
			}
		}
	}

	const conflicts = local && live ? compareLocalVsLive(local, live) : [];
	const hardConflicts = conflicts.filter((c) => c.severity === 'hard');
	const respectLock = opts.respectLock !== false;
	const lockedBlock = Boolean(local?.locked && respectLock && hardConflicts.length);

	let adjudication: Record<string, unknown> | null = null;
	if (live && opts.ollamaChat && (conflicts.length || !completeness.complete)) {
		adjudication = await adjudicateDeedFieldsWithOllama({
			local,
			live,
			conflicts,
			model: opts.model,
			ollamaChat: opts.ollamaChat,
		});
	}

	let verificationState: DeedVerificationState = 'local_only';
	let quarantineReason: string | null = null;

	if (lockedBlock) {
		verificationState = 'quarantine';
		quarantineReason = `locked_local_conflicts:${hardConflicts.map((c) => c.field).join(',')}`;
	} else if (hardConflicts.length && local) {
		verificationState = 'conflict';
		quarantineReason = hardConflicts.map((c) => c.field).join(',');
	} else if (live && isTruncatedLegalRaw(live.legalRaw) && (!local?.legalRaw || isTruncatedLegalRaw(local.legalRaw))) {
		verificationState = 'truncated_remote';
	} else if (live && !isTruncatedLegalRaw(live.legalRaw)) {
		verificationState = 'live_verified';
	} else if (local && completeness.complete) {
		verificationState = 'local_only';
	} else {
		verificationState = 'incomplete';
	}
	// TX clerk CF / thin index with no live Summary stays incomplete (not local_only).
	if (
		st === 'TX' &&
		live &&
		(live.source === 'tx_publicsearch_blocked' ||
			(live.raw && typeof live.raw === 'object' && (live.raw as any).clerkPdf === 'pending_cloudflare'))
	) {
		verificationState = 'incomplete';
	}

	if (adjudication && String(adjudication.legal_raw_choice || '') === 'conflict') {
		verificationState = 'conflict';
		quarantineReason = Array.isArray(adjudication.conflicts)
			? (adjudication.conflicts as string[]).join(';')
			: quarantineReason || 'ollama_conflict';
	}

	const mergedLegal =
		(adjudication && adjudication.legal_raw_choice === 'live'
			? String(adjudication.legal_raw || live?.legalRaw || '')
			: null) ||
		(live && !isTruncatedLegalRaw(live.legalRaw) ? live.legalRaw : null) ||
		local?.legalRaw ||
		live?.legalRaw ||
		null;

	const parcels = parcelizeLegal({ legalRaw: mergedLegal, state: st, county });

	const mergedType =
		(adjudication?.instrument_type as string | null | undefined) ||
		live?.instrumentType ||
		local?.instrumentType ||
		null;
	const mergedParties: DeedPartyInput[] =
		live?.parties?.length ? live.parties : local?.parties?.map((p) => ({
			partyRole: p.partyRole as DeedPartyRole,
			partyNameRaw: p.partyNameRaw,
			matchedProfileSlug: p.matchedProfileSlug,
			matchConfidence: p.matchConfidence,
		})) || [];

	let wrote = false;
	let instrumentUid =
		local?.instrumentUid ||
		buildInstrumentUid({ state: st, county, instrumentNumber });

	const canWrite =
		Boolean(opts.apply) &&
		verificationState !== 'quarantine' &&
		verificationState !== 'conflict' &&
		(Boolean(mergedLegal) || mergedParties.length > 0);

	if (canWrite) {
		const persisted = persistVerifiedDeed({
			state: st,
			county,
			instrumentNumber,
			db,
			verificationState,
			contentHash: live?.contentHash || local?.contentHash || null,
			sourceKind: live?.source || 'local',
			liveRaw: live?.raw ?? null,
			parties: mergedParties,
			parcels,
			instrument: {
				state: st,
				county,
				instrumentNumber,
				bookPage: live?.bookPage || local?.bookPage || opts.bookPage || null,
				instrumentType: mergedType,
				recordedDate: live?.recordedDate || local?.recordedDate || opts.recordedDate || null,
				legalRaw: mergedLegal,
				sourceUrl: live?.sourceUrl || local?.sourceUrl || null,
				detailFetchedAt: live?.fetchedAt || local?.detailFetchedAt || null,
				ocrStatus:
					verificationState === 'live_verified'
						? 'text_only'
						: verificationState === 'truncated_remote'
							? 'needs_review'
							: undefined,
				rawJson: {
					verificationState,
					conflicts,
					adjudication,
					liveSource: live?.source || null,
				},
			},
		});
		instrumentUid = persisted.instrumentUid;
		wrote = persisted.wrote;
	} else if (opts.apply && (verificationState === 'quarantine' || verificationState === 'conflict') && local) {
		// Stamp quarantine without overwriting locked fields
		db.prepare(
			`UPDATE deed_instruments SET verification_state = ?, updated_at = ?, ocr_status = 'needs_review'
       WHERE instrument_uid = ?`,
		).run(verificationState, new Date().toISOString(), local.instrumentUid);
		insertDeedSource(db, {
			instrumentUid: local.instrumentUid,
			sourceKind: live?.source || 'conflict',
			sourceUrl: live?.sourceUrl || local.sourceUrl,
			contentHash: live?.contentHash || null,
			fetchedAt: live?.fetchedAt || new Date().toISOString(),
			rawJson: { conflicts, adjudication, quarantineReason },
			verificationState,
		});
		wrote = true;
	}

	return {
		instrumentUid,
		verificationState,
		completeness,
		local,
		live,
		conflicts,
		parcels,
		wrote,
		quarantineReason,
		adjudication,
	};
}

export { hashDeedPageBytes };
