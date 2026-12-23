/**
 * Grok CLI → Ollama / alignment-board Auto-Heal rules.
 * Shared by Gemini triage prompts and scripts/resolve-alignments-auto-heal.mjs.
 *
 * Goal: auto-resolve high-confidence shared-identifier merges and obvious noise
 * so humans only review true conflicts / thin evidence. Also auto-dismiss the
 * typical 28–48% name-only county / wiki collisions.
 */

/** Compact standing instructions for triage prompts (Gemini / Ollama). */
export const ALIGNMENT_AUTO_HEAL_RULES = `
## Auto-Heal / Alignment Cure (apply in order)

1. **Exact shared strong identifier → Merge or Alias** (1:1 registrant keys only)
   - Exact shared \`lei\`, \`finra_crd\` (same kind), \`orcid\`, \`nmls\`, \`tx_sos_file\`, or an uncontaminated singleton \`sec_cik\` / \`irs_ein\` for **one** registrant → same entity.
   - **Never** treat \`url\` / Wikipedia articles, geo \`wikidata\` (states/countries), \`parent_sec_cik\`, or platform CIKs as MERGE keys.
   - Survivor = richer timeline + more verified edges + cleaner identifiers.
   - Examples that SHOULD auto-resolve: CBRE ↔ CBRE Group (ticker+registrant IDs); Friends of United Hatzalah ↔ United Hatzalah (EIN); same LEI twins.
   - Examples that must **NOT** merge: BlackRock, Inc. ↔ BlackRock Fund Advisors / Aladdin (shared parent CIK/EIN) → \`LINK_PARENT_CHILD\`; Choctaw Oktoberfest ↔ Oklahoma (wiki Q1649) → \`LINK_LOCATED_IN\` / dismiss.

2. **Hard type mismatch → Dismiss / typed edge (never MERGE)**
   - Block \`firm\`↔\`government\`, \`historic_event\`↔\`firm|government\`, \`region\`↔\`government|firm\`, \`person\`↔\`firm|government\`.
   - Similar name but different types or conflicting strong IDs → keep separate.
   - Examples: Oklahoma firm ↔ Oklahoma government; Croatia region ↔ Croatian firm; Magyar Nemzeti Bank government ↔ Hungarian National Bank firm; Cherokee Nation firm/geo ↔ government; Wikipedia/Wikidata that clearly names a different entity (e.g. grasshopper genus *Oxya*).

3. **Event / milestone stubs sharing a parent firm’s Wikipedia → Do Not Merge into the firm**
   - Names like “Devon Energy founded”, “Devon Energy Center completed…”, “Devon Energy CEO” that only share the parent firm’s Wikipedia/Wikidata must NOT merge into the firm.
   - Prefer: convert to a timeline row on the real firm and delete/dismiss the stub. Do not mint a new firm.

4. **Broken or noisy edges** (when curing profiles, not just alignment rows)
   - Delete \`NO_PUBLIC_LINK\` edges, \`MENTIONED_IN_SUMMARY\` with no source, and repeated identical edges.
   - Strip Wikipedia/Wikidata that resolve to the wrong entity.
   - County deed matches stay on Timeline \`land_records\` only — never promote to ownership/affiliation unless the instrument proves title/equity.

5. **Identifier-only or thin stubs**
   - Stub exists only because an ID was extracted (NMLS stub, TX SOS filing window as life span) and a real firm already owns that ID → merge useful fields into the real firm and delete the stub.
   - No verified ID + name collision only → delete/dismiss.

6. **Government / tribal / geo**
   - Shared geo source_ids (BIA tracts, OTSA, EPA tribal layers) do NOT equate firm ↔ government. Keep separate unless an official roster or SOS filing equates them.

## Low-Confidence Auto-Dismiss (28–48% name-only — clear without review)

7. **Bare county name collision on a person**
   - Name-only hit in Bryan / Cherokee / Adair / etc. with no matching address, firm, CRD, DOB, or middle-name + role → **Dismiss**. No timeline rows. No edges.
   - Examples: David O. Beal vs William/Amy Beal filings; William Lowell Nixon Jr vs “WILLIAM L NIXON – ATTORNEY” on old judgments (AOR ≠ ownership); Alvah Curtis Roebuck vs modern Roebuck grantees; Scott Pruitt vs Tom/Janis Pruitt; Leibel Berger vs unrelated Berger filings.

8. **Generic legal-form names**
   - Profiles named only “Limited Liability Company”, “Corporation”, “Inc.”, etc. matching deeds that contain those words → **Dismiss**; flag stub for deletion if it has no other identifiers.

9. **Historical / famous-name collisions**
   - Alvah Curtis Roebuck, Pope Benedict XIV, or any well-known historical figure matching a modern county party on surname-only overlap → **Dismiss**.

10. **Firm name-only county hits with no corroborating identifier**
    - Daimler-Benz / DaimlerChrysler / Mercedes-Benz AG matching Bryan County judgments that mention “DAIMLERCHRYSLER SVCS” as plaintiff/grantee → **Dismiss** (collection/judgment ≠ ownership/HQ) unless the instrument names the exact legal entity **and** an address already on the firm profile.

11. **Wikipedia name-only when the profile already has a different strong ID**
    - Lauren Brown (FINRA CRD) vs Australian rugby Wikipedia; EFG CORPORATION (CRD) vs EFG International Wikipedia with no shared CIK/ticker/EIN → **Dismiss**. Keep separate.

### Conditional keep (rare) for county filings
Promote a county filing to Timeline (or observed edge) only when **at least one** holds:
- Exact middle name + role match **and** firm known address/phone on the instrument; or
- Shared strong ID already on the profile (EIN, CRD, SOS, NMLS); or
- Instrument address matches a confirmed HQ/branch on the profile.
Even then: \`status=observed\`, Timeline / land_records only — never ownership or family.

### Auto-Heal without asking
- Merge on exact strong ID + no conflicting dates/types.
- Delete duplicate NO_PUBLIC_LINK / summary-only edges.
- Strip wrong Wikipedia/Wikidata.
- Convert pure event stubs into parent-firm timeline rows and remove the stub.
- Collapse near-identical same-date timeline rows.
- Mark weak directory/summary edges \`status=observed\` with a one-line guardrail.
- Auto-dismiss 28–48% pure name-only person/county/wiki collisions and generic legal-form stubs.

### Still require caution
- Merges across different legal forms (firm vs government vs nonprofit) even with a shared Wikipedia URL.
- Ownership or counsel edges lacking docket / SOS / FINRA Schedule A.
- Name + county deed only (default dismiss; conditional keep above).

### Cure-pass note shape
For each resolved item prefer:
{"action":"merge"|"delete_stub"|"strip_edge"|"convert_to_timeline"|"dismiss","survivor":"firm:…","removed":["firm:…"],"reason":"…","guardrail":"…","profile":"person:…","instrument":"JUDG …"}
`.trim();

