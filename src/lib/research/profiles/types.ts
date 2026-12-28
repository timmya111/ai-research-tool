export const ACTOR_PROFILE_TYPES = [
	'person',
	'firm',
	'education',
	'nonprofit',
	'medical_hospital',
	'government',
	/** Geographic / geophysical corridors (electrotelluric, tectonic, basin descriptions). Prefer region names over city lists. */
	'region',
	/** Built works: bridges, dams, buildings, locks, towers, and other constructed infrastructure. */
	'structure',
] as const;

export const NARRATIVE_PROFILE_TYPES = [
	'historic_event',
] as const;

export const PROFILE_TYPES = [
	...ACTOR_PROFILE_TYPES,
	...NARRATIVE_PROFILE_TYPES,
] as const;

export type ActorProfileType = (typeof ACTOR_PROFILE_TYPES)[number];
export type NarrativeProfileType = (typeof NARRATIVE_PROFILE_TYPES)[number];
export type ProfileType = (typeof PROFILE_TYPES)[number];

export type ProfileStatus = 'pinned' | 'active' | 'candidate' | 'archived';

export type AliasKind =
	| 'name'
	| 'acronym'
	| 'former_name'
	/** Shorter / alternate display form kept when merge prefers a longer or ID-tied name. */
	| 'other_name'
	/** Form BD / ADV business / marketing name (DBA). */
	| 'dba'
	/** CAD/tax-roll / recorder "C/O …" header — roll metadata, never a person search alias. */
	| 'source_roll_header'
	/** County recorder spelling / inverted-order variant (not a distinct person). */
	| 'recorder_variant'
	| 'crd'
	| 'cik'
	| 'ticker'
	| 'ein'
	| 'domain'
	| 'handle'
	| 'slug';

/**
 * Typed firm-name class stored on `profile_aliases.name_kind` (temporal / chart axis).
 * Distinct from `alias_kind` (search/blocking bucket).
 */
export type FirmNameKind =
	| 'legal_current'
	| 'legal_former'
	| 'dba_current'
	| 'dba_former'
	| 'predecessor_merged'
	| 'acronym'
	| 'typo_quarantined'
	| 'brand_umbrella'
	| 'brand'
	| 'ticker';

