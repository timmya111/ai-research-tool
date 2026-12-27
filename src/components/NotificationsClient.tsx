'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import { AI_CHAT_POPUP_WIDTH, openAppPopup } from '@/lib/research/openAppPopup';
import {
	CONDITION_KIND_LABELS,
	type AlertItem,
	type NotificationCondition,
	type NotificationConditionKind,
	type WatchRule,
} from '@/lib/research/notifications/types';
import {
	CONTROL_BTN,
	CONTROL_INPUT,
	INNER_SURFACE,
	NOTICE_STRIP,
	PANEL_BG,
	PRIMARY_BTN,
	TOP_CHROME_BTN,
	TOP_CHROME_ICON_BTN,
} from '@/lib/research/uiTheme';

type Snapshot = {
	ok: boolean;
	updatedAt: string;
	ruleCount: number;
	enabledRuleCount: number;
	inboxCount: number;
	unreadCount: number;
	rules: WatchRule[];
	inbox: AlertItem[];
	error?: string;
};

const KIND_OPTIONS = Object.keys(CONDITION_KIND_LABELS) as NotificationConditionKind[];

function newCondition(kind: NotificationConditionKind = 'profile_mentions'): NotificationCondition {
	return {
		id: crypto.randomUUID(),
		kind,
		expect: true,
		params:
			kind === 'profile_has_id'
				? { scheme: 'finra_crd', profileType: 'person' }
				: kind === 'event_tag'
					? { tag: 'enrich' }
					: kind === 'shared_identifier_crossing'
						? { scheme: 'finra_crd' }
						: kind === 'profile_type'
							? { profileType: 'person' }
							: { query: '' },
	};
}

function emptyDraft(): {
	id?: string;
	title: string;
	enabled: boolean;
	minMatch: number;
	cooldownSec: number;
	conditions: NotificationCondition[];
} {
	return {
		title: '',
		enabled: true,
		minMatch: 2,
		cooldownSec: 3600,
		conditions: [newCondition('profile_has_id'), newCondition('event_tag')],
	};
}

