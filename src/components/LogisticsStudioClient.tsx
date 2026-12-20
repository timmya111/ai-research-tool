'use client';

import Link from 'next/link';
import { useState } from 'react';

type Props = {
	profileType: string;
	slugPart: string;
	profileName?: string;
};

export default function LogisticsStudioClient({ profileType, slugPart, profileName }: Props) {
	const [mode, setMode] = useState<'verified_bol' | 'teardown_observed'>('verified_bol');
	const profileHref = `/profiles/${encodeURIComponent(profileType)}/${encodeURIComponent(slugPart)}`;
	const graphHref = `${profileHref}/graph`;
	const title = profileName || `${profileType}:${slugPart}`;

	return (
		<main className="logistics-studio">
			<header>
				<div className="logistics-studio__crumbs">
					<Link href="/profiles">Profiles</Link>
					<span>/</span>
					<Link href={profileHref}>{title}</Link>
					<span>/</span>
					<strong>Logistics</strong>
				</div>
				<p className="logistics-studio__sub">
					Layered flow projection (BOM → Tier-2/1 → Carrier/Port). Separate from Chart Studio. Filters
					below gate evidence class when series land.
				</p>
				<div className="logistics-studio__links">
					<Link href={profileHref}>← Profile</Link>
					<Link href={graphHref}>Chart Studio</Link>
				</div>
			</header>

			<section className="logistics-studio__filters" aria-label="Evidence filters">
				<button
					type="button"
					className={mode === 'verified_bol' ? 'on' : ''}
					onClick={() => setMode('verified_bol')}
				>
					verified_bol
				</button>
				<button
					type="button"
					className={mode === 'teardown_observed' ? 'on' : ''}
					onClick={() => setMode('teardown_observed')}
				>
					teardown_observed
				</button>
			</section>

			<section className="logistics-studio__empty">
				<p>
					No logistics series for <code>{title}</code> yet (mode <code>{mode}</code>).
				</p>
				<p>
					When bill-of-lading / teardown edges exist, this route will reuse the Chart Spec sankey
					renderer with the selected evidence filter.
				</p>
			</section>

			<style jsx>{`
				.logistics-studio {
					max-width: 960px;
					margin: 0 auto;
					padding: 1.25rem 1.5rem 3rem;
					color: #e5e5e5;
				}
				.logistics-studio__crumbs {
					display: flex;
					flex-wrap: wrap;
					gap: 0.4rem;
					font-size: 0.95rem;
				}
				.logistics-studio__crumbs a {
					color: #7dd3fc;
					text-decoration: none;
				}
				.logistics-studio__sub {
					color: #a3a3a3;
					font-size: 0.85rem;
					max-width: 40rem;
				}
				.logistics-studio__links {
					display: flex;
					gap: 1rem;
					font-size: 0.85rem;
					margin-bottom: 1rem;
				}
				.logistics-studio__links a {
					color: #a3a3a3;
				}
				.logistics-studio__filters {
					display: flex;
					gap: 0.5rem;
					margin-bottom: 1rem;
				}
				.logistics-studio__filters button {
					background: #171717;
					border: 1px solid #404040;
					color: #e5e5e5;
					border-radius: 999px;
					padding: 0.35rem 0.75rem;
					cursor: pointer;
					font-size: 0.8rem;
				}
				.logistics-studio__filters button.on {
					border-color: #38bdf8;
				}
				.logistics-studio__empty {
					border: 1px dashed #404040;
					border-radius: 12px;
					padding: 2rem;
					color: #a3a3a3;
					font-size: 0.9rem;
				}
				.logistics-studio__empty code {
					color: #d4d4d4;
				}
			`}</style>
		</main>
	);
}
