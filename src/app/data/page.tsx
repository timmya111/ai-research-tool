import type { Metadata } from 'next';
import { headers } from 'next/headers';
import DataPlumbingClient from '@/components/DataPlumbingClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Data · AI Research Tool',
};

export default async function DataPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='localhost-guard'>
				<h1 className='localhost-guard__title'>Data plumbing</h1>
				<p className='localhost-guard__text'>
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return <DataPlumbingClient />;
}
