/**
 * Pipeline & Model Telemetry spans — Phase 1 write lane on profiles_staging.sqlite.
 * External spine is top-down; inner execution is a fan-out / tool-loop / gate mesh.
 */
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
	finishStagingJob,
	getProfilesStagingDb,
	startStagingJob,
} from '@/lib/research/profiles/stagingDb';

export const PIPELINE_STAGES = [
	'orchestrate',
	'validate',
	'redis_crd',
	'fetch',
	'synthesize',
	'tenure',
	'valuation',
	'factcheck',
	'promote',
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** Preferred lanes (legacy aliases still accepted on read). */
export const PIPELINE_LANES = [
	'spine',
	'io_fanout',
	'llm_primary',
	'llm_escalated',
	'llm_audit',
	// legacy
	'trunk',
	'reason_fork',
	'audit_fork',
	'sidecar_io',
] as const;
export type PipelineLane = (typeof PIPELINE_LANES)[number];

export const PIPELINE_SPAN_STATUSES = [
	'queued',
	'running',
	'ok',
	'blocked',
	'evicted',
	'error',
] as const;
export type PipelineSpanStatus = (typeof PIPELINE_SPAN_STATUSES)[number];

export type PipelineToolCall = {
	tool?: string;
	provider?: string;
	query?: string;
	url?: string;
	ok?: boolean;
	httpStatus?: number | null;
	cache?: 'hit' | 'miss' | 'bypass' | null;
	rows?: number | null;
	durationMs?: number | null;
	error?: string | null;
};

export type PipelineSpan = {
	run_id: string;
	slug: string;
	span_id: string;
	parent_span_id: string | null;
	stage: PipelineStage;
	lane: PipelineLane;
	model?: string;
	status: PipelineSpanStatus;
	started_at: string;
	ended_at?: string;
	duration_ms?: number;
	vram_mb?: number;
	queue_ms?: number;
	io_wait_ms?: number;
	ttft_ms?: number;
	decode_ms?: number;
	summary: string;
	role_chip?: string | null;
	gate_pin?: string | null;
	gate_verdict?: string | null;
	tool_calls?: PipelineToolCall[] | null;
	diff?: Record<string, { before?: unknown; after?: unknown }> | null;
	meta?: Record<string, unknown> | null;
	seq?: number;
	updated_at?: string;
};

export type PipelineRunSummary = {
	run_id: string;
	slug: string;
	kind: string;
	status: string;
	step: string | null;
	model: string | null;
	started_at: string | null;
	finished_at: string | null;
	updated_at: string;
	span_count: number;
	error_count: number;
	running_count: number;
	profile_type?: string | null;
	coalesced_into?: string | null;
	dismissed?: boolean;
	cancel_requested?: boolean;
};

/** One tab per profile slug, with a stack of runs underneath. */
export type PipelineProfileTab = {
	slug: string;
	profile_type: string | null;
	run_count: number;
	active_run_id: string;
	status: string;
	kinds: string[];
	model: string | null;
	started_at: string | null;
	finished_at: string | null;
	updated_at: string;
	running_count: number;
	error_count: number;
	span_count: number;
	runs: PipelineRunSummary[];
};

const STAGE_SET = new Set<string>(PIPELINE_STAGES);
const LANE_SET = new Set<string>(PIPELINE_LANES);
const STATUS_SET = new Set<string>(PIPELINE_SPAN_STATUSES);

const LEGACY_LANE: Record<string, PipelineLane> = {
	trunk: 'spine',
	reason_fork: 'llm_escalated',
	audit_fork: 'llm_audit',
	sidecar_io: 'io_fanout',
};

export function normalizeLane(raw: string | null | undefined): PipelineLane {
	const s = String(raw || '').trim();
	if (!s) return 'spine';
	if (LEGACY_LANE[s]) return LEGACY_LANE[s];
	if (LANE_SET.has(s)) return s as PipelineLane;
	return 'spine';
}

function addColumnIfMissing(db: DatabaseSync, col: string, decl: string): void {
	try {
		const cols = db.prepare(`PRAGMA table_info(pipeline_spans)`).all() as Array<{ name?: string }>;
		if (cols.some((c) => c.name === col)) return;
		db.exec(`ALTER TABLE pipeline_spans ADD COLUMN ${col} ${decl}`);
	} catch {
		/* ignore */
	}
}

export function ensurePipelineSpansTable(db?: DatabaseSync): void {
	const conn = db ?? getProfilesStagingDb();
	conn.exec(`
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
	addColumnIfMissing(conn, 'queue_ms', 'INTEGER');
	addColumnIfMissing(conn, 'io_wait_ms', 'INTEGER');
	addColumnIfMissing(conn, 'ttft_ms', 'INTEGER');
	addColumnIfMissing(conn, 'decode_ms', 'INTEGER');
	addColumnIfMissing(conn, 'tool_calls_json', "TEXT NOT NULL DEFAULT '[]'");
	addColumnIfMissing(conn, 'gate_verdict', 'TEXT');
}

function parseDiff(raw: unknown): Record<string, { before?: unknown; after?: unknown }> | null {
	if (!raw) return null;
	try {
		const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
		if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
		return v as Record<string, { before?: unknown; after?: unknown }>;
	} catch {
		return null;
	}
}

function parseToolCalls(raw: unknown): PipelineToolCall[] | null {
	if (!raw) return null;
	try {
		const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
		if (!Array.isArray(v) || !v.length) return null;
		return v as PipelineToolCall[];
	} catch {
		return null;
	}
}

function parseMeta(raw: unknown): Record<string, unknown> | null {
	if (!raw) return null;
	try {
		const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
		if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
		return v as Record<string, unknown>;
	} catch {
		return null;
	}
}

function rowToSpan(r: Record<string, unknown>): PipelineSpan {
	const stage = String(r.stage || '');
	const status = String(r.status || '');
	return {
		run_id: String(r.run_id),
		slug: String(r.slug),
		span_id: String(r.span_id),
		parent_span_id: r.parent_span_id != null ? String(r.parent_span_id) : null,
		stage: STAGE_SET.has(stage) ? (stage as PipelineStage) : 'validate',
		lane: normalizeLane(String(r.lane || '')),
		model: r.model != null ? String(r.model) : undefined,
		status: STATUS_SET.has(status) ? (status as PipelineSpanStatus) : 'queued',
		started_at: String(r.started_at || ''),
		ended_at: r.ended_at != null ? String(r.ended_at) : undefined,
		duration_ms:
			r.duration_ms != null && Number.isFinite(Number(r.duration_ms))
				? Number(r.duration_ms)
				: undefined,
		vram_mb:
			r.vram_mb != null && Number.isFinite(Number(r.vram_mb)) ? Number(r.vram_mb) : undefined,
		queue_ms:
			r.queue_ms != null && Number.isFinite(Number(r.queue_ms)) ? Number(r.queue_ms) : undefined,
		io_wait_ms:
			r.io_wait_ms != null && Number.isFinite(Number(r.io_wait_ms))
				? Number(r.io_wait_ms)
				: undefined,
		ttft_ms:
			r.ttft_ms != null && Number.isFinite(Number(r.ttft_ms)) ? Number(r.ttft_ms) : undefined,
		decode_ms:
			r.decode_ms != null && Number.isFinite(Number(r.decode_ms))
				? Number(r.decode_ms)
				: undefined,
		summary: String(r.summary || ''),
		role_chip: r.role_chip != null ? String(r.role_chip) : null,
		gate_pin: r.gate_pin != null ? String(r.gate_pin) : null,
		gate_verdict: r.gate_verdict != null ? String(r.gate_verdict) : null,
		tool_calls: parseToolCalls(r.tool_calls_json),
		diff: parseDiff(r.diff_json),
		meta: parseMeta(r.meta_json),
		seq: r.seq != null ? Number(r.seq) : undefined,
		updated_at: r.updated_at != null ? String(r.updated_at) : undefined,
	};
}

type SpanWriteExtras = {
	queueMs?: number | null;
	ioWaitMs?: number | null;
	ttftMs?: number | null;
	decodeMs?: number | null;
	toolCalls?: PipelineToolCall[] | null;
	gateVerdict?: string | null;
};

export function beginPipelineSpan(input: {
	runId: string;
	slug: string;
	spanId?: string;
	parentSpanId?: string | null;
	stage: PipelineStage;
	lane?: PipelineLane;
	model?: string | null;
	status?: PipelineSpanStatus;
	summary?: string;
	roleChip?: string | null;
	gatePin?: string | null;
	diff?: Record<string, { before?: unknown; after?: unknown }> | null;
	vramMb?: number | null;
	meta?: Record<string, unknown> | null;
} & SpanWriteExtras): PipelineSpan {
	const db = getProfilesStagingDb();
	ensurePipelineSpansTable(db);
	const now = new Date().toISOString();
	const spanId = input.spanId || crypto.randomUUID();
	const lane = normalizeLane(input.lane || 'spine');
	db.prepare(
		`INSERT INTO pipeline_spans(
       run_id, slug, span_id, parent_span_id, stage, lane, model, status,
       started_at, ended_at, duration_ms, vram_mb, summary, role_chip, gate_pin,
       diff_json, meta_json, created_at, updated_at,
       queue_ms, io_wait_ms, ttft_ms, decode_ms, tool_calls_json, gate_verdict
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		input.runId,
		input.slug,
		spanId,
		input.parentSpanId ?? null,
		input.stage,
		lane,
		input.model ?? null,
		input.status || 'running',
		now,
		input.vramMb ?? null,
		input.summary || '',
		input.roleChip ?? null,
		input.gatePin ?? null,
		JSON.stringify(input.diff || {}),
		JSON.stringify(input.meta || {}),
		now,
		now,
		input.queueMs ?? null,
		input.ioWaitMs ?? null,
		input.ttftMs ?? null,
		input.decodeMs ?? null,
		JSON.stringify(input.toolCalls || []),
		input.gateVerdict ?? null,
	);
	const row = db.prepare(`SELECT * FROM pipeline_spans WHERE span_id = ?`).get(spanId) as
		| Record<string, unknown>
		| undefined;
	return row
		? rowToSpan(row)
		: {
				run_id: input.runId,
				slug: input.slug,
				span_id: spanId,
				parent_span_id: input.parentSpanId ?? null,
				stage: input.stage,
				lane,
				model: input.model || undefined,
				status: input.status || 'running',
				started_at: now,
				summary: input.summary || '',
				role_chip: input.roleChip ?? null,
				gate_pin: input.gatePin ?? null,
				gate_verdict: input.gateVerdict ?? null,
				tool_calls: input.toolCalls || null,
				diff: input.diff || null,
				meta: input.meta || null,
			};
}

export function endPipelineSpan(
	spanId: string,
	patch: {
		status?: PipelineSpanStatus;
		summary?: string;
		model?: string | null;
		vramMb?: number | null;
		roleChip?: string | null;
		gatePin?: string | null;
		diff?: Record<string, { before?: unknown; after?: unknown }> | null;
		meta?: Record<string, unknown> | null;
	} & SpanWriteExtras = {},
): PipelineSpan | null {
	if (!spanId) return null;
	try {
		const db = getProfilesStagingDb();
		ensurePipelineSpansTable(db);
		const prev = db.prepare(`SELECT * FROM pipeline_spans WHERE span_id = ?`).get(spanId) as
			| Record<string, unknown>
			| undefined;
		if (!prev) return null;
		const now = new Date().toISOString();
		const started = Date.parse(String(prev.started_at || ''));
		const duration = Number.isFinite(started) ? Math.max(0, Date.now() - started) : null;
		let metaJson: string | null = null;
		if (patch.meta) {
			let base: Record<string, unknown> = {};
			try {
				base = JSON.parse(String(prev.meta_json || '{}')) as Record<string, unknown>;
			} catch {
				base = {};
			}
			metaJson = JSON.stringify({ ...base, ...patch.meta });
		}
		db.prepare(
			`UPDATE pipeline_spans SET
         status = COALESCE(?, status),
         summary = COALESCE(?, summary),
         model = COALESCE(?, model),
         vram_mb = COALESCE(?, vram_mb),
         role_chip = COALESCE(?, role_chip),
         gate_pin = COALESCE(?, gate_pin),
         gate_verdict = COALESCE(?, gate_verdict),
         diff_json = COALESCE(?, diff_json),
         meta_json = COALESCE(?, meta_json),
         tool_calls_json = COALESCE(?, tool_calls_json),
         queue_ms = COALESCE(?, queue_ms),
         io_wait_ms = COALESCE(?, io_wait_ms),
         ttft_ms = COALESCE(?, ttft_ms),
         decode_ms = COALESCE(?, decode_ms),
         ended_at = ?,
         duration_ms = COALESCE(?, duration_ms),
         updated_at = ?
       WHERE span_id = ?`,
		).run(
			patch.status ?? null,
			patch.summary !== undefined ? patch.summary : null,
			patch.model !== undefined ? patch.model : null,
			patch.vramMb !== undefined ? patch.vramMb : null,
			patch.roleChip !== undefined ? patch.roleChip : null,
			patch.gatePin !== undefined ? patch.gatePin : null,
			patch.gateVerdict !== undefined ? patch.gateVerdict : null,
			patch.diff !== undefined ? JSON.stringify(patch.diff || {}) : null,
			metaJson,
			patch.toolCalls !== undefined ? JSON.stringify(patch.toolCalls || []) : null,
			patch.queueMs !== undefined ? patch.queueMs : null,
			patch.ioWaitMs !== undefined ? patch.ioWaitMs : null,
			patch.ttftMs !== undefined ? patch.ttftMs : null,
			patch.decodeMs !== undefined ? patch.decodeMs : null,
			now,
			duration,
			now,
			spanId,
		);
		const row = db.prepare(`SELECT * FROM pipeline_spans WHERE span_id = ?`).get(spanId) as
			| Record<string, unknown>
			| undefined;
		return row ? rowToSpan(row) : null;
	} catch {
		return null;
	}
}

export function patchPipelineSpan(
	spanId: string,
	patch: {
		status?: PipelineSpanStatus;
		summary?: string;
		model?: string | null;
		vramMb?: number | null;
		roleChip?: string | null;
		gatePin?: string | null;
		diff?: Record<string, { before?: unknown; after?: unknown }> | null;
	} & SpanWriteExtras,
): void {
	if (!spanId) return;
	try {
		const db = getProfilesStagingDb();
		ensurePipelineSpansTable(db);
		const now = new Date().toISOString();
		db.prepare(
			`UPDATE pipeline_spans SET
         status = COALESCE(?, status),
         summary = COALESCE(?, summary),
         model = COALESCE(?, model),
         vram_mb = COALESCE(?, vram_mb),
         role_chip = COALESCE(?, role_chip),
         gate_pin = COALESCE(?, gate_pin),
         gate_verdict = COALESCE(?, gate_verdict),
         diff_json = COALESCE(?, diff_json),
         tool_calls_json = COALESCE(?, tool_calls_json),
         queue_ms = COALESCE(?, queue_ms),
         io_wait_ms = COALESCE(?, io_wait_ms),
         ttft_ms = COALESCE(?, ttft_ms),
         decode_ms = COALESCE(?, decode_ms),
         updated_at = ?
       WHERE span_id = ?`,
		).run(
			patch.status ?? null,
			patch.summary !== undefined ? patch.summary : null,
			patch.model !== undefined ? patch.model : null,
			patch.vramMb !== undefined ? patch.vramMb : null,
			patch.roleChip !== undefined ? patch.roleChip : null,
			patch.gatePin !== undefined ? patch.gatePin : null,
			patch.gateVerdict !== undefined ? patch.gateVerdict : null,
			patch.diff !== undefined ? JSON.stringify(patch.diff || {}) : null,
			patch.toolCalls !== undefined ? JSON.stringify(patch.toolCalls || []) : null,
			patch.queueMs !== undefined ? patch.queueMs : null,
			patch.ioWaitMs !== undefined ? patch.ioWaitMs : null,
			patch.ttftMs !== undefined ? patch.ttftMs : null,
			patch.decodeMs !== undefined ? patch.decodeMs : null,
			now,
			spanId,
		);
	} catch {
		/* best-effort */
	}
}

export function listPipelineSpansForRun(runId: string): PipelineSpan[] {
	const db = getProfilesStagingDb();
	ensurePipelineSpansTable(db);
	const rows = db
		.prepare(`SELECT * FROM pipeline_spans WHERE run_id = ? ORDER BY seq ASC`)
		.all(runId) as Array<Record<string, unknown>>;
	return rows.map(rowToSpan);
}

export function listPipelineSpansAfter(
	afterSeq: number,
	limit = 100,
	filter?: { slug?: string | null; runId?: string | null },
): PipelineSpan[] {
	const db = getProfilesStagingDb();
	ensurePipelineSpansTable(db);
	const lim = Math.max(1, Math.min(500, Math.floor(limit) || 100));
	const slug = filter?.slug?.trim() || null;
	const runId = filter?.runId?.trim() || null;
	let rows: Array<Record<string, unknown>>;
	if (runId) {
		rows = db
			.prepare(
				`SELECT * FROM pipeline_spans WHERE seq > ? AND run_id = ? ORDER BY seq ASC LIMIT ?`,
			)
			.all(afterSeq, runId, lim) as Array<Record<string, unknown>>;
	} else if (slug) {
		rows = db
			.prepare(
				`SELECT * FROM pipeline_spans WHERE seq > ? AND slug = ? ORDER BY seq ASC LIMIT ?`,
			)
			.all(afterSeq, slug, lim) as Array<Record<string, unknown>>;
	} else {
		rows = db
			.prepare(`SELECT * FROM pipeline_spans WHERE seq > ? ORDER BY seq ASC LIMIT ?`)
			.all(afterSeq, lim) as Array<Record<string, unknown>>;
	}
	return rows.map(rowToSpan);
}

export function getLatestPipelineSpanSeq(): number {
	const db = getProfilesStagingDb();
	ensurePipelineSpansTable(db);
	const row = db.prepare(`SELECT MAX(seq) AS m FROM pipeline_spans`).get() as { m?: number } | undefined;
	return Number(row?.m || 0) || 0;
}

function jobToSummary(j: Record<string, unknown>, db: DatabaseSync): PipelineRunSummary {
	const runId = String(j.id);
	const slug = String(j.entity_slug || '');
	const agg = db
		.prepare(
			`SELECT
         COUNT(*) AS span_count,
         SUM(CASE WHEN status IN ('error', 'blocked') THEN 1 ELSE 0 END) AS error_count,
         SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running_count,
         MAX(model) AS any_model
       FROM pipeline_spans WHERE run_id = ?`,
		)
		.get(runId) as {
		span_count?: number;
		error_count?: number;
		running_count?: number;
		any_model?: string | null;
	};
	let model: string | null = agg?.any_model ? String(agg.any_model) : null;
	let coalescedInto: string | null = null;
	let dismissed = false;
	let cancelRequested = false;
	if (j.metrics_json) {
		try {
			const m = JSON.parse(String(j.metrics_json)) as {
				model?: string;
				coalescedInto?: string;
				dismissedAt?: string;
				cancelRequested?: boolean;
			};
			if (!model && m.model) model = String(m.model);
			if (m.coalescedInto) coalescedInto = String(m.coalescedInto);
			if (m.dismissedAt) dismissed = true;
			if (m.cancelRequested === true) cancelRequested = true;
		} catch {
			/* ignore */
		}
	}
	return {
		run_id: runId,
		slug,
		kind: String(j.kind || ''),
		status: String(j.status || ''),
		step: j.step != null ? String(j.step) : null,
		model,
		started_at: j.started_at != null ? String(j.started_at) : null,
		finished_at: j.finished_at != null ? String(j.finished_at) : null,
		updated_at: String(j.updated_at || ''),
		span_count: Number(agg?.span_count || 0),
		error_count: Number(agg?.error_count || 0),
		running_count: Number(agg?.running_count || 0),
		profile_type: slug.includes(':') ? slug.split(':')[0] : null,
		coalesced_into: coalescedInto,
		dismissed,
		cancel_requested: cancelRequested,
	};
}

export function listPipelineRuns(limit = 80): PipelineRunSummary[] {
	const db = getProfilesStagingDb();
	ensurePipelineSpansTable(db);
	const lim = Math.max(1, Math.min(200, Math.floor(limit) || 80));
	// Exclude dismissed / coalesced in SQL before LIMIT so closing a noisy slug
	// cannot crowd the recent window with bumped updated_at rows.
	const jobs = db
		.prepare(
			`SELECT id, kind, entity_slug, status, step, error, metrics_json, started_at, finished_at, updated_at
       FROM job_runs
       WHERE kind IN ('auto_research', 'hydrate_valuations', 'tenure', 'enrich', 'research_fill_all', 'sync_names')
         AND IFNULL(json_extract(metrics_json, '$.dismissedAt'), '') = ''
         AND IFNULL(json_extract(metrics_json, '$.coalescedInto'), '') = ''
       ORDER BY updated_at DESC
       LIMIT ?`,
		)
		.all(lim) as Array<Record<string, unknown>>;
	return jobs.map((j) => jobToSummary(j, db));
}

/** Synthetic slug for the gear Sync All Names job — one Pipeline Recent card. */
export const SYNC_ALL_NAMES_SLUG = 'system:sync-all-names';

export function formatSyncNamesReceiptStep(
	alignment: Record<string, unknown> | null | undefined,
): string {
	const ms = Number(alignment?.durationMs ?? 0);
	const alias = Number(alignment?.sameEntityAlias ?? 0);
	const nameText = Number(alignment?.possibleMatchNameOnly ?? 0);
	const upserted = Number(alignment?.totalUpserted ?? 0);
	const bits: string[] = [];
	if (alias > 0) bits.push(`${alias.toLocaleString()} same-entity alias`);
	if (nameText > 0) {
		bits.push(`${nameText.toLocaleString()} name/text match${nameText === 1 ? '' : 'es'}`);
	}
	const breakdown =
		bits.length > 0
			? `${bits.join(', ')} (${upserted.toLocaleString()} total)`
			: `${upserted.toLocaleString()} name/text match candidate${upserted === 1 ? '' : 's'}`;
	return `${(ms / 1000).toFixed(1)}s — ${breakdown}`;
}

/**
 * Durable Sync Names / Sync All Names receipt: one staging job + spine spans so
 * Pipeline Recent keeps a single card across refresh, with step text = details.
 */
export function recordSyncNamesPipelineReceipt(input: {
	scope: 'all' | 'profile';
	slug?: string | null;
	name?: string | null;
	/** Override card/step label (e.g. Nightly Sync Names). */
	label?: string | null;
	alignment: Record<string, unknown> | null | undefined;
}): { jobId: string; slug: string; step: string; summary: string } {
	const details = formatSyncNamesReceiptStep(input.alignment);
	const slug =
		input.scope === 'all'
			? SYNC_ALL_NAMES_SLUG
			: String(input.slug || '').trim() || SYNC_ALL_NAMES_SLUG;
	const label =
		String(input.label || '').trim() ||
		(input.scope === 'all'
			? 'Sync Names'
			: `Sync Names · ${String(input.name || slug).slice(0, 80)}`);
	const step = `${label} finished in ${details}`;
	const alias = Number(input.alignment?.sameEntityAlias ?? 0);
	const nameText = Number(input.alignment?.possibleMatchNameOnly ?? 0);
	const upserted = Number(input.alignment?.totalUpserted ?? 0);
	const durationMs = Number(input.alignment?.durationMs ?? 0);
	const metrics = {
		scope: input.scope,
		name: input.name || null,
		sameEntityAlias: alias,
		possibleMatchNameOnly: nameText,
		totalUpserted: upserted,
		durationMs,
		receipt: step,
	};

	const jobId = startStagingJob({
		kind: 'sync_names',
		entitySlug: slug,
		profileId: null,
		step,
		metrics,
	});

	try {
		const profileType = slug.includes(':') ? slug.split(':')[0] || null : 'system';
		const trace = new PipelineRunTrace({
			runId: jobId,
			slug,
			profileType,
			summary: step,
		});
		trace.orchestrate({
			kind: 'route',
			summary: input.scope === 'all' ? 'Sync All Names (DB text only)' : 'Sync Names (scoped)',
			status: 'ok',
			meta: metrics,
		});
		const aliasSpan = beginPipelineSpan({
			runId: jobId,
			slug,
			parentSpanId: trace.rootSpanId,
			stage: 'validate',
			lane: 'spine',
			status: 'running',
			summary: `Name / alias collisions · ${alias.toLocaleString()}`,
			roleChip: 'sync_names',
			meta: { phase: 'alias', sameEntityAlias: alias },
		});
		endPipelineSpan(aliasSpan.span_id, {
			status: 'ok',
			summary: `Name / alias collisions · ${alias.toLocaleString()}`,
			meta: { phase: 'alias', sameEntityAlias: alias },
		});
		const textSpan = beginPipelineSpan({
			runId: jobId,
			slug,
			parentSpanId: trace.rootSpanId,
			stage: 'synthesize',
			lane: 'spine',
			status: 'running',
			summary: `Name matches in DB text · ${nameText.toLocaleString()}`,
			roleChip: 'sync_names',
			meta: { phase: 'name_text', possibleMatchNameOnly: nameText },
		});
		endPipelineSpan(textSpan.span_id, {
			status: 'ok',
			summary: `Name matches in DB text · ${nameText.toLocaleString()}`,
			meta: { phase: 'name_text', possibleMatchNameOnly: nameText },
		});
		trace.complete({
			status: 'ok',
			summary: step,
			promoteSummary: `${upserted.toLocaleString()} candidates · ${details}`,
		});
	} catch {
		/* spans are best-effort — job row still lands in Recent */
	}

	finishStagingJob(jobId, {
		status: 'completed',
		step,
		metrics,
	});

	// Backdate started_at so Pipeline elapsed matches the real align duration
	// (receipt write itself is near-instant).
	if (durationMs > 0) {
		try {
			const db = getProfilesStagingDb();
			const started = new Date(Date.now() - durationMs).toISOString();
			db.prepare(
				`UPDATE job_runs SET started_at = ?, updated_at = updated_at WHERE id = ?`,
			).run(started, jobId);
		} catch {
			/* best-effort */
		}
	}

	return { jobId, slug, step, summary: step };
}

/**
 * Within one profile tab, keep every non-hydrate run, every in-flight hydrate,
 * and only the newest terminal hydrate_valuations (older hydrates stay in DB /
 * run history via coalesced_into filter + this display collapse).
 */
function collapseHydrateRunsForTab(runs: PipelineRunSummary[]): PipelineRunSummary[] {
	const nonHydrate: PipelineRunSummary[] = [];
	const hydrateLive: PipelineRunSummary[] = [];
	const hydrateTerminal: PipelineRunSummary[] = [];
	for (const r of runs) {
		if (r.kind !== 'hydrate_valuations') {
			nonHydrate.push(r);
			continue;
		}
		if (r.status === 'running' || r.status === 'queued' || r.running_count > 0) {
			hydrateLive.push(r);
		} else {
			hydrateTerminal.push(r);
		}
	}
	hydrateTerminal.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	const newestTerminal = hydrateTerminal[0] ? [hydrateTerminal[0]] : [];
	return [...nonHydrate, ...hydrateLive, ...newestTerminal].sort((a, b) =>
		b.updated_at.localeCompare(a.updated_at),
	);
}

/** Collapse to one tab per slug; runs stacked newest-first. */
export function listPipelineProfileTabs(limitRuns = 80): PipelineProfileTab[] {
	const runs = listPipelineRuns(limitRuns).filter(
		(r) => r.slug && !r.coalesced_into && !r.dismissed,
	);
	const bySlug = new Map<string, PipelineRunSummary[]>();
	for (const r of runs) {
		const list = bySlug.get(r.slug) || [];
		list.push(r);
		bySlug.set(r.slug, list);
	}
	const tabs: PipelineProfileTab[] = [];
	for (const [slug, list] of bySlug) {
		list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
		const visible = collapseHydrateRunsForTab(list);
		const active =
			visible.find((r) => r.running_count > 0 || r.status === 'running') || visible[0];
		if (!active) continue;
		const kinds = [...new Set(visible.map((r) => r.kind))];
		tabs.push({
			slug,
			profile_type: slug.includes(':') ? slug.split(':')[0] : null,
			run_count: visible.length,
			active_run_id: active.run_id,
			status: active.running_count > 0 ? 'running' : active.status,
			kinds,
			model: active.model,
			started_at: active.started_at,
			finished_at: active.finished_at,
			updated_at: visible[0]?.updated_at || active.updated_at,
			running_count: visible.reduce((n, r) => n + r.running_count, 0),
			error_count: visible.reduce((n, r) => n + r.error_count, 0),
			span_count: visible.reduce((n, r) => n + r.span_count, 0),
			runs: visible,
		});
	}
	tabs.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	return tabs;
}

export type CoalesceHydrateHit = {
	jobId: string;
	status: string;
	step: string | null;
	ageMs: number;
	/** Why the caller should attach to this job instead of minting a new tab run. */
	reason: 'running' | 'queued' | 'recent_terminal' | 'recent_noop';
	skippedReason: string | null;
};

const HYDRATE_NOOP_STEP_RE =
	/^(no_ticker|no_sec_cik|historical_no_deal_anchor|no_net_worth_metadata|coalesced_|rate_?limit)/i;

function hydrateCoalesceWindows(opts?: {
	windowMs?: number;
	noopWindowMs?: number;
}): { windowMs: number; noopWindowMs: number } {
	const envWindow = Number(process.env.HYDRATE_COALESCE_MS || '');
	const envNoop = Number(process.env.HYDRATE_COALESCE_NOOP_MS || '');
	const windowMs =
		opts?.windowMs != null && Number.isFinite(opts.windowMs)
			? Math.max(0, opts.windowMs)
			: Number.isFinite(envWindow) && envWindow > 0
				? envWindow
				: 10 * 60_000;
	const noopWindowMs =
		opts?.noopWindowMs != null && Number.isFinite(opts.noopWindowMs)
			? Math.max(0, opts.noopWindowMs)
			: Number.isFinite(envNoop) && envNoop > 0
				? envNoop
				: 30 * 60_000;
	return { windowMs, noopWindowMs };
}

/**
 * If an identical hydrate job is already running / queued, or finished inside the
 * coalesce window (longer for no-op skips), return that job so callers can attach
 * instead of minting another firm:… hydrate tab.
 */
export function findCoalesceHydrateJob(
	slug: string,
	coalesceWindowMsOrOpts: number | { windowMs?: number; noopWindowMs?: number } = 10 * 60_000,
): CoalesceHydrateHit | null {
	const opts =
		typeof coalesceWindowMsOrOpts === 'number'
			? { windowMs: coalesceWindowMsOrOpts }
			: coalesceWindowMsOrOpts || {};
	const { windowMs, noopWindowMs } = hydrateCoalesceWindows(opts);
	const db = getProfilesStagingDb();
	const row = db
		.prepare(
			`SELECT id, status, step, metrics_json, updated_at FROM job_runs
       WHERE kind = 'hydrate_valuations' AND entity_slug = ?
       ORDER BY updated_at DESC LIMIT 1`,
		)
		.get(slug) as
		| {
				id?: string;
				status?: string;
				step?: string | null;
				metrics_json?: string | null;
				updated_at?: string;
		  }
		| undefined;
	if (!row?.id) return null;
	const status = String(row.status || '');
	const step = row.step != null ? String(row.step) : null;
	let skippedReason: string | null = null;
	if (row.metrics_json) {
		try {
			const m = JSON.parse(String(row.metrics_json)) as { skippedReason?: string | null };
			if (m.skippedReason != null) skippedReason = String(m.skippedReason);
		} catch {
			/* ignore */
		}
	}
	const ts = Date.parse(String(row.updated_at || ''));
	const ageMs = Number.isFinite(ts) ? Math.max(0, Date.now() - ts) : Number.POSITIVE_INFINITY;

	if (status === 'running') {
		return { jobId: String(row.id), status, step, ageMs: Number.isFinite(ageMs) ? ageMs : 0, reason: 'running', skippedReason };
	}
	if (status === 'queued') {
		return { jobId: String(row.id), status, step, ageMs: Number.isFinite(ageMs) ? ageMs : 0, reason: 'queued', skippedReason };
	}

	const noop =
		status === 'skipped' ||
		HYDRATE_NOOP_STEP_RE.test(step || '') ||
		(skippedReason != null && HYDRATE_NOOP_STEP_RE.test(skippedReason));
	const limit = noop ? Math.max(windowMs, noopWindowMs) : windowMs;
	if (Number.isFinite(ageMs) && ageMs < limit) {
		return {
			jobId: String(row.id),
			status,
			step,
			ageMs,
			reason: noop ? 'recent_noop' : 'recent_terminal',
			skippedReason,
		};
	}
	return null;
}

/** Map auto-research step numbers → spine stage (1 = orchestrate control). */
export function stageForAutoResearchStep(stepNumber: number): PipelineStage {
	switch (stepNumber) {
		case 1:
			return 'orchestrate';
		case 2:
			return 'validate';
		case 3:
		case 4:
			return 'fetch';
		case 5:
		case 6:
			return 'synthesize';
		case 7:
			return 'tenure';
		case 8:
			return 'valuation';
		default:
			return 'validate';
	}
}

export function laneForModel(model: string | null | undefined): {
	lane: PipelineLane;
	roleChip: string;
} {
	const m = String(model || '').toLowerCase();
	if (!m) return { lane: 'spine', roleChip: 'tool-loop' };
	if (m.includes('deepseek') || m.includes('phi4-reasoning') || m.includes('reason')) {
		return { lane: 'llm_escalated', roleChip: 'escalation' };
	}
	if (m.includes('minicheck') || m.includes('fact')) {
		return { lane: 'llm_audit', roleChip: 'fact-check' };
	}
	if (m.includes('embed') || m.includes('nomic')) {
		return { lane: 'io_fanout', roleChip: 'embed' };
	}
	if (m.includes('vl') || m.includes('vision') || m.includes('qwen3-vl')) {
		return { lane: 'io_fanout', roleChip: 'ocr' };
	}
	if (m.includes('ornith')) {
		return { lane: 'llm_primary', roleChip: 'tool-loop' };
	}
	return { lane: 'llm_primary', roleChip: 'tool-loop' };
}

export function laneForIoProvider(provider: string | null | undefined): PipelineLane {
	return 'io_fanout';
}

/**
 * Live trace helper for one staging job / run_id.
 * Spine stages nest under root; IO/LLM forks nest under the open spine stage.
 */
export class PipelineRunTrace {
	readonly runId: string;
	readonly slug: string;
	readonly rootSpanId: string;
	private openSpineSpanId: string | null = null;
	private lastStage: PipelineStage | null = null;
	private routerModel: string | null = null;

	constructor(input: {
		runId: string;
		slug: string;
		profileType?: string | null;
		schemaVersion?: string | null;
		anchors?: Record<string, string | null | undefined>;
		summary?: string;
	}) {
		this.runId = input.runId;
		this.slug = input.slug;
		const anchorBits = Object.entries(input.anchors || {})
			.filter(([, v]) => v != null && String(v).trim())
			.map(([k, v]) => `${k}=${v}`)
			.join(' · ');
		const root = beginPipelineSpan({
			runId: input.runId,
			slug: input.slug,
			stage: 'orchestrate',
			lane: 'spine',
			status: 'running',
			summary:
				input.summary ||
				[
					input.slug,
					input.profileType ? `type=${input.profileType}` : null,
					input.schemaVersion ? `schema=${input.schemaVersion}` : null,
					anchorBits || null,
				]
					.filter(Boolean)
					.join(' · '),
			roleChip: 'spine',
			meta: { anchors: input.anchors || {}, schemaVersion: input.schemaVersion || null },
		});
		this.rootSpanId = root.span_id;
		this.openSpineSpanId = root.span_id;
		this.lastStage = 'orchestrate';
	}

	get currentSpineId(): string {
		return this.openSpineSpanId || this.rootSpanId;
	}

	get model(): string | null {
		return this.routerModel;
	}

	/** Control-plane span: route / escalate / gate — not buried in validate. */
	orchestrate(opts: {
		kind: 'route' | 'escalate' | 'gate' | 'vram';
		summary: string;
		model?: string | null;
		gatePin?: string | null;
		gateVerdict?: string | null;
		status?: PipelineSpanStatus;
		meta?: Record<string, unknown> | null;
	}): string {
		if (opts.model) this.routerModel = opts.model;
		const lane =
			opts.kind === 'escalate'
				? 'llm_escalated'
				: opts.kind === 'gate'
					? 'llm_audit'
					: 'spine';
		const span = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.rootSpanId,
			stage: 'orchestrate',
			lane,
			model: opts.model ?? this.routerModel,
			status: opts.status || 'running',
			summary: `orchestrate.${opts.kind}: ${opts.summary}`,
			roleChip: opts.kind,
			gatePin: opts.gatePin,
			gateVerdict: opts.gateVerdict,
			meta: opts.meta,
		});
		endPipelineSpan(span.span_id, {
			status: opts.status || 'ok',
			summary: `orchestrate.${opts.kind}: ${opts.summary}`,
			gateVerdict: opts.gateVerdict,
		});
		return span.span_id;
	}

	enterStage(
		stage: PipelineStage,
		opts: {
			summary: string;
			model?: string | null;
			lane?: PipelineLane;
			roleChip?: string | null;
			gatePin?: string | null;
			gateVerdict?: string | null;
			diff?: Record<string, { before?: unknown; after?: unknown }> | null;
			closePreviousStatus?: PipelineSpanStatus;
			queueMs?: number | null;
			toolCalls?: PipelineToolCall[] | null;
			meta?: Record<string, unknown> | null;
		},
	): string {
		if (this.openSpineSpanId && this.openSpineSpanId !== this.rootSpanId) {
			endPipelineSpan(this.openSpineSpanId, {
				status: opts.closePreviousStatus || 'ok',
			});
			this.openSpineSpanId = null;
		} else if (this.openSpineSpanId === this.rootSpanId && stage !== 'orchestrate') {
			/* keep root open until complete(); don't end it mid-run */
		}
		const modelLane = laneForModel(opts.model ?? this.routerModel);
		// Explicit lane wins — do not promote spine→llm_primary just because a model is set.
		// Callers use llmFork() for model swimlanes under the spine stage.
		const lane =
			opts.lane != null
				? normalizeLane(opts.lane)
				: opts.model
					? modelLane.lane
					: 'spine';
		const span = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.rootSpanId,
			stage,
			lane,
			model: opts.model ?? this.routerModel,
			status: 'running',
			summary: opts.summary,
			roleChip:
				opts.roleChip ??
				(lane === 'spine' || lane === 'trunk'
					? 'spine'
					: opts.model
						? modelLane.roleChip
						: 'spine'),
			gatePin: opts.gatePin,
			gateVerdict: opts.gateVerdict,
			diff: opts.diff,
			queueMs: opts.queueMs,
			toolCalls: opts.toolCalls,
			meta: opts.meta,
		});
		this.openSpineSpanId = span.span_id;
		this.lastStage = stage;
		if (opts.model) this.routerModel = opts.model;
		return span.span_id;
	}

	/** IO fan-out child under the current spine stage (searxng / kiwix / sec / redis…). */
	fanOut(opts: {
		stage?: PipelineStage;
		summary: string;
		provider?: string;
		toolCalls?: PipelineToolCall[] | null;
		ioWaitMs?: number | null;
		status?: PipelineSpanStatus;
		roleChip?: string | null;
	}): string {
		const span = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.currentSpineId,
			stage: opts.stage || this.lastStage || 'fetch',
			lane: 'io_fanout',
			status: 'running',
			summary: opts.summary,
			roleChip: opts.roleChip || opts.provider || 'io',
			toolCalls: opts.toolCalls,
			ioWaitMs: opts.ioWaitMs,
			meta: opts.provider ? { provider: opts.provider } : null,
		});
		if (opts.status && opts.status !== 'running') {
			endPipelineSpan(span.span_id, {
				status: opts.status,
				summary: opts.summary,
				toolCalls: opts.toolCalls,
				ioWaitMs: opts.ioWaitMs,
			});
		}
		return span.span_id;
	}

	/** LLM swimlane under current spine (primary / escalated / audit). */
	llmFork(opts: {
		stage?: PipelineStage;
		model: string;
		summary: string;
		roleChip?: string | null;
		gatePin?: string | null;
		ttftMs?: number | null;
		decodeMs?: number | null;
		status?: PipelineSpanStatus;
	}): string {
		const { lane, roleChip } = laneForModel(opts.model);
		const span = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.currentSpineId,
			stage: opts.stage || this.lastStage || 'synthesize',
			lane,
			model: opts.model,
			status: opts.status || 'running',
			summary: opts.summary,
			roleChip: opts.roleChip || roleChip,
			gatePin:
				opts.gatePin ||
				(lane === 'llm_escalated'
					? 'RESEARCH_HEAVY_REASON_AUTO / VRAM contest possible'
					: null),
			ttftMs: opts.ttftMs,
			decodeMs: opts.decodeMs,
		});
		return span.span_id;
	}

	fork(opts: {
		stage: PipelineStage;
		lane: PipelineLane;
		model?: string;
		summary: string;
		roleChip?: string | null;
		gatePin?: string | null;
		status?: PipelineSpanStatus;
		toolCalls?: PipelineToolCall[] | null;
	}): string {
		const span = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.currentSpineId,
			stage: opts.stage,
			lane: normalizeLane(opts.lane),
			model: opts.model,
			status: opts.status || 'running',
			summary: opts.summary,
			roleChip: opts.roleChip ?? (opts.model ? laneForModel(opts.model).roleChip : null),
			gatePin: opts.gatePin,
			toolCalls: opts.toolCalls,
		});
		return span.span_id;
	}

	complete(opts: {
		status?: PipelineSpanStatus;
		summary?: string;
		promoteSummary?: string;
		diff?: Record<string, { before?: unknown; after?: unknown }> | null;
		gateVerdict?: string | null;
	} = {}): void {
		if (this.openSpineSpanId && this.openSpineSpanId !== this.rootSpanId) {
			endPipelineSpan(this.openSpineSpanId, {
				status: opts.status === 'error' ? 'error' : 'ok',
				summary: opts.summary,
			});
			this.openSpineSpanId = null;
		}
		endPipelineSpan(this.rootSpanId, {
			status: opts.status || 'ok',
		});
		const receipt = beginPipelineSpan({
			runId: this.runId,
			slug: this.slug,
			parentSpanId: this.rootSpanId,
			stage: 'promote',
			lane: 'spine',
			status: 'running',
			summary: opts.promoteSummary || opts.summary || 'Promote / completion receipt',
			roleChip: 'receipt',
			diff: opts.diff,
			gateVerdict: opts.gateVerdict,
		});
		endPipelineSpan(receipt.span_id, {
			status: opts.status || 'ok',
			summary: opts.promoteSummary || opts.summary || 'Promote / completion receipt',
			diff: opts.diff,
			gateVerdict: opts.gateVerdict,
		});
	}
}
