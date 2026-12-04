import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	acceptTimelineMilestoneCandidate,
	dismissTimelineMilestoneCandidate,
	ingestMatchedMilestone,
	listTimelineMilestoneCandidates,
	loadNotableProfilesForMatching,
	resolveCandidateProfiles,
	type MilestoneEvidence,
} from '@/lib/research/profiles/appendMatchedMilestones';
import { getProfile } from '@/lib/research/profiles/store';
import type { TimelineMilestoneCandidateStatus } from '@/lib/research/profiles/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const url = new URL(request.url);
	const statusRaw = String(url.searchParams.get('status') || 'proposed').trim();
	const status = (['proposed', 'accepted', 'dismissed', 'all'].includes(statusRaw)
		? statusRaw
		: 'proposed') as TimelineMilestoneCandidateStatus | 'all';
	const profileKey = url.searchParams.get('profileId') || undefined;
	let profileId: string | undefined;
	if (profileKey) {
		const p = getProfile(profileKey);
		profileId = p ? p.id : profileKey;
	}
	const limit = Number(url.searchParams.get('limit') || 50);
	const offset = Number(url.searchParams.get('offset') || 0);

	try {
		const res = listTimelineMilestoneCandidates({ status, profileId, limit, offset });
		return NextResponse.json(
			{ ok: true, ...res },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}

type TriageAction = {
	action: 'accept' | 'dismiss';
	id: string;
};

/**
 * POST body variants:
 * - { action: 'accept'|'dismiss', id }
 * - { actions: [{ action, id }, ...] }
 * - { ingest: true, evidence: MilestoneEvidence, notableLimit?: number }
 *   → resolve matches from evidenceText and append/propose
 */
export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
	}

	try {
		if (body.ingest === true) {
			const evidence = (body.evidence || {}) as MilestoneEvidence;
			if (!evidence?.title || !evidence?.sourceCorpus) {
				return NextResponse.json(
					{ ok: false, error: 'evidence.title and evidence.sourceCorpus required' },
					{ status: 400 },
				);
			}
			const notableLimit = Number(body.notableLimit || 2500);
			const notable = loadNotableProfilesForMatching(notableLimit);
			const hay = [
				evidence.title,
				evidence.summary || '',
				evidence.evidenceText || '',
			].join('\n');
			const matches = resolveCandidateProfiles(hay, notable);
			const dispositions = matches.slice(0, 12).map((m) => ingestMatchedMilestone(evidence, m));
			return NextResponse.json({
				ok: true,
				matchCount: matches.length,
				dispositions,
			});
		}

		const actions: TriageAction[] = Array.isArray(body.actions)
			? (body.actions as TriageAction[])
			: body.action && body.id
				? [{ action: String(body.action) as TriageAction['action'], id: String(body.id) }]
				: [];

		if (!actions.length) {
			return NextResponse.json(
				{ ok: false, error: 'Provide action+id, actions[], or ingest=true' },
				{ status: 400 },
			);
		}

		const results = [];
		for (const a of actions.slice(0, 100)) {
			const id = String(a.id || '').trim();
			const action = String(a.action || '').trim();
			if (!id || (action !== 'accept' && action !== 'dismiss')) {
				results.push({ id, ok: false, error: 'invalid_action' });
				continue;
			}
			if (action === 'accept') {
				results.push({ id, ...acceptTimelineMilestoneCandidate(id) });
			} else {
				results.push({ id, ...dismissTimelineMilestoneCandidate(id) });
			}
		}
		return NextResponse.json({ ok: true, results });
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
