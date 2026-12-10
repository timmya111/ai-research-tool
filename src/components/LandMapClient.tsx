'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

type LayerSpec = {
	url: string;
	label: string;
	color: string;
};

const DEFAULT_COLORS = ['#0d9488', '#7c3aed', '#ea580c', '#2563eb', '#be123c'];

function isSafeGeoPath(url: string): boolean {
	if (!url || url.includes('://') || url.includes('..')) return false;
	return url.startsWith('/geo/');
}

function loadStylesheet(href: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const existing = document.querySelector(`link[data-land-map="${href}"]`);
		if (existing) {
			resolve();
			return;
		}
		const link = document.createElement('link');
		link.rel = 'stylesheet';
		link.href = href;
		link.dataset.landMap = href;
		link.onload = () => resolve();
		link.onerror = () => reject(new Error(`Failed to load CSS ${href}`));
		document.head.appendChild(link);
	});
}

function loadScript(src: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const w = window as unknown as { L?: unknown };
		if (w.L) {
			resolve();
			return;
		}
		const existing = document.querySelector(`script[data-land-map="${src}"]`);
		if (existing) {
			existing.addEventListener('load', () => resolve());
			existing.addEventListener('error', () => reject(new Error(`Failed to load JS ${src}`)));
			return;
		}
		const script = document.createElement('script');
		script.src = src;
		script.async = true;
		script.dataset.landMap = src;
		script.onload = () => resolve();
		script.onerror = () => reject(new Error(`Failed to load JS ${src}`));
		document.body.appendChild(script);
	});
}

/**
 * Same-origin land-geometry map: Leaflet + public `/geo/**` FeatureCollections.
 * Query: title, lat, lon, repeated layer + layerName (+ optional layerColor).
 */
export default function LandMapClient() {
	const searchParams = useSearchParams();
	const mapEl = useRef<HTMLDivElement | null>(null);
	const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
	const [error, setError] = useState<string | null>(null);
	const [counts, setCounts] = useState<Array<{ label: string; n: number }>>([]);

	const title = String(searchParams.get('title') || 'Land outline').trim() || 'Land outline';
	const lat = Number(searchParams.get('lat'));
	const lon = Number(searchParams.get('lon'));
	const hasPin = Number.isFinite(lat) && Number.isFinite(lon);

	const layers = useMemo(() => {
		const urls = searchParams.getAll('layer').map((u) => String(u || '').trim());
		const names = searchParams.getAll('layerName').map((u) => String(u || '').trim());
		const colors = searchParams.getAll('layerColor').map((u) => String(u || '').trim());
		const out: LayerSpec[] = [];
		urls.forEach((url, i) => {
			if (!isSafeGeoPath(url)) return;
			out.push({
				url,
				label: names[i] || `Layer ${i + 1}`,
				color: colors[i] || DEFAULT_COLORS[i % DEFAULT_COLORS.length],
			});
		});
		return out;
	}, [searchParams]);

	useEffect(() => {
		if (!mapEl.current || layers.length === 0) {
			setStatus('error');
			setError(layers.length === 0 ? 'No safe /geo/ layers in the URL.' : 'Map container missing.');
			return;
		}

		let cancelled = false;
		let map: {
			remove: () => void;
			fitBounds: (b: unknown, o?: unknown) => void;
			setView: (c: [number, number], z: number) => void;
		} | null = null;

		(async () => {
			try {
				setStatus('loading');
				setError(null);
				await loadStylesheet('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
				await loadScript('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
				if (cancelled || !mapEl.current) return;

				const L = (window as unknown as { L: any }).L;
				map = L.map(mapEl.current, { scrollWheelZoom: true });
				L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
					attribution: '&copy; OpenStreetMap',
					maxZoom: 19,
				}).addTo(map);

				const bounds = L.latLngBounds([]);
				const nextCounts: Array<{ label: string; n: number }> = [];

				for (const layer of layers) {
					const res = await fetch(layer.url, { credentials: 'same-origin' });
					if (!res.ok) throw new Error(`${layer.label}: HTTP ${res.status}`);
					const geojson = await res.json();
					const n = Array.isArray(geojson?.features) ? geojson.features.length : geojson?.type === 'Feature' ? 1 : 0;
					nextCounts.push({ label: layer.label, n });
					const gj = L.geoJSON(geojson, {
						style: () => ({
							color: layer.color,
							weight: 2,
							fillColor: layer.color,
							fillOpacity: n > 40 ? 0.12 : 0.22,
						}),
						onEachFeature: (feature: { properties?: Record<string, unknown> }, lyr: { bindPopup: (h: string) => void }) => {
							const p = feature?.properties || {};
							const bits = [
								p.ownerName || p.OWNER_NAME || p.file_as_name || p.Name,
								p.situs || p.Situs,
								p.cadRef || p.propId || p.geoId || p.GEOID,
								p.legal || p.legal_desc,
								p.otsaName || p.NAME,
								p.label,
							]
								.map((x) => (x == null ? '' : String(x).trim()))
								.filter(Boolean)
								.slice(0, 4);
							if (bits.length) lyr.bindPopup(`<strong>${layer.label}</strong><br/>${bits.join('<br/>')}`);
						},
					}).addTo(map);
					const b = gj.getBounds?.();
					if (b && b.isValid?.()) bounds.extend(b);
				}

				if (hasPin) {
					L.marker([lat, lon]).addTo(map).bindPopup('Profile pin (HQ / settlement centroid)');
					bounds.extend([lat, lon]);
				}

				if (bounds.isValid()) {
					map!.fitBounds(bounds, { padding: [28, 28], maxZoom: 14 });
				} else if (hasPin) {
					map!.setView([lat, lon], 11);
				} else {
					map!.setView([35.5, -97.5], 6);
				}

				if (!cancelled) {
					setCounts(nextCounts);
					setStatus('ready');
				}
			} catch (e) {
				if (!cancelled) {
					setStatus('error');
					setError(e instanceof Error ? e.message : String(e));
				}
			}
		})();

		return () => {
			cancelled = true;
			try {
				map?.remove();
			} catch {
				/* ignore */
			}
		};
	}, [layers, hasPin, lat, lon]);

	if (layers.length === 0) {
		return (
			<main className='maps-popup-fallback'>
				<p className='maps-popup-fallback__text'>No land GeoJSON layers. Open this map from a profile that has an outline or parcel sample.</p>
			</main>
		);
	}

	return (
		<div className='land-map'>
			<header className='land-map__header'>
				<div className='land-map__title' title={title}>
					🗺️ {title}
				</div>
				<div className='land-map__meta'>
					{counts.map((c) => (
						<span key={c.label} className='land-map__chip'>
							{c.label}: {c.n}
						</span>
					))}
					{status === 'loading' ? <span className='land-map__chip'>Loading…</span> : null}
					{status === 'error' && error ? <span className='land-map__chip land-map__chip--err'>{error}</span> : null}
				</div>
				<div className='land-map__links'>
					{layers.map((l) => (
						<a key={l.url} href={l.url} target='_blank' rel='noopener noreferrer' className='land-map__open-link'>
							{l.label} GeoJSON ↗
						</a>
					))}
				</div>
			</header>
			<div ref={mapEl} className='land-map__canvas' role='application' aria-label={`Land map: ${title}`} />
			<footer className='land-map__footer'>
				OSM basemap · outlines from profile `/geo` samples (Census OTSA / BIA trust tracts / county / CAD). Illustrative — not a survey.
			</footer>
		</div>
	);
}
