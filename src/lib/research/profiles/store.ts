import fs from 'node:fs';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
	canonicalizeTickerIdentifier,
	resolveTickerListing,
	tickerIdentifierIsFullyQualified,
	tickerIdentifierIsQualified,
	tickerListingKey,
} from '@/lib/research/profiles/tickerListing';
import {
	encodeChineseUsccSourceId,
	isCnUsccSourceId,
	stripUsccPrefix,
} from '@/lib/research/profiles/chineseUscc';
import {
	countryToIsoAbbrev,
	detectProfileCountryCodes,
	getCountryFilterHints,
} from '@/lib/research/profiles/countries';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfilesDeedsDb, isDeedTimelineWrite } from '@/lib/research/profiles/deedsDb';
import { getProfilesDeedsDbPath } from '@/lib/research/profiles/paths';
import { scheduleProfileShadowSync } from '@/lib/research/profiles/dualWrite';
import { ensureProfileAliasTemporalColumns } from '@/lib/research/profiles/schema';
import {
	emitProfileEvent,
	versionHashFromProfile,
} from '@/lib/research/profiles/profileEvents';
import {
	defaultConfidenceForRelation,
	relationPriority,
} from '@/lib/research/profiles/edgeWeights';
import { linkFirmOwnershipForProfile } from '@/lib/research/profiles/firmOwnershipLink';
import { resolveIdentifierSchemeForProfileType } from '@/lib/research/profiles/identifierSchemePolicy';
import {
	isLinkedInProfileUrl,
	wouldViolateSingleLinkedIn,
} from '@/lib/research/profiles/linkedInProfileGuard';
import { personSkipsCurrentIdentitySources } from '@/lib/research/profiles/dateResolver';
import { preferLandRecordsSummary } from '@/lib/research/profiles/deedDenseSummary';
import {
	restoreInternalProfileMarkdownLinks,
	scrubInventedExternalLinks,
	stripOverviewSourcesSections,
} from '@/lib/research/profiles/claimSanitize';
import { isLandDeedBusinessTie } from '@/lib/research/profiles/landDeedLinkGuards';
import { isLexicalCollisionFenceText } from '@/lib/research/profiles/lexicalCollisionFence';
import { loadBrokercheckDirectOwnersForFirm } from '@/lib/research/profiles/brokercheckDirectOwners';
import { listEntityValuationsForProfile } from '@/lib/research/profiles/entityValuations';
import {
	collectOwnershipGroupFirmIds,
	listOwnershipBridgePeopleForFirm,
	collectFocusSubtreeFirmIds,
	buildOwnershipDepthMap,
} from '@/lib/research/profiles/ownershipBridgePeople';
import { attachGovernanceBoardBranch } from '@/lib/research/profiles/ownershipGovernanceBranch';
import { listSharedRegulatoryOfficersForFirm } from '@/lib/research/profiles/sharedRegulatoryOfficers';
import { listSoleBridgesForProfile } from '@/lib/research/profiles/soleFirmBridges';
import {
	detectFirmActiveFinraOrHoldingScope,
	detectFirmActiveHoldingStatus,
	detectFirmActiveTicker,
	detectFirmLiveSourceUrl,
	detectFirmRecentActivity,
	pickPreferredWebsiteUrl,
	sortIdentifiersByUrlPreference,
} from '@/lib/research/profiles/liveListing';

/** News RSS historic events cite articles — do not promote article URLs to Website ↗. */
function isNewsRssHistoricProfile(
	profileType: string | null | undefined,
	metadata: Record<string, unknown> | null | undefined,
): boolean {
	if (String(profileType || '') !== 'historic_event') return false;
	if (!metadata || typeof metadata !== 'object') return false;
	if (typeof metadata.newsFeedId === 'string' && metadata.newsFeedId.trim()) return true;
	const corpora = Array.isArray(metadata.corpora) ? metadata.corpora : [];
	return corpora.some((c) => /news[_-]?rss/i.test(String(c || '')));
}
import {
	buildProximityFtsQuery,
	buildSafeFtsQuery,
	buildStrictFtsQuery,
	extractFinraCrdFromSearchQuery,
	deduplicateLocations,
	formatCompactCityStateLocation,
	formatPersonNameFirstLast,
	stripCareOfFromPersonName,
	isAcademicDegreeOnlyToken,
	shouldRefuseEducationInstitutionMint,
	shouldRefuseFirmForInstitutionalFacility,
	shouldRefuseGovernmentForContractor,
	shouldRefuseGovernmentForPhysicalAsset,
	shouldRefuseNonprofitForChurch,
	shouldRefuseStructureForInstitutionalFacility,
	classifyAgencyJurisdictionLevel,
	classifyAgencyType,
	classifyFacilityOwnershipClass,
	classifyFacilityType,
	normalizeIrsEin,
	isJunkLocationRaw,
	isSelfCanonicalAlias,
	isTooGenericLocation,
	differsOnlyByLegalEntitySuffix,
	looksLikeBrandSubsidiaryAlias,
	makeProfileSlug,
	nearAddressCollapseKey,
	nearAddressBuildingKey,
	addressesShareBuilding,
	preferLongerAddressRaw,
	normalizeCorporateLegalName,
	normalizeIsoDate,
	isIsoDateAfterLocalToday,
	sanitizeActiveOrgEndDate,
	normalizeLocationRecord,
	normalizeText,
	pickBestFullAddress,
	pickBestLocation,
	sha256Key,
	splitTrailingShortAliasParenthetical,
	stripLegalSuffixes,
} from '@/lib/research/profiles/normalize';
import {
	buildAddressNormKey,
	classifyAddressRole,
	storageGeoKeyForAddress,
} from '@/lib/research/profiles/addressAuthority';
import { getProfilesDir } from '@/lib/research/profiles/paths';
import { isPeopleFinderUrl } from '@/lib/research/profiles/parcelDeedHydrate';
import {
	inferGenderFromPersonName,
	normalizePersonGender,
	withInferredPersonGender,
} from '@/lib/research/profiles/personGender';
import { getActiveProfileAudit } from '@/lib/research/profiles/auditContext';
import {
	canonicalizeUrl,
	datePrecisionFromStartDate,
	mergeMetadataWithProvenance,
	mergeTimelineMetadata,
	normalizeUrlForDedupe as normalizeUrlForDedupeCanon,
} from '@/lib/research/profiles/provenance';
import { coerceTenureFields } from '@/lib/research/profiles/tenure';
import {
	PROFILE_TYPES,
	type AliasKind,
	type AlignmentCandidate,
	type AlignmentEvidenceItem,
	type AlignmentKind,
	type AlignmentStatus,
	type CautionTier,
	type DatePrecision,
	type IdentifierScheme,
	type LinkStatus,
	type LocationRole,
	type PersonEmploymentEntry,
	type Profile,
	type ProfileAlias,
	type FirmOwnershipGroup,
	type FirmOwnershipGroupNode,
	type BrokercheckDirectOwner,
	type OwnershipBridgePerson,
	type ProfileDetail,
	type SharedRegulatoryOfficer,
	type SoleFirmBridge,
	type ProfileIdentifier,
	type ProfileLink,
	type ProfileLocation,
	type ProfileRelationType,
	type ProfileStats,
	type ProfileStatus,
	type ProfileType,
	type TimelineAngle,
	type TimelineEntry,
	type TimelineEntryKind,
} from '@/lib/research/profiles/types';

function safeJsonParse<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== 'string' || !raw.trim()) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}


function corpusSourceTags(corpus: string | null | undefined): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of String(corpus || '').split(/\s*,\s*/)) {
		const tag = part.trim();
		if (!tag || seen.has(tag)) continue;
		seen.add(tag);
		out.push(tag);
	}
	return out;
}

function rowToProfile(r: Record<string, unknown>): Profile {
	return {
		id: String(r.id),
		slug: String(r.slug),
		profileType: String(r.profile_type) as ProfileType,
		name: String(r.name),
		normalizedName: String(r.normalized_name),
		status: String(r.status || 'active') as ProfileStatus,
		summary: String(r.summary || ''),
		startDate: r.start_date != null ? String(r.start_date) : null,
		endDate: r.end_date != null ? String(r.end_date) : null,
		metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
		createdAt: String(r.created_at),
		updatedAt: String(r.updated_at),
	};
}

function rowToTimeline(r: Record<string, unknown>): TimelineEntry {
	return {
		id: String(r.id),
		dedupeKey: String(r.dedupe_key),
		profileId: String(r.profile_id),
		eventDate: r.event_date != null ? String(r.event_date) : null,
		datePrecision: String(r.date_precision || 'day') as DatePrecision,
		endDate: r.end_date != null ? String(r.end_date) : null,
		title: String(r.title),
		summary: String(r.summary || ''),
		angle: String(r.angle || 'general') as TimelineAngle,
		entryKind: String(r.entry_kind || 'event') as TimelineEntryKind,
		geoKey: r.geo_key != null ? String(r.geo_key) : null,
		geoLabel: r.geo_label != null ? String(r.geo_label) : null,
		confidence: Number(r.confidence ?? 1),
		sourceCorpus: String(r.source_corpus),
		sourceRecordId: r.source_record_id != null ? String(r.source_record_id) : null,
		sourceUrl: r.source_url != null ? String(r.source_url) : null,
		sourceRef: r.source_ref != null ? String(r.source_ref) : null,
		originProfileId: r.origin_profile_id != null ? String(r.origin_profile_id) : undefined,
		originProfileName: r.origin_profile_name != null ? String(r.origin_profile_name) : undefined,
		originProfileType:
			r.origin_profile_type != null ? (String(r.origin_profile_type) as ProfileType) : undefined,
		originProfileSlug: r.origin_profile_slug != null ? String(r.origin_profile_slug) : undefined,
		linkedProfileId: r.linked_profile_id != null ? String(r.linked_profile_id) : undefined,
		linkedProfileSlug: r.linked_profile_slug != null ? String(r.linked_profile_slug) : undefined,
		linkedProfileName: r.linked_profile_name != null ? String(r.linked_profile_name) : undefined,
		metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
		createdAt: String(r.created_at),
	};
}

function rowToLink(r: Record<string, unknown>): ProfileLink {
	return {
		id: String(r.id),
		dedupeKey: String(r.dedupe_key),
		fromProfileId: String(r.from_profile_id),
		toProfileId: String(r.to_profile_id),
		relationType: String(r.relation_type) as ProfileRelationType,
		roleLabel: r.role_label != null ? String(r.role_label) : null,
		startDate: r.start_date != null ? String(r.start_date) : null,
		endDate: r.end_date != null ? String(r.end_date) : null,
		status: String(r.status || 'observed') as LinkStatus,
		tenureStatus:
			r.tenure_status != null && String(r.tenure_status).trim() ?
				(String(r.tenure_status) as ProfileLink['tenureStatus'])
			:	null,
		startPrecision:
			r.start_precision != null ? (String(r.start_precision) as ProfileLink['startPrecision']) : null,
		endPrecision:
			r.end_precision != null ? (String(r.end_precision) as ProfileLink['endPrecision']) : null,
		asOfDate: r.as_of_date != null ? String(r.as_of_date) : null,
		tenureVerification:
			r.tenure_verification != null ?
				(String(r.tenure_verification) as ProfileLink['tenureVerification'])
			:	null,
		roleClass: r.role_class != null ? (String(r.role_class) as ProfileLink['roleClass']) : null,
		confidence: Number(r.confidence ?? 0.8),
		angle: String(r.angle || 'general') as TimelineAngle,
		sourceCorpus: String(r.source_corpus),
		sourceRecordId: r.source_record_id != null ? String(r.source_record_id) : null,
		evidenceNote: String(r.evidence_note || ''),
		createdAt: String(r.created_at),
		updatedAt: String(r.updated_at),
		fromName: r.from_name != null ? String(r.from_name) : undefined,
		fromSlug: r.from_slug != null ? String(r.from_slug) : undefined,
		fromType: r.from_type != null ? (String(r.from_type) as ProfileType) : undefined,
		toName: r.to_name != null ? String(r.to_name) : undefined,
		toSlug: r.to_slug != null ? String(r.to_slug) : undefined,
		toType: r.to_type != null ? (String(r.to_type) as ProfileType) : undefined,
	};
}

function rowToAlignment(r: Record<string, unknown>): AlignmentCandidate {
	return {
		id: String(r.id),
		dedupeKey: String(r.dedupe_key),
		alignmentKind: String(r.alignment_kind) as AlignmentKind,
		leftProfileId: String(r.left_profile_id),
		rightProfileId: r.right_profile_id != null ? String(r.right_profile_id) : null,
		score: Number(r.score ?? 0.5),
		cautionTier: String(r.caution_tier || 'observation') as CautionTier,
		status: String(r.status || 'proposed') as AlignmentStatus,
		rationale: String(r.rationale || ''),
		evidence: safeJsonParse<AlignmentEvidenceItem[]>(r.evidence_json, []),
		createdAt: String(r.created_at),
		updatedAt: String(r.updated_at),
		leftName: r.left_name != null ? String(r.left_name) : undefined,
		leftSlug: r.left_slug != null ? String(r.left_slug) : undefined,
		leftType: r.left_type != null ? (String(r.left_type) as ProfileType) : undefined,
		rightName: r.right_name != null ? String(r.right_name) : null,
		rightSlug: r.right_slug != null ? String(r.right_slug) : null,
		rightType: r.right_type != null ? (String(r.right_type) as ProfileType) : null,
	};
}

export type UpsertProfileInput = {
	profileType: ProfileType;
	name: string;
	slug?: string;
	status?: ProfileStatus;
	summary?: string;
	startDate?: string | null;
	endDate?: string | null;
	metadata?: Record<string, unknown>;
	sourceCorpus?: string;
	/** When true, bypass duplicate detection and allocate a unique slug for a genuinely separate profile. */
	skipDuplicateCheck?: boolean;
};

function syncLifeDateMetadata(
	profileType: ProfileType,
	meta: Record<string, unknown>,
	startDate: string | null,
	endDate: string | null,
): Record<string, unknown> {
	if (profileType !== 'person') return meta;
	const next = { ...meta };
	if (startDate) next.birthDate = startDate;
	else delete next.birthDate;
	if (endDate) {
		next.deathDate = endDate;
		next.deceased = true;
		delete next.deathDateUnknown;
	} else {
		delete next.deathDate;
		// Keep explicit historical deceased flag when death date is still unknown
		// (e.g. 19th-c. staging cards awaiting cemetery/obit).
		if (next.deceased === true && next.deathDateUnknown !== true) delete next.deceased;
	}
	return next;
}

const PAREN_ACRONYM_RE = /^(.{4,}?)\s*\(([A-Z][A-Z0-9&./\s-]{1,22})\)\s*$/;
const ORG_DEDUPE_TYPES = new Set<ProfileType>([
	'firm',
	'education',
	'nonprofit',
	'medical_hospital',
	'government',
	'region',
	'structure',
]);

const GENERIC_ORG_DEDUPE_WORDS = new Set([
	'company',
	'corporation',
	'corp',
	'group',
	'holdings',
	'partners',
	'capital',
	'ventures',
	'financial',
	'securities',
	'advisors',
	'advisers',
	'investments',
	'management',
	'services',
	'solutions',
	'systems',
	'technologies',
	'international',
	'global',
	'american',
	'national',
	'united',
	'united states',
	'federal',
	'state',
	'department',
	'institute',
	'foundation',
	'association',
	'society',
	'trust',
	'bank',
	'university',
	'college',
	'school',
	'hospital',
	'medical',
	'center',
	'clinic',
	'research',
	'energy',
	'resources',
	'properties',
	'realty',
	'development',
	'industries',
	'agency',
	'commission',
	'board',
	'office',
	'council',
	'committee',
	'authority',
]);

const UNIQUE_DEDUPE_ID_SCHEMES = new Set([
	'finra_crd',
	'sec_cik',
	'irs_ein',
	'wikidata',
	'ror',
	'orcid',
	'usgs_event',
	'spc_om',
	// Military structured codes (hard match when present). APO/FPO are temporal
	// aliases in metadata — never UNIQUE_DEDUPE (codes retire / reassign).
	'dod_site_id',
	'dodaac',
	'uic',
	'dmis_id',
	'cms_ccn',
	'npi',
	'hifld_id',
	'samhsa_id',
]);

/**
 * FINRA BrokerCheck + SEC AdviserInfo share one CRD namespace, but firm CRDs and
 * individual CRDs are different kinds (same number can exist on both). Match only
 * person↔person or non-person↔non-person.
 */
export function finraCrdKindForProfileType(profileType: ProfileType | string): 'person' | 'firm' {
	return String(profileType || '') === 'person' ? 'person' : 'firm';
}

/** Prevent addIdentifier(finra_crd) → mergeProfiles → addIdentifier recursion. */
const finraCrdMergeInFlight = new Set<string>();

/**
 * Find an existing active/pinned profile that already holds this CRD (identifier
 * row and/or metadata.finraCrd), constrained to the same CRD kind.
 */
export function findSameKindFinraCrdHolder(
	crd: string,
	profileType: ProfileType | string,
	opts?: { excludeProfileId?: string | null },
	dbOverride?: DatabaseSync,
): Profile | null {
	const clean = String(crd || '').trim();
	if (!/^\d{1,10}$/.test(clean)) return null;
	const db = dbOverride ?? getProfilesDb();
	const excludeId = opts?.excludeProfileId ? String(opts.excludeProfileId) : '';
	const wantPerson = finraCrdKindForProfileType(profileType) === 'person';
	const typeSql = wantPerson ? `p.profile_type = 'person'` : `p.profile_type != 'person'`;
	// Identifier-first (idx_ident_scheme_val / idx_ident_scheme_val_profile). Never scan
	// all active profiles with LEFT JOIN + json_extract — that was 8–19s and froze :3333.
	const fromIds = db
		.prepare(
			`SELECT p.*
       FROM profile_identifiers pi
       JOIN profiles p ON p.id = pi.profile_id
       WHERE pi.scheme = 'finra_crd'
         AND (pi.value = ? OR pi.normalized_value = ?)
         AND p.status IN ('active', 'pinned')
         AND p.id != ?
         AND ${typeSql}
       LIMIT 12`,
		)
		.all(clean, clean, excludeId) as Array<Record<string, unknown>>;
	const rows = fromIds;
	// Do not fall back to json_extract(metadata.finraCrd) over all active profiles —
	// that plan scanned ~1M rows (8–19s) and froze Next. Orphan metadata.finraCrd
	// without an identifier row should be backfilled; uniqueness is identifier-first.
	if (rows.length === 0) return null;

	const ranked = rows
		.map((r) => rowToProfile(r))
		.sort((a, b) => {
			// Prefer firm over mistyped education/nonprofit/government for org CRDs.
			const firmA = a.profileType === 'firm' ? 1 : 0;
			const firmB = b.profileType === 'firm' ? 1 : 0;
			if (firmB !== firmA) return firmB - firmA;
			const pinA = a.status === 'pinned' ? 1 : 0;
			const pinB = b.status === 'pinned' ? 1 : 0;
			if (pinB !== pinA) return pinB - pinA;
			const idA = db
				.prepare(
					`SELECT 1 AS ok FROM profile_identifiers
           WHERE profile_id = ? AND scheme = 'finra_crd' AND value = ? LIMIT 1`,
				)
				.get(a.id, clean) as { ok?: number } | undefined;
			const idB = db
				.prepare(
					`SELECT 1 AS ok FROM profile_identifiers
           WHERE profile_id = ? AND scheme = 'finra_crd' AND value = ? LIMIT 1`,
				)
				.get(b.id, clean) as { ok?: number } | undefined;
			const hasIdA = idA?.ok ? 1 : 0;
			const hasIdB = idB?.ok ? 1 : 0;
			if (hasIdB !== hasIdA) return hasIdB - hasIdA;
			return (b.summary || '').length - (a.summary || '').length;
		});
	return ranked[0] || null;
}

/**
 * Extract base name + acronym from names like "Federal Emergency Management Agency (FEMA)"
 * or "National Oceanic and Atmospheric Administration (NOAA / SPC)".
 */
export function extractParenthesizedAcronymAndBase(
	name: string,
): { base: string; acronym: string; extraAcronyms?: string[] } | null {
	const m = String(name || '').trim().match(PAREN_ACRONYM_RE);
	if (!m) return null;
	const base = m[1]!.trim();
	const rawInner = m[2]!.trim();
	if (base.length < 4 || rawInner.length < 2) return null;
	const parts = rawInner
		.split(/\s*\/\s*/)
		.map((s) => s.trim())
		.filter((s) => /^[A-Z][A-Z0-9&.-]{1,14}$/.test(s));
	if (!parts.length) return null;
	return {
		base,
		acronym: parts[0]!,
		extraAcronyms: parts.slice(1),
	};
}

