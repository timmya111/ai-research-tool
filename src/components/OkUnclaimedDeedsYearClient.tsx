'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import {
	CONTROL_BTN,
	CONTROL_INPUT,
	PANEL_BG,
	TOP_CHROME_BTN,
	TOP_CHROME_ICON_BTN,
} from '@/lib/research/uiTheme';

type YearMeta = {
	year: number;
	saleDate: string | null;
	claimDeadline: string | null;
	status: string;
	countiesIngested: number;
	listingCount: number;
	totalExcessUsd: number;
	paidUsd: number;
	remainingOpenUsd: number;
	notes: string | null;
};

type Listing = {
	id: string;
	year: number;
	county: string;
	parcelId: string | null;
	taxId: string | null;
	recordOwnerRaw: string;
	entityType: string;
	linkedProfileSlug: string | null;
	situsAddress: string | null;
	mailingAddress: string | null;
	resaleDate: string | null;
	claimDeadline: string | null;
	excessAmount: number | null;
	paidAmount: number | null;
	paidDate: string | null;
	status: string;
	sourceDocument: string | null;
	sourceUrl: string | null;
};

type Provenance = {
	id: string;
	year: number;
	county: string;
	sourceDocument: string | null;
	sourceUrl: string | null;
	ingestedAt: string | null;
	updateMode: string | null;
	notes: string | null;
};

type YearPayload = {
	ok: boolean;
	error?: string;
	year?: YearMeta;
	listings?: Listing[];
	total?: number;
	limit?: number;
	offset?: number;
	counties?: string[];
	provenance?: Provenance[];
};

const STATUS_OPTIONS = [
	{ value: '', label: 'All statuses' },
	{ value: 'open', label: 'open' },
	{ value: 'paid_out', label: 'paid_out' },
	{ value: 'otc_offset', label: 'otc_offset' },
	{ value: 'escheated', label: 'escheated' },
	{ value: 'needs_verification', label: 'needs_verification' },
];

const ENTITY_OPTIONS = [
	{ value: '', label: 'All entity types' },
	{ value: 'person', label: 'person' },
	{ value: 'llc_corp', label: 'llc_corp' },
	{ value: 'estate_trust', label: 'estate_trust' },
	{ value: 'unknown', label: 'unknown' },
];

const PAGE_SIZE = 100;

function money(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n)) return '—';
	return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

function statusBadgeClass(status: string): string {
	if (status === 'open_claim_window' || status === 'open') return 'okud-badge okud-badge--open';
	if (status === 'escheated' || status === 'paid_out') return 'okud-badge okud-badge--closed';
	return 'okud-badge okud-badge--partial';
}

function profileHref(slug: string): string {
	const s = slug.trim();
	if (s.includes(':')) {
		const [type, ...rest] = s.split(':');
		return `/profiles/${encodeURIComponent(type)}/${encodeURIComponent(rest.join(':'))}`;
	}
	return `/profiles/${encodeURIComponent(s)}`;
}

