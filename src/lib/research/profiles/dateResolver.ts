import http from 'node:http';
import {
	clampStartDateNotAfterToday,
	isIsoDateAfterLocalToday,
	normalizeIsoDate,
	normalizeText,
	stripLegalSuffixes,
} from '@/lib/research/profiles/normalize';
import type { ProfileType } from '@/lib/research/profiles/types';
import { detectFirmRecentActivity } from '@/lib/research/profiles/liveListing';

function fetchLocalHttpText(urlStr: string, timeoutMs = 4000, redirectsLeft = 4): Promise<string | null> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (val: string | null) => {
			if (settled) return;
			settled = true;
			resolve(val);
		};
		try {
			const u = new URL(urlStr);
			const req = http.get(
				{
					hostname: u.hostname,
					port: u.port ? Number(u.port) : 80,
					path: u.pathname + u.search,
					agent: false,
					headers: { Connection: 'close', Accept: 'text/html' },
					timeout: timeoutMs,
				},
				(res) => {
					const status = res.statusCode || 0;
					if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
						res.resume();
						const nextUrl = new URL(res.headers.location, urlStr).toString();
						void fetchLocalHttpText(nextUrl, timeoutMs, redirectsLeft - 1).then(finish);
						return;
					}
					if (status !== 200) {
						res.resume();
						finish(null);
						return;
					}
					const chunks: Buffer[] = [];
					let totalBytes = 0;
					res.on('data', (c: Buffer) => {
						// Cap read at 220 KB — RLCONF, infobox, and lead paragraphs are always in the top portion
						if (totalBytes < 220_000) {
							chunks.push(c);
							totalBytes += c.length;
						}
					});
					res.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
					res.on('error', () => finish(null));
				},
			);
			req.on('timeout', () => {
				req.destroy();
				finish(null);
			});
			req.on('error', () => finish(null));
		} catch {
			finish(null);
		}
	});
}

const UA = 'AIResearchTool/1.0 (local-research-workbench; contact=local)';

function getLocalKiwixBase(): string {
	const raw = String(process.env.KIWIX_SERVE_ORIGIN || process.env.RESEARCH_KIWIX_ORIGIN || '')
		.trim()
		.replace(/\/$/, '');
	return `${raw || 'http://127.0.0.1:8765'}/content/wikipedia_en_all_maxi`;
}

function decodeHtmlEntities(s: string): string {
	return s
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&ndash;/gi, '–')
		.replace(/&mdash;/gi, '—')
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/<[^>]+>/g, ' ')
		.replace(/\[\d+\]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Parse startDate, endDate, categories, and lead text directly from a Wikipedia article's HTML
 * (served locally by kiwix-serve with zero rate limits).
 */
export function parseWikipediaArticleHtml(
	html: string,
	profileType: ProfileType,
): {
	title: string | null;
	leadText: string;
	categories: string[];
	startDate: string | null;
	endDate: string | null;
	matchesType: boolean;
} {
	if (!html || html.length < 400) {
		return { title: null, leadText: '', categories: [], startDate: null, endDate: null, matchesType: false };
	}

	// 1. Parse RLCONF wgTitle & wgCategories
	let title: string | null = null;
	let categories: string[] = [];
	const titleM = html.match(/"wgTitle"\s*:\s*("(?:\\.|[^"\\])*")/);
	if (titleM) {
		try {
			title = String(JSON.parse(titleM[1]!));
		} catch {
			title = titleM[1]!
				.slice(1, -1)
				.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
				.replace(/\\"/g, '"');
		}
	}
	const catsM = html.match(/"wgCategories"\s*:\s*(\[[^\]]*\])/);
	if (catsM) {
		try {
			const parsed = JSON.parse(catsM[1]!) as unknown;
			if (Array.isArray(parsed)) categories = parsed.map(String);
		} catch {
			/* ignore */
		}
	}
	const catsLow = categories.map((c) => c.toLowerCase());
	if (catsLow.some((c) => c.includes('disambiguation'))) {
		return { title, leadText: '', categories, startDate: null, endDate: null, matchesType: false };
	}

	// 2. Extract lead paragraphs (first ~1200 chars of visible <p> text)
	const bodyStart = html.indexOf('<body');
	const bodySlice = html.slice(bodyStart >= 0 ? bodyStart : 0, (bodyStart >= 0 ? bodyStart : 0) + 45_000);
	const pChunks: string[] = [];
	for (const pm of bodySlice.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
		const txt = decodeHtmlEntities(pm[1] || '');
		if (txt.length >= 40) {
			pChunks.push(txt);
			if (pChunks.join(' ').length >= 1000) break;
		}
	}
	const leadText = pChunks.join(' ').slice(0, 1200);

	// 3. Strict profileType verification via categories + lead text
	const hasPersonCat = catsLow.some((c) => /\b(?:\d{4} births|\d{4} deaths|living people|alumni|politicians|businesspeople|executives|lawyers|scientists|officers|generals)\b/.test(c));
	const hasFirmCat = catsLow.some((c) => /\b(?:companies|banks|firms|corporations|businesses|financial services|manufacturers|retailers|airlines|railroads|brands|subsidiaries|law firms|insurers|publishers|utilities|producers|contractors)\b/.test(c));
	const hasEduCat = catsLow.some((c) => /\b(?:universities|colleges|schools|seminaries|academies|educational institutions)\b/.test(c));
	const hasHospCat = catsLow.some((c) => /\b(?:hospitals|medical centers|clinics|health systems|healthcare)\b/.test(c));
	const hasGovCat = catsLow.some((c) => /\b(?:agencies|departments|ministries|governments|courts|commissions|boards|military|legislatures|parliaments|countries|states|municipalities|counties|cities)\b/.test(c));
	const hasNonprofitCat = catsLow.some((c) => /\b(?:non-profit|nonprofit|foundations|charities|associations|organizations|organisations|societies|institutes|churches|families|dynasties|clubs|unions|alliances|councils)\b/.test(c));

	let matchesType = false;
	if (profileType === 'person') {
		matchesType = hasPersonCat || wikiMatchesProfileType('person', leadText);
	} else if (profileType === 'firm') {
		matchesType = !hasPersonCat && (hasFirmCat || wikiMatchesProfileType('firm', leadText));
	} else if (profileType === 'education') {
		matchesType = !hasPersonCat && (hasEduCat || wikiMatchesProfileType('education', leadText));
	} else if (profileType === 'medical_hospital') {
		matchesType = !hasPersonCat && (hasHospCat || wikiMatchesProfileType('medical_hospital', leadText));
	} else if (profileType === 'government') {
		matchesType = !hasPersonCat && (hasGovCat || wikiMatchesProfileType('government', leadText));
	} else if (profileType === 'nonprofit') {
		matchesType = !hasPersonCat && (hasNonprofitCat || wikiMatchesProfileType('nonprofit', leadText));
	} else {
		matchesType = true;
	}

	if (!matchesType) {
		return { title, leadText, categories, startDate: null, endDate: null, matchesType: false };
	}

	let startDate: string | null = null;
	let endDate: string | null = null;

	// 4. Parse Infobox structured rows (<table class="infobox ...">)
	const ibMatch = html.match(/<table\b[^>]*class="[^"]*infobox[^"]*"[^>]*>([\s\S]*?)<\/table>/i);
	const ibHtml = ibMatch ? ibMatch[1]! : '';

	if (profileType === 'person') {
		const bdayM = ibHtml.match(/class="[^"]*\bbday\b[^"]*"[^>]*>([^<]+)</i);
		if (bdayM) startDate = parseDateToken(decodeHtmlEntities(bdayM[1]!));
		const ddayM = ibHtml.match(/class="[^"]*\bdday\b[^"]*"[^>]*>([^<]+)</i);
		if (ddayM) endDate = parseDateToken(decodeHtmlEntities(ddayM[1]!));

		for (const tr of ibHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
			const thM = tr[1]!.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);
			const tdM = tr[1]!.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
			if (!thM || !tdM) continue;
			const label = decodeHtmlEntities(thM[1]!).toLowerCase();
			const val = decodeHtmlEntities(tdM[1]!);
			if (!startDate && /^born\b/.test(label)) {
				const dm = val.match(new RegExp(`(${DATE_TOKEN_RE})`, 'i'));
				if (dm) startDate = parseDateToken(dm[1]);
			}
			if (!endDate && /^died\b/.test(label)) {
				const dm = val.match(new RegExp(`(${DATE_TOKEN_RE})`, 'i'));
				if (dm) endDate = parseDateToken(dm[1]);
			}
		}
		// Fallback to Wikipedia categories ("1912 births", "1973 deaths")
		if (!startDate) {
			for (const c of categories) {
				const m = c.match(/^((?:1[4-9]|20)\d{2})\s+births$/i);
				if (m) {
					startDate = m[1]!;
					break;
				}
			}
		}
		if (!endDate) {
			for (const c of categories) {
				const m = c.match(/^((?:1[4-9]|20)\d{2})\s+deaths$/i);
				if (m) {
					endDate = m[1]!;
					break;
				}
			}
		}
	} else {
		for (const tr of ibHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
			const thM = tr[1]!.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);
			const tdM = tr[1]!.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
			if (!thM || !tdM) continue;
			const label = decodeHtmlEntities(thM[1]!).toLowerCase();
			const val = decodeHtmlEntities(tdM[1]!);
			if (
				!startDate &&
				/^(?:founded|established|formed|incorporated|opened|chartered|created|constituted|date|start\s+date|in\s+operation)/.test(label)
			) {
				const spanM = val.match(new RegExp(`(${DATE_TOKEN_RE})\\s*[–—-]\\s*(${DATE_TOKEN_RE})`, 'i'));
				if (spanM) {
					startDate = parseDateToken(spanM[1]);
					if (!endDate) endDate = parseDateToken(spanM[2]);
				} else {
					const dm = val.match(new RegExp(`(${DATE_TOKEN_RE})`, 'i'));
					if (dm) startDate = parseDateToken(dm[1]);
				}
			}
			if (
				!endDate &&
				/^(?:defunct|dissolved|closed|disbanded|abolished|ended|end\s+date|terminated|ceased)/.test(label)
			) {
				const dm = val.match(new RegExp(`(${DATE_TOKEN_RE})`, 'i'));
				if (dm) {
					const d = parseDateToken(dm[1]);
					if (d && (!startDate || d >= startDate)) endDate = d;
				}
			}
		}
		// Fallback to Wikipedia establishment / disestablishment categories
		if (!startDate) {
			for (const c of categories) {
				const m =
					c.match(/\bestablished\s+in\s+((?:1[4-9]|20)\d{2})\b/i) ||
					c.match(/^((?:1[4-9]|20)\d{2})\s+establishments\b/i);
				if (m) {
					startDate = m[1]!;
					break;
				}
			}
		}
		if (!endDate) {
			for (const c of categories) {
				const m =
					c.match(/\bdisestablished\s+in\s+((?:1[4-9]|20)\d{2})\b/i) ||
					c.match(/^((?:1[4-9]|20)\d{2})\s+disestablishments\b/i);
				if (m && (!startDate || m[1]! >= startDate.slice(0, 4))) {
					endDate = m[1]!;
					break;
				}
			}
		}
	}

	// 5. Fallback to lead prose extraction
	if (!startDate || !endDate) {
		const prose = extractDatesFromProse(leadText, profileType, title || undefined);
		if (!startDate && prose.startDate) startDate = prose.startDate;
		if (!endDate && prose.endDate) endDate = prose.endDate;
	}

	return { title, leadText, categories, startDate, endDate, matchesType: true };
}

