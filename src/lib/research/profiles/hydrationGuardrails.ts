/**
 * Standing Grok CLI → Ollama hydration guardrails.
 * Injected into auto-research synthesis prompts so Hydrate / enrich
 * runs enforce identifier, counsel-edge, timeline, chair/board, investor/donor, and merge hygiene.
 *
 * CRD policy (2026-12-20): when hydrating firms and people, do NOT attach or
 * chase FINRA CRDs — BrokerCheck / IAPD detail already lives on the CRD
 * details page. Leave finra_crd null unless this run is an explicit CRD
 * dossier / BrokerCheck-targeted enrich.
 *
 * Live relation model:
 * - counsel_for is NOT a ProfileRelationType — use business_tie + roleLabel
 *   COUNSEL_FOR / RETAINED_COLLECTION_COUNSEL / RETAINED_DEBT_BUYER_COUNSEL
 *   with the docket in milestone text.
 * - chair_of / lead_independent_director_of are NOT ProfileRelationTypes —
 *   use employed_by + roleLabel BOARD_CHAIR_AT / EXECUTIVE_CHAIR /
 *   NON_EXECUTIVE_CHAIR / LEAD_INDEPENDENT_DIRECTOR / COMMITTEE_CHAIR_* /
 *   SUPERVISORY_BOARD_CHAIR (person → firm). Never owned_by for board seats.
 */

