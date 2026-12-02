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

/** Navy-shell status strip — light text only (no light-theme sky-950 / emerald-900). */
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
				className={`ollama-status-bar sticky top-0 z-30 mb-3 flex items-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 !text-[12px] text-amber-100 backdrop-blur-sm ${className}`}>
				<span className='inline-block h-2 w-2 shrink-0 rounded-full bg-amber-300' />
				<span className='font-semibold tracking-tight text-amber-50 !text-[12px]'>Ollama Offline</span>
				<span className='text-amber-100/90 !text-[12px]'>
					Start local Ollama (`127.0.0.1:11434`) to run AI research &amp; timeline synthesis.
				</span>
			</div>
		);
	}

	if (!hasWork) {
		const primary = snap.loadedModels[0];
		return (
			<div
				className={`ollama-status-bar sticky top-0 z-30 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-3 py-1.5 !text-[12px] text-emerald-50 backdrop-blur-sm ${className}`}>
				<span className='inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-300' />
				<span className='font-semibold tracking-tight text-emerald-50 !text-[12px]'>Ollama Ready</span>
				{primary ?
					<span className='text-emerald-100/95 !text-[12px]'>
						{primary.name}
						{primary.parameterSize ? ` · ${primary.parameterSize}` : ''}
						{primary.sizeVramGb ? ` · ${primary.sizeVramGb} GB VRAM` : ''}
						{snap.loadedModels.length > 1 ? ` (+${snap.loadedModels.length - 1} loaded)` : ''}
					</span>
				:	<span className='text-emerald-100/95 !text-[12px]'>Online · no model loaded in VRAM</span>}
				<span className='text-emerald-100/80 !text-[12px]'>· Idle</span>
			</div>
		);
	}

	const totalActive = inApp.length + aliveWorkers.length;

	return (
		<div
			className={`ollama-status-bar sticky top-0 z-30 mb-3 rounded-lg border border-sky-400/50 bg-sky-500/15 px-3 py-2 !text-[12px] text-sky-50 backdrop-blur-sm ${className}`}>
			<div className='flex flex-wrap items-center justify-between gap-2'>
				<div className='flex flex-wrap items-center gap-2'>
					<span className='relative flex h-2.5 w-2.5 shrink-0'>
						<span className='absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-300 opacity-75' />
						<span className='relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-300' />
					</span>
					<span className='font-semibold tracking-tight text-sky-50 !text-[12px]'>Ollama Running</span>
					<span className='rounded bg-sky-400/30 px-1.5 py-0.5 font-mono !text-[11px] font-semibold text-sky-50'>
						{totalActive} active
					</span>
					{snap.loadedModels.map((m) => (
						<span
							key={m.name}
							className='rounded border border-sky-300/45 bg-sky-400/20 px-1.5 py-0.5 font-mono !text-[11px] text-sky-100'>
							{m.name}
							{m.sizeVramGb ? ` (${m.sizeVramGb} GB)` : ''}
						</span>
					))}
				</div>
				{totalActive > 1 ?
					<button
						type='button'
						onClick={() => setExpanded((v) => !v)}
						className='cursor-pointer rounded border border-sky-300/45 bg-transparent px-1.5 py-0.5 !text-[11px] font-semibold text-sky-100 hover:bg-sky-400/20'>
						{expanded ? 'Compact' : `Show all ${totalActive} active`}
					</button>
				:	null}
			</div>

			<div className='mt-1.5 space-y-1'>
				{inApp.map((task) => (
					<div
						key={task.id}
						className='flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-sky-400/30 bg-black/30 px-2 py-1 !text-[12px]'>
						{task.stepNumber != null && task.totalSteps != null ?
							<span className='rounded bg-sky-400/30 px-1.5 py-0.5 font-mono !text-[11px] font-semibold text-sky-50'>
								Step {task.stepNumber}/{task.totalSteps}
							</span>
						:	<span className='rounded bg-sky-400/30 px-1.5 py-0.5 font-mono !text-[11px] font-semibold text-sky-50'>
								Active
							</span>
						}
						<span className='font-semibold text-sky-50 !text-[12px]'>{task.title}</span>
						<span className='text-sky-200/80 !text-[12px]'>→</span>
						<span className='text-sky-100 !text-[12px]'>{task.step}</span>
						{task.model ?
							<span className='font-mono !text-[11px] text-sky-200/85'>[{task.model}]</span>
						:	null}
						<span className='ml-auto font-mono !text-[11px] text-sky-200/85'>{formatElapsed(task.startedAt)}</span>
					</div>
				))}

				{(expanded ? aliveWorkers : aliveWorkers.slice(0, inApp.length > 0 ? 1 : 2)).map((w) => (
					<div
						key={w.id}
						className='flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-sky-400/30 bg-black/30 px-2 py-1 !text-[12px]'>
						<span className='rounded bg-emerald-400/30 px-1.5 py-0.5 font-mono !text-[11px] font-semibold text-emerald-50'>
							{w.label}
						</span>
						<span className='font-medium text-sky-100 !text-[12px]'>{w.step}</span>
						{w.currentItem ?
							<span className='max-w-[30rem] truncate text-sky-100/90 !text-[12px]' title={w.currentItem}>
								· {w.currentItem}
							</span>
						:	null}
						<span className='ml-auto font-mono !text-[11px] text-sky-200/90'>
							{w.enrichedTotal.toLocaleString()} / {w.total.toLocaleString()}
							{w.ratePerMin != null && w.ratePerMin > 0 ? ` · ${w.ratePerMin}/min` : ''}
						</span>
					</div>
				))}
			</div>
		</div>
	);
}
