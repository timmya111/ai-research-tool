/**
 * Detect whether a firm is linked to an external live listing / registry URL
 * (MineralAnswers producer page, BrokerCheck, company site, etc.).
 * Excludes our FINRA visualizer URLs and archival EDGAR browse links.
 *
 * Also ranks website URLs so merges prefer an official company site as primary
 * while still keeping MineralAnswers / Wikipedia / etc. as secondary url= rows.
 */

const LIVE_LISTING_META_KEYS = [
	'mineralAnswersUrl',
	'mineralAnswersTxUrl',
	'mineralAnswersOkUrl',
	'brokercheckUrl',
	'brokerCheckUrl',
	'adviserInfoUrl',
	'companyUrl',
	'website',
	'websiteUrl',
	'homepage',
] as const;

function hostnameOfUrl(raw: string): string | null {
	const text = String(raw || '').trim();
	if (!text) return null;
	try {
		const withProto = /^https?:\/\//i.test(text) ? text : `https://${text}`;
		return new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
	} catch {
		return null;
	}
}

/** True for external directories / company listings; false for our app + archival filing browsers. */
export function isLiveListingUrl(raw: string): boolean {
	const host = hostnameOfUrl(raw);
	if (!host) return false;
	if (host === 'localhost' || host.startsWith('127.') || host.endsWith('.local')) return false;
	if (host.includes('finra-sec-data-visualizer')) return false;
	if (host === 'sec.gov' || host.endsWith('.sec.gov')) {
		// adviserinfo is a live IA registry; plain EDGAR browse is archival
		return host.includes('adviserinfo');
	}
	if (host.includes('wikipedia.org') || host.includes('wikidata.org')) return false;
	return true;
}

/**
 * Higher = better primary website for a profile card.
 * Official company domains beat registries, MineralAnswers, Wikipedia, social, and app URLs.
 */
export function urlPreferenceScore(raw: string): number {
	const host = hostnameOfUrl(raw);
	if (!host) return 0;
	if (host === 'localhost' || host.startsWith('127.') || host.endsWith('.local')) return 0;
	// Google product help / mail — never promote as entity website.
	if (
		host === 'support.google.com' ||
		host === 'mail.google.com' ||
		host === 'accounts.google.com' ||
		host === 'docs.google.com' ||
		host === 'drive.google.com'
	) {
		return 0;
	}
	// Tourist guides — often inaccurate for research; never promote as website.
	if (host === 'lonelyplanet.com' || host.endsWith('.lonelyplanet.com')) {
		return 0;
	}
	// Real-estate listing aggregators — often 403; never promote as website.
	if (/(?:^|\.)(?:zillow|redfin|realtor|trulia)\.com$/i.test(host)) {
		return 0;
	}
	// Weather / consumer news — never promote as website.
	if (
		/(?:^|\.)(?:accuweather|wunderground|weatherbug|cnn|foxnews|msnbc|nbcnews|cbsnews|nytimes|washingtonpost|usatoday|latimes|nypost|theguardian|reuters|bloomberg|cnbc|forbes|apnews|politico|axios|dallasnews|star-telegram|chron|npr)\.(?:com|org|co\.uk)$/i.test(
			host,
		) ||
		host === 'weather.com' ||
		host === 'weather.gov' ||
		host === 'msn.com' ||
		host === 'bbc.com' ||
		host === 'time.com'
	) {
		return 0;
	}
	try {
		const path = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).pathname.toLowerCase();
		if (
			/\/(?:opinion|opinions|editorial|op-ed|oped|column|columns|columnist|commentary|guest-essay)(?:\/|$)/i.test(
				path,
			) ||
			/\/(?:weather|forecast|hourly-weather|radar)(?:\/|$)/i.test(path)
		) {
			return 0;
		}
	} catch {
		/* ignore */
	}
	// Brand storefront / shopping / ads — never promote as website.
	if (
		host === 'mead.com' ||
		host.endsWith('.mead.com') ||
		/(?:^|\.)(?:amazon|ebay|walmart|target|etsy|aliexpress|shein|temu|bestbuy|homedepot|lowes|wayfair|shopify|myshopify|craigslist|doubleclick|googlesyndication|taboola|outbrain|criteo|amazon-adsystem)\.(?:com|net|org)$/i.test(
			host,
		)
	) {
		return 0;
	}
	try {
		const shopPath = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).pathname.toLowerCase();
		if (
			/\/(?:shop|shopping|store|product|products|catalog|cart|checkout|buy|marketplace|ads?|advert|advertising|sponsored)(?:\/|$)/i.test(
				shopPath,
			)
		) {
			return 0;
		}
	} catch {
		/* ignore */
	}
	// People-finder / data-broker pages are loose & fraud-prone — never promote as website.
	if (
		/(?:^|\.)(?:spokeo|whitepages|beenverified|truepeoplesearch|fastpeoplesearch|radaris|mylife|intelius|peoplefinders|peoplefinder|ussearch|instantcheckmate|cyberbackgroundchecks|officialusa)\.com$/i.test(
			host,
		)
	) {
		return 0;
	}
	if (host.includes('finra-sec-data-visualizer')) return 5;
	// Encyclopedia / academic citations — keep as Sources identifiers; never Website ↗.
	if (host.includes('wikipedia.org') || host.includes('wikidata.org')) return 0;
	if (
		host.includes('jstor.org') ||
		host.includes('ebsco.com') ||
		host.includes('ebscohost.com') ||
		host.includes('time.graphics') ||
		host.includes('propublica.org')
	) {
		return 0;
	}
	// PDF attachments are sources, not entity websites.
	try {
		const path = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).pathname.toLowerCase();
		if (/\.pdf$/i.test(path)) return 0;
	} catch {
		/* ignore */
	}
	if (
		host.includes('youtube.com') ||
		host === 'youtu.be' ||
		host.includes('linkedin.com') ||
		host.includes('twitter.com') ||
		host === 'x.com' ||
		host.includes('facebook.com') ||
		host.includes('instagram.com')
	) {
		return 20;
	}
	if (
		host.includes('bloomberg.com') ||
		host.includes('reuters.com') ||
		host.includes('nytimes.com') ||
		host.includes('wsj.com') ||
		host.includes('ft.com')
	) {
		return 25;
	}
	if (host.includes('mineralanswers.com')) return 50;
	if (host.includes('okcountyrecords.com') || host.includes('oklahomacounty.org')) return 45;
	if (host.includes('brokercheck.finra.org') || host.includes('finra.org')) return 70;
	if (host.includes('adviserinfo.sec.gov')) return 70;
	if (host === 'sec.gov' || host.endsWith('.sec.gov')) return 40;
	// Generic https host → treat as official / company site
	return 100;
}

