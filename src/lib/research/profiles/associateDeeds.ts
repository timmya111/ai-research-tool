/**
 * Associate county deed / OKCR knowledge documents to entity profiles when
 * Grantor/Grantee (or Dallas party) script names exactly match a profile name
 * or a strict name-like alias (normalized) — including under-title **other names**.
 *
 * Safe by design: exact normalized name / other_name / former_name / legal_name only —
 * no fuzzy absorb. Short ambiguous kinds (slug, acronym, ticker, crd) are excluded.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { filterBeaDeedHits } from '@/lib/research/profiles/bankOfEastAsiaDeedCanon';
import { preferBnyMellonTrustAmongHits } from '@/lib/research/profiles/bnyMellonTrustDeedCanon';
import {
	CHASE_BANK_BRAND_SLUG,
	JPMORGAN_CHASE_BANK_NA_SLUG,
	isChaseNaDeedPartyName,
	preferChaseNaAmongHits,
} from '@/lib/research/profiles/chaseBankDeedCanon';
import { preferCommunityStateBankAmongHits } from '@/lib/research/profiles/communityStateBankDeedCanon';
import { preferPrattWhitneyAmongHits } from '@/lib/research/profiles/prattWhitneyDeedCanon';
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	MAX_DEED_COPARTY_CLIQUE,
	collapseTruncatedDeedPartyNames,
	extractDeedInstrumentId,
	isOklahomaCountyMultiGrantorBoilerplate,
	isWeakDeedDocKey,
} from '@/lib/research/profiles/landDeedLinkGuards';
import { buildDenseDeedSummary } from '@/lib/research/profiles/deedDenseSummary';
import { normalizeDeedDocType } from '@/lib/research/profiles/deedPlaceInfer';
import {
	expandUsStateName,
	formatDeedHeading,
	formatDeedPlacePrefix,
} from '@/lib/research/profiles/deedSummaryPins';
import { normalizeIsoDate, normalizeText } from '@/lib/research/profiles/normalize';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import { upsertTimelineEntry } from '@/lib/research/profiles/store';

const PARTY_LINE_RE =
	/^-\s*(Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*(.+)$/gim;

/** Alias kinds allowed as strict deed party keys (exact normalized equality). */
const DEED_MATCH_ALIAS_KINDS = new Set([
	'name',
	'other_name',
	'former_name',
	'formerly',
	'aka',
	'legal_name',
]);

/** Alias kinds that must never drive deed association (too short / not a party name). */
const DEED_MATCH_ALIAS_EXCLUDE = new Set(['slug', 'acronym', 'ticker', 'crd']);

/** name_kind values excluded from deed ER blocking keys (OCR quarantine). */
const DEED_MATCH_NAME_KIND_EXCLUDE = new Set(['typo_quarantined']);

/**
 * Generic single-word / boilerplate party strings that appear in county deed indexes
 * (e.g., Grantee: "PUBLIC", Grantor: "USA", "INTEGRITY") and must never match corporate aliases.
 */
const DEED_GENERIC_NAME_SKIP = new Set([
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
	'trust co',
	'trust company',
	'bank',
	'company',
	'co',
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
	// OKCR comma-uninverted bare banks (no city/charter) — never fuzzy-match
	'industrial bank',
	'commercial bank',
	'national bank',
	'national bank of',
	'bank of national',
	'federal bank',
	'community bank',
	'merchants bank',
	'peoples bank',
	'farmers bank',
	'citizens bank',
	'security bank',
	'central bank',
	'union bank',
	'first bank',
	'1st bank',
	'2nd bank',
	'second bank',
	'3rd bank',
	'third bank',
	'state bank',
	'american bank',
	// US county / bare brand tokens — never match alone (e.g. Noble County ≠ SET:NOBLE)
	'noble',
]);

export type AssociateDeedsOptions = {
	/** Only documents updated at/after this ISO timestamp. */
	sinceIso?: string;
	/** Max documents to scan this run. */
	limit?: number;
	/** Restrict to knowledge project name substring (e.g. "Pawnee", "Dallas"). */
	projectNameIncludes?: string;
	dryRun?: boolean;
	/**
	 * When set, only these profile ids are indexed for Grantor/Grantee name match.
	 * Use for overnight strong-ID bank/person batches so thin name-only stubs cannot absorb deeds.
	 */
	profileIdAllowlist?: Iterable<string> | null;
};

export type AssociateDeedsReport = {
	documentsScanned: number;
	partiesParsed: number;
	matches: number;
	timelineWrites: number;
	linkWrites: number;
	/** Always 0 — okcr_instrument URL identifiers are no longer written. */
	identifierWrites: number;
	unmatchedParties: number;
	/**
	 * Profile ids that received a verified name-match timeline write this run
	 * (after bare-acronym / multi-hit gates). Used by hydrate post-step Overview upgrade.
	 */
	touchedProfileIds: string[];
	/** Instrument numbers written this run (OKCR I-* or TX numeric). */
	touchedInstruments: string[];
};

function emptyAssociateReport(): AssociateDeedsReport {
	return {
		documentsScanned: 0,
		partiesParsed: 0,
		matches: 0,
		timelineWrites: 0,
		linkWrites: 0,
		identifierWrites: 0,
		unmatchedParties: 0,
		touchedProfileIds: [],
		touchedInstruments: [],
	};
}

function noteTouched(
	report: AssociateDeedsReport,
	profileId: string,
	instrument: string | null | undefined,
	sets: { profiles: Set<string>; instruments: Set<string> },
) {
	sets.profiles.add(profileId);
	const inst = String(instrument || '').trim();
	if (inst) sets.instruments.add(inst);
}

function finalizeTouched(
	report: AssociateDeedsReport,
	sets: { profiles: Set<string>; instruments: Set<string> },
) {
	report.touchedProfileIds = [...sets.profiles];
	report.touchedInstruments = [...sets.instruments];
}

type MatchedDeedParty = {
	profileId: string;
	role: string;
	name: string;
};

type DeedLinkMeta = {
	county: string;
	docType: string;
	instrument: string;
	recordedIso: string | null;
	book?: string;
	pages?: string;
	legal?: string;
	grantors?: string;
	grantees?: string;
	docKey: string;
};

function isSafeDeedPartyKey(norm: string): boolean {
	if (!norm || norm.length < 4) return false;
	if (DEED_GENERIC_NAME_SKIP.has(norm)) return false;
	// OKCR index truncation ("32 more…") — never a party name
	if (/\b\d+\s*more\b/i.test(norm)) return false;
	if (/^\d+$/.test(norm)) return false;
	// Require single-word party names to be long/rare (≥8) — short single tokens (Noble, Chase, …)
	// are county/brand fragments and must not auto-match unless the firm legal name is that lone token.
	if (!norm.includes(' ') && norm.length < 8) return false;
	return true;
}

/**
 * Structure/region profiles often carry short NID lake/person-style aliases
 * ("Lake William", "Smith Helen") that collide with unrelated deed parties.
 * Only index keys that look like the built work itself (dam / reservoir / …).
 */
