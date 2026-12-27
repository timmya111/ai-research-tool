/**
 * Curated deed-legal approaches by state (+ optional county override).
 *
 * Deterministic parsers own the happy path (see deedLegalKind.ts).
 * Ollama fills gaps via DEED_LEGAL_EXTRACT_SCHEMA (format= + temperature 0) —
 * never free-form DB/web access; never invent parcels absent from tool payloads.
 */

import type { DeedLegalKind } from '@/lib/research/profiles/deedLegalKind';

export type DeedLegalParserId =
	| 'parseTxSurveyParcels'
	| 'parseTxSubdivisionParcels'
	| 'parseOkDeedParcels';

export type DeedLegalCuratedApproach = {
	id: string;
	state: 'TX' | 'OK';
	/** Empty / omitted = statewide default for this kind. County overrides win when listed. */
	counties?: string[];
	kind: DeedLegalKind;
	/** Clerk / PublicSearch field shapes we already see in the wild. */
	clerkPatterns: string[];
	/** Human display rule (deterministic cleanup before Maps / Timeline). */
	displayRule: string;
	parser: DeedLegalParserId;
	notes?: string;
};

/**
 * Prefer county-specific rows when `county` matches; else statewide for `state`+kind.
 * Order matters for fallbacks within a state.
 */
export const DEED_LEGAL_CURATED_APPROACHES: readonly DeedLegalCuratedApproach[] = [
	{
		id: 'tx-survey-publicsearch-name',
		state: 'TX',
		// Observed: Grayson, Denton, Dallas, Bexar (Survey- Name: … Survey: N Acres: N)
		counties: ['Grayson', 'Denton', 'Dallas', 'Bexar', 'Tarrant', 'Collin'],
		kind: 'tx_survey',
		clerkPatterns: [
			'Survey- Name: {SURVEY_NAME} Survey: {N} Acres: {ACRES}',
			'Survey-  Name: {SURVEY_NAME} Survey: {N} Acres: PT {ACRES}',
		],
		displayRule:
			'Strip the "Survey- Name:" / "Survey-  Name:" clerk label; keep name + Survey: N + Acres: N. Drop trailing incomplete "Survey- ." stubs. UI label is already Survey — do not repeat Survey- Name.',
		parser: 'parseTxSurveyParcels',
		notes: 'TX PublicSearch / Tyler rural survey abstracts. Collin also emits Subdivision: Lot: Block: for plats.',
	},
	{
		id: 'tx-survey-statewide',
		state: 'TX',
		kind: 'tx_survey',
		clerkPatterns: [
			'{NAME} SURVEY',
			'{NAME} SURVEY A-{N}',
			'Abstract {N}',
			'Survey- Name: {SURVEY_NAME} Survey: {N} Acres: {ACRES}',
		],
		displayRule:
			'Strip Survey- Name: when present; keep survey name / abstract / acreage text. Prefer structured parseTxSurveyParcels display when fields parse.',
		parser: 'parseTxSurveyParcels',
	},
	{
		id: 'tx-subdivision-collin-dallas',
		state: 'TX',
		counties: ['Collin', 'Dallas', 'Denton', 'Tarrant'],
		kind: 'tx_subdivision',
		clerkPatterns: [
			'Subdivision: {NAME} Lot: {LOT} Block: {BLOCK}',
			'Subdivision- Name: {NAME} Lot: {LOT}, Reference - {VOL} / {PG}',
			'{NAME}/CITY/RPLT/… Lot: {LOT}',
		],
		displayRule:
			'Normalize Subdivision-/Sub/Con → Subdivision:; strip Reference tails; keep subdivision + Lot + Block. Never drop subdivision when Lot is present.',
		parser: 'parseTxSubdivisionParcels',
	},
	{
		id: 'tx-subdivision-statewide',
		state: 'TX',
		kind: 'tx_subdivision',
		clerkPatterns: ['Subdivision: {NAME} Lot: {LOT} Block: {BLOCK}', '{NAME} L{N} B{N}'],
		displayRule: 'Subdivision + Lot (+ Block). Strip Reference - … tails.',
		parser: 'parseTxSubdivisionParcels',
	},
	{
		id: 'ok-plss',
		state: 'OK',
		kind: 'ok_plss',
		clerkPatterns: [
			'S{N} T{N}{N|S} R{N}{E|W} {ALIQUOT} Partial Containing {ACRES} Acre(s)',
			'{N}-{N}-{N} NE',
		],
		displayRule: 'Keep PLSS S-T-R + aliquot; Partial + acres when clerk-stated. Never invent CAD polygons.',
		parser: 'parseOkDeedParcels',
	},
	{
		id: 'ok-platted-lot',
		state: 'OK',
		kind: 'ok_platted_lot',
		clerkPatterns: ['{ADDITION} B{N} L{N}', 'TOWN OF {NAME} B{N} L{N}-{N} Partial'],
		displayRule: 'Contiguous lot ranges stay as Lots N-M (never explode). Title-case addition names.',
		parser: 'parseOkDeedParcels',
	},
] as const;