/**
 * Look up an entity directly against the local offline Kiwix Wikipedia ZIM server (zero rate limits, ~2ms/article).
 */
export async function lookupLocalKiwixEntityDates(input: {
	name: string;
	profileType: ProfileType;
	existingWikiUrl?: string | null;
}): Promise<ResolvedEntityDates | null> {
	const base = getLocalKiwixBase();
	const candidates = buildWikiTitleCandidates(input.name, input.profileType);
	if (input.existingWikiUrl) {
		const m = input.existingWikiUrl.match(/wikipedia\.org\/wiki\/([^#?]+)/i);
		if (m) {
			const dec = decodeURIComponent(m[1]!).replace(/_/g, ' ').trim();
			if (dec && !candidates.some((c) => c.toLowerCase() === dec.toLowerCase())) {
				candidates.unshift(dec);
			}
		}
	}

	for (const cand of candidates) {
		const slug = encodeURIComponent(cand.replace(/\s+/g, '_')).replace(/%2F/g, '/');
		try {
			const html = await fetchLocalHttpText(`${base}/${slug}`, 4_000);
			if (!html) continue;
			const parsed = parseWikipediaArticleHtml(html, input.profileType);
			if (!parsed.matchesType) continue;
			if (!parsed.startDate && !parsed.endDate && !parsed.leadText) continue;
			const resolvedTitle = parsed.title || cand;
			return {
				startDate: parsed.startDate,
				endDate: parsed.endDate,
				qid: null,
				wikiUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/ /g, '_'))}`,
				wikiTitle: resolvedTitle,
				wikiExtract: parsed.leadText || null,
				source: 'local_kiwix_wikipedia',
			};
		} catch {
			return null;
		}
	}
	return null;
}

export type ResolvedEntityDates = {
	startDate: string | null;
	endDate: string | null;
	qid: string | null;
	wikiUrl: string | null;
	wikiTitle: string | null;
	wikiExtract: string | null;
	source: string | null;
};

const MONTH_RE =
	'(?:Jan(?:uary|\\.)?|Feb(?:ruary|\\.)?|Mar(?:ch|\\.)?|Apr(?:il|\\.)?|May|Jun(?:e|\\.)?|Jul(?:y|\\.)?|Aug(?:ust|\\.)?|Sep(?:t(?:ember)?|\\.)?|Oct(?:ober|\\.)?|Nov(?:ember|\\.)?|Dec(?:ember|\\.)?)';
const DATE_TOKEN_RE = `(?:\\d{4}-\\d{2}-\\d{2}|${MONTH_RE}\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+${MONTH_RE}\\s+\\d{4}|${MONTH_RE}\\s+\\d{4}|(?:1[5-9]|20)\\d{2})`;

function parseDateToken(raw: string | null | undefined): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (us) {
		const y = Number(us[3]);
		if (y >= 1400 && y <= 2030) {
			return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
		}
	}
	const norm = normalizeIsoDate(s).date;
	if (!norm) return null;
	const yr = Number(norm.slice(0, 4));
	if (!Number.isFinite(yr) || yr < 1000 || yr > 2030) return null;
	return norm;
}

/**
 * Extract verified startDate (birth / founding / incorporation / event start) and
 * endDate (death / dissolution / defunct / event end) from prose or summary text.
 */
export function extractDatesFromProse(
	rawText: string,
	profileType: ProfileType,
	entityName?: string,
): { startDate: string | null; endDate: string | null } {
	const text = String(rawText || '')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/\*([^*]+)\*/g, '$1')
		.replace(/[\r\n]+/g, '\n')
		.trim();
	if (!text) return { startDate: null, endDate: null };

	// Only inspect the lead portion (before ## Land Deeds or ## Timeline) for entity lifespan dates
	const cutIdx = (() => {
		const idxLd = text.indexOf('## Land Deeds');
		const idxTl = text.indexOf('## Timeline');
		const idxSrc = text.indexOf('## Sources');
		const cands = [idxLd, idxTl, idxSrc].filter((n) => n >= 0);
		return cands.length ? Math.min(...cands) : text.length;
	})();
	const lead = text.slice(0, Math.min(cutIdx, 2200)).trim();
	const leadSingle = lead.replace(/\s+/g, ' ');

	let startDate: string | null = null;
	let endDate: string | null = null;

	if (profileType === 'person') {
		// 1. Standard bio lifespan in opening sentence: "Name (May 1, 1912 – February 22, 1973)" or "(1839–1937)"
		const parenLife = leadSingle.slice(0, 320).match(
			new RegExp(`\\((?:(?:born|b\\.)\\s+)?(${DATE_TOKEN_RE})\\s*[–—-]\\s*(?:(?:died|d\\.)\\s+)?(${DATE_TOKEN_RE})\\)`, 'i'),
		);
		if (parenLife) {
			const s = parseDateToken(parenLife[1]);
			const e = parseDateToken(parenLife[2]);
			if (s && e && Number(e.slice(0, 4)) >= Number(s.slice(0, 4)) + 15) {
				startDate = s;
				endDate = e;
			}
		}
		// 2. "(born June 18, 1937)" or "(b. 1945)"
		if (!startDate) {
			const bornParen = leadSingle.slice(0, 400).match(
				new RegExp(`\\((?:born|b\\.)\\s+(?:on\\s+)?(${DATE_TOKEN_RE})(?:[,;\\s)]|$)`, 'i'),
			);
			if (bornParen) startDate = parseDateToken(bornParen[1]);
		}
		if (!startDate) {
			const bornProse = leadSingle.slice(0, 600).match(
				new RegExp(`\\bwas\\s+born\\s+(?:on\\s+|in\\s+)?(${DATE_TOKEN_RE})\\b`, 'i'),
			);
			if (bornProse) startDate = parseDateToken(bornProse[1]);
		}
		if (!endDate) {
			const diedProse = leadSingle.slice(0, 700).match(
				new RegExp(`\\b(?:died|passed\\s+away)\\s+(?:on\\s+|in\\s+)?(${DATE_TOKEN_RE})\\b`, 'i'),
			);
			if (diedProse) {
				const d = parseDateToken(diedProse[1]);
				if (d && (!startDate || d >= startDate)) endDate = d;
			}
		}
		return { startDate, endDate };
	}

	if (profileType === 'historic_event') {
		// Prefer full YYYY-MM-DD dates from the lead text before falling back to partial/year tokens in the title.
		// Never use a sourced start after local calendar today (future effective/deadline dates stay out of startDate).
		const hayLead = leadSingle.slice(0, 700);
		const hay = `${entityName || ''} ${hayLead}`;

		// Title version cue: "CNSA 2.0" + "2.0 of 2022" → 2022
		const verM = String(entityName || '').match(/\b(\d+)\.(\d+)\b/);
		if (verM) {
			const verRe = new RegExp(
				`\\b${verM[1]}\\.${verM[2]}\\s+of\\s+((?:1[6-9]|20)\\d{2})\\b`,
				'i',
			);
			const vm = hayLead.match(verRe);
			if (vm?.[1]) {
				const y = clampStartDateNotAfterToday(vm[1]);
				if (y) return { startDate: y, endDate: null };
			}
		}

		const spanM = hayLead.match(new RegExp(`(${DATE_TOKEN_RE})\\s*[–—-]\\s*(${DATE_TOKEN_RE})`, 'i'));
		if (spanM) {
			const s = clampStartDateNotAfterToday(parseDateToken(spanM[1]));
			const e = parseDateToken(spanM[2]);
			if (s && e && e >= s && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
				return { startDate: s, endDate: e };
			}
		}
		const allMatches = hayLead.match(new RegExp(`\\b(?:${DATE_TOKEN_RE})\\b`, 'gi')) || [];
		const dayCands: string[] = [];
		const yearCands: string[] = [];
		for (const rawTok of allMatches) {
			const parsed = parseDateToken(rawTok);
			if (!parsed || isIsoDateAfterLocalToday(parsed)) continue;
			if (/^\d{4}-\d{2}-\d{2}$/.test(parsed)) dayCands.push(parsed);
			else if (/^\d{4}$/.test(parsed)) yearCands.push(parsed);
		}
		dayCands.sort();
		yearCands.sort();
		if (dayCands[0]) {
			startDate = dayCands[0];
			if (spanM) {
				const e = parseDateToken(spanM[2]);
				if (e && e >= startDate) endDate = e;
			}
			return { startDate, endDate };
		}
		const spanFallback = hay.match(new RegExp(`(${DATE_TOKEN_RE})\\s*[–—-]\\s*(${DATE_TOKEN_RE})`, 'i'));
		if (spanFallback) {
			const s = clampStartDateNotAfterToday(parseDateToken(spanFallback[1]));
			const e = parseDateToken(spanFallback[2]);
			if (s && e && e >= s) {
				return { startDate: s, endDate: e };
			}
		}
		if (yearCands[0]) {
			startDate = yearCands[0];
			return { startDate, endDate };
		}
		const singleM = hay.match(new RegExp(`\\b(${DATE_TOKEN_RE})\\b`, 'i'));
		if (singleM) {
			startDate = clampStartDateNotAfterToday(parseDateToken(singleM[1]));
		}
		return { startDate, endDate };
	}

	// Firms, nonprofits, government, education, medical_hospital, region:
	// 1. FINRA / BrokerCheck approval line: "Approved 2018-10-10"
	const approvedM = leadSingle.match(/\bApproved\s+(\d{4}-\d{2}-\d{2})\b/i);
	if (approvedM) startDate = parseDateToken(approvedM[1]);

	// 2. Leading parenthetical lifespan right near entity name: "Humble Oil (1911–1973)"
	if (!startDate) {
		const orgSpan = leadSingle.slice(0, 260).match(
			new RegExp(`\\((${DATE_TOKEN_RE})\\s*[–—-]\\s*(${DATE_TOKEN_RE})\\)`, 'i'),
		);
		if (orgSpan) {
			const s = parseDateToken(orgSpan[1]);
			const e = parseDateToken(orgSpan[2]);
			if (s && e && e >= s) {
				startDate = s;
				endDate = e;
			}
		}
	}

	// 3. Explicit founding / formation / incorporation / establishment verbs
	if (!startDate) {
		const foundRe = new RegExp(
			`\\b(?:founded|established|incorporated|formed|chartered|created|organized|opened|launched|started|begun|originated|constituted)\\s+(?:in\\s+|on\\s+)?(${DATE_TOKEN_RE})\\b`,
			'i',
		);
		const m = leadSingle.match(foundRe);
		if (m) startDate = parseDateToken(m[1]);
	}
	if (!startDate) {
		const sinceRe = new RegExp(
			`\\b(?:operating|active|serving|in\\s+business)\\s+since\\s+(${DATE_TOKEN_RE})\\b`,
			'i',
		);
		const m = leadSingle.match(sinceRe);
		if (m) startDate = parseDateToken(m[1]);
	}

	// 4. Explicit dissolution / defunct / closure / merger-termination verbs
	if (!endDate) {
		const defunctRe = new RegExp(
			`\\b(?:dissolved|defunct|ceased\\s+operations|liquidated|shut\\s+down|closed\\s+(?:its\\s+doors|permanently|operations)|disbanded|abolished|terminated)\\s+(?:in\\s+|on\\s+)?(${DATE_TOKEN_RE})\\b`,
			'i',
		);
		const m = leadSingle.match(defunctRe);
		if (m) {
			const d = parseDateToken(m[1]);
			if (d && (!startDate || d >= startDate)) endDate = d;
		}
	}
	if (!endDate && /\b(?:former|defunct|dissolved|predecessor|historic(?:al)?)\b/i.test(leadSingle.slice(0, 350))) {
		const mergedRe = new RegExp(
			`\\b(?:merged\\s+into|folded\\s+into|absorbed\\s+into|renamed\\s+[A-Z][^.,;]{1,40})\\s+(?:in\\s+|on\\s+)?(${DATE_TOKEN_RE})\\b`,
			'i',
		);
		const m = leadSingle.match(mergedRe);
		if (m) {
			const d = parseDateToken(m[1]);
			if (d && (!startDate || d >= startDate)) endDate = d;
		}
	}

	return { startDate, endDate };
}

const FOUNDING_MILESTONE_RE =
	/\b(?:founded|established|incorporated|formed|chartered|created|organized|opened|launched|started|constituted|began\s+operations|inception)\b/i;

export type HydrationDateInference = {
	startDate: string | null;
	endDate: string | null;
	recentActivityAt: string | null;
	startDateSource: string | null;
	endDateSource: string | null;
};

/**
 * Bare two-word lender index names (`Homestead Mortgage`, `Summit Mortgage`) without
 * LLC/Inc/Corp/N.A./NMLS collide across charters. County deed stubs must not become a
 * single "founded YYYY" firm via timeline_earliest / Ollama hallucination.
 */
export function isAmbiguousBareLenderName(name: string): boolean {
	const n = String(name || '').replace(/\s+/g, ' ').trim();
	if (!n) return false;
	if (/\b(?:llc|l\.l\.c\.|inc\.?|corp\.?|ltd\.?|n\.?\s*a\.?|limited|company|co\.|lp|llp|pllc|pc)\b/i.test(n)) {
		return false;
	}
	if (/\bnmls\b|\b#\s*\d{4,}\b/i.test(n)) return false;
	// Adjective/Noun + Mortgage|Lending|Finance|Funding (no legal suffix)
	return /^(?:[A-Za-z][A-Za-z''.-]+)(?:\s+[A-Za-z][A-Za-z''.-]+)?\s+(?:Mortgage|Lending|Finance|Funding)$/i.test(
		n,
	);
}

/**
 * After Ollama hydrate builds milestones / ## Timeline, fill missing profile start/end
 * dates from prose + founding milestones, and surface the newest activity date for
 * "active firm" heuristics on small contractors without wiki founding dates.
 */
export function inferMissingProfileDatesFromEvidence(input: {
	profileType: ProfileType;
	name: string;
	summary?: string | null;
	milestones?: Array<{ date: string; title: string; summary?: string | null }>;
	existingStartDate?: string | null;
	existingEndDate?: string | null;
	/** County deed / ambiguous DBA stubs: never invent founding from first filing date. */
	skipTimelineEarliestStart?: boolean;
	ambiguousDba?: boolean;
	deedCopartyStub?: boolean;
}): HydrationDateInference {
	const existingStart = String(input.existingStartDate || '').trim() || null;
	const existingEnd = String(input.existingEndDate || '').trim() || null;
	const skipEarliest =
		Boolean(input.skipTimelineEarliestStart) ||
		Boolean(input.ambiguousDba) ||
		Boolean(input.deedCopartyStub) ||
		isAmbiguousBareLenderName(input.name);
	const prose = extractDatesFromProse(
		`${input.summary || ''}`,
		input.profileType,
		input.name,
	);

	// Person life dates: do not promote generic prose/content dates (incl. FINRA tenure prose).
	// Birth/death belong on wiki/vital paths — not hydrate milestone/content inference.
	const proseStartForType =
		input.profileType === 'person' ? null : clampStartDateNotAfterToday(prose.startDate);
	const proseEndForType = input.profileType === 'person' ? null : prose.endDate;

	let startDate = existingStart || proseStartForType || null;
	let endDate = existingEnd || proseEndForType || null;
	let startDateSource: string | null = existingStart
		? 'existing'
		: startDate && proseStartForType
			? 'prose'
			: null;
	let endDateSource: string | null = existingEnd
		? 'existing'
		: proseEndForType
			? 'prose'
			: null;

	// Persons are never "founded" — employment "Started as … registration" text matches
	// FOUNDING_MILESTONE_RE (\\bstarted\\b) and must not become yearborn/start_date.
	// FINRA CRD people especially: registration/exam/content dates stay on links/timeline only.
	const isPerson = input.profileType === 'person';
	const allowFoundingInfer = !isPerson;

	const milestoneDates: string[] = [];
	for (const m of input.milestones || []) {
		const d = parseDateToken(m.date) || normalizeIsoDate(m.date).date;
		if (!d) continue;
		milestoneDates.push(d);
		if (
			allowFoundingInfer &&
			!startDate &&
			d &&
			!isIsoDateAfterLocalToday(d) &&
			FOUNDING_MILESTONE_RE.test(`${m.title} ${m.summary || ''}`)
		) {
			startDate = d;
			startDateSource = 'milestone_founding';
		}
	}

	// Timeline bullets in the upgraded summary (when milestones array is thin)
	const tlMatch = String(input.summary || '').match(
		/##\s+(?:Timeline|Chronology|History|Key Dates|Milestones)\b([\s\S]*?)(?=\n##\s+|$)/i,
	);
	if (tlMatch) {
		for (const line of tlMatch[1]!.split('\n')) {
			const dm = line.match(/\*\*((?:1[89]|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\*\*/);
			if (!dm) continue;
			const d = parseDateToken(dm[1]!);
			if (!d) continue;
			milestoneDates.push(d);
			if (
				allowFoundingInfer &&
				!startDate &&
				d &&
				!isIsoDateAfterLocalToday(d) &&
				FOUNDING_MILESTONE_RE.test(line)
			) {
				startDate = d;
				startDateSource = 'timeline_founding';
			}
		}
	}

	milestoneDates.sort();
	const earliest = milestoneDates[0] || null;
	const newest = milestoneDates.length ? milestoneDates[milestoneDates.length - 1]! : null;

	// Firms / orgs with no founding source but still-recent contract/timeline activity:
	// use the earliest observed date as a soft start (tagged timeline_earliest). Skip when
	// all activity is stale so dormant contractors stay undated/inactive.
	// Also skip ambiguous bare lender DBAs / deed-coparty stubs (first county filing ≠ charter).
	const recentCutoffYear = new Date().getUTCFullYear() - 7;
	const newestYear = newest ? Number(String(newest).slice(0, 4)) : NaN;
	if (
		!skipEarliest &&
		!startDate &&
		earliest &&
		Number.isFinite(newestYear) &&
		newestYear >= recentCutoffYear &&
		input.profileType !== 'person' &&
		input.profileType !== 'historic_event' &&
		input.profileType !== 'region' && input.profileType !== 'structure'
	) {
		startDate = earliest;
		startDateSource = 'timeline_earliest';
	}

	return {
		startDate: existingStart ? existingStart : startDate,
		endDate: existingEnd ? existingEnd : endDate,
		recentActivityAt: newest,
		startDateSource: existingStart ? 'existing' : startDateSource,
		endDateSource: existingEnd ? 'existing' : endDateSource,
	};
}

export function extractWikidataTime(
	claims: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>> | undefined,
	prop: string,
): string | null {
	const arr = claims?.[prop];
	if (!Array.isArray(arr) || arr.length === 0) return null;
	for (const item of arr) {
		const raw = item?.mainsnak?.datavalue?.value?.time;
		if (!raw) continue;
		const m = String(raw).match(/^\+?(\d{4})-(\d{2})-(\d{2})/);
		if (!m) continue;
		const yr = Number(m[1]);
		if (yr < 1000 || yr > 2030) continue;
		if (m[2] === '00') return m[1]!;
		if (m[3] === '00') return `${m[1]}-${m[2]}`;
		return `${m[1]}-${m[2]}-${m[3]}`;
	}
	return null;
}

export function extractDatesFromWikidataClaims(
	claims: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>> | undefined,
	profileType: ProfileType,
): { startDate: string | null; endDate: string | null } {
	if (!claims) return { startDate: null, endDate: null };
	if (profileType === 'person') {
		return {
			startDate: extractWikidataTime(claims, 'P569'),
			endDate: extractWikidataTime(claims, 'P570'),
		};
	}
	if (profileType === 'historic_event') {
		const start =
			extractWikidataTime(claims, 'P580') ||
			extractWikidataTime(claims, 'P585') ||
			extractWikidataTime(claims, 'P571');
		const end = extractWikidataTime(claims, 'P582') || extractWikidataTime(claims, 'P576');
		return { startDate: start, endDate: end };
	}
	return {
		startDate:
			extractWikidataTime(claims, 'P571') ||
			extractWikidataTime(claims, 'P1619') ||
			extractWikidataTime(claims, 'P580'),
		endDate:
			extractWikidataTime(claims, 'P576') ||
			extractWikidataTime(claims, 'P582'),
	};
}

/** Verify that a Wikipedia extract & Wikidata description plausibly match the expected profileType. */
export function wikiMatchesProfileType(
	profileType: ProfileType,
	extract: string,
	wdDescription?: string | null,
): boolean {
	const hay = `${wdDescription || ''} ${extract.slice(0, 450)}`.toLowerCase();
	if (!hay.trim()) return false;
	if (/may refer to:|is a disambiguation/i.test(hay.slice(0, 260))) return false;
	if (profileType === 'person') {
		// Reject obvious non-person articles (places, films, albums, companies)
		if (/\b(?:is a (?:city|town|village|county|municipality|film|album|song|band|company|corporation|river|lake|mountain|school|university|hospital))\b/.test(hay)) {
			return false;
		}
		return (
			/\b(?:born|died|is an?|was an?)\b/.test(hay) &&
			(/\(\s*(?:born|b\.|c\.|1[5-9]\d{2}|20[0-2]\d|[a-z]+\s+\d{1,2},?\s+\d{4})/.test(hay) ||
				/\b(?:politician|businessman|businesswoman|executive|entrepreneur|attorney|lawyer|judge|scientist|professor|banker|financier|philanthropist|author|journalist|general|admiral|senator|governor|representative|officer|director|founder|ceo|investor|physician|doctor|engineer|architect|actor|musician|activist|diplomat)\b/.test(hay))
		);
	}
	if (profileType === 'firm') {
		if (/\b(?:is a (?:city|town|village|county|river|lake|mountain|film|album|song|novel|person|politician|actor|footballer|player))\b/.test(hay)) {
			return false;
		}
		return /\b(?:company|corporation|firm|bank|bancorp|financial|oil|energy|petroleum|refining|manufacturer|enterprise|conglomerate|subsidiary|holdings|inc\.|llc|ltd|plc|law firm|brokerage|insurer|insurance|railroad|airline|retailer|chain|brand|publisher|agency|provider|developer|operator|producer|group|services|investments|capital|partners|trust|ventures|industries|pharmaceutical|biotech|aerospace|defense|defense contractor|telecom|software|technology|automotive|mining|chemical|utility)\b/.test(
			hay,
		);
	}
	if (profileType === 'education') {
		return /\b(?:university|college|school|institute|academy|seminary|polytechnic|campus|educational)\b/.test(hay);
	}
	if (profileType === 'medical_hospital') {
		return /\b(?:hospital|medical center|clinic|health system|healthcare|infirmary|sanatorium|rehabilitation)\b/.test(hay);
	}
	if (profileType === 'government') {
		return /\b(?:agency|department|ministry|bureau|commission|board|authority|court|office|administration|service|command|corps|force|parliament|congress|senate|legislature|government|federal|state|municipal|county|city|republic|kingdom|country|nation|territory)\b/.test(
			hay,
		);
	}
	if (profileType === 'nonprofit') {
		return /\b(?:nonprofit|non-profit|foundation|charity|charitable|association|society|institute|organization|organisation|alliance|council|federation|union|fellowship|guild|league|trust|church|ministry|family|dynasty|philanthrop|club|committee|coalition)\b/.test(
			hay,
		);
	}
	return true;
}

/** Generate clean candidate Wikipedia titles for a profile name (e.g., "Humble Oil & Refining Co" -> "Humble Oil"). */
export function buildWikiTitleCandidates(name: string, profileType: ProfileType): string[] {
	const raw = String(name || '').trim();
	if (!raw) return [];
	// Skip bare 2-4 letter ALL-CAPS callsigns/acronyms (e.g., KNOC -> radio station) unless an explicit wiki URL exists
	if (raw.length <= 4 && /^[A-Z0-9]+$/.test(raw)) return [];
	const out: string[] = [];
	const push = (s: string) => {
		const clean = s.replace(/\s+/g, ' ').trim();
		if (clean.length >= 3 && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) {
			out.push(clean);
		}
	};

	push(raw);
	// Strip parenthesized qualifiers like "(NYSE: XOM)" or "(NARCA)"
	const noParen = raw.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
	if (noParen !== raw) push(noParen);

	if (profileType !== 'person') {
		// Expand abbreviated endings ("Co" -> "Company", "Corp" -> "Corporation")
		const expanded = noParen
			.replace(/,?\s+\bCo\.?$/i, ' Company')
			.replace(/,?\s+\bCorp\.?$/i, ' Corporation');
		push(expanded);

		// Strip legal suffixes
		const stripped = noParen
			.replace(
				/,?\s+\b(?:incorporated|inc\.?|l\.?l\.?c\.?|corporation|corp\.?|limited|ltd\.?|l\.?l\.?p\.?|l\.?p\.?|p\.?l\.?l\.?c\.?|p\.?c\.?|p\.?l\.?c\.?|n\.?a\.?|co\.?|company)\s*$/i,
				'',
			)
			.trim();
		push(stripped);

		// Strip secondary "& Refining" / "& Gas" / "& Trust" suffix for famous shortened Wiki titles (e.g. "Humble Oil & Refining" -> "Humble Oil")
		const beforeAmp = stripped.replace(/\s+(?:&|and)\s+(?:Refining|Production|Exploration|Gas|Trust|Sons|Associates)\b.*$/i, '').trim();
		if (beforeAmp.split(/\s+/).length >= 2) push(beforeAmp);
	}

	return out.slice(0, 4);
}

async function fetchJsonSafe(url: string, timeoutMs = 10_000): Promise<unknown | null> {
	try {
		const res = await fetch(url, {
			headers: { 'User-Agent': UA, Accept: 'application/json' },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) return null;
		return await res.json();
	} catch {
		return null;
	}
}

/**
 * Batch-fetch Wikidata dates for up to 50 QIDs in a single API request.
 */
export async function batchFetchWikidataDates(
	qids: string[],
): Promise<
	Map<
		string,
		{
			description: string | null;
			claims: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>>;
		}
	>
> {
	const out = new Map<
		string,
		{
			description: string | null;
			claims: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>>;
		}
	>();
	const clean = [...new Set(qids.map((q) => String(q || '').trim().toUpperCase()).filter((q) => /^Q\d+$/.test(q)))];
	if (clean.length === 0) return out;

	const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(clean.slice(0, 50).join('|'))}&props=descriptions|claims&languages=en&format=json`;
	const data = (await fetchJsonSafe(url, 15_000)) as {
		entities?: Record<
			string,
			{
				descriptions?: { en?: { value?: string } };
				claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { time?: string } } } }>>;
			}
		>;
	} | null;

	for (const [qid, ent] of Object.entries(data?.entities || {})) {
		if (!ent?.claims) continue;
		out.set(qid.toUpperCase(), {
			description: ent.descriptions?.en?.value || null,
			claims: ent.claims,
		});
	}
	return out;
}