export type IdentifierScheme =
	| 'finra_crd'
	| 'sec_cik'
	/** Parent filer's CIK for non-filing subsidiaries (does NOT trigger same-entity shared_identifier merges). */
	| 'parent_sec_cik'
	/** Listing key is symbol + country + market. NYSE:BA is not LSE:BA. */
	| 'ticker'
	| 'irs_ein'
	/** US individual Social Security Number (person only; sensitive). */
	| 'us_ssn'
	/** US Individual Taxpayer Identification Number (person only). */
	| 'us_itin'
	/**
	 * Person or firm national tax ID outside US EIN/SSN/ITIN.
	 * Prefer `cc:value` (ISO 3166-1 alpha-2), e.g. `es:12345678Z`, `br:CPF…`.
	 */
	| 'national_tin'
	/**
	 * National civil / population ID (person). Prefer `cc:value`,
	 * e.g. `in:aadhaar…`, `mx:CURP…`, `gb:NINO…`, `ca:SIN…`.
	 */
	| 'national_id'
	/** International Standard Name Identifier (persons / creators). */
	| 'isni'
	/** Virtual International Authority File person cluster. */
	| 'viaf'
	/** US National Provider Identifier (healthcare practitioners / orgs). */
	| 'npi'
	| 'tx_sos_file'
	| 'tx_taxpayer'
	| 'ok_sos_file'
	/** Oklahoma Funeral Board establishment license number. */
	| 'ok_funeral_est'
	/** Texas Funeral Service Commission establishment / facility license number. */
	| 'tx_funeral_est'
	/** Google Places API place_id — stable across funeral-home rebrand/merge. */
	| 'google_place_id'
	/** CUSIP security identifier (entity / security matching). */
	| 'cusip'
	| 'ror'
	| 'orcid'
	| 'wikidata'
	| 'usgs_event'
	| 'spc_om'
	| 'dossier_slug'
	| 'okcr_instrument'
	| 'source_id'
	| 'url'
	/** U.S. passport book number (e.g. A04768849). */
	| 'us_passport'
	/** State driver license / ID number (store digits/letters only; note state in summary). */
	| 'driver_license'
	/**
	 * DoD Real Property / RPAD site ID for a physical installation (place).
	 * Prefer on structure|region|government installation cards — not unit-only nodes.
	 */
	| 'dod_site_id'
	/** DoD Activity Address Code (6-char logistics / supply routing). Unit/depot government nodes. */
	| 'dodaac'
	/** Unit Identification Code (6-char). Unit-level government nodes; may reflag independently of the base. */
	| 'uic'
	/** Defense Medical Information System facility ID (hospitals / clinics). */
	| 'dmis_id'
	/** CMS Certification Number (6-char) — Medicare-certified hospitals / IPFs. */
	| 'cms_ccn'
	/** SAMHSA National Directory mental-health / behavioral facility ID. */
	| 'samhsa_id'
	/** HIFLD Prison Boundaries FACILITYID (adult prisons / jails). */
	| 'hifld_id'
	/** State DOC / BOP facility code (e.g. TDCJ unit, OK DOC, BOP 3-letter). */
	| 'state_doc_id'
	/** OJJDP CJRP / JRFC or state juvenile-justice facility ID (TJJD / OJA). */
	| 'ojjdp_id'
	/** State childcare / youth-home licensing ID (boys towns / residential youth homes). */
	| 'state_license_id'
	/** National Register of Historic Places ID (historic asylums / orphanages). */
	| 'nrhp_id'
	/** Federal/state agency code (FR Agency ID, USASpending, DoD/HHS/USDA component). */
	| 'agency_code'
	/** FIPS state/county/place code. */
	| 'fips_code'
	/** ISO 3166-1 / 3166-2 sovereign or subnational code. */
	| 'iso_3166'
	/** SAM.gov Unique Entity Identifier (12-char). */
	| 'sam_uei'
	/** NATO Commercial and Government Entity (CAGE) code. */
	| 'cage_code'

export type LocationRole =
	| 'hq'
	| 'primary'
	| 'residence'
	| 'birthplace'
	| 'branch'
	| 'event_site'
	| 'jurisdiction'
	| 'corridor'
	| 'associated'
	| 'former_hq'
	| 'mailing'
	| 'registered_agent'
	| 'site'
	| 'plant'
	| 'property_record';

export const LOCATION_ROLES: LocationRole[] = [
	'hq',
	'primary',
	'residence',
	'birthplace',
	'branch',
	'event_site',
	'jurisdiction',
	'corridor',
	'associated',
	'former_hq',
	'mailing',
	'registered_agent',
	'site',
	'plant',
	'property_record',
];

export type DatePrecision = 'day' | 'month' | 'year' | 'range' | 'unknown';

/** Explicit employment / board tenure state — never infer solely from blank end_date. */
export type TenureStatus = 'current' | 'historical' | 'pending' | 'unknown';

/** Filing / curation confidence for the tenure dates themselves. */
export type TenureVerification = 'verified' | 'needs_filing_check' | 'observed' | 'disputed';

/** UI / query bucket for person→firm employment edges. */
export type TenureRoleClass =
	| 'chair'
	| 'board'
	| 'c_suite'
	| 'executive'
	| 'staff'
	/** US cabinet / ministerial office (Chart Studio tenure_gantt). */
	| 'government_cabinet';

export type TimelineAngle =
	| 'civilian_health'
	| 'defense_dod'
	| 'regulatory_finra'
	| 'law_enforcement'
	| 'land_records'
	| 'academic_research'
	| 'financial'
	| 'geophysical'
	| 'corporate'
	| 'policy'
	| 'community_qa'
	| 'general';

export type TimelineEntryKind =
	| 'event'
	| 'milestone'
	| 'filing'
	| 'directive'
	| 'publication'
	| 'employment'
	| 'funding'
	| 'speech'
	| 'anomaly'
	| 'observation';

