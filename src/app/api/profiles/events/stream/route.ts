import { NextRequest } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { getProfilesEventsDb } from '@/lib/research/profiles/eventsDb';
import {
	getLatestProfileEventId,
	listProfileEventsAfter,
	pruneProfileEvents,
} from '@/lib/research/profiles/profileEvents';
import {
	getLatestPipelineSpanSeq,
	listPipelineSpansAfter,
} from '@/lib/research/profiles/pipelineSpans';
import { getProfilesStagingDb } from '@/lib/research/profiles/stagingDb';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
/** Long-lived SSE; Next may still bound this — client reconnects with ?after= / ?spanAfter=. */
export const maxDuration = 300;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}
		const t = setTimeout(() => resolve(), ms);
		const onAbort = () => {
			clearTimeout(t);
			reject(new DOMException('Aborted', 'AbortError'));
		};
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

export async function GET(request: NextRequest) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	// Phase 2: outbox lives on profiles_events.sqlite (seeded once from SoR).
	getProfilesEventsDb();
	try {
		getProfilesStagingDb();
	} catch {
		/* staging optional for pure profile SSE */
	}

	const url = new URL(request.url);
	const afterRaw = url.searchParams.get('after');
	const spanAfterRaw = url.searchParams.get('spanAfter');
	const slugFilter = String(url.searchParams.get('slug') || '').trim() || null;
	const runIdFilter = String(url.searchParams.get('run_id') || url.searchParams.get('runId') || '').trim() || null;

	// Cold connect: start at latest so we do not replay the whole outbox.
	let cursor =
		afterRaw != null && afterRaw !== ''
			? Math.max(0, Math.floor(Number(afterRaw) || 0))
			: getLatestProfileEventId();
	let spanCursor =
		spanAfterRaw != null && spanAfterRaw !== ''
			? Math.max(0, Math.floor(Number(spanAfterRaw) || 0))
			: getLatestPipelineSpanSeq();

	const encoder = new TextEncoder();
	let lastPruneAt = 0;
	let lastPingAt = Date.now();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: string, data: unknown) => {
				controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
			};
			const ping = () => {
				controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
			};

			send('ready', {
				after: cursor,
				spanAfter: spanCursor,
				slug: slugFilter,
				runId: runIdFilter,
				ts: new Date().toISOString(),
			});

			try {
				while (!request.signal.aborted) {
					let emitted = false;

					const rows = listProfileEventsAfter(cursor, 100);
					if (rows.length > 0) {
						for (const row of rows) {
							cursor = row.eventId;
							if (slugFilter && String(row.entitySlug || '') !== slugFilter) continue;
							if (runIdFilter) continue; // run-scoped tabs skip profile-list noise
							send('profile', {
								eventId: row.eventId,
								slug: row.entitySlug,
								profileId: row.profileId,
								eventType: row.eventType,
								versionHash: row.versionHash,
								createdAt: row.createdAt,
							});
							emitted = true;
						}
					}

					try {
						const spans = listPipelineSpansAfter(spanCursor, 100, {
							slug: slugFilter,
							runId: runIdFilter,
						});
						for (const span of spans) {
							if (span.seq != null && span.seq > spanCursor) spanCursor = span.seq;
							send('pipeline', { span, seq: span.seq });
							emitted = true;
						}
					} catch {
						/* staging span poll best-effort */
					}

					if (!emitted) {
						const now = Date.now();
						if (now - lastPingAt >= 15_000) {
							ping();
							lastPingAt = now;
						}
						if (now - lastPruneAt >= 120_000) {
							lastPruneAt = now;
							try {
								pruneProfileEvents(50_000);
							} catch {
								/* ignore */
							}
						}
						await sleep(750, request.signal);
					}
				}
			} catch (err: unknown) {
				const name = err instanceof Error ? err.name : '';
				if (name !== 'AbortError') {
					try {
						send('error', { error: err instanceof Error ? err.message : String(err) });
					} catch {
						/* closed */
					}
				}
			} finally {
				try {
					controller.close();
				} catch {
					/* ignore */
				}
			}
		},
		cancel() {
			/* client disconnected */
		},
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-store, must-revalidate',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		},
	});
}
