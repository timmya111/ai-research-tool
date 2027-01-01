import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
	lookupBrokercheckIndividual,
	type BrokercheckEmployment,
	type BrokercheckExam,
} from '@/lib/research/brokercheckLookup';
import { finraApiUrl } from '@/lib/research/finraApp';
import { hydrateFirmConnectionDates } from '@/lib/research/finraEmploymentDates';
import { getFirmConnectionsFromRedis } from '@/lib/research/finraRedis';
import {
	ingestFirmDetailsFromVisualizer,
	ingestIndividualFromVisualizer,
} from '@/lib/research/finraVisualizerMirror';
import { hydrateBrokercheckDirectOwnersForFirm } from '@/lib/research/profiles/hydrateBrokercheckDirectOwners';
import { getProfilesDb, withProfilesTransaction } from '@/lib/research/profiles/db';
import {
	buildProfileIdentityContext,
	buildSearchPhrasesForProfile,
	countStrongLocationAlignments,
	demoteBareCountyNameOnlyScore,
	evaluateIdentityMatch,
	extractIdentifyingKeywords,
	extractMilitarySignals,
	hasStrongLocationAlignments,
	type CandidateIdentityInput,
	type ProfileIdentityContext,
} from '@/lib/research/profiles/identity';
import { detectFirmActiveHoldingStatus } from '@/lib/research/profiles/liveListing';
import {
	classifyOrgType,
	extractParentheticalDegrees,
	formatAcademicDegreeLabel,
	isAcademicDegreeOnlyToken,
	shouldRefuseEducationInstitutionMint,
	normalizeIrsEin,
	normalizeNpi,
	normalizeIsoDate,
	normalizeText,
	parseAddressParts,
	sanitizeActiveOrgEndDate,
	sha256Key,
	splitPersonNameAndTitle,
	stripParentheticalDegrees,
} from '@/lib/research/profiles/normalize';
import { parseInfoboxTradedAsTickers } from '@/lib/research/profiles/tickerListing';
import { getKnowledgeSqlitePath } from '@/lib/research/profiles/paths';
import { normalizeOkcrLandTimelineFromRaw } from '@/lib/research/profiles/landDeeds';
import { formatResearchDriveTimelineEntry } from '@/lib/research/profiles/researchDriveDisplay';
import {
	isPlausibleStreetHq,
	lookupOrgFreeEnrich,
	looksLikeSecuritiesJunk,
} from '@/lib/research/profiles/freeOrgEnrich';
import {
	getActiveProfileAudit,
	setActiveProfileAudit,
	withActiveProfileAuditAsync,
} from '@/lib/research/profiles/auditContext';
import { ensureCrdBaselineTimeline } from '@/lib/research/profiles/crdBaselineTimeline';
import { ensureOverviewTimelineCompose } from '@/lib/research/profiles/overviewTimelineCompose';
import {
	addAlias,
	addIdentifier,
	addLocation,
	addPersonEmployment,
	firmHasActiveOwnedOperatingScope,
	getProfileDetail,
	pruneProfileFieldAudit,
	updateProfileFields,
	upsertAlignmentCandidate,
	upsertProfile,
	upsertProfileLink,
	upsertSourceRecord,
	upsertTimelineEntry,
} from '@/lib/research/profiles/store';
import type {
	EnrichProfileReport,
	EnrichSourceOutcome,
	ProfileType,
} from '@/lib/research/profiles/types';

function updateProfileFieldsTracked(
	idOrSlug: string,
	patch: Parameters<typeof updateProfileFields>[1],
	dbOverride?: Parameters<typeof updateProfileFields>[2],
	corpus?: string | null,
) {
	const active = getActiveProfileAudit();
	return updateProfileFields(idOrSlug, patch, dbOverride, {
		sourceCorpus: corpus ?? active?.sourceCorpus ?? null,
		sourceRecordId: active?.sourceRecordId ?? null,
		runId: active?.runId ?? null,
	});
}

export type EnrichProfileOptions = {
	includeWikipedia?: boolean;
	includeBrokercheck?: boolean;
	includeKnowledge?: boolean;
	includeBryanUcc?: boolean;
	/** Free Wikidata + Nominatim + ProPublica address/date/status for org types. */
	includeFreeOrgEnrich?: boolean;
	kiwixBaseUrl?: string;
	/** Optional durable audit run id (auto-generated when omitted). */
	runId?: string;
	/**
	 * When true (Research & Fill multi-select / forced hydrate), allow Wikipedia lead
	 * to upgrade summaries even if metadata.summaryLocked is set on thin curated stubs.
	 */
	bypassSummaryLock?: boolean;
};

export type EnrichBatchOptions = EnrichProfileOptions & {
	limit?: number;
	profileType?: ProfileType | 'all';
	pinnedOnly?: boolean;
	onlyMissingSummaryOrDetails?: boolean;
};

export type EnrichBatchReport = {
	processed: number;
	validatedEnrichments: number;
	nameOnlyNotesRecorded: number;
	totalFieldsUpdated: number;
	totalEmploymentsAdded: number;
	totalLocationsAdded: number;
	totalTimelineAdded: number;
	results: Array<{
		slug: string;
		name: string;
		profileType: ProfileType;
		validatedSources: number;
		heldNameOnlyNotes: number;
		fieldsUpdated: string[];
	}>;
	durationMs: number;
};

const DEFAULT_KIWIX_BASE = process.env.KIWIX_URL || 'http://127.0.0.1:8765';

function emptyCounts() {
	return {
		aliases: 0,
		identifiers: 0,
		locations: 0,
		employments: 0,
		links: 0,
		timelineEntries: 0,
		notes: 0,
	};
}

function decodeHtmlEntities(input: string): string {
	return String(input || '')
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#0*39;|&apos;|&#x27;/gi, "'")
		.replace(/&ndash;|&#8211;/gi, '–')
		.replace(/&mdash;|&#8212;/gi, '—')
		.replace(/&#(\d+);/g, (_, num) => {
			const code = Number(num);
			return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
		})
		.replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
			const code = parseInt(hex, 16);
			return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
		});
}

function stripHtmlTags(html: string): string {
	return decodeHtmlEntities(
		String(html || '')
			.replace(/<style[\s\S]*?<\/style>/gi, ' ')
			.replace(/<script[\s\S]*?<\/script>/gi, ' ')
			.replace(/<sup[^>]*class="[^"]*reference[^"]*"[^>]*>[\s\S]*?<\/sup>/gi, '')
			.replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, '')
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/(?:li|p|div|tr)>/gi, '\n')
			.replace(/<[^>]+>/g, ' '),
	)
		.replace(/\[\d+\]|\[citation needed\]|\[a\]|\[b\]|\[c\]/gi, '')
		.replace(/[ \t]+/g, ' ')
		.replace(/\n{2,}/g, '\n')
		.trim();
}

function splitCleanItems(rawHtml: string): string[] {
	const cleaned = stripHtmlTags(rawHtml);
	const rawLines = cleaned
		.split(/\n|;|•|·/)
		.map((s) => s.replace(/^\s*[-*]\s*/, '').replace(/\s+/g, ' ').trim())
		.filter((s) => s.length >= 2 && s.length <= 160);
	return [...new Set(rawLines)];
}