/**
 * Resolve startDate and endDate for a single entity using:
 *  1. Explicit prose extraction from summary/context
 *  2. Wikidata QID (if provided)
 *  3. Wikipedia title/search lookup + Wikidata claims (when allowWebLookup is true)
 */
export async function resolveEntityStartEndDates(input: {
	name: string;
	profileType: ProfileType;
	summary?: string | null;
	contextText?: string | null;
	existingQid?: string | null;
	existingWikiUrl?: string | null;
	allowWebLookup?: boolean;
}): Promise<ResolvedEntityDates> {
	const prose = extractDatesFromProse(
		`${input.summary || ''}\n${input.contextText || ''}`,
		input.profileType,
		input.name,
	);
	let startDate = clampStartDateNotAfterToday(prose.startDate);
	let endDate = prose.endDate;
	let qid = input.existingQid ? String(input.existingQid).trim().toUpperCase() : null;
	let wikiUrl = input.existingWikiUrl || null;
	let wikiTitle: string | null = null;
	let wikiExtract: string | null = null;
	let source: string | null = startDate || endDate ? 'prose' : null;

	if (!input.allowWebLookup) {
		return { startDate, endDate, qid, wikiUrl, wikiTitle, wikiExtract, source };
	}

	// 0. Local offline Kiwix Wikipedia ZIM lookup FIRST (~2ms, zero Wikimedia rate limits!)
	try {
		const kiwix = await lookupLocalKiwixEntityDates({
			name: input.name,
			profileType: input.profileType,
			existingWikiUrl: wikiUrl,
		});
		if (kiwix) {
			if (!startDate && kiwix.startDate) {
				startDate = kiwix.startDate;
				source = kiwix.source;
			}
			if (!endDate && kiwix.endDate) {
				endDate = kiwix.endDate;
				source = source || kiwix.source;
			}
			if (kiwix.wikiTitle) wikiTitle = kiwix.wikiTitle;
			if (kiwix.wikiUrl) wikiUrl = kiwix.wikiUrl;
			if (kiwix.wikiExtract) wikiExtract = kiwix.wikiExtract;
			if (startDate) {
				return { startDate, endDate, qid, wikiUrl, wikiTitle, wikiExtract, source };
			}
		}
	} catch {
		/* fall through to remote Wikipedia/Wikidata */
	}

	// 1. If we already have a Wikidata QID, fetch structured dates directly
	if (qid && /^Q\d+$/.test(qid)) {
		const map = await batchFetchWikidataDates([qid]);
		const ent = map.get(qid);
		if (ent) {
			const wdDates = extractDatesFromWikidataClaims(ent.claims, input.profileType);
			if (!startDate && wdDates.startDate) {
				startDate = wdDates.startDate;
				source = 'wikidata';
			}
			if (!endDate && wdDates.endDate) {
				endDate = wdDates.endDate;
				source = source || 'wikidata';
			}
		}
		if (startDate && (endDate || input.profileType === 'region' || input.profileType === 'structure')) {
			return { startDate, endDate, qid, wikiUrl, wikiTitle, wikiExtract, source };
		}
	}

	// 2. Try Wikipedia direct title lookup (exact + stripped variants in 1 batch request!)
	const candidates = buildWikiTitleCandidates(input.name, input.profileType);
	if (wikiUrl) {
		const m = wikiUrl.match(/wikipedia\.org\/wiki\/([^#?]+)/i);
		if (m) {
			const decoded = decodeURIComponent(m[1]!).replace(/_/g, ' ');
			if (!candidates.includes(decoded)) candidates.unshift(decoded);
		}
	}

	if (candidates.length > 0) {
		const url = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts|pageprops&ppprop=wikibase_item&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(candidates.join('|'))}&format=json`;
		const data = (await fetchJsonSafe(url, 10_000)) as {
			query?: {
				pages?: Record<
					string,
					{
						missing?: unknown;
						title?: string;
						extract?: string;
						pageprops?: { wikibase_item?: string };
					}
				>;
			};
		} | null;

		const pages = Object.values(data?.query?.pages || {}).filter((p) => p && p.missing == null && p.extract);
		const qidsToFetch = pages
			.map((p) => p.pageprops?.wikibase_item)
			.filter((x): x is string => Boolean(x && /^Q\d+$/i.test(x)));
		const wdMap = qidsToFetch.length ? await batchFetchWikidataDates(qidsToFetch) : new Map();

		for (const p of pages) {
			const ext = String(p.extract || '').trim();
			const pQid = p.pageprops?.wikibase_item?.toUpperCase() || null;
			const wdEnt = pQid ? wdMap.get(pQid) : undefined;
			if (!wikiMatchesProfileType(input.profileType, ext, wdEnt?.description)) continue;

			wikiTitle = String(p.title || '');
			wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(wikiTitle.replace(/ /g, '_'))}`;
			wikiExtract = ext;
			if (pQid) qid = pQid;

			if (wdEnt) {
				const wdDates = extractDatesFromWikidataClaims(wdEnt.claims, input.profileType);
				if (!startDate && wdDates.startDate) {
					startDate = wdDates.startDate;
					source = 'wikidata';
				}
				if (!endDate && wdDates.endDate) {
					endDate = wdDates.endDate;
					source = source || 'wikidata';
				}
			}
			// Fallback to prose dates in the verified Wikipedia intro extract
			if (!startDate || !endDate) {
				const extDates = extractDatesFromProse(ext, input.profileType, wikiTitle);
				if (!startDate && extDates.startDate) {
					startDate = extDates.startDate;
					source = source || 'wikipedia_intro';
				}
				if (!endDate && extDates.endDate) {
					endDate = extDates.endDate;
					source = source || 'wikipedia_intro';
				}
			}
			break;
		}
	}

	// 3. If direct title lookup missed, try 1 Wikipedia search query for near-exact title match
	if (!startDate && !wikiTitle) {
		const sUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(input.name)}&srlimit=3&format=json`;
		const sData = (await fetchJsonSafe(sUrl, 8_000)) as {
			query?: { search?: Array<{ title?: string }> };
		} | null;
		const normName = normalizeText(input.name);
		const strippedName = stripLegalSuffixes(input.name);
		const matchTitles: string[] = [];
		for (const h of sData?.query?.search || []) {
			const t = String(h.title || '').trim();
			if (!t || /^List of /i.test(t)) continue;
			const tn = normalizeText(t.replace(/\s*\([^)]*\)\s*$/, ''));
			const ts = stripLegalSuffixes(t.replace(/\s*\([^)]*\)\s*$/, ''));
			if (
				tn === normName ||
				ts === strippedName ||
				tn.replace(/^the /, '') === normName.replace(/^the /, '') ||
				(strippedName.length >= 6 && (tn.includes(strippedName) || strippedName.includes(tn)))
			) {
				matchTitles.push(t);
			}
		}
		if (matchTitles.length > 0) {
			const pUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts|pageprops&ppprop=wikibase_item&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(matchTitles.slice(0, 2).join('|'))}&format=json`;
			const pData = (await fetchJsonSafe(pUrl, 10_000)) as {
				query?: {
					pages?: Record<
						string,
						{ missing?: unknown; title?: string; extract?: string; pageprops?: { wikibase_item?: string } }
					>;
				};
			} | null;
			const pages = Object.values(pData?.query?.pages || {}).filter((p) => p && p.missing == null && p.extract);
			const qids = pages
				.map((p) => p.pageprops?.wikibase_item)
				.filter((x): x is string => Boolean(x && /^Q\d+$/i.test(x)));
			const wdMap = qids.length ? await batchFetchWikidataDates(qids) : new Map();
			for (const p of pages) {
				const ext = String(p.extract || '').trim();
				const pQid = p.pageprops?.wikibase_item?.toUpperCase() || null;
				const wdEnt = pQid ? wdMap.get(pQid) : undefined;
				if (!wikiMatchesProfileType(input.profileType, ext, wdEnt?.description)) continue;
				wikiTitle = String(p.title || '');
				wikiUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(wikiTitle.replace(/ /g, '_'))}`;
				wikiExtract = ext;
				if (pQid) qid = pQid;
				if (wdEnt) {
					const wdDates = extractDatesFromWikidataClaims(wdEnt.claims, input.profileType);
					if (!startDate && wdDates.startDate) {
						startDate = wdDates.startDate;
						source = 'wikidata';
					}
					if (!endDate && wdDates.endDate) {
						endDate = wdDates.endDate;
						source = source || 'wikidata';
					}
				}
				if (!startDate || !endDate) {
					const extDates = extractDatesFromProse(ext, input.profileType, wikiTitle);
					if (!startDate && extDates.startDate) {
						startDate = extDates.startDate;
						source = source || 'wikipedia_intro';
					}
					if (!endDate && extDates.endDate) {
						endDate = extDates.endDate;
						source = source || 'wikipedia_intro';
					}
				}
				break;
			}
		}
	}

	// 4. Verified official registry fallback for orgs: Texas Comptroller / SOS Open Data + ProPublica Nonprofits
	if (!startDate && input.profileType !== 'person' && input.profileType !== 'historic_event' && input.profileType !== 'region' && input.profileType !== 'structure') {
		const tx = await lookupTexasComptrollerEntity(input.name);
		if (tx?.startDate) {
			startDate = tx.startDate;
			if (!endDate && tx.endDate) endDate = tx.endDate;
			source = 'texas_comptroller';
		}
	}
	if (!startDate && (input.profileType === 'nonprofit' || input.profileType === 'education' || input.profileType === 'medical_hospital')) {
		const pp = await lookupProPublicaByNameOrEin(input.name);
		if (pp?.rulingDate) {
			startDate = pp.rulingDate;
			source = 'propublica';
		}
	}

	return { startDate, endDate, qid, wikiUrl, wikiTitle, wikiExtract, source };
}

export type TexasComptrollerEntity = {
	taxpayerName: string;
	startDate: string | null;
	endDate: string | null;
	active: boolean;
	sosFileNumber: string | null;
	taxpayerNumber: string | null;
	address: string | null;
	city: string | null;
	state: string | null;
};

/**
 * Query official Texas Comptroller / Secretary of State Open Data (`9cir-efmm`)
 * with strict exact or exact-base corporate name validation.
 */
export async function lookupTexasComptrollerEntity(rawName: string): Promise<TexasComptrollerEntity | null> {
	const cleanNorm = (s: string) =>
		String(s || '')
			.toLowerCase()
			.replace(/&/g, ' and ')
			.replace(/[^a-z0-9]+/g, ' ')
			.replace(/\band\b/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
	const targetNorm = cleanNorm(rawName);
	const targetBase = cleanNorm(stripLegalSuffixes(rawName));
	if (!targetBase || targetBase.length < 4) return null;
	try {
		const q = encodeURIComponent(stripLegalSuffixes(rawName).replace(/[^A-Za-z0-9\s&.-]/g, ' ').trim());
		if (!q) return null;
		const rows = (await fetchJsonSafe(
			`https://data.texas.gov/resource/9cir-efmm.json?%24limit=12&%24q=${q}`,
			7_000,
		)) as Array<Record<string, unknown>> | null;
		if (!Array.isArray(rows) || rows.length === 0) return null;

		let best: Record<string, unknown> | null = null;
		let bestScore = 0;
		for (const r of rows) {
			const n = String(r.taxpayer_name || '').trim();
			if (!n) continue;
			const rn = cleanNorm(n);
			const rb = cleanNorm(stripLegalSuffixes(n));
			let score = 0;
			if (rn === targetNorm || rn.replace(/^the /, '') === targetNorm.replace(/^the /, '')) score = 100;
			else if (rb === targetBase || rb.replace(/^the /, '') === targetBase.replace(/^the /, '')) score = 85;
			else continue;
			if (String(r.sos_status_code || '').toUpperCase() === 'A') score += 5;
			if (r.sos_charter_date || r.responsibility_beginning_date) score += 5;
			if (score > bestScore) {
				bestScore = score;
				best = r;
			}
		}
		if (!best) return null;
		const rawStart = String(best.sos_charter_date || best.responsibility_beginning_date || '').slice(0, 10);
		const startDate = /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : null;
		const statusCode = String(best.sos_status_code || '').toUpperCase();
		const active = statusCode === 'A' || statusCode === '';
		const rawStatusDate = String(best.sos_status_date || '').slice(0, 10);
		const endDate =
			!active && startDate && /^\d{4}-\d{2}-\d{2}$/.test(rawStatusDate) && rawStatusDate > startDate
				? rawStatusDate
				: null;
		const addrParts = [best.taxpayer_address, best.taxpayer_city, best.taxpayer_state, best.taxpayer_zip]
			.map((x) => String(x || '').trim())
			.filter(Boolean);
		return {
			taxpayerName: String(best.taxpayer_name || '').trim(),
			startDate,
			endDate,
			active,
			sosFileNumber: best.secretary_of_state_sos_or_coa_file_number
				? String(best.secretary_of_state_sos_or_coa_file_number).trim()
				: null,
			taxpayerNumber: best.taxpayer_number ? String(best.taxpayer_number).trim() : null,
			address: addrParts.length ? addrParts.join(', ') : null,
			city: best.taxpayer_city ? String(best.taxpayer_city).trim() : null,
			state: best.taxpayer_state ? String(best.taxpayer_state).trim() : null,
		};
	} catch {
		return null;
	}
}

