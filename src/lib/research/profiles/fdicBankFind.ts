/**
 * FDIC BankFind Suite institutions lookup.
 *
 * Establishes Sources & Identifiers (CERT, FED_RSSD, LEI, UNINUM, HoldCo RSSD/name,
 * BankFind URL, HQ) before internet crawl so SearXNG can key on name+ID combos.
 *
 * API: https://api.fdic.gov/banks/institutions
 */

import { normalizeText, stripLegalSuffixes } from '@/lib/research/profiles/normalize';
import type { ProfileDetail } from '@/lib/research/profiles/types';

const FDIC_INSTITUTIONS_URL = 'https://api.fdic.gov/banks/institutions';
const BANKFIND_DETAIL_URL = 'https://banks.data.fdic.gov/bankfind-suite/bankfind/details';

const INSTITUTION_FIELDS = [
	'CERT',
	'NAME',
	'NAMEHCR',
	'FED_RSSD',
	'RSSDHCR',
	'LEI',
	'UNINUM',
	'ADDRESS',
	'CITY',
	'STALP',
	'ZIP',
	'COUNTY',
	'WEBADDR',
	'ACTIVE',
	'ESTYMD',
	'CHRTAGNT',
	'BKCLASS',
	'STCHRTR',
	'FEDCHRTR',
].join(',');

export type FdicInstitutionHit = {
	cert: string;
	name: string;
	nameHcr: string | null;
	fedRssd: string | null;
	rssdHcr: string | null;
	lei: string | null;
	uninum: string | null;
	address: string | null;
	city: string | null;
	state: string | null;
	zip: string | null;
	county: string | null;
	webaddr: string | null;
	active: boolean | null;
	established: string | null;
	charterAgent: string | null;
	bankClass: string | null;
	stateCharter: boolean | null;
	federalCharter: boolean | null;
	bankfindUrl: string;
	raw: Record<string, unknown>;
};

const BANKISH_NAME_RE =
	/\b(?:bank|bancshares|bancorp|banc\b|credit\s+union|savings|federal\s+savings|n\.?\s*a\.?|national\s+association|trust\s+company)\b/i;

function digitsOnly(v: string): string {
	return String(v || '').replace(/\D/g, '');
}

function asStr(v: unknown): string | null {
	if (v == null) return null;
	const s = String(v).trim();
	return s ? s : null;
}

