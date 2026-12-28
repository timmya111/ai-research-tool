import { after, NextResponse } from 'next/server';
import { runResearchAgent } from '@/lib/research/agent';
import { isCanvasSnapshot, type CanvasSnapshot } from '@/lib/research/canvasSnapshot';
import { applyKnobOverridesToProcessEnv } from '@/lib/research/dashboardKnobOverrides';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import { ingestChatPair, ingestFetchFromToolTrace } from '@/lib/research/knowledge/ingest';
import { ensureDefaultProject } from '@/lib/research/knowledge/projects';
import { RESEARCH_AUTO_MODEL } from '@/lib/research/orchestrator';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

function truthyFlag(value: unknown): boolean {
	if (value === true || value === 1) return true;
	const s = String(value ?? '')
		.trim()
		.toLowerCase();
	return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;
	applyKnobOverridesToProcessEnv();

	let body: Record<string, unknown> | null = null;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
	}

	const question = String(body?.question || body?.message || '').trim();
	if (!question) {
		return NextResponse.json({ error: 'question required' }, { status: 400 });
	}

	const model = String(body?.model || RESEARCH_AUTO_MODEL).trim() || RESEARCH_AUTO_MODEL;
	const history = Array.isArray(body?.history) ? body.history : [];
	const availableModels = Array.isArray(body?.availableModels)
		? body.availableModels.map((m: unknown) => String(m || '').trim()).filter(Boolean)
		: undefined;
	const aboutNodeGraph = Boolean(body?.aboutNodeGraph);
	const canvasSnapshot: CanvasSnapshot | null =
		aboutNodeGraph && isCanvasSnapshot(body?.canvasSnapshot) ? body.canvasSnapshot : null;

	let projectId = body?.projectId != null ? String(body.projectId).trim() : '';
	if (!projectId) {
		try {
			projectId = ensureDefaultProject().id;
		} catch {
			projectId = '';
		}
	}

	const persistChat = truthyFlag(body?.persistChat);
	const persistFetches = truthyFlag(body?.persistFetches);
	const ragAuto =
		body?.ragAuto === undefined ? undefined : truthyFlag(body.ragAuto);
	const knowledgeFocus = Array.isArray(body?.knowledgeFocus)
		? body.knowledgeFocus.map((title: unknown) => String(title || '').trim()).filter(Boolean).slice(0, 8)
		: undefined;
	const attachmentContext =
		body?.attachmentContext != null ? String(body.attachmentContext).trim().slice(0, 20_000) : '';
	const wantStream = truthyFlag(body?.stream);

	if (wantStream) {
		const encoder = new TextEncoder();
		const readable = new ReadableStream<Uint8Array>({
			async start(controller) {
				const send = (event: string, data: unknown) => {
					controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
				};
				try {
					const result = await runResearchAgent({
						question,
						model,
						history,
						availableModels,
						aboutNodeGraph,
						canvasSnapshot,
						projectId: null,
						ragAuto,
						knowledgeFocus,
						attachmentContext: attachmentContext || undefined,
						stream: true,
						onEvent: (ev) => send(ev.type, ev),
					});
					const resolvedProjectId =
						(result.knowledge && typeof result.knowledge === 'object'
							? String(result.knowledge.projectId || '').trim()
							: '') ||
						projectId ||
						null;
					const persistScheduled = Boolean(
						result.ok && resolvedProjectId && (persistChat || persistFetches),
					);
					if (persistScheduled && resolvedProjectId) {
						const trace = result.toolTrace;
						const answer = result.answer;
						const pid = resolvedProjectId;
						after(async () => {
							try {
								if (persistChat) {
									await ingestChatPair({
										projectId: pid,
										question,
										answer,
										toolTrace: trace,
									});
								}
								if (persistFetches) {
									await ingestFetchFromToolTrace(trace, { projectId: pid });
								}
							} catch (error: unknown) {
								console.error('[knowledge] deferred ingest failed', error);
							}
						});
					}
					// Slim done payload: full messages + fat toolTrace blow past SSE JSON.parse
					// on the client (silent catch → "empty stream" after content already streamed).
					const slimTrace = (Array.isArray(result.toolTrace) ? result.toolTrace : []).map((t) => {
						const res = t.result as Record<string, unknown> | undefined;
						if (res && typeof res === 'object' && Array.isArray(res.names)) {
							return {
								tool: t.tool,
								args: t.args,
								result: {
									ok: res.ok,
									mode: res.mode,
									total: res.total,
									returned: res.returned,
									truncated: res.truncated,
									nameMatchCount: res.nameMatchCount,
									relatedAlsoReturned: res.relatedAlsoReturned,
									names: res.names,
									profiles: Array.isArray(res.profiles) ? res.profiles.slice(0, 50) : undefined,
								},
							};
						}
						const raw = JSON.stringify(t.result ?? null);
						return {
							tool: t.tool,
							args: t.args,
							result:
								raw.length <= 6000
									? t.result
									: { _truncated: true, preview: raw.slice(0, 6000) },
						};
					});
					send('done', {
						ok: result.ok,
						model: result.model,
						answer: result.answer,
						route: result.route,
						canvas: result.canvas,
						toolTrace: slimTrace,
						knowledge: {
							...(result.knowledge && typeof result.knowledge === 'object' ? result.knowledge : {}),
							retrieved: result.knowledge?.retrieved ?? 0,
							projectId: resolvedProjectId,
							persistScheduled,
							persistChat: persistScheduled ? persistChat : false,
							persistFetches: persistScheduled ? persistFetches : false,
						},
					});
				} catch (err: unknown) {
					send('error', { error: err instanceof Error ? err.message : String(err) });
				} finally {
					controller.close();
				}
			},
		});
		return new Response(readable, {
			headers: {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-store, must-revalidate',
				Connection: 'keep-alive',
			},
		});
	}

	const result = await runResearchAgent({
		question,
		model,
		history,
		availableModels,
		aboutNodeGraph,
		canvasSnapshot,
		projectId: null,
		ragAuto,
		knowledgeFocus,
		attachmentContext: attachmentContext || undefined,
	});

	const resolvedProjectId =
		(result.knowledge && typeof result.knowledge === 'object'
			? String(result.knowledge.projectId || '').trim()
			: '') ||
		projectId ||
		null;
	const persistScheduled = Boolean(result.ok && resolvedProjectId && (persistChat || persistFetches));
	if (persistScheduled && resolvedProjectId) {
		const trace = result.toolTrace;
		const answer = result.answer;
		const pid = resolvedProjectId;
		after(async () => {
			try {
				if (persistChat) {
					await ingestChatPair({
						projectId: pid,
						question,
						answer,
						toolTrace: trace,
					});
				}
				if (persistFetches) {
					await ingestFetchFromToolTrace(trace, { projectId: pid });
				}
			} catch (error: unknown) {
				console.error('[knowledge] deferred ingest failed', error);
			}
		});
	}

	return NextResponse.json(
		{
			...result,
			knowledge: {
				...(result.knowledge && typeof result.knowledge === 'object' ? result.knowledge : {}),
				retrieved: result.knowledge?.retrieved ?? 0,
				projectId: resolvedProjectId,
				persistScheduled,
				persistChat: persistScheduled ? persistChat : false,
				persistFetches: persistScheduled ? persistFetches : false,
			},
		},
		{
			status: result.ok ? 200 : 500,
			headers: { 'Cache-Control': 'no-store' },
		},
	);
}
