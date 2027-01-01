/**
 * Automatic background validation, API/RSS cross-check, internet crawl (websites, PDFs,
 * data layers), Ollama "auto" milestone synthesis, and named-entity discovery pipeline.
 *
 * Triggered asynchronously via Next.js `after(...)` whenever a profile is created
 * (`POST /api/profiles`) or updated (`PATCH /api/profiles/[id]`).
 *
 * Stages:
 *  1) Local validation: enrichProfile (Kiwix/Wiki, BrokerCheck, Knowledge SQLite, Bryan UCC,
 *     Free Org Enrich) + duplicate/alignment check + local RSS historic_event cross-linking.
 *  2) External APIs & RSS: Wikipedia / Wikidata + ProPublica + Texas Comptroller + **FDIC
 *     BankFind** (CERT / FED_RSSD / LEI / UNINUM / HoldCo RSSD) + extract IDs from summary
 *     into Sources & Identifiers **before** crawl.
 *  3) Internet crawl: SearXNG name+ID combo queries (FDIC/RSSD/LEI/OCC/CRD/CIK/…) first,
 *     then broader name/history; fetch_url for HTML/PDFs/data layers. Mid-crawl discoveries
 *     deepen and persist new bank IDs.
 *  4) Ollama "auto" model synthesis (via existing `orchestrator.ts` `routeResearchModel` +
 *     optional `runResearchAgent({ model: 'auto' })` fallback): extracts grounded dated
 *     milestones, structured identifiers[] (Wikidata/EIN/CIK/CRD/…), and named entities
 *     across all profile categories.
 *  5) Timeline & entity graph update: adds dated milestones to `timeline_entries` (and
 *     upgrades sparse Overview summaries into lead + ## Timeline), then runs Strong ID +
 *     Fuzzy Name Matching (`identity.ts`) on every discovered entity to either UPDATE an
 *     existing profile or CREATE a new linked profile with its own milestone timeline.
 *  6) Employment tenure hydrate: SearXNG newsroom/bio + Ollama fills missing employed_by
 *     start dates on Connected Profiles (C-Suite / board / executives).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import {
	inferMissingProfileDatesFromEvidence,
	lookupProPublicaByNameOrEin,
	lookupTexasComptrollerEntity,
	resolveEntityStartEndDates,
	buildProfileEraWindow,
	personSkipsCurrentIdentitySources,
	CURRENT_IDENTITY_URL_RE,
	evidenceIncompatibleWithProfileEra,
	extractLifeYearsFromEvidenceText,
	type ProPublicaOrgHit,
} from '@/lib/research/profiles/dateResolver';
import { enrichProfile } from '@/lib/research/profiles/enrich';
import {
	formatOkOilProbeForOllama,
	probeOkOilAndMineralsApi,
	type OkOilApiProbe,
} from '@/lib/research/profiles/okOilEnrich';
import {
	buildProfileIdentityContext,
	evaluateIdentityMatch,
	hasStrongLocationAlignments,
} from '@/lib/research/profiles/identity';
import { verifyPersonIdentityWithOllama } from '@/lib/research/profiles/ollamaIdentityVerify';
import { messageParsesAsJsonObject, ollamaChatCached } from '@/lib/research/profiles/ollamaCallCache';
import {
	capToSingleLinkedInProfileUrl,
	isLinkedInProfileUrl,
} from '@/lib/research/profiles/linkedInProfileGuard';
import {
	classifyOrgType,
	isCareOfOrRollHeaderAlias,
	looksLikeCalendarDateName,
	looksLikeMoneyOrMetricAmountName,
	looksLikePhoneNumberName,
	looksLikeTooShortOrNonEntityMentionName,
	addressesShareBuilding,
	collapseDuplicateStreetSuffix,
	makeProfileSlug,
	normalizeIsoDate,
	normalizeText,
	sha256Key,
	stripCareOfFromPersonName,
	stripLegalSuffixes,
	stripPersonCredentialSuffixes,
	stripRollNoiseFromPersonSearchName,
} from '@/lib/research/profiles/normalize';
import {
	addAlias,
	addIdentifier,
	addLocation,
	addPersonEmployment,
	findExistingOrgByNameOrAlias,
	findExistingProfileDuplicate,
	findProfileByStrictIdentifier,
	getProfile,
	getProfileDetail,
	recordDuplicateAlignmentCandidates,
	updateProfileFields,
	upsertAlignmentCandidate,
	upsertProfile,
	upsertProfileLink,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';
import { hydrateParcelIdentityAndDeeds } from '@/lib/research/profiles/parcelDeedHydrate';
import { hydrateExternalDeedsForBrandNew } from '@/lib/research/profiles/externalDeedHydrate';
import {
	ensureSummaryTimelineNewestFirst,
	mergeOverviewTimelineMilestones,
	syncSummaryTimelineToEntries,
} from '@/lib/research/profiles/syncSummaryTimeline';
import {
	extractLeadOnlyForEvidence,
	isJunkMilestoneClaim,
	sanitizeLeadText,
	sanitizeMilestoneClaim,
	stripEmptyTimelineHeadingFromSummary,
	stripThinStubPlaceholderFromSummary,
} from '@/lib/research/profiles/claimSanitize';
import {
	CHAIR_BOARD_LEADERSHIP_INSTRUCTIONS,
	DENSE_TIMELINE_HYDRATE_INSTRUCTIONS,
	detectPersonMultiMatchMashup,
	validatePersonFinalContentConsistency,
	stripFinraBleedFromPersonSynthesis,
	PRE_MODERN_SECURITIES_ERA_YEAR,
	EVENT_ACTOR_GATE_PIPELINE_INSTRUCTIONS,
	FAST_TIMELINE_SCAN_INSTRUCTIONS,
	HYDRATION_GUARDRAILS_SYSTEM,
	RAW_GROUNDED_OUTPUT_SYSTEM,
	INVESTOR_DONOR_LEADERSHIP_INSTRUCTIONS,
	LAW_FIRM_COLLECTION_COUNSEL_INSTRUCTIONS,
	PERSON_IDENTITY_KINSHIP_PIPELINE_INSTRUCTIONS,
} from '@/lib/research/profiles/hydrationGuardrails';
import { evaluateEventActorGate } from '@/lib/research/profiles/eventActorGate';
import { runFamilyHistoryResearch } from '@/lib/research/profiles/familyHistoryAgent';
import {
	cadOwnerIsTaxRollMultiOwner,
	needsNameRepair,
} from '@/lib/research/profiles/cadOwnerClassify';
import {
	ingestMatchedMilestone,
	loadNotableProfilesForMatching,
	resolveCandidateProfiles,
	type NotableProfileRef,
} from '@/lib/research/profiles/appendMatchedMilestones';
import {
	replaceLandDeedsWithTimelinePointer,
	upgradeOverviewDeedBulletsFromLandRecords,
} from '@/lib/research/profiles/deedSummaryPins';
import { summaryAlreadyHasTimelinedView } from '@/lib/research/profiles/historicEventTimeline';
import {
	mergeProfileSummaries,
	pushSummaryAlternate,
	restoreDroppedLinks,
	summaryHasCuratedInternalLinks,
} from '@/lib/research/profiles/mergeProfileSummaries';
import {
	buildStrongAnchorDeepenQueries,
	collectStrongAnchors,
	contentMatchesStrongAnchors,
	discoverStrongAnchorsFromText,
	mergeNewAnchors,
	primaryStrongAnchors,
	STRICT_ID_ANCHOR_KINDS,
	strictAnchorLookupValue,
	strictAnchorScheme,
	type StrongAnchor,
} from '@/lib/research/profiles/strongIdentityAnchors';
import { extractRegulatoryIdsFromText } from '@/lib/research/profiles/extractRegulatoryIds';
import {
	formatFdicHitForEvidence,
	lookupFdicInstitution,
	type FdicInstitutionHit,
} from '@/lib/research/profiles/fdicBankFind';
import { resolveIdentifierSchemeForProfileType } from '@/lib/research/profiles/identifierSchemePolicy';
import { hydrateEmploymentTenuresForProfile } from '@/lib/research/profiles/hydrateEmploymentTenures';
import { hydrateEntityValuationsForProfile } from '@/lib/research/profiles/entityValuations';
import {
	envTwoSpeedOnHydrate,
	runTwoSpeedEntityProfile,
} from '@/lib/research/profiles/twoSpeedEntityProfile';
import {
	finishStagingJob,
	isStagingJobCancelRequested,
	startStagingJob,
	STAGING_BATCH_OLLAMA_HINT,
	updateStagingJob,
} from '@/lib/research/profiles/stagingDb';
import {
	endPipelineSpan,
	PipelineRunTrace,
	stageForAutoResearchStep,
	type PipelineToolCall,
} from '@/lib/research/profiles/pipelineSpans';
import type {
	IdentifierScheme,
	ProfileDetail,
	ProfileRelationType,
	ProfileType,
} from '@/lib/research/profiles/types';
import {
	assistantMessageText,
	findInstalledDecisionModel,
	ollamaChat,
	ollamaDecide,
	ollamaTags,
} from '@/lib/research/ollama';
import {
	applyCreateGateToMintAction,
	runChartStudioCreateGate,
} from '@/lib/research/profiles/chartStudioCreateGate';
import {
	finishOllamaActivity,
	getResearchStopGeneration,
	isResearchStopLatched,
	isResearchStopGenerationStale,
	ResearchStopAbortError,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivity';
import {
	appendLiveCrawlEvent,
	beginLiveCrawlSession,
} from '@/lib/research/liveCrawlLog';
import {
	RESEARCH_AUTO_MODEL,
	routeResearchModel,
} from '@/lib/research/orchestrator';
import { runResearchAgent } from '@/lib/research/agent';
import { runResearchTool } from '@/lib/research/tools';
import { searchWeb, type WebSearchHit } from '@/lib/research/webSearch';
import { parseRegionPlaceHints } from '@/lib/research/profiles/seedQueryBuilder';

const UA = 'AI-Research-Tool/1.0 (local research; +http://localhost:3333)';
const PIPELINE_CORPUS = 'auto-profile-pipeline';
const COOLDOWN_MS = Math.max(15_000, Number(process.env.AUTO_RESEARCH_COOLDOWN_MS || 90_000));
const MAX_CRAWL_URLS = Math.max(1, Math.min(8, Number(process.env.AUTO_RESEARCH_MAX_URLS || 6)));
/** Per-URL excerpt budget fed into hydrate synthesis (was hard-capped at 2400). */
const CRAWL_EXCERPT_CHARS = Math.max(
	2_400,
	Math.min(16_000, Number(process.env.AUTO_RESEARCH_CRAWL_EXCERPT_CHARS || 7_200)),
);
const CRAWL_BODY_CHARS = Math.max(
	1_800,
	Math.min(12_000, Number(process.env.AUTO_RESEARCH_CRAWL_BODY_CHARS || 5_400)),
);
const CRAWL_PDF_CHARS = Math.max(
	900,
	Math.min(4_000, Number(process.env.AUTO_RESEARCH_CRAWL_PDF_CHARS || 1_800)),
);
const CRAWL_FETCH_MAX_CHARS = Math.max(
	8_000,
	Math.min(32_000, Number(process.env.AUTO_RESEARCH_CRAWL_FETCH_CHARS || 16_000)),
);
const MAX_ENTITIES = Math.max(4, Math.min(30, Number(process.env.AUTO_RESEARCH_MAX_ENTITIES || 20)));
/** Cap parallel Research & Fill pipelines so Ollama+SQLite do not starve the Profiles UI. */
const MAX_CONCURRENT_AUTO_RESEARCH = Math.max(
	1,
	Math.min(3, Number(process.env.AUTO_RESEARCH_MAX_CONCURRENT || 1)),
);

const VALID_ENTITY_TYPES = new Set<ProfileType>([
	'person',
	'firm',
	'government',
	'nonprofit',
	'education',
	'medical_hospital',
	'historic_event',
	'region',
	'structure',
]);

const NEWS_OUTLET_SKIP_RE =
	/^(?:bbc|bbc news|un news|federal news network|reuters|associated press|ap news|enr|engineering news-record|defense daily|breaking defense|defense one|construction dive|construction exec|construction executive|ground engineering|the guardian|new york times|washington post|bloomberg|cnn|fox news|nbc news|cbs news|abc news|npr|al jazeera|wikipedia|wikidata)$/i;

const GEO_OR_CONCEPT_SKIP_RE =
	/\b(?:ocean|routes?|ring road|neighbourhood|neighborhood|city centre|parliamentary bloc|coalition government|stock exchange index|small island economies|least developed countries|developing countries|regional public prosecutor|public prosecutor|prosecutors?|state-owned media|local authorities)\b/i;

/** Broad/general historical, geographic, demographic, or unnamed institutional terms that must NOT become standalone profiles. */
const GENERAL_TERM_SKIP_RE =
	/^(?:the\s+)?(?:indian territor(?:y|ies)|oklahoma territory|louisiana territory|missouri territory|arkansas territory|northwest territory|western territory|unassigned lands|southeastern united states|southern united states|northern united states|western united states|eastern united states|american south|midwest|great plains|old west|wild west|new england|england\s*(?:&|and)\s*wales|great britain|united kingdom|north america|south america|latin america|middle east|southeast asia|sub-saharan africa|western europe|eastern europe|colonial america|new world|old world|native americans?|american indians?|indigenous peoples?|five civilized tribes|federal government|u\.?s\.?\s+federal government|state government|local government|tribal governments?|indian removal|manifest destiny|reconstruction era|antebellum(?:\s+south)?|gilded age|great depression|progressive era|national advisory council|advisory council|advisory board|executive committee|board of directors|supreme court|district court|federal court|state court|state legislature|congress|senate|parliament|civil war|american civil war|world war|cold war)$/i;

/** Auto-created `region` profiles must name a specific physical/geographic/boundary feature — not a broad historical territory or vague area. */
const SPECIFIC_REGION_CUE_RE =
	/\b(?:aquifer|lake|reservoir|dam|creek|river|basin|watershed|valley|canyon|bay|gulf|strait|island|mountain|peak|ridge|fault|shale|oilfield|gas field|reservation|national park|state park|park|forest|trail|corridor|port|harbor|harbour|canal|mine)\b/i;

/**
 * Auto-created `structure` profiles must name a durable built work / city capital asset
 * (bridge, dam, named building, civic/commercial landmark) — not a bare street situs or house.
 * "Money that doesn't degrade": landmark / commercial / civic buildings tied to the address.
 */
const SPECIFIC_STRUCTURE_CUE_RE =
	/\b(?:bridge|dam|lock|building|tower|skyscraper|courthouse|city hall|town hall|county hall|stadium|arena|coliseum|cathedral|basilica|temple|mosque|synagogue|museum|library|terminal|depot|station|plant|mill|refinery|warehouse|factory|hotel|resort|casino|mall|plaza|centre|complex|campus|headquarters|hq|pier|wharf|lighthouse|monument|memorial|palace|castle|fort|armou?ry|theat(?:re|er)|opera house|auditorium|convention center|civic center|data center|powerhouse|substation|hangar|silo)\b/i;

/** House-number + street-type (or City, ST ZIP) — residential/parcel situs, not a structure card. */
const STREET_ADDRESS_OR_PARCEL_RE =
	/^(?:\d{1,6}[A-Za-z]?(?:-\d{1,4})?\s+).*\b(?:st|street|ave|avenue|av|dr|drive|rd|road|ln|lane|blvd|boulevard|ct|court|cir|circle|way|pl|place|pkwy|parkway|hwy|highway|trl|trail|ter|terrace|loop|run|pass|xing|crossing|fwy|freeway|expy|expressway|aly|alley)\b/i;

const CITY_ST_ZIP_RE = /,\s*[A-Za-z .'-]+,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/;

/** True when the name is a street/parcel situs without a named durable building cue. */
export function looksLikeBareStreetAddressStructure(name: string): boolean {
	const cleaned = String(name || '').replace(/\s+/g, ' ').trim();
	if (!cleaned) return false;
	if (SPECIFIC_STRUCTURE_CUE_RE.test(cleaned)) return false;
	if (STREET_ADDRESS_OR_PARCEL_RE.test(cleaned)) return true;
	if (CITY_ST_ZIP_RE.test(cleaned) && /^\d{1,6}\b/.test(cleaned)) return true;
	return false;
}

/** Structure mint gate: named durable built work only — never bare residential/parcel situs. */
export function structureQualifiesForHydrateMint(name: string): boolean {
	const cleaned = String(name || '').replace(/\s+/g, ' ').trim();
	if (!cleaned) return false;
	if (looksLikeBareStreetAddressStructure(cleaned)) return false;
	return SPECIFIC_STRUCTURE_CUE_RE.test(cleaned);
}

/** Wikipedia leads that explicitly define the subject as a general/umbrella term rather than a specific entity. */
const WIKI_GENERAL_TERM_LEAD_RE =
	/\b(?:is a (?:general |broad |collective |umbrella )?term|are terms? that (?:generally )?describe|refers? generally to|general term for|umbrella term|collective term|loosely defined (?:region|area|territory)|informal (?:region|name|term)|broad geographic(?:al)?|geographical concept)\b/i;

function isGeneralTermEntity(
	name: string,
	profileType: ProfileType,
	wikiExtract?: string | null,
): boolean {
	const cleaned = String(name || '').replace(/\s+/g, ' ').trim();
	if (!cleaned) return true;
	if (GENERAL_TERM_SKIP_RE.test(cleaned)) return true;
	// Broad historical/colonial territories (e.g. "Indian Territory", "Missouri Territory") are general terms, not specific entities.
	if (/\bterritor(?:y|ies)\b/i.test(cleaned)) return true;
	if (profileType === 'region' && !SPECIFIC_REGION_CUE_RE.test(cleaned)) return true;
	// Structures: durable built works only. Do NOT reuse region cues (park/creek/trail) —
	// those match street names and mint bare address cards on thin/unknown hydrate.
	if (profileType === 'structure' && !structureQualifiesForHydrateMint(cleaned)) return true;
	if (wikiExtract) {
		const lead = String(wikiExtract).split(/\n{2,}/)[0]?.slice(0, 420) || '';
		if (WIKI_GENERAL_TERM_LEAD_RE.test(lead)) return true;
	}
	return false;
}

/** Matches laws, treaties, acts, statutes, compacts, or two-party legal disputes ("X v. Y" / "X vs. Y"). */
const LEGAL_STATUTE_OR_DISPUTE_RE =
	/\b(?:law|laws|statute|statutes|treaty|treaties|compact|doctrine|ordinance|case\s+no\.|lawsuit|litigation|settlement\s+agreement)\b|\b(?:act\s+of\s+\d{4}|[A-Z][A-Za-z0-9&'’ -]{1,60}\s+Act(?:\s*\([^)]+\))?)\b|\b[A-Z][A-Za-z0-9.&'’ -]{1,60}\s+(?:v\.|vs\.?|versus)\s+[A-Z][A-Za-z0-9.&'’ -]{1,60}\b/i;

/**
 * Abbreviation-safe sentence splitter that will NOT chop legal citations (`v.`, `vs.`, `No.`, `W.D. Okla.`),
 * federal references (`U.S.`, `U.K.`), honorifics (`Dr.`, `St.`, `Sen.`), or middle initials (`Robert J. Troester`).
 */
function splitSentencesSafe(text: string): string[] {
	const src = String(text || '').replace(/\r/g, '').trim();
	if (!src) return [];
	const out: string[] = [];
	const ABBREV_TAIL_RE =
		/(?:^|[\s([{"'“])(?:U\.S|U\.K|U\.N|D\.C|W\.D|E\.D|N\.D|S\.D|Okla|Tex|Cal|Cir|Dist|Supp|App|Rev|Stat|Fed|Rep|Sen|Gov|Gen|Pres|Hon|Mr|Mrs|Ms|Dr|Prof|St|Mt|Ft|Jr|Sr|Inc|Corp|Ltd|Co|No|Nos|Sec|Art|Ch|Vol|Pt|Ed|Dept|Assn|Assoc|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|v|vs|[A-Z])\.$/i;
	let start = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (ch !== '.' && ch !== '!' && ch !== '?') continue;
		// Include closing quotes/parens right after punctuation
		let end = i + 1;
		while (end < src.length && /[)"'”’\]]/.test(src[end]!)) end++;
		// Must be followed by whitespace + uppercase/digit/quote (or end of string)
		if (end < src.length) {
			if (!/\s/.test(src[end]!)) continue;
			let nextNonWs = end;
			while (nextNonWs < src.length && /\s/.test(src[nextNonWs]!)) nextNonWs++;
			if (nextNonWs < src.length && !/[A-Z0-9"“'‘(\[]/.test(src[nextNonWs]!)) continue;
		}
		const candidate = src.slice(start, end).trim();
		if (ch === '.' && ABBREV_TAIL_RE.test(src.slice(start, i + 1))) {
			continue;
		}
		if (candidate) out.push(candidate);
		start = end;
		while (start < src.length && /\s/.test(src[start]!)) start++;
		i = Math.max(i, start - 1);
	}
	const tail = src.slice(start).trim();
	if (tail) out.push(tail);
	return out;
}

/**
 * Extract any pre-existing summary lines or sentences mentioning laws, treaties, acts,
 * or two-party legal disputes (`v.` / `vs.`) so hydration/summary upgrades NEVER drop them.
 */
function collectLegalContentToPreserve(
	previousSummary: string,
	nextSummary: string,
): { datedBullets: string[]; undatedLines: string[] } {
	const prev = String(previousSummary || '').trim();
	const nextNorm = normalizeText(nextSummary || '');
	if (!prev) return { datedBullets: [], undatedLines: [] };

	const datedBullets: string[] = [];
	const undatedLines: string[] = [];
	const seen = new Set<string>();

	const isAlreadyCovered = (line: string): boolean => {
		const n = normalizeText(line);
		if (!n || n.length < 12) return true;
		if (nextNorm.includes(n.slice(0, 60))) return true;
		// Also check distinctive legal phrases (specific law/act/treaty/vs dispute name)
		const legalMatches = line.match(
			/\b(?:\d{4}\s+[A-Z][A-Za-z0-9&'’ -]{3,60}\s+(?:Law|Act|Treaty)|[A-Z][A-Za-z0-9&'’ -]{2,60}\s+(?:Act|Treaty|Law)(?:\s+of\s+\d{4})?|[A-Z][A-Za-z0-9.&'’ -]{2,50}\s+(?:v\.|vs\.?|versus)\s+[A-Z][A-Za-z0-9.&'’ -]{2,50})\b/g,
		);
		if (legalMatches && legalMatches.length > 0) {
			return legalMatches.every((ph) => nextNorm.includes(normalizeText(ph)));
		}
		return false;
	};

	let inSources = false;
	for (const rawLine of prev.split('\n')) {
		const line = rawLine.trim();
		if (!line) continue;
		if (/^##\s+Sources?\b/i.test(line)) {
			inSources = true;
			continue;
		}
		if (/^##\s+/.test(line)) {
			inSources = false;
			continue;
		}
		if (inSources) continue;

		// Dated markdown bullet: keep intact if it mentions a law/treaty/act/vs dispute
		if (/^[-*•]\s+\*\*[^*]+\*\*/.test(line)) {
			if (LEGAL_STATUTE_OR_DISPUTE_RE.test(line) && !isAlreadyCovered(line)) {
				const k = normalizeText(line).slice(0, 70);
				if (!seen.has(k)) {
					seen.add(k);
					datedBullets.push(line.replace(/^[*•]/, '-'));
				}
			}
			continue;
		}

		// Prose paragraph or undated bullet: check individual sentences
		const cleaned = line.replace(/^[-*•]\s+/, '').trim();
		for (const sent of splitSentencesSafe(cleaned)) {
			if (sent.length < 20 || !LEGAL_STATUTE_OR_DISPUTE_RE.test(sent)) continue;
			if (isAlreadyCovered(sent)) continue;
			const k = normalizeText(sent).slice(0, 70);
			if (seen.has(k)) continue;
			seen.add(k);
			const date = extractMilestoneDateFromText(sent);
			if (date) {
				datedBullets.push(`- **${date}** — ${sent}`);
			} else {
				undatedLines.push(`- ${sent}`);
			}
		}
	}

	return { datedBullets, undatedLines };
}

const HOSPITAL_NAME_CUE_RE =
	/\b(?:hospital|medical|clinic|health|cancer|infirmary|sanatorium|centre|center|veterans affairs|va\b|children'?s|memorial|general|university medical)\b/i;

const EDUCATION_NAME_CUE_RE =
	/\b(?:university|college|institute of technology|school|academy|polytechnic|seminary|faculty|conservatory|mit\b|caltech|eth\b)\b/i;

const DATA_LAYER_URL_RE =
	/(?:\.geojson|\.json|\.csv|\.kml|\.kmz|\.shp|arcgis|mapserver|featureserver|wms|wfs|data\.gov|opendata|hub\.arcgis|catalog\.data|census\.gov\/data|usgs\.gov.*\/fdsnws|sec\.gov\/Archives\/edgar)/i;

const PDF_URL_RE = /\.pdf(?:$|\?|#)/i;

export type AutoResearchStatus = {
	status: 'queued' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';
	trigger: 'create' | 'update' | 'manual';
	startedAt: string;
	finishedAt?: string;
	model?: string | null;
	currentStep?: string | null;
	stepNumber?: number | null;
	totalSteps?: number | null;
	stages: {
		localValidation: {
			enrichValidatedSources: number;
			duplicateAlignments: number;
			rssEventsLinked: number;
			rssFeedHits: number;
			/** Alignments proposed during hydrate Step 2 (incl. shared_affiliation). */
			alignmentProposed?: number;
			/** shared_affiliation kind upserts from shared firm/edu hubs. */
			sharedAffiliation?: number;
			/** Peers scored with bilateral firm/family/ID graph from the other card. */
			graphCorroborated?: number;
			/** Hypothesis soft person↔person links for shared firm hubs. */
			softSharedHubLinks?: number;
		};
		apiLookup: {
			wikipedia: boolean;
			wikidataQid: string | null;
			propublica: boolean;
			/** FDIC BankFind institutions hit (CERT / RSSD / LEI / HoldCo). */
			fdicBankFind?: boolean;
		};
		internetCrawl: {
			queriesRun: number;
			urlsCrawled: number;
			keptUrls?: string[];
			pdfsExtracted: number;
			dataLayersFound: number;
			milestonesAdded: number;
			agentFallbackUsed: boolean;
			/** Peer entity Timeline appends/proposes from extracted milestones (Stage 5 fan-out). */
			peerMilestones?: {
				writes: number;
				cap: number;
				/** Profiles that received an Overview/rail milestone append (not merely proposed). */
				profileIds?: string[];
				slugs?: string[];
			};
		};
		entitiesDiscovered: {
			extracted: number;
			matchedUpdated: number;
			created: number;
			skippedAmbiguous: number;
			skippedMissingDates?: number;
			slugs: string[];
		};
		/** Ollama Stage-4 structured identifiers[] (scheme+value+source) → Sources & Identifiers. */
		identifiersFromModel?: {
			extracted: number;
			persisted: number;
			heldBack: number;
			schemes: string[];
			/** Deterministic IDs locked before synthesis (additive-only persist). */
			lockedCount?: number;
			lockedHeldBack?: number;
		};
		/** Person hydrate found ≥2 distinct same-name hits — kept bare stub (no mashup edges). */
		personMultiMatchBareStub?: {
			reason: string;
			firmEmployerCount: number;
			kinCount: number;
		};
		/** Gemini family-tree path: familyHistoryAgent run during person Hydrate. */
		familyHistory?: {
			ran: boolean;
			ok: boolean;
			searxOnly: boolean;
			leads: number;
			edges: number;
			promoteIds: number;
			durationMs: number;
			error?: string | null;
		};
		/** Two-speed ID profile: fast SearX seeds → deep fetch + Ollama JSON (temp 0). */
		twoSpeed?: {
			ran: boolean;
			ok: boolean;
			stage: 'seed' | 'deep' | 'both' | 'skipped';
			seedCount: number;
			deepPassed: number;
			committed: number;
			durationMs: number;
			error?: string | null;
		};
		/** Brand-new / empty-deed external corpus + OKCR search → land_records. */
		externalDeeds?: {
			ran: boolean;
			brandNew: boolean;
			reason: string;
			hits: number;
			written: number;
			skipped: number;
			sources: string[];
			countiesTried: string[];
			errors?: string[];
		};
		/** Step-2 CAD / tax-roll name completeness gate. */
		cadNameGate?: {
			checked: boolean;
			incompleteReview: boolean;
			meetsMinNameRule: boolean | null;
			rawProbe: string | null;
		};
		/** Stage 7: newsroom/bio tenure starts for undated employed_by links. */
		employmentTenures?: {
			considered: number;
			updated: number;
			skipped: number;
			failed: number;
			queriesRun: number;
		};
		/** Stage 8: market cap / AUM / net-worth banner (filing-first). */
		entityValuations?: {
			updated: number;
			skippedReason?: string | null;
			metrics?: string[];
		};
		summaryUpgraded: boolean;
	};
	error?: string | null;
};

type GlobalPipelineState = {
	running: Set<string>;
	lastFinishedAt: Map<string, number>;
};

function getGlobalState(): GlobalPipelineState {
	const g = globalThis as unknown as { __autoResearchPipelineState?: GlobalPipelineState };
	if (!g.__autoResearchPipelineState) {
		g.__autoResearchPipelineState = {
			running: new Set<string>(),
			lastFinishedAt: new Map<string, number>(),
		};
	}
	return g.__autoResearchPipelineState;
}

function releaseAutoResearchSlot(state: GlobalPipelineState, profileId: string): void {
	state.running.delete(profileId);
}

/** One Research & Fill at a time by default — parallel pipelines + llama-server starve the UI. */
async function acquireAutoResearchSlot(profileId: string): Promise<'busy' | 'stopped' | 'ok'> {
	const state = getGlobalState();
	if (state.running.has(profileId)) return 'busy';
	while (state.running.size >= MAX_CONCURRENT_AUTO_RESEARCH) {
		if (isResearchStopLatched()) return 'stopped';
		await new Promise<void>((resolve) => setTimeout(resolve, 750));
		if (state.running.has(profileId)) return 'busy';
	}
	if (isResearchStopLatched()) return 'stopped';
	state.running.add(profileId);
	return 'ok';
}

/** Check whether a pipeline run should be queued for this profile (dedupe + cooldown). */
export function shouldScheduleAutoResearch(
	profileId: string,
	opts: { force?: boolean } = {},
): boolean {
	if (/^(0|false|no|off)$/i.test(String(process.env.AUTO_PROFILE_RESEARCH ?? '1'))) {
		return false;
	}
	const state = getGlobalState();
	if (state.running.has(profileId)) return false;
	if (!opts.force) {
		const last = state.lastFinishedAt.get(profileId);
		if (last != null && Date.now() - last < COOLDOWN_MS) return false;
	}
	return true;
}

async function fetchJsonSafe(url: string, timeoutMs = 15_000): Promise<unknown | null> {
	try {
		const res = await fetch(url, {
			headers: { 'User-Agent': UA, Accept: 'application/json' },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) return null;
		return await res.json();
	} catch {
		return null;
	}
}

type WikiHit = {
	title: string;
	url: string;
	qid: string | null;
	extract: string;
	inception: string | null;
	dissolved: string | null;
};

async function fetchWikidataClaims(qid: string): Promise<{
	enwikiTitle: string | null;
	description: string | null;
	inception: string | null;
	dissolved: string | null;
} | null> {
	if (!qid || !/^Q\d+$/i.test(qid)) return null;
	const data = (await fetchJsonSafe(
		`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=descriptions|claims|sitelinks&languages=en&format=json`,
		12_000,
	)) as Record<string, unknown> | null;
	const entities = (data?.entities || {}) as Record<string, Record<string, unknown>>;
	const ent = entities[qid.toUpperCase()];
	if (!ent) return null;
	const sitelinks = ent.sitelinks as Record<string, { title?: string }> | undefined;
	const descriptions = ent.descriptions as Record<string, { value?: string }> | undefined;
	const claims = ent.claims as Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>> | undefined;
	const claimTime = (prop: string): string | null => {
		const raw = claims?.[prop]?.[0]?.mainsnak?.datavalue?.value?.time;
		if (!raw) return null;
		const m = String(raw).match(/^\+?(\d{4})-(\d{2})-(\d{2})/);
		if (!m) return null;
		if (m[2] === '00') return m[1]!;
		if (m[3] === '00') return `${m[1]}-${m[2]}`;
		return `${m[1]}-${m[2]}-${m[3]}`;
	};
	return {
		enwikiTitle: sitelinks?.enwiki?.title || null,
		description: descriptions?.en?.value || null,
		inception: claimTime('P571') || claimTime('P569') || claimTime('P580') || claimTime('P585'),
		dissolved: claimTime('P576') || claimTime('P570') || claimTime('P582'),
	};
}

async function fetchWikipediaByTitle(title: string, introOnly = false): Promise<WikiHit | null> {
	if (!title) return null;
	const url = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts|pageprops&ppprop=wikibase_item&explaintext=1${introOnly ? '&exintro=1' : '&exsectionformat=plain'}&titles=${encodeURIComponent(title)}&format=json&redirects=1`;
	const data = (await fetchJsonSafe(url, 15_000)) as { query?: { pages?: Record<string, Record<string, unknown>> } } | null;
	const pages = data?.query?.pages || {};
	const page = Object.values(pages)[0];
	if (!page || page.missing != null || !page.extract) return null;
	const extract = String(page.extract || '').trim();
	if (extract.length < 80 || /may refer to:/i.test(extract.slice(0, 220))) return null;
	const qid = ((page.pageprops as Record<string, unknown> | undefined)?.wikibase_item as string | undefined) || null;
	const wd = qid ? await fetchWikidataClaims(qid) : null;
	const resolvedTitle = String(page.title || title);
	return {
		title: resolvedTitle,
		url: `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, '_'))}`,
		qid,
		extract,
		inception: wd?.inception || null,
		dissolved: wd?.dissolved || null,
	};
}

function profileFinraCrd(detail: ProfileDetail): string | null {
	const fromIdent = detail.identifiers.find((i) => i.scheme === 'finra_crd')?.value;
	if (fromIdent) return String(fromIdent).replace(/\D/g, '') || null;
	const metaCrd = (detail.profile.metadata as { finraCrd?: string | number } | undefined)?.finraCrd;
	if (metaCrd != null) return String(metaCrd).replace(/\D/g, '') || null;
	return null;
}


/** CAD / staging / thin name stubs — never attach Wikipedia by bare-name search (famous homonyms). */
function isNameCollisionSensitivePerson(detail: ProfileDetail): boolean {
	if (detail.profile.profileType !== 'person') return false;
	const meta =
		detail.profile.metadata && typeof detail.profile.metadata === 'object'
			? (detail.profile.metadata as Record<string, unknown>)
			: {};
	const ek = String(meta.entityKind || '');
	if (
		/cad_owner|cad_joint|person_staging|collision_fence|person_incomplete|incomplete_review/i.test(ek)
	) {
		return true;
	}
	if (
		meta.stagingStub === true ||
		meta.thinStub === true ||
		meta.situsSoft === true ||
		meta.RequireBeforeEdge === true ||
		meta.highNameCollisionRisk === true ||
		meta.cadOwner === true ||
		meta.tnImpactOwner === true
	) {
		return true;
	}
	if (
		meta.cadOwnerRaw ||
		meta.cadParcelId ||
		meta.cadAddress ||
		meta.cadStreet ||
		meta.dcadSource ||
		meta.cadAccount ||
		meta.preferredSlug
	) {
		return true;
	}
	const ev = String(meta.evidenceStatus || '');
	if (
		(ev === 'needs_disambiguation' || ev === 'needs_verification' || ev === 'incomplete_review') &&
		(meta.stagingStub === true ||
			meta.thinStub === true ||
			Boolean(meta.cadOwnerRaw) ||
			Boolean(meta.curatedCorpus && /cad|dcad|owners|street|parcel/i.test(String(meta.curatedCorpus))))
	) {
		return true;
	}
	return false;
}

/** Wikipedia pages for common names must not attach to FINRA CRD people unless the article is clearly about that registrant. */
function wikipediaCompatibleWithFinraCrd(hit: WikiHit, crd: string | null): boolean {
	if (!crd) return true;
	const blob = `${hit.title}\n${hit.url}\n${hit.extract}`.slice(0, 5000);
	if (blob.includes(crd)) return true;
	if (/\b(?:FINRA|BrokerCheck|Form U4|registered representative|investment adviser representative)\b/i.test(blob)) {
		return true;
	}
	// Hard reject famous non-finance disambiguators when the profile is a CRD registrant.
	if (
		/\b(?:video game|game designer|game developer|film (?:director|producer)|actor|musician|footballer|soccer player|cricketer|politician)\b/i.test(
			blob,
		)
	) {
		return false;
	}
	// Name-only Wikipedia hit with no FINRA/CRD signal → refuse (chris-roberts / Captrust vs Wing Commander case).
	return false;
}

async function lookupVerifiedWikipediaForProfile(detail: ProfileDetail): Promise<WikiHit | null> {
	const idCtx = buildProfileIdentityContext(detail);
	const finraCrd = profileFinraCrd(detail);
	const existingQid = detail.identifiers.find((i) => i.scheme === 'wikidata')?.value || null;
	if (existingQid) {
		const wd = await fetchWikidataClaims(existingQid);
		if (wd?.enwikiTitle) {
			const hit = await fetchWikipediaByTitle(wd.enwikiTitle);
			if (hit && wikipediaCompatibleWithFinraCrd(hit, finraCrd)) return hit;
		}
	}
	const metaWiki =
		detail.profile.metadata && typeof detail.profile.metadata === 'object'
			? (detail.profile.metadata as Record<string, unknown>)
			: {};
	const existingWikiUrl =
		detail.identifiers.find(
			(i) =>
				i.scheme === 'url' &&
				/en\.wikipedia\.org\/wiki\//i.test(i.value) &&
				!/\/wiki\/List_of_/i.test(i.value),
		)?.value ||
		[metaWiki.wikipediaUrl, metaWiki.website, metaWiki.companyUrl]
			.map((v) => String(v || '').trim())
			.find((u) => /en\.wikipedia\.org\/wiki\//i.test(u) && !/\/wiki\/List_of_/i.test(u)) ||
		null;
	if (existingWikiUrl) {
		const m = existingWikiUrl.match(/\/wiki\/([^#?]+)/i);
		if (m) {
			const hit = await fetchWikipediaByTitle(decodeURIComponent(m[1]!).replace(/_/g, ' '));
			if (hit && wikipediaCompatibleWithFinraCrd(hit, finraCrd)) return hit;
		}
	}

	// FINRA CRD people: do not name-search Wikipedia. Common names (Chris Roberts, Peter Smith, Li Liu)
	// routinely resolve to unrelated notables and poison employment/timeline graphs.
	if (finraCrd && detail.profile.profileType === 'person') {
		return null;
	}

	// CAD / staging / thin name stubs: never Wikipedia name-search. Exact-title hits (Daniel Shin,
	// John Smith) attach famous homonyms and overwrite CAD owners (Terraform Labs case 2026-12-28).
	// Curated QID/URL already on the card may still resolve above; bare-name search is refused.
	if (isNameCollisionSensitivePerson(detail)) {
		return null;
	}

	const cleanName = detail.profile.name.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
	if (cleanName.length < 3) return null;
	const search = (await fetchJsonSafe(
		`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanName)}&srlimit=3&format=json`,
		10_000,
	)) as { query?: { search?: Array<{ title?: string }> } } | null;
	const hits = search?.query?.search || [];
	for (const h of hits) {
		const title = String(h.title || '').trim();
		if (!title || /^List of /i.test(title)) continue;
		const art = await fetchWikipediaByTitle(title);
		if (!art) continue;
		if (!wikipediaCompatibleWithFinraCrd(art, finraCrd)) continue;
		const evalRes = evaluateIdentityMatch(idCtx, {
			candidateName: art.title,
			candidateIdentifiers: art.qid ? [{ scheme: 'wikidata', value: art.qid }] : [],
			candidateText: art.extract.slice(0, 2400),
		});
		const normTitle = normalizeText(art.title.replace(/\s*\([^)]*\)\s*$/, ''));
		const normName = normalizeText(cleanName);
		const exactTitle =
			normTitle === normName || normTitle.replace(/^the /, '') === normName.replace(/^the /, '');
		if (
			evalRes.decision === 'validated_merge' ||
			(exactTitle && !evalRes.dateConflict && detail.profile.profileType !== 'person')
		) {
			// Persons: never attach on exact-title + weak score alone (famous homonyms).
			// validated_merge already requires strong identity corroboration.
			return art;
		}
	}
	return null;
}

async function lookupProPublica(detail: ProfileDetail): Promise<ProPublicaOrgHit | null> {
	const pType = detail.profile.profileType;
	const sum = String(detail.profile.summary || '');
	const eligible =
		pType === 'nonprofit' ||
		pType === 'education' ||
		pType === 'medical_hospital' ||
		(pType === 'firm' && /\b(?:501\(c\)|non-?profit|supporting organization|charitable|foundation|public charity|EIN\s*[:#-])/i.test(sum));
	if (!eligible) return null;
	const einIdent = detail.identifiers.find((i) => i.scheme === 'irs_ein')?.value || null;
	const hit = await lookupProPublicaByNameOrEin(detail.profile.name, einIdent);
	if (!hit) return null;
	if (!detail.identifiers.some((i) => i.scheme === 'irs_ein' && i.value.replace(/\D/g, '') === hit.ein.replace(/\D/g, ''))) {
		addIdentifier({ profileId: detail.profile.id, scheme: 'irs_ein', value: hit.ein, sourceCorpus: PIPELINE_CORPUS });
	}
	if (!detail.identifiers.some((i) => i.scheme === 'url' && i.value === hit.url)) {
		addIdentifier({ profileId: detail.profile.id, scheme: 'url', value: hit.url, sourceCorpus: PIPELINE_CORPUS });
	}
	if (!detail.profile.startDate && hit.rulingDate) {
		const normRuling = normalizeIsoDate(hit.rulingDate).date;
		if (normRuling) updateProfileFields(detail.profile.id, { startDate: normRuling });
	}
	return hit;
}

/** Extract explicit strong IDs (EIN, CIK, CRD) and US street addresses directly from the profile summary. */
function hasSourceIdPrefix(detail: ProfileDetail, prefix: string, value: string): boolean {
	const needle = `${prefix}:${value}`.toLowerCase();
	return detail.identifiers.some(
		(i) =>
			String(i.scheme || '').toLowerCase() === 'source_id' &&
			String(i.value || '').trim().toLowerCase() === needle,
	);
}

/** Persist bank / BHC regulatory IDs as source_id chips (+ metadata mirrors). */
function persistBankRegulatoryIdentifiers(
	detail: ProfileDetail,
	ids: {
		fdicCert?: string | null;
		usRssd?: string | null;
		lei?: string | null;
		occCharter?: string | null;
		fdicUninum?: string | null;
		bankfindUrl?: string | null;
	},
	sourceCorpus: string,
): void {
	const pid = detail.profile.id;
	const metaPatch: Record<string, unknown> = {};
	if (ids.fdicCert && !hasSourceIdPrefix(detail, 'fdic_cert', ids.fdicCert)) {
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `fdic_cert:${ids.fdicCert}`,
			sourceCorpus,
		});
		metaPatch.fdicCert = ids.fdicCert;
	}
	if (ids.usRssd && !hasSourceIdPrefix(detail, 'us-rssd', ids.usRssd)) {
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `us-rssd:${ids.usRssd}`,
			sourceCorpus,
		});
		metaPatch.usRssd = ids.usRssd;
	}
	if (ids.lei && !hasSourceIdPrefix(detail, 'lei', ids.lei)) {
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `lei:${ids.lei}`,
			sourceCorpus,
		});
		metaPatch.lei = ids.lei;
	}
	if (ids.occCharter && !hasSourceIdPrefix(detail, 'occ_charter', ids.occCharter)) {
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `occ_charter:${ids.occCharter}`,
			sourceCorpus,
		});
		metaPatch.occCharter = ids.occCharter;
	}
	if (ids.fdicUninum && !hasSourceIdPrefix(detail, 'fdic_uninum', ids.fdicUninum)) {
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `fdic_uninum:${ids.fdicUninum}`,
			sourceCorpus,
		});
		metaPatch.fdicUninum = ids.fdicUninum;
	}
	if (
		ids.bankfindUrl &&
		!detail.identifiers.some((i) => i.scheme === 'url' && /banks\.data\.fdic\.gov/i.test(i.value))
	) {
		addIdentifier({
			profileId: pid,
			scheme: 'url',
			value: ids.bankfindUrl,
			sourceCorpus,
		});
	}
	if (Object.keys(metaPatch).length) {
		updateProfileFields(pid, { metadata: metaPatch });
	}
}

/** Persist historic-site IDs (NRHP / NPS unit) as source_id chips (+ metadata mirrors). */
function persistHistoricSiteIdentifiers(
	detail: ProfileDetail,
	ids: {
		nrhpRefs?: string[] | null;
		npsUnitCode?: string | null;
		npsUrl?: string | null;
	},
	sourceCorpus: string,
): void {
	const pid = detail.profile.id;
	const metaPatch: Record<string, unknown> = {};
	const refs = Array.isArray(ids.nrhpRefs) ? ids.nrhpRefs : [];
	const existingNrhp = new Set(
		(detail.identifiers || [])
			.filter(
				(i) =>
					String(i.scheme || '').toLowerCase() === 'source_id' &&
					/^nrhp:/i.test(String(i.value || '')),
			)
			.map((i) => String(i.value || '').replace(/^nrhp:/i, '').trim()),
	);
	const stampedRefs: string[] = [];
	for (const raw of refs) {
		const ref = String(raw || '').replace(/\D/g, '');
		if (ref.length < 7 || ref.length > 10) continue;
		if (existingNrhp.has(ref) || hasSourceIdPrefix(detail, 'nrhp', ref)) continue;
		addIdentifier({
			profileId: pid,
			scheme: 'source_id',
			value: `nrhp:${ref}`,
			sourceCorpus,
		});
		existingNrhp.add(ref);
		stampedRefs.push(ref);
	}
	if (stampedRefs.length) {
		const prevMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const prev = Array.isArray(prevMeta.nrhpRefs) ? prevMeta.nrhpRefs.map(String) : [];
		metaPatch.nrhpRefs = [...new Set([...prev, ...stampedRefs])];
	}
	if (ids.npsUnitCode) {
		const code = String(ids.npsUnitCode).trim().toUpperCase();
		if (/^[A-Z]{4,6}$/.test(code) && !hasSourceIdPrefix(detail, 'nps-unit', code)) {
			addIdentifier({
				profileId: pid,
				scheme: 'source_id',
				value: `nps-unit:${code}`,
				sourceCorpus,
			});
			metaPatch.npsUnitCode = code;
		}
	}
	if (
		ids.npsUrl &&
		!detail.identifiers.some((i) => i.scheme === 'url' && /nps\.gov\//i.test(String(i.value || '')))
	) {
		addIdentifier({
			profileId: pid,
			scheme: 'url',
			value: ids.npsUrl,
			sourceCorpus,
		});
	}
	if (Object.keys(metaPatch).length) {
		updateProfileFields(pid, { metadata: metaPatch });
	}
}

function extractStrongIdsAndAddressesFromSummary(detail: ProfileDetail): void {
	const sum = String(detail.profile.summary || '');
	if (!sum.trim()) return;
	const pid = detail.profile.id;

	// 1. Explicit EIN / FEIN (XX-XXXXXXX)
	for (const m of sum.matchAll(/\b(?:IRS\s+)?(?:F?EIN)\s*[:#-]?\s*(\d{2}-\d{7})\b/gi)) {
		const ein = m[1]?.trim();
		if (ein && !detail.identifiers.some((i) => i.scheme === 'irs_ein' && i.value.replace(/\D/g, '') === ein.replace(/\D/g, ''))) {
			addIdentifier({ profileId: pid, scheme: 'irs_ein', value: ein, sourceCorpus: PIPELINE_CORPUS });
		}
	}

	// 2. Explicit SEC CIK
	for (const m of sum.matchAll(/\bSEC\s+CIK\s*[:#-]?\s*0*(\d{4,10})\b/gi)) {
		const cik = m[1]?.trim();
		if (cik && !detail.identifiers.some((i) => i.scheme === 'sec_cik')) {
			addIdentifier({ profileId: pid, scheme: 'sec_cik', value: cik.padStart(10, '0'), sourceCorpus: PIPELINE_CORPUS });
		}
	}

	// 2a. Explicit Wikidata Q-ID (historic firms / people / landmarks)
	for (const m of sum.matchAll(/\b(?:Wikidata|WikiData)\s*(?:QID|ID)?\s*[:|#]?\s*`?(Q\d{1,12})`?\b|\b(Q\d{4,12})\b(?=[^A-Za-z0-9]|$)/gi)) {
		const qid = String(m[1] || m[2] || '')
			.trim()
			.toUpperCase();
		if (!/^Q\d{1,12}$/.test(qid)) continue;
		if (detail.identifiers.some((i) => i.scheme === 'wikidata' && String(i.value).toUpperCase() === qid)) continue;
		addIdentifier({ profileId: pid, scheme: 'wikidata', value: qid, sourceCorpus: PIPELINE_CORPUS });
		if (!detail.identifiers.some((i) => i.scheme === 'url' && /wikidata\.org\/wiki\/Q\d+/i.test(String(i.value)))) {
			addIdentifier({
				profileId: pid,
				scheme: 'url',
				value: `https://www.wikidata.org/wiki/${qid}`,
				sourceCorpus: PIPELINE_CORPUS,
			});
		}
	}

	// 2b. Bank / BHC regulatory IDs from overview prose → Sources & Identifiers chips
	const bankIds = extractRegulatoryIdsFromText(sum);
	if (
		detail.profile.profileType === 'firm' ||
		detail.profile.profileType === 'nonprofit'
	) {
		persistBankRegulatoryIdentifiers(
			detail,
			{
				fdicCert: bankIds.fdicCerts[0] || null,
				usRssd: bankIds.usRssds[0] || null,
				lei: bankIds.leis[0] || null,
				occCharter: bankIds.occCharters[0] || null,
				fdicUninum: bankIds.fdicUninums[0] || null,
				bankfindUrl: bankIds.fdicCerts[0]
					? `https://banks.data.fdic.gov/bankfind-suite/bankfind/details/${bankIds.fdicCerts[0]}`
					: null,
			},
			PIPELINE_CORPUS,
		);
	}

	// 2c. Historic-site IDs (NRHP / NPS unit) — structures, government, historic_event, region
	const historicTypes = new Set(['structure', 'government', 'historic_event', 'region', 'nonprofit']);
	if (historicTypes.has(detail.profile.profileType)) {
		const npsCode = bankIds.npsUnitCodes[0] || null;
		persistHistoricSiteIdentifiers(
			detail,
			{
				nrhpRefs: bankIds.nrhpRefs,
				npsUnitCode: npsCode,
				npsUrl: npsCode ? `https://www.nps.gov/${npsCode.toLowerCase()}/index.htm` : null,
			},
			PIPELINE_CORPUS,
		);
	}

	// 2d. Exchange Act SEC File Number (000-#####) → source_id sec-file:
	if (
		(detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit') &&
		bankIds.secReportingFiles.length
	) {
		for (const file of bankIds.secReportingFiles.slice(0, 2)) {
			if (hasSourceIdPrefix(detail, 'sec-file', file)) continue;
			addIdentifier({
				profileId: pid,
				scheme: 'source_id',
				value: `sec-file:${file}`,
				sourceCorpus: PIPELINE_CORPUS,
			});
		}
	}

	// 3. Explicit US street addresses (e.g., "6012 FM 2729, Whitesboro, TX 76273", "3612 McKinney Ave., Suite 200, Dallas, TX 75204")
	const streetRe =
		/\b(\d{1,6}\s+(?:(?:FM|RM|CR|SH|RR|US\s+Hwy\.?|State\s+Hwy\.?|Hwy\.?|Highway|Loop|County\s+Rd\.?)\s+\d+[A-Za-z]?|(?:[NSEW]\.?\s+)?[A-Za-z0-9.\s'-]{2,42}?(?:St\.?|Street|Ave\.?|Avenue|Blvd\.?|Boulevard|Dr\.?|Drive|Rd\.?|Road|Ln\.?|Lane|Way|Pkwy\.?|Parkway|Hwy\.?|Highway|Pl\.?|Place|Ct\.?|Court))(?:,?\s+(?:Suite|Ste\.?|Unit|Bldg\.?|Floor|Fl\.?|#)\s*[A-Za-z0-9-]+)?,\s*[A-Za-z.\s'-]{2,30},\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s+\d{5}(?:-\d{4})?)\b/g;
	const existingLocNorms = new Set(detail.locations.map((l) => normalizeText(l.raw)));
	const fencedAddressText = normalizeText(fencedMetadataText(detail.profile.metadata));
	const isPerson = detail.profile.profileType === 'person';
	let addedLocs = 0;
	for (const m of summaryWithoutFencedProse(sum).matchAll(streetRe)) {
		const rawAddr = collapseDuplicateStreetSuffix(m[1]!.replace(/\s+/g, ' ').trim());
		const normAddr = normalizeText(rawAddr);
		if (!normAddr || existingLocNorms.has(normAddr)) continue;
		// Same building already on the card (any role) — addLocation will keep the longer form.
		const alreadySameBuilding = detail.locations.some((l) =>
			addressesShareBuilding(rawAddr, l.raw, undefined, { city: l.city, state: l.state }),
		);
		if (alreadySameBuilding) continue;
		existingLocNorms.add(normAddr);
		if (fencedAddressText.includes(normAddr)) continue;
		const partsM = rawAddr.match(/,\s*([A-Za-z.\s'-]{2,30}),\s*([A-Z]{2})\s+\d{5}/);
		addLocation({
			profileId: pid,
			raw: rawAddr,
			city: partsM?.[1]?.trim() || null,
			state: partsM?.[2]?.trim() || null,
			country: 'US',
			// Prose is never a deed / CAD roll: person addresses stay unconfirmed `associated`.
			role: isPerson ? 'associated' : detail.locations.length === 0 && addedLocs === 0 ? 'hq' : 'branch',
			confirmed: !isPerson,
			sourceCorpus: PIPELINE_CORPUS,
		});
		if (++addedLocs >= 3) break;
	}

	// 3b. Person residence city/state from obituary / lead prose ("of Bridgewater, Massachusetts")
	// when no street+ZIP was present — hydrate previously left Locations empty despite city in summary.
	if (isPerson && addedLocs === 0) {
		const stateFullAlt = Object.values(US_STATE_FULL_NAMES).join('|');
		const residenceRe = new RegExp(
			String.raw`\b(?:of|in|from|resided(?:\s+in)?|lived\s+in|resident\s+of)\s+([A-Z][A-Za-z.'’-]+(?:\s+[A-Z][A-Za-z.'’-]+){0,2}),\s*(${stateFullAlt}|[A-Z]{2})\b`,
			'g',
		);
		const blocklist = new Set(
			[
				'america',
				'congress',
				'representatives',
				'senate',
				'counsel',
				'record',
				'age',
				'heart',
				'cancer',
				'peace',
				'note',
				'interest',
			].map((s) => s.toLowerCase()),
		);
		const prose = summaryWithoutFencedProse(sum);
		for (const m of prose.matchAll(residenceRe)) {
			const city = String(m[1] || '')
				.replace(/\s+/g, ' ')
				.trim();
			const stateRaw = String(m[2] || '').trim();
			if (!city || city.length < 2 || blocklist.has(city.toLowerCase())) continue;
			if (/^(the|a|an|his|her|their|our|late|beloved)$/i.test(city)) continue;
			const { abbrev, full } = expandUsStateName(stateRaw);
			if (!abbrev || abbrev.length !== 2) continue;
			const raw = `${city}, ${abbrev}`;
			const norm = normalizeText(raw);
			if (!norm || existingLocNorms.has(norm)) continue;
			const alreadyCity = detail.locations.some(
				(l) =>
					normalizeText(l.city || '') === normalizeText(city) &&
					normalizeText(l.state || '') === normalizeText(abbrev),
			);
			if (alreadyCity) continue;
			existingLocNorms.add(norm);
			addLocation({
				profileId: pid,
				raw,
				city,
				state: abbrev,
				country: 'US',
				role: 'associated',
				confirmed: false,
				sourceCorpus: PIPELINE_CORPUS,
			});
			addedLocs += 1;
			if (addedLocs >= 2) break;
			void full;
		}
	}
}

const FENCED_PROSE_RE =
	/\b(audit|bleed|homonym|distinct[_\s-]?from|collision|lookalike|look-alike|same-street|unplatted|interpolation|not the same|keep separate|identity hygiene|name hygiene|fence|rejected|do not (?:merge|attach))\b/i;

/** Drops markdown sections whose heading, and single lines/bullets whose text, describe audits, bleed or fences. */
export function summaryWithoutFencedProse(summary: string): string {
	const out: string[] = [];
	let fencedSection = false;
	for (const line of summary.split('\n')) {
		const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
		if (heading) {
			fencedSection = FENCED_PROSE_RE.test(heading[1]!);
			if (!fencedSection) out.push(line);
			continue;
		}
		if (fencedSection || FENCED_PROSE_RE.test(line)) continue;
		out.push(line);
	}
	return out.join('\n');
}

function fencedMetadataText(meta: Record<string, unknown> | null | undefined): string {
	if (!meta) return '';
	const keys = ['situsAudit', 'collisionsRejected', 'distinctFrom', 'distinctFromNotes', 'nameCollisionGuard', 'lexicalCollisions', 'lowConfidenceAliasCandidates'];
	return keys.map((k) => (meta[k] == null ? '' : JSON.stringify(meta[k]))).join(' ');
}

/** Stage 1a: Check local profiles.sqlite for duplicate/alias alignments + matching RSS historic_events. */
const HYDRATE_SHARED_HUB_CAP = 25;
const HYDRATE_SHARED_PEER_CAP = 40;
/** Skip only mega-hubs (align pass uses 40; hydrate still samples peers with LIMIT). */
const HYDRATE_SHARED_HUB_DEGREE_MAX = 500;

function profileBlocksSoftHubLink(detail: ProfileDetail | null | undefined): boolean {
	if (!detail?.profile) return true;
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	if (meta.collisionFence === true) return true;
	if (meta.rejectMerges === true) return true;
	if (Array.isArray(meta.rejectMerges) && meta.rejectMerges.length > 0) return true;
	return false;
}

function peerIdentityCandidateInput(peerCtx: ReturnType<typeof buildProfileIdentityContext>, peerType: string) {
	return {
		candidateName: peerCtx.name,
		candidateAliases: peerCtx.aliases,
		candidateIdentifiers: peerCtx.identifiers.map((i) => ({ scheme: i.scheme, value: i.value })),
		candidateLocations: peerCtx.locations.map((l) => l.raw),
		candidateFirms: peerCtx.firmsAndAssociates,
		candidateInstitutions: peerCtx.institutions,
		candidateMilitarySignals: peerCtx.militarySignals,
		candidateStartDate: peerCtx.startDate,
		candidateEndDate: peerCtx.endDate,
		candidateText: [
			peerCtx.summary,
			peerCtx.descriptionText.slice(0, 2000),
			...peerCtx.locations.map((l) => l.raw),
			...peerCtx.firmsAndAssociates,
			...peerCtx.institutions,
			...peerCtx.militarySignals,
			...peerCtx.graphNeighbors,
		].join(' '),
		candidateProfileType: peerType,
	};
}

/** Exported for smoke / focused local-validation tests (hydrate Step 2 body). */
export function runLocalDbCrossChecks(detail: ProfileDetail): {
	duplicateAlignments: number;
	rssEventsLinked: number;
	rssExcerpts: string[];
	alignmentProposed: number;
	sharedAffiliation: number;
	graphCorroborated: number;
	softSharedHubLinks: number;
} {
	const db = getProfilesDb();
	const p = detail.profile;
	const idCtx = buildProfileIdentityContext(detail);
	let duplicateAlignments = 0;
	let rssEventsLinked = 0;
	let alignmentProposed = 0;
	let sharedAffiliation = 0;
	let graphCorroborated = 0;
	let softSharedHubLinks = 0;
	const rssExcerpts: string[] = [];
	const hydrateScan: Array<{
		peerId: string;
		peerSlug?: string;
		kind: string;
		score: number;
		graph: boolean;
	}> = [];

	const norm = normalizeText(p.name);
	const stripped = stripLegalSuffixes(p.name);

	// 1. Check potential duplicate profiles (canonical org variants, aliases, cross-category orgs, shared IDs, person names)
	duplicateAlignments += recordDuplicateAlignmentCandidates(p.id);
	const dupIds = new Set<string>();
	for (const ident of detail.identifiers) {
		if (!['wikidata', 'finra_crd', 'sec_cik', 'irs_ein', 'ticker', 'ror', 'orcid'].includes(ident.scheme)) continue;
		const rows = db
			.prepare(
				`SELECT profile_id FROM profile_identifiers
         WHERE scheme = ? AND normalized_value = ? AND profile_id != ?
         LIMIT 5`,
			)
			.all(ident.scheme, ident.normalizedValue, p.id) as Array<{ profile_id?: string }>;
		for (const r of rows) if (r.profile_id) dupIds.add(String(r.profile_id));
	}
	if (norm.length >= 4) {
		const nameRows = db
			.prepare(
				`SELECT id FROM profiles
         WHERE id != ? AND status IN ('active', 'pinned')
           AND (normalized_name = ? OR normalized_name = ?)
         LIMIT 8`,
			)
			.all(p.id, norm, stripped) as Array<{ id?: string }>;
		for (const r of nameRows) if (r.id) dupIds.add(String(r.id));
	}

	for (const peerId of dupIds) {
		const peer = getProfileDetail(peerId);
		if (!peer) continue;
		if (p.profileType === 'person' && peer.profile.profileType !== 'person') continue;
		if (p.profileType !== 'person' && peer.profile.profileType === 'person') continue;
		// Bilateral: use the other card's firm/family/ID graph (Sync & Align person path parity).
		const peerCtx = buildProfileIdentityContext(peer);
		const candInput = peerIdentityCandidateInput(peerCtx, peer.profile.profileType);
		const evalRes = evaluateIdentityMatch(idCtx, candInput);
		const graphHit =
			peerCtx.firmsAndAssociates.length > 0 ||
			peerCtx.institutions.length > 0 ||
			peerCtx.identifiers.length > 0 ||
			evalRes.corroborations.some(
				(c) =>
					c.kind === 'employer_or_firm' ||
					c.kind === 'education_or_institution' ||
					c.kind === 'shared_identifier' ||
					c.kind === 'address_or_geo' ||
					c.kind === 'graph_neighbor',
			);
		if (graphHit) graphCorroborated += 1;
		// Hard merge gates reject type-mismatch / geo-wiki / parent-CIK collapses — record as
		// dismissed quarantine so Re-run Alignment Pass does not keep re-proposing 96–98% MERGEs.
		if (evalRes.decision === 'reject') {
			if (/Hard merge gate:|Parent\/platform CIK|family EIN|Person pair with conflicting|Person geo-fence|Person 2-of-3/i.test(evalRes.rationale || '')) {
				const [leftId, rightId] = [p.id, peer.profile.id].sort();
				upsertAlignmentCandidate({
					dedupeKey: sha256Key([PIPELINE_CORPUS, 'shared_identifier', leftId, rightId, 'gate-v1']),
					leftProfileId: p.id,
					rightProfileId: peer.profile.id,
					alignmentKind: 'shared_identifier',
					score: evalRes.score || 0.12,
					cautionTier: 'observation',
					status: 'dismissed',
					rationale: `Auto-validation check: ${evalRes.rationale}`,
					evidence: [
						{
							corpus: PIPELINE_CORPUS,
							label: `Identity validation (${evalRes.decision}) — merge gate quarantine`,
							snippet: evalRes.corroborations.map((c) => c.detail).join('; ') || evalRes.rationale,
						},
					],
				});
				duplicateAlignments += 1;
			}
			continue;
		}
		const hasSharedId = evalRes.corroborations.some(
			(c) => c.kind === 'shared_identifier' && !c.value.startsWith('ticker:'),
		);
		const alignKind = hasSharedId
			? 'shared_identifier'
			: evalRes.decision === 'validated_merge'
				? 'same_entity_alias'
				: 'possible_match_name_only';
		const [leftId, rightId] = [p.id, peer.profile.id].sort();
		upsertAlignmentCandidate({
			dedupeKey: sha256Key([PIPELINE_CORPUS, alignKind, leftId, rightId]),
			leftProfileId: p.id,
			rightProfileId: peer.profile.id,
			alignmentKind: alignKind,
			score: evalRes.score,
			cautionTier: hasSharedId || evalRes.decision === 'validated_merge' ? 'stronger_indicator' : 'closer_look',
			rationale: `Auto-validation check (graph-aware): ${evalRes.rationale}`,
			evidence: [
				{
					corpus: PIPELINE_CORPUS,
					label: `Identity validation (${evalRes.decision})${graphHit ? ' · peer graph' : ''}`,
					snippet: [
						evalRes.corroborations.map((c) => c.detail).join('; ') || evalRes.rationale,
						peerCtx.firmsAndAssociates.length
							? `Peer firms/associates: ${peerCtx.firmsAndAssociates.slice(0, 8).join('; ')}`
							: '',
					]
						.filter(Boolean)
						.join(' | '),
				},
			],
		});
		duplicateAlignments += 1;
		alignmentProposed += 1;
		hydrateScan.push({
			peerId: peer.profile.id,
			peerSlug: peer.profile.slug,
			kind: alignKind,
			score: evalRes.score,
			graph: graphHit,
		});
	}

	// 1b. Shared firm/edu/gov hubs already on other cards → shared_affiliation + optional soft peer link
	if (p.profileType === 'person' || ['firm', 'education', 'nonprofit', 'medical_hospital'].includes(p.profileType)) {
		const hubRows = db
			.prepare(
				`SELECT l.to_profile_id AS hub_id, hub.name AS hub_name, hub.profile_type AS hub_type,
                hub.slug AS hub_slug,
                (SELECT COUNT(*) FROM profile_links pl WHERE pl.to_profile_id = l.to_profile_id) AS inbound
         FROM profile_links l
         JOIN profiles hub ON hub.id = l.to_profile_id
         WHERE l.from_profile_id = ?
           AND hub.profile_type IN ('firm', 'education', 'nonprofit', 'medical_hospital', 'government')
           AND hub.status IN ('active', 'pinned')
           AND (
             SELECT COUNT(*) FROM profile_links pl WHERE pl.to_profile_id = l.to_profile_id
           ) < ?
         GROUP BY l.to_profile_id
         ORDER BY inbound ASC
         LIMIT ?`,
			)
			.all(p.id, HYDRATE_SHARED_HUB_DEGREE_MAX, HYDRATE_SHARED_HUB_CAP) as Array<{
			hub_id: string;
			hub_name: string;
			hub_type: string;
			hub_slug: string;
			inbound: number;
		}>;

		const sharedPeerSeen = new Set<string>();
		for (const hub of hubRows) {
			if (sharedPeerSeen.size >= HYDRATE_SHARED_PEER_CAP) break;
			const peerRows = db
				.prepare(
					`SELECT l.from_profile_id AS peer_id, a.name AS peer_name, a.slug AS peer_slug,
                  a.profile_type AS peer_type, l.role_label AS role_label, l.source_corpus AS corpus
           FROM profile_links l
           JOIN profiles a ON a.id = l.from_profile_id
           WHERE l.to_profile_id = ?
             AND l.from_profile_id != ?
             AND a.status IN ('active', 'pinned')
             AND (
               (? = 'person' AND a.profile_type = 'person')
               OR (
                 ? != 'person'
                 AND a.profile_type IN ('firm', 'education', 'nonprofit', 'medical_hospital')
               )
             )
           LIMIT 12`,
				)
				.all(hub.hub_id, p.id, p.profileType, p.profileType) as Array<{
				peer_id: string;
				peer_name: string;
				peer_slug: string;
				peer_type: string;
				role_label: string | null;
				corpus: string | null;
			}>;

			for (const pr of peerRows) {
				if (sharedPeerSeen.has(pr.peer_id)) continue;
				if (sharedPeerSeen.size >= HYDRATE_SHARED_PEER_CAP) break;
				sharedPeerSeen.add(pr.peer_id);

				const [leftId, rightId] = [p.id, pr.peer_id].sort();
				upsertAlignmentCandidate({
					dedupeKey: sha256Key([PIPELINE_CORPUS, 'shared_affiliation', leftId, rightId, hub.hub_id]),
					leftProfileId: p.id,
					rightProfileId: pr.peer_id,
					alignmentKind: 'shared_affiliation',
					score: 0.72,
					cautionTier: 'observation',
					rationale: `Hydrate shared hub: "${p.name}" and "${pr.peer_name}" both connect to ${hub.hub_name} (${hub.hub_type}).`,
					evidence: [
						{
							corpus: PIPELINE_CORPUS,
							label: `${p.name} → ${hub.hub_name}`,
							snippet: hub.hub_slug,
						},
						{
							corpus: pr.corpus || PIPELINE_CORPUS,
							label: `${pr.peer_name} → ${hub.hub_name}${pr.role_label ? ` (${pr.role_label})` : ''}`,
							snippet: hub.hub_slug,
						},
					],
				});
				sharedAffiliation += 1;
				alignmentProposed += 1;
				duplicateAlignments += 1;
				hydrateScan.push({
					peerId: pr.peer_id,
					peerSlug: pr.peer_slug,
					kind: 'shared_affiliation',
					score: 0.72,
					graph: true,
				});

				// Soft person↔person colleague edge only — never copy kinship or hard employed_by.
				if (
					p.profileType === 'person' &&
					pr.peer_type === 'person' &&
					!profileBlocksSoftHubLink(detail)
				) {
					const peerDetail = getProfileDetail(pr.peer_id);
					if (!profileBlocksSoftHubLink(peerDetail)) {
						const note = `SHARED_FIRM_HUB_SOFT via ${hub.hub_name} — hydrate cross-profile scan (hypothesis; not W-2 proof)`;
						upsertProfileLink({
							fromProfileId: p.id,
							toProfileId: pr.peer_id,
							relationType: 'business_tie',
							roleLabel: 'SHARED_FIRM_HUB_SOFT',
							status: 'hypothesis',
							confidence: 0.35,
							angle: 'corporate',
							sourceCorpus: PIPELINE_CORPUS,
							evidenceNote: note,
							dedupeHint: `hydrate-shared-hub:${hub.hub_id}`,
							tenureVerification: 'unverified',
						});
						softSharedHubLinks += 1;
					}
				}
			}
		}
	}

	// Persist compact hydrate alignment scan on metadata (no summary rewrite).
	if (hydrateScan.length > 0) {
		try {
			const live = getProfile(p.id) || p;
			const prevMeta = ((live as { metadata?: Record<string, unknown> }).metadata ||
				p.metadata ||
				{}) as Record<string, unknown>;
			updateProfileFields(
				p.id,
				{
					metadata: {
						...prevMeta,
						hydrateAlignmentScan: {
							at: new Date().toISOString(),
							alignmentProposed,
							sharedAffiliation,
							graphCorroborated,
							softSharedHubLinks,
							sample: hydrateScan.slice(0, 24),
						},
					},
				},
				db,
				{ sourceCorpus: PIPELINE_CORPUS },
			);
		} catch {
			/* non-fatal */
		}
	}

	// 2. Cross-check local RSS historic_event cards mentioning this profile
	if (p.profileType !== 'historic_event' && p.name.trim().length >= 5) {
		const needle = p.name.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
		const shortNeedle = stripLegalSuffixes(needle);
		const searchTerms = [...new Set([needle, shortNeedle].filter((t) => t.length >= 5))].slice(0, 2);
		const seenEvent = new Set<string>();
		for (const term of searchTerms) {
			const rows = db
				.prepare(
					`SELECT id, slug, name, start_date, substr(summary, 1, 600) AS summary, metadata_json
           FROM profiles
           WHERE profile_type = 'historic_event'
             AND status IN ('active', 'pinned')
             AND (metadata_json LIKE '%newsFeedId%' OR slug LIKE 'historic_event:news-%')
             AND (lower(name) LIKE ? OR lower(summary) LIKE ?)
           ORDER BY COALESCE(start_date, '') DESC
           LIMIT 8`,
				)
				.all(`%${term.toLowerCase()}%`, `%${term.toLowerCase()}%`) as Array<{
				id: string;
				slug: string;
				name: string;
				start_date: string | null;
				summary: string;
				metadata_json: string | null;
			}>;
			for (const ev of rows) {
				if (seenEvent.has(ev.id)) continue;
				// Require word-boundary match so short names don't substring-collide
				const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const wb = new RegExp(`(?:^|[^a-z0-9])${esc}(?:[^a-z0-9]|$)`, 'i');
				if (!wb.test(`${ev.name}\n${ev.summary}`)) continue;
				seenEvent.add(ev.id);

				let evUrl: string | null = null;
				try {
					evUrl = (JSON.parse(ev.metadata_json || '{}') as { sourceUrl?: string }).sourceUrl || null;
				} catch {
					evUrl = null;
				}
				upsertProfileLink({
					fromProfileId: p.id,
					toProfileId: ev.id,
					relationType: 'mentioned_in',
					startDate: ev.start_date,
					status: 'observed',
					confidence: 0.85,
					sourceCorpus: PIPELINE_CORPUS,
					evidenceNote: `Matched local RSS event: ${ev.name}`,
				});
				upsertTimelineEntry({
					profileId: p.id,
					eventDate: ev.start_date,
					title: ev.name.slice(0, 180),
					summary: ev.summary.replace(/\s+/g, ' ').trim().slice(0, 420),
					angle: 'general',
					entryKind: 'observation',
					sourceCorpus: PIPELINE_CORPUS,
					dedupeHint: `rss-event|${ev.id}`,
					confidence: 0.85,
					metadata: { linkedProfileId: ev.id, sourceUrl: evUrl, sourceKind: 'rss' },
				});
				rssEventsLinked += 1;
				rssExcerpts.push(
					`[Local RSS Event ${ev.start_date || 'undated'}] ${ev.name}${evUrl ? ` (${evUrl})` : ''}: ${ev.summary.replace(/\s+/g, ' ').slice(0, 320)}`,
				);
			}
		}
	}

	// 2b. Reverse direction: when this profile IS a historic_event / news article,
	// deterministically match capitalized firm/org/person keywords in the article text
	// against existing active/pinned profiles in profiles.sqlite and link them immediately.
	if (p.profileType === 'historic_event') {
		const articleBody = `${p.name}\n${(p.summary || '').split(/\n##\s+(?:Local Wikipedia cross-check|Source articles)\b/i)[0] || ''}`;
		if (articleBody.trim().length >= 30) {
			const GENERIC_ARTICLE_MATCH_SKIP = new Set([
				'united states',
				'united kingdom',
				'european union',
				'united nations',
				'north america',
				'south america',
				'middle east',
				'new york',
				'los angeles',
				'white house',
				'supreme court',
				'foreign secretary',
				'attorney general',
				'prime minister',
				'secretary of state',
				'falkland islands',
				'british overseas',
				'international law',
				'marine environment',
				'november',
				'december',
				'january',
				'february',
				'march',
				'april',
				'august',
				'september',
				'october',
				'saturday',
				'sunday',
				'monday',
				'tuesday',
				'wednesday',
				'thursday',
				'friday',
				'employees',
				'various',
				'government',
				'president',
				'company',
				'companies',
			]);
			const candNorms = new Set<string>();
			const phraseRe = /\b[A-Z][A-Za-z0-9&.'’-]*(?:\s+(?:of|for|the|and|&|in|on|de|la|del|van|von|[A-Z][A-Za-z0-9&.'’-]*)){0,6}\b/g;
			let pm: RegExpExecArray | null;
			while ((pm = phraseRe.exec(articleBody)) !== null) {
				const rawPhrase = pm[0].trim();
				const words = rawPhrase.split(/\s+/).filter(Boolean);
				const maxLen = Math.min(words.length, 6);
				for (let start = 0; start < words.length; start += 1) {
					if (!/^[A-Z]/.test(words[start]!)) continue;
					for (let len = 1; len <= maxLen - start; len += 1) {
						const slice = words.slice(start, start + len).join(' ').replace(/[.,;:!?]+$/, '').trim();
						if (len === 1 && slice.length < 6) continue;
						if (slice.length < 5) continue;
						const norm = normalizeText(slice);
						if (!norm || norm.length < 5 || GENERIC_ARTICLE_MATCH_SKIP.has(norm)) continue;
						candNorms.add(norm);
						const stripped = stripLegalSuffixes(slice);
						if (stripped && stripped.length >= 5 && !GENERIC_ARTICLE_MATCH_SKIP.has(stripped)) {
							candNorms.add(stripped);
						}
					}
				}
			}

			if (candNorms.size > 0) {
				const normArr = [...candNorms].slice(0, 260);
				const placeholders = normArr.map(() => '?').join(',');
				const matchedByProfile = new Map<string, { id: string; name: string; profileType: string; matchedTerm: string }>();
				const byNameRows = db
					.prepare(
						`SELECT id, name, profile_type, normalized_name
             FROM profiles
             WHERE id != ?
               AND status IN ('active', 'pinned')
               AND profile_type IN ('firm', 'government', 'nonprofit', 'education', 'medical_hospital', 'person')
               AND normalized_name IN (${placeholders})
             LIMIT 30`,
					)
					.all(p.id, ...normArr) as Array<{ id: string; name: string; profile_type: string; normalized_name: string }>;
				for (const r of byNameRows) {
					if (!matchedByProfile.has(r.id)) {
						matchedByProfile.set(r.id, { id: r.id, name: r.name, profileType: r.profile_type, matchedTerm: r.name });
					}
				}
				const byAliasRows = db
					.prepare(
						`SELECT p.id, p.name, p.profile_type, pa.alias
             FROM profile_aliases pa
             JOIN profiles p ON p.id = pa.profile_id
             WHERE p.id != ?
               AND p.status IN ('active', 'pinned')
               AND p.profile_type IN ('firm', 'government', 'nonprofit', 'education', 'medical_hospital', 'person')
               AND pa.alias_kind IN ('name', 'other_name', 'former_name', 'legal_name')
               AND pa.normalized_alias IN (${placeholders})
             LIMIT 30`,
					)
					.all(p.id, ...normArr) as Array<{ id: string; name: string; profile_type: string; alias: string }>;
				for (const r of byAliasRows) {
					if (!matchedByProfile.has(r.id)) {
						matchedByProfile.set(r.id, { id: r.id, name: r.name, profileType: r.profile_type, matchedTerm: r.alias });
					}
				}

				for (const hit of matchedByProfile.values()) {
					const esc = hit.matchedTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
					const wb = new RegExp(`(?:^|[^A-Za-z0-9])${esc}(?:[^A-Za-z0-9]|$)`);
					if (!wb.test(articleBody)) continue;
					upsertProfileLink({
						fromProfileId: hit.id,
						toProfileId: p.id,
						relationType: 'mentioned_in',
						roleLabel: `Named in article (${hit.profileType.replace(/_/g, ' ')})`,
						startDate: p.startDate,
						status: 'observed',
						confidence: 0.9,
						angle: 'corporate',
						sourceCorpus: PIPELINE_CORPUS,
						evidenceNote: `Matched "${hit.matchedTerm}" in ${p.name}`,
					});
					upsertTimelineEntry({
						profileId: hit.id,
						eventDate: p.startDate,
						title: p.name.slice(0, 180),
						summary: articleBody.replace(/\s+/g, ' ').trim().slice(0, 420),
						angle: 'general',
						entryKind: 'observation',
						sourceCorpus: PIPELINE_CORPUS,
						dedupeHint: `rss-event|${p.id}`,
						confidence: 0.9,
						metadata: { linkedProfileId: p.id, sourceKind: 'rss' },
					});
					rssEventsLinked += 1;
				}
			}
		}
	}

	return {
		duplicateAlignments,
		rssEventsLinked,
		rssExcerpts,
		alignmentProposed,
		sharedAffiliation,
		graphCorroborated,
		softSharedHubLinks,
	};
}

/** Check recently seen RSS feed state files under .data/news-feeds/*-state.json for matches. */
function checkLocalRssStateFiles(profileName: string): Array<{ title: string; url: string; at: string; feedId: string }> {
	const needle = profileName.replace(/\s*\([^)]*\)\s*/g, ' ').trim().toLowerCase();
	if (needle.length < 5) return [];
	const dir = path.join(process.cwd(), '.data', 'news-feeds');
	if (!fs.existsSync(dir)) return [];
	const hits: Array<{ title: string; url: string; at: string; feedId: string }> = [];
	try {
		for (const file of fs.readdirSync(dir)) {
			if (!file.endsWith('-state.json')) continue;
			const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as {
				seenUrls?: Record<string, { title?: string; at?: string; feedId?: string }>;
			};
			for (const [url, info] of Object.entries(raw.seenUrls || {})) {
				const title = String(info?.title || '');
				if (title.toLowerCase().includes(needle)) {
					hits.push({
						title,
						url,
						at: String(info?.at || '').slice(0, 10),
						feedId: String(info?.feedId || 'rss'),
					});
					if (hits.length >= 6) return hits;
				}
			}
		}
	} catch {
		/* best effort */
	}
	return hits;
}

type CrawledResource = {
	url: string;
	title: string;
	kind: 'website' | 'pdf' | 'data_layer';
	excerpt: string;
	pdfsExtracted: number;
};

type LocalDeedRecord = {
	knowledgeDocumentId: string;
	date: string | null;
	county: string;
	instrument: string;
	docType: string;
	grantor: string;
	grantee: string;
	partyRole: string;
	book: string;
	pages: string;
	legal: string;
	legalReadable: string;
	consideration: string;
	mortgageAmount: string;
	detailUrl: string;
};

function translatePlssToReadable(legal: string): string {
	const raw = String(legal || '').replace(/\s+/g, ' ').trim();
	if (!raw || /^unknown$/i.test(raw) || /^see inst/i.test(raw)) return '';
	const parts: string[] = [];
	// Match S17 T3N R20E SE NW or S17 T3 R20 SE NW Partial
	const m1 = raw.match(
		/\b[Ss](\d{1,2})\s+[Tt](\d{1,2})([NnSs])?\s+[Rr](\d{1,2})([EeWw])?(?:\s+((?:(?:NE4?|NW4?|SE4?|SW4?|N2|S2|E2|W2|Partial|Part)\s*)+))?/i,
	);
	if (m1) {
		const sec = m1[1];
		const twp = `${m1[2]}${m1[3] ? m1[3].toUpperCase() : ''}`;
		const rng = `${m1[4]}${m1[5] ? m1[5].toUpperCase() : ''}`;
		const qtr = (m1[6] || '').trim();
		parts.push(`${qtr ? `${qtr} of ` : ''}Section ${sec}, Township ${twp}, Range ${rng}`);
	}
	// Match compact lowercase: pt se4 nw4 s17 t3 r20 or nw-sw sec 15-3n-19e
	const m2 = raw.match(
		/\b((?:pt\s+)?(?:(?:ne4?|nw4?|se4?|sw4?|n2|s2|e2|w2)[-\s]*){1,4})\s+sec\.?\s+(\d{1,2})-(\d{1,2}[ns]?)-(\d{1,2}[ew]?)\b/i,
	);
	if (!m1 && m2) {
		parts.push(
			`${m2[1].trim().toUpperCase()} of Section ${m2[2]}, Township ${m2[3].toUpperCase()}, Range ${m2[4].toUpperCase()}`,
		);
	}
	const m3 = raw.match(
		/\b((?:pt\s+)?(?:(?:ne4?|nw4?|se4?|sw4?|n2|s2|e2|w2)\s+){1,4})[Ss](\d{1,2})\s+[Tt](\d{1,2})([NnSs])?\s+[Rr](\d{1,2})([EeWw])?\b/i,
	);
	if (!m1 && !m2 && m3) {
		parts.push(
			`${m3[1].trim().toUpperCase()} of Section ${m3[2]}, Township ${m3[3]}${(m3[4] || '').toUpperCase()}, Range ${m3[5]}${(m3[6] || '').toUpperCase()}`,
		);
	}
	return parts.join('; ') || raw;
}

function parseOkcrDocToLocalDeed(
	doc: { id: string; title: string; url: string | null; raw_text: string },
	subjectNamesLower: string[],
): LocalDeedRecord | null {
	const txt = String(doc.raw_text || '');
	if (!txt) return null;
	const field = (label: string) => {
		const m = txt.match(new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'im'));
		return m ? String(m[1] || '').trim() : '';
	};
	const county = (field('County') || doc.title.split(':')[0] || '').replace(/^LeFlore County$/i, 'Le Flore County').trim();
	const instrument = field('Instrument') || doc.title.match(/\b(I-?\d{4}-\d+)\b/i)?.[1] || '';
	const docType = field('Type') || doc.title.split(/\s+I-/i)[0]?.trim() || 'Deed';
	const recordedRaw = field('Recorded');
	let date: string | null = null;
	const us = recordedRaw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
	if (us) date = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
	else {
		const iso = recordedRaw.match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (iso) date = iso[0];
	}
	const grantor = field('Grantor') || field('Grantors') || '';
	const grantee = field('Grantee') || field('Grantees') || '';
	const book = field('Book');
	const pages = field('Pages');
	const legal = field('Legal');
	const consideration = field('Consideration');
	const mortgageAmount = field('Mortgage amount');
	const detailUrl = field('Detail URL') || doc.url || '';

	const g1Low = grantor.toLowerCase();
	const g2Low = grantee.toLowerCase();
	const inG1 = subjectNamesLower.some((n) => n.length >= 5 && g1Low.includes(n));
	const inG2 = subjectNamesLower.some((n) => n.length >= 5 && g2Low.includes(n));
	const partyRole = inG1 && inG2 ? 'Grantor & Grantee' : inG1 ? 'Grantor' : inG2 ? 'Grantee' : 'Party';

	return {
		knowledgeDocumentId: doc.id,
		date,
		county: county || 'Unknown County',
		instrument,
		docType,
		grantor,
		grantee,
		partyRole,
		book: book && !/^unknown$/i.test(book) ? book : '',
		pages: pages && !/^unknown$/i.test(pages) ? pages : '',
		legal: legal && !/^unknown$/i.test(legal) ? legal : '',
		legalReadable: translatePlssToReadable(legal),
		consideration: consideration && !/^unknown$/i.test(consideration) ? consideration : '',
		mortgageAmount: mortgageAmount && !/^unknown$/i.test(mortgageAmount) ? mortgageAmount : '',
		detailUrl,
	};
}

/**
 * Gather all recorded county deeds for this profile from its timeline_entries AND
 * cross-search local knowledge.sqlite across the profile's county-recorder aliases
 * so historical deeds (prior purchases, affidavits, releases) are automatically surfaced.
 */
function gatherLocalDeedsForProfile(detail: ProfileDetail): LocalDeedRecord[] {
	const kPath = getKnowledgeSqlitePath();
	if (!fs.existsSync(kPath)) return [];

	const pdb = getProfilesDb();
	let kdb: DatabaseSync | null = null;
	try {
		kdb = new DatabaseSync(kPath, { readOnly: true });
		const byDocId = new Map<string, LocalDeedRecord>();

		// Build lowercase needle set from canonical name + recorder aliases (e.g. "BURRIS, ALAN R.", "BURNS, ALAN")
		const nameNeedles = new Set<string>();
		const addNeedle = (s: string) => {
			const clean = String(s || '').replace(/\s+/g, ' ').trim();
			if (clean.length >= 5) nameNeedles.add(clean.toLowerCase());
		};
		addNeedle(detail.profile.name);
		for (const al of detail.aliases || []) {
			if (al.aliasKind === 'slug') continue;
			addNeedle(al.alias);
		}
		// Also build "LAST, FIRST" from canonical person name ("Alan R. Burris" -> "burris, alan")
		if (detail.profile.profileType === 'person') {
			const parts = detail.profile.name.replace(/\b(?:jr\.?|sr\.?|ii|iii|iv)\b/gi, '').trim().split(/\s+/).filter(Boolean);
			if (parts.length >= 2) {
				const first = parts[0]!;
				const last = parts[parts.length - 1]!;
				if (first.length >= 2 && last.length >= 3) {
					addNeedle(`${last}, ${first}`);
					addNeedle(`${last} ${first}`);
				}
			}
		}
		const needlesArr = [...nameNeedles];

		const getDoc = kdb.prepare('SELECT id, title, url, raw_text FROM documents WHERE id = ?');

		// 1. Load all existing land_records timeline entries for this profile
		const existingTl = pdb
			.prepare(`SELECT metadata_json FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records' LIMIT 60`)
			.all(detail.profile.id) as Array<{ metadata_json: string | null }>;
		const knownCounties = new Set<string>();
		for (const row of existingTl) {
			try {
				const m = JSON.parse(row.metadata_json || '{}') as { knowledgeDocumentId?: string };
				if (!m.knowledgeDocumentId || byDocId.has(m.knowledgeDocumentId)) continue;
				const doc = getDoc.get(m.knowledgeDocumentId) as { id: string; title: string; url: string | null; raw_text: string } | undefined;
				if (!doc) continue;
				const parsed = parseOkcrDocToLocalDeed(doc, needlesArr);
				if (parsed) {
					byDocId.set(doc.id, parsed);
					if (parsed.county && parsed.county !== 'Unknown County') knownCounties.add(parsed.county.toLowerCase());
				}
			} catch {
				/* skip */
			}
		}

		// Also collect county names from profile locations
		for (const loc of detail.locations || []) {
			if (loc.county) knownCounties.add(loc.county.toLowerCase());
			const mCty = String(loc.raw || '').match(/\b([A-Za-z ]+ County)\b/i);
			if (mCty) knownCounties.add(mCty[1]!.trim().toLowerCase());
		}

		// 2. Cross-search local knowledge.sqlite FTS for additional county deeds matching recorder aliases
		// (only when we have a county constraint OR a distinctive multi-word recorder alias, to avoid false hits)
		const ftsQueries = new Set<string>();
		for (const al of detail.aliases || []) {
			if (al.aliasKind === 'slug') continue;
			const clean = String(al.alias || '').replace(/["']/g, '').trim();
			if (clean.includes(',') || (clean === clean.toUpperCase() && clean.split(/\s+/).length >= 2 && clean.length >= 7)) {
				ftsQueries.add(clean);
			}
		}
		if (detail.profile.profileType === 'person' && knownCounties.size > 0) {
			const parts = detail.profile.name.replace(/\b(?:jr\.?|sr\.?|ii|iii|iv)\b/gi, '').trim().split(/\s+/).filter(Boolean);
			if (parts.length >= 2) {
				ftsQueries.add(`${parts[parts.length - 1]}, ${parts[0]}`);
			}
		}

		if (ftsQueries.size > 0 && knownCounties.size > 0) {
			const ftsStmt = kdb.prepare(
				`SELECT DISTINCT d.id, d.title, d.url, d.raw_text
         FROM chunks_fts f
         JOIN chunks c ON c.rowid = f.rowid
         JOIN documents d ON d.id = c.document_id
         WHERE chunks_fts MATCH ?
           AND d.url LIKE '%okcountyrecords.com/detail/%'
         LIMIT 20`,
			);
			const countyTerm = [...knownCounties][0]!.replace(/\s+county$/i, '').replace(/[^a-z ]/gi, '').trim();
			for (const qTerm of [...ftsQueries].slice(0, 4)) {
				const safePhrase = qTerm.replace(/"/g, '').trim();
				if (safePhrase.length < 5) continue;
				try {
					const matchExpr = countyTerm ? `"${safePhrase}" AND "${countyTerm}"` : `"${safePhrase}"`;
					const rows = ftsStmt.all(matchExpr) as Array<{ id: string; title: string; url: string | null; raw_text: string }>;
					for (const doc of rows) {
						if (byDocId.has(doc.id)) continue;
						const parsed = parseOkcrDocToLocalDeed(doc, needlesArr);
						if (!parsed) continue;
						// Verify exact match in Grantor or Grantee (not just random mention)
						if (parsed.partyRole === 'Party') continue;
						// Verify county matches one of the profile's counties
						if (knownCounties.size > 0 && !knownCounties.has(parsed.county.toLowerCase())) continue;
						byDocId.set(doc.id, parsed);
						// Persist newly discovered historical county deed onto timeline_entries!
						const summaryParts = [
							`${parsed.grantor} → ${parsed.grantee}`,
							parsed.legal ? `Legal: ${parsed.legal}` : null,
							parsed.book && parsed.pages ? `Book ${parsed.book}, Pages ${parsed.pages}` : null,
						].filter(Boolean);
						upsertTimelineEntry({
							profileId: detail.profile.id,
							eventDate: parsed.date,
							title: `${parsed.county}: ${parsed.docType} ${parsed.instrument} (${parsed.partyRole})`.trim(),
							summary: summaryParts.join(' · '),
							angle: 'land_records',
							entryKind: 'observation',
							geoLabel: `${parsed.county}, Oklahoma`,
							sourceCorpus: 'knowledge-sqlite',
							dedupeHint: `land_deed|${detail.profile.id}|${doc.id}|${parsed.partyRole}`,
							confidence: 0.9,
							metadata: {
								knowledgeDocumentId: doc.id,
								partyRole: parsed.partyRole,
								instrument: parsed.instrument,
								docType: parsed.docType,
								county: parsed.county,
								detailUrl: parsed.detailUrl || undefined,
							},
						});
					}
				} catch {
					/* ignore FTS syntax edge cases */
				}
			}
		}

		return [...byDocId.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
	} catch {
		return [];
	} finally {
		try {
			kdb?.close();
		} catch {
			/* ignore */
		}
	}
}

const US_STATE_FULL_NAMES: Record<string, string> = {
	AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
	CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
	HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
	KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
	MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri',
	MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
	NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
	OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
	SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
	VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
	DC: 'District of Columbia',
};


/** First + last only (drop middle name/initial). Used for LinkedIn + person SearX variants. */
function personNameWithoutMiddle(fullName: string): string {
	const parts = String(fullName || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	if (parts.length < 2) return parts.join(' ');
	if (parts.length === 2) return `${parts[0]} ${parts[1]}`;
	return `${parts[0]} ${parts[parts.length - 1]}`;
}

/**
 * Address city + closest largest city + largest suburb (all people LinkedIn / directory geo).
 * Example: Carrollton → (Carrollton OR Dallas OR Plano). Dallas → (Dallas OR Plano).
 */
function personAddressCityAndNearestLarge(
	city: string,
	stateAbbrev: string,
	stateFull: string = '',
): string {
	const cityRaw = String(city || '').replace(/"/g, '').trim();
	const cityKey = cityRaw.toLowerCase().replace(/\./g, '');
	const st = String(stateAbbrev || '').trim().toUpperCase() || '';
	/** Suburb / secondary city → single nearest primary city people self-ID. */
	const nearestLarge: Record<string, string> = {
		// DFW → Dallas (north / east / central)
		carrollton: 'Dallas',
		plano: 'Dallas',
		frisco: 'Dallas',
		mckinney: 'Dallas',
		'mc kinney': 'Dallas',
		richardson: 'Dallas',
		garland: 'Dallas',
		irving: 'Dallas',
		denton: 'Dallas',
		allen: 'Dallas',
		lewisville: 'Dallas',
		'flower mound': 'Dallas',
		coppell: 'Dallas',
		addison: 'Dallas',
		'farmers branch': 'Dallas',
		'the colony': 'Dallas',
		'little elm': 'Dallas',
		rowlett: 'Dallas',
		mesquite: 'Dallas',
		sachse: 'Dallas',
		wylie: 'Dallas',
		murphy: 'Dallas',
		'university park': 'Dallas',
		'highland park': 'Dallas',
		'cedar hill': 'Dallas',
		desoto: 'Dallas',
		duncanville: 'Dallas',
		lancaster: 'Dallas',
		rockwall: 'Dallas',
		forney: 'Dallas',
		prosper: 'Dallas',
		celina: 'Dallas',
		anna: 'Dallas',
		melissa: 'Dallas',
		grapevine: 'Dallas',
		southlake: 'Dallas',
		colleyville: 'Dallas',
		euless: 'Dallas',
		bedford: 'Dallas',
		hurst: 'Dallas',
		// Mid-cities lean Dallas for LinkedIn self-ID
		arlington: 'Dallas',
		'grand prairie': 'Dallas',
		// West / SW DFW → Fort Worth
		'fort worth': 'Fort Worth',
		'ft worth': 'Fort Worth',
		'ft. worth': 'Fort Worth',
		keller: 'Fort Worth',
		mansfield: 'Fort Worth',
		burleson: 'Fort Worth',
		'north richland hills': 'Fort Worth',
		'haltom city': 'Fort Worth',
		weatherford: 'Fort Worth',
		'trophy club': 'Fort Worth',
		benbrook: 'Fort Worth',
		azle: 'Fort Worth',
		'white settlement': 'Fort Worth',
		// Houston area
		'the woodlands': 'Houston',
		'sugar land': 'Houston',
		katy: 'Houston',
		pearland: 'Houston',
		cypress: 'Houston',
		spring: 'Houston',
		'missouri city': 'Houston',
		conroe: 'Houston',
		baytown: 'Houston',
		'league city': 'Houston',
		'pasadena|tx': 'Houston',
		// Austin area
		'round rock': 'Austin',
		'cedar park': 'Austin',
		georgetown: 'Austin',
		pflugerville: 'Austin',
		leander: 'Austin',
		kyle: 'Austin',
		buda: 'Austin',
		// San Antonio area
		'new braunfels': 'San Antonio',
		schertz: 'San Antonio',
		boerne: 'San Antonio',
		// OKC area
		edmond: 'Oklahoma City',
		norman: 'Oklahoma City',
		moore: 'Oklahoma City',
		yukon: 'Oklahoma City',
		'midwest city': 'Oklahoma City',
		okc: 'Oklahoma City',
		// Tulsa area
		'broken arrow': 'Tulsa',
		owasso: 'Tulsa',
		jenks: 'Tulsa',
		bixby: 'Tulsa',
		'sand springs': 'Tulsa',
		// NYC boroughs / satellites
		brooklyn: 'New York',
		manhattan: 'New York',
		queens: 'New York',
		bronx: 'New York',
		'staten island': 'New York',
		'jersey city': 'New York',
		hoboken: 'New York',
		newark: 'New York',
		// LA area
		'pasadena|ca': 'Los Angeles',
		'long beach': 'Los Angeles',
		'santa monica': 'Los Angeles',
		'glendale|ca': 'Los Angeles',
		burbank: 'Los Angeles',
		anaheim: 'Los Angeles',
		irvine: 'Los Angeles',
		// Bay Area — San Francisco is the largest self-ID for most; South Bay → San Jose when closer
		oakland: 'San Francisco',
		berkeley: 'San Francisco',
		'palo alto': 'San Francisco',
		'mountain view': 'San Jose',
		sunnyvale: 'San Jose',
		cupertino: 'San Jose',
		fremont: 'San Jose',
		// Chicago
		evanston: 'Chicago',
		naperville: 'Chicago',
		schaumburg: 'Chicago',
		'oak park': 'Chicago',
		// Denver
		aurora: 'Denver',
		boulder: 'Denver',
		lakewood: 'Denver',
		centennial: 'Denver',
		// Seattle
		bellevue: 'Seattle',
		redmond: 'Seattle',
		tacoma: 'Seattle',
		kirkland: 'Seattle',
		// Atlanta
		marietta: 'Atlanta',
		alpharetta: 'Atlanta',
		decatur: 'Atlanta',
		'sandy springs': 'Atlanta',
		// Phoenix
		scottsdale: 'Phoenix',
		tempe: 'Phoenix',
		mesa: 'Phoenix',
		chandler: 'Phoenix',
		'glendale|az': 'Phoenix',
		// Miami
		'fort lauderdale': 'Miami',
		'boca raton': 'Miami',
		'hollywood beach': 'Miami',
	};
	/** Cities that are already the primary metro anchor — no second city. */
	const alreadyLarge = new Set(
		[
			'dallas',
			'houston',
			'austin',
			'san antonio',
			'oklahoma city',
			'tulsa',
			'new york',
			'nyc',
			'los angeles',
			'chicago',
			'denver',
			'seattle',
			'atlanta',
			'phoenix',
			'miami',
			'san francisco',
			'san jose',
			'fort worth',
			'ft worth',
			'ft. worth',
		].map((s) => s.toLowerCase()),
	);

	/** Primary city → largest suburb people also self-ID (LinkedIn / directories). */
	const largestSuburbByPrimary: Record<string, string> = {
		Dallas: 'Plano',
		'Fort Worth': 'Arlington',
		Houston: 'Pasadena',
		Austin: 'Round Rock',
		'San Antonio': 'New Braunfels',
		'Oklahoma City': 'Norman',
		Tulsa: 'Broken Arrow',
		'New York': 'Jersey City',
		'Los Angeles': 'Long Beach',
		Chicago: 'Aurora',
		Denver: 'Aurora',
		Seattle: 'Tacoma',
		Atlanta: 'Sandy Springs',
		Phoenix: 'Mesa',
		Miami: 'Fort Lauderdale',
		'San Francisco': 'Oakland',
		'San Jose': 'Fremont',
	};

	const fmt = (t: string) => (/^\w+$/.test(t) ? t : `"${t}"`);
	const uniqPush = (arr: string[], t: string) => {
		const v = String(t || '').replace(/"/g, '').trim();
		if (!v) return;
		if (arr.some((x) => x.toLowerCase() === v.toLowerCase())) return;
		arr.push(v);
	};
	const joinOr = (terms: string[]) => {
		if (!terms.length) return '';
		if (terms.length === 1) return terms[0]!;
		return `(${terms.map(fmt).join(' OR ')})`;
	};

	if (!cityRaw) {
		if (st === 'TX' || /texas/i.test(stateFull)) {
			return joinOr(['Dallas', largestSuburbByPrimary.Dallas!]);
		}
		if (st === 'OK' || /oklahoma/i.test(stateFull)) {
			return joinOr(['Oklahoma City', largestSuburbByPrimary['Oklahoma City']!]);
		}
		return String(stateFull || stateAbbrev || '').trim();
	}

	const canonAnchor: Record<string, string> = {
		nyc: 'New York',
		'ft worth': 'Fort Worth',
		'ft. worth': 'Fort Worth',
		okc: 'Oklahoma City',
	};

	if (alreadyLarge.has(cityKey)) {
		const primary = canonAnchor[cityKey] || cityRaw;
		const terms: string[] = [];
		uniqPush(terms, primary);
		const suburb = largestSuburbByPrimary[primary];
		if (suburb) uniqPush(terms, suburb);
		return joinOr(terms);
	}

	const stKey = st ? `${cityKey}|${st.toLowerCase()}` : '';
	const large = (stKey && nearestLarge[stKey]) || nearestLarge[cityKey];
	if (!large) {
		// Unmapped suburb: city only (do not invent metro soup).
		return cityRaw;
	}

	const terms: string[] = [];
	uniqPush(terms, cityRaw);
	uniqPush(terms, large);
	const suburb = largestSuburbByPrimary[large];
	if (suburb) uniqPush(terms, suburb);
	return joinOr(terms);
}

function expandUsStateName(raw: string | null | undefined): { abbrev: string; full: string } {
	const s = String(raw || '').trim();
	if (!s) return { abbrev: '', full: '' };
	const upper = s.toUpperCase();
	if (US_STATE_FULL_NAMES[upper]) return { abbrev: upper, full: US_STATE_FULL_NAMES[upper]! };
	for (const [abbr, full] of Object.entries(US_STATE_FULL_NAMES)) {
		if (full.toLowerCase() === s.toLowerCase()) return { abbrev: abbr, full };
	}
	return { abbrev: s.length === 2 ? upper : '', full: s };
}

function extractSubdivisionOrTownHint(legal: string): string {
	const raw = String(legal || '').replace(/\s+/g, ' ').trim();
	if (!raw || /^unknown$/i.test(raw) || /^see inst/i.test(raw)) return '';
	// Match leading subdivision/townsite before B## L## or L## (e.g. "PHILLIPS B89 L10" -> "Phillips")
	const m = raw.match(/^([A-Z][A-Z0-9'’./ -]{2,32}?)\s+(?:B\d+[A-Z]?\s+L\d+|BLK\.?\s*\d+|L\d+)/);
	if (m && !/^S\d{1,2}\s+T\d/i.test(m[1]!)) {
		const candidate = m[1]!.replace(/\b(?:ORIG|ADD|ADDITION|SUBDIVISION|SUBD|TOWN OF|CITY OF)\b/gi, '').trim();
		if (candidate.length >= 3) {
			return candidate
				.toLowerCase()
				.replace(/\b[a-z]/g, (c) => c.toUpperCase());
		}
	}
	return '';
}

/** Stage 3: Live internet crawl via SearXNG + existing `fetch_url` (websites, PDFs, data layers). */

/**
 * Obituary / funeral SearXNG priority for person (and firm-connected people) research.
 * Default ON (2026-12-23). Set AUTO_RESEARCH_PRIORITIZE_OBITUARIES=0 or
 * RESEARCH_FILL_PRIORITIZE_OBITUARIES=0 to disable. Explicit =1 still forces on.
 */
function envPrioritizeObituaries(): boolean {
	const keys = ['AUTO_RESEARCH_PRIORITIZE_OBITUARIES', 'RESEARCH_FILL_PRIORITIZE_OBITUARIES'] as const;
	for (const k of keys) {
		const v = process.env[k];
		if (v != null && /^(0|false|off|no)$/i.test(String(v).trim())) return false;
	}
	for (const k of keys) {
		const v = process.env[k];
		if (v != null && /^(1|true|on|yes)$/i.test(String(v).trim())) return true;
	}
	return true;
}

/**
 * Run the 3-phase family-history agent during person Hydrate (Gemini family-tree path).
 * Default ON when obituary priority is on. Set AUTO_RESEARCH_FAMILY_HISTORY=0 to disable.
 * AUTO_RESEARCH_FAMILY_HISTORY_FULL=1 enables the Ollama tool loop (slower); default is searxOnly.
 */
function envFamilyHistoryOnHydrate(): boolean {
	const v = process.env.AUTO_RESEARCH_FAMILY_HISTORY;
	if (v != null && /^(0|false|off|no)$/i.test(String(v).trim())) return false;
	if (v != null && /^(1|true|on|yes)$/i.test(String(v).trim())) return true;
	return envPrioritizeObituaries();
}

function envFamilyHistoryFullToolLoop(): boolean {
	return /^(1|true|on|yes)$/i.test(String(process.env.AUTO_RESEARCH_FAMILY_HISTORY_FULL || '').trim());
}

/** Connected person peers on a firm/nonprofit card (employment / governance / soft ties). */
function collectConnectedPersonNamesForObitSearch(detail: ProfileDetail, limit = 5): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string | null | undefined) => {
		const peerName = String(raw || '')
			.replace(/\s*\([^)]*\)\s*/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		if (peerName.length < 5) return;
		if (
			/^(?:chief|ceo|cfo|coo|cto|president|director|officer|key executive|vice president|vp)\b/i.test(
				peerName,
			)
		) {
			return;
		}
		const key = peerName.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		out.push(peerName);
	};
	for (const lnk of detail.links || []) {
		if (out.length >= limit) break;
		const rel = String(lnk.relationType || '');
		if (!/^(?:employed_by|affiliated_with|business_tie|registered_at|owned_by)$/.test(rel)) continue;
		const isOut = lnk.fromProfileId === detail.profile.id;
		const peerType = isOut ? lnk.toType : lnk.fromType;
		if (peerType !== 'person') continue;
		push(isOut ? lnk.toName : lnk.fromName);
	}
	for (const emp of detail.employmentHistory || []) {
		if (out.length >= limit) break;
		// employmentHistory is usually person→org; ignore unless a person name field appears
		const maybe = (emp as { personName?: string; name?: string }).personName
			|| (emp as { personName?: string; name?: string }).name;
		if (maybe && personNameTokens(maybe).length >= 2) push(maybe);
	}
	return out.slice(0, limit);
}

/** Firm-marketing / employer-history noise that should not pad a person Timeline. */
const FIRM_BOILERPLATE_MILESTONE_RE =
	/\b(?:assets under management|\bAUM\b|manages?\s+\$[\d.,]+\s*(?:billion|million|trillion)|serves?\s+[\d,]+\s+(?:states?|clients?|advisors?|households?)|licensed advisors?|founded as|began in\s+(?:1[6-9]|20)\d{2}|investors syndicate|headquartered in|corporate parent|subsidiary of|nasdaq\s*:\s*[A-Z]{1,5}|nyse\s*:\s*[A-Z]{1,5}|client(?:s)?\s+across|wealth-management network|retail wealth-management)\b/i;

function personNameTokens(name: string): string[] {
	const cleaned = stripPersonCredentialSuffixes(name).name || name;
	return String(cleaned || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.split(/\s+/)
		.map((t) => t.replace(/[^A-Za-z'-]/g, ''))
		.filter((t) => t.length >= 3 && !/^(?:jr|sr|iii|ii|iv|the|and)$/i.test(t));
}

/**
 * Require First+Last for multi-token people. Last-name-only (or bare first-name
 * brand domains like tinytask/tinypng) must not count as a person mention.
 */
function textMentionsPerson(hay: string, personName: string): boolean {
	const tokens = personNameTokens(personName);
	if (!tokens.length) return false;
	const last = tokens[tokens.length - 1]!;
	const reLast = new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
	if (tokens.length >= 2) {
		const first = tokens[0]!;
		const reFirst = new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
		return reFirst.test(hay) && reLast.test(hay);
	}
	return reLast.test(hay);
}

/** Generic memorial / obituary index pages — never persist as Sources. */
function isGenericMemorialIndexUrl(url: string): boolean {
	try {
		const u = new URL(url);
		const host = u.hostname.replace(/^www\./i, '').toLowerCase();
		const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
		if (
			/(?:dignitymemorial|echovita|tributes)\.com$/i.test(host) &&
			/^\/obituaries(?:\/name)?$/i.test(path)
		) {
			return true;
		}
		// legacy.com/us/obituaries/local/{state}/{city} — city index, not a person memorial
		if (/legacy\.com$/i.test(host) && /\/obituaries\/local\/[^/]+\/[^/]+$/i.test(path)) {
			return true;
		}
		if (/(?:legacy|echovita|dignitymemorial|tributes)\.com$/i.test(host) && path === '/obituaries') {
			return true;
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * Domain-root / brand hits that only echo the first name (tinytask.net, tinypng.com)
 * without the surname — Step 4 false positives for short given names.
 */
function isFirstNameOnlyBrandDomainHit(url: string, personName: string): boolean {
	const tokens = personNameTokens(personName);
	if (tokens.length < 2) return false;
	const first = tokens[0]!.toLowerCase();
	const last = tokens[tokens.length - 1]!.toLowerCase();
	if (first.length < 3 || last.length < 3) return false;
	let host = '';
	try {
		host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
	} catch {
		return false;
	}
	const hostCompact = host.replace(/[^a-z0-9]/g, '');
	if (!hostCompact.includes(first)) return false;
	if (hostCompact.includes(last)) return false;
	return true;
}

function isNoiseCrawlUrl(url: string, personName: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return true;
	if (isGenericMemorialIndexUrl(url)) return true;
	if (isFirstNameOnlyBrandDomainHit(url, personName)) return true;
	try {
		const u = new URL(url);
		const host = u.hostname.replace(/^www\./i, '').toLowerCase();
		const path = (u.pathname || '').toLowerCase();
		// Google product help / mail / shared-doc chrome — never an entity website.
		if (
			host === 'support.google.com' ||
			host === 'mail.google.com' ||
			host === 'accounts.google.com' ||
			host === 'docs.google.com' ||
			host === 'drive.google.com' ||
			host === 'workspace.google.com' ||
			host === 'myaccount.google.com'
		) {
			return true;
		}
		// Tourist guides — often inaccurate for research; never keep as website/source.
		if (host === 'lonelyplanet.com' || host.endsWith('.lonelyplanet.com')) {
			return true;
		}
		// Real-estate listing aggregators — frequently 403 / bot-blocked; never crawl or keep.
		// National UMC portal + libraryhost archives — not a local church/org website.
		if (
			/(?:^|\.)(?:zillow|redfin|realtor|trulia)\.com$|(?:^|\.)umc\.org$|(?:^|\.)libraryhost\.com$/i.test(
				host,
			)
		) {
			return true;
		}
		// ZIP / product-SKU collisions when a firm ID (e.g. FDIC cert) is also a postal code.
		if (
			host === "unitedstateszipcodes.org" ||
			host.endsWith(".unitedstateszipcodes.org") ||
			host === "zip-codes.com" ||
			host.endsWith(".zip-codes.com") ||
			(/mapquest\.com$/i.test(host) && /\/\d{5}(?:-|\/|$)/i.test(path)) ||
			(/rs-online\.com$/i.test(host) && /\/dymo\//i.test(path))
		) {
			return true;
		}

		// Weather forecasts — never entity research sources.
		if (
			/(?:^|\.)(?:accuweather|wunderground|weatherbug|weatherchannel|openweathermap|foreca|weatheratlas|climacell|tomorrow\.io)\.(?:com|io)$/i.test(
				host,
			) ||
			host === 'weather.com' ||
			host.endsWith('.weather.com') ||
			host === 'weather.gov' ||
			host.endsWith('.weather.gov') ||
			host === 'timeanddate.com' ||
			host.endsWith('.timeanddate.com')
		) {
			return true;
		}
		if (/\/(?:weather|forecast|hourly-weather|radar)(?:\/|$)/i.test(path)) {
			return true;
		}
		// Consumer news wires / outlets — high noise for profile hydrate; skip crawl.
		if (
			/(?:^|\.)(?:cnn|foxnews|msnbc|nbcnews|cbsnews|nytimes|washingtonpost|usatoday|latimes|chicagotribune|nypost|theguardian|dailymail|huffpost|huffingtonpost|politico|thehill|axios|vox|slate|salon|buzzfeed|buzzfeednews|newsweek|tmz|breitbart|dailywire|mediaite|rawstory|apnews|reuters|bloomberg|cnbc|forbes|businessinsider|insider|dallasnews|star-telegram|chron|houstonchronicle|oklahoman|tulsaworld|newsok|ajc|miamiherald|seattletimes|sfchronicle|mercurynews|denverpost|azcentral|freep|oregonlive|npr|pbs)\.(?:com|org|co\.uk|net)$/i.test(
				host,
			) ||
			/(?:^|\.)bbc\.(?:com|co\.uk)$/i.test(host) ||
			host === 'msn.com' ||
			host.endsWith('.msn.com') ||
			host === 'news.yahoo.com' ||
			host === 'news.google.com' ||
			host === 'time.com' ||
			host === 'people.com' ||
			host === 'boston.com' ||
			host.endsWith('.bostonglobe.com') ||
			host === 'abcnews.go.com'
		) {
			return true;
		}
		// Opinion / editorial / columnist pages on any host.
		if (
			/\/(?:opinion|opinions|editorial|editorials|op-ed|oped|opeds|column|columns|columnist|columnists|commentary|commentaries|guest-essay|guest-essays|letters-to-the-editor|letter-to-the-editor)(?:\/|$)/i.test(
				path,
			)
		) {
			return true;
		}

		// Brand / product storefronts that collide with person names (e.g. mead.com vs Mead Robuck).
		if (host === 'mead.com' || host.endsWith('.mead.com')) {
			return true;
		}
		// Shopping / product marketplaces — never entity research sources.
		if (
			/(?:^|\.)(?:amazon|ebay|walmart|target|etsy|aliexpress|alibaba|wish|shein|temu|bestbuy|homedepot|lowes|wayfair|overstock|newegg|costco|samsclub|macys|nordstrom|kohls|craigslist|offerup|mercari|poshmark|depop|shopify|myshopify|bigcartel)\.(?:com|net|org)$/i.test(
				host,
			)
		) {
			return true;
		}
		// Ad networks / trackers.
		if (
			/(?:^|\.)(?:doubleclick|googlesyndication|googleadservices|adsense|taboola|outbrain|criteo|adnxs|adsrvr|moatads|amazon-adsystem)\.(?:com|net)$/i.test(
				host,
			) ||
			host === 'advertising.com' ||
			host.endsWith('.advertising.com')
		) {
			return true;
		}
		// Product / shop / cart / ads paths on any host.
		if (
			/\/(?:shop|shopping|store|stores|product|products|catalog|catalogue|cart|checkout|buy|order|orders|marketplace|ads?|advert|advertising|advertisement|sponsored|promo|promotions)(?:\/|$)/i.test(
				path,
			)
		) {
			return true;
		}
		if (host === 'google.com' || host.endsWith('.google.com')) {
			if (/^\/(?:search|url|imgres|maps\/search)\b/i.test(path)) return true;
		}
		// NSFW / spam image dumps (SearX noise for thin stubs).
		if (
			/(?:^|\.)(?:hardgif|xnxx|xvideos|pornhub|xhamster|redtube|youporn|spankbang|chaturbate)\.com$/i.test(
				host,
			)
		) {
			return true;
		}
		// People-finder / data-broker indexes — loose identifiers, high fraud.
		if (
			/(?:^|\.)(?:spokeo|whitepages|beenverified|truepeoplesearch|fastpeoplesearch|radaris|mylife|intelius|peoplefinders|peoplefinder|ussearch|instantcheckmate|cyberbackgroundchecks|officialusa)\.com$/i.test(
				host,
			)
		) {
			return true;
		}
		if (/(?:^|\.)marines\.mil$/i.test(host)) {
			if (/[?&]tag=/i.test(u.search)) return true;
			if (/search-results/i.test(path) && /[?&]page=\d+/i.test(u.search)) return true;
			if (
				/\/docs\/directory\b/i.test(path) ||
				/\/directory\/\d{4}\//i.test(path) ||
				(/directory/i.test(path) &&
					/\.pdf(?:$|\?)/i.test(`${path}${u.search || ''}`) &&
					/\b(?:mfr|marforres|phone|staff)\s*directory\b/i.test(
						decodeURIComponent(`${path}${u.search || ''}`),
					))
			) {
				return true;
			}
		}
		if (
			/(?:^|\.)(?:navysite\.de|navybuddies\.com)$/i.test(host) &&
			(/\/crewlist\b/i.test(path) || /commandlist\.php/i.test(path) || /[?&]commandid=/i.test(u.search))
		) {
			return true;
		}
		if (
			/(?:^|\.)jag\.navy\.mil$/i.test(host) &&
			(/\/military-justice\/filings-records\/?$/i.test(path) ||
				/\/military-justice\/?$/i.test(path) ||
				(/\/filings-records\b/i.test(path) && !/\/filings-records\/.+\//i.test(path)))
		) {
			return true;
		}
	} catch {
		/* ignore */
	}
	return false;
}

/** Drop employer founding / AUM / client-count milestones that never name the registrant. */
function isPersonCentricMilestone(
	personName: string,
	m: { title: string; summary: string },
	opts: { finraPerson?: boolean } = {},
): boolean {
	const hay = `${m.title}\n${m.summary}`;
	const mentions = textMentionsPerson(hay, personName);
	if (opts.finraPerson) {
		if (FIRM_BOILERPLATE_MILESTONE_RE.test(hay) && !mentions) return false;
		if (
			/\b(?:founded|incorporated|established|ipo|went public|acquired by|merger with)\b/i.test(hay) &&
			!mentions
		) {
			return false;
		}
	}
	return true;
}

function summaryHasFirmBoilerplateNoise(summary: string, personName: string): boolean {
	const raw = String(summary || '');
	const tl = raw.match(/##\s+Timeline\b([\s\S]*?)(?=\n##\s+|$)/i)?.[1] || '';
	if (!tl.trim()) return false;
	const bullets = tl.split(/\n/).filter((l) => /^\s*[-*]\s+/.test(l));
	let firmOnly = 0;
	for (const b of bullets) {
		if (FIRM_BOILERPLATE_MILESTONE_RE.test(b) && !textMentionsPerson(b, personName)) firmOnly += 1;
	}
	return firmOnly >= 1 && firmOnly >= Math.ceil(Math.max(bullets.length, 1) / 2);
}


/** Seed Overview Timeline from BrokerCheck employment / exams already on the profile. */
function collectFinraPersonMilestonesFromProfile(detail: ProfileDetail): SynthesizedMilestone[] {
	const crd = profileFinraCrd(detail);
	const out: SynthesizedMilestone[] = [];
	const seen = new Set<string>();
	const push = (date: string, title: string, summary: string, sourceUrl: string | null = null) => {
		const d = String(date || '').trim();
		const t = String(title || '').replace(/\s+/g, ' ').trim();
		const s = String(summary || '').replace(/\s+/g, ' ').trim();
		if (!d || !/\b(?:1[6-9]|20)\d{2}\b/.test(d) || (!t && !s)) return;
		const key = `${d}|${(t || s).toLowerCase().slice(0, 60)}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push({
			date: d,
			title: (t || s).slice(0, 160),
			summary: (s || t).slice(0, 600),
			sourceUrl,
			sourceKind: 'api',
		});
	};
	const bcUrl = crd ? `https://brokercheck.finra.org/individual/summary/${crd}` : null;
	for (const te of detail.recentTimeline || []) {
		const corpus = String(te.sourceCorpus || '');
		const title = String(te.title || '');
		const summary = String(te.summary || '');
		const hay = `${title}\n${summary}`;
		if (
			!/(?:finra|brokercheck|employment)/i.test(corpus) &&
			!/(?:Exam|registration|disclosure|Criminal|Customer Dispute)/i.test(title)
		) {
			continue;
		}
		if (FIRM_BOILERPLATE_MILESTONE_RE.test(hay) && !textMentionsPerson(hay, detail.profile.name)) {
			continue;
		}
		push(String(te.eventDate || ''), title, summary, bcUrl);
	}
	// Prefer structured employmentHistory when timeline rail is thin
	if (out.length < 3) {
		for (const emp of detail.employmentHistory || []) {
			const start = String(emp.startDate || '').trim();
			if (!start || !emp.orgName) continue;
			if (FIRM_BOILERPLATE_MILESTONE_RE.test(emp.evidenceNote || '') && !textMentionsPerson(emp.evidenceNote || '', detail.profile.name)) {
				// still keep the registration span itself; strip marketing from summary body
			}
			const end = String(emp.endDate || '').trim();
			const span = end ? `${start} → ${end}` : `${start} → Present`;
			const loc = String(emp.location || '').trim();
			const label = emp.isCurrent ? 'Current' : 'Previous';
			push(
				start,
				`${label} registration at ${emp.orgName}`,
				`${span}${loc ? ` · ${loc}` : ''}${crd ? ` · CRD# ${crd}` : ''}${emp.firmCrd ? ` · Firm CRD# ${emp.firmCrd}` : ''}`,
				bcUrl,
			);
		}
	}
	out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
	return out.slice(0, 12);
}




async function crawlInternetForProfile(
	detail: ProfileDetail,
	localDeeds: LocalDeedRecord[] = [],
	opts?: {
		onProgress?: (info: {
			phase: string;
			detail: string;
			done?: number;
			total?: number;
		}) => void;
	},
): Promise<{
	queriesRun: number;
	resources: CrawledResource[];
	searchSnippets: string[];
	pdfsExtracted: number;
	dataLayersFound: number;
}> {
	beginLiveCrawlSession({
		profileSlug: detail.profile.slug,
		profileName: detail.profile.name,
	});
	const report = (phase: string, detailText: string, done?: number, total?: number) => {
		try {
			opts?.onProgress?.({ phase, detail: detailText, done, total });
		} catch {
			/* UI progress must never fail the crawl */
		}
		try {
			const kind =
				phase === 'searx'
					? 'searx'
					: phase === 'pick'
						? 'pick'
						: phase === 'fetch'
							? 'fetch'
							: phase === 'fetched'
								? 'kept'
								: phase === 'crawl_summary'
									? 'summary'
									: 'info';
			appendLiveCrawlEvent({
				kind,
				text: detailText,
				done: done ?? null,
				total: total ?? null,
				profileSlug: detail.profile.slug,
			});
		} catch {
			/* live crawl log must never fail the crawl */
		}
	};
	const hostOf = (url: string): string => {
		try {
			return new URL(url).hostname.replace(/^www\./i, '') || url.slice(0, 48);
		} catch {
			return String(url || '').replace(/^https?:\/\//i, '').split('/')[0].slice(0, 48) || 'url';
		}
	};
	const shortUrl = (url: string): string => {
		try {
			const u = new URL(url);
			const host = u.hostname.replace(/^www\./i, '');
			const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
			const clipped = path.length > 36 ? `${path.slice(0, 34)}…` : path;
			return `${host}${clipped === '/' ? '' : clipped}`;
		} catch {
			return hostOf(url);
		}
	};
	// Never feed C/O · ETUX/ETAL · GIS/parcel tokens OR credential suffixes (CSPO/PMC-I/…) into SearXNG.
	const name = stripRollNoiseFromPersonSearchName(
		stripPersonCredentialSuffixes(
			detail.profile.name.replace(/\s*\([^)]*\)\s*/g, ' ').trim(),
		).name || detail.profile.name.replace(/\s*\([^)]*\)\s*/g, ' ').trim(),
	);
	const primaryLoc = detail.locations[0];
	// Also pull county/state & site context (e.g. dam, pond, lake, ranch) from linked region profiles when researching a person
	let linkedSiteName = '';
	let linkedSiteCounty = '';
	let linkedSiteState = '';
	let linkedSiteRiver = '';
	if (detail.profile.profileType === 'person') {
		for (const lnk of detail.links || []) {
			const peerType = lnk.fromProfileId === detail.profile.id ? lnk.toType : lnk.fromType;
			const peerId = lnk.fromProfileId === detail.profile.id ? lnk.toProfileId : lnk.fromProfileId;
			if (peerType !== 'region' || !peerId) continue;
			const peerDetail = getProfileDetail(peerId);
			if (!peerDetail) continue;
			const pm = (peerDetail.profile.metadata || {}) as Record<string, unknown>;
			linkedSiteName = peerDetail.profile.name
				.replace(/\s*\([^)]*\)\s*$/, '')
				.replace(/\b(?:dam|no\.?\s*\d+|#\d+)\b/gi, ' ')
				.replace(/\s+/g, ' ')
				.trim();
			linkedSiteCounty = String(pm.county || peerDetail.locations[0]?.county || '').trim();
			linkedSiteState = String(pm.stateAbbrev || pm.state || peerDetail.locations[0]?.state || '').trim();
			linkedSiteRiver = String(pm.river || '').replace(/^tr-/i, '').trim();
			break;
		}
	}
	const metaEarly = (detail.profile.metadata || {}) as Record<string, unknown>;
	const metaDeedPlace =
		metaEarly.deedPlace && typeof metaEarly.deedPlace === 'object'
			? (metaEarly.deedPlace as Record<string, unknown>)
			: null;
	const deedPlaceCounty = String(metaDeedPlace?.county || '').trim();
	const deedPlaceState = String(metaDeedPlace?.stateCode || metaDeedPlace?.state || '').trim();
	const deedPlaceCity = String(metaDeedPlace?.city || '').trim();
	const requireGeoSearch =
		metaEarly.requireGeoSearch === true ||
		metaEarly.createContext === 'deed' ||
		String(metaEarly.createContext || '') === 'deed';
	let countyHint = (primaryLoc?.county || deedPlaceCounty || localDeeds[0]?.county || linkedSiteCounty || '').trim();
	let stateInfo = expandUsStateName(
		primaryLoc?.state || deedPlaceState || linkedSiteState || (localDeeds.length ? 'OK' : ''),
	);
	let stateFull = stateInfo.full || (localDeeds.length ? 'Oklahoma' : '');
	let stateAbbrev = stateInfo.abbrev;
	let cityHint = (primaryLoc?.city || deedPlaceCity || '').trim();
	const isRegionProfile = detail.profile.profileType === 'region';
	// Region city/county/state: derive place from name/slug when locations are empty
	// (e.g. region:belle-isle-fl → Belle Isle + Florida) so SearX stays area-specific.
	if (isRegionProfile) {
		const metaR = (detail.profile.metadata || {}) as Record<string, unknown>;
		const hints = parseRegionPlaceHints({
			name: detail.profile.name,
			slug: detail.profile.slug,
			city: cityHint || (typeof metaR.city === 'string' ? metaR.city : undefined),
			county: countyHint || (typeof metaR.county === 'string' ? metaR.county : undefined),
			state:
				stateAbbrev ||
				stateFull ||
				(typeof metaR.stateAbbrev === 'string' ? metaR.stateAbbrev : undefined) ||
				(typeof metaR.state === 'string' ? metaR.state : undefined),
			country: typeof metaR.country === 'string' ? metaR.country : undefined,
		});
		if (hints.city) cityHint = hints.city;
		if (hints.county) countyHint = hints.county;
		if (hints.stateAbbrev || hints.stateFull) {
			stateInfo = expandUsStateName(hints.stateAbbrev || hints.stateFull);
			stateFull = stateInfo.full || hints.stateFull || stateFull;
			stateAbbrev = stateInfo.abbrev || hints.stateAbbrev || stateAbbrev;
		}
	}
	const locHint = [cityHint, countyHint, stateFull].filter(Boolean).slice(0, 2).join(' ') || '';
	const regionGeoRequired = isRegionProfile
		? [cityHint ? `"${cityHint.replace(/"/g, '')}"` : '', stateFull ? `"${stateFull}"` : stateAbbrev ? `"${stateAbbrev}"` : '']
				.filter(Boolean)
				.join(' ')
		: '';
	const quoted = `"${name.replace(/"/g, '')}"`;
	const nameNoMiddle = personNameWithoutMiddle(name);
	const isPersonWithDeeds =
		detail.profile.profileType === 'person' &&
		(localDeeds.length > 0 || Boolean(countyHint) || Boolean(linkedSiteName));

	// Collect distinct alternate / other names (e.g. maiden/married names or recorder variants)
	const altNameVariants: string[] = [];
	const seenVar = new Set<string>([name.toLowerCase()]);
	if (nameNoMiddle && nameNoMiddle.split(/\s+/).length >= 2 && !seenVar.has(nameNoMiddle.toLowerCase())) {
		seenVar.add(nameNoMiddle.toLowerCase());
		altNameVariants.push(nameNoMiddle);
	}
	for (const al of detail.aliases || []) {
		if (al.aliasKind === 'slug') continue;
		// Roll headers (C/O …) are metadata — never OR them into person SearXNG queries.
		if (isCareOfOrRollHeaderAlias(al.alias, al.aliasKind)) continue;
		const clean = stripRollNoiseFromPersonSearchName(String(al.alias || '').replace(/\s+/g, ' ').trim());
		if (!clean || clean.length < 5) continue;
		// Flip "LAST, FIRST" into "FIRST LAST" so web search can also match natural-order pages
		const flipped = clean.includes(',')
			? clean
					.split(',')
					.map((s) => s.trim())
					.reverse()
					.join(' ')
					.replace(/\s+/g, ' ')
					.trim()
			: clean;
		for (const cand of [flipped, clean]) {
			const low = cand.toLowerCase();
			if (cand.length >= 5 && !seenVar.has(low) && altNameVariants.length < 3) {
				seenVar.add(low);
				altNameVariants.push(cand);
			}
		}
	}

	const subdivTownHint =
		localDeeds.map((d) => extractSubdivisionOrTownHint(d.legal)).find(Boolean) || cityHint || '';

	const queries: Array<{ q: string; preferKind: 'website' | 'pdf' | 'data_layer' }> = [];
	const prioritizeObituaries = envPrioritizeObituaries();
	const isPerson = detail.profile.profileType === 'person';
	const isOrgWithPeople =
		detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit';
	const metaQ = (detail.profile.metadata || {}) as Record<string, unknown>;
	const currentIdentityGate = isPerson
		? personSkipsCurrentIdentitySources({
				startDate: detail.profile.startDate,
				endDate: detail.profile.endDate,
				metadata: metaQ,
			})
		: { skip: false, reason: null, ageYears: null, birthYear: null, deathYear: null };
	const skipCurrentIdentity = Boolean(currentIdentityGate.skip);
	// Broad first: quoted name only — SKIP for deed-create / requireGeoSearch (namesake trap).
	// When geo-required, lead with name + county/state instead of bare "First Last".
	{
		const parts = name.split(/\s+/).filter(Boolean);
		const broadPerson =
			isPerson && parts.length >= 2
				? `"${`${parts[0]} ${parts[parts.length - 1]}`.replace(/"/g, '')}"`
				: quoted;
		const broad = isPerson ? broadPerson : quoted;
		const geoLead = [cityHint ? `"${cityHint.replace(/"/g, '')}"` : '', countyHint ? `"${countyHint.replace(/"/g, '')}"` : '', stateFull || stateAbbrev]
			.filter(Boolean)
			.join(' ')
			.trim();
		if (requireGeoSearch && geoLead && broad && broad.length >= 5) {
			queries.push({ q: `${broad} ${geoLead}`.replace(/\s+/g, ' ').trim(), preferKind: 'website' });
		} else if (requireGeoSearch && !geoLead) {
			// No place on card — refuse bare-name lead (create UI should have blocked hydrate).
		} else if (broad && broad.length >= 5) {
			queries.push({ q: broad, preferKind: 'website' });
		}
	}
	const wikiUrlHint = [
		metaQ.wikipediaUrl,
		metaQ.wikidata_qid,
		metaQ.wikidataQid,
		...(detail.identifiers || []).map((i) =>
			i.scheme === 'wikidata' || i.scheme === 'url' ? `${i.scheme}:${i.value}` : '',
		),
	]
		.map((v) => String(v || '').trim())
		.filter(Boolean);
	const hasStrongWikiSpine =
		isPerson &&
		(wikiUrlHint.some((v) => /wikidata|wikipedia\.org|Q\d+/i.test(v)) ||
			Boolean(metaQ.wikipediaTitle) ||
			Boolean(metaQ.wikipediaArticleId));
	// Curated Step-4 query seeds (staging audits) — exact quoted name + domain cues first.
	{
		const seeds = Array.isArray(metaQ.step4QuerySeeds) ? metaQ.step4QuerySeeds : [];
		for (const raw of seeds.slice(0, 8)) {
			const q = String(raw || '')
				.replace(/\s+/g, ' ')
				.trim();
			if (q.length < 8) continue;
			queries.push({ q, preferKind: 'website' });
		}
	}
	// ERA/FINRA alternate crawl seeds — historical biography vs modern BrokerCheck when mash risk present.
	{
		const gate = validatePersonFinalContentConsistency({
			name: detail.profile.name,
			summary: detail.profile.summary,
			metadata: metaQ,
			identifierSchemes: detail.identifiers || [],
			lead: detail.profile.summary,
		});
		if (gate.needsAlternateSearch || gate.conflict) {
			for (const q of gate.alternateQueries.slice(0, 4)) {
				queries.push({ q, preferKind: 'website' });
			}
		} else if (
			typeof metaQ.skullAndBonesYear === 'number' &&
			metaQ.skullAndBonesYear < PRE_MODERN_SECURITIES_ERA_YEAR
		) {
			queries.push({
				q: `${quoted} "Skull and Bones" ${metaQ.skullAndBonesYear} Yale (biography OR industrialist OR "Federal Reserve") -BrokerCheck -FINRA`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
		}
	}

	// FAST SCAN: when Wikipedia / Wikidata is already on the card, pull official + wiki
	// spine BEFORE the long obituary/genealogy OR-stack (avoids long undirected waits).
	if (isPerson && hasStrongWikiSpine) {
		const officeHint = String(metaQ.office || metaQ.officeTitle || metaQ.tribe || '').trim();
		const deathY = String(metaQ.deathDate || detail.profile.endDate || '')
			.trim()
			.slice(0, 4);
		const wikiTitle = String(metaQ.wikipediaTitle || name).trim();
		// Do NOT search site:wikipedia.org here — wiki is already ingested via apiLookup,
		// and Step-4 ingest intentionally skips wikipedia/wikidata URLs.
		queries.push(
			{
				q: `${quoted}${officeHint ? ` "${officeHint.replace(/"/g, '')}"` : ''} (biography OR encyclopedia OR "who was" OR philanthropist OR conservationist OR financier)${deathY ? ` ${deathY}` : ''}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			},
			{
				q: `${quoted} (site:britannica.com OR site:nps.gov OR site:archives.gov OR site:rockarch.org OR site:nytimes.com OR site:washingtonpost.com)`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			},
			{
				q: `${quoted} (official OR government OR tribe OR "press release" OR "hall of fame" OR .edu OR .gov) ${[cityHint, stateFull].filter(Boolean).slice(0, 2).join(' ')}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			},
		);
	}
	// Obituary / funeral / memorial / family-event hunt for people (default ON)
	// and for firm-connected people. Also prefer PDFs (obit programs, genealogy scans).
	// When a Wikipedia spine already exists, keep only a short high-yield obit subset.
	if (isPerson && prioritizeObituaries) {
		const naturalAlts = altNameVariants.filter((v) => !v.includes(',')).slice(0, 2);
		const nameTerms = [quoted, ...naturalAlts.map((v) => `"${v.replace(/"/g, '')}"`)];
		const nameGroup = nameTerms.length > 1 ? `(${nameTerms.join(' OR ')})` : nameTerms[0]!;
		const geoSoft = [cityHint, countyHint, stateFull || stateAbbrev].filter(Boolean).slice(0, 2).join(' ');
		// Core high-yield obit/memorial queries (always).
		queries.push(
			{
				q: `${nameGroup} (obituary OR "survived by" OR "preceded in death" OR funeral OR "passed away" OR "in loving memory") ${geoSoft}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			},
			{
				q: `${nameGroup} (Legacy.com OR Echovita OR Dignity OR "Find a Grave" OR "funeral home" OR "tributes.com" OR "legacy.com") ${geoSoft}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			},
		);
		// LinkedIn: only for living persons ≤60. Older / deceased → no current-identity search.
		if (!skipCurrentIdentity) {
			const shortLi = personNameWithoutMiddle(name);
			const nameTermsLi = Array.from(
				new Set(
					[name, shortLi]
						.map((n) => String(n || '').replace(/\s+/g, ' ').trim())
						.filter((n) => n.split(/\s+/).length >= 2),
				),
			);
			const nameGroupLi =
				nameTermsLi.length > 1
					? `(${nameTermsLi.map((n) => `"${n.replace(/"/g, '')}"`).join(' OR ')})`
					: `"${(nameTermsLi[0] || name).replace(/"/g, '')}"`;
			const metroGeo = personAddressCityAndNearestLarge(cityHint, stateAbbrev, stateFull);
			queries.push({
				q: `site:linkedin.com/in ${nameGroupLi}${metroGeo ? ` ${metroGeo}` : ''}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
			if (shortLi && shortLi.toLowerCase() !== name.toLowerCase()) {
				queries.push({
					q: `site:linkedin.com/in "${shortLi.replace(/"/g, '')}"${metroGeo ? ` ${metroGeo}` : ''}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				});
			}
			if (metroGeo) {
				queries.push({
					q: `site:linkedin.com/in ${nameGroupLi}`.replace(/\s+/g, ' ').trim(),
					preferKind: 'website',
				});
			}
		}
		// Deep genealogy / wedding OR-stack only when no Wikipedia spine —
		// otherwise these burn crawl budget without improving the biographical Timeline.
		if (!hasStrongWikiSpine) {
			queries.push(
				{
					q: `${nameGroup} ("funeral notice" OR "funeral services" OR "funeral home" OR visitation OR "memorial service" OR "celebration of life" OR "arrangements by") ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					// Funeral invites / programs often name the wider family — pull those co-names as identity clues.
					q: `${nameGroup} ("funeral invitation" OR "funeral invite" OR "funeral program" OR "order of service" OR "in lieu of flowers" OR guestbook OR "guest book" OR pallbearer OR "survived by" OR "preceded in death") ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (wife OR husband OR son OR daughter OR brother OR sister OR mother OR father OR spouse OR nephew OR niece OR grandchild OR "son-in-law" OR "daughter-in-law") (obituary OR funeral OR "funeral invitation" OR "survived by") ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},

				{
					q: `${nameGroup} (wedding OR marriage OR anniversary OR reunion OR "family reunion" OR engagement OR "birth announcement" OR "golden anniversary") ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (obituary OR funeral OR genealogy OR "survived by" OR probate) filetype:pdf ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'pdf',
				},
				// Tier 1 — primary legal / household kinship (census, vital, deeds, NARA)
				{
					q: `${nameGroup} ("1950 census" OR "1940 census" OR "1930 census" OR "federal census" OR "household" OR "head of household") ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (marriage OR "marriage license" OR "marriage certificate" OR "vital records" OR probate OR will OR heirship OR "warranty deed" OR "husband and wife" OR JTROS) ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (site:archives.gov OR "national archives" OR naturalization OR "passenger list" OR "draft registration" OR SSDI) ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				// Tier 2 — genealogy indexes / memorials (verify before hard kinship)
				{
					q: `${nameGroup} (site:familysearch.org OR FamilySearch OR "Find a Grave" OR site:findagrave.com OR BillionGraves OR site:billiongraves.com) ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (USGenWeb OR site:usgenweb.org OR "city directory" OR CyndisList OR site:cyndislist.com) ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${nameGroup} (Ancestry OR site:ancestry.com OR MyHeritage OR site:myheritage.com OR Findmypast OR site:findmypast.com) ${geoSoft}`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
			);
		}
		// Progressive fallback (Tier B/D): First+Last without middle; street-only; county probate.
		const tokens = name.split(/\s+/).filter(Boolean);
		const shortName =
			nameNoMiddle !== name && nameNoMiddle.split(/\s+/).length >= 2
				? `"${nameNoMiddle.replace(/"/g, '')}"`
				: tokens.length >= 3
					? `"${tokens[0]} ${tokens[tokens.length - 1]}"`
					: null;
		if (shortName && shortName !== quoted) {
			queries.push({
				q: `${shortName} ${[cityHint, stateFull || stateAbbrev].filter(Boolean).join(' ')} (obituary OR funeral OR "survived by")`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
			queries.push({
				q: `${shortName} ${stateFull || stateAbbrev || ''} (obituary OR "preceded in death" OR site:findagrave.com OR site:legacy.com)`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
		}
		const streetRaw = String(primaryLoc?.raw || '').replace(/\s+/g, ' ').trim();
		if (streetRaw.length >= 8 && (cityHint || countyHint)) {
			queries.push({
				q: `"${streetRaw.replace(/"/g, '')}" ${[cityHint, stateFull || stateAbbrev].filter(Boolean).join(' ')}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
		}
		if (countyHint && (stateFull || stateAbbrev)) {
			const lastTok = tokens[tokens.length - 1] || '';
			if (lastTok.length >= 3) {
				queries.push({
					q: `"${lastTok.replace(/"/g, '')}" "${countyHint}" ${stateFull || stateAbbrev} (probate OR estate OR "warranty deed" OR "quitclaim")`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				});
			}
		}
	}
	if (isOrgWithPeople && prioritizeObituaries) {
		const connectedPeople = collectConnectedPersonNamesForObitSearch(detail, 5);
		const geoSoft = [cityHint, countyHint, stateFull || stateAbbrev].filter(Boolean).slice(0, 2).join(' ');
		for (const personName of connectedPeople.slice(0, 4)) {
			const pq = `"${personName.replace(/"/g, '')}"`;
			queries.push({
				q: `${pq} (obituary OR "survived by" OR "preceded in death" OR funeral OR "passed away" OR memorial) ${quoted} ${geoSoft}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
		}
		if (connectedPeople.length) {
			const peopleOr = connectedPeople
				.slice(0, 3)
				.map((n) => `"${n.replace(/"/g, '')}"`)
				.join(' OR ');
			queries.push({
				q: `${quoted} (${peopleOr}) (obituary OR funeral OR "survived by" OR memorial OR "funeral home") ${geoSoft}`
					.replace(/\s+/g, ' ')
					.trim(),
				preferKind: 'website',
			});
		}
	}
	if (isPersonWithDeeds) {
		const naturalAlts = altNameVariants.filter((v) => !v.includes(',')).slice(0, 2);
		const nameTerms = [quoted, ...naturalAlts.map((v) => `"${v.replace(/"/g, '')}"`)];
		const nameGroup = nameTerms.length > 1 ? `(${nameTerms.join(' OR ')})` : nameTerms[0]!;
		const geoRequired = [countyHint ? `"${countyHint}"` : '', stateFull ? `"${stateFull}"` : '']
			.filter(Boolean)
			.join(' ');
		// Query 1: exact name / other names + county + state (both required!)
		queries.push({
			q: `${nameGroup} ${geoRequired || '"Oklahoma"'}`.replace(/\s+/g, ' ').trim(),
			preferKind: 'website',
		});
		// Query 2: name / other names + state REQUIRED + parenthesized OR cues (county, townsite, public record terms)
		const cueParts = [
			countyHint ? `"${countyHint}"` : '',
			subdivTownHint ? `"${subdivTownHint}"` : '',
			linkedSiteName && linkedSiteName.length >= 4 ? `"${linkedSiteName.replace(/"/g, '')}"` : '',
			linkedSiteRiver && linkedSiteRiver.length >= 4 ? `"${linkedSiteRiver.replace(/"/g, '')}"` : '',
			'deed',
			'property',
			'ranch',
			'dam',
			'lake',
			'pond',
			'residence',
			...(prioritizeObituaries ? [] : ['obituary']),
		].filter(Boolean);
		queries.push({
			q: `${nameGroup} "${stateFull || 'Oklahoma'}" (${cueParts.join(' OR ')})`.replace(/\s+/g, ' ').trim(),
			preferKind: 'website',
		});
		// Query 3: recorder alias OR parcel/townsite geography lookup anchored strictly to County + State
		const recorderAlias = altNameVariants.find((v) => v.includes(','));
		if (recorderAlias && geoRequired) {
			queries.push({
				q: `"${recorderAlias.replace(/"/g, '')}" ${geoRequired}`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
			});
		} else if ((subdivTownHint || localDeeds[0]?.legalReadable) && geoRequired) {
			const parcelHint = (subdivTownHint || localDeeds[0]!.legalReadable).slice(0, 60);
			queries.push({
				q: `${geoRequired} "${parcelHint.replace(/"/g, '')}"`.replace(/\s+/g, ' ').trim(),
				preferKind: 'website',
			});
		}
		// Deed / probate PDF deep crawl when we already have county context.
		queries.push({
			q: `${nameGroup} ${geoRequired || stateFull || ''} (deed OR probate OR "warranty deed" OR "quitclaim" OR "land record" OR "abstract of judgment") filetype:pdf`
				.replace(/\s+/g, ' ')
				.trim(),
			preferKind: 'pdf',
		});
	} else {
		// FINRA CRD people: do NOT web-search CRD/BrokerCheck/AdviserInfo — local visualizer
		// cache + OCR already cover regulatory detail; select-time finra-validate/finra-sync
		// refreshes APIs. Use the same biography / civic / agency queries as other people.
		if (isPerson) {
			// Thin person without local deeds yet: still hunt property/public-record + PDF bios.
			const geoSoft = [cityHint, countyHint, stateFull || stateAbbrev].filter(Boolean).slice(0, 2).join(' ');
			queries.push(
				{ q: `${quoted} ${geoSoft || locHint} history biography OR "life story" OR profile`.replace(/\s+/g, ' ').trim(), preferKind: 'website' },
				{
					q: `${quoted} ${geoSoft || locHint} (deed OR property OR "land record" OR "county clerk" OR probate OR "public records")`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${quoted} ${geoSoft || locHint} (insurance OR agency OR "State Farm" OR ChFC OR license OR chamber OR mayor OR council OR "financial advisor" OR underwriting)`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'website',
				},
				{
					q: `${quoted} ${geoSoft || locHint} filetype:pdf OR biography OR obituary OR genealogy OR "annual report"`
						.replace(/\s+/g, ' ')
						.trim(),
					preferKind: 'pdf',
				},
				{
					q: `${quoted} ${locHint} ("geojson" OR "arcgis" OR "mapserver" OR "featureserver" OR "dataset" OR "data.gov" OR "registry")`.replace(/\s+/g, ' ').trim(),
					preferKind: 'data_layer',
				},
			);
		} else if (isRegionProfile) {
			const placeCore = (cityHint || countyHint || name.split(',')[0] || name).replace(/"/g, '').trim();
			const geoBit = regionGeoRequired || locHint || (stateFull ? `"${stateFull}"` : '');
			queries.push(
				{ q: `"${placeCore}" ${geoBit} history timeline official`.replace(/\s+/g, ' ').trim(), preferKind: 'website' },
				{ q: `"${placeCore}" ${geoBit} (city OR town OR county OR government OR municipality OR .gov)`.replace(/\s+/g, ' ').trim(), preferKind: 'website' },
				{ q: `"${placeCore}" ${geoBit} filetype:pdf OR charter OR ordinance OR "comprehensive plan"`.replace(/\s+/g, ' ').trim(), preferKind: 'pdf' },
				{
					q: `"${placeCore}" ${geoBit} ("geojson" OR "arcgis" OR "mapserver" OR "featureserver" OR "dataset" OR "data.gov" OR "property appraiser" OR CAD)`.replace(/\s+/g, ' ').trim(),
					preferKind: 'data_layer',
				},
			);
			if (stateAbbrev && stateAbbrev !== 'MI' && /\bbelle\s+isle\b/i.test(placeCore)) {
				queries.push({
					q: `"${placeCore}" ${geoBit} -Michigan -Detroit`.replace(/\s+/g, ' ').trim(),
					preferKind: 'website',
				});
			}
		} else {
			queries.push(
				{ q: `${quoted} ${locHint} history timeline official`.replace(/\s+/g, ' ').trim(), preferKind: 'website' },
				{ q: `${quoted} ${locHint} filetype:pdf OR "annual report" OR "filing" OR "press release"`.replace(/\s+/g, ' ').trim(), preferKind: 'pdf' },
				{
					q: `${quoted} ${locHint} ("geojson" OR "arcgis" OR "mapserver" OR "featureserver" OR "dataset" OR "data.gov" OR "registry")`.replace(/\s+/g, ' ').trim(),
					preferKind: 'data_layer',
				},
			);
			// Registry-oriented hunt for non-bank firms / orgs / institutions (Wikidata, EIN, CIK, SOS, Companies House, …)
			const registryTypes = new Set([
				'firm',
				'nonprofit',
				'education',
				'medical_hospital',
				'government',
				'structure',
				'historic_event',
			]);
			if (registryTypes.has(detail.profile.profileType)) {
				queries.push({
					q: `${quoted} ${locHint} (Wikidata OR "QID" OR EIN OR "IRS EIN" OR "SEC CIK" OR CIK OR "Companies House" OR "company number" OR "法人番号" OR LEI OR "secretary of state" OR "SOS filing" OR ROR OR ORCID OR NRHP OR "National Register" OR "NPS unit" OR "park code")`.replace(
						/\s+/g,
						' ',
					).trim(),
					preferKind: 'website',
				});
				queries.push({
					q: `${quoted} (site:wikidata.org OR site:en.wikipedia.org OR site:projects.propublica.org OR site:sec.gov OR site:opencorporates.com OR site:nps.gov OR site:npgallery.nps.gov)`.replace(
						/\s+/g,
						' ',
					).trim(),
					preferKind: 'website',
				});
				if (detail.profile.profileType === 'structure' || detail.profile.profileType === 'historic_event') {
					queries.push({
						q: `${quoted} ${locHint} (NRHP OR "National Register of Historic Places" OR "reference number" OR site:nps.gov)`.replace(
							/\s+/g,
							' ',
						).trim(),
						preferKind: 'website',
					});
				}
			}
		}
	}

	// Once any strict registry ID exists (CRD / CIK / EIN / FDIC / RSSD / LEI / Wikidata / …),
	// deepen with name+ID combo queries and PREPEND them ahead of generic history searches so
	// crawl/scrape evidence stays locked to the same entity.
	let strongAnchors: StrongAnchor[] = collectStrongAnchors(detail);
	const strictIdAnchors = strongAnchors.filter((a) =>
		(STRICT_ID_ANCHOR_KINDS as readonly string[]).includes(a.kind),
	);
	const deepenLimit = strictIdAnchors.length ? 14 : 6;
	const deepen = buildStrongAnchorDeepenQueries(name, strongAnchors, {
		locHint,
		limit: deepenLimit,
	});
	if (strictIdAnchors.length) {
		const idFirst = deepen.map((d) => ({ q: d.q, preferKind: d.preferKind }));
		const generic = queries.filter((q) => !idFirst.some((d) => d.q === q.q));
		queries.length = 0;
		queries.push(...idFirst);
		for (const g of generic) queries.push(g);
	} else {
		for (const d of deepen) {
			if (queries.some((q) => q.q === d.q)) continue;
			queries.push({ q: d.q, preferKind: d.preferKind });
		}
	}

	// Relevance guard for US county-deed person profiles: reject unrelated foreign / wrong-state hits
	const countyStem = countyHint.replace(/\s+county$/i, '').trim().toLowerCase();
	const isRelevantPersonDeedContent = (url: string, title: string, body: string): boolean => {
		if (!isPersonWithDeeds) return true;
		const hay = `${title} ${body}`.toLowerCase();
		const hasState =
			(stateFull && hay.includes(stateFull.toLowerCase())) ||
			(stateAbbrev && new RegExp(`(?:,\\s*|\\b)${stateAbbrev.toLowerCase()}\\s+\\d{5}\\b|\\b${stateAbbrev.toLowerCase()}\\b`, 'i').test(`${title} ${body}`));
		const hasCounty = Boolean(countyStem && countyStem.length >= 3 && hay.includes(countyStem));
		const hasTown = Boolean(subdivTownHint && subdivTownHint.length >= 4 && hay.includes(subdivTownHint.toLowerCase()));
		const hasChoctaw = /\bchoctaw\b/i.test(hay);
		const isForeignTld = /\.(?:co\.uk|org\.uk|gov\.uk|ac\.uk|uk|au|nz|ie|ca|de|fr|nl|es|it)(?:\/|$)/i.test(url);
		if (isForeignTld && !hasState && !hasCounty) return false;
		return Boolean(hasState || hasCounty || (hasTown && hasChoctaw));
	};

	const eraActivityYears: number[] = [];
	for (const d of localDeeds || []) {
		const y = Number(String(d.date || '').slice(0, 4));
		if (y >= 1600 && y <= 2100) eraActivityYears.push(y);
	}
	for (const emp of detail.employmentHistory || []) {
		for (const raw of [emp.startDate, emp.endDate]) {
			const y = Number(String(raw || '').slice(0, 4));
			if (y >= 1600 && y <= 2100) eraActivityYears.push(y);
		}
		if (emp.isCurrent) eraActivityYears.push(new Date().getUTCFullYear());
	}
	const eraWindow = buildProfileEraWindow({
		profileType: detail.profile.profileType,
		startDate: detail.profile.startDate,
		endDate: detail.profile.endDate,
		summary: detail.profile.summary,
		metadata: (detail.profile.metadata || {}) as Record<string, unknown>,
		activityYears: eraActivityYears,
	});

	const hitMatchesIdentity = (url: string, title: string, snippet: string): boolean => {
		const blob = `${title}\n${url}\n${snippet}`;
		if (isNoiseCrawlUrl(url, name)) return false;
		const eraGate = evidenceIncompatibleWithProfileEra(eraWindow, blob, {
			profileType: detail.profile.profileType,
		});
		if (eraGate.incompatible) return false;
		// Thin stubs (no CRD/CIK/street): still require First+Last — never accept every SearXNG hit.
		if (!strongAnchors.length) {
			if (isPerson) return textMentionsPerson(blob, name);
			// Thin firm/event/structure stubs: require name tokens — never accept every SearX hit
			// (support.google / NSFW spam previously passed as "kept website").
			const nameBits = String(name || '')
				.split(/\s+/)
				.map((t) => t.replace(/[^\w&.'-]/g, ''))
				.filter((t) => t.length >= 3 && !/^(?:the|and|for|inc|llc|ltd|corp|plan|strategic)$/i.test(t));
			if (!nameBits.length) return false;
			// Parenthetical place/disambiguator tokens (e.g. "Puerto Rico") are mandatory —
			// blocks Portage County "Operation Bootstrap" charity from matching the PR industrial program.
			const paren = String(name || '').match(/\(([^)]+)\)/);
			const placeBits = paren
				? paren[1]!
						.split(/[\s,\/]+/)
						.map((t) => t.replace(/[^\w&.'-]/g, ''))
						.filter((t) => t.length >= 3 && !/^(?:the|and|for|inc|llc|ltd|corp)$/i.test(t))
				: [];
			const need = Math.min(2, nameBits.length);
			const hits = nameBits.filter((t) =>
				new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(blob),
			);
			if (hits.length < need) return false;
			if (
				placeBits.length &&
				!placeBits.every((t) =>
					new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(blob),
				)
			) {
				return false;
			}
			// Region city/county/state: name tokens alone are not enough (Belle Isle FL ≠ Michigan park).
			if (isRegionProfile) {
				const hay = blob.toLowerCase();
				const hasState =
					(stateFull && hay.includes(stateFull.toLowerCase())) ||
					(stateAbbrev && new RegExp('\\b' + stateAbbrev.toLowerCase() + '\\b', 'i').test(blob));
				const hasCity = Boolean(cityHint && cityHint.length >= 3 && hay.includes(cityHint.toLowerCase()));
				const hasCounty = Boolean(countyHint && countyHint.length >= 3 && hay.includes(countyHint.toLowerCase().replace(/\s+county$/i, '')));
				if (!(hasState || hasCounty)) return false;
				if (cityHint && !hasCity && !hasCounty) {
					// Allow state match when city string is abbreviated in URL path, but reject clear wrong-state parks.
					if (/michigan\.org|detroit/i.test(url) && stateAbbrev && stateAbbrev !== 'MI') return false;
				}
				if (/michigan\.org|\/belle-isle-park/i.test(url) && stateAbbrev && stateAbbrev !== 'MI') return false;
			}
			return true;
		}
		const finraCrdAnchor = strongAnchors.find((a) => a.kind === 'finra_crd')?.value;
		// BrokerCheck / IAPD individual pages must match THIS registrant's CRD — never accept another CRD's page.
		if (/brokercheck\.finra\.org/i.test(url) || /adviserinfo\.sec\.gov/i.test(url)) {
			if (!finraCrdAnchor) return contentMatchesStrongAnchors(blob, strongAnchors, { requirePrimary: true });
			return (
				url.includes(finraCrdAnchor) ||
				new RegExp(`\\b${finraCrdAnchor}\\b`).test(blob) ||
				contentMatchesStrongAnchors(blob, strongAnchors.filter((a) => a.kind === 'finra_crd'), {
					requirePrimary: true,
				})
			);
		}
		if (/sec\.gov\/.*[?&]CIK=/i.test(url) || /edgar.*cik/i.test(url)) {
			const cik = strongAnchors.find((a) => a.kind === 'sec_cik')?.value;
			if (cik) return url.includes(cik) || blob.includes(cik);
			return contentMatchesStrongAnchors(blob, strongAnchors, { requirePrimary: true });
		}
		if (/banks\.data\.fdic\.gov|api\.fdic\.gov/i.test(url)) {
			const cert = strongAnchors.find((a) => a.kind === 'fdic_cert')?.value;
			if (cert) return url.includes(cert) || blob.includes(cert);
			return contentMatchesStrongAnchors(blob, strongAnchors, {
				requirePrimary: true,
				kinds: ['fdic_cert', 'us_rssd', 'lei'],
			});
		}
		// LinkedIn people profiles: name match alone — only when current-identity search is allowed.
		if (isPerson && /linkedin\.com\/in\//i.test(url)) {
			if (skipCurrentIdentity) return false;
			if (!textMentionsPerson(blob, name)) return false;
			return true;
		}
		if (isPerson && skipCurrentIdentity && CURRENT_IDENTITY_URL_RE.test(url)) {
			return false;
		}
		// Person obit / funeral / LinkedIn / directory: name (+ soft geo) is enough —
		// do not require parcel/street tokens that memorial pages never print.
		if (
			isPerson &&
			prioritizeObituaries &&
			/(?:legacy\.com|echovita\.com|dignitymemorial\.com|findagrave\.com|billiongraves\.com|tributes\.com|funeral|obituar|memorial|linkedin\.com\/in|familysearch\.org|ancestry\.com|myheritage\.com|findmypast\.com|archives\.gov|usgenweb\.org|cyndislist\.com|genealogy)/i.test(
				url,
			)
		) {
			if (!textMentionsPerson(blob, name)) return false;
			const geoBits = [cityHint, stateAbbrev, stateFull].filter(Boolean) as string[];
			if (geoBits.length && !geoBits.some((g) => new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(blob))) {
				// Name match alone OK for LinkedIn; memorial hosts prefer geo when present.
				if (!/linkedin\.com\/in/i.test(url)) {
					return false;
				}
			}
			return true;
		}
		// Wikidata QIDs almost never appear in news/bio/.gov title+snippet. Wiki is already
		// ingested via apiLookup — when the only primary anchors are wikidata, fall back to
		// name match so Step-4 can keep britannica/nps/archives/etc. Hard registry IDs
		// (CRD/CIK/EIN/ticker/street/…) still require an ID corroboration.
		const nonWikiPrimary = primaryStrongAnchors(strongAnchors).filter((a) => a.kind !== 'wikidata');
		if (!nonWikiPrimary.length) {
			if (isPerson) return textMentionsPerson(blob, name);
			const nameBits = String(name || '')
				.split(/\s+/)
				.map((t) => t.replace(/[^\w&.'-]/g, ''))
				.filter((t) => t.length >= 3);
			if (!nameBits.length) return true;
			return nameBits.every((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(blob));
		}
		return contentMatchesStrongAnchors(blob, nonWikiPrimary, { requirePrimary: true });
	};

	// Optional `/v1/systemone` decision model triage (no-op when no local decision model is installed).
	const decisionModel = await findInstalledDecisionModel();

	const candidateUrls: Array<{ hit: WebSearchHit; kind: 'website' | 'pdf' | 'data_layer' }> = [];
	const searchSnippets: string[] = [];
	const seenUrl = new Set<string>();
	let queriesRun = 0;

	const ingestSearchHits = async (
		queryItems: Array<{ q: string; preferKind: 'website' | 'pdf' | 'data_layer' }>,
	) => {
		for (const item of queryItems) {
			queriesRun += 1;
			const qShort = item.q.length > 68 ? `${item.q.slice(0, 66)}…` : item.q;
			const isLinkedInQ = /site:linkedin\.com\/in|\blinkedin\b/i.test(item.q);
			report(
				'searx',
				`${isLinkedInQ ? 'LinkedIn · ' : ''}SearX ${queriesRun}/${queryItems.length}: ${qShort}`,
				queriesRun,
				queryItems.length,
			);
			const res = await searchWeb({
				query: item.q,
				limit: 5,
				...(isPerson
					? {
							preferHosts: [
								...(skipCurrentIdentity ? [] : ['linkedin.com']),
								...(prioritizeObituaries
									? [
											'familysearch.org',
											'findagrave.com',
											'billiongraves.com',
											'archives.gov',
											'usgenweb.org',
											'legacy.com',
											'echovita.com',
											'dignitymemorial.com',
											'ancestry.com',
											'cyndislist.com',
									  ]
									: []),
							],
						}
					: {}),
			});
			if (!res.ok || !res.hits.length) continue;
			for (const hit of res.hits) {
				const cleanUrl = hit.url.split('#')[0] || hit.url;
				if (!cleanUrl || seenUrl.has(cleanUrl)) continue;
				// Skip Wikipedia (already checked directly) and noisy social walls.
				// LinkedIn /in profiles are kept for person hydrate (employment + connection leads).
				const isLinkedInPerson =
					isPerson && !skipCurrentIdentity && /linkedin\.com\/in\//i.test(cleanUrl);
				if (
					/(?:wikipedia\.org|wikidata\.org|facebook\.com|instagram\.com|tiktok\.com|twitter\.com|x\.com)/i.test(
						cleanUrl,
					) ||
					(/linkedin\.com\/in\//i.test(cleanUrl) && !isLinkedInPerson) ||
					(skipCurrentIdentity && CURRENT_IDENTITY_URL_RE.test(cleanUrl))
				) {
					continue;
				}
				// Reject generic /obituaries indexes, first-name-only brand domains, Google help, NSFW hosts.
				if (isNoiseCrawlUrl(cleanUrl, name)) {
					continue;
				}
				// Drop name-only hits when strong IDs (CRD/CIK/ticker/address/…) are known;
				// for thin persons require First+Last in title/url/snippet.
				if (!hitMatchesIdentity(cleanUrl, hit.title || '', hit.snippet || '')) {
					continue;
				}
				// FINRA person: skip employer review / AUM marketing pages that never name the registrant.
				if (profileFinraCrd(detail) && detail.profile.profileType === 'person') {
					const hitHay = `${hit.title || ''}\n${hit.snippet || ''}\n${cleanUrl}`;
					const firmReview =
						/advisorsearch\.org\/rias\//i.test(cleanUrl) ||
						/\/companies\/[\w-]+\/\d+/i.test(cleanUrl) ||
						FIRM_BOILERPLATE_MILESTONE_RE.test(hitHay);
					if (firmReview && !textMentionsPerson(hitHay, name) && !hitHay.includes(String(profileFinraCrd(detail)))) {
						continue;
					}
				}
				// Drop obviously irrelevant foreign / off-state results before crawling or keeping snippets
				if (isPersonWithDeeds && !isRelevantPersonDeedContent(cleanUrl, hit.title || '', hit.snippet || '')) {
					continue;
				}
				if (decisionModel && isPersonWithDeeds) {
					const triage = await ollamaDecide({
						model: decisionModel,
						state: `Target profile: ${name} (${detail.profile.profileType})${locHint ? ` in ${locHint}` : ''}.\nWeb hit title: ${hit.title || ''}\nURL: ${cleanUrl}\nSnippet: ${(hit.snippet || '').slice(0, 400)}`,
						questions: [
							{
								id: 'relevant',
								type: 'boolean',
								question: `Is this web result about the target profile "${name}"${locHint ? ` (${locHint})` : ''} rather than an unrelated namesake or generic spam page?`,
							},
						],
					});
					const prob = triage?.answers[0]?.yesProbability;
					if (typeof prob === 'number' && prob < 0.35) continue;
				}
				seenUrl.add(cleanUrl);
				if (hit.snippet && hit.snippet.length >= 35 && searchSnippets.length < 10) {
					searchSnippets.push(`- [${hit.title}](${cleanUrl}): ${hit.snippet.replace(/\s+/g, ' ').trim().slice(0, 320)}`);
				}
				const detectedKind: 'website' | 'pdf' | 'data_layer' = PDF_URL_RE.test(cleanUrl)
					? 'pdf'
					: DATA_LAYER_URL_RE.test(cleanUrl)
						? 'data_layer'
						: item.preferKind === 'data_layer' &&
							  /\b(?:gis|geojson|arcgis|dataset|shapefile|map layer|data portal|api)\b/i.test(`${hit.title} ${hit.snippet}`)
							? 'data_layer'
							: 'website';
				candidateUrls.push({ hit, kind: detectedKind });
			}
		}
	};

	await ingestSearchHits(queries);

	// Pick a balanced mix: PDFs first for person/obituary deep crawl, then data layer + websites.
	const personDeepPdfBudget =
		isPerson && prioritizeObituaries ? Math.min(2, MAX_CRAWL_URLS) : 1;
	const crawlUrlBudget =
		isPerson && prioritizeObituaries ? Math.min(6, Math.max(MAX_CRAWL_URLS, 5)) : MAX_CRAWL_URLS;
	const picked: Array<{ hit: WebSearchHit; kind: 'website' | 'pdf' | 'data_layer' }> = [];
	const takeFirst = (kind: 'website' | 'pdf' | 'data_layer', count: number) => {
		let taken = 0;
		for (const c of candidateUrls) {
			if (c.kind !== kind || picked.includes(c)) continue;
			picked.push(c);
			taken += 1;
			if (taken >= count || picked.length >= crawlUrlBudget) break;
		}
	};
	takeFirst('pdf', personDeepPdfBudget);
	takeFirst('data_layer', 1);
	takeFirst('website', crawlUrlBudget);
	for (const c of candidateUrls) {
		if (picked.length >= crawlUrlBudget) break;
		if (!picked.includes(c)) picked.push(c);
	}

	const pickHosts = [
		...new Set(picked.map((p) => hostOf(p.hit.url)).filter(Boolean)),
	].slice(0, 14);
	report(
		'pick',
		picked.length
			? `Fetch ${picked.length} · ${pickHosts.join(', ')}`
			: 'No crawl URLs after filter',
		0,
		picked.length,
	);

	const resources: CrawledResource[] = [];
	let totalPdfs = 0;
	let totalDataLayers = 0;
	let fetchDone = 0;

	/** Blewish-style parallel page scrape (was serial await in a for-loop). */
	const crawlOne = async (
		item: { hit: WebSearchHit; kind: 'website' | 'pdf' | 'data_layer' },
		maxPdfs = 2,
	): Promise<CrawledResource | null> => {
		report(
			'fetch',
			`${item.kind} → ${shortUrl(item.hit.url)}`,
			fetchDone,
			picked.length,
		);
		try {
			const fetched = await runResearchTool('fetch_url', {
				url: item.hit.url,
				maxChars: CRAWL_FETCH_MAX_CHARS,
				maxPdfs,
			});
			const payload = (fetched.result || {}) as Record<string, unknown>;
			const contentType = String(payload.contentType || '');
			const isPdf = item.kind === 'pdf' || /application\/pdf/i.test(contentType);
			const isDataLayer =
				item.kind === 'data_layer' ||
				/application\/(?:geo\+)?json|text\/csv/i.test(contentType) ||
				DATA_LAYER_URL_RE.test(item.hit.url);

			const pdfDownloads = Array.isArray(payload.pdfDownloads)
				? (payload.pdfDownloads as Array<Record<string, unknown>>)
				: [];
			const pdfExcerpts = pdfDownloads
				.map((d) => {
					const raw = d.textPreview ?? d.excerpt ?? d.text;
					return typeof raw === 'string' ? raw.trim() : '';
				})
				.filter((t) => t.length >= 40)
				.slice(0, 2);

			const pdfCount = (isPdf ? 1 : 0) + pdfDownloads.length;
			// Never String(object) — JSON fetch bodies become "[object Object]" and block snippet fallback.
			const coerceFetchText = (v: unknown): string => {
				if (typeof v === 'string') return v;
				if (v && typeof v === 'object') {
					try {
						return JSON.stringify(v);
					} catch {
						return '';
					}
				}
				return '';
			};
			const rawBody =
				coerceFetchText(payload.text) ||
				coerceFetchText(payload.body) ||
				coerceFetchText(payload.preview);
			const searchSnippet = String(item.hit.snippet || '').trim();
			const bodyText = rawBody.replace(/\s+/g, ' ').trim();
			const looksBlockedOrEmpty =
				bodyText.length < 60 ||
				/^just a moment/i.test(bodyText) ||
				/^\[object object\]$/i.test(bodyText) ||
				/enable javascript|attention required|cf-browser-verification|captcha/i.test(bodyText);
			const effectiveBody = looksBlockedOrEmpty && searchSnippet.length >= 50 ? searchSnippet : bodyText || searchSnippet;
			const combinedExcerpt = [
				effectiveBody.slice(0, CRAWL_BODY_CHARS),
				...pdfExcerpts.map((p) => `[PDF] ${p.slice(0, CRAWL_PDF_CHARS)}`),
			]
				.filter(Boolean)
				.join('\n')
				.slice(0, CRAWL_EXCERPT_CHARS);
			const pageTitle = String(
				(typeof payload.title === 'string' && payload.title.trim() ? payload.title : '') ||
					item.hit.title ||
					item.hit.url,
			);
			// Identity blob always includes search title/url/snippet so paywalled/JSON pages that
			// matched at pick-time are not dropped solely because the fetch body is empty chrome.
			const identityBlob = `${pageTitle}\n${item.hit.url}\n${searchSnippet}\n${combinedExcerpt}`;

			const identityOk =
				!strongAnchors.length ||
				hitMatchesIdentity(item.hit.url, pageTitle, identityBlob) ||
				contentMatchesStrongAnchors(identityBlob, strongAnchors, { requirePrimary: true });
			if (
				combinedExcerpt.length >= 60 &&
				identityOk &&
				isRelevantPersonDeedContent(item.hit.url, pageTitle, identityBlob)
			) {
				/* LIVE_CRAWL_CAPTURE_HOOK */
				try {
					appendLiveCrawlEvent({
						kind: 'kept',
						text: `kept ${isPdf ? 'pdf' : isDataLayer ? 'data_layer' : 'website'} · ${shortUrl(item.hit.url)}`,
						url: item.hit.url,
						title: pageTitle,
						resourceKind: isPdf ? 'pdf' : isDataLayer ? 'data_layer' : 'website',
						capture: combinedExcerpt,
						profileSlug: detail.profile.slug,
						done: fetchDone,
						total: picked.length,
					});
				} catch { /* ignore */ }
				return {
					url: item.hit.url,
					title: pageTitle,
					kind: isPdf ? 'pdf' : isDataLayer ? 'data_layer' : 'website',
					excerpt: combinedExcerpt,
					pdfsExtracted: pdfCount,
				};
			}
		} catch {
			if (
				item.hit.snippet.length >= 50 &&
				hitMatchesIdentity(item.hit.url, item.hit.title || '', item.hit.snippet) &&
				isRelevantPersonDeedContent(item.hit.url, item.hit.title || '', item.hit.snippet)
			) {
				try {
					appendLiveCrawlEvent({
						kind: 'kept',
						text: `kept snippet · ${shortUrl(item.hit.url)}`,
						url: item.hit.url,
						title: item.hit.title,
						resourceKind: item.kind,
						capture: item.hit.snippet,
						reason: 'fetch failed — using search snippet',
						profileSlug: detail.profile.slug,
					});
				} catch { /* ignore */ }
				return {
					url: item.hit.url,
					title: item.hit.title,
					kind: item.kind,
					excerpt: item.hit.snippet,
					pdfsExtracted: 0,
				};
			}
			try {
				appendLiveCrawlEvent({
					kind: 'drop',
					text: `drop · ${shortUrl(item.hit.url)}`,
					url: item.hit.url,
					title: item.hit.title,
					resourceKind: item.kind,
					capture: item.hit.snippet,
					reason: 'fetch error + snippet failed identity/relevance',
					profileSlug: detail.profile.slug,
				});
			} catch { /* ignore */ }
		}
		/* LIVE_CRAWL_DROP_HOOK */
		try {
			appendLiveCrawlEvent({
				kind: 'drop',
				text: `drop · ${shortUrl(item.hit.url)}`,
				url: item.hit.url,
				title: item.hit.title,
				resourceKind: item.kind,
				capture: item.hit.snippet,
				reason: 'empty, identity mismatch, or relevance filter',
				profileSlug: detail.profile.slug,
			});
		} catch { /* ignore */ }
		return null;
	};

	const crawlSettled = await Promise.allSettled(picked.map((item) => crawlOne(item, 2)));
	for (const s of crawlSettled) {
		fetchDone += 1;
		if (s.status !== 'fulfilled' || !s.value) continue;
		const r = s.value;
		totalPdfs += r.pdfsExtracted || 0;
		if (r.kind === 'data_layer') totalDataLayers += 1;
		resources.push(r);
		report(
			'fetched',
			`ok ${r.kind} · ${shortUrl(r.url)} (${resources.length} kept)`,
			fetchDone,
			picked.length,
		);
	}
	{
		const keptHosts = [...new Set(resources.map((r) => hostOf(r.url)).filter(Boolean))];
		report(
			'crawl_summary',
			`Kept ${resources.length}/${picked.length} · ${keptHosts.slice(0, 12).join(', ') || 'none'}` +
				(totalPdfs ? ` · ${totalPdfs} pdf` : '') +
				(totalDataLayers ? ` · ${totalDataLayers} data` : ''),
			resources.length,
			picked.length,
		);
	}

	// Second pass: if crawl text revealed a new strict ID / address, deepen on it — but only
	// adopt IDs that are not already held by a different local profile (local-first priority).
	const discoveredFromCrawl = discoverStrongAnchorsFromText(
		resources.map((r) => `${r.title}\n${r.excerpt}`).join('\n'),
	);
	const newlyFoundRaw = mergeNewAnchors(strongAnchors, discoveredFromCrawl).filter((a) =>
		[
			'finra_crd',
			'sec_cik',
			'ticker',
			'irs_ein',
			'wikidata',
			'street_address',
			'bd_sec_file',
			'ia_sec_file',
			'fdic_cert',
			'us_rssd',
			'lei',
			'occ_charter',
			'fdic_uninum',
			'nrhp',
			'nps_unit',
		].includes(a.kind),
	);
	const newlyFound = newlyFoundRaw.filter((a) => {
		const scheme = strictAnchorScheme(a.kind);
		if (!scheme) return true;
		const lookupVal = strictAnchorLookupValue(a.kind, a.value);
		const other = findProfileByStrictIdentifier({
			scheme,
			value: lookupVal,
			profileType: detail.profile.profileType,
			excludeProfileId: detail.profile.id,
		});
		// ID already belongs to another card — do not scrape/attach onto this one.
		return !other;
	});
	// Persist bank IDs discovered mid-crawl so Sources & Identifiers stay complete.
	if (newlyFound.some((a) => ['fdic_cert', 'us_rssd', 'lei', 'occ_charter', 'fdic_uninum'].includes(a.kind))) {
		const refreshed = getProfileDetail(detail.profile.id) || detail;
		persistBankRegulatoryIdentifiers(
			refreshed,
			{
				fdicCert: newlyFound.find((a) => a.kind === 'fdic_cert')?.value || null,
				usRssd: newlyFound.find((a) => a.kind === 'us_rssd')?.value || null,
				lei: newlyFound.find((a) => a.kind === 'lei')?.value || null,
				occCharter: newlyFound.find((a) => a.kind === 'occ_charter')?.value || null,
				fdicUninum: newlyFound.find((a) => a.kind === 'fdic_uninum')?.value || null,
				bankfindUrl: newlyFound.find((a) => a.kind === 'fdic_cert')
					? `https://banks.data.fdic.gov/bankfind-suite/bankfind/details/${newlyFound.find((a) => a.kind === 'fdic_cert')!.value}`
					: null,
			},
			PIPELINE_CORPUS,
		);
	}
	// Persist NRHP / NPS unit IDs discovered mid-crawl.
	if (newlyFound.some((a) => a.kind === 'nrhp' || a.kind === 'nps_unit')) {
		const refreshed = getProfileDetail(detail.profile.id) || detail;
		const npsCode = newlyFound.find((a) => a.kind === 'nps_unit')?.value || null;
		persistHistoricSiteIdentifiers(
			refreshed,
			{
				nrhpRefs: newlyFound.filter((a) => a.kind === 'nrhp').map((a) => a.value),
				npsUnitCode: npsCode,
				npsUrl: npsCode ? `https://www.nps.gov/${npsCode.toLowerCase()}/index.htm` : null,
			},
			PIPELINE_CORPUS,
		);
	}
	// Persist CRD / CIK / EIN / Wikidata discovered mid-crawl when no other local holder.
	if (newlyFound.some((a) => ['finra_crd', 'sec_cik', 'irs_ein', 'wikidata'].includes(a.kind))) {
		const pid = detail.profile.id;
		for (const a of newlyFound) {
			if (a.kind === 'finra_crd') {
				if (!detail.identifiers.some((i) => i.scheme === 'finra_crd' && i.value === a.value)) {
					addIdentifier({
						profileId: pid,
						scheme: 'finra_crd',
						value: a.value,
						sourceCorpus: PIPELINE_CORPUS,
					});
				}
			} else if (a.kind === 'sec_cik') {
				if (!detail.identifiers.some((i) => i.scheme === 'sec_cik')) {
					addIdentifier({
						profileId: pid,
						scheme: 'sec_cik',
						value: a.value.padStart(10, '0'),
						sourceCorpus: PIPELINE_CORPUS,
					});
				}
			} else if (a.kind === 'irs_ein') {
				if (
					!detail.identifiers.some(
						(i) => i.scheme === 'irs_ein' && i.value.replace(/\D/g, '') === a.value.replace(/\D/g, ''),
					)
				) {
					addIdentifier({
						profileId: pid,
						scheme: 'irs_ein',
						value: a.value,
						sourceCorpus: PIPELINE_CORPUS,
					});
				}
			} else if (a.kind === 'wikidata') {
				if (
					!detail.identifiers.some(
						(i) => i.scheme === 'wikidata' && String(i.value).toUpperCase() === a.value.toUpperCase(),
					)
				) {
					addIdentifier({
						profileId: pid,
						scheme: 'wikidata',
						value: a.value.toUpperCase(),
						sourceCorpus: PIPELINE_CORPUS,
					});
				}
			}
		}
	}
	if (newlyFound.length && resources.length < MAX_CRAWL_URLS) {
		strongAnchors = [...strongAnchors, ...newlyFound];
		const beforeCandidates = candidateUrls.length;
		const deepenMore = buildStrongAnchorDeepenQueries(name, newlyFound, {
			locHint,
			limit: newlyFound.some((a) => (STRICT_ID_ANCHOR_KINDS as readonly string[]).includes(a.kind))
				? 8
				: 4,
		});
		await ingestSearchHits(deepenMore.map((d) => ({ q: d.q, preferKind: d.preferKind })));
		if (candidateUrls.length > beforeCandidates) {
			const extra = candidateUrls.filter((c) => !picked.includes(c)).slice(0, MAX_CRAWL_URLS - picked.length);
			for (const item of extra) picked.push(item);
			const extraSettled = await Promise.allSettled(extra.map((item) => crawlOne(item, 1)));
			for (const s of extraSettled) {
				if (s.status !== 'fulfilled' || !s.value) continue;
				const r = s.value;
				totalPdfs += r.pdfsExtracted || 0;
				if (r.kind === 'data_layer') totalDataLayers += 1;
				resources.push(r);
			}
		}
	}

	return {
		queriesRun,
		resources,
		searchSnippets,
		pdfsExtracted: totalPdfs,
		dataLayersFound: totalDataLayers,
	};
}

type SynthesizedMilestone = {
	date: string;
	title: string;
	summary: string;
	sourceUrl?: string | null;
	sourceKind?: string | null;
};

type DiscoveredEntity = {
	name: string;
	profileType: ProfileType;
	role: string | null;
	affiliation: string | null;
	location: string | null;
	milestone: string;
	relationType: ProfileRelationType;
	/** Strict registry IDs when Stage-4 / crawl grounded them — local lookup before mint. */
	identifiers?: Array<{ scheme: string; value: string }>;
};

/**
 * Family-line verification tiers (Step 6 encode):
 * Tier 1 — deed tenancy / census household / vital / probate → hard family_or_associate
 * Tier 2 — obituary verb / funeral notice → hard when verb present; Find a Grave / FamilySearch
 *           user links without verb → LEAD_ONLY soft
 * Tier 3 — CAD/tax-roll ETUX/ETAL/"&" / aggregator / unsourced trees → soft CO_OWNER_WITH only
 */
function familyEvidenceTier(hay: string): {
	tier1: boolean;
	tier2Hard: boolean;
	tier2Soft: boolean;
	tier3: boolean;
} {
	const tier1 =
		/\b(?:husband and wife|wife and husband|joint tenants|tenants by the entirety|JTROS|tenancy by the entirety|warranty deed|quitclaim|affidavit of heirship|lady bird|transfer on death|TOD deed|probate|last will|executor|executrix|heir(?:s|ship)?|marriage (?:license|certificate|record)|vital (?:record|index)|birth certificate|death certificate|\b(?:19[0-4]\d|1950)\s+census\b|head of household|relationship to head)\b/i.test(
			hay,
		);
	const tier2Hard =
		/\b(survived by|preceded in death|beloved (?:wife|husband|son|daughter|mother|father|brother|sister)|funeral notice|funeral services|passed away|in loving memory|obituary)\b/i.test(
			hay,
		);
	const tier2Soft =
		/\b(find a grave|findagrave|billiongraves|familysearch|ancestry\.com|myheritage|findmypast|usgenweb|city directory|unsourced tree|user[- ]submitted)\b/i.test(
			hay,
		);
	const tier3 =
		/\b(?:ETUX|ET\s*UX|ETAL|ET\s*AL|&\s*ETAL|tax[- ]?roll|CAD owner|co[- ]owner|aggregator|411\.com|beenverified|truepeoplesearch|fastpeoplesearch|CO_OWNER_WITH|CO_LOCATED_SAME_SURNAME|AGGREGATOR_RELATIVE_LEAD)\b/i.test(
			hay,
		);
	return { tier1, tier2Hard, tier2Soft, tier3 };
}

/**
 * Promote kinship language to family_or_associate with Tree Studio roleLabels,
 * gated by the family-line verification stack (Tier 1–3).
 */
function refineFamilyRelation(entity: DiscoveredEntity): DiscoveredEntity {
	if (entity.profileType !== 'person') return entity;
	const roleRaw = String(entity.role || '').trim();
	const mile = String(entity.milestone || '');
	const hay = `${roleRaw} ${mile}`;
	const tiers = familyEvidenceTier(hay);
	if (
		/\bSOFT_(?:SIBLING|SPOUSE)_LEAD\b/i.test(hay) ||
		/\bno kinship asserted\b/i.test(hay) ||
		/\bpending marriage index\b/i.test(hay) ||
		/\bSOFT_SPOUSE_LEAD_PENDING\b/i.test(hay) ||
		/\bRequireBeforeEdge\b/i.test(hay) ||
		/\bLEAD_ONLY\b/i.test(hay)
	) {
		return {
			...entity,
			relationType: 'affiliated_with',
			role: roleRaw || 'SOFT_SIBLING_LEAD',
		};
	}
	// Tier 3 — never hard kinship from tax-roll / aggregator co-listing alone.
	if (tiers.tier3 && !tiers.tier1 && !tiers.tier2Hard) {
		return {
			...entity,
			relationType: 'business_tie',
			role: roleRaw.includes('CO_OWNER')
				? roleRaw
				: 'CO_OWNER_WITH — LEAD_ONLY (RequireBeforeEdge)',
		};
	}
	// Tier 2 soft (Find a Grave / FamilySearch tree link without kinship verb) → soft lead.
	if (tiers.tier2Soft && !tiers.tier1 && !tiers.tier2Hard) {
		return {
			...entity,
			relationType: 'affiliated_with',
			role: roleRaw || 'SOFT_SIBLING_LEAD — LEAD_ONLY (RequireBeforeEdge)',
		};
	}
	if (entity.relationType === 'family_or_associate') {
		const canon = canonicalizeKinshipRoleLabel(roleRaw, mile);
		if (!canon) return entity;
		// Hard roles without Tier 1 / Tier 2-hard evidence → demote to soft.
		if (!tiers.tier1 && !tiers.tier2Hard) {
			return {
				...entity,
				relationType: 'affiliated_with',
				role: `${canon} — LEAD_ONLY (RequireBeforeEdge)`,
			};
		}
		return { ...entity, role: canon };
	}
	const kin =
		tiers.tier1 ||
		tiers.tier2Hard ||
		/\b(wife|husband|spouse|widow|widower|son|daughter|mother|father|brother|sister|sibling|parent|child|grandson|granddaughter|niece|nephew|aunt|uncle|cousin)\b/i.test(
			hay,
		);
	if (!kin) return entity;
	const canon = canonicalizeKinshipRoleLabel(roleRaw, mile);
	if (!canon) return entity;
	if (!tiers.tier1 && !tiers.tier2Hard) {
		return {
			...entity,
			relationType: 'affiliated_with',
			role: `${canon} — LEAD_ONLY (RequireBeforeEdge)`,
		};
	}
	return {
		...entity,
		relationType: 'family_or_associate',
		role: canon,
	};
}

function canonicalizeKinshipRoleLabel(role: string, milestone: string): string | null {
	const hay = `${role} ${milestone}`.toLowerCase();
	if (/\b(wife|husband|spouse|widow|widower)\b/.test(hay)) return 'SPOUSE';
	if (/\b(mother|mom|mama)\b/.test(hay)) return 'MOTHER_OF';
	if (/\b(father|dad|papa)\b/.test(hay)) return 'FATHER_OF';
	if (/\b(daughter)\b/.test(hay)) return 'DAUGHTER_OF';
	if (/\b(son)\b/.test(hay) && !/\bgrandson\b/.test(hay)) return 'SON_OF';
	if (/\b(sister)\b/.test(hay)) return 'SISTER_OF';
	if (/\b(brother)\b/.test(hay)) return 'BROTHER_OF';
	if (/\b(grandchild|granddaughter|grandson)\b/.test(hay)) return 'GRANDCHILD_OF';
	if (/\b(grandmother|grandfather|grandparent)\b/.test(hay)) return 'GRANDPARENT_OF';
	if (/\b(niece|nephew)\b/.test(hay)) return 'NIECE_NEPHEW_OF';
	if (/\b(aunt|uncle)\b/.test(hay)) return 'AUNT_UNCLE_OF';
	if (/\b(cousin)\b/.test(hay)) return 'COUSIN_OF';
	if (/\b(sibling)\b/.test(hay)) return 'SIBLING_OF';
	const upper = String(role || '')
		.trim()
		.toUpperCase()
		.replace(/\s+/g, '_');
	if (
		/^(?:SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF|SIBLING_OF|GRANDCHILD_OF|GRANDPARENT_OF|NIECE_NEPHEW_OF|AUNT_UNCLE_OF|COUSIN_OF)$/.test(
			upper,
		)
	) {
		return upper;
	}
	return null;
}

/** Promote acquisition / ownership language to owned_by so Ownership/Group trees populate. */
function refineFirmOwnershipRelation(entity: DiscoveredEntity): DiscoveredEntity {
	if (entity.profileType !== 'firm' && entity.profileType !== 'nonprofit') return entity;
	if (entity.relationType === 'owned_by') return entity;
	const hay = `${entity.role || ''} ${entity.milestone || ''}`;
	// Historical mergers / charter renames are non-equity edges — never promote to owned_by.
	const mergedCue =
		/\b(merged?\s+into|merger\s+into|acquired\s+and\s+merged|absorbed\s+into|consolidat(?:ed|ion)\s+into)\b/i.test(
			hay,
		) || /\bMERGED_INTO\b/i.test(hay);
	const formerNameCue =
		/\b(former\s+legal\s+name|formerly\s+known|renamed\s+(?:from|to)|prior\s+(?:legal\s+)?name|charter\s+name|FORMER_LEGAL_NAME_OF)\b/i.test(
			hay,
		);
	if (mergedCue) {
		return {
			...entity,
			relationType: 'business_tie',
			role: entity.role && /\bMERGED_INTO\b/i.test(entity.role) ? entity.role : 'MERGED_INTO',
		};
	}
	if (formerNameCue) {
		return {
			...entity,
			relationType: 'affiliated_with',
			role:
				entity.role && /\bFORMER_LEGAL_NAME_OF\b/i.test(entity.role)
					? entity.role
					: 'FORMER_LEGAL_NAME_OF',
		};
	}
	const parentCue =
		/\b(ultimate\s+parent|parent(?:\s+compan(?:y|ies))?|holdco|holding\s+compan|bank\s+holding\s+compan|one[- ]bank\s+holding|bhc\b|owner|majority\s+shareholder|controlling)\b/i.test(
			hay,
		) || /\bowned\s+by\b/i.test(hay);
	const subCue =
		/\b(subsidiar(?:y|ies)|opco|operating\s+compan|division|wholly\s+owned)\b/i.test(hay);
	if (!parentCue && !subCue) return entity;
	let role = entity.role;
	if (!role) role = parentCue && !subCue ? 'parent' : 'subsidiary';
	return { ...entity, relationType: 'owned_by', role };
}

/**
 * owned_by convention: from = subsidiary / OpCo, to = parent / HoldCo.
 * Discovered peers labeled parent/owner link subject→peer; subsidiary/OpCo peers link peer→subject.
 *
 * Form BD Schedule A / B guard: when the subject is described as a holding company /
 * membership-interest owner *of* the peer (or the peer is the filing broker-dealer the
 * subject appears on as Direct/Indirect Owner), the peer is ALWAYS the child OpCo — never
 * the parent. Prevents HoldCo stubs like "HOLDING COMPANY OF MEMBERSHIP INTERESTS at X"
 * from emitting inverted X←owned_by←HoldCo edges during auto-research.
 */
function discoveredEntityLinkEndpoints(
	subjectProfileId: string,
	peerProfileId: string,
	entity: Pick<DiscoveredEntity, 'relationType' | 'role' | 'milestone'>,
): { fromProfileId: string; toProfileId: string; relationType: ProfileRelationType } {
	if (entity.relationType !== 'owned_by') {
		return {
			fromProfileId: peerProfileId,
			toProfileId: subjectProfileId,
			relationType: entity.relationType,
		};
	}
	const role = String(entity.role || '');
	const mile = String(entity.milestone || '');
	const hay = `${role} ${mile}`;
	// Subject HoldCo / Schedule A org owner of peer OpCo/BD → peer is child.
	const subjectIsScheduleAOwnerOfPeer =
		/\bholding\s+compan(?:y|ies)\s+of\s+membership\b/i.test(hay) ||
		/\bmembership\s+interests?\b/i.test(hay) ||
		/\b(?:form\s+bd\s+)?schedule\s+[ab]\b/i.test(hay) ||
		/\bdirect\s+owner\b/i.test(hay) ||
		/\bindirect\s+owner\b/i.test(hay);
	const peerIsSub =
		/\b(subsidiar(?:y|ies)|opco|operating\s+compan|division|wholly\s+owned|affiliate\s+opco|broker[- ]?dealer|finra[- ]?registered)\b/i.test(
			hay,
		) || subjectIsScheduleAOwnerOfPeer;
	const peerIsParent =
		!peerIsSub &&
		(/\b(ultimate\s+parent|parent(?:\s+compan(?:y|ies))?|holdco|holding\s+compan|owner|acquir(?:ed|er)|controlling)\b/i.test(
			hay,
		) ||
			/\bowned\s+by\b/i.test(mile));
	if (peerIsParent) {
		return {
			fromProfileId: subjectProfileId,
			toProfileId: peerProfileId,
			relationType: 'owned_by',
		};
	}
	return {
		fromProfileId: peerProfileId,
		toProfileId: subjectProfileId,
		relationType: 'owned_by',
	};
}

function refineEntityType(entity: DiscoveredEntity, wikiHit: WikiHit | null): ProfileType {
	if (entity.profileType === 'person' || entity.profileType === 'historic_event' || entity.profileType === 'region' || entity.profileType === 'structure') {
		return entity.profileType;
	}
	const name = entity.name;
	if (/\b(?:aquifer|lake|reservoir|creek|river basin|watershed)\b/i.test(name) && !/\b(?:litigation|case|v\.|settlement|act|law|compact|authority|district|board|commission)\b/i.test(name)) {
		return 'region';
	}
	if (/\b(?:litigation|settlement|\bv\.\s+[A-Z]|ground\s*water\s+law|groundwater\s+act|water\s+use\s+act|comprehensive\s+water\s+plan|water\s+for\s+\d{4}\s+act|compact)\b/i.test(name)) {
		return 'historic_event';
	}
	const wikiLead = String(wikiHit?.extract || '').slice(0, 280).toLowerCase();
	if (entity.profileType === 'medical_hospital' && !HOSPITAL_NAME_CUE_RE.test(name) && !/\bhospital|medical center|clinic\b/.test(wikiLead)) {
		return classifyOrgType(name);
	}
	if (entity.profileType === 'education' && !EDUCATION_NAME_CUE_RE.test(name) && !/\buniversity|college|school\b/.test(wikiLead)) {
		return classifyOrgType(name);
	}
	if (/\b(?:stock exchange|airways|airlines?|corporation|company|inc\.?|llc|ltd\.?|plc|group|capital|ventures|partners|technologies|solutions|systems|data centers?|grid|energy|space)\b/i.test(name)) {
		return 'firm';
	}
	if (/\b(?:stock exchange|airline|public company|private company|corporation|multinational|conglomerate)\b/.test(wikiLead)) {
		return 'firm';
	}
	if (/\b(?:united nations|federal agency|government agency|executive department|ministry|district court|court of appeals|supreme court|commission|bureau|office of personnel|administration|force|army|navy|air force|marines|police department)\b/i.test(`${name} ${wikiLead}`)) {
		return 'government';
	}
	if (/\b(?:trade union|labor union|labour union|federation of|association|foundation|charity|nonprofit|non-profit)\b/i.test(`${name} ${wikiLead}`)) {
		return 'nonprofit';
	}
	return entity.profileType;
}

const PROFILE_SYNTHESIS_JSON_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		lead: { type: 'string' },
		milestones: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					date: { type: 'string' },
					title: { type: 'string' },
					summary: { type: 'string' },
					sourceUrl: { type: ['string', 'null'] },
					sourceKind: { type: 'string', enum: ['website', 'pdf', 'data_layer', 'api', 'rss', 'local'] },
				},
				required: ['date', 'title', 'summary'],
			},
		},
		notes: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					label: { type: 'string' },
					text: { type: 'string' },
				},
				required: ['label', 'text'],
			},
		},
		/** Strong registry / authority IDs grounded in evidence (first-class alongside milestones). */
		identifiers: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					scheme: { type: 'string' },
					value: { type: 'string' },
					source: { type: ['string', 'null'] },
				},
				required: ['scheme', 'value'],
			},
		},
		/** Structured kinship from obit/deed/census evidence (merged into entities with evidenceSnippet). */
		kinshipCandidates: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					name: { type: 'string' },
					relation: {
						type: 'string',
						enum: ['spouse', 'parent', 'child', 'sibling', 'in_law', 'unknown'],
					},
					maidenName: { type: ['string', 'null'] },
					evidenceSnippet: { type: 'string' },
					sourceType: {
						type: 'string',
						enum: ['obituary', 'deed', 'census', 'findagrave', 'bio', 'probate', 'unknown'],
					},
					confidence: { type: 'number' },
				},
				required: ['name', 'relation', 'evidenceSnippet'],
			},
		},
		entities: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					name: { type: 'string' },
					profileType: {
						type: 'string',
						enum: [
							'person',
							'firm',
							'government',
							'nonprofit',
							'education',
							'medical_hospital',
							'historic_event',
							'region',
							'structure',
						],
					},
					role: { type: ['string', 'null'] },
					affiliation: { type: ['string', 'null'] },
					location: { type: ['string', 'null'] },
					milestone: { type: 'string' },
					relationType: {
						type: 'string',
						enum: [
							'participated_in',
							'affiliated_with',
							'business_tie',
							'employed_by',
							'mentioned_in',
							'owned_by',
							'family_or_associate',
						],
					},
					identifiers: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								scheme: { type: 'string' },
								value: { type: 'string' },
							},
							required: ['scheme', 'value'],
						},
					},
				},
				required: ['name', 'profileType'],
			},
		},
	},
	required: ['lead', 'milestones', 'notes', 'identifiers', 'entities'],
};

type SynthesizedIdentifier = {
	scheme: IdentifierScheme;
	value: string;
	source: string | null;
};

/** Normalize + validate one Ollama-emitted identifier; never invent values. */
function normalizeSynthesizedIdentifier(
	raw: Record<string, unknown>,
	profileType: ProfileType,
): SynthesizedIdentifier | null {
	const schemeRaw = String(raw?.scheme || raw?.type || '').trim();
	let value = String(raw?.value || raw?.id || '')
		.trim()
		.replace(/^`+|`+$/g, '');
	const source =
		typeof raw?.source === 'string' && raw.source.trim()
			? raw.source.trim().slice(0, 200)
			: typeof raw?.sourceUrl === 'string' && raw.sourceUrl.trim()
				? raw.sourceUrl.trim().slice(0, 200)
				: null;
	if (!schemeRaw || !value || value.length > 120) return null;
	// Reject explicit null / unknown placeholders the model may echo from handoffs
	if (/^(?:null|none|n\/?a|unknown|unconfirmed|not\s+applicable|-)$/i.test(value)) return null;

	const resolved = resolveIdentifierSchemeForProfileType(profileType, schemeRaw);
	if (!resolved.ok) {
		// Common LEI / bank IDs land as source_id prefixes when scheme is free-form
		const lower = schemeRaw.toLowerCase().replace(/[\s-]+/g, '_');
		if (lower === 'lei' && /^[A-Z0-9]{20}$/i.test(value)) {
			return {
				scheme: 'source_id',
				value: `lei:${value.toUpperCase()}`,
				source,
			};
		}
		if ((lower === 'fdic_cert' || lower === 'fdic' || lower === 'cert') && /^\d{1,6}$/.test(value)) {
			return { scheme: 'source_id', value: `fdic_cert:${value}`, source };
		}
		if ((lower === 'us_rssd' || lower === 'rssd' || lower === 'fed_rssd') && /^\d{3,10}$/.test(value)) {
			return { scheme: 'source_id', value: `us-rssd:${value}`, source };
		}
		if ((lower === 'nrhp' || lower === 'national_register') && /^\d{7,10}$/.test(value.replace(/\D/g, ''))) {
			return { scheme: 'source_id', value: `nrhp:${value.replace(/\D/g, '')}`, source };
		}
		if (
			(lower === 'nps_unit' || lower === 'nps-unit' || lower === 'nps' || lower === 'park_code') &&
			/^[A-Za-z]{4,6}$/.test(value)
		) {
			return { scheme: 'source_id', value: `nps-unit:${value.toUpperCase()}`, source };
		}
		if (
			(lower === 'sec_file' || lower === 'sec-file' || lower === 'sec_file_number') &&
			/^(?:0{0,3}-|\d{1,3}-)\d{4,6}$/.test(value)
		) {
			return { scheme: 'source_id', value: `sec-file:${value}`, source };
		}
		if (lower === 'isin' && /^[A-Za-z]{2}[A-Za-z0-9]{9}\d$/.test(value)) {
			return { scheme: 'source_id', value: `isin:${value.toUpperCase()}`, source };
		}
		if (lower === 'sic' && /^\d{4}$/.test(value)) {
			return { scheme: 'source_id', value: `sic:${value}`, source };
		}
		return null;
	}

	const scheme = resolved.scheme;
	if (scheme === 'wikidata') {
		const m = value.toUpperCase().match(/\b(Q\d{1,12})\b/);
		if (!m) return null;
		value = m[1]!;
	} else if (scheme === 'irs_ein') {
		const digits = value.replace(/\D/g, '');
		if (digits.length !== 9) return null;
		value = `${digits.slice(0, 2)}-${digits.slice(2)}`;
	} else if (scheme === 'sec_cik' || scheme === 'parent_sec_cik') {
		const digits = value.replace(/\D/g, '');
		if (!digits || digits.length > 10) return null;
		value = digits.padStart(10, '0');
	} else if (scheme === 'finra_crd') {
		const digits = value.replace(/\D/g, '');
		if (digits.length < 3 || digits.length > 8) return null;
		value = digits;
	} else if (scheme === 'url') {
		if (!/^https?:\/\//i.test(value)) return null;
		// Real-estate listing aggregators — never persist as Sources identifiers.
		try {
			const host = new URL(value).hostname.replace(/^www\./i, '').toLowerCase();
			if (
				/(?:^|\.)(?:zillow|redfin|realtor|trulia)\.com$|(?:^|\.)umc\.org$|(?:^|\.)libraryhost\.com$/i.test(
					host,
				)
			)
				return null;
		} catch {
			return null;
		}
	} else if (scheme === 'ticker') {
		const upper = value.toUpperCase().trim();
		const parts = upper
			.split(':')
			.map((p) => p.trim())
			.filter(Boolean);
		if (parts.length >= 2) {
			const sym = parts[parts.length - 1]!.replace(/[^A-Z0-9.\-]/g, '');
			if (sym.length < 1 || sym.length > 6) return null;
			value = parts.length >= 3 ? `${parts[0]}:${parts[1]}:${sym}` : `${parts[0]}:${sym}`;
		} else {
			value = upper.replace(/[^A-Z0-9.\-]/g, '');
			if (value.length < 1 || value.length > 6) return null;
		}
	} else if (scheme === 'cusip') {
		value = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
		if (value.length < 8 || value.length > 9) return null;
	} else if (scheme === 'ror') {
		const m = value.match(/\b(0[a-z0-9]{6}\d{2})\b/i);
		if (!m) return null;
		value = m[1]!.toLowerCase();
	} else if (scheme === 'source_id') {
		// Normalize free-form historic-site prefixes the model may emit as source_id values
		const nrhpPref = value.match(/^nrhp[:\s#]+(\d{7,10})$/i);
		if (nrhpPref) value = `nrhp:${nrhpPref[1]}`;
		const npsPref = value.match(/^nps[_-]?unit[:\s]+([A-Za-z]{4,6})$/i);
		if (npsPref) value = `nps-unit:${npsPref[1]!.toUpperCase()}`;
		const isinPref = value.match(/^isin[:\s]+([A-Za-z]{2}[A-Za-z0-9]{9}\d)$/i);
		if (isinPref) value = `isin:${isinPref[1]!.toUpperCase()}`;
		const secFilePref = value.match(/^sec[_-]?file[:\s]+(\d{1,3}-\d{4,6})$/i);
		if (secFilePref) value = `sec-file:${secFilePref[1]}`;
		const sicPref = value.match(/^sic[:\s]+(\d{4})$/i);
		if (sicPref) value = `sic:${sicPref[1]}`;
	}

	return { scheme, value, source };
}

/** Parcel / CAD / deed / regulatory IDs that Steps 2–3 own — Ollama must not replace or drop them. */
const LOCKED_SOURCE_ID_PREFIX_RE =
	/^(?:tn-impact-gislink|dcad-acct|tad-acct|ccad-acct|ellis-acct|okcr|deed|book-page|gislink|parcel|cama|tn-impact|fdic_cert|us-rssd|lei|occ-charter|nmls):/i;

function isLockedDeterministicIdentifier(scheme: string, value: string): boolean {
	const s = String(scheme || '').toLowerCase();
	const v = String(value || '').trim();
	if (!v) return false;
	if (
		s === 'finra_crd' ||
		s === 'sec_cik' ||
		s === 'parent_sec_cik' ||
		s === 'irs_ein' ||
		s === 'wikidata' ||
		s === 'tx_sos_file' ||
		s === 'tx_taxpayer'
	) {
		return true;
	}
	if (s === 'source_id' && LOCKED_SOURCE_ID_PREFIX_RE.test(v)) return true;
	return false;
}

function collectLockedIdentifiers(
	detail: ProfileDetail,
): Array<{ scheme: string; value: string }> {
	const out: Array<{ scheme: string; value: string }> = [];
	const seen = new Set<string>();
	for (const id of detail.identifiers || []) {
		const scheme = String(id.scheme || '');
		const value = String(id.value || '').trim();
		if (!isLockedDeterministicIdentifier(scheme, value)) continue;
		const key = `${scheme}:${value.toLowerCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ scheme, value });
	}
	return out;
}

/**
 * Step-2 gate: tax-roll / CAD display names that fail First+Last or 2-initials+Last
 * get incomplete_review + RequireBeforeEdge before Ollama synthesis / entity mint.
 */
function applyCadOwnerIncompleteReviewGate(
	profileId: string,
	detail: ProfileDetail,
): {
	checked: boolean;
	incompleteReview: boolean;
	meetsMinNameRule: boolean | null;
	rawProbe: string | null;
} {
	if (detail.profile.profileType !== 'person') {
		return { checked: false, incompleteReview: false, meetsMinNameRule: null, rawProbe: null };
	}
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	const probe =
		String(meta.source_roll_header || meta.cadOwnerRaw || meta.cadCombinedRaw || '').trim() ||
		String(detail.profile.name || '').trim();
	if (!probe) {
		return { checked: false, incompleteReview: false, meetsMinNameRule: null, rawProbe: null };
	}
	const alreadyIncomplete =
		meta.incomplete_review === true ||
		meta.incompleteNameReview === true ||
		meta.entity_status === 'incomplete_review' ||
		meta.evidenceStatus === 'incomplete_review' ||
		meta.meetsMinNameRule === false;
	const rollish =
		cadOwnerIsTaxRollMultiOwner(probe) ||
		/\b(?:ETUX|ET\s*UX|ETAL|ET\s*AL|HRS|HEIRS|&)\b/i.test(probe) ||
		meta.tnImpactOwner === true ||
		meta.cadOwner === true ||
		String(meta.entityKind || '').includes('cad_owner');
	if (!rollish && !alreadyIncomplete) {
		const nameCheck = needsNameRepair(detail.profile.name);
		if (nameCheck.isFirm || nameCheck.complete) {
			return {
				checked: true,
				incompleteReview: false,
				meetsMinNameRule: true,
				rawProbe: probe,
			};
		}
	}
	const check = needsNameRepair(probe);
	const incomplete = alreadyIncomplete || (!check.isFirm && !check.complete);
	if (!incomplete && !rollish) {
		return {
			checked: true,
			incompleteReview: false,
			meetsMinNameRule: check.complete,
			rawProbe: probe,
		};
	}
	if (incomplete) {
		try {
			updateProfileFields(
				profileId,
				{
					metadata: {
						...meta,
						incomplete_review: true,
						incompleteNameReview: true,
						entity_status: 'incomplete_review',
						evidenceStatus: 'incomplete_review',
						meetsMinNameRule: false,
						RequireBeforeEdge: true,
						entityKind:
							String(meta.entityKind || '').trim() ||
							(rollish ? 'cad_owner_incomplete_review' : 'person_incomplete_review'),
						nameRule:
							'First+Last or 2 initials+Last required — stamp incomplete_review before entity mint',
						nameRuleProbe: probe.slice(0, 180),
					},
				},
				undefined,
				{ sourceCorpus: PIPELINE_CORPUS, skipAutoResearch: true },
			);
		} catch {
			/* non-fatal */
		}
	} else if (
		check.complete &&
		(meta.RequireBeforeEdge === true ||
			meta.incomplete_review === true ||
			meta.meetsMinNameRule === false)
	) {
		// Name gate passed — lift densify/CAD mint fence so Tier 1–2 kinship can mint soft leads.
		try {
			updateProfileFields(
				profileId,
				{
					metadata: {
						...meta,
						incomplete_review: false,
						incompleteNameReview: false,
						meetsMinNameRule: true,
						RequireBeforeEdge: false,
						nameGateClearedAt: new Date().toISOString(),
						nameRuleProbe: probe.slice(0, 180),
					},
				},
				undefined,
				{ sourceCorpus: PIPELINE_CORPUS, skipAutoResearch: true },
			);
		} catch {
			/* non-fatal */
		}
	}
	return {
		checked: true,
		incompleteReview: incomplete,
		meetsMinNameRule: incomplete ? false : check.complete,
		rawProbe: probe,
	};
}

function parentBlocksHardEntityMint(detail: ProfileDetail): boolean {
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	return (
		meta.incomplete_review === true ||
		meta.incompleteNameReview === true ||
		meta.entity_status === 'incomplete_review' ||
		meta.evidenceStatus === 'incomplete_review' ||
		meta.meetsMinNameRule === false ||
		meta.RequireBeforeEdge === true
	);
}

/** Additive-only: never replace a locked deterministic ID with a conflicting Ollama proposal. */
function shouldPersistProposedIdentifier(
	proposed: SynthesizedIdentifier,
	locked: Array<{ scheme: string; value: string }>,
	existingKeys: Set<string>,
): { ok: boolean; reason?: string } {
	const key = `${proposed.scheme}:${proposed.value.toLowerCase()}`;
	if (existingKeys.has(key)) return { ok: false, reason: 'already_present' };
	const scheme = String(proposed.scheme || '').toLowerCase();
	// source_id families are prefix-scoped (tn-impact-gislink ≠ dcad-acct) — never block across prefixes.
	if (scheme === 'source_id' && LOCKED_SOURCE_ID_PREFIX_RE.test(proposed.value)) {
		const pref = proposed.value.split(':')[0]!.toLowerCase();
		const lockedParcel = locked.filter(
			(l) => l.scheme === 'source_id' && l.value.toLowerCase().startsWith(`${pref}:`),
		);
		if (
			lockedParcel.length > 0 &&
			!lockedParcel.some((l) => l.value.toLowerCase() === proposed.value.toLowerCase())
		) {
			return { ok: false, reason: 'conflicts_locked_parcel' };
		}
		return { ok: true };
	}
	// Singleton locked schemes (CRD / CIK / EIN / LEI via scheme / TX SOS / QID): one value per scheme.
	if (isLockedDeterministicIdentifier(proposed.scheme, proposed.value)) {
		const lockedSameScheme = locked.filter((l) => l.scheme === proposed.scheme);
		if (
			lockedSameScheme.length > 0 &&
			!lockedSameScheme.some((l) => l.value.toLowerCase() === proposed.value.toLowerCase())
		) {
			return { ok: false, reason: 'conflicts_locked' };
		}
	}
	return { ok: true };
}


/** Stage 4: Use the existing Ollama "auto"-routed model to extract grounded milestones & discovered entities. */
async function extractMilestonesAndEntitiesWithAutoModel(
	detail: ProfileDetail,
	evidenceBundle: string,
	model: string,
	opts: { hasLocalDeeds?: boolean; okOilProbe?: OkOilApiProbe | null; bypassCache?: boolean } = {},
): Promise<{
	lead: string;
	milestones: SynthesizedMilestone[];
	notes: Array<{ label: string; text: string }>;
	identifiers: SynthesizedIdentifier[];
	entities: DiscoveredEntity[];
	/** Synthesis answer reused from the content-addressed cache (identical evidence + prompt). */
	cached: boolean;
}> {
	const p = detail.profile;
	const deedInstructions = opts.hasLocalDeeds
		? `
DEED & LAND-RECORD DOSSIER FORMAT (CRITICAL because this profile has county land deeds):
- PLACE PREFIX (CRITICAL): When you DO cite a specific filing, the headline MUST lead with geographic state + county using a middle dot — e.g. "Oklahoma · Bryan County: MTG I-2026-002636 (Grantee)" or "Texas · Dallas County: DEED OF TRUST 201500177827 (Grantee)". NEVER bare "Dallas County:" / "Bryan County:" without the state. NEVER invent a state; use Oklahoma for OKCR I-YYYY-NNNNNN filings and Texas for PublicSearch / Tyler / Dallas–Denton–Collin–Tarrant indexes when the evidence shows that portal.
- "lead": Write a crisp 2-3 sentence overview naming **${p.name}** in bold (aliases in backticks when present). For ordinary parcel parties, include State · County, translated PLSS/subdivision, and the key counterparty. For high-volume judgment / debt-buyer / institutional hubs, emphasize corporate role + jurisdiction and say bulk county filings live on the Timeline tab — do NOT turn the lead into a deed dump.
- "milestones" (CRITICAL VOLUME RULE): Overview ## Timeline is for a small number of NEWEST-first **corporate / litigation / regulatory rollups** (typically 4–8), NOT one bullet per instrument. When evidence shows many county deeds/judgments (or the profile is clearly a debt buyer / servicer / high-volume filer), emit **batched rollups** (e.g. "2020–2024 Multi-County Judgment & Lien Activity (TX & OK)") plus at most 1–3 exemplary concrete instruments with State · County + I-YYYY-NNNNNN. NEVER emit dozens of individual I-… / abstract-of-judgment milestones into Overview ## Timeline — those rows already exist as land_records on the Timeline tab (Land Records / Deeds footer). ALSO include verified non-deed biographical/corporate milestones from crawled sources when present (NEVER fabricate addresses, birthdates, or history).
- OKLAHOMA COUNTY MULTI-GRANTOR BOILERPLATE (CRITICAL — NEVER FAN-OUT): Evidence lines like "Oklahoma County: Instrument — Grantor: OKLAHOMA TAX COMMISSION; Grantor: MIDFIRST BANK; Grantor: BANK OF AMERICA; …" (Tax Commission + MidFirst + banks/hospitals without a concrete I-YYYY-NNNNNN naming **${p.name}**) are index dumps, not real co-parties. Do NOT invent entities, milestones, or peers from that template. Only cite instruments where **${p.name}** is an explicit named party on a concrete instrument id.
- "entities": Only counterparties from concrete named instruments (or web/CFPB sources). Never Knight Frank / Walmart / universities / foreign states that appear only inside the Tax+MidFirst multi-grantor dump.
- "notes": Return 2-3 concise analytical bullets grounded strictly in the deeds/sources:
  * "Name Normalization" (if multiple recorder/clerical/maiden-name variants appear on the same parcel)
  * "Parcel Context" (translating PLSS Section/Township/Range or platted townsite/subdivision shorthand — e.g. "PHILLIPS B89 L10" means Block 89, Lot 10 in the townsite/subdivision of Phillips — NEVER invent surveyor lore or unverified geographic claims)
  * "Instrument Function" (explaining what Warranty Deeds, Releases, Patents, Agreements, Abstracts of Judgment, or Affidavits signify in Oklahoma / Texas county land records) — or for debt buyers, note that bulk abstracts belong on the Timeline land footer
- "sourceUrl": ONLY copy an exact URL verbatim from Crawled Internet Resources above, or use null — NEVER fabricate or guess a URL.
- READ-THROUGH (CRITICAL): Ollama is a bounded extractor/adjudicator only — never the source of truth for DB reads, web fetches, or parcel keys. Host tools own: local SQLite lookup → completeness gate → knowledge cache → county-server fetch (OKCR via FlareSolverr/API when incomplete) → conflict fence → parcelize. Prefer payloads already verified by \`verifyDeedReadThrough\`.
- TRUNCATION / "N more…" (CRITICAL): OKCR index lines that end with "2 more…" / "32 more…" / "3 more..." are incomplete party rosters — NEVER invent the missing names and NEVER treat "N more…" as a person. Set needs live county detail fetch (Flare \`request.get\` / OKCR detail) before committing the grantor/grantee roster. Same for Legal truncated mid-word or ending "Referenc"/"Contai"/dangling comma — re-fetch; never summarize a partial legal into a parcel key.
- OVERVIEW DEED PINS (CLICKABLE PARCELS — CRITICAL): When emitting a county deed / release / mortgage into Overview ## Timeline (rare exemplary pins only), use Option-1 shape with a trailing \` · Legal: {parcel text}\` — never backtick key:value (\`instrument_type:\` / \`legal:\` / \`parcel\`: [Maps](…)). Placeholder type **Instrument** is forbidden; use the real clerk type (REL, PAR REL, MTG, RELEASE, DEED OF TRUST, …) or omit Type. Only \`· Legal:\` makes Overview parcel Maps links clickable.
- INDEX / RECORD FIELDS (FLEXIBLE — CRITICAL): County/state portals use different index labels (GF, Doc Ref, Inst, Book, Page, Volume, Reception No, CFN, Film Code, Document Number, Entry No, File No, Cabinet/Slide, …). When the source prints Key: value index fields, capture **every non-blank** pair into the dense land_records summary and Overview pin as \`Record: Key: value · Key: value\`, **preserving the portal’s own key names**. NEVER invent keys or values. NEVER emit a key whose value is blank / n/a / unknown / “see instrument”. Parcel text stays on \`Legal:\` / \`Survey:\`; index ids are NOT Legal and must not be stuffed into Legal.
- LOCAL-FIRST THEN COUNTY: If local \`land_records\` / deed_instruments already have Type + parties + untruncated Legal (or an explicit no-parcel note) + Book/Pages, use them. If Exact-name stubs, missing Book/Pages, jammed OK parties, or truncation markers remain, the host must fetch that county's recorder detail and densify in place.
- Contiguous OK lot spans (L1-6) stay one range; TX Survey- Name: labels strip to survey text; Partial aliquots stay Partial; IRS/TAX WAR / tax liens with empty \`#detail-legals\` use "Note: no parcel on recorder index" — never invent a Legal. never treat "Trust Company" as a separate co-party when evidence shows First United Bank and Trust Company. Never emit business_tie / owned_by from bare surname or bank-alias substrings — require instrument-level party/charter match (\`deedPartyCharterMatchGate\`). Timeline land_records must use instrument dedupe keys so re-runs upgrade in place.`
		: '';

	const okOilInstructions = opts.okOilProbe
		? opts.okOilProbe.include
			? `
OKLAHOMA OIL / MINERALS API (includeOilGeo=true):
- Evidence includes verified OCC RBDMS operator and/or CLO OwnerName hits. You MAY cite those wells/leases in milestones or notes.
- Prefer the API probe rows over web guesses. Do not invent additional well APIs or lease numbers not listed.`
			: `
OKLAHOMA OIL / MINERALS API (includeOilGeo=false — CRITICAL):
- OCC operator hits and CLO OwnerName hits are zero or non-matching for this profile.
- well_name-only hits (if any) are lease/well *surnames* under other operators (e.g. CHASE ##1 ≠ Chase Bank).
- Do NOT invent OCC wells, CLO mineral leases, Geophysical & Hydrogeological overview sections, geomagnetic WMM blocks, or oil-operator milestones from name resemblance.
- County land deeds alone do not make this entity an oil/gas operator.`
		: '';

	const finraCrdForSynth = profileFinraCrd(detail);
	const isFinraPerson = p.profileType === 'person' && Boolean(finraCrdForSynth);
	const personFinraInstructions = isFinraPerson
		? `
PERSON / FINRA REGISTRANT DOSSIER FORMAT (CRITICAL — profile is CRD #${finraCrdForSynth}):
- "lead": 2-3 sentences about **${p.name}** the individual only: CRD number, BD/IA registration status, current employer **name** + branch city/state, years of experience, exams or disclosures **if present in the evidence**. Name the employer once. Do NOT narrate the employer's corporate history, founding year, AUM, client counts, advisor headcount, parent ticker, subsidiary lineage, or branch real-estate/market context unless the evidence explicitly ties that fact to ${p.name} by name.
- "milestones": ONLY dated events that involve ${p.name} personally (registration/start dates, firm joins or leaves, exams, disclosures, licenses, lawsuits or local public records that name them). REJECT firm-level milestones (employer founding, AUM reports, industry rankings, parent-company news, "serves N states") that do not name ${p.name}. Prefer fewer accurate person milestones over a padded firm timeline.
- "notes": Prefer exams, disclosures, employment span, aliases — never firm marketing copy.
- When crawled pages are mostly firm reviews, keep the lead short and return an empty or sparse milestones array rather than filling with employer history.
`
		: '';

	const historicEventInstructions =
		p.profileType === 'historic_event'
			? `
HISTORIC EVENT / NEWS DOSSIER FORMAT (CRITICAL):
- "lead": 2-3 sentences on what happened, who the key public entities are (agencies, firms, people), and why it matters — grounded ONLY in the evidence.
- "milestones": Build a detailed NEWEST-first chronology of the **current event** PLUS verified **lead-up** events (prior policies, disclosures, standards, related incidents, predecessor announcements) that explain how we got here. Prefer 6–12 milestones when the evidence supports them. Keep the culminating/current event as the newest milestone(s). Every historic_event card must be a **real dated transaction/incident** with concrete milestones — never a vague period chip ("Pre-2016", "Mid-2016") or a firm biography pasted into an event slug.
- OVERLAP / MERGE: If the evidence describes the **same transaction or announcement** already covered by a similar historic_event (same parties + same deal window, e.g. Verizon data-center divestiture to Equinix 2016–2017), **append or densify milestones on the canonical event** rather than inventing a parallel overlapping event entity with a conflicting buyer/title. Distinct phases (announce vs close) may stay as separate cards only when dates and verbs clearly differ.
- "entities": Extract the concrete firms, people, government agencies, nonprofits, universities, and other public entities involved or repeatedly cited, with relationType participated_in / mentioned_in / business_tie / affiliated_with as appropriate. NEVER emit timeline period labels (Pre-2016, Mid-2016, Late 2017, H1 2016, bare years) as entity names.
- Preserve every Source / outlet URL already present; never invent sources.
${EVENT_ACTOR_GATE_PIPELINE_INSTRUCTIONS}`
			: '';

	const metaForSynth = (p.metadata || {}) as Record<string, unknown>;
	const ambiguousBareLender =
		metaForSynth.ambiguousDba === true ||
		metaForSynth.ambiguousLenderName === true ||
		metaForSynth.deedCopartyStub === true ||
		metaForSynth.doNotMergeWithoutNmlsOrAddress === true ||
		(/^(?:[A-Za-z][A-Za-z''.-]+)(?:\s+[A-Za-z][A-Za-z''.-]+)?\s+(?:Mortgage|Lending|Finance|Funding)$/i.test(
			String(p.name || '').trim(),
		) &&
			!/\b(?:llc|l\.l\.c\.|inc\.?|corp\.?|ltd\.?|n\.?\s*a\.?|limited|company|co\.|lp|llp|pllc)\b/i.test(
				String(p.name || ''),
			));

	const ambiguousLenderInstructions = ambiguousBareLender
		? `
AMBIGUOUS BARE LENDER / DBA NAME (CRITICAL — "${p.name}" has no LLC/Inc/Corp/NMLS in the display name):
- Multiple unrelated NMLS charters and community-bank DBAs share short names like "Homestead Mortgage" / "Summit Mortgage".
- "lead": State that this is a county land-records counterparty / index name pending NMLS ID, MERS Org ID, or lender mailing-address confirmation. Do NOT invent a single founding year, HQ city, parent company, or corporate biography.
- "milestones": ONLY the dated county deed / instrument rows present in the evidence (with State · County + instrument id). NEVER invent founding, incorporation, charter, HQ opening, or "established in YYYY" milestones.
- "entities": Do NOT invent Homestead Funding Corp., Homestead Mortgage LLC, or other similarly named lenders unless the evidence explicitly prints that legal name or an NMLS/MIN/address that identifies them. Prefer leaving entities sparse over a wrong merge.
- Never set an implied corporate start date from the earliest deed filing date alone.`
		: '';

	const firmStructureInstructions =
		p.profileType === 'firm' || p.profileType === 'nonprofit'
			? `
FIRM / CORPORATE STRUCTURE FORMAT (CRITICAL):
- "lead": 2-3 sentences on what the firm does, HQ, and current corporate status (public ticker/parent/successor if stated). NEVER open with a Schedule A role label ("OWNER at…", "PARENT COMPANY at…") and NEVER leave the literal word "null" in the lead.
- EXISTENCE DATES (when evidence has CIK / EIN / ticker / CUSIP / ISIN / company site / Exhibit 3.1): distinguish (a) **operating/founding year** of the continuous business (profile startDate) from (b) **legal Delaware / restated charter incorporation date** if later or under a holding-shell name (e.g. GGI Holding Corporation). Emit both as milestones when stated; do not overwrite operating founding with a later MBO shell charter date. A single strong registry ID is enough — hunt founding/incorporation language in EDGAR / About / 10-K when present.
- IDENTIFIERS SPREAD: when evidence shows the public issuer set, emit them all — official website URL, ticker as US:EXCHANGE:SYM, CUSIP, IRS EIN, SEC CIK, SEC file number as source_id "sec-file:…", ISIN as source_id "isin:…", SIC as source_id "sic:…". Never invent any of these.
- "milestones": 4–12 NEWEST-first dated corporate events from the evidence (founding, charter incorporation, mergers, acquisitions, rebrands, charter conversions, IPOs, bankruptcies, major divestitures, CFPB/enforcement actions). Prefer month/day when stated. Each milestone title/summary is one plain claim — never paste Overview markdown headers or "Current Profile Summary". Do NOT pad corporate Timeline with dozens of county land_records / abstract-of-judgment instrument rows — those stay on the Timeline tab Land Records footer.
- "entities": ALWAYS extract the corporate tree peers named in the evidence — bank holding companies / BHCs / one-bank HoldCos, parents, subsidiaries/OpCos, acquired banks that were merged in, former charter/legal names (including MBO shells), predecessors, and successors. Prefer firm profileType for companies (Inc/LLC/Corp/Holdings/Bancshares/Bank/N.A.).
- LIVE EQUITY ONLY → relationType **"owned_by"**: ALWAYS encode **child → owned_by → parent** (the focus or OpCo is \`from\`, the equity parent is \`to\`). Set role to **"parent"** / **"ultimate parent"** / **"HoldCo"** / **"bank holding company"** / **"one-bank holding company"** / **"controlled MLP subsidiary"** on that child→parent edge. NEVER emit parent → owned_by → child with role "parent" (that inverts Ownership/Group). When "${p.name}" owns a peer, emit peer → owned_by → "${p.name}" (role **"subsidiary"** / **"OpCo"** / **"division"** on the peer→parent edge), not "${p.name}" → owned_by → peer. U.S. community banks almost always sit under a BHC (e.g. Vision Bancshares, Inc. → Vision Bank) — extract that HoldCo when named.
- EXCHANGE / LISTING NODES (NYSE, Nasdaq, Texas Stock Exchange / TXSE, etc.): NEVER model an exchange as the \`owned_by\` parent of a public issuer or MLP. Sponsor / majority interest in an exchange vehicle → **"business_tie"** with role **"MAJORITY_OWNER"** / **"EXCHANGE_SPONSOR"** / **"LISTING_VENUE"** — not equity parent of Energy Transfer / Sunoco / other listed MLPs.
- CROWN CORPORATIONS / SOEs: emit **SOE → owned_by → government** (role **"wholly owned Crown corporation"** / **"sole shareholder"**). NEVER government → owned_by → SOE. Partial provincial stakes (e.g. Hydro One ~47%) use the same child→parent direction with role **"PARTIAL_OWNED"** / **"LARGEST_SHAREHOLDER"**. Private operators that lease Crown assets (e.g. Bruce Power ↔ OPG) → **"affiliated_with"** **"LEASED_FROM"** / **"JV_OPERATOR"** — not provincial owned_by. Architecture/curation hubs → **"mentioned_in"** only.
- TITLE-ONLY OFFICERS: NEVER emit person entities whose name is only a job title ("Chief Operating Officer", "Chief Financial Officer", "CEO", "CFO", "COO"). Skip until a real personal name is present; put the title on \`employed_by.role\`.
- HERITAGE BRAND VS LIVE MLP/CHARTER: when evidence covers both a historic C-corp lineage and a later MLP/HoldCo with the same brand (e.g. Sunoco, Inc. 1886–2012 vs Sunoco LP NYSE:SUN), state the split in "lead"; put pre-acquisition founding/rename milestones in context as **heritage** — do not invent the MLP’s Delaware charter date from 1886. Correct rename facts (e.g. Sun Company, Inc. in **1976**, Sunoco, Inc. in **1998**) — never contradict adjacent year rows.
- TIMELINE DEDUPE: do not emit both a full \`milestone\` and a truncated \`observation\` copy of the same Wikipedia sentence for the same year; keep one. Do not emit undated "Parent owns X" stub rows when the ownership entity edge already carries that fact. Completed divestitures (e.g. 7-Eleven 2018) get a dated end — never "→ Present".
- CONSUMER DEBT BUYERS / ASSET RECOVERY (e.g. Midland Funding LLC, Cavalry SPV I, Asset Acceptance, LVNV, Atlantic Credit & Finance): when evidence names a public parent (Encore Capital Group, Inc. / PRA Group / etc.) use **"owned_by"** with role **"parent"** (OpCo → parent). Day-to-day servicer affiliates (e.g. Midland Credit Management, Inc.) use **"affiliated_with"** with role **"servicer"** / **"SERVICER_AFFILIATE"** — not a second equity parent. Prefer CFPB / SEC / company-site evidence over county deed co-parties for ownership. Never promote Oklahoma County multi-grantor index banks/hospitals into the ownership tree.
- FINRA Form BD Schedule A/B: if "${p.name}" is listed as a Direct/Indirect Owner / HOLDING COMPANY OF MEMBERSHIP INTERESTS of a broker-dealer peer, that peer is the **subsidiary/OpCo** (role **"subsidiary"**), NEVER the parent. The Schedule A organization is the parent HoldCo.
- MERGED PREDECESSORS (acquired banks absorbed into "${p.name}") → relationType **"business_tie"** with role **"MERGED_INTO"** (include the merger/effective date in milestone). NEVER use owned_by for a bank that was merged away — it is not a live subsidiary.
- FORMER CHARTER / LEGAL NAMES (renames, national→state conversions, N.A. → state member) → relationType **"affiliated_with"** with role **"FORMER_LEGAL_NAME_OF"** and dated start/end in milestone. Keep the live card as the equity node; historic names are stubs, not parents.
- Officers / directors / chairs named in evidence → person entities with relationType **"employed_by"** and role DIRECTOR / BOARD_CHAIR_AT / EXECUTIVE_CHAIR / LEAD_INDEPENDENT_DIRECTOR / CEO / etc. (never owned_by for a board seat).
- Do not leave entities empty when the Current Profile Summary already names parents, subsidiaries, merger parties, or former legal names.
${CHAIR_BOARD_LEADERSHIP_INSTRUCTIONS}
${INVESTOR_DONOR_LEADERSHIP_INSTRUCTIONS}
${LAW_FIRM_COLLECTION_COUNSEL_INSTRUCTIONS}${ambiguousLenderInstructions}`
			: ambiguousLenderInstructions;

	const prioritizeObituariesSynth = envPrioritizeObituaries();
	const personFamilyInstructions =
		p.profileType === 'person'
			? `
${DENSE_TIMELINE_HYDRATE_INSTRUCTIONS}
${FAST_TIMELINE_SCAN_INSTRUCTIONS}
PERSON / FAMILY TREE CONNECTIONS${prioritizeObituariesSynth ? ' (FAMILY-LINE VERIFICATION STACK)' : ''}:
- Extract every named relative / spouse / employer / school grounded in the evidence. Cite the exact phrase + place in milestone.
- FUNERAL INVITE / PROGRAM SWEEP: When evidence is a funeral invitation, funeral program, visitation card, memorial notice, or obituary — capture **all** other named family members (spouse, children, siblings, parents, in-laws, grandchildren, "survived by" / "preceded in death" lists, kin-labeled pallbearers). Those co-names are identity clues; do **not** stop at the seed name alone.
- FAMILY-LINE TIERS (highest → lowest; collision guards always on):
  - **Tier 1 (hard kinship OK):** county clerk warranty deeds / probate / wills with vesting or heirs; U.S. Federal Census 1950→earlier with Head/Wife/Son/Daughter; marriage certificates & official vital indexes; NARA military / immigration / naturalization when they name kin. → relationType **"family_or_associate"** + **SPOUSE** / **MOTHER_OF** / **FATHER_OF** / **SON_OF** / **DAUGHTER_OF** / **BROTHER_OF** / **SISTER_OF** / …
  - **Tier 2 (cross-check before hard):** obituaries, funeral invitations & funeral notices with explicit kinship verbs (survived by / preceded in death / beloved …) → hard kin OK. Find a Grave / BillionGraves / FamilySearch digitized films / city directories without a kinship verb or headstone photo match → **"affiliated_with"** **"SOFT_*_LEAD"** / LEAD_ONLY · RequireBeforeEdge (never promote from user-edited tree links alone).
  - **Tier 3 (fenced — NEVER hard kinship):** CAD/tax-roll ETUX/ETAL/"&", shared addresses, board co-service, unsourced FamilySearch/Ancestry crowd trees → **"business_tie"** **"CO_OWNER_WITH"** / **"CO_LOCATED_SAME_SURNAME"** / **"AGGREGATOR_RELATIVE_LEAD"** (LEAD_ONLY · RequireBeforeEdge).
- Also emit **"kinshipCandidates"** whenever an obituary, funeral invitation/program, funeral notice, Find a Grave, census, deed, or probate names relatives. Each item needs name (First+Last or 2 initials+Last), relation, **exact evidenceSnippet quote**, sourceType, confidence. Prefer the full survivor list over a single seed hit. Do not invent kin without a quote.
- LinkedIn employers / titles → **"employed_by"**; LinkedIn schools → **"affiliated_with"** education. Do not invent kinship from LinkedIn alone.
- Prefer FamilySearch / Find a Grave / USGenWeb / NARA / census / deed / vital **source documents** over unsourced tree edges. Prefer sparse accurate kin over inventing middle names, birth years, or maiden names not printed in the evidence.
- When emitting a **historic_event** peer from this person card, it must pass the Event Actor-Gate (dated + primary class + hard actor + primary source) — never mint opinion/trend stubs.
- SINGLE LINKEDIN PER PROFILE (GLOBAL): At most **one** LinkedIn profile URL on this card (identifiers + ## Sources). Never list two different people's \`linkedin.com/in/…\` URLs together. Extra LinkedIn search hits are collisions — omit them.
- MULTI-MATCH BARE STUB: If the material describes ≥2 distinct people sharing this name (different employers/metros/professions, or an unrelated obituary kin) and no secondary anchor ties one of them to THIS card — do **not** mash them. lead = short bare stub; notes name the **firms/employers** of the other hits; entities[] = []; Sources/identifiers: at most **one** LinkedIn people-profile URL (never two people's LinkedIns on one card); do not mint twin candidate profiles.
${PERSON_IDENTITY_KINSHIP_PIPELINE_INSTRUCTIONS}`
			: p.profileType === 'firm' || p.profileType === 'nonprofit'
				? prioritizeObituariesSynth
					? `
CONNECTED PEOPLE / OBITUARY CONTEXT (OBITUARY-FIRST MODE):
- When research material includes obituaries, funeral invitations/programs, funeral notices, or memorials naming officers, employees, founders, or relatives tied to "${p.name}", extract those people and grounded kinship / employment facts.
- Funeral invite / obit sweep: capture the **full** named family list around any seed person (not only the employee/officer name) — co-relatives are identity clues.
- Person → firm employment stays **"employed_by"**; kinship among people stays **"family_or_associate"** with explicit roles only when the obituary verb supports it.
- Soft same-surname memorial mentions without a kinship verb → **"affiliated_with"** **"SOFT_SIBLING_LEAD"** (or note only) — never invent SPOUSE / BROTHER_OF from co-listing alone.
- Funeral-home arrangement mentions → person→firm **"business_tie"** **"FUNERAL_HOME"** (service-only; never ownership/employment of the funeral home).`
					: ''
				: '';

	const prompt = `Analyze the verified research material below for "${p.name}" (profile type: ${p.profileType}).

Return STRICT JSON ONLY with this exact shape:
{
  "lead": "Concise 2-3 sentence overview paragraph grounded ONLY in the material below.",
  "milestones": [
    {
      "date": "YYYY or Month YYYY or Month DD, YYYY (real dates from the sources only)",
      "title": "Short milestone headline (<= 100 chars)",
      "summary": "1-2 sentence grounded factual milestone",
      "sourceUrl": "exact URL from sources or null",
      "sourceKind": "website|pdf|data_layer|api|rss|local"
    }
  ],
  "notes": [
    {
      "label": "Short analytical note label (e.g. Name Normalization, Parcel Context, Instrument Function)",
      "text": "1-2 sentence grounded note"
    }
  ],
  "identifiers": [
    {
      "scheme": "wikidata|irs_ein|sec_cik|parent_sec_cik|finra_crd|ticker|cusip|ror|orcid|tx_sos_file|tx_taxpayer|ok_sos_file|url|source_id|lei|fdic_cert|us_rssd|nrhp|nps_unit",
      "value": "exact ID string from the evidence (e.g. Q2106610, 12-3456789, 0000320193, US:NYSE:IT, 366651107, isin:US3666511072, sec-file:001-14443, sic:8741, nrhp:66000052, nps-unit:EDIS, lei:5493003DTPH8AMMK4P51)",
      "source": "short provenance note or exact URL from evidence, or null — when the ID is a parent/successor rollup say inherited_from:<parent name or CIK>"
    }
  ],
  "entities": [
    {
      "name": "Specific concrete named person, firm, agency, court, water district, predecessor board, nonprofit, university, hospital, landmark statute/act/law, court case/litigation, major government plan/program, specific named physical/tribal feature (aquifer, lake, reservoir, river/basin, reservation), or named durable built work (bridge, dam, landmark building) — NEVER bare street addresses / residential parcels as structure names, NEVER calendar/timeline date labels or period chips as names (e.g. 'Sep 1976', 'Jul 2002', 'September 1976', bare years like '1976', 'Pre-2016', 'Mid-2016', 'H1 2016'), NEVER money/valuation amount chips as names (e.g. '$1.4B', '~$4.4B', '1.4 billion', 'USD 500M' — those belong on valuations/milestones, not firm profiles), NEVER general terms, umbrella concepts, broad historical territories/eras (e.g. 'Indian Territory', 'Five Civilized Tribes', 'Southeastern United States', 'Native Americans', 'Federal Government', bare 'National Advisory Council'), bare countries/states/cities, news outlets, the profile itself, or multi-entity clauses like 'Court opinion by Judge X'"
      "profileType": "person|firm|government|nonprofit|education|medical_hospital|historic_event|region|structure",
      "role": "concise role/title/category or null (for ownership: parent|ultimate parent|HoldCo|subsidiary|OpCo|division|predecessor|successor)",
      "affiliation": "employer/parent org/agency or null",
      "location": "city/county/state/country if stated or null",
      "milestone": "1-2 sentence factual connection/claim involving this entity (include exact date if known)",
      "relationType": "participated_in|affiliated_with|business_tie|employed_by|mentioned_in|owned_by|family_or_associate"
    }
  ]
}

Rules:
- Identifiers (FIRST-CLASS): emit every verified registry / authority ID present in the evidence — Wikidata Q-IDs, IRS EIN, SEC CIK, FINRA CRD, ticker (prefer US:EXCHANGE:SYM), CUSIP, ISIN (source_id "isin:…"), SEC file (source_id "sec-file:…"), SIC (source_id "sic:…"), official company website URL, ROR, ORCID, TX SOS / taxpayer, OK SOS, LEI, FDIC CERT, RSSD, NRHP reference numbers, NPS unit/park codes, official Wikipedia/Wikidata/NPS URLs. Prefer scheme "wikidata" with value "Q########" for historic craft firms, people, landmarks, and non-US entities when that is the strong ID. For historic structures / NPS sites emit scheme "nrhp" (value digits, e.g. 66000052) and/or "nps_unit" (value park code, e.g. EDIS) — or scheme "source_id" with values "nrhp:########" / "nps-unit:CODE". DIRECT vs INHERITED: use scheme "sec_cik" / "lei" / "ticker" / jurisdiction SOS only when issued to THIS exact entity; when the only EDGAR/GLEIF hit is a parent, successor, or Exhibit 21 owner, emit scheme "parent_sec_cik" (10-digit) and put inherited_from:<name|CIK> in source — NEVER copy a parent's CIK onto the child as sec_cik. NEVER invent CRD, CIK, EIN, LEI, NMLS, CUSIP, ISIN, NRHP, NPS, or any commercial filer ID. If the evidence has no modern US commercial IDs (common for 19th-century / dissolved firms / residences), return an empty identifiers array or only the Wikidata/NRHP/NPS/URL rows that are explicitly present — do NOT pad with null placeholders.
- LOCATION & ALIAS GUARD (CRITICAL): NEVER take an entity "location" or a person's name variant from text inside audit, same-street bleed, homonym, collision, "distinct_from", identity-hygiene or rejected-collision passages — those addresses and names belong to OTHER people/parcels. NEVER emit a "low-confidence alias candidate" string (e.g. a PDF roster name) as an entity or as the subject's name. An address is the subject's own only when the subject's exact name is the owner/grantee on a county deed or CAD roll for that parcel.
- ADDRESS DEDUPE (CRITICAL): For the same building/parcel, keep ONE address — prefer the longer / more complete form (full street type + city + state + ZIP) over a truncated twin. NEVER emit duplicated street suffixes ("Drive Drive", "Street Street", "Ave Ave"). When evidence shows both "7229 Baxtershire Drive, Dallas, TX 75230" and a garbled/truncated twin, keep only the longer clean form.
- Milestones: extract dated milestones sorted NEWEST first. For person cards with Wikipedia / official bio / obituary evidence prefer 8–24 concrete biographical milestones (birth, education, career, elections, awards, family, resignation, death); otherwise 1–12. For firms keep 4–12 corporate rollups. NEVER invent dates, street addresses, birthdates, or facts not present in the material below. CRITICAL: NEVER drop or omit any law, statute, treaty, act, or two-party legal dispute ("X v. Y" / "X vs. Y") already present in Current Profile Summary or the evidence — preserve every one of them verbatim in the lead or milestones.
- PERSON LEAD: when the evidence supports a notable biography, write a 4–8 sentence lead (plain prose, no H1). Thin / ambiguous stubs stay 2–3 sentences.
- FORMAT HYGIENE (CRITICAL): "lead", milestone "title", and milestone "summary" are PLAIN PROSE only. NEVER include markdown section headers (## Timeline, ### Sources, ## Sources, ## Land Deeds), the phrase "Current Profile Summary:", or nested bullet lists copied from a prior overview. NEVER use Form BD / Schedule A role labels alone as the firm lead (e.g. "**OWNER** at …", "**PARENT COMPANY** at …", "DIRECT OWNER at …"). NEVER emit the literal word "null" in lead or milestone text. NEVER invent markdown links, bare http(s) URLs, google.com/search wrappers, support.google / mail.google pages, or Lonely Planet tourist-guide URLs. In-graph peers may use relative /profiles/{type}/{slug} only when that slug is explicit in the evidence.
- Preserve the most precise event date stated in the evidence (including month, day, and year); never reduce an explicit full date to only a month or year. Split distinct events into separate milestones rather than merging their dates into a broad month-to-month span. Relative phrases such as "that July" may inherit a year from clear context, but do not infer a day unless the source states one.
- Entities: extract ONLY specific, concrete named people, companies, partnerships, courts (e.g. Tenth Circuit, U.S. Supreme Court), water districts, predecessor agencies/boards, major agency programs (e.g. Financial Assistance Program), landmark laws/acts/statutes/compacts/plans (as "historic_event", e.g. Oklahoma Groundwater Law (1972), Stream Water Use Act, Oklahoma Comprehensive Water Plan), court cases/litigation/settlements (as "historic_event", e.g. Tarrant Regional Water District v. Herrmann, Sardis Lake Litigation), specific named aquifers/lakes/reservoirs/basins/reservations (as "region", e.g. Antlers Aquifer, Sardis Lake, Hugo Lake), and named durable built works (as "structure", e.g. Denison Dam, Red River Bridge, Empire State Building, Dallas City Hall) mentioned in the profile or crawled sources (up to ${MAX_ENTITIES}; full names for people). STRICT IDS ON ENTITIES: when evidence shows a peer's FINRA CRD, SEC CIK, IRS EIN, or Wikidata Q-ID, emit entities[].identifiers[{scheme,value}] so the pipeline can match the local profile before minting a twin. STRUCTURE RULE (CRITICAL): mint structure ONLY for a named bridge/dam/lock/tower/courthouse/stadium/hotel/museum/plant/landmark **building** or similar city capital asset that does not degrade into a bare house situs. NEVER mint structure (or any profile) from a bare street address / residential parcel / "123 Main St, City, ST ZIP" — keep those as profile_locations on the person/firm, not as structure cards. Thin or not-yet-known person/firm cards must NOT spawn address structure twins. NEVER extract calendar/timeline date labels or period chips as entity names (e.g. "Sep 1976", "Jul 2002", "September 1976", bare "1976", "Pre-2016", "Mid-2016", "Post-2016", "Early 2017", "Late 2016", "H1 2016", "Q3 2017", "2016–2017") — dates belong on milestones, not as firm/person profiles. NEVER extract money/valuation amount chips as entity names (e.g. "$1.4B", "~$4.4B", "1.4 billion", "USD 500M") — those belong on valuations or milestone prose, not firm stubs like firm:1-4b. NEVER extract general terms, umbrella concepts, broad historical territories/eras (like "Indian Territory", "Oklahoma Territory", "Five Civilized Tribes", "Native Americans", "Southeastern United States", "England & Wales"), or generic unnamed councils/governments. Always split combined phrases (e.g. court + authoring justice) into separate entities. Exclude "${p.name}" itself.
- Output ONLY valid JSON (no markdown fences, no commentary).${deedInstructions}${okOilInstructions}${historicEventInstructions}${firmStructureInstructions}${personFamilyInstructions}${personFinraInstructions}${ambiguousBareLender && !(p.profileType === 'firm' || p.profileType === 'nonprofit') ? ambiguousLenderInstructions : ''}

=== VERIFIED RESEARCH MATERIAL ===
${evidenceBundle.slice(0, 16_000)}`;

	const synthThink = String(process.env.RESEARCH_PROFILE_SYNTH_THINK || '0').trim() === '1';
	const synthMessages = [
		{
			role: 'system' as const,
			content: [
				'You are a careful local research analyst specializing in county land records, public filings, corporate ownership trees, registry identifiers (Wikidata, EIN, CIK, CRD, LEI, FDIC, NRHP, NPS unit), and historical timelines. Never hallucinate dates, addresses, registry IDs, or facts. Prefer emitting verified Wikidata Q-IDs, NRHP refs, NPS unit codes, and other strong IDs in identifiers[] when present in evidence. Never invent modern commercial filer IDs for historic craft firms or residences. Never turn Oklahoma Tax Commission + MidFirst multi-grantor index dumps into co-party entities. Keep bulk county instruments off Overview ## Timeline (Timeline tab land footer). Output valid JSON matching the schema.',
				RAW_GROUNDED_OUTPUT_SYSTEM,
				HYDRATION_GUARDRAILS_SYSTEM,
			].join('\n'),
		},
		{ role: 'user' as const, content: prompt },
	];

	// Firms + notable person bios need denser JSON; keep extract sampling for thin stubs
	// but do not cap predict at 2048 or trees/timelines get truncated mid-JSON.
	const personHasWikiSpine =
		p.profileType === 'person' &&
		(Boolean((p.metadata as Record<string, unknown> | undefined)?.wikipediaUrl) ||
			Boolean((p.metadata as Record<string, unknown> | undefined)?.wikidata_qid) ||
			Boolean((p.metadata as Record<string, unknown> | undefined)?.wikidataQid) ||
			Boolean((p.metadata as Record<string, unknown> | undefined)?.wikipediaTitle) ||
			(detail.identifiers || []).some(
				(i) =>
					i.scheme === 'wikidata' ||
					(i.scheme === 'url' && /wikipedia\.org|wikidata\.org/i.test(String(i.value || ''))),
			));
	const synthOptionMode =
		p.profileType === 'firm' || p.profileType === 'nonprofit' || personHasWikiSpine
			? 'synthesis'
			: 'extract';
	const synthOllamaOptions =
		synthOptionMode === 'synthesis'
			? { temperature: 0.25, num_predict: -1, repeat_penalty: 1.08, min_p: 0.05 }
			: undefined;

	let message: Awaited<ReturnType<typeof ollamaChat>>['message'];
	let cached = false;
	const synthCache = {
		purpose: 'profile-synthesis',
		accept: messageParsesAsJsonObject,
		bypass: opts.bypassCache === true,
	};
	try {
		({ message, cached } = await ollamaChatCached(
			{
				model,
				numCtx: 16384,
				format: PROFILE_SYNTHESIS_JSON_SCHEMA,
				think: synthThink,
				optionMode: synthOptionMode,
				...(synthOllamaOptions ? { ollamaOptions: synthOllamaOptions } : {}),
				messages: synthMessages,
			},
			synthCache,
		));
	} catch {
		// Graceful fallback if an older/custom model rejects JSON Schema `format` or `think`
		({ message, cached } = await ollamaChatCached(
			{
				model,
				numCtx: 16384,
				optionMode: synthOptionMode,
				...(synthOllamaOptions ? { ollamaOptions: synthOllamaOptions } : {}),
				messages: synthMessages,
			},
			synthCache,
		));
	}

	let raw = assistantMessageText(message).trim();
	if (/^```/.test(raw)) {
		raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	}
	let parsed: Record<string, unknown> = {};
	try {
		parsed = JSON.parse(raw) as Record<string, unknown>;
	} catch {
		const m = raw.match(/\{[\s\S]*\}/);
		if (m) {
			try {
				parsed = JSON.parse(m[0]) as Record<string, unknown>;
			} catch {
				parsed = {};
			}
		}
	}

	const leadRaw = typeof parsed.lead === 'string' ? parsed.lead.replace(/\s+/g, ' ').trim() : '';
	const lead = sanitizeLeadText(leadRaw, p.name);
	const rawMilestones = Array.isArray(parsed.milestones) ? parsed.milestones : [];
	const milestones: SynthesizedMilestone[] = [];
	const seenM = new Set<string>();
	for (const m of rawMilestones as Array<Record<string, unknown>>) {
		const date = String(m?.date || '').trim();
		const title = sanitizeMilestoneClaim(String(m?.title || ''), 160);
		const summary = sanitizeMilestoneClaim(String(m?.summary || ''), 600);
		if (!date || (!title && !summary)) continue;
		if (!/\b(?:1[6-9]|20)\d{2}\b/.test(date)) continue;
		if (isJunkMilestoneClaim(title || summary)) continue;
		const key = `${date.toLowerCase()}|${(title || summary).toLowerCase().slice(0, 50)}`;
		if (seenM.has(key)) continue;
		seenM.add(key);
		milestones.push({
			date,
			title: (title || summary).slice(0, 160),
			summary: (summary || title).slice(0, 600),
			sourceUrl: typeof m?.sourceUrl === 'string' && /^https?:\/\//i.test(m.sourceUrl) ? m.sourceUrl : null,
			sourceKind: typeof m?.sourceKind === 'string' ? m.sourceKind : null,
		});
		if (milestones.length >= 12) break;
	}

	const rawNotes = Array.isArray(parsed.notes) ? parsed.notes : [];
	const notes: Array<{ label: string; text: string }> = [];
	for (const n of rawNotes as Array<Record<string, unknown>>) {
		const label = String(n?.label || '').replace(/\s+/g, ' ').trim();
		const text = String(n?.text || '').replace(/\s+/g, ' ').trim();
		if (label && text && text.length >= 20) {
			notes.push({ label: label.slice(0, 60), text: text.slice(0, 520) });
		}
		if (notes.length >= 4) break;
	}

	const rawIdentifiers = Array.isArray(parsed.identifiers) ? parsed.identifiers : [];
	const identifiers: SynthesizedIdentifier[] = [];
	const seenId = new Set<string>();
	for (const item of rawIdentifiers as Array<Record<string, unknown>>) {
		const norm = normalizeSynthesizedIdentifier(item || {}, p.profileType);
		if (!norm) continue;
		const key = `${norm.scheme}:${norm.value.toLowerCase()}`;
		if (seenId.has(key)) continue;
		seenId.add(key);
		identifiers.push(norm);
		if (identifiers.length >= 12) break;
	}

	const selfNorm = normalizeText(p.name);
	const rawEntities = Array.isArray(parsed.entities) ? parsed.entities : [];
	const entities: DiscoveredEntity[] = [];
	const seenE = new Set<string>();
	for (const item of rawEntities as Array<Record<string, unknown>>) {
		const name = String(item?.name || '').replace(/\s+/g, ' ').trim();
		const pType = String(item?.profileType || '').trim().toLowerCase() as ProfileType;
		if (!name || name.length < 3 || name.length > 120) continue;
		if (!VALID_ENTITY_TYPES.has(pType)) continue;
		if (normalizeText(name) === selfNorm) continue;
		if (looksLikeCalendarDateName(name) || looksLikeTooShortOrNonEntityMentionName(name)) continue;
		if (looksLikePhoneNumberName(name)) continue;
		if (looksLikeMoneyOrMetricAmountName(name)) continue;
		if (NEWS_OUTLET_SKIP_RE.test(name) || GEO_OR_CONCEPT_SKIP_RE.test(name)) continue;
		if (isGeneralTermEntity(name, pType)) continue;
		// Never create single-word person, region, or historic_event profiles (strip honorifics first for people)
		if (pType === 'person') {
			const withoutHonorific = name
				.replace(/^(?:mr|mrs|ms|miss|dr|prof|judge|justice|chief\s+justice|associate\s+justice|sen|rep|gov|gen|lt\s*gen|maj\s*gen|brig\s*gen|col|lt\s*col|maj|capt|lt|sgt|rev|hon|sir|lord|lady)\.?\s+/i, '')
				.trim();
			const nameTokens = withoutHonorific.split(/\s+/).filter((t) => t.replace(/[^a-z]/gi, '').length >= 2);
			if (nameTokens.length < 2) continue;
		} else if ((pType === 'region' || pType === 'structure' || pType === 'historic_event') && !/\s/.test(name)) {
			continue;
		}
		if (
			/^(?:the\s+)?(?:united states|u\.s\.|uk|britain|israel|egypt|texas|oklahoma|china|russia|iran|europe|eu|european union|gaza|cairo)$/i.test(
				name,
			)
		) {
			continue;
		}
		const milestoneText = String(item?.milestone || '').replace(/\s+/g, ' ').trim().slice(0, 420);
		const roleText = item?.role ? String(item.role).trim().slice(0, 140) : null;
		// Actor-Gate: drop opinion / undated / classless historic_event discoveries before mint.
		if (pType === 'historic_event') {
			const gate = evaluateEventActorGate({
				title: name,
				milestone: milestoneText,
				role: roleText,
				parentProfileType: p.profileType,
				parentName: p.name,
			});
			if (!gate.accepted) continue;
		}
		const key = `${pType === 'person' ? 'person' : 'org'}:${normalizeText(name)}`;
		if (seenE.has(key)) continue;
		seenE.add(key);
		const relRaw = String(item?.relationType || 'mentioned_in').trim().toLowerCase();
		const relationType: ProfileRelationType = (
			[
				'participated_in',
				'affiliated_with',
				'business_tie',
				'employed_by',
				'mentioned_in',
				'owned_by',
				'family_or_associate',
			].includes(relRaw)
				? relRaw
				: 'mentioned_in'
		) as ProfileRelationType;
		const entityIdents: Array<{ scheme: string; value: string }> = [];
		const rawEntIds = Array.isArray(item?.identifiers) ? item.identifiers : [];
		for (const rawId of rawEntIds as Array<Record<string, unknown>>) {
			const norm = normalizeSynthesizedIdentifier(rawId, pType);
			if (norm) entityIdents.push({ scheme: norm.scheme, value: norm.value });
		}
		// Also harvest CRD/CIK/EIN/QID from the entity milestone/role prose.
		for (const a of discoverStrongAnchorsFromText(
			`${milestoneText}\n${roleText || ''}\n${item?.affiliation || ''}`,
		)) {
			const scheme = strictAnchorScheme(a.kind);
			if (!scheme || scheme === 'source_id') continue;
			if (entityIdents.some((i) => i.scheme === scheme && i.value === a.value)) continue;
			entityIdents.push({ scheme, value: a.value });
		}
		entities.push({
			name,
			profileType: pType,
			role: roleText,
			affiliation: item?.affiliation ? String(item.affiliation).trim().slice(0, 140) : null,
			location: item?.location ? String(item.location).trim().slice(0, 120) : null,
			milestone: milestoneText,
			relationType,
			identifiers: entityIdents.length ? entityIdents : undefined,
		});
		if (entities.length >= MAX_ENTITIES) break;
	}

	// Merge structured kinshipCandidates[] (obit/deed quotes) into person entities.
	const rawKin = Array.isArray(parsed.kinshipCandidates) ? parsed.kinshipCandidates : [];
	const KIN_ROLE: Record<string, string> = {
		spouse: 'SPOUSE',
		wife: 'SPOUSE',
		husband: 'SPOUSE',
		parent: 'PARENT',
		mother: 'MOTHER_OF',
		father: 'FATHER_OF',
		child: 'CHILD',
		son: 'SON_OF',
		daughter: 'DAUGHTER_OF',
		sibling: 'SIBLING',
		brother: 'BROTHER_OF',
		sister: 'SISTER_OF',
		nephew: 'NEPHEW_OF',
		niece: 'NIECE_OF',
		aunt: 'AUNT_OF',
		uncle: 'UNCLE_OF',
		grandchild: 'GRANDCHILD_OF',
		in_law: 'IN_LAW',
		unknown: 'SOFT_SIBLING_LEAD',
	};
	const KIN_HARD_SOURCE = /^(?:obituary|deed|census|probate)$/i;
	for (const item of rawKin as Array<Record<string, unknown>>) {
		if (entities.length >= MAX_ENTITIES) break;
		const kinName = stripCareOfFromPersonName(String(item?.name || '').replace(/\s+/g, ' ').trim());
		if (!kinName || kinName.length < 3 || kinName.length > 120) continue;
		if (normalizeText(kinName) === selfNorm) continue;
		const withoutHonorific = kinName
			.replace(
				/^(?:mr|mrs|ms|miss|dr|prof|judge|justice|sen|rep|gov|rev|hon|sir|lord|lady)\.?\s+/i,
				'',
			)
			.trim();
		const nameTokens = withoutHonorific.split(/\s+/).filter((t) => t.replace(/[^a-z]/gi, '').length >= 2);
		if (nameTokens.length < 2) continue;
		const snippet = String(item?.evidenceSnippet || '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 280);
		if (snippet.length < 12) continue; // require a real quote
		const relation = String(item?.relation || 'unknown')
			.trim()
			.toLowerCase();
		const sourceType = String(item?.sourceType || 'unknown')
			.trim()
			.toLowerCase();
		const roleBase = KIN_ROLE[relation] || 'SOFT_SIBLING_LEAD';
		const hardOk = KIN_HARD_SOURCE.test(sourceType) && relation !== 'unknown';
		const role = hardOk
			? roleBase
			: `${roleBase.startsWith('SOFT_') ? roleBase : `SOFT_${roleBase}_LEAD`} — LEAD_ONLY (RequireBeforeEdge)`;
		const key = `person:${normalizeText(kinName)}`;
		if (seenE.has(key)) continue;
		seenE.add(key);
		entities.push({
			name: kinName,
			profileType: 'person',
			role,
			affiliation: item?.maidenName ? `maiden:${String(item.maidenName).trim().slice(0, 80)}` : null,
			location: null,
			milestone: `[${sourceType}] "${snippet}"`,
			relationType: hardOk ? 'family_or_associate' : 'affiliated_with',
		});
	}

	const finraPerson = p.profileType === 'person' && Boolean(profileFinraCrd(detail));
	const filteredMilestones = milestones.filter((m) =>
		isPersonCentricMilestone(p.name, m, { finraPerson }),
	);
	const filteredNotes = finraPerson
		? notes.filter((n) => {
				const hay = `${n.label}\n${n.text}`;
				if (FIRM_BOILERPLATE_MILESTONE_RE.test(hay) && !textMentionsPerson(hay, p.name)) return false;
				return true;
		  })
		: notes;
	let nextLead = lead;
	if (finraPerson && nextLead && FIRM_BOILERPLATE_MILESTONE_RE.test(nextLead) && !textMentionsPerson(nextLead, p.name)) {
		nextLead = '';
	}
	// If lead is mostly employer marketing, keep only sentences that mention the person or CRD/registration.
	if (finraPerson && nextLead) {
		const keep = nextLead
			.split(/(?<=[.!?])\s+/)
			.filter((s) => textMentionsPerson(s, p.name) || /\b(?:CRD|BrokerCheck|FINRA|Series\s+\d+|disclosure)/i.test(s));
		if (keep.length) nextLead = keep.join(' ').trim();
	}

	return {
		lead: nextLead,
		milestones: filteredMilestones,
		notes: filteredNotes,
		identifiers,
		entities,
		cached,
	};
}

function extractMilestoneDateFromText(text: string): string | null {
	const raw = String(text || '');
	if (!raw) return null;
	const iso = raw.match(/\b(1[6-9]\d{2}|20[0-2]\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/);
	if (iso) return iso[0];
	const mdy = raw.match(
		/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(1[6-9]\d{2}|20[0-2]\d)\b/i,
	);
	if (mdy) return normalizeIsoDate(mdy[0]).date;
	const dmy = raw.match(
		/\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(1[6-9]\d{2}|20[0-2]\d)\b/i,
	);
	if (dmy) return normalizeIsoDate(dmy[0]).date;
	const my = raw.match(
		/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(1[6-9]\d{2}|20[0-2]\d)\b/i,
	);
	if (my) return normalizeIsoDate(my[0]).date;
	const yr = raw.match(/\b(1[89]\d{2}|20[0-2]\d)\b/);
	return yr ? yr[1]! : null;
}

function extractHistoricalTimelineBullets(
	fullText: string,
	maxBullets = 10,
): Array<{ date: string; text: string }> {
	const cleaned = String(fullText || '')
		.replace(/\r/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	if (cleaned.length < 180) return [];
	const sentences = splitSentencesSafe(cleaned)
		.map((s) => s.replace(/\s+/g, ' ').trim())
		.filter((s) => s.length >= 45 && s.length <= 380);
	const MILESTONE_CUE_RE =
		/\b(founded|established|incorporated|formed|launched|listed|ipo|initial public offering|acquir|merg|bought|sold|divest|discover|farmed|sanction|award|contract|deal|expand|opened|headquarter|rebrand|renamed|spin[- ]?off|spinoff|ruling|judgment|tribunal|approved|completed|entered|commenced|production|first oil|inaugurated|elected|appointed|joined|retired|filed|bankrupt|restructur|law|laws|treaty|treaties|act|statute|compact|doctrine|lawsuit|litigation|dispute|settlement|enacted|ratified|signed|passed|appealed|v\.|vs\.?|versus)\b/i;
	const picked: Array<{ date: string; text: string; score: number }> = [];
	const seenKey = new Set<string>();
	for (const s of sentences) {
		if (/^(see also|references|external links|bibliography|notes|further reading)\b/i.test(s)) break;
		const date = extractMilestoneDateFromText(s);
		if (!date) continue;
		const hasCue = MILESTONE_CUE_RE.test(s);
		const isFull = /^\d{4}-\d{2}-\d{2}$/.test(date);
		const isMonth = /^\d{4}-\d{2}$/.test(date);
		if (!hasCue && !isFull && !isMonth) continue;
		const normKey = `${date.slice(0, 7)}|${normalizeText(s).slice(0, 48)}`;
		if (seenKey.has(normKey)) continue;
		seenKey.add(normKey);
		const score = (hasCue ? 3 : 1) + (isFull ? 3 : isMonth ? 2 : 0) + (s.length >= 90 && s.length <= 260 ? 1 : 0);
		picked.push({ date, text: s, score });
	}
	const byYearCount = new Map<string, number>();
	const selected: Array<{ date: string; text: string }> = [];
	for (const item of picked.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date))) {
		const y = item.date.slice(0, 4);
		const count = byYearCount.get(y) || 0;
		if (count >= 2) continue;
		byYearCount.set(y, count + 1);
		selected.push({ date: item.date, text: item.text });
		if (selected.length >= maxBullets) break;
	}
	return selected.sort((a, b) => b.date.localeCompare(a.date));
}

const INVALID_DISCOVERED_ENTITY_NAMES = new Set([
	'employees',
	'partners',
	'shareholders',
	'members',
	'founders',
	'management',
	'public',
	'private',
	'various',
	'none',
	'unknown',
	'government',
	'tribunal',
	'court',
	'company',
	'companies',
	'venture',
	'oilfield',
	'oil company',
	'oil companies',
	// Employment / board titles — never mint as standalone profiles
	'board chair',
	'board chairman',
	'board chairwoman',
	'board chairperson',
	'chairman',
	'chairwoman',
	'chairperson',
	'ceo',
	'chief executive officer',
	'president',
	'vice president',
	'director',
]);

/** Heuristic firm-tree peers from overview prose when Ollama returns zero entities. */
function seedFirmStructureEntitiesFromSummary(summary: string, subjectName: string): DiscoveredEntity[] {
	const text = String(summary || '').replace(/\s+/g, ' ').trim();
	if (text.length < 80) return [];
	const self = normalizeText(subjectName);
	const out: DiscoveredEntity[] = [];
	const seen = new Set<string>();
	const push = (
		rawName: string,
		role: string,
		relationType: ProfileRelationType,
		milestone: string,
	) => {
		const name = String(rawName || '')
			.replace(/\s+/g, ' ')
			.replace(/^[,;:\-\s]+|[,;:\-\s]+$/g, '')
			.trim();
		if (name.length < 4 || name.length > 110) return;
		if (/^(?:a|an|the|and|of|or)\b/i.test(name)) return;
		if (/^(?:business|provider|company|companies|services|solutions)\b/i.test(name)) return;
		const hasLegal =
			/\b(?:Inc\.?|LLC|L\.?L\.?C\.?|Corp\.?|Corporation|Company|Co\.|Ltd\.?|Holdings|Technologies|Group|Partners|Management|Acquisition)\b/i.test(
				name,
			);
		const titleCaseTokens = (name.match(/\b[A-Z][A-Za-z0-9&.\-']+\b/g) || []).length;
		if (!hasLegal && titleCaseTokens < 2) return;
		const key = normalizeText(name);
		if (!key || key === self || seen.has(key)) return;
		if (INVALID_DISCOVERED_ENTITY_NAMES.has(key)) return;
		seen.add(key);
		out.push({
			name,
			profileType: 'firm',
			role,
			affiliation: null,
			location: null,
			milestone: milestone.slice(0, 420),
			relationType,
		});
	};

	// "acquired by X" / "owned by X until …"
	for (const m of text.matchAll(
		/\b(?:acquired|owned|controlled)\s+by\s+([A-Z][A-Za-z0-9&.,'\-]+(?:\s+[A-Z][A-Za-z0-9&.,'\-]+){0,6}(?:\s+(?:LLC|Inc\.?|Corp\.?|Corporation|Holdings|Technologies|Group|Partners|Management))?)/g,
	)) {
		push(m[1]!, 'parent', 'owned_by', m[0]!);
	}
	// "merger of A and B" / "merge … A, B and C"
	for (const m of text.matchAll(
		/\b(?:merger|merge[ds]?)\s+(?:in\s+\w+\s+\d{4}\s+)?(?:of|between)\s+([^.]+?)(?:\s+to\s+(?:create|form)\s+|\.|$)/gi,
	)) {
		const clause = m[1] || '';
		for (const part of clause.split(/\s*(?:,|\band\b)\s*/i)) {
			push(part, 'merger party', 'business_tie', m[0]!.slice(0, 220));
		}
	}
	// "merged to create X" / "will merge to create X"
	for (const m of text.matchAll(
		/\b(?:merge[ds]?|combined?)\s+(?:to\s+)?(?:create|form|become)\s+([A-Z][A-Za-z0-9&.,'\-]+(?:\s+[A-Z][A-Za-z0-9&.,'\-]+){0,6}(?:\s+(?:LLC|Inc\.?|Corp\.?|Corporation|Holdings|Technologies|Group))?)/g,
	)) {
		push(m[1]!, 'successor', 'business_tie', m[0]!);
	}
	// "X acquired Y" when Y is the subject
	const subjEsc = subjectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	try {
		const acqRe = new RegExp(
			`\\b([A-Z][A-Za-z0-9&.,'\\-]+(?:\\s+[A-Z][A-Za-z0-9&.,'\\-]+){0,5})\\s+acquired\\s+(?:the\\s+)?${subjEsc}\\b`,
			'g',
		);
		for (const m of text.matchAll(acqRe)) {
			push(m[1]!, 'parent', 'owned_by', m[0]!);
		}
	} catch {
		/* ignore bad regex */
	}
	return out.slice(0, 12);
}

/** Stage 5: Match discovered entity via strong ID + fuzzy name (`identity.ts`), then update or create. */
async function matchUpdateOrCreateDiscoveredEntity(
	entity: DiscoveredEntity,
	parentDetail: ProfileDetail,
): Promise<{
	action:
		| 'updated'
		| 'created'
		| 'skipped_ambiguous'
		| 'skipped_missing_dates'
		| 'skipped_event_actor_gate';
	slug: string | null;
	profileId?: string | null;
}> {
	const db = getProfilesDb();
	const parentMintBlocked = parentBlocksHardEntityMint(parentDetail);
	const isFamilyEntity =
		entity.relationType === 'family_or_associate' ||
		(entity.profileType === 'person' &&
			/\b(SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF|SIBLING|SOFT_(?:SIBLING|SPOUSE)_LEAD|wife|husband|son|daughter|mother|father|brother|sister|survived by|preceded in death)\b/i.test(
				`${entity.role || ''} ${entity.milestone || ''}`,
			));
	const softFamilyLead = /\bSOFT_(?:SIBLING|SPOUSE)_LEAD\b/i.test(
		`${entity.role || ''} ${entity.milestone || ''}`,
	);
	const isHardKinshipRole =
		/\b(?:SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF|SIBLING_OF|PARENT|CHILD|WIDOW|WIDOWER)\b/i.test(
			String(entity.role || ''),
		) && !softFamilyLead;
	// incomplete_review / RequireBeforeEdge parents: no new peer mint; no hard kinship promotion.
	// Soft CO_OWNER_WITH / aggregator leads against already-linked peers may still update.
	if (parentMintBlocked && entity.profileType === 'person' && (isHardKinshipRole || isFamilyEntity)) {
		const alreadyLinked = (() => {
			const want = normalizeText(entity.name);
			for (const lnk of parentDetail.links || []) {
				const peerName =
					lnk.fromProfileId === parentDetail.profile.id ? lnk.toName : lnk.fromName;
				if (normalizeText(String(peerName || '')) === want) return true;
			}
			return false;
		})();
		if (!alreadyLinked) {
			return { action: 'skipped_ambiguous', slug: null };
		}
		if (isHardKinshipRole) {
			entity = {
				...entity,
				relationType: 'business_tie',
				role: 'CO_OWNER_WITH — LEAD_ONLY (RequireBeforeEdge)',
			};
		}
	}
	if (parentMintBlocked && entity.profileType === 'person' && !isFamilyEntity && !softFamilyLead) {
		const want = normalizeText(entity.name);
		const alreadyLinked = (parentDetail.links || []).some((lnk) => {
			const peerName =
				lnk.fromProfileId === parentDetail.profile.id ? lnk.toName : lnk.fromName;
			return normalizeText(String(peerName || '')) === want;
		});
		if (!alreadyLinked && !/\bCO_OWNER_WITH|ETAL|ETUX|AGGREGATOR|LEAD_ONLY\b/i.test(String(entity.role || ''))) {
			return { action: 'skipped_ambiguous', slug: null };
		}
	}
	// Prefer peers already on the parent card (family tree / Connected Profiles) before web lookups.
	const linkedPeerByName = (() => {
		if (entity.profileType !== 'person' && entity.profileType !== 'firm') return null;
		const want = normalizeText(entity.name);
		const wantStrip = stripLegalSuffixes(entity.name);
		for (const lnk of parentDetail.links || []) {
			const peerId =
				lnk.fromProfileId === parentDetail.profile.id ? lnk.toProfileId : lnk.fromProfileId;
			const peerName =
				lnk.fromProfileId === parentDetail.profile.id ? lnk.toName : lnk.fromName;
			const peerType =
				lnk.fromProfileId === parentDetail.profile.id ? lnk.toType : lnk.fromType;
			if (!peerId || peerType !== entity.profileType) continue;
			const pn = normalizeText(String(peerName || ''));
			if (pn === want || stripLegalSuffixes(String(peerName || '')) === wantStrip) {
				return peerId;
			}
		}
		return null;
	})();

	// A. Local-first strict IDs — check the app corpus before any web crawl/scrape.
	const entityStrictIds: Array<{ scheme: string; value: string }> = [...(entity.identifiers || [])];
	for (const a of discoverStrongAnchorsFromText(
		`${entity.milestone || ''}\n${entity.role || ''}\n${entity.affiliation || ''}\n${entity.name}`,
	)) {
		const scheme = strictAnchorScheme(a.kind);
		if (!scheme) continue;
		const value = scheme === 'source_id' ? strictAnchorLookupValue(a.kind, a.value) : a.value;
		if (entityStrictIds.some((i) => i.scheme === scheme && i.value.toLowerCase() === value.toLowerCase())) {
			continue;
		}
		entityStrictIds.push({ scheme, value });
	}
	const candidateIds = new Set<string>();
	if (linkedPeerByName) candidateIds.add(linkedPeerByName);
	let localStrictHitId: string | null = null;
	for (const ident of entityStrictIds) {
		const hit = findProfileByStrictIdentifier({
			scheme: ident.scheme,
			value: ident.value,
			profileType: entity.profileType,
			excludeProfileId: parentDetail.profile.id,
		});
		if (hit) {
			candidateIds.add(hit.profile.id);
			if (!localStrictHitId) localStrictHitId = hit.profile.id;
		}
	}
	const strictDupHit = entityStrictIds.length
		? findExistingProfileDuplicate({
				name: entity.name,
				profileType: entity.profileType,
				identifiers: entityStrictIds,
				excludeProfileId: parentDetail.profile.id,
			})
		: null;
	if (strictDupHit) {
		candidateIds.add(strictDupHit.profile.id);
		if (!localStrictHitId) localStrictHitId = strictDupHit.profile.id;
	}

	// Collect verified start/end dates + Wikipedia/Wikidata/TX-SOS/ProPublica IDs BEFORE merging or creating
	let wikiHit: WikiHit | null = null;
	let txHit: Awaited<ReturnType<typeof lookupTexasComptrollerEntity>> = null;
	let ppHit: ProPublicaOrgHit | null = null;
	let resolvedDates = {
		startDate: null as string | null,
		endDate: null as string | null,
	};
	// Pull surrounding snippet from parent summary where this entity is mentioned (captures e.g. "Ron Williams (1946–2022)")
	let parentMentionSnippet = '';
	const parentSum = String(parentDetail.profile.summary || '');
	const mentionIdx = parentSum.toLowerCase().indexOf(entity.name.toLowerCase());
	if (mentionIdx >= 0) {
		parentMentionSnippet = parentSum.slice(Math.max(0, mentionIdx - 80), Math.min(parentSum.length, mentionIdx + 240));
	}
	// Skip expensive web date/wiki when we already have a local strict-ID match or linked family peer.
	const skipWebDateLookup =
		Boolean(localStrictHitId) ||
		(Boolean(linkedPeerByName) && (isFamilyEntity || softFamilyLead));
	try {
		const dateRes = await resolveEntityStartEndDates({
			name: entity.name,
			profileType: entity.profileType,
			contextText: `${entity.role || ''} ${entity.affiliation || ''} ${entity.milestone || ''} ${parentMentionSnippet}`,
			allowWebLookup: !skipWebDateLookup,
		});
		resolvedDates = { startDate: dateRes.startDate, endDate: dateRes.endDate };
		if (dateRes.source === 'texas_comptroller') {
			txHit = await lookupTexasComptrollerEntity(entity.name);
		} else if (dateRes.source === 'propublica') {
			ppHit = await lookupProPublicaByNameOrEin(entity.name);
		}
		if (dateRes.wikiTitle && dateRes.wikiExtract) {
			let acceptWiki = true;
			if (entity.profileType === 'person') {
				const hay = dateRes.wikiExtract.toLowerCase();
				const cues = [entity.affiliation, entity.role, entity.location]
					.filter(Boolean)
					.flatMap((c) => normalizeText(String(c)).split(' '))
					.filter((w) => w.length >= 4 && !/^(?:president|director|vice|chief|staff|officer|member|senior|former)$/.test(w));
				if (cues.length > 0 && !cues.some((w) => hay.includes(w))) acceptWiki = false;
			}
			const parentEraGate = evidenceIncompatibleWithProfileEra(
				buildProfileEraWindow({
					profileType: parentDetail.profile.profileType,
					startDate: parentDetail.profile.startDate,
					endDate: parentDetail.profile.endDate,
					summary: parentDetail.profile.summary,
					metadata: (parentDetail.profile.metadata || {}) as Record<string, unknown>,
				}),
				`${dateRes.wikiTitle || ''}\n${dateRes.wikiExtract || ''}\n${dateRes.startDate || ''}\n${dateRes.endDate || ''}`,
				{ profileType: entity.profileType },
			);
			if (parentEraGate.incompatible) acceptWiki = false;
			if (acceptWiki) {
				wikiHit = {
					title: dateRes.wikiTitle,
					url: dateRes.wikiUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(dateRes.wikiTitle.replace(/ /g, '_'))}`,
					qid: dateRes.qid,
					extract: dateRes.wikiExtract,
					inception: dateRes.startDate,
					dissolved: dateRes.endDate,
				};
			} else {
				resolvedDates = { startDate: null, endDate: null };
			}
		}
	} catch {
		/* best effort */
	}

	entity.profileType = refineEntityType(entity, wikiHit);

	if (wikiHit?.qid) {
		const rows = db
			.prepare(`SELECT profile_id FROM profile_identifiers WHERE scheme = 'wikidata' AND upper(value) = upper(?) LIMIT 5`)
			.all(wikiHit.qid) as Array<{ profile_id?: string }>;
		for (const r of rows) if (r.profile_id) candidateIds.add(String(r.profile_id));
	}
	if (wikiHit?.url) {
		const rows = db
			.prepare(`SELECT profile_id FROM profile_identifiers WHERE scheme = 'url' AND lower(value) = lower(?) LIMIT 5`)
			.all(wikiHit.url) as Array<{ profile_id?: string }>;
		for (const r of rows) if (r.profile_id) candidateIds.add(String(r.profile_id));
	}

	const norm = normalizeText(entity.name);
	const stripped = stripLegalSuffixes(entity.name);
	const expectedSlug = makeProfileSlug(entity.profileType, entity.name);

	const exactRows = db
		.prepare(
			`SELECT id FROM profiles
       WHERE status IN ('active', 'pinned')
         AND id != ?
         AND (slug = ? OR normalized_name = ? OR normalized_name = ?)
       LIMIT 10`,
		)
		.all(parentDetail.profile.id, expectedSlug, norm, stripped) as Array<{ id?: string }>;
	for (const r of exactRows) if (r.id) candidateIds.add(String(r.id));

	const aliasRows = db
		.prepare(
			`SELECT pa.profile_id FROM profile_aliases pa
       JOIN profiles p ON p.id = pa.profile_id
       WHERE p.status IN ('active', 'pinned')
         AND p.id != ?
         AND (pa.normalized_alias = ? OR pa.normalized_alias = ?)
       LIMIT 10`,
		)
		.all(parentDetail.profile.id, norm, stripped) as Array<{ profile_id?: string }>;
	for (const r of aliasRows) if (r.profile_id) candidateIds.add(String(r.profile_id));

	// Extra validation check across canonical variants (leading "The", "U.S." <-> "United States",
	// legal suffixes, parenthesized acronyms, cross-category orgs, and unique identifiers/URLs).
	const extraDupHit = findExistingProfileDuplicate({
		name: entity.name,
		profileType: entity.profileType,
		aliases: wikiHit?.title && wikiHit.title !== entity.name ? [wikiHit.title] : [],
		identifiers: [
			...entityStrictIds,
			...(wikiHit?.qid ? [{ scheme: 'wikidata', value: wikiHit.qid }] : []),
			...(wikiHit?.url ? [{ scheme: 'url', value: wikiHit.url }] : []),
		],
		startDate: wikiHit?.inception || null,
		excludeProfileId: parentDetail.profile.id,
	});
	if (extraDupHit) {
		candidateIds.add(extraDupHit.profile.id);
	}
	if (entity.profileType !== 'person' && entity.profileType !== 'historic_event') {
		const orgHit = findExistingOrgByNameOrAlias(entity.name, entity.profileType);
		if (orgHit && orgHit.id !== parentDetail.profile.id) {
			candidateIds.add(orgHit.id);
		}
	}

	// Skip corpus-wide surname LIKE when we already have a linked peer or exact slug/alias hit —
	// that LIKE is ~1s+ on large profiles.sqlite and stalls family-tree linking.
	const tokens = norm.split(' ').filter((t) => t.length >= 3);
	if (tokens.length > 0 && candidateIds.size < 3 && !linkedPeerByName) {
		const keyTok = entity.profileType === 'person' ? tokens[tokens.length - 1]! : tokens[0]!;
		const fuzzyRows = (
			entity.profileType === 'person'
				? db
						.prepare(
							`SELECT id FROM profiles WHERE status IN ('active','pinned') AND id != ? AND profile_type = 'person' AND normalized_name LIKE ? LIMIT 12`,
						)
						.all(parentDetail.profile.id, `%${keyTok}%`)
				: db
						.prepare(
							`SELECT id FROM profiles WHERE status IN ('active','pinned') AND id != ? AND profile_type IN ('firm','government','nonprofit','education','medical_hospital','historic_event') AND normalized_name LIKE ? LIMIT 16`,
						)
						.all(parentDetail.profile.id, `%${keyTok}%`)
		) as Array<{ id?: string }>;
		for (const r of fuzzyRows) if (r.id) candidateIds.add(String(r.id));
	}

	// Parent-card firm/family graph: helps match discovered peers already densified on other pages
	// (e.g. spouse/colleague named without affiliation while parent + existing peer share a firm hub).
	const parentCtx = buildProfileIdentityContext(parentDetail);
	const parentFamilyNames: string[] = [];
	for (const link of parentDetail.links || []) {
		if (link.relationType !== 'family_or_associate') continue;
		const isOut = link.fromProfileId === parentDetail.profile.id;
		const peerName = isOut ? link.toName : link.fromName;
		const peerType = isOut ? link.toType : link.fromType;
		if (peerName && peerType === 'person') parentFamilyNames.push(peerName);
	}
	const candInput = {
		candidateName: entity.name,
		candidateAliases: wikiHit?.title && wikiHit.title !== entity.name ? [wikiHit.title] : [],
		candidateIdentifiers: [
			...entityStrictIds,
			...(wikiHit?.qid ? [{ scheme: 'wikidata', value: wikiHit.qid }] : []),
			...(wikiHit?.url ? [{ scheme: 'url', value: wikiHit.url }] : []),
		],
		candidateLocations: entity.location ? [entity.location] : [],
		candidateFirms: [
			...(entity.affiliation ? [entity.affiliation] : []),
			...parentCtx.firmsAndAssociates.slice(0, 10),
		],
		candidateInstitutions: [
			...(entity.affiliation ? [entity.affiliation] : []),
			...parentCtx.institutions.slice(0, 8),
		],
		candidateStartDate: wikiHit?.inception || null,
		candidateText: [
			entity.name,
			entity.role || '',
			entity.affiliation || '',
			entity.location || '',
			entity.milestone,
			wikiHit?.extract || '',
			parentDetail.profile.name,
			`Parent-card firms: ${parentCtx.firmsAndAssociates.slice(0, 10).join('; ')}`,
			parentFamilyNames.length ? `Parent-card family: ${parentFamilyNames.slice(0, 12).join('; ')}` : '',
		]
			.filter(Boolean)
			.join(' '),
	};

	let bestMatch: {
		detail: ProfileDetail;
		score: number;
		hasSharedId: boolean;
		evalRes: ReturnType<typeof evaluateIdentityMatch>;
		ollamaRationale?: string | null;
	} | null = null;
	let ambiguousDetail: ProfileDetail | null = null;
	let ambiguousEval: ReturnType<typeof evaluateIdentityMatch> | null = null;

	for (const pid of candidateIds) {
		const detail = getProfileDetail(pid);
		if (!detail) continue;
		if (entity.profileType === 'person' && detail.profile.profileType !== 'person') continue;
		if (entity.profileType !== 'person' && detail.profile.profileType === 'person') continue;
		const idCtx = buildProfileIdentityContext(detail);
		const evalRes = evaluateIdentityMatch(idCtx, candInput);
		const hasSharedId = evalRes.corroborations.some(
			(c) => c.kind === 'shared_identifier' && !c.value.startsWith('ticker:'),
		);
		const exactName =
			normalizeText(detail.profile.name) === norm ||
			stripLegalSuffixes(detail.profile.name) === stripped;
		// Shared firm hub between parent page and this existing card → prefer link over minting a twin.
		const sharedHubWithParent = idCtx.firmsAndAssociates.some((f) => {
			const fn = normalizeText(f);
			if (!fn || fn.length < 3) return false;
			return parentCtx.firmsAndAssociates.some((pf) => {
				const pn = normalizeText(pf);
				return pn === fn || stripLegalSuffixes(pn) === stripLegalSuffixes(fn);
			});
		});
		const graphCorrob = evalRes.corroborations.some(
			(c) =>
				c.kind === 'employer_or_firm' ||
				c.kind === 'education_or_institution' ||
				c.kind === 'address_or_geo' ||
				c.kind === 'graph_neighbor',
		);
		const isStrong =
			(hasSharedId && !evalRes.dateConflict) ||
			evalRes.decision === 'validated_merge' ||
			(entity.profileType !== 'person' && (exactName || evalRes.nameMatch === 'exact_name') && !evalRes.dateConflict) ||
			(entity.profileType === 'person' &&
				exactName &&
				!evalRes.dateConflict &&
				evalRes.decision !== 'reject' &&
				(sharedHubWithParent || graphCorrob));
		if (isStrong) {
			if (!bestMatch || evalRes.score > bestMatch.score || (hasSharedId && !bestMatch.hasSharedId)) {
				bestMatch = { detail, score: evalRes.score, hasSharedId, evalRes };
			}
		} else if (evalRes.decision === 'name_only_note' || exactName) {
			ambiguousDetail = detail;
			ambiguousEval = evalRes;
		}
	}

	// Ollama strict person identity verification gate (runs on contextual/borderline person matches without a shared strict ID).
	// Skip when: already linked on the parent tree, soft obituary lead, or family_or_associate with exact name match —
	// those Ollama calls were stalling History hydrate (~minutes/entity) under sqlite + ornith contention.
	const skipOllamaPersonVerify =
		Boolean(linkedPeerByName) ||
		softFamilyLead ||
		(isFamilyEntity &&
			bestMatch != null &&
			(normalizeText(bestMatch.detail.profile.name) === norm ||
				bestMatch.evalRes.nameMatch === 'exact_name'));
	if (entity.profileType === 'person' && !skipOllamaPersonVerify) {
		const verifyWithTimeout = async (
			args: Parameters<typeof verifyPersonIdentityWithOllama>[0],
		) => {
			return await Promise.race([
				verifyPersonIdentityWithOllama(args),
				new Promise<null>((resolve) => setTimeout(() => resolve(null), 40_000)),
			]);
		};
		if (bestMatch && !bestMatch.hasSharedId) {
			const audit = await verifyWithTimeout({
				profileDetail: bestMatch.detail,
				candidate: candInput,
				precomputedEval: bestMatch.evalRes,
			});
			if (!audit) {
				bestMatch.ollamaRationale = 'Ollama identity verify timed out (40s) — kept deterministic match';
			} else if (audit.decision === 'reject') {
				bestMatch = null;
			} else if (audit.decision === 'name_only_note') {
				ambiguousDetail = bestMatch.detail;
				ambiguousEval = bestMatch.evalRes;
				bestMatch = null;
			} else {
				bestMatch.ollamaRationale = `Ollama verified (${Math.round(audit.confidence * 100)}%): ${audit.matchedSignals.slice(0, 3).join('; ')}`;
			}
		} else if (!bestMatch && ambiguousDetail && ambiguousEval && ambiguousEval.decision !== 'reject') {
			const audit = await verifyWithTimeout({
				profileDetail: ambiguousDetail,
				candidate: candInput,
				precomputedEval: ambiguousEval,
			});
			if (!audit) {
				/* timed out — leave ambiguous */
			} else if (audit.decision === 'validated_merge') {
				bestMatch = {
					detail: ambiguousDetail,
					score: Math.max(ambiguousEval.score, audit.confidence),
					hasSharedId: false,
					evalRes: {
						...ambiguousEval,
						decision: 'validated_merge',
						score: audit.confidence,
						rationale: audit.rationale,
					},
					ollamaRationale: `Ollama verified (${Math.round(audit.confidence * 100)}%): ${audit.matchedSignals.slice(0, 3).join('; ')}`,
				};
				ambiguousDetail = null;
			}
		}
	}

	const milestoneOwnDate = extractMilestoneDateFromText(entity.milestone || '');
	const eventDate =
		milestoneOwnDate ||
		(parentDetail.profile.profileType === 'historic_event' ? parentDetail.profile.startDate : null) ||
		null;

	if (bestMatch) {
		const existing = bestMatch.detail.profile;
		const allowLocationUpdate = hasStrongLocationAlignments(bestMatch.evalRes, 2);
		// Fill missing start/end dates on the matched existing profile when verified dates were collected
		const nextStart = !existing.startDate && resolvedDates.startDate ? normalizeIsoDate(resolvedDates.startDate).date : null;
		const nextEnd = !existing.endDate && resolvedDates.endDate ? normalizeIsoDate(resolvedDates.endDate).date : null;
		if (nextStart || nextEnd) {
			updateProfileFields(existing.id, {
				...(nextStart ? { startDate: nextStart } : {}),
				...(nextEnd ? { endDate: nextEnd } : {}),
			});
		}
		if (wikiHit?.qid && !bestMatch.detail.identifiers.some((i) => i.scheme === 'wikidata')) {
			addIdentifier({ profileId: existing.id, scheme: 'wikidata', value: wikiHit.qid, sourceCorpus: PIPELINE_CORPUS });
		}
		if (wikiHit?.url && !bestMatch.detail.identifiers.some((i) => i.scheme === 'url' && /wikipedia\.org/i.test(i.value))) {
			addIdentifier({ profileId: existing.id, scheme: 'url', value: wikiHit.url, sourceCorpus: PIPELINE_CORPUS });
		}
		if (entity.location && allowLocationUpdate && bestMatch.detail.locations.length === 0) {
			addLocation({ profileId: existing.id, raw: entity.location, role: 'associated', sourceCorpus: PIPELINE_CORPUS });
		}
		if (normalizeText(entity.name) !== normalizeText(existing.name)) {
			addAlias({ profileId: existing.id, alias: entity.name, aliasKind: 'name', sourceCorpus: PIPELINE_CORPUS });
		}
		const linkEnds = discoveredEntityLinkEndpoints(parentDetail.profile.id, existing.id, entity);
		const softLeadLink =
			softFamilyLead ||
			/\bLEAD_ONLY\b|\bSOFT_(?:SIBLING|SPOUSE)_LEAD\b|\bCO_OWNER_WITH\b|\bAGGREGATOR_RELATIVE_LEAD\b/i.test(
				`${entity.role || ''} ${entity.milestone || ''}`,
			);
		const hardKinLink =
			!softLeadLink &&
			entity.relationType === 'family_or_associate' &&
			/\b(?:SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF)\b/i.test(
				String(entity.role || ''),
			);
		upsertProfileLink({
			fromProfileId: linkEnds.fromProfileId,
			toProfileId: linkEnds.toProfileId,
			relationType: linkEnds.relationType,
			roleLabel: entity.role,
			startDate: eventDate,
			// Soft obit/CAD leads → hypothesis; cross-verified hard kin → verified.
			status: softLeadLink ? 'hypothesis' : hardKinLink ? 'verified' : 'observed',
			confidence: Math.max(0.8, Math.min(0.98, bestMatch.score || 0.85)),
			sourceCorpus: PIPELINE_CORPUS,
			evidenceNote: [entity.milestone || `Discovered from ${parentDetail.profile.name}`, bestMatch.ollamaRationale || '']
				.filter(Boolean)
				.join(' · '),
		});
		if (existing.profileType === 'person' && entity.affiliation) {
			try {
				addPersonEmployment({
					personIdOrSlug: existing.id,
					orgName: entity.affiliation,
					role: entity.role,
					location: entity.location,
					notes: entity.milestone,
					sourceCorpus: PIPELINE_CORPUS,
					skipLocationUpdate: !allowLocationUpdate,
					skipOrgLocationUpdate: true,
				});
			} catch {
				/* non-fatal */
			}
		}
		if (entity.milestone) {
			upsertTimelineEntry({
				profileId: existing.id,
				eventDate,
				title: parentDetail.profile.name.slice(0, 180),
				summary: entity.milestone.slice(0, 600),
				angle: 'general',
				entryKind: 'observation',
				sourceCorpus: PIPELINE_CORPUS,
				dedupeHint: `${parentDetail.profile.id}|${entity.name}`,
				confidence: 0.88,
				metadata: { linkedProfileId: parentDetail.profile.id },
			});
		}
		return { action: 'updated', slug: existing.slug, profileId: existing.id };
	}

	let customSlug: string | undefined;
	if (ambiguousDetail) {
		if (entity.profileType === 'person' && entity.affiliation) {
			customSlug = makeProfileSlug(
				'person',
				`${entity.name} ${entity.affiliation.split(/\s+/).slice(0, 2).join(' ')}`,
			);
		} else {
			return { action: 'skipped_ambiguous', slug: ambiguousDetail.profile.slug };
		}
	}

	// Gate: Validate entity name is a real, corroborated, specific entity (not a general term/broad territory) before creating a new profile.
	if (
		INVALID_DISCOVERED_ENTITY_NAMES.has(norm) ||
		INVALID_DISCOVERED_ENTITY_NAMES.has(stripped) ||
		isGeneralTermEntity(entity.name, entity.profileType, wikiHit?.extract)
	) {
		return { action: 'skipped_missing_dates', slug: null };
	}

	// Chart Studio two-stage create-gate (nimble/tev1 → ornith nuance on NEEDS_REVIEW).
	// Encodes lexical-collision fences (place≠store, county≠town) before minting.
	try {
		const gateAnchors = [...candidateIds]
			.slice(0, 6)
			.map((id) => {
				try {
					const d = getProfileDetail(id);
					if (!d?.profile) return null;
					return {
						slug: d.profile.slug,
						name: d.profile.name,
						profileType: d.profile.profileType,
						summaryExcerpt: String(d.profile.summary || '').slice(0, 160),
						locationHint: d.locations?.[0]?.raw || d.locations?.[0]?.city || undefined,
					};
				} catch {
					return null;
				}
			})
			.filter(Boolean) as Array<{
			slug: string;
			name: string;
			profileType?: string;
			summaryExcerpt?: string;
			locationHint?: string;
		}>;
		if (ambiguousDetail?.profile) {
			gateAnchors.unshift({
				slug: ambiguousDetail.profile.slug,
				name: ambiguousDetail.profile.name,
				profileType: ambiguousDetail.profile.profileType,
				summaryExcerpt: String(ambiguousDetail.profile.summary || '').slice(0, 160),
			});
		}
		const gate = await runChartStudioCreateGate({
			keyword: entity.name,
			surroundingSnippet:
				`${parentMentionSnippet}\n${entity.role || ''} ${entity.affiliation || ''} ${entity.milestone || ''} ${entity.location || ''}`.trim(),
			pageTitle: parentDetail.profile.name,
			profileTypeHint: entity.profileType,
			existingAnchors: gateAnchors,
			parentSlug: parentDetail.profile.slug,
			parentName: parentDetail.profile.name,
			parentType: parentDetail.profile.profileType,
		});
		if (gate) {
			const mint = applyCreateGateToMintAction(gate);
			// skip / hold / link-without-fresh-mint: do not create a twin card
			if (mint === 'skip' || mint === 'hold' || mint === 'link') {
				return {
					action: 'skipped_ambiguous',
					slug: gate.linkSlug || ambiguousDetail?.profile?.slug || null,
				};
			}
			// mint === 'create' → fall through
		}
	} catch {
		/* non-fatal — keep deterministic create path */
	}
	const verifiedStartDate = resolvedDates.startDate
		? normalizeIsoDate(resolvedDates.startDate).date
		: wikiHit?.inception
			? normalizeIsoDate(wikiHit.inception).date
			: null;
	const verifiedEndDate = resolvedDates.endDate
		? normalizeIsoDate(resolvedDates.endDate).date
		: wikiHit?.dissolved
			? normalizeIsoDate(wikiHit.dissolved).date
			: null;
	if (!verifiedStartDate && entity.profileType !== 'region' && entity.profileType !== 'structure') {
		return { action: 'skipped_missing_dates', slug: null };
	}
	const isLegalStatuteOrDispute = LEGAL_STATUTE_OR_DISPUTE_RE.test(entity.name);
	if (
		entity.profileType === 'historic_event' &&
		(!verifiedStartDate || (!isLegalStatuteOrDispute && !/^\d{4}-\d{2}-\d{2}$/.test(verifiedStartDate)))
	) {
		return { action: 'skipped_missing_dates', slug: null };
	}
	if (entity.profileType === 'historic_event') {
		const gate = evaluateEventActorGate({
			title: entity.name,
			milestone: entity.milestone || verifiedStartDate,
			role: entity.role,
			parentProfileType: parentDetail?.profile?.profileType || null,
			parentName: parentDetail?.profile?.name || null,
		});
		// Legal statutes/disputes with a verified start date may pass even if class regex is sparse.
		if (!gate.accepted && !(isLegalStatuteOrDispute && verifiedStartDate && gate.hasHardActor)) {
			return { action: 'skipped_event_actor_gate', slug: null };
		}
	}

	// Gather full Wikipedia article history when we only had a short intro extract so the
	// newly created profile gets a strong top Summary + rich dated ## Timeline history view.
	let fullWikiExtract = wikiHit?.extract || '';
	if (wikiHit?.title && fullWikiExtract.length < 1500) {
		try {
			const fullHit = await fetchWikipediaByTitle(wikiHit.title, false);
			if (fullHit?.extract && fullHit.extract.length > fullWikiExtract.length) {
				fullWikiExtract = fullHit.extract;
			}
		} catch {
			/* keep existing extract */
		}
	}

	// Build grounded top Summary (2–4 sentences) + rich newest-first ## Timeline milestones
	const leadSentences = fullWikiExtract
		? splitSentencesSafe(fullWikiExtract.split(/\n{2,}/)[0] || '')
				.slice(0, 4)
				.join(' ')
				.trim()
		: '';
	const roleRaw = String(entity.role || '').trim();
	const locRaw = String(entity.location || '').trim();
	// Avoid "Democrat from Virginia, Virginia" when role already names the place.
	const locAlreadyInRole =
		Boolean(locRaw) &&
		Boolean(roleRaw) &&
		roleRaw.toLowerCase().includes(locRaw.toLowerCase());
	const roleContext =
		entity.role || entity.affiliation || entity.location
			? `${entity.name}${roleRaw ? ` — ${roleRaw}` : ''}${entity.affiliation ? ` (${entity.affiliation})` : ''}${locRaw && !locAlreadyInRole ? `, ${locRaw}` : ''}.`
			: '';
	const lead = leadSentences
		? roleContext && !leadSentences.toLowerCase().includes((entity.role || '').toLowerCase().slice(0, 20))
			? `${leadSentences}\n\n${roleContext}`
			: leadSentences
		: roleContext || `${entity.name} (${entity.profileType.replace(/_/g, ' ')}).`;

	const timelineItems: Array<{ date: string; text: string }> = [];
	const seenBullet = new Set<string>();
	const pushBullet = (dateRaw: string | null | undefined, textRaw: string) => {
		const d = dateRaw ? normalizeIsoDate(dateRaw).date || dateRaw : 'Undated';
		const t = sanitizeMilestoneClaim(String(textRaw || '').replace(/\s+/g, ' ').trim(), 400);
		if (!t || isJunkMilestoneClaim(t)) return;
		const key = `${d.slice(0, 7)}|${normalizeText(t).slice(0, 45)}`;
		if (seenBullet.has(key)) return;
		seenBullet.add(key);
		timelineItems.push({ date: d, text: t });
	};

	if (entity.milestone) {
		pushBullet(eventDate || verifiedStartDate, entity.milestone);
	}
	if (fullWikiExtract) {
		for (const m of extractHistoricalTimelineBullets(fullWikiExtract, 22)) {
			pushBullet(m.date, m.text);
		}
	}
	if (txHit?.startDate) {
		pushBullet(
			txHit.startDate,
			`Registered with the Texas Secretary of State (Filing No. ${txHit.sosFileNumber || 'on record'}${txHit.address ? `, ${txHit.address}` : ''}).`,
		);
	}
	if (ppHit?.ein && ppHit.rulingDate) {
		pushBullet(ppHit.rulingDate, `IRS tax-exempt ruling recorded (EIN ${ppHit.ein}).`);
	}
	if (verifiedStartDate && !timelineItems.some((b) => b.date.startsWith(verifiedStartDate.slice(0, 4)))) {
		const verb = entity.profileType === 'person' ? 'Born' : 'Founded / established';
		pushBullet(verifiedStartDate, `${verb}${wikiHit?.title ? ` (${wikiHit.title})` : ''}.`);
	}
	if (verifiedEndDate) {
		const verb = entity.profileType === 'person' ? 'Died' : 'Dissolved / merged / ended';
		pushBullet(verifiedEndDate, `${verb}${wikiHit?.title ? ` (${wikiHit.title})` : ''}.`);
	}
	timelineItems.sort((a, b) => {
		if (a.date === 'Undated' && b.date !== 'Undated') return 1;
		if (b.date === 'Undated' && a.date !== 'Undated') return -1;
		return b.date.localeCompare(a.date);
	});

	const bullets = timelineItems.slice(0, 24).map((b) => `- **${b.date}** — ${b.text}`);
	const summaryLines = [
		lead,
		'',
		'## Timeline',
		...(bullets.length ? bullets : [`- **${verifiedStartDate || eventDate || 'Undated'}** — Associated with ${parentDetail.profile.name}.`]),
	];
	// Wiki / ProPublica URLs land as identifiers — do not append ## Sources to Overview.
	const newSummary = `${summaryLines.join('\n').trim()}\n`;

	// Absolute create-path gate: incomplete_review / RequireBeforeEdge parents never mint new person peers.
	// Soft CO_OWNER_WITH / ETAL updates against already-linked peers are handled above; fall-through must not upsert.
	if (parentMintBlocked && entity.profileType === 'person') {
		return { action: 'skipped_ambiguous', slug: null };
	}

	const created = upsertProfile({
		profileType: entity.profileType,
		name: entity.name,
		slug: customSlug,
		status: 'active',
		summary: newSummary,
		startDate: verifiedStartDate,
		endDate: verifiedEndDate,
		sourceCorpus: PIPELINE_CORPUS,
		skipDuplicateCheck: Boolean(customSlug && entity.profileType === 'person'),
		metadata: {
			discoveredFromProfileSlug: parentDetail.profile.slug,
			discoveredRole: entity.role,
			discoveredAffiliation: entity.affiliation,
			overviewStyle: 'lead_plus_timeline_rail',
			formatMode: 'dated_expressive',
		},
	});
	if (wikiHit?.qid) addIdentifier({ profileId: created.id, scheme: 'wikidata', value: wikiHit.qid, sourceCorpus: PIPELINE_CORPUS });
	if (wikiHit?.url) addIdentifier({ profileId: created.id, scheme: 'url', value: wikiHit.url, sourceCorpus: PIPELINE_CORPUS });
	if (txHit?.sosFileNumber) addIdentifier({ profileId: created.id, scheme: 'tx_sos_file', value: txHit.sosFileNumber, sourceCorpus: 'texas-comptroller' });
	if (txHit?.taxpayerNumber) addIdentifier({ profileId: created.id, scheme: 'tx_taxpayer', value: txHit.taxpayerNumber, sourceCorpus: 'texas-comptroller' });
	if (txHit?.address) {
		addLocation({
			profileId: created.id,
			raw: txHit.address,
			city: txHit.city || undefined,
			state: txHit.state || undefined,
			country: 'US',
			role: 'hq',
			confirmed: true,
			sourceCorpus: 'texas-comptroller',
		});
	}
	if (ppHit?.ein) addIdentifier({ profileId: created.id, scheme: 'irs_ein', value: ppHit.ein, sourceCorpus: 'propublica' });
	if (ppHit?.url) addIdentifier({ profileId: created.id, scheme: 'url', value: ppHit.url, sourceCorpus: 'propublica' });
	if (entity.location) addLocation({ profileId: created.id, raw: entity.location, role: 'associated', sourceCorpus: PIPELINE_CORPUS });

	const createdLinkEnds = discoveredEntityLinkEndpoints(parentDetail.profile.id, created.id, entity);
	const softLeadCreate =
		softFamilyLead ||
		/\bLEAD_ONLY\b|\bSOFT_(?:SIBLING|SPOUSE)_LEAD\b|\bCO_OWNER_WITH\b|\bAGGREGATOR_RELATIVE_LEAD\b/i.test(
			`${entity.role || ''} ${entity.milestone || ''}`,
		);
	const hardKinCreate =
		!softLeadCreate &&
		entity.relationType === 'family_or_associate' &&
		/\b(?:SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF)\b/i.test(
			String(entity.role || ''),
		);
	upsertProfileLink({
		fromProfileId: createdLinkEnds.fromProfileId,
		toProfileId: createdLinkEnds.toProfileId,
		relationType: createdLinkEnds.relationType,
		roleLabel: entity.role,
		startDate: eventDate,
		status: softLeadCreate ? 'hypothesis' : hardKinCreate ? 'verified' : 'observed',
		confidence: 0.88,
		sourceCorpus: PIPELINE_CORPUS,
		evidenceNote: entity.milestone || `Discovered from ${parentDetail.profile.name}`,
	});
	if (created.profileType === 'person' && entity.affiliation) {
		try {
			addPersonEmployment({
				personIdOrSlug: created.id,
				orgName: entity.affiliation,
				role: entity.role,
				location: entity.location,
				notes: entity.milestone,
				sourceCorpus: PIPELINE_CORPUS,
				skipOrgLocationUpdate: true,
			});
		} catch {
			/* non-fatal */
		}
	}
	syncSummaryTimelineToEntries(created.id, { summary: newSummary });
	// Run lightweight local Wikipedia/FreeOrg enrichment so HQ, identifiers, and extra infobox timelines populate immediately
	try {
		await enrichProfile(created.id, {
			includeWikipedia: true,
			includeBrokercheck: false,
			includeKnowledge: false,
			includeBryanUcc: false,
			includeFreeOrgEnrich: true,
		});
	} catch {
		/* non-fatal */
	}
	return { action: 'created', slug: created.slug, profileId: created.id };
}

/**
 * Persist autoResearch chip to SoR. Prefer start / finish / fail / skip only —
 * mid-step spam goes to profiles_staging.sqlite (Phase 1 write lane) so ornith
 * tool rounds do not thrash the graph WAL. Batch knobs: see STAGING_BATCH_OLLAMA_HINT.
 */
function saveStatusMetadata(profileId: string, status: AutoResearchStatus): void {
	try {
		updateProfileFields(profileId, {
			metadata: {
				autoResearch: status,
			},
		});
	} catch {
		/* best effort */
	}
}

/**
 * Execute the full automatic validation + API/RSS + internet crawl + Ollama "auto"
 * milestone & entity discovery pipeline for a created or updated profile.
 */
export async function runAutoProfileResearchPipeline(
	profileId: string,
	opts: {
		trigger?: 'create' | 'update' | 'manual';
		force?: boolean;
		skipLocalEnrich?: boolean;
		/** Ignore the Ollama synthesis cache (re-ask the model even when evidence is unchanged). */
		freshLlm?: boolean;
	} = {},
): Promise<AutoResearchStatus | null> {
	const state = getGlobalState();
	// Status-strip Stop latches until an explicit Research & Fill / enrich / fill-all start.
	// Prevents mention-fanout peers from starting a new hydrate after the user stopped.
	const initialDetail = getProfileDetail(profileId);
	// Stable id so enrich-route provisional task + pipeline updates share one strip row.
	const activityId = `auto_research:${profileId}`;
	startOllamaActivity({
		id: activityId,
		kind: 'auto_research',
		title: initialDetail?.profile?.name
			? `Auto-Research: ${initialDetail.profile.name}`
			: 'Profile Auto-Research',
		step: 'Waiting for available research slot',
		stepNumber: 0,
		totalSteps: 8,
		targetSlug: initialDetail?.profile?.slug || null,
	});

	if (isResearchStopLatched()) {
		finishOllamaActivity(activityId);
		const cancelled: AutoResearchStatus = {
			status: 'cancelled',
			trigger: opts.trigger || 'update',
			startedAt: new Date().toISOString(),
			finishedAt: new Date().toISOString(),
			model: null,
			currentStep: null,
			stepNumber: 0,
			totalSteps: 8,
			stages: {
				localValidation: {
					enrichValidatedSources: 0,
					duplicateAlignments: 0,
					rssEventsLinked: 0,
					rssFeedHits: 0,
				},
				apiLookup: {
					wikipedia: false,
					wikidataQid: null,
					propublica: false,
					fdicBankFind: false,
				},
				internetCrawl: {
					queriesRun: 0,
					urlsCrawled: 0,
					pdfsExtracted: 0,
					dataLayersFound: 0,
					milestonesAdded: 0,
					agentFallbackUsed: false,
				},
				entitiesDiscovered: {
					extracted: 0,
					matchedUpdated: 0,
					created: 0,
					skippedAmbiguous: 0,
					slugs: [],
				},
				identifiersFromModel: {
					extracted: 0,
					persisted: 0,
					heldBack: 0,
					schemes: [],
					lockedCount: 0,
					lockedHeldBack: 0,
				},
				cadNameGate: {
					checked: false,
					incompleteReview: false,
					meetsMinNameRule: null,
					rawProbe: null,
				},
				employmentTenures: {
					considered: 0,
					updated: 0,
					skipped: 0,
					failed: 0,
					queriesRun: 0,
				},
				summaryUpgraded: false,
			},
			error: 'Stopped by user',
		};
		try {
			saveStatusMetadata(profileId, cancelled);
		} catch {
			/* best-effort */
		}
		return cancelled;
	}
	const slot = await acquireAutoResearchSlot(profileId);
	if (slot === 'busy') {
		// Same profile already running — leave the other run's strip task alone.
		return null;
	}
	if (slot === 'stopped') {
		finishOllamaActivity(activityId);
		const cancelled: AutoResearchStatus = {
			status: 'cancelled',
			trigger: opts.trigger || 'update',
			startedAt: new Date().toISOString(),
			finishedAt: new Date().toISOString(),
			model: null,
			currentStep: null,
			stepNumber: 0,
			totalSteps: 8,
			stages: {
				localValidation: {
					enrichValidatedSources: 0,
					duplicateAlignments: 0,
					rssEventsLinked: 0,
					rssFeedHits: 0,
				},
				apiLookup: {
					wikipedia: false,
					wikidataQid: null,
					propublica: false,
					fdicBankFind: false,
				},
				internetCrawl: {
					queriesRun: 0,
					urlsCrawled: 0,
					pdfsExtracted: 0,
					dataLayersFound: 0,
					milestonesAdded: 0,
					agentFallbackUsed: false,
				},
				entitiesDiscovered: {
					extracted: 0,
					matchedUpdated: 0,
					created: 0,
					skippedAmbiguous: 0,
					slugs: [],
				},
				identifiersFromModel: {
					extracted: 0,
					persisted: 0,
					heldBack: 0,
					schemes: [],
					lockedCount: 0,
					lockedHeldBack: 0,
				},
				cadNameGate: {
					checked: false,
					incompleteReview: false,
					meetsMinNameRule: null,
					rawProbe: null,
				},
				employmentTenures: {
					considered: 0,
					updated: 0,
					skipped: 0,
					failed: 0,
					queriesRun: 0,
				},
				summaryUpgraded: false,
			},
			error: 'Stopped by user',
		};
		try {
			saveStatusMetadata(profileId, cancelled);
		} catch {
			/* best-effort */
		}
		return cancelled;
	}

	updateOllamaActivity(activityId, {
		step: 'Selecting Ollama model',
		stepNumber: 1,
	});

	const status: AutoResearchStatus = {
		status: 'running',
		trigger: opts.trigger || 'update',
		startedAt: new Date().toISOString(),
		model: null,
		currentStep: 'Initializing auto-research pipeline',
		stepNumber: 1,
		totalSteps: 8,
		stages: {
			localValidation: {
				enrichValidatedSources: 0,
				duplicateAlignments: 0,
				rssEventsLinked: 0,
				rssFeedHits: 0,
			},
			apiLookup: {
				wikipedia: false,
				wikidataQid: null,
				propublica: false,
				fdicBankFind: false,
			},
			internetCrawl: {
				queriesRun: 0,
				urlsCrawled: 0,
				pdfsExtracted: 0,
				dataLayersFound: 0,
				milestonesAdded: 0,
				agentFallbackUsed: false,
			},
			entitiesDiscovered: {
				extracted: 0,
				matchedUpdated: 0,
				created: 0,
				skippedAmbiguous: 0,
				slugs: [],
			},
			identifiersFromModel: {
				extracted: 0,
				persisted: 0,
				heldBack: 0,
				schemes: [],
				lockedCount: 0,
				lockedHeldBack: 0,
			},
			cadNameGate: {
				checked: false,
				incompleteReview: false,
				meetsMinNameRule: null,
				rawProbe: null,
			},
			employmentTenures: {
				considered: 0,
				updated: 0,
				skipped: 0,
				failed: 0,
				queriesRun: 0,
			},
			summaryUpgraded: false,
		},
		error: null,
	};
	// Staging job: step spam stays off profiles.sqlite until promote/finish.
	let stagingJobId: string | null = null;
	let pipelineTrace: PipelineRunTrace | null = null;
	try {
		stagingJobId = startStagingJob({
			kind: 'auto_research',
			profileId,
			entitySlug: initialDetail?.profile?.slug || null,
			step: 'Selecting Ollama model',
			metrics: { hint: STAGING_BATCH_OLLAMA_HINT, trigger: opts.trigger || 'update' },
		});
		if (stagingJobId && initialDetail?.profile?.slug) {
			const meta = (initialDetail.profile.metadata || {}) as Record<string, unknown>;
			pipelineTrace = new PipelineRunTrace({
				runId: stagingJobId,
				slug: initialDetail.profile.slug,
				profileType: initialDetail.profile.profileType,
				schemaVersion: '9',
				anchors: {
					finra_crd:
						typeof meta.finraCrd === 'string' || typeof meta.finraCrd === 'number'
							? String(meta.finraCrd)
							: typeof meta.crd === 'string' || typeof meta.crd === 'number'
								? String(meta.crd)
								: null,
					sec_cik:
						typeof meta.secCik === 'string' || typeof meta.secCik === 'number'
							? String(meta.secCik)
							: typeof meta.cik === 'string' || typeof meta.cik === 'number'
								? String(meta.cik)
								: null,
				},
				summary: `Auto-research spine · ${initialDetail.profile.name}`,
			});
		}
	} catch {
		stagingJobId = null;
		pipelineTrace = null;
	}
	// Capture Stop generation so status-strip Stop aborts this run between stages.
	const startedAtStopGeneration = getResearchStopGeneration();
	/** Open fork span ids so post-await receipts can attach tool_calls / timing. */
	const traceForks: {
		crawlFanOutId: string | null;
		synthLlmId: string | null;
		synthStartedAt: number | null;
		factCheckModel: string | null;
	} = {
		crawlFanOutId: null,
		synthLlmId: null,
		synthStartedAt: null,
		factCheckModel: null,
	};
	const emitFanOut = (opts: {
		summary: string;
		provider: string;
		toolCalls?: PipelineToolCall[] | null;
		ioWaitMs?: number | null;
		status?: 'ok' | 'error' | 'blocked' | 'running';
		roleChip?: string | null;
		gateVerdict?: string | null;
	}): string | null => {
		if (!pipelineTrace) return null;
		try {
			const id = pipelineTrace.fanOut({
				summary: opts.summary,
				provider: opts.provider,
				toolCalls: opts.toolCalls,
				ioWaitMs: opts.ioWaitMs,
				status: opts.status || 'ok',
				roleChip: opts.roleChip || opts.provider,
			});
			if (opts.gateVerdict && opts.status !== 'running') {
				endPipelineSpan(id, {
					status: opts.status || 'ok',
					summary: opts.summary,
					toolCalls: opts.toolCalls,
					ioWaitMs: opts.ioWaitMs,
					gateVerdict: opts.gateVerdict,
				});
			}
			return id;
		} catch {
			return null;
		}
	};
	const setStep = (stepNumber: number, stepLabel: string, model?: string | null) => {
		if (isResearchStopGenerationStale(startedAtStopGeneration)) {
			throw new ResearchStopAbortError();
		}
		if (stagingJobId && isStagingJobCancelRequested(stagingJobId)) {
			throw new ResearchStopAbortError('Stopped from Pipeline telemetry');
		}
		status.stepNumber = stepNumber;
		status.totalSteps = 8;
		status.currentStep = stepLabel;
		if (model !== undefined) status.model = model;
		updateOllamaActivity(activityId, {
			step: stepLabel,
			stepNumber,
			totalSteps: 8,
			...(model !== undefined ? { model } : {}),
		});
		// Mid-step: staging only (SoR chip updated at start/finish/fail).
		if (stagingJobId) {
			updateStagingJob(stagingJobId, {
				status: 'running',
				step: `${stepNumber}/${8} ${stepLabel}`,
				metrics: {
					stepNumber,
					model: status.model,
					stages: status.stages,
				},
				mergeMetrics: true,
			});
		}
		if (pipelineTrace) {
			try {
				const stage = stageForAutoResearchStep(stepNumber);
				if (stepNumber === 1) {
					pipelineTrace.orchestrate({
						kind: 'route',
						summary: stepLabel,
						model: model ?? status.model,
					});
					pipelineTrace.enterStage('orchestrate', {
						summary: `1/8 ${stepLabel}`,
						lane: 'spine',
						roleChip: 'route',
					});
				} else if (stepNumber === 5) {
					pipelineTrace.enterStage(stage, {
						summary: `${stepNumber}/8 ${stepLabel}`,
						model: status.model,
						lane: 'spine',
						roleChip: 'spine',
					});
					if (status.model) {
						traceForks.synthLlmId = pipelineTrace.llmFork({
							model: status.model,
							summary: `${status.model} [tool-loop / synthesize]`,
							roleChip: 'tool-loop',
						});
						traceForks.synthStartedAt = Date.now();
					}
				} else if (stepNumber === 4) {
					pipelineTrace.enterStage(stage, {
						summary: `${stepNumber}/8 ${stepLabel}`,
						model: status.model,
						lane: 'spine',
						roleChip: 'spine',
					});
					traceForks.crawlFanOutId = pipelineTrace.fanOut({
						summary: 'SearXNG / fetch_url mesh (in flight)',
						provider: 'searxng',
						roleChip: 'searxng',
						status: 'running',
					});
				} else {
					pipelineTrace.enterStage(stage, {
						summary: `${stepNumber}/8 ${stepLabel}`,
						model: status.model,
						lane: 'spine',
						roleChip: 'spine',
					});
				}
			} catch {
				/* telemetry must not break research */
			}
		}
	};

	saveStatusMetadata(profileId, status);

	try {
		let detail = initialDetail || getProfileDetail(profileId);
		if (!detail) {
			status.status = 'failed';
			status.error = 'Profile not found';
			status.finishedAt = new Date().toISOString();
			saveStatusMetadata(profileId, status);
			if (stagingJobId) {
				finishStagingJob(stagingJobId, { status: 'failed', error: status.error, step: 'not_found' });
			}
			return status;
		}

		// Curated cures stamp summaryLocked / ollamaEnrichSkip so Ollama auto-research
		// does not rewrite locked Thai SEC / ownership facts (unless force=true).
		const lockMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const truthy = (v: unknown) => v === true || v === 1 || v === 'true' || v === '1';
		if (
			!opts.force &&
			(truthy(lockMeta.summaryLocked) ||
				truthy(lockMeta.ollamaEnrichSkip) ||
				truthy(lockMeta.researchFillAllSkip))
		) {
			status.status = 'skipped';
			status.currentStep = 'Skipped — curated summary / ollamaEnrichSkip';
			status.finishedAt = new Date().toISOString();
			status.error = null;
			saveStatusMetadata(profileId, status);
			if (stagingJobId) {
				finishStagingJob(stagingJobId, {
					status: 'skipped',
					step: status.currentStep,
					metrics: { reason: 'curated_skip' },
				});
			}
			if (pipelineTrace) {
				try {
					pipelineTrace.complete({
						status: 'ok',
						summary: 'Skipped — curated lock',
						promoteSummary: 'No promote (ollamaEnrichSkip / summaryLocked)',
						diff: { auto_research: { before: 'queued', after: 'skipped' } },
					});
				} catch {
					/* ignore */
				}
			}
			return status;
		}

		// 1. Resolve "auto" Ollama model using existing orchestrator
		setStep(1, 'Selecting Ollama model');
		const tags = await ollamaTags();
		const route = await routeResearchModel({
			question: `Research and extract dated milestones and named entities for ${detail.profile.name}`,
			availableModels: tags.models,
		});
		const autoModel = route.model;
		status.model = autoModel;
		traceForks.factCheckModel = route.factCheckModel || null;
		if (pipelineTrace) {
			try {
				const routeReason = String(route.reason || '');
				pipelineTrace.orchestrate({
					kind: 'route',
					summary: `Selected ${autoModel}`,
					model: autoModel,
					meta: {
						routeReason: routeReason || null,
						pipeline: route.pipeline || 'single',
						factCheckModel: route.factCheckModel || null,
						routerModel: route.routerModel || null,
					},
				});
				const escalateHint =
					route.pipeline === 'multi' ||
					/escalat|deepseek|reason|heavy|spill|phi4-reasoning|qwen3\.8/i.test(routeReason);
				if (escalateHint) {
					pipelineTrace.orchestrate({
						kind: 'escalate',
						summary: routeReason || `pipeline=${route.pipeline}`,
						model: autoModel,
						gatePin: 'RESEARCH_HEAVY_REASON_AUTO',
						meta: { pipeline: route.pipeline },
					});
				}
				if (route.factCheckModel) {
					pipelineTrace.orchestrate({
						kind: 'gate',
						summary: `Armed ${route.factCheckModel}`,
						model: route.factCheckModel,
						gatePin: 'bespoke-minicheck',
						gateVerdict: 'armed',
					});
				}
			} catch {
				/* ignore */
			}
		}

		// 2. Stage 1 — Local validation checks (built-in enrichProfile + DB duplicate/RSS cross-checks)
		// CAD / IMPACT: flip LAST FIRST → First Last, drop people-finder URLs, materialize parcel land_records.
		try {
			const parcelHydrate = hydrateParcelIdentityAndDeeds(detail);
			if (
				parcelHydrate.nameFlipped ||
				parcelHydrate.landRecordsWritten > 0 ||
				parcelHydrate.peopleFinderUrlsRemoved > 0
			) {
				updateOllamaActivity(activityId, {
					step:
						parcelHydrate.nameFlipped
							? `Name order · ${parcelHydrate.previousName} → ${parcelHydrate.canonicalName}`
							: `Parcels · ${parcelHydrate.landRecordsWritten} land_records · dropped ${parcelHydrate.peopleFinderUrlsRemoved} people-finder URLs`,
					stepNumber: 2,
					totalSteps: 8,
				});
				const refreshed = getProfileDetail(profileId);
				if (refreshed) detail = refreshed;
			}
		} catch {
			/* non-fatal */
		}
		setStep(2, 'Local validation, deeds & RSS cross-checks', autoModel);

		if (!opts.skipLocalEnrich) {
			try {
				const enrichReport = await enrichProfile(profileId, {
					includeWikipedia: true,
					includeBrokercheck: true,
					includeKnowledge: true,
					includeBryanUcc: false,
					includeFreeOrgEnrich: true,
				});
				status.stages.localValidation.enrichValidatedSources = enrichReport?.validatedSources ?? 0;
			} catch {
				/* continue even if one local source errors */
			}
		}

		detail = getProfileDetail(profileId) || detail;
		const localCross = runLocalDbCrossChecks(detail);
		status.stages.localValidation.duplicateAlignments = localCross.duplicateAlignments;
		status.stages.localValidation.rssEventsLinked = localCross.rssEventsLinked;
		status.stages.localValidation.alignmentProposed = localCross.alignmentProposed;
		status.stages.localValidation.sharedAffiliation = localCross.sharedAffiliation;
		status.stages.localValidation.graphCorroborated = localCross.graphCorroborated;
		status.stages.localValidation.softSharedHubLinks = localCross.softSharedHubLinks;

		const rssStateHits = checkLocalRssStateFiles(detail.profile.name);
		status.stages.localValidation.rssFeedHits = rssStateHits.length;

		const alignBits = [
			localCross.alignmentProposed ? `${localCross.alignmentProposed} proposed` : null,
			localCross.sharedAffiliation ? `${localCross.sharedAffiliation} shared-hub` : null,
			localCross.graphCorroborated ? `${localCross.graphCorroborated} graph-corroborated` : null,
			localCross.softSharedHubLinks ? `${localCross.softSharedHubLinks} soft hub links` : null,
		].filter(Boolean);
		setStep(
			2,
			alignBits.length
				? `Local validation · ${alignBits.join(' · ')}`
				: 'Local validation, deeds & RSS cross-checks',
			autoModel,
		);

		emitFanOut({
			summary: `Local SQLite / Redis CRD + duplicate alignments${alignBits.length ? ` · ${alignBits.join(' · ')}` : ''}`,
			provider: 'redis_sqlite',
			status: 'ok',
			roleChip: 'local',
			toolCalls: [
				{
					tool: 'enrichProfile+runLocalDbCrossChecks',
					provider: 'profiles.sqlite',
					ok: true,
					cache: 'hit',
					rows:
						(status.stages.localValidation.duplicateAlignments || 0) +
						(status.stages.localValidation.rssEventsLinked || 0) +
						(status.stages.localValidation.alignmentProposed || 0),
				},
			],
		});
		emitFanOut({
			summary: `Local RSS state hits · ${rssStateHits.length}`,
			provider: 'rss_local',
			status: rssStateHits.length ? 'ok' : 'blocked',
			roleChip: 'rss',
			toolCalls: [
				{
					tool: 'checkLocalRssStateFiles',
					provider: 'rss',
					ok: true,
					cache: 'hit',
					rows: rssStateHits.length,
				},
			],
		});

		// 2b. CAD / tax-roll minimum-name gate — stamp incomplete_review before synthesis / entity mint.
		detail = getProfileDetail(profileId) || detail;
		const cadGate = applyCadOwnerIncompleteReviewGate(profileId, detail);
		status.stages.cadNameGate = cadGate;
		if (cadGate.checked) {
			detail = getProfileDetail(profileId) || detail;
			emitFanOut({
				summary: cadGate.incompleteReview
					? `CAD name gate · incomplete_review (${(cadGate.rawProbe || '').slice(0, 48)})`
					: `CAD name gate · ok (meets min name rule)`,
				provider: 'profiles.sqlite',
				status: cadGate.incompleteReview ? 'blocked' : 'ok',
				roleChip: 'cad-name',
			});
		}

		// 3. Stage 2 — External & Local Offline Wikipedia / Wikidata / ProPublica APIs
		setStep(3, 'Looking up Wikipedia, Wikidata, ProPublica & TX SOS', autoModel);
		const finraCrdForWiki = profileFinraCrd(detail);
		let wikiHit = await lookupVerifiedWikipediaForProfile(detail);
		if (!wikiHit) {
			try {
				// Skip open Wikipedia date-resolver name search for FINRA CRD people — same-name
				// notables (e.g. Chris Roberts the game designer vs CRD #5779828) cause false merges.
				// Also skip for CAD/staging/thin name stubs (famous homonym attach).
				const allowWikiDateResolve = !(
					(finraCrdForWiki && detail.profile.profileType === 'person') ||
					isNameCollisionSensitivePerson(detail)
				);
				const dateHit = await resolveEntityStartEndDates({
					name: detail.profile.name,
					profileType: detail.profile.profileType,
					summary: detail.profile.summary,
					existingQid: detail.identifiers.find((i) => i.scheme === 'wikidata')?.value || null,
					existingWikiUrl:
						detail.identifiers.find((i) => i.scheme === 'url' && /wikipedia\.org/i.test(i.value))?.value || null,
					allowWebLookup: allowWikiDateResolve,
				});
				if (dateHit.wikiTitle && dateHit.wikiExtract) {
					const candidate: WikiHit = {
						title: dateHit.wikiTitle,
						url: dateHit.wikiUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(dateHit.wikiTitle.replace(/ /g, '_'))}`,
						qid: dateHit.qid,
						extract: dateHit.wikiExtract,
						inception: dateHit.startDate,
						dissolved: dateHit.endDate,
					};
					if (wikipediaCompatibleWithFinraCrd(candidate, finraCrdForWiki)) {
						const earlyEra = buildProfileEraWindow({
							profileType: detail.profile.profileType,
							startDate: detail.profile.startDate,
							endDate: detail.profile.endDate,
							summary: detail.profile.summary,
							metadata: (detail.profile.metadata || {}) as Record<string, unknown>,
						});
						const wikiEra = evidenceIncompatibleWithProfileEra(
							earlyEra,
							`${candidate.title}\n${candidate.extract || ''}\n${candidate.inception || ''}\n${candidate.dissolved || ''}`,
							{ profileType: detail.profile.profileType },
						);
						if (!wikiEra.incompatible) {
							wikiHit = candidate;
						}
					}
				} else if (dateHit.startDate || dateHit.endDate) {
					if (!detail.profile.startDate && dateHit.startDate) {
						updateProfileFields(profileId, { startDate: dateHit.startDate });
					}
					if (!detail.profile.endDate && dateHit.endDate) {
						updateProfileFields(profileId, { endDate: dateHit.endDate });
					}
				}
			} catch {
				/* non-fatal */
			}
		}
		// Persons: never attach Wikipedia/Wikidata on bare name alone — famous-homonym trap.
		// Require an existing hard registry ID on this card, or skip until post-synth certainty.
		const personWikiAttachOk =
			detail.profile.profileType !== 'person' ||
			detail.identifiers.some((i) =>
				/^(?:finra_crd|sec_cik|irs_ein|orcid|lei|nmls|ok_sos_file|tx_sos_file|tx_taxpayer)$/i.test(
					String(i.scheme || ''),
				),
			);
		if (wikiHit && personWikiAttachOk) {
			status.stages.apiLookup.wikipedia = true;
			status.stages.apiLookup.wikidataQid = wikiHit.qid;
			if (wikiHit.qid && !detail.identifiers.some((i) => i.scheme === 'wikidata')) {
				addIdentifier({ profileId, scheme: 'wikidata', value: wikiHit.qid, sourceCorpus: PIPELINE_CORPUS });
			}
			if (!detail.identifiers.some((i) => i.scheme === 'url' && /wikipedia\.org/i.test(i.value))) {
				addIdentifier({ profileId, scheme: 'url', value: wikiHit.url, sourceCorpus: PIPELINE_CORPUS });
			}
			if (!detail.profile.startDate && wikiHit.inception) {
				const normStart = normalizeIsoDate(wikiHit.inception).date;
				if (normStart) updateProfileFields(profileId, { startDate: normStart });
			}
			if (!detail.profile.endDate && wikiHit.dissolved) {
				const normEnd = normalizeIsoDate(wikiHit.dissolved).date;
				if (normEnd) updateProfileFields(profileId, { endDate: normEnd });
			}
		}

		// Extract explicit strong IDs (EIN, CIK, FDIC/RSSD/LEI/OCC) & street addresses from the profile's own summary
		// BEFORE internet crawl so Sources & Identifiers chips exist for name+ID SearXNG queries.
		extractStrongIdsAndAddressesFromSummary(detail);
		detail = getProfileDetail(profileId) || detail;

		const pp = await lookupProPublica(detail);
		if (pp) status.stages.apiLookup.propublica = true;

		// Query official Texas Comptroller / SOS Open Data for verified TX SOS File #, Taxpayer #, charter date, and HQ address
		let txSosHit: Awaited<ReturnType<typeof lookupTexasComptrollerEntity>> = null;
		if (
			detail.profile.profileType === 'firm' ||
			detail.profile.profileType === 'nonprofit' ||
			detail.profile.profileType === 'education' ||
			detail.profile.profileType === 'medical_hospital'
		) {
			txSosHit = await lookupTexasComptrollerEntity(detail.profile.name);
			if (txSosHit) {
				if (txSosHit.sosFileNumber && !detail.identifiers.some((i) => i.scheme === 'tx_sos_file')) {
					addIdentifier({ profileId, scheme: 'tx_sos_file', value: txSosHit.sosFileNumber, sourceCorpus: 'texas-comptroller' });
				}
				if (txSosHit.taxpayerNumber && !detail.identifiers.some((i) => i.scheme === 'tx_taxpayer')) {
					addIdentifier({ profileId, scheme: 'tx_taxpayer', value: txSosHit.taxpayerNumber, sourceCorpus: 'texas-comptroller' });
				}
				if (!detail.profile.startDate && txSosHit.startDate) {
					updateProfileFields(profileId, { startDate: txSosHit.startDate });
				}
				if (!detail.profile.endDate && txSosHit.endDate) {
					updateProfileFields(profileId, { endDate: txSosHit.endDate });
				}
				if (txSosHit.address && detail.locations.length === 0) {
					addLocation({
						profileId,
						raw: txSosHit.address,
						city: txSosHit.city || null,
						state: txSosHit.state || null,
						country: 'US',
						role: 'hq',
						confirmed: true,
						sourceCorpus: 'texas-comptroller',
					});
				}
			}
		}

		// FDIC BankFind — establish CERT / RSSD / LEI / UNINUM / HoldCo RSSD + BankFind URL
		// before crawl so name+ID combo searches can run.
		let fdicHit: FdicInstitutionHit | null = null;
		if (detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit') {
			try {
				fdicHit = await lookupFdicInstitution(detail);
			} catch {
				fdicHit = null;
			}
			if (fdicHit) {
				status.stages.apiLookup.fdicBankFind = true;
				persistBankRegulatoryIdentifiers(
					detail,
					{
						fdicCert: fdicHit.cert,
						usRssd: fdicHit.fedRssd,
						lei: fdicHit.lei,
						fdicUninum: fdicHit.uninum,
						bankfindUrl: fdicHit.bankfindUrl,
					},
					'fdic-bankfind',
				);
				const metaPatch: Record<string, unknown> = {
					fdicCert: fdicHit.cert,
				};
				if (fdicHit.fedRssd) metaPatch.usRssd = fdicHit.fedRssd;
				if (fdicHit.lei) metaPatch.lei = fdicHit.lei;
				if (fdicHit.uninum) metaPatch.fdicUninum = fdicHit.uninum;
				if (fdicHit.rssdHcr) metaPatch.holdCoRssd = fdicHit.rssdHcr;
				if (fdicHit.nameHcr) metaPatch.holdCoName = fdicHit.nameHcr;
				if (fdicHit.charterAgent) metaPatch.fdicCharterAgent = fdicHit.charterAgent;
				if (fdicHit.bankClass) metaPatch.fdicBankClass = fdicHit.bankClass;
				if (fdicHit.webaddr) metaPatch.website = fdicHit.webaddr;
				updateProfileFields(profileId, { metadata: metaPatch });
				if (!detail.profile.startDate && fdicHit.established) {
					updateProfileFields(profileId, { startDate: fdicHit.established });
				}
				if (fdicHit.address && detail.locations.length === 0) {
					const raw = [fdicHit.address, fdicHit.city, fdicHit.state, fdicHit.zip]
						.filter(Boolean)
						.join(', ');
					addLocation({
						profileId,
						raw,
						city: fdicHit.city,
						county: fdicHit.county,
						state: fdicHit.state,
						country: 'US',
						role: 'hq',
						confirmed: true,
						sourceCorpus: 'fdic-bankfind',
					});
				}
				if (fdicHit.webaddr) {
					const host = fdicHit.webaddr.replace(/^https?:\/\//i, '').replace(/\/$/, '');
					const site = `https://${host}`;
					const already = detail.identifiers.some(
						(i) =>
							i.scheme === 'url' &&
							normalizeText(i.value).includes(normalizeText(host)),
					);
					if (!already) {
						addIdentifier({
							profileId,
							scheme: 'url',
							value: site,
							sourceCorpus: 'fdic-bankfind',
						});
					}
				}
			}
		}

		emitFanOut({
			summary: wikiHit
				? `Wikipedia · ${wikiHit.title}${wikiHit.qid ? ` · ${wikiHit.qid}` : ''}`
				: 'Wikipedia / Wikidata · miss',
			provider: 'wikipedia',
			status: wikiHit ? 'ok' : 'blocked',
			roleChip: 'wikipedia',
			toolCalls: [
				{
					tool: 'lookupVerifiedWikipediaForProfile',
					provider: 'wikipedia',
					ok: Boolean(wikiHit),
					cache: wikiHit ? 'miss' : null,
					rows: wikiHit ? 1 : 0,
					url: wikiHit?.url,
				},
			],
		});
		emitFanOut({
			summary: pp ? `ProPublica · ${pp.name}` : 'ProPublica · miss',
			provider: 'propublica',
			status: pp ? 'ok' : 'blocked',
			roleChip: 'propublica',
			toolCalls: [
				{
					tool: 'lookupProPublica',
					provider: 'propublica',
					url: pp?.url,
					ok: Boolean(pp),
					cache: 'miss',
					rows: pp ? 1 : 0,
				},
			],
		});
		emitFanOut({
			summary: txSosHit
				? `TX SOS · ${txSosHit.sosFileNumber || txSosHit.taxpayerNumber || 'hit'}`
				: 'TX Comptroller / SOS · skip/miss',
			provider: 'tx_sos',
			status: txSosHit ? 'ok' : 'blocked',
			roleChip: 'tx_sos',
			toolCalls: [
				{
					tool: 'lookupTexasComptrollerEntity',
					provider: 'tx_sos',
					ok: Boolean(txSosHit),
					cache: 'miss',
					rows: txSosHit ? 1 : 0,
				},
			],
		});
		emitFanOut({
			summary: fdicHit
				? `FDIC BankFind · CERT ${fdicHit.cert || '—'}`
				: 'FDIC BankFind · skip/miss',
			provider: 'fdic',
			status: fdicHit ? 'ok' : 'blocked',
			roleChip: 'fdic',
			toolCalls: [
				{
					tool: 'lookupFdicInstitution',
					provider: 'fdic',
					ok: Boolean(fdicHit),
					cache: 'miss',
					rows: fdicHit ? 1 : 0,
				},
			],
		});

		// 3b. Gather local county deeds (existing land_records timeline + FTS cross-check across recorder aliases)
		detail = getProfileDetail(profileId) || detail;
		const localDeeds = gatherLocalDeedsForProfile(detail);
		emitFanOut({
			summary: `Local land_records / deeds · ${localDeeds.length}`,
			provider: 'deeds',
			status: localDeeds.length ? 'ok' : 'blocked',
			roleChip: 'deeds',
			toolCalls: [
				{
					tool: 'gatherLocalDeedsForProfile',
					provider: 'land_records',
					ok: true,
					cache: 'hit',
					rows: localDeeds.length,
				},
			],
		});

		// 3b2. Brand-new / empty-deed external corpora + OKCR (does not replace 3b).
		try {
			setStep(3, 'External deeds · brand-new region / empty place hook', autoModel);
			const extDeeds = await hydrateExternalDeedsForBrandNew(detail, {
				localDeedCount: localDeeds.length,
			});
			status.stages.externalDeeds = {
				ran: extDeeds.ran,
				brandNew: extDeeds.brandNew,
				reason: extDeeds.reason,
				hits: extDeeds.hits,
				written: extDeeds.written,
				skipped: extDeeds.skipped,
				sources: extDeeds.sources,
				countiesTried: extDeeds.countiesTried,
				errors: extDeeds.errors,
			};
			emitFanOut({
				summary: extDeeds.ran
					? `External deeds · ${extDeeds.hits} hits · wrote ${extDeeds.written} (${extDeeds.reason})`
					: `External deeds · skip (${extDeeds.reason})`,
				provider: 'deeds',
				status: extDeeds.written > 0 ? 'ok' : 'blocked',
				roleChip: 'ext-deeds',
				toolCalls: [
					{
						tool: 'hydrateExternalDeedsForBrandNew',
						provider: 'external_deeds',
						ok: extDeeds.errors.length === 0 || extDeeds.written > 0,
						cache: 'miss',
						rows: extDeeds.written,
					},
				],
			});
			if (extDeeds.written > 0) {
				detail = getProfileDetail(profileId) || detail;
			}
		} catch (e: unknown) {
			status.stages.externalDeeds = {
				ran: true,
				brandNew: false,
				reason: 'error',
				hits: 0,
				written: 0,
				skipped: 0,
				sources: [],
				countiesTried: [],
				errors: [e instanceof Error ? e.message : String(e)],
			};
		}

		// 3c. Two-speed entity profiling (fast seeds → deep Ollama JSON) before broad crawl.
		// Decouples SearX discovery from LLM extract (Crawl4AI / ScrapeGraph pattern on local stack).
		const twoSpeedMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const skipTwoSpeed =
			twoSpeedMeta.twoSpeedHold === true ||
			twoSpeedMeta.step4CrawlHold === true ||
			(twoSpeedMeta.highNameCollisionRisk === true && twoSpeedMeta.thinStub === true);
		if (envTwoSpeedOnHydrate() && !skipTwoSpeed) {
			// Hydrate default = seed (seconds). Set AUTO_RESEARCH_TWO_SPEED_STAGE=both|deep for Ollama merge.
			const stageRaw = String(process.env.AUTO_RESEARCH_TWO_SPEED_STAGE || 'seed')
				.trim()
				.toLowerCase();
			const twoSpeedStage: 'seed' | 'deep' | 'both' =
				stageRaw === 'both' ? 'both' : stageRaw === 'deep' ? 'deep' : 'seed';
			setStep(
				3,
				twoSpeedStage === 'seed'
					? 'Two-speed Stage 1 · fast ID/address seeds (no Ollama)'
					: 'Two-speed · fast seeds + deep fetch/Ollama JSON',
				autoModel,
			);
			try {
				const ts = await runTwoSpeedEntityProfile(detail.profile.slug || profileId, {
					stage: twoSpeedStage,
					model: autoModel,
					dryRun: false,
					commitConfirmed: true,
					deepFetchLimit: Math.max(
						2,
						Math.min(8, Number(process.env.AUTO_RESEARCH_TWO_SPEED_FETCH || 5) || 5),
					),
				});
				status.stages.twoSpeed = {
					ran: true,
					ok: ts.ok,
					stage: ts.stage,
					seedCount: ts.seed?.scored?.length || 0,
					deepPassed: ts.deep?.passedToOllama || 0,
					committed: ts.deep?.committed?.length || 0,
					durationMs: ts.durationMs,
					error: ts.error || null,
				};
				emitFanOut({
					summary: `Two-speed profile · seeds=${status.stages.twoSpeed.seedCount} deep=${status.stages.twoSpeed.deepPassed} committed=${status.stages.twoSpeed.committed}`,
					provider: 'two_speed',
					status: ts.ok ? 'ok' : 'error',
					roleChip: 'two-speed',
					toolCalls: [
						{
							tool: 'runTwoSpeedEntityProfile',
							provider: 'id_first',
							ok: ts.ok,
							cache: 'miss',
							rows: status.stages.twoSpeed.seedCount,
							durationMs: ts.durationMs,
						},
					],
				});
				detail = getProfileDetail(profileId) || detail;
			} catch (e: unknown) {
				status.stages.twoSpeed = {
					ran: true,
					ok: false,
					stage: twoSpeedStage,
					seedCount: 0,
					deepPassed: 0,
					committed: 0,
					durationMs: 0,
					error: e instanceof Error ? e.message : String(e),
				};
			}
		} else {
			status.stages.twoSpeed = {
				ran: false,
				ok: true,
				stage: 'skipped',
				seedCount: 0,
				deepPassed: 0,
				committed: 0,
				durationMs: 0,
				error: skipTwoSpeed ? 'skipped_collision_or_hold' : 'disabled',
			};
		}

		// 4. Stage 3 — New Internet Crawl for websites, PDFs, and data layers (person/deed-aware when applicable)
		// Runs AFTER Sources & Identifiers so SearXNG can combine name + FDIC/RSSD/LEI/CRD/…
		// High-collision thin stubs (e.g. blank-headline LinkedIn roster) may set step4CrawlHold
		// to skip bare-name DFW/obituary crawls until a secondary anchor exists.
		const crawlHoldMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
		const step4CrawlHold =
			crawlHoldMeta.step4CrawlHold === true ||
			(crawlHoldMeta.highNameCollisionRisk === true &&
				crawlHoldMeta.thinStub === true &&
				(!crawlHoldMeta.headlineSoft ||
					String(crawlHoldMeta.headlineSoft).trim() === '' ||
					String(crawlHoldMeta.headlineSoft).trim() === '--') &&
				!(Array.isArray(crawlHoldMeta.step4QuerySeeds) && crawlHoldMeta.step4QuerySeeds.length > 0));
		let crawl: Awaited<ReturnType<typeof crawlInternetForProfile>>;
		const crawlStartedAt = Date.now();
		if (step4CrawlHold) {
			setStep(4, 'Step 4 crawl held (high-collision / no disambiguator)', autoModel);
			crawl = {
				queriesRun: 0,
				resources: [],
				pdfsExtracted: 0,
				dataLayersFound: 0,
				searchSnippets: [],
			};
			try {
				updateProfileFields(profileId, {
					metadata: {
						step4CrawlHeldAt: new Date().toISOString(),
						step4CrawlHoldReason:
							String(crawlHoldMeta.step4CrawlGuard || '').trim() ||
							'high_collision_thin_stub_no_headline_or_seeds',
					},
				});
			} catch {
				/* non-fatal */
			}
		} else {
			setStep(4, 'Crawling websites, PDFs & public data layers', autoModel);
			crawl = await crawlInternetForProfile(detail, localDeeds, {
				onProgress: (info) => {
					const label = info.detail || info.phase;
					status.currentStep = label;
					updateOllamaActivity(activityId, {
						step: label,
						stepNumber: 4,
						totalSteps: 8,
					});
				},
			});
			{
				const hostOf = (url: string) => {
					try {
						return new URL(url).hostname.replace(/^www\./i, '');
					} catch {
						return '';
					}
				};
				const hosts = [
					...new Set((crawl.resources || []).map((r) => hostOf(r.url)).filter(Boolean)),
				].slice(0, 10);
				const crawlLabel =
					hosts.length > 0
						? `Crawled ${crawl.resources.length} · ${hosts.join(', ')}`
						: `Crawled ${crawl.resources.length} url(s) · ${crawl.queriesRun} SearX`;
				setStep(4, crawlLabel, autoModel);
			}
		}
		status.stages.internetCrawl.queriesRun = crawl.queriesRun;
		status.stages.internetCrawl.urlsCrawled = crawl.resources.length;
		status.stages.internetCrawl.pdfsExtracted = crawl.pdfsExtracted;
		status.stages.internetCrawl.dataLayersFound = crawl.dataLayersFound;
		status.stages.internetCrawl.keptUrls = crawl.resources
			.map((r) => r.url)
			.filter(Boolean)
			.slice(0, 12);
		// Persist non-wiki crawl URLs into Sources only when identity is not a thin person stub.
		// Person multi-match / deed-party stubs must not collect same-name website chips before synth.
		const crawlMetaNow = (detail.profile.metadata || {}) as Record<string, unknown>;
		const deferPersonSoftUrls =
			detail.profile.profileType === 'person' &&
			(crawlMetaNow.thinStub === true ||
				crawlMetaNow.stagingStub === true ||
				crawlMetaNow.entityKind === 'person_staging' ||
				crawlMetaNow.evidenceStatus === 'needs_disambiguation' ||
				crawlMetaNow.RequireBeforeEdge === true ||
				String(detail.profile.summary || '').length < 600);
		if (!deferPersonSoftUrls) {
			for (const r of crawl.resources) {
				const u = String(r.url || '').trim();
				if (!u || /wikipedia\.org|wikidata\.org/i.test(u)) continue;
				if (isNoiseCrawlUrl(u, detail.profile.name)) continue;
				try {
					addIdentifier({
						profileId,
						scheme: 'url',
						value: u,
						sourceCorpus: PIPELINE_CORPUS,
					});
				} catch {
					/* collision / guard */
				}
			}
		}
		{
			const crawlMs = Math.max(0, Date.now() - crawlStartedAt);
			const crawlTools: PipelineToolCall[] = [
				{
					tool: 'searxng_query_batch',
					provider: 'searxng',
					ok: crawl.queriesRun > 0,
					cache: 'miss',
					rows: crawl.queriesRun,
					durationMs: crawlMs,
				},
				{
					tool: 'fetch_url',
					provider: 'fetch_mesh',
					ok: crawl.resources.length > 0,
					cache: 'miss',
					rows: crawl.resources.length,
					durationMs: crawlMs,
				},
			];
			if (traceForks.crawlFanOutId) {
				try {
					endPipelineSpan(traceForks.crawlFanOutId, {
						status: crawl.resources.length || crawl.searchSnippets.length ? 'ok' : 'blocked',
						summary: `SearXNG ${crawl.queriesRun}q · ${crawl.resources.length} urls · ${crawl.pdfsExtracted} pdf · ${crawl.dataLayersFound} layers`,
						ioWaitMs: crawlMs,
						toolCalls: crawlTools,
					});
				} catch {
					/* ignore */
				}
				traceForks.crawlFanOutId = null;
			}
			// Per-resource sample (cap) so the inspector shows concrete URLs.
			for (const r of crawl.resources.slice(0, 6)) {
				emitFanOut({
					summary: `${r.kind || 'page'} · ${(r.title || r.url || '').slice(0, 72)}`,
					provider: /brokercheck|finra/i.test(String(r.url || ''))
						? 'brokercheck'
						: /sec\.gov|edgar/i.test(String(r.url || ''))
							? 'sec_edgar'
							: /kiwix|wikipedia/i.test(String(r.url || ''))
								? 'kiwix'
								: 'fetch_url',
					status: 'ok',
					ioWaitMs: null,
					toolCalls: [
						{
							tool: 'fetch_url',
							provider: 'fetch_mesh',
							url: r.url,
							ok: true,
							cache: 'miss',
							rows: 1,
						},
					],
				});
			}
		}

		// Assemble grounded evidence bundle for Ollama "auto" extraction
		const curDetail = getProfileDetail(profileId) || detail;
		detail = curDetail;
		const bundleParts: string[] = [
			`Profile Name: ${curDetail.profile.name}`,
			`Profile Type: ${curDetail.profile.profileType}`,
		];
		if (curDetail.profile.startDate) bundleParts.push(`Start Date: ${curDetail.profile.startDate}`);
		if (curDetail.profile.endDate) bundleParts.push(`End Date: ${curDetail.profile.endDate}`);
		const visibleAliases = (curDetail.aliases || [])
			.filter((a) => a.aliasKind !== 'slug' && a.alias.toLowerCase() !== curDetail.profile.name.toLowerCase())
			.map((a) => `${a.alias} (${a.aliasKind})`);
		if (visibleAliases.length) {
			bundleParts.push(`Known Aliases / County Recorder Variants: ${visibleAliases.slice(0, 12).join('; ')}`);
		}
		if (curDetail.profile.summary.trim()) {
			// Lead-only: feeding the full lead+## Timeline+### Sources block causes Ollama to
			// echo those headers into milestone claims (recursive contamination).
			const leadOnly = extractLeadOnlyForEvidence(curDetail.profile.summary, 4000);
			if (leadOnly) {
				bundleParts.push(`Current Profile Summary (lead only):\n${leadOnly}`);
			}
		}
		if (txSosHit) {
			bundleParts.push(
				`Texas Comptroller / SOS: ${txSosHit.taxpayerName} · SOS File ${txSosHit.sosFileNumber || 'n/a'} · Taxpayer ${txSosHit.taxpayerNumber || 'n/a'} · Charter ${txSosHit.startDate || 'n/a'} · Address ${txSosHit.address || 'n/a'}`,
			);
		}
		if (fdicHit) {
			bundleParts.push(`FDIC BankFind: ${formatFdicHitForEvidence(fdicHit)}`);
		}
		const lockedIdentifiers = collectLockedIdentifiers(curDetail);
		if (lockedIdentifiers.length) {
			bundleParts.push(
				`LOCKED IDENTIFIERS (authoritative · Steps 2–3 · DO NOT omit, alter, or contradict — copy verbatim into identifiers[] when citing; never invent replacements):\n${lockedIdentifiers
					.map((l) => `- ${l.scheme}: ${l.value}`)
					.join('\n')}`,
			);
		}
		const idLines = (curDetail.identifiers || [])
			.filter((i) => i.scheme !== 'url' || /banks\.data\.fdic\.gov|fdic\.gov/i.test(i.value))
			.slice(0, 16)
			.map((i) => `${i.scheme}: ${i.value}`);
		if (idLines.length) {
			bundleParts.push(`Sources & Identifiers:\n${idLines.map((l) => `- ${l}`).join('\n')}`);
		}
		if (parentBlocksHardEntityMint(curDetail)) {
			bundleParts.push(
				`INCOMPLETE_REVIEW / RequireBeforeEdge: display name fails First+Last or 2-initials+Last (or CAD roll is truncated). Do NOT invent kinship, peer people, or firm retypes. Soft CO_OWNER_WITH / ETAL fence only.`,
			);
		}
		if (curDetail.locations.length) {
			bundleParts.push(`Locations: ${curDetail.locations.slice(0, 8).map((l) => l.raw).join('; ')}`);
		}
		if (curDetail.links.length) {
			const linkLines = curDetail.links.slice(0, 12).map((l) => {
				const peer = l.fromProfileId === curDetail.profile.id ? l.toName : l.fromName;
				return `- ${l.relationType}: ${peer}${l.roleLabel ? ` (${l.roleLabel})` : ''}${l.evidenceNote ? ` — ${l.evidenceNote.slice(0, 180)}` : ''}`;
			});
			bundleParts.push(`Connected Profiles:\n${linkLines.join('\n')}`);
		}
		if (localDeeds.length) {
			const deedLines = localDeeds.slice(0, 18).map((d) => {
				const bp = d.book && d.pages ? `Book ${d.book}, Pages ${d.pages}` : '';
				const extra = [
					bp,
					d.legal ? `Raw Legal: ${d.legal}` : '',
					d.legalReadable && d.legalReadable !== d.legal ? `Translated Parcel: ${d.legalReadable}` : '',
					d.consideration ? `Consideration: ${d.consideration}` : '',
					d.mortgageAmount ? `Mortgage: ${d.mortgageAmount}` : '',
				]
					.filter(Boolean)
					.join(' | ');
				const place = d.county
					? /\bI-\d{4}-\d+\b/i.test(String(d.instrument || '')) || /oklahoma|bryan|murray|beckimer|marshall/i.test(String(d.county))
						? `Oklahoma · ${d.county}`
						: /dallas|denton|collin|tarrant|texas|publicsearch/i.test(String(d.county))
							? `Texas · ${d.county}`
							: d.county
					: 'County';
				return `- ${d.date || 'Undated'} | ${place} | ${d.docType} ${d.instrument} (${d.partyRole}) | Grantor: ${d.grantor} → Grantee: ${d.grantee}${extra ? ` | ${extra}` : ''}`;
			});
			bundleParts.push(
				`Recorded County Land Deeds (Verified from OKCountyRecords / PublicSearch / knowledge.sqlite — cite as "Oklahoma · County" or "Texas · County"):\n${deedLines.join('\n')}`,
			);
		}

		// OCC / CLO oil & minerals API probe — context for Ollama include/exclude of oil/geo.
		// Skip for TN IMPACT / out-of-OK CAMA densify cards (zero-hit prose polluted TN summaries).
		let okOilProbe: OkOilApiProbe | null = null;
		const metaForOil = (detail.profile.metadata || {}) as Record<string, unknown>;
		const locsForOil = detail.locations || [];
		const tnImpactOnly =
			metaForOil.tnImpactOwner === true ||
			String(metaForOil.curatedCorpus || '').startsWith('tn-') ||
			(locsForOil.length > 0 &&
				locsForOil.every((l) => String(l.state || '').toUpperCase() === 'TN') &&
				!locsForOil.some((l) => String(l.state || '').toUpperCase() === 'OK'));
		const shouldProbeOkOil =
			!tnImpactOnly &&
			(detail.profile.profileType === 'firm' ||
				detail.profile.profileType === 'person' ||
				detail.profile.profileType === 'structure');
		if (shouldProbeOkOil) {
			try {
				okOilProbe = await probeOkOilAndMineralsApi(detail.profile.name, {
					summary: detail.profile.summary || '',
					slug: detail.profile.slug,
					profileType: detail.profile.profileType,
				});
				// Only inject probe text when include=true — zero-hit blocks must stay metadata-only.
				if (okOilProbe.include) {
					bundleParts.push(formatOkOilProbeForOllama(okOilProbe));
				}
				try {
					const metaNow = (getProfileDetail(profileId)?.profile.metadata || {}) as Record<string, unknown>;
					updateProfileFields(
						profileId,
						{
							metadata: {
								...metaNow,
								okOilApiProbe: {
									include: okOilProbe.include,
									reason: okOilProbe.reason,
									operatorHits: okOilProbe.operatorHits.length,
									cloOwnerHits: okOilProbe.cloOwnerHits.length,
									wellNameOnlyHits: okOilProbe.wellNameOnlyHits.length,
									probedAt: okOilProbe.probedAt,
								},
							},
						},
						undefined,
						{ sourceCorpus: PIPELINE_CORPUS, skipAutoResearch: true },
					);
				} catch {
					/* non-fatal */
				}
			} catch {
				okOilProbe = null;
			}
		}
		if (wikiHit) {
			bundleParts.push(`Wikipedia (${wikiHit.title} — ${wikiHit.url}):\n${wikiHit.extract.slice(0, 3500)}`);
		}
		if (pp) {
			bundleParts.push(
				`ProPublica Nonprofits (EIN ${pp.ein}, ${pp.url}): ${pp.name}, ${pp.city || ''}, ${pp.state || ''}, ruling=${pp.rulingDate || 'n/a'}, assets=${pp.assets ?? 'n/a'}`,
			);
		}
		if (localCross.rssExcerpts.length) {
			bundleParts.push(`Local RSS Events:\n${localCross.rssExcerpts.join('\n')}`);
		}
		if (rssStateHits.length) {
			bundleParts.push(
				`Recent RSS Feed Matches:\n${rssStateHits.map((r) => `- [${r.at} | ${r.feedId}] ${r.title} (${r.url})`).join('\n')}`,
			);
		}
		if (crawl.resources.length) {
			bundleParts.push(
				`Crawled Internet Resources (Websites / PDFs / Data Layers):\n${crawl.resources
					.map((r) => `--- [${r.kind.toUpperCase()}] ${r.title} (${r.url}) ---\n${r.excerpt}`)
					.join('\n\n')}`,
			);
		} else if (crawl.searchSnippets.length) {
			bundleParts.push(`Web Search Snippets (SearXNG):\n${crawl.searchSnippets.join('\n')}`);
		}

		// Optional AI App "auto" Research Agent fallback when evidence is still thin
		if (!wikiHit && crawl.resources.length === 0 && detail.profile.summary.trim().length < 240 && localDeeds.length === 0) {
			try {
				const agentRes = await runResearchAgent({
					question: `Research "${detail.profile.name}" (${detail.profile.profileType}). Find verified dates, key milestones, official websites, PDFs, or datasets, and key connected people or organizations. Cite only verified facts and URLs.`,
					model: RESEARCH_AUTO_MODEL,
				});
				if (agentRes.ok && agentRes.answer && agentRes.answer.length >= 120) {
					status.stages.internetCrawl.agentFallbackUsed = true;
					bundleParts.push(`AI App Auto Research Agent Findings:\n${agentRes.answer.slice(0, 2600)}`);
				}
			} catch {
				/* non-fatal */
			}
		}

		// 5. Stage 4 — Ollama "auto" extraction of milestones, analytical notes & discovered named entities
		setStep(5, `Synthesizing timeline & entities via Ollama (${autoModel})`, autoModel);
		const extracted = await extractMilestonesAndEntitiesWithAutoModel(
			detail,
			bundleParts.join('\n\n'),
			autoModel,
			{
				hasLocalDeeds: localDeeds.length > 0,
				// Never feed include=false OCC zero-hit text into synthesis (pollutes TN CAMA leads).
				okOilProbe: okOilProbe?.include ? okOilProbe : null,
				bypassCache: opts.freshLlm === true,
			},
		);
		if (traceForks.synthLlmId) {
			try {
				const decodeMs =
					traceForks.synthStartedAt != null
						? Math.max(0, Date.now() - traceForks.synthStartedAt)
						: null;
				endPipelineSpan(traceForks.synthLlmId, {
					status: 'ok',
					summary: `${autoModel} synthesize${extracted.cached ? ' (cache hit)' : ''} · ${extracted.milestones.length} milestones · ${extracted.entities.length} entities · ${extracted.identifiers.length} ids`,
					model: autoModel,
					decodeMs,
					// Wall clock from fork open ≈ queue+prefill+decode; surface as decode until TTFT is instrumented in ollamaChat.
					ttftMs: null,
					toolCalls: [
						{
							tool: 'ollamaChat',
							provider: 'ollama',
							ok: true,
							cache: 'bypass',
							rows: extracted.milestones.length + extracted.entities.length,
							durationMs: decodeMs,
						},
					],
				});
			} catch {
				/* ignore */
			}
			traceForks.synthLlmId = null;
			traceForks.synthStartedAt = null;
		}
		if (pipelineTrace && traceForks.factCheckModel) {
			try {
				pipelineTrace.orchestrate({
					kind: 'gate',
					summary: `Minicheck gate available (${traceForks.factCheckModel}) — synthesis complete`,
					model: traceForks.factCheckModel,
					gatePin: 'bespoke-minicheck',
					gateVerdict: 'available_not_run',
				});
				const auditId = pipelineTrace.llmFork({
					stage: 'factcheck',
					model: traceForks.factCheckModel,
					summary: `${traceForks.factCheckModel} [audit armed · not invoked]`,
					roleChip: 'fact-check',
					gatePin: 'bespoke-minicheck',
				});
				endPipelineSpan(auditId, {
					status: 'ok',
					summary: `${traceForks.factCheckModel} [audit armed · not invoked]`,
					gateVerdict: 'available_not_run',
					model: traceForks.factCheckModel,
				});
			} catch {
				/* ignore */
			}
		}

		// Person multi-match mashup guard: ≥2 distinct same-name web hits → bare stub only.
		// Do not promote collision employers / kin / LinkedIn URLs onto this card.
		let personMultiMatchBareStub = false;
		if (detail.profile.profileType === 'person') {
			const metaNow = (detail.profile.metadata || {}) as Record<string, unknown>;
			const thinOrStaging =
				metaNow.thinStub === true ||
				metaNow.stagingStub === true ||
				metaNow.entityKind === 'person_staging' ||
				String(detail.profile.summary || '').length < 600;
			const mash = detectPersonMultiMatchMashup({
				lead: extracted.lead,
				notes: extracted.notes,
				entities: extracted.entities,
				thinOrStaging,
			});
			if (mash.mashup) {
				personMultiMatchBareStub = true;
				const softHeadline =
					typeof metaNow.headlineSoft === 'string' && metaNow.headlineSoft.trim()
						? metaNow.headlineSoft.trim()
						: null;
				extracted.lead = softHeadline
					? `${detail.profile.name} — thin roster / staging stub (${softHeadline}). Open-web hits name multiple distinct people; no secondary anchor confirms which (if any) is this card. Keep bare stub until LinkedIn URL, employer, phone, or street corroborates.`
					: `${detail.profile.name} — thin person stub. Open-web hits name multiple distinct people; no secondary anchor confirms identity. Keep bare stub (needs_disambiguation) — do not attach collision employers, schools, kin, or Sources URLs.`;
				extracted.entities = [];
				extracted.milestones = [];
				// Certainty rule: multi-match bare stubs keep ZERO soft Sources.
				// url / wikidata / wikipedia / website chips are collision bait (famous homonyms).
				extracted.identifiers = (extracted.identifiers || []).filter((id) => {
					const scheme = String(id.scheme || '').toLowerCase();
					if (
						scheme === 'url' ||
						scheme === 'wikidata' ||
						scheme === 'wikipedia' ||
						scheme === 'website'
					) {
						return false;
					}
					if (scheme === 'source_id') {
						const v = String(id.value || '').toLowerCase();
						if (/^(?:url|website|wikidata|wikipedia):/i.test(v)) return false;
						if (/linkedin\.com|legacy\.com|obituar|wikipedia|wikidata|steviehowell|1stdibs|findagrave/i.test(v)) {
							return false;
						}
					}
					// Hard registry IDs only (CRD/CIK/EIN/…) — never soft web pages.
					return true;
				});
				extracted.notes = [
					{
						label: 'Name collision',
						text: `needs_disambiguation — ${mash.reason}; collisions stay metadata-only (no twin profiles, no firm/kin edges).`,
					},
				];
				try {
					updateProfileFields(profileId, {
						metadata: {
							evidenceStatus: 'needs_disambiguation',
							RequireBeforeEdge: true,
							rejectMerges: true,
							thinStub: true,
							step4CrawlHold: true,
							identityThumbnailSkip: true,
							multiMatchBareStubAt: new Date().toISOString(),
							multiMatchBareStubReason: mash.reason,
						},
					});
				} catch {
					/* non-fatal */
				}
				// Drop soft Sources already persisted earlier this run (crawl/wiki) — certainty only.
				try {
					const dbSoft = getProfilesDb();
					dbSoft
						.prepare(
							`DELETE FROM profile_identifiers
               WHERE profile_id = ?
                 AND (
                   lower(scheme) IN ('url','wikidata','wikipedia','website')
                   OR lower(coalesce(value,'')) LIKE '%wikipedia.org%'
                   OR lower(coalesce(value,'')) LIKE '%wikidata.org%'
                   OR lower(coalesce(value,'')) LIKE '%linkedin.com%'
                   OR lower(coalesce(value,'')) LIKE '%legacy.com%'
                 )`,
						)
						.run(profileId);
				} catch {
					/* non-fatal */
				}
				status.stages.personMultiMatchBareStub = {
					reason: mash.reason,
					firmEmployerCount: mash.firmEmployerCount,
					kinCount: mash.kinCount,
				};
			}
		}

		// Final-content validation: historical era vs FINRA CRD impossibility → strip + alternate search.
		if (detail.profile.profileType === 'person') {
			const contentGate = validatePersonFinalContentConsistency({
				name: detail.profile.name,
				summary: detail.profile.summary,
				metadata: (detail.profile.metadata || {}) as Record<string, unknown>,
				identifierSchemes: detail.identifiers || [],
				lead: extracted.lead,
				notes: extracted.notes,
				milestones: extracted.milestones,
				proposedIdentifiers: extracted.identifiers,
			});
			status.stages.finalContentGate = {
				conflict: contentGate.conflict,
				code: contentGate.code,
				reason: contentGate.reason,
				historicalYear: contentGate.historicalYear,
				needsAlternateSearch: contentGate.needsAlternateSearch,
				alternateQueryCount: contentGate.alternateQueries.length,
			};
			if (contentGate.conflict && contentGate.stripFinraFromSynthesis) {
				const stripped = stripFinraBleedFromPersonSynthesis({
					lead: extracted.lead,
					notes: extracted.notes,
					identifiers: extracted.identifiers,
				});
				extracted.lead = stripped.lead;
				extracted.notes = stripped.notes;
				extracted.identifiers = stripped.identifiers;
				try {
					updateProfileFields(profileId, {
						metadata: {
							noFinraSec: true,
							eraFinraConflict: true,
							eraFinraConflictCode: contentGate.code,
							eraFinraConflictReason: contentGate.reason,
							eraFinraConflictAt: new Date().toISOString(),
							finalContentNeedsAlternateSearch: contentGate.needsAlternateSearch,
							finalContentAlternateQueries: contentGate.alternateQueries.slice(0, 6),
							ollamaEnrichSkip: contentGate.code === 'era_finra_impossible',
						},
					});
				} catch {
					/* non-fatal */
				}
				// Supplemental SearXNG under alternate historical / broker-split queries.
				if (contentGate.needsAlternateSearch && contentGate.alternateQueries.length) {
					try {
						const extraBits: string[] = [];
						for (const q of contentGate.alternateQueries.slice(0, 4)) {
							try {
								const res = await searchWeb({ query: q, limit: 5 });
								if (!res.ok || !res.hits?.length) continue;
								for (const h of res.hits.slice(0, 3)) {
									const title = String(h.title || '').trim();
									const url = String(h.url || '').trim();
									const snippet = String(h.snippet || '').trim();
									if (!title && !snippet) continue;
									extraBits.push(
										`- ${title}${url ? ` <${url}>` : ''}: ${snippet.slice(0, 280)}`,
									);
								}
							} catch {
								/* per-query non-fatal */
							}
						}
						if (extraBits.length) {
							bundleParts.push(
								`Alternate-query identity fence search (era/FINRA split):
${extraBits.join('\n')}`,
							);
							status.stages.finalContentGate.alternateHits = extraBits.length;
							// One lightweight re-synth pass with alternate evidence when conflict was era/FINRA.
							try {
								const reExtracted = await extractMilestonesAndEntitiesWithAutoModel(
									detail,
									bundleParts.join('\n\n'),
									autoModel,
									{
										hasLocalDeeds: localDeeds.length > 0,
										okOilProbe: okOilProbe?.include ? okOilProbe : null,
										bypassCache: true,
									},
								);
								const reGate = validatePersonFinalContentConsistency({
									name: detail.profile.name,
									summary: detail.profile.summary,
									metadata: {
										...((detail.profile.metadata || {}) as Record<string, unknown>),
										noFinraSec: true,
									},
									identifierSchemes: detail.identifiers || [],
									lead: reExtracted.lead,
									notes: reExtracted.notes,
									milestones: reExtracted.milestones,
									proposedIdentifiers: reExtracted.identifiers,
								});
								if (!reGate.conflict || reGate.code === 'ok') {
									extracted.lead = reExtracted.lead;
									extracted.notes = reExtracted.notes;
									extracted.milestones = reExtracted.milestones;
									extracted.identifiers = reExtracted.identifiers.filter(
										(id) => String(id.scheme || '').toLowerCase() !== 'finra_crd',
									);
									extracted.entities = reExtracted.entities;
									status.stages.finalContentGate.reSynth = 'accepted';
								} else {
									const stripped2 = stripFinraBleedFromPersonSynthesis({
										lead: reExtracted.lead,
										notes: reExtracted.notes,
										identifiers: reExtracted.identifiers,
									});
									extracted.lead = stripped2.lead;
									extracted.notes = stripped2.notes;
									extracted.identifiers = stripped2.identifiers;
									extracted.milestones = reExtracted.milestones;
									status.stages.finalContentGate.reSynth = 'still_conflict_stripped';
								}
							} catch (err) {
								status.stages.finalContentGate.reSynth = `failed:${err instanceof Error ? err.message : String(err)}`.slice(
									0,
									160,
								);
							}
						}
					} catch (err) {
						status.stages.finalContentGate.alternateSearchError = (
							err instanceof Error ? err.message : String(err)
						).slice(0, 160);
					}
				}
			}
		}

		// Persist Ollama-emitted identifiers additive-only — never drop/replace locked Steps 2–3 IDs.
		{
			const idDetail = getProfileDetail(profileId) || detail;
			const lockedIdentifiers = collectLockedIdentifiers(idDetail);
			const beforeIds = new Set(
				(idDetail.identifiers || []).map((i) => `${i.scheme}:${String(i.value).toLowerCase()}`),
			);
			let persisted = 0;
			let skippedExisting = 0;
			let lockedHeldBack = 0;
			const schemesPersisted: string[] = [];
			const persistMeta = (getProfileDetail(profileId) || detail).profile.metadata || {};
			const persistHistYear =
				typeof persistMeta.skullAndBonesYear === 'number'
					? persistMeta.skullAndBonesYear
					: Number(persistMeta.skullAndBonesYear) || null;
			const blockFinraPersist =
				persistMeta.noFinraSec === true ||
				persistMeta.eraFinraConflict === true ||
				(persistHistYear != null &&
					persistHistYear < PRE_MODERN_SECURITIES_ERA_YEAR &&
					detail.profile.profileType === 'person');
			for (const id of extracted.identifiers) {
				if (
					blockFinraPersist &&
					String(id.scheme || '').toLowerCase() === 'finra_crd'
				) {
					lockedHeldBack += 1;
					skippedExisting += 1;
					continue;
				}
				const gate = shouldPersistProposedIdentifier(id, lockedIdentifiers, beforeIds);
				if (!gate.ok) {
					if (gate.reason === 'conflicts_locked' || gate.reason === 'conflicts_locked_parcel') {
						lockedHeldBack += 1;
					}
					skippedExisting += 1;
					continue;
				}
				try {
					addIdentifier({
						profileId,
						scheme: id.scheme,
						value: id.value,
						sourceCorpus: PIPELINE_CORPUS,
					});
					beforeIds.add(`${id.scheme}:${id.value.toLowerCase()}`);
					persisted += 1;
					schemesPersisted.push(id.scheme);
					if (id.scheme === 'wikidata' && /^Q\d+$/i.test(id.value)) {
						const wikiUrl = `https://www.wikidata.org/wiki/${id.value.toUpperCase()}`;
						const urlKey = `url:${wikiUrl.toLowerCase()}`;
						if (!beforeIds.has(urlKey)) {
							addIdentifier({
								profileId,
								scheme: 'url',
								value: wikiUrl,
								sourceCorpus: PIPELINE_CORPUS,
							});
							beforeIds.add(urlKey);
						}
					}
				} catch {
					skippedExisting += 1;
				}
			}
			status.stages.identifiersFromModel = {
				extracted: extracted.identifiers.length,
				persisted,
				heldBack: skippedExisting,
				schemes: [...new Set(schemesPersisted)],
				lockedCount: lockedIdentifiers.length,
				lockedHeldBack,
			};
		}

		// FINRA person: if web crawl yielded no person-centric milestones, seed from BrokerCheck employment/exams already on the profile.
		if (
			detail.profile.profileType === 'person' &&
			profileFinraCrd(detail) &&
			extracted.milestones.length < 2
		) {
			const seeded = collectFinraPersonMilestonesFromProfile(getProfileDetail(profileId) || detail);
			const seenSeed = new Set(
				extracted.milestones.map((m) => `${m.date.toLowerCase()}|${m.title.toLowerCase().slice(0, 50)}`),
			);
			for (const m of seeded) {
				const key = `${m.date.toLowerCase()}|${m.title.toLowerCase().slice(0, 50)}`;
				if (seenSeed.has(key)) continue;
				seenSeed.add(key);
				extracted.milestones.push(m);
			}
			extracted.milestones.sort((a, b) => String(b.date).localeCompare(String(a.date)));
			if (!extracted.lead || extracted.lead.length < 80) {
				const crd = profileFinraCrd(detail)!;
				const firms = (getProfileDetail(profileId) || detail).links
					.filter((l) => /employed_by|registered_at/i.test(l.relationType))
					.map((l) => (l.fromProfileId === detail.profile.id ? l.toName : l.fromName))
					.filter(Boolean);
				const uniqFirms = [...new Set(firms)].slice(0, 4);
				extracted.lead = `**${detail.profile.name}** (FINRA CRD# ${crd}) is a FINRA/SEC registered individual${
					uniqFirms.length ? ` with registrations including ${uniqFirms.join(', ')}` : ''
				}. Overview below prioritizes BrokerCheck registration, exam, and disclosure events for this CRD.`;
			}
		}

		// Firm/nonprofit: if Ollama returned a thin milestone set, seed dated corporate
		// events from the existing summary / wiki prose so ## Timeline can still be built.
		if (
			(detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit') &&
			extracted.milestones.length < 2
		) {
			const proseSeed = extractHistoricalTimelineBullets(
				[
					detail.profile.summary || '',
					...bundleParts.filter((p) => /wikipedia|wikidata|current profile summary|crawled internet/i.test(p.slice(0, 80))),
				].join('\n\n'),
				10,
			);
			const seenSeed = new Set(
				extracted.milestones.map((m) => `${m.date.toLowerCase()}|${m.title.toLowerCase().slice(0, 50)}`),
			);
			for (const b of proseSeed) {
				const title = b.text.slice(0, 100).replace(/\s+/g, ' ').trim();
				const key = `${b.date.toLowerCase()}|${title.toLowerCase().slice(0, 50)}`;
				if (seenSeed.has(key)) continue;
				seenSeed.add(key);
				extracted.milestones.push({
					date: b.date,
					title,
					summary: b.text.slice(0, 600),
					sourceUrl: null,
					sourceKind: 'local',
				});
			}
			extracted.milestones.sort((a, b) => String(b.date).localeCompare(String(a.date)));
			if (!extracted.lead || extracted.lead.length < 80) {
				const firstPara = String(detail.profile.summary || '')
					.split(/\n{2,}/)[0]
					?.replace(/\s+/g, ' ')
					.trim();
				if (firstPara && firstPara.length >= 80) extracted.lead = firstPara.slice(0, 600);
			}
		}

		// Firm: if Ollama returned no corporate peers, seed high-signal parents / merger
		// parties / predecessors from summary prose so Ownership/Group is not left empty.
		if (
			(detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit') &&
			extracted.entities.length === 0
		) {
			const seededPeers = seedFirmStructureEntitiesFromSummary(
				detail.profile.summary || '',
				detail.profile.name,
			);
			extracted.entities.push(...seededPeers);
		}

		// Ensure every local deed has a milestone in extracted.milestones so none are silently omitted
		if (localDeeds.length > 0) {
			const coveredInsts = new Set<string>();
			for (const m of extracted.milestones) {
				for (const im of `${m.title} ${m.summary}`.matchAll(/\b(I-\d{4}-\d+)\b/gi)) {
					coveredInsts.add(im[1]!.toUpperCase());
				}
			}
			for (const d of localDeeds.slice(0, 10)) {
				if (!d.date || (d.instrument && coveredInsts.has(d.instrument.toUpperCase()))) continue;
				const bp = d.book && d.pages ? `, Book ${d.book}, Pages ${d.pages}` : '';
				const parcel = d.legalReadable ? ` covering ${d.legalReadable}` : '';
				extracted.milestones.push({
					date: d.date,
					title: `${d.county} ${d.docType} Filing${d.instrument ? ` (${d.instrument})` : ''}`,
					summary: `${d.grantor} → ${d.grantee} recorded in ${d.county} (Instrument \`${d.instrument || 'on record'}\`${bp})${parcel}.`,
					sourceUrl: null,
					sourceKind: 'local',
				});
			}
		}

		// Add discovered dated milestones to timeline_entries
		for (const m of extracted.milestones) {
			const cleanTitle = sanitizeMilestoneClaim(m.title, 160);
			const cleanSummary = sanitizeMilestoneClaim(m.summary, 600);
			if (!cleanTitle && !cleanSummary) continue;
			if (isJunkMilestoneClaim(cleanTitle || cleanSummary)) continue;
			const normDate = normalizeIsoDate(m.date).date;
			upsertTimelineEntry({
				profileId,
				eventDate: normDate,
				title: cleanTitle || cleanSummary,
				summary: cleanSummary || cleanTitle,
				angle: 'general',
				entryKind: 'observation',
				sourceCorpus: PIPELINE_CORPUS,
				dedupeHint: `${normDate || m.date}|${(cleanTitle || cleanSummary).slice(0, 70)}`,
				confidence: 0.88,
				metadata: {
					sourceUrl: m.sourceUrl || null,
					sourceKind: m.sourceKind || 'website',
					rawDateLabel: m.date,
				},
			});
			status.stages.internetCrawl.milestonesAdded += 1;
		}

		// Upgrade Overview summary into Lead + ## Timeline (+ Record & Parcel Notes + preserved ## Land Deeds)
		// when the profile currently lacks a real ## Timeline (do NOT let bare ## Land Deeds block upgrade,
		// and do NOT clobber an already user-curated narrative timeline).
		const latestBeforeUpgrade = getProfile(profileId);
		const currentSum = stripThinStubPlaceholderFromSummary(
			String(latestBeforeUpgrade?.summary || ''),
		).trim();
		const hasNarrativeTimelineHeading = /^#{1,3}\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b/im.test(currentSum);
		const alreadyTimelined = summaryAlreadyHasTimelinedView(currentSum);
		const hasOnlyDeedsStub =
			localDeeds.length > 0 &&
			!hasNarrativeTimelineHeading &&
			!(latestBeforeUpgrade?.metadata?.userTouchedAt && currentSum.length >= 600);
		const finraCrdSubject = profileFinraCrd(detail);
		const isFinraPersonSubject = detail.profile.profileType === 'person' && Boolean(finraCrdSubject);
		const isFirmOrNonprofit =
			detail.profile.profileType === 'firm' || detail.profile.profileType === 'nonprofit';
		const firmBoilerSummary = isFinraPersonSubject && summaryHasFirmBoilerplateNoise(currentSum, detail.profile.name);
		// Firms: always build lead + ## Timeline when the heading is missing and we have
		// ≥1 grounded milestone (including prose-seeded). Long Wikipedia prose alone used to
		// skip upgrade via summaryAlreadyHasTimelinedView, leaving no summary Timeline rail.
		const firmNeedsTimelineSection =
			isFirmOrNonprofit && !hasNarrativeTimelineHeading && extracted.milestones.length >= 1;
		// Thin person stubs (cure-minted CEO/officer cards, CAD people, etc.): same Overview
		// upgrade path as firms when multi-select Research & Fill forces the pipeline —
		// previously only FINRA persons could upgrade from lead alone, so persons stayed Δ0.
		const isPersonSubject = detail.profile.profileType === 'person';
		const thinPersonStub =
			isPersonSubject &&
			(currentSum.length < 600 ||
				latestBeforeUpgrade?.metadata?.thinStub === true ||
				!hasNarrativeTimelineHeading);
		// When Ollama returns an empty lead/milestones but online Wikipedia already validated,
		// seed from the wiki extract so thin person cards (CEO stubs, etc.) still upgrade.
		// Previously persons stayed Δ0 whenever Kiwix identity missed and synth was empty.
		const thinHistoricStub =
			detail.profile.profileType === 'historic_event' &&
			(currentSum.length < 1200 ||
				latestBeforeUpgrade?.metadata?.thinStub === true ||
				!hasNarrativeTimelineHeading);
		// Seed Overview from scraped Wikipedia extract — never leave a bare wiki URL as the densify.
		if ((thinPersonStub || thinHistoricStub) && wikiHit?.extract) {
			const wikiLead = String(wikiHit.extract || '')
				.split(/\n{2,}/)
				.map((p) => p.replace(/\s+/g, ' ').trim())
				.find((p) => p.length >= 40);
			if (wikiLead && String(extracted.lead || '').trim().length < 40) {
				extracted.lead = wikiLead.slice(0, 600);
			}
			if (extracted.milestones.length === 0) {
				const yearRe = /\b(1[89]\d{2}|20[0-2]\d)\b/;
				const verbRe =
					/\b(born|joined|appointed|named|became|CEO|president|left|served|graduated|holds|member|manager|executive|passed|enacted|established|created|launched|began|started|industrial|economy|investment|exemption|governor|legislature)\b/i;
				const seeded: SynthesizedMilestone[] = [];
				const sentences = String(wikiHit.extract)
					.split(/\n+/)
					.flatMap((p) => p.split(/(?<=[.!?])\s+/))
					.map((p) => p.replace(/\s+/g, ' ').trim())
					.filter((p) => p.length >= 35 && p.length <= 360);
				for (const para of sentences) {
					if (!verbRe.test(para)) continue;
					const ym = para.match(yearRe);
					if (!ym) continue;
					const year = ym[1]!;
					if (seeded.some((m) => m.date === year)) continue;
					seeded.push({
						date: year,
						title: para.slice(0, 100),
						summary: para,
						sourceUrl: wikiHit.url || null,
						sourceKind: 'api',
					});
					if (seeded.length >= 8) break;
				}
				if (seeded.length) {
					extracted.milestones = seeded.sort((a, b) => String(b.date).localeCompare(String(a.date)));
				}
			}
		}
		const usablePersonLead = String(extracted.lead || '').trim().length >= 40;
		const personNeedsOverview =
			thinPersonStub &&
			(extracted.milestones.length >= 1 || usablePersonLead);
		const historicNeedsOverview =
			thinHistoricStub &&
			(extracted.milestones.length >= 1 || String(extracted.lead || '').trim().length >= 40);
		// Do not full-rewrite on wikiHit alone with an empty lead — that replaced curated
		// officer stubs with "Name.\n\n## Timeline" (Δ shrink). Wikipedia merge stays in enrich.
		// Full Overview rewrite only when there is no existing Timeline content.
		// If ## Timeline already has bullets, append new milestones below (never replace).
		const milestoneFloor = localDeeds.length > 0 || !alreadyTimelined ? 1 : 2;
		// Curated overviews with in-graph /profiles/… links must not take the destructive
		// full-rewrite path — merge milestones into the existing summary instead.
		const hasCuratedInternalLinks = summaryHasCuratedInternalLinks(currentSum);
		const needsSummaryUpgrade =
			!alreadyTimelined &&
			!hasNarrativeTimelineHeading &&
			!hasCuratedInternalLinks &&
			(extracted.milestones.length >= milestoneFloor ||
				firmNeedsTimelineSection ||
				personNeedsOverview ||
				historicNeedsOverview ||
				hasOnlyDeedsStub ||
				(isFinraPersonSubject && Boolean(extracted.lead) && (firmBoilerSummary || currentSum.length < 400)));

		if (needsSummaryUpgrade && latestBeforeUpgrade) {
			// Preserve existing ## Land Deeds block (or build one from localDeeds) so deed tables & clickable links stay intact.
			// High-volume hubs (Midland Funding–class): Overview gets a Timeline-tab pointer only —
			// individual I-… rows stay as land_records on the Timeline Land Records footer.
			const landRecordsTotal = (
				getProfilesDb()
					.prepare(
						`SELECT COUNT(*) AS n FROM timeline_entries WHERE profile_id = ? AND angle = 'land_records'`,
					)
					.get(profileId) as { n: number } | undefined
			)?.n ?? 0;
			const useLandDeedsPointer = landRecordsTotal >= 30 || localDeeds.length >= 30;
			const existingLandDeedsMatch = currentSum.match(/(##\s+Land Deeds\b[\s\S]*?)(?=\n##\s+|$)/i);
			let preservedLandDeeds = existingLandDeedsMatch ? existingLandDeedsMatch[1]!.trim() : '';
			if (useLandDeedsPointer) {
				const n = landRecordsTotal || localDeeds.length;
				const pointed = replaceLandDeedsWithTimelinePointer('## Land Deeds\n\n', {
					instrumentCount: n,
				});
				const section = pointed.summary.match(/(##\s+Land Deeds\b[\s\S]*?)(?=\n##\s+|$)/i);
				preservedLandDeeds = (
					section?.[1] ||
					`## Land Deeds\n\nCounty recorder filings (${n.toLocaleString()} instruments) live on the **Timeline** tab (Land Records / Deeds footer). Keep exact name-match instruments there; never fan-out Oklahoma County Tax Commission + MidFirst multi-grantor index dumps into Connected Profiles.`
				).trim();
			} else if (!preservedLandDeeds && localDeeds.length > 0) {
				const deedBullets = localDeeds.slice(0, 20).map((d) => {
					const bp = d.book && d.pages ? ` · Book ${d.book}, Pages ${d.pages}` : '';
					const leg = d.legal ? ` · Legal: ${d.legal}` : '';
					const typeBit = String(d.docType || '').trim();
					const typeOk = typeBit && !/^(instrument|filing|document|record)$/i.test(typeBit) ? typeBit : '';
					const st = /\bI-\d{4}-/i.test(String(d.instrument || '')) ? 'Oklahoma' : 'Texas';
					const county = String(d.county || '').replace(/\s+County$/i, '').trim();
					const countyBit = county ? `${county} County` : 'County';
					const inst = String(d.instrument || '').trim();
					const instBit = inst ? (/^I-\d{4}-/i.test(inst) ? ` (\`${inst}\`)` : ` (${inst})`) : '';
					const head = [st, countyBit, [typeOk, instBit.trim()].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
					return `- **${d.date || 'Undated'}** — ${head}: ${d.grantor} → ${d.grantee}${bp}${leg}`;
				});
				preservedLandDeeds = `## Land Deeds\n\n${deedBullets.join('\n')}`;
			} else if (preservedLandDeeds && localDeeds.length > 0) {
				// Append any newly discovered local deeds not yet listed in ## Land Deeds, then sort bullets newest-first
				const missingDeedLines = localDeeds
					.filter((d) => d.instrument && !preservedLandDeeds.includes(d.instrument))
					.map((d) => {
						const bp = d.book && d.pages ? ` · Book ${d.book}, Pages ${d.pages}` : '';
						const leg = d.legal ? ` · Legal: ${d.legal}` : '';
						const typeBit = String(d.docType || '').trim();
						const typeOk = typeBit && !/^(instrument|filing|document|record)$/i.test(typeBit) ? typeBit : '';
						const st = /\bI-\d{4}-/i.test(String(d.instrument || '')) ? 'Oklahoma' : 'Texas';
						const county = String(d.county || '').replace(/\s+County$/i, '').trim();
						const countyBit = county ? `${county} County` : 'County';
						const inst = String(d.instrument || '').trim();
						const instBit = inst ? (/^I-\d{4}-/i.test(inst) ? ` (\`${inst}\`)` : ` (${inst})`) : '';
						const head = [st, countyBit, [typeOk, instBit.trim()].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
						return `- **${d.date || 'Undated'}** — ${head}: ${d.grantor} → ${d.grantee}${bp}${leg}`;
					});
				if (missingDeedLines.length > 0) {
					const existingLines = preservedLandDeeds.split('\n');
					const headerLines = existingLines.filter((l) => !/^- \*\*\d{4}/.test(l.trim()));
					const bulletLines = [...existingLines.filter((l) => /^- \*\*\d{4}/.test(l.trim())), ...missingDeedLines];
					bulletLines.sort((a, b) => {
						const da = a.match(/\*\*(\d{4}-\d{2}-\d{2})/)?.[1] || '';
						const db = b.match(/\*\*(\d{4}-\d{2}-\d{2})/)?.[1] || '';
						return db.localeCompare(da);
					});
					preservedLandDeeds = [...headerLines, ...bulletLines].join('\n').trim();
				}
			}

			const leadFallback = extractLeadOnlyForEvidence(currentSum) || `${latestBeforeUpgrade.name}.`;
			const leadText = sanitizeLeadText(extracted.lead || leadFallback, latestBeforeUpgrade.name);
			const tlLines = extracted.milestones
				.map((m) => {
					const title = sanitizeMilestoneClaim(m.title, 160);
					const summary = sanitizeMilestoneClaim(m.summary, 500);
					if (!title && !summary) return null;
					if (isJunkMilestoneClaim(title || summary)) return null;
					const hasTitleInSummary =
						title && summary ? summary.toLowerCase().includes(title.toLowerCase().slice(0, 24)) : true;
					return hasTitleInSummary
						? `- **${m.date}** — ${summary || title}`
						: `- **${m.date}** — **${title}**: ${summary}`;
				})
				.filter((line): line is string => Boolean(line));
			const verifiedUrlSet = new Set<string>([
				...(wikiHit?.url ? [wikiHit.url] : []),
				...(pp?.url ? [pp.url] : []),
				...crawl.resources.map((r) => r.url),
				...localDeeds.map((d) => d.detailUrl).filter(Boolean),
			]);
			const finraCrdForSources = profileFinraCrd(detail);
			const srcUrlCandidates = [
				...(wikiHit?.url ? [wikiHit.url] : []),
				...(pp?.url ? [pp.url] : []),
				...crawl.resources.map((r) => r.url),
				...extracted.milestones
					.map((m) => m.sourceUrl)
					.filter((u): u is string => Boolean(u && verifiedUrlSet.has(u))),
			];
			if (finraCrdForSources && detail.profile.profileType === 'person') {
				srcUrlCandidates.unshift(`https://brokercheck.finra.org/individual/summary/${finraCrdForSources}`);
			}
			const metaForSources = (detail.profile.metadata || {}) as Record<string, unknown>;
			const existingLinkedInPrefer =
				detail.identifiers.find((i) => i.scheme === 'url' && isLinkedInProfileUrl(i.value))?.value ||
				null;
			const srcUrls = capToSingleLinkedInProfileUrl(
				[
					...new Set(
						srcUrlCandidates.filter((u) => {
							if (!u) return false;
							if (isNoiseCrawlUrl(u, detail.profile.name)) {
								return false;
							}
							if (!(finraCrdForSources && detail.profile.profileType === 'person')) return true;
							if (u.includes(finraCrdForSources)) return true;
							if (/brokercheck\.finra\.org|adviserinfo\.sec\.gov/i.test(u)) return false;
							// Drop clearly unrelated advisor profile pages
							if (
								/financial-advisors\/advisor\//i.test(u) &&
								!textMentionsPerson(u, detail.profile.name)
							) {
								return false;
							}
							return true;
						}),
					),
				],
				{
					preferUrl: existingLinkedInPrefer,
					blockedUrls: Array.isArray(metaForSources.blockedLinkedInUrls)
						? (metaForSources.blockedLinkedInUrls as unknown[]).map((x) => String(x || ''))
						: [],
					blockedHandles: Array.isArray(metaForSources.rejectLinkedInHandles)
						? (metaForSources.rejectLinkedInHandles as unknown[]).map((x) => String(x || ''))
						: [],
				},
			).slice(0, 6);

			const nextSummaryLines: string[] = [leadText];
			const timelineBullets = [...tlLines];
			// Preserve any prior laws, treaties, acts, or "v." / "vs." legal disputes from the pre-hydration summary
			const preservedLegal = collectLegalContentToPreserve(
				currentSum,
				[leadText, '', '## Timeline', ...timelineBullets].join('\n'),
			);
			if (preservedLegal.datedBullets.length > 0) {
				timelineBullets.unshift(...preservedLegal.datedBullets);
			}
			// Only emit ## Timeline when there is at least one dated bullet — never an empty heading.
			if (timelineBullets.length > 0) {
				nextSummaryLines.push('', '## Timeline', ...timelineBullets);
			}
			if (extracted.notes.length > 0) {
				const notesHeading =
					isFinraPersonSubject || (detail.profile.profileType === 'person' && profileFinraCrd(detail))
						? '## Registration Notes'
						: '## Record & Parcel Notes';
				nextSummaryLines.push(
					'',
					notesHeading,
					...extracted.notes.map((n) => `- **${n.label}:** ${n.text}`),
				);
			}
			if (preservedLegal.undatedLines.length > 0) {
				nextSummaryLines.push('', '## Laws, Treaties & Legal Disputes', ...preservedLegal.undatedLines);
			}
			if (preservedLandDeeds) {
				nextSummaryLines.push('', preservedLandDeeds);
			}
			// LinkedIn / crawl URLs → profile_identifiers (Sources & Identifiers), never ## Sources in Overview.
			if (srcUrls.length && !personMultiMatchBareStub) {
				for (const u of srcUrls) {
					try {
						addIdentifier({
							profileId,
							scheme: 'url',
							value: u,
							sourceCorpus: PIPELINE_CORPUS,
						});
					} catch {
						/* collision / guard — skip */
					}
				}
			}
			const nextRaw = stripEmptyTimelineHeadingFromSummary(`${nextSummaryLines.join('\n').trim()}\n`);
			const reordered = await ensureSummaryTimelineNewestFirst(nextRaw, {
				useOllama: false,
				personName: latestBeforeUpgrade?.name || detail?.profile?.name,
			});
			const candidateSummary = stripEmptyTimelineHeadingFromSummary(reordered.summary);
			// Non-destructive merge: keep curated facts/links from currentSum; dedupe timeline.
			const mergedPack = mergeProfileSummaries(currentSum, candidateSummary);
			const finalSummary = restoreDroppedLinks(
				currentSum,
				stripEmptyTimelineHeadingFromSummary(mergedPack.summary),
			);
			const priorMeta = {
				...((latestBeforeUpgrade?.metadata || {}) as Record<string, unknown>),
			};
			updateProfileFields(profileId, {
				summary: finalSummary,
				metadata: pushSummaryAlternate(
					{
						...priorMeta,
						overviewStyle: timelineBullets.length > 0 ? 'lead_plus_timeline_rail' : 'lead_notes',
						formatMode: 'dated_expressive',
						summaryMergeRestoredLinks: mergedPack.restoredLinkCount,
						summaryMergedAt: new Date().toISOString(),
						// Keep thinStub when identity is unresolved multi-match — do not densify as confirmed.
						thinStub: personMultiMatchBareStub ? true : false,
						...(personMultiMatchBareStub
							? {
									evidenceStatus: 'needs_disambiguation',
									RequireBeforeEdge: true,
									rejectMerges: true,
								}
							: {}),
					},
					currentSum,
					'hydrate-full-overview-rewrite',
				),
			});
			syncSummaryTimelineToEntries(profileId, { summary: finalSummary });
			try {
				upgradeOverviewDeedBulletsFromLandRecords(profileId);
			} catch {
				/* best-effort Option-1 Legal: / kv rewrite */
			}
			const refreshedForAddr = getProfileDetail(profileId);
			if (refreshedForAddr && !personMultiMatchBareStub) {
				extractStrongIdsAndAddressesFromSummary(refreshedForAddr);
			}
			status.stages.summaryUpgraded = true;
		} else if (
			(alreadyTimelined || hasNarrativeTimelineHeading || hasCuratedInternalLinks) &&
			extracted.milestones.length > 0 &&
			latestBeforeUpgrade &&
			!personMultiMatchBareStub
		) {
			// Existing Overview ## Timeline: merge net-new / richer bullets; keep unrelated text.
			const mergeItems = extracted.milestones
				.map((m) => {
					const title = sanitizeMilestoneClaim(m.title, 160);
					const summaryText = sanitizeMilestoneClaim(m.summary, 400);
					const claim =
						title && summaryText && !summaryText.toLowerCase().includes(title.toLowerCase().slice(0, 24)) ?
							`${title}: ${summaryText}`
						:	summaryText || title;
					const clean = sanitizeMilestoneClaim(claim, 400);
					if (!clean || isJunkMilestoneClaim(clean)) return null;
					return { dateLabel: String(m.date || '').trim(), claim: clean };
				})
				.filter((item): item is { dateLabel: string; claim: string } => Boolean(item));
			const merged = mergeOverviewTimelineMilestones(currentSum, mergeItems, {
				personName: latestBeforeUpgrade?.name || detail?.profile?.name,
			});
			const cleanedMerged = restoreDroppedLinks(
				currentSum,
				stripThinStubPlaceholderFromSummary(merged.summary),
			);
			const stubLeadStripped = cleanedMerged !== String(latestBeforeUpgrade?.summary || '');
			if (merged.changed || stubLeadStripped) {
				const priorMetaMerge = {
					...((latestBeforeUpgrade?.metadata || {}) as Record<string, unknown>),
				};
				updateProfileFields(profileId, {
					summary: cleanedMerged,
					metadata: pushSummaryAlternate(
						{
							...priorMetaMerge,
							overviewStyle: 'lead_plus_timeline_rail',
							formatMode: 'dated_expressive',
							overviewTimelineMergedAt: new Date().toISOString(),
							overviewTimelineAppendedCount: merged.appended,
							overviewTimelineUpgradedCount: merged.upgraded,
							thinStub: false,
						},
						currentSum,
						'hydrate-timeline-merge',
					),
				});
				syncSummaryTimelineToEntries(profileId, { summary: cleanedMerged });
				try {
					upgradeOverviewDeedBulletsFromLandRecords(profileId);
				} catch {
					/* best-effort */
				}
				status.stages.summaryUpgraded = true;
				status.stages.internetCrawl.milestonesAdded = Math.max(
					Number(status.stages.internetCrawl.milestonesAdded || 0),
					merged.appended + merged.upgraded,
				);
			}
		}

		// 5b. Fill missing start/end from upgraded summary + milestones; record recent activity
		// so listed firms / small contractors tint active without a wiki founding date.
		{
			const afterHydrate = getProfileDetail(profileId) || detail;
			const hydrateMeta = (afterHydrate.profile.metadata || {}) as Record<string, unknown>;
			const startDateLocked =
				hydrateMeta.startDateLocked === true ||
				hydrateMeta.summaryLocked === true ||
				hydrateMeta.ambiguousDba === true ||
				hydrateMeta.deedCopartyStub === true;
			const hasFinraCrd =
				Boolean(profileFinraCrd(afterHydrate)) ||
				hydrateMeta.finraCrd != null ||
				hydrateMeta.hasFinra === true ||
				hydrateMeta.hasFinraData === true ||
				hydrateMeta.finraLifeDatesBlocked === true;
			// FINRA CRD people: never mirror registration/exam/content dates into yearborn/yeardied.
			const blockFinraPersonLifeDates =
				afterHydrate.profile.profileType === 'person' && hasFinraCrd;
			const inferred = inferMissingProfileDatesFromEvidence({
				profileType: afterHydrate.profile.profileType,
				name: afterHydrate.profile.name,
				summary: afterHydrate.profile.summary,
				milestones: extracted.milestones,
				existingStartDate: afterHydrate.profile.startDate,
				existingEndDate: afterHydrate.profile.endDate,
				ambiguousDba: hydrateMeta.ambiguousDba === true || hydrateMeta.ambiguousLenderName === true,
				deedCopartyStub: hydrateMeta.deedCopartyStub === true,
				skipTimelineEarliestStart: startDateLocked || blockFinraPersonLifeDates,
			});
			const datePatch: {
				startDate?: string;
				endDate?: string;
				metadata?: Record<string, unknown>;
			} = {};
			const metaPatch: Record<string, unknown> = {};
			if (
				!blockFinraPersonLifeDates &&
				!startDateLocked &&
				!afterHydrate.profile.startDate &&
				inferred.startDate
			) {
				datePatch.startDate = inferred.startDate;
				if (inferred.startDateSource) metaPatch.startDateSource = inferred.startDateSource;
			}
			if (!blockFinraPersonLifeDates && !afterHydrate.profile.endDate && inferred.endDate) {
				datePatch.endDate = inferred.endDate;
				if (inferred.endDateSource) metaPatch.endDateSource = inferred.endDateSource;
			}
			if (blockFinraPersonLifeDates) {
				metaPatch.finraLifeDatesBlocked = true;
			}
			if (inferred.recentActivityAt) {
				metaPatch.recentActivityAt = inferred.recentActivityAt;
			}
			if (Object.keys(metaPatch).length) {
				datePatch.metadata = metaPatch;
			}
			if (datePatch.startDate || datePatch.endDate || datePatch.metadata) {
				updateProfileFields(profileId, datePatch);
			}
		}

		// 5c. End-of-hydrate date pass — re-resolve birth/death or firm start/end from upgraded
		// Overview; drop historically impossible same-name evidence for current profiles.
		{
			detail = getProfileDetail(profileId) || detail;
			const endMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
			const allowWikiDateResolve = !(
				(Boolean(profileFinraCrd(detail)) && detail.profile.profileType === 'person') ||
				isNameCollisionSensitivePerson(detail)
			);
			const endEraBefore = buildProfileEraWindow({
				profileType: detail.profile.profileType,
				startDate: detail.profile.startDate,
				endDate: detail.profile.endDate,
				summary: detail.profile.summary,
				metadata: endMeta,
			});
			try {
				const endDates = await resolveEntityStartEndDates({
					name: detail.profile.name,
					profileType: detail.profile.profileType,
					summary: detail.profile.summary,
					existingQid: detail.identifiers.find((i) => i.scheme === 'wikidata')?.value || null,
					existingWikiUrl:
						detail.identifiers.find((i) => i.scheme === 'url' && /wikipedia\.org/i.test(i.value))
							?.value || null,
					allowWebLookup: allowWikiDateResolve && !detail.profile.startDate,
				});
				const endPatch: { startDate?: string; endDate?: string; metadata?: Record<string, unknown> } = {};
				const endMetaPatch: Record<string, unknown> = {
					eraPlausibilityCheckedAt: new Date().toISOString(),
					eraLooksCurrent: endEraBefore.looksCurrent,
				};
				const blockFinraLife =
					detail.profile.profileType === 'person' && Boolean(profileFinraCrd(detail));
				if (!blockFinraLife && !detail.profile.startDate && endDates.startDate) {
					const probe = evidenceIncompatibleWithProfileEra(
						endEraBefore,
						`${endDates.startDate} ${endDates.endDate || ''} ${endDates.wikiExtract || ''}`,
						{ profileType: detail.profile.profileType },
					);
					if (!probe.incompatible) {
						endPatch.startDate = endDates.startDate;
						endMetaPatch.startDateSource = endDates.source || 'end_hydrate_resolve';
					}
				}
				if (!blockFinraLife && !detail.profile.endDate && endDates.endDate) {
					const probe = evidenceIncompatibleWithProfileEra(
						endEraBefore,
						`${endDates.startDate || ''} ${endDates.endDate} ${endDates.wikiExtract || ''}`,
						{ profileType: detail.profile.profileType },
					);
					if (!probe.incompatible) {
						endPatch.endDate = endDates.endDate;
						endMetaPatch.endDateSource = endDates.source || 'end_hydrate_resolve';
					}
				}
				endPatch.metadata = endMetaPatch;
				updateProfileFields(profileId, endPatch);
			} catch {
				/* best effort */
			}
			// Filter discovered entities that are historically impossible for this current subject.
			detail = getProfileDetail(profileId) || detail;
			const eraAfter = buildProfileEraWindow({
				profileType: detail.profile.profileType,
				startDate: detail.profile.startDate,
				endDate: detail.profile.endDate,
				summary: detail.profile.summary,
				metadata: (detail.profile.metadata || {}) as Record<string, unknown>,
			});
			if (eraAfter.looksCurrent || eraAfter.latestActiveYear) {
				extracted.entities = extracted.entities.filter((ent) => {
					const blob = `${ent.name || ''}\n${ent.role || ''}\n${ent.affiliation || ''}\n${ent.milestone || ''}\n${ent.location || ''}`;
					const gate = evidenceIncompatibleWithProfileEra(eraAfter, blob, {
						profileType: (ent.profileType as ProfileType) || detail.profile.profileType,
					});
					return !gate.incompatible;
				});
			}
		}

		// 6. Stage 5 — Strong ID + Fuzzy Name Matching → update or create profiles for discovered names
		setStep(6, `Verifying & linking ${extracted.entities.length} discovered entities`, autoModel);
		detail = getProfileDetail(profileId) || detail;
		status.stages.entitiesDiscovered.extracted = extracted.entities.length;
		const resolvedPeerIds: string[] = [];
		let entityIdx = 0;
		for (const ent of extracted.entities) {
			entityIdx += 1;
			try {
				setStep(
					6,
					`Linking entity ${entityIdx}/${extracted.entities.length}: ${String(ent.name || '').slice(0, 60)}`,
					autoModel,
				);
				const res = await matchUpdateOrCreateDiscoveredEntity(
					refineFamilyRelation(refineFirmOwnershipRelation(ent)),
					detail,
				);
				if (res.action === 'updated') {
					status.stages.entitiesDiscovered.matchedUpdated += 1;
					if (res.slug) status.stages.entitiesDiscovered.slugs.push(res.slug);
					if (res.profileId) resolvedPeerIds.push(res.profileId);
				} else if (res.action === 'created') {
					status.stages.entitiesDiscovered.created += 1;
					if (res.slug) status.stages.entitiesDiscovered.slugs.push(res.slug);
					if (res.profileId) resolvedPeerIds.push(res.profileId);
				} else if (res.action === 'skipped_missing_dates') {
					status.stages.entitiesDiscovered.skippedMissingDates =
						(status.stages.entitiesDiscovered.skippedMissingDates || 0) + 1;
				} else {
					status.stages.entitiesDiscovered.skippedAmbiguous += 1;
				}
			} catch {
				/* continue on single entity failure */
			}
		}

		// 6b. Peer Timeline fan-out — only for NEW historic_event profiles (once).
		// Re-hydrates / page reloads / person-firm enrich must not re-check or re-purple peers.
		try {
			const subjectMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
			const alreadyFanned =
				typeof subjectMeta.milestoneFanOutAt === 'string' &&
				String(subjectMeta.milestoneFanOutAt).trim().length > 0;
			const isNewHistoricEvent =
				detail.profile.profileType === 'historic_event' && !alreadyFanned;
			const peerAppendCap = isNewHistoricEvent
				? Math.max(0, Number(process.env.AUTO_RESEARCH_PEER_MILESTONE_CAP || 20))
				: 0;
			if (peerAppendCap > 0 && extracted.milestones.length > 0) {
				const notable = loadNotableProfilesForMatching(1500);
				const byId = new Map(notable.map((n) => [n.id, n]));
				for (const pid of resolvedPeerIds) {
					if (byId.has(pid)) continue;
					const p = getProfile(pid);
					if (!p || p.id === profileId) continue;
					byId.set(p.id, {
						id: p.id,
						slug: p.slug,
						name: p.name,
						profileType: p.profileType,
						status: p.status,
						identifiers: [],
						aliases: [],
					} satisfies NotableProfileRef);
				}
				const peerPool = [...byId.values()].filter((n) => n.id !== profileId);
				let peerWrites = 0;
				const peerAppendedIds: string[] = [];
				const peerAppendedSlugs: string[] = [];
				const peerAppendedSeen = new Set<string>();
				for (const m of extracted.milestones) {
					if (peerWrites >= peerAppendCap) break;
					const hay = `${m.title}\n${m.summary}\n${m.date}`;
					const matches = resolveCandidateProfiles(hay, peerPool).slice(0, 4);
					for (const match of matches) {
						if (peerWrites >= peerAppendCap) break;
						if (match.profile.id === profileId) continue;
						const disposition = ingestMatchedMilestone(
							{
								eventDate: normalizeIsoDate(m.date).date,
								dateLabel: m.date,
								title: m.title,
								summary: m.summary,
								sourceCorpus: 'auto-research-peer-milestone',
								sourceUrl: m.sourceUrl || null,
								evidenceText: hay,
								historicEventProfileId:
									detail.profile.profileType === 'historic_event' ? profileId : null,
							},
							match,
						);
						if (disposition.action === 'appended' || disposition.action === 'proposed') {
							peerWrites += 1;
						}
						// Left-rail blue→purple: only real Overview/rail appends count as profile updates.
						if (disposition.action === 'appended') {
							const pid = String(match.profile.id || '').trim();
							const pslug = String(match.profile.slug || '').trim();
							const seenKey = pid || pslug;
							if (seenKey && !peerAppendedSeen.has(seenKey)) {
								peerAppendedSeen.add(seenKey);
								if (pid) peerAppendedIds.push(pid);
								if (pslug) peerAppendedSlugs.push(pslug);
								try {
									updateOllamaActivity(activityId, {
										relatedSlugs: peerAppendedSlugs.slice(0, 40),
										step: `Timeline milestone → ${match.profile.name || pslug}`.slice(0, 160),
									});
								} catch {
									/* non-fatal */
								}
							}
						}
					}
				}
				status.stages.internetCrawl.peerMilestones = {
					writes: peerWrites,
					cap: peerAppendCap,
					profileIds: peerAppendedIds,
					slugs: peerAppendedSlugs,
				};
				// Mark once so later hydrates / reloads do not re-fan or re-purple peers.
				if (isNewHistoricEvent) {
					updateProfileFields(profileId, {
						metadata: { milestoneFanOutAt: new Date().toISOString() },
					});
				}
			} else if (isNewHistoricEvent) {
				updateProfileFields(profileId, {
					metadata: { milestoneFanOutAt: new Date().toISOString() },
				});
			}
		} catch {
			/* peer append is best-effort */
		}

		// 7. Stage 7 — Fill missing employed_by tenure starts (newsroom/bio via SearXNG + Ollama)
		{
			const pType = detail.profile.profileType;
			const wantsTenure =
				pType === 'firm' ||
				pType === 'person' ||
				pType === 'nonprofit' ||
				pType === 'government' ||
				pType === 'education' ||
				pType === 'medical_hospital';
			if (wantsTenure) {
				setStep(7, 'Hydrating employment tenure dates (newsroom / bios)', autoModel);
				try {
					const crawlBits = (crawl.resources || [])
						.slice(0, 12)
						.map((r) => {
							const body = String(r.excerpt || '').slice(0, 400);
							return `- ${r.title || ''} | ${r.url || ''}\n  ${body}`;
						})
						.join('\n');
					const tenureHit = await hydrateEmploymentTenuresForProfile(profileId, {
						model: autoModel,
						maxLinks: Number(process.env.AUTO_RESEARCH_TENURE_MAX || 12),
						// Default: chair / board / C-Suite / EVP-SVP only. Set AUTO_RESEARCH_TENURE_ALL_ROLES=1 for every undated employed_by.
						governanceOnly: !/^(1|true|yes|on)$/i.test(
							String(process.env.AUTO_RESEARCH_TENURE_ALL_ROLES || ''),
						),
						extraEvidence: [
							bundleParts.slice(0, 8).join('\n'),
							crawlBits,
							...(extracted.milestones || [])
								.slice(0, 20)
								.map((m: { date?: string; title?: string; summary?: string }) =>
									`${m.date || ''} ${m.title || ''}: ${String(m.summary || '').slice(0, 200)}`,
								),
						]
							.filter(Boolean)
							.join('\n\n'),
					});
					status.stages.employmentTenures = {
						considered: tenureHit.considered,
						updated: tenureHit.updated,
						skipped: tenureHit.skipped,
						failed: tenureHit.failed,
						queriesRun: tenureHit.queriesRun,
					};
				} catch {
					status.stages.employmentTenures = {
						considered: 0,
						updated: 0,
						skipped: 0,
						failed: 1,
						queriesRun: 0,
					};
				}
			}
		}

		// 8. Stage 8 — Valuation / AUM / net-worth banner (Yahoo×SEC filings; metadata net worth)
		{
			const pType = detail.profile.profileType;
			if (pType === 'firm' || pType === 'person') {
				setStep(8, 'Hydrating valuation / AUM / key assets banner', autoModel);
				try {
					const hit = await hydrateEntityValuationsForProfile(profileId);
					status.stages.entityValuations = {
						updated: hit?.updated?.length || 0,
						skippedReason: hit?.skippedReason || null,
						metrics: (hit?.updated || []).map((r) => r.metricType),
					};
				} catch {
					status.stages.entityValuations = {
						updated: 0,
						skippedReason: 'error',
						metrics: [],
					};
				}
			}
		}

		// 9. Family-history agent (LAST hydrate stage) — SearXNG buckets + LEAD_ONLY staging.
		// Runs after entity link / tenure / valuations; never mints hard SPOUSE from CAD/aggregators.
		if (
			detail.profile.profileType === 'person' &&
			envFamilyHistoryOnHydrate() &&
			!personMultiMatchBareStub
		) {
			const fhMeta = (detail.profile.metadata || {}) as Record<string, unknown>;
			const thinLockedNoSitus =
				fhMeta.thinStub === true &&
				fhMeta.summaryLocked === true &&
				fhMeta.ollamaEnrichSkip === true &&
				!(detail.locations || []).some((l) =>
					Boolean(
						(l as { raw?: string; city?: string; line1?: string }).raw ||
							(l as { city?: string }).city ||
							(l as { line1?: string }).line1,
					),
				);
			const familyHistoryHold =
				fhMeta.familyHistoryHold === true ||
				fhMeta.step4CrawlHold === true ||
				(fhMeta.highNameCollisionRisk === true && fhMeta.thinStub === true);
			if (familyHistoryHold) {
				status.stages.familyHistory = {
					ran: false,
					ok: true,
					searxOnly: true,
					leads: 0,
					edges: 0,
					promoteIds: 0,
					durationMs: 0,
					error: 'skipped_high_collision_or_crawl_hold',
				};
			} else if (!thinLockedNoSitus) {
				const searxOnly = !envFamilyHistoryFullToolLoop();
				setStep(
					9,
					searxOnly
						? 'Family-history search (SearXNG buckets · LEAD_ONLY)'
						: 'Family-history agent (SearXNG + Ollama tools · LEAD_ONLY)',
					autoModel,
				);
				try {
					const fh = await runFamilyHistoryResearch({
						slug: detail.profile.slug,
						model: autoModel,
						searxOnly,
						persistStaging: true,
						maxToolIterations: searxOnly ? 1 : 4,
						onProgress: (info) => {
							const label = info.detail || info.phase;
							status.currentStep = label;
							updateOllamaActivity(activityId, {
								step: label,
								stepNumber: 9,
								totalSteps: 8,
							});
						},
					});
					const leads = fh.extraction?.quarantined_family_leads || [];
					const edges = fh.extraction?.verified_edges || [];
					status.stages.familyHistory = {
						ran: true,
						ok: Boolean(fh.ok),
						searxOnly,
						leads: leads.length,
						edges: edges.length,
						promoteIds: (fh.promoteIds || []).length,
						durationMs: fh.durationMs,
						error: fh.ok ? null : fh.error || 'family-history failed',
					};
					// Soft-mint LEAD_ONLY relatives now that entity discovery (step 6) already finished.
					detail = getProfileDetail(profileId) || detail;
					const seenNames = new Set([normalizeText(detail.profile.name)]);
					for (const lead of leads.slice(0, 12)) {
						const kinName = stripCareOfFromPersonName(String(lead.name || '').replace(/\s+/g, ' ').trim());
						if (!kinName || kinName.length < 3) continue;
						const tokens = kinName
							.replace(/^(?:mr|mrs|ms|miss|dr)\.?\s+/i, '')
							.trim()
							.split(/\s+/)
							.filter((t) => t.replace(/[^a-z]/gi, '').length >= 2);
						if (tokens.length < 2) continue;
						const key = normalizeText(kinName);
						if (seenNames.has(key)) continue;
						seenNames.add(key);
						const roleHint =
							lead.possible_role === 'sibling'
								? 'SOFT_SIBLING_LEAD'
								: lead.possible_role === 'elder_relative'
									? 'SOFT_PARENT_LEAD'
									: 'AGGREGATOR_RELATIVE_LEAD';
						const snippet = String(lead.evidence_snippet || lead.source_url || '')
							.replace(/\s+/g, ' ')
							.trim()
							.slice(0, 240);
						try {
							const res = await matchUpdateOrCreateDiscoveredEntity(
								refineFamilyRelation({
									name: kinName,
									profileType: 'person',
									role: `${roleHint} — LEAD_ONLY (RequireBeforeEdge)`,
									affiliation: lead.city_state || null,
									location: lead.city_state || null,
									milestone: snippet
										? `[family_history/${lead.requires_verification}] "${snippet}"`
										: `[family_history] LEAD_ONLY — needs ${lead.requires_verification}`,
									relationType: 'affiliated_with',
								}),
								detail,
							);
							if (res.action === 'updated') {
								status.stages.entitiesDiscovered.matchedUpdated += 1;
								if (res.slug) status.stages.entitiesDiscovered.slugs.push(res.slug);
							} else if (res.action === 'created') {
								status.stages.entitiesDiscovered.created += 1;
								if (res.slug) status.stages.entitiesDiscovered.slugs.push(res.slug);
							}
						} catch {
							/* continue on single FH lead failure */
						}
					}
					try {
						updateProfileFields(profileId, {
							metadata: {
								familyHistoryAt: new Date().toISOString(),
								familyHistoryJobId: fh.jobId,
								familyHistorySearxOnly: searxOnly,
								quarantinedFamilyLeads: leads.slice(0, 20),
								familyHistoryVerifiedEdges: edges.slice(0, 12),
								familyHistoryPromoteIds: fh.promoteIds || [],
							},
						});
					} catch {
						/* non-fatal */
					}
				} catch (err: unknown) {
					status.stages.familyHistory = {
						ran: true,
						ok: false,
						searxOnly: !envFamilyHistoryFullToolLoop(),
						leads: 0,
						edges: 0,
						promoteIds: 0,
						durationMs: 0,
						error: err instanceof Error ? err.message : String(err),
					};
				}
			} else {
				status.stages.familyHistory = {
					ran: false,
					ok: true,
					searxOnly: true,
					leads: 0,
					edges: 0,
					promoteIds: 0,
					durationMs: 0,
					error: 'skipped_thin_locked_stub_without_situs',
				};
			}
		}

		status.status = 'completed';
		status.currentStep = null;
		status.finishedAt = new Date().toISOString();
		saveStatusMetadata(profileId, status);
		if (stagingJobId) {
			finishStagingJob(stagingJobId, {
				status: 'completed',
				step: 'completed',
				metrics: { stages: status.stages, model: status.model },
			});
		}
		if (pipelineTrace) {
			try {
				const val = status.stages.entityValuations;
				pipelineTrace.complete({
					status: 'ok',
					summary: `Completed · model ${status.model || '—'}`,
					promoteSummary: [
						'Promoted to profiles.sqlite',
						val?.updated != null ? `+${val.updated} valuations` : null,
						status.stages.entitiesDiscovered?.created != null
							? `+${status.stages.entitiesDiscovered.created} entities created`
							: null,
						status.stages.internetCrawl?.milestonesAdded != null
							? `+${status.stages.internetCrawl.milestonesAdded} milestones`
							: null,
					]
						.filter(Boolean)
						.join(' · '),
					diff: {
						pipeline_status: { before: 'running', after: 'completed' },
					},
				});
			} catch {
				/* ignore */
			}
		}
		return status;
	} catch (error: unknown) {
		const stopped = error instanceof ResearchStopAbortError;
		status.status = stopped ? 'cancelled' : 'failed';
		status.currentStep = null;
		status.error = error instanceof Error ? error.message : String(error);
		status.finishedAt = new Date().toISOString();
		saveStatusMetadata(profileId, status);
		if (stagingJobId) {
			finishStagingJob(stagingJobId, {
				status: stopped ? 'cancelled' : 'failed',
				error: status.error,
				step: status.currentStep || (stopped ? 'cancelled' : 'failed'),
				metrics: { stages: status.stages, model: status.model },
			});
		}
		if (pipelineTrace) {
			try {
				pipelineTrace.complete({
					status: 'error',
					summary: stopped ? 'Cancelled' : `Failed: ${status.error}`,
					promoteSummary: stopped ? 'Run cancelled — no promote' : 'Failed before promote',
				});
			} catch {
				/* ignore */
			}
		}
		return status;
	} finally {
		finishOllamaActivity(activityId);
		releaseAutoResearchSlot(state, profileId);
		state.lastFinishedAt.set(profileId, Date.now());
	}
}
