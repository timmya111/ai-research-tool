import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { ingestNotesBatch } from '@/lib/research/knowledge/ingest';
import { createProject, ensureDefaultProject, listProjectsLite } from '@/lib/research/knowledge/projects';
import {
	BRYAN_PROJECT_NAME,
	formatBryanFilingNote,
	type BryanFilingDetail,
} from '@/lib/monitors/bryanRealtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

function resolveProjectId(opts: { projectId?: string | null; projectName?: string | null }): string {
	if (opts.projectId && String(opts.projectId).trim()) return String(opts.projectId).trim();
	ensureDefaultProject();
	const wanted = (opts.projectName && String(opts.projectName).trim()) || BRYAN_PROJECT_NAME;
	const existing = listProjectsLite().find((p) => p.name.toLowerCase() === wanted.toLowerCase());
	if (existing) return existing.id;
	return createProject(wanted).id;
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	let body: Record<string, unknown> | null = null;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
	}

	const filings = Array.isArray(body?.filings) ? (body.filings as BryanFilingDetail[]) : [];
	if (!filings.length) {
		return NextResponse.json({ error: 'filings array required' }, { status: 400 });
	}

	try {
		const projectId = resolveProjectId({
			projectId: body?.projectId != null ? String(body.projectId) : null,
			projectName: body?.projectName != null ? String(body.projectName) : null,
		});
		const preErrors: Array<{ id?: string; error: string }> = [];
		const batchNotes: Array<{
			refId?: string;
			title: string;
			text: string;
			url: string | null;
			metadata: Record<string, unknown>;
		}> = [];

		for (const filing of filings) {
			if (!filing || typeof filing !== 'object' || !filing.href) {
				preErrors.push({ error: 'invalid filing' });
				continue;
			}
			const note = formatBryanFilingNote(filing);
			batchNotes.push({
				refId: filing.id != null ? String(filing.id) : note.url || undefined,
				title: note.title,
				text: note.text,
				url: note.url,
				metadata: {
					kind: 'okcr-filing',
					site: filing.site || null,
					recordId: filing.id,
					docType: filing.docType,
					instrument: filing.instrument,
					county: filing.county || null,
				},
			});
		}

		const skipEmbed =
			body?.skipEmbed === true ||
			body?.skipEmbed === '1' ||
			body?.skipEmbed === 1 ||
			String(process.env.RESEARCH_INGEST_SKIP_EMBED || '').trim() === '1';
		const batchRes = await ingestNotesBatch(projectId, batchNotes, { skipEmbed });
		const errors = [...preErrors, ...batchRes.errors];

		return NextResponse.json(
			{
				ok: true,
				projectId,
				saved: batchRes.saved.length,
				skipped: batchRes.skipped.length,
				skipEmbed,
				errors,
				ids: batchRes.saved,
			},
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
