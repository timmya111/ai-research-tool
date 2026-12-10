'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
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

type StatusChunk = { key: string; text: string };

/** One chunk per task/worker — full text; CSS truncates only at the row edge. */
function buildChunks(snap: OllamaActivitySnapshot): StatusChunk[] {
	const chunks: StatusChunk[] = [];
	const aliveWorkers = snap.workers.filter((w) => w.alive);

	for (const task of snap.inAppTasks) {
		const step =
			task.stepNumber != null && task.totalSteps != null ?
				`Step ${task.stepNumber}/${task.totalSteps}`
			:	'Active';
		const parts = [
			step,
			task.title,
			task.step ? `· ${task.step}` : '',
			task.model ? `[${task.model}]` : '',
			formatElapsed(task.startedAt),
		].filter(Boolean);
		chunks.push({ key: `task:${task.id}`, text: clean(parts.join(' ')) });
	}

	for (const w of aliveWorkers) {
		const progress =
			w.total > 0 ? `${w.enrichedTotal.toLocaleString()}/${w.total.toLocaleString()}` : null;
		const rate = w.ratePerMin != null && w.ratePerMin > 0 ? `${w.ratePerMin}/min` : null;
		const parts = [
			w.label,
			w.step ? `· ${w.step}` : '',
			w.currentItem ? `· ${w.currentItem}` : '',
			progress,
			rate,
		].filter(Boolean);
		chunks.push({ key: `worker:${w.id}`, text: clean(parts.join(' ')) });
	}

	return chunks;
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

/** Navy-shell status strip — always one line; rotates short chunks when busy. */
export default function OllamaStatusBar({ className = '' }: { className?: string }) {
	const [snap, setSnap] = useState<OllamaActivitySnapshot | null>(null);
	const [chunkIdx, setChunkIdx] = useState(0);

	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let inFlight: AbortController | null = null;
		let pollGeneration = 0;

		const schedule = (ms: number) => {
			if (cancelled) return;
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				void poll();
			}, ms);
		};

		const poll = async () => {
			// Tab hidden: skip the network call but keep the cadence so we resume
			// without waiting for a visibility event that some PWAs never fire.
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
				schedule(8000);
				return;
			}
			let nextMs = 5000;
			// Do not abort an in-flight poll — overlapping aborts dropped good updates
			// when /api/ps stalled mid-inference and left the strip frozen on Idle.
			if (inFlight) {
				schedule(1500);
				return;
			}
			const ac = new AbortController();
			inFlight = ac;
			const generation = ++pollGeneration;
			const timeout = window.setTimeout(() => ac.abort(), 20000);
			try {
				const res = await fetch(`/api/ollama/activity?t=${Date.now()}`, {
					cache: 'no-store',
					signal: ac.signal,
					headers: { Accept: 'application/json' },
				});
				if (res.ok) {
					const data = (await res.json()) as OllamaActivitySnapshot;
					if (!cancelled && generation === pollGeneration) {
						setSnap(data);
						// Faster while models sit in VRAM or work is running so the strip moves.
						nextMs =
							data.activeWork ? 1500
							: data.loadedModels.length > 0 ? 2500
							: 5000;
					}
				} else {
					nextMs = 8000;
				}
			} catch {
				// Keep last good snap; only back off the cadence.
				nextMs = 8000;
			} finally {
				window.clearTimeout(timeout);
				if (inFlight === ac) inFlight = null;
			}
			schedule(nextMs);
		};

		const onVisibilityChange = () => {
			if (cancelled) return;
			if (document.visibilityState === 'visible') {
				schedule(0);
			}
		};

		document.addEventListener('visibilitychange', onVisibilityChange);
		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
			inFlight?.abort();
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	}, []);

	const chunks = useMemo(() => (snap ? buildChunks(snap) : []), [snap]);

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

	const hasWork = chunks.length > 0;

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
	const hostVram =
		hostGb != null ?
			snap.gpus.length > 1 ?
				usedGb != null ? `${usedGb}/${hostGb}GB host (${snap.gpus.length} GPUs)`
				:	`${hostGb}GB host (${snap.gpus.length} GPUs)`
			: usedGb != null ? `${usedGb}/${hostGb}GB host`
			:	`${hostGb}GB host`
		:	null;
	const hostVramTitle =
		snap.gpus.length > 0 ?
			snap.gpus
				.map((g) => {
					const total = g.totalVramGb != null ? `${g.totalVramGb}GB` : '?';
					const used = g.usedVramGb != null ? `${g.usedVramGb}GB used` : g.queryOk ? 'idle' : 'query failed';
					return `${g.name}: ${total} (${used})`;
				})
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
		const stateBit = primary ? 'Resident' : 'Idle';
		const readyText = clean([modelBit + extra, hostVram, stateBit].filter(Boolean).join(' · '));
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

	const totalActive = chunks.length;
	const activeChunk = chunks[chunkIdx % chunks.length] || chunks[0];
	const primaryModel = snap.loadedModels[0]?.name;

	return (
		<Shell tone='sky' className={className}>
			<span className='ollama-status-bar__pulse-wrap'>
				<span className='ollama-status-bar__pulse-ring' />
				<span className='ollama-status-bar__pulse-core' />
			</span>
			<span className='ollama-status-bar__label'>Ollama</span>
			<span className='ollama-status-bar__count'>{totalActive} active</span>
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
			<span className='ollama-status-bar__msg' title={activeChunk.text}>
				{activeChunk.text}
			</span>
			{totalActive > 1 ?
				<span className='ollama-status-bar__pager'>
					{((chunkIdx % totalActive) + 1).toLocaleString()}/{totalActive.toLocaleString()}
				</span>
			:	null}
		</Shell>
	);
}
