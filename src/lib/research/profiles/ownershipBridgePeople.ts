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
	// Preserve curated f/k/a annotations (e.g. EXECUTIVE_CHAIR (f/k/a CEO) · Apr 2026…)
	const fkA = r.match(
		/\b(EXECUTIVE[_\s-]?CHAIR(?:MAN)?|CEO|CHAIRMAN|FOUNDER|DIRECTOR|PRESIDENT)\b\s*\(\s*f\/k\/a\s+[^)]+\)/i,
	);
	if (fkA) {
		return fkA[0]
			.replace(/EXECUTIVE[_\s-]?CHAIR(?:MAN)?/i, 'EXECUTIVE_CHAIR')
			.replace(/\s+/g, ' ')
			.trim();
	}
	// Preserve short compound governance labels (e.g. CEO / DIRECTOR)
	const compound = r.split('·')[0]?.trim() || '';
	if (/^[A-Z][A-Z_\s\-/]{1,40}$/i.test(compound) && /\s\/\s/.test(compound)) {
		return compound
			.replace(/EXECUTIVE[_\s-]?CHAIR(?:MAN)?/gi, 'EXECUTIVE_CHAIR')
			.replace(/CHIEF EXECUTIVE OFFICER/gi, 'CEO')
			.replace(/\s+/g, ' ')
			.trim()
			.toUpperCase();
	}
	// Strip "(as Verizon CEO)"-style parentheticals so role text is not misclassified as CEO/CHAIR.
	const uCore = u.replace(/\([^)]*\bas\b[^)]*\)/gi, ' ');
	if (/\bFAMILY[_\s-]?PRINCIPAL\b/.test(uCore)) return 'FAMILY_PRINCIPAL';
	if (/\bFOUNDER(?:_OF)?\b|\bCO-FOUNDER\b|\bFOUNDING\b/.test(uCore)) return 'FOUNDER';
	if (/\bSPONSOR(?:_OF)?\b/.test(uCore)) return 'SPONSOR';
	if (/\bMANAGING[_\s-]?MEMBER(?:_OF)?\b/.test(uCore)) return 'MANAGING_MEMBER';
	if (/\bCONTROL[_\s-]?OWNER(?:_OF)?\b|\bCONTROL PERSON\b/.test(uCore)) return 'CONTROL_OWNER';
	if (/\bEXECUTIVE[_\s-]?CHAIR|\bCHAIRMAN\b|\bCHAIR\b/.test(uCore)) return 'EXECUTIVE_CHAIR';
	if (/\bCEO\b|\bCHIEF EXECUTIVE\b/.test(uCore)) return 'CEO';
	if (/\bDIRECTOR(?:_AT)?\b/.test(uCore)) return 'DIRECTOR';
	if (/\bFORMER[_\s-]?EXECUTIVE|\bEXECUTIVE(?:_AT)?\b|\bKEY EXECUTIVE\b/.test(uCore)) return 'EXECUTIVE';
	if (/\bled\s+creation\b/i.test(r)) {
		return r
			.replace(/\s*\([^)]*\bas\b[^)]*\)/gi, '')
			.split('·')[0]
			?.trim()
			.slice(0, 56) || 'LED_CREATION';
	}
	// Keep a short human label from the first clause
	return r.split('·')[0]?.trim().slice(0, 56) || 'GOVERNANCE';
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

