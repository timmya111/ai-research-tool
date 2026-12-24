/**
 * Actor-Gate + Primary-Record rules for historic_event minting.
 * Drop opinion / undated / actor-less news before Ollama creates event:* nodes.
 */

export const EVENT_PRIMARY_TYPES = [
	'corporate_mna',
	'bankruptcy_restructure',
	'regulatory_legal',
	'leadership_change',
	'land_deed_transfer',
	'probate_heirship',
	'vital_milestone',
	'infrastructure_discovery',
] as const;

export type EventPrimaryType = (typeof EVENT_PRIMARY_TYPES)[number];

/** Strict JSON schema for Ollama event extraction (accepted / reject + participants). */
export const EVENT_EXTRACTION_SCHEMA: Record<string, unknown> = {
	type: 'object',
	additionalProperties: false,
	required: [
		'accepted',
		'reject_reason',
		'event_title',
		'event_type',
		'date_start',
		'date_end',
		'significance',
		'location',
		'source_ref',
		'participants',
	],
	properties: {
		accepted: { type: 'boolean' },
		reject_reason: { type: ['string', 'null'] },
		event_title: { type: ['string', 'null'] },
		event_type: {
			type: ['string', 'null'],
			enum: [...EVENT_PRIMARY_TYPES, null],
		},
		date_start: { type: ['string', 'null'] },
		date_end: { type: ['string', 'null'] },
		significance: { type: ['string', 'null'] },
		location: { type: ['string', 'null'] },
		source_ref: {
			type: 'object',
			additionalProperties: false,
			required: ['source_type', 'identifier', 'url'],
			properties: {
				source_type: { type: ['string', 'null'] },
				identifier: { type: ['string', 'null'] },
				url: { type: ['string', 'null'] },
			},
		},
		participants: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['entity_type', 'name', 'role', 'edge_tier'],
				properties: {
					entity_type: { type: 'string', enum: ['firm', 'person', 'family_line'] },
					name: { type: 'string' },
					role: { type: 'string' },
					edge_tier: { type: 'string', enum: ['CONFIRMED', 'LEAD_ONLY'] },
				},
			},
		},
	},
};

const OPINION_TREND_RE =
	/\b(?:opinion|op-?ed|editorial|perspective|commentary|column(?:ist)?|why\s+.+\s+matters|the\s+future\s+of|what\s+.+\s+means|hot\s+take|think\s+piece|analysis:\s*why|market\s+outlook|trend(?:ing)?\s+report)\b/i;

const PRIMARY_CLASS_HINT_RE =
	/\b(?:acqui(?:re|sition)|merger|merged|spin-?off|divest|bankrupt|chapter\s*11|ipo|delist|sanction|enforc|docket|lawsuit|v\.|versus|ruling|judgment|8-?k|form\s*4|probate|heirship|quitclaim|warranty\s+deed|lady\s+bird|transfer-on-death|patent|charter|appoint|resign|ceo|well\s+complet|unitiz|infrastructure|obituar|survived\s+by|founded|incorporat)\b/i;

const DATE_HINT_RE =
	/\b(?:(?:1[7-9]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+(?:1[7-9]|20)\d{2}|(?:1[7-9]|20)\d{2}\s*[-–—]\s*(?:1[7-9]|20)\d{2})\b/i;

export type EventActorGateInput = {
	title: string;
	milestone?: string | null;
	role?: string | null;
	/** Parent profile linking the discovery (firm/person provides the hard edge). */
	parentProfileType?: string | null;
	parentName?: string | null;
};

export type EventActorGateResult = {
	accepted: boolean;
	rejectReason: string | null;
	hasDateHint: boolean;
	hasPrimaryClassHint: boolean;
	hasHardActor: boolean;
};

/**
 * Deterministic pre-filter for historic_event entity discovery / mint.
 * Full Ollama structured extract should still set accepted=false on opinions.
 */
export function evaluateEventActorGate(input: EventActorGateInput): EventActorGateResult {
	const title = String(input.title || '').replace(/\s+/g, ' ').trim();
	const mile = String(input.milestone || '').replace(/\s+/g, ' ').trim();
	const role = String(input.role || '').replace(/\s+/g, ' ').trim();
	const hay = `${title}\n${mile}\n${role}`;

	if (!title || title.length < 8) {
		return {
			accepted: false,
			rejectReason: 'title_too_short',
			hasDateHint: false,
			hasPrimaryClassHint: false,
			hasHardActor: false,
		};
	}
	if (OPINION_TREND_RE.test(hay)) {
		return {
			accepted: false,
			rejectReason: 'opinion_or_trend_commentary',
			hasDateHint: DATE_HINT_RE.test(hay),
			hasPrimaryClassHint: PRIMARY_CLASS_HINT_RE.test(hay),
			hasHardActor: false,
		};
	}

	const hasDateHint = DATE_HINT_RE.test(hay);
	const hasPrimaryClassHint = PRIMARY_CLASS_HINT_RE.test(hay);
	const parentType = String(input.parentProfileType || '').toLowerCase();
	const hasHardActor =
		parentType === 'firm' ||
		parentType === 'person' ||
		parentType === 'government' ||
		Boolean(input.parentName && String(input.parentName).trim().length >= 2);

	if (!hasDateHint) {
		return {
			accepted: false,
			rejectReason: 'missing_concrete_date',
			hasDateHint,
			hasPrimaryClassHint,
			hasHardActor,
		};
	}
	if (!hasPrimaryClassHint) {
		return {
			accepted: false,
			rejectReason: 'not_primary_event_class',
			hasDateHint,
			hasPrimaryClassHint,
			hasHardActor,
		};
	}
	if (!hasHardActor) {
		return {
			accepted: false,
			rejectReason: 'missing_hard_actor_edge',
			hasDateHint,
			hasPrimaryClassHint,
			hasHardActor,
		};
	}

	return {
		accepted: true,
		rejectReason: null,
		hasDateHint,
		hasPrimaryClassHint,
		hasHardActor,
	};
}

export function looksLikeOpinionOrUndatedEvent(title: string, milestone?: string | null): boolean {
	const r = evaluateEventActorGate({ title, milestone });
	return !r.accepted;
}
