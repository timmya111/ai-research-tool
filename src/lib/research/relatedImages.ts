/**
 * Find contextually relevant images for a topic / paragraph (web + Wikipedia).
 * Used by Auto when the user wants illustrations next to prose — not generation.
 */

export type RelatedImageHit = {
	title: string;
	imageUrl: string;
	sourceUrl?: string | null;
	source: 'searxng' | 'wikipedia' | 'wikimedia';
	width?: number | null;
	height?: number | null;
};

function searxOrigin(): string {
	const raw = String(process.env.SEARXNG_ORIGIN || process.env.RESEARCH_SEARXNG_ORIGIN || '')
		.trim()
		.replace(/\/$/, '');
	return raw || 'http://127.0.0.1:8888';
}

export type FindRelatedImagesArgs = {
	/** Topic or same-paragraph text to illustrate */
	query?: string;
	/** Optional Wikipedia / Commons page title hint */
	pageTitle?: string;
	limit?: number;
};

export type FindRelatedImagesResult = {
	ok: boolean;
	query: string;
	images: RelatedImageHit[];
	hint: string;
	error?: string;
};

function clampLimit(n: unknown, fallback = 6): number {
	const v = Number(n);
	if (!Number.isFinite(v)) return fallback;
	return Math.max(1, Math.min(12, Math.floor(v)));
}

