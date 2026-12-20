'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import OllamaStatusBar from '@/components/OllamaStatusBar';
import { CONTROL_INPUT, PANEL_BG, TOP_CHROME_BTN, TOP_CHROME_ICON_BTN } from '@/lib/research/uiTheme';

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

type RepeatOwner = {
	recordOwnerRaw: string;
	years: number[];
	counties: string[];
	listingCount: number;
};

type HubPayload = {
	ok: boolean;
	error?: string;
	hubSlug?: string;
	statute?: string;
	jurisdiction?: string;
	countyCount?: number;
	years?: YearMeta[];
	crossYearRepeats?: RepeatOwner[];
};

function money(n: number | null | undefined): string {
	if (n == null || !Number.isFinite(n) || n === 0) return '—';
	return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

function statusBadgeClass(status: string): string {
	if (status === 'open_claim_window') return 'okud-badge okud-badge--open';
	if (status === 'escheated') return 'okud-badge okud-badge--closed';
	return 'okud-badge okud-badge--partial';
}

function statusLabel(status: string): string {
	if (status === 'open_claim_window') return 'Open';
	if (status === 'escheated') return 'Closed / Escheated';
	if (status === 'partial_ingest') return 'Partial ingest';
	return status;
}

export default function OkUnclaimedDeedsHubClient() {
	const [data, setData] = useState<HubPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetch('/api/ok-unclaimed-deeds', { cache: 'no-store' });
			const json = (await res.json()) as HubPayload;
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

	return (
		<div className={`okud-page ${PANEL_BG}`}>
			<main className="okud-main">
				<header className="okud-header">
					<div className="okud-header__row">
						<Link href="/profiles" className={TOP_CHROME_BTN}>
							← Profiles
						</Link>
						<button type="button" className={TOP_CHROME_ICON_BTN} onClick={() => void load()} title="Refresh">
							↻
						</button>
						<h1 className="okud-header__title">Oklahoma Unclaimed Deeds &amp; Excess Resale Funds</h1>
					</div>
					<p className="okud-header__sub">
						County Treasurer excess proceeds from the annual June tax resale. Claim window is one year under{' '}
						<strong>{data?.statute || '68 O.S. § 3131'}</strong>; unclaimed funds credit to the County Resale
						Property Fund. Assignments signed on or after the resale start date are invalid.
					</p>
					<div className="okud-id-row">
						<span className="okud-badge">{data?.hubSlug || 'dataset:ok-unclaimed-deeds'}</span>
						<span className="okud-badge">{data?.jurisdiction || 'US-OK'} · {data?.countyCount || 77} counties</span>
						<span className="okud-badge">{data?.statute || '68 O.S. § 3131'}</span>
					</div>
				</header>

				<div className="data-status-wrap">
					<OllamaStatusBar />
				</div>

				{error ? <p className="okud-error">{error}</p> : null}

				<section className="okud-callout" aria-label="Statutory anchor">
					<h2 className="okud-callout__title">Statutory anchor · 68 O.S. § 3131</h2>
					<ul className="okud-callout__list">
						<li>
							<strong>Claim window:</strong> 1 year from the annual June tax resale date; unclaimed excess
							credits to the County Resale Property Fund.
						</li>
						<li>
							<strong>Tax Commission hold:</strong> County notifies the Oklahoma Tax Commission within 30 days;
							OTC has 60 days to report unpaid state tax debt (~90-day settlement lag before net excess is
							finalized).
						</li>
						<li>
							<strong>Assignment rule:</strong> Assignments signed on or after the resale start date are
							invalid.
						</li>
						<li>
							<strong>Primary sources:</strong> County Treasurer June Resale excess PDFs (
							<code>oktaxrolls.com</code>), Open Records requests, and <code>OKCountyRecords.com</code>.
						</li>
					</ul>
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">Year-by-year summary</h2>
						<p className="okud-section__hint">
							{loading ? 'Loading…' : `${data?.years?.length || 0} year shell(s)`}
						</p>
					</div>
					{!loading && (!data?.years || data.years.length === 0) ? (
						<p className="okud-empty">No year shells yet. Sidecar DB will seed 2024–2026 on first API hit.</p>
					) : (
						<div className="okud-table-wrap">
							<table className="okud-table">
								<thead>
									<tr>
										<th>Year</th>
										<th>Sale window</th>
										<th>Counties</th>
										<th>Listings</th>
										<th>Total excess</th>
										<th>Status / escheat</th>
									</tr>
								</thead>
								<tbody>
									{(data?.years || []).map((y) => (
										<tr key={y.year}>
											<td>
												<Link href={`/profiles/ok-unclaimed-deeds/${y.year}`}>{y.year}</Link>
											</td>
											<td>{y.saleDate ? `June ${y.year}` : '—'}</td>
											<td>{y.countiesIngested || '—'}</td>
											<td>{y.listingCount || '—'}</td>
											<td>{money(y.totalExcessUsd)}</td>
											<td>
												<span className={statusBadgeClass(y.status)}>{statusLabel(y.status)}</span>
												{y.claimDeadline ? (
													<span className="okud-muted"> · expires {y.claimDeadline}</span>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">Cross-year repeat owners</h2>
						<p className="okud-section__hint">LLCs, trusts, or individuals across multiple resale years/counties</p>
					</div>
					{(data?.crossYearRepeats || []).length === 0 ? (
						<p className="okud-empty">
							No repeat owners yet — appears after PDF ingest populates listings across years.
						</p>
					) : (
						<div className="okud-table-wrap">
							<table className="okud-table">
								<thead>
									<tr>
										<th>Record owner</th>
										<th>Years</th>
										<th>Counties</th>
										<th>Listings</th>
									</tr>
								</thead>
								<tbody>
									{(data?.crossYearRepeats || []).map((r) => (
										<tr key={r.recordOwnerRaw}>
											<td>{r.recordOwnerRaw}</td>
											<td>{r.years.join(', ')}</td>
											<td>{r.counties.join(', ')}</td>
											<td>{r.listingCount}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>

				<section className="okud-section">
					<div className="okud-section__header">
						<h2 className="okud-section__title">Ready for ingest</h2>
					</div>
					<p className="okud-empty">
						Listings live in sidecar <code>.data/profiles/ok_unclaimed_deeds.sqlite</code>. Rows stay off the
						main profiles graph until promoted via <code>linked_profile_slug</code>. Drop county excess PDFs
						next, then run the ingest script to fill year tables.
					</p>
					<label className="okud-muted" style={{ display: 'block', marginTop: '0.5rem', fontSize: '0.8rem' }}>
						Filter hint for year pages:{' '}
						<code className={CONTROL_INPUT} style={{ display: 'inline', padding: '0.1rem 0.35rem' }}>
							/profiles/ok-unclaimed-deeds/2026?county=bryan
						</code>
					</label>
				</section>
			</main>
		</div>
	);
}
