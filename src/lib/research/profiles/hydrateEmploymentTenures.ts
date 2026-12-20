/**
 * Fill missing person↔firm employment tenure starts (profile_links tenure columns)
 * via SearXNG + Ollama — newsroom/bio appointments, not only DEF 14A / BrokerCheck.
 *
 * Used as Stage 7 of auto-research / Research & Fill for firm & person cards.
 */
import { searchWeb } from '@/lib/research/webSearch';
import { DEFAULT_RESEARCH_MODEL, ollamaChat } from '@/lib/research/ollama';
import { getProfilesDb } from '@/lib/research/profiles/db';
import {
	inferDatePrecision,
	inferTenureRoleClass,
	normalizeTenureDate,
} from '@/lib/research/profiles/tenure';
import { normalizeIsoDate } from '@/lib/research/profiles/normalize';
import { getProfileDetail, updateProfileLink } from '@/lib/research/profiles/store';
import type {
	DatePrecision,
	ProfileDetail,
	TenureRoleClass,
	TenureStatus,
	TenureVerification,
} from '@/lib/research/profiles/types';

const CORPUS = 'employment-tenure-hydrate';
const AS_OF = () => new Date().toISOString().slice(0, 10);

const GOVERNANCE_ROLE_RE =
	/\b(?:CHIEF_|CEO|CFO|CTO|COO|CIO|CMO|CHRO|CLO|CPO|GROUP_CEO|PRESIDENT|EVP|SVP|DIRECTOR|BOARD_CHAIR|EXECUTIVE_CHAIR|NON_EXECUTIVE_CHAIR|CHAIRMAN|CHAIRPERSON|VICE[ _-]?PRESIDENT|EXECUTIVE)\b/i;

const TENURE_JSON_SCHEMA: Record<string, unknown> = {
	type: 'object',
	properties: {
		start_date: { type: ['string', 'null'] },
		start_precision: { type: 'string', enum: ['day', 'month', 'year', 'unknown'] },
		end_date: { type: ['string', 'null'] },
		end_precision: { type: 'string', enum: ['day', 'month', 'year', 'unknown'] },
		tenure_status: { type: 'string', enum: ['current', 'historical', 'pending', 'unknown'] },
		verification_status: {
			type: 'string',
			enum: ['verified', 'needs_filing_check', 'observed', 'disputed'],
		},
		source_url: { type: ['string', 'null'] },
		notes: { type: ['string', 'null'] },
		confidence: { type: 'number' },
	},
	required: [
		'start_date',
		'start_precision',
		'end_date',
		'end_precision',
		'tenure_status',
		'verification_status',
		'confidence',
	],
};

export type UndatedEmploymentLink = {
	linkId: string;
	personName: string;
	personSlug: string | null;
	firmName: string;
	firmSlug: string | null;
	roleLabel: string | null;
	evidenceNote: string;
	priority: number;
};

export type EmploymentTenureHydrateResult = {
	considered: number;
	updated: number;
	skipped: number;
	failed: number;
	queriesRun: number;
	updates: Array<{
		linkId: string;
		personName: string;
		startDate: string | null;
		startPrecision: string;
		verification: string;
	}>;
};

function firmOfficialHosts(detail: ProfileDetail): string[] {
	const hosts = new Set<string>();
	const addHost = (raw: string) => {
		try {
			const withProto = /:\/\//.test(raw) ? raw : `https://${raw}`;
			const host = new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
			if (host && !/wikipedia|linkedin|bloomberg|reuters|sec\.gov|finra|crunchbase|rocketreach/i.test(host)) {
				hosts.add(host);
			}
		} catch {
			/* ignore */
		}
	};
	for (const id of detail.identifiers || []) {
		if (id.scheme === 'url') addHost(id.value);
	}
	for (const a of detail.aliases || []) {
		if (a.aliasKind === 'domain') addHost(a.alias);
	}
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	for (const key of ['website', 'url', 'homepage', 'officialUrl']) {
		if (typeof meta[key] === 'string') addHost(String(meta[key]));
	}
	// Well-known apex tickers / brands when no URL chip yet (newsroom queries).
	const slug = String(detail.profile.slug || '').toLowerCase();
	const name = String(detail.profile.name || '').toLowerCase();
	if (/verizon/.test(slug) || /\bverizon\b/.test(name)) hosts.add('verizon.com');
	if (/at-?t\b|att\.com|american-telephone/.test(slug) || /\bat&t\b/.test(name)) hosts.add('att.com');
	if (/comcast/.test(slug) || /\bcomcast\b/.test(name)) hosts.add('comcastcorporation.com');
	return [...hosts].slice(0, 4);
}

