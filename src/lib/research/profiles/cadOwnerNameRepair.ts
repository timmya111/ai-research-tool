/**
 * Strict JSON-schema Ollama pass for DCAD / TN IMPACT owner-name repair.
 *
 * Deterministic pre-filter: {@link needsNameRepair} / {@link shouldInvokeCadOwnerOllamaRepair}
 * in `cadOwnerClassify.ts`. Parcel IDs (dcad-acct:*, tn-impact-gislink:*, deed book/page)
 * are attached only from code — never accepted from the LLM payload.
 */
import {
	assistantMessageText,
	DEFAULT_RESEARCH_MODEL,
	ollamaChat,
} from '@/lib/research/ollama';
import {
	needsNameRepair,
	primaryPersonDisplayFromTaxRoll,
	shouldInvokeCadOwnerOllamaRepair,
	stripTaxRollMultiOwnerSuffixes,
	titleCaseCadOrg,
	type CadOwnerNameCompleteness,
} from '@/lib/research/profiles/cadOwnerClassify';

export const CAD_OWNER_NAME_REPAIR_SYSTEM = `You are a deterministic property-tax-roll name parser for Dallas CAD (DCAD) and Tennessee IMPACT rolls.
Split the provided owner text into individual people or corporate firms.

STRICT RULES:
1. Minimum valid person name: EITHER (a) First name + Last name, OR (b) Two initials + Last name (e.g., "J. R. Smith").
2. NEVER invent a missing first name, middle name, or surname. If a line only has a single word or "SURNAME &", mark status="incomplete" and preserve the exact token.
3. Tax-roll strings are usually "LAST FIRST MIDDLE" (e.g., "BRAY GEORGE ETUX" -> first="George", last="Bray").
4. If a second line is given without a surname (e.g., line 1: "JOHNSON MARY ANN &", line 2: "RAYMOND ROBERT"), inherit the shared surname ONLY when "&" connects them on the same tax account, and flag inherited_surname=true.
5. Never put roll headers ("ETUX", "ETAL", "JOHNSON MARY ANN &") inside aliases.
6. Return ONLY valid JSON matching the schema. Do not modify or generate parcel IDs, CAD accounts, EINs, or CRDs.`;

export const CAD_OWNER_NAME_REPAIR_SCHEMA = {
	type: 'object',
	properties: {
		entity_type: {
			type: 'string',
			enum: ['person_list', 'firm', 'incomplete_review'],
		},
		owners: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					full_name: { type: 'string' },
					first: { type: 'string' },
					middle: { type: 'string' },
					last: { type: 'string' },
					meets_min_rule: { type: 'boolean' },
					inherited_surname: { type: 'boolean' },
					status: {
						type: 'string',
						enum: ['complete', 'incomplete', 'firm'],
					},
				},
				required: ['full_name', 'first', 'last', 'meets_min_rule', 'inherited_surname', 'status'],
			},
		},
		raw_roll_header: { type: 'string' },
		unresolved_tokens: { type: 'array', items: { type: 'string' } },
	},
	required: ['entity_type', 'owners', 'raw_roll_header', 'unresolved_tokens'],
} as const;

export type CadOwnerRepairedOwner = {
	full_name: string;
	first: string;
	middle: string;
	last: string;
	meets_min_rule: boolean;
	inherited_surname: boolean;
	status: 'complete' | 'incomplete' | 'firm';
};

export type CadOwnerNameRepairParsed = {
	entity_type: 'person_list' | 'firm' | 'incomplete_review';
	owners: CadOwnerRepairedOwner[];
	raw_roll_header: string;
	unresolved_tokens: string[];
};

export type CadOwnerNameRepairInput = {
	raw_owner: string;
	owner_line_2?: string | null;
	owner_line_3?: string | null;
	deed_grantee?: string | null;
	/** Locked in code — never taken from the LLM. */
	lockedIds?: Array<{ scheme: string; value: string }>;
	model?: string;
};

export type CadOwnerRoutedEmit =
	| {
			kind: 'person';
			displayName: string;
			first: string;
			middle: string;
			last: string;
			inheritedSurname: boolean;
			meetsMinRule: true;
			rawRollHeader: string;
	  }
	| {
			kind: 'firm';
			displayName: string;
			legalNameRaw: string;
			rawRollHeader: string;
	  }
	| {
			kind: 'incomplete_review';
			rawRollHeader: string;
			unresolvedTokens: string[];
			owners: CadOwnerRepairedOwner[];
			reason: string;
	  };

