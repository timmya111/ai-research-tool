/**
 * Failed-bank / successor-capacity classification for county deed index rows.
 *
 * Routes through bank_lineage (f/k/a, s/b/m, FDIC as Receiver) so acting edges
 * land on the successor and predecessors stay referenced-only — never extend
 * a defunct bank's endDate from recording dates.
 */

import {
	BANK_LINEAGE_SEED,
	type BankLineageMatch,
	type BankLineageRow,
	matchBankLineageInText,
} from '@/lib/research/profiles/bankLineage';

export const WAMU_PREDECESSOR_SLUG = 'firm:washington-mutual-bank';
export const JPM_NA_SUCCESSOR_SLUG = 'firm:jpmorgan-chase-bank-national-association';
export const FDIC_RECEIVER_SLUG = 'government:federal-deposit-insurance-corporation-fdic';

/** Canonical WaMu corporate existence window — do not mutate from deeds. */
export const WAMU_END_DATE_LOCKED = '2009';
export const WAMU_RECEIVERSHIP_DATE = '2008-09-25';

export type DeedSuccessorPattern =
	| 'successor_in_interest'
	| 'fdic_receiver_lpoa'
	| 'two_step_assignment'
	| 'historical_chain_ref'
	| 'sbm_fka_merger'
	| null;

export type DeedCapacityModifier =
	| 'SUCCESSOR_IN_INTEREST'
	| 'FDIC_RECEIVER'
	| 'RCVR'
	| 'ATTORNEY_IN_FACT'
	| 'AIF'
	| 'FKA'
	| 'SBM'
	| 'RECEIVER';

export type DeedCapacityValidity = {
	ok: boolean;
	reasons: string[];
	/** Hard fail — quarantine; do not upsert parties/legal. */
	quarantine: boolean;
};

export type DeedSuccessorCapacityResult = {
	pattern: DeedSuccessorPattern;
	capacityModifiers: DeedCapacityModifier[];
	/** Profile that should receive acting-party / business_tie edges. */
	actingPartySlug: string | null;
	/** Locked predecessor — never treated as active bank from this filing. */
	referencedPredecessorSlug: string | null;
	/** Downstream assignee when pattern is two_step_assignment (Wells, Deutsche, etc.). */
	downstreamAssigneeSlug: string | null;
	/** Matched bank_lineage row when classification used the lookup. */
	lineageId: string | null;
	validity: DeedCapacityValidity;
	/** Always true when a predecessor slug is set — callers must honor this. */
	neverExtendPredecessorEndDate: true;
	notes: string[];
};

const OBJECT_OBJECT_RE = /\[object Object\]/i;

const FDIC_NAME_RE =
	/\b(?:federal\s+deposit\s+insurance\s+corporation|f\.?d\.?i\.?c\.?)\b/i;

const SUCCESSOR_IN_INTEREST_RE =
	/\bsuccessor(?:\s+in\s+interest)?(?:\s+by\s+purchase)?(?:\s+from\s+the\s+fdic)?(?:\s+as\s+receiver(?:\s+of|\s+for))?\b/i;

const AIF_RE =
	/\b(?:attorney[\s-]*in[\s-]*fact|its\s+attorney[\s-]*in[\s-]*fact|\bAIF\b|attorney(?:\s+in)?(?=\s|$|,|;))\b/i;

const RECEIVER_RE = /\b(?:as\s+)?(?:receiver|rcvr)(?:\s+for|\s+of)?\b/i;

const FKA_RE = /\b(?:f\/?k\/?a|formerly\s+known\s+as)\b/i;

const SBM_RE =
	/\b(?:s\/?b\/?m|successor\s+by\s+merger|surviving\s+by\s+merger)\b/i;

const DOWNSTREAM_ASSIGNEE_RE =
	/\b(wells\s+fargo(?:\s+bank)?|deutsche\s+bank|mr\.?\s*cooper|nationstar|bank\s+of\s+america|ocwen|phh\s+mortgage|select\s+portfolio)\b/i;

