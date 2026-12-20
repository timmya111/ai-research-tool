'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OllamaActiveProfile } from '@/lib/research/ollamaActiveWork';
import type {
	PipelineLane,
	PipelineProfileTab,
	PipelineRunSummary,
	PipelineSpan,
	PipelineSpanStatus,
	PipelineToolCall,
} from '@/lib/research/profiles/pipelineSpans';

type RunDetail = {
	run: PipelineRunSummary;
	spans: PipelineSpan[];
	job?: {
		id: unknown;
		kind: unknown;
		profileId: unknown;
		error: unknown;
		metrics: Record<string, unknown>;
	} | null;
};

function statusDotClass(status: string): string {
	const s = status.toLowerCase();
	if (s === 'running' || s === 'queued') return 'pipe-tel__dot pipe-tel__dot--running';
	if (s === 'failed' || s === 'error' || s === 'blocked') return 'pipe-tel__dot pipe-tel__dot--error';
	if (s === 'completed' || s === 'ok' || s === 'promoted' || s === 'skipped') return 'pipe-tel__dot pipe-tel__dot--ok';
	if (s === 'evicted' || s === 'escalated') return 'pipe-tel__dot pipe-tel__dot--warn';
	return 'pipe-tel__dot';
}

function spanStatusClass(status: PipelineSpanStatus): string {
	return `pipe-tel__node-status pipe-tel__node-status--${status}`;
}

function laneClass(lane: PipelineLane): string {
	return `pipe-tel__node pipe-tel__node--${lane}`;
}

function formatElapsed(startedAt: string | null | undefined, finishedAt?: string | null): string {
	if (!startedAt) return '—';
	const start = Date.parse(startedAt);
	if (!Number.isFinite(start)) return '—';
	const end = finishedAt ? Date.parse(finishedAt) : Date.now();
	const ms = Math.max(0, (Number.isFinite(end) ? end : Date.now()) - start);
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const m = Math.floor(ms / 60_000);
	const s = Math.floor((ms % 60_000) / 1000);
	return `${m}m ${s}s`;
}

