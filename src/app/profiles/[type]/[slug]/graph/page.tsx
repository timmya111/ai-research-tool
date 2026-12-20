import { headers } from 'next/headers';
import ChartStudioClient from '@/components/ChartStudioClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export default async function ProfileChartStudioPage({
	params,
}: {
	params: Promise<{ type: string; slug: string }>;
}) {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Chart &amp; Flow Studio</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> / LAN only.
				</p>
			</main>
		);
	}

	const { type, slug } = await params;
	const profileType = decodeURIComponent(String(type || '').trim());
	const slugPart = decodeURIComponent(String(slug || '').trim());

	return <ChartStudioClient profileType={profileType} slugPart={slugPart} />;
}
