/**
 * Architecture flow map + config knobs for the /dashboard page.
 * Interactive nodes (no ASCII). Live values resolved in /api/dashboard;
 * editable knobs via /api/dashboard/knobs → .data/dashboard-knob-overrides.json.
 */

export type PipelineLane = 'chat' | 'profiles' | 'data' | 'infra';

export type PipelineStep = {
	id: string;
	lane: PipelineLane;
	title: string;
	detail: string;
	codePath: string;
	perfNote?: string;
};

export type ConfigKnob = {
	env: string;
	defaultValue: string;
	summary: string;
	affects: string;
	/** When true, changing this can load more VRAM / slower Ollama. */
	ollamaSensitive?: boolean;
	/** Control kind for Architecture node editors. */
	control?: 'toggle' | 'number' | 'text';
};

/** Who the registry ID can identify (not firm-only). */
export type FlowIdSubject = 'firm' | 'person' | 'location' | 'instrument';

export type FlowIdRow = {
	id: string;
	fullName: string;
	issuer: string;
	scope: string;
	/** Subjects this ID can bind — strongest entity indicator within its registry. */
	subjects: FlowIdSubject[];
	/** Local `profile_identifiers.scheme` when mapped. */
	profileScheme?: string;
};

export type FlowNode = {
	id: string;
	lane: PipelineLane;
	title: string;
	detail: string;
	codePath?: string;
	perfNote?: string;
	/** Related agent tools shown on the node. */
	tools?: string[];
	/** Env knobs editable from this node. */
	knobs?: string[];
	/** Optional live status key under data.live (sidecars.kiwix, ollama, …). */
	liveKey?: string;
	/** Identifier taxonomy rows for functional-layer nodes. */
	idRows?: FlowIdRow[];
	children?: FlowNode[];
};

/**
 * Hierarchy = request/enrich flow + parallel entity-ID map.
 * Gate → chat · identifier layers · profiles enrich · sidecars.
 * IDs are organized by functional layer (not one universal registry).
 */
