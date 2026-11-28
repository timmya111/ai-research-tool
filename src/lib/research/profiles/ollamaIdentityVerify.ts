import {
	assistantMessageText,
	DEFAULT_RESEARCH_MODEL,
	findInstalledDecisionModel,
	ollamaChat,
	ollamaDecide,
} from '@/lib/research/ollama';
import {
	buildProfileIdentityContext,
	evaluateIdentityMatch,
	type CandidateIdentityInput,
	type ProfileIdentityContext,
} from '@/lib/research/profiles/identity';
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

function formatProfileDossierForVerifier(ctx: ProfileIdentityContext, detail?: ProfileDetail | null): string {
	const lines: string[] = [
		`Canonical Name: ${ctx.name}`,
		`Profile Type: ${ctx.profileType}`,
	];
	if (ctx.aliases.length) lines.push(`Aliases / Other Names: ${ctx.aliases.slice(0, 10).join('; ')}`);
	if (ctx.startDate || ctx.endDate) lines.push(`Lifespan / Dates: ${ctx.startDate || '?'} → ${ctx.endDate || 'present'}`);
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
1. Common names (e.g. "Bob Simpson", "John Smith", "David Miller") are HIGH RISK for false-positive merges. NEVER conclude "verified_same_person" from a shared name + bare state (e.g. "Texas") alone.
2. Require STRICT IDENTIFIERS (CRD#, ORCID, Wikidata QID, deed instrument, EIN/parcel) OR AT LEAST TWO (2+) independent concrete contextual signals tying them together (for example: matching county/city/address + shared company/ranch/dam/brand/institution/deed).
3. If the existing profile is an out-of-state FINRA/SEC broker stub (e.g. MN/CO) and the candidate is a private land/dam/deed owner in another state (e.g. TX) with no shared ID or link, you MUST output verdict="different_person" and list the geographic/domain conflict.
4. If both have explicit middle initials/names that differ (e.g. "R." vs "D."), output verdict="different_person".
5. If there are no hard conflicts but fewer than 2 independent concrete signals (or no strict ID / deed parcel confirmation), output verdict="needs_more_evidence" and list the exact verificationGaps needed (e.g. "County CAD parcel / deed book & page", "Shared employer or LLC filing").
6. NEVER invent facts not present in the two dossiers below.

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
		const { message } = await ollamaChat({
			model,
			numCtx: 8192,
			format: PERSON_IDENTITY_VERDICT_SCHEMA,
			think: false,
			ollamaOptions: { temperature: 0.1 },
			messages: [
				{
					role: 'system',
					content:
						'You are a strict forensic identity verification engine. Never merge common names without strict identifiers or >=2 independent contextual anchors. Output valid JSON matching the schema.',
				},
				{ role: 'user', content: prompt },
			],
		});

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