export type ProPublicaOrgHit = {
	name: string;
	ein: string;
	city?: string;
	state?: string;
	rulingDate?: string;
	assets?: number;
	income?: number;
	url: string;
	irsSubsection?: string;
	foundationCode?: string;
	foundationKind?: 'public_charity' | 'private_foundation' | 'unknown';
	nteeMajor?: string;
	nteeCode?: string;
	taxExemptStatus?: 'active' | 'revoked' | 'inactive' | 'unknown';
	filingsLatest?: {
		taxYear?: number | null;
		form?: string | null;
		grossReceipts?: number | null;
		totalAssets?: number | null;
	};
};

/**
 * Query ProPublica Nonprofit Explorer API by EIN (exact) or strict normalized organization name.
 * Name search strips leading "The" / trailing "Foundation" (TEOS-style) while returning the legal name.
 */
export async function lookupProPublicaByNameOrEin(
	rawName: string,
	existingEin?: string | null,
): Promise<ProPublicaOrgHit | null> {
	const { normalizeNonprofitSearchName, irsSubsectionLabel, irsFoundationKind, nteeMajorLetter } =
		await import('@/lib/research/profiles/normalize');
	let digits = existingEin ? String(existingEin).replace(/\D/g, '') : '';
	if (digits.length !== 9) {
		const targetNorm = normalizeText(rawName).replace(/^the /, '');
		const targetBase = stripLegalSuffixes(rawName).replace(/^the /, '');
		const stripped = normalizeNonprofitSearchName(rawName);
		const strippedNorm = normalizeText(stripped);
		const strippedBase = stripLegalSuffixes(stripped);
		if (!targetBase || targetBase.length < 4) return null;
		const queries = [rawName, stripped].filter((q, i, a) => q.trim().length >= 3 && a.indexOf(q) === i);
		for (const q of queries) {
			const searchData = (await fetchJsonSafe(
				`https://projects.propublica.org/nonprofits/api/v2/search.json?q=${encodeURIComponent(q)}`,
				8_000,
			)) as { organizations?: Array<Record<string, unknown>> } | null;
			const orgs = Array.isArray(searchData?.organizations) ? searchData.organizations : [];
			for (const o of orgs.slice(0, 8)) {
				const on = normalizeText(String(o.name || '')).replace(/^the /, '');
				const ob = stripLegalSuffixes(String(o.name || '')).replace(/^the /, '');
				if (
					on === targetNorm ||
					ob === targetBase ||
					on === strippedNorm ||
					ob === strippedBase
				) {
					const einDigits = String(o.ein || '').replace(/\D/g, '').padStart(9, '0');
					if (einDigits.length === 9) {
						digits = einDigits;
						break;
					}
				}
			}
			if (digits.length === 9) break;
		}
	}
	if (digits.length !== 9) return null;
	const data = (await fetchJsonSafe(
		`https://projects.propublica.org/nonprofits/api/v2/organizations/${digits}.json`,
		8_000,
	)) as {
		organization?: Record<string, unknown>;
		filings_with_data?: Array<Record<string, unknown>>;
	} | null;
	const org = data?.organization;
	if (!org?.name) return null;
	const rulingRaw = org.ruling_date ? String(org.ruling_date).trim() : '';
	const rulingM = rulingRaw.match(/^(\d{4})-(\d{2})/);
	const rulingDate = rulingM ? `${rulingM[1]}-${rulingM[2]}` : /^\d{4}/.test(rulingRaw) ? rulingRaw.slice(0, 4) : undefined;
	const filings = Array.isArray(data?.filings_with_data) ? data!.filings_with_data! : [];
	const latest = filings[0];
	const formtype = latest ? Number(latest.formtype) : NaN;
	const form =
		formtype === 0 ? '990' : formtype === 1 ? '990-EZ' : formtype === 2 ? '990-PF' : formtype === 3 ? '990-T' : null;
	const taxExemptStatus: ProPublicaOrgHit['taxExemptStatus'] =
		org.revocation != null || /revok/i.test(String(org.classification || ''))
			? 'revoked'
			: 'active';
	const foundationCode =
		org.foundation_code != null ? String(org.foundation_code).trim() : undefined;
	const nteeCode = org.ntee_code != null ? String(org.ntee_code).trim() : undefined;
	return {
		name: String(org.name),
		ein: `${digits.slice(0, 2)}-${digits.slice(2)}`,
		city: org.city ? String(org.city) : undefined,
		state: org.state ? String(org.state) : undefined,
		rulingDate,
		assets: typeof org.asset_amount === 'number' ? org.asset_amount : undefined,
		income: typeof org.income_amount === 'number' ? org.income_amount : undefined,
		url: `https://projects.propublica.org/nonprofits/organizations/${digits}`,
		irsSubsection: irsSubsectionLabel(org.subsection_code as string | number | undefined) || undefined,
		foundationCode,
		foundationKind: foundationCode ? irsFoundationKind(foundationCode) : undefined,
		nteeCode,
		nteeMajor: nteeMajorLetter(nteeCode) || undefined,
		taxExemptStatus,
		filingsLatest: latest
			? {
					taxYear:
						typeof latest.tax_prd_yr === 'number'
							? latest.tax_prd_yr
							: Number(String(latest.tax_prd || '').slice(0, 4)) || null,
					form,
					grossReceipts: typeof latest.totrevenue === 'number' ? latest.totrevenue : null,
					totalAssets: typeof latest.totassetsend === 'number' ? latest.totassetsend : null,
				}
			: undefined,
	};
}

