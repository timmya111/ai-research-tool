import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { rejectUnlessLocalKnowledge } from '@/lib/research/knowledge/guard';
import { clearResearchStopLatch } from '@/lib/research/ollamaActivity';
import { finishOllamaActivity } from '@/lib/research/ollamaActivityStore';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const ACTIVITY_ID = 'research-fill-all';

function projectRoot(): string {
	return process.cwd();
}

function lrbtDir(): string {
	return (
		process.env.LRBT ||
		path.join(os.homedir(), '.grok/long-running-background-tasks')
	);
}

function paths() {
	const lrbt = lrbtDir();
	return {
		lrbt,
		script: path.join(projectRoot(), 'scripts', 'research-fill-all.mjs'),
		pidfile: path.join(lrbt, 'research_fill_all.pid'),
		stop: path.join(lrbt, 'research_fill_all.STOP'),
		paused: path.join(lrbt, 'research_fill_all.PAUSED'),
		state: path.join(lrbt, 'research_fill_all.state.json'),
		log: path.join(lrbt, 'research_fill_all.log'),
		excludeSlugs: path.join(lrbt, 'research_fill_all.exclude-slugs.json'),
		onlySlugs: path.join(lrbt, 'research_fill_all.only-slugs.json'),
		ollamaMon: path.join(os.tmpdir(), 'ai-research-ollama-monitors', 'research-fill-all-ollama.json'),
	};
}

function readJson(file: string): Record<string, unknown> | null {
	try {
		if (!fs.existsSync(file)) return null;
		return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
	} catch {
		return null;
	}
}

