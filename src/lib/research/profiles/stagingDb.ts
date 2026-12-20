/**
 * Phase 1 write lane: volatile jobs / scrape blobs / fetch logs off profiles.sqlite.
 * Promote compact rows into the graph SoR only after validation.
 * Soft refs by profile_id / entity_slug — no cross-DB FKs to the SoR.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { listLivePipelineTargetSlugs } from '@/lib/research/ollamaActivity';
import { getProfilesStagingDbPath } from '@/lib/research/profiles/paths';

const g = globalThis as typeof globalThis & {
	__researchProfilesStagingDb?: DatabaseSync;
	__researchProfilesStagingDbPath?: string;
	__researchProfilesStagingMigrated?: boolean;
	__researchStaleRunningPruneAt?: number;
};

const MAX_BLOB_BYTES = Math.max(
	64_000,
	Number(process.env.PROFILES_STAGING_MAX_BLOB_BYTES || 512_000) || 512_000,
);

export type StagingJobKind =
	| 'auto_research'
	| 'hydrate_valuations'
	| 'tenure'
	| 'cure'
	| 'enrich'
	| string;

export type StagingJobStatus =
	| 'queued'
	| 'running'
	| 'completed'
	| 'failed'
	| 'cancelled'
	| 'skipped';

function applyStagingPragmas(db: DatabaseSync): void {
	db.exec('PRAGMA journal_mode = WAL;');
	db.exec('PRAGMA foreign_keys = ON;');
	const busyMs = Math.max(1_000, Number(process.env.PROFILES_STAGING_BUSY_TIMEOUT_MS || 15_000) || 15_000);
	db.exec(`PRAGMA busy_timeout = ${busyMs};`);
	db.exec('PRAGMA synchronous = NORMAL;');
	// Smaller than SoR — leave RAM for ornith / Next / Playwright.
	db.exec('PRAGMA cache_size = -65536;'); // 64 MiB
	db.exec('PRAGMA mmap_size = 268435456;'); // 256 MiB
	db.exec('PRAGMA temp_store = MEMORY;');
}

export function migrateProfilesStagingDb(db: DatabaseSync): void {
	db.exec(`
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  profile_id TEXT,
  entity_slug TEXT,
  status TEXT NOT NULL,
  step TEXT,
  error TEXT,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_runs_slug
  ON job_runs(entity_slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_runs_status
  ON job_runs(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS staging_blobs (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES job_runs(id) ON DELETE CASCADE,
  profile_id TEXT,
  kind TEXT NOT NULL,
  content_type TEXT,
  body BLOB,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blobs_job ON staging_blobs(job_id);

CREATE TABLE IF NOT EXISTS fetch_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  profile_id TEXT,
  provider TEXT NOT NULL,
  url TEXT,
  ok INTEGER NOT NULL,
  http_status INTEGER,
  error TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fetch_profile
  ON fetch_attempts(profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fetch_job
  ON fetch_attempts(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS promote_queue (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  profile_id TEXT,
  entity_slug TEXT,
  payload_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  promoted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_promote_status
  ON promote_queue(status, created_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_spans (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  span_id TEXT NOT NULL UNIQUE,
  parent_span_id TEXT,
  stage TEXT NOT NULL,
  lane TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  vram_mb REAL,
  summary TEXT NOT NULL DEFAULT '',
  role_chip TEXT,
  gate_pin TEXT,
  diff_json TEXT NOT NULL DEFAULT '{}',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pipeline_spans_run
  ON pipeline_spans(run_id, seq);
CREATE INDEX IF NOT EXISTS idx_pipeline_spans_slug
  ON pipeline_spans(slug, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_spans_seq
  ON pipeline_spans(seq);
`);
}

export function getProfilesStagingDb(): DatabaseSync {
	const dbPath = getProfilesStagingDbPath();
	if (g.__researchProfilesStagingDb && g.__researchProfilesStagingDbPath === dbPath) {
		if (!g.__researchProfilesStagingMigrated) {
			applyStagingPragmas(g.__researchProfilesStagingDb);
			migrateProfilesStagingDb(g.__researchProfilesStagingDb);
			g.__researchProfilesStagingMigrated = true;
		}
		return g.__researchProfilesStagingDb;
	}
	if (g.__researchProfilesStagingDb) {
		try {
			g.__researchProfilesStagingDb.close();
		} catch {
			/* ignore */
		}
	}
	const db = new DatabaseSyncCtor(dbPath);
	applyStagingPragmas(db);
	migrateProfilesStagingDb(db);
	g.__researchProfilesStagingDb = db;
	g.__researchProfilesStagingDbPath = dbPath;
	g.__researchProfilesStagingMigrated = true;
	return db;
}