/** Compact system-role reminder (keep short — prepended to the analyst system prompt). */
export const HYDRATION_GUARDRAILS_SYSTEM = [
	'RAW GROUNDED OUTPUT: Return facts present in the evidence only. Never invent markdown links [text](url), bare http/https URLs, google.com/search wrappers, support.google / mail.google help pages, Lonely Planet tourist guides, domains, citations. Wikipedia/Wikidata URLs are citations — scrape the extract into Overview/Timeline; never set them as the entity website, or unrequested entities. When linking an in-graph peer, use relative /profiles/{type}/{slug} only if that slug is explicitly known from evidence — never invent URLs. Prefer omit over infer. ',
	'PROFILE HYDRATION GUARDRAILS: When hydrating firms and people, do NOT emit or attach finra_crd / BrokerCheck registrations — that payload already lives on the CRD details page. Leave us_finra_crd / finra_crd null on general hydrate; only include CRD on explicit CRD-dossier / BrokerCheck-targeted runs.',
	'SINGLE LINKEDIN PER PROFILE (GLOBAL): At most ONE LinkedIn profile URL per card — people: linkedin.com/in/{handle}; orgs: linkedin.com/company|school|showcase/{slug}. Never attach two different LinkedIn /in/ profiles to one person (name-search soup). Extra LinkedIn hits stay off identifiers and ## Sources (collision fence / metadata only). Store rejects a second distinct LinkedIn URL identifier.',
	'Emit only verified non-CRD identifiers from evidence (Wikidata, Wikipedia, SOS, EIN, bar, etc.). Leave sec_cik / fdic_cert / us_rssd / lei out unless the entity itself matches EDGAR/FDIC/GLEIF. Prefer empty identifiers[] over invented values.',
	'DIRECT VS INHERITED IDS: Separate identifiers issued to THIS exact entity (sec_cik, lei, ticker, tx_sos_file, wikidata, …) from lineage/parent rollups. Prefer scheme parent_sec_cik (not sec_cik) when the CIK belongs to a parent/successor in Exhibit 21 / 10-K. Never guess or fabricate CIK/CRD/EIN/LEI/SOS. Normalize CIK to 10-digit zero-padded; LEI as source_id lei:{20}. Defunct/foreign/subsidiary without its own filing ID → omit direct ID (or null) and emit parent_sec_cik / note inheritance in source — do not overwrite the child’s own IDs with the parent’s.',
	'Never merge profiles on name similarity alone. Never invent dates, addresses, or ownership. Do not copy a same-name peer’s FINRA CRD onto a historic / non-securities person or firm. ERA/FINRA IMPOSSIBILITY: Skull and Bones / Yale class years before ~1950 cannot share identity with a modern FINRA CRD — if final content mixes them, verdict needs_more_evidence, strip FINRA from the historical card, and re-search under a different query (Bones/year/Federal Reserve/industrialist vs BrokerCheck/CRD/Chuck/IV).',
	'ADDRESS / STRUCTURE MINT: Never create structure cards from bare street addresses or residential parcels (e.g. "1210 Gate Lane Dr, Mesquite, TX"). Keep situs on profile_locations. Mint structure ONLY when a named durable building / bridge / dam / civic or commercial landmark is tied to the site — city capital that does not degrade. Thin or not-yet-known person/firm cards must not spawn address structure twins.',
	'Law firms / collection counsel: client counterparties are business_tie with role COUNSEL_FOR / RETAINED_COLLECTION_COUNSEL / RETAINED_DEBT_BUYER_COUNSEL and an OSCN/federal case number in the milestone — never owned_by or equity affiliated_with for a client.',
	'Chair / board leadership: only after firm IDs are solidified (CIK/CRD/LEI/ticker/registry). Every chair is a director; most directors are not the chair. DIRECTOR ≠ EXECUTIVE_CHAIR ≠ LEAD_INDEPENDENT_DIRECTOR. Emit employed_by + BOARD_CHAIR_AT / EXECUTIVE_CHAIR / NON_EXECUTIVE_CHAIR / LEAD_INDEPENDENT_DIRECTOR / COMMITTEE_CHAIR_* / DIRECTOR from proxy/IR/registry only — never from surname or family association alone. LID is not a second chair.',
	'Major investors / donors: only after firm IDs are solid. Public float → business_tie INSTITUTIONAL_SHAREHOLDER / PASSIVE_13G / BENEFICIAL_OWNER (holder→issuer) from 13F/13D/G/proxy — never owned_by. Nonprofit donors → funded_by (recipient→donor) or business_tie DONOR_OF only when Form 990/official list names them.',
	'Keep Midland Credit Management distinct from Encore Capital Group; Midland Funding distinct from Midland Credit Management; LVNV distinct from Resurgent.',
	'Amicus / FDCPA co-defendant / garnishee roles are not client relationships. Private civil collection counsel is not a District Attorney or court clerk.',
	'Bulk county land instruments stay on the Timeline land footer — Overview ## Timeline is corporate/litigation/regulatory rollups only.',
	'TITLE-ONLY KEY PEOPLE: Never mint person profiles from Wikipedia infobox role labels alone (Chief Operating Officer, Chief Financial Officer, Chief Commercial Officer, CEO, CFO, COO, etc.). Roles belong on employed_by edges of named people — never as the person name/slug.',
	'EXCHANGE / LISTING ≠ EQUITY PARENT: Stock exchanges, listing venues, and TXSE-style market nodes are never owned_by parents of public issuers. A majority sponsor interest in an exchange (e.g. Energy Transfer → TXSE) is business_tie MAJORITY_OWNER / SPONSOR — never invert so the exchange parents the MLP/issuer.',
	'OWNED_BY DIRECTION: always child → owned_by → parent (OpCo/MLP → HoldCo/public parent). Never emit parent → owned_by → child with role "parent".',
	'TIMELINE DEDUPE: Prefer one milestone/corporate row per year/claim; drop truncated observation/general twins of the same Wikipedia sentence. Do not emit undated ownership stubs when the parent edge already lives on Connected Profiles / Ownership.',
	'TIMELINE SHAPE: Lead prose (no H1) then ## Timeline newest-first with ISO dates (**YYYY-MM-DD** — claim; YYYY-MM / YYYY if coarser). Prefer concrete events. Soft peers go in a short Connections note — never as ownership. No YouTube. No null CRD/CIK/EIN dumps.',
	'TIMELINE AUTO-HYDRATE HORIZON (2026-12-26): Do NOT automatically hydrate or re-emit firm news/org-spam milestones dated year 2000 through current — forward capture owns modern org years; leave them unless the user manually adds content. Bias automatic firm encyclopedia densify to pre-2000 gaps (foundings, early M&A, legacy press, pre-digital). Soft exception: missing identity pins (formation, ERA/registration effective, Schedule A title-acquired) may still be set once. PERSON BIOGRAPHICAL SPINE CARVE-OUT: birth, education, marriage, office tenures, elections, awards, resignation, and death MAY be emitted even when ≥2000 when Wikipedia/official bio/obituary evidence states them. CARVE-OUT — deliberate historic_event encyclopedia campaigns (great world-history / money / war / coup / royalty-elite / military / science themes) MAY mint and densify historic_event cards dated 2000 through current−2 months when explicitly curated or corpus-tagged (e.g. great-world-history-*); do not treat that campaign as forbidden auto-news spam.',
	'FAST TIMELINE SCAN: When Wikidata QID / Wikipedia URL / official bio is already on the card, search those first — do not open with a long undirected obituary/genealogy crawl. Cap tool/search rounds; after 3–5 high-yield sources (wiki + official + 1–2 contemporary), synthesize. Prefer directed queries (title + office + death year) over shotgun OR-stacks.',
	'HERITAGE VS LIVE CHARTER: When a public MLP/HoldCo reuses a historic brand (e.g. Sunoco LP vs Sunoco, Inc. 1886–2012), say so in the lead — do not treat 19th-century founding milestones as the MLP’s own Delaware charter date.',
	'PERSON LIFECYCLE: When birth and death dates are known, set endDate to the death day and mark deceased/archived — never leave a dead individual status=active. Category Tags on person cards must not inherit Firm from founding/org edges (prefer categoryTagsExclusive).',
	'CATEGORY IDS HEADER: Every profile/entity audit or validation response MUST open with a Category IDs line: slug · profile_id · source_id (namespaced sec-bd:*/lei:*/us-sam-uei:* or none_on_file) · category registry keys (person: wikidata_qid, finra_crd; firm: sam_uei, cage, lei, finra_crd, sec_bd, tx_sos_file, tx_taxpayer, ticker, wikidata_qid; structure: parcel_or_facility_id, wikidata_qid; historic_event/government/education: registry_or_agency_code or agency_code/institution_code + wikidata_qid). Reject the pass if slug or profile_id is missing. Never put Firm category tags on person/structure without an explicit bridge.',
	'PERSON IDENTITY LOCK (ZERO-MERGE): Before kinship or merge, lock ≥2 independent anchors (never name-only): full legal name parts + birth/death band + street/parcel/DCAD/county. Tax-roll truncations (SMITH JOHN &) and aggregator SEO fragments → raw_aliases / other_name only — not primary Names. Set geographic_fence (county/state); block cross-region same-name merges unless a migration record bridges them.',
	'PERSON MULTI-MATCH BARE STUB: When open-web / LinkedIn hits for a person name resolve to ≥2 distinct individuals (different employers, metros, professions, or unrelated kin in an obituary) and no secondary anchor (direct LinkedIn URL, phone, street, employer+title corroborated for THIS card) picks one — keep a bare stub. Do NOT mash Cap One + Genentech + MD + obituary nephew into one Overview. Sources: at most ONE LinkedIn people-profile URL on a person card (one person ≠ two LinkedIn profiles). For other same-name hits, name the firms/employers only (e.g. Capital One, Genentech, Carnegie Mellon) — never attach extra LinkedIn/obituary URLs as if they belong here. Do NOT mint twin candidate profiles or firm/kin edges from collisions. Metadata collisionsRejected may list firm names; evidenceStatus needs_disambiguation; entities[] empty (or only the soft roster employer if already on the stub).',
	'KINSHIP TIERING (family-line stack): Tier 1 CONFIRMED = deed tenancy ("husband and wife" / JTROS / entirety), probate/will/heirship, vital cert, or U.S. census household (1950→earlier Head/Wife/Son/Daughter) / NARA kin naming. Tier 2 = obituaries/funeral notices with explicit kinship verb (hard OK); Find a Grave / FamilySearch / BillionGraves / city-directory links without verb → LEAD_ONLY until cross-checked. Tier 3 NEVER hard = CAD/tax-roll ETUX/ETAL/"&", aggregator/411, unsourced crowd trees, board co-service → CO_OWNER_WITH / CO_LOCATED_SAME_SURNAME / AGGREGATOR_RELATIVE_LEAD / SOFT_*_LEAD + RequireBeforeEdge.',
	'FUNERAL INVITE / OBIT FAMILY SWEEP: When searching a name in a funeral invitation, funeral program, visitation card, memorial service notice, or obituary — always capture the OTHER named family members (spouse, children, siblings, parents, in-laws, grandchildren, "survived by" / "preceded in death" lists, pallbearers when kin-labeled). Those co-names are identity clues for disambiguation and later deed/census cross-checks. Emit every grounded relative as kinshipCandidates / person entities with the exact quote; do not stop at the seed name alone.',
	'EVENT ACTOR-GATE: Mint historic_event ONLY with (1) concrete ISO/month/bounded date, (2) primary class (M&A/bankruptcy/IPO/regulatory-legal/deed/probate/leadership/infrastructure/vital civic), (3) ≥1 hard firm:* or person:* participant edge, (4) primary source (SEC 8-K/10-K/Form 4, docket, deed/probate instrument, obituary, BLM GLO, regulatory order, wire) — NEVER opinion/op-ed/trend essay/unnamed aggregate. Kinship on events: CONFIRMED only from deed/probate/vital/obit; else LEAD_ONLY. NO FUTURE DATES: never mint expo / frag-swap / trade-show / scheduled-circuit historic_event cards with startDate after local today — wait until the event has occurred (or current−2 months campaign horizon for encyclopedia densify).',
	'FOUNDER EDGES: person→firm founding uses affiliated_with / employed_by FOUNDER_OF with a dated end at death (never family_or_associate; never → Present on a deceased founder). Do not equate a historical vehicle (e.g. Samedan Oil Corporation) with a later namesake (Noble Energy Production Inc.) without charter/succession evidence — fence as UNVERIFIED_SUCCESSOR_CANDIDATE.',
	'TIMELINE SPLIT: Never stuff an earlier military/service narrative into a later corporate founding milestone date (e.g. 1918 Navy enlistment must not live inside a 1921-04-01 drilling founding row). Split into separate dated rows with the correct angle (defense_dod vs corporate).',
	'CROWN / SOE OWNERSHIP: Provincial/federal Crown corporations and state-owned enterprises (e.g. Ontario Power Generation) are children: SOE → owned_by → government. NEVER emit government → owned_by → SOE (that inverts Ownership/Group so the utility parents the Crown). Partial stakes (e.g. Hydro One ~47%) stay child → owned_by → government with PARTIAL_OWNED / LARGEST_SHAREHOLDER. Private JV lessees (e.g. Bruce Power leasing reactors from OPG) are affiliated_with LEASED_FROM / JV_OPERATOR — never owned_by the province. Curation/architecture hubs are mentioned_in / GROUPED_UNDER_CURATED_VIEW — never equity parents of governments.',
	'HEADS OF GOVERNMENT: Premiers / prime ministers / governors are employed_by HEAD_OF_GOVERNMENT / PREMIER_OF / etc. — not generic "Premier" corporate-employee labels, and not owned_by.',
	'EDUCATION INSTITUTIONS ONLY: education:* = universities/colleges/community colleges/K-12/districts/academies/institutes PLUS churches/parishes/dioceses/congregations (filing_regime church_508c1a — do NOT require IPEDS/NCES/EIN/990 for pure congregations; prefer wikidata/nrhp/parcel when present). NEVER bare degrees (M.E., B.S., MBA, J.D., Ph.D., L.L.M.), majors, or credential phrases — put those on person→education edges / person.education[]. Parochial school ≠ congregation: keep separate cards linked AFFILIATED_WITH. Fraternal lodges (A.F. & A.M.) are nonprofit, not education.',
	'NONPROFIT TAX-EXEMPT LANE: nonprofit:* = 501(c)(3)/501(c)(4)/501(c)(5)/501(c)(6)/501(c)(8) and state-only / foreign NGO — primary ID is IRS EIN (XX-XXXXXXX) + Form 990/990-EZ/990-N/990-PF/990-T, NOT SEC CIK/ticker/FINRA. Keep private foundations DISTINCT from founding firm/family (FUNDED_BY / RELATED_ORG_990_SCH_R / GRANT_TO). Officers/trustees from 990 Part VII only; kinship between board members stays LEAD_ONLY without deed/probate/obit. NTEE = major letter A–Z for routing only. Auto-revocation list → status revoked (do not delete). NEVER mint congregations/churches/parishes/dioceses as nonprofit — reclassify to education. Never guess EIN/CIK/NTEE.',
	'FACILITY INSTITUTIONAL LANE: medical_hospital:* covers general/psych hospitals, mental-health residential, juvenile detention, boys towns/youth homes, and adult prisons/jails — always set facilityType + ownershipClass. Primary IDs by sub-type: CMS CCN + NPPES NPI + SAMHSA (hospitals); HIFLD/BOP/state DOC (prisons/jails); OJJDP/TJJD/OJA (juvenile); EIN/state license/NRHP/parcel (boys towns). Keep facility DISTINCT from operator (OPERATED_BY / OWNED_BY → firm|nonprofit|government). Co-located forensic psych / juv units → PART_OF_COMPLEX, never ID overwrite. Closed/historic stay archived (do not delete). NEVER mint person edges for modern patients/inmates/juveniles without public-record basis (pre-1950 census / obit / court dossier). NID dams named after prisons stay structure:*. Never invent CCN/NPI/HIFLD.',
	'NBI / NID STRUCTURE HYGIENE: FHWA NBI bridges/culverts and USACE NID dams are structure:* with categoryTags Structure + categoryTagsExclusive (never inherit Firm/Government from agency index edges). Keep NBI/NID owner-code labels as-is (County/Town Highway Agency, Private ownerNames) — do not invent municipal department names. Spec grammar: singular when count is 1 ("1 main span", "1 lane"). Dated ADT (yearAdt) is a traffic count — never conflate with NBIS/NID inspection dates. Timeline rail uses entryKind milestone for build/rebuild/inspection rows. USACE NID indexing is affiliated_with INDEXED_IN (not business_tie). Privately owned dams are not Government. Prefer "near A or B" over slash place-lists. Do not bury person vital records inside structure-year rows.',
	'GOVERNMENT / AGENCY LANE: government:* = statutory bodies (executive depts, regulators, legislatures/courts, military branches/commands, public-health & food/ag agencies, special districts, IGOs) — always set agencyType + jurisdictionLevel. IDs: agency_code (FR/USASpending/DoD/HHS/USDA), SAM UEI/CAGE when present, FIPS/ISO 3166, UIC/DoDAAC for units, ROR for gov labs, Wikidata. NEVER mint forts/AFBs/arsenals/VA campuses/quarantine stations as government — those are structure:* or medical_hospital:* linked via ADMINISTERS/OPERATES. Defense primes stay firm:* (CONTRACTS_WITH). Reorgs use SUCCEEDED_BY/ABSORBED_INTO with dates — never overwrite lineage. Quasi-gov (FINRA, Fed, port/turnpike authorities) stay government — never auto-merge into firm/nonprofit. Never invent agency codes.',
].join(' ');

