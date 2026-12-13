/**
 * Ownership / Group GOVERNANCE_AND_LINEAGE overlay: bridge people (articulation points).
 *
 * Keep the corporate spine pure OWNED_BY. Attach high-signal person connectors only when
 * they bridge ≥2 firms that are not already direct open ownership neighbors, with firm
 * degree in [2, 8] (anti-hairball). Never written as owned_by; edge_tier is governance.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type {
	OwnershipBridgePerson,
	OwnershipBridgePersonOpts,
	SoleFirmBridgeEndpoint,
} from '@/lib/research/profiles/types';

const MIN_FIRM_DEGREE = 2;
const MAX_FIRM_DEGREE = 8;
const OWNERSHIP_NEAR_HOPS = 2;

/** High-signal control / governance / lineage role text (not mass RR / bare former employee). */
export function isHighSignalGovernanceRole(roleLabel: string | null | undefined): boolean {
	const r = String(roleLabel || '').toUpperCase();
	if (!r.trim()) return false;
	// Mass / service noise
	if (
		(/\bREGISTERED\s+REP\b|(?:^|[^A-Z])RR(?:[^A-Z]|$)/.test(r) ||
			/\bFINOP\b|\bFIN-OP\b|\bCCO\b|\bPFO\b|\bPOO\b/.test(r)) &&
		!/\bFOUNDER\b|\bSPONSOR\b|\bCONTROL\b|\bOWNER\b|\bCEO\b|\bCHAIR/.test(r)
	) {
		return false;
	}
	if (/\bFORMER[_\s-]?EMPLOYEE\b/.test(r) && !/\bFOUNDER\b|\bSPONSOR\b|\bCEO\b|\bCHAIR/.test(r)) {
		return false;
	}
	// Allow FOUNDER_OF / SPONSOR_OF (underscore is a word char, so bare \bFOUNDER\b fails)
	if (
		/\bFOUNDER(?:_OF)?\b|\bFOUNDING\b|\bCO-FOUNDER\b|\bSPONSOR(?:_OF)?\b|\bCONTROL[_\s-]?OWNER(?:_OF)?\b|\bMANAGING[_\s-]?MEMBER(?:_OF)?\b/.test(
			r,
		)
	) {
		return true;
	}
	if (/\bEXECUTIVE[_\s-]?CHAIR|\bCHAIRMAN\b|\bCHAIR(?:MAN)?\b|\bCEO\b|\bCHIEF EXECUTIVE\b/.test(r)) return true;
	if (
		/\bDIRECTOR(?:_AT)?\b|\bBOARD[_\s-]?DIRECTOR\b/.test(r) &&
		!/\bDIRECT OWNER\b/.test(r)
	) {
		return true;
	}
	if (/\bEXECUTIVE(?:_AT)?\b|\bKEY EXECUTIVE\b|\bFORMER[_\s-]?EXECUTIVE/.test(r)) return true;
	if (/\bPRESIDENT\b/.test(r) && /\bGENERAL COUNSEL\b|\bCEO\b|\bCHAIR|\bFOUNDER|\bSPAC\b/.test(r)) {
		return true;
	}
	if (/\bGENERAL COUNSEL\b/.test(r) && /\bPRESIDENT\b|\bSPAC\b|\bQUINPARIO\b/.test(r)) return true;
	return false;
}

function classifyBridgeRole(roleLabel: string | null | undefined): string {
	const r = String(roleLabel || '').trim();
	if (!r) return 'GOVERNANCE';
	const u = r.toUpperCase();
	if (/\bFOUNDER(?:_OF)?\b|\bCO-FOUNDER\b|\bFOUNDING\b/.test(u)) return 'FOUNDER';
	if (/\bSPONSOR(?:_OF)?\b/.test(u)) return 'SPONSOR';
	if (/\bMANAGING[_\s-]?MEMBER(?:_OF)?\b/.test(u)) return 'MANAGING_MEMBER';
	if (/\bCONTROL[_\s-]?OWNER(?:_OF)?\b|\bCONTROL PERSON\b/.test(u)) return 'CONTROL_OWNER';
	if (/\bEXECUTIVE[_\s-]?CHAIR|\bCHAIRMAN\b|\bCHAIR\b/.test(u)) return 'EXECUTIVE_CHAIR';
	if (/\bCEO\b|\bCHIEF EXECUTIVE\b/.test(u)) return 'CEO';
	if (/\bDIRECTOR(?:_AT)?\b/.test(u)) return 'DIRECTOR';
	if (/\bFORMER[_\s-]?EXECUTIVE|\bEXECUTIVE(?:_AT)?\b|\bKEY EXECUTIVE\b/.test(u)) return 'EXECUTIVE';
	// Keep a short human label from the first clause
	return r.split('·')[0]?.trim().slice(0, 48) || 'GOVERNANCE';
}

