import { headers } from 'next/headers';
import PipelineTelemetryClient from '@/components/PipelineTelemetryClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export default async function PipelineTelemetryPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Pipeline &amp; Model Telemetry</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> / LAN only.
				</p>
			</main>
		);
	}

	return <PipelineTelemetryClient />;
}