/** Years of recent activity that mark a person/firm as "current" for era fencing. */
export const CURRENT_ACTIVITY_LOOKBACK_YEARS = 35;

export type ProfileEraWindow = {
	birthYear: number | null;
	deathYear: number | null;
	earliestActiveYear: number | null;
	latestActiveYear: number | null;
	/** Recent homeowner / employment / activity and no known ancient lifespan. */
	looksCurrent: boolean;
	ageUnknown: boolean;
};

export type EvidenceLifeYears = {
	birthYear: number | null;
	deathYear: number | null;
	years: number[];
	historicalMarker: boolean;
};

function yearFromIsoish(raw: string | null | undefined): number | null {
	const s = String(raw || '').trim();
	const m = s.match(/\b((?:1[6-9]|20)\d{2})\b/);
	if (!m) return null;
	const y = Number(m[1]);
	return y >= 1600 && y <= 2100 ? y : null;
}

/** Pull birth/death / flourished years + historical markers from a hit or wiki extract. */
export function extractLifeYearsFromEvidenceText(text: string): EvidenceLifeYears {
	const blob = String(text || '');
	const years = new Set<number>();
	let birthYear: number | null = null;
	let deathYear: number | null = null;

	const lifespan = blob.match(
		/\b((?:1[6-9]|20)\d{2})\s*[–—-]\s*((?:1[6-9]|20)\d{2})\b/,
	);
	if (lifespan) {
		birthYear = Number(lifespan[1]);
		deathYear = Number(lifespan[2]);
		years.add(birthYear);
		years.add(deathYear);
	}
	const born = blob.match(
		/\b(?:born|b\.)\s*(?:in\s+|on\s+|c\.?\s*|circa?\s*)?((?:1[6-9]|20)\d{2})\b/i,
	);
	if (born) {
		birthYear = birthYear ?? Number(born[1]);
		years.add(Number(born[1]));
	}
	const died = blob.match(
		/\b(?:died|d\.|death|deceased|passed away)\s*(?:in\s+|on\s+|c\.?\s*)?((?:1[6-9]|20)\d{2})\b/i,
	);
	if (died) {
		deathYear = deathYear ?? Number(died[1]);
		years.add(Number(died[1]));
	}
	const dissolved = blob.match(
		/\b(?:dissolved|defunct|liquidated|ceased(?:\s+operations)?|shut\s+down|closed|disbanded|abolished)\s*(?:in\s+|on\s+|c\.?\s*)?((?:1[6-9]|20)\d{2})\b/i,
	);
	if (dissolved) {
		deathYear = deathYear ?? Number(dissolved[1]);
		years.add(Number(dissolved[1]));
	}
	const founded = blob.match(
		/\b(?:founded|established|incorporated|chartered|formed)\s*(?:in\s+|on\s+|c\.?\s*)?((?:1[6-9]|20)\d{2})\b/i,
	);
	if (founded) {
		birthYear = birthYear ?? Number(founded[1]);
		years.add(Number(founded[1]));
	}
	for (const m of blob.matchAll(/\b((?:1[6-9]|20)\d{2})\b/g)) {
		const y = Number(m[1]);
		if (y >= 1600 && y <= 2100) years.add(y);
	}
	const historicalMarker =
		/\b(?:19th\s+century|18th\s+century|17th\s+century|civil war|antebellum|reconstruction era|gilded age|world war i\b|great war|victorian|colonial(?:\s+america)?|pioneer(?:s|ing)?\b|settler(?:s)?\b)\b/i.test(
			blob,
		) ||
		Boolean(deathYear && deathYear < 1950) ||
		Boolean(birthYear && birthYear < 1880 && deathYear && deathYear < 1960);

	return {
		birthYear,
		deathYear,
		years: Array.from(years).sort((a, b) => a - b),
		historicalMarker,
	};
}