export function withStagingTransaction<T>(fn: (db: DatabaseSync) => T): T {
	const db = getProfilesStagingDb();
	db.exec('BEGIN IMMEDIATE;');
	try {
		const out = fn(db);
		db.exec('COMMIT;');
		return out;
	} catch (error) {
		try {
			db.exec('ROLLBACK;');
		} catch {
			/* ignore */
		}
		throw error;
	}
}

export function startStagingJob(input: {
	kind: StagingJobKind;
	profileId?: string | null;
	entitySlug?: string | null;
	step?: string | null;
	metrics?: Record<string, unknown> | null;
}): string {
	const db = getProfilesStagingDb();
	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO job_runs(
       id, kind, profile_id, entity_slug, status, step, error, metrics_json,
       started_at, finished_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'running', ?, NULL, ?, ?, NULL, ?, ?)`,
	).run(
		id,
		input.kind,
		input.profileId ?? null,
		input.entitySlug ?? null,
		input.step ?? null,
		JSON.stringify(input.metrics || {}),
		now,
		now,
		now,
	);
	return id;
}

export function updateStagingJob(
	jobId: string,
	patch: {
		status?: StagingJobStatus;
		step?: string | null;
		error?: string | null;
		metrics?: Record<string, unknown> | null;
		mergeMetrics?: boolean;
	},
): void {
	if (!jobId) return;
	try {
		const db = getProfilesStagingDb();
		const now = new Date().toISOString();
		let metricsJson: string | null = null;
		if (patch.metrics) {
			if (patch.mergeMetrics) {
				const prev = db.prepare(`SELECT metrics_json FROM job_runs WHERE id = ?`).get(jobId) as
					| { metrics_json?: string }
					| undefined;
				let base: Record<string, unknown> = {};
				try {
					base = JSON.parse(String(prev?.metrics_json || '{}')) as Record<string, unknown>;
				} catch {
					base = {};
				}
				metricsJson = JSON.stringify({ ...base, ...patch.metrics });
			} else {
				metricsJson = JSON.stringify(patch.metrics);
			}
		}
		db.prepare(
			`UPDATE job_runs SET
         status = COALESCE(?, status),
         step = COALESCE(?, step),
         error = CASE WHEN ? IS NOT NULL THEN ? ELSE error END,
         metrics_json = COALESCE(?, metrics_json),
         updated_at = ?
       WHERE id = ?`,
		).run(
			patch.status ?? null,
			patch.step !== undefined ? patch.step : null,
			patch.error !== undefined ? 1 : null,
			patch.error !== undefined ? patch.error : null,
			metricsJson,
			now,
			jobId,
		);
	} catch {
		/* best-effort — never break SoR pipelines */
	}
}

export function finishStagingJob(
	jobId: string,
	opts: {
		status: StagingJobStatus;
		error?: string | null;
		metrics?: Record<string, unknown> | null;
		step?: string | null;
	},
): void {
	if (!jobId) return;
	try {
		const db = getProfilesStagingDb();
		const now = new Date().toISOString();
		const metricsJson = opts.metrics ? JSON.stringify(opts.metrics) : null;
		db.prepare(
			`UPDATE job_runs SET
         status = ?,
         step = COALESCE(?, step),
         error = ?,
         metrics_json = COALESCE(?, metrics_json),
         finished_at = ?,
         updated_at = ?
       WHERE id = ?`,
		).run(
			opts.status,
			opts.step ?? null,
			opts.error ?? null,
			metricsJson,
			now,
			now,
			jobId,
		);
	} catch {
		/* best-effort */
	}
}

function readJobMetrics(jobId: string): Record<string, unknown> {
	try {
		const db = getProfilesStagingDb();
		const prev = db.prepare(`SELECT metrics_json FROM job_runs WHERE id = ?`).get(jobId) as
			| { metrics_json?: string }
			| undefined;
		return JSON.parse(String(prev?.metrics_json || '{}')) as Record<string, unknown>;
	} catch {
		return {};
	}
}

/** True when the UI/API asked this job to stop (checked between auto-research stages). */
export function isStagingJobCancelRequested(jobId: string | null | undefined): boolean {
	if (!jobId) return false;
	try {
		const db = getProfilesStagingDb();
		const row = db
			.prepare(`SELECT status, metrics_json FROM job_runs WHERE id = ?`)
			.get(jobId) as { status?: string; metrics_json?: string } | undefined;
		if (!row) return false;
		const status = String(row.status || '');
		if (status === 'cancelled') return true;
		const m = JSON.parse(String(row.metrics_json || '{}')) as { cancelRequested?: boolean };
		return m.cancelRequested === true;
	} catch {
		return false;
	}
}

/**
 * Request cancel for one staging job: flag metrics, finish as cancelled when still
 * running/queued, and close open pipeline spans so the telemetry UI flips immediately.
 */
export function requestCancelStagingJob(jobId: string): {
	ok: boolean;
	jobId: string;
	slug: string | null;
	wasRunning: boolean;
} {
	if (!jobId) return { ok: false, jobId: '', slug: null, wasRunning: false };
	const db = getProfilesStagingDb();
	const row = db
		.prepare(
			`SELECT id, entity_slug, status, metrics_json FROM job_runs WHERE id = ?`,
		)
		.get(jobId) as
		| { id?: string; entity_slug?: string | null; status?: string; metrics_json?: string }
		| undefined;
	if (!row?.id) return { ok: false, jobId, slug: null, wasRunning: false };
	const status = String(row.status || '');
	const wasRunning = status === 'running' || status === 'queued';
	const now = new Date().toISOString();
	let metrics: Record<string, unknown> = {};
	try {
		metrics = JSON.parse(String(row.metrics_json || '{}')) as Record<string, unknown>;
	} catch {
		metrics = {};
	}
	metrics.cancelRequested = true;
	metrics.cancelRequestedAt = now;
	if (wasRunning) {
		db.prepare(
			`UPDATE job_runs SET
         status = 'cancelled',
         step = COALESCE(step, 'cancelled'),
         error = COALESCE(error, 'Stopped by user'),
         metrics_json = ?,
         finished_at = COALESCE(finished_at, ?),
         updated_at = ?
       WHERE id = ?`,
		).run(JSON.stringify(metrics), now, now, jobId);
		try {
			db.prepare(
				`UPDATE pipeline_spans SET
           status = 'error',
           summary = CASE
             WHEN summary IS NULL OR summary = '' THEN 'Stopped by user'
             ELSE summary
           END,
           ended_at = COALESCE(ended_at, ?),
           duration_ms = COALESCE(
             duration_ms,
             CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER)
           ),
           updated_at = ?
         WHERE run_id = ? AND status = 'running'`,
			).run(now, now, now, jobId);
		} catch {
			/* spans table may lag */
		}
	} else {
		updateStagingJob(jobId, {
			metrics: { cancelRequested: true, cancelRequestedAt: now },
			mergeMetrics: true,
		});
	}
	return {
		ok: true,
		jobId,
		slug: row.entity_slug != null ? String(row.entity_slug) : null,
		wasRunning,
	};
}

/** Cancel every running/queued job for a profile slug (one tab → stop its processes). */
export function requestCancelStagingJobsForSlug(slug: string): {
	ok: boolean;
	cancelled: string[];
} {
	const s = String(slug || '').trim();
	if (!s) return { ok: false, cancelled: [] };
	const db = getProfilesStagingDb();
	const rows = db
		.prepare(
			`SELECT id FROM job_runs
       WHERE entity_slug = ? AND status IN ('running', 'queued')
       ORDER BY updated_at DESC`,
		)
		.all(s) as Array<{ id?: string }>;
	const cancelled: string[] = [];
	for (const r of rows) {
		if (!r.id) continue;
		const hit = requestCancelStagingJob(String(r.id));
		if (hit.ok) cancelled.push(String(r.id));
	}
	return { ok: true, cancelled };
}

/** Hide a finished (or just-stopped) run from the pipeline tab strip / left rail. */
export function dismissStagingJob(jobId: string): { ok: boolean; jobId: string } {
	if (!jobId) return { ok: false, jobId: '' };
	try {
		const db = getProfilesStagingDb();
		const now = new Date().toISOString();
		const base = readJobMetrics(jobId);
		// Preserve updated_at so dismissals do not jump to the front of ORDER BY windows.
		db.prepare(`UPDATE job_runs SET metrics_json = ? WHERE id = ?`).run(
			JSON.stringify({ ...base, dismissedAt: now }),
			jobId,
		);
		return { ok: true, jobId };
	} catch {
		return { ok: false, jobId };
	}
}

/** Dismiss every non-running job for a slug (close tab). Running jobs should be cancelled first. */
export function dismissStagingJobsForSlug(slug: string): { ok: boolean; dismissed: string[] } {
	const s = String(slug || '').trim();
	if (!s) return { ok: false, dismissed: [] };
	const db = getProfilesStagingDb();
	const rows = db
		.prepare(
			`SELECT id, status FROM job_runs WHERE entity_slug = ? ORDER BY updated_at DESC LIMIT 40`,
		)
		.all(s) as Array<{ id?: string; status?: string }>;
	const dismissed: string[] = [];
	for (const r of rows) {
		if (!r.id) continue;
		const st = String(r.status || '');
		if (st === 'running' || st === 'queued') continue;
		dismissStagingJob(String(r.id));
		dismissed.push(String(r.id));
	}
	return { ok: true, dismissed };
}

const PIPELINE_RAIL_KINDS = [
	'auto_research',
	'hydrate_valuations',
	'tenure',
	'enrich',
	'research_fill_all',
	/** Background Sync Names receipts (Apply / nightly) — must clear with Recent Clear. */
	'sync_names',
] as const;

/**
 * Dismiss every finished pipeline-rail job (Recent list). Leaves running/queued
 * jobs alone so live work keeps its Running cards.
 */
export function dismissCompletedPipelineJobs(limit = 500): {
	ok: boolean;
	dismissed: string[];
} {
	const db = getProfilesStagingDb();
	const lim = Math.max(1, Math.min(2000, Math.floor(limit) || 500));
	const placeholders = PIPELINE_RAIL_KINDS.map(() => '?').join(', ');
	const rows = db
		.prepare(
			`SELECT id, status FROM job_runs
       WHERE kind IN (${placeholders})
         AND status NOT IN ('running', 'queued')
         AND IFNULL(json_extract(metrics_json, '$.dismissedAt'), '') = ''
       ORDER BY updated_at DESC
       LIMIT ?`,
		)
		.all(...PIPELINE_RAIL_KINDS, lim) as Array<{ id?: string; status?: string }>;
	const dismissed: string[] = [];
	for (const r of rows) {
		if (!r.id) continue;
		const hit = dismissStagingJob(String(r.id));
		if (hit.ok) dismissed.push(String(r.id));
	}
	return { ok: true, dismissed };
}

/** Kinds that register Ollama in-app activity / workers — rail should match the status bar. */
const ACTIVITY_BACKED_KINDS = new Set(['auto_research', 'research_fill_all']);

/** Startup race: staging row may exist a few minutes before the activity task appears. */
const STALE_ACTIVITY_GRACE_MS = Math.max(
	30_000,
	Number(process.env.PROFILES_STALE_RUNNING_GRACE_MS || 180_000) || 180_000,
);

/**
 * Non-activity kinds (hydrate / tenure / enrich) have no status-bar heartbeat —
 * fall back to updated_at age.
 */
const STALE_NO_ACTIVITY_MAX_MS = Math.max(
	5 * 60_000,
	Number(process.env.PROFILES_STALE_RUNNING_MAX_MS || 45 * 60_000) || 45 * 60_000,
);

const STALE_PRUNE_MIN_INTERVAL_MS = 8_000;

function markStaleRunningJob(
	db: DatabaseSync,
	row: {
		id: string;
		metrics_json?: string | null;
	},
	reason: string,
): void {
	const now = new Date().toISOString();
	let metrics: Record<string, unknown> = {};
	try {
		metrics = JSON.parse(String(row.metrics_json || '{}')) as Record<string, unknown>;
	} catch {
		metrics = {};
	}
	metrics.stalePrunedAt = now;
	metrics.stalePruneReason = reason;
	metrics.dismissedAt = now;
	db.prepare(
		`UPDATE job_runs SET
       status = 'failed',
       step = COALESCE(step, 'stale'),
       error = ?,
       metrics_json = ?,
       finished_at = COALESCE(finished_at, ?),
       updated_at = ?
     WHERE id = ? AND status IN ('running', 'queued')`,
	).run(reason, JSON.stringify(metrics), now, now, row.id);
	try {
		db.prepare(
			`UPDATE pipeline_spans SET
         status = 'error',
         summary = CASE
           WHEN summary IS NULL OR summary = '' THEN ?
           ELSE summary
         END,
         ended_at = COALESCE(ended_at, ?),
         duration_ms = COALESCE(
           duration_ms,
           CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER)
         ),
         updated_at = ?
       WHERE run_id = ? AND status = 'running'`,
		).run(reason, now, now, now, row.id);
	} catch {
		/* spans table may lag */
	}
}

/**
 * Fail + dismiss zombie running/queued pipeline jobs so the Running rail tracks
 * the Ollama status bar. Activity-backed kinds (auto_research / research_fill_all)
 * must still appear in live tasks/workers (short grace for startup). Other kinds
 * prune by updated_at age only.
 */
export function pruneStaleRunningPipelineJobs(opts?: {
	limit?: number;
	force?: boolean;
	liveSlugs?: Set<string>;
}): {
	ok: boolean;
	pruned: string[];
	keptLive: number;
	skippedThrottle: boolean;
} {
	const nowMs = Date.now();
	if (!opts?.force) {
		const prev = g.__researchStaleRunningPruneAt || 0;
		if (nowMs - prev < STALE_PRUNE_MIN_INTERVAL_MS) {
			return { ok: true, pruned: [], keptLive: 0, skippedThrottle: true };
		}
	}
	g.__researchStaleRunningPruneAt = nowMs;

	const db = getProfilesStagingDb();
	const lim = Math.max(1, Math.min(2000, Math.floor(opts?.limit || 500) || 500));
	const placeholders = PIPELINE_RAIL_KINDS.map(() => '?').join(', ');
	const rows = db
		.prepare(
			`SELECT id, kind, entity_slug, status, metrics_json, started_at, updated_at
       FROM job_runs
       WHERE kind IN (${placeholders})
         AND status IN ('running', 'queued')
         AND IFNULL(json_extract(metrics_json, '$.dismissedAt'), '') = ''
       ORDER BY updated_at ASC
       LIMIT ?`,
		)
		.all(...PIPELINE_RAIL_KINDS, lim) as Array<{
		id?: string;
		kind?: string;
		entity_slug?: string | null;
		status?: string;
		metrics_json?: string | null;
		started_at?: string | null;
		updated_at?: string | null;
	}>;

	const live =
		opts?.liveSlugs ||
		(() => {
			try {
				return listLivePipelineTargetSlugs();
			} catch {
				return new Set<string>();
			}
		})();

	const pruned: string[] = [];
	let keptLive = 0;

	for (const r of rows) {
		if (!r.id) continue;
		const id = String(r.id);
		const kind = String(r.kind || '');
		const slug = String(r.entity_slug || '').trim();
		const updatedMs = Date.parse(String(r.updated_at || r.started_at || ''));
		const ageMs = Number.isFinite(updatedMs) ? Math.max(0, nowMs - updatedMs) : Number.POSITIVE_INFINITY;

		if (ACTIVITY_BACKED_KINDS.has(kind)) {
			if (slug && live.has(slug)) {
				keptLive += 1;
				continue;
			}
			if (ageMs < STALE_ACTIVITY_GRACE_MS) {
				keptLive += 1;
				continue;
			}
			const reason = slug
				? `Stale: no live Ollama activity for ${slug} (auto-pruned)`
				: 'Stale: no live Ollama activity (auto-pruned)';
			markStaleRunningJob(db, { id, metrics_json: r.metrics_json }, reason);
			pruned.push(id);
			continue;
		}

		if (ageMs < STALE_NO_ACTIVITY_MAX_MS) {
			keptLive += 1;
			continue;
		}
		const mins = Number.isFinite(ageMs) ? Math.round(ageMs / 60_000) : '?';
		markStaleRunningJob(
			db,
			{ id, metrics_json: r.metrics_json },
			`Stale: no progress for ${mins}m (auto-pruned)`,
		);
		pruned.push(id);
	}

	return { ok: true, pruned, keptLive, skippedThrottle: false };
}

export function logFetchAttempt(input: {
	jobId?: string | null;
	profileId?: string | null;
	provider: string;
	url?: string | null;
	ok: boolean;
	httpStatus?: number | null;
	error?: string | null;
	durationMs?: number | null;
}): string | null {
	try {
		const db = getProfilesStagingDb();
		const id = crypto.randomUUID();
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO fetch_attempts(
         id, job_id, profile_id, provider, url, ok, http_status, error, duration_ms, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			id,
			input.jobId ?? null,
			input.profileId ?? null,
			input.provider,
			input.url ?? null,
			input.ok ? 1 : 0,
			input.httpStatus ?? null,
			input.error ?? null,
			input.durationMs ?? null,
			now,
		);
		return id;
	} catch {
		return null;
	}
}

export function putStagingBlob(input: {
	jobId?: string | null;
	profileId?: string | null;
	kind: string;
	contentType?: string | null;
	body: string | Buffer | Uint8Array;
	meta?: Record<string, unknown> | null;
}): string | null {
	try {
		const db = getProfilesStagingDb();
		const id = crypto.randomUUID();
		const now = new Date().toISOString();
		let body: Buffer;
		if (typeof input.body === 'string') {
			body = Buffer.from(input.body, 'utf8');
		} else if (Buffer.isBuffer(input.body)) {
			body = input.body;
		} else {
			body = Buffer.from(input.body);
		}
		const truncated = body.length > MAX_BLOB_BYTES;
		if (truncated) body = body.subarray(0, MAX_BLOB_BYTES);
		const meta = { ...(input.meta || {}), truncated, byteLength: body.length };
		db.prepare(
			`INSERT INTO staging_blobs(
         id, job_id, profile_id, kind, content_type, body, meta_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			id,
			input.jobId ?? null,
			input.profileId ?? null,
			input.kind,
			input.contentType ?? 'application/octet-stream',
			body,
			JSON.stringify(meta),
			now,
		);
		return id;
	} catch {
		return null;
	}
}