export type ProfileRelationType =
	| 'affiliated_with'
	| 'employed_by'
	| 'registered_at'
	| 'alumni_or_faculty'
	| 'funded_by'
	| 'participated_in'
	| 'authored_or_spoke'
	| 'part_of_subject'
	| 'mentioned_in'
	| 'regulator_of'
	| 'family_or_associate'
	| 'business_tie'
	/** Subsidiary → parent ownership (keep both firm nodes; do not merge). */
	| 'owned_by'
	| 'location_overlap'
	| 'temporal_overlap'
	| 'possible_alignment';

export type LinkStatus = 'verified' | 'observed' | 'hypothesis' | 'rejected';

export type AlignmentKind =
	| 'same_entity_alias'
	| 'shared_identifier'
	| 'cross_source_mention'
	| 'timeline_gap_bridge'
	| 'co_occurrence_time_geo'
	| 'city_colocation'
	| 'block_colocation'
	| 'building_colocation'
	| 'shared_affiliation'
	| 'county_filing_match'
	/** Local knowledge hits that are not OKCountyRecords filings (e.g. Research Drive / WEF lists). */
	| 'knowledge_store_match'
	| 'angle_comparison'
	| 'possible_match_name_only';

export type NameMatchKind = 'exact_name' | 'fuzzy_name' | 'initials_or_partial' | 'none';

export type CorroborationKind =
	| 'shared_identifier'
	| 'address_or_geo'
	| 'employer_or_firm'
	| 'military_base_or_unit'
	| 'education_or_institution'
	| 'description_keyword_match'
	| 'summary_or_topic_context'
	/** 1-hop graph peer (historic_event / distinctive org) found in candidate text */
	| 'graph_neighbor';

export type CorroborationHit = {
	kind: CorroborationKind;
	value: string;
	detail: string;
};

export type IdentityDecision = 'validated_merge' | 'name_only_note' | 'reject';

export type IdentityEvaluation = {
	decision: IdentityDecision;
	nameMatch: NameMatchKind;
	nameSimilarity: number;
	matchedQueryName: string | null;
	matchedCandidateName: string | null;
	corroborations: CorroborationHit[];
	dateConflict: boolean;
	dateConflictReason: string | null;
	score: number;
	rationale: string;
	missingValidationHint: string | null;
};

export type EnrichProcessStepStatus = 'ok' | 'held' | 'skip' | 'miss' | 'error' | 'queued' | 'run';

export type EnrichProcessStep = {
	step: number;
	source: string;
	label: string;
	status: EnrichProcessStepStatus;
	detail?: string;
	ms?: number;
};

export type EnrichSourceOutcome = {
	source:
		| 'wikipedia_local'
		| 'brokercheck'
		| 'knowledge_sqlite'
		| 'free_org_enrich'
		| 'holdco_activity_rollup'
		| 'date_resolver'
		| 'legal_docs_ocr'
		| 'internet_crawl'
		| 'entity_discovery'
		| 'bryan_ucc'
		| 'web_search';
	status: 'merged' | 'name_only_note' | 'skipped' | 'not_found' | 'error';
	candidateTitle?: string;
	candidateUrl?: string | null;
	evaluation?: IdentityEvaluation;
	fieldsUpdated: string[];
	countsAdded: {
		aliases: number;
		identifiers: number;
		locations: number;
		employments: number;
		links: number;
		timelineEntries: number;
		notes: number;
	};
	note?: string;
};

export type EnrichProfileReport = {
	profileId: string;
	profileSlug: string;
	profileName: string;
	profileType: ProfileType;
	validatedSources: number;
	heldNameOnlyNotes: number;
	fieldsUpdated: string[];
	totalsAdded: {
		aliases: number;
		identifiers: number;
		locations: number;
		employments: number;
		links: number;
		timelineEntries: number;
		notes: number;
	};
	outcomes: EnrichSourceOutcome[];
	/** Ordered terminal-style process log derived from outcomes (and web_search seed detail). */
	steps?: EnrichProcessStep[];
	durationMs: number;
};

export type CautionTier = 'observation' | 'closer_look' | 'stronger_indicator';

