/**
 * Structured deed instrument lane inside profiles_deeds.sqlite.
 * Stage 1: index/metadata from search snippets + detail pages.
 * Stage 2: OCR for legal_raw / truncated parties (ocr_status queue).
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { listBankLineage } from '@/lib/research/profiles/bankLineage';
import { getProfilesDeedsDb } from '@/lib/research/profiles/deedsDb';
import {
	cleanDeedPartyName,
	countyNameKey,
	inferDeedStateFromCountyInstrument,
	isOkcrInstrumentId,
	parseCleanDeedParties,
	splitDeedCoParties,
} from '@/lib/research/profiles/deedPlaceInfer';
import { extractDeedInstrumentId } from '@/lib/research/profiles/landDeedLinkGuards';
import {
	applySuccessorCapacityToParties,
	classifyDeedSuccessorCapacity,
} from '@/lib/research/profiles/deedSuccessorCapacity';
import { getProfilesDeedsDbPath } from '@/lib/research/profiles/paths';
import {
	classifyDeedLegalKind,
	type DeedLegalKind,
} from '@/lib/research/profiles/deedLegalKind';

export type DeedOcrStatus = 'pending' | 'text_only' | 'ocr_done' | 'needs_review';
export type { DeedLegalKind };

export type DeedPartyRole =
	| 'GRANTOR'
	| 'GRANTEE'
	| 'TRUSTEE'
	| 'ASSIGNEE'
	| 'LENDER'
	| 'ACTING_PARTY'
	| 'REFERENCED_PREDECESSOR'
	| 'FDIC_RECEIVER'
	| 'OTHER';

export type DeedInstrumentInput = {
	state: string;
	county: string;
	instrumentNumber?: string | null;
	bookPage?: string | null;
	instrumentType?: string | null;
	recordedDate?: string | null;
	instrumentDate?: string | null;
	considerationUsd?: number | null;
	mortgageAmountUsd?: number | null;
	filingFeeUsd?: number | null;
	legalRaw?: string | null;
	/** tx_survey | tx_subdivision | ok_plss | ok_platted_lot — inferred when omitted. */
	legalKind?: DeedLegalKind | string | null;
	sectionNum?: string | null;
	township?: string | null;
	rangeDir?: string | null;
	sourceUrl?: string | null;
	detailFetchedAt?: string | null;
	ocrStatus?: DeedOcrStatus | null;
	pageCount?: number | null;
	rawJson?: unknown;
};

export type DeedPartyInput = {
	partyRole: DeedPartyRole;
	partyNameRaw: string;
	matchedProfileSlug?: string | null;
	matchConfidence?: number | null;
};