function canonicalOrgRoot(raw: string): string {
	const cleaned = String(raw || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.trim();
	let norm = normalizeText(cleaned);
	norm = norm.replace(/^the\s+/, '');
	norm = norm.replace(/^(?:u\s+s|us)\s+/, 'united states ');
	const stripped = stripLegalSuffixes(norm);
	return (stripped.length >= 4 && !GENERIC_ORG_DEDUPE_WORDS.has(stripped) ? stripped : norm).trim();
}

function buildCanonicalOrgKeys(names: string[]): { exactKeys: Set<string>; roots: Set<string> } {
	const exactKeys = new Set<string>();
	const roots = new Set<string>();
	const addKey = (k: string, minLen = 2) => {
		const n = normalizeText(k);
		if (n.length < minLen || GENERIC_ORG_DEDUPE_WORDS.has(n)) return;
		// Bare 1–5 letter tokens (MAA, OWL, …) are ticker/acronym shaped — never use
		// them as org dedupe keys. Qualify market tickers as US:NYSE:MAA (alias_kind
		// ticker) or match via full legal name / major IDs instead.
		if (/^[a-z]{1,5}$/.test(n)) return;
		exactKeys.add(n);
	};
	const expandVariants = (raw: string) => {
		const n = normalizeText(raw);
		if (!n) return;
		addKey(n, 2);
		const noThe = n.replace(/^the\s+/, '');
		if (noThe !== n && noThe.length >= 4) addKey(noThe, 4);
		else if (n.length >= 4 && !n.startsWith('the ')) addKey(`the ${n}`, 6);

		// Toggle U.S. / US <-> United States
		if (/^(?:u\s+s|us)\s+/.test(noThe)) {
			addKey(noThe.replace(/^(?:u\s+s|us)\s+/, 'united states '), 8);
		} else if (/^united states\s+/.test(noThe)) {
			const tail = noThe.replace(/^united states\s+/, '');
			if (tail.length >= 4) {
				addKey(`u s ${tail}`, 6);
				addKey(`us ${tail}`, 6);
			}
		}

		const stripped = stripLegalSuffixes(noThe);
		if (stripped && stripped !== noThe && stripped.length >= 4 && !GENERIC_ORG_DEDUPE_WORDS.has(stripped)) {
			addKey(stripped, 4);
		}
		const root = canonicalOrgRoot(raw);
		if (root.length >= 4 && !GENERIC_ORG_DEDUPE_WORDS.has(root)) {
			roots.add(root);
			addKey(root, 4);
		}
	};

	for (const raw of names) {
		const clean = String(raw || '').trim();
		if (!clean) continue;
		expandVariants(clean);
		const paren = extractParenthesizedAcronymAndBase(clean);
		if (paren) {
			expandVariants(paren.base);
			addKey(paren.acronym, 2);
			for (const extra of paren.extraAcronyms || []) addKey(extra, 2);
		}
	}
	return { exactKeys, roots };
}

function normalizePersonComparisonName(raw: string): string {
	return normalizeText(raw)
		.replace(/^(?:dr|mr|mrs|ms|prof|gen|col|lt|maj|capt|adm|rev|hon|sen|rep|gov|sir)\s+/i, '')
		.replace(/\s+(?:jr|sr|ii|iii|iv|v|phd|md|jd|esq|cfa|cpa)$/i, '')
		.trim();
}

function extractYear4(iso: string | null | undefined): number | null {
	const m = String(iso || '').match(/\b(1\d{3}|20\d{2})\b/);
	return m ? Number(m[1]) : null;
}

function normalizeUrlForDedupe(raw: string): string {
	return normalizeUrlForDedupeCanon(raw);
}

export type DuplicateProfileMatch = {
	profile: Profile;
	matchReason: string;
	primaryLocation: string | null;
};

/**
 * Local-first strict-ID lookup: find an active/pinned profile that already holds this
 * unique identifier (CRD / CIK / EIN / Wikidata / …). Prefer this before web crawl or mint.
 */
export function findProfileByStrictIdentifier(
	input: {
		scheme: string;
		value: string;
		profileType?: ProfileType | string | null;
		excludeProfileId?: string | null;
	},
	dbOverride?: DatabaseSync,
): DuplicateProfileMatch | null {
	const db = dbOverride ?? getProfilesDb();
	const scheme = String(input.scheme || '').trim().toLowerCase();
	const value = String(input.value || '').trim();
	if (!scheme || !value) return null;
	const excludeId = input.excludeProfileId ? String(input.excludeProfileId) : '';
	const profileType = (input.profileType || 'firm') as ProfileType;

	const attachPrimaryLoc = (profile: Profile, matchReason: string): DuplicateProfileMatch => {
		const locRows = db
			.prepare('SELECT raw, city, county, state, country, role, confirmed FROM profile_locations WHERE profile_id = ?')
			.all(profile.id) as Array<{
			raw: string;
			city: string | null;
			county: string | null;
			state: string | null;
			country: string | null;
			role: string | null;
			confirmed: number;
		}>;
		const best = pickBestLocation(
			locRows.map((l) => ({ ...l, confirmed: Boolean(l.confirmed) })),
		);
		const primaryLocation = best
			? formatCompactCityStateLocation(best, { countryAbbrev: countryToIsoAbbrev(best.country) }) ||
				best.raw
			: null;
		return { profile, matchReason, primaryLocation };
	};

	if (scheme === 'finra_crd') {
		const holder = findSameKindFinraCrdHolder(value.replace(/\D/g, '') || value, profileType, {
			excludeProfileId: excludeId || null,
		}, db);
		if (holder) return attachPrimaryLoc(holder, 'matching finra_crd identifier');
		return null;
	}

	const allowSourceId =
		scheme === 'source_id' &&
		/^(?:lei|fdic|rssd|occ|uninum|nrhp|nps-unit|sec-bd|sec-ia|sec-file|sec:|cusip|isin):/i.test(value);
	if (
		!UNIQUE_DEDUPE_ID_SCHEMES.has(scheme) &&
		!allowSourceId &&
		!(scheme === 'url' && /wikipedia\.org\/wiki\//i.test(value))
	) {
		return null;
	}

	const normVal =
		scheme === 'url'
			? normalizeUrlForDedupe(value)
			: normalizeText(value).replace(/\s+/g, '');
	if (!normVal) return null;

	const rows =
		scheme === 'url'
			? (db
					.prepare(
						`SELECT DISTINCT p.*
             FROM profiles p
             JOIN profile_identifiers pi ON pi.profile_id = p.id
             WHERE p.status IN ('active', 'pinned')
               AND p.id != ?
               AND pi.scheme = 'url'
               AND lower(replace(replace(rtrim(pi.value, '/'), 'https://', ''), 'http://', '')) IN (?, ?)
             LIMIT 6`,
					)
					.all(excludeId, normVal, `www.${normVal}`) as Array<Record<string, unknown>>)
			: (db
					.prepare(
						`SELECT DISTINCT p.*
             FROM profiles p
             JOIN profile_identifiers pi ON pi.profile_id = p.id
             WHERE p.status IN ('active', 'pinned')
               AND p.id != ?
               AND pi.scheme = ?
               AND pi.normalized_value = ?
             LIMIT 6`,
					)
					.all(excludeId, scheme, normVal) as Array<Record<string, unknown>>);
	if (!rows.length) return null;
	const excludeName =
		excludeId && scheme === 'url' && profileType === 'firm'
			? String(
					(db.prepare(`SELECT name FROM profiles WHERE id = ?`).get(excludeId) as { name?: string } | undefined)
						?.name || '',
				)
			: '';
	const ranked = rows
		.map((r) => rowToProfile(r))
		.filter((peer) => {
			if (
				scheme === 'url' &&
				profileType === 'firm' &&
				peer.profileType === 'firm' &&
				excludeName &&
				shouldSkipFirmAliasAlignment(excludeName, peer.name, excludeId, peer.id, db)
			) {
				return false;
			}
			return true;
		})
		.sort((a, b) => {
			const sameA = a.profileType === profileType ? 1 : 0;
			const sameB = b.profileType === profileType ? 1 : 0;
			if (sameB !== sameA) return sameB - sameA;
			const pinA = a.status === 'pinned' ? 1 : 0;
			const pinB = b.status === 'pinned' ? 1 : 0;
			if (pinB !== pinA) return pinB - pinA;
			return (b.summary || '').length - (a.summary || '').length;
		});
	const hit = ranked[0];
	return hit ? attachPrimaryLoc(hit, `matching ${scheme} identifier`) : null;
}

/**
 * Extra validation check run before creating or renaming/re-categorizing a profile.
 * Checks unique identifiers, Wikipedia/source URLs, exact/alias/slug matches,
 * canonical org variants (leading "The", "U.S." <-> "United States", legal suffixes,
 * parenthesized acronyms, cross-category org matches), and date-compatible person matches.
 */
export function findExistingProfileDuplicate(
	input: {
		name: string;
		profileType: ProfileType;
		aliases?: string[];
		identifiers?: Array<{ scheme: string; value: string }>;
		startDate?: string | null;
		endDate?: string | null;
		metadata?: Record<string, unknown> | null;
		excludeProfileId?: string | null;
	},
	dbOverride?: DatabaseSync,
): DuplicateProfileMatch | null {
	const db = dbOverride ?? getProfilesDb();
	const clean = String(input.name || '').trim();
	if (!clean) return null;
	const excludeId = input.excludeProfileId ? String(input.excludeProfileId) : '';

	const attachPrimaryLoc = (profile: Profile, matchReason: string): DuplicateProfileMatch => {
		const locRows = db
			.prepare('SELECT raw, city, county, state, country, role, confirmed FROM profile_locations WHERE profile_id = ?')
			.all(profile.id) as Array<{
			raw: string;
			city: string | null;
			county: string | null;
			state: string | null;
			country: string | null;
			role: string | null;
			confirmed: number;
		}>;
		const best = pickBestLocation(
			locRows.map((l) => ({ ...l, confirmed: Boolean(l.confirmed) })),
		);
		const primaryLocation = best
			? formatCompactCityStateLocation(best, { countryAbbrev: countryToIsoAbbrev(best.country) }) ||
				best.raw
			: null;
		return { profile, matchReason, primaryLocation };
	};

	const rankCandidates = (rows: Array<Record<string, unknown>>): Profile[] => {
		const seen = new Set<string>();
		const list: Profile[] = [];
		for (const r of rows) {
			const id = String(r.id || '');
			if (!id || id === excludeId || seen.has(id)) continue;
			seen.add(id);
			list.push(rowToProfile(r));
		}
		if (list.length <= 1) return list;
		const ids = list.map((p) => p.id);
		const ph = ids.map(() => '?').join(',');
		const linkCounts = new Map<string, number>();
		for (const r of db
			.prepare(
				`SELECT pid, count(*) AS cnt FROM (
           SELECT from_profile_id AS pid FROM profile_links WHERE from_profile_id IN (${ph})
           UNION ALL
           SELECT to_profile_id AS pid FROM profile_links WHERE to_profile_id IN (${ph})
         ) GROUP BY pid`,
			)
			.all(...ids, ...ids) as Array<{ pid: string; cnt: number }>) {
			linkCounts.set(String(r.pid), Number(r.cnt || 0));
		}
		const targetNorm = normalizeText(clean);
		const targetRoot = ORG_DEDUPE_TYPES.has(input.profileType) ? canonicalOrgRoot(clean) : targetNorm;
		list.sort((a, b) => {
			const exactNameA = a.normalizedName === targetNorm ? 1 : 0;
			const exactNameB = b.normalizedName === targetNorm ? 1 : 0;
			if (exactNameB !== exactNameA) return exactNameB - exactNameA;
			const exactRootA =
				(ORG_DEDUPE_TYPES.has(a.profileType) ? canonicalOrgRoot(a.name) : a.normalizedName) === targetRoot
					? 1
					: 0;
			const exactRootB =
				(ORG_DEDUPE_TYPES.has(b.profileType) ? canonicalOrgRoot(b.name) : b.normalizedName) === targetRoot
					? 1
					: 0;
			if (exactRootB !== exactRootA) return exactRootB - exactRootA;
			const sameA = a.profileType === input.profileType ? 1 : 0;
			const sameB = b.profileType === input.profileType ? 1 : 0;
			if (sameB !== sameA) return sameB - sameA;
			const pinA = a.status === 'pinned' ? 1 : 0;
			const pinB = b.status === 'pinned' ? 1 : 0;
			if (pinB !== pinA) return pinB - pinA;
			const lcDiff = (linkCounts.get(b.id) || 0) - (linkCounts.get(a.id) || 0);
			if (lcDiff !== 0) return lcDiff;
			return (b.summary || '').length - (a.summary || '').length;
		});
		return list;
	};

	// Layer 1: Unique identifiers & Wikipedia/source URLs
	const idPairs: Array<{ scheme: string; normVal: string }> = [];
	for (const ident of input.identifiers || []) {
		const scheme = String(ident.scheme || '').trim().toLowerCase();
		const value = String(ident.value || '').trim();
		if (!scheme || !value) continue;
		if (UNIQUE_DEDUPE_ID_SCHEMES.has(scheme)) {
			idPairs.push({ scheme, normVal: normalizeText(value).replace(/\s+/g, '') });
		} else if (scheme === 'url' && /wikipedia\.org\/wiki\//i.test(value)) {
			idPairs.push({ scheme: 'url', normVal: normalizeUrlForDedupe(value) });
		}
	}
	const meta = input.metadata || {};
	if (typeof meta.finraCrd === 'string' && /^\d{1,10}$/.test(meta.finraCrd.trim())) {
		idPairs.push({ scheme: 'finra_crd', normVal: meta.finraCrd.trim() });
	}
	if (typeof meta.wikidataId === 'string' && /^Q\d+$/i.test(meta.wikidataId.trim())) {
		idPairs.push({ scheme: 'wikidata', normVal: meta.wikidataId.trim().toLowerCase() });
	}
	const metaWikiUrl = typeof meta.wikipediaUrl === 'string' ? meta.wikipediaUrl.trim() : '';
	const metaSourceUrl =
		input.profileType === 'historic_event' && typeof meta.sourceUrl === 'string'
			? meta.sourceUrl.trim()
			: '';
	if (metaWikiUrl && /wikipedia\.org\/wiki\//i.test(metaWikiUrl)) {
		idPairs.push({ scheme: 'url', normVal: normalizeUrlForDedupe(metaWikiUrl) });
	}
	if (metaSourceUrl) {
		idPairs.push({ scheme: 'url', normVal: normalizeUrlForDedupe(metaSourceUrl) });
	}

	for (const { scheme, normVal } of idPairs) {
		if (!normVal) continue;
		// FINRA/SEC CRD: same numeric system for BrokerCheck + AdviserInfo; firm vs person
		// kinds stay separate. Match identifier rows and metadata.finraCrd alike.
		if (scheme === 'finra_crd') {
			const holder = findSameKindFinraCrdHolder(normVal, input.profileType, { excludeProfileId: excludeId }, db);
			if (holder) {
				return attachPrimaryLoc(holder, 'matching finra_crd identifier');
			}
			continue;
		}
		const rows =
			scheme === 'url'
				? (db
						.prepare(
							`SELECT DISTINCT p.*
               FROM profiles p
               JOIN profile_identifiers pi ON pi.profile_id = p.id
               WHERE p.status IN ('active', 'pinned')
                 AND p.id != ?
                 AND pi.scheme = 'url'
                 AND lower(replace(replace(rtrim(pi.value, '/'), 'https://', ''), 'http://', '')) IN (?, ?)
               LIMIT 6`,
						)
						.all(excludeId, normVal, `www.${normVal}`) as Array<Record<string, unknown>>)
				: (db
						.prepare(
							`SELECT DISTINCT p.*
               FROM profiles p
               JOIN profile_identifiers pi ON pi.profile_id = p.id
               WHERE p.status IN ('active', 'pinned')
                 AND p.id != ?
                 AND pi.scheme = ?
                 AND pi.normalized_value = ?
               LIMIT 6`,
						)
						.all(excludeId, scheme, normVal) as Array<Record<string, unknown>>);
		const ranked = rankCandidates(rows).filter((peer) => {
			// Parent/OpCo firms often share a Wikipedia URL (e.g. Qualcomm Inc. vs
			// Qualcomm Technologies). Do not treat that as same-entity for firm↔firm.
			if (
				scheme === 'url' &&
				input.profileType === 'firm' &&
				peer.profileType === 'firm' &&
				shouldSkipFirmAliasAlignment(clean, peer.name, excludeId || '', peer.id, db)
			) {
				return false;
			}
			return true;
		});
		if (ranked.length > 0) {
			return attachPrimaryLoc(ranked[0]!, `matching ${scheme} identifier`);
		}
	}

	// Layer 2: Organizations (canonical name, leading "The", "U.S." <-> "United States", legal suffixes, parens, cross-category)
	if (ORG_DEDUPE_TYPES.has(input.profileType)) {
		const allNames = [clean, ...(input.aliases || []).map((a) => String(a || '').trim()).filter(Boolean)];
		const { exactKeys, roots } = buildCanonicalOrgKeys(allNames);
		const candidateRows: Array<Record<string, unknown>> = [];

		if (exactKeys.size > 0) {
			const match = nameOrAliasRowidSubquery([...exactKeys]);
			const rows = db
				.prepare(
					`SELECT p.*
           FROM profiles p
           WHERE p.rowid IN (${match.sql})
             AND p.status IN ('active', 'pinned')
             AND p.id != ?
             AND p.profile_type IN ('firm','education','nonprofit','medical_hospital','government','region','structure')
           LIMIT 20`,
				)
				.all(...match.params, excludeId) as Array<Record<string, unknown>>;
			candidateRows.push(...rows);
		}

		// SQL prefix/suffix sweep catches existing DB rows that lack alias rows (e.g. "Google Inc." when creating "Google")
		for (const root of roots) {
			if (root.length < 5) continue;
			const shortUs = root.startsWith('united states ') ? root.slice('united states '.length) : null;
			const likeParams: string[] = [
				root,
				`the ${root}`,
				`${root} (%`,
				`${root} inc%`,
				`${root} corp%`,
				`${root} llc%`,
				`${root} ltd%`,
				`${root} company%`,
				`${root} group%`,
			];
			if (shortUs && shortUs.length >= 4) {
				likeParams.push(`u s ${shortUs}%`, `us ${shortUs}%`, `united states ${shortUs}%`);
			}
			const like = normalizedNameLikeRowidSubquery(likeParams);
			const likeRows = db
				.prepare(
					`SELECT p.*
           FROM profiles p
           WHERE p.rowid IN (${like.sql})
             AND p.status IN ('active', 'pinned')
             AND p.id != ?
             AND p.profile_type IN ('firm','education','nonprofit','medical_hospital','government','region','structure')
           LIMIT 20`,
				)
				.all(...like.params, excludeId) as Array<Record<string, unknown>>;
			for (const r of likeRows) {
				const candRoot = canonicalOrgRoot(String(r.name || ''));
				if (candRoot && roots.has(candRoot)) {
					candidateRows.push(r);
				}
			}
		}

		const ranked = rankCandidates(candidateRows);
		if (ranked.length > 0) {
			const norm = normalizeText(clean);
			const primaryRoot = canonicalOrgRoot(clean);
			// Prefer exact canonical name/root match first (even across org categories, so e.g.
			// "Cherokee Nation" matches government:Cherokee Nation rather than firm:Cherokee Nation Businesses).
			const exactOrRoot = ranked.filter(
				(m) => m.normalizedName === norm || canonicalOrgRoot(m.name) === primaryRoot,
			);
			if (exactOrRoot.length > 0) {
				const top = exactOrRoot[0]!;
				return attachPrimaryLoc(
					top,
					top.profileType !== input.profileType
						? `already exists under ${top.profileType.replace(/_/g, ' ')}`
						: top.normalizedName === norm
							? 'exact name match'
							: 'matching canonical organization name/alias',
				);
			}
			const sameType = ranked.filter((m) => m.profileType === input.profileType);
			if (sameType.length >= 1) {
				const top = sameType[0]!;
				if (sameType.length === 1 || top.status === 'pinned') {
					return attachPrimaryLoc(top, 'matching canonical organization name/alias');
				}
			}
			const top = ranked[0]!;
			// Do not cross-category match solely via a short alias/acronym when the input is a multi-word full org name
			// (e.g. "Atlantic Credit & Finance Inc." with alias "ACF" must not collide with nonprofit "Action Against Hunger" / ACF).
			const inputWordCount = norm.split(' ').filter(Boolean).length;
			const topWords = new Set(top.normalizedName.split(' ').filter((w) => w.length >= 3));
			const sharedLongWord = norm
				.split(' ')
				.some((w) => w.length >= 3 && !GENERIC_ORG_DEDUPE_WORDS.has(w) && topWords.has(w));
			if (ranked.length === 1 && (inputWordCount <= 1 || sharedLongWord)) {
				return attachPrimaryLoc(
					top,
					`already exists under ${top.profileType.replace(/_/g, ' ')}`,
				);
			}
		}
		return null;
	}

	// Layer 3: Person duplicate check (exact normalized name / honorific-stripped / alias, with birth/death date-conflict guard)
	if (input.profileType === 'person') {
		const norm = normalizeText(clean);
		const strippedPerson = normalizePersonComparisonName(clean);
		const keys = new Set<string>();
		if (norm.length >= 4) keys.add(norm);
		if (strippedPerson.length >= 4) keys.add(strippedPerson);
		for (const a of input.aliases || []) {
			const an = normalizeText(a);
			if (an.length >= 4) keys.add(an);
		}
		if (!keys.size) return null;
		const match = nameOrAliasRowidSubquery([...keys]);
		const rows = db
			.prepare(
				`SELECT p.*
         FROM profiles p
         WHERE p.rowid IN (${match.sql})
           AND p.status IN ('active', 'pinned')
           AND p.id != ?
           AND p.profile_type = 'person'
         LIMIT 15`,
			)
			.all(...match.params, excludeId) as Array<Record<string, unknown>>;

		const inStartYr = extractYear4(input.startDate);
		const inEndYr = extractYear4(input.endDate);
		const compatible = rows.filter((r) => {
			const rStartYr = extractYear4(r.start_date != null ? String(r.start_date) : null);
			const rEndYr = extractYear4(r.end_date != null ? String(r.end_date) : null);
			if (inStartYr && rStartYr && Math.abs(inStartYr - rStartYr) > 1) return false;
			if (inEndYr && rEndYr && Math.abs(inEndYr - rEndYr) > 1) return false;
			return true;
		});
		const ranked = rankCandidates(compatible);
		if (ranked.length > 0) {
			const top = ranked[0]!;
			return attachPrimaryLoc(
				top,
				top.normalizedName === norm ? 'exact person name match' : 'matching person alias',
			);
		}
		return null;
	}

	// Layer 4: Historic Event duplicate check (exact normalized name or slug)
	if (input.profileType === 'historic_event') {
		const norm = normalizeText(clean);
		const slug = makeProfileSlug('historic_event', clean);
		const rows = db
			.prepare(
				`SELECT * FROM profiles
         WHERE status IN ('active', 'pinned')
           AND id != ?
           AND profile_type = 'historic_event'
           AND (normalized_name = ? OR slug = ?)
         LIMIT 5`,
			)
			.all(excludeId, norm, slug) as Array<Record<string, unknown>>;
		const ranked = rankCandidates(rows);
		if (ranked.length > 0) {
			return attachPrimaryLoc(ranked[0]!, 'matching historic event title');
		}
	}

	return null;
}

/**
 * Record any duplicate/overlap candidates for a newly created or updated profile directly into
 * `alignment_candidates` so they immediately appear in `/profiles/alignments` for review & merge.
 */
export function recordDuplicateAlignmentCandidates(
	profileId: string,
	dbOverride?: DatabaseSync,
): number {
	const db = dbOverride ?? getProfilesDb();
	const row = db
		.prepare('SELECT * FROM profiles WHERE id = ? AND status IN (\'active\', \'pinned\')')
		.get(profileId) as Record<string, unknown> | undefined;
	if (!row) return 0;
	const p = rowToProfile(row);

	const aliases = (
		db
			.prepare('SELECT alias FROM profile_aliases WHERE profile_id = ? AND alias_kind != \'slug\'')
			.all(p.id) as Array<{ alias: string }>
	).map((r) => r.alias);
	const identifiers = (
		db
			.prepare('SELECT scheme, value FROM profile_identifiers WHERE profile_id = ?')
			.all(p.id) as Array<{ scheme: string; value: string }>
	).map((r) => ({ scheme: r.scheme, value: r.value }));

	// Gather up to 8 distinct duplicate peers by repeatedly excluding already-found peer IDs.
	const seenPeers = new Set<string>([p.id]);
	const hits: DuplicateProfileMatch[] = [];
	for (let i = 0; i < 6; i += 1) {
		const hit = findExistingProfileDuplicate(
			{
				name: p.name,
				profileType: p.profileType,
				aliases,
				identifiers,
				startDate: p.startDate,
				endDate: p.endDate,
				metadata: p.metadata,
				excludeProfileId: p.id,
			},
			db,
		);
		if (!hit || seenPeers.has(hit.profile.id)) break;
		seenPeers.add(hit.profile.id);
		hits.push(hit);
		// Single top match is usually sufficient; avoid looping endlessly since excludeProfileId takes one ID
		break;
	}

	// Also check all exact/canonical org peers or shared-ID peers directly so multi-duplicate clusters show up.
	const extraPeerIds = new Set<string>(hits.map((h) => h.profile.id));
	if (ORG_DEDUPE_TYPES.has(p.profileType)) {
		const { exactKeys, roots } = buildCanonicalOrgKeys([p.name, ...aliases]);
		if (exactKeys.size > 0) {
			const match = nameOrAliasRowidSubquery([...exactKeys]);
			const peers = db
				.prepare(
					`SELECT p.*
           FROM profiles p
           WHERE p.rowid IN (${match.sql})
             AND p.status IN ('active', 'pinned')
             AND p.id != ?
             AND p.profile_type IN ('firm','education','nonprofit','medical_hospital','government','region','structure')
           LIMIT 8`,
				)
				.all(...match.params, p.id) as Array<Record<string, unknown>>;
			for (const pr of peers) {
				const peer = rowToProfile(pr);
				if (extraPeerIds.has(peer.id)) continue;
				const candRoot = canonicalOrgRoot(peer.name);
				if (roots.has(candRoot) || exactKeys.has(peer.normalizedName)) {
					extraPeerIds.add(peer.id);
					hits.push({
						profile: peer,
						matchReason:
							peer.profileType !== p.profileType
								? `already exists under ${peer.profileType.replace(/_/g, ' ')}`
								: 'matching canonical organization name/alias',
						primaryLocation: null,
					});
				}
			}
		}
	}

	let created = 0;
	for (const hit of hits.slice(0, 8)) {
		const peer = hit.profile;
		if (peer.id === p.id) continue;
		// Inc./LLC twins and ownership neighbors are distinct legal entities — never
		// surface as same_entity_alias from create/update duplicate validation.
		if (
			p.profileType === 'firm' &&
			peer.profileType === 'firm' &&
			shouldSkipFirmAliasAlignment(p.name, peer.name, p.id, peer.id, db)
		) {
			continue;
		}
		const isIdMatch = hit.matchReason.includes('identifier');
		const isPersonName = p.profileType === 'person' && !isIdMatch;
		const alignmentKind: AlignmentKind = isIdMatch
			? 'shared_identifier'
			: isPersonName
				? 'possible_match_name_only'
				: 'same_entity_alias';
		const [leftId, rightId] = [p.id, peer.id].sort();
		const score = isIdMatch ? 0.96 : isPersonName ? 0.78 : peer.profileType === p.profileType ? 0.91 : 0.86;
		const cautionTier: CautionTier =
			isIdMatch || (!isPersonName && peer.profileType === p.profileType)
				? 'stronger_indicator'
				: 'closer_look';
		const dedupeKey = sha256Key([alignmentKind, leftId, rightId]);
		const id = upsertAlignmentCandidate(
			{
				dedupeKey,
				alignmentKind,
				leftProfileId: p.id,
				rightProfileId: peer.id,
				score,
				cautionTier,
				rationale: `Duplicate check on create/update (${hit.matchReason}): "${p.name}" (${p.profileType}) ↔ "${peer.name}" (${peer.profileType}).`,
				evidence: [
					{
						corpus: 'duplicate-validation',
						label: `Duplicate check (${hit.matchReason})`,
						snippet: `"${p.name}" (${p.slug}) matches existing "${peer.name}" (${peer.slug})`,
					},
				],
			},
			db,
		);
		if (id) created += 1;
	}
	return created;
}

/**
 * Find an unambiguous existing active/pinned non-person org profile matching by
 * normalized name, canonical org variants (The / U.S. / legal suffix / parenthesized acronym),
 * or exact alias/acronym.
 */
export function findExistingOrgByNameOrAlias(
	name: string,
	profileType: ProfileType,
	dbOverride?: DatabaseSync,
): Profile | null {
	if (!ORG_DEDUPE_TYPES.has(profileType)) return null;
	const hit = findExistingProfileDuplicate({ name, profileType }, dbOverride);
	return hit ? hit.profile : null;
}

function indexParenthesizedAcronymAliases(
	profileId: string,
	profileType: ProfileType,
	cleanName: string,
	sourceCorpus: string | null,
	db: DatabaseSync,
): void {
	if (profileType === 'person' || profileType === 'historic_event') return;
	const paren = extractParenthesizedAcronymAndBase(cleanName);
	if (paren) {
		addAlias(
			{
				profileId,
				alias: paren.acronym,
				aliasKind: 'acronym',
				confidence: 1.0,
				sourceCorpus,
			},
			db,
		);
		addAlias(
			{
				profileId,
				alias: paren.base,
				aliasKind: 'name',
				confidence: 1.0,
				sourceCorpus,
			},
			db,
		);
		return;
	}
	// Short brand parentheticals that are not ALL-CAPS acronyms, e.g. "Fitch Ratings (Fitch)".
	const short = splitTrailingShortAliasParenthetical(cleanName);
	if (!short) return;
	addAlias(
		{
			profileId,
			alias: short.alias,
			aliasKind: 'name',
			confidence: 1.0,
			sourceCorpus,
		},
		db,
	);
}

/** Names held in `metadata.lowConfidenceAliasCandidates` must not be re-promoted to confident `name` aliases. */
function isQuarantinedAliasCandidate(meta: Record<string, unknown>, name: string): boolean {
	const list = meta.lowConfidenceAliasCandidates;
	if (!Array.isArray(list)) return false;
	const norm = normalizeText(name);
	return list.some((q) => {
		const alias = typeof q === 'string' ? q : (q as { alias?: unknown } | null)?.alias;
		return typeof alias === 'string' && normalizeText(alias) === norm;
	});
}

export function upsertProfile(input: UpsertProfileInput, dbOverride?: DatabaseSync): Profile {
	const db = dbOverride ?? getProfilesDb();
	const rawName = String(input.name || '').trim();
	if (!rawName) throw new Error('Profile name is required');
	if (!PROFILE_TYPES.includes(input.profileType)) {
		throw new Error(`Invalid profileType: ${input.profileType}`);
	}

	// Strip trailing short-alias parentheticals from the stored canonical name for
	// non-person orgs (keeps "Fitch Ratings (Fitch)" from becoming the display title
	// and from baking "fitch" into the slug as firm:fitch-ratings-fitch).
	const shortSplit =
		input.profileType !== 'person' && input.profileType !== 'historic_event'
			? splitTrailingShortAliasParenthetical(rawName)
			: null;
	let cleanName = shortSplit?.canonical || rawName;
	// Person CAD/mail "C/o …" / "… C/o" — never keep care-of in the display name.
	if (input.profileType === 'person') {
		const strippedCo = stripCareOfFromPersonName(cleanName);
		if (strippedCo && strippedCo !== cleanName) {
			const prevMetaEarly = (input.metadata || {}) as Record<string, unknown>;
			input = {
				...input,
				metadata: {
					...prevMetaEarly,
					careOfRaw: String(prevMetaEarly.careOfRaw || cleanName).slice(0, 180),
				},
				name: strippedCo,
			};
			cleanName = strippedCo;
		}
		cleanName = formatPersonNameFirstLast(cleanName) || cleanName;
	}

	// Degree abbreviations / credential phrases / fraternal lodges are not education institutions.
	if (input.profileType === 'education' && shouldRefuseEducationInstitutionMint(cleanName)) {
		const degreeSlug = makeProfileSlug('education', cleanName);
		const existingDegreeStub = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(degreeSlug) as
			| { id: string }
			| undefined;
		if (!existingDegreeStub) {
			throw new Error(
				`Refusing to mint education profile from non-institution token: ${cleanName}`,
			);
		}
	}

	// Congregations / dioceses belong under education:* — never mint as nonprofit.
	if (input.profileType === 'nonprofit' && shouldRefuseNonprofitForChurch(cleanName)) {
		const npSlug = makeProfileSlug('nonprofit', cleanName);
		const existingNp = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(npSlug) as
			| { id: string }
			| undefined;
		if (!existingNp) {
			throw new Error(
				`Refusing to mint nonprofit profile for congregation (reclassify to education): ${cleanName}`,
			);
		}
	}

	// Physical facilities (hospital / psych / prison / jail / youth home) → medical_hospital lane.
	if (input.profileType === 'firm' && shouldRefuseFirmForInstitutionalFacility(cleanName)) {
		const firmSlug = makeProfileSlug('firm', cleanName);
		const existingFirm = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(firmSlug) as
			| { id: string }
			| undefined;
		if (!existingFirm) {
			throw new Error(
				`Refusing to mint firm profile for institutional facility (reclassify to medical_hospital): ${cleanName}`,
			);
		}
	}
	if (input.profileType === 'structure' && shouldRefuseStructureForInstitutionalFacility(cleanName)) {
		const stSlug = makeProfileSlug('structure', cleanName);
		const existingSt = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(stSlug) as
			| { id: string }
			| undefined;
		if (!existingSt) {
			throw new Error(
				`Refusing to mint structure profile for institutional facility (reclassify to medical_hospital): ${cleanName}`,
			);
		}
	}

	// Government lane: statutory bodies only — not bases/hospitals or defense primes.
	if (input.profileType === 'government' && shouldRefuseGovernmentForPhysicalAsset(cleanName)) {
		const gSlug = makeProfileSlug('government', cleanName);
		const existingG = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(gSlug) as
			| { id: string }
			| undefined;
		if (!existingG) {
			throw new Error(
				`Refusing to mint government profile for physical asset (reclassify to structure/facility): ${cleanName}`,
			);
		}
	}
	if (input.profileType === 'government' && shouldRefuseGovernmentForContractor(cleanName)) {
		const gSlug = makeProfileSlug('government', cleanName);
		const existingG = db.prepare('SELECT id FROM profiles WHERE slug = ?').get(gSlug) as
			| { id: string }
			| undefined;
		if (!existingG) {
			throw new Error(
				`Refusing to mint government profile for contractor (reclassify to firm): ${cleanName}`,
			);
		}
	}

	let slug = input.slug ? makeProfileSlug(input.profileType, input.slug) : makeProfileSlug(input.profileType, cleanName);
	const normalizedName = normalizeText(cleanName);
	const now = new Date().toISOString();
	let inputStart =
		input.startDate !== undefined && input.startDate !== null
			? normalizeIsoDate(String(input.startDate)).date
			: input.startDate === null
				? null
				: undefined;
	let inputEnd =
		input.endDate !== undefined && input.endDate !== null
			? normalizeIsoDate(String(input.endDate)).date
			: input.endDate === null
				? null
				: undefined;
	// historic_event: never mint / stamp calendar starts after local today (no future expos).
	if (input.profileType === 'historic_event') {
		if (inputStart && isIsoDateAfterLocalToday(inputStart)) {
			throw new Error(
				`Refusing historic_event with future startDate (${inputStart}): ${cleanName}`,
			);
		}
		if (inputEnd && isIsoDateAfterLocalToday(inputEnd)) {
			inputEnd = inputStart ?? null;
		}
	}

	let existing: Record<string, unknown> | undefined;
	// Unique major IDs (esp. finra_crd) always collapse same-kind holders — even when a
	// curated import passes skipDuplicateCheck + a fresh slug. BrokerCheck and SEC
	// AdviserInfo share the CRD system; firm CRD ≠ person CRD.
	const metaCrdRaw =
		input.metadata && typeof (input.metadata as { finraCrd?: unknown }).finraCrd === 'string'
			? String((input.metadata as { finraCrd?: string }).finraCrd || '').trim()
			: '';
	const metaCrd = /^\d{1,10}$/.test(metaCrdRaw) ? metaCrdRaw : '';
	if (metaCrd) {
		const crdHolder = findSameKindFinraCrdHolder(metaCrd, input.profileType, undefined, db);
		if (crdHolder) {
			existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(crdHolder.id) as
				| Record<string, unknown>
				| undefined;
		}
	}

	if (!existing && input.skipDuplicateCheck) {
		slug = allocateUniqueProfileSlug(db, input.profileType, input.slug || cleanName);
	} else if (!existing) {
		existing = db.prepare('SELECT * FROM profiles WHERE slug = ?').get(slug) as
			| Record<string, unknown>
			| undefined;
		if (!existing) {
			// Extra validation check: catch canonical org variants (even if custom slug was passed),
			// strong identifier / Wikipedia URL matches, and date-compatible person/event duplicates.
			const dupHit = findExistingProfileDuplicate(
				{
					name: cleanName,
					profileType: input.profileType,
					startDate: inputStart ?? null,
					endDate: inputEnd ?? null,
					metadata: input.metadata || null,
				},
				db,
			);
			const allowDupReuse =
				dupHit &&
				(ORG_DEDUPE_TYPES.has(input.profileType) ||
					dupHit.matchReason.includes('identifier') ||
					!input.slug);
			if (allowDupReuse && dupHit) {
				existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(dupHit.profile.id) as
					| Record<string, unknown>
					| undefined;
			}
		}
	}

	if (existing) {
		const prevMeta = safeJsonParse<Record<string, unknown>>(existing.metadata_json, {});
		let mergedMeta: Record<string, unknown> = mergeMetadataWithProvenance(
			prevMeta,
			input.metadata || {},
			{
				prefer: 'incoming',
				mergeCorpus: input.sourceCorpus || null,
				keepProfileId: String(existing.id),
			},
		);
		if (input.sourceCorpus) {
			const prevCorpora = Array.isArray(mergedMeta.corpora)
				? (mergedMeta.corpora as unknown[]).map(String)
				: Array.isArray(prevMeta.corpora)
					? (prevMeta.corpora as unknown[]).map(String)
					: [];
			if (!prevCorpora.includes(input.sourceCorpus)) {
				mergedMeta.corpora = [...prevCorpora, input.sourceCorpus];
			} else {
				mergedMeta.corpora = prevCorpora;
			}
		}
		if (String(existing.profile_type) === 'medical_hospital' || input.profileType === 'medical_hospital') {
			if (!mergedMeta.facilityType) {
				const ft = classifyFacilityType(cleanName);
				if (ft) mergedMeta.facilityType = ft;
			}
			if (!mergedMeta.ownershipClass) {
				mergedMeta.ownershipClass = classifyFacilityOwnershipClass(cleanName);
			}
		}
		if (String(existing.profile_type) === 'government' || input.profileType === 'government') {
			if (!mergedMeta.agencyType) {
				const at = classifyAgencyType(cleanName);
				if (at) mergedMeta.agencyType = at;
			}
			if (!mergedMeta.jurisdictionLevel) {
				mergedMeta.jurisdictionLevel = classifyAgencyJurisdictionLevel(cleanName);
			}
		}

		// Preserve pinned status if already pinned unless explicitly overriding to archived
		const nextStatus: ProfileStatus =
			existing.status === 'pinned' && input.status !== 'archived'
				? 'pinned'
				: input.status || (String(existing.status) as ProfileStatus);

		const nextSummary = stripOverviewSourcesSections(
			input.summary && input.summary.trim().length > String(existing.summary || '').trim().length
				? input.summary.trim()
				: String(existing.summary || ''),
		);

		const nextStart =
			inputStart !== undefined
				? inputStart
				: existing.start_date != null
					? String(existing.start_date)
					: null;
		const nextEnd =
			inputEnd !== undefined ? inputEnd : existing.end_date != null ? String(existing.end_date) : null;
		mergedMeta = syncLifeDateMetadata(input.profileType, mergedMeta, nextStart, nextEnd);
		// When collapsing onto an existing same-kind CRD holder, keep that card's display
		// name (imports often send longer legal/stub strings). Incoming name becomes an alias.
		const existingAlreadyHasIncomingCrd =
			Boolean(metaCrd) &&
			(Boolean(
				db
					.prepare(
						`SELECT 1 AS ok FROM profile_identifiers
             WHERE profile_id = ? AND scheme = 'finra_crd' AND value = ? LIMIT 1`,
					)
					.get(String(existing.id), metaCrd) as { ok?: number } | undefined,
			) ||
				String(
					(typeof prevMeta.finraCrd === 'string' && prevMeta.finraCrd.trim()) || '',
				) === metaCrd);
		// Curated display titles (e.g. Title Case vs FINRA ALL-CAPS) win over upsert renames.
		const nameIsLocked =
			prevMeta.nameLocked === true ||
			prevMeta.displayNameCurated === true ||
			prevMeta.nameLocked === 'true' ||
			prevMeta.displayNameCurated === 'true';
		const displayName = nameIsLocked
			? String(existing.name || cleanName)
			: existingAlreadyHasIncomingCrd
				? String(existing.name || cleanName)
				: cleanName.length >= String(existing.name || '').length
					? cleanName
					: String(existing.name);
		const displayNormalized = normalizeText(displayName);
		if (input.profileType === 'historic_event') {
			mergedMeta.datePrecision = datePrecisionFromStartDate(nextStart);
			if (typeof mergedMeta.sourceUrl === 'string' && mergedMeta.sourceUrl.trim()) {
				mergedMeta.sourceUrl = canonicalizeUrl(mergedMeta.sourceUrl);
			}
		}
		if (input.profileType === 'person') {
			mergedMeta = withInferredPersonGender(displayName, mergedMeta);
		}

		db.prepare(
			`UPDATE profiles
       SET name = ?, normalized_name = ?, status = ?, summary = ?,
           start_date = ?, end_date = ?, metadata_json = ?, updated_at = ?
       WHERE id = ?`,
		).run(
			displayName,
			displayNormalized,
			nextStatus,
			nextSummary,
			nextStart,
			nextEnd,
			JSON.stringify(mergedMeta),
			now,
			String(existing.id),
		);

		if (normalizeText(cleanName) !== displayNormalized && !isQuarantinedAliasCandidate(prevMeta, cleanName)) {
			const isShortAcronym = /^[A-Z][A-Z0-9&./-]{1,10}$/.test(cleanName);
			addAlias(
				{
					profileId: String(existing.id),
					alias: cleanName,
					aliasKind: isShortAcronym ? 'acronym' : 'name',
					confidence: 1.0,
					sourceCorpus: input.sourceCorpus || null,
				},
				db,
			);
		}
		indexParenthesizedAcronymAliases(
			String(existing.id),
			String(existing.profile_type) as ProfileType,
			rawName,
			input.sourceCorpus || null,
			db,
		);
		if (shortSplit?.alias) {
			addAlias(
				{
					profileId: String(existing.id),
					alias: shortSplit.alias,
					aliasKind: /^[A-Z][A-Z0-9&./-]{1,14}$/.test(shortSplit.alias) ? 'acronym' : 'name',
					confidence: 1.0,
					sourceCorpus: input.sourceCorpus || null,
				},
				db,
			);
		}

		const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(String(existing.id)) as Record<
			string,
			unknown
		>;
		// Ownership linking runs on create (and after identifier attach / chat upsert),
		// not on every firm update — FINRA sync would otherwise re-scan on each touch.
		const updatedProfile = rowToProfile(updated);
		emitProfileEvent(
			{
				entitySlug: updatedProfile.slug,
				profileId: updatedProfile.id,
				eventType: 'UPDATED',
				versionHash: versionHashFromProfile(updatedProfile),
				createdAt: now,
			},
			db,
		);
		scheduleProfileShadowSync(updatedProfile.id, db);
		return updatedProfile;
	}

	const id = crypto.randomUUID();
	let meta: Record<string, unknown> = { ...(input.metadata || {}) };
	if (input.sourceCorpus) {
		// Keep richer corpora from the caller (e.g. news_rss bucket/feed ids); append sourceCorpus.
		const prevCorpora = Array.isArray(meta.corpora) ? (meta.corpora as unknown[]).map(String) : [];
		meta.corpora = prevCorpora.includes(input.sourceCorpus)
			? prevCorpora
			: [...prevCorpora, input.sourceCorpus];
	}
	const startDate = inputStart ?? null;
	const endDate = inputEnd ?? null;
	meta = syncLifeDateMetadata(input.profileType, meta, startDate, endDate);
	if (input.profileType === 'historic_event') {
		meta.datePrecision = datePrecisionFromStartDate(startDate);
		if (typeof meta.sourceUrl === 'string' && meta.sourceUrl.trim()) {
			meta.sourceUrl = canonicalizeUrl(meta.sourceUrl);
		}
	}
	if (input.profileType === 'person') {
		meta = withInferredPersonGender(cleanName, meta);
	}
	if (input.profileType === 'medical_hospital') {
		if (!meta.facilityType) {
			const ft = classifyFacilityType(cleanName);
			if (ft) meta.facilityType = ft;
		}
		if (!meta.ownershipClass) {
			meta.ownershipClass = classifyFacilityOwnershipClass(cleanName);
		}
	}
	if (input.profileType === 'government') {
		if (!meta.agencyType) {
			const at = classifyAgencyType(cleanName);
			if (at) meta.agencyType = at;
		}
		if (!meta.jurisdictionLevel) {
			meta.jurisdictionLevel = classifyAgencyJurisdictionLevel(cleanName);
		}
	}

	db.prepare(
		`INSERT INTO profiles(
       id, slug, profile_type, name, normalized_name, status, summary,
       start_date, end_date, metadata_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		slug,
		input.profileType,
		cleanName,
		normalizedName,
		input.status || 'active',
		stripOverviewSourcesSections(String(input.summary || '').trim()),
		startDate,
		endDate,
		JSON.stringify(meta),
		now,
		now,
	);

	// Always index canonical name (plus parenthesized acronym + base name for orgs)
	addAlias(
		{
			profileId: id,
			alias: cleanName,
			aliasKind: 'name',
			confidence: 1.0,
			sourceCorpus: input.sourceCorpus || null,
		},
		db,
	);
	indexParenthesizedAcronymAliases(id, input.profileType, rawName, input.sourceCorpus || null, db);
	if (shortSplit?.alias) {
		addAlias(
			{
				profileId: id,
				alias: shortSplit.alias,
				aliasKind: /^[A-Z][A-Z0-9&./-]{1,14}$/.test(shortSplit.alias) ? 'acronym' : 'name',
				confidence: 1.0,
				sourceCorpus: input.sourceCorpus || null,
			},
			db,
		);
	}

	const inserted = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as Record<string, unknown>;
	const createdProfile = rowToProfile(inserted);
	if (createdProfile.profileType === 'firm') {
		try {
			linkFirmOwnershipForProfile(createdProfile.id, db);
		} catch {
			/* ownership linking is best-effort */
		}
	}
	emitProfileEvent(
		{
			entitySlug: createdProfile.slug,
			profileId: createdProfile.id,
			eventType: 'CREATED',
			versionHash: versionHashFromProfile(createdProfile),
			createdAt: now,
		},
		db,
	);
	// New row — drop cached header totals so /profiles stats tick immediately.
	if (!dbOverride) invalidateProfileStatsCache();
	scheduleProfileShadowSync(createdProfile.id, db);
	return createdProfile;
}

/** Allocate `type:slug` unique against profiles.slug, allowing the current row to keep its slug. */
function allocateUniqueProfileSlug(
	db: DatabaseSync,
	profileType: ProfileType,
	nameOrSlug: string,
	excludeProfileId?: string,
): string {
	const base = makeProfileSlug(profileType, nameOrSlug);
	let candidate = base;
	for (let n = 2; n < 80; n += 1) {
		const row = db.prepare('SELECT id FROM profiles WHERE slug = ? LIMIT 1').get(candidate) as
			| { id?: string }
			| undefined;
		if (!row?.id || (excludeProfileId && String(row.id) === excludeProfileId)) {
			return candidate;
		}
		const bare = base.includes(':') ? base.slice(base.indexOf(':') + 1) : base;
		candidate = `${profileType}:${bare}-${n}`;
	}
	const bare = base.includes(':') ? base.slice(base.indexOf(':') + 1) : base;
	return `${profileType}:${bare}-${crypto.randomUUID().slice(0, 8)}`;
}

export type ProfileFieldAuditContext = {
	sourceCorpus?: string | null;
	sourceRecordId?: string | null;
	runId?: string | null;
};

export function appendProfileFieldAudit(
	input: {
		profileId: string;
		fieldPath: string;
		oldValue: unknown;
		newValue: unknown;
		sourceCorpus?: string | null;
		sourceRecordId?: string | null;
		runId?: string | null;
		changedAt?: string;
	},
	dbOverride?: DatabaseSync,
): string {
	const db = dbOverride ?? getProfilesDb();
	const id = crypto.randomUUID();
	const changedAt = input.changedAt || new Date().toISOString();
	db.prepare(
		`INSERT INTO profile_field_audit(
       id, profile_id, field_path, old_value_json, new_value_json,
       source_corpus, source_record_id, run_id, changed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		input.profileId,
		String(input.fieldPath || '').slice(0, 240),
		input.oldValue === undefined ? null : JSON.stringify(input.oldValue),
		input.newValue === undefined ? null : JSON.stringify(input.newValue),
		input.sourceCorpus || null,
		input.sourceRecordId || null,
		input.runId || null,
		changedAt,
	);
	return id;
}

export function listProfileFieldAudit(
	profileId: string,
	opts?: { limit?: number; runId?: string | null },
	dbOverride?: DatabaseSync,
): Array<{
	id: string;
	profileId: string;
	fieldPath: string;
	oldValue: unknown;
	newValue: unknown;
	sourceCorpus: string | null;
	sourceRecordId: string | null;
	runId: string | null;
	changedAt: string;
}> {
	const db = dbOverride ?? getProfilesDb();
	const limit = Math.max(1, Math.min(500, opts?.limit ?? 100));
	const rows = opts?.runId
		? (db
				.prepare(
					`SELECT * FROM profile_field_audit
           WHERE profile_id = ? AND run_id = ?
           ORDER BY changed_at DESC LIMIT ?`,
				)
				.all(profileId, opts.runId, limit) as Array<Record<string, unknown>>)
		: (db
				.prepare(
					`SELECT * FROM profile_field_audit
           WHERE profile_id = ?
           ORDER BY changed_at DESC LIMIT ?`,
				)
				.all(profileId, limit) as Array<Record<string, unknown>>);
	return rows.map((r) => ({
		id: String(r.id),
		profileId: String(r.profile_id),
		fieldPath: String(r.field_path),
		oldValue: safeJsonParse(r.old_value_json, null),
		newValue: safeJsonParse(r.new_value_json, null),
		sourceCorpus: r.source_corpus != null ? String(r.source_corpus) : null,
		sourceRecordId: r.source_record_id != null ? String(r.source_record_id) : null,
		runId: r.run_id != null ? String(r.run_id) : null,
		changedAt: String(r.changed_at),
	}));
}

/**
 * Retention for profile_field_audit on a large store.
 * Keeps the newest `keepPerField` rows per (profile_id, field_path); optionally
 * also drops rows older than `maxAgeDays`. Returns deleted row count.
 */
export function pruneProfileFieldAudit(
	opts?: {
		keepPerField?: number;
		maxAgeDays?: number | null;
		profileId?: string | null;
	},
	dbOverride?: DatabaseSync,
): { deleted: number; keepPerField: number; maxAgeDays: number | null } {
	const db = dbOverride ?? getProfilesDb();
	const keepPerField = Math.max(1, Math.min(200, Math.floor(opts?.keepPerField ?? 25)));
	const maxAgeDays =
		opts?.maxAgeDays == null || Number.isNaN(Number(opts.maxAgeDays))
			? null
			: Math.max(1, Math.floor(Number(opts.maxAgeDays)));
	const profileId = opts?.profileId ? String(opts.profileId) : null;

	let deleted = 0;

	// Drop noop diffs (identical old/new) first — cheap wins during bulk enrich noise.
	const noopSql = profileId
		? `DELETE FROM profile_field_audit
         WHERE profile_id = ?
           AND old_value_json IS NOT NULL
           AND new_value_json IS NOT NULL
           AND old_value_json = new_value_json`
		: `DELETE FROM profile_field_audit
         WHERE old_value_json IS NOT NULL
           AND new_value_json IS NOT NULL
           AND old_value_json = new_value_json`;
	const noopInfo = profileId ? db.prepare(noopSql).run(profileId) : db.prepare(noopSql).run();
	deleted += Number(noopInfo.changes || 0);

	if (maxAgeDays != null) {
		const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();
		const ageSql = profileId
			? `DELETE FROM profile_field_audit WHERE profile_id = ? AND changed_at < ?`
			: `DELETE FROM profile_field_audit WHERE changed_at < ?`;
		const ageInfo = profileId
			? db.prepare(ageSql).run(profileId, cutoff)
			: db.prepare(ageSql).run(cutoff);
		deleted += Number(ageInfo.changes || 0);
	}

	// Keep newest N per (profile_id, field_path) via rowid window.
	const rankSql = profileId
		? `DELETE FROM profile_field_audit
       WHERE profile_id = ?
         AND id IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY profile_id, field_path
                      ORDER BY changed_at DESC, rowid DESC
                    ) AS rn
             FROM profile_field_audit
             WHERE profile_id = ?
           ) ranked
           WHERE rn > ?
         )`
		: `DELETE FROM profile_field_audit
       WHERE id IN (
         SELECT id FROM (
           SELECT id,
                  ROW_NUMBER() OVER (
                    PARTITION BY profile_id, field_path
                    ORDER BY changed_at DESC, rowid DESC
                  ) AS rn
           FROM profile_field_audit
         ) ranked
         WHERE rn > ?
       )`;
	const rankInfo = profileId
		? db.prepare(rankSql).run(profileId, profileId, keepPerField)
		: db.prepare(rankSql).run(keepPerField);
	deleted += Number(rankInfo.changes || 0);

	return { deleted, keepPerField, maxAgeDays };
}

function jsonStableEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null || b == null) return a == null && b == null;
	try {
		return JSON.stringify(a) === JSON.stringify(b);
	} catch {
		return false;
	}
}

export function updateProfileFields(
	idOrSlug: string,
	patch: {
		name?: string;
		profileType?: ProfileType;
		status?: ProfileStatus;
		summary?: string;
		startDate?: string | null;
		endDate?: string | null;
		metadata?: Record<string, unknown>;
	},
	dbOverride?: DatabaseSync,
	audit?: ProfileFieldAuditContext,
): Profile | null {
	const db = dbOverride || getProfilesDb();
	const current = getProfile(idOrSlug, db);
	if (!current) return null;
	// Prefer explicit audit; fall back to enrichProfile / withActiveProfileAudit context.
	const active = getActiveProfileAudit();
	audit = audit
		? {
				sourceCorpus: audit.sourceCorpus ?? active?.sourceCorpus ?? null,
				sourceRecordId: audit.sourceRecordId ?? active?.sourceRecordId ?? null,
				runId: audit.runId ?? active?.runId ?? null,
			}
		: active
			? {
					sourceCorpus: active.sourceCorpus ?? null,
					sourceRecordId: active.sourceRecordId ?? null,
					runId: active.runId ?? null,
				}
			: undefined;

	const patchedName = patch.name != null && patch.name.trim() ? patch.name.trim() : current.name;
	const nextType =
		patch.profileType && PROFILE_TYPES.includes(patch.profileType)
			? patch.profileType
			: current.profileType;
	const nameSplit =
		nextType !== 'person' && nextType !== 'historic_event'
			? splitTrailingShortAliasParenthetical(patchedName)
			: null;
	const nextName = nameSplit?.canonical || patchedName;
	let nextStatus = patch.status || current.status;
	// HoldCo enrich guard: do not demote an active holding company to inactive/archived
	// when it has no direct FINRA CRD but owns ACTIVE operating broker-dealers (≤2 hops),
	// or when operationalStatus is already ACTIVE_HOLDING_OR_UNREGULATED.
	if (
		current.profileType === 'firm' &&
		patch.status != null &&
		(patch.status === 'inactive' || patch.status === 'archived') &&
		current.status === 'active'
	) {
		const incomingMeta = patch.metadata
			? { ...current.metadata, ...patch.metadata }
			: current.metadata;
		const holdCoActive =
			detectFirmActiveHoldingStatus(incomingMeta) ||
			detectFirmActiveHoldingStatus(current.metadata) ||
			firmHasActiveOwnedOperatingScope(current.id, db);
		if (holdCoActive) {
			nextStatus = current.status;
		}
	}
	const nextSummary =
		patch.summary !== undefined
			? stripOverviewSourcesSections(
					scrubInventedExternalLinks(
						restoreInternalProfileMarkdownLinks(String(patch.summary).trim()),
					),
				)
			: current.summary;
	let nextStart =
		patch.startDate !== undefined
			? patch.startDate
				? normalizeIsoDate(String(patch.startDate)).date
				: null
			: current.startDate;
	let nextEnd =
		patch.endDate !== undefined
			? patch.endDate
				? normalizeIsoDate(String(patch.endDate)).date
				: null
			: current.endDate;
	if (nextType === 'historic_event') {
		if (nextStart && isIsoDateAfterLocalToday(nextStart)) {
			throw new Error(
				`Refusing historic_event future startDate (${nextStart}) on ${current.slug || current.id}`,
			);
		}
		if (nextEnd && isIsoDateAfterLocalToday(nextEnd)) {
			nextEnd = nextStart ?? null;
		}
	}
	// Living orgs: never keep endDate === startDate (Ollama/wiki mistaken defunct stamp).
	nextEnd = sanitizeActiveOrgEndDate({
		profileType: nextType,
		status: nextStatus,
		startDate: nextStart,
		endDate: nextEnd,
	});
	const now = new Date().toISOString();
	let nextMeta = patch.metadata
		? mergeMetadataWithProvenance(current.metadata, patch.metadata, {
				prefer: 'incoming',
				mergeCorpus: audit?.sourceCorpus || null,
				mergeSourceRecordId: audit?.sourceRecordId || null,
				keepProfileId: current.id,
				now,
			})
		: { ...current.metadata };
	if (patch.startDate !== undefined || patch.endDate !== undefined) {
		nextMeta = syncLifeDateMetadata(nextType, nextMeta, nextStart, nextEnd);
	}
	if (nextType === 'historic_event') {
		nextMeta.datePrecision = datePrecisionFromStartDate(nextStart);
	}
	if (nextType === 'person') {
		nextMeta = withInferredPersonGender(nextName, nextMeta);
	}

	const nameOrTypeChanged =
		nextName !== current.name || nextType !== current.profileType;
	let nextSlug = current.slug;
	if (nameOrTypeChanged) {
		nextSlug = allocateUniqueProfileSlug(db, nextType, nextName, current.id);
	}

	db.prepare(
		`UPDATE profiles
     SET name = ?, normalized_name = ?, profile_type = ?, status = ?,
         summary = ?, start_date = ?, end_date = ?, metadata_json = ?, slug = ?, updated_at = ?
     WHERE id = ?`,
	).run(
		nextName,
		normalizeText(nextName),
		nextType,
		nextStatus,
		nextSummary,
		nextStart,
		nextEnd,
		JSON.stringify(nextMeta),
		nextSlug,
		now,
		current.id,
	);

	// Append-only field audit for created/changed top-level + metadata keys
	const auditCorpus = audit?.sourceCorpus || null;
	const auditRun = audit?.runId || null;
	const auditSrc = audit?.sourceRecordId || null;
	const recordAudit = (fieldPath: string, oldValue: unknown, newValue: unknown) => {
		if (jsonStableEqual(oldValue, newValue)) return;
		appendProfileFieldAudit(
			{
				profileId: current.id,
				fieldPath,
				oldValue,
				newValue,
				sourceCorpus: auditCorpus,
				sourceRecordId: auditSrc,
				runId: auditRun,
				changedAt: now,
			},
			db,
		);
	};
	if (patch.name !== undefined) recordAudit('name', current.name, nextName);
	if (patch.profileType !== undefined) recordAudit('profileType', current.profileType, nextType);
	if (patch.status !== undefined) recordAudit('status', current.status, nextStatus);
	if (patch.summary !== undefined) recordAudit('summary', current.summary, nextSummary);
	if (patch.startDate !== undefined) recordAudit('startDate', current.startDate, nextStart);
	if (patch.endDate !== undefined) recordAudit('endDate', current.endDate, nextEnd);
	if (patch.metadata) {
		const metaKeys = new Set([
			...Object.keys(patch.metadata),
			...Object.keys(current.metadata),
		]);
		for (const key of metaKeys) {
			if (key === 'fieldSources') continue;
			if (!(key in patch.metadata) && !(key in nextMeta)) continue;
			const oldV = current.metadata[key];
			const newV = nextMeta[key];
			if (key in patch.metadata || !jsonStableEqual(oldV, newV)) {
				recordAudit(`metadata.${key}`, oldV, newV);
			}
		}
	}

	// Keep old slug as alias so /profiles/{type}/{old-slug} still resolves.
	if (nextSlug !== current.slug) {
		addAlias(
			{
				profileId: current.id,
				alias: current.slug,
				aliasKind: 'slug',
				confidence: 1,
				sourceCorpus: 'manual',
			},
			db,
		);
		// Also keep the old bare slug part as a name alias when it differs from the new name.
		const oldBare = current.slug.includes(':')
			? current.slug.slice(current.slug.indexOf(':') + 1).replace(/-/g, ' ')
			: current.slug;
		if (oldBare && normalizeText(oldBare) !== normalizeText(nextName)) {
			addAlias(
				{
					profileId: current.id,
					alias: current.name,
					aliasKind: 'former_name',
					confidence: 0.95,
					sourceCorpus: 'manual',
				},
				db,
			);
		}
	}
	if (nameSplit?.alias) {
		addAlias(
			{
				profileId: current.id,
				alias: nameSplit.alias,
				aliasKind: /^[A-Z][A-Z0-9&./-]{1,14}$/.test(nameSplit.alias) ? 'acronym' : 'name',
				confidence: 1,
				sourceCorpus: audit?.sourceCorpus || 'manual',
			},
			db,
		);
	}

	const out = getProfile(current.id, db);
	if (out) {
		emitProfileEvent(
			{
				entitySlug: out.slug,
				profileId: out.id,
				eventType: 'UPDATED',
				versionHash: versionHashFromProfile(out),
				createdAt: now,
			},
			db,
		);
		scheduleProfileShadowSync(out.id, db);
	}
	return out;
}

export function deleteProfile(idOrSlug: string): boolean {
	const db = getProfilesDb();
	const current = getProfile(idOrSlug, db);
	if (!current) return false;
	const info = db.prepare('DELETE FROM profiles WHERE id = ?').run(current.id);
	if (Number(info.changes || 0) > 0) {
		invalidateProfileStatsCache();
		return true;
	}
	return false;
}

export function getProfile(idOrSlug: string, dbOverride?: DatabaseSync): Profile | null {
	const db = dbOverride ?? getProfilesDb();
	const key = String(idOrSlug || '').trim();
	if (!key) return null;
	const row = db
		.prepare('SELECT * FROM profiles WHERE id = ? OR slug = ? LIMIT 1')
		.get(key, key) as Record<string, unknown> | undefined;
	if (row) return rowToProfile(row);

	// Former slugs kept as alias_kind='slug' after rename (bookmarks / old URLs).
	const viaSlugAlias = db
		.prepare(
			`SELECT p.*
       FROM profile_aliases a
       JOIN profiles p ON p.id = a.profile_id
       WHERE a.alias_kind = 'slug' AND (a.alias = ? OR a.normalized_alias = ?)
       LIMIT 1`,
		)
		.get(key, normalizeText(key)) as Record<string, unknown> | undefined;
	if (viaSlugAlias) return rowToProfile(viaSlugAlias);

	return null;
}

/**
 * True when this firm owns (via owned_by, up to 2 hops) an operating firm with
 * ACTIVE BrokerCheck/IA scope. Used so HoldCos without a direct FINRA CRD still
 * count as active in the UI when their OpCos are live.
 */
export function firmHasActiveOwnedOperatingScope(
	profileId: string,
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const row = db
		.prepare(
			`SELECT 1 AS ok
       WHERE EXISTS (
         SELECT 1
         FROM profile_links mid
         JOIN profiles child ON child.id = mid.from_profile_id
         WHERE mid.to_profile_id = ?
           AND mid.relation_type = 'owned_by'
           AND child.profile_type = 'firm'
           AND (
             upper(COALESCE(json_extract(child.metadata_json, '$.finraBcScope'), '')) = 'ACTIVE'
             OR upper(COALESCE(json_extract(child.metadata_json, '$.finraIaScope'), '')) = 'ACTIVE'
           )
       )
       OR EXISTS (
         SELECT 1
         FROM profile_links mid
         JOIN profile_links leaf
           ON leaf.to_profile_id = mid.from_profile_id
          AND leaf.relation_type = 'owned_by'
         JOIN profiles opco ON opco.id = leaf.from_profile_id
         WHERE mid.to_profile_id = ?
           AND mid.relation_type = 'owned_by'
           AND opco.profile_type = 'firm'
           AND (
             upper(COALESCE(json_extract(opco.metadata_json, '$.finraBcScope'), '')) = 'ACTIVE'
             OR upper(COALESCE(json_extract(opco.metadata_json, '$.finraIaScope'), '')) = 'ACTIVE'
           )
       )`,
		)
		.get(profileId, profileId) as { ok?: number } | undefined;
	return Boolean(row?.ok);
}

/** Batch: firm ids that own an ACTIVE OpCo within 2 owned_by hops. */
export function firmIdsWithActiveOwnedOperatingScope(
	profileIds: string[],
	dbOverride?: DatabaseSync,
): Set<string> {
	const out = new Set<string>();
	const ids = [...new Set(profileIds.map((id) => String(id || '').trim()).filter(Boolean))];
	if (ids.length === 0) return out;
	const db = dbOverride ?? getProfilesDb();
	const chunkSize = 200;
	for (let i = 0; i < ids.length; i += chunkSize) {
		const chunk = ids.slice(i, i + chunkSize);
		const placeholders = chunk.map(() => '?').join(',');
		const direct = db
			.prepare(
				`SELECT DISTINCT mid.to_profile_id AS id
         FROM profile_links mid
         JOIN profiles child ON child.id = mid.from_profile_id
         WHERE mid.relation_type = 'owned_by'
           AND mid.to_profile_id IN (${placeholders})
           AND child.profile_type = 'firm'
           AND (
             upper(COALESCE(json_extract(child.metadata_json, '$.finraBcScope'), '')) = 'ACTIVE'
             OR upper(COALESCE(json_extract(child.metadata_json, '$.finraIaScope'), '')) = 'ACTIVE'
           )`,
			)
			.all(...chunk) as Array<{ id: string }>;
		for (const r of direct) out.add(String(r.id));
		const nested = db
			.prepare(
				`SELECT DISTINCT mid.to_profile_id AS id
         FROM profile_links mid
         JOIN profile_links leaf
           ON leaf.to_profile_id = mid.from_profile_id
          AND leaf.relation_type = 'owned_by'
         JOIN profiles opco ON opco.id = leaf.from_profile_id
         WHERE mid.relation_type = 'owned_by'
           AND mid.to_profile_id IN (${placeholders})
           AND opco.profile_type = 'firm'
           AND (
             upper(COALESCE(json_extract(opco.metadata_json, '$.finraBcScope'), '')) = 'ACTIVE'
             OR upper(COALESCE(json_extract(opco.metadata_json, '$.finraIaScope'), '')) = 'ACTIVE'
           )`,
			)
			.all(...chunk) as Array<{ id: string }>;
		for (const r of nested) out.add(String(r.id));
	}
	return out;
}

function shouldRejectLegalSuffixTwinAlias(
	profileId: string,
	profileName: string,
	alias: string,
	aliasNorm: string,
	db: DatabaseSync,
): boolean {
	if (!differsOnlyByLegalEntitySuffix(alias, profileName)) return false;

	// Exact peer firm already exists under this normalized name (or as its alias).
	const peer = db
		.prepare(
			`SELECT id FROM profiles
       WHERE id != ? AND profile_type = 'firm' AND normalized_name = ?
       LIMIT 1`,
		)
		.get(profileId, aliasNorm) as { id?: string } | undefined;
	if (peer?.id) return true;

	const peerAlias = db
		.prepare(
			`SELECT p.id FROM profiles p
       JOIN profile_aliases a ON a.profile_id = p.id
       WHERE p.id != ? AND p.profile_type = 'firm' AND a.normalized_alias = ?
       LIMIT 1`,
		)
		.get(profileId, aliasNorm) as { id?: string } | undefined;
	if (peerAlias?.id) return true;

	// Immediate ownership neighborhood: do not alias a suffix twin of a linked HoldCo/OpCo.
	const neighbors = db
		.prepare(
			`SELECT p.id, p.name, p.normalized_name
       FROM profiles p
       JOIN profile_links l ON (
         (l.from_profile_id = p.id AND l.to_profile_id = ?)
         OR (l.to_profile_id = p.id AND l.from_profile_id = ?)
       )
       WHERE p.id != ?
         AND p.profile_type = 'firm'
         AND l.relation_type = 'owned_by'`,
		)
		.all(profileId, profileId, profileId) as Array<{
		id: string;
		name: string;
		normalized_name: string;
	}>;
	const aliasBase = normalizeCorporateLegalName(alias);
	for (const n of neighbors) {
		if (n.normalized_name === aliasNorm) return true;
		if (differsOnlyByLegalEntitySuffix(alias, n.name) && normalizeCorporateLegalName(n.name) === aliasBase) {
			return true;
		}
	}
	return false;
}

/**
 * True when two firms are parent/child (≤2 owned_by hops) or siblings under the same
 * parent. Used so Inc./LLC twins and HoldCo↔OpCo neighbors never same_entity_alias-merge.
 */
export function firmsLinkedByOwnership(
	profileIdA: string,
	profileIdB: string,
	dbOverride?: DatabaseSync,
): boolean {
	const a = String(profileIdA || '').trim();
	const b = String(profileIdB || '').trim();
	if (!a || !b || a === b) return false;
	const db = dbOverride ?? getProfilesDb();
	const row = db
		.prepare(
			`SELECT 1 AS ok
       WHERE EXISTS (
         SELECT 1 FROM profile_links
         WHERE relation_type = 'owned_by'
           AND (
             (from_profile_id = ? AND to_profile_id = ?)
             OR (from_profile_id = ? AND to_profile_id = ?)
           )
       )
       OR EXISTS (
         SELECT 1
         FROM profile_links mid
         JOIN profile_links leaf
           ON leaf.to_profile_id = mid.from_profile_id
          AND leaf.relation_type = 'owned_by'
         WHERE mid.relation_type = 'owned_by'
           AND (
             (mid.to_profile_id = ? AND leaf.from_profile_id = ?)
             OR (mid.to_profile_id = ? AND leaf.from_profile_id = ?)
           )
       )
       OR EXISTS (
         SELECT 1
         FROM profile_links l1
         JOIN profile_links l2
           ON l1.to_profile_id = l2.to_profile_id
          AND l2.relation_type = 'owned_by'
         WHERE l1.relation_type = 'owned_by'
           AND l1.from_profile_id = ?
           AND l2.from_profile_id = ?
       )`,
		)
		.get(a, b, b, a, a, b, b, a, a, b) as { ok?: number } | undefined;
	return Boolean(row?.ok);
}

/**
 * Skip same_entity_alias / duplicate-validation between firm pairs that are legal-suffix
 * twins (Inc. vs LLC) or already linked in the ownership neighborhood.
 */
export function shouldSkipFirmAliasAlignment(
	leftName: string,
	rightName: string,
	leftProfileId: string,
	rightProfileId: string,
	dbOverride?: DatabaseSync,
): boolean {
	if (differsOnlyByLegalEntitySuffix(leftName, rightName)) return true;
	if (
		looksLikeBrandSubsidiaryAlias(leftName, rightName) ||
		looksLikeBrandSubsidiaryAlias(rightName, leftName)
	) {
		return true;
	}
	return firmsLinkedByOwnership(leftProfileId, rightProfileId, dbOverride);
}

export function addAlias(
	input: {
		profileId: string;
		alias: string;
		aliasKind?: AliasKind;
		confidence?: number;
		sourceCorpus?: string | null;
		/** ISO YYYY / YYYY-MM / YYYY-MM-DD — inclusive lower bound for name_at_date. */
		validFrom?: string | null;
		/** ISO bound — null means still current. */
		validTo?: string | null;
		/** Chart-oriented kind: legal_name | dba | brand | former_name | ticker */
		nameKind?: string | null;
	},
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	try {
		ensureProfileAliasTemporalColumns(db);
	} catch {
		/* ignore */
	}
	let clean = String(input.alias || '').trim();
	const kind = input.aliasKind || 'name';
	const row = db
		.prepare(`SELECT name, profile_type, normalized_name FROM profiles WHERE id = ?`)
		.get(input.profileId) as
		| { name?: string; profile_type?: string; normalized_name?: string }
		| undefined;
	const preserveRecorderCommaForm =
		kind === 'recorder_variant' || kind === 'deed_party' || kind === 'source_roll_header';
	if (clean && kind !== 'slug' && clean.includes(',') && !preserveRecorderCommaForm) {
		if (row?.profile_type === 'person') {
			clean = formatPersonNameFirstLast(clean);
		}
	}
	const norm = normalizeText(clean);
	if (!clean || norm.length < 2) return false;

	// Case / punctuation / whitespace duplicate of the canonical profile name —
	// never store as alias (legacy rows still filtered in getProfileDetail).
	if (
		isSelfCanonicalAlias({
			alias: clean,
			normalizedAlias: norm,
			aliasKind: kind,
			canonicalName: row?.name,
			normalizedCanonicalName: row?.normalized_name,
		})
	) {
		return false;
	}

	// Suffix-aware blocker: Inc. vs LLC vs L.P. twin when a distinct peer firm exists.
	if (
		row?.profile_type === 'firm' &&
		row.name &&
		kind !== 'slug' &&
		kind !== 'crd' &&
		kind !== 'ticker' &&
		shouldRejectLegalSuffixTwinAlias(input.profileId, row.name, clean, norm, db)
	) {
		return false;
	}

	// Brand + Finance/Indonesia/Securities… is a distinct OpCo, not a parent alias
	// (classic collapse: "Maybank Finance" onto "Maybank" / Malayan Banking Berhad).
	// Explicit nameKind brand_umbrella / curated marketing_name may bypass.
	const nameKindGate = String(input.nameKind || '')
		.trim()
		.toLowerCase();
	const allowBrandUmbrella =
		nameKindGate === 'brand_umbrella' || nameKindGate === 'typo_quarantined';
	if (
		row?.profile_type === 'firm' &&
		row.name &&
		kind !== 'slug' &&
		kind !== 'crd' &&
		kind !== 'ticker' &&
		kind !== 'dba' &&
		!allowBrandUmbrella
	) {
		const brandBases = new Set<string>([row.name]);
		const trading = db
			.prepare(
				`SELECT alias FROM profile_aliases
         WHERE profile_id = ? AND alias_kind IN ('name', 'other_name', 'former_name', 'dba', 'acronym')
           AND lower(coalesce(name_kind, '')) NOT IN ('typo_quarantined')`,
			)
			.all(input.profileId) as Array<{ alias?: string }>;
		for (const t of trading) {
			if (t.alias) brandBases.add(t.alias);
		}
		for (const base of brandBases) {
			if (looksLikeBrandSubsidiaryAlias(base, clean)) return false;
		}
		// Fence: do not inherit a live parent's / child's legal name as an alias
		// unless explicitly tagged brand_umbrella (parent↔sub bleed).
		const parentChildNames = db
			.prepare(
				`
        SELECT p.name AS peer_name
        FROM profile_links pl
        JOIN profiles p ON p.id = CASE
          WHEN pl.from_profile_id = ? THEN pl.to_profile_id
          ELSE pl.from_profile_id
        END
        WHERE pl.relation_type = 'owned_by'
          AND COALESCE(pl.status, '') != 'archived'
          AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
          AND (pl.from_profile_id = ? OR pl.to_profile_id = ?)
          AND p.profile_type = 'firm'
      `,
			)
			.all(input.profileId, input.profileId, input.profileId) as Array<{ peer_name?: string }>;
		for (const peer of parentChildNames) {
			const peerNorm = normalizeText(String(peer.peer_name || ''));
			if (peerNorm && peerNorm === norm) return false;
		}
	}

	const id = crypto.randomUUID();
	const validFrom = input.validFrom != null ? String(input.validFrom).trim() || null : null;
	const validTo = input.validTo != null ? String(input.validTo).trim() || null : null;
	const nameKind = input.nameKind != null ? String(input.nameKind).trim() || null : null;
	const result = db
		.prepare(
			`INSERT OR IGNORE INTO profile_aliases(
       id, profile_id, alias, normalized_alias, alias_kind, confidence, source_corpus,
       valid_from, valid_to, name_kind
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			id,
			input.profileId,
			clean,
			norm,
			input.aliasKind || 'name',
			input.confidence ?? 1.0,
			input.sourceCorpus || null,
			validFrom,
			validTo,
			nameKind,
		);
	if (Number(result.changes || 0) > 0) return true;
	// Idempotent success when the same alias/kind is already present (UI reconnects).
	const existing = db
		.prepare(
			`SELECT id FROM profile_aliases
         WHERE profile_id = ? AND alias_kind = ? AND normalized_alias = ?
         LIMIT 1`,
		)
		.get(input.profileId, input.aliasKind || 'name', norm) as { id?: string } | undefined;
	return Boolean(existing?.id);
}

export type AddIdentifierResult = {
	ok: boolean;
	/** False when the value was empty or the row was skipped as a no-op. */
	skipped?: boolean;
	scheme?: IdentifierScheme;
	remappedFrom?: string;
	error?: string;
};

export function addIdentifier(
	input: {
		profileId: string;
		scheme: IdentifierScheme | string;
		value: string;
		sourceCorpus?: string | null;
	},
	dbOverride?: DatabaseSync,
): AddIdentifierResult {
	const db = dbOverride ?? getProfilesDb();
	const clean = String(input.value || '').trim();
	if (!clean) return { ok: false, skipped: true, error: 'Identifier value is empty' };

	const profileRow = db
		.prepare(`SELECT id, slug, profile_type, metadata_json, start_date, end_date FROM profiles WHERE id = ?`)
		.get(input.profileId) as
		| {
				id: string;
				slug: string;
				profile_type: string;
				metadata_json: string;
				start_date?: string | null;
				end_date?: string | null;
		  }
		| undefined;
	if (!profileRow) {
		return { ok: false, skipped: true, error: 'Profile not found' };
	}

	const resolved = resolveIdentifierSchemeForProfileType(profileRow.profile_type, String(input.scheme || ''));
	if (!resolved.ok) {
		return {
			ok: false,
			error: resolved.error,
			scheme: resolved.scheme as IdentifierScheme | undefined,
		};
	}
	const scheme = resolved.scheme;
	const schemeLower = scheme;
	const remappedFrom =
		'remappedFrom' in resolved && typeof resolved.remappedFrom === 'string'
			? resolved.remappedFrom
			: undefined;
	const digitSchemes = new Set(['finra_crd', 'sec_cik', 'parent_sec_cik', 'irs_ein', 'us_ssn', 'us_itin', 'npi']);

	// Mainland USCC → canonical source_id `cn-uscc:{18}` with mod-31 check.
	let cleanValue = clean;
	const fromUsccAlias =
		remappedFrom === 'cn_uscc' || remappedFrom === 'uscc' || remappedFrom === 'usci';
	if (schemeLower === 'source_id' && (isCnUsccSourceId(clean) || fromUsccAlias)) {
		const encoded = encodeChineseUsccSourceId(clean);
		if (!encoded) {
			return {
				ok: false,
				error: `Invalid Chinese USCC checksum or charset (${stripUsccPrefix(clean)})`,
				scheme,
			};
		}
		cleanValue = encoded;
	}

	const norm = digitSchemes.has(schemeLower)
		? cleanValue.replace(/\D/g, '') || cleanValue.toLowerCase().replace(/\s+/g, '')
		: cleanValue.toLowerCase().replace(/\s+/g, '');

	// Same-kind FINRA/SEC CRD already on another profile → merge content into that holder.
	// skipDuplicateCheck + later addIdentifier was minting Pershing-style twins.
	if (schemeLower === 'finra_crd' && /^\d{1,10}$/.test(clean)) {
		const row = profileRow;
		if (!row) return { ok: false, skipped: true, error: 'Profile not found' };
		const holder = findSameKindFinraCrdHolder(
			clean,
			row.profile_type,
			{ excludeProfileId: input.profileId },
			db,
		);
		if (holder && holder.id !== input.profileId) {
			const mergeKey = `crd:${clean}:${finraCrdKindForProfileType(row.profile_type)}`;
			if (!finraCrdMergeInFlight.has(mergeKey)) {
				finraCrdMergeInFlight.add(mergeKey);
				try {
					const merged = mergeProfiles(holder.id, input.profileId, db);
					const survivorId = merged?.kept.id || holder.id;
					const survivorStill = db.prepare('SELECT id FROM profiles WHERE id = ?').get(survivorId) as
						| { id?: string }
						| undefined;
					if (!survivorStill?.id) {
						return { ok: false, skipped: true, error: 'CRD merge survivor missing', scheme };
					}
					db.prepare(
						`INSERT OR IGNORE INTO profile_identifiers(
               id, profile_id, scheme, value, normalized_value, source_corpus
             ) VALUES (?, ?, ?, ?, ?, ?)`,
					).run(
						crypto.randomUUID(),
						survivorId,
						'finra_crd',
						clean,
						norm,
						input.sourceCorpus || null,
					);
					const survivor = db
						.prepare(`SELECT id, slug, profile_type, metadata_json FROM profiles WHERE id = ?`)
						.get(survivorId) as
						| { id: string; slug: string; profile_type: string; metadata_json: string }
						| undefined;
					if (survivor) {
						let meta: Record<string, unknown> = {};
						try {
							meta = JSON.parse(String(survivor.metadata_json || '{}') || '{}') as Record<
								string,
								unknown
							>;
						} catch {
							meta = {};
						}
						meta.hasFinra = true;
						meta.hasFinraData = true;
						meta.finraCrd = clean;
						const nextType =
							survivor.profile_type === 'person' || survivor.profile_type === 'firm'
								? (survivor.profile_type as ProfileType)
								: ('firm' as ProfileType);
						updateProfileFields(
							survivor.id,
							{
								profileType: nextType,
								metadata: meta,
							},
							db,
						);
					}
				} finally {
					finraCrdMergeInFlight.delete(mergeKey);
				}
				return {
					ok: true,
					scheme,
					...(resolved.remappedFrom ? { remappedFrom: resolved.remappedFrom } : {}),
				};
			}
			// Re-entrant from mergeProfiles identifier transfer — fall through to INSERT.
		}
	}

	let tickerValue = clean;
	let tickerNorm = norm;
	if (schemeLower === 'ticker') {
		let exchangeHint: string | null = null;
		try {
			const meta = JSON.parse(String(profileRow.metadata_json || '{}')) as Record<string, unknown>;
			const ex = meta.exchange ?? meta.listingExchange;
			if (typeof ex === 'string' && ex.trim()) exchangeHint = ex.trim();
		} catch {
			/* ignore */
		}
		tickerValue = canonicalizeTickerIdentifier(clean, exchangeHint) || clean;
		tickerNorm = tickerValue.toLowerCase().replace(/\s+/g, '');
		const incomingKey = tickerListingKey(resolveTickerListing(tickerValue, exchangeHint));
		if (incomingKey) {
			const existing = db
				.prepare(
					`SELECT id, value FROM profile_identifiers
           WHERE profile_id = ? AND lower(scheme) = 'ticker'`,
				)
				.all(input.profileId) as Array<{ id: string; value: string }>;
			for (const existingRow of existing) {
				const existingKey = tickerListingKey(resolveTickerListing(existingRow.value, exchangeHint));
				if (!existingKey || existingKey !== incomingKey) continue;
				const existingFull = tickerIdentifierIsFullyQualified(existingRow.value);
				const incomingFull = tickerIdentifierIsFullyQualified(tickerValue);
				const existingQualified = tickerIdentifierIsQualified(existingRow.value);
				const incomingQualified = tickerIdentifierIsQualified(tickerValue);
				if (existingFull && !incomingFull) {
					// Bare / market:sym when US:NYSE:ARE already present — skip.
					return { ok: true, skipped: true, scheme };
				}
				if (!existingFull && incomingFull) {
					// Upgrade bare or market:sym → country:market:symbol.
					db.prepare(`DELETE FROM profile_identifiers WHERE id = ?`).run(existingRow.id);
					continue;
				}
				if (existingQualified && !incomingQualified) {
					return { ok: true, skipped: true, scheme };
				}
				if (!existingQualified && incomingQualified) {
					db.prepare(`DELETE FROM profile_identifiers WHERE id = ?`).run(existingRow.id);
					continue;
				}
				// Same listing — rewrite to canonical padded form (HKEX 02008 vs 2008).
				if (existingRow.value !== tickerValue) {
					db.prepare(
						`UPDATE profile_identifiers SET value = ?, normalized_value = ? WHERE id = ?`,
					).run(tickerValue, tickerNorm, existingRow.id);
				}
				return { ok: true, skipped: true, scheme };
			}
		}
	}

	// GLOBAL: at most one LinkedIn profile URL (people /in or org company|school|showcase) per card.
	if (schemeLower === 'url' && isPeopleFinderUrl(cleanValue)) {
		// People-finder / data-broker pages are loose identifiers (fraud-prone) — never persist.
		return false;
	}
	if (schemeLower === 'url' && isLinkedInProfileUrl(cleanValue)) {

		let metaForLi: Record<string, unknown> = {};
		try {
			metaForLi = JSON.parse(String(profileRow.metadata_json || '{}') || '{}') as Record<
				string,
				unknown
			>;
		} catch {
			metaForLi = {};
		}
		const existingUrls = (
			db
				.prepare(
					`SELECT value FROM profile_identifiers WHERE profile_id = ? AND lower(scheme) = 'url'`,
				)
				.all(input.profileId) as Array<{ value: string }>
		).map((r) => String(r.value || ''));
		const blockedUrls = Array.isArray(metaForLi.blockedLinkedInUrls)
			? (metaForLi.blockedLinkedInUrls as unknown[]).map((u) => String(u || ''))
			: [];
		const blockedHandles = Array.isArray(metaForLi.rejectLinkedInHandles)
			? (metaForLi.rejectLinkedInHandles as unknown[]).map((h) => String(h || ''))
			: [];
		const gate = wouldViolateSingleLinkedIn(cleanValue, existingUrls, {
			blockedUrls,
			blockedHandles,
		});
		if (gate.violate) {
			return {
				ok: true,
				skipped: true,
				scheme,
				error: gate.reason || 'single_linkedin_per_profile',
			};
		}
		if (String(profileRow.profile_type || '') === 'person') {
			const ageGate = personSkipsCurrentIdentitySources({
				startDate: profileRow.start_date,
				endDate: profileRow.end_date,
				metadata: metaForLi,
			});
			if (ageGate.skip) {
				return {
					ok: true,
					skipped: true,
					scheme,
					error: ageGate.reason === 'deceased' ? 'deceased_skip_linkedin' : 'age_over_60_skip_linkedin',
				};
			}
		}
	}

	const id = crypto.randomUUID();
	db.prepare(
		`INSERT OR IGNORE INTO profile_identifiers(
       id, profile_id, scheme, value, normalized_value, source_corpus
     ) VALUES (?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		input.profileId,
		scheme,
		schemeLower === 'ticker' ? tickerValue : cleanValue,
		schemeLower === 'ticker' ? tickerNorm : norm,
		input.sourceCorpus || null,
	);

	// FINRA CRD belongs only on person (individual) or firm (org) profiles.
	// Always promote metadata.finraCrd so list/header chips and dedupe stay in sync.
	if (schemeLower === 'finra_crd') {
		const row = profileRow;
		let meta: Record<string, unknown> = {};
		try {
			meta = JSON.parse(String(row.metadata_json || '{}') || '{}') as Record<string, unknown>;
		} catch {
			meta = {};
		}
		meta.hasFinra = true;
		meta.hasFinraData = true;
		if (/^\d{1,10}$/.test(clean)) meta.finraCrd = clean;
		if (row.profile_type !== 'person' && row.profile_type !== 'firm') {
			const oldSlug = String(row.slug || '');
			meta.reclassifiedFrom = row.profile_type;
			meta.reclassifyReason = 'Has FINRA CRD — must be firm or person';
			updateProfileFields(
				row.id,
				{
					profileType: 'firm',
					metadata: meta,
				},
				db,
			);
			if (oldSlug) {
				addAlias(
					{
						profileId: row.id,
						alias: oldSlug,
						aliasKind: 'slug',
						sourceCorpus: input.sourceCorpus || 'manual',
					},
					db,
				);
			}
		} else {
			updateProfileFields(row.id, { metadata: meta }, db);
		}
	}

	if (schemeLower === 'parent_sec_cik' || schemeLower === 'sec_cik') {
		try {
			linkFirmOwnershipForProfile(input.profileId, db);
		} catch {
			/* ownership linking is best-effort */
		}
	}

	scheduleProfileShadowSync(input.profileId, db);
	return {
		ok: true,
		scheme,
		...(resolved.remappedFrom ? { remappedFrom: resolved.remappedFrom } : {}),
	};
}

export function deleteAlias(
	input: { id: string; profileId: string },
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const id = String(input.id || '').trim();
	const profileId = String(input.profileId || '').trim();
	if (!id || !profileId) return false;
	const info = db
		.prepare('DELETE FROM profile_aliases WHERE id = ? AND profile_id = ?')
		.run(id, profileId);
	return Number(info.changes || 0) > 0;
}

export function updateAlias(
	input: {
		id: string;
		profileId: string;
		alias?: string;
		aliasKind?: AliasKind;
	},
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const id = String(input.id || '').trim();
	const profileId = String(input.profileId || '').trim();
	if (!id || !profileId) return false;
	const existing = db
		.prepare('SELECT * FROM profile_aliases WHERE id = ? AND profile_id = ?')
		.get(id, profileId) as Record<string, unknown> | undefined;
	if (!existing) return false;

	const nextAlias =
		input.alias != null ? String(input.alias).trim() : String(existing.alias || '');
	const nextNorm = normalizeText(nextAlias);
	if (!nextAlias || nextNorm.length < 2) return false;
	const nextKind = (input.aliasKind || String(existing.alias_kind || 'name')) as AliasKind;
	const profileRow = db
		.prepare(`SELECT name, normalized_name FROM profiles WHERE id = ?`)
		.get(profileId) as { name?: string; normalized_name?: string } | undefined;
	if (
		isSelfCanonicalAlias({
			alias: nextAlias,
			normalizedAlias: nextNorm,
			aliasKind: nextKind,
			canonicalName: profileRow?.name,
			normalizedCanonicalName: profileRow?.normalized_name,
		})
	) {
		return false;
	}

	try {
		db.prepare(
			`UPDATE profile_aliases
       SET alias = ?, normalized_alias = ?, alias_kind = ?
       WHERE id = ? AND profile_id = ?`,
		).run(nextAlias, nextNorm, nextKind, id, profileId);
		return true;
	} catch {
		// Unique (profile_id, normalized_alias, alias_kind) collision
		return false;
	}
}

/**
 * Replace all `other_name` aliases for a profile with the given list.
 * Used by the under-title “other names” editor. Leaves former_name / slug / etc.
 */
export function replaceOtherNames(
	input: { profileId: string; names: string[] },
	dbOverride?: DatabaseSync,
): void {
	const db = dbOverride ?? getProfilesDb();
	const profileId = String(input.profileId || '').trim();
	if (!profileId) return;
	const profile = getProfile(profileId, db);
	const canonical = normalizeText(profile?.name || '');

	db.prepare(
		`DELETE FROM profile_aliases WHERE profile_id = ? AND alias_kind = 'other_name'`,
	).run(profileId);

	const seen = new Set<string>();
	for (const raw of input.names) {
		const clean = String(raw || '')
			.replace(/[\[\]]+/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		const norm = normalizeText(clean);
		if (!clean || norm.length < 2) continue;
		if (canonical && norm === canonical) continue;
		if (seen.has(norm)) continue;
		seen.add(norm);
		addAlias(
			{
				profileId,
				alias: clean,
				aliasKind: 'other_name',
				confidence: 1,
				sourceCorpus: 'manual',
			},
			db,
		);
	}
}

export function deleteIdentifier(
	input: { id: string; profileId: string },
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const id = String(input.id || '').trim();
	const profileId = String(input.profileId || '').trim();
	if (!id || !profileId) return false;
	const info = db
		.prepare('DELETE FROM profile_identifiers WHERE id = ? AND profile_id = ?')
		.run(id, profileId);
	return Number(info.changes || 0) > 0;
}

export function addLocation(
	input: {
		profileId: string;
		raw: string;
		city?: string | null;
		county?: string | null;
		state?: string | null;
		country?: string | null;
		lat?: number | null;
		lon?: number | null;
		role?: LocationRole;
		sourceCorpus?: string | null;
		confirmed?: boolean;
	},
	dbOverride?: DatabaseSync,
): string {
	const db = dbOverride ?? getProfilesDb();
	if (isJunkLocationRaw(input.raw)) return '';
	const norm = normalizeLocationRecord({
		raw: input.raw,
		city: input.city,
		county: input.county,
		state: input.state,
		country: input.country,
	});
	if (isJunkLocationRaw(norm.raw) || isTooGenericLocation(norm)) return norm.geoKey || '';
	const classified = classifyAddressRole(String(norm.raw || input.raw || ''), input.role || 'associated');
	const role = classified.role;
	const raw = norm.raw || norm.geoKey;
	const lat = typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null;
	const lon = typeof input.lon === 'number' && Number.isFinite(input.lon) ? input.lon : null;
	const sourceCorpus = input.sourceCorpus || null;
	const confirmed = input.confirmed ? 1 : 0;
	// Street rows use regional#nk:<norm> so UNIQUE(profile_id, geo_key, role) allows
	// multiple parcels/streets in the same city (318/326/332 Ragland, etc.).
	const regionalKey = norm.geoKey;
	const normKey = buildAddressNormKey({
		raw,
		city: norm.city,
		county: norm.county,
		state: norm.state,
		country: norm.country,
	});
	const storageKey = storageGeoKeyForAddress(regionalKey, normKey);
	const existing = db
		.prepare(
			`SELECT id, raw, confirmed FROM profile_locations
       WHERE profile_id = ? AND geo_key = ? AND role = ?
       LIMIT 1`,
		)
		.get(input.profileId, storageKey, role) as
		| { id?: string; raw?: string; confirmed?: number }
		| undefined;
	if (existing?.id) {
		const oldRaw = String(existing.raw || '');
		const oldHasStreet = /\d/.test(oldRaw);
		const newHasStreet = /\d/.test(raw);
		const shouldUpgrade =
			(newHasStreet && !oldHasStreet) || (!oldHasStreet && !newHasStreet && raw.length > oldRaw.length);
		if (shouldUpgrade || (input.confirmed && !existing.confirmed)) {
			db.prepare(
				`UPDATE profile_locations
         SET raw = CASE WHEN ? THEN ? ELSE raw END,
             city = COALESCE(?, city), county = COALESCE(?, county),
             state = COALESCE(?, state), country = COALESCE(?, country),
             lat = COALESCE(?, lat), lon = COALESCE(?, lon),
             source_corpus = COALESCE(?, source_corpus),
             norm_key = COALESCE(?, norm_key),
             confirmed = CASE WHEN ? THEN 1 ELSE confirmed END
         WHERE id = ?`,
			).run(
				shouldUpgrade ? 1 : 0,
				raw,
				norm.city,
				norm.county,
				norm.state,
				norm.country,
				lat,
				lon,
				sourceCorpus,
				normKey,
				confirmed,
				existing.id,
			);
		}
		return storageKey;
	}
	// Promote a city-only same-role row (no house#) to this street geo_key.
	if (normKey && storageKey !== regionalKey) {
		const cityOnly = db
			.prepare(
				`SELECT id, raw, confirmed FROM profile_locations
         WHERE profile_id = ? AND geo_key = ? AND role = ?
         LIMIT 1`,
			)
			.get(input.profileId, regionalKey, role) as
			| { id?: string; raw?: string; confirmed?: number }
			| undefined;
		if (cityOnly?.id && !/\d/.test(String(cityOnly.raw || ''))) {
			db.prepare(
				`UPDATE profile_locations
         SET raw = ?, geo_key = ?, norm_key = ?,
             city = COALESCE(?, city), county = COALESCE(?, county),
             state = COALESCE(?, state), country = COALESCE(?, country),
             lat = COALESCE(?, lat), lon = COALESCE(?, lon),
             source_corpus = COALESCE(?, source_corpus),
             confirmed = CASE WHEN ? THEN 1 ELSE confirmed END
         WHERE id = ?`,
			).run(
				raw,
				storageKey,
				normKey,
				norm.city,
				norm.county,
				norm.state,
				norm.country,
				lat,
				lon,
				sourceCorpus,
				confirmed,
				cityOnly.id,
			);
			return storageKey;
		}
	}

	// Near-duplicate street+role (different geo_key): e.g. FINRA visualizer HQ without
	// country vs confirmed HQ with ", Ireland". Collapse instead of inserting a twin.
	const nearKey = nearAddressCollapseKey(raw);
	if (nearKey && /\d/.test(raw)) {
		const siblings = db
			.prepare(
				`SELECT id, raw, confirmed, geo_key, city, county, state, country
         FROM profile_locations
         WHERE profile_id = ? AND role = ?`,
			)
			.all(input.profileId, role) as Array<{
			id: string;
			raw?: string;
			confirmed?: number;
			geo_key?: string;
			city?: string | null;
			county?: string | null;
			state?: string | null;
			country?: string | null;
		}>;
		const nearHit = siblings.find((s) => {
			const sRaw = String(s.raw || '');
			if (nearAddressCollapseKey(sRaw) === nearKey) return true;
			return addressesShareBuilding(
				raw,
				sRaw,
				{ city: norm.city, state: norm.state },
				{ city: s.city, state: s.state },
			);
		});
		if (nearHit?.id) {
			const oldRaw = String(nearHit.raw || '');
			const oldConfirmed = Boolean(nearHit.confirmed);
			const newHasCountry = Boolean(norm.country) || /,\s*[A-Za-z][A-Za-z .]+$/.test(raw);
			const oldHasCountry =
				Boolean(nearHit.country) || /,\s*[A-Za-z][A-Za-z .]+$/.test(oldRaw);
			const shouldUpgradeRaw =
				(raw.length > oldRaw.length && (!oldConfirmed || Boolean(input.confirmed))) ||
				(Boolean(input.confirmed) && !oldConfirmed) ||
				(newHasCountry && !oldHasCountry) ||
				(/\d/.test(raw) &&
					raw.split(',').length > oldRaw.split(',').length &&
					addressesShareBuilding(raw, oldRaw, { city: norm.city, state: norm.state }, {
						city: nearHit.city,
						state: nearHit.state,
					}));
			if (shouldUpgradeRaw || (input.confirmed && !oldConfirmed)) {
				db.prepare(
					`UPDATE profile_locations
           SET raw = CASE WHEN ? THEN ? ELSE raw END,
               city = COALESCE(?, city), county = COALESCE(?, county),
               state = COALESCE(?, state), country = COALESCE(?, country),
               lat = COALESCE(?, lat), lon = COALESCE(?, lon),
               source_corpus = COALESCE(?, source_corpus),
               confirmed = CASE WHEN ? THEN 1 ELSE confirmed END
           WHERE id = ?`,
				).run(
					shouldUpgradeRaw ? 1 : 0,
					raw,
					norm.city,
					norm.county,
					norm.state,
					norm.country,
					lat,
					lon,
					sourceCorpus,
					confirmed,
					nearHit.id,
				);
			}
			return String(nearHit.geo_key || norm.geoKey);
		}
	}

	// Cross-role same-building collapse (e.g. residence + associated "Drive Drive" twin).
	// Keep the higher-priority role; upgrade raw to the longer cleaned form.
	if (/\d/.test(raw)) {
		const ROLE_PRI: Record<string, number> = {
			hq: 7,
			residence: 6,
			birthplace: 5,
			primary: 5,
			branch: 4,
			site: 3,
			property_record: 3,
			associated: 1,
			mailing: 0,
			registered_agent: 0,
		};
		const crossSiblings = db
			.prepare(
				`SELECT id, raw, confirmed, geo_key, city, county, state, country, role
         FROM profile_locations
         WHERE profile_id = ?`,
			)
			.all(input.profileId) as Array<{
			id: string;
			raw?: string;
			confirmed?: number;
			geo_key?: string;
			city?: string | null;
			county?: string | null;
			state?: string | null;
			country?: string | null;
			role?: string;
		}>;
		const crossHit = crossSiblings.find((s) =>
			addressesShareBuilding(
				raw,
				String(s.raw || ''),
				{ city: norm.city, state: norm.state },
				{ city: s.city, state: s.state },
			),
		);
		if (crossHit?.id) {
			const oldRaw = String(crossHit.raw || '');
			const preferredRaw = preferLongerAddressRaw(oldRaw, raw);
			const oldPri = ROLE_PRI[String(crossHit.role || '')] || 0;
			const newPri = ROLE_PRI[role] || 0;
			const keepRole = newPri > oldPri ? role : String(crossHit.role || role);
			const shouldBumpRaw = preferredRaw !== oldRaw;
			db.prepare(
				`UPDATE profile_locations
         SET raw = CASE WHEN ? THEN ? ELSE raw END,
             role = ?,
             city = COALESCE(?, city), county = COALESCE(?, county),
             state = COALESCE(?, state), country = COALESCE(?, country),
             lat = COALESCE(?, lat), lon = COALESCE(?, lon),
             source_corpus = COALESCE(?, source_corpus),
             confirmed = CASE WHEN ? THEN 1 ELSE confirmed END
         WHERE id = ?`,
			).run(
				shouldBumpRaw ? 1 : 0,
				preferredRaw,
				keepRole,
				norm.city,
				norm.county,
				norm.state,
				norm.country,
				lat,
				lon,
				sourceCorpus,
				confirmed,
				crossHit.id,
			);
			return String(crossHit.geo_key || norm.geoKey);
		}
	}

	db.prepare(
		`INSERT INTO profile_locations(
       id, profile_id, raw, city, county, state, country, geo_key, lat, lon, role, source_corpus, confirmed, norm_key
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		crypto.randomUUID(),
		input.profileId,
		raw,
		norm.city,
		norm.county,
		norm.state,
		norm.country,
		storageKey,
		lat,
		lon,
		role,
		sourceCorpus,
		confirmed,
		normKey,
	);
	return storageKey;
}

export function updateLocation(
	input: {
		id: string;
		profileId: string;
		raw?: string;
		city?: string | null;
		county?: string | null;
		state?: string | null;
		country?: string | null;
		role?: LocationRole;
		confirmed?: boolean;
	},
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const existing = db
		.prepare('SELECT * FROM profile_locations WHERE id = ? AND profile_id = ?')
		.get(input.id, input.profileId) as Record<string, unknown> | undefined;
	if (!existing) return false;

	const nextRaw = input.raw != null ? String(input.raw).trim() : String(existing.raw || '');
	if (!nextRaw || isJunkLocationRaw(nextRaw)) return false;

	const rawChanged =
		input.raw != null && String(input.raw).trim() !== String(existing.raw || '').trim();
	const norm = normalizeLocationRecord({
		raw: nextRaw,
		city:
			input.city !== undefined
				? input.city
				: rawChanged
					? null
					: existing.city != null
						? String(existing.city)
						: null,
		county:
			input.county !== undefined
				? input.county
				: rawChanged
					? null
					: existing.county != null
						? String(existing.county)
						: null,
		state:
			input.state !== undefined
				? input.state
				: rawChanged
					? null
					: existing.state != null
						? String(existing.state)
						: null,
		country:
			input.country !== undefined
				? input.country
				: rawChanged
					? null
					: existing.country != null
						? String(existing.country)
						: null,
	});
	if (isTooGenericLocation(norm)) return false;

	const role = (input.role || String(existing.role || 'associated')) as LocationRole;
	const raw = norm.raw || norm.geoKey;
	const confirmed =
		input.confirmed !== undefined ? (input.confirmed ? 1 : 0) : Number(existing.confirmed || 0);

	// Role/geo change may collide with UNIQUE(profile_id, geo_key, role).
	const clash = db
		.prepare(
			`SELECT id FROM profile_locations
       WHERE profile_id = ? AND geo_key = ? AND role = ? AND id != ?
       LIMIT 1`,
		)
		.get(input.profileId, norm.geoKey, role, input.id) as { id?: string } | undefined;
	if (clash?.id) {
		// Merge into the existing row: keep the more specific raw, take confirmed OR, delete this row.
		const clashRow = db
			.prepare('SELECT raw, confirmed FROM profile_locations WHERE id = ?')
			.get(clash.id) as { raw?: string; confirmed?: number } | undefined;
		const clashRaw = String(clashRow?.raw || '');
		const preferNew =
			(/\d/.test(raw) && !/\d/.test(clashRaw)) ||
			(!/\d/.test(clashRaw) && !/\d/.test(raw) && raw.length > clashRaw.length);
		db.prepare(
			`UPDATE profile_locations
       SET raw = ?, city = COALESCE(?, city), county = COALESCE(?, county),
           state = COALESCE(?, state), country = COALESCE(?, country),
           confirmed = CASE WHEN ? OR confirmed = 1 THEN 1 ELSE 0 END
       WHERE id = ?`,
		).run(
			preferNew ? raw : clashRaw || raw,
			norm.city,
			norm.county,
			norm.state,
			norm.country,
			confirmed,
			clash.id,
		);
		db.prepare('DELETE FROM profile_locations WHERE id = ?').run(input.id);
		return true;
	}

	db.prepare(
		`UPDATE profile_locations
     SET raw = ?, city = ?, county = ?, state = ?, country = ?,
         geo_key = ?, role = ?, confirmed = ?
     WHERE id = ? AND profile_id = ?`,
	).run(
		raw,
		norm.city,
		norm.county,
		norm.state,
		norm.country,
		norm.geoKey,
		role,
		confirmed,
		input.id,
		input.profileId,
	);
	return true;
}

export function deleteLocation(
	input: { id: string; profileId: string },
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const result = db
		.prepare('DELETE FROM profile_locations WHERE id = ? AND profile_id = ?')
		.run(input.id, input.profileId);
	return Number(result.changes || 0) > 0;
}

export function upsertSourceRecord(
	input: {
		corpus: string;
		sourceRef: string;
		sourceUrl?: string | null;
		title: string;
		publishedDate?: string | null;
		excerpt?: string;
		metadata?: Record<string, unknown>;
	},
	dbOverride?: DatabaseSync,
): string {
	const db = dbOverride ?? getProfilesDb();
	const existing = db
		.prepare('SELECT id FROM source_records WHERE corpus = ? AND source_ref = ?')
		.get(input.corpus, input.sourceRef) as { id?: string } | undefined;
	if (existing?.id) return String(existing.id);

	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO source_records(
       id, corpus, source_ref, source_url, title, published_date, excerpt, metadata_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		input.corpus,
		input.sourceRef,
		input.sourceUrl || null,
		String(input.title || input.sourceRef).slice(0, 400),
		input.publishedDate || null,
		String(input.excerpt || '').slice(0, 1200),
		JSON.stringify(input.metadata || {}),
		now,
	);
	return id;
}

/** Token overlap for year-vs-finer timeline suppression (Fitch-style YYYY vs YYYY-MM-DD clones). */
function timelineClaimTokensOverlap(a: string, b: string): boolean {
	const toks = (s: string) =>
		new Set(
			normalizeText(s)
				.split(/\s+/)
				.filter((t) => t.length >= 3 && !/^\d{4}$/.test(t)),
		);
	const left = toks(a);
	const right = toks(b);
	if (left.size === 0 || right.size === 0) return false;
	let inter = 0;
	for (const t of left) if (right.has(t)) inter += 1;
	const minSize = Math.min(left.size, right.size);
	return inter >= 3 && inter / minSize >= 0.45;
}

export function upsertTimelineEntry(
	input: {
		profileId: string;
		eventDate?: string | null;
		datePrecision?: DatePrecision;
		endDate?: string | null;
		title: string;
		summary?: string;
		angle?: TimelineAngle;
		entryKind?: TimelineEntryKind;
		geoKey?: string | null;
		geoLabel?: string | null;
		confidence?: number;
		sourceCorpus: string;
		sourceRecordId?: string | null;
		metadata?: Record<string, unknown>;
		dedupeHint?: string;
	},
	dbOverride?: DatabaseSync,
): string {
	const sorDb = dbOverride ?? getProfilesDb();
	const deedWrite = isDeedTimelineWrite({
		angle: input.angle,
		sourceCorpus: input.sourceCorpus,
	});
	// Phase 3: land_records land on profiles_deeds.sqlite (ignore SoR dbOverride).
	const db = deedWrite ? getProfilesDeedsDb() : sorDb;
	const parsed = normalizeIsoDate(input.eventDate);
	const eventDate = parsed.date;
	const precision: DatePrecision = input.datePrecision || parsed.precision;
	const cleanTitle = String(input.title || '').trim().slice(0, 400);
	const cleanSummary = String(input.summary || '').slice(0, 2000);

	// Suppress coarse YYYY milestones when a same-year YYYY-MM / YYYY-MM-DD row already
	// exists with high claim overlap (wikipedia year pass vs summary-timeline day pass).
	if (precision === 'year' && eventDate && /^\d{4}$/.test(eventDate)) {
		const finer = db
			.prepare(
				`SELECT id, title, summary, event_date
         FROM timeline_entries
         WHERE profile_id = ?
           AND event_date IS NOT NULL
           AND event_date LIKE ?
           AND length(event_date) > 4
         LIMIT 24`,
			)
			.all(input.profileId, `${eventDate}-%`) as Array<{
			id: string;
			title?: string;
			summary?: string;
			event_date?: string;
		}>;
		const incomingClaim = `${cleanTitle} ${cleanSummary}`;
		for (const row of finer) {
			const existingClaim = `${row.title || ''} ${row.summary || ''}`;
			if (timelineClaimTokensOverlap(incomingClaim, existingClaim)) {
				return String(row.id);
			}
		}
	}

	const dedupeKey = sha256Key([
		input.profileId,
		input.sourceCorpus,
		eventDate || 'nodate',
		input.dedupeHint || cleanTitle,
	]);

	const selectExisting = (target: DatabaseSync) =>
		target
			.prepare(
				`SELECT id, title, summary, metadata_json, source_record_id, source_corpus, angle
         FROM timeline_entries WHERE dedupe_key = ?`,
			)
			.get(dedupeKey) as
			| {
					id?: string;
					title?: string;
					summary?: string;
					metadata_json?: string;
					source_record_id?: string | null;
					source_corpus?: string;
					angle?: string | null;
			  }
			| undefined;

	// Prefer deeds hit; during dual-run, update SoR copy if not yet migrated.
	let existing = selectExisting(db);
	let writeDb = db;
	if (!existing?.id && deedWrite) {
		const sorHit = selectExisting(sorDb);
		if (sorHit?.id) {
			existing = sorHit;
			writeDb = sorDb;
		}
	}

	if (existing?.id) {
		const prevMeta = safeJsonParse<Record<string, unknown>>(existing.metadata_json, {});
		const mergedMeta = mergeTimelineMetadata(prevMeta, input.metadata || {}, {
			existingSourceRecordId: existing.source_record_id ?? null,
			incomingSourceRecordId: input.sourceRecordId || null,
			incomingCorpus: input.sourceCorpus,
		});
		const nextSourceRecordId =
			input.sourceRecordId || existing.source_record_id || null;
		if (
			nextSourceRecordId &&
			existing.source_record_id &&
			nextSourceRecordId !== existing.source_record_id
		) {
			const alts = Array.isArray(mergedMeta.alternateSourceRecordIds)
				? mergedMeta.alternateSourceRecordIds.map(String)
				: [];
			if (!alts.includes(String(existing.source_record_id))) {
				alts.push(String(existing.source_record_id));
			}
			mergedMeta.alternateSourceRecordIds = [...new Set(alts)].slice(0, 16);
		}
		// land_records: prefer structural density (Type/Legal/parties) over length so
		// re-hydrate upgrades "Exact name match" fluff and never downgrades dense rows.
		const isLandRecords =
			input.angle === 'land_records' || String(existing.angle || '') === 'land_records';
		const existingSummary = String(existing.summary || '');
		const nextSummary =
			isLandRecords && cleanSummary
				? preferLandRecordsSummary(cleanSummary, existingSummary)
					? cleanSummary
					: existingSummary
				: cleanSummary.length > existingSummary.length
					? cleanSummary
					: existingSummary;
		const prevTitle = String(existing.title || '');
		const nextTitle =
			isLandRecords && cleanTitle
				? /Parcel Parcel/i.test(prevTitle) || cleanTitle.length >= prevTitle.length
					? cleanTitle
					: prevTitle || cleanTitle
				: cleanTitle;
		writeDb
			.prepare(
				`UPDATE timeline_entries
         SET title = CASE WHEN ? != '' THEN ? ELSE title END,
             summary = ?,
             geo_key = COALESCE(geo_key, ?),
             geo_label = COALESCE(geo_label, ?),
             metadata_json = ?,
             source_record_id = COALESCE(?, source_record_id)
         WHERE id = ?`,
			)
			.run(
				nextTitle,
				nextTitle,
				nextSummary,
				input.geoKey || null,
				input.geoLabel || null,
				JSON.stringify(mergedMeta),
				input.sourceRecordId || null,
				String(existing.id),
			);
		return String(existing.id);
	}

	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO timeline_entries(
       id, dedupe_key, profile_id, event_date, date_precision, end_date,
       title, summary, angle, entry_kind, geo_key, geo_label, confidence,
       source_corpus, source_record_id, metadata_json, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		dedupeKey,
		input.profileId,
		eventDate,
		precision,
		input.endDate || null,
		cleanTitle,
		cleanSummary,
		input.angle || (deedWrite ? 'land_records' : 'general'),
		input.entryKind || 'event',
		input.geoKey || null,
		input.geoLabel || null,
		input.confidence ?? 1.0,
		input.sourceCorpus,
		input.sourceRecordId || null,
		JSON.stringify(input.metadata || {}),
		now,
	);
	return id;
}

export function upsertProfileLink(
	input: {
		fromProfileId: string;
		toProfileId: string;
		relationType: ProfileRelationType;
		roleLabel?: string | null;
		startDate?: string | null;
		endDate?: string | null;
		status?: LinkStatus;
		confidence?: number;
		angle?: TimelineAngle;
		sourceCorpus: string;
		sourceRecordId?: string | null;
		evidenceNote?: string;
		dedupeHint?: string | null;
		tenureStatus?: ProfileLink['tenureStatus'];
		startPrecision?: ProfileLink['startPrecision'];
		endPrecision?: ProfileLink['endPrecision'];
		asOfDate?: string | null;
		tenureVerification?: ProfileLink['tenureVerification'];
		roleClass?: ProfileLink['roleClass'];
	},
	dbOverride?: DatabaseSync,
): string {
	const db = dbOverride ?? getProfilesDb();
	if (input.fromProfileId === input.toProfileId) return '';
	const tenure = coerceTenureFields({
		tenureStatus: input.tenureStatus ?? null,
		startDate: input.startDate ?? null,
		startPrecision: input.startPrecision ?? null,
		endDate: input.endDate ?? null,
		endPrecision: input.endPrecision ?? null,
		asOfDate: input.asOfDate ?? null,
		tenureVerification: input.tenureVerification ?? null,
		roleClass: input.roleClass ?? null,
		roleLabel: input.roleLabel ?? null,
	});
	const dedupeParts = [
		input.fromProfileId,
		input.toProfileId,
		input.relationType,
		input.sourceCorpus,
		input.roleLabel || '',
	];
	if (input.dedupeHint) dedupeParts.push(input.dedupeHint);
	const dedupeKey = sha256Key(dedupeParts);

	const existing = db.prepare('SELECT id FROM profile_links WHERE dedupe_key = ?').get(dedupeKey) as
		| { id?: string }
		| undefined;
	const now = new Date().toISOString();
	if (existing?.id) {
		db.prepare(
			`UPDATE profile_links
       SET confidence = MAX(confidence, ?),
           start_date = COALESCE(?, start_date),
           end_date = COALESCE(?, end_date),
           evidence_note = CASE WHEN length(?) > length(evidence_note) THEN ? ELSE evidence_note END,
           tenure_status = COALESCE(?, tenure_status),
           start_precision = CASE WHEN ? != 'unknown' THEN ? ELSE start_precision END,
           end_precision = CASE WHEN ? != 'unknown' THEN ? ELSE end_precision END,
           as_of_date = COALESCE(?, as_of_date),
           tenure_verification = CASE WHEN ? IS NOT NULL THEN ? ELSE tenure_verification END,
           role_class = COALESCE(?, role_class),
           updated_at = ?
       WHERE id = ?`,
		).run(
			input.confidence ?? defaultConfidenceForRelation(input.relationType),
			tenure.startDate,
			tenure.endDate,
			String(input.evidenceNote || ''),
			String(input.evidenceNote || ''),
			input.tenureStatus ?? null,
			tenure.startPrecision,
			tenure.startPrecision,
			tenure.endPrecision,
			tenure.endPrecision,
			tenure.asOfDate,
			input.tenureVerification ?? null,
			input.tenureVerification ?? null,
			tenure.roleClass,
			now,
			String(existing.id),
		);
		return String(existing.id);
	}

	const id = crypto.randomUUID();
	db.prepare(
		`INSERT INTO profile_links(
       id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label,
       start_date, end_date, status, confidence, angle, source_corpus,
       source_record_id, evidence_note, created_at, updated_at,
       tenure_status, start_precision, end_precision, as_of_date, tenure_verification, role_class
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		dedupeKey,
		input.fromProfileId,
		input.toProfileId,
		input.relationType,
		input.roleLabel || null,
		tenure.startDate,
		tenure.endDate,
		input.status || 'observed',
		input.confidence ?? defaultConfidenceForRelation(input.relationType),
		input.angle || 'general',
		input.sourceCorpus,
		input.sourceRecordId || null,
		String(input.evidenceNote || '').slice(0, 2000),
		now,
		now,
		tenure.tenureStatus,
		tenure.startPrecision,
		tenure.endPrecision,
		tenure.asOfDate,
		tenure.tenureVerification,
		tenure.roleClass,
	);
	// New edges only — updates of existing links stay quiet to limit outbox flood.
	try {
		const slugRows = db
			.prepare(`SELECT id, slug FROM profiles WHERE id IN (?, ?)`)
			.all(input.fromProfileId, input.toProfileId) as Array<{ id?: string; slug?: string }>;
		for (const row of slugRows) {
			const slug = String(row.slug || '').trim();
			if (!slug) continue;
			emitProfileEvent(
				{
					entitySlug: slug,
					profileId: String(row.id || '') || null,
					eventType: 'EDGE_ADDED',
					createdAt: now,
				},
				db,
			);
		}
	} catch {
		/* non-fatal */
	}
	return id;
}

/** Delete a profile_links row. When profileId is set, require the link touch that profile. */
export function deleteProfileLink(
	input: { id: string; profileId?: string | null },
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride ?? getProfilesDb();
	const linkId = String(input.id || '').trim();
	if (!linkId) return false;
	const profileId = input.profileId ? String(input.profileId).trim() : '';
	if (profileId) {
		const result = db
			.prepare(
				`DELETE FROM profile_links
         WHERE id = ?
           AND (from_profile_id = ? OR to_profile_id = ?)`,
			)
			.run(linkId, profileId, profileId);
		return Number(result.changes || 0) > 0;
	}
	const result = db.prepare('DELETE FROM profile_links WHERE id = ?').run(linkId);
	return Number(result.changes || 0) > 0;
}

/**
 * Patch an existing link by id (relation, role, dates, note).
 * Recomputes dedupe_key. When profileId is set, require the link touch that profile.
 */
export function updateProfileLink(
	input: {
		id: string;
		profileId?: string | null;
		relationType?: ProfileRelationType;
		roleLabel?: string | null;
		startDate?: string | null;
		endDate?: string | null;
		evidenceNote?: string | null;
		status?: LinkStatus;
		tenureStatus?: ProfileLink['tenureStatus'];
		startPrecision?: ProfileLink['startPrecision'];
		endPrecision?: ProfileLink['endPrecision'];
		asOfDate?: string | null;
		tenureVerification?: ProfileLink['tenureVerification'];
		roleClass?: ProfileLink['roleClass'];
	},
	dbOverride?: DatabaseSync,
): { ok: true; id: string } | { ok: false; error: string } {
	const db = dbOverride ?? getProfilesDb();
	const linkId = String(input.id || '').trim();
	if (!linkId) return { ok: false, error: 'link id is required' };

	const profileId = input.profileId ? String(input.profileId).trim() : '';
	const row = (
		profileId ?
			db
				.prepare(
					`SELECT id, from_profile_id, to_profile_id, relation_type, role_label,
                  start_date, end_date, status, evidence_note, source_corpus,
                  tenure_status, start_precision, end_precision, as_of_date,
                  tenure_verification, role_class
           FROM profile_links
           WHERE id = ? AND (from_profile_id = ? OR to_profile_id = ?)`,
				)
				.get(linkId, profileId, profileId)
		:	db
				.prepare(
					`SELECT id, from_profile_id, to_profile_id, relation_type, role_label,
                  start_date, end_date, status, evidence_note, source_corpus,
                  tenure_status, start_precision, end_precision, as_of_date,
                  tenure_verification, role_class
           FROM profile_links WHERE id = ?`,
				)
				.get(linkId)
	) as
		| {
				id: string;
				from_profile_id: string;
				to_profile_id: string;
				relation_type: string;
				role_label: string | null;
				start_date: string | null;
				end_date: string | null;
				status: string;
				evidence_note: string;
				source_corpus: string;
				tenure_status: string | null;
				start_precision: string | null;
				end_precision: string | null;
				as_of_date: string | null;
				tenure_verification: string | null;
				role_class: string | null;
		  }
		| undefined;

	if (!row) return { ok: false, error: 'Link not found or does not belong to this profile' };

	const relationType = (input.relationType ?? row.relation_type) as ProfileRelationType;
	const roleLabel =
		input.roleLabel !== undefined ? (input.roleLabel ? String(input.roleLabel).trim() || null : null) : row.role_label;
	const startDate =
		input.startDate !== undefined ? (input.startDate ? String(input.startDate).trim() || null : null) : row.start_date;
	const endDate =
		input.endDate !== undefined ? (input.endDate ? String(input.endDate).trim() || null : null) : row.end_date;
	const evidenceNote =
		input.evidenceNote !== undefined ? String(input.evidenceNote || '').slice(0, 2000) : String(row.evidence_note || '');
	const status = (input.status ?? row.status) as LinkStatus;
	const tenure = coerceTenureFields({
		tenureStatus:
			input.tenureStatus !== undefined ? input.tenureStatus : row.tenure_status,
		startDate,
		startPrecision:
			input.startPrecision !== undefined ? input.startPrecision : row.start_precision,
		endDate,
		endPrecision: input.endPrecision !== undefined ? input.endPrecision : row.end_precision,
		asOfDate: input.asOfDate !== undefined ? input.asOfDate : row.as_of_date,
		tenureVerification:
			input.tenureVerification !== undefined ? input.tenureVerification : row.tenure_verification,
		roleClass: input.roleClass !== undefined ? input.roleClass : row.role_class,
		roleLabel,
	});

	const dedupeKey = sha256Key([
		row.from_profile_id,
		row.to_profile_id,
		relationType,
		row.source_corpus,
		roleLabel || '',
	]);

	const clash = db.prepare('SELECT id FROM profile_links WHERE dedupe_key = ? AND id != ?').get(dedupeKey, linkId) as
		| { id?: string }
		| undefined;
	if (clash?.id) {
		return { ok: false, error: 'Another link already has this relation/role between these profiles' };
	}

	const now = new Date().toISOString();
	db.prepare(
		`UPDATE profile_links
     SET dedupe_key = ?,
         relation_type = ?,
         role_label = ?,
         start_date = ?,
         end_date = ?,
         evidence_note = ?,
         status = ?,
         tenure_status = ?,
         start_precision = ?,
         end_precision = ?,
         as_of_date = ?,
         tenure_verification = ?,
         role_class = ?,
         updated_at = ?
     WHERE id = ?`,
	).run(
		dedupeKey,
		relationType,
		roleLabel,
		tenure.startDate,
		tenure.endDate,
		evidenceNote,
		status,
		tenure.tenureStatus,
		tenure.startPrecision,
		tenure.endPrecision,
		tenure.asOfDate,
		tenure.tenureVerification,
		tenure.roleClass,
		now,
		linkId,
	);

	return { ok: true, id: linkId };
}

export function upsertAlignmentCandidate(
	input: {
		dedupeKey: string;
		alignmentKind: AlignmentKind;
		leftProfileId: string;
		rightProfileId?: string | null;
		score: number;
		cautionTier: CautionTier;
		rationale: string;
		evidence: AlignmentEvidenceItem[];
		/** Initial triage status on insert only; existing confirmed/dismissed rows are preserved. */
		status?: AlignmentStatus;
	},
	dbOverride?: DatabaseSync,
): string | null {
	const db = dbOverride ?? getProfilesDb();
	const now = new Date().toISOString();
	const existing = db
		.prepare('SELECT id, status FROM alignment_candidates WHERE dedupe_key = ?')
		.get(input.dedupeKey) as { id?: string; status?: string } | undefined;

	if (existing?.id) {
		// Preserve dismissed / already-confirmed triage. Allow auto paths to
		// upgrade proposed → confirmed (org CSM) or proposed → dismissed
		// (e.g. building colocation with disjoint FINRA CRDs).
		const prev = String(existing.status || 'proposed') as AlignmentStatus;
		const upgradeToConfirmed =
			input.status === 'confirmed' && prev === 'proposed';
		const upgradeToDismissed =
			input.status === 'dismissed' && prev === 'proposed';
		if (upgradeToConfirmed || upgradeToDismissed) {
			const nextStatus = upgradeToConfirmed ? 'confirmed' : 'dismissed';
			db.prepare(
				`UPDATE alignment_candidates
         SET score = ?, caution_tier = ?, status = ?, rationale = ?, evidence_json = ?, updated_at = ?
         WHERE id = ?`,
			).run(
				Math.max(0, Math.min(1, Number(input.score.toFixed(3)))),
				input.cautionTier,
				nextStatus,
				input.rationale.slice(0, 1000),
				JSON.stringify(input.evidence.slice(0, 16)),
				now,
				String(existing.id),
			);
		} else {
			db.prepare(
				`UPDATE alignment_candidates
         SET score = ?, caution_tier = ?, rationale = ?, evidence_json = ?, updated_at = ?
         WHERE id = ?`,
			).run(
				Math.max(0, Math.min(1, Number(input.score.toFixed(3)))),
				input.cautionTier,
				input.rationale.slice(0, 1000),
				JSON.stringify(input.evidence.slice(0, 16)),
				now,
				String(existing.id),
			);
		}
		return String(existing.id);
	}

	const insertStatus: AlignmentStatus =
		input.status === 'confirmed' || input.status === 'dismissed' ? input.status : 'proposed';
	const rightId = input.rightProfileId || null;
	// Align / enrich can snapshot profile IDs before a same-txn mergeProfiles DELETE.
	// Skip rather than throw so BEGIN IMMEDIATE does not roll back the whole pass.
	const leftExists = Boolean(
		db.prepare('SELECT 1 AS ok FROM profiles WHERE id = ?').get(input.leftProfileId),
	);
	const rightExists = rightId
		? Boolean(db.prepare('SELECT 1 AS ok FROM profiles WHERE id = ?').get(rightId))
		: true;
	if (!leftExists || !rightExists) {
		return null;
	}
	const id = crypto.randomUUID();
	db.prepare(
		`INSERT INTO alignment_candidates(
       id, dedupe_key, alignment_kind, left_profile_id, right_profile_id,
       score, caution_tier, status, rationale, evidence_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		id,
		input.dedupeKey,
		input.alignmentKind,
		input.leftProfileId,
		rightId,
		Math.max(0, Math.min(1, Number(input.score.toFixed(3)))),
		input.cautionTier,
		insertStatus,
		input.rationale.slice(0, 1000),
		JSON.stringify(input.evidence.slice(0, 16)),
		now,
		now,
	);
	return id;
}

/** Mark profile(s) as user-touched so left-panel browse floats them above ingest churn. */
/** Bump metadata.userTouchedAt so the profile floats to the top of the left list. */
export function touchProfilesForUserAction(
	profileIds: Array<string | null | undefined>,
	db?: DatabaseSync,
	atIso?: string,
): void {
	db = db || getProfilesDb();
	const now = atIso || new Date().toISOString();
	const ids = [...new Set(profileIds.map((id) => String(id || '').trim()).filter(Boolean))];
	if (!ids.length) return;
	const select = db.prepare('SELECT metadata_json, slug FROM profiles WHERE id = ?');
	const update = db.prepare(
		`UPDATE profiles SET metadata_json = ?, updated_at = ? WHERE id = ?`,
	);
	for (const pid of ids) {
		const row = select.get(pid) as { metadata_json?: string; slug?: string } | undefined;
		if (!row) continue;
		let meta: Record<string, unknown> = {};
		try {
			meta = JSON.parse(String(row.metadata_json || '{}')) as Record<string, unknown>;
		} catch {
			meta = {};
		}
		meta.userTouchedAt = now;
		update.run(JSON.stringify(meta), now, pid);
		const slug = String(row.slug || '').trim();
		if (slug) {
			emitProfileEvent(
				{
					entitySlug: slug,
					profileId: pid,
					eventType: 'TOUCHED',
					versionHash: `${now}|touch`,
					createdAt: now,
				},
				db,
			);
		}
	}
}

export function updateAlignmentStatus(
	id: string,
	status: AlignmentStatus,
): AlignmentCandidate | null {
	const db = getProfilesDb();
	const now = new Date().toISOString();
	const existing = db
		.prepare(
			`SELECT left_profile_id, right_profile_id FROM alignment_candidates WHERE id = ?`,
		)
		.get(id) as { left_profile_id?: string; right_profile_id?: string | null } | undefined;
	const info = db
		.prepare('UPDATE alignment_candidates SET status = ?, updated_at = ? WHERE id = ?')
		.run(status, now, id);
	if (!Number(info.changes || 0)) return null;

	// Accept (confirmed): bump involved profiles so they rise to the top of the left list.
	if (status === 'confirmed' && existing) {
		touchProfilesForUserAction(
			[existing.left_profile_id, existing.right_profile_id],
			db,
			now,
		);
	}

	const row = db
		.prepare(
			`SELECT ac.*,
              lp.name AS left_name, lp.slug AS left_slug, lp.profile_type AS left_type,
              rp.name AS right_name, rp.slug AS right_slug, rp.profile_type AS right_type
       FROM alignment_candidates ac
       JOIN profiles lp ON lp.id = ac.left_profile_id
       LEFT JOIN profiles rp ON rp.id = ac.right_profile_id
       WHERE ac.id = ?`,
		)
		.get(id) as Record<string, unknown> | undefined;
	return row ? rowToAlignment(row) : null;
}

export type ListProfilesFilter = {
	query?: string;
	profileType?: ProfileType | 'all' | 'actors' | 'narratives';
	/** Filter profiles tagged with a main category label (e.g. firm, education, government, medical_hospital, nonprofit, historic_event) */
	tag?: ProfileType;
	status?: ProfileStatus;
	corpus?: string;
	geo?: string;
	/** Flag / country code (ISO or special: un, eu) matching detected country flags. */
	countryCode?: string;
	/** When true, only profiles with associated land deeds (deeds lane / land_records / deed_profile_links). */
	hasDeeds?: boolean;
	/** Sort mode for Historic Events: 'default' (recently updated/created, matching other tabs) or 'newest' (latest dated event first). */
	sort?: 'default' | 'newest';
	limit?: number;
	offset?: number;
	/** Keyset cursor from a previous page's `nextCursor` (default recency order only); replaces offset. */
	cursor?: string | null;
};

type ListProfilesCursor = { updatedAt: string; name: string; rowid: number };

function encodeListProfilesCursor(c: ListProfilesCursor): string {
	return Buffer.from(JSON.stringify([c.updatedAt, c.name, c.rowid]), 'utf8').toString('base64url');
}

function decodeListProfilesCursor(raw: string | null | undefined): ListProfilesCursor | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8')) as unknown;
		if (!Array.isArray(v) || v.length !== 3) return null;
		const [updatedAt, name, rowid] = v;
		if (typeof updatedAt !== 'string' || typeof name !== 'string' || !Number.isInteger(rowid)) return null;
		return { updatedAt, name, rowid: rowid as number };
	} catch {
		return null;
	}
}

const PEER_SUMMARY_TYPES = new Set(["historic_event", "region", "structure"]);

function prefixUpperBound(prefix: string): string {
	if (!prefix) return '\uffff';
	return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
}

/**
 * Rowids whose normalized_name or any normalized_alias is in `keys`. A LEFT JOIN with
 * `normalized_name IN (…) OR normalized_alias IN (…)` cannot use either index and walks
 * every active profile (~1–4s); the UNION is two index probes (~1ms).
 */
function nameOrAliasRowidSubquery(keys: string[]): { sql: string; params: string[] } {
	const ph = keys.map(() => '?').join(',');
	return {
		sql: `SELECT rowid FROM profiles WHERE normalized_name IN (${ph})
           UNION
           SELECT p2.rowid FROM profile_aliases pa JOIN profiles p2 ON p2.id = pa.profile_id
           WHERE pa.normalized_alias IN (${ph})`,
		params: [...keys, ...keys],
	};
}

/**
 * `normalized_name LIKE` patterns as idx_profiles_norm_name equality / prefix-range probes.
 * LIKE cannot use that index; normalized names are lowercase, so the range is equivalent.
 */
function normalizedNameLikeRowidSubquery(patterns: string[]): { sql: string; params: string[] } {
	const parts: string[] = [];
	const params: string[] = [];
	for (const pat of patterns) {
		const isPrefix = pat.endsWith('%');
		const body = isPrefix ? pat.slice(0, -1) : pat;
		if (/[%_A-Z]/.test(body)) {
			parts.push('SELECT rowid FROM profiles WHERE normalized_name LIKE ?');
			params.push(pat);
		} else if (isPrefix) {
			parts.push('SELECT rowid FROM profiles WHERE normalized_name >= ? AND normalized_name < ?');
			params.push(body, prefixUpperBound(body));
		} else {
			parts.push('SELECT rowid FROM profiles WHERE normalized_name = ?');
			params.push(body);
		}
	}
	return { sql: parts.join(' UNION '), params };
}

const gStats = globalThis as typeof globalThis & {
	__researchProfileStatsCache?: { stats: ProfileStats; softJournalismCount: number; expiresAt: number };
};
const PROFILE_STATS_TTL_MS = 15_000;

export function invalidateProfileStatsCache(): void {
	delete gStats.__researchProfileStatsCache;
}

function getSoftJournalismExcludedCount(db: DatabaseSync): number {
	const hit = gStats.__researchProfileStatsCache;
	if (hit && hit.expiresAt > Date.now()) return hit.softJournalismCount;
	const row = db
		.prepare(
			`SELECT COUNT(*) AS c FROM profiles
       WHERE status = 'archived'
         AND json_extract(metadata_json, '$.newsSkipReason') = 'soft_journalism'`,
		)
		.get() as { c?: number } | undefined;
	return Number(row?.c || 0);
}



const DEED_PROFILE_ID_TEMP_TTL_MS = 60_000;
const DEED_PROFILE_ID_FILE_TTL_MS = 60 * 60_000; // 1h on-disk cache

function deedProfileIdsCachePath(): string {
	return `${getProfilesDeedsDbPath()}.deed-profile-ids.json`;
}

function readDeedProfileIdsFile(): string[] | null {
	try {
		const p = deedProfileIdsCachePath();
		if (!fs.existsSync(p)) return null;
		const st = fs.statSync(p);
		if (Date.now() - st.mtimeMs > DEED_PROFILE_ID_FILE_TTL_MS) return null;
		const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as { ids?: unknown };
		if (!Array.isArray(parsed?.ids)) return null;
		return parsed.ids.map((x) => String(x || '').trim()).filter(Boolean);
	} catch {
		return null;
	}
}

function writeDeedProfileIdsFile(ids: string[]): void {
	try {
		fs.writeFileSync(
			deedProfileIdsCachePath(),
			JSON.stringify({ builtAt: new Date().toISOString(), count: ids.length, ids }),
		);
	} catch {
		/* non-fatal */
	}
}

function collectDeedProfileIds(db: DatabaseSync): string[] {
	const fromFile = readDeedProfileIdsFile();
	if (fromFile?.length) return fromFile;

	const deedsDb = getProfilesDeedsDb();
	const deedIds = deedsDb
		.prepare(`SELECT profile_id AS id FROM timeline_entries GROUP BY profile_id`)
		.all() as Array<{ id?: string }>;
	const linkIds = deedsDb
		.prepare(`SELECT DISTINCT profile_id AS id FROM deed_profile_links`)
		.all() as Array<{ id?: string }>;
	const sorLandIds = db
		.prepare(`SELECT DISTINCT profile_id AS id FROM timeline_entries WHERE angle = 'land_records'`)
		.all() as Array<{ id?: string }>;
	const seen = new Set<string>();
	for (const row of [...deedIds, ...linkIds, ...sorLandIds]) {
		const id = String(row?.id || '').trim();
		if (id) seen.add(id);
	}
	const ids = [...seen];
	writeDeedProfileIdsFile(ids);
	return ids;
}

/**
 * Materialize profile ids that have associated deeds into a TEMP table on the SoR
 * connection. Avoids per-row cross-DB EXISTS scans over multi-million deed timelines.
 */
function ensureDeedProfileIdTempTable(db: DatabaseSync): void {
	const g = globalThis as typeof globalThis & {
		__deedProfileIdTemp?: { expiresAt: number };
	};
	const now = Date.now();
	const fresh = Boolean(g.__deedProfileIdTemp && g.__deedProfileIdTemp.expiresAt > now);
	if (fresh) {
		try {
			db.prepare(`SELECT 1 FROM tmp_deed_profile_ids LIMIT 1`).get();
			return;
		} catch {
			/* TEMP table missing on this connection — rebuild */
		}
	}

	const ids = collectDeedProfileIds(db);
	db.exec(`CREATE TEMP TABLE IF NOT EXISTS tmp_deed_profile_ids (id TEXT PRIMARY KEY)`);
	db.exec(`DELETE FROM tmp_deed_profile_ids`);
	const ins = db.prepare(`INSERT OR IGNORE INTO tmp_deed_profile_ids(id) VALUES (?)`);
	try {
		db.exec(`BEGIN IMMEDIATE`);
		for (const id of ids) ins.run(id);
		db.exec(`COMMIT`);
	} catch (e) {
		try {
			db.exec(`ROLLBACK`);
		} catch {
			/* ignore */
		}
		throw e;
	}
	g.__deedProfileIdTemp = { expiresAt: now + DEED_PROFILE_ID_TEMP_TTL_MS };
}


export function listProfiles(filter: ListProfilesFilter = {}): {
	profiles: Profile[];
	total: number;
	nextCursor: string | null;
} {
	const db = getProfilesDb();
	const limit = Math.max(1, Math.min(200, Math.floor(Number(filter.limit ?? 50))));
	const offset = Math.max(0, Math.floor(Number(filter.offset ?? 0)));

	const where: string[] = [];
	const params: Array<string | number> = [];

	if (filter.profileType && filter.profileType !== 'all') {
		if (filter.profileType === 'actors') {
			where.push(
				`p.profile_type IN ('person','firm','education','nonprofit','medical_hospital','government')`,
			);
		} else if (filter.profileType === 'narratives') {
			where.push(`p.profile_type = 'historic_event'`);
		} else {
			where.push('p.profile_type = ?');
			params.push(filter.profileType);
		}
	}

	if (filter.status) {
		where.push('p.status = ?');
		params.push(filter.status);
	} else {
		// Default search / browse omits archived deed-parser stubs and soft-deleted cards.
		// Pass status=archived (or any explicit status) to include them.
		// Unary + keeps SQLite off idx_profiles_status so ORDER BY updated_at can walk
		// idx_profiles_updated_name and stop at LIMIT (~13ms) instead of sorting ~1.1M rows (~1.5s).
		where.push(`+p.status IN ('active', 'pinned', 'candidate')`);
	}

	// Soft interview/opinion journalism is archived out of historic timelines — never list it.
	// Only needed when querying archived rows; active/pinned/candidate queries already exclude archived.
	if (filter.status === 'archived') {
		where.push(
			`p.id NOT IN (
         SELECT id FROM profiles
         WHERE status = 'archived'
           AND json_extract(metadata_json, '$.newsSkipReason') = 'soft_journalism'
       )`,
		);
	}

	if (filter.tag && PROFILE_TYPES.includes(filter.tag)) {
		where.push(
			`(
         EXISTS (
           SELECT 1 FROM profile_links pl
           JOIN profiles peer ON peer.id = CASE WHEN pl.from_profile_id = p.id THEN pl.to_profile_id ELSE pl.from_profile_id END
           WHERE (pl.from_profile_id = p.id OR pl.to_profile_id = p.id)
             AND peer.profile_type = ?
         )
         OR p.metadata_json LIKE ?
       )`,
		);
		params.push(filter.tag, `%"${filter.tag}"%`);
	}

	if (filter.corpus) {
		where.push(`p.metadata_json LIKE ?`);
		params.push(`%"${filter.corpus.replace(/[%_"]/g, '')}"%`);
	}

	if (filter.geo) {
		const g = normalizeText(filter.geo);
		if (g) {
			where.push(
				`EXISTS (
           SELECT 1 FROM profile_locations pl
           WHERE pl.profile_id = p.id
             AND (lower(pl.raw) LIKE ? OR lower(pl.geo_key) LIKE ? OR lower(COALESCE(pl.city,'')) LIKE ? OR lower(COALESCE(pl.county,'')) LIKE ? OR lower(COALESCE(pl.state,'')) LIKE ?)
         )`,
			);
			const like = `%${g}%`;
			params.push(like, like, like, like, like);
		}
	}

	const q = String(filter.query || '').trim();
	const isBroadCountryUs =
		Boolean(filter.countryCode) && filter.countryCode!.toLowerCase() === 'us' && !q;
	if (filter.countryCode) {
		const hints = getCountryFilterHints(filter.countryCode);
		if (hints) {
			if (isBroadCountryUs) {
				// US accounts for ~90%+ of profiles; EXISTS lets SQLite walk idx_profiles_updated_name
				// in already-sorted order and stop at LIMIT 60 in ~2ms instead of sorting 950K rows.
				const locClauses: string[] = [];
				const locParams: string[] = [];
				for (const c of hints.locationCountries) {
					locClauses.push(`lower(pl.country) = ?`);
					locParams.push(c.toLowerCase());
				}
				for (const prefix of hints.geoPrefixes) {
					const pfx = prefix.toLowerCase();
					locClauses.push(`(pl.geo_key >= ? AND pl.geo_key < ?)`);
					locParams.push(pfx, prefixUpperBound(pfx));
				}
				if (locClauses.length > 0) {
					where.push(
						`EXISTS (SELECT 1 FROM profile_locations pl WHERE pl.profile_id = p.id AND (${locClauses.join(' OR ')}))`,
					);
					params.push(...locParams);
				}
			} else {
				const unionSqls: string[] = [];
				const unionParams: string[] = [];
				for (const c of hints.locationCountries) {
					unionSqls.push(
						`SELECT p2.rowid FROM profile_locations pl JOIN profiles p2 ON p2.id = pl.profile_id WHERE lower(pl.country) = ?`,
					);
					unionParams.push(c.toLowerCase());
				}
				for (const prefix of hints.geoPrefixes) {
					const pfx = prefix.toLowerCase();
					unionSqls.push(
						`SELECT p2.rowid FROM profile_locations pl JOIN profiles p2 ON p2.id = pl.profile_id WHERE pl.geo_key >= ? AND pl.geo_key < ?`,
					);
					unionParams.push(pfx, prefixUpperBound(pfx));
				}
				const ftsTerms = hints.textTerms
					.map((t) => t.trim())
					.filter((t) => t.length >= 4)
					.slice(0, 10)
					.map((t) => `"${t.replace(/"/g, '')}"`);
				if (ftsTerms.length > 0) {
					unionSqls.push(`SELECT rowid FROM profiles_fts WHERE profiles_fts MATCH ?`);
					unionParams.push(ftsTerms.join(' OR '));
				}
				if (unionSqls.length > 0) {
					where.push(`p.rowid IN (${unionSqls.join(' UNION ')})`);
					params.push(...unionParams);
				}
			}
		}
	}

	/** When set, list total can use a cheap FTS count instead of scanning the full candidate UNION. */
	let searchFtsForTotal: string | null = null;
	/** Exact CRD pin from `Name :: CRD# N` / `CRD# N` / bare digits — searched across all finra_crd rows. */
	let searchCrdExact: string | null = null;
	if (q) {
		const crdHint = extractFinraCrdFromSearchQuery(q);
		if (crdHint?.crd) searchCrdExact = crdHint.crd;
		const unionParts: string[] = [];
		const unionParams: string[] = [];
		// Explicit CRD pins (`Name :: CRD# N`, `CRD# N`) search identifiers/metadata only —
		// do not mix name FTS (avoids Wrong Name / Clarke vs Clark noise).
		if (searchCrdExact && crdHint?.explicit) {
			unionParts.push(
				`SELECT p4.rowid FROM profile_identifiers pi4
         JOIN profiles p4 ON p4.id = pi4.profile_id
         WHERE pi4.scheme = 'finra_crd'
           AND (pi4.value = ? OR pi4.normalized_value = ?)`,
			);
			unionParams.push(searchCrdExact, searchCrdExact);
			unionParts.push(
				`SELECT rowid FROM profiles
         WHERE CAST(json_extract(metadata_json, '$.finraCrd') AS TEXT) = ?`,
			);
			unionParams.push(searchCrdExact);
		} else {
			const textQ = q;
			const fts = buildStrictFtsQuery(textQ) || buildSafeFtsQuery(textQ);
			// Proximity (FTS5 NEAR) — local analogue of Google AROUND(X); trims far co-occurrence noise.
			const ftsNear = buildProximityFtsQuery(textQ, 4);
			const normQ = normalizeText(textQ);
			const compactQ = textQ.toLowerCase().replace(/\s+/g, '');
			if (fts && normQ) {
				searchFtsForTotal = fts;
				// Cap FTS candidates via bm25 — unbounded MATCH on common tokens (e.g. "dallas")
				// can return 30k–40k rowids and force a multi-second ranked sort.
				const FTS_CANDIDATE_CAP = 800;
				unionParts.push(
					`SELECT rowid FROM (
						SELECT rowid FROM profiles_fts
						WHERE profiles_fts MATCH ?
						ORDER BY bm25(profiles_fts)
						LIMIT ${FTS_CANDIDATE_CAP}
					)`,
				);
				unionParams.push(fts);
				if (ftsNear && ftsNear !== fts && /^NEAR\(/.test(ftsNear)) {
					unionParts.push(
						`SELECT rowid FROM (
							SELECT rowid FROM profiles_fts
							WHERE profiles_fts MATCH ?
							ORDER BY bm25(profiles_fts)
							LIMIT ${FTS_CANDIDATE_CAP}
						)`,
					);
					unionParams.push(ftsNear);
				}
				// House-number + street searches (e.g. "2136 cannes") — locations are not in
				// profiles_fts, so match profile_locations.raw with an order-preserving LIKE.
				if (/^\d{1,6}[A-Za-z]?\s+[A-Za-z]/.test(textQ.trim())) {
					const addrTokens = textQ
						.toLowerCase()
						.replace(/["'*^(){}[\]:]/g, ' ')
						.split(/[^a-z0-9-]+/)
						.map((t) => t.trim())
						.filter((t) => t.length >= 2)
						.slice(0, 6);
					if (addrTokens.length >= 2) {
						const addrLike = `%${addrTokens.join('%')}%`;
						unionParts.push(
							`SELECT pLoc.rowid FROM profile_locations pl
           JOIN profiles pLoc ON pLoc.id = pl.profile_id
           WHERE lower(pl.raw) LIKE ?`,
						);
						unionParams.push(addrLike);
					}
				}
				unionParts.push(
					`SELECT rowid FROM profiles WHERE normalized_name >= ? AND normalized_name < ?`,
				);
				unionParams.push(normQ, prefixUpperBound(normQ));
				unionParts.push(
					`SELECT p2.rowid FROM profile_aliases pa JOIN profiles p2 ON p2.id = pa.profile_id WHERE pa.normalized_alias >= ? AND pa.normalized_alias < ?`,
				);
				unionParams.push(normQ, prefixUpperBound(normQ));
				if (compactQ) {
					unionParts.push(
						`SELECT p3.rowid FROM profile_identifiers pi JOIN profiles p3 ON p3.id = pi.profile_id WHERE pi.normalized_value >= ? AND pi.normalized_value < ?`,
					);
					unionParams.push(compactQ, prefixUpperBound(compactQ));
				}
			} else if (normQ) {
				unionParts.push(
					`SELECT rowid FROM profiles WHERE normalized_name >= ? AND normalized_name < ?`,
				);
				unionParams.push(normQ, prefixUpperBound(normQ));
			}
			// Bare digits (non-explicit) still exact-match CRDs in addition to FTS/prefix.
			if (searchCrdExact) {
				unionParts.push(
					`SELECT p4.rowid FROM profile_identifiers pi4
           JOIN profiles p4 ON p4.id = pi4.profile_id
           WHERE pi4.scheme = 'finra_crd'
             AND (pi4.value = ? OR pi4.normalized_value = ?)`,
				);
				unionParams.push(searchCrdExact, searchCrdExact);
				unionParts.push(
					`SELECT rowid FROM profiles
           WHERE CAST(json_extract(metadata_json, '$.finraCrd') AS TEXT) = ?`,
				);
				unionParams.push(searchCrdExact);
			}
		}
		if (unionParts.length > 0) {
			where.push(`p.rowid IN (${unionParts.join(' UNION ')})`);
			params.push(...unionParams);
		}
	}

	if (filter.hasDeeds) {
		ensureDeedProfileIdTempTable(db);
		where.push(`p.id IN (SELECT id FROM tmp_deed_profile_ids)`);
	}

	const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
	const isSimpleBrowse =
		!q && !filter.tag && !filter.corpus && !filter.geo && !filter.countryCode && !filter.hasDeeds && !filter.status;
	let total: number;
	if (isSimpleBrowse) {
		const st = getProfileStats();
		const sj = getSoftJournalismExcludedCount(db);
		const pt = filter.profileType || 'all';
		if (pt === 'all') {
			total = Math.max(0, st.totalProfiles - sj);
		} else if (pt === 'actors') {
			total =
				st.byType.person +
				st.byType.firm +
				st.byType.education +
				st.byType.nonprofit +
				st.byType.medical_hospital +
				st.byType.government;
		} else if (pt === 'narratives' || pt === 'historic_event') {
			total = Math.max(0, st.byType.historic_event - sj);
		} else if (pt in st.byType) {
			total = st.byType[pt as ProfileType];
		} else {
			total = Math.max(0, st.totalProfiles - sj);
		}
	} else if (filter.hasDeeds && !q && !filter.tag && !filter.corpus && !filter.geo && !filter.countryCode && !filter.status) {
		const dKey = `${filter.profileType || 'all'}::deeds`;
		const gDd = globalThis as typeof globalThis & {
			__researchDeedsCountCache?: Map<string, { total: number; expiresAt: number }>;
		};
		const dMap = gDd.__researchDeedsCountCache ?? (gDd.__researchDeedsCountCache = new Map());
		const dHit = dMap.get(dKey);
		if (dHit && dHit.expiresAt > Date.now()) {
			total = dHit.total;
		} else {
			const totalRow = db
				.prepare(`SELECT COUNT(*) AS c FROM profiles p ${whereSql}`)
				.get(...params) as { c?: number } | undefined;
			total = Number(totalRow?.c || 0);
			dMap.set(dKey, { total, expiresAt: Date.now() + 60_000 });
		}
	} else if (filter.countryCode && !q && !filter.tag && !filter.corpus && !filter.geo && !filter.status) {
		const cKey = `${filter.profileType || 'all'}::${filter.countryCode.toLowerCase()}`;
		const gCc = globalThis as typeof globalThis & {
			__researchCountryCountCache?: Map<string, { total: number; expiresAt: number }>;
		};
		const cMap = gCc.__researchCountryCountCache ?? (gCc.__researchCountryCountCache = new Map());
		const hit = cMap.get(cKey);
		if (hit && hit.expiresAt > Date.now()) {
			total = hit.total;
		} else {
			const totalRow = db
				.prepare(`SELECT COUNT(*) AS c FROM profiles p ${whereSql}`)
				.get(...params) as { c?: number } | undefined;
			total = Number(totalRow?.c || 0);
			cMap.set(cKey, { total, expiresAt: Date.now() + 60_000 });
		}
	} else if (searchFtsForTotal && !searchCrdExact) {
		// Fast path: FTS hit count (~ms) instead of COUNT over the status-filtered UNION.
		// Skip when a CRD pin is present — exact CRD holders may sit outside the FTS candidate set
		// (e.g. `Wrong Name :: CRD# 2396536`).
		const gFts = globalThis as typeof globalThis & {
			__researchFtsCountCache?: Map<string, { total: number; expiresAt: number }>;
		};
		const ftsMap = gFts.__researchFtsCountCache ?? (gFts.__researchFtsCountCache = new Map());
		const ftsKey = `${filter.profileType || 'all'}::${searchFtsForTotal}`;
		const ftsHit = ftsMap.get(ftsKey);
		if (ftsHit && ftsHit.expiresAt > Date.now()) {
			total = ftsHit.total;
		} else {
			const totalRow = db
				.prepare(`SELECT count(*) AS c FROM profiles_fts WHERE profiles_fts MATCH ?`)
				.get(searchFtsForTotal) as { c?: number } | undefined;
			total = Number(totalRow?.c || 0);
			ftsMap.set(ftsKey, { total, expiresAt: Date.now() + 60_000 });
		}
	} else {
		const totalRow = db
			.prepare(`SELECT COUNT(*) AS c FROM profiles p ${whereSql}`)
			.get(...params) as { c?: number } | undefined;
		total = Number(totalRow?.c || 0);
	}

	// Left-list browse (all columns except History): most recently refreshed/updated profile
	// floats to the top (`p.updated_at DESC, p.name ASC`, backed by covering B-tree indexes).
	// Text search: rank name/alias matches above FTS summary hits, then the same recency keys.
	const orderParams: Array<string | number> = [];
	let orderSql: string;
	const updatedThenName = `p.updated_at DESC, p.name ASC, p.rowid ASC`;
	if (q) {
		// Closest name matches first (exact → prefix → contains). Prefer primary name over
		// alias; among prefix/contains hits, shorter names rank closer. Recency is secondary.
		// Exact FINRA CRD pins (`Name :: CRD# N`) rank above name matches.
		const rankCrd = searchCrdExact || '';
		const crdHintForRank = extractFinraCrdFromSearchQuery(q);
		const nameForRank =
			crdHintForRank?.namePart?.trim() ||
			(crdHintForRank?.explicit ? '' : q);
		const normQ = normalizeText(nameForRank || q);
		const like = `%${normQ}%`;
		const prefix = `${normQ}%`;
		orderSql = `CASE
             WHEN ? != '' AND EXISTS (
               SELECT 1 FROM profile_identifiers pi
               WHERE pi.profile_id = p.id AND pi.scheme = 'finra_crd'
                 AND (pi.value = ? OR pi.normalized_value = ?)
             ) THEN 0
             WHEN ? != '' AND CAST(json_extract(p.metadata_json, '$.finraCrd') AS TEXT) = ? THEN 0
             WHEN p.normalized_name = ? THEN 1
             WHEN EXISTS (
               SELECT 1 FROM profile_aliases pa
               WHERE pa.profile_id = p.id AND pa.normalized_alias = ?
             ) THEN 2
             WHEN p.normalized_name LIKE ? THEN 3
             WHEN EXISTS (
               SELECT 1 FROM profile_aliases pa
               WHERE pa.profile_id = p.id AND pa.normalized_alias LIKE ?
             ) THEN 4
             WHEN p.normalized_name LIKE ? THEN 5
             WHEN EXISTS (
               SELECT 1 FROM profile_aliases pa
               WHERE pa.profile_id = p.id AND pa.normalized_alias LIKE ?
             ) THEN 6
             WHEN lower(p.slug) LIKE ? THEN 7
             WHEN EXISTS (
               SELECT 1 FROM profile_identifiers pi
               WHERE pi.profile_id = p.id AND pi.normalized_value LIKE ?
             ) THEN 8
             ELSE 9
           END ASC,
           length(p.normalized_name) ASC,
           p.name ASC`;
		orderParams.push(
			rankCrd,
			rankCrd,
			rankCrd,
			rankCrd,
			rankCrd,
			normQ,
			normQ,
			prefix,
			prefix,
			like,
			like,
			like,
			`%${(nameForRank || q).toLowerCase().replace(/\s+/g, '')}%`,
		);
	} else if (
		filter.profileType === 'historic_event' ||
		filter.profileType === 'narratives'
	) {
		if (filter.sort === 'newest') {
			// Newest first: latest dated event first; undated last.
			// Same calendar day (common for news_rss pubDate=today): newest ingest / update
			// first so fresh RSS cards float instead of sinking alphabetically by title.
			orderSql = `CASE
             WHEN COALESCE(p.start_date, p.end_date) IS NULL THEN 1
             ELSE 0
           END ASC,
           COALESCE(p.start_date, p.end_date, '') DESC,
           COALESCE(
             json_extract(p.metadata_json, '$.userTouchedAt'),
             json_extract(p.metadata_json, '$.ingestedAt'),
             json_extract(p.metadata_json, '$.timelineSyncedAt'),
             p.created_at,
             ''
           ) DESC,
           datetime(p.updated_at) DESC,
           p.name ASC`;
		} else {
			// Default: same recency order as all other tabs (most recently created/updated first).
			orderSql = updatedThenName;
		}
	} else {
		orderSql = updatedThenName;
	}

	// Keyset only for the recency walk on idx_profiles_updated_name; deep OFFSET re-walks every skipped row.
	const keyset = orderSql === updatedThenName;
	const cursor = keyset ? decodeListProfilesCursor(filter.cursor) : null;
	let rowsWhereSql = whereSql;
	const rowsParams: Array<string | number> = [...params];
	if (cursor) {
		const ks = `p.updated_at <= ? AND (p.updated_at < ? OR p.name > ? OR (p.name = ? AND p.rowid > ?))`;
		rowsWhereSql = whereSql ? `${whereSql} AND ${ks}` : `WHERE ${ks}`;
		rowsParams.push(cursor.updatedAt, cursor.updatedAt, cursor.name, cursor.name, cursor.rowid);
	}

	const rows = db
		.prepare(
			`SELECT p.*, p.rowid AS _rowid,
              (SELECT COUNT(*) FROM profile_aliases pa WHERE pa.profile_id = p.id) AS alias_count,
              ((SELECT COUNT(*) FROM profile_links pl WHERE pl.from_profile_id = p.id) +
               (SELECT COUNT(*) FROM profile_links pl WHERE pl.to_profile_id = p.id)) AS link_count,
              (SELECT COUNT(*) FROM timeline_entries te WHERE te.profile_id = p.id) AS timeline_count,
              ((SELECT COUNT(*) FROM alignment_candidates ac WHERE ac.left_profile_id = p.id) +
               (SELECT COUNT(*) FROM alignment_candidates ac WHERE ac.right_profile_id = p.id)) AS alignment_count,
              (SELECT ploc.raw FROM profile_locations ploc WHERE ploc.profile_id = p.id
               ORDER BY CASE WHEN COALESCE(ploc.confirmed, 0) = 1 THEN 0 ELSE 1 END,
                        CASE WHEN ploc.role = 'residence' AND COALESCE(ploc.confirmed, 0) = 0 THEN 9
                             WHEN ploc.role = 'residence' THEN 0
                             WHEN ploc.role = 'hq' THEN 1
                             WHEN ploc.role = 'branch' THEN 2
                             ELSE 3 END,
                        CASE WHEN ploc.raw GLOB '*[0-9]*' THEN 0 ELSE 1 END,
                        length(ploc.raw) DESC, ploc.raw ASC
               LIMIT 1) AS primary_location,
              (SELECT GROUP_CONCAT(DISTINCT peer.profile_type)
               FROM profile_links pl
               JOIN profiles peer ON peer.id = CASE WHEN pl.from_profile_id = p.id THEN pl.to_profile_id ELSE pl.from_profile_id END
               WHERE (pl.from_profile_id = p.id OR pl.to_profile_id = p.id)
                 AND peer.profile_type != 'person') AS linked_categories
       FROM profiles p
       ${rowsWhereSql}
       ORDER BY
         ${orderSql}
       LIMIT ? OFFSET ?`,
		)
		.all(...rowsParams, ...orderParams, limit, cursor ? 0 : offset) as Array<Record<string, unknown>>;
	const lastRow = rows.length === limit ? rows[rows.length - 1] : undefined;
	const nextCursor =
		keyset && lastRow
			? encodeListProfilesCursor({
					updatedAt: String(lastRow.updated_at ?? ''),
					name: String(lastRow.name ?? ''),
					rowid: Number(lastRow._rowid),
				})
			: null;

	const profiles = rows.map((r) => {
		const prof = rowToProfile(r);
		prof.aliasCount = Number(r.alias_count || 0);
		prof.linkCount = Number(r.link_count || 0);
		prof.timelineCount = Number(r.timeline_count || 0);
		prof.alignmentCount = Number(r.alignment_count || 0);
		prof.corpora = Array.isArray(prof.metadata.corpora)
			? (prof.metadata.corpora as unknown[]).map(String)
			: [];
		prof.primaryLocation =
			r.primary_location != null ? normalizeLocationRecord({ raw: String(r.primary_location) }).raw : null;
		const tagSet = new Set<ProfileType>();
		const exclusiveTags = prof.metadata.categoryTagsExclusive === true;
		// Honor categoryTagsExclusive on list cards too (detail path already does) —
		// otherwise person/structure stubs still paint Firm/Historic Event from peers.
		if (!exclusiveTags && typeof r.linked_categories === 'string' && r.linked_categories.trim()) {
			for (const c of r.linked_categories.split(',')) {
				const t = c.trim() as ProfileType;
				if (PROFILE_TYPES.includes(t) && t !== 'person') tagSet.add(t);
			}
		}
		if (Array.isArray(prof.metadata.categoryTags)) {
			if (exclusiveTags) tagSet.clear();
			for (const c of prof.metadata.categoryTags) {
				const t = String(c) as ProfileType;
				// Allow explicit `person` when exclusive (curated person cards); peer inheritance still skips person.
				if (PROFILE_TYPES.includes(t) && (t !== 'person' || exclusiveTags)) tagSet.add(t);
			}
		}
		prof.categoryTags = [...tagSet];
		return prof;
	});

	// Batch-load locations & identifiers for the returned page so country flags resolve fast with zero N+1 queries
	if (profiles.length > 0) {
		const ids = profiles.map((p) => p.id);
		const placeholders = ids.map(() => '?').join(',');
		const locByPid = new Map<
			string,
			Array<{
				raw: string;
				city: string | null;
				county: string | null;
				state: string | null;
				country: string | null;
				geoKey: string;
				role: string | null;
				confirmed: boolean;
			}>
		>();
		const locRows = db
			.prepare(
				`SELECT profile_id, raw, city, county, state, country, geo_key, role, confirmed
         FROM profile_locations
         WHERE profile_id IN (${placeholders})`,
			)
			.all(...ids) as Array<Record<string, unknown>>;
		for (const lr of locRows) {
			const pid = String(lr.profile_id);
			const list = locByPid.get(pid) || [];
			list.push({
				raw: String(lr.raw || ''),
				city: lr.city != null ? String(lr.city) : null,
				county: lr.county != null ? String(lr.county) : null,
				state: lr.state != null ? String(lr.state) : null,
				country: lr.country != null ? String(lr.country) : null,
				geoKey: String(lr.geo_key || ''),
				role: lr.role != null ? String(lr.role) : null,
				confirmed: Boolean(lr.confirmed),
			});
			locByPid.set(pid, list);
		}

		const idByPid = new Map<string, Array<{ scheme: string; value: string }>>();
		const idRows = db
			.prepare(
				`SELECT profile_id, scheme, value
         FROM profile_identifiers
         WHERE profile_id IN (${placeholders})`,
			)
			.all(...ids) as Array<Record<string, unknown>>;
		for (const ir of idRows) {
			const pid = String(ir.profile_id);
			const list = idByPid.get(pid) || [];
			list.push({ scheme: String(ir.scheme), value: String(ir.value) });
			idByPid.set(pid, list);
		}

		const aliasByPid = new Map<string, string[]>();
		const aliasRows = db
			.prepare(
				`SELECT profile_id, alias
         FROM profile_aliases
         WHERE profile_id IN (${placeholders})
           AND alias_kind IN ('name', 'former_name', 'other_name')`,
			)
			.all(...ids) as Array<Record<string, unknown>>;
		for (const ar of aliasRows) {
			const pid = String(ar.profile_id);
			const list = aliasByPid.get(pid) || [];
			list.push(String(ar.alias || ''));
			aliasByPid.set(pid, list);
		}

		for (const prof of profiles) {
			const idents = idByPid.get(prof.id) || [];
			const locs = locByPid.get(prof.id) || [];
			prof.countryCodes = detectProfileCountryCodes({
				name: prof.name,
				profileType: prof.profileType,
				summary: prof.summary,
				locations: locs,
				identifiers: idents,
				metadata: prof.metadata,
			});
			// Left-list: compact City, ST (omit USA; append ISO when abroad) for all types.
			{
				const best = pickBestLocation(locs);
				prof.primaryLocation = best
					? formatCompactCityStateLocation(best, {
							countryAbbrev: countryToIsoAbbrev(best.country),
						})
					: null;
			}
			if (prof.profileType === 'person' || prof.profileType === 'firm') {
				const metaCrd = String(prof.metadata?.finraCrd || '').trim();
				const identCrd = idents.find((i) => i.scheme.toLowerCase() === 'finra_crd')?.value?.trim() || '';
				const crd = /^\d{1,10}$/.test(metaCrd) ? metaCrd : /^\d{1,10}$/.test(identCrd) ? identCrd : '';
				prof.finraCrd = crd || null;
			}
			if (prof.profileType === 'firm') {
				prof.hasLiveSourceUrl = detectFirmLiveSourceUrl(prof.metadata, idents);
				prof.hasActiveFinraScope = detectFirmActiveFinraOrHoldingScope(prof.metadata);
				prof.hasActiveTicker = detectFirmActiveTicker(prof.metadata, idents);
				prof.hasRecentActivity = detectFirmRecentActivity(prof.metadata, prof.summary);
			}
			const canonNorm = normalizeText(prof.name);
			const seen = new Set<string>([canonNorm]);
			prof.alternateNames = (aliasByPid.get(prof.id) || [])
				.map((a) => {
					const base = a.replace(/[\[\]]+/g, '').replace(/\s+/g, ' ').trim();
					return prof.profileType === 'person' ? formatPersonNameFirstLast(base) : base;
				})
				.filter((raw) => {
					const normK = normalizeText(raw);
					if (!normK || seen.has(normK)) return false;
					seen.add(normK);
					return true;
				})
				.sort((a, b) => b.length - a.length)
				.slice(0, 2);
		}

		// HoldCo activity rollup: firms without own ACTIVE BC/IA still light up when
		// an owned OpCo (≤2 owned_by hops) is FINRA-active.
		const firmIdsNeedingRollup = profiles
			.filter(
				(p) =>
					p.profileType === 'firm' &&
					!p.hasActiveFinraScope &&
					!detectFirmActiveHoldingStatus(p.metadata),
			)
			.map((p) => p.id);
		// Also roll up pure HoldCos that already have ACTIVE_HOLDING so OpCo evidence
		// strengthens hasActiveFinraScope even when operationalStatus is set.
		const holdCoIds = profiles
			.filter((p) => p.profileType === 'firm' && detectFirmActiveHoldingStatus(p.metadata))
			.map((p) => p.id);
		const rollupIds = firmIdsWithActiveOwnedOperatingScope(
			[...new Set([...firmIdsNeedingRollup, ...holdCoIds])],
			db,
		);
		for (const prof of profiles) {
			if (prof.profileType !== 'firm') continue;
			if (rollupIds.has(prof.id) || detectFirmActiveHoldingStatus(prof.metadata)) {
				prof.hasActiveFinraScope = true;
			}
		}
	}

	return { profiles, total, nextCursor };
}

export function getProfileDetail(idOrSlug: string): ProfileDetail | null {
	const db = getProfilesDb();
	const profile = getProfile(idOrSlug, db);
	if (!profile) return null;
	// Hidden soft-journalism cards: treat as not found so direct URLs cannot open them.
	if (String((profile.metadata as Record<string, unknown> | null)?.newsSkipReason || '') === 'soft_journalism') {
		return null;
	}

	const aliasRows = db
		.prepare('SELECT * FROM profile_aliases WHERE profile_id = ? ORDER BY confidence DESC, alias ASC')
		.all(profile.id) as Array<Record<string, unknown>>;
	const aliases: ProfileAlias[] = aliasRows
		.filter(
			(r) =>
				!isSelfCanonicalAlias({
					alias: String(r.alias || ''),
					normalizedAlias: String(r.normalized_alias || ''),
					aliasKind: String(r.alias_kind || 'name'),
					canonicalName: profile.name,
					normalizedCanonicalName: profile.normalizedName,
				}),
		)
		.map((r) => ({
			id: String(r.id),
			profileId: String(r.profile_id),
			alias: String(r.alias),
			normalizedAlias: String(r.normalized_alias),
			aliasKind: String(r.alias_kind || 'name') as AliasKind,
			confidence: Number(r.confidence ?? 1),
			sourceCorpus: r.source_corpus != null ? String(r.source_corpus) : null,
			nameKind: r.name_kind != null ? String(r.name_kind) : null,
			validFrom: r.valid_from != null ? String(r.valid_from) : null,
			validTo: r.valid_to != null ? String(r.valid_to) : null,
		}));

	const identRows = db
		.prepare('SELECT * FROM profile_identifiers WHERE profile_id = ? ORDER BY scheme ASC, value ASC')
		.all(profile.id) as Array<Record<string, unknown>>;
	const identifiers: ProfileIdentifier[] = sortIdentifiersByUrlPreference(
		identRows.map((r) => ({
			id: String(r.id),
			profileId: String(r.profile_id),
			scheme: String(r.scheme) as IdentifierScheme,
			value: String(r.value),
			normalizedValue: String(r.normalized_value),
			sourceCorpus: r.source_corpus != null ? String(r.source_corpus) : null,
		})),
	);
	if (profile.profileType === 'firm') {
		profile.hasLiveSourceUrl = detectFirmLiveSourceUrl(profile.metadata, identifiers);
		profile.hasActiveFinraScope =
			detectFirmActiveFinraOrHoldingScope(profile.metadata) ||
			firmHasActiveOwnedOperatingScope(profile.id, db);
		profile.hasActiveTicker = detectFirmActiveTicker(profile.metadata, identifiers);
		profile.hasRecentActivity = detectFirmRecentActivity(profile.metadata, profile.summary);
	}
	// Surface preferred website in metadata for UI "Website ↗" when missing.
	// Skip news RSS historic events — their url identifiers are article citations.
	// BrokerCheck / AdvisorInfo registry pages are not company websites when a CRD is already on file.
	if (!isNewsRssHistoricProfile(profile.profileType, profile.metadata)) {
		const hasFinraCrd =
			identifiers.some((i) => String(i.scheme || '').toLowerCase() === 'finra_crd' && String(i.value || '').trim()) ||
			(typeof profile.metadata.finraCrd === 'string' && /^\d{1,10}$/.test(profile.metadata.finraCrd.trim()));
		const urlCandidates = identifiers
			.filter((i) => i.scheme === 'url')
			.map((i) => i.value)
			.filter((u) => {
				if (!hasFinraCrd) return true;
				const host = (() => {
					try {
						return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./i, '').toLowerCase();
					} catch {
						return '';
					}
				})();
				if (host === 'brokercheck.finra.org' || host.endsWith('.brokercheck.finra.org')) return false;
				if (host === 'adviserinfo.sec.gov' || host.endsWith('.adviserinfo.sec.gov')) return false;
				return true;
			});
		const metaWebsite =
			typeof profile.metadata.website === 'string' &&
			!isPeopleFinderUrl(profile.metadata.website) &&
			(!hasFinraCrd || !/brokercheck\.finra\.org|adviserinfo\.sec\.gov/i.test(profile.metadata.website))
				? profile.metadata.website
				: null;
		const metaCompanyUrl =
			typeof profile.metadata.companyUrl === 'string' &&
			!isPeopleFinderUrl(profile.metadata.companyUrl) &&
			(!hasFinraCrd || !/brokercheck\.finra\.org|adviserinfo\.sec\.gov/i.test(profile.metadata.companyUrl))
				? profile.metadata.companyUrl
				: null;
		const urlCandidatesClean = urlCandidates.filter((u) => !isPeopleFinderUrl(u));
		const preferredWebsite = pickPreferredWebsiteUrl([metaWebsite, metaCompanyUrl, ...urlCandidatesClean]);
		if (preferredWebsite) {
			if (profile.metadata.website !== preferredWebsite) {
				profile.metadata = { ...profile.metadata, website: preferredWebsite };
			}
			if (!profile.metadata.companyUrl) {
				profile.metadata = { ...profile.metadata, companyUrl: preferredWebsite };
			}
		} else if (
			(typeof profile.metadata.website === 'string' &&
				(isPeopleFinderUrl(profile.metadata.website) ||
					(hasFinraCrd && /brokercheck\.finra\.org|adviserinfo\.sec\.gov/i.test(profile.metadata.website)))) ||
			(typeof profile.metadata.companyUrl === 'string' &&
				(isPeopleFinderUrl(profile.metadata.companyUrl) ||
					(hasFinraCrd && /brokercheck\.finra\.org|adviserinfo\.sec\.gov/i.test(profile.metadata.companyUrl))))
		) {
			const nextMeta = { ...profile.metadata };
			delete nextMeta.website;
			delete nextMeta.companyUrl;
			profile.metadata = nextMeta;
		}
	} else if (profile.metadata.website || profile.metadata.companyUrl) {
		// Drop stale article URLs promoted earlier so Sources & Identifiers stays domain-only.
		const nextMeta = { ...profile.metadata };
		delete nextMeta.website;
		delete nextMeta.companyUrl;
		profile.metadata = nextMeta;
	}

	const locRows = db
		.prepare('SELECT * FROM profile_locations WHERE profile_id = ? ORDER BY role ASC, raw ASC')
		.all(profile.id) as Array<Record<string, unknown>>;
	const rawLocations: ProfileLocation[] = locRows.map((r) => ({
		id: String(r.id),
		profileId: String(r.profile_id),
		raw: String(r.raw),
		city: r.city != null ? String(r.city) : null,
		county: r.county != null ? String(r.county) : null,
		state: r.state != null ? String(r.state) : null,
		country: r.country != null ? String(r.country) : null,
		geoKey: String(r.geo_key),
		lat: r.lat != null ? Number(r.lat) : null,
		lon: r.lon != null ? Number(r.lon) : null,
		role: String(r.role || 'associated') as LocationRole,
		sourceCorpus: r.source_corpus != null ? String(r.source_corpus) : null,
		confirmed: Boolean(r.confirmed),
	}));
	const locations: ProfileLocation[] = deduplicateLocations(rawLocations);

	const LINK_DETAIL_LIMIT = 2000;
	const linkRows = db
		.prepare(
			`SELECT pl.*,
              fp.name AS from_name, fp.slug AS from_slug, fp.profile_type AS from_type,
              tp.name AS to_name, tp.slug AS to_slug, tp.profile_type AS to_type
       FROM profile_links pl
       JOIN profiles fp ON fp.id = pl.from_profile_id
       JOIN profiles tp ON tp.id = pl.to_profile_id
       WHERE (pl.from_profile_id = ? OR pl.to_profile_id = ?)
         AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded')
       ORDER BY
         /* Prefer structural/officer edges over registered_at flood on mega-firms (LINK_DETAIL_LIMIT). */
         CASE pl.relation_type
           WHEN 'owned_by' THEN 0
           WHEN 'business_tie' THEN 1
           WHEN 'employed_by' THEN 2
           WHEN 'family_or_associate' THEN 3
           WHEN 'affiliated_with' THEN 4
           WHEN 'registered_at' THEN 9
           ELSE 5
         END ASC,
         CASE WHEN COALESCE(pl.start_date, pl.end_date) IS NOT NULL THEN 0 ELSE 1 END ASC,
         COALESCE(pl.start_date, pl.end_date, '') DESC,
         CASE
           WHEN LOWER(COALESCE(pl.role_label, '')) LIKE '%current%'
             OR LOWER(COALESCE(pl.evidence_note, '')) LIKE '%status=current%' THEN 0
           WHEN LOWER(COALESCE(pl.role_label, '')) LIKE '%previous%'
             OR LOWER(COALESCE(pl.role_label, '')) LIKE '%former%'
             OR LOWER(COALESCE(pl.evidence_note, '')) LIKE '%status=previous%' THEN 2
           ELSE 1
         END ASC,
         pl.confidence DESC,
         pl.created_at DESC
       LIMIT ${LINK_DETAIL_LIMIT}`,
		)
		.all(profile.id, profile.id) as Array<Record<string, unknown>>;
	const links = linkRows.map(rowToLink);
	const rawLinkTotal =
		linkRows.length >= LINK_DETAIL_LIMIT
			? Number(
					(
						db
							.prepare('SELECT COUNT(*) AS c FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ?')
							.get(profile.id, profile.id) as { c?: number }
					)?.c || linkRows.length,
				)
			: linkRows.length;

	const alignRows = db
		.prepare(
			`SELECT ac.*,
              lp.name AS left_name, lp.slug AS left_slug, lp.profile_type AS left_type,
              rp.name AS right_name, rp.slug AS right_slug, rp.profile_type AS right_type
       FROM alignment_candidates ac
       JOIN profiles lp ON lp.id = ac.left_profile_id
       LEFT JOIN profiles rp ON rp.id = ac.right_profile_id
       WHERE ac.left_profile_id = ? OR ac.right_profile_id = ?
       ORDER BY
         CASE ac.status WHEN 'confirmed' THEN 0 WHEN 'proposed' THEN 1 ELSE 2 END,
         ac.score DESC
       LIMIT 100`,
		)
		.all(profile.id, profile.id) as Array<Record<string, unknown>>;
	const alignments = alignRows.map(rowToAlignment);

	// Overview recent strip: keep non-land milestones (land_records live on deeds lane / Timeline tab).
	const timelineRows = db
		.prepare(
			`SELECT te.*, sr.source_url, sr.source_ref
       FROM timeline_entries te
       LEFT JOIN source_records sr ON sr.id = te.source_record_id
       WHERE te.profile_id = ?
         AND te.angle != 'land_records'
       ORDER BY te.event_date IS NULL ASC, te.event_date DESC, te.created_at DESC
       LIMIT 50`,
		)
		.all(profile.id) as Array<Record<string, unknown>>;
	const recentTimeline = timelineRows.map(rowToTimeline);

	const sorTimelineTotal = Number(
		(
			db
				.prepare(
					`SELECT COUNT(*) AS c FROM timeline_entries
           WHERE profile_id = ? AND angle != 'land_records'`,
				)
				.get(profile.id) as { c?: number }
		)?.c || 0,
	);
	const sorLandStill = Number(
		(
			db
				.prepare(
					`SELECT COUNT(*) AS c FROM timeline_entries
           WHERE profile_id = ? AND angle = 'land_records'`,
				)
				.get(profile.id) as { c?: number }
		)?.c || 0,
	);
	let deedsLand = 0;
	try {
		deedsLand = Number(
			(
				getProfilesDeedsDb()
					.prepare(
						`SELECT COUNT(*) AS c FROM timeline_entries
             WHERE profile_id = ? AND angle = 'land_records'`,
					)
					.get(profile.id) as { c?: number }
			)?.c || 0,
		);
	} catch {
		deedsLand = 0;
	}
	const timelineTotal = sorTimelineTotal + sorLandStill + deedsLand;
	// "Possible Alignments" badge = open proposals only (exclude dismissed / already-confirmed).
	const alignTotal = Number(
		(
			db
				.prepare(
					`SELECT COUNT(*) AS c FROM alignment_candidates
           WHERE (left_profile_id = ? OR right_profile_id = ?)
             AND status = 'proposed'`,
				)
				.get(profile.id, profile.id) as { c?: number }
		)?.c || 0,
	);

	profile.corpora = Array.isArray(profile.metadata.corpora)
		? (profile.metadata.corpora as unknown[]).map(String)
		: [];
	// Prefer digit-bearing street HQ over country/city-only rows (same rule as listProfiles SQL)
	profile.primaryLocation = pickBestFullAddress(locations) || locations[0]?.raw || null;

	// Category chips: own type + optional metadata. Peer inheritance used to leak
	// Historic Event / Region / Government onto firm cards via mentioned_in news edges
	// and corridor/AFGSC links (Northrop Grumman). Skip narrative/context relations and
	// non-org peer types; honor metadata.categoryTagsExclusive for curated Firm-only cards.
	const tagSet = new Set<ProfileType>();
	const ownType = profile.profileType;
	if (ownType && ownType !== 'person' && PROFILE_TYPES.includes(ownType)) {
		tagSet.add(ownType);
	}
	const exclusiveTags = profile.metadata.categoryTagsExclusive === true;
	const skipPeerRels = new Set<string>(['mentioned_in', 'participated_in']);
	const skipPeerTypes = new Set<string>(['historic_event', 'region', 'structure']);
	if (!exclusiveTags) {
		for (const l of links) {
			const rel = String(l.relationType || '');
			if (skipPeerRels.has(rel)) continue;
			const peerType = l.fromProfileId === profile.id ? l.toType : l.fromType;
			if (!peerType || peerType === 'person' || skipPeerTypes.has(peerType)) continue;
			if (PROFILE_TYPES.includes(peerType)) tagSet.add(peerType);
		}
	}
	if (Array.isArray(profile.metadata.categoryTags)) {
		if (exclusiveTags) tagSet.clear();
		for (const raw of profile.metadata.categoryTags) {
			const t = String(raw) as ProfileType;
			// Allow explicit `person` when exclusive (curated person cards); peer inheritance still skips person.
			if (PROFILE_TYPES.includes(t) && (t !== 'person' || exclusiveTags)) tagSet.add(t);
		}
	}
	const categoryTags = [...tagSet];
	profile.categoryTags = categoryTags;

	// Build structured employment history for person profiles from org links
	const EMPLOYMENT_RELS = new Set<ProfileRelationType>([
		'employed_by',
		'registered_at',
		'alumni_or_faculty',
		'affiliated_with',
		'business_tie',
	]);
	const ORG_TYPES = new Set<ProfileType>([
		'firm',
		'education',
		'nonprofit',
		'medical_hospital',
		'government',
	]);

	const REL_PRIORITY: Record<string, number> = new Proxy(
		{} as Record<string, number>,
		{
			get: (_t, prop: string) => relationPriority(prop as ProfileRelationType),
		},
	);

	function mergeRoleLabels(existingRole: string | null, incomingRole: string | null): string | null {
		const rawParts = [existingRole, incomingRole]
			.filter(Boolean)
			.flatMap((s) => String(s).split(','))
			.map((s) => s.trim())
			.filter(Boolean);
		if (!rawParts.length) return null;
		// Sort longest/most-specific first so "Co-founder and CEO" absorbs redundant "CEO" / "Founder"
		const sorted = [...new Set(rawParts)].sort((a, b) => b.length - a.length);
		const kept: string[] = [];
		for (const part of sorted) {
			const low = part.toLowerCase();
			const covered = kept.some((k) => {
				const kLow = k.toLowerCase();
				if (kLow === low || kLow.includes(low)) return true;
				if (low === 'founder' && kLow.includes('co-founder')) return true;
				return false;
			});
			if (!covered) kept.push(part);
		}
		return kept.join(', ').slice(0, 140) || null;
	}

	/** Collapse peer links: keep every distinct deed/filing note; drop "+N more recorded…" placeholders. */
	function mergeEvidenceNotes(existingNote: string | null | undefined, incomingNote: string | null | undefined): string {
		const stripMoreSuffix = (s: string) =>
			s.replace(/\s*\(\+\d+\s+more recorded land deeds?\)\s*$/i, '').trim();
		const parts: string[] = [];
		const seen = new Set<string>();
		const push = (raw: string | null | undefined) => {
			const cleaned = stripMoreSuffix(String(raw || '').trim());
			if (!cleaned) return;
			for (const piece of cleaned.split(/\n+/)) {
				const p = piece.trim();
				if (!p) continue;
				const key = p
					.toLowerCase()
					.replace(/\s+/g, ' ')
					.replace(/[—–-]/g, '-')
					.slice(0, 160);
				// Prefer the longer note when one is a truncated prefix of another.
				const existingIdx = parts.findIndex((x) => {
					const xk = x
						.toLowerCase()
						.replace(/\s+/g, ' ')
						.replace(/[—–-]/g, '-')
						.slice(0, 160);
					return xk === key || xk.startsWith(key) || key.startsWith(xk);
				});
				if (existingIdx >= 0) {
					if (p.length > parts[existingIdx]!.length) parts[existingIdx] = p;
					continue;
				}
				if (seen.has(key)) continue;
				seen.add(key);
				parts.push(p);
			}
		};
		push(existingNote);
		push(incomingNote);
		return parts.join('\n\n').slice(0, 2000);
	}

	const employmentHistory: PersonEmploymentEntry[] = [];
	if (profile.profileType === 'person') {
		const byEmpKey = new Map<string, PersonEmploymentEntry>();
		for (const l of links) {
			const isOut = l.fromProfileId === profile.id;
			const peerId = isOut ? l.toProfileId : l.fromProfileId;
			const peerName = isOut ? l.toName : l.fromName;
			const peerSlug = isOut ? l.toSlug : l.fromSlug;
			const peerType = (isOut ? l.toType : l.fromType) || 'firm';
			if (!ORG_TYPES.has(peerType)) continue;
			if (!EMPLOYMENT_RELS.has(l.relationType)) continue;
			// Deed coparty business_ties belong on Connected Profiles / Land Deeds, not Employment.
			if (
				isLandDeedBusinessTie({
					relationType: l.relationType,
					roleLabel: l.roleLabel,
					sourceCorpus: l.sourceCorpus,
					angle: l.angle,
				})
			) {
				continue;
			}

			const roleStr = l.roleLabel || '';
			const noteStr = l.evidenceNote || '';
			// Litigation party / docket postures are Connected Profiles / Court Docs — never Employment.
			// OCR often maps "Defendant in litigation (USCOURTS-…)" onto the named person↔firm pair;
			// being a caption party (esp. MDL plaintiff noise) is not a job at the opposing company.
			if (
				(l.relationType === 'business_tie' || l.relationType === 'affiliated_with') &&
				/\b(?:co-?)?defendants?\s+in\s+litigation\b|\bplaintiffs?\s+in\s+litigation\b|\bco-counsel\s+in\s+litigation\b|\bamicus\s+curiae\s+in\s+litigation\b|\blitigation\s+party\b|\bdocket\b|\buscourts-|\bmdl\b/i.test(
					`${roleStr} ${noteStr}`,
				)
			) {
				continue;
			}
			// Fraternal MEMBER_OF / MEMBER_LODGE stay on Connected Profiles — not Employment History.
			if (
				l.relationType === 'affiliated_with' &&
				/\bMEMBER_OF\b|\bMEMBER_LODGE\b|\bFRATERNAL\b|\bLODGE\b|\bSHRINER\b|\bMASON(?:IC)?\b|\bEASTERN\s+STAR\b|\bOES\b|\bVFW\b|\bAMERICAN\s+LEGION\b|\bROTARY\b|\bWOODMEN\b|\bZCBJ\b|\bWFLA\b|\bSPJST\b|\bKJT\b|\bKJZT\b|\bSOKOL\b/i.test(
					roleStr,
				)
			) {
				continue;
			}
			// LEXICAL / quarantine fences stay on Connected Profiles — never Employment History.
			if (
				(l.relationType === 'business_tie' || l.relationType === 'affiliated_with') &&
				isLexicalCollisionFenceText(`${roleStr} ${noteStr}`)
			) {
				continue;
			}
			// Funeral-home service / obituary-source ties are Connected Profiles only — never Employment.
			if (
				(l.relationType === 'business_tie' || l.relationType === 'affiliated_with') &&
				/\bFUNERAL_(?:HOME|SERVICE_BY)\b|\bOBITUARY_SOURCE\b|\bFUNERAL\s*HOME\b/i.test(roleStr)
			) {
				continue;
			}
			// Passive / disclosed equity float is Connected Profiles / ownership — never Employment History.
			if (
				(l.relationType === 'business_tie' || l.relationType === 'affiliated_with') &&
				/\b(?:SHAREHOLDER_OF|INSTITUTIONAL_SHAREHOLDER|PASSIVE_13[FG]|PASSIVE_SHAREHOLDER|FORMER_MAJOR_SHAREHOLDER|FORMER_CONTROLLING_SHAREHOLDER|BENEFICIAL_OWNER|STRATEGIC_MINORITY_INVESTOR|SCHEDULE_A_SHAREHOLDER|SCHEDULE_13[DG]|MAJOR_SHAREHOLDER|STATE_MAJORITY_SHAREHOLDER)\b/i.test(
					roleStr,
				)
			) {
				continue;
			}
			// Civic / nonprofit chapter officer & volunteer roles (NFB, church, etc.) — not paid Employment History.
			if (l.relationType === 'affiliated_with') {
				const civicOfficer =
					/\b(?:CHAPTER_PRESIDENT|FOUNDING_PRESIDENT|CHAPTER_VICE[_ ]?PRESIDENT|CHAPTER_SECRETARY|CHAPTER_TREASURER|CHAPLAIN|ORGANIST(?:_PIANIST)?|CIVIC|ORG_AFFILIATION|VOLUNTEER)\b/i.test(
						roleStr,
					);
				const nonprofitMember =
					peerType === 'nonprofit' &&
					/\b(?:MEMBER(?:_OF)?\b|BOARD_SEAT)\b/i.test(roleStr) &&
					!/\b(?:EMPLOYEE|STAFF|EXECUTIVE_DIRECTOR|CEO|CFO|PAID)\b/i.test(roleStr);
				if (civicOfficer || nonprofitMember) continue;
			}
			let isCurrent: boolean | null = null;
			if (
				/current/i.test(roleStr) ||
				/status=current/i.test(noteStr) ||
				(l.startDate && !l.endDate && l.sourceCorpus === 'manual')
			) {
				isCurrent = true;
			} else if (/previous|former/i.test(roleStr) || /status=previous/i.test(noteStr) || Boolean(l.endDate)) {
				isCurrent = false;
			}
			const branchMatch = noteStr.match(/branch=([^;]+)/i);
			const empLocation = branchMatch ? branchMatch[1].trim() : null;
			const firmCrdMatch = noteStr.match(/firmCrd=(\d+)/i);
			const secMatch = noteStr.match(/sec=([^;]+)/i);
			const iaOnlyMatch = noteStr.match(/iaOnly=([A-Za-z0-9]+)/i);
			const firmBcScopeMatch = noteStr.match(/firmBcScope=([^;]+)/i);

			const candidate: PersonEmploymentEntry = {
				id: l.id,
				orgProfileId: peerId,
				orgSlug: peerSlug || null,
				orgName: peerName || 'Unknown organization',
				orgCategory: peerType,
				firmCrd: firmCrdMatch ? firmCrdMatch[1].trim() : null,
				secNumber: secMatch ? secMatch[1].trim() : null,
				iaOnly: iaOnlyMatch ? /^y|true|1$/i.test(iaOnlyMatch[1].trim()) : false,
				firmFinraScope: firmBcScopeMatch ? firmBcScopeMatch[1].trim() : null,
				role: l.roleLabel,
				relationType: l.relationType,
				startDate: l.startDate,
				endDate: l.endDate,
				isCurrent,
				location: empLocation,
				sourceCorpus: l.sourceCorpus,
				evidenceNote: l.evidenceNote,
			};

			const dedupeEmpKey = `${peerId}|${l.startDate || ''}|${l.endDate || ''}`;
			const existing = byEmpKey.get(dedupeEmpKey);
			if (!existing) {
				byEmpKey.set(dedupeEmpKey, candidate);
			} else {
				const existingScore =
					(existing.role ? 2 : 0) +
					(REL_PRIORITY[existing.relationType] || 0) +
					(existing.location ? 1 : 0);
				const candScore =
					(candidate.role ? 2 : 0) +
					(REL_PRIORITY[candidate.relationType] || 0) +
					(candidate.location ? 1 : 0);
				const winner = candScore > existingScore ? { ...candidate } : { ...existing };
				const loser = candScore > existingScore ? existing : candidate;
				winner.role = mergeRoleLabels(winner.role, loser.role);
				winner.location = winner.location || loser.location;
				winner.firmCrd = winner.firmCrd || loser.firmCrd;
				winner.secNumber = winner.secNumber || loser.secNumber;
				winner.iaOnly = Boolean(winner.iaOnly || loser.iaOnly);
				winner.firmFinraScope = winner.firmFinraScope || loser.firmFinraScope;
				if (winner.isCurrent == null && loser.isCurrent != null) winner.isCurrent = loser.isCurrent;
				byEmpKey.set(dedupeEmpKey, winner);
			}
		}

		// Drop undated duplicate entries for an org if a dated entry for the same org exists (merging role/location)
		const datedByOrg = new Map<string, PersonEmploymentEntry[]>();
		const undatedByOrg = new Map<string, PersonEmploymentEntry>();
		for (const entry of byEmpKey.values()) {
			const oid = entry.orgProfileId || entry.orgName;
			if (entry.startDate || entry.endDate) {
				const list = datedByOrg.get(oid) || [];
				list.push(entry);
				datedByOrg.set(oid, list);
			} else {
				undatedByOrg.set(oid, entry);
			}
		}
		for (const [oid, list] of datedByOrg.entries()) {
			const undated = undatedByOrg.get(oid);
			if (undated && list.length > 0) {
				list[0].role = mergeRoleLabels(list[0].role, undated.role);
				list[0].location = list[0].location || undated.location;
				if (list[0].isCurrent == null && undated.isCurrent != null) list[0].isCurrent = undated.isCurrent;
				undatedByOrg.delete(oid);
			}
			employmentHistory.push(...list);
		}
		employmentHistory.push(...undatedByOrg.values());

		// Sort current first, then newest startDate/endDate desc, then org name
		employmentHistory.sort((a, b) => {
			if (a.isCurrent !== b.isCurrent) {
				if (a.isCurrent === true) return -1;
				if (b.isCurrent === true) return 1;
			}
			const da = a.startDate || a.endDate || '';
			const dbDate = b.startDate || b.endDate || '';
			if (da !== dbDate) return dbDate.localeCompare(da);
			return a.orgName.localeCompare(b.orgName);
		});
	}

	// Deduplicate connected profile links by peerId (collapsing bidirectional & multi-corpus duplicate links)
	const linkByPeer = new Map<string, ProfileLink>();
	for (const l of links) {
		const isOut = l.fromProfileId === profile.id;
		const peerId = isOut ? l.toProfileId : l.fromProfileId;
		const existing = linkByPeer.get(peerId);
		if (!existing) {
			linkByPeer.set(peerId, { ...l, sources: corpusSourceTags(l.sourceCorpus) });
			continue;
		}
		const existOut = existing.fromProfileId === profile.id;
		const candOut = l.fromProfileId === profile.id;
		const bothFamily =
			existing.relationType === 'family_or_associate' && l.relationType === 'family_or_associate';

		// Family bidirectional pairs carry inverse roleLabels ("Mother" vs "Son").
		// Prefer the outbound row (role describes subject→peer) and never concatenate inverses.
		// A label describes its own row's FROM→TO; the reverse row's label names the subject, not the peer.
		const oppositeDirection = existOut !== candOut;
		const inverseFamilyPair = bothFamily && oppositeDirection;
		let winner: ProfileLink;
		let loser: ProfileLink;
		if (inverseFamilyPair) {
			winner = { ...(candOut ? l : existing) };
			loser = candOut ? existing : l;
		} else {
			const existScore =
				(REL_PRIORITY[existing.relationType] || 0) * 3 +
				(existing.startDate || existing.endDate ? 4 : 0) +
				(existing.roleLabel ? 2 : 0) +
				(existOut ? 1 : 0);
			const candScore =
				(REL_PRIORITY[l.relationType] || 0) * 3 +
				(l.startDate || l.endDate ? 4 : 0) +
				(l.roleLabel ? 2 : 0) +
				(candOut ? 1 : 0);
			winner = candScore > existScore ? { ...l } : { ...existing };
			loser = candScore > existScore ? existing : l;
			const sameRelation = winner.relationType === loser.relationType;
			const eitherOpenEnd =
				!winner.endDate ||
				!String(winner.endDate).trim() ||
				!loser.endDate ||
				!String(loser.endDate).trim();
			// employed_by: single best stint role below. owned_by open+closed: keep open role only.
			const skipRoleMerge =
				winner.relationType === 'employed_by' ||
				(winner.relationType === 'owned_by' && eitherOpenEnd);
			if (!bothFamily && sameRelation && !skipRoleMerge && !oppositeDirection) {
				winner.roleLabel = mergeRoleLabels(winner.roleLabel, loser.roleLabel);
			} else if (!winner.roleLabel && loser.roleLabel && (bothFamily || sameRelation)) {
				winner.roleLabel = loser.roleLabel;
			}
		}
		// Only merge tenure across the same relationType. A historical business_tie
		// must not stamp endDate/FORMER onto a live owned_by spine (e.g. BlackRock Finance).
		const sameRelationForDates = winner.relationType === loser.relationType;
		const openEnd = (d: string | null | undefined) => !d || !String(d).trim();
		const stintScore = (l: ProfileLink): number => {
			const open = openEnd(l.endDate) ? 1_000_000_000_000 : 0;
			const key = String(l.endDate || l.startDate || '').replace(/-/g, '').slice(0, 8);
			return open + (Number(key) || 0);
		};
		/** Prefer Chair / CEO taxonomy over plain DIRECTOR when open stints collide. */
		const employedByRoleRank = (role: string | null | undefined): number => {
			const r = String(role || '');
			if (/^(?:BOARD_CHAIR_AT|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|SUPERVISORY_BOARD_CHAIR)\b/i.test(r)) {
				return 100;
			}
			if (/\b(?:chairman of the board|chair(?:person)? of the board|non-?executive chair|executive chair(?:man)?)\b/i.test(r)) {
				return 95;
			}
			if (/^(?:CHIEF_EXECUTIVE_OFFICER|CEO|CO[_-]?CEO)\b/i.test(r)) return 90;
			if (/^(?:CHIEF_|CFO|CTO|COO|CIO|CMO|CHRO|CLO|CPO|PRESIDENT)\b/i.test(r)) return 80;
			if (/^(?:DIRECTOR|DIRECTOR_AT|BOARD_MEMBER|LEAD_INDEPENDENT_DIRECTOR)\b/i.test(r)) return 20;
			return 40;
		};
		const copyTenureMeta = (from: ProfileLink, to: ProfileLink) => {
			if (from.tenureStatus) to.tenureStatus = from.tenureStatus;
			if (from.startPrecision) to.startPrecision = from.startPrecision;
			if (from.endPrecision) to.endPrecision = from.endPrecision;
			if (from.asOfDate) to.asOfDate = from.asOfDate;
			if (from.tenureVerification) to.tenureVerification = from.tenureVerification;
			if (from.roleClass) to.roleClass = from.roleClass;
		};
		if (sameRelationForDates && winner.relationType === 'employed_by') {
			// Keep a single best stint for Connected Profiles — do not union CTO→Advisor spans
			// or concatenate Chair/CEO/Advisor role labels onto one mega-edge.
			const loserStint = stintScore(loser);
			const winnerStint = stintScore(winner);
			if (loserStint > winnerStint) {
				winner.startDate = loser.startDate;
				winner.endDate = loser.endDate;
				if (loser.roleLabel) winner.roleLabel = loser.roleLabel;
				copyTenureMeta(loser, winner);
			} else if (
				loserStint === winnerStint &&
				employedByRoleRank(loser.roleLabel) > employedByRoleRank(winner.roleLabel)
			) {
				if (loser.roleLabel) winner.roleLabel = loser.roleLabel;
				copyTenureMeta(loser, winner);
			}
		} else if (sameRelationForDates) {
			// Open (null) end wins — e.g. Wireless JV closed 2014 + WHOLLY_OWNED open.
			// Prefer the open edge's start/role before any min-start union (union would
			// overwrite the open start with the earlier closed JV start).
			if (openEnd(winner.endDate) || openEnd(loser.endDate)) {
				const open = openEnd(loser.endDate) ? loser : winner;
				winner.endDate = null;
				winner.startDate = open.startDate || winner.startDate || loser.startDate;
				if (open.roleLabel && !oppositeDirection) winner.roleLabel = open.roleLabel;
			} else {
				winner.startDate =
					winner.startDate && loser.startDate
						? winner.startDate < loser.startDate
							? winner.startDate
							: loser.startDate
						: winner.startDate || loser.startDate;
				winner.endDate =
					winner.endDate > loser.endDate! ? winner.endDate : loser.endDate;
			}
		}
		winner.confidence = Math.max(winner.confidence, loser.confidence);
		winner.evidenceNote = mergeEvidenceNotes(winner.evidenceNote, loser.evidenceNote);
		const mergedSources = new Set<string>([
			...(existing.sources || corpusSourceTags(existing.sourceCorpus)),
			...corpusSourceTags(l.sourceCorpus),
		]);
		winner.sources = [...mergedSources];
		linkByPeer.set(peerId, winner);
	}
	const dedupedLinks = [...linkByPeer.values()].sort((a, b) => {
		const da = a.startDate || a.endDate || '';
		const dbDate = b.startDate || b.endDate || '';
		if (da && !dbDate) return -1;
		if (!da && dbDate) return 1;
		if (da !== dbDate) return dbDate.localeCompare(da);
		const rankStatus = (l: ProfileLink) => {
			const r = `${l.roleLabel || ''} ${l.evidenceNote || ''}`.toLowerCase();
			if (r.includes('current')) return 0;
			if (r.includes('previous') || r.includes('former') || Boolean(l.endDate)) return 2;
			return 1;
		};
		const ra = rankStatus(a);
		const rb = rankStatus(b);
		if (ra !== rb) return ra - rb;
		return b.confidence - a.confidence;
	});

	// Batch-resolve country flags ONCE for all connected peer profiles (employmentHistory + dedupedLinks)
	const allPeerIds = [
		...new Set([
			...employmentHistory.map((e) => e.orgProfileId).filter((x): x is string => Boolean(x)),
			...dedupedLinks.map((l) => (l.fromProfileId === profile.id ? l.toProfileId : l.fromProfileId)),
		]),
	];
	if (allPeerIds.length > 0) {
		const peerInfoById = new Map<
			string,
			{
				name: string;
				profileType: string;
				summary: string;
				startDate: string | null;
				endDate: string | null;
				metadata: Record<string, unknown>;
			}
		>();
		const peerLocsById = new Map<
			string,
			Array<{
				raw: string;
				city: string | null;
				county: string | null;
				state: string | null;
				country: string | null;
				geoKey: string;
				role: string | null;
			}>
		>();
		const peerIdentsById = new Map<string, Array<{ scheme: string; value: string }>>();
		const peerAliasesById = new Map<string, string[]>();

		const CHUNK = 500;
		for (let i = 0; i < allPeerIds.length; i += CHUNK) {
			const chunkIds = allPeerIds.slice(i, i + CHUNK);
			const placeholders = chunkIds.map(() => '?').join(',');
			const peerRows = db
				.prepare(
					`SELECT id, name, profile_type, summary, start_date, end_date, metadata_json FROM profiles WHERE id IN (${placeholders})`,
				)
				.all(...chunkIds) as Array<Record<string, unknown>>;
			for (const r of peerRows) {
				peerInfoById.set(String(r.id), {
					name: String(r.name || ''),
					profileType: String(r.profile_type || 'firm'),
					summary: String(r.summary || ''),
					startDate: r.start_date != null ? String(r.start_date) : null,
					endDate: r.end_date != null ? String(r.end_date) : null,
					metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
				});
			}

			const peerLocRows = db
				.prepare(
					`SELECT profile_id, raw, city, county, state, country, geo_key, role, confirmed FROM profile_locations WHERE profile_id IN (${placeholders})`,
				)
				.all(...chunkIds) as Array<Record<string, unknown>>;
			for (const lr of peerLocRows) {
				const pid = String(lr.profile_id);
				const list = peerLocsById.get(pid) || [];
				list.push({
					raw: String(lr.raw || ''),
					city: lr.city != null ? String(lr.city) : null,
					county: lr.county != null ? String(lr.county) : null,
					state: lr.state != null ? String(lr.state) : null,
					country: lr.country != null ? String(lr.country) : null,
					geoKey: String(lr.geo_key || ''),
					role: lr.role != null ? String(lr.role) : null,
					confirmed: Boolean(lr.confirmed),
				});
				peerLocsById.set(pid, list);
			}

			const peerIdentRows = db
				.prepare(`SELECT profile_id, scheme, value FROM profile_identifiers WHERE profile_id IN (${placeholders})`)
				.all(...chunkIds) as Array<Record<string, unknown>>;
			for (const ir of peerIdentRows) {
				const pid = String(ir.profile_id);
				const list = peerIdentsById.get(pid) || [];
				list.push({ scheme: String(ir.scheme), value: String(ir.value) });
				peerIdentsById.set(pid, list);
			}

			const peerAliasRows = db
				.prepare(
					`SELECT profile_id, alias FROM profile_aliases
           WHERE profile_id IN (${placeholders})
             AND alias_kind IN ('name', 'former_name', 'other_name', 'acronym', 'recorder_variant', 'deed_party')`,
				)
				.all(...chunkIds) as Array<Record<string, unknown>>;
			for (const ar of peerAliasRows) {
				const pid = String(ar.profile_id);
				const rawAlias = String(ar.alias || '').replace(/[\[\]]+/g, '').replace(/\s+/g, ' ').trim();
				const isShortAcronym = /^[A-Z0-9&.-]{2,4}$/.test(rawAlias);
				if (rawAlias.length < 5 && !isShortAcronym) continue;
				const list = peerAliasesById.get(pid) || [];
				if (list.length < 12 && !list.some((x) => x.toLowerCase() === rawAlias.toLowerCase())) {
					list.push(rawAlias);
					peerAliasesById.set(pid, list);
				}
			}
		}

		const peerFlagsCache = new Map<string, string[]>();
		const getPeerFlags = (pid: string, extraLoc?: string | null): string[] => {
			if (!extraLoc && peerFlagsCache.has(pid)) return peerFlagsCache.get(pid)!;
			const info = peerInfoById.get(pid);
			const locs = [...(peerLocsById.get(pid) || []), ...(extraLoc ? [{ raw: extraLoc }] : [])];
			const codes = detectProfileCountryCodes({
				name: info?.name || '',
				profileType: info?.profileType,
				summary: info?.summary || '',
				locations: locs,
				identifiers: peerIdentsById.get(pid) || [],
				metadata: info?.metadata || {},
			});
			if (!extraLoc) peerFlagsCache.set(pid, codes);
			return codes;
		};

		for (const emp of employmentHistory) {
			if (emp.orgProfileId) {
				if (!emp.location) {
					emp.location = pickBestFullAddress(peerLocsById.get(emp.orgProfileId) || []);
				}
				emp.orgCountryCodes = getPeerFlags(emp.orgProfileId, emp.location);
				const peerMeta = peerInfoById.get(emp.orgProfileId)?.metadata || {};
				if (!emp.firmCrd) {
					const crdIdent = (peerIdentsById.get(emp.orgProfileId) || []).find((i) => i.scheme === 'finra_crd');
					emp.firmCrd = crdIdent?.value || (peerMeta.finraCrd ? String(peerMeta.finraCrd) : null);
				}
				if (!emp.secNumber) {
					const sec = peerMeta.bdSecNumber || peerMeta.iaSecNumber;
					if (sec) emp.secNumber = String(sec);
				}
				if (!emp.firmFinraScope && peerMeta.finraBcScope) {
					emp.firmFinraScope = String(peerMeta.finraBcScope);
				}
			}
		}
		for (const l of dedupedLinks) {
			const peerId = l.fromProfileId === profile.id ? l.toProfileId : l.fromProfileId;
			l.peerCountryCodes = getPeerFlags(peerId);
			const peerInfo = peerInfoById.get(peerId);
			const peerIdents = peerIdentsById.get(peerId) || [];
			const peerCrdIdent = peerIdents.find((i) => i.scheme === 'finra_crd');
			const peerSecIdent = peerIdents.find((i) => i.scheme === 'sec_cik' || i.scheme === 'parent_sec_cik');
			if (peerInfo) {
				l.peerStartDate = peerInfo.startDate;
				l.peerEndDate = peerInfo.endDate;
				// Client reads peerSummary only for Timeline fold-in peers; person/firm summaries were ~85% of a 5MB payload.
				l.peerSummary = PEER_SUMMARY_TYPES.has(peerInfo.profileType) ? peerInfo.summary || null : null;
				const fromMeta = normalizePersonGender(peerInfo.metadata?.gender ?? peerInfo.metadata?.sex);
				l.peerGender = fromMeta || inferGenderFromPersonName(peerInfo.name);
				l.peerFinraCrd = peerCrdIdent?.value || (peerInfo.metadata?.finraCrd ? String(peerInfo.metadata.finraCrd) : null);
				l.peerFinraBcScope = peerInfo.metadata?.finraBcScope ? String(peerInfo.metadata.finraBcScope) : null;
				l.peerFinraIaScope = peerInfo.metadata?.finraIaScope ? String(peerInfo.metadata.finraIaScope) : null;
				l.peerSecCik = peerSecIdent?.value || (peerInfo.metadata?.secCik ? String(peerInfo.metadata.secCik) : null);
			} else {
				l.peerFinraCrd = peerCrdIdent?.value || null;
				l.peerSecCik = peerSecIdent?.value || null;
			}
			l.peerPrimaryLocation = pickBestFullAddress(peerLocsById.get(peerId) || []);
			const pAliases = peerAliasesById.get(peerId);
			if (pAliases?.length) l.peerAliases = pAliases;
		}
	}

	profile.countryCodes = detectProfileCountryCodes({
		name: profile.name,
		profileType: profile.profileType,
		summary: profile.summary,
		locations,
		identifiers,
		metadata: profile.metadata,
	});
	const canonNormDetail = normalizeText(profile.name);
	const seenDetailAlt = new Set<string>([canonNormDetail]);
	profile.alternateNames = aliases
		.filter((a) => {
			if (String(a.nameKind || '').toLowerCase() === 'typo_quarantined') return false;
			return (
				a.aliasKind === 'name' ||
				a.aliasKind === 'former_name' ||
				a.aliasKind === 'other_name' ||
				a.aliasKind === 'dba'
			);
		})
		.map((a) => {
			const base = a.alias.replace(/[\[\]]+/g, '').replace(/\s+/g, ' ').trim();
			return profile.profileType === 'person' ? formatPersonNameFirstLast(base) : base;
		})
		.filter((raw) => {
			const normK = normalizeText(raw);
			if (!normK || seenDetailAlt.has(normK)) return false;
			seenDetailAlt.add(normK);
			return true;
		})
		.sort((a, b) => b.length - a.length)
		.slice(0, 2);

	const ownershipGroupBase = buildOwnershipGroup(profile, dedupedLinks, db);
	const soleFirmBridges: SoleFirmBridge[] =
		profile.profileType === 'person' || profile.profileType === 'firm' ?
			listSoleBridgesForProfile(profile.id, profile.profileType, undefined, db)
		:	[];
	const sharedRegulatoryOfficers: SharedRegulatoryOfficer[] =
		profile.profileType === 'firm' ? listSharedRegulatoryOfficersForFirm(profile.id, undefined, db) : [];
	const ownershipBridgePeople: OwnershipBridgePerson[] =
		profile.profileType === 'firm' ?
			listOwnershipBridgePeopleForFirm(
				profile.id,
				collectOwnershipGroupFirmIds(ownershipGroupBase),
				{
					focusSubtreeIds: collectFocusSubtreeFirmIds(ownershipGroupBase, profile.id),
					ownershipDepthByFirmId: buildOwnershipDepthMap(ownershipGroupBase),
					ownershipRootId: ownershipGroupBase.root.id,
				},
				db,
			)
		:	[];
	const interlockByPersonId = new Map<string, string>();
	for (const b of ownershipBridgePeople) {
		const note = `⇄ ${b.targetFirm.name}`;
		const prev = interlockByPersonId.get(b.person.id);
		if (!prev) interlockByPersonId.set(b.person.id, note);
		else if (!prev.includes(b.targetFirm.name)) interlockByPersonId.set(b.person.id, `${prev}; ${note}`);
	}
	// Nonprofit GOVERNANCE_HUB: person→other-firm employed_by interlocks (PWS detail links omit those edges)
	if (profile.profileType === 'nonprofit') {
		const ixRows = db
			.prepare(
				`SELECT pl_hub.from_profile_id AS person_id, f.name AS firm_name
         FROM profile_links pl_hub
         JOIN profile_links pl_firm
           ON pl_firm.from_profile_id = pl_hub.from_profile_id
          AND pl_firm.relation_type = 'employed_by'
          AND pl_firm.to_profile_id != ?
         JOIN profiles f ON f.id = pl_firm.to_profile_id AND f.profile_type = 'firm'
         WHERE pl_hub.to_profile_id = ?
           AND pl_hub.relation_type IN ('employed_by', 'affiliated_with')`,
			)
			.all(profile.id, profile.id) as Array<{ person_id: string; firm_name: string }>;
		for (const row of ixRows) {
			const note = `⇄ ${row.firm_name}`;
			const prev = interlockByPersonId.get(row.person_id);
			if (!prev) interlockByPersonId.set(row.person_id, note);
			else if (!prev.includes(row.firm_name)) interlockByPersonId.set(row.person_id, `${prev}; ${note}`);
		}
	}
	const ownershipGroup =
		profile.profileType === 'firm' || profile.profileType === 'nonprofit' ?
			attachGovernanceBoardBranch(ownershipGroupBase, links, { interlockByPersonId })
		:	ownershipGroupBase;
	const brokercheckDirectOwners: BrokercheckDirectOwner[] =
		profile.profileType === 'firm' ? loadBrokercheckDirectOwnersForFirm(profile.metadata, identifiers) : [];
	const valuations = listEntityValuationsForProfile(profile.id, db);
	const includedTrusts: import('@/lib/research/profiles/types').IncludedTrust[] = [];

	return {
		profile,
		aliases,
		identifiers,
		locations,
		links: dedupedLinks,
		alignments,
		recentTimeline,
		employmentHistory,
		categoryTags,
		ownershipGroup,
		soleFirmBridges,
		sharedRegulatoryOfficers,
		ownershipBridgePeople,
		brokercheckDirectOwners,
		includedTrusts,
		valuations,
		counts: {
			aliases: aliases.length,
			identifiers: identifiers.length,
			locations: locations.length,
			links: linkRows.length >= LINK_DETAIL_LIMIT ? Math.max(dedupedLinks.length, rawLinkTotal) : dedupedLinks.length,
			timelineEntries: timelineTotal,
			alignments: alignTotal,
			employmentHistory: employmentHistory.length,
			soleFirmBridges: soleFirmBridges.length,
			sharedRegulatoryOfficers: sharedRegulatoryOfficers.length,
			ownershipBridgePeople: ownershipBridgePeople.length,
			brokercheckDirectOwners: brokercheckDirectOwners.length,
			includedTrusts: includedTrusts.length,
			valuations: valuations.length,
		},
	};
}

/**
 * Expand owned_by into a full Ownership / Group tree for any profile type.
 * Subsidiary cards get the holding parent as root plus every sibling under that parent
 * (same tree the parent card shows). Parent cards get self as root plus inbound children.
 * When no owned_by links exist, returns a solo-root shell so Overview can always show
 * Ownership / Group.
 *
 * Always queries `owned_by` from SQLite (does not rely on the capped detail `links`
 * array) so mega-graphs like Morgan Stanley registered_at rows cannot hide the tree.
 */
function buildOwnershipGroup(
	profile: Profile,
	_links: ProfileLink[],
	db: DatabaseSync,
): FirmOwnershipGroup {
	const OWNERSHIP_NEST_DEPTH = 8;
	/** Parallel Related Companies structure hubs — do not expand each other as siblings when one is focus. */
	const RELATED_PARALLEL_OWNERSHIP_HUBS = new Set([
		'structure:related-regional-sector-operating-divisions',
		'structure:related-key-joint-ventures-co-development',
		'structure:related-affiliated-sister-platforms',
	]);
	/** Cap off-path siblings only after climbing past the immediate parent (mega-groups like JPM). */
	const OWNERSHIP_SIBLING_CAP = 8;

	const toSubNode = (
		id: string,
		name: string,
		role: string | null,
		startDate: string | null,
		endDate: string | null,
		children?: FirmOwnershipGroupNode[],
	): FirmOwnershipGroupNode => ({
		id,
		name,
		role,
		startDate,
		endDate,
		...(children && children.length ? { children } : {}),
	});

	const loadDirectChildren = (parentId: string) => {
		const rows = db
			.prepare(
				`SELECT fp.id AS id, fp.name AS name, fp.slug AS slug,
              pl.role_label AS role_label,
              pl.start_date AS link_start_date,
              pl.end_date AS link_end_date,
              pl.confidence AS confidence
       FROM profile_links pl
       JOIN profiles fp ON fp.id = pl.from_profile_id
       WHERE pl.relation_type = 'owned_by' AND pl.to_profile_id = ?
         AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded', 'rejected')
       ORDER BY
         CASE WHEN pl.end_date IS NULL OR pl.end_date = '' THEN 0 ELSE 1 END,
         pl.confidence DESC,
         fp.name ASC`,
			)
			.all(parentId) as Array<Record<string, unknown>>;
		if (rows.length === 0 && parentId === profile.id && profile.profileType === 'structure') {
			const indexed = db
				.prepare(
					`SELECT fp.id AS id, fp.name AS name, fp.slug AS slug,
              pl.role_label AS role_label,
              pl.start_date AS link_start_date,
              pl.end_date AS link_end_date,
              pl.confidence AS confidence
       FROM profile_links pl
       JOIN profiles fp ON fp.id = pl.from_profile_id
       WHERE pl.relation_type IN ('affiliated_with', 'business_tie')
         AND pl.to_profile_id = ?
         AND pl.role_label LIKE 'INDEXED_IN%'
         AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded', 'rejected')
       ORDER BY
         CASE WHEN pl.end_date IS NULL OR pl.end_date = '' THEN 0 ELSE 1 END,
         pl.confidence DESC,
         fp.name ASC`,
				)
				.all(parentId) as Array<Record<string, unknown>>;
			return indexed.map((r) => ({
				...r,
				role_label: String(r.role_label || '').replace(/^INDEXED_IN\s*[—–-]\s*/i, ''),
			}));
		}
		return rows;
	};

	const loadCurrentParents = (fromId: string) =>
		db
			.prepare(
				`SELECT tp.id AS id, tp.name AS name, tp.start_date AS start_date, tp.end_date AS end_date,
              pl.role_label AS role_label, pl.end_date AS link_end_date, pl.confidence AS confidence
       FROM profile_links pl
       JOIN profiles tp ON tp.id = pl.to_profile_id
       WHERE pl.relation_type = 'owned_by' AND pl.from_profile_id = ?
         AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded', 'rejected')
       ORDER BY
         CASE WHEN pl.end_date IS NULL OR pl.end_date = '' THEN 0 ELSE 1 END,
         pl.confidence DESC,
         tp.name ASC`,
			)
			.all(fromId) as Array<Record<string, unknown>>;

	/** PE / fund sponsor edges are not corporate parents — do not climb through them. */
	const isPeSponsorRole = (role: unknown) => /\bPE_SPONSOR\b/i.test(String(role || ''));

	const siblingPriority = (r: Record<string, unknown>): number => {
		const role = String(r.role_label || '');
		const name = String(r.name || '');
		const ended = r.link_end_date != null && String(r.link_end_date) !== '';
		const blob = `${role} ${name}`;
		if (
			/intermediate holding|core operating|broker-dealer|securities holdings|national bank|asset.?management|resolution/i.test(
				blob,
			)
		) {
			return ended ? 1 : 0;
		}
		return ended ? 3 : 2;
	};

	/**
	 * Ownership / Group years are the **owned_by link** span (when the parent held the unit),
	 * not the child profile's founding year.
	 */
	const nestChildren = (
		parentId: string,
		depth: number,
		seen: Set<string>,
		pathIds: Set<string> | null,
		capOffPath: boolean,
		ancestorIds: Set<string> | null = null,
		focusHasOwnTree = false,
		expandSiblingAncestorIds: Set<string> | null = null,
		focusSlug: string | null = null,
		/** When true, only follow further ended owned_by (historical chain); never open kids. */
		historicalChainOnly = false,
	): FirmOwnershipGroupNode[] => {
		if (depth <= 0) return [];
		let raw = loadDirectChildren(parentId);
		if (historicalChainOnly) {
			// Continue Exela→Intermediate→BPA (all ended) without inheriting BPA's open XBP-era kids.
			raw = raw.filter((r) => r.link_end_date != null && String(r.link_end_date) !== '');
		}
		let selected = raw;
		// When the focused card has its own operating subsidiaries, prune conglomerate
		// sister branches at ancestor levels (e.g. Rabbit under BTS MATCH without MOVE/MIX/Thanulux),
		// and under the focus itself expand every child (no sibling cap).
		// Immediate parent + grandparent keep siblings (ManCo↔AIFM, VGIL↔VAML).
		if (pathIds && focusHasOwnTree && ancestorIds?.has(parentId)) {
			if (expandSiblingAncestorIds?.has(parentId)) {
				selected = raw
					.filter((r) => {
						const slug = String(r.slug || '');
						// When focus is one Related parallel hub, hide the other hub trees under Related.
						if (
							focusSlug &&
							RELATED_PARALLEL_OWNERSHIP_HUBS.has(focusSlug) &&
							RELATED_PARALLEL_OWNERSHIP_HUBS.has(slug) &&
							!pathIds.has(String(r.id))
						) {
							return false;
						}
						return true;
					})
					.sort((a, b) => String(a.name).localeCompare(String(b.name)));
			} else {
				selected = raw
					.filter((r) => pathIds.has(String(r.id)))
					.sort((a, b) => String(a.name).localeCompare(String(b.name)));
			}
		} else if (pathIds && focusHasOwnTree) {
			selected = raw;
		} else if (pathIds && capOffPath) {
			const onPath = raw.filter((r) => pathIds.has(String(r.id)));
			const offPath = raw
				.filter((r) => !pathIds.has(String(r.id)))
				.sort((a, b) => siblingPriority(a) - siblingPriority(b) || String(a.name).localeCompare(String(b.name)))
				.slice(0, OWNERSHIP_SIBLING_CAP);
			const merged = new Map<string, Record<string, unknown>>();
			for (const r of [...onPath, ...offPath]) merged.set(String(r.id), r);
			selected = [...merged.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
		}
		const out: FirmOwnershipGroupNode[] = [];
		for (const r of selected) {
			const id = String(r.id);
			if (seen.has(id)) continue;
			seen.add(id);
			const linkStart = r.link_start_date != null ? String(r.link_start_date) : null;
			const linkEnd = r.link_end_date != null ? String(r.link_end_date) : null;
			// Severed / historical owned_by: may continue an ended-only chain, but never pull the
			// child's *current* open subsidiaries (different active spine — e.g. XBP/SourceHOV).
			const kids = nestChildren(
				id,
				depth - 1,
				seen,
				pathIds,
				capOffPath,
				ancestorIds,
				focusHasOwnTree,
				expandSiblingAncestorIds,
				focusSlug,
				Boolean(linkEnd) || historicalChainOnly,
			);
			out.push(
				toSubNode(
					id,
					String(r.name),
					r.role_label != null ? String(r.role_label) : null,
					linkStart,
					linkEnd,
					kids,
				),
			);
		}
		return out;
	};

	const soloShell = (): FirmOwnershipGroup => ({
		currentProfileId: profile.id,
		root: {
			id: profile.id,
			name: profile.name,
			role: null,
			startDate: profile.startDate,
			endDate: profile.endDate,
		},
		subsidiaries: [],
	});

	const childRows = loadDirectChildren(profile.id);

	/**
	 * Brand / DBA cards (affiliated_with DBA_OF → legal charter) have no owned_by spine.
	 * Climb through the charter so Ownership / Group shows Co. → Holdings → N.A. with the
	 * brand attached as a DBA leaf under the charter (e.g. Chase Bank → JPMorgan Chase Bank, N.A.).
	 */
	const dbaOfRow = db
		.prepare(
			`SELECT tp.id AS id, tp.name AS name, tp.start_date AS start_date, tp.end_date AS end_date,
              pl.role_label AS role_label
       FROM profile_links pl
       JOIN profiles tp ON tp.id = pl.to_profile_id
       WHERE pl.from_profile_id = ?
         AND pl.relation_type = 'affiliated_with'
         AND upper(coalesce(pl.role_label, '')) = 'DBA_OF'
       ORDER BY pl.confidence DESC
       LIMIT 1`,
		)
		.get(profile.id) as
		| { id: string; name: string; start_date: string | null; end_date: string | null; role_label: string | null }
		| undefined;
	const ownershipFocusId = dbaOfRow ? String(dbaOfRow.id) : profile.id;
	const ownershipFocusIsDbaBrand = Boolean(dbaOfRow);

	// Climb owned_by parents to the ultimate root (prefer current / non-ended links).
	// Skip PE_SPONSOR parents — fund sleeves are not corporate holding roots (e.g. Constellis
	// stays under itself, not Apollo → Verizon Media / AOL / Global Management).
	/** Climb entries are parents; childRoleLabel is the focused-side child's owned_by role toward that parent. */
	const ancestorPath: Array<{
		id: string;
		name: string;
		startDate: string | null;
		endDate: string | null;
		childId: string;
		childRoleLabel: string | null;
	}> = [];
	{
		let cur = ownershipFocusId;
		const climbSeen = new Set<string>([cur]);
		for (let i = 0; i < 12; i++) {
			const parents = loadCurrentParents(cur).filter(
				(p) =>
					(p.link_end_date == null || String(p.link_end_date) === '') &&
					!isPeSponsorRole(p.role_label),
			);
			if (!parents.length) break;
			const pick = parents[0]!;
			const pid = String(pick.id);
			if (climbSeen.has(pid)) break;
			climbSeen.add(pid);
			ancestorPath.unshift({
				id: pid,
				name: String(pick.name),
				startDate: pick.start_date != null ? String(pick.start_date) : null,
				endDate: pick.end_date != null ? String(pick.end_date) : null,
				childId: cur,
				childRoleLabel: pick.role_label != null ? String(pick.role_label) : null,
			});
			cur = pid;
		}
	}

	/** Brand cards that are DBA_OF this charter (reverse of affiliated_with DBA_OF). */
	const loadDbaBrandRows = (charterId: string) =>
		db
			.prepare(
				`SELECT fp.id AS id, fp.name AS name, fp.start_date AS start_date, fp.end_date AS end_date
         FROM profile_links pl
         JOIN profiles fp ON fp.id = pl.from_profile_id
         WHERE pl.to_profile_id = ?
           AND pl.relation_type = 'affiliated_with'
           AND upper(coalesce(pl.role_label, '')) = 'DBA_OF'
         ORDER BY fp.name ASC`,
			)
			.all(charterId) as Array<{
			id: string;
			name: string;
			start_date: string | null;
			end_date: string | null;
		}>;

	const findNode = (
		nodes: FirmOwnershipGroupNode[],
		id: string,
	): FirmOwnershipGroupNode | null => {
		for (const n of nodes) {
			if (n.id === id) return n;
			if (n.children?.length) {
				const hit = findNode(n.children, id);
				if (hit) return hit;
			}
		}
		return null;
	};

	const injectDbaLeavesUnderCharter = (
		subsidiaries: FirmOwnershipGroupNode[],
		charterId: string,
		/** When viewing the brand card, always include it even if the reverse query lags. */
		forceBrand?: { id: string; name: string; startDate: string | null; endDate: string | null },
	) => {
		const charterNode = findNode(subsidiaries, charterId);
		if (!charterNode) return;
		const existing = new Set((charterNode.children || []).map((c) => c.id));
		const leaves: FirmOwnershipGroupNode[] = [];
		for (const row of loadDbaBrandRows(charterId)) {
			const id = String(row.id);
			if (existing.has(id)) continue;
			existing.add(id);
			leaves.push(
				toSubNode(
					id,
					String(row.name),
					'DBA / trade name',
					row.start_date != null ? String(row.start_date) : null,
					row.end_date != null ? String(row.end_date) : null,
				),
			);
		}
		if (forceBrand && !existing.has(forceBrand.id)) {
			leaves.push(
				toSubNode(
					forceBrand.id,
					forceBrand.name,
					'DBA / trade name',
					forceBrand.startDate,
					forceBrand.endDate,
				),
			);
		}
		if (!leaves.length) return;
		charterNode.children = [...(charterNode.children || []), ...leaves].sort((a, b) =>
			a.name.localeCompare(b.name),
		);
	};

	// Brand with DBA_OF but charter has no owned_by climb — root at charter, attach brand + kids.
	if (ownershipFocusIsDbaBrand && !ancestorPath.length) {
		const root: FirmOwnershipGroupNode = {
			id: String(dbaOfRow!.id),
			name: String(dbaOfRow!.name),
			role: null,
			startDate: dbaOfRow!.start_date != null ? String(dbaOfRow!.start_date) : null,
			endDate: dbaOfRow!.end_date != null ? String(dbaOfRow!.end_date) : null,
		};
		const seen = new Set<string>([ownershipFocusId, profile.id]);
		const subsidiaries = nestChildren(
			ownershipFocusId,
			OWNERSHIP_NEST_DEPTH,
			seen,
			null,
			false,
			null,
			false,
		);
		const brandLeaf = toSubNode(
			profile.id,
			profile.name,
			'DBA / trade name',
			profile.startDate,
			profile.endDate,
		);
		if (!subsidiaries.some((s) => s.id === profile.id)) {
			subsidiaries.push(brandLeaf);
			subsidiaries.sort((a, b) => a.name.localeCompare(b.name));
		}
		return { currentProfileId: profile.id, root, subsidiaries };
	}

	if (!ancestorPath.length && !childRows.length) return soloShell();

	if (!ancestorPath.length) {
		// Current profile is the ownership root — nest descendants for mega-group trees (e.g. JPM).
		const root: FirmOwnershipGroupNode = {
			id: profile.id,
			name: profile.name,
			role: null,
			startDate: profile.startDate,
			endDate: profile.endDate,
		};
		const seen = new Set<string>([profile.id]);
		const subsidiaries = nestChildren(profile.id, OWNERSHIP_NEST_DEPTH, seen, null, false, null, false);
		// DBA brand leaves sit directly under this root charter.
		for (const row of loadDbaBrandRows(profile.id)) {
			if (subsidiaries.some((s) => s.id === String(row.id))) continue;
			subsidiaries.push(
				toSubNode(
					String(row.id),
					String(row.name),
					'DBA / trade name',
					row.start_date != null ? String(row.start_date) : null,
					row.end_date != null ? String(row.end_date) : null,
				),
			);
		}
		subsidiaries.sort((a, b) => a.name.localeCompare(b.name));
		return { currentProfileId: profile.id, root, subsidiaries };
	}

	const focusHasOwnTree = childRows.length > 0;
	const focusSlug = String(profile.slug || '');
	// When the focused card has its own operating tree and the climb apex is a thematic
	// architecture hub (Maple-8 / master-index style), root at the immediate parent only
	// (Oxford -> OMERS, not Maple-8). Ordinary holding climbs (Rabbit -> MATCH -> BTS) stay intact.
	const ultimateName = ancestorPath[0] ? String(ancestorPath[0].name || '') : '';
	const thematicApex =
		/Maple-8|Architecture \(1847|Power Structure|Master Index|Finance.?Real Estate.?Health Architecture/i.test(
			ultimateName,
		);
	const climbPath =
		focusHasOwnTree && ancestorPath.length > 1 && thematicApex ? ancestorPath.slice(-1) : ancestorPath;
	const ultimate = climbPath[0]!;
	// Keep charter + brand on the ownership path so sibling caps cannot drop them.
	const pathIds = new Set<string>([
		...climbPath.map((a) => a.id),
		ownershipFocusId,
		profile.id,
	]);
	const ancestorIds = new Set<string>(climbPath.map((a) => a.id));
	// Cap off-path siblings only when we climbed past the immediate parent (Co. ← Holdings ← Bank).
	const climbedPastImmediate = climbPath.length >= 2;
	// Keep siblings under the immediate parent and grandparent of the focus.
	const expandSiblingAncestorIds = new Set<string>();
	if (focusHasOwnTree && climbPath.length) {
		// Immediate parent, grandparent, and great-grandparent (AIFM; VAML; US domestic summary anchor).
		for (let i = 1; i <= 3 && climbPath.length - i >= 0; i++) {
			expandSiblingAncestorIds.add(climbPath[climbPath.length - i]!.id);
		}
	}

	const root: FirmOwnershipGroupNode = {
		id: ultimate.id,
		name: ultimate.name,
		role: null,
		startDate: ultimate.startDate,
		endDate: ultimate.endDate,
	};
	const seen = new Set<string>([ultimate.id]);
	const subsidiaries = nestChildren(
		ultimate.id,
		OWNERSHIP_NEST_DEPTH,
		seen,
		pathIds,
		climbedPastImmediate,
		ancestorIds,
		focusHasOwnTree,
		expandSiblingAncestorIds,
		focusSlug,
	);

	// Ensure the ownership focus (charter when brand-focused) is present even if sibling-capped.
	const ensureOnPath = (nodes: FirmOwnershipGroupNode[], targetId: string): boolean => {
		for (const n of nodes) {
			if (n.id === targetId) return true;
			if (n.children && ensureOnPath(n.children, targetId)) return true;
		}
		return false;
	};
	const pathTargetId = ownershipFocusId;
	if (!ensureOnPath(subsidiaries, pathTargetId)) {
		// Graft the missing path suffix under the deepest ancestor already present.
		// Avoid pushing a second ultimate→… chain (duplicate segment roots + shifted roles).
		const roleForChild = (childId: string): string | null => {
			const hit = climbPath.find((a) => a.childId === childId);
			return hit?.childRoleLabel ?? null;
		};
		let deepestIdx = 0; // climbPath[0] is ultimate root (not inside subsidiaries)
		let deepest: FirmOwnershipGroupNode | null = null;
		for (let i = 1; i < climbPath.length; i++) {
			const hit = findNode(subsidiaries, climbPath[i]!.id);
			if (!hit) break;
			deepestIdx = i;
			deepest = hit;
		}
		const focusProfile =
			pathTargetId === profile.id
				? profile
				: (getProfile(pathTargetId, db) as Profile | null);
		const focusName = focusProfile?.name ?? String(dbaOfRow?.name || pathTargetId);
		const focusStart =
			focusProfile?.startDate ??
			(dbaOfRow?.start_date != null ? String(dbaOfRow.start_date) : null);
		const focusEnd =
			focusProfile?.endDate ??
			(dbaOfRow?.end_date != null ? String(dbaOfRow.end_date) : null);
		// Build charter/focus node, then wrap missing ancestors from immediate parent down.
		let chain: FirmOwnershipGroupNode = toSubNode(
			pathTargetId,
			focusName,
			roleForChild(pathTargetId),
			focusStart,
			focusEnd,
			nestChildren(
				pathTargetId,
				Math.max(1, OWNERSHIP_NEST_DEPTH - 1),
				seen,
				pathIds,
				climbedPastImmediate,
				ancestorIds,
				focusHasOwnTree,
				expandSiblingAncestorIds,
				focusSlug,
			),
		);
		for (let i = climbPath.length - 1; i > deepestIdx; i--) {
			const a = climbPath[i]!;
			chain = toSubNode(a.id, a.name, roleForChild(a.id), a.startDate, a.endDate, [chain]);
		}
		if (deepest) {
			deepest.children = [...(deepest.children || []), chain].sort((a, b) =>
				a.name.localeCompare(b.name),
			);
		} else {
			subsidiaries.push(chain);
			subsidiaries.sort((a, b) => a.name.localeCompare(b.name));
		}
	}

	// Attach DBA brand leaf/leaves under the charter (N.A.).
	injectDbaLeavesUnderCharter(
		subsidiaries,
		ownershipFocusId,
		ownershipFocusIsDbaBrand
			? {
					id: profile.id,
					name: profile.name,
					startDate: profile.startDate,
					endDate: profile.endDate,
				}
			: undefined,
	);

	return { currentProfileId: profile.id, root, subsidiaries };
}

export function addPersonEmployment(input: {
	personIdOrSlug: string;
	orgName: string;
	/** Prefer an existing org card when known (slug or id). */
	orgIdOrSlug?: string | null;
	orgCategory?: ProfileType;
	role?: string | null;
	startDate?: string | null;
	endDate?: string | null;
	isCurrent?: boolean;
	location?: string | null;
	notes?: string | null;
	sourceCorpus?: string;
	/** When true, record branch in link notes without mutating person or org profile_locations. */
	skipLocationUpdate?: boolean;
	/** When true, do not mutate orgProfile's profile_locations (e.g. uncorroborated auto-discovery). */
	skipOrgLocationUpdate?: boolean;
}, dbOverride?: DatabaseSync): { linkId: string; orgProfile: Profile } | null {
	const db = dbOverride ?? getProfilesDb();
	const person = getProfile(input.personIdOrSlug, db);
	if (!person) return null;

	const orgName = String(input.orgName || '').trim();
	if (!orgName) throw new Error('orgName is required');

	// Academic degree abbreviations / credential phrases (BCom, MBA, J.D., "Earned J.D. from …")
	// are not institutions. Reject before upsertProfile so Wikipedia scrapes cannot mint stubs.
	if (shouldRefuseEducationInstitutionMint(orgName) || isAcademicDegreeOnlyToken(orgName)) return null;

	const allowedOrgCategories: ProfileType[] = [
		'firm',
		'education',
		'nonprofit',
		'medical_hospital',
		'government',
	];
	const orgType: ProfileType =
		input.orgCategory && allowedOrgCategories.includes(input.orgCategory)
			? input.orgCategory
			: 'firm';
	const corpus = input.sourceCorpus || 'manual';

	const resolveExistingOrg = (): Profile | null => {
		if (input.orgIdOrSlug) {
			const byKey = getProfile(String(input.orgIdOrSlug).trim(), db);
			if (byKey && allowedOrgCategories.includes(byKey.profileType)) return byKey;
		}
		const candidates = [orgName];
		const byName = db
			.prepare(
				`SELECT * FROM profiles
         WHERE profile_type = ? AND name = ? COLLATE NOCASE
         LIMIT 1`,
			)
			.get(orgType, orgName) as Record<string, unknown> | undefined;
		if (byName) return rowToProfile(byName);
		const byAlias = db
			.prepare(
				`SELECT p.*
         FROM profile_aliases a
         JOIN profiles p ON p.id = a.profile_id
         WHERE p.profile_type = ? AND a.alias = ? COLLATE NOCASE
         LIMIT 1`,
			)
			.get(orgType, orgName) as Record<string, unknown> | undefined;
		if (byAlias) return rowToProfile(byAlias);
		// Cross-type fallback among org actor types (e.g. WHO stored as nonprofit vs government)
		const cross = db
			.prepare(
				`SELECT * FROM profiles
         WHERE profile_type IN ('firm','education','nonprofit','medical_hospital','government')
           AND name = ? COLLATE NOCASE
         LIMIT 1`,
			)
			.get(orgName) as Record<string, unknown> | undefined;
		if (cross) return rowToProfile(cross);
		const crossAlias = db
			.prepare(
				`SELECT p.*
         FROM profile_aliases a
         JOIN profiles p ON p.id = a.profile_id
         WHERE p.profile_type IN ('firm','education','nonprofit','medical_hospital','government')
           AND a.alias = ? COLLATE NOCASE
         LIMIT 1`,
			)
			.get(orgName) as Record<string, unknown> | undefined;
		if (crossAlias) return rowToProfile(crossAlias);
		void candidates;
		return null;
	};

	const existingOrg = resolveExistingOrg();
	const orgProfile =
		existingOrg ||
		upsertProfile(
			{
				profileType: orgType,
				name: orgName,
				sourceCorpus: corpus,
			},
			db,
		);

	// Keep requested display name as an alias when we reused a differently named org card
	if (existingOrg && existingOrg.name.toLowerCase() !== orgName.toLowerCase()) {
		addAlias(
			{
				profileId: orgProfile.id,
				alias: orgName,
				aliasKind: 'name',
				confidence: 0.95,
				sourceCorpus: corpus,
			},
			db,
		);
	}

	const locClean = input.location ? String(input.location).trim() : '';
	let geoKey: string | null = null;
	if (locClean && !input.skipLocationUpdate) {
		geoKey = addLocation(
			{
				profileId: person.id,
				raw: locClean,
				role: 'branch',
				sourceCorpus: corpus,
			},
			db,
		);
		if (!input.skipOrgLocationUpdate) {
			// Prefer HQ on the org card when it has no HQ yet (full street addresses help employment + geo weighting)
			const orgHasHq = Boolean(
				db
					.prepare(
						`SELECT 1 AS ok FROM profile_locations
             WHERE profile_id = ? AND role = 'hq' AND trim(raw) != ''
             LIMIT 1`,
					)
					.get(orgProfile.id) as { ok?: number } | undefined,
			);
			addLocation(
				{
					profileId: orgProfile.id,
					raw: locClean,
					role: orgHasHq ? 'associated' : 'hq',
					sourceCorpus: corpus,
				},
				db,
			);
		}
	}

	const roleBase = input.role ? String(input.role).trim() : '';
	const roleLabel =
		roleBase || (input.isCurrent === true ? 'Current employment' : input.isCurrent === false ? 'Previous employment' : null);

	const relType: ProfileRelationType =
		orgType === 'education' ? 'alumni_or_faculty' : 'employed_by';

	const evidenceParts = [
		input.notes ? String(input.notes).trim() : '',
		locClean ? `branch=${locClean}` : '',
		input.isCurrent === true ? 'status=current' : input.isCurrent === false ? 'status=previous' : '',
	].filter(Boolean);

	const startDate = input.startDate
		? normalizeIsoDate(String(input.startDate).trim()).date
		: null;
	const endDate = input.endDate ? normalizeIsoDate(String(input.endDate).trim()).date : null;

	const linkId = upsertProfileLink(
		{
			fromProfileId: person.id,
			toProfileId: orgProfile.id,
			relationType: relType,
			roleLabel,
			startDate,
			endDate,
			status: 'verified',
			confidence: 0.95,
			angle: orgType === 'education' ? 'academic_research' : orgType === 'government' ? 'policy' : 'corporate',
			sourceCorpus: corpus,
			evidenceNote: evidenceParts.join('; ') || `Employment at ${orgName}`,
			// Keep distinct dated stints at the same org (e.g. three gubernatorial terms).
			dedupeHint: `emp-stint:${startDate || ''}:${endDate || ''}:${roleLabel || ''}`,
		},
		db,
	);

	// Timeline employment spans are synced from links on person timeline GET
	// (syncEmploymentSpansToTimeline) — avoid a second parallel write here.

	return { linkId, orgProfile };
}

/** Major identity schemes; ticker overlap is supporting evidence, not an independent merge key. */
export const MAJOR_IDENTITY_SCHEMES = [
	'finra_crd',
	'sec_cik',
	'ticker',
	'irs_ein',
	'us_ssn',
	'us_itin',
	'national_tin',
	'national_id',
	'isni',
	'viaf',
	'npi',
	'cusip',
	'orcid',
	'wikidata',
	'us_passport',
	'driver_license',
] as const;

export type MajorIdentityScheme = (typeof MAJOR_IDENTITY_SCHEMES)[number];

function countOfficialNameIds(profileId: string, db: DatabaseSync): number {
	const row = db
		.prepare(
			`SELECT COUNT(*) AS n FROM profile_identifiers
       WHERE profile_id = ?
         AND lower(scheme) IN ('finra_crd','sec_cik','ticker','irs_ein','us_ssn','us_itin','national_tin','national_id','isni','viaf','npi','cusip','orcid','ror','wikidata','us_passport','driver_license')`,
		)
		.get(profileId) as { n?: number } | undefined;
	return Number(row?.n || 0);
}

/** Map of scheme → distinct identifier values for a profile. */
export function getMajorIdentityMap(
	profileId: string,
	dbOverride?: DatabaseSync,
): Map<string, Set<string>> {
	const db = dbOverride || getProfilesDb();
	const out = new Map<string, Set<string>>();
	const rows = db
		.prepare(
			`SELECT lower(i.scheme) AS scheme, i.value AS value,
              json_extract(p.metadata_json, '$.exchange') AS exchange
       FROM profile_identifiers i
       JOIN profiles p ON p.id = i.profile_id
       WHERE i.profile_id = ?
         AND lower(i.scheme) IN ('finra_crd','sec_cik','ticker','irs_ein','us_ssn','us_itin','national_tin','national_id','isni','viaf','npi','cusip','orcid','wikidata','us_passport','driver_license')`,
		)
		.all(profileId) as Array<{ scheme?: string; value?: string; exchange?: string | null }>;
	for (const r of rows) {
		const scheme = String(r.scheme || '').trim();
		if (!scheme) continue;
		// Tickers match only as country + market + symbol. A bare symbol,
		// or the same symbol on another venue, is a different identifier.
		let value = String(r.value || '').trim().toLowerCase();
		if (scheme === 'ticker') {
			value = tickerListingKey(resolveTickerListing(String(r.value || ''), r.exchange));
		}
		if (!value) continue;
		const set = out.get(scheme) || new Set<string>();
		set.add(value);
		out.set(scheme, set);
	}
	return out;
}

/** True when the profile has at least one strict/major public identity (CRD, CIK, ticker, EIN, ORCID, Wikidata, …). */
export function profileHasStrictIdentity(
	profileId: string,
	dbOverride?: DatabaseSync,
): boolean {
	const map = getMajorIdentityMap(profileId, dbOverride);
	for (const vals of map.values()) {
		if (vals.size > 0) return true;
	}
	return false;
}

/** Shared ticker listings count only when firm names also match; other shared IDs count directly. */
export function profilesShareMajorIdentity(
	aId: string,
	bId: string,
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride || getProfilesDb();
	const a = getMajorIdentityMap(aId, db);
	const b = getMajorIdentityMap(bId, db);
	let sharedTicker = false;
	for (const [scheme, vals] of a) {
		const other = b.get(scheme);
		if (!other) continue;
		for (const v of vals) {
			if (!other.has(v)) continue;
			if (scheme === 'ticker') {
				sharedTicker = true;
			} else {
				return true;
			}
		}
	}
	if (!sharedTicker) return false;
	const profileA = getProfile(aId, db);
	const profileB = getProfile(bId, db);
	return Boolean(
		profileA &&
			profileB &&
			profileA.profileType === 'firm' &&
			profileB.profileType === 'firm' &&
			normalizeText(profileA.name) === normalizeText(profileB.name),
	);
}

/**
 * Conflicting strong IDs block merges; a ticker conflict also blocks unless another major ID is shared.
 */
export function profilesHaveConflictingMajorIds(
	aId: string,
	bId: string,
	dbOverride?: DatabaseSync,
): boolean {
	const db = dbOverride || getProfilesDb();
	const a = getMajorIdentityMap(aId, db);
	const b = getMajorIdentityMap(bId, db);
	let tickerConflict = false;
	let sharedNonTickerIdentity = false;
	for (const scheme of MAJOR_IDENTITY_SCHEMES) {
		const av = a.get(scheme);
		const bv = b.get(scheme);
		if (!av?.size || !bv?.size) continue;
		let shared = false;
		for (const v of av) {
			if (bv.has(v)) {
				shared = true;
				break;
			}
		}
		if (!shared) {
			if (scheme === 'ticker') {
				tickerConflict = true;
				continue;
			}
			return true;
		}
		if (scheme !== 'ticker') sharedNonTickerIdentity = true;
	}
	return tickerConflict && !sharedNonTickerIdentity;
}

/**
 * Canonical display name for a merge: prefer the name tied to official IDs;
 * otherwise the longer name. Shorter / non-canonical forms become other_name aliases.
 */
function pickMergeCanonicalName(
	aName: string,
	bName: string,
	aOfficialIds: number,
	bOfficialIds: number,
): { canonical: string; otherNames: string[] } {
	const a = String(aName || '').trim();
	const b = String(bName || '').trim();
	if (!a && !b) return { canonical: '', otherNames: [] };
	if (!a) return { canonical: b, otherNames: [] };
	if (!b) return { canonical: a, otherNames: [] };
	const same = a.toLowerCase() === b.toLowerCase();
	if (aOfficialIds > 0 && bOfficialIds === 0) {
		return { canonical: a, otherNames: same ? [] : [b] };
	}
	if (bOfficialIds > 0 && aOfficialIds === 0) {
		return { canonical: b, otherNames: same ? [] : [a] };
	}
	// Both (or neither) have official IDs → longest display name wins.
	if (b.length > a.length) return { canonical: b, otherNames: same ? [] : [a] };
	if (a.length > b.length) return { canonical: a, otherNames: same ? [] : [b] };
	return { canonical: a, otherNames: same ? [] : [b] };
}

/**
 * Merge `mergeIdOrSlug` into `keepIdOrSlug`: transfers aliases, identifiers, locations,
 * timeline entries, links (deduped, no self-loops), alignment candidates, and metadata
 * (corpora/categoryTags/summary/dates), picks canonical display name (official-ID name or
 * longest), stores the shorter as other_name, and deletes the duplicate `merge` profile.
 *
 * If the merge target has official IDs and keep does not (or has a longer legal name when
 * ID counts tie), roles are swapped so the stronger card’s slug survives.
 */
export function mergeProfiles(
	keepIdOrSlug: string,
	mergeIdOrSlug: string,
	dbOverride?: DatabaseSync,
	opts?: {
		/** Honor the caller's explicit keepId/keep.name instead of auto-swapping by official ID count or longest name. */
		preferKeep?: boolean;
		/** Allow merging even when both profiles carry distinct major IDs (explicit manual override). */
		force?: boolean;
	},
): { kept: Profile; mergedId: string; mergedName: string } | null {
	const db = dbOverride ?? getProfilesDb();
	let keep = getProfile(keepIdOrSlug, db);
	let merge = getProfile(mergeIdOrSlug, db);
	if (!keep || !merge || keep.id === merge.id) return null;

	// Never collapse entities with conflicting major IDs unless the user explicitly forced a manual merge.
	if (!opts?.force && profilesHaveConflictingMajorIds(keep.id, merge.id, db)) {
		return null;
	}

	// Swap keep/merge only when the merge target has more official IDs (skipped when user explicitly picked keepId).
	let keepOfficial = countOfficialNameIds(keep.id, db);
	let mergeOfficial = countOfficialNameIds(merge.id, db);
	if (!opts?.preferKeep && mergeOfficial > keepOfficial) {
		const tmp = keep;
		keep = merge;
		merge = tmp;
		const tmpN = keepOfficial;
		keepOfficial = mergeOfficial;
		mergeOfficial = tmpN;
	}

	const runMerge = (tx: DatabaseSync) => {
		const now = new Date().toISOString();

		// 1. Merge metadata with per-scalar provenance (losers → fieldSources[].alternates)
		const keepCorpusHint =
			(Array.isArray(keep.metadata.corpora) && keep.metadata.corpora[0]
				? String(keep.metadata.corpora[0])
				: null) || null;
		const mergeCorpusHint =
			(Array.isArray(merge.metadata.corpora) && merge.metadata.corpora[0]
				? String(merge.metadata.corpora[0])
				: null) || null;
		const mergedMeta: Record<string, unknown> = mergeMetadataWithProvenance(
			keep.metadata,
			merge.metadata,
			{
				preferKeep: Boolean(opts?.preferKeep),
				prefer: opts?.preferKeep ? 'keep' : undefined,
				keepCorpus: keepCorpusHint,
				mergeCorpus: mergeCorpusHint,
				keepProfileId: keep.id,
				mergeProfileId: merge.id,
				now,
			},
		);

		// Prefer an official company website as primary; secondary urls stay as identifiers.
		const keepUrlRows = tx
			.prepare(
				`SELECT value FROM profile_identifiers WHERE profile_id = ? AND scheme = 'url'`,
			)
			.all(keep.id) as Array<{ value: string }>;
		const mergeUrlRows = tx
			.prepare(
				`SELECT value FROM profile_identifiers WHERE profile_id = ? AND scheme = 'url'`,
			)
			.all(merge.id) as Array<{ value: string }>;
		const metaUrlCandidates = [
			mergedMeta.website,
			mergedMeta.companyUrl,
			mergedMeta.websiteUrl,
			mergedMeta.homepage,
			keep.metadata.website,
			keep.metadata.companyUrl,
			merge.metadata.website,
			merge.metadata.companyUrl,
		];
		if (!isNewsRssHistoricProfile(keep.profileType, mergedMeta)) {
			const preferredWebsite = pickPreferredWebsiteUrl([
				...keepUrlRows.map((r) => r.value),
				...mergeUrlRows.map((r) => r.value),
				...metaUrlCandidates.map((v) => (typeof v === 'string' ? v : null)),
			]);
			if (preferredWebsite) {
				mergedMeta.website = preferredWebsite;
				mergedMeta.companyUrl = preferredWebsite;
			}
		} else {
			delete mergedMeta.website;
			delete mergedMeta.companyUrl;
		}

		const nextStatus: ProfileStatus =
			keep.status === 'pinned' || merge.status === 'pinned' ? 'pinned' : keep.status;
		// Keep both summaries when each has unique content (do not drop the shorter side).
		// Strip embedded images / data-URIs so merged overview text stays prose-only.
		const stripSummaryImages = (s: string) =>
			String(s || '')
				.replace(/!\[[^\]]*]\(\s*(?:data:image\/[^)\s]+|[^)\s]+\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?)(?:\?[^)\s]*)?)\s*\)/gi, '')
				.replace(/<img\b[^>]*>/gi, '')
				.replace(/data:image\/[a-z0-9+.-]+;base64,[a-z0-9+/=\s]+/gi, '')
				.replace(/\n{3,}/g, '\n\n')
				.trim();
		const keepSum = stripSummaryImages(keep.summary);
		const mergeSum = stripSummaryImages(merge.summary);
		let nextSummary = keepSum || mergeSum;
		if (keepSum && mergeSum) {
			const keepNorm = keepSum.toLowerCase();
			const mergeNorm = mergeSum.toLowerCase();
			if (keepNorm === mergeNorm) {
				nextSummary = keepSum.length >= mergeSum.length ? keepSum : mergeSum;
			} else if (keepNorm.includes(mergeNorm)) {
				nextSummary = keepSum;
			} else if (mergeNorm.includes(keepNorm)) {
				nextSummary = mergeSum;
			} else {
				nextSummary = `${keepSum}\n\n${mergeSum}`;
			}
		}
		const nextStart =
			keep.startDate && merge.startDate
				? keep.startDate < merge.startDate
					? keep.startDate
					: merge.startDate
				: keep.startDate || merge.startDate;
		const nextEnd =
			keep.endDate && merge.endDate
				? keep.endDate > merge.endDate
					? keep.endDate
					: merge.endDate
				: keep.endDate || merge.endDate;

		const namePick = opts?.preferKeep
			? {
					canonical: keep.name,
					otherNames:
						merge.name.trim() &&
						merge.name.trim().toLowerCase() !== keep.name.trim().toLowerCase()
							? [merge.name.trim()]
							: [],
				}
			: pickMergeCanonicalName(
					keep.name,
					merge.name,
					keepOfficial,
					mergeOfficial,
				);
		const canonicalName = namePick.canonical || keep.name;
		mergedMeta.mergeCanonicalNameRule = opts?.preferKeep
			? 'manual_keep'
			: keepOfficial !== mergeOfficial
				? 'official_id'
				: 'longest_name';
		if (keep.profileType === 'historic_event' || merge.profileType === 'historic_event') {
			mergedMeta.datePrecision = datePrecisionFromStartDate(nextStart);
		}

		tx.prepare(
			`UPDATE profiles
       SET name = ?, normalized_name = ?, status = ?, summary = ?, start_date = ?, end_date = ?, metadata_json = ?, updated_at = ?
       WHERE id = ?`,
		).run(
			canonicalName,
			normalizeText(canonicalName),
			nextStatus,
			nextSummary,
			nextStart,
			nextEnd,
			JSON.stringify(mergedMeta),
			now,
			keep.id,
		);

		// 2. Shorter / non-canonical names → other_name; transfer all aliases from merge
		for (const other of namePick.otherNames) {
			addAlias(
				{
					profileId: keep.id,
					alias: other,
					aliasKind: 'other_name',
					confidence: 0.95,
				},
				tx,
			);
		}
		// If keep's original name lost the display slot, keep it as other_name too.
		if (
			keep.name.trim() &&
			keep.name.trim().toLowerCase() !== canonicalName.trim().toLowerCase()
		) {
			addAlias(
				{
					profileId: keep.id,
					alias: keep.name.trim(),
					aliasKind: 'other_name',
					confidence: 0.95,
				},
				tx,
			);
		}
		const mergeAliases = tx
			.prepare('SELECT alias, alias_kind, confidence, source_corpus FROM profile_aliases WHERE profile_id = ?')
			.all(merge.id) as Array<Record<string, unknown>>;
		for (const a of mergeAliases) {
			const alias = String(a.alias || '').trim();
			if (!alias) continue;
			const kindRaw = String(a.alias_kind || 'name');
			const kind =
				alias.toLowerCase() === canonicalName.trim().toLowerCase()
					? ('name' as AliasKind)
					: kindRaw === 'name' &&
						  namePick.otherNames.some((o) => o.toLowerCase() === alias.toLowerCase())
						? ('other_name' as AliasKind)
						: (kindRaw as AliasKind);
			addAlias(
				{
					profileId: keep.id,
					alias,
					aliasKind: kind,
					confidence: Number(a.confidence ?? 1),
					sourceCorpus: a.source_corpus != null ? String(a.source_corpus) : null,
				},
				tx,
			);
		}

		// 3. Move identifiers (ignore duplicates). URLs: keep all distinct values;
		// preferred official site is already written to metadata.website / companyUrl.
		const mergeIdents = tx
			.prepare('SELECT scheme, value, source_corpus FROM profile_identifiers WHERE profile_id = ?')
			.all(merge.id) as Array<Record<string, unknown>>;
		for (const i of mergeIdents) {
			addIdentifier(
				{
					profileId: keep.id,
					scheme: String(i.scheme) as IdentifierScheme,
					value: String(i.value),
					sourceCorpus: i.source_corpus != null ? String(i.source_corpus) : null,
				},
				tx,
			);
		}
		// Recompute preferred website after identifier transfer (merge may have added a better url).
		if (!isNewsRssHistoricProfile(keep.profileType, mergedMeta)) {
			const allUrlRows = tx
				.prepare(
					`SELECT value FROM profile_identifiers WHERE profile_id = ? AND scheme = 'url'`,
				)
				.all(keep.id) as Array<{ value: string }>;
			const preferredAfter = pickPreferredWebsiteUrl([
				...allUrlRows.map((r) => r.value),
				typeof mergedMeta.website === 'string' ? mergedMeta.website : null,
				typeof mergedMeta.companyUrl === 'string' ? mergedMeta.companyUrl : null,
			]);
			if (preferredAfter && preferredAfter !== mergedMeta.website) {
				mergedMeta.website = preferredAfter;
				mergedMeta.companyUrl = preferredAfter;
				tx.prepare(
					`UPDATE profiles SET metadata_json = ?, updated_at = ? WHERE id = ?`,
				).run(JSON.stringify(mergedMeta), new Date().toISOString(), keep.id);
			}
		} else if (mergedMeta.website || mergedMeta.companyUrl) {
			delete mergedMeta.website;
			delete mergedMeta.companyUrl;
			tx.prepare(
				`UPDATE profiles SET metadata_json = ?, updated_at = ? WHERE id = ?`,
			).run(JSON.stringify(mergedMeta), new Date().toISOString(), keep.id);
		}

		// 4. Move locations (ignore duplicates)
		const mergeLocs = tx
			.prepare(
				'SELECT raw, city, county, state, country, lat, lon, role, source_corpus, confirmed FROM profile_locations WHERE profile_id = ?',
			)
			.all(merge.id) as Array<Record<string, unknown>>;
		for (const loc of mergeLocs) {
			addLocation(
				{
					profileId: keep.id,
					raw: String(loc.raw),
					city: loc.city != null ? String(loc.city) : null,
					county: loc.county != null ? String(loc.county) : null,
					state: loc.state != null ? String(loc.state) : null,
					country: loc.country != null ? String(loc.country) : null,
					lat: loc.lat != null ? Number(loc.lat) : null,
					lon: loc.lon != null ? Number(loc.lon) : null,
					role: String(loc.role || 'associated') as LocationRole,
					sourceCorpus: loc.source_corpus != null ? String(loc.source_corpus) : null,
					confirmed: Boolean(loc.confirmed),
				},
				tx,
			);
		}

		// 5. Re-attach timeline entries (re-keying dedupe_key via upsert)
		const mergeTimeline = tx
			.prepare('SELECT * FROM timeline_entries WHERE profile_id = ?')
			.all(merge.id) as Array<Record<string, unknown>>;
		for (const te of mergeTimeline) {
			upsertTimelineEntry(
				{
					profileId: keep.id,
					eventDate: te.event_date != null ? String(te.event_date) : null,
					datePrecision: String(te.date_precision || 'day') as DatePrecision,
					endDate: te.end_date != null ? String(te.end_date) : null,
					title: String(te.title),
					summary: String(te.summary || ''),
					angle: String(te.angle || 'general') as TimelineAngle,
					entryKind: String(te.entry_kind || 'event') as TimelineEntryKind,
					geoKey: te.geo_key != null ? String(te.geo_key) : null,
					geoLabel: te.geo_label != null ? String(te.geo_label) : null,
					confidence: Number(te.confidence ?? 1),
					sourceCorpus: String(te.source_corpus),
					sourceRecordId: te.source_record_id != null ? String(te.source_record_id) : null,
					metadata: safeJsonParse<Record<string, unknown>>(te.metadata_json, {}),
				},
				tx,
			);
		}

		// 6. Rewrite profile_links (skip self-loops, dedupe via upsertProfileLink)
		const mergeLinks = tx
			.prepare('SELECT * FROM profile_links WHERE from_profile_id = ? OR to_profile_id = ?')
			.all(merge.id, merge.id) as Array<Record<string, unknown>>;
		for (const l of mergeLinks) {
			const nextFrom = String(l.from_profile_id) === merge.id ? keep.id : String(l.from_profile_id);
			const nextTo = String(l.to_profile_id) === merge.id ? keep.id : String(l.to_profile_id);
			if (nextFrom === nextTo) continue;
			upsertProfileLink(
				{
					fromProfileId: nextFrom,
					toProfileId: nextTo,
					relationType: String(l.relation_type) as ProfileRelationType,
					roleLabel: l.role_label != null ? String(l.role_label) : null,
					startDate: l.start_date != null ? String(l.start_date) : null,
					endDate: l.end_date != null ? String(l.end_date) : null,
					status: String(l.status || 'observed') as LinkStatus,
					confidence: Number(l.confidence ?? 0.8),
					angle: String(l.angle || 'general') as TimelineAngle,
					sourceCorpus: String(l.source_corpus),
					sourceRecordId: l.source_record_id != null ? String(l.source_record_id) : null,
					evidenceNote: String(l.evidence_note || ''),
				},
				tx,
			);
		}

		// 7. Delete alignments directly linking keep <-> merge, and delete the merged profile (cascade cleans remaining rows)
		tx.prepare(
			`DELETE FROM alignment_candidates
       WHERE (left_profile_id = ? AND right_profile_id = ?)
          OR (left_profile_id = ? AND right_profile_id = ?)`,
		).run(keep.id, merge.id, merge.id, keep.id);

		tx.prepare('DELETE FROM profiles WHERE id = ?').run(merge.id);

		// 8. Touch keep last so left-panel browse floats it above ingest churn
		const touchAt = new Date().toISOString();
		touchProfilesForUserAction([keep.id], tx, touchAt);
	};

	if (dbOverride) {
		runMerge(dbOverride);
	} else {
		db.exec('BEGIN IMMEDIATE;');
		try {
			runMerge(db);
			db.exec('COMMIT;');
		} catch (error) {
			try {
				db.exec('ROLLBACK;');
			} catch {
				/* ignore */
			}
			throw error;
		}
	}

	const kept = getProfile(keep.id, db);
	if (!kept) return null;
	if (!dbOverride) invalidateProfileStatsCache();
	return { kept, mergedId: merge.id, mergedName: merge.name };
}

