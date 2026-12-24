/**
 * Chart Studio create-gate — two-stage Ollama decision for keyword → profile mint.
 *
 * Stage 1 (fast typed gate): nimble-v3 / nimble / tev1 via `/v1/systemone`
 * Stage 2 (nuance escalate): laguna-xs-2.1 / nemotron-3.5-lightning / qwen3.8
 *   (warm-core fallbacks: ornith / qwen3.5) when Stage 1 returns NEEDS_REVIEW
 *
 * Encodes hard-won densify lessons (Craighead store≠dam, Town Caddo≠Caddo County,
 * LEXICAL_COLLISION_ONLY fences, CAD soft people, required_anchor / distinct_from).
 */
import {
	assistantMessageText,
	findInstalledDecisionModel,
	ollamaChat,
	ollamaDecide,
	PREFERRED_NUANCE_MODELS,
	resolveInstalledModel,
	ollamaTags,
} from '@/lib/research/ollama';

export const CREATE_GATE_DECISIONS = [
	'CREATE_NEW_PROFILE',
	'LINK_EXISTING_PROFILE',
	'LEXICAL_COLLISION_SKIP',
	'NEEDS_REVIEW',
] as const;

export type CreateGateDecision = (typeof CREATE_GATE_DECISIONS)[number];

export type CreateGateInput = {
	keyword: string;
	surroundingSnippet?: string | null;
	pageTitle?: string | null;
	profileTypeHint?: string | null;
	/** Existing same-name / near-name cards already in profiles.sqlite */
	existingAnchors?: Array<{
		slug: string;
		name: string;
		profileType?: string;
		summaryExcerpt?: string;
		locationHint?: string;
		fenceNote?: string;
	}>;
	/** Parent card context (mention fanout / Stage-5 discovery) */
	parentSlug?: string | null;
	parentName?: string | null;
	parentType?: string | null;
};

export type CreateGateResult = {
	decision: CreateGateDecision;
	confidence: number;
	rationale: string;
	linkSlug?: string | null;
	stage: 1 | 2;
	model: string | null;
	escalated: boolean;
};

/** Standing Chart Studio rules baked into every gate state. */
export const CHART_STUDIO_CREATE_GATE_RULES = `
Chart Studio profile-mint rules (hard):
1. Same keyword ≠ same entity. Place/store/dam/person collisions must stay fenced.
   Examples: "Craighead" 5&10 Store (Caddo, OK) ≠ Craighead Lake Dam (Monroe County, TN);
   Town of Caddo ≠ Caddo County; Cornwall Iron Furnace history ≠ modern namesakes.
2. Prefer LINK_EXISTING_PROFILE when a strong ID or ≥2 independent anchors match
   (address+deed, CRD, CIK, Wikidata QID, unique middle initial + employer + place).
3. Prefer LEXICAL_COLLISION_SKIP when names match but place, era, generation, or
   entity class differs — stamp LEXICAL_COLLISION_ONLY / distinct_from; do NOT merge
   and do NOT Timeline-fold peers across fences.
4. CREATE_NEW_PROFILE only with a required_anchor (place/county/state, date window,
   employer/org, or registry ID). Thin name-only hits → NEEDS_REVIEW or SKIP.
5. Never invent kinship, deeds, CRDs, or employment from tax-roll / OCR alone —
   but soft person/firm stubs from CAD owner-of-record ARE allowed when name +
   street address (or parcel account) is present; mark unverified / SITE_CONTEXT.
6. CAD/tax-roll densify: soft people/firms OK (CREATE_NEW_PROFILE with address anchor);
   do not mint street/parcel/address structures for residential situs or thin unknown people;
   mint an address structure ONLY when a named durable building / civic or commercial
   landmark is tied to the site (city capital that does not degrade) — otherwise keep
   situs on profile_locations; trailing "&" on CAD = unspecified co-owner (not a second person card).
7. summaryLocked / researchFillAllSkip protect curated cards from category crawls;
   explicit selection Research & Fill may still hydrate them.
8. Reject cross-type merges (person↔firm, structure facility↔person) on name alone.
9. historic_event mint: Actor-Gate — concrete date + primary class (M&A/bankruptcy/IPO/regulatory/
   deed/probate/leadership/infrastructure/vital) + ≥1 firm/person hard edge + primary filing/
   deed/docket/obituary/wire — NEVER opinion/op-ed/trend essays or unnamed aggregates.
10. education:* = institutions ONLY (university/college/K-12/district/academy/seminary) PLUS
    churches/parishes/dioceses/congregations (filing_regime church_508c1a — do NOT require
    IPEDS/NCES/990). Never mint education nodes from bare degrees (M.E., B.S., MBA, J.D.,
    Ph.D., L.L.M.), majors, or credential phrases. Fraternal lodges (A.F. & A.M.) are nonprofit.
11. nonprofit:* = tax-exempt orgs anchored to IRS EIN + Form 990/990-PF/990-EZ (not SEC CIK/
    ticker). Keep private foundations DISTINCT from founding firm/family (FUNDED_BY /
    RELATED_ORG). Reject churches/parishes/dioceses → education. NTEE major letter only.
    Auto-revocation → status revoked (keep edges). Never guess EIN.
`.trim();

