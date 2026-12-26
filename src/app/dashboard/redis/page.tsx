import type { Metadata } from 'next';
import { headers } from 'next/headers';
import RedisBrowser from '@/components/RedisBrowser';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Redis · FINRA/SEC CRD cache · AI Research Tool',
};

export default async function RedisDashboardPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='localhost-guard'>
				<h1 className='localhost-guard__title'>Redis CRD cache</h1>
				<p className='localhost-guard__text'>
					This page is available on <code>localhost</code> / LAN research hosts only.
				</p>
			</main>
		);
	}

	return <RedisBrowser />;
}
