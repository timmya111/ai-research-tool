/**
 * Deterministic NPPES (NPI Registry) pre-pass for medical_hospital facilities.
 * Type 2 Organization NPI only — never invent IDs.
 */
import { nameLooksLikeHit } from '@/lib/research/profiles/freeOrgShared';
import { normalizeNpi } from '@/lib/research/profiles/normalize';

const NPPES =
	process.env.NPPES_API_BASE || 'https://npiregistry.cms.hhs.gov/api/';
const UA =
	process.env.FREE_ORG_ENRICH_UA ||
	'AI-Research-Tool/1.0 (local research; +http://localhost:3333)';

export type NppesOrgHit = {
	npi: string;
	name: string;
	city?: string | null;
	state?: string | null;
	address?: string | null;
	taxonomy?: string | null;
	enumerationDate?: string | null;
	sourceUrl: string;
};

async function fetchJson(url: string): Promise<unknown> {
	const res = await fetch(url, {
		headers: { Accept: 'application/json', 'User-Agent': UA },
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) throw new Error(`NPPES HTTP ${res.status}`);
	return res.json();
}

/**
 * Lookup Type-2 organization NPI by exact 10-digit NPI or strict organization name.
 */
export async function lookupNppesOrganization(input: {
	name: string;
	npi?: string | null;
	state?: string | null;
}): Promise<NppesOrgHit | null> {
	const existing = normalizeNpi(input.npi);
	const params = new URLSearchParams({ version: '2.1', enumeration_type: 'NPI-2', limit: '5' });
	if (existing) {
		params.set('number', existing);
	} else {
		const q = String(input.name || '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 80);
		if (q.length < 4) return null;
		params.set('organization_name', q);
		if (input.state && /^[A-Za-z]{2}$/.test(input.state)) {
			params.set('state', input.state.toUpperCase());
		}
	}

	const data = (await fetchJson(`${NPPES}?${params}`)) as {
		results?: Array<Record<string, unknown>>;
	} | null;
	const results = Array.isArray(data?.results) ? data!.results! : [];
	for (const row of results) {
		const basic = (row.basic || {}) as Record<string, unknown>;
		const orgName = String(basic.organization_name || basic.name || '').trim();
		const npi = normalizeNpi(String(row.number || ''));
		if (!npi) continue;
		if (!existing && orgName && !nameLooksLikeHit(input.name, orgName)) continue;
		const addresses = Array.isArray(row.addresses) ? (row.addresses as Array<Record<string, unknown>>) : [];
		const loc =
			addresses.find((a) => String(a.address_purpose || '').toUpperCase() === 'LOCATION') ||
			addresses[0] ||
			{};
		const taxonomies = Array.isArray(row.taxonomies)
			? (row.taxonomies as Array<Record<string, unknown>>)
			: [];
		const tax = taxonomies.find((t) => t.primary) || taxonomies[0];
		const line1 = [loc.address_1, loc.address_2].filter(Boolean).join(' ').trim();
		const city = loc.city ? String(loc.city) : null;
		const state = loc.state ? String(loc.state) : null;
		const zip = loc.postal_code ? String(loc.postal_code).slice(0, 10) : '';
		const address = [line1 || null, city && state ? `${city}, ${state}` : city || state, zip]
			.filter(Boolean)
			.join(', ');
		const enumRaw = basic.enumeration_date ? String(basic.enumeration_date) : '';
		const enumerationDate = /^\d{4}-\d{2}/.test(enumRaw) ? enumRaw.slice(0, 10) : null;
		return {
			npi,
			name: orgName || input.name,
			city,
			state,
			address: address || null,
			taxonomy: tax?.desc ? String(tax.desc) : tax?.code ? String(tax.code) : null,
			enumerationDate,
			sourceUrl: `https://npiregistry.cms.hhs.gov/provider-view/${npi}`,
		};
	}
	return null;
}