/** Skip LinkedIn / modern directory searches when a person is older than this age. */
export const CURRENT_IDENTITY_MAX_AGE_YEARS = 60;

/**
 * Modern living-person identity hosts — do not query or attach for persons
 * older than CURRENT_IDENTITY_MAX_AGE_YEARS, or for deceased cards.
 */
export const CURRENT_IDENTITY_URL_RE =
	/(?:linkedin\.com\/in\/|(?:^|\/\/)(?:www\.)?(?:facebook|instagram|tiktok|twitter|x)\.com\/|rocketreach\.com|zoominfo\.com|spokeo\.com|whitepages\.com|beenverified\.com|intelius\.com)/i;

/**
 * True when person hydrate must skip LinkedIn and other current-identity sources.
 * Rule (user 2026-12-28): anyone older than 60, or deceased, should not be
 * searched on LinkedIn or anything current.
 */
export function personSkipsCurrentIdentitySources(input: {
	startDate?: string | null;
	endDate?: string | null;
	metadata?: Record<string, unknown> | null;
	nowYear?: number;
}): {
	skip: boolean;
	reason: "age_over_60" | "deceased" | null;
	ageYears: number | null;
	birthYear: number | null;
	deathYear: number | null;
} {
	const nowY = input.nowYear ?? new Date().getUTCFullYear();
	const meta = (input.metadata || {}) as Record<string, unknown>;
	const birthYear =
		yearFromIsoish(input.startDate) ?? yearFromIsoish(String(meta.birthDate || ""));
	const deathYear =
		yearFromIsoish(input.endDate) ?? yearFromIsoish(String(meta.deathDate || ""));
	const deceased =
		Boolean(String(input.endDate || "").trim()) ||
		meta.deceased === true ||
		deathYear != null;
	const ageYears =
		birthYear != null
			? (deathYear != null && deathYear >= birthYear ? deathYear - birthYear : nowY - birthYear)
			: null;
	if (deceased) {
		return { skip: true, reason: "deceased", ageYears, birthYear, deathYear };
	}
	if (birthYear != null && nowY - birthYear > CURRENT_IDENTITY_MAX_AGE_YEARS) {
		return {
			skip: true,
			reason: "age_over_60",
			ageYears: nowY - birthYear,
			birthYear,
			deathYear,
		};
	}
	return { skip: false, reason: null, ageYears, birthYear, deathYear };
}

