/**
 * Free-only org enrich: street HQ, founding/start date, and active status.
 *
 * Sources (no paid Places APIs):
 *  - IRS EO BMF local CSVs (nonprofit ruling + STATUS + street)
 *  - College Scorecard API + IPEDS HD (education address + operating)
 *  - Wikidata SPARQL (P6375/P969 address, P625 coords, P571 inception, P576 dissolved)
 *  - ProPublica Nonprofit Explorer API v2 (ruling_date, address, EIN)
 *  - NPPES NPI Registry (Type-2 org NPI for medical_hospital)
 *  - Nominatim / OpenStreetMap (structured address; ≤1 req/s)
 */

import type { ProfileType } from '@/lib/research/profiles/types';
import {
	lookupCollegeScorecard,
	lookupIpedsHd,
	lookupIrsEoBmf,
} from '@/lib/research/profiles/freeOrgBulk';
import { lookupNppesOrganization } from '@/lib/research/profiles/facilityNppes';
import {
	classifyFacilityOwnershipClass,
	classifyFacilityType,
	type FacilityOwnershipClass,
	type FacilityType,
} from '@/lib/research/profiles/normalize';

const UA =
	process.env.FREE_ORG_ENRICH_UA ||
	'AI-Research-Tool/1.0 (local research; +http://localhost:3333)';

const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const PROPUBLICA = 'https://projects.propublica.org/nonprofits/api/v2';

export type FreeOrgAddress = {
	raw: string;
	city?: string | null;
	state?: string | null;
	country?: string | null;
	lat?: number | null;
	lon?: number | null;
	source:
		| 'wikidata'
		| 'nominatim'
		| 'propublica'
		| 'irs-eo-bmf'
		| 'college-scorecard'
		| 'ipeds-hd'
		| 'nppes';
	sourceUrl?: string;
};

export type NonprofitFilingsLatest = {
	taxYear?: number | null;
	form?: '990' | '990-EZ' | '990-N' | '990-PF' | '990-T' | string | null;
	grossReceipts?: number | null;
	totalAssets?: number | null;
	sourceUrl?: string | null;
};

export type FreeOrgEnrichResult = {
	address?: FreeOrgAddress;
	startDate?: string;
	endDate?: string | null;
	status?: 'active' | 'archived';
	wikidataQid?: string;
	ein?: string;
	irsSubsection?: string | null;
	foundationCode?: string | null;
	foundationKind?: 'public_charity' | 'private_foundation' | 'unknown' | null;
	nteeMajor?: string | null;
	nteeCode?: string | null;
	taxExemptStatus?: 'active' | 'revoked' | 'inactive' | 'unknown' | null;
	filingsLatest?: NonprofitFilingsLatest | null;
	/** NPPES Type-2 organization NPI (medical_hospital). */
	npi?: string | null;
	facilityType?: FacilityType | null;
	ownershipClass?: FacilityOwnershipClass | null;
	evidence: Array<{ field: string; source: string; value: string; url?: string }>;
};

export type FreeOrgEnrichInput = {
	name: string;
	profileType: ProfileType;
	ein?: string | null;
	npi?: string | null;
	countryHint?: string | null;
	stateHint?: string | null;
	/** Skip Nominatim (e.g. when only dates needed). */
	skipNominatim?: boolean;
	/** Skip ProPublica. */
	skipProPublica?: boolean;
	/** Skip IRS EO BMF local CSVs. */
	skipIrsBmf?: boolean;
	/** Skip College Scorecard / IPEDS. */
	skipScorecard?: boolean;
	/** Skip NPPES NPI registry. */
	skipNppes?: boolean;
};

let lastNominatimAt = 0;

