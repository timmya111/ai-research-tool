import { headers } from 'next/headers';
import LogisticsStudioClient from '@/components/LogisticsStudioClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export default async function ProfileLogisticsPage({
	params,
}: {
	params: Promise<{ type: string; slug: string }>;
}) {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Logistics</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> / LAN only.
				</p>
			</main>
		);
	}

	const { type, slug } = await params;
	return (
		<LogisticsStudioClient
			profileType={decodeURIComponent(String(type || '').trim())}
			slugPart={decodeURIComponent(String(slug || '').trim())}
		/>
	);
}
