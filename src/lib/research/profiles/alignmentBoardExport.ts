/**
 * Full alignments-board export: every matching candidate with profile peeks,
 * merge-insight text, and full knowledge-doc OCR (same detail the UI expands).
 */
import { listAlignments, type AlignmentOrderMode, type AlignmentScoreSort } from '@/lib/research/profiles/align';
import { getDocument } from '@/lib/research/knowledge/documents';
import { redactPiiIdentifiers } from '@/lib/research/profiles/identifierPrivacy';
import { getProfileDetail } from '@/lib/research/profiles/store';
import type {
	AlignmentCandidate,
	AlignmentEvidenceItem,
	AlignmentKind,
	AlignmentStatus,
	CautionTier,
} from '@/lib/research/profiles/types';

export type AlignmentBoardExportPeek = {
	id: string;
	name: string;
	slug: string;
	type: string | null;
	identifiers: Array<{ scheme: string; value: string }>;
	aliases: string[];
	locations: string[];
	corpora: string[];
};

export type AlignmentBoardExportEvidence = AlignmentEvidenceItem & {
	corpusLabel: string;
	mergeInsight: { title: string; bullets: string[] };
	document: {
		id: string;
		title: string;
		url: string | null;
		rawText: string;
	} | null;
};

export type AlignmentBoardExportRow = {
	id: string;
	dedupeKey: string;
	kind: AlignmentKind;
	kindLabel: string;
	score: number;
	pct: number;
	cautionTier: CautionTier;
	status: AlignmentStatus;
	rationale: string;
	left: AlignmentBoardExportPeek | null;
	right: AlignmentBoardExportPeek | null;
	evidence: AlignmentBoardExportEvidence[];
	createdAt: string;
	updatedAt: string;
};

export type AlignmentBoardExportResult = {
	ok: true;
	total: number;
	returned: number;
	filters: {
		status?: AlignmentStatus;
		kind?: AlignmentKind;
		cautionTier?: CautionTier;
		sort: AlignmentScoreSort;
		orderMode: AlignmentOrderMode;
		minScore?: number;
		maxScore?: number;
		profileId?: string;
	};
	alignments: AlignmentBoardExportRow[];
};

function formatSourceCorpusLabel(corpus: string | null | undefined): string {
	const c = String(corpus || '').trim();
	if (!c) return 'source';
	if (c.startsWith('knowledge:')) return c.slice('knowledge:'.length) || c;
	return c;
}

function knowledgeDocId(sourceRef: string | null | undefined): string | null {
	const m = String(sourceRef || '').match(/^knowledge:doc:([0-9a-f-]{36})$/i);
	return m ? m[1] : null;
}

export function alignmentKindBoardLabel(kind: string | null | undefined): string {
	const k = String(kind || '');
	if (k === 'possible_match_name_only') {
		return 'Name-only match (NOT merged — needs validation)';
	}
	return k.replace(/_/g, ' ') || 'alignment';
}