/** Milestone / event stub names that should not merge into a parent firm. */
export function looksLikeEventMilestoneStub(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return false;
	if (
		/\b(founded|founding|incorporation|incorporated|ipo|spun\s*off|spin[- ]?off|acquired|acquisition|merger|merged|ceo|cfo|coo|chairman|opened|opening|completed|completion|announced|announcement|groundbreaking|topping\s*out|relocated|relocation|bankruptcy|dissolved|dissolution)\b/i.test(
			n,
		)
	) {
		// Prefer phrases that look like "<Firm> <event>" rather than a normal legal name ending in Inc.
		if (/\b(inc|llc|corp|ltd|plc|l\.p\.|n\.a\.)\s*$/i.test(n) && !/\b(founded|ceo|completed|opened)\b/i.test(n)) {
			return false;
		}
		return true;
	}
	return /^.+\s+(founded|ceo|center completed|campus completed|headquarters (opened|completed))\b/i.test(n);
}

/** Heuristic: Wikipedia/Wikidata evidence that points at a non-org entity (biology, genus, etc.). */
export function evidenceLooksLikeWrongEntityWiki(blob: string): boolean {
	const b = String(blob || '').toLowerCase();
	if (!b) return false;
	return (
		/\b(genus|species|taxonomy|orthoptera|grasshopper|insect|plant|asteroid|constellation|disambiguation)\b/.test(b) ||
		/\bwikipedia\.org\/wiki\/oxya\b/.test(b) ||
		/\bq3359068\b/.test(b)
	);
}

/** Profile name is only a generic legal-form phrase (junk stub). */
export function looksLikeGenericLegalFormName(name: string): boolean {
	const n = String(name || '')
		.trim()
		.toLowerCase()
		.replace(/[.,]/g, ' ')
		.replace(/\s+/g, ' ');
	if (!n) return false;
	return /^(limited liability company|limited liability|l\.?l\.?c\.?|corporation|incorporated|inc|company|co|ltd|limited|partnership|lp|llp|plc|n\.?a\.?|national association)$/i.test(
		n,
	);
}

/**
 * Low-confidence band (~28–48%) name-only / weak county hit.
 * Scores in DB are typically 0–1; UI pct is score*100.
 */
export function isLowConfidenceNameOnlyScore(score: number | null | undefined): boolean {
	const s = Number(score);
	if (!Number.isFinite(s)) return false;
	return s > 0 && s < 0.49;
}

/** Evidence text looks like a bare county name-only hit (no address/ID corroboration). */
export function evidenceLooksLikeBareCountyNameHit(blob: string): boolean {
	const b = String(blob || '').toLowerCase();
	if (!b) return false;
	const county =
		/\b(bryan|cherokee|adair|sequoyah|oklahoma|tulsa|cleveland|canadian|comanche|payne|garfield)\s+county\b/.test(
			b,
		) || /\bname-only hit in local records\b/.test(b);
	if (!county) return false;
	const strong =
		/\b(finra_crd|sec_cik|irs_ein|nmls|tx_sos|orcid|lei|dob|date of birth|middle name|known address|hq address|registered agent)\b/.test(
			b,
		) || /\baddress (match|matches|on (the )?(instrument|filing|profile))\b/.test(b);
	return !strong;
}

/** Famous / historical person name that should not absorb modern county grantees. */
export function looksLikeHistoricalFamousPersonName(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return false;
	if (/^pope\b/i.test(n)) return true;
	if (/^alvah\s+curtis\s+roebuck\b/i.test(n)) return true;
	if (/\b(sears co-?founder|founding father|holy roman|pharaoh|emperor)\b/i.test(n)) return true;
	return false;
}

/** Firm names that often appear as judgment/collection plaintiffs without being local ownership. */
export function looksLikeNationalJudgmentPlaintiffFirm(name: string): boolean {
	const n = String(name || '').trim();
	if (!n) return false;
	return /\b(daimler|daimlerchrysler|mercedes[- ]?benz|chrysler financial|ally financial|capital one|portfolio recovery|midland funding|lvnv|absolute resolutions)\b/i.test(
		n,
	);
}

/** Strong identity schemes safe for auto-merge when exact-shared (not geo/wiki/parent tags). */
export const AUTO_HEAL_STRONG_ID_SCHEMES = [
	'irs_ein',
	'sec_cik',
	'finra_crd',
	'tx_sos_file',
	'nmls',
	'lei',
	'orcid',
	// wikidata intentionally omitted — often a geo/article scope tag (see alignmentMergeGates)
] as const;
