'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import { AI_CHAT_POPUP_WIDTH, openAppPopup } from '@/lib/research/openAppPopup';
import {
	CONTROL_BTN,
	INNER_SURFACE,
	NOTICE_STRIP,
	PANEL_BG,
	PANEL_OUTLINE,
	PRIMARY_BTN,
	TOP_CHROME_BTN,
	TOP_CHROME_ICON_BTN,
} from '@/lib/research/uiTheme';

type Knob = {
	env: string;
	defaultValue: string;
	summary: string;
	affects: string;
	ollamaSensitive?: boolean;
	configured: string | null;
	effective: string;
};

type PipelineStep = {
	id: string;
	lane: 'chat' | 'profiles' | 'data' | 'infra';
	title: string;
	detail: string;
	codePath: string;
	perfNote?: string;
};

type DashboardPayload = {
	ok: boolean;
	checkedAt: string;
	architectureAscii: string;
	pipelineSteps: PipelineStep[];
	surfaces: Array<{ href: string; label: string; note: string }>;
	knobs: Knob[];
	models: {
		defaultResearch: string;
		preferredChat: string[];
		preferredTools: string[];
		preferredReason: string[];
		preferredRouter: string[];
		preferredFactcheck: string[];
		preferredVisionOcr?: string[];
		installed: string[];
		ollamaOk: boolean;
		ollamaError: string | null;
		baseUrl: string;
		plannerEnabled: boolean;
		heavyReasonEnabled: boolean;
		numCtx: number;
	};
	tools: { count: number; names: string[] };
	live: {
		ollama: { ok: boolean; baseUrl: string; modelCount: number; error: string | null };
		activity: {
			ok: boolean;
			reachable: boolean;
			activeWork: boolean;
			loadedModels: Array<{
				name: string;
				parameterSize: string | null;
				sizeVramGb: number | null;
				sizeSystemGb?: number | null;
				expiresAt: string | null;
			}>;
			gpu?: {
				name: string | null;
				totalGb: number | null;
				usedGb: number | null;
				freeGb: number | null;
				utilPercent: number | null;
			} | null;
			inAppTasks: Array<{
				id: string;
				kind: string;
				title: string;
				step: string;
				stepNumber: number | null;
				totalSteps: number | null;
				model: string | null;
				updatedAt: string;
			}>;
			workers: Array<{
				id: string;
				label: string;
				alive: boolean;
				state: string;
				model: string | null;
				step: string;
				currentItem: string | null;
				enrichedTotal: number;
				total: number;
				ratePerMin: number | null;
				etaHours: number | null;
			}>;
			checkedAt: string;
		};
		knowledge: Record<string, unknown>;
		profiles: Record<string, unknown>;
		host?: {
			hostname: string;
			platform: string;
			arch: string;
			node: string;
			pid: number;
			cwd: string;
			uptimeSec: number;
			uptimeHuman: string;
			port: string;
			loadavg: number[];
			freememGb: number;
			totalmemGb: number;
		};
		sidecars: {
			kiwix: { origin: string; ok: boolean; ms: number; error?: string };
			searxng: { origin: string; ok: boolean; ms: number; error?: string };
			comfyui?: { origin: string; ok: boolean; ms: number; error?: string };
			redis?: {
				ok: boolean;
				enabled: boolean;
				url: string;
				ms: number;
				error?: string;
				version?: string | null;
				mode?: string | null;
				role?: string | null;
				uptimeSec?: number | null;
				uptimeHuman?: string | null;
				usedMemoryHuman?: string | null;
				peakMemoryHuman?: string | null;
				maxMemoryHuman?: string | null;
				connectedClients?: number | null;
				keys?: number | null;
				keyspace?: string | null;
				os?: string | null;
				tcpPort?: string | null;
				processId?: string | null;
			};
			nbi?: {
				ok: boolean;
				dir: string;
				files: Array<{ name: string; exists: boolean; bytes: number }>;
			};
			nid?: {
				ok: boolean;
				dir: string;
				files: Array<{ name: string; exists: boolean; bytes: number }>;
			};
		};
	};
	pwa: { swVersionHint: string; dataApiCache: string; shellCache: string };
};