/**
 * Build an activity/life window for the subject profile (person or firm).
 * "looksCurrent" = recent ownership/employment/activity and age/founding not clearly historical.
 */
export function buildProfileEraWindow(input: {
	profileType: ProfileType;
	startDate?: string | null;
	endDate?: string | null;
	summary?: string | null;
	metadata?: Record<string, unknown> | null;
	/** Extra activity years (deed filings, employment starts, CAD years, …). */
	activityYears?: number[];
	nowYear?: number;
}): ProfileEraWindow {
	const nowY = input.nowYear ?? new Date().getUTCFullYear();
	const meta = (input.metadata || {}) as Record<string, unknown>;
	const birthYear = yearFromIsoish(input.startDate) ?? yearFromIsoish(String(meta.birthDate || ''));
	const deathYear =
		yearFromIsoish(input.endDate) ??
		yearFromIsoish(String(meta.deathDate || '')) ??
		(meta.deceased === true ? yearFromIsoish(String(meta.deathDate || input.endDate || '')) : null);
	const years: number[] = [...(input.activityYears || [])].filter(
		(y) => typeof y === 'number' && y >= 1600 && y <= nowY + 1,
	);
	const recentMeta = yearFromIsoish(String(meta.recentActivityAt || ''));
	if (recentMeta) years.push(recentMeta);
	const prose = extractLifeYearsFromEvidenceText(String(input.summary || ''));
	for (const y of prose.years) {
		// Only treat summary timeline years as activity when not clearly a biography of someone else.
		if (y >= 1950) years.push(y);
	}
	const earliestActiveYear = years.length ? Math.min(...years) : null;
	const latestActiveYear = years.length ? Math.max(...years) : null;
	const ageUnknown = birthYear == null && deathYear == null;
	const recentCutoff = nowY - CURRENT_ACTIVITY_LOOKBACK_YEARS;
	const hasRecentActivity = Boolean(latestActiveYear && latestActiveYear >= recentCutoff);
	const livingOpen =
		input.profileType === 'person'
			? deathYear == null && meta.deceased !== true && !input.endDate
			: deathYear == null; // firm still open-ended
	const notAncientBirth = birthYear == null || birthYear >= 1920;
	const looksCurrent =
		livingOpen &&
		notAncientBirth &&
		(hasRecentActivity ||
			Boolean(meta.cadOwner) ||
			Boolean(meta.situsSoft) ||
			Boolean(meta.homeowner) ||
			String(meta.evidenceStatus || '').includes('cad') ||
			detectFirmRecentActivity(meta, input.summary));

	return {
		birthYear,
		deathYear,
		earliestActiveYear,
		latestActiveYear,
		looksCurrent: Boolean(looksCurrent),
		ageUnknown,
	};
}

