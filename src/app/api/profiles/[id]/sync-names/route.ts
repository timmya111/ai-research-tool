import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { pushAlert } from '@/lib/research/notifications/store';
import {
	NAMES_SYNC_PHASE_COUNT,
	runAlignmentPass,
} from '@/lib/research/profiles/align';
import { recordSyncNamesPipelineReceipt } from '@/lib/research/profiles/pipelineSpans';
import { getProfileDetail } from '@/lib/research/profiles/store';
import {
	finishOllamaActivity,
	startOllamaActivity,
	updateOllamaActivity,
} from '@/lib/research/ollamaActivity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Per-profile Sync Names (automated): match this card's name/aliases against
 * identity + text already in profiles.sqlite. Strict by default; flags mistakes
 * (exact name + conflicting IDs / cross-type) into Alignment Triage + Notifications.
 */
export async function POST(request: Request, ctx: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { id: rawId } = await ctx.params;
	const idOrSlug = decodeURIComponent(String(rawId || '').trim());
	if (!idOrSlug) {
		return NextResponse.json({ ok: false, error: 'Missing profile id' }, { status: 400 });
	}

	const detail = getProfileDetail(idOrSlug);
	if (!detail?.profile?.id) {
		return NextResponse.json({ ok: false, error: 'Profile not found' }, { status: 404 });
	}

	let body: Record<string, unknown> = {};
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		/* empty body OK */
	}
	const namesStrict = body.namesStrict !== false;
	const quiet = body.quiet === true;

	const profileId = detail.profile.id;
	const label = detail.profile.slug || detail.profile.name || profileId;
	const activityId = quiet
		? null
		: startOllamaActivity({
				kind: 'profiles_sync',
				title: `Sync Names: ${String(detail.profile.name || label).slice(0, 64)}`,
				step: 'Name / alias collisions',
				stepNumber: 1,
				totalSteps: NAMES_SYNC_PHASE_COUNT,
				targetSlug: detail.profile.slug || null,
			});

	try {
		const alignment = await runAlignmentPass({
			namesOnly: true,
			namesStrict,
			focusProfileId: profileId,
			includeKnowledgeCrossMatch: false,
			cooperative: !quiet,
			onProgress:
				activityId ?
					(info) => {
						updateOllamaActivity(activityId, {
							step: info.step,
							stepNumber: info.stepNumber,
							totalSteps: info.totalSteps,
						});
					}
				:	undefined,
		});
		let receipt: ReturnType<typeof recordSyncNamesPipelineReceipt> | null = null;
		try {
			receipt = recordSyncNamesPipelineReceipt({
				scope: 'profile',
				slug: detail.profile.slug,
				name: detail.profile.name,
				label: `Sync Names · ${String(detail.profile.name || label).slice(0, 64)}`,
				alignment: alignment as unknown as Record<string, unknown>,
			});
		} catch {
			receipt = null;
		}

		const mistakes = Number(alignment.nameMistakeFlags || 0);
		const summaries = Array.isArray(alignment.mistakeSummaries)
			? alignment.mistakeSummaries.slice(0, 12)
			: [];
		if (mistakes > 0) {
			try {
				pushAlert({
					id: crypto.randomUUID(),
					ruleId: 'system:sync-names-mistakes',
					ruleTitle: 'Sync Names · mistake flags',
					firedAt: new Date().toISOString(),
					summary: `${mistakes} name mistake flag${mistakes === 1 ? '' : 's'} on ${detail.profile.name || label}`,
					evidence: summaries.map((detailLine, i) => ({
						conditionId: `mistake-${i}`,
						kind: 'event_tag' as const,
						matched: true,
						detail: String(detailLine),
					})),
					read: false,
					hrefs: [
						`/profiles/${String(detail.profile.slug || '').replace(/^([^:]+):/, '$1/')}`,
						'/profiles?view=alignments',
						'/notifications',
					],
					trigger: 'sync_names_mistakes',
				});
			} catch {
				/* best-effort */
			}
		} else if (receipt && Number(alignment.totalUpserted || 0) > 0) {
			try {
				pushAlert({
					id: crypto.randomUUID(),
					ruleId: 'system:sync-names',
					ruleTitle: 'Sync Names',
					firedAt: new Date().toISOString(),
					summary: receipt.summary,
					evidence: [
						{
							conditionId: 'sync-names-alias',
							kind: 'event_tag',
							matched: true,
							detail: `${Number(alignment.sameEntityAlias || 0)} same-entity alias`,
						},
						{
							conditionId: 'sync-names-text',
							kind: 'event_tag',
							matched: true,
							detail: `${Number(alignment.possibleMatchNameOnly || 0)} name/text matches`,
						},
					],
					read: false,
					hrefs: [
						`/profiles/${String(detail.profile.slug || '').replace(/^([^:]+):/, '$1/')}`,
						'/profiles/pipeline',
					],
					trigger: 'sync_names',
				});
			} catch {
				/* best-effort */
			}
		}

		return NextResponse.json(
			{
				ok: true,
				mode: 'names_only',
				profileId,
				slug: detail.profile.slug,
				name: detail.profile.name,
				alignment,
				receipt,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	} finally {
		if (activityId) finishOllamaActivity(activityId);
	}
}
