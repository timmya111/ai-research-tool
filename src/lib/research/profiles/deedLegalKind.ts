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

/**
 * Parse Oklahoma platted-subdivision shorthand (e.g. `PECAN VALLEY B1 L90`,
 * `TOWN OF OAKLAND B34 L8 Partial`, `PORTMAN SUBDIVISION B1 L44`).
 * Keep legal_raw verbatim; these fields are for formatters / GIS joins only.
 */
export function parseOkPlattedLot(legal: string | null | undefined): {
	subdivision: string | null;
	block: string | null;
	lot: string | null;
	partial: boolean;
	display: string | null;
} {
	const raw = String(legal || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!raw) {
		return { subdivision: null, block: null, lot: null, partial: false, display: null };
	}
	const partial = /\bPartial\b/i.test(raw);
	const m =
		raw.match(
			/^(.+?)\s+B(?:LK\.?|LOCK)?\s*(\d+[A-Z]?)\s+L(?:OT)?\s*(\d+[A-Z]?)\b/i,
		) ||
		raw.match(
			/^(.+?)\s+BLOCK\s*(\d+[A-Z]?)\s*,?\s*LOT\s*(\d+[A-Z]?)\b/i,
		);
	if (!m) {
		return { subdivision: null, block: null, lot: null, partial, display: null };
	}
	const subdivision = m[1]!
		.replace(/\b(?:ORIG(?:INAL)?|AMENDED\s+PLAT|PLAT OF|THE)\b/gi, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\bSUBDIVISION\b/gi, 'Subdivision')
		.replace(/\bADDN\.?\b/gi, 'Addition')
		.replace(/\bADDITION\b/gi, 'Addition');
	const block = String(m[2] || '').replace(/^0+/, '') || m[2] || null;
	const lot = String(m[3] || '').replace(/^0+/, '') || m[3] || null;
	const titleCase = subdivision
		.toLowerCase()
		.replace(/\b[a-z]/g, (c) => c.toUpperCase());
	const display =
		titleCase && block && lot
			? `${titleCase}, Block ${block}, Lot ${lot}${partial ? ' (Partial)' : ''}`
			: null;
	return {
		subdivision: titleCase || null,
		block,
		lot,
		partial,
		display,
	};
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
	const legal = String(legalRaw || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!legal) return '';
	const label = deedLegalDisplayLabel(kind);
	return ` · ${label}: ${legal}`;
}
