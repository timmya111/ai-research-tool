import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalResearch } from '@/lib/research/guard';
import {
	flushOllamaVram,
	preloadOllamaModel,
	unloadOllamaModel,
	warmCoreOllamaStack,
} from '@/lib/research/ollama';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const execFileAsync = promisify(execFile);

type ControlBody = {
	action?: string;
	model?: string;
	embed?: boolean;
	keepAlive?: string | number;
};

async function runSystemctlUser(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await execFileAsync('systemctl', ['--user', ...args], {
			timeout: 30_000,
			env: process.env,
		});
		return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') };
	} catch (err: unknown) {
		const e = err as { stdout?: string; stderr?: string; message?: string };
		return {
			ok: false,
			stdout: String(e.stdout || ''),
			stderr: String(e.stderr || e.message || err),
		};
	}
}

/**
 * Local-only Ollama VRAM / daemon controls for the Architecture dashboard.
 * - warm_core: pin ornith + nomic-embed-text (keep_alive -1)
 * - flush: unload all resident models (keep_alive 0)
 * - unload_model / stop_model: unload one model (keep_alive 0)
 * - preload: touch one model
 * - stop_server: systemctl --user stop ollama-user.service
 * - start_server: systemctl --user start ollama-user.service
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
		if (action === 'unload_model' || action === 'stop_model' || action === 'unload' || action === 'pause_model') {
			const model = String(body.model || '').trim();
			if (!model) {
				return NextResponse.json({ ok: false, error: 'model required for unload_model' }, { status: 400 });
			}
			const result = await unloadOllamaModel(model, { embed: body.embed === true });
			return NextResponse.json(
				{ ok: result.ok, action: 'unload_model', model, result },
				{ status: result.ok ? 200 : 502, headers: { 'Cache-Control': 'no-store' } },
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
		if (action === 'stop_server' || action === 'stop_ollama' || action === 'kill_server') {
			const result = await runSystemctlUser(['stop', 'ollama-user.service']);
			return NextResponse.json(
				{
					ok: result.ok,
					action: 'stop_server',
					stdout: result.stdout.trim() || undefined,
					stderr: result.stderr.trim() || undefined,
				},
				{ status: result.ok ? 200 : 500, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		if (action === 'start_server' || action === 'start_ollama') {
			const result = await runSystemctlUser(['start', 'ollama-user.service']);
			return NextResponse.json(
				{
					ok: result.ok,
					action: 'start_server',
					stdout: result.stdout.trim() || undefined,
					stderr: result.stderr.trim() || undefined,
				},
				{ status: result.ok ? 200 : 500, headers: { 'Cache-Control': 'no-store' } },
			);
		}
		return NextResponse.json(
			{
				ok: false,
				error: 'action must be warm_core | flush | unload_model | preload | stop_server | start_server',
			},
			{ status: 400 },
		);
	} catch (err: unknown) {
		return NextResponse.json(
			{ ok: false, error: err instanceof Error ? err.message : String(err) },
			{ status: 500 },
		);
	}
}
