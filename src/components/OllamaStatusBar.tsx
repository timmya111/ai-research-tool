'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { buildOllamaActiveProfiles } from '@/lib/research/ollamaActiveWork';
import type { OllamaActivitySnapshot } from '@/lib/research/ollamaActivityTypes';

const CHUNK_ROTATE_MS = 3500;

function formatElapsed(startedAt: string): string {
	const ms = Date.now() - Date.parse(startedAt);
	if (!Number.isFinite(ms) || ms < 0) return '0s';
	const sec = Math.floor(ms / 1000);
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	return `${min}m${sec % 60}s`;
}

function clean(text: string): string {
	return String(text || '').replace(/\s+/g, ' ').trim();
}

/** `/profiles/type/slug` for `type:slug`; bare ids stay under `/profiles/id`. */
function profileSlugToHref(idOrSlug: string): string {
	const raw = String(idOrSlug || '').trim();
	if (!raw) return '';
	const colonIdx = raw.indexOf(':');
	if (colonIdx > 0) {
		return `/profiles/${encodeURIComponent(raw.slice(0, colonIdx))}/${encodeURIComponent(raw.slice(colonIdx + 1))}`;
	}
	return `/profiles/${encodeURIComponent(raw)}`;
}

type StatusChunk = {
	key: string;
	text: string;
	/** Canonical `type:slug` when known; only this token is rendered as a link. */
	profileId: string | null;
	profileHref: string | null;
};

/** One chunk per profile being processed — matches pipeline Running + "{n} active". */
function buildProfileChunks(snap: OllamaActivitySnapshot): StatusChunk[] {
	return buildOllamaActiveProfiles(snap.inAppTasks, snap.workers).map((p) => {
		const kinds = p.kinds.map((k) => k.replace(/_/g, ' ')).join(' · ');
		const parts = [
			p.progress ? `Step ${p.progress}` : null,
			p.targetSlug,
			kinds ? `· ${kinds}` : null,
			p.step ? `· ${p.step}` : null,
			p.model ? `[${p.model}]` : null,
			p.startedAt ? formatElapsed(p.startedAt) : null,
		].filter(Boolean);
		return {
			key: p.key,
			text: clean(parts.join(' ')),
			profileId: p.targetSlug,
			profileHref: profileSlugToHref(p.targetSlug),
		};
	});
}

/** Fallback messages when GPU/chat work has no profile slug yet. */
function buildFallbackChunks(snap: OllamaActivitySnapshot): StatusChunk[] {
	const chunks: StatusChunk[] = [];
	for (const task of snap.inAppTasks) {
		const step =
			task.stepNumber != null && task.totalSteps != null
				? `Step ${task.stepNumber}/${task.totalSteps}`
				: 'Active';
		const parts = [
			step,
			task.title,
			task.step ? `· ${task.step}` : '',
			task.model ? `[${task.model}]` : '',
			formatElapsed(task.startedAt),
		].filter(Boolean);
		chunks.push({
			key: `task:${task.id}`,
			text: clean(parts.join(' ')),
			profileId: null,
			profileHref: null,
		});
	}
	for (const w of snap.workers.filter((x) => x.alive)) {
		const progress =
			w.total > 0 ? `${w.enrichedTotal.toLocaleString()}/${w.total.toLocaleString()}` : null;
		const parts = [w.label, w.step ? `· ${w.step}` : '', w.currentItem ? `· ${w.currentItem}` : '', progress].filter(
			Boolean,
		);
		chunks.push({
			key: `worker:${w.id}`,
			text: clean(parts.join(' ')),
			profileId: null,
			profileHref: null,
		});
	}
	return chunks;
}

/** Status line with only the profile id as a link (when present in the text). */
function StatusMsg({ chunk }: { chunk: StatusChunk }) {
	const { text, profileId, profileHref } = chunk;
	if (!profileId || !profileHref) {
		return (
			<span className='ollama-status-bar__msg' title={text}>
				{text}
			</span>
		);
	}
	const idx = text.indexOf(profileId);
	if (idx < 0) {
		// Id known but not in the visible line — append a compact link.
		return (
			<span className='ollama-status-bar__msg' title={text}>
				{text}{' '}
				<Link href={profileHref} className='ollama-status-bar__profile-id' title={`Open ${profileId}`}>
					{profileId}
				</Link>
			</span>
		);
	}
	const before = text.slice(0, idx);
	const after = text.slice(idx + profileId.length);
	return (
		<span className='ollama-status-bar__msg' title={text}>
			{before}
			<Link href={profileHref} className='ollama-status-bar__profile-id' title={`Open ${profileId}`}>
				{profileId}
			</Link>
			{after}
		</span>
	);
}