function parseYearMonth(d: string | null | undefined): number | null {
	const s = String(d || '').trim();
	if (!s) return null;
	const m = s.match(/^(\d{4})(?:-(\d{2}))?/);
	if (!m) return null;
	const y = Number(m[1]);
	const mo = m[2] ? Number(m[2]) : 1;
	if (!Number.isFinite(y)) return null;
	return y * 12 + Math.max(1, Math.min(12, mo));
}

function rangesOverlap(
	aStart: string | null,
	aEnd: string | null,
	bStart: string | null,
	bEnd: string | null,
): boolean {
	const as = parseYearMonth(aStart) ?? Number.NEGATIVE_INFINITY;
	const ae = parseYearMonth(aEnd) ?? Number.POSITIVE_INFINITY;
	const bs = parseYearMonth(bStart) ?? Number.NEGATIVE_INFINITY;
	const be = parseYearMonth(bEnd) ?? Number.POSITIVE_INFINITY;
	return as <= be && bs <= ae;
}

function isSequentialLineage(
	aStart: string | null,
	aEnd: string | null,
	aRole: string | null,
	bStart: string | null,
	bEnd: string | null,
	bRole: string | null,
): boolean {
	const aEnded = Boolean(String(aEnd || '').trim());
	const bEnded = Boolean(String(bEnd || '').trim());
	const aIsFounderish = /\bFOUNDER(?:_OF)?\b|\bSPONSOR(?:_OF)?\b|\bCEO\b|\bCHAIR|\bMANAGING[_\s-]?MEMBER(?:_OF)?\b/i.test(
		String(aRole || ''),
	);
	const bIsFounderish =
		/\bFOUNDER(?:_OF)?\b|\bSPONSOR(?:_OF)?\b|\bCEO\b|\bCHAIR|\bMANAGING[_\s-]?MEMBER(?:_OF)?\b|\bFORMER[_\s-]?EXECUTIVE/i.test(
			String(bRole || ''),
		);
	if (!aIsFounderish && !bIsFounderish) return false;
	const as = parseYearMonth(aStart);
	const ae = parseYearMonth(aEnd);
	const bs = parseYearMonth(bStart);
	const be = parseYearMonth(bEnd);
	// A then B
	if (aEnded && ae != null && bs != null && bs >= ae - 12 && bIsFounderish) return true;
	// B then A
	if (bEnded && be != null && as != null && as >= be - 12 && aIsFounderish) return true;
	// Undated founder/sponsor on one side + executive on the other: allow lineage continuity
	if ((aIsFounderish || bIsFounderish) && (aEnded || bEnded || !aStart || !bStart)) return true;
	return false;
}

function endpoint(row: {
	id: string;
	slug: string;
	name: string;
	crd?: string | null;
}): SoleFirmBridgeEndpoint {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		crd: row.crd ?? null,
	};
}

type FirmEdge = {
	firmId: string;
	firmSlug: string;
	firmName: string;
	firmCrd: string | null;
	roleLabel: string | null;
	startDate: string | null;
	endDate: string | null;
	relationType: string;
};

function resolveOpts(opts?: OwnershipBridgePersonOpts): Required<
	Pick<OwnershipBridgePersonOpts, 'minFirmDegree' | 'maxFirmDegree' | 'limit' | 'ownershipNearHops'>
> {
	return {
		minFirmDegree: Math.max(2, Number(opts?.minFirmDegree ?? MIN_FIRM_DEGREE) || MIN_FIRM_DEGREE),
		maxFirmDegree: Math.max(2, Number(opts?.maxFirmDegree ?? MAX_FIRM_DEGREE) || MAX_FIRM_DEGREE),
		limit: Math.max(1, Math.min(40, Number(opts?.limit ?? 12) || 12)),
		ownershipNearHops: Math.max(1, Math.min(4, Number(opts?.ownershipNearHops ?? OWNERSHIP_NEAR_HOPS) || OWNERSHIP_NEAR_HOPS)),
	};
}