const DOWNSTREAM_SLUGS: Record<string, string> = {
	'wells fargo': 'firm:wells-fargo-bank',
	'wells fargo bank': 'firm:wells-fargo-bank',
	'deutsche bank': 'firm:deutsche-bank',
	'mr cooper': 'firm:mr-cooper',
	'mr. cooper': 'firm:mr-cooper',
	nationstar: 'firm:nationstar-mortgage',
	'bank of america': 'firm:bank-of-america',
	ocwen: 'firm:ocwen',
	'phh mortgage': 'firm:phh-mortgage',
	'select portfolio': 'firm:select-portfolio-servicing',
};

function collectModifiers(blob: string): DeedCapacityModifier[] {
	const out: DeedCapacityModifier[] = [];
	const push = (m: DeedCapacityModifier) => {
		if (!out.includes(m)) out.push(m);
	};
	if (SUCCESSOR_IN_INTEREST_RE.test(blob)) push('SUCCESSOR_IN_INTEREST');
	if (RECEIVER_RE.test(blob) || /\brcvr\b/i.test(blob)) {
		push('FDIC_RECEIVER');
		push('RECEIVER');
		if (/\brcvr\b/i.test(blob)) push('RCVR');
	}
	if (AIF_RE.test(blob)) {
		push('ATTORNEY_IN_FACT');
		push('AIF');
	}
	if (FKA_RE.test(blob)) push('FKA');
	if (SBM_RE.test(blob)) push('SBM');
	return out;
}

function detectDownstreamAssignee(blob: string, successorSlug: string | null): string | null {
	const m = blob.match(DOWNSTREAM_ASSIGNEE_RE);
	if (!m?.[1]) return null;
	const key = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
	for (const [needle, slug] of Object.entries(DOWNSTREAM_SLUGS)) {
		if (key.includes(needle)) {
			// Don't treat the lineage successor itself as "downstream"
			if (successorSlug && slug === successorSlug) return null;
			if (successorSlug && slug.startsWith(successorSlug.split('-')[0] || '')) {
				/* keep */
			}
			return slug;
		}
	}
	return null;
}

function successorNameMentions(blob: string, row: BankLineageRow): boolean {
	const lower = blob.toLowerCase();
	const stem = row.successorName
		.toLowerCase()
		.replace(/,?\s*(national\s+association|n\.?a\.?|f\.?s\.?b\.?).*$/i, '')
		.trim();
	if (stem.length >= 4 && lower.includes(stem)) return true;
	// Common short forms
	const first = stem.split(/\s+/)[0] || '';
	if (first.length >= 5 && new RegExp(`\\b${first}\\b`, 'i').test(blob)) return true;
	return false;
}