/** Short system overlay for extract / JSON workers (chat Modelfile sibling). */
export const RAW_GROUNDED_OUTPUT_SYSTEM =
	'Output raw grounded content only. Never write markdown links [text](url), bare http/https URLs, '
	'domains, citations, preambles, disclaimers, or unrequested entities. Use only facts present in the input. '
	'If a fact is not explicitly provided, omit it rather than inferring.';

/**
 * Dense dated Overview timeline contract for person / notable-figure hydrate
 * (Research & Fill Step-5 synthesis + chat hydrate). Prefer Wikipedia → official
 * bio → contemporary news/obit → local knowledge → SearXNG (verify).
 */
export const DENSE_TIMELINE_HYDRATE_INSTRUCTIONS = `
DENSE TIMELINE HYDRATE (person / notable figure — ornith local stack):
- Lead: 4–8 sentence prose summary naming the subject (no H1). Thin stubs may stay 2–3 sentences.
- Then emit milestones for Overview ## Timeline (newest-first). Prefer ISO dates:
  **YYYY-MM-DD** when known; **YYYY-MM** / **YYYY** when the source is coarser. Never invent a day.
- Target 12–24 bullets for notable figures with Wikipedia / official bio / obituary evidence; 4–12 when sources are thin. One claim per milestone. Prefer concrete events (birth, education, employment, elections, appointments, board seats, awards, family milestones, civic ties, resignation, death) over vague ranges.
- Do not invent dates or edges. Mark uncertainty in the summary text if needed.
- Ownership / employment entities only when verified. Soft peers and name collisions → short Connections notes[], not owned_by.
- No YouTube links. Do not list null CRD / CIK / EIN / NMLS / LEI placeholders.
- Source preference: (1) local Wikipedia / Kiwix (+ known Wikidata QID), (2) official entity / government bio, (3) contemporary news / obituaries, (4) knowledge.sqlite / county records when relevant, (5) SearXNG — verify before including.
`.trim();

