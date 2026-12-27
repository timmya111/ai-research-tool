'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import {
	CONTROL_INPUT,
	PANEL_BG,
	PRIMARY_BTN,
	TOP_CHROME_BTN,
	TOP_CHROME_ICON_BTN,
} from '@/lib/research/uiTheme';
import { AI_CHAT_POPUP_WIDTH, openAppPopup } from '@/lib/research/openAppPopup';

type ChecklistItem = {
	id: string;
	label: string;
	ok: boolean;
	detail?: string;
	actionHref?: string;
};

type WikiVariantRow = {
	id: 'mini' | 'nopic' | 'maxi';
	label: string;
	recommended?: boolean;
	approxGiB: number;
	present: boolean;
	bytes: number;
	symlinkPresent: boolean;
	datedFile: string;
	url: string;
};

type PlumbingPayload = {
	ok: boolean;
	error?: string;
	config?: {
		wikipediaPreferredVariant: 'mini' | 'nopic' | 'maxi';
		wikipediaPromptDismissed: boolean;
	};
	checklist?: ChecklistItem[];
	wikipedia?: {
		anyZimPresent: boolean;
		variants: WikiVariantRow[];
		download: {
			running: boolean;
			pid: number | null;
			bytesOnDisk: number;
			state: {
				status?: string;
				variant?: string;
				bytesDownloaded?: number;
				bytesTotalHint?: number;
				updatedAt?: string;
			} | null;
		};
		kiwix: { origin: string; ok: boolean; error?: string };
		dockerAvailable: boolean;
		preferredVariant: 'mini' | 'nopic' | 'maxi';
		promptDismissed: boolean;
	};
	apiRoutes?: Array<{
		method: string;
		path: string;
		purpose: string;
		localOnly: boolean;
		env?: string[];
		safeGet?: boolean;
	}>;
	searchIndexing?: Array<{
		id: string;
		title: string;
		approach: string;
		config: string[];
		codePath: string;
	}>;
	newsFeeds?: Array<{
		id: string;
		title: string;
		file: string;
		feedCount: number;
		enabledCount: number;
		feeds: Array<{
			id: string;
			name: string;
			rss?: string;
			effectiveEnabled: boolean;
			bucket?: string;
			note?: string;
		}>;
		state?: { updatedAt?: string; seenCount?: number } | null;
	}>;
	origins?: Record<string, { env: string; effective: string; override: string | null }>;
	editableOriginEnvs?: string[];
};

