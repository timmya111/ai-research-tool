'use client';

import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type ReactNode,
} from 'react';
import Link from 'next/link';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import { PANEL_BG } from '@/lib/research/uiTheme';

type ActivityTask = {
	id: string;
	kind: string;
	title: string;
	step?: string | null;
	stepNumber?: number | null;
	totalSteps?: number | null;
	model?: string | null;
	targetSlug?: string | null;
	startedAt?: string | null;
	updatedAt?: string | null;
};

type ActivityWorker = {
	id: string;
	label?: string | null;
	alive?: boolean;
	state?: string | null;
	pid?: number | null;
	model?: string | null;
	step?: string | null;
	currentItem?: string | null;
	enrichedTotal?: number | null;
	total?: number | null;
	ratePerMin?: number | null;
	updatedAt?: string | null;
};

type CrawlEvent = {
	id: string;
	at: string;
	kind: string;
	text: string;
	profileSlug?: string | null;
	url?: string | null;
	title?: string | null;
	resourceKind?: string | null;
	capture?: string | null;
	reason?: string | null;
	done?: number | null;
	total?: number | null;
};

type CrawlLog = {
	updatedAt?: string;
	profileSlug?: string | null;
	profileName?: string | null;
	sessionStartedAt?: string | null;
	events?: CrawlEvent[];
};

type ActivitySnapshot = {
	ok?: boolean;
	reachable?: boolean;
	activeWork?: boolean;
	inAppTasks?: ActivityTask[];
	workers?: ActivityWorker[];
	loadedModels?: Array<{ name?: string; sizeVramGb?: number }>;
	usedVramGb?: number | null;
	totalVramGb?: number | null;
	checkedAt?: string | null;
	crawlLog?: CrawlLog | null;
};

type TermKind =
	| 'info'
	| 'task'
	| 'worker'
	| 'idle'
	| 'error'
	| 'searx'
	| 'pick'
	| 'fetch'
	| 'kept'
	| 'drop'
	| 'summary'
	| 'session';

type TermLine = {
	id: string;
	at: number;
	kind: TermKind;
	text: string;
	slug?: string | null;
	name?: string | null;
	url?: string | null;
	title?: string | null;
	capture?: string | null;
	reason?: string | null;
	done?: number | null;
	total?: number | null;
};

const MAX_LINES = 600;
const POLL_ACTIVE_MS = 1000;
const POLL_IDLE_MS = 4000;

/** Sharp tones — red reserved for errors. */
const PROFILE_TONES = [
	'#FF9500',
	'#FFCC00',
	'#34C759',
	'#00C7BE',
	'#32ADE6',
	'#007AFF',
	'#5856D6',
	'#AF52DE',
	'#FFD60A',
	'#30D158',
	'#64D2FF',
	'#BF5AF2',
	'#FF9F0A',
	'#AC8E68',
	'#5E5CE6',
	'#40C8E0',
] as const;

function clock(ts: number | string): string {
	try {
		const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
		return d.toLocaleTimeString(undefined, {
			hour12: false,
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		});
	} catch {
		return '--:--:--';
	}
}

function looksLikeSlug(value: string): boolean {
	return /^[a-z_]+:[^\s]+$/i.test(value);
}

