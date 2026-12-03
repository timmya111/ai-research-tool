'use client';

import type { ReactNode } from 'react';
import {
	approxSpanYears,
	buildCareerChronologicalStream,
	formatCareerSpanLabel,
	nestTimelineIntoCareerChapters,
	timelineDateSortable,
	type CareerChapter,
	type CareerStreamItem,
	type NestableTimelineEntry,
} from '@/lib/research/profiles/employmentTimelineNest';

function orgNameFromSpan(span: NestableTimelineEntry): string {
	const meta = span.metadata || {};
	const fromMeta = String(meta.orgName || '').trim();
	if (fromMeta) return fromMeta;
	return String(span.title || '')
		.replace(/^(Registered at|Employed at|Affiliated with|At)\s+/i, '')
		.replace(/\s*\(current\)\s*$/i, '')
		.trim();
}

function roleFromSpan(span: NestableTimelineEntry): string | null {
	const meta = span.metadata || {};
	const role = String(meta.roleLabel || meta.role || '').trim();
	if (role) return role;
	const title = String(span.title || '');
	const m = title.match(/^(.*?)\s+at\s+/i);
	const fromTitle = m?.[1]?.trim() || '';
	if (fromTitle && !/^(registered|employed|affiliated)$/i.test(fromTitle)) return fromTitle;
	return null;
}

function PointEntryCard<T extends NestableTimelineEntry>({
	entry,
	renderEntry,
}: {
	entry: T;
	renderEntry: (entry: T) => ReactNode;
}) {
	return <div className='career-point__card'>{renderEntry(entry)}</div>;
}

function StreamPoint<T extends NestableTimelineEntry>({
	entry,
	renderPointEntry,
}: {
	entry: T;
	renderPointEntry: (entry: T) => ReactNode;
}) {
	const day = timelineDateSortable(entry.eventDate) || entry.eventDate || '';
	return (
		<article className='career-point'>
			<span aria-hidden className='career-point__dot' />
			<div className='career-point__date'>{day}</div>
			<PointEntryCard entry={entry} renderEntry={renderPointEntry} />
		</article>
	);
}

function CareerChapterCard<T extends NestableTimelineEntry>({
	chapter,
	renderPointEntry,
	depth = 0,
}: {
	chapter: CareerChapter<T>;
	renderPointEntry: (entry: T) => ReactNode;
	depth?: number;
}) {
	const org = orgNameFromSpan(chapter.span);
	const role = roleFromSpan(chapter.span);
	const years = approxSpanYears(chapter.start, chapter.end, chapter.isCurrent);
	const spanLabel = formatCareerSpanLabel(chapter.start, chapter.end, chapter.isCurrent);
	const firmCrd = chapter.span.metadata?.firmCrd ? String(chapter.span.metadata.firmCrd) : null;
	const loc =
		chapter.span.geoLabel ||
		(chapter.span.metadata?.location ? String(chapter.span.metadata.location) : null);
	const jumpSlug =
		(chapter.span.metadata?.orgSlug ? String(chapter.span.metadata.orgSlug) : null) ||
		chapter.span.linkedProfileSlug ||
		null;

	const innerStream = buildCareerChronologicalStream(chapter.children, chapter.nested);
	const nestedCount =
		chapter.nested.length +
		chapter.children.reduce((n, c) => n + c.nested.length + c.children.length + 1, 0);

	const chapterMod =
		chapter.isCurrent ? 'career-chapter--current'
		: depth > 0 ? 'career-chapter--nested'
		: '';

	return (
		<section className={`career-chapter ${chapterMod}`.trim()}>
			<header className='career-chapter__header'>
				<div className='career-chapter__main'>
					<div className='career-chapter__title-row'>
						<h3
							className={`career-chapter__title ${depth > 0 ? 'career-chapter__title--nested' : ''}`.trim()}>
							{org}
						</h3>
						{chapter.isCurrent ?
							<span className='career-chapter__badge--current'>Current</span>
						:	null}
						{depth > 0 ?
							<span className='career-chapter__badge--nested'>Within career</span>
						:	null}
						{firmCrd ?
							<span className='career-chapter__crd'>CRD {firmCrd}</span>
						:	null}
					</div>
					{role ?
						<p className='career-chapter__role'>{role}</p>
					:	null}
					<div className='career-chapter__meta'>
						<span className='career-chapter__span'>{spanLabel}</span>
						{years != null ?
							<span className='career-chapter__meta-muted'>
								{years < 1 ? `${Math.round(years * 12)} mo` : `${years} yr${years === 1 ? '' : 's'}`}
							</span>
						:	null}
						{loc ?
							<span className='career-chapter__meta-muted'>📍 {loc}</span>
						:	null}
					</div>
				</div>
				<div className='career-chapter__count'>
					{nestedCount === 0 ?
						'No milestones in span'
					:	`${nestedCount} item${nestedCount === 1 ? '' : 's'} inside`}
				</div>
			</header>

			{innerStream.length > 0 ?
				<div className='career-chapter__rail'>
					{innerStream.map((item) =>
						item.kind === 'chapter' ?
							<div key={item.chapter.span.id} className='career-chapter__child'>
								<CareerChapterCard
									chapter={item.chapter}
									renderPointEntry={renderPointEntry}
									depth={depth + 1}
								/>
							</div>
						:	<StreamPoint
								key={item.entry.id}
								entry={item.entry}
								renderPointEntry={renderPointEntry}
							/>,
					)}
				</div>
			:	<p className='career-chapter__empty'>
					Registration span with no dated exams or disclosures in this window.
					{jumpSlug ? ' Open the firm card from Employment History for roster context.' : ''}
				</p>}
		</section>
	);
}

function renderStreamItems<T extends NestableTimelineEntry>(
	stream: CareerStreamItem<T>[],
	renderPointEntry: (entry: T) => ReactNode,
	renderUnassignedYearSections: (entries: T[]) => ReactNode,
): ReactNode {
	const nodes: ReactNode[] = [];
	let pendingPoints: T[] = [];

	const flushPoints = (key: string) => {
		if (!pendingPoints.length) return;
		nodes.push(
			<div key={key} className='career-view__points'>
				{renderUnassignedYearSections(pendingPoints)}
			</div>,
		);
		pendingPoints = [];
	};

	stream.forEach((item, idx) => {
		if (item.kind === 'point') {
			pendingPoints.push(item.entry);
			return;
		}
		flushPoints(`pts-before-${item.chapter.span.id}-${idx}`);
		nodes.push(
			<CareerChapterCard
				key={item.chapter.span.id}
				chapter={item.chapter}
				renderPointEntry={renderPointEntry}
			/>,
		);
	});
	flushPoints('pts-tail');
	return nodes;
}

export function ProfileTimelineCareerView<T extends NestableTimelineEntry>({
	entries,
	renderPointEntry,
	renderUnassignedYearSections,
}: {
	entries: T[];
	/** Render a single point event (exam, disclosure, observation). */
	renderPointEntry: (entry: T) => ReactNode;
	/** Fallback year-bucket UI for events outside employment spans. */
	renderUnassignedYearSections: (entries: T[]) => ReactNode;
}) {
	const { stream, hasSpans } = nestTimelineIntoCareerChapters(entries);
	if (!hasSpans) {
		return <>{renderUnassignedYearSections(entries)}</>;
	}

	return (
		<div className='career-view'>
			<p className='career-view__intro'>
				Career chapters in dated order — longer employment ranges encapsulate shorter stints and
				milestones that fall inside them.
			</p>
			{renderStreamItems(stream, renderPointEntry, renderUnassignedYearSections)}
		</div>
	);
}
