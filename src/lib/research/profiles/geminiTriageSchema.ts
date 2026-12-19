/**
 * Shared Gemini → Ollama alignment triage contract.
 * Copy prompt for /profiles/alignments; apply tool parses the same JSON.
 */

import { ALIGNMENT_AUTO_HEAL_RULES } from '@/lib/research/profiles/alignmentAutoHeal';

export const ALIGNMENT_TRIAGE_SCHEMA_VERSION = 'alignment-triage.v1' as const;

export const GEMINI_ALIGNMENT_TRIAGE_JSON_SCHEMA = {
	$schema: 'https://json-schema.org/draft/2020-12/schema',
	title: 'GeminiAlignmentTriageBundle',
	type: 'object',
	additionalProperties: false,
	required: ['schemaVersion', 'recommendations'],
	properties: {
		schemaVersion: {
			const: ALIGNMENT_TRIAGE_SCHEMA_VERSION,
			description: 'Must be exactly alignment-triage.v1',
		},
		source: {
			type: 'object',
			additionalProperties: true,
			properties: {
				reviewedAt: { type: 'string', description: 'ISO timestamp when Gemini finished review' },
				apiBase: { type: 'string', description: 'API base used (tunnel or localhost)' },
				query: { type: 'object', description: 'Filters used while reading chunks' },
				rowsReviewed: { type: 'integer', minimum: 0 },
				notes: { type: 'string' },
			},
		},
		recommendations: {
			type: 'array',
			minItems: 1,
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['id', 'action', 'rationale'],
				properties: {
					id: {
						type: 'string',
						description: 'alignment_candidates.id from the API row',
					},
					action: {
						type: 'string',
						enum: ['merge', 'accept', 'dismiss', 'propose'],
						description:
							'merge = same legal entity; accept = confirm relationship, keep distinct nodes; dismiss = noise; propose = reset',
					},
					autoMerge: {
						type: 'boolean',
						description:
							'Only with accept. Default false. Set true only for shared_identifier same-kind CRD twins.',
					},
					keepId: {
						type: 'string',
						description: 'Optional profile id/slug to keep when action=merge',
					},
					mergeId: {
						type: 'string',
						description: 'Optional profile id/slug to absorb when action=merge',
					},
					preferKeep: { type: 'boolean' },
					force: {
						type: 'boolean',
						description: 'Dangerous: merge despite conflicting major IDs. Default false.',
					},
					confidence: { type: 'number', minimum: 0, maximum: 1 },
					rationale: {
						type: 'string',
						description: 'Short reason (echoed into triage note)',
					},
					leftName: { type: 'string' },
					rightName: { type: 'string' },
					kind: { type: 'string' },
					pct: { type: 'number' },
				},
			},
		},
	},
} as const;

export type GeminiTriageAction = 'merge' | 'accept' | 'dismiss' | 'propose';

export type GeminiTriageRecommendation = {
	id: string;
	action: GeminiTriageAction;
	autoMerge?: boolean;
	keepId?: string;
	mergeId?: string;
	preferKeep?: boolean;
	force?: boolean;
	confidence?: number;
	rationale: string;
	leftName?: string;
	rightName?: string;
	kind?: string;
	pct?: number;
};

export type GeminiTriageBundle = {
	schemaVersion: typeof ALIGNMENT_TRIAGE_SCHEMA_VERSION;
	source?: {
		reviewedAt?: string;
		apiBase?: string;
		query?: Record<string, unknown>;
		rowsReviewed?: number;
		notes?: string;
	};
	recommendations: GeminiTriageRecommendation[];
};

const EXAMPLE_BUNDLE: GeminiTriageBundle = {
	schemaVersion: ALIGNMENT_TRIAGE_SCHEMA_VERSION,
	source: {
		reviewedAt: '2026-12-01T00:00:00.000Z',
		apiBase: 'http://127.0.0.1:3333',
		query: { status: 'proposed', sort: 'score_asc', orderMode: 'score_only' },
		rowsReviewed: 25,
		notes: 'Example only — replace with real ids from the API.',
	},
	recommendations: [
		{
			id: 'ALIGNMENT_UUID',
			action: 'dismiss',
			confidence: 0.9,
			rationale: 'Block/city co-location without same-kind CRD or secondary peer edge.',
			leftName: 'Example Org A',
			rightName: 'Example Org B',
			kind: 'block_colocation',
			pct: 14,
		},
		{
			id: 'ALIGNMENT_UUID_2',
			action: 'accept',
			autoMerge: false,
			confidence: 0.85,
			rationale: 'Same-building affiliate with shared brand; keep distinct legal entities.',
			leftName: 'Example Parent',
			rightName: 'Example Securities LLC',
			kind: 'building_colocation',
			pct: 28,
		},
		{
			id: 'ALIGNMENT_UUID_3',
			action: 'merge',
			preferKeep: true,
			confidence: 0.95,
			rationale: 'Exact legal-name twin (LLC casing / punctuation only).',
			leftName: 'ACME LLC',
			rightName: 'Acme, LLC',
			kind: 'same_entity_alias',
			pct: 91,
		},
	],
};

