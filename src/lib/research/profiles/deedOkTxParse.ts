/**
 * Deterministic OK + TX deed party/parcel parser.
 * Handles OKCountyRecords comma-flipped names + jammed multi-entity sides,
 * TX semicolon parties / Subdivision·Lot·Block / Survey-, and OKCR "N more…" truncation.
 * Does not call an LLM — truncation markers set hasTruncation for a live detail lookup.
 */
export type PartyKind = 'person' | 'firm' | 'trust' | 'government' | 'truncated_marker';

export interface ParsedParty {
	raw: string;
	normalized: string; // Firstname Middle Lastname for people
	kind: PartyKind;
	isNominee?: boolean;
}

export interface ParsedParcel {
	raw: string;
	system: 'ok_plss' | 'ok_plat' | 'tx_plat' | 'tx_survey' | 'unknown';
	section?: string;
	township?: string;
	range?: string;
	aliquot?: string;
	subdivision?: string;
	block?: string;
	lots?: string;
	isPartial: boolean;
	isContiguousRange?: boolean;
}

export interface ParsedDeed {
	state: 'OK' | 'TX';
	county: string;
	instrumentType: string;
	instrumentNumber: string;
	recordedDate?: string;
	grantors: ParsedParty[];
	grantees: ParsedParty[];
	parcels: ParsedParcel[];
	hasTruncation: boolean;
}

const FIRM_RE =
	/\b(LLC|L\.L\.C\.|INC\.?|CORP\.?|CORPORATION|LP|L\.P\.|LLP|BANK|NA|N\.A\.|COMPANY|CO\.?|HOLDINGS|INVESTMENTS|ENTERPRISES|GROUP|MORTGAGE|SYSTEMS|MERS|QOZB|AUTHORITY|PROPERTIES|PARTNERS|ASSOCIATION)\b/i;
const TRUST_RE = /\b(TRUST|TR|REVOCABLE|LIVING TRUST|FAMILY TRUST|ESTATE)\b/i;
const GOV_RE =
	/\b(COUNTY|CITY OF|STATE OF|DEPARTMENT|DISTRICT|COURT|UNITED STATES|FDIC|FANNIE MAE|FREDDIE MAC|HOUSING AUTHORITY)\b/i;
const TRUNC_RE = /\b(\d+\s+more(?:…|\.\.\.))(?=\s|$)/i;

function titleCase(str: string): string {
	return str
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => {
			if (/^(llc|lp|llp|na|qozb|mers|fdic|trs?)$/i.test(w)) return w.toUpperCase();
			return w.charAt(0).toUpperCase() + w.slice(1);
		})
		.join(' ');
}

/**
 * Classifies and normalizes a single party string.
 * OK format: "COOK, ALFRED DALE" -> "Alfred Dale Cook"
 * TX format: "WADE MICHAEL WILLIAM" -> "Michael William Wade" (when no comma)
 */
export function normalizeParty(rawInput: string, state: 'OK' | 'TX'): ParsedParty {
	const raw = rawInput.trim().replace(/^[,;\s]+|[,;\s]+$/g, '');
	if (!raw) return { raw: '', normalized: '', kind: 'person' };

	if (TRUNC_RE.test(raw)) {
		return { raw, normalized: raw, kind: 'truncated_marker' };
	}

	const isNominee = /\bNOMINEE\b/i.test(raw);
	if (TRUST_RE.test(raw) && !/\bBANK\b/i.test(raw)) {
		return { raw, normalized: titleCase(raw), kind: 'trust', isNominee };
	}
	if (GOV_RE.test(raw)) {
		return { raw, normalized: titleCase(raw), kind: 'government', isNominee };
	}
	if (FIRM_RE.test(raw)) {
		return { raw, normalized: titleCase(raw), kind: 'firm', isNominee };
	}

	// Person: flip LAST, FIRST MIDDLE -> FIRST MIDDLE LAST
	if (raw.includes(',')) {
		const [last, rest] = raw.split(',', 2).map((s) => s.trim());
		const ordered = [rest, last].filter(Boolean).join(' ');
		return { raw, normalized: titleCase(ordered), kind: 'person' };
	}

	// TX space-delimited person format: "LAST FIRST [MIDDLE]"
	if (state === 'TX') {
		const parts = raw.split(/\s+/).filter(Boolean);
		if (parts.length >= 2) {
			const [last, ...firstMid] = parts;
			return { raw, normalized: titleCase([...firstMid, last].join(' ')), kind: 'person' };
		}
	}

	return { raw, normalized: titleCase(raw), kind: 'person' };
}

/**
 * Splits a concatenated party side (`;` in TX densify, or jammed OK index text).
 */
