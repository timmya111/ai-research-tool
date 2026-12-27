/**
 * Classify clerk legal_raw into a display kind.
 * Keep legal_raw verbatim; render "Survey:" vs "Legal:" from legal_kind.
 *
 * - tx_survey: original land-grant survey / abstract (e.g. BENJAMIN DYE SURVEY)
 * - tx_subdivision: urban TX subdivision + lot/block
 * - ok_plss: Oklahoma PLSS S-T-R
 * - ok_platted_lot: OK town/addition block/lot (e.g. TOWN OF OAKLAND B34 L8 Partial)
 */

export type DeedLegalKind =
	| 'tx_survey'
	| 'tx_subdivision'
	| 'ok_plss'
	| 'ok_platted_lot';

const OK_PLSS_RE =
	/\bS(?:ection)?\s*\d{1,2}\s+T\s*\d{1,3}\s*[NS]\s+R\s*\d{1,3}\s*[EW]\b|\bS\d{1,2}\s+T\d{1,3}[NS]\s+R\d{1,3}[EW]\b/i;
/** Compact OKCR PLSS shorthand: section-township-range (`19-14-3`, `29-12-6`). */
const OK_PLSS_COMPACT_RE = /^\s*\d{1,2}\s*-\s*\d{1,3}\s*-\s*\d{1,3}\s*$/;
const OK_PLATTED_RE =
	/\b(?:TOWN OF|ADDITION|ADDN\.?|AMENDED\s+PLAT|PLAT|ESTATES?|BLK\.?|BLOCK|LOT|L\d{1,4}|B\d{1,4}\s*L\d{1,4}|B\d{1,4}[A-Z]?\s+L\d{1,4})\b/i;
