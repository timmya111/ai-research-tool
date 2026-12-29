/**
 * Lexical / corridor collision fencing — shared helpers for cures, identity gates,
 * employment Timeline skips, and Overview disclaimer chrome.
 *
 * Scenarios this covers (pairwise, never merge hubs):
 * - Short/common-name quarantine (e.g. Ma Jun CN institutional ≠ US deed party)
 * - Homonym / generation / place-class collisions (Forrest Stokes yearbook ≠ Delane)
 * - Firm/place name collisions (Ensign-Bickford Co ≠ dam; Rockwell Group ≠ FINRA BD)
 * - Corridor / market-lane fences (DISTINCT_CORRIDOR)
 * - Soft "no public link" quarantine (NO_PUBLIC_LINK)
 *
 * Prefer pairwise LEXICAL_COLLISION_ONLY on the person/firm cards — do not mint
 * `structure:*-name-collisions` hubs.
 */

export const LEXICAL_COLLISION_ROLE = 'LEXICAL_COLLISION_ONLY' as const;
export const NO_PUBLIC_LINK_ROLE = 'NO_PUBLIC_LINK' as const;
export const DISTINCT_CORRIDOR_ROLE = 'DISTINCT_CORRIDOR' as const;

/** Role / evidence tokens that stay on Connected Profiles — never Employment History. */
export const CONNECTED_PROFILES_ONLY_FENCE_RE =
	/\b(?:LEXICAL_COLLISION(?:_ONLY)?|NO_PUBLIC_LINK|DISTINCT_CORRIDOR|DISTINCT_FROM|PLACE_NOISE|SOFT_PEER_FENCE|DISPUTED_CLAIM)\b/i;

/** Markdown / summary line prefixes that dock into Overview disclaimer chrome. */
export const SUMMARY_COLLISION_DISCLAIMER_PREFIXES = [
	'LEXICAL_COLLISION_ONLY',
	'LEXICAL_COLLISION',
	'PLACE_NOISE',
	'NEGATIVE_RESEARCH',
	'DISTINCT_CORRIDOR',
	'DISTINCT_FROM',
	'NO_PUBLIC_LINK',
	'Disambiguation',
	'Lexical Fences',
	'Lexical Fence',
	'Collision Fences',
	'Collision Fence',
	'Area-code fence',
	'Homonym',
	'Name Collision',
	'Unverified',
	'UNVERIFIED_QUARANTINE',
	'Quarantine',
] as const;

export type LexicalFenceKind =
	| 'LEXICAL_COLLISION_ONLY'
	| 'NO_PUBLIC_LINK'
	| 'DISTINCT_CORRIDOR'
	| 'PLACE_NOISE'
	| 'SOFT_PEER_FENCE';

export type FenceProfileRef = {
	id: string;
	slug?: string | null;
	name?: string | null;
};

export type CommonNameGateOptions = {
	enabled?: boolean;
	maxTokens?: number;
	requireCorroboration?: number;
	crossJurisdictionMerge?: 'blocked' | 'allow_with_ids' | 'allow';
	matchDecision?: 'collision_quarantine' | 'needs_more_evidence' | 'verified_same_person';
	pairedWith?: string | string[];
	notes?: string;
};

export type CollisionFenceMetadataPatch = {
	distinctFrom?: string[];
	reason?: string;
	distinctClusters?: string[];
	requireBeforeMerge?: string[];
	fenceKind?: LexicalFenceKind;
	corpus?: string;
};

export type UpsertProfileLinkFn = (
	args: Record<string, unknown>,
	db?: unknown,
) => unknown;

function uniqStrings(values: Iterable<unknown>): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const v of values) {
		const s = String(v ?? '').trim();
		if (!s || seen.has(s)) continue;
		seen.add(s);
		out.push(s);
	}
	return out;
}

/** True when roleLabel / evidenceNote is a Connected-Profiles-only fence. */
export function isConnectedProfilesOnlyFenceText(text: string | null | undefined): boolean {
	return CONNECTED_PROFILES_ONLY_FENCE_RE.test(String(text || ''));
}

/** Alias used by employment Timeline + store employmentHistory skips. */
export function isLexicalCollisionFenceText(text: string | null | undefined): boolean {
	return isConnectedProfilesOnlyFenceText(text);
}

/** True for merge-gate blobs that must hard-veto MERGE. */
export function looksLikeLexicalOrCorridorCollision(blob: string | null | undefined): boolean {
	return /\b(?:DISTINCT_CORRIDOR|LEXICAL_COLLISION(?:_ONLY)?|NO_PUBLIC_LINK|PLACE_NOISE|SOFT_PEER_FENCE)\b/i.test(
		String(blob || ''),
	);
}