function Shell({
	tone,
	className,
	children,
}: {
	tone: 'amber' | 'emerald' | 'sky';
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className={`ollama-status-bar ollama-status-bar--${tone} ${className || ''}`.trim()}>
			{children}
		</div>
	);
}

function StopButton({
	stopping,
	onStop,
}: {
	stopping: boolean;
	onStop: () => void;
}) {
	return (
		<button
			type='button'
			className='ollama-status-bar__stop'
			disabled={stopping}
			title='Stop all Ollama jobs and background workers'
			aria-label='Stop all Ollama activity'
			onClick={() => {
				if (stopping) return;
				onStop();
			}}>
			{stopping ? 'Stopping…' : 'Stop'}
		</button>
	);
}

/** Navy-shell status strip — always one line; rotates short chunks when busy. */
export default function OllamaStatusBar({ className = '' }: { className?: string }) {
	const [snap, setSnap] = useState<OllamaActivitySnapshot | null>(null);
	const [chunkIdx, setChunkIdx] = useState(0);
	/** Wall-clock of last successful apply — Idle strip ticks so freezes are obvious. */
	const [appliedAt, setAppliedAt] = useState<number | null>(null);
	const [nowTick, setNowTick] = useState(() => Date.now());
	const [stopping, setStopping] = useState(false);

	const requestStopAll = () => {
		if (stopping) return;
		setStopping(true);
		// Let ProfilesClient hold focus-jumps / clear hydrate watch immediately.
		try {
			window.dispatchEvent(new CustomEvent('ai-research-stop-all'));
		} catch {
			/* ignore */
		}
		void fetch('/api/ollama/control', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'stop_all' }),
		})
			.catch(() => null)
			.finally(() => {
				window.setTimeout(() => setStopping(false), 1500);
			});
	};

	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let inFlight: AbortController | null = null;
		/** When a poll is already running, coalesce refresh requests instead of abort-storming. */
		let pendingRefresh = false;

		const cadenceMs = (data: OllamaActivitySnapshot | null): number => {
			if (!data) return 3500;
			// During Hydrate / Sync / auto-research, poll slower so the
			// UI does not hammer /api/ollama/activity + SQLite while Ollama runs.
			if (data.activeWork) return 5000;
			// Idle / models loaded: stay just above the 2.5s activity TTL so we
			// do not double-hit the same cache window every 2s.
			if (data.loadedModels.length > 0) return 3500;
			return 3500;
		};

		const schedule = (ms: number) => {
			if (cancelled) return;
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				void poll();
			}, ms);
		};

		const poll = async () => {
			if (cancelled) return;
			// Tab hidden: skip the network call but keep the cadence so we resume
			// without waiting for a visibility event that some PWAs never fire.
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
				schedule(8000);
				return;
			}

			// Do not abort an in-flight probe. Abort storms left the strip frozen on a
			// stale Idle/Ready snap for 10–20s while /api/ollama/activity already had Active.
			if (inFlight) {
				pendingRefresh = true;
				return;
			}

			const ac = new AbortController();
			inFlight = ac;
			const timeout = window.setTimeout(() => ac.abort(), 12_000);
			let nextMs = 2000;
			try {
				const res = await fetch(`/api/ollama/activity?t=${Date.now()}`, {
					cache: 'no-store',
					signal: ac.signal,
					headers: { Accept: 'application/json' },
				});
				if (cancelled) return;
				if (res.ok) {
					const data = (await res.json()) as OllamaActivitySnapshot;
					if (cancelled) return;
					setSnap(data);
					setAppliedAt(Date.now());
					nextMs = cadenceMs(data);
				} else {
					nextMs = 5000;
				}
			} catch {
				// Keep last good snap; back off slightly on timeout/network errors.
				if (!cancelled) nextMs = 4000;
			} finally {
				window.clearTimeout(timeout);
				if (inFlight === ac) inFlight = null;
			}
			if (cancelled) return;
			if (pendingRefresh) {
				pendingRefresh = false;
				schedule(0);
				return;
			}
			schedule(nextMs);
		};

		const onVisibilityChange = () => {
			if (cancelled) return;
			if (document.visibilityState === 'visible') {
				schedule(0);
			}
		};

		const onActivityRefresh = () => {
			if (cancelled) return;
			schedule(0);
		};

		document.addEventListener('visibilitychange', onVisibilityChange);
		window.addEventListener('ai-research-activity-refresh', onActivityRefresh);
		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
			inFlight?.abort();
			document.removeEventListener('visibilitychange', onVisibilityChange);
			window.removeEventListener('ai-research-activity-refresh', onActivityRefresh);
		};
	}, []);

	useEffect(() => {
		const id = window.setInterval(() => setNowTick(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, []);

	const profileChunks = useMemo(() => (snap ? buildProfileChunks(snap) : []), [snap]);
	const fallbackChunks = useMemo(() => (snap ? buildFallbackChunks(snap) : []), [snap]);
	const chunks = profileChunks.length ? profileChunks : fallbackChunks;
	const profileActiveCount = profileChunks.length;

	// Broadcast the same profile set used for "{n} active" so Profiles left-rail
	// can blue every in-flight / slot-waiting card, not only local autoResearchWatchKey.
	useEffect(() => {
		const slugs = profileChunks
			.map((c) => c.profileId)
			.filter((id): id is string => Boolean(id));
		window.dispatchEvent(
			new CustomEvent('ai-research-active-profiles', { detail: { slugs } }),
		);
	}, [profileChunks.map((c) => c.profileId).join('|')]);

	useEffect(() => {
		setChunkIdx(0);
	}, [chunks.map((c) => c.key).join('|')]);

	useEffect(() => {
		if (chunks.length <= 1) return;
		const id = window.setInterval(() => {
			setChunkIdx((i) => (i + 1) % chunks.length);
		}, CHUNK_ROTATE_MS);
		return () => window.clearInterval(id);
	}, [chunks.length]);

	if (!snap) return null;

	const hasWork =
		snap.inAppTasks.length > 0 || snap.workers.some((w) => w.alive);

	if (!snap.reachable && !hasWork) {
		return (
			<Shell tone='amber' className={className}>
				<span className='ollama-status-bar__dot ollama-status-bar__dot--amber' />
				<span className='ollama-status-bar__label'>Ollama Offline</span>
				<span className='ollama-status-bar__msg'>Start local Ollama on :11434</span>
			</Shell>
		);
	}

	/** Whole-GB host total (marketing-friendly: 15.9+6 → 22). */
	const hostGb = snap.totalVramGb != null ? Math.round(snap.totalVramGb) : null;
	const usedGb = snap.usedVramGb != null ? Number(snap.usedVramGb.toFixed(1)) : null;
	// Sync & Align is SQLite/CPU — VRAM stays flat. Don't show a stuck used/total
	// meter next to that work; keep used/total when a model or GPU worker is busy.
	const gpuWork =
		snap.loadedModels.length > 0 ||
		snap.workers.some((w) => w.alive) ||
		snap.inAppTasks.some((t) => t.kind !== 'profiles_sync');
	const hostVram =
		hostGb != null ?
			!gpuWork && hasWork ?
				snap.gpus.length > 1 ?
					`${hostGb}GB host · VRAM idle (${snap.gpus.length} GPUs)`
				:	`${hostGb}GB host · VRAM idle`
			: snap.gpus.length > 1 ?
				usedGb != null ? `${usedGb}/${hostGb}GB host (${snap.gpus.length} GPUs)`
				:	`${hostGb}GB host (${snap.gpus.length} GPUs)`
			: usedGb != null ? `${usedGb}/${hostGb}GB host`
			:	`${hostGb}GB host`
		:	null;
	const hostVramTitle =
		snap.gpus.length > 0 ?
			[
				!gpuWork && hasWork ?
					'Sync Names / Sync & Align use CPU/SQLite — GPU VRAM does not climb'
				:	null,
				...snap.gpus.map((g) => {
					const total = g.totalVramGb != null ? `${g.totalVramGb}GB` : '?';
					const used =
						g.usedVramGb != null ? `${g.usedVramGb}GB used` : g.queryOk ? 'idle' : 'query failed';
					return `${g.name}: ${total} (${used})`;
				}),
			]
				.filter(Boolean)
				.join(' · ')
		:	undefined;

	if (!hasWork) {
		const primary = snap.loadedModels[0];
		const modelBit = primary ?
			[primary.name, primary.parameterSize, primary.sizeVramGb ? `${primary.sizeVramGb}GB model` : null]
				.filter(Boolean)
				.join(' · ')
		:	'no model in VRAM';
		const extra = snap.loadedModels.length > 1 ? ` +${snap.loadedModels.length - 1}` : '';
		// "Resident" when weights sit in VRAM; "Idle" only when the runner is empty.
		// Do not pair Idle/Resident with "live" — that word reads as runner activity.
		// Age only appears when the poll is stale (freeze detector); hide Idle/Resident
		// while showing Ns so the strip is not "Idle · 21s".
		const stateBit = primary ? 'Resident' : 'Idle';
		const ageSec =
			appliedAt != null ? Math.max(0, Math.floor((nowTick - appliedAt) / 1000)) : null;
		// Poll interval is ~2.5s — only surface age when clearly stale (freeze).
		const ageBit = ageSec != null && ageSec >= 8 ? `${ageSec}s` : null;
		const readyText = clean(
			[modelBit + extra, hostVram, ageBit ? null : stateBit, ageBit].filter(Boolean).join(' · '),
		);
		return (
			<Shell tone='emerald' className={className}>
				<span className='ollama-status-bar__dot ollama-status-bar__dot--emerald' />
				<span className='ollama-status-bar__label'>Ollama Ready</span>
				<span className='ollama-status-bar__msg' title={hostVramTitle || readyText}>
					{readyText}
				</span>
			</Shell>
		);
	}

	// "{n} active" = distinct profiles in flight (same as pipeline Running).
	// Sync Names / Sync & Align are CPU jobs with no profile slug — label those
	// explicitly instead of a vague "busy".
	const totalActive = profileActiveCount;
	const syncTask = snap.inAppTasks.find((t) => t.kind === 'profiles_sync');
	const syncTitle = String(syncTask?.title || '');
	const countLabel =
		totalActive > 0 ? `${totalActive} active`
		: /sync all names/i.test(syncTitle) ? 'sync all names'
		: /sync names/i.test(syncTitle) ? 'sync names'
		: /recompute alignments/i.test(syncTitle) ? 'aligning'
		: /sync & align/i.test(syncTitle) ? 'sync & align'
		: syncTask ? 'syncing'
		:	'busy';
	const countTitle =
		totalActive > 0 ? 'Profiles currently being processed'
		: syncTask ?
			`${syncTitle || 'Sync'} — SQLite name/text match (not a profile Hydrate)`
		:	'Non-profile Ollama work in flight';
	const activeChunk = chunks[chunkIdx % Math.max(1, chunks.length)] || chunks[0];
	const primaryModel = snap.loadedModels[0]?.name;

	return (
		<Shell tone='sky' className={className}>
			<span className='ollama-status-bar__pulse-wrap'>
				<span className='ollama-status-bar__pulse-ring' />
				<span className='ollama-status-bar__pulse-core' />
			</span>
			<span className='ollama-status-bar__label'>Ollama</span>
			<span className='ollama-status-bar__count' title={countTitle}>
				{countLabel}
			</span>
			{primaryModel ?
				<span className='ollama-status-bar__model' title={primaryModel}>
					{primaryModel}
				</span>
			:	null}
			{hostVram ?
				<span className='ollama-status-bar__model' title={hostVramTitle}>
					{hostVram}
				</span>
			:	null}
			{activeChunk ? <StatusMsg chunk={activeChunk} /> : null}
			{totalActive > 1 ?
				<span className='ollama-status-bar__pager'>
					{((chunkIdx % totalActive) + 1).toLocaleString()}/{totalActive.toLocaleString()}
				</span>
			:	null}
			<StopButton stopping={stopping} onStop={requestStopAll} />
		</Shell>
	);
}