function normCounty(county: string | null | undefined): string {
	return String(county || '')
		.replace(/\s+County$/i, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

function normState(state: string | null | undefined): 'TX' | 'OK' | string {
	const s = String(state || '')
		.trim()
		.toUpperCase();
	if (s === 'TEXAS' || s === 'TX') return 'TX';
	if (s === 'OKLAHOMA' || s === 'OK') return 'OK';
	return s;
}

/** Resolve curated approach for a clerk legal blob. County override beats statewide. */
export function resolveDeedLegalApproach(opts: {
	state?: string | null;
	county?: string | null;
	legalRaw?: string | null;
	kind?: DeedLegalKind | string | null;
}): DeedLegalCuratedApproach | null {
	const st = normState(opts.state);
	const co = normCounty(opts.county);
	const legal = String(opts.legalRaw || '');
	const kindHint = opts.kind ? String(opts.kind) : null;

	const pool = DEED_LEGAL_CURATED_APPROACHES.filter((a) => a.state === st);
	if (!pool.length) return null;

	const byCounty = co
		? pool.filter((a) => (a.counties || []).some((c) => normCounty(c) === co))
		: [];
	const statewide = pool.filter((a) => !a.counties || a.counties.length === 0);

	const preferKind = (rows: DeedLegalCuratedApproach[]) => {
		if (kindHint) {
			const hit = rows.find((a) => a.kind === kindHint);
			if (hit) return hit;
		}
		if (/Survey-\s*Name\s*:/i.test(legal) || (/\bSURVEY\b/i.test(legal) && !/\bLOT\b/i.test(legal))) {
			const sur = rows.find((a) => a.kind === 'tx_survey');
			if (sur) return sur;
		}
		if (/Subdivision\s*[-–—:]?\s*(?:Name\s*:)?/i.test(legal) || /\bLOT\s*:/i.test(legal)) {
			const sub = rows.find((a) => a.kind === 'tx_subdivision');
			if (sub) return sub;
		}
		return rows[0] || null;
	};

	return preferKind(byCounty) || preferKind(statewide) || null;
}

/**
 * Ollama format= schema for completing / structuring deed legals when parsers miss.
 * Application code still owns persistence + conflict fences; model only fills this shape
 * from tool payloads (local row + live/knowledge snapshot).
 */
export const DEED_LEGAL_EXTRACT_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	properties: {
		kind: {
			type: ['string', 'null'],
			enum: ['tx_survey', 'tx_subdivision', 'ok_plss', 'ok_platted_lot', null],
		},
		approach_id: { type: ['string', 'null'] },
		parcels: {
			type: 'array',
			maxItems: 24,
			items: {
				type: 'object',
				additionalProperties: false,
				properties: {
					display: { type: 'string' },
					surveyName: { type: ['string', 'null'] },
					surveyNumber: { type: ['string', 'null'] },
					abstract: { type: ['string', 'null'] },
					acres: { type: ['number', 'null'] },
					acresPartial: { type: 'boolean' },
					subdivision: { type: ['string', 'null'] },
					lot: { type: ['string', 'null'] },
					lotEnd: { type: ['string', 'null'] },
					block: { type: ['string', 'null'] },
					section: { type: ['number', 'null'] },
					township: { type: ['string', 'null'] },
					range: { type: ['string', 'null'] },
					aliquot: { type: ['string', 'null'] },
					partial: { type: 'boolean' },
				},
				required: ['display'],
			},
		},
		notes: { type: ['string', 'null'] },
	},
	required: ['kind', 'parcels'],
} as const;

/** Compact system prompt fragment for curated legal extract. */
export function deedLegalExtractInstructions(approach: DeedLegalCuratedApproach | null): string {
	const base = [
		'Extract structured deed parcels from the tool payloads only.',
		'Do not invent surveys, lots, abstracts, or acreage absent from local/live legal text.',
		'Strip clerk labels "Survey- Name:" and "Subdivision- Name:" from display strings.',
		'Return JSON matching the provided schema.',
	];
	if (approach) {
		base.push(`Preferred approach: ${approach.id} (${approach.state}${approach.counties?.length ? ` / ${approach.counties.join(', ')}` : ''}).`);
		base.push(`Display rule: ${approach.displayRule}`);
		base.push(`Clerk patterns: ${approach.clerkPatterns.join(' | ')}`);
	}
	return base.join(' ');
}