export type CadOwnerNameRepairRouteResult = {
	precheck: CadOwnerNameCompleteness;
	parsed: CadOwnerNameRepairParsed | null;
	ollamaInvoked: boolean;
	/** IDs supplied by caller — never from LLM. */
	lockedIds: Array<{ scheme: string; value: string }>;
	emits: CadOwnerRoutedEmit[];
	/** Soft CO_OWNER_WITH pairs among complete persons on the same parcel (no kinship). */
	coOwnerPairs: Array<{ a: string; b: string }>;
};

function parseJsonObject(text: string): Record<string, unknown> | null {
	const raw = String(text || '').trim();
	if (!raw) return null;
	try {
		return JSON.parse(raw) as Record<string, unknown>;
	} catch {
		const m = raw.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			return JSON.parse(m[0]) as Record<string, unknown>;
		} catch {
			return null;
		}
	}
}

function asOwner(row: unknown): CadOwnerRepairedOwner | null {
	if (!row || typeof row !== 'object') return null;
	const o = row as Record<string, unknown>;
	const statusRaw = String(o.status || '').toLowerCase();
	const status: CadOwnerRepairedOwner['status'] =
		statusRaw === 'firm' ? 'firm' : statusRaw === 'incomplete' ? 'incomplete' : 'complete';
	const first = String(o.first ?? '').trim();
	const middle = String(o.middle ?? '').trim();
	const last = String(o.last ?? '').trim();
	const full =
		String(o.full_name ?? '').trim() ||
		[first, middle, last].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
	const meets =
		typeof o.meets_min_rule === 'boolean'
			? o.meets_min_rule
			: Boolean(first && last) || (/^[A-Za-z]\.?$/.test(first) && Boolean(last));
	return {
		full_name: full,
		first,
		middle,
		last,
		meets_min_rule: meets && status !== 'incomplete',
		inherited_surname: Boolean(o.inherited_surname),
		status: meets ? status : 'incomplete',
	};
}

const ROLL_TOKEN_RX = /^(?:ETUX|ETAL|ETVIR|HRS|HEIRS|EST|L\/E|L\s*\/\s*E|AND|&+)$/i;

