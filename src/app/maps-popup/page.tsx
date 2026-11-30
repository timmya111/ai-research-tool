import type { Metadata } from 'next';
import { Suspense } from 'react';
import { headers } from 'next/headers';
import MapsPopupClient from '@/components/MapsPopupClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Google Maps',
};

export default async function MapsPopupPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='mx-auto max-w-xl p-6 font-sans'>
				<h1 className='text-2xl font-semibold'>Google Maps</h1>
				<p className='mt-2 opacity-80'>
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return (
		<Suspense
			fallback={
				<main className='flex min-h-dvh items-center justify-center bg-[var(--app-bg)] text-sm text-[var(--app-fg)]'>
					Loading map…
				</main>
			}>
			<MapsPopupClient />
		</Suspense>
	);
}
