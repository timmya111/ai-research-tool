'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { notifyJobComplete } from '@/lib/pwa/serviceWorker';
import type { OllamaActivitySnapshot } from '@/lib/research/ollamaActivityTypes';

const CHUNK_ROTATE_MS = 3500;
const LS_NOTIFY = 'research.pwa.notify';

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

function formatWhereLoaded(snap: OllamaActivitySnapshot): string | null {
	const vram = snap.loadedModels.reduce((sum, m) => sum + (m.sizeVramGb || 0), 0);
	const ram = snap.loadedModels.reduce((sum, m) => sum + (m.sizeSystemGb || 0), 0);
	const bits: string[] = [];
	if (vram > 0) bits.push(`${vram.toFixed(1)} GB VRAM`);
	if (ram > 0) bits.push(`${ram.toFixed(1)} GB RAM`);
	return bits.length ? bits.join(' · ') : null;
}

function formatGpuChip(snap: OllamaActivitySnapshot): string | null {
	const gpu = snap.gpu;
	if (!gpu || gpu.totalGb == null) return null;
	const used = gpu.usedGb != null ? gpu.usedGb.toFixed(1) : '—';
	const total = gpu.totalGb.toFixed(1);
	const util = gpu.utilPercent != null ? `${Math.round(gpu.utilPercent)}%` : '—%';
	return `${util} · ${used}/${total} GB`;
}

function gpuChipTitle(snap: OllamaActivitySnapshot): string {
	const gpu = snap.gpu;
	if (!gpu) return 'GPU';
	const devices = gpu.devices?.length ? gpu.devices : [gpu];
	const lines = devices.map((d) => {
		const name = String(d.name || 'GPU').replace(/^NVIDIA GeForce\s+/i, '');
		const used = d.usedGb != null ? d.usedGb.toFixed(1) : '—';
		const total = d.totalGb != null ? d.totalGb.toFixed(1) : '—';
		const util = d.utilPercent != null ? `${Math.round(d.utilPercent)}%` : '—%';
		return `${name}: ${util} · ${used}/${total} GB`;
	});
	if (devices.length > 1 && gpu.totalGb != null) {
		const used = gpu.usedGb != null ? gpu.usedGb.toFixed(1) : '—';
		lines.push(`Combined: ${used}/${gpu.totalGb.toFixed(1)} GB`);
	}
	return lines.join('\n');
}

function idleReadyText(snap: OllamaActivitySnapshot): string {
	const primary = snap.loadedModels[0];
	const where = formatWhereLoaded(snap);
	if (primary) {
		const extra = snap.loadedModels.length > 1 ? ` +${snap.loadedModels.length - 1}` : '';
		const modelBit = [primary.name, primary.parameterSize, primary.quantization].filter(Boolean).join(' · ');
		return clean(`${modelBit}${extra} · ${where || 'not in VRAM'} · Idle`);
	}
	const daemon = snap.installedCount;
	const disk = Number(snap.diskInstalledCount) || 0;
	let tagsBit: string;
	if (daemon > 0) {
		tagsBit = `${daemon} model${daemon === 1 ? '' : 's'} on daemon`;
	} else if (disk > 0) {
		tagsBit = `daemon 0 tags · ${disk} in ~/.ollama`;
	} else if (snap.tagsError) {
		tagsBit = 'tags probe failed';
	} else {
		tagsBit = 'no tags yet';
	}
	const def = snap.defaultModel ? `default ${snap.defaultModel}` : null;
	const ver = snap.version ? `v${snap.version}` : null;
	return clean([ver, tagsBit, def, where || 'nothing loaded', 'Idle'].filter(Boolean).join(' · '));
}

function describeSteps(snap: OllamaActivitySnapshot): { title: string; body: string } {
	const lines: string[] = [];
	for (const task of snap.inAppTasks) {
		const step =
			task.stepNumber != null && task.totalSteps != null
				? `Step ${task.stepNumber}/${task.totalSteps}`
				: 'Active';
		lines.push(
			clean(
				[step, task.title, task.step, task.model ? `[${task.model}]` : '', formatElapsed(task.startedAt)]
					.filter(Boolean)
					.join(' · '),
			),
		);
	}
	for (const w of snap.workers.filter((x) => x.alive)) {
		const progress =
			w.total > 0 ? `${w.enrichedTotal.toLocaleString()}/${w.total.toLocaleString()}` : null;
		lines.push(clean([w.label, w.step, w.currentItem, progress, w.model ? `[${w.model}]` : ''].join(' · ')));
	}
	const where = formatWhereLoaded(snap);
	if (where) lines.push(where);
	const first = snap.inAppTasks[0];
	const worker = snap.workers.find((w) => w.alive);
	const title = first
		? clean(
				[
					first.stepNumber != null && first.totalSteps != null
						? `Step ${first.stepNumber}/${first.totalSteps}`
						: 'Ollama',
					first.step || first.title,
				].join(' · '),
			)
		: worker
			? clean([worker.label, worker.step || worker.currentItem].filter(Boolean).join(' · '))
			: 'Ollama';
	return { title: title.slice(0, 80), body: lines.join('\n') || 'Working' };
}

function workFingerprint(snap: OllamaActivitySnapshot): string {
	const tasks = snap.inAppTasks.map((t) => t.id).sort().join(',');
	const workers = snap.workers.filter((w) => w.alive).map((w) => w.id).sort().join(',');
	return `${tasks}|${workers}`;
}

