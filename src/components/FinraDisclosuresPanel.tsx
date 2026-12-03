'use client';

import { useMemo, useState } from 'react';
import type { FinraDisclosureEvent, ProfileFinraDisclosures } from '@/lib/research/finraDisclosuresShared';
import { hasDisplayableDisclosures } from '@/lib/research/finraDisclosuresShared';

function SourcePill({ kind }: { kind: 'finra' | 'sec' }) {
	return (
		<span className={`finra-panel__pill finra-panel__pill--${kind}`}>
			{kind === 'finra' ? 'FINRA' : 'SEC'}
		</span>
	);
}

const INITIAL_VISIBLE = 8;

function pickAllegation(ev: FinraDisclosureEvent): string | null {
	const f = ev.fields.find((x) => /allegation/i.test(x.label));
	return f?.value?.trim() || null;
}

function secondaryFields(ev: FinraDisclosureEvent) {
	return ev.fields.filter((f) => !/allegation/i.test(f.label));
}

function DisclosureEventCard({ ev }: { ev: FinraDisclosureEvent }) {
	const allegation = pickAllegation(ev);
	const rest = secondaryFields(ev);
	const [open, setOpen] = useState(Boolean(allegation) || rest.length <= 4);

	return (
		<li className='finra-event'>
			<div className='finra-event__head'>
				{ev.eventDate ?
					<span className='finra-event__date'>{ev.eventDate}</span>
				:	null}
				<span className='finra-event__type'>{ev.disclosureType}</span>
				{ev.resolution ?
					<span className='finra-event__res'>{ev.resolution}</span>
				:	null}
				<span className='finra-event__sources'>
					{ev.sources.includes('finra') ?
						<SourcePill kind='finra' />
					:	null}
					{ev.sources.includes('sec') ?
						<SourcePill kind='sec' />
					:	null}
				</span>
				{rest.length > 0 ?
					<button
						type='button'
						onClick={() => setOpen((v) => !v)}
						className='finra-event__toggle'>
						{open ? 'Hide details' : 'Show details'}
					</button>
				:	null}
			</div>
			{allegation ?
				<p className='finra-event__allegation'>
					<span className='finra-event__allegation-label'>Allegations: </span>
					{allegation}
				</p>
			:	null}
			{open && rest.length > 0 ?
				<dl className='finra-event__dl'>
					{rest.map((f) => (
						<div key={f.label} className='finra-event__row'>
							<dt className='finra-event__dt'>{f.label}: </dt>
							<dd className='finra-event__dd'>{f.value}</dd>
						</div>
					))}
				</dl>
			:	null}
		</li>
	);
}