const STRUCTURE_DEED_KEY_RE =
	/\b(dam|dams|reservoir|impoundment|dike|levee|spillway|weir|lock|canal|aqueduct|bridge|tunnel|pipeline|power plant|substation|treatment plant|mine|quarry)\b/;

function mayIndexStructureOrRegionDeedKey(norm: string): boolean {
	return STRUCTURE_DEED_KEY_RE.test(norm);
}

function isSqliteBusyError(err: unknown): boolean {
	const e = err as { code?: string; errstr?: string; message?: string };
	return (
		e?.code === 'ERR_SQLITE_ERROR' &&
		(/database is locked/i.test(String(e.errstr || e.message || '')) ||
			/SQLITE_BUSY/i.test(String(e.message || '')))
	);
}

/** Retry writes when next-server holds a short write lock. */
function withSqliteBusyRetry<T>(fn: () => T, attempts = 8): T {
	let last: unknown;
	for (let i = 0; i < attempts; i++) {
		try {
			return fn();
		} catch (err) {
			last = err;
			if (!isSqliteBusyError(err) || i === attempts - 1) throw err;
			const ms = Math.min(30_000, 250 * 2 ** i);
			try {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
			} catch {
				/* ignore */
			}
		}
	}
	throw last;
}

function parseDeedRecordedIso(raw: unknown): string | null {
	const s = String(raw || '').trim();
	if (!s || /^unknown$/i.test(s)) return null;
	const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
	const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
	if (mdy) {
		return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
	}
	const parsed = normalizeIsoDate(s);
	return parsed.date || null;
}

function extractFieldFromDeedText(rawText: string, label: string): string {
	// Stop at newline OR next inline OKCR "- Label:" delimiter (handles single-line timeline summaries)
	const m = rawText.match(
		new RegExp(`(?:-\\s*|^|\\s)${label}\\s*:\\s*(.+?)(?=\\n|\\s+-\\s+[A-Z][A-Za-z ]{1,24}:|\\s+Source:\\s+http|$)`, 'im'),
	);
	const val = m ? String(m[1] || '').trim() : '';
	return !val || /^unknown$/i.test(val) ? '' : val;
}

function buildDeedEvidenceNote(meta: DeedLinkMeta): string {
	const parts: string[] = [];
	const head = [meta.county, meta.docType, meta.instrument].filter(Boolean).join(' ');
	parts.push(meta.recordedIso ? `${head} (${meta.recordedIso})` : head);
	if (meta.grantors || meta.grantees) {
		parts.push(`Grantor: ${meta.grantors || '—'} → Grantee: ${meta.grantees || '—'}`);
	}
	if (meta.book || meta.pages) {
		parts.push(`Book/Pages: ${[meta.book, meta.pages].filter(Boolean).join(' / ')}`);
	}
	if (meta.legal) {
		parts.push(`Legal: ${meta.legal.replace(/\s+/g, ' ').slice(0, 140)}`);
	}
	return parts.join(' — ').slice(0, 360);
}

function linkMatchedDeedParties(
	matched: MatchedDeedParty[],
	meta: DeedLinkMeta,
	pdb: DatabaseSync,
): number {
	// Deduplicate by profileId (keep first role per profile on this instrument)
	const distinct: MatchedDeedParty[] = [];
	const seen = new Set<string>();
	for (const m of matched) {
		if (seen.has(m.profileId)) continue;
		seen.add(m.profileId);
		distinct.push(m);
	}
	if (distinct.length < 2) return 0;

	// Connected Profiles no longer shows land-deed coparty cards — matched parties
	// already receive land_records timeline rows (Timeline Land Records footer) and
	// strong matches get Overview summary pins via autoPromoteMatchedDeedsToSummary.
	const evidenceNote = buildDeedEvidenceNote(meta);
	if (
		isOklahomaCountyMultiGrantorBoilerplate(evidenceNote, meta.instrument || meta.county || '') ||
		(!extractDeedInstrumentId(meta.instrument || '', evidenceNote) &&
			isOklahomaCountyMultiGrantorBoilerplate(evidenceNote))
	) {
		return 0;
	}
	return 0;
}

function parseParties(rawText: string): Array<{ role: string; name: string }> {
	const out: Array<{ role: string; name: string }> = [];
	const text = String(rawText || '');
	PARTY_LINE_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = PARTY_LINE_RE.exec(text))) {
		const role = String(m[1] || '').trim();
		const raw = String(m[2] || '').trim();
		if (!raw || raw === '—' || raw === '-') continue;
		// Split multi-party fields on ; or /
		for (const part of raw.split(/[;/|]/)) {
			// Drop OKCR "N more…" truncation markers before treating text as a name.
			const name = part
				.replace(/\b\d+\s*more\s*[.…]*\s*/gi, ' ')
				.replace(/\s+/g, ' ')
				.trim();
			if (name.length < 3) continue;
			if (/^\d+\s*more\b/i.test(part.trim())) continue;
			out.push({ role, name });
		}
	}
	// Collapse OCR truncations (STANLEY PRIVATE BANK NA next to MORGAN STANLEY …)
	return collapseTruncatedDeedPartyNames(out);
}

function normalizeProfileIdAllowlist(
	raw: Iterable<string> | null | undefined,
): Set<string> | null {
	if (raw == null) return null;
	const set = new Set<string>();
	for (const id of raw) {
		const s = String(id || '').trim();
		if (s) set.add(s);
	}
	return set.size ? set : null;
}

