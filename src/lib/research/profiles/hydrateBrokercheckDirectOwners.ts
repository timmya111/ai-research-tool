/**
 * Hydrate BrokerCheck Direct Owners & Executive Officers onto a firm profile:
 * upsert peer profiles + employed_by/business_tie with position, optionally
 * ingest Individual CRD dossiers and seed thin person summaries with position text.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
	ingestFirmDetailPayloadIntoDb,
	ingestIndividualFromVisualizer,
} from '@/lib/research/finraVisualizerMirror';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { loadBrokercheckDirectOwnersForFirm } from '@/lib/research/profiles/brokercheckDirectOwners';
import { getDataRootDir } from '@/lib/research/profiles/paths';
import { getProfile, updateProfileFields } from '@/lib/research/profiles/store';

export type HydrateBrokercheckDirectOwnersResult = {
	firmProfileId: string;
	firmCrd: string | null;
	firmName: string;
	ownersFromCache: number;
	ownersLinked: number;
	individualsHydrated: number;
	individualsSeeded: number;
	fromCache: boolean;
	note: string;
};

function resolveFirmCrd(firmProfileId: string): { crd: string | null; name: string; metadata: Record<string, unknown> } {
	const p = getProfile(firmProfileId);
	if (!p) return { crd: null, name: '', metadata: {} };
	const db = getProfilesDb();
	const idRow = db
		.prepare(
			`SELECT value FROM profile_identifiers WHERE profile_id = ? AND scheme = 'finra_crd' LIMIT 1`,
		)
		.get(firmProfileId) as { value?: string } | undefined;
	const crd =
		(idRow?.value && String(idRow.value).replace(/\D/g, '')) ||
		(p.metadata?.finraCrd != null ? String(p.metadata.finraCrd).replace(/\D/g, '') : '') ||
		null;
	return {
		crd: crd && /^\d{1,10}$/.test(crd) ? crd : null,
		name: p.name,
		metadata: (p.metadata || {}) as Record<string, unknown>,
	};
}

function readFirmDetailPayload(crd: string): {
	payload: Record<string, unknown>;
	sourceUrl: string;
	fetchedAt: string;
	fromCache: boolean;
} | null {
	const root = getDataRootDir();
	const candidates = [
		path.join(root, 'finra-visualizer', 'cache', 'firm_details', `${crd}.json`),
		path.join(root, 'brokercheck-reports', 'firm', `${crd}.json`),
	];
	type Snap = { fetchedAt?: string; sourceUrl?: string; payload?: Record<string, unknown> | null; found?: boolean };
	let best: { snap: Snap; path: string } | null = null;
	for (const filePath of candidates) {
		try {
			if (!fs.existsSync(filePath)) continue;
			const snap = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Snap;
			if (!snap?.payload || snap.found === false) continue;
			if (!Array.isArray((snap.payload as { directOwners?: unknown }).directOwners)) continue;
			if (!best || String(snap.fetchedAt || '') > String(best.snap.fetchedAt || '')) {
				best = { snap, path: filePath };
			}
		} catch {
			/* skip */
		}
	}
	if (!best?.snap.payload) return null;
	return {
		payload: best.snap.payload,
		sourceUrl: String(best.snap.sourceUrl || `local:${best.path}`),
		fetchedAt: String(best.snap.fetchedAt || new Date().toISOString()),
		fromCache: true,
	};
}

function findPersonByCrd(crd: string): { id: string; summary: string | null } | null {
	const db = getProfilesDb();
	const row = db
		.prepare(
			`SELECT p.id, p.summary FROM profile_identifiers pi
       JOIN profiles p ON p.id = pi.profile_id
       WHERE pi.scheme = 'finra_crd' AND pi.normalized_value = ? AND p.profile_type = 'person'
       LIMIT 1`,
		)
		.get(String(crd).replace(/\D/g, '')) as { id?: string; summary?: string | null } | undefined;
	if (!row?.id) return null;
	return { id: String(row.id), summary: row.summary != null ? String(row.summary) : null };
}