/** Collect firm IDs in the Ownership / Group tree (root + descendants). */
export function collectOwnershipGroupFirmIds(group: {
	root: { id: string; children?: Array<{ id: string; children?: unknown[] }> };
	subsidiaries: Array<{ id: string; children?: unknown[] }>;
}): Set<string> {
	const out = new Set<string>();
	const walk = (n: { id: string; children?: unknown[] } | null | undefined) => {
		if (!n?.id) return;
		out.add(n.id);
		for (const c of (n.children || []) as Array<{ id: string; children?: unknown[] }>) walk(c);
	};
	walk(group.root);
	for (const s of group.subsidiaries || []) walk(s);
	return out;
}

function loadHighSignalFirmEdges(db: DatabaseSync, personId: string): FirmEdge[] {
	const rows = db
		.prepare(
			`
SELECT
  f.id AS firm_id,
  f.slug AS firm_slug,
  f.name AS firm_name,
  (
    SELECT i.value FROM profile_identifiers i
    WHERE i.profile_id = f.id AND lower(i.scheme) = 'finra_crd'
    LIMIT 1
  ) AS firm_crd,
  pl.role_label AS role_label,
  pl.start_date AS start_date,
  pl.end_date AS end_date,
  pl.relation_type AS relation_type
FROM profile_links pl
JOIN profiles f ON f.id = pl.to_profile_id AND f.profile_type = 'firm'
WHERE pl.from_profile_id = ?
  AND pl.relation_type IN ('employed_by', 'affiliated_with', 'family_or_associate')
UNION ALL
SELECT
  f.id AS firm_id,
  f.slug AS firm_slug,
  f.name AS firm_name,
  (
    SELECT i.value FROM profile_identifiers i
    WHERE i.profile_id = f.id AND lower(i.scheme) = 'finra_crd'
    LIMIT 1
  ) AS firm_crd,
  pl.role_label AS role_label,
  pl.start_date AS start_date,
  pl.end_date AS end_date,
  pl.relation_type AS relation_type
FROM profile_links pl
JOIN profiles f ON f.id = pl.from_profile_id AND f.profile_type = 'firm'
WHERE pl.to_profile_id = ?
  AND pl.relation_type IN ('affiliated_with', 'family_or_associate')
			`,
		)
		.all(personId, personId) as Array<{
		firm_id: string;
		firm_slug: string;
		firm_name: string;
		firm_crd: string | null;
		role_label: string | null;
		start_date: string | null;
		end_date: string | null;
		relation_type: string;
	}>;

	const byFirm = new Map<string, FirmEdge>();
	for (const row of rows) {
		if (!isHighSignalGovernanceRole(row.role_label)) continue;
		const prev = byFirm.get(row.firm_id);
		const next: FirmEdge = {
			firmId: row.firm_id,
			firmSlug: row.firm_slug,
			firmName: row.firm_name,
			firmCrd: row.firm_crd,
			roleLabel: row.role_label,
			startDate: row.start_date,
			endDate: row.end_date,
			relationType: row.relation_type,
		};
		// Prefer founder/sponsor labels and longer labels
		if (!prev) {
			byFirm.set(row.firm_id, next);
			continue;
		}
		const prevScore = /\bFOUNDER\b|\bSPONSOR\b|\bCEO\b/i.test(String(prev.roleLabel || '')) ? 2 : 1;
		const nextScore = /\bFOUNDER\b|\bSPONSOR\b|\bCEO\b/i.test(String(next.roleLabel || '')) ? 2 : 1;
		if (nextScore > prevScore || String(next.roleLabel || '').length > String(prev.roleLabel || '').length) {
			byFirm.set(row.firm_id, next);
		}
	}
	return [...byFirm.values()];
}

function hasDirectOpenOwnedBy(db: DatabaseSync, firmA: string, firmB: string): boolean {
	const row = db
		.prepare(
			`
SELECT 1 AS ok
FROM profile_links
WHERE relation_type = 'owned_by'
  AND (end_date IS NULL OR trim(end_date) = '')
  AND (
    (from_profile_id = ? AND to_profile_id = ?)
    OR (from_profile_id = ? AND to_profile_id = ?)
  )
LIMIT 1
			`,
		)
		.get(firmA, firmB, firmB, firmA) as { ok?: number } | undefined;
	return Boolean(row?.ok);
}