function classifyFromLineage(opts: {
	blob: string;
	type: string;
	recordedDate?: string | null;
	match: BankLineageMatch;
	modifiers: DeedCapacityModifier[];
	downstream: string | null;
}): {
	pattern: DeedSuccessorPattern;
	actingPartySlug: string | null;
	referencedPredecessorSlug: string;
	notes: string[];
	reasons: string[];
} {
	const { blob, type, recordedDate, match, modifiers, downstream } = opts;
	const row = match.row;
	const pred = row.predecessorSlug;
	const succ = row.successorSlug;
	const notes: string[] = [];
	const reasons: string[] = [];
	const hasFdic =
		FDIC_NAME_RE.test(blob) ||
		modifiers.includes('FDIC_RECEIVER') ||
		modifiers.includes('RECEIVER');
	const hasAif =
		AIF_RE.test(blob) ||
		modifiers.includes('ATTORNEY_IN_FACT') ||
		modifiers.includes('AIF');
	const hasSucc = match.successorHit || successorNameMentions(blob, row);
	const isAssignment = /\bassign/i.test(blob) || /assignment/i.test(type);
	const isRelease = /\brelease\b/i.test(blob);
	const isPoa = /\b(?:power\s+of\s+attorney|poa)\b/i.test(blob);
	const effectiveYear = Number(row.effectiveDate.slice(0, 4)) || 0;
	const recordedYear = Number(String(recordedDate || '').slice(0, 4)) || 0;
	const postFailure = recordedYear > 0 && effectiveYear > 0 && recordedYear >= effectiveYear;

	notes.push(
		`bank_lineage:${row.lineageId} matched "${match.matchedPattern}" → pred=${pred} succ=${succ}`,
	);

	let pattern: DeedSuccessorPattern = null;
	let actingPartySlug: string | null = null;

	// Two-step: FDIC/successor as AIF assigning out to a third-party servicer
	if (
		downstream &&
		isAssignment &&
		(hasFdic || hasSucc || hasAif) &&
		downstream !== succ
	) {
		pattern = 'two_step_assignment';
		actingPartySlug = downstream;
		notes.push(
			`Two-step assignment — downstream ${downstream} is acting; ${pred} remains referenced_predecessor.`,
		);
	}

	// Direct successor-in-interest (incl. "successor from FDIC as Receiver")
	if (
		!pattern &&
		hasSucc &&
		(modifiers.includes('SUCCESSOR_IN_INTEREST') ||
			(SUCCESSOR_IN_INTEREST_RE.test(blob) && (hasFdic || row.transferType === 'fdic_receivership')))
	) {
		pattern = 'successor_in_interest';
		actingPartySlug = succ;
		notes.push(`Direct successor-in-interest — ${succ} is acting party.`);
	}

	// FDIC receiver LPOA / AIF
	if (
		!pattern &&
		row.transferType === 'fdic_receivership' &&
		hasSucc &&
		(hasFdic || modifiers.includes('FDIC_RECEIVER') || modifiers.includes('RECEIVER')) &&
		(hasAif || isPoa)
	) {
		pattern = 'fdic_receiver_lpoa';
		actingPartySlug = succ;
		notes.push(`FDIC receiver LPOA — ${succ} signs as AIF; ${pred} predecessor only.`);
	}
	if (!pattern && row.transferType === 'fdic_receivership' && hasFdic && hasSucc && isPoa) {
		pattern = 'fdic_receiver_lpoa';
		actingPartySlug = succ;
		notes.push(`FDIC/${pred} → ${succ} POA — LPOA capacity.`);
	}

	// Co-indexed release: successor + predecessor
	if (!pattern && hasSucc && (isRelease || isAssignment)) {
		if (row.transferType === 'fdic_receivership' && (hasFdic || hasAif)) {
			pattern = 'fdic_receiver_lpoa';
		} else if (
			modifiers.includes('SBM') ||
			modifiers.includes('FKA') ||
			row.transferType === 'merger' ||
			row.transferType === 'rebrand'
		) {
			pattern = 'sbm_fka_merger';
		} else {
			pattern = 'successor_in_interest';
		}
		actingPartySlug = succ;
		notes.push(
			`${succ}+${pred} co-indexed — ${succ} acting; ${pred} referenced_predecessor.`,
		);
	}

	// Explicit s/b/m or f/k/a without full release legalese
	if (
		!pattern &&
		hasSucc &&
		(modifiers.includes('SBM') || modifiers.includes('FKA')) &&
		(row.transferType === 'merger' || row.transferType === 'rebrand' || row.transferType === 'asset_purchase')
	) {
		pattern = 'sbm_fka_merger';
		actingPartySlug = succ;
		notes.push(`s/b/m·f/k/a merger clause — route acting edge to ${succ}.`);
	}

	// Post-failure historical chain ref
	if (!pattern && postFailure) {
		pattern = 'historical_chain_ref';
		if (hasSucc) actingPartySlug = succ;
		else if (downstream) actingPartySlug = downstream;
		else if (hasFdic && row.intermediarySlug) actingPartySlug = row.intermediarySlug;
		notes.push(
			`Post-${row.effectiveDate} ${pred} index hit without full capacity clause — historical_chain_ref.`,
		);
		if (!actingPartySlug) {
			reasons.push('post_failure_predecessor_without_acting_successor');
		}
	}

	// Soft warn: sole predecessor post-failure, no capacity language
	if (
		postFailure &&
		!hasSucc &&
		!hasFdic &&
		!downstream &&
		!modifiers.length
	) {
		reasons.push('predecessor_sole_party_post_failure_no_capacity');
	}

	return {
		pattern,
		actingPartySlug,
		referencedPredecessorSlug: pred,
		notes,
		reasons,
	};
}

