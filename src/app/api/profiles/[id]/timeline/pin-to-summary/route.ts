import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	autoPromoteMatchedDeedsToSummary,
	pinTimelineEntryToSummary,
	refreshPinnedDeedClaims,
	unpinTimelineEntryFromSummary,
} from '@/lib/research/profiles/deedSummaryPins';
import { getProfile, touchProfilesForUserAction } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST — pin/unpin a timeline entry into Overview ## Timeline, or auto-promote
 * land_records whose counterparties match strong profiles.
 *
 * Body:
 *   { entryId, action?: 'pin' | 'unpin' }
 *   { action: 'auto_promote', limit?: number, dryRun?: boolean }
 *   { action: 'refresh_pins' } — rebuild Summary Timeline bullets with Legal + drop helper blurb
 */
export async function POST(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	const profile = getProfile(key);
	if (!profile) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ ok: false, error: 'JSON body required' }, { status: 400 });
	}

	const action = String(body.action || 'pin').trim().toLowerCase();

	try {
		if (action === 'refresh_pins') {
			const result = refreshPinnedDeedClaims(profile.id);
			if (result.ok && (result.rewritten > 0 || result.helperStripped)) {
				touchProfilesForUserAction([profile.id]);
			}
			return NextResponse.json({ ok: true, action, profileId: profile.id, ...result });
		}

		if (action === 'auto_promote') {
			const result = autoPromoteMatchedDeedsToSummary(profile.id, {
				limit: body.limit != null ? Number(body.limit) : undefined,
				dryRun: Boolean(body.dryRun),
			});
			if (!body.dryRun && result.pinned > 0) {
				touchProfilesForUserAction([profile.id]);
			}
			return NextResponse.json({ ok: true, action, profileId: profile.id, ...result });
		}

		const entryId = String(body.entryId || '').trim();
		if (!entryId) {
			return NextResponse.json({ ok: false, error: 'entryId is required' }, { status: 400 });
		}

		const result =
			action === 'unpin' ?
				unpinTimelineEntryFromSummary(profile.id, entryId)
			:	pinTimelineEntryToSummary(profile.id, entryId, { source: 'manual' });

		if (!result.ok) {
			return NextResponse.json({ ok: false, ...result }, { status: 400 });
		}
		if (result.changed) {
			touchProfilesForUserAction([profile.id]);
		}
		return NextResponse.json({ ok: true, action, profileId: profile.id, entryId, ...result });
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
