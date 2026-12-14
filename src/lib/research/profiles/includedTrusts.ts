/**
 * Person-profile fiduciary includes: TRUSTEE_OF → firm/trust entities.
 *
 * Keeps trusts as distinct firm nodes. Does not mutate Names / Ownership trees
 * or inherit trust aliases onto the person.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type { IncludedTrust, IncludedTrustDownstreamOwnership } from '@/lib/research/profiles/types';

function isTrusteeRole(role: string | null | undefined): boolean {
	const r = String(role || '').trim();
	if (!r) return false;
	return /TRUSTEE/i.test(r);
}

function parseEntityKind(metadataJson: string | null | undefined): string | null {
	if (!metadataJson) return null;
	try {
		const meta = JSON.parse(metadataJson) as Record<string, unknown>;
		const kind = String(meta.entityKind || '').trim();
		return kind || null;
	} catch {
		return null;
	}
}

function looksLikeTrustName(name: string | null | undefined): boolean {
	return /\b(?:GST\s+)?(?:EXEMPT\s+)?TRUST\b|\bTTEE\b|\bU\/D\b|\bUW\b/i.test(String(name || ''));
}

function listDownstreamOwnership(db: DatabaseSync, trustId: string): IncludedTrustDownstreamOwnership[] {
	const rows = db
		.prepare(
			`
SELECT
  firm.id AS firm_id,
  firm.slug AS firm_slug,
  firm.name AS firm_name,
  own.role_label AS role_label,
  own.start_date AS start_date,
  own.end_date AS end_date,
  (
    SELECT pi.value FROM profile_identifiers pi
    WHERE pi.profile_id = firm.id AND pi.scheme = 'finra_crd'
    ORDER BY pi.id LIMIT 1
  ) AS firm_crd
FROM profile_links own
JOIN profiles firm ON firm.id = own.from_profile_id
WHERE own.to_profile_id = ?
  AND own.relation_type = 'owned_by'
ORDER BY
  CASE WHEN own.end_date IS NULL OR trim(own.end_date) = '' THEN 0 ELSE 1 END,
  own.start_date DESC,
  firm.name COLLATE NOCASE
LIMIT 12
			`,
		)
		.all(trustId) as Array<{
		firm_id: string;
		firm_slug: string;
		firm_name: string;
		role_label: string | null;
		start_date: string | null;
		end_date: string | null;
		firm_crd: string | null;
	}>;

	return rows.map((r) => ({
		firmId: r.firm_id,
		firmSlug: r.firm_slug,
		firmName: r.firm_name,
		firmCrd: r.firm_crd ? String(r.firm_crd).trim() || null : null,
		roleLabel: r.role_label ? String(r.role_label).trim() || null : null,
		startDate: r.start_date ? String(r.start_date).trim() || null : null,
		endDate: r.end_date ? String(r.end_date).trim() || null : null,
	}));
}

/**
 * Fiduciary trusts this person administers via employed_by TRUSTEE_* edges.
 * Downstream Schedule A stakes (owned_by → trust) are expanded for UI context only.
 */
export function listIncludedTrustsForPerson(
	personId: string,
	opts?: { limit?: number },
	db: DatabaseSync = getProfilesDb(),
): IncludedTrust[] {
	const limit = Math.max(1, Math.min(50, Number(opts?.limit ?? 25) || 25));
	const rows = db
		.prepare(
			`
SELECT
  e.id AS link_id,
  e.role_label AS role_label,
  e.start_date AS start_date,
  e.end_date AS end_date,
  e.evidence_note AS evidence_note,
  trust.id AS trust_id,
  trust.slug AS trust_slug,
  trust.name AS trust_name,
  trust.metadata_json AS trust_metadata_json
FROM profile_links e
JOIN profiles trust ON trust.id = e.to_profile_id
WHERE e.from_profile_id = ?
  AND e.relation_type = 'employed_by'
  AND trust.profile_type = 'firm'
ORDER BY
  CASE WHEN e.end_date IS NULL OR trim(e.end_date) = '' THEN 0 ELSE 1 END,
  e.start_date DESC,
  trust.name COLLATE NOCASE
LIMIT 80
			`,
		)
		.all(personId) as Array<{
		link_id: string;
		role_label: string | null;
		start_date: string | null;
		end_date: string | null;
		evidence_note: string | null;
		trust_id: string;
		trust_slug: string;
		trust_name: string;
		trust_metadata_json: string | null;
	}>;

	const out: IncludedTrust[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const entityKind = parseEntityKind(r.trust_metadata_json);
		const trustee = isTrusteeRole(r.role_label);
		// Target must be a trust legal entity — never Triad OpCo TRUSTEE-* Schedule A labels.
		const isTrustEntity = entityKind === 'trust' || looksLikeTrustName(r.trust_name);
		if (!isTrustEntity) continue;
		if (!trustee) continue;
		if (seen.has(r.trust_id)) continue;
		seen.add(r.trust_id);
		out.push({
			trustId: r.trust_id,
			trustSlug: r.trust_slug,
			trustName: r.trust_name,
			entityKind,
			roleLabel: r.role_label ? String(r.role_label).trim() || null : null,
			startDate: r.start_date ? String(r.start_date).trim() || null : null,
			endDate: r.end_date ? String(r.end_date).trim() || null : null,
			evidenceNote: r.evidence_note ? String(r.evidence_note).trim() || null : null,
			downstreamOwnership: listDownstreamOwnership(db, r.trust_id),
		});
		if (out.length >= limit) break;
	}
	return out;
}