/**
 * Classify successor / receiver capacity on a deed blob (title + summary + party lines).
 * Pure w.r.t. profile SoR — does not write DB or touch profile endDate.
 * Pass lineageRows from profiles_deeds.bank_lineage when available; defaults to seed.
 */
export function classifyDeedSuccessorCapacity(input: {
	title?: string | null;
	summary?: string | null;
	legalRaw?: string | null;
	grantor?: string | null;
	grantee?: string | null;
	recordedDate?: string | null;
	instrumentType?: string | null;
	/** Override / live DB rows; defaults to BANK_LINEAGE_SEED. */
	lineageRows?: BankLineageRow[] | null;
}): DeedSuccessorCapacityResult {
	const title = String(input.title || '');
	const summary = String(input.summary || '');
	const legal = String(input.legalRaw || '');
	const grantor = String(input.grantor || '');
	const grantee = String(input.grantee || '');
	const type = String(input.instrumentType || '');
	const blob = `${title}\n${summary}\n${legal}\n${grantor}\n${grantee}\n${type}`;

	const reasons: string[] = [];
	let quarantine = false;

	if (OBJECT_OBJECT_RE.test(blob)) {
		reasons.push('serialization_artifact:[object Object]');
		quarantine = true;
	}

	const rows = input.lineageRows?.length ? input.lineageRows : BANK_LINEAGE_SEED;
	const match = matchBankLineageInText(blob, rows);
	const modifiers = collectModifiers(blob);
	const succHint = match?.row.successorSlug ?? null;
	const downstream = detectDownstreamAssignee(blob, succHint);

	let pattern: DeedSuccessorPattern = null;
	let actingPartySlug: string | null = null;
	let referencedPredecessorSlug: string | null = null;
	let lineageId: string | null = null;
	const notes: string[] = [];

	if (match) {
		const classified = classifyFromLineage({
			blob,
			type,
			recordedDate: input.recordedDate,
			match,
			modifiers,
			downstream,
		});
		pattern = classified.pattern;
		actingPartySlug = classified.actingPartySlug;
		referencedPredecessorSlug = classified.referencedPredecessorSlug;
		lineageId = match.row.lineageId;
		notes.push(...classified.notes);
		reasons.push(...classified.reasons);
	}

	const ok = !quarantine && reasons.filter((r) => r.startsWith('serialization_')).length === 0;

	return {
		pattern,
		capacityModifiers: modifiers,
		actingPartySlug,
		referencedPredecessorSlug,
		downstreamAssigneeSlug: downstream,
		lineageId,
		validity: {
			ok: ok && !quarantine,
			reasons,
			quarantine,
		},
		neverExtendPredecessorEndDate: true,
		notes,
	};
}

/**
 * Remap GRANTOR/GRANTEE party rows after capacity classification.
 * Acting successor gets ACTING_PARTY; predecessor → REFERENCED_PREDECESSOR.
 */