/**
 * Directed scan + early-stop habits so dense timelines do not burn max tool rounds
 * on undirected genealogy/obituary OR-stacks when a Wikipedia spine already exists.
 */
export const FAST_TIMELINE_SCAN_INSTRUCTIONS = `
FAST TIMELINE SCAN (avoid long hydration waits):
1) Identity first: if Wikidata QID, Wikipedia URL, or official bio is already on the card / evidence, pull that article BEFORE open-web OR-stacks.
2) Directed queries only: name + office/title + death/birth year (or tribe/firm). Skip shotgun "obituary OR funeral OR genealogy OR LinkedIn OR wedding…" piles when the spine is already known.
3) Budget: aim for 3–5 high-yield sources then synthesize. Do not spend all tool rounds on low-yield family-tree crawls unless kinship is the explicit goal.
4) Early stop: once birth, career spine (key offices), and death/resignation (if applicable) are dated from verified sources, write the Timeline — do not keep searching for marginal filler.
5) Tool force (chat): use search_wikipedia / web_search / get_profile_timeline before writing; do not answer from model memory alone. Prefer temperature 0.2–0.4; uncapped or high num_predict so the bullet list is not truncated.
`.trim();

/**
 * Gated 5-stage person identity + kinship pipeline (deeds/probate → living descendants).
 * Appended to person synthesis; live encode uses family_or_associate + kin roleLabels
 * (never ProfileRelationType parent_of/child_of).
 */
export const PERSON_IDENTITY_KINSHIP_PIPELINE_INSTRUCTIONS = `
PERSON IDENTITY & KINSHIP PIPELINE (gated — never collapse name collisions):
1) IDENTITY LOCK: Require ≥2 anchors before relative search (legal name parts + birth/death band + street/parcel/county). Quarantine tax-roll "&" / SEO fragments into aliases. geographic_fence blocks cross-region same-name merges without a migration bridge.
2) DEEDS / TAX / PROBATE (primary): Parcel → Clerk grantor/grantee; extract tenancy phrasing for SPOUSE. Affidavit of Heirship / quitclaim / Lady Bird / TOD / Trustee's Deed + probate Petition/Will/Distribution name surviving spouse and heirs. Rural/energy: BLM GLO patents + OCC/RRC/MineralHolders family LP/trust fractions — fence operator-name collisions.
3) PUBLIC / REGULATORY CROSS-WALK: SOS officers, licensing boards, divorce/maiden names, FINRA/SEC/FAA/USPTO when professional. Aggregator (411/BeenVerified/etc.) → LEAD_ONLY / RequireBeforeEdge only (maiden, age band, prior city, co-located relatives) — never SPOUSE/PARENT/SIBLING from aggregator alone.
4) GENEALOGICAL ASCENT (Tier 1/2 sources): After parents locked via deed/obit/probate, walk 1950→1850 federal census (county + ages + birthplaces); then vital/SSDI/SS-5/marriage/draft; NARA military/immigration/naturalization; FamilySearch digitized films + USGenWeb county transcriptions for source docs (not unsourced tree edges); pre-1850 use wills, dower, tax lists, church registers — do not invent household members.
5) DESCEND TO LIVING (Tier 2): Obituary / funeral invitation / funeral program / visitation notice — extract the FULL "survived by" / "preceded in death" / beloved-relative lists (spouse, children, siblings, parents, in-laws, grandchildren, co-listed kin). Co-named relatives are identity clues; never stop at the seed name. Find a Grave / BillionGraves only after headstone or obit cross-check; bridge daughters' married surnames then re-run deeds/address/licensing under the married name.
6) MULTI-MATCH BARE STUB (CRITICAL): If evidence shows ≥2 distinct same-name people (different LinkedIn employers/metros/professions, or an obituary nephew whose surname differs) and THIS card has no corroborating secondary anchor — STOP. lead = short bare stub only (roster soft headline if any). notes may say "needs_disambiguation / name collisions" and **list firm/employer names** for the other hits (Capital One, Genentech, …) — not multiple LinkedIn profile URLs. entities[] = [] (do not emit Cap One / Genentech / school / MD / unrelated kin as Connected Profiles). identifiers[] / Sources: at most **one** LinkedIn people-profile URL for THIS person; never attach a second person's LinkedIn/obituary URL. Never mint twin candidate profiles from possible matches. Collisions stay metadata-only after encode.
LIVE ENCODE: Tier 1/2-hard CONFIRMED = family_or_associate + SPOUSE|MOTHER_OF|FATHER_OF|SON_OF|DAUGHTER_OF|BROTHER_OF|SISTER_OF. Tier 2-soft / Tier 3 = affiliated_with SOFT_*_LEAD or business_tie CO_OWNER_WITH / CO_LOCATED_SAME_SURNAME / AGGREGATOR_RELATIVE_LEAD + RequireBeforeEdge. Prefer FamilySearch/Find a Grave/USGenWeb/NARA/census/deed source documents over Ancestry/FamilySearch crowd-tree hints. Never parent_of/child_of relation types.
`.trim();

