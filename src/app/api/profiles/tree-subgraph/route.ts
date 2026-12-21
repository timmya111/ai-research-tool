/**
 * Tree Studio subgraph: nodes + edges among a canvas of profile IDs.
 * GET ?ids=uuid,uuid  — edges only when both ends are in the set
 * GET ?root=slugOrId&seed=family — also expands 1-hop family_or_associate peers onto the canvas
 */
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { getProfile } from '@/lib/research/profiles/store';
import {
	TREE_STUDIO_RELATIONS,
	type TreeStudioEdge,
	type TreeStudioNode,
} from '@/lib/research/profiles/treeStudio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_IDS = 150;
const MAX_SEED_PEERS = 80;

function resolveIds(raw: string[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const key of raw) {
		const k = String(key || '').trim();
		if (!k) continue;
		const p = getProfile(k);
		if (!p?.id || seen.has(p.id)) continue;
		seen.add(p.id);
		out.push(p.id);
		if (out.length >= MAX_IDS) break;
	}
	return out;
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		const url = new URL(request.url);
		const idsParam = String(url.searchParams.get('ids') || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const rootKey = String(url.searchParams.get('root') || '').trim();
		const seed = String(url.searchParams.get('seed') || '').trim(); // family | all | ''

		let ids = resolveIds(idsParam);
		if (rootKey) {
			const root = getProfile(rootKey);
			if (root?.id && !ids.includes(root.id)) ids = [root.id, ...ids].slice(0, MAX_IDS);
		}

		const db = getProfilesDb();

		if (rootKey && (seed === 'family' || seed === 'all') && ids.length > 0) {
			const rootId = ids[0]!;
			const relFilter =
				seed === 'family' ?
					`AND pl.relation_type = 'family_or_associate'`
				:	`AND pl.relation_type IN (${TREE_STUDIO_RELATIONS.map((r) => `'${r}'`).join(',')})`;
			const peerRows = db
				.prepare(
					`SELECT CASE WHEN pl.from_profile_id = ? THEN pl.to_profile_id ELSE pl.from_profile_id END AS peer_id
           FROM profile_links pl
           WHERE (pl.from_profile_id = ? OR pl.to_profile_id = ?)
             AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded', 'rejected')
             ${relFilter}
           LIMIT ?`,
				)
				.all(rootId, rootId, rootId, MAX_SEED_PEERS) as Array<{ peer_id: string }>;
			const seen = new Set(ids);
			for (const row of peerRows) {
				const pid = String(row.peer_id || '');
				if (!pid || seen.has(pid)) continue;
				seen.add(pid);
				ids.push(pid);
				if (ids.length >= MAX_IDS) break;
			}
		}

		if (ids.length === 0) {
			return NextResponse.json(
				{ ok: true, nodes: [] as TreeStudioNode[], edges: [] as TreeStudioEdge[], rootId: null },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		const ph = ids.map(() => '?').join(',');
		const nodeRows = db
			.prepare(
				`SELECT id, slug, name, profile_type FROM profiles WHERE id IN (${ph})`,
			)
			.all(...ids) as Array<{
			id: string;
			slug: string;
			name: string;
			profile_type: string;
		}>;
		const nodes: TreeStudioNode[] = nodeRows.map((r) => ({
			id: String(r.id),
			slug: String(r.slug),
			name: String(r.name),
			profileType: String(r.profile_type),
		}));

		const relList = TREE_STUDIO_RELATIONS.map((r) => `'${r}'`).join(',');
		const edgeRows = db
			.prepare(
				`SELECT pl.id, pl.from_profile_id, pl.to_profile_id, pl.relation_type, pl.role_label,
              pl.start_date, pl.end_date, pl.status, pl.confidence
       FROM profile_links pl
       WHERE pl.from_profile_id IN (${ph})
         AND pl.to_profile_id IN (${ph})
         AND pl.relation_type IN (${relList})
         AND COALESCE(pl.status, '') NOT IN ('archived', 'superseded', 'rejected')
       ORDER BY pl.confidence DESC
       LIMIT 2000`,
			)
			.all(...ids, ...ids) as Array<Record<string, unknown>>;

		const edges: TreeStudioEdge[] = edgeRows.map((r) => ({
			id: String(r.id),
			fromId: String(r.from_profile_id),
			toId: String(r.to_profile_id),
			relationType: String(r.relation_type),
			roleLabel: r.role_label != null ? String(r.role_label) : null,
			startDate: r.start_date != null ? String(r.start_date) : null,
			endDate: r.end_date != null ? String(r.end_date) : null,
			status: r.status != null ? String(r.status) : null,
			confidence: r.confidence != null ? Number(r.confidence) : null,
		}));

		const rootId = rootKey ? getProfile(rootKey)?.id || ids[0] || null : ids[0] || null;

		return NextResponse.json(
			{ ok: true, nodes, edges, rootId, idCount: ids.length },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
