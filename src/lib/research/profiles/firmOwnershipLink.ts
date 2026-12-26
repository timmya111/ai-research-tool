/**
 * Per-firm Ownership / Group linker.
 *
 * Writes `owned_by` (subsidiary → parent) using the same heuristics as
 * `scripts/link-firm-ownership-trees.mjs`, scoped to one firm so new creates
 * get an Ownership / Group tree immediately.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { normalizeText, sha256Key } from '@/lib/research/profiles/normalize';

const CORPUS = 'firm-ownership-trees';

const LEGAL_SUFFIX_RE =
	/^(?:inc|incorporated|llc|l l c|lp|l p|llp|corp|corporation|co|company|ltd|limited|plc|ag|sa|nv|bv|gmbh|kk|pty|plc|ab|oy|as|spa|srl|na|n\.?a\.?)$/i;

/** Charter / legal-form remainders that are former names, not live OpCo units. */
const CHARTER_FORM_REMAINDER_RE =
	/^(?:national association|n\.?\s*a\.?|federal savings(?: bank)?|f\.?\s*s\.?\s*b\.?|state bank|savings bank|trust company)$/i;

/**
 * Generic banking / charter prefixes that are never corporate parents.
 * "National Bank of Middlebury" must not nest under a synthetic "National Bank"
 * (or OKCR invert "NATIONAL, BANK") shared with unrelated geographic banks.
 */