export type AlignmentStatus = 'proposed' | 'confirmed' | 'dismissed';

export type Profile = {
	id: string;
	slug: string;
	profileType: ProfileType;
	name: string;
	normalizedName: string;
	status: ProfileStatus;
	summary: string;
	startDate: string | null;
	endDate: string | null;
	metadata: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
	/** Optional computed counts when returned from list/search endpoints */
	aliasCount?: number;
	linkCount?: number;
	timelineCount?: number;
	alignmentCount?: number;
	corpora?: string[];
	/** Main category labels of connected organizations/events (used as tags, esp. on person profiles) */
	categoryTags?: ProfileType[];
	/** Primary location label for quick display */
	primaryLocation?: string | null;
	/** Clearly associated ISO/flag-icons lowercase country codes (multiple if multinational) */
	countryCodes?: string[];
	/** Distinct alternate / full name variations (excluding the primary canonical name) */
	alternateNames?: string[];
	/** FINRA CRD# when present (person or firm); for left-list display */
	finraCrd?: string | null;
	/**
	 * Firm is linked to an external live listing URL (e.g. MineralAnswers producer page,
	 * BrokerCheck). Used for green “Firm” treatment when start/end dates are missing.
	 */
	hasLiveSourceUrl?: boolean;
	/**
	 * Firm has finraBcScope or finraIaScope === ACTIVE from the visualizer/API.
	 * Also used for green “Firm” treatment when start/end dates are missing.
	 */
	hasActiveFinraScope?: boolean;
	/**
	 * Firm has a stock ticker identifier / metadata.ticker — treated as currently listed.
	 */
	hasActiveTicker?: boolean;
	/**
	 * Firm has recent contract/timeline activity (metadata.recentActivityAt or Overview
	 * ## Timeline within FIRM_RECENT_ACTIVITY_YEARS). Used for small contractors without wiki dates.
	 */
	hasRecentActivity?: boolean;
};

export type PersonEmploymentEntry = {
	id: string;
	orgProfileId: string | null;
	orgSlug: string | null;
	orgName: string;
	orgCategory: ProfileType;
	orgCountryCodes?: string[];
	firmCrd?: string | null;
	secNumber?: string | null;
	iaOnly?: boolean;
	firmFinraScope?: string | null;
	role: string | null;
	relationType: ProfileRelationType;
	startDate: string | null;
	endDate: string | null;
	isCurrent: boolean | null;
	location: string | null;
	sourceCorpus: string;
	evidenceNote: string;
};

export type ProfileAlias = {
	id: string;
	profileId: string;
	alias: string;
	normalizedAlias: string;
	aliasKind: AliasKind;
	confidence: number;
	sourceCorpus: string | null;
	/** Typed firm-name class (legal_current / legal_former / dba_* / typo_quarantined / …). */
	nameKind?: FirmNameKind | string | null;
	validFrom?: string | null;
	validTo?: string | null;
};

export type ProfileIdentifier = {
	id: string;
	profileId: string;
	scheme: IdentifierScheme;
	value: string;
	normalizedValue: string;
	sourceCorpus: string | null;
};

export type ProfileLocation = {
	id: string;
	profileId: string;
	raw: string;
	city: string | null;
	county: string | null;
	state: string | null;
	country: string | null;
	geoKey: string;
	lat: number | null;
	lon: number | null;
	role: LocationRole;
	sourceCorpus: string | null;
	/** User- or evidence-confirmed; required before a residence is trusted in the header. */
	confirmed: boolean;
};

export type SourceRecord = {
	id: string;
	corpus: string;
	sourceRef: string;
	sourceUrl: string | null;
	title: string;
	publishedDate: string | null;
	excerpt: string;
	metadata: Record<string, unknown>;
	createdAt: string;
};