function stepFingerprint(snap: OllamaActivitySnapshot): string {
	const tasks = snap.inAppTasks
		.map((t) => `${t.id}:${t.stepNumber}:${t.step}:${t.model}`)
		.sort()
		.join(';');
	const workers = snap.workers
		.filter((w) => w.alive)
		.map((w) => `${w.id}:${w.step}:${w.currentItem}:${w.enrichedTotal}`)
		.sort()
		.join(';');
	return `${tasks}|${workers}`;
}

function notifyEnabled(): boolean {
	if (typeof window === 'undefined') return false;
	if (typeof Notification === 'undefined') return false;
	if (Notification.permission !== 'granted') return false;
	return localStorage.getItem(LS_NOTIFY) === '1';
}

function emitOllamaNotice(title: string, body: string, tag: string) {
	if (!notifyEnabled()) return;
	void notifyJobComplete({ title, body, url: '/dashboard', tag });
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
	const [canNotify, setCanNotify] = useState(false);
	const prevRef = useRef<OllamaActivitySnapshot | null>(null);

	useEffect(() => {
		setCanNotify(notifyEnabled());
	}, []);

	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;

		const poll = async () => {
			const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
			let nextMs = hidden ? 8000 : 5000;
			try {
				const res = await fetch('/api/ollama/activity', {
					cache: 'no-store',
					signal: AbortSignal.timeout(8000),
				});
				if (res.ok) {
					const data = (await res.json()) as OllamaActivitySnapshot;
					if (!cancelled) {
						const prev = prevRef.current;
						if (prev) {
							if (prev.reachable && !data.reachable) {
								emitOllamaNotice('Ollama offline', 'Local daemon on :11434 stopped answering.', 'ollama-offline');
							} else if (!prev.reachable && data.reachable) {
								emitOllamaNotice('Ollama online', 'Daemon is reachable again.', 'ollama-online');
							}
							const prevWork = workFingerprint(prev);
							const nextWork = workFingerprint(data);
							if (prevWork !== nextWork) {
								if (!prev.activeWork && data.activeWork) {
									const { title, body } = describeSteps(data);
									emitOllamaNotice(title, body, 'ollama-step');
								} else if (prev.activeWork && !data.activeWork) {
									const last = describeSteps(prev);
									emitOllamaNotice(
										'Ollama idle',
										['Finished.', last.body].filter(Boolean).join('\n'),
										'ollama-step',
									);
								}
							} else if (data.activeWork && stepFingerprint(prev) !== stepFingerprint(data)) {
								const { title, body } = describeSteps(data);
								emitOllamaNotice(title, body, 'ollama-step');
							}
						}
						prevRef.current = data;
						setSnap(data);
						nextMs = hidden ? 8000 : data.activeWork ? 1000 : 2000;
					}
				}
			} catch {
				nextMs = hidden ? 12000 : 8000;
			}
			if (!cancelled) {
				timer = setTimeout(() => {
					void poll();
				}, nextMs);
			}
		};

		const onVisibilityChange = () => {
			if (cancelled) return;
			if (timer) clearTimeout(timer);
			void poll();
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

	const toggleNotify = async () => {
		if (canNotify) {
			localStorage.setItem(LS_NOTIFY, '0');
			setCanNotify(false);
			return;
		}
		const ok = await notifyJobComplete({
			title: 'Ollama notifications on',
			body: 'Step titles, models, and GPU VRAM used/total will appear as the job advances.',
			url: '/dashboard',
			tag: 'ollama-notify-test',
		});
		if (ok) {
			localStorage.setItem(LS_NOTIFY, '1');
			setCanNotify(true);
		}
	};

	if (!snap) return null;

	const hasWork = chunks.length > 0;
	const gpuText = formatGpuChip(snap);
	const gpuChip = gpuText ? (
		<span className='ollama-status-bar__gpu' title={gpuChipTitle(snap)}>
			{gpuText}
		</span>
	) : null;
	const notifyBtn = (
		<button
			type='button'
			className={`ollama-status-bar__notify${canNotify ? ' ollama-status-bar__notify--on' : ''}`}
			title={canNotify ? 'Ollama desktop notifications on — click to disable' : 'Enable Ollama desktop notifications'}
			aria-pressed={canNotify}
			onClick={() => void toggleNotify()}
		>
			{canNotify ? '● notify' : 'notify'}
		</button>
	);

	if (!snap.reachable && !hasWork) {
		return (
			<Shell tone='amber' className={className}>
				<span className='ollama-status-bar__dot ollama-status-bar__dot--amber' />
				<span className='ollama-status-bar__label'>Ollama Offline</span>
				<span className='ollama-status-bar__msg'>Start local Ollama on :11434</span>
				{gpuChip}
				{notifyBtn}
			</Shell>
		);
	}

	if (!hasWork) {
		const readyText = idleReadyText(snap);
		return (
			<Shell tone='emerald' className={className}>
				<span className='ollama-status-bar__dot ollama-status-bar__dot--emerald' />
				<span className='ollama-status-bar__label'>Ollama Ready</span>
				<span className='ollama-status-bar__msg' title={readyText}>
					{readyText}
				</span>
				{gpuChip}
				{notifyBtn}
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
			<span className='ollama-status-bar__msg' title={activeChunk.text}>
				{activeChunk.text}
			</span>
			{totalActive > 1 ?
				<span className='ollama-status-bar__pager'>
					{((chunkIdx % totalActive) + 1).toLocaleString()}/{totalActive.toLocaleString()}
				</span>
			:	null}
			{gpuChip}
			{notifyBtn}
		</Shell>
	);
}
