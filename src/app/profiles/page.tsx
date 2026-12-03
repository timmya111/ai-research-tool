import { headers } from 'next/headers';
import ProfilesClient from '@/components/ProfilesClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export default async function ProfilesPage() {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className="localhost-guard">
				<h1 className="localhost-guard__title">Entity Profiles &amp; Alignment</h1>
				<p className="localhost-guard__text">
					This page is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	return <ProfilesClient />;
}
