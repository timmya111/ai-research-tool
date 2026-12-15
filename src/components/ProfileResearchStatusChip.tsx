'use client';

import { useEffect, useMemo, useState } from 'react';
import type { OllamaActivitySnapshot, OllamaActivityTask } from '@/lib/research/ollamaActivityTypes';

type AutoResearchMeta = {
	status?: string | null;
	currentStep?: string | null;
	stepNumber?: number | null;
	totalSteps?: number | null;
	model?: string | null;
	error?: string | null;
	startedAt?: string | null;
} | null | undefined;

function formatElapsed(startedAt: string | null | undefined): string | null {
	if (!startedAt) return null;
	const ms = Date.now() - Date.parse(startedAt);
	if (!Number.isFinite(ms) || ms < 0) return '0s';
	const sec = Math.floor(ms / 1000);
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	return `${min}m${sec % 60}s`;
}

function clean(text: string): string {
	return String(text || '')
		.replace(/\s+/g, ' ')
		.trim();
}

function taskMatchesSlug(task: OllamaActivityTask, slug: string): boolean {
	const target = String(task.targetSlug || '').trim();
	if (!target || !slug) return false;
	return target === slug || target.endsWith(`:${slug.split(':').pop()}`);
}

function holdKey(status: string, error: string | null | undefined, startedAt: string | null | undefined): string {
	return `${status}|${String(error || '').slice(0, 80)}|${startedAt || ''}`;
}

/**
 * Dossier-header status for the open profile's research / link-creation job.
 * The global OllamaStatusBar continues to show host-wide activity.
 * Completed / failed holds are dismissible with × and stay closed until a new run.
 */
