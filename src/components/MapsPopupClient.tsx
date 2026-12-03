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
			<main className='maps-popup-fallback'>
				<p className='maps-popup-fallback__text'>Missing place query. Close this window and open Maps from a profile again.</p>
			</main>
		);
	}

	return (
		<div className='maps-popup'>
			<header className='maps-popup__header'>
				<div className='maps-popup__query' title={query}>
					🗺️ {query}
				</div>
				{fullMapsUrl ?
					<a
						href={fullMapsUrl}
						target='_blank'
						rel='noopener noreferrer'
						className='maps-popup__open-link'>
						Open full Google Maps ↗
					</a>
				:	null}
			</header>
			{embedUrl ?
				<iframe
					key={embedUrl}
					title={`Map: ${query}`}
					src={embedUrl}
					className='maps-popup__frame'
					loading='eager'
					referrerPolicy='no-referrer-when-downgrade'
				/>
			:	null}
		</div>
	);
}