export default function OkUnclaimedDeedsYearClient({ year }: { year: number }) {
	const router = useRouter();
	const pathname = usePathname();
	const searchParams = useSearchParams();

	const county = searchParams.get('county') || '';
	const status = searchParams.get('status') || '';
	const entityType = searchParams.get('entityType') || '';
	const q = searchParams.get('q') || '';
	const offset = Math.max(0, Number(searchParams.get('offset') || 0));

	const [data, setData] = useState<YearPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [qDraft, setQDraft] = useState(q);

	useEffect(() => {
		setQDraft(q);
	}, [q]);

	const setFilter = useCallback(
		(patch: Record<string, string | null>) => {
			const next = new URLSearchParams(searchParams.toString());
			for (const [k, v] of Object.entries(patch)) {
				if (v == null || v === '') next.delete(k);
				else next.set(k, v);
			}
			if (!('offset' in patch)) next.delete('offset');
			const qs = next.toString();
			router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
		},
		[pathname, router, searchParams],
	);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const params = new URLSearchParams();
			if (county) params.set('county', county);
			if (status) params.set('status', status);
			if (entityType) params.set('entityType', entityType);
			if (q) params.set('q', q);
			params.set('limit', String(PAGE_SIZE));
			params.set('offset', String(offset));
			const res = await fetch(`/api/ok-unclaimed-deeds/${year}?${params}`, { cache: 'no-store' });
			const json = (await res.json()) as YearPayload;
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
	}, [year, county, status, entityType, q, offset]);

	useEffect(() => {
		void load();
	}, [load]);

	const meta = data?.year;
	const total = data?.total || 0;
	const pageEnd = Math.min(offset + PAGE_SIZE, total);

	const countyOptions = useMemo(() => {
		const fromData = data?.counties || [];
		const set = new Set(fromData.map((c) => c));
		if (county && !set.has(county)) set.add(county);
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [data?.counties, county]);

	return (
		<div className={`okud-page ${PANEL_BG}`}>
			<main className="okud-main">
				<header className="okud-header">
					<div className="okud-header__row">
						<Link href="/profiles/ok-unclaimed-deeds" className={TOP_CHROME_BTN}>
							← Hub
						</Link>
						<button type="button" className={TOP_CHROME_ICON_BTN} onClick={() => void load()} title="Refresh">
							↻
						</button>
						<h1 className="okud-header__title">Oklahoma Unclaimed Deeds — {year} Tax Resale</h1>
					</div>
					{meta?.notes ? <p className="okud-header__sub">{meta.notes}</p> : null}
					<div className="okud-id-row">
						{meta?.saleDate ? <span className="okud-badge">sale_date · {meta.saleDate}</span> : null}
						{meta?.claimDeadline ? (
							<span className="okud-badge">claim_deadline · {meta.claimDeadline}</span>
						) : null}
						{meta?.status ? (
							<span className={statusBadgeClass(meta.status)}>{meta.status}</span>
						) : null}
					</div>
				</header>

				<div className="data-status-wrap">
					<OllamaStatusBar />
				</div>

				{error ? <p className="okud-error">{error}</p> : null}

				<section className="okud-section" aria-label="Year KPIs">
					<div className="okud-kpi-strip">
						<div className="okud-kpi">
							<p className="okud-kpi__label">Total listings</p>
							<p className="okud-kpi__value">{meta?.listingCount ?? '—'}</p>
						</div>
						<div className="okud-kpi">
							<p className="okud-kpi__label">Total unclaimed</p>
							<p className="okud-kpi__value">{money(meta?.totalExcessUsd)}</p>
						</div>
						<div className="okud-kpi">
							<p className="okud-kpi__label">Claimed / paid</p>
							<p className="okud-kpi__value">{money(meta?.paidUsd)}</p>
						</div>
						<div className="okud-kpi">
							<p className="okud-kpi__label">Remaining open</p>
							<p className="okud-kpi__value">{money(meta?.remainingOpenUsd)}</p>
						</div>
						<div className="okud-kpi">
							<p className="okud-kpi__label">Counties ingested</p>
							<p className="okud-kpi__value">{meta?.countiesIngested ?? '—'}</p>
						</div>
					</div>
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">Filter &amp; search</h2>
						<p className="okud-section__hint">{loading ? 'Loading…' : `${total} matching`}</p>
					</div>
					<div className="okud-filters">
						<select
							className={CONTROL_INPUT}
							value={county}
							onChange={(e) => setFilter({ county: e.target.value || null })}
							aria-label="County"
						>
							<option value="">All counties</option>
							{countyOptions.map((c) => (
								<option key={c} value={c}>
									{c}
								</option>
							))}
						</select>
						<select
							className={CONTROL_INPUT}
							value={status}
							onChange={(e) => setFilter({ status: e.target.value || null })}
							aria-label="Status"
						>
							{STATUS_OPTIONS.map((o) => (
								<option key={o.value || 'all'} value={o.value}>
									{o.label}
								</option>
							))}
						</select>
						<select
							className={CONTROL_INPUT}
							value={entityType}
							onChange={(e) => setFilter({ entityType: e.target.value || null })}
							aria-label="Entity type"
						>
							{ENTITY_OPTIONS.map((o) => (
								<option key={o.value || 'all'} value={o.value}>
									{o.label}
								</option>
							))}
						</select>
						<input
							type="search"
							className={CONTROL_INPUT}
							placeholder="Owner, parcel, address…"
							value={qDraft}
							onChange={(e) => setQDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === 'Enter') setFilter({ q: qDraft.trim() || null });
							}}
							aria-label="Text search"
						/>
						<button type="button" className={CONTROL_BTN} onClick={() => setFilter({ q: qDraft.trim() || null })}>
							Search
						</button>
						{(county || status || entityType || q) && (
							<button
								type="button"
								className={CONTROL_BTN}
								onClick={() =>
									setFilter({ county: null, status: null, entityType: null, q: null, offset: null })
								}
							>
								Clear
							</button>
						)}
					</div>
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">Master listings</h2>
						<p className="okud-section__hint">
							Linked names open existing person:/firm: profiles; unlinked rows stay raw until promoted.
						</p>
					</div>
					{(data?.listings || []).length === 0 ? (
						<p className="okud-empty">
							No listings for {year}
							{county ? ` · ${county}` : ''}. Shell year is ready — ingest county excess PDFs next.
						</p>
					) : (
						<>
							<div className="okud-table-wrap">
								<table className="okud-table">
									<thead>
										<tr>
											<th>Record owner</th>
											<th>County</th>
											<th>Parcel / tax ID</th>
											<th>Situs / mailing</th>
											<th>Sale date</th>
											<th>Excess</th>
											<th>Paid</th>
											<th>Status</th>
											<th>Source</th>
										</tr>
									</thead>
									<tbody>
										{(data?.listings || []).map((row) => (
											<tr key={row.id}>
												<td>
													{row.linkedProfileSlug ? (
														<Link href={profileHref(row.linkedProfileSlug)}>{row.recordOwnerRaw}</Link>
													) : (
														row.recordOwnerRaw
													)}
													{row.entityType && row.entityType !== 'unknown' ? (
														<span className="okud-muted"> · {row.entityType}</span>
													) : null}
												</td>
												<td>{row.county}</td>
												<td>
													{row.parcelId || row.taxId || '—'}
													{row.parcelId && row.taxId ? (
														<span className="okud-muted">
															<br />
															{row.taxId}
														</span>
													) : null}
												</td>
												<td>
													{row.situsAddress || row.mailingAddress || '—'}
													{row.situsAddress && row.mailingAddress ? (
														<span className="okud-muted">
															<br />
															mail: {row.mailingAddress}
														</span>
													) : null}
												</td>
												<td>{row.resaleDate || '—'}</td>
												<td>{money(row.excessAmount)}</td>
												<td>
													{row.paidAmount != null ? money(row.paidAmount) : '—'}
													{row.paidDate ? (
														<span className="okud-muted">
															<br />
															{row.paidDate}
														</span>
													) : null}
												</td>
												<td>
													<span className={statusBadgeClass(row.status)}>{row.status}</span>
												</td>
												<td>
													{row.sourceUrl && row.sourceDocument ? (
														<a href={row.sourceUrl} target="_blank" rel="noreferrer">
															{row.sourceDocument}
														</a>
													) : (
														row.sourceDocument || '—'
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
							{total > PAGE_SIZE ? (
								<div className="okud-pager">
									<span>
										{offset + 1}–{pageEnd} of {total}
									</span>
									<button
										type="button"
										className={CONTROL_BTN}
										disabled={offset <= 0}
										onClick={() => setFilter({ offset: String(Math.max(0, offset - PAGE_SIZE)) })}
									>
										Prev
									</button>
									<button
										type="button"
										className={CONTROL_BTN}
										disabled={offset + PAGE_SIZE >= total}
										onClick={() => setFilter({ offset: String(offset + PAGE_SIZE) })}
									>
										Next
									</button>
								</div>
							) : null}
						</>
					)}
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">County ingestion &amp; provenance</h2>
						<p className="okud-section__hint">Source PDFs / Open Records ledger for this resale cycle</p>
					</div>
					{(data?.provenance || []).length === 0 ? (
						<p className="okud-empty">No county provenance rows yet for {year}.</p>
					) : (
						<div className="okud-table-wrap">
							<table className="okud-table">
								<thead>
									<tr>
										<th>County</th>
										<th>Source document</th>
										<th>Ingested</th>
										<th>Update mode</th>
										<th>Notes</th>
									</tr>
								</thead>
								<tbody>
									{(data?.provenance || []).map((p) => (
										<tr key={p.id}>
											<td>{p.county}</td>
											<td>
												{p.sourceUrl && p.sourceDocument ? (
													<a href={p.sourceUrl} target="_blank" rel="noreferrer">
														{p.sourceDocument}
													</a>
												) : (
													p.sourceDocument || '—'
												)}
											</td>
											<td>{p.ingestedAt || '—'}</td>
											<td>{p.updateMode || '—'}</td>
											<td>{p.notes || '—'}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>
			</main>
		</div>
	);
}
