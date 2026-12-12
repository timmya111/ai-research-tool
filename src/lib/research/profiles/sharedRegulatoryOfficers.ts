/**
 * Derived Shared Regulatory & Compliance Officers overlay for firm Ownership / Group.
 *
 * Fractional FINOP / CCO / PFO / POO / GP / RR hubs are attached as a non-equity
 * service branch under the broker-dealer — never as owned_by parents.
 * People with equity/control owned_by ties to the firm are excluded.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type {
	SharedRegulatoryOfficer,
	SharedRegulatoryOfficerOpts,
	SharedRegulatoryRoleKind,
} from '@/lib/research/profiles/types';

/** Role text that marks a regulatory / registration service officer (not equity). */
const REGULATORY_ROLE_SQL = `
  upper(COALESCE(pl.role_label, '')) LIKE '%FINOP%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%FIN-OP%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%FIN OP%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%FINOPS%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%FINANCIAL AND OPERATIONS%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%REGISTERED FINANCIAL PRINCIPAL%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%INTRODUCING BD/FINAN%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%PFO%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%POO%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%PRINCIPAL FINANCIAL%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%PRINCIPAL OPERATIONS%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%CHIEF FINANCIAL%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%CHIEF COMPLIANCE%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '% CCO%'
  OR upper(COALESCE(pl.role_label, '')) LIKE 'CCO%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%, CCO%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%GENERAL PARTNER%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '% GP %'
  OR upper(COALESCE(pl.role_label, '')) LIKE 'GP,%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '%REGISTERED REP%'
  OR upper(COALESCE(pl.role_label, '')) LIKE '% RR %'
`;

/** Equity / Schedule A style roles — exclude from service overlay. */
function looksLikeEquityOwnerRole(roleLabel: string | null | undefined): boolean {
	const r = String(roleLabel || '').toUpperCase();
	if (!r.trim()) return false;
	// Pure regulatory titles are never treated as equity here.
	if (
		/\bFINOP\b|\bFIN-OP\b|\bFINOPS\b|FINANCIAL AND OPERATIONS|\bPFO\b|\bPOO\b|CHIEF COMPLIANCE|\bCCO\b/.test(
			r,
		) &&
		!/\bOWNER\b|SCHEDULE\s*A|DIRECT OWNER|INDIRECT OWNER|EQUITY|%\s*OR MORE|MANAGING MEMBER/.test(r)
	) {
		return false;
	}
	if (/\bSCHEDULE\s*A\b|\bSCHEDULE\s*B\b/.test(r)) return true;
	if (/\bDIRECT OWNER\b|\bINDIRECT OWNER\b|\bEQUITY OWNER\b/.test(r)) return true;
	if (/\bCONTROL PERSON\b/.test(r) && /\bOWNER|\d+\s*%|EQUITY/.test(r)) return true;
	if (/\b(\d{1,3})\s*%|\b75%\s*OR MORE\b|\b50%\s*OR MORE\b|\b25%\s*OR MORE\b|\b10%\s*OR MORE\b|\b5%\s*OR MORE\b/.test(r)) {
		return true;
	}
	if (/\bMANAGING MEMBER\b/.test(r) && /\bOWNER|EQUITY|%/.test(r)) return true;
	return false;
}

export function classifyRegulatoryRole(roleLabel: string | null | undefined): SharedRegulatoryRoleKind[] {
	const r = String(roleLabel || '').toUpperCase();
	const out: SharedRegulatoryRoleKind[] = [];
	if (
		/\bFINOP\b|\bFIN-OP\b|\bFIN\s*OP\b|\bFINOPS\b|FINANCIAL AND OPERATIONS|REGISTERED FINANCIAL PRINCIPAL|INTRODUCING BD\/FINAN/.test(
			r,
		)
	) {
		out.push('FINOP');
	}
	if (/\bPFO\b|PRINCIPAL FINANCIAL|CHIEF FINANCIAL|\bCFO\b/.test(r)) out.push('PFO');
	if (/\bPOO\b|PRINCIPAL OPERATIONS/.test(r)) out.push('POO');
	if (/\bCCO\b|CHIEF COMPLIANCE/.test(r)) out.push('CCO');
	if (/\bGENERAL PARTNER\b|(?:^|[^A-Z])GP(?:[^A-Z]|$)/.test(r)) out.push('GP');
	if (/\bREGISTERED REP\b|(?:^|[^A-Z])RR(?:[^A-Z]|$)/.test(r)) out.push('RR');
	if (!out.length) out.push('OTHER');
	return out;
}

function formatRoleSummary(kinds: SharedRegulatoryRoleKind[], roleLabel: string | null): string {
	const primary = kinds.filter((k) => k !== 'OTHER');
	if (primary.length) return primary.join(' / ');
	const raw = String(roleLabel || '').replace(/^Current registration,?\s*/i, '').trim();
	return raw || 'Regulatory Officer';
}

function resolveOpts(opts?: SharedRegulatoryOfficerOpts): Required<
	Pick<SharedRegulatoryOfficerOpts, 'minSharedFirmDegree' | 'limit'>