/** Re-apply min-rule after Ollama (never trust meets_min_rule alone). */
export function ownerMeetsMinRule(owner: Pick<CadOwnerRepairedOwner, 'first' | 'middle' | 'last' | 'full_name'>): boolean {
	const first = String(owner.first || '').trim();
	const middle = String(owner.middle || '').trim();
	const last = String(owner.last || '').trim();
	const isInitial = (t: string) => /^[A-Za-z]\.?$/.test(t);
	if (last && first && !ROLL_TOKEN_RX.test(first) && !ROLL_TOKEN_RX.test(last)) {
		if (!isInitial(first)) return true; // First + Last
		// One initial + last is NOT enough unless a second initial exists in middle
		const mids = middle.split(/\s+/).filter(Boolean);
		const initials = [first, ...mids].filter(isInitial);
		if (initials.length >= 2) return true;
		return false;
	}
	// Fall back: tokenize full_name after stripping roll markers / ampersands
	const { stripped } = stripTaxRollMultiOwnerSuffixes(String(owner.full_name || ''));
	const tokens = stripped
		.replace(/[^\w\s.\-']/g, ' ')
		.split(/\s+/)
		.filter((t) => t && !ROLL_TOKEN_RX.test(t));
	if (tokens.length < 2) return false;
	const nonInitials = tokens.filter((t) => !isInitial(t));
	const initials = tokens.filter(isInitial);
	return nonInitials.length >= 2 || (initials.length >= 2 && nonInitials.length >= 1);
}

function titleCaseNamePart(w: string): string {
	return String(w || '')
		.split(/\s+/)
		.filter(Boolean)
		.map((tok) => {
			if (/^(?:JR|SR|II|III|IV)$/i.test(tok)) return tok.toUpperCase();
			if (tok.length === 1 || /^[A-Za-z]\.$/.test(tok)) {
				return `${tok.replace(/\./g, '').toUpperCase()}.`;
			}
			return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
		})
		.join(' ');
}

/** Prefer first/middle/last composition; never emit raw roll headers as display names. */
function displayFromOwnerParts(o: CadOwnerRepairedOwner): string {
	const parts = [o.first, o.middle, o.last].map((p) => String(p || '').trim()).filter(Boolean);
	if (parts.length >= 2) {
		return parts.map(titleCaseNamePart).join(' ').replace(/\s+/g, ' ').trim();
	}
	const full = String(o.full_name || '').trim();
	if (!full || /&|\bET(?:UX|AL|VIR)\b/i.test(full)) return '';
	return titleCaseNamePart(full);
}

export function normalizeCadOwnerRepairParsed(
	raw: Record<string, unknown> | null,
	fallbackHeader: string,
): CadOwnerNameRepairParsed {
	const entityRaw = String(raw?.entity_type || '').toLowerCase();
	const entity_type: CadOwnerNameRepairParsed['entity_type'] =
		entityRaw === 'firm'
			? 'firm'
			: entityRaw === 'incomplete_review'
				? 'incomplete_review'
				: 'person_list';
	const ownersIn = Array.isArray(raw?.owners) ? raw!.owners : [];
	const owners: CadOwnerRepairedOwner[] = [];
	for (const row of ownersIn) {
		const o = asOwner(row);
		if (!o) continue;
		const meets = ownerMeetsMinRule(o);
		owners.push({
			...o,
			meets_min_rule: meets && o.status !== 'incomplete',
			status: o.status === 'firm' ? 'firm' : meets ? 'complete' : 'incomplete',
		});
	}
	const unresolved = Array.isArray(raw?.unresolved_tokens)
		? (raw!.unresolved_tokens as unknown[]).map((t) => String(t || '').trim()).filter(Boolean)
		: [];
	return {
		entity_type,
		owners,
		raw_roll_header: String(raw?.raw_roll_header || fallbackHeader || '').trim() || fallbackHeader,
		unresolved_tokens: unresolved,
	};
}

/**
 * Deterministic routing after Ollama (or when Ollama is skipped).
 * Locked IDs come only from `input.lockedIds`.
 */
export function routeCadOwnerNameRepair(
	input: CadOwnerNameRepairInput,
	parsed: CadOwnerNameRepairParsed | null,
	precheck: CadOwnerNameCompleteness,
): CadOwnerNameRepairRouteResult {
	const lockedIds = (input.lockedIds || [])
		.map((id) => ({
			scheme: String(id.scheme || '').trim(),
			value: String(id.value || '').trim(),
		}))
		.filter((id) => id.scheme && id.value);
	const rawHeader = String(input.raw_owner || '').trim();
	const emits: CadOwnerRoutedEmit[] = [];
	const coOwnerPairs: Array<{ a: string; b: string }> = [];

	// Firm short-circuit (deterministic or LLM)
	if (precheck.isFirm || parsed?.entity_type === 'firm') {
		const legal = parsed?.owners.find((o) => o.status === 'firm')?.full_name || rawHeader;
		emits.push({
			kind: 'firm',
			displayName: titleCaseCadOrg(legal),
			legalNameRaw: rawHeader,
			rawRollHeader: rawHeader,
		});
		return { precheck, parsed, ollamaInvoked: Boolean(parsed), lockedIds, emits, coOwnerPairs };
	}

	const owners = parsed?.owners?.length ? parsed.owners : [];
	const completePeople = owners.filter((o) => o.status === 'complete' && o.meets_min_rule);
	const incompletePeople = owners.filter((o) => o.status === 'incomplete' || !o.meets_min_rule);

	if (parsed?.entity_type === 'incomplete_review' || (owners.length > 0 && completePeople.length === 0)) {
		emits.push({
			kind: 'incomplete_review',
			rawRollHeader: rawHeader,
			unresolvedTokens: [
				...(parsed?.unresolved_tokens || []),
				...incompletePeople.map((o) => o.full_name || o.last || o.first).filter(Boolean),
			],
			owners: owners.length ? owners : incompletePeople,
			reason: 'meets_min_rule_false_or_incomplete_review',
		});
		return { precheck, parsed, ollamaInvoked: Boolean(parsed), lockedIds, emits, coOwnerPairs };
	}

	if (completePeople.length > 0) {
		for (const o of completePeople) {
			const display = displayFromOwnerParts(o);
			if (!display) continue;
			emits.push({
				kind: 'person',
				displayName: display,
				first: o.first,
				middle: o.middle,
				last: o.last,
				inheritedSurname: Boolean(o.inherited_surname),
				meetsMinRule: true,
				rawRollHeader: rawHeader,
			});
		}

		// Deterministic co-owner salvage: trailing-& primary + given-only Owner panel line 2.
		// Prefer owner_line_2 as a single block; do not also mint from unresolved_tokens
		// (those often duplicate fragments of line 2 after a weak LLM parse).
		const primaryLast =
			completePeople.find((o) => o.last && !ROLL_TOKEN_RX.test(o.last))?.last ||
			stripTaxRollMultiOwnerSuffixes(rawHeader).stripped.split(/\s+/).filter(Boolean)[0] ||
			'';
		const givenOnlyLine = String(input.owner_line_2 || '').trim();
		if (
			primaryLast &&
			givenOnlyLine &&
			(precheck.flags.trailingAmp || /&\s*$/.test(rawHeader)) &&
			!/\b(?:LLC|INC|TRUST|CORP)\b/i.test(givenOnlyLine)
		) {
			const existingDisplays = new Set(
				emits.filter((e) => e.kind === 'person').map((e) => e.displayName.toLowerCase()),
			);
			const gTokens = givenOnlyLine
				.replace(/[^\w\s.\-']/g, ' ')
				.split(/\s+/)
				.filter(Boolean);
			// Given-only: 1–3 tokens, none matching primary last
			if (
				gTokens.length >= 1 &&
				gTokens.length <= 3 &&
				!gTokens.some((t) => t.toLowerCase() === primaryLast.toLowerCase())
			) {
				const first = gTokens[0] || '';
				const middle = gTokens.slice(1).join(' ');
				const synth: CadOwnerRepairedOwner = {
					full_name: [first, middle, primaryLast].filter(Boolean).join(' '),
					first,
					middle,
					last: primaryLast,
					meets_min_rule: true,
					inherited_surname: true,
					status: 'complete',
				};
				if (ownerMeetsMinRule(synth)) {
					const display = displayFromOwnerParts(synth);
					const gTokLower = gTokens.map((t) => t.toLowerCase());
					// Drop weak LLM fragments for the same co-owner (e.g. "Robert Johnson"
					// when line 2 is "RAYMOND ROBERT") before emitting the full salvage.
					for (let i = emits.length - 1; i >= 0; i--) {
						const e = emits[i]!;
						if (e.kind !== 'person' || !e.inheritedSurname) continue;
						if (e.last.toLowerCase() !== primaryLast.toLowerCase()) continue;
						const eFirstToks = `${e.first} ${e.middle}`
							.toLowerCase()
							.split(/\s+/)
							.filter(Boolean);
						const fragmentOfLine2 =
							eFirstToks.length > 0 &&
							eFirstToks.every((t) => gTokLower.includes(t)) &&
							eFirstToks.join(' ') !== gTokLower.join(' ');
						if (fragmentOfLine2) emits.splice(i, 1);
					}
					const stillHas = emits.some(
						(e) => e.kind === 'person' && e.displayName.toLowerCase() === display.toLowerCase(),
					);
					if (display && !stillHas) {
						emits.push({
							kind: 'person',
							displayName: display,
							first: synth.first,
							middle: synth.middle,
							last: synth.last,
							inheritedSurname: true,
							meetsMinRule: true,
							rawRollHeader: rawHeader,
						});
					}
				}
			}
		}

		const personEmits = emits.filter((e): e is Extract<CadOwnerRoutedEmit, { kind: 'person' }> => e.kind === 'person');
		if (personEmits.length === 0) {
			emits.push({
				kind: 'incomplete_review',
				rawRollHeader: rawHeader,
				unresolvedTokens: [
					...(parsed?.unresolved_tokens || []),
					...completePeople.map((o) => o.full_name).filter(Boolean),
				],
				owners: completePeople,
				reason: 'complete_owners_lacked_safe_display',
			});
			return { precheck, parsed, ollamaInvoked: Boolean(parsed), lockedIds, emits, coOwnerPairs };
		}
		for (let i = 0; i < personEmits.length; i++) {
			for (let j = i + 1; j < personEmits.length; j++) {
				coOwnerPairs.push({ a: personEmits[i]!.displayName, b: personEmits[j]!.displayName });
			}
		}
		const leftoverUnresolved = (parsed?.unresolved_tokens || []).filter((t) =>
			ROLL_TOKEN_RX.test(String(t || '').trim()) || String(t || '').trim() === '&',
		);
		if (incompletePeople.length || leftoverUnresolved.length) {
			emits.push({
				kind: 'incomplete_review',
				rawRollHeader: rawHeader,
				unresolvedTokens: [
					...leftoverUnresolved,
					...incompletePeople.map((o) => o.full_name).filter(Boolean),
				],
				owners: incompletePeople,
				reason: 'partial_unresolved_tokens_alongside_complete_owners',
			});
		}
		return { precheck, parsed, ollamaInvoked: Boolean(parsed), lockedIds, emits, coOwnerPairs };
	}

	// No Ollama / empty parse — deterministic fallback
	if (!precheck.complete) {
		emits.push({
			kind: 'incomplete_review',
			rawRollHeader: rawHeader,
			unresolvedTokens: precheck.tokens,
			owners: [],
			reason: 'deterministic_incomplete_no_ollama_parse',
		});
		return { precheck, parsed, ollamaInvoked: false, lockedIds, emits, coOwnerPairs };
	}

	const display = primaryPersonDisplayFromTaxRoll(rawHeader, { lastFirst: true });
	const { stripped } = stripTaxRollMultiOwnerSuffixes(rawHeader);
	const toks = stripped.split(/\s+/).filter(Boolean);
	const last = toks[0] || '';
	const first = toks[1] || '';
	const middle = toks.slice(2).join(' ');
	emits.push({
		kind: 'person',
		displayName: display,
		first,
		middle,
		last,
		inheritedSurname: false,
		meetsMinRule: true,
		rawRollHeader: rawHeader,
	});
	return { precheck, parsed: null, ollamaInvoked: false, lockedIds, emits, coOwnerPairs };
}

export async function repairCadOwnerNamesWithOllama(
	input: CadOwnerNameRepairInput,
): Promise<CadOwnerNameRepairRouteResult> {
	const precheck = needsNameRepair(input.raw_owner);
	const invoke = shouldInvokeCadOwnerOllamaRepair(precheck, input);
	if (!invoke) {
		return routeCadOwnerNameRepair(input, null, precheck);
	}

	const payload = {
		raw_owner: input.raw_owner,
		owner_line_2: input.owner_line_2 || null,
		owner_line_3: input.owner_line_3 || null,
		deed_grantee: input.deed_grantee || null,
		// Explicitly tell the model IDs are out of scope
		locked_ids_note: 'Do not emit or modify parcel IDs, CAD accounts, EINs, or CRDs.',
	};

	const { message } = await ollamaChat({
		model: input.model || DEFAULT_RESEARCH_MODEL,
		messages: [
			{ role: 'system', content: CAD_OWNER_NAME_REPAIR_SYSTEM },
			{
				role: 'user',
				content: `Parse these tax-roll owner fields into the schema.

Examples:
- raw_owner "JOHNSON MARY ANN &" + owner_line_2 "RAYMOND ROBERT" → two owners: Mary Ann Johnson (complete) AND Raymond Robert Johnson (complete, inherited_surname=true). unresolved_tokens: ["&"].
- raw_owner "BRAY GEORGE ETUX & ETAL" → one owner George Bray (complete). unresolved_tokens: ["ETUX","ETAL","&"].
- raw_owner "CENTER & ETAL" → entity_type incomplete_review; owners[0] status=incomplete, meets_min_rule=false; unresolved_tokens include CENTER/ETAL.

Input:
${JSON.stringify(payload, null, 2)}`,
			},
		],
		format: CAD_OWNER_NAME_REPAIR_SCHEMA as unknown as Record<string, unknown>,
		think: false,
		optionMode: 'extract',
		ollamaOptions: { temperature: 0.1 },
		activityLabel: 'cad-owner-name-repair',
	});

	const text = assistantMessageText(message);
	const rawObj = parseJsonObject(text);
	const parsed = normalizeCadOwnerRepairParsed(rawObj, input.raw_owner);
	return routeCadOwnerNameRepair(input, parsed, precheck);
}