/** Inactive / terminated / consolidated BD or OpCo — bridge tag uses legacy lineage. */
function isLegacyTerminatedFirm(db: DatabaseSync, firmId: string): boolean {
	const row = db
		.prepare(`SELECT status, metadata_json FROM profiles WHERE id = ?`)
		.get(firmId) as { status: string | null; metadata_json: string | null } | undefined;
	if (!row) return false;
	if (String(row.status || '').toLowerCase() === 'inactive') return true;
	let meta: Record<string, unknown> = {};
	try {
		meta = row.metadata_json ? (JSON.parse(String(row.metadata_json)) as Record<string, unknown>) : {};
	} catch {
		meta = {};
	}
	const ops = String(meta.operationalStatus || meta.operational_status || '')
		.trim()
		.toUpperCase();
	if (/INACTIVE|TERMINATED|MERGED|ABSORBED|DEREGISTERED|WITHDRAWN|CONSOLIDATED/.test(ops)) {
		return true;
	}
	const bc = String(meta.finraBcScope || '')
		.trim()
		.toUpperCase();
	if (bc === 'INACTIVE') return true;
	return false;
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

function resolveOpts(opts?: OwnershipBridgePersonOpts): {
	minFirmDegree: number;
	maxFirmDegree: number;
	limit: number;
	ownershipNearHops: number;
	focusSubtreeIds: Set<string> | null;
	ownershipDepthByFirmId: Map<string, number>;
	ownershipRootId: string | null;
} {
	const focusSubtreeIds =
		opts?.focusSubtreeIds == null ? null
		: opts.focusSubtreeIds instanceof Set ? opts.focusSubtreeIds
		: new Set(opts.focusSubtreeIds);
	const ownershipDepthByFirmId =
		opts?.ownershipDepthByFirmId instanceof Map ? opts.ownershipDepthByFirmId
		: opts?.ownershipDepthByFirmId ?
			new Map(Object.entries(opts.ownershipDepthByFirmId).map(([k, v]) => [k, Number(v)]))
		:	new Map<string, number>();
	return {
		minFirmDegree: Math.max(2, Number(opts?.minFirmDegree ?? MIN_FIRM_DEGREE) || MIN_FIRM_DEGREE),
		maxFirmDegree: Math.max(2, Number(opts?.maxFirmDegree ?? MAX_FIRM_DEGREE) || MAX_FIRM_DEGREE),
		limit: Math.max(1, Math.min(40, Number(opts?.limit ?? 12) || 12)),
		ownershipNearHops: Math.max(1, Math.min(4, Number(opts?.ownershipNearHops ?? OWNERSHIP_NEAR_HOPS) || OWNERSHIP_NEAR_HOPS)),
		focusSubtreeIds,
		ownershipDepthByFirmId,
		ownershipRootId: opts?.ownershipRootId ? String(opts.ownershipRootId) : null,
	};
}

/**
 * Prefer deeper OpCo anchors over ultimate-parent governance for the same legacy target.
 * Focus match is only a light tie-breaker so a BRC root view still anchors Bryant under
 * B. Riley Securities, Inc. rather than emitting a duplicate root PERSON BRIDGE leaf.
 */
function bridgeAnchorScore(
	b: OwnershipBridgePerson,
	focusId: string,
	depthByFirmId: Map<string, number>,
	rootId: string | null,
): number {
	let score = 0;
	const depth = depthByFirmId.get(b.anchorFirmId);
	if (depth != null && Number.isFinite(depth)) score += depth * 20;
	if (rootId && b.anchorFirmId === rootId) score -= 80;
	if (b.targetIsLegacy || b.bridgeKind === 'sequential_lineage') score += 10;
	if (b.anchorFirmId === focusId) score += 5;
	score -= b.firmDegree;
	return score;
}

/** Higher = more recent target tenure. Open (no end) ranks above closed; then end/start desc. */
function bridgeTargetRecencyKey(startDate?: string | null, endDate?: string | null): number {
	const toNum = (raw: string): number => {
		const t = String(raw || '').trim();
		if (!t) return 0;
		const iso = t.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/);
		if (iso) return Number(`${iso[1]}${iso[2] || '01'}${iso[3] || '01'}`);
		const my = t.match(/^(\d{2})-(\d{4})$/);
		if (my) return Number(`${my[2]}${my[1]}01`);
		return Number(t.replace(/-/g, '').slice(0, 8)) || 0;
	};
	const s = String(startDate || '').trim();
	const e = String(endDate || '').trim();
	if (!e) return 900_000_000 + (s ? toNum(s) : 0);
	return toNum(e);
}

type OwnershipTreeNode = { id: string; children?: OwnershipTreeNode[] };