export function buildGeminiAlignmentsSharePrompt(opts?: {
	baseUrl?: string;
	token?: string | null;
	status?: string;
	limit?: number;
}): string {
	const base = String(opts?.baseUrl || 'http://127.0.0.1:3333').replace(/\/$/, '');
	const token = opts?.token ? String(opts.token).trim() : '';
	const status = opts?.status || 'proposed';
	const limit = Math.max(25, Math.min(250, Number(opts?.limit || 100)));
	const tokQ = token ? `&token=${encodeURIComponent(token)}` : '';
	const tokHint = token
		? `Include token on every request (?token=… or Authorization: Bearer).`
		: `If the host is a public tunnel, append ?token=YOUR_GEMINI_ALIGNMENTS_TOKEN (or set the Bearer header).`;

	const summaryUrl = `${base}/api/gemini/alignments?summary=1&status=${encodeURIComponent(status)}${tokQ}`;
	const firstChunkUrl = `${base}/api/gemini/alignments?status=${encodeURIComponent(status)}&sort=score_asc&orderMode=score_only&limit=${limit}&offset=0&includeRules=1&includeEvidence=1${tokQ}`;
	const helpUrl = `${base}/api/gemini/alignments?help=1${tokQ}`;

	return `You are reviewing Entity Profile alignment candidates for a local research app.

## Read all alignment data (chunked)
${tokHint}

1. Inventory first:
${summaryUrl}

2. Walk every matching row (do not stop after one page). Follow \`nextUrl\` / \`hasMore\` until done:
${firstChunkUrl}

3. Optional help + scoring rules:
${helpUrl}

Each row includes: \`id\`, \`pct\`, \`kind\`, \`status\`, \`left\`/\`right\` {id,name,slug,type}, \`matchingSignals\`, \`conflictOrPenaltyCues\`, \`rationale\`, \`evidence\`.

## Decision rules
- **merge** — true same-entity duplicates only (same-kind CRD/CIK/EIN/CUSIP, or exact/near-exact legal name + alias/DBA of one legal entity). Never merge distinct subsidiaries/affiliates, different people who share a name, or cross-type pairs (education↔firm).
- **accept** (\`autoMerge: false\` unless shared_identifier same-kind CRD) — real relationships that must stay distinct nodes (affiliates, same-building brand clusters, corroborated geo/timeline links).
- **dismiss** — noise: metro/block density without ID, weak token collisions, bare name-only hits, malformed geo.
- Prefer \`dry\` reasoning first; only emit actions you are confident about. Skip uncertain rows (omit them).

${ALIGNMENT_AUTO_HEAL_RULES}

## REQUIRED output
Return ONE JSON object only (no markdown fences, no prose before/after) that validates against this schema:

${JSON.stringify(GEMINI_ALIGNMENT_TRIAGE_JSON_SCHEMA, null, 2)}

### Example shape
${JSON.stringify(EXAMPLE_BUNDLE, null, 2)}

After you finish, the human will paste your JSON into the local Ollama research chat, which applies each recommendation via \`apply_gemini_alignment_triage\` / \`triage_profile_alignment\`.
`;
}

/** Extract a triage bundle from free text (paste into chat). */
export function parseGeminiTriageBundle(raw: unknown): {
	ok: true;
	bundle: GeminiTriageBundle;
} | {
	ok: false;
	error: string;
} {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (!text) return { ok: false, error: 'Empty paste' };
		// Strip optional ```json fences
		const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
		const candidate = fenced ? fenced[1].trim() : text;
		// Prefer outermost { ... }
		const start = candidate.indexOf('{');
		const end = candidate.lastIndexOf('}');
		if (start < 0 || end <= start) return { ok: false, error: 'No JSON object found in paste' };
		try {
			value = JSON.parse(candidate.slice(start, end + 1));
		} catch (e: unknown) {
			return { ok: false, error: `JSON parse failed: ${e instanceof Error ? e.message : String(e)}` };
		}
	}
	if (!value || typeof value !== 'object') return { ok: false, error: 'Bundle must be an object' };
	const obj = value as Record<string, unknown>;
	if (obj.schemaVersion !== ALIGNMENT_TRIAGE_SCHEMA_VERSION) {
		return {
			ok: false,
			error: `schemaVersion must be "${ALIGNMENT_TRIAGE_SCHEMA_VERSION}" (got ${String(obj.schemaVersion)})`,
		};
	}
	const recs = obj.recommendations;
	if (!Array.isArray(recs) || recs.length === 0) {
		return { ok: false, error: 'recommendations must be a non-empty array' };
	}
	const recommendations: GeminiTriageRecommendation[] = [];
	for (let i = 0; i < recs.length; i++) {
		const r = recs[i];
		if (!r || typeof r !== 'object') {
			return { ok: false, error: `recommendations[${i}] must be an object` };
		}
		const row = r as Record<string, unknown>;
		const id = String(row.id || '').trim();
		const action = String(row.action || '').trim() as GeminiTriageAction;
		const rationale = String(row.rationale || '').trim();
		if (!id) return { ok: false, error: `recommendations[${i}].id required` };
		if (!['merge', 'accept', 'dismiss', 'propose'].includes(action)) {
			return { ok: false, error: `recommendations[${i}].action invalid` };
		}
		if (!rationale) return { ok: false, error: `recommendations[${i}].rationale required` };
		recommendations.push({
			id,
			action,
			rationale,
			autoMerge: row.autoMerge === undefined ? undefined : Boolean(row.autoMerge),
			keepId: row.keepId != null ? String(row.keepId) : undefined,
			mergeId: row.mergeId != null ? String(row.mergeId) : undefined,
			preferKeep: row.preferKeep === undefined ? undefined : Boolean(row.preferKeep),
			force: row.force === undefined ? undefined : Boolean(row.force),
			confidence: typeof row.confidence === 'number' ? row.confidence : undefined,
			leftName: row.leftName != null ? String(row.leftName) : undefined,
			rightName: row.rightName != null ? String(row.rightName) : undefined,
			kind: row.kind != null ? String(row.kind) : undefined,
			pct: typeof row.pct === 'number' ? row.pct : undefined,
		});
	}
	return {
		ok: true,
		bundle: {
			schemaVersion: ALIGNMENT_TRIAGE_SCHEMA_VERSION,
			source: (obj.source as GeminiTriageBundle['source']) || undefined,
			recommendations,
		},
	};
}