function sleep(ms: number) {
	return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
	const res = await fetch(url, {
		...init,
		headers: {
			Accept: 'application/json',
			'User-Agent': UA,
			...(init?.headers || {}),
		},
		signal: AbortSignal.timeout(45_000),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
	return res.json();
}

import {
	isPlausibleStreetHq,
	isShortOrAcronymName,
	nameLooksLikeHit,
	looksLikeSecuritiesJunk,
	looksLikeForeignNonprofitName,
	BLOCKED_IRS_EINS,
	isContaminantFreeOrgAddress,
} from '@/lib/research/profiles/freeOrgShared';
import {
	irsFoundationKind,
	irsSubsectionLabel,
	looksLikeChurchCongregation,
	normalizeNonprofitSearchName,
	nteeMajorLetter,
} from '@/lib/research/profiles/normalize';

export {
	isPlausibleStreetHq,
	isShortOrAcronymName,
	nameLooksLikeHit,
	looksLikeSecuritiesJunk,
	looksLikeForeignNonprofitName,
	BLOCKED_IRS_EINS,
	isContaminantFreeOrgAddress,
};

function formTypeFromProPublica(code: unknown): NonprofitFilingsLatest['form'] {
	// ProPublica formtype: 0=990, 1=990-EZ, 2=990-PF, 3=990-T (approx; treat unknown as string)
	const n = Number(code);
	if (n === 0) return '990';
	if (n === 1) return '990-EZ';
	if (n === 2) return '990-PF';
	if (n === 3) return '990-T';
	return null;
}

function parseWktPoint(wkt: string): { lat: number; lon: number } | null {
	const m = String(wkt || '').match(/Point\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i);
	if (!m) return null;
	const lon = Number(m[1]);
	const lat = Number(m[2]);
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
	return { lat, lon };
}

function isoDateFromWikidata(v: string): string | null {
	const s = String(v || '').trim();
	const m = s.match(/^(-?\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
	if (!m) return null;
	const y = m[1];
	const mo = m[2] || '01';
	const d = m[3] || '01';
	if (mo === '00' || d === '00') return y;
	return `${y}-${mo}-${d}`;
}

function rulingToIso(ruling: string): string | null {
	const s = String(ruling || '').trim();
	// ProPublica: YYYY-MM-DD or YYYYMM
	if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
	if (/^\d{6}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-01`;
	if (/^\d{4}$/.test(s)) return s;
	return null;
}

function formatEin(raw: string): string | null {
	const digits = String(raw || '').replace(/\D/g, '');
	if (digits.length !== 9) return null;
	return `${digits.slice(0, 2)}-${digits.slice(2)}`;
}

async function lookupWikidata(name: string): Promise<{
	qid?: string;
	address?: FreeOrgAddress;
	startDate?: string;
	endDate?: string;
}> {
	const label = String(name || '')
		.replace(/\s*\([^)]*\)\s*/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120);
	if (label.length < 3) return {};

	const sparql = `
SELECT ?item ?itemLabel ?addr ?coord ?inception ?dissolved WHERE {
  ?item rdfs:label "${label.replace(/"/g, '\\"')}"@en.
  OPTIONAL { ?item wdt:P6375 ?addr. }
  OPTIONAL { ?item wdt:P969 ?addr2. BIND(COALESCE(?addr, ?addr2) AS ?addr) }
  OPTIONAL { ?item wdt:P625 ?coord. }
  OPTIONAL { ?item wdt:P571 ?inception. }
  OPTIONAL { ?item wdt:P576 ?dissolved. }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT 8`.trim();

	const url = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(sparql)}`;
	const data = (await fetchJson(url)) as {
		results?: {
			bindings?: Array<Record<string, { value?: string }>>;
		};
	};
	const rows = data.results?.bindings || [];
	let best: {
		qid?: string;
		address?: FreeOrgAddress;
		startDate?: string;
		endDate?: string;
	} = {};

	for (const row of rows) {
		const itemUri = String(row.item?.value || '');
		const qid = itemUri.match(/\/(Q\d+)$/)?.[1];
		const itemLabel = String(row.itemLabel?.value || '');
		if (qid && itemLabel && !nameLooksLikeHit(name, itemLabel)) continue;

		const addrRaw = String(row.addr?.value || '').trim();
		const coord = parseWktPoint(String(row.coord?.value || ''));
		const inception = isoDateFromWikidata(String(row.inception?.value || ''));
		const dissolved = isoDateFromWikidata(String(row.dissolved?.value || ''));

		if (!best.qid && qid) best.qid = qid;
		if (!best.startDate && inception) best.startDate = inception;
		if (!best.endDate && dissolved) best.endDate = dissolved;

		if (!best.address && addrRaw && isPlausibleStreetHq(addrRaw)) {
			best.address = {
				raw: addrRaw,
				lat: coord?.lat ?? null,
				lon: coord?.lon ?? null,
				source: 'wikidata',
				sourceUrl: qid ? `https://www.wikidata.org/wiki/${qid}` : undefined,
			};
		} else if (!best.address && coord && qid) {
			// coords alone are not a street HQ — keep qid/dates only
		}

		if (best.address && best.startDate) break;
	}

	// Fallback: wbsearchentities when exact label miss
	// Never fuzzy-resolve bare 2-word generic bank names (Commercial Bank → ICB Q5969372).
	const bareGenericBankLabel =
		/^(?:the\s+)?(?:industrial|commercial|national|federal|first|state|citizens|farmers|peoples|security|central|union|community|merchants)\s+(?:bank|trust|savings)$/i.test(
			String(label || '').replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim(),
		);
	if (!best.qid && bareGenericBankLabel) {
		return best;
	}
	if (!best.qid) {
		const searchUrl =
			'https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&type=item&limit=5&search=' +
			encodeURIComponent(label);
		const search = (await fetchJson(searchUrl)) as {
			search?: Array<{ id?: string; label?: string }>;
		};
		const hit = (search.search || []).find((h) => nameLooksLikeHit(name, String(h.label || '')));
		if (hit?.id) {
			const qid = hit.id;
			const detailSparql = `
SELECT ?addr ?coord ?inception ?dissolved WHERE {
  OPTIONAL { wd:${qid} wdt:P6375 ?addr. }
  OPTIONAL { wd:${qid} wdt:P969 ?addr2. BIND(COALESCE(?addr, ?addr2) AS ?addr) }
  OPTIONAL { wd:${qid} wdt:P625 ?coord. }
  OPTIONAL { wd:${qid} wdt:P571 ?inception. }
  OPTIONAL { wd:${qid} wdt:P576 ?dissolved. }
}
LIMIT 5`.trim();
			const detailUrl = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(detailSparql)}`;
			const detail = (await fetchJson(detailUrl)) as {
				results?: { bindings?: Array<Record<string, { value?: string }>> };
			};
			const d0 = detail.results?.bindings?.[0];
			best.qid = qid;
			if (d0) {
				const addrRaw = String(d0.addr?.value || '').trim();
				const coord = parseWktPoint(String(d0.coord?.value || ''));
				const inception = isoDateFromWikidata(String(d0.inception?.value || ''));
				const dissolved = isoDateFromWikidata(String(d0.dissolved?.value || ''));
				if (inception) best.startDate = inception;
				if (dissolved) best.endDate = dissolved;
				if (addrRaw && isPlausibleStreetHq(addrRaw)) {
					best.address = {
						raw: addrRaw,
						lat: coord?.lat ?? null,
						lon: coord?.lon ?? null,
						source: 'wikidata',
						sourceUrl: `https://www.wikidata.org/wiki/${qid}`,
					};
				}
			}
		}
	}

	return best;
}