export default function NotificationsClient() {
	const [data, setData] = useState<Snapshot | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [msg, setMsg] = useState<string | null>(null);
	const [draft, setDraft] = useState(emptyDraft);
	const [showBuilder, setShowBuilder] = useState(true);
	const [testProfile, setTestProfile] = useState('');
	const [testText, setTestText] = useState('');
	const [busy, setBusy] = useState(false);

	const load = useCallback(async (opts?: { showSpinner?: boolean }) => {
		if (opts?.showSpinner) setLoading(true);
		try {
			const res = await fetch('/api/notifications', { cache: 'no-store' });
			const json = (await res.json()) as Snapshot;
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
		void load({ showSpinner: true });
		const id = window.setInterval(() => void load(), 12000);
		return () => window.clearInterval(id);
	}, [load]);

	const unread = data?.unreadCount ?? 0;

	const saveRule = async () => {
		setBusy(true);
		setMsg(null);
		try {
			const res = await fetch('/api/notifications/rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(draft),
			});
			const json = (await res.json()) as { ok?: boolean; error?: string };
			if (!res.ok || !json.ok) {
				setMsg(json.error || `HTTP ${res.status}`);
				return;
			}
			setMsg(draft.id ? 'Updated watch stack' : 'Saved watch stack');
			setDraft(emptyDraft());
			await load();
		} catch (err: unknown) {
			setMsg(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const editRule = (rule: WatchRule) => {
		setDraft({
			id: rule.id,
			title: rule.title,
			enabled: rule.enabled,
			minMatch: rule.minMatch,
			cooldownSec: rule.cooldownSec ?? 3600,
			conditions: rule.conditions.map((c) => ({ ...c, params: { ...c.params } })),
		});
		setShowBuilder(true);
		setMsg(`Editing “${rule.title}”`);
	};

	const deleteRule = async (id: string) => {
		if (!window.confirm('Delete this watch stack?')) return;
		setBusy(true);
		try {
			const res = await fetch(`/api/notifications/rules?id=${encodeURIComponent(id)}`, {
				method: 'DELETE',
			});
			const json = (await res.json()) as { ok?: boolean; error?: string };
			if (!res.ok || !json.ok) {
				setMsg(json.error || `HTTP ${res.status}`);
				return;
			}
			if (draft.id === id) setDraft(emptyDraft());
			await load();
		} finally {
			setBusy(false);
		}
	};

	const toggleRule = async (rule: WatchRule) => {
		setBusy(true);
		try {
			await fetch('/api/notifications/rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...rule, enabled: !rule.enabled }),
			});
			await load();
		} finally {
			setBusy(false);
		}
	};

	const markRead = async (id: string) => {
		await fetch('/api/notifications/inbox', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id, read: true }),
		});
		await load();
	};

	const markAllRead = async () => {
		await fetch('/api/notifications/inbox', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ markAllRead: true }),
		});
		await load();
	};

	const runTest = async () => {
		setBusy(true);
		setMsg(null);
		try {
			const res = await fetch('/api/notifications/evaluate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					type: 'manual',
					profileSlug: testProfile || undefined,
					profileName: testProfile || undefined,
					text: testText || undefined,
					title: testText ? 'manual test' : undefined,
					tags: ['manual', 'enrich'],
				}),
			});
			const json = (await res.json()) as {
				ok?: boolean;
				fired?: AlertItem[];
				error?: string;
				rulesChecked?: number;
			};
			if (!res.ok || !json.ok) {
				setMsg(json.error || `HTTP ${res.status}`);
				return;
			}
			const n = json.fired?.length ?? 0;
			setMsg(
				n
					? `Fired ${n} alert${n === 1 ? '' : 's'} across ${json.rulesChecked} rules`
					: `No crossings yet (${json.rulesChecked} rules checked)`,
			);
			await load();
		} catch (err: unknown) {
			setMsg(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const conditionParamFields = useMemo(() => {
		return (cond: NotificationCondition, idx: number) => {
			const setParam = (key: string, value: string) => {
				setDraft((d) => {
					const conditions = d.conditions.map((c, i) =>
						i === idx ? { ...c, params: { ...c.params, [key]: value } } : c,
					);
					return { ...d, conditions };
				});
			};
			if (cond.kind === 'profile_has_id' || cond.kind === 'shared_identifier_crossing') {
				return (
					<>
						<input
							className={CONTROL_INPUT}
							placeholder='scheme (finra_crd, sec_cik, …)'
							value={cond.params.scheme || ''}
							onChange={(e) => setParam('scheme', e.target.value)}
						/>
						{cond.kind === 'profile_has_id' ? (
							<>
								<input
									className={CONTROL_INPUT}
									placeholder='optional exact value'
									value={cond.params.value || ''}
									onChange={(e) => setParam('value', e.target.value)}
								/>
								<input
									className={CONTROL_INPUT}
									placeholder='optional profileType (person|firm)'
									value={cond.params.profileType || ''}
									onChange={(e) => setParam('profileType', e.target.value)}
								/>
							</>
						) : null}
					</>
				);
			}
			if (cond.kind === 'profile_type') {
				return (
					<input
						className={CONTROL_INPUT}
						placeholder='person | firm | org …'
						value={cond.params.profileType || ''}
						onChange={(e) => setParam('profileType', e.target.value)}
					/>
				);
			}
			if (cond.kind === 'event_tag') {
				return (
					<input
						className={CONTROL_INPUT}
						placeholder='tag (enrich, article, …)'
						value={cond.params.tag || ''}
						onChange={(e) => setParam('tag', e.target.value)}
					/>
				);
			}
			return (
				<input
					className={CONTROL_INPUT}
					placeholder='keyword / phrase'
					value={cond.params.query || ''}
					onChange={(e) => setParam('query', e.target.value)}
				/>
			);
		};
	}, []);

	return (
		<main className={`notifications-page ${PANEL_BG}`}>
			<header className='notifications-header'>
				<div className='notifications-header__row'>
					<button
						type='button'
						aria-label='Refresh'
						title='Refresh'
						disabled={loading}
						onClick={() => void load({ showSpinner: true })}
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
					<Link href='/data' className={TOP_CHROME_BTN} title='API / RSS / Wikipedia / search plumbing'>
						Data
					</Link>
					<span className='notifications-header__title'>Notifications</span>
					{unread > 0 ? (
						<span className='notifications-badge' aria-label={`${unread} unread`}>
							{unread}
						</span>
					) : null}
				</div>
			</header>

			<div className='notifications-status-wrap'>
				<OllamaStatusBar />
			</div>

			{error ? (
				<p className={`notifications-banner ${NOTICE_STRIP}`}>{error}</p>
			) : null}
			{msg ? <p className={`notifications-banner ${NOTICE_STRIP}`}>{msg}</p> : null}

			<p className='notifications-lede'>
				Stack scenarios. When <strong>two or more</strong> become true (or false, if you flip
				expect), an alert lands here — as profiles enrich, articles land, or status shifts. Organic
				crossings: person/firm IDs, article keywords, shared CRD/CIK, enrich pulses.
			</p>

			<div className='notifications-grid'>
				<section className={`notifications-panel ${INNER_SURFACE}`}>
					<div className='notifications-panel__head'>
						<h2>Inbox</h2>
						<div className='notifications-panel__actions'>
							<button type='button' className={CONTROL_BTN} onClick={() => void markAllRead()}>
								Mark all read
							</button>
						</div>
					</div>
					{(data?.inbox || []).length === 0 ? (
						<p className='notifications-empty'>
							Quiet for now. New enrich / article signals will stack against your watch rules.
						</p>
					) : (
						<ul className='notifications-inbox'>
							{(data?.inbox || []).map((a) => (
								<li
									key={a.id}
									className={`notifications-alert ${a.read ? '' : 'notifications-alert--unread'}`}
								>
									<div className='notifications-alert__top'>
										<strong>{a.ruleTitle}</strong>
										<span className='notifications-alert__time'>
											{new Date(a.firedAt).toLocaleString()}
										</span>
									</div>
									<p className='notifications-alert__summary'>{a.summary}</p>
									<ul className='notifications-evidence'>
										{a.evidence.map((e) => (
											<li key={e.conditionId} className={e.matched ? 'hit' : 'miss'}>
												{e.matched ? '✓' : '·'} {CONDITION_KIND_LABELS[e.kind] || e.kind}:{' '}
												{e.detail}
											</li>
										))}
									</ul>
									<div className='notifications-alert__actions'>
										{a.hrefs?.map((href) => (
											<Link key={href} href={href} className={CONTROL_BTN}>
												Open
											</Link>
										))}
										{!a.read ? (
											<button
												type='button'
												className={CONTROL_BTN}
												onClick={() => void markRead(a.id)}
											>
												Mark read
											</button>
										) : null}
									</div>
								</li>
							))}
						</ul>
					)}
				</section>

				<section className={`notifications-panel ${INNER_SURFACE}`}>
					<div className='notifications-panel__head'>
						<h2>Watch stacks</h2>
						<button
							type='button'
							className={CONTROL_BTN}
							onClick={() => setShowBuilder((v) => !v)}
						>
							{showBuilder ? 'Hide builder' : 'New stack'}
						</button>
					</div>

					{showBuilder ? (
						<div className='notifications-builder'>
							<input
								className={CONTROL_INPUT}
								placeholder='Stack title (e.g. Person CRD × acquisition news)'
								value={draft.title}
								onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
							/>
							<div className='notifications-builder__meta'>
								<label>
									Min matches
									<input
										className={CONTROL_INPUT}
										type='number'
										min={1}
										max={12}
										value={draft.minMatch}
										onChange={(e) =>
											setDraft((d) => ({
												...d,
												minMatch: Math.max(1, Number(e.target.value) || 2),
											}))
										}
									/>
								</label>
								<label>
									Cooldown (sec)
									<input
										className={CONTROL_INPUT}
										type='number'
										min={0}
										value={draft.cooldownSec}
										onChange={(e) =>
											setDraft((d) => ({
												...d,
												cooldownSec: Math.max(0, Number(e.target.value) || 0),
											}))
										}
									/>
								</label>
								<label className='notifications-builder__check'>
									<input
										type='checkbox'
										checked={draft.enabled}
										onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
									/>
									Enabled
								</label>
							</div>

							<ol className='notifications-conditions'>
								{draft.conditions.map((cond, idx) => (
									<li key={cond.id} className='notifications-condition'>
										<div className='notifications-condition__row'>
											<select
												className={CONTROL_INPUT}
												value={cond.kind}
												onChange={(e) => {
													const kind = e.target.value as NotificationConditionKind;
													setDraft((d) => {
														const conditions = d.conditions.map((c, i) =>
															i === idx ? newCondition(kind) : c,
														);
														return { ...d, conditions };
													});
												}}
											>
												{KIND_OPTIONS.map((k) => (
													<option key={k} value={k}>
														{CONDITION_KIND_LABELS[k]}
													</option>
												))}
											</select>
											<button
												type='button'
												className={`${CONTROL_BTN} ${cond.expect ? 'is-true' : 'is-false'}`}
												title='Flip expected true/false'
												onClick={() =>
													setDraft((d) => {
														const conditions = d.conditions.map((c, i) =>
															i === idx ? { ...c, expect: !c.expect } : c,
														);
														return { ...d, conditions };
													})
												}
											>
												{cond.expect ? 'TRUE' : 'FALSE'}
											</button>
											<button
												type='button'
												className={CONTROL_BTN}
												disabled={draft.conditions.length <= 1}
												onClick={() =>
													setDraft((d) => ({
														...d,
														conditions: d.conditions.filter((_, i) => i !== idx),
													}))
												}
											>
												Remove
											</button>
										</div>
										<div className='notifications-condition__params'>
											{conditionParamFields(cond, idx)}
										</div>
									</li>
								))}
							</ol>

							<div className='notifications-builder__actions'>
								<button
									type='button'
									className={CONTROL_BTN}
									onClick={() =>
										setDraft((d) => ({
											...d,
											conditions: [...d.conditions, newCondition()],
										}))
									}
								>
									+ Condition
								</button>
								<button
									type='button'
									className={PRIMARY_BTN}
									disabled={busy || !draft.title.trim() || draft.conditions.length < 1}
									onClick={() => void saveRule()}
								>
									{draft.id ? 'Update stack' : 'Save stack'}
								</button>
								{draft.id ? (
									<button
										type='button'
										className={CONTROL_BTN}
										onClick={() => setDraft(emptyDraft())}
									>
										Cancel edit
									</button>
								) : null}
							</div>
						</div>
					) : null}

					<ul className='notifications-rules'>
						{(data?.rules || []).map((rule) => (
							<li key={rule.id} className='notifications-rule'>
								<div className='notifications-rule__top'>
									<strong>{rule.title}</strong>
									<span className='notifications-rule__meta'>
										{rule.enabled ? 'on' : 'off'} · need {rule.minMatch}/
										{rule.conditions.length}
									</span>
								</div>
								<ol className='notifications-rule__conds'>
									{rule.conditions.map((c) => (
										<li key={c.id}>
											{c.expect ? 'if' : 'unless'} {CONDITION_KIND_LABELS[c.kind]}
											{c.params.scheme ? ` · ${c.params.scheme}` : ''}
											{c.params.query ? ` · “${c.params.query}”` : ''}
											{c.params.tag ? ` · #${c.params.tag}` : ''}
										</li>
									))}
								</ol>
								<div className='notifications-rule__actions'>
									<button type='button' className={CONTROL_BTN} onClick={() => editRule(rule)}>
										Edit
									</button>
									<button
										type='button'
										className={CONTROL_BTN}
										onClick={() => void toggleRule(rule)}
									>
										{rule.enabled ? 'Disable' : 'Enable'}
									</button>
									<button
										type='button'
										className={CONTROL_BTN}
										onClick={() => void deleteRule(rule.id)}
									>
										Delete
									</button>
								</div>
							</li>
						))}
					</ul>

					<div className={`notifications-test ${INNER_SURFACE}`}>
						<h3>Pulse test</h3>
						<p className='notifications-empty'>
							Simulate an enrich/article pulse against the stacks (uses tags manual + enrich).
						</p>
						<input
							className={CONTROL_INPUT}
							placeholder='profile slug or name (optional)'
							value={testProfile}
							onChange={(e) => setTestProfile(e.target.value)}
						/>
						<textarea
							className={`${CONTROL_INPUT} notifications-test__text`}
							placeholder='article / status text (optional)'
							rows={3}
							value={testText}
							onChange={(e) => setTestText(e.target.value)}
						/>
						<button
							type='button'
							className={PRIMARY_BTN}
							disabled={busy}
							onClick={() => void runTest()}
						>
							Run evaluate
						</button>
					</div>
				</section>
			</div>
		</main>
	);
}
