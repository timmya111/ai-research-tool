import {
	assistantMessageText,
	DEFAULT_RESEARCH_MODEL,
	findInstalledDecisionModel,
	ollamaDecide,
} from '@/lib/research/ollama';
import {
	buildProfileIdentityContext,
	evaluateIdentityMatch,
	type CandidateIdentityInput,
	type ProfileIdentityContext,
} from '@/lib/research/profiles/identity';
import { messageParsesAsJsonObject, ollamaChatCached } from '@/lib/research/profiles/ollamaCallCache';
import { getProfileDetail } from '@/lib/research/profiles/store';
import type { IdentityDecision, IdentityEvaluation, ProfileDetail } from '@/lib/research/profiles/types';

export type OllamaPersonIdentityVerdict = {
	verdict: 'verified_same_person' | 'different_person' | 'needs_more_evidence';
	decision: IdentityDecision;
	confidence: number;
	commonNameRisk: 'low' | 'medium' | 'high';
	matchedSignals: string[];
	conflicts: string[];
	verificationGaps: string[];
	rationale: string;
	usedOllama: boolean;
	model: string | null;
	decisionModelProbability: number | null;
	deterministicEval: IdentityEvaluation;
};

export type OllamaFirmIdentityVerdict = {
	verdict: 'verified_same_firm' | 'different_firm' | 'needs_more_evidence';
	decision: IdentityDecision;
	confidence: number;
	matchedSignals: string[];
	conflicts: string[];
	verificationGaps: string[];
	rationale: string;
	usedOllama: boolean;
	model: string | null;
	deterministicEval: IdentityEvaluation;
};

const PERSON_IDENTITY_VERDICT_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		verdict: {
			type: 'string',
			enum: ['verified_same_person', 'different_person', 'needs_more_evidence'],
		},
		confidence: { type: 'number' },
		commonNameRisk: { type: 'string', enum: ['low', 'medium', 'high'] },
		matchedSignals: { type: 'array', items: { type: 'string' } },
		conflicts: { type: 'array', items: { type: 'string' } },
		verificationGaps: { type: 'array', items: { type: 'string' } },
		rationale: { type: 'string' },
	},
	required: [
		'verdict',
		'confidence',
		'commonNameRisk',
		'matchedSignals',
		'conflicts',
		'verificationGaps',
		'rationale',
	],
};

const FIRM_IDENTITY_VERDICT_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		verdict: {
			type: 'string',
			enum: ['verified_same_firm', 'different_firm', 'needs_more_evidence'],
		},
		confidence: { type: 'number' },
		matchedSignals: { type: 'array', items: { type: 'string' } },
		conflicts: { type: 'array', items: { type: 'string' } },
		verificationGaps: { type: 'array', items: { type: 'string' } },
		rationale: { type: 'string' },
	},
	required: ['verdict', 'confidence', 'matchedSignals', 'conflicts', 'verificationGaps', 'rationale'],
};

function formatProfileDossierForVerifier(ctx: ProfileIdentityContext, detail?: ProfileDetail | null): string {
	const lines: string[] = [
		`Canonical Name: ${ctx.name}`,
		`Profile Type: ${ctx.profileType}`,
	];
	if (ctx.aliases.length) lines.push(`Aliases / Other Names: ${ctx.aliases.slice(0, 10).join('; ')}`);
	if (ctx.startDate || ctx.endDate) {
		lines.push(`Lifespan / Dates: ${ctx.startDate || '?'} → ${ctx.endDate || 'present'}`);
		if (
			(ctx.profileType === 'firm' || ctx.profileType === 'government' || ctx.profileType === 'structure') &&
			ctx.startDate &&
			ctx.endDate &&
			String(ctx.startDate).trim() === String(ctx.endDate).trim()
		) {
			lines.push(
				'DATE HYGIENE FLAG: endDate equals startDate on an org — for a living/active company this is almost always a bad defunct stamp; recommend clearing endDate (keep startDate/formation).',
			);
		}
	}
	if (ctx.identifiers.length) {
		lines.push(
			`Strict Identifiers: ${ctx.identifiers
				.slice(0, 12)
				.map((i) => `${i.scheme}=${i.value}`)
				.join('; ')}`,
		);
	}
	if (ctx.locations.length) {
		lines.push(
			`Locations: ${ctx.locations
				.slice(0, 10)
				.map((l) => [l.raw, l.county, l.state, l.country].filter(Boolean).join(' / '))
				.join('; ')}`,
		);
	}
	if (ctx.firmsAndAssociates.length) {
		lines.push(`Linked Firms / Associates: ${ctx.firmsAndAssociates.slice(0, 12).join('; ')}`);
	}
	if (ctx.institutions.length) {
		lines.push(`Linked Institutions / Agencies: ${ctx.institutions.slice(0, 10).join('; ')}`);
	}
	if (ctx.graphNeighbors.length) {
		lines.push(`Connected Events / Sites / Regions: ${ctx.graphNeighbors.slice(0, 10).join('; ')}`);
	}
	if (detail?.recentTimeline?.length) {
		const deedsAndEvents = detail.recentTimeline
			.slice(0, 10)
			.map((t) => `- ${t.eventDate || 'undated'} [${t.angle}/${t.sourceCorpus}]: ${t.title} — ${t.summary.slice(0, 140)}`);
		lines.push(`Recorded Timeline / Deeds:\n${deedsAndEvents.join('\n')}`);
	}
	if (ctx.summary) {
		lines.push(`Summary:\n${ctx.summary.slice(0, 1800)}`);
	}
	return lines.join('\n');
}