async function lookupProPublica(
	name: string,
	ein?: string | null,
): Promise<{
	address?: FreeOrgAddress;
	startDate?: string;
	status?: 'active' | 'archived';
	ein?: string;
	irsSubsection?: string | null;
	foundationCode?: string | null;
	foundationKind?: 'public_charity' | 'private_foundation' | 'unknown' | null;
	nteeMajor?: string | null;
	nteeCode?: string | null;
	taxExemptStatus?: 'active' | 'revoked' | 'inactive' | 'unknown' | null;
	filingsLatest?: NonprofitFilingsLatest | null;
}> {
	let org: Record<string, unknown> | null = null;
	let filings: Array<Record<string, unknown>> = [];
	const einDigits = String(ein || '').replace(/\D/g, '');

	const loadOrg = async (digits: string) => {
		const data = (await fetchJson(`${PROPUBLICA}/organizations/${digits}.json`)) as {
			organization?: Record<string, unknown>;
			filings_with_data?: Array<Record<string, unknown>>;
		};
		org = data.organization || null;
		filings = Array.isArray(data.filings_with_data) ? data.filings_with_data : [];
	};

	if (einDigits.length === 9) {
		await loadOrg(einDigits);
	} else {
		const queries = [
			name.slice(0, 80),
			normalizeNonprofitSearchName(name).slice(0, 80),
		].filter((q, i, arr) => q.length >= 3 && arr.indexOf(q) === i);
		let hit: Record<string, unknown> | undefined;
		for (const q of queries) {
			const data = (await fetchJson(
				`${PROPUBLICA}/search.json?q=${encodeURIComponent(q)}`,
			)) as {
				organizations?: Array<Record<string, unknown>>;
			};
			const orgs = data.organizations || [];
			// Never take ProPublica's top hit without a name match. Short IRS names
			// ("Sea" = SMUD Employees Association) rank above unrelated "research" orgs.
			hit = orgs.find(
				(o) =>
					nameLooksLikeHit(name, String(o.name || '')) ||
					nameLooksLikeHit(normalizeNonprofitSearchName(name), String(o.name || '')),
			);
			if (hit) break;
		}
		if (!hit) return {};
		const id = String(hit.ein || '').replace(/\D/g, '');
		if (id.length === 9) {
			await loadOrg(id);
			if (!org) org = hit;
		} else {
			org = hit;
		}
	}

	if (!org) return {};
	const orgName = String(org.name || '');
	// An EIN already stored on the profile is not proof of identity — fuzzy enrich
	// has copied other orgs' EINs. Require the IRS legal name to match.
	if (
		orgName &&
		!nameLooksLikeHit(name, orgName) &&
		!nameLooksLikeHit(normalizeNonprofitSearchName(name), orgName)
	) {
		return {};
	}

	const out: {
		address?: FreeOrgAddress;
		startDate?: string;
		status?: 'active' | 'archived';
		ein?: string;
		irsSubsection?: string | null;
		foundationCode?: string | null;
		foundationKind?: 'public_charity' | 'private_foundation' | 'unknown' | null;
		nteeMajor?: string | null;
		nteeCode?: string | null;
		taxExemptStatus?: 'active' | 'revoked' | 'inactive' | 'unknown' | null;
		filingsLatest?: NonprofitFilingsLatest | null;
	} = {};

	const formattedEin = formatEin(String(org.ein || einDigits));
	if (formattedEin) out.ein = formattedEin;

	const ruling = rulingToIso(String(org.ruling_date || org.ruling_date_raw || ''));
	if (ruling) out.startDate = ruling;

	const sub = irsSubsectionLabel(org.subsection_code as string | number | undefined);
	if (sub) out.irsSubsection = sub;
	if (org.foundation_code != null && String(org.foundation_code).trim()) {
		out.foundationCode = String(org.foundation_code).trim();
		out.foundationKind = irsFoundationKind(out.foundationCode);
	}
	if (org.ntee_code != null && String(org.ntee_code).trim()) {
		out.nteeCode = String(org.ntee_code).trim();
		out.nteeMajor = nteeMajorLetter(out.nteeCode);
	}

	// Auto-revocation / ProPublica revocation — keep node as archived + taxExemptStatus revoked.
	if (org.revocation != null || /revok/i.test(String(org.classification || ''))) {
		out.status = 'archived';
		out.taxExemptStatus = 'revoked';
	} else {
		out.status = 'active';
		out.taxExemptStatus = 'active';
	}

	if (filings.length) {
		const latest = filings[0];
		const taxYear =
			typeof latest.tax_prd_yr === 'number'
				? latest.tax_prd_yr
				: Number(String(latest.tax_prd || '').slice(0, 4)) || null;
		out.filingsLatest = {
			taxYear,
			form: formTypeFromProPublica(latest.formtype),
			grossReceipts:
				typeof latest.totrevenue === 'number'
					? latest.totrevenue
					: typeof org.revenue_amount === 'number'
						? org.revenue_amount
						: null,
			totalAssets:
				typeof latest.totassetsend === 'number'
					? latest.totassetsend
					: typeof org.asset_amount === 'number'
						? org.asset_amount
						: null,
			sourceUrl: formattedEin
				? `https://projects.propublica.org/nonprofits/organizations/${formattedEin.replace(/\D/g, '')}`
				: null,
		};
	}

	const line1 = String(org.address || org.street || '').trim();
	const city = String(org.city || '').trim();
	const state = String(org.state || '').trim();
	const zip = String(org.zipcode || org.zip || '').trim();
	const raw = [line1, city && state ? `${city}, ${state}` : city || state, zip]
		.filter(Boolean)
		.join(', ');
	if (raw && isPlausibleStreetHq(raw)) {
		out.address = {
			raw,
			city: city || null,
			state: state || null,
			country: 'US',
			source: 'propublica',
			sourceUrl: formattedEin
				? `https://projects.propublica.org/nonprofits/organizations/${formattedEin.replace(/\D/g, '')}`
				: undefined,
		};
	}

	return out;
}