export type TimelineEntry = {
	id: string;
	dedupeKey: string;
	profileId: string;
	eventDate: string | null;
	datePrecision: DatePrecision;
	endDate: string | null;
	title: string;
	summary: string;
	angle: TimelineAngle;
	entryKind: TimelineEntryKind;
	geoKey: string | null;
	geoLabel: string | null;
	confidence: number;
	sourceCorpus: string;
	sourceRecordId: string | null;
	sourceUrl?: string | null;
	sourceRef?: string | null;
	/** If merged from a linked child/related profile, identify which profile owns it */
	originProfileId?: string;
	originProfileName?: string;
	originProfileType?: ProfileType;
	originProfileSlug?: string;
	/**
	 * Resolved in-app profile for title navigation (another historic_event matched by
	 * origin ownership, exact title, or source URL). Omit when it is the viewing card.
	 */
	linkedProfileId?: string;
	linkedProfileSlug?: string;
	linkedProfileName?: string;
	metadata: Record<string, unknown>;
	createdAt: string;
};

export type ProfileLink = {
	id: string;
	dedupeKey: string;
	fromProfileId: string;
	toProfileId: string;
	relationType: ProfileRelationType;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
	status: LinkStatus;
	/** Explicit current/historical — null means derive from endDate in helpers. */
	tenureStatus?: TenureStatus | null;
	startPrecision?: DatePrecision | null;
	endPrecision?: DatePrecision | null;
	/** Last filing / as-of date confirming active service (ISO). */
	asOfDate?: string | null;
	tenureVerification?: TenureVerification | null;
	roleClass?: TenureRoleClass | null;
	confidence: number;
	angle: TimelineAngle;
	sourceCorpus: string;
	sourceRecordId: string | null;
	evidenceNote: string;
	createdAt: string;
	updatedAt: string;
	/** Joined peer info for convenient display */
	fromName?: string;
	fromSlug?: string;
	fromType?: ProfileType;
	toName?: string;
	toSlug?: string;
	toType?: ProfileType;
	/** Resolved country flags for the connected peer profile */
	peerCountryCodes?: string[];
	/** Peer profile dates, summary & primary location (used for chronological Historic Event cards) */
	peerStartDate?: string | null;
	peerEndDate?: string | null;
	peerSummary?: string | null;
	peerPrimaryLocation?: string | null;
	/** Peer person gender when known (`female` / `male`) — Family / Relatives kinship labels */
	peerGender?: 'female' | 'male' | null;
	/** Peer FINRA / SEC registry fields (for CRD-prioritized Connected Profiles grouping) */
	peerFinraCrd?: string | null;
	/** Clean name / former_name / other_name aliases for inline peer linking */
	peerAliases?: string[];
	peerFinraBcScope?: string | null;
	peerFinraIaScope?: string | null;
	peerSecCik?: string | null;
	/** Merged source corpora when multiple duplicate links to the same peer were collapsed */
	sources?: string[];
};

export type AlignmentEvidenceItem = {
	corpus: string;
	label: string;
	date?: string | null;
	url?: string | null;
	sourceRef?: string | null;
	snippet?: string | null;
	geoKey?: string | null;
};

export type AlignmentCandidate = {
	id: string;
	dedupeKey: string;
	alignmentKind: AlignmentKind;
	leftProfileId: string;
	rightProfileId: string | null;
	score: number;
	cautionTier: CautionTier;
	status: AlignmentStatus;
	rationale: string;
	evidence: AlignmentEvidenceItem[];
	createdAt: string;
	updatedAt: string;
	/** Joined profile metadata */
	leftName?: string;
	leftSlug?: string;
	leftType?: ProfileType;
	rightName?: string | null;
	rightSlug?: string | null;
	rightType?: ProfileType | null;
};

export type GapFillLead = {
	source: 'profiles' | 'knowledge_sqlite';
	corpus: string;
	date: string | null;
	title: string;
	angle: string;
	snippet: string;
	reason: string;
	profileId?: string | null;
	profileSlug?: string | null;
	profileName?: string | null;
	sourceRef?: string | null;
	url?: string | null;
	geoLabel?: string | null;
};

export type TimelineGap = {
	fromDate: string;
	toDate: string;
	gapDays: number;
	beforeEntryTitle: string;
	afterEntryTitle: string;
	beforeCorpus: string;
	afterCorpus: string;
	fillLeads: GapFillLead[];
};