/**
 * Canonical Connected Profiles roleLabel.
 * Example: `LEXICAL_COLLISION_ONLY / distinct_from — CN Ma Jun ≠ US deed party`
 */
export function formatLexicalCollisionRoleLabel(
	note: string,
	opts: { kind?: LexicalFenceKind; distinctFromTag?: boolean } = {},
): string {
	const kind = opts.kind || LEXICAL_COLLISION_ROLE;
	const cleaned = String(note || '')
		.replace(/^\s*(?:LEXICAL_COLLISION(?:_ONLY)?|NO_PUBLIC_LINK|DISTINCT_CORRIDOR)\s*[—\-:/]*\s*/i, '')
		.replace(/^\s*\/?\s*distinct_from\s*[—\-:/]*\s*/i, '')
		.trim();
	const useDistinct =
		opts.distinctFromTag !== false &&
		(kind === LEXICAL_COLLISION_ROLE || kind === 'PLACE_NOISE' || kind === DISTINCT_CORRIDOR_ROLE);
	if (!cleaned) return useDistinct ? `${kind} / distinct_from` : kind;
	return useDistinct ? `${kind} / distinct_from — ${cleaned}` : `${kind} — ${cleaned}`;
}

export function buildLexicalCollisionDedupeHint(
	corpus: string,
	fromSlug: string,
	toSlug: string,
	kind: LexicalFenceKind = LEXICAL_COLLISION_ROLE,
): string {
	return `${corpus}:${fromSlug}↔${toSlug}:${kind}`;
}

/** Merge/extend metadata.collisionFence without dropping prior distinctFrom peers. */
export function mergeCollisionFenceMetadata(
	existing: unknown,
	patch: CollisionFenceMetadataPatch,
): Record<string, unknown> {
	const prev =
		existing && typeof existing === 'object' && !Array.isArray(existing)
			? (existing as Record<string, unknown>)
			: {};
	const prevDistinct = Array.isArray(prev.distinctFrom) ? prev.distinctFrom.map(String) : [];
	const nextDistinct = uniqStrings([
		...prevDistinct,
		...(Array.isArray(patch.distinctFrom) ? patch.distinctFrom : []),
	]);
	const prevClusters = Array.isArray(prev.distinctClusters) ? prev.distinctClusters.map(String) : [];
	const nextClusters = uniqStrings([
		...prevClusters,
		...(Array.isArray(patch.distinctClusters) ? patch.distinctClusters : []),
	]);
	const prevRequire = Array.isArray(prev.requireBeforeMerge)
		? prev.requireBeforeMerge.map(String)
		: [];
	const nextRequire = uniqStrings([
		...prevRequire,
		...(Array.isArray(patch.requireBeforeMerge) ? patch.requireBeforeMerge : []),
	]);
	return {
		...prev,
		...(patch.fenceKind ? { fenceKind: patch.fenceKind } : {}),
		...(patch.corpus ? { corpus: patch.corpus } : {}),
		...(patch.reason ? { reason: patch.reason } : {}),
		...(nextDistinct.length ? { distinctFrom: nextDistinct } : {}),
		...(nextClusters.length ? { distinctClusters: nextClusters } : {}),
		...(nextRequire.length ? { requireBeforeMerge: nextRequire } : {}),
	};
}

/** Default common-name / cross-jurisdiction gate stamp for short names. */
export function buildCommonNameGate(
	opts: CommonNameGateOptions = {},
): Record<string, unknown> {
	const paired = opts.pairedWith
		? Array.isArray(opts.pairedWith)
			? uniqStrings(opts.pairedWith)
			: [String(opts.pairedWith)]
		: undefined;
	return {
		enabled: opts.enabled !== false,
		maxTokens: opts.maxTokens ?? 3,
		requireCorroboration: opts.requireCorroboration ?? 2,
		crossJurisdictionMerge: opts.crossJurisdictionMerge ?? 'blocked',
		matchDecision: opts.matchDecision ?? 'collision_quarantine',
		...(paired?.length === 1
			? { pairedWith: paired[0] }
			: paired?.length
				? { pairedWith: paired }
				: {}),
		...(opts.notes ? { notes: opts.notes } : {}),
	};
}

/**
 * Lock + quarantine metadata for a thin collision stub (deed / yearbook / CAD soft).
 * Safe defaults: summaryLocked, enrich skips, rejectMerges, RequireBeforeEdge.
 */