function extractWikiLinksFromFragment(html: string): string[] {
	const out: string[] = [];
	const re = /<a\b[^>]*rel="mw:WikiLink"[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
	for (const m of String(html || '').matchAll(re)) {
		const text = stripHtmlTags(m[2]).replace(/\s+/g, ' ').trim();
		const title = decodeHtmlEntities(m[1]).trim();
		const pick = text.length >= 2 ? text : title;
		if (pick && !/^(BA|BS|MA|MS|MBA|JD|MD|PhD|LLB|DPhil|US|U\.S\.|USA|UK|CEO|CFO|CTO|COO)$/i.test(pick)) {
			out.push(pick);
		}
	}
	return [...new Set(out)];
}

type ParsedWikiArticle = {
	title: string;
	pageName: string;
	articleId: number | null;
	/** Wikidata Q-id when present in Kiwix HTML (wgWikibaseItemId or wikidata.org/wiki/Q…). */
	wikidataQid: string | null;
	canonicalUrl: string;
	kiwixUrl: string;
	categories: string[];
	infobox: Record<string, { text: string; items: string[]; links: string[]; rawHtml: string }>;
	infoboxHeaders: string[];
	birthName: string | null;
	birthDate: string | null;
	deathDate: string | null;
	birthPlace: string | null;
	leadSummary: string;
	bodyText: string;
	datedMilestones: Array<{ date: string; title: string; summary: string }>;
	isDisambiguation: boolean;
};

/** Pull Wikidata Q-id out of Kiwix / MediaWiki HTML when RLCONF or footer links expose it. */
function extractWikidataQidFromHtml(html: string): string | null {
	const patterns = [
		/"wgWikibaseItemId"\s*:\s*"(Q\d+)"/i,
		/wgWikibaseItemId["'\s:=]+(Q\d+)/i,
		/wikidata\.org\/wiki\/(Q\d+)/i,
		/\bwb-itemlink[^>]*>\s*(Q\d+)/i,
	];
	for (const re of patterns) {
		const m = html.match(re);
		if (m?.[1] && /^Q\d+$/i.test(m[1])) return m[1].toUpperCase();
	}
	return null;
}

/** Map an en.wikipedia.org/wiki/… URL (or bare title) to a Kiwix content path. */
function wikipediaUrlToKiwixLink(raw: string): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	let page = '';
	const m = s.match(/wikipedia\.org\/wiki\/([^#?]+)/i);
	if (m) {
		try {
			page = decodeURIComponent(m[1]!).replace(/\/+$/, '');
		} catch {
			page = m[1]!.replace(/\/+$/, '');
		}
	} else if (!/^https?:/i.test(s) && !/[/?#]/.test(s) && s.length >= 3) {
		page = s.replace(/\s+/g, '_');
	}
	if (!page || /^(?:List_of_|Special:|File:|Category:|Help:|Wikipedia:|Template:)/i.test(page)) {
		return null;
	}
	return `/content/wikipedia_en_all_maxi/${encodeURIComponent(page)}`;
}

type KiwixSearchHit = {
	title: string;
	link: string;
};

function fetchLocalHttpText(urlStr: string, timeoutMs = 10_000, maxBytes = 600_000): Promise<string | null> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (val: string | null) => {
			if (settled) return;
			settled = true;
			resolve(val);
		};
		try {
			const parsed = new URL(urlStr);
			const mod = parsed.protocol === 'https:' ? https : http;
			const req = mod.get(
				{
					hostname: parsed.hostname,
					port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
					path: parsed.pathname + parsed.search,
					agent: false,
					headers: { Connection: 'close', Accept: 'text/html,application/xml,*/*' },
				},
				(res) => {
					if ((res.statusCode || 0) >= 300 && (res.statusCode || 0) < 400 && res.headers.location) {
						res.resume();
						const nextUrl = new URL(res.headers.location, urlStr).toString();
						void fetchLocalHttpText(nextUrl, timeoutMs, maxBytes).then(finish);
						return;
					}
					if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
						res.resume();
						finish(null);
						return;
					}
					const chunks: Buffer[] = [];
					let total = 0;
					res.on('data', (chunk: Buffer) => {
						total += chunk.length;
						chunks.push(chunk);
						if (total >= maxBytes) {
							res.destroy();
							finish(Buffer.concat(chunks).toString('utf8'));
						}
					});
					res.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
					res.on('error', () => {
						if (chunks.length) finish(Buffer.concat(chunks).toString('utf8'));
						else finish(null);
					});
				},
			);
			req.setTimeout(timeoutMs, () => {
				req.destroy();
				finish(null);
			});
			req.on('error', () => finish(null));
		} catch {
			finish(null);
		}
	});
}

async function searchKiwixWikipedia(
	query: string,
	kiwixBaseUrl: string,
	pageLength = 8,
): Promise<KiwixSearchHit[]> {
	const q = String(query || '').trim();
	if (!q) return [];
	const url = `${kiwixBaseUrl.replace(/\/+$/, '')}/search?pattern=${encodeURIComponent(q)}&format=xml&pageLength=${pageLength}`;
	const xml = await fetchLocalHttpText(url, 8_000, 120_000);
	if (!xml) return [];
	const hits: KiwixSearchHit[] = [];
	const itemRe = /<item>([\s\S]*?)<\/item>/gi;
	for (const m of xml.matchAll(itemRe)) {
		const block = m[1];
		const titleM = block.match(/<title>([\s\S]*?)<\/title>/i);
		const linkM = block.match(/<link>([\s\S]*?)<\/link>/i);
		if (!titleM || !linkM) continue;
		const title = decodeHtmlEntities(titleM[1]).trim();
		const link = decodeHtmlEntities(linkM[1]).trim();
		if (!title || !link) continue;
		// Skip category partials, disambiguation pages, surname pages, and list pages
		if (
			title.startsWith('_categories_') ||
			link.includes('_categories_') ||
			/\((?:disambiguation|surname|given name)\)/i.test(title) ||
			/^(?:Category|List of|Index of|Template|Portal):/i.test(title) ||
			/^List of /i.test(title)
		) {
			continue;
		}
		hits.push({ title, link });
	}
	return hits;
}

async function fetchAndParseKiwixArticle(
	kiwixLink: string,
	kiwixBaseUrl: string,
): Promise<ParsedWikiArticle | null> {
	const base = kiwixBaseUrl.replace(/\/+$/, '');
	const fullUrl = kiwixLink.startsWith('http')
		? kiwixLink
		: `${base}${kiwixLink.startsWith('/') ? '' : '/'}${kiwixLink}`;

	const html = await fetchLocalHttpText(fullUrl, 12_000, 260_000);
	if (!html || html.length < 300) return null;

	// Extract RLCONF metadata from header script
	let title = '';
	let pageName = '';
	let articleId: number | null = null;
	let wikidataQid: string | null = null;
	let categories: string[] = [];
	const rlMatch = html.match(/RLCONF\s*=\s*(\{[\s\S]*?\});?\s*\n/);
	if (rlMatch) {
		try {
			const conf = JSON.parse(rlMatch[1]) as Record<string, unknown>;
			title = String(conf.wgTitle || '').trim();
			pageName = String(conf.wgPageName || '').trim();
			articleId = typeof conf.wgArticleId === 'number' ? conf.wgArticleId : null;
			const wb = String(conf.wgWikibaseItemId || '').trim();
			if (/^Q\d+$/i.test(wb)) wikidataQid = wb.toUpperCase();
			if (Array.isArray(conf.wgCategories)) {
				categories = conf.wgCategories.map(String).filter((c) => !/^(?:Articles|All articles|CS1|Use |Short description|Wikipedia|Commons|Webarchive|Pages)/i.test(c));
			}
		} catch {
			/* ignore JSON parse issues */
		}
	}
	if (!wikidataQid) wikidataQid = extractWikidataQidFromHtml(html);
	if (!title) {
		const tMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
		title = tMatch ? decodeHtmlEntities(tMatch[1]).replace(/\s*-\s*Wikipedia$/i, '').trim() : '';
	}
	if (!pageName) {
		pageName = title.replace(/\s+/g, '_');
	}
	const isDisambiguation =
		categories.some((c) => /disambiguation|human name disambiguation/i.test(c)) ||
		/\bmay refer to:\s*$/i.test(stripHtmlTags(html.slice(0, 8000)));

	// Parse first infobox table
	const infobox: ParsedWikiArticle['infobox'] = {};
	const infoboxHeaders: string[] = [];
	let birthName: string | null = null;
	let birthDate: string | null = null;
	let deathDate: string | null = null;
	let birthPlace: string | null = null;

	const ibMatch = html.match(/<table\b[^>]*class="[^"]*\binfobox\b[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
	if (ibMatch) {
		const ibHtml = ibMatch[1];
		const nickM = ibHtml.match(/class="[^"]*\bnickname\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/i);
		if (nickM) birthName = stripHtmlTags(nickM[1]).replace(/[\[\]]+/g, '').replace(/\s+/g, ' ').trim() || null;

		const bdayM = ibHtml.match(/class="[^"]*\bbday\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
		if (bdayM) birthDate = normalizeIsoDate(stripHtmlTags(bdayM[1])).date;

		const ddayM = ibHtml.match(/class="[^"]*\bdday\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
		if (ddayM) deathDate = normalizeIsoDate(stripHtmlTags(ddayM[1])).date;

		const bpM = ibHtml.match(/class="[^"]*\bbirthplace\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/i);
		if (bpM) birthPlace = stripHtmlTags(bpM[1]).replace(/\s+/g, ' ').trim() || null;

		const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
		for (const rm of ibHtml.matchAll(rowRe)) {
			const row = rm[1];
			const hdrM = row.match(/<th\b[^>]*class="[^"]*infobox-header[^"]*"[^>]*>([\s\S]*?)<\/th>/i);
			if (hdrM) {
				const hdrText = stripHtmlTags(hdrM[1]).replace(/\s+/g, ' ').trim();
				if (
					hdrText.length >= 6 &&
					hdrText.length <= 120 &&
					!/^(?:Personal details|Signature|Military service|Military career|Background information|Awards|Honours|Honors|Career|Website)$/i.test(
						hdrText,
					)
				) {
					infoboxHeaders.push(hdrText);
				}
			}
			const thM = row.match(/<th\b[^>]*class="[^"]*infobox-label[^"]*"[^>]*>([\s\S]*?)<\/th>/i);
			const tdM = row.match(/<td\b[^>]*class="[^"]*infobox-data[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
			if (!thM || !tdM) continue;
			const label = normalizeText(stripHtmlTags(thM[1]));
			if (!label) continue;
			const rawValHtml = tdM[1];
			const text = stripHtmlTags(rawValHtml).replace(/\s+/g, ' ').trim();
			const items = splitCleanItems(rawValHtml);
			const links = extractWikiLinksFromFragment(rawValHtml);
			if (text) {
				infobox[label] = { text, items, links, rawHtml: rawValHtml };
			}
		}
	}

	// Fallback birth/death date parsing from infobox text
	if (!birthDate && infobox.born?.text) {
		birthDate = normalizeIsoDate(infobox.born.text).date;
	}
	if (!deathDate && infobox.died?.text) {
		deathDate = normalizeIsoDate(infobox.died.text).date;
	}

	// Extract lead + body paragraphs (limit slice for speed on massive articles)
	const bodySlice = html.slice(0, 220_000);
	const paragraphs: string[] = [];
	const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
	for (const pm of bodySlice.matchAll(pRe)) {
		const txt = stripHtmlTags(pm[1]).replace(/\s+/g, ' ').trim();
		if (txt.length >= 40) {
			paragraphs.push(txt);
			if (paragraphs.length >= 45) break;
		}
	}

	const leadSummary = paragraphs.slice(0, 3).join(' ').slice(0, 950).trim();
	const bodyText = paragraphs.join('\n').slice(0, 32_000);

	// Extract up to 6 dated career/historical milestones from body paragraphs
	const datedMilestones: Array<{ date: string; title: string; summary: string }> = [];
	const seenYears = new Set<string>();
	const milestoneVerbRe =
		/\b(founded|co-founded|established|incorporated|joined|appointed|named|became|elected|graduated|earned|received|acquired|merged|spun off|relocated|moved|headquartered|opened|built|served|enlisted|commissioned|deployed|retired|resigned|stepped down|indicted|convicted|died|passed away|launched|introduced|developed|signed|awarded)\b/i;

	for (const para of paragraphs.slice(0, 20)) {
		const sentences = para.split(/(?<=[.!?])\s+/);
		for (const sent of sentences) {
			if (sent.length < 35 || sent.length > 360) continue;
			if (!milestoneVerbRe.test(sent)) continue;
			const ym = sent.match(/\b(1[89]\d{2}|20[0-2]\d)\b/);
			if (!ym) continue;
			const year = ym[1];
			if (seenYears.has(year)) continue;
			seenYears.add(year);
			datedMilestones.push({
				date: year,
				title: `${title} (${year}): ${sent.slice(0, 110)}${sent.length > 110 ? '…' : ''}`,
				summary: sent,
			});
			if (datedMilestones.length >= 6) break;
		}
		if (datedMilestones.length >= 6) break;
	}

	return {
		title,
		pageName,
		articleId,
		wikidataQid,
		canonicalUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(pageName)}`,
		kiwixUrl: fullUrl,
		categories,
		infobox,
		infoboxHeaders: [...new Set(infoboxHeaders)].slice(0, 8),
		birthName,
		birthDate,
		deathDate,
		birthPlace,
		leadSummary,
		bodyText,
		datedMilestones,
		isDisambiguation,
	};
}

function buildWikiCandidateInput(article: ParsedWikiArticle): CandidateIdentityInput {
	const aliases: string[] = [];
	if (article.birthName) aliases.push(article.birthName);
	for (const key of ['other names', 'formerly', 'former name', 'trading name', 'native name', 'also known as']) {
		if (article.infobox[key]?.items) aliases.push(...article.infobox[key].items);
	}

	const locations: string[] = [];
	if (article.birthPlace) locations.push(article.birthPlace);
	for (const key of ['headquarters', 'location', 'residence', 'resting place', 'campus', 'area served', 'founded', 'died']) {
		if (article.infobox[key]?.text) locations.push(article.infobox[key].text);
	}

	const firms: string[] = [];
	for (const key of [
		'employer',
		'employers',
		'title',
		'organization',
		'organizations',
		'board member of',
		'parent',
		'owner',
		'subsidiaries',
		'divisions',
		'founder',
		'founders',
		'key people',
		'known for',
	]) {
		if (article.infobox[key]?.items) firms.push(...article.infobox[key].items);
		if (article.infobox[key]?.links) firms.push(...article.infobox[key].links);
	}

	const institutions: string[] = [];
	for (const key of ['education', 'alma mater', 'academic advisors', 'affiliations', 'affiliation']) {
		if (article.infobox[key]?.items) institutions.push(...article.infobox[key].items);
		if (article.infobox[key]?.links) institutions.push(...article.infobox[key].links);
	}

	const militarySignals: string[] = [];
	for (const key of ['branch', 'service branch', 'allegiance', 'unit', 'commands', 'battles wars', 'military career']) {
		if (article.infobox[key]?.text) militarySignals.push(article.infobox[key].text);
	}

	const identifiers: Array<{ scheme: string; value: string }> = [];
	if (article.wikidataQid && /^Q\d+$/i.test(article.wikidataQid)) {
		identifiers.push({ scheme: 'wikidata', value: article.wikidataQid.toUpperCase() });
	}
	if (article.canonicalUrl) {
		identifiers.push({ scheme: 'url', value: article.canonicalUrl });
	}
	const tradedBox = article.infobox['traded as'];
	const tradedRaw = [tradedBox?.text || '', tradedBox?.rawHtml || ''].join('\n');
	for (const ticker of parseInfoboxTradedAsTickers(tradedRaw)) {
		identifiers.push({ scheme: 'ticker', value: ticker });
	}

	const foundedDate = article.infobox.founded?.text
		? normalizeIsoDate(article.infobox.founded.text).date
		: null;
	const defunctDate = article.infobox.defunct?.text
		? normalizeIsoDate(article.infobox.defunct.text).date
		: article.infobox.dissolved?.text
			? normalizeIsoDate(article.infobox.dissolved.text).date
			: null;

	const combinedText = [
		article.leadSummary,
		article.categories.join(' ; '),
		Object.entries(article.infobox)
			.map(([k, v]) => `${k}: ${v.text}`)
			.join('\n'),
		article.bodyText.slice(0, 28_000),
	].join('\n');

	return {
		candidateName: article.title,
		candidateAliases: [...new Set(aliases)],
		candidateIdentifiers: identifiers,
		candidateLocations: [...new Set(locations)],
		candidateFirms: [...new Set(firms)],
		candidateInstitutions: [...new Set(institutions)],
		candidateMilitarySignals: [
			...new Set([...militarySignals, ...extractMilitarySignals(combinedText)]),
		],
		candidateStartDate: article.birthDate || foundedDate,
		candidateEndDate: article.deathDate || defunctDate,
		candidateText: combinedText,
	};
}

const MONTH_NAME_TO_MM: Record<string, string> = {
	january: '01', jan: '01',
	february: '02', feb: '02',
	march: '03', mar: '03',
	april: '04', apr: '04',
	may: '05',
	june: '06', jun: '06',
	july: '07', jul: '07',
	august: '08', aug: '08',
	september: '09', sep: '09', sept: '09',
	october: '10', oct: '10',
	november: '11', nov: '11',
	december: '12', dec: '12',
};

const DATE_TOKEN_SOURCE =
	'(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?\\s+)?(?:1[89]\\d{2}|20[0-2]\\d)';

function parseMonthYearToken(raw: string): string | null {
	const s = String(raw || '').trim();
	const m = s.match(
		/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(1[89]\d{2}|20[0-2]\d)\b/i,
	);
	if (m) {
		const mm = MONTH_NAME_TO_MM[m[1].toLowerCase()];
		if (mm) return `${m[2]}-${mm}`;
	}
	const y = s.match(/\b(1[89]\d{2}|20[0-2]\d)\b/);
	return y ? y[1] : null;
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extract Month/Year (YYYY-MM) or Year (YYYY) of attending a school or working at an organization
 * from Wikipedia infobox text + article body prose.
 */
function extractOrgDatesFromWiki(
	orgName: string,
	kind: 'education' | 'employment',
	infoboxText: string,
	bodyText: string,
	leadSummary: string,
): { startDate: string | null; endDate: string | null; isCurrent?: boolean } {
	const cleanOrg = String(orgName || '').trim();
	if (!cleanOrg) return { startDate: null, endDate: null };

	// Build candidate matching stems (full name + stripped core stem like "Stanford", "Goethe University", "Palantir")
	const stems = new Set<string>([cleanOrg]);
	const stripped = cleanOrg
		.replace(/\b(?:University|College|Institute|School|Technologies|Inc\.?|Corp\.?|Corporation|LLC|Ltd\.?|Company|Group)\b/gi, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (stripped.length >= 5) stems.add(stripped);

	const stemAlternation = [...stems]
		.sort((a, b) => b.length - a.length)
		.map(escapeRe)
		.join('|');
	const orgRe = new RegExp(`\\b(?:${stemAlternation})\\b`, 'i');

	let startDate: string | null = null;
	let endDate: string | null = null;
	let isCurrent: boolean | undefined;

	// 1. Check infobox text first for explicit ranges next to org name: e.g. "Palantir (2003–present)" or "Stanford (1989–1992)"
	const ibRangeRe = new RegExp(
		`\\b(?:${stemAlternation})[^;\\n]{0,45}?\\(?\\s*(${DATE_TOKEN_SOURCE})\\s*(?:–|-|to)\\s*(${DATE_TOKEN_SOURCE}|present|current)`,
		'i',
	);
	const ibRangeM = infoboxText.match(ibRangeRe);
	if (ibRangeM) {
		startDate = parseMonthYearToken(ibRangeM[1]);
		if (/present|current/i.test(ibRangeM[2])) {
			isCurrent = true;
		} else {
			endDate = parseMonthYearToken(ibRangeM[2]);
			isCurrent = false;
		}
		if (startDate || endDate) return { startDate, endDate, isCurrent };
	}

	// Single year inside parentheses next to org in infobox: e.g. "Haverford College (BA, 1989)"
	const ibSingleRe = new RegExp(`\\b(?:${stemAlternation})[^;\\n]{0,40}?\\([^)]{0,30}?(${DATE_TOKEN_SOURCE})[^)]*\\)`, 'i');
	const ibSingleM = infoboxText.match(ibSingleRe);
	if (ibSingleM) {
		const dt = parseMonthYearToken(ibSingleM[1]);
		if (dt) {
			if (kind === 'education') return { startDate: null, endDate: dt, isCurrent: false };
			return { startDate: dt, endDate: null };
		}
	}

	// 2. Scan matching clauses in article body text (avoid splitting sentences on degree/title abbreviations like Ph.D., J.D., B.A., U.S.)
	const safeBody = bodyText.replace(
		/\b(Ph\.D|J\.D|M\.D|B\.A|B\.S|M\.A|M\.S|M\.B\.A|LL\.B|LL\.M|D\.Phil|U\.S|U\.K|Dr|Mr|Mrs|Ms|Prof|St)\./gi,
		'$1\u0000',
	);
	const sentences = safeBody.split(/(?<=[.!?])\s+/).map((s) => s.replace(/\u0000/g, '.'));
	const rangeRe = new RegExp(
		`(?:from\\s+)?(${DATE_TOKEN_SOURCE})\\s*(?:–|-|to|until)\\s*(${DATE_TOKEN_SOURCE}|present|current)`,
		'i',
	);

	for (const sent of sentences) {
		if (!orgRe.test(sent)) continue;

		// Focus on the clause immediately surrounding this org (avoid pulling another school's date in the same sentence)
		const matchIdx = sent.search(orgRe);
		const afterOrg = sent.slice(matchIdx, matchIdx + 170);
		const beforeOrg = sent.slice(Math.max(0, matchIdx - 90), matchIdx + 40);
		// Trim afterOrg at the start of a new clause introducing a different school/job (e.g. ", then enrolled at ...")
		const clauseAfter = afterOrg.split(/\b(?:then\s+(?:enrolled|attended|moved|joined|went)|before\s+(?:joining|attending|moving))\b/i)[0] || afterOrg;

		const rMatch = clauseAfter.match(rangeRe) || beforeOrg.match(rangeRe);
		if (rMatch) {
			startDate = startDate || parseMonthYearToken(rMatch[1]);
			if (/present|current/i.test(rMatch[2])) {
				isCurrent = true;
			} else {
				endDate = endDate || parseMonthYearToken(rMatch[2]);
				isCurrent = false;
			}
			continue;
		}

		if (kind === 'education') {
			const isEduSent =
				/\b(?:graduat|earned|receiv|complet|degree|bachelor|master|doctorate|ph\.?d|j\.?d|m\.?d|m\.?b\.?a|b\.?a\.?|b\.?s\.?|enrolled|attended|studied)\b/i.test(
					sent,
				);
			if (!isEduSent) continue;

			const afterIn = clauseAfter.match(new RegExp(`\\bin\\s+(${DATE_TOKEN_SOURCE})\\b`, 'i'));
			const afterBare = clauseAfter.match(new RegExp(`\\b(${DATE_TOKEN_SOURCE})\\b`, 'i'));
			const beforeIn = beforeOrg.match(new RegExp(`\\bin\\s+(${DATE_TOKEN_SOURCE})\\b`, 'i'));

			const picked = afterIn?.[1] || afterBare?.[1] || beforeIn?.[1];
			if (picked) {
				const dt = parseMonthYearToken(picked);
				if (dt) {
					if (/\b(?:enrolled|entered|began|started)\b/i.test(clauseAfter) && !/\b(?:graduat|earned|receiv)\b/i.test(clauseAfter)) {
						startDate = startDate || dt;
					} else {
						endDate = endDate || dt;
						isCurrent = false;
					}
				}
			}
		} else {
			// Employment / founding / executive role
			const startCtx =
				/\b(?:founded|co-founded|established|joined|hired|appointed|named|became|started|since|ceo|president|chairman|director|partner)\b/i.test(
					sent,
				);
			const endCtx = /\b(?:left|resigned|stepped down|retired|departed|fired|ousted|ended)\b/i.test(sent);

			const inDate =
				clauseAfter.match(new RegExp(`\\b(?:in|since)\\s+(${DATE_TOKEN_SOURCE})\\b`, 'i')) ||
				beforeOrg.match(new RegExp(`\\b(?:in|since)\\s+(${DATE_TOKEN_SOURCE})\\b`, 'i'));
			if (inDate) {
				const dt = parseMonthYearToken(inDate[1]);
				if (dt) {
					if (endCtx && !startCtx) {
						endDate = endDate || dt;
						isCurrent = false;
					} else if (startCtx) {
						startDate = startDate || dt;
						if (/\bsince\b/i.test(inDate[0])) isCurrent = true;
					}
				}
			}
		}
	}

	// Check lead summary for present-tense current role (e.g. "He is the co-founder and CEO of ... Palantir")
	if (kind === 'employment' && isCurrent === undefined && !endDate) {
		const currentLeadRe = new RegExp(
			`\\bis\\s+(?:the\\s+|a\\s+)?(?:co-?founder|founder|ceo|chief executive|chairman|chair|president|executive|director|managing|partner)[^.]{0,90}?\\b(?:${stemAlternation})\\b`,
			'i',
		);
		if (currentLeadRe.test(leadSummary)) {
			isCurrent = true;
		}
	}

	return { startDate, endDate, isCurrent };
}

function cleanRoleEntityPair(rawItem: string): { role: string | null; org: string | null } {
	const cleaned = rawItem.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
	// Pattern: "Co-founder and CEO, Palantir Technologies" or "CEO of Palantir" / "Partner in Founders Fund"
	const commaM = cleaned.match(/^(.{2,60}?),\s+([A-Z][A-Za-z0-9&.'\-\s]{2,70})$/);
	if (commaM) return { role: commaM[1].trim(), org: commaM[2].trim() };
	const ofM = cleaned.match(
		/^(.{2,55}?)\s+(?:of|at|in|for)\s+([A-Z][A-Za-z0-9&.'\-\s]{2,70})$/,
	);
	if (ofM) return { role: ofM[1].trim(), org: ofM[2].trim() };
	return { role: null, org: cleaned.length >= 3 ? cleaned : null };
}

function extractLocationFromInfoboxText(raw: string): string | null {
	const clean = String(raw || '')
		.replace(/\(\d{4}[^)]*\)/g, '')
		.replace(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\b/gi, '')
		.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '')
		.replace(/\s+/g, ' ')
		.replace(/^[,;\s-]+|[,;\s-]+$/g, '')
		.trim();
	// Allow full street addresses (suite/floor + city/state/ZIP), not only city-level HQ strings
	if (clean.length < 3 || clean.length > 200) return null;
	return clean;
}

/** Significant tokens for predecessor vs successor Wikipedia title checks (drop & Co / LLP noise). */
function significantNameTokens(name: string): string[] {
	const stop = new Set([
		'and',
		'the',
		'of',
		'co',
		'company',
		'inc',
		'llc',
		'llp',
		'ltd',
		'limited',
		'group',
		'partners',
		'international',
	]);
	return normalizeText(name)
		.split(/\s+/)
		.map((t) => t.replace(/[^a-z0-9]/g, ''))
		.filter((t) => t.length >= 3 && !stop.has(t));
}

/**
 * Detect Wikipedia redirect / successor-article collapse: article title no longer
 * names the historical predecessor (e.g. Ernst & Whinney → Ernst & Young / EY).
 */
function wikipediaTitleLikelySuccessorRedirect(profileName: string, articleTitle: string): boolean {
	const pToks = significantNameTokens(profileName);
	const aToks = new Set(significantNameTokens(articleTitle));
	if (pToks.length < 1 || aToks.size < 1) return false;
	if (normalizeText(profileName) === normalizeText(articleTitle)) return false;
	const overlap = pToks.filter((t) => aToks.has(t)).length;
	// Require at least half of the profile's significant tokens in the article title.
	return overlap < Math.ceil(pToks.length / 2);
}

function extractYear4FromDate(dateStr: string | null | undefined): number | null {
	const m = String(dateStr || '').match(/\b(1[89]\d{2}|20[0-2]\d)\b/);
	return m ? Number(m[1]) : null;
}

/** Prefer body sentences that explicitly name the predecessor when the article is a redirect target. */
function predecessorScopedWikiLead(profileName: string, article: ParsedWikiArticle): string {
	const needle = normalizeText(profileName);
	const hits: string[] = [];
	for (const para of article.bodyText.split(/\n+/).slice(0, 40)) {
		const sentences = para.split(/(?<=[.!?])\s+/);
		for (const sent of sentences) {
			if (sent.length < 40 || sent.length > 420) continue;
			if (!normalizeText(sent).includes(needle)) continue;
			hits.push(sent.trim());
			if (hits.length >= 3) break;
		}
		if (hits.length >= 3) break;
	}
	if (hits.length) return hits.join(' ').slice(0, 950).trim();
	return '';
}

function applyValidatedWikipediaEnrichment(
	profileId: string,
	profileType: ProfileType,
	profileName: string,
	article: ParsedWikiArticle,
	allowLocationUpdate = false,
	bypassSummaryLock = false,
): { fieldsUpdated: string[]; countsAdded: ReturnType<typeof emptyCounts>; locationsWithheld: boolean } {
	const counts = emptyCounts();
	const fieldsUpdated: string[] = [];
	const detail = getProfileDetail(profileId);
	if (!detail) return { fieldsUpdated, countsAdded: counts, locationsWithheld: false };

	const existingMeta = detail.profile.metadata || {};
	const summaryLocked =
		!bypassSummaryLock &&
		(existingMeta.summaryLocked === true ||
			existingMeta.summaryLocked === 1 ||
			existingMeta.summaryLocked === '1' ||
			existingMeta.summaryLocked === 'true');
	const prevCorpora = Array.isArray(existingMeta.corpora) ? existingMeta.corpora.map(String) : [];
	const nextCorpora = prevCorpora.includes('wikipedia-local')
		? prevCorpora
		: [...prevCorpora, 'wikipedia-local'];

	const foundedDate = article.infobox.founded?.text
		? normalizeIsoDate(article.infobox.founded.text).date
		: null;
	const defunctDate = article.infobox.defunct?.text
		? normalizeIsoDate(article.infobox.defunct.text).date
		: article.infobox.dissolved?.text
			? normalizeIsoDate(article.infobox.dissolved.text).date
			: null;

	const successorRedirect =
		profileType !== 'person' && wikipediaTitleLikelySuccessorRedirect(profileName, article.title);
	// birthDate/deathDate are person-schema fields; firms/gov use founded/defunct only.
	// On predecessor→successor redirects, ignore the surviving firm's founded/defunct
	// so "Ernst & Whinney" does not inherit EY's 1989 start as its only date.
	const nextStartDate =
		detail.profile.startDate ||
		(profileType === 'person' ? article.birthDate : null) ||
		(successorRedirect ? null : foundedDate) ||
		null;
	const rawNextEndDate =
		detail.profile.endDate ||
		(profileType === 'person' ? article.deathDate : null) ||
		(successorRedirect ? null : defunctDate) ||
		null;
	// Active/pinned firms must not inherit endDate === founded/start (one-day defunct stamp).
	const nextEndDate =
		profileType === 'person'
			? rawNextEndDate
			: sanitizeActiveOrgEndDate({
					profileType,
					status: detail.profile.status,
					startDate: nextStartDate,
					endDate: rawNextEndDate,
				});
	const profileEndYear = extractYear4FromDate(detail.profile.endDate || nextEndDate);
	const existingTrim = detail.profile.summary.trim();
	const LEGAL_PRESERVE_RE =
		/\b(?:law|laws|statute|statutes|treaty|treaties|compact|doctrine|ordinance|case\s+no\.|lawsuit|litigation|settlement\s+agreement)\b|\b(?:act\s+of\s+\d{4}|[A-Z][A-Za-z0-9&'’ -]{1,60}\s+Act(?:\s*\([^)]+\))?)\b|\b[A-Z][A-Za-z0-9.&'’ -]{1,60}\s+(?:v\.|vs\.?|versus)\s+[A-Z][A-Za-z0-9.&'’ -]{1,60}\b/i;
	let nextSummary = detail.profile.summary;
	// Curated locks and predecessor→successor Wikipedia redirects must not overwrite
	// a historical stub with the surviving Big Four lead paragraph.
	if (!summaryLocked) {
		if (successorRedirect) {
			const scoped = predecessorScopedWikiLead(profileName, article);
			if (scoped && scoped.length > existingTrim.length + 25) {
				nextSummary = scoped;
			}
		} else if (article.leadSummary.length > existingTrim.length + 25) {
			if (
				existingTrim &&
				LEGAL_PRESERVE_RE.test(existingTrim) &&
				!article.leadSummary.toLowerCase().includes(existingTrim.toLowerCase().slice(0, 48))
			) {
				nextSummary = `${article.leadSummary}\n\n${existingTrim}`;
			} else {
				nextSummary = article.leadSummary;
			}
		}
	}

	if (nextSummary !== detail.profile.summary) fieldsUpdated.push('summary');
	if (nextStartDate && !detail.profile.startDate) fieldsUpdated.push('startDate');
	if (nextEndDate && !detail.profile.endDate) fieldsUpdated.push('endDate');

	const extractedKw = extractIdentifyingKeywords(
		`${article.leadSummary}\n${Object.values(article.infobox).map((v) => v.text).join('\n')}`,
		profileName,
	);
	const identifyingKeywords = [
		...extractedKw.properPhrases.slice(0, 8),
		...extractedKw.domainAnchors.slice(0, 8),
		...extractedKw.distinctiveTerms.slice(0, 8),
	].slice(0, 18);

	const metaPatch: Record<string, unknown> = {
		corpora: nextCorpora,
		wikipediaTitle: article.title,
		wikipediaUrl: article.canonicalUrl,
		wikipediaArticleId: article.articleId,
		wikipediaCategories: article.categories.slice(0, 14),
		identifyingKeywords,
		lastEnrichedAt: new Date().toISOString(),
	};

	const setDetailField = (
		metaKey: string,
		val: string | string[] | null | undefined,
		fieldLabel?: string,
		maxLen = 280,
	) => {
		if (!val) return;
		if (Array.isArray(val)) {
			const clean = val.map((x) => x.trim()).filter(Boolean).slice(0, 10);
			if (!clean.length) return;
			metaPatch[metaKey] = clean;
			fieldsUpdated.push(fieldLabel || metaKey);
			return;
		}
		const clean = val.replace(/\s+/g, ' ').trim().slice(0, maxLen);
		if (!clean) return;
		metaPatch[metaKey] = clean;
		fieldsUpdated.push(fieldLabel || metaKey);
	};

	// Rich Person, Artist/Musician, Firm/Org, Military, and Historic Event infobox details
	setDetailField('occupation', article.infobox.occupation?.text || article.infobox.occupations?.text);
	setDetailField('title', article.infobox.title?.text);
	setDetailField('yearsActive', article.infobox['years active']?.text, 'yearsActive', 120);
	setDetailField('genres', article.infobox.genres?.text || article.infobox.genre?.text, 'genres', 220);
	setDetailField('instruments', article.infobox.instruments?.text, 'instruments', 220);
	setDetailField('labels', article.infobox.labels?.text || article.infobox.label?.text, 'labels', 220);
	setDetailField('formerlyOf', article.infobox['formerly of']?.text, 'formerlyOf', 180);
	setDetailField('knownFor', article.infobox['known for']?.text);
	setDetailField('notableWorks', article.infobox['notable work']?.text || article.infobox['notable works']?.text);
	setDetailField('citizenship', article.infobox.citizenship?.text || article.infobox.nationality?.text);
	setDetailField('politicalParty', article.infobox['political party']?.text || article.infobox.party?.text);
	if (article.infoboxHeaders.length > 0 && profileType === 'person') {
		setDetailField('officesHeld', article.infoboxHeaders);
	}
	setDetailField('awards', article.infobox.awards?.text || article.infobox.honors?.text || article.infobox.honours?.text);
	setDetailField('educationSummary', article.infobox.education?.text || article.infobox['alma mater']?.text);
	setDetailField('netWorth', article.infobox['net worth']?.text, 'netWorth', 120);
	const familyParts = [
		article.infobox.spouse?.text || article.infobox.spouses?.text ? `Spouse: ${article.infobox.spouse?.text || article.infobox.spouses?.text}` : '',
		article.infobox.partner?.text || article.infobox.partners?.text ? `Partner: ${article.infobox.partner?.text || article.infobox.partners?.text}` : '',
		article.infobox.children?.text ? `Children: ${article.infobox.children.text}` : '',
		article.infobox.parents?.text ? `Parents: ${article.infobox.parents.text}` : '',
		article.infobox.relatives?.text ? `Relatives: ${article.infobox.relatives.text}` : '',
	].filter(Boolean);
	if (familyParts.length) {
		setDetailField('familyAndRelatives', familyParts.join(' · '), 'familyAndRelatives', 320);
	}

	// Military details
	setDetailField('militaryBranch', article.infobox.branch?.text || article.infobox['service branch']?.text, 'militaryBranch', 160);
	setDetailField('militaryRank', article.infobox.rank?.text, 'militaryRank', 120);
	setDetailField('yearsOfService', article.infobox['years of service']?.text, 'yearsOfService', 120);
	setDetailField('militaryUnit', article.infobox.unit?.text, 'militaryUnit', 200);
	setDetailField('militaryCommands', article.infobox.commands?.text, 'militaryCommands', 240);
	setDetailField('battlesWars', article.infobox['battles wars']?.text, 'battlesWars', 260);

	// Firm / Org / Gov / Education details
	setDetailField('companyType', article.infobox['company type']?.text || article.infobox.type?.text, 'companyType', 140);
	setDetailField('industry', article.infobox.industry?.text);
	setDetailField('products', article.infobox.products?.text);
	setDetailField('services', article.infobox.services?.text);
	setDetailField('revenue', article.infobox.revenue?.text, 'revenue', 140);
	setDetailField('netIncome', article.infobox['net income']?.text, 'netIncome', 140);
	setDetailField('assets', article.infobox['total assets']?.text || article.infobox.assets?.text, 'assets', 140);
	setDetailField('employees', article.infobox['number of employees']?.text || article.infobox.employees?.text, 'employees', 120);
	setDetailField('areaServed', article.infobox['area served']?.text, 'areaServed', 180);
	setDetailField('divisions', article.infobox.divisions?.text, 'divisions', 240);
	setDetailField('predecessor', article.infobox.predecessor?.text || article.infobox.predecessors?.text, 'predecessor', 200);
	setDetailField('successor', article.infobox.successor?.text || article.infobox.successors?.text, 'successor', 200);
	setDetailField('isin', article.infobox.isin?.text, 'isin', 80);
	setDetailField('jurisdiction', article.infobox.jurisdiction?.text, 'jurisdiction', 160);
	setDetailField('parentAgency', article.infobox['parent agency']?.text || article.infobox['parent department']?.text, 'parentAgency', 180);
	{
		const ibWebsite = String(article.infobox.website?.text || '').trim();
		// Wikipedia/Wikidata are citations (metadata.wikipediaUrl) — never promote as Website ↗.
		if (ibWebsite && !/wikipedia\.org|wikidata\.org/i.test(ibWebsite)) {
			setDetailField('website', ibWebsite, 'website', 160);
		}
	}

	// Historic event details
	if (profileType === 'historic_event') {
		setDetailField('eventDateText', article.infobox.date?.text, 'eventDateText', 160);
		setDetailField('eventLocation', article.infobox.location?.text, 'eventLocation', 200);
		setDetailField('eventResult', article.infobox.result?.text || article.infobox.outcome?.text, 'eventResult', 320);
		setDetailField('belligerents', article.infobox.belligerents?.text || article.infobox.participants?.text, 'belligerents', 320);
		setDetailField('commanders', article.infobox['commanders and leaders']?.text, 'commanders', 320);
		setDetailField('casualties', article.infobox['casualties and losses']?.text || article.infobox.casualties?.text, 'casualties', 260);
		setDetailField('causes', article.infobox.cause?.text || article.infobox.causes?.text, 'causes', 260);
	}

	let locationsWithheld = false;

	withProfilesTransaction((tx) => {
		updateProfileFieldsTracked(
			profileId,
			{
				summary: nextSummary,
				startDate: nextStartDate,
				endDate: nextEndDate,
				metadata: metaPatch,
			},
			undefined,
			'wikipedia-local',
		);

		const srId = upsertSourceRecord(
			{
				corpus: 'wikipedia-local',
				sourceRef: `wikipedia:${article.pageName}`,
				sourceUrl: article.canonicalUrl,
				title: article.title,
				publishedDate: nextStartDate,
				excerpt: article.leadSummary.slice(0, 600),
				metadata: {
					articleId: article.articleId,
					kiwixUrl: article.kiwixUrl,
				},
			},
			tx,
		);

		// Identifiers — skip bare successor-article URL on redirect collapses
		if (!successorRedirect) {
			addIdentifier(
				{
					profileId,
					scheme: 'url',
					value: article.canonicalUrl,
					sourceCorpus: 'wikipedia-local',
				},
				tx,
			);
			counts.identifiers += 1;
		}

		const tradedBox = article.infobox['traded as'];
		const tradedRaw = [tradedBox?.text || '', tradedBox?.rawHtml || ''].join('\n');
		for (const ticker of parseInfoboxTradedAsTickers(tradedRaw)) {
			addIdentifier(
				{
					profileId,
					scheme: 'ticker',
					value: ticker,
					sourceCorpus: 'wikipedia-local',
				},
				tx,
			);
			counts.identifiers += 1;
			fieldsUpdated.push('ticker');
		}

		// Aliases — never attach the surviving successor's Wikipedia title onto a
		// historical predecessor that resolved via redirect (E&W ↛ "Ernst & Young").
		const aliasCandidates = new Set<string>();
		if (
			article.title &&
			normalizeText(article.title) !== normalizeText(profileName) &&
			!successorRedirect
		) {
			aliasCandidates.add(article.title);
		}
		if (article.birthName && normalizeText(article.birthName) !== normalizeText(profileName)) {
			aliasCandidates.add(article.birthName);
		}
		const infoboxBleedRe =
			/\b(?:Type\s+(?:Public|Private)|Traded\s+as|Industry\s+[A-Z]|Founded\s+\d{4}|Headquarters\s+[A-Z]|Predecessor\s+[A-Z]|President\s+[A-Z]|Established\s+\d{4})\b/;
		for (const k of ['formerly', 'former name', 'other names', 'trading name', 'also known as']) {
			for (const item of article.infobox[k]?.items || []) {
				const trimmed = item.trim();
				if (trimmed.length >= 3 && trimmed.length <= 75 && !infoboxBleedRe.test(trimmed)) {
					aliasCandidates.add(trimmed);
				}
			}
		}
		for (const al of aliasCandidates) {
			const added = addAlias(
				{
					profileId,
					alias: al,
					aliasKind: 'name',
					confidence: 0.95,
					sourceCorpus: 'wikipedia-local',
				},
				tx,
			);
			if (added) counts.aliases += 1;
		}
		if (counts.aliases > 0) fieldsUpdated.push('aliases');

		// Locations (birthplace, residence, headquarters, location, military bases)
		const locEntries: Array<{ raw: string; role: 'hq' | 'residence' | 'branch' | 'event_site' | 'associated' }> = [];
		if (article.birthPlace) {
			locEntries.push({ raw: article.birthPlace, role: 'residence' });
		}
		if (article.infobox.origin?.text) {
			const clean = extractLocationFromInfoboxText(article.infobox.origin.text);
			if (clean) locEntries.push({ raw: clean, role: 'residence' });
		}
		if (article.infobox.residence?.text) {
			const clean = extractLocationFromInfoboxText(article.infobox.residence.text);
			if (clean) locEntries.push({ raw: clean, role: 'residence' });
		}
		if (article.infobox.headquarters?.text) {
			const clean = extractLocationFromInfoboxText(article.infobox.headquarters.text);
			if (clean) locEntries.push({ raw: clean, role: 'hq' });
		}
		if (article.infobox.location?.text) {
			const clean = extractLocationFromInfoboxText(article.infobox.location.text);
			if (clean) locEntries.push({ raw: clean, role: profileType === 'historic_event' ? 'event_site' : 'hq' });
		}
		if (article.infobox.campus?.text) {
			const clean = extractLocationFromInfoboxText(article.infobox.campus.text);
			if (clean) locEntries.push({ raw: clean, role: 'hq' });
		}

		if (allowLocationUpdate) {
			for (const le of locEntries) {
				const parts = parseAddressParts(le.raw);
				addLocation(
					{
						profileId,
						raw: le.raw,
						city: parts.city,
						county: parts.county,
						state: parts.state,
						country: parts.country,
						role: le.role,
						sourceCorpus: 'wikipedia-local',
					},
					tx,
				);
				counts.locations += 1;
			}
			if (counts.locations > 0) fieldsUpdated.push('locations');
		} else if (locEntries.length > 0) {
			locationsWithheld = true;
		}

		// Person-specific enrichments: Education, Employment / Title orgs, Military service
		if (profileType === 'person') {
			// Education / Alma mater — never mint degree-only tokens (BCom, MBA, J.D., …)
			const eduByNorm = new Map<string, { name: string; degrees: string[] }>();
			for (const k of ['education', 'alma mater']) {
				const row = article.infobox[k];
				if (!row) continue;
				const preferred = row.links.length ? row.links : row.items;
				for (const item of preferred.slice(0, 6)) {
					const degrees = extractParentheticalDegrees(item);
					const clean = stripParentheticalDegrees(item)
						.replace(/\([^)]*\)/g, ' ')
						.replace(/\s+/g, ' ')
						.trim();
					if (!clean || clean.length < 4 || clean.length > 90) continue;
					if (shouldRefuseEducationInstitutionMint(clean) || isAcademicDegreeOnlyToken(clean)) continue;
					const norm = normalizeText(clean);
					if (!norm) continue;
					const prev = eduByNorm.get(norm);
					if (prev) {
						for (const d of degrees) {
							if (!prev.degrees.some((x) => normalizeText(x) === normalizeText(d))) {
								prev.degrees.push(d);
							}
						}
					} else {
						eduByNorm.set(norm, { name: clean, degrees: [...degrees] });
					}
				}
			}
			for (const { name: edu, degrees } of eduByNorm.values()) {
				const eduPropText = [article.infobox.education?.text, article.infobox['alma mater']?.text]
					.filter(Boolean)
					.join(' ; ');
				const dates = extractOrgDatesFromWiki(edu, 'education', eduPropText, article.bodyText, article.leadSummary);
				const degreeLabels = degrees.map(formatAcademicDegreeLabel).filter(Boolean);
				const degreeNote = degreeLabels.length ? degreeLabels.join('; ') : '';
				addPersonEmployment(
					{
						personIdOrSlug: profileId,
						orgName: edu,
						orgCategory: 'education',
						role: degreeNote ? `Alumni · ${degreeNote}` : 'Alumni',
						startDate: dates.startDate,
						endDate: dates.endDate,
						isCurrent: dates.isCurrent,
						sourceCorpus: 'wikipedia-local',
						notes: degreeNote
							? `${degreeNote}, ${edu} (Wikipedia infobox education on ${article.title}).`
							: `Wikipedia infobox education (${article.title})`,
					},
					tx,
				);
				counts.employments += 1;
			}

			// Employer / Organizations / Title
			const empSeen = new Set<string>();
			for (const k of ['employer', 'employers', 'organizations', 'organization', 'board member of']) {
				const row = article.infobox[k];
				if (!row) continue;
				const preferred = row.links.length ? row.links : row.items;
				for (const item of preferred.slice(0, 5)) {
					const clean = item.replace(/\([^)]*\)/g, '').trim();
					if (clean.length < 3 || clean.length > 80) continue;
					const norm = normalizeText(clean);
					if (empSeen.has(norm) || norm === normalizeText(profileName)) continue;
					empSeen.add(norm);
					const dates = extractOrgDatesFromWiki(clean, 'employment', row.text, article.bodyText, article.leadSummary);
					addPersonEmployment(
						{
							personIdOrSlug: profileId,
							orgName: clean,
							orgCategory: classifyOrgType(clean),
							role: k === 'board member of' ? 'Board member' : null,
							startDate: dates.startDate,
							endDate: dates.endDate,
							isCurrent: dates.isCurrent,
							sourceCorpus: 'wikipedia-local',
							notes: `Wikipedia infobox ${k} (${article.title})`,
						},
						tx,
					);
					counts.employments += 1;
				}
			}

			if (article.infobox.title?.items) {
				for (const item of article.infobox.title.items.slice(0, 3)) {
					const { role, org } = cleanRoleEntityPair(item);
					if (org && org.length >= 3 && org.length <= 75) {
						const norm = normalizeText(org);
						if (!empSeen.has(norm) && norm !== normalizeText(profileName)) {
							empSeen.add(norm);
							const dates = extractOrgDatesFromWiki(
								org,
								'employment',
								article.infobox.title.text,
								article.bodyText,
								article.leadSummary,
							);
							addPersonEmployment(
								{
									personIdOrSlug: profileId,
									orgName: org,
									orgCategory: classifyOrgType(org),
									role: role || 'Executive / Title',
									startDate: dates.startDate,
									endDate: dates.endDate,
									isCurrent: dates.isCurrent,
									sourceCorpus: 'wikipedia-local',
									notes: `Wikipedia infobox title (${article.title})`,
								},
								tx,
							);
							counts.employments += 1;
						}
					}
				}
			}

			// Military service branch / commands
			const milBranch = article.infobox.branch?.text || article.infobox['service branch']?.text;
			if (milBranch && milBranch.length >= 3 && milBranch.length <= 90) {
				const years = article.infobox['years of service']?.text || '';
				const ym = years.match(/(\d{4})\s*[–-]\s*(\d{4}|present)/i);
				addPersonEmployment(
					{
						personIdOrSlug: profileId,
						orgName: milBranch.split(/[,;\n]/)[0].trim(),
						orgCategory: 'government',
						role: article.infobox.rank?.text ? `Military (${article.infobox.rank.text})` : 'Military service',
						startDate: ym ? ym[1] : null,
						endDate: ym && ym[2] !== 'present' ? ym[2] : null,
						sourceCorpus: 'wikipedia-local',
						notes: `Wikipedia military service (${years || article.title})`,
					},
					tx,
				);
				counts.employments += 1;
			}
			if (counts.employments > 0) fieldsUpdated.push('employmentHistory');
		} else if (
			profileType === 'firm' ||
			profileType === 'education' ||
			profileType === 'nonprofit' ||
			profileType === 'medical_hospital' ||
			profileType === 'government'
		) {
			// Link founders & key people (as person profiles)
			for (const k of ['founder', 'founders', 'key people']) {
				const row = article.infobox[k];
				if (!row) continue;
				const people = (row.links.length ? row.links : row.items).slice(0, 4);
				for (const pRaw of people) {
					const { name: personName, title: personTitle } = splitPersonNameAndTitle(pRaw);
					const clean = personName.trim();
					// Skip title-only / legal-role-only rows ("CEO", "Chief Operating Officer", "UBO") — not people.
					// Note: multi-word titles HAVE spaces — do not treat "includes space" as proof of a person.
					if (!clean || clean.length < 4 || clean.length > 60) continue;
					if (
						/^(board\s+chair(?:man|woman|person)?|chairman|ceo|cfo|coo|cto|cio|cmo|president|director|executive|founder|ubo|trustee|grantor|grantee)$/i.test(
							clean,
						) ||
						/^chief\s+(?:executive|operating|financial|commercial|investment|technology|information|marketing|creative|design|legal)\s+officer$/i.test(
							clean,
						)
					) {
						continue;
					}
					// Prefer real people with ≥2 name tokens (first + last).
					if (!clean.includes(' ')) continue;
					// Never mint person stubs whose cleaned name still embeds role tokens
					// (scraper/NER false positives like "Nikita Prudnikov UBO").
					if (/\b(ubo|beneficial\s+owner|trustee|grantor|grantee)\b/i.test(clean)) continue;
					const personProf = upsertProfile(
						{
							profileType: 'person',
							name: clean,
							sourceCorpus: 'wikipedia-local',
						},
						tx,
					);
					const roleLabel = k.startsWith('founder')
						? 'Founder'
						: personTitle || 'Key executive';
					// Prefer employed_by for Key executive / UBO-style titles so Ownership stays clean.
					const relationType =
						/^(ubo|beneficial\s+owner|ultimate\s+beneficial\s+owner)$/i.test(roleLabel)
							? 'business_tie'
							: 'affiliated_with';
					upsertProfileLink(
						{
							fromProfileId: personProf.id,
							toProfileId: profileId,
							relationType,
							roleLabel,
							status: 'verified',
							confidence: 0.9,
							angle: 'corporate',
							sourceCorpus: 'wikipedia-local',
							sourceRecordId: srId,
							evidenceNote: `Wikipedia infobox ${k} on ${article.title}`,
						},
						tx,
					);
					counts.links += 1;
				}
			}

			// Link parent, subsidiaries, predecessor & successor
			const GENERIC_INFOBOX_ORG_NAMES = new Set([
				'employees',
				'employee',
				'employee owned',
				'employee ownership',
				'partners',
				'managing partners',
				'general partners',
				'limited partners',
				'shareholders',
				'stockholders',
				'members',
				'policyholders',
				'depositors',
				'founders',
				'management',
				'management and employees',
				'executives',
				'board of directors',
				'trustees',
				'public',
				'publicly traded',
				'private',
				'privately held',
				'private equity',
				'family',
				'family owned',
				'various',
				'multiple',
				'other',
				'others',
				'none',
				'unknown',
				'self',
				'independent',
				'owners',
				'owner',
				'investors',
				'institutional investors',
				'subsidiaries',
				'divisions',
				'parent',
				'holdings',
			]);
			for (const k of ['parent', 'owner', 'subsidiaries', 'predecessor', 'successor']) {
				const row = article.infobox[k];
				if (!row) continue;
				const orgs = (row.links.length ? row.links : row.items).slice(0, 4);
				for (const oRaw of orgs) {
					const clean = oRaw.replace(/\([^)]*\)/g, '').trim();
					const normClean = normalizeText(clean);
					if (clean.length < 3 || clean.length > 75 || normClean === normalizeText(profileName)) continue;
					if (
						GENERIC_INFOBOX_ORG_NAMES.has(normClean) ||
						/^(?:list of|see |various |multiple |former |other |publicly |privately |employee[- ]owned|\d+(?:\.\d+)?%)/i.test(clean)
					) {
						continue;
					}
					const orgProf = upsertProfile(
						{
							profileType: classifyOrgType(clean),
							name: clean,
							sourceCorpus: 'wikipedia-local',
						},
						tx,
					);
					const roleMap: Record<string, string> = {
						subsidiaries: 'Subsidiary',
						parent: 'Parent / Owner',
						owner: 'Parent / Owner',
						predecessor: 'Predecessor',
						successor: 'Successor',
					};
					upsertProfileLink(
						{
							fromProfileId: k === 'subsidiaries' || k === 'successor' ? profileId : orgProf.id,
							toProfileId: k === 'subsidiaries' || k === 'successor' ? orgProf.id : profileId,
							relationType: 'business_tie',
							roleLabel: roleMap[k] || k,
							status: 'verified',
							confidence: 0.9,
							angle: 'corporate',
							sourceCorpus: 'wikipedia-local',
							sourceRecordId: srId,
							evidenceNote: `Wikipedia infobox ${k} on ${article.title}`,
						},
						tx,
					);
					counts.links += 1;
				}
			}
			if (counts.links > 0) fieldsUpdated.push('links');
		}

		// Timeline entries (birth/founding, death/defunct, career milestones).
		// Gate Born:/Died: to person profiles — org articles sometimes mis-parse founded years as bday.
		if (profileType === 'person' && article.birthDate) {
			upsertTimelineEntry(
				{
					profileId,
					eventDate: article.birthDate,
					title: `Born: ${article.birthName || article.title}${article.birthPlace ? ` (${article.birthPlace})` : ''}`,
					summary: article.infobox.born?.text || article.leadSummary.slice(0, 240),
					angle: 'general',
					entryKind: 'milestone',
					geoLabel: article.birthPlace,
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: 'wiki:born',
				},
				tx,
			);
			counts.timelineEntries += 1;
		} else if (foundedDate && !successorRedirect) {
			upsertTimelineEntry(
				{
					profileId,
					eventDate: foundedDate,
					title: `Founded / established (${article.title})`,
					summary: article.infobox.founded?.text || article.leadSummary.slice(0, 240),
					angle: 'corporate',
					entryKind: 'milestone',
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: 'wiki:founded',
				},
				tx,
			);
			counts.timelineEntries += 1;
		} else if (profileType !== 'person' && article.birthDate && !successorRedirect) {
			// Mis-tagged org "birth" → founding milestone (never "Born:").
			upsertTimelineEntry(
				{
					profileId,
					eventDate: article.birthDate,
					title: `Founded / established (${article.title})`,
					summary: article.infobox.born?.text || article.leadSummary.slice(0, 240),
					angle: 'corporate',
					entryKind: 'milestone',
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: 'wiki:founded-from-birthdate',
				},
				tx,
			);
			counts.timelineEntries += 1;
		}

		if (profileType === 'person' && article.deathDate) {
			upsertTimelineEntry(
				{
					profileId,
					eventDate: article.deathDate,
					title: `Died: ${article.title}`,
					summary: article.infobox.died?.text || '',
					angle: 'general',
					entryKind: 'milestone',
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: 'wiki:died',
				},
				tx,
			);
			counts.timelineEntries += 1;
		} else if (profileType !== 'person' && defunctDate && !successorRedirect) {
			upsertTimelineEntry(
				{
					profileId,
					eventDate: defunctDate,
					title: `Dissolved / merged / ended (${article.title})`,
					summary:
						article.infobox.defunct?.text ||
						article.infobox.dissolved?.text ||
						'',
					angle: 'corporate',
					entryKind: 'milestone',
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: 'wiki:defunct',
				},
				tx,
			);
			counts.timelineEntries += 1;
		}

		// Clamp Wikipedia body milestones to the predecessor profile's end_date so
		// redirect targets (Ernst & Whinney → Ernst & Young) cannot dump Capgemini /
		// Wirecard / FRC-fine eras onto the historical stub.
		const nameNeedle = normalizeText(profileName);
		for (const ms of article.datedMilestones) {
			const msYear = extractYear4FromDate(ms.date);
			if (profileEndYear != null && msYear != null && msYear > profileEndYear) continue;
			if (
				successorRedirect &&
				nameNeedle.length >= 6 &&
				!normalizeText(ms.summary || '').includes(nameNeedle) &&
				!normalizeText(ms.title || '').includes(nameNeedle)
			) {
				continue;
			}
			upsertTimelineEntry(
				{
					profileId,
					eventDate: ms.date,
					title: ms.title,
					summary: ms.summary,
					angle: profileType === 'firm' ? 'corporate' : 'general',
					entryKind: 'milestone',
					sourceCorpus: 'wikipedia-local',
					sourceRecordId: srId,
					dedupeHint: `wiki:ms:${ms.date}`,
				},
				tx,
			);
			counts.timelineEntries += 1;
		}
		if (counts.timelineEntries > 0) fieldsUpdated.push('timeline');
	});

	return { fieldsUpdated: [...new Set(fieldsUpdated)], countsAdded: counts, locationsWithheld };
}


/** Mirror autoResearchPipeline: CAD/staging/thin persons must not bare-name Wikipedia. */
function isNameCollisionSensitiveEnrichCtx(ctx: ProfileIdentityContext): boolean {
	const detail = getProfileDetail(ctx.profileId);
	if (!detail || detail.profile.profileType !== 'person') return false;
	const meta =
		detail.profile.metadata && typeof detail.profile.metadata === 'object'
			? (detail.profile.metadata as Record<string, unknown>)
			: {};
	const ek = String(meta.entityKind || '');
	if (/cad_owner|cad_joint|person_staging|collision_fence|person_incomplete/i.test(ek)) return true;
	if (
		meta.stagingStub === true ||
		meta.thinStub === true ||
		meta.situsSoft === true ||
		meta.RequireBeforeEdge === true ||
		meta.highNameCollisionRisk === true ||
		meta.cadOwnerRaw ||
		meta.cadParcelId ||
		meta.cadAddress ||
		meta.dcadSource
	) {
		return true;
	}
	return false;
}

async function enrichFromLocalWikipedia(
	ctx: ProfileIdentityContext,
	kiwixBaseUrl: string,
	opts: { bypassSummaryLock?: boolean } = {},
): Promise<EnrichSourceOutcome> {
	const counts = emptyCounts();
	// CAD/staging/thin name stubs: refuse bare-name Wikipedia/Kiwix (famous homonyms).
	// Only proceed when a Wikipedia/Wikidata URL or QID is already curated on the card.
	if (ctx.profileType === 'person' && isNameCollisionSensitiveEnrichCtx(ctx)) {
		const hasCuratedWiki = (ctx.identifiers || []).some(
			(i) =>
				(i.scheme === 'url' && /wikipedia\.org\/wiki\//i.test(i.value)) ||
				(i.scheme === 'wikidata' && /^Q\d+/i.test(String(i.value || ''))),
		);
		if (!hasCuratedWiki) {
			return {
				source: 'wikipedia_local',
				status: 'not_found',
				fieldsUpdated: [],
				countsAdded: counts,
				note: 'Skipped Wikipedia name-search for CAD/staging/thin person (famous-homonym gate); no curated wiki/QID on card.',
			};
		}
	}
	const searchQueries: string[] = [ctx.name];
	if (ctx.profileType === 'person' && ctx.firmsAndAssociates[0]) {
		searchQueries.push(`${ctx.name} ${ctx.firmsAndAssociates[0]}`);
	} else if (ctx.profileType === 'person' && ctx.locations[0]?.city) {
		searchQueries.push(`${ctx.name} ${ctx.locations[0].city}`);
	}

	const candidateLinks = new Map<string, KiwixSearchHit>();
	// Prefer known Wikipedia / Wikidata anchors BEFORE bare-name direct slug.
	// Bare "Björn Rosengren" resolves to the politician; ABB CEO cards carry the
	// businessman URL / Q24018216 — without seeding those first, identity rejects all hits.
	const knownWikiUrls: string[] = [];
	for (const id of ctx.identifiers) {
		if (id.scheme === 'url' && /wikipedia\.org\/wiki\//i.test(id.value)) {
			knownWikiUrls.push(id.value);
		}
	}
	for (const url of knownWikiUrls) {
		const link = wikipediaUrlToKiwixLink(url);
		if (link && !candidateLinks.has(link)) {
			const titleGuess = decodeURIComponent(
				(url.match(/\/wiki\/([^#?]+)/i)?.[1] || '').replace(/_/g, ' '),
			);
			candidateLinks.set(link, { title: titleGuess || ctx.name, link });
		}
	}
	// Try direct exact Wikipedia article path so e.g. "Bell Textron" hits /Bell_Textron before search results like "Textron"
	const directSlug = ctx.name.trim().replace(/\s+/g, '_');
	if (directSlug.length >= 3 && !/[/?#]/.test(directSlug)) {
		const directLink = `/content/wikipedia_en_all_maxi/${encodeURIComponent(directSlug)}`;
		if (!candidateLinks.has(directLink)) {
			candidateLinks.set(directLink, { title: ctx.name, link: directLink });
		}
	}
	for (const q of searchQueries) {
		const hits = await searchKiwixWikipedia(q, kiwixBaseUrl, 6);
		for (const h of hits) {
			if (!candidateLinks.has(h.link)) candidateLinks.set(h.link, h);
		}
		if (candidateLinks.size >= 8) break;
	}

	if (candidateLinks.size === 0) {
		return {
			source: 'wikipedia_local',
			status: 'not_found',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'No matching local Wikipedia article found.',
		};
	}

	let bestValidated: { article: ParsedWikiArticle; evalRes: ReturnType<typeof evaluateIdentityMatch> } | null = null;
	let bestNameOnly: { article: ParsedWikiArticle; evalRes: ReturnType<typeof evaluateIdentityMatch> } | null = null;

	// Inspect top 5 candidate articles to find a validated match
	let inspected = 0;
	for (const hit of candidateLinks.values()) {
		if (inspected >= 5) break;
		inspected += 1;

		const article = await fetchAndParseKiwixArticle(hit.link, kiwixBaseUrl);
		if (!article || article.isDisambiguation) continue;

		const candInput = buildWikiCandidateInput(article);
		const evalRes = evaluateIdentityMatch(ctx, candInput);

		if (evalRes.decision === 'validated_merge') {
			if (!bestValidated || evalRes.score > bestValidated.evalRes.score) {
				bestValidated = { article, evalRes };
			}
			// High-confidence exact match validated -> stop early
			if (evalRes.score >= 0.9) break;
		} else if (evalRes.decision === 'name_only_note') {
			if (!bestNameOnly || evalRes.score > bestNameOnly.evalRes.score) {
				bestNameOnly = { article, evalRes };
			}
		}
	}

	if (bestValidated) {
		const allowLocationUpdate = hasStrongLocationAlignments(bestValidated.evalRes, 2);
		const applied = applyValidatedWikipediaEnrichment(
			ctx.profileId,
			ctx.profileType,
			ctx.name,
			bestValidated.article,
			allowLocationUpdate,
			Boolean(opts.bypassSummaryLock),
		);
		const strongCount = countStrongLocationAlignments(bestValidated.evalRes);
		const locNote = applied.locationsWithheld
			? ` Location update skipped (${strongCount}/2 strong alignments required).`
			: '';
		return {
			source: 'wikipedia_local',
			status: 'merged',
			candidateTitle: bestValidated.article.title,
			candidateUrl: bestValidated.article.canonicalUrl,
			evaluation: bestValidated.evalRes,
			fieldsUpdated: applied.fieldsUpdated,
			countsAdded: applied.countsAdded,
			note: `${bestValidated.evalRes.rationale}${locNote}`.trim(),
		};
	}

	if (bestNameOnly) {
		// STRICT RULE: Name-only match -> DO NOT MERGE ANY DATA! Record a reviewable note only.
		const art = bestNameOnly.article;
		const ev = bestNameOnly.evalRes;
		upsertAlignmentCandidate({
			dedupeKey: sha256Key(['possible_match_name_only', ctx.profileId, 'wikipedia-local', art.pageName]),
			alignmentKind: 'possible_match_name_only',
			leftProfileId: ctx.profileId,
			rightProfileId: null,
			score: ev.score,
			cautionTier: 'observation',
			rationale: `${ev.rationale} ${ev.missingValidationHint || ''}`.trim(),
			evidence: [
				{
					corpus: 'wikipedia-local',
					label: `Wikipedia: ${art.title}`,
					url: art.canonicalUrl,
					sourceRef: `wikipedia:${art.pageName}`,
					snippet: art.leadSummary.slice(0, 260),
				},
			],
		});
		counts.notes += 1;
		return {
			source: 'wikipedia_local',
			status: 'name_only_note',
			candidateTitle: art.title,
			candidateUrl: art.canonicalUrl,
			evaluation: ev,
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Name-only match found on Wikipedia; held as possible_match_name_only note (nothing merged).',
		};
	}

	return {
		source: 'wikipedia_local',
		status: 'not_found',
		fieldsUpdated: [],
		countsAdded: counts,
		note: 'Local Wikipedia candidates did not pass identity or date validation.',
	};
}

async function enrichFromBrokercheck(ctx: ProfileIdentityContext): Promise<EnrichSourceOutcome> {
	const counts = emptyCounts();
	if (ctx.profileType !== 'person') {
		return {
			source: 'brokercheck',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'BrokerCheck applies to person profiles with FINRA CRD.',
		};
	}

	const crdIdent = ctx.identifiers.find((i) => i.scheme === 'finra_crd');
	if (!crdIdent) {
		return {
			source: 'brokercheck',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'No FINRA CRD identifier on profile.',
		};
	}

	const res = await lookupBrokercheckIndividual({ crd: crdIdent.value, includeAdviserInfo: true });
	if (!res.ok || !res.result.profile) {
		const errNote = String(res.result.error || 'BrokerCheck lookup failed');
		// Confirmed empty individual hit (not a transport failure / firm-CRD remap):
		// stamp NotInScope so header chrome uses scoped FINRA: NOT IN SCOPE instead of bare stub FINRA.
		const isConfirmedMiss =
			/no brokercheck individual hit/i.test(errNote) && String(res.result.crdKind || '') !== 'firm';
		if (isConfirmedMiss) {
			const now = new Date().toISOString();
			updateProfileFieldsTracked(
				ctx.profileId,
				{
					metadata: {
						finraBcScope: 'NotInScope',
						finraIaScope: 'NotInScope',
						finraLastSyncedAt: now,
						lastBrokercheckEnrichedAt: now,
					},
				},
				undefined,
				'finra-brokercheck',
			);
			return {
				source: 'brokercheck',
				status: 'merged',
				fieldsUpdated: ['metadata.finraBcScope', 'metadata.finraIaScope'],
				countsAdded: counts,
				note: `${errNote} — recorded finraBcScope/finraIaScope=NotInScope for CRD header chrome.`,
			};
		}
		return {
			source: 'brokercheck',
			status: 'error',
			fieldsUpdated: [],
			countsAdded: counts,
			note: errNote,
		};
	}

	const bc = res.result.profile as Record<string, unknown>;
	const ia = (res.result.adviserInfo as Record<string, unknown> | undefined) || null;
	const bcName = String(bc.name || ctx.name);
	const brokercheckUrl = String(bc.brokercheckUrl || `https://brokercheck.finra.org/individual/summary/${crdIdent.value}`);

	const allEmployments: BrokercheckEmployment[] = [
		...(Array.isArray(bc.employments) ? (bc.employments as BrokercheckEmployment[]) : []),
		...(ia && Array.isArray(ia.employments) ? (ia.employments as BrokercheckEmployment[]) : []),
	];
	const allExams: BrokercheckExam[] = [
		...(Array.isArray(bc.exams) ? (bc.exams as BrokercheckExam[]) : []),
	];
	const otherNames = [
		...(Array.isArray(bc.otherNames) ? bc.otherNames.map(String) : []),
		...(ia && Array.isArray(ia.otherNames) ? ia.otherNames.map(String) : []),
	];
	const empFirms = [...new Set(allEmployments.map((e) => String(e.firmName || '').trim()).filter(Boolean))];
	const empLocs = [
		...new Set(allEmployments.map((e) => [e.city, e.state].filter(Boolean).join(', ')).filter(Boolean)),
	];

	// Validate via evaluateIdentityMatch (auto-validates via shared_identifier finra_crd!)
	const evalRes = evaluateIdentityMatch(ctx, {
		candidateName: bcName,
		candidateAliases: otherNames,
		candidateIdentifiers: [{ scheme: 'finra_crd', value: crdIdent.value }],
		candidateFirms: empFirms,
		candidateLocations: empLocs,
		candidateText: `FINRA CRD ${crdIdent.value} ${bcName} ${empFirms.join(' ')} ${empLocs.join(' ')}`,
	});

	if (evalRes.decision !== 'validated_merge') {
		return {
			source: 'brokercheck',
			status: 'skipped',
			candidateTitle: bcName,
			candidateUrl: brokercheckUrl,
			evaluation: evalRes,
			fieldsUpdated: [],
			countsAdded: counts,
		};
	}

	const allowLocationUpdate = hasStrongLocationAlignments(evalRes, 2);
	const fieldsUpdated: string[] = [];

	withProfilesTransaction((tx) => {
		const detail = getProfileDetail(ctx.profileId);
		const prevMeta = detail?.profile.metadata || {};
		const prevCorpora = Array.isArray(prevMeta.corpora) ? prevMeta.corpora.map(String) : [];
		const nextCorpora = prevCorpora.includes('finra-brokercheck')
			? prevCorpora
			: [...prevCorpora, 'finra-brokercheck'];

		const summaryParts: string[] = [];
		if (bc.bcScope) summaryParts.push(`BrokerCheck scope: ${String(bc.bcScope)}`);
		if (bc.iaScope) summaryParts.push(`IA scope: ${String(bc.iaScope)}`);
		if (bc.daysInIndustry) summaryParts.push(`Days in industry: ${String(bc.daysInIndustry)}`);
		if (bc.disclosureCount != null) summaryParts.push(`Disclosures: ${String(bc.disclosureCount)}`);
		if (allEmployments.length) summaryParts.push(`Recorded firm registrations: ${allEmployments.length}`);

		// Preserve any custom summary; only seed a stub when empty/tiny.
		const nextSummary =
			detail && detail.profile.summary.trim().length >= 40
				? detail.profile.summary
				: summaryParts.length
					? `${bcName} (FINRA CRD# ${crdIdent.value}). ${summaryParts.join(' · ')}.`
					: detail?.profile.summary;

		if (detail && nextSummary && nextSummary !== detail.profile.summary) {
			fieldsUpdated.push('summary');
		}

		const examLabels = allExams
			.slice(0, 14)
			.map((ex) => {
				const d = normalizeIsoDate(ex.takenDate).date;
				return [ex.category, ex.name, d ? `(${d})` : ''].filter(Boolean).join(' ');
			})
			.filter(Boolean);
		const regStates = Array.isArray(bc.registeredStates)
			? [
					...new Set(
						(bc.registeredStates as Array<Record<string, unknown>>)
							.map((s) => String(s.state || s.name || s || '').trim())
							.filter(Boolean),
					),
				].slice(0, 30)
			: [];
		const regSros = Array.isArray(bc.registeredSROs)
			? (bc.registeredSROs as Array<Record<string, unknown>>)
					.map((s) => String(s.sro || s.name || s || '').trim())
					.filter(Boolean)
					.slice(0, 15)
			: [];

		updateProfileFieldsTracked(
			ctx.profileId,
			{
				summary: nextSummary,
				metadata: {
					corpora: nextCorpora,
					brokercheckUrl,
					finraBcScope: bc.bcScope || null,
					finraIaScope: bc.iaScope || null,
					finraDaysInIndustry: bc.daysInIndustry ?? null,
					finraDisclosureCount: bc.disclosureCount ?? 0,
					finraExams: examLabels.length ? examLabels : undefined,
					finraRegisteredStates: regStates.length ? regStates : undefined,
					finraRegisteredSROs: regSros.length ? regSros : undefined,
					lastBrokercheckEnrichedAt: new Date().toISOString(),
				},
			},
			undefined,
			'finra-brokercheck',
		);

		const srId = upsertSourceRecord(
			{
				corpus: 'finra-brokercheck',
				sourceRef: `finra:crd:${crdIdent.value}`,
				sourceUrl: brokercheckUrl,
				title: `FINRA BrokerCheck: ${bcName} (CRD# ${crdIdent.value})`,
				excerpt: summaryParts.join(' · '),
			},
			tx,
		);

		addIdentifier(
			{
				profileId: ctx.profileId,
				scheme: 'url',
				value: brokercheckUrl,
				sourceCorpus: 'finra-brokercheck',
			},
			tx,
		);
		counts.identifiers += 1;

		for (const on of [...new Set(otherNames)]) {
			if (on.trim().length >= 3) {
				const added = addAlias(
					{
						profileId: ctx.profileId,
						alias: on.trim(),
						aliasKind: 'former_name',
						confidence: 0.98,
						sourceCorpus: 'finra-brokercheck',
					},
					tx,
				);
				if (added) counts.aliases += 1;
			}
		}
		if (counts.aliases > 0) fieldsUpdated.push('aliases');

		const seenEmp = new Set<string>();
		for (const emp of allEmployments) {
			const firmName = String(emp.firmName || '').trim();
			if (!firmName) continue;
			const startDate = normalizeIsoDate(emp.begin).date;
			const endDate = normalizeIsoDate(emp.end).date;
			const dedupe = `${normalizeText(firmName)}|${startDate || ''}|${endDate || ''}`;
			if (seenEmp.has(dedupe)) continue;
			seenEmp.add(dedupe);

			const loc = [emp.city, emp.state].filter(Boolean).join(', ');
			const isCurrent = emp.source === 'current' || emp.source === 'currentIA';
			const added = addPersonEmployment(
				{
					personIdOrSlug: ctx.profileId,
					orgName: firmName,
					orgCategory: 'firm',
					role: emp.source.includes('IA') ? 'Investment Adviser Representative' : 'Registered Representative',
					startDate,
					endDate,
					isCurrent,
					location: loc || null,
					sourceCorpus: 'finra-brokercheck',
					notes: `BrokerCheck CRD# ${crdIdent.value}${emp.firmId ? ` · Firm CRD# ${emp.firmId}` : ''}`,
					skipLocationUpdate: !allowLocationUpdate,
					skipOrgLocationUpdate: true,
				},
				tx,
			);
			counts.employments += 1;
			if (loc && allowLocationUpdate) counts.locations += 1;
			if (added && emp.firmId) {
				addIdentifier(
					{
						profileId: added.orgProfile.id,
						scheme: 'finra_crd',
						value: emp.firmId,
						sourceCorpus: 'finra-brokercheck',
					},
					tx,
				);
			}
		}
		if (counts.employments > 0) fieldsUpdated.push('employmentHistory');
		if (counts.locations > 0) fieldsUpdated.push('locations');

		for (const ex of allExams.slice(0, 12)) {
			const exDate = normalizeIsoDate(ex.takenDate).date;
			const label = [ex.category, ex.name].filter(Boolean).join(' — ');
			if (!label) continue;
			upsertTimelineEntry(
				{
					profileId: ctx.profileId,
					eventDate: exDate,
					title: `FINRA Exam Passed: ${label}`,
					summary: `Scope: ${ex.scope || ex.kind} (CRD# ${crdIdent.value})`,
					angle: 'regulatory_finra',
					entryKind: 'milestone',
					sourceCorpus: 'finra-brokercheck',
					sourceRecordId: srId,
					dedupeHint: `exam:${ex.category || ex.name}:${exDate || ''}`,
				},
				tx,
			);
			counts.timelineEntries += 1;
		}
		if (counts.timelineEntries > 0) fieldsUpdated.push('timeline');
	});

	return {
		source: 'brokercheck',
		status: 'merged',
		candidateTitle: bcName,
		candidateUrl: brokercheckUrl,
		evaluation: evalRes,
		fieldsUpdated: [...new Set(fieldsUpdated)],
		countsAdded: counts,
		note: evalRes.rationale,
	};
}

