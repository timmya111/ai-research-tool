import type { Metadata } from 'next';
import { Suspense } from 'react';
import { headers } from 'next/headers';
import ImagePopupClient from '@/components/ImagePopupClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Image',
};

export default async function ImagePopupPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='localhost-guard'>
				<h1 className='localhost-guard__title'>Image</h1>
				<p className='localhost-guard__text'>
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return (
		<Suspense
			fallback={
				<main className='image-popup-fallback'>
					Loading image…
				</main>
			}>
			<ImagePopupClient />
		</Suspense>
	);
}