export function buildCollisionStubLocks(opts: {
	corpus: string;
	pairedWith?: string | string[];
	evidenceStatus?: string;
	entityKind?: string;
	countryCodes?: string[];
	displayDisambiguator?: string;
	reason?: string;
	distinctFrom?: string[];
	requireBeforeMerge?: string[];
	extra?: Record<string, unknown>;
}): Record<string, unknown> {
	const distinctFrom = uniqStrings([
		...(opts.distinctFrom || []),
		...(opts.pairedWith
			? Array.isArray(opts.pairedWith)
				? opts.pairedWith
				: [opts.pairedWith]
			: []),
	]);
	return {
		thinStub: true,
		stagingStub: true,
		evidenceStatus: opts.evidenceStatus || 'collision_fence',
		...(opts.entityKind ? { entityKind: opts.entityKind } : {}),
		highNameCollisionRisk: true,
		RequireBeforeEdge: true,
		rejectMerges: true,
		identityThumbnailSkip: true,
		summaryLocked: true,
		ollamaEnrichSkip: true,
		researchFillAllSkip: true,
		overviewStyle: 'lead_plus_timeline_rail',
		noH1InSummary: true,
		curatedCorpus: opts.corpus,
		...(opts.countryCodes?.length ? { countryCodes: opts.countryCodes } : {}),
		...(opts.displayDisambiguator
			? { displayDisambiguator: opts.displayDisambiguator, displayNameCurated: true }
			: {}),
		commonNameGate: buildCommonNameGate({
			pairedWith: opts.pairedWith,
		}),
		collisionFence: mergeCollisionFenceMetadata(null, {
			distinctFrom,
			reason: opts.reason,
			requireBeforeMerge:
				opts.requireBeforeMerge ||
				['shared_identifier', 'cross_border_filing', 'verified_co_party'],
			fenceKind: LEXICAL_COLLISION_ROLE,
			corpus: opts.corpus,
		}),
		...(opts.extra || {}),
	};
}

export type DisambiguationPeer = {
	name: string;
	slug: string;
	/** Short cluster blurb shown after the link */
	blurb?: string;
};

/**
 * Overview section that ProfilesClient docks as muted disclaimer chrome
 * (heading matched by isUnverifiedDisclaimerSectionTitle).
 */
