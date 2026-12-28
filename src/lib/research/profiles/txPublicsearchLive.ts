/**
 * TX PublicSearch (Neumo/Kofile) thin-index detection + live detail fetch.
 *
 * Local `.data/*-deeds/records/RP` JSONL is metadata-only (no PDF OCR, often
 * null instrumentDate, bookVolumePage `--/--/--`). When densify/read-through
 * sees a thin index row, attempt the clerk `/doc/{id}` Summary (and PDF when
 * available) before treating the filing as complete.
 *
 * Cloudflare often blocks automation — return `pending_cloudflare` rather than
 * inventing Book/Page from plat `Reference - vol/page` tails.
 */
import { createHash } from 'node:crypto';
import type { DeedPartyInput } from '@/lib/research/profiles/deedInstrumentStore';

export type TxPublicsearchIndexRecord = {
	id?: number | string | null;
	docNumber?: string | null;
	docType?: string | null;
	docTypeCode?: string | null;
	recordedDate?: string | null;
	recordedTime?: string | null;
	instrumentDate?: string | null;
	grantor?: string[] | null;
	grantee?: string[] | null;
	legals?: Array<{
		developmentName?: string | null;
		lot?: string | null;
		block?: string | null;
		description?: string | null;
		lglBook?: string | null;
		lglPage?: string | null;
	}> | null;
	legalDescription?: string[] | null;
	bookVolumePage?: string | null;
	pageCount?: number | null;
	downloadLink?: string | null;
	isSecured?: boolean | null;
};

export type TxPublicsearchThinReport = {
	thin: boolean;
	reasons: string[];
	/** Plat book/page peeled from Legal `Reference - N/N` — not the filing Book/Page. */
	platReference: { book: string; page: string } | null;
	portalId: string | null;
	docNumber: string | null;
};

export type TxPublicsearchLiveSnapshot = {
	source: 'tx_publicsearch_doc' | 'tx_publicsearch_flare' | 'tx_publicsearch_blocked';
	fetchedAt: string;
	contentHash: string;
	sourceUrl: string | null;
	instrumentType: string | null;
	bookPage: string | null;
	recordedDate: string | null;
	instrumentDate: string | null;
	legalRaw: string | null;
	parties: DeedPartyInput[];
	pageCount: number | null;
	/** Prior DOT / related instrument cited on Summary or PDF (releases). */
	relatedInstrument: string | null;
	clerkPdf: 'fetched' | 'pending_cloudflare' | 'pending' | 'unavailable';
	raw: unknown;
};

const PLACEHOLDER_BOOK = /^(?:--\/--\/--|n\/?a|none|unknown|—|-|\.|\/)?$/i;

/** True when PublicSearch index bookVolumePage is empty / sentinel. */
export function isBlankTxBookVolumePage(book: string | null | undefined): boolean {
	const b = String(book || '').trim();
	if (!b) return true;
	if (PLACEHOLDER_BOOK.test(b)) return true;
	if (/^-+\/-+\/-+$/.test(b)) return true;
	return false;
}

/** Peel plat `Reference - 94191 / 3212` (or `Reference - 94191/3212`) from legal text. */
export function peelTxPlatReference(legal: string | null | undefined): {
	remainder: string;
	plat: { book: string; page: string } | null;
} {
	let s = String(legal || '').replace(/\s+/g, ' ').trim();
	const m = s.match(/\bReference\s*[-–—:]\s*(\d+)\s*\/\s*(\d+)\b/i);
	if (!m) return { remainder: s, plat: null };
	const plat = { book: m[1]!, page: m[2]! };
	s = s.replace(m[0], ' ').replace(/,\s*$/, '').replace(/\s+/g, ' ').trim();
	return { remainder: s, plat };
}

/**
 * Completeness gate for a raw PublicSearch JSONL row (pre-timeline).
 * Thin ⇒ must attempt clerk Summary/PDF before marking densify complete.
 */