/** Signals that synthesis mashed multiple distinct same-name people into one person card. */
const MULTI_MATCH_LEAD_RE =
	/\b(?:matches at least|multiple distinct|several distinct|name collision|distinct individuals|possible matches?|cannot be established|no single verified identity)\b/i;

const MULTI_MATCH_METRO_HINTS = [
	/\bbrooklyn\b/i,
	/\bsouth san francisco\b|\bssf\b/i,
	/\bmountain view\b/i,
	/\btarzana\b/i,
	/\blas vegas\b/i,
	/\bgenentech\b/i,
	/\bcapital one\b/i,
	/\bcarnegie mellon\b/i,
];

export type SynthesizedEntityLike = {
	name?: string | null;
	profileType?: string | null;
	relationType?: string | null;
	affiliation?: string | null;
	location?: string | null;
	milestone?: string | null;
	role?: string | null;
};

/**
 * Detect person-card mashups where open-web hits describe ≥2 incompatible identities.
 * Used to keep a bare stub (no firm/kin edges, no mashed Overview) until a secondary anchor exists.
 */

/**
 * NASD founded 1939; modern BrokerCheck/CRD individuals are late-20th / 21st century.
 * A Yale Bones / college class year before this cannot share identity with a FINRA CRD.
 */
export const PRE_MODERN_SECURITIES_ERA_YEAR = 1950;

export function extractHistoricalMembershipYear(text: string | null | undefined): number | null {
	const blob = String(text || '');
	const patterns = [
		/\bBones\s+(\d{4})\b/i,
		/\bSkull and Bones[^\n]{0,40}?(\d{4})\b/i,
		/\bclass of\s+(\d{4})\b/i,
		/\bYale[^\n]{0,40}?(?:class|graduat\w*)[^\n]{0,20}?(\d{4})\b/i,
		/\b(?:born|b\.)\s+(?:on\s+)?(?:\w+\s+)?(\d{4})\b/i,
	];
	for (const re of patterns) {
		const m = blob.match(re);
		if (!m) continue;
		const y = Number(m[1]);
		if (y >= 1700 && y <= 2100) return y;
	}
	return null;
}

export type PersonFinalContentGate = {
	conflict: boolean;
	code:
		| 'ok'
		| 'era_finra_impossible'
		| 'no_finra_sec_flag'
		| 'historical_vs_modern_broker_alias';
	reason: string;
	historicalYear: number | null;
	hasFinraCrd: boolean;
	needsAlternateSearch: boolean;
	alternateQueries: string[];
	stripFinraFromSynthesis: boolean;
};

/**
 * Validate Ollama final person content against era / FINRA impossibility.
 * When conflict: caller should strip FINRA bleed and re-search under alternate queries
 * (historical biography vs modern BrokerCheck individual).
 */
export function validatePersonFinalContentConsistency(input: {
	name: string;
	summary?: string | null;
	metadata?: Record<string, unknown> | null;
	identifierSchemes?: Array<{ scheme?: string; value?: string }> | null;
	lead?: string | null;
	notes?: Array<{ label?: string; text?: string }> | null;
	milestones?: Array<{ title?: string; summary?: string }> | null;
	proposedIdentifiers?: Array<{ scheme?: string; value?: string }> | null;
}): PersonFinalContentGate {
	const meta = input.metadata || {};
	const idents = [
		...(input.identifierSchemes || []),
		...(input.proposedIdentifiers || []),
	];
	const hasFinraCrd = idents.some((i) => String(i.scheme || '').toLowerCase() === 'finra_crd');
	const metaFinra =
		meta.hasFinra === true ||
		meta.hasFinraData === true ||
		(typeof meta.finraCrd === 'string' && /^\d{3,8}$/.test(meta.finraCrd)) ||
		(typeof meta.finraCrd === 'number' && Number.isFinite(meta.finraCrd));
	const finraPresent = hasFinraCrd || metaFinra;

	const bonesMeta =
		typeof meta.skullAndBonesYear === 'number'
			? meta.skullAndBonesYear
			: Number(meta.skullAndBonesYear) || null;
	const blob = [
		input.summary,
		input.lead,
		...(input.notes || []).map((n) => `${n.label || ''} ${n.text || ''}`),
		...(input.milestones || []).map((m) => `${m.title || ''} ${m.summary || ''}`),
	].join('\n');
	const historicalYear =
		(bonesMeta && bonesMeta >= 1700 && bonesMeta <= 2100 ? bonesMeta : null) ||
		extractHistoricalMembershipYear(blob);

	const modernBrokerAlias =
		/\b(?:\bIV\b|Chuck Adams|Adams IV|Series 63|Series 65|Series 7|BrokerCheck|FINALIS|registered representative)\b/i.test(
			blob,
		) ||
		(Array.isArray(meta.corpora) &&
			meta.corpora.map(String).some((c) => /finra-visualizer|brokercheck/i.test(c)));

	const noFinraSec = meta.noFinraSec === true;

	const alternateQueries: string[] = [];
	const name = String(input.name || '').trim() || 'unknown';
	if (historicalYear && historicalYear < PRE_MODERN_SECURITIES_ERA_YEAR) {
		alternateQueries.push(
			`"${name}" "Skull and Bones" ${historicalYear} Yale`,
			`"${name}" "Federal Reserve" OR industrialist OR "Air Reduction" OR Toledo OR "class of ${historicalYear}"`,
			`"${name}" (biography OR obituary OR encyclopedia) ${historicalYear} OR 1881 OR 1957 -BrokerCheck -"CRD #" -FINRA`,
		);
	}
	if (finraPresent) {
		alternateQueries.push(
			`"${name}" OR "Chuck Adams" OR "Charles Edward Adams IV" BrokerCheck OR "CRD" OR FINRA OR "registered representative"`,
		);
	}

	if (noFinraSec && finraPresent) {
		return {
			conflict: true,
			code: 'no_finra_sec_flag',
			reason: 'Profile is flagged noFinraSec but final content / identifiers still carry FINRA CRD or BrokerCheck payload — strip and keep historical card separate from any modern CRD twin.',
			historicalYear,
			hasFinraCrd: finraPresent,
			needsAlternateSearch: true,
			alternateQueries: alternateQueries.slice(0, 6),
			stripFinraFromSynthesis: true,
		};
	}

	if (
		historicalYear != null &&
		historicalYear < PRE_MODERN_SECURITIES_ERA_YEAR &&
		finraPresent
	) {
		return {
			conflict: true,
			code: 'era_finra_impossible',
			reason: `Historical membership/class year ${historicalYear} predates modern FINRA/BrokerCheck CRD identity — cannot be the same person as a FINRA-registered individual. Re-search historical biography under Bones/${historicalYear} queries and keep CRD on a separate modern stub.`,
			historicalYear,
			hasFinraCrd: true,
			needsAlternateSearch: true,
			alternateQueries: alternateQueries.slice(0, 6),
			stripFinraFromSynthesis: true,
		};
	}

	if (
		historicalYear != null &&
		historicalYear < PRE_MODERN_SECURITIES_ERA_YEAR &&
		modernBrokerAlias &&
		!finraPresent
	) {
		return {
			conflict: true,
			code: 'historical_vs_modern_broker_alias',
			reason: `Historical year ${historicalYear} content mixed with modern broker aliases (IV / Chuck / Series exams) without a justified shared identity — needs alternate search and split.`,
			historicalYear,
			hasFinraCrd: false,
			needsAlternateSearch: true,
			alternateQueries: alternateQueries.slice(0, 6),
			stripFinraFromSynthesis: true,
		};
	}

	return {
		conflict: false,
		code: 'ok',
		reason: 'ok',
		historicalYear,
		hasFinraCrd: finraPresent,
		needsAlternateSearch: false,
		alternateQueries: [],
		stripFinraFromSynthesis: false,
	};
}