export function enqueuePromote(input: {
	jobId?: string | null;
	profileId?: string | null;
	entitySlug?: string | null;
	payloadKind: string;
	payload: unknown;
}): string | null {
	try {
		const db = getProfilesStagingDb();
		const id = crypto.randomUUID();
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO promote_queue(
         id, job_id, profile_id, entity_slug, payload_kind, payload_json, status, error, created_at, promoted_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
		).run(
			id,
			input.jobId ?? null,
			input.profileId ?? null,
			input.entitySlug ?? null,
			input.payloadKind,
			JSON.stringify(input.payload ?? {}),
			now,
		);
		return id;
	} catch {
		return null;
	}
}

export function markPromote(id: string, status: 'promoted' | 'rejected', error?: string | null): void {
	try {
		const db = getProfilesStagingDb();
		const now = new Date().toISOString();
		db.prepare(
			`UPDATE promote_queue SET status = ?, error = ?, promoted_at = ? WHERE id = ?`,
		).run(status, error ?? null, now, id);
	} catch {
		/* best-effort */
	}
}

/** Ops snapshot for local staging stats route. */
export function getStagingStats(): {
	path: string;
	jobsByStatus: Array<{ status: string; n: number }>;
	recentJobs: Array<Record<string, unknown>>;
	fetchAttempts24h: number;
	pendingPromotes: number;
} {
	const db = getProfilesStagingDb();
	const path = getProfilesStagingDbPath();
	const jobsByStatus = db
		.prepare(`SELECT status, COUNT(*) AS n FROM job_runs GROUP BY status ORDER BY n DESC`)
		.all() as Array<{ status: string; n: number }>;
	const recentJobs = db
		.prepare(
			`SELECT id, kind, entity_slug, status, step, error, started_at, finished_at, updated_at
       FROM job_runs ORDER BY updated_at DESC LIMIT 20`,
		)
		.all() as Array<Record<string, unknown>>;
	const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
	const fetchAttempts24h = Number(
		(db.prepare(`SELECT COUNT(*) AS n FROM fetch_attempts WHERE created_at >= ?`).get(dayAgo) as { n?: number })
			?.n || 0,
	);
	const pendingPromotes = Number(
		(db.prepare(`SELECT COUNT(*) AS n FROM promote_queue WHERE status = 'pending'`).get() as { n?: number })?.n ||
			0,
	);
	return { path, jobsByStatus, recentJobs, fetchAttempts24h, pendingPromotes };
}

/**
 * Batch enrichment knob reminder (do not mutate env here).
 * Prefer RESEARCH_PLANNER=0, RESEARCH_HEAVY_REASON=0, RESEARCH_HEAVY_REASON_AUTO=0,
 * RESEARCH_FACTCHECK=0 (or promote-only) so ornith stays resident on the 5060 Ti.
 */
export const STAGING_BATCH_OLLAMA_HINT =
	'Batch: RESEARCH_PLANNER=0 RESEARCH_HEAVY_REASON=0 RESEARCH_HEAVY_REASON_AUTO=0 RESEARCH_FACTCHECK=0';
