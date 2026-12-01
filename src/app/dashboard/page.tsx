import type { Metadata } from 'next';
import { headers } from 'next/headers';
import ArchitectureDashboard from '@/components/ArchitectureDashboard';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Dashboard · AI Research Tool',
};

export default async function DashboardPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='mx-auto max-w-xl p-6 font-sans'>
				<h1 className='text-2xl font-semibold'>App Dashboard</h1>
				<p className='mt-2 opacity-80'>
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return <ArchitectureDashboard />;
}