/**
 * Enrich a FINRA-registered firm profile with all current and previous connected individuals
 * from local Redis `firm-connections:firm:{crd}` (no Vercel HTTP).
 */
async function enrichFirmFromFinraConnections(ctx: ProfileIdentityContext): Promise<EnrichSourceOutcome> {
	const counts = emptyCounts();
	if (ctx.profileType !== 'firm') {
		return {
			source: 'brokercheck',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Firm connections lookup applies to firm profiles.',
		};
	}
	const crdIdent = ctx.identifiers.find((i) => i.scheme === 'finra_crd');
	if (!crdIdent) {
		return {
			source: 'brokercheck',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'No FINRA CRD identifier on firm profile.',
		};
	}

	const firmCrd = String(crdIdent.value).replace(/\D/g, '');
	if (!firmCrd) {
		return {
			source: 'brokercheck',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Invalid FINRA CRD identifier on firm profile.',
		};
	}

	// Step A: Ingest full merged firm dossier (HQ/mailing addresses, direct owners/officers, approval date, disclosures)
	let firmDetailNote = '';
	try {
		const fd = await ingestFirmDetailsFromVisualizer(firmCrd, { profileIdOverride: ctx.profileId });
		if (fd.found) {
			counts.locations += fd.locationsAdded;
			counts.links += fd.ownersLinked;
			counts.aliases += fd.aliasesAdded;
			counts.timelineEntries += fd.timelineAdded;
			firmDetailNote = ` Firm dossier synced (${fd.locationsAdded} locations, ${fd.ownersLinked} direct owners/officers, ${fd.timelineAdded} milestones).`;
		}
	} catch {
		/* non-fatal; proceed with connections */
	}

	// Step A2: Ensure Direct Owners & Executive Officers are linked with BC positions and thin peer profiles hydrated.
	try {
		const ownersHydrate = await hydrateBrokercheckDirectOwnersForFirm(ctx.profileId, {
			hydrateIndividuals: false,
			thinOnly: true,
			maxIndividuals: 40,
		});
		if (ownersHydrate.ownersLinked > 0 || ownersHydrate.individualsHydrated > 0 || ownersHydrate.individualsSeeded > 0) {
			counts.links += ownersHydrate.ownersLinked;
			firmDetailNote += ` Direct Owners hydrate: ${ownersHydrate.ownersLinked} linked, ${ownersHydrate.individualsHydrated} individuals, ${ownersHydrate.individualsSeeded} thin summaries seeded.`;
		}
	} catch {
		/* non-fatal */
	}

	const url = `redis:firm-connections:firm:${firmCrd}`;
	const fromRedis = await getFirmConnectionsFromRedis(firmCrd);
	if (!fromRedis) {
		return {
			source: 'brokercheck',
			status: 'error',
			candidateUrl: url,
			fieldsUpdated: [],
			countsAdded: counts,
			note: `No firm-connections in local Redis for CRD ${firmCrd}.${firmDetailNote}`,
		};
	}
	const payload: Record<string, unknown> = {
		currentConnections: fromRedis.currentConnections,
		previousConnections: fromRedis.previousConnections,
	};

	const curRaw = Array.isArray(payload?.currentConnections)
		? (payload.currentConnections as Array<Record<string, unknown>>)
		: [];
	const prevRaw = Array.isArray(payload?.previousConnections)
		? (payload.previousConnections as Array<Record<string, unknown>>)
		: [];

	if (payload?.found === false || (curRaw.length === 0 && prevRaw.length === 0)) {
		// IA/ERA-only firms (e.g. Oceanic Partners CRD 174179) often have merged/firm SEC data
		// but an empty /connections roster. Still treat dossier sync as success.
		const dossierSynced = Boolean(firmDetailNote);
		return {
			source: 'brokercheck',
			status: dossierSynced ? 'merged' : 'not_found',
			candidateUrl: url,
			fieldsUpdated: dossierSynced ? ['metadata', 'locations', 'aliases'] : [],
			countsAdded: counts,
			note: dossierSynced
				? `Firm FINRA/SEC dossier synced from merged/firm API; /connections roster empty for CRD# ${firmCrd} (common for IA/ERA-only firms).${firmDetailNote}`
				: `No FINRA firm connections found for CRD# ${firmCrd}.`,
		};
	}

	const evalRes = evaluateIdentityMatch(ctx, {
		candidateName: ctx.name,
		candidateIdentifiers: [{ scheme: 'finra_crd', value: firmCrd }],
		candidateText: `FINRA Firm Connections CRD# ${firmCrd} ${ctx.name}`,
	});

	const fieldsUpdated: string[] = [];
	const CORPUS = 'finra-visualizer';

	withProfilesTransaction((tx) => {
		const srId = upsertSourceRecord(
			{
				corpus: CORPUS,
				sourceRef: `finra:firm:${firmCrd}:connections`,
				sourceUrl: url,
				title: `FINRA Connections: ${ctx.name} (CRD# ${firmCrd})`,
				excerpt: `${curRaw.length} current · ${prevRaw.length} previous connected registrations.`,
			},
			tx,
		);

		const ingestGroup = (rows: Array<Record<string, unknown>>, isCurrent: boolean) => {
			const seen = new Set<string>();
			for (const r of rows) {
				const indCrd = String(r.individualId || r.crd || '').replace(/\D/g, '');
				const name = String(r.name || '').replace(/\s+/g, ' ').trim();
				if (!indCrd || !name || seen.has(indCrd)) continue;
				seen.add(indCrd);
				const bcScope = typeof r.bcScope === 'string' && r.bcScope.trim() ? r.bcScope.trim() : null;
				const iaScope = typeof r.iaScope === 'string' && r.iaScope.trim() ? r.iaScope.trim() : null;
				const address = typeof r.address === 'string' && r.address.trim() ? r.address.trim() : null;

				const personProf = upsertProfile(
					{
						profileType: 'person',
						name,
						sourceCorpus: CORPUS,
						metadata: {
							finraCrd: indCrd,
							finraBcScope: bcScope,
							finraIaScope: iaScope,
						},
					},
					tx,
				);
				const prePersonDetail = getProfileDetail(personProf.id);
				addIdentifier(
					{
						profileId: personProf.id,
						scheme: 'finra_crd',
						value: indCrd,
						sourceCorpus: CORPUS,
					},
					tx,
				);
				if (address) {
					const personEval = prePersonDetail
						? evaluateIdentityMatch(buildProfileIdentityContext(prePersonDetail), {
								candidateName: name,
								candidateIdentifiers: [{ scheme: 'finra_crd', value: indCrd }],
								candidateFirms: [ctx.name],
								candidateLocations: [address],
								candidateText: `FINRA CRD ${indCrd} ${name} ${ctx.name} ${address}`,
							})
						: null;
					if (hasStrongLocationAlignments(personEval, 2)) {
						const parts = parseAddressParts(address);
						addLocation(
							{
								profileId: personProf.id,
								raw: address,
								city: parts.city,
								county: parts.county,
								state: parts.state,
								country: parts.country,
								role: 'branch',
								sourceCorpus: CORPUS,
							},
							tx,
						);
					}
				}
				const noteParts = [
					`status=${isCurrent ? 'current' : 'previous'}`,
					`CRD# ${indCrd}`,
					bcScope ? `bcScope=${bcScope}` : '',
					iaScope ? `iaScope=${iaScope}` : '',
					address ? `branch=${address}` : '',
				].filter(Boolean);
				const startDate =
					typeof r.startDate === 'string' && r.startDate.trim()
						? normalizeIsoDate(String(r.startDate).trim()).date
						: null;
				const endDate = isCurrent
					? null
					: typeof r.endDate === 'string' && r.endDate.trim()
						? normalizeIsoDate(String(r.endDate).trim()).date
						: null;
				upsertProfileLink(
					{
						fromProfileId: personProf.id,
						toProfileId: ctx.profileId,
						relationType: 'registered_at',
						roleLabel: isCurrent ? 'Current registration' : 'Previous registration',
						startDate,
						endDate,
						status: 'verified',
						confidence: 0.96,
						angle: 'regulatory_finra',
						sourceCorpus: CORPUS,
						sourceRecordId: srId,
						evidenceNote: noteParts.join('; '),
					},
					tx,
				);
				counts.links += 1;
			}
		};

		ingestGroup(curRaw, true);
		ingestGroup(prevRaw, false);
		if (counts.links > 0) fieldsUpdated.push('links');
	});

	let dateNote = '';
	try {
		const dateRes = await hydrateFirmConnectionDates(ctx.profileId, {
			maxPeople: 150,
			concurrency: 4,
		});
		if (dateRes && dateRes.linksUpdated > 0) {
			fieldsUpdated.push('employment_dates');
			dateNote = ` Hydrated employment dates on ${dateRes.linksUpdated} links (${dateRes.peopleWithDates}/${dateRes.peopleChecked} people).`;
		}
	} catch {
		/* non-fatal */
	}

	return {
		source: 'brokercheck',
		status: 'merged',
		candidateTitle: `${ctx.name} (CRD# ${firmCrd})`,
		candidateUrl: url,
		evaluation: evalRes,
		fieldsUpdated: [...new Set(fieldsUpdated)],
		countsAdded: counts,
		note: `Synced ${curRaw.length} current and ${prevRaw.length} previous FINRA connections via ${url}.${firmDetailNote}${dateNote}`,
	};
}

