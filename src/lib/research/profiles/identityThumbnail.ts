/**
 * Overview identity thumbnail: face (person) or logo (firm/org) from Wikidata P18
 * or Wikipedia pageimages. Gated to strongly identified profiles with a Wikidata
 * QID and/or Wikipedia URL. Caches URL + optional local file under profile visuals.
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectStrongAnchors } from '@/lib/research/profiles/strongIdentityAnchors';
import { addIdentifier, getProfileDetail, updateProfileFields } from '@/lib/research/profiles/store';
import type { ProfileDetail } from '@/lib/research/profiles/types';
import { profileVisualsDir, visualPublicUrl } from '@/lib/research/profiles/visuals';

export type IdentityThumbnailSource = 'wikidata' | 'wikipedia';

export type IdentityThumbnailRecord = {
	status: 'ok' | 'none' | 'skipped';
	imageUrl: string | null;
	/** Full-window popup URL (Commons/Wikipedia larger image / original). */
	largeImageUrl: string | null;
	sourceUrl: string | null;
	source: IdentityThumbnailSource | null;
	fileName: string | null;
	commonsFile: string | null;
	qid: string | null;
	pageTitle: string | null;
	resolvedAt: string;
	reason?: string;
};

const UA = 'ai-research-tool/1.0 (local research; identity-thumbnail)';
const NONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OK_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const THUMB_WIDTH = 320;
/** Popup / lightbox size — Wikipedia/Commons “larger image”. */
const LARGE_IMAGE_WIDTH = 1920;