export const FLOW_NODES: FlowNode[] = [
	{
		id: 'gate',
		lane: 'infra',
		title: 'Local-only gate + PWA',
		detail:
			'rejectUnlessLocalResearch (loopback / ALLOW_LOCAL_AI). PWA shell art-sw-v15 caches icons only; chat/enrich/Ollama stay network-only.',
		codePath: 'src/lib/research/guard.ts · public/sw.js',
		knobs: ['ALLOW_LOCAL_AI'],
		children: [
			{
				id: 'surface-chat',
				lane: 'chat',
				title: 'Surface · AI Chat (/chat)',
				detail: 'ResearchClient ask box, session history, attachments OCR, slash commands, RAG toggles.',
				codePath: 'src/components/ResearchClient.tsx → POST /api/chat',
				knobs: [
					'RESEARCH_CHAT_HISTORY_MAX_CHARS',
					'RESEARCH_CHAT_HISTORY_RECENT_TURNS',
					'RESEARCH_RAG_AUTO',
				],
				children: [
					{
						id: 'chat-route',
						lane: 'chat',
						title: '1 · Route model + RAG retrieve',
						detail:
							'routeResearchModel picks chat/tools/reason/router. Optional planner. Hybrid FTS+cosine retrieve overlaps routing.',
						codePath: 'orchestrator.ts · knowledge/retrieve.ts · agent.ts',
						perfNote: 'Planner / heavy reasoner can evict the warm tools model on 8GB VRAM.',
						knobs: [
							'OLLAMA_BASE_URL',
							'RESEARCH_OLLAMA_NUM_CTX',
							'RESEARCH_OLLAMA_KEEP_ALIVE',
							'RESEARCH_PLANNER',
							'RESEARCH_HEAVY_REASON',
							'RESEARCH_DECISION_MODEL',
							'RESEARCH_EMBED_MODEL',
							'RESEARCH_RAG_TOP_K',
						],
						liveKey: 'ollama',
					},
					{
						id: 'chat-tools',
						lane: 'chat',
						title: '2 · Tool loop',
						detail:
							'Ollama tool calls via runResearchTool. Corpora, FINRA Redis (CRD#), wiki, web, fetch, charts, profiles.',
						codePath: 'agent.ts · tools.ts · ollama.ts',
						perfNote: 'RESEARCH_AGENT_MAX_ROUNDS default 8 (cap 12).',
						knobs: ['RESEARCH_AGENT_MAX_ROUNDS', 'RESEARCH_OLLAMA_NUM_CTX'],
						tools: [
							'search_knowledge',
							'search_profiles',
							'enrich_profile',
							'search_finra_sidecar',
							'lookup_brokercheck',
							'lookup_firm_connections',
							'search_wikipedia',
							'web_search',
							'fetch_url',
							'inspect_canvas_graph',
							'chart_filings',
							'make_logo',
							'search_authority_timelines',
							'search_entity_dossiers',
							'search_concealment_scrubs',
							'search_cdc_covid_timeline',
							'search_dod_covid_timeline',
							'search_gemini_qa',
							'search_digital_earth',
							'search_pqw_itmo',
							'search_physics_congress',
							'search_twdb_trinity',
							'search_regional_history',
							'search_iwm_conflict_timeline',
							'current_time',
						],
					},
					{
						id: 'chat-answer',
						lane: 'chat',
						title: '3 · Answer / merge / fact-check',
						detail: 'Stream answer; optional multi-worker merge; optional bespoke-minicheck fact-check.',
						codePath: 'agent.ts',
						knobs: ['RESEARCH_HEAVY_REASON', 'RESEARCH_FACTCHECK'],
					},
					{
						id: 'chat-persist',
						lane: 'chat',
						title: 'Optional persist',
						detail: 'ingestChatPair / ingestFetchFromToolTrace into knowledge.sqlite when Remember is on.',
						codePath: 'api/chat/route.ts · knowledge/ingest.ts',
					},
				],
			},
			{
				id: 'entity-ids',
				lane: 'profiles',
				title: 'Entity identifiers · functional layers (global)',
				detail:
					'Global reach: these registry IDs are the strongest entity indicators — stronger than name/alias alone. There is no single universal registry; layers are securities, corporate formation, tax/charity, banking/payments, and procurement/supply-chain. Subjects are firm, person, location/facility, and instrument (not firms only). Profiles join layers via profile_identifiers; same-kind major IDs drive align/merge.',
				codePath: 'profiles/types.ts IdentifierScheme · store.ts MAJOR_IDENTITY_SCHEMES',
				perfNote:
					'Firm↔person: same CRD namespace but never merge across kinds. Instrument IDs (CUSIP/ISIN/FIGI) never equal the issuer entity. Person strongest keys: CRD, CIK, SSN/ITIN, national_tin/national_id, ORCID/ISNI/VIAF, passport/DL, NPI.',
				children: [
					{
						id: 'ids-person',
						lane: 'profiles',
						title: '0 · Person identifiers (global strongest)',
						detail:
							'Natural-person keys for global reach. Prefer registry IDs over name alone. CRD + CIK from securities layer; US SSN/ITIN and foreign national TIN/civil IDs from tax/civil registries; ORCID/ISNI/VIAF for researchers/creators; passport/DL/NPI for travel and licensed practice. EIN/LEI/DUNS are firm-only — do not put them on people.',
						codePath: 'profiles/types.ts · store.ts MAJOR_IDENTITY_SCHEMES · ProfilesClient identifiers',
						idRows: [
							{
								id: 'CRD',
								fullName: 'Central Registration Depository (individual)',
								issuer: 'FINRA / IARD',
								subjects: ['person'],
								scope:
									'Permanent personal CRD for RR/IAR; follows the human across employers. Same numeric namespace as firm CRD — never merge person↔firm on the number.',
								profileScheme: 'finra_crd',
							},
							{
								id: 'CIK',
								fullName: 'Central Index Key (individual filer)',
								issuer: 'U.S. SEC (EDGAR)',
								subjects: ['person'],
								scope:
									'Officers, directors, 10%+ owners (Forms 3/4/5), Schedule 13D/G filers — individuals as well as issuers.',
								profileScheme: 'sec_cik',
							},
							{
								id: 'SSN',
								fullName: 'U.S. Social Security Number',
								issuer: 'U.S. SSA / IRS',
								subjects: ['person'],
								scope: 'US individual tax/identity — sensitive. Parallel to EIN (org-only).',
								profileScheme: 'us_ssn',
							},
							{
								id: 'ITIN',
								fullName: 'Individual Taxpayer Identification Number',
								issuer: 'U.S. IRS',
								subjects: ['person'],
								scope: 'US tax ID for individuals ineligible for SSN.',
								profileScheme: 'us_itin',
							},
							{
								id: 'National TIN / NIF',
								fullName: 'National personal tax identifier',
								issuer: 'National tax authorities',
								subjects: ['person'],
								scope:
									'Store as cc:value (e.g. es:NIF…, br:CPF…). Spain NIF and many TIN systems cover persons; US uses SSN/ITIN schemes instead.',
								profileScheme: 'national_tin',
							},
							{
								id: 'National ID',
								fullName: 'National civil / population ID',
								issuer: 'National civil registries',
								subjects: ['person'],
								scope:
									'Store as cc:value (e.g. in:Aadhaar…, mx:CURP…, gb:NINO…, ca:SIN…, jp:MyNumber…).',
								profileScheme: 'national_id',
							},
							{
								id: 'ORCID',
								fullName: 'Open Researcher and Contributor ID',
								issuer: 'ORCID.org',
								subjects: ['person'],
								scope: 'Global researcher/contributor persistent ID.',
								profileScheme: 'orcid',
							},
							{
								id: 'ISNI',
								fullName: 'International Standard Name Identifier',
								issuer: 'ISNI International Agency',
								subjects: ['person'],
								scope: 'ISO 27729 public identity for persons and organizations in creative/research works — primary person use here.',
								profileScheme: 'isni',
							},
							{
								id: 'VIAF',
								fullName: 'Virtual International Authority File',
								issuer: 'OCLC / national libraries',
								subjects: ['person'],
								scope: 'Authority cluster linking national library person records.',
								profileScheme: 'viaf',
							},
							{
								id: 'NPI',
								fullName: 'National Provider Identifier',
								issuer: 'U.S. CMS (NPPES)',
								subjects: ['person', 'firm'],
								scope: 'US healthcare practitioners (Type 1) and org providers (Type 2).',
								profileScheme: 'npi',
							},
							{
								id: 'Passport',
								fullName: 'Passport book number',
								issuer: 'National passport authorities',
								subjects: ['person'],
								scope: 'Travel identity; local scheme currently US-oriented (us_passport).',
								profileScheme: 'us_passport',
							},
							{
								id: 'Driver license',
								fullName: 'Driver license / state ID',
								issuer: 'State / provincial DMVs',
								subjects: ['person'],
								scope: 'Subnational personal ID; note issuing state in summary.',
								profileScheme: 'driver_license',
							},
							{
								id: 'Wikidata',
								fullName: 'Wikidata Q-ID',
								issuer: 'Wikimedia',
								subjects: ['person', 'firm'],
								scope: 'Public knowledge-graph identity for notable people and orgs.',
								profileScheme: 'wikidata',
							},
						],
					},
					{
						id: 'ids-securities',
						lane: 'profiles',
						title: '1 · Financial & securities (US & global)',
						detail:
							'Broker-dealers, RIAs, EDGAR filers, derivatives counterparties, and listed instruments. Redis + BrokerCheck + AdviserInfo key on CRD# (firm or individual). CIK covers firms and human filers. LEI is legal-entity only. ISIN/CUSIP/FIGI are instruments.',
						codePath: 'finraRedis.ts · brokercheckLookup.ts · finraVisualizerMirror.ts',
						tools: ['search_finra_sidecar', 'lookup_brokercheck', 'lookup_firm_connections'],
						liveKey: 'sidecars.redis',
						knobs: ['FINRA_REDIS', 'FINRA_REDIS_URL'],
						idRows: [
							{
								id: 'CRD',
								fullName: 'Central Registration Depository Number',
								issuer: 'FINRA / NASAA (US) · IARD for advisers',
								subjects: ['firm', 'person'],
								scope:
									'Firms (BD/RIA) and individuals (RR/IAR) — permanent personal CRD follows the human across employers. Primary Redis key; live BrokerCheck + AdviserInfo validate this CRD# only.',
								profileScheme: 'finra_crd',
							},
							{
								id: 'CRD Branch ID',
								fullName: 'FINRA / IARD branch office CRD',
								issuer: 'FINRA / IARD (US)',
								subjects: ['location'],
								scope:
									'Distinct branch-office CRD identifiers separate from the parent firm CRD. Location/facility key within the securities layer.',
							},
							{
								id: 'SEC File #',
								fullName: 'SEC Registration / File Number',
								issuer: 'U.S. SEC',
								subjects: ['firm'],
								scope:
									'Prefixed by entity type (8- BD, 801- RIA, 001- Exchange Act issuers). Stored as metadata / source_id (not a separate scheme).',
								profileScheme: 'source_id',
							},
							{
								id: 'CIK',
								fullName: 'Central Index Key',
								issuer: 'U.S. SEC (EDGAR)',
								subjects: ['firm', 'person'],
								scope:
									'Any EDGAR filer: issuers plus individuals (officers/directors, 10%+ owners Forms 3/4/5, Schedule 13D/G). Subsidiaries of issuers use parent_sec_cik.',
								profileScheme: 'sec_cik',
							},
							{
								id: 'LEI',
								fullName: 'Legal Entity Identifier',
								issuer: 'GLEIF / accredited LOUs (global)',
								subjects: ['firm'],
								scope:
									'20-char ISO 17442 for legal entities only (corps, funds, trusts, nonprofits, governments) — never natural persons. Level 1/2 parent maps. Not yet a first-class profile scheme.',
							},
							{
								id: 'ISIN / CUSIP / FIGI',
								fullName: 'Security Identifiers',
								issuer: 'ANNA / CUSIP Global / OpenFIGI',
								subjects: ['instrument'],
								scope:
									'Identify specific securities (stocks, bonds, options, funds) — not the issuing firm. One issuer → many CUSIPs/ISINs. Local scheme: cusip.',
								profileScheme: 'cusip',
							},
							{
								id: 'GIIN',
								fullName: 'Global Intermediary Identification Number',
								issuer: 'U.S. IRS (FATCA)',
								subjects: ['firm'],
								scope: '19-char ID for FFIs / NFFEs under FATCA. Not yet a first-class profile scheme.',
							},
							{
								id: 'Ticker',
								fullName: 'Exchange listing symbol',
								issuer: 'Exchange / SEC company tickers',
								subjects: ['instrument', 'firm'],
								scope:
									'Listing symbol tied to venue+country (NYSE:BA ≠ LSE:BA). Points at a listed instrument/issuer pair; not a personal ID.',
								profileScheme: 'ticker',
							},
						],
						children: [
							{
								id: 'ids-crd-check',
								lane: 'profiles',
								title: 'CRD# check · Redis → BrokerCheck + AdviserInfo',
								detail:
									'For person or firm with finra_crd: (1) local Redis finra:/sec: individual|firm by that CRD#; (2) live BrokerCheck + AdviserInfo in parallel only for cron / profile-select validation of the same CRD#; (3) preserve custom summaries ≥40 chars. Firm connections from Redis firm-connections:firm:{crd}. Branch CRDs stay location-scoped.',
								codePath: 'profiles/enrich.ts · brokercheckLookup.ts · finraRedis.ts',
								tools: ['lookup_brokercheck', 'search_finra_sidecar', 'lookup_firm_connections'],
								liveKey: 'sidecars.redis',
								knobs: ['FINRA_REDIS', 'FINRA_REDIS_URL'],
								perfNote: 'Never treat person CRD ↔ firm CRD as the same entity.',
							},
						],
					},
					{
						id: 'ids-corporate',
						lane: 'profiles',
						title: '2 · Corporate formation & registries',
						detail:
							'Charter / file numbers prove legal formation (orgs). SIRET is the establishment/location sibling of SIREN. Unique within issuer jurisdiction — global coverage via national registries.',
						idRows: [
							{
								id: 'State Charter / File #',
								fullName: 'State formation / SOS file number',
								issuer: 'US Secretary of State (e.g. DE Div. of Corps, TX SOS)',
								subjects: ['firm'],
								scope: 'LLC / corp / LP / nonprofit formation — organizations only. Local: tx_sos_file, ok_sos_file.',
								profileScheme: 'tx_sos_file',
							},
							{
								id: 'CRN',
								fullName: 'Company Registration Number',
								issuer: 'UK Companies House',
								subjects: ['firm'],
								scope: '8-char CRN for companies/LLPs (SC Scotland, NI Northern Ireland, OC LLPs) — legal entities only.',
							},
							{
								id: 'SIREN',
								fullName: 'Système d’identification du répertoire des entreprises',
								issuer: 'INSEE (France)',
								subjects: ['firm'],
								scope: '9-digit legal-entity ID for the enterprise.',
							},
							{
								id: 'SIRET',
								fullName: 'Système d’identification du répertoire des établissements',
								issuer: 'INSEE (France)',
								subjects: ['location'],
								scope: '14-digit = SIREN + 5-digit NIC; each physical establishment / branch office.',
							},
							{
								id: 'HRB / HRA',
								fullName: 'Handelsregister numbers',
								issuer: 'Amtsgericht (Germany)',
								subjects: ['firm'],
								scope: 'HRB corporations (GmbH/AG); HRA partnerships — organizations only.',
							},
							{
								id: 'USCC',
								fullName: 'Unified Social Credit Code',
								issuer: 'SAMR (Mainland China)',
								subjects: ['firm'],
								scope: '18-char code unifying business license, tax, and organization codes.',
							},
							{
								id: 'CIN / LLPIN',
								fullName: 'Corporate / LLP Identity Number',
								issuer: 'Ministry of Corporate Affairs (India)',
								subjects: ['firm'],
								scope: '21-char CIN encoding listing, industry, state, year, ownership.',
							},
							{
								id: 'ACN / ARBN',
								fullName: 'Australian Company / Registered Body Number',
								issuer: 'ASIC (Australia)',
								subjects: ['firm'],
								scope: '9-digit ACN domestic; ARBN for foreign/registrable bodies.',
							},
							{
								id: 'EUID',
								fullName: 'European Unique Identifier',
								issuer: 'BRIS (EU)',
								subjects: ['firm'],
								scope: 'Cross-border wrapper: country + national register + national number.',
							},
						],
					},
					{
						id: 'ids-tax',
						lane: 'profiles',
						title: '3 · Tax & nonprofit / charity',
						detail:
							'Tax registries often index both organizations and individuals (parallel tracks). EIN is org-only in the US; SSN/ITIN are personal; TIN/NIF systems abroad often cover both. Charity numbers are organization-scoped.',
						idRows: [
							{
								id: 'EIN',
								fullName: 'Employer Identification Number',
								issuer: 'U.S. IRS',
								subjects: ['firm'],
								scope:
									'9-digit XX-XXXXXXX for corps, LLCs, trusts, 501(c) — organizations only (individuals use SSN/ITIN). Conflicting EINs block stronger shared-ID merges.',
								profileScheme: 'irs_ein',
							},
							{
								id: 'Charity Commission #',
								fullName: 'England & Wales / Scotland charity number',
								issuer: 'Charity Commission / OSCR',
								subjects: ['firm'],
								scope: 'Charity registration separate from Companies House CRN — organizations only.',
							},
							{
								id: 'CRA BN (RR)',
								fullName: 'Canada Revenue Agency Business Number (charity)',
								issuer: 'CRA (Canada)',
								subjects: ['firm'],
								scope: '15-char BN; RR0001 program account = registered charity.',
							},
							{
								id: 'ABN',
								fullName: 'Australian Business Number',
								issuer: 'Australian Business Register',
								subjects: ['firm'],
								scope: '11-digit ABN; ACNC cross-check for registered charities.',
							},
							{
								id: 'VAT / TIN / NIF',
								fullName: 'National tax / VAT identifiers',
								issuer: 'National tax authorities',
								subjects: ['firm', 'person'],
								scope:
									'Same or parallel tracks for businesses and individuals (e.g. Spain NIF; US EIN vs SSN/ITIN; Brazil CNPJ vs CPF). Person values → national_tin (cc:value) or us_ssn / us_itin; org EIN → irs_ein.',
								profileScheme: 'national_tin',
							},
							{
								id: 'SSN / ITIN',
								fullName: 'U.S. individual tax IDs',
								issuer: 'U.S. SSA / IRS',
								subjects: ['person'],
								scope: 'Person-only US tax identity (EIN is org-only). Schemes: us_ssn, us_itin.',
								profileScheme: 'us_ssn',
							},
							{
								id: 'State Charity Reg #',
								fullName: 'US state charitable solicitation number',
								issuer: 'State AGs / SOS (~40 states)',
								subjects: ['firm'],
								scope: 'e.g. NY Charities Bureau registration for solicitation — organizations.',
							},
							{
								id: 'TX Taxpayer #',
								fullName: 'Texas taxpayer number',
								issuer: 'Texas Comptroller',
								subjects: ['firm'],
								scope: 'State tax account for TX entities.',
								profileScheme: 'tx_taxpayer',
							},
						],
					},
					{
						id: 'ids-banking',
						lane: 'profiles',
						title: '4 · Banking, payment & credit institutions',
						detail:
							'Prudential and payment IDs for institutions — organizations only; separate from holding-company SEC/CRD person records.',
						idRows: [
							{
								id: 'RSSD ID',
								fullName: 'Federal Reserve NIC RSSD',
								issuer: 'Federal Reserve (NIC)',
								subjects: ['firm'],
								scope: 'Banks, credit unions, BHCs, foreign banking orgs — institutions only.',
							},
							{
								id: 'FDIC Cert #',
								fullName: 'FDIC certificate number',
								issuer: 'FDIC (US)',
								subjects: ['firm'],
								scope: 'FDIC-insured depository (bank subsidiary, not parent holding company).',
							},
							{
								id: 'NCUA Charter #',
								fullName: 'NCUA charter number',
								issuer: 'NCUA (US)',
								subjects: ['firm'],
								scope: 'Federally insured credit unions.',
							},
							{
								id: 'BIC / SWIFT',
								fullName: 'Business Identifier Code',
								issuer: 'SWIFT (global)',
								subjects: ['firm'],
								scope: '8- or 11-char ISO 9362 for financial and non-financial institutions on wire networks.',
							},
							{
								id: 'ABA Routing #',
								fullName: 'ABA routing transit number',
								issuer: 'Accuity / ABA (US)',
								subjects: ['firm'],
								scope: '9-digit ACH / Fedwire institution ID.',
							},
						],
					},
					{
						id: 'ids-procurement',
						lane: 'profiles',
						title: '5 · Procurement, supply chain & commercial',
						detail:
							'Vendors and contractors are org-scoped (UEI/DUNS/CAGE). GLN and EPA FRS also bind physical locations/facilities. PermID can link orgs and instruments.',
						idRows: [
							{
								id: 'UEI',
								fullName: 'Unique Entity Identifier',
								issuer: 'U.S. GSA (SAM.gov)',
								subjects: ['firm'],
								scope: '12-char alphanumeric; replaced DUNS (Apr 2022) for federal grants/contracts — organizations only.',
							},
							{
								id: 'CAGE / NCAGE',
								fullName: 'Commercial and Government Entity code',
								issuer: 'DLA (US) / NATO',
								subjects: ['firm'],
								scope: '5-char code for defense contractors, manufacturers, suppliers — organizations.',
							},
							{
								id: 'DUNS',
								fullName: 'Dun & Bradstreet D-U-N-S',
								issuer: 'Dun & Bradstreet (private)',
								subjects: ['firm'],
								scope: '9-digit proprietary global business / family-tree / credit ID — organizations only.',
							},
							{
								id: 'GLN',
								fullName: 'Global Location Number',
								issuer: 'GS1 (global)',
								subjects: ['firm', 'location'],
								scope:
									'13-digit ID for legal entities and specific physical sites (warehouses, docks, stores) in supply chain/customs.',
							},
							{
								id: 'EPA FRS ID',
								fullName: 'EPA Facility Registry Service ID',
								issuer: 'U.S. EPA',
								subjects: ['location'],
								scope: 'Specific physical industrial facilities/sites — not the parent corporation alone.',
							},
							{
								id: 'PermID',
								fullName: 'LSEG Refinitiv PermID',
								issuer: 'LSEG (Refinitiv)',
								subjects: ['firm', 'instrument'],
								scope: 'Permanent URI/ID linking organizations, instruments, and quotes across datasets.',
							},
						],
					},
				],
			},
			{
				id: 'surface-profiles',
				lane: 'profiles',
				title: 'Surface · Profiles (/profiles)',
				detail:
					'Entity cards, timeline, links, alignments, Sync & Align, Auto Research. Enrich joins the identifier layers above — securities path keys on CRD#.',
				codePath: 'src/components/ProfilesClient.tsx → /api/profiles*',
				knobs: ['PROFILES_FOCUS_ON_ENRICH_COMPLETE'],
				tools: [
					'search_profiles',
					'get_profile_timeline',
					'find_profile_alignments',
					'enrich_profile',
					'upsert_profile',
					'verify_person_identity',
				],
				children: [
					{
						id: 'enrich-redis',
						lane: 'profiles',
						title: 'Enrich 1 · Redis CRDs (CRD# only)',
						detail:
							'When finra_crd is present on a person or firm: read local Redis finra:/sec: individual|firm by that CRD#. Live BrokerCheck + AdviserInfo run together only for cron / profile-select validation of the same CRD#. Custom summary ≥40 chars preserved. Does not pull CIK/EIN/LEI from BC/AI — those stay in their own ID layers.',
						codePath: 'profiles/enrich.ts · finraRedis.ts · brokercheckLookup.ts · finraVisualizerMirror.ts',
						tools: ['search_finra_sidecar', 'lookup_brokercheck', 'lookup_firm_connections'],
						liveKey: 'sidecars.redis',
						knobs: ['FINRA_REDIS', 'FINRA_REDIS_URL'],
						perfNote: 'Person CRD ↔ firm CRD never merge as the same entity.',
					},
					{
						id: 'enrich-wiki',
						lane: 'profiles',
						title: 'Enrich 2 · Wikipedia / Kiwix',
						detail: 'Offline English Wikipedia via kiwix-serve; identity-gated merges.',
						codePath: 'profiles/enrich.ts · wikipediaSearch.ts',
						tools: ['search_wikipedia'],
						liveKey: 'sidecars.kiwix',
						knobs: ['KIWIX_SERVE_ORIGIN'],
					},
					{
						id: 'enrich-knowledge',
						lane: 'profiles',
						title: 'Enrich 3 · Knowledge / deeds',
						detail: 'Local knowledge.sqlite county deeds + Research Drive cross-match.',
						codePath: 'profiles/enrich.ts · knowledge/*',
						tools: ['search_knowledge'],
						knobs: ['RESEARCH_EMBED_MODEL'],
					},
					{
						id: 'enrich-freeorg',
						lane: 'profiles',
						title: 'Enrich 4 · Free-org',
						detail: 'Wikidata / Nominatim / ProPublica HQ + founding date for org types (EIN / charity cues).',
						codePath: 'profiles/freeOrgEnrich.ts',
					},
					{
						id: 'enrich-timeline',
						lane: 'profiles',
						title: 'Enrich 5 · Timeline sync',
						detail:
							'Validated milestones written during each enrich merge; summary timeline sync helpers. When PROFILES_FOCUS_ON_ENRICH_COMPLETE is on, Profiles jumps to the card after Hydrate / auto-research finishes.',
						codePath: 'profiles/store.ts · syncSummaryTimeline.ts · ProfilesClient.tsx',
						tools: ['get_profile_timeline', 'list_timeline_milestone_candidates', 'triage_timeline_milestone'],
						knobs: ['PROFILES_FOCUS_ON_ENRICH_COMPLETE'],
					},
					{
						id: 'align',
						lane: 'profiles',
						title: 'Align & merge',
						detail:
							'runAlignmentPass on shared IDs by layer (same-kind CRD, CIK, EIN, ticker venue…). One major ID → one card; conflicting EINs block stronger shared-ID merges.',
						codePath: 'profiles/align.ts · store.ts',
						tools: ['find_profile_alignments', 'triage_profile_alignment', 'apply_gemini_alignment_triage'],
					},
				],
			},
			{
				id: 'sidecars',
				lane: 'data',
				title: 'Sidecars & corpora',
				detail: 'Local services and bulk mirrors the chat/enrich tools read.',
				codePath: '.data/* · long-running watchers',
				children: [
					{
						id: 'sidecar-ollama',
						lane: 'data',
						title: 'Ollama',
						detail: 'Chat, tools, embed, vision OCR on :11434.',
						liveKey: 'ollama',
						knobs: [
							'OLLAMA_BASE_URL',
							'RESEARCH_OLLAMA_NUM_CTX',
							'RESEARCH_OLLAMA_KEEP_ALIVE',
							'RESEARCH_OLLAMA_NUM_PREDICT',
							'RESEARCH_OLLAMA_REPEAT_PENALTY',
							'RESEARCH_SYNTHESIS_SECTIONS',
						],
					},
					{
						id: 'sidecar-redis',
						lane: 'data',
						title: 'Redis FINRA/SEC by CRD#',
						detail:
							'finra:* / sec:* detail + firm-connections keyed by CRD#. Primary securities-layer source before live BrokerCheck/AdviserInfo.',
						liveKey: 'sidecars.redis',
						knobs: ['FINRA_REDIS', 'FINRA_REDIS_URL'],
						tools: ['search_finra_sidecar', 'lookup_firm_connections'],
					},
					{
						id: 'sidecar-kiwix',
						lane: 'data',
						title: 'Kiwix Wikipedia',
						detail: 'kiwix-serve offline ZIM (auto-ensure on pnpm dev/start).',
						liveKey: 'sidecars.kiwix',
						knobs: ['KIWIX_SERVE_ORIGIN'],
						tools: ['search_wikipedia'],
					},
					{
						id: 'sidecar-searx',
						lane: 'data',
						title: 'SearXNG',
						detail: 'Local metasearch for web_search.',
						liveKey: 'sidecars.searxng',
						knobs: ['SEARXNG_ORIGIN'],
						tools: ['web_search'],
					},
					{
						id: 'sidecar-comfy',
						lane: 'data',
						title: 'ComfyUI',
						detail: 'Local image workflows (make_logo / canvas helpers).',
						liveKey: 'sidecars.comfyui',
						knobs: ['COMFYUI_ORIGIN'],
						tools: ['make_logo'],
					},
					{
						id: 'sidecar-corpora',
						lane: 'data',
						title: 'NBI / NID / deeds corpora',
						detail: 'US bridges NBI, dams NID, Bryan/OKCR/Dallas deed mirrors under .data/.',
						liveKey: 'sidecars.nbi',
						tools: ['search_knowledge', 'chart_filings'],
					},
				],
			},
		],
	},
];