export function applySuccessorCapacityToParties(
	parties: Array<{
		partyRole: string;
		partyNameRaw: string;
		matchedProfileSlug?: string | null;
		matchConfidence?: number | null;
	}>,
	capacity: DeedSuccessorCapacityResult,
	lineageRows?: BankLineageRow[] | null,
): Array<{
	partyRole: string;
	partyNameRaw: string;
	matchedProfileSlug?: string | null;
	matchConfidence?: number | null;
}> {
	if (capacity.validity.quarantine) return [];

	const rows = lineageRows?.length ? lineageRows : BANK_LINEAGE_SEED;
	const lineage =
		(capacity.lineageId && rows.find((r) => r.lineageId === capacity.lineageId)) ||
		(capacity.referencedPredecessorSlug &&
			rows.find((r) => r.predecessorSlug === capacity.referencedPredecessorSlug)) ||
		null;

	const out = parties.map((p) => ({ ...p }));
	const pred = capacity.referencedPredecessorSlug;
	const acting = capacity.actingPartySlug;

	if (pred || acting) {
		const predPatterns = lineage?.matchPatterns || [];
		const predName = lineage?.predecessorName || '';
		const succName = lineage?.successorName || '';

		for (const p of out) {
			const raw = p.partyNameRaw || '';
			const rawLower = raw.toLowerCase();
			const isPred =
				pred &&
				(predPatterns.some((pat) => rawLower.includes(String(pat).toLowerCase())) ||
					(predName && rawLower.includes(predName.toLowerCase().slice(0, 18))));
			if (isPred) {
				if (capacity.pattern && capacity.pattern !== 'historical_chain_ref') {
					p.matchedProfileSlug = pred;
					p.matchConfidence = Math.max(p.matchConfidence ?? 0, 0.95);
				} else if (!p.matchedProfileSlug) {
					p.matchedProfileSlug = pred;
					p.matchConfidence = 0.8;
				}
			}
			if (acting && succName) {
				const succStem = succName
					.toLowerCase()
					.replace(/,?\s*(national\s+association|n\.?a\.?).*$/i, '')
					.trim();
				if (succStem.length >= 4 && rawLower.includes(succStem)) {
					p.matchedProfileSlug = acting;
					p.matchConfidence = Math.max(p.matchConfidence ?? 0, 0.95);
				}
			}
		}

		if (pred && capacity.pattern) {
			const already = out.some(
				(p) => p.partyRole === 'REFERENCED_PREDECESSOR' && p.matchedProfileSlug === pred,
			);
			if (!already) {
				out.push({
					partyRole: 'REFERENCED_PREDECESSOR',
					partyNameRaw: predName || pred.replace(/^firm:/, '').replace(/-/g, ' '),
					matchedProfileSlug: pred,
					matchConfidence: 1,
				});
			}
		}
		if (acting && capacity.pattern && capacity.pattern !== 'historical_chain_ref') {
			const already = out.some(
				(p) => p.partyRole === 'ACTING_PARTY' && p.matchedProfileSlug === acting,
			);
			if (!already) {
				out.push({
					partyRole: 'ACTING_PARTY',
					partyNameRaw:
						succName || acting.replace(/^firm:/, '').replace(/-/g, ' '),
					matchedProfileSlug: acting,
					matchConfidence: 1,
				});
			}
		}
		if (
			capacity.pattern === 'fdic_receiver_lpoa' ||
			capacity.capacityModifiers.includes('FDIC_RECEIVER')
		) {
			const already = out.some((p) => p.partyRole === 'FDIC_RECEIVER');
			if (!already) {
				out.push({
					partyRole: 'FDIC_RECEIVER',
					partyNameRaw: 'Federal Deposit Insurance Corporation as Receiver',
					matchedProfileSlug: lineage?.intermediarySlug || FDIC_RECEIVER_SLUG,
					matchConfidence: 0.9,
				});
			}
		}
	}

	return out;
}

/**
 * Guard for profile writers — refuse endDate bumps from deed dates when
 * bank_lineage.predecessor_active = 0 (or WaMu locked window).
 */
export function assertPredecessorEndDateNotExtended(opts: {
	predecessorSlug: string | null | undefined;
	proposedEndDate: string | null | undefined;
	lockedEndDate?: string | null;
	lineageRows?: BankLineageRow[] | null;
}): { allowed: boolean; reason?: string } {
	const slug = String(opts.predecessorSlug || '');
	if (!slug) return { allowed: true };

	const rows = opts.lineageRows?.length ? opts.lineageRows : BANK_LINEAGE_SEED;
	const lineage = rows.find((r) => r.predecessorSlug === slug);

	let locked = opts.lockedEndDate || null;
	// WaMu corporate window is locked at 2009 (post-receivership wind-down), not 2008-09-25.
	if (!locked && slug === WAMU_PREDECESSOR_SLUG) {
		locked = WAMU_END_DATE_LOCKED;
	}
	if (!locked && lineage && lineage.predecessorActive === 0) {
		locked = lineage.effectiveDate.slice(0, 4);
	}
	if (!locked) return { allowed: true };

	const proposed = String(opts.proposedEndDate || '').trim();
	if (!proposed) return { allowed: true };
	if (proposed > locked) {
		return {
			allowed: false,
			reason: `refuse_endDate_extend:${proposed}>locked:${locked}`,
		};
	}
	return { allowed: true };
}