function newsroomSiteClauses(hosts: string[]): string[] {
	const out: string[] = [];
	for (const h of hosts) {
		out.push(`site:${h}/about/news`);
		out.push(`site:${h}/newsroom`);
		out.push(`site:${h}/about`);
	}
	return out.slice(0, 4);
}

function rolePriority(roleLabel: string | null | undefined): number {
	const r = String(roleLabel || '');
	const cls = inferTenureRoleClass(r);
	if (cls === 'chair') return 0;
	if (cls === 'c_suite') return 1;
	if (cls === 'board') return 2;
	if (cls === 'executive' || GOVERNANCE_ROLE_RE.test(r)) return 3;
	return 8;
}

/** Undated employed_by rows touching this profile (person↔firm), governance first. */
export function listUndatedEmploymentLinks(
	detail: ProfileDetail,
	opts?: { max?: number; governanceOnly?: boolean },
): UndatedEmploymentLink[] {
	const max = Math.max(1, Math.min(40, Math.floor(Number(opts?.max ?? 12))));
	const governanceOnly = opts?.governanceOnly !== false;
	const focusId = detail.profile.id;
	const focusType = detail.profile.profileType;
	const out: UndatedEmploymentLink[] = [];

	for (const l of detail.links || []) {
		if (l.relationType !== 'employed_by') continue;
		if (String(l.status || '').toLowerCase() === 'archived') continue;
		const start = String(l.startDate || '').trim();
		if (start) continue;
		const role = l.roleLabel || '';
		const pri = rolePriority(role);
		if (governanceOnly && pri >= 8) continue;

		const fromIsFocus = l.fromProfileId === focusId;
		const peerIsPerson =
			(fromIsFocus ? l.toType : l.fromType) === 'person' ||
			(!fromIsFocus && focusType === 'person');
		// Prefer person → firm orientation for naming.
		let personName: string;
		let personSlug: string | null;
		let firmName: string;
		let firmSlug: string | null;
		if (focusType === 'person') {
			personName = detail.profile.name;
			personSlug = detail.profile.slug;
			firmName = fromIsFocus ? l.toName || 'Firm' : l.fromName || 'Firm';
			firmSlug = fromIsFocus ? l.toSlug || null : l.fromSlug || null;
		} else if (peerIsPerson || (fromIsFocus ? l.toType : l.fromType) === 'person') {
			personName = fromIsFocus ? l.toName || 'Person' : l.fromName || 'Person';
			personSlug = fromIsFocus ? l.toSlug || null : l.fromSlug || null;
			firmName = detail.profile.name;
			firmSlug = detail.profile.slug;
		} else {
			continue;
		}

		out.push({
			linkId: l.id,
			personName,
			personSlug,
			firmName,
			firmSlug,
			roleLabel: role || null,
			evidenceNote: String(l.evidenceNote || ''),
			priority: pri,
		});
	}

	out.sort((a, b) => a.priority - b.priority || a.personName.localeCompare(b.personName));
	return out.slice(0, max);
}

