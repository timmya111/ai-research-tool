'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type Coord = { lat: number; lon: number };

function parseCoordQuery(query: string): Coord | null {
	const coord = query.match(/^([+-]?\d{1,3}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)$/);
	if (!coord) return null;
	const lat = Number(coord[1]);
	const lon = Number(coord[2]);
	if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
	return { lat, lon };
}

function osmEmbedUrl(lat: number, lon: number, zoomDelta = 0.35): string {
	const south = lat - zoomDelta;
	const north = lat + zoomDelta;
	const west = lon - zoomDelta;
	const east = lon + zoomDelta;
	const params = new URLSearchParams({
		bbox: `${west},${south},${east},${north}`,
		layer: 'mapnik',
		marker: `${lat},${lon}`,
	});
	return `https://www.openstreetmap.org/export/embed.html?${params.toString()}`;
}

/**
 * Same-origin Maps popup shell. Stays on localhost so the named window can be
 * reused; Google Maps pages set Cross-Origin-Opener-Policy and break named-window
 * reuse when opened directly.
 *
 * Google’s legacy `output=embed` iframe URL now 404s / blocks framing, so the
 * embedded view uses OpenStreetMap. The header “Map” control navigates this
 * same popup window to Google Maps (no extra tab).
 */
export default function MapsPopupClient() {
	const searchParams = useSearchParams();
	const query = String(searchParams.get('q') || '').trim();
	const engine = String(searchParams.get('engine') || '').trim().toLowerCase();
	const parsed = useMemo(() => (query ? parseCoordQuery(query) : null), [query]);
	const [resolved, setResolved] = useState<Coord | null>(parsed);
	const [geocodeError, setGeocodeError] = useState<string | null>(null);
	const [geocoding, setGeocoding] = useState(false);

	const fullMapsUrl = useMemo(() => {
		if (!query) return null;
		if (parsed) {
			return `https://www.google.com/maps/place/${parsed.lat},${parsed.lon}/@${parsed.lat},${parsed.lon},9z`;
		}
		return `https://www.google.com/maps?q=${encodeURIComponent(query)}&z=9`;
	}, [query, parsed]);

	// Deed parcels: same-origin popup shell (named-window reuse like AI Chat), then
	// navigate this window to Google Maps so the actual plot/parcel can render.
	useEffect(() => {
		if (engine !== 'google' || !fullMapsUrl) return;
		window.location.replace(fullMapsUrl);
	}, [engine, fullMapsUrl]);

	useEffect(() => {
		if (engine === 'google') return;
		setResolved(parsed);
		setGeocodeError(null);
		if (!query || parsed) return;

		const ac = new AbortController();
		setGeocoding(true);

		/** Nominatim often fails on "Company, 123 Street…" and "…, Suite N, …" — try stripped variants. */
		const geocodeCandidates = (q: string): string[] => {
			const out: string[] = [];
			const push = (s: string) => {
				const cleaned = s.replace(/\s+/g, ' ').trim();
				if (cleaned && !out.includes(cleaned)) out.push(cleaned);
			};
			const stripUnit = (s: string) =>
				s
					.replace(/\b(?:suite|ste|unit|apt|apartment|#)\s*[A-Za-z0-9-]+\b/gi, ' ')
					.replace(/\s+,/g, ',')
					.replace(/,\s*,+/g, ',')
					.replace(/\s+/g, ' ')
					.trim()
					.replace(/^,|,$/g, '')
					.trim();
			const streetWord =
				/(st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|way|pkwy|parkway|hwy|highway|ct|court|pl|place|cir|circle|ter|terrace|trl|trail|loop|pass)\b/i;
			push(q);
			push(stripUnit(q));
			// Drop leading name before first street number.
			const fromNumber = q.match(/\b\d{1,6}[A-Za-z]?\b.*$/);
			if (fromNumber) {
				push(fromNumber[0]);
				push(stripUnit(fromNumber[0]));
			}
			// First comma-segment that looks like a street, plus rest.
			const parts = q.split(',').map((part) => part.trim()).filter(Boolean);
			const streetIdx = parts.findIndex(
				(part) => /\b\d{1,6}[A-Za-z]?\b/.test(part) && streetWord.test(part),
			);
			if (streetIdx >= 0) {
				const fromStreet = parts.slice(streetIdx).join(', ');
				push(fromStreet);
				push(stripUnit(fromStreet));
			}
			return out;
		};

		void (async () => {
			try {
				for (const candidate of geocodeCandidates(query)) {
					if (ac.signal.aborted) return;
					const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(candidate)}`;
					const res = await fetch(url, {
						signal: ac.signal,
						headers: { Accept: 'application/json' },
					});
					if (!res.ok) throw new Error(`geocode HTTP ${res.status}`);
					const data = (await res.json()) as Array<{ lat?: string; lon?: string }>;
					const hit = data?.[0];
					const lat = Number(hit?.lat);
					const lon = Number(hit?.lon);
					if (Number.isFinite(lat) && Number.isFinite(lon)) {
						setResolved({ lat, lon });
						setGeocodeError(null);
						return;
					}
				}
				setGeocodeError('No map match for that place.');
				setResolved(null);
			} catch (err: unknown) {
				if (ac.signal.aborted) return;
				setGeocodeError(err instanceof Error ? err.message : 'Geocode failed');
				setResolved(null);
			} finally {
				if (!ac.signal.aborted) setGeocoding(false);
			}
		})();

		return () => ac.abort();
	}, [query, parsed, engine]);

	const embedUrl = useMemo(() => {
		if (!resolved) return null;
		return osmEmbedUrl(resolved.lat, resolved.lon);
	}, [resolved]);

	if (!query) {
		return (
			<main className='maps-popup-fallback'>
				<p className='maps-popup-fallback__text'>Missing place query. Close this window and open Maps from a profile again.</p>
			</main>
		);
	}

	if (engine === 'google') {
		return (
			<main className='maps-popup-fallback'>
				<p className='maps-popup-fallback__text'>Opening Google Maps…</p>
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
						className='maps-popup__open-link'
						title='Open Google Maps in this window'
						onClick={(event) => {
							// Stay in the maps-popup window (same as engine=google deed path).
							if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
							event.preventDefault();
							window.location.assign(fullMapsUrl);
						}}>
						Map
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
			:	<main className='maps-popup-fallback maps-popup-fallback--in-shell'>
					<p className='maps-popup-fallback__text'>
						{geocoding ? 'Locating place…'
						: geocodeError ?
							`${geocodeError} Use “Map” above.`
						:	'Map preview unavailable. Use “Map” above.'}
					</p>
				</main>
			}
		</div>
	);
}