function extractDateFromText(title: string, text: string): string | null {
	const hay = `${title}\n${text}`;
	const recMatch = hay.match(/(?:recorded|filed|date)[:\s]+(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/i);
	if (recMatch) return normalizeIsoDate(recMatch[1]).date;
	const anyIso = hay.match(/\b(19\d{2}|20[0-2]\d)-\d{2}-\d{2}\b/);
	if (anyIso) return anyIso[0];
	const anySlash = hay.match(/\b(\d{1,2}\/\d{1,2}\/(?:19\d{2}|20[0-2]\d))\b/);
	if (anySlash) return normalizeIsoDate(anySlash[1]).date;
	return null;
}

function enrichFromKnowledgeSqlite(ctx: ProfileIdentityContext): EnrichSourceOutcome {
	const counts = emptyCounts();
	const kPath = getKnowledgeSqlitePath();
	if (!fs.existsSync(kPath)) {
		return {
			source: 'knowledge_sqlite',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Local knowledge.sqlite not present.',
		};
	}

	const phrases = buildSearchPhrasesForProfile(ctx.name, ctx.profileType, ctx.aliases);
	if (!phrases.length) {
		return {
			source: 'knowledge_sqlite',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Profile name too short for FTS search.',
		};
	}

	let kdb: DatabaseSync | null = null;
	const rawHits = new Map<
		string,
		{
			docId: string;
			title: string;
			url: string | null;
			projectName: string;
			snippet: string;
			matchedPhrase: string;
			date: string | null;
		}
	>();

	try {
		kdb = new DatabaseSync(kPath, { readOnly: true });
		const stmt = kdb.prepare(
			`SELECT d.id AS doc_id, d.title, d.url, p.name AS project_name, substr(c.text, 1, 800) AS snippet
       FROM chunks_fts
       JOIN chunks c ON c.rowid = chunks_fts.rowid
       JOIN documents d ON d.id = c.document_id
       JOIN projects p ON p.id = d.project_id
       WHERE chunks_fts MATCH ?
         AND p.name IN ('Bryan County', 'Cherokee County', 'Adair County', 'Sequoyah County', 'Dallas County Deeds', 'Research Drive')
       LIMIT 6`,
		);

		for (const phrase of phrases.slice(0, 5)) {
			try {
				const rows = stmt.all(`"${phrase}"`) as Array<Record<string, unknown>>;
				for (const r of rows) {
					const docId = String(r.doc_id);
					if (rawHits.has(docId)) continue;
					const title = String(r.title || '');
					const snippet = String(r.snippet || '').replace(/\s+/g, ' ').trim();
					rawHits.set(docId, {
						docId,
						title,
						url: r.url != null ? String(r.url) : null,
						projectName: String(r.project_name || 'knowledge'),
						snippet,
						matchedPhrase: phrase,
						date: extractDateFromText(title, snippet),
					});
					if (rawHits.size >= 10) break;
				}
			} catch {
				/* skip invalid FTS phrase */
			}
			if (rawHits.size >= 10) break;
		}
	} catch (error: unknown) {
		return {
			source: 'knowledge_sqlite',
			status: 'error',
			fieldsUpdated: [],
			countsAdded: counts,
			note: error instanceof Error ? error.message : String(error),
		};
	} finally {
		if (kdb) {
			try {
				kdb.close();
			} catch {
				/* ignore */
			}
		}
	}

	if (rawHits.size === 0) {
		return {
			source: 'knowledge_sqlite',
			status: 'not_found',
			fieldsUpdated: [],
			countsAdded: counts,
		};
	}

	const validatedHits: Array<{ hit: NonNullable<ReturnType<typeof rawHits.get>>; evalRes: ReturnType<typeof evaluateIdentityMatch> }> = [];
	const nameOnlyHits: Array<{ hit: NonNullable<ReturnType<typeof rawHits.get>>; evalRes: ReturnType<typeof evaluateIdentityMatch> }> = [];

	for (const hit of rawHits.values()) {
		const countyHint = /county|deeds/i.test(hit.projectName)
			? hit.projectName.replace(/\s+Deeds$/i, '')
			: '';
		const stateHint = /Bryan|Cherokee|Adair|Sequoyah/i.test(hit.projectName)
			? 'Oklahoma'
			: /Dallas/i.test(hit.projectName)
				? 'Texas'
				: '';

		const evalRes = evaluateIdentityMatch(ctx, {
			candidateName: hit.matchedPhrase,
			candidateLocations: [countyHint, stateHint].filter(Boolean),
			candidateEventDates: hit.date ? [hit.date] : [],
			candidateText: `${hit.projectName} ${stateHint} ${hit.title} ${hit.snippet}`,
		});

		if (evalRes.decision === 'validated_merge') {
			validatedHits.push({ hit, evalRes });
		} else if (evalRes.decision === 'name_only_note') {
			nameOnlyHits.push({ hit, evalRes });
		}
	}

	const fieldsUpdated: string[] = [];

	withProfilesTransaction((tx) => {
		if (validatedHits.length > 0) {
			const projects = [...new Set(validatedHits.map((v) => v.hit.projectName))];
			const topEval = validatedHits[0].evalRes;
			upsertAlignmentCandidate(
				{
					dedupeKey: sha256Key(['county_filing_match', ctx.profileId]),
					alignmentKind: 'county_filing_match',
					leftProfileId: ctx.profileId,
					rightProfileId: null,
					score: Math.max(...validatedHits.map((v) => v.evalRes.score)),
					cautionTier: validatedHits.length >= 2 ? 'stronger_indicator' : 'closer_look',
					rationale: `Validated match across ${validatedHits.length} local knowledge record(s) (${projects.join(', ')}). ${topEval.rationale}`,
					evidence: validatedHits.slice(0, 6).map((v) => ({
						corpus: `knowledge:${v.hit.projectName}`,
						label: v.hit.title.slice(0, 120),
						date: v.hit.date,
						url: v.hit.url,
						sourceRef: `knowledge:doc:${v.hit.docId}`,
						snippet: v.hit.snippet.slice(0, 220),
					})),
				},
				tx,
			);

			for (const v of validatedHits.slice(0, 4)) {
				const isResearchDrive = /research\s*drive/i.test(v.hit.projectName);
				const isCountyDeed =
					/county|deeds|okcr|okcountyrecords/i.test(v.hit.projectName) ||
					/\b(Grantor|Grantee)\s*:/i.test(v.hit.snippet || '');
				const rawTitle = `[${v.hit.projectName}] ${v.hit.title}`;
				const rawSummary = v.hit.snippet.slice(0, isResearchDrive ? 2000 : isCountyDeed ? 4000 : 400);
				let formatted = isResearchDrive
					? formatResearchDriveTimelineEntry({
							title: rawTitle,
							summary: rawSummary,
							sourceCorpus: 'knowledge-sqlite',
						})
					: { title: rawTitle, summary: rawSummary };
				let landMeta: Record<string, unknown> | undefined;
				let eventDate = v.hit.date;
				if (!isResearchDrive && isCountyDeed) {
					const densified = normalizeOkcrLandTimelineFromRaw(rawSummary, {
						url: v.hit.url || undefined,
						title: v.hit.title,
						subjectName: ctx.name,
						corpus: 'knowledge-sqlite',
					});
					if (densified) {
						formatted = { title: densified.title, summary: densified.summary };
						landMeta = densified.metadata;
						if (densified.eventDate) eventDate = densified.eventDate;
					}
				}
				const srId = upsertSourceRecord(
					{
						corpus: 'knowledge-sqlite',
						sourceRef: `knowledge:doc:${v.hit.docId}`,
						sourceUrl: v.hit.url,
						title: formatted.title,
						publishedDate: eventDate,
						excerpt: formatted.summary.slice(0, 600),
						metadata: { projectName: v.hit.projectName, docId: v.hit.docId, ...(landMeta || {}) },
					},
					tx,
				);
				upsertTimelineEntry(
					{
						profileId: ctx.profileId,
						eventDate,
						title: formatted.title,
						summary: formatted.summary.slice(0, isResearchDrive ? 1200 : isCountyDeed ? 2000 : 400),
						angle: isCountyDeed || /county|deeds/i.test(v.hit.projectName) ? 'land_records' : 'general',
						entryKind: 'filing',
						confidence: v.evalRes.score,
						sourceCorpus: 'knowledge-sqlite',
						sourceRecordId: srId,
						dedupeHint: `kdoc:${v.hit.docId}`,
						metadata: landMeta,
					},
					tx,
				);
				counts.timelineEntries += 1;
			}
			fieldsUpdated.push('timeline');
		}

		if (nameOnlyHits.length > 0) {
			// STRICT RULE: Name-only hits in county deeds / Research Drive are NEVER added to timeline — note only!
			const projects = [...new Set(nameOnlyHits.map((n) => n.hit.projectName))];
			const sample = nameOnlyHits[0].evalRes;
			const demotedScore = demoteBareCountyNameOnlyScore(
				ctx.profileType,
				nameOnlyHits.map((n) => ({
					projectName: n.hit.projectName,
					title: n.hit.title,
					snippet: n.hit.snippet,
					matchedPhrase: n.hit.matchedPhrase,
					profileName: ctx.name,
				})),
				sample.score,
				ctx.name,
			);
			upsertAlignmentCandidate(
				{
					dedupeKey: sha256Key(['possible_match_name_only', ctx.profileId, 'knowledge-sqlite']),
					alignmentKind: 'possible_match_name_only',
					leftProfileId: ctx.profileId,
					rightProfileId: null,
					score: demotedScore,
					cautionTier: 'observation',
					rationale: `Name-only hit in local records (${projects.join(', ')}): ${nameOnlyHits.length} doc(s) matched name/initials without corroborating address, firm, military base, or institution. NOT merged onto profile/timeline — verify party/address first.${
						demotedScore < sample.score
							? ' Score demoted (bare county person-name collision; no LLC/INC/Trust party).'
							: ''
					}`,
					evidence: nameOnlyHits.slice(0, 6).map((n) => ({
						corpus: `knowledge:${n.hit.projectName}`,
						label: n.hit.title.slice(0, 120),
						date: n.hit.date,
						url: n.hit.url,
						sourceRef: `knowledge:doc:${n.hit.docId}`,
						snippet: n.hit.snippet.slice(0, 220),
					})),
				},
				tx,
			);
			counts.notes += 1;
		}
	});

	if (validatedHits.length > 0) {
		return {
			source: 'knowledge_sqlite',
			status: 'merged',
			candidateTitle: validatedHits[0].hit.title,
			candidateUrl: validatedHits[0].hit.url,
			evaluation: validatedHits[0].evalRes,
			fieldsUpdated,
			countsAdded: counts,
			note: `${validatedHits.length} validated hit(s) added; ${nameOnlyHits.length} name-only hit(s) held as notes.`,
		};
	}

	if (nameOnlyHits.length > 0) {
		return {
			source: 'knowledge_sqlite',
			status: 'name_only_note',
			candidateTitle: nameOnlyHits[0].hit.title,
			candidateUrl: nameOnlyHits[0].hit.url,
			evaluation: nameOnlyHits[0].evalRes,
			fieldsUpdated: [],
			countsAdded: counts,
			note: `${nameOnlyHits.length} name-only hit(s) in local county/knowledge records held as note (nothing merged).`,
		};
	}

	return {
		source: 'knowledge_sqlite',
		status: 'not_found',
		fieldsUpdated: [],
		countsAdded: counts,
	};
}

type BryanUccRow = {
	instrument?: string;
	type?: string;
	recorded?: string;
	grantor?: string;
	grantee?: string;
	title?: string;
	document_id?: string;
};

let cachedBryanUcc: BryanUccRow[] | null = null;
function loadBryanUccFilings(): BryanUccRow[] {
	if (cachedBryanUcc) return cachedBryanUcc;
	const p = path.join(process.cwd(), '.data', 'bryan-business', 'bryan_ucc_filings_2026.json');
	if (!fs.existsSync(p)) {
		cachedBryanUcc = [];
		return cachedBryanUcc;
	}
	try {
		const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as { filings?: BryanUccRow[] };
		cachedBryanUcc = Array.isArray(raw.filings) ? raw.filings : [];
	} catch {
		cachedBryanUcc = [];
	}
	return cachedBryanUcc;
}

function enrichFromBryanUcc(ctx: ProfileIdentityContext): EnrichSourceOutcome {
	const counts = emptyCounts();
	const filings = loadBryanUccFilings();
	if (!filings.length) {
		return { source: 'bryan_ucc', status: 'skipped', fieldsUpdated: [], countsAdded: counts };
	}

	const validated: Array<{ row: BryanUccRow; evalRes: ReturnType<typeof evaluateIdentityMatch> }> = [];
	const nameOnly: Array<{ row: BryanUccRow; evalRes: ReturnType<typeof evaluateIdentityMatch> }> = [];

	for (const row of filings) {
		const parties = [
			...String(row.grantor || '').split(';'),
			...String(row.grantee || '').split(';'),
		]
			.map((s) => s.trim())
			.filter((s) => s.length >= 3);

		for (const party of parties) {
			const recDate = normalizeIsoDate(row.recorded).date;
			const evalRes = evaluateIdentityMatch(ctx, {
				candidateName: party,
				candidateLocations: ['Bryan County, OK', 'Durant, OK', 'Oklahoma'],
				candidateFirms: String(row.grantor || '')
					.split(';')
					.map((s) => s.trim())
					.filter(Boolean),
				candidateEventDates: recDate ? [recDate] : [],
				candidateText: `Bryan County Oklahoma UCC filing ${row.instrument || ''} ${row.type || ''} Grantor: ${row.grantor || ''} Grantee: ${row.grantee || ''} Recorded: ${row.recorded || ''}`,
			});
			if (evalRes.decision === 'validated_merge') {
				validated.push({ row, evalRes });
				break;
			} else if (evalRes.decision === 'name_only_note') {
				nameOnly.push({ row, evalRes });
				break;
			}
		}
	}

	const fieldsUpdated: string[] = [];

	withProfilesTransaction((tx) => {
		for (const v of validated.slice(0, 4)) {
			const recDate = normalizeIsoDate(v.row.recorded).date;
			const srId = upsertSourceRecord(
				{
					corpus: 'bryan-ucc',
					sourceRef: `bryan:ucc:${v.row.instrument || v.row.document_id || 'unknown'}`,
					title: `${v.row.title || v.row.instrument || 'Bryan UCC Filing'}`,
					publishedDate: recDate,
					excerpt: `Grantor: ${v.row.grantor || ''} | Grantee: ${v.row.grantee || ''}`,
				},
				tx,
			);
			upsertTimelineEntry(
				{
					profileId: ctx.profileId,
					eventDate: recDate,
					title: `[Bryan County UCC] ${v.row.title || v.row.instrument || 'UCC Filing'}`,
					summary: `Grantor: ${v.row.grantor || '—'} · Grantee: ${v.row.grantee || '—'}`,
					angle: 'land_records',
					entryKind: 'filing',
					geoKey: 'us:ok:county:bryan',
					geoLabel: 'Bryan County, OK',
					confidence: v.evalRes.score,
					sourceCorpus: 'bryan-ucc',
					sourceRecordId: srId,
					dedupeHint: `bryan-ucc:${v.row.instrument || v.row.document_id}`,
				},
				tx,
			);
			counts.timelineEntries += 1;
		}
		if (counts.timelineEntries > 0) fieldsUpdated.push('timeline');

		if (nameOnly.length > 0) {
			upsertAlignmentCandidate(
				{
					dedupeKey: sha256Key(['possible_match_name_only', ctx.profileId, 'bryan-ucc']),
					alignmentKind: 'possible_match_name_only',
					leftProfileId: ctx.profileId,
					rightProfileId: null,
					score: nameOnly[0].evalRes.score,
					cautionTier: 'observation',
					rationale: `Name-only match in Bryan County OK UCC filings (${nameOnly.length} filing(s)) with no corroborating Bryan County/Oklahoma address or shared firm. NOT merged — verify before linking.`,
					evidence: nameOnly.slice(0, 5).map((n) => ({
						corpus: 'bryan-ucc',
						label: String(n.row.title || n.row.instrument || 'Bryan UCC'),
						date: normalizeIsoDate(n.row.recorded).date,
						snippet: `Grantor: ${n.row.grantor || ''} | Grantee: ${n.row.grantee || ''}`,
					})),
				},
				tx,
			);
			counts.notes += 1;
		}
	});

	if (validated.length > 0) {
		return {
			source: 'bryan_ucc',
			status: 'merged',
			candidateTitle: String(validated[0].row.title || validated[0].row.instrument || ''),
			evaluation: validated[0].evalRes,
			fieldsUpdated,
			countsAdded: counts,
		};
	}
	if (nameOnly.length > 0) {
		return {
			source: 'bryan_ucc',
			status: 'name_only_note',
			candidateTitle: String(nameOnly[0].row.title || nameOnly[0].row.instrument || ''),
			evaluation: nameOnly[0].evalRes,
			fieldsUpdated: [],
			countsAdded: counts,
		};
	}
	return { source: 'bryan_ucc', status: 'not_found', fieldsUpdated: [], countsAdded: counts };
}

const FREE_ORG_TYPES = new Set<ProfileType>([
	'education',
	'nonprofit',
	'medical_hospital',
	'government',
]);

/**
 * Free Wikidata + Nominatim + ProPublica: fill missing street HQ and founding date
 * for education / nonprofit / hospital / government profiles.
 */
async function enrichFromFreeOrgSources(
	ctx: ProfileIdentityContext,
): Promise<EnrichSourceOutcome> {
	const counts = emptyCounts();
	const fieldsUpdated: string[] = [];
	if (!FREE_ORG_TYPES.has(ctx.profileType)) {
		return {
			source: 'free_org_enrich',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Not an org type for free address/date enrich',
		};
	}
	if (looksLikeSecuritiesJunk(ctx.name, ctx.profileType)) {
		return {
			source: 'free_org_enrich',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Skipped securities-like government name',
		};
	}

	const detail = getProfileDetail(ctx.profileId);
	if (!detail) {
		return {
			source: 'free_org_enrich',
			status: 'not_found',
			fieldsUpdated: [],
			countsAdded: counts,
		};
	}

	const hasStreet = (detail.locations || []).some((l) => /\d/.test(String(l.raw || '')));
	const hasStart = Boolean(detail.profile.startDate && String(detail.profile.startDate).trim());
	const hasNpi = (detail.identifiers || []).some((id) => id.scheme === 'npi');
	const meta0 = (detail.profile.metadata || {}) as Record<string, unknown>;
	const needsFacilityMeta =
		ctx.profileType === 'medical_hospital' && (!meta0.facilityType || !meta0.ownershipClass || !hasNpi);
	if (hasStreet && hasStart && !needsFacilityMeta) {
		return {
			source: 'free_org_enrich',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Already has street HQ and start date',
		};
	}

	const ein =
		(detail.identifiers || []).find((id) => id.scheme === 'irs_ein')?.value || null;
	const npiExisting =
		(detail.identifiers || []).find((id) => id.scheme === 'npi')?.value || null;
	const stateHint =
		(detail.locations || []).map((l) => l.state).find((s) => s && String(s).trim()) || null;

	try {
		const hit = await lookupOrgFreeEnrich({
			name: ctx.name,
			profileType: ctx.profileType,
			ein,
			npi: npiExisting,
			stateHint: stateHint ? String(stateHint) : null,
			skipNominatim: hasStreet,
			skipProPublica: ctx.profileType !== 'nonprofit',
			skipNppes: ctx.profileType !== 'medical_hospital',
		});

		if (
			!hit.address &&
			!hit.startDate &&
			!hit.endDate &&
			!hit.wikidataQid &&
			!hit.ein &&
			!hit.irsSubsection &&
			!hit.filingsLatest &&
			!hit.taxExemptStatus &&
			!hit.npi &&
			!hit.facilityType
		) {
			return {
				source: 'free_org_enrich',
				status: 'not_found',
				fieldsUpdated: [],
				countsAdded: counts,
			};
		}

		const candidateIdents: Array<{ scheme: string; value: string }> = [];
		if (hit.wikidataQid) candidateIdents.push({ scheme: 'wikidata', value: hit.wikidataQid });
		if (hit.ein) candidateIdents.push({ scheme: 'irs_ein', value: hit.ein });
		if (hit.npi) candidateIdents.push({ scheme: 'npi', value: hit.npi });
		const freeOrgEval = evaluateIdentityMatch(ctx, {
			candidateName: ctx.name,
			candidateIdentifiers: candidateIdents,
			candidateLocations: hit.address?.raw ? [hit.address.raw] : [],
			candidateStartDate: hit.startDate || null,
			candidateEndDate: hit.endDate || null,
			candidateText: [
				ctx.name,
				hit.address?.raw || '',
				hit.address?.city || '',
				hit.address?.state || '',
				hit.address?.country || '',
				hit.wikidataQid || '',
				hit.ein || '',
				hit.npi || '',
				...hit.evidence.map((ev) => `${ev.source} ${ev.field} ${ev.value}`),
			]
				.filter(Boolean)
				.join(' '),
		});
		const allowLocationUpdate = hasStrongLocationAlignments(freeOrgEval, 2);
		let locationWithheld = false;

		withProfilesTransaction((tx) => {
			if (!hasStreet && hit.address && isPlausibleStreetHq(hit.address.raw)) {
				if (allowLocationUpdate) {
					const parts = parseAddressParts(hit.address.raw);
					addLocation(
						{
							profileId: ctx.profileId,
							raw: hit.address.raw,
							city: hit.address.city ?? parts.city,
							state: hit.address.state ?? parts.state,
							country: hit.address.country ?? parts.country,
							lat: hit.address.lat ?? null,
							lon: hit.address.lon ?? null,
							role: 'hq',
							sourceCorpus: `free-${hit.address.source}`,
						},
						tx,
					);
					counts.locations += 1;
					fieldsUpdated.push('locations');
				} else {
					locationWithheld = true;
				}
			}

			const patch: {
				startDate?: string | null;
				endDate?: string | null;
				status?: 'active' | 'archived';
				metadata?: Record<string, unknown>;
			} = {};
			if (!hasStart && hit.startDate) {
				patch.startDate = hit.startDate;
				fieldsUpdated.push('startDate');
			}
			if (hit.endDate && !detail.profile.endDate) {
				patch.endDate = hit.endDate;
				fieldsUpdated.push('endDate');
			}
			if (
				hit.status === 'archived' &&
				detail.profile.status !== 'pinned' &&
				detail.profile.status !== 'archived'
			) {
				patch.status = 'archived';
				fieldsUpdated.push('status');
			}
			if (ctx.profileType === 'nonprofit') {
				const metaPatch: Record<string, unknown> = {};
				if (hit.irsSubsection) metaPatch.irsSubsection = hit.irsSubsection;
				if (hit.foundationCode) metaPatch.foundationCode = hit.foundationCode;
				if (hit.foundationKind) metaPatch.foundationKind = hit.foundationKind;
				if (hit.nteeMajor) metaPatch.nteeMajor = hit.nteeMajor;
				if (hit.nteeCode) metaPatch.nteeCode = hit.nteeCode;
				if (hit.taxExemptStatus) metaPatch.taxExemptStatus = hit.taxExemptStatus;
				if (hit.filingsLatest) metaPatch.filingsLatest = hit.filingsLatest;
				if (Object.keys(metaPatch).length) {
					patch.metadata = {
						...(detail.profile.metadata || {}),
						...metaPatch,
					};
					fieldsUpdated.push('metadata');
				}
			}
			if (ctx.profileType === 'medical_hospital') {
				const metaPatch: Record<string, unknown> = {};
				if (hit.facilityType) metaPatch.facilityType = hit.facilityType;
				if (hit.ownershipClass) metaPatch.ownershipClass = hit.ownershipClass;
				if (Object.keys(metaPatch).length) {
					patch.metadata = {
						...(detail.profile.metadata || {}),
						...(patch.metadata || {}),
						...metaPatch,
					};
					fieldsUpdated.push('metadata');
				}
			}
			if (Object.keys(patch).length) {
				updateProfileFieldsTracked(ctx.profileId, patch, tx, 'free-org');
			}

			if (hit.wikidataQid) {
				addIdentifier(
					{
						profileId: ctx.profileId,
						scheme: 'wikidata',
						value: hit.wikidataQid,
						sourceCorpus: 'free-wikidata',
					},
					tx,
				);
				counts.identifiers += 1;
				fieldsUpdated.push('identifiers');
			}
			const einNorm = hit.ein ? normalizeIrsEin(hit.ein) : null;
			if (einNorm && ctx.profileType === 'nonprofit') {
				addIdentifier(
					{
						profileId: ctx.profileId,
						scheme: 'irs_ein',
						value: einNorm,
						sourceCorpus: hit.evidence.some((e) => e.source === 'irs-eo-bmf')
							? 'free-irs-eo-bmf'
							: 'free-propublica',
					},
					tx,
				);
				counts.identifiers += 1;
				fieldsUpdated.push('identifiers');
			}
			const npiNorm = hit.npi ? normalizeNpi(hit.npi) : null;
			if (npiNorm && ctx.profileType === 'medical_hospital' && !hasNpi) {
				addIdentifier(
					{
						profileId: ctx.profileId,
						scheme: 'npi',
						value: npiNorm,
						sourceCorpus: 'free-nppes',
					},
					tx,
				);
				counts.identifiers += 1;
				fieldsUpdated.push('identifiers');
			}
		});

		const evNote = hit.evidence.map((e) => `${e.field}:${e.source}`).join(', ');
		const strongCount = countStrongLocationAlignments(freeOrgEval);
		const locNote = locationWithheld
			? `Location update skipped (${strongCount}/2 strong alignments required)`
			: '';
		return {
			source: 'free_org_enrich',
			status: 'merged',
			candidateTitle: ctx.name,
			candidateUrl: hit.wikidataQid
				? `https://www.wikidata.org/wiki/${hit.wikidataQid}`
				: hit.address?.sourceUrl || null,
			evaluation: freeOrgEval,
			fieldsUpdated: [...new Set(fieldsUpdated)],
			countsAdded: counts,
			note: [evNote, locNote].filter(Boolean).join(' · '),
		};
	} catch (e) {
		return {
			source: 'free_org_enrich',
			status: 'error',
			fieldsUpdated: [],
			countsAdded: counts,
			note: e instanceof Error ? e.message : String(e),
		};
	}
}

/**
 * CRD-null holding companies: when an owned OpCo (≤2 owned_by hops) has ACTIVE
 * BrokerCheck/IA scope, stamp entityKind=holding_company and
 * operationalStatus=ACTIVE_HOLDING_OR_UNREGULATED so enrich passes do not leave
 * active HoldCos looking inactive.
 */
function applyHoldCoActivityRollup(profileId: string): EnrichSourceOutcome {
	const counts = emptyCounts();
	const detail = getProfileDetail(profileId);
	if (!detail || detail.profile.profileType !== 'firm') {
		return {
			source: 'holdco_activity_rollup',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'HoldCo rollup applies to firm profiles only.',
		};
	}

	const hasCrd = detail.identifiers.some((i) => String(i.scheme || '').toLowerCase() === 'finra_crd');
	const metaCrd = String(detail.profile.metadata?.finraCrd || detail.profile.metadata?.finra_crd || '').trim();
	if (hasCrd || /^\d{1,10}$/.test(metaCrd)) {
		return {
			source: 'holdco_activity_rollup',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Firm has a direct FINRA CRD — OpCo scopes stay authoritative.',
		};
	}

	if (!firmHasActiveOwnedOperatingScope(profileId)) {
		return {
			source: 'holdco_activity_rollup',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'No owned OpCo with ACTIVE BrokerCheck/IA within 2 owned_by hops.',
		};
	}

	const meta = detail.profile.metadata || {};
	const alreadyHold =
		String(meta.entityKind || '') === 'holding_company' && detectFirmActiveHoldingStatus(meta);
	if (alreadyHold) {
		return {
			source: 'holdco_activity_rollup',
			status: 'skipped',
			fieldsUpdated: [],
			countsAdded: counts,
			note: 'Already stamped ACTIVE_HOLDING_OR_UNREGULATED with entityKind=holding_company.',
		};
	}

	updateProfileFieldsTracked(
		profileId,
		{
			metadata: {
				entityKind: 'holding_company',
				operationalStatus: 'ACTIVE_HOLDING_OR_UNREGULATED',
			},
		},
		undefined,
		'holdco-activity-rollup',
	);

	return {
		source: 'holdco_activity_rollup',
		status: 'merged',
		fieldsUpdated: ['metadata.entityKind', 'metadata.operationalStatus'],
		countsAdded: counts,
		note: 'CRD-null HoldCo backed by ACTIVE owned OpCo(s) → ACTIVE_HOLDING_OR_UNREGULATED.',
	};
}

/**
 * Research and enrich a single captured entity profile.
 * Order: Redis CRDs (local FINRA/SEC, first when CRD present) → Wikipedia/Kiwix →
 * knowledge/deeds → free-org → timeline writes (during each merge).
 * Live BrokerCheck/AdviserInfo APIs are for cron + profile-select validation only.
 * Custom summary text is preserved; new FINRA details merge into metadata/links/timeline.
 * Identity validation is required before any field merge.
 */
export async function enrichProfile(
	idOrSlug: string,
	opts: EnrichProfileOptions = {},
): Promise<EnrichProfileReport | null> {
	const t0 = Date.now();
	const detail = getProfileDetail(idOrSlug);
	if (!detail) return null;

	const kiwixBaseUrl = opts.kiwixBaseUrl || DEFAULT_KIWIX_BASE;
	const outcomes: EnrichSourceOutcome[] = [];
	const enrichRunId = opts.runId || crypto.randomUUID();

	return withActiveProfileAuditAsync(
		{
			runId: enrichRunId,
			sourceCorpus: 'enrich',
		},
		async () => {
	// Nested writers (FINRA visualizer updateProfileFields, free-org, wiki) inherit runId via auditContext.
	// Step 1 (FIRST): Redis CRDs — local finra:/sec: individual|firm keys (not live BC/AI APIs)
	if (opts.includeBrokercheck !== false) {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'finra-visualizer' });
		const ctx1 = buildProfileIdentityContext(detail);
		const crdIdent = ctx1.identifiers.find((i) => i.scheme === 'finra_crd');
		if (ctx1.profileType === 'person' && crdIdent) {
			const vis = await ingestIndividualFromVisualizer(crdIdent.value, {
				profileIdOverride: ctx1.profileId,
			});
			if (vis.found) {
				outcomes.push({
					source: 'brokercheck',
					status: 'merged',
					candidateTitle: vis.name || ctx1.name,
					candidateUrl: vis.sourceUrl,
					fieldsUpdated: vis.linksUpdated > 0 ? ['employment_history', 'locations', 'metadata'] : ['metadata'],
					countsAdded: {
						aliases: 0,
						identifiers: 0,
						locations: vis.locationsAdded,
						employments: vis.employmentsCount,
						links: vis.linksUpdated,
						timelineEntries: 0,
						notes: 0,
					},
					note: `Synced ${vis.currentCount} current & ${vis.previousCount} previous employments from local Redis CRDs (${vis.fromCache ? 'local 24h cache' : 'redis refresh'}). Custom summary preserved when present.`,
				});
			} else {
				// Fallback only when Redis miss: live BC+AI validation path (same as profile-select check).
				outcomes.push(await enrichFromBrokercheck(ctx1));
			}
		} else if (ctx1.profileType === 'firm' && crdIdent) {
			outcomes.push(await enrichFirmFromFinraConnections(ctx1));
		}
	}

	// Reload context after Redis CRD enrich in case new employment/locations were validated & added
	const detailAfterBc = getProfileDetail(detail.profile.id) || detail;
	const ctxAfterBc = buildProfileIdentityContext(detailAfterBc);

	// Step 2: Local Offline English Wikipedia (kiwix-serve)
	if (opts.includeWikipedia !== false) {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'wikipedia-local' });
		outcomes.push(
			await enrichFromLocalWikipedia(ctxAfterBc, kiwixBaseUrl, {
				bypassSummaryLock: Boolean(opts.bypassSummaryLock),
			}),
		);
	}

	const detailAfterWiki = getProfileDetail(detail.profile.id) || detailAfterBc;
	const ctxAfterWiki = buildProfileIdentityContext(detailAfterWiki);

	// Step 3: Local knowledge.sqlite (County Deeds + Research Drive)
	if (opts.includeKnowledge !== false) {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'knowledge-sqlite' });
		outcomes.push(enrichFromKnowledgeSqlite(ctxAfterWiki));
	}

	const detailAfterKnowledge = getProfileDetail(detail.profile.id) || detailAfterWiki;
	const ctxAfterKnowledge = buildProfileIdentityContext(detailAfterKnowledge);

	// Step 4: Free Wikidata / Nominatim / ProPublica for org street HQ + founding date
	if (opts.includeFreeOrgEnrich !== false) {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'free-org' });
		outcomes.push(await enrichFromFreeOrgSources(ctxAfterKnowledge));
	}

	// Step 5: CRD-null HoldCo activity rollup (owned ACTIVE OpCos → ACTIVE_HOLDING_OR_UNREGULATED)
	if (detail.profile.profileType === 'firm') {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'holdco-activity-rollup' });
		outcomes.push(applyHoldCoActivityRollup(detail.profile.id));
	}

	// bryan_ucc removed from enrichment flow per user request.
	// Timeline entries are written during each validated merge above.

	const totalsAdded = emptyCounts();
	const fieldsSet = new Set<string>();
	let validatedSources = 0;
	let heldNameOnlyNotes = 0;

	for (const o of outcomes) {
		if (o.status === 'merged') validatedSources += 1;
		if (o.status === 'name_only_note') heldNameOnlyNotes += 1;
		for (const f of o.fieldsUpdated) fieldsSet.add(f);
		totalsAdded.aliases += o.countsAdded.aliases;
		totalsAdded.identifiers += o.countsAdded.identifiers;
		totalsAdded.locations += o.countsAdded.locations;
		totalsAdded.employments += o.countsAdded.employments;
		totalsAdded.links += o.countsAdded.links;
		totalsAdded.timelineEntries += o.countsAdded.timelineEntries;
		totalsAdded.notes += o.countsAdded.notes;
	}

	// CRD baseline: employment spans + ## Timeline from FINRA-dated signals (no Ollama).
	try {
		const hasCrd = Boolean(
			(getProfileDetail(detail.profile.id)?.identifiers || []).some((i) => i.scheme === 'finra_crd'),
		);
		if (hasCrd) {
			setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'crd-baseline-timeline' });
			const baseline = ensureCrdBaselineTimeline(detail.profile.id);
			if (baseline.summaryUpgraded || baseline.employmentSpansSynced > 0) {
				fieldsSet.add('timeline');
				if (baseline.summaryUpgraded) fieldsSet.add('summary');
				totalsAdded.timelineEntries += baseline.milestonesUsed;
				outcomes.push({
					source: 'brokercheck',
					status: 'merged',
					fieldsUpdated: [
						...(baseline.summaryUpgraded ? ['summary', 'timeline'] : ['timeline']),
					],
					countsAdded: {
						...emptyCounts(),
						timelineEntries: baseline.milestonesUsed,
						employments: baseline.employmentSpansSynced,
					},
					note: `CRD baseline Timeline (${baseline.reason}): ${baseline.milestonesUsed} milestones, ${baseline.employmentSpansSynced} employment spans.`,
				});
				if (baseline.summaryUpgraded) validatedSources += 1;
			}
		}
	} catch {
		/* baseline is best-effort */
	}

	// If Overview still has no ## Timeline, compose from timeline_entries / dates
	// (exams, land filings, start/end). Never replaces an existing Timeline section.
	try {
		setActiveProfileAudit({ runId: enrichRunId, sourceCorpus: 'overview-timeline-compose' });
		const composed = ensureOverviewTimelineCompose(detail.profile.id);
		if (composed.upgraded) {
			fieldsSet.add('summary');
			fieldsSet.add('timeline');
			totalsAdded.timelineEntries += composed.milestoneCount;
			outcomes.push({
				source: 'knowledge',
				status: 'merged',
				fieldsUpdated: ['summary', 'timeline'],
				countsAdded: {
					...emptyCounts(),
					timelineEntries: composed.milestoneCount,
				},
				note: `Overview ## Timeline composed from entries/dates (${composed.milestoneCount} milestones).`,
			});
			validatedSources += 1;
		}
	} catch {
		/* compose is best-effort */
	}

	// Keep audit log bounded after each enrich (latest-N per field on this profile).
	try {
		pruneProfileFieldAudit({
			profileId: detail.profile.id,
			keepPerField: Number(process.env.PROFILE_FIELD_AUDIT_KEEP || 25),
			maxAgeDays: process.env.PROFILE_FIELD_AUDIT_MAX_AGE_DAYS
				? Number(process.env.PROFILE_FIELD_AUDIT_MAX_AGE_DAYS)
				: null,
		});
	} catch {
		/* pruning is best-effort */
	}

	return {
		profileId: detail.profile.id,
		profileSlug: detail.profile.slug,
		profileName: detail.profile.name,
		profileType: detail.profile.profileType,
		validatedSources,
		heldNameOnlyNotes,
		fieldsUpdated: [...fieldsSet],
		totalsAdded,
		outcomes,
		durationMs: Date.now() - t0,
	};
		},
	);
}