/** Collect firm IDs in the Ownership / Group tree (root + descendants). */
export function collectOwnershipGroupFirmIds(group: {
	root: OwnershipTreeNode;
	subsidiaries: OwnershipTreeNode[];
}): Set<string> {
	const out = new Set<string>();
	const walk = (n: OwnershipTreeNode | null | undefined) => {
		if (!n?.id) return;
		out.add(n.id);
		for (const c of n.children || []) walk(c);
	};
	walk(group.root);
	for (const s of group.subsidiaries || []) walk(s);
	return out;
}

/**
 * Focus firm + its descendants in the Ownership / Group tree.
 * On a subsidiary HoldCo card, PERSON BRIDGE leaves should attach only inside this branch
 * (not duplicate top-level governance leaves under the ultimate parent for the same legacy target).
 */
export function collectFocusSubtreeFirmIds(
	group: {
		root: OwnershipTreeNode;
		subsidiaries: OwnershipTreeNode[];
		currentProfileId?: string;
	},
	focusId?: string,
): Set<string> {
	const focus = String(focusId || group.currentProfileId || '').trim();
	const all = collectOwnershipGroupFirmIds(group);
	if (!focus || !all.has(focus) || focus === group.root.id) return all;

	const find = (n: OwnershipTreeNode | null | undefined): OwnershipTreeNode | null => {
		if (!n?.id) return null;
		if (n.id === focus) return n;
		for (const c of n.children || []) {
			const hit = find(c);
			if (hit) return hit;
		}
		return null;
	};

	let node: OwnershipTreeNode | null = find(group.root);
	if (!node) {
		for (const s of group.subsidiaries || []) {
			node = find(s);
			if (node) break;
		}
	}
	if (!node) return all;

	const out = new Set<string>();
	const walk = (n: OwnershipTreeNode) => {
		out.add(n.id);
		for (const c of n.children || []) walk(c);
	};
	walk(node);
	return out;
}