function openOwnedByNeighbors(db: DatabaseSync, firmId: string): string[] {
	const rows = db
		.prepare(
			`
SELECT CASE WHEN from_profile_id = ? THEN to_profile_id ELSE from_profile_id END AS peer_id
FROM profile_links
WHERE relation_type = 'owned_by'
  AND (end_date IS NULL OR trim(end_date) = '')
  AND (from_profile_id = ? OR to_profile_id = ?)
			`,
		)
		.all(firmId, firmId, firmId) as Array<{ peer_id: string }>;
	return rows.map((r) => String(r.peer_id || '')).filter(Boolean);
}

/** BFS on open owned_by (undirected) — true if path length ≤ maxHops. */
function ownershipPathWithinHops(
	db: DatabaseSync,
	firmA: string,
	firmB: string,
	maxHops: number,
): boolean {
	if (firmA === firmB) return true;
	if (hasDirectOpenOwnedBy(db, firmA, firmB)) return true;
	const q: Array<{ id: string; dist: number }> = [{ id: firmA, dist: 0 }];
	const seen = new Set<string>([firmA]);
	while (q.length) {
		const cur = q.shift()!;
		if (cur.dist >= maxHops) continue;
		for (const id of openOwnedByNeighbors(db, cur.id)) {
			if (seen.has(id)) continue;
			if (id === firmB) return true;
			seen.add(id);
			q.push({ id, dist: cur.dist + 1 });
		}
	}
	return false;
}

/** Undirected open owned_by component of a firm (current corporate spine only). */
function collectOpenOwnershipComponent(db: DatabaseSync, seedId: string, maxNodes = 200): Set<string> {
	const out = new Set<string>();
	const focus = String(seedId || '').trim();
	if (!focus) return out;
	const q = [focus];
	out.add(focus);
	while (q.length && out.size < maxNodes) {
		const cur = q.shift()!;
		for (const id of openOwnedByNeighbors(db, cur)) {
			if (out.has(id)) continue;
			out.add(id);
			q.push(id);
			if (out.size >= maxNodes) break;
		}
	}
	return out;
}

/**
 * List GOVERNANCE_AND_LINEAGE bridge people for a firm Ownership / Group view.
 * Anchors under firms in the active ownership subgraph; targets may be outside it.
 */
