'use client';

import type { ReactNode } from 'react';

/** Compact counts mirrored between left-rail card and detail summary bar. */
export type ProfileSummaryCounts = {
	identifiers: number;
	locations: number;
	links: number;
	timelineEntries: number;
};

export type ProfileSummaryIdChip = {
	scheme: string;
	label: string;
	value: string;
};

/**
 * Shared identity payload for left-rail card (`panel`) and detail header strip (`bar`).
 * Build once from list Profile or ProfileDetail so both surfaces stay in sync.
 */
export type ProfileSummaryModel = {
	profileType: string;
	typeLabel: string;
	status: string;
	primaryLocation?: string | null;
	/** When true, show a small confirmed badge next to location. */
	locationConfirmed?: boolean;
	startDate?: string | null;
	endDate?: string | null;
	/** Prefer preformatted span (e.g. ProfileDateSpanText) when available. */
	dateSpanNode?: ReactNode;
	categoryTags?: string[];
	alternateNames?: string[];
	corpora?: string[];
	idChips?: ProfileSummaryIdChip[];
	counts?: ProfileSummaryCounts | null;
	/**
	 * Panel often already renders a type badge above the name — set false to avoid
	 * duplicating profileType in the summary body.
	 */
	showTypeBadge?: boolean;
	/** Cap alternate-name chips before "+N" overflow (bar denser than panel). */
	maxAlternateNames?: number;
	maxCorpora?: number;
	maxIdChips?: number;
};

export type ProfileSummaryVariant = 'bar' | 'panel';

const PRIORITY_ID_SCHEMES: Array<{ scheme: string; label: string }> = [
	{ scheme: 'finra_crd', label: 'CRD' },
	{ scheme: 'sec_cik', label: 'CIK' },
	{ scheme: 'lei', label: 'LEI' },
	{ scheme: 'occ_charter', label: 'OCC' },
	{ scheme: 'ticker', label: 'Ticker' },
	{ scheme: 'tx_sos_file', label: 'TX SOS' },
	{ scheme: 'wikidata', label: 'WD' },
];