/** Normalize county for uid: "Pittsburg County" → "pittsburg". */
export function normalizeCountySlug(county: string | null | undefined): string {
	return countyNameKey(county)
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

/**
 * Strip display prefixes so OKCR detail URLs and I-* labels share one natural key.
 * Examples:
 *   I-2026-003388 → I-2026-003388
 *   2026-003388 → I-2026-003388 (OKCR path form)
 *   MTG I-2026-790195 → I-2026-790195
 */
export function normalizeInstrumentNumber(
	raw: string | null | undefined,
	opts: { state?: string } = {},
): string | null {
	let s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, ' ');
	if (!s) return null;
	s = s.replace(/^(?:MTG|REL(?:\s*MTG)?|MOD(?:\s*MTG)?|ASGN|ASSIGNMENT|WD|QCD|DOT|POA|WAIVER|SUBORD(?:INATION)?)\s+/i, '');
	s = s.replace(/^INSTRUMENT\s*[:#]?\s*/i, '');
	const okcr = s.match(/\bI-(\d{4})-(\d+)\b/);
	if (okcr) return `I-${okcr[1]}-${okcr[2]}`;
	// Garfield / some OK clerk indexes: "MTG 2020-11914" (no I- prefix)
	const bareYearDash = s.match(/\b(\d{4})-(\d{3,})\b/);
	if (bareYearDash) {
		const st = String(opts.state || '').toUpperCase();
		if (st === 'OK' || st === 'OKLAHOMA' || !st) {
			return `I-${bareYearDash[1]}-${bareYearDash[2]}`;
		}
		return `${bareYearDash[1]}-${bareYearDash[2]}`;
	}
	// TX short clerk forms: "23-00432"
	const shortTx = s.match(/\b(\d{2})-(\d{4,})\b/);
	if (shortTx) return `${shortTx[1]}-${shortTx[2]}`;
	const tx = s.match(/\b([A-Z]?\d{6,14})\b/);
	if (tx) return tx[1]!;
	const cleaned = s.replace(/[^\dA-Z-]/g, '');
	return cleaned.length >= 6 ? cleaned : null;
}

/** Build stable uid: ok:pittsburg:I-2026-011364 or tx:dallas:201800260207 */
export function buildInstrumentUid(opts: {
	state: string;
	county: string;
	instrumentNumber: string;
}): string {
	const st = /^tx|texas$/i.test(opts.state) ? 'tx' : /^ok|oklahoma$/i.test(opts.state) ? 'ok' : opts.state.toLowerCase().slice(0, 2);
	const county = normalizeCountySlug(opts.county) || 'unknown';
	const num = normalizeInstrumentNumber(opts.instrumentNumber, { state: st.toUpperCase() }) || opts.instrumentNumber;
	return `${st}:${county}:${num}`;
}

/** Parse OKCR detail URL → state/county/instrument. */
export function parseOkcrDetailUrl(url: string | null | undefined): {
	state: 'OK';
	county: string;
	instrumentNumber: string;
	okcrRecordId: string | null;
	sourceUrl: string;
} | null {
	const u = String(url || '').trim();
	const m = u.match(/okcountyrecords\.com\/detail\/([a-z0-9-]+)\/(\d{4}-\d+)(?:\/(\d+))?/i);
	if (!m) return null;
	const county = m[1]!.replace(/-/g, ' ');
	const instrumentNumber = `I-${m[2]}`;
	return {
		state: 'OK',
		county: county.replace(/\b\w/g, (c) => c.toUpperCase()),
		instrumentNumber,
		okcrRecordId: m[3] || null,
		sourceUrl: u.startsWith('http') ? u : `https://okcountyrecords.com/detail/${m[1]}/${m[2]}${m[3] ? `/${m[3]}` : ''}`,
	};
}

export function normalizePartyName(raw: string): string {
	return cleanDeedPartyName(raw)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export function isTruncatedPartyName(raw: string): boolean {
	const s = String(raw || '').trim();
	if (!s) return true;
	if (/,\s*$/.test(s)) return true;
	// OKCR index truncation markers — never treat as a finished party roster
	if (/\b\d+\s+more(?:…|\.\.\.)/i.test(s)) return true;
	if (/^\d+\s+more(?:…|\.\.\.)\s*$/i.test(s)) return true;
	if (/\b(?:BANCF|JPMORGAN CHASE BAN|BANK OF AMERIC|WELLS FAR)$/i.test(s)) return true;
	if (s.length <= 3) return true;
	return false;
}

export function inferInstrumentType(blob: string): string | null {
	const u = String(blob || '').toUpperCase();
	if (/\bSUBORD/.test(u)) return 'SUBORD';
	if (/\bWAIVER\b/.test(u)) return 'WAIVER';
	if (/\bPOWER OF ATTORNEY|\bPOA\b/.test(u)) return 'POA';
	if (/\bASSIGN(?:MENT)?|\bASGN\b/.test(u)) return 'ASSIGNMENT';
	if (/\bREL(?:EASE)?\s*MTG|\bRELEASE MORTGAGE|\bREL MTG\b/.test(u)) return 'REL MTG';
	if (/\bMOD(?:IFICATION)?\s*(?:OF\s*)?(?:MTG|MORTGAGE|AGREEMENT)/.test(u)) return 'MOD MTG';
	if (/\bMTG\b|\bMORTGAGE\b/.test(u)) return 'MTG';
	if (/\bDEED OF TRUST|\bDOT\b/.test(u)) return 'DOT';
	if (/\bWARRANTY DEED|\bWD\b/.test(u)) return 'WD';
	if (/\bQUITCLAIM|\bQCD\b/.test(u)) return 'QCD';
	if (/\bDEED\b/.test(u)) return 'DEED';
	return null;
}

/** Extract Oklahoma PLSS Sec-Twn-Rng fragments when present. */
export function parseOkPlss(legal: string | null | undefined): {
	sectionNum: string | null;
	township: string | null;
	rangeDir: string | null;
} {
	const s = String(legal || '');
	const m =
		s.match(/\bS(?:ec(?:tion)?)?[\s.-]*(\d{1,2})\s+T(?:wn|ownship)?[\s.-]*(\d{1,2}\s*[NS])\s+R(?:ange|ng)?[\s.-]*(\d{1,2}\s*[EW])\b/i) ||
		s.match(/\b(\d{1,2})\s*-\s*T(\d{1,2}[NS])\s*-\s*R(\d{1,2}[EW])\b/i) ||
		s.match(/\bS(\d{1,2})\s+T(\d{1,2}S)\s+R(\d{1,2}E)\b/i);
	if (!m) return { sectionNum: null, township: null, rangeDir: null };
	return {
		sectionNum: m[1] || null,
		township: m[2]?.replace(/\s+/g, '') || null,
		rangeDir: m[3]?.replace(/\s+/g, '') || null,
	};
}

function stateCode(state: string): string {
	if (/^tx|texas$/i.test(state)) return 'TX';
	if (/^ok|oklahoma$/i.test(state)) return 'OK';
	return state.toUpperCase().slice(0, 2);
}

/** Flatten PublicSearch/Tyler legal fields; never emit "[object Object]". */
function coerceDeedLegalText(v: unknown): string | null {
	if (v == null) return null;
	if (typeof v === 'string') {
		const s = v.replace(/\s+/g, ' ').trim();
		if (!s || /\[object Object\]/i.test(s) || /^unknown$/i.test(s)) return null;
		return s;
	}
	if (typeof v === 'number' || typeof v === 'boolean') {
		const s = String(v).trim();
		return s || null;
	}
	if (Array.isArray(v)) {
		const parts = v
			.map((x) => coerceDeedLegalText(x))
			.filter((x): x is string => Boolean(x));
		const uniq: string[] = [];
		const seen = new Set<string>();
		for (const p of parts) {
			const k = p.toLowerCase();
			if (seen.has(k)) continue;
			seen.add(k);
			uniq.push(p);
		}
		return uniq.length ? uniq.join('; ') : null;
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
				const got = coerceDeedLegalText(o[key]);
				if (got) return got;
			}
		}
		const bits: string[] = [];
		const subdiv = o.subdivisionName ?? o.subdivision ?? o.Subdivision;
		const survey = o.surveyName ?? o.survey ?? o.Survey;
		const lot = o.lot ?? o.Lot ?? o.lotNumber;
		const block = o.block ?? o.Block ?? o.blockNumber;
		const abstract = o.abstract ?? o.Abstract ?? o.abstractNumber;
		if (subdiv != null && String(subdiv).trim() && typeof subdiv !== 'object') {
			bits.push(String(subdiv).trim());
		}
		if (survey != null && String(survey).trim() && typeof survey !== 'object') {
			bits.push(`${String(survey).trim()} SURVEY`);
		}
		if (abstract != null && String(abstract).trim() && typeof abstract !== 'object') {
			bits.push(`Abstract ${String(abstract).trim()}`);
		}
		if (block != null && String(block).trim() && typeof block !== 'object') {
			bits.push(`Block ${String(block).trim()}`);
		}
		if (lot != null && String(lot).trim() && typeof lot !== 'object') {
			bits.push(`Lot ${String(lot).trim()}`);
		}
		const joined = bits.join(' ').replace(/\s+/g, ' ').trim();
		return joined || null;
	}
	return null;
}

function pickOcrStatus(input: DeedInstrumentInput, parties: DeedPartyInput[]): DeedOcrStatus {
	if (input.ocrStatus) return input.ocrStatus;
	const legal = String(input.legalRaw || '').trim();
	const truncated = parties.some((p) => isTruncatedPartyName(p.partyNameRaw));
	if (!parties.length || truncated || !legal) return 'pending';
	if (input.detailFetchedAt) return 'text_only';
	return 'text_only';
}

export function upsertDeedInstrument(
	input: DeedInstrumentInput,
	opts: { db?: DatabaseSync; parties?: DeedPartyInput[]; replaceParties?: boolean } = {},
): { instrumentUid: string; ocrStatus: DeedOcrStatus; inserted: boolean } {
	const db = opts.db || getProfilesDeedsDb();
	const st = stateCode(input.state);
	const county = String(input.county || '').replace(/\s+County$/i, '').trim() || 'Unknown';
	const num = normalizeInstrumentNumber(input.instrumentNumber, { state: st });
	if (!num) {
		throw new Error(`instrument_number required for ${st}/${county}`);
	}
	const instrumentUid = buildInstrumentUid({
		state: st,
		county,
		instrumentNumber: num,
	});
	const now = new Date().toISOString();
	const parties = opts.parties || [];
	const ocrStatus = pickOcrStatus(input, parties);
	const plss =
		input.sectionNum || input.township || input.rangeDir
			? {
					sectionNum: input.sectionNum || null,
					township: input.township || null,
					rangeDir: input.rangeDir || null,
				}
			: parseOkPlss(input.legalRaw);

	const existing = db.prepare(`SELECT instrument_uid FROM deed_instruments WHERE instrument_uid = ?`).get(instrumentUid) as
		| { instrument_uid?: string }
		| undefined;

	const rawJson =
		input.rawJson == null ? null : typeof input.rawJson === 'string' ? input.rawJson : JSON.stringify(input.rawJson);

	const legalKind =
		(input.legalKind as DeedLegalKind | null | undefined) ||
		classifyDeedLegalKind({
			state: st,
			county,
			legalRaw: input.legalRaw,
			instrumentType: input.instrumentType,
		});
	const legalLooksPartial =
		/\bPARTIAL\b/i.test(String(input.legalRaw || '')) ||
		/\bPARTIAL\b/i.test(String(input.instrumentType || ''));

	if (existing?.instrument_uid) {
		db.prepare(
			`UPDATE deed_instruments SET
        instrument_number = COALESCE(?, instrument_number),
        book_page = COALESCE(?, book_page),
        instrument_type = COALESCE(?, instrument_type),
        recorded_date = COALESCE(?, recorded_date),
        instrument_date = COALESCE(?, instrument_date),
        consideration_usd = COALESCE(?, consideration_usd),
        mortgage_amount_usd = COALESCE(?, mortgage_amount_usd),
        filing_fee_usd = COALESCE(?, filing_fee_usd),
        legal_raw = CASE
          WHEN ? IS NOT NULL AND length(?) > IFNULL(length(legal_raw), 0) THEN ?
          ELSE legal_raw END,
        legal_kind = COALESCE(?, legal_kind),
        is_partial_legal = CASE WHEN ? THEN 1 ELSE is_partial_legal END,
        section_num = COALESCE(?, section_num),
        township = COALESCE(?, township),
        range_dir = COALESCE(?, range_dir),
        source_url = COALESCE(?, source_url),
        detail_fetched_at = COALESCE(?, detail_fetched_at),
        ocr_status = ?,
        page_count = COALESCE(?, page_count),
        raw_json = COALESCE(?, raw_json),
        updated_at = ?
       WHERE instrument_uid = ?`,
		).run(
			num,
			input.bookPage || null,
			input.instrumentType || null,
			input.recordedDate || null,
			input.instrumentDate || null,
			input.considerationUsd ?? null,
			input.mortgageAmountUsd ?? null,
			input.filingFeeUsd ?? null,
			input.legalRaw || null,
			input.legalRaw || null,
			input.legalRaw || null,
			legalKind,
			legalLooksPartial ? 1 : 0,
			plss.sectionNum,
			plss.township,
			plss.rangeDir,
			input.sourceUrl || null,
			input.detailFetchedAt || null,
			ocrStatus,
			input.pageCount ?? null,
			rawJson,
			now,
			instrumentUid,
		);
	} else {
		db.prepare(
			`INSERT INTO deed_instruments (
        instrument_uid, state, county, instrument_number, book_page, instrument_type,
        recorded_date, instrument_date, consideration_usd, mortgage_amount_usd, filing_fee_usd,
        legal_raw, legal_kind, is_partial_legal, section_num, township, range_dir, source_url, detail_fetched_at,
        ocr_status, page_count, raw_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			instrumentUid,
			st,
			county,
			num,
			input.bookPage || null,
			input.instrumentType || null,
			input.recordedDate || null,
			input.instrumentDate || null,
			input.considerationUsd ?? null,
			input.mortgageAmountUsd ?? null,
			input.filingFeeUsd ?? null,
			input.legalRaw || null,
			legalKind,
			legalLooksPartial ? 1 : 0,
			plss.sectionNum,
			plss.township,
			plss.rangeDir,
			input.sourceUrl || null,
			input.detailFetchedAt || null,
			ocrStatus,
			input.pageCount ?? null,
			rawJson,
			now,
			now,
		);
	}

	if (opts.replaceParties !== false && parties.length) {
		replaceDeedParties(instrumentUid, parties, db);
	}

	return { instrumentUid, ocrStatus, inserted: !existing?.instrument_uid };
}

export function replaceDeedParties(
	instrumentUid: string,
	parties: DeedPartyInput[],
	db: DatabaseSync = getProfilesDeedsDb(),
): number {
	db.prepare(`DELETE FROM deed_parties WHERE instrument_uid = ?`).run(instrumentUid);
	const ins = db.prepare(
		`INSERT INTO deed_parties (instrument_uid, party_role, party_name_raw, party_name_norm, matched_profile_slug, match_confidence)
     VALUES (?, ?, ?, ?, ?, ?)`,
	);
	let n = 0;
	const seen = new Set<string>();
	for (const p of parties) {
		const raw = String(p.partyNameRaw || '').trim();
		if (!raw) continue;
		const norm = normalizePartyName(raw);
		if (!norm) continue;
		const key = `${p.partyRole}|${norm}`;
		if (seen.has(key)) continue;
		seen.add(key);
		ins.run(
			instrumentUid,
			p.partyRole,
			raw,
			norm,
			p.matchedProfileSlug || null,
			p.matchConfidence ?? null,
		);
		n += 1;
	}
	return n;
}

export function linkDeedToProfile(opts: {
	instrumentUid: string;
	profileId: string;
	entitySlug?: string | null;
	partyRole?: string | null;
	timelineEntryId?: string | null;
	db?: DatabaseSync;
}): void {
	const db = opts.db || getProfilesDeedsDb();
	const role = String(opts.partyRole || 'OTHER').toUpperCase();
	db.prepare(
		`INSERT INTO deed_profile_links (instrument_uid, profile_id, entity_slug, party_role, timeline_entry_id)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(instrument_uid, profile_id, party_role) DO UPDATE SET
       entity_slug = COALESCE(excluded.entity_slug, deed_profile_links.entity_slug),
       timeline_entry_id = COALESCE(excluded.timeline_entry_id, deed_profile_links.timeline_entry_id)`,
	).run(
		opts.instrumentUid,
		opts.profileId,
		opts.entitySlug || null,
		role,
		opts.timelineEntryId || null,
	);
}

/**
 * Stage-1 parse from a thin land_records timeline row (snippet-level).
 * Does not fetch detail pages — marks ocr_status pending when sparse/truncated.
 */
export function ingestTimelineDeedRow(row: {
	id: string;
	profile_id: string;
	event_date?: string | null;
	title?: string | null;
	summary?: string | null;
	geo_label?: string | null;
	metadata_json?: string | null;
	source_corpus?: string | null;
	entitySlug?: string | null;
}): { ok: true; instrumentUid: string; ocrStatus: DeedOcrStatus } | { ok: false; reason: string } {
	const title = String(row.title || '');
	const summary = String(row.summary || '');
	const blob = `${title}\n${summary}`;
	let meta: Record<string, unknown> = {};
	try {
		meta = JSON.parse(row.metadata_json || '{}') as Record<string, unknown>;
	} catch {
		meta = {};
	}

	const fromUrl = parseOkcrDetailUrl(String(meta.sourceUrl || meta.url || meta.okcrUrl || ''));
	const countyFromTitle =
		title.match(/\b([A-Za-z][A-Za-z\s]+?)\s+County\b/i)?.[1] ||
		String(meta.county || row.geo_label || '')
			.replace(/\s*,\s*(OK|TX|Oklahoma|Texas)\s*$/i, '')
			.replace(/\s+County\b/i, '')
			.trim();
	const namedStateEarly = String(meta.state || meta.stateCode || fromUrl?.state || '');
	const stateHint = inferDeedStateFromCountyInstrument({
		county: countyFromTitle || fromUrl?.county,
		instrument: String(meta.instrument || ''),
		blob,
		namedState: namedStateEarly || null,
	});
	const stateHintCode = stateCode(stateHint || (fromUrl ? 'OK' : ''));
	const instrument =
		normalizeInstrumentNumber(String(meta.instrument || meta.instrumentNumber || ''), {
			state: stateHintCode || undefined,
		}) ||
		(fromUrl ? normalizeInstrumentNumber(fromUrl.instrumentNumber, { state: 'OK' }) : null) ||
		extractDeedInstrumentId(title, summary) ||
		normalizeInstrumentNumber(title, { state: stateHintCode || undefined });
	if (!instrument) return { ok: false, reason: 'no_instrument_id' };

	const namedState = namedStateEarly;
	const stateName = inferDeedStateFromCountyInstrument({
		county: countyFromTitle || fromUrl?.county,
		instrument,
		blob,
		namedState: namedState || null,
	});
	const state = stateCode(stateName || (isOkcrInstrumentId(instrument) ? 'OK' : 'TX'));
	const county = (fromUrl?.county || countyFromTitle || 'Unknown').replace(/\s+County$/i, '').trim();

	const roleFromTitle = /\(Grantor\)/i.test(title)
		? 'GRANTOR'
		: /\(Grantee\)/i.test(title)
			? 'GRANTEE'
			: null;

	const parsed = parseCleanDeedParties(summary);
	const parties: DeedPartyInput[] = [];
	for (const name of splitDeedCoParties(parsed.grantor)) {
		parties.push({ partyRole: 'GRANTOR', partyNameRaw: name });
	}
	for (const name of splitDeedCoParties(parsed.grantee)) {
		parties.push({ partyRole: 'GRANTEE', partyNameRaw: name });
	}
	// Snippet-only rows: "Grantor: X. Exact name match…" or bare role pin from title.
	if (!parties.length) {
		const snipParty = cleanDeedPartyName(
			summary.match(/^(?:Grantor|Grantee)\s*:\s*([^.\n]+)/i)?.[1] || '',
		).replace(/\.+$/, '');
		if (snipParty && roleFromTitle) {
			parties.push({
				partyRole: roleFromTitle,
				partyNameRaw: snipParty,
				matchedProfileSlug: row.entitySlug || null,
				matchConfidence: row.entitySlug ? 0.7 : null,
			});
		}
	}

	const legalMatch = summary.match(/(?:·\s*)?Legal:\s*(.+)$/i) || summary.match(/\bLegal\s*:\s*(.+)$/i);
	const legalFromMeta = coerceDeedLegalText(meta.legal ?? meta.legalDescription ?? meta.legals);
	const legalRawCandidate = legalMatch ? legalMatch[1]!.trim() : legalFromMeta;
	const legalRaw =
		legalRawCandidate && !/\[object Object\]/i.test(legalRawCandidate) ? legalRawCandidate : null;

	const bookPage =
		summary.match(/\bBook\s*[:#]?\s*([0-9A-Z]+)(?:\s*(?:pp?\.?|pages?)\s*([0-9A-Z\-–]+))?/i) != null
			? [
					summary.match(/\bBook\s*[:#]?\s*([0-9A-Z]+)/i)?.[1],
					summary.match(/\bpp?\.?\s*([0-9A-Z\-–]+)/i)?.[1],
				]
					.filter(Boolean)
					.join(' / ')
			: String(meta.bookPage || '') || null;

	const recordedDate =
		String(meta.recordedDate || meta.recordingDate || '').trim() ||
		(/^\d{4}-\d{2}-\d{2}$/.test(String(row.event_date || '')) ? String(row.event_date) : null);
	const instrumentDateRaw = String(meta.instrumentDate || meta.executionDate || '').trim();
	const instrumentDate =
		instrumentDateRaw && !/^unknown$/i.test(instrumentDateRaw) ? instrumentDateRaw : null;

	const sourceUrl = fromUrl?.sourceUrl || String(meta.sourceUrl || meta.url || '') || null;
	const instrumentType =
		inferInstrumentType(blob) || String(meta.instrumentType || meta.type || '') || null;

	// Failed-bank / merger successor capacity via bank_lineage — validity gates before party write.
	const deedsDb = getProfilesDeedsDb();
	const lineageRows = listBankLineage(deedsDb, getProfilesDeedsDbPath());
	const capacity = classifyDeedSuccessorCapacity({
		title,
		summary,
		legalRaw,
		grantor: parsed.grantor,
		grantee: parsed.grantee,
		recordedDate,
		instrumentType,
		lineageRows,
	});
	if (capacity.validity.quarantine) {
		return {
			ok: false,
			reason: `capacity_quarantine:${capacity.validity.reasons.join(',') || 'unknown'}`,
		};
	}
	const routedParties = applySuccessorCapacityToParties(
		parties,
		capacity,
		lineageRows,
	) as DeedPartyInput[];

	// Never wipe a denser party set with a BANCFIRST-only / single-side snippet.
	// Store all roles when present; skip replace when incoming is one-sided thin.
	const roles = new Set(routedParties.map((p) => p.partyRole));
	const hasBothSides = roles.has('GRANTOR') && roles.has('GRANTEE');
	const hasCapacityRoles =
		roles.has('REFERENCED_PREDECESSOR') || roles.has('ACTING_PARTY') || roles.has('FDIC_RECEIVER');
	const result = upsertDeedInstrument(
		{
			state,
			county,
			instrumentNumber: instrument,
			bookPage,
			instrumentType,
			recordedDate,
			instrumentDate,
			legalRaw: capacity.validity.quarantine ? null : legalRaw,
			sourceUrl,
			rawJson: {
				timelineEntryId: row.id,
				sourceCorpus: row.source_corpus || null,
				snippet: true,
				meta,
				successorCapacity: {
					pattern: capacity.pattern,
					capacityModifiers: capacity.capacityModifiers,
					actingPartySlug: capacity.actingPartySlug,
					referencedPredecessorSlug: capacity.referencedPredecessorSlug,
					downstreamAssigneeSlug: capacity.downstreamAssigneeSlug,
					lineageId: capacity.lineageId,
					validity: capacity.validity,
					neverExtendPredecessorEndDate: true,
					notes: capacity.notes,
				},
			},
		},
		{ parties: routedParties, replaceParties: hasBothSides || hasCapacityRoles },
	);

	// Timeline-owner link. Capacity roles (ACTING_PARTY / REFERENCED_PREDECESSOR) are
	// stamped on deed_parties.matched_profile_slug; resolve acting-party profile_id in
	// cures / densify so we never attach JPM's role onto WaMu's profile_id by mistake.
	const ownerRole =
		capacity.referencedPredecessorSlug &&
		(row.entitySlug === capacity.referencedPredecessorSlug ||
			/washington-mutual/i.test(String(row.entitySlug || '')))
			? 'REFERENCED_PREDECESSOR'
			: roleFromTitle || 'OTHER';
	linkDeedToProfile({
		instrumentUid: result.instrumentUid,
		profileId: row.profile_id,
		entitySlug: row.entitySlug || capacity.referencedPredecessorSlug || null,
		partyRole: ownerRole,
		timelineEntryId: row.id,
	});

	return { ok: true, instrumentUid: result.instrumentUid, ocrStatus: result.ocrStatus };
}

/** Rows that need stage-2 OCR / detail fetch. */
export function listOcrPendingInstruments(opts: { limit?: number; db?: DatabaseSync } = {}): Array<{
	instrument_uid: string;
	state: string;
	county: string;
	instrument_number: string | null;
	source_url: string | null;
	ocr_status: string;
}> {
	const db = opts.db || getProfilesDeedsDb();
	const lim = Math.max(1, Math.min(50_000, opts.limit ?? 500));
	return db
		.prepare(
			`SELECT instrument_uid, state, county, instrument_number, source_url, ocr_status
       FROM deed_instruments
       WHERE ocr_status IN ('pending', 'needs_review')
          OR legal_raw IS NULL
          OR legal_raw = ''
       ORDER BY updated_at DESC
       LIMIT ?`,
		)
		.all(lim) as Array<{
		instrument_uid: string;
		state: string;
		county: string;
		instrument_number: string | null;
		source_url: string | null;
		ocr_status: string;
	}>;
}

export function countInstrumentsForProfile(profileId: string, db: DatabaseSync = getProfilesDeedsDb()): number {
	const row = db
		.prepare(`SELECT COUNT(DISTINCT instrument_uid) AS n FROM deed_profile_links WHERE profile_id = ?`)
		.get(profileId) as { n?: number };
	return Number(row?.n || 0);
}

/** Stable hash for image page re-OCR idempotency (store in raw_json.pageHashes). */
export function hashDeedPageBytes(buf: Buffer | Uint8Array): string {
	return createHash('sha256').update(buf).digest('hex');
}