function pidAlive(pid: number): boolean {
	if (!Number.isFinite(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function runningPid(): number | null {
	const p = paths();
	try {
		const raw = fs.readFileSync(p.pidfile, 'utf8').trim();
		const pid = Number(raw);
		if (pidAlive(pid)) return pid;
	} catch {
		/* ignore */
	}
	const st = readJson(p.state);
	const pid = typeof st?.pid === 'number' ? st.pid : Number(st?.pid);
	if (pidAlive(pid)) return pid;
	const mon = readJson(p.ollamaMon);
	const monPid = typeof mon?.pid === 'number' ? mon.pid : Number(mon?.pid);
	if (pidAlive(monPid)) return monPid;
	return null;
}

function statusPayload() {
	const p = paths();
	const pid = runningPid();
	const state = readJson(p.state) || {};
	const mon = readJson(p.ollamaMon) || {};
	const fileState = String(state.state || mon.state || 'idle');
	const paused = fs.existsSync(p.paused) || state.pauseRequested === true;
	let liveState = fileState;
	if (pid != null) liveState = paused ? 'paused' : 'running';
	else if (fileState === 'running') liveState = 'stopped';
	const stopFile = fs.existsSync(p.stop);
	const stopRequested = state.stopRequested === true || stopFile;
	return {
		ok: true,
		running: pid != null,
		paused: pid != null && paused,
		pid,
		state: liveState,
		lastSlug: state.lastSlug || mon.currentItem || null,
		done: Number(state.done ?? mon.enrichedTotal ?? 0) || 0,
		filled: Number(state.filled ?? mon.filled ?? 0) || 0,
		errors: Number(state.errors ?? mon.errors ?? 0) || 0,
		loops: Number(state.loops ?? 0) || 0,
		runStartedAt: state.runStartedAt || mon.runStartedAt || null,
		updatedAt: state.updatedAt || mon.updatedAt || null,
		currentStep: mon.currentStep || state.lastReason || null,
		scopeType: state.scopeType || mon.scopeType || null,
		scopeLabel: state.scopeLabel || mon.scopeLabel || null,
		priorityPhase: state.priorityPhase || mon.priorityPhase || null,
		/** Intentional user Stop (STOP file / stopRequested). Babysitters must not auto-restart. */
		stopRequested,
		userStopped: stopRequested && liveState !== 'running',
	};
}

function pauseWorker(): { ok: boolean; paused?: boolean; error?: string } {
	const p = paths();
	const pid = runningPid();
	if (pid == null) return { ok: false, error: 'not running' };
	try {
		fs.mkdirSync(p.lrbt, { recursive: true });
		fs.writeFileSync(p.paused, new Date().toISOString());
		const prev = readJson(p.state) || {};
		fs.writeFileSync(
			p.state,
			JSON.stringify(
				{ ...prev, pauseRequested: true, state: 'paused', updatedAt: new Date().toISOString() },
				null,
				2,
			),
		);
		return { ok: true, paused: true };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
}

function resumeWorker(): { ok: boolean; resumed?: boolean; error?: string } {
	const p = paths();
	try {
		if (fs.existsSync(p.paused)) fs.unlinkSync(p.paused);
		const prev = readJson(p.state) || {};
		fs.writeFileSync(
			p.state,
			JSON.stringify(
				{
					...prev,
					pauseRequested: false,
					state: runningPid() != null ? 'running' : prev.state || 'stopped',
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
		return { ok: true, resumed: true };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
}

function startWorker(extraArgs: string[] = []): { ok: boolean; error?: string; pid?: number } {
	const p = paths();
	if (!fs.existsSync(p.script)) {
		return { ok: false, error: `Worker script missing: ${p.script}` };
	}
	const existing = runningPid();
	if (existing != null) {
		return { ok: true, pid: existing, error: 'already running' };
	}

	fs.mkdirSync(p.lrbt, { recursive: true });
	try {
		fs.unlinkSync(p.stop);
	} catch {
		/* ignore */
	}

	const out = fs.openSync(p.log, 'a');
	const child = spawn(process.execPath, [p.script, ...extraArgs], {
		cwd: projectRoot(),
		env: {
			...process.env,
			RESEARCH_APP: projectRoot(),
			LRBT: p.lrbt,
			NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=4096']
				.filter(Boolean)
				.join(' ')
				.replace(/--max-old-space-size=\d+/g, '')
				.concat(' --max-old-space-size=4096')
				.trim(),
		},
		detached: true,
		stdio: ['ignore', out, out],
	});
	child.unref();
	if (child.pid) {
		fs.writeFileSync(p.pidfile, String(child.pid));
	}
	return { ok: true, pid: child.pid || undefined };
}

function stopWorker(): { ok: boolean; stopped: boolean; pid: number | null } {
	const p = paths();
	fs.mkdirSync(p.lrbt, { recursive: true });
	fs.writeFileSync(p.stop, new Date().toISOString());
	const st = readJson(p.state) || {};
	try {
		fs.writeFileSync(
			p.state,
			JSON.stringify(
				{
					...st,
					state: 'stopped',
					stopRequested: true,
					finishedAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
	} catch {
		/* ignore */
	}

	const pid = runningPid();
	if (pid != null) {
		try {
			process.kill(pid, 'SIGTERM');
		} catch {
			/* ignore */
		}
		// Enrich/auto-research can block the worker event loop; escalate so Stop
		// from the Ollama strip always ends the crawl.
		try {
			execFileSync('sleep', ['1'], { stdio: 'ignore' });
		} catch {
			/* ignore */
		}
		if (pidAlive(pid)) {
			try {
				process.kill(pid, 'SIGKILL');
			} catch {
				/* ignore */
			}
		}
		try {
			fs.unlinkSync(p.pidfile);
		} catch {
			/* ignore */
		}
	}
	try {
		finishOllamaActivity(ACTIVITY_ID);
	} catch {
		/* ignore */
	}
	try {
		const mon = readJson(p.ollamaMon) || {};
		fs.writeFileSync(
			p.ollamaMon,
			JSON.stringify(
				{
					...mon,
					state: 'stopped',
					currentStep: 'Stopped by user',
					currentItem: null,
					updatedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
	} catch {
		/* ignore */
	}
	return { ok: true, stopped: true, pid };
}

export async function GET(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;
	return NextResponse.json(statusPayload(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
	const blocked = rejectUnlessLocalKnowledge(request);
	if (blocked) return blocked;

	try {
		let body: Record<string, unknown> = {};
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			/* empty */
		}
		const action = String(body.action || 'status').toLowerCase();

		if (action === 'status') {
			return NextResponse.json(statusPayload(), { headers: { 'Cache-Control': 'no-store' } });
		}

		if (action === 'stop') {
			const result = stopWorker();
			return NextResponse.json(
				{ ...statusPayload(), ...result },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'pause') {
			const result = pauseWorker();
			if (!result.ok) {
				return NextResponse.json(
					{ ok: false, error: result.error || 'failed to pause' },
					{ status: 400 },
				);
			}
			return NextResponse.json(
				{ ...statusPayload(), ...result },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'resume') {
			const result = resumeWorker();
			return NextResponse.json(
				{ ...statusPayload(), ...result },
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		if (action === 'start') {
			const p = paths();
			const extra: string[] = [];
			const rawType = body.type != null ? String(body.type) : body.scopeType != null ? String(body.scopeType) : '';
			const typeArg = rawType.trim().toLowerCase();
			if (typeArg) extra.push(`--type=${typeArg}`);
			if (body.delayMs != null) extra.push(`--delay-ms=${Number(body.delayMs)}`);
			if (body.skipRecentHours != null) {
				extra.push(`--skip-recent-hours=${Number(body.skipRecentHours)}`);
			}
			if (body.noLegal === true) extra.push('--no-legal');
			if (body.legacyPriority === true) extra.push('--legacy-priority');
			const isHistoryScope = typeArg === 'history' || typeArg === 'hist';
			const isPersonScope = typeArg === 'person' || typeArg === 'people';
			// Purple completed left-rail cards (client localStorage) — skip this run.
			const excludeRaw = Array.isArray(body.excludeSlugs) ? body.excludeSlugs : [];
			const excludeSlugs = [
				...new Set(
					excludeRaw
						.map((s: unknown) => String(s || '').trim())
						.filter((s: string) => Boolean(s) && s.length < 240),
				),
			].slice(0, 500);
			// Left-rail multi-select OR History viewHistory seed (id/slug keys).
			const onlyRaw = [
				...(Array.isArray(body.onlySlugs) ? body.onlySlugs : []),
				...(Array.isArray(body.seedSlugs) ? body.seedSlugs : []),
			];
			const onlyCap = isHistoryScope ? 2000 : 500;
			const onlySlugs = [
				...new Set(
					onlyRaw
						.map((s: unknown) => String(s || '').trim())
						.filter((s: string) => Boolean(s) && s.length < 240),
				),
			].slice(0, onlyCap);
			const isSelectionScope = onlySlugs.length > 0 && !isHistoryScope;
			const singleSelectionOnly = isSelectionScope && onlySlugs.length === 1;
			// Category Hydrate All → thin+concrete (name + address/firm/assoc/id).
			// Selection / History keep seed lists; opt out with thinConcreteFirst:false.
			const thinConcreteFirst =
				body.thinConcreteFirst === false || body.thinConcrete === false
					? false
					: body.thinConcreteFirst === true ||
						body.thinConcrete === true ||
						(!isSelectionScope && !isHistoryScope && body.legacyPriority !== true);
			if (thinConcreteFirst) extra.push('--thin-concrete-first');
			else if (!isSelectionScope && !isHistoryScope) extra.push('--no-thin-concrete-first');
			if (body.thinConcreteSummaryMax != null && Number.isFinite(Number(body.thinConcreteSummaryMax))) {
				extra.push(`--thin-concrete-summary-max=${Number(body.thinConcreteSummaryMax)}`);
			}
			// Explicit false wins: a single selected card must not crawl-connect peers.
			const crawlConnectExplicitOff =
				body.allowCrawlConnect === false || body.crawlConnect === false;
			const crawlConnectExplicitOn =
				body.allowCrawlConnect === true || body.crawlConnect === true;
			// History / multi-select / People tab: soft family crawl-connect by default.
			// Single-profile selection: only that slug (no peer wave).
			const allowCrawlConnect =
				!crawlConnectExplicitOff &&
				(crawlConnectExplicitOn ||
					isHistoryScope ||
					(isSelectionScope && !singleSelectionOnly) ||
					isPersonScope);
			const prioritizeObituaries =
				body.prioritizeObituaries === true ||
				body.obituaryFamily === true ||
				isHistoryScope ||
				isSelectionScope ||
				isPersonScope ||
				thinConcreteFirst;
			if (allowCrawlConnect) extra.push('--allow-crawl-connect');
			if (prioritizeObituaries) extra.push('--prioritize-obituaries');
			const crawlMaxRaw =
				body.crawlConnectMax != null
					? Number(body.crawlConnectMax)
					: allowCrawlConnect && isSelectionScope && !singleSelectionOnly
						? 80
						: allowCrawlConnect && isPersonScope && !isHistoryScope
							? 120
							: null;
			if (crawlMaxRaw != null && Number.isFinite(crawlMaxRaw)) {
				extra.push(`--crawl-connect-max=${crawlMaxRaw}`);
			}
			try {
				fs.mkdirSync(p.lrbt, { recursive: true });
				if (onlySlugs.length) {
					fs.writeFileSync(
						p.onlySlugs,
						JSON.stringify({
							slugs: onlySlugs,
							at: new Date().toISOString(),
							mode: isHistoryScope ? 'history' : 'selection',
							allowCrawlConnect,
							prioritizeObituaries,
						}),
					);
					extra.push(`--only-slugs-file=${p.onlySlugs}`);
					// History seeds still honor purple excludes; selection-only does not.
					if (isHistoryScope && excludeSlugs.length) {
						fs.writeFileSync(
							p.excludeSlugs,
							JSON.stringify({ slugs: excludeSlugs, at: new Date().toISOString() }),
						);
						extra.push(`--exclude-slugs-file=${p.excludeSlugs}`);
					}
				} else {
					try {
						if (fs.existsSync(p.onlySlugs)) fs.unlinkSync(p.onlySlugs);
					} catch {
						/* ignore */
					}
					fs.writeFileSync(
						p.excludeSlugs,
						JSON.stringify({ slugs: excludeSlugs, at: new Date().toISOString() }),
					);
					extra.push(`--exclude-slugs-file=${p.excludeSlugs}`);
				}
			} catch {
				/* non-fatal — worker still has researchFillAllAt skip */
			}
			// Clear leftover pause marker so a fresh start is not stuck idle.
			try {
				if (fs.existsSync(p.paused)) fs.unlinkSync(p.paused);
			} catch {
				/* ignore */
			}
			// Explicit gear/API start — clear Stop latch so nested auto-research may run.
			clearResearchStopLatch();
			const started = startWorker(extra);
			if (!started.ok) {
				return NextResponse.json(
					{ ok: false, error: started.error || 'failed to start' },
					{ status: 500 },
				);
			}
			return NextResponse.json(
				{
					ok: true,
					started: true,
					alreadyRunning: started.error === 'already running',
					pid: started.pid,
					type: isHistoryScope
						? 'history'
						: onlySlugs.length
							? 'selection'
							: typeArg || 'all',
					excludedCount: onlySlugs.length && !isHistoryScope ? 0 : excludeSlugs.length,
					onlyCount: onlySlugs.length,
					allowCrawlConnect,
					prioritizeObituaries,
					thinConcreteFirst,
					scopeLabel: isHistoryScope
						? `History (${onlySlugs.length})`
						: onlySlugs.length
							? `Selected (${onlySlugs.length})`
							: thinConcreteFirst
								? `${typeArg || 'all'} · thin+concrete`
								: undefined,
					...statusPayload(),
					running: true,
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			);
		}

		return NextResponse.json(
			{ ok: false, error: 'action must be start | stop | pause | resume | status' },
			{ status: 400 },
		);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return NextResponse.json({ ok: false, error: message }, { status: 500 });
	}
}