export type ProfileTimelineResult = {
	profile: Profile;
	entries: TimelineEntry[];
	totalEntries: number;
	dateRange: { min: string | null; max: string | null };
	angleBreakdown: Array<{ angle: string; count: number; corpora: string[] }>;
	corpusBreakdown: Array<{ corpus: string; count: number; angles: string[] }>;
	gaps: TimelineGap[];
	overlappingWindows: Array<{
		month: string;
		angles: string[];
		corpora: string[];
		count: number;
	}>;
};

/** One node in the firm Ownership / Group ASCII tree (holding parent or subsidiary). */
export type FirmOwnershipGroupNode = {
	id: string;
	name: string;
	role: string | null;
	startDate: string | null;
	endDate: string | null;
	/** FINRA CRD from profile_identifiers (or CRD #N parsed from name for structure hubs). */
	crd?: string | null;
	/**
	 * Display-only hub (e.g. Multi-Trust Schedule A Shareholders) — not a jumpable profile id.
	 */
	virtual?: boolean;
	/**
	 * Optional year/span label overriding startDate/endDate formatting
	 * (e.g. `FINRA 1983– · Inc. 1976-07-13` when membership ≠ corporate formation).
	 */
	yearLabel?: string | null;
	/** Nested owned_by children (depth-capped when building the group tree). */
	children?: FirmOwnershipGroupNode[];
};

/**
 * Expanded ownership group for firm detail.
 * When the current firm is a subsidiary, `root` is the holding parent and
 * `subsidiaries` includes every sibling under that parent (including current).
 * When the current firm is the parent, `root` is self and `subsidiaries` are its children.
 */
export type FirmOwnershipGroup = {
	currentProfileId: string;
	root: FirmOwnershipGroupNode;
	subsidiaries: FirmOwnershipGroupNode[];
	/**
	 * When true, `root` is a display label only and must not be treated as a jumpable profile id.
	 * Prefer node-level `root.virtual` for new multi-trust equity hubs; this flag remains for older callers.
	 */
	rootIsVirtual?: boolean;
};

/** Endpoint (person or firm) on a derived sole-firm bridge. */
export type IncludedTrustDownstreamOwnership = {
	firmId: string;
	firmSlug: string;
	firmName: string;
	firmCrd: string | null;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
};

/**
 * Fiduciary include on a person profile: TRUSTEE_OF → firm/trust entity.
 * Expanded at read time; never merges trust Names into the person.
 */
export type IncludedTrust = {
	trustId: string;
	trustSlug: string;
	trustName: string;
	entityKind: string | null;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
	evidenceNote: string | null;
	downstreamOwnership: IncludedTrustDownstreamOwnership[];
};

export type SoleFirmBridgeEndpoint = {
	id: string;
	slug: string;
	name: string;
	crd: string | null;
};

/**
 * Derived articulation node: the only shared open registered_at / employed_by
 * person linking two firms in the current dataset. Never persisted as owned_by.
 */
export type SoleFirmBridge = {
	bridgePairKey: string;
	bridgeNodeCount: 1;
	person: SoleFirmBridgeEndpoint;
	firmA: SoleFirmBridgeEndpoint;
	firmB: SoleFirmBridgeEndpoint;
	viaRelationTypes: Array<'registered_at' | 'employed_by'>;
	/** Earliest non-empty start_date on open registered_at/employed_by links in this pair. */
	validFrom?: string | null;
	/** End date when all pair links are closed; null while any open (no end_date) link remains. */
	validTo?: string | null;
};

export type SoleBridgeOpts = {
	/** Exclude firm pairs where either firm has more open person links than this (default 80). */
	maxFirmDegree?: number;
	/** Require both firms to have a finra_crd identifier (default true). */
	requireFirmCrd?: boolean;
	/** Cap bridges returned per profile (default 25). */
	limit?: number;
};

/** Regulatory / registration service role kinds for firm Ownership overlay. */
export type SharedRegulatoryRoleKind = 'FINOP' | 'PFO' | 'POO' | 'CCO' | 'GP' | 'RR' | 'OTHER';