function buildNameIndex(
	db: DatabaseSync,
	profileIdAllowlist?: Iterable<string> | null,
): {
	nameIndex: Map<string, string[]>;
	slugById: Map<string, string>;
} {
	const allowlist = normalizeProfileIdAllowlist(profileIdAllowlist);
	const map = new Map<string, string[]>();
	const slugById = new Map<string, string>();
	const structureOrRegionIds = new Set<string>();
	/** Brand DBA cards (e.g. firm:chase-bank) — deed parties roll to the legal charter. */
	const deedBrandSkipIds = new Set<string>();
	for (const row of db
		.prepare(`SELECT id, slug FROM profiles WHERE profile_type IN ('structure', 'region')`)
		.all() as Array<{ id: string; slug: string }>) {
		structureOrRegionIds.add(String(row.id));
		slugById.set(String(row.id), String(row.slug || ''));
	}
	for (const row of db
		.prepare(`SELECT id, slug FROM profiles`)
		.all() as Array<{ id: string; slug: string }>) {
		slugById.set(String(row.id), String(row.slug || ''));
	}
	for (const row of db
		.prepare(
			`SELECT pl.from_profile_id AS id
       FROM profile_links pl
       WHERE pl.relation_type = 'affiliated_with'
         AND upper(coalesce(pl.role_label, '')) = 'DBA_OF'`,
		)
		.all() as Array<{ id: string }>) {
		deedBrandSkipIds.add(String(row.id));
	}
	// Also skip known Chase brand slug even if DBA_OF link missing.
	for (const [id, slug] of slugById) {
		if (slug === CHASE_BANK_BRAND_SLUG) deedBrandSkipIds.add(id);
	}

	/** Profiles that must never receive OKCR/PublicSearch deed associations (county-name / bare-token collision). */
	const deedAssociateSkipIds = new Set<string>();
	for (const row of db
		.prepare(
			`SELECT id, metadata_json FROM profiles
       WHERE metadata_json LIKE '%landDeedAssociateSkip%'
          OR metadata_json LIKE '%okcrCountyDeedSkip%'
          OR metadata_json LIKE '%bareSingleTokenDeedMatchSkip%'`,
		)
		.all() as Array<{ id: string; metadata_json: string | null }>) {
		try {
			const m = JSON.parse(String(row.metadata_json || '{}')) as Record<string, unknown>;
			if (m.landDeedAssociateSkip === true || m.okcrCountyDeedSkip === true || m.bareSingleTokenDeedMatchSkip === true) {
				deedAssociateSkipIds.add(String(row.id));
			}
		} catch {
			/* ignore */
		}
	}

	const push = (norm: string, profileId: string) => {
		if (!isSafeDeedPartyKey(norm)) return;
		if (allowlist && !allowlist.has(profileId)) return;
		if (deedBrandSkipIds.has(profileId)) return;
		if (deedAssociateSkipIds.has(profileId)) return;
		if (structureOrRegionIds.has(profileId) && !mayIndexStructureOrRegionDeedKey(norm)) return;
		const list = map.get(norm) || [];
		if (!list.includes(profileId)) list.push(profileId);
		map.set(norm, list);
	};
	for (const row of db
		.prepare(`SELECT id, normalized_name FROM profiles`)
		.all() as Array<{ id: string; normalized_name: string }>) {
		push(String(row.normalized_name || ''), String(row.id));
	}
	// Legal display names by profile — used to drop bare single-token surname/brand aliases
	// (e.g. "Northrop" / "Grumman") that collide with people and unrelated deed parties.
	const firmNameWords = new Map<string, Set<string>>();
	for (const row of db
		.prepare(`SELECT id, normalized_name, profile_type FROM profiles`)
		.all() as Array<{ id: string; normalized_name: string; profile_type: string }>) {
		if (String(row.profile_type) !== 'firm') continue;
		const words = String(row.normalized_name || '')
			.split(/\s+/)
			.filter((w) => w.length >= 4);
		if (words.length >= 2) firmNameWords.set(String(row.id), new Set(words));
	}

	// Strict name keys: canonical name aliases + under-title other names (+ former/legal).
	// Re-normalize raw `alias` so stale normalized_alias rows still match party lines.
	// Include `dba` so N.A. "Chase Bank" / "Chase" aliases match county index strings.
	for (const row of db
		.prepare(
			`SELECT profile_id AS id, alias, normalized_alias AS n, alias_kind AS kind, name_kind AS nk
       FROM profile_aliases`,
		)
		.all() as Array<{ id: string; alias: string; n: string; kind: string | null; nk: string | null }>) {
		const kind = String(row.kind || 'name').trim().toLowerCase() || 'name';
		const nk = String(row.nk || '').trim().toLowerCase();
		if (DEED_MATCH_ALIAS_EXCLUDE.has(kind)) continue;
		if (DEED_MATCH_NAME_KIND_EXCLUDE.has(nk)) continue;
		const allow =
			DEED_MATCH_ALIAS_KINDS.has(kind) ||
			kind === 'dba' ||
			row.kind == null ||
			row.kind === '';
		if (!allow) continue;
		const profileId = String(row.id);
		const aliasNorm = normalizeText(row.alias || '');
		const storedNorm = String(row.n || '');
		const nameWords = firmNameWords.get(profileId);
		const isBareNameToken = (norm: string) => {
			if (!norm || norm.includes(' ')) return false;
			if (!nameWords || nameWords.size < 2) return false;
			return nameWords.has(norm);
		};
		// Keep multi-word aliases and tickers; skip bare "Northrop"/"Grumman"-style tokens for deeds.
		if (!isBareNameToken(storedNorm)) push(storedNorm, profileId);
		if (!isBareNameToken(aliasNorm)) push(aliasNorm, profileId);
	}

	// Ensure N.A. charter is reachable for every Chase DBA party norm even if aliases lag.
	let naId: string | null = null;
	for (const [id, slug] of slugById) {
		if (slug === JPMORGAN_CHASE_BANK_NA_SLUG) {
			naId = id;
			break;
		}
	}
	if (naId) {
		for (const raw of [
			'Chase Bank',
			'CHASE BANK',
			'Chase',
			'Chase Manhattan Bank',
			'CHASE MANHATTAN BANK',
			'Chase National Bank',
			'JPMorgan Chase Bank',
			'JPMORGAN CHASE BANK',
			'JP MORGAN CHASE BANK',
			'JPMorgan Chase Bank, National Association',
			'JPMorgan Chase Bank, N.A.',
		]) {
			if (isChaseNaDeedPartyName(raw)) push(normalizeText(raw), naId);
		}
	}

	return { nameIndex: map, slugById };
}

/**
 * Scan knowledge.sqlite deed docs and attach exact name matches to profiles
 * as timeline entries and co-party Connected Profiles links with deed descriptions.
 */