function buildQueries(row: UndatedEmploymentLink, hosts: string[]): string[] {
	const person = row.personName;
	const firm = row.firmName;
	const role = String(row.roleLabel || '')
		.replace(/[_—]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const roleBit = role ? `"${role.slice(0, 64)}"` : 'executive OR officer OR appointed';
	const sites = newsroomSiteClauses(hosts);
	const qs: string[] = [];
	for (const site of sites.slice(0, 2)) {
		qs.push(`${site} "${person}" ${roleBit}`);
	}
	qs.push(`"${person}" "${firm}" (appointed OR "named" OR "effective" OR "joins" OR "succeeded") ${roleBit}`);
	qs.push(`"${person}" "${firm}" (EVP OR "chief" OR CEO OR CFO OR CMO OR president) (2020 OR 2021 OR 2022 OR 2023 OR 2024 OR 2025 OR 2026)`);
	if (hosts[0]) {
		qs.push(`site:${hosts[0]} "${person}" (biography OR bio OR leadership OR "executive team")`);
	}
	return [...new Set(qs)].slice(0, 5);
}

async function fetchText(url: string, timeoutMs = 12_000): Promise<string | null> {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const res = await fetch(url, {
			signal: ctrl.signal,
			headers: {
				Accept: 'text/html,application/json',
				'User-Agent': 'ai-research-tool/employment-tenure-hydrate',
			},
			redirect: 'follow',
			cache: 'no-store',
		});
		if (!res.ok) return null;
		const text = await res.text();
		return text.slice(0, 80_000);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

function stripHtml(html: string): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Wikipedia + official bio pages when SearXNG engines are CAPTCHA/suspended. */
async function gatherFallbackSources(
	row: UndatedEmploymentLink,
	hosts: string[],
): Promise<{ text: string; topUrl: string | null }> {
	const chunks: string[] = [];
	let topUrl: string | null = null;
	const person = row.personName;
	const firm = row.firmName;
	try {
		const wikiSearch = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${person} ${firm}`)}&srlimit=3&format=json`;
		const wikiJson = await fetchText(wikiSearch);
		if (wikiJson) {
			const data = JSON.parse(wikiJson) as {
				query?: { search?: Array<{ title?: string; snippet?: string }> };
			};
			for (const hit of data.query?.search || []) {
				const title = String(hit.title || '').trim();
				if (!title) continue;
				const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
				if (!topUrl) topUrl = pageUrl;
				chunks.push(`- Wikipedia search: ${title}\n  ${stripHtml(String(hit.snippet || '')).slice(0, 400)}`);
				const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&titles=${encodeURIComponent(title)}&format=json`;
				const exJson = await fetchText(extractUrl);
				if (exJson) {
					const exData = JSON.parse(exJson) as {
						query?: { pages?: Record<string, { extract?: string }> };
					};
					const page = Object.values(exData.query?.pages || {})[0];
					if (page?.extract) {
						chunks.push(`Wikipedia extract (${title}):\n${page.extract.slice(0, 1200)}`);
					}
				}
			}
		}
	} catch {
		/* ignore */
	}

	const slugPerson = person
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	for (const host of hosts.slice(0, 2)) {
		const bioUrls = [
			`https://www.${host}/about/our-company/executive-bios/${slugPerson}`,
			`https://www.${host}/about/news`,
		];
		for (const url of bioUrls) {
			const html = await fetchText(url);
			if (!html || html.length < 400) continue;
			if (!topUrl) topUrl = url;
			const plain = stripHtml(html);
			if (plain.toLowerCase().includes(person.split(/\s+/).slice(-1)[0]!.toLowerCase())) {
				chunks.push(`Official page ${url}:\n${plain.slice(0, 1800)}`);
			}
		}
	}
	return { text: chunks.join('\n\n').slice(0, 8000), topUrl };
}

async function gatherSnippets(
	queries: string[],
	extraEvidence: string,
	row: UndatedEmploymentLink,
	hosts: string[],
): Promise<{ text: string; queriesRun: number; topUrl: string | null }> {
	const chunks: string[] = [];
	if (extraEvidence.trim()) {
		chunks.push(`Local evidence:\n${extraEvidence.trim().slice(0, 2500)}`);
	}
	let queriesRun = 0;
	let topUrl: string | null = null;
	let searxHits = 0;
	for (const q of queries) {
		queriesRun += 1;
		try {
			const res = await searchWeb({ query: q, limit: 6, categories: 'news' });
			let hits = res.ok ? res.hits : [];
			if (hits.length === 0) {
				const fallback = await searchWeb({ query: q, limit: 6, categories: 'general' });
				hits = fallback.ok ? fallback.hits : [];
			}
			for (const hit of hits.slice(0, 5)) {
				searxHits += 1;
				if (!topUrl && hit.url) topUrl = hit.url;
				chunks.push(
					`- ${hit.title || ''} | ${hit.url || ''}\n  ${String(hit.snippet || '').slice(0, 420)}`,
				);
			}
		} catch {
			/* continue */
		}
		if (chunks.join('\n').length > 9000) break;
	}
	if (searxHits === 0) {
		const fb = await gatherFallbackSources(row, hosts);
		if (fb.text) chunks.push(fb.text);
		if (!topUrl && fb.topUrl) topUrl = fb.topUrl;
	}
	return { text: chunks.join('\n\n').slice(0, 12_000), queriesRun, topUrl };
}

function coercePrecision(raw: unknown, date: string | null): DatePrecision {
	const p = String(raw || '').toLowerCase();
	if (p === 'day' || p === 'month' || p === 'year' || p === 'unknown') {
		if (date && p === 'unknown') return inferDatePrecision(date);
		return p;
	}
	return inferDatePrecision(date);
}

function coerceVerification(raw: unknown, confidence: number): TenureVerification {
	const v = String(raw || '').toLowerCase();
	if (v === 'verified' || v === 'needs_filing_check' || v === 'observed' || v === 'disputed') {
		return v;
	}
	if (confidence >= 0.75) return 'verified';
	if (confidence >= 0.45) return 'needs_filing_check';
	return 'observed';
}

function coerceStatus(raw: unknown, endDate: string | null): TenureStatus {
	const s = String(raw || '').toLowerCase();
	if (s === 'current' || s === 'historical' || s === 'pending' || s === 'unknown') return s;
	return endDate ? 'historical' : 'current';
}

function parseTenureJson(content: string): Record<string, unknown> | null {
	const t = String(content || '').trim();
	if (!t) return null;
	try {
		return JSON.parse(t) as Record<string, unknown>;
	} catch {
		const m = t.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			return JSON.parse(m[0]!) as Record<string, unknown>;
		} catch {
			return null;
		}
	}
}

async function extractTenureWithOllama(input: {
	model: string;
	personName: string;
	firmName: string;
	roleLabel: string | null;
	snippets: string;
}): Promise<{
	startDate: string | null;
	startPrecision: DatePrecision;
	endDate: string | null;
	endPrecision: DatePrecision;
	tenureStatus: TenureStatus;
	verification: TenureVerification;
	sourceUrl: string | null;
	notes: string | null;
	confidence: number;
} | null> {
	if (!input.snippets.trim()) return null;
	const prompt = `Extract the employment tenure start (and end if ended) for this person at this firm from the evidence.
Person: ${input.personName}
Firm: ${input.firmName}
Role (may be approximate): ${input.roleLabel || 'executive'}

Rules:
- Prefer official newsroom / press release / executive bio dates over secondary aggregators.
- start_date formats: YYYY-MM-DD (day), YYYY-MM (month), or YYYY (year). Use null if unknown.
- start_precision must match the date grain you output.
- If the person still holds the role, end_date=null and tenure_status=current.
- verification_status=verified for primary company newsroom/bio/8-K; needs_filing_check for secondary bios; observed if weak.
- confidence 0..1. If evidence does not clearly support a start date for THIS person at THIS firm/role, return start_date=null and confidence<=0.3.
- Never invent dates.

Evidence:
${input.snippets.slice(0, 10_000)}`;

	const { message } = await ollamaChat({
		model: input.model,
		think: false,
		optionMode: 'tool',
		format: TENURE_JSON_SCHEMA,
		activityLabel: `Tenure dates: ${input.personName}`,
		messages: [
			{
				role: 'system',
				content:
					'You extract grounded employment tenure dates as JSON only. Do not invent. Prefer official company newsroom and bios.',
			},
			{ role: 'user', content: prompt },
		],
	});
	const parsed = parseTenureJson(message.content || '');
	if (!parsed) return null;
	const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
	const rawStart = parsed.start_date != null ? String(parsed.start_date).trim() : '';
	const rawEnd = parsed.end_date != null ? String(parsed.end_date).trim() : '';
	const startPrecision = coercePrecision(parsed.start_precision, rawStart || null);
	const endPrecision = coercePrecision(parsed.end_precision, rawEnd || null);
	let startDate = normalizeTenureDate(rawStart || null, startPrecision);
	let endDate = normalizeTenureDate(rawEnd || null, endPrecision);
	if (startDate && startPrecision === 'day') {
		startDate = normalizeIsoDate(startDate).date || startDate;
	}
	if (endDate && endPrecision === 'day') {
		endDate = normalizeIsoDate(endDate).date || endDate;
	}
	return {
		startDate,
		startPrecision,
		endDate,
		endPrecision,
		tenureStatus: coerceStatus(parsed.tenure_status, endDate),
		verification: coerceVerification(parsed.verification_status, confidence),
		sourceUrl: parsed.source_url != null ? String(parsed.source_url).trim() || null : null,
		notes: parsed.notes != null ? String(parsed.notes).trim().slice(0, 500) || null : null,
		confidence,
	};
}

/**
 * Resolve and write missing employed_by tenure starts for a profile.
 * Safe to call from auto-research Stage 7 / Research & Fill.
 */
export async function hydrateEmploymentTenuresForProfile(
	profileIdOrSlug: string,
	opts?: {
		model?: string | null;
		maxLinks?: number;
		governanceOnly?: boolean;
		/** Extra crawl/summary text already gathered by auto-research. */
		extraEvidence?: string | null;
		minConfidence?: number;
	},
): Promise<EmploymentTenureHydrateResult> {
	const empty: EmploymentTenureHydrateResult = {
		considered: 0,
		updated: 0,
		skipped: 0,
		failed: 0,
		queriesRun: 0,
		updates: [],
	};
	const detail = getProfileDetail(profileIdOrSlug);
	if (!detail) return empty;
	const pType = detail.profile.profileType;
	if (pType === 'historic_event' || pType === 'region' || pType === 'structure') return empty;

	const rows = listUndatedEmploymentLinks(detail, {
		max: opts?.maxLinks ?? 12,
		governanceOnly: opts?.governanceOnly !== false,
	});
	if (rows.length === 0) return empty;

	const hosts = firmOfficialHosts(detail);
	const model = String(opts?.model || '').trim() || DEFAULT_RESEARCH_MODEL;
	const minConf = Math.max(0.35, Math.min(0.95, Number(opts?.minConfidence ?? 0.45)));
	const asOf = AS_OF();
	const result: EmploymentTenureHydrateResult = {
		considered: rows.length,
		updated: 0,
		skipped: 0,
		failed: 0,
		queriesRun: 0,
		updates: [],
	};

	const db = getProfilesDb();
	void db; // keep import used if we later batch

	for (const row of rows) {
		try {
			const queries = buildQueries(row, hosts);
			const localBits = [
				opts?.extraEvidence || '',
				row.evidenceNote,
				detail.profile.summary?.slice(0, 1500) || '',
			]
				.filter(Boolean)
				.join('\n\n');
			const gathered = await gatherSnippets(queries, localBits, row, hosts);
			result.queriesRun += gathered.queriesRun;
			const extracted = await extractTenureWithOllama({
				model,
				personName: row.personName,
				firmName: row.firmName,
				roleLabel: row.roleLabel,
				snippets: gathered.text,
			});
			if (!extracted || !extracted.startDate || extracted.confidence < minConf) {
				result.skipped += 1;
				continue;
			}
			const roleClass: TenureRoleClass | null =
				inferTenureRoleClass(row.roleLabel) ||
				(row.priority <= 1 ? 'c_suite' : row.priority <= 2 ? 'board' : 'executive');
			const noteParts = [
				extracted.notes,
				extracted.sourceUrl ? `source_url=${extracted.sourceUrl}` : gathered.topUrl ? `source_url=${gathered.topUrl}` : null,
				`Corpus ${CORPUS}`,
				row.evidenceNote
					.replace(/\n*Corpus employment-tenure-hydrate\.?/gi, '')
					.trim(),
			].filter(Boolean);
			const patch = updateProfileLink({
				id: row.linkId,
				profileId: detail.profile.id,
				startDate: extracted.startDate,
				endDate: extracted.endDate,
				startPrecision: extracted.startPrecision,
				endPrecision: extracted.endPrecision,
				tenureStatus: extracted.tenureStatus,
				tenureVerification: extracted.verification,
				asOfDate: asOf,
				roleClass,
				evidenceNote: noteParts.join('\n\n').slice(0, 2000),
			});
			if (!patch.ok) {
				result.failed += 1;
				continue;
			}
			result.updated += 1;
			result.updates.push({
				linkId: row.linkId,
				personName: row.personName,
				startDate: extracted.startDate,
				startPrecision: extracted.startPrecision,
				verification: extracted.verification,
			});
		} catch {
			result.failed += 1;
		}
	}
	return result;
}
