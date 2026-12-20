import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { pushAlert } from '@/lib/research/notifications/store';
import { recordSyncNamesPipelineReceipt } from '@/lib/research/profiles/pipelineSpans';
import { getProfileStats } from '@/lib/research/profiles/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

function projectRoot(): string {
	return process.cwd();
}

/**
 * Run Sync & Align in a child process so the Next event loop stays free to serve
 * `/api/ollama/activity` while corpora/alignment work runs.
 */
function runProfilesSyncChild(args: string[]): Promise<{
	ok: boolean;
	code: number | null;
	stdout: string;
	stderr: string;
}> {
	const script = path.join(projectRoot(), 'scripts', 'profiles-backfill.mjs');
	const nodeBin = process.execPath;
	const childEnv = {
		...process.env,
		// Align pass can exceed the Next dev heap (1.5GiB); give the worker more room.
		NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=8192']
			.filter(Boolean)
			.join(' ')
			.replace(/--max-old-space-size=\d+/g, '')
			.concat(' --max-old-space-size=8192')
			.trim(),
	};

	return new Promise((resolve) => {
		// Node 22+ strips types; this repo already runs `profiles-backfill.mjs` against `.ts` sources.
		const child = spawn(nodeBin, [script, ...args], {
			cwd: projectRoot(),
			env: childEnv,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
			if (stdout.length > 2_000_000) stdout = stdout.slice(-1_000_000);
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
			if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000);
		});
		child.on('error', (err) => {
			resolve({
				ok: false,
				code: null,
				stdout,
				stderr: `${stderr}\n${err instanceof Error ? err.message : String(err)}`.trim(),
			});
		});
		child.on('close', (code) => {
			resolve({ ok: code === 0, code, stdout, stderr });
		});
	});
}

function parseLastJsonLine(stdout: string, prefix: string): unknown | null {
	const lines = stdout.split('\n');
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		const line = lines[i]?.trim();
		if (!line?.startsWith(prefix)) continue;
		const raw = line.slice(prefix.length).trim();
		try {
			return JSON.parse(raw);
		} catch {
			return null;
		}
	}
	return null;
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* allow empty POST body */
		}
		const mode = String(body.mode || 'full'); // 'names_only' | 'full' | 'align_only'
		const includeKnowledgeCrossMatch = body.includeKnowledgeCrossMatch !== false;
		const activityTitleOverride = String(body.activityTitle || '').trim();
		const namesLoose = body.namesStrict === false;

		const args = ['--report-activity'];
		if (!includeKnowledgeCrossMatch) args.push('--no-knowledge');
		if (mode === 'names_only' || mode === 'sync_names') {
			args.push(
				'--align-only',
				'--names-only',
				'--activity-title',
				activityTitleOverride || 'Nightly Sync Names',
			);
			if (namesLoose) args.push('--names-loose');
		} else if (mode === 'align_only') {
			args.push(
				'--align-only',
				'--activity-title',
				activityTitleOverride || 'Recompute Alignments',
			);
		} else {
			// Gear Sync All Names → full corpus ingest + complete alignment.
			args.push(
				'--activity-title',
				activityTitleOverride || 'Sync All Names',
			);
		}

		const result = await runProfilesSyncChild(args);
		if (!result.ok) {
			const stderrUseful = result.stderr
				.split('\n')
				.filter((line) => !/MODULE_TYPELESS_PACKAGE_JSON|Reparsing as ES module|trace-warnings/i.test(line))
				.join('\n')
				.trim();
			const message =
				stderrUseful ||
				result.stdout.trim() ||
				`Sync worker exited with code ${result.code ?? 'unknown'}`;
			return NextResponse.json(
				{ ok: false, error: message.slice(0, 4000) },
				{ status: 500 },
			);
		}

		const stats = getProfileStats();
		if (mode === 'align_only' || mode === 'names_only' || mode === 'sync_names') {
			const alignment = parseLastJsonLine(result.stdout, '[profiles:align]');
			const namesOnly = mode === 'names_only' || mode === 'sync_names';
			let receipt: ReturnType<typeof recordSyncNamesPipelineReceipt> | null = null;
			if (namesOnly && alignment && typeof alignment === 'object') {
				const namesLabel = activityTitleOverride || 'Nightly Sync Names';
				const a = alignment as Record<string, unknown>;
				const mistakes = Number(a.nameMistakeFlags || 0);
				try {
					receipt = recordSyncNamesPipelineReceipt({
						scope: 'all',
						label: namesLabel,
						alignment: a,
					});
					const summaries = Array.isArray(a.mistakeSummaries)
						? (a.mistakeSummaries as unknown[]).map(String).slice(0, 12)
						: [];
					if (mistakes > 0) {
						pushAlert({
							id: crypto.randomUUID(),
							ruleId: 'system:sync-names-mistakes',
							ruleTitle: `${namesLabel} · mistake flags`,
							firedAt: new Date().toISOString(),
							summary: `${mistakes} name mistake flag${mistakes === 1 ? '' : 's'} — ${receipt.summary}`,
							evidence: [
								...summaries.map((detailLine, i) => ({
									conditionId: `mistake-${i}`,
									kind: 'event_tag' as const,
									matched: true,
									detail: detailLine,
								})),
								{
									conditionId: 'sync-names-total',
									kind: 'event_tag' as const,
									matched: true,
									detail: `${Number(a.totalUpserted || 0)} total candidates`,
								},
							],
							read: false,
							hrefs: ['/profiles?view=alignments', '/profiles/pipeline', '/notifications'],
							trigger: 'sync_names_mistakes',
						});
					} else {
						pushAlert({
							id: crypto.randomUUID(),
							ruleId: 'system:sync-names-nightly',
							ruleTitle: namesLabel,
							firedAt: new Date().toISOString(),
							summary: receipt.summary,
							evidence: [
								{
									conditionId: 'sync-names-alias',
									kind: 'event_tag',
									matched: true,
									detail: `${Number(a.sameEntityAlias || 0)} same-entity alias`,
								},
								{
									conditionId: 'sync-names-text',
									kind: 'event_tag',
									matched: true,
									detail: `${Number(a.possibleMatchNameOnly || 0)} name/text matches`,
								},
								{
									conditionId: 'sync-names-total',
									kind: 'event_tag',
									matched: true,
									detail: `${Number(a.totalUpserted || 0)} total candidates`,
								},
							],
							read: false,
							hrefs: ['/profiles/pipeline', '/notifications'],
							trigger: 'sync_names_nightly',
						});
					}
				} catch {
					receipt = null;
				}
			}
			return NextResponse.json(
				{
					ok: true,
					mode: namesOnly ? 'names_only' : mode,
					alignment,
					stats,
					receipt,
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		const report = parseLastJsonLine(result.stdout, '[profiles:backfill]');
		return NextResponse.json(
			{ ok: true, mode: 'full', report, stats },
			{ headers: { 'Cache-Control': 'no-store' } },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
