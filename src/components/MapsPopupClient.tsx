'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * Same-origin Maps popup shell. Stays on localhost so the named window can be
 * reused; Google Maps pages set Cross-Origin-Opener-Policy and break named-window
 * reuse when opened directly.
 */
export default function MapsPopupClient() {
	const searchParams = useSearchParams();
	const query = String(searchParams.get('q') || '').trim();

	const fullMapsUrl = useMemo(() => {
		if (!query) return null;
		const coord = query.match(/^([+-]?\d{1,2}\.\d+)\s*,\s*([+-]?\d{1,3}\.\d+)$/);
		if (coord) {
			const lat = Number(coord[1]);
			const lon = Number(coord[2]);
			// Pin + explicit zoom (q=&z= often ignored).
			return `https://www.google.com/maps/place/${lat},${lon}/@${lat},${lon},9z`;
		}
		return `https://www.google.com/maps?q=${encodeURIComponent(query)}&z=9`;
	}, [query]);

	const embedUrl = useMemo(() => {
		if (!query) return null;
		// Embeddable map view (no API key). Full web-app search URL is linked above.
		return `https://maps.google.com/maps?q=${encodeURIComponent(query)}&z=9&output=embed`;
	}, [query]);

	if (!query) {
		return (
			<main className='flex min-h-dvh items-center justify-center bg-[var(--app-bg)] p-6 text-sm text-[var(--app-fg)]'>
				<p className='opacity-80'>Missing place query. Close this window and open Maps from a profile again.</p>
			</main>
		);
	}

	return (
		<div className='flex h-dvh flex-col overflow-hidden bg-[var(--app-bg)] text-[var(--app-fg)]'>
			<header className='flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--app-border)] px-3 py-2 text-xs'>
				<div className='min-w-0 truncate font-semibold' title={query}>
					🗺️ {query}
				</div>
				{fullMapsUrl ?
					<a
						href={fullMapsUrl}
						target='_blank'
						rel='noopener noreferrer'
						className='shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 font-semibold text-sky-800 hover:bg-sky-500/25 dark:text-sky-200'>
						Open full Google Maps ↗
					</a>
				:	null}
			</header>
			{embedUrl ?
				<iframe
					key={embedUrl}
					title={`Map: ${query}`}
					src={embedUrl}
					className='min-h-0 w-full flex-1 border-0'
					loading='eager'
					referrerPolicy='no-referrer-when-downgrade'
				/>
			:	null}
		</div>
	);
}