const TX_SURVEY_RE =
	/\bSURVEY\b|\bSRVY\b|\bSY\b|\bABSTRACT\s*(?:NO\.?|#)?\s*\d+\b|\bA-\d{1,5}\b/i;
const TX_SUBDIVISION_RE =
	/\b(?:SUBDIVISION|SUBD\b|SUB\/CON|LOT\s*\d+|LT\s+[A-Z0-9]+|BLOCK\s*\d+|L\d+\s*,?\s*B(?:LOCK)?\s*\d+)\b/i;
/** Clerk placeholders — leave legal_kind null (still keep legal_raw). */
const LEGAL_PLACEHOLDER_RE =
	/^(?:SEE\s+(?:INSTRUMENT|RECORD)\.?|MULTIPLE\s+PROPERTIES\s+SEE\s+INSTRUMENT\.?|NA\.?|TOWNSHIP:\s*\w+\.?|\[object Object\].*)$/i;

/** Display label for overview/timeline deed cards. */
export function deedLegalDisplayLabel(kind: DeedLegalKind | string | null | undefined): 'Survey' | 'Legal' {
	return String(kind || '') === 'tx_survey' ? 'Survey' : 'Legal';
}

export type OkPlattedLotParse = {
	system: 'plat';
	subdivision: string | null;
	block: string | null;
	/** Single lot token, or range start when contiguous (never explode L1-6). */
	lot: string | null;
	lotEnd: string | null;
	rangeStart: number | null;
	rangeEnd: number | null;
	isContiguousRange: boolean;
	partial: boolean;
	display: string | null;
	canonicalKey: string | null;
};

export type OkPlssParcelParse = {
	system: 'plss';
	section: number | null;
	township: string | null;
	range: string | null;
	aliquot: string | null;
	partial: boolean;
	/** Clerk-stated acreage when present — not a CAD polygon claim. */
	acres: number | null;
	display: string | null;
	canonicalKey: string | null;
};

export type OkDeedParcel = OkPlattedLotParse | OkPlssParcelParse;

function slugifyOkKeyPart(s: string): string {
	return String(s || '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/['']/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64);
}

function titleCaseSubdiv(subdivision: string): string {
	return subdivision
		.toLowerCase()
		.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Parse Oklahoma platted-subdivision shorthand (e.g. `PECAN VALLEY B1 L90`,
 * `TOWN OF OAKLAND B34 L8 Partial`, `MURRAY COLLEGE B84 L1-6`).
 * Contiguous lot spans stay as one record (`isContiguousRange`) — do not fabricate L1…L6 nodes.
 * Keep legal_raw verbatim; these fields are for formatters / GIS joins only.
 */
export function parseOkPlattedLot(legal: string | null | undefined): OkPlattedLotParse {
	const empty: OkPlattedLotParse = {
		system: 'plat',
		subdivision: null,
		block: null,
		lot: null,
		lotEnd: null,
		rangeStart: null,
		rangeEnd: null,
		isContiguousRange: false,
		partial: false,
		display: null,
		canonicalKey: null,
	};
	const raw = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/;+\s*$/g, '');
	if (!raw) return empty;
	const partial = /\bPartial\b/i.test(raw);
	const m =
		raw.match(
			/^(.+?)\s+B(?:LK\.?|LOCK)?\s*(\d+[A-Z]?)\s+L(?:OT)?\s*(\d+[A-Z]?)(?:\s*[-–—]\s*(\d+[A-Z]?))?\b/i,
		) ||
		raw.match(
			/^(.+?)\s+BLOCK\s*(\d+[A-Z]?)\s*,?\s*LOT\s*(\d+[A-Z]?)(?:\s*[-–—]\s*(\d+[A-Z]?))?\b/i,
		);
	if (!m) return { ...empty, partial };
	const subdivision = m[1]!
		.replace(/\b(?:ORIG(?:INAL)?|AMENDED\s+PLAT|PLAT OF|THE)\b/gi, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\bSUBDIVISION\b/gi, 'Subdivision')
		.replace(/\bADDN\.?\b/gi, 'Addition')
		.replace(/\bADDITION\b/gi, 'Addition');
	const block = String(m[2] || '').replace(/^0+/, '') || m[2] || null;
	const lot = String(m[3] || '').replace(/^0+/, '') || m[3] || null;
	const lotEndRaw = m[4] ? String(m[4]).replace(/^0+/, '') || m[4] : null;
	const startNum = lot && /^\d+$/.test(lot) ? Number(lot) : null;
	const endNum = lotEndRaw && /^\d+$/.test(lotEndRaw) ? Number(lotEndRaw) : null;
	const isContiguousRange =
		startNum != null && endNum != null && endNum > startNum && !/[A-Z]/i.test(String(lot));
	const titleCase = titleCaseSubdiv(subdivision).replace(/'S\b/g, "'s");
	const lotLabel = isContiguousRange ? `Lots ${startNum}-${endNum}` : `Lot ${lot}`;
	const display =
		titleCase && block && lot
			? `${titleCase}, Block ${block}, ${lotLabel}${partial ? ' (Partial)' : ''}`
			: null;
	const lotKey = isContiguousRange ? `l${startNum}-${endNum}` : `l${slugifyOkKeyPart(lot || '')}`;
	const canonicalKey =
		titleCase && block && lot
			? `plat:${slugifyOkKeyPart(titleCase)}:b${slugifyOkKeyPart(block)}:${lotKey}${
					partial ? ':partial' : ''
				}`
			: null;
	return {
		system: 'plat',
		subdivision: titleCase || null,
		block,
		lot,
		lotEnd: isContiguousRange ? String(endNum) : null,
		rangeStart: isContiguousRange ? startNum : null,
		rangeEnd: isContiguousRange ? endNum : null,
		isContiguousRange,
		partial,
		display,
		canonicalKey,
	};
}

/** Aliquot: quarter calls and half-section marks (SE, SE SW, S2 NE NW, …). */
const OK_PLSS_TOKEN_COMPACT_RE =
	/\bS(\d{1,2})\s+T(\d{1,3}[NS])\s+R(\d{1,3}[EW])\s+((?:[NESW]{1,2}2?)(?:\s+[NESW]{1,2}2?)*)(?:\s*\bPartial\b)?(?:\s+Containing\s+([\d.]+)\s*Acre)?/gi;

const OK_PLAT_TOKEN_RE =
	/([A-Z0-9][A-Z0-9 '&./-]{1,80}?)\s+B(?:LK\.?|LOCK)?\s*(\d+[A-Z]?)\s+L(?:OT)?\s*(\d+[A-Z]?)(?:\s*[-–—]\s*(\d+[A-Z]?))?\b/gi;

/**
 * Parse one or more Oklahoma PLSS aliquot tokens from a Legal line.
 * Emits one record per distinct S/T/R + aliquot (Partial flagged) — never invents CAD polygons.
 */
export function parseOkPlssParcels(legal: string | null | undefined): OkPlssParcelParse[] {
	const raw = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw || !OK_PLSS_RE.test(raw)) return [];
	const out: OkPlssParcelParse[] = [];
	const seen = new Set<string>();
	const re = new RegExp(OK_PLSS_TOKEN_COMPACT_RE.source, 'gi');
	let m: RegExpExecArray | null;
	while ((m = re.exec(raw)) !== null) {
		const section = Number(m[1]);
		const township = String(m[2] || '')
			.replace(/\s+/g, '')
			.toUpperCase();
		const range = String(m[3] || '')
			.replace(/\s+/g, '')
			.toUpperCase();
		const aliquot = String(m[4] || '')
			.replace(/\s+/g, ' ')
			.trim()
			.toUpperCase();
		// Detect Partial in the matched slice (look ahead from match)
		const slice = raw.slice(m.index, m.index + m[0].length + 16);
		const partial = /\bPartial\b/i.test(slice);
		const acres = m[5] != null && m[5] !== '' ? Number(m[5]) : null;
		const key = `plss:s${section}-t${township.toLowerCase()}-r${range.toLowerCase()}-${slugifyOkKeyPart(
			aliquot,
		)}${partial ? ':partial' : ''}`;
		const dedupe = `${key}|${acres ?? ''}`;
		if (seen.has(dedupe)) continue;
		seen.add(dedupe);
		const display = `S${section} T${township} R${range} ${aliquot}${
			partial ? ' Partial' : ''
		}${acres != null && Number.isFinite(acres) ? ` (${acres} ac)` : ''}`;
		out.push({
			system: 'plss',
			section: Number.isFinite(section) ? section : null,
			township,
			range,
			aliquot: aliquot || null,
			partial,
			acres: acres != null && Number.isFinite(acres) ? acres : null,
			display,
			canonicalKey: key,
		});
	}
	return out;
}

/**
 * Break an Oklahoma Legal string into structured parcel records.
 * Jurisdiction grammar: PLSS aliquots and/or platted B/L (ranges kept intact).
 */
export function parseOkDeedParcels(
	legal: string | null | undefined,
	opts?: { countyGeoKey?: string | null },
): OkDeedParcel[] {
	const raw = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/;+\s*$/g, '');
	if (!raw) return [];
	const geo = String(opts?.countyGeoKey || '')
		.trim()
		.toLowerCase();
	const prefix = geo ? `${geo}:` : 'ok:';

	const plss = parseOkPlssParcels(raw);
	if (plss.length) {
		return plss.map((p) => ({
			...p,
			canonicalKey: p.canonicalKey ? `${prefix}${p.canonicalKey}` : null,
		}));
	}

	// Scan every B/L token (handles `DAGGS B2 L15 … DAGGS B2 L16` multi-plat lines).
	const plats: OkDeedParcel[] = [];
	const seen = new Set<string>();
	const re = new RegExp(OK_PLAT_TOKEN_RE.source, 'gi');
	let m: RegExpExecArray | null;
	while ((m = re.exec(raw)) !== null) {
		// Skip trailing "N more…" clerk truncations as subdivisions
		if (/^\d+\s+more/i.test(m[1] || '')) continue;
		// Strip leading footage / partial crumbs from multi-plat scans ("N 40' DAGGS")
		const subdiv = String(m[1] || '')
			.replace(/^(?:[NESW]\s*\d+(?:\.\d+)?['′"]?\s+)+/i, '')
			.replace(/^(?:Partial|Exceptions?)\s+/i, '')
			.replace(/^.*?;\s*/s, '')
			.trim();
		if (!subdiv || /^\d+\s+more/i.test(subdiv)) continue;
		const p = parseOkPlattedLot(`${subdiv} B${m[2]} L${m[3]}${m[4] ? `-${m[4]}` : ''}`);
		if (!p.subdivision || !p.block || !p.lot) continue;
		const key = p.canonicalKey || `${p.subdivision}|${p.block}|${p.lot}|${p.lotEnd || ''}`;
		if (seen.has(key)) continue;
		seen.add(key);
		plats.push({
			...p,
			canonicalKey: p.canonicalKey ? `${prefix}${p.canonicalKey}` : null,
		});
	}
	if (plats.length) return plats;

	// Fallback: single-line parseOkPlattedLot
	const single = parseOkPlattedLot(raw);
	if (single.subdivision && single.block && single.lot) {
		return [
			{
				...single,
				canonicalKey: single.canonicalKey ? `${prefix}${single.canonicalKey}` : null,
			},
		];
	}
	return [];
}

/** us:ok:{county} from "Johnston County" / "Johnston". */
export function oklahomaCountyGeoKey(county: string | null | undefined): string | null {
	const c = String(county || '')
		.replace(/\s+County\b/i, '')
		.trim();
	if (!c) return null;
	return `us:ok:${slugifyOkKeyPart(c)}`;
}

/**
 * Infer legal_kind from state + verbatim legal_raw.
 * Prefer explicit kind when already set; otherwise classify.
 */
export function classifyDeedLegalKind(input: {
	state?: string | null;
	county?: string | null;
	legalRaw?: string | null;
	instrumentType?: string | null;
}): DeedLegalKind | null {
	const legal = String(input.legalRaw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!legal) return null;

	const state = String(input.state || '')
		.trim()
		.toUpperCase();
	const isTx =
		state === 'TX' ||
		state === 'TEXAS' ||
		/\bTEXAS\b/i.test(String(input.county || '')) ||
		false;
	const isOk =
		state === 'OK' ||
		state === 'OKLAHOMA' ||
		/\bOKLAHOMA\b/i.test(String(input.county || '')) ||
		false;

	// Strip clerk "Subdivision:" wrapper — Dallas PublicSearch dumps survey names there.
	const bare = legal
		.replace(/^Subdivision\s*[-–—:]?\s*(?:Name\s*:)?\s*/i, '')
		.replace(/\s*-\s*Filing fees:[\s\S]*$/i, '')
		.replace(/\s*\$[\d,]+(?:\.\d+)?\.?\s*$/g, '')
		.replace(/\s+INST\s+[\d\-]+\.?\s*$/i, '')
		.trim();

	if (!bare || LEGAL_PLACEHOLDER_RE.test(bare) || /\[object Object\]/i.test(bare)) {
		return null;
	}

	if (isOk || (!isTx && (OK_PLSS_RE.test(bare) || OK_PLSS_COMPACT_RE.test(bare)))) {
		if (OK_PLSS_RE.test(bare) || OK_PLSS_COMPACT_RE.test(bare)) return 'ok_plss';
		if (OK_PLATTED_RE.test(bare)) return 'ok_platted_lot';
	}

	if (isTx || TX_SURVEY_RE.test(bare) || TX_SUBDIVISION_RE.test(bare)) {
		// Collin/Dallas "… SY" / "… SRVY" survey abbreviations without lot/block.
		const looksLikeSurveyAbbrev =
			/\b(?:SY|SRVY)\b/i.test(bare) && !/\b(?:LOT|LT|BLOCK|L\d+|B\d+)\b/i.test(bare);
		// Survey name alone (or survey + abstract) without lot/block → tx_survey.
		const looksLikeSurveyName =
			(/\bSURVEY\b/i.test(bare) || looksLikeSurveyAbbrev) &&
			!/\b(?:LOT|LT|BLOCK|L\d+|B\d+)\b/i.test(bare);
		if (looksLikeSurveyName || (/\bABSTRACT\b/i.test(bare) && !TX_SUBDIVISION_RE.test(bare))) {
			return 'tx_survey';
		}
		if (TX_SUBDIVISION_RE.test(bare)) return 'tx_subdivision';
		// Rural TX abstract-only lines
		if (/\bA-\d{1,5}\b/i.test(bare)) return 'tx_survey';
		// Named plat rows that lack LOT/BLOCK tokens but have SUBD / numbered tract blocks
		if (/\bSUBD\b/i.test(bare) || /\b(?:AC|ACRES?)\b/i.test(bare)) return 'tx_subdivision';
		// Tyler grids: "SHERWOOD SHORES II 251-252 00002 0014" / "CENTRAL ONE TWENTY 2 …"
		if (
			isTx &&
			/[A-Za-z]/.test(bare) &&
			/\d{3,}/.test(bare) &&
			!LEGAL_PLACEHOLDER_RE.test(bare) &&
			bare.split(/\s+/).length >= 2
		) {
			return 'tx_subdivision';
		}
	}

	if (OK_PLSS_RE.test(bare) || OK_PLSS_COMPACT_RE.test(bare)) return 'ok_plss';
	if (OK_PLATTED_RE.test(bare)) return 'ok_platted_lot';
	if (/\bSURVEY\b/i.test(bare) && !/\b(?:LOT|BLOCK)\b/i.test(bare)) return 'tx_survey';

	return null;
}

/** Format pin suffix: " · Survey: …" or " · Legal: …" */
export function formatDeedLegalPinBit(
	legalRaw: string | null | undefined,
	kind: DeedLegalKind | string | null | undefined,
): string {
	let legal = String(legalRaw || '')
		.replace(/\s+/g, ' ')
		.replace(/\bSurvey-\s*Name\s*:\s*/gi, '')
		.replace(/\bSubdivision\s*[-–—]\s*Name\s*:/gi, 'Subdivision:')
		.replace(/;?\s*Survey-\s*\.?\s*$/i, '')
		.trim();
	if (!legal) return '';
	const label = deedLegalDisplayLabel(kind);
	return ` · ${label}: ${legal}`;
}

export type TxSubdivisionParcelParse = {
	system: 'tx_subdivision';
	subdivision: string | null;
	lot: string | null;
	block: string | null;
	display: string | null;
	canonicalKey: string | null;
};

/** Clean Collin/Dallas-style subdivision name (path, city+year+volume tails). */
export function cleanTxSubdivisionName(raw: string | null | undefined): string {
	let name = String(raw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!name) return '';
	// TrueProdigy path: NAME/CITY/RPLT/… → first segment
	if (name.includes('/')) {
		name = name.split('/')[0]!.trim();
	}
	// Strip trailing year + optional volume / volume-range
	name = name
		.replace(/\s+(?:19|20)\d{2}(?:\s+\d{1,6}(?:\s*[-–—]\s*\d{1,6})?)?\s*$/g, '')
		.trim();
	// City after plat keyword only (never strip ADDITION/ESTATES itself)
	name = name
		.replace(
			/\b(ADDITION|ADDN\.?|ESTATES?|HOMESITES?|HOMES|PLAT|SUBDIVISION|VILLAGE|CROSSING|PARK)\s+[A-Z][A-Za-z.'-]{1,24}$/i,
			'$1',
		)
		.trim();
	return name.replace(/\s+/g, ' ').trim();
}

/**
 * Parse TX PublicSearch / Collin "Subdivision: … Lot: … Block: …" into structured parcels.
 * Keeps subdivision even when Block is absent (e.g. GEO M WILSON Lot 3R).
 */
export function parseTxSubdivisionParcels(legal: string | null | undefined): TxSubdivisionParcelParse[] {
	const text = String(legal || '')
		.replace(/\s+/g, ' ')
		.replace(/\s*,?\s*Reference\s*[-–—:]\s*[^;]*/gi, '')
		.trim();
	if (!text) return [];
	const out: TxSubdivisionParcelParse[] = [];
	const seen = new Set<string>();
	const re =
		/Subdivision\s*:?\s*(?:Name\s*:)?\s*(.+?)\s+Lot\s*:?\s*([A-Za-z0-9-]+)(?:\s*,?\s*Block\s*:?\s*([A-Za-z0-9-]+))?/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const subdivision = cleanTxSubdivisionName(m[1] || '');
		const lot = String(m[2] || '').trim();
		const block = m[3] ? String(m[3]).trim() : null;
		if (!subdivision || !lot) continue;
		const display = block
			? `${subdivision} Lot ${lot} Block ${block}`
			: `${subdivision} Lot ${lot}`;
		const key = `txsub:${slugifyOkKeyPart(subdivision)}:l${slugifyOkKeyPart(lot)}${
			block ? `:b${slugifyOkKeyPart(block)}` : ''
		}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			system: 'tx_subdivision',
			subdivision,
			lot,
			block,
			display,
			canonicalKey: key,
		});
		if (out.length > 24) break;
	}
	return out;
}


export type TxSurveyParcelParse = {
	system: 'tx_survey';
	surveyName: string | null;
	surveyNumber: string | null;
	acres: number | null;
	acresPartial: boolean;
	acresRaw: string | null;
	display: string | null;
	canonicalKey: string | null;
};

/**
 * Parse TX PublicSearch / Grayson-style survey lines:
 *   Survey- Name: JM MANNING SUR Survey: 781 Acres: 5
 * Display drops the Survey- Name: clerk label and keeps the text.
 */
export function parseTxSurveyParcels(legal: string | null | undefined): TxSurveyParcelParse[] {
	const text = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!text) return [];
	const out: TxSurveyParcelParse[] = [];
	const seen = new Set<string>();
	const chunks = text.split(/\s*;\s*/).map((c) => c.trim()).filter(Boolean);
	const re =
		/(?:Survey-\s*Name\s*:\s*)?(.+?)(?:\s+Survey\s*:\s*(\d{1,6}))?(?:\s+Acres\s*:\s*(PT\s*)?([\d.]+))?\.?\s*$/i;
	for (const chunk of chunks) {
		if (/^Survey-\s*\.?$/i.test(chunk)) continue;
		const m = chunk.match(re);
		if (!m) continue;
		let name = String(m[1] || '')
			.replace(/\bSurvey-\s*Name\s*:\s*/gi, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (/^Subdivision\b/i.test(name)) continue;
		if (!name || name.length < 2) continue;
		const surveyNumber = m[2] ? String(m[2]).trim() : null;
		const acresPartial = Boolean(m[3]);
		const acresRaw = m[4] != null && String(m[4]).trim() !== '' ? String(m[4]).trim() : null;
		const acresNum = acresRaw != null && Number.isFinite(Number(acresRaw)) ? Number(acresRaw) : null;
		const hasSurveySignal =
			/\b(?:SUR|SURVEY|SRVY|SY)\b/i.test(name) ||
			Boolean(surveyNumber) ||
			acresNum != null ||
			/Survey-\s*Name\s*:/i.test(chunk);
		if (!hasSurveySignal) continue;
		name = name.replace(/\s+Survey\s*:?\s*$/i, '').trim();
		const acresBit =
			acresRaw != null ? ` Acres: ${acresPartial ? `PT ${acresRaw}` : acresRaw}` : '';
		const surveyBit = surveyNumber ? ` Survey: ${surveyNumber}` : '';
		const display = `${name}${surveyBit}${acresBit}`.replace(/\s+/g, ' ').trim();
		const key = `txsur:${slugifyOkKeyPart(name)}:${surveyNumber || ''}:${acresPartial ? 'pt' : ''}${
			acresRaw || ''
		}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			system: 'tx_survey',
			surveyName: name || null,
			surveyNumber,
			acres: acresNum,
			acresPartial,
			acresRaw,
			display,
			canonicalKey: key,
		});
		if (out.length > 24) break;
	}
	return out;
}