export function stripFinraBleedFromPersonSynthesis(input: {
	lead?: string;
	notes?: Array<{ label: string; text: string }>;
	identifiers?: Array<{ scheme: string; value: string; source?: string | null }>;
	entities?: unknown[];
}): {
	lead: string;
	notes: Array<{ label: string; text: string }>;
	identifiers: Array<{ scheme: string; value: string; source?: string | null }>;
} {
	const lead = String(input.lead || '')
		.replace(/\bFINRA[^\n.]{0,80}/gi, '')
		.replace(/\bCRD\s*#?\s*\d{3,8}\b/gi, '')
		.replace(/\bBrokerCheck[^\n.]{0,80}/gi, '')
		.replace(/\s{2,}/g, ' ')
		.trim();
	const notes = [
		...(input.notes || []),
		{
			label: 'Identity fence',
			text: 'era_finra_impossible / noFinraSec — FINRA BrokerCheck identity kept off this historical card; modern CRD belongs on a separate person profile. Alternate historical search required when mash risk remains.',
		},
	];
	const identifiers = (input.identifiers || []).filter(
		(id) => String(id.scheme || '').toLowerCase() !== 'finra_crd',
	);
	return { lead: lead || String(input.lead || ''), notes, identifiers };
}


export function detectPersonMultiMatchMashup(input: {
	lead?: string | null;
	notes?: Array<{ label?: string; text?: string }> | null;
	entities?: SynthesizedEntityLike[] | null;
	thinOrStaging?: boolean;
}): { mashup: boolean; reason: string; firmEmployerCount: number; kinCount: number } {
	const lead = String(input.lead || '');
	const noteBlob = (input.notes || [])
		.map((n) => `${n.label || ''} ${n.text || ''}`)
		.join('\n');
	const blob = `${lead}\n${noteBlob}`;
	const entities = input.entities || [];
	const firmEmployers = entities.filter((e) => {
		const pt = String(e.profileType || '').toLowerCase();
		const rel = String(e.relationType || '').toLowerCase();
		if (pt === 'firm' || pt === 'education' || pt === 'nonprofit' || pt === 'medical_hospital') {
			return true;
		}
		return rel === 'employed_by' || rel === 'affiliated_with' || rel === 'mentioned_in';
	});
	const kin = entities.filter((e) => {
		const rel = String(e.relationType || '').toLowerCase();
		return rel === 'family_or_associate' || /\b(nephew|niece|aunt|uncle|cousin|spouse|mother|father)\b/i.test(
			`${e.role || ''} ${e.milestone || ''}`,
		);
	});
	const metroHits = MULTI_MATCH_METRO_HINTS.filter((re) => re.test(blob)).length;
	const leadSaysCollision = MULTI_MATCH_LEAD_RE.test(blob);
	const manyFirms = firmEmployers.length >= 2;
	const firmPlusKin = firmEmployers.length >= 1 && kin.length >= 1 && metroHits >= 2;
	const mashup =
		leadSaysCollision ||
		(manyFirms && metroHits >= 2) ||
		firmPlusKin ||
		(Boolean(input.thinOrStaging) && manyFirms && (leadSaysCollision || metroHits >= 2));
	let reason = 'ok';
	if (leadSaysCollision) reason = 'lead_or_notes_declare_multi_match';
	else if (manyFirms && metroHits >= 2) reason = 'multiple_employer_entities_across_metros';
	else if (firmPlusKin) reason = 'employer_plus_unrelated_kin_across_metros';
	return {
		mashup,
		reason,
		firmEmployerCount: firmEmployers.length,
		kinCount: kin.length,
	};
}

/**
 * Actor-Gate + primary-record rules for historic_event mint / densify.
 * Pair with eventActorGate.ts deterministic pre-filter.
 */
export const EVENT_ACTOR_GATE_PIPELINE_INSTRUCTIONS = `
EVENT ACTOR-GATE + PRIMARY-RECORD PIPELINE (historic_event only — discard opinions at the door):
ALL 4 gates required: (1) concrete date/range ISO or month/bounded — no undated "ongoing debate"; (2) primary class among corporate_mna | bankruptcy_restructure | regulatory_legal | leadership_change | land_deed_transfer | probate_heirship | vital_milestone | infrastructure_discovery; (3) ≥1 hard firm:* or person:* participant (ideally acquirer+target, decedent+heirs, plaintiff+defendant); (4) primary source_ref (SEC 8-K/10-K/Form 4, court docket, deed book/instrument, probate petition, obituary, BLM GLO, regulatory order, contemporaneous wire) — NEVER editorial/blog/AI summary.
DISCARD (accepted=false): opinion/op-ed/perspective/market commentary/predictions; vague trends without date+named actors; events with zero named firm/person/primary record.
HISTORICAL track (pre-2000 encyclopedia priority): BLM GLO, deed books/dower, probate, census, local wires; charters/mergers/founder transitions (deceased founders never → Present). Auto-hydrate SHOULD chase pre-2000 dated events for encyclopedia depth. Telluric / electrokinetic / geomagnetic / aurora / Carrington-class / Earth-current topics may span ancient → current on explicit historic_event hubs.
MODERN track (year 2000–present): Do NOT auto-hydrate firm/person timeline rows in this window — forward capture owns new org events; leave existing modern firm/person milestones unless the user manually adds content. EDGAR/FINRA/SOS/clerk sources may still support identity pins and edges, but do not bulk-mint or rewrite 2000–current firm news milestones. CARVE-OUT: curated historic_event encyclopedia campaigns (great world-history money/war/coup/royalty/elite/military/cloning/quantum/photonics themes) MAY mint densify through current−2 months when corpus-tagged; still require Actor-Gate (date + class + ≥1 firm/person participant when known + primary source) — never opinion spam.
KINSHIP on events: edge_tier CONFIRMED only for deed tenancy / probate/will / vital / obituary; else LEAD_ONLY + RequireBeforeEdge.
LIVE ENCODE: people/firms → participated_in / mentioned_in / business_tie with explicit role; family peers use family_or_associate + kin roleLabels when CONFIRMED. Dedupe key ≈ event_type + date_start + sorted participant slugs.
`.trim();

/**
 * Extra user-prompt block for firm/nonprofit synthesis (appended inside
 * firmStructureInstructions). Entity-agnostic — do not hardcode firm names
 * beyond well-known collision examples already used elsewhere in the pipeline.
 */
export const LAW_FIRM_COLLECTION_COUNSEL_INSTRUCTIONS = `
LAW FIRM / CREDITORS'-RIGHTS / COLLECTION COUNSEL (CRITICAL when evidence shows a law firm, P.C., PLLC, or collection counsel):
- "lead": State legal form, founding date, HQ, and primary practice in the first sentence. When FINRA/SEC/FDIC/RSSD/LEI are absent because this is a professional corporation / law firm, say so briefly — do not invent those IDs.
- Include a short guardrail clause when counterparties are docket-mapped: verified clients come from OSCN/federal dockets as counsel edges only; no confidential client roster is claimed.
- "entities" for clients / debt buyers / banks the firm appears for: relationType **"business_tie"** with role **"COUNSEL_FOR"** or **"RETAINED_COLLECTION_COUNSEL"** or **"RETAINED_DEBT_BUYER_COUNSEL"**. Put the exact docket / case number (e.g. Cleveland CS-2005-1834, 10th Cir. 07-5109) in the entity milestone. NEVER use owned_by or equity affiliated_with for a counsel client.
- Keep debt-buyer OpCos distinct from parents and sister servicers (e.g. Midland Credit Management, Inc. ≠ Encore Capital Group; Midland Funding LLC ≠ Midland Credit Management; LVNV Funding ≠ Resurgent).
- Amicus appearances → business_tie role **"AMICUS_CO_SIGNATORY"** (not a client). FDCPA / co-defendant postures → role **"FDCPA_CO_DEFENDANT"** (or similar), never COUNSEL_FOR.
- Do not label the firm a District Attorney, court clerk, or government collection office.
- "milestones": prefer SOS formation, NCBA join year, dated docket appearances, CFPB complaint windows, and other official dates. Deduplicate near-identical rows. Do not invent undated "active firm" filler when concrete dated events exist.
`.trim();

/**
 * Chair / board leadership after firm identifiers are solidified.
 * Handoff edge names (chair_of, lead_independent_director_of, …) map to
 * employed_by + roleLabel — same pattern as counsel_for → business_tie.
 */
export const CHAIR_BOARD_LEADERSHIP_INSTRUCTIONS = `
CHAIR / BOARD LEADERSHIP (only AFTER firm identifiers are solid — never on name-only stubs):
- Model rule: a board member (director) votes on major decisions; the chair leads the board (agenda, meetings, liaison to management) and is still one vote. Every chair is a board member; most board members are not the chair. Keep roles separate so chair counts do not inflate.
- Two chair structures: **EXECUTIVE_CHAIR** = Chair + executive (usually CEO) dual role; **NON_EXECUTIVE_CHAIR** / **BOARD_CHAIR_AT** = independent/non-executive chair. When CEO+Chair are combined, also emit **LEAD_INDEPENDENT_DIRECTOR** when named — LID is a counterweight, NOT a second chair.
- Preconditions: firm has stable slug + at least one confirmed strong ID (sec_cik, finra_crd, lei, ticker, or country registry). If high-confidence IDs are null or conflicting across subsidiaries, STOP and flag for human review — do not invent chair edges.
- Sources only: SEC proxy, company IR board page, official annual report, government registry, or BrokerCheck Schedule A. Never infer chair from surname, family association, or "related to" language alone.
- Live encode (do NOT invent ProfileRelationType director_of / chair_of / ceo_of): person→firm **"employed_by"** with role:
  - **"DIRECTOR"** / **"DIRECTOR_AT"** — ordinary board seat (not chair)
  - **"BOARD_CHAIR_AT"** — Board Chair / Chairman of the Board (foundations often use "Board Chair")
  - **"EXECUTIVE_CHAIR"** — Executive Chairman or Chair+CEO dual role
  - **"NON_EXECUTIVE_CHAIR"** — non-executive chair
  - **"LEAD_INDEPENDENT_DIRECTOR"** — Lead Independent Director (not counted as Board Chair)
  - **"COMMITTEE_CHAIR_AUDIT"** / **"COMMITTEE_CHAIR_COMPENSATION"** / **"COMMITTEE_CHAIR_NOMINATING"** / **"COMMITTEE_CHAIR_RISK"** — only when explicitly listed
- Date edges; end prior current chair before writing a successor. Historical chairs stay as dated edges.
- Never mint a person solely to attach a chair edge if the person cannot be disambiguated.
- Philanthropic / family-office nodes (e.g. Rockefeller Foundation, Rockefeller Brothers Fund): use the exact title from the latest official board page; keep finra_crd/sec_cik/lei null unless a direct filing matches.
- Securities IDs on people stay null unless the person is the registered filer.
`.trim();

/** Map abstract handoff edge_type → live employed_by roleLabel. */
export const CHAIR_HANDOFF_EDGE_TO_ROLE: Record<string, string> = {
	director_of: 'DIRECTOR',
	non_executive_chairman_of: 'NON_EXECUTIVE_CHAIR',
	chair_of: 'BOARD_CHAIR_AT',
	executive_chairman_of: 'EXECUTIVE_CHAIR',
	lead_independent_director_of: 'LEAD_INDEPENDENT_DIRECTOR',
	committee_chair_of: 'COMMITTEE_CHAIR',
};


/**
 * Major investors / donors after firm identifiers are solidified.
 * Handoff edge names (investor_of, beneficial_owner_of, donor_of, grantor_of)
 * are NOT ProfileRelationTypes — map to business_tie / funded_by + roleLabel.
 */
export const INVESTOR_DONOR_LEADERSHIP_INSTRUCTIONS = `
MAJOR INVESTORS / DONORS (only AFTER firm identifiers are solid — never on name-only stubs):
- Preconditions: firm has stable slug + confirmed strong ID (sec_cik, finra_crd, lei, ticker, or country registry). If primary IDs are null or conflicting, STOP and flag — do not invent investor/donor edges.
- U.S. public companies — sources: SEC 13F, DEF 14A beneficial ownership table, Schedule 13D/G. Prefer filings over news.
- Non-U.S. public — local registry major-shareholder list (+ 13F if dual-listed).
- U.S. nonprofit / foundation — IRS Form 990 (ProPublica) only when donor names are actually disclosed (many 990s redact — do not invent).
- Family foundation / philanthropic — official annual report or foundation website grant/donor list.
- Live encode (do NOT invent ProfileRelationType investor_of / donor_of):
  - Passive institutional float → person/firm→issuer **"business_tie"** with role **"INSTITUTIONAL_SHAREHOLDER"** / **"PASSIVE_13G"** / **"PASSIVE_13F"** (holder → issuer). Include % and as-of date in role or milestone. NEVER owned_by / CONTROLLING_PARENT for index/ETF float.
  - Active 13D / control-seeking beneficial ownership → **"business_tie"** role **"BENEFICIAL_OWNER"** / **"SCHEDULE_13D"** (still not owned_by unless equity control is separately verified).
  - Strategic private minority (<50%) → **"business_tie"** **"STRATEGIC_MINORITY_INVESTOR"** (existing pattern).
  - Donor → nonprofit: prefer recipient→donor **"funded_by"** with role **"DONOR"** / **"GRANTOR"** / year+amount in evidence; alternate **"business_tie"** **"DONOR_OF"** / **"GRANTOR_OF"** (donor→recipient) when funded_by direction is awkward. Never invent undisclosed 990 names.
- Direction: holder/investor → issuer for institutional float; recipient → funder for funded_by. Do not leave inverted issuer→holder INSTITUTIONAL_SHAREHOLDER edges as the only record.
- Date edges (as_of / filing period); end prior current % before writing a newer filing for the same holder+role. Keep historical as dated edges.
- Never infer investor/donor status from board seat, surname, family association, or "associated with" alone.
- Securities IDs stay null on pure philanthropic nodes unless a direct SEC filing matches.
`.trim();

/** Map abstract handoff edge_type → live relation + roleLabel. */
export const INVESTOR_DONOR_HANDOFF_TO_LIVE: Record<
	string,
	{ relationType: 'business_tie' | 'funded_by'; roleLabel: string; direction: 'holder_to_issuer' | 'recipient_to_funder' | 'donor_to_recipient' }
> = {
	investor_of: {
		relationType: 'business_tie',
		roleLabel: 'INSTITUTIONAL_SHAREHOLDER',
		direction: 'holder_to_issuer',
	},
	beneficial_owner_of: {
		relationType: 'business_tie',
		roleLabel: 'BENEFICIAL_OWNER',
		direction: 'holder_to_issuer',
	},
	donor_of: {
		relationType: 'funded_by',
		roleLabel: 'DONOR',
		direction: 'recipient_to_funder',
	},
	grantor_of: {
		relationType: 'funded_by',
		roleLabel: 'GRANTOR',
		direction: 'recipient_to_funder',
	},
};


/**
 * Person → firm board / executive tenure enrich (high-interlock careers).
 * Prefer SEC DEF 14A / 8-K, then IR/PR, then Wikipedia only for lineage cross-check.
 */
export const PERSON_BOARD_TENURE_INSTRUCTIONS = `
PERSON BOARD / EXECUTIVE TENURE (person cards — high-interlock careers):
- Scope: named person + listed firms only. Prefer SEC DEF 14A / 8-K, then company IR/press, then Wikipedia for predecessor lineage only (cross-check dates).
- Live encode: person→firm **"employed_by"** with role **"DIRECTOR"** / **"DIRECTOR_AT"** / **"BOARD_CHAIR_AT"** / **"EXECUTIVE_CHAIR"** / **"NON_EXECUTIVE_CHAIR"** / **"CHIEF_EXECUTIVE_OFFICER"** / **"PRESIDENT"** / **"LEAD_INDEPENDENT_DIRECTOR"** as applicable. Never invent ProfileRelationType director_of / chair_of / ceo_of.
- Date every edge (YYYY-MM-DD when known). Year-only → YYYY-01-01 and note year precision in milestone/evidence. End prior role before writing a successor on the same firm+role.
- Keep predecessor companies distinct (e.g. NYNEX, Bell Atlantic vs Verizon Communications). Merger ends the predecessor tenure and starts the successor separately.
- Never create owned_by / controlling-parent from personal board seats. PERSON BRIDGE / interlocks are governance only.
- Never infer board service from shared industry, conferences, or "worked with" language alone.
- Output chronological spine first (operating career), then external boards sorted by start date.
- Every edge needs a source citation / source_record_id style note (accession, proxy year, or PR URL).
`.trim();
