import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * Slow-query log for the profiles SoR. `DatabaseSync` blocks the Next event loop, so any
 * statement over the threshold stalls every in-flight request — log it with its plan.
 *
 * PROFILES_SLOW_QUERY_MS: threshold in ms (default 250; 0 or negative disables).
 */

export type SlowQueryEntry = {
	at: string;
	ms: number;
	method: string;
	sql: string;
	params?: string[];
	plan?: string[];
	caller?: string[];
	pid: number;
	proc: string;
};

const INSTRUMENTED = Symbol.for('research.profiles.slowQueryInstrumented');
const STATEMENT_METHODS = ['all', 'get', 'run'] as const;
const RING_MAX = 200;
const LOG_MAX_BYTES = 5 * 1024 * 1024;

const g = globalThis as typeof globalThis & { __researchSlowQueryRing?: SlowQueryEntry[] };

function thresholdMs(): number {
	const raw = process.env.PROFILES_SLOW_QUERY_MS;
	if (raw == null || raw.trim() === '') return 250;
	const n = Number(raw);
	return Number.isFinite(n) ? n : 250;
}

export function slowQueryLogPath(dbPath: string): string {
	return path.join(path.dirname(dbPath), 'slow-queries.jsonl');
}

export function recentSlowQueries(limit = 50): SlowQueryEntry[] {
	const ring = g.__researchSlowQueryRing ?? [];
	return ring.slice(-Math.max(1, Math.min(RING_MAX, limit))).reverse();
}

function compactSql(sql: string): string {
	const s = sql.replace(/\s+/g, ' ').trim();
	return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
}

function previewParams(params: unknown[]): string[] | undefined {
	if (!params.length) return undefined;
	return params.slice(0, 16).map((p) => {
		if (p == null) return String(p);
		if (typeof p === 'object') return '[object]';
		const s = String(p);
		return s.length > 80 ? `${s.slice(0, 80)}…` : s;
	});
}

function callerFrames(): string[] | undefined {
	const stack = new Error().stack?.split('\n').slice(1) ?? [];
	const frames = stack
		.map((l) => l.trim().replace(/^at\s+/, ''))
		.filter((l) => !/slowQueryLog|node:internal|node_modules/.test(l))
		.slice(0, 4)
		.map((l) => {
			let decoded = l;
			try {
				decoded = decodeURIComponent(l);
			} catch {
				/* keep raw */
			}
			const src = decoded.match(/(?:src|scripts)\/[^\s+()?]+\.(?:tsx?|mjs|js)/)?.[0];
			const fn = decoded.match(/^([^\s(]+)\s+\(/)?.[1];
			return src ? `${fn ?? '<anonymous>'} (${src})` : decoded.slice(0, 200);
		});
	return frames.length ? frames : undefined;
}

function explain(
	prepare: (sql: string) => StatementSync,
	sql: string,
	params: unknown[],
): string[] | undefined {
	if (!/^\s*(SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE)\b/i.test(sql)) return undefined;
	try {
		const rows = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{ detail?: string }>;
		return rows.map((r) => String(r.detail ?? '')).filter(Boolean);
	} catch {
		return undefined;
	}
}

function record(logPath: string, entry: SlowQueryEntry): void {
	const ring = g.__researchSlowQueryRing ?? (g.__researchSlowQueryRing = []);
	ring.push(entry);
	if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
	const planHint = entry.plan?.find((d) => /SCAN|TEMP B-TREE/.test(d));
	console.warn(
		`[slow-sql] ${entry.ms}ms ${entry.method} ${entry.sql.slice(0, 160)}${planHint ? ` :: ${planHint}` : ''}`,
	);
	try {
		try {
			if (fs.statSync(logPath).size > LOG_MAX_BYTES) fs.renameSync(logPath, `${logPath}.prev`);
		} catch {
			/* missing file */
		}
		fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
	} catch {
		/* logging must never break a query */
	}
}

export function instrumentSlowQueries(db: DatabaseSync, dbPath: string): void {
	const threshold = thresholdMs();
	const tagged = db as DatabaseSync & { [INSTRUMENTED]?: boolean };
	if (threshold <= 0 || tagged[INSTRUMENTED]) return;
	tagged[INSTRUMENTED] = true;

	const logPath = slowQueryLogPath(dbPath);
	const proc = path.basename(process.argv[1] || process.title || 'node');
	const rawPrepare = db.prepare.bind(db) as (sql: string) => StatementSync;
	const rawExec = db.exec.bind(db) as (sql: string) => void;

	const onSlow = (method: string, sql: string, params: unknown[], ms: number, withPlan: boolean) => {
		record(logPath, {
			at: new Date().toISOString(),
			ms: Math.round(ms),
			method,
			sql: compactSql(sql),
			params: previewParams(params),
			plan: withPlan ? explain(rawPrepare, sql, params) : undefined,
			caller: callerFrames(),
			pid: process.pid,
			proc,
		});
	};

	(db as { prepare: (sql: string) => StatementSync }).prepare = (sql: string) => {
		const stmt = rawPrepare(sql);
		for (const method of STATEMENT_METHODS) {
			const orig = stmt[method] as (...args: unknown[]) => unknown;
			(stmt as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
				const t0 = performance.now();
				const out = orig.apply(stmt, args);
				const ms = performance.now() - t0;
				if (ms >= threshold) onSlow(method, sql, args, ms, true);
				return out;
			};
		}
		return stmt;
	};

	(db as { exec: (sql: string) => void }).exec = (sql: string) => {
		const t0 = performance.now();
		rawExec(sql);
		const ms = performance.now() - t0;
		if (ms >= threshold) onSlow('exec', sql, [], ms, false);
	};
}