/**
 * Batch-enrich captured profiles prioritized by pinned status, link count, and missing details.
 */
export async function enrichBatchProfiles(
	opts: EnrichBatchOptions = {},
): Promise<EnrichBatchReport> {
	const t0 = Date.now();
	const db = getProfilesDb();
	const limit = Math.max(1, Math.min(200, Math.floor(Number(opts.limit ?? 30))));

	const where: string[] = ['length(p.normalized_name) >= 4'];
	const params: Array<string | number> = [];

	if (opts.profileType && opts.profileType !== 'all') {
		where.push('p.profile_type = ?');
		params.push(opts.profileType);
	}
	if (opts.pinnedOnly) {
		where.push(`p.status = 'pinned'`);
	}
	if (opts.onlyMissingSummaryOrDetails) {
		where.push(`(length(trim(COALESCE(p.summary, ''))) < 120 OR p.start_date IS NULL)`);
	}

	const rows = db
		.prepare(
			`SELECT p.id, p.slug, p.name, p.profile_type
       FROM profiles p
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE p.status WHEN 'pinned' THEN 0 ELSE 1 END,
         (SELECT COUNT(*) FROM profile_links pl WHERE pl.from_profile_id = p.id OR pl.to_profile_id = p.id) DESC,
         (SELECT COUNT(*) FROM timeline_entries te WHERE te.profile_id = p.id) DESC,
         p.updated_at DESC
       LIMIT ?`,
		)
		.all(...params, limit) as Array<{ id: string; slug: string; name: string; profile_type: ProfileType }>;

	const report: EnrichBatchReport = {
		processed: 0,
		validatedEnrichments: 0,
		nameOnlyNotesRecorded: 0,
		totalFieldsUpdated: 0,
		totalEmploymentsAdded: 0,
		totalLocationsAdded: 0,
		totalTimelineAdded: 0,
		results: [],
		durationMs: 0,
	};

	for (const r of rows) {
		const res = await enrichProfile(r.id, opts);
		if (!res) continue;
		report.processed += 1;
		if (res.validatedSources > 0) report.validatedEnrichments += 1;
		report.nameOnlyNotesRecorded += res.heldNameOnlyNotes;
		report.totalFieldsUpdated += res.fieldsUpdated.length;
		report.totalEmploymentsAdded += res.totalsAdded.employments;
		report.totalLocationsAdded += res.totalsAdded.locations;
		report.totalTimelineAdded += res.totalsAdded.timelineEntries;
		report.results.push({
			slug: res.profileSlug,
			name: res.profileName,
			profileType: res.profileType,
			validatedSources: res.validatedSources,
			heldNameOnlyNotes: res.heldNameOnlyNotes,
			fieldsUpdated: res.fieldsUpdated,
		});
	}

	report.durationMs = Date.now() - t0;
	return report;
}
