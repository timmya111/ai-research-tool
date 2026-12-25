'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';

/** Allow same-origin profile visuals + Wikimedia/Wikipedia only. */
function safeImageSrc(raw: string): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (s.startsWith('/api/profiles/') && !s.includes('..')) return s;
	try {
		const u = new URL(s, typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1');
		if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
		const host = u.hostname.toLowerCase();
		if (
			host.endsWith('wikimedia.org') ||
			host.endsWith('wikipedia.org') ||
			host === 'upload.wikimedia.org' ||
			host === 'thumb.wikimedia.org'
		) {
			return u.toString();
		}
		if (typeof window !== 'undefined' && host === window.location.hostname) {
			return u.pathname + u.search;
		}
	} catch {
		/* ignore */
	}
	return null;
}

/**
 * Full-window identity image popup. Query: `src` (required Wikipedia/Commons larger image).
 * Image covers the entire popup window (object-fit: cover on black).
 */
export default function ImagePopupClient() {
	const searchParams = useSearchParams();
	const srcRaw = String(searchParams.get('src') || '').trim();
	const title = String(searchParams.get('title') || 'Identity image').trim() || 'Identity image';
	const src = useMemo(() => safeImageSrc(srcRaw), [srcRaw]);

	if (!src) {
		return (
			<main className='image-popup-fallback'>
				<p className='image-popup-fallback__text'>
					Missing or blocked image. Close this window and open the thumbnail from a profile again.
				</p>
			</main>
		);
	}

	return (
		<div className='image-popup image-popup--fill' role='img' aria-label={title}>
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img
				src={src}
				alt={title}
				className='image-popup__img image-popup__img--fill'
				draggable={false}
			/>
		</div>
	);
}