export function mergeInsightForBoardExport(
	kind: AlignmentKind | string | null | undefined,
	ev: AlignmentEvidenceItem,
	ctx: { leftName?: string | null; rightName?: string | null; hasRight: boolean },
): { title: string; bullets: string[] } {
	const corpus = formatSourceCorpusLabel(ev.corpus);
	const left = String(ctx.leftName || '').trim() || 'left profile';
	const right = String(ctx.rightName || '').trim() || 'right profile';
	const k = String(kind || '');
	const label = String(ev.label || '').trim() || 'evidence';

	if (k === 'cross_source_mention') {
		return {
			title: 'Merge insight — cross-source presence',
			bullets: [
				`This card is one profile (${left}) seen in corpus “${corpus}”.`,
				'Cross-source mention is not a two-profile merge. Accept means the corpora describe the same entity on this card; Dismiss means a common-name collision across unrelated sources.',
				'Open the profile and check Sources & Identifiers, aliases, CRD/CIK, and employment before Accept.',
				`Chip label: ${label}.`,
			],
		};
	}
	if (k === 'same_entity_alias' || k === 'shared_identifier') {
		return {
			title:
				k === 'shared_identifier'
					? 'Merge insight — shared identifier'
					: 'Merge insight — alias / name overlap',
			bullets: [
				ctx.hasRight ? `Candidate: ${left} ↔ ${right}.` : `Signal on ${left}.`,
				`Corpus “${corpus}”: ${label}.`,
				'Confirm the shared identifier or alias refers to the same person/entity before Accept/Merge.',
			],
		};
	}
	if (k === 'shared_affiliation') {
		return {
			title: 'Merge insight — shared affiliation',
			bullets: [
				ctx.hasRight ? `${left} ↔ ${right} share an affiliation signal.` : `Affiliation signal on ${left}.`,
				`Corpus “${corpus}”: ${label}.`,
				'Check employer/org dates and role before Accept.',
			],
		};
	}
	if (k === 'co_location') {
		return {
			title: 'Merge insight — co-location',
			bullets: [
				ctx.hasRight ? `${left} ↔ ${right} share a location signal.` : `Location signal on ${left}.`,
				`Corpus “${corpus}”: ${label}.`,
				'Co-location alone is weak; prefer a second identifier before Accept.',
			],
		};
	}
	if (k === 'possible_match_name_only') {
		return {
			title: 'Merge insight — name-only match (needs validation)',
			bullets: [
				ctx.hasRight
					? `Name-only candidate: ${left} ↔ ${right}. Not auto-merged.`
					: `Name-only signal on ${left}.`,
				`Corpus “${corpus}”: ${label}.`,
				'Require a second identifier (CRD, employer, DOB, middle name) before Accept/Merge. Prefer Dismiss when names are common.',
			],
		};
	}
	if (k === 'knowledge_store_match' || k === 'county_filing_match') {
		return {
			title: 'Merge insight — document / filing match',
			bullets: [
				`Source corpus “${corpus}”: ${label}.`,
				'Expand for OCR/snippet when available. Confirm the document refers to this profile before Accept.',
			],
		};
	}
	return {
		title: 'Merge insight',
		bullets: [
			`Corpus “${corpus}”: ${label}.`,
			ctx.hasRight
				? `Related profiles: ${left} ↔ ${right}. Use Accept/Dismiss (and Merge when shown) after checking identifiers and dates.`
				: `Profile: ${left}. Use Accept if this source corroborates the card; Dismiss false positives.`,
		],
	};
}

function peekFromProfileId(id: string | null | undefined): AlignmentBoardExportPeek | null {
	const key = String(id || '').trim();
	if (!key) return null;
	const detail = getProfileDetail(key);
	if (!detail?.profile) return null;
	const p = detail.profile;
	const meta = (p.metadata || {}) as Record<string, unknown>;
	const corpora = Array.isArray(meta.corpora) ? meta.corpora.map(String) : [];
	return {
		id: p.id,
		name: p.name || '',
		slug: p.slug || '',
		type: p.profileType || null,
		identifiers: redactPiiIdentifiers(detail.identifiers || [])
			.map((i) => ({ scheme: String(i.scheme || ''), value: String(i.value || '') }))
			.filter((i) => i.scheme && i.value)
			.slice(0, 24),
		aliases: (detail.aliases || [])
			.map((a) => String(a.alias || '').trim())
			.filter(Boolean)
			.slice(0, 16),
		locations: (detail.locations || [])
			.map((l) => String(l.raw || '').trim())
			.filter(Boolean)
			.slice(0, 8),
		corpora: corpora.map(String).filter(Boolean).slice(0, 24),
	};
}