export function splitParties(rawSide: string, state: 'OK' | 'TX'): ParsedParty[] {
	const cleaned = rawSide.trim();
	if (!cleaned) return [];

	const truncMatches = cleaned.match(TRUNC_RE);
	const withoutTrunc = cleaned.replace(TRUNC_RE, '').trim();

	let chunks: string[];
	if (withoutTrunc.includes(';')) {
		chunks = withoutTrunc
			.split(';')
			.map((s) => s.trim())
			.filter(Boolean);
	} else {
		// OK index often concatenates entities without semicolons:
		// Split after corporate suffixes (LLC, TRUST) OR before "SURNAME, FIRST"
		chunks = withoutTrunc
			.split(/(?<=\b(?:LLC|INC|CORP|TRUST|NA|N\.A\.|BANK))\s+|(?=\b[A-Z][A-Z'-]+,\s+[A-Z])/)
			.map((s) => s.trim())
			.filter(Boolean);
	}

	const parsed = chunks.map((c) => normalizeParty(c, state));
	if (truncMatches) {
		parsed.push({
			raw: truncMatches[0]!,
			normalized: truncMatches[0]!,
			kind: 'truncated_marker',
		});
	}
	return parsed;
}

/**
 * Parses legal descriptions for OK (PLSS / B# L#) and TX (Subdivision / Survey).
 */
export function parseParcels(legalRaw: string, state: 'OK' | 'TX'): ParsedParcel[] {
	const parts = legalRaw
		.split(/\s*·\s*|\s*;\s*/)
		.map((s) => s.trim())
		.filter(Boolean);

	const seen = new Set<string>();
	const out: ParsedParcel[] = [];

	for (const part of parts) {
		if (seen.has(part.toUpperCase())) continue;
		seen.add(part.toUpperCase());

		const isPartial = /\bPARTIAL\b/i.test(part);

		const plss = part.match(/\bS(\d{1,2})\s+T(\d{1,2}[NS])\s+R(\d{1,2}[EW])\s*(.*)$/i);
		if (plss) {
			out.push({
				raw: part,
				system: 'ok_plss',
				section: plss[1],
				township: plss[2]!.toUpperCase(),
				range: plss[3]!.toUpperCase(),
				aliquot: plss[4]!.replace(/\bPARTIAL\b/i, '').trim().toUpperCase(),
				isPartial,
			});
			continue;
		}

		if (state === 'OK') {
			const okPlat = part.match(/^(.*?)(?:\s+B(\d+[A-Z]?))?\s+L([\d,\-\s]+)$/i);
			if (okPlat) {
				const lots = okPlat[3]!.trim();
				out.push({
					raw: part,
					system: 'ok_plat',
					subdivision: titleCase(okPlat[1]!),
					block: okPlat[2],
					lots,
					isPartial,
					isContiguousRange: lots.includes('-'),
				});
				continue;
			}
		}

		if (/\bSURVEY\b|\bSUR\b/i.test(part)) {
			out.push({ raw: part, system: 'tx_survey', isPartial });
			continue;
		}

		const txLot = part.match(/\bLot:?\s*([A-Z0-9-]+)\b/i);
		const txBlk = part.match(/\bBlock:?\s*([A-Z0-9-]+)\b/i);
		if (state === 'TX' && (txLot || txBlk || /\bSUBDIVISION|ADDITION|RPLT\b/i.test(part))) {
			out.push({
				raw: part,
				system: 'tx_plat',
				subdivision: part
					.replace(/^Subdivision:?\s*/i, '')
					.split(/Lot:|Block:/i)[0]!
					.trim()
					.replace(/[,/]+$/, ''),
				block: txBlk?.[1],
				lots: txLot?.[1],
				isPartial,
			});
			continue;
		}

		out.push({ raw: part, system: 'unknown', isPartial });
	}

	return out;
}

/**
 * Main entry for a raw multi-line deed block (compact UI / index shape).
 */
export function parseDeedBlock(block: string): ParsedDeed {
	const lines = block
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);

	const headerIdx = lines.findIndex((l) => l.includes('·') && /\b(OK|TX)\b/.test(l));
	const recordedDate = headerIdx > 0 ? lines[headerIdx - 1] : undefined;
	const [countyState = '', instrumentType = '', instrumentNumber = ''] = (lines[headerIdx] || '')
		.split('·')
		.map((s) => s.trim());

	const [county = '', stateRaw = 'OK'] = countyState.split(',').map((s) => s.trim());
	const state: 'OK' | 'TX' = stateRaw.toUpperCase() === 'TX' ? 'TX' : 'OK';

	const partyLine = lines[headerIdx + 1] || '';
	const [rawGrantor = '', rawGrantee = ''] = partyLine.split('↔').map((s) => s.trim());

	const legalLine = lines.find((l) => /^Legal\s+/i.test(l))?.replace(/^Legal\s+/i, '') || '';

	const grantors = splitParties(rawGrantor, state);
	const grantees = splitParties(rawGrantee, state);

	return {
		state,
		county,
		instrumentType: instrumentType.toUpperCase(),
		instrumentNumber,
		recordedDate,
		grantors,
		grantees,
		parcels: parseParcels(legalLine, state),
		hasTruncation: [...grantors, ...grantees].some((p) => p.kind === 'truncated_marker'),
	};
}

/** True when a party side still carries an OKCR "N more…" marker — needs detail fetch. */
export function partySideNeedsLiveLookup(rawSide: string): boolean {
	return TRUNC_RE.test(String(rawSide || ''));
}
