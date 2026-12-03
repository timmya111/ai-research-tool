'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import AppFontPicker from '@/components/AppFontPicker';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import { AI_CHAT_POPUP_WIDTH, openAppPopup } from '@/lib/research/openAppPopup';
import {
	CONTROL_BTN,
	INNER_SURFACE,
	NOTICE_STRIP,
	PANEL_BG,
	PANEL_DIVIDER,
	PANEL_OUTLINE,
	PRIMARY_BTN,
	TOP_CHROME_BTN,
	TOP_CHROME_PRIMARY_BTN,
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
				expiresAt: string | null;
			}>;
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
		sidecars: {
			kiwix: { origin: string; ok: boolean; ms: number; error?: string };
			searxng: { origin: string; ok: boolean; ms: number; error?: string };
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
	chat: 'border-app-accent-border bg-app-accent-soft text-app-accent-chip-fg',
	profiles: 'border-app-border bg-app-control-bg-faint text-app-fg-soft',
	data: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100',
	infra: 'border-zinc-400/40 bg-zinc-500/10 text-zinc-200',
};

function StatusDot({ ok }: { ok: boolean | null }) {
	const tone =
		ok === true ? 'bg-emerald-400' : ok === false ? 'bg-rose-400' : 'bg-zinc-500';
	return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone}`} aria-hidden />;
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
	const [autoRefresh, setAutoRefresh] = useState(true);
	const [laneFilter, setLaneFilter] = useState<'all' | PipelineStep['lane']>('all');
	const [showTools, setShowTools] = useState(false);

	const load = useCallback(async () => {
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
	}, [load]);

	useEffect(() => {
		if (!autoRefresh) return;
		const id = window.setInterval(() => void load(), 5000);
		return () => window.clearInterval(id);
	}, [autoRefresh, load]);

	const steps =
		data?.pipelineSteps.filter((s) => laneFilter === 'all' || s.lane === laneFilter) || [];

	const knowledge = data?.live.knowledge || {};
	const profiles = data?.live.profiles || {};

	return (
		<div className={`min-h-dvh ${PANEL_BG}`}>
			<main className='mx-auto flex w-full max-w-[1600px] flex-col px-4 py-5 pb-8'>
				{/* Top Header — action row only (matches Profiles) */}
				<header className='mb-4 shrink-0'>
					<div className='flex flex-wrap items-center gap-2'>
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
										className={`cursor-pointer ${TOP_CHROME_BTN}`}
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
						<button
							type='button'
							onClick={() => void load()}
							className={TOP_CHROME_PRIMARY_BTN}
						>
							Refresh
						</button>
						<label className={`cursor-pointer gap-1.5 ${TOP_CHROME_BTN}`}>
							<input
								type='checkbox'
								checked={autoRefresh}
								onChange={(e) => setAutoRefresh(e.target.checked)}
							/>
							Auto 5s
						</label>
						<AppFontPicker />
					</div>
				</header>

				{/* Shared Ollama bar — outside dashboard font lock so it matches Profiles */}
				<div className='shrink-0'>
					<OllamaStatusBar />
				</div>

				<div className='dashboard-ui flex min-w-0 flex-col gap-3 text-[13px] [&_*:not(pre):not(code)]:text-[13px]'>
				{error ? (
					<div className='rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100'>
						{error}
					</div>
				) : null}
				{loading && !data ? (
					<p className='text-xs opacity-70'>Loading dashboard…</p>
				) : null}

				{data ? (
					<>
						{/* Live health */}
						<section className={`p-2.5 ${PANEL_OUTLINE}`}>
							<div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
								<h2 className='m-0 text-sm font-semibold'>Live health</h2>
								<span className='text-[10px] opacity-60'>
									checked {new Date(data.checkedAt).toLocaleTimeString()}
								</span>
							</div>
							<div className='grid gap-2 sm:grid-cols-2 xl:grid-cols-4'>
								<div className={`p-2.5 text-xs ${INNER_SURFACE}`}>
									<div className='mb-1 flex items-center gap-1.5 font-semibold'>
										<StatusDot ok={data.live.ollama.ok} />
										Ollama
									</div>
									<p className='m-0 opacity-75'>{data.live.ollama.baseUrl}</p>
									<p className='m-0 mt-1'>
										{data.live.ollama.modelCount} tags · default{' '}
										<code className='text-[10px]'>{data.models.defaultResearch}</code>
									</p>
									<p className='m-0 mt-1 opacity-70'>
										ctx {data.models.numCtx} · planner{' '}
										{data.models.plannerEnabled ? 'on' : 'off'} · heavy reason{' '}
										{data.models.heavyReasonEnabled ? 'on' : 'off'}
									</p>
								</div>
								<div className={`p-2.5 text-xs ${INNER_SURFACE}`}>
									<div className='mb-1 flex items-center gap-1.5 font-semibold'>
										<StatusDot
											ok={
												knowledge.restricted === true ? null : Boolean(knowledge.ok)
											}
										/>
										Knowledge
									</div>
									{knowledge.restricted ? (
										<p className='m-0 opacity-70'>Restricted on this host</p>
									) : (
										<>
											<p className='m-0'>
												{fmtNum(knowledge.projectCount)} projects ·{' '}
												{fmtNum(knowledge.documentCount)} docs ·{' '}
												{fmtNum(knowledge.chunkCount)} chunks
											</p>
											<p className='m-0 mt-1 opacity-70'>
												embed <code className='text-[10px]'>{String(knowledge.embedModel || '—')}</code>
												{knowledge.needsReindex ? ' · needs reindex' : ''}
											</p>
										</>
									)}
								</div>
								<div className={`p-2.5 text-xs ${INNER_SURFACE}`}>
									<div className='mb-1 flex items-center gap-1.5 font-semibold'>
										<StatusDot
											ok={
												profiles.restricted === true ? null : Boolean(profiles.ok)
											}
										/>
										Profiles
									</div>
									{profiles.restricted ? (
										<p className='m-0 opacity-70'>Restricted on this host</p>
									) : (
										<>
											<p className='m-0'>{fmtNum(profiles.totalProfiles)} profiles</p>
											<p className='m-0 mt-1 opacity-70'>
												{fmtNum(profiles.totalLinks)} links ·{' '}
												{fmtNum(profiles.totalTimelineEntries)} timeline ·{' '}
												{fmtNum(profiles.totalAlignments)} alignments
											</p>
										</>
									)}
								</div>
								<div className={`p-2.5 text-xs ${INNER_SURFACE}`}>
									<div className='mb-1 font-semibold'>Sidecars · PWA</div>
									<p className='m-0 flex items-center gap-1.5'>
										<StatusDot ok={data.live.sidecars.kiwix.ok} />
										Kiwix {data.live.sidecars.kiwix.ms}ms
									</p>
									<p className='m-0 mt-1 flex items-center gap-1.5'>
										<StatusDot ok={data.live.sidecars.searxng.ok} />
										SearXNG {data.live.sidecars.searxng.ms}ms
									</p>
									<p className='m-0 mt-1 opacity-70'>
										SW {data.pwa.swVersionHint} · data cache {data.pwa.dataApiCache}
									</p>
								</div>
							</div>
						</section>

						{/* Architecture (2/3) + Active work (1/3). Active work sticks while Architecture scrolls. */}
						<section className='grid items-start gap-3 lg:grid-cols-3'>
							<div className={`min-w-0 p-2.5 lg:col-span-2 ${PANEL_OUTLINE}`}>
								<h2 className='mb-2 mt-0 text-sm font-semibold'>Architecture</h2>
								<pre className='architecture-ascii m-0 max-w-full overflow-x-auto whitespace-pre rounded-md border border-app-border-strong bg-app-bg-deep p-2.5 font-mono text-[14px] leading-snug text-app-fg-soft'>
									{data.architectureAscii}
								</pre>
							</div>
							<div className={`min-w-0 p-2.5 lg:sticky lg:top-4 lg:self-start ${PANEL_OUTLINE}`}>
								<h2 className='mb-2 mt-0 text-sm font-semibold'>Active work (Ollama activity)</h2>
								{!data.live.activity.activeWork &&
								!(data.live.activity.inAppTasks?.length > 0) &&
								!(data.live.activity.workers?.some((w) => w.alive)) ? (
									<p className={`m-0 px-2.5 py-2 text-xs opacity-70 ${NOTICE_STRIP}`}>
										Idle — ask a question or run enrich to see step progress here.
									</p>
								) : (
									<div className='flex flex-col gap-3'>
										{(data.live.activity.inAppTasks || []).length > 0 ? (
											<div>
												<h3 className='mb-1 mt-0 text-[11px] font-semibold uppercase tracking-wide opacity-70'>
													In-app tasks
												</h3>
												<ul className='m-0 list-none space-y-1.5 p-0'>
													{(data.live.activity.inAppTasks || []).map((t) => (
														<li key={t.id} className={`px-2.5 py-2 text-xs ${INNER_SURFACE}`}>
															<div className='font-semibold'>{t.title}</div>
															<div className='mt-0.5 opacity-80'>
																{t.stepNumber != null && t.totalSteps != null
																	? `Step ${t.stepNumber}/${t.totalSteps}: `
																	: null}
																{t.step}
															</div>
															<div className='mt-0.5 text-[10px] opacity-60'>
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
												<h3 className='mb-1 mt-0 text-[11px] font-semibold uppercase tracking-wide opacity-70'>
													Background workers
												</h3>
												<ul className='m-0 list-none space-y-1.5 p-0'>
													{(data.live.activity.workers || [])
														.filter((w) => w.alive)
														.map((w) => (
															<li key={w.id} className={`px-2.5 py-2 text-xs ${INNER_SURFACE}`}>
																<div className='font-semibold'>{w.label}</div>
																<div className='mt-0.5 opacity-80'>
																	{w.step}
																	{w.currentItem ? ` — ${w.currentItem}` : ''}
																</div>
																<div className='mt-0.5 font-mono text-[10px] opacity-70'>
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
												<h3 className='mb-1 mt-0 text-[11px] font-semibold uppercase tracking-wide opacity-70'>
													Loaded models
												</h3>
												<ul className='m-0 list-none space-y-1 p-0'>
													{(data.live.activity.loadedModels || []).map((m) => (
														<li key={m.name} className={`px-2 py-1.5 text-[11px] ${INNER_SURFACE}`}>
															<code>{m.name}</code>
															{m.sizeVramGb != null ? ` · ${m.sizeVramGb.toFixed(1)} GB VRAM` : ''}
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
						<section className={`p-2.5 ${PANEL_OUTLINE}`}>
							<div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
								<h2 className='m-0 text-sm font-semibold'>Workflow steps</h2>
								<div className='flex flex-wrap gap-1'>
									{(['all', 'chat', 'profiles', 'data', 'infra'] as const).map((lane) => (
										<button
											key={lane}
											type='button'
											onClick={() => setLaneFilter(lane)}
											className={`cursor-pointer px-2 py-0.5 text-[10px] font-semibold uppercase ${
												laneFilter === lane ? PRIMARY_BTN : CONTROL_BTN
											}`}
										>
											{lane === 'all' ? 'All' : LANE_LABEL[lane]}
										</button>
									))}
								</div>
							</div>
							<ol className='m-0 grid list-none gap-2 p-0'>
								{steps.map((s, i) => (
									<li key={s.id} className={`w-full min-w-0 px-2.5 py-2 ${INNER_SURFACE}`}>
										<div className='flex flex-wrap items-center gap-2'>
											<span className='text-[10px] font-semibold opacity-50'>{i + 1}</span>
											<span
												className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${LANE_TONE[s.lane]}`}
											>
												{LANE_LABEL[s.lane]}
											</span>
											<span className='text-xs font-semibold'>{s.title}</span>
										</div>
										<p className='mb-0 mt-1 text-xs leading-snug opacity-85'>{s.detail}</p>
										<p className='mb-0 mt-1 font-mono text-[10px] opacity-55'>{s.codePath}</p>
										{s.perfNote ? (
											<p className='mb-0 mt-1 text-[11px] text-app-accent-warm'>{s.perfNote}</p>
										) : null}
									</li>
								))}
							</ol>
						</section>

						{/* Configuration knobs — full width */}
						<section className={`w-full min-w-0 p-2.5 ${PANEL_OUTLINE}`}>
							<h2 className='mb-1 mt-0 text-sm font-semibold'>Configuration knobs</h2>
							<p className='mb-2 mt-0 text-[11px] opacity-70'>
								Effective values from the running server process. Orange badge = changes Ollama
								load / VRAM behavior. Set in shell env before <code>next dev</code> / process
								manager — this page is read-only.
							</p>
							<div className='overflow-x-auto'>
								<table className='w-full border-collapse text-left text-xs'>
									<thead>
										<tr className={`border-b ${PANEL_DIVIDER}`}>
											<th className='py-1 pr-3 font-semibold'>Env</th>
											<th className='py-1 pr-3 font-semibold'>Effective</th>
											<th className='py-1 pr-3 font-semibold'>Default / notes</th>
											<th className='py-1 font-semibold'>Affects</th>
										</tr>
									</thead>
									<tbody>
										{data.knobs.map((k) => (
											<tr key={k.env} className={`border-b ${PANEL_DIVIDER} align-top`}>
												<td className='py-1.5 pr-3 whitespace-nowrap'>
													<code className='text-[10px]'>{k.env}</code>
													{k.ollamaSensitive ? (
														<span className='ml-1 rounded border border-app-accent-border bg-app-accent-soft px-1 text-[9px] font-semibold text-app-accent-chip-fg'>
															Ollama
														</span>
													) : null}
													{k.configured != null ? (
														<div className='mt-0.5 text-[10px] opacity-50'>set in env</div>
													) : (
														<div className='mt-0.5 text-[10px] opacity-40'>using default</div>
													)}
												</td>
												<td className='py-1.5 pr-3'>
													<code className='break-all text-[10px] text-[#93c5fd]'>{k.effective}</code>
												</td>
												<td className='py-1.5 pr-3 opacity-80'>
													<div>{k.summary}</div>
													<div className='mt-0.5 text-[10px] opacity-55'>default {k.defaultValue}</div>
												</td>
												<td className='py-1.5 opacity-75'>{k.affects}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>

						{/* Model prefs + tools */}
						<section className='grid gap-3 lg:grid-cols-2'>
							<div className={`min-w-0 p-2.5 ${PANEL_OUTLINE}`}>
								<h2 className='mb-2 mt-0 text-sm font-semibold'>Model preference lists</h2>
								{(
									[
										['Default', [data.models.defaultResearch]],
										['Chat', data.models.preferredChat],
										['Tools', data.models.preferredTools],
										['Reason', data.models.preferredReason],
										['Router', data.models.preferredRouter],
										['Fact-check', data.models.preferredFactcheck],
									] as const
								).map(([label, list]) => (
									<div key={label} className='mb-1.5'>
										<div className='text-[10px] font-semibold uppercase opacity-60'>{label}</div>
										<p className='m-0 break-all font-mono text-[10px] leading-snug opacity-85'>
											{list.join(' · ')}
										</p>
									</div>
								))}
								<div className={`mt-2 border-t pt-2 ${PANEL_DIVIDER}`}>
									<div className='text-[10px] font-semibold uppercase opacity-60'>
										Installed ({data.models.installed.length})
									</div>
									<p className='m-0 mt-1 max-h-24 overflow-y-auto break-all font-mono text-[10px] opacity-70'>
										{data.models.installed.length ? data.models.installed.join(' · ') : '—'}
									</p>
								</div>
							</div>
							<div className={`min-w-0 p-2.5 ${PANEL_OUTLINE}`}>
								<div className='mb-2 flex items-center justify-between gap-2'>
									<h2 className='m-0 text-sm font-semibold'>
										Agent tools ({data.tools.count})
									</h2>
									<button
										type='button'
										className={`cursor-pointer px-2 py-0.5 text-[10px] ${CONTROL_BTN}`}
										onClick={() => setShowTools((v) => !v)}
									>
										{showTools ? 'Hide' : 'Show'} names
									</button>
								</div>
								<p className='m-0 text-xs opacity-75'>
									Tool set is selected per question (local corpora vs FINRA vs web). Chat and
									enrich stay network-only in the service worker.
								</p>
								{showTools ? (
									<p className='m-0 mt-2 max-h-48 overflow-y-auto break-all font-mono text-[10px] leading-relaxed opacity-80'>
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