export function associateDeedsToProfiles(
	opts: AssociateDeedsOptions = {},
): AssociateDeedsReport {
	const knowledgePath = getKnowledgeSqlitePath();
	const report = emptyAssociateReport();
	const touched = { profiles: new Set<string>(), instruments: new Set<string>() };
	if (!knowledgePath || !fs.existsSync(knowledgePath)) {
		return report;
	}

	const kdb = new DatabaseSync(knowledgePath, { readOnly: true });
	const pdb = getProfilesDb();
	const { nameIndex, slugById } = buildNameIndex(pdb, opts.profileIdAllowlist);

	const limit = Math.max(1, Math.min(opts.limit || 5000, 500_000));
	const params: Array<string | number> = [];
	let sql = `
    SELECT d.id, d.title, d.url, d.raw_text, d.updated_at, p.name AS project_name
    FROM documents d
    JOIN projects p ON p.id = d.project_id
    WHERE (
      d.raw_text LIKE '%Grantor:%' OR d.raw_text LIKE '%Grantee:%'
      OR d.raw_text LIKE '%Buyer:%' OR d.raw_text LIKE '%Seller:%'
    )
  `;
	if (opts.sinceIso) {
		sql += ` AND datetime(d.updated_at) >= datetime(?)`;
		params.push(opts.sinceIso);
	}
	if (opts.projectNameIncludes) {
		sql += ` AND lower(p.name) LIKE ?`;
		params.push(`%${opts.projectNameIncludes.toLowerCase()}%`);
	}
	sql += ` ORDER BY datetime(d.updated_at) DESC LIMIT ?`;
	params.push(limit);

	const docs = kdb.prepare(sql).all(...params) as Array<{
		id: string;
		title: string;
		url: string | null;
		raw_text: string;
		updated_at: string;
		project_name: string;
	}>;

	for (const doc of docs) {
		report.documentsScanned += 1;
		const parties = parseParties(doc.raw_text);
		report.partiesParsed += parties.length;
		const instrument =
			doc.title?.match(/\b([A-Z]{1,5}\s+I-\d{4}-\d+)\b/)?.[1] ||
			doc.title?.match(/\b(I-\d{4}-\d+)\b/)?.[1] ||
			doc.title ||
			doc.id;
		const county = extractFieldFromDeedText(doc.raw_text, 'County') || doc.project_name;
		const docType = extractFieldFromDeedText(doc.raw_text, 'Type');
		const recordedRaw =
			extractFieldFromDeedText(doc.raw_text, 'Recorded') ||
			doc.updated_at?.slice(0, 10) ||
			null;
		const recordedIso = parseDeedRecordedIso(recordedRaw);
		const book = extractFieldFromDeedText(doc.raw_text, 'Book');
		const pages = extractFieldFromDeedText(doc.raw_text, 'Pages');
		const legal = extractFieldFromDeedText(doc.raw_text, 'Legal');
		const grantors =
			extractFieldFromDeedText(doc.raw_text, 'Grantor') ||
			extractFieldFromDeedText(doc.raw_text, 'Grantors') ||
			extractFieldFromDeedText(doc.raw_text, 'Seller');
		const grantees =
			extractFieldFromDeedText(doc.raw_text, 'Grantee') ||
			extractFieldFromDeedText(doc.raw_text, 'Grantees') ||
			extractFieldFromDeedText(doc.raw_text, 'Buyer');

		const matchedParties: MatchedDeedParty[] = [];

		for (const party of parties) {
			const norm = normalizeText(party.name);
			if (!isSafeDeedPartyKey(norm)) {
				report.unmatchedParties += 1;
				continue;
			}
			let hits = nameIndex.get(norm) || [];
			hits = preferChaseNaAmongHits(party.name, hits, slugById);
			hits = preferPrattWhitneyAmongHits(party.name, hits, slugById);
			hits = preferBnyMellonTrustAmongHits(party.name, hits, slugById);
			const okInstrumentCtx = [
				doc.raw_text || '',
				doc.title || '',
				grantors || '',
				grantees || '',
				...parties.map((p) => p.name),
			].join('\n');
			hits = preferCommunityStateBankAmongHits(party.name, hits, slugById, {
				county: String(county || doc.project_name || ''),
				state: 'OK',
				text: okInstrumentCtx,
			});
			hits = filterBeaDeedHits(party.name, hits, slugById, okInstrumentCtx);
			if (!hits.length) {
				report.unmatchedParties += 1;
				continue;
			}
			// Ambiguous exact name (multiple profiles) — skip rather than guess.
			if (hits.length > 1) {
				report.unmatchedParties += 1;
				continue;
			}
			const profileId = hits[0]!;
			report.matches += 1;
			matchedParties.push({ profileId, role: party.role, name: party.name });
			if (opts.dryRun) continue;

			const countyLabel = String(county || doc.project_name || 'County').trim();
			const typeLabel = normalizeDeedDocType(docType) || '';
			const instLabel = String(instrument || '').trim();
			const okPlace = formatDeedPlacePrefix('Oklahoma', countyLabel);
			const title = formatDeedHeading({
				stateCode: 'OK',
				state: 'Oklahoma',
				county: countyLabel,
				docType: typeLabel,
				instrument: instLabel || null,
				partyRole: party.role,
				corpus: 'knowledge-sqlite',
			}).slice(0, 400);
			const summary = buildDenseDeedSummary({
				docType: typeLabel,
				grantors,
				grantees,
				legal,
				book,
				pages,
				recorded: recordedRaw,
				placeLabel: `${okPlace} · OKCountyRecords`,
				partyLine: `${party.name} — ${party.role}`,
				detailUrl: doc.url || null,
				maxLen: 2000,
			});

			withSqliteBusyRetry(() =>
				upsertTimelineEntry(
					{
						profileId,
						entryKind: 'observation',
						title,
						summary,
						eventDate: recordedIso || (recordedRaw ? recordedRaw.slice(0, 10) : null),
						angle: 'land_records',
						geoLabel: /county/i.test(countyLabel) ? `${countyLabel}, OK` : countyLabel,
						sourceCorpus: 'knowledge-sqlite',
						dedupeHint: `deed:${doc.id}:${party.role}:${norm}`,
						confidence: 0.9,
						metadata: {
							knowledgeDocumentId: doc.id,
							partyRole: party.role,
							partyName: party.name,
							instrument: instLabel || undefined,
							docType: typeLabel,
							county: countyLabel,
							state: 'Oklahoma',
							stateCode: 'OK',
							detailUrl: doc.url || undefined,
						},
					},
					pdb,
				),
			);
			report.timelineWrites += 1;
			noteTouched(report, profileId, instLabel || extractDeedInstrumentId(title, summary), touched);
		}

		if (!opts.dryRun && matchedParties.length >= 2) {
			report.linkWrites += withSqliteBusyRetry(() =>
				linkMatchedDeedParties(
					matchedParties,
					{
						county,
						docType,
						instrument,
						recordedIso,
						book,
						pages,
						legal,
						grantors,
						grantees,
						docKey: `deed:${doc.id}`,
					},
					pdb,
				),
			);
		}
	}

	try {
		kdb.close();
	} catch {
		/* ignore */
	}
	finalizeTouched(report, touched);
	return report;
}

export type AssociateTylerJsonlOptions = {
	/** Directory containing records/RP/YYYY/*.jsonl (e.g. .data/rockwall-deeds or .data/dallas-deeds). */
	deedsDir: string;
	/** County label for timeline titles (e.g. "Rockwall County", "Dallas County"). */
	countyLabel: string;
	/** USPS state for geo_key / geo_label (default "TX"). Use "OK" for Oklahoma mirrors. */
	stateCode?: string;
	/** Optional source_corpus override (default "tyler-deeds-jsonl"; use "publicsearch-deeds-jsonl" for Kofile PublicSearch). */
	sourceCorpus?: string;
	/** Optional human-readable source label in summary (default "Tyler index"). */
	sourceLabel?: string;
	/**
	 * Incremental hydrate: only scan day files whose YYYY-MM-DD name is >= this date,
	 * and year folders >= that year. Use after catch-up downloads so full mirrors are not re-read.
	 */
	minFileDate?: string;
	/** Max JSONL rows to scan (default all). */
	limit?: number;
	dryRun?: boolean;
	/** Same as AssociateDeedsOptions.profileIdAllowlist — strong-ID gated name index. */
	profileIdAllowlist?: Iterable<string> | null;
};

function parseTylerRecordedDate(raw: unknown): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	// 05/08/2024 03:34 PM  or  2024-05-08
	const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
	if (iso) return iso[1];
	const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
	if (mdy) {
		const mm = mdy[1].padStart(2, '0');
		const dd = mdy[2].padStart(2, '0');
		return `${mdy[3]}-${mm}-${dd}`;
	}
	return null;
}