> {
	return {
		minSharedFirmDegree: Math.max(2, Number(opts?.minSharedFirmDegree ?? 8) || 8),
		limit: Math.max(1, Math.min(50, Number(opts?.limit ?? 12) || 12)),
	};
}

type OfficerRow = {
	person_id: string;
	person_slug: string;
	person_name: string;
	person_crd: string | null;
	role_label: string | null;
	shared_firm_degree: number;
};

/**
 * List shared regulatory officers for a firm (open registration/employment only).
 * Requires the person to hold regulatory-style roles at >= minSharedFirmDegree firms.
 * Excludes people with any owned_by edge to/from this firm, or equity-owner role labels.
 */
export function listSharedRegulatoryOfficersForFirm(
	firmId: string,
	opts?: SharedRegulatoryOfficerOpts,
	db?: DatabaseSync,
): SharedRegulatoryOfficer[] {
	const id = String(firmId || '').trim();
	if (!id) return [];
	const { minSharedFirmDegree, limit } = resolveOpts(opts);
	const database = db || getProfilesDb();

	const rows = database
		.prepare(
			`
WITH open_here AS (
  SELECT
    pl.from_profile_id AS person_id,
    pl.role_label,
    pl.relation_type
  FROM profile_links pl
  JOIN profiles pp ON pp.id = pl.from_profile_id AND pp.profile_type = 'person'
  WHERE pl.to_profile_id = ?
    AND pl.relation_type IN ('registered_at', 'employed_by')
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
    AND (${REGULATORY_ROLE_SQL})
),
-- Drop anyone with equity-style owned_by to/from this firm (either direction).
equity_tied AS (
  SELECT DISTINCT pl.from_profile_id AS person_id
  FROM profile_links pl
  WHERE pl.relation_type = 'owned_by'
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
    AND pl.to_profile_id = ?
    AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = pl.from_profile_id AND p.profile_type = 'person')
  UNION
  SELECT DISTINCT pl.to_profile_id AS person_id
  FROM profile_links pl
  WHERE pl.relation_type = 'owned_by'
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
    AND pl.from_profile_id = ?
    AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = pl.to_profile_id AND p.profile_type = 'person')
),
hub_degree AS (
  SELECT pl.from_profile_id AS person_id, COUNT(DISTINCT pl.to_profile_id) AS deg
  FROM profile_links pl
  JOIN profiles pf ON pf.id = pl.to_profile_id AND pf.profile_type = 'firm'
  WHERE pl.from_profile_id IN (SELECT person_id FROM open_here)
    AND pl.relation_type IN ('registered_at', 'employed_by')
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
    AND (${REGULATORY_ROLE_SQL})
  GROUP BY pl.from_profile_id
)
SELECT
  p.id AS person_id,
  p.slug AS person_slug,
  p.name AS person_name,
  pi.value AS person_crd,
  oh.role_label AS role_label,
  hd.deg AS shared_firm_degree
FROM open_here oh
JOIN hub_degree hd ON hd.person_id = oh.person_id AND hd.deg >= ?
JOIN profiles p ON p.id = oh.person_id
LEFT JOIN profile_identifiers pi ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
WHERE oh.person_id NOT IN (SELECT person_id FROM equity_tied)
ORDER BY hd.deg DESC, p.name COLLATE NOCASE ASC
			`,
		)
		.all(id, id, id, minSharedFirmDegree) as OfficerRow[];

	const out: SharedRegulatoryOfficer[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		if (out.length >= limit) break;
		if (seen.has(r.person_id)) continue;
		if (looksLikeEquityOwnerRole(r.role_label)) continue;
		seen.add(r.person_id);
		const roleKinds = classifyRegulatoryRole(r.role_label);
		out.push({
			person: {
				id: r.person_id,
				slug: r.person_slug,
				name: r.person_name,
				crd: r.person_crd,
			},
			roleLabel: r.role_label,
			roleKinds,
			roleSummary: formatRoleSummary(roleKinds, r.role_label),
			sharedFirmDegree: Number(r.shared_firm_degree || 0),
			isEquityOwner: false,
			ownershipPct: null,
		});
	}
	return out;
}

function crdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

/** ASCII overlay branch for Ownership / Group dossiers (non-equity). */
export function formatSharedRegulatoryOfficersAscii(officers: SharedRegulatoryOfficer[], guidesPrefix = ''): string {
	if (!officers.length) return '';
	const lines: string[] = [];
	lines.push(`${guidesPrefix}└── Shared Regulatory & Compliance Officers · Service overlay (Non-equity)`);
	officers.forEach((o, i) => {
		const last = i === officers.length - 1;
		const branch = last ? '└── ' : '├── ';
		const hub = `[Shared Hub: ${o.sharedFirmDegree} Active firm${o.sharedFirmDegree === 1 ? '' : 's'} in current dataset]`;
		lines.push(
			`${guidesPrefix}    ${branch}[${o.roleSummary}] ${o.person.name}${crdBit(o.person.crd)} · ${o.roleSummary} · 0% Equity ${hub}`,
		);
	});
	return lines.join('\n');
}
