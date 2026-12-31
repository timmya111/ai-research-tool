import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import {
	looksLikeBlockedOrEmptyPage,
	ollamaCloudWebEnabled,
	ollamaWebFetch,
} from '@/lib/research/ollamaWeb';
import { createBryanFilingChart, createLogo } from '@/lib/research/charts';
import { inspectCanvasSnapshot, type CanvasSnapshot } from '@/lib/research/canvasSnapshot';
import { lookupBrokercheckIndividual } from '@/lib/research/brokercheckLookup';
import { lookupFirmConnections } from '@/lib/research/firmConnectionsLookup';
import { searchAuthorityTimelines } from '@/lib/research/authorityTimelineSearch';
import { searchCdcCovidTimeline } from '@/lib/research/cdcCovidTimelineSearch';
import { searchConcealmentScrubs } from '@/lib/research/concealmentScrubSearch';
import { searchDodCovidTimeline } from '@/lib/research/dodCovidTimelineSearch';
import { searchIwmConflictTimeline } from '@/lib/research/iwmConflictTimelineSearch';
import { searchRegionalHistory } from '@/lib/research/regionalHistorySearch';
import { searchEntityDossiers } from '@/lib/research/entityDossierSearch';
import { searchGeminiQa } from '@/lib/research/geminiQaSearch';
import { searchFinraSidecar } from '@/lib/research/finraSidecarSearch';
import { searchDigitalEarth } from '@/lib/research/digitalEarthSearch';
import { searchMeta25 } from '@/lib/research/meta25Search';
import { searchPhysicsCongress } from '@/lib/research/physicsCongressSearch';
import { searchPqwItmo } from '@/lib/research/pqwItmoSearch';
import { searchTwdbTrinity } from '@/lib/research/twdbTrinitySearch';
import { searchWikipedia } from '@/lib/research/wikipediaSearch';
import { searchWeb } from '@/lib/research/webSearch';
import {
	applyGeminiAlignmentTriageTool,
	enrichProfileTool,
	findProfileAlignmentsTool,
	getProfileTimelineTool,
	searchProfilesTool,
	triageProfileAlignmentTool,
	upsertProfileTool,
	listTimelineMilestoneCandidatesTool,
	triageTimelineMilestoneTool,
} from '@/lib/research/profileAlignmentTools'
import { analyzeSurnameTreeOverlapTool } from '@/lib/research/surnameTreeOverlap';
import { verifyPersonIdentityTool } from '@/lib/research/profiles/ollamaIdentityVerify';
import { saveNoteTool } from '@/lib/research/profiles/notes';
import { resolveKnowledgeProjectId } from '@/lib/research/knowledge/projects';
import { retrieve } from '@/lib/research/knowledge/retrieve';
import type { KnowledgeSourceType } from '@/lib/research/knowledge/types';

export type ResearchToolName =
	| 'fetch_url'
	| 'current_time'
	| 'inspect_canvas_graph'
	| 'search_finra_sidecar'
	| 'lookup_brokercheck'
	| 'lookup_firm_connections'
	| 'search_authority_timelines'
	| 'search_cdc_covid_timeline'
	| 'search_dod_covid_timeline'
	| 'search_iwm_conflict_timeline'
	| 'search_regional_history'
	| 'search_gemini_qa'
	| 'search_entity_dossiers'
	| 'analyze_surname_tree_overlap'
	| 'search_profiles'
	| 'get_profile_timeline'
	| 'find_profile_alignments'
	| 'triage_profile_alignment'
	| 'apply_gemini_alignment_triage'
	| 'list_timeline_milestone_candidates'
	| 'triage_timeline_milestone'
	| 'enrich_profile'
	| 'upsert_profile'
	| 'save_note'
	| 'verify_person_identity'
	| 'search_concealment_scrubs'
	| 'search_twdb_trinity'
	| 'search_digital_earth'
	| 'search_pqw_itmo'
	| 'search_meta25'
	| 'search_physics_congress'
	| 'search_wikipedia'
	| 'web_search'
	| 'search_knowledge'
	| 'chart_filings'
	| 'make_logo';

export type ResearchToolContext = {
	canvasSnapshot?: CanvasSnapshot | null;
	projectId?: string | null;
};

