import type { Metadata } from 'next';
import { Suspense } from 'react';
import { headers } from 'next/headers';
import LandMapClient from '@/components/LandMapClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Land outline map',
};

export default async function LandMapPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='localhost-guard'>
				<h1 className='localhost-guard__title'>Land outline map</h1>
				<p className='localhost-guard__text'>
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return (
		<Suspense
			fallback={
				<main className='maps-popup-fallback'>
					Loading land map…
				</main>
			}>
			<LandMapClient />
		</Suspense>
	);
}
