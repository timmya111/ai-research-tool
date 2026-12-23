/**
 * Sector classification and registry-ID merge keys for org actors.
 *
 * `SectorClass` is derived from `profile_type` + `metadata.entityKind` /
 * `unitClass` / `taxSubsection` + name + identifiers — it is not stored.
 * Unions, government bodies, and military units auto-merge only on a shared
 * registry identifier; otherwise a match is held for manual review.
 */

export type SectorClass =
	| 'union'
	| 'charity_nonprofit'
	| 'government'
	| 'military'
	| 'legal_court'
	| 'firm'
	| 'person';

export type SectorInput = {
	profileType: string | null | undefined;
	name?: string | null;
	metadata?: Record<string, unknown> | null;
	identifiers?: Array<{ scheme: string; value: string }> | null;
};

const UNION_NAME_RE =
	/\b(?:labor unions?|trade unions?|local union|union local|global union|brotherhood of (?:electrical|teamsters|locomotive|railroad|maintenance|carpenters|painters|boilermakers)|workers of america|teamsters|afl[- ]?cio|ibew|afscme|seiu|liuna|laborers'? international|united steelworkers|united auto(?:mobile)? workers|uaw|ufcw|afge|iuoe|unite here|apwu|nalc|iatse|electrical workers)\b|\b(?:cwa|ibew|uaw|usw|seiu|afscme|liuna|iuoe|ufcw|ibt|iam|ifpte|opeiu|iatse)\s+local\s*(?:no\.?\s*)?\d{1,5}\b|\blocal\s*(?:union\s*)?(?:no\.?\s*)?\d{1,5}\s+(?:of\s+the\s+)?(?:cwa|ibew|uaw|usw|seiu|afscme|liuna|iuoe|ufcw|ibt|iam|ifpte|opeiu|iatse)\b/i;

/** Trailing legal form (`Teamsters LLC`, `AFL-CIO ITC Financial, LLC`) means a business, not a union. */
const LEGAL_FORM_TAIL_RE = /\b(?:llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|ltd\.?|l\.?p\.?|llp)\s*$/i;

const UNION_ENTITY_KINDS = new Set(['labor_union', 'union_local', 'labor_organization', 'union']);

const MILITARY_ENTITY_KIND_RE = /military|armed_forces|army|navy|air_force|marine|guard|unit|command|garrison|chief_of_defence/i;
const MILITARY_NAME_RE =
	/\b(?:army|navy|naval|air force|marine corps|marines|national guard|coast guard|space force|battalion|brigade|regiment|squadron|fleet|garrison|infantry|artillery|cavalry|airborne|expeditionary)\b/i;
const MILITARY_ID_SCHEMES = new Set(['uic', 'dodaac', 'dod_site_id', 'dmis_id']);

const COURT_ENTITY_KIND_RE = /court|judiciary|clerk|law_firm|legal|bar_association|prosecutor|public_defender/i;
const COURT_NAME_RE =
	/\b(?:court|courts|judiciary|clerk of (?:the )?(?:district )?court|district attorney|county attorney|attorney general|public defender|bar association|state bar)\b/i;
const LAW_FIRM_NAME_RE = /\b(?:law (?:firm|offices?|group|center)|attorneys?(?: at law)?|legal services)\b/i;

export function looksLikeLaborUnionName(name: string | null | undefined): boolean {
	const n = String(name || '').trim();
	if (!n || !UNION_NAME_RE.test(n)) return false;
	return !LEGAL_FORM_TAIL_RE.test(n.replace(/[,.]+\s*$/, ''));
}

function metaString(meta: Record<string, unknown> | null | undefined, key: string): string {
	const v = meta?.[key];
	return typeof v === 'string' ? v.trim() : '';
}

/** Sector for org/person actors; null for region, structure, historic_event, education, medical_hospital. */
export function deriveSectorClass(input: SectorInput): SectorClass | null {
	const type = String(input.profileType || '').trim();
	const name = String(input.name || '');
	const meta = input.metadata || null;
	const entityKind = metaString(meta, 'entityKind').toLowerCase();
	const taxSubsection = metaString(meta, 'taxSubsection').toLowerCase().replace(/\s+/g, '');
	const ids = input.identifiers || [];
	const hasScheme = (s: string) => ids.some((i) => String(i.scheme || '').toLowerCase() === s);

	if (type === 'person') return 'person';

	if (type === 'nonprofit' || type === 'firm') {
		if (
			UNION_ENTITY_KINDS.has(entityKind) ||
			hasScheme('dol_olms_file') ||
			/501\(c\)\(5\)|^c?5$/.test(taxSubsection) ||
			looksLikeLaborUnionName(name)
		) {
			return 'union';
		}
		if (type === 'firm' && (COURT_ENTITY_KIND_RE.test(entityKind) || LAW_FIRM_NAME_RE.test(name))) {
			return 'legal_court';
		}
		return type === 'nonprofit' ? 'charity_nonprofit' : 'firm';
	}

	if (type === 'government') {
		if (
			metaString(meta, 'unitClass') ||
			MILITARY_ENTITY_KIND_RE.test(entityKind) ||
			[...MILITARY_ID_SCHEMES].some(hasScheme) ||
			MILITARY_NAME_RE.test(name)
		) {
			return 'military';
		}
		if (COURT_ENTITY_KIND_RE.test(entityKind) || COURT_NAME_RE.test(name)) return 'legal_court';
		return 'government';
	}

	return null;
}

/**
 * Unions and every government-typed body (incl. military units and courts) need a
 * shared registry ID to auto-merge. Persons, firms, law firms, and charities keep
 * the existing gates.
 */
export function sectorRequiresRegistryIdForMerge(input: SectorInput): boolean {
	if (String(input.profileType || '').trim() === 'government') return true;
	return deriveSectorClass(input) === 'union';
}

/** First-class schemes that serve as sector registry keys. */
const REGISTRY_SCHEMES = new Set([
	'dol_olms_file',
	'irs_ein',
	'gov_fips',
	'uic',
	'dodaac',
	'dmis_id',
	'dod_site_id',
	'sec_cik',
	'finra_crd',
	'tx_sos_file',
	'ok_sos_file',
]);

/** `source_id` prefixes promoted to registry keys (stored encode stays `source_id`). */
const REGISTRY_SOURCE_ID_PREFIXES: Array<{ prefix: string; key: (rest: string) => [string, string] | null }> = [
	{ prefix: 'cage:', key: (rest) => (rest ? ['cage', rest] : null) },
	{ prefix: 'us-sam-uei:', key: (rest) => (rest ? ['us_sam_uei', rest] : null) },
	{ prefix: 'lei:', key: (rest) => (rest ? ['lei', rest] : null) },
	{ prefix: 'nmls:', key: (rest) => (rest ? ['nmls', rest] : null) },
	{
		// bar:{state|cc}:{id} — compare per jurisdiction so TX vs OK numbers never conflict.
		prefix: 'bar:',
		key: (rest) => {
			const m = rest.match(/^([a-z]{2,3}):(.+)$/);
			return m ? [`bar:${m[1]}`, m[2]] : null;
		},
	},
];

function normRegistryValue(scheme: string, value: string): string {
	let v = String(value || '')
		.trim()
		.toLowerCase()
		.replace(/[\s-]+/g, '');
	if (scheme === 'irs_ein' || scheme === 'dol_olms_file' || scheme === 'finra_crd' || scheme === 'sec_cik') {
		v = v.replace(/\D/g, '').replace(/^0+/, '');
	}
	return v;
}

/** Registry key map (scheme → values) from raw identifier rows, incl. promoted `source_id` prefixes. */
export function registryKeysFromIdentifiers(
	ids: Array<{ scheme: string; value: string }> | null | undefined,
): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	const add = (scheme: string, value: string) => {
		const v = normRegistryValue(scheme, value);
		if (!v) return;
		const set = out.get(scheme) || new Set<string>();
		set.add(v);
		out.set(scheme, set);
	};
	for (const id of ids || []) {
		const scheme = String(id.scheme || '').trim().toLowerCase();
		const value = String(id.value || '').trim();
		if (!scheme || !value) continue;
		if (REGISTRY_SCHEMES.has(scheme)) {
			add(scheme, value);
			continue;
		}
		if (scheme === 'source_id') {
			const lower = value.toLowerCase();
			for (const p of REGISTRY_SOURCE_ID_PREFIXES) {
				if (!lower.startsWith(p.prefix)) continue;
				const kv = p.key(lower.slice(p.prefix.length).trim());
				if (kv) add(kv[0], kv[1]);
				break;
			}
		}
	}
	return out;
}