export const RESEARCH_TOOL_DEFINITIONS = [
	{
		type: 'function' as const,
		function: {
			name: 'search_regional_history',
			description:
				'Search the local Regional History corpus (.data/regional-history-corpus): (1) New York & Boston financial history (Wall Street, NYSE, Buttonwood, NY/Boston Fed, State Street, Fidelity, BNY, JPM, Goldman, panics/crashes), (2) NY & Boston labor/union history (Lawrence Bread & Roses, Boston Police Strike, Lowell Mill Girls, Triangle Fire, ILGWU, ILA, IWW, AFL), (3) regional conflicts in NY & Boston (King Philip’s War, Boston Massacre/Tea Party, Lexington/Concord, Siege of Boston, NY/NJ Campaign, Shays’ Rebellion, Draft Riots, Wall Street Bombing, 9/11), and (4) Dallas–Fort Worth military/defense/industrial tech companies (Bell Textron, Halliburton, Rockwell Collins / Collins Aerospace, Emerson Electric, Tubacex, Lockheed Martin, Air Force Plant 4, Texas Instruments, Vought/LTV, L3Harris/E-Systems, RTX, General Dynamics) with SEC EDGAR CIK/former-name metadata.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (company, union, bank, conflict, founder, date, city)' },
					track: {
						type: 'string',
						description:
							'Optional filter: ny_boston_finance | ny_boston_labor_unions | ny_boston_conflicts | dfw_military_tech',
					},
					profileType: {
						type: 'string',
						description: 'Optional: person | firm | nonprofit | government | historic_event',
					},
					fromYear: { type: 'number', description: 'Optional start year filter' },
					toYear: { type: 'number', description: 'Optional end year filter' },
					includeArticleText: { type: 'boolean', description: 'Include longer article excerpt' },
					limit: { type: 'number', description: 'Max hits (default 12, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_iwm_conflict_timeline',
			description:
				'Search the local Imperial War Museums (IWM) Timeline of Conflict Since 1914 corpus (.data/iwm-conflict-timeline): 36 major conflicts (1899 Boer War through Ukraine/Syria/Yemen/ISIS) plus 26 full linked IWM /history/* overview articles (WWI outbreak, post-WWI Europe, WWII causes, Cold War, Malayan/Kenya/Cyprus/Aden Emergencies, Suez, Falklands, Troubles, Bosnia, Gulf, Afghanistan, Iraq, Ukraine, etc.).',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (conflict name, country, person, date, topic)' },
					fromYear: { type: 'number', description: 'Optional start year filter (e.g. 1914)' },
					toYear: { type: 'number', description: 'Optional end year filter (e.g. 1945)' },
					region: {
						type: 'string',
						description: 'Optional region filter: Europe | Middle East | South & East Asia | Africa | South Atlantic | United Kingdom | Global',
					},
					section: {
						type: 'string',
						description: 'Optional full-site section filter: history | research | learning | iwm-institute | collections | memorials | podcasts | visits',
					},
					ongoingOnly: { type: 'boolean', description: 'If true, only return conflicts marked ongoing / to date' },
					includeArticleText: { type: 'boolean', description: 'Include longer article excerpt from local markdown digest' },
					limit: { type: 'number', description: 'Max hits (default 15, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'analyze_surname_tree_overlap',
			description:
				'Deterministic ASCII family/firm tree overlap for a surname token against profiles.sqlite. Use when the user asks whether family and/or firm trees overlap, wants an ASCII hierarchy of surname profiles, or the closest approaches if none overlap (e.g. Sveda). Returns markdown with verdict, overlaps, per-person trees, surname-named orgs, and hygiene fences. Do NOT invent kinship from shared surname; prefer this over web_search.',
			parameters: {
				type: 'object',
				properties: {
					surname: { type: 'string', description: 'Surname / token (e.g. Sveda, Macek). Required.' },
					limitPeople: { type: 'number', description: 'Max people (default 40, max 80)' },
				},
				required: ['surname'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_profiles',
			description:
				'Search the unified canonical Entity Profile & Alignment store (.data/profiles/profiles.sqlite) spanning people, firms, universities, non-profits, government agencies, subject matters, and historic events across ALL local corpora (entity dossiers, FINRA rosters, WEF AMNC, CDC/DoD COVID timelines, authority timelines, physics/quantum/metamaterials conferences, TWDB aquifer, USGS seismic, NOAA tornadoes, and county deeds). Pass slug for full dossier with aliases, identifiers, locations, links, and alignments. For "list all X names in the app / profiles store" inventory asks: call once with query + profileType (usually person) and limit=100; answer from names[] (name/slug substring matches) only — ignore related FTS neighbors; no web.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keyword, name, alias, CRD, ticker, or topic query' },
					slug: {
						type: 'string',
						description: 'Exact profile id or slug (e.g. historic_event:covid-19-pandemic-response, firm:halliburton)',
					},
					profileType: {
						type: 'string',
						description:
							'Optional filter: person | firm | education | nonprofit | medical_hospital | government | historic_event | actors | narratives | all',
					},
					tag: {
						type: 'string',
						description:
							'Optional main-category tag filter (great for person profiles): firm | education | nonprofit | medical_hospital | government | historic_event',
					},
					corpus: {
						type: 'string',
						description: 'Optional source corpus filter (e.g. wef-amnc, finra-rosters, cdc-covid-timeline, dod-covid-timeline)',
					},
					geo: { type: 'string', description: 'Optional location filter (city, county, state, or country)' },
					status: { type: 'string', description: 'Optional: pinned | active | candidate | archived' },
					limit: { type: 'number', description: 'Max hits (default 15, max 100). Use 100 for surname/inventory lists.' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'get_profile_timeline',
			description:
				'Retrieve the merged multi-source timeline for any profile (especially a historic_event), grouped by source angle (civilian_health, defense_dod, law_enforcement, land_records, academic_research, geophysical, policy, etc.). Automatically detects chronological timeline gaps and returns cross-source gap-fill leads from other corpora and knowledge.sqlite.',
			parameters: {
				type: 'object',
				properties: {
					profile: {
						type: 'string',
						description: 'Profile id, slug, or name (e.g. historic_event:covid-19-pandemic-response or "Authority Initiatives")',
					},
					from: { type: 'string', description: 'Optional start date YYYY-MM-DD' },
					to: { type: 'string', description: 'Optional end date YYYY-MM-DD' },
					angle: {
						type: 'string',
						description:
							'Optional angle filter: civilian_health | defense_dod | regulatory_finra | law_enforcement | land_records | academic_research | geophysical | corporate | policy',
					},
					corpus: { type: 'string', description: 'Optional corpus filter' },
					minGapDays: { type: 'number', description: 'Minimum days to flag a timeline gap (default 30)' },
					detectGaps: { type: 'boolean', description: 'Detect chronological gaps & surface gap-fill leads (default true)' },
					fillFromKnowledge: { type: 'boolean', description: 'Also search knowledge.sqlite for gap-fill leads (default true)' },
					limit: { type: 'number', description: 'Max timeline entries to return (default 35, max 80)' },
				},
				required: ['profile'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'find_profile_alignments',
			description:
				'Query cross-source alignment candidates across all corpora (shared IDs, aliases, geo co-location, county filings, knowledge hits, etc.). Returns score/pct, left/right entity id+name+type, rationale, evidence, matchingSignals, and conflictOrPenaltyCues. For Gemini lowest-% review: sort=score_asc, orderMode=score_only, status=proposed, limit=25, includeRules=true (optional maxScore=0.15). Also available as GET /api/gemini/alignments.',
			parameters: {
				type: 'object',
				properties: {
					profile: { type: 'string', description: 'Optional profile id, slug, or name to scope alignments' },
					kind: {
						type: 'string',
						description:
							'Optional: same_entity_alias | shared_identifier | cross_source_mention | timeline_gap_bridge | co_occurrence_time_geo | building_colocation | block_colocation | city_colocation | shared_affiliation | county_filing_match | knowledge_store_match | angle_comparison | possible_match_name_only',
					},
					status: { type: 'string', description: 'Optional: proposed | confirmed | dismissed' },
					cautionTier: { type: 'string', description: 'Optional: observation | closer_look | stronger_indicator' },
					minScore: { type: 'number', description: 'Optional minimum confidence score 0..1' },
					maxScore: {
						type: 'number',
						description: 'Optional maximum confidence score 0..1 (weak/borderline band, e.g. 0.15)',
					},
					sort: {
						type: 'string',
						description: 'score_asc (weakest first, for Gemini low-% review) | score_desc (default)',
					},
					orderMode: {
						type: 'string',
						description:
							'score_only (pure score order; use with score_asc for Gemini) | status_then_score (default)',
					},
					offset: { type: 'number', description: 'Chunk offset (default 0); use with hasMore/nextOffset' },
					limit: { type: 'number', description: 'Chunk size (default 20, max 250)' },
					includeRules: {
						type: 'boolean',
						description: 'Include scoring & candidate-blocking rules brief (default false)',
					},
					reviewFormat: {
						type: 'boolean',
						description: 'Rich review rows with pct/signals/cues (default true)',
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'list_timeline_milestone_candidates',
			description:
				'List proposed (default) timeline milestone appends from news/enrich matching. High-confidence matches auto-append; medium land here for review. Same as GET /api/profiles/timeline-milestones.',
			parameters: {
				type: 'object',
				properties: {
					status: {
						type: 'string',
						description: 'proposed | accepted | dismissed | all (default proposed)',
					},
					profileId: { type: 'string', description: 'Filter by target profile id/slug' },
					limit: { type: 'number', description: 'Max rows (default 50, max 250)' },
					offset: { type: 'number', description: 'Pagination offset' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'triage_timeline_milestone',
			description:
				'Accept (append Overview+Timeline rail) or dismiss a medium-confidence timeline milestone candidate. Same as POST /api/profiles/timeline-milestones.',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', description: 'accept | dismiss' },
					id: { type: 'string', description: 'timeline_milestone_candidates id' },
				},
				required: ['action', 'id'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'triage_profile_alignment',
			description:
				'Accept, dismiss, merge, or reset an alignment candidate. accept/confirm marks confirmed and auto-merges shared_identifier pairs unless autoMerge=false. dismiss marks noise. merge consolidates two profiles (keepId+mergeId or infer from alignment id). Use dryRun=true to preview. Same as POST /api/gemini/alignments.',
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						description: 'accept | confirm | dismiss | merge | propose',
					},
					id: { type: 'string', description: 'Alignment candidate id' },
					keepId: { type: 'string', description: 'Profile to keep (merge action)' },
					mergeId: { type: 'string', description: 'Profile to absorb (merge action)' },
					preferKeep: {
						type: 'boolean',
						description: 'Honor keepId even if merge side has more official IDs',
					},
					force: {
						type: 'boolean',
						description: 'Allow merge despite conflicting major IDs (dangerous)',
					},
					autoMerge: {
						type: 'boolean',
						description:
							'On accept of shared_identifier, also merge profiles (default true)',
					},
					dryRun: { type: 'boolean', description: 'Preview without writing (default false)' },
					note: { type: 'string', description: 'Optional rationale from the reviewer' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'apply_gemini_alignment_triage',
			description:
				'Apply a pasted Gemini alignment-triage.v1 JSON bundle (recommendations[] of merge|accept|dismiss|propose). Use when the user pastes schemaVersion "alignment-triage.v1" from cloud Gemini / the Alignments copy-prompt. Prefer dryRun=true first on large bundles. accept defaults autoMerge=false unless the row sets autoMerge true.',
			parameters: {
				type: 'object',
				properties: {
					bundle: {
						type: 'string',
						description:
							'Full alignment-triage.v1 JSON object (string or object). May include markdown fences.',
					},
					json: {
						type: 'string',
						description: 'Alias for bundle',
					},
					paste: {
						type: 'string',
						description: 'Alias for bundle (raw chat paste)',
					},
					dryRun: {
						type: 'boolean',
						description: 'Preview each action without writing (default false)',
					},
					limit: {
						type: 'number',
						description: 'Max recommendations to process (default 200, max 500)',
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'verify_person_identity',
			description:
				'Run strict multi-signal person identity verification (deterministic strict ID / middle-initial / lifespan conflict checks + local Ollama forensic crosswalk) to determine whether a candidate person mention (e.g. a dam owner, county deed grantor/grantee, or article mention with a common name like "Bob Simpson") truly matches an existing person profile. Returns verdict (verified_same_person | different_person | needs_more_evidence), confidence, commonNameRisk, matchedSignals, conflicts, verificationGaps, and rationale. Never merges on name-only or single weak geo matches.',
			parameters: {
				type: 'object',
				properties: {
					profile: { type: 'string', description: 'Existing profile id, slug (e.g. person:bob-r-simpson), or name' },
					candidateName: { type: 'string', description: 'Candidate person name from the deed/dam/source record' },
					candidateContext: { type: 'string', description: 'Full factual context from the candidate record (dam/ranch/deed details, river, county, state, employer, entities)' },
					candidateCounty: { type: 'string', description: 'Optional county (e.g. Palo Pinto County)' },
					candidateState: { type: 'string', description: 'Optional state (e.g. TX or Texas)' },
					candidateFirms: { type: 'array', items: { type: 'string' }, description: 'Optional associated firms/entities/ranches' },
					candidateIdentifiers: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								scheme: { type: 'string' },
								value: { type: 'string' },
							},
						},
						description: 'Optional strict identifiers (finra_crd, orcid, wikidata, okcr_instrument, source_id)',
					},
				},
				required: ['profile', 'candidateName', 'candidateContext'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'enrich_profile',
			description:
				'Research and fill missing details on a captured entity profile (person, firm, education, nonprofit, medical_hospital, government, historic_event) across local offline Wikipedia, FINRA BrokerCheck (by CRD), local knowledge.sqlite county deeds / Research Drive, and Bryan County UCC filings. Strictly enforces identity validation: merges data ONLY when corroborated by identifier or (exact/fuzzy/initials name + address, firm/employer, military base, or institution). Name-only matches are NEVER merged — they are saved as possible_match_name_only notes.',
			parameters: {
				type: 'object',
				properties: {
					profile: { type: 'string', description: 'Profile id, slug (e.g. person:alex-karp), or name' },
					includeWikipedia: { type: 'boolean', description: 'Search local offline Wikipedia (default true)' },
					includeBrokercheck: { type: 'boolean', description: 'Lookup FINRA BrokerCheck if CRD present (default true)' },
					includeKnowledge: { type: 'boolean', description: 'Search local knowledge.sqlite county deeds/Research Drive (default true)' },
					includeBryanUcc: { type: 'boolean', description: 'Search Bryan County UCC filings (default true)' },
				},
				required: ['profile'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'upsert_profile',
			description:
				'Create or update a canonical entity profile in the app Profiles store when the user pastes founding/start dates, end/status, merger/predecessor history, street address/HQ, EIN/URL, aliases, employment/career history, or asks to add firms/people/orgs to the data. Prefer search_profiles first to reuse an existing slug. Include locations[] and identifiers[] on the FIRST call when the paste has them (do not defer address/EIN). For updates, slug alone is enough — omit name if it contains & (breaks Ollama tool XML). Use endDate="" to clear a wrong end on still-active firms. Employment/career: pass links[] with relationType=employed_by (or alumni_or_faculty for schools), peerName/peerType (firm|government|nonprofit|education), roleLabel, startDate, endDate — one link per dated stint (e.g. each gubernatorial term separately). Do NOT stuff employment into metadata.notes. When updating an existing person, OMIT summary unless the user asked to rewrite it — a short summary wipe removes the Overview ## Timeline / ### Timeline section (the tool will try to preserve Timeline blocks, but omit summary for employment-only edits). Other links: owned_by (subsidiary→parent), business_tie (predecessor/successor/merger with roleLabel), affiliated_with. Pass createPeerIfMissing=true (default) to create missing related orgs. Does NOT replace enrich_profile (Wikipedia/BrokerCheck research).',
			parameters: {
				type: 'object',
				properties: {
					profileType: {
						type: 'string',
						description: 'person | firm | education | nonprofit | medical_hospital | government | region | structure | historic_event (default firm)',
					},
					name: {
						type: 'string',
						description:
							'Canonical display name (required on create). Optional on update when slug is provided — omit or replace & with "and" if the name has ampersands.',
					},
					slug: {
						type: 'string',
						description:
							'Exact slug (e.g. firm:love-beal-nixon-p-c). Prefer this on updates; auto-derived from name when omitted on create.',
					},
					summary: { type: 'string', description: 'Short dossier summary including status and merger notes' },
					startDate: {
						type: 'string',
						description: 'Founded/start/birth date (YYYY, YYYY-MM, or YYYY-MM-DD). Pass empty string to clear.',
					},
					endDate: {
						type: 'string',
						description:
							'Dissolved/end/death date, or empty string/null-equivalent "" to clear end for an active firm that previously had a wrong end date.',
					},
					status: { type: 'string', description: 'pinned | active | candidate | archived (default pinned)' },
					aliases: {
						type: 'array',
						description: 'Alternate / former names. Strings or {alias, kind} where kind is name|former_name|acronym|ticker|…',
						items: {
							type: 'object',
							properties: {
								alias: { type: 'string' },
								kind: { type: 'string' },
							},
						},
					},
					locations: {
						type: 'array',
						description: 'HQ / associated locations',
						items: {
							type: 'object',
							properties: {
								raw: { type: 'string' },
								role: { type: 'string', description: 'hq | associated | branch | …' },
								city: { type: 'string' },
								state: { type: 'string' },
								country: { type: 'string' },
							},
						},
					},
					identifiers: {
						type: 'array',
						description:
							'Registry IDs / URLs. Person-strong: finra_crd, sec_cik, us_ssn, us_itin, national_tin, national_id, orcid, isni, viaf, npi, us_passport, driver_license, wikidata. Firm also: irs_ein, ticker, cusip, … (no phone scheme — put phone in summary/metadata)',
						items: {
							type: 'object',
							properties: {
								scheme: { type: 'string' },
								value: { type: 'string' },
							},
						},
					},
					links: {
						type: 'array',
						description: 'Related entities (parents, predecessors, successors)',
						items: {
							type: 'object',
							properties: {
								peerName: { type: 'string' },
								peerSlug: { type: 'string' },
								peerType: { type: 'string' },
								relationType: {
									type: 'string',
									description: 'owned_by | business_tie | affiliated_with | …',
								},
								roleLabel: { type: 'string' },
								startDate: { type: 'string' },
								endDate: { type: 'string' },
								note: { type: 'string' },
								createPeerIfMissing: { type: 'boolean' },
							},
						},
					},
					metadata: { type: 'object', description: 'Optional extra metadata bag (industry, sector, notes)' },
					sourceCorpus: {
						type: 'string',
						description: 'Corpus tag (default chat-upsert-profile)',
					},
					createPeerIfMissing: {
						type: 'boolean',
						description: 'Create missing link peers by name/slug (default true)',
					},
					dryRun: { type: 'boolean', description: 'If true, validate/plan without writing' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'save_note',
			description:
				'Save a research note into the Profiles Notes tab. Use when the user message has a Notes category lock (/notes or /note) or explicitly asks to save a note. Pass a short title and the full note body (keep ASCII diagrams intact).',
			parameters: {
				type: 'object',
				properties: {
					title: { type: 'string', description: 'Short note title' },
					body: { type: 'string', description: 'Full note body (preserve line breaks / ASCII art)' },
					id: { type: 'string', description: 'Existing note id to update (optional)' },
					source: { type: 'string', description: 'Source tag (default chat-save-note)' },
					linkedProfileId: { type: 'string', description: 'Optional linked profile id' },
				},
				required: ['body'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'chart_filings',
			description:
				'Build a shareable chart image of Bryan County OKCountyRecords filings from the local knowledge store (counts over time or by document type). Default format is PNG for easy online sharing. Use format=jpeg for JPG, or format=svg only when the user wants a vector/logo-style export. Returns an imageUrl to embed as markdown ![title](url).',
			parameters: {
				type: 'object',
				properties: {
					kind: {
						type: 'string',
						description: 'volume (default: counts over time) | by_type (document type breakdown)',
					},
					period: {
						type: 'string',
						description: 'For volume charts: day | week | month (default month)',
					},
					from: {
						type: 'string',
						description: 'Optional start date YYYY-MM-DD or YYYY-MM',
					},
					to: {
						type: 'string',
						description: 'Optional end date YYYY-MM-DD or YYYY-MM',
					},
					docType: {
						type: 'string',
						description: 'Optional instrument filter, e.g. MTG, WD, REL MTG, UCC',
					},
					format: {
						type: 'string',
						description: 'png (default, shareable) | jpeg | svg (vector; prefer make_logo for logos)',
					},
					projectId: {
						type: 'string',
						description:
							'Optional UUID or project name. Prefer omitting this so the active request project is used.',
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'make_logo',
			description:
				'Create a simple wordmark/logo image. Default format is SVG (vector) for logos. Pass format=png or jpeg when the user wants a raster logo to share online. Returns an imageUrl to embed as markdown.',
			parameters: {
				type: 'object',
				properties: {
					text: { type: 'string', description: 'Primary logo text / wordmark' },
					subtitle: { type: 'string', description: 'Optional secondary line' },
					format: {
						type: 'string',
						description: 'svg (default for logos) | png | jpeg',
					},
				},
				required: ['text'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_knowledge',
			description:
				'Search the local knowledge store for the active project (saved chats with tool digests, fetched pages, notes). Use for prior Q&A, CRDs, URLs, or notes. Local disk only.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Natural language or keyword query' },
					limit: { type: 'number', description: 'Max hits (default 5, max 12)' },
					sourceType: {
						type: 'string',
						description: 'Optional filter: chat | fetch | note | file | image | any (default any)',
					},
					projectId: {
						type: 'string',
						description: 'Optional; defaults to the active project from the request context',
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_finra_sidecar',
			description:
				'Resolve FINRA/SEC identity from **local Redis only** (redis://127.0.0.1:6379 / /home/lenny/Dev/db). Pass a numeric Firm or Individual CRD — name search against the Vercel gzip flat-file sidecars is disabled. Numeric CRDs probe BOTH finra:firm+sec:firm and finra:individual+sec:individual. Hits are labeled entity/crdKind=firm|individual with display “Firm CRD#” or “Individual CRD#”. For BrokerCheck deep individual history / exams use lookup_brokercheck; for firm rosters use lookup_firm_connections. Prefer this for FINRA identity; use inspect_canvas_graph only for what is on-screen.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Person/firm name or numeric CRD to look up',
					},
					registry: {
						type: 'string',
						description: 'finra | sec | both (default both)',
					},
					entity: {
						type: 'string',
						description:
							'individual | firm | both (default both). Prefer firm when the CRD is known to be a firm (dashboard/firm/{crd}); individual for a person CRD.',
					},
					limit: {
						type: 'number',
						description: 'Max hits to return (default 8, max 25)',
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'lookup_brokercheck',
			description:
				'Fetch full BrokerCheck INDIVIDUAL detail by numeric person CRD: previous + current employment history, exams, disclosure flags, and scopes. Also pulls AdviserInfo when available. Do NOT pass a firm CRD here (e.g. 288811 is a Firm CRD — use search_finra_sidecar entity=firm or lookup_firm_connections). Use for person employment history / registration history / exams. Does NOT require the node-graph checkbox or a canvas snapshot.',
			parameters: {
				type: 'object',
				properties: {
					crd: {
						type: 'string',
						description: 'Numeric INDIVIDUAL (person) CRD, e.g. 1085996 — not a firm CRD',
					},
					includeAdviserInfo: {
						type: 'boolean',
						description: 'Also fetch AdviserInfo SEC IA detail (default true)',
					},
				},
				required: ['crd'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'lookup_firm_connections',
			description:
				'List person CRDs currently indexed on a firm from local FINRA Redis firm-connections:firm:{id} (living firm-side index at redis://127.0.0.1:6379 / /home/lenny/Dev/db; updated over time, may be incomplete). Redis-only — no visualizer HTTP fallback. firmCrd must be a Firm CRD, not an individual CRD. Use for “who is linked to firm X” / roster index questions — NOT as full employment history. For true dated employment (start/end, previous firms, branches) use the person: search_finra_sidecar (by CRD) / lookup_brokercheck / Profiles registered_at after individual ingest. Does NOT require the node-graph checkbox. Returns a page of Name :: Individual CRD# rows; snapshot also saved under .data/finra-rosters/.',
			parameters: {
				type: 'object',
				properties: {
					firmCrd: {
						type: 'string',
						description: 'Numeric FIRM CRD, e.g. 291361 or 288811 (not an individual person CRD)',
					},
					bucket: {
						type: 'string',
						description: 'current | previous | all (default all)',
					},
					limit: {
						type: 'number',
						description: 'Max people to return inline (default 50, max 500)',
					},
					offset: {
						type: 'number',
						description: 'Skip this many matched rows for pagination (default 0)',
					},
					query: {
						type: 'string',
						description: 'Optional name/CRD/address substring filter',
					},
					saveFull: {
						type: 'boolean',
						description: 'Write full roster JSON+Markdown under .data/finra-rosters/ (default true)',
					},
				},
				required: ['firmCrd'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_authority_timelines',
			description:
				'Search the local Authority Initiatives timeline (.data/authority-timelines): ICE/DHS/DEA/WH EO promo and signed-directive events with domestic/international audience tags and OK–TX corridor geos. Use for agency promo timelines, EO alignment, heavy-focus cities/counties. Source-linked leads only.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Keywords (agency names, cities, ops, EO topics)',
					},
					agency: {
						type: 'string',
						description: 'Optional agency filter: ICE | DHS | DEA | WH | CBP | FBI | DOD | NGB',
					},
					from: { type: 'string', description: 'Optional start date YYYY-MM-DD' },
					to: { type: 'string', description: 'Optional end date YYYY-MM-DD' },
					materialType: {
						type: 'string',
						description:
							'Optional: promo_campaign | press_release | signed_directive | joint_operation | recruitment | international_outreach | other',
					},
					corridorOnly: {
						type: 'boolean',
						description: 'If true, only events tagged with OK–TX corridor geos',
					},
					limit: { type: 'number', description: 'Max hits (default 12, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_cdc_covid_timeline',
			description:
				'Search the local CDC Museum COVID-19 timeline (.data/cdc-covid-timeline): dated events for diseases, variants/strains, vaccines, treatments/therapeutics, pharma/companies, named persons, agencies, and funding/$ figures as worded on the CDC page. Use for COVID chronology, Warp Speed, Remdesivir pricing, Omicron/Delta, Moderna/Pfizer/J&J/AstraZeneca. CDC narrative leads only — not a full SEC/pharma P&L corpus. No literal “superstrain” term on this page; use entityType=variant.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Keywords (vaccine, Omicron, Pfizer, Remdesivir, Fauci, CARES, …)',
					},
					from: { type: 'string', description: 'Optional start date YYYY-MM-DD' },
					to: { type: 'string', description: 'Optional end date YYYY-MM-DD' },
					entityType: {
						type: 'string',
						description:
							'Optional: company | person | vaccine | treatment | variant | disease | org',
					},
					entity: {
						type: 'string',
						description: 'Optional entity name substring (e.g. Moderna, Omicron, Fauci)',
					},
					financialsOnly: {
						type: 'boolean',
						description: 'If true, only events with dollar/funding mentions',
					},
					limit: { type: 'number', description: 'Max event hits (default 12, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_dod_covid_timeline',
			description:
				'Search the local DoD / War.gov Coronavirus Response Timeline (.data/dod-covid-timeline): DOD Response, Federal Response, Virus Progression, and Vaccine filter events (Force Health Protection, mandates, Warp Speed, USNORTHCOM/FEMA/DLA support, vaccine EUAs). Pair with search_cdc_covid_timeline for civilian CDC narrative. Live war.gov is often Akamai-blocked; corpus from Wayback. Institutional leads only.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Keywords (mandate, Warp Speed, NORTHCOM, Pfizer, Omicron, …)',
					},
					from: { type: 'string', description: 'Optional start date YYYY-MM-DD' },
					to: { type: 'string', description: 'Optional end date YYYY-MM-DD' },
					category: {
						type: 'string',
						description: 'Optional: dod | fed | virus | vaccine (or full labels)',
					},
					entityType: {
						type: 'string',
						description:
							'Optional: company | person | vaccine | treatment | variant | disease | org',
					},
					entity: {
						type: 'string',
						description: 'Optional entity name substring',
					},
					financialsOnly: {
						type: 'boolean',
						description: 'If true, only events with dollar/funding mentions',
					},
					limit: { type: 'number', description: 'Max event hits (default 12, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_gemini_qa',
			description:
				'Search local Gemini / Google Takeout Q&A under .data/gemini-qa (conversation digests). Use for prior Gemini chats the user imported. If corpusConversations=0, the Takeout likely only had empty Gemini stubs — ask for My Activity→Gemini Apps export or chat JSON/MD. Also search_knowledge on project “Gemini Q&A” after ingest.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords from prior Gemini chats' },
					limit: { type: 'number', description: 'Max hits (default 10, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_entity_dossiers',
			description:
				'Search local entity dossiers / alias buckets / edges (.data/entity-dossiers): people, orgs, places (Karp, Thiel, Palantir, Halliburton, Campion Trail, Rockefeller hub, …) cross-linked to authority events. Use for business details, aliases, and entity↔authority edges. Do not invent conspiracy links.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Name / org / place / ticker keywords' },
					slug: {
						type: 'string',
						description: 'Exact dossier slug, e.g. alex-karp, palantir, campion-trail-dallas',
					},
					kind: {
						type: 'string',
						description: 'Optional: person | org | family_hub | place | alias_bucket',
					},
					status: {
						type: 'string',
						description: 'Optional: pinned | candidate | rejected',
					},
					includeBuckets: {
						type: 'boolean',
						description: 'Include open alias buckets (default true)',
					},
					includeEdges: {
						type: 'boolean',
						description: 'Include related edges (default true)',
					},
					limit: { type: 'number', description: 'Max dossier hits (default 12, max 40)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_wikipedia',
			description:
				'Search the local offline English Wikipedia ZIM via kiwix-serve (default http://127.0.0.1:8765). Returns titles, snippets, and article extracts for the best title matches. Use for encyclopedia / place history when the ZIM is available.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Search pattern (prefer exact titles like "Albany, Oklahoma")' },
					limit: { type: 'number', description: 'Max hits (default 8, max 25)' },
					start: { type: 'number', description: 'Pagination offset (0-based, default 0)' },
					includeExtracts: {
						type: 'boolean',
						description: 'Fetch readable article text for top matches (default true)',
					},
					extractLimit: { type: 'number', description: 'How many top hits to extract (default 2, max 5)' },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'web_search',
			description:
				'Live web search via local SearXNG (default http://127.0.0.1:8888), with Ollama cloud web_search fallback when SearX is empty/down and OLLAMA_API_KEY is set. Use when local knowledge is empty or off-topic, or when the user asks for current/online sources. Wikipedia hits are orientation only. fetch_url at least one non-Wikipedia page (.gov, .edu, official org, news, or primary document), then search again with the returned edgeCaseQuery for exceptions, disputes, and boundary conditions. Cite both kinds of source.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Search query (include place/state for local history)' },
					limit: { type: 'number', description: 'Max hits (default 8, max 20)' },
					categories: {
						type: 'string',
						description: 'Optional SearXNG categories (default general; e.g. news, science)',
					},
					preferHosts: {
						type: 'array',
						items: { type: 'string' },
						description:
							'Optional host preference boosts (e.g. ["census.gov","okhistory.org","state.gov"]). Do not set this to wikipedia.org.',
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_digital_earth',
			description:
				'Search the local Digital Earth ISDE corpus (.data/digitalearth-isde): crawled site pages, PDFs, data-layer/GIS references, and lecture videos with English transcripts/translations. Use for ISDE / Digital Earth / Big Earth Data / GHSL questions.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords' },
					kind: {
						type: 'string',
						description: 'Optional: page | pdf | video | data_layer | any (default any)',
					},
					limit: { type: 'number', description: 'Max hits (default 8, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_pqw_itmo',
			description:
				'Search the local Petersburg Quantum Weeks / PQW ITMO 2026 corpus (.data/pqw-itmo): EN/RU site pages, program/speakers, Book of Abstracts and program PDFs. Use for pqw.itmo.ru / quantum weeks / ISCTP school questions.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (speaker, topic, fee, …)' },
					kind: {
						type: 'string',
						description: 'Optional: page | pdf | speaker | any (default any)',
					},
					limit: { type: 'number', description: 'Max hits (default 8, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_meta25',
			description:
				'Search the local META 2025 conference archive (.data/meta25): Malaga metamaterials/photonic crystals/plasmonics program, plenaries, sessions, proceedings PDF, and META 2025 talks with English transcripts. Excludes META 2026/2027 promotional material.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (speaker, plenary, session, …)' },
					kind: {
						type: 'string',
						description: 'Optional: page | pdf | video | speaker | any (default any)',
					},
					limit: { type: 'number', description: 'Max hits (default 8, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_physics_congress',
			description:
				'Search the local Physics Congress 2026 archive (.data/physics-congress): Nazarbayev University / Astana site pages, plenary speakers, Dynamics Days, KPS, ISOS2026, program docs/PDFs from Google Drive. Use for physics-congress.kz questions.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (speaker, track, venue, …)' },
					kind: {
						type: 'string',
						description: 'Optional: page | pdf | speaker | doc | any (default any)',
					},
					limit: { type: 'number', description: 'Max hits (default 8, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_twdb_trinity',
			description:
				'Search the local TWDB Trinity Aquifer PDF corpus (.data/twdb-trinity-aquifer): GAMs, advisory reports, GMPs, water-level/hydraulic studies. Filters: docType, GMA, topic, year. Logs retrieval feedback so facet structure improves over time. Prefer this for Trinity aquifer / TWDB Texas groundwater questions once the corpus is built.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords (aquifer unit, county, DFC, water levels, …)' },
					docType: {
						type: 'string',
						description: 'Optional: gam | advisory | report | gmp | water_level | hydraulic | org | other',
					},
					gma: { type: 'string', description: 'Optional GMA id, e.g. 8 or GMA-8' },
					topic: {
						type: 'string',
						description:
							'Optional topic: water_levels | recharge | pumping | quality | management | geology',
					},
					year: { type: 'number', description: 'Optional year filter' },
					limit: { type: 'number', description: 'Max hits (default 8, max 30)' },
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_concealment_scrubs',
			description:
				'Search the local YouTube concealment-scrub archive (.data/concealment-scrubs): ControlAltHistory, MindUnveiled, eyes_wideopen, dig.archaeology, FRESHboosters, PhilipThompson, HiddenAmuraKa, UTDGeoscienceStudio, TheMysteryAbyss, FallOfCivilizations, TimelineWorldHistory, EpicHistoryTV, HistoryMatters, GlobalHistoryScope, DrJoanneFreeman, AncientLives, SilkRoadAsianHistory, SparkDocs, OttomanHistory, HistorysMysteries-WWI, playlist-PLo7mt, plus deep SCRUB-01…05 notes and MindUnveiled OCR digests. Use for YouTube videos the user added, captions/cards, timeline anchors, naming/hiding patterns. Pass timelinesOnly=true to prefer Timeline sections. Claims are narration/OCR leads — not verified facts. Do NOT say you lack YouTube access when this archive exists.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Title / topic / person / year keywords (e.g. Falklands, Marconi, timeline)',
					},
					channel: {
						type: 'string',
						description:
							'Optional channel filter: ControlAltHistory | MindUnveiled | eyes_wideopen | dig.archaeology | FRESHboosters | PhilipThompson | PLo7mt',
					},
					videoId: {
						type: 'string',
						description: 'Exact YouTube video id (11 chars) or youtu.be URL',
					},
					timelinesOnly: {
						type: 'boolean',
						description: 'Prefer/extract Timeline anchors / year sections (default false)',
					},
					includeOcr: {
						type: 'boolean',
						description: 'Also search MindUnveiled on-screen OCR digests (default false)',
					},
					limit: { type: 'number', description: 'Max hits (default 6, max 20)' },
					maxCharsPerHit: {
						type: 'number',
						description: 'Max characters of excerpt per hit (default 4500)',
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'inspect_canvas_graph',
			description:
				"Inspect the user's FINRA canvas graph snapshot (nodes/links from the live graph window or pasted JSON). Use for questions about what is on the graph right now. Actions: summary, list_people, list_firms, selection_log, neighbors, dual_on_canvas, search. For full CRD corpus search use search_finra_sidecar instead.",
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						description:
							'summary | list_people | list_firms | selection_log | neighbors | dual_on_canvas | search',
					},
					query: { type: 'string', description: 'Optional name/CRD filter for list/search actions' },
					nodeId: { type: 'string', description: 'Node id for neighbors, e.g. person:5417517 or firm:2525' },
					limit: { type: 'number', description: 'Max rows to return (default 40)' },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'fetch_url',
			description:
				'GET any public http(s) URL the user pasted (HTML page, API JSON, or PDF). Extracts readable text; for HTML also discovers linked PDFs, downloads them under .data/fetched/pdfs/, and extracts text with pdftotext. Private/local hosts stay blocked unless allowlisted. Use whenever the user pastes a link (e.g. pubs.usgs.gov).',
			parameters: {
				type: 'object',
				properties: {
					url: { type: 'string', description: 'Absolute http(s) URL to fetch' },
					maxChars: {
						type: 'number',
						description: 'Max characters of body/text to return (default 12000, max 48000)',
					},
					downloadPdfs: {
						type: 'boolean',
						description:
							'When the URL is an HTML page, also download linked PDFs (default true). Ignored for direct PDF URLs (always saved).',
					},
					maxPdfs: {
						type: 'number',
						description:
							'Max linked PDFs to download from an HTML page (default: all discovered up to 20, hard max 40)',
					},
				},
				required: ['url'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'current_time',
			description: 'Return the current date and time in ISO and local string forms (server timezone).',
			parameters: {
				type: 'object',
				properties: {},
			},
		},
	},
];

const FETCH_URL_DEFAULT_HOSTS = new Set([
	'localhost',
	'127.0.0.1',
	'[::1]',
	'::1',
	'en.wikipedia.org',
	'www.wikipedia.org',
	'raw.githubusercontent.com',
	'github.com',
	'api.github.com',
	'docs.x.ai',
	'arxiv.org',
	'export.arxiv.org',
	'finra-sec-data-visualizer-canvas.vercel.app',
	'brokercheck.finra.org',
	'api.brokercheck.finra.org',
	'files.brokercheck.finra.org',
	'adviserinfo.sec.gov',
	'api.adviserinfo.sec.gov',
	'okcountyrecords.com',
	'www.okcountyrecords.com',
	'earthquake.usgs.gov',
	'www.earthquake.usgs.gov',
	'pubs.usgs.gov',
	'www.pubs.usgs.gov',
	'usgs.gov',
	'www.usgs.gov',
	'spc.noaa.gov',
	'www.spc.noaa.gov',
	'ncei.noaa.gov',
	'www.ncei.noaa.gov',
]);
const FETCH_URL_MAX_BYTES = 512_000;
const FETCH_PDF_MAX_BYTES = 40 * 1024 * 1024;
const FETCH_URL_TIMEOUT_MS = 45_000;
const FETCHED_ROOT = path.join(process.cwd(), '.data', 'fetched');

function fetchUrlAllowedHosts(): Set<string> {
	const hosts = new Set(FETCH_URL_DEFAULT_HOSTS);
	const extra = String(process.env.RESEARCH_FETCH_HOSTS || process.env.LOCAL_AI_FETCH_HOSTS || '')
		.split(',')
		.map((h) => h.trim().toLowerCase())
		.filter(Boolean);
	for (const h of extra) hosts.add(h);
	return hosts;
}

function openFetchEnabled(): boolean {
	// Default ON so pasted URLs work; set RESEARCH_OPEN_FETCH=0 to require allowlist only.
	const raw = String(process.env.RESEARCH_OPEN_FETCH || process.env.ALLOW_OPEN_FETCH || '1')
		.trim()
		.toLowerCase();
	return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'no';
}

function normalizeFetchHost(hostname: string): string {
	return String(hostname || '')
		.trim()
		.toLowerCase()
		.replace(/^\[(.*)\]$/, '$1');
}

function isPrivateOrLocalHostname(hostname: string): boolean {
	const host = normalizeFetchHost(hostname);
	if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
	if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
	if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
	if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
	if (/^169\.254\.\d+\.\d+$/.test(host)) return true;
	if (host.endsWith('.local') || host.endsWith('.internal')) return true;
	return false;
}

function isFetchUrlAllowed(url: URL): { ok: true } | { ok: false; error: string } {
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return { ok: false, error: 'only http(s) URLs are allowed' };
	}
	if (url.username || url.password) {
		return { ok: false, error: 'URLs with credentials are not allowed' };
	}
	const host = normalizeFetchHost(url.hostname);
	const allowlist = fetchUrlAllowedHosts();
	if (allowlist.has(host) || allowlist.has(url.hostname.toLowerCase())) {
		return { ok: true };
	}
	if (openFetchEnabled()) {
		if (isPrivateOrLocalHostname(host) && !allowlist.has(host)) {
			return {
				ok: false,
				error: `private/local host blocked even with open fetch: ${url.hostname}. Add it to RESEARCH_FETCH_HOSTS.`,
			};
		}
		return { ok: true };
	}
	return {
		ok: false,
		error: `host not allowlisted: ${url.hostname}. Add hosts via RESEARCH_FETCH_HOSTS, or set RESEARCH_OPEN_FETCH=1 for public https.`,
	};
}

function decodeBasicEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/&#x27;/gi, "'")
		.replace(/&#(\d+);/g, (_, n) => {
			const code = Number(n);
			return Number.isFinite(code) && code > 0 && code < 0x110000
				? String.fromCodePoint(code)
				: '';
		});
}

function stripTagsToText(html: string): string {
	return decodeBasicEntities(
		html
			.replace(/<script[\s\S]*?<\/script>/gi, ' ')
			.replace(/<style[\s\S]*?<\/style>/gi, ' ')
			.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
			.replace(/<!--[\s\S]*?-->/g, ' ')
			.replace(/<(?:nav|footer|header|aside|form|svg|iframe)[\s\S]*?<\/(?:nav|footer|header|aside|form|svg|iframe)>/gi, ' ')
			.replace(/<[^>]+>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim(),
	);
}

function extractHtmlTitle(html: string): string {
	const og = html.match(
		/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
	) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
	if (og?.[1]) return decodeBasicEntities(og[1]).trim();
	const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	if (title?.[1]) return decodeBasicEntities(title[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
	const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	if (h1?.[1]) return decodeBasicEntities(h1[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
	return '';
}

/**
 * Blewish-style main/article-first extract, with Mozilla Readability when available.
 * Prefer dense article prose over chrome; fall back to whole-document strip.
 */
function htmlToReadableText(html: string, pageUrl?: string): { text: string; title: string; method: string } {
	const title = extractHtmlTitle(html);
	// 1) @mozilla/readability + jsdom (deps already in package.json)
	try {
		const dom = new JSDOM(html, { url: pageUrl || 'https://local.invalid/' });
		const article = new Readability(dom.window.document).parse();
		const readable = String(article?.textContent || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (readable.length >= 120) {
			return {
				text: readable,
				title: String(article?.title || title || '').trim() || title,
				method: 'readability',
			};
		}
	} catch {
		/* fall through to Blewish main/article extract */
	}

	// 2) Blewish: prefer <main> / <article> / .content, then <p> join
	const regionMatch =
		html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) ||
		html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ||
		html.match(/<div\b[^>]*class=["'][^"']*\b(?:content|post-content|entry-content|article-body|mw-parser-output)\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
	if (regionMatch?.[1] || regionMatch?.[0]) {
		const regionHtml = regionMatch[1] || regionMatch[0];
		const paras = [...regionHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
			.map((m) => stripTagsToText(m[1] || ''))
			.filter((t) => t.length >= 40);
		const joined = (paras.length ? paras.join(' ') : stripTagsToText(regionHtml)).replace(/\s+/g, ' ').trim();
		if (joined.length >= 80) {
			return { text: joined, title, method: 'main_article' };
		}
	}

	const allParas = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
		.map((m) => stripTagsToText(m[1] || ''))
		.filter((t) => t.length >= 40);
	if (allParas.length >= 2) {
		return { text: allParas.join(' ').replace(/\s+/g, ' ').trim(), title, method: 'paragraphs' };
	}

	return { text: stripTagsToText(html), title, method: 'strip' };
}

function truncateChars(text: string, maxChars: number): { text: string; truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	return { text: text.slice(0, maxChars), truncated: true };
}

function ensureFetchedDirs() {
	fs.mkdirSync(path.join(FETCHED_ROOT, 'pdfs'), { recursive: true });
	fs.mkdirSync(path.join(FETCHED_ROOT, 'pages'), { recursive: true });
}

function safeFetchedName(url: string, ext: string): string {
	const u = new URL(url);
	const base = path.basename(u.pathname) || 'download';
	const cleaned = base.replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'download';
	const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 10);
	const hasExt = /\.[a-z0-9]{2,8}$/i.test(cleaned);
	return hasExt ? `${hash}-${cleaned}` : `${hash}-${cleaned}${ext}`;
}

function extractPdfTextFromBuffer(buffer: Buffer): string {
	const result = spawnSync('pdftotext', ['-layout', '-nopgbrk', '-', '-'], {
		input: buffer,
		encoding: 'buffer',
		maxBuffer: 24 * 1024 * 1024,
	});
	if (result.status !== 0) {
		const err = String(result.stderr || result.error || 'pdftotext failed');
		throw new Error(`PDF text extract failed: ${err.slice(0, 240)}`);
	}
	return Buffer.from(result.stdout || []).toString('utf8').trim();
}

function isPdfPayload(contentType: string, url: string, buf: Buffer): boolean {
	if (contentType.includes('pdf')) return true;
	if (/\.pdf(\?|#|$)/i.test(url)) return true;
	return buf.subarray(0, 5).toString('utf8') === '%PDF-';
}

function discoverPdfLinks(html: string, baseUrl: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (href: string) => {
		try {
			const abs = new URL(href, baseUrl).href;
			if (!/\.pdf(\?|#|$)/i.test(abs)) return;
			if (seen.has(abs)) return;
			seen.add(abs);
			out.push(abs);
		} catch {
			/* ignore */
		}
	};
	for (const m of html.matchAll(/citation_pdf_url["']\s+content=["']([^"']+)["']/gi)) {
		push(m[1]);
	}
	for (const m of html.matchAll(/href=["']([^"']+\.pdf[^"']*)["']/gi)) {
		push(m[1]);
	}
	// Prefer main report-like PDFs first
	out.sort((a, b) => {
		const score = (u: string) => {
			const n = u.toLowerCase();
			if (/report\.pdf|main\.pdf|full[-_]?text|document\.pdf/.test(n)) return 0;
			if (/plate|figure|map|suppl/.test(n)) return 2;
			return 1;
		};
		return score(a) - score(b);
	});
	return out;
}

async function httpGetBuffer(
	url: string,
	maxBytes: number,
	timeoutMs = FETCH_URL_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; contentType: string; finalUrl: string; buf: Buffer }> {
	const parsed = new URL(url);
	const allowed = isFetchUrlAllowed(parsed);
	if (allowed.ok === false) {
		throw new Error(allowed.error);
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(parsed.href, {
			method: 'GET',
			redirect: 'follow',
			cache: 'no-store',
			signal: controller.signal,
			headers: {
				Accept: 'application/pdf,application/json,text/plain,text/html;q=0.9,*/*;q=0.8',
				'User-Agent': 'ai-research-tool-fetch/1.1',
			},
		});
		const finalUrl = new URL(res.url);
		const finalAllowed = isFetchUrlAllowed(finalUrl);
		if (!finalAllowed.ok) {
			throw new Error(`redirect landed on disallowed host: ${finalUrl.hostname}`);
		}
		const contentType = String(res.headers.get('content-type') || '')
			.split(';')[0]
			.trim()
			.toLowerCase();
		const buf = Buffer.from(await res.arrayBuffer());
		if (buf.length > maxBytes) {
			throw new Error(`response too large (${buf.length} bytes > ${maxBytes})`);
		}
		return {
			ok: res.ok,
			status: res.status,
			contentType,
			finalUrl: finalUrl.href,
			buf,
		};
	} finally {
		clearTimeout(timer);
	}
}

async function saveAndExtractPdf(
	pdfUrl: string,
	maxChars: number,
	prefetched?: { buf: Buffer; contentType: string; finalUrl: string; status: number; ok: boolean },
): Promise<Record<string, unknown>> {
	ensureFetchedDirs();
	const got =
		prefetched ||
		(await httpGetBuffer(pdfUrl, FETCH_PDF_MAX_BYTES, 90_000));
	if (!got.ok) {
		return { ok: false, url: pdfUrl, status: got.status, error: `HTTP ${got.status}` };
	}
	if (!isPdfPayload(got.contentType, got.finalUrl, got.buf)) {
		return {
			ok: false,
			url: pdfUrl,
			finalUrl: got.finalUrl,
			error: `not a PDF (content-type=${got.contentType || 'unknown'})`,
		};
	}
	const fileName = safeFetchedName(got.finalUrl, '.pdf');
	const savedPath = path.join(FETCHED_ROOT, 'pdfs', fileName);
	fs.writeFileSync(savedPath, got.buf);
	let text = '';
	let extractError: string | undefined;
	try {
		text = extractPdfTextFromBuffer(got.buf);
	} catch (e: unknown) {
		extractError = e instanceof Error ? e.message : String(e);
	}
	const { text: excerpt, truncated } = truncateChars(text, maxChars);
	return {
		ok: true,
		url: pdfUrl,
		finalUrl: got.finalUrl,
		status: got.status,
		contentType: got.contentType || 'application/pdf',
		byteLength: got.buf.length,
		savedPath: path.relative(process.cwd(), savedPath),
		textChars: text.length,
		truncated,
		excerpt,
		extractError,
	};
}

async function fetchUrlForResearch(
	rawUrl: unknown,
	maxCharsRaw: unknown,
	downloadPdfsRaw?: unknown,
	maxPdfsRaw?: unknown,
): Promise<{ ok: boolean; result: Record<string, unknown> }> {
	const maxChars = Math.max(1000, Math.min(48_000, Number(maxCharsRaw) || 12_000));
	const downloadPdfs = downloadPdfsRaw === undefined ? true : Boolean(downloadPdfsRaw);
	// Default: pull all discovered PDFs (cap 20). Explicit 0 disables linked downloads.
	const maxPdfs =
		maxPdfsRaw === undefined || maxPdfsRaw === null || maxPdfsRaw === ''
			? 20
			: Math.max(0, Math.min(40, Number(maxPdfsRaw) || 0));
	let parsed: URL;
	try {
		parsed = new URL(String(rawUrl || '').trim());
	} catch {
		return { ok: false, result: { error: 'invalid URL' } };
	}
	const allowed = isFetchUrlAllowed(parsed);
	if (allowed.ok === false) {
		return { ok: false, result: { error: allowed.error, url: parsed.href } };
	}

	try {
		const directPdf = /\.pdf(\?|#|$)/i.test(parsed.pathname) || /\.pdf(\?|#|$)/i.test(parsed.href);
		if (directPdf) {
			const pdf = await saveAndExtractPdf(parsed.href, maxChars);
			return {
				ok: Boolean(pdf.ok),
				result: {
					ok: Boolean(pdf.ok),
					kind: 'pdf',
					requestedUrl: parsed.href,
					...pdf,
					hint: pdf.ok
						? 'PDF saved under .data/fetched/pdfs/ and text extracted with pdftotext.'
						: undefined,
				},
			};
		}

		const got = await httpGetBuffer(
			parsed.href,
			Math.max(FETCH_URL_MAX_BYTES, FETCH_PDF_MAX_BYTES),
			FETCH_URL_TIMEOUT_MS,
		);
		if (isPdfPayload(got.contentType, got.finalUrl, got.buf)) {
			const pdf = await saveAndExtractPdf(got.finalUrl, maxChars, got);
			return {
				ok: Boolean(pdf.ok),
				result: {
					ok: Boolean(pdf.ok),
					kind: 'pdf',
					requestedUrl: parsed.href,
					...pdf,
				},
			};
		}

		const contentType = got.contentType;
		const byteTruncated = got.buf.length > FETCH_URL_MAX_BYTES;
		const slice = byteTruncated ? got.buf.subarray(0, FETCH_URL_MAX_BYTES) : got.buf;
		const rawText = slice.toString('utf8');

		let kind: 'json' | 'text' | 'html' = 'text';
		let body: unknown = rawText;
		let pageTitle = '';
		let extractMethod: string | undefined;
		const looksJson = contentType.includes('json') || /^\s*[{[]/.test(rawText);
		if (looksJson) {
			try {
				body = JSON.parse(rawText);
				kind = 'json';
			} catch {
				kind = 'text';
				body = rawText;
			}
		} else if (contentType.includes('html') || /^\s*</.test(rawText)) {
			kind = 'html';
			const extracted = htmlToReadableText(rawText, got.finalUrl);
			body = extracted.text;
			pageTitle = extracted.title;
			extractMethod = extracted.method;
		}

		// Ollama cloud web_fetch when local HTML is a bot wall / empty (FindAGrave CF, WikiTree JS).
		let cloudFetchUsed = false;
		let cloudLinks: string[] = [];
		if (
			ollamaCloudWebEnabled() &&
			(kind === 'html' || !got.ok) &&
			looksLikeBlockedOrEmptyPage({
				status: got.status,
				title: pageTitle,
				text: typeof body === 'string' ? body : '',
			})
		) {
			const cloud = await ollamaWebFetch(got.finalUrl || parsed.href);
			if (cloud.ok && cloud.content.length >= 80) {
				kind = 'html';
				body = cloud.content;
				pageTitle = cloud.title || pageTitle;
				extractMethod = 'ollama_web_fetch';
				cloudFetchUsed = true;
				cloudLinks = cloud.links;
			}
		}

		const serialized = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
		const { text, truncated } = truncateChars(serialized, maxChars);
		let returnedBody: unknown = text;
		if (kind === 'json') {
			try {
				returnedBody = JSON.parse(text);
			} catch {
				returnedBody = text;
			}
		}

		ensureFetchedDirs();
		const pageName = safeFetchedName(got.finalUrl, kind === 'html' ? '.html' : '.txt');
		const pagePath = path.join(FETCHED_ROOT, 'pages', pageName);
		try {
			fs.writeFileSync(
				pagePath,
				kind === 'html' && !cloudFetchUsed ? got.buf : Buffer.from(serialized, 'utf8'),
			);
		} catch {
			/* non-fatal */
		}

		const discoveredPdfs = kind === 'html' && !cloudFetchUsed ? discoverPdfLinks(rawText, got.finalUrl) : [];
		const pdfDownloads: Record<string, unknown>[] = [];
		if (kind === 'html' && downloadPdfs && maxPdfs > 0) {
			const pdfTargets = discoveredPdfs.slice(0, maxPdfs);
			const settled = await Promise.allSettled(
				pdfTargets.map((pdfUrl) => saveAndExtractPdf(pdfUrl, Math.min(maxChars, 16_000))),
			);
			for (let i = 0; i < settled.length; i++) {
				const s = settled[i];
				if (s.status === 'fulfilled') {
					pdfDownloads.push(s.value);
				} else {
					pdfDownloads.push({
						ok: false,
						url: pdfTargets[i],
						error: s.reason instanceof Error ? s.reason.message : String(s.reason),
					});
				}
			}
		}

		return {
			ok: got.ok || cloudFetchUsed,
			result: {
				ok: got.ok || cloudFetchUsed,
				status: got.status,
				contentType: contentType || null,
				kind,
				requestedUrl: parsed.href,
				finalUrl: got.finalUrl,
				byteLength: got.buf.length,
				truncated: truncated || byteTruncated,
				title: pageTitle || null,
				extractMethod: extractMethod || null,
				provider: cloudFetchUsed ? 'ollama_web_fetch' : 'direct',
				/** Alias for hydrate crawl consumers that look for `.text` — always a string (never leave JSON-only in `.body` for String(body) → "[object Object]"). */
				text: typeof returnedBody === 'string' ? returnedBody : serialized,
				body: returnedBody,
				savedPagePath: path.relative(process.cwd(), pagePath),
				discoveredPdfCount: discoveredPdfs.length,
				discoveredPdfs: discoveredPdfs.slice(0, 20),
				cloudLinks: cloudLinks.length ? cloudLinks.slice(0, 20) : undefined,
				pdfDownloads,
				hint: cloudFetchUsed
					? 'Page filled via Ollama cloud web_fetch (local fetch was blocked or empty).'
					: truncated || byteTruncated
						? 'Body truncated for model context; PDFs (if any) are saved under .data/fetched/pdfs/.'
						: pdfDownloads.length
							? 'Page text plus downloaded PDF excerpts. Full PDFs saved under .data/fetched/pdfs/.'
							: discoveredPdfs.length
								? 'Page has PDF links; pass downloadPdfs=true (default) or raise maxPdfs to pull more.'
								: undefined,
			},
		};
	} catch (e: unknown) {
		const err = e as { name?: string; message?: string };
		const message =
			err?.name === 'AbortError' ? `timeout after ${FETCH_URL_TIMEOUT_MS}ms` : err?.message || String(e);
		// Last-chance cloud fetch when direct GET throws (TLS / abort / connect).
		if (ollamaCloudWebEnabled()) {
			try {
				const cloud = await ollamaWebFetch(parsed.href);
				if (cloud.ok && cloud.content.length >= 80) {
					const { text, truncated } = truncateChars(cloud.content, maxChars);
					return {
						ok: true,
						result: {
							ok: true,
							status: cloud.status || 200,
							contentType: 'text/html',
							kind: 'html',
							requestedUrl: parsed.href,
							finalUrl: parsed.href,
							truncated,
							title: cloud.title || null,
							extractMethod: 'ollama_web_fetch',
							provider: 'ollama_web_fetch',
							text,
							body: text,
							cloudLinks: cloud.links.slice(0, 20),
							pdfDownloads: [],
							discoveredPdfCount: 0,
							discoveredPdfs: [],
							hint: `Direct fetch failed (${message}); filled via Ollama cloud web_fetch.`,
						},
					};
				}
			} catch {
				/* fall through */
			}
		}
		return { ok: false, result: { error: message, url: parsed.href } };
	}
}

function resolveProjectId(args: Record<string, unknown>, context: ResearchToolContext): string {
	return resolveKnowledgeProjectId({
		candidates: [String(args.projectId || '').trim(), String(context.projectId || '').trim()],
		queryHint: String(args.query || args.q || ''),
	});
}

async function runSearchKnowledge(
	args: Record<string, unknown>,
	context: ResearchToolContext,
): Promise<{ ok: boolean; result: unknown }> {
	const query = String(args.query || '').trim();
	if (!query) {
		return { ok: false, result: { error: 'query required' } };
	}

	let projectId: string;
	try {
		projectId = resolveProjectId(args, context);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { error: `projectId required (${message})` } };
	}

	const sourceTypeRaw = String(args.sourceType || 'any').trim().toLowerCase();
	const sourceType = (
		['chat', 'fetch', 'note', 'file', 'image', 'any'].includes(sourceTypeRaw)
			? sourceTypeRaw
			: 'any'
	) as KnowledgeSourceType | 'any';

	try {
		const hits = await retrieve(query, {
			projectId,
			limit: args.limit as number | undefined,
			sourceType,
		});
		const snippetMax = (() => {
			const n = Number(process.env.RESEARCH_SEARCH_SNIPPET_CHARS || 400);
			if (!Number.isFinite(n)) return 400;
			return Math.max(120, Math.min(800, Math.floor(n)));
		})();
		const payloadMax = (() => {
			const n = Number(process.env.RESEARCH_TOOL_RESULT_MAX_CHARS || 8000);
			if (!Number.isFinite(n)) return 8000;
			return Math.max(1500, Math.min(48_000, Math.floor(n)));
		})();

		const compactSnippet = (text: string) => {
			const one = String(text || '').trim();
			if (one.length <= snippetMax) return one;
			return `${one.slice(0, snippetMax - 1)}…`;
		};

		let mapped = hits.map((h) => ({
			title: h.title,
			sourceType: h.sourceType,
			url: h.url,
			snippet: compactSnippet(h.snippet),
			score: Number(h.score?.toFixed?.(4) ?? h.score),
			documentId: h.documentId,
			chunkId: h.chunkId,
		}));

		let truncatedHits = false;
		while (mapped.length > 1 && JSON.stringify(mapped).length > payloadMax - 400) {
			mapped = mapped.slice(0, -1);
			truncatedHits = true;
		}
		if (mapped.length === 1 && JSON.stringify(mapped).length > payloadMax - 400) {
			mapped = [
				{
					...mapped[0]!,
					snippet: compactSnippet(mapped[0]!.snippet.slice(0, Math.max(120, snippetMax / 2))),
				},
			];
			truncatedHits = true;
		}

		return {
			ok: true,
			result: {
				ok: true,
				query,
				projectId,
				returned: mapped.length,
				hits: mapped,
				hint:
					hits.length === 0
						? 'No local knowledge hits. Save notes or enable persist flags (later PRs), or ask without relying on prior memory.'
						: truncatedHits
							? `Truncated to ${mapped.length} of ${hits.length} hits for model context; narrow the query for more detail.`
							: undefined,
			},
		};
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message, query, projectId } };
	}
}

async function runChartFilings(
	args: Record<string, unknown>,
	context: ResearchToolContext,
): Promise<{ ok: boolean; result: unknown }> {
	try {
		const projectId = resolveProjectId(args, context);
		const chart = await createBryanFilingChart({
			projectId,
			period: args.period as string | undefined,
			kind: args.kind as string | undefined,
			from: args.from != null ? String(args.from) : null,
			to: args.to != null ? String(args.to) : null,
			docType: args.docType != null ? String(args.docType) : null,
			limitBuckets: args.limitBuckets as number | undefined,
			limitTypes: args.limitTypes as number | undefined,
			format: args.format as string | undefined,
		});
		return { ok: true, result: chart };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

async function runMakeLogo(args: Record<string, unknown>): Promise<{ ok: boolean; result: unknown }> {
	try {
		const logo = await createLogo({
			text: String(args.text || ''),
			subtitle: args.subtitle != null ? String(args.subtitle) : null,
			format: args.format as string | undefined,
		});
		return { ok: true, result: logo };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, result: { ok: false, error: message } };
	}
}

export type ResearchToolDefinition = (typeof RESEARCH_TOOL_DEFINITIONS)[number];

const CORE_TOOLS = new Set<ResearchToolName>([
	'search_knowledge',
	'search_profiles',
	'analyze_surname_tree_overlap',
	'get_profile_timeline',
	'find_profile_alignments',
	'triage_profile_alignment',
	'apply_gemini_alignment_triage',
	'list_timeline_milestone_candidates',
	'triage_timeline_milestone',
	'enrich_profile',
	'upsert_profile',
	'save_note',
	'fetch_url',
	'search_wikipedia',
	'web_search',
	'current_time',
]);

/**
 * Select a focused subset of tools for a given user question so local Ollama models
 * don't burn ~5k+ prompt tokens on 26 tool schemas every turn.
 * Set RESEARCH_ALL_TOOLS=1 to disable filtering and send all definitions.
 */
export function selectResearchToolsForQuestion(
	question: string,
	aboutNodeGraph = false,
): ResearchToolDefinition[] {
	if (process.env.RESEARCH_ALL_TOOLS === '1') {
		return [...RESEARCH_TOOL_DEFINITIONS];
	}

	const q = String(question || '').toLowerCase();
	const selected = new Set<ResearchToolName>(CORE_TOOLS);

	if (aboutNodeGraph || /\b(canvas|node\s*graph|on[- ]?screen|graph\s+snapshot)\b/.test(q)) {
		selected.add('inspect_canvas_graph');
	}
	if (/\b(verify|same\s+person|namesake|identity|merge|deed|dam|ranch|owner|crosswalk|match|bob\s+simpson|middle\s+initial)\b/.test(q)) {
		selected.add('verify_person_identity');
	}
	if (/\b(finra|crd|brokercheck|adviserinfo|sec\b|broker|roster|registered|firm\s+connection|unclaimed|shell|nominee)\b/.test(q)) {
		selected.add('search_finra_sidecar');
		selected.add('lookup_brokercheck');
		selected.add('lookup_firm_connections');
	}
	if (/\b(chart|plot|graph|volume|trend|by[- ]?type|histogram|bar\s+chart|monthly|weekly|daily|mtg|wd\b|bryan)\b/.test(q)) {
		selected.add('chart_filings');
	}
	if (/\b(logo|wordmark|svg\s+mark|brand\s+mark)\b/.test(q)) {
		selected.add('make_logo');
	}
	if (/\b(covid|coronavirus|pandemic|vaccine|pfizer|moderna|remdesivir|fauci|omicron|delta|warp\s+speed|cares\s+act|cdc\b|dod\b|war\.gov|northcom)\b/.test(q)) {
		selected.add('search_cdc_covid_timeline');
		selected.add('search_dod_covid_timeline');
	}
	if (/\b(ice\b|dhs\b|dea\b|cbp\b|fbi\b|executive\s+order|\beo\b|directive|authority|corridor|sanctuary|promo\s+timeline)\b/.test(q)) {
		selected.add('search_authority_timelines');
	}
	if (/\b(iwm\b|imperial\s+war|first\s+world\s+war|second\s+world\s+war|wwi\b|wwii\b|ww1\b|ww2\b|cold\s+war|boer|falklands|suez|troubles|malayan|mau\s+mau|bosnia|kosovo|gulf\s+war|afghanistan|iraq\s+war|syria|ukraine|yemen|isis|conflict\s+since\s+1914)\b/.test(q)) {
		selected.add('search_iwm_conflict_timeline');
	}
	if (/\b(wall\s+street|nyse|buttonwood|boston|new\s+york|state\s+street|fidelity|bny|goldman|j\.?p\.?\s*morgan|brown\s+brothers|glass[- ]?steagall|panic\s+of|1929|lawrence\s+strike|bread\s+and\s+roses|lowell\s+mill|triangle\s+shirtwaist|draft\s+riot|shays|king\s+philip|tammany|union|strike|bell\s+textron|bell\s+helicopter|bell\s+aircraft|halliburton|kbr\b|brown\s*&\s*root|rockwell\s+collins|collins\s+radio|collins\s+aerospace|emerson|tubacex|lockheed|air\s+force\s+plant|texas\s+instruments|vought|l3harris|e-systems|rtx\b|dallas|fort\s+worth|dfw\b)\b/.test(q)) {
		selected.add('search_regional_history');
	}
	if (/\b(dossier|karp|thiel|vance|palantir|rockefeller|rothschild|silverstein|musk|grimes|campion\s+trail|halliburton|rockwell|alias\s+bucket)\b/.test(q)) {
		selected.add('search_entity_dossiers');
	}
	if (/\b(youtube|video|channel|playlist|scrub|transcript|caption|ocr\b|controlalthistory|mindunveiled|eyes_wideopen|archaeology|freshboosters|hiddenamuraka|utdgeoscience|mysteryabyss|fall\s+of\s+civilizations|epichistory|history\s+matters|great\s+war|old\s+britannia|history\s+mapped|interesting\s+books|athens\s+unveiled)\b/.test(q)) {
		selected.add('search_concealment_scrubs');
	}
	if (/\b(trinity|aquifer|twdb|groundwater|antlers|gam\b|water\s+level)\b/.test(q)) {
		selected.add('search_twdb_trinity');
	}
	if (/\b(digital\s+earth|isde\b|big\s+earth\s+data)\b/.test(q)) {
		selected.add('search_digital_earth');
	}
	if (/\b(pqw\b|itmo\b|petersburg\s+quantum|quantum\s+weeks)\b/.test(q)) {
		selected.add('search_pqw_itmo');
	}
	if (/\b(meta\s*25|metamaterial|photonic\s+crystal|plasmonic|malaga)\b/.test(q)) {
		selected.add('search_meta25');
	}
	if (/\b(physics\s+congress|nazarbayev|astana|isos\s*2026|dynamics\s+days|kazakh\s+physical)\b/.test(q)) {
		selected.add('search_physics_congress');
	}
	if (/\b(gemini|takeout|prior\s+chat|google\s+chat)\b/.test(q)) {
		selected.add('search_gemini_qa');
	}
	if (
		/\balignment-triage\.v1\b/.test(q) ||
		/\b(apply_gemini_alignment_triage|gemini\s+alignment|alignment\s+triage|recommendations)\b/.test(q) ||
		/"schemaVersion"\s*:\s*"alignment-triage\.v1"/.test(q)
	) {
		selected.add('apply_gemini_alignment_triage');
		selected.add('triage_profile_alignment');
		selected.add('find_profile_alignments');
	}

	// Place / town / local-history questions: stick to CORE (wikipedia + web_search + knowledge).
	// Do not flood the prompt with unrelated corpora (regional NY/Boston, IWM, FINRA, etc.).
	const placeHistoryQuestion =
		/\bhistory of\b/.test(q) ||
		/\b(tell me about|what is|where's|where is)\b.{0,40}\b(ok(?:lahoma)?|tx|texas|county|town|city|cdp)\b/.test(
			q,
		) ||
		/\b[a-z][a-z.'-]{2,},\s*(ok(?:lahoma)?|tx|texas)\b/.test(q) ||
		/\b(albany|bokchito|caddo|durant|bennington|achille|colbert|calera)\b/.test(q);

	// If no domain keyword matched, include the most commonly used broad research tools as fallback
	if (selected.size === CORE_TOOLS.size && !placeHistoryQuestion) {
		selected.add('search_entity_dossiers');
		selected.add('search_regional_history');
		selected.add('search_iwm_conflict_timeline');
		selected.add('search_authority_timelines');
		selected.add('search_concealment_scrubs');
		selected.add('search_finra_sidecar');
	}

	return RESEARCH_TOOL_DEFINITIONS.filter((def) => selected.has(def.function.name as ResearchToolName));
}

export async function runResearchTool(
	name: string,
	args: Record<string, unknown>,
	context: ResearchToolContext = {},
): Promise<{ ok: boolean; result: unknown }> {
	const tool = String(name || '').trim() as ResearchToolName;

	if (tool === 'search_knowledge') {
		return runSearchKnowledge(args, context);
	}

	if (tool === 'chart_filings') {
		return runChartFilings(args, context);
	}

	if (tool === 'make_logo') {
		return runMakeLogo(args);
	}

	if (tool === 'inspect_canvas_graph') {
		const inspected = inspectCanvasSnapshot(context.canvasSnapshot, args);
		return { ok: inspected.ok, result: inspected.result };
	}

	if (tool === 'search_finra_sidecar') {
		return searchFinraSidecar(args);
	}

	if (tool === 'lookup_brokercheck') {
		return lookupBrokercheckIndividual({
			crd: args.crd != null ? String(args.crd) : undefined,
			includeAdviserInfo:
				args.includeAdviserInfo === undefined ? undefined : Boolean(args.includeAdviserInfo),
		});
	}

	if (tool === 'lookup_firm_connections') {
		return lookupFirmConnections({
			firmCrd: args.firmCrd != null ? String(args.firmCrd) : undefined,
			bucket: args.bucket != null ? String(args.bucket) : undefined,
			limit: args.limit as number | undefined,
			offset: args.offset as number | undefined,
			query: args.query != null ? String(args.query) : undefined,
			saveFull: args.saveFull === undefined ? undefined : Boolean(args.saveFull),
		});
	}

	if (tool === 'search_authority_timelines') {
		return searchAuthorityTimelines({
			query: args.query != null ? String(args.query) : undefined,
			agency: args.agency != null ? String(args.agency) : undefined,
			from: args.from != null ? String(args.from) : undefined,
			to: args.to != null ? String(args.to) : undefined,
			materialType: args.materialType != null ? String(args.materialType) : undefined,
			corridorOnly: args.corridorOnly === undefined ? undefined : Boolean(args.corridorOnly),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_cdc_covid_timeline') {
		const res = searchCdcCovidTimeline({
			query: args.query != null ? String(args.query) : undefined,
			from: args.from != null ? String(args.from) : undefined,
			to: args.to != null ? String(args.to) : undefined,
			entityType: args.entityType != null ? String(args.entityType) : undefined,
			entity: args.entity != null ? String(args.entity) : undefined,
			financialsOnly: args.financialsOnly === undefined ? undefined : Boolean(args.financialsOnly),
			limit: args.limit as number | undefined,
		});
		return { ok: Boolean(res.ok), result: res };
	}

	if (tool === 'search_dod_covid_timeline') {
		const res = searchDodCovidTimeline({
			query: args.query != null ? String(args.query) : undefined,
			from: args.from != null ? String(args.from) : undefined,
			to: args.to != null ? String(args.to) : undefined,
			category: args.category != null ? String(args.category) : undefined,
			entityType: args.entityType != null ? String(args.entityType) : undefined,
			entity: args.entity != null ? String(args.entity) : undefined,
			financialsOnly: args.financialsOnly === undefined ? undefined : Boolean(args.financialsOnly),
			limit: args.limit as number | undefined,
		});
		return { ok: Boolean(res.ok), result: res };
	}

	if (tool === 'search_iwm_conflict_timeline') {
		return searchIwmConflictTimeline({
			query: args.query != null ? String(args.query) : undefined,
			fromYear: args.fromYear as number | string | undefined,
			toYear: args.toYear as number | string | undefined,
			region: args.region != null ? String(args.region) : undefined,
			section: args.section != null ? String(args.section) : undefined,
			ongoingOnly: args.ongoingOnly === undefined ? undefined : Boolean(args.ongoingOnly),
			includeArticleText:
				args.includeArticleText === undefined ? undefined : Boolean(args.includeArticleText),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_regional_history') {
		return searchRegionalHistory({
			query: args.query != null ? String(args.query) : undefined,
			track: args.track != null ? String(args.track) : undefined,
			profileType: args.profileType != null ? String(args.profileType) : undefined,
			fromYear: args.fromYear as number | string | undefined,
			toYear: args.toYear as number | string | undefined,
			includeArticleText:
				args.includeArticleText === undefined ? undefined : Boolean(args.includeArticleText),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_gemini_qa') {
		const res = searchGeminiQa({
			query: args.query != null ? String(args.query) : undefined,
			limit: args.limit as number | undefined,
		});
		return { ok: Boolean(res.ok), result: res };
	}

	if (tool === 'search_entity_dossiers') {
		return searchEntityDossiers({
			query: args.query != null ? String(args.query) : undefined,
			slug: args.slug != null ? String(args.slug) : undefined,
			kind: args.kind != null ? String(args.kind) : undefined,
			status: args.status != null ? String(args.status) : undefined,
			includeBuckets: args.includeBuckets === undefined ? undefined : Boolean(args.includeBuckets),
			includeEdges: args.includeEdges === undefined ? undefined : Boolean(args.includeEdges),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'analyze_surname_tree_overlap') {
		const res = analyzeSurnameTreeOverlapTool({
			surname: args.surname != null ? String(args.surname) : undefined,
			limitPeople: args.limitPeople as number | undefined,
		});
		return { ok: Boolean(res.ok), result: res };
	}

	if (tool === 'search_profiles') {
		return searchProfilesTool({
			query: args.query != null ? String(args.query) : undefined,
			slug: args.slug != null ? String(args.slug) : undefined,
			profileType: args.profileType != null ? String(args.profileType) : undefined,
			tag: args.tag != null ? String(args.tag) : undefined,
			corpus: args.corpus != null ? String(args.corpus) : undefined,
			geo: args.geo != null ? String(args.geo) : undefined,
			status: args.status != null ? String(args.status) : undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'get_profile_timeline') {
		return getProfileTimelineTool({
			profile: args.profile != null ? String(args.profile) : undefined,
			from: args.from != null ? String(args.from) : undefined,
			to: args.to != null ? String(args.to) : undefined,
			angle: args.angle != null ? String(args.angle) : undefined,
			corpus: args.corpus != null ? String(args.corpus) : undefined,
			minGapDays: args.minGapDays as number | undefined,
			detectGaps: args.detectGaps === undefined ? undefined : Boolean(args.detectGaps),
			fillFromKnowledge:
				args.fillFromKnowledge === undefined ? undefined : Boolean(args.fillFromKnowledge),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'find_profile_alignments') {
		return findProfileAlignmentsTool({
			profile: args.profile != null ? String(args.profile) : undefined,
			kind: args.kind != null ? String(args.kind) : undefined,
			status: args.status != null ? String(args.status) : undefined,
			cautionTier: args.cautionTier != null ? String(args.cautionTier) : undefined,
			minScore: args.minScore as number | undefined,
			maxScore: args.maxScore as number | undefined,
			sort: args.sort != null ? String(args.sort) : undefined,
			orderMode: args.orderMode != null ? String(args.orderMode) : undefined,
			offset: args.offset as number | undefined,
			limit: args.limit as number | undefined,
			includeRules: args.includeRules === undefined ? undefined : Boolean(args.includeRules),
			reviewFormat: args.reviewFormat === undefined ? undefined : Boolean(args.reviewFormat),
		});
	}

	if (tool === 'list_timeline_milestone_candidates') {
		return listTimelineMilestoneCandidatesTool({
			status: args.status != null ? String(args.status) : undefined,
			profileId: args.profileId != null ? String(args.profileId) : undefined,
			limit: args.limit as number | undefined,
			offset: args.offset as number | undefined,
		});
	}

	if (tool === 'triage_timeline_milestone') {
		return triageTimelineMilestoneTool({
			action: String(args.action || ''),
			id: args.id != null ? String(args.id) : undefined,
		});
	}

	if (tool === 'triage_profile_alignment') {
		return triageProfileAlignmentTool({
			action: String(args.action || ''),
			id: args.id != null ? String(args.id) : undefined,
			keepId: args.keepId != null ? String(args.keepId) : undefined,
			mergeId: args.mergeId != null ? String(args.mergeId) : undefined,
			preferKeep: args.preferKeep === undefined ? undefined : Boolean(args.preferKeep),
			force: args.force === undefined ? undefined : Boolean(args.force),
			autoMerge: args.autoMerge === undefined ? undefined : Boolean(args.autoMerge),
			dryRun: args.dryRun === undefined ? undefined : Boolean(args.dryRun),
			note: args.note != null ? String(args.note) : undefined,
		});
	}

	if (tool === 'apply_gemini_alignment_triage') {
		return applyGeminiAlignmentTriageTool({
			bundle: args.bundle,
			json: args.json,
			paste: args.paste,
			dryRun: args.dryRun === undefined ? undefined : Boolean(args.dryRun),
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'verify_person_identity') {
		const candidateIdentifiers = Array.isArray(args.candidateIdentifiers)
			? (args.candidateIdentifiers as Array<Record<string, unknown>>)
					.filter((i) => i?.scheme && i?.value)
					.map((i) => ({ scheme: String(i.scheme), value: String(i.value) }))
			: undefined;
		const candidateFirms = Array.isArray(args.candidateFirms)
			? args.candidateFirms.map(String)
			: undefined;
		return verifyPersonIdentityTool({
			profile: String(args.profile || ''),
			candidateName: String(args.candidateName || ''),
			candidateContext: String(args.candidateContext || ''),
			candidateCounty: args.candidateCounty != null ? String(args.candidateCounty) : undefined,
			candidateState: args.candidateState != null ? String(args.candidateState) : undefined,
			candidateFirms,
			candidateIdentifiers,
		});
	}

	if (tool === 'enrich_profile') {
		return enrichProfileTool({
			profile: args.profile != null ? String(args.profile) : undefined,
			includeWikipedia: args.includeWikipedia === undefined ? undefined : Boolean(args.includeWikipedia),
			includeBrokercheck: args.includeBrokercheck === undefined ? undefined : Boolean(args.includeBrokercheck),
			includeKnowledge: args.includeKnowledge === undefined ? undefined : Boolean(args.includeKnowledge),
			includeBryanUcc: args.includeBryanUcc === undefined ? undefined : Boolean(args.includeBryanUcc),
		});
	}

	if (tool === 'save_note') {
		return saveNoteTool({
			title: args.title != null ? String(args.title) : undefined,
			body: args.body != null ? String(args.body) : args.content != null ? String(args.content) : undefined,
			id: args.id != null ? String(args.id) : undefined,
			source: args.source != null ? String(args.source) : undefined,
			linkedProfileId: args.linkedProfileId != null ? String(args.linkedProfileId) : undefined,
		});
	}

	if (tool === 'upsert_profile') {
		const aliasesRaw = args.aliases;
		const aliases = Array.isArray(aliasesRaw)
			? aliasesRaw.map((a) => {
					if (typeof a === 'string') return a;
					if (a && typeof a === 'object') {
						const o = a as Record<string, unknown>;
						return { alias: String(o.alias || ''), kind: o.kind != null ? String(o.kind) : undefined };
					}
					return String(a ?? '');
				})
			: undefined;
		const locations = Array.isArray(args.locations)
			? (args.locations as unknown[]).map((l) => {
					if (typeof l === "string") return { raw: l.trim() };
					const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
					const raw = String(o.raw || o.address || o.location || [o.city, o.state, o.country].filter(Boolean).join(", ") || "").trim();
					return {
						raw,
						role: o.role != null ? String(o.role) : undefined,
						city: o.city != null ? String(o.city) : undefined,
						county: o.county != null ? String(o.county) : undefined,
						state: o.state != null ? String(o.state) : undefined,
						country: o.country != null ? String(o.country) : undefined,
					};
				})
			: undefined;
		const identifiers = Array.isArray(args.identifiers)
			? (args.identifiers as unknown[]).map((i) => {
					if (typeof i === "string") {
						const s = i.trim();
						if (/^https?:\/\//i.test(s) || /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s)) {
							return { scheme: "url", value: s };
						}
						const m = s.match(/^([a-zA-Z0-9_ -]{2,24}):\s*(.+)$/);
						if (m) return { scheme: m[1].trim(), value: m[2].trim() };
						return { scheme: "source_id", value: s };
					}
					const o = (i && typeof i === "object" ? i : {}) as Record<string, unknown>;
					return {
						scheme: String(o.scheme || o.type || o.kind || "").trim(),
						value: String(o.value || o.id || o.url || "").trim(),
					};
				})
			: undefined;
		const links = Array.isArray(args.links)
			? (args.links as Array<Record<string, unknown>>).map((l) => ({
					peerName: l.peerName != null ? String(l.peerName) : undefined,
					peerSlug: l.peerSlug != null ? String(l.peerSlug) : undefined,
					peerType: l.peerType != null ? String(l.peerType) : undefined,
					relationType: l.relationType != null ? String(l.relationType) : undefined,
					roleLabel: l.roleLabel != null ? String(l.roleLabel) : undefined,
					startDate: l.startDate != null ? String(l.startDate) : undefined,
					endDate: l.endDate != null ? String(l.endDate) : undefined,
					note: l.note != null ? String(l.note) : undefined,
					createPeerIfMissing:
						l.createPeerIfMissing === undefined ? undefined : Boolean(l.createPeerIfMissing),
				}))
			: undefined;
		return upsertProfileTool({
			profileType: args.profileType != null ? String(args.profileType) : undefined,
			name: args.name != null ? String(args.name) : undefined,
			slug: args.slug != null ? String(args.slug) : undefined,
			summary: args.summary != null ? String(args.summary) : undefined,
			startDate:
				args.startDate === undefined
					? undefined
					: args.startDate === null || String(args.startDate).trim() === ''
						? null
						: String(args.startDate),
			endDate:
				args.endDate === undefined
					? undefined
					: args.endDate === null || String(args.endDate).trim() === ''
						? null
						: String(args.endDate),
			status: args.status != null ? String(args.status) : undefined,
			aliases,
			locations,
			identifiers,
			links,
			metadata:
				args.metadata && typeof args.metadata === 'object' && !Array.isArray(args.metadata)
					? (args.metadata as Record<string, unknown>)
					: undefined,
			sourceCorpus: args.sourceCorpus != null ? String(args.sourceCorpus) : undefined,
			createPeerIfMissing:
				args.createPeerIfMissing === undefined ? undefined : Boolean(args.createPeerIfMissing),
			dryRun: args.dryRun === undefined ? undefined : Boolean(args.dryRun),
		});
	}

	if (tool === 'search_wikipedia') {
		return searchWikipedia({
			query: args.query != null ? String(args.query) : undefined,
			limit: args.limit as number | undefined,
			start: args.start as number | undefined,
			includeExtracts: args.includeExtracts === undefined ? undefined : Boolean(args.includeExtracts),
			extractLimit: args.extractLimit as number | undefined,
			extractChars: args.extractChars as number | undefined,
		});
	}

	if (tool === 'web_search') {
		const preferHosts = Array.isArray(args.preferHosts)
			? args.preferHosts.map(String)
			: args.preferHosts != null
				? [String(args.preferHosts)]
				: undefined;
		const result = await searchWeb({
			query: args.query != null ? String(args.query) : undefined,
			limit: args.limit as number | undefined,
			categories: args.categories != null ? String(args.categories) : undefined,
			preferHosts,
		});
		return { ok: result.ok, result };
	}

	if (tool === 'search_concealment_scrubs') {
		return searchConcealmentScrubs({
			query: args.query != null ? String(args.query) : undefined,
			channel: args.channel != null ? String(args.channel) : undefined,
			videoId: args.videoId != null ? String(args.videoId) : undefined,
			timelinesOnly: args.timelinesOnly === undefined ? undefined : Boolean(args.timelinesOnly),
			includeOcr: args.includeOcr === undefined ? undefined : Boolean(args.includeOcr),
			limit: args.limit as number | undefined,
			maxCharsPerHit: args.maxCharsPerHit as number | undefined,
		});
	}

	if (tool === 'search_twdb_trinity') {
		return searchTwdbTrinity({
			query: args.query != null ? String(args.query) : undefined,
			docType: args.docType != null ? String(args.docType) : undefined,
			gma: args.gma != null ? String(args.gma) : undefined,
			topic: args.topic != null ? String(args.topic) : undefined,
			year: args.year as number | string | undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_digital_earth') {
		return searchDigitalEarth({
			query: args.query != null ? String(args.query) : undefined,
			kind: args.kind as 'page' | 'pdf' | 'video' | 'data_layer' | 'any' | undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_pqw_itmo') {
		return searchPqwItmo({
			query: args.query != null ? String(args.query) : undefined,
			kind: args.kind as 'page' | 'pdf' | 'speaker' | 'any' | undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_meta25') {
		return searchMeta25({
			query: args.query != null ? String(args.query) : undefined,
			kind: args.kind as 'page' | 'pdf' | 'video' | 'speaker' | 'any' | undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'search_physics_congress') {
		return searchPhysicsCongress({
			query: args.query != null ? String(args.query) : undefined,
			kind: args.kind as 'page' | 'pdf' | 'speaker' | 'doc' | 'any' | undefined,
			limit: args.limit as number | undefined,
		});
	}

	if (tool === 'current_time') {
		const now = new Date();
		return {
			ok: true,
			result: {
				iso: now.toISOString(),
				local: now.toString(),
				timezoneOffsetMinutes: now.getTimezoneOffset(),
				unixMs: now.getTime(),
			},
		};
	}

	if (tool === 'fetch_url') {
		const fetched = await fetchUrlForResearch(
			args.url,
			args.maxChars,
			args.downloadPdfs,
			args.maxPdfs,
		);
		return { ok: fetched.ok, result: fetched.result };
	}

	return { ok: false, result: { error: `unknown tool: ${name}` } };
}