function formatCandidateForVerifier(candidate: CandidateIdentityInput): string {
	const lines: string[] = [`Candidate Name: ${candidate.candidateName}`];
	if (candidate.candidateAliases?.length) lines.push(`Candidate Aliases: ${candidate.candidateAliases.join('; ')}`);
	if (candidate.candidateStartDate || candidate.candidateEndDate) {
		lines.push(`Candidate Dates: ${candidate.candidateStartDate || '?'} → ${candidate.candidateEndDate || '?'}`);
	}
	if (candidate.candidateIdentifiers?.length) {
		lines.push(
			`Candidate Identifiers: ${candidate.candidateIdentifiers.map((i) => `${i.scheme}=${i.value}`).join('; ')}`,
		);
	}
	if (candidate.candidateLocations?.length) {
		lines.push(`Candidate Locations: ${candidate.candidateLocations.join('; ')}`);
	}
	if (candidate.candidateFirms?.length) {
		lines.push(`Candidate Firms / Entities: ${candidate.candidateFirms.join('; ')}`);
	}
	if (candidate.candidateInstitutions?.length) {
		lines.push(`Candidate Institutions: ${candidate.candidateInstitutions.join('; ')}`);
	}
	if (candidate.candidateText) {
		lines.push(`Candidate Context / Record Text:\n${candidate.candidateText.slice(0, 2200)}`);
	}
	return lines.join('\n');
}