export type RegistryKeyComparison = { shared: string[]; conflicts: string[] };

/** Shared registry keys and schemes where both sides carry values that never overlap. */
export function compareRegistryKeys(
	leftIds: Array<{ scheme: string; value: string }> | null | undefined,
	rightIds: Array<{ scheme: string; value: string }> | null | undefined,
): RegistryKeyComparison {
	const L = registryKeysFromIdentifiers(leftIds);
	const R = registryKeysFromIdentifiers(rightIds);
	const shared: string[] = [];
	const conflicts: string[] = [];
	for (const [scheme, lv] of L) {
		const rv = R.get(scheme);
		if (!rv?.size) continue;
		let overlap = false;
		for (const v of lv) {
			if (rv.has(v)) {
				overlap = true;
				shared.push(`${scheme}:${v}`);
			}
		}
		if (!overlap) conflicts.push(scheme);
	}
	return { shared, conflicts };
}

export type SectorRegistryVerdict =
	| { gated: false }
	| { gated: true; outcome: 'shared'; shared: string[] }
	| { gated: true; outcome: 'conflict'; conflicts: string[] }
	| { gated: true; outcome: 'hold' };

/** Registry gate for a candidate pair; `gated` when either side needs a registry ID to auto-merge. */
export function sectorRegistryGate(
	left: SectorInput,
	right: SectorInput,
): SectorRegistryVerdict {
	if (!sectorRequiresRegistryIdForMerge(left) && !sectorRequiresRegistryIdForMerge(right)) {
		return { gated: false };
	}
	const cmp = compareRegistryKeys(left.identifiers, right.identifiers);
	if (cmp.conflicts.length > 0) return { gated: true, outcome: 'conflict', conflicts: cmp.conflicts };
	if (cmp.shared.length > 0) return { gated: true, outcome: 'shared', shared: cmp.shared };
	return { gated: true, outcome: 'hold' };
}