function findFirmByNameLoose(name: string): { id: string; summary: string | null } | null {
	const db = getProfilesDb();
	const norm = name
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, ' ')
		.trim();
	if (norm.length < 4) return null;
	const row = db
		.prepare(
			`SELECT id, summary FROM profiles
       WHERE profile_type = 'firm'
         AND upper(name) LIKE ?
       LIMIT 1`,
		)
		.get(`%${norm.split(/\s+/).slice(0, 4).join('%')}%`) as { id?: string; summary?: string | null } | undefined;
	if (!row?.id) return null;
	return { id: String(row.id), summary: row.summary != null ? String(row.summary) : null };
}

function seedThinOwnerSummary(
	ownerProfileId: string,
	position: string | null,
	firmName: string,
	ownerCrd: string | null,
): boolean {
	const p = getProfile(ownerProfileId);
	if (!p) return false;
	const summary = String(p.summary || '').trim();
	if (summary.length >= 40) return false;
	const pos = String(position || 'Direct Owner / Executive Officer').replace(/\s+/g, ' ').trim();
	// Firm peers: never seed "**OWNER** at X" as the Overview lead — that becomes the whole
	// firm card when dated_expressive upgrades keep the stub. Use affiliate prose instead.
	let next: string;
	if (p.profileType === 'firm') {
		// Make equity direction explicit so auto-research does not treat the filing BD as the HoldCo's parent.
		next = `${p.name} is a Form BD Schedule A organization owner of ${firmName} (${pos}). ${firmName} is owned by ${p.name} for Ownership / Group purposes.`;
	} else {
		const crdBit = ownerCrd ? `; Individual CRD# ${ownerCrd}` : '';
		next = `${p.name} — ${pos} at ${firmName} (FINRA Direct Owner / Executive Officer${crdBit}).`;
	}
	updateProfileFields(ownerProfileId, { summary: next });
	return true;
}

/**
 * Link Direct Owners from local firm BC cache and optionally hydrate Individual CRD peers.
 * Cache-only by default (no live FINRA fetch) so mega backfills stay local.
 */