function nominatimClassOk(profileType: ProfileType, cls: string, typ: string): boolean {
	const c = `${cls}/${typ}`.toLowerCase();
	if (profileType === 'education') {
		return /university|college|school|education|campus/.test(c);
	}
	if (profileType === 'medical_hospital') {
		return /hospital|clinic|healthcare|doctors|prison|jail|detention|correctional|amenity|building/.test(
			c,
		);
	}
	if (profileType === 'nonprofit') {
		return /ngo|charity|community|social|foundation|association|office|building|amenity/.test(c);
	}
	if (profileType === 'government') {
		return /government|townhall|public|administrative|embassy|military|office|building/.test(c);
	}
	return true;
}

async function lookupNominatim(
	name: string,
	profileType: ProfileType,
	countryHint?: string | null,
): Promise<FreeOrgAddress | null> {
	const wait = 1100 - (Date.now() - lastNominatimAt);
	if (wait > 0) await sleep(wait);
	lastNominatimAt = Date.now();

	const params = new URLSearchParams({
		q: name.slice(0, 120),
		format: 'json',
		addressdetails: '1',
		limit: '5',
	});
	if (countryHint && /^[a-z]{2}$/i.test(countryHint)) {
		params.set('countrycodes', countryHint.toLowerCase());
	}

	const data = (await fetchJson(`${NOMINATIM}?${params}`)) as Array<{
		display_name?: string;
		name?: string;
		lat?: string;
		lon?: string;
		class?: string;
		type?: string;
		address?: Record<string, string>;
	}>;

	for (const hit of data || []) {
		const label = String(hit.name || hit.display_name || '');
		if (!nameLooksLikeHit(name, label.split(',')[0] || label)) continue;
		if (!nominatimClassOk(profileType, String(hit.class || ''), String(hit.type || ''))) continue;

		const a = hit.address || {};
		const house = a.house_number || '';
		const road = a.road || a.pedestrian || a.footway || '';
		const city = a.city || a.town || a.village || a.municipality || '';
		const state = a.state || '';
		const postcode = a.postcode || '';
		const country = a.country || '';
		const line1 = [house, road].filter(Boolean).join(' ').trim();
		const raw = [line1 || null, city && state ? `${city}, ${state}` : city || state, postcode, country]
			.filter(Boolean)
			.join(', ');
		if (!raw || !isPlausibleStreetHq(raw)) {
			// Sometimes display_name is the only street-bearing string
			const disp = String(hit.display_name || '');
			if (!isPlausibleStreetHq(disp)) continue;
			return {
				raw: disp,
				city: city || null,
				state: state || null,
				country: country || null,
				lat: Number(hit.lat) || null,
				lon: Number(hit.lon) || null,
				source: 'nominatim',
				sourceUrl: 'https://www.openstreetmap.org/',
			};
		}
		return {
			raw,
			city: city || null,
			state: state || null,
			country: country || null,
			lat: Number(hit.lat) || null,
			lon: Number(hit.lon) || null,
			source: 'nominatim',
			sourceUrl: 'https://www.openstreetmap.org/',
		};
	}
	return null;
}