/** True when the URL looks like a first-party company / org website. */
export function isOfficialWebsiteUrl(raw: string): boolean {
	return urlPreferenceScore(raw) >= 100;
}

/** Pick the best primary website from a list (official company site preferred). */
export function pickPreferredWebsiteUrl(urls: Array<string | null | undefined>): string | null {
	let best: string | null = null;
	let bestScore = -1;
	for (const raw of urls) {
		const u = String(raw || '').trim();
		if (!u || !/^https?:\/\//i.test(u)) continue;
		const score = urlPreferenceScore(u);
		if (score > bestScore) {
			bestScore = score;
			best = u;
		} else if (score === bestScore && best && u.length < best.length) {
			// Prefer shorter canonical homepage over deep links at the same tier
			best = u;
		}
	}
	return bestScore > 0 ? best : null;
}

/** Sort url identifiers so official sites come first; other schemes unchanged relative order. */
export function sortIdentifiersByUrlPreference<T extends { scheme: string; value: string }>(
	identifiers: T[],
): T[] {
	return [...identifiers].sort((a, b) => {
		const sa = String(a.scheme || '').toLowerCase();
		const sb = String(b.scheme || '').toLowerCase();
		if (sa !== sb) return sa.localeCompare(sb);
		if (sa === 'url') {
			const diff = urlPreferenceScore(b.value) - urlPreferenceScore(a.value);
			if (diff !== 0) return diff;
		}
		return String(a.value).localeCompare(String(b.value));
	});
}

function urlsFromMetadata(meta: Record<string, unknown> | null | undefined): string[] {
	if (!meta || typeof meta !== 'object') return [];
	const out: string[] = [];
	for (const key of LIVE_LISTING_META_KEYS) {
		const v = meta[key];
		if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) out.push(v.trim());
	}
	return out;
}

export function detectFirmLiveSourceUrl(
	meta: Record<string, unknown> | null | undefined,
	identifiers?: Array<{ scheme: string; value: string }> | null,
): boolean {
	for (const u of urlsFromMetadata(meta)) {
		if (isLiveListingUrl(u)) return true;
	}
	for (const id of identifiers || []) {
		if (String(id.scheme || '').toLowerCase() !== 'url') continue;
		if (isLiveListingUrl(id.value)) return true;
	}
	return false;
}

