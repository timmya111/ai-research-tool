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
	const tones = {
		amber: 'border-app-status-amber-border bg-app-status-amber-bg text-app-status-amber-fg',
		emerald: 'border-app-status-emerald-border bg-app-status-emerald-bg text-app-status-emerald-fg',
		sky: 'border-app-status-sky-border bg-app-status-sky-bg text-app-status-sky-fg',
	} as const;
	return (
		<div
			className={`ollama-status-bar sticky top-0 z-30 mb-3 flex h-8 w-full min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap rounded-lg border px-3 !text-[12px] backdrop-blur-sm ${tones[tone]} ${className || ''}`.trim()}>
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

		const poll = async () => {
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
				return;
			}
			let nextMs = 5000;
			try {
				const res = await fetch('/api/ollama/activity', { cache: 'no-store' });
				if (res.ok) {
					const data = (await res.json()) as OllamaActivitySnapshot;
					if (!cancelled) {
						setSnap(data);
						nextMs = data.activeWork ? 2000 : 6000;
					}
				}
			} catch {
				nextMs = 8000;
			}
			if (!cancelled) {
				timer = setTimeout(() => {
					void poll();
				}, nextMs);
			}
		};

		const onVisibilityChange = () => {
			if (cancelled) return;
			if (document.visibilityState === 'visible') {
				if (timer) clearTimeout(timer);
				void poll();
			} else if (timer) {
				clearTimeout(timer);
				timer = null;
			}
		};

		document.addEventListener('visibilitychange', onVisibilityChange);
		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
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
				<span className='inline-block h-2 w-2 shrink-0 rounded-full bg-app-status-amber-dot' />
				<span className='shrink-0 font-semibold tracking-tight text-app-status-amber-fg'>Ollama Offline</span>
				<span className='min-w-0 flex-1 truncate text-app-status-amber-muted'>Start local Ollama on :11434</span>
			</Shell>
		);
	}

	if (!hasWork) {
		const primary = snap.loadedModels[0];
		const modelBit = primary ?
			[primary.name, primary.parameterSize, primary.sizeVramGb ? `${primary.sizeVramGb}GB` : null]
				.filter(Boolean)
				.join(' · ')
		:	'no model in VRAM';
		const extra = snap.loadedModels.length > 1 ? ` +${snap.loadedModels.length - 1}` : '';
		const readyText = clean(`${modelBit}${extra} · Idle`);
		return (
			<Shell tone='emerald' className={className}>
				<span className='inline-block h-2 w-2 shrink-0 rounded-full bg-app-status-emerald-dot' />
				<span className='shrink-0 font-semibold tracking-tight text-app-status-emerald-fg'>Ollama Ready</span>
				<span className='min-w-0 flex-1 truncate text-app-status-emerald-muted' title={readyText}>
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
			<span className='relative flex h-2.5 w-2.5 shrink-0'>
				<span className='absolute inline-flex h-full w-full animate-ping rounded-full bg-app-status-sky-dot opacity-75' />
				<span className='relative inline-flex h-2.5 w-2.5 rounded-full bg-app-status-sky-dot' />
			</span>
			<span className='shrink-0 font-semibold tracking-tight text-app-status-sky-fg'>Ollama</span>
			<span className='shrink-0 rounded bg-app-status-sky-dot/30 px-1.5 py-0.5 font-mono !text-[11px] font-semibold text-app-status-sky-fg'>
				{totalActive} active
			</span>
			{primaryModel ?
				<span
					className='hidden max-w-[10rem] shrink truncate rounded border border-app-status-sky-border bg-app-status-sky-bg px-1.5 py-0.5 font-mono !text-[11px] text-app-status-sky-muted sm:inline'
					title={primaryModel}>
					{primaryModel}
				</span>
			:	null}
			<span className='min-w-0 flex-1 truncate text-app-status-sky-muted' title={activeChunk.text}>
				{activeChunk.text}
			</span>
			{totalActive > 1 ?
				<span className='shrink-0 font-mono !text-[10px] text-app-status-sky-muted/80'>
					{((chunkIdx % totalActive) + 1).toLocaleString()}/{totalActive.toLocaleString()}
				</span>
			:	null}
		</Shell>
	);
}
