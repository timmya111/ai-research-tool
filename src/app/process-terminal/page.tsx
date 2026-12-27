import type { Metadata } from 'next';
import { headers } from 'next/headers';
import ProcessTerminalClient from '@/components/ProcessTerminalClient';
import { isLocalResearchHost } from '@/lib/research/guard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
	title: 'Process Terminal',
};

type ProcessTerminalPageProps = {
	searchParams?: Promise<{ popup?: string | string[] }>;
};

export default async function ProcessTerminalPage({ searchParams }: ProcessTerminalPageProps) {
	const h = await headers();
	const host = h.get('x-forwarded-host') || h.get('host');
	if (!isLocalResearchHost(host) && process.env.ALLOW_LOCAL_AI !== '1') {
		return (
			<main className='localhost-guard'>
				<h1 className='localhost-guard__title'>Process Terminal</h1>
				<p className='localhost-guard__text'>
					This app is available on <code>localhost</code> only.
				</p>
			</main>
		);
	}

	const sp = searchParams ? await searchParams : {};
	const popupRaw = sp.popup;
	const popupFlag = Array.isArray(popupRaw) ? popupRaw[0] : popupRaw;
	const isPopup = popupFlag === '1' || popupFlag === 'true';

	return <ProcessTerminalClient variant={isPopup ? 'popup' : 'page'} />;
}