export async function hydrateBrokercheckDirectOwnersForFirm(
	firmProfileId: string,
	opts?: {
		/** Ingest Individual CRD dossiers for person owners (default false — use seed summaries + link pass). */
		hydrateIndividuals?: boolean;
		/** Only seed/hydrate owners whose person summary is thin (default true). */
		thinOnly?: boolean;
		/** Max individual CRDs to ingest per firm call (default 40). */
		maxIndividuals?: number;
	},
): Promise<HydrateBrokercheckDirectOwnersResult> {
	const hydrateIndividuals = opts?.hydrateIndividuals === true;
	const thinOnly = opts?.thinOnly !== false;
	const maxIndividuals = Math.max(0, Math.min(80, Number(opts?.maxIndividuals ?? 40) || 40));

	const { crd, name: firmName } = resolveFirmCrd(firmProfileId);
	const empty = (note: string): HydrateBrokercheckDirectOwnersResult => ({
		firmProfileId,
		firmCrd: crd,
		firmName,
		ownersFromCache: 0,
		ownersLinked: 0,
		individualsHydrated: 0,
		individualsSeeded: 0,
		fromCache: false,
		note,
	});
	if (!crd) return empty('Firm has no finra_crd.');

	const ownersPreview = loadBrokercheckDirectOwnersForFirm({ finraCrd: crd }, []);
	const cached = readFirmDetailPayload(crd);
	if (!cached) {
		return {
			...empty(`No local firm BC cache for CRD ${crd}.`),
			ownersFromCache: ownersPreview.length,
		};
	}

	const linked = ingestFirmDetailPayloadIntoDb(
		crd,
		cached.payload,
		cached.sourceUrl,
		cached.fetchedAt,
		firmProfileId,
	);

	let individualsHydrated = 0;
	let individualsSeeded = 0;
	const owners = Array.isArray((cached.payload as { directOwners?: unknown[] }).directOwners)
		? ((cached.payload as { directOwners: Array<Record<string, unknown>> }).directOwners)
		: [];
	const displayFirmName = linked.firmName || firmName;

	const personOwners: Array<{ crd: string; position: string | null }> = [];
	for (const o of owners) {
		const ownerCrd = String(o.crdNumber ?? o.crd ?? '')
			.replace(/\D/g, '')
			.trim();
		if (!ownerCrd) continue;
		const position =
			String(o.position || o.title || '')
				.replace(/\s+/g, ' ')
				.trim() || null;
		personOwners.push({ crd: ownerCrd, position });
	}

	// Always seed thin person summaries with BC position text (fast; no network).
	for (const owner of personOwners) {
		const before = findPersonByCrd(owner.crd);
		if (!before) continue;
		if (thinOnly && String(before.summary || '').trim().length >= 40) continue;
		if (seedThinOwnerSummary(before.id, owner.position, displayFirmName, owner.crd)) {
			individualsSeeded += 1;
		}
	}

	// Optional Individual CRD dossier ingest (slow / network) — only for still-thin peers.
	if (hydrateIndividuals && maxIndividuals > 0) {
		let ingested = 0;
		for (const owner of personOwners) {
			if (ingested >= maxIndividuals) break;
			const before = findPersonByCrd(owner.crd);
			if (thinOnly && before && String(before.summary || '').trim().length >= 40) continue;
			try {
				const res = await ingestIndividualFromVisualizer(owner.crd, { forceRefresh: false });
				if (res.found && res.profileId) {
					individualsHydrated += 1;
					ingested += 1;
					if (seedThinOwnerSummary(res.profileId, owner.position, displayFirmName, owner.crd)) {
						individualsSeeded += 1;
					}
				}
			} catch {
				/* non-fatal */
			}
		}
	}

	// Corp / no-CRD owners: seed thin firm peer summaries when resolvable by name.
	for (const o of owners) {
		const ownerCrd = String(o.crdNumber ?? o.crd ?? '')
			.replace(/\D/g, '')
			.trim();
		if (ownerCrd) continue;
		const legalName = String(o.legalName || o.name || '')
			.replace(/\s+/g, ' ')
			.trim();
		const position =
			String(o.position || '')
				.replace(/\s+/g, ' ')
				.trim() || null;
		if (!legalName) continue;
		const peer = findFirmByNameLoose(legalName);
		if (!peer) continue;
		if (thinOnly && String(peer.summary || '').trim().length >= 40) continue;
		if (seedThinOwnerSummary(peer.id, position, displayFirmName, null)) {
			individualsSeeded += 1;
		}
	}

	return {
		firmProfileId,
		firmCrd: crd,
		firmName: displayFirmName,
		ownersFromCache: owners.length || ownersPreview.length,
		ownersLinked: linked.ownersLinked,
		individualsHydrated,
		individualsSeeded,
		fromCache: cached.fromCache,
		note: `Linked ${linked.ownersLinked} Direct Owners/officers from local BC cache; hydrated ${individualsHydrated} individuals; seeded ${individualsSeeded} thin summaries.`,
	};
}

/** List firm profile ids that have finra_crd and a local firm_details or brokercheck-reports cache. */
export function listFirmIdsWithBrokercheckDirectOwnerCache(
	limit = 50_000,
): Array<{ id: string; crd: string; name: string }> {
	const db = getProfilesDb();
	const root = getDataRootDir();
	const rows = db
		.prepare(
			`SELECT p.id, p.name, pi.normalized_value AS crd
       FROM profiles p
       JOIN profile_identifiers pi ON pi.profile_id = p.id AND pi.scheme = 'finra_crd'
       WHERE p.profile_type = 'firm'
       LIMIT ?`,
		)
		.all(Math.max(1, limit)) as Array<{ id: string; name: string; crd: string }>;

	const out: Array<{ id: string; crd: string; name: string }> = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const crd = String(r.crd || '').replace(/\D/g, '');
		if (!crd || seen.has(r.id)) continue;
		const has =
			fs.existsSync(path.join(root, 'finra-visualizer', 'cache', 'firm_details', `${crd}.json`)) ||
			fs.existsSync(path.join(root, 'brokercheck-reports', 'firm', `${crd}.json`));
		if (!has) continue;
		seen.add(r.id);
		out.push({ id: String(r.id), crd, name: String(r.name || '') });
	}
	return out;
}