/** True when FINRA BrokerCheck or SEC IA scope from the visualizer/API is ACTIVE. */
export function detectFirmActiveFinraScope(
	meta: Record<string, unknown> | null | undefined,
): boolean {
	if (!meta || typeof meta !== 'object') return false;
	const bc = String(meta.finraBcScope || '').trim().toUpperCase();
	const ia = String(meta.finraIaScope || '').trim().toUpperCase();
	return bc === 'ACTIVE' || ia === 'ACTIVE';
}

/**
 * HoldCo / unregulated parent marked active via corporate status (no direct FINRA CRD).
 * Used by UI current-firm tint and store hasActiveFinraScope rollup.
 */
export function detectFirmActiveHoldingStatus(
	meta: Record<string, unknown> | null | undefined,
): boolean {
	if (!meta || typeof meta !== 'object') return false;
	const ops = String(meta.operationalStatus || meta.operational_status || '')
		.trim()
		.toUpperCase();
	return ops === 'ACTIVE_HOLDING_OR_UNREGULATED';
}

/**
 * True when the firm itself is FINRA-active, or is an active holding company
 * (ACTIVE_HOLDING_OR_UNREGULATED). Callers that can query owned OpCos should OR this
 * with {@link firmHasActiveOwnedOperatingScope}.
 */
export function detectFirmActiveFinraOrHoldingScope(
	meta: Record<string, unknown> | null | undefined,
): boolean {
	return detectFirmActiveFinraScope(meta) || detectFirmActiveHoldingStatus(meta);
}

/** True when the firm has a stock ticker (identifier or metadata) — treated as live/listed. */
export function detectFirmActiveTicker(
	meta: Record<string, unknown> | null | undefined,
	identifiers?: Array<{ scheme: string; value: string }> | null,
): boolean {
	const metaTicker = String(meta?.ticker || '')
		.trim()
		.toUpperCase();
	if (/^[A-Z][A-Z0-9.]{0,9}$/.test(metaTicker)) return true;
	for (const id of identifiers || []) {
		if (String(id.scheme || '').toLowerCase() !== 'ticker') continue;
		const v = String(id.value || '')
			.trim()
			.toUpperCase();
		if (/^[A-Z][A-Z0-9.]{0,9}$/.test(v)) return true;
	}
	return false;
}

/** How far back contract / timeline activity still counts as "current" for undated firms. */
export const FIRM_RECENT_ACTIVITY_YEARS = 7;

function yearsAgoIsoDate(years: number, from = new Date()): string {
	const d = new Date(from);
	d.setUTCFullYear(d.getUTCFullYear() - years);
	return d.toISOString().slice(0, 10);
}

/** Newest ISO date (YYYY / YYYY-MM / YYYY-MM-DD) found in an Overview ## Timeline block. */
export function newestTimelineDateFromSummary(summary?: string | null): string | null {
	const text = String(summary || '');
	if (!text) return null;
	const tlMatch = text.match(/##\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b([\s\S]*?)(?=\n##\s+|$)/i);
	const section = tlMatch ? tlMatch[1]! : text.slice(0, 4000);
	let newest: string | null = null;
	for (const m of section.matchAll(/\*\*((?:1[89]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\*\*/g)) {
		const raw = m[1]!;
		if (!newest || raw > newest) newest = raw;
	}
	if (!newest) {
		for (const m of section.matchAll(/\b((?:1[89]|20)\d{2}-\d{2}-\d{2})\b/g)) {
			const raw = m[1]!;
			if (!newest || raw > newest) newest = raw;
		}
	}
	return newest;
}

/**
 * True when hydrate/enrich recorded recentActivityAt, or the Overview timeline still
 * shows activity within FIRM_RECENT_ACTIVITY_YEARS (small contractors without wiki dates).
 */
export function detectFirmRecentActivity(
	meta: Record<string, unknown> | null | undefined,
	summary?: string | null,
	now = new Date(),
): boolean {
	const cutoff = yearsAgoIsoDate(FIRM_RECENT_ACTIVITY_YEARS, now);
	const metaAt = String(meta?.recentActivityAt || '').trim();
	if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(metaAt) && metaAt >= cutoff.slice(0, metaAt.length)) {
		return true;
	}
	const fromSummary = newestTimelineDateFromSummary(summary);
	if (fromSummary && fromSummary >= cutoff.slice(0, fromSummary.length)) {
		return true;
	}
	return false;
}