function hydrateEvidence(
	a: AlignmentCandidate,
	docCache: Map<string, AlignmentBoardExportEvidence['document']>,
): AlignmentBoardExportEvidence[] {
	const items = Array.isArray(a.evidence) ? a.evidence : [];
	return items.map((ev) => {
		const docId = knowledgeDocId(ev.sourceRef);
		let document: AlignmentBoardExportEvidence['document'] = null;
		if (docId) {
			if (docCache.has(docId)) {
				document = docCache.get(docId) ?? null;
			} else {
				const doc = getDocument(docId);
				document = doc
					? {
							id: doc.id,
							title: doc.title || docId,
							url: doc.url != null ? String(doc.url) : null,
							rawText: String(doc.rawText || ''),
						}
					: null;
				docCache.set(docId, document);
			}
		}
		return {
			...ev,
			corpusLabel: formatSourceCorpusLabel(ev.corpus),
			mergeInsight: mergeInsightForBoardExport(a.alignmentKind, ev, {
				leftName: a.leftName,
				rightName: a.rightName,
				hasRight: Boolean(a.rightProfileId),
			}),
			document,
		};
	});
}

export type BuildAlignmentBoardExportOpts = {
	profileId?: string;
	alignmentKind?: AlignmentKind;
	status?: AlignmentStatus;
	cautionTier?: CautionTier;
	minScore?: number;
	maxScore?: number;
	sort?: AlignmentScoreSort;
	orderMode?: AlignmentOrderMode;
	/** Hard cap on rows (safety). Default 5000. */
	maxRows?: number;
};

export function buildAlignmentBoardExport(
	opts: BuildAlignmentBoardExportOpts = {},
): AlignmentBoardExportResult {
	const sort: AlignmentScoreSort = opts.sort === 'score_asc' ? 'score_asc' : 'score_desc';
	const orderMode: AlignmentOrderMode =
		opts.orderMode === 'score_only' ? 'score_only' : 'status_then_score';
	const maxRows = Math.max(1, Math.min(10_000, Math.floor(Number(opts.maxRows ?? 5000))));
	const pageSize = 200;

	const first = listAlignments({
		profileId: opts.profileId,
		alignmentKind: opts.alignmentKind,
		status: opts.status,
		cautionTier: opts.cautionTier,
		minScore: opts.minScore,
		maxScore: opts.maxScore,
		sort,
		orderMode,
		limit: pageSize,
		offset: 0,
	});

	const total = Number(first.total || 0);
	const collected: AlignmentCandidate[] = [...first.alignments];
	let offset = first.alignments.length;
	while (offset < total && collected.length < maxRows) {
		const page = listAlignments({
			profileId: opts.profileId,
			alignmentKind: opts.alignmentKind,
			status: opts.status,
			cautionTier: opts.cautionTier,
			minScore: opts.minScore,
			maxScore: opts.maxScore,
			sort,
			orderMode,
			limit: Math.min(pageSize, maxRows - collected.length),
			offset,
		});
		if (!page.alignments.length) break;
		collected.push(...page.alignments);
		offset += page.alignments.length;
	}

	const peekCache = new Map<string, AlignmentBoardExportPeek | null>();
	const docCache = new Map<string, AlignmentBoardExportEvidence['document']>();

	const getPeek = (id: string | null | undefined) => {
		const key = String(id || '').trim();
		if (!key) return null;
		if (peekCache.has(key)) return peekCache.get(key) ?? null;
		const peek = peekFromProfileId(key);
		peekCache.set(key, peek);
		return peek;
	};

	const alignments: AlignmentBoardExportRow[] = collected.map((a) => {
		const score = Number(a.score) || 0;
		return {
			id: a.id,
			dedupeKey: a.dedupeKey,
			kind: a.alignmentKind,
			kindLabel: alignmentKindBoardLabel(a.alignmentKind),
			score,
			pct: Math.round(score * 100),
			cautionTier: a.cautionTier,
			status: a.status,
			rationale: a.rationale,
			left: getPeek(a.leftProfileId),
			right: getPeek(a.rightProfileId),
			evidence: hydrateEvidence(a, docCache),
			createdAt: a.createdAt,
			updatedAt: a.updatedAt,
		};
	});

	return {
		ok: true,
		total,
		returned: alignments.length,
		filters: {
			status: opts.status,
			kind: opts.alignmentKind,
			cautionTier: opts.cautionTier,
			sort,
			orderMode,
			minScore: opts.minScore,
			maxScore: opts.maxScore,
			profileId: opts.profileId,
		},
		alignments,
	};
}
