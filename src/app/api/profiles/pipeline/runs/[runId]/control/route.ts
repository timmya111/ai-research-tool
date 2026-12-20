import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	dismissStagingJob,
	dismissStagingJobsForSlug,
	getProfilesStagingDb,
	requestCancelStagingJob,
	requestCancelStagingJobsForSlug,
} from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ runId: string }> };

/**
 * Pipeline telemetry controls for one run / its profile tab:
 * - stop: cancel this job (and optionally sibling running jobs on the same slug)
 * - dismiss: hide a finished run from the tab strip / left rail
 * - close: stop if still running, then dismiss the slug's tab
 */
export async function POST(request: Request, ctx: Ctx) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	const { runId: raw } = await ctx.params;
	const runId = decodeURIComponent(String(raw || '').trim());
	if (!runId) {
		return NextResponse.json({ ok: false, error: 'runId required' }, { status: 400 });
	}

	let body: { action?: string; scope?: string } = {};
	try {
		body = (await request.json()) as { action?: string; scope?: string };
	} catch {
		/* optional */
	}
	const action = String(body.action || '')
		.trim()
		.toLowerCase();
	const scope = String(body.scope || 'run')
		.trim()
		.toLowerCase();

	try {
		getProfilesStagingDb();
		const row = getProfilesStagingDb()
			.prepare(`SELECT id, entity_slug, status FROM job_runs WHERE id = ?`)
			.get(runId) as { id?: string; entity_slug?: string | null; status?: string } | undefined;
		if (!row?.id) {
			return NextResponse.json({ ok: false, error: 'run not found' }, { status: 404 });
		}
		const slug = row.entity_slug != null ? String(row.entity_slug) : null;

		if (action === 'stop') {
			if (scope === 'slug' && slug) {
				const hit = requestCancelStagingJobsForSlug(slug);
				return NextResponse.json(
					{ ok: true, action: 'stop', scope: 'slug', slug, ...hit },
					{ headers: { 'Cache-Control': 'no-store' } },
				);
			}
			const hit = requestCancelStagingJob(runId);
			return NextResponse.json(
				{ ok: true, action: 'stop', scope: 'run', ...hit },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'dismiss') {
			if (scope === 'slug' && slug) {
				const hit = dismissStagingJobsForSlug(slug);
				return NextResponse.json(
					{ ok: true, action: 'dismiss', scope: 'slug', slug, ...hit },
					{ headers: { 'Cache-Control': 'no-store' } },
				);
			}
			const hit = dismissStagingJob(runId);
			return NextResponse.json(
				{ ok: true, action: 'dismiss', scope: 'run', ...hit },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'close') {
			const cancelled = slug
				? requestCancelStagingJobsForSlug(slug)
				: { ok: true, cancelled: requestCancelStagingJob(runId).ok ? [runId] : [] };
			const dismissed = slug
				? dismissStagingJobsForSlug(slug)
				: dismissStagingJob(runId);
			// Also dismiss the just-cancelled jobs so the tab disappears immediately.
			const justCancelled = 'cancelled' in cancelled ? cancelled.cancelled : [];
			for (const id of justCancelled) {
				dismissStagingJob(id);
			}
			return NextResponse.json(
				{
					ok: true,
					action: 'close',
					slug,
					cancelled: justCancelled,
					dismissed: 'dismissed' in dismissed ? dismissed.dismissed : [runId],
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		return NextResponse.json(
			{ ok: false, error: 'action must be stop | dismiss | close' },
			{ status: 400 },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