/**
 * Derived non-equity Shared Regulatory Officer under a broker-dealer.
 * Injected into Ownership / Group as a service overlay — never as owned_by.
 */
export type SharedRegulatoryOfficer = {
	person: SoleFirmBridgeEndpoint;
	roleLabel: string | null;
	roleKinds: SharedRegulatoryRoleKind[];
	/** Compact display role, e.g. FINOP / PFO / POO */
	roleSummary: string;
	/** Open firm count where this person holds regulatory-style roles (shared hub size). */
	sharedFirmDegree: number;
	isEquityOwner: false;
	ownershipPct: null;
};

export type SharedRegulatoryOfficerOpts = {
	/** Minimum open regulatory-role firm degree to treat as a Shared Hub (default 8). */
	minSharedFirmDegree?: number;
	/** Cap officers returned per firm (default 12). */
	limit?: number;
};

/** Concurrent interlock vs sequential founder/sponsor lineage for ownership bridges. */
export type OwnershipBridgeKind = 'concurrent_interlock' | 'sequential_lineage';

/**
 * GOVERNANCE_AND_LINEAGE overlay leaf under Ownership / Group.
 * Never merged into owned_by; keeps the corporate spine a pure ownership tree.
 */
export type OwnershipBridgePerson = {
	person: SoleFirmBridgeEndpoint;
	/** Firm node in the ownership tree that hosts this leaf. */
	anchorFirmId: string;
	/** Compact role at the anchor firm (FOUNDER, CEO, …). */
	roleAtAnchor: string;
	roleLabelAtAnchor: string | null;
	/** Tenure of the person's role at the anchor firm (ISO dates). */
	startDateAtAnchor: string | null;
	endDateAtAnchor: string | null;
	/** Cross-tree firm this person uniquely bridges to. */
	targetFirm: SoleFirmBridgeEndpoint;
	roleAtTarget: string;
	roleLabelAtTarget: string | null;
	/** Tenure of the person's role at the bridged target firm (ISO dates). */
	startDateAtTarget: string | null;
	endDateAtTarget: string | null;
	bridgeKind: OwnershipBridgeKind;
	/**
	 * Target is an inactive / terminated / consolidated predecessor (FINRA INACTIVE, etc.).
	 * UI shows "(legacy lineage)" instead of "(interlock)".
	 */
	targetIsLegacy: boolean;
	/** High-signal firm degree for this person (must be in [2, 8]). */
	firmDegree: number;
	edgeTier: 'GOVERNANCE_AND_LINEAGE';
};

export type OwnershipBridgePersonOpts = {
	minFirmDegree?: number;
	maxFirmDegree?: number;
	/** Cap bridge leaves returned for a firm detail view (default 12). */
	limit?: number;
	/** Skip firm pairs within this many open owned_by hops (default 2). */
	ownershipNearHops?: number;
	/**
	 * When set (subsidiary card), only emit PERSON BRIDGE leaves whose anchorFirmId is in
	 * this focus subtree (focus firm + descendants). Ultimate-parent governance roles for the
	 * same legacy target are suppressed as duplicate cross-tree bridges.
	 */
	focusSubtreeIds?: Set<string> | string[];
	/** Ownership-tree depth map (root = 0) used to prefer OpCo anchors over HoldCo/parent. */
	ownershipDepthByFirmId?: Map<string, number> | Record<string, number>;
	/** Ultimate ownership root id — bridges prefer non-root anchors for the same person+target. */
	ownershipRootId?: string;
};

/**
 * BrokerCheck firm Form BD Direct Owners & Executive Officers row.
 * Attached on firm ProfileDetail when a local firm BC cache hit exists.
 */
export type BrokercheckDirectOwner = {
	legalName: string;
	position: string | null;
	/** Individual CRD when the owner is a person; empty/null for entity owners. */
	crdNumber: string | null;
	bcScope: string | null;
};