export function listOwnershipBridgePeopleForFirm(
	firmId: string,
	ownershipFirmIds: Set<string> | string[],
	opts?: OwnershipBridgePersonOpts,
	dbOverride?: DatabaseSync,
): OwnershipBridgePerson[] {
	const focusId = String(firmId || '').trim();
	if (!focusId) return [];
	const db = dbOverride ?? getProfilesDb();
	const { minFirmDegree, maxFirmDegree, limit, ownershipNearHops } = resolveOpts(opts);
	const groupIds = ownershipFirmIds instanceof Set ? ownershipFirmIds : new Set(ownershipFirmIds);
	if (!groupIds.size) groupIds.add(focusId);
	// Current corporate spine only — ended owned_by kids still appear in the UI tree but are
	// not "already connected" for articulation (e.g. HGM ⇢ Holdings lineage via Chadha).
	const openComponentIds = collectOpenOwnershipComponent(db, focusId);

	// Candidate people: high-signal edge into any firm in the ownership group
	const ph = [...groupIds].map(() => '?').join(',');
	const candidatePeople = db
		.prepare(
			`
SELECT DISTINCT person_id FROM (
  SELECT pl.from_profile_id AS person_id
  FROM profile_links pl
  JOIN profiles pp ON pp.id = pl.from_profile_id AND pp.profile_type = 'person'
  WHERE pl.to_profile_id IN (${ph})
    AND pl.relation_type IN ('employed_by', 'affiliated_with', 'family_or_associate')
  UNION
  SELECT pl.to_profile_id AS person_id
  FROM profile_links pl
  JOIN profiles pp ON pp.id = pl.to_profile_id AND pp.profile_type = 'person'
  WHERE pl.from_profile_id IN (${ph})
    AND pl.relation_type IN ('affiliated_with', 'family_or_associate')
)
			`,
		)
		.all(...groupIds, ...groupIds) as Array<{ person_id: string }>;

	const out: OwnershipBridgePerson[] = [];
	const seenPair = new Set<string>();

	for (const { person_id: personId } of candidatePeople) {
		const edges = loadHighSignalFirmEdges(db, personId);
		if (edges.length < minFirmDegree || edges.length > maxFirmDegree) continue;

		const personRow = db
			.prepare(
				`
SELECT p.id, p.slug, p.name,
  (
    SELECT i.value FROM profile_identifiers i
    WHERE i.profile_id = p.id AND lower(i.scheme) = 'finra_crd'
    LIMIT 1
  ) AS crd
FROM profiles p WHERE p.id = ? AND p.profile_type = 'person'
				`,
			)
			.get(personId) as { id: string; slug: string; name: string; crd: string | null } | undefined;
		if (!personRow) continue;

		const inGroup = edges.filter((e) => groupIds.has(e.firmId));
		if (!inGroup.length) continue;

		for (const anchor of inGroup) {
			for (const target of edges) {
				if (target.firmId === anchor.firmId) continue;
				// Leave the *open* ownership component of the focused firm (true cut vertex).
				if (openComponentIds.has(target.firmId)) continue;

				const pairKey = [personId, anchor.firmId, target.firmId].join('|');
				const pairKeyRev = [personId, target.firmId, anchor.firmId].join('|');
				if (seenPair.has(pairKey) || seenPair.has(pairKeyRev)) continue;

				if (hasDirectOpenOwnedBy(db, anchor.firmId, target.firmId)) continue;
				if (ownershipPathWithinHops(db, anchor.firmId, target.firmId, ownershipNearHops)) continue;

				const concurrent = rangesOverlap(
					anchor.startDate,
					anchor.endDate,
					target.startDate,
					target.endDate,
				);
				const sequential = isSequentialLineage(
					anchor.startDate,
					anchor.endDate,
					anchor.roleLabel,
					target.startDate,
					target.endDate,
					target.roleLabel,
				);
				if (!concurrent && !sequential) continue;
				// Undated dual "Key executive" pairs always overlap under open-ended ranges —
				// require founder/control signal on at least one side for that case.
				if (concurrent && !sequential) {
					const undated =
						!String(anchor.startDate || '').trim() &&
						!String(anchor.endDate || '').trim() &&
						!String(target.startDate || '').trim() &&
						!String(target.endDate || '').trim();
					if (undated) {
						const founderish =
							/\bFOUNDER\b|\bSPONSOR\b|\bCEO\b|\bCHAIR|\bMANAGING[_\s-]?MEMBER\b|\bCONTROL\b/i.test(
								`${anchor.roleLabel || ''} ${target.roleLabel || ''}`,
							);
						if (!founderish) continue;
					}
				}

				seenPair.add(pairKey);
				out.push({
					person: endpoint(personRow),
					anchorFirmId: anchor.firmId,
					roleAtAnchor: classifyBridgeRole(anchor.roleLabel),
					roleLabelAtAnchor: anchor.roleLabel,
					targetFirm: endpoint({
						id: target.firmId,
						slug: target.firmSlug,
						name: target.firmName,
						crd: target.firmCrd,
					}),
					roleAtTarget: classifyBridgeRole(target.roleLabel),
					roleLabelAtTarget: target.roleLabel,
					bridgeKind: concurrent ? 'concurrent_interlock' : 'sequential_lineage',
					firmDegree: edges.length,
					edgeTier: 'GOVERNANCE_AND_LINEAGE',
				});
			}
		}
	}

	// Prefer focus-anchored, then targets outside the open component, then lower degree
	out.sort((a, b) => {
		const af = a.anchorFirmId === focusId ? 0 : 1;
		const bf = b.anchorFirmId === focusId ? 0 : 1;
		if (af !== bf) return af - bf;
		const ao = openComponentIds.has(a.targetFirm.id) ? 1 : 0;
		const bo = openComponentIds.has(b.targetFirm.id) ? 1 : 0;
		if (ao !== bo) return ao - bo;
		if (a.firmDegree !== b.firmDegree) return a.firmDegree - b.firmDegree;
		return a.person.name.localeCompare(b.person.name);
	});

	// One bridge row per person+anchor (best target)
	const deduped: OwnershipBridgePerson[] = [];
	const seenPersonAnchor = new Set<string>();
	for (const b of out) {
		const k = `${b.person.id}|${b.anchorFirmId}`;
		if (seenPersonAnchor.has(k)) continue;
		seenPersonAnchor.add(k);
		deduped.push(b);
		if (deduped.length >= limit) break;
	}
	return deduped;
}