/** Pick priority identifier chips from a detail identifiers array. */
export function pickProfileSummaryIdChips(
	identifiers:
		| Array<{ scheme?: string | null; value?: string | null }>
		| null
		| undefined,
	opts?: { finraCrd?: string | null; max?: number },
): ProfileSummaryIdChip[] {
	const max = opts?.max ?? 6;
	const out: ProfileSummaryIdChip[] = [];
	const seen = new Set<string>();

	const push = (scheme: string, label: string, value: string) => {
		const v = String(value || '').trim();
		if (!v) return;
		const key = `${scheme}:${v}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push({ scheme, label, value: v });
	};

	const list = Array.isArray(identifiers) ? identifiers : [];
	for (const spec of PRIORITY_ID_SCHEMES) {
		if (out.length >= max) break;
		if (spec.scheme === 'finra_crd' && opts?.finraCrd) {
			push(spec.scheme, spec.label, opts.finraCrd);
			continue;
		}
		const hit = list.find((i) => String(i.scheme || '').toLowerCase() === spec.scheme);
		if (hit?.value) push(spec.scheme, spec.label, String(hit.value));
	}
	return out.slice(0, max);
}

function formatDateSpanText(startDate?: string | null, endDate?: string | null): string | null {
	const start = String(startDate || '').trim();
	const end = String(endDate || '').trim();
	if (!start && !end) return null;
	if (start && end) return `${start} → ${end}`;
	if (start) return `${start} → Present`;
	return `— → ${end}`;
}

function truncateList(items: string[], max: number): { shown: string[]; overflow: number } {
	const clean = items.map((s) => String(s || '').trim()).filter(Boolean);
	if (clean.length <= max) return { shown: clean, overflow: 0 };
	return { shown: clean.slice(0, max), overflow: clean.length - max };
}

export function ProfileSummaryContent({
	model,
	variant,
	className,
}: {
	model: ProfileSummaryModel;
	variant: ProfileSummaryVariant;
	className?: string;
}) {
	const isBar = variant === 'bar';
	const showType = model.showTypeBadge !== false;
	const maxAlts = model.maxAlternateNames ?? (isBar ? 4 : 3);
	const maxCorpora = model.maxCorpora ?? (isBar ? 4 : 2);
	const maxIds = model.maxIdChips ?? (isBar ? 6 : 3);

	const idChips = (model.idChips || []).slice(0, maxIds);
	const tags = (model.categoryTags || []).map(String).filter(Boolean);
	const alts = truncateList(model.alternateNames || [], maxAlts);
	const corpora = truncateList(model.corpora || [], maxCorpora);
	const loc = String(model.primaryLocation || '').trim();
	const dateNode =
		model.dateSpanNode ??
		(() => {
			const text = formatDateSpanText(model.startDate, model.endDate);
			return text ? <span className='p-psum__date'>{text}</span> : null;
		})();
	const counts = model.counts;
	const hasCounts =
		counts &&
		(counts.identifiers > 0 ||
			counts.locations > 0 ||
			counts.links > 0 ||
			counts.timelineEntries > 0);

	const hasIdentity =
		showType || Boolean(model.status) || tags.length > 0 || idChips.length > 0;
	const hasBody =
		hasIdentity ||
		Boolean(loc) ||
		Boolean(dateNode) ||
		Boolean(hasCounts) ||
		alts.shown.length > 0 ||
		corpora.shown.length > 0;
	if (!hasBody) return null;

	return (
		<div
			className={['p-psum', isBar ? 'p-psum--bar' : 'p-psum--panel', className]
				.filter(Boolean)
				.join(' ')}>
			{hasIdentity ?
				<div className='p-psum__identity'>
					{showType ?
						<span className='p-psum__type'>{model.typeLabel || model.profileType}</span>
					:	null}
					{model.status ?
						<span className={`p-psum__status p-psum__status--${String(model.status).toLowerCase()}`}>
							{model.status}
						</span>
					:	null}
					{tags.map((tag) => (
						<span key={tag} className='p-psum__tag'>
							{tag}
						</span>
					))}
					{idChips.map((chip) => (
						<span
							key={`${chip.scheme}:${chip.value}`}
							className='p-psum__id'
							title={`${chip.label} ${chip.value}`}>
							{chip.label} {chip.value}
						</span>
					))}
				</div>
			:	null}

			{(loc || dateNode) && (
				<div className='p-psum__place'>
					{loc ?
						<span className='p-psum__loc' title={loc}>
							{loc}
							{model.locationConfirmed ?
								<span className='p-psum__confirmed' title='Confirmed location'>
									confirmed
								</span>
							:	null}
						</span>
					:	null}
					{loc && dateNode ? <span className='p-psum__sep'> · </span> : null}
					{dateNode}
				</div>
			)}

			{hasCounts ?
				<div className='p-psum__counts' aria-label='Profile counts'>
					<span>IDs {counts!.identifiers}</span>
					<span>Links {counts!.links}</span>
					<span>Locs {counts!.locations}</span>
					<span>TL {counts!.timelineEntries.toLocaleString()}</span>
				</div>
			:	null}

			{alts.shown.length > 0 ?
				<div className='p-psum__alts' title={(model.alternateNames || []).join(' · ')}>
					{alts.shown.join(' · ')}
					{alts.overflow > 0 ? ` · +${alts.overflow}` : ''}
				</div>
			:	null}

			{corpora.shown.length > 0 ?
				<div className='p-psum__corpora' aria-label='Corpora'>
					{corpora.shown.map((c) => (
						<span key={c} className='p-psum__corpus'>
							{c}
						</span>
					))}
					{corpora.overflow > 0 ?
						<span className='p-psum__corpus p-psum__corpus--more'>+{corpora.overflow}</span>
					:	null}
				</div>
			:	null}
		</div>
	);
}