/** Audits listed-firm API evidence; ticker matches are never sufficient by themselves. */
export async function verifyFirmIdentityWithOllama(options: {
	profileDetail: ProfileDetail;
	candidate: CandidateIdentityInput;
	precomputedEval?: IdentityEvaluation;
	model?: string;
}): Promise<OllamaFirmIdentityVerdict> {
	const idCtx = buildProfileIdentityContext(options.profileDetail);
	const deterministicEval = options.precomputedEval || evaluateIdentityMatch(idCtx, options.candidate);
	const strongRegistrySchemes = new Set(['sec_cik', 'irs_ein', 'finra_crd', 'lei', 'cusip']);
	const sharedNonTickerId = deterministicEval.corroborations.some((c) => {
		if (c.kind !== 'shared_identifier') return false;
		const scheme = c.value.slice(0, c.value.indexOf(':'));
		return strongRegistrySchemes.has(scheme);
	});
	const hasRegulatoryId = (options.candidate.candidateIdentifiers || []).some((id) =>
		['sec_cik', 'irs_ein'].includes(id.scheme.toLowerCase()) && Boolean(id.value.trim()),
	);

	if (idCtx.profileType !== 'firm' || !hasRegulatoryId || deterministicEval.decision === 'reject') {
		return {
			verdict: deterministicEval.decision === 'reject' ? 'different_firm' : 'needs_more_evidence',
			decision: deterministicEval.decision === 'reject' ? 'reject' : 'name_only_note',
			confidence: deterministicEval.score,
			matchedSignals: [],
			conflicts: deterministicEval.decision === 'reject' ? [deterministicEval.rationale] : [],
			verificationGaps: hasRegulatoryId
				? []
				: ['No SEC CIK or IRS EIN was supplied by the registry cross-check.'],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model: null,
			deterministicEval,
		};
	}

	const hasExactNameMatch = deterministicEval.nameMatch === 'exact_name';
	if (!sharedNonTickerId && !hasExactNameMatch) {
		return {
			verdict: 'needs_more_evidence',
			decision: 'name_only_note',
			confidence: deterministicEval.score,
			matchedSignals: [],
			conflicts: [],
			verificationGaps: ['The SEC issuer name does not exactly match the existing profile, and no strong ID is shared.'],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model: null,
			deterministicEval,
		};
	}

	const model = options.model || DEFAULT_RESEARCH_MODEL;
	const profileDossier = formatProfileDossierForVerifier(idCtx, options.profileDetail);
	const candidateDossier = formatCandidateForVerifier(options.candidate);
	const prompt = `Audit whether these records identify the exact same legal firm. The SEC CIK and IRS EIN are issuer identifiers; the ticker is only a discovery clue and MUST NOT be treated as proof by itself.

Rules:
1. Reject conflicting CIKs or EINs. Never let a matching ticker override a registry-ID conflict.
2. Require the SEC issuer name to match the profile's legal/canonical name or a recorded alias, unless a strong shared registry ID proves the identity.
3. Use Yahoo Finance only as independent corroboration for the SEC issuer name, listing, website, and business description; do not infer identity from a ticker alone.
4. Require at least two concrete matched signals, such as exact legal-name plus SEC CIK, matching EIN plus CIK, or name plus verified listing and matching business context.
5. Do not invent evidence. Treat missing/conflicting data as a verification gap.
6. If Lifespan shows endDate equal to startDate (or the DATE HYGIENE FLAG appears) for a still-operating NYSE/Nasdaq issuer, list that as a conflict: living firms must have endDate null/present, not a one-day defunct stamp.

=== EXISTING PROFILE ===
${profileDossier}

=== SEC / YAHOO API EVIDENCE ===
${candidateDossier}

Deterministic pre-check: decision=${deterministicEval.decision}; nameMatch=${deterministicEval.nameMatch}; corroborations=${deterministicEval.corroborations.map((c) => `${c.kind}:${c.value}`).join('; ') || 'none'}.

Return strict JSON matching the schema.`;

	try {
		const { message } = await ollamaChatCached(
			{
				model,
				numCtx: 8192,
				format: FIRM_IDENTITY_VERDICT_SCHEMA,
				think: false,
				ollamaOptions: { temperature: 0.1 },
				messages: [
					{
						role: 'system',
						content:
							'You are a conservative corporate identity auditor. Tickers are discovery clues only; corroborate with legal names and registry identifiers.',
					},
					{ role: 'user', content: prompt },
				],
			},
			{ purpose: 'firm-identity-verdict', accept: messageParsesAsJsonObject },
		);
		const raw = assistantMessageText(message)
			.trim()
			.replace(/^```(?:json)?\s*/i, '')
			.replace(/\s*```$/i, '')
			.trim();
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const verdict =
			parsed.verdict === 'verified_same_firm' || parsed.verdict === 'different_firm'
				? parsed.verdict
				: 'needs_more_evidence';
		const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));
		const matchedSignals = Array.isArray(parsed.matchedSignals)
			? parsed.matchedSignals.map((signal) => String(signal || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const conflicts = Array.isArray(parsed.conflicts)
			? parsed.conflicts.map((conflict) => String(conflict || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const verificationGaps = Array.isArray(parsed.verificationGaps)
			? parsed.verificationGaps.map((gap) => String(gap || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const rationale = String(parsed.rationale || '').trim() || deterministicEval.rationale;
		const accepted =
			verdict === 'verified_same_firm' &&
			confidence >= 0.85 &&
			matchedSignals.length >= 2 &&
			conflicts.length === 0;
		const rejected = verdict === 'different_firm' || conflicts.length > 0;

		return {
			verdict: accepted ? 'verified_same_firm' : rejected ? 'different_firm' : 'needs_more_evidence',
			decision: accepted ? 'validated_merge' : rejected ? 'reject' : 'name_only_note',
			confidence,
			matchedSignals,
			conflicts,
			verificationGaps,
			rationale,
			usedOllama: true,
			model,
			deterministicEval,
		};
	} catch (err) {
		return {
			verdict: sharedNonTickerId ? 'verified_same_firm' : 'needs_more_evidence',
			decision: sharedNonTickerId ? 'validated_merge' : 'name_only_note',
			confidence: sharedNonTickerId ? deterministicEval.score : 0,
			matchedSignals: sharedNonTickerId
				? deterministicEval.corroborations.map((c) => `${c.kind}: ${c.value}`)
				: [],
			conflicts: [],
			verificationGaps: [
				'Ollama firm identity verifier unavailable; ticker-only or name-only evidence was not accepted.',
				err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120),
			],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model,
			deterministicEval,
		};
	}
}

/**
 * Strict multi-signal person identity verification wired into local Ollama:
 *   1. Runs deterministic `evaluateIdentityMatch()` first.
 *      - Hard conflicts (FINRA CRD, ORCID, Wikidata, IRS EIN, middle-initial mismatch,
 *        birth/death lifespan conflict) ALWAYS return `reject` — Ollama cannot override them.
 *      - Exact shared strict identifier ALWAYS returns `validated_merge` without extra LLM cost.
 *   2. For contextual / borderline / common-name matches (or when `alwaysUseOllama: true`),
 *      calls local Ollama with strict JSON Schema (`format`) + `think: false` to audit:
 *        - Common-name risk
 *        - Strict identifiers (CRD/ORCID/Wikidata/deed instrument/NID ID)
 *        - County/city/parcel/dam/lake/ranch geographic corroboration (never bare state alone)
 *        - Cross-domain entity/org/brand/deed overlap
 *        - Counter-evidence & conflicts (e.g. out-of-state FINRA broker vs local rancher)
 *   3. Safety gate on Ollama's verdict:
 *      - Upgrades to `validated_merge` ONLY when `verdict === 'verified_same_person'`,
 *        `confidence >= 0.85`, `matchedSignals.length >= 2`, and `conflicts.length === 0`.
 *      - `different_person` (or any conflict) vetoes and returns `reject`.
 *      - `needs_more_evidence` (or < 2 signals) holds strictly as `name_only_note` with explicit gaps.
 */
export async function verifyPersonIdentityWithOllama(options: {
	profileDetail: ProfileDetail;
	candidate: CandidateIdentityInput;
	precomputedEval?: IdentityEvaluation;
	model?: string;
	alwaysUseOllama?: boolean;
}): Promise<OllamaPersonIdentityVerdict> {
	const idCtx = buildProfileIdentityContext(options.profileDetail);
	const deterministicEval = options.precomputedEval || evaluateIdentityMatch(idCtx, options.candidate);

	const hasSharedStrongId =
		deterministicEval.decision === 'validated_merge' &&
		deterministicEval.corroborations.some((c) => c.kind === 'shared_identifier');

	// Hard deterministic rejects are final — never let an LLM override conflicting IDs, dates, or middle initials.
	if (deterministicEval.decision === 'reject') {
		return {
			verdict: 'different_person',
			decision: 'reject',
			confidence: 0.95,
			commonNameRisk: 'high',
			matchedSignals: [],
			conflicts: [deterministicEval.rationale],
			verificationGaps: [],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model: null,
			decisionModelProbability: null,
			deterministicEval,
		};
	}

	// Exact shared strict identifier without conflict is already deterministically proven.
	if (hasSharedStrongId && !options.alwaysUseOllama) {
		return {
			verdict: 'verified_same_person',
			decision: 'validated_merge',
			confidence: 0.98,
			commonNameRisk: 'low',
			matchedSignals: deterministicEval.corroborations.map((c) => `${c.kind}: ${c.value}`),
			conflicts: [],
			verificationGaps: [],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model: null,
			decisionModelProbability: null,
			deterministicEval,
		};
	}

	const model = options.model || DEFAULT_RESEARCH_MODEL;
	const existingDossier = formatProfileDossierForVerifier(idCtx, options.profileDetail);
	const candidateDossier = formatCandidateForVerifier(options.candidate);
	const detSummary = `Deterministic pre-check: decision=${deterministicEval.decision}, nameMatch=${deterministicEval.nameMatch}, corroborations=[${deterministicEval.corroborations.map((c) => `${c.kind}:${c.value}`).join('; ') || 'none'}]`;

	const prompt = `You are a strict forensic identity verification auditor. Determine whether the EXISTING PROFILE and the CANDIDATE RECORD refer to the EXACT SAME real individual.

STRICT RULES (CRITICAL):
1. Common / short names (tokenCount <= 3 or high-frequency pairs like "Ma Jun", "John Smith", "Li Wei") are HIGH RISK. NEVER conclude "verified_same_person" from normalizedName alone or name + bare state/country.
2. Hard block (never merge): conflicting country/jurisdiction clusters (e.g. PRC/PBOC/WEF/Tianjin executive vs US county deed parties in TX/OK) with ZERO shared strict identifiers (CRD/CIK/LEI/passport/filing) AND no verified cross-border trustee/officer co-party proof.
3. Require STRICT IDENTIFIERS OR AT LEAST TWO (2+) independent concrete contextual signals (org/role overlap; shared co-grantee/trustee/household graph; matching county/city/parcel; non-contradictory tenure windows).
4. If the existing profile is an out-of-state FINRA/SEC broker stub and the candidate is a private land/dam/deed owner elsewhere with no shared ID or link, verdict="different_person" and list the geographic/domain conflict.
5. If both have explicit middle initials/names that differ (e.g. "R." vs "D."), verdict="different_person".
6. ERA/FINRA IMPOSSIBILITY: historical figure (pre-~1950 Skull and Bones / Yale / industrialist / Fed) vs modern FINRA/BrokerCheck CRD (or vice versa) → verdict="different_person". Never verify_same_person across that fence.
7. Name-only match on a short/common name → verdict="needs_more_evidence" (treat as collision_quarantine / LEXICAL_COLLISION_ONLY) and list verificationGaps; do not absorb candidate summary/timeline into the existing profile.
8. NEVER invent facts not present in the two dossiers below.

=== EXISTING PROFILE ===
${existingDossier}

=== CANDIDATE RECORD ===
${candidateDossier}

=== DETERMINISTIC PRE-CHECK ===
${detSummary}

Return STRICT JSON matching the schema.`;

	// Optional `/v1/systemone` decision model second-opinion when a local decision model is installed
	let decisionModelProbability: number | null = null;
	try {
		const decModel = await findInstalledDecisionModel();
		if (decModel) {
			const dec = await ollamaDecide({
				model: decModel,
				state: `${existingDossier.slice(0, 1400)}\n\n---\n\n${candidateDossier.slice(0, 1400)}`,
				questions: [
					{
						id: 'same_person',
						type: 'boolean',
						question: `Do these two records strictly describe the exact same individual "${idCtx.name}" with multi-signal corroboration (not a namesake)?`,
					},
				],
			});
			const prob = dec?.answers[0]?.yesProbability;
			if (typeof prob === 'number') decisionModelProbability = prob;
		}
	} catch {
		/* non-fatal */
	}

	try {
		const { message } = await ollamaChatCached(
			{
				model,
				numCtx: 8192,
				format: PERSON_IDENTITY_VERDICT_SCHEMA,
				think: false,
				ollamaOptions: { temperature: 0.1 },
				messages: [
					{
						role: 'system',
						content:
							'You are an entity-resolution adjudicator. Never merge two records on name similarity alone. For short or common names (tokenCount<=3 or high-frequency surname/given pairs like "Ma Jun"): require >=2 independent corroborating anchors (jurisdiction, institution/role, shared co-party/trustee, or verified identifier) to verify same person. If jurisdictions conflict (e.g. CN executive vs US county deed) with no shared identifier or co-party proof, return different_person / separate_collision_fence. Output valid JSON matching the schema.',
					},
					{ role: 'user', content: prompt },
				],
			},
			{ purpose: 'person-identity-verdict', accept: messageParsesAsJsonObject },
		);

		const raw = assistantMessageText(message).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const rawVerdict = String(parsed.verdict || 'needs_more_evidence');
		const verdict: OllamaPersonIdentityVerdict['verdict'] =
			rawVerdict === 'verified_same_person' || rawVerdict === 'different_person'
				? rawVerdict
				: 'needs_more_evidence';
		const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));
		const commonNameRisk: OllamaPersonIdentityVerdict['commonNameRisk'] =
			parsed.commonNameRisk === 'low' || parsed.commonNameRisk === 'high' ? parsed.commonNameRisk : 'medium';
		const matchedSignals = Array.isArray(parsed.matchedSignals)
			? parsed.matchedSignals.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const conflicts = Array.isArray(parsed.conflicts)
			? parsed.conflicts.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const verificationGaps = Array.isArray(parsed.verificationGaps)
			? parsed.verificationGaps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10)
			: [];
		const rationale = String(parsed.rationale || '').trim() || deterministicEval.rationale;

		// Enforce hard code-level safety gate on Ollama's output:
		let finalDecision: IdentityDecision;
		let finalVerdict = verdict;
		if (verdict === 'different_person' || conflicts.length > 0 || (decisionModelProbability != null && decisionModelProbability < 0.25)) {
			finalVerdict = 'different_person';
			finalDecision = 'reject';
		} else if (
			verdict === 'verified_same_person' &&
			confidence >= 0.85 &&
			matchedSignals.length >= 2 &&
			conflicts.length === 0 &&
			(decisionModelProbability == null || decisionModelProbability >= 0.65)
		) {
			finalDecision = 'validated_merge';
		} else {
			finalVerdict = 'needs_more_evidence';
			finalDecision = 'name_only_note';
		}

		return {
			verdict: finalVerdict,
			decision: finalDecision,
			confidence,
			commonNameRisk,
			matchedSignals,
			conflicts,
			verificationGaps,
			rationale,
			usedOllama: true,
			model,
			decisionModelProbability,
			deterministicEval,
		};
	} catch (err: unknown) {
		// Safe fallback: if Ollama fails, keep deterministic strict result (never loosen it!)
		return {
			verdict: deterministicEval.decision === 'validated_merge' ? 'verified_same_person' : 'needs_more_evidence',
			decision: deterministicEval.decision,
			confidence: deterministicEval.score,
			commonNameRisk: 'high',
			matchedSignals: deterministicEval.corroborations.map((c) => `${c.kind}: ${c.value}`),
			conflicts: [],
			verificationGaps: [
				deterministicEval.missingValidationHint || 'Ollama identity verifier unavailable; held strictly.',
				err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120),
			],
			rationale: deterministicEval.rationale,
			usedOllama: false,
			model,
			decisionModelProbability,
			deterministicEval,
		};
	}
}