function formatBytes(n: number): string {
	if (!n || n < 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i += 1;
	}
	return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function DataPlumbingClient() {
	const [data, setData] = useState<PlumbingPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [msg, setMsg] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [variant, setVariant] = useState<'mini' | 'nopic' | 'maxi'>('mini');
	const [originDrafts, setOriginDrafts] = useState<Record<string, string>>({});

	const load = useCallback(async (opts?: { showSpinner?: boolean }) => {
		if (opts?.showSpinner) setLoading(true);
		try {
			const res = await fetch('/api/data/plumbing', { cache: 'no-store' });
			const json = (await res.json()) as PlumbingPayload;
			if (!res.ok || !json.ok) {
				setError(json.error || `HTTP ${res.status}`);
				return;
			}
			setData(json);
			setError(null);
			if (json.wikipedia?.preferredVariant) {
				setVariant(json.wikipedia.preferredVariant);
			} else if (json.config?.wikipediaPreferredVariant) {
				setVariant(json.config.wikipediaPreferredVariant);
			}
			const drafts: Record<string, string> = {};
			for (const [env, row] of Object.entries(json.origins || {})) {
				drafts[env] = row.override ?? row.effective ?? '';
			}
			setOriginDrafts(drafts);
		} catch (err: unknown) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load({ showSpinner: true });
	}, [load]);

	useEffect(() => {
		if (!data?.wikipedia?.download.running) return;
		const id = window.setInterval(() => {
			void load();
		}, 4000);
		return () => window.clearInterval(id);
	}, [data?.wikipedia?.download.running, load]);

	const showWikiPrompt = useMemo(() => {
		if (!data?.wikipedia) return false;
		return !data.wikipedia.anyZimPresent && !data.wikipedia.promptDismissed;
	}, [data]);

	const progressPct = useMemo(() => {
		const st = data?.wikipedia?.download.state;
		const onDisk = data?.wikipedia?.download.bytesOnDisk || st?.bytesDownloaded || 0;
		const hint = st?.bytesTotalHint || 0;
		if (!hint) return 0;
		return Math.min(99, Math.round((onDisk / hint) * 100));
	}, [data]);

	const onWikiAction = useCallback(
		async (action: 'start' | 'resume' | 'stop' | 'ensure-serve') => {
			setBusy(action);
			setMsg(null);
			try {
				const res = await fetch('/api/data/wikipedia', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ action, variant }),
				});
				const json = (await res.json()) as { ok?: boolean; error?: string };
				if (!res.ok || !json.ok) {
					setMsg(json.error || `HTTP ${res.status}`);
					return;
				}
				setMsg(
					action === 'stop'
						? 'Download stop signal sent'
						: action === 'ensure-serve'
							? 'kiwix-serve ensure started'
							: `Download ${action}ed (${variant})`,
				);
				await load();
			} catch (err: unknown) {
				setMsg(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(null);
			}
		},
		[load, variant],
	);

	const dismissPrompt = useCallback(async () => {
		setBusy('dismiss');
		try {
			await fetch('/api/data/plumbing', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ wikipediaPromptDismissed: true }),
			});
			await load();
		} finally {
			setBusy(null);
		}
	}, [load]);

	const toggleFeed = useCallback(
		async (catalogId: string, feedId: string, enabled: boolean) => {
			setBusy(`feed:${catalogId}:${feedId}`);
			setMsg(null);
			try {
				const res = await fetch('/api/data/plumbing', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ rssFeed: { catalogId, feedId, enabled } }),
				});
				const json = (await res.json()) as PlumbingPayload;
				if (!res.ok || !json.ok) {
					setMsg(json.error || `HTTP ${res.status}`);
					return;
				}
				setData(json);
			} catch (err: unknown) {
				setMsg(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(null);
			}
		},
		[],
	);

	const saveOrigin = useCallback(
		async (env: string) => {
			setBusy(`origin:${env}`);
			setMsg(null);
			try {
				const value = originDrafts[env] ?? '';
				const res = await fetch('/api/data/plumbing', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ origins: { [env]: value || null } }),
				});
				const json = (await res.json()) as PlumbingPayload;
				if (!res.ok || !json.ok) {
					setMsg(json.error || `HTTP ${res.status}`);
					return;
				}
				setData(json);
				setMsg(`Saved ${env}`);
			} catch (err: unknown) {
				setMsg(err instanceof Error ? err.message : String(err));
			} finally {
				setBusy(null);
			}
		},
		[originDrafts],
	);

	return (
		<div className={`data-page ${PANEL_BG}`}>
			<main className='data-main'>
				<header className='data-header'>
					<div className='data-header__row'>
						<button
							type='button'
							title='Refresh'
							aria-label='Refresh'
							aria-busy={loading}
							className={TOP_CHROME_ICON_BTN}
							onClick={() => void load({ showSpinner: true })}
						>
							<svg
								className={loading ? 'icon-sm icon-spin' : 'icon-sm'}
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden
							>
								<path d='M21 12a9 9 0 1 1-2.1-5.7' />
								<path d='M21 3v6h-6' />
							</svg>
						</button>
						<button
							type='button'
							className={TOP_CHROME_BTN}
							onClick={() =>
								openAppPopup('/chat?popup=1', 'ai-research-chat', {
									width: AI_CHAT_POPUP_WIDTH,
									scrollbars: false,
								})
							}
						>
							AI Chat
						</button>
						<button
							type='button'
							title='Open Process Terminal — live feed of current research / fill work'
							aria-label='Process Terminal'
							onClick={() => {
								openAppPopup('/process-terminal?popup=1', 'ai-research-process-terminal', {
									width: AI_CHAT_POPUP_WIDTH,
									scrollbars: false,
								});
							}}
							className={TOP_CHROME_ICON_BTN}>
							<svg
								className='icon-sm'
								viewBox='0 0 24 24'
								fill='none'
								stroke='currentColor'
								strokeWidth='2'
								strokeLinecap='round'
								strokeLinejoin='round'
								aria-hidden='true'>
								<rect x='3' y='4' width='18' height='16' rx='2' />
								<path d='M7 9l3 3-3 3' />
								<path d='M12 15h5' />
							</svg>
						</button>
						<Link href='/profiles' className={TOP_CHROME_BTN}>
							Profiles
						</Link>
						<Link href='/dashboard' className={TOP_CHROME_BTN}>
							Dashboard
						</Link>
						<Link href='/notifications' className={TOP_CHROME_BTN}>
							Notifications
						</Link>
						<span className='data-header__title'>Data</span>
					</div>
				</header>

				<div className='data-status-wrap'>
					<OllamaStatusBar />
				</div>

				{showWikiPrompt ? (
					<div className='data-banner' role='status'>
						<span>
							No offline Wikipedia ZIM yet. Pick a size in the Wikipedia section (mini
							~13&nbsp;GB recommended) and click Start — nothing downloads until you do.
						</span>
						<span className='data-actions'>
							<a href='#wikipedia'>Configure</a>
							<button
								type='button'
								className={TOP_CHROME_BTN}
								disabled={busy === 'dismiss'}
								onClick={() => void dismissPrompt()}
							>
								Dismiss
							</button>
						</span>
					</div>
				) : null}

				{error ? <p className='data-msg data-msg--error'>{error}</p> : null}
				{msg ? <p className='data-msg'>{msg}</p> : null}
				{loading && !data ? <p className='data-empty'>Loading data plumbing…</p> : null}

				{data ? (
					<>
						<section className='data-section' aria-labelledby='checklist-title'>
							<div className='data-section__header'>
								<h2 id='checklist-title' className='data-section__title'>
									First-run checklist
								</h2>
								<p className='data-section__hint'>
									Fresh clones work with an empty <code>.data/</code> — optional corpora
									stay gitignored.
								</p>
							</div>
							<ul className='data-checklist'>
								{(data.checklist || []).map((item) => (
									<li key={item.id} className='data-checklist__item'>
										<span
											className={`data-checklist__mark ${item.ok ? 'data-checklist__mark--ok' : 'data-checklist__mark--bad'}`}
											aria-label={item.ok ? 'ok' : 'missing'}
										>
											{item.ok ? '✓' : '·'}
										</span>
										<div>
											<div className='data-checklist__label'>{item.label}</div>
											{item.detail ? (
												<p className='data-checklist__detail'>{item.detail}</p>
											) : null}
										</div>
									</li>
								))}
							</ul>
						</section>

						<section
							id='wikipedia'
							className='data-section'
							aria-labelledby='wiki-title'
						>
							<div className='data-section__header'>
								<h2 id='wiki-title' className='data-section__title'>
									Wikipedia (offline ZIM)
								</h2>
								<p className='data-section__hint'>
									Download is resumable · kiwix-serve needs Docker after the file lands
								</p>
							</div>
							<div className='data-wiki-options' role='radiogroup' aria-label='ZIM size'>
								{(data.wikipedia?.variants || []).map((v) => (
									<label
										key={v.id}
										className={`data-wiki-option ${variant === v.id ? 'data-wiki-option--selected' : ''}`}
									>
										<input
											type='radio'
											name='wiki-variant'
											value={v.id}
											checked={variant === v.id}
											onChange={() => setVariant(v.id)}
										/>
										<span>
											<strong>{v.label}</strong>
											{v.recommended ? (
												<span className='data-wiki-badge'> Recommended</span>
											) : null}
											<div className='data-wiki-option__meta'>
												<span>~{v.approxGiB} GB</span>
												<span>{v.datedFile}</span>
												{v.present || v.symlinkPresent ? (
													<span className='data-wiki-badge'>
														on disk {formatBytes(v.bytes)}
													</span>
												) : (
													<span>not downloaded</span>
												)}
											</div>
										</span>
									</label>
								))}
							</div>
							<div className='data-actions'>
								<button
									type='button'
									className={PRIMARY_BTN}
									disabled={!!busy || data.wikipedia?.download.running}
									onClick={() => void onWikiAction('start')}
								>
									{data.wikipedia?.download.running ? 'Downloading…' : 'Start download'}
								</button>
								<button
									type='button'
									className={TOP_CHROME_BTN}
									disabled={!!busy || !data.wikipedia?.download.running}
									onClick={() => void onWikiAction('stop')}
								>
									Stop
								</button>
								<button
									type='button'
									className={TOP_CHROME_BTN}
									disabled={!!busy || data.wikipedia?.download.running}
									onClick={() => void onWikiAction('resume')}
								>
									Resume
								</button>
								<button
									type='button'
									className={TOP_CHROME_BTN}
									disabled={!!busy || !data.wikipedia?.anyZimPresent}
									onClick={() => void onWikiAction('ensure-serve')}
								>
									Ensure kiwix-serve
								</button>
							</div>
							<div className='data-progress'>
								<div>
									kiwix:{' '}
									{data.wikipedia?.kiwix.ok ? (
										<strong>up</strong>
									) : (
										<span>down</span>
									)}{' '}
									· <code>{data.wikipedia?.kiwix.origin}</code>
									{data.wikipedia?.dockerAvailable ? '' : ' · Docker not detected'}
								</div>
								{data.wikipedia?.download.running ||
								data.wikipedia?.download.state?.status === 'downloading' ||
								data.wikipedia?.download.state?.status === 'failed' ||
								data.wikipedia?.download.state?.status === 'complete' ? (
									<>
										<div>
											Status: {data.wikipedia.download.state?.status || '—'}
											{data.wikipedia.download.pid
												? ` · pid ${data.wikipedia.download.pid}`
												: ''}
											{' · '}
											{formatBytes(
												data.wikipedia.download.bytesOnDisk ||
													data.wikipedia.download.state?.bytesDownloaded ||
													0,
											)}
											{data.wikipedia.download.state?.bytesTotalHint
												? ` / ~${formatBytes(data.wikipedia.download.state.bytesTotalHint)}`
												: ''}
										</div>
										<div className='data-progress__bar' aria-hidden>
											<div
												className='data-progress__fill'
												style={{ width: `${progressPct}%` }}
											/>
										</div>
									</>
								) : (
									<p className='data-empty' style={{ margin: '0.35rem 0 0' }}>
										No active download. CLI: <code>pnpm wikipedia:download</code> (mini
										default).
									</p>
								)}
							</div>
						</section>

						<section className='data-section' aria-labelledby='api-title'>
							<div className='data-section__header'>
								<h2 id='api-title' className='data-section__title'>
									API surface
								</h2>
								<p className='data-section__hint'>Local-only unless ALLOW_LOCAL_AI=1</p>
							</div>
							<div className='data-table-wrap'>
								<table className='data-table'>
									<thead>
										<tr>
											<th>Method</th>
											<th>Path</th>
											<th>Purpose</th>
											<th></th>
										</tr>
									</thead>
									<tbody>
										{(data.apiRoutes || []).map((r) => (
											<tr key={`${r.method}:${r.path}`}>
												<td>
													<code>{r.method}</code>
												</td>
												<td>
													<code>{r.path}</code>
												</td>
												<td>
													{r.purpose}
													{r.env?.length ? (
														<div className='data-checklist__detail'>
															{r.env.join(', ')}
														</div>
													) : null}
												</td>
												<td>
													{r.safeGet ? (
														<a href={r.path} target='_blank' rel='noreferrer'>
															JSON
														</a>
													) : null}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>

						<section className='data-section' aria-labelledby='rss-title'>
							<div className='data-section__header'>
								<h2 id='rss-title' className='data-section__title'>
									RSS / news ingest
								</h2>
								<p className='data-section__hint'>
									Seeds in <code>config/news-feeds/</code> · runtime in{' '}
									<code>.data/news-feeds/</code> · run{' '}
									<code>node scripts/news-rss-ingest.mjs</code> (with <code>NEWS_RSS_DAILY=1</code>)
								</p>
							</div>
							{(data.newsFeeds || []).length === 0 ? (
								<p className='data-empty'>No feed catalogs found.</p>
							) : (
								(data.newsFeeds || []).map((cat) => (
									<div key={cat.id} className='data-feed-catalog'>
										<h3 className='data-feed-catalog__title'>
											{cat.title}{' '}
											<span className='data-section__hint'>
												({cat.enabledCount}/{cat.feedCount} enabled
												{cat.state?.seenCount != null
													? ` · ${cat.state.seenCount} seen`
													: ''}
												)
											</span>
										</h3>
										{cat.feeds.map((f) => (
											<div key={f.id} className='data-feed-row'>
												<label>
													<input
														type='checkbox'
														checked={f.effectiveEnabled}
														disabled={busy === `feed:${cat.id}:${f.id}`}
														onChange={(e) =>
															void toggleFeed(cat.id, f.id, e.target.checked)
														}
													/>
													<span>{f.name}</span>
												</label>
												{f.bucket ? (
													<span className='data-section__hint'>{f.bucket}</span>
												) : null}
												{f.rss ? (
													<a href={f.rss} target='_blank' rel='noreferrer'>
														RSS
													</a>
												) : null}
											</div>
										))}
									</div>
								))
							)}
						</section>

						<section className='data-section' aria-labelledby='search-title'>
							<div className='data-section__header'>
								<h2 id='search-title' className='data-section__title'>
									Search / indexing
								</h2>
							</div>
							{(data.searchIndexing || []).map((s) => (
								<div key={s.id} style={{ marginBottom: '0.75rem' }}>
									<strong>{s.title}</strong>
									<p className='data-checklist__detail' style={{ marginTop: '0.2rem' }}>
										{s.approach}
									</p>
									<p className='data-checklist__detail'>
										<code>{s.codePath}</code>
										{s.config.length ? ` · ${s.config.join(', ')}` : ''}
									</p>
								</div>
							))}
						</section>

						<section className='data-section' aria-labelledby='origins-title'>
							<div className='data-section__header'>
								<h2 id='origins-title' className='data-section__title'>
									Sidecars &amp; origins
								</h2>
								<p className='data-section__hint'>
									Writes <code>.data/dashboard-knob-overrides.json</code>
								</p>
							</div>
							{(data.editableOriginEnvs || Object.keys(data.origins || {})).map((env) => {
								const row = data.origins?.[env];
								const editable = (data.editableOriginEnvs || []).includes(env);
								return (
									<div key={env} className='data-origin-row'>
										<label htmlFor={`origin-${env}`}>
											<code>{env}</code>
										</label>
										<input
											id={`origin-${env}`}
											className={CONTROL_INPUT}
											value={originDrafts[env] ?? ''}
											disabled={!editable}
											onChange={(e) =>
												setOriginDrafts((prev) => ({
													...prev,
													[env]: e.target.value,
												}))
											}
											placeholder={row?.effective || ''}
										/>
										{editable ? (
											<button
												type='button'
												className={TOP_CHROME_BTN}
												disabled={busy === `origin:${env}`}
												onClick={() => void saveOrigin(env)}
											>
												Save
											</button>
										) : (
											<span className='data-section__hint'>read-only here</span>
										)}
									</div>
								);
							})}
						</section>
					</>
				) : null}
			</main>
		</div>
	);
}
