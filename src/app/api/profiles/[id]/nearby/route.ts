import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	findNearbyProfilesForProfile,
	type NearbyMode,
} from '@/lib/research/profiles/nearby';
import { getProfile } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

// Candidate search full-scans profile_locations (leading-wildcard ZIP/house LIKE, ~350ms on 1.1M rows), so memo per profile version.
const NEARBY_TTL_MS = 10 * 60 * 1000;
const NEARBY_MAX_ENTRIES = 200;
type NearbyResult = ReturnType<typeof findNearbyProfilesForProfile>;
const nearbyMemo: Map<string, { at: number; result: NearbyResult }> = ((
	globalThis as { __profilesNearbyMemo?: Map<string, { at: number; result: NearbyResult }> }
).__profilesNearbyMemo ??= new Map());

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	const url = new URL(request.url);
	const modeRaw = (url.searchParams.get('mode') || 'nearby').trim();
	const mode: NearbyMode = modeRaw === 'same_building' ? 'same_building' : 'nearby';
	const limit = Number(url.searchParams.get('limit') || 40);

	try {
		const memoKey = `${profile.id}|${profile.updatedAt}|${mode}|${limit}`;
		const refresh = url.searchParams.get('refresh') === '1';
		const hit = refresh ? undefined : nearbyMemo.get(memoKey);
		let result: NearbyResult;
		if (hit && Date.now() - hit.at < NEARBY_TTL_MS) {
			result = hit.result;
		} else {
			result = findNearbyProfilesForProfile(profile.id, { mode, limit });
			nearbyMemo.delete(memoKey);
			nearbyMemo.set(memoKey, { at: Date.now(), result });
			while (nearbyMemo.size > NEARBY_MAX_ENTRIES) {
				const oldest = nearbyMemo.keys().next().value;
				if (oldest === undefined) break;
				nearbyMemo.delete(oldest);
			}
		}
		return NextResponse.json(
			{ ok: true, ...result },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