function formatDuration(ms?: number | null): string {
	if (ms == null || !Number.isFinite(ms)) return '';
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${(ms / 60_000).toFixed(1)}m`;
}

function profileHref(slug: string): string {
	const parts = String(slug || '').split(':');
	if (parts.length >= 2) {
		return `/profiles/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts.slice(1).join(':'))}`;
	}
	return `/profiles/${encodeURIComponent(slug)}`;
}

function graphHref(slug: string): string {
	const parts = String(slug || '').split(':');
	if (parts.length >= 2) {
		return `/profiles/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts.slice(1).join(':'))}/graph`;
	}
	return '/profiles';
}

function shortRunId(id: string): string {
	return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

function WaitSplitBar({ span }: { span: PipelineSpan }) {
	const parts = [
		{ key: 'queue', ms: span.queue_ms, cls: 'pipe-tel__wait--queue' },
		{ key: 'io', ms: span.io_wait_ms, cls: 'pipe-tel__wait--io' },
		{ key: 'ttft', ms: span.ttft_ms, cls: 'pipe-tel__wait--ttft' },
		{ key: 'decode', ms: span.decode_ms, cls: 'pipe-tel__wait--decode' },
	].filter((p) => p.ms != null && p.ms > 0);
	const total =
		parts.reduce((n, p) => n + (p.ms || 0), 0) ||
		(span.duration_ms && span.duration_ms > 0 ? span.duration_ms : 0);
	if (!total && span.status === 'running') {
		return (
			<div className="pipe-tel__wait" title="In flight">
				<span className="pipe-tel__wait-seg pipe-tel__wait--live" style={{ width: '100%' }}>
					live
				</span>
			</div>
		);
	}
	if (!total) return null;
	const segs =
		parts.length > 0
			? parts
			: [{ key: 'total', ms: span.duration_ms || 0, cls: 'pipe-tel__wait--total' }];
	return (
		<div
			className="pipe-tel__wait"
			title={segs.map((s) => `${s.key} ${formatDuration(s.ms)}`).join(' · ')}
		>
			{segs.map((s) => (
				<span
					key={s.key}
					className={`pipe-tel__wait-seg ${s.cls}`}
					style={{ width: `${Math.max(4, ((s.ms || 0) / total) * 100)}%` }}
				>
					{formatDuration(s.ms)}
				</span>
			))}
		</div>
	);
}

function DiffPreview({ diff }: { diff: Record<string, { before?: unknown; after?: unknown }> }) {
	const entries = Object.entries(diff);
	if (!entries.length) return null;
	return (
		<ul className="pipe-tel__diff">
			{entries.map(([field, v]) => (
				<li key={field}>
					<code>{field}</code>:{' '}
					<span className="pipe-tel__diff-before">{String(v.before ?? '∅')}</span>
					{' → '}
					<span className="pipe-tel__diff-after">{String(v.after ?? '∅')}</span>
				</li>
			))}
		</ul>
	);
}

function ToolCallsList({ calls }: { calls: PipelineToolCall[] }) {
	return (
		<ul className="pipe-tel__tools">
			{calls.map((c, i) => (
				<li key={`${c.tool || c.provider || 't'}-${i}`}>
					<strong>{c.tool || c.provider || 'call'}</strong>
					{c.query ? <span> q={c.query}</span> : null}
					{c.httpStatus != null ? <span> HTTP {c.httpStatus}</span> : null}
					{c.cache ? <span> cache:{c.cache}</span> : null}
					{c.rows != null ? <span> rows:{c.rows}</span> : null}
					{c.durationMs != null ? <span> {formatDuration(c.durationMs)}</span> : null}
					{c.ok === false ? <span className="pipe-tel__tools-bad"> fail</span> : null}
					{c.error ? <span className="pipe-tel__tools-bad"> {c.error}</span> : null}
				</li>
			))}
		</ul>
	);
}

function SpanNode({
	span,
	isRoot,
	depth,
	selected,
	onSelect,
	children,
}: {
	span: PipelineSpan;
	isRoot?: boolean;
	depth: number;
	selected: boolean;
	onSelect: (span: PipelineSpan) => void;
	children?: ReactNode;
}) {
	const isFork = span.lane !== 'spine' && span.lane !== 'trunk';
	return (
		<div
			className={`pipe-tel__step${isFork ? ' pipe-tel__step--fork' : ''}${isRoot ? ' pipe-tel__step--root' : ''}`}
			style={{ marginLeft: depth > 0 ? Math.min(depth, 4) * 12 : 0 }}
		>
			<button
				type="button"
				className={`${laneClass(span.lane)}${isRoot ? ' pipe-tel__node--root' : ''}${selected ? ' pipe-tel__node--selected' : ''}`}
				onClick={() => onSelect(span)}
				title="Open inspector"
			>
				<div className="pipe-tel__node-rail" aria-hidden />
				<div className="pipe-tel__node-body">
					<div className="pipe-tel__node-top">
						<span className="pipe-tel__stage">{span.stage}</span>
						<span className={spanStatusClass(span.status)}>{span.status}</span>
						<span className="pipe-tel__lane-tag">{span.lane}</span>
						{span.duration_ms != null ? (
							<span className="pipe-tel__dur">{formatDuration(span.duration_ms)}</span>
						) : span.status === 'running' ? (
							<span className="pipe-tel__dur">live</span>
						) : null}
					</div>
					<p className="pipe-tel__summary">{span.summary || '—'}</p>
					<WaitSplitBar span={span} />
					<div className="pipe-tel__chips">
						{span.model ? <span className="pipe-tel__chip pipe-tel__chip--model">{span.model}</span> : null}
						{span.role_chip ? <span className="pipe-tel__chip">{span.role_chip}</span> : null}
						{span.gate_verdict ? (
							<span className="pipe-tel__chip pipe-tel__chip--gate">{span.gate_verdict}</span>
						) : null}
						{span.gate_pin ? (
							<span className="pipe-tel__chip pipe-tel__chip--gate" title={span.gate_pin}>
								⚠ {span.gate_pin}
							</span>
						) : null}
						{span.tool_calls?.length ? (
							<span className="pipe-tel__chip">{span.tool_calls.length} tool call(s)</span>
						) : null}
						{span.status === 'evicted' ? (
							<span className="pipe-tel__chip pipe-tel__chip--evict">VRAM eviction</span>
						) : null}
					</div>
				</div>
			</button>
			{children}
		</div>
	);
}

function TrunkTree({
	spans,
	selectedId,
	onSelect,
}: {
	spans: PipelineSpan[];
	selectedId: string | null;
	onSelect: (span: PipelineSpan) => void;
}) {
	const byParent = useMemo(() => {
		const map = new Map<string | null, PipelineSpan[]>();
		for (const s of spans) {
			const key = s.parent_span_id;
			const list = map.get(key) || [];
			list.push(s);
			map.set(key, list);
		}
		for (const list of map.values()) {
			list.sort((a, b) => (a.seq || 0) - (b.seq || 0));
		}
		return map;
	}, [spans]);

	const roots = byParent.get(null)?.length
		? byParent.get(null)!
		: spans.filter((s) => !s.parent_span_id || !spans.some((p) => p.span_id === s.parent_span_id));

	const renderChildren = (parentId: string, depth: number): ReactNode => {
		const kids = byParent.get(parentId) || [];
		if (!kids.length) return null;
		const spine = kids.filter((k) => k.lane === 'spine' || k.lane === 'trunk');
		const forks = kids.filter((k) => k.lane !== 'spine' && k.lane !== 'trunk');
		return (
			<>
				{spine.map((s) => (
					<SpanNode
						key={s.span_id}
						span={s}
						depth={depth}
						selected={selectedId === s.span_id}
						onSelect={onSelect}
					>
						{renderChildren(s.span_id, depth + 1)}
					</SpanNode>
				))}
				{forks.length > 0 ? (
					<div className="pipe-tel__forks">
						{forks.map((s) => (
							<SpanNode
								key={s.span_id}
								span={s}
								depth={depth}
								selected={selectedId === s.span_id}
								onSelect={onSelect}
							>
								{renderChildren(s.span_id, depth + 1)}
							</SpanNode>
						))}
					</div>
				) : null}
			</>
		);
	};

	if (!spans.length) {
		return (
			<p className="pipe-tel__empty">
				No spans yet for this run. Stages appear as the mesh advances (spine + IO/LLM forks).
			</p>
		);
	}

	return (
		<div className="pipe-tel__tree">
			{roots.map((r) => (
				<SpanNode
					key={r.span_id}
					span={r}
					isRoot
					depth={0}
					selected={selectedId === r.span_id}
					onSelect={onSelect}
				>
					{renderChildren(r.span_id, 1)}
				</SpanNode>
			))}
		</div>
	);
}

function OrchestratorStrip({
	run,
	spans,
	jobMetrics,
}: {
	run: PipelineRunSummary;
	spans: PipelineSpan[];
	jobMetrics?: Record<string, unknown> | null;
}) {
	const orch = spans.filter((s) => s.stage === 'orchestrate');
	const route = [...orch].reverse().find((s) => s.role_chip === 'route' || s.summary.includes('route'));
	const escalate = [...orch].reverse().find((s) => s.lane === 'llm_escalated' || s.role_chip === 'escalate');
	const gate = [...orch].reverse().find((s) => s.lane === 'llm_audit' || s.role_chip === 'gate');
	const primary =
		run.model ||
		[...spans].reverse().find((s) => s.lane === 'llm_primary' || s.model?.includes('ornith'))?.model ||
		null;
	const runningIo = spans.filter((s) => s.lane === 'io_fanout' && s.status === 'running').length;
	const runningLlm = spans.filter(
		(s) =>
			(s.lane === 'llm_primary' || s.lane === 'llm_escalated' || s.lane === 'llm_audit') &&
			s.status === 'running',
	).length;

	return (
		<div className="pipe-tel__orch" aria-label="Control and orchestrator">
			<div className="pipe-tel__orch-row">
				<span className="pipe-tel__orch-label">Router</span>
				<span className="pipe-tel__pill pipe-tel__pill--model">{primary || '—'}</span>
				{escalate ? (
					<span className="pipe-tel__pill pipe-tel__pill--warn">
						escalated → {escalate.model || 'reasoner'}
					</span>
				) : (
					<span className="pipe-tel__pill">no heavy-reason fork</span>
				)}
				{gate ? (
					<span className="pipe-tel__pill">minicheck gate</span>
				) : (
					<span className="pipe-tel__pill">audit idle</span>
				)}
			</div>
			<div className="pipe-tel__orch-row">
				<span className="pipe-tel__orch-label">Policy</span>
				<span className="pipe-tel__pill" title={String(jobMetrics?.hint || '')}>
					{route?.summary?.replace(/^orchestrate\.route:\s*/i, '') || run.step || run.kind}
				</span>
				<span className="pipe-tel__pill">
					concurrency · IO {runningIo} · LLM {runningLlm}
				</span>
				<span className="pipe-tel__pill">kind {run.kind.replace(/_/g, ' ')}</span>
			</div>
		</div>
	);
}

function InspectorDrawer({ span, onClose }: { span: PipelineSpan | null; onClose: () => void }) {
	if (!span) return null;
	const anchors = (span.meta?.anchors || null) as Record<string, unknown> | null;
	return (
		<aside className="pipe-tel__inspector" aria-label="Span inspector">
			<div className="pipe-tel__inspector-head">
				<strong>Inspector</strong>
				<button type="button" className="pipe-tel__btn" onClick={onClose}>
					Close
				</button>
			</div>
			<p className="pipe-tel__inspector-sum">{span.summary}</p>
			<dl className="pipe-tel__inspector-dl">
				<div>
					<dt>stage / lane</dt>
					<dd>
						{span.stage} · {span.lane}
					</dd>
				</div>
				<div>
					<dt>status</dt>
					<dd>{span.status}</dd>
				</div>
				{span.model ? (
					<div>
						<dt>model</dt>
						<dd>{span.model}</dd>
					</div>
				) : null}
				{span.gate_verdict ? (
					<div>
						<dt>gate verdict</dt>
						<dd>{span.gate_verdict}</dd>
					</div>
				) : null}
				{span.gate_pin ? (
					<div>
						<dt>gate pin</dt>
						<dd>{span.gate_pin}</dd>
					</div>
				) : null}
				<div>
					<dt>timing</dt>
					<dd>
						{[
							span.queue_ms != null ? `queue ${formatDuration(span.queue_ms)}` : null,
							span.io_wait_ms != null ? `io ${formatDuration(span.io_wait_ms)}` : null,
							span.ttft_ms != null ? `ttft ${formatDuration(span.ttft_ms)}` : null,
							span.decode_ms != null ? `decode ${formatDuration(span.decode_ms)}` : null,
							span.duration_ms != null ? `total ${formatDuration(span.duration_ms)}` : null,
						]
							.filter(Boolean)
							.join(' · ') || '—'}
					</dd>
				</div>
			</dl>
			{anchors && Object.keys(anchors).length ? (
				<div className="pipe-tel__inspector-block">
					<h3>Anchors / context</h3>
					<ul>
						{Object.entries(anchors).map(([k, v]) =>
							v != null && String(v) ? (
								<li key={k}>
									<code>{k}</code> = {String(v)}
								</li>
							) : null,
						)}
					</ul>
				</div>
			) : null}
			{span.tool_calls?.length ? (
				<div className="pipe-tel__inspector-block">
					<h3>Tool call trace</h3>
					<ToolCallsList calls={span.tool_calls} />
				</div>
			) : null}
			{span.diff && Object.keys(span.diff).length ? (
				<div className="pipe-tel__inspector-block">
					<h3>Diff / gate receipt</h3>
					<DiffPreview diff={span.diff} />
				</div>
			) : null}
		</aside>
	);
}

function tabIsLive(t: PipelineProfileTab): boolean {
	return t.running_count > 0 || t.status === 'running' || t.status === 'queued';
}

function statusLabel(t: PipelineProfileTab): string {
	if (tabIsLive(t)) return t.status === 'queued' ? 'Queued' : 'Running';
	const s = String(t.status || '').toLowerCase();
	if (s === 'completed' || s === 'ok' || s === 'promoted') return 'Complete';
	if (s === 'cancelled') return 'Stopped';
	if (s === 'skipped') return 'Skipped';
	if (s === 'failed' || s === 'error') return 'Failed';
	return t.status || 'Idle';
}

export default function PipelineTelemetryClient() {
	const [tabs, setTabs] = useState<PipelineProfileTab[]>([]);
	const [activeItems, setActiveItems] = useState<OllamaActiveProfile[]>([]);
	const [activeSlug, setActiveSlug] = useState<string | null>(null);
	const [activeRunId, setActiveRunId] = useState<string | null>(null);
	const [detail, setDetail] = useState<RunDetail | null>(null);
	const [selectedSpan, setSelectedSpan] = useState<PipelineSpan | null>(null);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [sseOk, setSseOk] = useState(false);
	const [tick, setTick] = useState(0);
	const [busySlug, setBusySlug] = useState<string | null>(null);
	const [clearingRecent, setClearingRecent] = useState(false);
	const activeSlugRef = useRef<string | null>(null);
	const activeRunIdRef = useRef<string | null>(null);
	activeSlugRef.current = activeSlug;
	activeRunIdRef.current = activeRunId;

	const activeTab = useMemo(
		() => tabs.find((t) => t.slug === activeSlug) || null,
		[tabs, activeSlug],
	);

	const recentTabs = useMemo(() => tabs.filter((t) => !tabIsLive(t)), [tabs]);
	/** Distinct profiles in flight — same number as the top Ollama "{n} active". */
	const runningActiveCount = activeItems.length;

	const tabBySlug = useMemo(() => {
		const m = new Map<string, PipelineProfileTab>();
		for (const t of tabs) m.set(t.slug, t);
		return m;
	}, [tabs]);

	const loadTabs = useCallback(async (): Promise<PipelineProfileTab[]> => {
		try {
			const res = await fetch('/api/profiles/pipeline/runs?limit=80', { cache: 'no-store' });
			const data = (await res.json()) as {
				ok?: boolean;
				tabs?: PipelineProfileTab[];
				activeItems?: OllamaActiveProfile[];
				activeCount?: number;
				error?: string;
			};
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			const list = data.tabs || [];
			setTabs(list);
			setActiveItems(Array.isArray(data.activeItems) ? data.activeItems : []);
			setActiveSlug((prev) => {
				if (prev && list.some((t) => t.slug === prev)) return prev;
				const fromActive = (data.activeItems || [])[0]?.targetSlug;
				if (fromActive && list.some((t) => t.slug === fromActive)) return fromActive;
				return list[0]?.slug || null;
			});
			setError(null);
			return list;
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
			return [];
		} finally {
			setLoading(false);
		}
	}, []);

	const loadDetail = useCallback(async (runId: string) => {
		try {
			const res = await fetch(`/api/profiles/pipeline/runs/${encodeURIComponent(runId)}`, {
				cache: 'no-store',
			});
			const data = (await res.json()) as RunDetail & { ok?: boolean; error?: string };
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			setDetail({ run: data.run, spans: data.spans || [], job: data.job });
			setError(null);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);

	useEffect(() => {
		void loadTabs();
	}, [loadTabs]);

	// Keep Running count in lockstep with the top Ollama "{n} active" strip.
	useEffect(() => {
		const t = window.setInterval(() => {
			void loadTabs();
		}, 4000);
		return () => window.clearInterval(t);
	}, [loadTabs]);

	// When slug changes, pick its active (or newest) run.
	useEffect(() => {
		if (!activeTab) {
			setActiveRunId(null);
			setDetail(null);
			setSelectedSpan(null);
			return;
		}
		setActiveRunId((prev) => {
			if (prev && activeTab.runs.some((r) => r.run_id === prev)) return prev;
			return activeTab.active_run_id;
		});
		setHistoryOpen(false);
		setSelectedSpan(null);
	}, [activeTab]);

	useEffect(() => {
		if (!activeRunId) {
			setDetail(null);
			return;
		}
		void loadDetail(activeRunId);
	}, [activeRunId, loadDetail]);

	useEffect(() => {
		const t = window.setInterval(() => setTick((n) => n + 1), 1000);
		return () => window.clearInterval(t);
	}, []);

	// SSE filtered by slug so all runs under the profile tab stay warm.
	useEffect(() => {
		if (!activeSlug || typeof EventSource === 'undefined') {
			setSseOk(false);
			return;
		}
		let closed = false;
		let es: EventSource | null = null;
		let spanAfter = 0;
		let debounce: number | null = null;

		const open = () => {
			if (closed) return;
			const q = new URLSearchParams({ slug: activeSlug });
			if (spanAfter > 0) q.set('spanAfter', String(spanAfter));
			es = new EventSource(`/api/profiles/events/stream?${q.toString()}`);
			es.addEventListener('ready', (ev) => {
				if (closed) return;
				setSseOk(true);
				try {
					const data = JSON.parse(String((ev as MessageEvent).data || '{}')) as {
						spanAfter?: number;
					};
					if (typeof data.spanAfter === 'number') spanAfter = data.spanAfter;
				} catch {
					/* ignore */
				}
			});
			es.addEventListener('pipeline', (ev) => {
				if (closed) return;
				try {
					const data = JSON.parse(String((ev as MessageEvent).data || '{}')) as {
						seq?: number;
					};
					if (typeof data.seq === 'number' && data.seq > spanAfter) spanAfter = data.seq;
					if (debounce != null) window.clearTimeout(debounce);
					debounce = window.setTimeout(() => {
						debounce = null;
						void loadTabs();
						const id = activeRunIdRef.current;
						if (id) void loadDetail(id);
					}, 400);
				} catch {
					/* ignore */
				}
			});
			es.onerror = () => {
				setSseOk(false);
				try {
					es?.close();
				} catch {
					/* ignore */
				}
				es = null;
				if (closed) return;
				window.setTimeout(open, 4000);
			};
		};

		open();
		return () => {
			closed = true;
			setSseOk(false);
			if (debounce != null) window.clearTimeout(debounce);
			try {
				es?.close();
			} catch {
				/* ignore */
			}
		};
	}, [activeSlug, loadDetail, loadTabs]);

	const controlRun = useCallback(
		async (runId: string, slug: string, action: 'stop' | 'dismiss' | 'close') => {
			setBusySlug(slug);
			setError(null);
			try {
				const res = await fetch(
					`/api/profiles/pipeline/runs/${encodeURIComponent(runId)}/control`,
					{
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ action, scope: 'slug' }),
					},
				);
				const data = (await res.json()) as { ok?: boolean; error?: string };
				if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
				const list = await loadTabs();
				if (action === 'close' || action === 'dismiss') {
					const next =
						list.find((t) => t.slug !== slug)?.slug || list[0]?.slug || null;
					setActiveSlug(next);
					if (!next || next !== slug) {
						setSelectedSpan(null);
					}
				} else if (activeRunIdRef.current) {
					await loadDetail(activeRunIdRef.current);
				}
			} catch (e: unknown) {
				setError(e instanceof Error ? e.message : String(e));
			} finally {
				setBusySlug(null);
			}
		},
		[loadDetail, loadTabs],
	);

	const clearRecent = useCallback(async () => {
		if (!recentTabs.length || clearingRecent) return;
		const n = recentTabs.length;
		if (
			typeof window !== 'undefined' &&
			!window.confirm(`Clear all ${n} completed / recent pipeline profile${n === 1 ? '' : 's'}? Running jobs stay.`)
		) {
			return;
		}
		setClearingRecent(true);
		setError(null);
		try {
			const res = await fetch('/api/profiles/pipeline/runs', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'clear_completed' }),
			});
			const data = (await res.json()) as {
				ok?: boolean;
				error?: string;
				dismissed?: number;
				tabs?: PipelineProfileTab[];
				activeItems?: OllamaActiveProfile[];
			};
			if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
			const list = data.tabs || (await loadTabs());
			if (data.tabs) {
				setTabs(list);
				setLoading(false);
			}
			if (Array.isArray(data.activeItems)) setActiveItems(data.activeItems);
			const keep =
				list.find((t) => tabIsLive(t))?.slug || list[0]?.slug || null;
			setActiveSlug(keep);
			if (!keep) {
				setActiveRunId(null);
				setDetail(null);
				setSelectedSpan(null);
			}
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setClearingRecent(false);
		}
	}, [clearingRecent, loadTabs, recentTabs.length]);

	const active = detail?.run;
	const slug = active?.slug || activeSlug || '';
	void tick;

	const renderRailCard = (t: PipelineProfileTab) => {
		const selected = t.slug === activeSlug;
		const live = tabIsLive(t);
		const label = statusLabel(t);
		const busy = busySlug === t.slug;
		return (
			<article
				key={t.slug}
				className={
					selected
						? 'pipe-tel__rail-card pipe-tel__rail-card--on'
						: live
							? 'pipe-tel__rail-card pipe-tel__rail-card--live'
							: 'pipe-tel__rail-card'
				}
			>
				<div className="pipe-tel__rail-top">
					<button
						type="button"
						className="pipe-tel__rail-select pipe-tel__rail-select--inline"
						onClick={() => setActiveSlug(t.slug)}
						title={t.kinds.join(', ')}
					>
						<span className={statusDotClass(live ? 'running' : t.status)} />
						<span
							className={
								live
									? 'pipe-tel__rail-badge pipe-tel__rail-badge--live'
									: t.status === 'completed' || t.status === 'ok'
										? 'pipe-tel__rail-badge pipe-tel__rail-badge--ok'
										: t.status === 'cancelled'
											? 'pipe-tel__rail-badge pipe-tel__rail-badge--warn'
											: t.status === 'failed' || t.status === 'error'
												? 'pipe-tel__rail-badge pipe-tel__rail-badge--err'
												: 'pipe-tel__rail-badge'
							}
						>
							{label}
						</span>
					</button>
					<button
						type="button"
						className="pipe-tel__rail-x"
						disabled={busy}
						onClick={() => void controlRun(t.active_run_id, t.slug, 'close')}
						title={live ? 'Stop process and dismiss' : 'Dismiss'}
						aria-label={live ? `Stop and dismiss ${t.slug}` : `Dismiss ${t.slug}`}
					>
						{busy ? '…' : '×'}
					</button>
				</div>
				<button
					type="button"
					className="pipe-tel__rail-select"
					onClick={() => setActiveSlug(t.slug)}
					title={t.kinds.join(', ')}
				>
					<div className="pipe-tel__rail-slug">{t.slug}</div>
					<div className="pipe-tel__rail-meta">
						{(t.kinds[0] || 'pipeline').replace(/_/g, ' ')}
						{t.run_count > 1 ? ` · ×${t.run_count}` : ''}
						{' · '}
						{formatElapsed(t.started_at, t.finished_at)}
						{t.model ? ` · ${t.model}` : ''}
					</div>
					{t.runs[0]?.step ? (
						<div className="pipe-tel__rail-step">{t.runs[0].step}</div>
					) : null}
				</button>
				{live ? (
					<div className="pipe-tel__rail-actions">
						<button
							type="button"
							className="pipe-tel__btn pipe-tel__btn--danger"
							disabled={busy}
							onClick={() => void controlRun(t.active_run_id, t.slug, 'stop')}
						>
							{busy ? 'Stopping…' : 'Stop'}
						</button>
					</div>
				) : null}
			</article>
		);
	};

	const renderActiveCard = (item: OllamaActiveProfile) => {
		const slug = item.targetSlug;
		const tab = tabBySlug.get(slug);
		const selected = slug === activeSlug;
		const busy = busySlug === slug;
		const kindLabel = item.kinds.map((k) => k.replace(/_/g, ' ')).join(' · ');
		const onSelect = () => setActiveSlug(slug);
		return (
			<article
				key={item.key}
				className={
					selected
						? 'pipe-tel__rail-card pipe-tel__rail-card--on pipe-tel__rail-card--live'
						: 'pipe-tel__rail-card pipe-tel__rail-card--live'
				}
			>
				<div className="pipe-tel__rail-top">
					<button
						type="button"
						className="pipe-tel__rail-select pipe-tel__rail-select--inline"
						onClick={onSelect}
						title={item.title}
					>
						<span className={statusDotClass('running')} />
						<span className="pipe-tel__rail-badge pipe-tel__rail-badge--live">Running</span>
					</button>
					{tab ? (
						<button
							type="button"
							className="pipe-tel__rail-x"
							disabled={busy}
							onClick={() => void controlRun(tab.active_run_id, tab.slug, 'close')}
							title="Stop process and dismiss"
							aria-label={`Stop and dismiss ${tab.slug}`}
						>
							{busy ? '…' : '×'}
						</button>
					) : null}
				</div>
				<button
					type="button"
					className="pipe-tel__rail-select"
					onClick={onSelect}
					title={item.title}
				>
					<div className="pipe-tel__rail-slug">{slug}</div>
					<div className="pipe-tel__rail-meta">
						{kindLabel}
						{item.workCount > 1 ? ` · ×${item.workCount}` : ''}
						{item.progress ? ` · ${item.progress}` : ''}
						{item.startedAt ? ` · ${formatElapsed(item.startedAt)}` : ''}
						{item.model ? ` · ${item.model}` : ''}
					</div>
					{item.step ? <div className="pipe-tel__rail-step">{item.step}</div> : null}
				</button>
				{tab ? (
					<div className="pipe-tel__rail-actions">
						<button
							type="button"
							className="pipe-tel__btn pipe-tel__btn--danger"
							disabled={busy}
							onClick={() => void controlRun(tab.active_run_id, tab.slug, 'stop')}
						>
							{busy ? 'Stopping…' : 'Stop'}
						</button>
					</div>
				) : null}
			</article>
		);
	};

	return (
		<main className="pipe-tel">
			<header className="pipe-tel__head">
				<div className="pipe-tel__crumbs">
					<Link href="/profiles">Profiles</Link>
					<span aria-hidden>/</span>
					<span>Pipeline &amp; Model Telemetry</span>
				</div>
				<p className="pipe-tel__sub">
					Left rail = live jobs · Stop cancels · × dismisses ·{' '}
					<span className={sseOk ? 'pipe-tel__sse pipe-tel__sse--on' : 'pipe-tel__sse'}>
						{sseOk ? 'SSE live' : 'SSE reconnecting'}
					</span>
				</p>
				<div className="pipe-tel__head-actions">
					<button type="button" className="pipe-tel__btn" onClick={() => setDrawerOpen((v) => !v)}>
						{drawerOpen ? 'Hide queue' : 'All Profiles / Queue'}
					</button>
					<button type="button" className="pipe-tel__btn" onClick={() => void loadTabs()}>
						Refresh
					</button>
					<Link href="/dashboard" className="pipe-tel__btn">
						Dashboard
					</Link>
				</div>
			</header>

			{error ? <p className="pipe-tel__error">{error}</p> : null}

			<div className="pipe-tel__shell">
				<aside className="pipe-tel__rail" aria-label="Running and recent profiles">
					<div className="pipe-tel__rail-section">
						<h2 className="pipe-tel__rail-title">
							Running
							<span className="pipe-tel__rail-count">{runningActiveCount}</span>
						</h2>
						{loading && !tabs.length && !activeItems.length ? (
							<p className="pipe-tel__empty">Loading…</p>
						) : null}
						{!loading && !runningActiveCount ? (
							<p className="pipe-tel__empty">No profiles being processed.</p>
						) : null}
						<div className="pipe-tel__rail-list">{activeItems.map(renderActiveCard)}</div>
					</div>
					<div className="pipe-tel__rail-section">
						<div className="pipe-tel__rail-heading">
							<h2 className="pipe-tel__rail-title">
								Recent
								<span className="pipe-tel__rail-count">{recentTabs.length}</span>
							</h2>
							{recentTabs.length ? (
								<button
									type="button"
									className="pipe-tel__btn pipe-tel__btn--rail-clear"
									disabled={clearingRecent}
									onClick={() => void clearRecent()}
									title="Dismiss all completed / recent pipeline profiles"
									aria-label="Clear all recent completed pipeline profiles"
								>
									{clearingRecent ? 'Clearing…' : 'Clear'}
								</button>
							) : null}
						</div>
						{!loading && !recentTabs.length ? (
							<p className="pipe-tel__empty">No completed runs yet.</p>
						) : null}
						<div className="pipe-tel__rail-list">{recentTabs.map(renderRailCard)}</div>
					</div>
				</aside>

				<div className="pipe-tel__main">
					{!loading && !tabs.length ? (
						<p className="pipe-tel__empty pipe-tel__empty--main">
							No recent staging jobs. Run Research &amp; Fill or Refresh valuations.
						</p>
					) : null}

					{activeTab && activeTab.run_count > 1 ? (
						<div className="pipe-tel__history">
							<button
								type="button"
								className="pipe-tel__btn"
								onClick={() => setHistoryOpen((v) => !v)}
							>
								Run history ×{activeTab.run_count} ({shortRunId(activeRunId || '')})
							</button>
							{historyOpen ? (
								<ul className="pipe-tel__history-list">
									{activeTab.runs.map((r) => (
										<li key={r.run_id}>
											<button
												type="button"
												className={
													r.run_id === activeRunId
														? 'pipe-tel__history-item pipe-tel__history-item--on'
														: 'pipe-tel__history-item'
												}
												onClick={() => {
													setActiveRunId(r.run_id);
													setHistoryOpen(false);
													setSelectedSpan(null);
												}}
											>
												<span
													className={statusDotClass(r.running_count > 0 ? 'running' : r.status)}
												/>
												{r.kind.replace(/_/g, ' ')} · {r.status} ·{' '}
												{formatElapsed(r.started_at, r.finished_at)} · {r.span_count} spans
											</button>
										</li>
									))}
								</ul>
							) : null}
						</div>
					) : null}

					<div className="pipe-tel__body">
						{drawerOpen ? (
							<aside className="pipe-tel__drawer" aria-label="All profiles queue">
								<h2 className="pipe-tel__drawer-title">All Profiles / Queue</h2>
								<ul className="pipe-tel__drawer-list">
									{tabs.map((t) => (
										<li key={t.slug}>
											<button
												type="button"
												className={
													t.slug === activeSlug
														? 'pipe-tel__drawer-item pipe-tel__drawer-item--on'
														: 'pipe-tel__drawer-item'
												}
												onClick={() => {
													setActiveSlug(t.slug);
													setDrawerOpen(false);
												}}
											>
												<span
													className={statusDotClass(tabIsLive(t) ? 'running' : t.status)}
												/>
												<div>
													<div className="pipe-tel__drawer-slug">{t.slug}</div>
													<div className="pipe-tel__drawer-meta">
														{statusLabel(t)} · ×{t.run_count} · {t.span_count} spans
													</div>
												</div>
											</button>
										</li>
									))}
								</ul>
							</aside>
						) : null}

						<section className="pipe-tel__canvas" aria-live="polite">
							{active ? (
								<>
									<div className="pipe-tel__root-card">
										<div className="pipe-tel__root-title">
											<span
												className={statusDotClass(
													active.running_count > 0 ? 'running' : active.status,
												)}
											/>
											<strong>{active.slug || shortRunId(active.run_id)}</strong>
											<span className="pipe-tel__pill">{active.kind}</span>
											<span className="pipe-tel__pill">{active.status}</span>
											{active.model ? (
												<span className="pipe-tel__pill pipe-tel__pill--model">
													{active.model}
												</span>
											) : null}
										</div>
										<div className="pipe-tel__root-meta">
											<span>run {shortRunId(active.run_id)}</span>
											<span>elapsed {formatElapsed(active.started_at, active.finished_at)}</span>
											<span>
												spans {detail?.spans?.length || active.span_count}
												{active.error_count ? ` · ${active.error_count} blocked/error` : ''}
											</span>
											{active.step ? <span>{active.step}</span> : null}
										</div>
										<div className="pipe-tel__root-links">
											{slug ? (
												<>
													<Link href={profileHref(slug)}>Open profile</Link>
													<Link href={graphHref(slug)}>Chart Studio</Link>
												</>
											) : null}
											{activeTab && tabIsLive(activeTab) ? (
												<button
													type="button"
													className="pipe-tel__btn pipe-tel__btn--danger"
													disabled={busySlug === activeTab.slug}
													onClick={() =>
														void controlRun(activeTab.active_run_id, activeTab.slug, 'stop')
													}
												>
													Stop process
												</button>
											) : null}
											{activeTab ? (
												<button
													type="button"
													className="pipe-tel__rail-x pipe-tel__rail-x--lg"
													disabled={busySlug === activeTab.slug}
													onClick={() =>
														void controlRun(activeTab.active_run_id, activeTab.slug, 'close')
													}
													title={
														tabIsLive(activeTab)
															? 'Stop process and dismiss'
															: 'Dismiss'
													}
													aria-label={
														tabIsLive(activeTab)
															? `Stop and dismiss ${activeTab.slug}`
															: `Dismiss ${activeTab.slug}`
													}
												>
													{busySlug === activeTab.slug ? '…' : '×'}
												</button>
											) : null}
										</div>
									</div>

									<OrchestratorStrip
										run={active}
										spans={detail?.spans || []}
										jobMetrics={detail?.job?.metrics}
									/>

									<div className="pipe-tel__mesh">
										<div className="pipe-tel__mesh-main">
											<h2 className="pipe-tel__section-title">Branching execution lane</h2>
											<TrunkTree
												spans={detail?.spans || []}
												selectedId={selectedSpan?.span_id || null}
												onSelect={setSelectedSpan}
											/>
											{detail?.spans?.some((s) => s.stage === 'promote') ? (
												<div className="pipe-tel__receipt">
													<strong>Completion receipt</strong>
													<p>
														{detail.spans
															.filter((s) => s.stage === 'promote')
															.map((s) => s.summary)
															.join(' · ') || 'Promoted'}
													</p>
													{slug ? (
														<p>
															<Link href={profileHref(slug)}>→ {slug}</Link>
															{' · '}
															<Link href={graphHref(slug)}>graph</Link>
														</p>
													) : null}
												</div>
											) : null}
										</div>
										<InspectorDrawer span={selectedSpan} onClose={() => setSelectedSpan(null)} />
									</div>
								</>
							) : (
								<p className="pipe-tel__empty">
									Select a profile from the left rail to inspect the execution mesh.
								</p>
							)}
						</section>
					</div>
				</div>
			</div>
		</main>
	);
}