export function getProfileStats(opts?: { fresh?: boolean }): ProfileStats {
	const now = Date.now();
	const cached = gStats.__researchProfileStatsCache;
	if (!opts?.fresh && cached && cached.expiresAt > now) {
		return cached.stats;
	}
	const db = getProfilesDb();
	const byType: Record<ProfileType, number> = {
		person: 0,
		firm: 0,
		education: 0,
		nonprofit: 0,
		medical_hospital: 0,
		government: 0,
		region: 0,
		structure: 0,
		historic_event: 0,
	};

	const typeRows = db
		.prepare('SELECT profile_type, COUNT(*) AS c FROM profiles GROUP BY profile_type')
		.all() as Array<{ profile_type: string; c: number }>;
	let totalProfiles = 0;
	for (const r of typeRows) {
		const t = r.profile_type as ProfileType;
		if (t in byType) byType[t] = Number(r.c || 0);
		totalProfiles += Number(r.c || 0);
	}

	const countOf = (table: string): number =>
		Number((db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c?: number })?.c || 0);

	const alignmentsByStatus: Record<AlignmentStatus, number> = {
		proposed: 0,
		confirmed: 0,
		dismissed: 0,
	};
	for (const r of db
		.prepare('SELECT status, COUNT(*) AS c FROM alignment_candidates GROUP BY status')
		.all() as Array<{ status: string; c: number }>) {
		if (r.status in alignmentsByStatus) {
			alignmentsByStatus[r.status as AlignmentStatus] = Number(r.c || 0);
		}
	}

	const alignmentsByKind: Record<string, number> = {};
	for (const r of db
		.prepare('SELECT alignment_kind, COUNT(*) AS c FROM alignment_candidates GROUP BY alignment_kind')
		.all() as Array<{ alignment_kind: string; c: number }>) {
		alignmentsByKind[String(r.alignment_kind)] = Number(r.c || 0);
	}

	const corpora = (
		db
			.prepare('SELECT corpus, COUNT(*) AS records FROM source_records GROUP BY corpus ORDER BY records DESC')
			.all() as Array<{ corpus: string; records: number }>
	).map((r) => ({ corpus: String(r.corpus), records: Number(r.records || 0) }));

	const softJournalismCount = Number(
		(
			db
				.prepare(
					`SELECT COUNT(*) AS c FROM profiles
           WHERE status = 'archived'
             AND json_extract(metadata_json, '$.newsSkipReason') = 'soft_journalism'`,
				)
				.get() as { c?: number } | undefined
		)?.c || 0,
	);

	const stats: ProfileStats = {
		totalProfiles,
		byType,
		totalAliases: countOf('profile_aliases'),
		totalIdentifiers: countOf('profile_identifiers'),
		totalLocations: countOf('profile_locations'),
		totalSourceRecords: countOf('source_records'),
		totalTimelineEntries: countOf('timeline_entries'),
		totalLinks: countOf('profile_links'),
		totalAlignments: countOf('alignment_candidates'),
		alignmentsByStatus,
		alignmentsByKind,
		corpora,
		path: getProfilesDir(),
	};
	gStats.__researchProfileStatsCache = {
		stats,
		softJournalismCount,
		expiresAt: now + PROFILE_STATS_TTL_MS,
	};
	return stats;
}

export { rowToAlignment, rowToLink, rowToProfile, rowToTimeline };
