'use client';

import { useEffect, useState } from 'react';
import type { OllamaActivitySnapshot } from '@/lib/research/ollamaActivityTypes';

function formatElapsed(startedAt: string): string {
	const ms = Date.now() - Date.parse(startedAt);
	if (!Number.isFinite(ms) || ms < 0) return '0s';
	const sec = Math.floor(ms / 1000);
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	return `${min}m ${sec % 60}s`;
}

export default function OllamaStatusBar({ className = '' }: { className?: string }) {
	const [snap, setSnap] = useState<OllamaActivitySnapshot | null>(null);
	const [expanded, setExpanded] = useState(false);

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

	if (!snap) return null;

	const aliveWorkers = snap.workers.filter((w) => w.alive);
	const inApp = snap.inAppTasks;
	const hasWork = inApp.length > 0 || aliveWorkers.length > 0;

	if (!snap.reachable && !hasWork) {
		return (
			<div
				className={`ollama-status-bar sticky top-0 z-30 mb-3 flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 !text-[11px] text-amber-800 backdrop-blur-sm dark:text-amber-200 ${className}`}>
				<span className='inline-block h-2 w-2 rounded-full bg-amber-400' />
				<span className='font-semibold !text-[11px]'>Ollama Offline</span>
				<span className='opacity-75 !text-[11px]'>Start local Ollama (`127.0.0.1:11434`) to run AI research &amp; timeline synthesis.</span>
			</div>
		);
	}

	if (!hasWork) {
		const primary = snap.loadedModels[0];
		return (
			<div
				className={`ollama-status-bar sticky top-0 z-30 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-1.5 !text-[11px] text-emerald-900 backdrop-blur-sm dark:text-emerald-200/90 ${className}`}>
				<span className='inline-block h-2 w-2 rounded-full bg-emerald-400' />
				<span className='font-semibold !text-[11px]'>Ollama Ready</span>
				{primary ?
					<span className='opacity-80 !text-[11px]'>
						{primary.name}
						{primary.parameterSize ? ` · ${primary.parameterSize}` : ''}
						{primary.sizeVramGb ? ` · ${primary.sizeVramGb} GB VRAM` : ''}
						{snap.loadedModels.length > 1 ? ` (+${snap.loadedModels.length - 1} loaded)` : ''}
					</span>
				:	<span className='opacity-80 !text-[11px]'>Online · no model loaded in VRAM</span>}
				<span className='opacity-60 !text-[11px]'>· Idle</span>
			</div>
		);
	}

	const totalActive = inApp.length + aliveWorkers.length;

	return (
		<div
			className={`ollama-status-bar sticky top-0 z-30 mb-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 !text-[11px] text-sky-950 backdrop-blur-sm dark:text-sky-100 ${className}`}>
			<div className='flex flex-wrap items-center justify-between gap-2'>
				<div className='flex flex-wrap items-center gap-2'>
					<span className='relative flex h-2.5 w-2.5 shrink-0'>
						<span className='absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75' />
						<span className='relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-400' />
					</span>
					<span className='font-semibold tracking-tight !text-[11px]'>Ollama Running</span>
					<span className='rounded bg-sky-500/25 px-1.5 py-0.5 font-mono !text-[10px] font-semibold'>
						{totalActive} active
					</span>
					{snap.loadedModels.map((m) => (
						<span
							key={m.name}
							className='rounded border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 font-mono !text-[10px] text-sky-900 dark:text-sky-200'>
							{m.name}
							{m.sizeVramGb ? ` (${m.sizeVramGb} GB)` : ''}
						</span>
					))}
				</div>
				{totalActive > 1 ?
					<button
						type='button'
						onClick={() => setExpanded((v) => !v)}
						className='cursor-pointer rounded border border-sky-400/35 bg-transparent px-1.5 py-0.5 !text-[10px] font-semibold text-sky-800 hover:bg-sky-500/15 dark:text-sky-200'>
						{expanded ? 'Compact' : `Show all ${totalActive} active`}
					</button>
				:	null}
			</div>

			<div className='mt-1.5 space-y-1'>
				{inApp.map((task) => (
					<div
						key={task.id}
						className='flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-sky-400/20 bg-black/5 px-2 py-1 !text-[11px] dark:bg-black/25'>
						{task.stepNumber != null && task.totalSteps != null ?
							<span className='rounded bg-sky-500/25 px-1.5 py-0.5 font-mono !text-[10px] font-semibold text-sky-900 dark:text-sky-200'>
								Step {task.stepNumber}/{task.totalSteps}
							</span>
						:	<span className='rounded bg-sky-500/25 px-1.5 py-0.5 font-mono !text-[10px] font-semibold text-sky-900 dark:text-sky-200'>
								Active
							</span>
						}
						<span className='font-semibold !text-[11px]'>{task.title}</span>
						<span className='opacity-60 !text-[11px]'>→</span>
						<span className='!text-[11px] text-sky-900 dark:text-sky-200'>{task.step}</span>
						{task.model ?
							<span className='font-mono !text-[10px] opacity-70'>[{task.model}]</span>
						:	null}
						<span className='ml-auto font-mono !text-[10px] opacity-65'>{formatElapsed(task.startedAt)}</span>
					</div>
				))}

				{(expanded ? aliveWorkers : aliveWorkers.slice(0, inApp.length > 0 ? 1 : 2)).map((w) => (
					<div
						key={w.id}
						className='flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-sky-400/20 bg-black/5 px-2 py-1 !text-[11px] dark:bg-black/25'>
						<span className='rounded bg-emerald-500/25 px-1.5 py-0.5 font-mono !text-[10px] font-semibold text-emerald-900 dark:text-emerald-200'>
							{w.label}
						</span>
						<span className='font-medium !text-[11px] text-sky-900 dark:text-sky-200'>{w.step}</span>
						{w.currentItem ?
							<span className='max-w-[30rem] truncate opacity-80 !text-[11px]' title={w.currentItem}>
								· {w.currentItem}
							</span>
						:	null}
						<span className='ml-auto font-mono !text-[10px] opacity-75'>
							{w.enrichedTotal.toLocaleString()} / {w.total.toLocaleString()}
							{w.ratePerMin != null && w.ratePerMin > 0 ? ` · ${w.ratePerMin}/min` : ''}
						</span>
					</div>
				))}
			</div>
		</div>
	);
}