/**
 * Lookup free address / founding date / status for an org profile.
 */
export async function lookupOrgFreeEnrich(
	input: FreeOrgEnrichInput,
): Promise<FreeOrgEnrichResult> {
	const evidence: FreeOrgEnrichResult['evidence'] = [];
	const result: FreeOrgEnrichResult = { evidence };

	if (looksLikeSecuritiesJunk(input.name, input.profileType)) {
		return result;
	}

	const shortName = isShortOrAcronymName(input.name);
	const foreignNonprofit =
		input.profileType === 'nonprofit' && looksLikeForeignNonprofitName(input.name);
	const runProPublica =
		input.profileType === 'nonprofit' && !input.skipProPublica && !foreignNonprofit;
	// Acronym nonprofits: ProPublica first (Wikidata label collisions are common).
	const proPublicaFirst = runProPublica && (shortName || Boolean(input.ein));

	const allowEin = (ein: string | null | undefined, profileName: string) => {
		const v = String(ein || '').trim();
		if (!v) return false;
		if (!BLOCKED_IRS_EINS.has(v)) return true;
		// ASHG may keep its own EIN; never attach that value elsewhere.
		return v === '52-1419397' && /^american society of human genetics$/i.test(profileName.trim());
	};

	const mergeBulk = (bulk: Awaited<ReturnType<typeof lookupIrsEoBmf>>) => {
		if (!bulk) return;
		if (bulk.ein && !result.ein && allowEin(bulk.ein, input.name)) result.ein = bulk.ein;
		if (
			bulk.address &&
			!result.address &&
			!isContaminantFreeOrgAddress(bulk.address.raw)
		) {
			result.address = bulk.address;
		}
		if (bulk.startDate && !result.startDate) result.startDate = bulk.startDate;
		if (bulk.endDate && !result.endDate) result.endDate = bulk.endDate;
		if (bulk.status === 'archived') result.status = 'archived';
		else if (bulk.status === 'active' && result.status !== 'archived') result.status = 'active';
		if (bulk.irsSubsection && !result.irsSubsection) result.irsSubsection = bulk.irsSubsection;
		if (bulk.foundationCode && !result.foundationCode) {
			result.foundationCode = bulk.foundationCode;
			result.foundationKind = bulk.foundationKind ?? null;
		}
		if (bulk.nteeMajor && !result.nteeMajor) result.nteeMajor = bulk.nteeMajor;
		if (bulk.nteeCode && !result.nteeCode) result.nteeCode = bulk.nteeCode;
		if (bulk.taxExemptStatus && !result.taxExemptStatus) {
			result.taxExemptStatus = bulk.taxExemptStatus;
		}
		if (
			!result.filingsLatest &&
			(bulk.assetAmount != null || bulk.revenueAmount != null || bulk.taxPeriod)
		) {
			const taxYear = bulk.taxPeriod ? Number(String(bulk.taxPeriod).slice(0, 4)) : null;
			result.filingsLatest = {
				taxYear: Number.isFinite(taxYear as number) ? (taxYear as number) : null,
				form: null,
				grossReceipts: bulk.revenueAmount ?? null,
				totalAssets: bulk.assetAmount ?? null,
				sourceUrl:
					'https://www.irs.gov/charities-non-profits/exempt-organizations-business-master-file-extract-eo-bmf',
			};
		}
		for (const e of bulk.evidence) evidence.push(e);
	};

	const isCongregation =
		looksLikeChurchCongregation(input.name) ||
		(input.profileType === 'education' &&
			/\b(?:church|parish|diocese|synagogue|mosque|temple|congregation)\b/i.test(input.name));

	// IRS EO BMF (local CSVs) — U.S. nonprofits only (never congregations → education lane).
	if (
		input.profileType === 'nonprofit' &&
		!input.skipIrsBmf &&
		!foreignNonprofit &&
		!isCongregation
	) {
		try {
			mergeBulk(await lookupIrsEoBmf({ name: input.name, ein: input.ein }));
		} catch {
			/* soft-fail */
		}
	}

	// College Scorecard API + IPEDS HD for U.S. education — skip church_508c1a congregations.
	if (input.profileType === 'education' && !input.skipScorecard && !isCongregation) {
		try {
			mergeBulk(await lookupCollegeScorecard({ name: input.name }));
		} catch {
			/* soft-fail */
		}
		try {
			mergeBulk(await lookupIpedsHd({ name: input.name, ein: input.ein }));
		} catch {
			/* soft-fail */
		}
	}

	// NPPES Type-2 NPI + facility_type / ownership_class for institutional facilities.
	if (input.profileType === 'medical_hospital') {
		const ft = classifyFacilityType(input.name);
		if (ft) result.facilityType = ft;
		result.ownershipClass = classifyFacilityOwnershipClass(input.name);
		if (result.facilityType) {
			evidence.push({
				field: 'facilityType',
				source: 'facility-classify',
				value: result.facilityType,
			});
		}
		if (result.ownershipClass) {
			evidence.push({
				field: 'ownershipClass',
				source: 'facility-classify',
				value: result.ownershipClass,
			});
		}
		const hospitalish =
			!ft ||
			ft === 'general_hospital' ||
			ft === 'psychiatric_hospital' ||
			ft === 'mental_health_residential';
		if (!input.skipNppes && hospitalish) {
			try {
				const nppes = await lookupNppesOrganization({
					name: input.name,
					npi: input.npi,
					state: input.stateHint,
				});
				if (nppes?.npi) {
					result.npi = nppes.npi;
					evidence.push({
						field: 'npi',
						source: 'nppes',
						value: nppes.npi,
						url: nppes.sourceUrl,
					});
					if (
						nppes.address &&
						!result.address &&
						!isContaminantFreeOrgAddress(nppes.address)
					) {
						result.address = {
							raw: nppes.address,
							city: nppes.city,
							state: nppes.state,
							country: 'US',
							source: 'nppes',
							sourceUrl: nppes.sourceUrl,
						};
						evidence.push({
							field: 'address',
							source: 'nppes',
							value: nppes.address,
							url: nppes.sourceUrl,
						});
					}
					if (nppes.enumerationDate && !result.startDate) {
						result.startDate = nppes.enumerationDate;
						evidence.push({
							field: 'startDate',
							source: 'nppes',
							value: nppes.enumerationDate,
						});
					}
				}
			} catch {
				/* soft-fail */
			}
		}
	}

	const applyProPublica = async () => {
		if (!runProPublica || isCongregation) return;
		try {
			const pp = await lookupProPublica(input.name, input.ein);
			if (pp.ein && allowEin(pp.ein, input.name)) {
				result.ein = pp.ein;
				evidence.push({ field: 'ein', source: 'propublica', value: pp.ein });
			}
			if (
				pp.address &&
				!result.address &&
				!isContaminantFreeOrgAddress(pp.address.raw)
			) {
				result.address = pp.address;
				evidence.push({
					field: 'address',
					source: 'propublica',
					value: pp.address.raw,
					url: pp.address.sourceUrl,
				});
			}
			if (pp.startDate && !result.startDate) {
				result.startDate = pp.startDate;
				evidence.push({ field: 'startDate', source: 'propublica', value: pp.startDate });
			}
			if (pp.irsSubsection && !result.irsSubsection) result.irsSubsection = pp.irsSubsection;
			if (pp.foundationCode && !result.foundationCode) {
				result.foundationCode = pp.foundationCode;
				result.foundationKind = pp.foundationKind ?? null;
			}
			if (pp.nteeMajor && !result.nteeMajor) result.nteeMajor = pp.nteeMajor;
			if (pp.nteeCode && !result.nteeCode) result.nteeCode = pp.nteeCode;
			if (pp.filingsLatest) {
				result.filingsLatest = pp.filingsLatest;
				evidence.push({
					field: 'filingsLatest',
					source: 'propublica',
					value: `${pp.filingsLatest.form || '990'}@${pp.filingsLatest.taxYear || '?'}`,
					url: pp.filingsLatest.sourceUrl || undefined,
				});
			}
			if (pp.taxExemptStatus === 'revoked' || pp.status === 'archived') {
				result.status = 'archived';
				result.taxExemptStatus = pp.taxExemptStatus || 'revoked';
				evidence.push({
					field: 'status',
					source: 'propublica',
					value: result.taxExemptStatus || 'archived',
				});
			} else if (pp.status === 'active' && result.status !== 'archived') {
				result.status = 'active';
				if (!result.taxExemptStatus) result.taxExemptStatus = 'active';
			}
		} catch {
			/* soft-fail */
		}
	};

	if (proPublicaFirst) await applyProPublica();

	try {
		const wd = await lookupWikidata(input.name);
		if (wd.qid) {
			result.wikidataQid = wd.qid;
			evidence.push({
				field: 'wikidataQid',
				source: 'wikidata',
				value: wd.qid,
				url: `https://www.wikidata.org/wiki/${wd.qid}`,
			});
		}
		if (wd.address && !result.address) {
			result.address = wd.address;
			evidence.push({
				field: 'address',
				source: 'wikidata',
				value: wd.address.raw,
				url: wd.address.sourceUrl,
			});
		}
		if (wd.startDate && !result.startDate) {
			result.startDate = wd.startDate;
			evidence.push({ field: 'startDate', source: 'wikidata', value: wd.startDate });
		}
		// Only apply dissolved/end when we did not already confirm an active nonprofit filing.
		if (wd.endDate && result.status !== 'active') {
			result.endDate = wd.endDate;
			result.status = 'archived';
			evidence.push({ field: 'endDate', source: 'wikidata', value: wd.endDate });
		}
	} catch {
		/* soft-fail */
	}

	if (runProPublica && !proPublicaFirst) await applyProPublica();

	// Skip Nominatim for short acronyms without a street yet from structured sources.
	if (!result.address && !input.skipNominatim && !shortName) {
		try {
			const nom = await lookupNominatim(input.name, input.profileType, input.countryHint);
			if (nom) {
				result.address = nom;
				evidence.push({
					field: 'address',
					source: 'nominatim',
					value: nom.raw,
					url: nom.sourceUrl,
				});
			}
		} catch {
			/* soft-fail */
		}
	}

	return result;
}