/** Depth from ownership root (0 = root). Missing firms → -1. */
export function buildOwnershipDepthMap(group: {
	root: OwnershipTreeNode;
	subsidiaries: OwnershipTreeNode[];
}): Map<string, number> {
	const depth = new Map<string, number>();
	const walk = (n: OwnershipTreeNode | null | undefined, d: number) => {
		if (!n?.id) return;
		if (!depth.has(n.id) || (depth.get(n.id) as number) < d) depth.set(n.id, d);
		for (const c of n.children || []) walk(c, d + 1);
	};
	walk(group.root, 0);
	for (const s of group.subsidiaries || []) walk(s, 1);
	return depth;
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
  AND lower(coalesce(pl.status, '')) NOT IN ('archived', 'rejected')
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
  AND lower(coalesce(pl.status, '')) NOT IN ('archived', 'rejected')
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
	const {
		minFirmDegree,
		maxFirmDegree,
		limit,
		ownershipNearHops,
		focusSubtreeIds,
		ownershipDepthByFirmId,
		ownershipRootId,
	} = resolveOpts(opts);
	const groupIds = ownershipFirmIds instanceof Set ? ownershipFirmIds : new Set(ownershipFirmIds);
	if (!groupIds.size) groupIds.add(focusId);
	// Current corporate spine only — ended owned_by kids still appear in the UI tree but are
	// not "already connected" for articulation (e.g. HGM ⇢ Holdings lineage via Chadha).
	const openComponentIds = collectOpenOwnershipComponent(db, focusId);
	const subtreeIds = focusSubtreeIds && focusSubtreeIds.size ? focusSubtreeIds : groupIds;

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
    AND lower(coalesce(pl.status, '')) NOT IN ('archived', 'rejected')
  UNION
  SELECT pl.to_profile_id AS person_id
  FROM profile_links pl
  JOIN profiles pp ON pp.id = pl.to_profile_id AND pp.profile_type = 'person'
  WHERE pl.from_profile_id IN (${ph})
    AND pl.relation_type IN ('affiliated_with', 'family_or_associate')
    AND lower(coalesce(pl.status, '')) NOT IN ('archived', 'rejected')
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
				const targetLegacy = isLegacyTerminatedFirm(db, target.firmId);
				out.push({
					person: endpoint(personRow),
					anchorFirmId: anchor.firmId,
					roleAtAnchor: classifyBridgeRole(anchor.roleLabel),
					roleLabelAtAnchor: anchor.roleLabel,
					startDateAtAnchor: anchor.startDate,
					endDateAtAnchor: anchor.endDate,
					targetFirm: endpoint({
						id: target.firmId,
						slug: target.firmSlug,
						name: target.firmName,
						crd: target.firmCrd,
					}),
					roleAtTarget: classifyBridgeRole(target.roleLabel),
					roleLabelAtTarget: target.roleLabel,
					startDateAtTarget: target.startDate,
					endDateAtTarget: target.endDate,
					bridgeKind: concurrent ? 'concurrent_interlock' : 'sequential_lineage',
					targetIsLegacy: targetLegacy,
					firmDegree: edges.length,
					edgeTier: 'GOVERNANCE_AND_LINEAGE',
				});
			}
		}
	}

	// Prefer deeper OpCo / focus anchors over ultimate-parent for the same legacy target,
	// then focus-anchored, then targets outside the open component, then lower degree,
	// then newest target tenure first (open > closed; then end/start desc).
	out.sort((a, b) => {
		const as = bridgeAnchorScore(a, focusId, ownershipDepthByFirmId, ownershipRootId);
		const bs = bridgeAnchorScore(b, focusId, ownershipDepthByFirmId, ownershipRootId);
		if (as !== bs) return bs - as;
		const af = a.anchorFirmId === focusId ? 0 : 1;
		const bf = b.anchorFirmId === focusId ? 0 : 1;
		if (af !== bf) return af - bf;
		const ao = openComponentIds.has(a.targetFirm.id) ? 1 : 0;
		const bo = openComponentIds.has(b.targetFirm.id) ? 1 : 0;
		if (ao !== bo) return ao - bo;
		if (a.firmDegree !== b.firmDegree) return a.firmDegree - b.firmDegree;
		const pn = a.person.name.localeCompare(b.person.name);
		if (pn !== 0) return pn;
		const rk =
			bridgeTargetRecencyKey(b.startDateAtTarget, b.endDateAtTarget) -
			bridgeTargetRecencyKey(a.startDateAtTarget, a.endDateAtTarget);
		if (rk !== 0) return rk;
		return a.targetFirm.name.localeCompare(b.targetFirm.name);
	});

	// One bridge row per person+target (best anchor) — suppresses duplicate PERSON BRIDGE
	// leaves under BRC root and under OpCo that both ⇄ the same legacy firm.
	const bestByPersonTarget = new Map<string, OwnershipBridgePerson>();
	for (const b of out) {
		const k = `${b.person.id}|${b.targetFirm.id}`;
		if (!bestByPersonTarget.has(k)) bestByPersonTarget.set(k, b);
	}

	// Scope to the focal branch on subsidiary cards (focus + descendants only).
	const scoped = [...bestByPersonTarget.values()].filter((b) => subtreeIds.has(b.anchorFirmId));

	scoped.sort((a, b) => {
		// Group by person, then most recent → oldest target tenure within each PERSON BRIDGE
		// (do not let sequential_lineage anchor-score boost push Blackwater/Xe above current interlocks).
		const pn = a.person.name.localeCompare(b.person.name);
		if (pn !== 0) {
			const ar = bridgeTargetRecencyKey(a.startDateAtTarget, a.endDateAtTarget);
			const br = bridgeTargetRecencyKey(b.startDateAtTarget, b.endDateAtTarget);
			if (ar !== br) return br - ar;
			return pn;
		}
		const rk =
			bridgeTargetRecencyKey(b.startDateAtTarget, b.endDateAtTarget) -
			bridgeTargetRecencyKey(a.startDateAtTarget, a.endDateAtTarget);
		if (rk !== 0) return rk;
		const as = bridgeAnchorScore(a, focusId, ownershipDepthByFirmId, ownershipRootId);
		const bs = bridgeAnchorScore(b, focusId, ownershipDepthByFirmId, ownershipRootId);
		if (as !== bs) return bs - as;
		return a.targetFirm.name.localeCompare(b.targetFirm.name);
	});

	return scoped.slice(0, limit);
}
