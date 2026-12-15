import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	flushOllamaVram,
	preloadOllamaModel,
	warmCoreOllamaStack,
} from '@/lib/research/ollama';
import { stopAllOllamaWork } from '@/lib/research/ollamaActivity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type ControlBody = {
	action?: string;
	model?: string;
	embed?: boolean;
	keepAlive?: string | number;
};

/**
 * Local-only Ollama controls for the Architecture dashboard + status strip.
 * - warm_core: pin ornith + nomic-embed-text (keep_alive -1)
 * - flush: unload all resident models (keep_alive 0)
 * - preload: touch one model
 * - stop_all / stop: clear in-app tasks and stop alive Ollama workers (fill-all included)
 */
export async function POST(request: Request) {
	const blocked = rejectUnlessLocalResearch(request);
	if (blocked) return blocked;

	let body: ControlBody = {};
	try {
		body = (await request.json()) as ControlBody;
	} catch {
		return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
	}

	const action = String(body.action || '')
		.trim()
		.toLowerCase();

	try {
		if (action === 'warm_core' || action === 'warm' || action === 'hydrate') {
			const result = await warmCoreOllamaStack();
			return NextResponse.json(
				{ ok: result.ok, action: 'warm_core', results: result.results },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (action === 'flush' || action === 'flush_vram') {
			const result = await flushOllamaVram();
			return NextResponse.json(
				{ ok: result.ok, action: 'flush', flushed: result.flushed, errors: result.errors },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (action === 'preload') {
			const model = String(body.model || '').trim();
			if (!model) {
				return NextResponse.json({ ok: false, error: 'model required for preload' }, { status: 400 });
			}
			const result = await preloadOllamaModel(model, {
				keepAlive: body.keepAlive,
				embed: body.embed === true,
			});
			return NextResponse.json(
				{ ok: result.ok, action: 'preload', result },
				{ status: result.ok ? 200 : 502, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (action === 'stop_all' || action === 'stop') {
			const result = stopAllOllamaWork();
			return NextResponse.json(
				{ ...result, action: 'stop_all' },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}
		return NextResponse.json(
			{ ok: false, error: 'action must be warm_core | flush | preload | stop_all' },
			{ status: 400 },
		);
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