const GATE_CHOICES = [...CREATE_GATE_DECISIONS];

function truthyEnv(name: string, defaultOn = true): boolean {
	const v = String(process.env[name] ?? (defaultOn ? '1' : '0')).trim().toLowerCase();
	if (!v) return defaultOn;
	return !(v === '0' || v === 'false' || v === 'off' || v === 'no');
}

function buildState(input: CreateGateInput): string {
	const anchors = (input.existingAnchors || [])
		.slice(0, 8)
		.map((a, i) => {
			const bits = [
				`#${i + 1} ${a.slug}`,
				a.name,
				a.profileType || '',
				a.locationHint || '',
				a.fenceNote || '',
				(a.summaryExcerpt || '').slice(0, 180),
			].filter(Boolean);
			return `- ${bits.join(' | ')}`;
		})
		.join('\n');

	return [
		CHART_STUDIO_CREATE_GATE_RULES,
		'',
		`Keyword: ${input.keyword}`,
		input.profileTypeHint ? `Hinted type: ${input.profileTypeHint}` : '',
		input.pageTitle ? `Page title: ${input.pageTitle}` : '',
		input.parentSlug
			? `Parent profile: ${input.parentName || ''} (${input.parentType || ''}) <${input.parentSlug}>`
			: '',
		'',
		'Surrounding page/snippet context:',
		String(input.surroundingSnippet || '').replace(/\s+/g, ' ').trim().slice(0, 1200) || '(none)',
		'',
		'Existing near-name / collision candidates in profiles.sqlite:',
		anchors || '(none listed)',
	]
		.filter((line) => line !== '')
		.join('\n');
}

function normalizeDecision(raw: string | null | undefined): CreateGateDecision | null {
	const s = String(raw || '')
		.trim()
		.toUpperCase()
		.replace(/[\s-]+/g, '_');
	if (!s) return null;
	if (CREATE_GATE_DECISIONS.includes(s as CreateGateDecision)) return s as CreateGateDecision;
	if (/CREATE|MINT|NEW_PROFILE/.test(s)) return 'CREATE_NEW_PROFILE';
	if (/LINK|MERGE|EXISTING|SAME/.test(s)) return 'LINK_EXISTING_PROFILE';
	if (/LEXICAL|COLLISION|DISTINCT|FENCE|SKIP/.test(s)) return 'LEXICAL_COLLISION_SKIP';
	if (/REVIEW|AMBIG|UNSURE|NEED/.test(s)) return 'NEEDS_REVIEW';
	return null;
}