function asNameList(v: unknown): string[] {
	if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean);
	if (typeof v === 'string' && v.trim()) {
		const s = v.trim();
		// Garfield API stores party *counts* in grantors/grantees as digit strings — skip those.
		if (/^\d+$/.test(s)) return [];
		return [s];
	}
	return [];
}

/**
 * Coerce PublicSearch / Tyler legal fields without String(object) → "[object Object]".
 * Legals often arrive as objects or arrays of objects ({ subdivision, lot, block, … }).
 */
function asLegalList(v: unknown): string[] {
	if (v == null) return [];
	if (typeof v === 'string') {
		const s = v.trim();
		if (!s || /^unknown$/i.test(s) || /\[object Object\]/i.test(s)) return [];
		return [s];
	}
	if (typeof v === 'number' || typeof v === 'boolean') {
		const s = String(v).trim();
		return s ? [s] : [];
	}
	if (Array.isArray(v)) {
		const out: string[] = [];
		const seen = new Set<string>();
		for (const item of v) {
			for (const part of asLegalList(item)) {
				const k = part.toLowerCase();
				if (seen.has(k)) continue;
				seen.add(k);
				out.push(part);
			}
		}
		return out;
	}
	if (typeof v === 'object') {
		const o = v as Record<string, unknown>;
		for (const key of [
			'legalDescription',
			'legal',
			'text',
			'description',
			'fullLegal',
			'name',
			'survey',
			'subdivision',
		]) {
			if (o[key] != null) {
				const parts = asLegalList(o[key]);
				if (parts.length) return parts;
			}
		}
		const bits: string[] = [];
		const subdiv = o.subdivisionName ?? o.subdivision ?? o.Subdivision;
		const survey = o.surveyName ?? o.survey ?? o.Survey;
		const lot = o.lot ?? o.Lot ?? o.lotNumber;
		const block = o.block ?? o.Block ?? o.blockNumber;
		const abstract = o.abstract ?? o.Abstract ?? o.abstractNumber;
		if (subdiv != null && String(subdiv).trim()) bits.push(String(subdiv).trim());
		if (survey != null && String(survey).trim()) bits.push(`${String(survey).trim()} SURVEY`);
		if (abstract != null && String(abstract).trim()) bits.push(`Abstract ${String(abstract).trim()}`);
		if (block != null && String(block).trim()) bits.push(`Block ${String(block).trim()}`);
		if (lot != null && String(lot).trim()) bits.push(`Lot ${String(lot).trim()}`);
		const joined = bits.join(' ').replace(/\s+/g, ' ').trim();
		return joined && !/\[object Object\]/i.test(joined) ? [joined] : [];
	}
	return [];
}

function normalizeStateCode(raw: unknown): string {
	const s = String(raw || 'TX')
		.trim()
		.toUpperCase();
	if (s === 'OKLAHOMA' || s === 'OK') return 'OK';
	if (s === 'TEXAS' || s === 'TX' || !s) return 'TX';
	return s.length === 2 ? s : 'TX';
}

/** Normalize PublicSearch / Tyler / Garfield-OK JSONL rows into common deed fields. */
function normalizeJsonlDeedRecord(rec: Record<string, unknown>): {
	docId: string;
	instrument: string;
	docType: string;
	recorded: string | null;
	grantorNames: string[];
	granteeNames: string[];
	legalText: string;
	bookVolumePage?: string;
} {
	const year = rec.year != null ? String(rec.year) : '';
	const reception =
		rec.reception_number != null && String(rec.reception_number).trim()
			? String(rec.reception_number).trim()
			: '';
	const docNumber = String(rec.docNumber || '').trim();
	const instrument =
		docNumber ||
		(year && reception ? `${year}-${reception}` : '') ||
		String(rec.id || '').trim();
	const docId = String(rec.id || instrument || '');
	const docType =
		normalizeDeedDocType(rec.docType != null ? String(rec.docType) : null) ||
		normalizeDeedDocType(rec.instrument_type != null ? String(rec.instrument_type) : null) ||
		'';
	let recorded = parseTylerRecordedDate(rec.recordedDate);
	if (!recorded && year && /^\d{4}$/.test(year)) recorded = `${year}-01-01`;
	const grantorNames = [
		...asNameList(rec.grantor),
		...asNameList(rec.grantors),
		...asNameList(rec.seller),
	];
	const granteeNames = [
		...asNameList(rec.grantee),
		...asNameList(rec.grantees),
		...asNameList(rec.buyer),
	];
	// Dedupe while preserving order
	const uniq = (xs: string[]) => {
		const out: string[] = [];
		const seen = new Set<string>();
		for (const x of xs) {
			const k = x.toLowerCase();
			if (seen.has(k)) continue;
			seen.add(k);
			out.push(x);
		}
		return out;
	};
	const legalText =
		asLegalList(rec.legal).join('; ') ||
		asLegalList(rec.legalDescription).join('; ') ||
		asLegalList(rec.legals).join('; ') ||
		'';
	let book =
		String(rec.bookVolumePage || '').trim() ||
		[rec.book, rec.page].filter((x) => x != null && String(x).trim()).join('/') ||
		'';
	// TX PublicSearch sentinel --/--/-- is not a recording Book/Page (plat Reference is separate).
	if (!book || /^(?:--\/--\/--|n\/?a|none|unknown|—|-|\.|\/)$/i.test(book) || /^-+\/-+\/-+$/.test(book)) {
		book = '';
	}
	return {
		docId,
		instrument,
		docType,
		recorded,
		grantorNames: uniq(grantorNames),
		granteeNames: uniq(granteeNames),
		legalText,
		bookVolumePage: book || undefined,
	};
}

/**
 * Associate Tyler self-service / PublicSearch / Garfield-OK JSONL (grantor/grantee)
 * to profiles with the same strict exact-name rules as knowledge deed docs.
 */
