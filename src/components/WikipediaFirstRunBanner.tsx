'use client';

import { useCallback, useEffect, useState } from 'react';
import { TOP_CHROME_BTN } from '@/lib/research/uiTheme';

/**
 * Soft prompt when no Wikipedia ZIM is present and the user has not dismissed
 * the /data first-run banner. Does not start a download.
 */
export default function WikipediaFirstRunBanner() {
	const [show, setShow] = useState(false);
	const [busy, setBusy] = useState(false);

	const refresh = useCallback(async () => {
		try {
			const res = await fetch('/api/data/plumbing', { cache: 'no-store' });
			const json = (await res.json()) as {
				ok?: boolean;
				wikipedia?: { anyZimPresent?: boolean; promptDismissed?: boolean };
			};
			if (!res.ok || !json.ok) return;
			setShow(Boolean(!json.wikipedia?.anyZimPresent && !json.wikipedia?.promptDismissed));
		} catch {
			/* ignore — banner is optional */
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const dismiss = useCallback(async () => {
		setBusy(true);
		try {
			await fetch('/api/data/plumbing', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ wikipediaPromptDismissed: true }),
			});
			setShow(false);
		} finally {
			setBusy(false);
		}
	}, []);

	if (!show) return null;

	return (
		<div className='data-banner' role='status' style={{ margin: '0.5rem 0 0.75rem' }}>
			<span>
				Offline Wikipedia is not set up yet. Open{' '}
				<a href='/data#wikipedia'>Data → Wikipedia</a> to pick a ZIM size (mini recommended).
				Nothing downloads until you click Start.
			</span>
			<span className='data-actions'>
				<a href='/data#wikipedia'>Open Data</a>
				<button
					type='button'
					className={TOP_CHROME_BTN}
					disabled={busy}
					onClick={() => void dismiss()}
				>
					Dismiss
				</button>
			</span>
		</div>
	);
}