async function resolveNuanceModel(): Promise<string | null> {
	const env = String(process.env.RESEARCH_NUANCE_MODEL || '').trim();
	const tags = (await ollamaTags()).models;
	if (env) return resolveInstalledModel(env, tags);
	for (const p of PREFERRED_NUANCE_MODELS) {
		const hit = resolveInstalledModel(p, tags);
		if (hit) return hit;
	}
	for (const p of ['qwen2.5:14b', 'deepseek-r1:14b', 'phi4-reasoning:latest']) {
		const hit = resolveInstalledModel(p, tags);
		if (hit) return hit;
	}
	return null;
}

const STAGE1_SCHEMA = {
	type: 'object',
	properties: {
		decision: { type: 'string', enum: [...CREATE_GATE_DECISIONS] },
		confidence: { type: 'number' },
		rationale: { type: 'string' },
		linkSlug: { type: ['string', 'null'] },
	},
	required: ['decision', 'confidence', 'rationale'],
} as const;

async function stage1Decide(input: CreateGateInput): Promise<CreateGateResult | null> {
	const model = await findInstalledDecisionModel();
	if (!model) return null;
	const state = buildState(input);

	// Prefer `/v1/systemone` when healthy; fall back to chat+JSON (Ollama 0.40.x systemone
	// currently 400s on this host — chat path keeps Chart Studio gates working).
	const triage = await ollamaDecide({
		model,
		state,
		questions: [
			{
				id: 'create_gate',
				type: 'choice',
				choices: GATE_CHOICES,
				criteria: {
					CREATE_NEW_PROFILE:
						'Distinct entity WITH a required_anchor (place/county/state, street address, parcel/CAD account, date window, employer, or registry ID). Use even when a same-name peer exists — fence via distinct_from. CAD owner-of-record + address → CREATE soft person/firm.',
					LINK_EXISTING_PROFILE:
						'Same entity as an existing listed anchor (≥2 independent signals or a strong ID such as CRD/CIK/QID/address+deed)',
					LEXICAL_COLLISION_SKIP:
						'Keyword is only a namesake mention WITHOUT enough anchors to mint, OR would collide with an existing card and should not create — stamp LEXICAL_COLLISION_ONLY; never merge. Do NOT use SKIP for CAD owner+address soft staging.',
					NEEDS_REVIEW:
						'Ambiguous place/era/generation/class — escalate to nuance model',
				},
				question: `For keyword "${input.keyword}", choose ONE action given the snippet and existing anchors.`,
			},
			{
				id: 'confidence',
				type: 'rating',
				question: 'Confidence in that create-gate decision from uncertain to certain.',
			},
		],
	});
	if (triage) {
		const choiceAns = triage.answers.find((a) => a.id === 'create_gate') || triage.answers[0];
		const confAns = triage.answers.find((a) => a.id === 'confidence');
		let decision = normalizeDecision(choiceAns?.choice) || 'NEEDS_REVIEW';
		const rawChoice = (choiceAns?.raw || {}) as Record<string, unknown>;
		const probs =
			rawChoice.probabilities && typeof rawChoice.probabilities === 'object'
				? (rawChoice.probabilities as Record<string, number>)
				: null;
		// Near-tie between CREATE and SKIP (or any top-2 within 0.15) → escalate nuance.
		if (probs) {
			const ranked = Object.entries(probs)
				.map(([k, v]) => [normalizeDecision(k) || k, Number(v)] as const)
				.filter(([, v]) => Number.isFinite(v))
				.sort((a, b) => b[1] - a[1]);
			const top = ranked[0];
			const second = ranked[1];
			if (top && second && top[1] - second[1] < 0.15) {
				decision = 'NEEDS_REVIEW';
			}
		}
		const choiceProb =
			decision !== 'NEEDS_REVIEW' && probs && typeof probs[decision] === 'number'
				? Number(probs[decision])
				: decision === 'NEEDS_REVIEW' && probs
					? Math.max(...Object.values(probs).map(Number).filter(Number.isFinite), 0)
					: null;
		const score =
			typeof confAns?.score === 'number'
				? confAns.score
				: typeof choiceAns?.score === 'number'
					? choiceAns.score
					: typeof choiceProb === 'number'
						? choiceProb * 10
						: typeof rawChoice.confidence === 'number'
							? Number(rawChoice.confidence) <= 1
								? Number(rawChoice.confidence) * 10
								: Number(rawChoice.confidence)
							: 5;
		const confidence = Math.max(0, Math.min(1, score > 1 ? score / 10 : score));
		let linkSlug: string | null = null;
		if (decision === 'LINK_EXISTING_PROFILE' && input.existingAnchors?.length) {
			linkSlug = input.existingAnchors[0]?.slug || null;
		}
		return {
			decision,
			confidence,
			rationale: `Stage-1 systemone/${model}: ${decision}`,
			linkSlug,
			stage: 1,
			model,
			escalated: false,
		};
	}

	// Decision-only models (nimble/tev1/nemotron-decision) reject /api/chat — fall back to a
	// chat-capable classifier (qwen3.5 / ornith) with the same Chart Studio rules.
	const chatModel = await resolveStage1ChatFallback();
	if (!chatModel) return null;
	try {
		const { message } = await ollamaChat({
			model: chatModel,
			numCtx: 8192,
			format: STAGE1_SCHEMA,
			think: false,
			optionMode: 'extract',
			ollamaOptions: { temperature: 0.1 },
			messages: [
				{
					role: 'system',
					content:
						'You are Chart Studio Stage-1 create-gate. Output STRICT JSON only with decision, confidence (0-1), rationale, optional linkSlug. ' +
						'Prefer LEXICAL_COLLISION_SKIP or NEEDS_REVIEW over CREATE when place/era/class differ.',
				},
				{
					role: 'user',
					content:
						`${state}\n\nReturn JSON: decision one of ${GATE_CHOICES.join('|')}, confidence 0-1, rationale, linkSlug if LINK.`,
				},
			],
		});
		const raw = assistantMessageText(message)
			.trim()
			.replace(/^```(?:json)?\s*/i, '')
			.replace(/\s*```$/i, '')
			.trim();
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const decision = normalizeDecision(String(parsed.decision || '')) || 'NEEDS_REVIEW';
		const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));
		return {
			decision,
			confidence,
			rationale: String(parsed.rationale || '').trim() || `Stage-1 chat/${chatModel}: ${decision}`,
			linkSlug: parsed.linkSlug ? String(parsed.linkSlug) : input.existingAnchors?.[0]?.slug || null,
			stage: 1,
			model: chatModel,
			escalated: false,
		};
	} catch {
		return null;
	}
}

