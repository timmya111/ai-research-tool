import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Suspense } from 'react';
import OkUnclaimedDeedsYearClient from '@/components/OkUnclaimedDeedsYearClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

type PageProps = {
	params: Promise<{ year: string }>;
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
	const { year } = await params;
	return {
		title: `OK Unclaimed Deeds ${year} · AI Research Tool`,
	};
}

export default async function OkUnclaimedDeedsYearPage({ params }: PageProps) {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Oklahoma Unclaimed Deeds</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> / LAN only.
				</p>
			</main>
		);
	}

	const { year: yearRaw } = await params;
	const year = Math.trunc(Number(yearRaw));
	if (!Number.isFinite(year) || year < 1990 || year > 2100) {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Invalid year</h1>
				<p className="localhost-guard__text">
					Expected a tax-resale year like <code>2026</code>.
				</p>
			</main>
		);
	}

	return (
		<Suspense
			fallback={
				<main className="okud-main panel-bg">
					<p className="okud-empty">Loading {year} listings…</p>
				</main>
			}
		>
			<OkUnclaimedDeedsYearClient year={year} />
		</Suspense>
	);
}