const GENERIC_BANK_CHARTER_PREFIX_RE =
	/^(?:(?:the\s+)?(?:first\s+)?(?:national|state|citizens|farmers|commercial|community|peoples|people'?s|security|central|union|industrial|federal|merchants)\s+bank(?:\s+of)?|bank\s+of)$/i;

const PLATFORM_RE =
	/\b(?:ventures|venture|credit|private equity|public equity|real estate|life sciences?|tech opportunities|double impact|capital markets|securities|asset management|investment management|advisors?|advisory|partners|holdings|bank|bancorp|asia|china|europe|japan|india|americas|international|global|group|north|south|east|west|pacific|emea|latam|uk|canada|australia|hong kong|singapore|korea|taiwan|brazil|mexico|middle east)\b/i;

const WEAK_OWNER_RE =
	/\b(?:limited partner|investor|class [a-z0-9]+|non[- ]?managing|non[- ]?voting|trust(?:ee)?)\b/i;

export type FirmOwnershipLinkStats = {
	finraInserted: number;
	cikInserted: number;
	prefixInserted: number;
	prefixAsParentInserted: number;
};

function isStrongOwnershipRole(role: string | null | undefined): boolean {
	const r = String(role || '')
		.trim()
		.toLowerCase();
	if (!r) return false;
	if (WEAK_OWNER_RE.test(r)) return false;
	if (
		/\b(?:parent(?:\s+compan(?:y|ies)|\s+corporation|\s+co\.?)?|holding compan(?:y|ies)|holding co\.?|direct parent|wholly owned)\b/.test(
			r,
		)
	) {
		return true;
	}
	if (/\b(?:100%\s*(?:owner|shareholder|member)|sole\s+(?:owner|shareholder|member))\b/.test(r)) {
		return true;
	}
	if (
		/^(?:owner|direct owner|sole member|sole shareholder|managing member|member\/owner|owner\/member)$/.test(
			r,
		)
	) {
		return true;
	}
	return false;
}

function roleLabelForOwnedBy(role: string | null | undefined): string {
	const r = String(role || '').trim();
	if (/\b100%\b/i.test(r) || /\bwholly\b/i.test(r) || /\bsole\b/i.test(r)) {
		return 'Wholly owned subsidiary';
	}
	if (/\bholding\s+compan(?:y|ies)\s+of\s+membership\b/i.test(r)) {
		return 'Holding company of membership interests (FINRA Form BD Schedule A)';
	}
	if (/\bparent\b/i.test(r) || /\bholding\b/i.test(r)) {
		return 'Subsidiary of parent company';
	}
	return 'Subsidiary (ownership reported in FINRA filing)';
}

function stripTrailingLegal(tokens: string[]): string[] {
	const out = [...tokens];
	while (out.length > 1 && LEGAL_SUFFIX_RE.test(out[out.length - 1]!)) out.pop();
	return out;
}

/** True when a candidate parent name is a generic bank/charter designation, not a HoldCo. */
export function isGenericBankCharterPrefix(norm: string): boolean {
	const n = String(norm || '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, ' ');
	if (!n) return true;
	if (GENERIC_BANK_CHARTER_PREFIX_RE.test(n)) return true;
	// Comma-inverted deed stubs ("national, bank") normalize to the same tokens.
	if (/^(?:national|state|citizens|farmers|commercial|community|federal|industrial)\s*,\s*bank$/i.test(n)) {
		return true;
	}
	return false;
}

function isJunkParentName(norm: string): boolean {
	if (!norm || norm.length < 10) return true;
	if (isGenericBankCharterPrefix(norm)) return true;
	const parts = norm.split(/\s+/).filter(Boolean);
	if (parts.length < 2) return true;
	const last = parts[parts.length - 1]!;
	if (['of', 'the', 'and', 'for', 'to', 'in', 'on', 'at', 'by'].includes(last)) return true;
	if (/^(?:inc|llc|corp|co|ltd|company|group|holdings|partners)$/.test(last) && parts.length < 3) {
		return true;
	}
	return false;
}

function isStylingTwin(childNorm: string, parentNorm: string): boolean {
	const childCore = stripTrailingLegal(childNorm.split(/\s+/)).join(' ');
	const parentCore = stripTrailingLegal(parentNorm.split(/\s+/)).join(' ');
	if (childCore === parentCore) return true;
	const noParen = childNorm
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (stripTrailingLegal(noParen.split(/\s+/)).join(' ') === parentCore) return true;
	return false;
}

function remainderLooksLikeUnit(remainder: string): boolean {
	const r = String(remainder || '').trim();
	if (!r) return false;
	if (CHARTER_FORM_REMAINDER_RE.test(r)) return false;
	// "National Bank of Middlebury" → remainder "of middlebury" is a place name, not an OpCo.
	if (/^of\b/i.test(r)) return false;
	const tokens = stripTrailingLegal(r.split(/\s+/).filter(Boolean));
	if (!tokens.length) return false;
	const text = tokens.join(' ');
	if (CHARTER_FORM_REMAINDER_RE.test(text)) return false;
	if (PLATFORM_RE.test(text)) return true;
	if (tokens.length >= 2 && text.length >= 8) return true;
	if (
		tokens.length === 1 &&
		tokens[0]!.length >= 4 &&
		!/^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)$/i.test(tokens[0]!)
	) {
		return true;
	}
	return false;
}

function isFormerNameOrInactiveFirm(
	db: DatabaseSync,
	firmId: string,
): boolean {
	const row = db
		.prepare(`SELECT status, metadata_json FROM profiles WHERE id = ?`)
		.get(firmId) as { status?: string; metadata_json?: string } | undefined;
	if (!row) return true;
	if (String(row.status || '').toLowerCase() === 'inactive') return true;
	try {
		const meta = JSON.parse(row.metadata_json || '{}') as Record<string, unknown>;
		const kind = String(meta.entityKind || '');
		if (/former_name|merged_predecessor/i.test(kind)) return true;
		if (meta.formerLegalNameOfSlug || meta.mergedIntoSlug) return true;
	} catch {
		/* ignore */
	}
	return false;
}

function hasFormerLegalNameEdge(db: DatabaseSync, aId: string, bId: string): boolean {
	return Boolean(
		db
			.prepare(
				`SELECT 1 AS ok FROM profile_links
         WHERE relation_type = 'affiliated_with'
           AND upper(coalesce(role_label, '')) LIKE '%FORMER_LEGAL_NAME_OF%'
           AND ((from_profile_id = ? AND to_profile_id = ?)
             OR (from_profile_id = ? AND to_profile_id = ?))
         LIMIT 1`,
			)
			.get(aId, bId, bId, aId),
	);
}

function ownedByExists(db: DatabaseSync, childId: string, parentId: string): boolean {
	return Boolean(
		db
			.prepare(
				`SELECT 1 AS ok FROM profile_links
         WHERE from_profile_id = ? AND to_profile_id = ? AND relation_type = 'owned_by'`,
			)
			.get(childId, parentId),
	);
}

function upsertOwnedBy(
	db: DatabaseSync,
	childId: string,
	parentId: string,
	roleLabel: string,
	evidenceNote: string,
	sourceCorpus = CORPUS,
): 'inserted' | 'exists' | 'skip_self' | 'skip_cycle' {
	if (childId === parentId) return 'skip_self';
	if (ownedByExists(db, childId, parentId)) return 'exists';
	if (ownedByExists(db, parentId, childId)) return 'skip_cycle';

	const now = new Date().toISOString();
	const dedupe = sha256Key(['owned_by', childId, parentId, sourceCorpus]);
	const id = crypto.randomUUID();
	try {
		db.prepare(
			`INSERT INTO profile_links(
         id, dedupe_key, from_profile_id, to_profile_id, relation_type, role_label,
         start_date, end_date, status, confidence, angle, source_corpus,
         source_record_id, evidence_note, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'owned_by', ?, NULL, NULL, 'verified', 0.93, 'corporate', ?, NULL, ?, ?, ?)`,
		).run(id, dedupe, childId, parentId, roleLabel, sourceCorpus, evidenceNote, now, now);
		return 'inserted';
	} catch {
		// Unique dedupe_key collision — treat as already present.
		return 'exists';
	}
}

function linkFinraForFirm(db: DatabaseSync, firmId: string): number {
	// Owner (from) → firm (to) direct_owner business_ties involving this firm as the owned entity.
	const asOwned = db
		.prepare(
			`SELECT pl.id AS link_id, pl.role_label,
              a.id AS owner_id, a.name AS owner_name,
              b.id AS firm_id, b.name AS firm_name
       FROM profile_links pl
       JOIN profiles a ON a.id = pl.from_profile_id
       JOIN profiles b ON b.id = pl.to_profile_id
       WHERE pl.relation_type = 'business_tie'
         AND pl.source_corpus = 'finra-visualizer'
         AND a.profile_type = 'firm' AND b.profile_type = 'firm'
         AND b.id = ?
         AND lower(coalesce(pl.evidence_note, '')) LIKE '%direct_owner%'
       LIMIT 50`,
		)
		.all(firmId) as Array<Record<string, unknown>>;

	// Also when this firm is recorded as the corporate owner of others.
	const asOwner = db
		.prepare(
			`SELECT pl.id AS link_id, pl.role_label,
              a.id AS owner_id, a.name AS owner_name,
              b.id AS firm_id, b.name AS firm_name
       FROM profile_links pl
       JOIN profiles a ON a.id = pl.from_profile_id
       JOIN profiles b ON b.id = pl.to_profile_id
       WHERE pl.relation_type = 'business_tie'
         AND pl.source_corpus = 'finra-visualizer'
         AND a.profile_type = 'firm' AND b.profile_type = 'firm'
         AND a.id = ?
         AND lower(coalesce(pl.evidence_note, '')) LIKE '%direct_owner%'
       LIMIT 50`,
		)
		.all(firmId) as Array<Record<string, unknown>>;

	let inserted = 0;
	for (const row of [...asOwned, ...asOwner]) {
		if (!isStrongOwnershipRole(row.role_label != null ? String(row.role_label) : null)) continue;
		const childId = String(row.firm_id);
		const parentId = String(row.owner_id);
		const role = roleLabelForOwnedBy(row.role_label != null ? String(row.role_label) : null);
		const note = `Converted from verified FINRA firm-owner relationship(s): ${String(row.role_label || 'OWNER')} (${String(row.link_id)}). Parent profile: ${String(row.owner_name)}.`;
		if (upsertOwnedBy(db, childId, parentId, role, note, 'finra-visualizer') === 'inserted') {
			inserted += 1;
		}
	}
	return inserted;
}

function linkParentCikForFirm(db: DatabaseSync, firmId: string): number {
	const rows = db
		.prepare(
			`SELECT child.id AS child_id, child.name AS child_name,
              parent.id AS parent_id, parent.name AS parent_name,
              pi.value AS parent_cik
       FROM profile_identifiers pi
       JOIN profiles child ON child.id = pi.profile_id AND child.profile_type = 'firm'
       JOIN profile_identifiers pj ON lower(pj.scheme) = 'sec_cik'
         AND pj.normalized_value = pi.normalized_value
       JOIN profiles parent ON parent.id = pj.profile_id AND parent.profile_type = 'firm'
       WHERE lower(pi.scheme) = 'parent_sec_cik'
         AND child.id != parent.id
         AND (child.id = ? OR parent.id = ?)`,
		)
		.all(firmId, firmId) as Array<Record<string, unknown>>;

	let inserted = 0;
	for (const row of rows) {
		const res = upsertOwnedBy(
			db,
			String(row.child_id),
			String(row.parent_id),
			'Subsidiary (parent SEC CIK)',
			`Linked via parent_sec_cik ${String(row.parent_cik)} → parent sec_cik on ${String(row.parent_name)}.`,
		);
		if (res === 'inserted') inserted += 1;
	}
	return inserted;
}

function findFirmByNormalizedName(
	db: DatabaseSync,
	normalizedName: string,
	excludeId: string,
): { id: string; name: string; normalized_name: string; slug: string } | undefined {
	const rows = db
		.prepare(
			`SELECT id, name, normalized_name, slug
       FROM profiles
       WHERE profile_type = 'firm' AND normalized_name = ? AND id != ?
       ORDER BY length(slug) ASC
       LIMIT 1`,
		)
		.all(normalizedName, excludeId) as Array<{
		id: string;
		name: string;
		normalized_name: string;
		slug: string;
	}>;
	return rows[0];
}

function linkNamePrefixForFirm(db: DatabaseSync, firmId: string): {
	asChild: number;
	asParent: number;
} {
	const firm = db
		.prepare(
			`SELECT id, name, normalized_name, slug FROM profiles WHERE id = ? AND profile_type = 'firm'`,
		)
		.get(firmId) as
		| { id: string; name: string; normalized_name: string; slug: string }
		| undefined;
	if (!firm) return { asChild: 0, asParent: 0 };

	let asChild = 0;
	let asParent = 0;

	const tryLinkChildToParent = (
		child: { id: string; name: string; normalized_name: string },
		parent: { id: string; name: string; normalized_name?: string },
		remainder: string,
	) => {
		if (isFormerNameOrInactiveFirm(db, child.id)) return false;
		if (hasFormerLegalNameEdge(db, child.id, parent.id)) return false;
		if (CHARTER_FORM_REMAINDER_RE.test(String(remainder || '').trim())) return false;
		const parentNorm = String(
			parent.normalized_name || normalizeText(parent.name) || '',
		).trim();
		if (isGenericBankCharterPrefix(parentNorm) || isJunkParentName(parentNorm)) return false;
		if (/^of\b/i.test(String(remainder || '').trim())) return false;
		const role = PLATFORM_RE.test(remainder)
			? `Operating / platform unit (${remainder})`
			: `Name-family subsidiary (${remainder})`;
		const res = upsertOwnedBy(
			db,
			child.id,
			parent.id,
			role,
			`Name-prefix ownership family: "${child.name}" under "${parent.name}" (remainder: ${remainder}).`,
		);
		return res === 'inserted';
	};

	// Firm as child → find shorter prefix parent.
	const n = String(firm.normalized_name || normalizeText(firm.name) || '').trim();
	if (n.length >= 14) {
		const parts = n.split(/\s+/).filter(Boolean);
		if (parts.length >= 3) {
			for (let take = parts.length - 1; take >= 2; take--) {
				const pref = parts.slice(0, take).join(' ');
				if (pref.length < 10) break;
				if (isJunkParentName(pref)) continue;
				if (isStylingTwin(n, pref)) continue;
				const remainder = parts.slice(take).join(' ');
				if (!remainderLooksLikeUnit(remainder)) continue;
				const hit = findFirmByNormalizedName(db, pref, firm.id);
				if (!hit) continue;
				if (tryLinkChildToParent(firm, hit, remainder)) asChild += 1;
				break;
			}
		}
	}

	// Firm as parent → only check a small candidate set via exact longer prefixes is
	// expensive without an index. Defer bulk parent→children discovery to
	// `node scripts/link-firm-ownership-trees.mjs --apply`. On create we still link this firm upward
	// (as child) and reverse-link when a known child name is later created.

	return { asChild, asParent };
}

/**
 * Link Ownership / Group for one firm (idempotent). Safe to call on create and update.
 */
export function linkFirmOwnershipForProfile(
	profileIdOrSlug: string,
	dbOverride?: DatabaseSync,
): FirmOwnershipLinkStats {
	const db = dbOverride ?? getProfilesDb();
	const row = db
		.prepare(
			`SELECT id, profile_type FROM profiles
       WHERE id = ? OR slug = ?
       LIMIT 1`,
		)
		.get(profileIdOrSlug, profileIdOrSlug) as { id: string; profile_type: string } | undefined;

	const empty: FirmOwnershipLinkStats = {
		finraInserted: 0,
		cikInserted: 0,
		prefixInserted: 0,
		prefixAsParentInserted: 0,
	};
	if (!row || row.profile_type !== 'firm') return empty;

	const finraInserted = linkFinraForFirm(db, row.id);
	const cikInserted = linkParentCikForFirm(db, row.id);
	const prefix = linkNamePrefixForFirm(db, row.id);

	return {
		finraInserted,
		cikInserted,
		prefixInserted: prefix.asChild,
		prefixAsParentInserted: prefix.asParent,
	};
}
