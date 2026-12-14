'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import WikipediaFirstRunBanner from '@/components/WikipediaFirstRunBanner';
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
	control?: 'toggle' | 'number' | 'text';
	configured: string | null;
	effective: string;
	editable?: boolean;
	override?: string | null;
};

type PipelineStep = {
	id: string;
	lane: 'chat' | 'profiles' | 'data' | 'infra';
	title: string;
	detail: string;
	codePath: string;
	perfNote?: string;
};

type FlowIdSubject = 'firm' | 'person' | 'location' | 'instrument';

type FlowIdRow = {
	id: string;
	fullName: string;
	issuer: string;
	scope: string;
	subjects?: FlowIdSubject[];
	profileScheme?: string;
};

const SUBJECT_LABEL: Record<FlowIdSubject, string> = {
	firm: 'firm',
	person: 'person',
	location: 'location',
	instrument: 'instrument',
};

type FlowNode = {
	id: string;
	lane: 'chat' | 'profiles' | 'data' | 'infra';
	title: string;
	detail: string;
	codePath?: string;
	perfNote?: string;
	tools?: string[];
	knobs?: string[];
	liveKey?: string;
	idRows?: FlowIdRow[];
	children?: FlowNode[];
};

type DashboardPayload = {
	ok: boolean;
	checkedAt: string;
	flowNodes: FlowNode[];
	pipelineSteps: PipelineStep[];
	surfaces: Array<{ href: string; label: string; note: string }>;
	knobs: Knob[];
	knobOverrides?: { updatedAt: string; overrides: Record<string, string> };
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
				gpuPercent?: number | null;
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

function liveStatusFor(
	data: DashboardPayload,
	liveKey?: string,
): boolean | null {
	if (!liveKey) return null;
	if (liveKey === 'ollama') return data.live.ollama.ok;
	if (liveKey === 'sidecars.kiwix') return data.live.sidecars.kiwix.ok;
	if (liveKey === 'sidecars.searxng') return data.live.sidecars.searxng.ok;
	if (liveKey === 'sidecars.comfyui') return data.live.sidecars.comfyui?.ok ?? false;
	if (liveKey === 'sidecars.redis') {
		if (data.live.sidecars.redis?.enabled === false) return null;
		return data.live.sidecars.redis?.ok ?? false;
	}
	if (liveKey === 'sidecars.nbi') return data.live.sidecars.nbi?.ok ?? false;
	return null;
}

function FlowNodeCard({
	node,
	depth,
	data,
	expanded,
	onToggle,
	drafts,
	setDraft,
	savingEnv,
	onSaveKnob,
	onClearKnob,
}: {
	node: FlowNode;
	depth: number;
	data: DashboardPayload;
	expanded: Set<string>;
	onToggle: (id: string) => void;
	drafts: Record<string, string>;
	setDraft: (env: string, value: string) => void;
	savingEnv: string | null;
	onSaveKnob: (env: string, explicit?: string) => void;
	onClearKnob: (env: string) => void;
}) {
	const open = expanded.has(node.id);
	const status = liveStatusFor(data, node.liveKey);
	const nodeKnobs = (node.knobs || [])
		.map((env) => data.knobs.find((k) => k.env === env))
		.filter(Boolean) as Knob[];
	const editableKnobs = nodeKnobs.filter((k) => k.editable);
	const idCount = node.idRows?.length ?? 0;

	return (
		<li className={`dashboard-flow-node depth-${Math.min(depth, 4)} ${INNER_SURFACE}`}>
			<button
				type='button'
				className='dashboard-flow-node__toggle'
				aria-expanded={open}
				onClick={() => onToggle(node.id)}
			>
				<span className='dashboard-flow-node__chevron' aria-hidden>
					{open ? '▾' : '▸'}
				</span>
				{node.liveKey ? <StatusDot ok={status} /> : null}
				<span className={`dashboard-lane-badge ${LANE_TONE[node.lane]}`}>{LANE_LABEL[node.lane]}</span>
				<span className='dashboard-flow-node__title'>{node.title}</span>
				{idCount || editableKnobs.length ? (
					<span className='dashboard-flow-node__badges'>
						{idCount ? <span className='dashboard-flow-node__knob-count'>{idCount} IDs</span> : null}
						{editableKnobs.length ? (
							<span className='dashboard-flow-node__knob-count'>{editableKnobs.length} knobs</span>
						) : null}
					</span>
				) : null}
			</button>
			{open ? (
				<div className='dashboard-flow-node__body'>
					<p className='dashboard-flow-node__detail'>{node.detail}</p>
					{node.codePath ? <p className='dashboard-flow-node__path'>{node.codePath}</p> : null}
					{node.perfNote ? <p className='dashboard-flow-node__perf'>{node.perfNote}</p> : null}
					{node.idRows?.length ? (
						<div className='dashboard-flow-idtable-wrap'>
							<table className='dashboard-flow-idtable'>
								<thead>
									<tr>
										<th scope='col'>ID</th>
										<th scope='col'>Applies to</th>
										<th scope='col'>Full name</th>
										<th scope='col'>Issuer</th>
										<th scope='col'>Scope & use</th>
										<th scope='col'>Profile scheme</th>
									</tr>
								</thead>
								<tbody>
									{node.idRows.map((row) => (
										<tr key={`${node.id}:${row.id}`}>
											<td>
												<code className='dashboard-code-sm'>{row.id}</code>
											</td>
											<td>
												{(row.subjects?.length
													? row.subjects
													: (['firm'] as FlowIdSubject[])
												).map((s) => (
													<span key={s} className={`dashboard-flow-subject dashboard-flow-subject--${s}`}>
														{SUBJECT_LABEL[s]}
													</span>
												))}
											</td>
											<td>{row.fullName}</td>
											<td>{row.issuer}</td>
											<td>{row.scope}</td>
											<td>
												{row.profileScheme ? (
													<code className='dashboard-code-sm'>{row.profileScheme}</code>
												) : (
													<span className='dashboard-card__line--muted'>—</span>
												)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : null}
					{node.tools?.length ? (
						<p className='dashboard-flow-node__tools'>
							<span className='dashboard-model-label'>Tools</span>
							{node.tools.join(' · ')}
						</p>
					) : null}
					{editableKnobs.length ? (
						<div className='dashboard-flow-knobs'>
							<div className='dashboard-model-label'>Adjust</div>
							{editableKnobs.map((k) => {
								const isToggle = k.control === 'toggle';
								const isNumber = k.control === 'number';
								const base =
									drafts[k.env] ??
									k.override ??
									(isToggle
										? k.effective === '1' || k.effective === 'true' || k.effective === 'on'
											? '1'
											: '0'
										: k.effective);
								const draft = isNumber
									? String(base).replace(/[^\d.-]/g, '') || String(k.defaultValue).replace(/[^\d.-]/g, '')
									: base;
								const on = draft === '1' || draft === 'true' || draft === 'on' || draft === 'yes';
								return (
									<div key={k.env} className='dashboard-flow-knob'>
										<div className='dashboard-flow-knob__meta'>
											<code className='dashboard-code-sm'>{k.env}</code>
											{k.ollamaSensitive ? (
												<span className='dashboard-table__ollama-tag'>Ollama</span>
											) : null}
											{k.override != null ? (
												<span className='dashboard-flow-knob__override'>override</span>
											) : null}
											<div className='dashboard-flow-knob__summary'>{k.summary}</div>
										</div>
										<div className='dashboard-flow-knob__controls'>
											{isToggle ? (
												<button
													type='button'
													className={`dashboard-flow-knob__toggle ${on ? PRIMARY_BTN : CONTROL_BTN}`}
													disabled={savingEnv === k.env}
													onClick={() => {
														const next = on ? '0' : '1';
														setDraft(k.env, next);
														void onSaveKnob(k.env, next);
													}}
												>
													{on ? 'On' : 'Off'}
												</button>
											) : (
												<>
													<input
														className='dashboard-flow-knob__input'
														type={isNumber ? 'number' : 'text'}
														value={draft}
														disabled={savingEnv === k.env}
														onChange={(e) => setDraft(k.env, e.target.value)}
														onKeyDown={(e) => {
															if (e.key === 'Enter') {
																e.preventDefault();
																void onSaveKnob(k.env);
															}
														}}
													/>
													<button
														type='button'
														className={CONTROL_BTN}
														disabled={savingEnv === k.env}
														onClick={() => void onSaveKnob(k.env)}
													>
														{savingEnv === k.env ? '…' : 'Save'}
													</button>
												</>
											)}
											{k.override != null ? (
												<button
													type='button'
													className={CONTROL_BTN}
													disabled={savingEnv === k.env}
													onClick={() => void onClearKnob(k.env)}
													title='Clear runtime override (falls back to process env / default)'
												>
													Reset
												</button>
											) : null}
										</div>
									</div>
								);
							})}
						</div>
					) : nodeKnobs.length ? (
						<p className='dashboard-flow-node__tools dashboard-card__line--muted'>
							Related knobs are read-only here ({nodeKnobs.map((k) => k.env).join(', ')}).
						</p>
					) : null}
					{node.children?.length ? (
						<ul className='dashboard-flow-children'>
							{node.children.map((child) => (
								<FlowNodeCard
									key={child.id}
									node={child}
									depth={depth + 1}
									data={data}
									expanded={expanded}
									onToggle={onToggle}
									drafts={drafts}
									setDraft={setDraft}
									savingEnv={savingEnv}
									onSaveKnob={onSaveKnob}
									onClearKnob={onClearKnob}
								/>
							))}
						</ul>
					) : null}
				</div>
			) : null}
		</li>
	);
}

export default function ArchitectureDashboard() {
	const [data, setData] = useState<DashboardPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [laneFilter, setLaneFilter] = useState<'all' | PipelineStep['lane']>('all');
	const [showTools, setShowTools] = useState(false);
	const [expanded, setExpanded] = useState<Set<string>>(
		() =>
			new Set([
				'gate',
				'surface-chat',
				'entity-ids',
				'ids-person',
				'ids-securities',
				'surface-profiles',
				'sidecars',
			]),
	);
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [savingEnv, setSavingEnv] = useState<string | null>(null);
	const [knobMsg, setKnobMsg] = useState<string | null>(null);
	const [hydrateBusy, setHydrateBusy] = useState<'warm' | 'flush' | 'unload' | 'stop' | 'start' | null>(null);
	const [modelBusy, setModelBusy] = useState<string | null>(null);
	const [hydrateMsg, setHydrateMsg] = useState<string | null>(null);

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

	const setDraft = useCallback((env: string, value: string) => {
		setDrafts((prev) => ({ ...prev, [env]: value }));
	}, []);

	const patchKnob = useCallback(
		async (env: string, value: string | null) => {
			setSavingEnv(env);
			setKnobMsg(null);
			try {
				const res = await fetch('/api/dashboard/knobs', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ overrides: { [env]: value } }),
				});
				const json = (await res.json()) as { ok?: boolean; error?: string };
				if (!res.ok || !json.ok) {
					setKnobMsg(json.error || `HTTP ${res.status}`);
					return;
				}
				if (value == null) {
					setDrafts((prev) => {
						const next = { ...prev };
						delete next[env];
						return next;
					});
				} else {
					setDraft(env, value);
				}
				await load();
				setKnobMsg(value == null ? `Cleared ${env}` : `Saved ${env}`);
			} catch (err: unknown) {
				setKnobMsg(err instanceof Error ? err.message : String(err));
			} finally {
				setSavingEnv(null);
			}
		},
		[load, setDraft],
	);

	const runOllamaControl = useCallback(
		async (
			action: 'warm_core' | 'flush' | 'unload_model' | 'stop_server' | 'start_server',
			opts?: { model?: string },
		) => {
			const model = String(opts?.model || '').trim();
			if (action === 'unload_model') {
				if (!model) {
					setHydrateMsg('Model name required to unload');
					return;
				}
				setModelBusy(model);
				setHydrateBusy('unload');
			} else if (action === 'stop_server') {
				setHydrateBusy('stop');
			} else if (action === 'start_server') {
				setHydrateBusy('start');
			} else {
				setHydrateBusy(action === 'warm_core' ? 'warm' : 'flush');
			}
			setHydrateMsg(null);
			try {
				const res = await fetch('/api/ollama/control', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(action === 'unload_model' ? { action, model } : { action }),
				});
				const json = (await res.json()) as {
					ok?: boolean;
					error?: string;
					stderr?: string;
					results?: Array<{ model: string; ok: boolean; error?: string; loadDurationMs?: number }>;
					flushed?: string[];
					errors?: string[];
					model?: string;
				};
				if (!res.ok || !json.ok) {
					setHydrateMsg(json.error || json.stderr || `HTTP ${res.status}`);
				} else if (action === 'warm_core') {
					const bits = (json.results || []).map(
						(r) =>
							`${r.model}${r.ok ? (r.loadDurationMs != null ? ` ${r.loadDurationMs}ms` : ' ok') : ` fail:${r.error || '?'}`}`,
					);
					setHydrateMsg(`Warm Core: ${bits.join(' · ') || 'done'}`);
				} else if (action === 'flush') {
					setHydrateMsg(
						`Flush VRAM: ${(json.flushed || []).join(', ') || 'none'}${
							json.errors?.length ? ` · errors: ${json.errors.join('; ')}` : ''
						}`,
					);
				} else if (action === 'unload_model') {
					setHydrateMsg(`Unloaded ${json.model || model}`);
				} else if (action === 'stop_server') {
					setHydrateMsg('Ollama stopped (ollama-user.service)');
				} else if (action === 'start_server') {
					setHydrateMsg('Ollama started (ollama-user.service)');
				}
				await load();
			} catch (err: unknown) {
				setHydrateMsg(err instanceof Error ? err.message : String(err));
			} finally {
				setHydrateBusy(null);
				setModelBusy(null);
			}
		},
		[load],
	);
	const onSaveKnob = useCallback(
		async (env: string, explicit?: string) => {
			const value = explicit ?? drafts[env];
			if (value == null) return;
			await patchKnob(env, value);
		},
		[drafts, patchKnob],
	);

	const onClearKnob = useCallback(
		async (env: string) => {
			await patchKnob(env, null);
		},
		[patchKnob],
	);

	const onToggleNode = useCallback((id: string) => {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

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
						<Link
							href='/notifications'
							className={TOP_CHROME_BTN}
							title='Watch stacks and crossing alerts'
						>
							Notifications
						</Link>
						{/* /data also comes from SURFACE_LINKS; keep Notifications explicit */}
					</div>
				</header>

				{/* Shared Ollama bar — outside dashboard font lock so it matches Profiles */}
				<div className='dashboard-status-wrap'>
					<OllamaStatusBar />
				</div>

				<WikipediaFirstRunBanner />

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

						{/* Flow hierarchy (2/3) + Active work (1/3). */}
						<section className='dashboard-arch-grid'>
							<div className={`dashboard-section dashboard-arch-main ${PANEL_OUTLINE}`}>
								<div className='dashboard-section__header'>
									<h2 className='dashboard-section__title'>Architecture flow</h2>
									<button
										type='button'
										className={`dashboard-tools-btn ${CONTROL_BTN}`}
										onClick={() => {
											if (!data.flowNodes?.length) return;
											const all = new Set<string>();
											const walk = (nodes: FlowNode[]) => {
												for (const n of nodes) {
													all.add(n.id);
													if (n.children) walk(n.children);
												}
											};
											walk(data.flowNodes);
											setExpanded((prev) => (prev.size >= all.size ? new Set(['gate']) : all));
										}}
									>
										{expanded.size > 4 ? 'Collapse' : 'Expand all'}
									</button>
								</div>
								<p className='dashboard-section__desc'>
									Global entity reach: registry IDs are the strongest indicators (firm, person, location,
									instrument)—not firms only, and not one universal registry. Layers: securities,
									corporate, tax, banking, procurement. Securities enrich keys on <strong>CRD#</strong>{' '}
									via Redis; live BrokerCheck + AdviserInfo validate that CRD# only. Expand a node for ID
									tables, tools, and runtime knobs (saved under{' '}
									<code>.data/dashboard-knob-overrides.json</code>).
								</p>
								{knobMsg ? <p className={`dashboard-idle-notice ${NOTICE_STRIP}`}>{knobMsg}</p> : null}
								<ul className='dashboard-flow-list'>
									{(data.flowNodes || []).map((node) => (
										<FlowNodeCard
											key={node.id}
											node={node}
											depth={0}
											data={data}
											expanded={expanded}
											onToggle={onToggleNode}
											drafts={drafts}
											setDraft={setDraft}
											savingEnv={savingEnv}
											onSaveKnob={onSaveKnob}
											onClearKnob={onClearKnob}
										/>
									))}
								</ul>
							</div>
							<div className={`dashboard-section dashboard-arch-side ${PANEL_OUTLINE}`}>
								<div className='dashboard-section__header dashboard-section__header--row'>
									<h2 className='dashboard-section__title--mb'>Active work (Ollama activity)</h2>
									<div className='dashboard-lane-filters'>
										<button
											type='button'
											className={PRIMARY_BTN}
											disabled={hydrateBusy != null}
											onClick={() => void runOllamaControl('warm_core')}
											title='Pin ornith:latest + nomic-embed-text with keep_alive -1'
										>
											{hydrateBusy === 'warm' ? 'Warming…' : 'Warm Core'}
										</button>
										<button
											type='button'
											className={CONTROL_BTN}
											disabled={hydrateBusy != null || !data.live.activity.reachable}
											onClick={() => void runOllamaControl('flush')}
											title='Unload all resident models (keep_alive 0)'
										>
											{hydrateBusy === 'flush' ? 'Flushing…' : 'Flush VRAM'}
										</button>
										{data.live.activity.reachable ? (
											<button
												type='button'
												className={CONTROL_BTN}
												disabled={hydrateBusy != null}
												onClick={() => {
													if (
														typeof window !== 'undefined' &&
														!window.confirm('Stop Ollama daemon (ollama-user.service)? Loaded models will drop.')
													) {
														return;
													}
													void runOllamaControl('stop_server');
												}}
												title='systemctl --user stop ollama-user.service'
											>
												{hydrateBusy === 'stop' ? 'Stopping…' : 'Stop Ollama'}
											</button>
										) : (
											<button
												type='button'
												className={PRIMARY_BTN}
												disabled={hydrateBusy != null}
												onClick={() => void runOllamaControl('start_server')}
												title='systemctl --user start ollama-user.service'
											>
												{hydrateBusy === 'start' ? 'Starting…' : 'Start Ollama'}
											</button>
										)}
									</div>
								</div>
								{hydrateMsg ? <p className={`dashboard-idle-notice ${NOTICE_STRIP}`}>{hydrateMsg}</p> : null}
								{!data.live.activity.activeWork &&
								!(data.live.activity.inAppTasks?.length > 0) &&
								!(data.live.activity.workers?.some((w) => w.alive)) &&
								!(data.live.activity.loadedModels?.length > 0) ? (
									<p className={`dashboard-idle-notice ${NOTICE_STRIP}`}>
										Idle — Warm Core pins ornith + nomic-embed-text, or ask a question / run enrich.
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
													{(data.live.activity.loadedModels || []).map((m) => {
														let expLabel: string | null = null;
														if (m.expiresAt && !Number.isNaN(Date.parse(m.expiresAt))) {
															const expDate = new Date(m.expiresAt);
															expLabel =
																expDate.getFullYear() >= 2100
																	? 'pinned'
																	: `expires ${expDate.toLocaleTimeString()}`;
														}
														return (
															<li key={m.name} className={`dashboard-activity-item--compact dashboard-activity-item--model ${INNER_SURFACE}`}>
																<div className='dashboard-activity-item__model-main'>
																	<code>{m.name}</code>
																	<span className='dashboard-activity-item__model-meta'>
																		{m.sizeVramGb != null ? ` · ${m.sizeVramGb.toFixed(1)} GB VRAM` : ''}
																		{m.sizeSystemGb != null ? ` · ${m.sizeSystemGb.toFixed(1)} GB RAM` : ''}
																		{m.gpuPercent != null ? ` · GPU ${m.gpuPercent}%` : ''}
																		{m.parameterSize ? ` · ${m.parameterSize}` : ''}
																		{expLabel ? ` · ${expLabel}` : ''}
																	</span>
																</div>
																<button
																	type='button'
																	className={`dashboard-model-unload ${CONTROL_BTN}`}
																	disabled={hydrateBusy != null}
																	onClick={() => void runOllamaControl('unload_model', { model: m.name })}
																	title={`Unload ${m.name} from VRAM (keep_alive 0)`}
																>
																	{modelBusy === m.name ? 'Unloading…' : 'Unload'}
																</button>
															</li>
														);
													})}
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
								Effective values from the running process (shell env + Architecture overrides).
								Orange badge = Ollama / VRAM sensitive. Prefer tweaking from flow nodes above;
								overrides persist in <code>.data/dashboard-knob-overrides.json</code>.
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