function absoluteUrl(url: string): string | null {
	const u = String(url || '').trim();
	if (!u) return null;
	if (u.startsWith('//')) return `https:${u}`;
	if (/^https?:\/\//i.test(u)) return u;
	return null;
}

function extFromMimeOrUrl(mime: string | null | undefined, url: string): string {
	const m = String(mime || '').toLowerCase();
	if (m.includes('png')) return '.png';
	if (m.includes('webp')) return '.webp';
	if (m.includes('gif')) return '.gif';
	if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
	const pathPart = url.split('?')[0] || '';
	const ext = path.extname(pathPart).toLowerCase();
	if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return ext === '.jpeg' ? '.jpg' : ext;
	return '.jpg';
}

export function readIdentityThumbnail(
	metadata: Record<string, unknown> | null | undefined,
): IdentityThumbnailRecord | null {
	const raw = metadata?.identityThumbnail;
	if (!raw || typeof raw !== 'object') return null;
	const o = raw as Record<string, unknown>;
	const status = String(o.status || '');
	if (status !== 'ok' && status !== 'none' && status !== 'skipped') return null;
	return {
		status,
		imageUrl: o.imageUrl != null ? String(o.imageUrl) : null,
		largeImageUrl: o.largeImageUrl != null ? String(o.largeImageUrl) : null,
		sourceUrl: o.sourceUrl != null ? String(o.sourceUrl) : null,
		source:
			o.source === 'wikidata' || o.source === 'wikipedia'
				? o.source
				: null,
		fileName: o.fileName != null ? String(o.fileName) : null,
		commonsFile: o.commonsFile != null ? String(o.commonsFile) : null,
		qid: o.qid != null ? String(o.qid) : null,
		pageTitle: o.pageTitle != null ? String(o.pageTitle) : null,
		resolvedAt: String(o.resolvedAt || ''),
		reason: o.reason != null ? String(o.reason) : undefined,
	};
}

function cacheFresh(rec: IdentityThumbnailRecord, refresh: boolean): boolean {
	if (refresh || !rec.resolvedAt) return false;
	const at = Date.parse(rec.resolvedAt);
	if (!Number.isFinite(at)) return false;
	const age = Date.now() - at;
	// Re-resolve when older caches lack Wikipedia/Commons larger-image URL for popups.
	if (rec.status === 'ok') return age < OK_TTL_MS && Boolean(rec.imageUrl) && Boolean(rec.largeImageUrl);
	if (rec.status === 'none' || rec.status === 'skipped') return age < NONE_TTL_MS;
	return false;
}

/** Extract Wikidata QID and/or enwiki title from profile identifiers / metadata. */
export function extractWikiIdentityKeys(detail: ProfileDetail): {
	qid: string | null;
	wikiTitle: string | null;
	wikiUrl: string | null;
} {
	let qid: string | null = null;
	let wikiTitle: string | null = null;
	let wikiUrl: string | null = null;

	for (const id of detail.identifiers || []) {
		const scheme = String(id.scheme || '').toLowerCase();
		const value = String(id.value || '').trim();
		if (!value) continue;
		if (scheme === 'wikidata' && /^Q\d+$/i.test(value)) {
			qid = value.toUpperCase();
			continue;
		}
		const wikiMatch = value.match(
			/(?:https?:\/\/)?(?:[a-z]+\.)?wikipedia\.org\/wiki\/([^?#]+)/i,
		);
		if (wikiMatch?.[1]) {
			wikiTitle = decodeURIComponent(wikiMatch[1].replace(/_/g, ' '));
			wikiUrl = value.startsWith('http') ? value : `https://en.wikipedia.org/wiki/${wikiMatch[1]}`;
			continue;
		}
		const wdMatch = value.match(/wikidata\.org\/wiki\/(Q\d+)/i);
		if (wdMatch?.[1]) {
			qid = wdMatch[1].toUpperCase();
		}
	}

	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	if (!qid && typeof meta.wikidataId === 'string' && /^Q\d+$/i.test(meta.wikidataId.trim())) {
		qid = meta.wikidataId.trim().toUpperCase();
	}

	return { qid, wikiTitle, wikiUrl };
}

/**
 * Strong-ID gate: Wikidata QID and/or Wikipedia URL/title is enough to resolve
 * safely (no bare name-only Wikipedia search). Other strong anchors alone are
 * not enough without a wiki key.
 */
export function profileEligibleForIdentityThumbnail(detail: ProfileDetail): {
	ok: boolean;
	reason: string;
	qid: string | null;
	wikiTitle: string | null;
	wikiUrl: string | null;
} {
	const keys = extractWikiIdentityKeys(detail);
	const meta = (detail.profile?.metadata || {}) as Record<string, unknown>;
	// Yearbook-index stubs must not pull same-name Wikipedia/Commons faces
	// (e.g. Goliad 1961 Molly Goodman ≠ Australian rower Q26252428).
	if (meta.identityThumbnailSkip === true) {
		return { ok: false, reason: 'identity_thumbnail_skip', ...keys };
	}
	// Unconfirmed same-name persons must not pull Wikidata/Commons faces.
	if (
		meta.evidenceStatus === 'needs_disambiguation' ||
		meta.multiMatchBareStubAt ||
		meta.RequireBeforeEdge === true ||
		meta.deedContextOnly === true
	) {
		return { ok: false, reason: 'needs_disambiguation_no_wiki_face', ...keys };
	}
	const entityKind = String(meta.entityKind || '');
	if (entityKind === 'yearbook_index_stub') {
		return { ok: false, reason: 'yearbook_stub_no_wiki_face', ...keys };
	}
	if (!keys.qid && !keys.wikiTitle) {
		const anchors = collectStrongAnchors(detail);
		if (anchors.length === 0) {
			return { ok: false, reason: 'no_strong_identity', ...keys };
		}
		return { ok: false, reason: 'no_wikidata_or_wikipedia', ...keys };
	}
	return { ok: true, reason: 'eligible', ...keys };
}

async function fetchJson<T>(url: string, timeoutMs = 12_000): Promise<T | null> {
	try {
		const res = await fetch(url, {
			headers: { 'User-Agent': UA, Accept: 'application/json' },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) return null;
		return (await res.json()) as T;
	} catch {
		return null;
	}
}

type CommonsImageInfo = {
	url?: string;
	thumburl?: string;
	descriptionurl?: string;
	mime?: string;
	width?: number;
	height?: number;
};

async function commonsFileImages(fileName: string): Promise<{
	imageUrl: string;
	largeImageUrl: string;
	sourceUrl: string;
	mime: string | null;
	commonsFile: string;
} | null> {
	const bare = fileName.replace(/^File:/i, '').trim();
	const title = `File:${bare}`;
	const fetchWidth = async (width: number) => {
		const api = new URL('https://commons.wikimedia.org/w/api.php');
		api.searchParams.set('action', 'query');
		api.searchParams.set('format', 'json');
		api.searchParams.set('titles', title);
		api.searchParams.set('prop', 'imageinfo');
		api.searchParams.set('iiprop', 'url|mime|size');
		api.searchParams.set('iiurlwidth', String(width));
		const data = await fetchJson<{
			query?: { pages?: Record<string, { missing?: boolean; imageinfo?: CommonsImageInfo[] }> };
		}>(api.toString());
		const page = Object.values(data?.query?.pages || {})[0];
		if (!page || page.missing) return null;
		const info = page.imageinfo?.[0];
		if (!info) return null;
		const mime = info.mime ? String(info.mime) : null;
		if (mime && !mime.startsWith('image/')) return null;
		return {
			thumb: absoluteUrl(info.thumburl || info.url || ''),
			original: absoluteUrl(info.url || ''),
			sourceUrl:
				absoluteUrl(info.descriptionurl || '') ||
				`https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
			mime,
		};
	};

	const small = await fetchWidth(THUMB_WIDTH);
	if (!small?.thumb) return null;
	const large = await fetchWidth(LARGE_IMAGE_WIDTH);
	// Prefer Commons original (Wikipedia "larger image"), then 1920px thumb.
	const largeImageUrl =
		small.original ||
		large?.thumb ||
		`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(bare)}`;
	return {
		imageUrl: small.thumb,
		largeImageUrl: largeImageUrl || small.thumb,
		sourceUrl: small.sourceUrl,
		mime: small.mime,
		commonsFile: bare,
	};
}

async function wikidataP18(qid: string): Promise<{
	fileName: string;
	enwikiTitle: string | null;
	wikidataUrl: string;
} | null> {
	const api = new URL('https://www.wikidata.org/w/api.php');
	api.searchParams.set('action', 'wbgetentities');
	api.searchParams.set('ids', qid);
	api.searchParams.set('props', 'claims|sitelinks');
	api.searchParams.set('languages', 'en');
	api.searchParams.set('format', 'json');

	const data = await fetchJson<{
		entities?: Record<
			string,
			{
				missing?: string;
				claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: string } } }>>;
				sitelinks?: Record<string, { title?: string }>;
			}
		>;
	}>(api.toString());
	const ent = data?.entities?.[qid];
	if (!ent || ent.missing) return null;
	const p18 = ent.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
	const fileName = p18 ? String(p18).trim() : '';
	const enwikiTitle = ent.sitelinks?.enwiki?.title ? String(ent.sitelinks.enwiki.title) : null;
	return {
		fileName,
		enwikiTitle,
		wikidataUrl: `https://www.wikidata.org/wiki/${qid}`,
	};
}

/** Resolve enwiki title → Wikidata QID via pageprops.wikibase_item. */
async function wikipediaTitleToQid(title: string): Promise<{ qid: string; pageTitle: string } | null> {
	const t = String(title || '').trim();
	if (!t) return null;
	const api = new URL('https://en.wikipedia.org/w/api.php');
	api.searchParams.set('action', 'query');
	api.searchParams.set('format', 'json');
	api.searchParams.set('prop', 'pageprops|info');
	api.searchParams.set('inprop', 'url');
	api.searchParams.set('ppprop', 'wikibase_item');
	api.searchParams.set('titles', t);
	api.searchParams.set('redirects', '1');
	const data = await fetchJson<{
		query?: {
			pages?: Record<
				string,
				{ missing?: boolean; title?: string; pageprops?: { wikibase_item?: string } }
			>;
		};
	}>(api.toString());
	const page = Object.values(data?.query?.pages || {})[0];
	if (!page || page.missing) return null;
	const qid = String(page.pageprops?.wikibase_item || '').trim().toUpperCase();
	if (!/^Q\d+$/i.test(qid)) return null;
	return { qid, pageTitle: String(page.title || t) };
}

async function wikipediaPageImage(title: string): Promise<{
	imageUrl: string;
	largeImageUrl: string;
	sourceUrl: string;
	pageTitle: string;
	mime: string | null;
} | null> {
	const t = String(title || '').trim();
	if (!t) return null;
	const api = new URL('https://en.wikipedia.org/w/api.php');
	api.searchParams.set('action', 'query');
	api.searchParams.set('format', 'json');
	api.searchParams.set('prop', 'pageimages|info');
	api.searchParams.set('inprop', 'url');
	api.searchParams.set('piprop', 'thumbnail|original');
	api.searchParams.set('pithumbsize', String(THUMB_WIDTH));
	api.searchParams.set('titles', t);
	api.searchParams.set('redirects', '1');

	const data = await fetchJson<{
		query?: {
			pages?: Record<
				string,
				{
					missing?: boolean;
					title?: string;
					fullurl?: string;
					thumbnail?: { source?: string };
					original?: { source?: string };
				}
			>;
		};
	}>(api.toString());
	const page = Object.values(data?.query?.pages || {})[0];
	if (!page || page.missing) return null;
	const imageUrl = absoluteUrl(page.thumbnail?.source || page.original?.source || '');
	if (!imageUrl) return null;
	const largeImageUrl = absoluteUrl(page.original?.source || page.thumbnail?.source || '') || imageUrl;
	return {
		imageUrl,
		largeImageUrl,
		sourceUrl: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(t.replace(/ /g, '_'))}`,
		pageTitle: String(page.title || t),
		mime: null,
	};
}

async function downloadLocalThumb(opts: {
	profileId: string;
	slug: string;
	remoteUrl: string;
	mime: string | null;
}): Promise<{ fileName: string; publicUrl: string } | null> {
	try {
		const res = await fetch(opts.remoteUrl, {
			headers: { 'User-Agent': UA },
			signal: AbortSignal.timeout(20_000),
		});
		if (!res.ok) return null;
		const buf = Buffer.from(await res.arrayBuffer());
		if (buf.length < 64 || buf.length > 8_000_000) return null;
		const contentType = res.headers.get('content-type') || opts.mime;
		const ext = extFromMimeOrUrl(contentType, opts.remoteUrl);
		const fileName = `identity-thumb${ext}`;
		const dir = profileVisualsDir(opts.profileId);
		fs.mkdirSync(dir, { recursive: true });
		const abs = path.join(dir, fileName);
		fs.writeFileSync(abs, buf);
		return {
			fileName,
			publicUrl: visualPublicUrl(opts.slug || opts.profileId, fileName),
		};
	} catch {
		return null;
	}
}

function skippedRecord(reason: string, keys: { qid: string | null; wikiTitle: string | null }): IdentityThumbnailRecord {
	return {
		status: 'skipped',
		imageUrl: null,
		largeImageUrl: null,
		sourceUrl: null,
		source: null,
		fileName: null,
		commonsFile: null,
		qid: keys.qid,
		pageTitle: keys.wikiTitle,
		resolvedAt: new Date().toISOString(),
		reason,
	};
}

function noneRecord(reason: string, keys: { qid: string | null; wikiTitle: string | null }): IdentityThumbnailRecord {
	return {
		status: 'none',
		imageUrl: null,
		largeImageUrl: null,
		sourceUrl: null,
		source: null,
		fileName: null,
		commonsFile: null,
		qid: keys.qid,
		pageTitle: keys.wikiTitle,
		resolvedAt: new Date().toISOString(),
		reason,
	};
}

/**
 * Resolve (and optionally persist) an identity thumbnail for a profile.
 * Prefer Wikidata P18 → Commons thumb; fall back to enwiki pageimages.
 */
export async function resolveIdentityThumbnail(
	profileIdOrSlug: string,
	opts?: { refresh?: boolean; persist?: boolean },
): Promise<IdentityThumbnailRecord> {
	const refresh = opts?.refresh === true;
	const persist = opts?.persist !== false;

	const detail = getProfileDetail(profileIdOrSlug);
	if (!detail) {
		return noneRecord('profile_not_found', { qid: null, wikiTitle: null });
	}

	const existing = readIdentityThumbnail((detail.profile.metadata || {}) as Record<string, unknown>);
	if (existing && cacheFresh(existing, refresh)) {
		// Prefer local file URL when present on disk.
		if (existing.status === 'ok' && existing.fileName) {
			const abs = path.join(profileVisualsDir(detail.profile.id), existing.fileName);
			if (fs.existsSync(abs)) {
				return {
					...existing,
					imageUrl: visualPublicUrl(detail.profile.slug || detail.profile.id, existing.fileName),
				};
			}
		}
		return existing;
	}

	const elig = profileEligibleForIdentityThumbnail(detail);
	if (!elig.ok) {
		const rec = skippedRecord(elig.reason, elig);
		if (persist) {
			updateProfileFields(
				detail.profile.id,
				{ metadata: { identityThumbnail: rec } },
				undefined,
				{ sourceCorpus: 'identity-thumbnail' },
			);
		}
		return rec;
	}

	let remoteUrl: string | null = null;
	let largeImageUrl: string | null = null;
	let sourceUrl: string | null = null;
	let source: IdentityThumbnailSource | null = null;
	let commonsFile: string | null = null;
	let pageTitle: string | null = elig.wikiTitle;
	let mime: string | null = null;
	let qid = elig.qid;

	// Wikipedia URL without QID → resolve wikibase_item, then prefer P18 portrait.
	if (!qid && elig.wikiTitle) {
		const mapped = await wikipediaTitleToQid(elig.wikiTitle);
		if (mapped) {
			qid = mapped.qid;
			pageTitle = mapped.pageTitle || pageTitle;
			if (persist) {
				const hasQ = (detail.identifiers || []).some(
					(i) => String(i.scheme || '').toLowerCase() === 'wikidata' && /^Q\d+$/i.test(String(i.value || '')),
				);
				if (!hasQ) {
					try {
						addIdentifier({
							profileId: detail.profile.id,
							scheme: 'wikidata',
							value: qid,
							sourceCorpus: 'identity-thumbnail',
						});
					} catch {
						/* non-fatal */
					}
				}
			}
		}
	}

	if (qid) {
		const wd = await wikidataP18(qid);
		if (wd?.enwikiTitle && !pageTitle) pageTitle = wd.enwikiTitle;
		if (wd?.fileName) {
			const commons = await commonsFileImages(wd.fileName);
			if (commons) {
				remoteUrl = commons.imageUrl;
				largeImageUrl = commons.largeImageUrl;
				sourceUrl = commons.sourceUrl || wd.wikidataUrl;
				source = 'wikidata';
				mime = commons.mime;
				commonsFile = commons.commonsFile;
			}
		}
	}

	if (!remoteUrl) {
		const title = pageTitle || elig.wikiTitle;
		if (title) {
			const wiki = await wikipediaPageImage(title);
			if (wiki) {
				remoteUrl = wiki.imageUrl;
				largeImageUrl = wiki.largeImageUrl;
				sourceUrl = wiki.sourceUrl;
				source = 'wikipedia';
				pageTitle = wiki.pageTitle;
				mime = wiki.mime;
			}
		}
	}

	if (!remoteUrl || !source) {
		const rec = noneRecord('no_image_on_wiki', { qid, wikiTitle: pageTitle });
		if (persist) {
			updateProfileFields(
				detail.profile.id,
				{ metadata: { identityThumbnail: rec } },
				undefined,
				{ sourceCorpus: 'identity-thumbnail' },
			);
		}
		return rec;
	}

	const local = await downloadLocalThumb({
		profileId: detail.profile.id,
		slug: detail.profile.slug || detail.profile.id,
		remoteUrl,
		mime,
	});

	const rec: IdentityThumbnailRecord = {
		status: 'ok',
		imageUrl: local?.publicUrl || remoteUrl,
		largeImageUrl: largeImageUrl || remoteUrl,
		sourceUrl,
		source,
		fileName: local?.fileName || null,
		commonsFile,
		qid,
		pageTitle,
		resolvedAt: new Date().toISOString(),
		reason: local ? 'cached_local' : 'remote_only',
	};

	if (persist) {
		updateProfileFields(
			detail.profile.id,
			{ metadata: { identityThumbnail: rec } },
			undefined,
			{ sourceCorpus: 'identity-thumbnail' },
		);
	}
	return rec;
}
