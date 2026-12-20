import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import {
	listPipelineSpansForRun,
	type PipelineRunSummary,
} from '@/lib/research/profiles/pipelineSpans';
import { getProfilesStagingDb } from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Full span tree + job header for one run_id. */
export async function GET(
	request: Request,
	ctx: { params: Promise<{ runId: string }> },
) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		const { runId: raw } = await ctx.params;
		const runId = decodeURIComponent(String(raw || '').trim());
		if (!runId) {
			return NextResponse.json({ ok: false, error: 'runId required' }, { status: 400 });
		}

		const db = getProfilesStagingDb();
		const job = db
			.prepare(
				`SELECT id, kind, profile_id, entity_slug, status, step, error, metrics_json,
                started_at, finished_at, created_at, updated_at
         FROM job_runs WHERE id = ?`,
			)
			.get(runId) as Record<string, unknown> | undefined;

		const spans = listPipelineSpansForRun(runId);
		if (!job && spans.length === 0) {
			return NextResponse.json({ ok: false, error: 'run not found' }, { status: 404 });
		}

		let model: string | null = null;
		let metrics: Record<string, unknown> = {};
		if (job?.metrics_json) {
			try {
				metrics = JSON.parse(String(job.metrics_json)) as Record<string, unknown>;
				if (metrics.model != null) model = String(metrics.model);
			} catch {
				metrics = {};
			}
		}
		if (!model) {
			const withModel = [...spans].reverse().find((s) => s.model);
			model = withModel?.model || null;
		}

		const slug = String(job?.entity_slug || spans[0]?.slug || '');
		const run: PipelineRunSummary = {
			run_id: runId,
			slug,
			kind: String(job?.kind || 'pipeline'),
			status: String(job?.status || (spans.some((s) => s.status === 'running') ? 'running' : 'completed')),
			step: job?.step != null ? String(job.step) : null,
			model,
			started_at: job?.started_at != null ? String(job.started_at) : spans[0]?.started_at || null,
			finished_at: job?.finished_at != null ? String(job.finished_at) : null,
			updated_at: String(job?.updated_at || spans[spans.length - 1]?.updated_at || ''),
			span_count: spans.length,
			error_count: spans.filter((s) => s.status === 'error' || s.status === 'blocked').length,
			running_count: spans.filter((s) => s.status === 'running').length,
			profile_type: slug.includes(':') ? slug.split(':')[0] : null,
		};

		return NextResponse.json(
			{
				ok: true,
				run,
				spans,
				job: job
					? {
							id: job.id,
							kind: job.kind,
							profileId: job.profile_id,
							error: job.error,
							metrics,
						}
					: null,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
