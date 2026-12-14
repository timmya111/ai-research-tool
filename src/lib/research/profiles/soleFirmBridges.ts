/**
 * Derived Sole Firm Bridge (articulation node) detector.
 *
 * A sole bridge is a person who is the *only* shared open registered_at /
 * employed_by link between two firms in the current dataset. This is never
 * written as owned_by and never invents a new ProfileRelationType.
 */
import type { DatabaseSync } from 'node:sqlite';
import { getProfilesDb } from '@/lib/research/profiles/db';
import type { SoleBridgeOpts, SoleFirmBridge, SoleFirmBridgeEndpoint } from '@/lib/research/profiles/types';

function bridgePairKey(idA: string, idB: string): string {
	return idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
}

function endpoint(row: {
	id: string;
	slug: string;
	name: string;
	crd: string | null;
}): SoleFirmBridgeEndpoint {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		crd: row.crd,
	};
}

function parseViaTypes(raw: string | null): Array<'registered_at' | 'employed_by'> {
	const out: Array<'registered_at' | 'employed_by'> = [];
	const seen = new Set<string>();
	for (const part of String(raw || '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)) {
		if (part !== 'registered_at' && part !== 'employed_by') continue;
		if (seen.has(part)) continue;
		seen.add(part);
		out.push(part);
	}
	return out.length ? out : ['registered_at'];
}

/** Earliest start / open-or-latest end on registered_at|employed_by links for person ↔ firmA|firmB. */
function bridgeTenure(
	db: DatabaseSync,
	personId: string,
	firmAId: string,
	firmBId: string,
): { validFrom: string | null; validTo: string | null } {
	const row = db
		.prepare(
			`
SELECT
  MIN(CASE WHEN start_date IS NOT NULL AND trim(start_date) != '' THEN start_date END) AS valid_from,
  CASE
    WHEN SUM(CASE WHEN end_date IS NULL OR trim(end_date) = '' THEN 1 ELSE 0 END) > 0 THEN NULL
    ELSE MAX(CASE WHEN end_date IS NOT NULL AND trim(end_date) != '' THEN end_date END)
  END AS valid_to
FROM profile_links
WHERE from_profile_id = ?
  AND to_profile_id IN (?, ?)
  AND relation_type IN ('registered_at', 'employed_by')
			`,
		)
		.get(personId, firmAId, firmBId) as { valid_from: string | null; valid_to: string | null } | undefined;
	return {
		validFrom: row?.valid_from ? String(row.valid_from).trim() || null : null,
		validTo: row?.valid_to ? String(row.valid_to).trim() || null : null,
	};
}

function resolveOpts(opts?: SoleBridgeOpts): Required<Pick<SoleBridgeOpts, 'maxFirmDegree' | 'requireFirmCrd' | 'limit'>> {
	return {
		maxFirmDegree: Math.max(1, Number(opts?.maxFirmDegree ?? 80) || 80),
		requireFirmCrd: opts?.requireFirmCrd !== false,
		limit: Math.max(1, Math.min(200, Number(opts?.limit ?? 25) || 25)),
	};
}

/** Count distinct people with open registered_at/employed_by to a firm. */
function firmOpenDegree(db: DatabaseSync, firmId: string): number {
	const row = db
		.prepare(
			`
SELECT COUNT(DISTINCT pl.from_profile_id) AS deg
FROM profile_links pl
JOIN profiles pp ON pp.id = pl.from_profile_id AND pp.profile_type = 'person'
WHERE pl.to_profile_id = ?
  AND pl.relation_type IN ('registered_at', 'employed_by')
  AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
			`,
		)
		.get(firmId) as { deg: number } | undefined;
	return Number(row?.deg || 0);
}

/** Count distinct people currently linked to both firms. */
function sharedOpenPersonCount(db: DatabaseSync, firmA: string, firmB: string): number {
	const row = db
		.prepare(
			`
SELECT COUNT(*) AS n FROM (
  SELECT pl1.from_profile_id AS person_id
  FROM profile_links pl1
  JOIN profiles pp ON pp.id = pl1.from_profile_id AND pp.profile_type = 'person'
  JOIN profile_links pl2 ON pl2.from_profile_id = pl1.from_profile_id
  WHERE pl1.to_profile_id = ?
    AND pl2.to_profile_id = ?
    AND pl1.relation_type IN ('registered_at', 'employed_by')
    AND pl2.relation_type IN ('registered_at', 'employed_by')
    AND (pl1.end_date IS NULL OR trim(pl1.end_date) = '')
    AND (pl2.end_date IS NULL OR trim(pl2.end_date) = '')
  GROUP BY pl1.from_profile_id
)
			`,
		)
		.get(firmA, firmB) as { n: number } | undefined;
	return Number(row?.n || 0);
}

type CandidatePersonRow = {
	person_id: string;
	person_slug: string;
	person_name: string;
	person_crd: string | null;
	other_firm_id: string;
	other_firm_slug: string;
	other_firm_name: string;
	other_firm_crd: string | null;
	via_types: string | null;
};

/**
 * List sole 1-node firm bridges that include this firm as one endpoint.
 * Scoped to people currently linked to the firm (does not scan the whole graph).
 */
export function listSoleBridgesForFirm(firmId: string, opts?: SoleBridgeOpts, db?: DatabaseSync): SoleFirmBridge[] {
	const id = String(firmId || '').trim();
	if (!id) return [];
	const { maxFirmDegree, requireFirmCrd, limit } = resolveOpts(opts);
	const database = db || getProfilesDb();

	const focusDeg = firmOpenDegree(database, id);
	if (focusDeg > maxFirmDegree) return [];

	const focusMeta = database
		.prepare(
			`
SELECT p.id, p.slug, p.name, pi.value AS crd
FROM profiles p
LEFT JOIN profile_identifiers pi ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
WHERE p.id = ? AND p.profile_type = 'firm'
			`,
		)
		.get(id) as { id: string; slug: string; name: string; crd: string | null } | undefined;
	if (!focusMeta) return [];
	if (requireFirmCrd && !focusMeta.crd) return [];

	// People open-linked here who have exactly two open firm endpoints.
	const candidates = database
		.prepare(
			`
WITH open_here AS (
  SELECT pl.from_profile_id AS person_id
  FROM profile_links pl
  JOIN profiles pp ON pp.id = pl.from_profile_id AND pp.profile_type = 'person'
  WHERE pl.to_profile_id = ?
    AND pl.relation_type IN ('registered_at', 'employed_by')
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
),
person_firms AS (
  SELECT pl.from_profile_id AS person_id, pl.to_profile_id AS firm_id, pl.relation_type
  FROM profile_links pl
  JOIN open_here o ON o.person_id = pl.from_profile_id
  JOIN profiles pf ON pf.id = pl.to_profile_id AND pf.profile_type = 'firm'
  WHERE pl.relation_type IN ('registered_at', 'employed_by')
    AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
),
two_firm AS (
  SELECT person_id FROM person_firms GROUP BY person_id HAVING COUNT(DISTINCT firm_id) = 2
)
SELECT
  p.id AS person_id,
  p.slug AS person_slug,
  p.name AS person_name,
  pi.value AS person_crd,
  other.id AS other_firm_id,
  other.slug AS other_firm_slug,
  other.name AS other_firm_name,
  oi.value AS other_firm_crd,
  (
    SELECT GROUP_CONCAT(DISTINCT pf2.relation_type)
    FROM person_firms pf2
    WHERE pf2.person_id = t.person_id
  ) AS via_types
FROM two_firm t
JOIN profiles p ON p.id = t.person_id
LEFT JOIN profile_identifiers pi ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
JOIN person_firms pf ON pf.person_id = t.person_id AND pf.firm_id != ?
JOIN profiles other ON other.id = pf.firm_id
LEFT JOIN profile_identifiers oi ON oi.profile_id = other.id AND oi.scheme = 'finra_crd'
GROUP BY t.person_id
ORDER BY p.name COLLATE NOCASE ASC
			`,
		)
		.all(id, id) as CandidatePersonRow[];

	const degreeCache = new Map<string, number>([[id, focusDeg]]);
	const soleCache = new Map<string, number>();
	const out: SoleFirmBridge[] = [];
	const seenPairPerson = new Set<string>();

	for (const c of candidates) {
		if (out.length >= limit) break;
		if (requireFirmCrd && !c.other_firm_crd) continue;

		let otherDeg = degreeCache.get(c.other_firm_id);
		if (otherDeg == null) {
			otherDeg = firmOpenDegree(database, c.other_firm_id);
			degreeCache.set(c.other_firm_id, otherDeg);
		}
		if (otherDeg > maxFirmDegree) continue;

		const pairKey = bridgePairKey(id, c.other_firm_id);
		let shared = soleCache.get(pairKey);
		if (shared == null) {
			shared = sharedOpenPersonCount(database, id, c.other_firm_id);
			soleCache.set(pairKey, shared);
		}
		if (shared !== 1) continue;

		const dedupe = `${pairKey}|${c.person_id}`;
		if (seenPairPerson.has(dedupe)) continue;
		seenPairPerson.add(dedupe);

		const firmA = endpoint({
			id: focusMeta.id,
			slug: focusMeta.slug,
			name: focusMeta.name,
			crd: focusMeta.crd,
		});
		const firmB = endpoint({
			id: c.other_firm_id,
			slug: c.other_firm_slug,
			name: c.other_firm_name,
			crd: c.other_firm_crd,
		});
		const [sortedA, sortedB] = firmA.id < firmB.id ? [firmA, firmB] : [firmB, firmA];
		const tenure = bridgeTenure(database, c.person_id, sortedA.id, sortedB.id);
		out.push({
			bridgePairKey: pairKey,
			bridgeNodeCount: 1,
			person: endpoint({
				id: c.person_id,
				slug: c.person_slug,
				name: c.person_name,
				crd: c.person_crd,
			}),
			firmA: sortedA,
			firmB: sortedB,
			viaRelationTypes: parseViaTypes(c.via_types),
			validFrom: tenure.validFrom,
			validTo: tenure.validTo,
		});
	}

	return out;
}

/**
 * List sole firm bridges for a person (usually 0–1). Person must have exactly
 * two open firm endpoints; the firm pair must have bridge_node_count = 1.
 */
export function listSoleBridgesForPerson(personId: string, opts?: SoleBridgeOpts, db?: DatabaseSync): SoleFirmBridge[] {
	const id = String(personId || '').trim();
	if (!id) return [];
	const { maxFirmDegree, requireFirmCrd, limit } = resolveOpts(opts);
	const database = db || getProfilesDb();

	const firmRows = database
		.prepare(
			`
SELECT
  pf.id AS firm_id,
  pf.slug AS firm_slug,
  pf.name AS firm_name,
  pi.value AS firm_crd,
  GROUP_CONCAT(DISTINCT pl.relation_type) AS via_types
FROM profile_links pl
JOIN profiles pf ON pf.id = pl.to_profile_id AND pf.profile_type = 'firm'
LEFT JOIN profile_identifiers pi ON pi.profile_id = pf.id AND pi.scheme = 'finra_crd'
WHERE pl.from_profile_id = ?
  AND pl.relation_type IN ('registered_at', 'employed_by')
  AND (pl.end_date IS NULL OR trim(pl.end_date) = '')
GROUP BY pf.id
ORDER BY pf.id ASC
			`,
		)
		.all(id) as Array<{
		firm_id: string;
		firm_slug: string;
		firm_name: string;
		firm_crd: string | null;
		via_types: string | null;
	}>;

	if (firmRows.length !== 2) return [];
	const [f0, f1] = firmRows;
	if (requireFirmCrd && (!f0.firm_crd || !f1.firm_crd)) return [];

	const deg0 = firmOpenDegree(database, f0.firm_id);
	const deg1 = firmOpenDegree(database, f1.firm_id);
	if (deg0 > maxFirmDegree || deg1 > maxFirmDegree) return [];

	const shared = sharedOpenPersonCount(database, f0.firm_id, f1.firm_id);
	if (shared !== 1) return [];

	const person = database
		.prepare(
			`
SELECT p.id, p.slug, p.name, pi.value AS crd
FROM profiles p
LEFT JOIN profile_identifiers pi ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
WHERE p.id = ?
			`,
		)
		.get(id) as { id: string; slug: string; name: string; crd: string | null } | undefined;
	if (!person) return [];

	const via = parseViaTypes([f0.via_types, f1.via_types].filter(Boolean).join(','));
	const a = endpoint({ id: f0.firm_id, slug: f0.firm_slug, name: f0.firm_name, crd: f0.firm_crd });
	const b = endpoint({ id: f1.firm_id, slug: f1.firm_slug, name: f1.firm_name, crd: f1.firm_crd });
	const [firmA, firmB] = a.id < b.id ? [a, b] : [b, a];
	const tenure = bridgeTenure(database, person.id, firmA.id, firmB.id);

	return [
		{
			bridgePairKey: bridgePairKey(a.id, b.id),
			bridgeNodeCount: 1,
			person: endpoint({
				id: person.id,
				slug: person.slug,
				name: person.name,
				crd: person.crd,
			}),
			firmA,
			firmB,
			viaRelationTypes: via,
			validFrom: tenure.validFrom,
			validTo: tenure.validTo,
		},
	].slice(0, limit);
}

/** Attach bridges for a person or firm profile; empty for other types. */
export function listSoleBridgesForProfile(
	profileId: string,
	profileType: string,
	opts?: SoleBridgeOpts,
	db?: DatabaseSync,
): SoleFirmBridge[] {
	if (profileType === 'person') return listSoleBridgesForPerson(profileId, opts, db);
	if (profileType === 'firm') return listSoleBridgesForFirm(profileId, opts, db);
	return [];
}

function crdBit(crd: string | null | undefined): string {
	const v = String(crd || '').trim();
	return v ? ` (CRD #${v})` : '';
}

function viaLabel(via: SoleFirmBridge['viaRelationTypes'] | undefined): string {
	const parts = (via || []).map((v) =>
		v === 'registered_at' ? 'Registered' : v === 'employed_by' ? 'Employed' : v,
	);
	return parts.length ? parts.join(' · ') : 'Career Overlap';
}

function tenureBit(b: SoleFirmBridge): string {
	const from = String(b.validFrom || '').trim();
	const to = String(b.validTo || '').trim();
	if (from && to) return `${from}–${to}`;
	if (from) return `${from}–present`;
	if (to) return `through ${to}`;
	return '';
}

/**
 * Plaintext Rep & Officer Bridges block for dossiers / Markdown export.
 * Compact origin → person → target path (Option 1); each firm appears once.
 */
export function formatSoleBridgeAscii(bridges: SoleFirmBridge[], focus: 'firm' | 'person', focusFirmId?: string): string {
	if (!bridges.length) return '';
	const n = bridges.length;
	const lines: string[] = [
		`Rep & Officer Bridges (${n}) · Career overlap only — not corporate ownership`,
	];

	if (focus === 'person') {
		bridges.forEach((b) => {
			const tenure = tenureBit(b);
			lines.push(
				`${b.firmA.name}${crdBit(b.firmA.crd)} ─── ${b.person.name}${crdBit(b.person.crd)} ───► ${b.firmB.name}${crdBit(b.firmB.crd)}`,
			);
			lines.push(
				`     [Sole Bridge · ${viaLabel(b.viaRelationTypes)}${tenure ? ` · ${tenure}` : ''}]`,
			);
		});
		return lines.join('\n');
	}

	bridges.forEach((b) => {
		const origin =
			focusFirmId && b.firmA.id === focusFirmId ? b.firmA
			: focusFirmId && b.firmB.id === focusFirmId ? b.firmB
			: b.firmA;
		const other = origin.id === b.firmA.id ? b.firmB : b.firmA;
		const tenure = tenureBit(b);
		lines.push(`${origin.name}${crdBit(origin.crd)} · Current`);
		lines.push(
			`  └─── ${b.person.name}${crdBit(b.person.crd)} ───► ${other.name}${crdBit(other.crd)}`,
		);
		lines.push(
			`       [Sole Bridge · ${viaLabel(b.viaRelationTypes)}${tenure ? ` · ${tenure}` : ''}]`,
		);
	});
	return lines.join('\n');
}
