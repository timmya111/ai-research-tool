/**
 * Standing Grok CLI → Ollama hydration guardrails.
 * Injected into auto-research synthesis prompts so Research & Fill / enrich
 * runs enforce identifier, counsel-edge, timeline, chair/board, and merge hygiene.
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
	'PROFILE HYDRATION GUARDRAILS: Emit only verified identifiers from evidence; leave securities/banking IDs (finra_crd, sec_cik, fdic_cert, us_rssd, lei) out unless the entity itself matches BrokerCheck/EDGAR/FDIC/GLEIF.',
	'Prefer empty identifiers[] over invented values. Never merge profiles on name similarity alone. Never invent dates, addresses, or ownership.',
	'Law firms / collection counsel: client counterparties are business_tie with role COUNSEL_FOR / RETAINED_COLLECTION_COUNSEL / RETAINED_DEBT_BUYER_COUNSEL and an OSCN/federal case number in the milestone — never owned_by or equity affiliated_with for a client.',
	'Chair / board leadership: only after firm IDs are solidified (CIK/CRD/LEI/ticker/registry). Emit employed_by + BOARD_CHAIR_AT / EXECUTIVE_CHAIR / LEAD_INDEPENDENT_DIRECTOR / COMMITTEE_CHAIR_* from proxy/IR/registry only — never from surname or family association alone.',
	'Keep Midland Credit Management distinct from Encore Capital Group; Midland Funding distinct from Midland Credit Management; LVNV distinct from Resurgent.',
	'Amicus / FDCPA co-defendant / garnishee roles are not client relationships. Private civil collection counsel is not a District Attorney or court clerk.',
	'Bulk county land instruments stay on the Timeline land footer — Overview ## Timeline is corporate/litigation/regulatory rollups only.',
].join(' ');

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
- Preconditions: firm has stable slug + at least one confirmed strong ID (sec_cik, finra_crd, lei, ticker, or country registry). If high-confidence IDs are null or conflicting across subsidiaries, STOP and flag for human review — do not invent chair edges.
- Sources only: SEC proxy, company IR board page, official annual report, government registry, or BrokerCheck Schedule A. Never infer chair from surname, family association, or "related to" language alone.
- Live encode (do NOT invent ProfileRelationType chair_of): person→firm **"employed_by"** with role:
  - **"BOARD_CHAIR_AT"** — Board Chair / Chairman of the Board / Board Chair (foundations often use "Board Chair")
  - **"EXECUTIVE_CHAIR"** — Executive Chairman or Chair+CEO dual role
  - **"NON_EXECUTIVE_CHAIR"** — non-executive chair
  - **"LEAD_INDEPENDENT_DIRECTOR"** — Lead Independent Director
  - **"COMMITTEE_CHAIR_AUDIT"** / **"COMMITTEE_CHAIR_COMPENSATION"** / **"COMMITTEE_CHAIR_NOMINATING"** / **"COMMITTEE_CHAIR_RISK"** — only when explicitly listed
  - Ordinary board seats stay **"DIRECTOR"** / **"DIRECTOR_AT"** — not chair roles
- Date edges; end prior current chair before writing a successor. Historical chairs stay as dated edges.
- Never mint a person solely to attach a chair edge if the person cannot be disambiguated.
- Philanthropic / family-office nodes (e.g. Rockefeller Foundation, Rockefeller Brothers Fund): use the exact title from the latest official board page; keep finra_crd/sec_cik/lei null unless a direct filing matches.
- Securities IDs on people stay null unless the person is the registered filer.
`.trim();

/** Map abstract handoff edge_type → live employed_by roleLabel. */
export const CHAIR_HANDOFF_EDGE_TO_ROLE: Record<string, string> = {
	chair_of: 'BOARD_CHAIR_AT',
	executive_chairman_of: 'EXECUTIVE_CHAIR',
	lead_independent_director_of: 'LEAD_INDEPENDENT_DIRECTOR',
	committee_chair_of: 'COMMITTEE_CHAIR',
};