export function formatDisambiguationSection(opts: {
	peers: DisambiguationPeer[];
	reason?: string;
	commonNameGate?: boolean | CommonNameGateOptions;
	extraLines?: string[];
	heading?: string;
}): string {
	const heading = opts.heading || '## Disambiguation & Lexical Fences';
	const lines: string[] = [heading, ''];
	for (const peer of opts.peers) {
		const pathType = peer.slug.includes(':') ? peer.slug.split(':')[0] : 'person';
		const bare = peer.slug.includes(':') ? peer.slug.slice(peer.slug.indexOf(':') + 1) : peer.slug;
		const link = `[${peer.name}](/profiles/${pathType}/${bare})`;
		const blurb = peer.blurb ? ` (${peer.blurb})` : '';
		const reason =
			opts.reason ||
			'Short/common name — never auto-merge on normalizedName alone; require ≥2 independent corroborating anchors.';
		lines.push(
			`**${LEXICAL_COLLISION_ROLE}**: Distinct from ${link} (\`${peer.slug}\`)${blurb}. ${reason}`,
		);
		lines.push('');
	}
	if (opts.commonNameGate) {
		const g =
			typeof opts.commonNameGate === 'object'
				? buildCommonNameGate(opts.commonNameGate)
				: buildCommonNameGate();
		lines.push(
			`**commonNameGate**: enabled · maxTokens ${g.maxTokens} · requireCorroboration ${g.requireCorroboration} · crossJurisdictionMerge ${g.crossJurisdictionMerge}`,
		);
		lines.push('');
	}
	for (const extra of opts.extraLines || []) {
		lines.push(extra);
		lines.push('');
	}
	return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export type ApplyLexicalCollisionFenceOptions = {
	a: FenceProfileRef;
	b: FenceProfileRef;
	note: string;
	corpus: string;
	db?: unknown;
	kind?: LexicalFenceKind;
	relationType?: 'affiliated_with' | 'business_tie';
	confidence?: number;
	status?: string;
	evidenceNote?: string | null;
	angle?: string;
	distinctFromTag?: boolean;
};

/**
 * Upsert bidirectional fence edges. Inject upsertProfileLink to avoid store cycles.
 * Returns both roleLabels + dedupeHints for logging.
 */
export function applyBidirectionalLexicalCollisionFence(
	upsertProfileLink: UpsertProfileLinkFn,
	opts: ApplyLexicalCollisionFenceOptions,
): { roleLabel: string; directions: Array<{ from: string; to: string; dedupeHint: string }> } {
	const a = opts.a;
	const b = opts.b;
	if (!a?.id || !b?.id) {
		throw new Error('applyBidirectionalLexicalCollisionFence: both profiles need id');
	}
	const kind = opts.kind || LEXICAL_COLLISION_ROLE;
	const roleLabel = formatLexicalCollisionRoleLabel(opts.note, {
		kind,
		distinctFromTag: opts.distinctFromTag,
	});
	const relationType = opts.relationType || 'affiliated_with';
	const confidence = opts.confidence ?? 0.95;
	const status = opts.status || 'verified';
	const evidenceNote = opts.evidenceNote !== undefined ? opts.evidenceNote : opts.note;
	const angle = opts.angle || 'general';
	const aSlug = String(a.slug || a.id);
	const bSlug = String(b.slug || b.id);
	const directions: Array<{ from: string; to: string; dedupeHint: string }> = [];

	for (const [from, to] of [
		[a, b],
		[b, a],
	] as const) {
		const fromSlug = String(from.slug || from.id);
		const toSlug = String(to.slug || to.id);
		const dedupeHint = buildLexicalCollisionDedupeHint(opts.corpus, fromSlug, toSlug, kind);
		upsertProfileLink(
			{
				fromProfileId: from.id,
				toProfileId: to.id,
				relationType,
				roleLabel,
				status,
				confidence,
				angle,
				sourceCorpus: opts.corpus,
				evidenceNote,
				dedupeHint,
			},
			opts.db,
		);
		directions.push({ from: fromSlug, to: toSlug, dedupeHint });
	}

	return { roleLabel, directions };
}

/**
 * Stamp both profiles' metadata with reciprocal collisionFence + optional commonNameGate.
 * Caller still persists via updateProfileFields / metadata_json.
 */
export function stampPairCollisionMetadata(
	aMeta: Record<string, unknown> | null | undefined,
	bMeta: Record<string, unknown> | null | undefined,
	opts: {
		aSlug: string;
		bSlug: string;
		reason: string;
		corpus: string;
		commonNameGate?: boolean | CommonNameGateOptions;
		requireBeforeMerge?: string[];
		distinctClusters?: [string, string] | string[];
		extraA?: Record<string, unknown>;
		extraB?: Record<string, unknown>;
	},
): { a: Record<string, unknown>; b: Record<string, unknown> } {
	const gate =
		opts.commonNameGate === false
			? null
			: buildCommonNameGate(
					typeof opts.commonNameGate === 'object'
						? opts.commonNameGate
						: { pairedWith: undefined },
				);
	const clusters = opts.distinctClusters || [];
	const requireBeforeMerge =
		opts.requireBeforeMerge ||
		['shared_identifier', 'cross_border_filing', 'verified_co_party'];

	const a: Record<string, unknown> = {
		...(aMeta || {}),
		highNameCollisionRisk: true,
		RequireBeforeEdge: true,
		rejectMerges: true,
		collisionFence: mergeCollisionFenceMetadata(aMeta?.collisionFence, {
			distinctFrom: [opts.bSlug],
			reason: opts.reason,
			requireBeforeMerge,
			fenceKind: LEXICAL_COLLISION_ROLE,
			corpus: opts.corpus,
			distinctClusters: clusters.length ? [String(clusters[0])] : undefined,
		}),
		...(gate
			? {
					commonNameGate: {
						...gate,
						pairedWith: opts.bSlug,
					},
				}
			: {}),
		...(opts.extraA || {}),
	};

	const b: Record<string, unknown> = {
		...(bMeta || {}),
		highNameCollisionRisk: true,
		RequireBeforeEdge: true,
		rejectMerges: true,
		collisionFence: mergeCollisionFenceMetadata(bMeta?.collisionFence, {
			distinctFrom: [opts.aSlug],
			reason: opts.reason,
			requireBeforeMerge,
			fenceKind: LEXICAL_COLLISION_ROLE,
			corpus: opts.corpus,
			distinctClusters: clusters.length > 1 ? [String(clusters[1])] : clusters.length ? [String(clusters[0])] : undefined,
		}),
		...(gate
			? {
					commonNameGate: {
						...gate,
						pairedWith: opts.aSlug,
					},
				}
			: {}),
		...(opts.extraB || {}),
	};

	return { a, b };
}