/** Flat list for lane filters (derived from FLOW_NODES depth-first). */
export const PIPELINE_STEPS: PipelineStep[] = (() => {
	const out: PipelineStep[] = [];
	const walk = (nodes: FlowNode[]) => {
		for (const n of nodes) {
			out.push({
				id: n.id,
				lane: n.lane,
				title: n.title,
				detail: n.detail,
				codePath: n.codePath || '',
				perfNote: n.perfNote,
			});
			if (n.children?.length) walk(n.children);
		}
	};
	walk(FLOW_NODES);
	return out;
})();

export const CONFIG_KNOBS: ConfigKnob[] = [
	{
		env: 'OLLAMA_BASE_URL',
		defaultValue: 'http://127.0.0.1:11434',
		summary: 'Ollama HTTP origin',
		affects: 'All chat, tools, embed, vision OCR',
		ollamaSensitive: true,
		control: 'text',
	},
	{
		env: 'RESEARCH_OLLAMA_NUM_CTX',
		defaultValue: '16384',
		summary: 'Chat context window tokens',
		affects: 'VRAM / KV cache size for tool loops',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_OLLAMA_KEEP_ALIVE',
		defaultValue: '2h',
		summary: 'How long Ollama keeps chat models loaded',
		affects: 'Cold-start vs VRAM residency (boot Warm Core uses -1)',
		ollamaSensitive: true,
		control: 'text',
	},
	{
		env: 'RESEARCH_OLLAMA_NUM_PREDICT',
		defaultValue: '-1',
		summary: 'Max output tokens (-1 = uncapped up to num_ctx)',
		affects: 'Stops early cutoffs that truncate trees/timelines',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_OLLAMA_TEMPERATURE',
		defaultValue: '(mode preset)',
		summary: 'Override sampling temperature for all chat modes',
		affects: 'Factual precision vs diversity (synthesis default 0.35)',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_OLLAMA_REPEAT_PENALTY',
		defaultValue: '1.08',
		summary: 'Repetition penalty (keep ≤1.1 for tables/trees)',
		affects: 'High values abort structured markdown early',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_OLLAMA_MIN_P',
		defaultValue: '0.05',
		summary: 'min_p sampler floor',
		affects: 'Tail quality on local 7B–27B chat',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_SYNTHESIS_SECTIONS',
		defaultValue: '0',
		summary: 'Force outline→section expand on heavy reason',
		affects: 'Longer structured answers; more round-trips',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_PLANNER',
		defaultValue: '0',
		summary: 'Enable second-model planner/router',
		affects: 'May evict warm tools model on 8GB GPU',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_HEAVY_REASON',
		defaultValue: '0',
		summary: 'Always allow larger reason/merge worker',
		affects: '26B/27B can span 16GB+6GB and evict ornith',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_HEAVY_REASON_AUTO',
		defaultValue: '1',
		summary: 'Escalate to ≤14B reasoner after ≥4 tool results',
		affects: 'One-shot deepseek-r1:14b without global HEAVY_REASON',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_DECISION_MODEL',
		defaultValue: 'nimble:latest (or nimble-chart-studio)',
		summary: 'Stage-1 Chart Studio create-gate / systemone model',
		affects: 'Typed CREATE/LINK/COLLISION/REVIEW decisions on 16GB eGPU',
		ollamaSensitive: true,
		control: 'text',
	},
	{
		env: 'RESEARCH_NUANCE_MODEL',
		defaultValue: 'laguna-xs-2.1 | nemotron-3.5-lightning | qwen3.8:27b | ornith',
		summary: 'Stage-2 nuance escalate when create-gate returns NEEDS_REVIEW',
		affects: 'Ambiguous keyword→profile mint (place/era/family fences on 16GB eGPU)',
		ollamaSensitive: true,
		control: 'text',
	},
	{
		env: 'RESEARCH_CREATE_GATE',
		defaultValue: '1',
		summary: 'Chart Studio two-stage create-gate before minting discovered entities',
		affects: 'autoResearch Stage-5 + mention fanout creates',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_CREATE_GATE_ESCALATE',
		defaultValue: '1',
		summary: 'Escalate NEEDS_REVIEW / low-confidence gate hits to nuance model',
		affects: 'Extra MoE/Qwen/ornith round only when Stage-1 is unsure',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_EMBED_MODEL',
		defaultValue: '(knowledge DEFAULT_EMBED_MODEL)',
		summary: 'Embedding model for RAG',
		affects: 'retrieve() + reindex requirement',
		ollamaSensitive: true,
		control: 'text',
	},
	{
		env: 'RESEARCH_RAG_AUTO',
		defaultValue: '0 (UI can force on)',
		summary: 'Server default auto-retrieve when client omits flag',
		affects: 'Every ask embeds + SQLite search',
		control: 'toggle',
	},
	{
		env: 'RESEARCH_RAG_TOP_K',
		defaultValue: '8',
		summary: 'Chunks retrieved into prompt',
		affects: 'Prompt size / latency',
		control: 'number',
	},
	{
		env: 'RESEARCH_AGENT_MAX_ROUNDS',
		defaultValue: '8',
		summary: 'Max tool-calling rounds per ask (cap 12)',
		affects: 'Worst-case chat duration',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_CHAT_HISTORY_MAX_CHARS',
		defaultValue: '28000',
		summary: 'Session history budget after compact',
		affects: 'Context tokens sent each turn',
		ollamaSensitive: true,
		control: 'number',
	},
	{
		env: 'RESEARCH_CHAT_HISTORY_RECENT_TURNS',
		defaultValue: '10',
		summary: 'Recent turns kept intact in compact',
		affects: 'Follow-up quality vs context size',
		control: 'number',
	},
	{
		env: 'RESEARCH_FACTCHECK',
		defaultValue: '1',
		summary: 'Enable bespoke-minicheck fact-check pass',
		affects: 'Extra Ollama call after some answers',
		ollamaSensitive: true,
		control: 'toggle',
	},
	{
		env: 'RESEARCH_DATA_DIR',
		defaultValue: '.data/knowledge (derived)',
		summary: 'Knowledge / data root override',
		affects: 'SQLite paths and corpora roots',
	},
	{
		env: 'KIWIX_SERVE_ORIGIN',
		defaultValue: 'http://127.0.0.1:8765',
		summary: 'Offline Wikipedia (kiwix-serve)',
		affects: 'search_wikipedia / enrich Wikipedia',
		control: 'text',
	},
	{
		env: 'SEARXNG_ORIGIN',
		defaultValue: 'http://127.0.0.1:8888',
		summary: 'Local SearXNG for web_search',
		affects: 'Live web Q&A path',
		control: 'text',
	},
	{
		env: 'COMFYUI_ORIGIN',
		defaultValue: 'http://127.0.0.1:8188',
		summary: 'Local ComfyUI origin',
		affects: 'make_logo / image workflow probes',
		control: 'text',
	},
	{
		env: 'FINRA_REDIS',
		defaultValue: '1',
		summary: 'Enable local FINRA Redis CRD reads',
		affects: 'search_finra_sidecar / enrich Redis-first path',
		control: 'toggle',
	},
	{
		env: 'FINRA_REDIS_URL',
		defaultValue: 'redis://127.0.0.1:6379',
		summary: 'FINRA Redis URL (falls back to REDIS_URL)',
		affects: 'CRD detail + firm-connections client',
		control: 'text',
	},
	{
		env: 'NEXT_PUBLIC_FINRA_APP_ORIGIN',
		defaultValue: 'FINRA visualizer Vercel URL',
		summary: 'FINRA/SEC dashboard + canvas UI links only',
		affects: 'Human dashboard/canvas links (data path is Redis)',
	},
	{
		env: 'ALLOW_LOCAL_AI',
		defaultValue: '0',
		summary: 'Allow non-localhost hosts',
		affects: 'Security gate for all research routes',
		control: 'toggle',
	},
	{
		env: 'PROFILES_FOCUS_ON_ENRICH_COMPLETE',
		defaultValue: '1',
		summary: 'Focus profile when Hydrate / auto-research finishes',
		affects: 'ProfilesClient jumps to the finished card (even if you navigated away)',
		control: 'toggle',
	},
];

export const SURFACE_LINKS = [
	{ href: '/chat', label: 'AI Chat', note: 'Full chat at /chat; Profiles/Dashboard open /chat?popup=1' },
	{ href: '/profiles', label: 'Profiles', note: 'Entities, enrich, align (also the base-domain landing page)' },
	{ href: '/data', label: 'Data', note: 'API / RSS / Wikipedia / search plumbing and first-run config' },
	{
		href: '/dashboard/redis',
		label: 'Redis (FINRA/SEC CRD)',
		note: 'Local BrokerCheck/AdviserInfo CRD cache browser — finra:* / sec:* / firm-connections:*',
	},
] as const;