export function assessTxPublicsearchIndexThinness(
	rec: TxPublicsearchIndexRecord | null | undefined,
): TxPublicsearchThinReport {
	const reasons: string[] = [];
	if (!rec) {
		return { thin: true, reasons: ['missing_record'], platReference: null, portalId: null, docNumber: null };
	}
	const docNumber = String(rec.docNumber || '').trim() || null;
	const portalId = rec.id != null && String(rec.id).trim() ? String(rec.id).trim() : null;

	if (!String(rec.instrumentDate || '').trim()) reasons.push('instrument_date_null');
	if (isBlankTxBookVolumePage(rec.bookVolumePage)) reasons.push('book_volume_page_blank');

	const legalBlob = [
		...(rec.legalDescription || []).map((x) => String(x || '')),
		...(rec.legals || []).map((l) => String(l?.description || '')),
	]
		.filter(Boolean)
		.join(' | ');
	const peeled = peelTxPlatReference(legalBlob);
	if (!legalBlob.trim()) reasons.push('legal_missing');

	const grantors = Array.isArray(rec.grantor) ? rec.grantor.filter(Boolean) : [];
	const grantees = Array.isArray(rec.grantee) ? rec.grantee.filter(Boolean) : [];
	if (!grantors.length) reasons.push('grantor_missing');
	if (!grantees.length) reasons.push('grantee_missing');

	const docType = String(rec.docType || rec.docTypeCode || '').toUpperCase();
	const isRelease = /\bREL(?:EASE)?\b/.test(docType) || docType === 'RE';
	// Releases almost always cite a prior DOT on the PDF/Summary — index JSONL never carries it.
	if (isRelease) reasons.push('release_prior_instrument_unknown');

	// Metadata-only corpus never includes PDF text.
	if (!rec.downloadLink && !portalId) reasons.push('no_download_link');
	else reasons.push('pdf_ocr_unfetched');

	if (rec.pageCount != null && Number(rec.pageCount) > 0 && !portalId) {
		reasons.push('pages_without_portal_id');
	}

	return {
		thin: reasons.length > 0,
		reasons,
		platReference: peeled.plat,
		portalId,
		docNumber,
	};
}