export function FinraDisclosuresPanel({
	data,
	loading,
	error,
}: {
	data: ProfileFinraDisclosures | null;
	loading?: boolean;
	error?: string | null;
}) {
	const [expanded, setExpanded] = useState(false);
	const [showAll, setShowAll] = useState(false);

	const visibleEvents = useMemo(() => {
		if (!data?.events?.length) return [];
		if (showAll) return data.events;
		return data.events.slice(0, INITIAL_VISIBLE);
	}, [data?.events, showAll]);

	if (loading && !data) {
		return <div className='finra-panel__loading'>Checking FINRA / SEC disclosures…</div>;
	}
	if (error && !data) {
		return <div className='finra-panel__error'>Could not load disclosures: {error}</div>;
	}
	if (!hasDisplayableDisclosures(data) || !data) return null;

	const eventCount = data.events.length;
	const countTotal = data.typeCounts.reduce((n, t) => n + (t.count || 0), 0);
	const headlineCount = data.eventsTotal || eventCount || countTotal;
	const hiddenCount = Math.max(0, eventCount - visibleEvents.length);
	const truncatedMore =
		data.eventsTotal && data.eventsTotal > eventCount ? data.eventsTotal - eventCount : 0;
	const hasEventList = eventCount > 0;
	const hasTypeCounts = data.typeCounts.length > 0;

	return (
		<section className='finra-panel'>
			<div className='finra-panel__header'>
				{hasEventList ?
					<button
						type='button'
						onClick={() => setExpanded((v) => !v)}
						aria-expanded={expanded}
						className='finra-panel__toggle'>
						<span aria-hidden className='finra-panel__caret'>
							{expanded ? '▾' : '▸'}
						</span>
						Disclosures
						{headlineCount > 0 ? ` (${headlineCount})` : ''}
					</button>
				:	<h3 className='finra-panel__heading'>
						Disclosures
						{headlineCount > 0 ? ` (${headlineCount})` : ''}
					</h3>}
				{data.finraDisclosureFlag === true ?
					<SourcePill kind='finra' />
				:	null}
				{data.secDisclosureFlag === true ?
					<SourcePill kind='sec' />
				:	null}
				{data.fromPdf ?
					<span className='finra-panel__pdf-tag'>from BrokerCheck PDF</span>
				:	null}
				{data.finraDisclosureFlag === true &&
				data.secDisclosureFlag !== true &&
				!data.events.some((e) => e.sources.includes('sec')) ?
					<span className='finra-panel__source-label'>BrokerCheck</span>
				:	null}
				{data.secDisclosureFlag === true ?
					<span className='finra-panel__source-label'>IAPD</span>
				:	null}
				<span className='finra-panel__links'>
					{data.brokercheckUrl ?
						<a
							href={data.brokercheckUrl}
							target='_blank'
							rel='noreferrer'
							className='finra-panel__link--violet'>
							BrokerCheck
						</a>
					:	null}
					{data.brokercheckPdfUrl ?
						<a
							href={data.brokercheckPdfUrl}
							target='_blank'
							rel='noreferrer'
							className='finra-panel__link--violet'>
							PDF report
						</a>
					:	null}
					{data.adviserInfoUrl && (data.secDisclosureFlag === true || data.hasSecData) ?
						<a
							href={data.adviserInfoUrl}
							target='_blank'
							rel='noreferrer'
							className='finra-panel__link--sky'>
							AdviserInfo
						</a>
					:	null}
					{data.dashboardUrl ?
						<a
							href={data.dashboardUrl}
							target='_blank'
							rel='noreferrer'
							className='finra-panel__link--muted'>
							Visualizer
						</a>
					:	null}
				</span>
			</div>

			{/* Type counts stay visible when collapsed (Regulatory Event 80, etc.). */}
			{hasTypeCounts ?
				<ul className='finra-panel__counts'>
					{data.typeCounts.map((t) => (
						<li key={t.disclosureType} className='finra-panel__count-chip'>
							{t.disclosureType}{' '}
							<span className='finra-panel__count-num'>{t.count}</span>
						</li>
					))}
				</ul>
			:	null}

			{hasEventList && !expanded ?
				<button
					type='button'
					onClick={() => setExpanded(true)}
					className='finra-panel__action-btn finra-panel__action-btn--mt'>
					Show {eventCount} event{eventCount === 1 ? '' : 's'}
					{truncatedMore > 0 ? ` (${data.eventsTotal} in PDF)` : ''}
				</button>
			:	null}

			{hasEventList && expanded ?
				<>
					<ul className='finra-panel__events'>
						{visibleEvents.map((ev, idx) => (
							<DisclosureEventCard
								key={`${ev.eventDate || ''}-${ev.disclosureType}-${idx}`}
								ev={ev}
							/>
						))}
					</ul>
					<div className='finra-panel__actions-row'>
						{hiddenCount > 0 ?
							<button
								type='button'
								onClick={() => setShowAll(true)}
								className='finra-panel__action-btn'>
								Show {hiddenCount} more on this page
							</button>
						:	null}
						<button
							type='button'
							onClick={() => {
								setExpanded(false);
								setShowAll(false);
							}}
							className='finra-panel__action-btn'>
							Collapse events
						</button>
					</div>
					{truncatedMore > 0 ?
						<p className='finra-panel__note'>
							Showing {eventCount} of {data.eventsTotal} parsed events. Open the PDF report for the
							full BrokerCheck disclosure section.
						</p>
					:	null}
				</>
			: !hasEventList && !hasTypeCounts ?
				<p className='finra-panel__empty'>
					Disclosure flag is set on{' '}
					{data.finraDisclosureFlag ? 'FINRA BrokerCheck' : null}
					{data.finraDisclosureFlag && data.secDisclosureFlag ? ' and ' : null}
					{data.secDisclosureFlag ? 'SEC IAPD' : null}
					, but detailed records were not returned. Open BrokerCheck / AdviserInfo for the full report.
				</p>
			:	null}
		</section>
	);
}