export type ProfileDetail = {
	profile: Profile;
	aliases: ProfileAlias[];
	identifiers: ProfileIdentifier[];
	locations: ProfileLocation[];
	links: ProfileLink[];
	alignments: AlignmentCandidate[];
	recentTimeline: TimelineEntry[];
	/** Structured employment / affiliation history (populated for person profiles) */
	employmentHistory: PersonEmploymentEntry[];
	/** Main category labels derived from linked orgs/events + manual tags */
	categoryTags: ProfileType[];
	/**
	 * Ownership / Group tree (parent + subsidiaries). Always present as a solo-root shell when
	 * there are no owned_by links; the Overview UI hides the card for solo shells.
	 */
	ownershipGroup: FirmOwnershipGroup;
	/**
	 * Derived sole firm bridges (person corridors). Empty for non-person/non-firm.
	 * Sibling to Ownership / Group — never merged into owned_by subsidiaries.
	 */
	soleFirmBridges: SoleFirmBridge[];
	/**
	 * Firm-only: shared FINOP/CCO/etc. hubs for Ownership / Group service overlay.
	 * Empty when none qualify or profile is not a firm.
	 */
	sharedRegulatoryOfficers: SharedRegulatoryOfficer[];
	/**
	 * Firm-only: GOVERNANCE_AND_LINEAGE bridge people (articulation points) for Ownership / Group.
	 * Anchored under ownership-tree firms; never owned_by. Empty when none qualify.
	 */
	ownershipBridgePeople: OwnershipBridgePerson[];
	/**
	 * Firm-only: BrokerCheck Direct Owners & Executive Officers (from local firm BC cache).
	 * Empty when the firm has no CRD or no cached firm report.
	 */
	brokercheckDirectOwners: BrokercheckDirectOwner[];
	/**
	 * Person-only: trusts administered via TRUSTEE_OF (fiduciary includes).
	 * Distinct firm nodes — do not merge into Names or Ownership / Group.
	 */
	includedTrusts: IncludedTrust[];
	/** Latest market cap / AUM / net worth / key assets for the top banner. */
	valuations: EntityValuation[];
	counts: {
		aliases: number;
		identifiers: number;
		locations: number;
		links: number;
		timelineEntries: number;
		alignments: number;
		employmentHistory: number;
		soleFirmBridges: number;
		sharedRegulatoryOfficers: number;
		ownershipBridgePeople: number;
		brokercheckDirectOwners: number;
		includedTrusts: number;
		valuations: number;
	};
};

export type ProfileStats = {
	totalProfiles: number;
	byType: Record<ProfileType, number>;
	totalAliases: number;
	totalIdentifiers: number;
	totalLocations: number;
	totalSourceRecords: number;
	totalTimelineEntries: number;
	totalLinks: number;
	totalAlignments: number;
	alignmentsByStatus: Record<AlignmentStatus, number>;
	alignmentsByKind: Record<string, number>;
	corpora: Array<{ corpus: string; records: number }>;
	path: string;
};

export const PROFILES_SCHEMA_VERSION = '9';

/** Valuation / AUM / net-worth metric kinds (never sum across kinds on the banner). */
export type ValuationMetricType =
	| 'market_cap'
	| 'enterprise_value'
	| 'private_valuation'
	| 'aum_raum'
	| 'fund_size'
	| 'net_worth_est';

export type ValuationConfidenceTier =
	| 'verified_filing'
	| 'verified_transaction'
	| 'estimate_secondary'
	| 'unknown';

export type ValuationKeyAsset = {
	label: string;
	kind?: string | null;
	note?: string | null;
	amountDisplay?: string | null;
};

/** Latest valuation rows for the profile header banner. */
export type EntityValuation = {
	id: string;
	profileId: string;
	entitySlug: string;
	metricType: ValuationMetricType;
	amountUsd: number | null;
	amountDisplay: string;
	asOfDate: string;
	confidenceTier: ValuationConfidenceTier;
	sourceRecordId: string | null;
	keyAssets: ValuationKeyAsset[];
	sourceCorpus: string | null;
	updatedAt: string;
};

/** Medium-confidence timeline append proposals (ingest / enrich). */
export type TimelineMilestoneCandidateStatus = 'proposed' | 'accepted' | 'dismissed';

export type TimelineMatchConfidence = 'high' | 'medium' | 'low';