async function resolveStage1ChatFallback(): Promise<string | null> {
	const env = String(process.env.RESEARCH_CREATE_GATE_CHAT_MODEL || '').trim();
	const tags = (await ollamaTags()).models;
	if (env) return resolveInstalledModel(env, tags);
	for (const p of ['qwen3.5:9b', 'ornith:latest', 'qwen2.5:7b', 'llama3.1:8b']) {
		const hit = resolveInstalledModel(p, tags);
		if (hit) return hit;
	}
	return null;
}

const NUANCE_SCHEMA = {
	type: 'object',
	properties: {
		decision: { type: 'string', enum: [...CREATE_GATE_DECISIONS] },
		confidence: { type: 'number' },
		rationale: { type: 'string' },
		linkSlug: { type: ['string', 'null'] },
		requiredAnchor: { type: ['string', 'null'] },
		collisionNote: { type: ['string', 'null'] },
	},
	required: ['decision', 'confidence', 'rationale'],
} as const;

async function stage2Nuance(input: CreateGateInput, prior: CreateGateResult): Promise<CreateGateResult> {
	const model = await resolveNuanceModel();
	if (!model) {
		return {
			...prior,
			decision: 'NEEDS_REVIEW',
			rationale: `${prior.rationale}; nuance model unavailable — hold create`,
			escalated: true,
		};
	}
	const state = buildState(input);
	const { message } = await ollamaChat({
		model,
		numCtx: 8192,
		format: NUANCE_SCHEMA,
		think: true,
		optionMode: 'extract',
		ollamaOptions: { temperature: 0.15 },
		messages: [
			{
				role: 'system',
				content:
					'You are Chart Studio\'s nuance create-gate. Think carefully about place/county/state, date windows, ' +
					'corporate vs family lines, and LEXICAL_COLLISION_ONLY fences. Output STRICT JSON only. ' +
					'CAD/tax-roll owner-of-record with a street address or parcel account → CREATE_NEW_PROFILE (soft/unverified); ' +
					'do not SKIP solely because the source is a tax roll. ' +
					'When place/era/class collide without a clear new-entity anchor, prefer LEXICAL_COLLISION_SKIP or NEEDS_REVIEW. ' +
					'Never invent kinship, deeds, CRDs, or employment.',
			},
			{
				role: 'user',
				content:
					`${state}\n\nStage-1 decision was ${prior.decision} (confidence ${prior.confidence.toFixed(2)}).\n` +
					`Re-evaluate and return JSON with decision, confidence (0-1), rationale, optional linkSlug, ` +
					`requiredAnchor (if CREATE), collisionNote (if SKIP).`,
			},
		],
	});
	const raw = assistantMessageText(message)
		.trim()
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/\s*```$/i, '')
		.trim();
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const decision = normalizeDecision(String(parsed.decision || '')) || 'NEEDS_REVIEW';
		const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? prior.confidence)));
		return {
			decision,
			confidence,
			rationale: String(parsed.rationale || '').trim() || `Stage-2 ${model}`,
			linkSlug: parsed.linkSlug ? String(parsed.linkSlug) : prior.linkSlug,
			stage: 2,
			model,
			escalated: true,
		};
	} catch {
		return {
			...prior,
			decision: 'NEEDS_REVIEW',
			rationale: `${prior.rationale}; Stage-2 parse failed — hold create`,
			stage: 2,
			model,
			escalated: true,
		};
	}
}

/**
 * Run Chart Studio create-gate. Returns null when gate disabled or no decision model.
 * Callers should treat null as "no opinion — keep prior deterministic path".
 */
export async function runChartStudioCreateGate(input: CreateGateInput): Promise<CreateGateResult | null> {
	if (!truthyEnv('RESEARCH_CREATE_GATE', true)) return null;
	const kw = String(input.keyword || '').trim();
	if (!kw || kw.length < 2) return null;

	const stage1 = await stage1Decide(input);
	if (!stage1) return null;

	const lowConfidence = stage1.confidence < 0.55;
	const needsEscalation = stage1.decision === 'NEEDS_REVIEW' || lowConfidence;
	if (!needsEscalation || !truthyEnv('RESEARCH_CREATE_GATE_ESCALATE', true)) {
		return stage1;
	}
	return stage2Nuance(input, stage1);
}

/** Map gate decision onto pipeline create / link / skip actions. */
export function applyCreateGateToMintAction(
	gate: CreateGateResult,
): 'create' | 'link' | 'skip' | 'hold' {
	switch (gate.decision) {
		case 'CREATE_NEW_PROFILE':
			// Soft CAD / Stage-2 nuance often lands ~0.35–0.55; 0.45 was holding valid soft mints.
			return gate.confidence >= 0.35 ? 'create' : 'hold';
		case 'LINK_EXISTING_PROFILE':
			return 'link';
		case 'LEXICAL_COLLISION_SKIP':
			return 'skip';
		case 'NEEDS_REVIEW':
		default:
			return 'hold';
	}
}