export function associateTylerJsonlToProfiles(
	opts: AssociateTylerJsonlOptions,
): AssociateDeedsReport {
	const report = emptyAssociateReport();
	const touched = { profiles: new Set<string>(), instruments: new Set<string>() };
	const root = pathResolveDeedsRp(opts.deedsDir);
	if (!root || !fs.existsSync(root)) return report;

	const pdb = getProfilesDb();
	const { nameIndex, slugById } = buildNameIndex(pdb, opts.profileIdAllowlist);
	const county = String(opts.countyLabel || 'Tyler County').trim() || 'Tyler County';
	const state = normalizeStateCode(opts.stateCode);
	const stateSlug = state.toLowerCase();
	const sourceCorpus = String(opts.sourceCorpus || 'tyler-deeds-jsonl').trim() || 'tyler-deeds-jsonl';
	const sourceLabel = String(opts.sourceLabel || 'Tyler index').trim() || 'Tyler index';
	const dedupePrefix = sourceCorpus.startsWith('publicsearch')
		? 'publicsearch'
		: sourceCorpus.startsWith('gcclerk') || sourceCorpus.startsWith('garfield')
			? 'garfield'
			: 'tyler';
	const countySlug = county.replace(/\s+County$/i, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
	const geoKey = countySlug ? `us:${stateSlug}:county:${countySlug}` : null;
	const stateName = expandUsStateName(state) || (state === 'OK' ? 'Oklahoma' : 'Texas');
	const geoLabel = `${county}, ${state}`;
	const limit = opts.limit && opts.limit > 0 ? opts.limit : Number.POSITIVE_INFINITY;
	const minFileDate = String(opts.minFileDate || '')
		.trim()
		.slice(0, 10);
	const minYear = minFileDate && /^\d{4}-\d{2}-\d{2}$/.test(minFileDate) ? minFileDate.slice(0, 4) : '';

	const years = fs
		.readdirSync(root, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort();

	outer: for (const year of years) {
		if (minYear && year < minYear) continue;
		const yearDir = `${root}/${year}`;
		const files = fs
			.readdirSync(yearDir)
			.filter((n) => n.endsWith('.jsonl'))
			.sort();
		for (const file of files) {
			// Day files: 2024-03-22.jsonl — skip older than minFileDate.
			const dayInName = file.match(/^(\d{4}-\d{2}-\d{2})/);
			if (minFileDate && dayInName && dayInName[1]! < minFileDate) continue;
			const full = `${yearDir}/${file}`;
			const text = fs.readFileSync(full, 'utf8');
			for (const line of text.split('\n')) {
				if (!line.trim()) continue;
				if (report.documentsScanned >= limit) break outer;
				let rec: Record<string, unknown>;
				try {
					rec = JSON.parse(line) as Record<string, unknown>;
				} catch {
					continue;
				}
				report.documentsScanned += 1;
				const normRec = normalizeJsonlDeedRecord(rec);
				const { docId, instrument, docType, recorded, grantorNames, granteeNames, legalText } =
					normRec;
				const parties: Array<{ role: string; name: string }> = [];
				for (const name of grantorNames) parties.push({ role: 'Grantor', name });
				for (const name of granteeNames) parties.push({ role: 'Grantee', name });
				report.partiesParsed += parties.length;

				const matchedParties: MatchedDeedParty[] = [];

				const grantorSummary = grantorNames.join('; ');
				const granteeSummary = granteeNames.join('; ');
				// Dense OKCR-style body so Timeline/Overview can render Land deed cards + Legal parcels.
				const denseSummary = buildDenseDeedSummary({
					docType,
					grantors: grantorSummary,
					grantees: granteeSummary,
					legal: legalText,
					book: normRec.bookVolumePage,
					recorded,
					placeLabel: `${stateName} · ${county} · ${sourceLabel}`,
					maxLen: 1200,
				});

				for (const party of parties) {
					const norm = normalizeText(party.name);
					if (!isSafeDeedPartyKey(norm)) {
						report.unmatchedParties += 1;
						continue;
					}
					let hits = nameIndex.get(norm) || [];
					hits = preferChaseNaAmongHits(party.name, hits, slugById);
					hits = preferPrattWhitneyAmongHits(party.name, hits, slugById);
					hits = preferBnyMellonTrustAmongHits(party.name, hits, slugById);
					hits = preferCommunityStateBankAmongHits(party.name, hits, slugById, {
						county,
						state: state || stateName,
						text: denseSummary,
					});
					// Bare-acronym gate (e.g. BEA) runs before touched-set recording.
					hits = filterBeaDeedHits(party.name, hits, slugById, [
						denseSummary,
						...parties.map((p) => p.name),
					]);
					if (!hits.length) {
						report.unmatchedParties += 1;
						continue;
					}
					if (hits.length > 1) {
						report.unmatchedParties += 1;
						continue;
					}
					report.matches += 1;
					matchedParties.push({ profileId: hits[0]!, role: party.role, name: party.name });
					if (opts.dryRun) continue;
					const title = formatDeedHeading({
						stateCode: state,
						state: stateName,
						county,
						docType,
						instrument,
						partyRole: party.role,
						corpus: sourceCorpus,
					});
					withSqliteBusyRetry(() =>
						upsertTimelineEntry(
							{
								profileId: hits[0]!,
								entryKind: 'filing',
								title,
								summary: denseSummary,
								eventDate: recorded,
								angle: 'land_records',
								geoKey,
								geoLabel,
								sourceCorpus,
								dedupeHint: `${dedupePrefix}:${county}:${docId}:${party.role}:${norm}`,
								metadata: {
									county,
									state: stateName,
									stateCode: state,
									partyRole: party.role,
									partyName: party.name,
									instrument: instrument || undefined,
									docType: docType || undefined,
									bookVolumePage: normRec.bookVolumePage || undefined,
								},
							},
							pdb,
						),
					);
					report.timelineWrites += 1;
					noteTouched(
						report,
						hits[0]!,
						instrument || extractDeedInstrumentId(title, denseSummary),
						touched,
					);
				}

				if (!opts.dryRun && matchedParties.length >= 2) {
					report.linkWrites += withSqliteBusyRetry(() =>
						linkMatchedDeedParties(
							matchedParties,
							{
								county,
								docType,
								instrument,
								recordedIso: recorded,
								book: normRec.bookVolumePage,
								legal: legalText || undefined,
								grantors: grantorSummary,
								grantees: granteeSummary,
								docKey: `${dedupePrefix}:${county}:${docId}`,
							},
							pdb,
						),
					);
				}
			}
		}
	}
	finalizeTouched(report, touched);
	return report;
}

/**
 * Materialize Connected Profiles (`profile_links`) for all existing multi-profile land deed
 * matches already recorded in `timeline_entries` (angle='land_records') AND `## Land Deeds`
 * sections in `profiles.summary`, attaching the full deed description and filtering out
 * boilerplate party strings (e.g., PUBLIC, USA, INTEGRITY).
 */
export function syncExistingLandDeedLinks(opts?: { dryRun?: boolean }): {
	timelineDeedsGrouped: number;
	summaryDeedBulletsScanned: number;
	pairsLinked: number;
	skippedGenericMatches: number;
	skippedWeakDocKeys: number;
	skippedOversizedCliques: number;
} {
	const pdb = getProfilesDb();
	const { nameIndex, slugById } = buildNameIndex(pdb);
	let timelineDeedsGrouped = 0;
	let summaryDeedBulletsScanned = 0;
	let skippedGenericMatches = 0;
	let skippedWeakDocKeys = 0;
	let skippedOversizedCliques = 0;

	type PairAgg = {
		firstId: string;
		secondId: string;
		roleLabel: string;
		latestDate: string | null;
		/** All distinct deed descriptions for this peer pair (newest first when written). */
		descs: Array<{ date: string | null; desc: string; roleLabel: string }>;
		count: number;
	};
	const pairMap = new Map<string, PairAgg>();

	const recordPair = (
		aId: string,
		aRole: string,
		bId: string,
		bRole: string,
		docTypeCounty: string,
		dateIso: string | null,
		desc: string,
	) => {
		if (aId === bId) return;
		const [firstId, firstRole, secondId, secondRole] =
			aId < bId ? [aId, aRole, bId, bRole] : [bId, bRole, aId, aRole];
		const key = `${firstId}|${secondId}`;
		const rolePair =
			firstRole.toLowerCase() === secondRole.toLowerCase()
				? `Co-${firstRole}`
				: `${firstRole} ↔ ${secondRole}`;
		const roleLabel = `Land deed: ${rolePair}${docTypeCounty ? ` (${docTypeCounty})` : ''}`.slice(0, 120);
		const cleanDesc = String(desc || '')
			.replace(/\s*\(\+\d+\s+more recorded land deeds?\)\s*$/i, '')
			.trim();
		if (!cleanDesc) return;
		const prev = pairMap.get(key);
		if (!prev) {
			pairMap.set(key, {
				firstId,
				secondId,
				roleLabel,
				latestDate: dateIso,
				descs: [{ date: dateIso, desc: cleanDesc, roleLabel }],
				count: 1,
			});
		} else {
			prev.count += 1;
			const descKey = cleanDesc
				.toLowerCase()
				.replace(/\s+/g, ' ')
				.replace(/[—–-]/g, '-')
				.slice(0, 160);
			const existingIdx = prev.descs.findIndex((d) => {
				const k = d.desc
					.toLowerCase()
					.replace(/\s+/g, ' ')
					.replace(/[—–-]/g, '-')
					.slice(0, 160);
				return k === descKey || k.startsWith(descKey) || descKey.startsWith(k);
			});
			if (existingIdx >= 0) {
				if (cleanDesc.length > prev.descs[existingIdx]!.desc.length) {
					prev.descs[existingIdx] = { date: dateIso, desc: cleanDesc, roleLabel };
				}
			} else {
				prev.descs.push({ date: dateIso, desc: cleanDesc, roleLabel });
			}
			if (dateIso && (!prev.latestDate || dateIso > prev.latestDate)) {
				prev.latestDate = dateIso;
				prev.roleLabel = roleLabel;
			}
		}
	};

	// 1. Group existing land_records timeline entries by deed document
	const tlRows = pdb
		.prepare(
			`SELECT t.profile_id, t.title, t.summary, t.event_date, t.source_corpus
       FROM timeline_entries t
       WHERE t.angle = 'land_records'`,
		)
		.all() as Array<{
		profile_id: string;
		title: string;
		summary: string;
		event_date: string | null;
		source_corpus: string;
	}>;

	const byDoc = new Map<
		string,
		Array<{
			profileId: string;
			role: string;
			partyName: string;
			baseTitle: string;
			summary: string;
			eventDate: string | null;
		}>
	>();

	for (const r of tlRows) {
		const rawTitle = String(r.title || '').trim();
		const roleM = rawTitle.match(/\((Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\)\s*$/i);
		const role = roleM ? roleM[1]! : 'Party';
		const baseTitle = rawTitle
			.replace(/\s*\((?:Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\)\s*$/i, '')
			.trim();
		const partyM = String(r.summary || '').match(
			/^(?:Grantor|Grantee|Grantors|Grantees|Buyer|Seller|Borrower|Lender)\s*:\s*([^.\n]+)/i,
		);
		const partyName = partyM ? partyM[1]!.trim() : '';
		if (partyName && !isSafeDeedPartyKey(normalizeText(partyName))) {
			skippedGenericMatches += 1;
			continue;
		}
		// Require a real instrument id — generic "Oklahoma County: Instrument" buckets
		// previously pairwise-linked hundreds of unrelated co-parties onto MSPBNA /
		// UBS Bank USA / Love Beal & Nixon.
		const instrumentId = extractDeedInstrumentId(baseTitle, r.summary);
		if (
			!instrumentId ||
			isWeakDeedDocKey(baseTitle, r.summary) ||
			isOklahomaCountyMultiGrantorBoilerplate(r.summary, baseTitle)
		) {
			skippedWeakDocKeys += 1;
			continue;
		}
		const docKey = `${r.source_corpus}|${instrumentId}|${r.event_date || ''}`;
		let arr = byDoc.get(docKey);
		if (!arr) {
			arr = [];
			byDoc.set(docKey, arr);
		}
		arr.push({
			profileId: r.profile_id,
			role,
			partyName,
			baseTitle,
			summary: String(r.summary || ''),
			eventDate: parseDeedRecordedIso(r.event_date),
		});
	}

	for (const [, arr] of byDoc) {
		const distinct = new Map<string, (typeof arr)[number]>();
		for (const item of arr) {
			if (!distinct.has(item.profileId)) distinct.set(item.profileId, item);
		}
		if (distinct.size < 2) continue;
		if (distinct.size > MAX_DEED_COPARTY_CLIQUE) {
			skippedOversizedCliques += 1;
			continue;
		}
		timelineDeedsGrouped += 1;
		const list = [...distinct.values()];
		const sample = list[0]!;
		// Extract cleaner description if full OKCR filing text is embedded in summary
		const county =
			extractFieldFromDeedText(sample.summary, 'County') ||
			sample.baseTitle.match(/^\[([^\]]+)\]/)?.[1] ||
			sample.baseTitle.split(':')[0]?.trim() ||
			'';
		const docType = extractFieldFromDeedText(sample.summary, 'Type');
		const legal = extractFieldFromDeedText(sample.summary, 'Legal');
		const isFullOkcrSummary = /-\s*Instrument:/i.test(sample.summary);
		const grantor = isFullOkcrSummary ? extractFieldFromDeedText(sample.summary, 'Grantor') : '';
		const grantee = isFullOkcrSummary ? extractFieldFromDeedText(sample.summary, 'Grantee') : '';
		const partySummary =
			grantor || grantee
				? `Grantor: ${grantor || '—'} → Grantee: ${grantee || '—'}`
				: list
						.map((x) => {
							const cleanParty = x.partyName.replace(/\.\s*Exact name match.*$/i, '').trim();
							return `${x.role}: ${cleanParty || x.profileId}`;
						})
						.join('; ');
		const desc = [
			sample.eventDate ? `${sample.baseTitle} (${sample.eventDate})` : sample.baseTitle,
			partySummary,
			legal ? `Legal: ${legal.slice(0, 120)}` : '',
		]
			.filter(Boolean)
			.join(' — ')
			.slice(0, 340);
		const docTypeCounty = [docType, county].filter(Boolean).join(' · ');

		for (let i = 0; i < list.length; i++) {
			for (let j = i + 1; j < list.length; j++) {
				recordPair(
					list[i]!.profileId,
					list[i]!.role,
					list[j]!.profileId,
					list[j]!.role,
					docTypeCounty,
					sample.eventDate,
					desc,
				);
			}
		}
	}

	// 1b. Also scan embedded Grantor/Grantee fields inside full OKCR timeline summaries
	// so counterparties in profiles.sqlite are linked even if only one side had a timeline entry.
	for (const r of tlRows) {
		const sum = String(r.summary || '');
		if (!/-\s*Instrument:/i.test(sum)) continue;
		const county = extractFieldFromDeedText(sum, 'County') || String(r.title || '').match(/^\[([^\]]+)\]/)?.[1] || '';
		const docType = extractFieldFromDeedText(sum, 'Type');
		const instrument = extractFieldFromDeedText(sum, 'Instrument');
		const legal = extractFieldFromDeedText(sum, 'Legal');
		const grantorRaw = extractFieldFromDeedText(sum, 'Grantor');
		const granteeRaw = extractFieldFromDeedText(sum, 'Grantee');
		const dateIso = parseDeedRecordedIso(r.event_date);
		const checkSide = (sideRaw: string, sideRole: string) => {
			if (!sideRaw) return;
			for (const part of sideRaw.split(/[;/|]/)) {
				const norm = normalizeText(part);
				if (!isSafeDeedPartyKey(norm)) continue;
				let hits = nameIndex.get(norm) || [];
				hits = preferChaseNaAmongHits(part, hits, slugById);
				hits = preferPrattWhitneyAmongHits(part, hits, slugById);
				hits = preferBnyMellonTrustAmongHits(part, hits, slugById);
				const syncCtx = `${r.title || ''}\n${sum}\n${grantorRaw || ''}\n${granteeRaw || ''}`;
				hits = preferCommunityStateBankAmongHits(part, hits, slugById, {
					county,
					text: syncCtx,
				});
				hits = filterBeaDeedHits(part, hits, slugById, syncCtx);
				if (hits.length !== 1) continue;
				const peerId = hits[0]!;
				if (peerId === r.profile_id) continue;
				const otherRole = sideRole === 'Grantor' ? 'Grantee' : 'Grantor';
				const head = [county, docType, instrument].filter(Boolean).join(' ') || String(r.title || '');
				const desc = [
					dateIso ? `${head} (${dateIso})` : head,
					`Grantor: ${grantorRaw || '—'} → Grantee: ${granteeRaw || '—'}`,
					legal ? `Legal: ${legal.slice(0, 120)}` : '',
				]
					.filter(Boolean)
					.join(' — ')
					.slice(0, 340);
				recordPair(
					r.profile_id,
					otherRole,
					peerId,
					sideRole,
					[docType, county].filter(Boolean).join(' · '),
					dateIso,
					desc,
				);
			}
		};
		checkSide(grantorRaw, 'Grantor');
		checkSide(granteeRaw, 'Grantee');
	}

	// 2. Also scan ## Land Deeds markdown sections inside profiles.summary for exact Grantor/Grantee matches
	const summaryRows = pdb
		.prepare(`SELECT id, name, summary FROM profiles WHERE summary LIKE '%## Land Deeds%'`)
		.all() as Array<{ id: string; name: string; summary: string }>;

	for (const prof of summaryRows) {
		const idx = prof.summary.indexOf('## Land Deeds');
		if (idx === -1) continue;
		const section = prof.summary.slice(idx);
		let currentCounty = '';
		for (const line of section.split('\n')) {
			const h3 = line.match(/^###\s+([^(]+?)(?:\s*\(\d+\))?\s*$/);
			if (h3) {
				currentCounty = h3[1]!.trim();
				continue;
			}
			// - **2024-03-05** — WD (`I-2024-001`) *(Cargill grantor)*: GRANTOR A → GRANTEE B · _Legal_
			const bm = line.match(/^-\s+\*\*([^*]+)\*\*\s+[—–-]\s+([^:]+):\s*(.+?)\s*(?:→|->)\s*(.+)$/);
			if (!bm) continue;
			summaryDeedBulletsScanned += 1;
			const dateIso = parseDeedRecordedIso(bm[1]);
			const docHead = bm[2]!.replace(/\*\([^)]*\)\*/g, '').replace(/`/g, '').trim();
			const grantorRaw = bm[3]!.trim();
			const granteePart = bm[4]!.split('·')[0]!.trim();
			const legalPart = bm[4]!.includes('·')
				? bm[4]!.split('·').slice(1).join('·').replace(/_/g, '').trim()
				: '';

			const checkSide = (sideRaw: string, role: string) => {
				for (const part of sideRaw.split(/[;/|]/)) {
					const norm = normalizeText(part);
					if (!isSafeDeedPartyKey(norm)) continue;
					let hits = nameIndex.get(norm) || [];
					hits = preferChaseNaAmongHits(part, hits, slugById);
					hits = preferPrattWhitneyAmongHits(part, hits, slugById);
					hits = preferBnyMellonTrustAmongHits(part, hits, slugById);
					const mdCtx = `${currentCounty} ${docHead} ${line}\n${grantorRaw}\n${granteePart}`;
					hits = preferCommunityStateBankAmongHits(part, hits, slugById, {
						county: currentCounty,
						text: mdCtx,
					});
					hits = filterBeaDeedHits(part, hits, slugById, mdCtx);
					if (hits.length !== 1) continue;
					const peerId = hits[0]!;
					if (peerId === prof.id) continue;
					const otherRole = role === 'Grantor' ? 'Grantee' : 'Grantor';
					const desc = [
						`${currentCounty ? `${currentCounty} ` : ''}${docHead}${dateIso ? ` (${dateIso})` : ''}`,
						`Grantor: ${grantorRaw} → Grantee: ${granteePart}`,
						legalPart ? `Legal: ${legalPart.slice(0, 120)}` : '',
					]
						.filter(Boolean)
						.join(' — ')
						.slice(0, 340);
					recordPair(
						prof.id,
						otherRole,
						peerId,
						role,
						[docHead.split(' ')[0] || '', currentCounty].filter(Boolean).join(' · '),
						dateIso,
						desc,
					);
				}
			};
			checkSide(grantorRaw, 'Grantor');
			checkSide(granteePart, 'Grantee');
		}
	}

	let pairsLinked = 0;
	if (!opts?.dryRun) {
		for (const agg of pairMap.values()) {
			const ordered = [...agg.descs].sort((a, b) => {
				const da = a.date || '';
				const db = b.date || '';
				if (da && !db) return -1;
				if (!da && db) return 1;
				if (da !== db) return db.localeCompare(da);
				return b.desc.length - a.desc.length;
			});
			const evidenceNote = ordered
				.map((d) => d.desc)
				.filter(Boolean)
				.join('\n\n')
				.slice(0, 2000);
			if (isOklahomaCountyMultiGrantorBoilerplate(evidenceNote)) {
				skippedWeakDocKeys += 1;
				continue;
			}
			// No Connected Profiles business_tie — deed info stays on Timeline + summary pins.
			pairsLinked += 1;
		}
	} else {
		pairsLinked = pairMap.size;
	}

	return {
		timelineDeedsGrouped,
		summaryDeedBulletsScanned,
		pairsLinked,
		skippedGenericMatches,
		skippedWeakDocKeys,
		skippedOversizedCliques,
	};
}

function pathResolveDeedsRp(deedsDir: string): string | null {
	const base = String(deedsDir || '').trim();
	if (!base) return null;
	const rp = base.endsWith('/records/RP') || base.endsWith('/records/RP/')
		? base.replace(/\/$/, '')
		: `${base.replace(/\/$/, '')}/records/RP`;
	return rp;
}