/** Tool wrapper for the Research Agent & local MCP server (`verify_person_identity`). */
export async function verifyPersonIdentityTool(args: {
	profile: string;
	candidateName: string;
	candidateContext: string;
	candidateCounty?: string;
	candidateState?: string;
	candidateLocations?: string[];
	candidateFirms?: string[];
	candidateIdentifiers?: Array<{ scheme: string; value: string }>;
	candidateStartDate?: string;
	candidateEndDate?: string;
}): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	const detail = getProfileDetail(String(args.profile || '').trim());
	if (!detail) {
		return { ok: false, result: { error: `Profile not found: ${args.profile}` } };
	}
	const locs = [
		...(Array.isArray(args.candidateLocations) ? args.candidateLocations : []),
		[args.candidateCounty, args.candidateState].filter(Boolean).join(', '),
	]
		.map((s) => String(s || '').trim())
		.filter(Boolean);

	const res = await verifyPersonIdentityWithOllama({
		profileDetail: detail,
		candidate: {
			candidateName: String(args.candidateName || '').trim(),
			candidateLocations: locs,
			candidateFirms: Array.isArray(args.candidateFirms) ? args.candidateFirms : [],
			candidateIdentifiers: Array.isArray(args.candidateIdentifiers) ? args.candidateIdentifiers : [],
			candidateStartDate: args.candidateStartDate || null,
			candidateEndDate: args.candidateEndDate || null,
			candidateText: String(args.candidateContext || '').trim(),
		},
		alwaysUseOllama: true,
	});

	return {
		ok: true,
		result: {
			profile: {
				id: detail.profile.id,
				slug: detail.profile.slug,
				name: detail.profile.name,
				profileType: detail.profile.profileType,
			},
			candidateName: args.candidateName,
			...res,
		},
	};
}
