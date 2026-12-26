/**
 * Types for the 5-phase ID-first → loose-sweep → scored Ollama hydration pipeline.
 */

export type IdFirstBucketId = 'id_exact' | 'gov_registry' | 'deeds_and_public' | 'court_and_news';

export type IdFirstMatchConfidence = 'confirmed' | 'probable' | 'ambiguous';

export type IdFirstFindingCategory =
	| 'identifier'
	| 'location'
	| 'deed'
	| 'court'
	| 'officer'
	| 'ownership'
	| 'news';

export type IdFirstSourceType =
	| 'gov_registry'
	| 'deed'
	| 'court'
	| 'regulatory'
	| 'news'
	| 'other';

export type IdFirstAnchorIds = {
	finraCrd: string | null;
	secBd: string | null;
	secIa: string | null;
	secCik: string | null;
	nmls: string | null;
	ein: string | null;
	lei: string | null;
	fdicCert: string | null;
	rssd: string | null;
	txSos: string | null;
	txTaxpayer: string | null;
	okMl: string | null;
	wikidataQid: string | null;
	/** NRHP reference numbers (source_id nrhp:…). */
	nrhpRefs: string[];
	/** NPS unit / park code (source_id nps-unit:…). */
	npsUnitCode: string | null;
	/** Extra source_id / scheme pairs already on the profile. */
	other: Array<{ scheme: string; value: string }>;
};

/**
 * Always-include identifier block (handoff / Ollama JSON).
 * Unknown keys are explicitly `null` — never omitted.
 */
export type IdFirstIdentifiersMap = {
	entity_slug: string;
	us_finra_crd: string | null;
	us_sec_bd: string | null;
	us_sec_ia: string | null;
	us_sec_cik: string | null;
	us_nmls: string | null;
	us_ein: string | null;
	lei: string | null;
	tx_sos: string | null;
	tx_taxpayer: string | null;
	ok_ml: string | null;
	wikidata_qid: string | null;
	/** National Register ref(s); comma-joined when multiple, else null. */
	us_nrhp: string | null;
	/** NPS unit / park code (e.g. EDIS). */
	nps_unit_code: string | null;
};

export type IdFirstAnchorCard = {
	profileId: string;
	slug: string;
	canonicalName: string;
	entityType: string;
	aliases: string[];
	/** former_name / prior legal names for Buckets B–D alternation */
	formerNames: string[];
	city: string | null;
	state: string | null;
	zip: string | null;
	streetAddresses: string[];
	officerNames: string[];
	ids: IdFirstAnchorIds;
	/** Short generic name → require city/state pairing on name queries */
	nameIsGeneric: boolean;
	homeStates: string[];
};

export type IdFirstSearchQuery = {
	bucket: IdFirstBucketId;
	q: string;
	nameVariant: string;
};

export type IdFirstRawHit = {
	bucket: IdFirstBucketId;
	query: string;
	title: string;
	url: string;
	snippet: string;
	engine?: string | null;
};

export type IdFirstScoredHit = IdFirstRawHit & {
	score: number;
	reasons: string[];
	outOfStateDeedCandidate: boolean;
	rejected?: boolean;
	rejectReason?: string;
	/** Optional denser body from Stage-3 deep fetch (Crawl4AI-style). */
	pageText?: string;
};

export type IdFirstFinding = {
	category: IdFirstFindingCategory;
	match_confidence: IdFirstMatchConfidence;
	/** Always the active entity slug (`firm:…` / `person:…`). */
	entity_slug: string;
	/** Full ID block; unknowns are null. */
	identifiers: IdFirstIdentifiersMap;
	state_or_jurisdiction: string | null;
	date: string | null;
	title: string;
	summary: string;
	source_url: string;
	source_type: IdFirstSourceType;
	/** Instrument / docket / SEC release / filing number, or null when none. */
	source_record_id: string | null;
	evidence_quote: string;
	/** Optional structured payload for write-back */
	payload?: {
		scheme?: string;
		value?: string;
		rawAddress?: string;
		roleLabel?: string;
		peerName?: string;
		peerSlug?: string;
		peerIdentifiers?: Partial<IdFirstIdentifiersMap>;
	};
};

export type IdFirstExtractResult = {
	entity_id: string;
	bucket: IdFirstBucketId;
	findings: IdFirstFinding[];
	model: string | null;
	rawError?: string;
};

export type IdFirstWriteAction =
	| { kind: 'identifier'; scheme: string; value: string; finding: IdFirstFinding }
	| { kind: 'location'; raw: string; finding: IdFirstFinding }
	| {
			kind: 'timeline';
			title: string;
			eventDate: string | null;
			summary: string;
			finding: IdFirstFinding;
	  }
	| { kind: 'alignment_probable'; finding: IdFirstFinding; score: number }
	| { kind: 'quarantine'; finding: IdFirstFinding; reason: string };

export type IdFirstHydrateReport = {
	ok: boolean;
	profileId: string;
	slug: string;
	anchor: IdFirstAnchorCard;
	queries: IdFirstSearchQuery[];
	rawHitCount: number;
	scored: IdFirstScoredHit[];
	passedToOllama: number;
	extracts: IdFirstExtractResult[];
	actions: IdFirstWriteAction[];
	committed: string[];
	quarantined: string[];
	dryRun: boolean;
	durationMs: number;
	error?: string;
};

export type IdFirstHydrateOptions = {
	/** Default true — never write until explicitly disabled. */
	dryRun?: boolean;
	/** Auto-commit confirmed findings when dryRun=false. */
	commitConfirmed?: boolean;
	/** Route probable findings to alignment_candidates. Default true. */
	stageProbable?: boolean;
	model?: string;
	/** Min deterministic score (0–100) to pass to Ollama. Default 25. */
	minScore?: number;
	/** Max hits per bucket after scoring. Default 8. */
	maxHitsPerBucket?: number;
	/** Max SearXNG results per query. Default 8. */
	searxLimit?: number;
	/** Skip buckets by id. */
	skipBuckets?: IdFirstBucketId[];
	/** Only run these buckets. */
	onlyBuckets?: IdFirstBucketId[];
	/**
	 * Stage-1 only: SearX + score + stage seeds — no Ollama extract.
	 * Use with two-speed hydrate (fast discovery → deep extract).
	 */
	seedOnly?: boolean;
	/**
	 * Before Ollama extract, parallel-fetch top scored page bodies (denser than snippets).
	 * Default false in seedOnly; two-speed deep stage sets true.
	 */
	deepFetchPages?: boolean;
	/** Cap parallel deep page fetches (default 6). */
	deepFetchLimit?: number;
};