function parseEstablished(raw: string | null): string | null {
	if (!raw) return null;
	// FDIC often returns MM/DD/YYYY
	const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (m) {
		return `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
	}
	if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
	return raw;
}

function mapInstitution(row: Record<string, unknown>): FdicInstitutionHit | null {
	const cert = digitsOnly(String(row.CERT ?? row.ID ?? ''));
	if (!cert) return null;
	const name = asStr(row.NAME);
	if (!name) return null;
	const leiRaw = asStr(row.LEI);
	const lei = leiRaw && /^[A-Z0-9]{20}$/i.test(leiRaw) ? leiRaw.toUpperCase() : null;
	return {
		cert,
		name,
		nameHcr: asStr(row.NAMEHCR),
		fedRssd: asStr(row.FED_RSSD) || digitsOnly(String(row.FED_RSSD || '')) || null,
		rssdHcr: asStr(row.RSSDHCR) || digitsOnly(String(row.RSSDHCR || '')) || null,
		lei,
		uninum: asStr(row.UNINUM) || digitsOnly(String(row.UNINUM || '')) || null,
		address: asStr(row.ADDRESS),
		city: asStr(row.CITY),
		state: asStr(row.STALP),
		zip: asStr(row.ZIP),
		county: asStr(row.COUNTY),
		webaddr: asStr(row.WEBADDR),
		active: row.ACTIVE == null ? null : Number(row.ACTIVE) === 1,
		established: parseEstablished(asStr(row.ESTYMD)),
		charterAgent: asStr(row.CHRTAGNT),
		bankClass: asStr(row.BKCLASS),
		stateCharter: row.STCHRTR == null ? null : Number(row.STCHRTR) === 1,
		federalCharter: row.FEDCHRTR == null ? null : Number(row.FEDCHRTR) === 1,
		bankfindUrl: `${BANKFIND_DETAIL_URL}/${cert}`,
		raw: row,
	};
}

async function fetchInstitutions(filters: string, limit = 5): Promise<FdicInstitutionHit[]> {
	const url = new URL(FDIC_INSTITUTIONS_URL);
	url.searchParams.set('filters', filters);
	url.searchParams.set('fields', INSTITUTION_FIELDS);
	url.searchParams.set('limit', String(limit));
	url.searchParams.set('format', 'json');
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), 12_000);
	try {
		const res = await fetch(url.toString(), {
			signal: ctrl.signal,
			headers: { Accept: 'application/json' },
		});
		if (!res.ok) return [];
		const body = (await res.json()) as {
			data?: Array<{ data?: Record<string, unknown> }>;
		};
		const out: FdicInstitutionHit[] = [];
		for (const item of body.data || []) {
			const hit = mapInstitution(item.data || {});
			if (hit) out.push(hit);
		}
		return out;
	} catch {
		return [];
	} finally {
		clearTimeout(timer);
	}
}

/** Read FDIC cert already on the profile (source_id or metadata). */
export function profileFdicCert(detail: ProfileDetail): string | null {
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	if (meta.fdicCert != null) {
		const d = digitsOnly(String(meta.fdicCert));
		if (d.length >= 1 && d.length <= 6) return d;
	}
	for (const id of detail.identifiers || []) {
		const scheme = String(id.scheme || '').toLowerCase();
		const value = String(id.value || '').trim();
		if (scheme === 'source_id') {
			const m = value.match(/^fdic_cert:(\d{1,6})$/i);
			if (m) return m[1]!;
		}
		if (scheme === 'fdic_cert') {
			const d = digitsOnly(value);
			if (d) return d;
		}
	}
	return null;
}

export function isBankishFirmName(name: string): boolean {
	return BANKISH_NAME_RE.test(String(name || ''));
}

function namesCompatible(profileName: string, fdicName: string): boolean {
	const a = normalizeText(stripLegalSuffixes(profileName));
	const b = normalizeText(stripLegalSuffixes(fdicName));
	if (!a || !b) return false;
	if (a === b) return true;
	if (a.includes(b) || b.includes(a)) return true;
	// Token overlap ≥ 2 for multi-word banks
	const ta = new Set(a.split(/\s+/).filter((t) => t.length >= 3));
	const tb = new Set(b.split(/\s+/).filter((t) => t.length >= 3));
	let overlap = 0;
	for (const t of ta) if (tb.has(t)) overlap += 1;
	return overlap >= 2 || (overlap >= 1 && (ta.has('bank') || tb.has('bank')));
}

function pickState(detail: ProfileDetail): string | null {
	for (const loc of detail.locations || []) {
		const st = String(loc.state || '')
			.trim()
			.toUpperCase();
		if (/^[A-Z]{2}$/.test(st)) return st;
	}
	const meta = (detail.profile.metadata || {}) as Record<string, unknown>;
	for (const key of ['hqState', 'state', 'stateAbbrev'] as const) {
		const st = String(meta[key] || '')
			.trim()
			.toUpperCase();
		if (/^[A-Z]{2}$/.test(st)) return st;
	}
	const sum = String(detail.profile.summary || '');
	const m = sum.match(/\b([A-Z]{2})\s+\d{5}\b/) || sum.match(/\b(OK|TX|CA|NY|FL|IL|OH|PA|GA|NC)\b/);
	return m ? m[1]!.toUpperCase() : null;
}

/**
 * Resolve an FDIC institution for a firm profile.
 * Prefer existing CERT; else name (+ state when available) for bankish firms.
 */
export async function lookupFdicInstitution(
	detail: ProfileDetail,
): Promise<FdicInstitutionHit | null> {
	if (detail.profile.profileType !== 'firm' && detail.profile.profileType !== 'nonprofit') {
		return null;
	}

	const existingCert = profileFdicCert(detail);
	if (existingCert) {
		const byCert = await fetchInstitutions(`CERT:${existingCert}`, 1);
		return byCert[0] || null;
	}

	if (!isBankishFirmName(detail.profile.name)) return null;

	const name = detail.profile.name.replace(/"/g, '').trim();
	if (name.length < 4) return null;
	const state = pickState(detail);
	const nameFilter = `NAME:"${name}"`;
	const filters = state ? `${nameFilter} AND STALP:${state}` : nameFilter;
	const hits = await fetchInstitutions(filters, 8);
	const compatible = hits.filter((h) => namesCompatible(detail.profile.name, h.name));
	if (compatible.length === 1) return compatible[0]!;
	if (compatible.length > 1 && state) {
		const active = compatible.filter((h) => h.active !== false);
		if (active.length === 1) return active[0]!;
	}
	// Fallback: shorter NAME without legal suffix
	const stripped = stripLegalSuffixes(name);
	if (stripped && stripped.toLowerCase() !== name.toLowerCase()) {
		const filters2 = state ? `NAME:"${stripped}" AND STALP:${state}` : `NAME:"${stripped}"`;
		const hits2 = await fetchInstitutions(filters2, 8);
		const compatible2 = hits2.filter((h) => namesCompatible(detail.profile.name, h.name));
		if (compatible2.length === 1) return compatible2[0]!;
	}
	return null;
}

/** Format FDIC hit for the Ollama evidence bundle. */
export function formatFdicHitForEvidence(hit: FdicInstitutionHit): string {
	const parts = [
		`FDIC BankFind CERT ${hit.cert}`,
		hit.name,
		hit.fedRssd ? `Fed RSSD ${hit.fedRssd}` : null,
		hit.lei ? `LEI ${hit.lei}` : null,
		hit.uninum ? `UNINUM ${hit.uninum}` : null,
		hit.nameHcr ? `HoldCo ${hit.nameHcr}` : null,
		hit.rssdHcr ? `HoldCo RSSD ${hit.rssdHcr}` : null,
		[hit.address, hit.city, hit.state, hit.zip].filter(Boolean).join(', ') || null,
		hit.charterAgent ? `Charter ${hit.charterAgent}` : null,
		hit.established ? `Established ${hit.established}` : null,
		hit.bankfindUrl,
	].filter(Boolean);
	return parts.join(' · ');
}