function hashSlug(slug: string): number {
	let h = 2166136261;
	for (let i = 0; i < slug.length; i += 1) {
		h ^= slug.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function profileTone(slug?: string | null): string | undefined {
	const s = String(slug || '').trim();
	if (!s || !looksLikeSlug(s)) return undefined;
	return PROFILE_TONES[hashSlug(s) % PROFILE_TONES.length];
}

function humanizeSlug(slug: string): string {
	const rest = slug.includes(':') ? slug.slice(slug.indexOf(':') + 1) : slug;
	return rest
		.split(/[-_]+/)
		.filter(Boolean)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(' ');
}

function nameFromTaskTitle(title: string): string | null {
	const m = /^(?:Auto-Research|Research(?:\s*&\s*Fill)?|Hydrate)\s*:\s*(.+)$/i.exec(
		String(title || '').trim(),
	);
	return m?.[1]?.trim() || null;
}

function ProfileName({
	slug,
	name,
}: {
	slug?: string | null;
	name?: string | null;
}) {
	const s = String(slug || '').trim();
	const label =
		String(name || '').trim() || (looksLikeSlug(s) ? humanizeSlug(s) : s);
	if (!label) return null;
	const tone = looksLikeSlug(s) ? profileTone(s) : undefined;
	const style: CSSProperties | undefined = tone ? { color: tone } : undefined;
	if (looksLikeSlug(s)) {
		return (
			<Link
				href={`/profiles?id=${encodeURIComponent(s)}`}
				className='process-term-profile-name'
				style={style}
				title={s}>
				{label}
			</Link>
		);
	}
	return (
		<span className='process-term-profile-name' style={style}>
			{label}
		</span>
	);
}

function taskSig(t: ActivityTask): string {
	return [
		t.id,
		t.step || '',
		t.stepNumber ?? '',
		t.totalSteps ?? '',
		t.model || '',
		t.targetSlug || '',
		t.updatedAt || '',
	].join('|');
}

function workerSig(w: ActivityWorker): string {
	return [
		w.id,
		w.alive ? '1' : '0',
		w.state || '',
		w.step || '',
		w.currentItem || '',
		w.enrichedTotal ?? '',
		w.total ?? '',
		w.ratePerMin ?? '',
		w.updatedAt || '',
	].join('|');
}

function formatTaskLine(t: ActivityTask): string {
	const frac =
		t.stepNumber != null && t.totalSteps != null
			? `[${t.stepNumber}/${t.totalSteps}] `
			: '';
	const step = t.step || t.title || t.kind;
	const model = t.model ? ` · ${t.model}` : '';
	return `${frac}${step}${model}`;
}

function formatWorkerLine(w: ActivityWorker): string {
	const label = w.label || w.id;
	const step = w.step ? ` · ${w.step}` : w.currentItem ? ` · ${w.currentItem}` : '';
	const prog =
		w.enrichedTotal != null && w.total != null
			? ` · ${w.enrichedTotal.toLocaleString()}/${w.total.toLocaleString()}`
			: '';
	const rate = w.ratePerMin != null ? ` · ${w.ratePerMin.toFixed(1)}/min` : '';
	return `${label}${step}${prog}${rate}`;
}

function glyph(kind: TermKind): string {
	switch (kind) {
		case 'kept':
			return '✓';
		case 'drop':
			return '⚠';
		case 'error':
			return '✗';
		case 'fetch':
			return '↓';
		case 'searx':
			return '?';
		case 'pick':
			return '▸';
		case 'summary':
			return 'Σ';
		case 'session':
			return '▶';
		case 'task':
			return '●';
		case 'worker':
			return '▸';
		case 'idle':
			return '◇';
		default:
			return '·';
	}
}

function crawlKind(kind: string): TermKind {
	switch (kind) {
		case 'searx':
		case 'pick':
		case 'fetch':
		case 'kept':
		case 'drop':
		case 'summary':
		case 'session':
			return kind;
		default:
			return 'info';
	}
}

export default function ProcessTerminalClient({
	variant = 'page',
}: {
	variant?: 'page' | 'popup';
}) {
	const isPopup = variant === 'popup';
	const [snap, setSnap] = useState<ActivitySnapshot | null>(null);
	const [lines, setLines] = useState<TermLine[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [paused, setPaused] = useState(false);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const stickBottomRef = useRef(true);
	const seenTaskRef = useRef<Map<string, string>>(new Map());
	const seenCrawlRef = useRef<Set<string>>(new Set());
	const bootRef = useRef(false);
	const lineSeq = useRef(0);
	const nameBySlugRef = useRef<Map<string, string>>(new Map());

	const pushLines = useCallback((incoming: Omit<TermLine, 'id'>[]) => {
		if (!incoming.length) return;
		setLines((prev) => {
			const next = [...prev];
			for (const row of incoming) {
				lineSeq.current += 1;
				next.push({ id: `L${lineSeq.current}`, ...row });
			}
			return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
		});
	}, []);

	const rememberName = useCallback((slug?: string | null, name?: string | null) => {
		const s = String(slug || '').trim();
		const n = String(name || '').trim();
		if (s && n) nameBySlugRef.current.set(s, n);
	}, []);

	const nameFor = useCallback((slug?: string | null) => {
		const s = String(slug || '').trim();
		if (!s) return null;
		return nameBySlugRef.current.get(s) || null;
	}, []);

	const poll = useCallback(async () => {
		if (paused) return;
		try {
			const res = await fetch('/api/ollama/activity?live=1', { cache: 'no-store' });
			if (!res.ok) throw new Error(`activity ${res.status}`);
			const data = (await res.json()) as ActivitySnapshot;
			setSnap(data);
			setError(null);

			const tasks = Array.isArray(data.inAppTasks) ? data.inAppTasks : [];
			const workers = Array.isArray(data.workers) ? data.workers : [];
			const aliveWorkers = workers.filter((w) => w.alive);
			const crawl = data.crawlLog;
			const crawlEvents = Array.isArray(crawl?.events) ? crawl!.events! : [];
			const activeSlugs = new Set(
				[
					...tasks.map((t) => t.targetSlug || ''),
					...aliveWorkers.map((w) => w.currentItem || ''),
				].filter(Boolean),
			);

			for (const t of tasks) {
				rememberName(t.targetSlug, nameFromTaskTitle(t.title));
			}
			if (crawl?.profileSlug && crawl.profileName) {
				rememberName(crawl.profileSlug, crawl.profileName);
			}

			const fresh: Omit<TermLine, 'id'>[] = [];
			const now = Date.now();
			const nextTaskSeen = new Map<string, string>();
			const prevTask = seenTaskRef.current;

			if (!bootRef.current) {
				bootRef.current = true;
				if (!tasks.length && !aliveWorkers.length && !crawlEvents.length) {
					fresh.push({
						at: now,
						kind: 'idle',
						text: 'No active work — waiting for Research & Fill / Sync / Auto-Research…',
					});
				} else {
					fresh.push({
						at: now,
						kind: 'info',
						text: `Attached · ${tasks.length} task${tasks.length === 1 ? '' : 's'} · ${aliveWorkers.length} worker${aliveWorkers.length === 1 ? '' : 's'} · ${crawlEvents.length} crawl event${crawlEvents.length === 1 ? '' : 's'}`,
					});
				}
			}

			// Activity / worker deltas
			const prevKeys = new Set(prevTask.keys());
			for (const t of tasks) {
				const key = `t:${t.id}`;
				const sig = taskSig(t);
				nextTaskSeen.set(key, sig);
				if (prevTask.get(key) !== sig) {
					fresh.push({
						at: t.updatedAt ? Date.parse(t.updatedAt) || now : now,
						kind: 'task',
						text: formatTaskLine(t),
						slug: t.targetSlug || null,
						name: nameFromTaskTitle(t.title) || nameFor(t.targetSlug),
					});
				}
				prevKeys.delete(key);
			}
			for (const w of aliveWorkers) {
				const key = `w:${w.id}`;
				const sig = workerSig(w);
				nextTaskSeen.set(key, sig);
				if (prevTask.get(key) !== sig) {
					fresh.push({
						at: w.updatedAt ? Date.parse(w.updatedAt) || now : now,
						kind: 'worker',
						text: formatWorkerLine(w),
						slug: w.currentItem || null,
						name: nameFor(w.currentItem),
					});
				}
				prevKeys.delete(key);
			}
			for (const gone of prevKeys) {
				fresh.push({
					at: now,
					kind: 'info',
					text: `${gone.startsWith('t:') ? 'task ended' : 'worker ended'}: ${gone.slice(2)}`,
				});
			}
			seenTaskRef.current = nextTaskSeen;

			// Crawl events → same feed (skip stale session for other profiles when active work moved on)
			const crawlStale =
				Boolean(crawl?.profileSlug) &&
				activeSlugs.size > 0 &&
				!activeSlugs.has(String(crawl?.profileSlug));

			for (const ev of crawlEvents) {
				if (seenCrawlRef.current.has(ev.id)) continue;
				if (
					crawlStale &&
					ev.profileSlug &&
					!activeSlugs.has(ev.profileSlug) &&
					ev.kind !== 'summary'
				) {
					// Still ingest ids so we don't replay forever, but skip display of stale profile noise
					seenCrawlRef.current.add(ev.id);
					continue;
				}
				seenCrawlRef.current.add(ev.id);
				fresh.push({
					at: ev.at ? Date.parse(ev.at) || now : now,
					kind: crawlKind(ev.kind),
					text: ev.text,
					slug: ev.profileSlug || crawl?.profileSlug || null,
					name:
						(ev.profileSlug && ev.profileSlug === crawl?.profileSlug
							? crawl?.profileName
							: null) || nameFor(ev.profileSlug),
					url: ev.url || null,
					title: ev.title || null,
					capture: ev.capture || null,
					reason: ev.reason || null,
					done: ev.done ?? null,
					total: ev.total ?? null,
				});
			}

			if (
				bootRef.current &&
				!tasks.length &&
				!aliveWorkers.length &&
				prevTask.size > 0 &&
				fresh.every((f) => f.kind === 'info')
			) {
				fresh.push({ at: now, kind: 'idle', text: 'Idle — no active processing' });
			}

			if (fresh.length) {
				fresh.sort((a, b) => a.at - b.at);
				pushLines(fresh);
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [paused, pushLines, rememberName, nameFor]);

	useEffect(() => {
		if (!isPopup) return;
		const root = document.documentElement;
		const body = document.body;
		root.classList.add('chat-popup', 'process-term-popup');
		body.classList.add('chat-popup', 'process-term-popup');
		return () => {
			root.classList.remove('chat-popup', 'process-term-popup');
			body.classList.remove('chat-popup', 'process-term-popup');
		};
	}, [isPopup]);

	useEffect(() => {
		void poll();
		const active = Boolean(snap?.activeWork);
		const ms = paused ? POLL_IDLE_MS * 2 : active ? POLL_ACTIVE_MS : POLL_IDLE_MS;
		const id = window.setInterval(() => void poll(), ms);
		return () => window.clearInterval(id);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [poll, paused, snap?.activeWork]);

	useEffect(() => {
		const onRefresh = () => void poll();
		window.addEventListener('ai-research-activity-refresh', onRefresh);
		return () => window.removeEventListener('ai-research-activity-refresh', onRefresh);
	}, [poll]);

	useEffect(() => {
		if (!stickBottomRef.current) return;
		const el = bodyRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [lines]);

	const onScroll = () => {
		const el = bodyRef.current;
		if (!el) return;
		stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
	};

	const clearLog = () => {
		setLines([]);
		seenTaskRef.current = new Map();
		seenCrawlRef.current = new Set();
		bootRef.current = false;
		void poll();
	};

	const primary = useMemo(() => {
		const tasks = snap?.inAppTasks || [];
		const auto = tasks.find((t) => t.kind === 'auto_research') || tasks[0];
		if (auto?.targetSlug) {
			return {
				slug: auto.targetSlug,
				name: nameFromTaskTitle(auto.title) || nameFor(auto.targetSlug),
				step: auto.step || null,
			};
		}
		const w = (snap?.workers || []).find((x) => x.alive);
		if (w?.currentItem) {
			return {
				slug: w.currentItem,
				name: nameFor(w.currentItem),
				step: w.step || null,
			};
		}
		return null;
	}, [snap, nameFor]);

	const subtitle = useMemo(() => {
		if (error) return `error · ${error}`;
		if (!snap) return 'connecting…';
		const tasks = snap.inAppTasks?.length || 0;
		const workers = (snap.workers || []).filter((w) => w.alive).length;
		const vram =
			snap.usedVramGb != null && snap.totalVramGb != null
				? ` · VRAM ${snap.usedVramGb}/${snap.totalVramGb}GB`
				: '';
		if (!snap.activeWork) return `idle${vram}`;
		return `${tasks} task${tasks === 1 ? '' : 's'} · ${workers} worker${workers === 1 ? '' : 's'}${vram}`;
	}, [snap, error]);

	const renderText = (line: TermLine): ReactNode => {
		const slug = line.slug;
		const name = line.name || (slug ? nameFor(slug) : null);
		if (!slug) return line.text;
		// Prefer leading profile name chip + body without duplicated slug
		const body = slug && line.text.includes(slug) ? line.text.replace(slug, '').replace(/\s·\s*$/, '').replace(/^\s·\s*/, '').trim() : line.text;
		return (
			<>
				<ProfileName slug={slug} name={name} />
				{body ? <span className='process-term-sep'> · {body}</span> : null}
			</>
		);
	};

	return (
		<div className={`process-term-shell chat-shell ${PANEL_BG}`}>
			<header className='chat-header process-term-header'>
				<div className='chat-header__left'>
					<span className='chat-term-titlebar-dot' title='Process terminal' aria-hidden />
					<div className='chat-header__titles'>
						<p className='chat-header__title'>
							Process Terminal
							{primary ? (
								<>
									{' · '}
									<ProfileName slug={primary.slug} name={primary.name} />
								</>
							) : null}
						</p>
						<p className='chat-header__sub'>
							{primary?.step ? `${primary.step} · ` : ''}
							{subtitle}
						</p>
					</div>
				</div>
				<div className='chat-header__actions'>
					<button
						type='button'
						className='chat-header__new-btn'
						title={paused ? 'Resume live feed' : 'Pause live feed'}
						onClick={() => setPaused((p) => !p)}>
						{paused ? 'Resume' : 'Pause'}
					</button>
					<button
						type='button'
						className='chat-header__new-btn'
						title='Clear log buffer'
						onClick={clearLog}>
						Clear
					</button>
					{!isPopup ? (
						<Link href='/profiles' className='chat-header__new-btn' title='Back to Profiles'>
							Profiles
						</Link>
					) : null}
				</div>
			</header>

			<div className='chat-ollama-status px-3 pt-2'>
				<OllamaStatusBar />
			</div>

			<main
				ref={bodyRef}
				onScroll={onScroll}
				className={`process-term-body chat-term-body process-term-body--integrated${
					isPopup ? ' chat-popup-scroll' : ''
				}`}>
				{lines.length === 0 ? (
					<pre className='process-term-empty'>
						{`$ waiting for activity…\n  Tasks, workers, SearX queries, fetches, and kept excerpts\n  stream here in one feed.`}
					</pre>
				) : (
					<ul className='process-term-lines'>
						{lines.map((line) => (
							<li
								key={line.id}
								className={`process-term-line process-term-line--${line.kind}`}>
								<span className='process-term-time'>{clock(line.at)}</span>
								<span className='process-term-prompt' aria-hidden>
									{glyph(line.kind)}
								</span>
								<div className='process-term-line__body'>
									<div className='process-term-text'>
										{renderText(line)}
										{line.done != null && line.total != null ? (
											<span className='process-term-frac'>
												{' '}
												{line.done}/{line.total}
											</span>
										) : null}
									</div>
									{line.title ? (
										<div className='process-term-line__title'>{line.title}</div>
									) : null}
									{line.url ? (
										<a
											href={line.url}
											target='_blank'
											rel='noreferrer'
											className='process-term-line__url'>
											{line.url}
										</a>
									) : null}
									{line.capture ? (
										<blockquote className='process-term-line__capture'>
											{line.capture}
										</blockquote>
									) : null}
									{line.reason ? (
										<div className='process-term-line__reason'>{line.reason}</div>
									) : null}
								</div>
							</li>
						))}
					</ul>
				)}
			</main>
		</div>
	);
}