function absoluteUrl(url: string): string | null {
	const u = String(url || '').trim();
	if (!u) return null;
	if (u.startsWith('//')) return `https:${u}`;
	if (/^https?:\/\//i.test(u)) return u;
	return null;
}

async function wikipediaPageImages(title: string, limit: number): Promise<RelatedImageHit[]> {
	const t = String(title || '').trim();
	if (!t) return [];
	const api = new URL('https://en.wikipedia.org/w/api.php');
	api.searchParams.set('action', 'query');
	api.searchParams.set('format', 'json');
	api.searchParams.set('prop', 'pageimages|info');
	api.searchParams.set('inprop', 'url');
	api.searchParams.set('piprop', 'thumbnail|original');
	api.searchParams.set('pithumbsize', '1280');
	api.searchParams.set('titles', t);
	api.searchParams.set('redirects', '1');

	const res = await fetch(api.toString(), {
		headers: { 'User-Agent': 'ai-research-tool/1.0 (local research; related-images)' },
		signal: AbortSignal.timeout(12_000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		query?: { pages?: Record<string, {
			title?: string;
			fullurl?: string;
			thumbnail?: { source?: string; width?: number; height?: number };
			original?: { source?: string; width?: number; height?: number };
		}> };
	};
	const pages = Object.values(data.query?.pages || {});
	const out: RelatedImageHit[] = [];
	for (const page of pages) {
		if (!page || (page as { missing?: boolean }).missing) continue;
		const original = page.original?.source || page.thumbnail?.source;
		const abs = absoluteUrl(original || '');
		if (!abs) continue;
		out.push({
			title: String(page.title || t),
			imageUrl: abs,
			sourceUrl: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, '_'))}`,
			source: 'wikipedia',
			width: page.original?.width ?? page.thumbnail?.width ?? null,
			height: page.original?.height ?? page.thumbnail?.height ?? null,
		});
		if (out.length >= limit) break;
	}
	return out;
}

async function wikimediaFileSearch(query: string, limit: number): Promise<RelatedImageHit[]> {
	const q = String(query || '').trim();
	if (!q) return [];
	const api = new URL('https://commons.wikimedia.org/w/api.php');
	api.searchParams.set('action', 'query');
	api.searchParams.set('format', 'json');
	api.searchParams.set('generator', 'search');
	api.searchParams.set('gsrsearch', q);
	api.searchParams.set('gsrnamespace', '6'); // File:
	api.searchParams.set('gsrlimit', String(Math.min(limit, 10)));
	api.searchParams.set('prop', 'imageinfo');
	api.searchParams.set('iiprop', 'url|size|mime');
	api.searchParams.set('iiurlwidth', '1280');

	const res = await fetch(api.toString(), {
		headers: { 'User-Agent': 'ai-research-tool/1.0 (local research; related-images)' },
		signal: AbortSignal.timeout(12_000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as {
		query?: { pages?: Record<string, {
			title?: string;
			imageinfo?: Array<{
				url?: string;
				thumburl?: string;
				descriptionurl?: string;
				width?: number;
				height?: number;
				mime?: string;
			}>;
		}> };
	};
	const out: RelatedImageHit[] = [];
	for (const page of Object.values(data.query?.pages || {})) {
		const info = page.imageinfo?.[0];
		if (!info) continue;
		const mime = String(info.mime || '');
		if (mime && !mime.startsWith('image/')) continue;
		const abs = absoluteUrl(info.thumburl || info.url || '');
		if (!abs) continue;
		out.push({
			title: String(page.title || q).replace(/^File:/i, ''),
			imageUrl: abs,
			sourceUrl: info.descriptionurl || null,
			source: 'wikimedia',
			width: info.width ?? null,
			height: info.height ?? null,
		});
		if (out.length >= limit) break;
	}
	return out;
}

async function searxImageSearch(query: string, limit: number): Promise<RelatedImageHit[]> {
	const origin = searxOrigin();
	const url = new URL('/search', origin);
	url.searchParams.set('q', query);
	url.searchParams.set('format', 'json');
	url.searchParams.set('language', 'en');
	url.searchParams.set('categories', 'images');

	const res = await fetch(url.toString(), {
		headers: {
			Accept: 'application/json',
			'User-Agent': 'ai-research-tool/find_related_images',
		},
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) return [];
	const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
	const raw = Array.isArray(data.results) ? data.results : [];
	const out: RelatedImageHit[] = [];
	for (const r of raw) {
		const imageUrl = absoluteUrl(
			String(r.img_src || r.thumbnail_src || r.thumbnail || r.imgSrc || r.url || ''),
		);
		if (!imageUrl) continue;
		const pageUrl = absoluteUrl(String(r.url || r.href || '')) || null;
		out.push({
			title: String(r.title || query).slice(0, 160),
			imageUrl,
			sourceUrl: pageUrl && pageUrl !== imageUrl ? pageUrl : null,
			source: 'searxng',
		});
		if (out.length >= limit) break;
	}
	return out;
}

function dedupe(images: RelatedImageHit[]): RelatedImageHit[] {
	const seen = new Set<string>();
	const out: RelatedImageHit[] = [];
	for (const img of images) {
		const key = img.imageUrl.split('?')[0]!.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(img);
	}
	return out;
}

/**
 * Gather images that match a topic or paragraph. Prefer Wikipedia lead image when
 * pageTitle is given, then Commons, then SearXNG image category.
 */
export async function findRelatedImages(args: FindRelatedImagesArgs): Promise<FindRelatedImagesResult> {
	const query = String(args.query || args.pageTitle || '').trim();
	if (!query) {
		return { ok: false, query: '', images: [], hint: '', error: 'query or pageTitle required' };
	}
	const limit = clampLimit(args.limit, 6);
	const pageTitle = String(args.pageTitle || '').trim();

	const batches: RelatedImageHit[][] = [];
	try {
		if (pageTitle) {
			batches.push(await wikipediaPageImages(pageTitle, Math.min(2, limit)));
		}
		batches.push(await wikimediaFileSearch(pageTitle || query, Math.ceil(limit / 2)));
		batches.push(await searxImageSearch(query, limit));
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		const partial = dedupe(batches.flat()).slice(0, limit);
		return {
			ok: partial.length > 0,
			query,
			images: partial,
			hint: partial.length
				? 'Embed as ![title](imageUrl) next to the matching paragraph; credit sourceUrl when present.'
				: '',
			error: message,
		};
	}

	const images = dedupe(batches.flat()).slice(0, limit);
	return {
		ok: images.length > 0,
		query,
		images,
		hint:
			images.length > 0
				? 'Embed each as ![title](imageUrl) beside the paragraph it illustrates. Prefer Wikipedia/Commons; keep captions factual.'
				: 'No images found — try a tighter query or generate_image for a custom illustration.',
		error: images.length ? undefined : 'no related images found',
	};
}