/**
 * True when evidence describes a person/firm that could not share the subject's era
 * (e.g. current homeowner vs 1840–1892 namesake; active LLC vs dissolved 1880 concern).
 */
export function evidenceIncompatibleWithProfileEra(
	window: ProfileEraWindow,
	evidenceText: string,
	opts?: { profileType?: ProfileType },
): { incompatible: boolean; reason: string | null } {
	if (!window.looksCurrent && !window.latestActiveYear && !window.birthYear) {
		return { incompatible: false, reason: null };
	}
	const ev = extractLifeYearsFromEvidenceText(evidenceText);
	const pType = opts?.profileType || 'person';
	const latest = window.latestActiveYear;
	const earliest = window.earliestActiveYear;

	// Known subject death vs evidence activity after death is handled elsewhere; here: evidence death too early.
	if (ev.deathYear != null && latest != null && ev.deathYear < latest - 2) {
		return {
			incompatible: true,
			reason: `Evidence subject died ${ev.deathYear}, before profile activity ${latest}`,
		};
	}
	if (ev.deathYear != null && window.looksCurrent && window.ageUnknown && ev.deathYear < 1970 && (latest == null || latest >= 1995)) {
		return {
			incompatible: true,
			reason: `Historical death ${ev.deathYear} incompatible with current undated profile`,
		};
	}
	if (ev.birthYear != null && window.looksCurrent && window.ageUnknown && ev.birthYear <= 1860 && (latest == null || latest >= 1990)) {
		return {
			incompatible: true,
			reason: `Evidence birth ${ev.birthYear} too early for current undated profile`,
		};
	}
	if (
		ev.birthYear != null &&
		ev.deathYear != null &&
		window.looksCurrent &&
		ev.deathYear < 1950 &&
		(latest == null || latest >= 2000)
	) {
		return {
			incompatible: true,
			reason: `Evidence lifespan ${ev.birthYear}–${ev.deathYear} outside modern activity era`,
		};
	}
	if (window.looksCurrent && ev.historicalMarker && (latest == null || latest >= 2000) && !window.birthYear) {
		// Soft: historical marker alone — only reject when also has a pre-1950 death/birth
		if ((ev.deathYear && ev.deathYear < 1950) || (ev.birthYear && ev.birthYear < 1880)) {
			return {
				incompatible: true,
				reason: 'Historical-era marker incompatible with current profile',
			};
		}
	}
	// Firm: dissolved long before recent activity
	if (
		(pType === 'firm' || pType === 'nonprofit' || pType === 'education') &&
		ev.deathYear != null &&
		latest != null &&
		ev.deathYear < latest - 5
	) {
		return {
			incompatible: true,
			reason: `Evidence dissolved/ended ${ev.deathYear}, before firm activity ${latest}`,
		};
	}
	// Evidence born after subject's earliest adult activity
	if (ev.birthYear != null && earliest != null && ev.birthYear > earliest - 14) {
		return {
			incompatible: true,
			reason: `Evidence birth ${ev.birthYear} after profile activity ${earliest}`,
		};
	}
	// Profile has known birth; evidence birth conflicts
	if (window.birthYear != null && ev.birthYear != null && Math.abs(window.birthYear - ev.birthYear) > 2) {
		return {
			incompatible: true,
			reason: `Birth year mismatch (profile ${window.birthYear} vs evidence ${ev.birthYear})`,
		};
	}
	if (window.deathYear != null && ev.deathYear != null && Math.abs(window.deathYear - ev.deathYear) > 2) {
		return {
			incompatible: true,
			reason: `Death year mismatch (profile ${window.deathYear} vs evidence ${ev.deathYear})`,
		};
	}
	return { incompatible: false, reason: null };
}
