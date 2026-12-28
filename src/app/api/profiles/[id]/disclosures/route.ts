import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	ingestFinraDisclosureEventsToTimeline,
	loadDisclosureEventsForTimeline,
	loadProfileFinraDisclosures,
} from '@/lib/research/finraDisclosures';
import { getProfilesDb } from '@/lib/research/profiles/db';
import { sha256Key } from '@/lib/research/profiles/normalize';
import { getProfile } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

// Per-process memo: profile+CRD -> fingerprint of the last overview ingested, so repeat views skip the PDF load and timeline upserts.
const ingestedFingerprints: Map<string, string> = ((globalThis as { __finraDisclosureIngested?: Map<string, string> })
	.__finraDisclosureIngested ??= new Map());

function overviewFingerprint(d: Awaited<ReturnType<typeof loadProfileFinraDisclosures>>): string {
	return sha256Key([
		JSON.stringify(d.events),
		d.eventsTotal ?? '',
		JSON.stringify(d.typeCounts),
		String(d.finraDisclosureFlag ?? ''),
	]);
}

function resolveCrd(
	profileType: string,
	metadata: Record<string, unknown> | null | undefined,
	identifiers: Array<{ scheme: string; value: string }> | null | undefined,
): string | null {
	const fromMeta = String(metadata?.finraCrd || '').trim();
	if (/^\d{1,10}$/.test(fromMeta)) return fromMeta;
	for (const id of identifiers || []) {
		if (String(id.scheme || '').toLowerCase() !== 'finra_crd') continue;
		const v = String(id.value || '').trim();
		if (/^\d{1,10}$/.test(v)) return v;
	}
	void profileType;
	return null;
}

export async function GET(request: Request, context: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id } = await context.params;
	const key = decodeURIComponent(String(id || '').trim());
	if (!key) {
		return NextResponse.json({ ok: false, error: 'Profile id or slug is required' }, { status: 400 });
	}

	const url = new URL(request.url);
	const forceRefresh = url.searchParams.get('force') === '1' || url.searchParams.get('refresh') === '1';
	const skipTimeline =
		url.searchParams.get('timeline') === '0' || url.searchParams.get('skipTimeline') === '1';

	try {
		const profile = getProfile(key);
		if (!profile) {
			return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
		}
		const profileType = profile.profileType;
		if (profileType !== 'person' && profileType !== 'firm') {
			return NextResponse.json(
				{ ok: true, found: false, skip: true, reason: 'not_person_or_firm', events: [], typeCounts: [] },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		const identifiers = getProfilesDb()
			.prepare(`SELECT scheme, value FROM profile_identifiers WHERE profile_id = ? AND scheme = 'finra_crd'`)
			.all(profile.id) as Array<{ scheme: string; value: string }>;
		const crd = resolveCrd(profileType, profile.metadata, identifiers);
		if (!crd) {
			return NextResponse.json(
				{ ok: true, found: false, skip: true, reason: 'no_crd', events: [], typeCounts: [] },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		const crdKind = profileType === 'firm' ? 'firm' : 'individual';
		const disclosures = await loadProfileFinraDisclosures({
			crd,
			crdKind,
			forceRefresh,
			cacheOnly: !forceRefresh,
		});

		let timeline: {
			added: number;
			updated: number;
			skippedUndated: number;
			clearedStubs: number;
			written: number;
		} | null = null;

		const shouldWriteTimeline =
			!skipTimeline &&
			disclosures.found &&
			(disclosures.events.length > 0 ||
				disclosures.finraDisclosureFlag === true ||
				disclosures.typeCounts.some((t) => t.count > 0));
		const memoKey = `${profile.id}|${crd}`;
		const fingerprint = shouldWriteTimeline ? overviewFingerprint(disclosures) : '';
		if (shouldWriteTimeline && !forceRefresh && ingestedFingerprints.get(memoKey) === fingerprint) {
			timeline = { added: 0, updated: 0, skippedUndated: 0, clearedStubs: 0, written: 0 };
		} else if (shouldWriteTimeline) {
			const timelineEvents = await loadDisclosureEventsForTimeline({
				crd,
				crdKind,
				overview: disclosures,
			});
			if (timelineEvents.length) {
				timeline = ingestFinraDisclosureEventsToTimeline({
					profileId: profile.id,
					crd,
					crdKind,
					profileName: profile.name,
					events: timelineEvents,
				});
			}
			ingestedFingerprints.set(memoKey, fingerprint);
		}

		return NextResponse.json(
			{ ...disclosures, timeline },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