export function txPublicsearchDocUrl(opts: {
	host?: string | null;
	portalId?: string | number | null;
}): string | null {
	const host = String(opts.host || 'dallas.tx.publicsearch.us').replace(/^https?:\/\//, '').replace(/\/$/, '');
	const id = opts.portalId != null ? String(opts.portalId).trim() : '';
	if (!host || !id) return null;
	return `https://${host}/doc/${id}`;
}

export function txPublicsearchPdfUrl(opts: {
	host?: string | null;
	portalId?: string | number | null;
	downloadLink?: string | null;
}): string | null {
	const host = String(opts.host || 'dallas.tx.publicsearch.us').replace(/^https?:\/\//, '').replace(/\/$/, '');
	const link = String(opts.downloadLink || '').trim();
	if (link.startsWith('http')) return link;
	if (link.startsWith('/') && host) return `https://${host}${link}`;
	const id = opts.portalId != null ? String(opts.portalId).trim() : '';
	if (host && id) return `https://${host}/files/documents/${id}`;
	return null;
}

type FlareGetResult = {
	status?: string;
	message?: string;
	solution?: { status?: number; url?: string; response?: string };
};

async function flareRequestGet(
	url: string,
	opts: { flareBase?: string; maxTimeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<FlareGetResult> {
	const fetchImpl = opts.fetchImpl || fetch;
	const base = String(opts.flareBase || process.env.FLARESOLVERR_URL || 'http://127.0.0.1:8191').replace(/\/$/, '');
	const res = await fetchImpl(`${base}/v1`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			cmd: 'request.get',
			url,
			maxTimeout: opts.maxTimeoutMs ?? 90_000,
		}),
	});
	const text = await res.text();
	try {
		return JSON.parse(text) as FlareGetResult;
	} catch {
		return { status: 'error', message: `flare_non_json:${res.status}:${text.slice(0, 180)}` };
	}
}

function looksLikeCloudflare(html: string, titleHint?: string): boolean {
	const blob = `${titleHint || ''}\n${html}`.slice(0, 8000);
	return /attention required|just a moment|cf-browser-verification|cloudflare|you have been blocked/i.test(blob);
}

function hashText(s: string): string {
	return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

/**
 * Attempt live clerk doc Summary via FlareSolverr-compatible shim.
 * On Cloudflare / empty body → `clerkPdf: pending_cloudflare` snapshot (does not invent fields).
 */
export async function fetchLiveTxPublicsearchSnapshot(opts: {
	host?: string | null;
	portalId?: string | number | null;
	docNumber?: string | null;
	downloadLink?: string | null;
	indexRecord?: TxPublicsearchIndexRecord | null;
	flareBase?: string;
	fetchImpl?: typeof fetch;
	offline?: boolean;
}): Promise<TxPublicsearchLiveSnapshot | null> {
	const host = String(opts.host || 'dallas.tx.publicsearch.us').replace(/^https?:\/\//, '');
	const portalId = opts.portalId ?? opts.indexRecord?.id ?? null;
	const docUrl = txPublicsearchDocUrl({ host, portalId });
	const pdfUrl = txPublicsearchPdfUrl({
		host,
		portalId,
		downloadLink: opts.downloadLink || opts.indexRecord?.downloadLink,
	});
	const sourceUrl = docUrl || pdfUrl;
	const fetchedAt = new Date().toISOString();

	if (opts.offline) {
		return {
			source: 'tx_publicsearch_blocked',
			fetchedAt,
			contentHash: hashText(`offline:${sourceUrl || opts.docNumber || ''}`),
			sourceUrl,
			instrumentType: opts.indexRecord?.docType || null,
			bookPage: null,
			recordedDate: opts.indexRecord?.recordedDate || null,
			instrumentDate: opts.indexRecord?.instrumentDate || null,
			legalRaw: (opts.indexRecord?.legalDescription || []).filter(Boolean).join(' | ') || null,
			parties: [],
			pageCount: opts.indexRecord?.pageCount ?? null,
			relatedInstrument: null,
			clerkPdf: 'pending',
			raw: { offline: true, thin: assessTxPublicsearchIndexThinness(opts.indexRecord || null) },
		};
	}

	if (!docUrl) {
		return {
			source: 'tx_publicsearch_blocked',
			fetchedAt,
			contentHash: hashText(`no_portal:${opts.docNumber || ''}`),
			sourceUrl: pdfUrl,
			instrumentType: opts.indexRecord?.docType || null,
			bookPage: null,
			recordedDate: opts.indexRecord?.recordedDate || null,
			instrumentDate: null,
			legalRaw: null,
			parties: [],
			pageCount: opts.indexRecord?.pageCount ?? null,
			relatedInstrument: null,
			clerkPdf: 'unavailable',
			raw: { error: 'missing_portal_id' },
		};
	}

	let flare: FlareGetResult;
	try {
		flare = await flareRequestGet(docUrl, {
			flareBase: opts.flareBase,
			fetchImpl: opts.fetchImpl,
		});
	} catch (err) {
		return {
			source: 'tx_publicsearch_blocked',
			fetchedAt,
			contentHash: hashText(`flare_err:${docUrl}:${String(err)}`),
			sourceUrl: docUrl,
			instrumentType: opts.indexRecord?.docType || null,
			bookPage: null,
			recordedDate: opts.indexRecord?.recordedDate || null,
			instrumentDate: null,
			legalRaw: null,
			parties: [],
			pageCount: opts.indexRecord?.pageCount ?? null,
			relatedInstrument: null,
			clerkPdf: 'pending_cloudflare',
			raw: { error: String(err), docUrl, pdfUrl },
		};
	}

	const html = String(flare.solution?.response || '');
	const blocked =
		flare.status === 'error' ||
		!html ||
		looksLikeCloudflare(html) ||
		/Cloudflare challenge/i.test(String(flare.message || ''));

	if (blocked) {
		return {
			source: 'tx_publicsearch_blocked',
			fetchedAt,
			contentHash: hashText(`cf:${docUrl}:${flare.message || ''}:${html.slice(0, 200)}`),
			sourceUrl: docUrl,
			instrumentType: opts.indexRecord?.docType || null,
			bookPage: null,
			recordedDate: opts.indexRecord?.recordedDate || null,
			instrumentDate: null,
			legalRaw: null,
			parties: [],
			pageCount: opts.indexRecord?.pageCount ?? null,
			relatedInstrument: null,
			clerkPdf: 'pending_cloudflare',
			raw: {
				flareStatus: flare.status,
				flareMessage: flare.message,
				http: flare.solution?.status ?? null,
				docUrl,
				pdfUrl,
				thin: assessTxPublicsearchIndexThinness(opts.indexRecord || null),
			},
		};
	}

	// Best-effort parse of Summary text when CF is cleared.
	const text = html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const related =
		text.match(/\b(?:releases?|lien of|deed of trust|instrument(?:\s+no\.?)?)\s*[#:]?\s*(\d{8,14})\b/i)?.[1] ||
		text.match(/\b(?:prior|related)\s+(?:instrument|doc(?:ument)?)\s*[#:]?\s*(\d{8,14})\b/i)?.[1] ||
		null;
	const instrumentDate =
		text.match(/\bInstrument Date\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})/i)?.[1] || null;
	const bookPage =
		text.match(/\b(?:Book|Volume)\s*[\/:]?\s*(\d+)\s*(?:Page|Pg)\s*[\/:]?\s*(\d+)/i)
			? `${RegExp.$1}/${RegExp.$2}`
			: null;

	return {
		source: 'tx_publicsearch_flare',
		fetchedAt,
		contentHash: hashText(html),
		sourceUrl: docUrl,
		instrumentType: opts.indexRecord?.docType || null,
		bookPage,
		recordedDate: opts.indexRecord?.recordedDate || null,
		instrumentDate,
		legalRaw: (opts.indexRecord?.legalDescription || []).filter(Boolean).join(' | ') || null,
		parties: [],
		pageCount: opts.indexRecord?.pageCount ?? null,
		relatedInstrument: related,
		clerkPdf: 'fetched',
		raw: { htmlLen: html.length, textSnippet: text.slice(0, 4000), pdfUrl },
	};
}