export default function ProfileResearchStatusChip({
	profileSlug,
	enriching = false,
	autoResearch,
}: {
	profileSlug: string;
	enriching?: boolean;
	autoResearch?: AutoResearchMeta;
}) {
	const [task, setTask] = useState<OllamaActivityTask | null>(null);
	const [nowTick, setNowTick] = useState(() => Date.now());
	const [holdFinished, setHoldFinished] = useState<{
		tone: 'ok' | 'err';
		text: string;
		key: string;
	} | null>(null);
	const [dismissedKey, setDismissedKey] = useState<string | null>(null);

	const autoStatus = String(autoResearch?.status || '').toLowerCase();
	const autoActive = autoStatus === 'running' || autoStatus === 'queued';

	useEffect(() => {
		// New profile → clear dismiss so a fresh failure can show.
		setDismissedKey(null);
		setHoldFinished(null);
	}, [profileSlug]);

	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let inFlight: AbortController | null = null;

		const poll = async () => {
			if (cancelled) return;
			if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
				timer = setTimeout(() => void poll(), 8000);
				return;
			}
			if (inFlight) inFlight.abort();
			const controller = new AbortController();
			inFlight = controller;
			try {
				const res = await fetch('/api/ollama/activity', { cache: 'no-store', signal: controller.signal });
				const data = (await res.json().catch(() => null)) as OllamaActivitySnapshot | null;
				if (cancelled || !data?.ok) return;
				const match =
					(data.inAppTasks || []).find(
						(t) =>
							taskMatchesSlug(t, profileSlug) &&
							(t.kind === 'auto_research' || t.kind === 'identity_verify' || t.kind === 'ollama_call'),
					) || null;
				setTask(match);
			} catch (e: unknown) {
				if (e instanceof Error && e.name === 'AbortError') return;
			} finally {
				if (inFlight === controller) inFlight = null;
				if (!cancelled) {
					const active = enriching || autoActive || Boolean(task);
					timer = setTimeout(() => void poll(), active ? 1200 : 4000);
				}
			}
		};

		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
			inFlight?.abort();
		};
		// task intentionally omitted from deps — cadence reads latest via closure refresh each poll
		// eslint-disable-next-line react-hooks/exhaustive-deps -- poll self-reschedules
	}, [profileSlug, enriching, autoActive]);

	useEffect(() => {
		if (!task && !enriching && !autoActive) return;
		const id = window.setInterval(() => setNowTick(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [task, enriching, autoActive]);

	// Brief hold after pipeline finishes so the header doesn't vanish mid-glance.
	useEffect(() => {
		if (autoStatus === 'completed') {
			const key = holdKey('completed', null, autoResearch?.startedAt);
			if (dismissedKey === key) return undefined;
			setHoldFinished({
				tone: 'ok',
				text: 'Research complete · links & timeline updated',
				key,
			});
			const t = window.setTimeout(() => setHoldFinished(null), 10_000);
			return () => window.clearTimeout(t);
		}
		if (autoStatus === 'failed') {
			const err = String(autoResearch?.error || '').trim();
			const key = holdKey('failed', err, autoResearch?.startedAt);
			if (dismissedKey === key) return undefined;
			setHoldFinished({
				tone: 'err',
				text: err ? `Research failed · ${err.slice(0, 120)}` : 'Research failed',
				key,
			});
			const t = window.setTimeout(() => setHoldFinished(null), 12_000);
			return () => window.clearTimeout(t);
		}
		// Keep the completed/failed hold visible even if the client enriching flag
		// has not cleared yet (legal-docs stage still draining the enrich POST).
		if (autoStatus === 'completed' || autoStatus === 'failed') return undefined;
		if (autoActive || enriching || task) {
			setHoldFinished(null);
			// New run clears prior dismiss so the next outcome can show.
			if (autoActive) setDismissedKey(null);
		}
		return undefined;
	}, [autoStatus, autoResearch?.error, autoResearch?.startedAt, autoActive, enriching, task, dismissedKey]);

	const liveText = useMemo(() => {
		void nowTick;
		if (task) {
			const step =
				task.stepNumber != null && task.totalSteps != null ?
					`Step ${task.stepNumber}/${task.totalSteps}`
				:	'Active';
			return clean(
				[step, task.step || task.title, task.model ? `[${task.model}]` : null, formatElapsed(task.startedAt)]
					.filter(Boolean)
					.join(' · '),
			);
		}
		if (autoActive) {
			const step =
				autoResearch?.stepNumber != null && autoResearch?.totalSteps != null ?
					`Step ${autoResearch.stepNumber}/${autoResearch.totalSteps}`
				:	autoStatus === 'queued' ? 'Queued'
				:	'Running';
			return clean(
				[
					step,
					autoResearch?.currentStep || 'Auto-research & link discovery',
					autoResearch?.model ? `[${autoResearch.model}]` : null,
					formatElapsed(autoResearch?.startedAt),
				]
					.filter(Boolean)
					.join(' · '),
			);
		}
		// Client enriching flag can linger while legal-docs ingest finishes after
		// autoResearch already completed — do not keep the sky "Researching…" pulse.
		if (enriching) {
			if (autoStatus === 'completed' || autoStatus === 'failed') return null;
			return 'Researching… enriching sources & details';
		}
		return null;
	}, [task, enriching, autoActive, autoResearch, autoStatus, nowTick]);

	const showHold = holdFinished && dismissedKey !== holdFinished.key ? holdFinished : null;
	const showText = liveText || showHold?.text;
	if (!showText) return null;

	const tone =
		showHold?.tone === 'err' && !liveText ? 'rose'
		: showHold?.tone === 'ok' && !liveText ? 'emerald'
		: 'sky';

	const dismissible = Boolean(showHold && !liveText);

	return (
		<div
			className={`p-detail-head__research-status p-detail-head__research-status--${tone}`}
			title={showText}
			role='status'
			aria-live='polite'>
			{tone === 'sky' ?
				<span className='p-detail-head__research-status-pulse' aria-hidden='true' />
			:	<span className='p-detail-head__research-status-dot' aria-hidden='true' />}
			<span className='p-detail-head__research-status-label'>This profile</span>
			<span className='p-detail-head__research-status-msg'>{showText}</span>
			{dismissible ?
				<button
					type='button'
					className='p-detail-head__research-status-close'
					aria-label='Dismiss research status'
					title='Dismiss'
					onClick={() => {
						const key = holdFinished?.key || null;
						if (key) setDismissedKey(key);
						setHoldFinished(null);
						// Persist dismiss for failed holds so reload does not resurrect the banner.
						if (holdFinished?.tone === 'err' && profileSlug) {
							void fetch(`/api/profiles/${encodeURIComponent(profileSlug)}`, {
								method: 'PATCH',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify({
									userTouch: true,
									metadata: {
										autoResearch: {
											status: 'dismissed',
											error: null,
											dismissedAt: new Date().toISOString(),
											dismissedReason: 'user-dismiss-chip',
										},
									},
								}),
							}).catch(() => {
								/* best-effort */
							});
						}
					}}>
					×
				</button>
			:	null}
		</div>
	);
}