const LANE_LABEL: Record<PipelineStep['lane'], string> = {
	chat: 'Chat',
	profiles: 'Profiles',
	data: 'Data',
	infra: 'Infra',
};

const LANE_TONE: Record<PipelineStep['lane'], string> = {
	chat: 'dashboard-lane-badge--chat',
	profiles: 'dashboard-lane-badge--profiles',
	data: 'dashboard-lane-badge--data',
	infra: 'dashboard-lane-badge--infra',
};

function StatusDot({ ok }: { ok: boolean | null }) {
	const tone =
		ok === true
			? 'dashboard-dot--ok'
			: ok === false
				? 'dashboard-dot--err'
				: 'dashboard-dot--idle';
	return <span className={`dashboard-dot ${tone}`} aria-hidden />;
}

function fmtNum(n: unknown): string {
	const v = Number(n);
	if (!Number.isFinite(v)) return '—';
	return v.toLocaleString();
}

export default function ArchitectureDashboard() {
	const [data, setData] = useState<DashboardPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [laneFilter, setLaneFilter] = useState<'all' | PipelineStep['lane']>('all');
	const [showTools, setShowTools] = useState(false);

	const load = useCallback(async (opts?: { showSpinner?: boolean }) => {
		if (opts?.showSpinner) setLoading(true);
		try {
			const res = await fetch('/api/dashboard', { cache: 'no-store' });
			const json = (await res.json()) as DashboardPayload & { error?: string };
			if (!res.ok || !json.ok) {
				setError(json.error || `HTTP ${res.status}`);
				return;
			}
			setData(json);
			setError(null);
		} catch (err: unknown) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
		const id = window.setInterval(() => {
			void load();
		}, 8000);
		return () => window.clearInterval(id);
	}, [load]);

	const steps =
		data?.pipelineSteps.filter((s) => laneFilter === 'all' || s.lane === laneFilter) || [];

	const knowledge = data?.live.knowledge || {};
	const profiles = data?.live.profiles || {};

	return (
		<div className={`dashboard-page ${PANEL_BG}`}>
			<main className='dashboard-main'>
				{/* Top Header — action row only (matches Profiles) */}
				<header className='dashboard-header'>
					<div className='dashboard-header__row'>
						<button
							type='button'
							title='Refresh dashboard (Ctrl+click: hard reload browser)'
							aria-label='Refresh'
							aria-busy={loading}
							onClick={(e) => {
								if (e.ctrlKey || e.metaKey) {
									window.location.reload();
									return;
								}
								if (loading) return;
								void load({ showSpinner: true });
							}}
							className={TOP_CHROME_ICON_BTN}
						>
							<svg
								className={loading ? 'icon-sm icon-spin' : 'icon-sm'}
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'
							>
								<path d='M21 12a9 9 0 1 1-2.1-5.7' />
								<path d='M21 3v6h-6' />
							</svg>
						</button>
						{data?.surfaces
							.filter((s) => s.href !== '/dashboard')
							.map((s) =>
								s.href === '/chat' || s.label === 'AI Chat' ? (
									<button
										key={s.href}
										type='button'
										title={s.note || 'Open AI Chat in a resizable popup window'}
										onClick={() => {
											openAppPopup('/chat?popup=1', 'ai-research-chat', {
												width: AI_CHAT_POPUP_WIDTH,
												scrollbars: false,
											});
										}}
										className={TOP_CHROME_BTN}
									>
										{s.label}
									</button>
								) : (
									<Link
										key={s.href}
										href={s.href}
										className={TOP_CHROME_BTN}
										title={s.note}
									>
										{s.label}
									</Link>
								),
							)}
					</div>
				</header>

				{/* Shared Ollama bar — outside dashboard font lock so it matches Profiles */}
				<div className='dashboard-status-wrap'>
					<OllamaStatusBar />
				</div>

				<div className='dashboard-ui'>
				{error ? (
					<div className='dashboard-error'>
						{error}
					</div>
				) : null}
				{loading && !data ? (
					<p className='dashboard-loading'>Loading dashboard…</p>
				) : null}

				{data ? (
					<>
						{/* Live health */}
						<section className={`dashboard-section ${PANEL_OUTLINE}`}>
							<div className='dashboard-section__header'>
								<h2 className='dashboard-section__title'>Live health</h2>
								<span className='dashboard-section__meta'>
									checked {new Date(data.checkedAt).toLocaleTimeString()}
								</span>
							</div>
							<div className='dashboard-health-grid'>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>
										<StatusDot ok={data.live.ollama.ok} />
										Ollama
									</div>
									<p className='dashboard-card__line--soft'>{data.live.ollama.baseUrl}</p>
									<p className='dashboard-card__line--mt'>
										{data.live.ollama.modelCount} tags · default{' '}
										<code className='dashboard-code-sm'>{data.models.defaultResearch}</code>
									</p>
									<p className='dashboard-card__line--mt-muted'>
										VRAM{' '}
										{data.live.activity.gpu?.totalGb != null
											? `${data.live.activity.gpu.usedGb ?? '—'}/${data.live.activity.gpu.totalGb} GB${
													data.live.activity.gpu.utilPercent != null
														? ` · ${data.live.activity.gpu.utilPercent}%`
														: ''
												}${data.live.activity.gpu.name ? ` · ${data.live.activity.gpu.name}` : ''}`
											: data.live.activity.loadedModels?.length
												? data.live.activity.loadedModels
														.map((m) =>
															[m.name, m.sizeVramGb != null ? `${m.sizeVramGb}GB weights` : null]
																.filter(Boolean)
																.join(' '),
														)
														.join(', ')
												: 'empty'}
										{data.live.activity.activeWork ? ' · working' : ' · idle'}
									</p>
									<p className='dashboard-card__line--mt-muted'>
										ctx {data.models.numCtx} · planner{' '}
										{data.models.plannerEnabled ? 'on' : 'off'} · heavy reason{' '}
										{data.models.heavyReasonEnabled ? 'on' : 'off'}
									</p>
									{data.live.ollama.error ? (
										<p className='dashboard-card__line--mt-muted' title={data.live.ollama.error}>
											{data.live.ollama.ok ? 'tags probe delayed' : 'tags probe failed'}:{' '}
											{data.live.ollama.error.length > 96
												? `${data.live.ollama.error.slice(0, 96)}…`
												: data.live.ollama.error}
										</p>
									) : null}
								</div>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>
										<StatusDot
											ok={
												knowledge.restricted === true ? null : Boolean(knowledge.ok)
											}
										/>
										Knowledge
									</div>
									{knowledge.restricted ? (
										<p className='dashboard-card__line--muted'>Restricted on this host</p>
									) : (
										<>
											<p className='dashboard-card__line'>
												{fmtNum(knowledge.projectCount)} projects ·{' '}
												{fmtNum(knowledge.documentCount)} docs ·{' '}
												{fmtNum(knowledge.chunkCount)} chunks
											</p>
											<p className='dashboard-card__line--mt-muted'>
												embed <code className='dashboard-code-sm'>{String(knowledge.embedModel || '—')}</code>
												{knowledge.embedModelInstalled === false ?
													' · missing (ollama pull)'
												: knowledge.embedModelInstalled === true ?
													' · installed'
												:	''}
												{knowledge.needsReindex ? ' · needs reindex' : ''}
											</p>
										</>
									)}
								</div>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>
										<StatusDot
											ok={
												profiles.restricted === true ? null : Boolean(profiles.ok)
											}
										/>
										Profiles
									</div>
									{profiles.restricted ? (
										<p className='dashboard-card__line--muted'>Restricted on this host</p>
									) : (
										<>
											<p className='dashboard-card__line'>{fmtNum(profiles.totalProfiles)} profiles</p>
											<p className='dashboard-card__line--mt-muted'>
												{fmtNum(profiles.totalLinks)} links ·{' '}
												{fmtNum(profiles.totalTimelineEntries)} timeline ·{' '}
												{fmtNum(profiles.totalAlignments)} alignments
											</p>
										</>
									)}
								</div>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>Sidecars · PWA</div>
									<p className='dashboard-card__sidecar'>
										<StatusDot
											ok={
												!data.live.sidecars.kiwix.ok ? false
												: data.live.sidecars.kiwix.ms > 800 ? null
												: true
											}
										/>
										Kiwix {data.live.sidecars.kiwix.ms}ms
										{data.live.sidecars.kiwix.error ?
											<span className='dashboard-card__line--muted'> · {data.live.sidecars.kiwix.error}</span>
										:	null}
									</p>
									<p className='dashboard-card__sidecar dashboard-card__sidecar--mt'>
										<StatusDot
											ok={
												!data.live.sidecars.searxng.ok ? false
												: data.live.sidecars.searxng.ms > 800 ? null
												: true
											}
										/>
										SearXNG {data.live.sidecars.searxng.ms}ms
										{data.live.sidecars.searxng.error ?
											<span className='dashboard-card__line--muted'> · {data.live.sidecars.searxng.error}</span>
										:	null}
									</p>
									<p className='dashboard-card__sidecar dashboard-card__sidecar--mt'>
										<StatusDot
											ok={
												!data.live.sidecars.comfyui ? false
												: !data.live.sidecars.comfyui.ok ? false
												: data.live.sidecars.comfyui.ms > 800 ? null
												: true
											}
										/>
										ComfyUI{' '}
										{data.live.sidecars.comfyui?.ok ?
											`${data.live.sidecars.comfyui.ms}ms`
										:	`down${data.live.sidecars.comfyui?.error ? ` · ${data.live.sidecars.comfyui.error}` : ''}`}
									</p>
									<p className='dashboard-card__sidecar dashboard-card__sidecar--mt'>
										<StatusDot ok={data.live.sidecars.nbi?.ok ?? false} />
										NBI{' '}
										{data.live.sidecars.nbi ?
											`${data.live.sidecars.nbi.files.filter((f) => f.exists).length}/${data.live.sidecars.nbi.files.length} files`
										:	'missing'}
									</p>
									<p className='dashboard-card__sidecar dashboard-card__sidecar--mt'>
										<StatusDot ok={data.live.sidecars.nid?.ok ?? false} />
										NID{' '}
										{data.live.sidecars.nid?.ok ?
											`${fmtNum(Math.round((data.live.sidecars.nid.files[0]?.bytes || 0) / 1_000_000))} MB nation.csv`
										:	'missing'}
									</p>
									<p className='dashboard-card__line--mt-muted'>
										SW {data.pwa.swVersionHint} · data cache {data.pwa.dataApiCache}
									</p>
									<p className='dashboard-card__line--mt-muted' title='HTTP origins for process sidecars'>
										{[
											data.live.sidecars.kiwix?.origin,
											data.live.sidecars.searxng?.origin,
											data.live.sidecars.comfyui?.origin,
										]
											.filter(Boolean)
											.map((u) => String(u).replace(/^https?:\/\//, ''))
											.join(' · ')}
									</p>
								</div>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>
										<StatusDot
											ok={
												data.live.sidecars.redis?.enabled === false ? null
												: data.live.sidecars.redis ? data.live.sidecars.redis.ok
												: false
											}
										/>
										Redis
									</div>
									{data.live.sidecars.redis?.enabled === false ? (
										<p className='dashboard-card__line--muted'>Disabled by env</p>
									) : !data.live.sidecars.redis ? (
										<p className='dashboard-card__line--muted'>No Redis probe</p>
									) : (
										<>
											<p className='dashboard-card__line--soft' title={data.live.sidecars.redis.url}>
												{data.live.sidecars.redis.url}
											</p>
											<p className='dashboard-card__line--mt'>
												{data.live.sidecars.redis.ok ?
													`${data.live.sidecars.redis.ms}ms`
												:	`down${data.live.sidecars.redis.error ? ` · ${data.live.sidecars.redis.error}` : ''}`}
												{data.live.sidecars.redis.version ?
													` · v${data.live.sidecars.redis.version}`
												:	''}
												{data.live.sidecars.redis.role ? ` · ${data.live.sidecars.redis.role}` : ''}
												{data.live.sidecars.redis.mode && data.live.sidecars.redis.mode !== 'standalone' ?
													` · ${data.live.sidecars.redis.mode}`
												:	''}
											</p>
											<p className='dashboard-card__line--mt-muted'>
												mem {data.live.sidecars.redis.usedMemoryHuman || '—'}
												{data.live.sidecars.redis.peakMemoryHuman ?
													` peak ${data.live.sidecars.redis.peakMemoryHuman}`
												:	''}
												{data.live.sidecars.redis.maxMemoryHuman ?
													` max ${data.live.sidecars.redis.maxMemoryHuman}`
												:	''}
											</p>
											<p className='dashboard-card__line--mt-muted'>
												keys {fmtNum(data.live.sidecars.redis.keys)}
												{data.live.sidecars.redis.connectedClients != null ?
													` · ${data.live.sidecars.redis.connectedClients} clients`
												:	''}
												{data.live.sidecars.redis.uptimeHuman ?
													` · up ${data.live.sidecars.redis.uptimeHuman}`
												:	''}
											</p>
											{data.live.sidecars.redis.os || data.live.sidecars.redis.tcpPort || data.live.sidecars.redis.processId ?
												<p className='dashboard-card__line--mt-muted'>
													{[
														data.live.sidecars.redis.tcpPort ? `:${data.live.sidecars.redis.tcpPort}` : null,
														data.live.sidecars.redis.processId ? `pid ${data.live.sidecars.redis.processId}` : null,
														data.live.sidecars.redis.os,
													]
														.filter(Boolean)
														.join(' · ')}
												</p>
											:	null}
										</>
									)}
								</div>
								<div className={`dashboard-card ${INNER_SURFACE}`}>
									<div className='dashboard-card__head'>
										<StatusDot ok={Boolean(data.live.host)} />
										Host · runtime
									</div>
									{data.live.host ? (
										<>
											<p className='dashboard-card__line--soft'>
												{data.live.host.hostname}:{data.live.host.port}
											</p>
											<p className='dashboard-card__line--mt'>
												{data.live.host.node} · {data.live.host.arch}
											</p>
											<p className='dashboard-card__line--mt-muted' title={data.live.host.platform}>
												{data.live.host.platform}
											</p>
											<p className='dashboard-card__line--mt-muted'>
												RAM {data.live.host.freememGb}/{data.live.host.totalmemGb} GB free · load{' '}
												{data.live.host.loadavg.join(' ')} · up {data.live.host.uptimeHuman}
											</p>
											<p className='dashboard-card__line--mt-muted' title={data.live.host.cwd}>
												pid {data.live.host.pid} · {data.live.host.cwd}
											</p>
										</>
									) : (
										<p className='dashboard-card__line--muted'>No host probe</p>
									)}
								</div>
							</div>
						</section>

						{/* Architecture (2/3) + Active work (1/3). Active work sticks while Architecture scrolls. */}
						<section className='dashboard-arch-grid'>
							<div className={`dashboard-section dashboard-arch-main ${PANEL_OUTLINE}`}>
								<h2 className='dashboard-section__title--mb'>Architecture</h2>
								<pre className='architecture-ascii'>
									{data.architectureAscii}
								</pre>
							</div>
							<div className={`dashboard-section dashboard-arch-side ${PANEL_OUTLINE}`}>
								<h2 className='dashboard-section__title--mb'>Active work (Ollama activity)</h2>
								{!data.live.activity.activeWork &&
								!(data.live.activity.inAppTasks?.length > 0) &&
								!(data.live.activity.workers?.some((w) => w.alive)) ? (
									<p className={`dashboard-idle-notice ${NOTICE_STRIP}`}>
										Idle — ask a question or run enrich to see step progress here.
									</p>
								) : (
									<div className='dashboard-activity-groups'>
										{(data.live.activity.inAppTasks || []).length > 0 ? (
											<div>
												<h3 className='dashboard-subhead'>
													In-app tasks
												</h3>
												<ul className='dashboard-activity-list'>
													{(data.live.activity.inAppTasks || []).map((t) => (
														<li key={t.id} className={`dashboard-activity-item ${INNER_SURFACE}`}>
															<div className='dashboard-activity-item__title'>{t.title}</div>
															<div className='dashboard-activity-item__step'>
																{t.stepNumber != null && t.totalSteps != null
																	? `Step ${t.stepNumber}/${t.totalSteps}: `
																	: null}
																{t.step}
															</div>
															<div className='dashboard-activity-item__meta'>
																{t.kind}
																{t.model ? ` · ${t.model}` : ''}
															</div>
														</li>
													))}
												</ul>
											</div>
										) : null}
										{(data.live.activity.workers || []).some((w) => w.alive) ? (
											<div>
												<h3 className='dashboard-subhead'>
													Background workers
												</h3>
												<ul className='dashboard-activity-list'>
													{(data.live.activity.workers || [])
														.filter((w) => w.alive)
														.map((w) => (
															<li key={w.id} className={`dashboard-activity-item ${INNER_SURFACE}`}>
																<div className='dashboard-activity-item__title'>{w.label}</div>
																<div className='dashboard-activity-item__step'>
																	{w.step}
																	{w.currentItem ? ` — ${w.currentItem}` : ''}
																</div>
																<div className='dashboard-activity-item__mono'>
																	{w.enrichedTotal.toLocaleString()}
																	{w.total > 0 ? ` / ${w.total.toLocaleString()}` : ''}
																	{w.ratePerMin != null && w.ratePerMin > 0
																		? ` · ${w.ratePerMin.toFixed(1)}/min`
																		: ''}
																	{w.etaHours != null ? ` · ETA ${w.etaHours.toFixed(1)}h` : ''}
																</div>
															</li>
														))}
												</ul>
											</div>
										) : null}
										{(data.live.activity.loadedModels || []).length > 0 ? (
											<div>
												<h3 className='dashboard-subhead'>
													Loaded models
												</h3>
												<ul className='dashboard-activity-list dashboard-activity-list--tight'>
													{(data.live.activity.loadedModels || []).map((m) => (
														<li key={m.name} className={`dashboard-activity-item--compact ${INNER_SURFACE}`}>
															<code>{m.name}</code>
															{m.sizeVramGb ? ` · ${m.sizeVramGb.toFixed(1)} GB VRAM` : ''}
															{m.sizeSystemGb ? ` · ${m.sizeSystemGb.toFixed(1)} GB RAM` : ''}
															{m.parameterSize ? ` · ${m.parameterSize}` : ''}
														</li>
													))}
												</ul>
											</div>
										) : null}
									</div>
								)}
							</div>
						</section>

						{/* Pipeline steps — multi-column on wide screens */}
						<section className={`dashboard-section ${PANEL_OUTLINE}`}>
							<div className='dashboard-section__header'>
								<h2 className='dashboard-section__title'>Workflow steps</h2>
								<div className='dashboard-lane-filters'>
									{(['all', 'chat', 'profiles', 'data', 'infra'] as const).map((lane) => (
										<button
											key={lane}
											type='button'
											onClick={() => setLaneFilter(lane)}
											className={`dashboard-lane-btn ${
												laneFilter === lane ? PRIMARY_BTN : CONTROL_BTN
											}`}
										>
											{lane === 'all' ? 'All' : LANE_LABEL[lane]}
										</button>
									))}
								</div>
							</div>
							<ol className='dashboard-steps-list'>
								{steps.map((s, i) => (
									<li key={s.id} className={`dashboard-step-card ${INNER_SURFACE}`}>
										<div className='dashboard-step-card__head'>
											<span className='dashboard-step-card__num'>{i + 1}</span>
											<span
												className={`dashboard-lane-badge ${LANE_TONE[s.lane]}`}
											>
												{LANE_LABEL[s.lane]}
											</span>
											<span className='dashboard-step-card__title'>{s.title}</span>
										</div>
										<p className='dashboard-step-card__detail'>{s.detail}</p>
										<p className='dashboard-step-card__path'>{s.codePath}</p>
										{s.perfNote ? (
											<p className='dashboard-step-card__perf'>{s.perfNote}</p>
										) : null}
									</li>
								))}
							</ol>
						</section>

						{/* Configuration knobs — full width */}
						<section className={`dashboard-section dashboard-section--full ${PANEL_OUTLINE}`}>
							<h2 className='dashboard-section__title--tight'>Configuration knobs</h2>
							<p className='dashboard-section__desc'>
								Effective values from the running server process. Orange badge = changes Ollama
								load / VRAM behavior. Set in shell env before <code>next dev</code> / process
								manager — this page is read-only.
							</p>
							<div className='dashboard-table-wrap'>
								<table className='dashboard-table'>
									<thead>
										<tr className='dashboard-table__row'>
											<th>Env</th>
											<th>Effective</th>
											<th>Default / notes</th>
											<th>Affects</th>
										</tr>
									</thead>
									<tbody>
										{data.knobs.map((k) => (
											<tr key={k.env} className='dashboard-table__row'>
												<td className='dashboard-table__env'>
													<code className='dashboard-code-sm'>{k.env}</code>
													{k.ollamaSensitive ? (
														<span className='dashboard-table__ollama-tag'>
															Ollama
														</span>
													) : null}
													{k.configured != null ? (
														<div className='dashboard-table__env-state'>set in env</div>
													) : (
														<div className='dashboard-table__env-state dashboard-table__env-state--default'>using default</div>
													)}
												</td>
												<td>
													<code className='dashboard-code-sm dashboard-table__effective'>{k.effective}</code>
												</td>
												<td className='dashboard-table__summary'>
													<div>{k.summary}</div>
													<div className='dashboard-table__default'>default {k.defaultValue}</div>
												</td>
												<td className='dashboard-table__affects'>{k.affects}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>

						{/* Model prefs + tools */}
						<section className='dashboard-two-col'>
							<div className={`dashboard-section ${PANEL_OUTLINE}`}>
								<h2 className='dashboard-section__title--mb'>Model preference lists</h2>
								{(
									[
										['Default', [data.models.defaultResearch]],
										['Chat', data.models.preferredChat],
										['Tools', data.models.preferredTools],
										['Reason', data.models.preferredReason],
										['Router', data.models.preferredRouter],
										['Vision / OCR', data.models.preferredVisionOcr || []],
										['Fact-check', data.models.preferredFactcheck],
									] as const
								).map(([label, list]) => (
									<div key={label} className='dashboard-model-group'>
										<div className='dashboard-model-label'>{label}</div>
										<p className='dashboard-model-list'>
											{list.length ? list.join(' · ') : '—'}
										</p>
									</div>
								))}
								<div className='dashboard-installed-block'>
									<div className='dashboard-model-label'>
										Installed ({data.models.installed.length})
									</div>
									<p className='dashboard-installed-list'>
										{data.models.installed.length ? data.models.installed.join(' · ') : '—'}
									</p>
								</div>
							</div>
							<div className={`dashboard-section ${PANEL_OUTLINE}`}>
								<div className='dashboard-section__header'>
									<h2 className='dashboard-section__title'>
										Agent tools ({data.tools.count})
									</h2>
									<button
										type='button'
										className={`dashboard-tools-btn ${CONTROL_BTN}`}
										onClick={() => setShowTools((v) => !v)}
									>
										{showTools ? 'Hide' : 'Show'} names
									</button>
								</div>
								<p className='dashboard-section__copy'>
									Tool set is selected per question (local corpora vs FINRA vs web). Chat and
									enrich stay network-only in the service worker.
								</p>
								{showTools ? (
									<p className='dashboard-tools-list'>
										{data.tools.names.join(' · ')}
									</p>
								) : null}
							</div>
						</section>
					</>
				) : null}
				</div>
			</main>
		</div>
	);
}
